'use strict';
// No writes, migrations, or filesystem enumeration. Fallback applies only to an
// existing encrypted Signal database and never to another profile's settings.
module.exports=function previousKey(platform,dir,read,protector,fs,path,offerRetry){
 if(platform!=='win32'&&platform!=='darwin')return null;
 function fail(reason){const e=Error('旧 Signal 数据未能打开，已停止。');e.code='HAITUO_EXISTING_PROFILE';e.stage=reason;throw e}
 function stat(p){try{return fs.statSync(p)}catch(e){if(e.code==='ENOENT')return null;fail('PROFILE_IO')}}
 const file=path.join(dir,'sql','db.sqlite'),base=stat(file);
 if(!base){
  if(stat(file+'-wal')||stat(file+'-shm'))fail('DB_SIDECARS');
  // A credential without its old database is not a fresh profile either.
  let seeded;try{seeded=[read('key'),read('encryptedKey')].some(v=>v!=null&&v!=='')}catch{fail('CONFIG_READ')}
  if(seeded)fail('DB_MISSING');
  return null;
 }
 if(!base.isFile()||base.size<=0)fail('DB_EMPTY');
 const valid=k=>typeof k==='string'&&/^[0-9a-f]{64}$/i.test(k);
 let legacy,blob;
 try{legacy=read('key');blob=read('encryptedKey')}catch{fail('CONFIG_READ')}
 if(typeof blob==='string'&&blob.length>0&&blob.length%2===0&&/^[0-9a-f]+$/i.test(blob)){
  let key;
  const decrypt=()=>protector.decryptString(Buffer.from(blob,'hex'));
  try{key=decrypt()}catch{
   if(!valid(legacy)){
    if(platform!=='darwin'||!offerRetry?.())fail('KEY_UNLOCK');
    try{key=decrypt()}catch{fail('KEY_UNLOCK')}
   }
  }
  if(valid(key)){
   if(valid(legacy)&&key.toLowerCase()!==legacy.toLowerCase())fail('KEY_CONFLICT');
   return key;
  }
 }
 if(valid(legacy))return legacy;
 fail('KEY_UNAVAILABLE');
};
