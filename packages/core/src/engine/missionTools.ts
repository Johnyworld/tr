import { partyZoneAt } from "../sim/parties.ts";
import { settleWarCause, warCauses, type WarCause } from "./warAftermath.ts";
import { hostileFaction } from "../rules/home.ts";
import { forceWords } from "./battleTools.ts";
import { activeCompanions } from "../game/companions.ts";
import { storyletOf } from "../story/storylets.ts";
import { restDays } from "../rules/rest.ts";
import { capturedDuringMission, graceExcuse, missionExcuse } from "../rules/blame.ts";
import { heldOf, pausedWhileHeld } from "../rules/held.ts";
import { maskUnknownNames } from "./storyletTools.ts";
import { rankName } from "../game/ranks.ts";
import { describePromotionOffer, offerPromotion } from "./promotion.ts";
import { harmTrack, incapacitatingSymptom} from "../scenario/scenario.ts";
import { infestationOf, worstOverrun } from "../game/infestation.ts";
import { occupationOf } from "../game/occupation.ts";
import { changeStanding } from "./growth.ts";
import { issueArmory, issueOutfit, returnArmory } from "./armory.ts";
import { playerCalls } from "../game/acquaintance.ts";
import { squadMembers, squadOf } from "./command.ts";
import { assignBuddy, assignSquad, hasLooseMates, joinMissionParty, missionPartyPlan, partyChoices, releaseBuddies, type MissionPartyInput } from "./companionTools.ts";
import { leaderOf } from "../rules/company.ts";
import { disciplineOf, hasAccess } from "../game/culture.ts";
import { josa } from "../text.ts";
import { neighbors } from "../sim/war.ts";
import { gainMeritXp } from "./growth.ts";
import { z } from "zod";
import { CHECK_OUTCOME_LABELS } from "../rules/check.ts";
import { moveLabel } from "../scenario/scenario.ts";
import type { Scenario } from "../scenario/schema.ts";
import { ACTIVITY_COSTS, ACTIVITY_LABELS, dayOf, formatDuration, formatTime, MINUTES_PER_DAY, missionDeadline } from "../rules/time.ts";
import type { Content, MissionRequirement } from "../content/schemas.ts";
import { moveOf } from "../scenario/scenario.ts";
import { effectiveSkill } from "./traits.ts";
import type { Character } from "../game/character.ts";
import { baseOf } from "./captivity.ts";
import { hereWithMe, undecidedWalkers, whereLabel } from "../rules/place.ts";
import { enterScene } from "./extras.ts";

/** 상관이 장면에 있는가. 같은 장소에 있으면 장면에 들인다 (12-261, 공통 규칙 15. PT16 분대장·섬: 막사에 있는 상관을 매번 따로 들였다) */
function meetHere(ctx: ToolContext, id: string): boolean {
  const state = ctx.store.getState();
  if (state.scene.present.includes(id)) return true;
  // 거점 밖에 사는 상관이 아침에 들른다 (12-311, 공통 규칙 22): 분대 없는 자리, 우리 거점, 하루 한 번
  if (!hereWithMe(state, ctx.content, id)) {
    if (id !== commanderIdOf(state, ctx.content) || !chiefVisits(state, ctx.content, id)) return false;
    ctx.store.append({ type: "chief_visited", day: dayOf(state.time) });
    enterScene(ctx, id);
    visited.set(ctx.store, id);
    return true;
  }
  enterScene(ctx, id);
  entered.set(ctx.store, id);
  return true;
}

/** 이번 도구에서 거점에 들른 상관 (12-311) */
const visited = new WeakMap<object, string>();

/** 이번 도구에서 들인 상관 (결과 글에 한 줄, 12-262 PT17 분대장·섬) */
const entered = new WeakMap<object, string>();
function enteredLine(ctx: ToolContext): string[] {
  const came = visited.get(ctx.store);
  visited.delete(ctx.store);
  if (came) {
    const s = ctx.store.getState();
    const home = ctx.content.npcs[came]?.zone;
    return [`(${josa(playerCalls(s, ctx.content, came), "이/가")} ${home ? `${ctx.content.locations[home]?.name ?? home}에서 ` : ""}건너와 거점에 들렀다. 일감을 주러 온 길이다)`];
  }
  const id = entered.get(ctx.store);
  entered.delete(ctx.store);
  return id ? [`(같은 장소에 있던 ${josa(playerCalls(ctx.store.getState(), ctx.content, id), "을/를")} 장면에 들였다)`] : [];
}
import type { GameState } from "../game/state.ts";
import { captivesOf, offerStillOpen,
  activeMissionOf,
  atMissionPlace,
  evaluateMission,
  isRequirementMet,
  MERIT,
  MISSION_STATUS_LABELS,
  missionStatusLabel,
  MISSION_CHECK_TRIES,
  MISSIONS_PER_DAY,
  pickDailyOffers,
  type MissionInstance,
  commanderOf as commanderIdOf,
  IMPROVISED_MISSION,
  missionSource,
} from "../game/missions.ts";
import { defineTool, signed, type ToolContext, type ToolDisplayEvent, type ToolOutcome } from "./toolkit.ts";
import { recordDeed, learn } from "./reputationTools.ts";
import { grantRewards } from "./rewards.ts";
import { itemResource } from "./market.ts";
import { cargoOf, entrustedHeld, fromFactionHeld } from "../rules/entrusted.ts";
import {ownedBy, baseOfNow } from "../rules/home.ts";
import { storyTitle } from "./storyletTools.ts";
import { learned } from "../rules/skill.ts";
import { REGARD_KINDS } from "../rules/regard.ts";
import { putDownInfected } from "./opposition.ts";
import { admissionOf, chiefVisitLine, chiefVisits } from "../rules/admission.ts";

const resourceLabel = (s: Scenario, id: string) => s.resources.find((r) => r.id === id)?.label ?? id;

/** 요구 조건 한 줄 설명 */
export function describeRequirement(s: Scenario, requirement: MissionRequirement, progress: number, fails = 0): string {
  const done = isRequirementMet(requirement, progress) ? "충족" : "미충족";
  if ("activity" in requirement) {
    return `${ACTIVITY_LABELS[requirement.activity]} ${formatDuration(requirement.minutes)} (지금까지 ${formatDuration(progress)}, ${done})`;
  }
  if ("goal" in requirement) return `${requirement.goal} (${done})`;
  if ("check" in requirement && fails >= MISSION_CHECK_TRIES && progress < 1) return `${moveLabel(s, requirement.check)} 판정 ${CHECK_OUTCOME_LABELS[requirement.min_outcome]} 이상 (${MISSION_CHECK_TRIES}번 빗나가 닫힘)`;
  if ("check" in requirement && fails > 0 && progress < 1) return `${moveLabel(s, requirement.check)} 판정 ${CHECK_OUTCOME_LABELS[requirement.min_outcome]} 이상 (미충족, 빗나감 ${fails}/${MISSION_CHECK_TRIES})`;
  if ("bring" in requirement) return `${resourceLabel(s, requirement.bring)} ${requirement.quantity}개를 구해 와 건네기 (보고할 때 소지품에서 센다)`;
  if ("deliver" in requirement) return `짐 ${requirement.quantity}개를 임무 자리에 넘기기 (${done})`;
  const altIds = (requirement as { alts?: string[] }).alts ?? [];
  const alts = altIds.length ? `(또는 ${altIds.map((m) => moveLabel(s, m)).join("·")})` : "";
  return `${moveLabel(s, requirement.check)}${alts} 판정 ${CHECK_OUTCOME_LABELS[requirement.min_outcome]} 이상 (${done})`;
}

/** 받기 전의 요구 조건 (진행 없이). 플레이 테스트 11: 버티기 판정이 필요한 줄 모르고 받았다 */
function requirementLabel(s: Scenario, requirement: MissionRequirement): string {
  if ("activity" in requirement) return `${ACTIVITY_LABELS[requirement.activity]} ${formatDuration(requirement.minutes)}`;
  if ("goal" in requirement) return requirement.goal;
  if ("bring" in requirement) return `${resourceLabel(s, requirement.bring)} ${requirement.quantity}개 구해 오기`;
  if ("deliver" in requirement) return `짐 ${requirement.quantity}개 넘기기`;
  return `${moveLabel(s, requirement.check)} 판정 ${CHECK_OUTCOME_LABELS[requirement.min_outcome]} 이상`;
}

export function describeMission(s: Scenario, mission: MissionInstance): string {
  const reqs = mission.requirements.map((r, i) => `  - ${describeRequirement(s, r, mission.progress[i] ?? 0, mission.fails?.[i] ?? 0)}`).join("\n");
  const place = mission.place ? `\n  장소: ${mission.place.label}${mission.place.zone ? ` (${mission.place.zone})` : ""} (그 자리에서 한 판정·활동만 임무로 센다)` : "";
  const unseen = mission.unseen ? `\n  - 들키지 않기 (${mission.spotted ? "깨짐: 들켰다. 다른 조건을 채워도 일부 완수까지" : "지키는 중"})` : "";
  return `${mission.title} (id: ${mission.id}, 기한 ${formatTime(mission.deadline)})\n  ${mission.briefing}${place}\n${reqs}${unseen}`;
}

/** 임무 템플릿의 where를 이 판의 장소로 (배정할 때 정해 둔다) */
export function missionPlace(state: GameState, content: Content, where: string | readonly string[] | undefined, factionId: string | null): MissionInstance["place"] {
  if (!where) return null;
  const zoneName = (id: string) => content.locations[id]?.name ?? id;
  // 구역 목록 (설계 목록 5-4): 그 가운데 어디서든
  if (typeof where !== "string") return { zone: null, notZone: null, enemyOf: null, zones: [...where], label: where.map(zoneName).join("·") };
  if (where === "outside") {
    const base = factionId ? baseOf(state, content, factionId) : undefined;
    return base ? { zone: null, notZone: base, enemyOf: null, label: `${zoneName(base)} 밖` } : null;
  }
  // 거점과 맞닿은 곳 (12-237: 쪽문 밖 발자국을 쫓는데 쪽문 앞에서 한 일은 세지 않았다). 거점 안도 세니 그렇게 적는다 (PT48 c: "맞닿은 곳"인데 정문 안 판정이 세어져 틀린 줄 알았다)
  if (where === "near") {
    const base = factionId ? baseOf(state, content, factionId) : undefined;
    return base ? { zone: null, notZone: null, enemyOf: null, zones: [base, ...neighbors(content, base)], label: `${zoneName(base)} 안과 맞닿은 곳` } : null;
  }
  if (where === "enemy") return factionId ? { zone: null, notZone: null, enemyOf: factionId, label: "적대하는 무리의 땅" } : null;
  return { zone: where, notZone: null, enemyOf: null, label: zoneName(where) };
}

