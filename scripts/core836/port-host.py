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
raw=(ROOT/'.build/core-port'/cfg['signal']/rel).read_bytes()
size,digest=cfg['upstream'][rel]
if len(raw)!=size or hashlib.sha256(raw).hexdigest()!=digest:raise SystemExit('Unverified upstream main')
handlers=between(old,b'    function haituoMediaPermissionHandler(',b'    Z.webContents.on(`will-attach-webview`, haituoAttachWebviewHandler)')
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
opts=b'webPreferences:{...yv,nodeIntegration:!1,nodeIntegrationInWorker:!1,sandbox:!1,contextIsolation:!a.C(a.y()),preload:'
if raw.count(b'p=require(`electron`)')!=1 or raw.count(b's=require(`node:path`)')!=1:raise ValueError('Stable host imports changed')
raw=swap(raw,opts,opts.replace(b'...yv,',b'...yv,webviewTag:!process.argv.some(x=>x.startsWith(`--caisheng-profile=`)&&x!==`--caisheng-profile=signal-main`),'))
guard=b't.on(`will-attach-webview`,e=>{e.preventDefault()}),t.setWindowOpenHandler'
# Keep the publisher's global deny. Only the active main contents, on its exact local document,
# can ask for the baseline platform allowlist; the baseline handles web preferences and preload.
local=b'(()=>{try{const u=new URL(t.getURL());u.search="";u.hash="";return u.href===require("node:url").pathToFileURL(s.join($,"background.html")).href}catch{return false}})()'
raw=swap(raw,guard,b'const isHost=()=>t===Q?.webContents&&'+local+b';let h;t.on(`will-attach-webview`,(ev,prefs,params)=>{try{const endpoint=new URL(params.src);if(!isHost()||endpoint.protocol!=="https:"||endpoint.username||endpoint.password||endpoint.port)return ev.preventDefault();h??='+host+b'(p,s,$,Z,htGuestSessions);h.attach(ev,prefs,params)}catch{ev.preventDefault()}});t.on(`did-attach-webview`,(ev,g)=>{if(isHost()&&h){h.track(ev,g);htWorkspaces.track(t,g)}});t.setWindowOpenHandler')
raw=restore_host(attach_existing_profiles(attach_profiles(raw)))
# The 8.36 logger, per-profile config and backend IPC capture exist at this point.
# The host and translation router must resolve a guest session using the same map.
anchor=b'async function htProfileConfig(){'
raw=swap(raw,anchor,b'const htGuestSessions=new WeakMap();const htWorkspaces='+workspace_factory()+b'({electron:p,accounts:htAccounts,getRoot:()=>Q,entry:()=>qv([$,`background.html`]),workspaceForSession:s=>htGuestSessions.get(s)});const htTranslation='+desktop_tools(voice_tools(translation_factory()))+
         b'({electron:p,log:Z,profile:htId,accounts:htAccounts,workspaceForSession:s=>htGuestSessions.get(s),setTheme:Bh,getRoot:()=>Q});'+anchor)
# Upstream readiness also dispatches URIs. Keep it and the independent build-expiry path.
# With the upstream updater disabled its constructor no longer registers renderer IPC.
# The renderer maps a missing handler to Cannot_Update, so handle both retry actions here.
manual=b'async function sy(){try{ev.info(`starting force update`),await th()}catch(e){ev.error(`Error during force update:`,t.ro(e))}}'
notice="""let htUpdateNotice;async function sy(){
 if(htAccounts.backend)return;
 try{if(!htUpdateNotice){
   const options={type:'info',title:'海拓更新',message:'请使用海拓安装包更新',detail:'Signal 随海拓一起更新，无需单独安装 Signal Desktop。',buttons:['知道了']};
   htUpdateNotice=(Q&&!Q.isDestroyed()?p.dialog.showMessageBox(Q,options):p.dialog.showMessageBox(options)).finally(()=>{htUpdateNotice=undefined});
 }await htUpdateNotice}catch(e){ev.error('Haituo update notice failed:',t.ro(e))}
}
if(rh()){for(const channel of ['updater/force-check','start-update']){
 p.ipcMain.handle(channel,event=>{if(Q&&event.sender===Q.webContents)return sy()})
}}
"""
raw=swap(raw,manual,notice.encode())
raw=swap(raw,b't.chatFontSize >= 12 && t.chatFontSize <= 24',b't.chatFontSize >= 6 && t.chatFontSize <= 24')
raw=swap(raw,b'name="chatFontSize" type="range" min="12" max="24"',b'name="chatFontSize" type="range" min="6" max="24"')
out=ROOT/'.build/core-port/candidate'/rel;out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(raw)
subprocess.run(['node','--check',str(out)],check=True)
subprocess.run(['node',str(HERE/'check-account-icons.cjs'),str(out)],check=True)
# Use this same handler in the isolated native paint probe.
(out.parent/'probe-host.cjs').write_bytes(b'module.exports='+host+b';')
js=out.parent.parent/'js'
js.mkdir(exist_ok=True)
shutil.copyfile(ROOT/'src/app/js/haituo-wa-bootstrap.js',js/'haituo-wa-bootstrap.js')
print('Native host has original guest allowlist and session configuration; all other hosts deny webviews')
