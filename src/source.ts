import { readFile, realpath, stat } from "node:fs/promises";
import { resolve, relative, isAbsolute, sep } from "node:path";

/** Read only under the explicitly supplied root; reject symlink escapes. */
export function createLocalSourceResolver(root:string): (ref:string)=>Promise<string> {
  if(!root || !isAbsolute(root))throw new Error("absolute source root required");
  const rootPath=resolve(root);
  return async (ref:string)=>{
    if(typeof ref!=="string"||ref.length>300||ref.startsWith("/")||ref.includes("\\")||ref.split("/").some(x=>!x||x==="."||x===".."))
      throw new Error("invalid source reference");
    const base=await realpath(rootPath);
    const target=await realpath(resolve(base,ref));
    const rel=relative(base,target);
    if(!rel||rel===".."||rel.startsWith(".."+sep)||isAbsolute(rel))throw new Error("source outside approved root");
    const info=await stat(target);
    if(!info.isFile()||info.size>262144)throw new Error("source file exceeds 256 KiB or is not a file");
    const text=await readFile(target,"utf8");
    if(text.includes("\0"))throw new Error("binary content not accepted");
    return text;
  };
}
