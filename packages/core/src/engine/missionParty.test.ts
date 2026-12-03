import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSeededRng } from "../rng.ts";
import { loadRealContent } from "../testing.ts";
import { WorldManager } from "../world/manager.ts";
import { leaderOf } from "../rules/company.ts";
import { activeMissionOf, IMPROVISED_MISSION } from "../game/missions.ts";
import { currentPlace } from "../rules/place.ts";
import { describePlayerState } from "./context.ts";

/** 12-389 함께 나가는 사람과 즉흥 임무 (되돌린 유소진 판: 짝 임무에 무작위 짝 허세린이 붙고, 분대장은 따로 길잡이로 붙었다) */
const content = loadRealContent();
const choice = { name: "서진", gender: "female" as const, abilities: null, portrait: null, traits: [] };

function world(role = "role_a_grunt") {
  const m = new WorldManager({ savesDir: mkdtempSync(join(tmpdir(), "trpg-389-")), content, rngFactory: () => createSeededRng(9) });
  return m.create("mcp", role, choice);
}
type W = ReturnType<typeof world>;
const enter = (w: W, ...ids: string[]) => { for (const id of ids) w.ctx().store.append({ type: "npc_entered", npcId: id }); };
const text = (r: unknown) => JSON.stringify(r);
const improv = (input: Record<string, unknown> = {}) => ({
  title: "분대 수색에 붙어 약 찾기", briefing: "태호 분대가 수색 나가는 데 붙어 약을 찾아 와라.", where: "outside", checks: ["sense_danger", "scavenge"], bring: "medicine", urgency: "normal", ...input,
});
const TAEHO = content.roles.role_a_grunt!.commander!;
const MATES = content.roles.role_a_grunt!.squad_mates!;

describe("즉흥 임무 (12-389)", () => {
  it("상관이 즉흥 임무를 내리면 GM이 정한 사람이 붙고, 기한·창고 몫은 코드가 정한다", () => {
    const w = world();
    enter(w, TAEHO, ...MATES);
    const r = w.executeTool("improvise_mission", improv({ party: [TAEHO], squad: "all" }));
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    const m = activeMissionOf(w.state().missions, w.state().playerId)!;
    expect(m.templateId).toBe(IMPROVISED_MISSION);
    expect(m.requirements).toHaveLength(3);
    expect(m.improv?.where).toBe("outside");
    expect(m.deadline).toBeGreaterThan(w.state().time);
    const joined = w.state().companions.filter((id) => w.state().bonds[id]?.missionId === m.id);
    expect(joined).toContain(TAEHO);
    expect(joined.length).toBeGreaterThan(1);
    expect(leaderOf(w.state(), content).id).toBe(TAEHO);
    expect(text(r)).toContain("함께 나가는 사람");
  });

  it("하루 한 번, 쓸 수 없는 판정·곳은 거절한다", () => {
    const w = world();
    enter(w, TAEHO);
    expect(text(w.executeTool("improvise_mission", improv({ checks: ["no_such_move"] })))).toContain("쓸 수 있는 판정");
    expect(w.executeTool("improvise_mission", improv({ where: "nowhere" })).ok).toBe(false);
    expect(w.executeTool("improvise_mission", improv()).ok).toBe(true);
    const id = activeMissionOf(w.state().missions, w.state().playerId)!.id;
    w.ctx().store.append({ type: "mission_abandoned", missionId: id, merit: 0, reason: "시험", disobedience: false });
    expect(text(w.executeTool("improvise_mission", improv()))).toContain("하루 한 번");
  });

  it("party를 비우면 혼자 가고, 보고하면 끝난다", () => {
    const w = world();
    enter(w, TAEHO);
    expect(w.executeTool("improvise_mission", improv({ where: null, checks: ["scavenge"], bring: null })).ok).toBe(true);
    expect(w.state().companions.filter((id) => w.state().bonds[id]?.missionId)).toEqual([]);
    const rep = w.executeTool("report_mission", { final: true });
    expect(rep.ok, rep.ok ? "" : rep.error).toBe(true);
    expect(activeMissionOf(w.state().missions, w.state().playerId)).toBeUndefined();
  });
});

