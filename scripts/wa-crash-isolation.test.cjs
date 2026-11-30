'use strict';
/*
Retargeted from scripts/legacy/wa-crash-isolation.test.cjs. The preamble used to read bundles/main.js, slice
`const le = () => {` .. `var ue =` and run it in a vm with the splice's borrowed locals (`p`=electron,
`V`=logger, `oe`=Signal's fatal dialog, `ce`=error coercion). That region now lives in
src/app/js/haituo-child-routes.js → installCrashIsolation(), so the assertions execute the ported code.

Re-expressed through the new API (same behaviour, no splice-only text):
  context.V.warn            -> ctx.log.warn          (deps.log.warn)
  context.oe                -> deps.onFatal          (the splice called Signal's startup fatal dialog)
  context.ce(value)=value   -> installCrashIsolation builds the Error itself: Error(`Reason: …, Exit Code: …`)
  context.require(…).owns   -> waBootstrap stub passed as deps.waBootstrap
installCrashIsolation reaches the app through deps.electron.app and takes over that emitter's `render-process-gone`
slot, so the EventEmitter handed in stands for `app` in three ways at once: it is the object the handler is installed
on, the object the tests emit on, and the object Signal's own bundle would register its fatal listener on. The tests
below drive all three, because run 46529710946 was not lost in the ownership decision — that part answered correctly
and printed first — it was lost in the assumption that a handler which runs first can veto the handler that runs
second. It cannot: node:events copies the array before calling into it. `handOverCore()` is the stand-in for the
listener whose stack hung step 13 (`oe` → dialog.showMessageBoxSync → app.exit(1)), and every entry in `core` is a
renderer death the layer failed to contain.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {installCrashIsolation}=require('../src/app/js/haituo-child-routes.js');
function setup(options={}){const app=options.sealed?Object.seal(new EventEmitter()):new EventEmitter,fatal=[],warnings=[],core=[],context={electron:{app},log:{warn:(...args)=>warnings.push(args)},onFatal:(...args)=>fatal.push(args),waBootstrap:{owns:contents=>contents?.managed===true}};const counts=installCrashIsolation(context);return{app,fatal,warnings,core,counts,handOverCore(){app.on('render-process-gone',(...args)=>core.push(args))}}}
const guest={managed:true,id:7,getType:()=>'webview',getURL:()=>'https://web.whatsapp.com/haituo-startup-fixture?slot=5'};
test('managed WhatsApp guest crash does not exit the whole app',()=>{const x=setup();x.app.emit('render-process-gone',{}, {managed:true},{reason:'crashed',exitCode:1});assert.equal(x.fatal.length,0);assert.equal(x.warnings.length,1)});
test('Signal, main renderer and unmanaged guests retain fatal-error reporting',()=>{for(const contents of [{},{managed:false}]){const x=setup();x.app.emit('render-process-gone',{},contents,{reason:'crashed',exitCode:1});assert.equal(x.fatal.length,1);assert.equal(x.warnings.length,0)}});
test('clean exit does not create fatal error or recovery warning',()=>{const x=setup();x.app.emit('render-process-gone',{}, {managed:true},{reason:'clean-exit',exitCode:0});assert.equal(x.fatal.length,0);assert.equal(x.warnings.length,0)});

/* Run 46529710946, macOS step 13: the layer's own line printed, then `Render process is gone: Error: Reason: killed,
 * Exit Code: 2` from `bundles:///main.js:12:2286`, then the main loop never came back — report frozen at 15,009 ms
 * against a 90,000 ms launcher budget. That address is the frozen core's app-level listener, and it was registered
 * separately from ours, so ours running first bought nothing. These are the gates that make the same shape fail here
 * instead of in a CI run.
 */
