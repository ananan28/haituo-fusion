// Exercise the actual compiled startup and settings expressions. Merely hiding an
// existing Tray would fail this check: a child must never construct the service.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const bundleRequire=s=>require(s.startsWith('../js/')?require('node:path').join(__dirname,'../../src/app/js',s.slice(6)):s);
const src=fs.readFileSync(process.argv[2],'utf8'),factoryText=fs.readFileSync(require.resolve('./signal-accounts.cjs'),'utf8');
function between(a,b){const i=src.indexOf(a),j=src.indexOf(b,i+a.length);assert(i>=0&&j>i,a);return src.slice(i+a.length,j)}
const tray=between('Wy=!0,Gy(),',',await tb([`config.json`');
const change=between('r=n.q(e);','Z.info(`refresh-auto-launch: new value`').replace(/,$/,';');
assert(src.includes('new f.BrowserWindow(htAccounts.windowOptions(g))'));
(async()=>{const awaitable=[];for(const platform of ['win32','darwin']){
 let owners=0,windows=0;
 for(let profile=0;profile<6;profile++){
  const child=profile!==0,p=Object.assign(new EventEmitter(),{platform,argv:child?['app','--caisheng-profile=signal-fixture-'+profile]:['app'],send(){}}),app=new EventEmitter(),policies=[];
  Object.assign(app,{isReady:()=>false,setActivationPolicy:x=>policies.push(x)});
  const module={exports:{}},ipcMain=Object.assign(new EventEmitter(),{handle(){}});
  vm.runInNewContext(factoryText,{module,process:p,require:bundleRequire,__dirname:require('node:path').join(__dirname,'../../src/app/bundles'),Set,Map,WeakMap,WeakSet});const acct=module.exports({app,ipcMain},{},()=>({}));
  const original={show:true,webPreferences:{contextIsolation:true}};
  app.emit('ready');const opts=acct.windowOptions(original);assert.equal(opts.webPreferences,original.webPreferences);
  if(child){assert.equal(opts.show,false);assert.equal(opts.skipTaskbar,true);assert.equal(opts.focusable,false);assert.equal(opts.hiddenInMissionControl,true)}
  else{assert.equal(opts,original);windows++}
  assert.deepEqual(policies,child&&platform==='darwin'?['accessory']:[]);
  const ctx={htAccounts:acct,uh:class{constructor(){owners++}setMainWindow(){}setEnabled(){}},Q:{},Wv:()=>({i18n:{}}),Pv:undefined,Fv:{get:()=>true,set(){}},n:{J:x=>x},r:true};
  awaitable.push(vm.runInNewContext('(async()=>{'+tray+';'+change+';return Pv!==undefined})()',ctx).then(has=>assert.equal(has,!child)));
 }
 assert.equal(owners,1);assert.equal(windows,1);
}
await Promise.all(awaitable);console.log('One tray owner, five background accounts, host preferences unchanged (compiled startup on simulated win32/darwin).');})().catch(e=>{console.error(e);process.exitCode=1});
