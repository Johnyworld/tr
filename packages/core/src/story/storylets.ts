import { neighbors } from "../sim/war.ts";
import { SAGA_TAG, sagaConditionMet, sagaMarked } from "../rules/saga.ts";
import { hostileFaction } from "../rules/home.ts";
import { partyZoneAt } from "../sim/parties.ts";
import { situationOf, storyFits } from "../rules/situation.ts";
import { ableNow } from "../rules/company.ts";
import { preferRested, resting } from "../rules/rest.ts";
import { heldOf, playerHeld, heldByOwn } from "../rules/held.ts";
import { disasterNear } from "../engine/disasters.ts";
import { agendaOf, agendaShowing } from "../engine/agenda.ts";
import { currentResolve, resolveTargetName, resolveText } from "../engine/resolve.ts";
import { closeTo, mournedBy, recentlyDeadComrade } from "../engine/legacy.ts";
import { incapacitatingSymptom} from "../scenario/scenario.ts";
import { standingInFaction } from "../game/politics.ts";
import { fameOf, stanceOf } from "../game/fame.ts";
import { baseInfestation, infestationOf } from "../game/infestation.ts";
import { roleOf } from "../game/state.ts";
import { attracted, loversOf, romanceCast } from "../engine/romance.ts";
import { tiesOf } from "../game/ties.ts";
import { activeCompanions, bondOf, carriedCount, companionKnows } from "../game/companions.ts";
import { kindOf } from "../game/kinds.ts";
import { isAwayCompanion } from "../engine/companionTools.ts";
import { factionPolicy } from "../sim/war.ts";
import { disposition } from "../sim/war.ts";
import type { Content, StoryletChoice, StoryletContent } from "../content/schemas.ts";
import { hasMet, playerCalls } from "../game/acquaintance.ts";
import type { Character } from "../game/character.ts";
import type { GameState } from "../game/state.ts";
import { activeMissionOf, atMissionPlace, commanderOf, idleDays } from "../game/missions.ts";
import { NEUTRAL_RELATION } from "../game/reputation.ts";
import { dayOf, MINUTES_PER_DAY, segmentOf, type GameTime } from "../rules/time.ts";
import type { Rng } from "../rng.ts";
import { offerDue, offeredPost } from "../rules/admission.ts";
import { harmTrack } from "../scenario/scenario.ts";
import { daysOfStock } from "../sim/war.ts";
import { fill, josa, type JosaPair } from "../text.ts";
import { seasonAt } from "../sim/season.ts";
import { careerStep, occupationOf, occupationTag } from "../game/occupation.ts";
import { ownedBy } from "../rules/home.ts";
import { learned } from "../rules/skill.ts";
import {storyPlaceFits, storyPlaces, storyPlacesFit, fireLitHere } from "../rules/place.ts";
import { castHere, inZone, nearby, routineAway, storyIndoor, whereIs } from "../rules/place.ts";
import { ownOffense } from "../rules/consequence.ts";
import { bedsideGapPassed, inCrisis, isMust, isThreat, pacingBlocks, storyText, storyTier, STORY_TIERS, storySlotFloor, threatTags, urgentAllowed } from "../rules/storySlot.ts";
import { keepsAway, sparesPlayer } from "../rules/crossed.ts";
import { choiceShown } from "../rules/lens.ts";
export { inCrisis, isThreat, pacingBlocks, storyletGapMinutes, threatTags, urgentAllowed } from "../rules/storySlot.ts";

/**
 * 스토리렛 엔진 (기획서 10.3). 조건과 배역은 코드가 판정한다.
 * - 고정 스토리렛: 특정 인물·사건에 묶인 이야기 (repeatable: false)
 * - 템플릿 스토리렛: 배역과 자리({zone}, {scarce})를 세계 상태에서 채워 반복된다 (repeatable: true)
 * AI는 상황을 연출하고, 플레이어가 고른 선택지만 알린다. 효과는 콘텐츠가 정한 것만 코드가 적용한다.
 */

type CastRole = StoryletContent["cast"][string];

/** 배역의 무리 조건 (faction). other: 주인공의 무리가 아닌 사람 (떠돌이에게는 같은 무리가 없으니 누구나) */
function factionFits(state: GameState, role: CastRole, c: Character): boolean {
  const player = state.characters[state.playerId]!;
  if (!role.faction) return true;
  if (role.faction === "other") return !player.factionId || c.factionId !== player.factionId;
  const want = role.faction === "own" ? player.factionId : role.faction === "zone_owner" ? (state.playerZone && state.zones[state.playerZone]?.owner) || "-" : role.faction === "captor" ? (heldOf(player)?.by ?? "-") : role.faction;
  return c.factionId === want;
}

/** 이 배역에 맞는 살아 있는 NPC들 (id 순) */
/** 이 사람이 지금 있을 곳 (엑스트라는 머무는 구역, 이름 있는 인물은 일과, 갇힌 사람은 감옥). 플레이 테스트 12: 연애 배역의 here가 이름 있는 인물을 늘 여기 있다고 봤다 */
function zoneNow(state: GameState, content: Content, id: string): string | null {
  // 인물은 어디에 (공통 규칙 15)
  return whereIs(state, content, id)?.zone ?? null;
}

/**
 * 분대 명령으로 밖에 나간 사람인가: 구역을 정해 보낸 일(수색·정찰·호위 등)만. 거점 안 보초·쉬기는 그 자리에 있으니 배역에 남는다
 * (12-306, PT28 분대장: 쉬거나 보초 서는 분대원까지 빠져 시나리오 이야기가 0편)
 */
function sentOnOrder(state: GameState, content: Content, id: string): boolean {
  const order = state.squadOrders?.[id];
  if (!order) return false;
  return !!content.scenario.command?.squad_tasks.find((t) => t.id === order.task)?.needs_zone;
}

