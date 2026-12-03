import { lightFire } from "./climate.ts";
import { isCreature } from "../game/kinds.ts";
import { activeCompanions } from "../game/companions.ts";
import { confineByOwn } from "./care/quarantine.ts";
import { settingBrokeThisTurn } from "../rules/self.ts";
import { blameSuspended } from "../rules/blame.ts";
import { leaveMissionsBehind } from "./missionTools.ts";
import { heldOf, pausedWhileHeld, heldSeenTopic } from "../rules/held.ts";
import { admissionOf, admitsAsGuest, askedPost, firstOfferAt, postFor, postRank, reofferAt, squadPost } from "../rules/admission.ts";
import { bleedFromHarm } from "./bleeding.ts";
import { equippedItem, wearItem } from "./gear.ts";
import { carriedCount, itemCarriers } from "../game/companions.ts";
import { isInfected } from "../game/kinds.ts";
import { activeMissionOf, atMissionPlace } from "../game/missions.ts";
import { springEnemyAmbush } from "./ambush.ts";
import { formSquad, refugeeToSquad } from "./promotion.ts";
import { soak } from "./climate.ts";
import { prepareDisaster } from "./disasters.ts";
import { nudgeAgenda } from "./agenda.ts";
import { recentlyDeadComrade } from "./legacy.ts";
import { setResolve, stepResolve } from "./resolve.ts";
import { advanceSaga, endSaga, engageSaga, markSaga, noteSaga, recordSagaScene, SAGA_TAG, sagaLead, type SagaEffectApplier } from "../rules/saga.ts";
import { captureNpc, capturePlayer, releasePlayer } from "./captivity.ts";
import { onSpotted, ownOffense, threatStaysOnMiss } from "../rules/consequence.ts";
import { rankName } from "../game/ranks.ts";
import { exposeToFatigue } from "./fatigue.ts";
import { barrierRise, baseInfestation, infestationOf } from "../game/infestation.ts";
import { exposeToCold } from "./climate.ts";
import { runAfterTimeAdvance } from "./turnStart.ts";
import { TIE_LABELS, tieKnown, tiesOf } from "../game/ties.ts";
import { dayOf, formatTime, MINUTES_PER_DAY, routeMinutes } from "../rules/time.ts";
import { harmTrack} from "../scenario/scenario.ts";
import { changeCondition, shakeNerves } from "./body.ts";
import { disposition, neighbors } from "../sim/war.ts";
import { createExtraCharacter } from "./extras.ts";
import { castOrFirst, EXTRA_CAST_PREFIX, dedupeAlias, storyletAllowed, inCrisis, isMature, storyletOf, WORLD_TAG } from "../story/storylets.ts";
import { isMust, justHadStory, storyText } from "../rules/storySlot.ts";
import {hereWithMe, placeById, storyIndoor, storySummonsTo, movePlayer, STEP_MINUTES, stepsBetween, whereIs, whereLabel, currentPlace, arrivalPlace, nearestRoad, knowsPlace, placeHint, PLACE_HINT_RUMOR_CHANCE } from "../rules/place.ts";
import { improviseStorylet, lapseImprovSlot, openImprovSlot, shouldImprovise } from "./improvStory.ts";
import { joinRole } from "../game/customStart.ts";
import { z } from "zod";
import { knowsName, playerCalls, hasMet } from "../game/acquaintance.ts";
import { withCharm } from "./charm.ts";
import { changeRelation, storyRegard } from "../rules/regard.ts";
import { enterScene, noteFirstMeeting } from "./extras.ts";
import { changeStanding, gainMeritXp } from "./growth.ts";
import type { Content, StoryletContent, StoryletEffect } from "../content/schemas.ts";
import { BELIEF_SOURCE_LABELS } from "../game/belief.ts";
import { roleOf, type GameState } from "../game/state.ts";
import { DEED_TAG_LABELS, RELATION_AXIS_LABELS } from "../game/reputation.ts";
import { CHECK_OUTCOME_LABELS, type CheckOutcome } from "../rules/check.ts";
import { moveLabel } from "../scenario/scenario.ts";
import type { InterruptCheck } from "../sim/fastForward.ts";
import { WAR_INTEL_TOPIC } from "./warTools.ts";
import {
  choiceAvailable,
  eligibleStorylets,
  fillStorylet,
  MISSION_PLACE_STORY_BOOST,
  pickCast,
  pickStorylet,
  roadStorylets,
  isThreat,
  routeDanger,
  storyletVars,
  storyletWindow,
} from "../story/storylets.ts";
import { josa, sentence, type JosaPair } from "../text.ts";
import { learn, recordDeed } from "./reputationTools.ts";
import { leveragesOn } from "./leverage.ts";
import { commanderOf } from "../game/missions.ts";
import { defineTool, type ToolContext, type ToolDisplayEvent, DEATH_GUIDE } from "./toolkit.ts";
import {onOwnLand, ownedBy, baseOfNow, hostileLand } from "../rules/home.ts";
import { reduceHarm } from "../rules/damage.ts";
import { learned } from "../rules/skill.ts";
import { routeCause } from "./felt.ts";
import { hearNews } from "../rules/news.ts";
import { toneDownLine } from "../rules/lens.ts";

/**
 * 스토리렛 연결 (기획서 10.3).
 * - 시간이 흐른 뒤: 진행 중인 것이 오래되면 지나가고, 간격이 지났으면 조건이 맞는 것 하나를 연다
 * - GM은 상태의 "진행 중인 이야기"를 연출하고, 플레이어의 선택이 분명해지면 resolve_storylet으로 알린다
 * - 효과는 콘텐츠가 정한 것만 코드가 적용한다 (원칙 2)
 */

/**
 * 진행 중인 이야기를 끝낸다 (시간이 지났거나, 자리를 떴거나, 전투가 벌어졌을 때).
 * 이야기 때문에 들어온 배역은 장면을 떠난다
 */
export function endActiveStorylet(ctx: ToolContext, reason: string): ToolDisplayEvent[] {
  const { store, content } = ctx;
  const active = store.getState().activeStorylet;
  if (!active) return [];
  const s = storyletOf(store.getState(), content, active.id);
  store.append({ type: "storylet_expired", storyletId: active.id });
  const displays: ToolDisplayEvent[] = [];
  for (const [key, id] of Object.entries(active.cast)) {
    // 이야기가 데려온 이름 없는 사람·짐승(배역의 extra)도 함께 물러난다 (PT40 분대장 [막힘]: 외면한 이야기의 감염체가 남아 보초를 막았다)
    const spec = s?.cast[key];
    if (!(spec?.enter || (spec && "extra" in spec && spec.extra)) || !store.getState().scene.present.includes(id)) continue;
    store.append({ type: "npc_left", npcId: id });
    displays.push({ type: "presence", npcName: playerCalls(store.getState(), content, id), action: "leave" });
  }
  if (s) displays.push({ type: "storylet", event: "expired", title: storyTitle(store.getState(), content, s), detail: reason });
  return displays;
}

/** 기한 전에 시작한 행동(이야기 선택지의 판정)이 기한을 넘겨 끝나도 이만큼은 이야기를 붙잡아 둔다 (B6, 플레이 테스트 9) */
const EXPIRE_GRACE_MINUTES = 120;

export function runStorylets(ctx: ToolContext, options: { urgentOnly?: boolean; actionStartedAt?: number } = {}): ToolDisplayEvent[] {
  const { store, content, rng } = ctx;
  const displays: ToolDisplayEvent[] = [];
  let state = store.getState();
  const active = state.activeStorylet;
  const heldByAction = !!active && options.actionStartedAt !== undefined && options.actionStartedAt < active.expiresAt && state.time < active.expiresAt + EXPIRE_GRACE_MINUTES;
  if (active && state.time >= active.expiresAt && !heldByAction) {
    displays.push(...endActiveStorylet(ctx, "지나갔다"));
    state = store.getState();
  }
  // 쓰지 않은 즉흥 이야기 자리는 지나간다 (12-247)
  lapseImprovSlot(ctx);
  state = store.getState();
  const player = state.characters[state.playerId];
  const window = storyletWindow(state, content, state.time);
  if (!player || player.dead || window === "closed") return displays;
  const eligible = eligibleStorylets(state, content).filter((s) => storyletAllowed(state, content, s, window, state.time, options));
  // 고르는 차례 (PT36 사용자 결정, 세 판 모두 새 길목 이야기 0번: 한 번뿐인 공통 이야기가 길목에서도 늘 먼저 뽑혔다):
  // ① 꼭 열려야 하는 이야기·시나리오(역할)의 한 번뿐인 이야기 → ② 지금 자리에 묶인 이야기(장소 종류·구역·임무 자리, 한 번뿐이든 되풀이든) → ③ 어디서나 열리는 공통 이야기(한 번뿐인 것 먼저)
  // 큰 이야기의 이야기(공통 규칙 24)는 꼭 열려야 할 때(시작 사건·기한 이틀 안의 등뼈)만 맨 앞 묶음에: 시나리오 이야기를 밀어내지 않게 (자동 플레이: 약탈조원 시나리오 이야기가 하나만 열렸다)
  // 꼭이 아닌 큰 이야기의 이야기는 한 몫으로 맨 앞 묶음에 든다 (PT42 세 판: 시나리오 이야기가 늘 있어 2막 진실·5막 행렬이 이틀 넘게 안 열렸다).
  // 몫 하나라 시나리오 이야기를 밀어내지 않는다
  // 실마리 표가 가리키는 다음 걸음(기존 줄기의 이야기)도 이 몫에 든다 (PT43 수색대원)
  const sagaShare = eligible.filter((s) => (s.tags.includes(SAGA_TAG) || sagaLead(state, content, s)) && !isMust(state, s));
  const roleFixed = eligible.filter((s) => isMust(state, s) || (!s.repeatable && !s.tags.includes(WORLD_TAG) && !s.tags.includes(SAGA_TAG)));
  if (roleFixed.length && sagaShare.length) roleFixed.push(sagaShare[Math.floor(rng() * sagaShare.length)]!);
  const placed = eligible.filter((s) => !!s.when.place_kinds?.length || !!s.when.zones?.length || !!s.when.mission?.length);
  const worldFixed = eligible.filter((s) => !s.repeatable);
  const fixed = roleFixed.length ? roleFixed : placed.length ? placed : worldFixed;
  // 임무 자리에 있으면 그 자리에 묶인 이야기를 더 자주 (G4)
  const mission = activeMissionOf(state.missions, state.playerId);
  const atPlace = !!mission && !!state.playerZone && atMissionPlace(mission, state.playerZone, state.zones, state.factions);
  const boost = (s: StoryletContent) => (atPlace && s.when.zones?.includes(state.playerZone!) ? MISSION_PLACE_STORY_BOOST : 1);
  const storylet = pickStorylet(fixed.length ? fixed : eligible, rng, boost);
  if (!storylet) return displays;
  // 반복 이야기(템플릿)가 골리면 그 자리를 GM이 지은 이야기로 (12-247, scenario.improv)
  if (shouldImprovise(state, content, storylet, state.time)) return [...displays, ...openImprovSlot(ctx)];
  const cast = castOrFirst(state, content, storylet, rng);
  if (!cast) return displays;
  displays.push(...fireStorylet(ctx, storylet, cast));
  displays.push({ type: "storylet", event: "started", title: storyTitle(store.getState(), content, storylet), detail: setupText(store.getState(), content) });
  return displays;
}

/**
 * 이야기를 연다: 이름 없는 배역은 틀로 만들고, 발동을 기록하고, 배역을 장면에 들인다 (치트도 이것을 쓴다).
 * 시작 표시(storylet started)는 부르는 쪽이 붙인다
 */
