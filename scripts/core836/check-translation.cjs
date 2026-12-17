'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'),os=require('node:os'), Module=require('node:module');
// The generated factory normally lives inside bundles/main.js. Resolve its
// unchanged relative imports from the real 1.6.9 layout in the contract test.
const filename=path.resolve(__dirname,'../../src/app/bundles/__translation-contract.cjs');
const boot=new Module(filename,module);boot.filename=filename;boot.paths=Module._nodeModulePaths(path.dirname(filename));boot._compile(fs.readFileSync(process.argv[2],'utf8'),filename);
const install=boot.exports, tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ht-translate-')), calls=[], registry=new Map(), ss=new WeakMap(),ready=[],mes=[],children=new Map(), changes=[];
const source="How are your legs feeling today? They aren't as painful as they were yesterday, are they?";
const partial="How are your legs feeling today?不像昨天那么痛苦了，是吗？",correct="你的腿今天感觉怎么样？不像昨天那么痛苦了，是吗？";
const requested=[];
const ee={
 app:{getPath:()=>tmp,isReady:()=>true,whenReady:()=>Promise.resolve()},
 safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},
 ipcMain:{handle:(key,fn)=>{assert(!registry.has(key));registry.set(key,fn)}},
 session:{fromPartition(id){assert.equal(id,'haituo-service-network');return{fetch:async(url,init)=>{calls.push(String(url));assert.equal(new URL(url).hostname,'translate.googleapis.com');return new Response(JSON.stringify([[[(()=>{const q=new URL(url).searchParams.get("q"); requested.push(q);return q===source?partial:q==="How are your legs feeling today?"?"你的腿今天感觉怎么样？":"原文的译文"})()]]]),{status:200,headers:{'content-type':'application/json'}})}}}},
 webContents:{getAllWebContents:()=>[{isDestroyed:()=>false,send:(ch,cfg)=>changes.push(cfg)}]},nativeTheme:{},dialog:{showMessageBox:async()=>({response:0})}
};
function event(url,acct) {const session={},frame={url};if(acct)ss.set(session,acct);return {senderFrame:frame,sender:{session,mainFrame:frame}};}
(async()=>{
 await require('./check-windows-settings-recovery.cjs')(process.argv[2]);
 const configFile=path.join(tmp,'Haituo','translation-settings.json');
 fs.mkdirSync(path.dirname(configFile),{recursive:true});
 fs.writeFileSync(configFile,JSON.stringify({haituoEncrypted:1,data:Buffer.from(JSON.stringify({__v:123,blockChineseOutgoing:true,hideTranslationBox:false,chatFontSize:18,incomingBubbleLinked:false,incomingBubbleColor:'#123456',outgoingBubbleColor:'#654321',groqApiKey:'synthetic-old'})).toString('base64')}));
 install({electron:ee,log:console,profile:'signal-main',workspaceForSession:ss.get.bind(ss),setTheme:()=>{},accounts:{forEachChild:fn=>children.forEach((c,k)=>fn(k,c)),onChildReady:fn=>ready.push(fn),onChildMessage:fn=>mes.push(fn)}});
 await new Promise(r=>setImmediate(r));
 const main=event('file:///tmp/synthetic/background.html'),a=event('https://web.whatsapp.com/','fixture-a'),b=event('https://web.whatsapp.com/','fixture-b');
 const invoke=(channel,ev,...args)=>registry.get('caisheng:'+channel)(ev,...args);
 const cfg=await invoke('get-translation-config',main);
 assert.notEqual(cfg.backTranslationEnabled,false);assert.equal(cfg.blockChineseOutgoing,true);assert.equal(cfg.hideTranslationBox,true);
 assert.equal(cfg.chatFontSize,18);assert.equal(cfg.incomingBubbleColor,'#123456');assert.equal(cfg.groqApiKey,'__HAITUO_REDACTED__:groqApiKey');
 const early=[];ready[0]('early',{connected:true,killed:false,exitCode:null,send:m=>early.push(m)});
 assert.equal(early[0].config.groqApiKey,'synthetic-old');assert.equal(early[0].config.outgoingBubbleColor,'#654321');
 // Existing installs reopen with a persisted revision older than startup.
 assert.equal((await invoke('set-translation-config',main,{__v:cfg.__v,openaiApiProfiles:[{model:'fixture',apiKey:'mock'}]})).ok,true);
 const afterModel=await invoke('get-translation-config',a);
 assert.equal(afterModel.openaiApiProfiles[0].model,'fixture');
 assert.equal(afterModel.__v,changes.at(-1).__v);
 await assert.rejects(async()=>invoke('set-translation-config',main,{__v:cfg.__v,chatFontSize:20}),/\u5df2\u88ab\u5176\u4ed6\u7a97\u53e3/u);
 const key='synthetic-api-value-not-a-credential';
 assert.equal((await invoke('set-translation-config',main,{groqApiKey:key,hideTranslationBox:false,blockChineseOutgoing:false,spaceTranslationEnabled:false,autoTranslateIncoming:false,groupBackTranslationEnabled:false,backTranslationEnabled:false})).ok,true);
 const saved=await invoke('get-translation-config',a);
 assert.equal(saved.hideTranslationBox,false);assert.equal(saved.blockChineseOutgoing,false);assert.equal(saved.spaceTranslationEnabled,false);assert.equal(cfg.spaceTranslationEnabled,true);
 assert.equal(saved.groqApiKey,'__HAITUO_REDACTED__:groqApiKey');assert.equal(saved.backTranslationEnabled,false);assert.equal(saved.groupBackTranslationEnabled,false);assert.equal(saved.autoTranslateIncoming,false);
 assert(changes.every(c=>!JSON.stringify(c).includes(key)));
 const payload={text:'Synthetic incoming text',targetLanguage:'zh',provider:'google-free',purpose:'chat',messageId:'sample'};
 assert.equal((await invoke('translate',a,payload)).text,'原文的译文');
 assert.equal((await invoke('translate',a,payload)).text,'原文的译文');assert.equal(calls.length,1);
 assert.equal((await invoke('translate',b,payload)).text,'原文的译文');assert.equal(calls.length,2);
 assert.equal((await invoke('translate',a,{...payload,messageId:'different-chat'})).text,'原文的译文');
 assert.equal(calls.length,3,'different WhatsApp message IDs must not reuse a text-only cache entry');
 assert.equal((await invoke('webview-translate',a,'Synthetic input','en',{purpose:'input',provider:'google-free'})).text,'原文的译文');
 const before=calls.length;
 for(const platform of ['whatsapp','telegram']){
  const domain='https://web.'+platform+(platform==='telegram'?'.org/k/':'.com/');
  for(const suffix of ['a','b']){
   const e=event(domain,platform+'-'+suffix);
   await invoke('webview-translate',e,'same draft','en',{purpose:'input',provider:'google-free'});
   await invoke('webview-translate',e,'same draft','en',{purpose:'input',provider:'google-free'});
  }
 }
 assert.equal(calls.length-before,4,'same-account hits only, no draft reuse across guests');
 assert.equal(new URL(calls[0]).searchParams.get('tl'),'zh');
 assert.equal(new URL(calls.at(-1)).searchParams.get('tl'),'en');
 const incoming={...payload,text:source,targetLanguage:'zh-CN',messageId:'coverage-fixture',localMessageRecord:true};
 assert.equal((await invoke('translate',main,incoming)).text,correct);
 assert.deepEqual(requested.slice(-2),[source,'How are your legs feeling today?']); const count=requested.length;
 assert.equal((await invoke('translate',main,incoming)).text,correct);
 assert.equal(requested.length,count,'only the complete response is reused');
 for (const ev of [event('https://web.whatsapp.com/'),event('https://evil.invalid','fixture-a'),event('about:blank')])await assert.rejects(async()=>invoke('get-translation-config',ev));
 const fake=event('https://web.whatsapp.com/','fixture-a');fake.senderFrame={url:'https://web.whatsapp.com/frame'};await assert.rejects(async()=>invoke('translate',fake,payload));
 const childMessages=[],child={connected:true,killed:false,exitCode:null,send:m=>childMessages.push(m)};children.set('synthetic-child',child);ready[0]('synthetic-child',child);
 assert.equal(childMessages[0].config.groqApiKey,key); // Only trusted native backend receives the real secret.
 mes[0]('synthetic-child',child,{type:'haituo-global-settings-request',requestId:'fixture',config:{...childMessages[0].config,__v:-1}});
 assert.equal(childMessages.at(-1).ok,false);
 console.log('1.6.9 routes: protected settings, disabled switches, secret redaction, admin/guest IPC, actual provider dispatch with a mocked transport, per-workspace WA RAM hits and child snapshot/stale write verified. Synthetic, no real accounts or external API.');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}));
