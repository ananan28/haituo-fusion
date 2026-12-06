'use strict';
// Run the emitted Windows recovery functions on a disposable directory. No real OS keys.
module.exports=async function verify(modulePath){
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),assert=require('node:assert/strict');
 const all=fs.readFileSync(modulePath,'utf8'),start=all.indexOf('function haituoListProtectedBackups('),write=all.indexOf('function haituoProtectedWrite(',start),end=all.indexOf('\n}',write)+2;
 assert(start>=0&&write>start&&end>write);
 for(const platform of ['darwin','win32'])for(const mode of ['blocked','backup-only','recoverable','corrupt-envelope']){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-config-test-'));
  try{
   const Qp=path.join(temp,'translation-settings.json'),backup=Qp+'.unreadable-1000',blob=JSON.stringify({haituoEncrypted:1,data:'RklYVFVSRQ=='});
   fs.writeFileSync(backup,blob);if(mode==='blocked')fs.writeFileSync(Qp,blob);if(mode==='corrupt-envelope')fs.writeFileSync(Qp,JSON.stringify({haituoEncrypted:1,data:''}));
   const ctx={require,m:fs,s:path,process:{platform},Qp,$u:'signal-main',HaituoTranslationCachePath:path.join(temp,'cache'),HaituoProtectedReadOk:new Set(),HaituoProtectedDeferred:new Map(),HaituoProtectedBlockedFiles:new Set(),X:{info(){},warn(){},error(){}},p:{dialog:{showMessageBox:async()=>({response:0})}},haituoAppReady:()=>true,haituoProtectedDescribeError:()=>'fixture',haituoDecryptProtectedPayload:()=>({ok:false}),haituoDecryptAfterReady:async()=>mode==='recoverable'?{ok:true,value:'{"fixture":true}'}:{ok:false},haituoApplyTranslationConfig:cfg=>{assert.equal(cfg.fixture,true);fs.writeFileSync(Qp,'recovered-fixture')}};
   vm.runInNewContext(all.slice(start,end),ctx);ctx.haituoProtectedRead(Qp,{});
   assert.equal(ctx.haituoProtectedWrite(Qp,{}),false);
   await ctx.haituoRecoverDeferredProtectedReads();
   if(mode==='recoverable')assert.equal(fs.readFileSync(Qp,'utf8'),'recovered-fixture');
   else {assert.equal(ctx.haituoProtectedWrite(Qp,{}),false);assert.equal(fs.existsSync(Qp),mode==='blocked'||mode==='corrupt-envelope');if(mode==='blocked')assert.equal(fs.readFileSync(Qp,'utf8'),blob)}
   assert.equal(fs.readFileSync(backup,'utf8'),blob);
  }finally{fs.rmSync(temp,{recursive:true,force:true})}
 }
};
