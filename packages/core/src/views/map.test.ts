import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorldManager } from "../world/manager.ts";
import { loadRealContent } from "../testing.ts";
import { buildMapView, mapKeys, renderMapAscii, visitedZones, type MapNode, type MapView } from "./map.ts";
import { runCommand } from "../commands/commands.ts";

/** 지도 (12-201): 가 본 곳과 그 이웃만 */
const content = { ...loadRealContent(), storylets: {} };
const make = () => new WorldManager({ savesDir: mkdtempSync(join(tmpdir(), "trpg-map-")), content, rngFactory: () => () => 0.5 }).create("mcp", "role_l_wanderer");

describe("지도 (12-201)", () => {
  it("처음에는 지금 있는 곳과 맞닿은 곳만, 가 본 곳이 늘면 함께 늘어난다", () => {
    const w = make();
    const start = w.state().playerZone!;
    const first = buildMapView(w.state(), content)!;
    expect(first.nodes.find((n) => n.id === start)?.state).toBe("here");
    expect(first.nodes.filter((n) => n.state !== "seen").map((n) => n.id)).toEqual([start]);
    // 가 보지 않은 먼 곳은 싣지 않는다
    expect(first.nodes.some((n) => n.id === "prison")).toBe(false);
    const next = first.nodes.find((n) => n.state === "seen")!.id;
    w.ctx().store.append({ type: "zone_moved", from: start, to: next });
    const after = buildMapView(w.state(), content)!;
    expect(after.nodes.find((n) => n.id === start)?.state).toBe("visited");
    expect(after.nodes.find((n) => n.id === next)?.state).toBe("here");
    expect(visitedZones(w.state())).toEqual(expect.arrayContaining([start, next]));
  });

  it("가 보지 않은 곳은 이름도 거점 표시도 없고, 길은 가 본 곳에 닿은 것만", () => {
    const w = make();
    const map = buildMapView(w.state(), content)!;
    for (const n of map.nodes) if (n.state === "seen") expect([n.base, n.name, n.label]).toEqual([false, "", ""]);
    const known = new Set(map.nodes.filter((n) => n.state !== "seen").map((n) => n.id));
    for (const [a, b] of map.edges) expect(known.has(a) || known.has(b)).toBe(true);
  });

  it("?지도에 가 본 곳 목록이 나온다", () => {
    const w = make();
    const text = runCommand("?지도", { state: w.state(), content, summaries: [] });
    expect(text).toContain("가 본 곳");
    expect(text).toContain(content.locations[w.state().playerZone!]!.name);
  });

  it("글자 지도: 지금 여기는 @, 가 보지 않은 곳은 ?, 그림 안에는 한글이 없고 길은 가로·세로만 (12-374)", () => {
    const w = make();
    const view = buildMapView(w.state(), content)!;
    const art = renderMapAscii(view);
    expect(art).toContain("@");
    expect(art).toContain("?");
    const drawing = art.split("\n\n")[0]!;
    expect(drawing).not.toMatch(/[가-힣]/);
    expect(drawing).not.toMatch(/[\\/]/);
    // 채팅 ?지도에 글자 그림과 가 본 곳 목록이 함께 나온다
    const text = runCommand("?지도", { state: w.state(), content, summaries: [] });
    expect(text).toContain(art);
    expect(text).toContain(`  @ ${content.locations[w.state().playerZone!]!.name}`);
  });

  it("가 본 곳은 읽는 순서로 A, B, C…, 목록에 같은 글자", () => {
    const w = make();
    const start = w.state().playerZone!;
    const next = buildMapView(w.state(), content)!.nodes.find((n) => n.state === "seen")!.id;
    w.ctx().store.append({ type: "zone_moved", from: start, to: next });
    const keys = mapKeys(buildMapView(w.state(), content)!);
    expect([keys.get(next), keys.get(start)]).toEqual(["@", "A"]);
    const text = runCommand("?지도", { state: w.state(), content, summaries: [] });
    expect(text).toContain(`  A ${content.locations[start]!.name}`);
  });

  it("두 길이 그냥 가로지르면 |, 꺾이면 . ', 갈리는 곳만 +", () => {
    const node = (id: string, x: number, y: number): MapNode => ({ id, name: id, label: id, x, y, state: "visited", base: false, isolated: false });
    const cross: MapView = { title: "", nodes: [node("w", 0, 50), node("e", 100, 50), node("n", 50, 0), node("s", 50, 100)], edges: [["w", "e"], ["n", "s"]], factions: [], parties: [] };
    const art = renderMapAscii(cross, 11, 5).split("\n\n")[0]!;
    expect(art.split("\n")[2]).toMatch(/^[A-Z]----\|----[A-Z]$/);
    expect(art).not.toContain("+");
    const bend: MapView = { title: "", nodes: [node("a", 0, 0), node("b", 100, 100)], edges: [["a", "b"]], factions: [], parties: [] };
    const bent = renderMapAscii(bend, 5, 3).split("\n\n")[0]!;
    expect(bent).toMatch(/[.']/);
    expect(bent).not.toContain("+");
    const fork: MapView = { title: "", nodes: [node("a", 0, 50), node("b", 100, 0), node("c", 100, 100), node("d", 100, 50)], edges: [["a", "b"], ["a", "c"], ["a", "d"]], factions: [], parties: [] };
    expect(renderMapAscii(fork, 5, 3)).toContain("+");
  });

  it("가 본 곳에는 아는 주인: 지금 있는 곳은 지금 것, 떠난 곳은 마지막으로 보거나 들은 것 (12-336)", () => {
    const w = make();
    const start = w.state().playerZone!;
    const next = buildMapView(w.state(), content)!.nodes.find((n) => n.state === "seen")!.id;
    w.ctx().store.append({ type: "zone_moved", from: start, to: next });
    // 떠난 뒤 다른 무리가 차지했다는 소문을 들었다 (진짜 주인은 그대로)
    w.ctx().store.append({ type: "zone_heard", zone: start, owner: "faction_c" });
    const view = buildMapView(w.state(), content)!;
    const left = view.nodes.find((n) => n.id === start)!;
    expect([left.owner, left.ownerNow]).toEqual(["faction_c", false]);
    expect(w.state().zones[start]?.owner ?? null).not.toBe("faction_c");
    const here = view.nodes.find((n) => n.id === next)!;
    expect([here.owner, here.ownerNow]).toEqual([w.state().zones[next]?.owner ?? null, true]);
    // 가 보지 않은 곳은 주인을 싣지 않는다
    for (const n of view.nodes) if (n.state === "seen") expect(n.owner).toBeUndefined();
    expect(view.factions.map((f) => f.id)).toContain("faction_c");
  });

  it("본·들은 부대는 그곳에 하루 동안, 목표는 싣지 않는다 (12-336)", () => {
    const w = make();
    const state = w.state();
    const zone = state.playerZone!;
    const intel = { faction: "faction_c", kind: "raid", goal: "secret_goal", plan: null, size: 12, at: state.time - 60, zone };
    const view = buildMapView({ ...state, partyIntel: { p1: intel, old: { ...intel, at: state.time - 2 * 24 * 60 }, nozone: { ...intel, zone: undefined } } }, content)!;
    expect(view.parties.map((p) => [p.key, p.zone, p.force])).toEqual([["p1", zone, "열 명 남짓"]]);
    expect(JSON.stringify(view)).not.toContain("secret_goal");
  });
});
