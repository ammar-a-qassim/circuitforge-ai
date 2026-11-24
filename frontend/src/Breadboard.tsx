import type * as React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BOARDS, BbResult, BreadboardDoc, Hole, ROWS, SchPart, WireColor, boardHoles, connectivity, holesOnNode, railsMayBeSplit,
} from "./breadboard";
import { Part, UNIT, formatEng } from "./model";

export type BbTool = { mode: "select" } | { mode: "wire" } | { mode: "place"; id: string };
export type BbSelection = { type: "part" | "wire"; id: string } | null;

const P = 16;                 // px per 0.1" hole pitch
const OX = 2 * P, OY = 1.2 * P;
const px = (x: number) => OX + x * P;
const py = (y: number) => OY + y * P;

export const WIRE_HEX: Record<WireColor, string> = {
  red: "#dc2626", black: "#1f2937", blue: "#2563eb", yellow: "#eab308", green: "#16a34a", orange: "#ea580c", white: "#e5e7eb",
};
const BODY: Record<string, string> = {
  resistor: "#d6b98c", capacitor: "#60a5fa", inductor: "#65a30d", vsource: "#ef4444", isource: "#f97316",
};

interface Props {
  bb: BreadboardDoc;
  /** schematic parts (for labels, values and net names) */
  parts: Part[];
  sch: SchPart[];
  result: BbResult;
  tool: BbTool;
  color: WireColor;
  selection: BbSelection;
  highlightHoles: Set<string>;
  onSelect: (s: BbSelection) => void;
  onPlace: (id: string, holes: [string, string]) => void;
  onAddWire: (a: string, b: string) => void;
  /** replace the holes of a part or wire (drag) */
  onMove: (sel: NonNullable<BbSelection>, holes: [string, string]) => void;
  onNotice: (msg: string) => void;
}

type Drag = { sel: NonNullable<BbSelection>; grip: 0 | 1 | "body"; from: string };

