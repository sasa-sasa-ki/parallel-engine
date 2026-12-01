import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,writeFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { LocalStore } from "../src/store.ts";

test("workspace CLI reads local references and preserves evidence without external service",async t=>{
  const root=await mkdtemp(join(tmpdir(),"context-cli-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const script=resolve("src/context-cli.ts");
  const log="正常ログ\n".repeat(200)+"ERROR file.ts:42";
  await writeFile(join(root,"log.txt"),log);
  const run=(...args:string[])=>spawnSync(process.execPath,[script,...args],{cwd:root,encoding:"utf8",env:{...process.env,PARALLEL_BRIDGE_MODEL:""},timeout:10000});
  const p=run("diagnostics","log.txt","300");
  assert.equal(p.status,0,p.stderr);
  const d=JSON.parse(p.stdout);
  assert.match(d.excerpt,/ERROR file.ts:42/);
  assert.ok(d.returned.bytes<d.original.bytes);
  assert.equal(JSON.parse(run("evidence",d.evidenceRef,"0","5000").stdout).text,log);
  const projected=JSON.parse(run("project","log.txt","ERROR","300").stdout);
  assert.match(projected.excerpt,/ERROR/);
  assert.equal(JSON.parse(run("revision","log.txt",projected.revision).stdout).unchanged,true);
  assert.match(JSON.parse(run("lines","log.txt","201","201").stdout).excerpt,/^201: ERROR/);
  const profiled = JSON.parse(run("diagnostics-profile","log.txt","300").stdout);
  assert.ok(profiled.compression.savingPct>80);
  assert.equal(JSON.parse(run("delta","log.txt",projected.revision).stdout).unchanged,true);
  await writeFile(join(root,"log.txt"), log.replace("ERROR file.ts:42","状態は承認待ち"));
  const difference = JSON.parse(run("delta","log.txt",projected.revision).stdout);
  assert.equal(difference.fromLine,201);
  assert.equal(difference.excerpt,"状態は承認待ち");
  assert.equal(difference.removedLines,1);
  assert.equal(difference.addedLines,1);
  assert.equal(JSON.parse(run("delta","log.txt","a".repeat(64)).stdout).baseAvailable,false);
  assert.equal(JSON.parse(run("usage").stdout).snapshot,null);
  assert.notEqual(run("usage","rollout.jsonl").status,0);
  const unpublished = JSON.parse(run("usage-status").stdout);
  assert.equal(unpublished.status, "unpublished");
  assert.equal(unpublished.observation, null);
  assert.notEqual(run("usage-status","rollout.jsonl").status,0);
  const batch = run("batch", JSON.stringify([
    ["revision", "log.txt", projected.revision],
    ["project", "../log.txt", "ERROR"],
    ["lines", "log.txt", "201", "201"],
  ]));
  assert.equal(batch.status, 0, batch.stderr);
  const results = JSON.parse(batch.stdout).results;
  assert.equal(results[0].result.unchanged, false);
  assert.deepEqual(results[1], {error: "read-unavailable"});
  assert.match(results[2].result.excerpt, /承認待ち/);
  const compactInput = JSON.stringify([
    ["project", "log.txt", "承認待ち", "300"],
    ["project-profile", "log.txt", "承認待ち", "300"],
    ["lines", "log.txt", "201", "201"],
    ["project", "../log.txt", "ERROR"],
  ]);
  const normalBatch = run("batch", compactInput);
  const compactBatch = run("batch-compact", compactInput);
  assert.equal(normalBatch.status, 0, normalBatch.stderr);
  assert.equal(compactBatch.status, 0, compactBatch.stderr);
  const full = JSON.parse(normalBatch.stdout);
  const shorter = JSON.parse(compactBatch.stdout);
  const expected = structuredClone(full);
  for (const index of [0, 2]) {
    assert.ok(expected.results[index].result.sourceMetrics);
    delete expected.results[index].result.sourceMetrics;
    delete expected.results[index].result.returnedMetrics;
  }
  assert.deepEqual(shorter, expected);
  assert.ok(shorter.results[1].result.compression);
  assert.equal(JSON.parse(run("evidence", shorter.results[0].result.evidenceRef, "0", "5000").stdout).text,
    log.replace("ERROR file.ts:42", "状態は承認待ち"));
  const fullBytes = Buffer.byteLength(normalBatch.stdout);
  const compactBytes = Buffer.byteLength(compactBatch.stdout);
  assert.ok(compactBytes < fullBytes);
  t.diagnostic(`batch payload: ${fullBytes} -> ${compactBytes} bytes`);
  const deltaInput = JSON.stringify([
    ["revision", "log.txt", projected.revision],
    ["delta", "log.txt", projected.revision],
    ["delta", "log.txt", "a".repeat(64)],
  ]);
  assert.deepEqual(JSON.parse(run("batch-compact", deltaInput).stdout), JSON.parse(run("batch", deltaInput).stdout));
  assert.notEqual(run("batch-compact", JSON.stringify([["delegate", "log.txt", "review"]])).status, 0);
  assert.notEqual(run("batch-compact", JSON.stringify([["project", "log.txt", "ERROR", "1601"]])).status, 0);
  assert.notEqual(run("batch", JSON.stringify([["delegate", "log.txt", "review"]])).status, 0);
  assert.notEqual(run("batch", JSON.stringify([["project", "log.txt", "ERROR", "1601"]])).status, 0);
  assert.notEqual(run("project","../log.txt","ERROR").status,0);
  assert.notEqual(run("project","log.txt:private","ERROR").status,0);
  const privateId = "b".repeat(24);
  const localStore = new LocalStore(join(root,".parallel-state"));
  await localStore.evidence(privateId,"local batch evidence");
  const inaccessible = run("evidence",privateId);
  assert.notEqual(inaccessible.status,0);
  assert.equal(inaccessible.stdout,"");
  assert.doesNotMatch(inaccessible.stderr,/parallel-state|local batch evidence/);
  assert.notEqual(run("delegate","log.txt","review").status,0);
});
