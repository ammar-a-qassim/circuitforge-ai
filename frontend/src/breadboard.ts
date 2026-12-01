// Breadboard view: exact hole connectivity and comparison with the schematic.
//
// The breadboard is a separate view of the same circuit (docs/02: one canonical
// logical netlist, independent coordinates). It never defines the netlist; it is
// checked against it. Board geometry comes from schemas/breadboards.v1.json, which
// backend/breadboard.py reads too, and the two implementations are held equal by a
// contract fixture (tests/fixtures/breadboard_cases.json).
//
// Rules modelled (docs/04 "Breadboard caveats"):
//  - each column has two 5-hole strips (a-e, f-j); the centre channel separates them
//  - power rails run along the board, and on some full-size boards are split in the middle;
//    when the user does not know (rails: "unknown") the result is computed both ways and an
//    `ambiguous_rail` issue asks for confirmation whenever the answer depends on it
//  - wire colours are visual only and never affect connectivity
//  - two-pin non-polar parts (R, C, L, button, …) may be inserted either way round; sources,
//    diodes, LEDs and electrolytics are polar; multi-pin parts have a fixed pinout
//  - a pin with several legs (a tactile button's leg pairs, the two GND pins of a Nano) joins
//    the strips those legs are in, just like a jumper inside the part

import spec from "../../schemas/breadboards.v1.json";
import type { CircuitV1 } from "./model";
import { BbRot, CATALOG, footprintOffsets, isSwappable, leadPins, rotOffset } from "./parts";

export type BoardId = "bb830" | "bb400" | "bb170";
export type RailMode = "continuous" | "split" | "unknown";
export const WIRE_COLORS = ["red", "black", "blue", "yellow", "green", "orange", "white"] as const;
export type WireColor = (typeof WIRE_COLORS)[number];

/** holes[i] = hole of physical lead i (catalog footprint order) */
export interface BbPart { id: string; holes: string[] }
export interface BbWire { id: string; a: string; b: string; color: WireColor }
export interface BreadboardDoc { board: BoardId; rails: RailMode; parts: BbPart[]; wires: BbWire[] }

interface BoardSpec {
  title: string; columns: number; rails: string[]; rail_holes: number; rail_group: number;
  rail_first_column: number; rail_split: "optional" | "never"; split_after: number | null;
}
export const BOARDS = spec.boards as Record<BoardId, BoardSpec>;
export const BOARD_IDS = Object.keys(BOARDS) as BoardId[];
export const ROWS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];

/** Vertical position of each row, in hole pitches (0.1"). The centre channel is 0.3" wide. */
export const ROW_Y: Record<string, number> = {
  "T+": 0, "T-": 1, a: 2.5, b: 3.5, c: 4.5, d: 5.5, e: 6.5, f: 9.5, g: 10.5, h: 11.5, i: 12.5, j: 13.5, "B+": 15, "B-": 16,
};

export interface Hole { id: string; x: number; y: number; strip: string; rail: boolean }

/** Does the rail mode change this board's connectivity? */
export const railsMayBeSplit = (board: BoardId) => BOARDS[board].rail_split === "optional";

const holeCache = new Map<string, Map<string, Hole>>();

/** All holes of a board, keyed by id. x/y in pitches; `strip` = internally connected set. */
export function boardHoles(board: BoardId, split: boolean): Map<string, Hole> {
  const ck = `${board}:${split}`;
  const cached = holeCache.get(ck);
  if (cached) return cached;
  const s = BOARDS[board];
  const holes = new Map<string, Hole>();
  for (let c = 1; c <= s.columns; c++) {
    for (const r of ROWS) {
      holes.set(`${r}${c}`, { id: `${r}${c}`, x: c, y: ROW_Y[r], strip: `${c}${r <= "e" ? "a-e" : "f-j"}`, rail: false });
    }
  }
  const halves = split && s.rail_split === "optional" && s.split_after !== null;
  for (const rail of s.rails) {
    for (let k = 1; k <= s.rail_holes; k++) {
      const strip = halves ? `${rail}${k <= s.split_after! ? "L" : "R"}` : rail;
      const x = s.rail_first_column + (k - 1) + Math.floor((k - 1) / s.rail_group);
      holes.set(`${rail}${k}`, { id: `${rail}${k}`, x, y: ROW_Y[rail], strip, rail: true });
    }
  }
  holeCache.set(ck, holes);
  return holes;
}

