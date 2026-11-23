import { useMemo, useState } from "react";
import { formatEng } from "./model";

const COLORS = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#be185d", "#4d7c0f"];
const PW = 560, PH = 260, PAD = { l: 56, r: 12, t: 12, b: 32 };

/** Minimal waveform viewer for transient traces (time + one array per probe). */
export function Plot({ traces }: { traces: Record<string, number[]> }) {
  const names = Object.keys(traces).filter((k) => k !== "time");
  // default: voltages of named (labelled) nets; else the first voltage
  const [shown, setShown] = useState<Set<string>>(() => {
    const v = names.filter((n) => n.startsWith("v("));
    const named = v.filter((n) => !/^v\(n\d+\)$/.test(n));
    return new Set(named.length ? named : v.slice(0, 1));
  });
  const t = traces.time;
  const sel = names.filter((n) => shown.has(n));
  const { y0, y1 } = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    for (const n of sel) for (const v of traces[n]) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    if (hi - lo < 1e-12) { lo -= 1; hi += 1; }
    const m = (hi - lo) * 0.05;
    return { y0: lo - m, y1: hi + m };
  }, [traces, sel.join()]);
  const tEnd = t[t.length - 1] || 1;
  const sx = (x: number) => PAD.l + (x / tEnd) * (PW - PAD.l - PAD.r);
  const sy = (y: number) => PAD.t + (1 - (y - y0) / (y1 - y0)) * (PH - PAD.t - PAD.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const isCurrent = sel.length > 0 && sel.every((n) => n.startsWith("i("));
  const yUnit = isCurrent ? "A" : sel.some((n) => n.startsWith("i(")) ? "" : "V";

  return (
    <div className="plot">
      <svg width={PW} height={PH}>
        {ticks.map((f) => {
          const yv = y0 + f * (y1 - y0), xv = f * tEnd;
          return <g key={f}>
            <line x1={PAD.l} x2={PW - PAD.r} y1={sy(yv)} y2={sy(yv)} className="gridline" />
            <text x={PAD.l - 4} y={sy(yv) + 4} textAnchor="end">{formatEng(yv, yUnit)}</text>
            <line y1={PAD.t} y2={PH - PAD.b} x1={sx(xv)} x2={sx(xv)} className="gridline" />
            <text x={sx(xv)} y={PH - PAD.b + 16} textAnchor="middle">{formatEng(xv, "s")}</text>
          </g>;
        })}
        {sel.map((n) => {
          const color = COLORS[names.indexOf(n) % COLORS.length];
          const step = Math.max(1, Math.floor(t.length / 2000));
          let d = "";
          for (let i = 0; i < t.length; i += step) d += `${i ? "L" : "M"}${sx(t[i]).toFixed(1)} ${sy(traces[n][i]).toFixed(1)}`;
          return <path key={n} d={d} stroke={color} fill="none" strokeWidth={1.6} />;
        })}
      </svg>
      <div className="legend">
        {names.map((n) => (
          <label key={n} style={{ color: COLORS[names.indexOf(n) % COLORS.length] }}>
            <input type="checkbox" checked={shown.has(n)}
                   onChange={() => setShown((s) => { const c = new Set(s); c.has(n) ? c.delete(n) : c.add(n); return c; })} />
            {n}
          </label>
        ))}
      </div>
    </div>
  );
}