export function fireStorylet(ctx: ToolContext, storylet: StoryletContent, picked: Record<string, string>): ToolDisplayEvent[] {
  const { store, content, rng } = ctx;
  const state = store.getState();
  const displays: ToolDisplayEvent[] = [];
  const cast = { ...picked };
  // 이름 없는 인물 배역: 틀로 캐릭터를 만든다 (능력·소지품은 틀에서 굴린다)
  for (const [key, id] of Object.entries(cast)) {
    if (!id.startsWith(EXTRA_CAST_PREFIX)) continue;
    const template = content.extras[id.slice(EXTRA_CAST_PREFIX.length)]!;
    const now = store.getState();
    const extraId = `ex_${now.nextExtraNo}`;
    const usedNames = new Set(Object.values(now.characters).map((c) => c.name));
    const label = storylet.cast[key]?.label ?? template.label;
    // 같은 틀의 다른 사람과 겉모습이 겹치지 않게 (12-262, PT17: 이야기 배역 감염체 둘이 같은 겉모습)
    const usedLooks = new Set(Object.values(now.characters).flatMap((c) => (c.extra ? [c.extra.look] : [])));
    store.append({ type: "extra_spawned", character: createExtraCharacter(content, template, { id: extraId, label, zone: now.playerZone, time: now.time, usedNames, usedLooks, ...(storylet.cast[key]?.gender ? { gender: storylet.cast[key]!.gender } : {}) }, rng) });
    // 장면에 든 배역 엑스트라도 처음 마주친 기억을 남긴다 (12-378, PT48·49: 이야기 배역이 "원래 알던 사이다"로 나왔다)
    noteFirstMeeting(ctx, extraId);
    cast[key] = extraId;
    // 같이 갇힌 사람: 주인공을 가둔 무리의 포로로 (갇힘이 남기는 사람, 시간대가 바뀌어도 장면에 남는다)
    const held = heldOf(store.getState().characters[store.getState().playerId]);
    if (storylet.cast[key]?.fellow_captive && held) captureNpc(ctx, extraId, held.by, held.zone);
  }
  // 이야기가 말하는 몸 상태를 진짜로 (플레이 테스트 12: "다리가 깔렸다", "굶었다"인데 상태는 멀쩡했다). 이미 더 나쁘면 그대로
  for (const [key, id] of Object.entries(cast)) {
    for (const [track, level] of Object.entries(storylet.cast[key]?.starts ?? {})) {
      const levels = content.scenario.condition_tracks.find((t) => t.id === track)?.levels ?? [];
      const now = store.getState().characters[id];
      const want = levels.findIndex((l) => l.id === level);
      const have = Math.max(0, levels.findIndex((l) => l.id === now?.conditions[track]));
      if (now && !now.dead && want > have) changeCondition(ctx, id, track, want - have, "story", storyTitle(store.getState(), content, storylet));
    }
  }
  // 이름표로 기억해 둔다 (다음 이야기에서 recall로 다시 부른다)
  for (const [key, id] of Object.entries(cast)) {
    const keep = storylet.cast[key]?.keep;
    if (keep) store.append({ type: "extra_kept", key: keep, characterId: id });
  }
  // 큰 이야기의 이야기면 이 주인공이 발을 들였다 (계승자 이야기를 가른다, 공통 규칙 24)
  engageSaga(ctx, storylet);
  // 적의 매복 (12-177): 열리면 주인공이 매복당한다 (곁의 개가 알아채면 아니다). 줄은 GM 상태의 전투 칸에 보인다
  if (storylet.ambush) springEnemyAmbush(ctx);
  store.append({
    type: "storylet_fired",
    storyletId: storylet.id,
    cast,
    expiresAt: state.time + Math.round(content.scenario.storylet_pacing.expire_hours * 60),
  });
  // 규율 회의(own_offense)를 여는 상관은 다루는 짓을 보고로 안다 (PT23 섬: 판결한 상관이 그 도둑질을 몰랐는데 판결을 받아들이자 신뢰가 올랐다)
  if (storylet.when.own_offense) {
    // 이야기가 열리기 전의 상태로 본다 (열리면 회의가 다룬 것으로 쳐 짓이 사라진다)
    const offense = ownOffense(state, content);
    const deed = offense ? store.getState().deeds[offense.deedId] : undefined;
    if (deed) for (const [key, id] of Object.entries(cast)) if (storylet.cast[key]?.commander && !store.getState().deedKnowledge[id]?.[deed.id]) learn(ctx, deed, id, "report");
  }
  // 이야기는 주인공을 옮기지 않는다. 부르는 이야기(12-260)만 그 장소로 불려 간다 (공통 규칙 15 movePlayer, 이동 기획)
  // 그때 장면의 사람은 그 자리에 남는다 (동행은 함께). 함께 불려 오는 배역은 남은 사람이 아니다 (12-265)
  const spot = storySummonsTo(store.getState(), content, storylet.when, storyText(storylet), !!storylet.when.summons, storyIndoor(storylet.when));
  if (spot) {
    const coming = new Set(Object.entries(cast).filter(([key]) => storylet.cast[key]?.enter).map(([, id]) => id));
    const left = store.getState().scene.present.filter((id) => !store.getState().companions.includes(id) && !coming.has(id));
    const withCompany = activeCompanions(store.getState()).length > 0;
    const moved = movePlayer(ctx, { zone: store.getState().playerZone!, place: spot }, "summoned");
    const names = left.map((id) => playerCalls(store.getState(), content, id));
    const place = placeById(store.getState(), content, spot)?.name ?? spot;
    displays.push({ type: "storylet", event: "moved", title: storyTitle(store.getState(), content, storylet), detail: place, note: `${moved ?? `${josa(place, "으로/로")} 불려 갔다.`}${names.length ? ` (${names.join(", ")}${josa(names.at(-1)!, "은/는").slice(names.at(-1)!.length)} 그 자리에 남았다${withCompany ? ", 동행은 함께" : ""})` : withCompany ? " (동행은 함께)" : ""}` });
  }
  // 배역은 장면에 들어온다
  for (const [key, id] of Object.entries(cast)) {
    if (!storylet.cast[key]?.enter) continue;
    const now = store.getState();
    if (now.scene.present.includes(id) || now.characters[id]?.dead || now.characters[id]?.away) continue;
    if (heldOf(now.characters[id]) && heldOf(now.characters[id]!)!.zone !== now.playerZone) continue;
    enterScene(ctx, id);
    displays.push({ type: "presence", npcName: playerCalls(store.getState(), content, id), action: "enter" });
  }
  return displays;
}

/** 빨리감기 중 스토리렛이 열릴 수 있게 되면 멈춘다 */
export function createStoryletCheck(content: Content, options: { asleep?: boolean; activity?: string } = {}): InterruptCheck {
  return ({ state: before, to }) => {
    if (Object.keys(content.storylets).length === 0) return null;
    // 지금 하는 일로 조건을 본다 (when.activities): 활동의 시간은 아직 기록되기 전이다
    const state = options.activity ? { ...before, lastActivity: options.activity } : before;
    const window = storyletWindow(state, content, to);
    if (window === "closed") return null;
    // 자는 동안·이야기 사이 간격 안에는 급한 일만 (나머지는 그 뒤에 열린다)
    // 즉흥 이야기 자리로 바뀔 이야기는 긴 활동을 끊지 않는다: 자리는 활동이 끝난 뒤 열린다 (12-378, PT48·49: 즉흥 자리만 열렸는데 "기다림이 끊겼다: 무언가 일이 생겼다")
    const eligible = eligibleStorylets(state, content, to).filter((s) => storyletAllowed(state, content, s, window, to, { urgentOnly: options.asleep }) && !shouldImprovise(state, content, s, to));
    return eligible.length > 0 ? { kind: "storylet", detail: "일이 생겼다", at: to } : null;
  };
}

function activeOf(state: GameState, content: Content): { storylet: StoryletContent; cast: Record<string, string> } | null {
  const active = state.activeStorylet;
  const storylet = active ? storyletOf(state, content, active.id) : undefined;
  return active && storylet ? { storylet, cast: active.cast } : null;
}

/** 이번에 쓸 상황 문장 (12-139): 몇 번째로 열렸는지에 따라 setup과 variants를 돌아가며 */
export function storySetup(state: GameState, storylet: StoryletContent): string {
  const all = [storylet.setup, ...(storylet.variants ?? [])];
  const n = Math.max(1, state.storyletLog[storylet.id]?.fired ?? 1);
  return all[(n - 1) % all.length]!;
}

function setupText(state: GameState, content: Content): string {
  const a = activeOf(state, content);
  if (!a) return "";
  return maskUnknownNames(state, content, fillStorylet(storySetup(state, a.storylet), storyletVars(state, content, a.cast)));
}

/** GM 컨텍스트: 진행 중인 이야기. 조건(클락 등)은 넣지 않는다 */
export function describeStoryletForGm(state: GameState, content: Content): string {
  const a = activeOf(state, content);
  if (!a) return "";
  const vars = storyletVars(state, content, a.cast);
  const lines = [
    `진행 중인 이야기: ${storyTitle(state, content, a.storylet)}`,
    // 배역이 아닌 인물의 이름도 주인공이 모르면 호칭으로 (12-192)
    `  상황: ${maskUnknownNames(state, content, fillStorylet(storySetup(state, a.storylet), vars), { story: true })}`,
    ...(a.storylet.ai_direction ? [`  [GM 전용] 연출: ${maskUnknownNames(state, content, fillStorylet(a.storylet.ai_direction, vars), { story: true })}`] : []),
    // 진행 중에 성인 옵션을 껐으면 수위를 낮춘다 (공통 규칙 21)
    ...[toneDownLine(state, isMature(content, a.storylet))].filter((x): x is string => !!x).map((x) => `  [GM 전용] ${x}`),
    // 등장 인물은 이미 장면에 있다 (12-253, PT15 튜토리얼: 다시 npc_presence enter를 불러 오류). 이야기가 끝나도 남는다
    // 장면에 들어오지 않는 배역(글에만 나오는 사람)은 따로 (12-261, PT16 섬: 뭍에 있는 오빠가 "이미 장면에 있다")
    `  등장 (이미 장면에 있다. 이야기가 끝나도 남는다): ${Object.entries(a.cast).filter(([k, id]) => a.storylet.cast[k]?.enter !== false || state.scene.present.includes(id)).map(([k, id]) => `${k}=${vars[k]}(${id})`).join(", ") || "없음"}`,
    ...(Object.entries(a.cast).some(([k, id]) => a.storylet.cast[k]?.enter === false && !state.scene.present.includes(id))
      ? [`  글에만 나오는 사람 (장면에 없다): ${Object.entries(a.cast).filter(([k, id]) => a.storylet.cast[k]?.enter === false && !state.scene.present.includes(id)).map(([k, id]) => `${k}=${vars[k]}(${id})`).join(", ")}`]
      : []),
    `  선택지 (resolve_storylet): ${a.storylet.choices
      .filter((c) => choiceAvailable(state, c, a.cast))
      // 배우지 않은 전문 기술의 선택지는 미리 "못 함"으로 (플레이 테스트 12: 고르면 거절돼 남는 길이 하나뿐인 줄 몰랐다)
      .map((c) => {
        const unable = !!c.check && learned(content.scenario, state.characters[state.playerId]?.skills ?? {}, c.check) === null;
        const tag = !c.check ? "" : unable ? ` [못 함: ${josa(moveLabel(content.scenario, c.check), "을/를")} 배우지 않았다]` : ` [먼저 take_action에서 ${moveLabel(content.scenario, c.check)}(${c.check}) 판정]`;
        return `${c.id} ${maskUnknownNames(state, content, fillStorylet(c.label, vars), { story: true })}${tag}`;
      })
      .join(" / ")}`,
    // 이야기 대사는 뜻만 빌리고 그 인물의 말투로 (12-251, 플레이 테스트 14·13: 이야기 대사가 인물 화법을 덮어썼다). 이미 나눈 이야기면 이어지는 말로
    "  상황의 대사는 뜻만 따르고, 말은 그 인물의 말투(카드의 말씨·성격)로 바꿔 한다. 이 사람과 이미 나눈 이야기라면 처음 하는 말처럼 되풀이하지 말고 이어지는 말로 한다.",
    "  이 상황을 장면으로 연출하고, 플레이어가 어느 쪽을 택했는지 분명해지면 resolve_storylet을 호출한다. 결과(효과)를 미리 말하거나 지어내지 않는다. 플레이어가 모른 척하기로 하면 다음 take_action에 ignore_story: true (효과 없이 지나간다). 이야기를 둔 채 자리를 옮기거나 시간을 들이는 일(잠·기다림·보초·수색·일·치료)은 거절된다 (임무·의뢰를 받고 보고하는 것은 된다). 먹고 마시는 짧은 일은 이야기 중에도 된다. 플레이어가 두고 가기로 했으면 ignore_story: true를 넣는다. 판정을 걸고 물러나거나 달아나 다른 장소로 옮기면(place_to + check), 맞으면 상대는 남고 이야기는 외면으로 풀리며, 빗나가면 쫓아온다. 맞붙은 무리(engage_party)에게서 옆 구역으로 달아나는 것(move_to + check)도 빗나가면 쫓아온다.",
  ];
  return lines.join("\n");
}