/** 전쟁이 남긴 일의 자리 (파트 13): 그 일이 있는 구역. 그사이 일이 없어졌으면 어디서든 */
function causePlace(ctx: ToolContext, cause: WarCause, factionId: string | null): MissionInstance["place"] {
  const zone = warCauses(ctx.store.getState(), ctx.content, factionId)[cause];
  return zone ? { zone, notZone: null, enemyOf: null, label: ctx.content.locations[zone]?.name ?? zone } : null;
}

/** 이 판정의 보정(가장 나은 능력 + 쓰는 스킬)이 음수인가 (설계 목록 5-3) */
function weakAt(content: Content, me: Character, move: string): boolean {
  const m = moveOf(content.scenario, move);
  if (!m) return false;
  const ability = Math.max(...m.stats.map((st) => me.stats[st] ?? 0));
  return ability + effectiveSkill(content, me, move) < 0;
}


/** 플레이어의 직속 상관. 살아 있지 않으면 undefined */
function commanderOf(state: GameState, ctx: ToolContext) {
  const id = commanderIdOf(state, ctx.content);
  const commander = id ? state.characters[id] : undefined;
  return commander && !commander.dead && !commander.away && !heldOf(commander) ? commander : undefined;
}

/** 임무에 함께 나가는 사람 입력 (12-389 사용자 결정): assign_mission·improvise_mission이 같이 쓴다 */
const partyFields = {
  party: z.union([z.literal("squad"), z.array(z.string()).max(6)]).nullable().default(null).describe("함께 나가는 사람: \"squad\"면 주인공의 분대를 통째로(분대원이면 분대장과 분대 동료, 분대장이면 자기 분대. 나설 수 없는 사람은 빠지고 알린다), 목록이면 같은 무리 사람 id(장면이나 이 구역. 임무를 주는 상관보다 계급이 낮은 사람이나 상관 자신만. 분대장을 넣으면 squad나 alone을 꼭 정한다), 혼자면 []. 짝·분대 임무에서 null이면 후보를 보이고 정하게 한다 (먼저 pair_up으로 붙은 같은 무리 동행이 있으면 그 사람들)"),
  squad: z.union([z.literal("all"), z.array(z.string())]).nullable().default(null).describe("party의 분대장이 데려가는 분대원: \"all\"이면 지금 나설 수 있는 분대원 모두(빠진 사람은 알린다), 목록이면 1~3명. 아니면 null"),
  alone: z.string().max(80).nullable().default(null).describe("party의 분대장이 분대원 없이 나서는 까닭 한 줄. 아니면 null"),
  leads: z.string().max(80).nullable().default(null).describe("함께 나가는 사람 가운데 가장 높은 계급이 주인공과 같을 때 누가 이끌지: 그 사람이면 까닭 한 줄, 주인공이면 \"player\". 계급으로 정해지면 null"),
};
function partyInputOf(input: { party: "squad" | string[] | null; squad: "all" | string[] | null; alone: string | null; leads: string | null }): MissionPartyInput {
  return { party: Array.isArray(input.party) ? input.party : [], squad: input.squad, alone: input.alone?.trim() || null, leads: input.leads?.trim() || null };
}

const assignMission = defineTool({
  name: "assign_mission",
  description:
    "상관이 플레이어 캐릭터에게 오늘의 임무를 내린다. 상관이 장면에 있어야 하고, <상태>의 '오늘 받을 수 있는 임무' 중에서만 고를 수 있다. " +
    "한 번에 하나의 임무만 맡는다. 기한과 해야 할 일은 시스템이 정한다. " +
    "함께 나갈 사람이 장면에서 정해졌으면 party에 (비우면 틀대로: 짝 임무는 무리 동료 하나, 분대 임무는 분대). 목록에 맥락에 맞는 일이 없으면 improvise_mission.",
  schema: z.strictObject({
    template_id: z.string().describe("오늘 받을 수 있는 임무의 id"),
    ...partyFields,
  }),
  run(input, ctx) {
    const gate = missionGate(ctx);
    if (typeof gate === "string") return { ok: false, error: gate };
    const { state, player, commander } = gate;
    if (state.offers?.day !== dayOf(state.time) || !state.offers.templateIds.includes(input.template_id)) {
      return { ok: false, error: `오늘 받을 수 있는 임무가 아닙니다: ${input.template_id}` };
    }
    if (!offerStillOpen(ctx.content, input.template_id, player.factionId, state.zones, captivesOf(state, player.factionId))) {
      return { ok: false, error: "그 일은 오늘 사이 땅이 바뀌어 더는 맞지 않는다 (빼앗긴 곳이거나 이미 우리 땅이 된 곳)." };
    }
    const template = ctx.content.missions[input.template_id];
    if (!template) return { ok: false, error: `알 수 없는 임무: ${input.template_id}` };
    // 짝·분대 임무에서 함께 갈 사람을 정하지 않았으면 후보를 보이고 GM이 정하게 한다 (PT52 b·c, 사용자 결정)
    if (input.party === null && (template.party === "pair" || template.party === "squad") && !hasLooseMates(state)) {
      const choices = partyChoices(ctx, template.party, commander.id);
      if (choices) return { ok: false, error: `${choices.replace(/\.$/, "")}. 지난 이야기·장면에서 정한 사람을 넣고, 남기로 한 사람·맡은 일이 있는 사람은 뺀다. 혼자 보내면 party: [] (시간은 흐르지 않았다).` };
    }
    const partyIn = partyInputOf(input);
    const plan = partyIn.party.length ? missionPartyPlan(ctx, commander.id, partyIn) : null;
    if (typeof plan === "string") return { ok: false, error: plan };
    if (input.party === "squad" && !squadMembers(state, ctx.content).length && !squadOf(state, ctx.content)) return { ok: false, error: "주인공에게 분대가 없다. 함께 갈 사람을 목록으로 넣거나 혼자면 party: []." };

    const mission: MissionInstance = {
      id: `m_${state.nextMissionNo}`,
      templateId: template.id,
      // 이름 모르는 사람은 호칭으로 (플레이 테스트 11: "우물지기 탁순례")
      title: maskUnknownNames(state, ctx.content, template.title),
      briefing: maskUnknownNames(state, ctx.content, template.briefing),
      assigneeId: player.id,
      giverId: commander.id,
      assignedAt: state.time,
      deadline: missionDeadline(state.time, template.deadline_hours, template.urgent ?? false, travelAllowance(ctx, template.where, player.factionId), errandTrip(ctx, template)),
      // 서로 바꿔 쓸 수 있는 판정을 적어 둔다 (교섭 ↔ 위협·거짓말)
      requirements: structuredClone(template.requirements).map((r) => {
        if (!("check" in r)) return r;
        const group = ctx.content.scenario.mission_move_groups.find((g) => g.includes(r.check));
        return group ? { ...r, alts: group.filter((m) => m !== r.check) } : r;
      }),
      // 전쟁이 남긴 일은 그 일이 있는 구역에서 (파트 13)
      place: template.war_cause ? causePlace(ctx, template.war_cause, player.factionId) : missionPlace(ctx.store.getState(), ctx.content, template.where, player.factionId),
      progress: template.requirements.map(() => 0),
      fails: template.requirements.map(() => 0),
      ...(template.unseen ? { unseen: true } : {}),
      status: "active",
    };
    return launchMission(ctx, state, commander, mission, template, plan, partyIn, input.party === null ? "auto" : input.party === "squad" ? "squad" : "decided");
  },
});

/** 임무를 받을 수 있는지 (assign_mission·improvise_mission): 살아 있고, 갇히지 않았고, 상관이 장면에 있고, 맡은 임무가 없고, 오늘 받은 수가 남았다 */
function missionGate(ctx: ToolContext): string | { state: GameState; player: Character; commander: Character } {
  const state = ctx.store.getState();
  const player = state.characters[state.playerId];
  if (!player || player.dead) return "사망한 캐릭터는 임무를 받을 수 없습니다.";
  if (pausedWhileHeld(state, "assign")) return "갇혀 있어 임무를 받을 수 없다.";
  // 열린 이야기가 있어도 임무를 받고 보고한다 (12-376 사용자 결정, PT48 f: 보고할 상관이 그 이야기 인물인데도 막혔다). 이야기는 그대로 열려 있다
  const commander = commanderOf(state, ctx);
  if (!commander) return "임무를 내릴 상관이 없습니다.";
  if (!meetHere(ctx, commander.id)) {
    const where = whereLabel(state, ctx.content, commander.id);
    return `임무는 상관(${commander.name})이 직접 내린다. ${where ? `지금 ${where}. ` : ""}같은 구역에 있으면 npc_presence로 들이고, 다른 구역이면 그곳으로 간다.`;
  }
  const current = activeMissionOf(state.missions, player.id);
  if (current) return `이미 수행 중인 임무가 있습니다: ${current.title}`;
  // 하루에 받을 수 있는 임무 수 (플레이 테스트 11, C3: 하루 셋)
  const today = Object.values(state.missions).filter((m) => m.assigneeId === player.id && dayOf(m.assignedAt) === dayOf(state.time)).length;
  if (today >= MISSIONS_PER_DAY) return `오늘은 이미 임무를 ${today}개 받았다 (하루 ${MISSIONS_PER_DAY}개까지). 내일 받는다.`;
  return { state, player, commander };
}

/** 즉흥 임무에 쓸 수 있는 판정: 콘텐츠의 임무 틀에 나오는 판정 */
function missionChecks(content: Content): string[] {
  return [...new Set(Object.values(content.missions).flatMap((m) => m.requirements.flatMap((r) => ("check" in r ? [r.check] : []))))].sort();
}

/** 즉흥 임무의 창고 몫: 그 자원을 찾아오는 틀 임무들의 몫 가운데값 (숫자는 코드가 정한다, 원칙 2) */
function improvSupplies(content: Content, resource: string): Record<string, number> | undefined {
  const xs = Object.values(content.missions)
    .filter((m) => m.requirements.some((r) => "bring" in r && r.bring === resource))
    .map((m) => (m.supplies as Partial<Record<string, number>> | undefined)?.[resource])
    .filter((n): n is number => typeof n === "number")
    .sort((a, b) => a - b);
  return xs.length ? { [resource]: xs[Math.floor(xs.length / 2)]! } : undefined;
}

/** 즉흥 임무의 기한 (급함만 GM이 고르고 시각은 코드가 정한다): 급함 낮 8시간, 보통 다음 날 저녁(멀면 이틀), 넉넉함 이틀 */
const IMPROV_DEADLINE = { urgent: { hours: 8, urgent: true }, normal: { hours: 12, urgent: false }, relaxed: { hours: 48, urgent: false } } as const;

