'use strict';
// System callbacks have no profile identifier. Never infer one from the focused tab.
module.exports=function captchaOwner({accounts,ipc,complete,choose}){
 const main='signal-main', pending=new Map(), used=new Map();
 let local, queue=Promise.resolve(), uncertain=false;
 const uuid=()=>require('node:crypto').randomUUID();
 function live(id,child){
  if(id===main)return child===null;
  let ok=false;accounts.forEachChild((key,current)=>{if(id===key&&current===child&&child.connected)ok=true});
  return ok;
 }
 function forget(id,entry){
  if(pending.get(id)!==entry)return;
  pending.delete(id);
 }
 function remember(id,child,ticket){
  const old=pending.get(id);
  if(old?.ticket===ticket&&old.child===child)return;
  if(old)uncertain=true;
  const entry={child,ticket};pending.set(id,entry);
  if(child){const gone=()=>{if(pending.get(id)===entry){uncertain=true;forget(id,entry)}};
   entry.cleanup=()=>{child.removeListener('disconnect',gone);child.removeListener('exit',gone)};
   old?.cleanup?.();child.once('disconnect',gone);child.once('exit',gone)}
 }
 const valid=t=>typeof t==='string'&&t.length>0&&t.length<=32768;
 function consume(ticket,value){if(!local||ticket!==local||!valid(value))return false;local=null;complete(value);return true}
 if(accounts.backend)ipc.on('message',m=>{if(m?.type==='ht:captcha-finish')consume(m.ticket,m.value)});
 else accounts.onChildMessage((id,child,m)=>{
  if(m?.type==='ht:captcha-callback'&&live(id,child)){void callback(m.value);return}
  if(m?.type==='ht:captcha-wait'&&live(id,child)&&typeof m.ticket==='string'&&/^[a-f0-9-]{36}$/.test(m.ticket))remember(id,child,m.ticket);
 });
 function waiting(){
  if(local)return;local=uuid();
  if(accounts.backend){const ticket=local;ipc.send({type:'ht:captcha-wait',ticket},err=>{if(err&&local===ticket)local=null})}
  else remember(main,null,local);
 }
 async function callback(value){
  if(!valid(value))return false;
  if(accounts.backend){try{await new Promise((ok,no)=>ipc.send({type:'ht:captcha-callback',value},err=>err?no(err):ok()));return true}catch{return false}}
  const choices=[...pending].filter(([id,e])=>live(id,e.child));
  if(!choices.length)return false;
  const ask=choices.length!==1||uncertain;
  const work=async()=>{
   const fingerprint=require('node:crypto').createHash('sha256').update(value).digest('hex');
   if(used.has(fingerprint))return false;
   const index=ask?await choose(choices.map(([id])=>id)):0;
   if(!Number.isInteger(index)||index<0||index>=choices.length)return false;
   const [id,e]=choices[index];if(pending.get(id)!==e||!live(id,e.child))return false;
   if(e.child)await new Promise((resolve,reject)=>e.child.send({type:'ht:captcha-finish',ticket:e.ticket,value},err=>err?reject(err):resolve()));
   else if(!consume(e.ticket,value))return false;
   forget(id,e);e.cleanup?.();used.set(fingerprint,true);if(used.size>256)used.delete(used.keys().next().value);
   return true;
  };
  const result=queue.then(work).catch(()=>false);queue=result;return result;
 }
 return {waiting,callback};
};
