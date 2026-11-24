import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import { BbSelection, BbTool, Breadboard, WIRE_HEX } from "./Breadboard";
import {
  BOARDS, BOARD_IDS, BoardId, BreadboardDoc, RailMode, WIRE_COLORS, WireColor, compareBreadboard, emptyBreadboard,
  nextBbWireId, partsFromCircuit, railsMayBeSplit,
} from "./breadboard";
import { DocInspector, PartInspector } from "./Inspector";
import {
  EXAMPLES, Kind, Part, Pt, Rot, SchematicDoc, ScopeSettings, emptyDoc, extractConnectivity,
  formatEng, newPart, nextWireId, parseDoc, serializeDoc, toCircuit,
} from "./model";
import { ProjectLink, ProjectPanel } from "./ProjectPanel";
import { Schematic, Selection, Symbol, Tool } from "./Schematic";
import { Scope } from "./Scope";

const STORAGE_KEY = "circuitforge.schematic.v1";
const PROJECT_KEY = "circuitforge.project.v1";
const HISTORY_LIMIT = 200;

type History = { past: SchematicDoc[]; present: SchematicDoc; future: SchematicDoc[] };
type ProjectState = { link: ProjectLink; saved: string } | null;

function loadInitial(): SchematicDoc {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return parseDoc(saved);
  } catch { /* corrupt autosave: start fresh */ }
  return EXAMPLES.rc.make();
}

