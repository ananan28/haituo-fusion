'use strict';
const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const key=process.env.HAITUO_TEST_OPENAI_API_KEY;delete process.env.HAITUO_TEST_OPENAI_API_KEY;
if(!key)throw Error('Missing HAITUO_TEST_OPENAI_API_KEY');if(process.env.RUNNER_ENVIRONMENT!=='github-hosted')throw Error('Disposable runner required');
const token=crypto.randomUUID(),fixture=fs.readFileSync(path.join(__dirname,'voice-fixture.wav'));let requests=0,ok=false;
const server=http.createServer(async(req,res)=>{try{
 if(req.method!=='POST'||req.url!=='/v1/audio/transcriptions'||req.headers.authorization!=='Bearer '+token)throw Error('unexpected local request');
 const parts=[];let count=0;for await(const p of req){if((count+=p.length)>fixture.length+32000)throw Error('unexpected size');parts.push(p)}
 const bytes=Buffer.concat(parts),ct=req.headers['content-type'];const body=await new Response(bytes,{headers:{'Content-Type':ct}}).formData();
 if(body.get('model')!=='whisper-1'||!Buffer.from(await body.get('file').arrayBuffer()).equals(fixture)||requests++)throw Error('fixture or request count mismatch');
 const live=await fetch('https://api.openai.com/v1/audio/transcriptions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':ct},body:bytes,redirect:'error',signal:AbortSignal.timeout(65000)});
 console.log('Real OpenAI HTTP',live.status);const data=await live.json();
 if(!live.ok){console.error('OpenAI error code:',String(data.error?.code||data.error?.type||'unspecified').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,60));throw Error('Provider rejected transcription')}
 if(typeof data.text!=='string')throw Error('Missing transcription');ok=true;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({text:data.text}));
 }catch{res.writeHead(502);res.end('Transcription test failed')}});
server.listen(0,'127.0.0.1',()=>{
 const child=cp.spawn(process.execPath,[path.join(__dirname,'boot-smoke.cjs')],{env:{...process.env,TEST_PROXY_TOKEN:token,TEST_PROXY_ENDPOINT:'http://127.0.0.1:'+server.address().port+'/v1',HAITUO_NATIVE_GATE:'paid-asr'},stdio:'inherit'});
 child.on('exit',code=>{server.closeAllConnections();server.close();if(code!==0||requests!==1||!ok)process.exitCode=1});
});