export const resolveStorylet = defineTool({
  name: "resolve_storylet",
  description:
    "진행 중인 이야기(상태의 '진행 중인 이야기')에서 플레이어가 고른 선택지를 알린다. 효과는 시스템이 적용한다. " +
    "판정이 붙은 선택지는 같은 턴에 take_action으로 그 판정을 먼저 한 뒤 호출한다. " +
    "플레이어가 선택지에 없는 방법을 썼어도 결과의 성격(맞서기·속이기·달아나기 등)이 어느 선택지와 같으면 그 선택지로 즉흥으로 푼다: 그 방법에 맞는 스킬로 판정하고 improvised_move에 적는다 (효과는 그 선택지의 것). " +
    "결과의 성격이 어느 선택지와도 다르면 호출하지 않고 평소처럼 진행한다.",
  schema: z.strictObject({
    choice_id: z.string().describe("선택지 id (플레이어의 행동과 결과의 성격이 같은 것)"),
    improvised_move: z
      .string()
      .nullable()
      .default(null)
      .describe("즉흥으로 풀 때: 이번 턴 take_action에서 실제로 판정한 스킬 (선택지의 스킬과 다를 때만). 아니면 null"),
  }),
  run(input, ctx) {
    const state = ctx.store.getState();
    const a = activeOf(state, ctx.content);
    if (!a) return { ok: false, error: "진행 중인 이야기가 없다." };
    const choice = a.storylet.choices.find((c) => c.id === input.choice_id);
    const open = a.storylet.choices.filter((c) => choiceAvailable(state, c, a.cast));
    if (!choice || !open.includes(choice)) return { ok: false, error: `고를 수 없는 선택지: ${input.choice_id} (가능: ${open.map((c) => c.id).join(", ")})` };
    // 이번 턴 설정 거스르기에 꺾였으면 그 행동은 일어나지 않았다 (12-261, 공통 규칙 16. PT16 분대장: 꺾였는데 "대든다"가 풀렸다)
    if (settingBrokeThisTurn(state)) {
      // 무엇으로 바꿨는지 먼저 행동으로 한다 (12-262, PT17 분대장: "다른 선택지를 고르거나"라 했는데 다른 선택지도 막혔다)
      return { ok: false, error: "이번 턴의 행동은 설정 거스르기에 꺾여 일어나지 않았다. 대신 한 행동(물러서기·사과 등)을 먼저 take_action으로 하고(짧은 행동도 된다), 그다음 그 행동에 맞는 선택지를 고른다." };
    }
    // 얼굴을 보고 하는 선택지 (12-259, 공통 규칙 15): 상대가 같은 장소에 있으면 장면에 들이고, 같은 구역의 다른 장소에 있으면
    // 그 장소로 가서 만난다. 다른 구역이거나 어디 있는지 모르면 고를 수 없다
    let met: string | null = null;
    if (choice.meets) {
      const who = a.cast[choice.meets];
      const c = who ? state.characters[who] : undefined;
      if (who && c && !c.dead && !state.scene.present.includes(who)) {
        const w = whereIs(state, ctx.content, who);
        const name = playerCalls(state, ctx.content, who);
        if (!hereWithMe(state, ctx.content, who)) {
          if (!w || w.zone !== state.playerZone || heldOf(c) || heldOf(state.characters[state.playerId])) {
            const where = whereLabel(state, ctx.content, who);
            return { ok: false, error: `${josa(name, "이/가")} 이 근처에 없어 이 선택지는 고를 수 없다${where ? ` (지금 ${where})` : ""}. 다른 선택지로 푼다.` };
          }
          // 장소를 알면 그리로 가고, 모르면(구역 어딘가) 찾아가 만난 것으로 (자리는 그대로)
          // 찾아가는 것은 걸어서 (공통 규칙 15 movePlayer): 칸 수만큼 시간이 든다
          if (w.place) movePlayer(ctx, { zone: state.playerZone!, place: w.place }, "walk", { minutes: STEP_MINUTES * Math.max(1, Math.min(6, stepsBetween(state, ctx.content, currentPlace(state, ctx.content)?.id ?? null, w.place))) });
          met = w.place ? `${josa(name, "이/가")} 있는 ${josa(placeById(ctx.store.getState(), ctx.content, w.place)?.name ?? w.place, "으로/로")} 가서 만났다.` : `${josa(name, "을/를")} 찾아가 만났다.`;
        }
        enterScene(ctx, who);
      }
    }
    let outcome: CheckOutcome | null = null;
    let effects = choice.effects;
    if (choice.check) {
      // 이번 턴 그 행동의 판정 결과로 갈린다. 즉흥으로 풀면 플레이어의 방법에 맞는 스킬의 판정으로 (12-145)
      const move = input.improvised_move ?? choice.check;
      if (!ctx.content.scenario.moves.some((m) => m.id === move)) return { ok: false, error: `알 수 없는 스킬: ${move}` };
      const check = Object.values(state.checks)
        // 시스템이 굴린 버티는 판정(공포 등)은 빼고 주인공이 한 판정만 (12-267, PT19 분대장: 공포 버티기 실패가 "버틴다" 선택지의 결과가 됐다)
        .filter((c) => c.turn === state.turn && c.actorId === state.playerId && c.move === move && !c.reaction)
        .at(-1);
      if (!check) {
        return { ok: false, error: `이 선택지는 이번 턴 take_action에서 ${moveLabel(ctx.content.scenario, move)}(${move}) 판정을 먼저 해야 한다.` };
      }
      outcome = check.outcome;
      effects = choice.outcomes![check.outcome];
      // 그 판정에서 이미 다쳤으면 이야기의 "다친다"는 겹쳐 붙이지 않는다 (플레이 테스트 8: 판정 한 번 실패로 두 단계, 의식불명 → 죽음)
      if (check.harmApplied) effects = effects.filter((e) => !("wound" in e));
      // 그 판정으로 이미 남을 다치게 했으면 이야기의 "다치게 한다"는 큰 쪽만 남긴다 (사용자 결정, PT14 신병 T75: 근접전 경상 위에 이야기 피해가 더해졌다)
      const dealt = check.dealt ?? {};
      if (Object.keys(dealt).length) {
        const kept: typeof effects = [];
        for (const e of effects) {
          if (!("npc_hurt" in e)) {
            kept.push(e);
            continue;
          }
          const id = whoOf(ctx, e.npc_hurt.who, a.cast);
          const rest = e.npc_hurt.steps - (id ? (dealt[id] ?? 0) : 0);
          if (rest > 0) kept.push({ npc_hurt: { ...e.npc_hurt, steps: rest } });
        }
        effects = kept;
      }
    }
    // 내놓을 물건이 없으면 고를 수 없다 (거래 선택지)
    const player = state.characters[state.playerId]!;
    // 값으로 내놓는 물건(판정 없는 선택지)만 막는다. 판정 결과로 빼앗기는 것은 가진 만큼만 (B7)
    for (const e of choice.outcomes && outcome !== "success" ? [] : effects) {
      if ("light_fire" in e && (player.inventory[e.light_fire.item] ?? 0) < 1) {
        const name = ctx.content.items[e.light_fire.item]?.name ?? e.light_fire.item;
        return { ok: false, error: `${josa(name, "이/가")} 없어 이 선택지를 고를 수 없다. 다른 선택지를 고르거나 그대로 둔다.` };
      }
      if ("take_item" in e && carriedCount(state, e.take_item.item) < e.take_item.quantity) {
        const name = ctx.content.items[e.take_item.item]?.name ?? e.take_item.item;
        return { ok: false, error: `${josa(`${name} ×${e.take_item.quantity}`, "이/가")} 없어 이 선택지를 고를 수 없다. 다른 선택지를 고르거나 그대로 둔다.` };
      }
    }
    const vars = storyletVars(state, ctx.content, a.cast);
    ctx.store.append({ type: "storylet_resolved", storyletId: a.storylet.id, choiceId: choice.id, outcome });
    // 큰 이야기의 지난 장면 (공통 규칙 24): GM이 다음 이야기를 이어서 서술하도록
    // 제목도 주인공이 부르는 말로 (PT43 떠돌이: 「길판수의 장부」가 이름 모르는 거간꾼의 이름을 실었다)
    recordSagaScene(ctx, a.storylet, storyTitle(state, ctx.content, a.storylet), maskUnknownNames(state, ctx.content, fillStorylet(choice.label, vars)));
    const improvised = !!input.improvised_move && input.improvised_move !== choice.check;
    const lines: string[] = [
      `이야기 "${storyTitle(state, ctx.content, a.storylet)}": ${improvised ? `플레이어의 방법으로 즉흥으로 풀었다 (${moveLabel(ctx.content.scenario, input.improvised_move!)} 판정, "${maskUnknownNames(state, ctx.content, fillStorylet(choice.label, vars))}"의 결과를 따른다)` : maskUnknownNames(state, ctx.content, fillStorylet(choice.label, vars))}${outcome ? ` (${CHECK_OUTCOME_LABELS[outcome]})` : ""}.`,
    ];
    if (met) lines.push(met);
    // 따라 나가기 (12-262): 그 장소로 옮긴다. 장면의 이야기 배역은 함께 간다
    if (choice.goes_to) {
      const now = ctx.store.getState();
      const to = placeById(now, ctx.content, choice.goes_to);
      const from = whereIs(now, ctx.content, now.playerId)?.place ?? null;
      if (to && to.id !== from) {
        const moved = movePlayer(ctx, { zone: now.playerZone!, place: to.id }, "sent", { with: Object.values(a.cast).filter((id) => now.scene.present.includes(id)) });
        lines.push(moved ?? `${josa(to.name, "으로/로")} 옮겼다.`);
      }
    }
    // 달아나기: 빗나가지 않으면 가장 가까운 길로 빠져나간다. 쫓던 배역은 그 자리에 남는다 (공통 규칙 15 nearestRoad)
    if (choice.escapes && outcome !== "miss") {
      const now = ctx.store.getState();
      const from = currentPlace(now, ctx.content)?.id ?? null;
      const road = nearestRoad(now, ctx.content);
      if (road && road !== from) {
        movePlayer(ctx, { zone: ctx.store.getState().playerZone!, place: road }, "escape");
        lines.push(`${josa(placeById(ctx.store.getState(), ctx.content, road)?.name ?? road, "으로/로")} 빠져나왔다. 쫓던 사람들은 뒤에 남았다.`);
      }
    }
    // 되돌아가기 (12-307): 막 지나온 길을 되짚어 떠나온 구역으로. 배역은 그 자리에 남는다
    if (choice.turns_back && outcome !== "miss") {
      const now = ctx.store.getState();
      const back = now.lastRoute && now.lastRoute.to === now.playerZone ? now.lastRoute.from : null;
      if (back && ctx.content.locations[back]) {
        const minutes = routeMinutes(now.playerZone!, back, ctx.content);
        movePlayer(ctx, { zone: back }, "escape", { minutes });
        for (const id of Object.values(a.cast)) if (ctx.store.getState().scene.present.includes(id)) ctx.store.append({ type: "npc_left", npcId: id });
        lines.push(`왔던 길을 되짚어 ${josa(ctx.content.locations[back]!.name, "으로/로")} 돌아왔다 (${minutes}분). ${ctx.content.locations[now.playerZone!]?.name ?? ""} 쪽 사람들은 뒤에 남았다.`);
      }
    }
    const extra: ToolDisplayEvent[] = [];
    for (const effect of effects) {
      const r = applyEffect(ctx, effect, a.cast, vars, a.storylet.title, { judged: outcome !== null, source: a.storylet.id });
      if (r.line) lines.push(r.line);
      if (r.display) extra.push(r.display);
      if (r.displays) extra.push(...r.displays);
    }
    // 시간이 더 걸렸으면 그동안의 세계를 돌린다 (배급, 소문, 전쟁, 몸). 그사이 몸에 생긴 일도 GM에게 문장으로 (플레이 테스트 8)
    if (effects.some((e) => "delay" in e)) {
      const after = runAfterTimeAdvance(ctx);
      extra.push(...after);
      for (const d of after) {
        if (d.type === "harm" && d.trackLabel) lines.push(`${d.targetName}의 ${d.trackLabel}: ${d.fromLabel} → ${d.toLabel} (${d.cause}).`);
        else if (d.type === "heal") lines.push(`${d.targetName}의 ${d.trackLabel}: ${d.fromLabel} → ${d.toLabel} (${d.byLabel}).`);
        else if ((d.type === "belief" || d.type === "harm") && d.note) lines.push(d.note);
      }
    }
    // 시간을 들여 돌아간 선택지(delay, 판정 없음)면 맞서던 것(감염체·짐승)은 뒤에 남는다 (12-292, PT24 섬: 멀찍이 돌아 들어왔는데 감염체 둘이 곁에 남았다)
    const detoured = !choice.check && effects.some((e) => "delay" in e)
      ? Object.entries(a.cast).filter(([, id]) => { const c = ctx.store.getState().characters[id]; return !!c && !c.dead && isCreature(ctx.content, c); }).map(([k]) => k)
      : [];
    // 멀리서 온 배역(afar)은 그 일로 왔으니 이야기가 끝나면 돌아간다 (12-375, PT48 j: 하얀매 심부름꾼이 나흘 뒤에도 "함께 있음")
    const visitors = Object.keys(a.cast).filter((key) => a.storylet.cast[key]?.afar && !ctx.store.getState().companions.includes(a.cast[key]!));
    // 선택지가 떠나보내는 배역 (12-262)
    for (const key of [...new Set([...(choice.leaves ?? []), ...detoured, ...visitors])]) {
      const id = a.cast[key];
      if (id && ctx.store.getState().scene.present.includes(id)) {
        ctx.store.append({ type: "npc_left", npcId: id });
        lines.push(`${josa(playerCalls(ctx.store.getState(), ctx.content, id), "은/는")} 장면을 떠났다.`);
      }
    }
    // 이야기가 끝나도 배역은 장면에 남는다 (12-253, PT15 튜토리얼: 안내·재회 뒤 바로 그 사람과 이어지는 장면에서 매번 다시 들였다).
    // 장소를 옮기면 함께 가지 않는 사람은 그 자리에 머물고(공통 규칙 15), 자면 제 할 일로 떠나 장면이 쌓이지 않는다
    // 위협 이야기(겁을 주는 이야기·매복)를 실패하면 위협이 남았음을 알린다 (플레이 테스트 13: 들켰는데 아무 일도 없었다)
    if (!effects.some((e) => "join_faction" in e) && threatStaysOnMiss(ctx.content, a.storylet.id, outcome)) {
      const now = ctx.store.getState();
      // 맞설 상대만: 같은 무리 사람·동행은 위협이 아니다 (PT20 의무병: "꺼진 바닥"에서 구하려던 동료를 "위협은 그대로"로 알렸다)
      const mine = now.characters[now.playerId]?.factionId ?? null;
      const stayed = Object.values(a.cast).filter((id) => now.scene.present.includes(id) && !now.companions.includes(id) && !now.characters[id]?.dead && !(mine && now.characters[id]?.factionId === mine)).map((id) => playerCalls(now, ctx.content, id));
      if (stayed.length) lines.push(`위협은 그대로 장면에 남았다: ${stayed.join(", ")}. 다음 행동에서 맞서거나(target) 달아나는(move_to + 판정) 장면으로 잇는다.`);
    }
    // 이야기 해결 중에 죽었으면 (쓰러진 사이 붙잡히거나 죽임 등) 다음 행동에서야 알게 하지 않는다
    if (ctx.store.getState().characters[ctx.store.getState().playerId]?.dead) lines.push(`${DEATH_GUIDE} 장면을 끝내고 더 이상 행동을 제시하지 마라.`);
    else lines.push("이 결과에 맞게 이야기를 마무리하는 장면을 서술하라.");
    return {
      ok: true,
      resultText: lines.join("\n"),
      display: { type: "storylet", event: "resolved", title: storyTitle(state, ctx.content, a.storylet), detail: maskUnknownNames(state, ctx.content, fillStorylet(choice.label, vars)) },
      extra,
    };
  },
});

/**
 * 콘텐츠 문장에 적힌 이름 중 주인공이 아직 모르는 것은 호칭으로 바꾼다 (원칙 4, 플레이 테스트 8: "주옥희는…", "피정호 신부는…").
 * 배역은 {자리}로 쓰면 저절로 호칭이 되지만, 배역이 아닌 인물을 이름으로 적은 문장이 많다
 */
/** 이야기 제목도 이름을 흘리지 않는다 (플레이 테스트 11: 이름 모르는 사람의 "최선희의 공책") */
export function storyTitle(state: GameState, content: Content, storylet: { title: string }): string {
  return maskUnknownNames(state, content, storylet.title);
}

/** story: 이야기 글이면 만난 적도 장면에도 없는 사람은 "누군가"로 (겉모습·직업의 호칭이 정체를 알려 준다, 플레이 테스트 13) */
export function maskUnknownNames(state: GameState, content: Content, text: string, options: { story?: boolean } = {}): string {
  let out = text;
  for (const npc of Object.values(content.npcs)) {
    if (!npc.name || !out.includes(npc.name) || knowsName(state, state.playerId, npc.id)) continue;
    const stranger = !!options.story && !hasMet(state, state.playerId, npc.id) && !state.scene.present.includes(npc.id);
    const alias = stranger ? "누군가" : playerCalls(state, content, npc.id);
    // 이름 뒤에 붙었던 조사는 호칭에 맞춰 다시 붙인다 (B9, 플레이 테스트 9: "경비병가", "탄약 장수은")
    const escaped = npc.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // 앞말과 겹치는 호칭은 접는다 (C4, "규율반원 석중기에게" → "규율반원에게")
    let next = "";
    let last = 0;
    for (const m of out.matchAll(new RegExp(`${escaped}(이었다|였다|이라는|라는|이라고|라고|으로|로|이|가|은|는|을|를|과|와)?`, "g"))) {
      next += out.slice(last, m.index);
      last = m.index! + m[0].length;
      const particle = m[1];
      // 이름을 밝히는 말("자기가 ○○라고 했다")은 그 이름이 내용이라 그대로 둔다 (12-378, PT49 c: "자기가 대원라고 했다"로 망가졌다)
      if (particle === "이라고" || particle === "라고") {
        next += m[0];
        continue;
      }
      // 이름 자체가 내용이면 호칭으로 바꾸지 않고 가린다 (플레이 테스트 12: "윤채원이라는 이름" → "의무실 여자라는 이름")
      if ((particle === "이라는" || particle === "라는") && out.slice(last).startsWith(" 이름")) {
        next += "어떤 사람의";
        continue;
      }
      // 앞말이 직함(조사 없이 끝나는 낱말, "하얀매 대표 ○○")이면 호칭을 빼고 직함에 조사를 붙인다 (플레이 테스트 12: "하얀매 대표 흰 가운의 안경 쓴 여자가")
      // 직함: 그 사람의 계급 이름이나 직분 이름일 때만
      const title = next.endsWith(" ") ? (next.slice(0, -1).split(/\s/).at(-1) ?? "") : "";
      const titles = [rankName(content, npc.faction ?? null, npc.rank), ...(npc.occupation ? [content.scenario.occupations.find((o) => o.id === npc.occupation)?.label ?? ""] : [])].filter(Boolean);
      if (title.length >= 2 && titles.includes(title)) {
        next = next.slice(0, -1);
        next += particle ? josa(title, PARTICLE_PAIRS[particle]!).slice(title.length) : "";
        continue;
      }
      // 이름 뒤의 직함이 호칭의 끝 낱말과 같으면 직함을 뺀다 (플레이 테스트 12: "류경환 교수와는" → "교수 교수와는")
      const head = alias.split(" ").at(-1) ?? "";
      if (!particle && head && out.slice(last).startsWith(` ${head}`)) last += head.length + 1;
      const placed = dedupeAlias(next, alias, out.slice(last));
      next = placed.before;
      next += placed.value ? (particle ? josa(placed.value, PARTICLE_PAIRS[particle]!) : placed.value) : particle ? josa(alias, PARTICLE_PAIRS[particle]!).slice(alias.length) : "";
    }
    out = next + out.slice(last);
  }
  return out;
}


