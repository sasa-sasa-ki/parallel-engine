import { createCompactTools } from "./compact-tools.ts";
import { ContextEngine, contextMetrics } from "./context.ts";
import { LocalStore } from "./store.ts";
import { evidenceId } from "./compress.ts";
import { resolve } from "node:path";

/** Bounded CLI for the existing, authenticated Workspace App project.run action. */
const root=process.cwd();
const store=new LocalStore(resolve(root,".parallel-state"));
const call=createCompactTools(root,store);
const [op,first,second,third]=process.argv.slice(2);
function int(value:string|undefined):number|undefined {
  if(value===undefined)return undefined;
  if(!/^\d+$/.test(value))throw new Error("integer required");
  return Number(value);
}
async function main(){
  let result:unknown;
  switch(op){
    case "project": result=await call("context",{op,ref:first,query:second,maxChars:int(third)}); break;
    case "revision": result=await call("context",{op:"project",ref:first,revision:second}); break;
    case "evidence": result=await call("context",{op,id:first,offset:int(second),count:int(third)}); break;
    case "diagnostics": {
      const engine=new ContextEngine(root,store);
      if(!first)throw new Error("source reference required");
      const source=await engine.read(first);
      const id=evidenceId(source);
      await store.evidence(id,source);
      result={ref:first,evidenceRef:id,authority:"local-only",...contextMetrics(source,int(second))};
      break;
    }
    case "status":result=await call("delegate",{op,id:first});break;
    case "delegate": result=await call("delegate",{op:"run",ref:first,goal:second,maxChars:int(third)});break;
    default:throw new Error("usage: context:call project|revision|diagnostics|evidence|delegate|status");
  }
  console.log(JSON.stringify(result));
  if(result && typeof result==="object" && "status" in result && result.status==="failed")process.exitCode=2;
}
main().catch(err=>{console.error(String(err).slice(0,200));process.exitCode=1;});
