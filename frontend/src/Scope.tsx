import { useEffect, useMemo, useRef, useState } from "react";
import { EngInput } from "./Inspector";
import { Stats, ceil125, measure, step125, valueAt } from "./measure";
import { ScopeChannel, ScopeSettings, formatEng } from "./model";

export const CH_COLORS = ["#ca8a04", "#0891b2", "#c026d3", "#16a34a"]; // classic CH1..CH4
const NCH = 4, HDIV = 10, VDIV = 8, DIV = 50;
const SW = HDIV * DIV, SH = VDIV * DIV;

const unitOf = (trace: string | null) => (trace?.startsWith("i(") ? "A" : "V");

/** Pick channels (named nets first) and 1-2-5 scales so each trace fills ~6 divisions. */
export function autoSetup(traces: Record<string, number[]>, prev?: ScopeSettings): ScopeSettings {
  const names = Object.keys(traces).filter((k) => k !== "time");
  const kept = (prev?.channels ?? []).map((c) => c.trace).filter((n): n is string => !!n && names.includes(n));
  const volts = names.filter((n) => n.startsWith("v("));
  const named = volts.filter((n) => !/^v\(n\d+\)$/.test(n));
  const pick = [...new Set([...kept, ...named, ...volts])].slice(0, NCH);
  const t = traces.time;
  const span = (t[t.length - 1] ?? 1) - (t[0] ?? 0);
  const channels: ScopeChannel[] = Array.from({ length: NCH }, (_, i) => {
    const trace = pick[i] ?? null;
    if (!trace) return { trace: null, scale: 1, offset: 0 };
    let lo = Infinity, hi = -Infinity;
    for (const v of traces[trace]) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pp = hi - lo;
    return { trace, scale: ceil125(Math.max(pp, Math.abs(hi) * 1e-3, 1e-12) / 6), offset: Number(((lo + hi) / 2).toPrecision(4)) };
  });
  return { channels, tdiv: ceil125(span / HDIV), tpos: t[0] ?? 0 };
}

/** Is a saved setup still usable for these traces? */
export function setupFits(s: ScopeSettings | undefined, traces: Record<string, number[]>): s is ScopeSettings {
  return !!s && s.channels.length === NCH && s.channels.some((c) => c.trace && c.trace in traces)
    && s.channels.every((c) => !c.trace || c.trace in traces);
}