const PARTICLE_PAIRS: Record<string, JosaPair> = {
  이: "이/가", 가: "이/가", 은: "은/는", 는: "은/는", 을: "을/를", 를: "을/를", 과: "과/와", 와: "과/와",
  으로: "으로/로", 로: "으로/로", 이라는: "이라는/라는", 라는: "이라는/라는", 이었다: "이었다/였다", 였다: "이었다/였다",
};

function whoOf(ctx: ToolContext, who: string, cast: Record<string, string>): string | null {
  if (cast[who]) return cast[who]!;
  if (who === "commander") return commanderOf(ctx.store.getState(), ctx.content);
  return null;
}

/** 큰 이야기의 세계 쪽 사건·결말 효과를 적용하는 함수 (공통 규칙 24: 규칙 모듈이 엔진을 불러오지 않게 넘겨준다) */
export function sagaApplier(ctx: ToolContext): SagaEffectApplier {
  return (effect, cast, reason) => applyEffect(ctx, effect, cast, storyletVars(ctx.store.getState(), ctx.content, cast), reason, { judged: true, source: `saga:${reason}` });
}

/** 효과 하나를 적용한다. GM에게 돌려줄 한 줄 (잠입의 목표처럼 이야기 밖에서도 쓴다, 12-154) */
export function applyEffect(
  ctx: ToolContext,
  effect: StoryletEffect,
  cast: Record<string, string>,
  vars: Record<string, string>,
  reason: string,
  /** judged: 판정 결과(성공·대가 있는 성공·실패)가 고른 효과다. 그 대가를 다른 판정으로 다시 굴리지 않는다 (플레이 테스트 14) */
  /** source: 이야기 id (관계 오름의 까닭 열쇠, 공통 규칙 19). 없으면 reason */
  options: { judged?: boolean; source?: string } = {},
): { line?: string; display?: ToolDisplayEvent; displays?: ToolDisplayEvent[] } {
  const { store, content } = ctx;
  const state = store.getState();
  const playerId = state.playerId;
  if ("return_stolen" in effect) {
    // 가장 최근의, 아직 돌려놓지 않은 도둑질 (규율 회의가 다루는 짓)
    const now = store.getState();
    const deed = Object.values(now.deeds).filter((d) => d.actorId === now.playerId && d.items && !d.returned).sort((a, b) => b.at - a.at)[0];
    if (!deed) return {};
    const inv = now.characters[now.playerId]?.inventory ?? {};
    const back: string[] = [];
    for (const [id, q] of Object.entries(deed.items!)) {
      const n = Math.min(q, inv[id] ?? 0);
      if (n > 0) store.append({ type: "item_consumed", holder: now.playerId, itemId: id, quantity: n });
      // 손에 모자라면 사물함에 넣어 둔 것도 꺼내 돌려놓는다 (PT22 섬: 사물함의 통조림이 남았는데 다 돌려놓은 것으로 닫혔다)
      let left = q - n;
      for (const [zone, items] of Object.entries(store.getState().stashes?.[now.playerId] ?? {})) {
        const m = Math.min(left, items[id] ?? 0);
        if (m <= 0) continue;
        store.append({ type: "item_stashed", characterId: now.playerId, zone, itemId: id, quantity: m, direction: "take" });
        store.append({ type: "item_consumed", holder: now.playerId, itemId: id, quantity: m });
        left -= m;
      }
      if (q - left > 0) back.push(`${content.items[id]?.name ?? id} ×${q - left}`);
    }
    store.append({ type: "deed_returned", deedId: deed.id });
    return { line: back.length ? `훔친 것을 돌려놓았다: ${back.join(", ")}.` : "훔친 것은 이미 손에 남아 있지 않았다." };
  }
  if ("set_flag" in effect) {
    store.append({ type: "flag_set", characterId: playerId, flag: effect.set_flag });
    return {};
  }
  if ("clear_flag" in effect) {
    store.append({ type: "flag_cleared", characterId: playerId, flag: effect.clear_flag });
    return {};
  }
  if ("relation" in effect) {
    const from = whoOf(ctx, effect.relation.who, cast);
    if (!from || !state.characters[from]) return {};
    const delta = withCharm(ctx, from, playerId, { trust: 0, affection: 0, respect: 0, [effect.relation.axis]: effect.relation.delta });
    const axis = effect.relation.axis;
    const before = state.relations[from]?.[playerId]?.[axis] ?? 0;
    const { kind, heavy } = storyRegard(options.source ?? reason, effect.relation);
    const { note } = changeRelation(ctx, { from, to: playerId, delta, reason, kind, heavy });
    // 같은 까닭이거나 오늘 더 오를 데가 없으면 GM에게만 한 줄 (공통 규칙 19)
    if (note && delta[axis] > 0) return { line: note };
    const after = store.getState().relations[from]?.[playerId]?.[axis] ?? 0;
    const name = playerCalls(state, content, from);
    // 끝에 닿아 바뀌지 않았으면 그렇다고 (PT15 튜토리얼: 이미 각별 +10인데 "호감이 올랐다")
    if (after === before) return { line: `${name}의 ${josa(RELATION_AXIS_LABELS[axis], "은/는")} 이미 ${effect.relation.delta > 0 ? "더 오를 데가 없다" : "더 떨어질 데가 없다"}.` };
    return { line: `${name}의 ${josa(RELATION_AXIS_LABELS[axis], "이/가")} ${after > before ? "올랐다" : "떨어졌다"}. 그 인물의 태도에 반영하라.` };
  }
  if ("npc_relation" in effect) {
    const { axis, delta, mutual } = effect.npc_relation;
    const a = whoOf(ctx, effect.npc_relation.from, cast);
    const b = whoOf(ctx, effect.npc_relation.to, cast);
    if (!a || !b || a === b || a === playerId || b === playerId || !state.characters[a] || !state.characters[b]) return {};
    const d = { trust: 0, affection: 0, respect: 0, [axis]: delta };
    const kind = `story:${options.source ?? reason}`;
    changeRelation(ctx, { from: a, to: b, delta: d, reason, kind });
    if (mutual) changeRelation(ctx, { from: b, to: a, delta: d, reason, kind });
    return {}; // 둘 사이의 마음은 그들의 말과 태도로만 드러난다
  }
  if ("overhear" in effect) {
    const me = state.characters[playerId]!;
    const want = ["captor", "zone_owner"].includes(effect.overhear.faction) ? factionRef(state, effect.overhear.faction) : effect.overhear.faction;
    if (!want) return {};
    const progress = (f: string) => Math.max(0, ...Object.values(state.clocks).filter((c) => c.factionId === f).map((c) => c.filled / c.max));
    const pool = Object.keys(state.factions)
      .filter((f) => f !== me.factionId && content.factions[f]?.startable !== false)
      .filter((f) => want === "other" || (want === "enemy" ? !me.factionId || disposition(content, me.factionId, f, state) < 0 : f === want));
    const target = pool.sort((a, b) => progress(b) - progress(a) || a.localeCompare(b))[0];
    // 부대가 모였거나 나선 계획이 있으면 그것을 먼저 말한다 (PT37 졸병: 공세 부대가 이미 모인 날 시계가 0으로 돌아가 "막 시작됐다")
    const outFor = (clockId: string) => state.parties.find((p) => p.faction === target && !p.done && p.size > 0 && (p.task.kind === "clash" || p.task.kind === "occupy") && p.task.plan === clockId);
    const entries = target ? Object.entries(state.clocks).filter(([, c]) => c.factionId === target) : [];
    const [clockId, clock] = entries.find(([id]) => outFor(id)) ?? entries.sort(([, a], [, b]) => b.filled / b.max - a.filled / a.max)[0] ?? [];
    if (!target || !clock || !clockId) return {};
    const ratio = clock.filled / clock.max;
    const out = outFor(clockId);
    const stage = out ? (out.legs[0]!.to > state.time ? "부대가 모여 곧 나선다" : "부대가 이미 나섰다") : ratio >= 0.75 ? "거의 다 됐다" : ratio >= 0.4 ? "절반쯤 와 있다" : ratio > 0 ? "막 시작됐다" : "아직 말뿐이다";
    const fact = sentence(`${josa(content.factions[target]?.name ?? target, "이/가")} 준비하는 일: ${clock.label}. ${stage}`);
    store.append({
      type: "belief_added",
      characterId: playerId,
      belief: { id: `b_${state.nextBeliefNo}`, fact, source: effect.overhear.source, accuracy: "approximate", learnedAt: state.time, topic: WAR_INTEL_TOPIC },
    });
    return { line: `들은 소식: ${fact}`, display: { type: "belief", fact, sourceLabel: BELIEF_SOURCE_LABELS[effect.overhear.source] } };
  }
  if ("fortify" in effect) {
    const zone = state.playerZone;
    const me = state.characters[playerId]!;
    if (!zone || !me.factionId || !ownedBy(state, zone, me.factionId)) return {};
    const before = state.zones[zone]?.fort ?? 0;
    store.append({ type: "zone_fortified", zone, delta: effect.fortify });
    const after = store.getState().zones[zone]?.fort ?? 0;
    if (after === before) return {};
    return { line: after > before ? `${content.locations[zone]?.name ?? zone}의 담이 단단해졌다. 습격을 받으면 더 버틴다.` : `${content.locations[zone]?.name ?? zone}의 담이 헐렸다.` };
  }
  if ("infested" in effect) {
    const zone = state.playerZone;
    if (!zone || !content.scenario.infestation) return {};
    const before = infestationOf(content, state, zone);
    const level = Math.max(0, Math.min(3, before + effect.infested));
    if (level === before) return {};
    store.append({ type: "infestation_changed", zone, level, cause: effect.infested < 0 ? "소탕" : "불러 모음" });
    return { line: effect.infested < 0 ? "이 구역의 감염체가 줄었다. 한동안 조용할 것이다." : "이 구역에 감염체가 더 몰려든다." };
  }
  if ("soak" in effect) {
    const shown = soak(ctx, playerId, "온몸이 젖었다");
    const d = shown[0];
    return d?.type === "harm" ? { line: `옷이 흠뻑 젖었다. ${d.cause.replace(/^온몸이 젖었다\. /, "")}.`, display: d } : {};
  }
  if ("zone_noise" in effect) {
    if (!state.playerZone) return {};
    store.append({ type: "noise_made", zone: state.playerZone, level: effect.zone_noise, day: dayOf(state.time) });
    return { line: "소리가 났다. 몇 시간 안에 이 구역에 무언가 몰려들 수 있다." };
  }
  if ("npc_hurt" in effect) {
    const id = whoOf(ctx, effect.npc_hurt.who, cast);
    const npc = id ? state.characters[id] : undefined;
    if (!id || !npc || npc.dead || id === playerId) return {};
    // 죽음 바로 앞에서 멈춘다 (원칙 3)
    const track = harmTrack(content.scenario);
    const index = Math.max(0, track.levels.findIndex((l) => l.id === npc.conditions[track.id]));
    const fatal = track.levels.findIndex((l) => l.fatal);
    const limit = (fatal >= 0 ? fatal : track.levels.length) - 1;
    const steps = Math.min(effect.npc_hurt.steps, Math.max(0, limit - index));
    if (steps <= 0) return {};
    const change = changeCondition(ctx, id, track.id, steps, "이야기", reason);
    return change?.line && store.getState().scene.present.includes(id) ? { line: change.line, display: change.display ?? undefined } : {};
  }
  if ("threat_passes" in effect) {
    const gone = Object.values(cast).filter((id) => { const c = state.characters[id]; return !!c && !c.dead && isCreature(content, c) && state.scene.present.includes(id); });
    for (const id of gone) ctx.store.append({ type: "npc_left", npcId: id });
    return gone.length ? { line: `${gone.map((id) => playerCalls(ctx.store.getState(), content, id)).join(", ")}${josa(playerCalls(ctx.store.getState(), content, gone.at(-1)!), "은/는").slice(-1)} 지나가 장면을 떠났다.` } : {};
  }
  if ("put_down" in effect) {
    // 감염체만 이야기로 쓰러뜨린다. 사람은 원칙 3대로 죽지 않는다 (플레이 테스트 11: "소리 없이 처리한다"가 성공했는데 감염체가 경상으로 남았다)
    const id = whoOf(ctx, effect.put_down.who, cast);
    const npc = id ? state.characters[id] : undefined;
    if (!id || !npc || npc.dead || id === playerId || !isInfected(content, npc)) return {};
    const track = harmTrack(content.scenario);
    const index = Math.max(0, track.levels.findIndex((l) => l.id === npc.conditions[track.id]));
    const fatal = track.levels.findIndex((l) => l.fatal);
    if (fatal <= index) return {};
    const change = changeCondition(ctx, id, track.id, fatal - index, "put_down", reason);
    return change?.line ? { line: change.line, display: change.display ?? undefined } : {};
  }
  if ("npc_rank" in effect) {
    const id = whoOf(ctx, effect.npc_rank.who, cast);
    const npc = id ? state.characters[id] : undefined;
    if (!id || !npc || npc.dead || id === playerId || npc.rank === effect.npc_rank.rank) return {};
    store.append({ type: "npc_rank_changed", npcId: id, rank: effect.npc_rank.rank });
    const label = content.scenario.rank_ladder.find((r) => r.id === effect.npc_rank.rank)?.label ?? effect.npc_rank.rank;
    return { line: `${josa(playerCalls(state, content, id), "은/는")} 이제 ${label}다.` };
  }
  if ("belief" in effect) {
    const fact = maskUnknownNames(state, content, sentence(fillStorylet(effect.belief.fact, vars)));
    // 되풀이되는 이야기가 같은 문장을 또 남기면 쌓지 않는다 (알게 된 것으로는 알린다)
    if (!(state.beliefs[playerId] ?? []).some((b) => b.fact === fact)) store.append({
      type: "belief_added",
      characterId: playerId,
      belief: { id: `b_${state.nextBeliefNo}`, fact, ...(effect.belief.mature ? { mature: maskUnknownNames(state, content, sentence(fillStorylet(effect.belief.mature, vars))) } : {}), source: effect.belief.source, accuracy: "approximate", learnedAt: state.time },
    });
    return { line: `알게 된 것: ${fact}`, display: { type: "belief", fact, sourceLabel: BELIEF_SOURCE_LABELS[effect.belief.source] } };
  }
  if ("standing" in effect) {
    const note = changeStanding(ctx, playerId, effect.standing, reason);
    return note ? { line: note } : {};
  }
  // 무리 안의 정치 (12-152): 주인공의 강등·추대, 쫓겨남
  if ("player_rank" in effect) {
    const player = state.characters[playerId]!;
    const to = effect.player_rank.rank;
    if (!player.factionId || player.rank === to) return {};
    store.append({ type: "promoted", characterId: playerId, from: player.rank, to });
    const fromLabel = rankName(content, player.factionId, player.rank, player.occupation?.id);
    const toLabel = rankName(content, player.factionId, to);
    // 분대를 맡는 계급이 됐으면 분대를 꾸린다 (12-190)
    const squad = formSquad(ctx);
    return { line: [`${josa(player.name, "은/는")} 이제 ${toLabel}다 (전에는 ${fromLabel}).`, ...squad].join(" "), display: { type: "promotion", name: player.name, fromLabel, toLabel } };
  }
  if ("expel" in effect) {
    const player = state.characters[playerId]!;
    if (!player.factionId) return {};
    const from = content.factions[player.factionId]?.name ?? player.factionId;
    const fromLabel = rankName(content, player.factionId, player.rank, player.occupation?.id);
    const rank = content.scenario.custom_start?.free_rank ?? content.scenario.rank_ladder[0]!.id;
    const role = joinRole(content, "", rank, { age: player.age, title: "떠돌이", occupation: player.occupation?.id ?? null });
    // 쫓겨난 무리의 임무는 거기서 끝난다 (플레이 테스트 14)
    const left = leaveMissionsBehind(ctx);
    store.append({ type: "player_joined_faction", factionId: "", rank: role.rank, role, beliefs: [] });
    return {
      line: `${from}에서 쫓겨났다. 이제 무소속이다: 배급·임무·분대·회의가 끊겼고, 거점의 사물함은 쓸 수 없다 (맡긴 물건은 거기 남아 있다). 그 무리 사람들이 당신을 어떻게 볼지는 저마다 다르다.${left.lines.map((l) => ` ${l}`).join("")}`,
      display: { type: "promotion", name: player.name, fromLabel: `${from} ${fromLabel}`, toLabel: "무소속" },
    };
  }
  if ("merit" in effect) {
    store.append({ type: "merit_awarded", characterId: playerId, delta: effect.merit, reason });
    const growthNote = gainMeritXp(ctx, playerId, effect.merit);
    return { line: `공적 ${effect.merit > 0 ? "+" : ""}${effect.merit}.` + (growthNote ? ` ${growthNote}` : "") };
  }
  if ("reveal_name" in effect) {
    const id = whoOf(ctx, effect.reveal_name.who, cast);
    const c = id ? state.characters[id] : undefined;
    if (!id || !c || (state.known[playerId] ?? []).includes(id)) return {};
    const alias = playerCalls(state, content, id);
    store.append({ type: "name_learned", characterId: playerId, targetId: id });
    const fact = `${alias}의 이름은 ${c.name}`;
    const now = store.getState();
    store.append({ type: "belief_added", characterId: playerId, belief: { id: `b_${now.nextBeliefNo}`, fact: sentence(fact), source: "report", accuracy: "exact", learnedAt: now.time } });
    return { line: `(이름을 알게 됐다: ${fact}. 이제 이 이름으로 부른다)`, display: { type: "belief", fact, sourceLabel: "이름" } };
  }
  if ("disaster_prepare" in effect) {
    const line = prepareDisaster(ctx);
    return line ? { line: `(${line})` } : {};
  }
  if ("agenda" in effect) {
    const id = whoOf(ctx, effect.agenda.who, cast);
    if (!id || id === playerId) return {};
    const out = nudgeAgenda(ctx, id, effect.agenda.delta, effect.agenda.stop);
    return out[0] ? { line: out[0].type === "belief" ? out[0].fact : undefined, display: out[0] } : {};
  }
  if ("resolve_step" in effect) {
    const line = stepResolve(ctx, fillStorylet(effect.resolve_step.text, vars));
    return line ? { line: `(${line})`, display: { type: "belief", fact: line, sourceLabel: "다짐" } } : {};
  }
  // 큰 이야기 (공통 규칙 24)
  if ("saga_advance" in effect) {
    const line = advanceSaga(ctx, effect.saga_advance.id, effect.saga_advance.to, { rush: effect.saga_advance.rush });
    return line ? { line: `(${line} 막이 시작됐다)`, display: { type: "belief", fact: line, sourceLabel: "큰 이야기" } } : {};
  }
  if ("saga_end" in effect) {
    const done = endSaga(ctx, sagaApplier(ctx), effect.saga_end.id, effect.saga_end.ending);
    return done.line ? { line: done.line, displays: done.displays } : {};
  }
  if ("saga_note" in effect) {
    const text = noteSaga(ctx, fillStorylet(effect.saga_note.text, vars), effect.saga_note.zone ?? null);
    return text ? { display: { type: "belief", fact: text, sourceLabel: "실마리" } } : {};
  }
  if ("saga_mark" in effect) {
    // none: 곁의 R을 비운다 (빼낸 사람은 결말이 데려가지 않는다, 반쪽 결말 PT44)
    if (effect.saga_mark.who === "none") markSaga(ctx, null);
    else {
      const id = whoOf(ctx, effect.saga_mark.who, cast);
      if (id) markSaga(ctx, id);
    }
    return {};
  }
  if ("resolve" in effect) {
    const e = effect.resolve;
    const pick = (x: string | null) =>
      x === null ? null : x === "zone" ? state.playerZone : x === "own" ? (state.characters[playerId]?.factionId ?? null) : x === "deceased" ? recentlyDeadComrade(state, content) : (whoOf(ctx, x, cast) ?? x);
    const line = setResolve(ctx, { kind: e.kind, target: pick(e.target), target2: pick(e.target2), n: e.n, text: fillStorylet(e.text, vars) }, "story");
    return line ? { line: `(${line}. 이것이 이제 주인공의 큰 줄기다)`, display: { type: "belief", fact: line, sourceLabel: "다짐" } } : {};
  }
  if ("give_item" in effect) {
    const { item, quantity } = effect.give_item;
    const name = content.items[item]?.name ?? item;
    if (effect.give_item.from) {
      const holder = whoOf(ctx, effect.give_item.from, cast);
      const have = holder ? (state.characters[holder]?.inventory[item] ?? 0) : 0;
      if (!holder || have < quantity) return { line: `${josa(name, "은/는")} 건네받을 수 없었다 (가진 것이 없다).` };
      store.append({ type: "item_transferred", from: holder, to: playerId, itemId: item, quantity });
      const fromName = playerCalls(state, content, holder);
      return { line: `${josa(fromName, "이/가")} ${josa(`${name} ×${quantity}`, "을/를")} 건넸다.`, display: { type: "item", fromName, toName: state.characters[playerId]!.name, itemName: name, quantity } };
    }
    store.append({ type: "item_granted", to: playerId, itemId: item, quantity });
    return { line: `${josa(`${name} ×${quantity}`, "을/를")} 얻었다.`, display: { type: "item", fromName: "", toName: state.characters[playerId]!.name, itemName: name, quantity } };
  }
  if ("end_romance" in effect) {
    const id = whoOf(ctx, effect.end_romance.who, cast);
    const r = id ? state.romances?.[[playerId, id].sort().join("|")] : undefined;
    if (!id || r?.stage !== "lovers") return {};
    store.append({ type: "romance_changed", a: playerId, b: id, stage: "ended" });
    return { line: `${josa(playerCalls(state, content, id), "과/와")}의 사이가 끝났다.` };
  }
  if ("npc_heal" in effect) {
    const id = whoOf(ctx, effect.npc_heal.who, cast);
    if (!id || id === playerId || !state.characters[id] || state.characters[id]!.dead) return {};
    const c = changeCondition(ctx, id, harmTrack(content.scenario).id, -effect.npc_heal.steps, "healer", "돌봄");
    return c?.line && store.getState().scene.present.includes(id) ? { line: c.line, display: c.display ?? undefined } : {};
  }
  if ("end_blackmail" in effect) {
    const id = whoOf(ctx, effect.end_blackmail.who, cast);
    if (!id || !state.blackmails.some((b) => b.npcId === id && b.by === playerId)) return {};
    const keys = effect.end_blackmail.drop ? leveragesOn(state, content, id).map((l) => l.key) : [];
    store.append({ type: "blackmail_ended", npcId: id, by: playerId, keys });
    return keys.length ? { line: `${playerCalls(state, content, id)}의 약점을 내려놓았다 (다시 쓰지 않는다).` } : {};
  }
  if ("clear_bounty" in effect) {
    const f = state.bounties[0];
    if (!f) return {};
    store.append({ type: "bounty_cleared", factionId: f });
    return { line: `${content.factions[f]?.name ?? f}의 현상금이 거둬졌다.` };
  }
  if ("settle_vendetta" in effect) {
    const id = whoOf(ctx, effect.settle_vendetta.who, cast);
    if (!id || !state.vendettas.some((v) => v.avenger === id)) return {};
    store.append({ type: "vendetta_settled", avenger: id });
    return {};
  }
  if ("grudge" in effect) {
    const id = whoOf(ctx, effect.grudge.who, cast);
    if (!id || !state.characters[id] || id === playerId) return {};
    // 이름을 모르는 사람이면 얼굴만 아는 원수로 (PT43 의무병: 처음 본 거간꾼이 지난 일에 이름으로 나왔다). 이름을 알게 되면 nameNowKnown이 바꾼다
    const part = { kind: "enemy" as const, target: id, why: effect.grudge.why, knows_you: true, ...((state.known[playerId] ?? []).includes(id) ? {} : { name_known: false }) };
    // 이름 있는 인물이 아니면 (엑스트라) 원수 목록에는 남기되 배경 플래그로
    const entries = [...state.background, { part: part as never, ...(content.npcs[id] ? {} : { characterId: id }) }];
    store.append({ type: "background_set", entries });
    for (const flag of ["bg_enemy", "bg_enemy_person"]) store.append({ type: "flag_set", characterId: playerId, flag });
    return { line: `${josa(playerCalls(state, content, id), "을/를")} 잊지 않는다. 이제 원수다.` };
  }
  if ("wound" in effect) {
    const me = state.characters[playerId]!;
    const track = harmTrack(content.scenario);
    const index = Math.max(0, track.levels.findIndex((l) => l.id === me.conditions[track.id]));
    const fatal = track.levels.findIndex((l) => l.fatal);
    const steps = Math.min(effect.wound.steps, Math.max(0, (fatal >= 0 ? fatal : track.levels.length) - 1 - index));
    if (steps <= 0) return {};
    // 피해의 셈은 공통 규칙 13: 맞서는 것이 낸 상처(공격 종류)면 방어구가 막고, 버팀으로 피한다 (12-241: 이야기의 물림은 방어구가 막지 않았다)
    const attack = !!effect.wound.kind && !!content.scenario.wounds?.kinds.find((k) => k.id === effect.wound.kind)?.attack;
    const reduced = reduceHarm(ctx, { who: playerId, raw: steps, attack, shareable: false, cause: effect.wound.cause, track: track.id });
    if (reduced.steps <= 0) return { line: [...reduced.lines, "다치지 않았다."].join(" ") };
    const c = changeCondition(ctx, playerId, track.id, reduced.steps, "harm", effect.wound.cause);
    if (c && reduced.lines.length) c.line = [...reduced.lines, c.line].filter(Boolean).join(" ");
    const bleed = c?.display && effect.wound.kind ? bleedFromHarm(ctx, playerId, effect.wound.kind, steps === 1) : null;
    const line = [c?.line, bleed?.line].filter(Boolean).join(" ");
    return line ? { line, display: c?.display ?? undefined } : {};
  }
  if ("learn_place" in effect) {
    const zone = effect.learn_place.zone ?? state.playerZone;
    const place = zone ? placeById(state, content, effect.learn_place.place, zone) : null;
    if (!zone || !place || knowsPlace(state, content, zone, place.id)) return {};
    store.append({ type: "place_learned", zone, place: place.id });
    return { line: `알게 된 곳: ${place.name}` };
  }
  if ("locate" in effect) {
    const id = whoOf(ctx, effect.locate.who, cast);
    const c = id ? state.characters[id] : undefined;
    if (!id || !heldOf(c)) return {};
    const fact = sentence(`${josa(playerCalls(state, content, id), "은/는")} ${content.factions[heldOf(c)!.by]?.name ?? heldOf(c)!.by}의 ${content.locations[heldOf(c)!.zone]?.name ?? heldOf(c)!.zone}에 갇혀 있다고 한다`);
    store.append({ type: "belief_added", characterId: playerId, belief: { id: `b_${state.nextBeliefNo}`, fact, source: effect.locate.source, accuracy: "approximate", learnedAt: state.time, topic: heldSeenTopic(id, heldOf(c)!.zone) } });
    // 갇힌 곳의 어림 단편 (설계 목록 C-1 2단계): 상관·포로에게 들은 것은 늘, 소문은 운 좋으면. 정확한 자리는 직접 보거나 심문해야 안다
    const held = heldOf(c)!;
    const at = whereIs(state, content, id);
    const hintable = at?.zone === held.zone && !!at.place && !knowsPlace(state, content, held.zone, at.place);
    const lucky = effect.locate.source !== "rumor" || ctx.rng() < PLACE_HINT_RUMOR_CHANCE;
    const hint = hintable && lucky ? placeHint(state, content, held.zone, at!.place!) : null;
    const hintFact = hint ? sentence(`${josa(playerCalls(state, content, id), "이/가")} 갇힌 곳은 ${hint}이라고 한다`) : null;
    if (hintFact) store.append({ type: "belief_added", characterId: playerId, belief: { id: `b_${store.getState().nextBeliefNo}`, fact: hintFact, source: effect.locate.source, accuracy: "approximate", learnedAt: state.time } });
    return { line: `알게 된 것: ${fact}${hintFact ? ` ${hintFact}` : ""}`, display: { type: "belief", fact: hintFact ? `${fact} ${hintFact}` : fact, sourceLabel: BELIEF_SOURCE_LABELS[effect.locate.source] } };
  }
  if ("capture_player" in effect) {
    const by = factionRef(state, effect.capture_player.by);
    // 우리 무리의 벌 (12-257): 며칠 가두고 저절로 풀어 준다
    if (by && effect.capture_player.days && by === state.characters[playerId]?.factionId) {
      const confined = confineByOwn(ctx, by, effect.capture_player.days);
      return confined ? { line: confined } : {};
    }
    // 믿음에 이야기 제목을 붙이지 않는다 (플레이 테스트 13: "초소의 호루라기. 청솔형제단에 붙잡혀 …")
    const line = by ? capturePlayer(ctx, by, effect.capture_player.zone, "붙잡혔다") : null;
    return line ? { line } : {};
  }
  if ("release_player" in effect) {
    const me = state.characters[playerId]!;
    if (!heldOf(me)) return {};
    const captor = heldOf(me)!.by;
    const line = releasePlayer(ctx, effect.release_player.returned);
    const here = store.getState().playerZone;
    // 빠져나간다: 붙잡은 무리 땅이 아닌 맞닿은 구역 (우리 땅 먼저)
    const out = effect.release_player.out && here
      ? neighbors(content, here)
          .filter((z) => !ownedBy(store.getState(), z, captor))
          .sort((a, b) => Number(ownedBy(store.getState(), b, me.factionId)) - Number(ownedBy(store.getState(), a, me.factionId)) || a.localeCompare(b))[0]
      : undefined;
    const home = effect.release_player.home ? (baseOfNow(store.getState(), content, me.factionId) ?? out) : out;
    if (home && home !== store.getState().playerZone) movePlayer(ctx, { zone: home }, "released");
    return { line: `${line ?? "풀려났다."}${home ? ` ${josa(content.locations[home]?.name ?? home, "으로/로")} 돌아왔다.` : ""}` };
  }
  if ("deposit_weapons" in effect) {
    const zone = state.playerZone;
    const me = state.characters[playerId]!;
    if (!zone) return {};
    const items = Object.fromEntries(Object.entries(me.inventory).filter(([id, n]) => n > 0 && content.items[id]?.kind === "weapon"));
    if (Object.keys(items).length === 0) return {};
    store.append({ type: "items_deposited", zone, items });
    const names = Object.entries(items).map(([id, n]) => `${content.items[id]?.name ?? id}${n > 1 ? ` ×${n}` : ""}`).join(", ");
    return { line: `무기를 맡겼다 (${names}). ${josa(content.locations[zone]?.name ?? zone, "을/를")} 떠날 때 돌려받는다.` };
  }
  if ("cultivate" in effect) {
    const me = state.characters[playerId]!;
    const zone =
      effect.cultivate.where === "base" ? (baseOfNow(state, content, me.factionId) ?? undefined) : state.playerZone;
    if (!zone || !me.factionId || !ownedBy(state, zone, me.factionId)) return {};
    store.append({ type: "zone_boosted", zone, resource: effect.cultivate.resource, delta: effect.cultivate.delta });
    return { line: `${content.locations[zone]?.name ?? zone}에서 나는 것이 늘 것이다 (빼앗기면 사라진다).` };
  }
  if ("train" in effect) {
    const me = state.characters[playerId]!;
    const { skill } = effect.train;
    const move = content.scenario.moves.find((m) => m.id === skill);
    if (!move) return {};
    // 못 하던 전문 기술은 배운 상태(최저값)가 된다 (4.2.1)
    const now = learned(content.scenario, me.skills, skill);
    const max = Math.min(effect.train.max, content.scenario.ranges.skill.max);
    if (now !== null && now >= max) return {};
    const to = now === null ? content.scenario.ranges.skill.min : now + 1;
    store.append({ type: "skill_trained", characterId: playerId, skill, to });
    const sign = (v: number) => `${v >= 0 ? "+" : ""}${v}`;
    return { line: `배웠다: ${move.label} ${now === null ? "못 함" : sign(now)} → ${sign(to)}.` };
  }
  if ("delay" in effect) {
    store.append({ type: "time_advanced", activity: "wait", from: state.time, to: state.time + effect.delay });
    // 걸린 시간만큼 바깥에 있었다 (12-98)
    const cold = exposeToCold(ctx, "travel", state.time, state.time + effect.delay);
    exposeToFatigue(ctx, "travel", state.time, state.time + effect.delay);
    const harm = cold.find((d) => d.type === "harm");
    return { line: `시간이 더 걸렸다 (${Math.round(effect.delay / 60)}시간쯤).${harm && harm.type === "harm" ? ` ${harm.trackLabel}: ${harm.fromLabel} → ${harm.toLabel}.` : ""}` };
  }
  if ("lose_item" in effect) {
    const { item } = effect.lose_item;
    const have = state.characters[playerId]!.inventory[item] ?? 0;
    const quantity = Math.min(have, effect.lose_item.quantity);
    if (quantity <= 0) return {};
    store.append({ type: "item_consumed", holder: playerId, itemId: item, quantity });
    return { line: `${josa(`${content.items[item]?.name ?? item} ×${quantity}`, "을/를")} 잃었다.` };
  }
  if ("wear_weapon" in effect) {
    const me = state.characters[playerId];
    const weapon = me ? equippedItem(me, "weapon") : null;
    if (!weapon) return {};
    const broke = wearItem(ctx, playerId, weapon, effect.wear_weapon.amount);
    return { line: broke ?? `${josa(content.items[weapon]?.name ?? weapon, "이/가")} 상했다 (내구도가 줄었다).` };
  }
  if ("light_fire" in effect) {
    const lit = lightFire(ctx, effect.light_fire.item, { story: true });
    return lit?.ok ? { line: lit.lines.join(" ") } : lit ? { line: lit.error } : {};
  }
  if ("take_item" in effect) {
    const { item } = effect.take_item;
    // 판정 결과로 빼앗기는 것은 가진 만큼만 (B7)
    // 주인공 것부터, 모자라면 곁의 동행 것 (플레이 테스트 12)
    let left = effect.take_item.quantity;
    const from: string[] = [];
    for (const holder of playerId === state.playerId ? itemCarriers(state) : [playerId]) {
      const q = Math.min(left, state.characters[holder]?.inventory[item] ?? 0);
      if (q <= 0) continue;
      store.append({ type: "item_consumed", holder, itemId: item, quantity: q });
      if (holder !== state.playerId) from.push(playerCalls(state, content, holder));
      left -= q;
      if (left <= 0) break;
    }
    const quantity = effect.take_item.quantity - left;
    if (quantity <= 0) return {};
    return { line: `${josa(`${content.items[item]?.name ?? item} ×${quantity}`, "을/를")} 내주었다${from.length ? ` (${from.join(", ")}의 것)` : ""}.` };
  }
  if ("clock" in effect) {
    if (!state.clocks[effect.clock.id]) return {};
    store.append({ type: "clock_adjusted", clockId: effect.clock.id, delta: effect.clock.delta });
    return {}; // 세력 클락은 아무도 모른다. 결과만 세계에 남는다
  }
  if ("faction_morale" in effect) {
    const id = factionRef(state, effect.faction_morale.faction);
    if (!state.factions[id]) return {};
    store.append({ type: "faction_morale_changed", factionId: id, delta: effect.faction_morale.delta });
    return {};
  }
  if ("faction_relation" in effect) {
    const own = state.characters[playerId]!.factionId;
    const id = (x: string) => factionRef(state, x);
    const { delta, mutual } = effect.faction_relation;
    const pairs = [[id(effect.faction_relation.from), id(effect.faction_relation.to)]];
    if (mutual) pairs.push([pairs[0]![1]!, pairs[0]![0]!]);
    for (const [from, to] of pairs) {
      if (!from || !to || from === to || !state.factions[from] || !content.factions[to]) continue;
      const now = disposition(content, from, to, store.getState());
      const value = Math.max(-3, Math.min(3, now + delta));
      if (value !== now) store.append({ type: "faction_disposition_changed", from, to, value });
    }
    return {}; // 무리 사이 분위기는 소문과 전황으로만 드러난다
  }
  if ("body" in effect) {
    const { track, delta } = effect.body;
    if (track === content.scenario.harm_track) return {};
    // 마음이 흔들리는 일은 주인공이 마음 다잡기를 굴린다 (12-220, chance를 쓰지 않는다).
    // 다만 판정 결과가 이미 정한 대가면 다시 굴리지 않는다 (플레이 테스트 14: 다리 건너기 대가 있는 성공의 "마음 +1"을 버티기 판정이 또 지워 한 행동에 판정이 둘이었다)
    if (delta > 0 && track === content.scenario.body?.nerves?.track) {
      const shaken = shakeNerves(ctx, delta, reason, !options.judged);
      return { ...(shaken.lines.length ? { line: shaken.lines.join(" ") } : {}), displays: shaken.displays };
    }
    if (effect.body.chance < 1 && ctx.rng() >= effect.body.chance) return {}; // 이번엔 아무 일도 없었다 (아무도 모른다)
    const t = content.scenario.condition_tracks.find((x) => x.id === track);
    const player = state.characters[playerId]!;
    if (!t) return {};
    // 마지막 단계(죽음)까지는 가지 않는다
    const index = t.levels.findIndex((l) => l.id === player.conditions[track]);
    const last = t.levels.findIndex((l) => l.fatal);
    const limit = (last >= 0 ? last : t.levels.length) - 1;
    const steps = delta > 0 ? Math.min(delta, Math.max(0, limit - index)) : delta;
    const change = changeCondition(ctx, playerId, track, steps, "이야기", reason);
    return change && change.line ? { line: change.line, display: change.display ?? undefined } : {};
  }
  if ("mission_goal" in effect) {
    const m = activeMissionOf(state.missions, playerId);
    const index = m ? m.requirements.findIndex((r, i) => "goal" in r && (m.progress[i] ?? 0) < 1) : -1;
    if (!m || index < 0) return {};
    store.append({ type: "mission_requirement_met", missionId: m.id, index });
    const r = m.requirements[index]!;
    return { line: `임무의 결과 조건을 채웠다: ${"goal" in r ? r.goal : ""}` };
  }
  if ("faction_resource" in effect) {
    const { resource, delta } = effect.faction_resource;
    const id = factionRef(state, effect.faction_resource.faction);
    if (!state.factions[id]) return {};
    store.append({ type: "faction_resource_changed", factionId: id, resource, delta });
    return {}; // 창고 사정은 배급과 소문으로만 드러난다
  }
  if ("faction_population" in effect) {
    const id = factionRef(state, effect.faction_population.faction);
    if (!state.factions[id]) return {};
    store.append({ type: "faction_population_changed", factionId: id, delta: effect.faction_population.delta });
    // 우리 무리에 사람이 들었으면 분대가 모자랄 때 확률로 한 명이 분대에 배치된다 (12-190)
    const joined = effect.faction_population.delta > 0 && id === state.characters[playerId]?.factionId ? refugeeToSquad(ctx) : null;
    return joined ? { line: joined } : {}; // 늘어난 입과 손은 배급·산출로 드러난다
  }
  if ("send_to" in effect) {
    const to = effect.send_to;
    // 갇힌 곳에서 다른 곳으로 옮겨지면 빠져나온 것이다 (빼앗긴 것은 두고 온다, 12-55)
    if (heldOf(state.characters[playerId]) && content.locations[to] && state.playerZone !== to) releasePlayer(ctx, false);
    if (!content.locations[to] || state.playerZone === to) return {};
    // 다른 구역으로 보내는 일은 이야기 글이 시간을 맡는다 (예전 그대로 0분)
    movePlayer(ctx, { zone: to }, "sent", { minutes: 0 });
    return { line: `${josa(content.locations[to]!.name, "으로/로")} 옮겨졌다. 함께 있던 인물은 따라오지 않는다.` };
  }
  if ("reveal_tie" in effect) {
    const a = whoOf(ctx, effect.reveal_tie.who, cast);
    const b = whoOf(ctx, effect.reveal_tie.other, cast);
    const tie = a && b ? tiesOf(state, content, a).find((t) => t.other === b) : undefined;
    if (!tie || tieKnown(state, tie)) return {};
    store.append({ type: "tie_revealed", key: tie.key });
    return { line: `알게 된 관계: ${josa(playerCalls(state, content, a!), "은/는")} ${playerCalls(state, content, b!)}의 ${TIE_LABELS[tie.kind]}다.` };
  }
  if ("faction_policy" in effect) {
    const { topic, option } = effect.faction_policy;
    const id = factionRef(state, effect.faction_policy.faction);
    const t = content.scenario.command?.policies.find((p) => p.id === topic);
    const o = t?.options.find((x) => x.id === option);
    if (!state.factions[id] || !t || !o) return {};
    store.append({ type: "faction_policy_set", factionId: id, topic, option });
    // 자기 무리의 방침만 안다
    return id === state.characters[playerId]!.factionId ? { line: `무리 방침이 바뀌었다: ${t.label} ${o.label}. ${o.summary}` } : {};
  }
  if ("join_faction" in effect) {
    const player = state.characters[playerId]!;
    const { faction, title, grace_days, occupation } = effect.join_faction;
    if (!content.factions[faction] || player.factionId === faction) return {};
    // 들어갈 자리 (12-309): 무소속은 이야기가 정한 자리, 없으면 붕괴 전 직업으로. 계급은 이야기가 자리까지 정했을 때만 이야기의 것
    const post = player.factionId ? (occupation ?? null) : postFor(state, content, occupation);
    const rank = (occupation ? effect.join_faction.rank : undefined) ?? postRank(content, post) ?? effect.join_faction.rank;
    // 무소속은 먼저 손님으로 들인다 (공통 규칙 22 받아들임, 12-308): 대표의 면담에서 권하면 그때 든다
    if (admitsAsGuest(state, content)) {
      const offerAt = firstOfferAt(content, state.time, ctx.rng);
      store.append({ type: "player_admitted", factionId: faction, ...(rank ? { rank } : {}), ...(title ? { title } : {}), ...(post ? { post } : {}), ...(grace_days ? { graceDays: grace_days } : {}), offerAt });
      const base = baseOfNow(store.getState(), content, faction);
      const there = !!base && base === store.getState().playerZone;
      return {
        line:
          `${content.factions[faction]!.name}에 손님으로 들었다. 아직 식구는 아니다 (분대·임무가 없다): 이 무리 땅에서는 재워 주고, 거점에서 밤을 넘기면 끼니를 나눠 준다. ` +
          (there || !base ? "몇 시간 안에 우두머리가 직접 만나 보고 식구가 되겠느냐고 물을 것이다 (이야기가 연다)." : `거점(${content.locations[base]?.name ?? base})에 가 있으면 우두머리가 직접 만나 보고 식구가 되겠느냐고 물을 것이다 (이야기가 연다).`),
      };
    }
    return joinFactionNow(ctx, faction, rank, title, grace_days, post);
  }
  if ("admission" in effect) {
    const a = admissionOf(state);
    if (!a) return {};
    if (effect.admission === "decline") {
      store.append({ type: "admission_deferred", offerAt: reofferAt(content, state.time) });
      return { line: `${content.factions[a.factionId]?.name ?? a.factionId}에 들어오라는 권유를 사양했다. 손님으로는 그대로 묵을 수 있고, 며칠 뒤에 대표가 다시 물을 것이다.` };
    }
    if (effect.admission === "accept") return joinFactionNow(ctx, a.factionId, a.rank, a.title, a.graceDays, a.post);
    // 권한 자리 대신 청한 자리로 (12-309): 직함은 그 자리의 것으로 새로
    const asked = askedPost(state, content, effect.admission.ask);
    if (!asked) return joinFactionNow(ctx, a.factionId, a.rank, a.title, a.graceDays, a.post);
    return joinFactionNow(ctx, a.factionId, asked.rank ?? a.rank, undefined, a.graceDays, asked.post);
  }
  if ("companion_join" in effect) {
    const id = whoOf(ctx, effect.companion_join.who, cast);
    const c = id ? state.characters[id] : undefined;
    if (!id || !c || id === playerId || c.dead || c.away || heldOf(c) || state.companions.includes(id)) return {};
    const template = c.extra?.template ? content.extras[c.extra.template] : undefined;
    const kind = effect.companion_join.kind ?? (template?.kind === "animal" ? "animal" : "purpose");
    const u = effect.companion_join.until;
    const until =
      kind === "purpose"
        ? { ...(u?.flag ? { flag: u.flag } : {}), ...(u?.zone ? { zone: u.zone } : {}), ...(u?.hours || !(u?.flag || u?.zone) ? { at: state.time + (u?.hours ?? 48) * 60 } : {}) }
        : undefined;
    // 임무 이야기로 데려가는 사람은 임무가 끝나면 거점에 넘긴다 (플레이 테스트 13: 데려온 탈영병이 보고 뒤에도 따라다녔다)
    // 효과는 이야기를 끝낸 뒤 적용되니 열린 이야기가 아니라 source로 찾는다 (12-305, PT29 약탈자: 그래서 늘 임무 없이 붙었다)
    const storyId = options.source ?? state.activeStorylet?.id;
    const story = storyId ? storyletOf(state, content, storyId) : undefined;
    const forMission = story?.when?.mission?.length ? activeMissionOf(state.missions, playerId)?.id : undefined;
    store.append({ type: "companion_joined", characterId: id, kind, ...(until ? { until } : {}), ...(forMission ? { missionId: forMission } : {}) });
    const name = playerCalls(store.getState(), content, id);
    return { line: `${josa(name, "이/가")} 이제 함께 다닌다 (구역을 옮겨도 따라온다).`, display: { type: "presence", npcName: name, action: "enter" } };
  }
  if ("companion_part" in effect) {
    const id = whoOf(ctx, effect.companion_part.who, cast);
    if (!id || !state.companions.includes(id)) return {};
    if (!state.bonds?.[id]) {
      const t = state.characters[id]?.extra?.template;
      store.append({ type: "companion_bond_changed", characterId: id, kind: t && content.extras[t]?.kind === "animal" ? "animal" : "kin" });
    }
    const name = playerCalls(state, content, id);
    if (!effect.companion_part.hours) {
      if (!state.playerZone) return {};
      const spot = currentPlace(state, content);
      store.append({ type: "companion_parted", characterId: id, zone: state.playerZone, until: null, place: spot?.id ?? null });
      return { line: `${josa(name, "은/는")} ${spot ? `${content.locations[state.playerZone]?.name ?? state.playerZone}의 ${spot.name}` : (content.locations[state.playerZone]?.name ?? state.playerZone)}에 남아 기다린다. 그 자리에 다시 오면 합류한다.` };
    }
    const until = state.time + effect.companion_part.hours * 60;
    store.append({ type: "companion_parted", characterId: id, zone: null, until });
    return { line: `${josa(name, "은/는")} 잠시 떨어져 간다. ${formatTime(until)}쯤 돌아온다.` };
  }
  if ("companion_leave" in effect) {
    const id = whoOf(ctx, effect.companion_leave.who, cast);
    if (!id || !state.companions.includes(id)) return {};
    store.append({ type: "companion_left", characterId: id });
    return { line: `${josa(playerCalls(state, content, id), "은/는")} 더는 함께 다니지 않는다.` };
  }
  if ("npc_body" in effect) {
    const { track, delta, chance } = effect.npc_body;
    const id = whoOf(ctx, effect.npc_body.who, cast);
    if (!id || id === playerId || track === content.scenario.harm_track) return {};
    if (chance < 1 && ctx.rng() >= chance) return {}; // 이번엔 아무 일도 없었다 (아무도 모른다)
    const change = changeCondition(ctx, id, track, delta, "이야기", reason);
    // 장면에 있는 사람의 보이는 변화만 GM에게 알린다 (숨은 단계는 아무도 모른다)
    return change?.line && store.getState().scene.present.includes(id) ? { line: change.line, display: change.display ?? undefined } : {};
  }
  if ("debt" in effect) {
    const id = factionRef(state, effect.debt.faction);
    if (!content.factions[id]) return {};
    const before = state.characters[playerId]!.debts[id] ?? 0;
    const delta = Math.max(-before, effect.debt.delta);
    if (delta === 0) return {};
    store.append({ type: "debt_changed", characterId: playerId, factionId: id, delta });
    const after = before + delta;
    const name = content.factions[id]!.name;
    return { line: delta > 0 ? `${name}에 빚을 졌다 (장부에 올랐다).` : after === 0 ? `${name}에 진 빚을 다 갚았다.` : `${name}에 진 빚을 조금 갚았다.` };
  }
  if ("npc_capture" in effect) {
    const id = whoOf(ctx, effect.npc_capture.who, cast);
    const npc = id ? state.characters[id] : undefined;
    if (!id || !npc || npc.dead || npc.away || heldOf(npc) || id === playerId) return {};
    const by = factionRef(state, effect.npc_capture.by);
    if (!content.factions[by]) return {};
    const zone = effect.npc_capture.zone ?? baseOfNow(state, content, by) ?? undefined;
    if (!zone) return {};
    captureNpc(ctx, id, by, zone);
    const name = playerCalls(state, content, id);
    return { line: `${josa(name, "은/는")} ${content.factions[by]!.name}에 붙잡혀 ${content.locations[zone]?.name ?? zone}에 갇혔다.`, display: { type: "presence", npcName: name, action: "leave" } };
  }
  if ("npc_release" in effect) {
    const id = whoOf(ctx, effect.npc_release.who, cast);
    const npc = id ? state.characters[id] : undefined;
    if (!id || !npc || !heldOf(npc)) return {};
    store.append({ type: "npc_released", npcId: id });
    const name = playerCalls(state, content, id);
    return { line: `${josa(name, "은/는")} 풀려나 ${content.factions[npc.factionId]?.name ?? "제 갈 길"} 쪽으로 돌아간다.`, display: { type: "presence", npcName: name, action: "leave" } };
  }
  if ("npc_depart" in effect) {
    const id = whoOf(ctx, effect.npc_depart.who, cast);
    const npc = id ? state.characters[id] : undefined;
    if (!id || !npc || npc.dead || npc.away) return {};
    // own: 주인공의 무리로 데려온다 (무소속이면 아무 일도 없다)
    const to = effect.npc_depart.to_faction === "own" ? state.characters[playerId]!.factionId || null : (effect.npc_depart.to_faction ?? null);
    if (effect.npc_depart.to_faction === "own" && !to) return {};
    store.append({ type: "npc_departed", npcId: id, toFaction: to });
    const name = playerCalls(state, content, id);
    // 우리 무리 사람이 떠나면 무리 안에 소식으로 돈다 (12-238, 플레이 테스트 13: 동료가 탈영해도 점호·소문에 아무 일이 없었다). 갇혀 있으면 모른다
    // 우리 무리 사람이 떠나면 무리 안의 소식으로 (공통 규칙 14). 남의 무리 일은 여기서 알리지 않는다
    const mine = state.characters[playerId]?.factionId;
    if (mine && npc.factionId === mine && to !== mine) {
      const fact = to ? `${josa(name, "이/가")} ${content.factions[to]?.name ?? to} 쪽으로 넘어갔다는 말이 무리 안에 돈다.` : `${josa(name, "이/가")} 무리에서 사라졌다. 탈영이라는 말이 무리 안에 돈다.`;
      hearNews(ctx, { fact, factions: [mine] });
    }
    return {
      // 이름 없는 사람(이야기 하나의 배역)은 도시를 떠나는 게 아니라 제 길로 간다 (PT36 두 판: 치명상인 사람이 "도시를 떠났다")
      line: to ? `${josa(name, "은/는")} ${content.factions[to]?.name ?? to} 쪽으로 넘어갔다.` : npc.extra && !content.npcs[id] ? `${josa(name, "은/는")} 제 길로 갔다. 다시 장면에 나오지 않는다.` : `${josa(name, "은/는")} 도시를 떠났다. 다시 장면에 나오지 않는다.`,
      display: { type: "presence", npcName: name, action: "leave" },
    };
  }
  // 자리를 떠서 외면으로 처리된 선택지는 행적을 남기지 않는다 (플레이 테스트 13: 지나쳤을 뿐인데 "[자비·적에게 호의] 탈영병을 보내 주었다")
  if ("deed" in effect && blameSuspended()) return {};
  if ("deed" in effect) {
    // GM이 이 장면의 판정(take_action)에서 같은 성격의 행적을 이미 남겼으면 겹쳐 남기지 않는다 (플레이 테스트 8: 같은 일이 두 줄)
    // 이야기가 열린 뒤 GM이 남긴 행적은 성격이 달라도 이 장면의 같은 일이다 (플레이 테스트 11: "들것을 잡고 부상자를 날랐다"가 두 줄)
    const openedAt = state.activeStorylet?.firedAt ?? Infinity;
    // GM이 남긴 행적만 본다 (플레이 테스트 12: 그 사이 시스템이 남긴 "점호 결석"을 같은 일로 집었다)
    const recent = Object.values(state.deeds)
      .filter((d) => d.actorId === playerId && !d.fabricatedBy && !!d.byGm && state.time - d.at <= 60 && (d.tags.some((t) => effect.deed.tags.includes(t)) || d.at >= openedAt))
      .at(-1);
    if (recent) return { line: `행적은 이미 기록됐다: ${sentence(recent.summary)}` };
    const { deed, visible } = recordDeed(ctx, { ...effect.deed, summary: fillStorylet(effect.deed.summary, vars), ...(effect.deed.mature ? { mature: fillStorylet(effect.deed.mature, vars) } : {}), noisy: false });
    return {
      line: `행적 기록: ${sentence(deed.summary)}${visible.length ? ` 본 사람: ${visible.join(", ")}.` : ""}`,
      display: { type: "deed", summary: deed.summary, tagLabels: deed.tags.map((t) => DEED_TAG_LABELS[t]), visibleWitnesses: visible },
    };
  }
  return {};
}