const improviseMission = defineTool({
  name: "improvise_mission",
  description:
    "즉흥 임무 (12-389): 오늘 받을 수 있는 임무 목록에 맥락에 맞는 일이 없거나, 장면에서 이미 이야기된 일(예: 분대 수색에 따라가 약 찾기)을 상관이 임무로 내릴 때. " +
    "상관이 장면에 있어야 하고 하루 한 번까지. GM은 제목·브리핑·할 곳·할 일(판정 1~3, 찾아올 자원)·기한의 급함·함께 나가는 사람을 정하고, 기한 시각·찾아올 양(1)·창고 몫·공적은 시스템이 정한다. " +
    "함께 나가는 사람은 party에 (상관보다 계급이 낮은 사람이나 상관 자신. 분대장을 넣으면 squad: \"all\"·목록이나 alone). party를 비우면 혼자 간다. 판정이 없는 일은 임무가 아니라 행동이나 동행이다",
  schema: z.strictObject({
    title: z.string().min(2).max(30).describe("임무 이름: 이번 장면의 일을 짧게 (예: 강변 공장 연료 털이, 정수장 펌프 살피기)"),
    briefing: z.string().min(5).max(160).describe("상관이 내리는 한두 문장"),
    where: z.string().nullable().describe("할 곳: outside(거점 밖 어디든) / near(거점과 맞닿은 곳) / enemy(적대하는 무리의 땅) / 구역 id. 거점 안 일이면 null"),
    checks: z.array(z.string()).min(1).max(3).describe("해내야 할 판정 1~3개: 판정 id 문자열 배열 (예: [\"sense_danger\", \"scavenge\"]. 한글 이름이나 객체가 아니다). 그 자리에서 대가 있는 성공 이상. 쓸 수 있는 판정 id는 틀리면 오류 문구에 나온다"),
    bring: z.string().nullable().default(null).describe("찾아올 자원 id (식량·물·약 등, 1개). 아니면 null"),
    learns: z.string().max(120).nullable().default(null).describe("해내면 주인공이 알게 되는 것 한 줄 (알아 오기 일). 아니면 null"),
    urgency: z.enum(["urgent", "normal", "relaxed"]).describe("urgent 오늘 낮 안에 / normal 다음 날 저녁까지 / relaxed 이틀"),
    armed: z.boolean().default(false).describe("무장이 필요한 작전이면 true (무기고가 빌려주고 끝나면 반납)"),
    ...partyFields,
  }),
  run(input, ctx) {
    const gate = missionGate(ctx);
    if (typeof gate === "string") return { ok: false, error: gate };
    const { state, player, commander } = gate;
    const { content } = ctx;
    if (!player.factionId) return { ok: false, error: "무리에 속하지 않으면 임무를 받지 않는다." };
    if (Object.values(state.missions).some((m) => m.assigneeId === player.id && m.templateId === IMPROVISED_MISSION && dayOf(m.assignedAt) === dayOf(state.time))) {
      return { ok: false, error: "즉흥 임무는 하루 한 번이다. 오늘 받을 수 있는 임무 목록에서 고르거나 내일 내린다." };
    }
    const where = input.where?.trim() || null;
    if (where && !["outside", "near", "enemy"].includes(where) && !content.locations[where]) return { ok: false, error: `알 수 없는 곳: ${where} (outside / near / enemy / 구역 id / null)` };
    const allowed = missionChecks(content);
    // 한글 이름으로 적었으면 id로 (PT53 c: "수색"·"경계")
    const checks = input.checks.map((c) => (allowed.includes(c) ? c : (content.scenario.moves.find((m) => m.label === c.trim())?.id ?? c)));
    const badCheck = checks.find((c) => !allowed.includes(c));
    if (badCheck) return { ok: false, error: `임무에 쓸 수 없는 판정: ${badCheck}. 쓸 수 있는 판정 id: ${allowed.map((id) => `${id}(${content.scenario.moves.find((m) => m.id === id)?.label ?? id})`).join(", ")}` };
    if (new Set(checks).size !== checks.length) return { ok: false, error: "같은 판정을 두 번 넣지 않는다." };
    const resources = content.scenario.resources.map((r) => r.id);
    if (input.bring && !resources.includes(input.bring)) return { ok: false, error: `찾아올 수 있는 자원: ${resources.join(", ")}` };
    if (where && missionPlace(state, content, where, player.factionId) === null) return { ok: false, error: `${where}: 지금 임무로 갈 수 있는 곳이 아니다.` };
    const partyIn = partyInputOf(input);
    const plan = partyIn.party.length ? missionPartyPlan(ctx, commander.id, partyIn) : null;
    if (typeof plan === "string") return { ok: false, error: plan };
    if (input.party === "squad" && !squadMembers(state, ctx.content).length && !squadOf(state, ctx.content)) return { ok: false, error: "주인공에게 분대가 없다. 함께 갈 사람을 목록으로 넣거나 혼자면 party: []." };
    const requirements: MissionInstance["requirements"] = [
      ...checks.map((c) => {
        const group = content.scenario.mission_move_groups.find((g) => g.includes(c));
        return { check: c, min_outcome: "partial" as const, ...(group ? { alts: group.filter((m) => m !== c) } : {}) };
      }),
      ...(input.bring ? [{ bring: input.bring, quantity: 1 }] : []),
    ];
    const due = IMPROV_DEADLINE[input.urgency];
    const supplies = input.bring ? improvSupplies(content, input.bring) : undefined;
    const improv = { ...(where ? { where } : {}), ...(supplies ? { supplies } : {}), ...(input.armed ? { armed: true } : {}), ...(input.learns?.trim() ? { learns: input.learns.trim() } : {}) };
    const mission: MissionInstance = {
      id: `m_${state.nextMissionNo}`,
      templateId: IMPROVISED_MISSION,
      title: maskUnknownNames(state, content, input.title.trim()),
      briefing: maskUnknownNames(state, content, input.briefing.trim()),
      assigneeId: player.id,
      giverId: commander.id,
      assignedAt: state.time,
      deadline: missionDeadline(state.time, due.hours, due.urgent, travelAllowance(ctx, where, player.factionId), errandTrip(ctx, { where, requirements: requirements as MissionRequirement[] })),
      requirements,
      place: missionPlace(state, content, where ?? undefined, player.factionId),
      progress: requirements.map(() => 0),
      fails: requirements.map(() => 0),
      improv,
      status: "active",
    };
    return launchMission(ctx, state, commander, mission, { id: IMPROVISED_MISSION, ...(where ? { where } : {}) }, plan, partyIn, input.party === "squad" ? "squad" : "decided");
  },
});

/** 임무 틀 가운데 받은 뒤에 쓰는 것 (콘텐츠 템플릿이나 즉흥 임무) */
type LaunchSource = { id: string; carries?: Record<string, number>; collects?: Record<string, number>; party?: "solo" | "pair" | "squad"; where?: string | readonly string[] };

