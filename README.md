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
