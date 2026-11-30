'use strict';
/*
The macOS half of the packaged process inventory, driven from the harness's own bytes.

scripts/inprocess-native-check.cjs counts Electron processes to prove two things no page can prove: that a repeated
launch leaves exactly one backend (SINGLE-BACKEND) and that stopping the account leaves none
(STOPPED-PROFILE-HAS-NO-BACKEND-PROCESS). The Windows half runs PowerShell and CI had executed it for many runs; the
darwin half parses `ps -axo pid=,ppid=,args=` and run 46465009368 was the first time it ever ran — and it threw
`TypeError: Cannot read properties of undefined (reading 'test')`, because a regex was written
`/--type=/.u.test(tail)`. That is valid JavaScript: it reads the `u` property of a RegExp, gets undefined, and calls
`.test` on it. `node --check` cannot see it, the Windows build cannot reach it, and a mac build has to launch a real
GUI app to get there. So the classifier is exercised here, against rows shaped like the ones that machine prints.

The function is sliced out of the harness instead of copied, so this suite fails when the shipped code changes and
cannot drift from it. new Function (not vm.runInContext) keeps the result in this realm, where a fixture can compare
it with deepEqual.
*/
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const harness=path.join(__dirname,'..','scripts','inprocess-native-check.cjs');
const source=fs.readFileSync(harness,'utf8');

function named(name){
 const at=source.indexOf('function '+name+'(');
 assert.ok(at>=0,'scripts/inprocess-native-check.cjs no longer defines '+name+'() — move this suite with it, do not delete the assertion');
 let depth=0,opened=false,end=-1;
 for(let i=source.indexOf('{',at);i<source.length;i+=1){
  const ch=source[i];
  if(ch==='{'){depth+=1;opened=true}
  else if(ch==='}'){depth-=1;if(opened&&depth===0){end=i;break}}
 }
 assert.ok(end>at,'the body of '+name+'() is unbalanced');
 return source.slice(at,end+1);
}

const bundle=[named('head'),named('processInventory')].join('\n');
const APP='/Users/runner/work/haituo-fusion/haituo-fusion/macos/out/海拓-darwin-arm64/海拓.app/Contents/MacOS/海拓';
const ROWS=[
 `   1111      1 ${APP} --caisheng-renderer-profile=signal-main`,
 `   1234   1111 ${APP} --caisheng-profile=signal-ci-inprocess --caisheng-renderer-profile=signal-ci-inprocess --caisheng-inprocess`,
 `   1235   1234 ${APP} --type=renderer --caisheng-profile=signal-ci-inprocess --session-id=1`,
 `   1236   1234 ${APP} --type=gpu-process --disable-gpu-sandbox`,
 `   1237   1234 ${APP} --type=utility --utility-sub-type=network.mojom.NetworkService`,
 `   1238   1234 ${APP} --type=broker`,
 `   1239      1 /Applications/Slack.app/Contents/MacOS/Slack --caisheng-profile=nonsense`,
 `   1240   1111 ${APP}`,
 '  a line with no pid columns at all',
];

function inventoryOf(rows){
 const asked=[];
 const read=rows=>{
  const call=new Function('mac','macBinary','cp','windowsProcessInventory',`${bundle};return processInventory();`);
  return call(true,APP.slice(0,APP.lastIndexOf('/')),{execFileSync:(file,args)=>{asked.push([file,args]);return rows.join('\n')}},
   ()=>{throw Error('the darwin branch must not fall through to PowerShell')});
 };
 return {rows:read(rows),asked};
}

test('the darwin inventory reads a real ps table and keeps only this product\'s rows',()=>{
 const {rows,asked}=inventoryOf(ROWS);
 assert.deepEqual(asked,[['/bin/ps',['-axo','pid=,ppid=,args=']]],'it asks ps for pid, ppid and the full argv, in that column order, without a shell');
 assert.deepEqual(rows.map(row=>row.kind),['main','signal-backend','renderer','gpu','utility','other-child','main'],'one row per 海拓 process, in the order ps printed them');
 assert.deepEqual(rows.map(row=>row.pid),[1111,1234,1235,1236,1237,1238,1240],'the Slack row and the unparsable line are dropped, not counted as Electron children');
 assert.deepEqual(rows.slice(0,3).map(row=>[row.pid,row.parent]),[[1111,1],[1234,1111],[1235,1234]],'pids are numbers, so a backend can be tied to the shell that spawned it');
 // The Windows side reports a working set; ps's default table has no such column. null is the honest answer, and a
 // number invented here is how a memory regression gets hidden in the report.
 assert.deepEqual([...new Set(rows.map(row=>row.workingSetMB))],[null]);
});

