import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Semaphore,ParallelEngine,validatePacket} from "../src/engine.ts";
import {createLocalSourceResolver} from "../src/source.ts";
import {estimateTokenProxy,evaluateCalibration} from "../src/tokens.ts";
import {compact} from "../src/compress.ts";
import {decideDelegation} from "../src/cost.ts";
import type {WorkPacket} from "../src/types.ts";

test("Japanese token proxy differs from chars/4 and explicitly says uncalibrated",()=>{
  const ja="資料庫の正本を確認して作業を続けます";
  const en="verify the source and continue";
  const result=estimateTokenProxy(ja);
  assert.ok(result.tokens>Math.ceil(ja.length/4)*2);
  assert.equal(result.method,"language-aware-uncalibrated-v1");
  assert.ok(estimateTokenProxy(en).tokens>0);
  const calibration=evaluateCalibration([{text:ja,measuredTokens:40},{text:en,measuredTokens:8}]);
  assert.equal(calibration.actualTotal,48);
  assert.ok(calibration.factor>0);
});

test("semaphore direct handoff survives newly arriving contenders",async()=>{
  const semaphore=new Semaphore(2);
  let active=0,peak=0;
  const execute=async(n:number)=>{
    await semaphore.use(async()=>{
      active++;peak=Math.max(peak,active);
      await new Promise<void>(resolve=>setTimeout(resolve,n%3));
      active--;
    });
  };
  const first=Array.from({length:40},(_,i)=>execute(i));
  await Promise.resolve();
  const second=Array.from({length:40},(_,i)=>execute(i+40));
  await Promise.all([...first,...second]);
  assert.ok(peak<=2, "maximum active is "+peak);
  assert.equal(active,0);
});

