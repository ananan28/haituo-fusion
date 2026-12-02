'use strict';
// A linked profile has one visible renderer in the shell. Its separate SQL/IPC process
// still needs the upstream BrowserWindow lifecycle, but must never present a second
// top-level chat or loading window over the shell on Windows.
function backendShellWindow(platform,profile,hasPipe,inprocess,preload) {
 if(platform!=='win32'||!hasPipe||inprocess!=='1'||!profile||profile==='signal-main')return false;
 const path=String(preload||'').replaceAll('\\','/');
 return path.endsWith('/js/haituo-page-preload.js') || path.endsWith('/bundles/preload/wrapper.js') || path.endsWith('/bundles/preload/loading.js');
}
module.exports={backendShellWindow};