const posCache = new Map<string, Map<string, string>>();
/** hole id at a position (in pitches), if there is one */
export function holeAtPos(board: BoardId, x: number, y: number): string | undefined {
  let m = posCache.get(board);
  if (!m) {
    m = new Map([...boardHoles(board, false).values()].map((h) => [`${h.x}|${h.y}`, h.id]));
    posCache.set(board, m);
  }
  return m.get(`${x}|${y}`);
}

/** Holes a rigid part occupies with lead 1 in `anchor`, turned by `rot`; null if a lead falls off the board. */
export function footprintHoles(board: BoardId, kind: string, anchor: string, rot: BbRot): string[] | null {
  const offs = footprintOffsets(kind);
  const a = boardHoles(board, false).get(anchor);
  if (!offs || !a) return null;
  const out: string[] = [];
  for (const o of offs) {
    const [dx, dy] = rotOffset(o, rot);
    const h = holeAtPos(board, a.x + dx, a.y + dy);
    if (!h) return null;
    out.push(h);
  }
  return out;
}

/** Rotation at which a rigid part's holes match its footprint (null if the legs are bent). */
export function detectRot(board: BoardId, kind: string, holes: string[]): BbRot | null {
  for (const r of [0, 90, 180, 270] as BbRot[]) {
    const f = footprintHoles(board, kind, holes[0], r);
    if (f && f.length === holes.length && f.every((h, i) => h === holes[i])) return r;
  }
  return null;
}

/** Holes per column used to draw the board outline. */
export const boardSize = (board: BoardId) => ({ columns: BOARDS[board].columns, hasRails: BOARDS[board].rails.length > 0 });

// ------------------------------------------------------------ connectivity

class DSU {
  private p = new Map<string, string>();
  find(x: string): string {
    if (!this.p.has(x)) this.p.set(x, x);
    let r = x;
    while (this.p.get(r) !== r) r = this.p.get(r)!;
    let c = x;
    while (c !== r) { const n = this.p.get(c)!; this.p.set(c, r); c = n; }
    return r;
  }
  union(a: string, b: string) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.p.set(ra < rb ? rb : ra, ra < rb ? ra : rb); }
}

export interface BbConnectivity {
  holes: Map<string, Hole>;
  /** node id of a valid hole (strips joined by wires share one node); undefined for unknown holes */
  nodeOf: (hole: string) => string | undefined;
}

/** Groups of holes joined inside a part: the legs of one pin (only for correctly placed parts). */
export function internalGroups(sch: SchPart[], bb: BreadboardDoc, split: boolean): string[][] {
  const holes = boardHoles(bb.board, split);
  const byId = new Map(sch.map((p) => [p.id, p]));
  const groups: string[][] = [];
  for (const bp of bb.parts) {
    const sp = byId.get(bp.id);
    if (!sp || bp.holes.length !== sp.leadPins.length || !bp.holes.every((h) => holes.has(h))) continue;
    sp.nets.forEach((_, pin) => {
      const g = bp.holes.filter((_, l) => sp.leadPins[l] === pin);
      if (g.length > 1) groups.push(g);
    });
  }
  return groups;
}

/** Physical connectivity: strips, joined by jumper wires and by multi-leg pins inside parts.
 * Different pins of a part never join nodes. */
export function connectivity(bb: BreadboardDoc, split: boolean, sch: SchPart[] = []): BbConnectivity {
  const holes = boardHoles(bb.board, split);
  const dsu = new DSU();
  const join = (ha: string, hb: string) => {
    const a = holes.get(ha), b = holes.get(hb);
    if (a && b) dsu.union(a.strip, b.strip);
  };
  for (const w of bb.wires) join(w.a, w.b);
  for (const g of internalGroups(sch, bb, split)) for (const h of g.slice(1)) join(g[0], h);
  return { holes, nodeOf: (h) => { const x = holes.get(h); return x ? dsu.find(x.strip) : undefined; } };
}

/** All holes on the same node as `hole` (for hover highlighting). */
export function holesOnNode(conn: BbConnectivity, hole: string): string[] {
  const n = conn.nodeOf(hole);
  if (n === undefined) return [];
  return [...conn.holes.keys()].filter((h) => conn.nodeOf(h) === n);
}

// ------------------------------------------------------------ comparison

