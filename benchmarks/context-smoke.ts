import { mkdtemp,writeFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextEngine, contextMetrics } from "../src/context.ts";
import { LocalStore } from "../src/store.ts";
import { estimateTokenProxy } from "../src/tokens.ts";

const root=await mkdtemp(join(tmpdir(),"parallel-bench-"));
try {
  const engine=new ContextEngine(root,new LocalStore(join(root,"state")));
  const results=[];
  for(const category of ["logs","code","documents"]){
    for(let i=1;i<=5;i++){
      const marker=category==="logs"?`ERROR root cause config.ts:${i}: invalid limit`:category==="code"?`export function target${i}() { return "根拠"; }`:`条件${i}: Plus / High固定。追加API課金なし。`;
      const filler=category==="logs"?"正常: build step completed":category==="code"?"// unrelated implementation details and comments":"過去資料の補足・背景情報";
      const rows=Array.from({length:200+i*30},(_,j)=>j===100+i?marker:`${filler} ${j}`);
      const source=rows.join("\n");
      let returned:string, preserved:boolean;
      if(category==="logs"){
        const p=contextMetrics(source,1000);
        returned=JSON.stringify(p); preserved=p.excerpt.includes(marker);
      }else{
        const ref=`${category}-${i}.txt`;
        await writeFile(join(root,ref),source);
        const p=await engine.project({ref,query:category==="code"?`target${i}`:`条件${i}`,maxChars:1000});
        returned=JSON.stringify(p); preserved=!!p.excerpt?.includes(marker);
      }
      const before=estimateTokenProxy(source).tokens,after=estimateTokenProxy(returned).tokens;
      results.push({category,i,before,after,savingPct:Math.round((1-after/before)*1000)/10,preserved});
    }
  }
  const savings=results.map(x=>x.savingPct).sort((a,b)=>a-b);
  const ref = "revision.txt";
  const original = Array.from({length:100}, (_, index) => "確認済みの手順 " + index);
  await writeFile(join(root,ref), original.join("\n"));
  const initial = await engine.project({ref,query:"確認済み",maxChars:6000});
  const unchanged = await engine.delta(ref,initial.revision);
  const updated = original.with(50, "手順50: 承認待ち");
  await writeFile(join(root,ref), updated.join("\n"));
  const delta = await engine.delta(ref,initial.revision);
  const full = await engine.project({ref,query:"確認済み 承認待ち",maxChars:6000});
  const profiled = await engine.project({ref,query:"確認済み 承認待ち",maxChars:6000,profile:true});
  const estimate = (value: unknown) => estimateTokenProxy(JSON.stringify(value)).tokens;
  const revision = {full:estimate(full),unchanged:estimate(unchanged),delta:estimate(delta),profileExtra:estimate(profiled)-estimate(full),
    preserved:"excerpt" in delta && delta.excerpt==="手順50: 承認待ち"};
  console.log(JSON.stringify({method:"language-aware-uncalibrated-v1",scope:"15 synthetic fixtures; raw payload vs full JSON response, not High usage or quality baseline",cases:results.length,markersPreserved:results.filter(x=>x.preserved).length,medianSavingPct:savings[7],minSavingPct:savings[0],revision,results}));
  if(results.some(x=>!x.preserved) || !revision.preserved)process.exitCode=2;
}finally{await rm(root,{recursive:true,force:true});}
