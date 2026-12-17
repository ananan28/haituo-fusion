'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),bind=require('./translation-input.cjs');
function fixture(cfg={},delayed=false){
 const listeners=new Map,element={addEventListener:(k,fn)=>listeners.set(k,fn),removeEventListener:k=>listeners.delete(k)};
 let source='第一条消息',current=true,resolve;
 const requested=[],shown=[];
 const opts={translateShortcut:'alt-t',...cfg};
 const off=bind({element,settings:()=>opts,active:()=>current,read:()=>source,replace:v=>{source=v},translate:(v,c,p)=>{requested.push(p);return delayed?new Promise(r=>{resolve=r}):Promise.resolve(p==='input'?'First message':'第一条消息')},preview:v=>shown.push(v),hide:()=>{}});
 return {get source(){return source},set source(v){source=v},request:requested,shown,off,opts,set current(v){current=v},resolve:v=>resolve(v),key:(key='t',extras={})=>listeners.get('keydown')({key,altKey:key==='t',preventDefault(){},stopImmediatePropagation(){},...extras}),listeners};
}
test('original editor shortcuts make no translation requests when outgoing back-translation is off',async()=>{global.window={};const f=fixture({backTranslationEnabled:false});await f.key();assert.deepEqual(f.request,[]);assert.equal(f.source,'第一条消息');f.off();assert.equal(f.listeners.size,0);});
test('enabled back translation, IME composition, edited draft and disconnected pane',async()=>{global.window={};const f=fixture({});await f.key('t',{isComposing:true});assert.equal(f.request.length,0);await f.key();assert.deepEqual(f.request,['input','chat']);assert.match(f.shown.at(-1),/^回译：/);f.off();
 for(const action of [x=>x.off(),x=>x.current=false,x=>x.source='另一个草稿']){const g=fixture({},true),p=g.key();action(g);g.resolve('late output');await p;assert.notEqual(g.source,'late output');assert.deepEqual(g.request,['input']);g.off()}});
test('triple space only translates on the configured third key',async()=>{global.window={};const f=fixture({translateShortcut:'triple-space'});for(let i=0;i<2;i++){await f.key(' ');assert.equal(f.request.length,0)}await f.key(' ');assert.deepEqual(f.request,['input','chat']);f.off()});

test('disabled triple space and late replies leave the original draft intact',async()=>{
 global.window={};
 const f=fixture({translateShortcut:'triple-space',spaceTranslationEnabled:false});
 for(let i=0;i<3;i++)await f.key(' ');
 assert.deepEqual(f.request,[]);f.off();
 const h=fixture({translateShortcut:'triple-space',backTranslationEnabled:false});
 for(let i=0;i<3;i++)await h.key(' ');
 assert.deepEqual(h.request,['input']);h.off();
 const g=fixture({},true),pending=g.key();g.opts.backTranslationEnabled=false;g.resolve('late');await pending;
 assert.equal(g.source,'第一条消息');g.off();
});
