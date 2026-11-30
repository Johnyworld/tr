import type { Content } from "../content/schemas.ts";
import type { GameState } from "../game/state.ts";
import { neighbors } from "../sim/war.ts";
import { knownOwner, knownParties, knowsOwnerNow } from "../rules/knowledge.ts";
import { partyLabel } from "../sim/parties.ts";
import { forceWords } from "../engine/battleTools.ts";
import { formatTime } from "../rules/time.ts";
import { currentPlace, depthAt, directionTo, knowsPlace, knowsZone, placeCoord, placesIn, unknownDoors, doorNumber } from "../rules/place.ts";

/**
 * 지도 (12-201): 주인공이 아는 만큼만.
 * - 가 본 곳(visited): 이름과 종류(거점인지). 지금 있는 곳은 here
 * - 가 본 곳과 맞닿은 곳(seen): 길이 이어진 것만 안다. 이름도 모른다 (빈 점)
 * - 그 밖은 싣지 않는다 (원칙 4: 가 보지 않은 곳의 주인·사정은 모른다)
 * 좌표는 월드 팩 location.map (0~100). 좌표가 없는 구역은 그리지 않는다
 * 아는 전황 (12-336, 공통 규칙 7): 가 본 곳에는 주인공이 아는 주인(지금 것이 아닐 수 있다)을, 본·전해 들은 부대는 그곳에 하루 동안.
 * 무리 색은 월드 팩의 무리 순서(color)로 정해 디버그 전황 지도와 같게 한다
 */
export type MapNode = {
  id: string;
  name: string;
  label: string;
  x: number;
  y: number;
  state: "here" | "visited" | "seen";
  base: boolean;
  isolated: boolean;
  /** 주인공이 아는 주인 (가 본 곳만). null은 주인 없음으로 안다 */
  owner?: string | null;
  /** 아는 주인이 지금 것이다 (지금 있는 곳, 우리 무리가 낀 땅). 아니면 마지막으로 보거나 들은 때의 주인 */
  ownerNow?: boolean;
};
export type MapFaction = { id: string; name: string; color: number };
export type MapParty = { key: string; faction: string; label: string; force: string; zone: string; timeLabel: string };
export type MapView = { title: string; nodes: MapNode[]; edges: [string, string][]; factions: MapFaction[]; parties: MapParty[] };

/** 무리 색 번호: 월드 팩의 무리 순서 (지도와 디버그 전황 지도가 같은 색을 쓴다) */
export function factionColor(content: Content, factionId: string): number {
  return Object.keys(content.factions).indexOf(factionId);
}

export function visitedZones(state: GameState): string[] {
  const seen = new Set(state.visited?.[state.playerId] ?? []);
  if (state.playerZone) seen.add(state.playerZone);
  return [...seen];
}

export function buildMapView(state: GameState, content: Content): MapView | null {
  const visited = new Set(visitedZones(state).filter((id) => content.locations[id]?.map));
  if (!visited.size) return null;
  const seen = new Set<string>();
  for (const id of visited) for (const n of neighbors(content, id)) if (!visited.has(n) && content.locations[n]?.map) seen.add(n);
  const nodes: MapNode[] = [...visited, ...seen].map((id) => {
    const l = content.locations[id]!;
    const known = visited.has(id);
    return {
      id,
      // 가 보지 않은 곳은 이름도 싣지 않는다
      name: known ? (l.map!.label ?? l.name) : "",
      label: known ? (l.map!.label ?? l.name) : "",
      x: l.map!.x,
      y: l.map!.y,
      state: id === state.playerZone ? "here" : known ? "visited" : "seen",
      base: known && l.kind === "base",
      isolated: !!l.isolated,
      ...(known ? { owner: knownOwner(state, content, id), ownerNow: knowsOwnerNow(state, id) } : {}),
    };
  });
  const edges: [string, string][] = [];
  const key = new Set<string>();
  for (const id of visited) {
    for (const n of neighbors(content, id)) {
      if (!visited.has(n) && !seen.has(n)) continue;
      const k = [id, n].sort().join("|");
      if (key.has(k)) continue;
      key.add(k);
      edges.push([id, n]);
    }
  }
  const onMap = new Set(nodes.map((n) => n.id));
  const parties: MapParty[] = knownParties(state)
    .filter((p) => onMap.has(p.zone))
    .map((p) => ({ key: p.id, faction: p.faction, label: partyLabel(content, { faction: p.faction, kind: p.kind as "raid" }), force: forceWords(p.size), zone: p.zone, timeLabel: formatTime(p.at) }));
  const used = new Set([...nodes.map((n) => n.owner), ...parties.map((p) => p.faction)].filter((f): f is string => !!f));
  const factions: MapFaction[] = Object.values(content.factions)
    .filter((f) => used.has(f.id))
    .map((f) => ({ id: f.id, name: f.name, color: factionColor(content, f.id) }));
  return { title: content.scenario.world?.map_name ?? "", nodes, edges, factions, parties };
}

