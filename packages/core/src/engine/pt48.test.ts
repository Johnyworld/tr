import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { GameEvent } from "../game/state.ts";
import { fromFactionHeld } from "../rules/entrusted.ts";
import { currentPlace, depthAt, doorLabel, placesIn, resolvePlace, whereIs, zoneOf } from "../rules/place.ts";
import { loadRealContent } from "../testing.ts";
import { WorldManager } from "../world/manager.ts";
import { coldDangerBy, feelsLike } from "./climate.ts";
import { fireStorylet } from "./storyletTools.ts";
import { EXTRA_CAST_PREFIX } from "../story/storylets.ts";
import { firstMetAt } from "../game/acquaintance.ts";

/** PT47·48 고침 (12-375) */
const content = loadRealContent();
const choice = { name: "서진", gender: "female" as const, abilities: null, portrait: null, traits: [] };
const world = (roleId: string) => new WorldManager({ savesDir: mkdtempSync(join(tmpdir(), "trpg-375-")), content, rngFactory: () => () => 0.5 }).create("mcp", roleId, choice);
const NO_ACTION = { check: null, activity: null, deed: null, target: null, narration_summary: null, for_mission: false };

describe("무리 몫에서 나온 물건 (12-375)", () => {
  const grant = (q: number, from?: string): GameEvent => ({ type: "item_granted", to: "p", itemId: "dry_ration", quantity: q, ...(from ? { from } : {}) });
  it("그 무리가 준 것·그 무리 거점에서 챙긴 것만 세고, 쓴 것은 그것부터 나간 것으로 본다", () => {
    expect(fromFactionHeld([grant(1, "faction_a"), grant(2)], "p", "dry_ration", "faction_a")).toBe(1);
    expect(fromFactionHeld([grant(1, "faction_a")], "p", "dry_ration", "faction_b")).toBe(0);
    const ate: GameEvent = { type: "item_consumed", holder: "p", itemId: "dry_ration", quantity: 1 };
    expect(fromFactionHeld([grant(1, "faction_a"), ate, grant(1)], "p", "dry_ration", "faction_a")).toBe(0);
  });
});

