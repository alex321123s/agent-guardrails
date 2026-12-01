// node --test redact.test.mjs  (also runs the Python twin on the same cases)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { redact } from "./redact.mjs";

const cases = JSON.parse(readFileSync(new URL("./cases.json", import.meta.url)));
const FAKE = /(EAAP|IGAA|THAA|1\/\/0)fake|abcDEF123|zzFAKE|Qm9vY/i;

test("node: secrets gone, expected text kept", () => {
  for (const [input, keep] of cases) {
    const out = redact(input);
    assert.ok(!FAKE.test(out), `leaked: ${out}`);
    assert.ok(out.includes(keep), `expected "${keep}" in: ${out}`);
  }
});

test("python twin gives the same output", () => {
  const py = execFileSync("python3", ["-I", "-c",
    "import json,sys; sys.path.insert(0, sys.argv[1]); import redact; print(json.dumps([redact.redact(c[0]) for c in json.load(open(sys.argv[2]))]))",
    new URL(".", import.meta.url).pathname, new URL("./cases.json", import.meta.url).pathname], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(py), cases.map(([i]) => redact(i)));
});

test("cli filter", () => {
  const out = execFileSync(new URL("./redact", import.meta.url).pathname, { input: cases[0][0] + "\n", encoding: "utf8" });
  assert.ok(out.includes("access_token=[redacted]") && !FAKE.test(out));
});
