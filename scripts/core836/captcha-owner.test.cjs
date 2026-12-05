'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const make=require('./captcha-owner.cjs');
function rig(choose=async()=>{throw Error('unexpected prompt')}){
 const children=new Map(),seen=[];let rx;
 const root=make({accounts:{backend:false,onChildMessage:f=>rx=f,forEachChild:f=>children.forEach((v,k)=>f(k,v))},complete:v=>seen.push(['main',v]),choose});
 return {root,seen,child(id){const link=new EventEmitter(),ipc=new EventEmitter();link.connected=true;children.set(id,link);
   link.send=(m,cb)=>{ipc.emit('message',m);cb()};ipc.send=(m,cb)=>{rx(id,link,m);cb()};
   const owner=make({accounts:{backend:true},ipc,complete:v=>seen.push([id,v])});return {owner,link,close(){link.connected=false;children.delete(id);link.emit('disconnect')}}}};
}
test('system callback completes only waiting child; duplicate cannot satisfy next request',async()=>{
 const r=rig(),c=r.child('signal-a');r.child('signal-b');c.owner.waiting();assert(await r.root.callback('first'));r.root.waiting();assert.equal(await r.root.callback('first'),false);assert(await r.root.callback('next'));assert.deepEqual(r.seen,[['signal-a','first'],['main','next']]);
});
test('simultaneous waits require explicit choice; cancellation wakes nobody',async()=>{
 let i=-1;const r=rig(async ids=>i<0?-1:ids.indexOf('signal-b'));const a=r.child('signal-a'),b=r.child('signal-b');a.owner.waiting();b.owner.waiting();
 assert.equal(await r.root.callback('test'),false);assert.deepEqual(r.seen,[]);i=0;assert(await r.root.callback('test'));assert.deepEqual(r.seen,[['signal-b','test']]);
});
test('closed or relaunched child cannot inherit a pending dialog',async()=>{
 let resolve,shown;const opened=new Promise(ok=>shown=ok);const r=rig(()=>{shown();return new Promise(ok=>resolve=ok)}),a=r.child('signal-a');a.owner.waiting();r.root.waiting();
 const action=r.root.callback('old');await opened;a.close();r.child('signal-a').owner.waiting();resolve(0);assert.equal(await action,false);assert.deepEqual(r.seen,[]);
});
test('without a pending challenge a callback is ignored',async()=>{assert.equal(await rig().root.callback('test'),false)});
test('a callback received by a helper is routed by the host',async()=>{const r=rig(),a=r.child('signal-a'),b=r.child('signal-b');a.owner.waiting();await b.owner.callback('test');await new Promise(ok=>setImmediate(ok));assert.deepEqual(r.seen,[['signal-a','test']])});
if(process.env.HT_VERIFY_CAPTCHA_BUNDLE)test('actual assembled main contains registration, coordinator and official completion endpoint',()=>{
 const js=require('node:fs').readFileSync(process.env.HT_VERIFY_CAPTCHA_BUNDLE,'utf8');
 for(const marker of ['this.#e.push(e);htCaptcha.waiting()', 'void htCaptcha.callback(e.args.captchaId)', 'complete:value=>pv.handleCaptcha(value)',make.toString()])assert(js.includes(marker));
});
