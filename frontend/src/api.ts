// Backend client. In dev, Vite proxies /api -> http://127.0.0.1:8000 (vite.config.ts).
import type { CircuitV1 } from "./model";

// Relative, so the editor also works when hosted under a sub-path (e.g. /circuitforge/).
const BASE = "api";

export interface ErcIssue { severity: "error" | "warning"; code: string; message: string; refs: string[] }
export interface SimJob {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  error?: string | null;
  analysis?: "op" | "tran";
  values?: Record<string, number>;
  metadata?: Record<string, unknown>;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(BASE + path, { headers: { "content-type": "application/json" }, ...init });
  } catch {
    throw new Error("backend unreachable — is uvicorn running on 127.0.0.1:8000?");
  }
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const detail = body?.detail;
    if (r.status === 400 && detail?.issues) {
      const err = new Error(detail.message) as Error & { issues?: ErcIssue[] };
      err.issues = detail.issues;
      throw err;
    }
    if (r.status === 422 && Array.isArray(detail)) {
      throw new Error("schema: " + detail.map((d: any) => `${d.loc?.slice(1).join(".")}: ${d.msg}`).join("; "));
    }
    throw new Error(typeof detail === "string" ? detail : `HTTP ${r.status}`);
  }
  return body as T;
}

export const validate = (c: CircuitV1) =>
  call<{ valid: boolean; issues: ErcIssue[]; spice_netlist: string | null }>("/circuits/validate",
    { method: "POST", body: JSON.stringify(c) });

export async function simulate(c: CircuitV1, signal?: AbortSignal): Promise<{ job: SimJob; traces?: Record<string, number[]> }> {
  const { id } = await call<{ id: string }>("/simulations", { method: "POST", body: JSON.stringify(c) });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("cancelled");
    const job = await call<SimJob>(`/simulations/${id}`);
    if (job.status === "failed") throw new Error(job.error ?? "simulation failed");
    if (job.status === "succeeded") {
      if (job.analysis === "tran") {
        const { traces } = await call<{ traces: Record<string, number[]> }>(`/simulations/${id}/traces`);
        return { job, traces };
      }
      return { job };
    }
    await new Promise((res) => setTimeout(res, 150));
  }
  throw new Error("simulation timed out");
}

// ---------------------------------------------------------------- projects

export interface Project { id: string; name: string; created_at: string; latest_version: number | null }
export interface VersionSummary {
  project_id: string; number: number; parent: number | null; message: string; created_at: string;
  content_sha256: string; netlist_sha256: string | null; unchanged?: boolean; warning?: string;
}
export interface Version extends VersionSummary { schematic: unknown; circuit: unknown }

/** Thrown when saving on top of a version that is no longer the latest. */
export class VersionConflict extends Error {
  constructor(public latest: number | null) { super(`project has a newer version (v${latest})`); }
}

export const listProjects = () => call<Project[]>("/projects");
export const createProject = (name: string) =>
  call<Project>("/projects", { method: "POST", body: JSON.stringify({ name }) });
export const listVersions = (pid: string) => call<VersionSummary[]>(`/projects/${pid}/versions`);
export const getVersion = (pid: string, n: number) => call<Version>(`/projects/${pid}/versions/${n}`);

export async function saveVersion(pid: string, body: { parent: number | null; message: string; schematic: unknown; circuit: unknown }) {
  const r = await fetch(`${BASE}/projects/${pid}/versions`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    .catch(() => { throw new Error("backend unreachable — is uvicorn running on 127.0.0.1:8000?"); });
  const data = await r.json().catch(() => null);
  if (r.status === 409) throw new VersionConflict(data?.detail?.latest_version ?? null);
  if (!r.ok) throw new Error(typeof data?.detail === "string" ? data.detail : `HTTP ${r.status}`);
  return data as VersionSummary;
}
