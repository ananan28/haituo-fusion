'use strict';
// No writes, migrations, or filesystem enumeration. Fallback applies only to an
// existing encrypted Signal database and never to another profile's settings.
module.exports=function previousKey(platform,dir,read,protector,fs,path){
 if(platform!=='win32'&&platform!=='darwin')return null;
 function fail(){const e=Error('无法读取此账号原有的 Signal 数据或解锁密钥。已停止打开，未重置数据库。请在原系统用户下解锁系统钥匙串或恢复原备份。');e.code='HAITUO_EXISTING_PROFILE';throw e}
 function stat(p){try{return fs.statSync(p)}catch(e){if(e.code==='ENOENT')return null;fail()}}
 const file=path.join(dir,'sql','db.sqlite'),base=stat(file);
 if(!base){
  if(stat(file+'-wal')||stat(file+'-shm'))fail();
  // A credential without its old database is not a fresh profile either.
  let seeded;try{seeded=[read('key'),read('encryptedKey')].some(v=>v!=null&&v!=='')}catch{fail()}
  if(seeded)fail();
  return null;
 }
 if(!base.isFile()||base.size<=0)fail();
 const valid=k=>typeof k==='string'&&/^[0-9a-f]{64}$/i.test(k);
 let legacy,blob;
 try{legacy=read('key');blob=read('encryptedKey')}catch{fail()}
 if(typeof blob==='string'&&blob.length>0&&blob.length%2===0&&/^[0-9a-f]+$/i.test(blob)){
  let key;try{key=protector.decryptString(Buffer.from(blob,'hex'))}catch{}
  if(valid(key)){
   if(valid(legacy)&&key.toLowerCase()!==legacy.toLowerCase())fail();
   return key;
  }
 }
 if(valid(legacy))return legacy;
 fail();
};
