'use strict';
/*
Retargeted from scripts/legacy/inprocess-view-lifecycle.test.cjs. The preamble sliced the splice's
`register(workspaceId, view) { const contentsId=` .. `\n        dispose(` region out of bundles/main.js and
vm-executed it over a bare `{views,sender,configs,syncData}` context. That registry is now
src/app/js/haituo-child-routes.js → installMain(ctx).state.bridge, so the REAL ported code executes; only the
preamble changed. The assertions and failure messages are untouched.

Re-expressed through the new API (no splice-only text): the old slice closed over the splice's module scope;
installMain closes over the same five maps plus a logger, so setup() builds a ctx whose settings/electron stubs
are inert for this region — register()/dispose() never read config or spawn anything. dispose() additionally
detaches from the main window and rejects in-flight invokes, which the parked suite never exercised because its
slice stopped before that body; both paths are guarded (mainWindow() returns null, pending map is empty).

The sender map is not part of installMain's returned state (`state` carries children/views/readyAccounts/
captchaPending/configs/syncData/bridge/waBootstrap/attachHandler/settingsForwarding), but the ported registerView
deletes from it on destroy (haituo-child-routes.js:617) — so the test recovers the same live Map object through
the bridge accessor that reads it, `configFor(event) -> configs.get(sender.get(event.sender.id))`
(haituo-child-routes.js:559): a registration leaves the id mapped to the workspace name, an eviction answers
undefined. That is the only observable the splice gave for that map, so nothing here invents one.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {install}=require('../src/app/js/haituo-child-routes.js');
function setup(){
  const routes=[];
  const result=install({
    profile:'signal-main',
    electron:{app:new EventEmitter(),ipcMain:{handle(){},on(){},removeHandler(){}},session:{fromPartition:()=>({})},webContents:{getAllWebContents:()=>[]},shell:{openExternal:async()=>{}}},
    settings:{read:()=>({}),snapshot:()=>({}),apply:()=>({ok:true}),redact:value=>value,hooks:{}},
    mainWindow:()=>null,
    windows:[],
    log:{info(){},warn(){},error(){}},
    bridge:{addRoute:(name,fn)=>{routes.push(name);return true}},
  });
  const {bridge}=result.state;
  // senderIdMapped(id) is true while the sender map still routes that webContents id to a workspace.
  const senderIdMapped=id=>bridge.configFor({sender:{id}})!==undefined;
  return{...result.state,routes,senderIdMapped};
}
test('actual view registration can clean up after Electron destroys the webContents getter',()=>{const x=setup(),contents=new EventEmitter;contents.id=42;const view={webContents:contents};x.bridge.register('profile',view);x.configs.set('profile',{});view.webContents=undefined;assert.doesNotThrow(()=>contents.emit('destroyed'));assert.equal(x.views.size,0);assert.equal(x.senderIdMapped(42),false,'the destroyed contents id must no longer route to a workspace');assert.equal(x.configs.size,0)});
test('old view destruction does not delete a replacement profile view or its config',()=>{const x=setup(),old=new EventEmitter,newer=new EventEmitter;old.id=1;newer.id=2;const first={webContents:old},second={webContents:newer};x.bridge.register('profile',first);x.bridge.register('profile',second);const config={profile:'new'};x.configs.set('profile',config);first.webContents=undefined;old.emit('destroyed');assert.equal(x.views.get('profile'),second);assert.equal(x.configs.get('profile'),config);assert.equal(x.senderIdMapped(2),true,'the replacement view keeps its sender route');assert.equal(x.senderIdMapped(1),false,'the destroyed view loses its sender route')});
