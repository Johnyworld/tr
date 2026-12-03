import { infestationOf } from "../game/infestation.ts";
import { templateKind } from "../game/kinds.ts";
import { heldOf } from "../rules/held.ts";
import { bestStatOf } from "../rules/skill.ts";
import { atStake, NO_STAKES } from "../rules/stakes.ts";
import { inCrisis } from "../rules/storySlot.ts";
import { threatInScene } from "../rules/situation.ts";
import { currentPlace } from "../rules/place.ts";
import { moveOf } from "../scenario/scenario.ts";
import { rollPlayerCheck } from "./checks.ts";
import { spawnIntoScene, templatesHere } from "./extras.ts";
import type { ToolContext, ToolDisplayEvent } from "./toolkit.ts";

/**
 * 길 끝의 감염체 (12-398, 기획서 7.5.4): 구역을 옮겨 닿을 때마다 닿은 구역의 감염체 압력별 확률로 감염체를 만난다.
 * 구역 안에서 장소를 옮길 때도 지나는 칸마다 더 낮은 확률(place_chance)로 굴린다 (실내도. 걸리면 그 칸에서 멈춘다).
 * 길 위의 일(이야기)과 달리 이야기를 열지 않고 감염체를 장면에 들인다. 그다음은 맞서기·숨기·달아나기 판정이다.
 * 누가 먼저 알아챘는지는 주인공의 반응 판정(경계)으로 정한다. 압력은 GM에게 숫자로 가지 않는다
 */
export function runRoadInfected(ctx: ToolContext, risk = 1, where: "road" | "place" = "road"): { lines: string[]; displays: ToolDisplayEvent[] } {
  const none = { lines: [], displays: [] };
  const { store, content, rng } = ctx;
  const rule = content.scenario.infestation?.road;
  const state = store.getState();
  const zone = state.playerZone;
  const player = state.characters[state.playerId];
  if (!rule || !zone || !player || player.dead || heldOf(player)) return none;
  if (state.activeStorylet || state.battle || state.exploration || state.infiltration) return none;
  // 위급할 때는 더 얹지 않는다 (길 위의 일과 같다, 12-191)
  if (inCrisis(state, content)) return none;
  // 거점 담 안까지 들어오지는 않는다
  if (content.locations[zone]?.kind === "base") return none;
  // 이미 곁에 감염체가 있으면 더 얹지 않는다
  if (threatInScene(state, content).length) return none;
  const level = infestationOf(content, state, zone);
  if (rng() >= ((where === "road" ? rule.chance : rule.place_chance)[level] ?? 0) * risk) return none;
  // 압력별 틀: 압력 0에는 나올 만한 틀이 없으니 압력 1의 틀(기어다니는 것)로 본다 (사용자 결정 2026-12-03: 압력 0도 장소 이동에서 가끔 기어다니는 것)
  const at = (n: number) => templatesHere({ ...state, infested: { ...state.infested, [zone]: n } }, content, zone).filter((t) => templateKind(t) === "infected");
  const pool = at(Math.max(1, level));
  if (!pool.length) return none;
  const [lo, hi] = rule.count[level] ?? [1, 1];
  const n = lo + Math.floor(rng() * (hi - lo + 1));
  const ORDINAL = ["", " 둘째", " 셋째", " 넷째", " 다섯째"];
  const seen: Record<string, number> = {};
  const ids: string[] = [];
  const names: string[] = [];
  // 가끔은 한 단계 높은 압력에서 나올 틀이 섞인다 (사용자 결정 2026-12-03, PT60: 압력 1 구역은 기어다니는 것만 나와 세 판 모두 그것뿐이었다)
  // 압력 0은 기어다니는 것만
  const upPool = rule.step_up > 0 && level >= 1 && level < 3 ? at(level + 1) : [];
  for (let i = 0; i < n; i++) {
    const from = upPool.length && rng() < rule.step_up ? upPool : pool;
    const t = from[Math.floor(rng() * from.length)]!;
    const k = (seen[t.id] = (seen[t.id] ?? 0) + 1);
    const label = `${t.label}${ORDINAL[k - 1] ?? ` ${k}`}`;
    ids.push(spawnIntoScene(ctx, t, label).id);
    names.push(`${label}(${ids.at(-1)})`);
  }
  // 누가 먼저 알아챘나: 주인공의 반응 판정 (경험은 주지 않는다)
  const move = moveOf(content.scenario, rule.notice);
  const roll = move
    ? rollPlayerCheck({ move: rule.notice, stat: bestStatOf(store.getState(), move), difficulty: "normal", intent: "길 끝의 낌새를 살핀다" }, ctx, { reaction: true, purpose: "reaction", stakes: atStake(NO_STAKES).stake })
    : null;
  const outcome = roll?.ok ? roll.outcome : "partial";
  const displays: ToolDisplayEvent[] = roll?.ok ? [roll.display] : [];
  const who = names.join(", ");
  const how =
    outcome === "success"
      ? "먼저 알아챘다: 아직 이쪽을 보지 못했다. 몰래 지나가거나(은밀 판정, opponent), 먼저 덮치거나(target), 왔던 길로 물러날 수 있다(move_to + 판정)."
      : outcome === "partial"
        ? "거의 함께 알아챘다: 고개를 들고 이쪽으로 온다. 맞서거나(target) 달아나는(move_to + 판정) 판정으로 이어 간다."
        : "먼저 들켰다: 벌써 코앞이다. 맞서거나(target) 뿌리치고 달아나는(move_to + 판정) 판정으로 이어 간다. 몸의 위험(물림·할큄)을 건다.";
  return {
    lines: [`${where === "road" ? "닿는 길 끝에" : `${currentPlace(store.getState(), content)?.name ?? "들어선 곳"}에`} 감염체가 있다: ${who}. ${how} 장면에 들어왔으니 오래 걸리는 일은 그 전에 할 수 없다.`],
    displays,
  };
}
