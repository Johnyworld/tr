import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSeededRng } from "../rng.ts";
import { neighbors } from "../sim/war.ts";
import { loadRealContent } from "../testing.ts";
import { WorldManager } from "../world/manager.ts";
import { leaderOf } from "../rules/company.ts";
import { activeMissionOf } from "../game/missions.ts";
import { depthAt, inZone, knowsPlace, knowsZone, npcKnownZones, npcKnowsPlace, placesIn, roadTo, currentPlace } from "../rules/place.ts";
import { describePlayerState } from "./context.ts";
import { runCompanions } from "./companionTools.ts";

/**
 * 청해서 붙는 동행과 이끄는 사람 (12-380, 유소진 판: 수색 분대장에게 따라가겠다고 했는데 셋만 나갔고,
 * 분대장은 구시가를 모른다고 했고, 갈 곳을 주인공에게 정하라고 했다)
 */
const real = loadRealContent();
// 길을 보는 테스트라 길 끝의 감염체(12-398)는 끈다
const content = { ...real, scenario: { ...real.scenario, infestation: real.scenario.infestation && { ...real.scenario.infestation, road: undefined } } };
const choice = { name: "서진", gender: "female" as const, abilities: null, portrait: null, traits: [] };
const ROLE = "role_a_grunt";
const LEADER = content.roles[ROLE]!.commander!; // 강태호 (분대장, 수색대원)

function world() {
  const m = new WorldManager({ savesDir: mkdtempSync(join(tmpdir(), "trpg-lead-")), content, rngFactory: () => createSeededRng(7) });
  return m.create("mcp", ROLE, choice);
}
type W = ReturnType<typeof world>;

const act = (input: Record<string, unknown> = {}) => ({
  intent: "간다", check: null, activity: null, deed: null, target: null, narration_summary: null, for_mission: false, ignore_story: true, ...input,
});
const text = (r: unknown) => JSON.stringify(r);
const wait = (w: W, minutes: number) => {
  const now = w.state().time;
  w.ctx().store.append({ type: "time_advanced", activity: "brief", from: now, to: now + minutes });
};

/** 거점에서 장면에 들인 분대장과 그 밑의 분대원 둘 */
function withLeader(w: W, opts: Record<string, unknown> = {}) {
  const mates = content.roles[ROLE]!.squad_mates!.filter((id) => inZone(w.state(), content, id)).slice(0, 2);
  expect(mates.length).toBeGreaterThan(0);
  for (const id of [LEADER, ...mates]) w.executeTool("npc_presence", { npc_id: id, action: "enter" });
  const r = w.executeTool("pair_up", { target: LEADER, accept: true, why: "약 구하러 수색에 데려간다", squad: mates, ...opts });
  return { r, mates };
}

/** 거점에서 바깥 구역으로 나선다 */
function leave(w: W) {
  const out = neighbors(content, w.state().playerZone!).find((z) => content.locations[z]?.kind === "zone")!;
  return w.executeTool("take_action", act({ move_to: out }));
}

const zoneIds = (w: W) => new Set(Object.keys(content.locations));

