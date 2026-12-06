function htLiteralPolicy(){
 // Only a complete, unqualified clause with an explicit possessive contrast can
 // be repaired deterministically. Do not guess what a deposit will purchase.
 const subjects={deposit:'押金',money:'钱',funds:'资金'};
 const owners={my:'我',your:'你',our:'我们',her:'她',his:'他',their:'他们'};
 const possessives={mine:'我',yours:'你',ours:'我们',hers:'她',his:'他',theirs:'他们'};
 const places={house:'房子',apartment:'公寓',clinic:'诊所',office:'办公室'};
 function repair(src,lang,out){
  if(!/^(zh|zh-cn|zh-hans)$/i.test(lang)||typeof src!=='string'||typeof out!=='string')return out;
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