/** 임무를 세계에 올리고 짐·인원·무장·채비·길을 붙여 결과 글을 만든다 (assign_mission·improvise_mission) */
function launchMission(ctx: ToolContext, state: GameState, commander: Character, mission: MissionInstance, template: LaunchSource, plan: Exclude<ReturnType<typeof missionPartyPlan>, string> | null, partyIn: MissionPartyInput, mode: "auto" | "decided" | "squad"): ToolOutcome {
    ctx.store.append({ type: "mission_assigned", mission });
    // 배달 일감의 짐 (F5): 상관이 건넨다
    const cargo = Object.entries(template.carries ?? {});
    for (const [id, q] of cargo) ctx.store.append({ type: "item_granted", to: mission.assigneeId, itemId: id, quantity: q });
    if (cargo.length) ctx.store.append({ type: "cargo_set", missionId: mission.id, items: Object.fromEntries(cargo) });
    const collects = Object.entries(template.collects ?? {});
    const cargoLine =
      (cargo.length ? `\n짐을 받았다: ${cargo.map(([id, q]) => `${ctx.content.items[id]?.name ?? id} ×${q}`).join(", ")} (맡은 짐이다. 임무 자리에서 일을 하면 넘긴다)` : "") +
      (collects.length ? `\n받아 올 값: ${collects.map(([id, q]) => `${ctx.content.items[id]?.name ?? id} ×${q}`).join(", ")} (${cargo.length ? "짐을 넘기면" : "임무 판정에 성공하면"} 상대가 건넨다. 보고 때 상관에게 넘겨야 완수, 지니지 않았으면 일부 완수)` : "");
    // 함께 나가는 사람 (12-389 사용자 결정): GM이 party로 정했으면 그 사람들, 먼저 pair_up으로 붙은 같은 무리 동행이 있으면 그 사람들이 이 임무에 묶인다.
    // 아니면 틀대로 (12-384): 분대 임무면 분대가, 짝 임무면 같은 무리 동료 하나(같은 분대 먼저)가 붙는다. 분대가 없는 자리면 짝으로
    // "squad"면 분대를 통째로 (12-384의 분대 붙이기), 정했거나 먼저 붙은 동행이 있으면 그 사람들, 아니면(후보가 없을 때) 틀대로
    const settled = mode === "decided" || (mode === "auto" && hasLooseMates(ctx.store.getState()));
    const chosen = settled ? joinMissionParty(ctx, mission.id, plan ?? { ids: [], leader: null, missing: [] }, partyIn.alone, partyIn.leads) || (template.party === "pair" || template.party === "squad" ? "\n혼자 나선다 (함께 갈 사람을 붙이지 않았다). 짝을 지어내지 않는다." : "") : null;
    const squad = mode === "squad" || (!settled && template.party === "squad") ? assignSquad(ctx, mission.id) : null;
    const wantsPair = !settled && mode !== "squad" && (template.party === "pair" || (template.party === "squad" && !squad));
    const buddy = wantsPair ? assignBuddy(ctx, mission.id, commander.id) : null;
    const after = ctx.store.getState();
    const lead = squad?.joined.length ? leaderOf(after, ctx.content) : null;
    const squadLine = squad
      ? squad.joined.length
        ? `\n분대: ${squad.joined.map((id) => playerCalls(after, ctx.content, id)).join(", ")}이 이 임무 동안 함께 다닌다 (동행). ${lead && lead.id !== after.playerId ? `${josa(playerCalls(after, ctx.content, lead.id), "이/가")} 이끈다: 갈 곳과 길은 그 사람이 정한다 (상태의 '이끄는 사람').` : "주인공이 이끈다: 갈 곳은 플레이어가 정한다."} 임무가 끝나면 자기 자리로 돌아간다.${squad.missing.length ? ` 빠진 사람: ${squad.missing.map((m) => `${playerCalls(after, ctx.content, m.id)}(${m.why})`).join(", ")}.` : ""}`
        : `\n분대: 지금 함께 나설 분대원이 없다 (${squad.missing.map((m) => `${playerCalls(after, ctx.content, m.id)}: ${m.why}`).join(", ")}). 혼자 나선다 (불이익 없음). 분대를 지어내지 않는다.`
      : "";
    // 작전이면 무기고가 무기·탄약을 빌려준다 (기획서 4.8)
    const armoryLine = issueArmory(ctx, mission);
    // 바깥 일이면 나갈 채비 (12-365): 지니지 않은 것만
    const outfitLine = outsideMission(state, ctx.content, template.where) ? issueOutfit(ctx) : null;
    const buddyLine = (armoryLine ? `\n${armoryLine}` : "") + (outfitLine ? `\n${outfitLine}` : "") + (chosen ?? "") + squadLine + (buddy ? `\n짝: ${josa(`${playerCalls(ctx.store.getState(), ctx.content, buddy)}(${buddy})`, "이/가")} 이 임무 동안 함께 다닌다 (2인 1조). 임무가 끝나면 자기 자리로 돌아간다.` : wantsPair ? "\n짝: 이 임무는 둘이 짝지어 나서는 것이 규칙인데, 지금은 곁에 붙일 여유 인원이 없어 혼자 나선다 (불이익 없음). 상관이 그렇게 한마디 하는 정도로만 서술하고 짝을 지어내지 않는다." : "");
    // 가는 길 (플레이 테스트 11: "남쪽 텃밭"이 어디로 이어지는지 몰라 반나절을 헤맸다)
    const route = mission.place?.zone && state.playerZone ? routeBetween(ctx.content, state.playerZone, mission.place.zone) : null;
    const routeLine = route && route.length > 1 ? `\n가는 길: ${route.map((z) => `${ctx.content.locations[z]?.name ?? z}(${z})`).join(" → ")}` : mission.place?.zone && route === null ? "\n가는 길: 지금 아는 길로는 닿지 않는다" : "";
    // 결과 조건(goal)을 채우는 임무 이야기가 열리는 자리 (12-307, PT30 하얀매: 실내에서만 열리는데 단서가 없어 바깥 마당을 1시간 뒤졌다)
    const goalStories = Object.values(ctx.content.storylets).filter((st) => st.when.mission?.includes(template.id));
    const kindLabel = (k: string) => ctx.content.scenario.place_kinds.find((x) => x.id === k)?.label ?? k;
    const spot = (st: (typeof goalStories)[number]) => [st.when.indoor === true ? "건물 안" : st.when.indoor === false ? "바깥" : "", ...(st.when.place_kinds ?? []).map(kindLabel)].filter(Boolean).join("·");
    const spots = [...new Set(goalStories.map(spot))];
    const goalLine = mission.requirements.some((r) => "goal" in r) && goalStories.length && spots.every(Boolean) ? `\n목표를 찾을 자리: 그곳의 ${spots.join(" 또는 ")} (그런 자리에 들어서면 일이 생긴다)` : "";
    return {
      ok: true,
      resultText:
        enteredLine(ctx).map((l) => `${l}\n`).join("") +
        `임무 배정: ${describeMission(ctx.content.scenario, mission)}${routeLine}${goalLine}${buddyLine}${cargoLine}\n` +
        `상관(${playerCalls(state, ctx.content, commander.id)})이 임무를 지시하는 장면을 서술하라. 해야 할 일과 기한(대략적인 표현으로)을 상관의 말투로 전한다. 보고도 이 사람에게 한다.`,
      display: { type: "mission", event: "assigned", title: mission.title, detail: `기한 ${formatTime(mission.deadline)}` },
    };
}

/** 채우지 못한 결과 조건 (일부 완수·실패의 까닭을 보인다) */
function unmetLines(s: Scenario, mission: MissionInstance): string[] {
  const unmet = mission.requirements.filter((r, i) => !isRequirementMet(r, mission.progress[i] ?? 0));
  return unmet.length ? [`채우지 못한 것: ${unmet.map((r) => requirementLabel(s, r)).join(" · ")}`] : [];
}

