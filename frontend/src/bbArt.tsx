// Realistic top-view drawings of parts on the breadboard.
//
// Two-lead parts are drawn in a frame centred between their two holes with x pointing
// from lead 1 to lead 2. Rigid parts are drawn in a frame whose origin is lead 1 and
// whose axes are the footprint's (see parts.ts), so the body lines up with the holes the
// part actually occupies. Units: 1 pitch (0.1") = P px.

import type * as React from "react";
import { CATALOG, Params, defaultParams, footprintOffsets } from "./parts";

export const P = 16;

const BAND = ["#111827", "#7c2d12", "#dc2626", "#f97316", "#facc15", "#16a34a", "#2563eb", "#7c3aed", "#6b7280", "#f8fafc"];
const GOLD = "#c9a227", SILVER = "#cbd5e1";
const LED_FILL: Record<string, [string, string]> = {
  red: ["#ef4444", "#fecaca"], green: ["#22c55e", "#bbf7d0"], yellow: ["#facc15", "#fef9c3"],
  blue: ["#3b82f6", "#bfdbfe"], white: ["#f1f5f9", "#ffffff"],
};

/** 4-band colour code (two digits, multiplier, gold tolerance) for a value in Ω or µH. */
export function colorBands(v: number | undefined): string[] {
  if (!v || !Number.isFinite(v) || v <= 0) return [BAND[0], BAND[0], BAND[0], GOLD];
  let e = Math.floor(Math.log10(v)) - 1;
  let d = Math.round(v / 10 ** e);
  if (d >= 100) { d = 10; e += 1; }
  const mult = e >= 0 ? BAND[Math.min(e, 9)] : e === -1 ? GOLD : SILVER;
  return [BAND[Math.floor(d / 10)], BAND[d % 10], mult, GOLD];
}

/** EIA code printed on ceramic capacitors: 100 nF -> "104". */
export function capCode(farads: number | undefined): string {
  if (!farads || farads <= 0) return "?";
  const pf = farads * 1e12;
  if (pf < 10) return `${Number(pf.toPrecision(2))}p`;
  const e = Math.floor(Math.log10(pf)) - 1;
  return `${Math.round(pf / 10 ** e)}${e}`;
}

const txt = (x: number, y: number, s: string, size = 6, fill = "#f8fafc", anchor: "middle" | "start" | "end" = "middle", rot = 0) => (
  <text x={x} y={y} fontSize={size} fill={fill} textAnchor={anchor} className="bb-art-text"
        transform={rot ? `rotate(${rot} ${x} ${y})` : undefined}>{s}</text>
);

// ------------------------------------------------------------ two-lead parts

export interface PartLike { kind: string; value?: number; dc?: number; pulse?: { v2: number } | null; params?: Params }

