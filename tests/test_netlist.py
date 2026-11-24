"""Schema validation, ERC, and netlist-injection safety (no ngspice needed)."""
import json
from pathlib import Path
import pytest
from pydantic import ValidationError
from backend.netlist import Circuit, erc, to_spice


def circuit(components, **kw):
    return Circuit.model_validate({"components": components, "analysis": {"type": "op"}, **kw})


def codes(c): return {i.code for i in erc(c) if i.severity == "error"}


GOOD = [{"type": "vsource", "id": "V1", "nodes": ["in", "gnd"], "dc": 5},
        {"type": "resistor", "id": "R1", "nodes": ["in", "out"], "resistance": 1e3},
        {"type": "resistor", "id": "R2", "nodes": ["out", "0"], "resistance": 1e3}]


def test_good_circuit_clean_and_gnd_alias():
    c = circuit(GOOD)
    assert erc(c) == []
    assert "V_V1 in 0 DC 5" in to_spice(c)


def test_erc_no_ground():
    c = circuit([{"type": "vsource", "id": "V1", "nodes": ["a", "b"], "dc": 1},
                 {"type": "resistor", "id": "R1", "nodes": ["a", "b"], "resistance": 1}])
    assert "no_ground" in codes(c)


def test_erc_open_net():
    c = circuit(GOOD + [{"type": "resistor", "id": "R3", "nodes": ["out", "dangling"], "resistance": 1}])
    assert "open_net" in codes(c)


def test_erc_no_dc_path_floating_cap_node():
    c = circuit(GOOD + [{"type": "capacitor", "id": "C1", "nodes": ["out", "x"], "capacitance": 1e-6},
                        {"type": "capacitor", "id": "C2", "nodes": ["x", "0"], "capacitance": 1e-6}])
    assert codes(c) == {"no_dc_path"}


def test_erc_shorted_source_and_vsource_loop():
    c = circuit([{"type": "vsource", "id": "V1", "nodes": ["a", "0"], "dc": 1},
                 {"type": "vsource", "id": "V2", "nodes": ["a", "0"], "dc": 2},
                 {"type": "vsource", "id": "V3", "nodes": ["0", "0"], "dc": 2},
                 {"type": "resistor", "id": "R1", "nodes": ["a", "0"], "resistance": 1}])
    assert {"vsource_loop", "shorted_source"} <= codes(c)


@pytest.mark.parametrize("bad", [
    {"id": "R1\n.include /etc/passwd"},
    {"id": "R1 0 0 1\n.control\nshell rm -rf ~"},
    {"nodes": ["in", "out;x"]},
    {"nodes": ["../../etc", "0"]},
    {"resistance": 0},
    {"resistance": float("nan")},
    {"resistance": "1k"},
    {"extra_field": 1},
])
def test_schema_rejects_unsafe_or_invalid(bad):
    comp = {"type": "resistor", "id": "R9", "nodes": ["out", "0"], "resistance": 1.0, **bad}
    with pytest.raises(ValidationError):
        circuit(GOOD + [comp])


def test_duplicate_ids_case_insensitive():
    with pytest.raises(ValidationError, match="duplicate"):
        circuit(GOOD + [{"type": "resistor", "id": "r1", "nodes": ["out", "0"], "resistance": 1}])


def test_node_names_case_insensitive():
    c = circuit(GOOD[:2] + [{"type": "resistor", "id": "R2", "nodes": ["OUT", "0"], "resistance": 1}])
    assert erc(c) == []


def test_probe_validation():
    with pytest.raises(ValidationError):
        circuit(GOOD, probes=[{"kind": "v", "node": "nope"}])
    with pytest.raises(ValidationError):
        circuit(GOOD, probes=[{"kind": "i", "component": "R1"}])


def test_tran_point_budget():
    with pytest.raises(ValidationError):
        Circuit.model_validate({"components": GOOD, "analysis": {"type": "tran", "step": 1e-12, "stop": 1}})


def test_committed_json_schema_is_current():
    path = Path(__file__).resolve().parents[1] / "schemas" / "circuit.v1.json"
    assert json.loads(path.read_text()) == Circuit.model_json_schema(), \
        "run: python scripts/export_schema.py"


def _tran(pulse, step=1e-5, stop=5e-3):
    return Circuit.model_validate({"analysis": {"type": "tran", "step": step, "stop": stop}, "components": [
        {"type": "vsource", "id": "V1", "nodes": ["in", "0"], "pulse": {"v1": 0, "v2": 5, **pulse}},
        {"type": "resistor", "id": "R1", "nodes": ["in", "0"], "resistance": 1e3}]})


def test_erc_tran_warnings():
    warn = lambda c: {i.code for i in erc(c) if i.severity == "warning"}
    assert warn(_tran({})) == set()                                   # single step: fine
    assert warn(_tran({"delay": 1e-2})) == {"source_inactive"}
    assert warn(_tran({"width": 2e-5, "period": 1e-4})) == {"undersampled_source"}
    assert warn(_tran({"width": 2.5e-4, "period": 1e-3}, step=1e-6)) == set()
