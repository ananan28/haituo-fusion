'use strict';
// Version identity of a 1.7.5 release: Signal's protocol version, Haituo's release version, and the shipped
// badge must be three separate, verified things. This runs scripts/build.py's real stamping function instead
// of re-implementing it, and also proves the stamp fails loudly when the badge it must overwrite is gone.
//
// Run 46361594184 gave the suite two more claims to own. The core has to arrive at the installer as the bytes
// it was committed as, which scripts/build.py now enforces by hashing the staged bundles against
// scripts/signal-upstream.json and .gitattributes enforces by refusing per-platform line endings. And 1.7.5 is
// 1.6.9 plus a protocol upgrade and nothing else, so the other desktop line is absent from these sources —
// established by scanning the files we author, not by promising it.
//
// Run 46362886323 added a third: the release number has to reach the *file name* through a key electron-builder
// actually has. Its configuration schema has no version at the root, and its ${version} macro is the packaged
// package.json's version, which is deliberately Signal's. See the builder-document tests at the end of this file.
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

/* ======================================= the app must open the data directory 1.6.9 already filled
 * Run 46402442363's packaged log shows the candidate running as `C:\Users\runneradmin\AppData\Roaming\Signal`.
 * That is not a cosmetic label: Electron builds the userData path from app.getName(), which is package.json's
 * productName (or name), and src/app/package.json had been taken from the publisher whole. 1.6.9 shipped
 * name "haituo" / productName "海拓", so every account he registered lives under %APPDATA%\海拓. A release whose
 * whole purpose is "1.6.9 with a newer protocol" must not answer him with an empty profile list on first
 * launch, so the identity fields are pinned here — while pkg.version stays Signal's, because Signal reads
 * that one out of this file to build its registration user agent (see build.py's stamp_versions).
 */