export function castCandidates(state: GameState, content: Content, role: CastRole, picked: Record<string, string> = {}): string[] {
  const player = state.characters[state.playerId];
  if (!player) return [];
  const commander = commanderOf(state, content);
  const known = new Set(state.known[state.playerId] ?? []);
  if (role.companion) {
    const want = role.companion;
    return activeCompanions(state)
      .filter((id) => {
        const bond = bondOf(state, content, id);
        const template = state.characters[id]?.extra?.template;
        return (!want.kinds || (bond && want.kinds.includes(bond.kind))) && (!want.templates || (template && want.templates.includes(template)));
      })
      .filter((id) => !role.ids || role.ids.includes(id))
      // 몸 조건도 동행에게 건다 (C3, 플레이 테스트 10: 감염 없는 누렁이가 "열이 오르는 사람"이 됐다)
      .filter((id) => !role.condition || bodyMatches(content, state.characters[id]?.conditions[role.condition.track], role.condition))
      .sort();
  }
  return Object.values(state.characters)
    // 이름 없는 인물은 자란 사람만, 다만 위협 배역은 이 구역의 이름 없는 인물도 (12-60)
    .filter((c) => c.id !== state.playerId && !c.dead && !c.away && (content.npcs[c.id] || c.profile || (role.menace && c.extra?.zone === state.playerZone)) && !sentOnOrder(state, content, c.id) && !isAwayCompanion(state, c.id))
    // 찾는 가족은 가족 이야기에서만 나온다 (플레이 테스트 11: 연애 이야기가 찾던 남편을 데려와 튜토리얼이 끝났다)
    .filter((c) => !state.family.includes(c.id) || !!role.ids?.includes(c.id))
    // 그 배역과 이어진 사람 (기획서 7.10: 적의 가족을 만나는 이야기)
    .filter((c) => !role.tie || tiesOf(state, content, picked[role.tie.of] ?? "").some((t) => t.other === c.id && (!role.tie!.kinds || role.tie!.kinds.includes(t.kind))))
    .filter((c) => !role.tie?.cross || c.factionId !== state.characters[picked[role.tie.of] ?? ""]?.factionId)
    // 포로는 captive: true인 배역만, 그리고 그 구역에서만 (갇힌 곳에서 마주친다). 장면에 들이는 배역이면 같은 장소에 있을 때만
    // (PT23 분대장: 수용소에 갇힌 포로의 이야기가 막사에서 열려 포로가 막사에 남았다)
    .filter((c) => (role.captive_anywhere ? !!heldOf(c) : role.captive ? !!heldOf(c) && heldOf(c)!.zone === state.playerZone && (role.enter === false || nearby(state, content, c.id)) : !heldOf(c)))
    .filter((c) => !role.condition || bodyMatches(content, c.conditions[role.condition.track], role.condition))
    .filter((c) => !role.ids || role.ids.includes(c.id))
    .filter((c) => !role.stance || stanceOf(state, content, c.id) === role.stance)
    .filter((c) => !role.vendetta || (state.vendettas ?? []).some((v) => v.avenger === c.id))
    .filter((c) => !role.mourner || mournedBy(state, content, c.id).length > 0)
    .filter((c) => !role.resolve_target || currentResolve(state)?.target === c.id)
    .filter((c) => !role.saga_marked || sagaMarked(state, content) === c.id)
    .filter((c) => !role.agenda_half || agendaShowing(content, state, c.id))
    // here: 지금 이 구역에 있는 사람만 (장면에 있거나, 함께 다니거나, 있을 곳이 여기) (장면에 있거나, 함께 다니거나, 있을 곳이 여기)
    .filter(
      (c) =>
        !role.here ||
        state.scene.present.includes(c.id) ||
        state.companions.includes(c.id) ||
        // 같은 구역이고 같은 장소일 만한 사람 (공통 규칙 15: 교무실에 있을 사람이 막사의 이야기에 뽑히지 않게)
        nearby(state, content, c.id),
    )
    .filter((c) => !role.bereaved || ((dead) => !!dead && closeTo(state, content, dead, c.id))(recentlyDeadComrade(state, content)))
    .filter((c) => !role.commander || c.id === commander)
    .filter((c) => factionFits(state, role, c))
    .filter((c) => !role.ranks || role.ranks.includes(c.rank))
    // 성적 위협을 가진 사람: 수위가 켜져 있고, 그 사람이 주인공에게 끌릴 때만 (12-59)
    .filter((c) => !role.menace || (!!c.menace && role.menace.includes(c.menace) && !!state.options?.mature && attracted(state, content, c.id, state.playerId)))
    .filter((c) => !role.occupations || role.occupations.some((o) => (o === "same" ? player.occupation?.id : o) === c.occupation?.id && !!c.occupation))
    .filter((c) => !role.known || known.has(c.id))
    .filter((c) => role.trust_gte === undefined || (state.relations[c.id]?.[state.playerId] ?? NEUTRAL_RELATION).trust >= role.trust_gte)
    .filter((c) => role.trust_lte === undefined || (state.relations[c.id]?.[state.playerId] ?? NEUTRAL_RELATION).trust <= role.trust_lte)
    .filter((c) => role.affection_lte === undefined || (state.relations[c.id]?.[state.playerId] ?? NEUTRAL_RELATION).affection <= role.affection_lte)
    .filter((c) => !role.not_companion || !state.companions.includes(c.id))
    .filter((c) => !role.not_squad || !squadIds(state, content).includes(c.id))
    .filter((c) => !role.adult || isAdult(content, c))
    .filter((c) => role.age_lte === undefined || (c.age !== null && c.age !== undefined && c.age <= role.age_lte))
    .filter((c) => !role.blackmailed || (state.blackmails ?? []).some((b) => b.npcId === c.id && b.by === state.playerId && b.grudge))
    .filter((c) => role.distrusted_gte === undefined || standingInFaction(state, content, c.id).distrust >= role.distrusted_gte)
    // 전쟁이 아닌데 원수인 사람은 곁에 두지 않는다 (공통 규칙 20). 사람을 정해 둔 배역·갇힌 사람 배역은 그 사람의 이야기라 그대로
    .filter((c) => !!role.ids || !!role.captive || !!role.captive_anywhere || !keepsAway(state, content, c.id))
    .map((c) => c.id)
    .sort();
}

/** 주인공의 분대원·같은 분대 (진급해서 꾸린 분대, 역할의 squad·squad_mates) */
function squadIds(state: GameState, content: Content): string[] {
  const role = roleOf(content, state);
  return [...(state.squad ?? []), ...(role?.squad ?? []), ...(role?.squad_mates ?? [])];
}

/** 몸 상태 조건: 단계 순서로 at_least 이상, at_most 이하 */
function bodyMatches(content: Content, level: string | undefined, cond: { track: string; at_least?: string; at_most?: string }): boolean {
  const levels = content.scenario.condition_tracks.find((t) => t.id === cond.track)?.levels ?? [];
  const at = Math.max(0, levels.findIndex((l) => l.id === level));
  const idx = (id: string | undefined) => (id ? levels.findIndex((l) => l.id === id) : -1);
  if (cond.at_least && at < idx(cond.at_least)) return false;
  if (cond.at_most && idx(cond.at_most) >= 0 && at > idx(cond.at_most)) return false;
  return true;
}

/** 배경 배역의 후보 (기획서 12.6) */
function backgroundCast(state: GameState, content: Content, kind: "enemy" | "enemy_member" | "kin" | "sought" | "creditor" | "deserted" | "family"): string[] {
  const out: string[] = [];
  // 찾는 가족 (역할의 family, 튜토리얼)
  if (kind === "family") return [...state.family].sort();
  const membersOf = (f: string) => Object.values(state.characters).filter((c) => c.factionId === f && c.id !== state.playerId).map((c) => c.id);
  for (const { part, characterId } of state.background) {
    if (kind === "creditor" && part.kind === "debt") out.push(...membersOf(part.faction));
    if (kind === "deserted" && part.kind === "deserter") out.push(...membersOf(part.faction));
    if (kind === "enemy") {
      if (part.kind === "enemy" && content.npcs[part.target]) out.push(part.target);
      if (part.kind === "loss" && part.by && content.npcs[part.by]) out.push(part.by);
    }
    if (kind === "enemy_member") {
      // 원수가 인물이면 그 사람의 무리 (원수 본인은 빼고)
      const who = part.kind === "enemy" ? part.target : part.kind === "loss" ? part.by : null;
      const f = who && content.factions[who] ? who : who ? content.npcs[who]?.faction : null;
      if (f && content.factions[f]) out.push(...membersOf(f).filter((id) => id !== who));
    }
    if (kind === "kin" && part.kind === "kin_alive" && characterId) out.push(characterId);
    if (kind === "sought" && part.kind === "seeking" && characterId) out.push(characterId);
  }
  return [...new Set(out)].sort();
}

/** 엑스트라로 채울 배역의 자리표시 (발동하면 만든 인물 id로 바뀐다) */
export const EXTRA_CAST_PREFIX = "@extra:";

/**
 * 이야기를 열 때의 배역: 골라 뽑다가 막히면(앞 배역이 뒷 배역의 하나뿐인 후보를 가져감) 차례대로 다시 고른다.
 * 그래도 못 채우면 null: 부르는 곳은 이야기를 열지 않는다 (PT48 c: 배역 없이 "{pious:이/가}"가 열렸다)
 */
export function castOrFirst(state: GameState, content: Content, storylet: StoryletContent, rng: Rng | null): Record<string, string> | null {
  return pickCast(state, content, storylet, rng) ?? pickCast(state, content, storylet, null);
}

