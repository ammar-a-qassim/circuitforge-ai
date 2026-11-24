import { useEffect, useState } from "react";
import * as api from "./api";
import { CircuitV1, SchematicDoc, parseDoc } from "./model";

/** Link between the open schematic and a backend project.
 * base = latest version known when we last loaded/saved (sent as `parent` on save);
 * viewing = the version currently loaded in the editor. */
export interface ProjectLink { id: string; name: string; base: number | null; viewing: number | null }

const short = (h: string | null) => (h ? h.slice(0, 8) : "—");
const when = (iso: string) => new Date(iso).toLocaleString();

export function ProjectPanel({ link, dirty, doc, circuit, onLinked, onLoad, onUnlink }: {
  link: ProjectLink | null;
  dirty: boolean;
  doc: SchematicDoc;
  circuit: CircuitV1 | null;
  /** after a successful save: link + the exact doc that was saved */
  onLinked: (link: ProjectLink, saved: SchematicDoc) => void;
  onLoad: (doc: SchematicDoc, link: ProjectLink) => void;
  onUnlink: () => void;
}) {
  const [versions, setVersions] = useState<api.VersionSummary[]>([]);
  const [projects, setProjects] = useState<api.Project[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<number | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const refresh = async (pid = link?.id) => {
    if (!pid) { setVersions([]); return; }
    try { setVersions(await api.listVersions(pid)); setError(null); }
    catch (e) { setError((e as Error).message); }
  };
  useEffect(() => { refresh(); setConflict(null); }, [link?.id]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null); setInfo(null);
    try { await fn(); } catch (e) {
      if (e instanceof api.VersionConflict) setConflict(e.latest);
      else setError((e as Error).message);
    } finally { setBusy(false); }
  };

  const save = (target: ProjectLink) => run(async () => {
    const v = await api.saveVersion(target.id, { parent: target.base, message: message.trim(), schematic: doc, circuit });
    let msg = v.unchanged ? `no changes since v${v.number}` : `saved v${v.number}`;
    if (v.warning) msg += ` (${v.warning})`;
    if (!v.unchanged && circuit === null) msg += " — schematic has editor issues, so no netlist was stored";
    setInfo(msg);
    setMessage(""); setConflict(null);
    onLinked({ ...target, base: v.number, viewing: v.number }, doc);
    await refresh(target.id);
  });

  const createAndSave = () => run(async () => {
    const p = await api.createProject(doc.name.trim() || "untitled");
    await save({ id: p.id, name: p.name, base: null, viewing: null });
  });

  const load = (pid: string, name: string, n: number, latest: number) => run(async () => {
    if (dirty && !confirm("Discard unsaved changes in the editor?")) return;
    const v = await api.getVersion(pid, n);
    const loaded = parseDoc(JSON.stringify(v.schematic));
    onLoad(loaded, { id: pid, name, base: latest, viewing: n });
    setConflict(null);
    await refresh(pid);
  });

  const latest = versions[0]?.number ?? null;

  if (!link) {
    return (
      <div className="panel">
        <h3>project</h3>
        <p className="muted">Not saved to a project — only autosaved in this browser.</p>
        <div className="buttons">
          <button className="primary" disabled={busy} onClick={createAndSave}>Create project</button>
          <button disabled={busy} onClick={() => run(async () => setProjects(await api.listProjects()))}>Open project…</button>
        </div>
        {projects && (projects.length === 0 ? <p className="muted">No projects yet.</p> : (
          <ul className="versions">
            {projects.map((p) => (
              <li key={p.id}>
                <span><b>{p.name}</b> <span className="muted">· {p.latest_version ? `v${p.latest_version}` : "empty"} · {when(p.created_at)}</span></span>
                {p.latest_version && <button disabled={busy}
                  onClick={() => { load(p.id, p.name, p.latest_version!, p.latest_version!); setProjects(null); }}>open</button>}
              </li>
            ))}
          </ul>
        ))}
        {error && <div className="issue error">{error}</div>}
      </div>
    );
  }

  const viewingOld = link.viewing !== null && latest !== null && link.viewing !== latest;
  return (
    <div className="panel">
      <h3>project</h3>
      <div className="proj-head">
        <b>{link.name}</b>
        <span className="muted"> · {link.viewing ? `v${link.viewing}` : "no versions"}{viewingOld ? ` (latest v${latest})` : ""}</span>
        {dirty && <span className="dirty"> ● unsaved changes</span>}
        <span className="spacer" />
        <button onClick={() => { if (!dirty || confirm("Unlink and keep editing locally?")) onUnlink(); }}>Unlink</button>
      </div>
      <div className="buttons">
        <input className="msg" placeholder={viewingOld ? `restore v${link.viewing}…` : "version message"} value={message}
               maxLength={500} onChange={(e) => setMessage(e.target.value)}
               onKeyDown={(e) => { if (e.key === "Enter") save(link); }} />
        <button className="primary" disabled={busy} onClick={() => save(link)}>Save version</button>
      </div>
      {conflict !== null && (
        <div className="issue warning">
          Someone saved v{conflict} after you loaded this project. Your edits were not saved.{" "}
          <button onClick={() => load(link.id, link.name, conflict, conflict)}>Load v{conflict} (discard mine)</button>{" "}
          <button onClick={() => save({ ...link, base: conflict })}>Save mine on top</button>
        </div>
      )}
      {info && <div className="notice" onClick={() => setInfo(null)}>{info}</div>}
      {error && <div className="issue error">{error}</div>}
      <ul className="versions">
        {versions.map((v) => (
          <li key={v.number} className={v.number === link.viewing ? "current" : ""}>
            <span>
              <b>v{v.number}</b> {v.message || <i className="muted">no message</i>}
              <span className="muted mono" title={`schematic sha256 ${v.content_sha256}\nnetlist sha256 ${v.netlist_sha256 ?? "—"}`}>
                {" "}· {when(v.created_at)} · #{short(v.content_sha256)} · netlist #{short(v.netlist_sha256)}
              </span>
            </span>
            {v.number !== link.viewing && <button disabled={busy} onClick={() => load(link.id, link.name, v.number, latest!)}>load</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}
