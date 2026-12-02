import { changeNotices, visibleOf } from "../rules/notice.ts";
import { renameContent, type NameSwaps } from "../game/names.ts";
import { checkResolve } from "../engine/resolve.ts";
import { choosePortrait } from "../game/portrait.ts";
import { dayOf } from "../rules/time.ts";
import { moveItem, moveStash, type ItemPlace } from "../engine/stash.ts";
import { parseMemoCommand, writeMemo, type MemoResult } from "../game/memo.ts";
import { basename } from "node:path";
import { runCheat } from "../debug/cheats.ts";
import { buildWarMapView, type WarMapView } from "../debug/warView.ts";
import type { CharacterChoice } from "../game/state.ts";
import type { Rng } from "../rng.ts";
import type { Content } from "../content/schemas.ts";
import type { GameState } from "../game/state.ts";
import { gameOptionsPatchSchema, setGameOptions } from "../engine/storyletTools.ts";
import type { GameRepository } from "../persistence/repository.ts";
import { formatTime } from "../rules/time.ts";
import { maskUnknownNames } from "../engine/storyletTools.ts";
import { describePlayerSections, type SceneSection } from "../engine/context.ts";
import { GEAR_SLOTS, equippedItem } from "../engine/gear.ts";
import type { PlayMode, TranscriptEntry, TurnSummary } from "../engine/log.ts";
import { buildGmGuide } from "../engine/prompt.ts";
import { executeTool, gmToolSpecs } from "../engine/tools.ts";
import type { ToolContext, ToolOutcome, ToolSpec } from "../engine/toolkit.ts";
import { checkScenarioProgress, describeProgressNotices, type ProgressNotice } from "../engine/scenarioProgress.ts";
import type { GameEvent } from "../game/state.ts";
import type { GameStore } from "../game/store.ts";
import { buildPlayerView, type PlayerView } from "../views/player.ts";
import { commandPrefixFor, runCommand, stripCommandPrefix } from "../commands/commands.ts";
import type { LoreLibrary, LoreSearch } from "../rag/library.ts";
import { memoryItemsOf, type MemoryStore } from "../rag/memory.ts";
import type { SearchOptions } from "../rag/index.ts";
import { COMMANDS } from "../commands/commands.ts";
import { formatChronicle, storyEnded, storyEndedText, successionOptions, switchCharacter, type SuccessionOption } from "../engine/succession.ts";
import { runAfterTimeAdvance } from "../engine/turnStart.ts";
import type { Viewer } from "../rag/index.ts";
import type { RetrievalRecord } from "../engine/log.ts";
import type { TimeSegment } from "../rules/time.ts";

/** 새 세션의 GM이 이어 갈 때 돌려줄 최근 요약 수 */

/** 턴마다가 아니라 이벤트가 이만큼 쌓이면 스냅숏 (닫을 때는 늘) */
const SNAPSHOT_EVERY = 150;
/** 상태 화면 일지 탭에 싣는 요약 수 */
const SHEET_JOURNAL = 30;
export const RECAP_TURNS = 5;
/**
 * 새 세션의 지난 이야기에 싣는 장면 요약 수 (12-371: 1개로는 그 전 장면에서 깔아 둔 일을 몰랐다).
 * 12-372: 장면 요약은 드물고 짧아(213턴에 6개, 800자) 처음부터 다 싣는다. 이 수는 길어진 판의 상한일 뿐이다
 */
export const RECAP_SCENES = 20;
/** 장면 요약 한 개의 글자 상한 (12-373: 촘촘하면서 짧게). 문장 수는 세지 않는다 (12-375: "두 문장"은 안내만 하고 검사하지 않아 뺐다) */
export const SCENE_SUMMARY_MAX = 200;
/** 마지막 장면 요약 뒤로 턴 요약이 이만큼 쌓이면 장면 요약을 남기라고 알린다 (12-373) */
export const SCENE_NUDGE_TURNS = 12;
/** 알린 뒤에도 남기지 않으면 턴 요약이 이만큼 더 쌓일 때 다시 알린다 */
const SCENE_NUDGE_AGAIN = 6;
/** 구역이 바뀌어 알리려면 마지막 장면 요약 뒤 턴 요약이 적어도 이만큼 (지나가는 길목마다 알리지 않게) */
const SCENE_NUDGE_ZONE_TURNS = 3;

/** 바뀐 것만 보내다가도 이만큼 턴이 지나면 장면 전체를 다시 보낸다 (기획서 11.6 토큰) */
export const SCENE_FULL_EVERY = 8;

/** 다시 싣지 않은 덩어리를 GM에게 알릴 때의 이름 */
const SCENE_SECTION_LABELS: Record<string, string> = {
  status: "캐릭터 상태",
  carry: "소지품·장비",
  resolve: "주인공의 다짐",
  disaster: "재난",
  facilities: "시설",
  sheet: "능력·스킬·트레잇",
  culture: "무리의 문화·특권",
  battle: "전투·매복·포로",
  romance: "눈길·연인",
  diplomacy: "외교",
  storylet: "진행 중인 이야기",
  missions: "복무·임무",
  squad: "분대",
  factions: "세력",
  deeds: "최근 행적",
  present: "함께 있는 인물",
  history: "함께 겪은 일",
  known: "알고 있는 인물",
  zone_people: "이 구역의 장소·낯선 사람",
  zone_extras: "이 구역에서 엮인 인물",
  templates: "엑스트라 틀",
  beliefs: "알고 있다고 믿는 것",
};

/**
 * 열린 세계 하나. 두 플레이 모드(웹 앱, MCP)가 같은 이 클래스를 쓴다.
 * 게임 규칙·정보 필터는 모두 여기(core)를 거치고, 어댑터는 이것을 호출만 한다 (원칙 9).
 */
