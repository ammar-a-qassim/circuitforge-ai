// Schematic document model, connectivity extraction, and conversion to the
// backend's canonical Circuit JSON v1 (schemas/circuit.v1.json).
// The schematic view keeps its own coordinates; the netlist is derived from it.

import { BreadboardDoc, bbDivider, bbRC, bbRLC, parseBreadboard } from "./breadboard";
import { CATALOG, CATALOG_KINDS, Params, defaultParams, isCatalogKind, isCore, symbolGeom } from "./parts";

export const GRID = 20;

export type Pt = { x: number; y: number };
export type Rot = 0 | 90 | 180 | 270;
/** any part of the catalog (schemas/parts.v1.json): "resistor", "led", "arduino_nano", … */
export type ElectricalKind = string;
/** catalog kinds plus the two schematic-only symbols */
export type Kind = ElectricalKind | "ground" | "label";

export interface Pulse {
  v1: number; v2: number; delay: number; rise: number; fall: number; width: number; period: number;
}

export interface Part {
  id: string;
  kind: Kind;
  x: number;
  y: number;
  rot: Rot;
  value?: number;          // ohms / farads / henries
  dc?: number;             // volts (vsource) or amps (isource)
  pulse?: Pulse | null;
  name?: string;           // net label text
  params?: Params;         // catalog parts other than the five core kinds (schemas/parts.v1.json)
}

export interface Wire { id: string; a: Pt; b: Pt }

export type Analysis = { type: "op" } | { type: "tran"; step: number; stop: number };

export interface ScopeChannel { trace: string | null; scale: number; offset: number }
export interface ScopeSettings { channels: ScopeChannel[]; tdiv: number; tpos: number }
/** Instrument setups are saved with the schematic (docs/02 instrument_settings). */
export interface Instruments { scope?: ScopeSettings }

export interface SchematicDoc {
  format: "circuitforge.schematic";
  version: 1;
  name: string;
  parts: Part[];
  wires: Wire[];
  analysis: Analysis;
  instruments?: Instruments;
  /** physical breadboard layout of the same parts (checked against the schematic, never the source of nets) */
  breadboard?: BreadboardDoc;
}

export const ELECTRICAL: ElectricalKind[] = CATALOG_KINDS;
export const isElectrical = (k: Kind): boolean => isCatalogKind(k);

export const PREFIX: Record<Kind, string> = {
  ...Object.fromEntries(CATALOG_KINDS.map((k) => [k, CATALOG[k].prefix])), ground: "GND", label: "NET",
};

export const UNIT: Partial<Record<Kind, string>> = { resistor: "Ω", capacitor: "F", inductor: "H" };

export const ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
/** '__' is reserved for nodes inside parts (backend/parts.py) */
export const NODE_RE = /^(?!.*__)[A-Za-z0-9_]{1,32}$/;

export function emptyDoc(name = "untitled"): SchematicDoc {
  return { format: "circuitforge.schematic", version: 1, name, parts: [], wires: [],
           analysis: { type: "tran", step: 1e-5, stop: 5e-3 } };
}

// ------------------------------------------------------------ geometry

export const snap = (v: number) => Math.round(v / GRID) * GRID;
export const snapPt = (p: Pt): Pt => ({ x: snap(p.x), y: snap(p.y) });
export const key = (p: Pt) => `${p.x},${p.y}`;
export const samePt = (a: Pt, b: Pt) => a.x === b.x && a.y === b.y;

/** Pin positions in part-local coordinates (before rotation), in catalog pin order.
 * Sources are vertical: vsource pin0 = + (top); isource pin0 = n_plus (bottom),
 * so the drawn arrow (pointing up) is the direction current leaves the source. */
export function localPins(kind: Kind): Pt[] {
  return symbolGeom(kind).pins;
}