describe("청해서 붙는 동행 (12-380)", () => {
  it("상관(분대장)도 받아들이면 동행이 되고, 데려온 분대원도 함께 붙는다", () => {
    const w = world();
    const { r, mates } = withLeader(w);
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(w.state().bonds[LEADER]).toMatchObject({ kind: "buddy", why: "약 구하러 수색에 데려간다", awaitDepart: true });
    // 데려온 분대원은 "분대원"으로, 누가 데려왔는지 (PT52)
    for (const id of mates) {
      expect(w.state().companions).toContain(id);
      expect(w.state().bonds[id]).toMatchObject({ kind: "squad", awaitDepart: true });
      expect(w.state().bonds[id]?.why).toContain("데려온 분대원");
    }
    // 거점에서 붙었으니 바로 끝나지 않는다
    runCompanions(w.ctx());
    expect(w.state().companions).toContain(LEADER);
    // 나섰다가 거점에 돌아오면 자기 자리로
    const base = w.state().playerZone!;
    expect(leave(w).ok).toBe(true);
    expect(w.state().bonds[LEADER]?.awaitDepart).toBeUndefined();
    w.ctx().store.append({ type: "zone_moved", from: w.state().playerZone, to: base });
    runCompanions(w.ctx());
    expect(w.state().companions).not.toContain(LEADER);
    for (const id of mates) expect(w.state().companions).not.toContain(id);
  });

  it("왜 같이 가는지가 없으면 짝 제안으로 보고 거절한다. 데려오는 사람은 이끄는 사람보다 계급이 낮아야 하고 셋까지", () => {
    const w = world();
    w.executeTool("npc_presence", { npc_id: LEADER, action: "enter" });
    expect(w.executeTool("pair_up", { target: LEADER, accept: true }).ok).toBe(false);
    const mates = content.roles[ROLE]!.squad_mates!;
    const me = w.state().playerId;
    // 주인공을 데려오는 사람으로 넣을 수는 없다 (같은 계급인 동료가 이끄는 사람이면 그 밑이 아니다)
    for (const id of mates) w.executeTool("npc_presence", { npc_id: id, action: "enter" });
    const sameRank = w.executeTool("pair_up", { target: mates[0]!, accept: true, why: "같이 간다", squad: [mates[1]!] });
    expect(sameRank.ok).toBe(false);
    expect(text(sameRank)).toContain("계급이 낮은");
    const four = w.executeTool("pair_up", { target: LEADER, accept: true, why: "같이 간다", squad: [...mates, me] });
    expect(four.ok).toBe(false);
  });

  it("무리 밖 사람이면 언제까지인지 정해야 한다", () => {
    const w = world();
    const me = w.state().characters[w.state().playerId]!;
    const stranger = Object.values(w.state().characters).find((c) => content.npcs[c.id] && c.factionId && c.factionId !== me.factionId && !c.dead);
    expect(stranger).toBeDefined();
    if (!stranger) return;
    // 같은 장면으로 바로 넣는다 (다른 구역 사람이라 npc_presence로는 못 부른다)
    w.ctx().store.append({ type: "npc_entered", npcId: stranger.id });
    const r = w.executeTool("pair_up", { target: stranger.id, accept: true, why: "길을 안내받는다" });
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("until_zone");
  });
});

