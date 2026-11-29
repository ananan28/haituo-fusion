'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const source=fs.readFileSync(path.join(__dirname,'../src/app/bundles/main.js'),'utf8'),a=source.indexOf('const le = () => {'),b=source.indexOf('\nvar ue =',a);assert(a>0&&b>a);
// The crash handler asks the shipped Zoom security module first whether the dying renderer was a
// Zoom surface, so the fixture hands it the real module instead of a stub: a fake that answers
// "not mine" would let a Zoom pane fall through to the WhatsApp branch or the fatal path and the
// test would still look green.
const zoomSecurity=require(path.join(__dirname,'../src/app/js/haituo-zoom-security.js'));
function setup(){const app=new EventEmitter,fatal=[],warnings=[],context={p:{app},process:new EventEmitter,V:{warn:(...args)=>warnings.push(args)},oe:(...args)=>fatal.push(args),ce:value=>value,require:name=>String(name).includes('haituo-zoom-security')?zoomSecurity:{owns:contents=>contents?.managed===true}};vm.runInNewContext(source.slice(a,b)+';le();',context);return{app,fatal,warnings}}
test('managed WhatsApp guest crash does not exit the whole app',()=>{const x=setup();x.app.emit('render-process-gone',{}, {managed:true},{reason:'crashed',exitCode:1});assert.equal(x.fatal.length,0);assert.equal(x.warnings.length,1)});
test('Signal, main renderer and unmanaged guests retain fatal-error reporting',()=>{for(const contents of [{},{managed:false}]){const x=setup();x.app.emit('render-process-gone',{},contents,{reason:'crashed',exitCode:1});assert.equal(x.fatal.length,1);assert.equal(x.warnings.length,0)}});
test('clean exit does not create fatal error or recovery warning',()=>{const x=setup();x.app.emit('render-process-gone',{}, {managed:true},{reason:'clean-exit',exitCode:0});assert.equal(x.fatal.length,0);assert.equal(x.warnings.length,0)});

test('a Zoom pane crash is recovered by the pane, never by quitting Haituo',()=>{const x=setup();const pane={haituoZoomGuest:true,reloads:0,reload(){this.reloads++}};for(let index=0;index<6;index++)x.app.emit('render-process-gone',{},pane,{reason:'crashed',exitCode:1});assert.equal(x.fatal.length,0,'one Zoom pane taking the whole app down is exactly what he would feel');assert.equal(x.warnings.length,0,'and the WhatsApp warning path must not fire for a Zoom surface');assert.equal(pane.reloads,3,'the reload budget is bounded at three, got '+pane.reloads)});
test('the Zoom surface claims the crash before the WhatsApp bootstrap branch',()=>{const region=source.slice(a,b);assert.ok(region.indexOf('recoverGuest')>0&&region.indexOf('recoverGuest')<region.indexOf('haituo-wa-bootstrap'),'order drifted: '+region.slice(0,160))});
