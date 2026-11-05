import test from "node:test";
import assert from "node:assert/strict";
import { decideDelegation } from "../src/cost.ts";

test("small simple tasks stay local rather than invoking MCP",()=>{
  const a=decideDelegation({directContextChars:200,toolArgumentChars:130,toolReplyChars:120,toolDefinitionChars:40,complexity:1});
  assert.equal(a.recommend,false);
  assert.ok(a.proxySavingRatio<0);
});
test("large context and high complexity may justify delegation",()=>{
  const a=decideDelegation({directContextChars:18000,toolArgumentChars:220,toolReplyChars:650,toolDefinitionChars:1200,complexity:4});
  assert.equal(a.recommend,true);
  assert.ok(a.proxySavingRatio>0.8);
});
test("schema/context overhead can reverse a supposed compression win",()=>{
  const a=decideDelegation({directContextChars:1200,toolArgumentChars:100,toolReplyChars:400,toolDefinitionChars:700,complexity:4});
  assert.equal(a.recommend,false);
});
