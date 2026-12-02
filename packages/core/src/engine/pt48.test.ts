import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { GameEvent } from "../game/state.ts";
import { fromFactionHeld } from "../rules/entrusted.ts";
import { currentPlace, resolvePlace, zoneOf } from "../rules/place.ts";
import { loadRealContent } from "../testing.ts";
import { WorldManager } from "../world/manager.ts";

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