/**
 * 구역 안 지도 (12-304, docs/map-expansion-plan.md 3단계): 주인공이 아는 장소는 이름, 지금 자리 표시, 길에는 이어지는 구역(가 본 적 없으면 흐리게).
 * 모르는 장소는 지금 자리에서 이어지는 문만 "?"로 넣고 그 너머는 넣지 않는다 (원칙 4, 공통 규칙 15 knowsPlace). 사람·이야기는 넣지 않는다
 */
export type PlaceMapNode = {
  id: string;
  name: string;
  x: number;
  y: number;
  state: "here" | "known" | "door";
  indoor: boolean;
  /** 담 안 (담 있는 구역에서 깊이 1 이상) */
  inside: boolean;
  /** 길이면 이어지는 구역: 이름과 가 본 적 있는지 */
  roads: { name: string; known: boolean }[];
  /** 지금 자리에서 본 방향 */
  direction: string | null;
};
export type PlaceMapView = { zone: string; zoneName: string; nodes: PlaceMapNode[]; edges: [string, string][] };

export function buildPlaceMapView(state: GameState, content: Content): PlaceMapView | null {
  const zone = state.playerZone;
  if (!zone) return null;
  const all = placesIn(state, content, zone);
  if (!all.length) return null;
  const here = currentPlace(state, content);
  const walled = all.some((p) => p.gate);
  const known = all.filter((p) => knowsPlace(state, content, zone, p.id));
  const doors = unknownDoors(state, content);
  const node = (p: (typeof all)[number], kind: PlaceMapNode["state"]): PlaceMapNode => {
    const n = doorNumber(state, content, p.id);
    const c = placeCoord(state, content, p.id, zone) ?? { x: 50, y: 50 };
    return {
      id: kind === "door" ? `door${n}` : p.id,
      name: kind === "door" ? `문${n}` : p.name,
      x: c.x,
      y: c.y,
      state: kind,
      indoor: p.indoor,
      inside: walled && kind !== "door" && (depthAt(state, content, p.id, zone) ?? 0) >= 1,
      roads: kind === "door" || !p.road ? [] : p.to.map((z) => ({ name: content.locations[z]?.map?.label ?? content.locations[z]?.name ?? z, known: knowsZone(state, content, z) })),
      direction: here && p.id !== here.id ? directionTo(state, content, here.id, p.id, zone) : null,
    };
  };
  const nodes = [...known.map((p) => node(p, p.id === here?.id ? "here" : "known")), ...doors.map((p) => node(p, "door"))];
  const ids = new Map<string, string>([...known.map((p) => [p.id, p.id] as const), ...doors.map((p) => [p.id, `door${doorNumber(state, content, p.id)}`] as const)]);
  const edges: [string, string][] = [];
  const seen = new Set<string>();
  for (const p of known) {
    for (const n of p.near) {
      // 문은 지금 자리와만 잇는다 (그 너머는 그리지 않는다)
      if (!ids.has(n) || (doors.some((d) => d.id === n) && p.id !== here?.id)) continue;
      const a = ids.get(p.id)!;
      const b = ids.get(n)!;
      const k = [a, b].sort().join("|");
      if (seen.has(k)) continue;
      seen.add(k);
      edges.push([a, b]);
    }
  }
  return { zone, zoneName: content.locations[zone]?.map?.label ?? content.locations[zone]?.name ?? zone, nodes, edges };
}

