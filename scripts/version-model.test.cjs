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

/* ======================================= the core must reach the installer as the bytes it was committed as
 * Run 46361594184 lost both builds over this. On Windows the runner's git (core.autocrlf=true) checked the
 * tree out with CRLF, so scripts/back-translation.test.cjs measured 'module-message__author' 502 positions
 * late; on both platforms `node --check` rejected Signal 8.36.0's own preload, which writes attachments with
 * `await using` — a grammar newer than the V8 in the runner's Node 22. Both were the build's fault for
 * thinking bundles/** might be ours to rewrite. These two tests keep the fix honest: the checkout rule and
 * the byte check that replaces the parse check.
 */
test('the build refuses a staged core that is not Signal\'s bytes any more',t=>{
  const {tmp,app}=stage();t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  for(const rel of ['bundles/main.js','bundles/preload/main.js']){
    const dest=path.join(app,rel);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.copyFileSync(path.join(root,'src/app',rel),dest);
  }
  const check=()=>cp.spawnSync(python,['scripts/build.py','--check-bundles',app],{cwd:root,encoding:'utf8',timeout:180000});
  const clean=check();
  assert.equal(clean.status,0,`a faithful copy has to pass, it said: ${(clean.stdout+clean.stderr).slice(-400)}`);
  const file=path.join(app,'bundles/preload/main.js');
  const original=fs.readFileSync(file);
  const tampered=Buffer.from(original);
  tampered[4096]^=0x20;
  fs.writeFileSync(file,tampered);
  const damaged=check();
  assert.notEqual(damaged.status,0,'a one-byte change in the core must fail the build, even one that leaves the file parsing');
  assert.match(damaged.stdout+damaged.stderr,/is not Signal 8\.36\.0 bytes any more/u,'and name the manifest it was measured against');
  // The exact Windows failure: same code, one CR added to every LF, which is what a CRLF checkout produces.
  const crlf=Buffer.from(original.toString('latin1').replace(/\n/gu,'\r\n'),'latin1');
  assert.ok(crlf.length>original.length,'the bundle has to carry newlines for this arm to mean anything');
  fs.writeFileSync(file,crlf);
  const converted=check();
  assert.notEqual(converted.status,0,'CRLF core bytes are different core bytes, and app.asar would have shipped them');
  assert.match(converted.stdout+converted.stderr,/bundles[/\\]preload[/\\]main\.js/u,'it must say which file, so the next one is fixable');
  fs.writeFileSync(file,original);
  assert.equal(check().status,0,'the check passes again as soon as the bytes are right, which is what makes it a measurement');
});

test('the checkout cannot rewrite the core, and the parser gap the build admits to is real',t=>{
  const attrs=fs.readFileSync(path.join(root,'.gitattributes'),'utf8');
  assert.match(attrs,/^\* text=auto eol=lf\s*$/mu,'one rule for the whole tree: no per-platform line endings');
  assert.ok(!/eol=crlf/u.test(attrs),'nothing here asks for CRLF, so forcing LF cannot break a Windows script');
  const probe=cp.spawnSync('git',['check-attr','text','eol','--','src/app/bundles/preload/main.js','src/app/js/caisheng-webview-preload.js'],{cwd:root,encoding:'utf8'});
  if(probe.status!==0||!/text: auto/.test(probe.stdout)){
    t.skip('git metadata is unavailable here, so only the .gitattributes text is checkable');
  }else{
    assert.equal((probe.stdout.match(/eol: lf/gu)||[]).length,2,'both the official core and our offset-anchored preload pin LF');
    const stored=cp.spawnSync('git',['ls-files','--eol'],{cwd:root,encoding:'utf8'}).stdout.split('\n');
    assert.deepEqual(stored.filter(line=>/^i\/crlf\b/.test(line)).map(line=>line.split('\t').pop()),[],
      'no tracked file is stored with CRLF: eol=lf removes the Windows surprise without rewriting anything');
  }
  // …and the note the build prints is about a real syntax gap, not a check it wanted to skip.
  const bundle=fs.readFileSync(path.join(root,'src/app/bundles/preload/main.js'));
  const entry=upstream.entries['bundles/preload/main.js'];
  assert.equal(bundle.length,entry[0],'the manifest sizes the file the build hashes');
  assert.equal(require('node:crypto').createHash('sha256').update(bundle).digest('hex'),entry[1],'and its digest');
  assert.equal(bundle.toString('latin1').split('await using ').length-1,3,
    'Signal 8.36.0 saves attachments with "await using": three sites, which is why node 22 --check cannot be the gate');
});
