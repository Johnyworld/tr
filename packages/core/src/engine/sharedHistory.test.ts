import { describe, expect, it } from "vitest";
import { createTestWorld } from "../testing.ts";
import { describeSharedHistory } from "./sharedHistory.ts";
import type { TurnSummary } from "./log.ts";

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

  it("다른 주인공의 요약은 붙지 않는다 (원칙 4: world.summaries는 현재 주인공의 것만)", () => {
    const w = createTestWorld("mcp");
    w.executeTool("npc_presence", { npc_id: "npc_leader", action: "enter" });
    w.recordSummary("scene", "분대장과 비밀 약속을 했다.");
    expect(w.summaries().every((x) => x.characterId === w.state().playerId)).toBe(true);
  });

  it("recap은 최근 장면 요약 3개를 싣는다", () => {
    const w = createTestWorld("mcp");
    for (const t of ["첫째 장면", "둘째 장면", "셋째 장면", "넷째 장면"]) {
      w.recordSummary("scene", t);
      w.executeTool("take_action", { ...NO_ACTION, intent: "걷는다" });
    }
    const recap = w.recap();
    expect(recap).not.toContain("첫째 장면");
    for (const t of ["둘째 장면", "셋째 장면", "넷째 장면"]) expect(recap).toContain(t);
  });
});
