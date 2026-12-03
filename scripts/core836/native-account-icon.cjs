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
  const script=`Add-Type 'using System; using System.Runtime.InteropServices; public class HTIcon { [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd); }'; if([HTIcon]::IsWindowVisible([IntPtr]${hwnd})){exit 1}`;
  const r=require('node:child_process').spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{timeout:15000});
  assert.equal(r.status,0,'Backend HWND must be invisible: '+String(r.stderr));
 }
 console.log('Native Signal backend window stayed hidden on '+process.platform+(process.platform==='darwin'?'; Dock icon absent':'; verified via user32'));
 w.destroy();app.exit(0);
}
run().catch(e=>{console.error(e.message);app.exit(1)});