export function Breadboard(p: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => setPending(null), [p.tool]);

  const spec = BOARDS[p.bb.board];
  const split = p.bb.rails !== "continuous"; // "unknown": show the conservative (split) model while hovering
  const holes = boardHoles(p.bb.board, split);
  const conn = useMemo(() => connectivity(p.bb, split), [p.bb, split]);
  const byPos = useMemo(() => {
    const m = new Map<string, Hole>();
    for (const h of holes.values()) m.set(`${h.x}|${h.y}`, h);
    return m;
  }, [holes]);
  const hasRails = spec.rails.length > 0;
  const W = px(spec.columns + 1.5), H = py(hasRails ? 17 : 15);

  const occupied = useMemo(() => {
    const m = new Map<string, string>();
    for (const x of p.bb.parts) x.holes.forEach((h) => m.set(h, `part:${x.id}`));
    for (const w of p.bb.wires) { m.set(w.a, `wire:${w.id}`); m.set(w.b, `wire:${w.id}`); }
    return m;
  }, [p.bb]);
  const free = (h: string, self?: NonNullable<BbSelection>) => {
    const o = occupied.get(h);
    return !o || (self && o === `${self.type}:${self.id}`);
  };

  // schematic nets present on each breadboard node (for the hover read-out)
  const netsOnNode = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const sp of p.sch) sp.nets.forEach((net, i) => {
      const hole = p.result.pinHoles[`${sp.id}.${i + 1}`];
      const node = hole ? conn.nodeOf(hole) : undefined;
      if (node) m.set(node, (m.get(node) ?? new Set()).add(net));
    });
    return m;
  }, [p.sch, p.result, conn]);

  const hoverNode = useMemo(() => new Set(hover ? holesOnNode(conn, hover) : []), [conn, hover]);

  const holeAt = (e: React.PointerEvent): string | null => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const r = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    const x = Math.round((r.x - OX) / P);
    const yy = (r.y - OY) / P;
    let best: Hole | null = null, bd = 0.5;
    for (const row of [...ROWS, ...spec.rails]) {
      const h = byPos.get(`${x}|${rowY(row)}`);
      if (h && Math.abs(h.y - yy) < bd) { best = h; bd = Math.abs(h.y - yy); }
    }
    return best && Math.abs(best.x - (r.x - OX) / P) < 0.5 ? best.id : null;
  };
  const rowY = (row: string) => holes.get(`${row}1`)?.y;

  /** Holes of a part/wire after dragging grip from `from` to `to`; null if not possible. */
  const dragged = (d: Drag, to: string): [string, string] | null => {
    const cur = d.sel.type === "part" ? p.bb.parts.find((x) => x.id === d.sel.id)?.holes
      : (() => { const w = p.bb.wires.find((x) => x.id === d.sel.id); return w ? [w.a, w.b] : undefined; })();
    if (!cur) return null;
    let next: [string, string];
    if (d.grip === "body") {
      const a = holes.get(d.from), b = holes.get(to);
      if (!a || !b) return null;
      const shift = (h: string) => { const o = holes.get(h); return o ? byPos.get(`${o.x + b.x - a.x}|${o.y + b.y - a.y}`)?.id : undefined; };
      const s0 = shift(cur[0]), s1 = shift(cur[1]);
      if (!s0 || !s1) return null;
      next = [s0, s1];
    } else {
      next = [cur[0], cur[1]];
      next[d.grip] = to;
    }
    if (next[0] === next[1] || !next.every((h) => holes.has(h) && free(h, d.sel))) return null;
    return next;
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const h = holeAt(e);
    if (p.tool.mode === "select") { p.onSelect(null); return; }
    if (!h) return;
    if (!free(h)) { p.onNotice(`hole ${h} is already in use; one lead per hole`); return; }
    if (!pending) { setPending(h); return; }
    if (h === pending) return;
    if (p.tool.mode === "place") p.onPlace(p.tool.id, [pending, h]);
    else p.onAddWire(pending, h);
    setPending(null);
  };

  const grab = (e: React.PointerEvent, sel: NonNullable<BbSelection>, grip: Drag["grip"]) => {
    if (p.tool.mode !== "select" || e.button !== 0) return;
    e.stopPropagation();
    p.onSelect(sel);
    const h = holeAt(e);
    if (h || grip !== "body") setDrag({ sel, grip, from: h ?? "" });
    svgRef.current?.setPointerCapture?.(e.pointerId);
  };

  const onUp = () => {
    if (drag && hover && hover !== drag.from) {
      const next = dragged(drag, hover);
      if (next) p.onMove(drag.sel, next);
      else p.onNotice("can't move there: target holes are taken or off the board");
    }
    setDrag(null);
  };

  const preview = drag && hover && hover !== drag.from ? dragged(drag, hover) : null;
  const pos = (h: string) => { const o = holes.get(h); return o ? { x: px(o.x), y: py(o.y) } : null; };
  const railX = (k: number) => spec.rail_first_column + (k - 1) + Math.floor((k - 1) / spec.rail_group);

  const railStripe = (rail: string, dy: number, cls: string) => {
    const y = py(holes.get(`${rail}1`)!.y + dy);
    const x0 = px(railX(1)) - P / 2, x1 = px(railX(spec.rail_holes)) + P / 2;
    if (p.bb.rails === "split" && railsMayBeSplit(p.bb.board)) {
      const xs = px(railX(spec.split_after!)) + P / 2, xe = px(railX(spec.split_after! + 1)) - P / 2;
      return <g key={rail}><line x1={x0} x2={xs} y1={y} y2={y} className={cls} /><line x1={xe} x2={x1} y1={y} y2={y} className={cls} /></g>;
    }
    return <line key={rail} x1={x0} x2={x1} y1={y} y2={y} className={cls} />;
  };

  const partById = new Map(p.parts.map((x) => [x.id, x]));
  const hoverInfo = (() => {
    if (!hover) return null;
    const node = conn.nodeOf(hover)!;
    const nets = [...(netsOnNode.get(node) ?? [])];
    return `${hover} · ${hoverNode.size} connected holes${nets.length ? ` · net ${nets.map((n) => (n === "0" ? "0 (ground)" : n)).join(" + ")}` : ""}`
      + (p.bb.rails === "unknown" && holes.get(hover)?.rail ? " · assuming split rails (rail mode unknown)" : "");
  })();

  return (
    <div className="bb-wrap">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W * 1.3 }} className={`bb tool-${p.tool.mode}`}
           onPointerDown={onDown} onPointerUp={onUp}
           onPointerMove={(e) => setHover(holeAt(e))} onPointerLeave={() => setHover(null)}>
        <rect x={4} y={4} width={W - 8} height={H - 8} rx={8} className="bb-board" />
        <rect x={px(0.5)} y={py(7.2)} width={px(spec.columns + 0.5) - px(0.5)} height={py(8.8) - py(7.2)} className="bb-channel" />
        {hasRails && <>
          {railStripe("T+", -0.55, "rail-plus")}{railStripe("T-", 0.55, "rail-minus")}
          {railStripe("B+", -0.55, "rail-plus")}{railStripe("B-", 0.55, "rail-minus")}
          {["T+", "T-", "B+", "B-"].map((r) => (
            <text key={r} x={px(0.6)} y={py(holes.get(`${r}1`)!.y) + 4} className="bb-label">{r.slice(1) === "+" ? "+" : "−"}</text>
          ))}
          {p.bb.rails === "unknown" && railsMayBeSplit(p.bb.board) && [0.5, 15.5].map((y) => (
            <g key={y} className="rail-unknown">
              <title>rail mode unknown: this board may be split here</title>
              <circle cx={px(railX(spec.split_after!) + 1)} cy={py(y)} r={7} />
              <text x={px(railX(spec.split_after!) + 1)} y={py(y) + 4}>?</text>
            </g>
          ))}
        </>}
        {ROWS.map((r) => <text key={r} x={px(0)} y={py(holes.get(`${r}1`)!.y) + 4} className="bb-label">{r}</text>)}
        {Array.from({ length: spec.columns }, (_, i) => i + 1).filter((c) => c === 1 || c % 5 === 0).map((c) => (
          <g key={c}>
            <text x={px(c)} y={py(1.85)} className="bb-label col">{c}</text>
            <text x={px(c)} y={py(14.5)} className="bb-label col">{c}</text>
          </g>
        ))}

        {[...holes.values()].map((h) => (
          <rect key={h.id} x={px(h.x) - 3.5} y={py(h.y) - 3.5} width={7} height={7} rx={1}
                className={`hole${hoverNode.has(h.id) ? " node-hi" : ""}${p.highlightHoles.has(h.id) ? " issue-hi" : ""}${h.id === pending ? " pending" : ""}`} />
        ))}

        {p.bb.wires.map((w) => {
          const a = pos(w.a), b = pos(w.b);
          if (!a || !b) return null;
          const sel = p.selection?.type === "wire" && p.selection.id === w.id;
          const d = `M${a.x} ${a.y} Q${(a.x + b.x) / 2} ${Math.min(a.y, b.y) - 14} ${b.x} ${b.y}`;
          return (
            <g key={w.id} className={`bb-wire${sel ? " selected" : ""}`}>
              <path d={d} className="wire-hit" onPointerDown={(e) => grab(e, { type: "wire", id: w.id }, "body")} />
              <path d={d} stroke={WIRE_HEX[w.color]} className="wire-body" />
              {sel && [w.a, w.b].map((h, i) => (
                <circle key={h} cx={pos(h)!.x} cy={pos(h)!.y} r={6} className="grip"
                        onPointerDown={(e) => grab(e, { type: "wire", id: w.id }, i as 0 | 1)} />
              ))}
            </g>
          );
        })}

        {p.bb.parts.map((bp) => {
          const a = pos(bp.holes[0]), b = pos(bp.holes[1]);
          const part = partById.get(bp.id);
          if (!a || !b) return null;
          const sel = p.selection?.type === "part" && p.selection.id === bp.id;
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          const len = Math.hypot(b.x - a.x, b.y - a.y);
          const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
          const bodyLen = Math.max(10, Math.min(len - 10, 44));
          const kind = part?.kind ?? "unknown";
          const val = part ? (kind === "vsource" || kind === "isource" ? formatEng(part.pulse ? part.pulse.v2 : part.dc, kind === "vsource" ? "V" : "A")
            : formatEng(part.value, UNIT[part.kind] ?? "")) : "not in schematic";
          return (
            <g key={bp.id} className={`bb-part${sel ? " selected" : ""}`} onPointerDown={(e) => grab(e, { type: "part", id: bp.id }, "body")}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="lead" />
              <g transform={`translate(${mx} ${my}) rotate(${ang})`}>
                <rect x={-bodyLen / 2} y={-6} width={bodyLen} height={12} rx={kind === "capacitor" ? 6 : 3}
                      fill={BODY[kind] ?? "#9ca3af"} className="body" />
              </g>
              {(kind === "vsource" || kind === "isource") && <text x={a.x + 5} y={a.y - 5} className="bb-polarity">+</text>}
              <text x={mx} y={my - 10} className="bb-part-id">{bp.id}<tspan className="bb-part-val"> {val}</tspan></text>
              {sel && bp.holes.map((h, i) => (
                <circle key={h} cx={pos(h)!.x} cy={pos(h)!.y} r={6} className="grip"
                        onPointerDown={(e) => grab(e, { type: "part", id: bp.id }, i as 0 | 1)} />
              ))}
            </g>
          );
        })}

        {preview && <line x1={pos(preview[0])!.x} y1={pos(preview[0])!.y} x2={pos(preview[1])!.x} y2={pos(preview[1])!.y} className="ghost" />}
        {pending && hover && hover !== pending && (
          <line x1={pos(pending)!.x} y1={pos(pending)!.y} x2={pos(hover)!.x} y2={pos(hover)!.y}
                className="ghost" stroke={p.tool.mode === "wire" ? WIRE_HEX[p.color] : undefined} />
        )}
      </svg>
      <div className="bb-status mono">
        {hoverInfo ?? (p.tool.mode === "place" ? `placing ${p.tool.id}: click the hole for lead 1${pending ? ` (${pending} chosen), then lead 2` : ", then lead 2"}`
          : p.tool.mode === "wire" ? `jumper: click two holes${pending ? ` (from ${pending})` : ""} · Esc to stop`
          : "hover a hole to see what it connects to · drag parts/wires · Del removes the selection")}
      </div>
    </div>
  );
}
