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
installCrashIsolation reaches the app through ctx.electron (haituo-child-routes.js:335 registers
`deps.electron.app.on('render-process-gone', …)`), so the EventEmitter that stands in for `app` is handed over
as deps.electron.app — the same object the handler is installed on and the one the tests emit on.
Everything below this comment block is unchanged from the parked suite.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {installCrashIsolation}=require('../src/app/js/haituo-child-routes.js');
function setup(){const app=new EventEmitter,fatal=[],warnings=[],context={electron:{app},log:{warn:(...args)=>warnings.push(args)},onFatal:(...args)=>fatal.push(args),waBootstrap:{owns:contents=>contents?.managed===true}};installCrashIsolation(context);return{app,fatal,warnings}}
test('managed WhatsApp guest crash does not exit the whole app',()=>{const x=setup();x.app.emit('render-process-gone',{}, {managed:true},{reason:'crashed',exitCode:1});assert.equal(x.fatal.length,0);assert.equal(x.warnings.length,1)});
test('Signal, main renderer and unmanaged guests retain fatal-error reporting',()=>{for(const contents of [{},{managed:false}]){const x=setup();x.app.emit('render-process-gone',{},contents,{reason:'crashed',exitCode:1});assert.equal(x.fatal.length,1);assert.equal(x.warnings.length,0)}});
test('clean exit does not create fatal error or recovery warning',()=>{const x=setup();x.app.emit('render-process-gone',{}, {managed:true},{reason:'clean-exit',exitCode:0});assert.equal(x.fatal.length,0);assert.equal(x.warnings.length,0)});