export interface SchPart {
  id: string;
  kind: string;
  /** two-pin part whose pins are distinct (+/−, A/K): checked for being reversed */
  polar: boolean;
  /** two-pin non-polar part: either orientation is right */
  swappable: boolean;
  /** net of each schematic pin */
  nets: string[];
  /** physical lead -> pin index */
  leadPins: number[];
}

/** Schematic side of the comparison, from the canonical Circuit JSON. */
export function partsFromCircuit(c: CircuitV1): SchPart[] {
  return c.components.map((comp) => {
    const kind = comp.type as string;
    const nets = (comp.nodes as string[]).map((n) => { const l = n.toLowerCase(); return l === "gnd" ? "0" : l; });
    return { id: comp.id as string, kind, polar: nets.length === 2 && !!CATALOG[kind]?.polar,
             swappable: isSwappable(kind), nets, leadPins: leadPins(kind) };
  });
}

export interface BbIssue { severity: "error" | "warning"; code: string; message: string; refs: string[]; holes: string[] }
export interface BbResult {
  /** every schematic part placed and no issues */
  match: boolean;
  complete: boolean;
  placed: number;
  total: number;
  issues: BbIssue[];
  /** schematic pin ("R1.2") -> hole its lead is in, after choosing each part's orientation */
  pinHoles: Record<string, string>;
  /** which rail model the result was computed with */
  railModel: "continuous" | "split" | "either";
}

export const CODE_ORDER = ["ambiguous_rail", "bad_hole", "hole_conflict", "extra_part", "lead_count", "reversed",
  "shorted_part", "short", "open", "unplaced"];
const sortStr = (a: string[]) => [...a].sort();
const q = (n: string) => `"${n}"`;
const issueKey = (i: BbIssue) => `${i.code}|${i.refs.join(",")}|${i.holes.join(",")}`;

function sortIssues(issues: BbIssue[]): BbIssue[] {
  return [...issues].sort((a, b) =>
    (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1)
    || CODE_ORDER.indexOf(a.code) - CODE_ORDER.indexOf(b.code)
    || (a.refs.join(",") < b.refs.join(",") ? -1 : a.refs.join(",") > b.refs.join(",") ? 1 : 0));
}

