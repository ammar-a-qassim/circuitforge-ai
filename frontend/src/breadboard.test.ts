import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BbResult, BreadboardDoc, boardHoles, compareBreadboard, connectivity, holesOnNode, parseBreadboard, partsFromCircuit,
} from "./breadboard";
import { EXAMPLES, toCircuit } from "./model";

const sch = (ex: string) => partsFromCircuit(toCircuit(EXAMPLES[ex].make()).circuit);
const bbOf = (ex: string) => structuredClone(EXAMPLES[ex].make().breadboard!);
const codes = (r: BbResult) => r.issues.map((i) => i.code);
const edit = (ex: string, fn: (b: BreadboardDoc) => void) => { const b = bbOf(ex); fn(b); return b; };
const part = (b: BreadboardDoc, id: string) => b.parts.find((p) => p.id === id)!;
const wire = (b: BreadboardDoc, id: string) => b.wires.find((w) => w.id === id)!;

describe("board geometry", () => {
  it("has the right number of tie points", () => {
    expect(boardHoles("bb830", false).size).toBe(830);
    expect(boardHoles("bb400", false).size).toBe(400);
    expect(boardHoles("bb170", false).size).toBe(170);
  });

  it("columns are two 5-hole strips separated by the centre channel", () => {
    const c = connectivity({ board: "bb830", rails: "continuous", parts: [], wires: [] }, false);
    expect(holesOnNode(c, "a12").sort()).toEqual(["a12", "b12", "c12", "d12", "e12"]);
    expect(holesOnNode(c, "f12").sort()).toEqual(["f12", "g12", "h12", "i12", "j12"]);
    expect(c.nodeOf("e12")).not.toBe(c.nodeOf("f12"));
    expect(c.nodeOf("a12")).not.toBe(c.nodeOf("a13"));
    expect(c.nodeOf("z1")).toBeUndefined();
  });

  it("rails are continuous, or two halves when split", () => {
    const bb: BreadboardDoc = { board: "bb830", rails: "continuous", parts: [], wires: [] };
    const cont = connectivity(bb, false), split = connectivity(bb, true);
    expect(holesOnNode(cont, "T+1")).toHaveLength(50);
    expect(cont.nodeOf("T+1")).toBe(cont.nodeOf("T+50"));
    expect(holesOnNode(split, "T+1")).toHaveLength(25);
    expect(split.nodeOf("T+25")).not.toBe(split.nodeOf("T+26"));
    expect(split.nodeOf("T+26")).toBe(split.nodeOf("T+50"));
    // four rails are four separate nodes either way
    expect(new Set(["T+1", "T-1", "B+1", "B-1"].map(cont.nodeOf)).size).toBe(4);
  });

  it("rail holes come in groups of 5 under the terminal columns", () => {
    const h = boardHoles("bb830", false);
    expect([1, 5, 6, 50].map((k) => h.get(`T+${k}`)!.x)).toEqual([3, 7, 9, 61]);
    const half = boardHoles("bb400", true); // split never applies to a half-size board
    expect(new Set([...half.values()].filter((x) => x.id.startsWith("B-")).map((x) => x.strip)).size).toBe(1);
  });

  it("a jumper wire joins two nodes; its colour is irrelevant", () => {
    const bb: BreadboardDoc = { board: "bb830", rails: "continuous", parts: [], wires: [{ id: "j1", a: "a1", b: "j40", color: "red" }] };
    const c = connectivity(bb, false);
    expect(holesOnNode(c, "c1")).toHaveLength(10);
    expect(c.nodeOf("h40")).toBe(c.nodeOf("b1"));
  });
});

