import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {execFile as callbackExecFile} from "node:child_process";
import {promisify} from "node:util";
import {packetFingerprint} from "../src/engine.ts";
import type {WorkPacket} from "../src/types.ts";

const execFile=promisify(callbackExecFile);
const cli=fileURLToPath(new URL("../src/cli.ts",import.meta.url));

test("CLI consumes local file references while returning only compact status",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"pe-cli-"));
  try{
    await writeFile(join(dir,"input.txt"),"ERROR: important local diagnostic\n"+("noise log line\n".repeat(300)),"utf8");
    const packet:WorkPacket={id:"cli-local",goal:"find issues",evidenceMode:"local",steps:[
      {id:"read",kind:"extract",inputRef:"input.txt",maxOutputChars:150}
    ],maxReceiptChars:240};
    await writeFile(join(dir,"packet.json"),JSON.stringify(packet),"utf8");
    const {stdout}=await execFile(process.execPath,[cli,"run","packet.json"],{cwd:dir,env:{...process.env,PARALLEL_SOURCE_ROOT:dir}});
    const receipt=JSON.parse(stdout);
    assert.equal(receipt.status,"completed");
    assert.match(receipt.summary,/ERROR/);
    assert.ok(!stdout.includes("noise log line\nnoise log line"));
    const status=JSON.parse((await execFile(process.execPath,[cli,"status","cli-local"],{cwd:dir})).stdout);
    assert.equal(status.status,"completed");
    assert.ok(status.summary.length<=650);
    assert.equal("steps" in status,false);
    assert.equal(status.evidenceIds.length,1);
    const evidence=JSON.parse((await execFile(process.execPath,[cli,"evidence",status.evidenceIds[0],"0","100"],{cwd:dir})).stdout);
    assert.equal(evidence.text.length,100);
    assert.equal(evidence.hasMore,true);
    await assert.rejects(()=>execFile(process.execPath,[cli,"run","packet.json"],{cwd:dir,env:{...process.env,PARALLEL_SOURCE_ROOT:dir}}));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("CLI resume requires matching hash and explicitly reuses checkpoint",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"pe-resume-"));
  try{
    const packet:WorkPacket={id:"resumable",goal:"finish",steps:[
      {id:"one",kind:"extract",input:"original source"},
      {id:"two",kind:"merge",dependsOn:["one"],input:"new"}
    ]};
    await writeFile(join(dir,"packet.json"),JSON.stringify(packet));
    await mkdir(join(dir,".parallel-state"));
    const old={status:"running-unconfirmed",fingerprint:packetFingerprint(packet),
      completed:[{id:"one",ok:true,text:"preserved original output",originalChars:25}]};
    await writeFile(join(dir,".parallel-state","task-resumable.json"),JSON.stringify(old));
    const {stdout}=await execFile(process.execPath,[cli,"resume","packet.json"],{cwd:dir});
    const result=JSON.parse(stdout);
    assert.equal(result.status,"completed");
    assert.match(result.summary,/preserved original output/);
    const stored=JSON.parse(await readFile(join(dir,".parallel-state","task-resumable.json"),"utf8"));
    assert.equal(stored.receipt.resumed,true);
    assert.equal(stored.receipt.inputMetricsPartial,true);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("CLI rejects a changed packet during resume",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"pe-resume-mismatch-"));
  try{
    const old:WorkPacket={id:"resumable",goal:"prior",steps:[{id:"a",kind:"extract",input:"one"}]};
    const modified:WorkPacket={...old,goal:"changed"};
    await mkdir(join(dir,".parallel-state"));
    await writeFile(join(dir,"packet.json"),JSON.stringify(modified));
    await writeFile(join(dir,".parallel-state","task-resumable.json"),JSON.stringify({status:"running-unconfirmed",fingerprint:packetFingerprint(old),completed:[]}));
    await assert.rejects(()=>execFile(process.execPath,[cli,"resume","packet.json"],{cwd:dir}));
  }finally{await rm(dir,{recursive:true,force:true});}
});
