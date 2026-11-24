# CircuitForge runnable starter — intentionally limited
Requires Ubuntu, Python 3.11+ recommended, `ngspice` for optional demo. Commands from this directory:
```bash
bash scripts/bootstrap_ubuntu.sh
source .venv/bin/activate
uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
# separate terminal:
curl http://127.0.0.1:8000/health
python scripts/demo_ngspice.py
python -m backend.mcp_server
```
For Claude Desktop local stdio, configure executable as `/absolute/path/to/starter/.venv/bin/python` and args `-m`, `backend.mcp_server`; set cwd to starter if client supports it, otherwise use wrapper script with `cd`. Configuration format differs by client/version. NEVER expose this POC API publicly: it has no authentication or sandboxing.

## Circuit JSON v1 + simulation jobs (roadmap weeks 3–4)
Circuits are described in a versioned JSON schema (`schemas/circuit.v1.json`, source `backend/netlist.py`;
regenerate with `python scripts/export_schema.py`). Elements: resistor, capacitor, inductor, vsource, isource
(DC or PULSE); analyses: `op`, `tran`. Ground is `0` or `gnd`. Node names and ids are case-insensitive.
SPICE text is generated only from validated fields — raw netlists are never accepted.

ERC errors (block simulation): `no_ground`, `open_net`, `no_dc_path`, `shorted_source`, `vsource_loop`.

```bash
curl -s -X POST localhost:8000/circuits/validate -H 'content-type: application/json' -d @circuit.json
curl -s -X POST localhost:8000/simulations       -H 'content-type: application/json' -d @circuit.json  # 202 {id}
curl -s localhost:8000/simulations/<id>          # status, metadata, op values
curl -s localhost:8000/simulations/<id>/traces   # tran waveforms: time + one array per probe
```
Example `circuit.json`:
```json
{"name": "rc", "analysis": {"type": "tran", "step": 1e-5, "stop": 5e-3},
 "components": [
  {"type": "vsource",   "id": "V1", "nodes": ["in", "0"], "pulse": {"v1": 0, "v2": 5}},
  {"type": "resistor",  "id": "R1", "nodes": ["in", "out"], "resistance": 1000},
  {"type": "capacitor", "id": "C1", "nodes": ["out", "0"], "capacitance": 1e-6}]}
```
The job queue (`backend/jobs.py`) is an in-memory prototype (2 workers, 50 pending max → HTTP 429);
results are lost on restart. Golden tests: `tests/test_golden.py` (10 circuits vs closed-form solutions).

## Schematic editor (roadmap weeks 5–6) — `frontend/`
React + TypeScript + Vite. Requires Node.js 20.19+ / 22.12+ (`sudo apt install -y nodejs npm`).
```bash
bash scripts/dev.sh                           # backend :8000 + editor http://127.0.0.1:5173 ; Ctrl+C stops both
cd frontend
npm test                                      # connectivity / netlist / save-load unit tests
UPDATE_FIXTURES=1 npm test                    # after intentional format changes: refresh tests/fixtures/editor_circuits.json
```
Tools: Select (S), Wire (W), parts 1–7 (R, C, L, V, I, ground, net label). R rotates, Del deletes,
Ctrl+Z / Ctrl+Y undo/redo, Ctrl+S saves. Wires draw as L-shapes; a click on a pin or wire ends the wire,
right-click / Esc cancels. Values accept engineering notation (`4.7k`, `1u`, `10meg`; `M` = mega, `m` = milli).

Connectivity: wire endpoints and pins at the same grid point connect; a point landing on a wire's interior
forms a T-junction (dot shown); crossing wires do NOT connect. Net labels with the same name are one net;
all grounds are node `0`. Unlabelled nets are named `n1, n2, …`.

Save/load: autosaves to browser localStorage; Save downloads `<name>.cfschematic.json`
(format `circuitforge.schematic`, version 1), Open validates and loads it. The schematic file stores view
geometry; the Circuit JSON v1 sent to the backend is derived from it.
Known limit: moving a part does not drag attached wires (no rubber-banding yet).
Contract: `frontend/src/contract.test.ts` writes the editor's example circuits to
`tests/fixtures/editor_circuits.json`; `tests/test_editor_contract.py` checks the backend accepts and
simulates them, so frontend/backend format drift fails a test on one side.

