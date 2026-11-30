'use strict';
// Version identity of a 1.7.5 release: Signal's protocol version, Haituo's release version, and the shipped
// badge must be three separate, verified things. This runs scripts/build.py's real stamping function instead
// of re-implementing it, and also proves the stamp fails loudly when the badge it must overwrite is gone.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
const project=JSON.parse(fs.readFileSync(path.join(root,'project.json'),'utf8'));
const upstream=JSON.parse(fs.readFileSync(path.join(root,'scripts/signal-upstream.json'),'utf8'));
const python=process.platform==='win32'?'python':'python3';

function stage(){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-version-'));
  const app=path.join(tmp,'app');
  fs.mkdirSync(path.join(app,'js'),{recursive:true});
  fs.copyFileSync(path.join(root,'src/app/package.json'),path.join(app,'package.json'));
  fs.copyFileSync(path.join(root,'src/app/js/caisheng-webview-preload.js'),path.join(app,'js/caisheng-webview-preload.js'));
  return {tmp,app};
}
function stamp(app,target){
  return cp.spawnSync(python,['scripts/build.py','--stamp-versions',app,'--target',target],{cwd:root,encoding:'utf8',timeout:60000});
}

test('the release version and the Signal protocol version are different numbers',()=>{
  for(const key of ['windows','macos']){
    assert.match(project.versions[key],/^\d+\.\d+\.\d+$/u,`project.json versions.${key} must be a plain x.y.z`);
    assert.notEqual(project.versions[key],project.signalProtocolVersion,`versions.${key} may not collide with the protocol version`);
  }
  assert.equal(project.versions.windows,project.versions.macos,'one release ships the same number on both platforms');
  assert.equal(upstream.signalVersion,project.signalProtocolVersion,'the pinned upstream core must be the protocol version we report');
});

test('the staged app keeps Signal\'s version and carries ours beside it',t=>{
  const {tmp,app}=stage();t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const before=JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8'));
  assert.equal(before.version,upstream.signalVersion,'src/app/package.json is the publisher\'s file, unedited');
  assert.equal(before.main,'js/haituo-boot.js','the Electron entry must stay our boot shim');
  const run=stamp(app,'windows');
  assert.equal(run.status,0,run.stderr);
  const pkg=JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8'));
  assert.equal(pkg.version,before.version,'stamping must not overwrite the version Signal builds its UA from');
  assert.equal(pkg.signalProtocolVersion,project.signalProtocolVersion);
  assert.equal(pkg.haituoVersion,project.versions.windows);
  assert.match(fs.readFileSync(path.join(app,'js/caisheng-webview-preload.js'),'utf8'),new RegExp('海拓 '+project.versions.windows+' ','u'),'settings badge shows the release version');
});

test('stamping refuses an app directory whose badge is missing',t=>{
  const {tmp,app}=stage();t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const file=path.join(app,'js/caisheng-webview-preload.js');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace(/海拓 \d+\.\d+\.\d+/gu,'海拓'), 'utf8');
  const run=stamp(app,'macos');
  assert.notEqual(run.status,0,'a silent no-op would ship a stale version');
  assert.match(run.stderr+run.stdout,/badge/u,'and it must say why');
});