/** 배역을 고른다. 한 사람이 두 배역을 맡지 않는다. 채울 수 없으면 null */
export function pickCast(state: GameState, content: Content, storylet: StoryletContent, rng: Rng | null, at: number = state.time): Record<string, string> | null {
  const cast: Record<string, string> = {};
  // 성인 주제 이야기는 배역도 모두 성인이어야 한다 (12-57)
  const adultOk = (id: string) => !isMature(content, storylet) || isAdult(content, state.characters[id]);
  const used = new Set<string>(Object.keys(state.characters).filter((id) => !adultOk(id)));
  for (const [key, role] of Object.entries(storylet.cast)) {
    // 이름 없는 인물 배역은 발동할 때 만든다 (storyletTools). 그때까지는 자리표시
    if (role.background) {
      const options = backgroundCast(state, content, role.background).filter((id) => {
        const c = state.characters[id];
        const here = state.companions.includes(id) || state.scene.present.includes(id) || (c?.extra ? c.extra.zone === state.playerZone : true);
        return c && !c.dead && !c.away && !heldOf(c) && !used.has(id) && (!role.here || here);
      });
      if (options.length === 0) {
        if (role.optional) continue;
        return null;
      }
      const id = rng ? options[Math.floor(rng() * options.length)]! : options[0]!;
      cast[key] = id;
      used.add(id);
      continue;
    }
    if (role.romance) {
      // 연애 배역은 늘 지금 곁에 있을 사람만 (플레이 테스트 13: "눈이 마주친 순간"이 두 구역 떨어진 진료소에 친구를 데려왔다)
      const options = romanceCast(state, content, role.romance).filter((id) => !used.has(id) && factionFits(state, role, state.characters[id]!) && (!role.condition || bodyMatches(content, state.characters[id]?.conditions[role.condition.track], role.condition)) && (state.scene.present.includes(id) || state.companions.includes(id) || zoneNow(state, content, id) === state.playerZone));
      if (options.length === 0) {
        if (role.optional) continue;
        return null;
      }
      const id = rng ? options[Math.floor(rng() * options.length)]! : options[0]!;
      cast[key] = id;
      used.add(id);
      continue;
    }
    if (role.recall) {
      const id = state.keptExtras[role.recall];
      const c = id ? state.characters[id] : undefined;
      // here: 지금 이 구역에 있는 사람만 (그 자리에 남겨 둔 사람, 12-54)
      const away = !!c?.extra && role.here && c.extra.zone !== state.playerZone && !state.companions.includes(id ?? "");
      if (!id || !c || c.dead || c.away || heldOf(c) || used.has(id) || away) {
        if (role.optional) continue;
        return null;
      }
      cast[key] = id;
      used.add(id);
      continue;
    }
    if (role.extra) {
      // 틀의 가장 어린 나이가 성인이 아니면 성인 주제 이야기에 쓰지 않는다
      const t = content.extras[role.extra];
      if (isMature(content, storylet) && (!t || t.age[0] < adultAge(content))) {
        if (role.optional) continue;
        return null;
      }
      cast[key] = `${EXTRA_CAST_PREFIX}${role.extra}`;
      continue;
    }
    // 장면에 들어오는 배역에서 일과상 구역 밖에 나가 있는 사람은 뺀다 (PT20 졸병: 낮에 왕복 나간 사람이 초소 이야기에 들어왔다, 공통 규칙 15 routineAway).
    // 부르는 이야기(summons)는 주인공이 그 사람에게 가므로, 사람을 정해 둔 배역(ids: 오가는 심부름꾼 등)은 글이 그 사람을 부르므로 거르지 않는다
    // 장면에 들어오는 배역은 지금 그 자리에 있을 사람만 (공통 규칙 15 castHere, 12-292). 문병(bedside)은 찾아오는 이야기다.
    // 사람을 정해 둔 배역(ids)도 자리 규칙을 탄다: 다른 구역에서는 끌어오지 않는다 (12-293, PT25 섬·튜토리얼·졸병).
    // 거르지 않는 것: 부르는 이야기(summons, 주인공이 그 사람에게 간다), 꼭 열려야 하는 이야기(essential, 시나리오 줄기), 갇힌 사람 배역
    const placed = role.enter && !storylet.when.summons && !role.captive && !storylet.essential;
    // 사람을 정해 둔 배역(ids)은 그 사람의 이야기다: 같은 구역이면 찾아온다 (같은 장소로만 좁히면 인물 줄기가 거의 안 열린다)
    const comes: boolean | "afar" | "zone" = role.afar ? "afar" : role.comes || storylet.bedside ? true : role.ids ? "zone" : false;
    const all = castCandidates(state, content, role, cast).filter(
      (id) =>
        !used.has(id) &&
        (!role.enter || !!role.ids || !!storylet.when.summons || state.scene.present.includes(id) || !routineAway(state, content, id)) &&
        (!placed || castHere(state, content, id, comes, ableNow(state, content, id), at)) &&
        // 찾아오는 배역은 지금 곁에 없던 사람이다 (12-293, PT25 분대장: "흙투성이 신발로 들어와"에 내내 곁에 누워 있던 동행이 뽑혔다)
        (!role.comes || (!state.scene.present.includes(id) && !state.companions.includes(id))) &&
        // 전쟁 중이어도 각별한 사람은 먼저 치지 않는다: 위협 이야기의 배역으로 뽑지 않는다 (공통 규칙 20)
        !(isThreat(content, storylet) && sparesPlayer(state, content, id)),
    );
    if (all.length === 0) {
      if (role.optional) continue; // 있으면 쓰는 배역: 비워 둔다
      return null;
    }
    // 지금 장소에 있는(있을) 사람이 후보에 있으면 그중에서 (12-253, PT15 섬: 그물 창고의 사람이 부두 이야기에 끌려왔다)
    const near = all.filter((id) => state.scene.present.includes(id) || state.companions.includes(id) || nearby(state, content, id));
    // 같은 장소가 없으면 같은 구역 사람 먼저 (PT20 졸병: 초소 이야기에 거점 창고 경비가 끌려왔다)
    const zone = near.length ? near : all.filter((id) => inZone(state, content, id));
    // 최근에 배역으로 나온 사람은 다른 후보가 있으면 쉰다 (공통 규칙 5, 플레이 테스트 13: 윤해솔이 사흘에 네 이야기)
    const options = preferRested(zone.length ? zone : all, (id) => resting(content, "cast", state.castUsedAt?.[id], state.time));
    const id = rng ? options[Math.floor(rng() * options.length)]! : options[0]!;
    cast[key] = id;
    used.add(id);
  }
  return cast;
}

/** 성인 주제 이야기인지 (12-57) */
export function isMature(content: Content, storylet: StoryletContent): boolean {
  const tag = content.scenario.content_rating?.tag;
  return !!tag && storylet.tags.includes(tag);
}

export function adultAge(content: Content): number {
  return content.scenario.content_rating?.adult_age ?? 18;
}

/** 성인인지: 나이를 모르면 성인이 아닌 것으로 본다 */
export function isAdult(content: Content, c: { age: number | null } | undefined): boolean {
  return !!c && c.age !== null && c.age !== undefined && c.age >= adultAge(content);
}

