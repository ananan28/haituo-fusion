'use strict';
const literal=require('./haituo-literal.js');
function checked(s,t,o){if(literal.wrongAmount(s,o))throw Error('译文含无关内容或数值不符，请重试或切换翻译服务');return literal.repair(s,t,o)}
let freeRetryAt=0;
async function freeRequest(requestJSON,url,timeout){
 if(freeRetryAt>Date.now()){const e=Error('Google 免费翻译暂时限流，请稍后重试');e.status=429;e.retryAfterMs=freeRetryAt-Date.now();throw e}
 try{return await requestJSON(url,{},timeout)}catch(e){if(e?.status===429)freeRetryAt=Math.max(freeRetryAt,Date.now()+Math.max(1000,Number(e.retryAfterMs)||15000));throw e}
}
function decode(text){return String(text||'').replace(/&#(x[0-9a-f]+|\d+);/gi,(_,n)=>{const c=n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n);return c<=0x10ffff?String.fromCodePoint(c):'�'}).replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&')}
async function translateGoogle(requestJSON,{text,target='zh-CN',provider='google-free',apiKey='',timeout=45000}){
 if(!['google-free','google-cloud'].includes(provider))throw Error('Google 翻译类型无效');
 if(provider==='google-cloud'&&!apiKey.trim())throw Error('请配置 Google Cloud 专用 API Key');
 const chunks=[];const chars=Array.from(String(text||''));if(!chars.length)throw Error('待翻译文字为空');
 for(let i=0;i<chars.length;){
  let end=Math.min(i+1000,chars.length);
  if(end<chars.length){
   let cut=-1,space=-1;
   for(let j=i;j<end;j++){if(/\s/u.test(chars[j]))space=j+1;
    if(/[。！？\n]/u.test(chars[j])||(/[.!?]/u.test(chars[j])&&/\s/u.test(chars[j+1]||'')))cut=j+1}
   end=cut>i+450?cut:space>i?space:end;
  }
  chunks.push(chars.slice(i,end).join(''));i=end;
 }
 const output=[];
 for(const q of chunks){let value;
  if(provider==='google-cloud'){const data=await requestJSON('https://translation.googleapis.com/language/translate/v2',{method:'POST',headers:{'Content-Type':'application/json','X-Goog-Api-Key':apiKey.trim()},body:JSON.stringify({q,target,format:'text'})},timeout);value=decode(data?.data?.translations?.[0]?.translatedText)}
  else {const u=new URL('https://translate.googleapis.com/translate_a/single');u.search=new URLSearchParams({client:'gtx',sl:'auto',tl:target,dt:'t',q}).toString();const data=await freeRequest(requestJSON,u.href,timeout);const rows=data?.[0];if(!Array.isArray(rows))throw Error('Google 未返回译文，请重试或切换翻译服务');
   const pairs=rows.filter(r=>typeof r?.[1]==='string'&&r[1].trim());
   const norm=s=>s.normalize('NFC').replace(/\s+/gu,'');
   if(pairs.length&&(pairs.some(r=>!r[0]?.trim?.())||norm(pairs.map(r=>r[1]).join(''))!==norm(q)))throw Error('Google 返回的原文片段不完整，请重试或切换翻译服务');
   value=rows.map(s=>typeof s?.[0]==='string'?s[0]:'').join('')}
  if(!value?.trim())throw Error('Google 未返回译文，请重试或切换翻译服务');if(output.length&&(/\s$/u.test(chunks[output.length-1])||/^\s/u.test(q))&&!/\s$/u.test(output.at(-1))&&/^\p{Script=Latin}/u.test(value))value=' '+value;
  output.push(value);
 }
 return checked(text,target,output.join(''));
}
module.exports={translateGoogle,decode};

// Preserve explicit source-to-translation correspondence; never pair by guessed line counts.
async function translateGoogleBlocks(requestJSON,blocks,options={}){
 const unique=[...new Set(blocks.map(b=>b.original).filter(Boolean))],translated=new Map();
 if(options.provider==='google-cloud'){
  if(!options.apiKey?.trim())throw Error('请配置 Google Cloud 专用 API Key');
  for(let i=0;i<unique.length;i+=40){const q=unique.slice(i,i+40),data=await requestJSON('https://translation.googleapis.com/language/translate/v2',{method:'POST',headers:{'Content-Type':'application/json','X-Goog-Api-Key':options.apiKey.trim()},body:JSON.stringify({q,target:options.target||'zh-CN',format:'text'})},options.timeout||45000),values=data?.data?.translations;
   if(!Array.isArray(values)||values.length!==q.length||values.some(v=>!v.translatedText?.trim()))throw Error('Google 返回的文字块不完整，请重试');
   q.forEach((text,n)=>translated.set(text,checked(text,options.target||'zh-CN',decode(values[n].translatedText))));
  }
 }else{
  let next=0;await Promise.all(Array.from({length:Math.min(3,unique.length)},async()=>{while(next<unique.length){const text=unique[next++];translated.set(text,await translateGoogle(requestJSON,{...options,text}))}}));
 }
 return blocks.map(b=>({...b,translation:translated.get(b.original)}));
}
module.exports.translateGoogleBlocks=translateGoogleBlocks;
