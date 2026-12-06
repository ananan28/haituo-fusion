const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createCaptchaRelay,MAIN}=require('../../src/app/js/haituo-captcha-relay.js');
function host(alive=[]){
 const sent=[],ambiguity=[],waiting=new Set(alive);
 return {waiting,sent,ambiguity,relay:createCaptchaRelay({backend:false,
  isAlive:id=>waiting.has(id),sendToChild:(id,token)=>sent.push([id,token]),announce(){},showAmbiguity:ids=>ambiguity.push(ids)})};
}
function child(){
 const announced=[],handled=[];
 return {announced,handled,relay:createCaptchaRelay({backend:true,isAlive:()=>false,sendToChild(){},announce:m=>announced.push(m),showAmbiguity(){}}),
  resolve:token=>handled.push(token)};
}
test('the token goes to the single waiting child',()=>{
 const {relay,sent,ambiguity}=host(['signal-a']);
 relay.claimed('signal-a',7);
 assert.equal(relay.route('tok-7',()=>assert.fail('host must not consume a child challenge')),'signal-a');
 assert.deepEqual(sent,[['signal-a','tok-7']]);assert.equal(relay.pending.size,0);assert.equal(ambiguity.length,0);
});
test('the host answers its own challenge without touching a child',()=>{
 const {relay,sent}=host();
 relay.local(3,()=>assert.fail('not the child resolver'));
 assert.equal(relay.pending.get(MAIN),3);
 let local;assert.equal(relay.route('tok-3',token=>{local=token}),MAIN);
 assert.equal(local,'tok-3');assert.deepEqual(sent,[]);assert.equal(relay.pending.size,0);
});
test('two live waiters are never guessed and stay pending for a retry',()=>{
 const {relay,sent,ambiguity}=host(['signal-a']);
 relay.local(1);relay.claimed('signal-a',2);
 assert.equal(relay.route('tok',()=>assert.fail('nothing may be delivered')),null);
 assert.deepEqual(sent,[]);assert.deepEqual(ambiguity[0].sort(),['signal-a',MAIN].sort());
 assert.equal(relay.pending.size,2,'a rejected token must not consume either claim');
});
test('an account that died while waiting is not a waiter',()=>{
 const {relay,sent}=host(['signal-b']);
 relay.claimed('signal-dead',5);relay.claimed('signal-b',6);
 assert.equal(relay.route('tok-6',()=>assert.fail('host is not waiting')),'signal-b');
 assert.deepEqual(sent,[['signal-b','tok-6']]);
});
test('the exit of an account releases its claim',()=>{
 const {relay,ambiguity}=host();
 relay.claimed('signal-a',9);relay.released('signal-a');
 assert.equal(relay.route('tok',()=>assert.fail('nobody is waiting')),null);
 assert.deepEqual(ambiguity[0],[]);
});
test('a backend announces waiting, finishes, and accepts the routed token',async()=>{
 const {relay,announced,handled}=child();
 const resolve=token=>handled.push(token);
 relay.local(11,resolve);
 assert.deepEqual(announced,[{type:'haituo-captcha-pending',seq:11}]);
 assert.equal(relay.route('late-token',resolve),null,'a link that reaches this process resolves here');
 assert.deepEqual(handled,['late-token']);
 relay.finished(11);
 assert.deepEqual(announced.at(-1),{type:'haituo-captcha-resolved',seq:11});
 relay.local(12,resolve);
 assert.equal(relay.receive({type:'haituo-captcha-response',token:'tok-12'}),true);
 assert.deepEqual(handled,['late-token','tok-12']);
 assert.equal(relay.receive({type:'haituo-captcha-response',token:''}),true);
 assert.equal(relay.receive({type:'haituo-captcha-response',token:12345}),true);
 assert.equal(relay.receive({type:'haituo-captcha-response',token:'x'.repeat(32768)}),true);
 assert.equal(relay.receive({type:'ht836:invoke',channel:'caisheng:translate'}),false);
 assert.deepEqual(handled,['late-token','tok-12'],'malformed tokens never reach the challenge handler');
});
const bundle=path.join(__dirname,'../../.build/core-port/candidate/bundles/main.js');
test('the shipped main process registers waiters and routes the link',{skip:!fs.existsSync(bundle)},()=>{
 const s=fs.readFileSync(bundle,'utf8');
 assert.equal([...s.matchAll(/htAccounts\.captcha\.local\(t\.seq,token=>this\.handleCaptcha\(token\)\)/g)].length,1);
 assert.equal([...s.matchAll(/htAccounts\.captcha\.finished\(t\.seq\)/g)].length,1);
 assert.equal([...s.matchAll(/htAccounts\.captcha\.route\(e\.args\.captchaId,token=>pv\.handleCaptcha\(token\)\)/g)].length,1);
 assert.equal(s.includes('if(captcha.receive(m))return'),true);
 assert.equal(s.includes("if(m?.type==='haituo-captcha-pending'){captcha.claimed(id,m.seq);return}"),true);
});
