'use strict';
// A partition has its own protocol registry. Serve account files in the backend
// that owns their keys, with pull-based IPC (never buffer an entire video).
const {randomUUID}=require('node:crypto');
const CHANNEL='haituo-signal-media-v1';
const SCHEMES=new Set(['attachment','asset','emoji']);
// Signal 8.39 creates drafts via a streaming PUT to its own v2 handler.
function canWrite(url,method){
 return method==='PUT'&&url.protocol==='attachment:'&&url.host==='v2'&&url.pathname==='/'&&!url.username&&!url.password;
}
// Signal waits for partial-file cleanup before publishing a received image.
// Only forward Signal-generated names to the owning official protocol handler.
function canClean(url,method){
 if(method!=='DELETE'||url.protocol!=='attachment:'||url.host!=='v2'||url.username||url.password||url.hash)return false;
 const kind=url.searchParams.get('disposition');
 if(url.search!=='?disposition='+kind)return false;
 const match=/^\/(?:([0-9a-f]{2})\/)?([0-9a-f]{64})$/.exec(url.pathname);
 if(!match||match[1]&&!match[2].startsWith(match[1]))return false;
 if(kind==='download')return true;
 // Each of these official stores uses a two-character shard and a 32-byte hex name.
 return !!match[1] && ['attachment','draft','temporary','avatarData','sticker'].includes(kind);
}
function createRegistry(){
 const handlers=new Map();
 return {handlers,handle(protocol,scheme,handler){if(!SCHEMES.has(scheme))throw Error('Unsupported media scheme');const result=protocol.handle(scheme,handler);handlers.set(scheme,handler);return result;}};
}
function serve(endpoint,handlers){
 const streams=new Map();
 const send=message=>new Promise((resolve,reject)=>{if(!endpoint.connected)return reject(Error('Backend disconnected'));endpoint.send({type:CHANNEL,...message},error=>error?reject(error):resolve());});
 const close=id=>{const state=streams.get(id);streams.delete(id);state?.abort.abort();state?.upload?.error(Error("Upload cancelled"));state?.resume?.();state?.reader?.cancel().catch(()=>{});};
 const listener=async message=>{
  if(message?.type!==CHANNEL||message.side!=='request'||typeof message.id!=='string')return;
  const {id,op}=message;
  try{
   if(op==='cancel'){close(id);return;}
   if(op==='upload'||op==='uploaded'){
    const state=streams.get(id);
    if(!state?.resume||!state.upload)throw Error('Unexpected media frame');
    const done=state.resume;state.resume=null;
    if(op==='uploaded'){state.upload.close();state.upload=null}
    else{
     if(!(message.data instanceof Uint8Array)||message.data.length>65536)throw Error('Invalid media frame');
     state.upload.enqueue(message.data);
    }
    done();return;
   }
   if(op==='open'){
    if(streams.has(id)||streams.size>=128)throw Error('Media request limit');
    const url=new URL(message.url),scheme=url.protocol.slice(0,-1),handler=handlers.get(scheme);
    const writing=canWrite(url,message.method);
    if(!SCHEMES.has(scheme)||!handler||(!writing&&!canClean(url,message.method)&&!['GET','HEAD'].includes(message.method)))throw Error('Invalid media request');
    const state={abort:new AbortController(),reader:null};streams.set(id,state);
    const options={method:message.method,headers:message.headers,signal:state.abort.signal};
    if(writing){
     options.duplex='half';
     options.body=new ReadableStream({
      start(controller){state.upload=controller},
      pull(){return new Promise((resolve,reject)=>{
       state.resume=resolve;
       send({side:'response',id,op:'read'}).catch(reject);
      })},
      cancel(){state.upload=null;state.resume?.();state.resume=null}
     },{highWaterMark:0});
    }
    const response=await handler(new Request(url,options));
    if(streams.get(id)!==state){await response.body?.cancel();return;}
    state.reader=response.body?.getReader();state.remainder=null;
    await send({side:'response',id,op:'headers',status:response.status,headers:[...response.headers]});
   }else if(op==='pull'){
    const state=streams.get(id);if(!state||state.reading)throw Error('Invalid media stream');state.reading=true;
    let value=state.remainder,done=false;
    if(!value){const result=state.reader?await state.reader.read():{done:true};value=result.value;done=result.done;}
    if(streams.get(id)!==state)return;
    if(done){streams.delete(id);await send({side:'response',id,op:'end'});return;}
    // Bound every IPC frame even when the underlying reader returns a huge buffer.
    const chunk=value.subarray(0,65536);state.remainder=value.length>chunk.length?value.subarray(chunk.length):null;
    state.reading=false;await send({side:'response',id,op:'chunk',data:Buffer.from(chunk)});
   }
  }catch{close(id);await send({side:'response',id,op:'error'}).catch(()=>{});}
 };
 endpoint.on('message',listener);endpoint.once('disconnect',()=>{for(const id of streams.keys())close(id)});
 return {close(){endpoint.removeListener('message',listener);for(const id of streams.keys())close(id)}};
}
function install(session,child){
 const requests=new Map();let disposed=false;
 function send(message){if(disposed||!child.connected)throw Error('Media backend unavailable');child.send({type:CHANNEL,side:'request',...message},error=>{if(error)fail(message.id)});}
 function finish(id){const state=requests.get(id);if(!state)return;clearTimeout(state.timer);state.signal?.removeEventListener('abort',state.abort);requests.delete(id);state.source?.cancel().catch(()=>{});return state;}
 function fail(id){const state=finish(id);if(!state)return;const error=Error('Signal media unavailable');state.reject(error);state.pullReject?.(error);state.controller?.error(error);}
 function arm(id){const state=requests.get(id);clearTimeout(state.timer);state.timer=setTimeout(()=>{try{send({id,op:'cancel'})}catch{}fail(id)},30000);state.timer.unref?.();}
 async function upload(id,state){
  try{
   if(!state.source||state.reading)throw Error('Invalid upload request');
   state.reading=true;arm(id);
   let bytes=state.remaining;
   while(!bytes?.length){
    const result=await state.source.read();
    if(requests.get(id)!==state)return;
    if(result.done){state.source=null;send({id,op:'uploaded'});return}
    bytes=result.value;
   }
   const data=Buffer.from(bytes.subarray(0,65536));
   state.remaining=bytes.length>data.length?bytes.subarray(data.length):null;
   state.reading=false;send({id,op:'upload',data});
  }catch{try{send({id,op:'cancel'})}catch{}fail(id)}
 }
 const listener=message=>{
  if(message?.type!==CHANNEL||message.side!=='response')return;
  const state=requests.get(message.id);if(!state)return;
  clearTimeout(state.timer);
  if(message.op==='read'){void upload(message.id,state);return}
  if(message.op==='headers'){
   const noBody=state.method==='HEAD'||[204,205,304].includes(message.status);
   if(noBody){finish(message.id);try{send({id:message.id,op:'cancel'})}catch{}state.resolve(new Response(null,{status:message.status,headers:message.headers}));return;}
   const body=new ReadableStream({start(controller){state.controller=controller},pull(){return new Promise((resolve,reject)=>{state.pullResolve=resolve;state.pullReject=reject;arm(message.id);try{send({id:message.id,op:'pull'})}catch{fail(message.id)}})},cancel(){finish(message.id);try{send({id:message.id,op:'cancel'})}catch{}}},{highWaterMark:0});
   state.resolve(new Response(body,{status:message.status,headers:message.headers}));
  }else if(message.op==='chunk'){
   state.controller.enqueue(new Uint8Array(message.data));const done=state.pullResolve;state.pullResolve=null;state.pullReject=null;done?.();
  }else if(message.op==='end'){
   finish(message.id);state.controller.close();state.pullResolve?.();
  }else if(message.op==='error')fail(message.id);
 };
 child.on('message',listener);
 const unavailable=()=>{for(const id of requests.keys())fail(id)};
 child.on('exit',unavailable);child.on('disconnect',unavailable);
 for(const scheme of SCHEMES)session.protocol.handle(scheme,request=>new Promise((resolve,reject)=>{
  if(disposed||request.signal?.aborted)return reject(Error('Media request cancelled'));
  const id=randomUUID(),state={resolve,reject,method:request.method,signal:request.signal};
  if(request.method==='DELETE'&&(scheme!=='attachment'||!canClean(new URL(request.url),request.method)))return reject(Error('Invalid attachment cleanup'));
  if(request.method==='PUT'){
   if(scheme!=='attachment'||!canWrite(new URL(request.url),request.method)||!request.body)return reject(Error('Invalid attachment upload'));
   state.source=request.body.getReader();
  }
  state.abort=()=>{try{send({id,op:'cancel'})}catch{}fail(id)};requests.set(id,state);request.signal?.addEventListener('abort',state.abort,{once:true});arm(id);
  try{send({id,op:'open',url:request.url,method:request.method,headers:[...request.headers]})}catch{fail(id)}
 }));
 return {dispose(){if(disposed)return;for(const id of requests.keys()){try{send({id,op:'cancel'})}catch{}fail(id)}disposed=true;child.removeListener('message',listener);child.removeListener('exit',unavailable);child.removeListener('disconnect',unavailable);for(const scheme of SCHEMES)session.protocol.unhandle(scheme);}};
}
module.exports={createRegistry,serve,install};
