'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),vm=require('node:vm');
const {install,publishFocus,publishVisibility,resetFocus}=require('../src/app/js/haituo-inprocess-view-security.js');
function setup(){const contents=new EventEmitter,opened=[];contents.setWindowOpenHandler=fn=>contents.popup=fn;install(contents,'file:///app/background.html',url=>opened.push(url));let prevented=0;const navigate=(channel,url)=>contents.emit(channel,{preventDefault:()=>prevented++},url);return{contents,opened,navigate,get prevented(){return prevented}}}
test('internal view permits its own entry document but rejects foreign/file/script navigation',()=>{const x=setup();x.navigate('will-navigate','file:///app/background.html#message');assert.equal(x.prevented,0);for(const url of ['https://example.com','file:///private/key','javascript:alert(1)','file://other-host/app/background.html'])x.navigate('will-navigate',url);assert.equal(x.prevented,4);assert.deepEqual(x.opened,['https://example.com'])});
test('redirects and popups cannot place external pages into the privileged Signal view',()=>{const x=setup();x.navigate('will-redirect','https://example.com/redirect');assert.equal(x.prevented,1);assert.deepEqual(x.contents.popup({url:'https://example.com/popup'}),{action:'deny'});assert.equal(x.opened.length,2)});
test('child Signal view cannot attach a remote webview',()=>{const x=setup();let denied=false;x.contents.emit('will-attach-webview',{preventDefault:()=>denied=true});assert.equal(denied,true)});
test('focus is routed independently per view and replayed after reload without false duplicates',()=>{const first=[],second=[],one={isDestroyed:()=>false,send:(_channel,value)=>first.push(value.args[0])},two={isDestroyed:()=>false,send:(_channel,value)=>second.push(value.args[0])};publishFocus(one,true);publishFocus(one,true);publishFocus(two,false);publishFocus(one,false);publishFocus(two,true);resetFocus(two);publishFocus(two,true);assert.deepEqual(first,[true,false]);assert.deepEqual(second,[false,true,true])});
// Electron keeps an embedded pane's document visible while the shell hides its native view, so the
// published mirror is what Signal's renderer sees. Running the emitted script proves the getters.
function fixture(url='file:///app/background.html'){
 const changes=[],page={window:{},Event:class{constructor(type){this.type=type}}};
 page.document={dispatchEvent:event=>changes.push(['document',event.type])};
 page.window.document=page.document;page.window.dispatchEvent=event=>changes.push(['window',event.type]);
 vm.createContext(page);
 const applied=[];
 const contents=Object.assign(new EventEmitter(),{isDestroyed:()=>false,getURL:()=>url,
  executeJavaScript:async script=>{applied.push(vm.runInNewContext(script,page));return true}});
 return {contents,applied,changes,read:()=>[page.document.visibilityState,page.document.hidden]};
}
test('a hidden pane tells its renderer it is off screen, once per change, and stops at a foreign document',async()=>{
 const settle=()=>new Promise(setImmediate);
 const a=fixture();
 publishVisibility(a.contents,false);await settle();publishVisibility(a.contents,false);await settle();
 assert.deepEqual(a.read(),['hidden',true],'Signal sees a hidden document and gets one visibilitychange');
 assert.deepEqual(a.applied,['hidden'],'a repeated hide is not re-published');
 publishVisibility(a.contents,true);await settle();
 assert.deepEqual(a.read(),['visible',false],'the selected pane reports visible again');assert.deepEqual(a.applied,['hidden','visible']);
 assert.deepEqual(a.changes,[['document','visibilitychange'],['window','visibilitychange'],['document','visibilitychange'],['window','visibilitychange']]);
 resetFocus(a.contents);publishVisibility(a.contents,false);await settle();
 assert.deepEqual(a.read(),['hidden',true],'a reload re-publishes the current state');
 const moved=fixture('https://example.com/steal');
 publishVisibility(moved.contents,false);await settle();
 assert.deepEqual(moved.applied,[],'a pane that left its entry document is never scripted');
 let touched=0;
 publishVisibility({isDestroyed:()=>true,getURL:()=>'',executeJavaScript:()=>{touched++;return Promise.resolve()}},true);await settle();
 assert.equal(touched,0,'a destroyed pane is skipped');
});