test("inputRef reads on the local side without inline source material",async()=>{
  const root=await mkdtemp(join(tmpdir(),"pe-source-"));
  try{
    await writeFile(join(root,"large-log.txt"),"error: 詳細はこのファイル内です\n".repeat(600),"utf8");
    const resolveInput=createLocalSourceResolver(root);
    let calls=0;
    const engine=new ParallelEngine({resolveInput:async(ref)=>{calls++;return resolveInput(ref);}});
    const packet:WorkPacket={id:"file-task",goal:"Summarize",steps:[{id:"local",kind:"extract",inputRef:"large-log.txt",maxOutputChars:220}],maxReceiptChars:400};
    const result=await engine.run(packet);
    assert.equal(calls,1);
    assert.equal(result.status,"completed");
    assert.match(result.summary,/error:/);
    assert.ok(result.inputChars>5000);
    assert.ok(result.returnedChars<400);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("source resolver rejects traversal and oversized source",async()=>{
  const root=await mkdtemp(join(tmpdir(),"pe-source-"));
  try{
    const read=createLocalSourceResolver(root);
    await writeFile(join(root,"large.txt"),"x".repeat(270000));
    await assert.rejects(()=>read("../outside.txt"),/invalid source/);
    await assert.rejects(()=>read("large.txt"),/exceeds/);
    assert.throws(()=>validatePacket({id:"sample",goal:"x",steps:[{id:"x",kind:"extract",inputRef:"../escape"}]}),/inputRef/);
    assert.throws(()=>validatePacket({id:"sample",goal:"x",steps:[{id:"x",kind:"extract",input:"raw",inputRef:"test.txt"}]}),/coexist/);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("missing source resolver becomes failed receipt rather than uncaught promise rejection",async()=>{
  const result=await new ParallelEngine().run({id:"missing-source",goal:"x",steps:[{id:"extract",kind:"extract",inputRef:"data.txt"}]});
  assert.equal(result.status,"failed");
  assert.match(result.summary,/resolver not configured/);
});

test("deduplicates repeated warning noise and retains fatal diagnostics",()=>{
  const raw=[...Array.from({length:80},(_,i)=>i%2?"WARN outdated cache":"WARN retry later"),
             "src/main.ts:21 FATAL out of memory at allocation site", ...Array.from({length:20},()=> "WARN retry later")].join("\n");
  const r=compact(raw,180);
  assert.ok(r.length<=180);
  assert.match(r,/FATAL/);
  assert.match(r,/×/);
});

test("preserves end of a very long error line",()=>{
  const raw="ERROR: "+("payload-data-".repeat(100))+" ROOT_CAUSE_NOT_IN_MIDDLE";
  const r=compact(raw,130);
  assert.match(r,/ROOT_CAUSE_NOT_IN_MIDDLE/);
  assert.ok(r.length<=130);
});

test("merge includes its own input and instruction",async()=>{
  const receipt=await new ParallelEngine().run({id:"merge-context",goal:"x",steps:[
    {id:"first",kind:"extract",input:"SOURCE"},
    {id:"merged",kind:"merge",dependsOn:["first"],input:"MANDATORY TARGET",instruction:"SPECIAL REVIEW"}
  ]});
  assert.match(receipt.summary,/MANDATORY TARGET/);
  assert.match(receipt.summary,/SPECIAL REVIEW/);
});

test("bounded receipt includes separate full output evidence when inference is truncated",async()=>{
  const evidence=new Map<string,string>();
  const engine=new ParallelEngine({
    provider:{infer:async()=> "full-output-prefix "+ "LONG_SEGMENT_".repeat(80)+" full-output-suffix"},
    onEvidence:async(id,full)=>{evidence.set(id,full);}
  });
  const receipt=await engine.run({id:"raw-output",goal:"test",evidenceMode:"local",steps:[{id:"infer",kind:"infer",role:"FAST",input:"question",maxOutputChars:80}]});
  assert.equal(receipt.status,"completed");
  assert.equal(receipt.evidenceIds.length,2);
  const original=evidence.get(receipt.steps[0].outputEvidenceId!);
  assert.match(original||"",/full-output-suffix/);
  assert.ok(receipt.steps[0].text.length<=80);
});

test("tool definition overhead can be amortized across reuse or amplified across turns",()=>{
  const base={directContextChars:2000,toolArgumentChars:100,toolReplyChars:200,toolDefinitionChars:1000,complexity:4 as const};
  const scarce=decideDelegation({...base,expectedConversationTurns:30,expectedDelegatedCalls:1});
  const shared=decideDelegation({...base,expectedConversationTurns:1,expectedDelegatedCalls:20});
  assert.equal(scarce.recommend,false);
  assert.equal(shared.recommend,true);
  assert.ok(scarce.projectedDelegatedChars>shared.projectedDelegatedChars);
});


test("event-driven DAG launches a dependent before unrelated slow inference ends",async()=>{
  const events:string[]=[];
  const provider={infer:async({prompt}:{prompt:string})=>{
    if(prompt.includes("slow")) {
      events.push("slow-start");
      await new Promise(resolve=>setTimeout(resolve,120));
      events.push("slow-end");
    } else {
      events.push("fast-start");
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    return prompt.slice(-20);
  }};
  const packet:WorkPacket={id:"nonblocking",goal:"trace",steps:[
    {id:"slow",kind:"infer",role:"FAST",input:"slow"},
    {id:"fast",kind:"infer",role:"FAST",input:"fast"},
    {id:"dependent",kind:"extract",dependsOn:["fast"],input:"fast evidence"}
  ]};
  const completed:string[]=[];
  const monitor=new ParallelEngine({
    logicalAgents:2,inferenceSlots:2,provider,
    onCheckpoint:async steps=>{completed.push(steps[steps.length-1].id);}
  });
  const result=await monitor.run(packet);
  assert.equal(result.status,"completed");
  assert.ok(completed.indexOf("dependent") < completed.indexOf("slow"),completed.join(","));
});

test("explicit resume reuses successful steps and rejects inconsistent checkpoint",async()=>{
  let calls=0;
  const engine=new ParallelEngine({provider:{infer:async()=>{calls++;return "model result";}}});
  const packet:WorkPacket={id:"resume-test",goal:"keep prior",steps:[
    {id:"stage-one",kind:"extract",input:"completed data"},
    {id:"stage-two",kind:"infer",role:"FAST",dependsOn:["stage-one"],input:"continue"}
  ]};
  const old={id:"stage-one",ok:true,text:"completed data",originalChars:14};
  const result=await engine.run(packet,[old]);
  assert.equal(result.status,"completed");
  assert.equal(result.resumed,true);
  assert.equal(result.inputMetricsPartial,true);
  assert.equal(calls,1);
  await assert.rejects(()=>engine.run(packet,[{...old,id:"unrelated"}]),/checkpoint/);
  await assert.rejects(()=>engine.run(packet,[{...old,id:"stage-two"}]),/dependencies/);
});


test("resume refuses locally changed source while preserving unchanged source",async()=>{
  const root=await mkdtemp(join(tmpdir(),"pe-source-resume-"));
  try{
    const file=join(root,"data.txt");
    await writeFile(file,"version A","utf8");
    const engine=new ParallelEngine({resolveInput:createLocalSourceResolver(root)});
    const packet:WorkPacket={id:"source-resume",goal:"read",steps:[{id:"one",kind:"extract",inputRef:"data.txt"}]};
    const previous=await engine.run(packet);
    assert.ok(previous.steps[0].sourceDigest);
    const repeated=await engine.run(packet,previous.steps);
    assert.equal(repeated.status,"completed");
    assert.equal(repeated.resumed,true);
    await writeFile(file,"version B","utf8");
    await assert.rejects(()=>engine.run(packet,previous.steps),/source changed/);
  }finally{await rm(root,{recursive:true,force:true});}
});