describe("이끄는 사람 (12-380)", () => {
  it("계급이 높은 동행이 이끌고, 주인공이 넘겨받을 수 있고, 이끄는 사람이 떠나면 다시 정해진다", () => {
    const w = world();
    expect(leaderOf(w.state(), content).id).toBe(w.state().playerId);
    withLeader(w);
    expect(leaderOf(w.state(), content)).toMatchObject({ id: LEADER, why: "계급이 높다" });
    const status = describePlayerState(w.state(), content);
    expect(status).toContain("이끄는 사람:");
    expect(status).toContain("아는 바깥 구역");

    const take = w.executeTool("lead", { leader: "player", why: "주인공이 앞장서겠다고 했다" });
    expect(take.ok, take.ok ? "" : take.error).toBe(true);
    expect(leaderOf(w.state(), content).id).toBe(w.state().playerId);
    // 이끌 수 없는 사람은 거절
    expect(w.executeTool("lead", { leader: "nobody", why: "x" }).ok).toBe(false);
    // 되돌려 주면 다시 분대장
    expect(w.executeTool("lead", { leader: LEADER, why: "길을 아는 사람" }).ok).toBe(true);
    w.ctx().store.append({ type: "companion_left", characterId: LEADER, reason: "test" });
    expect(w.state().lead).toBeNull();
    expect(leaderOf(w.state(), content).id).toBe(w.state().playerId);
  });

  it("같은 계급이면 GM이 leads로 이끄는 사람을 정한다", () => {
    const w = world();
    const mate = content.roles[ROLE]!.squad_mates![0]!;
    w.executeTool("npc_presence", { npc_id: mate, action: "enter" });
    expect(w.executeTool("pair_up", { target: mate, accept: true, why: "같이 간다" }).ok).toBe(true);
    expect(leaderOf(w.state(), content).id).toBe(w.state().playerId);
    const w2 = world();
    w2.executeTool("npc_presence", { npc_id: mate, action: "enter" });
    expect(w2.executeTool("pair_up", { target: mate, accept: true, why: "같이 간다", leads: "밖에 나간 지 오래된 고참" }).ok).toBe(true);
    expect(leaderOf(w2.state(), content)).toMatchObject({ id: mate, why: "밖에 나간 지 오래된 고참" });
  });

  it("주인공이 처음 가는 구역도 이끄는 사람이 알면 move_to 한 번에 간다", () => {
    const w = world();
    withLeader(w);
    expect(leave(w).ok).toBe(true);
    const known = new Set(npcKnownZones(w.state(), content, LEADER));
    const here = w.state().playerZone!;
    const at = currentPlace(w.state(), content);
    const next = neighbors(content, here).find((z) => zoneIds(w).has(z) && known.has(z) && !knowsZone(w.state(), content, z) && roadTo(w.state(), content, z) && roadTo(w.state(), content, z)!.id !== at?.id);
    expect(next).toBeDefined();
    // 주인공이 이끌면 그 길에 서야 한다
    expect(w.executeTool("lead", { leader: "player", why: "시험" }).ok).toBe(true);
    expect(w.executeTool("take_action", act({ move_to: next })).ok).toBe(false);
    // 분대장이 이끌면 간다
    expect(w.executeTool("lead", { leader: LEADER, why: "시험" }).ok).toBe(true);
    const r = w.executeTool("take_action", act({ move_to: next }));
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(w.state().playerZone).toBe(next);
  });

  it("주인공이 모르는 장소는 이끄는 사람을 따라 한 칸씩 간다", () => {
    const w = world();
    withLeader(w);
    expect(leave(w).ok).toBe(true);
    // 주인공이 처음 가는 구역으로 (분대장이 아는 곳)
    const known = new Set(npcKnownZones(w.state(), content, LEADER));
    const next = neighbors(content, w.state().playerZone!).find((z) => known.has(z) && !knowsZone(w.state(), content, z) && content.locations[z]?.kind === "zone");
    expect(next).toBeDefined();
    const moved = w.executeTool("take_action", act({ move_to: next }));
    expect(moved.ok, moved.ok ? "" : moved.error).toBe(true);
    const s = w.state();
    const zone = s.playerZone!;
    const places = placesIn(s, content, zone);
    const here = s.playerPlace;
    const unknown = places.filter((p) => !knowsPlace(s, content, zone, p.id) && npcKnowsPlace(s, content, LEADER, zone, p.id) && !p.jail && !p.gate);
    const adjacent = unknown.find((p) => places.find((x) => x.id === here)?.near.includes(p.id));
    const far = unknown.find((p) => !places.find((x) => x.id === here)?.near.includes(p.id) && p.id !== here);
    if (far) {
      const r = w.executeTool("take_action", act({ place_to: far.id }));
      expect(r.ok).toBe(false);
      expect(text(r)).toContain("한 칸씩");
    }
    if (adjacent) {
      const r = w.executeTool("take_action", act({ place_to: adjacent.id }));
      expect(r.ok, r.ok ? "" : r.error).toBe(true);
      expect(w.state().playerPlace).toBe(adjacent.id);
      expect(knowsPlace(w.state(), content, zone, adjacent.id)).toBe(true);
    }
    expect(!!far || !!adjacent).toBe(true);
  });
});

describe("약속해 둔 동행 (12-380)", () => {
  it("약속한 때 전에는 따라오지 않고, 때가 되어 거점을 나서면 데려올 사람과 함께 따라나선다", () => {
    const w = world();
    const { r, mates } = withLeader(w, { in_hours: 3 });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(w.state().pledges[LEADER]).toMatchObject({ why: "약 구하러 수색에 데려간다", squad: mates });
    expect(w.state().companions).not.toContain(LEADER);
    const status = describePlayerState(w.state(), content);
    expect(status).toContain("약속해 둔 동행");

    wait(w, 4 * 60);
    const out = leave(w);
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(text(out)).toContain("약속해 둔 동행");
    expect(w.state().companions).toContain(LEADER);
    for (const id of mates) expect(w.state().companions).toContain(id);
    expect(w.state().pledges[LEADER]).toBeUndefined();
    expect(leaderOf(w.state(), content).id).toBe(LEADER);
  });

  it("약속한 때 전에 나서면 따라오지 않는다. 하루 넘게 지나면 흐지부지된다", () => {
    const w = world();
    withLeader(w, { in_hours: 5 });
    expect(leave(w).ok).toBe(true);
    expect(w.state().companions).not.toContain(LEADER);
    wait(w, 30 * 60);
    runCompanions(w.ctx());
    expect(w.state().pledges[LEADER]).toBeUndefined();
  });
});