/** Body between two holes; `len` = distance between the holes in px. Drawn in the lead frame. */
export function TwoLeadArt({ part, len }: { part: PartLike; len: number }) {
  const spec = CATALOG[part.kind];
  const p = { ...defaultParams(part.kind), ...part.params };
  const axial = (w: number, h: number, fill: string, children?: React.ReactNode, rx = h / 2.2) => {
    const bl = Math.max(10, Math.min(len - 8, w));
    return <g>
      <rect x={-bl / 2} y={-h / 2} width={bl} height={h} rx={rx} fill={fill} className="body" />
      {children}
    </g>;
  };
  switch (spec?.art) {
    case "resistor": {
      const b = colorBands(part.value);
      return axial(30, 9, "#e7d2a6", <g>
        {[-8, -3, 2, 9].map((x, i) => <rect key={i} x={x} y={-4.5} width={2.6} height={9} fill={b[i]} />)}
      </g>);
    }
    case "inductor": {
      const b = colorBands((part.value ?? 0) * 1e6);
      return axial(26, 10, "#4d7c0f", <g>
        {[-7, -2, 3, 8].map((x, i) => <rect key={i} x={x} y={-5} width={2.4} height={10} fill={b[i]} />)}
      </g>, 5);
    }
    case "ceramic":
      return (part.value ?? 0) >= 1e-6
        ? <g><rect x={-7} y={-6} width={14} height={12} rx={2} fill="#1d4ed8" className="body" />
            {txt(0, 2.5, capCode(part.value), 5.5)}</g>
        : <g><circle r={7.5} fill="#e5a33a" className="body" /><circle r={7.5} fill="url(#bb-shine)" pointerEvents="none" />
            {txt(0, 2.2, capCode(part.value), 6, "#422006")}</g>;
    case "electrolytic": {
      const r = 10;
      return <g>
        <circle r={r} fill="#1e3a8a" className="body" />
        <path d={`M${r * Math.cos(-0.9)} ${r * Math.sin(-0.9)} A${r} ${r} 0 0 1 ${r * Math.cos(0.9)} ${r * Math.sin(0.9)}`}
              stroke="#cbd5e1" strokeWidth={4} fill="none" pointerEvents="none" />
        <path d="M-5 -5L5 5M-5 5L5 -5" stroke="#94a3b8" strokeWidth={1} pointerEvents="none" />
        {txt(r - 2.5, 2.2, "−", 7, "#1e3a8a")}
      </g>;
    }
    case "led": {
      const [c, hi] = LED_FILL[String(p.color)] ?? LED_FILL.red;
      return <g>
        <circle r={8.5} fill={c} opacity={0.55} className="body" />
        <path d="M5.5 -6.4A8.5 8.5 0 0 1 5.5 6.4Z" fill={c} opacity={0.9} pointerEvents="none" />
        <line x1={5.5} y1={-6.4} x2={5.5} y2={6.4} stroke="#334155" strokeWidth={1.2} pointerEvents="none" />
        <circle r={6} fill={c} pointerEvents="none" />
        <circle cx={-2} cy={-2.4} r={2.2} fill={hi} opacity={0.9} pointerEvents="none" />
      </g>;
    }
    case "diode": {
      const glass = p.model === "1N4148" || part.kind === "zener";
      return axial(glass ? 18 : 20, glass ? 6 : 8, glass ? "#f59e0b" : "#1f2937",
        <rect x={glass ? 4 : 5} y={glass ? -3 : -4} width={2.5} height={glass ? 6 : 8} fill={glass ? "#111827" : SILVER} />, 2);
    }
    case "ldr":
      return <g>
        <circle r={7} fill="#c2410c" className="body" />
        <path d="M-4 -4H4V-1.5H-4V1.5H4V4H-4" stroke="#fde68a" strokeWidth={1.1} fill="none" pointerEvents="none" />
      </g>;
    case "ntc":
      return <g><ellipse rx={6} ry={5} fill="#14532d" className="body" />{txt(0, 2, "NTC", 4)}</g>;
    case "crystal":
      return <g>
        <rect x={-11} y={-4.5} width={22} height={9} rx={4.5} fill="#d1d5db" stroke="#9ca3af" className="body" />
        {txt(0, 2, `${Number(((Number(p.frequency) || 0) / 1e6).toPrecision(4))}M`, 5.5, "#1f2937")}
      </g>;
    case "fuse":
      return <g>
        <rect x={-13} y={-4} width={26} height={8} rx={1} fill="#e0f2fe" stroke="#94a3b8" className="body" />
        <rect x={-13} y={-4.5} width={5} height={9} fill={SILVER} pointerEvents="none" />
        <rect x={8} y={-4.5} width={5} height={9} fill={SILVER} pointerEvents="none" />
        <path d="M-8 0Q-4 -3 0 0T8 0" stroke="#64748b" fill="none" pointerEvents="none" />
      </g>;
    case "buzzer":
      return <g>
        <circle r={11} fill="#111827" className="body" />
        <circle r={2} fill="#374151" pointerEvents="none" />
        {txt(-6, -3, "+", 7, "#f8fafc")}
      </g>;
    case "speaker":
      return <g>
        <circle r={14} fill="#4b5563" className="body" />
        <circle r={10} fill="#1f2937" pointerEvents="none" /><circle r={4} fill="#6b7280" pointerEvents="none" />
      </g>;
    case "motor":
      return <g>
        <rect x={-14} y={-9} width={28} height={18} rx={4} fill="#9ca3af" className="body" />
        <rect x={-14} y={-9} width={6} height={18} rx={2} fill="#b45309" pointerEvents="none" />
        <line x1={14} y1={0} x2={20} y2={0} stroke="#e5e7eb" strokeWidth={2} pointerEvents="none" />
        {txt(3, 2.5, "M", 7, "#1f2937")}
      </g>;
    case "lamp":
      return <g>
        <circle r={8} fill="#fef9c3" stroke="#a8a29e" className="body" />
        <path d="M-3 3L-3 -1Q0 -5 3 -1L3 3" stroke="#78716c" fill="none" pointerEvents="none" />
      </g>;
    case "battery":
      return <g>
        <rect x={-16} y={-11} width={32} height={22} rx={2} fill="#1f2937" className="body" />
        <rect x={-16} y={-11} width={9} height={22} rx={2} fill="#b45309" pointerEvents="none" />
        {txt(4, 3, `${Number(p.voltage)}V`, 8)}
      </g>;
    case "supply": {
      const v = part.kind === "vsource" ? (part.pulse ? part.pulse.v2 : part.dc ?? 0) : part.dc ?? 0;
      const u = part.kind === "vsource" ? "V" : "A";
      return <g>
        <rect x={-13} y={-8} width={26} height={16} rx={3} fill="#7f1d1d" className="body" />
        {txt(0, 3, `${part.pulse ? "∿" : ""}${Number(Math.abs(v).toPrecision(3))}${u}`, 6.5)}
      </g>;
    }
  }
  return <rect x={-12} y={-6} width={24} height={12} rx={3} fill="#9ca3af" className="body" />;
}