const reportMission = defineTool({
  name: "report_mission",
  description:
    "플레이어 캐릭터가 수행 중인 임무를 상관에게 보고한다. 상관이 장면에 있어야 한다. " +
    "결과(완수·일부 완수·실패)와 공적은 지금까지 실제로 한 일(시간 소비·판정)로 시스템이 판정한다. 플레이어의 말로 결과가 바뀌지 않는다. " +
    "다시 해 볼 수 있는 판정 조건이 남았으면 한 번 되묻는다: 그래도 보고하면 final: true.",
  schema: z.strictObject({
    final: z.boolean().default(false).describe("다시 해 볼 수 있는 조건이 남았는데도 지금 보고하면 true (플레이어가 그만두기로 했을 때)"),
    // 찾아온 물건 가운데 무엇을 건넬지 (12-261, PT16 분대장: 찾은 진통제 대신 포상으로 받은 붕대를 건넸다)
    items: z.array(z.string()).default([]).describe("찾아오기 임무에서 먼저 건넬 소지품 id (임무에서 찾은 것). 비우면 시스템이 고른다"),
  }),
  run(input, ctx) {
    const state = ctx.store.getState();
    const mission = activeMissionOf(state.missions, state.playerId);
    if (!mission) return { ok: false, error: "수행 중인 임무가 없습니다." };
    // 열린 이야기가 있어도 임무를 받고 보고한다 (12-376 사용자 결정, PT48 f: 보고할 상관이 그 이야기 인물인데도 막혔다). 이야기는 그대로 열려 있다
    // 다시 해 볼 수 있는 판정이 남았으면 한 번 되묻는다 (12-240, A4: 빗나감 1/3에서 바로 보고해 일부 완수가 쌓이고 진급이 막혔다)
    if (!input.final && state.time < mission.deadline) {
      const retry = mission.requirements
        .map((r, i) => ({ r, i }))
        .filter(({ r, i }) => "check" in r && !isRequirementMet(r, mission.progress[i] ?? 0) && (mission.fails?.[i] ?? 0) < MISSION_CHECK_TRIES)
        .map(({ r, i }) => `${requirementLabel(ctx.content.scenario, r)} (빗나감 ${mission.fails?.[i] ?? 0}/${MISSION_CHECK_TRIES})`);
      if (retry.length) {
        const left = Math.round((mission.deadline - state.time) / 60);
        return { ok: false, error: `아직 다시 해 볼 수 있다: ${retry.join(" · ")}, 기한까지 약 ${left}시간. 플레이어가 그만두고 보고하기로 했으면 final: true로 다시 (시간은 흐르지 않았다).` };
      }
    }
    const giver = state.characters[mission.giverId];
    if (!giver || !meetHere(ctx, giver.id)) {
      const where = giver ? whereLabel(state, ctx.content, giver.id) : null;
      return { ok: false, error: `보고는 임무를 준 ${giver?.name ?? "상관"}에게 직접 한다. ${where ? `지금 ${where}. ` : ""}같은 구역에 있으면 npc_presence로 들이고, 다른 구역이면 그곳으로 간다.` };
    }

    // 찾아오기 (플레이 테스트 11): 지닌 물건 가운데 그 자원에 속하는 것을 상관에게 건넨다. 모자라면 건네지 않고 미충족
    const handed: string[] = [];
    mission.requirements.forEach((r, i) => {
      if (!("bring" in r) || isRequirementMet(r, mission.progress[i] ?? 0)) return;
      const inv = ctx.store.getState().characters[state.playerId]!.inventory;
      // 상관 무리 몫(채비로 받은 것, 그 거점에서 뒤져 챙긴 것)은 구해 온 것이 아니다 (12-375, PT47·48)
      const events = ctx.store.events();
      const matching = Object.entries(inv)
        .map(([id, q]) => [id, q - fromFactionHeld(events, state.playerId, id, giver.factionId)] as [string, number])
        .filter(([id, q]) => q > 0 && itemResource(ctx.content, id) === r.bring)
        // 고른 것이 먼저, 그다음 값나가는 것 (찾아온 약이 시작 짐의 붕대보다 먼저. PT27 졸병, backlog 분대장 "포상 붕대를 건넴")
        .sort(([a], [b]) => Number(input.items.includes(b)) - Number(input.items.includes(a)) || (ctx.content.items[b]?.value ?? 0) - (ctx.content.items[a]?.value ?? 0));
      if (matching.reduce((n, [, q]) => n + q, 0) < r.quantity) return;
      let left = r.quantity;
      for (const [id, q] of matching) {
        if (left <= 0) break;
        const take = Math.min(q, left);
        // 상관 개인 소지품이 아니라 무리 창고 몫이다 (플레이 테스트 13: 조장 주머니에 붕대가 쌓였다). 창고의 셈은 아래 supplies가 한다
        ctx.store.append({ type: "item_consumed", holder: state.playerId, itemId: id, quantity: take });
        handed.push(`${ctx.content.items[id]?.name ?? id} ×${take}`);
        left -= take;
      }
      ctx.store.append({ type: "mission_requirement_met", missionId: mission.id, index: i });
    });
    // 맡은 짐·받아 온 값은 상관에게 넘긴다 (공통 규칙 10). 받아 올 값이 모자라면 일부 완수까지 (12-237)
    const returned: string[] = [];
    const toCollect = ctx.content.missions[mission.templateId]?.collects ?? {};
    let short = false;
    for (const [id, q] of Object.entries(cargoOf(ctx.store.getState(), mission.id))) {
      const give = Math.min(q, ctx.store.getState().characters[state.playerId]!.inventory[id] ?? 0);
      if (give > 0) {
        ctx.store.append({ type: "item_consumed", holder: state.playerId, itemId: id, quantity: give });
        returned.push(`${ctx.content.items[id]?.name ?? id} ×${give}`);
      }
      if (toCollect[id] && give < q) short = true;
    }
    ctx.store.append({ type: "cargo_set", missionId: mission.id, items: {} });
    const reported = ctx.store.getState().missions[mission.id]!;
    const outside = outsideMission(state, ctx.content, missionSource(ctx.content, mission)?.where);
    const evaluated = evaluateMission(reported, state.time, short, outside);
    // 늦은 보고 (12-369, 사용자 결정: 기한이 아니라 보고가 임무를 끝낸다). 탓할 수 없는 까닭(공통 규칙 2)이 있으면 늦은 만큼 깎지 않고,
    // 까닭 없이(아무 시도 없이) 빈손이면 예전의 기한 초과처럼 무리의 규율로 셈한다. 바깥 일도 같다: 해 보다 못 한 것만 꾸짖지 않는다 (12-363)
    // 까닭은 건네기 전의 임무로 본다 (보고 자리에서 건넨 것은 '찾아본 기록'이 아니다)
    const excuse = evaluated.late ? missionExcuse(state, ctx.content, mission) : null;
    const neglect = evaluated.late && !excuse && evaluated.outcome === "failed" ? disciplineOf(ctx.content, state.characters[mission.assigneeId]?.factionId) : null;
    const result = excuse ? { ...evaluated, merit: evaluateMission(reported, state.time, short, true).merit } : neglect ? { ...evaluated, merit: neglect.expireMerit } : evaluated;
    ctx.store.append({ type: "mission_reported", missionId: mission.id, ...result, ...(neglect?.countsDisobedience ? { disobedience: true } : {}) });
    if (neglect && neglect.deedSeverity > 0) {
      recordDeed(
        ctx,
        { summary: `임무 기한 초과: ${mission.title}`, tags: ["disobedience"], severity: neglect.deedSeverity, privacy: "public", noisy: false },
        { npcId: mission.giverId, source: "seen" },
      );
    }
    // 완수는 상관이 보고로 확인한 성실함으로 남는다 (관계 변화는 상관의 가치관으로 계산).
    // 판정이 걸린 임무(위험한 일)를 다 해냈을 때만 상관의 믿음과 존중이 오른다. 시간만 채우는 보초·일부 완수는 오르지 않는다 (플레이 테스트 13: 신뢰가 13일 내내 0이라 진급이 막혔다)
    const risky = reported.requirements.some((r) => "check" in r);
    // 막힌 관계 오름의 GM 줄 (공통 규칙 19, PT27)
    const regardNotes: string[] = [];
    if (result.outcome === "success" && risky) {
      // 상관은 그 자리에 없었다. 보고로 듣는다 (플레이 테스트 11: 다른 구역에서 한 일이 "직접 봄"으로 남았다)
      const { deed, notes } = recordDeed(
        ctx,
        { summary: `임무 완수: ${mission.title}`, tags: ["diligence"], severity: 1, privacy: "public", noisy: false },
        // 하루 한 사람 축마다 +1까지라 빠르게 쌓이지는 않는다 (플레이 테스트 11, C6에서 존중만으로 줄였던 것을 13에서 되돌림).
        // 같은 까닭 3일 간격은 받지 않는다: 다른 날 해낸 임무는 되풀이가 아니라 복무다 (12-298, PT27)
        { npcId: giver.id, source: "report", only: ["trust", "respect"], regardKind: REGARD_KINDS.missionDone },
      );
      // 함께 다닌 동행(짝·분대원)은 그 일을 직접 봤다 (PT20 분대장: 함께 일하고 보고 자리에도 있던 분대원이 "(소문)"으로 알았다)
      regardNotes.push(...notes);
      for (const id of activeCompanions(ctx.store.getState())) {
        if (id === giver.id) continue;
        const note = learn(ctx, deed, id, "seen", ["trust", "respect"], REGARD_KINDS.missionDone);
        if (note) regardNotes.push(note);
      }
    }
    // 빚 갚는 일감: 임무를 준 무리에 진 빚이 준다 (기획서 9.10)
    const repay = ctx.content.missions[mission.templateId]?.repays_debt;
    const lender = giver.factionId;
    const owed = ctx.store.getState().characters[mission.assigneeId]?.debts[lender] ?? 0;
    let repaid = 0;
    if (repay && owed > 0 && result.outcome !== "failed") {
      repaid = Math.min(owed, result.outcome === "success" ? repay : Math.max(1, Math.trunc(repay / 2)));
      ctx.store.append({ type: "debt_changed", characterId: mission.assigneeId, factionId: lender, delta: -repaid });
    }
    // 전선 임무는 우리 무리의 계획(세력 클락)을 앞당긴다. 일부 완수는 절반
    const template = ctx.content.missions[mission.templateId];
    const advances = template?.advances;
    // 전쟁에 닿은 일을 결과에 한 줄로 (파트 11): 숫자 없이 말로. 우리 무리 계획만 이름으로 안다
    const warLines: string[] = [];
    if (advances && ctx.store.getState().clocks[advances.clock] && result.outcome !== "failed") {
      const delta = result.outcome === "success" ? advances.delta : Math.trunc(advances.delta / 2);
      if (delta !== 0) {
        ctx.store.append({ type: "clock_adjusted", clockId: advances.clock, delta });
        const clock = ctx.store.getState().clocks[advances.clock]!;
        const ours = clock.factionId === lender;
        if (ours && delta > 0) {
          // 기여 기록 (파트 11): 그 계획의 공세가 터지면 소식에 실린다. 정찰이었으면 기습이 된다
          ctx.store.append({ type: "clock_credited", clockId: advances.clock, by: mission.assigneeId, mission: mission.title, scout: !!template?.scouts });
        }
        warLines.push(ours ? `${josa(clock.label, "이/가")} ${delta > 0 ? "앞당겨졌다" : "늦춰졌다"}.` : `${ctx.content.factions[clock.factionId]?.name ?? "적"} 쪽의 준비를 ${delta < 0 ? "늦췄을" : "도왔을"} 것이다.`);
      }
    }
    // 파괴공작 (파트 11): 그 무리 창고를 깎는다. 일부 완수는 절반
    const sab = template?.sabotages;
    if (sab && result.outcome !== "failed" && ctx.store.getState().factions[sab.faction]) {
      let hit = false;
      for (const [resource, amount] of Object.entries(sab.take)) {
        const want = result.outcome === "success" ? amount! : Math.trunc(amount! / 2);
        const have = ctx.store.getState().factions[sab.faction]!.resources[resource] ?? 0;
        const delta = Math.min(want, have);
        if (delta <= 0) continue;
        ctx.store.append({ type: "faction_resource_changed", factionId: sab.faction, resource, delta: -delta });
        hit = true;
      }
      if (hit) warLines.push(`${ctx.content.factions[sab.faction]?.name ?? "적"} 쪽 창고에 구멍을 냈다.`);
    }
    // 정찰 임무 (파트 11): 해내면 그 구역과 맞닿은 구역에 있는 적 부대를 본 것으로 안다
    if (template?.scouts && result.outcome === "success") warLines.push(...scoutedParties(ctx, mission));
    // 전쟁이 남긴 일 (파트 13): 보수는 부서진 시설을 다시 세우고, 의무실 돌봄은 부상자를 낫게 한다
    warLines.push(...settleWarCause(ctx, mission, template?.war_cause, result.outcome));
    // 담을 메우는 일감은 그 무리 거점을 보강한다 (12-48)
    const fortifies = ctx.content.missions[mission.templateId]?.fortifies;
    const base = baseOfNow(ctx.store.getState(), ctx.content, lender);
    const fortSteps = fortifies ? (result.outcome === "success" ? fortifies : result.outcome === "partial" ? Math.trunc(fortifies / 2) : 0) : 0;
    if (fortSteps > 0 && base && ownedBy(ctx.store.getState(), base, lender)) ctx.store.append({ type: "zone_fortified", zone: base, delta: fortSteps });
    // 소탕 일감은 그 무리 땅에서 감염체가 가장 많이 몰려든 곳을 쓸어 낸다 (12-120). 일부 완수는 절반
    const clears = ctx.content.missions[mission.templateId]?.clears;
    const clearSteps = clears ? (result.outcome === "success" ? clears : result.outcome === "partial" ? Math.trunc(clears / 2) : 0) : 0;
    let cleared: string | null = null;
    const worst = clearSteps > 0 ? worstOverrun(ctx.content, ctx.store.getState(), lender) : null;
    if (worst) {
      const now = infestationOf(ctx.content, ctx.store.getState(), worst.zone);
      ctx.store.append({ type: "infestation_changed", zone: worst.zone, level: Math.max(0, now - clearSteps), cause: "소탕" });
      cleared = ctx.content.locations[worst.zone]?.name ?? worst.zone;
    }
    // 쓸어 냈으면 그 구역과 우리 거점에 남은 감염체도 처리한 것이다 (PT28 분대장: "쓸어 냈다" 뒤에도 의무실에 감염체가 남았다)
    const putDown = clearSteps > 0 ? putDownInfected(ctx, [worst?.zone, base].filter((z): z is string => !!z), `소탕: ${mission.title}`) : [];
    // 수색·채집 일감은 구해 온 몫이 그 무리 창고로 들어간다. 일부 완수는 절반
    const supplied: string[] = [];
    const supplies = missionSource(ctx.content, mission)?.supplies;
    // 같이 나선 사람(임무 짝)이 있거나 구해 온 것을 건넸을 때만 (플레이 테스트 12: 혼자 빈손으로 왔는데 창고가 늘었다)
    // 건네기 조건이 있는 일감도 실제로 건넨 것이 있어야 한다 (플레이 테스트 13: 빈손 일부 완수에 창고가 늘었다)
    // 손으로 하는 일(work, 그물 걷기·물 긷기)은 주인공이 한 일 자체가 산출이다 (설계 목록 5-1, PT16~18 섬: 혼자 그물을 걷었는데 "분대를 보내지 않은 일")
    const handiwork = reported.requirements.some((r) => "activity" in r && r.activity === "work");
    // 분대를 데리고 직접 이끈 일도 같이 나선 사람이 있는 일이다 (PT21 분대장: 이끈 수색에 "분대를 보내지 않은 일")
    const led = activeCompanions(ctx.store.getState()).some((id) => ctx.store.getState().bonds[id]?.kind === "squad");
    const party = Object.values(ctx.store.getState().bonds ?? {}).some((b) => (b.kind === "buddy" || b.kind === "squad") && b.missionId === mission.id) || handed.length > 0 || handiwork || led;
    if (supplies && party && result.outcome !== "failed" && ctx.store.getState().factions[lender]) {
      for (const [resource, amount] of Object.entries(supplies)) {
        const delta = result.outcome === "success" ? amount! : Math.trunc(amount! / 2);
        if (delta <= 0) continue;
        ctx.store.append({ type: "faction_resource_changed", factionId: lender, resource, delta });
        supplied.push(ctx.content.scenario.resources.find((r) => r.id === resource)?.label ?? resource);
      }
    }
    // 직분의 일감을 해내면 직분의 평판이 오른다 (기획서 12.6)
    const occ = occupationOf(ctx.content, ctx.store.getState().characters[mission.assigneeId]);
    const occNote = occ?.missions.includes(mission.templateId) && result.outcome === "success" ? changeStanding(ctx, mission.assigneeId, 1, `일감: ${mission.title}`) : null;
    // 완수하면 알게 되는 것 (12-237)
    const learns = result.outcome === "success" ? missionSource(ctx.content, mission)?.learns : undefined;
    // 현장에서 이미 알았으면 보고만 한다 (설계 목록 5-5)
    const knewInField = !!learns && (ctx.store.getState().beliefs[mission.assigneeId] ?? []).some((b) => b.fact === learns);
    if (learns && !knewInField) {
      const now = ctx.store.getState();
      ctx.store.append({ type: "belief_added", characterId: mission.assigneeId, belief: { id: `b_${now.nextBeliefNo}`, fact: learns, source: "seen", accuracy: "exact", learnedAt: now.time } });
    }
    const label = MISSION_STATUS_LABELS[result.outcome === "success" ? "completed" : result.outcome];
    const lines = [
      `임무 보고: ${mission.title} — ${label}${!result.late ? "" : excuse ? ` (기한을 넘겼으나 탓하지 않는다: ${excuse.label})` : neglect ? ` (기한을 넘겨 빈손으로 보고${neglect.countsDisobedience ? ": 임무 미수행" : ""})` : " (기한을 넘겨 보고)"}. 공적 ${signed(result.merit)}.${repaid ? ` 빚을 갚았다 (장부에서 ${repaid} 줄었다).` : ""}`,
      ...(handed.length ? [`구해 온 것을 상관에게 건넸다: ${handed.join(", ")}`] : []),
      ...(returned.length ? [`맡은 짐·받아 온 값을 상관에게 넘겼다: ${returned.join(", ")}`] : []),
      ...(learns ? [knewInField ? `현장에서 알게 된 것을 상관에게 보고했다: ${learns}` : `알게 된 것 (임무로 확인했다, 상관에게도 보고했다): ${learns}`] : []),
      ...(short ? ["받아 올 값이 모자라 일부 완수까지다."] : []),
      ...unmetLines(ctx.content.scenario, reported),
      ...(supplies && !party && result.outcome !== "failed" ? ["무리 창고에 따로 든 것은 없다 (분대를 보내지 않은 일)."] : []),
      `상관(${giver.name})이 결과에 맞게 반응하는 장면을 서술하라.${outsideMission(state, ctx.content, missionSource(ctx.content, mission)?.where) ? outsideRegardFor(ctx, giver.factionId) : ""}`,
      // 주인공이 실제로 찾은 물건과는 따로 셈한다 (플레이 테스트 11: 약을 못 찾았는데 "구해 온 의약품"이라고 했다)
      ...(supplied.length
        ? [
            handiwork
              ? `주인공이 한 일의 몫으로 무리 창고의 ${josa(supplied.join("·"), "이/가")} 조금 늘었다.`
              : mission.requirements.some((r) => "bring" in r)
              ? `이 일감의 몫으로 무리 창고의 ${josa(supplied.join("·"), "이/가")} 조금 늘었다 (건넨 것과 같이 나선 사람들의 몫까지 장부에 셈한 것).`
              : `이 일감의 몫으로 무리 창고의 ${josa(supplied.join("·"), "이/가")} 조금 늘었다 (같이 나선 사람들의 몫까지 장부에 셈한 것. 주인공이 찾은 물건은 소지품에 그대로 있고, 내놓을지는 플레이어가 정한다).`,
          ]
        : []),
      ...warLines,
      ...(cleared ? [`${cleared}에 몰려든 감염체를 쓸어 냈다. 한동안 조용할 것이다.`] : []),
      ...(putDown.length ? [`남아 있던 ${putDown.join(", ")}도 처리했다.`] : []),
      ...releaseBuddies(ctx, mission.id),
      ...releaseWalkers(ctx),
      ...[returnArmory(ctx, mission.id, { excused: capturedDuringMission(ctx.store.getState(), mission) })].filter((l): l is string => !!l),
      ...(occNote ? [occNote] : []),
      ...regardNotes,
    ];
    const growthNote = gainMeritXp(ctx, mission.assigneeId, result.merit);
    if (growthNote) lines.push(growthNote);
    // 포상 (12-171): 공적이 무리의 포상 문턱을 새로 넘으면
    if (result.merit > 0) lines.push(...grantRewards(ctx, mission.assigneeId, giver.id));

    const after = ctx.store.getState();
    const player = after.characters[after.playerId]!;
    const extra: ToolDisplayEvent[] = [];
    const commander = commanderOf(after, ctx);
    const commanderTrust = commander ? (after.relations[commander.id]?.[player.id]?.trust ?? 0) : null;
    // 진급은 제안으로 (12-190): 받을지는 플레이어가 정한다 (promotion accept·decline)
    const offered = offerPromotion(ctx, commanderTrust);
    if (offered) lines.push(offered);
    return {
      ok: true,
      resultText: [...enteredLine(ctx), ...lines].join("\n"),
      display: { type: "mission", event: "reported", title: mission.title, detail: label, merit: result.merit },
      extra,
    };
  },
});