export const DIALOGUE_STYLES = ["novel", "script"] as const;
export type DialogueStyle = (typeof DIALOGUE_STYLES)[number];
export const DIALOGUE_STYLE_LABELS: Record<DialogueStyle, string> = { novel: "소설", script: "대본" };

export const gameOptionsPatchSchema = z
  .strictObject({
    mature: z.boolean().optional().describe("성인 주제(성인 사이의 잠자리를 암전으로, 성적인 농담·괴롭힘·위협)를 다룬다. 연애는 이것과 상관없이 나온다"),
    dialogue: z.enum(DIALOGUE_STYLES).optional().describe("대화 형식. novel 소설(대사를 서술에 녹인다) / script 대본(대사를 '이름: \"대사\"' 줄로 뗀다)"),
  })
  .refine((x) => x.mature !== undefined || x.dialogue !== undefined, "바꿀 설정을 하나 이상 준다.");
export type GameOptionsPatch = z.infer<typeof gameOptionsPatchSchema>;

/** 세계 설정을 바꾼다 (수위 12-57, 대화 형식 12-63). 바뀐 것만 이벤트로 남긴다. 바뀐 설정을 한 줄씩 */
export function setGameOptions(ctx: ToolContext, patch: GameOptionsPatch): string[] {
  const now = ctx.store.getState().options;
  const event = {
    type: "content_options_set" as const,
    ...(patch.mature !== undefined && patch.mature !== now.mature ? { mature: patch.mature } : {}),
    ...(patch.dialogue !== undefined && patch.dialogue !== now.dialogue ? { dialogue: patch.dialogue } : {}),
  };
  const lines: string[] = [];
  if (event.mature !== undefined) lines.push(event.mature ? "성인 주제를 켰다. 이제 그런 이야기가 열릴 수 있다 (성인끼리만, 장면은 암전)." : "성인 주제를 껐다. 그런 이야기는 열리지 않는다.");
  if (event.dialogue !== undefined) lines.push(`대화 형식을 ${josa(DIALOGUE_STYLE_LABELS[event.dialogue], "으로/로")} 바꿨다. 다음 서술부터 그 형식으로 쓴다.`);
  if (lines.length) ctx.store.append(event);
  return lines;
}