// ------------------------------------------------------------ rigid parts

type Shape =
  | ["rect", number, number, number, number, string, number?]      // x y w h fill rx
  | ["circle", number, number, number, string]                     // cx cy r fill
  | ["text", number, number, string, number, string?];             // x y text size fill

/** Single-row modules: body rectangle (pitches; centred on the header, which is at y = 0) and
 * decorations in the lead-1 frame. */
const MODULES: Record<string, { w: number; h: number; fill: string; shapes: Shape[] }> = {
  hc_sr04: { w: 17.7, h: 8, fill: "#1e40af", shapes: [
    ["circle", -3.1, -4.4, 3.1, "#cbd5e1"], ["circle", -3.1, -4.4, 2.3, "#475569"],
    ["circle", 6.1, -4.4, 3.1, "#cbd5e1"], ["circle", 6.1, -4.4, 2.3, "#475569"],
    ["rect", 0.6, -2.2, 1.8, 1.4, "#cbd5e1", 0.3], ["text", 1.5, -7.0, "HC-SR04", 0.9]] },
  dht11: { w: 6, h: 9, fill: "#111827", shapes: [
    ["rect", -1.5, -8.4, 5, 6.4, "#3b82f6", 0.5], ["rect", -0.9, -7.6, 3.8, 4.8, "#60a5fa", 0.3],
    ["text", 1, -1, "DHT11", 0.8]] },
  pir: { w: 12.5, h: 12.5, fill: "#166534", shapes: [
    ["circle", 1, -6, 5.3, "#f8fafc"], ["circle", 1, -6, 3.6, "#e2e8f0"], ["circle", 1, -6, 1.6, "#f1f5f9"]] },
  oled: { w: 10.8, h: 10.8, fill: "#1e3a8a", shapes: [
    ["rect", -3.3, -9.2, 9.6, 6.4, "#020617", 0.3], ["text", 1.5, -5.6, "128×64", 0.9, "#38bdf8"]] },
  lcd: { w: 31.5, h: 14.2, fill: "#15803d", shapes: [
    ["rect", -11.8, -11.6, 26.6, 8.2, "#111827", 0.4], ["rect", -10.8, -10.9, 24.6, 6.8, "#84cc16", 0.3],
    ["text", 1.5, -8.6, "CIRCUITFORGE", 1.5, "#1a2e05"], ["text", 1.5, -6.2, "LCD 16x2 I2C", 1.5, "#1a2e05"]] },
  servo: { w: 3, h: 1.4, fill: "#111827", shapes: [
    ["rect", -0.17, -5.4, 0.34, 4.8, "#7c2d12"], ["rect", 0.83, -5.4, 0.34, 4.8, "#dc2626"],
    ["rect", 1.83, -5.4, 0.34, 4.8, "#f97316"],
    ["rect", -3.5, -10.6, 9, 5, "#1d4ed8", 0.5], ["circle", -1.4, -8.1, 1.6, "#f8fafc"],
    ["rect", -3.6, -8.6, 4.4, 1, "#f8fafc", 0.4], ["text", 2.6, -7.6, "SG90", 1]] },
  relay: { w: 10.2, h: 19.7, fill: "#1e40af", shapes: [
    ["rect", -2.6, -13.5, 7.6, 7.6, "#2563eb", 0.4], ["text", 1.2, -9.2, "RELAY", 1.1],
    ["rect", -3.2, -19.4, 8.8, 4, "#16a34a", 0.3], ["circle", -1.6, -17.4, 0.9, "#cbd5e1"],
    ["circle", 1, -17.4, 0.9, "#cbd5e1"], ["circle", 3.6, -17.4, 0.9, "#cbd5e1"], ["circle", 3.6, -3.4, 0.5, "#ef4444"]] },
  mpu6050: { w: 8, h: 6.3, fill: "#6d28d9", shapes: [
    ["rect", 2.3, -4.4, 2.6, 2.6, "#111827", 0.2], ["text", 3.5, -0.9, "MPU-6050", 0.75]] },
  hc05: { w: 6.4, h: 14.6, fill: "#1d4ed8", shapes: [
    ["rect", -0.6, -13.9, 6.2, 11.2, "#15803d", 0.3], ["rect", 0.3, -13.4, 4.4, 2.4, "#ca8a04", 0.1],
    ["text", 2.5, -6, "HC-05", 1]] },
  sound: { w: 5.6, h: 13.3, fill: "#b91c1c", shapes: [
    ["circle", 1.5, -10.4, 2.4, "#cbd5e1"], ["circle", 1.5, -10.4, 1.7, "#1f2937"],
    ["rect", 0.4, -6.4, 2.2, 2.2, "#2563eb", 0.2], ["circle", 1.5, -5.3, 0.6, "#f8fafc"], ["rect", 0.5, -3.3, 2, 1.4, "#111827"]] },
  encoder: { w: 7.9, h: 10.4, fill: "#111827", shapes: [
    ["rect", -1.5, -9.2, 7, 6.6, "#9ca3af", 0.3], ["circle", 2, -5.9, 2.6, "#4b5563"], ["circle", 2, -5.9, 1.2, "#d1d5db"]] },
  joystick: { w: 13.4, h: 10.2, fill: "#111827", shapes: [
    ["circle", 2, -5.6, 4.4, "#374151"], ["circle", 2, -5.6, 3.2, "#111827"], ["circle", 2, -5.6, 2.4, "#4b5563"]] },
};