const abandonMission = defineTool({
  name: "abandon_mission",
  description:
    "플레이어 캐릭터가 수행 중인 임무를 거부하거나 포기한다. 무리의 규율에 따라 임무 미수행으로 기록되고 공적이 깎인다 (자유로운 무리면 불이익이 적거나 없다). " +
    "플레이어가 분명히 임무를 거부·포기하는 행동을 할 때만 쓴다.",
  schema: z.strictObject({
    reason: z.string().min(1).max(200).describe("포기한 사정 한 문장"),
  }),
  run(input, ctx) {
    const state = ctx.store.getState();
    const mission = activeMissionOf(state.missions, state.playerId);
    if (!mission) return { ok: false, error: "수행 중인 임무가 없습니다." };
    // 적응 기간에 받은 임무는 버려도 탓하지 않는다 (공통 규칙 2, 12-258)
    const grace = graceExcuse(state, mission);
    const d0 = disciplineOf(ctx.content, state.characters[state.playerId]?.factionId);
    const d = grace ? { ...d0, abandonMerit: 0, countsDisobedience: false, deedSeverity: 0 } : d0;
    ctx.store.append({ type: "mission_abandoned", missionId: mission.id, merit: d.abandonMerit, reason: input.reason, disobedience: d.countsDisobedience });
    if (d.deedSeverity > 0) {
      recordDeed(
        ctx,
        { summary: `임무 포기: ${mission.title} (${input.reason})`, tags: ["disobedience"], severity: d.deedSeverity, privacy: "public", noisy: false },
        { npcId: mission.giverId, source: state.scene.present.includes(mission.giverId) ? "seen" : "report" },
      );
    }
    const label = grace ? "포기 (적응 기간)" : d.countsDisobedience ? "임무 미수행" : "포기";
    return {
      ok: true,
      resultText:
        `임무 포기: ${mission.title}. 이 무리(규율: ${d.label})에서 ${josa(d.orderWord, "을/를")} 버린 것이다. ` +
        (d.countsDisobedience ? "임무 미수행으로 기록되고 " : "임무 미수행으로 치지는 않고 ") +
        `공적 ${signed(d.abandonMerit)}. ` +
        (d.deedSeverity > 0 ? "이 일은 상관과 동료의 시선에 영향을 줄 수 있다." : "이 무리에서는 크게 문제 삼지 않는다.") +
        releaseBuddies(ctx, mission.id).map((l) => ` ${l}`).join("") +
        ((r) => (r ? ` ${r}` : ""))(returnArmory(ctx, mission.id, { excused: capturedDuringMission(state, mission) })),
      display: { type: "mission", event: "abandoned", title: mission.title, detail: `포기 (${label})`, merit: d.abandonMerit },
    };
  },
});

/** 임무를 보고하면 임무로 함께 걷던 사람(with로 데리고 다닌 사람)은 더 따라다니지 않는다 (12-369, 유소진 판의 하늘. 공통 규칙 15 undecidedWalkers) */
function releaseWalkers(ctx: ToolContext): string[] {
  const state = ctx.store.getState();
  const walkers = undecidedWalkers(state, []);
  if (!walkers.length) return [];
  ctx.store.append({ type: "walkers_released" });
  const names = walkers.map((id) => playerCalls(state, ctx.content, id)).join(", ");
  return [`임무로 함께 다니던 ${josa(names, "은/는")} 이제 따라다니지 않는다 (지금은 장면에 남아 있다. 자리를 옮기면 따라오지 않고, 데려가려면 pair_up).`];
}

/** 바깥 일에서 돌아온 사람을 맞는 마음 (12-364): 시나리오의 outside_regard + 무리의 결. 바깥 일이 아니거나 글이 없으면 빈 글 */
function outsideRegardFor(ctx: ToolContext, factionId: string | null | undefined): string {
  const world = ctx.content.scenario.outside_regard;
  const own = factionId ? ctx.content.factions[factionId]?.culture?.outside_regard : undefined;
  const text = [world, own].filter(Boolean).join(" ");
  return text ? ` 바깥 일이다. 반응은 이 마음을 따른다 (늦었거나 못 해냈어도 꾸짖지 않는다): ${text}` : "";
}

/**
 * 담 밖으로 나가는 일인가 (12-363): 일하는 곳이 우리 무리 거점이 아니다 (바깥·근처·적 땅, 또는 거점이 아닌 구역).
 * 늦은 보고에도 공적을 깎지 않고, 상관은 나갔다 온 것을 높이 친다
 */
export function outsideMission(state: GameState, content: Content, where: string | readonly string[] | null | undefined): boolean {
  if (!where) return false;
  const zones = typeof where === "string" ? [where] : where;
  return zones.some((z) => z === "outside" || z === "near" || z === "enemy" || !(content.locations[z]?.kind === "base" && ownedBy(state, z, state.characters[state.playerId]?.factionId)));
}

/**
 * 먼 일인지 보는 오가는 길 (12-362): 임무 자리까지(travelAllowance)와, 구해 올 것(bring)이 나는 가장 가까운 구역까지의
 * 왕복 가운데 긴 쪽. 셈은 travelAllowance와 같다 (구역 수 × 이동 한 번의 가장 긴 시간 × 2: 지름길을 아는지는 묻지 않는다).
 * 구해 올 것이 구역에서 나지 않는 물건이면 임무 자리만 본다
 */
