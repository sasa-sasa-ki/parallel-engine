import { readFile } from "node:fs/promises";
import { estimateTokenProxy } from "../src/tokens.ts";
import { expandedSamples } from "./calibration-expanded.ts";

const path = process.argv[2];
const observed = path ? (await readFile(path, "utf8")).trim().split(/\r?\n/).flatMap(line => {
  try { const row = JSON.parse(line); return Array.isArray(row.heldOut) ? row.heldOut : []; } catch { return []; }
}) : [];
const fixtures = Object.entries(expandedSamples).flatMap(([kind, samples]) => samples.map((text, index) => {
  const prior = observed.find(row => row.kind === kind && row.index === index);
  return { kind, index, text, proxy: estimateTokenProxy(text).tokens, actual: prior?.actual ?? null,
    controlSpread: prior?.controlSpread ?? null };
}));
const start = performance.now();
let checksum = 0;
for (let i = 0; i < 500; i++) for (const { text } of fixtures) checksum += estimateTokenProxy(text).tokens;
console.log(JSON.stringify({ fixtures, benchmark: { evaluations: fixtures.length * 500,
  elapsedMs: performance.now() - start, rssBytes: process.memoryUsage().rss, checksum } }));
