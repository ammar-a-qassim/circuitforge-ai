import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import { BbSelection, BbTool, Breadboard, WIRE_HEX } from "./Breadboard";
import {
  BOARDS, BOARD_IDS, BoardId, BreadboardDoc, RailMode, WIRE_COLORS, WireColor, compareBreadboard, emptyBreadboard,
  nextBbWireId, partsFromCircuit, railsMayBeSplit,
} from "./breadboard";
import { BuildPanel, billOfMaterials, bomCsv } from "./BuildPanel";
import { safeName, saveBlob, schematicSvg, svgToPng } from "./exporters";
import { Lang, STRINGS } from "./i18n";
import { DocInspector, PartInspector } from "./Inspector";
import {
  EXAMPLES, Kind, Part, Pt, Rot, SchematicDoc, ScopeSettings, emptyDoc, extractConnectivity,
  formatEng, newPart, nextWireId, parseDoc, serializeDoc, toCircuit,
} from "./model";
import { HOTKEYS, PartsDrawer } from "./PartsDrawer";
import { ProjectLink, ProjectPanel } from "./ProjectPanel";
import { Schematic, Selection, Tool } from "./Schematic";
import { Scope } from "./Scope";
import { Icon, Logo, Menu, Stage, StageBadge, StageRail } from "./Shell";
import { StartScreen } from "./StartScreen";

const STORAGE_KEY = "circuitforge.schematic.v1";
const PROJECT_KEY = "circuitforge.project.v1";
const PREFS_KEY = "circuitforge.prefs.v1";
const HISTORY_LIMIT = 200;

type History = { past: SchematicDoc[]; present: SchematicDoc; future: SchematicDoc[] };
type ProjectState = { link: ProjectLink; saved: string } | null;
type Theme = "system" | "light" | "dark";
type Prefs = { lang: Lang; theme: Theme };

function loadInitial(): { doc: SchematicDoc; firstRun: boolean } {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return { doc: parseDoc(saved), firstRun: false };
  } catch { /* corrupt autosave: start fresh */ }
  return { doc: EXAMPLES.rc.make(), firstRun: true };
}

function loadProject(): ProjectState {
  try { return JSON.parse(localStorage.getItem(PROJECT_KEY) ?? "null"); } catch { return null; }
}

function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return { lang: p.lang === "ar" ? "ar" : "en", theme: ["light", "dark"].includes(p.theme) ? p.theme : "system" };
  } catch { return { lang: "en", theme: "system" }; }
}

type SimState =
  | { state: "idle" }
  | { state: "running" }
  | { state: "error"; message: string; issues?: api.ErcIssue[] }
  | { state: "done"; job: api.SimJob; traces?: Record<string, number[]>; warnings: string[] };

type Erc = { state: "pending" } | { state: "offline"; message: string } | { state: "ok"; issues: api.ErcIssue[]; netlist: string | null };