test('the fatal listener the core registers later is handed nothing for a guest this layer owns',()=>{
  const x=setup();x.handOverCore();
  assert.equal(x.counts.seam,'absorbed','the takeover is installed by wrapping registration, not by hoping to win the emit');
  assert.equal(x.counts.absorbed,1,'the core listener joined this layer’s chain instead of the emitter: '+x.counts.absorbed);
  assert.equal(x.app.listenerCount('render-process-gone'),1,'and the emitter holds exactly one listener for the event');
  x.app.emit('render-process-gone',{},guest,{reason:'killed',exitCode:2});
  assert.deepEqual(x.core,[],'step 13 is this assertion failing: the core’s handler reached a guest this layer owns');
  assert.equal(x.counts.delegated,0);assert.equal(x.warnings.length,1);assert.equal(x.fatal.length,0);
  /* Everything else must keep the behaviour 1.6.9 shipped: the core sees it, with the arguments untouched. */
  const stranger={id:12,getType:()=>'window',getURL:()=>''};
  x.app.emit('render-process-gone',{tag:'event'},stranger,{reason:'crashed',exitCode:5});
  assert.deepEqual(x.core,[[{tag:'event'},stranger,{reason:'crashed',exitCode:5}]],'a death this layer does not own is delegated verbatim');
  assert.equal(x.fatal.length,1);assert.equal(x.counts.delegated,1);assert.equal(x.warnings.length,1,'delegation is not a recovery, so it does not log one');
});
test('a listener already on the emitter when this layer installs is absorbed too',()=>{
  /* The other registration order — the core wins the race — has to end in the same place, because which of them ran
   * first is a detail of when bundles/main.js evaluates, and 1.7.x must not depend on it. */
  const app=new EventEmitter(),core=[],fatal=[],warnings=[];
  app.on('render-process-gone',(...args)=>core.push(args));
  const counts=installCrashIsolation({electron:{app},log:{warn:(...args)=>warnings.push(args)},onFatal:(...args)=>fatal.push(args),waBootstrap:{owns:c=>c?.managed===true}});
  assert.equal(counts.absorbed,1,'the pre-existing listener was taken out of the emitter and into the chain');
  assert.equal(app.listenerCount('render-process-gone'),1);
  app.emit('render-process-gone',{},guest,{reason:'killed',exitCode:2});
  assert.deepEqual(core,[],'and an owned guest still stops at this layer: '+core.length+' calls');
  app.emit('render-process-gone',{},{}, {reason:'crashed',exitCode:1});
  assert.equal(core.length,1,'while the owner still gets its own death reported');
});
test('a stopImmediatePropagation on the event is not what keeps the core out',()=>{
  /* The first draft of the rewrite relied on this call and was wrong, so the shape that hung step 13 is replayed with
   * a real event object: whatever the event does, the outcome has to come from the takeover. */
  const x=setup();x.handOverCore();
  const event={stopped:0,stopImmediatePropagation(){this.stopped+=1}};
  x.app.emit('render-process-gone',event,guest,{reason:'killed',exitCode:2});
  assert.deepEqual(x.core,[],'the owned guest is contained without the event object deciding anything');
  assert.equal(event.stopped,0,'and the handler does not reach for the veto that node:events ignores here');
});
test('once and removeListener keep working for listeners that live in the chain',()=>{
  const x=setup();const once=[];
  x.app.once('render-process-gone',(...args)=>once.push(args));
  assert.equal(x.counts.absorbed,1);assert.equal(x.app.listenerCount('render-process-gone'),1,'a once listener is not put on the emitter either');
  const first={id:1,getType:()=>'window'},second={id:2,getType:()=>'window'};
  x.app.emit('render-process-gone',{},first,{reason:'crashed',exitCode:1});
  x.app.emit('render-process-gone',{},second,{reason:'crashed',exitCode:1});
  assert.deepEqual(once.map(args=>args[1]),[first],'once means once inside the chain as well as on the emitter');
  const kept=[];x.app.on('render-process-gone',(...args)=>kept.push(args));
  /* A listener added and then removed through the wrapped methods must be gone from the chain, not held back
   * by it: throwing makes any call the difference between passing and failing. */
  const listener=()=>{throw Error('a listener that was removed must not run')};
  x.app.on('render-process-gone',listener);x.app.off('render-process-gone',listener);
  x.app.emit('render-process-gone',{}, {id:3},{reason:'crashed',exitCode:1});
  assert.equal(kept.length,1,'the survivor of the removed listener is handed the third death');
  assert.equal(x.counts.delegated,2,'once + survivor, and the removed listener is not among them: '+x.counts.delegated);
});
test('the isolation line names the dead contents, the reason and the takeover in the one argument the logger keeps',()=>{
  const x=setup();x.handOverCore();
  x.app.emit('render-process-gone',{},guest,{reason:'killed',exitCode:2});
  assert.equal(x.warnings.length,1);
  assert.deepEqual(x.warnings[0].length,1,'haituo-boot.js logs `message => note("layer: " + message)` and drops the rest');
  const line=x.warnings[0][0];
  assert.match(line,/type=webview id=7 /u,'the report has to say which renderer died: '+line);
  assert.ok(line.includes('page=https://web.whatsapp.com/haituo-startup-fixture'),'and where it was: '+line);
  assert.ok(!line.includes('slot=5'),'without carrying the query along: '+line);
  for(const needle of ['reason=killed','exitCode=2','seam=absorbed','absorbed=1'])assert.ok(line.includes(needle),'and the takeover state: '+line);
});
test('an unreadable contents is reported as unreadable, not as a crash of the report',()=>{
  const x=setup();
  const destroyed={managed:true,id:99,getType(){throw Error('Object has been destroyed')}};
  x.app.emit('render-process-gone',{},destroyed,{reason:'crashed',exitCode:1});
  assert.match(x.warnings[0][0],/type=\(unreadable\)/u,'a torn-down contents still gets a line: '+x.warnings[0][0]);
  assert.equal(x.fatal.length,0,'and it is still an owned guest, so it is still isolated');
});
test('an app object that cannot host a listener says so instead of pretending to isolate',()=>{
  const warnings=[];
  const counts=installCrashIsolation({electron:{app:{}},log:{warn:(...args)=>warnings.push(args)},onFatal:()=>{},waBootstrap:{owns:()=>true}});
  assert.equal(warnings.length,1);assert.match(warnings[0][0],/crash isolation not installed/u,warnings[0][0]);
  assert.equal(counts.seam,'none','and the counts admit there is no seam at all');
});
test('a sealed emitter reports seam=direct, which is the weak position step 13 died in',()=>{
  /* Wrapping can be refused. The isolation still registers and still isolates its own guests, but the core keeps a
   * live listener of its own, and the shipped line has to say `seam=direct` so a later green step is not read as a
   * passing one. */
  const x=setup({sealed:true});x.handOverCore();
  assert.equal(x.counts.seam,'direct');assert.equal(x.app.listenerCount('render-process-gone'),2,'both listeners are on the emitter');
  x.app.emit('render-process-gone',{},guest,{reason:'killed',exitCode:2});
  assert.equal(x.core.length,1,'which is exactly the failure run 46529710946 measured, and the log now names it');
  assert.ok(x.warnings[0][0].includes('seam=direct'),x.warnings[0][0]);
});
