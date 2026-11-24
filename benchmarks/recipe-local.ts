import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ContextEngine } from "../src/context.ts";
import { LocalStore } from "../src/store.ts";
import { runRecipe } from "../src/workflow-recipe.ts";
import { compact } from "../src/compress.ts";
import { compoundEvidence, compoundSources } from "./codex-fixture-mcp.ts";

const root = await mkdtemp(join(tmpdir(), "recipe-local-"));
const store = new LocalStore(join(root, "evidence"));
const context = new ContextEngine(root, store);
const parameters = JSON.stringify([{ ref: "guide.txt", query: "approval" }, { ref: "run.txt", query: "E_CONFIG" }]);
const operations = {
  raw: async () => (await Promise.all(["guide.txt", "run.txt"].map(ref => context.read(ref)))).join("\n\n"),
  compressed: async () => (await Promise.all(["guide.txt", "run.txt"].map(async ref => compact(await context.read(ref), 500)))).join("\n\n"),
  recipe: async () => {
    const receipt = await runRecipe(context, store, "select-files", parameters);
    assert.equal(receipt.status, "completed");
    assert.deepEqual(receipt.evidenceIds, compoundEvidence);
    return JSON.stringify(receipt);
  },
};
try {
  for (const [key, text] of Object.entries(compoundSources)) await writeFile(join(root, key + ".txt"), text);
  const samples = Object.fromEntries(Object.keys(operations).map(key => [key, [] as { ms: number; bytes: number }[]]));
  for (let i = 0; i < 12; i++) {
    const order = Object.entries(operations);
    if (i % 2) order.reverse();
    for (const [key, run] of order) {
      const start = performance.now();
      const text = await run();
      samples[key].push({ ms: performance.now() - start, bytes: Buffer.byteLength(text) });
    }
  }
  for (const [key, rows] of Object.entries(samples)) {
    const ordered = rows.map(row => row.ms).sort((a, b) => a - b);
    console.log(JSON.stringify({ mode: key, samples: ordered.length, medianMs: (ordered[5] + ordered[6]) / 2, payloadBytes: rows[0].bytes }));
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
