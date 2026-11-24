import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const path = fileURLToPath(new URL("../src/context-cli.ts", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "context-batch-"));
const source = "# Runtime\nGate OPEN only after job=unit-41 succeeds.\nReset requires owner approval.\n";
const revision = createHash("sha256").update(source).digest("hex");
const operations = [
  ["revision", "runtime.md", revision],
  ["project", "runtime.md", "approval", "400"],
  ["lines", "ci.md", "2", "3", "300"],
];
const median = (samples: number[]) => samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)];
try {
  await writeFile(join(root, "runtime.md"), source);
  await writeFile(join(root, "ci.md"), "CI run synthetic\njob=unit-41 state=success\njob=docs state=pending\n");
  const call = (args: string[]) => execFileSync(process.execPath, [path, ...args], { cwd: root, encoding: "utf8" });
  const results: Record<string, { ms: number; bytes: number; calls: number }[]> = { separate: [], batch: [] };
  const baselineOnly = process.argv[2] === "--baseline";
  const expected = operations.map(args => JSON.parse(call(args)));
  assert.equal(expected[0].unchanged, true);
  assert.match(expected[1].excerpt, /Reset requires owner approval/);
  assert.match(expected[2].excerpt, /job=unit-41 state=success/);
  for (let trial = 0; trial < 8; trial++) {
    for (const mode of baselineOnly ? ["separate"] : trial % 2 ? ["batch", "separate"] : ["separate", "batch"]) {
      const start = performance.now();
      const rows = mode === "separate" ? operations.map(call) : [call(["batch", JSON.stringify(operations)])];
      const ms = performance.now() - start;
      const observed = mode === "separate" ? rows.map(row => JSON.parse(row))
        : JSON.parse(rows[0]).results.map((item: { result: unknown }) => item.result);
      assert.deepEqual(observed, expected);
      results[mode].push({ ms, bytes: rows.reduce((sum, row) => sum + Buffer.byteLength(row), 0), calls: rows.length });
    }
  }
  console.log(JSON.stringify(Object.fromEntries(Object.entries(results).filter(([, rows]) => rows.length).map(([mode, rows]) => [mode, {
    repetitions: rows.length, medianMs: median(rows.map(row => row.ms)), minMs: Math.min(...rows.map(row => row.ms)),
    maxMs: Math.max(...rows.map(row => row.ms)), returnedBytes: rows[0].bytes, operationsPerRequest: operations.length / rows[0].calls,
    verifiedReads: rows.length * operations.length,
  }]))));
} finally {
  await rm(root, { recursive: true, force: true });
}
