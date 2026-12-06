'use strict';
// Execute the updater entry points from the adapted 8.36 main bundle.
const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict');
const main=fs.readFileSync('.build/core-port/candidate/bundles/main.js','utf8');
const enabled=JSON.parse(fs.readFileSync(process.argv[2],'utf8')).updatesEnabled;
assert.equal(enabled,false);
function segment(a,b){const i=main.indexOf(a),j=main.indexOf(b,i+1);assert(i>=0&&j>i&&main.lastIndexOf(a)===i);return main.slice(i,j)}
const source=segment('let $m=!1,eh;', 't.U(),n.Lt(),t.ua(),n.st();const ah=')+
 segment('let htUpdateNotice;', 'f.ipcMain.once(`ready-for-updates`,ay)');
async function probe(platform,policy,backend){
 const handlers=new Map(),Q={isDestroyed:()=>false,webContents:{}};
 let starts=0,dialogs=0,done; class Native{async start(){starts++}}
 const context=vm.createContext({process:{platform},hd:{default:{get:k=>{assert.equal(k,'updatesEnabled');return policy}}},
 Sm:Native,bm:Native,htAccounts:{backend},Q,$_:{error:m=>assert.fail(m)},t:{fo:String},
 f:{app:{isPackaged:true},ipcMain:{handle:(k,v)=>{assert(!handlers.has(k));handlers.set(k,v)}},
 dialog:{showMessageBox:(root,options)=>{assert.equal(root,Q);assert.match(options.message,/海拓安装包/);
 dialogs++;return new Promise(resolve=>{done=resolve})}}}});
 vm.runInContext(source,context);
 await vm.runInContext('th({logger:{info(){}}})',context);
 assert.equal(starts,policy?1:0);
 if(policy){assert.equal(handlers.size,0);return}
 assert.equal(handlers.size,2);
 for(const handler of handlers.values()) await handler({sender:{}});
 assert.equal(dialogs,0);
 const manual=[vm.runInContext('oy()',context),...Array.from(handlers.values(),h=>h({sender:Q.webContents}))];
 assert.equal(dialogs,backend?0:1);if(done)done();await Promise.all(manual);
 if(!backend){const retry=handlers.get('updater/force-check')({sender:Q.webContents});assert.equal(dialogs,2);done();await retry}
 assert.equal(starts,0);
}
(async()=>{for(const os of ['darwin','win32']){
 await probe(os,true,false);await probe(os,enabled,false);await probe(os,enabled,true);
 console.log(os+': upstream positive control, no automatic Signal updater, main menu and retry, child, and duplicate clicks passed');
}})().catch(e=>{console.error(e);process.exitCode=1});