/** 조건(when)이 지금(at) 맞는지 */
export function conditionsMet(state: GameState, content: Content, storylet: StoryletContent, at: GameTime): boolean {
  const w = storylet.when;
  const player = state.characters[state.playerId];
  if (!player || player.dead) return false;
  // 성인 주제: 세계의 수위가 켜져 있고 주인공이 성인일 때만 (12-57)
  if (isMature(content, storylet) && (!state.options?.mature || !isAdult(content, player))) return false;
  // 외딴곳에서는 그곳을 직접 적은 공통 이야기만 (기획서 9.12). 그 외딴곳 무리만 받는 이야기(factions가 그 땅 주인뿐)도 그곳 이야기다
  // (PT21 섬: 여울섬 규율 회의 disc_y_council이 factions: [faction_y]인데 zones가 없어 섬에서 열리지 않았다)
  const here = state.playerZone ? content.locations[state.playerZone] : undefined;
  const islanders = !!here?.owner && !!w.factions?.length && w.factions.every((f) => f === here.owner);
  if (here?.isolated && storylet.tags.includes(WORLD_TAG) && !w.zones?.includes(here.id) && !islanders && !w.admission) return false;
  const own = state.factions[player.factionId];
  if (w.ranks && !w.ranks.includes(player.rank)) return false;
  // 다짐을 건네는 이야기는 다짐이 없을 때만 (12-199: 품은 다짐은 덮어쓰지 않는다)
  // 큰 이야기의 이야기·꼭 열리는 이야기는 막지 않는다: 다짐을 건네는 선택지만 빠진다 (PT44 의무병: 4막 첫 이야기가 시작 다짐 때문에 영영 안 열렸다)
  if (offersResolve(storylet) && currentResolve(state) && !storylet.essential && !storylet.tags.includes(SAGA_TAG)) return false;
  if (usesScarce(storylet)) {
    const scarce = scarcestOf(state, content);
    if (!scarce || scarce.days > SCARCE_DAYS) return false;
  }
  if (w.segments && !w.segments.includes(segmentOf(at))) return false;
  if (w.seasons && !w.seasons.includes(seasonAt(content.scenario, at)?.id ?? "")) return false;
  if (w.weather && !w.weather.includes(state.weather?.id ?? "")) return false;
  if (w.day_gte !== undefined && dayOf(at) < w.day_gte) return false;
  if (w.day_lte !== undefined && dayOf(at) > w.day_lte) return false;
  if (w.merit_gte !== undefined && player.merit < w.merit_gte) return false;
  if (w.level_gte !== undefined && player.level < w.level_gte) return false;
  if (w.factions && !w.factions.includes(player.factionId || "none")) return false;
  if (w.has_lover !== undefined && (loversOf(state, content, player.id).length > 0) !== w.has_lover) return false;
  if (w.captors && (!heldOf(player) || !w.captors.includes(heldOf(player)!.by))) return false;
  // 갇힌 동안의 이야기는 적에게 붙잡혔을 때만: 우리 무리의 벌로 갇혔으면 열지 않는다 (12-261, PT16 졸병: "우리 무리에 내가 여기 있다고 전해 달라")
  if (w.captors && heldByOwn(state)) return false;
  if (w.captive_days_gte !== undefined && (!heldOf(player) || at - (heldOf(player)!.since ?? at) < w.captive_days_gte * MINUTES_PER_DAY)) return false;
  if (w.in_faction !== undefined && !!player.factionId !== w.in_faction) return false;
  if (w.own_people_captive !== undefined) {
    const any = !!player.factionId && Object.values(state.characters).some((c) => c.id !== player.id && !c.dead && c.factionId === player.factionId && heldOf(c) && heldOf(c)!.by !== player.factionId);
    if (any !== w.own_people_captive) return false;
  }
  if (w.occupations && !w.occupations.includes(player.occupation?.id ?? "none")) return false;
  if (w.occupations_not && w.occupations_not.includes(player.occupation?.id ?? "none")) return false;
  if (w.road_touches && (!state.lastRoute || !w.road_touches.some((z) => z === state.lastRoute!.from || z === state.lastRoute!.to))) return false;
  if (w.road_danger_gte !== undefined && routeDanger(content, state) < w.road_danger_gte) return false;
  if (w.road_danger_lte !== undefined && (!state.lastRoute || routeDanger(content, state) > w.road_danger_lte)) return false;
  if (w.companion_trick && !companionKnows(state, content, w.companion_trick)) return false;
  if (w.animal_companion !== undefined && activeCompanions(state).some((id) => kindOf(content, state.characters[id]) === "animal") !== w.animal_companion) return false;
  if (w.facility_here && !(state.playerZone && (state.facilities?.[state.playerZone] ?? []).includes(w.facility_here))) return false;
  if (w.campfire !== undefined && fireLitHere(state, at) !== w.campfire) return false;
  if (w.camp_danger_gte !== undefined || w.camp_danger_lte !== undefined) {
    const zone = state.playerZone;
    const danger = zone ? Math.max(content.locations[zone]?.danger ?? 0, infestationOf(content, state, zone)) : 0;
    if ((w.camp_danger_gte !== undefined && danger < w.camp_danger_gte) || (w.camp_danger_lte !== undefined && danger > w.camp_danger_lte)) return false;
  }
  // camp_watched는 야영의 이야기를 고를 때 본다 (engine/camp.ts): 상태가 아니라 지금 하는 일에서 정해진다
  if (w.occupation_step_gte !== undefined) {
    const occ = occupationOf(content, player);
    if (!occ || careerStep(content, player) < w.occupation_step_gte) return false;
  }
  if (w.owners) {
    const owner = state.playerZone ? state.zones[state.playerZone]?.owner : null;
    if (!owner || !w.owners.includes(owner)) return false;
  }
  // 지금 구역의 주인이 이 무리 중 하나가 아닐 때 (주인 없음은 통과). 발전소 목장: 붉은연합 땅이 돼도 남는다 (docs/cannibal-plan.md 2, 사용자 결정)
  if (w.owners_not) {
    const owner = state.playerZone ? state.zones[state.playerZone]?.owner : null;
    if (owner && w.owners_not.includes(owner)) return false;
  }
  if (w.zone_owner) {
    const owner = state.playerZone ? (state.zones[state.playerZone]?.owner ?? null) : null;
    const kind = owner === null ? "none" : owner === player.factionId ? "own" : "other";
    if (!w.zone_owner.includes(kind)) return false;
  }
  const debtOf = (f: string) => player.debts[f === "own" ? player.factionId : f] ?? 0;
  for (const [f, n] of Object.entries(w.debt_gte ?? {})) if (debtOf(f) < n) return false;
  for (const [f, n] of Object.entries(w.debt_lte ?? {})) if (debtOf(f) > n) return false;
  for (const d of w.dispositions ?? []) {
    const id = (x: string) =>
      x === "own" ? player.factionId : x === "captor" ? (heldOf(player)?.by ?? "") : x === "zone_owner" ? ((state.playerZone && state.zones[state.playerZone]?.owner) || "") : x;
    if (!id(d.from) || !id(d.to)) return false;
    const v = disposition(content, id(d.from), id(d.to), state);
    if ((d.gte !== undefined && v < d.gte) || (d.lte !== undefined && v > d.lte)) return false;
  }
  if (w.zones && (!state.playerZone || !w.zones.includes(state.playerZone))) return false;
  if (w.zones_none && state.playerZone && w.zones_none.includes(state.playerZone)) return false;
  const doing = state.lastActivity ?? "brief";
  if (w.activities && !w.activities.includes(doing as never)) return false;
  if (w.activities_none?.includes(doing as never)) return false;
  // 지붕 아래·바깥 (공통 규칙 15): 실내 거처에서 모닥불 이야기가, 정문 밖에서 약제실 이야기가 열리지 않게.
  // 장소가 있는 구역에 막 들어선 자리는 바깥이다. 글이 실내 장소 하나를 말하면 그리로 데려간다 (B①)
  const indoor = storyIndoor(w);
  if (indoor !== undefined && !storyPlaceFits(state, content, indoor, { ...w, indoor }, storyText(storylet))) return false;
  // 규율 회의 (12-257, 공통 규칙 3)
  if (w.own_offense && !ownOffense(state, content, at)) return false;
  // 받아들임 (12-308, 공통 규칙 22): 손님으로 든 무리의 거점에서, 면담 시각이 지나 시간대 안일 때만
  if (w.admission && !offerDue(state, content, at, w.admission === "overdue" ? MINUTES_PER_DAY : 0)) return false;
  if (w.after_storylet) {
    const last = state.storyletLog[w.after_storylet.id]?.lastFiredAt;
    if (last === undefined || at - last < w.after_storylet.hours * 60) return false;
  }
  // 이야기가 말하는 장소와 지금 장소가 다르면 열지 않는다 (12-251)
  // 큰 이야기의 이야기는 글의 낱말로 자리를 묶지 않는다: 구역·장소 종류·장소 id로만 (PT44 약탈조원: 「배수로의 사람」이 "배수로" 때문에 담 밖 배수로에서만 열렸다)
  if (!storyPlacesFit(state, content, w, storylet.tags.includes(SAGA_TAG) && !w.summons ? "" : storyText(storylet), !!w.summons, indoor)) return false;
  if (w.companions_lte !== undefined && state.companions.length > w.companions_lte) return false;
  if (w.companions_gte !== undefined && state.companions.length < w.companions_gte) return false;
  if (w.own_territory !== undefined) {
    const mine = !!state.playerZone && ownedBy(state, state.playerZone, player.factionId);
    if (mine !== w.own_territory) return false;
  }
  if (!itemFlagsMet(state, w)) return false;
  for (const [id, n] of Object.entries(w.clock_gte ?? {})) if ((state.clocks[id]?.filled ?? -Infinity) < n) return false;
  for (const [id, n] of Object.entries(w.clock_lte ?? {})) if ((state.clocks[id]?.filled ?? Infinity) > n) return false;
  if (w.own_morale_lte !== undefined && (!own || own.morale > w.own_morale_lte)) return false;
  if (w.zone_infested_gte !== undefined && (!state.playerZone || infestationOf(content, state, state.playerZone) < w.zone_infested_gte)) return false;
  if (w.own_distrust_gte !== undefined || w.own_trust_gte !== undefined) {
    const standing = standingInFaction(state, content, player.id);
    if (w.own_distrust_gte !== undefined && standing.distrust < w.own_distrust_gte) return false;
    if (w.own_trust_gte !== undefined && standing.trust < w.own_trust_gte) return false;
  }
  if (w.fame_gte !== undefined && fameOf(state, content).tier < w.fame_gte) return false;
  if (w.zone_overrun !== undefined) {
    const over = !!state.playerZone && infestationOf(content, state, state.playerZone) > baseInfestation(content, state.playerZone);
    if (over !== w.zone_overrun) return false;
  }
  if (w.disaster) {
    const d = state.disaster;
    if (!d || d.phase !== w.disaster.phase || (w.disaster.kinds && !w.disaster.kinds.includes(d.kind)) || !disasterNear(content, state, d)) return false;
  }
  if (w.resolve) {
    const r = currentResolve(state);
    if (!r) return false;
    const stage = r.stage ?? 0;
    if (w.resolve.kinds && !w.resolve.kinds.includes(r.kind)) return false;
    if (w.resolve.stage !== undefined && stage !== w.resolve.stage) return false;
    if (w.resolve.stage_gte !== undefined && stage < w.resolve.stage_gte) return false;
    if (w.resolve.stage_lte !== undefined && stage > w.resolve.stage_lte) return false;
    if (w.resolve.near_target !== undefined) {
      const here = state.playerZone;
      // 대상이 사람이면 그 사람이 지금 있는 구역으로 (PT31 졸병: "먼발치"에서 거점에 있는 원수가 초소 앞을 지나갔다)
      const targetZone = r.target && state.characters[r.target] ? (whereIs(state, content, r.target, at)?.zone ?? null) : r.target;
      const near = !!here && !!targetZone && (here === targetZone || neighbors(content, here).includes(targetZone));
      if (near !== w.resolve.near_target) return false;
    }
  }
  // 큰 이야기 (공통 규칙 24)
  if (w.saga && !sagaConditionMet(state, content, w.saga)) return false;
  if (w.bounty !== undefined && (state.bounties ?? []).length > 0 !== w.bounty) return false;
  if (w.funeral !== undefined && !!recentlyDeadComrade(state, content, at) !== w.funeral) return false;
  if (w.predecessor_here) {
    const want = w.predecessor_here === "grave";
    const found = state.remains.some((r) => r.zone === state.playerZone && (r.buriedAt !== null) === want && state.chronicle.some((c) => c.characterId === r.of));
    if (!found) return false;
  }
  if (w.zone_noise_gte !== undefined) {
    const noise = state.playerZone ? state.zoneNoise?.[state.playerZone] : undefined;
    if (!noise || noise.day !== dayOf(at) || noise.level < w.zone_noise_gte) return false;
  }
  if (w.own_policy) {
    if (!own) return false;
    const now = new Map(factionPolicy(content, own).map(({ topic, option }) => [topic.id, option.id]));
    for (const [topic, options] of Object.entries(w.own_policy)) if (!options.includes(now.get(topic) ?? "")) return false;
  }
  if (w.own_food_days_lte !== undefined) {
    const resource = content.scenario.war?.ration.resource;
    if (!own || !resource || daysOfStock(content, own, resource) > w.own_food_days_lte) return false;
  }
  if (w.harm_at_least) {
    const track = harmTrack(content.scenario);
    const index = (id: string | undefined) => track.levels.findIndex((l) => l.id === id);
    if (index(player.conditions[track.id]) < index(w.harm_at_least)) return false;
  }
  if (w.harm_at_most) {
    const track = harmTrack(content.scenario);
    const index = (id: string | undefined) => Math.max(0, track.levels.findIndex((l) => l.id === id));
    if (index(player.conditions[track.id]) > index(w.harm_at_most)) return false;
  }
  for (const [trackId, levelId] of Object.entries(w.conditions_at_least ?? {})) {
    const levels = content.scenario.condition_tracks.find((t) => t.id === trackId)?.levels ?? [];
    const at = levels.findIndex((l) => l.id === player.conditions[trackId]);
    if (at < 0 || levels[at]!.hidden || at < levels.findIndex((l) => l.id === levelId)) return false;
  }
  if (w.mission_active !== undefined && !!activeMissionOf(state.missions, state.playerId) !== w.mission_active) return false;
  if (w.idle_days_gte !== undefined && idleDays(state, state.playerId) < w.idle_days_gte) return false;
  if (w.mission) {
    const m = activeMissionOf(state.missions, state.playerId);
    if (!m || !w.mission.includes(m.templateId) || !atMissionPlace(m, state.playerZone, state.zones, state.factions)) return false;
    // 결과 조건(goal)을 이미 채웠으면 그 자리의 이야기는 다시 열리지 않는다 (플레이 테스트 12: 조건을 채운 뒤에도 세 번 열렸다)
    if (m.requirements.some((r, i) => "goal" in r && (m.progress[i] ?? 0) >= 1)) return false;
    // 이 임무에서 한 번 골라 끝낸 이야기는 다시 열리지 않는다: 놓친 사람이 다른 얼굴로 다시 나오지 않는다 (12-305, PT29 약탈자:
    // 탈영병이 달아날 때마다 새 탈영병으로 35분 간격 네 번). 외면해 흘려보낸 것(expired)은 다시 열린다
    const log = state.storyletLog[storylet.id];
    if (log && log.lastFiredAt >= m.assignedAt && log.lastEnd && log.lastEnd !== "expired") return false;
  }
  // 근처에 실제 부대가 있다 (움직이는 부대 5-2): 이 구역이나 맞닿은 구역
  if (w.party_near) {
    const here = state.playerZone;
    const near = here ? new Set([here, ...neighbors(content, here)]) : new Set<string>();
    const fits = (state.parties ?? []).some((p) => {
      if (p.size <= 0 || (w.party_near!.faction && p.faction !== w.party_near!.faction) || (w.party_near!.kinds && !w.party_near!.kinds.includes(p.kind))) return false;
      if (w.party_near!.hostile && !hostileFaction(state, content, p.faction)) return false;
      const z = partyZoneAt(p, at);
      return !!z && near.has(z);
    });
    if (!fits) return false;
  }
  // 이 구역에서 부대끼리 부딪친 흔적 (5-2): 닿을 때 계산으로 남은 교전
  if (w.party_trace_hours !== undefined) {
    const since = at - w.party_trace_hours * 60;
    if (!(state.recentClashes ?? []).some((r) => r.party && r.clash.zone === state.playerZone && r.at >= since)) return false;
  }
  // 이 구역에 사상자가 난 교전이 며칠 안에 있었다 (시체 수레, docs/cannibal-plan.md 4). 교전 기록(recentClashes)만 읽는다
  if (w.battle_days_lte !== undefined) {
    const since = at - w.battle_days_lte * MINUTES_PER_DAY;
    const fought = (state.recentClashes ?? []).some((r) => r.clash.zone === state.playerZone && r.at >= since && r.at <= at && r.clash.attackerLosses + r.clash.defenderLosses > 0);
    if (!fought) return false;
  }
  if (w.war_news_within_hours !== undefined) {
    const since = at - w.war_news_within_hours * 60;
    if (!(state.beliefs[state.playerId] ?? []).some((b) => b.topic === "war" && b.learnedAt >= since)) return false;
  }
  return true;
}

