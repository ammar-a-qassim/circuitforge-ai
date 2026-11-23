import { describe, expect, it } from "vitest";
import {
  SchematicDoc, emptyDoc, exampleDivider, exampleRC, extractConnectivity, formatEng, lRoute, newPart,
  parseDoc, parseEng, pinPositions, serializeDoc, toCircuit,
} from "./model";

const nodesOf = (doc: SchematicDoc): Record<string, string[]> =>
  Object.fromEntries(toCircuit(doc).circuit.components.map((c) => [c.id as string, c.nodes as string[]]));

describe("geometry", () => {
  it("rotates pins about the part origin", () => {
    const r = { id: "R1", kind: "resistor" as const, x: 100, y: 100, rot: 90 as const, value: 1 };
    expect(pinPositions(r)).toEqual([{ x: 100, y: 60 }, { x: 100, y: 140 }]);
    expect(pinPositions({ ...r, rot: 180 })).toEqual([{ x: 140, y: 100 }, { x: 60, y: 100 }]);
  });
  it("routes wires as an L and drops zero-length legs", () => {
    expect(lRoute({ x: 0, y: 0 }, { x: 40, y: 20 })).toEqual([[{ x: 0, y: 0 }, { x: 40, y: 0 }], [{ x: 40, y: 0 }, { x: 40, y: 20 }]]);
    expect(lRoute({ x: 0, y: 0 }, { x: 40, y: 0 })).toHaveLength(1);
  });
});

describe("connectivity -> Circuit JSON v1", () => {
  it("RC example: labels name nets, ground joins via T-junction", () => {
    const { circuit, issues } = toCircuit(exampleRC());
    expect(issues).toEqual([]);
    expect(nodesOf(exampleRC())).toEqual({ V1: ["in", "0"], R1: ["in", "out"], C1: ["out", "0"] });
    expect(circuit.components.find((c) => c.id === "V1")).toMatchObject({ pulse: { v1: 0, v2: 5 } });
    expect(circuit.schema_version).toBe("1.0");
  });

  it("divider example: wire T-junction mid-segment connects the output tap", () => {
    expect(nodesOf(exampleDivider())).toEqual({ V1: ["n1", "0"], R1: ["n1", "out"], R2: ["out", "0"] });
    expect(extractConnectivity(exampleDivider()).junctions).toContainEqual({ x: 360, y: 280 });
  });

  it("same-name labels connect separate wires; separate grounds are one node", () => {
    const d = emptyDoc();
    d.parts = [
      { id: "R1", kind: "resistor", x: 100, y: 100, rot: 0, value: 1 },
      { id: "R2", kind: "resistor", x: 300, y: 100, rot: 0, value: 1 },
      { id: "NET1", kind: "label", x: 140, y: 100, rot: 0, name: "mid" },
      { id: "NET2", kind: "label", x: 260, y: 100, rot: 0, name: "MID" },
      { id: "GND1", kind: "ground", x: 60, y: 100, rot: 0 },
      { id: "GND2", kind: "ground", x: 340, y: 100, rot: 0 },
    ];
    expect(nodesOf(d)).toEqual({ R1: ["0", "mid"], R2: ["mid", "0"] });
  });

  it("unconnected pins get their own nets (backend ERC flags them as open)", () => {
    const d = emptyDoc();
    d.parts = [newPart(d, "resistor", { x: 100, y: 100 })];
    const [a, b] = nodesOf(d).R1;
    expect(a).not.toBe(b);
  });

  it("reports conflicting labels on one net and labels shorted to ground", () => {
    const d = emptyDoc();
    d.parts = [
      { id: "R1", kind: "resistor", x: 100, y: 100, rot: 0, value: 1 },
      { id: "NET1", kind: "label", x: 140, y: 100, rot: 0, name: "a" },
      { id: "NET2", kind: "label", x: 140, y: 100, rot: 0, name: "b" },
      { id: "NET3", kind: "label", x: 60, y: 100, rot: 0, name: "c" },
      { id: "GND1", kind: "ground", x: 60, y: 100, rot: 0 },
    ];
    const issues = toCircuit(d).issues.join("\n");
    expect(issues).toMatch(/"a" and "b"/);
    expect(issues).toMatch(/"c" is shorted to ground/);
  });

  it("crossing wires without a shared endpoint do not connect", () => {
    const d = emptyDoc();
    d.wires = [{ id: "w1", a: { x: 0, y: 100 }, b: { x: 200, y: 100 } }, { id: "w2", a: { x: 100, y: 0 }, b: { x: 100, y: 200 } }];
    d.parts = [
      { id: "R1", kind: "resistor", x: -40, y: 100, rot: 0, value: 1 },  // pin1 at (0,100)
      { id: "R2", kind: "resistor", x: 100, y: -40, rot: 90, value: 1 }, // pin1 at (100,0)
    ];
    const n = nodesOf(d);
    expect(n.R1[1]).not.toBe(n.R2[1]);
    expect(extractConnectivity(d).junctions).toEqual([]);
  });
});

describe("engineering notation", () => {
  it.each([["4.7k", 4700], ["1u", 1e-6], ["1µF", 1e-6], ["10meg", 1e7], ["2M", 2e6], ["3m", 3e-3],
           ["2.2kΩ", 2200], ["1f", 1e-15], ["5F", 5], ["1ms", 1e-3],["100", 100], ["-5", -5], ["1e-3", 1e-3], ["10 nH", 1e-8]])("%s", (s, v) => {
    const got = parseEng(s)!;
    expect(Math.abs(got - (v as number)) / Math.abs(v as number)).toBeLessThan(1e-12);
  });
  it.each(["", "abc", "1..2", "k", "1kk"])("rejects %s", (s) => expect(parseEng(s)).toBeNull());
  it("formats", () => {
    expect(formatEng(4700, "Ω")).toBe("4.7kΩ");
    expect(formatEng(1e-6, "F")).toBe("1µF");
    expect(formatEng(0.0025, "A")).toBe("2.5mA");
  });
});

describe("save/load", () => {
  it("round-trips", () => {
    const d = exampleRC();
    expect(parseDoc(serializeDoc(d))).toEqual(d);
  });
  it.each([
    ["{", /valid JSON/],
    ['{"format":"other"}', /not a CircuitForge/],
    ['{"format":"circuitforge.schematic","version":2}', /version/],
    ['{"format":"circuitforge.schematic","version":1,"parts":[{"id":"x","kind":"bomb","x":0,"y":0,"rot":0}],"wires":[],"analysis":{"type":"op"}}', /invalid part/],
  ])("rejects %s", (text, err) => expect(() => parseDoc(text)).toThrow(err));
});