test('the app is named Haituo, so an upgraded install opens 1.6.9’s own data directory',()=>{
  const pkg=JSON.parse(fs.readFileSync(path.join(root,'src/app/package.json'),'utf8'));
  assert.equal(pkg.name,'haituo','package.json name is the app id, not the publisher’s');
  assert.equal(pkg.productName,'海拓','app.getName() prefers productName, and that names the userData folder');
  assert.equal(pkg.desktopName,'haituo.desktop');
  assert.doesNotMatch(String(pkg.author?.name||''),/Signal/u,'the shipped metadata must not claim Signal authorship');
  assert.equal(pkg.version,upstream.signalVersion,'except the version: Signal turns it into its registration user agent');
  const buildSrc=fs.readFileSync(path.join(root,'scripts/build.py'),'utf8');
  const builderProduct=(buildSrc.match(/'productName'\s*:\s*'([^']+)'/u)||[])[1];
  assert.equal(builderProduct,pkg.productName,'the installer and the running app must be the same product');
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

test('nothing from the other desktop line is written anywhere we author',()=>{
  // The release rule from the product owner is a scope rule: 1.7.5 is 1.6.9's capabilities on the upgraded
  // protocol core, so the other line must be absent from this one — its code and its name. A scan is the only
  // honest form of that claim, and it is limited to files we author: src/app/bundles/**, src/app/stylesheets/**
  // and src/app/sticker-creator/dist/** are the publisher's bytes and a third-party bundle, and there the
  // four-letter word for magnifying is a CSS property, not a product. Matching there would fail on bytes this
  // release must not touch (non-negotiable 1) while saying nothing about what Haituo ships.
  const dirs=['src/app/js','scripts','windows','macos','docs','.github'];
  const files=[];
  const walk=dir=>{
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const full=path.join(dir,entry.name);
      if(entry.isDirectory()){ if(entry.name!=='__pycache__') walk(full); continue; }
      if(/\.(js|cjs|mjs|json|py|md|yml|yaml|txt|swift|plist|patch|css|html)$/iu.test(entry.name)) files.push(full);
    }
  };
  for(const dir of dirs) if(fs.existsSync(path.join(root,dir))) walk(path.join(root,dir));
  for(const entry of fs.readdirSync(root,{withFileTypes:true})){
    if(entry.isFile()&&/\.md$/iu.test(entry.name)) files.push(entry.name);
  }
  files.push('project.json');
  const hits=[];
  let scanned=0;
  // Assembled from character codes on purpose: this file is one of the files it reads, so spelling the word
  // in a literal would make the suite fail on its own needle and teach the next person to widen the scope.
  const brand=new RegExp(String.fromCharCode(122,111,111,109),'iu');
  for(const rel of files){
    const full=path.isAbsolute(rel)?rel:path.join(root,rel);
    if(!fs.existsSync(full)) continue;
    scanned++;
    const text=fs.readFileSync(full,'utf8');
    const at=text.search(brand);
    if(at!==-1) hits.push(rel+' :: '+text.slice(Math.max(0,at-40),at+30).replace(/\s+/gu,' '));
  }
  assert.ok(scanned>=180,'the scan must cover the layer, it read '+scanned+' files');
  assert.deepEqual(hits,[],'this line ships no other product, not even its brand name: '+hits.join(' | '));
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

/* ============================================================ the Windows builder document has to be one that builds
 * Run 46362886323 got the Windows installer refused before electron-builder packed a byte of it:
 *   ValidationError: configuration has an unknown property 'version'
 * The key was invented in commit 6489028 and never exercised until that run, because everything up to
 * electron-builder had been green. So the shape of the document scripts/build.py hands the builder is now a
 * measured claim, and the lists below are app-builder-lib 26.0.12's package/scheme.json (additionalProperties is
 * false, which is what turns an invented key into a build failure). They were read out of the published tarball,
 * not from documentation, and the version is pinned in project.json's tools so a bump that changes the schema has
 * to be looked at on purpose.
 *
 * The second half matters more than the schema: the delivered file name is a release promise. ${version} in an
 * electron-builder template is appInfo.version, and appInfo.version is the staged package.json's version — which
 * is Signal's 8.36.0, because the registration UA reads it and non-negotiable 1 says that file is not ours to
 * rewrite. A name built from ${version} would therefore ship Haituo-8.36.0-… and the app's own badge would say
 * 海拓 1.7.5. So the release is written into the name as a literal, and only the arch/ext macros stay macros.
 */
const ROOT_KEYS=['$schema','afterAllArtifactBuild','afterExtract','afterPack','afterSign','apk','appId','appImage','appx','appxManifestCreated','artifactBuildCompleted','artifactBuildStarted','artifactName','asar','asarUnpack','beforeBuild','beforePack','buildDependenciesFromSource','buildNumber','buildVersion','compression','copyright','cscKeyPassword','cscLink','deb','defaultArch','detectUpdateChannel','directories','disableDefaultIgnoredFiles','disableSanityCheckAsar','dmg','downloadAlternateFFmpeg','electronBranding','electronCompile','electronDist','electronDownload','electronFuses','electronLanguages','electronUpdaterCompatibility','electronVersion','executableName','extends','extraFiles','extraMetadata','extraResources','fileAssociations','files','flatpak','forceCodeSigning','framework','freebsd','generateUpdatesFilesForAllChannels','icon','includePdb','launchUiVersion','linux','mac','mas','masDev','msi','msiProjectCreated','msiWrapped','nativeRebuilder','nodeGypRebuild','nodeVersion','npmArgs','npmRebuild','nsis','nsisWeb','onNodeModuleFile','p5p','pacman','pkg','portable','productName','protocols','publish','releaseInfo','removePackageKeywords','removePackageScripts','rpm','snap','squirrelWindows','target','win'];
const WIN_KEYS=['appId','artifactName','asar','asarUnpack','azureSignOptions','compression','cscKeyPassword','cscLink','defaultArch','detectUpdateChannel','disableDefaultIgnoredFiles','electronLanguages','electronUpdaterCompatibility','executableName','extraFiles','extraResources','fileAssociations','files','forceCodeSigning','generateUpdatesFilesForAllChannels','icon','legalTrademarks','protocols','publish','releaseInfo','requestedExecutionLevel','signAndEditExecutable','signExts','signtoolOptions','target','verifyUpdateCodeSignature'];
const NSIS_KEYS=['allowElevation','allowToChangeInstallationDirectory','artifactName','buildUniversalInstaller','createDesktopShortcut','createStartMenuShortcut','customNsisBinary','deleteAppDataOnUninstall','differentialPackage','displayLanguageSelector','guid','include','installerHeader','installerHeaderIcon','installerIcon','installerLanguages','installerSidebar','language','license','menuCategory','multiLanguageInstaller','oneClick','packElevateHelper','perMachine','preCompressedFileExtensions','publish','removeDefaultUninstallWelcomePage','runAfterFinish','script','selectPerMachineByDefault','shortcutName','unicode','uninstallDisplayName','uninstallerIcon','uninstallerSidebar','useZip','warningsAsErrors'];
const DIR_KEYS=['app','buildResources','output'];
const release=project.versions.windows;

function builderConfig(){
  const run=cp.spawnSync(python,['scripts/build.py','--windows-config-json','.build'],{cwd:root,encoding:'utf8',timeout:120000});
  assert.equal(run.status,0,'scripts/build.py --windows-config-json said: '+(run.stderr||run.stdout).slice(-600));
  return JSON.parse(run.stdout.slice(run.stdout.indexOf('{')));
}

test('the Windows builder document is one electron-builder 26 accepts',()=>{
  const cfg=builderConfig();
  for(const [path,keys] of [['',ROOT_KEYS],['win',WIN_KEYS],['nsis',NSIS_KEYS],['directories',DIR_KEYS]]){
    const section=path?cfg[path]:cfg;
    assert.ok(section,'build.py emits no '+path+' section');
    for(const key of Object.keys(section)){
      const name=path?key:('root "'+key+'"');
      assert.ok(keys.includes(key),'electron-builder 26.0.12 rejects '+name+' under '+
        (path||'configuration root')+'; it has additionalProperties:false, so an unknown key is a failed build, not a warning');
    }
  }
  assert.ok(!('version' in cfg),'there is no root version key to set: the number the builder calls appInfo.version comes from the staged package.json');
  assert.equal(cfg.buildVersion,release,'the release reaches the installer as buildVersion (NsisTarget.js:376 FileVersion, winPackager.js:131)');
  assert.equal(cfg.electronVersion,project.tools.electron,'and the runtime is the pinned one, not whatever electron-builder would fetch');
});

test('the delivered Windows file name carries the release the app reports',()=>{
  const cfg=builderConfig();
  const name=cfg.nsis.artifactName;
  assert.ok(name.includes('Haituo-'+release+'-Windows-'),'Haituo-'+release+'-Windows-x64-Setup.exe is the promise to Downloads, the name is: '+name);
  assert.ok(!name.includes('${version}'),'${version} is appInfo.version = '+project.signalProtocolVersion+': the installer would be named for the protocol core while the badge says '+release);
  assert.match(name,/\$\{arch\}/u,'the architecture is still the builder\'s to fill in');
  assert.match(name,/\$\{ext\}$/u,'and so is the extension');
  // The same number has to be what Control panel says, or the release is named three ways on one machine.
  // electron-builder's default is `${productName} ${version}`, and ${version} is deliberately Signal's here.
  assert.equal(cfg.nsis.uninstallDisplayName,'海拓 '+release,
    'Add/Remove Programs must show '+release+', not the protocol core: '+String(cfg.nsis.uninstallDisplayName));
  assert.equal(cfg.productName,'海拓','and the document must survive the pipe with its text intact (ensure_ascii in build.py)');
});

/* ============================================================ the Windows archive has to carry node_modules
 * Run 46365991383 produced a valid-looking Haituo-1.7.5-Windows-x64-Setup.exe that could not open a single
 * conversation: step 9 died on "Cannot find module '@signalapp/sqlcipher'", with the require stack ending at
 * app.asar\package.json. Nothing had removed node_modules — electron-builder never looked at it. A config with
 * no files key gets an exclusion for the whole folder appended to the main matcher (fileMatcher.js:126-137),
 * and the folder is meant to arrive instead from a dependency tree built by running
 * `npm list -a --include prod --include optional --omit dev --json` in the app directory
 * (npmNodeModulesCollector.js:13-15, appFileCopier.js:146-147). Four of Signal's ten dependencies are published
 * as `workspace:*`, a protocol that only resolves inside Signal's monorepo, so npm hands back no edge for them
 * and the collector ships only what it resolved.
 *
 * The documented way out — issue #1741, splice a node_modules exclusion before a user pattern that mentions the
 * folder — was tried first, and run 46368561311 measured it: the archive still held 936 paths and no node_modules
 * package at all. A string pattern cannot work, because the walk of the app folder is pruned at the folder
 * itself: createFilter answers false for the entry named exactly node_modules (util/filter.js:43) and walk does
 * not descend into a directory its filter rejects (builder-util/src/fs.ts:114). Everything that reaches the
 * archive has to pass that gate, so no spelling of a pattern ever sees the packages inside it.
 *
 * What does work is the object form of a files entry, which becomes its own FileMatcher starting inside the
 * folder (fileMatcher.js:245-246) and is re-based under app.asar/node_modules by getDestinationPath
 * (appFileCopier.js:24-31). This is pinned here rather than left to the next installer because every other gate
 * in the pipeline is blind to it: the build succeeds, the exe is signed-clean, its FileVersion is right, and the
 * app crashes on the user's machine.
 */
test('the Windows document keeps node_modules with a mapping, not with a pattern',()=>{
  const cfg=builderConfig();
  const files=cfg.files;
  assert.ok(Array.isArray(files)&&files.length,'build.py emits no files section, so electron-builder drops node_modules');
  assert.equal(files[0],'**/*','the app folder itself still ships in full');
  const mapping=files.find(entry=>entry&&typeof entry==='object');
  assert.ok(mapping,'a files list of string patterns alone cannot carry node_modules: filter.js:43 prunes the folder before any pattern is read');
  assert.equal(mapping.from,'node_modules','the walk has to start inside the folder, not at the app root');
  assert.equal(mapping.to,'node_modules','and land back on node_modules inside the archive, or require() will not find it');
  assert.ok(Array.isArray(mapping.filter)&&mapping.filter.includes('**/*'),'state the filter instead of relying on the builder default: the whole staged tree ships');
  const strings=files.filter(entry=>typeof entry==='string');
  assert.ok(!strings.some(entry=>!entry.startsWith('!')&&entry.includes('node_modules')),
    'an inclusive node_modules pattern is the shape that measured 0 packages on run 46368561311; the mapping is the door');
  const source=fs.readFileSync(path.join(root,'scripts/build.py'),'utf8');
  assert.ok(source.includes('filter.js:43')&&source.includes('fs.ts:114'),
    'the next reader has to be told why the pattern form fails, or they will write it again');
  const metadata=JSON.parse(fs.readFileSync(path.join(root,'src/app/package.json'),'utf8'));
  assert.ok(Object.keys(metadata.dependencies||{}).length>=10,'a mapping of the whole folder is only believable while the app still declares its dependencies');
});

test('the packaging gate reads an asar header instead of grepping for a string',()=>{
  const source=fs.readFileSync(path.join(root,'scripts/build.py'),'utf8');
  for(const [needle,why] of [
    ['def asar_paths(','an installer is only proved by its directory header; a bytes search would match the require() text and go green on an empty archive'],
    ['check_windows_asar_contents(app)','the packed archive is checked before anything is uploaded'],
    ['check_staged_modules(app)','and the staged folder is checked before the packaging minutes are spent'],
    ['check_asar_contents(bundle','macOS is held to the same header: it reaches node_modules by @electron/packager copying the folder, so a platform difference has to be measured, not assumed'],
  ]){
    assert.ok(source.includes(needle),why+' — build.py no longer contains '+needle);
  }
  assert.equal((source.match(/check_windows_asar_contents\(app\)\n/gu)||[]).length,2,
    'both Windows builds are gated: the release package and the hooked test package');
});

