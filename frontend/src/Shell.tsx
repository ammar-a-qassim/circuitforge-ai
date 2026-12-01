// App chrome: logo, icons, dropdown menus, top bar, stage rail.
import { ReactNode, useEffect, useRef, useState } from "react";
import type { Strings } from "./i18n";

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 44 44" aria-hidden="true">
      <rect x="1" y="1" width="42" height="42" rx="10" className="logo-tile" />
      <path d="M9 27h8.5l4.5-13 4.5 13H35" className="logo-trace" />
      <circle cx="35" cy="27" r="3.2" className="logo-via" />
      <rect x="9" y="32" width="26" height="2.8" rx="1.4" className="logo-mask" />
    </svg>
  );
}

const PATHS: Record<string, string> = {
  select: "M5 3l13 7-6 1.5L9.5 18z",
  wire: "M3 17h5V7h8v-4M3 17a1 1 0 1 0 0.01 0M16 3a1 1 0 1 0 0.01 0",
  rotate: "M4 10a6 6 0 1 1 1.8 4.3M4 15v-5h5",
  delete: "M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11",
  undo: "M7 5L3 9l4 4M3 9h9a5 5 0 0 1 0 10h-3",
  redo: "M13 5l4 4-4 4M17 9H8a5 5 0 0 0 0 10h3",
  sun: "M10 3v2M10 15v2M3 10h2M15 10h2M5 5l1.4 1.4M13.6 13.6L15 15M5 15l1.4-1.4M13.6 6.4L15 5M10 7a3 3 0 1 0 0.01 0",
  moon: "M15 12.5A6.5 6.5 0 0 1 7.5 5a6.5 6.5 0 1 0 7.5 7.5z",
  chevron: "M6 8l4 4 4-4",
  close: "M5 5l10 10M15 5L5 15",
  search: "M8.5 3a5.5 5.5 0 1 0 0.01 0M12.5 12.5L17 17",
  file: "M5 2h7l4 4v12H5zM12 2v4h4",
  board: "M2 5h16v10H2zM5 8h1M8 8h1M11 8h1M14 8h1M5 12h1M8 12h1M11 12h1M14 12h1",
  plus: "M10 4v12M4 10h12",
};

export function Icon({ name, size = 18 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

export type MenuItem = { label: string; onClick: () => void; hint?: string; disabled?: boolean } | "sep";

/** Button + dropdown. Closes on outside click, Escape, or choosing an item. */
export function Menu({ label, items, className = "", align = "start" }: {
  label: ReactNode; items: MenuItem[]; className?: string; align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className={`menu ${className}`} ref={ref}>
      <button className={`menu-btn${open ? " open" : ""}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {label}
      </button>
      {open && (
        <div className={`menu-pop ${align}`} role="menu">
          {items.map((it, i) => it === "sep" ? <hr key={i} /> : (
            <button key={i} role="menuitem" disabled={it.disabled} onClick={() => { setOpen(false); it.onClick(); }}>
              <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export type Stage = "draft" | "check" | "simulate" | "build";
export const STAGES: Stage[] = ["draft", "check", "simulate", "build"];

export type StageBadge = { text: string; tone: "good" | "bad" | "warn" | "neutral" } | null;

export function StageRail({ stage, onStage, t, badges, extra }: {
  stage: Stage; onStage: (s: Stage) => void; t: Strings; badges: Partial<Record<Stage, StageBadge>>; extra?: ReactNode;
}) {
  const name: Record<Stage, string> = { draft: t.stageDraft, check: t.stageCheck, simulate: t.stageSimulate, build: t.stageBuild };
  return (
    <nav className="stages" aria-label="stages">
      {STAGES.map((s, i) => {
        const b = badges[s];
        return (
          <button key={s} className={`stage${stage === s ? " on" : ""}`} aria-current={stage === s ? "step" : undefined}
                  onClick={() => onStage(s)}>
            <span className="n">{i + 1}</span>{name[s]}
            {b && <span className={`badge ${b.tone}`}>{b.text}</span>}
          </button>
        );
      })}
      <div className="spacer" />
      {extra}
    </nav>
  );
}
