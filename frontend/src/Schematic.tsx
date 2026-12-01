import type * as React from "react";
import { useRef, useState } from "react";
import {
  Connectivity, GRID, Kind, Part, Pt, SchematicDoc, UNIT, formatEng, lRoute, onSegmentInterior, pinPositions, rotate, samePt, snapPt,
} from "./model";
import { CATALOG, paramText, symbolGeom } from "./parts";

export type Tool = { mode: "select" } | { mode: "wire" } | { mode: "place"; kind: Kind };
export type Selection = { type: "part" | "wire"; id: string } | null;

const W = 1600;
const H = 1000;

interface Props {
  doc: SchematicDoc;
  conn: Connectivity;
  tool: Tool;
  selection: Selection;
  highlightNet: string | null;
  /** ERC: part ids (lower-case) and net names with errors */
  errorParts: Set<string>;
  errorNets: Set<string>;
  onSelect: (s: Selection) => void;
  onPlace: (kind: Kind, at: Pt) => void;
  onAddWires: (segments: [Pt, Pt][]) => void;
  /** begin=true marks the start of a drag (record undo once), false = live update */
  onMovePart: (id: string, at: Pt, begin: boolean) => void;
}

export function Schematic(p: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [wireStart, setWireStart] = useState<Pt | null>(null);
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);

  const toSvg = (e: React.PointerEvent | React.MouseEvent): Pt => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const r = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: r.x, y: r.y };
  };

  const isConnectionPoint = (q: Pt) =>
    p.doc.parts.some((part) => pinPositions(part).some((pp) => samePt(pp, q)))
    || p.doc.wires.some((w) => samePt(w.a, q) || samePt(w.b, q) || onSegmentInterior(q, w.a, w.b));

  const onCanvasDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const at = snapPt(toSvg(e));
    if (p.tool.mode === "place") { p.onPlace(p.tool.kind, at); return; }
    if (p.tool.mode === "wire") {
      if (!wireStart) { setWireStart(at); return; }
      const segs = lRoute(wireStart, at);
      if (segs.length) p.onAddWires(segs);
      // stop at a pin / existing wire end, otherwise keep drawing from here
      setWireStart(isConnectionPoint(at) && !samePt(at, wireStart) ? null : at);
      return;
    }
    p.onSelect(null);
  };

  const onPartDown = (e: React.PointerEvent, part: Part) => {
    if (p.tool.mode !== "select") return; // let the canvas handle wire/place clicks
    e.stopPropagation();
    p.onSelect({ type: "part", id: part.id });
    const at = toSvg(e);
    drag.current = { id: part.id, dx: part.x - at.x, dy: part.y - at.y, moved: false };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    const at = toSvg(e);
    setCursor(snapPt(at));
    const d = drag.current;
    if (!d) return;
    const target = snapPt({ x: at.x + d.dx, y: at.y + d.dy });
    const part = p.doc.parts.find((x) => x.id === d.id);
    if (part && (part.x !== target.x || part.y !== target.y)) {
      p.onMovePart(d.id, target, !d.moved);
      d.moved = true;
    }
  };

  const onUp = () => { drag.current = null; };

  const cancelWire = () => setWireStart(null);

  const hiPts = p.highlightNet ? p.conn.netPoints.get(p.highlightNet) ?? [] : [];
  const hiWire = (a: Pt, b: Pt) => hiPts.some((q) => samePt(q, a) || samePt(q, b));
  const errPts = new Set([...p.errorNets].flatMap((n) => (p.conn.netPoints.get(n) ?? []).map((q) => `${q.x},${q.y}`)));
  const errWire = (a: Pt, b: Pt) => errPts.has(`${a.x},${a.y}`) || errPts.has(`${b.x},${b.y}`);

  return (
    <svg
      ref={svgRef}
      className={`canvas tool-${p.tool.mode}`}
      width={W} height={H} viewBox={`0 0 ${W} ${H}`}
      onPointerDown={onCanvasDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerLeave={() => setCursor(null)}
      onDoubleClick={cancelWire}
      onContextMenu={(e) => { e.preventDefault(); cancelWire(); }}
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === "Escape") cancelWire(); }}
    >
      <defs>
        <pattern id="grid" width={GRID} height={GRID} patternUnits="userSpaceOnUse">
          <circle cx={0} cy={0} r={1} className="grid-dot" />
        </pattern>
      </defs>
      <rect width={W} height={H} fill="url(#grid)" className="grid-bg" />

      {p.doc.wires.map((w) => {
        const sel = p.selection?.type === "wire" && p.selection.id === w.id;
        return (
          <g key={w.id}
             onPointerDown={(e) => { if (p.tool.mode !== "select") return; e.stopPropagation(); p.onSelect({ type: "wire", id: w.id }); }}>
            <line x1={w.a.x} y1={w.a.y} x2={w.b.x} y2={w.b.y} className="wire-hit" />
            <line x1={w.a.x} y1={w.a.y} x2={w.b.x} y2={w.b.y}
                  className={`wire${sel ? " selected" : ""}${hiWire(w.a, w.b) ? " net-hi" : ""}${errWire(w.a, w.b) ? " erc-error" : ""}`} />
          </g>
        );
      })}

      {p.doc.parts.map((part) => (
        <PartView key={part.id} part={part}
                  selected={p.selection?.type === "part" && p.selection.id === part.id}
                  error={p.errorParts.has(part.id.toLowerCase())}
                  showPins={p.tool.mode === "wire"}
                  onPointerDown={(e) => onPartDown(e, part)} />
      ))}

      {p.conn.junctions.map((j) => <circle key={`${j.x},${j.y}`} cx={j.x} cy={j.y} r={4} className="junction" />)}

      {p.tool.mode === "wire" && wireStart && cursor &&
        lRoute(wireStart, cursor).map(([a, b], i) => (
          <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="wire preview" />
        ))}
      {p.tool.mode !== "select" && cursor && <circle cx={cursor.x} cy={cursor.y} r={3} className="cursor" />}
    </svg>
  );
}