describe("comparison with the schematic", () => {
  it.each(["rc", "rlc", "pwm", "divider"])("example %s: breadboard matches its schematic", (ex) => {
    const r = compareBreadboard(sch(ex), bbOf(ex));
    expect(r.issues).toEqual([]);
    expect(r).toMatchObject({ match: true, complete: true });
    expect(r.placed).toBe(r.total);
  });

  it("non-polar parts may be inserted either way round", () => {
    const b = edit("rlc", (b) => { part(b, "C1").holes.reverse(); part(b, "R1").holes.reverse(); part(b, "L1").holes.reverse(); });
    expect(compareBreadboard(sch("rlc"), b).match).toBe(true);
  });

  it("a reversed supply is reported as reversed", () => {
    const r = compareBreadboard(sch("rc"), edit("rc", (b) => part(b, "V1").holes.reverse()));
    expect(r.match).toBe(false);
    expect(codes(r)[0]).toBe("reversed");
    expect(r.issues[0].refs).toEqual(["V1"]);
  });

  it("a part with both leads in one strip is shorted out", () => {
    const r = compareBreadboard(sch("rc"), edit("rc", (b) => { part(b, "R1").holes = ["c10", "e10"]; }));
    expect(codes(r)).toContain("shorted_part");
    expect(codes(r)).toContain("short");
    expect(r.issues.find((i) => i.code === "shorted_part")!.holes).toEqual(["c10", "e10"]);
  });

  it("a missing jumper breaks the ground net", () => {
    const r = compareBreadboard(sch("rc"), edit("rc", (b) => { b.wires = b.wires.filter((w) => w.id !== "j2"); }));
    expect(codes(r)).toEqual(["open"]);
    expect(r.issues[0].refs.slice(0, 1)).toEqual(["0"]);
    expect(r.issues[0].message).toContain("{C1.2}");
  });

  it("a jumper one column off is an open", () => {
    const r = compareBreadboard(sch("rc"), edit("rc", (b) => { wire(b, "j2").a = "a21"; }));
    expect(codes(r)).toEqual(["open"]);
  });

  it("swapping two labelled resistors is detected", () => {
    const r = compareBreadboard(sch("divider"), edit("divider", (b) => {
      const [r1, r2] = [part(b, "R1"), part(b, "R2")];
      [r1.holes, r2.holes] = [r2.holes, r1.holes];
    }));
    expect(r.match).toBe(false);
    expect(codes(r)).toContain("short");
  });

  it("unplaced, extra, off-board and doubled-up holes are reported", () => {
    const r1 = compareBreadboard(sch("rc"), edit("rc", (b) => { b.parts = b.parts.filter((p) => p.id !== "C1"); }));
    expect(r1).toMatchObject({ match: false, complete: false, placed: 2, total: 3 });
    expect(codes(r1)).toContain("unplaced");

    const r2 = compareBreadboard(sch("rc"), edit("rc", (b) => b.parts.push({ id: "R9", holes: ["a40", "a45"] })));
    expect(codes(r2)).toEqual(["extra_part"]);

    const r3 = compareBreadboard(sch("rc"), edit("rc", (b) => { b.board = "bb170"; }));
    expect(codes(r3)).toContain("bad_hole");
    expect(r3.issues.find((i) => i.refs[0] === "V1")!.holes).toEqual(["T+1", "T-1"]);

    const r4 = compareBreadboard(sch("rc"), edit("rc", (b) => { wire(b, "j1").b = "c10"; }));
    expect(codes(r4)[0]).toBe("hole_conflict");
    expect(r4.issues[0]).toMatchObject({ refs: ["R1.1", "j1"], holes: ["c10"] });
  });

  it("split rails: ground on the far half is open when split, fine when continuous", () => {
    const far = edit("rc", (b) => { wire(b, "j2").b = "T-30"; });
    expect(compareBreadboard(sch("rc"), { ...far, rails: "continuous" }).match).toBe(true);
    const split = compareBreadboard(sch("rc"), { ...far, rails: "split" });
    expect(codes(split)).toEqual(["open"]);
    expect(split.railModel).toBe("split");
  });

  it("unknown rails: asks for confirmation only when the answer depends on it", () => {
    const far = edit("rc", (b) => { wire(b, "j2").b = "T-30"; b.rails = "unknown"; });
    const r = compareBreadboard(sch("rc"), far);
    expect(r.match).toBe(false);
    expect(codes(r)).toEqual(["ambiguous_rail", "open"]);
    expect(r.issues[0].message).toContain("only if the power rails run the full length");
    expect(r.issues[0].holes).toEqual(["T+1", "T+5", "T-1", "T-30"]);

    // all on the left half -> same either way -> no question
    expect(compareBreadboard(sch("rc"), { ...bbOf("rc"), rails: "unknown" })).toMatchObject({ match: true, railModel: "either" });
    // a jumper bridging the gap makes the split irrelevant
    far.wires.push({ id: "j3", a: "T-25", b: "T-26", color: "black" });
    expect(compareBreadboard(sch("rc"), far).match).toBe(true);
  });

  it("wire colours never change the result", () => {
    const b = edit("rlc", (b) => b.wires.forEach((w) => { w.color = "yellow"; }));
    expect(compareBreadboard(sch("rlc"), b)).toEqual(compareBreadboard(sch("rlc"), bbOf("rlc")));
  });
});

