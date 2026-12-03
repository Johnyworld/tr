import { stakesOf } from "../rules/stakes.ts";
import { heldOf } from "../rules/held.ts";
import { atWaitingSpot, currentPlace, inZone, withinWalls, npcKnownZones, npcOuterZones, outerZonesForCard, placeById } from "../rules/place.ts";
import { canLead, joinProblem, leaderOf, rankLevel } from "../rules/company.ts";
import { z } from "zod";
import { isCreature, templateKind } from "../game/kinds.ts";
import type { RoleContent } from "../content/schemas.ts";
import { playerCalls } from "../game/acquaintance.ts";
import { activeCompanions, bondOf, describeUntil, untilWhen } from "../game/companions.ts";
import { NEUTRAL_RELATION } from "../game/reputation.ts";
import type { Bond, GameState } from "../game/state.ts";
import { formatTime } from "../rules/time.ts";
import { CHECK_OUTCOME_LABELS } from "../rules/check.ts";
import { josa } from "../text.ts";
import { rollPlayerCheck } from "./checks.ts";
import { createExtraCharacter } from "./extras.ts";
import { defineTool, type ToolContext, type ToolDisplayEvent, type ToolOutcome } from "./toolkit.ts";
import { keepsAway } from "../rules/crossed.ts";
import { atOwnBase, baseOfNow } from "../rules/home.ts";
import { disciplineOf } from "../game/culture.ts";
import { activeMissionOf } from "../game/missions.ts";
import { issueOutfit } from "./armory.ts";
import { squadMembers, squadOf } from "./command.ts";

/**
 * 함께 다니는 이유와 떨어짐 (기획서 7.9). 언제 끝나는지, 갈림길의 기울기, 떠나는지는 코드가 정한다
 */

/** 갈림길에서 정하지 않으면 이만큼 뒤에 그 사람 뜻대로 된다 */
const CROSSROADS_MINUTES = 12 * 60;
/** 붙잡았는데 대가 있는 성공이면 이만큼 더 함께 간다 */
const EXTEND_MINUTES = 48 * 60;
/** 신뢰+호감이 이 이상이면 갈림길에서 남고 싶어 한다 */
const STAY_AT = 3;
/** 이 신뢰 이하면 떠난다 (연고는 KIN_LEAVE_AT). 화면 글 "냉담"(-3)부터 (설계 목록 7-4: -2는 "보통"으로 보이는데 떠났다) */
export const LEAVE_AT = -3;
export const KIN_LEAVE_AT = -4;

/** GM 문장으로 실을 동행 소식 (presence 표시의 note) */
function note(npcName: string, action: "enter" | "leave", text: string): ToolDisplayEvent {
  return { type: "presence", npcName, action, note: text };
}

/** 시간이 흐른 뒤 동행 처리: 합류, 임무 짝의 귀대, 관계가 바닥이면 떠남, 목적을 이루면 갈림길 */
export function runCompanions(ctx: ToolContext): ToolDisplayEvent[] {
  const { store, content } = ctx;
  const out: ToolDisplayEvent[] = [];
  // 약속해 둔 동행이 하루 넘게 지나면 흐지부지된다 (12-380, 벌점 없음)
  for (const [id, p] of Object.entries(store.getState().pledges ?? {})) if (store.getState().time > p.at + PLEDGE_LAPSE_MINUTES) store.append({ type: "companion_pledge_dropped", characterId: id });
  const ids = [...new Set([...store.getState().companions, ...Object.keys(store.getState().bonds ?? {})])].sort();
  for (const id of ids) {
    const state = store.getState();
    const c = state.characters[id];
    if (!c) continue;
    const name = playerCalls(state, content, id);
    if (c.dead || c.away || heldOf(c)) {
      if (state.bonds[id] || state.companions.includes(id)) store.append({ type: "companion_left", characterId: id, reason: "함께 다닐 수 없게 됐다" });
      continue;
    }
    const bond = bondOf(state, content, id);
    if (!bond) continue;

    // 떨어져 있던 사람이 돌아온다. 주인공이 갇혀 있으면 기다린다 (플레이 테스트 12: 같은 구역에 갇히자 감방 안으로 다시 합류했다)
    if (bond.apart) {
      // 떨어져 있던 임무 짝도 임무가 끝나면 풀린다 (플레이 테스트 13)
      if ((bond.kind === "buddy" || (bond.kind === "squad" && !bond.missionId && !!bond.until)) && buddyDone(state, content, bond)) {
        store.append({ type: "companion_left", characterId: id, reason: bond.missionId ? "임무가 끝났다" : "함께 나선 길이 끝났다" });
        continue;
      }
      if (heldOf(state.characters[state.playerId])) continue;
      // 기다리던 자리로 돌아오면 (같은 구역의 그 장소. 막 들어선 자리에 뒀으면 구역에 다시 들어섰을 때)
      if (atWaitingSpot(state, bond.apart) && state.bonds[id]?.apart?.left !== false) {
        store.append({ type: "companion_rejoined", characterId: id });
        out.push(note(name, "enter", `${josa(name, "이/가")} 기다리던 ${content.locations[bond.apart.zone ?? ""]?.name ?? bond.apart.zone}에서 다시 합류했다. 다시 만나는 장면을 짧게 서술한다.`));
      } else if (bond.apart.until !== null && state.time >= bond.apart.until) {
        store.append({ type: "companion_rejoined", characterId: id });
        out.push(note(name, "enter", `${josa(name, "이/가")} 볼일을 마치고 돌아와 다시 곁에 섰다. 무엇을 하고 왔는지는 지어내지 않는다 (물어보면 그 사람이 아는 만큼만).`));
      }
      continue;
    }

    // 임무 짝: 임무가 끝나면 자기 자리로
    if ((bond.kind === "buddy" || (bond.kind === "squad" && !bond.missionId && !!bond.until)) && buddyDone(state, content, bond)) {
      store.append({ type: "companion_left", characterId: id, reason: bond.missionId ? "임무가 끝났다" : "함께 나선 길이 끝났다" });
      const home = bond.until?.zone && content.locations[bond.until.zone]?.kind === "base" && !bond.until.place;
      // 자기 자리로 가니 장면에서도 나간다 (B13, 플레이 테스트 9). 데려다준 곳에 닿아 헤어지면 그 자리에 남는다 (12-387)
      const dropped = !bond.missionId && !home && !!bond.until?.zone && state.playerZone === bond.until.zone;
      if (!dropped && store.getState().scene.present.includes(id)) store.append({ type: "npc_left", npcId: id });
      if (dropped) rehomeHere(ctx, id);
      out.push(note(name, "leave", `${bond.missionId ? "임무가 끝나" : home ? "거점에 돌아와" : "헤어지기로 한 때가 되어"} ${bond.kind === "squad" ? "함께 나선 분대원" : "짝이던"} ${josa(name, "이/가")} 자기 자리로 돌아간다. 헤어지는 장면을 짧게 서술한다.`));
      continue;
    }

    // 관계가 바닥이면 떠난다 (동물과 묶여 끌려가는 포로는 예외)
    const rel = state.relations[id]?.[state.playerId] ?? NEUTRAL_RELATION;
    if (bond.kind !== "animal" && bond.kind !== "prisoner" && rel.trust <= (bond.kind === "kin" ? KIN_LEAVE_AT : LEAVE_AT)) {
      leaveScene(store, id, "더는 믿지 않는다");
      out.push(note(name, "leave", `${josa(name, "은/는")} 더는 당신을 믿지 않는다. 함께 다니지 않겠다며 떠난다. 떠나는 장면을 서술한다.`));
      continue;
    }

    if (bond.kind !== "purpose") continue;
    // 갈림길: 정하지 않은 채 시간이 지나면 그 사람 뜻대로
    if (bond.crossroads) {
      if (state.time < bond.crossroads.decideBy) continue;
      if (bond.crossroads.lean === "stay") {
        store.append({ type: "companion_bond_changed", characterId: id, kind: "kin" });
        out.push(note(name, "enter", `${josa(name, "은/는")} 아무 말 없이 계속 곁에 남았다. 이제 함께 다니는 사이다 (연고).`));
      } else {
        leaveScene(store, id, "자기 길을 갔다");
        out.push(note(name, "leave", `${josa(name, "은/는")} 자기 길을 가기로 했다. 짧게 인사하고 떠나는 장면을 서술한다.`));
      }
      continue;
    }
    // 목적을 이뤘는지 (플래그, 도착, 시각)
    if (!untilReached(state, content, bond)) continue;
    // 도착하면·몇 시간 뒤 헤어지기로 했으면 갈림길 없이 (12-387: 바래다주기)
    if (bond.quiet) {
      // 데려다준 곳에 닿았으면 그 자리에 남고, 시간이 다 됐으면 제 길을 간다
      const dropped = !!bond.until?.zone && state.playerZone === bond.until.zone;
      if (dropped) {
        store.append({ type: "companion_left", characterId: id, reason: "헤어지기로 한 곳에 닿았다" });
        rehomeHere(ctx, id);
      } else leaveScene(store, id, "헤어지기로 한 때가 됐다");
      out.push(note(name, "leave", `${josa(name, "과/와")} 헤어지기로 한 때가 됐다 (${untilWhen(content, bond.until, state)} 헤어지기로 했다). 헤어지는 장면을 짧게 서술한다.`));
      continue;
    }
    const lean = rel.trust + rel.affection >= STAY_AT ? "stay" : "leave";
    store.append({ type: "companion_crossroads", characterId: id, lean, decideBy: state.time + CROSSROADS_MINUTES });
    out.push(
      note(
        name,
        "enter",
        `${josa(name, "과/와")} 함께 하기로 한 일이 끝났다 (갈림길). ${lean === "stay" ? "그 사람은 더 함께 가고 싶어 하는 눈치다" : "그 사람은 자기 길을 가려는 눈치다"}. 이 순간을 장면으로 보여 주고 플레이어의 뜻을 기다린다 (companion_crossroads).`,
      ),
    );
  }
  return out;
}

