"""Breadboard connectivity (backend/breadboard.py) must agree exactly with the editor's
implementation (frontend/src/breadboard.ts): same issues, refs and holes for every case
in tests/fixtures/breadboard_cases.json, which the frontend tests generate.
Roadmap weeks 9-10 exit gate: connectivity comparison."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend import breadboard as bbm
from backend.main import app
from backend.netlist import Circuit

CASES = json.loads((Path(__file__).parent / "fixtures" / "breadboard_cases.json").read_text())
client = TestClient(app)


def _run(case):
    r = bbm.compare_circuit(Circuit.model_validate(case["circuit"]), bbm.Breadboard.model_validate(case["breadboard"]))
    return {"match": r.match, "complete": r.complete, "placed": r.placed, "total": r.total,
            "issues": [{"severity": i.severity, "code": i.code, "refs": i.refs, "holes": i.holes} for i in r.issues]}


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_same_result_as_editor(case):
    assert _run(case) == case["expected"]


def test_fixture_covers_the_exit_gate():
    names = {c["name"] for c in CASES}
    assert {"rc ok", "rlc ok", "pwm ok", "divider ok"} <= names
    codes = {i["code"] for c in CASES for i in c["expected"]["issues"]}
    assert codes == set(bbm.CODE_ORDER), "every issue code must be exercised"


def test_board_sizes_and_split_rails():
    assert len(bbm.board_holes("bb830", False)) == 830
    assert len(bbm.board_holes("bb400", False)) == 400
    assert len(bbm.board_holes("bb170", False)) == 170
    cont, split = bbm.board_holes("bb830", False), bbm.board_holes("bb830", True)
    assert cont["T+1"][0] == cont["T+50"][0]
    assert split["T+25"][0] != split["T+26"][0] and split["T+26"][0] == split["T+50"][0]
    assert bbm.board_holes("bb400", True)["B-1"][0] == bbm.board_holes("bb400", True)["B-25"][0]


def test_breadboard_schema_rejects_junk():
    good = CASES[0]["breadboard"]
    bbm.Breadboard.model_validate(good)
    for bad in ({**good, "board": "bb9000"},
                {**good, "parts": [{"id": "R1", "holes": ["c10"]}]},
                {**good, "parts": [{"id": "R1", "holes": ["c10", "x99; .include /etc/passwd"]}]},
                {**good, "wires": [{"id": "j1", "a": "a1", "b": "a2", "color": "purple"}]},
                {**good, "parts": [{"id": "R1", "holes": ["a1", "a2"]}, {"id": "R1", "holes": ["b1", "b2"]}]},
                {**good, "extra": 1}):
        with pytest.raises(ValidationError):
            bbm.Breadboard.model_validate(bad)


def test_api_compare():
    case = next(c for c in CASES if c["name"] == "rc far ground, unknown")
    r = client.post("/breadboard/compare", json={"circuit": case["circuit"], "breadboard": case["breadboard"]})
    assert r.status_code == 200
    body = r.json()
    assert body["match"] is False and body["rail_model"] == "either"
    assert [i["code"] for i in body["issues"]] == ["ambiguous_rail", "open"]
    assert "full length" in body["issues"][0]["message"]
    ok = next(c for c in CASES if c["name"] == "rlc ok")
    body = client.post("/breadboard/compare", json={"circuit": ok["circuit"], "breadboard": ok["breadboard"]}).json()
    assert body["match"] is True and body["pin_holes"]["C1.2"] == "e25"
    assert client.post("/breadboard/compare", json={"circuit": ok["circuit"], "breadboard": {"board": "x"}}).status_code == 422
    assert set(client.get("/breadboard/boards").json()) == {"bb830", "bb400", "bb170"}


def test_mcp_tool():
    from backend.mcp_server import compare_breadboard
    case = next(c for c in CASES if c["name"] == "rc supply reversed")
    out = compare_breadboard(case["circuit"], case["breadboard"])
    assert out["match"] is False and out["issues"][0]["code"] == "reversed"
