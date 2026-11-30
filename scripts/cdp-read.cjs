'use strict';
/* One bounded read of Chromium's DevTools HTTP endpoint, shared by the packaged-app harnesses.
 *
 * Why this exists (measured, not guessed): run 46482457764's macOS job was killed by its own 220s budget inside
 * "Frozen Signal profile/startup regression" and the last line in the CI log was INPROCESS_CHECK_START
 * CHILD-PROFILE-REFRESH. Nothing else can produce that: the check polls to a 30s deadline, so the only way past it
 * is an await that never settles. `fetch` has no default timeout, and Chromium answers /json/list on the *main
 * thread* of the browser process — the same thread that relaunches and stops a profile. So while the product is
 * busy (or wedged), the endpoint stops replying, and an unbounded read converts a real product stall into a step
 * that dies with no report, no audit-results file and no stack.
 *
 * A read that does not answer is a finding, not a void: this returns {ok:false, error, ms} so the caller can count
 * silent reads, say how long each cost, and sample the main process. Callers must not read {ok:false} as "the app
 * has no pages" — that is a different verdict, and the harnesses that got this wrong (windows-multi-signal-check's
 * `try{...}catch{}` swallow) reported an empty target list as if it had been measured.
 */

/**
 * @param {number} port DevTools port the harness started the app on.
 * @param {number} ms  how long to wait for the listing before calling it silent.
 * @returns {Promise<{ok:boolean, rows:Array, ms:number, error?:string}>}
 */
async function cdpList(port=19342,ms=4000){
 const began=Date.now();
 try{
  const response=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(ms)});
  const rows=await response.json();
  return {ok:true,rows:Array.isArray(rows)?rows:[],ms:Date.now()-began};
 }catch(error){
  return {ok:false,rows:[],error:String((error&&error.name)||(error&&error.message)||error).slice(0,60),ms:Date.now()-began};
 }
}

/** The same rows, filtered to the product's own document targets. */
function pageTargets(rows){return (rows||[]).filter(x=>x&&x.type==='page'&&String(x.url||'').includes('background.html'))}

/**
 * Poll until a page target shows up, with every read bounded. `last` is an Error describing what was seen when the
 * deadline ran out, so a caller can print "endpoint silent for 40s" and "six pages, none of them background.html"
 * as the two different failures they are.
 */
async function waitForPageTarget({ms=20000,port=19342,perRead=4000,predicate}={}){
 const began=Date.now();let last=null,silent=0,silentMs=0;
 while(Date.now()-began<ms){
  const read=await cdpList(port,perRead);
  if(!read.ok){silent+=1;silentMs+=read.ms;last=Error('CDP endpoint did not answer ('+read.error+' after '+read.ms+'ms)')}
  else{
   const rows=predicate?read.rows.filter(predicate):pageTargets(read.rows);
   if(rows.length)return {target:rows[0],rows,silent,silentMs,ms:Date.now()-began};
   last=Error('no page target: '+read.rows.map(x=>String(x.type)+' '+String(x.url||'').slice(0,60)).join(', ').slice(0,200));
  }
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 return {last,silent,silentMs,ms:Date.now()-began};
}

module.exports={cdpList,pageTargets,waitForPageTarget};
