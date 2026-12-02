import type { Content } from "../content/schemas.ts";
import { aliasOf, firstMetAt, hasMet, JUST_MET_MINUTES, knowsName } from "../game/acquaintance.ts";
import { isCreature } from "../game/kinds.ts";
import type { GameState } from "../game/state.ts";
import { formatAgo, formatTime, START_TIME } from "../rules/time.ts";
import type { TurnSummary } from "./log.ts";

/**
 * 함께 겪은 일 (12-371): 새 세션의 GM은 앞 세션을 모른다. GM이 recall로 찾기를 기다리지 않고,
 * 장면에 있는 사람과 지금 구역에 대해 주인공의 일지(요약)에 남은 것을 엔진이 붙인다.
 * 찾는 법은 요약에 붙은 꼬리표(그때 장면에 있던 사람·구역)와, 꼬리표가 없는 옛 요약은 이름 맞추기. RAG는 쓰지 않는다 (결과가 정해져 있게).
 * summaries는 현재 주인공의 것만 넘긴다 (원칙 4: 주인공이 아는 기억)
 */

/** 사람마다 붙이는 요약 수 */
export const HISTORY_PER_PERSON = 2;
/** 구역에 붙이는 요약 수 */
export const HISTORY_PER_ZONE = 2;
/** 요약 한 개를 자르는 길이 (전부는 ?일지·recall) */
export const HISTORY_SNIPPET = 240;

const snippet = (s: TurnSummary) => {
  const text = s.text.replace(/\s+/g, " ").trim();
  return `[${formatTime(s.time)}${s.kind === "scene" ? " · 장면" : ""}] ${text.length > HISTORY_SNIPPET ? `${text.slice(0, HISTORY_SNIPPET)}…` : text}`;
};
const keyOf = (s: TurnSummary) => `${s.kind}|${s.turn}|${s.time}|${s.text}`;

/** 이 요약에 그 사람이 나오는가: 꼬리표가 있으면 꼬리표로, 없는 옛 요약은 주인공이 아는 이름으로 */
function mentions(s: TurnSummary, id: string, name: string | null): boolean {
  if (s.people) return s.people.includes(id);
  return !!name && name.length >= 2 && s.text.includes(name);
}

/** 이 요약이 그 구역의 일인가: 꼬리표가 있으면 꼬리표로, 없는 옛 요약은 구역 이름으로 */
function atZone(s: TurnSummary, zone: string, zoneName: string | null): boolean {
  if (s.zone !== undefined && s.zone !== null && s.zone !== "") return s.zone === zone;
  return !!zoneName && zoneName.length >= 2 && s.text.includes(zoneName);
}

/** 놀이 중에 처음 마주친 때. 원래 알던 사이(놀이 시작 전부터)면 null */
function firstMet(state: GameState, content: Content, id: string): number | null {
  const at = firstMetAt(state, content, id);
  return at !== null && at >= START_TIME ? at : null;
}

type PersonBlock = { call: string; head: string; picks: TurnSummary[] };

function personBlock(state: GameState, content: Content, id: string, summaries: readonly TurnSummary[]): PersonBlock | null {
  const c = state.characters[id];
  if (!c || id === state.playerId || isCreature(content, c) || !hasMet(state, state.playerId, id)) return null;
  const named = knowsName(state, state.playerId, id);
  const call = named ? c.name : aliasOf(state, content, id);
  const met = firstMet(state, content, id);
  // 처음 마주치기 전의 요약은 그 사람의 일이 아니다 (PT48 a: 처음 마주친 때보다 앞선 기록이 붙었다)
  const about = summaries.filter((s) => mentions(s, id, named ? c.name : null) && (met === null || s.time >= met));
  // 방금 처음 마주쳤고 함께 겪은 일도 없으면 붙이지 않는다 (PT48: 이야기가 막 만든 엑스트라에게 "전에 마주친 적이 있다")
  if (about.length === 0 && (met === null ? !named : met >= state.time - JUST_MET_MINUTES)) return null;
  const last = about.at(-1);
  const head = [
    // 이름을 아는데 만남 기억이 없으면 놀이 전부터 아는 사이, 이름도 모르면 언제 만났는지만 모른다 (PT49: 배역 엑스트라가 "원래 알던 사이다")
    met !== null ? `${formatTime(met)}에 처음 마주쳤다` : named ? "원래 알던 사이다" : "전에 마주친 적이 있다",
    ...(last ? [`일지에 마지막으로 함께 나온 때: ${formatTime(last.time)} (${formatAgo(state.time, last.time)})`] : []),
  ].join(" · ");
  return { call, head: `- ${call}: ${head}`, picks: pickForPerson(about) };
}

