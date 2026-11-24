// Contract with the backend: the Circuit JSON the editor produces for its examples
// is committed to tests/fixtures/editor_circuits.json, which the Python suite
// validates + simulates (tests/test_editor_contract.py).
// Regenerate after intentional changes: UPDATE_FIXTURES=1 npm test
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { EXAMPLES, toCircuit } from "./model";

const FIXTURE = new URL("../../tests/fixtures/editor_circuits.json", import.meta.url);

it("editor examples match the backend contract fixture", () => {
  const out: Record<string, unknown> = {};
  for (const [name, ex] of Object.entries(EXAMPLES)) {
    const { circuit, issues } = toCircuit(ex.make());
    expect(issues, name).toEqual([]);
    out[name] = circuit;
  }
  const text = JSON.stringify(out, null, 2) + "\n";
  if (process.env.UPDATE_FIXTURES || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  expect(readFileSync(FIXTURE, "utf8")).toBe(text);
});