/** 설정을 바꾼다: 플레이어가 성인 주제나 대화 형식을 바꾸겠다고 할 때만 (상태 화면의 설정에서도 바꿀 수 있다) */
export const setContentOptions = defineTool({
  name: "set_content_options",
  description:
    "이 세계의 설정을 바꾼다. mature: 수위 (12-57). 성인 주제(성인 사이의 잠자리는 암전으로, 성적인 농담·괴롭힘·위협)를 다룬다. 연애는 수위와 상관없이 나온다. " +
    "켜져 있어도 미성년자는 어떤 경우에도 그 대상이 아니고, 노골적인 묘사는 하지 않는다. " +
    "dialogue: 대화 형식. novel(소설, 대사를 서술에 녹인다) / script(대본, 대사를 따로 줄로 뗀다). 플레이어가 직접 바꾸겠다고 할 때만 부른다.",
  schema: gameOptionsPatchSchema,
  run(input, ctx) {
    const lines = setGameOptions(ctx, input);
    return {
      ok: true,
      resultText: lines.length ? lines.join(" ") : "이미 그 설정이다.",
      display: { type: "time", activityLabel: "설정", durationLabel: "", fromLabel: "", toLabel: "" },
      silent: true,
    };
  },
});

export const STORYLET_TOOLS = [resolveStorylet, improviseStorylet, setContentOptions] as const;

