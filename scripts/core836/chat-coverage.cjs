// Look for whole English source sentences left in Chinese chat output. Preserve
// UTF-16 offsets so repair can replace only the untranslated span, never redact
// a proper name, literal, URL, or code block in the surrounding translation.
function htCopiedSpans(source,target,result) {
 if(!/^zh(?:[-_]|$)/i.test(target||'zh-CN')||typeof source!=='string'||typeof result!=='string')return [];
 const mask=s=>s.replace(/```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>]+|“[^”\n]*”|"[^"\n]*"/gu,m=>'\0'.repeat(m.length));
 if(!/[a-z]{2}/iu.test(result))return [];
 const src=mask(source),out=mask(result),hits=[],seen=new Set();
 const sentences=new Intl.Segmenter('en',{granularity:'sentence'}).segment(src);
 for(const {segment} of sentences){
  const line=segment.trim(),body=line.replace(/[.?!。！？]+$/u,'').trim();
  if(!/^[a-z][a-z0-9\s,;:'’%-]*$/iu.test(body))continue;
  if(seen.has(line))continue;seen.add(line);
  const words=body.match(/[a-z]+(?:['’][a-z]+)?/giu)||[];
  const directive=/^(?:bring|send|take|leave|pick up|drop off|check|keep|close|open|read|return|print|sign|collect|cancel|finish)\s+(?:the|a|an|this|that|these|those)\s+/iu.test(body) && words.length>=4;
  if(words.length<2||!(directive||/\b(?:you|your|we|our|they|it|i|my|she|he|is|are|was|were|does|did|have|has|can|will|would|could|please)\b/iu.test(body)||/^(?:thank you|good morning|good night|take care)$/iu.test(body)))continue;
  if(words.length<4&&!/^(?:(?:i|you|we|they|it|he|she)\s+(?:agree|know|understand|see|can|will|do|am|are|is|was|were|did|have|need|want)\b|(?:are|can|do|did|will|would|could)\s+you\b|please\s+|thank you$|good (?:morning|night)$|take care$)/iu.test(body))continue;
  const pattern=body.replace(/[’']/gu,"['’]").replace(/\s+/gu,'\\s+');
  const rx=new RegExp("(?<![a-z'’])"+pattern+"(?![a-z'’])"+(/[.!?。！？]$/u.test(line)?'[.!?。！？]?':''),'giu');
  for(const m of out.matchAll(rx))hits.push({start:m.index,end:m.index+m[0].length,source:line});
 }
 const sorted=hits.sort((a,b)=>a.start-b.start||b.end-a.end),unique=[];for(const hit of sorted)if(!unique.length||unique.at(-1).end<=hit.start)unique.push(hit);
 return unique;
}
function htCopiedSentence(source,target,result){return htCopiedSpans(source,target,result).length>0}
function htBadChat(req,result){return req.purpose==='chat'&&htCopiedSentence(req.text,req.targetLanguage,result?.text)}
async function htRepairCopied(req,text,translate){
 if(req.purpose!=='chat'||req.__coveragePart||!/[\p{Script=Han}]/u.test(text))return text;
 const spans=htCopiedSpans(req.text,req.targetLanguage,text);
 if(!spans.length||spans.length>3)return text; // ordinary bounded provider failover handles these cases
 const translated=new Map();let result='',last=0;
 for(const hit of spans){
  if(!translated.has(hit.source)){
   const answer=await translate({...req,text:hit.source,__coveragePart:true});
   if(!answer?.text?.trim()||!/[\p{Script=Han}]/u.test(answer.text)||htCopiedSentence(hit.source,req.targetLanguage,answer.text))throw Error('译文中仍有整句未翻译，请重试或切换翻译服务');
   translated.set(hit.source,answer.text.trim());
  }
  result+=text.slice(last,hit.start)+translated.get(hit.source);last=hit.end;
 }
 return result+text.slice(last);
}
