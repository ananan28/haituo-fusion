const E=require('electron'),{app,BrowserWindow}=E,assert=require('node:assert/strict'),path=require('path'),fs=require('fs');
const tmp=fs.mkdtempSync(path.join(require('os').tmpdir(),'haituo-test-'));app.setPath('userData',tmp);
const log=console.log;
setTimeout(()=>{log('timeout');app.exit(1)},20000);
app.whenReady().then(async()=>{
 const root=new BrowserWindow({show:false,webPreferences:{webviewTag:true}});
 const sessions=new Map(),guests=[];
 const api=require('./workspace-ops.cjs')({electron:E,accounts:{onChildMessage(){}},getRoot:()=>root,entry:()=>'',workspaceForSession:s=>sessions.get(s)},{});
 const done=new Promise((resolve,reject)=>{root.webContents.on('did-attach-webview',(_,g)=>{
  try{assert(api.track(root.webContents,g));g.once('dom-ready',()=>{guests.push(g);if(guests.length===2)resolve()})}catch(e){reject(e)}
 })});
 await root.loadURL('data:text/html,<body></body>');
 for(const id of ['whatsapp-fixtureone','whatsapp-fixturetwo']){
  const partition='persist:caisheng-'+id;
  sessions.set(E.session.fromPartition(partition),id);
  await root.webContents.executeJavaScript('(()=>{const v=document.createElement("webview");v.partition='+JSON.stringify(partition)+';v.src="data:text/html,offline";document.body.append(v)})()')
 }
 await done;const ids=guests.map(g=>g.getOSProcessId());assert(ids.every(v=>v>0));assert.notEqual(...ids);assert.notEqual(guests[0].session,guests[1].session);
 for(const guest of guests){
  const ua=guest.getUserAgent();
  assert(ua.includes(process.platform==='darwin'?'Macintosh':'Windows NT'));
  assert(ua.includes('Chrome/'+process.versions.chrome));
 }
 log(JSON.stringify({ids,electron:process.versions.electron,distinctSessions:true}));app.exit()
}).catch(e=>{log(e.stack);app.exit(1)})