/**
 * 길 위의 일 (12-53): 구역을 옮긴 뒤 길의 위험별 확률로 길 위의 이야기 하나를 연다 (이야기 사이 간격과 상관없다).
 * 진행 중인 이야기가 있으면 열지 않는다. 연 이야기의 시작 표시를 돌려준다
 */
export function runRoadEvent(ctx: ToolContext, risk = 1): ToolDisplayEvent[] {
  const { store, content, rng } = ctx;
  const travel = content.scenario.travel;
  const state = store.getState();
  if (!travel || !state.lastRoute || state.activeStorylet || state.battle) return [];
  // 위급할 때나 앞 이야기가 막 열렸을 때는 길 위의 일도 열지 않는다 (12-191)
  if (inCrisis(state, content) || justHadStory(state, content)) return [];
  // 탈 것으로 빨리 지나가면 길 위의 일이 덜 생긴다 (12-137)
  // 원인 있는 만남 (12-242): 그 길 끝의 최근 교전·들킨 일로 한 단계 오른다
  const cause = routeCause(state, content);
  const chance = (travel.chance[Math.min(3, routeDanger(content, state) + (cause ? 1 : 0))] ?? 0) * risk;
  if (rng() >= chance) return [];
  // 우리 땅끼리 오가는 길에서는 위협 이야기를 고르지 않는다 (공통 규칙 11, 12-240: 우리 땅 두 구역 사이 30분 길에서 밤길의 발소리)
  const ownRoad = onOwnLand(state, state.lastRoute.from) && onOwnLand(state, state.lastRoute.to);
  const candidates = roadStorylets(state, content, travel.tag).filter((s) => !ownRoad || !isThreat(content, s));
  // 12-305의 "길목 이야기 먼저"는 12-313에 길목을 구역으로 합치며 뺐다 (길목 이야기는 주인 없는 땅의 길 이야기로, 이야기 묶음에서 다시 본다)
  const storylet = pickStorylet(candidates, rng);
  if (!storylet) return [];
  const cast = castOrFirst(state, content, storylet, rng);
  if (!cast) return [];
  const displays = fireStorylet(ctx, storylet, cast);
  displays.push({ type: "storylet", event: "started", title: storyTitle(store.getState(), content, storylet), detail: setupText(store.getState(), content) });
  // 왜 이 길에서 마주쳤는지 (플레이어가 원인을 알아챌 수 있게)
  if (cause) displays.push({ type: "belief", fact: cause, sourceLabel: "", note: `(길 위의 일이 잦은 까닭: ${cause}. 서술에 녹인다)` });
  return displays;
}

