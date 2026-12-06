'use strict';
// Dedicated native Electron process with a parent IPC channel, no account or database.
const {app,BrowserWindow,ipcMain}=require('electron'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'haituo-icon-'));app.setPath('userData',dir);
const acct=require('./signal-accounts.cjs')({app,ipcMain},{closeDB:async()=>{}},()=>({}));
async function run(){
 assert.equal(acct.backend,true);await app.whenReady();const opts=acct.windowOptions({show:true,width:320,height:200});
 const w=new BrowserWindow(opts);acct.hide(w);w.show();w.showInactive();
 await new Promise(r=>setTimeout(r,300));assert.equal(w.isVisible(),false);assert.equal(w.isFocusable(),false);
 if(process.platform==='darwin')assert.equal(app.dock.isVisible(),false,'A backend must have no Dock icon');
 if(process.platform==='win32'){
  const raw=w.getNativeWindowHandle(),hwnd=raw.length===8?raw.readBigUInt64LE():BigInt(raw.readUInt32LE());
  // Python is provisioned by this workflow. ctypes calls the existing user32
  // exports directly, avoiding PowerShell Add-Type/C# compilation at probe time.
  const script=[
   'import ctypes,sys',
   'from ctypes import wintypes',
   'u=ctypes.WinDLL("user32",use_last_error=True)',
   'for f in (u.IsWindow,u.IsWindowVisible): f.argtypes=[wintypes.HWND]; f.restype=wintypes.BOOL',
   'handle=wintypes.HWND(int(sys.argv[1]))',
   'sys.exit(2 if not u.IsWindow(handle) else (1 if u.IsWindowVisible(handle) else 0))'
  ].join('\n');
  const r=require('node:child_process').spawnSync('python',['-I','-c',script,String(hwnd)],{encoding:'utf8',timeout:15000,windowsHide:true});
  if(r.error)throw Error('Backend HWND inspection failed: '+r.error.code);
  assert.equal(r.status,0,'Backend HWND must exist and be invisible (1=visible, 2=invalid): '+r.status+' '+r.stderr);
 }
 console.log('Native Signal backend window stayed hidden on '+process.platform+(process.platform==='darwin'?'; Dock icon absent':'; verified via user32'));
 w.destroy();app.exit(0);
}
run().catch(e=>{console.error(e.message);app.exit(1)});
