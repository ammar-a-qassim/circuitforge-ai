// Contract with the backend: the Circuit JSON the editor produces for its examples
// is committed to tests/fixtures/editor_circuits.json, which the Python suite
// validates + simulates (tests/test_editor_contract.py).
// Regenerate after intentional changes: UPDATE_FIXTURES=1 npm test
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { exampleDivider, exampleRC, toCircuit } from "./model";

const FIXTURE = new URL("../../tests/fixtures/editor_circuits.json", import.meta.url);

it("editor examples match the backend contract fixture", () => {
  const current = { rc: toCircuit(exampleRC()), divider: toCircuit(exampleDivider()) };
  for (const v of Object.values(current)) expect(v.issues).toEqual([]);
  const text = JSON.stringify({ rc: current.rc.circuit, divider: current.divider.circuit }, null, 2) + "\n";
  if (process.env.UPDATE_FIXTURES || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  expect(readFileSync(FIXTURE, "utf8")).toBe(text);
});