export function rotate(p: Pt, rot: Rot): Pt {
  switch (rot) {
    case 90: return { x: -p.y, y: p.x };
    case 180: return { x: -p.x, y: -p.y };
    case 270: return { x: p.y, y: -p.x };
    default: return { x: p.x, y: p.y };
  }
}

export function pinPositions(part: Part): Pt[] {
  return localPins(part.kind).map((p) => {
    const r = rotate(p, part.rot);
    return { x: part.x + r.x + 0, y: part.y + r.y + 0 }; // +0 normalizes -0
  });
}

/** True if p lies on segment ab, excluding the endpoints. */
export function onSegmentInterior(p: Pt, a: Pt, b: Pt): boolean {
  if (samePt(p, a) || samePt(p, b)) return false;
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  if (cross !== 0) return false;
  return Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x)
      && Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y);
}

/** Manhattan route a -> b: horizontal first, then vertical. Drops zero-length legs. */
export function lRoute(a: Pt, b: Pt): [Pt, Pt][] {
  const mid = { x: b.x, y: a.y };
  return ([[a, mid], [mid, b]] as [Pt, Pt][]).filter(([p, q]) => !samePt(p, q));
}

// ------------------------------------------------------------ connectivity

class DSU {
  private parent = new Map<string, string>();
  find(x: string): string {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let r = x;
    while (this.parent.get(r) !== r) r = this.parent.get(r)!;
    let c = x;
    while (this.parent.get(c) !== r) { const n = this.parent.get(c)!; this.parent.set(c, r); c = n; }
    return r;
  }
  union(a: string, b: string) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.parent.set(ra, rb); }
}

export interface Connectivity {
  /** `${partId}:${pinIndex}` -> net name ("0" = ground) for electrical parts */
  netOfPin: Map<string, string>;
  /** net name -> points belonging to that net (for highlighting) */
  netPoints: Map<string, Pt[]>;
  junctions: Pt[];
  issues: string[];
}

export function extractConnectivity(doc: SchematicDoc): Connectivity {
  const dsu = new DSU();
  const issues: string[] = [];
  const GROUND_KEY = "#ground";
  const points: Pt[] = [];
  const degree = new Map<string, number>();
  const bump = (p: Pt, n = 1) => degree.set(key(p), (degree.get(key(p)) ?? 0) + n);

  for (const w of doc.wires) {
    dsu.union(key(w.a), key(w.b));
    points.push(w.a, w.b);
    bump(w.a); bump(w.b);
  }
  for (const part of doc.parts) {
    for (const p of pinPositions(part)) {
      points.push(p);
      dsu.find(key(p));
      if (part.kind !== "label") bump(p);
      if (part.kind === "ground") dsu.union(key(p), GROUND_KEY);
    }
  }
  // T-junctions: any pin or wire endpoint on another wire's interior joins it.
  for (const p of points) {
    for (const w of doc.wires) {
      if (onSegmentInterior(p, w.a, w.b)) { dsu.union(key(p), key(w.a)); bump(p, 2); }
    }
  }
  // Net labels with the same name are the same net.
  const labelRoot = new Map<string, string>();
  for (const part of doc.parts.filter((p) => p.kind === "label")) {
    const name = (part.name ?? "").toLowerCase();
    if (!NODE_RE.test(name)) { issues.push(`net label ${part.id}: invalid name "${part.name ?? ""}"`); continue; }
    if (name === "0" || name === "gnd") { dsu.union(key(pinPositions(part)[0]), GROUND_KEY); continue; }
    const pk = key(pinPositions(part)[0]);
    if (labelRoot.has(name)) dsu.union(pk, labelRoot.get(name)!); else labelRoot.set(name, pk);
  }

  // Name each net: ground -> "0", else its label, else n1, n2, ... in spatial order.
  const groundRoot = dsu.find(GROUND_KEY);
  const rootName = new Map<string, string>();
  rootName.set(groundRoot, "0");
  for (const [name, pk] of [...labelRoot.entries()].sort()) {
    const r = dsu.find(pk);
    if (r === groundRoot) { issues.push(`net label "${name}" is shorted to ground`); continue; }
    const existing = rootName.get(r);
    if (existing && existing !== name) issues.push(`net labels "${existing}" and "${name}" are on the same net`);
    else rootName.set(r, name);
  }
  const taken = new Set(rootName.values());
  const pinRefs: { ref: string; root: string; p: Pt }[] = [];
  for (const part of doc.parts.filter((p) => isElectrical(p.kind))) {
    pinPositions(part).forEach((p, i) => pinRefs.push({ ref: `${part.id}:${i}`, root: dsu.find(key(p)), p }));
  }
  const unnamed = [...new Set(pinRefs.map((r) => r.root).filter((r) => !rootName.has(r)))];
  const minPt = (root: string) => {
    const ps = pinRefs.filter((r) => r.root === root).map((r) => r.p);
    return ps.reduce((m, p) => (p.x < m.x || (p.x === m.x && p.y < m.y) ? p : m));
  };
  unnamed.sort((a, b) => { const pa = minPt(a), pb = minPt(b); return pa.x - pb.x || pa.y - pb.y; });
  let k = 1;
  for (const r of unnamed) {
    while (taken.has(`n${k}`)) k++;
    rootName.set(r, `n${k}`); taken.add(`n${k}`);
  }

  const netOfPin = new Map(pinRefs.map((r) => [r.ref, rootName.get(r.root)!]));
  const netPoints = new Map<string, Pt[]>();
  for (const p of points) {
    const name = rootName.get(dsu.find(key(p)));
    if (name) netPoints.set(name, [...(netPoints.get(name) ?? []), p]);
  }
  const junctions = [...degree.entries()].filter(([, d]) => d >= 3)
    .map(([kk]) => { const [x, y] = kk.split(",").map(Number); return { x, y }; });
  return { netOfPin, netPoints, junctions, issues };
}

