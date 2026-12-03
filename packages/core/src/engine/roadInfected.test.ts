import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isInfected } from "../game/kinds.ts";
import { currentPlace } from "../rules/place.ts";
import { WorldManager } from "../world/manager.ts";
import { loadRealContent, stepToRoad } from "../testing.ts";

/** 길 끝의 감염체와 곁의 감염체 (12-398) */
const base = loadRealContent();
// 길 위의 일(이야기)은 빼고 본다: 이야기가 열리면 감염체 굴림은 하지 않는다
const content = { ...base, storylets: {} };
const make = (roll: number) =>
  new WorldManager({ savesDir: mkdtempSync(join(tmpdir(), "trpg-roadinf-")), content, rngFactory: () => () => roll }).create("mcp", "role_a_grunt");
type World = ReturnType<typeof make>;
const act = (w: World, extra: Record<string, unknown>) =>
  w.executeTool("take_action", { intent: "행동", check: null, activity: null, deed: null, target: null, narration_summary: null, for_mission: false, ...extra });
const go = (w: World, to: string) => (stepToRoad(w, to), act(w, { intent: "이동", move_to: to }));
const infectedHere = (w: World) => w.state().scene.present.filter((id) => isInfected(content, w.state().characters[id]));
const press = (w: World, zone: string, level: number) => w.ctx().store.append({ type: "infestation_changed", zone, level, cause: "소음" });

describe("길 끝의 감염체", () => {
  it("압력이 있는 구역에 닿으면 감염체가 장면에 들어오고, 누가 먼저 알아챘는지 굴린다", () => {
    const w = make(0);
    press(w, "bus_depot", 2);
    const out = go(w, "bus_depot");
    expect(out.ok).toBe(true);
    expect(infectedHere(w).length).toBeGreaterThanOrEqual(1);
    // 난수 0이면 주사위가 1·1이라 먼저 들킨다
    expect(out.ok && out.resultText).toContain("닿는 길 끝에 감염체가 있다");
    expect(out.ok && out.resultText).toContain("먼저 들켰다");
  });

  it("압력 1 구역에도 가끔 한 단계 위의 감염체가 섞인다 (step_up)", () => {
    const w = make(0);
    press(w, "bus_depot", 1);
    go(w, "bus_depot");
    const templates = infectedHere(w).map((id) => w.state().characters[id]?.extra?.template);
    // 압력 1에서는 기어다니는 것만 나올 수 있지만, 난수 0이면 step_up에 걸려 압력 2의 틀에서 고른다
    expect(templates.some((t) => (content.extras[t ?? ""]?.appears?.min_infested ?? 0) >= 2)).toBe(true);
  });

  it("압력이 0인 구역과 확률을 넘긴 굴림에서는 나오지 않는다", () => {
    const quiet = make(0);
    press(quiet, "bus_depot", 0);
    go(quiet, "bus_depot");
    expect(infectedHere(quiet)).toEqual([]);
    const lucky = make(0.99);
    press(lucky, "bus_depot", 3);
    go(lucky, "bus_depot");
    expect(infectedHere(lucky)).toEqual([]);
  });
});

describe("장소를 옮길 때의 감염체", () => {
  it("구역 안에서 장소를 옮겨도 칸마다 낮은 확률로 굴린다 (실내도)", () => {
    const w = make(0);
    press(w, "bus_depot", 0);
    go(w, "bus_depot");
    expect(infectedHere(w)).toEqual([]);
    press(w, "bus_depot", 2);
    // 모르는 칸은 문 번호로 간다
    const out = act(w, { intent: "옆 문으로 들어간다", place_to: "문1" });
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(infectedHere(w).length).toBeGreaterThanOrEqual(1);
    expect(out.ok && out.resultText).toContain(`${currentPlace(w.state(), content)!.name}에 감염체가 있다`);
  });
});

