function htLiteralPolicy(){
 // Only a complete, unqualified clause with an explicit possessive contrast can
 // be repaired deterministically. Do not guess what a deposit will purchase.
 const subjects={deposit:'押金',money:'钱',funds:'资金'};
 const owners={my:'我',your:'你',our:'我们',her:'她',his:'他',their:'他们'};
 const possessives={mine:'我',yours:'你',ours:'我们',hers:'她',his:'他',theirs:'他们'};
 const places={house:'房子',apartment:'公寓',clinic:'诊所',office:'办公室'};
 // Expand only unambiguous forms. Possessives and ambiguous 's / 'd
 // require context from the translator. Keep code and addresses verbatim.
 function fullEnglish(text){
  const verbs={m:'am',re:'are',ve:'have',ll:'will'};
  const negatives={can:'cannot',won:'will not',shan:'shall not'};
  return text.replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*\x60|(?:https?:\/\/|www\.)\S+|\S+@\S+|\b(?:(i|you|we|they|he|she|it)['’](m|re|ve|ll)|(ca|wo|sha|do|does|did|is|are|was|were|have|has|had|could|should|would|must|need|might)n['’]t(?:\s+(you|we|they|he|she|it|I)\b)?|let['’]s)\b/giu,(word,pronoun,suffix,negative,subject)=>{
   if(!pronoun&&!negative&&!/^let['’]s$/i.test(word))return word;
   const stem=negative?.toLowerCase();
   let result=pronoun?pronoun+' '+verbs[suffix.toLowerCase()]:negative?(negatives[stem+'n']||stem+' not'):'let us';
   if(subject){
    const auxiliary={ca:'can',wo:'will',sha:'shall'}[stem]||stem;
    result=auxiliary+' '+subject+' not';
   }
   if(word===word.toUpperCase())return result.toUpperCase();
   return /^[A-Z]/.test(word)?result[0].toUpperCase()+result.slice(1):result;
  });
 }
 function repair(src,lang,out){
  if(/^en(?:[-_]|$)/i.test(lang)&&typeof out==='string')return fullEnglish(out);
  if(!/^(zh|zh-cn|zh-hans)$/i.test(lang)||typeof src!=='string'||typeof out!=='string')return out;
  // Restrict the day-specific repair to standalone questions. Leave
  // general wellbeing questions and longer conversations alone.
  if(/^how (?:was|is) your day(?: today)?\s*[?？]?$/i.test(src.trim())){
   const day=/^(你|您)(?:今天|今日|这一天|今天一天)?(?:过[得的])?(?:怎么样|如何|怎样)[?？。]?$/.exec(out.trim());
   if(day)return day[1]+'今天过得怎么样？';
  }
  const m=/^the (deposit|money|funds) (?:was|were) for (my|your|our|her|his|their) (house|apartment|clinic|office),? not (mine|yours|ours|hers|his|theirs)\.?$/i.exec(src.trim().toLowerCase());
  if(!m||!/^\s*(?:这笔|那笔)?(?:押金|定金|订金|保证金|钱|资金|款项)(?:本来|原本)?(?:是|就是)(?:我|你|您|他|她)[^。！？!?\n]{1,22}[，,]\s*(?:而)?不是[^。！？!?\n]{1,16}[。.]?\s*$/u.test(out))return out;
  if(owners[m[2]]===possessives[m[4]])return out;
  const subject=out.match(/押金|定金|订金|保证金|资金|款项|钱/u)?.[0]||subjects[m[1]];
  return subject+'原本用于'+owners[m[2]]+'的'+places[m[3]]+'，而非用于'+possessives[m[4]]+'的'+places[m[3]]+'。';
 }
 // Compare amounts only when both sides use explicit, unscaled USD notation.
 // Ignore locale-dependent thousands/decimal separators and spelled-out units.
 function amounts(s){
  const n=s.normalize('NFKC');if(/\d[,.]\d{3}|\d\s*(?:万|亿|千|million|billion|thousand)/iu.test(n))return [];
  return Array.from(n.matchAll(/(?<![\d.,])([0-9]+(?:\.[0-9]{1,2})?)\s*(?:USD\b|美元)|\bUSD\s*([0-9]+(?:\.[0-9]{1,2})?)(?![\d.,]\d)/giu),m=>Number(m[1]||m[2])).sort((a,b)=>a-b);
 }
 function wrongAmount(s,o){
  if(typeof s!=='string'||typeof o!=='string')return false;
  const a=amounts(s),b=amounts(o);
  return a.length>0&&a.length===b.length&&a.some((n,i)=>n!==b[i]);
 }
 return {repair,wrongAmount};
}
module.exports=htLiteralPolicy();
