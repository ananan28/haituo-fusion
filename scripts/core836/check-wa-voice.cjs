'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../../src/app/js/caisheng-webview-preload.js'),'utf8');
const slice=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);assert(i>=0&&j>i);return src.slice(i,j)};
const capture=slice('async function recordCompleteVoice','function getVoiceMessageMount');
async function check(){
 const media=new EventTarget();let timer,stopTrack=0;Object.assign(media,{duration:311,playbackRate:1,currentTime:0,src:'blob:voice',play:async()=>{},pause:()=>{},captureStream:()=>({getTracks:()=>[{stop:()=>stopTrack++}]})});
 class Recorder{start(){this.state='recording'}stop(){this.state='inactive';this.ondataavailable({data:new Blob(['end'])});this.onstop()}}
 const run=()=>vm.runInNewContext(capture+';recordCompleteVoice(media)',{media,MediaRecorder:Recorder,Blob,setTimeout:(f,ms)=>{timer={f,ms}},clearTimeout:()=>{}});
 let promise=run();assert(timer.ms>311000);media.currentTime=311;media.ended=true;media.dispatchEvent(new Event('ended'));assert.equal(await (await promise).text(),'end');
 promise=run();timer.f();await assert.rejects(promise,/完整语音超时/);assert.equal(stopTrack,2);
 const voice={isConnected:true,before(x){this.line=x},replaceWith(x){this.output=x}},speaker={src:'blob:voice',getAttribute:()=>''};
 let n=0,tries=0,mutes=[],translatedText;
 const e={getAttribute:()=> 'msg1',querySelector:q=>(q==='audio'||q==='audio[src],audio source[src]')?speaker:null};
 const el=()=>({style:{},append(){},remove(){}});
 const opts={voice,e,haituoInvokeModel:(...args)=>opts.ipcRenderer.invoke(...args),toast:()=>{},webFrame:{executeJavaScript:async()=>{}},automaticallyLoadVoiceAudio:async()=>speaker,voiceTrigger:{getBoundingClientRect:()=>({})},document:{querySelectorAll:()=>[],createElement:el},
 ipcRenderer:{invoke:async(ch,arg)=>{if(ch.endsWith('capture-voice-media')){mutes.push(arg.muteOnly);return}
 assert(ch.endsWith('transcribe-audio'));assert.deepEqual([...arg.bytes],[1,2]);n++;return {text:'hello'}}},
 fetchVoiceBlob:async()=>new Blob([new Uint8Array([1,2])],{type:'audio/ogg'}),translateVoiceText:async(t,row)=>{assert.equal(row,e);translatedText=t;assert.deepEqual(mutes,[true,false]);if(++tries===1)throw Error('HTTP 503');return '你好'},
 translationAction:()=>({}),Blob};
 vm.runInNewContext(slice('                const rowId=e.getAttribute','                }, voiceMount.append')+'};',opts);
 const click=()=>voice.onclick({preventDefault(){},stopPropagation(){}});
 await click();assert.equal(voice.line.textContent,'原文：hello');assert.match(voice.textContent,/翻译失败.*503/);
 await click();assert.equal(n,1);assert.equal(tries,2);assert.equal(translatedText,'hello');assert.equal(voice.output.className,'haituo-voice-result');
}
if(!process.versions.electron)check().then(()=>console.log('Voice 311s full/partial recording and translation-only retry passed')).catch(e=>{console.error(e);process.exitCode=1});
else{
 const {app,BrowserWindow}=require('electron');
 app.whenReady().then(async()=>{
  const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});
  try{await w.loadURL('data:text/html,<audio></audio>');
   const bytes=await w.webContents.executeJavaScript(capture+`; (async()=>{
    const n=311*8000,d=new Uint8Array(44+n),v=new DataView(d.buffer);d.set([82,73,70,70]);v.setUint32(4,n+36,true);d.set([87,65,86,69,102,109,116,32],8);v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,8000,true);v.setUint32(28,8000,true);v.setUint16(32,1,true);v.setUint16(34,8,true);d.set([100,97,116,97],36);v.setUint32(40,n,true);d.fill(128,44);d[d.length-1]=17;
    const a=document.querySelector('audio'),loaded=new Promise((ok,no)=>{a.onloadedmetadata=ok;a.onerror=no});a.src=URL.createObjectURL(new Blob([d],{type:'audio/wav'}));await loaded;
    const blob=await fetchVoiceBlob(a);const r=new Uint8Array(await blob.arrayBuffer());return [a.duration,r.length,r[r.length-1]]
   })()`);assert.deepEqual(bytes,[311,44+311*8000,17]);await check();console.log('Native Chromium loaded complete 5:11 voice bytes; retry contract passed');
  }finally{w.destroy()}
 }).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
}