test('the classifier resolves the switches in the order the gate depends on',()=>{
 const {rows}=inventoryOf(ROWS);
 const byPid=new Map(rows.map(row=>[row.pid,row.kind]));
 assert.equal(byPid.get(1235),'renderer','an account renderer carries --caisheng-profile= too and must still count as a renderer, not as a second backend');
 assert.equal(byPid.get(1234),'signal-backend','the backend is the process that carries --caisheng-profile= with no --type=');
 assert.equal(byPid.get(1238),'other-child','--type=broker is a helper: neither the backend nor a renderer');
 assert.equal(byPid.get(1111),'main','the shell carries --caisheng-renderer-profile= but no --type= and no --caisheng-profile=, so a renamed switch surfaces here as a miscount instead of a silent pass');
 const long=`   1300   1111 ${APP} ${'--flag-with-a-long-value='.repeat(12)}`;
 const {rows:wide}=inventoryOf([long]);
 assert.equal(wide[0].args.length,141,'argv is truncated for the report — head(tail,140) — and is never used as identity');
 assert.ok(wide[0].args.endsWith('…'));
});

test('the count is a measurement, not a hope: duplicates and a stopped account both read truthfully',()=>{
 const backends=list=>inventoryOf(list).rows.filter(row=>row.kind==='signal-backend').map(row=>row.pid);
 assert.deepEqual(backends(ROWS),[1234],'the one backend of this fixture');
 assert.deepEqual(backends(ROWS.concat([`   1241   1111 ${APP} --caisheng-profile=signal-ci-inprocess --caisheng-inprocess`])),[1234,1241],'if a repeated launch ever did spawn a second backend the inventory shows two — the gate is allowed to fail, not to average');
 assert.deepEqual(backends(ROWS.filter(line=>!/signal-ci-inprocess/u.test(line))),[],'after stop-signal-profile the backend and its renderer are both gone, which is exactly what STOPPED-PROFILE-HAS-NO-BACKEND-PROCESS reads');
});

test('both platforms key on the same switches, so one cannot be renamed past the other',()=>{
 const darwin=named('processInventory');
 const powershell=/const script="([\s\S]*?)";/u.exec(named('windowsProcessInventory'));
 assert.ok(powershell,'windowsProcessInventory must still build its query in one literal');
 for(const switchName of ['--type=renderer','--type=gpu-process','--type=utility','--caisheng-profile=']){
  assert.ok(powershell[1].includes(`'${switchName}'`),'the PowerShell side no longer classifies '+switchName);
  assert.ok(darwin.includes(`/${switchName}/u`),'and the darwin side no longer classifies '+switchName+', so the two inventories would be quietly incomparable');
 }
 assert.ok(powershell[1].includes('HAITUO_QA_PROCESS_EXE'),'Windows pins the executable path so other tenants of the runner stay out; the darwin side does the same job with the bundle prefix, which the Slack row above proves');
});

test('no regular expression flag in the harness is written as a property read',()=>{
 // `/re/.u.test(x)` parses happily and throws the first time it executes, which for the darwin branch means a mac
 // build. The shape is always a mistake, so it is screened across the whole file rather than only where it broke —
 // and comment lines are skipped, because the sentence describing this bug quotes the bug.
 const offenders=[];
 for(const line of source.split('\n')){
  const text=line.trim();
  if(text.startsWith('//')||text.startsWith('/*')||text.startsWith('*'))continue;
  const match=/\/(?:[^/\n\\]|\\.)*\/[gimsuy]*\.[a-z]+\.[A-Za-z]+\s*\(/u.exec(line);
  if(match)offenders.push(match[0].trim());
 }
 assert.deepEqual(offenders,[],'a regex flag written as a property access: '+offenders.join(' | '));
 assert.ok(/const kind=\/--type=renderer\/u\.test\(tail\)/u.test(source),'the repaired classifier line itself has to stay in the harness, or this screen has nothing left to guard');
});