describe("압력 0의 장소 이동", () => {
  it("구역에 닿을 때는 나오지 않지만, 장소를 옮기면 가끔 기어다니는 것만 나온다", () => {
    const w = make(0);
    press(w, "bus_depot", 0);
    go(w, "bus_depot");
    expect(infectedHere(w)).toEqual([]);
    const out = act(w, { intent: "옆 문으로 들어간다", place_to: "문1" });
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    const templates = infectedHere(w).map((id) => w.state().characters[id]?.extra?.template);
    expect(templates.length).toBeGreaterThanOrEqual(1);
    expect(templates.every((t) => (content.extras[t ?? ""]?.appears?.min_infested ?? 0) <= 1)).toBe(true);
  });
});

describe("곁의 감염체는 기다려 주지 않는다", () => {
  const withInfected = () => {
    const w = make(0.99);
    const spawned = w.executeTool("spawn_extra", { template: "infected_hungry", label: "굶주린 감염체", gender: null, age: null });
    expect(spawned.ok).toBe(true);
    return { w, id: infectedHere(w)[0]! };
  };

  it("감염체를 상대로 하지 않는 손일(치료)은 막는다", () => {
    const { w } = withInfected();
    const out = act(w, { intent: "지혈한다", treatment: { item: null, target: null }, check: { move: "first_aid", stat: "intellect", difficulty: "normal", opponent: null, harm_on_failure: "none" } });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toContain("곁에 감염체가 덤벼든다");
  });

  it("판정 없이 구역을 떠나지 못한다", () => {
    const w = make(0.99);
    stepToRoad(w, "bus_depot");
    expect(w.executeTool("spawn_extra", { template: "infected_hungry", label: "굶주린 감염체", gender: null, age: null }).ok).toBe(true);
    const out = act(w, { intent: "떠난다", move_to: "bus_depot" });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toContain("그냥 걸어 나갈 수 없다");
  });

  it("중상이어도 막는다: 걷고 싸우는 몸이다 (PT60 a·b)", () => {
    const w = make(0.99);
    stepToRoad(w, "bus_depot");
    expect(w.executeTool("spawn_extra", { template: "infected_hungry", label: "굶주린 감염체", gender: null, age: null }).ok).toBe(true);
    expect(w.runCheat("~set harm serious").ok).toBe(true);
    const leave = act(w, { intent: "떠난다", move_to: "bus_depot" });
    expect(!leave.ok && leave.error).toContain("그냥 걸어 나갈 수 없다");
    const rest = act(w, { intent: "쉰다", activity: { kind: "rest", until: null } });
    expect(!rest.ok && rest.error).toContain("곁에 위협이 있다");
  });

  it("치료 활동·마시기·물건 쓰기도 손일이다 (PT60 b·c)", () => {
    const { w } = withInfected();
    const treat = act(w, { intent: "몸을 돌본다", activity: { kind: "treat", until: null } });
    expect(!treat.ok && treat.error).toContain("곁에 감염체가 덤벼든다");
    const drink = act(w, { intent: "물을 마신다", drink: true });
    expect(!drink.ok && drink.error).toContain("곁에 감염체가 덤벼든다");
    expect(w.runCheat("~give firewood 1").ok).toBe(true);
    const fire = act(w, { intent: "불을 피운다", use_item: "firewood" });
    expect(!fire.ok && fire.error).toContain("곁에 감염체가 덤벼든다");
  });

  it("그 감염체를 상대로 위험을 건 판정 안에서는 손을 쓸 수 있다", () => {
    const { w, id } = withInfected();
    expect(w.runCheat("~set harm light").ok).toBe(true);
    expect(w.runCheat("~give bandage 1").ok).toBe(true);
    const out = act(w, { intent: "물러서며 상처를 싸맨다", treatment: { item: "bandage", target: null }, check: { move: "first_aid", stat: "intellect", difficulty: "normal", opponent: id, harm_on_failure: "light", harm_kind: "bite" } });
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
  });
});