/** 데려다준 곳에 닿아 헤어진 이름 없는 인물은 그 자리에 산다 (12-387: 장면 정리에서 원래 구역 사람으로 빠지지 않게) */
function rehomeHere(ctx: ToolContext, id: string): void {
  const state = ctx.store.getState();
  if (!state.characters[id]?.extra || !state.playerZone) return;
  ctx.store.append({ type: "extra_rehomed", characterId: id, zone: state.playerZone, place: currentPlace(state, ctx.content)?.id ?? null });
}

/** 임무가 끝나면 짝을 돌려보낸다 (보고·포기 직후) */
export function releaseBuddies(ctx: ToolContext, missionId: string): string[] {
  const state = ctx.store.getState();
  const lines: string[] = [];
  for (const [id, b] of Object.entries(state.bonds ?? {})) {
    if (b.missionId !== missionId || (!state.companions.includes(id) && !b.apart)) continue;
    ctx.store.append({ type: "companion_left", characterId: id, reason: "임무가 끝났다" });
    // 보고한 자리에서는 장면에 남는다: 자리를 옮기면 제 일로 돌아간다 (12-261, PT16 섬: 보고하자마자 사라져 같은 턴의 말이 거절됐다)
    const stays = !b.apart && ctx.store.getState().scene.present.includes(id);
    // 남겨 둔 짝이면 그 자리에서 돌아간다 (12-240, A8: 망루 아래 남긴 짝이 사라지는지 기다리는지 알 수 없었다)
    const who = playerCalls(state, ctx.content, id);
    if (b.kind === "squad") {
      lines.push(`분대 임무가 끝나 ${josa(who, "은/는")} 자기 자리로 돌아간다${stays ? " (지금은 장면에 남아 있다. 자리를 옮기면 따라오지 않는다)" : ""}.`);
      continue;
    }
    lines.push(b.kind === "buddy" ? `짝이던 ${josa(playerCalls(state, ctx.content, id), "은/는")} ${b.apart ? "남겨 둔 자리에서 " : ""}자기 자리로 돌아간다${stays ? " (지금은 장면에 남아 있다. 자리를 옮기면 따라오지 않는다)" : ""}.` : `임무로 데려온 ${josa(playerCalls(state, ctx.content, id), "은/는")} 무리에 넘겼다. 더는 따라다니지 않는다.`);
  }
  return lines;
}

/** 임무 짝은 임무가 끝나면, 나선 길의 짝은 우리 거점으로 돌아오면 자기 자리로 돌아간다 */
function buddyDone(state: GameState, content: ToolContext["content"], bond: Bond): boolean {
  if (bond.missionId) return state.missions[bond.missionId]?.status !== "active";
  if (!bond.until) return true;
  return untilReached(state, content, bond);
}

/**
 * 헤어질 때가 됐나 (12-387): 플래그, 시각, 도착(구역, 장소를 정했으면 그 장소). 거점에서 붙은 사람은 한 번 나선 뒤에야 (12-380)
 */
function untilReached(state: GameState, content: ToolContext["content"], bond: Bond): boolean {
  const u = bond.until;
  if (!u) return false;
  if (u.flag && (state.flags[state.playerId] ?? []).includes(u.flag)) return true;
  if (u.at !== undefined && state.time >= u.at) return true;
  return !!u.zone && state.playerZone === u.zone && !bond.awaitDepart && (!u.place || currentPlace(state, content)?.id === u.place);
}

/** 짝이 될 수 있는 여유 인원: 같은 무리의 아는 동료로, 같은 계급이고 다른 일을 맡지 않은 사람.
 * anyRank: 플레이어가 직접 청한 짝(12-370)은 계급을 따지지 않는다 (길잡이로 청한 보급 창고 사람) */
function buddyPool(ctx: ToolContext, commander: string | null, anyRank = false): string[] {
  const { store, content } = ctx;
  const state = store.getState();
  const player = state.characters[state.playerId];
  if (!player?.factionId) return [];
  const known = new Set(state.known[state.playerId] ?? []);
  return (
    Object.values(state.characters)
      .filter((c) => content.npcs[c.id] && c.id !== state.playerId && c.id !== commander && c.factionId === player.factionId)
      .filter((c) => !c.dead && !c.away && !heldOf(c) && !state.squadOrders?.[c.id] && !state.companions.includes(c.id) && !state.bonds?.[c.id])
      .filter((c) => known.has(c.id) && (anyRank || c.rank === player.rank))
      // 원수는 짝으로 붙이지 않는다 (공통 규칙 20)
      .filter((c) => !keepsAway(state, content, c.id))
      .map((c) => c.id)
      .sort()
  );
}

/** 같은 분대 동료 먼저 (12-384), 그다음 곁에 있는 사람 먼저 하나 고른다 */
function pickBuddy(ctx: ToolContext, pool: string[]): string {
  const mates = new Set(squadOf(ctx.store.getState(), ctx.content)?.mates ?? []);
  const own = pool.filter((id) => mates.has(id));
  const base = own.length ? own : pool;
  const here = base.filter((id) => ctx.store.getState().scene.present.includes(id));
  const from = here.length ? here : base;
  return from[Math.floor(ctx.rng() * from.length)]!;
}

/** 임무 짝을 붙인다 (2인 1조). 같은 무리의 아는 동료 중 곁에 있는 사람 먼저. 여유 인원이 없으면 null */
export function assignBuddy(ctx: ToolContext, missionId: string, commander: string | null): string | null {
  const { store } = ctx;
  const state = store.getState();
  // 나선 길에 이미 짝이 붙었으면 그 사람이 이 임무의 짝이 된다
  const outing = Object.entries(state.bonds ?? {}).find(([id, b]) => b.kind === "buddy" && !b.missionId && !b.apart && state.companions.includes(id));
  if (outing) {
    store.append({ type: "companion_joined", characterId: outing[0], kind: "buddy", missionId });
    return outing[0];
  }
  const pool = buddyPool(ctx, commander);
  if (!pool.length) return null;
  const id = pickBuddy(ctx, pool);
  store.append({ type: "companion_joined", characterId: id, kind: "buddy", missionId });
  return id;
}

/**
 * 분대 임무 (12-384, 사용자 결정): 주인공이 분대원이면 분대장과 같은 분대 동료가, 분대장이면 자기 분대가 이 임무 동안 함께 다닌다.
 * 이끄는 사람은 계급으로 정해진다 (분대원이면 분대장). 다쳤거나 다른 일을 맡았거나 이 구역에 없는 사람은 빠지고 알린다.
 * 분대가 없는 자리(주민·의무병 등)면 null: 부르는 쪽이 짝(2인 1조)으로 대신한다
 */
export function assignSquad(ctx: ToolContext, missionId: string): { joined: string[]; missing: { id: string; why: string }[] } | null {
  const { store, content } = ctx;
  const state = store.getState();
  const own = squadMembers(state, content);
  const mine = squadOf(state, content);
  const ids = own.length ? own : mine ? [...(mine.leader ? [mine.leader] : []), ...mine.mates] : [];
  if (!ids.length) return null;
  const joined: string[] = [];
  const missing: { id: string; why: string }[] = [];
  for (const id of ids) {
    const s = store.getState();
    // 이미 곁에서 함께 다니는 사람(나선 길의 짝 등)은 이 임무의 분대로 옮긴다
    const already = s.companions.includes(id) && !s.bonds?.[id]?.apart && !["prisoner", "animal"].includes(s.bonds?.[id]?.kind ?? "");
    const bad = already ? null : (joinProblem(s, content, id) ?? (s.scene.present.includes(id) || inZone(s, content, id) ? null : "이 구역에 없다"));
    if (bad) {
      missing.push({ id, why: bad.replace(/^[^:]*:\s*/, "").replace(/\.$/, "") });
      continue;
    }
    store.append({ type: "companion_joined", characterId: id, kind: "squad", missionId });
    joined.push(id);
  }
  return { joined, missing };
}

/** 임무에 함께 나가는 사람 (12-389 사용자 결정): GM이 정한 party·squad·alone·leads */
export type MissionPartyInput = { party: readonly string[]; squad: readonly string[] | "all" | null; alone: string | null; leads: string | null };

/** 이미 곁에서 함께 다니는 같은 무리 사람 가운데 아직 임무에 묶이지 않은 사람 (먼저 pair_up으로 붙은 분대장 등) */
function looseMates(state: GameState): string[] {
  const me = state.characters[state.playerId];
  return state.companions.filter((id) => {
    const b = state.bonds?.[id];
    return !!b && !b.apart && !b.missionId && (b.kind === "buddy" || b.kind === "squad") && state.characters[id]?.factionId === me?.factionId;
  });
}