describe("길을 아는 넓이 (12-380)", () => {
  it("수색대 분대장은 3칸, 분대원은 2칸까지 안다", () => {
    const w = world();
    const s = w.state();
    const grunt = content.roles[ROLE]!.squad_mates!.find((id) => s.characters[id]?.occupation?.id === "scavenger" && s.characters[id]?.rank === "grunt");
    const lead = new Set(npcKnownZones(s, content, LEADER));
    expect(lead.has("old_town")).toBe(true);
    expect(lead.has("pharmacy_alley")).toBe(true);
    // 카드에는 가게가 있는 먼 구역(약국 골목)도 실린다
    w.executeTool("npc_presence", { npc_id: LEADER, action: "enter" });
    expect(describePlayerState(w.state(), content)).toContain("약국 골목");
    if (grunt) expect(npcKnownZones(s, content, grunt)).not.toContain("pharmacy_alley");
  });
});

describe("PT50 고침 (12-381)", () => {
  it("임무 없이 붙은 짝은 \"함께 나선 짝\", 이끄는 사람 줄의 조사가 맞다", () => {
    const w = world();
    withLeader(w);
    const status = describePlayerState(w.state(), content);
    expect(status).toContain("함께 나선 짝");
    expect(status).not.toContain("임무 짝");
    expect(status).toMatch(/강태호가 아는 바깥 구역|강태호는 이 근처/);
    expect(status).not.toContain("강태호이");
  });

  it("약속할 때도 데려올 사람을 검사한다 (이끄는 사람보다 계급이 높으면 거절)", () => {
    const w = world();
    w.executeTool("npc_presence", { npc_id: LEADER, action: "enter" });
    const higher = Object.values(w.state().characters).find((c) => content.npcs[c.id] && c.factionId === w.state().characters[LEADER]!.factionId && c.rank === "officer" && inZone(w.state(), content, c.id));
    expect(higher).toBeDefined();
    if (!higher) return;
    w.executeTool("npc_presence", { npc_id: higher.id, action: "enter" });
    const r = w.executeTool("pair_up", { target: LEADER, accept: true, why: "수색", squad: [higher.id], in_hours: 3 });
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("계급이 낮은");
    expect(w.state().pledges[LEADER]).toBeUndefined();
  });

  it("약속해 둔 데려올 사람이 나설 때 없으면 오지 못했다고 알린다", () => {
    const w = world();
    const { mates } = withLeader(w, { in_hours: 1 });
    // 데려올 사람 하나가 그 사이 다른 일로 나갔다
    w.ctx().store.append({ type: "squad_order_given", npcId: mates[0]!, task: "patrol", zone: w.state().playerZone!, until: w.state().time + 24 * 60 });
    wait(w, 2 * 60);
    const out = leave(w);
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(text(out)).toContain("오지 못했다");
    expect(w.state().companions).not.toContain(mates[0]);
  });

  it("무리 밖 사람과의 약속은 언제까지를 함께 남긴다", () => {
    const w = world();
    const me = w.state().characters[w.state().playerId]!;
    const stranger = Object.values(w.state().characters).find((c) => content.npcs[c.id] && c.factionId && c.factionId !== me.factionId && !c.dead);
    expect(stranger).toBeDefined();
    if (!stranger) return;
    w.ctx().store.append({ type: "npc_entered", npcId: stranger.id });
    expect(w.executeTool("pair_up", { target: stranger.id, accept: true, why: "길 안내", in_hours: 2 }).ok).toBe(false);
    const r = w.executeTool("pair_up", { target: stranger.id, accept: true, why: "길 안내", in_hours: 2, until_zone: "old_town" });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(w.state().pledges[stranger.id]).toMatchObject({ untilZone: "old_town" });
    wait(w, 3 * 60);
    // 때가 되면 pair_up을 다시 부르지 않고, 약속에 남은 언제까지로 붙는다 (PT57)
    expect(describePlayerState(w.state(), content)).toContain("pair_up을 다시 부르지 않는다");
  });

  it("leads는 계급이 같을 때만: 분대장을 제치고 주인공이 앞장서려면 lead로", () => {
    const w = world();
    w.executeTool("npc_presence", { npc_id: LEADER, action: "enter" });
    const r = w.executeTool("pair_up", { target: LEADER, accept: true, why: "수색", leads: "player" });
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("lead로");
    expect(w.state().companions).not.toContain(LEADER);
  });
});