describe("임무에 함께 나가는 사람 (12-389)", () => {
  it("상관보다 계급이 높거나 같은 사람은 보낼 수 없다. 상관 자신은 된다", () => {
    const w = world();
    const officer = Object.values(w.state().characters).find((c) => c.factionId === w.state().characters[TAEHO]!.factionId && c.rank === "officer" && !c.dead)!;
    enter(w, TAEHO, officer.id);
    const r = w.executeTool("improvise_mission", improv({ party: [officer.id] }));
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("보낼 수 없다");
  });

  it("분대장을 넣으면 분대를 통째로·몇 명·혼자를 꼭 정한다", () => {
    const w = world();
    enter(w, TAEHO, ...MATES);
    const r = w.executeTool("improvise_mission", improv({ party: [TAEHO] }));
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("squad: \\\"all\\\"");
    const ok = w.executeTool("improvise_mission", improv({ party: [TAEHO], alone: "분대는 보초 교대다" }));
    expect(ok.ok, ok.ok ? "" : ok.error).toBe(true);
    expect(text(ok)).toContain("분대는 보초 교대다");
    expect(w.state().companions).toEqual(expect.arrayContaining([TAEHO]));
    expect(w.state().companions.some((id) => MATES.includes(id))).toBe(false);
  });

  it("간부가 다른 분대를 통째로 보낼 수 있다 (분대장 주인공, 상관 한도윤)", () => {
    const w = world("role_a_squad_leader");
    const giver = content.roles.role_a_squad_leader!.commander!;
    enter(w, giver, TAEHO, ...MATES);
    const r = w.executeTool("improvise_mission", improv({ party: [TAEHO], squad: "all" }));
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    const m = activeMissionOf(w.state().missions, w.state().playerId)!;
    expect(m.giverId).toBe(giver);
    expect(w.state().companions.filter((id) => w.state().bonds[id]?.missionId === m.id)).toContain(TAEHO);
  });

  it("목록 임무에도 party를 주면 무작위 짝 대신 그 사람이 붙는다", () => {
    const w = world();
    enter(w, TAEHO, ...MATES);
    const tid = w.state().offers!.templateIds.find((id) => content.missions[id]?.party === "pair");
    expect(tid).toBeDefined();
    const r = w.executeTool("assign_mission", { template_id: tid!, party: [MATES[1]!] });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    const m = activeMissionOf(w.state().missions, w.state().playerId)!;
    expect(w.state().companions.filter((id) => w.state().bonds[id]?.missionId === m.id)).toEqual([MATES[1]]);
  });

  it("먼저 pair_up으로 붙은 같은 무리 동행이 있으면 그 사람이 임무에 묶이고 무작위 짝은 붙지 않는다", () => {
    const w = world();
    enter(w, TAEHO, ...MATES);
    expect(w.executeTool("pair_up", { target: TAEHO, accept: true, why: "약 찾기 수색", alone: "분대는 보초다" }).ok).toBe(true);
    const tid = w.state().offers!.templateIds.find((id) => content.missions[id]?.party === "pair")!;
    const r = w.executeTool("assign_mission", { template_id: tid });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    const m = activeMissionOf(w.state().missions, w.state().playerId)!;
    expect(w.state().companions.filter((id) => w.state().bonds[id]?.missionId === m.id)).toEqual([TAEHO]);
    expect(w.state().companions.length).toBe(1 + w.state().companions.filter((id) => w.state().bonds[id]?.kind === "animal").length);
  });

  it("분대가 정해진 분대장은 자기 분대원만 데려온다 (PT53 h: 3분대 문하늘을 강태호가 데려갔다)", () => {
    const w = world();
    const other = content.roles.role_a_squad_leader!.squad!.find((id) => !MATES.includes(id))!;
    enter(w, TAEHO, ...MATES, other);
    const r = w.executeTool("improvise_mission", improv({ party: [TAEHO], squad: [MATES[0]!, other] }));
    expect(r.ok).toBe(false);
    expect(text(r)).toContain("분대원이 아니다");
    expect(w.executeTool("pair_up", { target: TAEHO, accept: true, why: "수색", squad: [other] }).ok).toBe(false);
  });

  it("즉흥 임무의 판정은 한글 이름으로 적어도 id로 받는다", () => {
    const w = world();
    enter(w, TAEHO);
    const labels = ["sense_danger", "scavenge"].map((id) => content.scenario.moves.find((m) => m.id === id)!.label);
    const r = w.executeTool("improvise_mission", improv({ checks: labels }));
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(activeMissionOf(w.state().missions, w.state().playerId)!.requirements.slice(0, 2).map((q) => ("check" in q ? q.check : ""))).toEqual(["sense_danger", "scavenge"]);
  });

  it("판정 없이 장소만 옮기는 이동은 for_mission이 붙어도 거절하지 않는다 (PT53 a·h)", () => {
    const w = world();
    enter(w, TAEHO);
    expect(w.executeTool("improvise_mission", improv({ party: [] })).ok).toBe(true);
    const next = currentPlace(w.state(), content)!.near[0]!;
    const r = w.executeTool("take_action", { intent: "옮긴다", check: null, activity: null, deed: null, target: null, narration_summary: null, for_mission: true, place_to: next });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
  });

  it("장면의 분대장 카드에 분대원과 지금 나설 수 있는지가 나온다 (PT55)", () => {
    const w = world();
    enter(w, TAEHO);
    const line = describePlayerState(w.state(), content).split("\n").find((l) => l.includes("이 인물의 분대원"));
    expect(line).toBeDefined();
    for (const id of MATES) expect(line).toContain(id);
    // 아는 바깥 구역이 두 칸 이상이면 첫 이웃을 붙인다 (PT56 c·i: 반대쪽으로 먼저 갔다)
    const outer = describePlayerState(w.state(), content).split("\n").find((l) => l.includes("이 인물이 아는 바깥 구역"));
    expect(outer).toMatch(/\d칸, [^,)]+ 지나/);
  });

  it("짝 임무 후보 거절에 장면의 분대장을 따라가는 길도 보인다 (PT57 a·b)", () => {
    const w = world("role_a_squad_leader");
    const giver = content.roles.role_a_squad_leader!.commander!;
    enter(w, giver, TAEHO);
    w.ctx().store.append({ type: "missions_offered", day: Math.floor(w.state().time / 1440) + 1, templateIds: ["guard_east_post"] });
    const r = w.executeTool("assign_mission", { template_id: "guard_east_post" });
    expect(r.ok).toBe(false);
    expect(text(r)).toContain(`party: [\\"${TAEHO}\\"]`);
  });

  it("약속 전에 거점 안을 옮기면 약속이 그대로라고 알린다 (PT57 h·i)", () => {
    const w = world();
    enter(w, TAEHO);
    expect(w.executeTool("pair_up", { target: TAEHO, accept: true, why: "수색", alone: "분대는 보초다", in_hours: 2 }).ok).toBe(true);
    const next = currentPlace(w.state(), content)!.near[0]!;
    const r = w.executeTool("take_action", { intent: "옮긴다", check: null, activity: null, deed: null, target: null, narration_summary: null, for_mission: false, place_to: next });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(text(r)).toContain("약속은 그대로다");
    expect(text(r)).not.toMatch(/원래 자리에 남았다: [^\n]*강태호/);
  });

  it("먼저 pair_up으로 붙인 분대원을 임무의 squad에 다시 적어도 받는다 (PT59 g)", () => {
    const w = world();
    enter(w, TAEHO, ...MATES);
    expect(w.executeTool("pair_up", { target: TAEHO, accept: true, why: "수색", squad: [MATES[0]!] }).ok).toBe(true);
    const r = w.executeTool("improvise_mission", improv({ party: [TAEHO], squad: [MATES[0]!] }));
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    const m = activeMissionOf(w.state().missions, w.state().playerId)!;
    expect(w.state().companions.filter((id) => w.state().bonds[id]?.missionId === m.id)).toEqual(expect.arrayContaining([TAEHO, MATES[0]!]));
  });
});
