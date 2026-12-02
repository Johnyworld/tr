import { describe, expect, it } from "vitest";
import { createTestWorld } from "../testing.ts";
import { describeSharedHistory } from "./sharedHistory.ts";
import type { TurnSummary } from "./log.ts";
import { RECAP_SCENES, SCENE_NUDGE_TURNS, SCENE_SUMMARY_MAX } from "../world/world.ts";

const NO_ACTION = { check: null, activity: null, deed: null, target: null, narration_summary: null, for_mission: false };

const at = (s: Partial<TurnSummary> & { text: string; time: number }): TurnSummary => ({ kind: "scene", turn: 1, mode: "mcp", characterId: "player", ...s });

describe("함께 겪은 일 (12-371)", () => {
  it("요약에 그때 장면에 있던 사람과 구역을 꼬리표로 단다", () => {
    const w = createTestWorld("mcp");
    w.executeTool("npc_presence", { npc_id: "npc_leader", action: "enter" });
    w.recordSummary("scene", "분대장과 순찰 계획을 짰다.");
    const [s] = w.summaries({ kind: "scene" });
    expect(s!.people).toContain("npc_leader");
    expect(s!.zone).toBe(w.state().playerZone);
  });

  it("장면에 있는 아는 사람의 지난 요약을 장면 정보에 붙인다", () => {
    const w = createTestWorld("mcp");
    w.executeTool("npc_presence", { npc_id: "npc_leader", action: "enter" });
    w.recordSummary("scene", "분대장이 내일 새벽 다리를 보러 가자고 했다.");
    w.executeTool("take_action", { ...NO_ACTION, intent: "걷는다" });
    expect(w.sceneForGm()).toContain("함께 겪은 일");
    expect(w.sceneForGm()).toContain("분대장이 내일 새벽 다리를 보러 가자고 했다.");
  });

  it("꼬리표가 없는 옛 요약은 주인공이 아는 이름으로 찾는다. 꼬리표가 있으면 꼬리표만 본다", () => {
    const w = createTestWorld("mcp");
    w.executeTool("npc_presence", { npc_id: "npc_leader", action: "enter" });
    const s = w.state();
    const name = s.characters.npc_leader!.name;
    const old = at({ text: `${name}에게 빚을 졌다.`, time: s.time });
    const taggedElse = at({ text: `${name} 이야기를 들었지만 그 사람은 없었다.`, time: s.time, people: [], zone: s.playerZone });
    const text = describeSharedHistory(s, w.content, [old, taggedElse]);
    expect(text).toContain("빚을 졌다");
    expect(text).not.toContain("그 사람은 없었다");
  });

  it("지금 구역에서 전에 있었던 일은 이번에 머무는 동안의 요약을 빼고 붙인다", () => {
    const w = createTestWorld("mcp");
    const s = w.state();
    const here = s.playerZone!;
    const list = [
      at({ text: "예전에 여기서 불을 피웠다.", time: s.time, people: [], zone: here }),
      at({ text: "다른 곳에 다녀왔다.", time: s.time, people: [], zone: "elsewhere" }),
      at({ text: "방금 여기 돌아왔다.", time: s.time, people: [], zone: here }),
    ];
    const text = describeSharedHistory(s, w.content, list);
    expect(text).toContain("예전에 여기서 불을 피웠다.");
    expect(text).not.toContain("방금 여기 돌아왔다.");
    expect(text).not.toContain("다른 곳에 다녀왔다.");
  });

  it("턴 요약 꼬리표는 그 턴 내내 있던 사람으로, 장면 요약은 그 장면 동안 곁에 있던 사람을 합친다 (PT47·48·49)", () => {
    const w = createTestWorld("mcp");
    // 행동이 장면에 들인 사람에게 그 앞 일이 붙지 않는다
    const out = w.executeTool("take_action", { ...NO_ACTION, intent: "혼자 둘러본다", narration_summary: "혼자 창고를 둘러봤다." });
    expect(out.ok).toBe(true);
    w.executeTool("npc_presence", { npc_id: "npc_leader", action: "enter" });
    const turn = w.summaries({ kind: "turn" }).at(-1)!;
    expect(turn.people).not.toContain("npc_leader");
    w.executeTool("take_action", { ...NO_ACTION, intent: "분대장과 말한다", narration_summary: "분대장이 다가왔다." });
    // 직전 턴(혼자 둘러본 턴)이 시작될 때 없던 사람에게는 그 턴 요약이 붙지 않는다
    expect(w.summaries({ kind: "turn" }).at(-1)!.people).not.toContain("npc_leader");
    w.executeTool("take_action", { ...NO_ACTION, intent: "계속 말한다", narration_summary: "분대장과 순찰을 얘기했다." });
    expect(w.summaries({ kind: "turn" }).at(-1)!.people).toContain("npc_leader");
    w.executeTool("npc_presence", { npc_id: "npc_leader", action: "leave" });
    w.recordSummary("scene", "분대장과 순찰 계획을 짰다.");
    expect(w.summaries({ kind: "scene" }).at(-1)!.people).toContain("npc_leader");
  });

  it("같은 요약이 여러 사람에게 실리면 한 번만 싣는다", () => {
    const w = createTestWorld("mcp");
    const s = w.state();
    const ids = Object.keys(s.characters).filter((id) => id !== s.playerId && !s.characters[id]!.extra).slice(0, 2);
    expect(ids).toHaveLength(2);
    const st = { ...s, known: { ...s.known, [s.playerId]: [...(s.known[s.playerId] ?? []), ...ids] }, scene: { ...s.scene, present: ids } };
    const text = describeSharedHistory(st, w.content, [at({ text: "둘과 함께 담을 고쳤다.", time: s.time, people: ids, zone: "elsewhere" })]);
    expect(text.split("둘과 함께 담을 고쳤다.").length - 1).toBe(1);
    expect(text).toContain("줄과 같은 일");
  });

  it("한 구역에 오래 머물면 이번 머묾의 지난 장면 요약도 '전에 있었던 일'에 최근 것부터 든다 (PT48 h)", () => {
    const w = createTestWorld("mcp");
    const s = w.state();
    const here = s.playerZone!;
    const list = [
      at({ text: "첫날 아침.", time: s.time - 3000, people: [], zone: here, kind: "turn" }),
      at({ text: "첫날 낮.", time: s.time - 2900, people: [], zone: here, kind: "turn" }),
      at({ text: "사흘째 회의를 했다.", time: s.time - 1000, people: [], zone: here }),
      at({ text: "방금 밥을 먹었다.", time: s.time - 10, people: [], zone: here, kind: "turn" }),
    ];
    const text = describeSharedHistory(s, w.content, list);
    expect(text).toContain("사흘째 회의를 했다.");
    expect(text).not.toContain("방금 밥을 먹었다.");
  });

  it("다른 주인공의 요약은 붙지 않는다 (원칙 4: world.summaries는 현재 주인공의 것만)", () => {
    const w = createTestWorld("mcp");
    w.executeTool("npc_presence", { npc_id: "npc_leader", action: "enter" });
    w.recordSummary("scene", "분대장과 비밀 약속을 했다.");
    expect(w.summaries().every((x) => x.characterId === w.state().playerId)).toBe(true);
  });

  it("recap은 장면 요약을 처음부터 싣는다 (상한 RECAP_SCENES)", () => {
    const w = createTestWorld("mcp");
    const scenes = Array.from({ length: RECAP_SCENES + 1 }, (_, i) => `장면${i}번.`);
    for (const t of scenes.slice(0, 4)) {
      w.recordSummary("scene", t);
      w.executeTool("take_action", { ...NO_ACTION, intent: "걷는다" });
    }
    const recap = w.recap();
    for (const t of scenes.slice(0, 4)) expect(recap).toContain(t);
    expect(recap.indexOf("장면0번.")).toBeLessThan(recap.indexOf("장면3번."));
    // 상한을 넘으면 가장 오래된 것부터 빠진다
    for (const t of scenes.slice(4)) w.recordSummary("scene", t);
    expect(w.recap()).not.toContain("장면0번.");
    expect(w.recap()).toContain(`장면${RECAP_SCENES}번.`);
  });
});

