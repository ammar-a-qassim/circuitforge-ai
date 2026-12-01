// Part catalog (schemas/parts.v1.json, shared with backend/parts.py) and the geometry
// derived from it: schematic pin positions and breadboard footprints.
//
// Schematic pins sit on the 20 px grid. Breadboard footprints are in 0.1" pitches
// relative to lead 1; rigid parts (DIP, TO-92, headers) keep their shape, two-lead
// parts ("leads2") have flexible leads that go in any two holes.

import catalog from "../../schemas/parts.v1.json";

export type NumberParam = { type: "number"; unit: string; default: number; min?: number; min_exclusive?: number; max?: number; label?: string };
export type EnumParam = { type: "enum"; options: string[]; default: string; label?: string };
export type ParamDecl = NumberParam | EnumParam;
export type Footprint =
  | { type: "leads2" }
  | { type: "row"; pitch: number }
  | { type: "dip"; width: number }
  | { type: "at"; at: [number, number][] };
export type Sides = { left?: number[]; right?: number[]; top?: number[]; bottom?: number[] };

export interface PartSpec {
  title: string;
  category: string;
  prefix: string;
  pins: string[];
  symbol: string;
  box?: Sides;
  art: string;
  short?: string;
  core?: boolean;
  polar: boolean;
  params: Record<string, ParamDecl>;
  footprint: Footprint;
  lead_pins?: number[];
  dc: number[][];
  sim: "spice" | "stub";
  nc_ok?: boolean;
  description: string;
}

export const CATALOG = catalog.parts as unknown as Record<string, PartSpec>;
export const CATEGORIES = catalog.categories as { id: string; title: string }[];
export const CATALOG_KINDS = Object.keys(CATALOG);
export const isCatalogKind = (k: string) => Object.prototype.hasOwnProperty.call(CATALOG, k);
export const isCore = (k: string) => !!CATALOG[k]?.core;

export type Params = Record<string, number | string>;

export function defaultParams(kind: string): Params {
  const out: Params = {};
  for (const [k, d] of Object.entries(CATALOG[kind]?.params ?? {})) out[k] = d.default;
  return out;
}

/** Physical lead -> schematic pin index. */
export const leadPins = (kind: string): number[] => CATALOG[kind].lead_pins ?? CATALOG[kind].pins.map((_, i) => i);
export const leadCount = (kind: string) => leadPins(kind).length;
export const isFlexible = (kind: string) => CATALOG[kind]?.footprint.type === "leads2";
/** Two pins, not polar: the two pins can be swapped (R, C, L, button, speaker, …). */
export const isSwappable = (kind: string) => CATALOG[kind].pins.length === 2 && !CATALOG[kind].polar;

// ------------------------------------------------------------ breadboard footprints

/** Lead offsets in 0.1" pitches from lead 1 (unrotated); null for flexible two-lead parts. */
export function footprintOffsets(kind: string): [number, number][] | null {
  const fp = CATALOG[kind].footprint;
  const n = leadCount(kind);
  switch (fp.type) {
    case "leads2": return null;
    case "row": return Array.from({ length: n }, (_, i) => [i * fp.pitch, 0]);
    case "at": return fp.at.map(([x, y]) => [x, y]);
    case "dip": {
      // pin 1 bottom-left, counter-clockwise (seen from above with the notch on the left)
      const h = n / 2;
      return Array.from({ length: n }, (_, i) => (i < h ? [i, 0] : [n - 1 - i, -fp.width]));
    }
  }
}

export type BbRot = 0 | 90 | 180 | 270;
export function rotOffset([dx, dy]: [number, number], rot: BbRot): [number, number] {
  switch (rot) {
    case 90: return [-dy + 0, dx + 0];
    case 180: return [-dx + 0, -dy + 0];
    case 270: return [dy + 0, -dx + 0];
    default: return [dx, dy];
  }
}

// ------------------------------------------------------------ schematic symbols

export type Pt = { x: number; y: number };
export interface BoxLayout {
  hw: number; y0: number; y1: number;
  pins: { pin: number; side: "left" | "right" | "top" | "bottom"; at: Pt }[];
}
export interface SymbolGeom {
  /** pin positions (local, unrotated), in catalog pin order */
  pins: Pt[];
  /** body rectangle for hit-testing and label placement */
  box: { x: number; y: number; w: number; h: number };
  layout?: BoxLayout;
}

const TWO_H: Pt[] = [{ x: -40, y: 0 }, { x: 40, y: 0 }];
const HBOX = { x: -30, y: -20, w: 60, h: 40 };
const BY_NAME: Record<string, Record<string, Pt>> = {
  bjt: { E: { x: 20, y: 40 }, B: { x: -40, y: 0 }, C: { x: 20, y: -40 } },
  fet: { S: { x: 20, y: 40 }, G: { x: -40, y: 0 }, D: { x: 20, y: -40 } },
  led_rgb: { R: { x: -40, y: -20 }, G: { x: -40, y: 0 }, B: { x: -40, y: 20 }, K: { x: 40, y: 0 } },
  spdt: { A: { x: 40, y: -20 }, COM: { x: -40, y: 0 }, B: { x: 40, y: 20 } },
  pot: { "1": { x: -40, y: 0 }, W: { x: 0, y: -40 }, "3": { x: 40, y: 0 } },
};

