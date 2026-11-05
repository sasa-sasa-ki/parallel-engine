/**
 * A deliberately conservative proxy estimate. It does not measure ChatGPT hidden
 * reasoning tokens or account quota, and must not be presented as usage savings.
 */
export interface DelegationEstimate {
  directContextChars: number;
  toolArgumentChars: number;
  toolReplyChars: number;
  toolDefinitionChars?: number;
  expectedAdditionalCallChars?: number;
  complexity: 1 | 2 | 3 | 4 | 5;
  minimumSavingRatio?: number;
}
export interface DelegationDecision {
  recommend: boolean;
  proxySavingRatio: number;
  projectedDelegatedChars: number;
  reason: string;
}
export function decideDelegation(value: DelegationEstimate): DelegationDecision {
  const {directContextChars,toolArgumentChars,toolReplyChars,complexity}=value;
  for (const v of [directContextChars,toolArgumentChars,toolReplyChars,value.toolDefinitionChars??0,value.expectedAdditionalCallChars??0]) {
    if (!Number.isFinite(v) || v<0) throw new Error("invalid character estimate");
  }
  if(!Number.isInteger(complexity)||complexity<1||complexity>5)throw new Error("invalid complexity");
  const minimum=value.minimumSavingRatio??0.35;
  if(!Number.isFinite(minimum)||minimum<0||minimum>=1)throw new Error("invalid saving threshold");
  const projected=toolArgumentChars+toolReplyChars+(value.toolDefinitionChars??0)+(value.expectedAdditionalCallChars??0);
  const ratio=directContextChars>0?(directContextChars-projected)/directContextChars:-1;
  const recommend=ratio>=minimum && (complexity>=3 || directContextChars>=2000);
  return {
    recommend,
    proxySavingRatio:Math.round(ratio*1000)/1000,
    projectedDelegatedChars:projected,
    reason:recommend?"potential context reduction; verify quality and actual usage":"local path preferred; MCP overhead may dominate"
  };
}