type ItemFlagConditions = NonNullable<StoryletChoice["when"]>;

/** 플래그·물건 조건 (이야기와 선택지가 함께 쓴다) */
export function itemFlagsMet(state: GameState, w: ItemFlagConditions): boolean {
  const player = state.characters[state.playerId];
  if (!player) return false;
  const flags = new Set(state.flags[state.playerId] ?? []);
  const has = (i: string) => carriedCount(state, i) > 0;
  if (w.flags_all && !w.flags_all.every((f) => flags.has(f))) return false;
  if (w.flags_any && !w.flags_any.some((f) => flags.has(f))) return false;
  if (w.flags_none && w.flags_none.some((f) => flags.has(f))) return false;
  if (w.has_items && !w.has_items.every(has)) return false;
  if (w.has_items_any && !w.has_items_any.some(has)) return false;
  if (w.equipped) {
    const worn = Object.values(player.equipped ?? {}).filter((id): id is string => !!id && has(id));
    if (!w.equipped.some((i) => worn.includes(i))) return false;
  }
  return true;
}

/**
 * 선택지를 지금 고를 수 있는지: 선택지의 조건, 그리고 값으로 내놓을 물건(판정 없는 선택지의 take_item)을 지녔는지.
 * 판정이 붙은 선택지는 성공의 take_item만 값으로 본다. 대가 있는 성공·실패의 take_item은 빼앗기는 것이라 선택지를 숨기지 않는다: 없으면 있는 만큼만 (B7, 플레이 테스트 9)
 */