## Projects, live ERC, oscilloscope (roadmap weeks 7–8)
**Project versions** — `backend/projects.py`, SQLite at `data/circuitforge.db` (override with `CF_DB`).
Versions are immutable (SQLite triggers reject UPDATE/DELETE) and content-addressed: each stores the
schematic, its sha256, and the sha256 of the SPICE netlist generated from it. Saving sends `parent` = the
latest version you loaded; if someone saved since, the API answers **409** with `latest_version` and the
editor offers "Load vN" or "Save mine on top". Saving identical content creates no new version.
Loading an old version and saving records a *new* version (history is never rewritten).
```
POST /projects {name}            GET /projects            GET /projects/{id}
POST /projects/{id}/versions {parent, message, schematic, circuit?}
GET  /projects/{id}/versions     GET /projects/{id}/versions/{n}
```
**ERC** runs live in the editor (400 ms after each edit): parts and wires on failing nets turn red; hover
an issue to highlight its net. New transient warnings: `source_inactive`, `undersampled_source`.

**Oscilloscope** (`frontend/src/Scope.tsx`, `measure.ts`): 4 channels with 1-2-5 V/div and offset,
time/div and position, cursors A (click) / B (shift- or right-click) with Δt, 1/Δt and per-channel values.
Measurements over the visible window: min, max, p-p, time-weighted mean and RMS (SPICE steps are
non-uniform), frequency (mid-level crossings, 10 % hysteresis), 10–90 % rise time, overshoot.
Scope setup is saved inside the schematic, so project versions keep instrument settings.

**Exit gate — 3 test circuits** (Examples menu; `tests/test_editor_contract.py` checks them vs theory):
RC step (rise = τ·ln 9), RLC ringing (f_d = 5030.5 Hz, first peak 1 + e^(−απ/ω_d)),
PWM 1 kHz / 25 % into RC (mean 1.25 V, ripple ≈ 94 mV).

**Browser end-to-end test**: `bash scripts/e2e.sh` (needs Google Chrome; uses ports 8001/5174 and a
throwaway database, so it never touches your dev servers or data).

## Breadboard view (roadmap weeks 9–10)
Click the **Breadboard** tab. The breadboard is a second view of the same circuit: it never defines the
netlist, it is *checked against* it, live, after every edit (`frontend/src/breadboard.ts`).

- **Boards** (`schemas/breadboards.v1.json`, shared by frontend and backend): full 830, half 400,
  mini 170. Each column is two 5-hole strips (a–e, f–j) across the centre channel; rails run lengthwise.
- **Split rails**: some full-size boards break each rail in the middle. Choose *continuous*, *split*, or
  *not sure*. With *not sure* the layout is checked both ways; if the answer differs you get
  `ambiguous_rail` and must confirm your board.
- **Editing**: pick a part from "to place" and click two holes; *Jumper* + two holes adds a wire;
  drag a part/wire to move it, drag its end grips to move one lead; Del removes. Hover any hole to see
  every hole it connects to and which schematic net is there.
- **Wire colours are visual only.** R/L/C may go in either way round; voltage/current sources are polar.

**Exit gate — connectivity comparison.** Issues: `open` (a net split into pieces), `short` (two nets
joined), `shorted_part` (both leads in one strip), `reversed` (polar part backwards), `unplaced`,
`extra_part`, `hole_conflict` (two leads in one hole), `bad_hole` (not on this board), `ambiguous_rail`.
`match` = every part placed and no issues. 23 cases (the 4 examples + seeded faults) live in
`tests/fixtures/breadboard_cases.json`; the Python twin (`backend/breadboard.py`) must give the identical
issues, refs and holes for every one (`tests/test_breadboard.py`). Also: `POST /breadboard/compare
{circuit, breadboard}`, `GET /breadboard/boards`, and the MCP tool `compare_breadboard`.
