import type * as React from "react";
import { useEffect, useState } from "react";
import { Analysis, ID_RE, NODE_RE, Part, Pulse, SchematicDoc, UNIT, formatEng, parseEng } from "./model";

/** Text field accepting engineering notation; commits on blur / Enter. */
export function EngInput({ value, unit = "", min, onCommit }: {
  value: number | undefined; unit?: string; min?: "positive" | "nonneg"; onCommit: (v: number) => void;
}) {
  const [text, setText] = useState(formatEng(value));
  const [err, setErr] = useState(false);
  useEffect(() => { setText(formatEng(value)); setErr(false); }, [value]);
  const commit = () => {
    const v = parseEng(text);
    const ok = v !== null && (min !== "positive" || v > 0) && (min !== "nonneg" || v >= 0);
    setErr(!ok);
    if (ok && v !== value) onCommit(v!);
  };
  return (
    <span className="eng">
      <input className={err ? "bad" : ""} value={text} onChange={(e) => setText(e.target.value)}
             onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      <span className="unit">{unit}</span>
    </span>
  );
}

function TextInput({ value, valid, onCommit }: { value: string; valid: (s: string) => string | null; onCommit: (s: string) => void }) {
  const [text, setText] = useState(value);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setText(value); setErr(null); }, [value]);
  const commit = () => {
    const e = valid(text);
    setErr(e);
    if (!e && text !== value) onCommit(text);
  };
  return (
    <>
      <input className={err ? "bad" : ""} value={text} onChange={(e) => setText(e.target.value)}
             onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      {err && <div className="field-error">{err}</div>}
    </>
  );
}

const DEFAULT_PULSE = (lo: number, hi: number): Pulse =>
  ({ v1: lo, v2: hi, delay: 0, rise: 1e-9, fall: 1e-9, width: 1, period: 2 });

export function PartInspector({ part, doc, onChange, onRename }: {
  part: Part; doc: SchematicDoc; onChange: (patch: Partial<Part>) => void; onRename: (id: string) => void;
}) {
  const row = (label: string, el: React.ReactNode) => <label className="row"><span>{label}</span>{el}</label>;
  const validId = (s: string) => {
    if (!ID_RE.test(s)) return "letters, digits, _ ; must start with a letter";
    if (doc.parts.some((p) => p !== part && p.id.toLowerCase() === s.toLowerCase())) return "id already used";
    return null;
  };
  const src = part.kind === "vsource" || part.kind === "isource";
  const u = part.kind === "vsource" ? "V" : "A";
  return (
    <div className="inspector">
      <h3>{part.kind}</h3>
      {part.kind !== "ground" && part.kind !== "label" && row("id", <TextInput value={part.id} valid={validId} onCommit={onRename} />)}
      {part.kind === "label" && row("net", <TextInput value={part.name ?? ""} onCommit={(name) => onChange({ name })}
        valid={(s) => (NODE_RE.test(s) ? null : "letters, digits, _ (max 32)")} />)}
      {UNIT[part.kind] && row("value", <EngInput value={part.value} unit={UNIT[part.kind]} min="positive"
                                                 onCommit={(value) => onChange({ value })} />)}
      {src && row("waveform",
        <select value={part.pulse ? "pulse" : "dc"}
                onChange={(e) => onChange(e.target.value === "pulse"
                  ? { pulse: DEFAULT_PULSE(0, part.dc || (u === "V" ? 5 : 1e-3)) }
                  : { pulse: null, dc: part.pulse?.v2 ?? part.dc ?? 0 })}>
          <option value="dc">DC</option><option value="pulse">Pulse / step</option>
        </select>)}
      {src && !part.pulse && row("dc", <EngInput value={part.dc} unit={u} onCommit={(dc) => onChange({ dc })} />)}
      {src && part.pulse && (Object.keys(part.pulse) as (keyof Pulse)[]).map((k) =>
        row(k, <EngInput value={part.pulse![k]} unit={k === "v1" || k === "v2" ? u : "s"}
                          min={k === "v1" || k === "v2" ? undefined : k === "delay" ? "nonneg" : "positive"}
                          onCommit={(v) => onChange({ pulse: { ...part.pulse!, [k]: v } })} />))}
      <p className="hint">R rotate · Del delete · drag to move</p>
    </div>
  );
}

export function DocInspector({ doc, onName, onAnalysis }: {
  doc: SchematicDoc; onName: (n: string) => void; onAnalysis: (a: Analysis) => void;
}) {
  const an = doc.analysis;
  return (
    <div className="inspector">
      <h3>circuit</h3>
      <label className="row"><span>name</span>
        <TextInput value={doc.name} onCommit={onName}
                   valid={(s) => (s.length > 100 || /[\r\n]/.test(s) ? "max 100 chars, one line" : null)} />
      </label>
      <label className="row"><span>analysis</span>
        <select value={an.type}
                onChange={(e) => onAnalysis(e.target.value === "op" ? { type: "op" } : { type: "tran", step: 1e-5, stop: 5e-3 })}>
          <option value="op">DC operating point</option>
          <option value="tran">Transient</option>
        </select>
      </label>
      {an.type === "tran" && <>
        <label className="row"><span>step</span>
          <EngInput value={an.step} unit="s" min="positive" onCommit={(step) => onAnalysis({ ...an, step })} /></label>
        <label className="row"><span>stop</span>
          <EngInput value={an.stop} unit="s" min="positive" onCommit={(stop) => onAnalysis({ ...an, stop })} /></label>
      </>}
      <p className="hint">Select a part to edit it. Ground = node 0. Net labels with the same name are connected.</p>
    </div>
  );
}