function PartView({ part, selected, error, showPins, onPointerDown }: {
  part: Part; selected: boolean; error: boolean; showPins: boolean; onPointerDown: (e: React.PointerEvent) => void;
}) {
  const geom = symbolGeom(part.kind);
  const text = partText(part);
  const b = geom.box;
  // label placement: core two-terminal parts keep their classic spots; others go above/below the rotated body
  const core = part.kind === "resistor" || part.kind === "capacitor" || part.kind === "inductor"
    || part.kind === "vsource" || part.kind === "isource";
  const vertical = (part.kind === "vsource" || part.kind === "isource") !== (part.rot === 90 || part.rot === 270);
  const corners = [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y + b.h }].map((q) => rotate(q, part.rot));
  const wx0 = Math.min(...corners.map((q) => q.x)), wx1 = Math.max(...corners.map((q) => q.x));
  const wy0 = Math.min(...corners.map((q) => q.y)), wy1 = Math.max(...corners.map((q) => q.y));
  const idPos = core ? { x: part.x + (vertical ? 26 : 0), y: part.y + (vertical ? -4 : -18) }
    : { x: part.x + (wx0 + wx1) / 2, y: part.y + wy0 - 6 };
  const valPos = core ? { x: part.x + (vertical ? 26 : 0), y: part.y + (vertical ? 12 : 30) }
    : { x: part.x + (wx0 + wx1) / 2, y: part.y + wy1 + 14 };
  const anchor = core && vertical ? "start" : "middle";
  return (
    <g className={`part${selected ? " selected" : ""}${error ? " erc-error" : ""}`} onPointerDown={onPointerDown}>
      <g transform={`translate(${part.x} ${part.y}) rotate(${part.rot})`}>
        {/* body only, so clicks on wires right next to the pins still hit the wire */}
        <rect className="part-hit" x={b.x} y={b.y} width={b.w} height={b.h} />
        <Symbol kind={part.kind} params={part.params} />
      </g>
      {part.kind === "label" ? (
        <text x={part.x + 8} y={part.y - 8} className="net-label">{part.name}</text>
      ) : part.kind !== "ground" && (
        <>
          <text x={idPos.x} y={idPos.y} className="part-id" textAnchor={anchor}>{part.id}</text>
          <text x={valPos.x} y={valPos.y} className="part-value" textAnchor={anchor}>{text}</text>
        </>
      )}
      {showPins && pinPositions(part).map((pp, i) => <circle key={i} cx={pp.x} cy={pp.y} r={4} className="pin" />)}
    </g>
  );
}

export function partText(part: Part): string {
  if (part.kind === "vsource" || part.kind === "isource") {
    const u = part.kind === "vsource" ? "V" : "A";
    if (part.pulse) return `pulse ${formatEng(part.pulse.v1, u)}→${formatEng(part.pulse.v2, u)}`;
    return formatEng(part.dc ?? 0, u);
  }
  if (UNIT[part.kind]) return formatEng(part.value, UNIT[part.kind] ?? "");
  if (!CATALOG[part.kind]) return "";
  return paramText(part.kind, part.params, (v, u) => formatEng(v, u));
}

