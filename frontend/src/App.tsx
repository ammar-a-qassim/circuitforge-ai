import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import { DocInspector, PartInspector } from "./Inspector";
import {
  Kind, Part, Pt, Rot, SchematicDoc, emptyDoc, exampleDivider, exampleRC, extractConnectivity,
  formatEng, newPart, nextWireId, parseDoc, serializeDoc, toCircuit,
} from "./model";
import { Plot } from "./Plot";
import { Schematic, Selection, Symbol, Tool } from "./Schematic";

const STORAGE_KEY = "circuitforge.schematic.v1";
const HISTORY_LIMIT = 200;

type History = { past: SchematicDoc[]; present: SchematicDoc; future: SchematicDoc[] };

function loadInitial(): SchematicDoc {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return parseDoc(saved);
  } catch { /* corrupt autosave: start fresh */ }
  return exampleRC();
}

const PALETTE: { kind: Kind; label: string; key: string }[] = [
  { kind: "resistor", label: "Resistor", key: "1" },
  { kind: "capacitor", label: "Capacitor", key: "2" },
  { kind: "inductor", label: "Inductor", key: "3" },
  { kind: "vsource", label: "Voltage src", key: "4" },
  { kind: "isource", label: "Current src", key: "5" },
  { kind: "ground", label: "Ground", key: "6" },
  { kind: "label", label: "Net label", key: "7" },
];

type SimState =
  | { state: "idle" }
  | { state: "running" }
  | { state: "error"; message: string; issues?: api.ErcIssue[] }
  | { state: "done"; job: api.SimJob; traces?: Record<string, number[]>; warnings: string[] };

