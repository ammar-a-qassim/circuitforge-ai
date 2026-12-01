"""Breadboard hole connectivity and comparison with the canonical circuit.

Python twin of frontend/src/breadboard.ts: same board definitions
(schemas/breadboards.v1.json), same rules, same issues. The two are held equal by
tests/fixtures/breadboard_cases.json (written by the frontend tests, checked by
tests/test_breadboard.py). The breadboard never defines nets; it is checked
against the schematic's netlist (docs/02 single canonical netlist, docs/04 caveats).
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend import parts as catalog
from backend.netlist import Circuit

SPEC = json.loads((Path(__file__).resolve().parent.parent / "schemas" / "breadboards.v1.json").read_text())
BOARDS: dict = SPEC["boards"]
ROWS = "abcdefghij"
HOLE_PATTERN = r"^([a-j][1-9][0-9]?|[TB][+-][1-9][0-9]?)$"

Hole = Annotated[str, Field(pattern=HOLE_PATTERN)]
WireColor = Literal["red", "black", "blue", "yellow", "green", "orange", "white"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BbPart(_Strict):
    id: Annotated[str, Field(min_length=1, max_length=32)]
    holes: list[Hole] = Field(min_length=2, max_length=64)  # one per physical lead, catalog footprint order


class BbWire(_Strict):
    id: Annotated[str, Field(min_length=1, max_length=32)]
    a: Hole
    b: Hole
    color: WireColor  # visual only; never used for connectivity


class Breadboard(_Strict):
    board: Literal["bb830", "bb400", "bb170"]
    rails: Literal["continuous", "split", "unknown"] = "continuous"
    parts: list[BbPart] = Field(default_factory=list, max_length=500)
    wires: list[BbWire] = Field(default_factory=list, max_length=2000)

    @model_validator(mode="after")
    def _unique(self):
        for kind, ids in (("part", [p.id for p in self.parts]), ("wire", [w.id for w in self.wires])):
            if len(ids) != len(set(ids)):
                raise ValueError(f"duplicate {kind} id on the breadboard")
        return self


@lru_cache(maxsize=None)
def board_holes(board: str, split: bool) -> dict[str, tuple[str, bool]]:
    """hole id -> (strip id, is_rail_hole). A strip is a set of internally connected holes."""
    s = BOARDS[board]
    holes: dict[str, tuple[str, bool]] = {}
    for c in range(1, s["columns"] + 1):
        for r in ROWS:
            holes[f"{r}{c}"] = (f"{c}{'a-e' if r <= 'e' else 'f-j'}", False)
    halves = split and s["rail_split"] == "optional" and s["split_after"] is not None
    for rail in s["rails"]:
        for k in range(1, s["rail_holes"] + 1):
            strip = f"{rail}{'L' if k <= s['split_after'] else 'R'}" if halves else rail
            holes[f"{rail}{k}"] = (strip, True)
    return holes


def rails_may_be_split(board: str) -> bool:
    return BOARDS[board]["rail_split"] == "optional"


class _DSU:
    def __init__(self):
        self.p: dict[str, str] = {}

    def find(self, x: str) -> str:
        self.p.setdefault(x, x)
        r = x
        while self.p[r] != r:
            r = self.p[r]
        while x != r:
            self.p[x], x = r, self.p[x]
        return r

    def union(self, a: str, b: str):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            lo, hi = min(ra, rb), max(ra, rb)
            self.p[hi] = lo


@dataclass
class SchPart:
    id: str
    kind: str
    polar: bool          # two distinct pins (+/−, A/K): checked for being reversed
    swappable: bool      # two-pin non-polar: either orientation is right
    nets: tuple[str, ...]
    lead_pins: tuple[int, ...]  # physical lead -> pin index


def parts_from_circuit(c: Circuit) -> list[SchPart]:
    """Node names are already normalised by the Circuit model (lowercase, gnd -> 0)."""
    out = []
    for x in c.components:
        s = catalog.spec(x.type)
        two = len(s["pins"]) == 2
        out.append(SchPart(x.id, x.type, two and s["polar"], two and not s["polar"], tuple(x.nodes),
                           tuple(s.get("lead_pins", range(len(s["pins"]))))))
    return out


def internal_groups(sch: list[SchPart], bb: Breadboard, split: bool) -> list[list[str]]:
    """Holes joined inside a part: the legs of one pin (only for correctly placed parts)."""
    holes = board_holes(bb.board, split)
    by_id = {p.id: p for p in sch}
    groups = []
    for bp in bb.parts:
        sp = by_id.get(bp.id)
        if sp is None or len(bp.holes) != len(sp.lead_pins) or any(h not in holes for h in bp.holes):
            continue
        for pin in range(len(sp.nets)):
            g = [h for h, lp in zip(bp.holes, sp.lead_pins) if lp == pin]
            if len(g) > 1:
                groups.append(g)
    return groups


@dataclass
class Issue:
    severity: Literal["error", "warning"]
    code: str
    message: str
    refs: list[str]
    holes: list[str]

    def key(self) -> str:
        return f"{self.code}|{','.join(self.refs)}|{','.join(self.holes)}"


@dataclass
class Result:
    match: bool
    complete: bool
    placed: int
    total: int
    issues: list[Issue]
    pin_holes: dict[str, str] = field(default_factory=dict)
    rail_model: str = "either"

    def as_dict(self) -> dict:
        return {"match": self.match, "complete": self.complete, "placed": self.placed, "total": self.total,
                "issues": [i.__dict__ for i in self.issues], "pin_holes": self.pin_holes,
                "rail_model": self.rail_model}


CODE_ORDER = ["ambiguous_rail", "bad_hole", "hole_conflict", "extra_part", "lead_count", "reversed",
              "shorted_part", "short", "open", "unplaced"]


def _sort_issues(issues: list[Issue]) -> list[Issue]:
    return sorted(issues, key=lambda i: (i.severity != "error", CODE_ORDER.index(i.code), ",".join(i.refs)))


def _compare_once(sch: list[SchPart], bb: Breadboard, split: bool) -> Result:
    holes = board_holes(bb.board, split)
    title = BOARDS[bb.board]["title"]
    dsu = _DSU()
    for w in bb.wires:
        if w.a in holes and w.b in holes:
            dsu.union(holes[w.a][0], holes[w.b][0])
    for g in internal_groups(sch, bb, split):
        for h in g[1:]:
            dsu.union(holes[g[0]][0], holes[h][0])

    def node_of(h: str) -> str:
        return dsu.find(holes[h][0])

    issues: list[Issue] = []
    by_id = {p.id: p for p in sch}
    occupants: dict[str, list[str]] = {}

    def check_holes(owner: str, hs) -> bool:
        bad = sorted(h for h in hs if h not in holes)
        if bad:
            issues.append(Issue("error", "bad_hole",
                                f"{owner} uses {'holes' if len(bad) > 1 else 'hole'} {', '.join(bad)}, "
                                f"not on the {title} board", [owner], bad))
        return not bad

    placed_ids: set[str] = set()
    for p in bb.parts:
        sp = by_id.get(p.id)
        if sp is None:
            issues.append(Issue("error", "extra_part", f"{p.id} is on the breadboard but not in the schematic",
                                [p.id], sorted(p.holes)))
        ok = check_holes(p.id, p.holes)
        for i, h in enumerate(p.holes):
            if h in holes:
                occupants.setdefault(h, []).append(f"{p.id}.{i + 1}")
        if sp is not None and len(p.holes) != len(sp.lead_pins):
            issues.append(Issue("error", "lead_count",
                                f"{p.id} has {len(sp.lead_pins)} leads but the breadboard gives it {len(p.holes)} "
                                f"holes; place it again", [p.id], sorted(p.holes)))
            continue
        if ok and sp is not None:
            placed_ids.add(p.id)
    for w in bb.wires:
        check_holes(w.id, (w.a, w.b))
        for h in (w.a, w.b):
            if h in holes:
                occupants.setdefault(h, []).append(w.id)
    for h in sorted(occupants):
        who = sorted(occupants[h])
        if len(who) > 1:
            issues.append(Issue("error", "hole_conflict",
                                f"hole {h} holds {' and '.join(who)}; only one lead fits in a hole", who, [h]))

    bb_ids = {p.id for p in bb.parts}
    for p in sch:
        if p.id not in bb_ids:
            issues.append(Issue("warning", "unplaced", f"{p.id} is not on the breadboard yet", [p.id], []))
    placed = sorted((p for p in sch if p.id in placed_ids), key=lambda p: p.id)
    bb_holes = {p.id: p.holes for p in bb.parts}

    def pin_hole(p: SchPart, pin: int, s: int) -> str:
        """hole of (the first leg of) a pin; swappable parts turned round when s = 1"""
        return bb_holes[p.id][p.lead_pins.index(pin ^ s if p.swappable else pin)]

    def pin_node(p: SchPart, pin: int, s: int) -> str:
        return node_of(pin_hole(p, pin, s))

    # orientation of non-polar parts (see breadboard.ts for the reasoning)
    parts_on_net: dict[str, list[SchPart]] = {}
    for p in placed:
        for n in dict.fromkeys(p.nets):
            parts_on_net.setdefault(n, []).append(p)

    def run_component(comp: list[SchPart], seed_swap: int):
        phi: dict[str, str] = {}
        sw: dict[str, int] = {}

        def assign(p: SchPart, s: int):
            sw[p.id] = s
            for i, n in enumerate(p.nets):
                phi.setdefault(n, pin_node(p, i, s))

        for p in comp:
            if not p.swappable:
                assign(p, 0)
        while True:
            todo = [p for p in comp if p.id not in sw]
            if not todo:
                break
            p = next((x for x in todo if any(n in phi for n in x.nets)), None)
            if p is None:
                assign(todo[0], seed_swap)
                continue

            def score(s: int) -> int:
                return sum(1 for i, n in enumerate(p.nets) if phi.get(n) == pin_node(p, i, s))

            assign(p, 1 if score(1) > score(0) else 0)
        net_nodes: dict[str, set] = {}
        node_nets: dict[str, set] = {}
        for p in comp:
            for i, n in enumerate(p.nets):
                node = pin_node(p, i, sw[p.id])
                net_nodes.setdefault(n, set()).add(node)
                node_nets.setdefault(node, set()).add(n)
        cost = sum(len(s) - 1 for s in [*net_nodes.values(), *node_nets.values()])
        return sw, cost

    swap: dict[str, int] = {}
    done: set[str] = set()
    for start in placed:
        if start.id in done:
            continue
        comp, stack = [], [start]
        done.add(start.id)
        while stack:
            p = stack.pop()
            comp.append(p)
            for n in p.nets:
                for o in parts_on_net.get(n, []):
                    if o.id not in done:
                        done.add(o.id)
                        stack.append(o)
        comp.sort(key=lambda p: p.id)
        runs = [run_component(comp, 0)] if any(not p.swappable for p in comp) else [run_component(comp, 0), run_component(comp, 1)]
        best = runs[0]
        for r in runs[1:]:
            if r[1] < best[1]:
                best = r
        swap.update(best[0])

    pins = []  # (ref, part, net, hole, node)
    pin_holes: dict[str, str] = {}
    for p in placed:
        for i, net in enumerate(p.nets):
            hole = pin_hole(p, i, swap[p.id])
            ref = f"{p.id}.{i + 1}"
            pin_holes[ref] = hole
            pins.append((ref, p, net, hole, node_of(hole)))

    for p in placed:
        if len(p.nets) != 2:
            continue  # multi-pin parts: wrong strips show up as short / open
        n0, n1 = pin_node(p, 0, 0), pin_node(p, 1, 0)
        hs = bb_holes[p.id]
        if n0 == n1 and p.nets[0] != p.nets[1]:
            issues.append(Issue("error", "shorted_part",
                                f"both leads of {p.id} ({', '.join(hs)}) are in connected holes, so it is shorted "
                                f"out; put its leads in different strips", [p.id], sorted(hs)))
        if p.polar and n0 != n1:
            def others(net):
                return {x[4] for x in pins if x[1] is not p and x[2] == net}
            o0, o1 = others(p.nets[0]), others(p.nets[1])
            if o0 and o1 and n1 in o0 and n0 not in o0 and n0 in o1 and n1 not in o1:
                names = catalog.spec(p.kind)["pins"]
                issues.append(Issue("error", "reversed",
                                    f"{p.id} is inserted the wrong way round: its {names[0]} lead "
                                    f"({pin_hole(p, 0, 0)}) must go where its {names[1]} lead is", [p.id], sorted(hs)))

    for net in sorted({x[2] for x in pins}):
        on_net = [x for x in pins if x[2] == net]
        by_node: dict[str, list] = {}
        for x in on_net:
            by_node.setdefault(x[4], []).append(x)
        if len(by_node) > 1:
            pieces = sorted((sorted(x[0] for x in ps) for ps in by_node.values()), key=lambda a: a[0])
            issues.append(Issue("error", "open",
                                f'net "{net}" is broken on the breadboard into {len(by_node)} parts: '
                                + " · ".join("{" + ", ".join(x) + "}" for x in pieces),
                                [net, *sorted(x[0] for x in on_net)], sorted(x[3] for x in on_net)))
    nodes: dict[str, list] = {}
    for x in pins:
        nodes.setdefault(x[4], []).append(x)
    for ps in nodes.values():
        nets = sorted({x[2] for x in ps})
        if len(nets) > 1:
            refs = sorted(x[0] for x in ps)
            issues.append(Issue("error", "short",
                                "the breadboard connects nets " + " and ".join(f'"{n}"' for n in nets)
                                + f" ({', '.join(refs)})", [*nets, *refs], sorted(x[3] for x in ps)))

    issues = _sort_issues(issues)
    return Result(match=not issues, complete=not any(i.code == "unplaced" for i in issues), placed=len(placed),
                  total=len(sch), issues=issues, pin_holes=pin_holes,
                  rail_model=("split" if split else "continuous") if rails_may_be_split(bb.board) else "either")


def compare(sch: list[SchPart], bb: Breadboard) -> Result:
    """Compare breadboard connectivity with the schematic's nets."""
    if not rails_may_be_split(bb.board):
        return _compare_once(sch, bb, False)
    if bb.rails != "unknown":
        return _compare_once(sch, bb, bb.rails == "split")
    cont, split = _compare_once(sch, bb, False), _compare_once(sch, bb, True)
    if [i.key() for i in cont.issues] == [i.key() for i in split.issues]:
        cont.rail_model = "either"
        return cont
    seen: set[str] = set()
    merged = []
    for i in [*cont.issues, *split.issues]:
        if i.key() not in seen:
            seen.add(i.key())
            merged.append(i)
    used = {h for p in bb.parts for h in p.holes} | {h for w in bb.wires for h in (w.a, w.b)}
    rail_holes = sorted(h for h in used if board_holes(bb.board, False).get(h, ("", False))[1])
    if cont.match:
        msg = ("this layout matches the schematic only if the power rails run the full length of the board. "
               "Check your board (split rails have a gap in the red/blue line in the middle) and set the rail mode")
    elif split.match:
        msg = ("this layout matches the schematic only if the power rails are split in the middle. "
               "Check your board and set the rail mode")
    else:
        msg = ("the result depends on whether this board's power rails are split in the middle. "
               "Check your board and set the rail mode")
    merged.append(Issue("error", "ambiguous_rail", msg, [], rail_holes))
    split.match = False
    split.issues = _sort_issues(merged)
    split.rail_model = "either"
    return split


def compare_circuit(circuit: Circuit, bb: Breadboard) -> Result:
    return compare(parts_from_circuit(circuit), bb)
