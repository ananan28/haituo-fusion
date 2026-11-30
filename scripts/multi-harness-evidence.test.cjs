'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
/* Steps 11 and 12 printed a clean five-account pass for four runs while `multi-signal-startup.log` in the artifact
 * was 0 bytes: macOS launched through /usr/bin/open, which hands the bundle neither this shell's environment (so
 * HAITUO_BOOT_LOG never reached js/haituo-boot.js:25) nor its stdout (so there was nowhere to print). A harness that
 * cannot be read afterwards is not evidence, and the difference between "the pane never painted" and "the pane
 * painted and its own document lied" lives in exactly those bytes. These assertions keep the two platforms' harnesses
 * honest about the evidence they collect, because the only way to notice otherwise is a run you cannot interpret.
 */
const mac=fs.readFileSync(path.join(__dirname,'..','scripts','macos-multi-signal-check.cjs'),'utf8');
const win=fs.readFileSync(path.join(__dirname,'..','scripts','windows-multi-signal-check.cjs'),'utf8');

test('macOS launches the bundle directly so the app inherits the boot log and the pipe',()=>{
  const direct=mac.indexOf(`mode:'direct-exec'`);
  const opened=mac.indexOf(`mode:'launchservices-open'`);
  assert.ok(direct>0&&opened>direct,'direct-exec has to be tried before LaunchServices: '+{direct,opened});
  assert.match(mac,/cp\.spawn\(attempt\.binary,argv,\{stdio:\['ignore',log,log\],env:\{\.\.\.process\.env,HAITUO_BOOT_LOG:'1'\}\}\)/u,
    'the launch that writes the log must pass both the pipe and the flag that turns the notes on');
  assert.match(mac,/macExecutable\(\)/u,'and it must resolve the binary inside the bundle rather than assume a name');
  assert.match(mac,/exit code belongs to \/usr\/bin\/open/u,
    'a zero from /usr/bin/open says launchd took the bundle, so the report has to say whose code it is');
});

test('both platforms hand the report the same evidence fields, and count the same checks',()=>{
  for(const [name,source] of [['macOS',mac],['Windows',win]]){
    assert.match(source,/id:'STARTUP-EVIDENCE-WRITTEN'/u,name+' has to prove it wrote its own log');
    for(const field of ['bytes:logBytes','bootLines,','attachLines:','visibleRepairs:','stuckPanes:','stuckWitness:','settingsDecryptFailures:','refusedSettingsWrites:','settingsRecovery:']){
      assert.ok(source.includes(field),name+' must report '+field+' so a later run can be read without re-running it');
    }
    /* A grab that keeps five lines is fine for "did the ladder ever succeed" and useless for "which of my five panes
     * is the corpse": the witness is printed one line per pane, so the count has to be at least the accounts a step
     * runs. This is the only place that keeps the harness from quietly truncating its own evidence back to nothing.
     */
    const witnessCap=Number(source.match(/stuckWitness:grab\([^,]+,(\d+)\)/u)[1]);
    assert.ok(witnessCap>=24,name+' must keep enough witness lines to name every pane of a five-account step: '+witnessCap);
    assert.match(source,/ok:logBytes>1000&&bootLines>20&&\/renderer layer injected\/u\.test\(read\)/u,
      name+' gates on lines actually written, not on the launcher exiting cleanly');
    assert.match(source,/report\.checks\.length===4/u,name+' counts the evidence check as one of its own results');
  }
  const fields=source=>source.match(/id:'STARTUP-EVIDENCE-WRITTEN',[\s\S]*?\)\);/u)[0].split('\n').map(line=>line.trim()).filter(Boolean);
  assert.deepEqual(fields(win),fields(mac),'the two artifacts have to be readable by the same recipe');
});

test('the settings counters the harness reports are lines the store actually writes',()=>{
  // Same rule as grab() above: a counter that matches nothing reads as a clean run forever, which is how a session
  // that could not save a single setting looked like a passing five-account step until the numbers were written down.
  const store=fs.readFileSync(path.join(__dirname,'..','src','app','js','haituo-protected-store.js'),'utf8');
  for(const phrase of ['decryption failed for','refusing to overwrite','stayed undecryptable on Windows','quarantined as','restoring settings from backup']){
    assert.ok(store.includes(phrase),'the harness counts "'+phrase+'", so haituo-protected-store.js has to write it');
  }
});

test('the recorded lines are the ones the repair ladder actually writes',()=>{
  // A grab() pattern that no product line matches would report an empty array forever and look like a passing check.
  const routes=fs.readFileSync(path.join(__dirname,'..','src','app','js','haituo-child-routes.js'),'utf8');
  assert.match(routes,/will-attach-webview handler attached to window/u,'attachLines: grabs a sentence the layer writes');
  assert.match(routes,/inprocess pane \(\$\{id\}\) became visible after/u,'visibleRepairs: grabs the ladder success line');
  assert.match(routes,/inprocess pane \(\$\{id\}\) is declared visible but/u,'stuckPanes: grabs the ladder failure line');
  assert.match(routes,/inprocess pane \(\$\{id\}\) witness: /u,'stuckWitness: grabs the state line the ladder prints');
  assert.match(routes,/inprocess pane \(\$\{id\}\) witness row: /u,'and the per-pane line, because one line per pane is the whole reason the witness survives the logger cap');
  for(const [name,source] of [['macOS',mac],['Windows',win]]){
    assert.match(source,/slice\(0,700\)/u,name+' caps a matched line, because the failure line carries a witness JSON');
  }
  /* The frame reading is the whole reason run 46516052978 is worth reading, and it sits at the end of both ladder
   * sentences: a cap below the prefix + JSON would silently drop the one field that separates "Chromium is not
   * drawing this pane" from "the pane painted and its document was never told". This measures the real sentence. */
  assert.match(routes,/frame=\$\{JSON\.stringify\((truth|view\.__haituoFrameTruth)\)\}/u,'both ladder sentences carry the frame reading');
  const prefix='inprocess pane (signal-ci-multi-2) is declared visible but its own page still reads document.visibilityState="hidden" after 3 read(s) and 3 repair(s) [flag > resize > re-attach(done)]: ';
  const frame=JSON.stringify({painted:0,visibility:'hidden',focus:true,journal:['hidden@12','visible@4031','hidden@9031','visible@11204','hidden@13990']});
  assert.ok((prefix+frame).length<=700,'the worst realistic stuck line survives the cap: '+String((prefix+frame).length)+' bytes');
});
