// Narrow quality check: catch entire prose sentences copied into a Chinese
// chat translation, not individual Latin words (names, URLs and units).
function htCopiedSentence(source,target,result) {
 if(!/^zh(?:[-_]|$)/i.test(target||'zh-CN') || typeof source!=='string' || typeof result!=='string')return false;
 const mask=s=>s.replace(/```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>]+|“[^”\n]*”|"[^"\n]*"/gu,' ');
 const norm=s=>s.normalize('NFKC').replace(/[’‘]/gu,"'").replace(/\s+/gu,' ').trim().toLowerCase();
 const out=' '+norm(mask(result))+' ';
 for(const m of mask(source).matchAll(/[^.!?。！？\n]+/gu)){
  const line=m[0].trim();
  if(!/^[a-z][a-z\s,;:'’\-]*$/iu.test(line)||!line.match(/[a-z]+(?:['’][a-z]+)?/giu)?.[3])continue;
  if(!/\b(?:you|your|we|our|they|it|i|my|she|he|is|are|was|were|does|did|have|has|can|will|would|could|please)\b/iu.test(line))continue;
  const phrase=norm(line);
  for(let p=out.indexOf(phrase);p!==-1;p=out.indexOf(phrase,p+phrase.length)){
   if(!/[a-z']/u.test(out[p-1]||'')&&!/[a-z']/u.test(out[p+phrase.length]||''))return true;
  }
 }
 return false;
}
function htBadChat(req,result){return req.purpose==='chat' && htCopiedSentence(req.text,req.targetLanguage,result?.text)}