// ------------------------------------------------------------ Circuit JSON v1

export interface CircuitV1 {
  schema_version: "1.0";
  name: string;
  components: Record<string, unknown>[];
  analysis: Analysis;
}

export function toCircuit(doc: SchematicDoc): { circuit: CircuitV1; issues: string[] } {
  const conn = extractConnectivity(doc);
  const issues = [...conn.issues];
  const components: Record<string, unknown>[] = [];
  for (const part of doc.parts) {
    if (!isElectrical(part.kind)) continue;
    if (!ID_RE.test(part.id)) issues.push(`invalid component id "${part.id}"`);
    const nodes = localPins(part.kind).map((_, i) => conn.netOfPin.get(`${part.id}:${i}`)!);
    const base = { type: part.kind, id: part.id, nodes };
    switch (part.kind) {
      case "resistor": components.push({ ...base, resistance: part.value }); break;
      case "capacitor": components.push({ ...base, capacitance: part.value }); break;
      case "inductor": components.push({ ...base, inductance: part.value }); break;
      case "vsource": case "isource":
        components.push(part.pulse ? { ...base, pulse: part.pulse } : { ...base, dc: part.dc ?? 0 }); break;
      default: components.push({ ...base, params: { ...defaultParams(part.kind), ...part.params } });
    }
  }
  if (components.length === 0) issues.push("schematic has no electrical components");
  const name = doc.name.replace(/[\r\n]/g, " ").slice(0, 100) || "untitled";
  return { circuit: { schema_version: "1.0", name, components, analysis: doc.analysis }, issues };
}

// ------------------------------------------------------------ editing helpers

export function nextId(doc: SchematicDoc, kind: Kind): string {
  const prefix = PREFIX[kind];
  const used = new Set(doc.parts.map((p) => p.id.toLowerCase()));
  let n = 1;
  while (used.has(`${prefix}${n}`.toLowerCase())) n++;
  return `${prefix}${n}`;
}