/** ?지도의 구역 안 글 목록 (12-304): ★ 지금 자리 — 이웃들, 담 깊이 이름(GM 장소 줄과 같게), 길은 이어지는 구역. 글자 그림은 쓰지 않는다 */
export function placeListLines(state: GameState, content: Content): string[] {
  const view = buildPlaceMapView(state, content);
  if (!view) return [];
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const neighborsOf = (id: string) => view.edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => byId.get(a === id ? b : a)!).filter(Boolean);
  const walled = placesIn(state, content, state.playerZone).some((p) => p.gate);
  const depthNames = content.scenario.infiltration?.depths ?? [];
  return view.nodes
    .filter((n) => n.state !== "door")
    .sort((a, b) => Number(b.state === "here") - Number(a.state === "here"))
    .map((n) => {
      // 깊이 이름은 GM 장소 줄과 같게 (12-305, PT29 두 판: ?지도 "[담 안]", 장소 줄 "[깊은 곳]")
      const depth = depthNames.length ? depthNames[depthAt(state, content, n.id, state.playerZone) ?? 0] : undefined;
      const wall = walled ? ` [${depth ?? (n.inside ? "담 안" : "담 밖")}]` : "";
      const road = n.roads.length ? ` · 길: ${n.roads.map((r) => (r.known ? r.name : `${r.name}(처음)`)).join("·")} 쪽` : "";
      const near = neighborsOf(n.id).map((m) => (m.state === "door" ? `?${m.name}` : m.name));
      const where = n.state === "here" ? "★ " : n.direction ? `${n.direction} ` : "";
      return `  ${where}${n.name}${wall}${road}${near.length ? ` — ${near.join(", ")}` : ""}`;
    });
}

const KEY_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * 글자 지도의 점 표시 (12-374): 지금 여기 @, 가 보지 않은 곳 ?, 가 본 곳은 읽는 순서(위→아래, 왼→오른)로 A, B, C…
 * 그림 안에는 한글을 쓰지 않는다 (채팅 글꼴에서 한글 폭이 영문 두 칸과 꼭 같지 않아 뒤의 선이 밀렸다). 이름은 ?지도의 가 본 곳 목록에
 */
export function mapKeys(view: MapView): Map<string, string> {
  const keys = new Map<string, string>();
  const known = view.nodes.filter((n) => n.state === "visited").sort((a, b) => a.y - b.y || a.x - b.x);
  known.forEach((n, i) => keys.set(n.id, KEY_CHARS[i] ?? "o"));
  for (const n of view.nodes) if (n.state === "here") keys.set(n.id, "@");
  for (const n of view.nodes) if (n.state === "seen") keys.set(n.id, "?");
  return keys;
}

type Cell = { r: number; c: number };
const UP = 1;
const DOWN = 2;
const LEFT = 4;
const RIGHT = 8;
const dirOf = (a: Cell, b: Cell) => (b.r < a.r ? UP : b.r > a.r ? DOWN : b.c < a.c ? LEFT : RIGHT);
const opposite = (d: number) => (d === UP ? DOWN : d === DOWN ? UP : d === LEFT ? RIGHT : LEFT);

/**
 * ?지도용 글자 지도 (12-201, 12-374): 길은 가로·세로만. 꺾이는 곳은 . (위가 트인 꺾임은 '),
 * 두 길이 그냥 가로지르면 --|-- (갈림길이 아니다), 길이 실제로 갈리거나 합쳐지는 곳만 +.
 * 길은 짧은 것부터, 다른 점을 지나지 않고 다른 길과 겹치지 않는 가장 싼 길로 (route)
 */
