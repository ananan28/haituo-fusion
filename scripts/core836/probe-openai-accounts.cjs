'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const audio=fs.readFileSync(path.join(__dirname,'voice-fixture.wav'));
if(crypto.createHash('sha256').update(audio).digest('hex')!=='2fd3c0bcc4c00e429cf586d2d4842a754642c39a9c05c169d1aa299b53065796')throw Error('Fixture changed');
const raw=process.env.HAITUO_TEST_OPENAI_API_KEYS||'';delete process.env.HAITUO_TEST_OPENAI_API_KEYS;
const list=raw.split(/\r?\n/).map(k=>k.trim()).filter(Boolean);
if(!list.length){console.log('No multi-account secret configured yet; zero calls.');return}
if(list.length>30)throw Error('At most 30 entries per run; zero calls.');
const allowed=new Set(['insufficient_quota','credit_balance_exhausted','rate_limit_exceeded','invalid_api_key','invalid_project','model_not_found','access_denied','permission_denied','account_deactivated','billing_hard_limit_reached','organization_restricted','invalid_request_error']);
async function call(key,kind){
 const isAudio=kind==='voice';let body;
 const headers={Authorization:'Bearer '+key};
 if(isAudio){body=new FormData();body.append('model','whisper-1');body.append('file',new Blob([audio],{type:'audio/wav'}),'sample.wav')}
 else{headers['Content-Type']='application/json';body=JSON.stringify({model:'gpt-4.1-mini',messages:[{role:'system',content:'Translate literally into Chinese. Output only the translation.'},{role:'user',content:'I did not cancel the Monday meeting.'}],max_completion_tokens:80})}
 try{
  const res=await fetch('https://api.openai.com/v1/'+(isAudio?'audio/transcriptions':'chat/completions'),{method:'POST',headers,body,signal:AbortSignal.timeout(35000),redirect:'error'});
  const j=await res.json().catch(()=>({}));if(!res.ok){const code=[j.error?.code,j.error?.type].find(x=>allowed.has(x));return {http:res.status,result:code||'request_rejected'}}
  const t=isAudio?j.text:j.choices?.[0]?.message?.content;
  return {http:res.status,result:typeof t==='string'&&!!t.trim()?'usable':'empty_response'};
 }catch{return {result:'transport_error'}}
}
(async()=>{const seen=new Map();for(let i=0;i<list.length;i++){
 const n=i+1,k=list[i];if(seen.has(k)){console.log(JSON.stringify({entry:n,duplicateOf:seen.get(k)}));continue}seen.set(k,n);
 if(!/^sk-[A-Za-z0-9_-]+$/.test(k)){console.log(JSON.stringify({entry:n,result:'invalid_format_not_sent'}));continue}
 const text=await call(k,'text');const stop=['insufficient_quota','credit_balance_exhausted','billing_hard_limit_reached','invalid_api_key','account_deactivated','rate_limit_exceeded'].includes(text.result)||text.http===429||text.http===401;
 const voice=stop?{result:'not_attempted_after_rejection'}:await call(k,'voice');
 console.log(JSON.stringify({entry:n,text,voice}));
}})().catch(()=>{console.error('Probe did not complete');process.exitCode=1});