function errandTrip(ctx: ToolContext, template: { where?: string | readonly string[] | null; requirements: readonly MissionRequirement[] }): number {
  const state = ctx.store.getState();
  const place = travelAllowance(ctx, template.where, state.characters[state.playerId]?.factionId ?? null);
  const start = state.playerZone;
  const wants = template.requirements.flatMap((r) => ("bring" in r ? [r.bring] : []));
  if (!start || !wants.length) return place;
  const yields = (z: string) => wants.some((w) => ((ctx.content.locations[z]?.yields as Record<string, number> | undefined)?.[w] ?? 0) > 0);
  const seen = new Set([start]);
  let frontier = [start];
  for (let hops = 0; frontier.length; hops++) {
    if (frontier.some(yields)) return Math.max(place, hops * 2 * ACTIVITY_COSTS.travel.max);
    frontier = frontier.flatMap((z) => neighbors(ctx.content, z)).filter((z) => !seen.has(z) && seen.add(z));
  }
  return place;
}

/**
 * 기한에 얹는 오가는 시간 (플레이 테스트 12: 첫 임무가 이동 + 4시간 보초 + 빗나감으로 기한을 넘겨 진급이 막혔다).
 * 지금 구역에서 임무 자리까지 가장 짧은 길의 구역 수 × 이동 한 번의 가장 긴 시간, 오가는 것으로 두 배
 */
function travelAllowance(ctx: ToolContext, where: string | readonly string[] | null | undefined, factionId: string | null): number {
  const state = ctx.store.getState();
  const start = state.playerZone;
  const place = missionPlace(ctx.store.getState(), ctx.content, where ?? undefined, factionId);
  if (!start || !place) return 0;
  const probe = { place } as MissionInstance;
  const seen = new Set([start]);
  let frontier = [start];
  for (let hops = 0; hops <= Object.keys(ctx.content.locations).length; hops++) {
    if (frontier.some((z) => atMissionPlace(probe, z, state.zones, state.factions))) return hops * 2 * ACTIVITY_COSTS.travel.max;
    // 맞닿음은 한쪽에만 적혀 있을 수 있어 neighbors로 (플레이 테스트 13: 진료소에서 강변까지 오가는 시간이 0이었다)
    frontier = frontier.flatMap((z) => neighbors(ctx.content, z)).filter((z) => !seen.has(z) && seen.add(z));
    if (!frontier.length) return 0;
  }
  return 0;
}

/** 최근 사흘 안에 주인공이 받은 일감 (같은 일감이 되풀이되지 않게, 플레이 테스트 13) */
function recentTemplates(state: GameState, content: Content): string[] {
  const since = state.time - restDays(content, "mission") * MINUTES_PER_DAY;
  return Object.values(state.missions).filter((m) => m.assigneeId === state.playerId && m.assignedAt >= since).map((m) => m.templateId);
}

export const MISSION_TOOLS = [assignMission, improviseMission, reportMission, abandonMission] as const;

/** 임무를 준 사람의 무리가 맡은 사람의 무리와 달라졌는가 (주인공이 무리를 옮겼거나, 상관이 옮겼다) */
function leftBehind(state: GameState, mission: MissionInstance): boolean {
  const giver = state.characters[mission.giverId];
  const assignee = state.characters[mission.assigneeId];
  return !!giver && !!assignee && (giver.factionId ?? "") !== (assignee.factionId ?? "");
}

/**
 * 무리를 떠나면 예전 무리의 임무는 거기서 끝난다 (플레이 테스트 14, 방문자 T51~T63: 청솔 심부름이 붉은연합에 든 뒤에도 남아 새 임무를 막았고,
 * 보고는 적이 된 상관에게만 할 수 있었고, 조건을 다 채운 임무라 기한이 지나도 끝나지 않았고, 포기하자 붉은연합 군율의 불복종·공적 -3이 됐다).
 * 지금 무리의 공적·불복종에는 넣지 않는다 (공적 0, 불복종 아님). 준 무리의 규율이 문제 삼으면 준 상관에게 행적으로만 남는다
 * (조건을 다 채운 임무, 턴 시작에 찾은 임무는 행적을 남기지 않는다). 빌린 장비는 거둬들이되 잃은 것을 탓하지 않는다.
 * 무리를 옮기기 직전(join_faction·expel)에 부르면 지금 수행 중인 임무를 모두, 턴 시작에는 무리가 달라진 임무만 끝낸다.
 */
export function leaveMissionsBehind(ctx: ToolContext, onlyLeftBehind = false): { lines: string[]; displays: ToolDisplayEvent[] } {
  const state = ctx.store.getState();
  const lines: string[] = [];
  const displays: ToolDisplayEvent[] = [];
  const list = Object.values(state.missions).filter((m) => m.status === "active" && m.assigneeId === state.playerId && (!onlyLeftBehind || leftBehind(state, m)));
  for (const mission of list) {
    const from = state.characters[mission.giverId]?.factionId || null;
    const name = from ? (ctx.content.factions[from]?.name ?? from) : "예전 무리";
    ctx.store.append({ type: "mission_expired", missionId: mission.id, merit: 0, disobedience: false, excused: `무리를 떠나 끝남 (${name})` });
    const d = disciplineOf(ctx.content, from);
    // 턴 시작에 찾은 것은 누가 옮겼는지 모르니(상관이 옮겼을 수도) 행적을 남기지 않는다
    if (!onlyLeftBehind && d.deedSeverity > 0 && mission.metAt === undefined) {
      recordDeed(
        ctx,
        { summary: `${name}의 임무를 마치지 않고 무리를 떠났다: ${mission.title}`, tags: ["disobedience"], severity: d.deedSeverity, privacy: "semi_private", noisy: false },
        { npcId: mission.giverId, source: "report" },
      );
    }
    const returned = returnArmory(ctx, mission.id, { excused: true });
    // 빌린 장비는 무리를 떠나기 전에 돌려준다 (사용자 결정): GM은 반납하는 장면을 짧게 연출한다
    const tail = [returned ? `${returned} (떠나기 전에 빌린 장비를 무기고에 돌려주는 장면을 짧게 서술한다)` : null, ...releaseBuddies(ctx, mission.id)].filter((l): l is string => !!l);
    lines.push(`${name}에서 받은 임무 "${mission.title}"는 거기서 끝났다 (예전 무리의 기록으로만 남고, 지금 무리의 공적·임무 미수행 기록에는 들지 않는다).${tail.map((l) => ` ${l}`).join("")}`);
    displays.push({ type: "mission", event: "expired", title: mission.title, detail: "무리를 떠나 끝남", merit: 0 });
  }
  return { lines, displays };
}

/**
 * 임무의 턴 시작 처리 (코드가 하는 일, AI 요청 없음).
 * - 기한이 지나도 임무는 끝내지 않는다 (보고해야 끝난다, 12-369)
 * - 날이 바뀌면 상관이 오늘의 임무 후보를 정한다
 */
export function runMissionStartOfTurn(ctx: ToolContext): ToolDisplayEvent[] {
  const displays: ToolDisplayEvent[] = [];
  // 무리가 달라진 채 남은 임무 (예전 세이브, 상관이 무리를 옮김): 벌 없이 끝낸다 (플레이 테스트 14)
  displays.push(...leaveMissionsBehind(ctx, true).displays);
  const state = ctx.store.getState();
  for (const mission of Object.values(state.missions)) {
    // 앞 주인공의 임무 (계승 뒤): 조용히 끝낸다. 지금 주인공에게 불복종·행적·장비 반납을 묻지 않는다 (플레이 테스트 8)
    if (mission.status === "active" && mission.assigneeId !== state.playerId) {
      ctx.store.append({ type: "mission_expired", missionId: mission.id, merit: 0, disobedience: false });
      continue;
    }
    // 기한이 지나도 임무는 끝나지 않는다: 보고하거나 포기해야 끝난다 (12-369, 사용자 결정. 유소진 판: 약 찾기가 기한에 저절로 사라졌다).
    // 늦은 셈(공적·임무 미수행·탓할 수 없는 까닭)은 보고할 때 한다 (lateReport)
  }
  // 오래된 불복종은 하나씩 지워진다 (C8): 마지막 불복종(또는 지운 때)에서 FORGIVE_DAYS가 지나면 하나
  const me0 = ctx.store.getState().characters[state.playerId];
  if (me0 && me0.disobedience > 0 && state.time - (ctx.store.getState().disobedienceAt[me0.id] ?? state.runStartedAt) >= DISOBEDIENCE_FORGIVE_DAYS * MINUTES_PER_DAY) {
    ctx.store.append({ type: "disobedience_forgiven", characterId: me0.id });
  }
  if (commanderOf(state, ctx) && hasAccess(ctx.content, state, "mission_board")) {
    const occ = occupationOf(ctx.content, state.characters[state.playerId]);
    const me = state.characters[state.playerId];
    const overrun = !!me?.factionId && !!worstOverrun(ctx.content, state, me.factionId);
    // 진급하면 같은 무리에서 그 계급으로 시작하는 역할의 일감도 받는다 (플레이 테스트 11, G3: 나루상단 분대장에게 "신병 훈련·총기 손질"만 나왔다)
    const startRank = ctx.content.roles[state.roleId]?.rank;
    const rankRole = me && me.rank !== startRank ? Object.values(ctx.content.roles).find((r) => r.faction === me.factionId && r.rank === me.rank) : undefined;
    const extra = [...(occ?.missions ?? []), ...(rankRole?.missions ?? [])];
    // 막 들어온 유예 동안이나 중상 이상이면 위험 임무를 내지 않는다 (12-239, 플레이 테스트 13: 입단 첫날 적 땅 털기, 중상인 부하에게 보급 털기)
    const harm = harmTrack(ctx.content.scenario);
    const unfitFrom = ctx.content.scenario.mission_unfit_from;
    const at = (lv: string | undefined) => harm.levels.findIndex((l) => l.id === lv);
    const unfit = !!me && !!unfitFrom && at(me.conditions[harm.id]) >= at(unfitFrom) && at(unfitFrom) >= 0;
    const safeOnly = (state.missionGraceUntil ?? 0) > state.time || unfit;
    const offers = pickDailyOffers(ctx.content, state.roleId, state.time, state.offers?.day ?? null, ctx.rng, extra, overrun, { factionId: me?.factionId ?? null, owners: state.zones }, me?.rank, (move) => !me || learned(ctx.content.scenario, me.skills, move) !== null, recentTemplates(state, ctx.content), safeOnly, (move) => !!me && weakAt(ctx.content, me, move), frontBusy(state, ctx.content, me?.factionId), new Set(Object.keys(warCauses(state, ctx.content, me?.factionId))));
    if (offers) ctx.store.append({ type: "missions_offered", ...offers });
  }
  return displays;
}

/**
 * 전선이 바쁜 날 (PT32 사용자 결정, 오늘의 일감에 전쟁 임무 한 자리): 우리 무리의 공격 계획이 절반 넘게 찼거나,
 * 지난 하루 안에 우리 무리가 교전했거나, 우리를 적대하는 무리의 부대가 우리 땅에 있다
 */
