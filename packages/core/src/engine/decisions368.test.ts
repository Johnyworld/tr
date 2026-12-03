import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSeededRng } from "../rng.ts";
import { loadRealContent } from "../testing.ts";
import { WorldManager } from "../world/manager.ts";
import { currentPlace } from "../rules/place.ts";
import { passLine } from "../rules/admission.ts";
import { neighbors } from "../sim/war.ts";
import { describePlayerState } from "./context.ts";
import { runCompanions } from "./companionTools.ts";

/** 12-368 함께 걷던 사람 (유소진 판: 두 번 함께 걸은 하늘을 with를 빠뜨려 구시가에 두고 떠났다) */
const content = loadRealContent();
const choice = { name: "서진", gender: "female" as const, abilities: null, portrait: null, traits: [] };

function world() {
  const m = new WorldManager({ savesDir: mkdtempSync(join(tmpdir(), "trpg-368-")), content, rngFactory: () => createSeededRng(5) });
  return m.create("mcp", "role_a_grunt", choice);
}
const act = (input: Record<string, unknown> = {}) => ({
  intent: "행동", check: null, activity: null, deed: null, target: null, narration_summary: null, for_mission: false, ...input,
});

describe("함께 걷던 사람 (12-368)", () => {
  it("같이 움직이는 사람은 동행으로 붙여야 옮기고, 도착하면 헤어진다 (12-387: 12-368 함께 걷던 사람을 대신)", () => {
    const w = world();
    const mate = "a_jiho";
    const r0 = w.executeTool("npc_presence", { npc_id: mate, action: "enter" });
    expect(r0.ok, r0.ok ? "" : r0.error).toBe(true);
    const here = currentPlace(w.state(), content)!;
    const next = here.near[0]!;
    // with로만 데려가면 거절 (시간은 흐르지 않는다)
    const time = w.state().time;
    const r1 = w.executeTool("take_action", act({ place_to: next, with: [mate] }));
    expect(r1.ok).toBe(false);
    expect(!r1.ok && r1.error).toContain("pair_up");
    expect(w.state().time).toBe(time);
    // 바래다주기: 도착하면 헤어지는 동행
    const p = w.executeTool("pair_up", { target: mate, accept: true, why: "옆자리까지 바래다준다", parts_at: "arrive", until_place: next });
    expect(p.ok, p.ok ? "" : p.error).toBe(true);
    expect(w.state().bonds[mate]).toMatchObject({ quiet: true, until: { place: next } });
    const r2 = w.executeTool("take_action", act({ place_to: next }));
    expect(r2.ok, r2.ok ? "" : r2.error).toBe(true);
    runCompanions(w.ctx());
    expect(w.state().companions).not.toContain(mate);
  });

  it("우리 거점에서는 묻지 않고 드나든다는 줄이 상태에 나온다 (출입 허락을 지어내지 않게)", () => {
    const w = world();
    expect(passLine(w.state(), content)).toContain("묻지 않고 드나든다");
    expect(describePlayerState(w.state(), content)).toContain("묻지 않고 드나든다");
    const away = neighbors(content, w.state().playerZone!).find((z) => content.locations[z]?.kind !== "base")!;
    const r = w.executeTool("take_action", act({ move_to: away }));
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    if (w.state().playerZone === away) expect(passLine(w.state(), content)).toBeNull();
  });

  it("짝 없는 임무 중에 장면의 같은 무리 사람을 짝으로 청하면 동행이 되고, 보고하면 돌아간다 (12-370)", () => {
    const w = world();
    const commander = content.roles.role_a_grunt!.commander!;
    w.executeTool("npc_presence", { npc_id: commander, action: "enter" });
    const tid = w.state().offers!.templateIds.find((id) => (content.missions[id]?.party ?? "solo") === "solo")!;
    expect(w.executeTool("assign_mission", { party: [], template_id: tid }).ok).toBe(true);
    expect(Object.values(w.state().bonds).some((b) => b.kind === "buddy")).toBe(false);
    const me = w.state().characters[w.state().playerId]!;
    // 계급이 달라도 청할 수 있다 (길잡이)
    const mate = Object.values(w.state().characters).find((c) => content.npcs[c.id] && c.factionId === me.factionId && c.id !== commander && c.id !== me.id && (w.state().known[me.id] ?? []).includes(c.id) && !c.dead)!.id;
    // 장면에 없으면 거절
    expect(w.executeTool("pair_up", { target: mate, accept: true, why: "길잡이" }).ok).toBe(false);
    w.executeTool("npc_presence", { npc_id: mate, action: "enter" });
    // 청해서 붙일 때는 왜 같이 가는지를 적는다 (12-380. 임무를 준 사람도 받아들이면 붙는다: leadOuting.test.ts)
    expect(w.executeTool("pair_up", { target: mate, accept: true }).ok).toBe(false);
    const r = w.executeTool("pair_up", { target: mate, accept: true, why: "길잡이" });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(w.state().companions).toContain(mate);
    const rep = w.executeTool("report_mission", { final: true });
    expect(rep.ok, rep.ok ? "" : rep.error).toBe(true);
    expect(w.state().companions).not.toContain(mate);
  });
});