export function choiceAvailable(state: GameState, choice: StoryletChoice, cast: Record<string, string> = {}): boolean {
  // 성인 선택지는 성인 옵션이 켜져 있을 때만 (공통 규칙 21)
  if (!choiceShown(state, choice)) return false;
  if (choice.when && !itemFlagsMet(state, choice.when)) return false;
  // 다짐을 건네는 선택지는 다짐이 없을 때만 (12-199: 품은 다짐은 덮어쓰지 않는다)
  if (choiceOffersResolve(choice) && currentResolve(state)) return false;
  // 있으면 쓰는 배역이 비었으면 그 배역을 쓰는 선택지는 빠진다
  if (choice.when?.cast && !choice.when.cast.every((k) => !!cast[k])) return false;
  if (choice.when?.factions && !choice.when.factions.includes(state.characters[state.playerId]?.factionId || "none")) return false;
  if (choice.when?.in_faction !== undefined && !!state.characters[state.playerId]?.factionId !== choice.when.in_faction) return false;
  // 면담에서 다른 자리 청하기: 대표가 권한 자리와 같으면 빠진다 (12-309)
  if (choice.when?.post_not && offeredPost(state) === choice.when.post_not) return false;
  const player = state.characters[state.playerId];
  if (!player) return false;
  const effects = choice.outcomes ? choice.outcomes.success : choice.effects;
  const need: Record<string, number> = {};
  for (const e of effects) if ("take_item" in e) need[e.take_item.item] = Math.max(need[e.take_item.item] ?? 0, e.take_item.quantity);
  // 불을 피우는 땔감은 주인공이 지닌 것으로 (lightFire와 같다)
  if (effects.some((e) => "light_fire" in e && (player.inventory[e.light_fire.item] ?? 0) < 1)) return false;
  // 곁의 사람 동행이 가진 것까지 (플레이 테스트 13: 분대원이 가진 비상식량으로 "먹이 주기"가 열리지 않았다)
  return Object.entries(need).every(([item, n]) => carriedCount(state, item) >= n);
}

/** 어느 시나리오(역할)에서나 발동하는 스토리렛 태그 */
export const WORLD_TAG = "world";