export default function App() {
  const [hist, setHist] = useState<History>(() => ({ past: [], present: loadInitial(), future: [] }));
  const doc = hist.present;
  const [tool, setTool] = useState<Tool>({ mode: "select" });
  const [selection, setSelection] = useState<Selection>(null);
  const [sim, setSim] = useState<SimState>({ state: "idle" });
  const [netlist, setNetlist] = useState<string | null>(null);
  const [highlightNet, setHighlightNet] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const conn = useMemo(() => extractConnectivity(doc), [doc]);

  // autosave
  useEffect(() => { localStorage.setItem(STORAGE_KEY, serializeDoc(doc)); }, [doc]);

  /** record=true pushes an undo step; false replaces present (live drag updates). */
  const update = useCallback((fn: (d: SchematicDoc) => SchematicDoc, record = true) => {
    setHist((h) => {
      const next = fn(h.present);
      if (next === h.present) return h;
      return record
        ? { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: next, future: [] }
        : { ...h, present: next };
    });
  }, []);

  const undo = () => setHist((h) => h.past.length
    ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h);
  const redo = () => setHist((h) => h.future.length
    ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h);

  const replaceDoc = (d: SchematicDoc) => {
    update(() => d);
    setSelection(null); setSim({ state: "idle" }); setNetlist(null); setTool({ mode: "select" });
  };

  const selectedPart = selection?.type === "part" ? doc.parts.find((p) => p.id === selection.id) : undefined;

  const patchPart = (id: string, patch: Partial<Part>, record = true) =>
    update((d) => ({ ...d, parts: d.parts.map((p) => (p.id === id ? { ...p, ...patch } : p)) }), record);

  const deleteSelection = () => {
    if (!selection) return;
    update((d) => selection.type === "part"
      ? { ...d, parts: d.parts.filter((p) => p.id !== selection.id) }
      : { ...d, wires: d.wires.filter((w) => w.id !== selection.id) });
    setSelection(null);
  };

  const rotateSelection = () => {
    if (selectedPart) patchPart(selectedPart.id, { rot: (((selectedPart.rot + 90) % 360) as Rot) });
  };

  // keyboard shortcuts (ignored while typing in inputs)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
      if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); download(); return; }
      if (mod) return;
      if (e.key === "Delete" || e.key === "Backspace") deleteSelection();
      else if (e.key === "r" || e.key === "R") rotateSelection();
      else if (e.key === "Escape") setTool({ mode: "select" });
      else if (e.key === "w" || e.key === "W") setTool({ mode: "wire" });
      else if (e.key === "s" || e.key === "S") setTool({ mode: "select" });
      else {
        const pal = PALETTE.find((x) => x.key === e.key);
        if (pal) setTool({ mode: "place", kind: pal.kind });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onPlace = (kind: Kind, at: Pt) => {
    const part = newPart(doc, kind, at);
    update((d) => ({ ...d, parts: [...d.parts, part] }));
    setSelection({ type: "part", id: part.id });
  };

  const onAddWires = (segs: [Pt, Pt][]) =>
    update((d) => {
      const wires = [...d.wires];
      for (const [a, b] of segs) wires.push({ id: nextWireId({ ...d, wires }), a, b });
      return { ...d, wires };
    });

  const onMovePart = (id: string, at: Pt, begin: boolean) => patchPart(id, { x: at.x, y: at.y }, begin);

  const onRename = (oldId: string, newId: string) => {
    update((d) => ({ ...d, parts: d.parts.map((p) => (p.id === oldId ? { ...p, id: newId } : p)) }));
    setSelection({ type: "part", id: newId });
  };

  // ---- file I/O
  const download = () => {
    const blob = new Blob([serializeDoc(doc)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${doc.name.replace(/[^A-Za-z0-9_-]+/g, "_") || "circuit"}.cfschematic.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const open = async (f: File) => {
    try {
      if (f.size > 5_000_000) throw new Error("file larger than 5 MB");
      replaceDoc(parseDoc(await f.text()));
      setNotice(`opened ${f.name}`);
    } catch (e) {
      setNotice(`could not open ${f.name}: ${(e as Error).message}`);
    }
  };

  // ---- backend
  const built = useMemo(() => toCircuit(doc), [doc]);

  const runValidate = async () => {
    if (built.issues.length) { setSim({ state: "error", message: built.issues.join("; ") }); return; }
    try {
      const r = await api.validate(built.circuit);
      setNetlist(r.spice_netlist);
      setSim(r.valid
        ? { state: "idle" }
        : { state: "error", message: "ERC failed", issues: r.issues });
      setNotice(r.valid ? `ERC passed${r.issues.length ? ` with ${r.issues.length} warning(s)` : ""}` : null);
    } catch (e) {
      setSim({ state: "error", message: (e as Error).message, issues: (e as any).issues });
    }
  };

  const runSim = async () => {
    if (built.issues.length) { setSim({ state: "error", message: built.issues.join("; ") }); return; }
    setSim({ state: "running" });
    try {
      const { job, traces } = await api.simulate(built.circuit);
      setSim({ state: "done", job, traces, warnings: (job.metadata?.warnings as string[]) ?? [] });
    } catch (e) {
      setSim({ state: "error", message: (e as Error).message, issues: (e as any).issues });
    }
  };

  return (
    <div className="app">
      <header>
        <strong>CircuitForge</strong> <span className="muted">schematic editor · POC</span>
        <div className="spacer" />
        <button onClick={() => { if (confirm("Discard the current schematic?")) replaceDoc(emptyDoc()); }}>New</button>
        <select value="" onChange={(e) => {
          if (e.target.value && confirm("Replace the current schematic with the example?"))
            replaceDoc(e.target.value === "rc" ? exampleRC() : exampleDivider());
        }}>
          <option value="">Examples…</option>
          <option value="rc">RC low-pass step</option>
          <option value="div">Voltage divider</option>
        </select>
        <button onClick={() => fileRef.current?.click()}>Open…</button>
        <button onClick={download} title="Ctrl+S">Save</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden
               onChange={(e) => { const f = e.target.files?.[0]; if (f) open(f); e.target.value = ""; }} />
        <button onClick={undo} disabled={!hist.past.length} title="Ctrl+Z">Undo</button>
        <button onClick={redo} disabled={!hist.future.length} title="Ctrl+Y">Redo</button>
      </header>

      <div className="body">
        <aside className="toolbar">
          <button className={tool.mode === "select" ? "active" : ""} onClick={() => setTool({ mode: "select" })}
                  title="S">Select</button>
          <button className={tool.mode === "wire" ? "active" : ""} onClick={() => setTool({ mode: "wire" })}
                  title="W — click points; ends on a pin/wire; right-click or Esc to stop">Wire</button>
          <hr />
          {PALETTE.map((p) => (
            <button key={p.kind} title={`${p.label} (${p.key})`}
                    className={tool.mode === "place" && tool.kind === p.kind ? "active" : ""}
                    onClick={() => setTool({ mode: "place", kind: p.kind })}>
              <svg width={44} height={28} viewBox="-48 -30 96 60">
                <g transform={p.kind === "vsource" || p.kind === "isource" ? "rotate(90) scale(0.8)" : undefined}>
                  <Symbol kind={p.kind} />
                </g>
              </svg>
              <span>{p.label}</span>
            </button>
          ))}
          <hr />
          <button onClick={rotateSelection} disabled={!selectedPart} title="R">Rotate</button>
          <button onClick={deleteSelection} disabled={!selection} title="Del">Delete</button>
        </aside>

        <main className="canvas-wrap">
          <Schematic doc={doc} conn={conn} tool={tool} selection={selection} highlightNet={highlightNet}
                     onSelect={setSelection} onPlace={onPlace} onAddWires={onAddWires} onMovePart={onMovePart} />
        </main>

        <aside className="side">
          {selectedPart
            ? <PartInspector key={selectedPart.id} part={selectedPart} doc={doc}
                             onChange={(patch) => patchPart(selectedPart.id, patch)}
                             onRename={(id) => onRename(selectedPart.id, id)} />
            : <DocInspector doc={doc} onName={(name) => update((d) => ({ ...d, name }))}
                            onAnalysis={(analysis) => update((d) => ({ ...d, analysis }))} />}

          <div className="panel">
            <h3>nets</h3>
            <ul className="nets">
              {[...new Set(conn.netOfPin.values())].sort().map((n) => (
                <li key={n} className={highlightNet === n ? "hi" : ""}
                    onMouseEnter={() => setHighlightNet(n)} onMouseLeave={() => setHighlightNet(null)}>
                  {n === "0" ? "0 (ground)" : n}
                  <span className="muted"> · {[...conn.netOfPin.entries()].filter(([, v]) => v === n)
                    .map(([k]) => k.replace(/:(\d)$/, (_, i) => `.${Number(i) + 1}`)).join(", ")}</span>
                </li>
              ))}
            </ul>
            {conn.issues.map((i) => <div key={i} className="issue error">{i}</div>)}
          </div>

          <div className="panel">
            <h3>simulate</h3>
            <div className="buttons">
              <button onClick={runValidate}>Check (ERC)</button>
              <button className="primary" onClick={runSim} disabled={sim.state === "running"}>
                {sim.state === "running" ? "Running…" : `Run ${doc.analysis.type}`}
              </button>
            </div>
            {notice && <div className="notice" onClick={() => setNotice(null)}>{notice}</div>}
            {sim.state === "error" && <>
              <div className="issue error">{sim.message}</div>
              {sim.issues?.map((i, k) => (
                <div key={k} className={`issue ${i.severity}`}
                     onMouseEnter={() => setHighlightNet(i.refs[0] ?? null)} onMouseLeave={() => setHighlightNet(null)}>
                  <b>{i.code}</b> {i.message}
                </div>
              ))}
            </>}
            {sim.state === "done" && <>
              {sim.job.values && (
                <table className="values"><tbody>
                  {Object.entries(sim.job.values).map(([k, v]) => (
                    <tr key={k}><td>{k}</td><td>{formatEng(v, k.startsWith("v(") ? "V" : "A")}</td></tr>
                  ))}
                </tbody></table>
              )}
              {sim.traces && <Plot key={sim.job.id} traces={sim.traces} />}
              <div className="muted small">
                ngspice {String(sim.job.metadata?.engine_version ?? "?")} · fidelity {String(sim.job.metadata?.fidelity ?? "?")}
                {sim.traces && ` · ${sim.traces.time.length} points`}
              </div>
              {sim.warnings.map((w, k) => <div key={k} className="issue warning">{w}</div>)}
            </>}
            {netlist && <details><summary>generated SPICE netlist</summary><pre>{netlist}</pre></details>}
          </div>
        </aside>
      </div>
    </div>
  );
}
