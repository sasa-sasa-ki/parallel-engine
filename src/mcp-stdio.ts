import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { createCompactTools,toolDefinitions } from "./compact-tools.ts";
import { LocalStore } from "./store.ts";

const root=process.env.PARALLEL_SOURCE_ROOT;
if(!root){console.error("PARALLEL_SOURCE_ROOT is required");process.exit(1);}
const call=createCompactTools(root!,new LocalStore(resolve(root!,".parallel-state","context")));
const usageStore=new LocalStore(resolve(root!,".parallel-state"));
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
const supported=["2025-03-26","2025-06-18","2025-11-25"];
let initialized=false;
const reply=(payload:object)=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...payload})+"\n");

// Stdio candidate. Remote authorization/transport is intentionally left to an approved adapter.
for await(const line of input){
  let message:any;
  try{message=JSON.parse(line);}catch{reply({id:null,error:{code:-32700,message:"Parse error"}});continue;}
  if(!message||message.jsonrpc!=="2.0"||typeof message.method!=="string"){
    reply({id:message?.id??null,error:{code:-32600,message:"Invalid request"}});continue;
  }
  if(message.id===undefined){continue;}
  const id=message.id;
  try{
    if(message.method==="initialize"){
      const requested=message.params?.protocolVersion;
      initialized=true;
      reply({id,result:{protocolVersion:supported.includes(requested)?requested:supported.at(-1),capabilities:{tools:{}},serverInfo:{name:"token-compression",version:"0.2.3"}}});
    }else if(message.method==="ping"){reply({id,result:{}});}
    else if(!initialized){reply({id,error:{code:-32002,message:"Not initialized"}});}
    else if(message.method==="tools/list"){reply({id,result:{tools:toolDefinitions}});}
    else if(message.method==="tools/call"){
      try{
        const args=message.params?.arguments??{};
        if(!args||typeof args!=="object"||Array.isArray(args))throw new Error("invalid arguments");
        const value=message.params?.name==="context"&&args.op==="usage"
          ? {snapshot:await usageStore.tokenSnapshot()} : await call(message.params?.name,args);
        reply({id,result:{content:[{type:"text",text:JSON.stringify(value)}]}});
      }catch(error){reply({id,result:{isError:true,content:[{type:"text",text:(error as NodeJS.ErrnoException)?.code ? "local context data unavailable" : String(error).slice(0,200)}]}});}
    }else{reply({id,error:{code:-32601,message:"Method not found"}});}
  }catch{reply({id,error:{code:-32603,message:"Internal error"}});}
}
