const test=require('node:test'),a=require('node:assert/strict');
const {backendShellWindow:b}=require('../src/app/js/haituo-backend-window.js');
test('only the Windows background linked process owns a non-presenting copy of its chat/loading window',()=>{
 const args=['win32','test-profile',true,'1','C:\\app\\js\\haituo-page-preload.js'];a.equal(b(...args),true);
 for(const [i,v] of [[0,'darwin'],[1,'signal-main'],[2,false],[3,'0'],[4,'C:\\app\\challenge.js']]){const x=args.slice();x[i]=v;a.equal(b(...x),false)}
});