/** 정해진 태그의 이야기 하나를 바로 연다 (D5 몰려든 구역, D6 들킨 침입). 진행 중인 이야기·전투가 있으면 열지 않는다 */
export function runTagEvent(ctx: ToolContext, tag: string): ToolDisplayEvent[] {
  const { store, content, rng } = ctx;
  const state = store.getState();
  if (state.activeStorylet || state.battle) return [];
  // 한 일의 결과라 하루 상한·위협 간격에 걸리지 않는다
  const storylet = pickStorylet(roadStorylets(state, content, tag, state.time, { pacing: false }), rng);
  if (!storylet) return [];
  const cast = castOrFirst(state, content, storylet, rng);
  if (!cast) return [];
  const displays = fireStorylet(ctx, storylet, cast);
  displays.push({ type: "storylet", event: "started", title: storyTitle(store.getState(), content, storylet), detail: setupText(store.getState(), content) });
  return displays;
}

/**
 * 소리를 듣고 감염체가 몰려온다 (플레이 테스트 12): 그날 소리가 noise_at에 닿으면 swarm_hours 뒤에 그 구역이 한 단계 오른다.
 * 그때 주인공이 그 구역에 있으면 들어설 때처럼 마주침을 굴린다 (머물러도 아무 일이 없었다)
 */
export function runSwarms(ctx: ToolContext): ToolDisplayEvent[] {
  const rules = ctx.content.scenario.infestation;
  if (!rules?.swarm_hours) return [];
  const [lo, hi] = rules.swarm_hours;
  const out: ToolDisplayEvent[] = [];
  for (const [zone, noise] of Object.entries(ctx.store.getState().zoneNoise)) {
    const state = ctx.store.getState();
    const swarm = state.swarms[zone];
    if (noise.level >= rules.noise_at && (!swarm || swarm.day !== noise.day)) {
      const at = state.time + Math.round((lo + ctx.rng() * Math.max(0, hi - lo)) * 60);
      ctx.store.append({ type: "swarm_set", zone, day: noise.day, at, done: false });
      continue;
    }
    if (!swarm || swarm.done || state.time < swarm.at) continue;
    ctx.store.append({ type: "swarm_set", zone, day: swarm.day, at: swarm.at, done: true });
    // 바리케이드 (12-176): 막힌 길로는 덜 들어온다
    const rise = barrierRise(ctx.content, state, zone);
    if (rise < 1 && ctx.rng() >= rise) continue;
    const now = infestationOf(ctx.content, state, zone);
    if (now < 3) ctx.store.append({ type: "infestation_changed", zone, level: now + 1, cause: "소음" });
    // 그 자리에 있으면 몰려온 것과 마주친다. 이미 가장 많은 곳이라 단계가 오르지 않았어도 한 번은 굴린다 (플레이 테스트 13: 병원에서는 어떤 소리에도 결과가 없었다)
    if (state.playerZone === zone && !heldOf(state.characters[state.playerId])) {
      ctx.store.append({ type: "swarm_set", zone, day: swarm.day, at: swarm.at, done: true, met: true });
      out.push(...runInfestedArrival(ctx, zone, { atLeast: now >= 3 ? 1 : 0 }));
    }
  }
  return out;
}

/** 몰려든 구역에 들어섰을 때 (D5): 기준값보다 높은 단계 하나당 arrival.per_level 확률 */
export function runInfestedArrival(ctx: ToolContext, zone: string, options: { atLeast?: number } = {}): ToolDisplayEvent[] {
  const rule = ctx.content.scenario.infestation?.arrival;
  if (!rule) return [];
  const state = ctx.store.getState();
  // 몰려든 뒤 처음 들어서면 반드시 한 번 마주친다 (플레이 테스트 13: 몰려든 순간 다른 곳에 있었다가 들어서면 아무 일도 없었다)
  const swarm = state.swarms[zone];
  const raised = infestationOf(ctx.content, state, zone) - baseInfestation(ctx.content, zone);
  if (swarm?.done && !swarm.met && raised > 0) {
    ctx.store.append({ type: "swarm_set", zone, day: swarm.day, at: swarm.at, done: true, met: true });
    const met = runTagEvent(ctx, rule.tag);
    if (met.length) return met;
  }
  // atLeast: 이미 가장 많은 구역에서 소리를 낸 때처럼 단계가 더 오르지 않아도 굴린다
  const excess = Math.max(options.atLeast ?? 0, raised);
  if (excess <= 0 || ctx.rng() >= excess * rule.per_level) return [];
  return runTagEvent(ctx, rule.tag);
}

/** 적대하는 무리의 땅에서 숨기·몰래 하기가 실패했을 때 (D6) */
export function runAlarm(ctx: ToolContext, move: string): ToolDisplayEvent[] {
  const rule = ctx.content.scenario.alarm;
  if (!rule || !rule.moves.includes(move)) return [];
  return raiseAlarm(ctx);
}

/** 적대하는 땅에서 들켰다: 경보 이야기(scenario.alarm.tag)를 연다. 이동 판정의 실패(runAlarm)와, 그 땅 주인 무리 사람이 본 행적·공격(12-266)이 부른다 */
export function raiseAlarm(ctx: ToolContext): ToolDisplayEvent[] {
  const rule = ctx.content.scenario.alarm;
  if (!rule) return [];
  const state = ctx.store.getState();
  // 갇혀 있으면 경보 대신 다시 끌려온다 (플레이 테스트 12: 탈출 실패에 "다시 끌려왔다"와 경보 이야기가 함께 열렸다)
  if (pausedWhileHeld(state, "alarm")) return [];
  if (!hostileHere(ctx)) return [];
  const out = runTagEvent(ctx, rule.tag);
  // 들킨 결과(공통 규칙 3)는 경보 이야기가 열렸든 아니든 남는다 (12-269, 우회 점검: 경보 이야기가 쉬는 중이면 들켜도 아무 일이 없었다)
  const owner = state.zones[state.playerZone ?? ""]?.owner ?? null;
  const spotted = onSpotted(ctx, owner).join(" ") || null;
  if (spotted) out.push({ type: "belief", fact: "들켰다. 들키지 않아야 하는 임무였다", sourceLabel: BELIEF_SOURCE_LABELS.seen, note: spotted });
  // 경보 이야기가 열리지 않아도 들킨 일은 결과에 알린다 (PT34 졸병: 행적엔 "들켰다"가 남았는데 결과 글엔 아무 말이 없었다)
  else if (!out.some((d) => d.type === "storylet") && owner) {
    const line = `${ctx.content.factions[owner]?.name ?? "이 땅의 무리"} 쪽 누군가 낌새를 챘다. 들켰다`;
    out.push({ type: "belief", fact: line, sourceLabel: BELIEF_SOURCE_LABELS.seen, note: `${line} (몰래 들어온 것이 행적으로 남았다). 들킨 장면을 서술한다: 멀리서 누가 소리치거나 발소리가 다가온다. 누가 몇 명인지는 지어내지 않는다.` });
  }
  return out;
}

/** 지금 구역이 주인공을 적대하는 무리의 땅인가 (무소속은 낯선 사람을 잡아가는 무리·현상금을 건 무리의 땅) */
export function hostileHere(ctx: ToolContext): boolean {
  return hostileZone(ctx.store.getState(), ctx.content);
}

export function hostileZone(state: GameState, content: Content): boolean {
  return hostileLand(state, content, state.playerZone);
}


/**
 * 효과의 무리 자리: own = 주인공의 무리, zone_owner = 지금 구역의 주인 (다투는 땅, 12-54), 그 밖은 세력 id.
 * 주인이 없으면 빈 문자열 (효과가 아무 일도 하지 않는다)
 */
function factionRef(state: GameState, x: string): string {
  if (x === "own") return state.characters[state.playerId]?.factionId ?? "";
  if (x === "zone_owner") return (state.playerZone && state.zones[state.playerZone]?.owner) || "";
  if (x === "captor") return heldOf(state.characters[state.playerId])?.by ?? "";
  if (x === "bounty") return state.bounties[0] ?? "";
  return x;
}

/** 주인공이 무리에 들어간다 (무소속이면 가입, 무리에 있으면 옮김, 12-21). 손님의 받아들임(공통 규칙 22)도 여기로 */
function joinFactionNow(
  ctx: ToolContext,
  faction: string,
  rank: string | undefined,
  title: string | undefined,
  graceDays: number | undefined,
  post?: string | null,
): { line?: string; display?: ToolDisplayEvent } {
  const { store, content } = ctx;
  const state = store.getState();
  const playerId = state.playerId;
  const player = state.characters[playerId]!;
  if (!content.factions[faction] || player.factionId === faction) return {};
  const from = player.factionId ? (content.roles[state.roleId]?.label ?? content.factions[player.factionId]?.name ?? "") : "무소속";
  // 붙잡은 무리에 들면 더는 포로가 아니다 (빼앗긴 것도 돌려받는다, 12-55)
  if (heldOf(player)) releasePlayer(ctx, heldOf(player)!.by === faction);
  const made = joinRole(content, faction, rank, { age: player.age, title, occupation: post ?? player.occupation?.id ?? null });
  // 새로 든 사람은 무리 사람들 이름을 아직 모른다: 들어가며 이름을 듣는 상관만 서로 안다. 나머지는 만나서 이름을 듣는다 (learn_name).
  // 처음부터 그 무리에 있던 시나리오·계승과 다르다 (방문자가 무리에 든 뒤 처음 본 의무실 보조가 이름으로 나왔다)
  const role = { ...made, known_npcs: made.commander ? [made.commander] : [] };
  // 예전 무리의 임무는 거기서 끝난다: 새 무리 임무를 막거나 새 무리 규율로 벌하지 않게 (플레이 테스트 14, 방문자 T51~T63)
  const left = leaveMissionsBehind(ctx);
  // 그 무리에서 처음 듣는 사정: 같은 계급 시나리오의 시작 지식 (다른 계급의 지식은 주지 않는다)
  const preset = role.beliefs_preset ? content.beliefs[role.beliefs_preset] : undefined;
  let no = store.getState().nextBeliefNo;
  const beliefs = (preset?.beliefs ?? []).map((b) => ({ id: `b_${no++}`, fact: b.fact, source: b.source === "seen" ? ("report" as const) : b.source, accuracy: b.accuracy, learnedAt: state.time }));
  const grace = graceDays;
  store.append({ type: "player_joined_faction", factionId: faction, rank: role.rank, role, beliefs, ...(grace ? { graceUntil: state.time + grace * MINUTES_PER_DAY } : {}) });
  const commander = role.commander ? state.characters[role.commander]?.name : undefined;
  // 들어가며 처음 알게 된 이름이면 그렇다고 (플레이 테스트 12: 이름 모르던 분대장이 바로 "상관은 강태호"로 나왔다)
  const newName = !!role.commander && !knowsName(state, state.playerId, role.commander);
  return {
    line:
      `${content.factions[faction]!.name}에 들어갔다 (${role.label}).${commander ? ` 상관은 ${commander}${newName ? " (이제 이름을 안다)" : ""}.` : ""}${squadPost(content, role.occupation) ? "" : " 분대에는 들지 않는다."} 이제 이 무리의 배급과 임무를 받는다.` +
      (grace ? ` 처음 ${grace}일은 적응 기간이라 위험한 임무를 맡기지 않는다.` : "") +
      (player.factionId ? ` 전에 있던 무리(${content.factions[player.factionId]?.name ?? player.factionId})의 사람들은 이제 남이다.` : "") +
      (beliefs.length ? ` 이 무리 사정을 ${beliefs.length}가지 들었다 (상태의 믿음).` : "") +
      left.lines.map((l) => ` ${l}`).join(""),
    display: { type: "promotion", name: player.name, fromLabel: from, toLabel: role.label },
  };
}