export function Scope({ traces, settings, onSettings }: {
  traces: Record<string, number[]>; settings: ScopeSettings | undefined; onSettings: (s: ScopeSettings) => void;
}) {
  const names = Object.keys(traces).filter((k) => k !== "time");
  const t = traces.time;
  const s = useMemo(() => (setupFits(settings, traces) ? settings : autoSetup(traces, settings)), [settings, traces]);
  // persist the auto setup once so it is saved with the schematic
  useEffect(() => { if (s !== settings) onSettings(s); }, [s]);

  const [cursors, setCursors] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });
  const svgRef = useRef<SVGSVGElement>(null);
  const t0 = s.tpos, t1 = s.tpos + s.tdiv * HDIV;

  const setCh = (i: number, patch: Partial<ScopeChannel>) =>
    onSettings({ ...s, channels: s.channels.map((c, k) => (k === i ? { ...c, ...patch } : c)) });

  const px = (time: number) => ((time - t0) / s.tdiv) * DIV;
  const py = (v: number, c: ScopeChannel) => SH / 2 - ((v - c.offset) / c.scale) * DIV;

  const paths = s.channels.map((c) => {
    if (!c.trace || !traces[c.trace]) return "";
    const y = traces[c.trace];
    const idx: number[] = [];
    for (let i = 0; i < t.length; i++) {
      if (t[i] >= t0 && t[i] <= t1) idx.push(i);
      else if ((i + 1 < t.length && t[i + 1] >= t0 && t[i] < t0) || (i > 0 && t[i - 1] <= t1 && t[i] > t1)) idx.push(i);
    }
    const stride = Math.max(1, Math.floor(idx.length / 3000));
    let d = "";
    for (let k = 0; k < idx.length; k += stride) {
      const i = idx[k];
      const yy = Math.max(-SH, Math.min(2 * SH, py(y[i], c))); // keep far off-screen points finite
      d += `${k ? "L" : "M"}${px(t[i]).toFixed(1)} ${yy.toFixed(1)}`;
    }
    return d;
  });

  const stats: (Stats | null)[] = useMemo(
    () => s.channels.map((c) => (c.trace && traces[c.trace] ? measure(t, traces[c.trace], t0, t1) : null)),
    [s, traces, t, t0, t1],
  );

  const placeCursor = (clientX: number, which: "a" | "b") => {
    const r = svgRef.current!.getBoundingClientRect();
    const time = t0 + ((clientX - r.left) / DIV) * s.tdiv;
    setCursors((c) => ({ ...c, [which]: time }));
  };

  const recordEnd = t[t.length - 1] ?? 0;
  const shiftTime = (divs: number) => {
    const span = s.tdiv * HDIV;
    onSettings({ ...s, tpos: Math.min(Math.max(t[0] ?? 0, s.tpos + divs * s.tdiv), Math.max(t[0] ?? 0, recordEnd - span * 0.1)) });
  };

  return (
    <div className="scope">
      <div className="scope-top">
        <svg ref={svgRef} width={SW} height={SH} className="scope-screen" onClick={(e) => placeCursor(e.clientX, e.shiftKey ? "b" : "a")}
             onContextMenu={(e) => { e.preventDefault(); placeCursor(e.clientX, "b"); }}>
          <defs><clipPath id="screen"><rect width={SW} height={SH} /></clipPath></defs>
          {Array.from({ length: HDIV + 1 }, (_, i) => <line key={`v${i}`} x1={i * DIV} x2={i * DIV} y1={0} y2={SH}
                                                           className={i === HDIV / 2 ? "axis" : "grat"} />)}
          {Array.from({ length: VDIV + 1 }, (_, i) => <line key={`h${i}`} y1={i * DIV} y2={i * DIV} x1={0} x2={SW}
                                                           className={i === VDIV / 2 ? "axis" : "grat"} />)}
          <g clipPath="url(#screen)">
            {s.channels.map((c, i) => c.trace && (
              <g key={i}>
                <path d={paths[i]} stroke={CH_COLORS[i]} fill="none" strokeWidth={1.6} />
                {/* channel ground/offset marker */}
                <path d={`M0 ${py(0, c)} l8 -5 v10 z`} fill={CH_COLORS[i]} />
              </g>
            ))}
            {(["a", "b"] as const).map((k) => cursors[k] !== null && (
              <g key={k}>
                <line x1={px(cursors[k]!)} x2={px(cursors[k]!)} y1={0} y2={SH} className={`cursor-line ${k}`} />
                <text x={px(cursors[k]!) + 3} y={12} className="cursor-label">{k.toUpperCase()}</text>
              </g>
            ))}
          </g>
        </svg>

        <div className="scope-controls">
          {s.channels.map((c, i) => (
            <div key={i} className="ch-row" style={{ borderLeftColor: CH_COLORS[i] }}>
              <b style={{ color: CH_COLORS[i] }}>CH{i + 1}</b>
              <select value={c.trace ?? ""} onChange={(e) => setCh(i, { trace: e.target.value || null })}>
                <option value="">off</option>
                {names.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              {c.trace && <>
                <span className="knob">
                  <button onClick={() => setCh(i, { scale: step125(c.scale, -1) })}>−</button>
                  <span className="mono">{formatEng(c.scale, unitOf(c.trace))}/div</span>
                  <button onClick={() => setCh(i, { scale: step125(c.scale, 1) })}>+</button>
                </span>
                <span className="offset">offset <EngInput value={c.offset} unit={unitOf(c.trace)}
                                                       onCommit={(offset) => setCh(i, { offset })} /></span>
              </>}
            </div>
          ))}
          <div className="ch-row time-row">
            <b>TIME</b>
            <span className="knob">
              <button onClick={() => onSettings({ ...s, tdiv: step125(s.tdiv, -1) })}>−</button>
              <span className="mono">{formatEng(s.tdiv, "s")}/div</span>
              <button onClick={() => onSettings({ ...s, tdiv: step125(s.tdiv, 1) })}>+</button>
            </span>
            <span className="knob">
              <button onClick={() => shiftTime(-1)} title="1 division left">◀</button>
              <span className="mono">start {formatEng(s.tpos, "s")}</span>
              <button onClick={() => shiftTime(1)} title="1 division right">▶</button>
            </span>
            <button onClick={() => onSettings(autoSetup(traces))}>Auto</button>
          </div>
        </div>
      </div>

      <table className="meas">
        <thead><tr><th /><th>min</th><th>max</th><th>p-p</th><th>mean</th><th>RMS</th><th>freq</th><th>rise 10–90</th><th>overshoot</th>
          {cursors.a !== null && <th>@A</th>}{cursors.b !== null && <th>@B</th>}{cursors.a !== null && cursors.b !== null && <th>Δ(B−A)</th>}</tr></thead>
        <tbody>
          {s.channels.map((c, i) => {
            const st = stats[i];
            if (!c.trace || !st) return null;
            const u = unitOf(c.trace), y = traces[c.trace];
            const at = (x: number | null) => (x === null ? null : valueAt(t, y, x));
            return (
              <tr key={i}>
                <td style={{ color: CH_COLORS[i] }}><b>CH{i + 1}</b> {c.trace}</td>
                <td>{formatEng(st.min, u)}</td><td>{formatEng(st.max, u)}</td><td>{formatEng(st.pp, u)}</td>
                <td>{formatEng(st.mean, u)}</td><td>{formatEng(st.rms, u)}</td>
                <td>{st.freq === null ? "—" : formatEng(st.freq, "Hz")}</td>
                <td>{st.rise === null ? "—" : formatEng(st.rise, "s")}</td>
                <td>{st.overshoot === null ? "—" : `${st.overshoot.toFixed(1)} %`}</td>
                {cursors.a !== null && <td>{formatEng(at(cursors.a)!, u)}</td>}
                {cursors.b !== null && <td>{formatEng(at(cursors.b)!, u)}</td>}
                {cursors.a !== null && cursors.b !== null && <td>{formatEng(at(cursors.b)! - at(cursors.a)!, u)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="muted small">
        Measurements cover the visible window ({formatEng(t0, "s")} … {formatEng(Math.min(t1, recordEnd), "s")}).
        Click = cursor A, Shift+click / right-click = cursor B
        {cursors.a !== null && cursors.b !== null && <> · Δt = {formatEng(cursors.b - cursors.a, "s")}
          {cursors.b !== cursors.a && <> · 1/Δt = {formatEng(1 / Math.abs(cursors.b - cursors.a), "Hz")}</>}</>}
        {(cursors.a !== null || cursors.b !== null) &&
          <> · <a href="#" onClick={(e) => { e.preventDefault(); setCursors({ a: null, b: null }); }}>clear cursors</a></>}
      </div>
    </div>
  );
}
