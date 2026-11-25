import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ContextEngine, contextMetrics } from "../src/context.ts";
import { BridgeProvider, SPECIALIST_PROFILE } from "../src/bridge-provider.ts";
import { validateFinding } from "../src/specialist.ts";

test("structured specialist evidence requires exact source line and quote", () => {
  const finding = { conclusion: "timeout", evidence: [{ line: 8, quote: "E_TIMEOUT" }], uncertainty: "cause", nextCheck: "trace" };
  const excerpt = "5: WARN stray\n8: ERROR E_TIMEOUT";
  assert.deepEqual(validateFinding(JSON.stringify(finding), excerpt), finding);
  for (const evidence of [[{ line: 5, quote: "E_TIMEOUT" }], [{ line: 8, quote: "E_OTHER" }],
    [{ line: 8, quote: "E_TIMEOUT", fabricated: true }], []]) {
    assert.throws(() => validateFinding(JSON.stringify({ ...finding, evidence }), excerpt), /specialist/);
  }
});
import { createCompactTools, toolDefinitions } from "../src/compact-tools.ts";
import { LocalStore } from "../src/store.ts";

async function fixture(t:any) {
  const root=await mkdtemp(join(tmpdir(),"parallel-context-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new LocalStore(join(root,"state"));
  const source=Array.from({length:100},(_,i)=>i===63?"根本原因: config.ts:64 limit is invalid":"正常ログ "+i).join("\n");
  await writeFile(join(root,"log.txt"),source);
  return {root,store,source};
}

test("query projection, exact revision, local-only authority and evidence",async t=>{
  const {root,store,source}=await fixture(t);
  const engine=new ContextEngine(root,store);
  const p=await engine.project({ref:"log.txt",query:"根本原因",maxChars:300});
  assert.equal(p.authority,"local-only");
  assert.equal(p.unchanged,false);
  assert.match(p.excerpt!,/64: 根本原因/);
  assert.equal(p.incomplete,true);
  assert.ok(p.returnedMetrics!.bytes<p.sourceMetrics.bytes);
  assert.equal((await engine.evidence(p.evidenceRef!,0,5000)).text,source);
  const unchanged=await engine.project({ref:"log.txt",revision:p.revision});
  assert.equal(unchanged.unchanged,true);
  await writeFile(join(root,"log.txt"),source+"\nnew");
  const changed=await engine.project({ref:"log.txt",revision:p.revision});
  assert.equal(changed.unchanged,false);
  assert.notEqual(changed.revision,p.revision);
});
test("bounded range, invalid paths and private files",async t=>{
  const {root,store}=await fixture(t);
  const engine=new ContextEngine(root,store);
  const p=await engine.project({ref:"log.txt",fromLine:64,toLine:64,maxChars:200});
  assert.match(p.excerpt!,/^64:/);
  await assert.rejects(engine.project({ref:"../log.txt"}));
  await assert.rejects(engine.project({ref:".env"}));
  await assert.rejects(engine.project({ref:"log.txt",fromLine:1000}));
  await assert.rejects(engine.project({ref:"log.txt",maxChars:10000}));
  await assert.rejects(engine.evidence("../x"));
});
test("deterministic diagnostic compression retains root cause and identifies loss",()=>{
  const p=contextMetrics("normal\n".repeat(500)+"ERROR: config.ts:7 invalid",300);
  assert.match(p.excerpt,/ERROR: config.ts:7/);
  assert.equal(p.lossy,true);
  assert.ok(p.returned.bytes<p.original.bytes);
});
test("explicit local provider routes model and refuses incomplete or mismatched response",async()=>{
  assert.equal(SPECIALIST_PROFILE,"v-c:paralell");
  assert.throws(()=>new BridgeProvider({endpoint:"https://example.com",model:"v-c:dev-0.0"}));
  const config={endpoint:"http://127.0.0.1:8766",model:"v-c:dev-0.0"};
  let body:any;
  const provider=new BridgeProvider({...config,transport:async (url,init)=>{
    assert.equal(String(url),"http://127.0.0.1:8766/v1/chat/completions");
    assert.equal(init?.redirect,"error");
    body=JSON.parse(String(init?.body));
    return Response.json({model:config.model,choices:[{message:{content:"結論: 調査済み"},finish_reason:"stop"}]});
  }});
  assert.equal(await provider.infer({prompt:"inspect",role:"CODING-SPECIALIST",maxOutputChars:300}),"結論: 調査済み");
  assert.equal(body.model,config.model);
  assert.match(body.messages[0].content,/不確実性/);
  assert.equal(body.tools,undefined);
  for(const [model,finish_reason] of [[config.model,"length"],["other","stop"]]){
    const bad=new BridgeProvider({...config,transport:async()=>Response.json({model,choices:[{message:{content:"partial"},finish_reason}]})});
    await assert.rejects(bad.infer({prompt:"inspect",role:"FAST",maxOutputChars:300}));
  }
});
test("two-tool facade returns compact receipt and evidence; no unconfigured fallback",async t=>{
  const {root,store,source}=await fixture(t);
  assert.equal(toolDefinitions.length,2);
  const unconfigured=createCompactTools(root,store,undefined);
  if(!process.env.PARALLEL_BRIDGE_MODEL)
    await assert.rejects(unconfigured("delegate",{op:"run",ref:"log.txt",goal:"inspect"}),/not configured/);
  const call=createCompactTools(root,store,{infer:async ({prompt})=>{
    assert.match(prompt,/根本原因/);
    return "根拠 log.txt:64。未実行のため修正結果は未確認。";
  }});
  const r=await call("delegate",{op:"run",ref:"log.txt",goal:"原因を特定",maxChars:400}) as any;
  assert.equal(r.status,"completed");
  assert.equal(r.steps,undefined);
  assert.match(r.summary,/log.txt:64/);
  assert.deepEqual(await call("delegate",{op:"status",id:r.id}),r);
  const e=await call("context",{op:"evidence",id:r.evidenceIds[0],count:5000}) as any;
  assert.equal(e.text,source);
});
test("stdio MCP handshake and two tools",async t=>{
  const {root}=await fixture(t);
  const messages=[{jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"test",version:"1"}}},{jsonrpc:"2.0",method:"notifications/initialized"},{jsonrpc:"2.0",id:2,method:"tools/list"},{jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"context",arguments:{op:"compact",text:"hello"}}}];
  const p=spawnSync(process.execPath,["src/mcp-stdio.ts"],{input:messages.map(m=>JSON.stringify(m)).join("\n")+"\n",encoding:"utf8",env:{...process.env,PARALLEL_SOURCE_ROOT:root,PARALLEL_BRIDGE_MODEL:""},timeout:15000});
  assert.equal(p.status,0,p.stderr);
  const replies=p.stdout.trim().split("\n").map(line=>JSON.parse(line));
  assert.equal(replies.length,3);
  assert.equal(replies[0].result.protocolVersion,"2025-06-18");
  assert.equal(replies[1].result.tools.length,2);
  assert.equal(JSON.parse(replies[2].result.content[0].text).excerpt,"hello");
});