describe("parseBreadboard", () => {
  it("round-trips the examples and rejects junk", () => {
    expect(parseBreadboard(JSON.parse(JSON.stringify(bbOf("rlc"))))).toEqual(bbOf("rlc"));
    expect(() => parseBreadboard({ ...bbOf("rc"), board: "bb9000" })).toThrow(/unknown board/);
    expect(() => parseBreadboard({ ...bbOf("rc"), parts: [{ id: "R1", holes: ["c10"] }] })).toThrow(/invalid part/);
    expect(() => parseBreadboard({ ...bbOf("rc"), wires: [{ id: "j1", a: "a1", b: "a2", color: "purple" }] })).toThrow(/invalid wire/);
    expect(() => parseBreadboard({ ...bbOf("rc"), parts: [{ id: "R1", holes: ["a1", "a2"] }, { id: "R1", holes: ["b1", "b2"] }] }))
      .toThrow(/placed twice/);
  });
});

// ---- contract: the same cases must give identical issues in backend/breadboard.py
// (tests/test_breadboard.py). Regenerate after intentional changes: UPDATE_FIXTURES=1 npm test

export const FAULT_CASES: [string, string, (b: BreadboardDoc) => void][] = [
  ["rc ok", "rc", () => {}],
  ["rlc ok", "rlc", () => {}],
  ["pwm ok", "pwm", () => {}],
  ["divider ok", "divider", () => {}],
  ["rc on split rails", "rc", (b) => { b.rails = "split"; }],
  ["rlc all parts reversed", "rlc", (b) => b.parts.forEach((p) => { if (p.id !== "V1") p.holes.reverse(); })],
  ["rc supply reversed", "rc", (b) => part(b, "V1").holes.reverse()],
  ["rc R1 in one strip", "rc", (b) => { part(b, "R1").holes = ["c10", "e10"]; }],
  ["rc ground jumper missing", "rc", (b) => { b.wires = b.wires.filter((w) => w.id !== "j2"); }],
  ["rc jumper off by one", "rc", (b) => { wire(b, "j2").a = "a21"; }],
  ["divider resistors swapped", "divider", (b) => { const [x, y] = [part(b, "R1"), part(b, "R2")]; [x.holes, y.holes] = [y.holes, x.holes]; }],
  ["rc C1 unplaced", "rc", (b) => { b.parts = b.parts.filter((p) => p.id !== "C1"); }],
  ["rc extra part", "rc", (b) => b.parts.push({ id: "R9", holes: ["a40", "a45"] })],
  ["rc on a mini board", "rc", (b) => { b.board = "bb170"; }],
  ["rc fits a half board ok", "rc", (b) => { b.board = "bb400"; }],
  ["rc half board, rail hole 30 does not exist", "rc", (b) => { b.board = "bb400"; wire(b, "j2").b = "T-30"; }],
  ["rc hole conflict", "rc", (b) => { wire(b, "j1").b = "c10"; }],
  ["rc far ground, continuous", "rc", (b) => { wire(b, "j2").b = "T-30"; }],
  ["rc far ground, split", "rc", (b) => { wire(b, "j2").b = "T-30"; b.rails = "split"; }],
  ["rc far ground, unknown", "rc", (b) => { wire(b, "j2").b = "T-30"; b.rails = "unknown"; }],
  ["rc far ground, unknown, bridged", "rc", (b) => { wire(b, "j2").b = "T-30"; b.rails = "unknown"; b.wires.push({ id: "j3", a: "T-25", b: "T-26", color: "black" }); }],
  ["rlc R1 and L1 crossed", "rlc", (b) => { part(b, "R1").holes = ["c10", "c20"]; part(b, "L1").holes = ["d14", "d15"]; }],
  ["rlc supply across centre channel", "rlc", (b) => { wire(b, "j1").b = "f10"; }],
];

const FIXTURE = new URL("../../tests/fixtures/breadboard_cases.json", import.meta.url);

it("breadboard cases match the backend contract fixture", () => {
  const cases = FAULT_CASES.map(([name, ex, fn]) => {
    const doc = EXAMPLES[ex].make();
    const breadboard = edit(ex, fn);
    const r = compareBreadboard(partsFromCircuit(toCircuit(doc).circuit), breadboard);
    return { name, circuit: toCircuit(doc).circuit, breadboard,
             expected: { match: r.match, complete: r.complete, placed: r.placed, total: r.total,
                         issues: r.issues.map(({ severity, code, refs, holes }) => ({ severity, code, refs, holes })) } };
  });
  // sanity: the fault cases really are faults, the ok cases really are ok
  for (const c of cases) expect(c.expected.match, c.name).toBe(/ ok$|on split rails|all parts reversed|continuous$|bridged$/.test(c.name));
  const text = JSON.stringify(cases, null, 2) + "\n";
  if (process.env.UPDATE_FIXTURES || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  expect(readFileSync(FIXTURE, "utf8")).toBe(text);
});
