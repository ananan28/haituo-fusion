'use strict';
// Only the main desktop process calls this after the original settings storage is ready.
module.exports=async function restoreDefaults(file,fs,decrypt,list,confirm){
 function decoded(raw,encryptedOnly){
  const wrap=JSON.parse(raw);if(wrap?.haituoEncrypted===1){
   const r=decrypt(wrap.data);if(!r.ok)return;return JSON.parse(r.value);
  }
  if(!encryptedOnly)return wrap;
 }
 function hasKey(v,k=''){
  if(Array.isArray(v))return v.some(x=>hasKey(x,k));
  if(v&&typeof v==='object')return Object.entries(v).some(([key,x])=>hasKey(x,key));
  return /apiKeys?$/i.test(k)&&typeof v==='string'&&!!v.trim()&&!v.startsWith('__HAITUO_');
 }
 const backups=list(file).reverse();if(!backups.length)return false;
 let before;try{before=fs.readFileSync(file);const v=decoded(before,false);if(!v||Array.isArray(v)||typeof v!=='object'||hasKey(v))return false}catch{return false}
 for(const backup of backups){
  let bytes;try{if(!fs.lstatSync(backup).isFile())continue;bytes=fs.readFileSync(backup);if(!hasKey(decoded(bytes,true)))continue}catch{continue}
  if(!await confirm()||!fs.readFileSync(file).equals(before))return false;
  // Preserve both the working configuration and the encrypted backup, verbatim.
  const token=require('node:crypto').randomUUID(),undo=file+'.before-recovery-'+token,temp=file+'.restore-'+token;
  fs.writeFileSync(undo,before,{flag:'wx',mode:0o600});
  try{fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600});fs.renameSync(temp,file)}finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
  return true;
 }
 return false;
};