export class GameWorld {
  readonly mode: PlayMode;
  #content: Content;
  /** 자유 시나리오의 역할을 넣은 콘텐츠 (역할이 바뀔 때만 다시 만든다) */
  #withRole: { role: unknown; base: Content; content: Content } | null = null;
  #renamedCache: { key: string; content: Content } | null = null;
  readonly path: string | null;
  #repo: GameRepository;
  #rng: Rng;
  #release: () => void;
  #lore: LoreLibrary | null;
  #memory: MemoryStore | null;
  #closed = false;
  #onUnlock: ((ids: string[]) => void) | null = null;
  #reportedUnlocks = new Set<string>();
  /** tool 하나 동안 쌓인 이벤트 (시나리오 해금·클리어 판정용, 기획서 12.4.1). 기록 중이 아니면 null */
  #recording: GameEvent[] | null = null;
  #store: GameStore | null = null;

  /** 이벤트를 쌓으며 실행하고, 끝나면 시나리오 해금·클리어를 판정한다 */
  #tracked<T>(run: () => T): { value: T; notices: ProgressNotice[] } {
    const roleAt = this.state().scenarioRole;
    const outer = this.#recording;
    this.#recording = [];
    let value: T;
    try {
      value = run();
    } catch (err) {
      this.#recording = outer;
      throw err;
    }
    const events = this.#recording;
    this.#recording = outer;
    const notices = events.length && this.state().worldId ? checkScenarioProgress(this.ctx(), events, roleAt) : [];
    return { value, notices };
  }

  /** 이 세계에서 새로 얻은 해금을 바깥(모든 판의 기록)에 알린다 */
  #syncUnlocks(): void {
    const fresh = (this.state().unlocked ?? []).filter((id) => !this.#reportedUnlocks.has(id));
    if (!fresh.length) return;
    for (const id of fresh) this.#reportedUnlocks.add(id);
    this.#onUnlock?.(fresh);
  }

  constructor(options: {
    content: Content;
    repo: GameRepository;
    mode: PlayMode;
    rng: Rng;
    path?: string;
    release?: () => void;
    /** 시나리오 lore 컬렉션 (없으면 lore 검색 없이 진행) */
    lore?: LoreLibrary | null;
    /** 이 세계의 memory 컬렉션 (없으면 장기 기억 검색 없이 진행) */
    memory?: MemoryStore | null;
    /** 이 세계에서 새 해금을 얻으면 (모든 판에 남기려고, 기획서 9.12) */
    onUnlock?: (ids: string[]) => void;
  }) {
    this.#lore = options.lore ?? null;
    this.#memory = options.memory ?? null;
    this.#content = options.content;
    this.mode = options.mode;
    this.path = options.path ?? null;
    this.#repo = options.repo;
    this.#rng = options.rng;
    this.#release = options.release ?? (() => {});
    this.#onUnlock = options.onUnlock ?? null;
    this.#reportedUnlocks = new Set(this.#repo.getState().unlocked ?? []);
    // 세이브와 memory 색인을 맞춘다 (모델이 바뀌었거나 지난번에 못 맞춘 기억까지)
    if (this.state().worldId) this.#syncMemory();
  }

  /** 세이브의 기억(요약·행적·믿음)을 memory 색인에 맞춘다. 저장 시점에 바로, 백그라운드로 (기획서 11.4) */
  #syncMemory(): void {
    if (!this.#memory || this.#closed) return;
    void this.#memory.sync(memoryItemsOf(this.state(), this.content, this.summaries({ all: true })));
  }

  /** 세계 id = 세이브 파일 이름 (WorldManager.open에 그대로 쓸 수 있다). 파일이 없으면 상태의 worldId */
  /**
   * 이 세계의 월드 콘텐츠. 자유 시나리오로 시작했으면 그 역할(세이브의 customRole)이 roles에 들어 있어,
   * content.roles[state.roleId]를 쓰는 곳이 모두 그대로 동작한다 (기획서 12.5)
   */
  get content(): Content {
    const state = this.#repo.getState();
    const base = this.#renamed(state.nameSwaps ?? {});
    const role = state.customRole;
    if (!role) return base;
    // 상태는 이벤트마다 새로 복제되므로 역할은 내용으로 비교한다 (무소속이 무리에 들어가면 역할이 바뀐다)
    const key = `${role.id}|${role.faction}|${role.rank}|${role.label}`;
    if (this.#withRole?.role !== key || this.#withRole.base !== base) this.#withRole = { role: key, base, content: { ...base, roles: { ...base.roles, [role.id]: role } } };
    return this.#withRole.content;
  }

  /** 주인공 이름과 겹쳐 바꾼 인물 이름을 반영한 월드 콘텐츠 (12-260). 바꾼 것이 없으면 그대로 */
  #renamed(swaps: NameSwaps): Content {
    if (!Object.keys(swaps).length) return this.#content;
    const key = JSON.stringify(swaps);
    if (this.#renamedCache?.key !== key) this.#renamedCache = { key, content: renameContent(this.#content, swaps) };
    return this.#renamedCache.content;
  }

  get id(): string {
    return this.path ? basename(this.path, ".db") : this.#repo.getState().worldId;
  }

  state(): GameState {
    return this.#repo.getState();
  }

  /** core 규칙이 쓰는 실행 컨텍스트 */
  ctx(): ToolContext {
    // 쓰는 이벤트를 판정용으로도 쌓는 저장소 (읽기는 그대로)
    this.#store ??= {
      getState: () => this.#repo.getState(),
      events: () => this.#repo.events(),
      append: (event) => {
        const next = this.#repo.append(event);
        this.#recording?.push(event);
        return next;
      },
    };
    return { store: this.#store, rng: this.#rng, content: this.content };
  }

  isPlayerDead(): boolean {
    const state = this.state();
    return state.characters[state.playerId]?.dead === true;
  }

  /** GM 지침 (시나리오 톤 + 시작 장면 + 공통 규칙, MCP 모드면 진행 규칙 추가) */
  guide(): string {
    return buildGmGuide(this.content, this.state().roleId, this.mode, this.state());
  }

  /** GM에게 여는 tool 명세 (두 모드 공통) */
  toolSpecs(): ToolSpec[] {
    return gmToolSpecs(this.content.scenario);
  }

  /**
   * tool 실행. 결과 카드는 대화 기록에 남긴다.
   * take_action은 한 턴이므로 끝나면 스냅샷을 남기고, narration_summary가 있으면 턴 요약으로 저장한다.
   * MCP 모드에서는 플레이어 의도도 기록에 남긴다 (웹 앱 모드는 GM 루프가 원래 입력을 남긴다).
   */
  executeTool(name: string, input: unknown): ToolOutcome {
    const screen = this.#fromScreen;
    // 화면에서 한 일은 이 tool이 바꾸기 전에 셈한다 (GM이 한 일이 섞이지 않게)
    const screenNote = screen ? "" : this.#takeScreenNote();
    // 턴 요약(narration_summary)은 *직전 턴*의 서술이다. 꼬리표는 직전 take_action 시작 때와 이번 시작 때 모두 장면에 있던 사람으로 (12-378, PT49 c·d:
    // 직전 턴 결과로 들어온 이야기 배역·그사이 spawn한 사람·임무 짝에게 앞 일이 붙었다). 세션을 새로 열었으면 이번 시작 때 사람만
    const startPeople = [...this.state().scene.present];
    const prevStart = name === "take_action" ? this.#lastTurnPeople : null;
    const before = { turn: this.state().turn, time: this.state().time, people: prevStart ? startPeople.filter((id) => prevStart.includes(id)) : startPeople };
    const seenBefore = visibleOf(this.state(), this.content);
    const tracked = this.#tracked(() => executeTool(name, input, this.ctx()));
    let outcome = tracked.value;
    // 거절된 행동의 요약·의도는 남기지 않는다 (플레이 테스트 13: 오류로 막힌 탈출이 일지에 "빠져나왔다"로 남았다)
    if (outcome.ok && name === "take_action") {
      this.#lastTurnPeople = startPeople;
      for (const id of startPeople) this.#sceneAttendees.add(id);
    }
    if (outcome.ok && name === "take_action" && input && typeof input === "object") {
      const { intent, narration_summary } = input as { intent?: unknown; narration_summary?: unknown };
      // 웹 앱 모드는 GM 루프가 서술을 직접 저장하므로 narration_summary는 MCP 모드에서만 쓴다
      if (this.mode === "mcp" && typeof narration_summary === "string" && narration_summary.trim()) {
        this.appendTranscript([{ kind: "note", text: narration_summary.trim() }]);
        this.recordSummary("turn", narration_summary.trim(), before);
      }
      if (this.mode === "mcp" && typeof intent === "string" && intent.trim()) {
        this.appendTranscript([{ kind: "player", text: intent.trim() }]);
      }
    }
    // 시나리오 해금·클리어는 tool 결과 뒤에 GM에게 알린다. 다짐(12-164)도 tool이 끝날 때마다 본다
    const resolved = outcome.ok ? checkResolve(this.ctx()) : { lines: [], displays: [] };
    // 바뀐 것은 까닭과 함께 알린다 (공통 규칙 9): 결과 글에 없는 변화만
    const changed = outcome.ok ? changeNotices(seenBefore, visibleOf(this.state(), this.content), this.state(), this.content, outcome.resultText) : [];
    const progress = [...describeProgressNotices(tracked.notices), ...resolved.lines, ...changed];
    if (outcome.ok && resolved.displays.length) outcome = { ...outcome, extra: [...(outcome.extra ?? []), ...resolved.displays] };
    if (outcome.ok && progress.length) outcome = { ...outcome, resultText: [outcome.resultText, ...progress].filter(Boolean).join("\n") };
    // 상태 화면에서 플레이어가 한 일은 GM의 다음 tool 결과 앞에 (화면 조작 자체의 결과에는 싣지 않는다)
    if (outcome.ok && !screen) outcome = { ...outcome, resultText: [screenNote, outcome.resultText].filter(Boolean).join("\n") };
    if (outcome.ok && !outcome.silent) {
      this.appendTranscript([outcome.display, ...(outcome.extra ?? [])].map((display) => ({ kind: "tool", display })));
    } else if (outcome.ok && outcome.extra?.length) {
      this.appendTranscript(outcome.extra.map((display) => ({ kind: "tool", display })));
    }
    // 장면 요약을 남길 때 (12-373): GM은 "장면이 끝나면"을 잘 알아채지 못했다
    if (outcome.ok && name === "take_action" && this.mode === "mcp") {
      const nudge = this.#sceneSummaryNudge();
      if (nudge) outcome = { ...outcome, resultText: [outcome.resultText, nudge].filter(Boolean).join("\n") };
    }
    if (outcome.ok && name === "take_action") this.#repo.saveSnapshot({ every: SNAPSHOT_EVERY });
    if (outcome.ok) this.#syncUnlocks();
    if (outcome.ok) this.#syncMemory();
    return outcome;
  }

  /** 치트 (개발 모드). 켜는 것은 어댑터가 정한다. 바뀐 상태는 저장하고 기억 색인도 맞춘다 */
  runCheat(input: string): { ok: true; text: string } | { ok: false; error: string } {
    const tracked = this.#tracked(() => runCheat(input, this.ctx()));
    let result = tracked.value;
    const progress = describeProgressNotices(tracked.notices);
    if (result.ok && progress.length) result = { ...result, text: [result.text, ...progress].join("\n") };
    if (result.ok) {
      this.#syncUnlocks();
      this.#repo.saveSnapshot();
      this.#syncMemory();
    }
    return result;
  }

  transcript(): readonly TranscriptEntry[] {
    return this.#repo.transcript();
  }

  appendTranscript(entries: readonly TranscriptEntry[]): void {
    this.#repo.appendTranscript(entries);
  }

  /**
   * GM이 남기는 장면 요약 (record_turn_summary). 촘촘하면서 짧게: SCENE_SUMMARY_MAX를 넘으면 받지 않고 줄여 달라고 돌려보낸다 (12-373)
   */
  recordSceneSummary(text: string, kind: TurnSummary["kind"] = "scene"): { ok: true } | { ok: false; error: string } {
    const trimmed = text.trim().replace(/\s+/g, " ");
    if (!trimmed) return { ok: false, error: "요약이 비었다." };
    // 턴 요약으로 남겨도 같은 상한 (PT48 i: kind "turn"은 280자도 받았다)
    if (trimmed.length > SCENE_SUMMARY_MAX) {
      return {
        ok: false,
        error: `${kind === "scene" ? "장면 " : ""}요약이 ${trimmed.length}자라 남기지 않았다. ${SCENE_SUMMARY_MAX}자 안으로 줄여 다시 남긴다: 누구와 무엇을 했는지, 맺은 약속과 조건, 다음에 하기로 한 일만. 시각·날씨·몸 상태·기술 점수·남은 임무는 엔진이 알므로 쓰지 않는다.`,
      };
    }
    this.recordSummary(kind, trimmed);
    return { ok: true };
  }

  /**
   * 마지막 장면 요약 뒤로 센 것 (세션 안에서만 기억한다. 다시 열면 처음부터 센다).
   * 턴 요약 수가 아니라 take_action 수로 센다 (PT48: 턴 요약을 안 쓰는 판에는 알림이 오지 않았다).
   * zone은 세기 시작한 구역, 알린 뒤에는 알린 때의 구역 (PT47·48: 같은 구역 안에서 "구역이 바뀌었다"가 되풀이됐다)
   */
  #sceneNudge: { sceneCount: number; calls: number; zone: string | null; saidAt: number | null } | null = null;

  /** 직전 take_action을 시작할 때 장면에 있던 사람 (턴 요약 꼬리표, 12-378). 세션 안에서만 */
  #lastTurnPeople: string[] | null = null;
  /** 마지막 장면 요약 뒤로 take_action을 시작할 때 장면에 한 번이라도 있던 사람 (장면 요약 꼬리표, 12-378). 세션 안에서만 */
  #sceneAttendees = new Set<string>();

  /** 장면 요약을 남길 때인지: 마지막 장면 요약 뒤로 턴이 많이 쌓였거나 구역이 바뀌었으면 한 줄. 한 번 알린 뒤에는 SCENE_NUDGE_AGAIN 턴 간격 */
  #sceneSummaryNudge(): string | null {
    const sceneCount = this.summaries({ kind: "scene" }).length;
    const zone = this.state().playerZone ?? null;
    if (this.#sceneNudge?.sceneCount !== sceneCount) this.#sceneNudge = { sceneCount, calls: 0, zone, saidAt: null };
    const n = this.#sceneNudge;
    n.calls++;
    const zoneChanged = n.calls >= SCENE_NUDGE_ZONE_TURNS && !!n.zone && n.zone !== zone;
    if (n.calls < SCENE_NUDGE_TURNS && !zoneChanged) return null;
    if (n.saidAt !== null && n.calls < n.saidAt + SCENE_NUDGE_AGAIN) return null;
    n.saidAt = n.calls;
    n.zone = zone;
    const why = zoneChanged ? "구역이 바뀌었다" : `마지막 장면 요약 뒤로 턴이 ${n.calls}개 쌓였다`;
    return `(장면 요약: ${why}. 지금 장면이 매듭지어졌으면 서술을 마친 뒤 record_turn_summary로 ${SCENE_SUMMARY_MAX}자 안에 남긴다. 누구와 무엇을 했는지, 약속과 조건, 다음에 할 일만)`;
  }

  /**
   * 요약을 남긴다. 꼬리표(12-371): 턴 요약은 그 턴 내내 장면에 있던 사람(at.people, executeTool이 정한다).
   * 장면 요약은 지금 장면 사람에, 마지막 장면 요약 뒤 턴 요약들의 꼬리표를 더한다 (PT47: 여러 장면을 줄일 때 함께한 사람이 빠졌다)
   */
  recordSummary(kind: TurnSummary["kind"], raw: string, at?: { turn: number; time: number; people?: readonly string[] }): void {
    const state = this.state();
    // 주인공이 이름을 모르는 사람은 호칭으로 남긴다 (12-375, PT48 a: GM 지침에서 본 "최선희"가 일지에 남았다)
    const text = maskUnknownNames(state, this.content, raw.trim());
    // 요약에 이름만 나온 사람은 더하지 않는다 (PT49 a·c: 그 자리에 없던 사람에게 장면이 붙었다)
    const people = new Set<string>(at?.people ?? state.scene.present);
    if (kind === "scene") {
      const all = this.summaries();
      for (let i = all.length - 1; i >= 0 && all[i]!.kind !== "scene"; i--) for (const id of all[i]!.people ?? []) people.add(id);
      // 그 장면 동안 한 번이라도 곁에 있던 사람 (PT49 c 고칠 안)
      for (const id of this.#sceneAttendees) people.add(id);
      this.#sceneAttendees = new Set();
    }
    this.#repo.appendSummary({
      kind,
      text: text.trim(),
      turn: at?.turn ?? state.turn,
      time: at?.time ?? state.time,
      mode: this.mode,
      characterId: state.playerId,
      // 함께 겪은 일 (12-371): 그때 장면에 있던 사람과 구역을 꼬리표로
      people: [...people],
      zone: state.playerZone,
    });
    this.#syncMemory();
  }

  /**
   * 요약 기록 (오래된 것부터). 기본은 현재 캐릭터의 것만 (새 캐릭터는 이전 캐릭터의 기억을 모른다).
   * all이면 모든 캐릭터의 것 (memory 색인은 knownBy로 거른다)
   */
  summaries(options: { kind?: TurnSummary["kind"]; limit?: number; all?: boolean } = {}): TurnSummary[] {
    const state = this.state();
    // 캐릭터 id가 없던 이전 요약은 첫 캐릭터의 것이다
    const first = state.chronicle[0]?.characterId ?? state.playerId;
    const list = this.#repo
      .summaries(options.kind ? { kind: options.kind } : {})
      .filter((s) => options.all || (s.characterId || first) === state.playerId);
    return options.limit === undefined ? list : list.slice(-options.limit);
  }

  /** 다음 캐릭터 후보 (사망한 뒤에만) */
  /** 이어 갈 수 없는 시나리오(튜토리얼)에서 주인공이 죽어 이 판이 끝났는지 */
  storyEnded(): boolean {
    return storyEnded(this.state(), this.content);
  }

  /** 판이 끝난 까닭과 GM 안내 */
  storyEndedText(): string {
    return storyEndedText(this.state(), this.content);
  }

  successionOptions(): SuccessionOption[] {
    return successionOptions(this.state(), this.content);
  }

  /**
   * 사망 뒤 다음 캐릭터로 이어 간다. 대화 기록에 경계를 남겨, GM이 이전 캐릭터의 서술을 이어받지 않게 한다
   */
  chooseNextCharacter(
    choice: string,
    name: string | null = null,
    character?: CharacterChoice,
  ): { ok: true; text: string } | { ok: false; error: string } {
    const ctx = this.ctx();
    const seenBefore = visibleOf(this.state(), this.content);
    const result = switchCharacter(ctx, choice, name, character);
    if (!result.ok) return result;
    const heir = this.state().characters[this.state().playerId]!;
    this.appendTranscript([{ kind: "note", text: `— ${heir.name}의 이야기가 시작된다 —`, characterSwitch: true }]);
    runAfterTimeAdvance(ctx); // 구역, 오늘의 임무, 이야기
    this.#repo.saveSnapshot();
    this.#syncMemory();
    // 앞 주인공의 임무·동행·상관이 어떻게 됐는지 (공통 규칙 9, 플레이 테스트 13: 분대장이 죽은 뒤 분대와 임무가 어디로 갔는지 몰랐다)
    const changed = changeNotices(seenBefore, visibleOf(this.state(), this.content), this.state(), this.content, result.text);
    return { ok: true, text: `${result.text}${changed.length ? `\n${changed.join("\n")}` : ""}

## 현재 장면
${this.sceneForGm()}` };
  }

  chronicleText(): string {
    return formatChronicle(this.state(), this.content).join("\n").trimEnd();
  }

  /** 새 세션의 GM이 이어 갈 수 있게: 최근 장면 요약 몇 개 + 마지막 장면 뒤의 턴 요약들 */
  recap(): string {
    const scenes = this.summaries({ kind: "scene", limit: RECAP_SCENES });
    const scene = scenes.at(-1);
    const turns = this.summaries({ kind: "turn", limit: RECAP_TURNS }).filter((t) => !scene || t.turn > scene.turn);
    if (!scene && turns.length === 0) return "";
    const lines: string[] = [];
    for (const s of scenes) lines.push(`장면 요약 (${formatTime(s.time)}): ${s.text}`);
    for (const t of turns) lines.push(`- ${formatTime(t.time)}: ${t.text}`);
    return `지난 이야기:\n${lines.join("\n")}`;
  }

  /** GM에게 보여 줄 현재 장면 (정보 필터 적용) */
  /** 장면 정보 전체. 이번 세션의 GM이 받은 것으로 기억한다 (다음부터 바뀐 것만 보낼 기준) */
  #openingNotes: string[] = [];
  /** 세계를 열 때 처리한 일 (지난번 뒤에 일어난 일) */
  setOpeningNotes(lines: readonly string[]): void {
    this.#openingNotes = [...lines];
  }
  /** 세계를 열 때 처리한 일을 한 번 꺼낸다 */
  takeOpeningNotes(): string[] {
    const out = this.#openingNotes;
    this.#openingNotes = [];
    return out;
  }

  sceneForGm(): string {
    const sections = describePlayerSections(this.state(), this.content, this.summaries());
    this.#rememberScene(sections);
    return [this.#takeScreenNote(), ...sections.map((s) => s.text)].filter(Boolean).join("\n\n");
  }

  /**
   * 상태 화면에서 플레이어가 한 일 (창고·장비·스킬). GM은 화면을 보지 못하니 다음 tool 결과·장면 정보 앞에 한 번 알린다
   * (PT: 화면에서 담요를 사물함에 넣은 뒤 "사물함을 본다"에 GM이 빈 사물함을 서술했다).
   * 조작을 하나하나 적지 않는다: 첫 조작 전의 창고·장비를 기억해 두고 알릴 때 비교해 바뀐 것만 (넣었다 꺼낸 것은 빠진다). 메모리에만 둔다
   */
  #screenBefore: { stash: Record<string, Record<string, number>>; equipped: Record<string, string | null> } | null = null;
  #screenSkills: string[] = [];
  #fromScreen = false;
  #onScreen<T extends { ok: boolean }>(run: () => T, skillNote?: (r: T) => string): T {
    const me = this.state().characters[this.state().playerId];
    if (!this.#screenBefore && me) this.#screenBefore = { stash: structuredClone(this.state().stashes[me.id] ?? {}), equipped: this.#equippedNow() };
    this.#fromScreen = true;
    let r: T;
    try {
      r = run();
    } finally {
      this.#fromScreen = false;
    }
    if (r.ok && skillNote) this.#screenSkills.push(skillNote(r));
    return r;
  }
  #equippedNow(): Record<string, string | null> {
    const me = this.state().characters[this.state().playerId];
    if (!me) return {};
    return Object.fromEntries(GEAR_SLOTS.map((slot) => [slot, equippedItem(me, slot)]));
  }
  #takeScreenNote(): string {
    const before = this.#screenBefore;
    const skills = this.#screenSkills;
    this.#screenBefore = null;
    this.#screenSkills = [];
    const me = this.state().characters[this.state().playerId];
    if (!me || (!before && !skills.length)) return "";
    const name = (id: string) => this.content.items[id]?.name ?? id;
    const listed = (m: Map<string, number>) => [...m].map(([id, n]) => `${name(id)}${n > 1 ? ` ×${n}` : ""}`).join(", ");
    const parts: string[] = [];
    if (before) {
      const now = this.state().stashes[me.id] ?? {};
      for (const zone of new Set([...Object.keys(before.stash), ...Object.keys(now)])) {
        const put = new Map<string, number>();
        const took = new Map<string, number>();
        const a = before.stash[zone] ?? {};
        const b = now[zone] ?? {};
        for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
          const d = (b[id] ?? 0) - (a[id] ?? 0);
          if (d > 0) put.set(id, d);
          if (d < 0) took.set(id, -d);
        }
        const where = `${this.content.locations[zone]?.name ?? zone}에 맡긴 곳`;
        if (put.size) parts.push(`${where}에 넣었다: ${listed(put)}`);
        if (took.size) parts.push(`${where}에서 꺼냈다: ${listed(took)}`);
      }
      const eq = this.#equippedNow();
      for (const slot of GEAR_SLOTS) {
        const was = before.equipped[slot] ?? null;
        const is = eq[slot] ?? null;
        if (was === is) continue;
        if (was) parts.push(`${name(was)} ${slot === "weapon" ? "내려놓음" : "벗음"}`);
        if (is) parts.push(`${name(is)} ${slot === "weapon" ? "듦" : "걸침"}`);
      }
    }
    parts.push(...skills.filter(Boolean));
    return parts.length ? `(플레이어가 상태 화면에서 한 일: ${parts.join(" / ")}. 지금 상태는 이것을 따른다)` : "";
  }


  /**
   * 행동 뒤의 장면 정보 (기획서 11.6 토큰): 지난번 GM에게 보낸 뒤 바뀐 덩어리만 보낸다.
   * 처음, 날짜·전투·주인공이 바뀌었을 때, SCENE_FULL_EVERY턴마다는 전체를 보낸다.
   * 구역을 옮겨도 바뀐 덩어리만 보낸다 (12-62): 구역·이 구역의 사람·엑스트라 틀이 바뀐 덩어리로 실린다
   */
  sceneUpdate(): string {
    const state = this.state();
    const sent = this.#sent;
    const anchor = this.#sceneAnchor();
    if (!sent || sent.anchor !== anchor || state.turn - sent.turn >= SCENE_FULL_EVERY) return this.sceneForGm();
    const sections = describePlayerSections(state, this.content, this.summaries());
    const prev = new Map(sent.sections);
    const changed = sections.filter((s) => s.key === "status" || sent.sections.get(s.key) !== s.text);
    const gone = [...sent.sections.keys()].filter((k) => !sections.some((s) => s.key === k));
    for (const s of changed) sent.sections.set(s.key, s.text);
    for (const k of gone) sent.sections.delete(k);
    // 비어 있는 덩어리는 목록에 넣지 않는다 (플레이 테스트 12: 내용 없는 "재난"이 목록에 나왔다)
    // 열린 이야기 없이 즉흥 이야기 자리만 있으면 그 이름으로 (PT15: 열린 이야기가 없는데 "진행 중인 이야기"가 그대로라고 나왔다)
    const label = (k: string) => (k === "storylet" && !state.activeStorylet ? "즉흥 이야기 자리" : SCENE_SECTION_LABELS[k] ?? k);
    // 사라진 덩어리는 보낸 때의 글로 이름을 정한다 (12-261, PT16: 방금 끝난 이야기가 "이제 없음: 즉흥 이야기 자리"로 나왔다)
    const goneLabel = (k: string) => (k === "storylet" ? ((prev.get(k) ?? "").trimStart().startsWith("즉흥 이야기 자리") ? "즉흥 이야기 자리" : (SCENE_SECTION_LABELS[k] ?? k)) : (SCENE_SECTION_LABELS[k] ?? k));
    const same = sections.filter((s) => !changed.includes(s) && s.text.trim() !== "").map((s) => label(s.key));
    return [
      ...changed.map((s) => personDiff(s.key, prev.get(s.key), s.text)),
      ...(gone.length ? [`(이제 없음: ${gone.map((k) => goneLabel(k)).join(", ")})`] : []),
      ...(same.length ? [`(그대로라 다시 싣지 않음: ${same.join(", ")}. 전체가 필요하면 get_scene)`] : []),
    ].join("\n\n");
  }

  #sent: { sections: Map<string, string>; turn: number; anchor: string } | null = null;

  /** 이것이 바뀌면 장면 전체를 다시 보낸다 */
  #sceneAnchor(): string {
    const s = this.state();
    // 이야기가 열리고 끝나는 것은 기준이 아니다: 이야기 덩어리와 등장인물 카드가 바뀐 덩어리로 실린다 (토큰, 12-42)
    return [dayOf(s.time), s.battle ? "battle" : "", s.playerId].join("|");
  }

  #rememberScene(sections: readonly SceneSection[]) {
    this.#sent = { sections: new Map(sections.map((s) => [s.key, s.text])), turn: this.state().turn, anchor: this.#sceneAnchor() };
  }

  /** 검색하는 캐릭터 (정보 필터 기준). 플래그는 시나리오 플래그 시스템이 생기면 채운다 */
  viewer(): Viewer {
    const state = this.state();
    const player = state.characters[state.playerId];
    // 시나리오 플래그(스토리렛이 세운다)가 secret:<flag> lore를 연다
    return { characterId: state.playerId, factionId: player?.factionId ?? "", flags: new Set(state.flags[state.playerId] ?? []) };
  }

  /**
   * memory 검색 (기획서 11.4): 현재 캐릭터가 보거나 전해 들은 기억만. 캐릭터가 바뀌면 이전 캐릭터의 기억은 나오지 않는다.
   */
  async searchMemory(query: string, purpose: RetrievalRecord["purpose"], options?: SearchOptions): Promise<LoreSearch> {
    if (!this.#memory) return { hits: [], trace: null, error: "memory 색인이 없다" };
    let result: LoreSearch;
    try {
      result = await this.#memory.search(query, this.viewer(), options);
    } catch (err) {
      return { hits: [], trace: null, error: err instanceof Error ? err.message : String(err) };
    }
    if (result.trace && !this.#closed) {
      const state = this.state();
      this.#repo.appendRetrieval({ turn: state.turn, time: state.time, mode: this.mode, collection: "memory", purpose, trace: result.trace });
    }
    return result;
  }

  /**
   * lore 검색 (기획서 11.4). 현재 캐릭터가 볼 수 있는 청크만 돌려주고, 무엇이 왜 들어갔는지 기록한다.
   * 기록은 게임 상태를 바꾸지 않는다.
   */
  async searchLore(query: string, purpose: RetrievalRecord["purpose"]): Promise<LoreSearch> {
    if (!this.#lore) return { hits: [], trace: null, error: "lore 색인이 없다" };
    const result = await this.#lore.search(query, this.viewer());
    if (result.trace && !this.#closed) {
      const state = this.state();
      this.#repo.appendRetrieval({ turn: state.turn, time: state.time, mode: this.mode, collection: "lore", purpose, trace: result.trace });
    }
    // 바꾼 인물 이름은 lore 글에도 (색인은 월드 공용이라 꺼낼 때 바꾼다, 12-260)
    const swaps = Object.values(this.state().nameSwaps ?? {});
    if (!swaps.length) return result;
    return { ...result, hits: result.hits.map((h) => ({ ...h, text: swaps.reduce((t, s) => t.split(s.from).join(s.to), h.text) })) };
  }

  retrievals(limit?: number): RetrievalRecord[] {
    return this.#repo.retrievals(limit);
  }

  /**
   * 정보 명령어 (읽기 전용, 시간을 쓰지 않는다).
   * !일지에 검색어가 있으면 memory 컬렉션을 의미 검색한다 (현재 캐릭터의 기억만).
   */
  async runCommand(input: string): Promise<string> {
    const [word = "", ...rest] = stripCommandPrefix(input).split(/\s+/);
    const query = rest.join(" ").trim();
    const journal = COMMANDS.find((c) => c.id === "journal")!;
    let memoryHits: { text: string }[] | null = null;
    // ?일지 2처럼 숫자 하나면 쪽 번호라 검색하지 않는다
    if (query && !/^\d+$/.test(query) && this.#memory && (journal.name === word || journal.aliases.includes(word))) {
      memoryHits = (await this.searchMemory(query, "recall", { topK: 8, charBudget: 4000 })).hits;
    }
    return runCommand(input, { state: this.state(), content: this.content, summaries: this.summaries(), memoryHits, prefix: commandPrefixFor(this.mode) });
  }

  /** 빨리감기: 지정한 시간대가 될 때까지 기다린다 (끼어들기가 생기면 멈춤). take_action과 같은 경로다 */
  fastForward(until: TimeSegment, ignoreStory = false): ReturnType<GameWorld["executeTool"]> {
    return this.executeTool("take_action", {
      // 열린 이야기를 두고 기다린다 (PT47·48: 거절 문구가 권하는 ignore_story를 fast_forward에 넣을 수 없었다)
      ...(ignoreStory ? { ignore_story: true } : {}),
      intent: "기다린다",
      check: null,
      activity: { kind: "wait", until },
      deed: null,
      target: null,
      narration_summary: null, for_mission: false,
    });
  }

  /**
   * 메모 (12-75): 상태 화면의 메모 탭과 ?메모가 쓴다. 게임 시간을 쓰지 않는다.
   * text: 통째로 바꾼다 (화면). 채팅의 "?메모 …" 적기는 memoCommand
   */
  setMemo(text: unknown): MemoResult {
    if (typeof text !== "string") return { ok: false, error: "메모는 글로 보낸다." };
    return writeMemo(this.ctx().store, this.content, "replace", text);
  }

  /**
   * 창고 (12-149): 상태 화면에서 물건 하나를 넣거나 꺼낸다. 게임 시간을 쓰지 않는다. 규칙은 core engine/stash.ts (GM의 stash tool과 같다).
   * 바뀐 것은 GM의 다음 tool 결과 앞에 한 줄로 알린다 (#takeScreenNote)
   */
  moveStash(input: unknown): { ok: true; text: string } | { ok: false; error: string } {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const { direction, itemId, quantity } = o;
    if ((direction !== "put" && direction !== "take") || typeof itemId !== "string" || !Number.isInteger(quantity) || (quantity as number) < 1) {
      return { ok: false, error: "direction(put·take), itemId, quantity(1 이상)로 보낸다." };
    }
    const tracked = this.#tracked(() => this.#onScreen(() => moveStash(this.ctx(), direction, [{ item_id: itemId, quantity: quantity as number }])));
    const r = tracked.value;
    if (!r.ok) return r;
    // 꺼낸 뒤 짐이 한도를 넘었으면 다음 tool 결과에서 GM이 알린다 (stashHint). 여기서는 화면만 바뀐다
    this.#repo.saveSnapshot();
    return { ok: true, text: r.lines.join(" ") };
  }

  /**
   * 장비 착용·해제 (12-139): 상태 화면에서 무기를 들거나 방어구를 입고 벗는다. GM의 equip tool과 같은 규칙으로 돌리고,
   * 결과는 대화 기록에 남아 GM이 다음 장면에서 본다. 시간은 거의 들지 않는다
   */
  equip(input: unknown): { ok: true; text: string } | { ok: false; error: string } {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const itemId = typeof o.itemId === "string" ? o.itemId : null;
    const slot = typeof o.slot === "string" ? o.slot : null;
    const bagId = typeof o.bagId === "string" ? o.bagId : null;
    if (!itemId && !slot && !bagId) return { ok: false, error: "itemId(입기·들기·메기) 또는 slot(벗기)으로 보낸다." };
    const out = this.#onScreen(() => this.executeTool("equip", { item_id: itemId, slot: itemId || bagId ? null : slot, bag_id: bagId }));
    if (!out.ok) return { ok: false, error: out.error };
    this.#repo.saveSnapshot();
    return { ok: true, text: out.resultText };
  }

  /**
   * 물건 옮기기 (공통 규칙 26, 상태 화면 팝오버): 맨몸·가방·바닥·창고 사이로. 게임 시간을 쓰지 않는다. 규칙은 core engine/stash.ts moveItem.
   * 바닥·가방으로 옮긴 것은 GM의 다음 tool 결과 앞에 한 줄로 알린다
   */
  moveItem(input: unknown): { ok: true; text: string } | { ok: false; error: string } {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const { itemId, quantity, from, to } = o;
    const place = (v: unknown): v is ItemPlace => typeof v === "string" && (["body", "ground", "stash"].includes(v) || /^(bag|newbag):[A-Za-z0-9_]+$/.test(v));
    if (typeof itemId !== "string" || !Number.isInteger(quantity) || (quantity as number) < 1 || !place(from) || !place(to)) {
      return { ok: false, error: "itemId, quantity(1 이상), from·to(body·ground·stash·bag:<id>·newbag:<아이템>)로 보낸다." };
    }
    const bagId = typeof o.bagId === "string" ? o.bagId : null;
    const stashOnly = (from === "stash" || from === "body") && (to === "stash" || to === "body");
    const tracked = this.#tracked(() => this.#onScreen(() => moveItem(this.ctx(), { itemId, quantity: quantity as number, from, to, bagId }), (r) => (r.ok && !stashOnly ? r.lines.join(" ") : "")));
    const r = tracked.value;
    if (!r.ok) return r;
    this.#repo.saveSnapshot();
    return { ok: true, text: r.lines.join(" ") };
  }

  /**
   * 스킬 올리기 (12-139): 상태 화면에서 레벨업(스킬 포인트)으로 스킬 하나를 +1. GM의 learn_skill tool과 같은 규칙으로 돌리고,
   * 결과는 대화 기록에 남아 GM이 본다. 게임 시간을 쓰지 않는다
   */
  learnSkill(input: unknown): { ok: true; text: string } | { ok: false; error: string } {
    const skill = input && typeof input === "object" ? (input as { skill?: unknown }).skill : undefined;
    if (typeof skill !== "string") return { ok: false, error: "올릴 스킬(skill)을 보낸다." };
    const out = this.#onScreen(() => this.executeTool("learn_skill", { skill }), (o) => (o.ok ? o.resultText : ""));
    if (!out.ok) return { ok: false, error: out.error };
    this.#repo.saveSnapshot();
    return { ok: true, text: out.resultText };
  }

  /** 얼굴 고르기 기회 (12-139): 얼굴 없는 주인공이 시트에서 한 번 고른다. 규칙은 core game/portrait.ts */
  choosePortrait(id: unknown): { ok: true } | { ok: false; error: string } {
    const r = choosePortrait(this.ctx().store, this.content, id);
    if (r.ok) this.#repo.saveSnapshot();
    return r;
  }

  /** "?메모 내용"(덧붙이기), "?메모 고침 내용", "?메모 지움"이면 메모를 적고 결과를 돌려준다. 메모 적기가 아니면 null (읽기는 runCommand) */
  memoCommand(input: string): string | null {
    const cmd = parseMemoCommand(input);
    if (!cmd) return null;
    const r = writeMemo(this.ctx().store, this.content, cmd.mode, cmd.text);
    if (!r.ok) return r.error;
    const done = cmd.mode === "clear" ? "메모를 지웠습니다." : cmd.mode === "replace" ? "메모를 고쳤습니다." : "메모에 적었습니다.";
    return `${done}\n\n${r.text || "(비어 있음)"}`;
  }

  /** 세계 설정 (수위, 대화 형식). 상태 화면의 설정 창이 읽는다 */
  options(): GameState["options"] {
    return this.state().options;
  }

  /**
   * 세계 설정을 바꾼다 (상태 화면의 설정 창, 12-63). GM은 다음 장면 정보에서 바뀐 설정을 받는다.
   * 게임 시간을 쓰지 않는다
   */
  setOptions(patch: unknown): { ok: true; options: GameState["options"]; changed: string[] } | { ok: false; error: string } {
    const parsed = gameOptionsPatchSchema.safeParse(patch);
    if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => i.message).join(" ") };
    const changed = setGameOptions(this.ctx(), parsed.data);
    return { ok: true, options: this.options(), changed };
  }

  /** 상태 화면의 시트. 일지 탭에는 ?일지와 같은 현재 캐릭터의 요약 기록을 최근 것부터 (더 오래된 것은 journalPage로) */
  playerView(): PlayerView {
    const { entries, total } = this.journalPage();
    return { ...buildPlayerView(this.state(), this.content), journal: entries, journalTotal: total };
  }

  /**
   * 일지 한 묶음 (최근 것부터). before: 이 순번(오래된 것부터 0) 앞의 것만. 상태 화면의 더보기가 쓴다.
   * key는 전체 기록에서의 순번이라 새 기록이 쌓여도 바뀌지 않는다
   */
  journalPage(before?: number, limit = SHEET_JOURNAL): { entries: PlayerView["journal"]; total: number } {
    const all = this.summaries();
    const end = Math.max(0, Math.min(before ?? all.length, all.length));
    const start = Math.max(0, end - limit);
    const entries = all
      .slice(start, end)
      .map((s, i) => ({ key: `${start + i}:${s.turn}:${s.kind}`, index: start + i, timeLabel: formatTime(s.time), scene: s.kind === "scene", text: s.text.replace(/\s+/g, " ") }))
      .reverse();
    return { entries, total: all.length };
  }

  /** 전황 지도 (디버그 전용): 정보 필터를 거치지 않은 진짜 전쟁 상태. 상태 화면의 TRPG_DEBUG=1에서만 쓴다 */
  warMapView(): WarMapView {
    return buildWarMapView(this.state(), this.content);
  }

  /** 화면 머리: 시나리오 이름과 시작 장면 */
  intro(): { worldId: string; scenarioName: string; opening: string } {
    const state = this.state();
    const role = this.content.roles[state.roleId];
    // 계승한 캐릭터는 역할의 시작 장면 대신 짧은 안내
    const opening = state.chronicle.length === 0 ? (role?.opening_scene ?? "") : `${state.characters[state.playerId]?.name ?? ""}의 이야기가 이어진다.`;
    return { worldId: this.id, scenarioName: this.content.scenario.name, opening };
  }

  saveSnapshot(): void {
    this.#repo.saveSnapshot();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    void this.#memory?.close();
    try {
      this.#repo.saveSnapshot();
      this.#repo.close();
    } finally {
      this.#release();
    }
  }
}

/**
 * 장면 인물·아는 인물 덩어리는 사람 단위로 비교해 바뀐 사람만 싣는다 (12-241, 플레이 테스트 13: 분대원 한 명이 바뀌어도
 * 넷의 카드 전체가, 구역을 옮기면 아는 인물 스무 명이 결과마다 되풀이됐다). 장면 인물은 카드(빈 줄로 나뉨), 아는 인물은 줄 단위
 */
function personDiff(key: string, before: string | undefined, now: string): string {
  if (!before || (key !== "present" && key !== "known")) return now;
  const split = (t: string) => (key === "present" ? t.split("\n\n") : t.split("\n"));
  const old = new Set(split(before));
  const units = split(now);
  const fresh = units.filter((u, i) => i === 0 || !old.has(u));
  const same = units.length - fresh.length;
  return same > 0 ? [...fresh, `(그대로인 ${same}${key === "present" ? "명의 카드는" : "줄은"} 다시 싣지 않음. 전체가 필요하면 get_scene)`].join(key === "present" ? "\n\n" : "\n") : now;
}
