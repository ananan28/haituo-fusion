'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const key=require('./existing-profile-key.cjs');
for(const platform of ['win32','darwin'])test('read existing credentials without deleting recovery keys: '+platform,()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ht-upgrade-')),db=path.join(dir,'sql','db.sqlite');
 const a='af'.repeat(32),b='fe'.repeat(32),marker=Buffer.from('only fake bytes, not SQL ciphertext');
 const testKey=(c,dec)=>key(platform,dir,n=>c[n],{decryptString:dec},fs,path);
 const mustStop=fn=>assert.throws(fn,e=>e.code==='HAITUO_EXISTING_PROFILE');
 try{
  assert.equal(testKey({},()=>{}),null);
  mustStop(()=>testKey({key:a},()=>{}));fs.mkdirSync(path.dirname(db));
  fs.writeFileSync(db+'-wal',marker);mustStop(()=>testKey({},()=>{}));fs.unlinkSync(db+'-wal');
  fs.writeFileSync(db,marker);
  const both=Object.freeze({encryptedKey:'abab',key:a});
  assert.equal(testKey(both,()=>{throw Error('locked')}),a);assert.equal(testKey(both,()=>a),a);
  assert.equal(testKey({encryptedKey:'abab'},()=>a),a);assert.equal(testKey({key:a},()=>{}),a);
  mustStop(()=>testKey(both,()=>b));mustStop(()=>testKey({encryptedKey:'abab'},()=>{throw Error('locked')}));
  mustStop(()=>testKey({},()=>{}));assert.deepEqual(fs.readFileSync(db),marker);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('Mac retries only after consent, only once, and never replaces the old ciphertext',()=>{
 const a='af'.repeat(32),cfg=Object.freeze({encryptedKey:'abcd'}),ro={statSync:()=>({size:128,isFile:()=>true})};
 function probe(retry,second){let calls=0,prompts=0;const go=()=>key('darwin','/fixture',n=>cfg[n],{decryptString(data){assert.equal(data.toString('hex'),cfg.encryptedKey);if(++calls===2&&second)return a;throw Error('OS refused')}},ro,path,()=>{prompts++;return retry});
 if(second&&retry)assert.equal(go(),a);else assert.throws(go,e=>e.stage==='KEY_UNLOCK');
 assert.equal(calls,retry?2:1);assert.equal(prompts,1)}
 probe(false,false);probe(true,false);probe(true,true)
});
