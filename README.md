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