describe("무리 동행이면 채비 (12-383)", () => {
  it("무리 사람을 동행으로 청해 붙이면 임무가 아니어도 그 자리에서 지니지 않은 채비를 준다 (PT54: 임무 채비처럼 정한 자리에서)", () => {
    const w = world();
    const me = w.state().playerId;
    // 가진 손전등은 내려놓는다 (지니지 않은 것만 준다)
    const had = w.state().characters[me]!.inventory.flashlight ?? 0;
    if (had) w.ctx().store.append({ type: "item_consumed", holder: me, itemId: "flashlight", quantity: had });
    const { r } = withLeader(w);
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(text(r)).toContain("채비로");
    expect(w.state().characters[me]!.inventory.flashlight ?? 0).toBeGreaterThan(0);
    // 담 밖으로 나서거나 구역을 옮길 때는 다시 주지 않는다
    const out = leave(w);
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(text(out)).not.toContain("채비로");
    const next = neighbors(content, w.state().playerZone!).find((z) => z !== w.state().playerZone && content.locations[z]?.kind === "zone" && npcKnownZones(w.state(), content, LEADER).includes(z));
    if (next) expect(text(w.executeTool("take_action", act({ move_to: next })))).not.toContain("채비로");
  });

  it("약속해 둔 동행이 따라나서면 담 밖으로 나설 때 채비를 준다", () => {
    const w = world();
    const me = w.state().playerId;
    const had = w.state().characters[me]!.inventory.flashlight ?? 0;
    if (had) w.ctx().store.append({ type: "item_consumed", holder: me, itemId: "flashlight", quantity: had });
    const { r } = withLeader(w, { in_hours: 1 });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(text(r)).not.toContain("채비로");
    wait(w, 70);
    const out = leave(w);
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(w.state().companions).toContain(LEADER);
    expect(text(out)).toContain("채비로");
  });

  it("약속해 둔 동행은 거점의 담 밖으로 나서는 장소 이동에서도 따라붙는다 (PT56 f·h)", () => {
    const w = world();
    const zone = w.state().playerZone!;
    const places = placesIn(w.state(), content, zone);
    const gate = places.find((p) => p.gate && p.near.some((n) => depthAt(w.state(), content, n, zone) === 0))!;
    const outside = gate.near.find((n) => depthAt(w.state(), content, n, zone) === 0)!;
    w.ctx().store.append({ type: "place_moved", from: currentPlace(w.state(), content)?.id ?? null, to: gate.id });
    const { r } = withLeader(w, { in_hours: 1 });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    wait(w, 70);
    expect(w.state().companions).not.toContain(LEADER);
    const out = w.executeTool("take_action", act({ place_to: outside }));
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(w.state().playerZone).toBe(zone);
    expect(w.state().companions).toContain(LEADER);
    expect(text(out)).toContain("약속해 둔 동행");
  });

  it("혼자 나서면 채비가 없다", () => {
    const w = world();
    expect(text(leave(w))).not.toContain("채비로");
  });
});