export function renderMapAscii(view: MapView, cols = 60, rows = 30): string {
  const at = (n: MapNode): Cell => ({ c: Math.round((n.x / 100) * (cols - 1)), r: Math.round((n.y / 100) * (rows - 1)) });
  const keys = mapKeys(view);
  const nodeCell = new Map<string, string>();
  for (const n of view.nodes) nodeCell.set(`${at(n).r},${at(n).c}`, keys.get(n.id) ?? "o");
  const bits: number[][] = Array.from({ length: rows }, () => Array<number>(cols).fill(0));
  const bends: boolean[][] = Array.from({ length: rows }, () => Array<boolean>(cols).fill(false));
  const isNode = (p: Cell) => nodeCell.has(`${p.r},${p.c}`);

  const DIRS: [number, number, number][] = [
    [UP, -1, 0],
    [DOWN, 1, 0],
    [LEFT, 0, -1],
    [RIGHT, 0, 1],
  ];
  const H = LEFT | RIGHT;
  const V = UP | DOWN;
  /**
   * 가장 싼 길 (다익스트라, 상태는 칸과 들어온 방향): 한 칸 1, 꺾기 4, 다른 점은 못 지나감,
   * 다른 길을 곧게 가로지르기 6, 겹치거나 남의 길 위에서 꺾기 300(갈림길처럼 보인다), 나란히 붙어 가기 1
   */
  const route = (s: Cell, e: Cell): Cell[] | null => {
    const size = rows * cols * 4;
    const dist = new Float64Array(size).fill(Infinity);
    const prev = new Int32Array(size).fill(-1);
    const heap: [number, number][] = [];
    const push = (d: number, st: number) => {
      heap.push([d, st]);
      let i = heap.length - 1;
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (heap[up]![0] <= heap[i]![0]) break;
        [heap[up], heap[i]] = [heap[i]!, heap[up]!];
        i = up;
      }
    };
    const pop = (): [number, number] => {
      const top = heap[0]!;
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
          if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i]!, heap[m]!];
          i = m;
        }
      }
      return top;
    };
    const step = (r: number, c: number, di: number, from: number, d: number) => {
      const st = (r * cols + c) * 4 + di;
      if (d < dist[st]!) {
        dist[st] = d;
        prev[st] = from;
        push(d, st);
      }
    };
    const moveCost = (r: number, c: number, dir: number) => {
      if (r === e.r && c === e.c) return 1;
      if (isNode({ r, c })) return Infinity;
      const have = bits[r]![c]!;
      let k = 1;
      if (have) k += ((have === H && dir & V) || (have === V && dir & H)) && !bends[r]![c] ? 6 : 300;
      const side = dir & H ? [bits[r - 1]?.[c], bits[r + 1]?.[c]] : [bits[r]![c - 1], bits[r]![c + 1]];
      if (side.some((x) => x !== undefined && x & (dir & H ? H : V))) k += 1;
      return k;
    };
    DIRS.forEach(([dir, dr, dc], di) => {
      const r = s.r + dr;
      const c = s.c + dc;
      if (r >= 0 && r < rows && c >= 0 && c < cols) step(r, c, di, -1, moveCost(r, c, dir));
    });
    let goal = -1;
    while (heap.length) {
      const [d, st] = pop();
      if (d > dist[st]!) continue;
      const cell = st >> 2;
      const r = Math.floor(cell / cols);
      const c = cell % cols;
      if (r === e.r && c === e.c) {
        goal = st;
        break;
      }
      const inDi = st & 3;
      DIRS.forEach(([dir, dr, dc], di) => {
        if (dir === opposite(DIRS[inDi]![0])) return;
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) return;
        const bend = di !== inDi ? 4 + (bits[r]![c] ? 300 : 0) : 0;
        const k = moveCost(nr, nc, dir);
        if (k !== Infinity) step(nr, nc, di, st, d + k + bend);
      });
    }
    if (goal < 0) return null;
    const out: Cell[] = [];
    for (let st = goal; st >= 0; st = prev[st]!) out.push({ r: Math.floor((st >> 2) / cols), c: (st >> 2) % cols });
    out.push(s);
    return out.reverse();
  };
  const order = [...view.edges].sort((x, y) => {
    const len = ([a, b]: [string, string]) => {
      const p = view.nodes.find((n) => n.id === a);
      const q = view.nodes.find((n) => n.id === b);
      return p && q ? Math.abs(at(p).r - at(q).r) + Math.abs(at(p).c - at(q).c) : 0;
    };
    return len(x) - len(y);
  });
  for (const [a, b] of order) {
    const p = view.nodes.find((n) => n.id === a);
    const q = view.nodes.find((n) => n.id === b);
    if (!p || !q) continue;
    const cells = route(at(p), at(q));
    if (!cells) continue;
    for (let i = 1; i < cells.length - 1; i++) {
      const p2 = cells[i]!;
      const into = dirOf(cells[i - 1]!, p2);
      const out = dirOf(p2, cells[i + 1]!);
      bits[p2.r]![p2.c]! |= opposite(into) | out;
      if (into !== out) bends[p2.r]![p2.c] = true;
    }
  }
  const glyph = (r: number, c: number): string => {
    const node = nodeCell.get(`${r},${c}`);
    if (node) return node;
    const b = bits[r]![c]!;
    if (!b) return " ";
    if (b === (LEFT | RIGHT) || b === LEFT || b === RIGHT) return "-";
    if (b === (UP | DOWN) || b === UP || b === DOWN) return "|";
    // 두 길이 곧게 가로지른다: 갈림길이 아니다
    if (b === (UP | DOWN | LEFT | RIGHT) && !bends[r]![c]) return "|";
    const sides = [UP, DOWN, LEFT, RIGHT].filter((d) => b & d).length;
    if (sides === 2) return b & UP ? "'" : ".";
    return "+";
  };
  const lines = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => glyph(r, c)).join("").replace(/\s+$/, ""));
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return [...lines, "", "@ 지금 여기  A~ 가 본 곳(이름은 아래 목록)  ? 가 보지 않은 곳  + 갈림길  --|-- 그냥 가로지름"].join("\n");
}