/**
 * 사람에게 붙일 요약: 그 사람이 나온 마지막 장면 요약과, 그 뒤의 마지막 턴 요약.
 * 최근 것만 고르면 "인사하고 나왔다" 같은 턴 요약이 장면 요약을 밀어냈다 (12-371 실제 세이브 확인)
 */
function pickForPerson(about: readonly TurnSummary[]): TurnSummary[] {
  const scene = about.filter((s) => s.kind === "scene").at(-1);
  if (!scene) return about.slice(-HISTORY_PER_PERSON);
  const after = about.filter((s) => s.kind === "turn" && s.turn > scene.turn);
  return [scene, ...after.slice(-(HISTORY_PER_PERSON - 1))];
}

/** 이번에 머무는 동안이라도 이만큼 지난 요약은 "전에 있었던 일"로 본다 (분). 거점에 며칠 머물면 1일차 요약만 남았다 (PT48 h) */
const ZONE_STAY_OLD = 6 * 60;

/** 지금 구역에서 전에 있었던 일: 이번에 머무는 동안의 최근 요약은 빼고, 장면 요약을 먼저 최근 것부터 */
function zoneLines(state: GameState, content: Content, summaries: readonly TurnSummary[], shown: ReadonlySet<string> = new Set()): string[] {
  const zone = state.playerZone;
  if (!zone) return [];
  const zoneName = content.locations[zone]?.name ?? null;
  let i = summaries.length - 1;
  while (i >= 0 && atZone(summaries[i]!, zone, zoneName)) i--;
  // 사람 줄에 이미 실은 요약은 빼고 고른다 (PT49 b·c: 같은 장면 요약이 사람별·구역별로 두세 번 되풀이됐다)
  const before = summaries.filter((s, n) => atZone(s, zone, zoneName) && (n <= i || s.time <= state.time - ZONE_STAY_OLD) && !shown.has(keyOf(s)));
  if (before.length === 0) return [];
  const scenes = before.filter((s) => s.kind === "scene").slice(-HISTORY_PER_ZONE);
  const room = HISTORY_PER_ZONE - scenes.length;
  const turns = room > 0 ? before.filter((s) => s.kind !== "scene").slice(-room) : [];
  const picked = [...scenes, ...turns].sort((a, b) => a.time - b.time || a.turn - b.turn);
  return [`- ${zoneName ?? zone}에서 전에 있었던 일:`, ...picked.map((s) => `  · ${snippet(s)}`)];
}

/** 장면 정보의 "함께 겪은 일" 덩어리. 붙일 것이 없으면 빈 글 */
export function describeSharedHistory(state: GameState, content: Content, summaries: readonly TurnSummary[]): string {
  const blocks = state.scene.present.map((id) => personBlock(state, content, id, summaries)).filter((b): b is PersonBlock => !!b);
  // 같은 요약이 여러 사람에게 실리면 한 번만 싣는다 (PT48 h: 같은 장면 줄이 사람마다 네 번 되풀이됐다)
  const shown = new Map<string, string>();
  const people = blocks.flatMap((b) => [
    b.head,
    ...b.picks.map((s) => {
      const key = keyOf(s);
      const first = shown.get(key);
      // 어느 줄과 같은지 이름으로 (PT49 c: "위와 같은 일"이 바로 윗줄이 아니라 앞사람 줄을 가리켜 헷갈렸다)
      if (first) return `  · [${formatTime(s.time)}${s.kind === "scene" ? " · 장면" : ""}] ${first} 줄과 같은 일`;
      shown.set(key, b.call);
      return `  · ${snippet(s)}`;
    }),
  ]);
  const zone = zoneLines(state, content, summaries, new Set(shown.keys()));
  if (people.length === 0 && zone.length === 0) return "";
  return [
    "함께 겪은 일 (주인공의 그때 일지에서. 그 뒤에 바뀐 것은 지금 상태·임무 줄이 맞다. 처음 만나는 사이·처음 온 곳처럼 굴지 않는다. 여기 없는 지난 일은 지어내지 말고 recall로 찾는다):",
    ...people,
    ...zone,
  ].join("\n");
}