describe("다른 구역의 사람은 부르지 못한다 (12-375)", () => {
  it("npc_presence enter는 다른 구역에 있는 사람을 시간 없이 거절한다", () => {
    const w = world("role_a_grunt");
    const s = w.state();
    const far = Object.keys(content.npcs).find((id) => {
      const c = s.characters[id];
      const z = zoneOf(s, w.content, id);
      return c && !c.dead && !c.captive && !s.companions.includes(id) && z && z !== s.playerZone;
    })!;
    expect(far).toBeTruthy();
    const time = s.time;
    const r = w.executeTool("npc_presence", { npc_id: far, action: "enter" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("들일 수 없다");
    expect(w.state().time).toBe(time);
  });
});

describe("옮기기 (12-375)", () => {
  it("이미 있는 장소로 place_to만 하면 시간 없이 거절한다", () => {
    const w = world("role_a_grunt");
    const here = currentPlace(w.state(), w.content);
    expect(here).toBeTruthy();
    const time = w.state().time;
    const r = w.executeTool("take_action", { ...NO_ACTION, intent: "그 자리로 간다", place_to: here!.id });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("이미");
    expect(w.state().time).toBe(time);
  });

  it("leave에 넣은 동행은 두고 갈 수 없다고 알린다", () => {
    const w = world("role_a_grunt");
    const s = w.state();
    // 거점 사람 하나를 동행으로 (장면에 들인 뒤)
    const mate = s.scene.present[0] ?? Object.keys(content.npcs).find((id) => zoneOf(s, w.content, id) === s.playerZone && !s.characters[id]?.dead)!;
    if (!w.state().scene.present.includes(mate)) w.ctx().store.append({ type: "npc_entered", npcId: mate });
    w.ctx().store.append({ type: "companion_joined", characterId: mate });
    const to = currentPlace(w.state(), w.content)!.near.find((id) => resolvePlace(w.state(), w.content, id))!;
    expect(to).toBeTruthy();
    const r = w.executeTool("take_action", { ...NO_ACTION, intent: "혼자 간다", place_to: to, leave: [mate] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("companion_part");
  });
});

describe("일지 (12-375)", () => {
  it("없는 쪽을 부르면 알리고 마지막 쪽을 보인다", async () => {
    const w = world("role_a_grunt");
    for (let i = 0; i < 12; i++) w.recordSummary("turn", `걸었다${i}.`);
    const out = await w.runCommand("?일지 99");
    expect(out).toContain("99쪽은 없습니다");
    expect(out).not.toContain("?일지 검색어");
  });

  it("주인공이 이름을 모르는 사람은 요약에 호칭으로 남는다", () => {
    const w = world("role_a_grunt");
    const s = w.state();
    const stranger = Object.values(content.npcs).find((n) => !(s.known[s.playerId] ?? []).includes(n.id) && n.name.length >= 2)!;
    w.recordSummary("scene", `${stranger.name}과 말했다.`);
    expect(w.summaries({ kind: "scene" }).at(-1)!.text).not.toContain(stranger.name);
  });
});

describe("PT48 설계 결정 (12-376)", () => {
  it("모르는 문이 구역 밖으로 뻗은 길이면 길이라는 것만 보인다", () => {
    const w = world("role_l_wanderer");
    const s = w.state();
    const road = placesIn(s, w.content, s.playerZone).find((p) => p.road)!;
    expect(doorLabel(s, w.content, road)).toContain("구역 밖으로 뻗은 길");
    expect(doorLabel(s, w.content, road)).not.toContain(road.name);
  });

  it("열린 이야기를 두고(ignore_story) 한 행동이 거절되면 이야기는 그대로 열려 있다 (12-378)", () => {
    const w = world("role_l_wanderer");
    w.runCheat("~goto a_base");
    const s = w.state();
    const all = placesIn(s, w.content, s.playerZone);
    const inner = all.find((p) => depthAt(s, w.content, p.id) === 1 && p.near.some((n) => depthAt(s, w.content, n) === 0))!;
    const outer = inner.near.find((n) => depthAt(s, w.content, n) === 0)!;
    w.ctx().store.append({ type: "place_moved", from: s.playerPlace, to: outer });
    const story = Object.values(w.content.storylets).find((x) => !x.ambush && Object.keys(x.cast).length === 0)!;
    w.ctx().store.append({ type: "storylet_fired", storyletId: story.id, cast: {}, expiresAt: s.time + 120 } as never);
    expect(w.state().activeStorylet?.id).toBe(story.id);
    const r = w.executeTool("take_action", { ...NO_ACTION, intent: "담 안으로", place_to: doorNumberOrId(w, inner.id), ignore_story: true });
    expect(r.ok).toBe(false);
    expect(w.state().activeStorylet?.id).toBe(story.id);
  });

  it("담 문을 지키는 무리의 담 안은 식구·손님이 아니면 시간 없이 거절한다", () => {
    const w = world("role_l_wanderer");
    w.runCheat("~goto a_base");
    const s = w.state();
    const all = placesIn(s, w.content, s.playerZone);
    // 담 문(깊이 1)과 맞닿은 담 밖 장소에 선다
    const inner = all.find((p) => depthAt(s, w.content, p.id) === 1 && p.near.some((n) => depthAt(s, w.content, n) === 0))!;
    expect(inner).toBeTruthy();
    const outer = inner.near.find((n) => depthAt(s, w.content, n) === 0)!;
    w.ctx().store.append({ type: "place_moved", from: s.playerPlace, to: outer });
    const r = w.executeTool("take_action", { ...NO_ACTION, intent: "담 안으로 들어간다", place_to: doorNumberOrId(w, inner!.id) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("담 안은 식구나 손님이 아니면");
  });

  it("제압 판정이 성공하면 쓰러뜨리지 않아도 묶는다", () => {
    const w = world("role_l_wanderer");
    const s = w.state();
    const sp = w.executeTool("spawn_extra", { template: "a_scout", label: "수상한 사내", gender: null, age: null });
    expect(sp.ok, sp.ok ? "" : sp.error).toBe(true);
    const ex = w.state().scene.present.find((id) => w.state().characters[id]?.extra?.label === "수상한 사내")!;
    expect(ex).toBeTruthy();
    expect(w.executeTool("handle_prisoner", { target: ex, action: "bind" }).ok).toBe(false);
    // 위협 판정이 그 사람을 상대로 성공한 기록 (주사위에 맡기지 않는다)
    const now = w.ctx().store.getState();
    now.checks["c_subdue"] = { checkId: "c_subdue", turn: now.turn, actorId: s.playerId, move: "intimidate", target: ex, outcome: "success" } as never;
    const r = w.executeTool("handle_prisoner", { target: ex, action: "bind" });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
  });
});

describe("여러 칸 지나가기 (12-376)", () => {
  it("지나는 칸에 감염체가 있으면 그 칸에서 멈춘다", () => {
    const w = world("role_a_grunt");
    w.ctx().store.append({ type: "place_moved", from: w.state().playerPlace, to: "to_old_town" });
    const sp = w.executeTool("spawn_extra", { template: "infected_hungry", label: "둘레길의 감염체", gender: null, age: null });
    expect(sp.ok, sp.ok ? "" : sp.error).toBe(true);
    const ex = w.state().scene.present.find((id) => w.state().characters[id]?.extra?.label === "둘레길의 감염체")!;
    w.ctx().store.append({ type: "npc_left", npcId: ex });
    w.ctx().store.append({ type: "extra_rehomed", characterId: ex, zone: w.state().playerZone!, place: "wall_path" });
    const t = w.state().time;
    const r = w.executeTool("take_action", { ...NO_ACTION, intent: "막사로 간다", place_to: "barracks" });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(w.state().playerPlace).toBe("wall_path");
    expect(r.ok ? r.resultText : "").toContain("멈췄다");
    expect(w.state().time - t).toBe(5);
  });
});

describe("추위 (12-376)", () => {
  it("바깥에서 추위가 위험(무력화) 바로 앞 단계에 닿을 때를 알아챈다. 지붕 아래·이미 그 단계면 아니다", () => {
    const w = world("role_l_wanderer");
    const s0 = w.state();
    const outside = placesIn(s0, w.content, s0.playerZone).find((p) => !p.indoor)!;
    w.ctx().store.append({ type: "place_moved", from: s0.playerPlace, to: outside.id });
    const st = structuredClone(w.state());
    st.characters[st.playerId]!.conditions.cold = "shiver";
    st.coldLoad[st.playerId] = 29;
    const day = 24 * 60;
    // 바깥이 쾌적 기준보다 추운 한 시간을 고른다 (그 한 시간이면 한 칸 오른다)
    let cold = st.time;
    while (cold < st.time + day && (feelsLike(w.content, st, "wait", cold)?.value ?? 99) >= 8) cold += 30;
    expect(cold).toBeLessThan(st.time + day);
    expect(coldDangerBy(w.content, st, "wait", cold, cold + 60)).not.toBeNull();
    st.characters[st.playerId]!.conditions.cold = "hypothermia";
    expect(coldDangerBy(w.content, st, "wait", cold, cold + 60)).toBeNull();
  });
});

function doorNumberOrId(w: ReturnType<typeof world>, id: string): string {
  const s = w.state();
  return resolvePlace(s, w.content, id) ? id : `문${currentPlace(s, w.content)!.near.indexOf(id) + 1}`;
}

describe("PT49 고침 (12-378)", () => {
  it("동행은 npc_presence leave로 내보내지 않는다", () => {
    const w = world("role_a_grunt");
    const s = w.state();
    const mate = s.scene.present[0] ?? Object.keys(content.npcs).find((id) => zoneOf(s, w.content, id) === s.playerZone && !s.characters[id]?.dead)!;
    if (!w.state().scene.present.includes(mate)) w.ctx().store.append({ type: "npc_entered", npcId: mate });
    w.ctx().store.append({ type: "companion_joined", characterId: mate });
    const r = w.executeTool("npc_presence", { npc_id: mate, action: "leave" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("companion_part");
    expect(w.state().scene.present).toContain(mate);
  });

  it("이름을 밝히는 말(○○라고 했다)은 모르는 이름이어도 그대로 남는다", () => {
    const w = world("role_a_grunt");
    const s = w.state();
    const stranger = Object.values(content.npcs).find((n) => !(s.known[s.playerId] ?? []).includes(n.id) && n.name.length >= 2)!;
    w.recordSummary("scene", `그 사람이 자기가 ${stranger.name}${/[가-힣]/.test(stranger.name.at(-1)!) && (stranger.name.charCodeAt(stranger.name.length - 1) - 0xac00) % 28 ? "이라고" : "라고"} 했다.`);
    expect(w.summaries({ kind: "scene" }).at(-1)!.text).toContain(stranger.name);
  });

  it("이야기가 만든 배역 엑스트라는 방금 처음 마주친 사람이다", () => {
    const w = world("role_l_wanderer");
    const story = Object.values(w.content.storylets).find((st) => Object.values(st.cast).some((r) => "extra" in r && r.extra && w.content.extras[r.extra]?.kind !== "infected" && w.content.extras[r.extra]?.kind !== "animal" && r.enter !== false) && Object.keys(st.cast).length === 1)!;
    expect(story).toBeTruthy();
    const key = Object.keys(story.cast)[0]!;
    const tpl = (story.cast[key] as { extra: string }).extra;
    fireStorylet(w.ctx(), story, { [key]: `${EXTRA_CAST_PREFIX}${tpl}` });
    const ex = w.state().activeStorylet!.cast[key]!;
    expect(firstMetAt(w.state(), w.content, ex)).toBe(w.state().time);
  });
});

describe("PT49 설계 결정 (12-379)", () => {
  const worldRoll = (roleId: string, roll: number) => new WorldManager({ savesDir: mkdtempSync(join(tmpdir(), "trpg-379-")), content, rngFactory: () => () => roll }).create("mcp", roleId, choice);

  it("담 문을 몰래 넘다 실패하면 들어가지 못하고 행적이 남는다", () => {
    const w = worldRoll("role_l_wanderer", 0);
    w.runCheat("~goto a_base");
    const s = w.state();
    const all = placesIn(s, w.content, s.playerZone);
    const inner = all.find((p) => depthAt(s, w.content, p.id) === 1 && p.near.some((n) => depthAt(s, w.content, n) === 0))!;
    const outer = inner.near.find((n) => depthAt(s, w.content, n) === 0)!;
    w.ctx().store.append({ type: "place_moved", from: s.playerPlace, to: outer });
    const deeds = Object.keys(w.state().deeds).length;
    const r = w.executeTool("take_action", { ...NO_ACTION, intent: "담을 몰래 넘는다", place_to: doorNumberOrId(w, inner.id), check: { move: "stealth", stat: "agility", difficulty: "hard", harm_on_failure: "none", harm_cause: "" } });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(r.ok ? r.resultText : "").toContain("들어가지 못하고");
    expect(w.state().playerPlace).toBe(outer);
    expect(Object.keys(w.state().deeds).length).toBe(deeds + 1);
  });

  it("포로 임무가 없고 간부도 아니면 우리 포로를 꺼내 가지 못한다", () => {
    const w = world("role_c_squad_leader");
    const s0 = w.state();
    const captive = Object.values(s0.characters).find((c) => !c.dead && c.captive?.by === s0.characters[s0.playerId]!.factionId)!;
    expect(captive).toBeTruthy();
    w.runCheat(`~goto ${captive.captive!.zone}`);
    const jail = whereIs(w.state(), w.content, captive.id)!.place!;
    w.ctx().store.append({ type: "place_moved", from: w.state().playerPlace, to: jail });
    w.ctx().store.append({ type: "npc_entered", npcId: captive.id });
    const to = currentPlace(w.state(), w.content)!.near.find((id) => resolvePlace(w.state(), w.content, id))!;
    const r = w.executeTool("take_action", { ...NO_ACTION, intent: "포로를 데리고 나간다", place_to: to, with: [captive.id] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("명령 없이 포로를 꺼낼 수 없다");
  });
});