/** 지금 발동할 수 있는 스토리렛 (역할 태그, 반복·쿨다운, 조건, 배역) */
export function eligibleStorylets(state: GameState, content: Content, at: GameTime = state.time): StoryletContent[] {
  // 의식불명 등 스스로 아무것도 못 하는 동안은 이야기가 열리지 않는다
  const me = state.characters[state.playerId];
  if (me && incapacitatingSymptom(content.scenario, me)) return [];
  // 지금 역할(무리에 들었으면 그 자리)의 태그와, 지금 플레이하는 시나리오의 태그 (기획서 12.4.1).
  // 시나리오의 태그는 무소속으로 시작한 시나리오(튜토리얼)이거나 아직 그 무리에 있을 때만: 무리에 든 뒤에도 튜토리얼이 이어지게, 무리를 떠나면 옛 무리 이야기는 닫히게
  const playing = content.roles[state.scenarioRole];
  const keepsScenario = !!playing && (!playing.faction || playing.faction === state.characters[state.playerId]?.factionId);
  const roleTags = new Set([...(roleOf(content, state)?.storylet_tags ?? []), ...(keepsScenario ? playing.storylet_tags : [])]);
  // 갇혀 있으면 갇힌 동안의 이야기만, 아니면 그 이야기는 열리지 않는다 (12-55)
  const captivityTag = content.scenario.captivity?.tag;
  const situation = situationOf(state, content);
  // 직분의 이야기 (기획서 12.6)
  const occ = occupationOf(content, state.characters[state.playerId]);
  if (occ) roleTags.add(occupationTag(occ));
  return Object.values(content.storylets)
    // 태그가 없거나 world면 어느 시나리오에서나, 아니면 역할의 태그와 겹칠 때만
    // 지금 처지에 맞는 이야기만 (공통 규칙 4, rules/situation.ts): 갇힘·누움·탐험·위협 앞 등
    .filter((s) => storyFits(s, state, content, situation))
    // 큰 이야기의 이야기(saga)는 어느 시나리오에서나 (조건 when.saga가 막는다, 공통 규칙 24)
    .filter((s) => (captivityTag && s.tags.includes(captivityTag)) || s.tags.length === 0 || s.tags.some((t) => t === WORLD_TAG || t === SAGA_TAG || roleTags.has(t)))
    .filter((s) => {
      const log = state.storyletLog[s.id];
      if (!log) return true;
      // 꼭 열리는 이야기(줄기)가 실패·흘러감으로 끝났으면 하루 뒤 다시 열린다 (12-262, PT17 섬: 장부 판정 한 번 실패로 진실 줄기가 닫혔다).
      // 다음 고리를 주는 결과면 그 이야기의 조건(flags_none 등)이 다시 막는다
      if (!s.repeatable) return s.essential === true && (log.lastEnd === "miss" || log.lastEnd === "expired") && at - log.lastFiredAt >= MINUTES_PER_DAY;
      // 무리마다의 경보 이야기(땅 주인을 정한 것)는 시나리오의 쉬는 날수도 지킨다 (공통 규칙 5). 어느 땅에서나 받는 일반 경보는 쉬지 않는다
      if (content.scenario.alarm && s.tags.includes(content.scenario.alarm.tag) && !!s.when.owners?.length && resting(content, "alarm", log.lastFiredAt, at)) return false;
      return at - log.lastFiredAt >= s.cooldown_days * MINUTES_PER_DAY;
    })
    .filter((s) => conditionsMet(state, content, s, at))
    .filter((s) => !pacingBlocks(state, content, s, at))
    .filter((s) => pickCast(state, content, s, null, at) !== null)
    .filter((s) => s.essential || hasRealChoice(state, content, s))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * 주인공이 실제로 고를 수 있는 길이 있는 이야기만 연다 (플레이 테스트 13: 유일한 선택지가 "못 함"이거나, 남은 것이 미루기 하나뿐인 이야기).
 * 배우지 않은 기술 때문에 막힌 선택지가 있으면, 남은 것이 둘 이상이거나 해 볼 수 있는 판정 선택지가 있어야 한다
 */
function hasRealChoice(state: GameState, content: Content, s: StoryletContent): boolean {
  if (!s.choices.length) return true;
  const cast = pickCast(state, content, s, null) ?? {};
  const skills = state.characters[state.playerId]?.skills ?? {};
  const open = s.choices.filter((c) => choiceAvailable(state, c, cast));
  const doable = open.filter((c) => !c.check || learned(content.scenario, skills, c.check) !== null);
  if (!doable.length) return false;
  if (doable.length === open.length) return true;
  return doable.length >= 2 || doable.some((c) => !!c.check);
}


/**
 * 이야기를 열 수 있는 때 (공통 규칙 17의 등급 바닥을 이름으로): open(아무 이야기나) / urgent_only(급한 이야기만) / threat_only(급한 위협만) / closed.
 * 급한 이야기(urgent)는 그 자리·그 시각에만 맞는 일이 많아, 간격 때문에 놓치지 않게 한다
 */
export type StoryWindow = "open" | "urgent_only" | "threat_only" | "closed";
export function storyletWindow(state: GameState, content: Content, at: GameTime): StoryWindow {
  const floor = storySlotFloor(state, content, at);
  if (floor === null) return "closed";
  return floor <= STORY_TIERS.common ? "open" : floor <= STORY_TIERS.urgent ? "urgent_only" : "threat_only";
}

const WINDOW_FLOOR: Record<Exclude<StoryWindow, "closed">, number> = { open: STORY_TIERS.common, urgent_only: STORY_TIERS.urgent, threat_only: STORY_TIERS.urgent_threat };

/** 이 이야기를 지금 열 수 있는가: 등급이 자리의 바닥 이상이고, 급한 이야기는 하루 상한까지 (공통 규칙 17) */
export function storyletAllowed(state: GameState, content: Content, s: StoryletContent, window: StoryWindow, at: GameTime, options: { urgentOnly?: boolean } = {}): boolean {
  if (window === "closed") return false;
  // 한밤에 막 잠에서 깬 때는 급한 이야기, 누워 있는 동안의 이야기, 깨어나는 장면(activities에 sleep)만 (플레이 테스트 12: 00~03시에 막 깬 사람에게 "모닥불 곁에 앉아", "당신 차례가 온다").
  // 아침에 깬 것은 하루의 시작이라 막지 않는다 (새벽 솥 같은 아침 일). 야영·길 위의 일은 태그로 따로 열려 여기를 거치지 않는다
  // 깬 뒤 다른 일을 했어도 그 밤이 끝날 때까지 (플레이 테스트 13: 깬 뒤 물 한 모금에 풀렸다)
  const wokeThisNight = state.lastWokeAt !== null && segmentOf(at) === "night" && segmentOf(state.lastWokeAt) === "night" && at - state.lastWokeAt < 8 * 60;
  // 밤에만 열리는 이야기(segments가 night뿐)는 밤에 깨어 있어야 볼 수 있으니 막지 않는다 (PT27 약탈자·하얀매: 주차장 거래를 기다리려 깨어 있었는데 열리지 않았다)
  const nightOnly = !!s.when.segments?.length && s.when.segments.every((g) => g === "night");
  if (wokeThisNight && !nightOnly && !s.urgent && !s.bedside && !s.when.activities?.includes("sleep")) return false;
  // 누워 있는 동안의 이야기는 위급할 때도 연다 (D4). 다만 이야기 사이 간격은 지킨다
  if (s.bedside && !options.urgentOnly && inCrisis(state, content)) return bedsideGapPassed(state, content, at);
  // 깨우지 않는 이야기는 자는 동안 열지 않는다 (12-251). 깨우는 것은 위협·꼭 열려야 하는 이야기만, 나머지는 깨어난 뒤로 (12-376 사용자 결정, PT48 f: 막사에서 하룻밤에 이야기 셋이 잠을 끊었다)
  if (options.urgentOnly && !(s.wakes && (isThreat(content, s) || isMust(state, s, at)))) return false;
  // 임무 자리의 이야기(when.mission)는 임무의 결과 조건을 채우는 길이라 간격 바닥에 막히지 않는다 (12-294, PT26 하얀매: 30분 전 길 위의 일이 연 최소 간격에 막혀 부상자 수습이 일부 완수)
  if (s.when.mission && !options.urgentOnly) return true;
  const tier = STORY_TIERS[storyTier(content, s, state, at)];
  if (tier < WINDOW_FLOOR[window]) return false;
  // 꼭 열려야 하는 이야기는 급한 이야기의 하루 상한에도 막히지 않는다 (플레이 테스트 13: 튜토리얼 재회가 17시간 막혔다)
  if (isMust(state, s, at)) return true;
  if (s.urgent) return urgentAllowed(state, content, at);
  // 자는 동안에는 급한 이야기만
  return !options.urgentOnly;
}

/** 임무를 하는 동안 그 자리에 묶인 이야기는 이만큼 자주 고른다 (플레이 테스트 11, G4: 수용소 경비 4시간에 아무 일도 없었다) */
export const MISSION_PLACE_STORY_BOOST = 3;

/** 무게로 하나 고른다 */
/** 시나리오에 묶인 이야기는 도시 공통 이야기(world)보다 이만큼 자주 고른다 (공통 이야기가 늘어도 시나리오 이야기가 묻히지 않게) */
export const ROLE_STORY_BOOST = 3;
/** 다짐의 단계 이야기(when.resolve, 다짐이 있을 때만 열린다)도 이만큼 자주 고른다 (12-195: 두 판 모두 열흘 넘게 0단계였다) */
export const RESOLVE_STORY_BOOST = 3;

export function pickStorylet(candidates: readonly StoryletContent[], rng: Rng, boost: (s: StoryletContent) => number = () => 1): StoryletContent | null {
  const weightOf = (s: StoryletContent) => s.weight * (s.tags.includes(WORLD_TAG) ? 1 : ROLE_STORY_BOOST) * (s.when.resolve ? RESOLVE_STORY_BOOST : 1) * boost(s);
  const total = candidates.reduce((n, s) => n + weightOf(s), 0);
  if (total <= 0) return null;
  let r = rng() * total;
  for (const s of candidates) {
    r -= weightOf(s);
    if (r < 0) return s;
  }
  return candidates.at(-1) ?? null;
}

/** 문장 자리 채우기: 배역 이름, {zone} 지금 구역, {scarce} 우리 무리에서 가장 모자란 자원 */
export function storyletVars(state: GameState, content: Content, cast: Record<string, string>): Record<string, string> {
  const vars: Record<string, string> = {};
  // 배역은 주인공이 부르는 말로 (이름을 모르면 호칭, 기획서 6.3)
  // 만난 적 없고 장면에도 없는 사람은 겉모습·직업이 드러나는 호칭 대신 "누군가" (플레이 테스트 12: 본 적 없는 "금니 박힌 상인", "펌프지기"를 아는 것처럼 썼다)
  for (const [key, id] of Object.entries(cast)) vars[key] = hasMet(state, state.playerId, id) || state.scene.present.includes(id) || state.companions.includes(id) ? playerCalls(state, content, id) : "누군가";
  vars.zone = (state.playerZone && content.locations[state.playerZone]?.name) || "거점";
  // 현상금을 건 무리 (12-136)
  const bountyBy = (state.bounties ?? [])[0];
  if (bountyBy) vars.bounty_by = content.factions[bountyBy]?.name ?? bountyBy;
  // 큰 재난 (12-169)
  if (state.disaster) vars.disaster_zone = state.disaster.zone ? (content.locations[state.disaster.zone]?.name ?? state.disaster.zone) : "도시";
  // 인물의 자기 일 (12-168): 배역 중 일을 가진 사람의 그 일
  for (const id of Object.values(cast)) {
    const ag = agendaOf(content, state, id);
    if (ag) {
      vars.agenda = ag.agenda.label;
      break;
    }
  }
  // 다짐 (12-164)
  const vow = currentResolve(state);
  if (vow) {
    vars.resolve = resolveText(state, content, vow);
    const target = resolveTargetName(state, content);
    if (target) vars.target = target;
  }
  // 복수하러 온 사람이 갚으려는 사람 (12-135): 주인공이 죽인 사람을 주인공이 부르는 말로
  const vendetta = (state.vendettas ?? []).find((v) => Object.values(cast).includes(v.avenger));
  if (vendetta) vars.victim = playerCalls(state, content, vendetta.victim);
  // 장례 (12-163): 최근에 죽은 우리 무리 사람
  const dead = recentlyDeadComrade(state, content);
  if (dead) vars.deceased = playerCalls(state, content, dead);
  // 기억하는 사람이 이야기하는 앞 주인공 (12-158): 배역 중 처음 찾은 사람이 기억하는 가장 최근의 사람
  for (const id of Object.values(cast)) {
    const departed = mournedBy(state, content, id)[0];
    if (departed) {
      vars.departed = playerCalls(state, content, departed);
      break;
    }
  }
  // 길 위의 이야기: 떠나온 곳과 가는 곳 (12-53)
  if (state.lastRoute) {
    vars.from = content.locations[state.lastRoute.from]?.name ?? state.lastRoute.from;
    vars.to = content.locations[state.lastRoute.to]?.name ?? state.lastRoute.to;
  } else if (state.playerZone) {
    // 길에서 열린 게 아니면(치트 등) 지금 구역으로 채운다. 자리표시자가 그대로 나가지 않게
    vars.from = vars.to = content.locations[state.playerZone]?.name ?? state.playerZone;
  }
  const player = state.characters[state.playerId];
  const scarce = scarcestOf(state, content);
  if (scarce) vars.scarce = scarce.label;
  vars.scarce ??= content.scenario.resources[0]?.label ?? "물자";
  return vars;
}

/** 우리 무리에서 가장 모자란 자원 (며칠 버티는지). 무리가 없으면 null */
function scarcestOf(state: GameState, content: Content): { label: string; days: number } | null {
  const player = state.characters[state.playerId];
  const own = player ? state.factions[player.factionId] : undefined;
  const war = content.scenario.war;
  if (!own || !war) return null;
  return (
    content.scenario.resources
      .filter((r) => (war.upkeep[r.id] ?? 0) > 0)
      .map((r) => ({ label: r.label, days: daysOfStock(content, own, r.id) }))
      .sort((a, b) => a.days - b.days)[0] ?? null
  );
}

/** 이 선택지가 다짐을 건네는가 */
function choiceOffersResolve(c: StoryletChoice): boolean {
  return [...(c.effects ?? []), ...(c.outcomes ? [...c.outcomes.success, ...c.outcomes.partial, ...c.outcomes.miss] : [])].some((e) => "resolve" in e);
}

const offersResolveCache = new WeakMap<object, boolean>();
/** 선택지 중 하나라도 다짐을 건네는 이야기 */
function offersResolve(s: StoryletContent): boolean {
  let v = offersResolveCache.get(s);
  if (v === undefined) {
    v = s.choices.some((c) => [...(c.effects ?? []), ...(c.outcomes ? [...c.outcomes.success, ...c.outcomes.partial, ...c.outcomes.miss] : [])].some((e) => "resolve" in e));
    offersResolveCache.set(s, v);
  }
  return v;
}

/** {scarce}(모자란 자원)를 말하는 이야기는 그 자원이 이 날수 안에 바닥날 때만 연다 (C11, 플레이 테스트 10: 배급이 정량인데 "물이 모자란 건 다들 안다"가 네 번) */
export const SCARCE_DAYS = 21;
const mentionsScarce = new WeakMap<object, boolean>();
function usesScarce(s: StoryletContent): boolean {
  let v = mentionsScarce.get(s);
  if (v === undefined) {
    v = JSON.stringify(s).includes("{scarce");
    mentionsScarce.set(s, v);
  }
  return v;
}

export function fillStorylet(text: string, vars: Record<string, string>): string {
  // 호칭(겉모습이 붙은 말)이 앞 문장의 말과 겹치지 않게 (C4, 플레이 테스트 10: "지도통을 멘 지도통을 멘 소식장수", "늙은 신부 신부는")
  let out = "";
  let last = 0;
  for (const m of text.matchAll(/\{([a-z_]+)(?::([^}]+))?\}/g)) {
    out += text.slice(last, m.index);
    last = m.index! + m[0].length;
    const value = vars[m[1]!];
    if (value === undefined) {
      out += m[0];
      continue;
    }
    const pair = m[2] as JosaPair | undefined;
    // 같은 글에 호칭 전체가 이미 나왔으면 두 번째부터는 끝 낱말만 (플레이 테스트 11: "계급장 자국만 남은 벌조장"이 한 문단에 세 번)
    const folded = dedupeAlias(out, value, text.slice(last));
    const repeated = folded.value === value && folded.before === out && value.includes(" ") && out.includes(value) ? value.split(" ").at(-1)! : value;
    const placed = repeated === value ? folded : { before: out, value: repeated };
    out = placed.before;
    out += placed.value ? (pair ? josa(placed.value, pair) : placed.value) : pair ? josa(repeated, pair).slice(repeated.length) : "";
  }
  return out + text.slice(last);
}

