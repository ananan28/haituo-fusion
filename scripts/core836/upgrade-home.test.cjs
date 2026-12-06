'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),os=require('node:os');
const select=require('./upgrade-home.cjs'),restore=require('./recover-defaults.cjs');
for(const platform of ['win32','darwin'])test(platform+' ownership, prior workspace, empty defaults, independent Signal and explicit override',()=>{
 const tmp=fs.mkdtempSync(p.join(os.tmpdir(),'ht-home-'));try{
 const current=p.join(tmp,'Signal'),legacy=p.join(tmp,'海拓'),ascii=p.join(tmp,'Haituo'),paths={},app={commandLine:{hasSwitch:()=>false},getPath:k=>k==='appData'?tmp:current,setPath:(k,v)=>paths[k]=v};
 fs.mkdirSync(p.join(ascii,'SignalProfiles'),{recursive:true});fs.mkdirSync(p.join(current,'sql'),{recursive:true});
 a.throws(()=>select(app,fs,p,platform),/未标记/);a.deepEqual(paths,{});
 fs.mkdirSync(p.join(current,'Partitions','caisheng-whatsapp-fixture'),{recursive:true});a.equal(select(app,fs,p,platform),current);
 fs.mkdirSync(p.join(legacy,'sql'),{recursive:true});a.equal(select(app,fs,p,platform),legacy);a.deepEqual(paths,{userData:legacy,sessionData:legacy});
 app.commandLine.hasSwitch=()=>true;a.equal(select(app,fs,p,platform),undefined);
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});
test('readable defaults: explicit restore, preserve both versions, never replace configured/current edits',async()=>{
 const tmp=fs.mkdtempSync(p.join(os.tmpdir(),'ht-backup-'));try{
 const f=p.join(tmp,'settings'),bk=f+'.unreadable-1',before='{"targetLanguage":"en"}',old=JSON.stringify({haituoEncrypted:1,data:'offline'}),decrypt=()=>({ok:true,value:JSON.stringify({translationPools:{primary:[{apiKey:'offline-fixture'}]}})});
 fs.writeFileSync(f,before);fs.writeFileSync(bk,old);const run=cb=>restore(f,fs,decrypt,()=>[bk],cb);
 a.equal(await run(()=>false),false);a.equal(await run(()=>{fs.writeFileSync(f,'{}');return true}),false);
 fs.writeFileSync(f,before);a.equal(await run(()=>true),true);a.equal(fs.readFileSync(f,'utf8'),old);a.equal(fs.readFileSync(bk,'utf8'),old);
 const undo=fs.readdirSync(tmp).find(x=>x.includes('.before-recovery-'));a.equal(fs.readFileSync(p.join(tmp,undo),'utf8'),before);
 a.equal(await run(()=>{throw Error('unexpected prompt')}),false);
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});
