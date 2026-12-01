// Build stage: bill of materials from the schematic + breadboard assembly progress.
import type { Strings } from "./i18n";
import type { SchematicDoc } from "./model";
import { CATALOG } from "./parts";
import { PartThumb } from "./PartsDrawer";
import { partText } from "./Schematic";

export type BomLine = { kind: string; title: string; value: string; refs: string[]; sim: "spice" | "stub" };

/** One line per (part type, value); schematic-only symbols (ground, net labels) are not parts you buy. */
export function billOfMaterials(doc: SchematicDoc): BomLine[] {
  const lines = new Map<string, BomLine>();
  for (const p of doc.parts) {
    const spec = CATALOG[p.kind];
    if (!spec) continue;
    const value = partText(p);
    const key = `${p.kind}|${value}`;
    const line = lines.get(key) ?? { kind: p.kind, title: spec.title, value, refs: [], sim: spec.sim };
    line.refs.push(p.id);
    lines.set(key, line);
  }
  const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  return [...lines.values()].map((l) => ({ ...l, refs: l.refs.sort(natural) }))
    .sort((a, b) => natural(a.refs[0], b.refs[0]));
}

export function bomCsv(lines: BomLine[]): string {
  const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;
  return ["Qty,Part,Value,References,Simulated", ...lines.map((l) =>
    [l.refs.length, q(l.title), q(l.value), q(l.refs.join(" ")), l.sim === "spice" ? "yes" : "no"].join(","))].join("\n");
}

export function BuildPanel({ t, doc, bbPlaced, bbTotal, bbMatch, onBreadboard, onCsv }: {
  t: Strings; doc: SchematicDoc; bbPlaced: number; bbTotal: number; bbMatch: boolean;
  onBreadboard: () => void; onCsv: () => void;
}) {
  const lines = billOfMaterials(doc);
  const count = lines.reduce((n, l) => n + l.refs.length, 0);
  const pct = bbTotal ? Math.round((bbPlaced / bbTotal) * 100) : 0;
  return (
    <>
      <div className="panel">
        <h3><span className="stepn">1</span>{t.bomTitle} <span className="badge">{count}</span>
          <button className="link-btn" onClick={onCsv} disabled={!lines.length}>CSV</button></h3>
        {!lines.length ? <p className="hint">{t.bomEmpty}</p> : (
          <table className="bom"><thead><tr><th>{t.bomQty}</th><th>{t.bomPart}</th><th>{t.bomValue}</th><th>{t.bomRefs}</th></tr></thead>
            <tbody>{lines.map((l) => (
              <tr key={`${l.kind}|${l.value}`}>
                <td className="num">{l.refs.length}</td>
                <td><span className="bom-part"><PartThumb kind={l.kind} />{l.title}
                  <span className={`simdot ${l.sim}`} title={l.sim === "spice" ? t.simulates : t.diagramOnly} /></span></td>
                <td className="mono">{l.value}</td>
                <td className="mono">{l.refs.join(", ")}</td>
              </tr>))}
            </tbody></table>
        )}
      </div>
      <div className="panel">
        <h3><span className="stepn">2</span>{t.assemble}</h3>
        <div className="meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${pct}%` }} className={bbMatch ? "good" : ""} />
        </div>
        <p className="muted">{bbPlaced} / {bbTotal} {t.placed}</p>
        {bbMatch ? <div className="notice">{t.bbMatches}</div>
          : <button className="primary" onClick={onBreadboard}>{t.openBreadboard}</button>}
      </div>
    </>
  );
}
