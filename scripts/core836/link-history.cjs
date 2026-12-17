'use strict';
// Only the "phone preparing history" stage has a deadline. Once the archive
// is available the stock resume/download, verification and import take over.
module.exports=async function waitForHistory({request,abortSignal,timeout=600000}){
 const until=Date.now()+timeout;
 let failures=0;
 while(Date.now()<until){
  abortSignal?.throwIfAborted();
  const start=Date.now(),remaining=until-start;
  if(remaining<=0)break;
  const seconds=Math.max(1,Math.min(30,Math.ceil(remaining/1000)));
  const limit=AbortSignal.timeout(Math.min(remaining,(seconds+15)*1000));
  const signal=abortSignal?AbortSignal.any([abortSignal,limit]):limit;
  let result;
  try{
   // The transport may be waiting on the registration barrier before it
   // starts its own timer. Bound that wait too, and ignore late responses.
   let cancel;
   const stopped=new Promise((_,reject)=>{
    cancel=()=>reject(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
   });
   try{result=await Promise.race([request(seconds,signal),stopped])}
   finally{signal.removeEventListener('abort',cancel)}
  }catch(error){
   abortSignal?.throwIfAborted();
   const transient=limit.aborted||[-1,408,502,503,504,'ETIMEDOUT','ECONNRESET'].includes(error?.code);
   if(!transient||++failures>3)throw error;
  }
  abortSignal?.throwIfAborted();
  if(result){
   failures=0;
   const {data,response}=result;
   if(response.status===200&&data&&typeof data==='object')return data;
   if(response.status!==204)throw Error('Invalid transfer archive response');
  }
  // Avoid a busy loop on an immediately empty response or a broken connection.
  const delay=Math.min(until-Date.now(),(failures?1000*2**(failures-1):1000)-(Date.now()-start));
  if(delay>0)await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{abortSignal?.removeEventListener('abort',cancel);resolve()},delay);
   function cancel(){clearTimeout(timer);reject(abortSignal.reason)}
   abortSignal?.addEventListener('abort',cancel,{once:true});
  });
 }
 throw Error('Signal history preparation timed out');
};
