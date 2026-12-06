const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('opening 1000 history rows dispatches only visible work; stale jobs stop before IPC',async()=>{
 const observations=new Map(),ctx={IntersectionObserver:class{constructor(cb){this.cb=cb}observe(el){this.el=el;observations.set(el,this.cb)}disconnect(){observations.delete(this.el)}},console};
 const schedule=vm.runInNewContext(fs.readFileSync(require.resolve('./visible-history.cjs'),'utf8')+';htScheduleHistory',ctx);
 let policy=true;const calls=[],finish=[],cancel=[],tick=()=>new Promise(r=>setImmediate(r));
 for(let i=0;i<1000;i++)cancel.push(schedule(i+1,()=>policy,()=>new Promise(resolve=>{calls.push(i);finish.push(resolve)})));
 await tick();assert.deepEqual(calls,[]);
 for(const i of [991,992,993,994,995])observations.get(i)([{isIntersecting:true}]);await tick();assert.deepEqual(calls,[990,991]);
 observations.get(993)([{isIntersecting:false}]);cancel[993]();finish.shift()();await tick();assert.deepEqual(calls,[990,991,994]);
 observations.get(996)([{isIntersecting:true}]);policy=false;for(const f of finish)f();await tick();assert.deepEqual(calls,[990,991,994]);
});
test('WhatsApp overlapping scans share two permits and time-based retry wakes without another mutation',async()=>{
 const src=fs.readFileSync(require.resolve('../../src/app/js/caisheng-webview-preload.js'),'utf8');
 const code=src.slice(src.indexOf('let regionScanBusy'),src.indexOf('const onScreen=item'));
 let timer,due,scans=0;const ctx={scan:()=>scans++,clearTimeout(){},setTimeout:(cb,ms)=>{timer=cb;due=ms;return 1},Date:{now:()=>100}};
 const api=vm.runInNewContext(code+';({reserve,release,retryAt})',ctx),started=[];
 const work=Array.from({length:20},(_,i)=>api.reserve().then(()=>started.push(i)));
 await new Promise(setImmediate);assert.equal(started.length,2);
 for(let i=2;i<20;i++){api.release();await new Promise(setImmediate);assert.equal(started.length,i+1)}await Promise.all(work);
 api.retryAt(800);api.retryAt(900);assert.equal(due,700);api.retryAt(400);assert.equal(due,300);timer();assert.equal(scans,1);
});
