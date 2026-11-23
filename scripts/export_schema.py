"""Write the versioned circuit JSON Schema to schemas/circuit.v1.json."""
import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from backend.netlist import Circuit  # noqa: E402

out = root / "schemas" / "circuit.v1.json"
out.write_text(json.dumps(Circuit.model_json_schema(), indent=2) + "\n")
print(f"wrote {out}")
