'use strict';
const cp=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const root=path.resolve(__dirname,'../..'), tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ht-169-core-'));
const runtime=require(path.join(root,'.build/probe/node_modules/electron'));
const app=path.join(root,'.upstream-inputs/macos/staging/app'),delay=t=>new Promise(r=>setTimeout(r,t));
const diagnoses=new Set();function classify(input){const text=String(input);for(const token of ['MODULE_NOT_FOUND','ReferenceError','TypeError','SyntaxError','ENOENT','EACCES','EPERM','SQLITE','preload-error','ERR_FILE_NOT_FOUND','ERR_BLOCKED_BY_CSP','uncaughtException','UnhandledPromiseRejection','loading screen','No handler registered','not available','not a function','is not defined','Database startup error','Error: ENOENT'])if(text.toLowerCase().includes(token.toLowerCase()))diagnoses.add(token)}
const proc=cp.spawn(runtime,[app,'--user-data-dir='+tmp,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=19347'],{stdio:['ignore','pipe','pipe'],env:{...process.env,NODE_ENV:'production'}});
for(const stream of [proc.stdout,proc.stderr])stream.on('data',classify);
let socket;
(async()=>{
 let target;const until=Date.now()+100000;
 while(Date.now()<until&&!target){if(proc.exitCode!=null)throw Error('Full native app exited before shell: '+proc.exitCode);try{target=(await (await fetch('http://127.0.0.1:19347/json/list',{signal:AbortSignal.timeout(1800)})).json()).find(x=>x.type==='page'&&String(x.url).split('?')[0].endsWith('/background.html'))}catch{};if(!target)await delay(280)}
 if(!target)throw Error('No primary Signal background page on native runner; '+JSON.stringify([...diagnoses]));
 socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise((res,rej)=>{socket.onopen=res;socket.onerror=rej});
 let id=0,waiting=new Map();
 socket.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.method==='Runtime.exceptionThrown')classify(m.params.exceptionDetails.exception?.description);if(waiting.has(m.id)){const cb=waiting.get(m.id);waiting.delete(m.id);cb(m)}};
 socket.send(JSON.stringify({id:++id,method:'Runtime.enable'}));
 async function evaluate(expression){const k=++id;let timer;try{return await new Promise((res,rej)=>{timer=setTimeout(()=>{waiting.delete(k);rej(Error('CDP read timed out'))},4000);waiting.set(k,v=>{if(v.result?.exceptionDetails||v.error)rej(Error('renderer evaluation failed'));else res(v.result?.result?.value)});socket.send(JSON.stringify({id:k,method:'Runtime.evaluate',params:{expression,returnByValue:true}}))})}finally{clearTimeout(timer)}}
 let state={};const deadline=Date.now()+55000;while(Date.now()<deadline){state=await evaluate("(()=>({ready:document.readyState,shell:!!document.querySelector('.CaishengPlatformShell'),rail:!!document.querySelector('button[data-caisheng-tab-workspace]'),native:!!document.querySelector('.CaishengPlatformShell__signal'),body:!!document.body?.innerText?.trim(),loading:!!document.querySelector('.app-loading-screen'),rootNodes:document.body?.childElementCount}))()");if(state.shell&&state.rail&&state.native&&state.body){console.log('FULL_NATIVE_836_ORIGINAL_SHELL',JSON.stringify(state));return}await delay(350)}throw Error('8.36 native root did not render original workspace: '+JSON.stringify(state));
})().catch(e=>{console.error(e.message,JSON.stringify([...diagnoses]));process.exitCode=1}).finally(()=>{socket?.close();if(proc.exitCode===null)proc.kill()});