export function newPart(doc: SchematicDoc, kind: Kind, at: Pt): Part {
  const p: Part = { id: nextId(doc, kind), kind, ...snapPt(at), rot: 0 };
  if (kind === "resistor") p.value = 1e3;
  if (kind === "capacitor") p.value = 1e-6;
  if (kind === "inductor") p.value = 1e-3;
  if (kind === "vsource") { p.dc = 5; p.pulse = null; }
  if (kind === "isource") { p.dc = 1e-3; p.pulse = null; }
  if (kind === "label") p.name = "out";
  if (isCatalogKind(kind) && !isCore(kind)) p.params = defaultParams(kind);
  return p;
}

export function nextWireId(doc: SchematicDoc): string {
  let n = doc.wires.length + 1;
  const used = new Set(doc.wires.map((w) => w.id));
  while (used.has(`w${n}`)) n++;
  return `w${n}`;
}

// ------------------------------------------------------------ engineering notation

const SUFFIX: [RegExp, number][] = [
  [/meg$/i, 1e6], [/T$/, 1e12], [/G$/, 1e9], [/M$/, 1e6], [/k$/i, 1e3], [/m$/, 1e-3],
  [/[uµμ]$/, 1e-6], [/n$/, 1e-9], [/p$/, 1e-12], [/f$/, 1e-15],
];

/** "4.7k" -> 4700, "1u" -> 1e-6, "10meg" -> 1e7, "2.2kΩ" -> 2200. M = mega, m = milli. */
export function parseEng(text: string): number | null {
  let s = text.trim().replace(/\s+/g, "").replace(/([Oo]hms?|Ω|[FHVAs])$/, ""); // case-sensitive: "f" is femto, not farad
  if (s === "") return null;
  let mult = 1;
  for (const [re, m] of SUFFIX) {
    if (re.test(s)) { mult = m; s = s.replace(re, ""); break; }
  }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
  const v = Number(s) * mult;
  return Number.isFinite(v) ? v : null;
}

const PREFIXES: [number, string][] = [
  [1e12, "T"], [1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"], [1e-15, "f"],
];

export function formatEng(v: number | undefined, unit = ""): string {
  if (v === undefined || !Number.isFinite(v)) return "?";
  if (v === 0) return `0${unit}`;
  const a = Math.abs(v);
  const [m, pre] = PREFIXES.find(([m]) => a >= m * 0.9995) ?? PREFIXES[PREFIXES.length - 1];
  return `${Number((v / m).toPrecision(4))}${pre}${unit}`;
}

// ------------------------------------------------------------ persistence

const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isPt = (p: unknown): p is Pt => !!p && isNum((p as Pt).x) && isNum((p as Pt).y);
const KINDS: Kind[] = [...ELECTRICAL, "ground", "label"];
const isPlainObject = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);