/**
 * 임무에 함께 나가는 사람을 검사한다 (붙이지 않는다). 임무를 주는 사람보다 계급이 낮은 사람이나 주는 사람 자신만 보낸다 (사용자 결정).
 * 분대장을 넣으면 squad(목록·"all")나 alone을 꼭 정한다. 돌려주는 값: 문제 문장 또는 붙일 사람과 빠진 사람
 */
export function missionPartyPlan(ctx: ToolContext, giverId: string, input: MissionPartyInput): string | { ids: string[]; leader: string | null; missing: { id: string; why: string }[] } {
  const { store, content } = ctx;
  const state = store.getState();
  const me = state.characters[state.playerId];
  const giverRank = rankLevel(state, content, giverId);
  const giverName = playerCalls(state, content, giverId);
  const party = [...new Set(input.party)];
  if (party.length > 6) return "party는 6명까지다 (분대를 통째로 보내려면 분대장 하나와 squad: \"all\").";
  const loose = new Set(looseMates(state));
  for (const id of party) {
    const c = state.characters[id];
    const name = playerCalls(state, content, id);
    if (id === state.playerId) return "party에 주인공은 넣지 않는다.";
    if (!c || c.dead) return `알 수 없는 사람이다: ${id}`;
    if (c.factionId !== me?.factionId) return `${name}: 같은 무리 사람만 임무에 보낸다.`;
    if (id !== giverId && rankLevel(state, content, id) >= giverRank) return `${josa(name, "은/는")} ${giverName}보다 계급이 높거나 같아 보낼 수 없다. 그 사람이 직접 임무를 주거나, 더 높은 사람이 준다 (주는 사람 자신은 party에 넣을 수 있다).`;
    if (loose.has(id)) continue;
    if (!state.scene.present.includes(id) && !inZone(state, content, id)) return `${name}: 이 구역에 없다.`;
    const bad = joinProblem(state, content, id);
    if (bad) return bad;
  }
  // 분대를 거느린 사람 (분대원이 이 구역에 있는 분대장)
  const heads = party.filter((id) => squadUnder(ctx, id).length > 0 || Object.values(content.roles).some((r) => r.commander === id && (r.squad_mates ?? []).length));
  const withUnits = heads.filter((id) => squadUnder(ctx, id).length > 0);
  if (input.squad && (Array.isArray(input.squad) ? input.squad.length : true) && heads.length !== 1) return heads.length ? "분대를 거느린 사람이 party에 둘 이상이다. squad는 분대장 하나에만 쓴다 (다른 분대는 따로 임무를 준다)." : "squad는 party에 분대장이 있을 때만 쓴다.";
  if (withUnits.length > 1) return "분대를 거느린 사람이 party에 둘 이상이다. 분대장은 하나만 넣는다.";
  const head = heads[0] ?? null;
  let along: string[] = [];
  const missing: { id: string; why: string }[] = [];
  if (head && input.squad === "all") {
    along = squadUnder(ctx, head).filter((id) => !party.includes(id));
    const mates = new Set(Object.values(content.roles).filter((r) => r.commander === head).flatMap((r) => r.squad_mates ?? []));
    for (const id of [...mates].sort()) {
      if (id === state.playerId || along.includes(id) || party.includes(id)) continue;
      const c = state.characters[id];
      if (!c || c.dead) continue;
      const why = joinProblem(state, content, id) ?? (state.scene.present.includes(id) || inZone(state, content, id) ? null : "이 구역에 없다");
      if (why) missing.push({ id, why: why.replace(/^[^:]*:\s*/, "").replace(/\.$/, "") });
    }
  } else if (head && Array.isArray(input.squad) && input.squad.length) {
    // 먼저 pair_up으로 붙은 사람은 어차피 이 임무에 묶인다: 다시 적어도 받는다 (PT59 g, PT54 g: "이미 함께 다닌다"로 거절됐다)
    const fresh = input.squad.filter((id) => !loose.has(id));
    const bad = squadAlongProblem(ctx, head, fresh);
    if (bad) return bad;
    along = fresh.filter((id) => !party.includes(id));
  } else if (withUnits.length && !input.alone?.trim()) {
    const h = withUnits[0]!;
    const under = squadUnder(ctx, h);
    return `${josa(playerCalls(state, content, h), "은/는")} 분대장이다. 이 구역에 있는 그 사람의 분대원: ${under.map((id) => `${playerCalls(state, content, id)}(${id})`).join(", ")}. 분대를 통째로 보내면 squad: "all", 몇 명만이면 squad에 1~3명, 분대장만 보내면 alone에 까닭 한 줄 (시간은 흐르지 않았다).`;
  }
  const ids = [...party, ...along];
  // leads: 계급이 같을 때만 (pair_up과 같다)
  if (input.leads) {
    const top = [...ids].sort((a, b) => rankLevel(state, content, b) - rankLevel(state, content, a))[0];
    const bad = top ? leadsProblem(state, content, top, input.leads) : "leads는 함께 나가는 사람이 있을 때만 쓴다.";
    if (bad) return bad;
    return { ids, leader: input.leads === "player" ? state.playerId : top!, missing };
  }
  return { ids, leader: null, missing };
}

/** 임무에 함께 나가는 사람을 붙인다 (missionPartyPlan을 지난 뒤). 이미 곁에 있던 같은 무리 사람도 이 임무에 묶는다. 돌려주는 글 (없으면 "") */
export function joinMissionParty(ctx: ToolContext, missionId: string, plan: { ids: string[]; leader: string | null; missing: { id: string; why: string }[] }, alone: string | null, leads: string | null): string {
  const { store, content } = ctx;
  const ids = [...new Set([...looseMates(store.getState()), ...plan.ids])];
  if (!ids.length) return "";
  const kind = ids.length > 1 ? "squad" : "buddy";
  for (const id of ids) store.append({ type: "companion_joined", characterId: id, kind, missionId });
  if (leads) store.append({ type: "lead_set", by: plan.leader!, why: leads === "player" ? "주인공이 앞장서기로 했다" : leads });
  const after = store.getState();
  const calls = (id: string) => playerCalls(after, content, id);
  const lead = leaderOf(after, content);
  const names = ids.map(calls);
  return [
    `\n함께 나가는 사람: ${names.join(", ")}${josa(names.at(-1)!, "이/가").slice(names.at(-1)!.length)} 이 임무 동안 함께 다닌다 (동행). ${lead.id !== after.playerId ? `${josa(calls(lead.id), "이/가")} 이끈다 (${lead.why}): 갈 곳과 길은 그 사람이 정한다 (상태의 '이끄는 사람').` : "주인공이 이끈다: 갈 곳은 플레이어가 정한다."} 임무가 끝나면 자기 자리로 돌아간다.`,
    plan.missing.length ? ` 빠진 사람: ${plan.missing.map((m) => `${calls(m.id)}(${m.why})`).join(", ")}.` : "",
    alone?.trim() ? `\n분대원은 데려오지 않는다 (${alone.trim()}). 이 까닭을 장면에서 한마디로 말하거나 보이게 서술한다 (말없이 넘기지 않는다).` : "",
  ].join("");
}

/**
 * 짝·분대 임무에서 함께 갈 사람을 정하지 않았을 때 GM에게 보일 후보 (PT52 b·c: 무작위 짝이 의무실에 남기로 한 허세린·의무실 책임자 윤채원이었다).
 * 엔진은 이야기 속 합의를 모르니 GM이 party로 정한다. 후보가 없으면 null (혼자 간다)
 */
export function partyChoices(ctx: ToolContext, kind: "pair" | "squad", commander: string | null): string | null {
  const { store, content } = ctx;
  const state = store.getState();
  const label = (id: string) => `${playerCalls(state, content, id)}(${id}${state.scene.present.includes(id) ? ", 장면" : inZone(state, content, id) ? ", 이 구역" : ""})`;
  if (kind === "squad") {
    const own = squadMembers(state, content).filter((id) => !joinProblem(state, content, id));
    if (own.length) return `분대 임무다: 주인공의 분대 ${own.map(label).join(", ")}. 통째로 보내면 party: "squad", 몇 명만이면 그 사람들의 id 목록`;
    const mine = squadOf(state, content);
    if (mine?.leader && mine.leader !== commander && !joinProblem(state, content, mine.leader)) {
      return `분대 임무다: 분대를 통째로 보내면 party: "squad" (분대장 ${label(mine.leader)}과 분대 동료), 분대장과 몇 명이면 party: ["${mine.leader}"]에 squad 목록(1~3명), 분대장만이면 alone에 까닭`;
    }
  }
  const pool = buddyPool(ctx, commander);
  // 장면에 있는 우리 무리 분대장(상관보다 낮은 사람): 분대 수색에 따라가는 일이면 그 사람을 party에 (PT57 a·b, PT56 b, PT53 c)
  const giverRank = commander ? rankLevel(state, content, commander) : Infinity;
  const heads = state.scene.present.filter((id) => id !== commander && id !== state.playerId && state.characters[id]?.factionId === state.characters[state.playerId]?.factionId && squadMatesOf(content, id).length > 0 && rankLevel(state, content, id) < giverRank && !joinProblem(state, content, id));
  const headLine = heads.length ? ` 분대장을 따라가는 일이면 party: ["${heads[0]}"] (${heads.map(label).join(", ")})와 squad(분대원 목록·"all")나 alone도 된다 (짝 임무여도).` : "";
  if (!pool.length) return headLine ? `${kind === "squad" ? "분대 임무다" : "짝 임무다 (2인 1조)"}: 같은 계급 동료 가운데 지금 붙일 사람은 없다.${headLine}` : null;
  const mates = new Set(squadOf(state, content)?.mates ?? []);
  const rank = (id: string) => (mates.has(id) ? 0 : 2) + (state.scene.present.includes(id) ? 0 : 1);
  const top = [...pool].sort((a, b) => rank(a) - rank(b)).slice(0, 6);
  return `${kind === "squad" ? "분대 임무지만 분대가 없는 자리라 짝으로 나간다" : "짝 임무다 (2인 1조)"}: 같은 무리 동료 가운데 함께 갈 사람 하나를 party에 넣는다. 후보(같은 분대·장면 먼저): ${top.map(label).join(", ")}.${headLine}`;
}