function compareOnce(sch: SchPart[], bb: BreadboardDoc, split: boolean): BbResult {
  const conn = connectivity(bb, split, sch);
  const { holes } = conn;
  const title = BOARDS[bb.board].title;
  const issues: BbIssue[] = [];
  const byId = new Map(sch.map((p) => [p.id, p]));
  const occupants = new Map<string, string[]>();
  const occupy = (h: string, who: string) => occupants.set(h, [...(occupants.get(h) ?? []), who]);
  const badHoles = (owner: string, hs: string[]) => {
    const bad = hs.filter((h) => !holes.has(h));
    if (bad.length) issues.push({ severity: "error", code: "bad_hole", refs: [owner], holes: sortStr(bad),
      message: `${owner} uses ${bad.length > 1 ? "holes" : "hole"} ${sortStr(bad).join(", ")}, not on the ${title} board` });
    return bad.length === 0;
  };

  const placedIds = new Set<string>();
  for (const p of bb.parts) {
    const sp = byId.get(p.id);
    if (!sp) {
      issues.push({ severity: "error", code: "extra_part", refs: [p.id], holes: sortStr(p.holes),
        message: `${p.id} is on the breadboard but not in the schematic` });
    }
    const ok = badHoles(p.id, p.holes);
    p.holes.forEach((h, i) => { if (holes.has(h)) occupy(h, `${p.id}.${i + 1}`); });
    if (sp && p.holes.length !== sp.leadPins.length) {
      issues.push({ severity: "error", code: "lead_count", refs: [p.id], holes: sortStr(p.holes),
        message: `${p.id} has ${sp.leadPins.length} leads but the breadboard gives it ${p.holes.length} holes; place it again` });
      continue;
    }
    if (ok && sp) placedIds.add(p.id);
  }
  for (const w of bb.wires) {
    badHoles(w.id, [w.a, w.b]);
    for (const h of [w.a, w.b]) if (holes.has(h)) occupy(h, w.id);
  }
  for (const [h, who] of [...occupants.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (who.length > 1) issues.push({ severity: "error", code: "hole_conflict", refs: sortStr(who), holes: [h],
      message: `hole ${h} holds ${sortStr(who).join(" and ")}; only one lead fits in a hole` });
  }

  const placed = sch.filter((p) => placedIds.has(p.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const p of sch) {
    if (!bb.parts.some((x) => x.id === p.id)) issues.push({ severity: "warning", code: "unplaced", refs: [p.id], holes: [],
      message: `${p.id} is not on the breadboard yet` });
  }
  const bbHoles = new Map(bb.parts.map((p) => [p.id, p.holes]));
  /** hole of (the first leg of) schematic pin `pin`, with swappable parts turned round when s = 1 */
  const pinHole = (p: SchPart, pin: number, s: 0 | 1) => bbHoles.get(p.id)![p.leadPins.indexOf(p.swappable ? pin ^ s : pin)];
  const pinNode = (p: SchPart, pin: number, s: 0 | 1) => conn.nodeOf(pinHole(p, pin, s))!;

  // Orientation of swappable parts: propagate a net -> breadboard-node map outward from
  // fixed parts (or from both orientations of a seed part), choosing for each part the
  // orientation that agrees with what is already mapped.
  const swap = new Map<string, 0 | 1>();
  const partsOnNet = new Map<string, SchPart[]>();
  for (const p of placed) for (const n of new Set(p.nets)) partsOnNet.set(n, [...(partsOnNet.get(n) ?? []), p]);

  const runComponent = (comp: SchPart[], seedSwap: 0 | 1) => {
    const phi = new Map<string, string>();
    const sw = new Map<string, 0 | 1>();
    const assign = (p: SchPart, s: 0 | 1) => {
      sw.set(p.id, s);
      p.nets.forEach((n, i) => { if (!phi.has(n)) phi.set(n, pinNode(p, i, s)); });
    };
    for (const p of comp) if (!p.swappable) assign(p, 0);
    for (;;) {
      const todo = comp.filter((p) => !sw.has(p.id));
      if (!todo.length) break;
      const p = todo.find((x) => x.nets.some((n) => phi.has(n)));
      if (!p) { assign(todo[0], seedSwap); continue; }
      const score = (s: 0 | 1) => p.nets.reduce((acc, n, i) => acc + (phi.get(n) === pinNode(p, i, s) ? 1 : 0), 0);
      assign(p, score(1) > score(0) ? 1 : 0);
    }
    // cost = 0 iff this component's pin partition matches exactly
    const netNodes = new Map<string, Set<string>>(), nodeNets = new Map<string, Set<string>>();
    for (const p of comp) p.nets.forEach((n, i) => {
      const node = pinNode(p, i, sw.get(p.id)!);
      netNodes.set(n, (netNodes.get(n) ?? new Set()).add(node));
      nodeNets.set(node, (nodeNets.get(node) ?? new Set()).add(n));
    });
    let cost = 0;
    for (const st of [...netNodes.values(), ...nodeNets.values()]) cost += st.size - 1;
    return { sw, cost };
  };

  const done = new Set<string>();
  for (const start of placed) {
    if (done.has(start.id)) continue;
    const comp: SchPart[] = [], stack = [start];
    done.add(start.id);
    while (stack.length) {
      const p = stack.pop()!;
      comp.push(p);
      for (const n of p.nets) for (const o of partsOnNet.get(n) ?? []) if (!done.has(o.id)) { done.add(o.id); stack.push(o); }
    }
    comp.sort((a, b) => (a.id < b.id ? -1 : 1));
    const runs = comp.some((p) => !p.swappable) ? [runComponent(comp, 0)] : [runComponent(comp, 0), runComponent(comp, 1)];
    const best = runs.reduce((m, r) => (r.cost < m.cost ? r : m));
    for (const [k, v] of best.sw) swap.set(k, v);
  }

  // effective pins
  type Pin = { ref: string; part: SchPart; i: number; net: string; hole: string; node: string };
  const pins: Pin[] = [];
  const pinHoles: Record<string, string> = {};
  for (const p of placed) p.nets.forEach((net, i) => {
    const hole = pinHole(p, i, swap.get(p.id)!);
    pinHoles[`${p.id}.${i + 1}`] = hole;
    pins.push({ ref: `${p.id}.${i + 1}`, part: p, i, net, hole, node: conn.nodeOf(hole)! });
  });

  for (const p of placed) {
    if (p.nets.length !== 2) continue; // multi-pin parts: wrong strips show up as short / open
    const hs = bbHoles.get(p.id)!;
    const [n0, n1] = [pinNode(p, 0, 0), pinNode(p, 1, 0)];
    if (n0 === n1 && p.nets[0] !== p.nets[1]) {
      issues.push({ severity: "error", code: "shorted_part", refs: [p.id], holes: sortStr(hs),
        message: `both leads of ${p.id} (${hs.join(", ")}) are in connected holes, so it is shorted out; put its leads in different strips` });
    }
    if (p.polar && n0 !== n1) {
      // reversed: each lead sits on the node where the *other* pin's net is
      const others = (net: string) => new Set(pins.filter((x) => x.part !== p && x.net === net).map((x) => x.node));
      const o0 = others(p.nets[0]), o1 = others(p.nets[1]);
      if (o0.size && o1.size && o0.has(n1) && !o0.has(n0) && o1.has(n0) && !o1.has(n1)) {
        const names = CATALOG[p.kind]?.pins ?? ["+", "−"];
        issues.push({ severity: "error", code: "reversed", refs: [p.id], holes: sortStr(hs),
          message: `${p.id} is inserted the wrong way round: its ${names[0]} lead (${pinHole(p, 0, 0)}) must go where its ${names[1]} lead is` });
      }
    }
  }

  const netsSorted = [...new Set(pins.map((p) => p.net))].sort();
  for (const net of netsSorted) {
    const onNet = pins.filter((p) => p.net === net);
    const byNode = new Map<string, Pin[]>();
    for (const p of onNet) byNode.set(p.node, [...(byNode.get(p.node) ?? []), p]);
    if (byNode.size > 1) {
      const pieces = [...byNode.values()].map((ps) => sortStr(ps.map((x) => x.ref))).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      issues.push({ severity: "error", code: "open", refs: [net, ...sortStr(onNet.map((p) => p.ref))], holes: sortStr(onNet.map((p) => p.hole)),
        message: `net ${q(net)} is broken on the breadboard into ${byNode.size} parts: ${pieces.map((x) => `{${x.join(", ")}}`).join(" · ")}` });
    }
  }
  const nodes = new Map<string, Pin[]>();
  for (const p of pins) nodes.set(p.node, [...(nodes.get(p.node) ?? []), p]);
  for (const ps of nodes.values()) {
    const nets = [...new Set(ps.map((p) => p.net))].sort();
    if (nets.length > 1) {
      issues.push({ severity: "error", code: "short", refs: [...nets, ...sortStr(ps.map((p) => p.ref))], holes: sortStr(ps.map((p) => p.hole)),
        message: `the breadboard connects nets ${nets.map(q).join(" and ")} (${sortStr(ps.map((p) => p.ref)).join(", ")})` });
    }
  }

  const sorted = sortIssues(issues);
  const complete = !sorted.some((i) => i.code === "unplaced");
  return { match: sorted.length === 0, complete, placed: placed.length, total: sch.length, issues: sorted, pinHoles,
           railModel: railsMayBeSplit(bb.board) ? (split ? "split" : "continuous") : "either" };
}

/** Compare breadboard connectivity with the schematic's nets. */
export function compareBreadboard(sch: SchPart[], bb: BreadboardDoc): BbResult {
  if (!railsMayBeSplit(bb.board)) return compareOnce(sch, bb, false);
  if (bb.rails !== "unknown") return compareOnce(sch, bb, bb.rails === "split");
  const cont = compareOnce(sch, bb, false), split = compareOnce(sch, bb, true);
  const ka = cont.issues.map(issueKey).join("\n"), kb = split.issues.map(issueKey).join("\n");
  if (ka === kb) return { ...cont, railModel: "either" };
  const seen = new Set<string>();
  const merged = [...cont.issues, ...split.issues].filter((i) => !seen.has(issueKey(i)) && !!seen.add(issueKey(i)));
  const railHoles = sortStr([...new Set([...bb.parts.flatMap((p) => p.holes), ...bb.wires.flatMap((w) => [w.a, w.b])])]
    .filter((h) => boardHoles(bb.board, false).get(h)?.rail));
  const message = cont.match
    ? "this layout matches the schematic only if the power rails run the full length of the board. Check your board (split rails have a gap in the red/blue line in the middle) and set the rail mode"
    : split.match
      ? "this layout matches the schematic only if the power rails are split in the middle. Check your board and set the rail mode"
      : "the result depends on whether this board's power rails are split in the middle. Check your board and set the rail mode";
  merged.push({ severity: "error", code: "ambiguous_rail", refs: [], holes: railHoles, message });
  const issues = sortIssues(merged);
  return { ...split, match: false, issues, railModel: "either" };
}

// ------------------------------------------------------------ editing helpers + persistence

export function emptyBreadboard(board: BoardId = "bb830"): BreadboardDoc {
  return { board, rails: "continuous", parts: [], wires: [] };
}

export function nextBbWireId(bb: BreadboardDoc): string {
  const used = new Set(bb.wires.map((w) => w.id));
  let n = bb.wires.length + 1;
  while (used.has(`j${n}`)) n++;
  return `j${n}`;
}

const HOLE_RE = /^([a-j][1-9][0-9]?|[TB][+-][1-9][0-9]?)$/;

/** Validate a breadboard object from a file / project version. Throws with a readable message. */
export function parseBreadboard(d: any): BreadboardDoc {
  if (!d || typeof d !== "object") throw new Error("breadboard: not an object");
  if (!BOARD_IDS.includes(d.board)) throw new Error(`breadboard: unknown board ${JSON.stringify(d.board)}`);
  if (!["continuous", "split", "unknown"].includes(d.rails)) throw new Error("breadboard: invalid rail mode");
  if (!Array.isArray(d.parts) || !Array.isArray(d.wires)) throw new Error("breadboard: parts/wires missing");
  if (d.parts.length > 500 || d.wires.length > 2000) throw new Error("breadboard too large");
  const ids = new Set<string>();
  for (const p of d.parts) {
    if (typeof p?.id !== "string" || !Array.isArray(p.holes) || p.holes.length < 2 || p.holes.length > 64
        || !p.holes.every((h: unknown) => typeof h === "string" && HOLE_RE.test(h)))
      throw new Error(`breadboard: invalid part ${JSON.stringify(p)?.slice(0, 80)}`);
    if (ids.has(p.id)) throw new Error(`breadboard: part ${p.id} placed twice`);
    ids.add(p.id);
  }
  const wids = new Set<string>();
  for (const w of d.wires) {
    if (typeof w?.id !== "string" || wids.has(w.id) || typeof w.a !== "string" || typeof w.b !== "string"
        || !HOLE_RE.test(w.a) || !HOLE_RE.test(w.b) || !WIRE_COLORS.includes(w.color))
      throw new Error(`breadboard: invalid wire ${JSON.stringify(w)?.slice(0, 80)}`);
    wids.add(w.id);
  }
  return { board: d.board, rails: d.rails,
           parts: d.parts.map((p: BbPart) => ({ id: p.id, holes: [...p.holes] })),
           wires: d.wires.map((w: BbWire) => ({ id: w.id, a: w.a, b: w.b, color: w.color })) };
}

// ------------------------------------------------------------ example layouts (exit-gate fixtures)
// Supply leads clip onto the top rails: T+ = supply +, T- = ground.

const wire = (id: string, a: string, b: string, color: WireColor): BbWire => ({ id, a, b, color });

/** RC and PWM examples: V1, R1, C1 (C1 pin 1 = out, pin 2 = ground). */
export function bbRC(): BreadboardDoc {
  return { board: "bb830", rails: "continuous",
    parts: [{ id: "V1", holes: ["T+1", "T-1"] }, { id: "R1", holes: ["c10", "c15"] }, { id: "C1", holes: ["d15", "d20"] }],
    wires: [wire("j1", "T+5", "a10", "red"), wire("j2", "a20", "T-15", "black")] };
}

export function bbDivider(): BreadboardDoc {
  return { board: "bb830", rails: "continuous",
    parts: [{ id: "V1", holes: ["T+1", "T-1"] }, { id: "R1", holes: ["b5", "b10"] }, { id: "R2", holes: ["c10", "c15"] }],
    wires: [wire("j1", "T+4", "a5", "red"), wire("j2", "a15", "T-12", "black")] };
}

export function bbRLC(): BreadboardDoc {
  return { board: "bb830", rails: "continuous",
    parts: [{ id: "V1", holes: ["T+1", "T-1"] }, { id: "R1", holes: ["c10", "c14"] }, { id: "L1", holes: ["d14", "d20"] },
            { id: "C1", holes: ["e20", "e25"] }],
    wires: [wire("j1", "T+5", "a10", "red"), wire("j2", "a25", "T-20", "black")] };
}
