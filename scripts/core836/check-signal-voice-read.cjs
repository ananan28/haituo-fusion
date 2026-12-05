'use strict';
// Execute the outgoing renderer bytes with fake browser audio and a virtual clock.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const text=fs.readFileSync(process.argv[2],'utf8');
function section(a,b){const i=text.indexOf(a),j=text.indexOf(b,i);assert(i>=0&&j>i,a);return text.slice(i,j)}
const source=section('async function recordCompleteVoice(','function HaituoInstallSignalVoiceTranscription(')+section('const readAudio = async audio =>','const scan =')+';readAudio(audio)';
async function run(status,mode,range=false){
 const audio=Object.assign(new EventTarget(),{src:'blob:fixture',duration:311,currentTime:0,ended:false,playbackRate:1,play:async()=>{},pause(){}});
 let ms=0,stop=0;audio.captureStream=()=>({getTracks:()=>[{stop(){stop++}}]});
 class R{start(){this.state='recording'}stop(){this.state='inactive';this.ondataavailable({data:new Blob(['recorded'])});this.onstop()}}
 const fetch=async()=>new Response('downloaded',{status,headers:range?{'Content-Range':'bytes 0-2/15'}:{}});
 const timer=(f,n)=>{ms=n;queueMicrotask(()=>{if(mode==='timeout')f();else{audio.currentTime=mode==='early'?10:311;audio.ended=true;audio.dispatchEvent(new Event('ended'))}});return 1};
 const op=vm.runInNewContext(source,{audio,MediaRecorder:R,Blob,fetch,setTimeout:timer,clearTimeout(){}});
 if(mode==='timeout'||mode==='early'){await assert.rejects(op);assert.equal(stop,1);assert(ms>311000);return}
 const result=await op;assert.equal(await result.text(),mode==='download'?'downloaded':'recorded');assert.equal(stop,mode==='download'?0:1);
}
(async()=>{await run(200,'download');await run(200,'early',true);await run(206,'ended');await run(206,'timeout');await run(500,'early');console.log('Signal packaged renderer: complete downloads only; 311s recording, truncation rejection and track cleanup OK')})().catch(e=>{console.error(e);process.exitCode=1});