function loadProject(): ProjectState {
  try { return JSON.parse(localStorage.getItem(PROJECT_KEY) ?? "null"); } catch { return null; }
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

type Erc = { state: "pending" } | { state: "offline"; message: string } | { state: "ok"; issues: api.ErcIssue[]; netlist: string | null };

export default function App() {
  const [hist, setHist] = useState<History>(() => ({ past: [], present: loadInitial(), future: [] }));
  const doc = hist.present;
  const [tool, setTool] = useState<Tool>({ mode: "select" });
  const [selection, setSelection] = useState<Selection>(null);
  const [sim, setSim] = useState<SimState>({ state: "idle" });
  const [erc, setErc] = useState<Erc>({ state: "pending" });
  const [showNetlist, setShowNetlist] = useState(false);
  const [highlightNet, setHighlightNet] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [project, setProject] = useState<ProjectState>(loadProject);
  const [view, setView] = useState<"schematic" | "breadboard">("schematic");
  const [bbTool, setBbTool] = useState<BbTool>({ mode: "select" });
  const [bbSel, setBbSel] = useState<BbSelection>(null);
  const [wireColor, setWireColor] = useState<WireColor>("red");
  const [bbHighlight, setBbHighlight] = useState<Set<string>>(new Set());
  const [bbNotice, setBbNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const conn = useMemo(() => extractConnectivity(doc), [doc]);
  const built = useMemo(() => toCircuit(doc), [doc]);
  const circuitJson = useMemo(() => JSON.stringify(built.circuit), [built]);
  const docJson = useMemo(() => serializeDoc(doc), [doc]);
  const dirty = project !== null && project.saved !== docJson;

  // breadboard view: checked live against the schematic's nets
  const bb = doc.breadboard ?? emptyBreadboard();
  const sch = useMemo(() => partsFromCircuit(built.circuit), [built]);
  const bbResult = useMemo(() => compareBreadboard(sch, bb), [sch, bb]);
  const unplaced = sch.filter((p) => !bb.parts.some((x) => x.id === p.id));

  useEffect(() => { localStorage.setItem(STORAGE_KEY, docJson); }, [docJson]);
  useEffect(() => { localStorage.setItem(PROJECT_KEY, JSON.stringify(project)); }, [project]);

  // live ERC: re-check 400 ms after the last edit that changes the circuit
  useEffect(() => {
    if (built.issues.length) { setErc({ state: "ok", issues: [], netlist: null }); return; }
    setErc((e) => (e.state === "ok" ? e : { state: "pending" }));
    const ctl = { cancelled: false };
    const timer = setTimeout(async () => {
      try {
        const r = await api.validate(built.circuit);
        if (!ctl.cancelled) setErc({ state: "ok", issues: r.issues, netlist: r.spice_netlist });
      } catch (e) {
        if (!ctl.cancelled) setErc({ state: "offline", message: (e as Error).message });
      }
    }, 400);
    return () => { ctl.cancelled = true; clearTimeout(timer); };
  }, [circuitJson]);

  const ercIssues = erc.state === "ok" ? erc.issues : [];
  const ercErrors = ercIssues.filter((i) => i.severity === "error");
  const partIds = useMemo(() => new Set(doc.parts.map((p) => p.id.toLowerCase())), [doc]);
  const errorParts = useMemo(() => new Set(ercErrors.flatMap((i) => i.refs.map((r) => r.toLowerCase()))
    .filter((r) => partIds.has(r))), [ercErrors, partIds]);
  const errorNets = useMemo(() => new Set(ercErrors.flatMap((i) => i.refs).filter((r) => conn.netPoints.has(r))),
    [ercErrors, conn]);

  /** record=true pushes an undo step; false replaces present (live drag, instrument settings). */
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

  /** Replace the whole document (new / example / file / project version). */
  const replaceDoc = (d: SchematicDoc, nextProject: ProjectState) => {
    update(() => d);
    setProject(nextProject);
    setSelection(null); setSim({ state: "idle" }); setTool({ mode: "select" });
    setBbSel(null); setBbTool({ mode: "select" });
  };

  const selectedPart = selection?.type === "part" ? doc.parts.find((p) => p.id === selection.id) : undefined;

  const bbUpdate = (fn: (b: BreadboardDoc) => BreadboardDoc) =>
    update((d) => ({ ...d, breadboard: fn(d.breadboard ?? emptyBreadboard()) }));

  const patchPart = (id: string, patch: Partial<Part>, record = true) =>
    update((d) => ({ ...d, parts: d.parts.map((p) => (p.id === id ? { ...p, ...patch } : p)) }), record);

  const deleteSelection = () => {
    if (view === "breadboard") {
      if (!bbSel) return;
      bbUpdate((b) => bbSel.type === "part"
        ? { ...b, parts: b.parts.filter((p) => p.id !== bbSel.id) }
        : { ...b, wires: b.wires.filter((w) => w.id !== bbSel.id) });
      setBbSel(null);
      return;
    }
    if (!selection) return;
    update((d) => selection.type === "part"
      ? { ...d, parts: d.parts.filter((p) => p.id !== selection.id),
          // the physical part goes with it
          ...(d.breadboard && { breadboard: { ...d.breadboard, parts: d.breadboard.parts.filter((p) => p.id !== selection.id) } }) }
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
      else if (view === "breadboard") {
        if (e.key === "Escape" || e.key === "s" || e.key === "S") setBbTool({ mode: "select" });
        else if (e.key === "w" || e.key === "W") setBbTool({ mode: "wire" });
      }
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
    update((d) => ({ ...d, parts: d.parts.map((p) => (p.id === oldId ? { ...p, id: newId } : p)),
      ...(d.breadboard && { breadboard: { ...d.breadboard,
        parts: d.breadboard.parts.map((p) => (p.id === oldId ? { ...p, id: newId } : p)) } }) }));
    setSelection({ type: "part", id: newId });
  };

  const onScopeSettings = (scope: ScopeSettings) =>
    update((d) => ({ ...d, instruments: { ...d.instruments, scope } }), false);

  const confirmDiscard = (what: string) =>
    !dirty || confirm(`Project "${project!.link.name}" has unsaved changes. ${what} anyway?`);

  // ---- file I/O
  const download = () => {
    const blob = new Blob([docJson], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${doc.name.replace(/[^A-Za-z0-9_-]+/g, "_") || "circuit"}.cfschematic.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const open = async (f: File) => {
    try {
      if (f.size > 5_000_000) throw new Error("file larger than 5 MB");
      const d = parseDoc(await f.text());
      if (!confirmDiscard("Open a file")) return;
      replaceDoc(d, null);
      setNotice(`opened ${f.name} (not linked to a project)`);
    } catch (e) {
      setNotice(`could not open ${f.name}: ${(e as Error).message}`);
    }
  };

  // ---- simulation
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

  const issueRow = (i: api.ErcIssue, k: number) => (
    <div key={k} className={`issue ${i.severity}`}
         onMouseEnter={() => setHighlightNet(i.refs.find((r) => conn.netPoints.has(r)) ?? null)}
         onMouseLeave={() => setHighlightNet(null)}>
      <b>{i.code}</b> {i.message}
    </div>
  );

  return (
    <div className="app">
      <header>
        <strong>CircuitForge</strong> <span className="muted">schematic editor · POC</span>
        {project && <span className="muted"> · {project.link.name}{dirty ? " ●" : ""}</span>}
        <div className="spacer" />
        <button onClick={() => { if (confirmDiscard("Start a new schematic") && (project || confirm("Discard the current schematic?"))) replaceDoc(emptyDoc(), null); }}>New</button>
        <select value="" onChange={(e) => {
          const ex = EXAMPLES[e.target.value];
          if (ex && confirmDiscard("Load an example") && confirm(`Replace the current schematic with "${ex.label}"?`))
            replaceDoc(ex.make(), null);
        }}>
          <option value="">Examples…</option>
          {Object.entries(EXAMPLES).map(([k, ex]) => <option key={k} value={k}>{ex.label}</option>)}
        </select>
        <button onClick={() => fileRef.current?.click()}>Open file…</button>
        <button onClick={download} title="Ctrl+S — download as .cfschematic.json">Download</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden
               onChange={(e) => { const f = e.target.files?.[0]; if (f) open(f); e.target.value = ""; }} />
        <button onClick={undo} disabled={!hist.past.length} title="Ctrl+Z">Undo</button>
        <button onClick={redo} disabled={!hist.future.length} title="Ctrl+Y">Redo</button>
      </header>

      <div className="body">
        {view === "breadboard" ? (
        <aside className="toolbar">
          <button className={bbTool.mode === "select" ? "active" : ""} onClick={() => setBbTool({ mode: "select" })} title="S">Select</button>
          <button className={bbTool.mode === "wire" ? "active" : ""} onClick={() => setBbTool({ mode: "wire" })}
                  title="W: click two holes; Esc to stop">Jumper</button>
          <div className="swatches" title="wire colour (visual only; never changes connectivity)">
            {WIRE_COLORS.map((c) => (
              <span key={c} className={`swatch${wireColor === c ? " on" : ""}`} style={{ background: WIRE_HEX[c] }} title={c}
                    onClick={() => { setWireColor(c); if (bbSel?.type === "wire") bbUpdate((b) => ({ ...b, wires: b.wires.map((w) => (w.id === bbSel.id ? { ...w, color: c } : w)) })); }} />
            ))}
          </div>
          <hr />
          <span className="muted small">to place</span>
          {unplaced.length === 0 && <span className="muted small">all parts placed</span>}
          {unplaced.map((p) => (
            <button key={p.id} className={bbTool.mode === "place" && bbTool.id === p.id ? "active" : ""}
                    onClick={() => setBbTool({ mode: "place", id: p.id })} title="click two holes for its leads">{p.id}</button>
          ))}
          <hr />
          <button onClick={deleteSelection} disabled={!bbSel} title="Del">Delete</button>
        </aside>
        ) : (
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
        )}

        <main className="canvas-wrap">
          <div className="view-tabs">
            <button className={view === "schematic" ? "active" : ""} onClick={() => setView("schematic")}>Schematic</button>
            <button className={view === "breadboard" ? "active" : ""} onClick={() => setView("breadboard")}>
              Breadboard{" "}
              {bbResult.match ? <span className="badge good">matches</span>
                : <span className="badge bad">{bbResult.issues.filter((i) => i.severity === "error").length || `${bbResult.placed}/${bbResult.total}`}
                  {bbResult.issues.some((i) => i.severity === "error") ? " issue(s)" : " placed"}</span>}
            </button>
          </div>
          {view === "schematic"
            ? <Schematic doc={doc} conn={conn} tool={tool} selection={selection} highlightNet={highlightNet}
                         errorParts={errorParts} errorNets={errorNets}
                         onSelect={setSelection} onPlace={onPlace} onAddWires={onAddWires} onMovePart={onMovePart} />
            : <Breadboard bb={bb} parts={doc.parts} sch={sch} result={bbResult} tool={bbTool} color={wireColor}
                          selection={bbSel} highlightHoles={bbHighlight} onSelect={setBbSel} onNotice={setBbNotice}
                          onPlace={(id, holes) => {
                            bbUpdate((b) => ({ ...b, parts: [...b.parts.filter((p) => p.id !== id), { id, holes }] }));
                            setBbTool({ mode: "select" }); setBbSel({ type: "part", id });
                          }}
                          onAddWire={(a, b2) => bbUpdate((b) => ({ ...b, wires: [...b.wires, { id: nextBbWireId(b), a, b: b2, color: wireColor }] }))}
                          onMove={(sel, [h0, h1]) => bbUpdate((b) => sel.type === "part"
                            ? { ...b, parts: b.parts.map((p) => (p.id === sel.id ? { ...p, holes: [h0, h1] } : p)) }
                            : { ...b, wires: b.wires.map((w) => (w.id === sel.id ? { ...w, a: h0, b: h1 } : w)) })} />}
        </main>

        <aside className="side">
          {view === "breadboard" && (
            <div className="panel bb-panel">
              <h3>
                breadboard check{" "}
                {bbResult.match ? <span className="badge good">matches schematic</span>
                  : <span className="badge bad">{bbResult.placed}/{bbResult.total} placed · {bbResult.issues.filter((i) => i.severity === "error").length} issue(s)</span>}
              </h3>
              <div className="row"><label>Board</label>
                <select value={bb.board} onChange={(e) => bbUpdate((b) => ({ ...b, board: e.target.value as BoardId }))}>
                  {BOARD_IDS.map((id) => <option key={id} value={id}>{BOARDS[id].title}</option>)}
                </select></div>
              {railsMayBeSplit(bb.board) && <div className="row"><label>Rails</label>
                <select value={bb.rails} onChange={(e) => bbUpdate((b) => ({ ...b, rails: e.target.value as RailMode }))}>
                  <option value="continuous">continuous, full length</option>
                  <option value="split">split in the middle</option>
                  <option value="unknown">not sure, check both ways</option>
                </select></div>}
              {bbNotice && <div className="notice" onClick={() => setBbNotice(null)}>{bbNotice}</div>}
              {bbResult.match && <div className="notice">Every part is placed and each schematic net is exactly one connected node on the breadboard.</div>}
              {bbResult.issues.map((i, k) => (
                <div key={k} className={`issue ${i.severity}`}
                     onMouseEnter={() => setBbHighlight(new Set(i.holes))} onMouseLeave={() => setBbHighlight(new Set())}>
                  <b>{i.code}</b> {i.message}
                </div>
              ))}
              <p className="hint">Wire colours are only visual. Two-lead R/L/C parts may go in either way round; sources are polar
                (lead 1 = +). Hover an issue to see its holes.</p>
            </div>
          )}
          {selectedPart
            ? <PartInspector key={selectedPart.id} part={selectedPart} doc={doc}
                             onChange={(patch) => patchPart(selectedPart.id, patch)}
                             onRename={(id) => onRename(selectedPart.id, id)} />
            : <DocInspector doc={doc} onName={(name) => update((d) => ({ ...d, name }))}
                            onAnalysis={(analysis) => update((d) => ({ ...d, analysis }))} />}

          <ProjectPanel link={project?.link ?? null} dirty={dirty} doc={doc}
                        circuit={built.issues.length ? null : built.circuit}
                        onLinked={(link, saved) => setProject({ link, saved: serializeDoc(saved) })}
                        onLoad={(d, link) => replaceDoc(d, { link, saved: serializeDoc(d) })}
                        onUnlink={() => setProject(null)} />

          <div className="panel">
            <h3>
              ERC{" "}
              {built.issues.length ? <span className="badge bad">editor issues</span>
                : erc.state === "pending" ? <span className="badge">checking…</span>
                : erc.state === "offline" ? <span className="badge bad">backend offline</span>
                : ercErrors.length ? <span className="badge bad">{ercErrors.length} error{ercErrors.length > 1 ? "s" : ""}</span>
                : <span className="badge good">clean{ercIssues.length ? ` · ${ercIssues.length} warning(s)` : ""}</span>}
            </h3>
            {built.issues.map((i) => <div key={i} className="issue error">{i}</div>)}
            {erc.state === "offline" && <div className="issue warning">{erc.message}</div>}
            {ercIssues.map(issueRow)}
            <ul className="nets">
              {[...new Set(conn.netOfPin.values())].sort().map((n) => (
                <li key={n} className={`${highlightNet === n ? "hi" : ""}${errorNets.has(n) ? " err" : ""}`}
                    onMouseEnter={() => setHighlightNet(n)} onMouseLeave={() => setHighlightNet(null)}>
                  {n === "0" ? "0 (ground)" : n}
                  <span className="muted"> · {[...conn.netOfPin.entries()].filter(([, v]) => v === n)
                    .map(([k]) => k.replace(/:(\d)$/, (_, i) => `.${Number(i) + 1}`)).join(", ")}</span>
                </li>
              ))}
            </ul>
            {erc.state === "ok" && erc.netlist && <>
              <a href="#" className="small" onClick={(e) => { e.preventDefault(); setShowNetlist((s) => !s); }}>
                {showNetlist ? "hide" : "show"} generated SPICE netlist</a>
              {showNetlist && <pre>{erc.netlist}</pre>}
            </>}
          </div>

          <div className="panel">
            <h3>simulate</h3>
            <div className="buttons">
              <button className="primary" onClick={runSim} disabled={sim.state === "running"}>
                {sim.state === "running" ? "Running…" : `Run ${doc.analysis.type === "op" ? "DC operating point" : "transient"}`}
              </button>
            </div>
            {notice && <div className="notice" onClick={() => setNotice(null)}>{notice}</div>}
            {sim.state === "error" && <>
              <div className="issue error">{sim.message}</div>
              {sim.issues?.map(issueRow)}
            </>}
            {sim.state === "done" && <>
              {sim.job.values && (
                <table className="values"><tbody>
                  {Object.entries(sim.job.values).map(([k, v]) => (
                    <tr key={k}><td>{k}</td><td>{formatEng(v, k.startsWith("v(") ? "V" : "A")}</td></tr>
                  ))}
                </tbody></table>
              )}
              {sim.traces && <Scope key={sim.job.id} traces={sim.traces} settings={doc.instruments?.scope}
                                    onSettings={onScopeSettings} />}
              <div className="muted small">
                ngspice {String(sim.job.metadata?.engine_version ?? "?")} · fidelity {String(sim.job.metadata?.fidelity ?? "?")}
                {sim.traces && ` · ${sim.traces.time.length} points`}
              </div>
              {sim.warnings.map((w, k) => <div key={k} className="issue warning">{w}</div>)}
            </>}
          </div>
        </aside>
      </div>
    </div>
  );
}