/** 먼저 pair_up으로 붙은 같은 무리 동행이 있는지 (있으면 임무의 무작위 짝·분대를 붙이지 않는다) */
export function hasLooseMates(state: GameState): boolean {
  return looseMates(state).length > 0;
}

/**
 * 임무 없이 거점을 나설 때 (2인 1조, 12-351): 규율에 짝 규칙이 있는 무리의 사람이면 짝을 붙일지 묻게 하거나, 여유 인원이 없다고 알린다.
 * 나서는 행동의 결과 끝에 붙는 안내 줄 (없으면 null). 거점을 나설 때마다 한 번 (거점 안에서 거점 밖으로 옮겼을 때만)
 */
export function pairOfferLine(ctx: ToolContext, before: GameState): string | null {
  const { store, content } = ctx;
  const now = store.getState();
  const me = now.characters[now.playerId];
  if (!me?.factionId || !before.playerZone || now.playerZone === before.playerZone) return null;
  if (!atOwnBase(before, content, before.playerZone) || atOwnBase(now, content)) return null;
  if (!disciplineOf(content, me.factionId).pairRule || !baseOfNow(now, content, me.factionId)) return null;
  // 임무를 받았으면 짝은 임무가 정한다. 분대를 이끄는 사람은 분대원이 곁에 있다. 이미 짝이 있거나 붙잡혔으면 묻지 않는다
  if (activeMissionOf(now.missions, me.id) || heldOf(me) || squadMembers(now, content).length) return null;
  if (Object.values(now.bonds ?? {}).some((b) => b.kind === "buddy")) return null;
  const pool = buddyPool(ctx, null);
  if (!pool.length) {
    return "짝 제안 불가: 이 무리는 둘이 짝지어 나서는 것이 규칙인데, 지금은 곁에 붙일 여유 인원이 없어 혼자 나선다. 문지기나 곁의 사람이 그렇게 한마디 하는 정도로만 서술하고, 짝이 있는 것처럼 쓰지 않는다. 불이익은 없다.";
  }
  const id = pickBuddy(ctx, pool);
  return `짝 제안: 이 무리는 둘이 짝지어 나서는 것이 규칙이다. ${josa(`${playerCalls(now, content, id)}(${id})`, "을/를")} 짝으로 붙일 수 있다. 플레이어에게 붙일지 짧게 묻고 멈춘다 (거절해도 불이익은 없고 혼자 간다). 답에 따라 pair_up {target: "${id}", accept}를 부른다. 묻기 전에는 짝이 있는 것처럼 서술하지 않는다.`;
}

/** 약속해 둔 동행은 약속한 때에서 이만큼 지나면 흐지부지된다 (12-380: 벌점 없이 조용히) */
const PLEDGE_LAPSE_MINUTES = 24 * 60;
/** 이끄는 사람이 데려오는 분대원 수 (12-380 사용자 결정: GM이 1~3명) */
const MAX_SQUAD_ALONG = 3;

/** 청해서 붙는 동행의 함께 다니는 이유 (12-380): 같은 무리면 짝(임무가 있으면 그 임무, 없으면 거점으로 돌아올 때까지), 무리 밖이면 같은 목적 */
/** 헤어지는 때 (12-387): 도착하면, 우리 거점에 돌아오면, 임무가 끝나면, 몇 시간 뒤, 목적을 이루면(갈림길), 계속 */
export const PARTS_AT = ["arrive", "home", "mission", "hours", "goal", "stay"] as const;
type AskedBond = { kind: Bond["kind"]; missionId?: string; until?: Bond["until"]; awaitDepart?: boolean; quiet?: boolean; helps?: false };
type AskedOpts = { partsAt?: (typeof PARTS_AT)[number] | null; untilZone: string | null; untilPlace?: string | null; forHours: number | null; helps?: boolean | null };

/**
 * 청해서 붙는 동행의 함께 다니는 이유와 헤어지는 때 (12-380, 12-387). parts_at을 주지 않으면 같은 무리는 임무가 있으면 그 임무, 없으면 거점에 돌아올 때까지,
 * 무리 밖이면 until_zone·for_hours의 목적(갈림길). 돕는가는 같은 무리면 돕고, 무리 밖이면 helps를 주지 않는 한 따라오기만 한다
 */
function askedBond(state: GameState, content: ToolContext["content"], target: string, opts: AskedOpts): AskedBond | string {
  const me = state.characters[state.playerId];
  const sameFaction = !!me?.factionId && state.characters[target]?.factionId === me.factionId;
  const kind: Bond["kind"] = sameFaction ? "buddy" : "purpose";
  const h: { helps?: false } = (opts.helps ?? sameFaction) ? {} : { helps: false };
  const zone = opts.untilZone ?? (opts.untilPlace ? state.playerZone : null);
  if (zone && !content.locations[zone]) return `알 수 없는 구역: ${zone}`;
  if (opts.untilPlace && !placeById(state, content, opts.untilPlace, zone)) return `알 수 없는 장소: ${opts.untilPlace} (${zone ?? "지금 구역"})`;
  const at = opts.forHours ? { at: state.time + opts.forHours * 60 } : {};
  const where = zone ? { zone, ...(opts.untilPlace ? { place: opts.untilPlace } : {}) } : {};
  const base = baseOfNow(state, content, me?.factionId);
  const mission = me ? activeMissionOf(state.missions, me.id) : undefined;
  switch (opts.partsAt ?? null) {
    case "arrive":
      return zone ? { kind, until: where, quiet: true, ...h } : "parts_at arrive에는 until_zone이나 until_place(어디에 닿으면 헤어지나)가 필요하다.";
    case "home":
      return base ? { kind, until: { zone: base }, quiet: true, ...(state.playerZone === base ? { awaitDepart: true } : {}), ...h } : "돌아갈 우리 거점이 없다. 다른 헤어지는 때를 고른다.";
    case "mission":
      return mission ? { kind, missionId: mission.id, ...h } : "지금 맡은 임무가 없다. 다른 헤어지는 때를 고른다.";
    case "hours":
      return opts.forHours ? { kind, until: at, quiet: true, ...h } : "parts_at hours에는 for_hours가 필요하다.";
    case "goal":
      return zone || opts.forHours ? { kind: "purpose", until: { ...where, ...at }, ...h } : "parts_at goal에는 목적을 이루는 곳(until_zone·until_place)이나 for_hours가 필요하다.";
    case "stay":
      return { kind: "kin", ...h };
  }
  if (sameFaction) {
    if (mission) return { kind: "buddy", missionId: mission.id };
    if (base) return { kind: "buddy", until: { zone: base }, ...(state.playerZone === base ? { awaitDepart: true } : {}) };
  }
  if (!zone && !opts.forHours) return "무리 밖 사람(또는 거점이 없는 무리)과 함께 가려면 헤어지는 때를 정한다: parts_at(arrive 도착하면 + until_zone·until_place / hours + for_hours / goal 목적을 이루면 / stay 계속).";
  return { kind: "purpose", until: { ...where, ...at }, ...h };
}

/** 이 사람이 길을 이끌 만큼 아는가: 지금 구역이나 이웃해 닿는 바깥 구역을 안다 (PT50 c: 바깥을 하나도 모르는 떠돌이가 이끄는 사람이 됐다) */
function knowsWayHere(state: GameState, content: ToolContext["content"], id: string): boolean {
  return (!!state.playerZone && npcKnownZones(state, content, id).includes(state.playerZone)) || npcOuterZones(state, content, id).length > 0;
}

/**
 * pair_up의 leads 검사 (PT50 b: 곁에 분대장이 있는데 leads "player"가 이겼다). leads는 계급으로 정해지지 않을 때(같은 계급)만 GM이 정한다.
 * 계급이 높은 사람을 제치고 주인공이 앞장서는 것은 붙인 뒤 lead로 넘겨받는다
 */
