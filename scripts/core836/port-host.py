"""Install the baseline webview handlers only on the pinned Signal main window; other hosts still reject guests."""
import hashlib
import json
from pathlib import Path
import subprocess
import shutil
from profile_port import attach as attach_profiles
from translation_port import module as translation_factory
from desktop_tools_port import extend as desktop_tools, restore_host
from voice_port import extend as voice_tools
from profile_compat import attach as attach_existing_profiles
from workspace_port import factory as workspace_factory
from port_shell import between, ROOT, BASE, HERE
rel='bundles/main.js'
old=subprocess.check_output(['git','show',BASE+':src/app/'+rel],cwd=ROOT)
cfg=json.loads((HERE/'lock.json').read_bytes())
raw=(ROOT/'.build/core-port/8.37.0'/rel).read_bytes()
size,digest=cfg['upstream'][rel]
if len(raw)!=size or hashlib.sha256(raw).hexdigest()!=digest:raise SystemExit('Unverified upstream main')
handlers=between(old,b'    function haituoMediaPermissionHandler(',b'    Z.webContents.on(`will-attach-webview`, haituoAttachWebviewHandler)')
# Remove the legacy Windows/Chrome overrides, including client-hint headers.
# Leave media permissions, preload and Chromium's own session defaults intact.
ua_start=handlers.index(b'            const whatsappUserAgent = ')
ua_end=handlers.index(b'\n        }\n    }',ua_start)
legacy=handlers[ua_start:ua_end]
if not all(k in legacy for k in [b'setUserAgent(',b'onBeforeSendHeaders(',b'sec-ch-ua-platform',b'setPermissionCheckHandler']):raise ValueError('WhatsApp session initialization changed')
handlers=handlers[:ua_start]+b'''            const whatsappSession = p.session.fromPartition(r.partition);
            whatsappSession.setPermissionCheckHandler(haituoMediaPermissionCheckHandler);
            whatsappSession.setPermissionRequestHandler(haituoMediaPermissionHandler);
            whatsappSession.preconnect({ url: "https://web.whatsapp.com", numSockets: 6 });'''+handlers[ua_end:]
handlers=handlers.replace(b'if (c === `whatsapp`) {',b'if(c===`telegram`)r.preload=require("node:url").pathToFileURL(t.preload).href; if (c === `whatsapp`) {')
helpers=subprocess.check_output(['git','show',BASE+':src/app/bundles/chunks/notifications.std-OkEDVWTL.js'],cwd=ROOT)
parser=between(helpers,b'function Xn(e){let t=/^persist:',b'function Zn(e,t){let n=t.trim().slice(0,40)')
bootstrap=b'\n'.join(next(line for line in old.splitlines() if line.startswith(prefix)) for prefix in (b'const HaituoWorkspaceBySession = new WeakMap;',b'const HaituoWABootstrap=require('))+b'\n'
assert bootstrap.count(b'const HaituoWorkspaceBySession = new WeakMap;')==1
bootstrap=bootstrap.replace(b'const HaituoWorkspaceBySession = new WeakMap;',b'const HaituoWorkspaceBySession = sessionMap;')
host=(b'(function(p,s,$,X,sessionMap=new WeakMap()){'+bootstrap+parser+b';const n={W:Xn},q_=url=>p.shell.openExternal(url);'+handlers+
      b';return {attach:haituoAttachWebviewHandler,track:(ev,g)=>{haituoTrackWebviewGuest(ev,g);HaituoWABootstrap.attach(g,ev.sender)},lookup:s=>HaituoWorkspaceBySession.get(s)}})')
def swap(src,a,b):
    if src.count(a)!=1: raise ValueError('Non-unique/missing 8.36 main hook: '+repr(a[:70]))
    return src.replace(a,b)
opts=b'webPreferences:{...vv,nodeIntegration:!1,nodeIntegrationInWorker:!1,sandbox:!1,contextIsolation:!a.C(a.y()),preload:'
raw=swap(raw,opts,opts.replace(b'...vv,',b'...vv,webviewTag:!process.argv.some(x=>x.startsWith(`--caisheng-profile=`)&&x!==`--caisheng-profile=signal-main`),'))
guard=b't.on(`will-attach-webview`,e=>{e.preventDefault()}),t.setWindowOpenHandler'
# Keep the publisher's global deny. Only the active main contents, on its exact local document,
# can ask for the baseline platform allowlist; the baseline handles web preferences and preload.
local=b'(()=>{try{const u=new URL(t.getURL());u.search="";u.hash="";return u.href===require("node:url").pathToFileURL(s.join($,"background.html")).href}catch{return false}})()'
raw=swap(raw,guard,b'const isHost=()=>t===Q?.webContents&&'+local+b';let h;t.on(`will-attach-webview`,(ev,prefs,params)=>{try{const endpoint=new URL(params.src);if(!isHost()||endpoint.protocol!=="https:"||endpoint.username||endpoint.password||endpoint.port)return ev.preventDefault();h??='+host+b'(f,s,$,Z,htGuestSessions);h.attach(ev,prefs,params)}catch{ev.preventDefault()}});t.on(`did-attach-webview`,(ev,g)=>{if(isHost()&&h){g.setBackgroundThrottling(!1);h.track(ev,g);htWorkspaces.track(t,g)}});t.setWindowOpenHandler')
raw=restore_host(attach_existing_profiles(attach_profiles(raw)))
# The 8.36 logger, per-profile config and backend IPC capture exist at this point.
# The host and translation router must resolve a guest session using the same map.
anchor=b'async function htProfileConfig(){'
raw=swap(raw,anchor,b'''const htGuestSessions=new WeakMap(),htWebRoutes=new Map();
const htWebOwner=htAccounts.backend?null:htWebRuntime(f).owner({root:()=>Q,entry:()=>Kv([$,`background.html`]),
 bind:(session,id)=>htGuestSessions.set(session,id),
 dispatch:(channel,event,...args)=>htWebRoutes.get(channel)(event,...args)});
const htWorkspaces='''+workspace_factory()+b'({electron:f,accounts:htAccounts,getRoot:()=>Q,entry:()=>Kv([$,`background.html`]),workspaceForSession:s=>htGuestSessions.get(s)});const htTranslation='+desktop_tools(voice_tools(translation_factory()))+
         b'({electron:f,log:Z,profile:htId,accounts:htAccounts,webRoutes:htWebRoutes,webOwner:htWebOwner,workspaceForSession:s=>htGuestSessions.get(s),setTheme:Vh,getRoot:()=>Q});'+anchor)