export function frontBusy(state: GameState, content: Content, factionId: string | null | undefined): boolean {
  if (!factionId) return false;
  const planKind = (id: string) => content.factions[factionId]?.plans.find((p) => p.id === id)?.kind;
  if (Object.entries(state.clocks).some(([id, c]) => c.factionId === factionId && planKind(id) !== "shift" && c.filled * 2 >= c.max)) return true;
  if (state.recentClashes.some((r) => state.time - r.at <= MINUTES_PER_DAY && r.clash.kind !== "occupy" && !!r.clash.defender && (r.clash.attacker === factionId || r.clash.defender === factionId))) return true;
  return state.parties.some((p) => p.size > 0 && hostileFaction(state, content, p.faction) && ownedBy(state, partyZoneAt(p, state.time), factionId));
}

/** 불복종 하나가 지워지는 날 수 (C8) */
export const DISOBEDIENCE_FORGIVE_DAYS = 7;

/** GM에게 보여 줄 임무 상황 */
export function describeMissionsForGm(state: GameState, ctx: Pick<ToolContext, "content">): string {
  const player = state.characters[state.playerId];
  if (!player) return "";
  const active = activeMissionOf(state.missions, player.id);
  // 무소속은 복무·공적·불복종이 없다
  // 무리에 들 때 맡은 일 (플레이 테스트 11: "버들마을 경비병"으로 들었는데 복무 줄은 "정찰대원"뿐이었다)
  // 맡은 일을 앞에, 계급을 괄호로 (설계 목록 10-7, PT17·18: "수색대원 (맡은 일: 청솔형제단 분대원)"이 거꾸로 읽혔다)
  const joined = !!state.customRole && !!player.factionId && state.customRole.rank === player.rank && !state.customRole.label.includes(rankName(ctx.content, player.factionId, player.rank, player.occupation?.id));
  const service = player.factionId ? (joined ? `${state.customRole!.label} (계급: ${rankName(ctx.content, player.factionId, player.rank, player.occupation?.id)})` : rankName(ctx.content, player.factionId, player.rank, player.occupation?.id)) : "";
  // 손님이면 처지는 받아들임 줄 하나가 말한다 (12-310, PT 받아들임 두 판: "무소속. 배급이 없다"가 "손님: 끼니를 준다"와 함께 나왔다)
  const guest = !player.factionId && !!admissionOf(state);
  const lines = player.factionId
    ? [`복무: ${service} · 공적 ${player.merit} · 임무 미수행 ${player.disobedience}회`]
    : guest
      ? []
      : [`무소속 (${rankName(ctx.content, player.factionId, player.rank, player.occupation?.id)}). 상관·임무·배급이 없다. 먹을 것은 지닌 것과 수색으로 구한다`];
  // 상관이 지금 어디 있는지 (12-253, PT15 분대장: 보급 창고에 있을 상관을 교무실에 불러 임무를 받았다)
  const boss = player.factionId ? commanderIdOf(state, ctx.content) : null;
  const bossAt = boss ? whereLabel(state, ctx.content, boss) : null;
  if (boss && bossAt) lines.push(`상관 ${playerCalls(state, ctx.content, boss)}(${boss}): 지금 ${bossAt}`);
  const visit = boss ? chiefVisitLine(state, ctx.content, boss) : null;
  if (visit) lines.push(visit);
  // 적응 기간 (12-258): 임무는 원하면 받고, 받은 임무를 버리거나 놓쳐도 탓하지 않는다
  if (player.factionId && state.missionGraceUntil !== null && state.missionGraceUntil > state.time) {
    lines.push(`적응 기간 (${Math.max(1, Math.floor(state.missionGraceUntil / MINUTES_PER_DAY) - Math.floor(state.time / MINUTES_PER_DAY))}일 남음): 임무는 원하면 받는다. 이 기간에 받은 임무는 버리거나 놓쳐도 임무 미수행이 아니다`);
  }
  const offer = describePromotionOffer(ctx.content, state);
  if (offer) lines.push(offer);
  if (active) {
    lines.push(`수행 중인 임무 (보고는 상관에게 report_mission):\n${describeMission(ctx.content.scenario, active)}`);
    // 기한이 지나도 임무는 보고해야 끝난다 (12-369, 유소진 판: 약 찾기가 기한에 저절로 사라졌다)
    if (state.time > active.deadline && !(active.metAt !== undefined && active.metAt <= active.deadline)) lines.push("  기한이 지났다: 임무는 그대로 남아 있고, 상관에게 돌아가 보고해야 끝난다 (늦은 보고다. 탓할 수 없는 까닭이 있으면 깎지 않는다). 그만두려면 abandon_mission");
    // 남은 시간만 서는 길 (12-255, PT15 섬: 30분 더 서려다 다음 시간대까지 7시간을 섰다)
    const left = active.requirements.flatMap((r, i) => ("activity" in r && r.minutes > (active.progress[i] ?? 0) ? [`${ACTIVITY_LABELS[r.activity]} ${formatDuration(r.minutes - (active.progress[i] ?? 0))}`] : []));
    if (left.length) lines.push(`남은 시간: ${left.join(", ")}. for_mission으로 그 활동을 until·hours 없이 걸면 남은 만큼만 한다`);
    // 지금 지닌 것만 (플레이 테스트 13: 붙잡혀 다 빼앗겼는데 빌린 것 줄이 그대로 남았다). 남의 물건은 공통 규칙 10
    const held = entrustedHeld(state, active.id);
    const list = (xs: [string, number][]) => xs.map(([id, q]) => `${ctx.content.items[id]?.name ?? id} ×${q}`).join(", ");
    if (held.loan.length) lines.push(`무기고에서 빌린 것 (임무가 끝나면 반납): ${list(held.loan)}`);
    if (held.cargo.length) lines.push(`맡은 짐 (내 것이 아니다. 임무 자리에서 넘기거나 보고 때 상관에게 넘긴다): ${list(held.cargo)}`);
  } else if (heldOf(player)) {
    // 갇혀 있으면 임무를 받을 수 없다 (플레이 테스트 12: 갇힌 상태 화면에 오늘의 임무가 그대로 보였다)
    lines.push("갇혀 있어 임무를 받을 수 없다");
  } else if (state.offers?.day === dayOf(state.time) && state.offers.templateIds.length > 0) {
    const offers = state.offers.templateIds
      .filter((id) => offerStillOpen(ctx.content, id, player.factionId, state.zones, captivesOf(state, player.factionId)))
      .map((id) => ctx.content.missions[id])
      .filter((m) => m !== undefined)
      .map((m) => {
        const causeZone = m.war_cause ? warCauses(state, ctx.content, player.factionId)[m.war_cause] : undefined;
        const at = causeZone ? `\n    자리: ${ctx.content.locations[causeZone]?.name ?? causeZone} (전쟁이 남긴 일)` : "";
        return `  - ${m.id}: ${maskUnknownNames(state, ctx.content, m.title)} — ${maskUnknownNames(state, ctx.content, m.briefing)}\n    해야 할 일: ${m.requirements.map((r) => requirementLabel(ctx.content.scenario, r)).join(" · ")}${at}`;
      });
    lines.push(`오늘 받을 수 있는 임무 (상관이 장면에 있을 때 assign_mission. 함께 갈 사람이 정해졌으면 party. 맥락에 맞는 일이 없으면 improvise_mission):\n${offers.join("\n")}`);
  } else {
    lines.push("수행 중인 임무 없음");
  }
  const ended = Object.values(state.missions).filter((m) => m.status !== "active" && m.assigneeId === state.playerId).slice(-3);
  if (ended.length > 0) {
    lines.push(`최근 임무: ${ended.map((m) => `${m.title}(${missionStatusLabel(m)})`).join(", ")}`);
  }
  return lines.join("\n");
}

/** 두 구역 사이의 가장 짧은 길 (맞닿은 구역으로만). 없으면 null */
function routeBetween(content: ToolContext["content"], from: string, to: string): string[] | null {
  if (from === to) return [from];
  const prev = new Map<string, string>([[from, from]]);
  const queue = [from];
  while (queue.length) {
    const z = queue.shift()!;
    for (const n of neighbors(content, z)) {
      if (prev.has(n)) continue;
      prev.set(n, z);
      if (n === to) {
        const path = [to];
        while (path[0] !== from) path.unshift(prev.get(path[0]!)!);
        return path;
      }
      queue.push(n);
    }
  }
  return null;
}

/**
 * 임무 조건을 다 채운 그 자리에서 알게 되는 것 (설계 목록 5-5, PT18 분대장: 짐꾼 흔적을 보고 때 처음 들었다).
 * 보고 때는 "보고했다"로만. 이번에 알게 됐으면 결과 글 한 줄
 */
export function fieldLearns(ctx: ToolContext): string | null {
  const state = ctx.store.getState();
  const mission = activeMissionOf(state.missions, state.playerId);
  const learns = mission && mission.metAt !== undefined ? missionSource(ctx.content, mission)?.learns : undefined;
  if (!learns || (state.beliefs[state.playerId] ?? []).some((b) => b.fact === learns)) return null;
  ctx.store.append({ type: "belief_added", characterId: state.playerId, belief: { id: `b_${state.nextBeliefNo}`, fact: learns, source: "seen", accuracy: "exact", learnedAt: state.time } });
  return `알게 된 것 (임무 현장에서, 조건을 다 채웠다): ${learns}. 이것을 장면에 서술하라. 보고는 상관에게 report_mission.`;
}

/** 정찰 임무로 본 적 부대 (파트 11): 임무 장소(없으면 지금 구역)와 맞닿은 구역에 지금 있는 적대 부대를 믿음으로 */
function scoutedParties(ctx: ToolContext, mission: MissionInstance): string[] {
  const state = ctx.store.getState();
  const center = mission.place?.zone ?? state.playerZone;
  if (!center) return [];
  const near = new Set([center, ...neighbors(ctx.content, center)]);
  const lines: string[] = [];
  for (const p of state.parties) {
    const z = partyZoneAt(p, state.time);
    if (p.size <= 0 || !z || !near.has(z) || !hostileFaction(state, ctx.content, p.faction)) continue;
    const fact = `정찰로 봤다: ${ctx.content.locations[z]?.name ?? z}에 ${ctx.content.factions[p.faction]?.name ?? "낯선"} 쪽 사람들 ${forceWords(p.size)}`;
    const now = ctx.store.getState();
    ctx.store.append({ type: "belief_added", characterId: mission.assigneeId, belief: { id: `b_${now.nextBeliefNo}`, fact, source: "seen", accuracy: "approximate", learnedAt: now.time, topic: "war" } });
    lines.push(fact);
  }
  return lines;
}