/** Parse and validate a saved schematic. Throws with a readable message. */
export function parseDoc(text: string): SchematicDoc {
  let d: any;
  try { d = JSON.parse(text); } catch { throw new Error("file is not valid JSON"); }
  if (d?.format !== "circuitforge.schematic") throw new Error("not a CircuitForge schematic file");
  if (d.version !== 1) throw new Error(`unsupported schematic version ${d.version}`);
  if (!Array.isArray(d.parts) || !Array.isArray(d.wires)) throw new Error("parts/wires missing");
  if (d.parts.length > 500 || d.wires.length > 5000) throw new Error("schematic too large");
  const ids = new Set<string>();
  for (const p of d.parts) {
    if (typeof p?.id !== "string" || !KINDS.includes(p.kind) || !isNum(p.x) || !isNum(p.y)
        || ![0, 90, 180, 270].includes(p.rot)) throw new Error(`invalid part ${JSON.stringify(p)?.slice(0, 80)}`);
    if (p.params !== undefined && (!isPlainObject(p.params)
        || !Object.values(p.params).every((v) => typeof v === "string" || isNum(v))))
      throw new Error(`invalid parameters on part ${p.id}`);
    if (ids.has(p.id.toLowerCase())) throw new Error(`duplicate part id ${p.id}`);
    ids.add(p.id.toLowerCase());
  }
  for (const w of d.wires) {
    if (typeof w?.id !== "string" || !isPt(w.a) || !isPt(w.b)) throw new Error("invalid wire");
  }
  const an = d.analysis;
  if (!(an?.type === "op" || (an?.type === "tran" && isNum(an.step) && isNum(an.stop))))
    throw new Error("invalid analysis");
  const out: SchematicDoc = { format: d.format, version: 1, name: String(d.name ?? "untitled"),
                             parts: d.parts, wires: d.wires, analysis: an };
  const sc = d.instruments?.scope;
  if (sc && Array.isArray(sc.channels) && sc.channels.length <= 8 && isNum(sc.tdiv) && sc.tdiv > 0 && isNum(sc.tpos)
      && sc.channels.every((c: any) => (c.trace === null || typeof c.trace === "string") && isNum(c.scale) && c.scale > 0 && isNum(c.offset))) {
    out.instruments = { scope: sc };
  } // invalid/absent instrument settings are dropped, not fatal
  if (d.breadboard !== undefined) out.breadboard = parseBreadboard(d.breadboard); // layout is user work: invalid = error
  return out;
}

export function serializeDoc(doc: SchematicDoc): string {
  return JSON.stringify(doc, null, 2);
}

// ------------------------------------------------------------ examples

export function exampleRC(): SchematicDoc {
  return {
    format: "circuitforge.schematic", version: 1, name: "RC low-pass step",
    analysis: { type: "tran", step: 1e-5, stop: 5e-3 },
    parts: [
      { id: "V1", kind: "vsource", x: 200, y: 300, rot: 0, dc: 0, pulse: { v1: 0, v2: 5, delay: 0, rise: 1e-9, fall: 1e-9, width: 1, period: 2 } },
      { id: "R1", kind: "resistor", x: 300, y: 260, rot: 0, value: 1e3 },
      { id: "C1", kind: "capacitor", x: 400, y: 300, rot: 90, value: 1e-6 },
      { id: "GND1", kind: "ground", x: 300, y: 380, rot: 0 },
      { id: "NET1", kind: "label", x: 400, y: 220, rot: 0, name: "out" },
      { id: "NET2", kind: "label", x: 200, y: 220, rot: 0, name: "in" },
    ],
    wires: [
      { id: "w1", a: { x: 200, y: 260 }, b: { x: 260, y: 260 } },
      { id: "w2", a: { x: 340, y: 260 }, b: { x: 400, y: 260 } },
      { id: "w3", a: { x: 200, y: 340 }, b: { x: 200, y: 380 } },
      { id: "w4", a: { x: 200, y: 380 }, b: { x: 400, y: 380 } },
      { id: "w5", a: { x: 400, y: 340 }, b: { x: 400, y: 380 } },
      { id: "w6", a: { x: 400, y: 220 }, b: { x: 400, y: 260 } },
      { id: "w7", a: { x: 200, y: 220 }, b: { x: 200, y: 260 } },
    ],
    breadboard: bbRC(),
  };
}