function leadsProblem(state: GameState, content: ToolContext["content"], target: string, leads: string | null): string | null {
  if (!leads) return null;
  const me = state.playerId;
  const top = leaderOf(state, content).id;
  const wouldLead = leads === "player" ? me : target;
  const others = [me, target, top].filter((id) => id !== wouldLead);
  if (others.some((id) => rankLevel(state, content, id) > rankLevel(state, content, wouldLead))) {
    return "leads는 계급이 같을 때만 정한다. 계급이 높은 사람이 있으면 그 사람이 이끈다: 주인공이 앞장서기로 했으면 붙인 뒤 lead로 넘겨받는다.";
  }
  if (wouldLead !== me && !knowsWayHere(state, content, wouldLead)) return `${josa(playerCalls(state, content, wouldLead), "은/는")} 이 근처 길을 몰라 이끌 수 없다 (leads를 비운다).`;
  return null;
}

/** 이 사람 밑의 분대원 가운데 지금 함께 나설 수 있는 사람 (역할 데이터의 분대장 commander → squad_mates). 분대를 두지 않은 사람이면 [] */
/** 이 사람이 거느린 분대원 (역할 데이터의 분대장 commander → squad_mates). 분대를 두지 않은 사람이면 [] */
function squadMatesOf(content: ToolContext["content"], leader: string): string[] {
  return [...new Set(Object.values(content.roles).filter((r) => r.commander === leader).flatMap((r) => r.squad_mates ?? []))].sort();
}

/**
 * 분대장 인물 카드의 분대원 줄 (PT55 b·d·f·h, PT54 b·f, PT53 a: 누가 분대원인지 몰라 "all"로 넘기거나 다른 분대 사람을 넣었다).
 * 우리 무리 분대장일 때만. 지금 함께 나설 수 있는지와 어디 있는지를 붙인다
 */
export function squadRosterLines(state: GameState, content: ToolContext["content"], leader: string): string[] {
  const me = state.characters[state.playerId];
  if (!me?.factionId || state.characters[leader]?.factionId !== me.factionId) return [];
  const mates = squadMatesOf(content, leader).filter((id) => id !== state.playerId && !!state.characters[id] && !state.characters[id]!.dead);
  if (!mates.length) return [];
  const where = (id: string) => {
    const bad = joinProblem(state, content, id);
    if (bad) return bad.replace(/^[^:]*:\s*/, "").replace(/\.$/, "");
    if (state.scene.present.includes(id)) return "장면";
    return inZone(state, content, id) ? "이 구역" : "이 구역에 없다";
  };
  return [`이 인물의 분대원 (함께 나설 때 squad에 넣을 수 있는 사람은 이 가운데 이 구역에 있고 나설 수 있는 사람뿐): ${mates.map((id) => `${playerCalls(state, content, id)}(${id}, ${where(id)})`).join(", ")}`];
}

function squadUnder(ctx: ToolContext, leader: string): string[] {
  const { store, content } = ctx;
  const state = store.getState();
  const ids = new Set(squadMatesOf(content, leader));
  return [...ids].filter((id) => id !== state.playerId && rankLevel(state, content, id) < rankLevel(state, content, leader) && (state.scene.present.includes(id) || inZone(state, content, id)) && !joinProblem(state, content, id)).sort();
}

/** 이끄는 사람이 데려오는 분대원을 검사한다: 이끄는 사람과 같은 무리, 계급이 낮고, 이 구역에 있고, 함께 다닐 수 있는 사람 */
function squadAlongProblem(ctx: ToolContext, leader: string, ids: readonly string[]): string | null {
  const { store, content } = ctx;
  const state = store.getState();
  if (ids.length > MAX_SQUAD_ALONG) return `데려오는 분대원은 ${MAX_SQUAD_ALONG}명까지다 (거점에 남는 사람도 있어야 한다).`;
  const lead = state.characters[leader];
  const own = squadMatesOf(content, leader);
  for (const id of ids) {
    if (id === leader) return "이끄는 사람 자신은 squad에 넣지 않는다.";
    const c = state.characters[id];
    const name = playerCalls(state, content, id);
    if (!c || !lead || c.factionId !== lead.factionId) return `${name}: ${playerCalls(state, content, leader)}와 같은 무리 사람이 아니다.`;
    if (rankLevel(state, content, id) >= rankLevel(state, content, leader)) return `${name}: ${playerCalls(state, content, leader)}보다 계급이 낮은 사람만 데려온다.`;
    // 분대가 정해진 분대장이면 자기 분대원만 (PT53 h, PT52 c·f·j: 3분대 문하늘을 강태호가 데려갔다)
    if (own.length && !own.includes(id)) {
      const ready = squadUnder(ctx, leader);
      return `${name}: ${playerCalls(state, content, leader)}의 분대원이 아니다. ${ready.length ? `지금 데려올 수 있는 분대원: ${ready.map((m) => `${playerCalls(state, content, m)}(${m})`).join(", ")}` : "지금 데려올 수 있는 분대원이 없다 (alone에 까닭)"}.`;
    }
    if (!state.scene.present.includes(id) && !inZone(state, content, id)) return `${name}: 이 구역에 없다.`;
    const bad = joinProblem(state, content, id);
    if (bad) return bad;
  }
  return null;
}

/** 청해서 붙는 동행을 붙인다 (이끄는 사람과 데려오는 분대원, 이끄는 사람 기록). 돌려주는 글 */
function joinAsked(ctx: ToolContext, target: string, why: string, bond: Exclude<ReturnType<typeof askedBond>, string>, squad: readonly string[], leads: string | null, alone: string | null = null): string {
  const { store, content } = ctx;
  // 데려온 분대원은 "분대원"으로, 까닭은 누가 데려왔는지 (PT52 c·h·j: "함께 나선 짝"에 이끄는 사람의 까닭이 그대로 붙었다)
  const broughtWhy = `${josa(playerCalls(store.getState(), content, target), "이/가")} 데려온 분대원`;
  for (const id of [target, ...squad]) store.append({ type: "companion_joined", characterId: id, kind: id !== target && bond.kind === "buddy" ? "squad" : bond.kind, why: id === target ? why : broughtWhy, ...(bond.missionId ? { missionId: bond.missionId } : {}), ...(bond.until ? { until: bond.until } : {}), ...(bond.awaitDepart ? { awaitDepart: true } : {}), ...(bond.quiet ? { quiet: true } : {}), ...(bond.helps === false ? { helps: false } : {}) });
  if (leads) store.append({ type: "lead_set", by: leads === "player" ? store.getState().playerId : target, why: leads === "player" ? "주인공이 앞장서기로 했다" : leads });
  const state = store.getState();
  const name = playerCalls(state, content, target);
  const home = !!bond.until?.zone && !bond.until.place && content.locations[bond.until.zone]?.kind === "base" && bond.until.at === undefined;
  const ends = bond.missionId
    ? "임무를 보고하거나 포기하면 자기 자리로 돌아간다."
    : bond.kind === "kin"
      ? "헤어지기로 할 때까지 계속 함께 다닌다."
      : home
        ? "우리 거점에 돌아오면 자기 자리로 돌아간다."
        : bond.quiet || bond.kind === "buddy"
          ? `${untilWhen(content, bond.until, state)} 헤어진다.`
          : `${describeUntil(content, bond.until, state)} 함께 가고 그때 갈림길이다.`;
  const lead = leaderOf(state, content);
  const leadLine = lead.id === state.playerId
    ? "주인공이 이끈다: 갈 곳은 플레이어가 정한다."
    : `${josa(playerCalls(state, content, lead.id), "이/가")} 이끈다 (${lead.why}): 갈 곳과 길은 그 사람이 자기가 아는 곳으로 정하고, 플레이어에게는 갈림길·위험·따로 움직일지 같은 순간에만 묻는다. 상태의 '이끄는 사람' 줄을 본다.`;
  return [
    `${josa(name, "이/가")} 함께 나선다 (${why})${squad.length ? `. 데려오는 사람: ${squad.map((id) => playerCalls(state, content, id)).join(", ")}` : ""}. 동행: 말하지 않아도 따라온다. 헤어지는 때: ${ends}`,
    ...(bond.helps === false ? ["따라오기만 한다: 판정을 돕거나 함께 싸우거나 대신 맞거나 지혈하지 않는다 (싸움이 나면 몸을 숨긴다). 돕기로 했으면 pair_up의 helps: true."] : []),
    leadLine,
    // 분대원 없이 혼자 나서는 까닭은 장면에서 말한다 (12-384 뒤, 되돌린 유소진 판: 왜 분대장만 오는지 플레이어가 몰랐다)
    ...(alone && !squad.length ? [`분대원은 데려오지 않는다 (${alone}). 이 까닭을 ${josa(name, "이/가")} 한마디로 말하거나 보이게 서술한다 (말없이 넘기지 않는다).`] : []),
    "따라나서는 장면을 짧게 서술한다.",
  ].join("\n");
}