# Upstream readiness also dispatches URIs. Keep it and the independent build-expiry path.
# With the upstream updater disabled its constructor no longer registers renderer IPC.
# The renderer maps a missing handler to Cannot_Update, so handle both retry actions here.
manual=b'async function oy(){try{$_.info(`starting force update`),await nh()}catch(e){$_.error(`Error during force update:`,t.fo(e))}}'
notice="""let htUpdateNotice;async function oy(){
 if(htAccounts.backend)return;
 try{if(!htUpdateNotice){
   const options={type:'info',title:'海拓更新',message:'请使用海拓安装包更新',detail:'Signal 随海拓一起更新，无需单独安装 Signal Desktop。',buttons:['知道了']};
   htUpdateNotice=(Q&&!Q.isDestroyed()?f.dialog.showMessageBox(Q,options):f.dialog.showMessageBox(options)).finally(()=>{htUpdateNotice=undefined});
 }await htUpdateNotice}catch(e){$_.error('Haituo update notice failed:',t.fo(e))}
}
if(ih()){for(const channel of ['updater/force-check','start-update']){
 f.ipcMain.handle(channel,event=>{if(Q&&event.sender===Q.webContents)return oy()})
}}
"""
raw=swap(raw,manual,notice.encode())
raw=swap(raw,b't.chatFontSize >= 12 && t.chatFontSize <= 24',b't.chatFontSize >= 6 && t.chatFontSize <= 24')
raw=swap(raw,b'name="chatFontSize" type="range" min="12" max="24"',b'name="chatFontSize" type="range" min="6" max="24"')
# A separate Electron application process for each opted-in account.
runtime=(HERE/'account-process.cjs').read_bytes().split(b'module.exports=',1)[1]
local_routes=b'(function(p,accountOf,getWindow){const Jp=()=>{};'
for name in ['activate-voice-control','capture-voice-media']:
    begin=b'const channel="caisheng:'+name.encode()+b'";const handle='
    assert raw.count(begin)==1
    callback=raw.split(begin,1)[1].split(b'; install(channel,handle);',1)[0]
    local_routes+=b'p.ipcMain.handle("caisheng:'+name.encode()+b'",'+callback+b');'
local_routes+=b'''p.ipcMain.handle('caisheng:web-native-send',event=>{
 accountOf(event);if(!getWindow())return false;
 event.sender.focus();
 for(const type of ['keyDown','keyUp'])event.sender.sendInputEvent({type,keyCode:'Enter'});
 return true
});})'''
raw=b'''const htWebRuntime='''+runtime+b'''
const htWorkerArgs=process.argv.filter(v=>v.startsWith('--haituo-web-account='));
if(htWorkerArgs.length){
 const electron=require('electron');
 if(htWorkerArgs.length!==1||!process.connected)process.exit(2);
 htWebRuntime(electron).child(htWorkerArgs[0].slice('--haituo-web-account='.length),'''+host+b','+local_routes+b''').catch(()=>electron.app.exit(2));
}else{
'''+raw+b'\n}\n'
out=ROOT/'.build/core-port/candidate'/rel;out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(raw)
subprocess.run(['node','--check',str(out)],check=True)
subprocess.run(['node',str(HERE/'check-account-icons.cjs'),str(out)],check=True)
# Use this same handler in the isolated native paint probe.
(out.parent/'probe-routes.cjs').write_bytes(b'module.exports='+local_routes+b';')
(out.parent/'probe-host.cjs').write_bytes(b'module.exports='+host+b';')
js=out.parent.parent/'js'
js.mkdir(exist_ok=True)
shutil.copyfile(ROOT/'src/app/js/haituo-wa-bootstrap.js',js/'haituo-wa-bootstrap.js')
print('Native host has original guest allowlist and session configuration; all other hosts deny webviews')
