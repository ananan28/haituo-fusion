'use strict';
// Every runtime module the 1.6.9 shell shipped must either still be reachable from the built
// bundles or be recorded below with the reason it no longer applies. This is what keeps a renamed
// anchor from silently dropping a feature: the seal proves the bytes shipped, this proves they run.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),bundles=path.join(root,'.build/core-port/candidate/bundles'),js=path.join(root,'src/app/js');
const lock=JSON.parse(fs.readFileSync(path.join(__dirname,'lock.json'),'utf8'));
const OBSOLETE={
 // A hidden probe window used to measure whether canvas capture survives a per-partition profile.
 // The 8.37 host keeps the hashed --haituo-canvas-profile argument it produced, and the capture
 // stack itself is gated by the screenshot and capture-failure suites.
 'haituo-canvas-only.js':'environment probe; the profile token and capture path stay wired',
 // 1.6.9 defined haituoLocalChatStore/haituoLocalChatAccount and never called either; the live
 // translation cache is haituo-message-translations.js, which the host bundle does require.
 'haituo-local-chat-records.js':'unreached even in 1.6.9; replaced by haituo-message-translations.js',
 'haituo-local-chat-view.js':'renderer for the unreached local chat store above',
 'haituo-wa-identity.js':'dependency of the unreached local chat view',
 'haituo-wa-node-hooks.js':'dependency of the unreached local chat view',
 'haituo-wa-resident.js':'dependency of the unreached local chat view',
 'haituo-wa-translation-store.js':'dependency of the unreached local chat store',
 // Only ever loaded into a fixture window to prove the scroll helper; no shipped call site.
 'haituo-scroll.js':'fixture-only self-check, never reached from a real window',
 // Test harness behind HAITUO_WA_GUEST_TEST=1, driven directly by the offline suites.
 'haituo-wa-guest-fixture.js':'test-only guest harness, loaded by the harnesses themselves',
 // 8.37 already maps a --start-in-tray launch onto the tray setting, so the window options
 // already resolve to a hidden start and the second-instance handler inherits that policy.
 'haituo-window-guards.js':'upstream 8.37 honours --start-in-tray when it builds window options',
 // Signal 8.37 no longer calls navigator.keyboard.getLayoutMap anywhere in its bundles, so the
 // tolerant wrapper has nothing to replace. The suite still pins the module's own behaviour.
 'haituo-startup-keyboard.js':'the keyboard layout API it wrapped is gone from the 8.37 renderer'
};
// Seeds are only the bundles that actually ship: the probe host is a build-time fixture.
const files=[];
(function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true}))if(e.isDirectory())walk(path.join(dir,e.name));else if(e.name.endsWith('.js'))files.push(path.join(dir,e.name))})(bundles);
if(!files.length)throw Error('No built bundles to inspect: '+bundles);
const sources=new Map();
for(const f of fs.readdirSync(js))if(f.endsWith('.js')||f.endsWith('.html'))sources.set(f,fs.readFileSync(path.join(js,f),'utf8'));
const shipped=[...new Set(Object.keys(lock.sealed).filter(k=>k.startsWith('js/')).map(k=>path.basename(k)))];
assert.ok(shipped.length>=25,'Sealed runtime module list looks truncated: '+shipped.length);
// A module counts as wired only when something loads it by name: require('./x'), require(`x.js`),
// or path.join(dir,'js',`x.js`). A passing mention in prose does not make a feature reachable.
const mentions=new Map(shipped.map(name=>{
 const stem=name.replace(/\.js$/,'');
 return [name,new RegExp(`["'\`/]${stem}["'\`]|["'\`/]${stem}\\.js`)];
}));
const reachable=new Set();
const queue=files.map(f=>fs.readFileSync(f,'utf8'));
for(const text of queue)for(const [name,mention] of mentions)if(!reachable.has(name)&&mention.test(text)){reachable.add(name);queue.push(sources.get(name)||'')}
const unknown=shipped.filter(n=>!reachable.has(n)&&!Object.hasOwn(OBSOLETE,n));
const stale=shipped.filter(n=>Object.hasOwn(OBSOLETE,n)&&reachable.has(n));
assert.deepEqual(unknown,[],'Shipped but never reachable from the built bundles: '+unknown.join(', '));
assert.deepEqual(stale,[],'Recorded as obsolete yet now reachable again — drop the ledger entry: '+stale.join(', '));
for(const name of Object.keys(OBSOLETE)){
 assert.ok(shipped.includes(name),'Obsolete ledger names a module that no longer ships: '+name);
 assert.ok(OBSOLETE[name].length>30,'Every obsolete module needs a real reason: '+name);
}
console.log(`Module wiring: ${reachable.size} of ${shipped.length} runtime modules reachable from the built bundles; ${Object.keys(OBSOLETE).length} recorded with reasons.`);