const up20 = (v: number) => Math.ceil(v / 20) * 20;

function boxLayout(spec: PartSpec): BoxLayout {
  const s = spec.box ?? {};
  const left = s.left ?? [], right = s.right ?? [], top = s.top ?? [], bottom = s.bottom ?? [];
  const rows = Math.max(left.length, right.length, 1);
  const first = -Math.floor((rows - 1) / 2) * 20;
  const lab = (ids: number[]) => Math.max(0, ...ids.map((i) => spec.pins[i].length));
  const across = Math.max(top.length, bottom.length);
  const hw = Math.max(40, up20(((lab(left) + lab(right)) * 6.2 + 24) / 2), up20(((across - 1) * 20) / 2 + 20));
  const y0 = first - 20, y1 = first + (rows - 1) * 20 + 20;
  const pins: BoxLayout["pins"] = [];
  left.forEach((p, i) => pins.push({ pin: p, side: "left", at: { x: -hw - 20, y: first + i * 20 } }));
  right.forEach((p, i) => pins.push({ pin: p, side: "right", at: { x: hw + 20, y: first + i * 20 } }));
  const cx = (n: number, j: number) => (j - Math.floor((n - 1) / 2)) * 20;
  top.forEach((p, j) => pins.push({ pin: p, side: "top", at: { x: cx(top.length, j), y: y0 - 20 } }));
  bottom.forEach((p, j) => pins.push({ pin: p, side: "bottom", at: { x: cx(bottom.length, j), y: y1 + 20 } }));
  return { hw, y0, y1, pins };
}

const geomCache = new Map<string, SymbolGeom>();

export function symbolGeom(kind: string): SymbolGeom {
  const hit = geomCache.get(kind);
  if (hit) return hit;
  const spec = CATALOG[kind];
  let g: SymbolGeom;
  const byName = (table: Record<string, Pt>, box: SymbolGeom["box"]): SymbolGeom =>
    ({ pins: spec.pins.map((n) => table[n]), box });
  switch (spec?.symbol) {
    case undefined: g = { pins: [{ x: 0, y: 0 }], box: { x: -12, y: -6, w: 24, h: 30 } }; break; // ground / label
    case "vsource": case "battery":
      g = { pins: [{ x: 0, y: -40 }, { x: 0, y: 40 }], box: { x: -20, y: -30, w: 40, h: 60 } }; break;
    case "isource":  // pin0 = n_plus (bottom): the drawn arrow points the way current leaves
      g = { pins: [{ x: 0, y: 40 }, { x: 0, y: -40 }], box: { x: -20, y: -30, w: 40, h: 60 } }; break;
    case "npn": case "pnp": g = byName(BY_NAME.bjt, { x: -26, y: -28, w: 52, h: 56 }); break;
    case "nmos": g = byName(BY_NAME.fet, { x: -26, y: -28, w: 52, h: 56 }); break;
    case "led_rgb": g = byName(BY_NAME.led_rgb, { x: -30, y: -30, w: 60, h: 60 }); break;
    case "spdt": g = byName(BY_NAME.spdt, { x: -30, y: -26, w: 60, h: 52 }); break;
    case "pot": g = byName(BY_NAME.pot, { x: -30, y: -30, w: 60, h: 44 }); break;
    case "box": {
      const layout = boxLayout(spec);
      const pins: Pt[] = spec.pins.map(() => ({ x: 0, y: 0 }));
      for (const p of layout.pins) pins[p.pin] = p.at;
      g = { pins, layout, box: { x: -layout.hw, y: layout.y0, w: 2 * layout.hw, h: layout.y1 - layout.y0 } };
      break;
    }
    default: g = { pins: TWO_H, box: HBOX };
  }
  geomCache.set(kind, g);
  return g;
}

/** Short value text shown next to a part. */
export function paramText(kind: string, params: Params | undefined, fmt: (v: number, unit: string) => string): string {
  const spec = CATALOG[kind];
  const decl = Object.entries(spec.params);
  if (!decl.length) return spec.short ?? "";
  const p = { ...defaultParams(kind), ...params };
  const parts = decl.map(([k, d]) => (d.type === "enum" ? String(p[k]) : fmt(Number(p[k]), d.unit)));
  if (kind === "potentiometer") return `${parts[0]} @${Math.round(Number(p.position) * 100)}%`;
  if (kind === "joystick") return `x ${Number(p.x).toFixed(2)} y ${Number(p.y).toFixed(2)}${p.button === "pressed" ? " ·SW" : ""}`;
  if (kind === "thermistor") return `${parts[0]} @${fmt(Number(p.temperature), "°C")}`;
  if (kind === "battery") return parts[0];
  if (kind === "motor") return parts[0];
  if (kind === "lm35") return `LM35 @${parts[0]}`;
  return parts.join(" ");
}