/**
 * 호칭이 바로 앞의 말과 겹치면 접는다 (여러 낱말로 된 호칭만, 이름은 그대로).
 * - 앞이 호칭의 앞부분으로 끝나면 남은 부분만 ("지도통을 멘 {x}" + "지도통을 멘 소식장수" → "지도통을 멘 소식장수")
 * - 앞 낱말이 호칭의 끝 낱말(사람을 가리키는 말)이면 호칭을 빼고 그 낱말에 조사 ("규율반원 {x}에게" → "규율반원에게")
 * - 같은 마디(쉼표·마침표 뒤)에 호칭의 꾸밈말이 이미 있으면 끝 낱말만 ("쇠 저울추를 단 {x}" + "쇠 저울추를 찬 행상대장" → "쇠 저울추를 단 행상대장")
 */
export function dedupeAlias(before: string, value: string, after = ""): { before: string; value: string } {
  const words = value.split(" ").filter(Boolean);
  const head = words.at(-1) ?? "";
  // 바로 앞의 직함이 호칭의 끝 낱말과 같은 말로 끝나면 직함을 뺀다 (플레이 테스트 11: "경비조장 경비실 모자를 쓴 반백의 조장", "지도장수 지도통을 멘 소식장수")
  if (before.endsWith(" ") && head.length >= 2) {
    const title = before.slice(0, -1).split(/\s/).at(-1) ?? "";
    if (title.length > 2 && title !== head && title.slice(-2) === head.slice(-2)) return { before: before.slice(0, before.length - title.length - 1), value };
  }
  if (words.length < 2) return { before, value };
  // 같은 마디 안에서 호칭의 꾸밈말이 앞이나 뒤에 또 나오면 끝 낱말만 ("빨간 털모자 쓴 {x:이/가} …", "{x:이/가} 빨간 털모자를 벗으며")
  const modifiers = words.slice(0, -1).filter((w) => w.length >= 2);
  const nextClause = after.split(/[.,!?"“”']/)[0] ?? "";
  if (modifiers.some((w) => nextClause.includes(w))) return { before, value: head };
  if (!before.endsWith(" ")) return { before, value };
  for (let k = words.length; k >= 1; k--) {
    const prefix = words.slice(0, k).join(" ");
    if (before.endsWith(` ${prefix} `) || before === `${prefix} `) {
      const rest = words.slice(k).join(" ");
      return rest ? { before, value: rest } : { before: before.slice(0, -1), value: "" };
    }
  }
  const trimmed = before.slice(0, -1);
  if (trimmed.endsWith(` ${head}`) || trimmed === head) return { before: trimmed, value: "" };
  const clause = before.split(/[.,!?"“”']/).at(-1) ?? "";
  if (modifiers.some((w) => clause.includes(w))) return { before, value: head };
  return { before, value };
}

/** 지금 오간 길의 위험: 두 구역 중 높은 쪽 (12-53) */
export function routeDanger(content: Content, state: GameState): number {
  if (!state.lastRoute) return 0;
  // 감염체가 몰려든 구역은 위험보다 더 위험하다 (12-112)
  const of = (zone: string) => Math.max(content.locations[zone]?.danger ?? 0, infestationOf(content, state, zone));
  return Math.max(of(state.lastRoute.from), of(state.lastRoute.to));
}

/** 길 위의 이야기 후보: 태그가 맞고, 아직 안 열렸거나 쿨다운이 지났고, 조건과 배역이 맞는 것 */
export function roadStorylets(state: GameState, content: Content, tag: string, at: GameTime = state.time, options: { pacing?: boolean } = {}): StoryletContent[] {
  return Object.values(content.storylets)
    .filter((s) => s.tags.includes(tag))
    .filter((s) => {
      const log = state.storyletLog[s.id];
      if (!log) return true;
      // 무리마다의 경보 이야기는 이 길(raiseAlarm → runTagEvent)로도 쉬는 날수를 지킨다 (공통 규칙 5, 12-269 우회 점검)
      if (content.scenario.alarm && s.tags.includes(content.scenario.alarm.tag) && !!s.when.owners?.length && resting(content, "alarm", log.lastFiredAt, at)) return false;
      return s.repeatable && at - log.lastFiredAt >= s.cooldown_days * MINUTES_PER_DAY;
    })
    .filter((s) => conditionsMet(state, content, s, at))
    .filter((s) => options.pacing === false || !pacingBlocks(state, content, s, at))
    .filter((s) => pickCast(state, content, s, null, at) !== null);
}

/** 이 id의 이야기: 콘텐츠의 것, 아니면 진행 중인 즉흥 이야기 (12-247, GM이 지었고 상태에만 있다) */
export function storyletOf(state: GameState, content: Content, id: string): StoryletContent | undefined {
  return content.storylets[id] ?? (state.activeStorylet?.id === id ? (state.activeStorylet.improvised as StoryletContent | undefined) : undefined);
}