export function exampleDivider(): SchematicDoc {
  return {
    format: "circuitforge.schematic", version: 1, name: "Voltage divider",
    analysis: { type: "op" },
    parts: [
      { id: "V1", kind: "vsource", x: 200, y: 300, rot: 0, dc: 12, pulse: null },
      { id: "R1", kind: "resistor", x: 360, y: 220, rot: 90, value: 10e3 },
      { id: "R2", kind: "resistor", x: 360, y: 340, rot: 90, value: 4.7e3 },
      { id: "GND1", kind: "ground", x: 280, y: 400, rot: 0 },
      { id: "NET1", kind: "label", x: 420, y: 280, rot: 0, name: "out" },
    ],
    wires: [
      { id: "w1", a: { x: 200, y: 260 }, b: { x: 200, y: 180 } },
      { id: "w2", a: { x: 200, y: 180 }, b: { x: 360, y: 180 } },
      { id: "w3", a: { x: 360, y: 260 }, b: { x: 360, y: 300 } },
      { id: "w4", a: { x: 360, y: 280 }, b: { x: 420, y: 280 } },
      { id: "w5", a: { x: 200, y: 340 }, b: { x: 200, y: 400 } },
      { id: "w6", a: { x: 200, y: 400 }, b: { x: 360, y: 400 } },
      { id: "w7", a: { x: 360, y: 380 }, b: { x: 360, y: 400 } },
    ],
    breadboard: bbDivider(),
  };
}

/** RLC series step response: lightly damped ringing (f_d = 5030.5 Hz). Exit-gate circuit. */
export function exampleRLC(): SchematicDoc {
  return {
    format: "circuitforge.schematic", version: 1, name: "RLC ringing",
    analysis: { type: "tran", step: 1e-6, stop: 2e-3 },
    parts: [
      { id: "V1", kind: "vsource", x: 200, y: 300, rot: 0, dc: 0, pulse: { v1: 0, v2: 1, delay: 0, rise: 1e-9, fall: 1e-9, width: 1, period: 2 } },
      { id: "R1", kind: "resistor", x: 280, y: 260, rot: 0, value: 2 },
      { id: "L1", kind: "inductor", x: 400, y: 260, rot: 0, value: 1e-3 },
      { id: "C1", kind: "capacitor", x: 480, y: 300, rot: 90, value: 1e-6 },
      { id: "GND1", kind: "ground", x: 340, y: 380, rot: 0 },
      { id: "NET1", kind: "label", x: 200, y: 220, rot: 0, name: "in" },
      { id: "NET2", kind: "label", x: 480, y: 220, rot: 0, name: "out" },
    ],
    wires: [
      { id: "w1", a: { x: 200, y: 260 }, b: { x: 240, y: 260 } },
      { id: "w2", a: { x: 320, y: 260 }, b: { x: 360, y: 260 } },
      { id: "w3", a: { x: 440, y: 260 }, b: { x: 480, y: 260 } },
      { id: "w4", a: { x: 200, y: 340 }, b: { x: 200, y: 380 } },
      { id: "w5", a: { x: 200, y: 380 }, b: { x: 480, y: 380 } },
      { id: "w6", a: { x: 480, y: 340 }, b: { x: 480, y: 380 } },
      { id: "w7", a: { x: 200, y: 220 }, b: { x: 200, y: 260 } },
      { id: "w8", a: { x: 480, y: 220 }, b: { x: 480, y: 260 } },
    ],
    breadboard: bbRLC(),
  };
}

/** 1 kHz 25 % PWM into an RC low-pass (tau = 10 ms): output averages ~1.25 V. Exit-gate circuit. */
export function examplePWM(): SchematicDoc {
  const d = exampleRC();
  d.name = "PWM into RC filter";
  d.analysis = { type: "tran", step: 1e-5, stop: 8e-2 };
  d.parts = d.parts.map((p) =>
    p.id === "V1" ? { ...p, pulse: { v1: 0, v2: 5, delay: 0, rise: 1e-6, fall: 1e-6, width: 2.5e-4, period: 1e-3 } }
    : p.id === "R1" ? { ...p, value: 10e3 }
    : p.id === "NET2" ? { ...p, name: "pwm" }
    : p);
  return d;
}

export const EXAMPLES: Record<string, { label: string; make: () => SchematicDoc }> = {
  rc: { label: "RC low-pass step", make: exampleRC },
  rlc: { label: "RLC ringing", make: exampleRLC },
  pwm: { label: "PWM into RC filter", make: examplePWM },
  divider: { label: "Voltage divider (op)", make: exampleDivider },
};