function render(shapes: Shape[]) {
  return shapes.map((s, i) => {
    if (s[0] === "rect") return <rect key={i} x={s[1] * P} y={s[2] * P} width={s[3] * P} height={s[4] * P} fill={s[5]} rx={(s[6] ?? 0) * P} pointerEvents="none" />;
    if (s[0] === "circle") return <circle key={i} cx={s[1] * P} cy={s[2] * P} r={s[3] * P} fill={s[4]} pointerEvents="none" />;
    return <g key={i}>{txt(s[1] * P, s[2] * P, s[3], s[4] * P, s[5] ?? "#f8fafc")}</g>;
  });
}

const pinRing = (x: number, y: number, k: number) =>
  <rect key={k} x={x * P - 3} y={y * P - 3} width={6} height={6} rx={1.2} fill="#d4af37" stroke="#92400e" strokeWidth={0.5} pointerEvents="none" />;

/** Rigid part in its footprint frame (origin = lead 1, before rotation). */
export function RigidArt({ part, label }: { part: PartLike; label: string }) {
  const spec = CATALOG[part.kind];
  const offs = footprintOffsets(part.kind) ?? [];
  const p = { ...defaultParams(part.kind), ...part.params };
  const n = offs.length;
  const legs = <g>{offs.map(([x, y], k) => <rect key={k} x={x * P - 2} y={y * P - 2} width={4} height={4} fill="#d1d5db" pointerEvents="none" />)}</g>;
  const fp = spec.footprint;
  const name = String(p.model ?? spec.short ?? "");
  switch (spec.art) {
    case "dip": {
      const cols = n / 2, w = fp.type === "dip" ? fp.width : 3;
      const x0 = -0.45 * P, x1 = (cols - 0.55) * P, y0 = (-w + 0.45) * P, y1 = -0.45 * P;
      return <g>
        {offs.map(([x, y], k) => <rect key={k} x={x * P - 2.5} y={(y < 0 ? y + 0.1 : y - 0.55) * P} width={5} height={0.45 * P} fill="#d1d5db" pointerEvents="none" />)}
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={2} fill="#1f2937" className="body" />
        <path d={`M${x0} ${(y0 + y1) / 2 - 4}A4 4 0 0 1 ${x0} ${(y0 + y1) / 2 + 4}`} fill="#4b5563" pointerEvents="none" />
        <circle cx={0} cy={y1 - 3.5} r={1.6} fill="#6b7280" pointerEvents="none" />
        {txt((x0 + x1) / 2, (y0 + y1) / 2 + 2.5, label, cols > 6 ? 7 : 6)}
      </g>;
    }
    case "seven_segment": {
      const x0 = -0.6 * P, x1 = 4.6 * P, y0 = -6.9 * P, y1 = 0.9 * P;
      const S = (d: string) => <path d={d} stroke="#7f1d1d" strokeWidth={4} strokeLinecap="round" fill="none" pointerEvents="none" />;
      const cx = 2 * P, cy = -3 * P, sw = 1.1 * P, sh = 1.6 * P;
      return <g>
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={2} fill="#262626" className="body" />
        {S(`M${cx - sw} ${cy - 2 * sh}H${cx + sw} M${cx + sw + 1} ${cy - 2 * sh + 2}V${cy - 2} M${cx + sw + 1} ${cy + 2}V${cy + 2 * sh - 2}
            M${cx - sw} ${cy + 2 * sh}H${cx + sw} M${cx - sw - 1} ${cy + 2}V${cy + 2 * sh - 2} M${cx - sw - 1} ${cy - 2 * sh + 2}V${cy - 2} M${cx - sw} ${cy}H${cx + sw}`)}
        <circle cx={cx + sw + 6} cy={cy + 2 * sh} r={2} fill="#7f1d1d" pointerEvents="none" />
      </g>;
    }
    case "nano": case "pico": case "esp32": {
      const cols = n / 2, w = fp.type === "dip" ? fp.width : 6;
      const cfg = spec.art === "nano" ? { fill: "#1d4ed8", label: "NANO", usb: "right" }
        : spec.art === "pico" ? { fill: "#15803d", label: "PICO", usb: "left" } : { fill: "#111827", label: "ESP32", usb: "right" };
      const x0 = -0.75 * P, x1 = (cols - 0.25) * P, y0 = (-w - 0.75) * P, y1 = 0.75 * P;
      const midY = (y0 + y1) / 2;
      const usbX = cfg.usb === "right" ? x1 - 0.6 * P : x0 - 0.6 * P;
      return <g>
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={3} fill={cfg.fill} className="body" />
        <rect x={usbX} y={midY - 0.9 * P} width={1.2 * P} height={1.8 * P} rx={1.5} fill="#cbd5e1" stroke="#64748b" strokeWidth={0.6} pointerEvents="none" />
        {spec.art === "esp32" && <>
          <rect x={x0 + 2.2 * P} y={midY - 2.6 * P} width={7.4 * P} height={5.2 * P} rx={1.5} fill="#cbd5e1" pointerEvents="none" />
          <path d={`M${x0 + 0.4 * P} ${midY + 2 * P}v-4h3v4h3v-4h3v4h3v-4`} stroke="#d4af37" fill="none" pointerEvents="none" />
          {txt(x0 + 5.9 * P, midY + 0.5 * P, "ESP-WROOM-32", 7, "#334155")}
        </>}
        {spec.art !== "esp32" && <>
          <rect x={(x0 + x1) / 2 - 1.3 * P} y={midY - 1.3 * P} width={2.6 * P} height={2.6 * P} fill="#111827"
                transform={spec.art === "nano" ? `rotate(45 ${(x0 + x1) / 2} ${midY})` : undefined} pointerEvents="none" />
          {txt((x0 + x1) / 2, midY + 3, spec.art === "nano" ? "328P" : "RP2040", 6, "#9ca3af")}
          <rect x={(x0 + x1) / 2 + 3 * P} y={midY - 0.5 * P} width={P} height={P} rx={2} fill="#f8fafc" pointerEvents="none" />
        </>}
        {txt((x0 + x1) / 2 - 4 * P, midY + 3, cfg.label, 8)}
        {offs.map(([x, y], k) => pinRing(x, y, k))}
        {offs.map(([x, y], k) => (
          <g key={`t${k}`}>{txt(x * P, (y < 0 ? y + 0.95 : y - 0.75) * P, spec.pins[(spec.lead_pins ?? [])[k] ?? k], 3.8, "#e2e8f0", "middle")}</g>
        ))}
      </g>;
    }
    case "to92": case "ir_receiver": {
      const ir = spec.art === "ir_receiver";
      return <g>
        {legs}
        <path d={`M${-0.35 * P} ${0.35 * P}H${2.35 * P}A${1.45 * P} ${1.3 * P} 0 0 0 ${-0.35 * P} ${0.35 * P}Z`}
              fill="#1f2937" className="body" transform={ir ? `translate(0 ${-0.2 * P})` : undefined} />
        {ir && <circle cx={P} cy={-0.6 * P} r={0.55 * P} fill="#374151" pointerEvents="none" />}
        {txt(P, -0.15 * P, name, name.length > 6 ? 4.2 : 5)}
      </g>;
    }
    case "to220":
      return <g>
        {legs}
        <rect x={-0.55 * P} y={-3.1 * P} width={3.1 * P} height={1.8 * P} rx={1} fill="#cbd5e1" className="body" />
        <circle cx={P} cy={-2.25 * P} r={0.45 * P} fill="#64748b" pointerEvents="none" />
        <rect x={-0.55 * P} y={-1.4 * P} width={3.1 * P} height={1.75 * P} rx={1} fill="#111827" pointerEvents="none" />
        {txt(P, -0.25 * P, name, name.length > 5 ? 5 : 6)}
      </g>;
    case "pot":
      return <g>
        {legs}
        <rect x={-0.45 * P} y={-2.7 * P} width={2.9 * P} height={2.9 * P} rx={2} fill="#2563eb" className="body" />
        <circle cx={P} cy={-1.25 * P} r={0.95 * P} fill="#f8fafc" pointerEvents="none" />
        <path d={`M${P - 5} ${-1.25 * P}h10 M${P} ${-1.25 * P - 5}v10`} stroke="#94a3b8" strokeWidth={2}
              transform={`rotate(${(Number(p.position) - 0.5) * 270} ${P} ${-1.25 * P})`} pointerEvents="none" />
      </g>;
    case "slide":
      return <g>
        {legs}
        <rect x={-0.6 * P} y={-0.9 * P} width={3.2 * P} height={1.4 * P} rx={1.5} fill="#1f2937" className="body" />
        <rect x={(p.position === "A" ? 0.05 : 0.95) * P} y={-0.6 * P} width={P} height={0.8 * P} rx={1} fill="#e5e7eb" pointerEvents="none" />
      </g>;
    case "pushbutton":
      return <g>
        {legs}
        <rect x={-0.4 * P} y={-3.4 * P} width={2.8 * P} height={3.8 * P} rx={2} fill="#1f2937" className="body" />
        <circle cx={P} cy={-1.5 * P} r={0.95 * P} fill={p.state === "pressed" ? "#111827" : "#4b5563"} stroke="#0f172a" pointerEvents="none" />
      </g>;
    case "led_rgb":
      return <g>
        {legs}
        <circle cx={1.5 * P} cy={-0.1 * P} r={1.55 * P} fill="#f1f5f9" opacity={0.75} className="body" />
        <circle cx={1.1 * P} cy={-0.3 * P} r={0.4 * P} fill="#ef4444" opacity={0.6} pointerEvents="none" />
        <circle cx={1.9 * P} cy={-0.3 * P} r={0.4 * P} fill="#22c55e" opacity={0.6} pointerEvents="none" />
        <circle cx={1.5 * P} cy={0.25 * P} r={0.4 * P} fill="#3b82f6" opacity={0.6} pointerEvents="none" />
      </g>;
  }
  const m = MODULES[spec.art];
  if (m) {
    const cx = ((n - 1) / 2) * P;
    return <g>
      <rect x={cx - (m.w / 2) * P} y={(-m.h + 0.6) * P} width={m.w * P} height={m.h * P} rx={3} fill={m.fill} className="body" opacity={0.96} />
      {render(m.shapes)}
      <rect x={-0.5 * P} y={-0.5 * P} width={n * P} height={P} fill="#111827" pointerEvents="none" />
      {offs.map(([x, y], k) => pinRing(x, y, k))}
      {offs.map(([x], k) => <g key={`t${k}`}>{txt(x * P, -0.75 * P, spec.pins[k], 4, "#e2e8f0")}</g>)}
    </g>;
  }
  // unknown art: a plain package
  return <g>{legs}<rect x={-0.5 * P} y={-1.5 * P} width={(Math.max(...offs.map((o) => o[0]), 0) + 1) * P} height={2 * P} rx={2} fill="#374151" className="body" /></g>;
}
