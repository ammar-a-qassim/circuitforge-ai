import type * as React from "react";
import { useRef, useState } from "react";
import {
  Connectivity, GRID, Kind, Part, Pt, SchematicDoc, UNIT, formatEng, lRoute, onSegmentInterior, pinPositions, samePt, snapPt,
} from "./model";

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
      <rect width={W} height={H} fill="url(#grid)" />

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
  const vertical = (part.kind === "vsource" || part.kind === "isource") !== (part.rot === 90 || part.rot === 270);
  const text = partText(part);
  const tx = vertical ? 26 : 0;
  return (
    <g className={`part${selected ? " selected" : ""}${error ? " erc-error" : ""}`} onPointerDown={onPointerDown}>
      <g transform={`translate(${part.x} ${part.y}) rotate(${part.rot})`}>
        {/* body only, so clicks on wires right next to the pins still hit the wire */}
        <rect className="part-hit" x={-30} y={-20} width={60} height={40}
              transform={part.kind === "vsource" || part.kind === "isource" ? "rotate(90)" : undefined} />
        <Symbol kind={part.kind} />
      </g>
      {part.kind === "label" ? (
        <text x={part.x + 8} y={part.y - 8} className="net-label">{part.name}</text>
      ) : part.kind !== "ground" && (
        <>
          <text x={part.x + tx} y={part.y + (vertical ? -4 : -18)} className="part-id"
                textAnchor={vertical ? "start" : "middle"}>{part.id}</text>
          <text x={part.x + tx} y={part.y + (vertical ? 12 : 30)} className="part-value"
                textAnchor={vertical ? "start" : "middle"}>{text}</text>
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
  return formatEng(part.value, UNIT[part.kind] ?? "");
}

export function Symbol({ kind }: { kind: Kind }) {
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
}