describe("장면 요약은 촘촘하면서 짧게 (12-373)", () => {
  const step = (w: ReturnType<typeof createTestWorld>, n: number) => {
    const out = w.executeTool("take_action", { ...NO_ACTION, intent: "걷는다", narration_summary: `걸었다${n}.` });
    return out.ok ? out.resultText : "";
  };

  it("턴 요약이 쌓이면 한 번 알리고, 남기지 않으면 조금 뒤 다시, 남기면 처음부터", () => {
    const w = createTestWorld("mcp");
    const said: number[] = [];
    for (let i = 1; i <= SCENE_NUDGE_TURNS + 6; i++) if (step(w, i).includes("(장면 요약:")) said.push(i);
    expect(said).toEqual([SCENE_NUDGE_TURNS, SCENE_NUDGE_TURNS + 6]);
    expect(w.recordSceneSummary("분대장과 막사를 돌았다.").ok).toBe(true);
    for (let i = 1; i < SCENE_NUDGE_TURNS; i++) expect(step(w, i)).not.toContain("(장면 요약:");
  });

  it("구역이 바뀌면 턴이 덜 쌓여도 알린다 (지나가는 길목마다는 아니게 턴 3개부터)", () => {
    const w = createTestWorld("mcp");
    step(w, 1);
    const start = w.state().playerZone;
    w.ctx().store.append({ type: "zone_moved", from: start, to: "bus_depot" } as never);
    expect(w.state().playerZone).not.toBe(start);
    expect(step(w, 2)).not.toContain("(장면 요약:");
    expect(step(w, 3)).toContain("구역이 바뀌었다");
    expect(step(w, 4)).not.toContain("(장면 요약:");
  });

  it("턴 요약을 쓰지 않아도 턴 수로 센다. 같은 구역 안에서는 '구역이 바뀌었다'가 없다 (PT48)", () => {
    const w = createTestWorld("mcp");
    const said: number[] = [];
    for (let i = 1; i <= SCENE_NUDGE_TURNS; i++) {
      const out = w.executeTool("take_action", { ...NO_ACTION, intent: "걷는다" });
      const text = out.ok ? out.resultText : "";
      expect(text).not.toContain("구역이 바뀌었다");
      if (text.includes("(장면 요약:")) said.push(i);
    }
    expect(said).toEqual([SCENE_NUDGE_TURNS]);
  });

  it("200자를 넘는 장면 요약은 받지 않고 줄여 달라고 한다", () => {
    const w = createTestWorld("mcp");
    const long = w.recordSceneSummary("가".repeat(SCENE_SUMMARY_MAX + 1));
    expect(long.ok).toBe(false);
    if (!long.ok) expect(long.error).toContain(`${SCENE_SUMMARY_MAX}자 안`);
    expect(w.summaries({ kind: "scene" })).toHaveLength(0);
    expect(w.recordSceneSummary("가".repeat(SCENE_SUMMARY_MAX)).ok).toBe(true);
  });
});