const pairUp = defineTool({
  name: "pair_up",
  description:
    "함께 나설 사람을 동행으로 붙인다. (1) 짝 제안: 임무 없이 거점을 나설 때 결과의 '짝 제안'에 플레이어가 답한 뒤. 제안에 나온 사람 id, why 없이, accept true면 우리 거점으로 돌아올 때까지 함께 다니고 false면 혼자 간다 (불이익 없음). " +
    "(2) 청해서 붙는 동행 (12-380): 플레이어가 장면의 사람에게 같이 가 달라고 청해 그 사람이 받아들였을 때 (계급·상관 여부와 상관없이. 받아들일지는 그 사람의 처지·관계로 GM이 정하고, 망설일 만하면 교섭 판정을 먼저). why에 왜 같이 가는지 한 줄. " +
    "같은 무리면 임무가 있으면 그 임무를 보고할 때까지, 없으면 우리 거점에 돌아올 때까지 함께 다닌다. 무리 밖 사람이면 until_zone이나 for_hours. " +
    "분대장 같은 이끄는 사람이 분대원을 데려오면 squad에 1~3명 (그 사람보다 계급이 낮고 이 구역에 있는 사람), 분대원이 이 구역에 있는데 혼자 나서면 alone에 까닭. 나중에 함께 나서기로 했으면 in_hours (약속해 둔 동행: 그때 합류하고, 거점을 나서면 저절로 따라나선다). " +
    "with로 끌고 다니지 않는다. 이끄는 사람은 계급으로 정해진다. 같은 계급이면 leads로 정한다",
  schema: z.strictObject({
    target: z.string().describe("함께 나설 사람 id"),
    accept: z.boolean(),
    why: z.string().max(80).nullable().default(null).describe("(2) 왜 같이 가는지 한 줄 (예: 약 구하러 수색에 데려간다). 짝 제안에 답할 때는 null"),
    squad: z.array(z.string()).default([]).describe("(2) target이 데려오는 분대원 id 1~3명 (분대가 정해진 분대장이면 그 분대원만). 없으면 []"),
    leads: z.string().max(80).nullable().default(null).describe("(2) 같은 계급이라 누가 이끌지 GM이 정할 때: target이 이끌면 그 까닭(짬밥 등) 한 줄, 주인공이 이끌면 \"player\". 계급으로 정해지면 null"),
    in_hours: z.number().int().min(1).max(72).nullable().default(null).describe("(2) 지금이 아니라 나중에 합류하기로 했으면 몇 시간 뒤. 아니면 null"),
    alone: z.string().max(80).nullable().default(null).describe("(2) 분대장이 분대원 없이 혼자 따라나서는 까닭 한 줄 (분대원이 이 구역에 있으면 squad와 alone 가운데 하나를 꼭 정한다, 12-384). 아니면 null"),
    parts_at: z.enum(PARTS_AT).nullable().default(null).describe("(2) 헤어지는 때: arrive 도착하면(until_zone·until_place, 바래다주기·데려다주기) / home 우리 거점에 돌아오면 / mission 임무가 끝나면 / hours 몇 시간 뒤(for_hours) / goal 목적을 이루면 갈림길(until_zone·for_hours) / stay 계속. null이면 같은 무리는 임무 또는 거점 귀환, 무리 밖은 until_zone·for_hours의 목적"),
    until_zone: z.string().nullable().default(null).describe("(2) 헤어지는 곳의 구역. 아니면 null"),
    until_place: z.string().nullable().default(null).describe("(2) 헤어지는 곳의 장소 id (구역을 안 주면 지금 구역). 아니면 null"),
    for_hours: z.number().int().min(1).max(72).nullable().default(null).describe("(2) 몇 시간 함께. 아니면 null"),
    helps: z.boolean().nullable().default(null).describe("(2) 돕는가: 판정 돕기·함께 싸우기·대신 맞기·지혈. null이면 같은 무리는 돕고 무리 밖은 따라오기만 한다"),
  }),
  run(input, ctx): ToolOutcome {
    const { store, content } = ctx;
    const state = store.getState();
    const name = playerCalls(state, content, input.target);
    const pledge = state.pledges?.[input.target];
    if (!input.accept) {
      if (pledge) store.append({ type: "companion_pledge_dropped", characterId: input.target });
      return { ok: true, resultText: `${josa(name, "을/를")} 붙이지 않는다.${pledge ? " 함께 나서기로 한 약속도 접었다." : " 혼자 간다. 불이익은 없다."}`, display: { type: "presence", npcName: name, action: "leave" }, silent: true };
    }
    const me = state.characters[state.playerId];
    const why = input.why?.trim() || pledge?.why || null;
    // (1) 짝 제안 (12-351): 임무 없이 거점을 나선 뒤 제안에 나온 사람
    if (!why) {
      if (me && activeMissionOf(state.missions, me.id)) return { ok: false, error: "임무 중에 청한 사람이면 why(왜 같이 가는지)를 적는다." };
      const base = baseOfNow(state, content, me?.factionId);
      if (!base || atOwnBase(state, content)) return { ok: false, error: "짝 제안은 거점을 나선 뒤에만 받는다. 플레이어가 청해 받아들였으면 why(왜 같이 가는지)를 적는다." };
      if (Object.values(state.bonds ?? {}).some((b) => b.kind === "buddy")) return { ok: false, error: "이미 짝이 있다." };
      if (!buddyPool(ctx, null).includes(input.target)) return { ok: false, error: "짝 제안에 나온 사람이 아니다. 플레이어가 청해 받아들였으면 why(왜 같이 가는지)를 적는다." };
      store.append({ type: "companion_joined", characterId: input.target, kind: "buddy", until: { zone: base } });
      const kit = outingOutfitLine(ctx);
      return {
        ok: true,
        resultText: `${josa(name, "이/가")} 짝으로 따라나선다. 우리 거점으로 돌아올 때까지 함께 다닌다 (2인 1조). 따라나서는 장면을 짧게 서술한다.${kit ? `\n${kit}` : ""}`,
        display: { type: "presence", npcName: name, action: "enter" },
      };
    }
    // (2) 청해서 붙는 동행 (12-380)
    if (!state.scene.present.includes(input.target)) return { ok: false, error: `${josa(name, "은/는")} 장면에 없다. 함께 나서기로 하려면 그 사람 앞에서 (npc_presence로 들인 뒤) 부른다.` };
    const bad = joinProblem(state, content, input.target);
    if (bad) return { ok: false, error: bad };
    const squad = input.squad.length ? input.squad : (pledge?.squad ?? []);
    const leads = input.leads?.trim() || pledge?.leads || null;
    const until = { partsAt: input.parts_at, untilZone: input.until_zone ?? pledge?.untilZone ?? null, untilPlace: input.until_place, forHours: input.for_hours ?? pledge?.forHours ?? null, helps: input.helps };
    const leadBad = leadsProblem(state, content, input.target, leads);
    if (leadBad) return { ok: false, error: leadBad };
    const bond = askedBond(state, content, input.target, until);
    if (typeof bond === "string") return { ok: false, error: bond };
    // 약속할 때도 지금 합류와 같은 검사를 한다 (PT50 a: 간부를 데려올 사람으로 받았다가 나설 때 말없이 뺐다). 합류할 때 다시 본다
    const squadBad = squadAlongProblem(ctx, input.target, squad);
    if (squadBad) return { ok: false, error: squadBad };
    // 분대장이 따라나서면 분대원을 데려갈지 꼭 정한다 (12-384, 되돌린 유소진 판: 분대장만 붙이고 넘어갔다)
    const under = squad.length || input.alone?.trim() ? [] : squadUnder(ctx, input.target);
    if (under.length) {
      return {
        ok: false,
        error: `${josa(name, "은/는")} 분대장이다. 이 구역에 있는 그 사람의 분대원: ${under.map((id) => `${playerCalls(state, content, id)}(${id})`).join(", ")}. 이번 일의 성격과 처지(거점에 남을 사람, 위험)로 데려갈 사람을 squad에 1~3명 넣거나, 혼자 나서면 alone에 까닭 한 줄을 적는다 (시간은 흐르지 않았다).`,
      };
    }
    if (input.in_hours) {
      const at = state.time + input.in_hours * 60;
      store.append({ type: "companion_pledged", characterId: input.target, at, why, squad: [...squad], leads, untilZone: until.untilZone, forHours: until.forHours, alone: input.alone?.trim() || null });
      return {
        ok: true,
        resultText: `${josa(name, "은/는")} ${formatTime(at)}에 함께 나서기로 했다 (${why}${squad.length ? `, 데려올 사람 ${squad.map((m) => playerCalls(state, content, m)).join("·")}` : ""}). 그때가 되면 상태에 '약속해 둔 동행'으로 알리고, 그 사람이 있는 거점의 담 밖으로 나서거나 다른 구역으로 나서면 저절로 따라나선다. 하루가 넘도록 나서지 않으면 흐지부지된다 (벌점 없음).`,
        display: { type: "presence", npcName: `${name} · 약속`, action: "enter" },
        silent: true,
      };
    }
    const joined = joinAsked(ctx, input.target, why, bond, squad, leads, input.alone?.trim() || pledge?.alone || null);
    // 채비는 함께 나서기로 정한 자리에서 준다 (임무 채비처럼). 같은 구역 안의 장소까지 바래다주기면 주지 않는다
    const inBaseErrand = !!bond.until?.place && (bond.until.zone ?? state.playerZone) === state.playerZone;
    const kit = outingOutfitLine(ctx, !inBaseErrand);
    return { ok: true, resultText: kit ? `${joined}\n${kit}` : joined, display: { type: "presence", npcName: name, action: "enter" } };
  },
});