describe("임무의 인원 (12-384)", () => {
  function offered(roleId: string, template: string) {
    const m = new WorldManager({ savesDir: mkdtempSync(join(tmpdir(), "trpg-party-")), content, rngFactory: () => createSeededRng(7) });
    const w = m.create("mcp", roleId, choice);
    const commander = content.roles[roleId]!.commander!;
    w.executeTool("npc_presence", { npc_id: commander, action: "enter" });
    w.ctx().store.append({ type: "missions_offered", day: Math.floor(w.state().time / 1440) + 1, templateIds: [template] });
    return w;
  }

  it("분대원이 분대 임무를 받으면 분대장과 같은 분대 동료가 붙고 분대장이 이끈다. 보고하면 돌아간다", () => {
    expect(content.missions.front_recon!.party).toBe("squad");
    const w = offered(ROLE, "front_recon");
    const r = w.executeTool("assign_mission", { template_id: "front_recon", party: "squad" });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(text(r)).toContain("분대:");
    expect(w.state().companions).toContain(LEADER);
    expect(w.state().bonds[LEADER]).toMatchObject({ kind: "squad" });
    expect(leaderOf(w.state(), content).id).toBe(LEADER);
    const joined = w.state().companions.filter((id) => w.state().bonds[id]?.kind === "squad");
    const rep = w.executeTool("report_mission", { final: true });
    expect(rep.ok, rep.ok ? "" : rep.error).toBe(true);
    for (const id of joined) expect(w.state().companions).not.toContain(id);
  });

  it("분대장이 분대 임무를 받으면 자기 분대가 붙고 주인공이 이끈다", () => {
    const role = content.roles.role_a_squad_leader!;
    const t = Object.values(content.missions).find((m) => m.party === "squad" && role.missions.includes(m.id));
    expect(t).toBeDefined();
    const w = offered("role_a_squad_leader", t!.id);
    const r = w.executeTool("assign_mission", { template_id: t!.id, party: "squad" });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    const squadIds = w.state().companions.filter((id) => role.squad!.includes(id));
    expect(squadIds.length).toBeGreaterThan(0);
    expect(leaderOf(w.state(), content).id).toBe(w.state().playerId);
  });

  it("짝·분대 임무에서 함께 갈 사람을 정하지 않으면 후보(같은 분대 먼저)를 보이고 GM이 정한다 (PT52: 무작위 짝이 의무실에 남기로 한 사람이었다)", () => {
    const w = offered(ROLE, "guard_east_post");
    const r = w.executeTool("assign_mission", { template_id: "guard_east_post" });
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("party");
    expect(activeMissionOf(w.state().missions, w.state().playerId)).toBeUndefined();
    const first = /후보[^:]*: [^(]*\(([a-z_0-9]+)/.exec(text(r))?.[1];
    expect(content.roles[ROLE]!.squad_mates).toContain(first);
    const ok = w.executeTool("assign_mission", { template_id: "guard_east_post", party: [first!] });
    expect(ok.ok, ok.ok ? "" : ok.error).toBe(true);
    expect(w.state().companions).toContain(first);
    // 혼자면 party: []
    const w2 = offered(ROLE, "guard_east_post");
    expect(w2.executeTool("assign_mission", { template_id: "guard_east_post", party: [] }).ok).toBe(true);
    expect(w2.state().companions.filter((id) => w2.state().bonds[id]?.missionId)).toEqual([]);
  });

  it("분대장을 청해 붙일 때 분대원이 이 구역에 있으면 데려갈지(squad) 혼자인지(alone) 꼭 정한다", () => {
    const w = world();
    w.executeTool("npc_presence", { npc_id: LEADER, action: "enter" });
    const none = w.executeTool("pair_up", { target: LEADER, accept: true, why: "수색" });
    expect(none.ok).toBe(false);
    expect(text(none)).toContain("alone");
    const alone = w.executeTool("pair_up", { target: LEADER, accept: true, why: "수색", alone: "분대는 오늘 보초라 혼자 나선다" });
    expect(alone.ok, alone.ok ? "" : alone.error).toBe(true);
    expect(w.state().companions).toContain(LEADER);
    // 혼자 나서는 까닭을 장면에서 말하게 한다
    expect(text(alone)).toContain("분대는 오늘 보초라 혼자 나선다");
    expect(text(alone)).toContain("말없이 넘기지 않는다");
  });
});

describe("같이 움직이면 동행 (12-387, 12-386을 대신)", () => {
  it("같은 무리 사람을 with로만 데리고 거점을 떠나면 거절하고 pair_up을 안내한다", () => {
    const w = world();
    w.executeTool("npc_presence", { npc_id: LEADER, action: "enter" });
    const out = neighbors(content, w.state().playerZone!).find((z) => content.locations[z]?.kind === "zone")!;
    const r = w.executeTool("take_action", act({ move_to: out, with: [LEADER] }));
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("pair_up");
    expect(w.state().playerZone).not.toBe(out);
    // 동행으로 붙이면 나선다
    expect(w.executeTool("pair_up", { target: LEADER, accept: true, why: "수색", alone: "분대는 보초다" }).ok).toBe(true);
    const ok = w.executeTool("take_action", act({ move_to: out }));
    expect(ok.ok, ok.ok ? "" : ok.error).toBe(true);
  });
});

describe("헤어지는 때와 돕는가 (12-387)", () => {
  it("무리 밖 사람은 따라오기만 하는 것이 기본이고, helps로 돕게 할 수 있다", async () => {
    const { helpsMe } = await import("../rules/company.ts");
    const w = world();
    const me = w.state().characters[w.state().playerId]!;
    const strangers = Object.values(w.state().characters).filter((c) => content.npcs[c.id] && c.factionId && c.factionId !== me.factionId && !c.dead).slice(0, 2);
    expect(strangers.length).toBe(2);
    for (const c of strangers) w.ctx().store.append({ type: "npc_entered", npcId: c.id });
    expect(w.executeTool("pair_up", { target: strangers[0]!.id, accept: true, why: "길 안내", parts_at: "hours", for_hours: 3 }).ok).toBe(true);
    expect(w.state().bonds[strangers[0]!.id]).toMatchObject({ helps: false, quiet: true });
    expect(helpsMe(w.state(), content, strangers[0]!.id)).toBe(false);
    expect(w.executeTool("pair_up", { target: strangers[1]!.id, accept: true, why: "호위", parts_at: "stay", helps: true }).ok).toBe(true);
    expect(w.state().bonds[strangers[1]!.id]).toMatchObject({ kind: "kin" });
    expect(helpsMe(w.state(), content, strangers[1]!.id)).toBe(true);
    // 몇 시간이 지나면 갈림길 없이 헤어진다
    wait(w, 4 * 60);
    runCompanions(w.ctx());
    expect(w.state().companions).not.toContain(strangers[0]!.id);
    expect(w.state().companions).toContain(strangers[1]!.id);
  });

  it("같은 무리 사람은 돕는 것이 기본이다", async () => {
    const { helpsMe } = await import("../rules/company.ts");
    const w = world();
    withLeader(w);
    expect(helpsMe(w.state(), content, LEADER)).toBe(true);
  });

  it("헤어지는 때는 장소 이름으로, '닿으면 헤어진다'로 읽힌다. 따라오기만 하는 사람은 동행 줄에 나온다 (PT51)", () => {
    const w = world();
    const me = w.state().characters[w.state().playerId]!;
    const stranger = Object.values(w.state().characters).find((c) => content.npcs[c.id] && c.factionId && c.factionId !== me.factionId && !c.dead)!;
    w.ctx().store.append({ type: "npc_entered", npcId: stranger.id });
    const here = currentPlace(w.state(), content)!;
    const next = here.near[0]!;
    const nextName = placesIn(w.state(), content, w.state().playerZone).find((p) => p.id === next)!.name;
    const r = w.executeTool("pair_up", { target: stranger.id, accept: true, why: "바래다준다", parts_at: "arrive", until_place: next });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(text(r)).toContain(`${nextName}에 닿으면 헤어진다`);
    expect(text(r)).not.toContain("때까지 헤어진다");
    const status = describePlayerState(w.state(), content);
    expect(status).toContain(`${nextName}에 닿을 때까지`);
    expect(status).toContain("따라오기만");
  });

  it("with 거절문은 with로 옮길 수 있는 넷을 다 말한다 (PT51)", () => {
    const w = world();
    w.ctx().store.append({ type: "npc_entered", npcId: LEADER });
    const next = currentPlace(w.state(), content)!.near[0]!;
    const r = w.executeTool("take_action", act({ place_to: next, with: [LEADER] }));
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("옮겨 가는 곳에 이미 있는 사람");
    expect(text(r)).toContain("판정을 건 이동");
  });
});
