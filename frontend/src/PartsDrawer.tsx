// Left drawer: the whole part catalog, searchable, grouped by category.
import { useMemo, useState } from "react";
import { CATEGORY_AR, Lang, Strings } from "./i18n";
import type { Kind } from "./model";
import { CATALOG, CATEGORIES, CATALOG_KINDS, symbolGeom } from "./parts";
import { Symbol } from "./Schematic";
import { Icon } from "./Shell";

/** Keyboard shortcuts kept from the original palette. */
export const HOTKEYS: Record<string, Kind> = {
  "1": "resistor", "2": "capacitor", "3": "inductor", "4": "vsource", "5": "isource", "6": "ground", "7": "label",
};
const KEY_OF = Object.fromEntries(Object.entries(HOTKEYS).map(([k, v]) => [v, k]));

/** Fit the symbol's body and pins into a small thumbnail viewBox. */
function thumbBox(kind: Kind): string {
  if (kind === "ground") return "-22 -6 44 32";
  if (kind === "label") return "-16 -10 32 20";
  const g = symbolGeom(kind);
  const xs = [g.box.x, g.box.x + g.box.w, ...g.pins.map((p) => p.x)];
  const ys = [g.box.y, g.box.y + g.box.h, ...g.pins.map((p) => p.y)];
  const x0 = Math.min(...xs) - 4, x1 = Math.max(...xs) + 4, y0 = Math.min(...ys) - 4, y1 = Math.max(...ys) + 4;
  return `${x0} ${y0} ${x1 - x0} ${y1 - y0}`;
}

export function PartThumb({ kind }: { kind: Kind }) {
  return (
    <svg className="thumb" viewBox={thumbBox(kind)} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <Symbol kind={kind} />
    </svg>
  );
}

export function PartsDrawer({ t, lang, active, onPick }: { t: Strings; lang: Lang; active: Kind | null; onPick: (k: Kind) => void }) {
  const [q, setQ] = useState("");
  const [simOnly, setSimOnly] = useState(false);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    // names first; descriptions are searched only when no part name matches
    const named = (k: string) => `${CATALOG[k].title} ${k.replace(/_/g, " ")} ${CATALOG[k].prefix}`.toLowerCase().includes(needle);
    const byName = CATALOG_KINDS.some(named);
    const hit = (k: string) => {
      const s = CATALOG[k];
      if (simOnly && s.sim !== "spice") return false;
      return !needle || named(k) || (!byName && s.description.toLowerCase().includes(needle));
    };
    const out = CATEGORIES.map((c) => ({ ...c, kinds: CATALOG_KINDS.filter((k) => CATALOG[k].category === c.id && hit(k)) }))
      .filter((g) => g.kinds.length);
    const sym: Kind[] = (["ground", "label"] as Kind[]).filter((k) => !needle || (k === "ground" ? `${t.ground} ground gnd` : `${t.netLabel} label net`).toLowerCase().includes(needle));
    return { cats: out, sym };
  }, [q, simOnly, t]);

  const row = (kind: Kind, title: string, sim?: "spice" | "stub", desc?: string) => (
    <button key={kind} className={`prow${active === kind ? " active" : ""}`} onClick={() => onPick(kind)}
            title={`${desc ?? title}${KEY_OF[kind] ? ` (${KEY_OF[kind]})` : ""}`}>
      <PartThumb kind={kind} />
      <span className="ptitle">{title}</span>
      {sim && <span className={`simdot ${sim}`} title={sim === "spice" ? t.simulates : t.diagramOnly} />}
      {KEY_OF[kind] && <kbd>{KEY_OF[kind]}</kbd>}
    </button>
  );

  return (
    <div className="drawer-parts">
      <label className="search">
        <Icon name="search" size={16} />
        <input id="part-search" type="search" placeholder={`${t.searchParts} (${CATALOG_KINDS.length})`} value={q}
               onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="seg" role="group">
        <button className={!simOnly ? "on" : ""} onClick={() => setSimOnly(false)}>{t.all}</button>
        <button className={simOnly ? "on" : ""} onClick={() => setSimOnly(true)}><span className="simdot spice" />{t.simOnly}</button>
      </div>
      <div className="plist">
        {groups.sym.length > 0 && <>
          <div className="cat">{t.schematicOnly}</div>
          {groups.sym.map((k) => row(k, k === "ground" ? t.ground : t.netLabel))}
        </>}
        {groups.cats.map((g) => (
          <div key={g.id} className="catgroup">
            <div className="cat">{lang === "ar" ? CATEGORY_AR[g.id] ?? g.title : g.title}<span>{g.kinds.length}</span></div>
            {g.kinds.map((k) => row(k, CATALOG[k].title, CATALOG[k].sim, CATALOG[k].description))}
          </div>
        ))}
        {!groups.cats.length && !groups.sym.length && <p className="hint">{t.noMatch} “{q}”.</p>}
      </div>
    </div>
  );
}