const leadTool = defineTool({
  name: "lead",
  description:
    "나선 무리를 누가 이끄는지 바꾼다 (12-380). 주인공이 앞장서겠다고 청해 이끌던 사람이 받아들였을 때(받아들일지는 처지·관계로 GM이 정한다), 또는 같은 계급 사이에서 이끄는 사람을 다시 정할 때. " +
    "이끄는 사람이 쓰러지거나 떠나면 시스템이 계급으로 다음 사람을 정하니 부르지 않는다",
  schema: z.strictObject({
    leader: z.string().describe("이끌 사람: 주인공이면 \"player\", 아니면 곁의 사람 동행 id"),
    why: z.string().min(1).max(80).describe("왜 그 사람이 이끄는지 한 줄"),
  }),
  run(input, ctx): ToolOutcome {
    const { store, content } = ctx;
    const state = store.getState();
    const by = input.leader === "player" ? state.playerId : input.leader;
    if (!canLead(state, content, by)) return { ok: false, error: `${input.leader}: 곁에서 함께 다니는 사람이 아니다 (이끌 수 있는 것은 주인공이나 곁의 사람 동행).` };
    if (by !== state.playerId && !knowsWayHere(state, content, by)) return { ok: false, error: `${josa(playerCalls(state, content, by), "은/는")} 이 근처 길을 몰라 이끌 수 없다. 주인공이 이끌거나 길을 아는 사람이 이끈다.` };
    if (leaderOf(state, content).id === by) return { ok: false, error: "이미 그 사람이 이끈다." };
    store.append({ type: "lead_set", by, why: input.why.trim() });
    const who = by === state.playerId ? "주인공" : playerCalls(state, content, by);
    return { ok: true, resultText: `이제 ${josa(who, "이/가")} 이끈다 (${input.why.trim()}). ${by === state.playerId ? "갈 곳은 플레이어가 정한다." : "갈 곳과 길은 그 사람이 정한다."} 넘겨받는 장면을 짧게 서술한다.`, display: { type: "presence", npcName: who, action: "enter" }, silent: true };
  },
});

/**
 * 약속해 둔 동행이 거점을 나설 때 따라나선다 (12-380, 유소진 판: "수색 나갈 때 따라가겠다"는 약속이 세션이 끊기자 사라졌다).
 * 약속한 때가 됐고, 나서기 전 그 사람이 같은 구역에 있었고, 함께 다닐 수 있으면. 돌려주는 줄 (없으면 null)
 */
