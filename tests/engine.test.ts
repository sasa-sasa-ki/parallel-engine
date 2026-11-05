import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compact, evidenceId } from "../src/compress.ts";
import { ParallelEngine, validatePacket } from "../src/engine.ts";
import { LocalStore } from "../src/store.ts";
import type { WorkPacket } from "../src/types.ts";

test("diagnostic compression keeps error context in short output", () => {
  const text = Array.from({length:100},(_,i)=>i===73?"src/index.ts:42 ERROR cannot find module":"noise line "+i).join("\n");
  const compressed=compact(text,200);
  assert.ok(compressed.length<=200);
  assert.match(compressed,/ERROR/);
  assert.match(compressed,/omitted/);
});

test("non-LLM extraction and merge return bounded receipt",async()=>{
  const engine=new ParallelEngine();
  const packet: WorkPacket={id:"det-1",goal:"Find errors",steps:[
    {id:"a",kind:"extract",input:"src/a.ts ERROR invalid type\n"+("line\n".repeat(200)),maxOutputChars:160},
    {id:"b",kind:"extract",input:"src/b.ts WARN possible leak\n"+("line\n".repeat(200)),maxOutputChars:160},
    {id:"merge",kind:"merge",dependsOn:["a","b"],maxOutputChars:220}
  ],maxReceiptChars:300};
  const result=await engine.run(packet);
  assert.equal(result.status,"completed");
  assert.deepEqual(result.completed,["a","b","merge"]);
  assert.ok(result.summary.length<=300);
  assert.match(result.summary,/ERROR/);
  assert.ok(result.estimatedReturnedTokens>0);
});

test("eight logical agents use no more than two concurrent inference slots",async()=>{
  let concurrent=0,maxConcurrent=0;
  const provider={infer:async({prompt}:{prompt:string})=>{
    concurrent++;maxConcurrent=Math.max(maxConcurrent,concurrent);
    await new Promise(resolve=>setTimeout(resolve,15));
    concurrent--;
    return "verified: "+prompt.slice(0,12);
  }};
  const engine=new ParallelEngine({logicalAgents:8,inferenceSlots:2,provider});
  const packet:WorkPacket={id:"many-1",goal:"Analyze",steps:Array.from({length:8},(_,i)=>({id:"agent"+i,kind:"infer" as const,role:"FAST" as const,input:"item "+i}))};
  const receipt=await engine.run(packet);
  assert.equal(receipt.status,"completed");
  assert.equal(receipt.completed.length,8);
  assert.equal(maxConcurrent,2);
});

test("dependencies are waited for and failures do not get disguised",async()=>{
  const engine=new ParallelEngine({provider:{infer:async()=>{throw new Error("mock inference failure");}}});
  const packet:WorkPacket={id:"failure-1",goal:"Test",steps:[
    {id:"one",kind:"extract",input:"base"},
    {id:"bad",kind:"infer",role:"FAST",input:"query"},
    {id:"dependent",kind:"merge",dependsOn:["bad"]}
  ]};
  const receipt=await engine.run(packet);
  assert.equal(receipt.status,"partial");
  assert.deepEqual(receipt.failed,["bad","dependent"]);
  assert.match(receipt.summary,/FAILED/);
});

test("rejects cycles, duplicates and invalid ids",()=>{
  assert.throws(()=>validatePacket({id:"../bad",goal:"x",steps:[{id:"x",kind:"extract"}]}),/metadata/);
  assert.throws(()=>validatePacket({id:"okay",goal:"x",steps:[{id:"x",kind:"extract",dependsOn:["y"]},{id:"y",kind:"merge",dependsOn:["x"]}]}),/cyclic/);
  assert.throws(()=>validatePacket({id:"okay",goal:"x",steps:[{id:"x",kind:"extract"},{id:"x",kind:"extract"}]}),/duplicate/);
});

test("explicit evidence mode persists input locally with recoverable reference",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"parallel-engine-"));
  try{
    const store=new LocalStore(dir);
    const engine=new ParallelEngine({onEvidence:(id,text)=>store.evidence(id,text),onCheckpoint:(steps)=>store.checkpoint("audit-1",steps)});
    const packet:WorkPacket={id:"audit-1",goal:"Extract",steps:[{id:"source",kind:"extract",input:"SOURCE TEXT long enough to preserve"}],evidenceMode:"local"};
    const receipt=await engine.run(packet);
    await store.receipt(receipt);
    assert.equal(receipt.evidenceIds.length,1);
    const evidence=await store.get("evidence-"+receipt.evidenceIds[0]) as {text:string};
    assert.match(evidence.text,/SOURCE TEXT/);
    assert.equal((await store.get("task-audit-1") as {status:string}).status,"completed");
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("evidence IDs are deterministic and source-specific",()=>{
  assert.equal(evidenceId("a"),evidenceId("a"));
  assert.notEqual(evidenceId("a"),evidenceId("b"));
});
