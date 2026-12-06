'use strict';
// Offline contract test for the linked 1.6.9 callbacks. No microphone, chat or provider access.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module');
const file=path.resolve(__dirname,'../../src/app/bundles/__fixture.cjs'),mod=new Module(file,module);
mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));mod._compile(fs.readFileSync(process.argv[2],'utf8'),file);
const handlers=new Map(),surface=new Map(),workspaces=new WeakMap(),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ht-voice-test-'));
const frame=url=>({url});function event(url,id){const mainFrame=frame(url),session={};if(id)workspaces.set(session,id);
 let muted=false;return {senderFrame:mainFrame,sender:{session,mainFrame,isAudioMuted:()=>muted,setAudioMuted:v=>{muted=v}}}}
const main=event('file:///tmp/demo/background.html'),a=event('https://web.whatsapp.com/','demo-a'),b=event('https://web.whatsapp.com/','demo-b');let n=0;let expectedEndpoint='https://api.groq.com/openai/v1/audio/transcriptions',expectedModel='whisper-large-v3-turbo';
const ee={app:{getPath:()=>tmp,isReady:()=>true,whenReady:()=>Promise.resolve()},safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},
 ipcMain:{handle:(k,fn)=>handlers.set(k,fn)},nativeTheme:{},webContents:{getAllWebContents:()=>[]},dialog:{showMessageBox:async()=>({response:0})},
 session:{fromPartition:()=>({fetch:async(url,init)=>{assert.equal(String(url),expectedEndpoint);assert.equal(init.body.get('model'),expectedModel);n++;return new Response(JSON.stringify({text:'fixture transcript'}),{status:200})}})}};
const registered=new WeakMap();const accounts={workspaceFor:e=>registered.get(e.senderFrame)||null,forEachChild(){},onChildReady(){},onChildMessage(){},onVoiceSurface:(k,fn)=>surface.set(k,fn)};
const invoke=(ch,e,...args)=>handlers.get('caisheng:'+ch)(e,...args);
(async()=>{
 mod.exports({electron:ee,accounts,getRoot:()=>({webContents:main.sender}),log:console,profile:'signal-main',workspaceForSession:s=>workspaces.get(s),setTheme(){}});
 await new Promise(r=>setImmediate(r));assert.equal(n,0);assert.deepEqual([...surface.keys()],['caisheng:activate-voice-control','caisheng:capture-voice-media','caisheng:transcribe-audio']);
 const mute=(ev,v)=>invoke('capture-voice-media',ev,{muteOnly:v});
 await mute(a,true);await mute(a,true);await mute(a,false);assert.equal(a.sender.isAudioMuted(),true);assert.equal(b.sender.isAudioMuted(),false);await mute(a,false);assert.equal(a.sender.isAudioMuted(),false);
 b.sender.setAudioMuted(true);await mute(b,true);await mute(b,false);assert.equal(b.sender.isAudioMuted(),true);
 for(const e of [event('file:///tmp/foreign.html'),event('https://web.whatsapp.com/'),{...a,senderFrame:frame('https://web.whatsapp.com/frame')}])await assert.rejects(async()=>mute(e,true));
 await invoke('set-translation-config',main,{groqApiKey:'offline-test-only',voiceTranscriptionProvider:'groq'});
 const media={bytes:[3,2,1],mimeType:'audio/ogg'};
 assert.equal((await invoke('transcribe-audio',a,media)).text,'fixture transcript');assert.equal((await invoke('transcribe-audio',a,media)).cached,true);
 assert.equal((await invoke('transcribe-audio',b,media)).cached,false);assert.equal(n,2);
 await assert.rejects(async()=>invoke('transcribe-audio',a,{bytes:[]}));assert.equal(n,2);
 const c=event('file:///tmp/demo/background.html'),d=event('file:///tmp/demo/background.html');
 registered.set(c.senderFrame,'signal-test-A');registered.set(d.senderFrame,'signal-test-B');
 const transcribe=surface.get('caisheng:transcribe-audio');
 assert.equal((await transcribe(c,media)).cached,false);assert.equal((await transcribe(c,media)).cached,true);
 assert.equal((await transcribe(d,media)).cached,false);assert.equal(n,4);
 await assert.rejects(async()=>transcribe(event('file:///tmp/demo/background.html'),media));
 await assert.rejects(async()=>transcribe({...c,senderFrame:d.senderFrame},media));assert.equal(n,4);
 expectedEndpoint='https://openai-fixture.invalid/v1/audio/transcriptions';expectedModel='asr-test';
 await invoke('set-translation-config',main,{voiceTranscriptionProvider:'openai',openaiVoiceApiKey:'fixture',openaiVoiceEndpoint:'https://openai-fixture.invalid/v1',openaiVoiceModel:expectedModel});
 assert.equal((await transcribe(c,media)).cached,false);assert.equal((await transcribe(c,media)).cached,true);
 const cfg={voiceTranscriptionProvider:'keppl',kepplApiKey:'offline-test-only',kepplEndpoint:'https://example.invalid/v1',kepplModel:'model1'};
 expectedEndpoint=cfg.kepplEndpoint+'/audio/transcriptions';expectedModel='model1';
 await invoke('set-translation-config',main,cfg);assert.equal((await transcribe(c,media)).cached,false);assert.equal((await transcribe(c,media)).cached,true);
 for(const change of [{kepplModel:'model2'},{kepplEndpoint:'https://another.invalid/v1'},{kepplApiKey:'local-rotated'}]){
  Object.assign(cfg,change);expectedEndpoint=cfg.kepplEndpoint+'/audio/transcriptions';expectedModel=cfg.kepplModel;
  await invoke('set-translation-config',main,cfg);assert.equal((await transcribe(c,media)).cached,false);assert.equal((await transcribe(c,media)).cached,true)
 }
 console.log('Voice synthetic contract passed: no implicit upload, same-account hits, cross-account isolation, mute leases, origin/frame checks.');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}));