export function pledgeJoinLines(ctx: ToolContext, before: GameState): string | null {
  const { store, content } = ctx;
  const now = store.getState();
  // 거점에서 다른 구역으로 나서거나, 거점의 담 밖으로 나설 때 (PT56 f·h, PT53 f, PT52 f: 담 밖 길로 나서자 따라붙지 않아 pair_up을 다시 불렀다)
  const leftZone = !!before.playerZone && now.playerZone !== before.playerZone && atOwnBase(before, content, before.playerZone);
  const leftWall = insideOwnBase(before, content) && !insideOwnBase(now, content);
  if (!leftZone && !leftWall) return null;
  const lines: string[] = [];
  for (const [id, p] of Object.entries(now.pledges ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const s = store.getState();
    if (s.time < p.at || !inZone(before, content, id) || joinProblem(s, content, id)) continue;
    const bond = askedBond(s, content, id, { untilZone: p.untilZone, forHours: p.forHours ?? (p.untilZone ? null : 24) });
    if (typeof bond === "string") continue;
    // 데려올 사람 가운데 지금 함께 나설 수 있는 사람만 (나서기 전 그 구역에 있던 사람). 못 온 사람은 알린다 (PT50 a)
    const squad = p.squad.filter((m) => inZone(before, content, m) && !joinProblem(s, content, m) && rankLevel(s, content, m) < rankLevel(s, content, id));
    const missing = p.squad.filter((m) => !squad.includes(m));
    lines.push(`약속해 둔 동행: ${joinAsked(ctx, id, p.why, bond, squad, p.leads, p.alone ?? null)}${missing.length ? `\n${missing.map((m) => josa(playerCalls(s, content, m), "은/는")).join(", ")} 오지 못했다 (까닭은 주인공이 알 수 없다. 지어내지 않는다).` : ""}`);
  }
  return lines.length ? lines.join("\n") : null;
}

/**
 * 무리 사람과 동행으로 나서면 임무가 아니어도 채비를 챙겨 준다 (12-383, 사용자 결정: 유소진 판에서 손전등을 받으려고 장부·창고를 돌았고,
 * GM이 "임무로 받을지" 간부 입으로 물었다). 거점 밖이고, 임무가 없고(임무는 받을 때 준다), 곁에 같은 무리 사람 동행이 있을 때.
 * 지니지 않은 것만 주니 되풀이해도 쌓이지 않는다 (issueOutfit). 준 것이 없으면 null
 */
/** 우리 거점의 담 안에 있는지 (담이 없는 거점이면 구역 안). 채비는 여기서 나설 때 준다 (PT52) */
export function insideOwnBase(state: GameState, content: ToolContext["content"]): boolean {
  return atOwnBase(state, content) && withinWalls(state, content);
}

export function outingOutfitLine(ctx: ToolContext, decided = false): string | null {
  const { store, content } = ctx;
  const state = store.getState();
  const me = state.characters[state.playerId];
  // decided: 함께 나서기로 정한 때 (pair_up). 거점 안이어도 그때 준다 (PT54: 임무 채비처럼 정한 자리에서)
  if (!me?.factionId || (!decided && insideOwnBase(state, content)) || activeMissionOf(state.missions, me.id)) return null;
  const mates = activeCompanions(state).filter((id) => {
    const c = state.characters[id];
    return !!c && c.factionId === me.factionId && !isCreature(content, c) && state.bonds?.[id]?.kind !== "prisoner";
  });
  return mates.length ? issueOutfit(ctx) : null;
}

/** 상태에 싣는 이끄는 사람·약속해 둔 동행 줄 (12-380) */
export function leadLines(state: GameState, content: ToolContext["content"]): string[] {
  const lines: string[] = [];
  const lead = leaderOf(state, content);
  if (lead.id !== state.playerId) {
    const name = playerCalls(state, content, lead.id);
    const outer = outerZonesForCard(npcOuterZones(state, content, lead.id), 12);
    const zoneName = (z: string) => content.locations[z]?.name ?? z;
    lines.push(
      `이끄는 사람: ${name} (${lead.id})${lead.why.trim() ? ` · ${lead.why}` : ""}. 갈 곳과 길은 이 사람이 자기가 아는 곳으로 정한다: 칸마다 "여기서 ○쪽으로 가면 ○○다, 따라와"처럼 앞장서고, ` +
        "주인공이 모르는 길이면 한 칸씩 간다 (구역은 move_to 한 번에 이웃 하나, 구역 안은 이 사람이 아는 장소로 place_to 한 칸씩). " +
        "플레이어에게는 갈림길·위험·따로 움직일지 같은 순간에만 묻는다. 플레이어가 잠깐 멈춰 뒤지자고 하는 등 제안하면 받을지는 이 사람이 처지(시간·위험·날씨·급한 일·관계)로 정한다. " +
        "주인공이 앞장서겠다고 청해 받아들이면 lead",
    );
    if (outer.length) {
      lines.push(
        `${josa(name, "이/가")} 아는 바깥 구역 (가까운 순. 이 밖은 모른다: 짐작으로만 말한다):\n${outer
          .map((o) => `  - ${zoneName(o.zone)} (${o.zone}) · ${o.hops === 1 ? "이웃" : `${o.hops}칸`}${o.hops > 1 ? ` · ${zoneName(o.via)} 지나서` : ""}${o.direction ? ` · ${o.hops === 1 ? "길이" : `${zoneName(o.via)} 길이`} ${o.direction}` : ""}${o.shops.length ? ` · 가게: ${o.shops.join(", ")}` : ""}`)
          .join("\n")}`,
      );
    } else lines.push(`${josa(name, "은/는")} 이 근처 바깥을 잘 모른다: 길을 물으면 짐작으로만 말한다.`);
  }
  for (const [id, p] of Object.entries(state.pledges ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const name = playerCalls(state, content, id);
    const along = p.squad.length ? `, 데려올 사람 ${p.squad.map((m) => playerCalls(state, content, m)).join("·")}` : "";
    if (state.time < p.at) {
      lines.push(`약속해 둔 동행: ${name} (${id}) · ${formatTime(p.at)}에 함께 나서기로 했다 (${p.why}${along}). 그 전에 나서면 따라오지 않는다 (약속은 남는다)`);
    } else if (joinProblem(state, content, id)) {
      lines.push(`약속해 둔 동행: ${josa(name, "은/는")} 약속한 때가 지났는데 나타나지 않는다 (까닭은 주인공이 알 수 없다. 지어내지 않는다)`);
    } else if (inZone(state, content, id)) {
      const untilArg = p.untilZone ? `, until_zone: "${p.untilZone}"` : p.forHours ? `, for_hours: ${p.forHours}` : "";
      lines.push(`약속해 둔 동행: 약속한 때가 됐다. ${josa(name, "이/가")} 함께 나서기로 했다 (${p.why}${along}). 거점의 담 밖으로 나서거나 다른 구역으로 나서면 저절로 따라나선다 (pair_up을 다시 부르지 않는다)`);
    } else {
      lines.push(`약속해 둔 동행: 약속한 때가 됐지만 ${josa(name, "은/는")} 이 구역에 없다. 그 사람이 있는 곳에서 만나야 함께 나선다`);
    }
  }
  return lines;
}

/** 역할의 시작 동행 (떠돌이의 가족 등). 세계를 만들 때와 새 캐릭터로 이어 갈 때 */
export function addStartCompanions(ctx: ToolContext, role: RoleContent | undefined): void {
  for (const sc of role?.start_companions ?? []) {
    const { store, content, rng } = ctx;
    const template = content.extras[sc.template];
    if (!template) continue;
    const state = store.getState();
    const id = `ex_${state.nextExtraNo}`;
    const usedNames = new Set(Object.values(state.characters).map((c) => c.name));
    const character = createExtraCharacter(content, template, { id, label: sc.label, zone: state.playerZone, time: state.time, usedNames, name: sc.name, age: sc.age, gender: sc.gender }, rng);
    store.append({ type: "extra_spawned", character });
    // 연고는 서로 이름을 안다
    if (templateKind(template) === "person") {
      store.append({ type: "name_learned", characterId: state.playerId, targetId: id });
      store.append({ type: "name_learned", characterId: id, targetId: state.playerId });
    }
    store.append({ type: "companion_joined", characterId: id, kind: sc.kind ?? (template.kind === "animal" ? "animal" : "kin") });
  }
}

const companionPart = defineTool({
  name: "companion_part",
  description:
    "동행과 잠시 떨어지거나 헤어진다 (기획서 7.9). 플레이어가 그렇게 하기로 했을 때만. how: wait 지금 자리에 남아 기다린다(그 자리에 다시 오면 저절로 합류), " +
    "errand 볼일을 보러 갔다가 hours 뒤 돌아온다, end 헤어진다(함께 다니는 이유가 끝난다). 함께 다니게 되는 것은 이야기의 결과로만 생긴다.",
  schema: z.strictObject({
    target: z.string().describe("동행의 id"),
    how: z.enum(["wait", "errand", "end"]),
    hours: z.number().int().min(1).max(72).nullable().describe("errand일 때 몇 시간 뒤 돌아오나. 아니면 null"),
  }),
  run(input, ctx): ToolOutcome {
    const { store, content } = ctx;
    const state = store.getState();
    const name = playerCalls(state, content, input.target);
    const apart = state.bonds?.[input.target]?.apart;
    if (input.how === "end" && apart) {
      store.append({ type: "companion_left", characterId: input.target, reason: "헤어졌다" });
      return { ok: true, resultText: `${josa(name, "과/와")}의 동행이 끝났다. 다시 만나도 함께 다니지 않는다.`, display: { type: "presence", npcName: name, action: "leave" } };
    }
    if (!activeCompanions(state).includes(input.target)) return { ok: false, error: "곁에 있는 동행이 아니다." };
    if (input.how === "end") {
      leaveScene(store, input.target, "헤어졌다");
      return { ok: true, resultText: `${josa(name, "은/는")} 더는 함께 다니지 않는다. 헤어지는 장면을 서술한다.`, display: { type: "presence", npcName: name, action: "leave" } };
    }
    if (!state.bonds?.[input.target]) {
      // 이전 세이브의 동행: 이유를 먼저 적어 둔다
      const bond = bondOf(state, content, input.target)!;
      store.append({ type: "companion_bond_changed", characterId: input.target, kind: bond.kind });
    }
    if (input.how === "wait") {
      if (!state.playerZone) return { ok: false, error: "기다릴 구역이 없다." };
      // 기다리는 장소도 적는다: 같은 구역 안에서 떠났다 돌아오면 합류한다 (PT14 떠돌이)
      const spot = currentPlace(state, content);
      store.append({ type: "companion_parted", characterId: input.target, zone: state.playerZone, until: null, place: spot?.id ?? null });
      const at = spot ? `${content.locations[state.playerZone]?.name ?? state.playerZone}의 ${spot.name}` : (content.locations[state.playerZone]?.name ?? state.playerZone);
      return {
        ok: true,
        resultText: `${josa(name, "은/는")} ${at}에 남아 기다린다. 이 자리를 떠났다가 이 자리로 다시 오면 합류한다. 그 전에 다시 데려가려면 npc_presence enter. 남겨 두는 장면을 서술한다.`,
        display: { type: "presence", npcName: `${name} · 기다림`, action: "leave" },
      };
    }
    if (!input.hours) return { ok: false, error: "errand에는 hours(몇 시간 뒤 돌아오나)가 필요하다." };
    const until = state.time + input.hours * 60;
    store.append({ type: "companion_parted", characterId: input.target, zone: null, until });
    return {
      ok: true,
      resultText: `${josa(name, "은/는")} 볼일을 보러 갔다. ${formatTime(until)}쯤 돌아온다. 그 사이 무엇을 하는지는 지어내지 않는다.`,
      display: { type: "presence", npcName: `${name} · 볼일`, action: "leave" },
    };
  },
});

const companionCrossroads = defineTool({
  name: "companion_crossroads",
  description:
    "갈림길(상태의 '갈림길')에서 플레이어의 뜻을 넘긴다. let_go: 보낸다. ask_stay: 붙잡는다 — 그 사람이 남고 싶어 하면 그대로 남고, " +
    "떠나고 싶어 하면 시스템이 판정한다 (move·stat: 설득에 쓰는 스킬과 능력). 결과는 시스템이 정한다.",
  schema: z.strictObject({
    target: z.string(),
    choice: z.enum(["let_go", "ask_stay"]),
    move: z.string().nullable().default(null).describe("ask_stay일 때 설득 스킬 id (예: 교섭). let_go면 null"),
    stat: z.string().nullable().default(null).describe("그 스킬의 능력 id. let_go면 null"),
  }),
  run(input, ctx): ToolOutcome {
    const { store, content } = ctx;
    const state = store.getState();
    const bond = state.bonds?.[input.target];
    if (!bond?.crossroads || !state.companions.includes(input.target)) return { ok: false, error: "갈림길에 선 동행이 아니다." };
    const name = playerCalls(state, content, input.target);
    if (input.choice === "let_go") {
      leaveScene(store, input.target, "보냈다");
      return { ok: true, resultText: `${josa(name, "을/를")} 보냈다. 헤어지는 장면을 서술한다.`, display: { type: "presence", npcName: name, action: "leave" } };
    }
    if (bond.crossroads.lean === "stay") {
      store.append({ type: "companion_bond_changed", characterId: input.target, kind: "kin" });
      return { ok: true, resultText: `${josa(name, "은/는")} 기다렸다는 듯 남는다. 이제 함께 다니는 사이다 (연고).`, display: { type: "presence", npcName: `${name} · 연고`, action: "enter" } };
    }
    if (!input.move || !input.stat) return { ok: false, error: "떠나려는 사람을 붙잡으려면 판정이 필요하다 (move, stat)." };
    const check = rollPlayerCheck({ move: input.move, stat: input.stat, difficulty: "normal", intent: `${josa(name, "을/를")} 붙잡는다` }, ctx, { stakes: stakesOf({ opponent: true }), target: input.target });
    if (!check.ok) return check;
    const lines = [`판정: ${CHECK_OUTCOME_LABELS[check.outcome]}`];
    if (check.outcome === "success") {
      store.append({ type: "companion_bond_changed", characterId: input.target, kind: "kin" });
      lines.push(`${josa(name, "은/는")} 마음을 바꿔 남기로 했다. 이제 함께 다니는 사이다 (연고).`);
    } else if (check.outcome === "partial") {
      store.append({ type: "companion_bond_changed", characterId: input.target, kind: "purpose", until: { at: state.time + EXTEND_MINUTES } });
      lines.push(`${josa(name, "은/는")} 조금만 더 함께 가겠다고 한다 (${formatTime(state.time + EXTEND_MINUTES)}까지). 그 뒤는 다시 갈림길이다.`);
    } else {
      leaveScene(store, input.target, "붙잡았지만 떠났다");
      lines.push(`${josa(name, "은/는")} 고개를 젓고 떠난다.`);
    }
    return { ok: true, resultText: lines.join("\n"), display: check.display };
  },
});

export const COMPANION_TOOLS = [companionPart, companionCrossroads, pairUp, leadTool] as const;

/** 떨어져 있는 동행은 기다리는 구역에서만 장면·배역에 나온다 */
export function isAwayCompanion(state: Pick<GameState, "bonds" | "playerZone">, id: string): boolean {
  const apart = state.bonds?.[id]?.apart;
  if (!apart) return false;
  return !(apart.zone && apart.zone === state.playerZone);
}

/** 동행이 떠나면 장면에서도 나간다 (플레이 테스트 11: 갈림길에서 "고개를 젓고 떠난다" 뒤에도, 믿지 않는다며 떠난 분대원도 장면에 남았다) */
function leaveScene(store: ToolContext["store"], id: string, reason: string) {
  store.append({ type: "companion_left", characterId: id, reason });
  if (store.getState().scene.present.includes(id)) store.append({ type: "npc_left", npcId: id });
}
