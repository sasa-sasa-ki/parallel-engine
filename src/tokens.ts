/**
 * Explicitly UNCALIBRATED proxy for mixed-language local processing.
 * Never label these values as OpenAI usage or billed tokens.
 */
export function estimateTokenProxy(text: string): {tokens:number;method:"language-aware-uncalibrated-v1"} {
  const matches=text.match(/[A-Za-z0-9_]+|[\p{Script=Han}]+|[\p{Script=Hiragana}]+|[\p{Script=Katakana}]+|[^\s]/gu)||[];
  let total=0;
  for(const segment of matches){
    if (/^[A-Za-z0-9_]+$/.test(segment)) total+=Math.max(1,Math.ceil(segment.length/4));
    else if (/^[\p{Script=Han}]+$/u.test(segment)) total+=segment.length*1.1;
    else if (/^[\p{Script=Hiragana}\p{Script=Katakana}]+$/u.test(segment)) total+=segment.length*0.85;
    else total+=1;
  }
  return {tokens:Math.ceil(total),method:"language-aware-uncalibrated-v1"};
}
export interface CalibrationSample {text:string; measuredTokens:number}
export function evaluateCalibration(samples:CalibrationSample[]):{samples:number;proxyTotal:number;actualTotal:number;factor:number;absoluteRelativeError:number}{
  if(!Array.isArray(samples)||samples.length===0)throw new Error("calibration samples required");
  let proxy=0,actual=0,absolute=0;
  for(const row of samples){
    if(typeof row.text!=="string"||!Number.isInteger(row.measuredTokens)||row.measuredTokens<1)
      throw new Error("invalid tokenizer measurement");
    const guess=estimateTokenProxy(row.text).tokens;
    proxy+=guess;actual+=row.measuredTokens;
    absolute+=Math.abs(guess-row.measuredTokens);
  }
  return {samples:samples.length,proxyTotal:proxy,actualTotal:actual,factor:Math.round(actual/proxy*1000)/1000,absoluteRelativeError:Math.round(absolute/actual*1000)/1000};
}
