import { josa } from "../text.ts";
import { SEGMENT_LABELS } from "../rules/time.ts";
import type { Content } from "../content/schemas.ts";
import { PROMOTION } from "./missions.ts";

/**
 * 무리의 문화와 규율 (기획서 9.9). 규율 단계의 수치는 시나리오(discipline), 무리마다 고르는 것은 콘텐츠(culture).
 * 규율이 없거나 무리에 속하지 않으면 기본값(질서: 지금까지의 규칙)
 */
export type Discipline = {
  id: string;
  label: string;
  abandonMerit: number;
  expireMerit: number;
  countsDisobedience: boolean;
  maxDisobedience: number;
  deedSeverity: number;
  orderWord: string;
  pairRule: boolean;
};

const DEFAULT: Discipline = {
  id: "orderly",
  label: "질서",
  abandonMerit: -2,
  expireMerit: -2,
  countsDisobedience: true,
  maxDisobedience: PROMOTION.maxDisobedience,
  deedSeverity: 2,
  orderWord: "명령",
  pairRule: true,
};

export function disciplineOf(content: Content, factionId: string | null | undefined): Discipline {
  const id = factionId ? content.factions[factionId]?.culture?.discipline : undefined;
  const d = id ? content.scenario.discipline[id] : undefined;
  if (!id || !d) return DEFAULT;
  return {
    id,
    label: d.label,
    abandonMerit: d.abandon_merit,
    expireMerit: d.expire_merit,
    countsDisobedience: d.counts_disobedience,
    maxDisobedience: d.max_disobedience,
    deedSeverity: d.deed_severity,
    orderWord: d.order_word,
    pairRule: d.pair_rule,
  };
}

/**
 * 역할의 권한 (roles/*.yaml access). core가 아는 것: ration(무리의 배급을 받는다), mission_board(상관이 그날의 임무를 내놓는다).
 * 나머지(예: treatment_room)는 GM이 보는 특권이다. 역할에 access가 비어 있으면 무리에 속한 사람은 배급·임무를 받는다
 */
export function hasAccess(content: Content, state: { roleId: string; playerId: string; characters: Record<string, { factionId: string }> }, key: string): boolean {
  const player = state.characters[state.playerId];
  if (!player?.factionId) return false;
  const access = content.roles[state.roleId]?.access ?? [];
  if (access.length === 0) return (CORE_ACCESS as readonly string[]).includes(key);
  return access.includes(key);
}

/** core가 스스로 다루는 권한 (배급·임무). GM 상태에는 보이지 않는다 */
const CORE_ACCESS = ["ration", "mission_board"] as const;

/**
 * GM에게 보여 줄 특권 줄: GM이 판단에 쓰는 것만 (12-260, PT15 졸병: "권한: 배급 · 임무 게시판"은 코드가 알아서 하는 일이라 GM이 할 것이 없었다)
 */
export function describeAccess(content: Content, roleId: string): string {
  const access = (content.roles[roleId]?.access ?? []).filter((a) => !(CORE_ACCESS as readonly string[]).includes(a));
  if (!access.length) return "";
  return `특권: ${access.map((a) => content.scenario.access_labels[a] ?? a).join(" · ")}`;
}

/** GM에게 줄 소속 무리의 문화 (연기와 판단에 쓴다) */
export function describeCultureForGm(content: Content, factionId: string): string {
  const f = content.factions[factionId];
  const c = f?.culture;
  if (!f || !c) return "";
  const d = disciplineOf(content, factionId);
  return [
    `${f.name}의 문화 (규율: ${d.label}): ${c.summary}`,
    ...(c.rules.length ? [`규칙: ${c.rules.join(" / ")}`] : []),
    ...(c.address ? [`호칭: ${c.address}`] : []),
    ...(c.punishment ? [`어기면: ${c.punishment}`] : []),
    // 점호 (플레이 테스트 13: 언제 세는지 보이지 않았다)
    ...(c.roll_call?.length ? [`점호: ${josa(c.roll_call.map((x) => SEGMENT_LABELS[x]).join("·"), "이/가")} 시작될 때. 우리 거점에서 자고 있으면 동료가 깨우고, 그대로 다시 자면 작은 불복종 행적이 남는다 (임무·외출로 거점 밖에 있으면 세지 않는다)`] : []),
    `임무는 이 무리에서 "${d.orderWord}"이다. ${d.countsDisobedience ? `버리거나 기한을 넘기면 임무 미수행으로 기록된다` : "버려도 임무 미수행으로 치지 않는다"}. NPC는 이 문화대로 말하고 반응한다.`,
  ].join("\n");
}
