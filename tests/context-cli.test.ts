import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,writeFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { spawnSync } from "node:child_process";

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
  assert.notEqual(run("project","../log.txt","ERROR").status,0);
  assert.notEqual(run("delegate","log.txt","review").status,0);
});
