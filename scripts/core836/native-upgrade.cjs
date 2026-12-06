'use strict';
// Two separate Electron lifetimes share only a disposable OS userData folder.
// Cookies and safeStorage are real; the cookie and payload are synthetic.
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),a=require('node:assert/strict');
if(!process.versions.electron){
 const exe=require('../../.build/probe/node_modules/electron'),cp=require('node:child_process'),dir=fs.mkdtempSync(p.join(os.tmpdir(),'ht-upgrade-'));
 try{for(const phase of ['old','new']){
 const r=cp.spawnSync(exe,[__filename,phase,dir],{stdio:'inherit',timeout:60000});if(r.error)throw r.error;if(r.status!==0)throw Error('Electron upgrade fixture failed: '+phase);
 }}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:250})}
}else{
 const {app,session,safeStorage}=require('electron'),dir=process.argv.at(-1),phase=process.argv.at(-2),legacy=p.join(dir,'海拓'),later=p.join(dir,'Signal');
 for(const d of [legacy,later])fs.mkdirSync(d,{recursive:true});
 app.setPath('appData',dir);app.setPath('userData',phase==='old'?legacy:later);app.setPath('sessionData',phase==='old'?legacy:later);
 if(phase==='new')a.equal(require('./upgrade-home.cjs')(app,fs,p,process.platform),legacy);
 app.whenReady().then(async()=>{
 a.equal(app.getPath('userData'),legacy);a.equal(app.getPath('sessionData'),legacy);a.ok(safeStorage.isEncryptionAvailable(),'OS secure storage unavailable');
 const ck=session.fromPartition('persist:caisheng-whatsapp-test').cookies,file=p.join(dir,'settings-fixture'),url='https://offline.invalid',value='fixture-not-an-account';
 if(phase==='old'){fs.writeFileSync(file,safeStorage.encryptString(value));await ck.set({url,name:'fixture',value,expirationDate:Date.now()/1000+3600});await ck.flushStore()}
 else{a.equal(safeStorage.decryptString(fs.readFileSync(file)),value);a.equal((await ck.get({url,name:'fixture'}))[0]?.value,value)}
 console.log(process.platform,phase,'native protected settings and workspace fixture OK');app.quit();
 }).catch(e=>{console.error(e.message);app.exit(1)});
}