export default function App() {
  const [initial] = useState(loadInitial);
  const [hist, setHist] = useState<History>(() => ({ past: [], present: initial.doc, future: [] }));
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
  const [stage, setStage] = useState<Stage>("draft");
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [showStart, setShowStart] = useState(initial.firstRun);
  const fileRef = useRef<HTMLInputElement>(null);
  const t = STRINGS[prefs.lang];

  const conn = useMemo(() => extractConnectivity(doc), [doc]);
  const built = useMemo(() => toCircuit(doc), [doc]);
  const circuitJson = useMemo(() => JSON.stringify(built.circuit), [built]);
  const docJson = useMemo(() => serializeDoc(doc), [doc]);
  const dirty = project !== null && project.saved !== docJson;
  /** the untouched first-run example: replacing it needs no confirmation */
  const pristine = initial.firstRun && hist.past.length === 0;

  // breadboard view: checked live against the schematic's nets
  const bb = doc.breadboard ?? emptyBreadboard();
  const sch = useMemo(() => partsFromCircuit(built.circuit), [built]);
  const bbResult = useMemo(() => compareBreadboard(sch, bb), [sch, bb]);
  const unplaced = sch.filter((p) => !bb.parts.some((x) => x.id === p.id));
  const bbErrors = bbResult.issues.filter((i) => i.severity === "error").length;

  useEffect(() => { try { localStorage.setItem(STORAGE_KEY, docJson); } catch { /* storage full or blocked */ } }, [docJson]);
  useEffect(() => { try { localStorage.setItem(PROJECT_KEY, JSON.stringify(project)); } catch { /* ignore */ } }, [project]);
  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
    const root = document.documentElement;
    root.lang = prefs.lang; root.dir = prefs.lang === "ar" ? "rtl" : "ltr";
    if (prefs.theme === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", prefs.theme);
  }, [prefs]);
  useEffect(() => { document.title = `${doc.name || "Untitled"} · CircuitForge`; }, [doc.name]);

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

  const pickPart = (kind: Kind) => {
    setView("schematic"); setStage("draft");
    setTool((tl) => (tl.mode === "place" && tl.kind === kind ? { mode: "select" } : { mode: "place", kind }));
  };

  // keyboard shortcuts (ignored while typing in inputs)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || showStart) return;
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
      else if (e.key === "/") { e.preventDefault(); document.getElementById("part-search")?.focus(); }
      else if (HOTKEYS[e.key]) setTool({ mode: "place", kind: HOTKEYS[e.key] });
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

  // ---- new / templates / file I/O / export
  const startFrom = (d: SchematicDoc, what: string) => {
    if (!confirmDiscard(what)) return;
    if (!pristine && doc.parts.length && !project && !confirm(`Replace the current schematic "${doc.name}"?`)) return;
    replaceDoc(d, null);
    setShowStart(false); setStage("draft"); setView("schematic");
  };

  const download = () =>
    saveBlob(new Blob([docJson], { type: "application/json" }), `${safeName(doc.name)}.cfschematic.json`);

  const open = async (f: File) => {
    try {
      if (f.size > 5_000_000) throw new Error("file larger than 5 MB");
      const d = parseDoc(await f.text());
      if (!confirmDiscard("Open a file")) return;
      replaceDoc(d, null);
      setShowStart(false); setStage("draft");
      setNotice(`opened ${f.name} (not linked to a project)`);
    } catch (e) {
      setNotice(`could not open ${f.name}: ${(e as Error).message}`);
    }
  };

  const exportImage = async (kind: "svg" | "png") => {
    if (view !== "schematic") { setView("schematic"); await new Promise((r) => setTimeout(r, 50)); }
    const out = schematicSvg();
    if (!out) { setNotice("Nothing to export: the schematic is empty."); return; }
    try {
      const blob = kind === "svg" ? new Blob([out.svg], { type: "image/svg+xml" }) : await svgToPng(out.svg, out.w, out.h);
      saveBlob(blob, `${safeName(doc.name)}.${kind}`);
    } catch (e) { setNotice(`export failed: ${(e as Error).message}`); }
  };

  const exportBom = () =>
    saveBlob(new Blob([bomCsv(billOfMaterials(doc))], { type: "text/csv" }), `${safeName(doc.name)}-parts.csv`);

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

  // ---- stage badges (always visible, so problems show whatever stage you are in)
  const ercBadge: StageBadge = built.issues.length ? { text: "!", tone: "bad" }
    : erc.state === "pending" ? { text: "…", tone: "neutral" }
    : erc.state === "offline" ? { text: "offline", tone: "bad" }
    : ercErrors.length ? { text: String(ercErrors.length), tone: "bad" }
    : { text: ercIssues.length ? `✓ ${ercIssues.length}` : "✓", tone: ercIssues.length ? "warn" : "good" };
  const simBadge: StageBadge = sim.state === "running" ? { text: "…", tone: "neutral" }
    : sim.state === "done" ? { text: "✓", tone: "good" } : sim.state === "error" ? { text: "!", tone: "bad" } : null;
  const buildBadge: StageBadge = bbResult.total === 0 ? null
    : bbResult.match ? { text: "✓", tone: "good" } : { text: `${bbResult.placed}/${bbResult.total}`, tone: bbErrors ? "bad" : "warn" };

  const ercPanel = (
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
            <span className="net-name">{n === "0" ? "0 (ground)" : n}</span>
            <span className="muted"> · {[...conn.netOfPin.entries()].filter(([, v]) => v === n)
              .map(([k]) => k.replace(/:(\d)$/, (_, i) => `.${Number(i) + 1}`)).join(", ")}</span>
          </li>
        ))}
      </ul>
      {erc.state === "ok" && erc.netlist && <>
        <button className="link-btn" onClick={() => setShowNetlist((s) => !s)}>
          {showNetlist ? "hide" : "show"} generated SPICE netlist</button>
        {showNetlist && <pre>{erc.netlist}</pre>}
      </>}
    </div>
  );

  const bbPanel = (
    <div className="panel bb-panel">
      <h3>
        breadboard check{" "}
        {bbResult.match ? <span className="badge good">matches schematic</span>
          : <span className="badge bad">{bbResult.placed}/{bbResult.total} placed · {bbErrors} issue(s)</span>}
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
  );

  const simPanel = (
    <div className="panel">
      <h3>simulate</h3>
      <div className="buttons">
        <button className="primary" onClick={runSim} disabled={sim.state === "running"}>
          {sim.state === "running" ? "Running…" : `Run ${doc.analysis.type === "op" ? "DC operating point" : "transient"}`}
        </button>
      </div>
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
  );

  const docInspector = <DocInspector doc={doc} onName={(name) => update((d) => ({ ...d, name }))}
                                     onAnalysis={(analysis) => update((d) => ({ ...d, analysis }))} />;

  const placeTool = tool.mode === "place" ? tool.kind : null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><Logo /><span className="wordmark">CircuitForge</span></div>
        <div className="docmeta">
          <span className="docname" title={doc.name}>{doc.name || "Untitled"}</span>
          <span className="muted">{project ? <>{project.link.name}{dirty && <b className="dirty-dot"> ● {t.unsaved}</b>}</> : t.notInProject}</span>
        </div>
        <Menu label={t.file} items={[
          { label: t.newBlank, onClick: () => startFrom(emptyDoc(), "Start a new schematic") },
          { label: t.newTemplate, onClick: () => setShowStart(true) },
          "sep",
          { label: t.openFile, onClick: () => fileRef.current?.click() },
          { label: t.download, onClick: download, hint: "Ctrl+S" },
        ]} />
        <Menu label={t.edit} items={[
          { label: t.undo, onClick: undo, hint: "Ctrl+Z", disabled: !hist.past.length },
          { label: t.redo, onClick: redo, hint: "Ctrl+Y", disabled: !hist.future.length },
          "sep",
          { label: t.rotate, onClick: rotateSelection, hint: "R", disabled: !selectedPart },
          { label: t.del, onClick: deleteSelection, hint: "Del", disabled: view === "breadboard" ? !bbSel : !selection },
        ]} />
        <div className="spacer" />
        <button className="ghost-btn lang" onClick={() => setPrefs((p) => ({ ...p, lang: p.lang === "en" ? "ar" : "en" }))}
                title={prefs.lang === "en" ? "العربية" : "English"}>{prefs.lang === "en" ? "ع" : "EN"}</button>
        <Menu label={<Icon name={prefs.theme === "dark" ? "moon" : "sun"} />} className="theme" align="end" items={[
          { label: `${prefs.theme === "system" ? "● " : ""}${t.system}`, onClick: () => setPrefs((p) => ({ ...p, theme: "system" })) },
          { label: `${prefs.theme === "light" ? "● " : ""}${t.light}`, onClick: () => setPrefs((p) => ({ ...p, theme: "light" })) },
          { label: `${prefs.theme === "dark" ? "● " : ""}${t.dark}`, onClick: () => setPrefs((p) => ({ ...p, theme: "dark" })) },
        ]} />
        <Menu label={<>{t.export}<Icon name="chevron" size={14} /></>} className="export" align="end" items={[
          { label: t.exportSvg, onClick: () => exportImage("svg") },
          { label: t.exportPng, onClick: () => exportImage("png") },
          { label: t.exportBom, onClick: exportBom, disabled: !billOfMaterials(doc).length },
          "sep",
          { label: t.exportFile, onClick: download },
        ]} />
        <input ref={fileRef} type="file" accept=".json,application/json" hidden
               onChange={(e) => { const f = e.target.files?.[0]; if (f) open(f); e.target.value = ""; }} />
      </header>

      <StageRail stage={stage} onStage={setStage} t={t}
                 badges={{ check: ercBadge, simulate: simBadge, build: buildBadge }}
                 extra={notice && <div className="notice inline" onClick={() => setNotice(null)}>{notice}</div>} />

      <div className={`body stage-${stage}`}>
        <aside className="drawer">
          {view === "breadboard" ? (
            <div className="bb-tools">
              <div className="seg" role="group">
                <button className={bbTool.mode === "select" ? "on" : ""} onClick={() => setBbTool({ mode: "select" })} title="S">{t.select}</button>
                <button className={bbTool.mode === "wire" ? "on" : ""} onClick={() => setBbTool({ mode: "wire" })}
                        title="W: click two holes; Esc to stop">{t.jumper}</button>
              </div>
              <div className="swatches" title={t.wireColour}>
                {WIRE_COLORS.map((c) => (
                  <button key={c} className={`swatch${wireColor === c ? " on" : ""}`} style={{ background: WIRE_HEX[c] }} title={c} aria-label={c}
                          onClick={() => { setWireColor(c); if (bbSel?.type === "wire") bbUpdate((b) => ({ ...b, wires: b.wires.map((w) => (w.id === bbSel.id ? { ...w, color: c } : w)) })); }} />
                ))}
              </div>
              <div className="cat">{t.toPlace}<span>{unplaced.length}</span></div>
              {unplaced.length === 0 && <p className="hint">{t.allPlaced}</p>}
              <div className="chips">
                {unplaced.map((p) => (
                  <button key={p.id} className={`chip${bbTool.mode === "place" && bbTool.id === p.id ? " active" : ""}`}
                          onClick={() => setBbTool({ mode: "place", id: p.id })} title="click two holes for its leads">{p.id}</button>
                ))}
              </div>
            </div>
          ) : <PartsDrawer t={t} lang={prefs.lang} active={placeTool} onPick={pickPart} />}
        </aside>

        <main className="workspace">
          <div className="canvas-bar">
            <div className="seg view-tabs" role="tablist">
              <button role="tab" aria-selected={view === "schematic"} className={view === "schematic" ? "on" : ""} onClick={() => setView("schematic")}>{t.schematic}</button>
              <button role="tab" aria-selected={view === "breadboard"} className={view === "breadboard" ? "on" : ""} onClick={() => setView("breadboard")}>
                {t.breadboard}{" "}
                {bbResult.match ? <span className="badge good">matches</span>
                  : <span className="badge bad">{bbErrors || `${bbResult.placed}/${bbResult.total}`}
                    {bbErrors ? " issue(s)" : " placed"}</span>}
              </button>
            </div>
            <div className="spacer" />
            <div className="tools">
              {view === "schematic" ? <>
                <button className={`icon-btn${tool.mode === "select" ? " on" : ""}`} onClick={() => setTool({ mode: "select" })} title={`${t.select} (S)`} aria-label={t.select}><Icon name="select" /></button>
                <button className={`icon-btn${tool.mode === "wire" ? " on" : ""}`} onClick={() => setTool({ mode: "wire" })}
                        title={`${t.wire} (W): click points; ends on a pin or wire; right-click or Esc to stop`} aria-label={t.wire}><Icon name="wire" /></button>
                <span className="tsep" />
                <button className="icon-btn" onClick={rotateSelection} disabled={!selectedPart} title={`${t.rotate} (R)`} aria-label={t.rotate}><Icon name="rotate" /></button>
              </> : null}
              <button className="icon-btn" onClick={deleteSelection} disabled={view === "breadboard" ? !bbSel : !selection} title={`${t.del} (Del)`} aria-label={t.del}><Icon name="delete" /></button>
              <span className="tsep" />
              <button className="icon-btn" onClick={undo} disabled={!hist.past.length} title={`${t.undo} (Ctrl+Z)`} aria-label={t.undo}><Icon name="undo" /></button>
              <button className="icon-btn" onClick={redo} disabled={!hist.future.length} title={`${t.redo} (Ctrl+Y)`} aria-label={t.redo}><Icon name="redo" /></button>
            </div>
          </div>
          <div className="canvas-wrap" dir="ltr">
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
          </div>
        </main>

        <aside className="side">
          {selectedPart && <PartInspector key={selectedPart.id} part={selectedPart} doc={doc}
                                          onChange={(patch) => patchPart(selectedPart.id, patch)}
                                          onRename={(id) => onRename(selectedPart.id, id)} />}
          {view === "breadboard" && stage !== "build" && bbPanel}
          {stage === "draft" && <>
            {!selectedPart && docInspector}
            <ProjectPanel link={project?.link ?? null} dirty={dirty} doc={doc}
                          circuit={built.issues.length ? null : built.circuit}
                          onLinked={(link, saved) => setProject({ link, saved: serializeDoc(saved) })}
                          onLoad={(d, link) => replaceDoc(d, { link, saved: serializeDoc(d) })}
                          onUnlink={() => setProject(null)} />
          </>}
          {stage === "check" && ercPanel}
          {stage === "simulate" && <>
            {!selectedPart && docInspector}
            {simPanel}
          </>}
          {stage === "build" && <BuildPanel t={t} doc={doc} bbPlaced={bbResult.placed} bbTotal={bbResult.total} bbMatch={bbResult.match}
                                            onBreadboard={() => setView("breadboard")} onCsv={exportBom} />}
          {stage === "build" && view === "breadboard" && bbPanel}
        </aside>
      </div>

      {showStart && <StartScreen t={t} lang={prefs.lang}
                                 onBlank={() => startFrom(emptyDoc(), "Start a new schematic")}
                                 onTemplate={(k) => startFrom(EXAMPLES[k].make(), "Load a template")}
                                 onOpen={() => fileRef.current?.click()}
                                 onClose={() => setShowStart(false)} />}
    </div>
  );
}