const LED_HEX: Record<string, string> = { red: "#ef4444", green: "#22c55e", yellow: "#eab308", blue: "#3b82f6", white: "#e5e7eb" };
const arrowOut = (x: number, y: number) => `M${x} ${y}l8 -9 M${x + 8} ${y - 9}l-4 0 M${x + 8} ${y - 9}l0 4`;
const arrowIn = (x: number, y: number) => `M${x + 8} ${y - 9}l-8 9 M${x} ${y}l4 0 M${x} ${y}l0 -4`;

export function Symbol({ kind, params }: { kind: Kind; params?: Part["params"] }) {
  switch (kind) {
    case "resistor":
      return <g className="sym">
        <path d="M-40 0H-20 L-16 -8 L-8 8 L0 -8 L8 8 L16 -8 L20 0 H40" />
      </g>;
    case "capacitor":
      return <g className="sym">
        <path d="M-40 0H-5 M5 0H40" />
        <path d="M-5 -14V14 M5 -14V14" className="thick" />
      </g>;
    case "inductor":
      return <g className="sym">
        <path d="M-40 0H-24 a6 6 0 0 1 12 0 a6 6 0 0 1 12 0 a6 6 0 0 1 12 0 a6 6 0 0 1 12 0 H40" />
      </g>;
    case "vsource":
      return <g className="sym">
        <path d="M0 -40V-18 M0 18V40" />
        <circle r={18} />
        <path d="M-5 -8H5 M0 -13V-3 M-5 9H5" />
      </g>;
    case "isource":
      return <g className="sym">
        <path d="M0 -40V-18 M0 18V40" />
        <circle r={18} />
        <path d="M0 11V-9 M-5 -3L0 -10L5 -3" />
      </g>;
    case "ground":
      return <g className="sym">
        <path d="M0 0V10 M-12 10H12 M-8 15H8 M-4 20H4" />
      </g>;
    case "label":
      return <g className="sym"><circle r={3} className="filled" /></g>;
  }
  const spec = CATALOG[kind];
  if (!spec) return <g className="sym"><rect x={-20} y={-12} width={40} height={24} /><text className="pin-name" y={4} textAnchor="middle">?</text></g>;
  const zig = "M-40 0H-20 L-16 -8 L-8 8 L0 -8 L8 8 L16 -8 L20 0 H40";
  const diode = (bar: string, extra?: React.ReactNode, fill?: string) => <g className="sym">
    <path d="M-40 0H-12 M12 0H40" />
    <path d="M-12 -12V12L12 0Z" className={fill ? "" : "filled-light"} style={fill ? { fill } : undefined} />
    <path d={bar} className="thick" />
    {extra}
  </g>;
  switch (spec.symbol) {
    case "cap_elec":
      return <g className="sym">
        <path d="M-40 0H-5 M9 0H40" />
        <path d="M-5 -14V14" className="thick" />
        <path d="M10 -14Q3 0 10 14" className="thick" />
        <path d="M-17 -12H-11 M-14 -15V-9" />
      </g>;
    case "pot":
      return <g className="sym"><path d={zig} /><path d="M0 -40V-11 M-5 -17L0 -10L5 -17" /></g>;
    case "ldr":
      return <g className="sym"><path d={zig} /><path d={`${arrowIn(-18, -14)} ${arrowIn(-6, -14)}`} transform="translate(0 -4)" /></g>;
    case "thermistor":
      return <g className="sym"><path d={zig} /><path d="M-18 14L16 -14H24" /><text className="pin-name" x={8} y={20}>−t°</text></g>;
    case "crystal":
      return <g className="sym">
        <path d="M-40 0H-13 M13 0H40 M-13 -13V13 M13 -13V13" />
        <rect x={-7} y={-15} width={14} height={30} />
      </g>;
    case "fuse":
      return <g className="sym"><path d="M-40 0H40" /><rect x={-18} y={-7} width={36} height={14} /></g>;
    case "battery":
      return <g className="sym">
        <path d="M0 -40V-10 M0 10V40" />
        <path d="M-15 -10H15 M-15 4H15" />
        <path d="M-8 -4H8 M-8 10H8" className="thick" />
        <path d="M10 -22H16 M13 -25V-19" />
      </g>;
    case "pushbutton":
      return <g className="sym">
        <path d="M-40 0H-18 M18 0H40 M-24 -9H24 M0 -9V-20 M-9 -20H9" />
        <circle cx={-16} cy={0} r={2.5} /><circle cx={16} cy={0} r={2.5} />
      </g>;
    case "spdt":
      return <g className="sym">
        <path d="M-40 0H-12 M-10 -1L16 -17 M18 -20H40 M18 20H40" />
        <circle cx={-12} cy={0} r={2.5} /><circle cx={16} cy={-20} r={2.5} /><circle cx={16} cy={20} r={2.5} />
      </g>;
    case "led": {
      const c = LED_HEX[String(params?.color ?? spec.params.color?.default)] ?? "#ef4444";
      return diode("M12 -12V12", <path d={`${arrowOut(2, -14)} ${arrowOut(12, -14)}`} />, c);
    }
    case "diode": return diode("M12 -12V12");
    case "zener": return diode("M8 -15L12 -12V12L16 15");
    case "schottky": return diode("M16 -8V-12H12V12H8V8");
    case "led_rgb":
      return <g className="sym">
        {[["R", -20, "#ef4444"], ["G", 0, "#22c55e"], ["B", 20, "#3b82f6"]].map(([n, y, c]) => (
          <g key={n as string}>
            <path d={`M-40 ${y}H-22 M-10 ${y}H20`} />
            <path d={`M-22 ${(y as number) - 7}V${(y as number) + 7}L-10 ${y}Z`} style={{ fill: c as string }} />
            <path d={`M-10 ${(y as number) - 7}V${(y as number) + 7}`} className="thick" />
          </g>
        ))}
        <path d="M20 -20V20 M20 0H40" />
        <path d={arrowOut(-12, -28)} />
      </g>;
    case "buzzer":
      return <g className="sym">
        <path d="M-40 0H-14 M14 0H40" />
        <path d="M-16 6H16 A16 16 0 0 0 -16 6Z" />
        <path d="M-28 -12H-22 M-25 -15V-9" />
      </g>;
    case "speaker":
      return <g className="sym">
        <path d="M-40 0H-12 M40 0H30V22H-6V8" />
        <rect x={-12} y={-8} width={12} height={16} />
        <path d="M0 -8L14 -20V20L0 8" />
      </g>;
    case "motor":
      return <g className="sym">
        <path d="M-40 0H-16 M16 0H40" />
        <circle r={16} />
        <text className="sym-text" y={5} textAnchor="middle">M</text>
      </g>;
    case "lamp":
      return <g className="sym">
        <path d="M-40 0H-14 M14 0H40 M-10 -10L10 10 M-10 10L10 -10" />
        <circle r={14} />
      </g>;
    case "npn": case "pnp":
      return <g className="sym">
        <circle cx={6} r={24} />
        <path d="M-40 0H-6 M-6 -6L20 -22V-40 M-6 6L20 22V40" />
        <path d="M-6 -14V14" className="thick" />
        {spec.symbol === "npn"
          ? <path d="M20 22L10 21L15 13Z" className="filled" />
          : <path d="M-6 6L5 8L1 15Z" className="filled" />}
      </g>;
    case "nmos":
      return <g className="sym">
        <circle cx={6} r={24} />
        <path d="M-40 0H-12 M-12 -14V14 M-6 -12H20V-40 M-6 12H20V40 M-6 0H20V12" />
        <path d="M-6 -16V-8 M-6 -4V4 M-6 8V16" className="thick" />
        <path d="M-5 0L3 -4V4Z" className="filled" />
      </g>;
    case "box": {
      const g = symbolGeom(kind);
      const L = g.layout!;
      return <g className="sym">
        <rect x={-L.hw} y={L.y0} width={2 * L.hw} height={L.y1 - L.y0} className="ic" />
        {L.pins.map(({ pin, side, at }) => {
          const name = spec.pins[pin];
          const stub = side === "left" ? `M${at.x} ${at.y}H${-L.hw}` : side === "right" ? `M${at.x} ${at.y}H${L.hw}`
            : side === "top" ? `M${at.x} ${at.y}V${L.y0}` : `M${at.x} ${at.y}V${L.y1}`;
          const t = side === "left" ? { x: -L.hw + 4, y: at.y + 3.5, a: "start" } : side === "right" ? { x: L.hw - 4, y: at.y + 3.5, a: "end" }
            : side === "top" ? { x: at.x, y: L.y0 + 11, a: "middle" } : { x: at.x, y: L.y1 - 4, a: "middle" };
          return <g key={pin}>
            <path d={stub} />
            <text className="pin-name" x={t.x} y={t.y} textAnchor={t.a as "start" | "end" | "middle"}>{name}</text>
          </g>;
        })}
      </g>;
    }
  }
  return <g className="sym"><path d="M-40 0H40" /></g>;
}
