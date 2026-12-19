'use strict';
// The voice button WhatsApp and Telegram guests attach to each voice row, run offline against the
// real onclick body: microphone, chat and provider access stay untouched, while a lost mute lease,
// a missing 原文 line or a dead copy action cannot pass silently.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../../src/app/js/caisheng-webview-preload.js'),'utf8');
const start=src.indexOf('                const rowId=e.getAttribute?.'),stop=src.indexOf(', voiceMount.append(voice);',start);
assert.ok(start>0&&stop>start,'WhatsApp voice onclick anchors moved');
const body=src.slice(start,stop);
const node=(extra={})=>{const n={remove(){},style:{},children:[],textContent:'',disabled:false,className:'',title:'',
 append(...kids){n.children.push(...kids)},replaceWith(fresh){n.replacement=fresh},
 getBoundingClientRect:()=>({left:4,top:6,width:20,height:10}),querySelector:()=>null,closest:()=>null};return Object.assign(n,extra)};
async function run({audio=false,leaseRefused=false,capture=null,translateError=null}={}){
 const invokes=[],toasts=[],copies=[],paused=[];
 const voice=node({before(n){this.transcript=n}}),voiceTrigger=node(),row=node();
 row.querySelector=selector=>selector==='audio[src],audio source[src]'?(audio?{}:null):/pause/i.test(selector)?(paused.push(selector),null):null;
 const record=(channel,arg)=>{invokes.push({channel,arg});
  if(channel==='caisheng:capture-voice-media'){
   if(arg&&arg.muteOnly===true){if(leaseRefused)throw Error('麦克风静音租约被拒');return undefined}
   if(arg&&'x'in arg){if(!capture)throw Error('no screenshot audio');return capture}
   return undefined}
  if(channel==='caisheng:transcribe-audio')return {text:'hello voice'};
  throw Error('unexpected channel '+channel)};
 const ctx={voice,e:row,voiceTrigger,Uint8Array,Promise,Error,
  ipcRenderer:{invoke:async(channel,arg)=>record(channel,arg)},
  automaticallyLoadVoiceAudio:async()=>({getAttribute:()=> 'audio/ogg'}),
  fetchVoiceBlob:async()=>({arrayBuffer:async()=>Uint8Array.from([1,2]).buffer,type:'audio/ogg'}),
  translateVoiceText:async text=>{if(translateError)throw Error(translateError);return '译：'+text},
  translationAction:(label,title,click,glyph)=>({label,title,click,glyph}),
  copyTranslationText:async(text,kind)=>{copies.push([kind,text])},
  toast:(message,isError)=>toasts.push([message,isError]),
  webFrame:{executeJavaScript:code=>{paused.push(code);return Promise.resolve()}},
  document:{createElement:()=>node()}};
 const helpers=src.slice(src.indexOf('function haituoModelError('),src.indexOf('async function translate(e)'));
 await vm.runInNewContext(helpers+body,ctx);
 await voice.onclick({preventDefault(){},stopPropagation(){}});
 return {voice,invokes,toasts,copies,paused,output:voice.replacement};
}
(async()=>{
 const whole=await run({capture:{ok:true,bytes:[3,4],mimeType:'audio/webm'}});
 assert.deepEqual(whole.invokes.map(i=>i.channel),['caisheng:capture-voice-media','caisheng:capture-voice-media','caisheng:transcribe-audio','caisheng:capture-voice-media']);
 // Arguments cross out of the sandbox realm, so compare plain host copies of them.
 const sent=whole.invokes.map(({arg})=>{const copy={...arg};if(arg.bytes)copy.bytes=Array.from(arg.bytes);return copy});
 assert.deepEqual(sent,[{muteOnly:true},{x:14,y:11},{bytes:[3,4],mimeType:'audio/webm',fileName:'voice.webm'},{muteOnly:false}]);
 const [transcript,translation,actions]=whole.output.children;
 assert.equal(transcript.textContent,'原文：hello voice');assert.equal(translation.textContent,'译文：译：hello voice');
 assert.deepEqual(actions.children.map(a=>a.label),['原文','译文']);
 actions.children.forEach(a=>a.click());
 assert.deepEqual(whole.copies,[['原文','hello voice'],['译文','译：hello voice']]);
 assert.equal(whole.toasts.length,0,'a successful transcription must not complain');
 assert.equal(whole.paused.length,2,'the pause control is clicked and every media element is stopped before the lease returns');

 const blob=await run({audio:true,translateError:'HTTP 503'});
 assert.deepEqual(blob.invokes.map(i=>i.channel),['caisheng:capture-voice-media','caisheng:transcribe-audio','caisheng:capture-voice-media'],'an audio element already in the row skips the screen grab');
 assert.equal(blob.invokes[0].arg.muteOnly,true,'the lease is requested before any capture attempt');
 assert.deepEqual(blob.invokes[1].arg.bytes,new Uint8Array([1,2]),'the downloaded voice file is transcribed instead of a screenshot');
 assert.equal(blob.invokes[1].arg.fileName,'voice.ogg');
 assert.equal(blob.voice.disabled,false,'a failed row must stay clickable');
 assert.equal(blob.voice.transcript.textContent,'原文：hello voice');assert.match(blob.voice.textContent,/翻译失败.*503/);assert.equal(blob.voice.title,'HTTP 503');
 assert.deepEqual(blob.toasts,[['HTTP 503',true]]);assert.equal(blob.output,undefined);

 const refused=await run({leaseRefused:true});
 assert.deepEqual(refused.invokes.map(i=>i.arg.muteOnly),[true],'a lease that was never granted must not be released');
 assert.deepEqual(refused.toasts,[['麦克风静音租约被拒',true]]);
 assert.equal(refused.voice.disabled,false,'the row stays retryable after a refused lease');
 assert.equal(refused.paused.length,0,'a refused lease must not touch the media or the mute state');

 // Success must hand the mute back exactly once, no matter how many capture attempts ran.
 const afterLease=await run({audio:true});
 assert.deepEqual(afterLease.invokes.filter(i=>i.channel==='caisheng:capture-voice-media').map(i=>i.arg.muteOnly),[true,false]);
 assert.deepEqual(afterLease.output.children[2].children.map(a=>a.label),['原文','译文']);
 console.log('WA voice flow: capture, downloaded blob, translate failure and refused mute lease all handled; 原文/译文 render with working copy actions.');
})().catch(e=>{console.error(e);process.exitCode=1});
