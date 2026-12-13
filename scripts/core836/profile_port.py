"""Carry forward the original per-account data and IPC boundaries before 8.36 opens Signal SQL."""
from pathlib import Path
import subprocess
import json
import hashlib
from port_shell import ROOT, BASE, HERE
def attach(raw):
    # The original app reads the child flag before opening config.json. Keep stock
    # 8.36 selection on the main account; never fall back to that DB for a malformed child.
    a=b'let sd;if(process.env.SIGNAL_TEST_INFRA_TEST?'
    new=b'''const htArg=process.argv.filter(x=>x.startsWith('--caisheng-profile='));if(htArg.length>1)throw Error('Ambiguous Signal account');const htId=htArg.length?htArg[0].slice('--caisheng-profile='.length):'signal-main';if(!/^signal-[a-zA-Z0-9_-]{1,64}$/.test(htId))throw Error('Invalid Signal account');let sd;if(htId!=='signal-main'?sd=s.join(p.app.getPath('appData'),'Haituo','SignalProfiles',htId):process.env.SIGNAL_TEST_INFRA_TEST?'''
    if raw.count(a)!=1:raise ValueError('8.36 config initialization changed')
    raw=raw.replace(a,new)
    # Verify a flag on a trusted child is the ONLY change from the 8.36 wrapper.
    rel='bundles/preload/wrapper.js'
    original=subprocess.check_output(['git','show',BASE+':src/app/'+rel],cwd=ROOT)
    upstream=(ROOT/'.build/core-port'/json.loads((HERE/'lock.json').read_bytes())['signal']/rel).read_bytes()
    length,digest=json.loads((HERE/'lock.json').read_bytes())['upstream'][rel]
    if len(upstream)!=length or hashlib.sha256(upstream).hexdigest()!=digest:raise ValueError('Unexpected 8.36 wrapper')
    hook=b"process.argv.includes(`--caisheng-inprocess`)&&require('../../js/haituo-inprocess-ipc.js').wrapRenderer(t.ipcRenderer);"
    anchor=b'const i=(0,e.join)(__dirname,`main.js`)'
    if original.count(hook)!=1 or upstream.count(anchor)!=1 or upstream.count(b't=require(`electron`)')!=1 or hook in upstream:raise ValueError('Unverified 8.38 stable IPC wrapper boundary')
    updated=upstream.replace(anchor,hook+anchor)
    if updated.replace(hook,b'')!=upstream:raise ValueError('Altered unrelated wrapper bytes')
    out=ROOT/'.build/core-port/candidate'/rel
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_bytes(updated)
    # OS session restore can start yesterday's helper executable without the
    # parent IPC descriptor. Exit before requiring Signal, registering IPC,
    # selecting any profile or opening a database. The host restores its tabs.
    orphan=b"""if(process.argv.some(v=>v.startsWith('--caisheng-profile=')&&v!=='--caisheng-profile=signal-main')&&(typeof process.send!=='function'||!process.connected)){try{require('node:fs').writeSync(2,'Haituo: ignored detached Signal helper\\n')}catch{}process.exit(0)};"""
    return orphan+link_accounts(raw)


def link_accounts(raw):
    def swap(a,b):
        nonlocal raw
        if raw.count(a)!=1: raise ValueError('Signal account port source changed: '+repr(a[:80]))
        raw=raw.replace(a,b)
    def embed(file):
        body=(HERE/file).read_bytes()
        head=b'module.exports='
        if body.count(head)!=1:raise ValueError('Unexpected module export: '+file)
        return b'(function(){'+body.replace(head,b'return ')+b'\n})()'
    library=embed('signal-accounts.cjs')
    panes=embed('signal-panes.cjs')
    # Capture invoke handlers before the first 8.36 registration.
    at=b'h=e.o(h);let _=require(`node:diagnostics_channel`)'
    dep=b'''{
      getRoot:()=>Q,getEntry:()=>qv([$, `background.html`]),getPath:()=>$,
      media:htProfileMedia,mediaFiles:(session,userDataPath)=>Pg({session,userDataPath:m.realpathSync(userDataPath),unresolvedUserDataPath:userDataPath,installPath:m.realpathSync($),unresolvedInstallPath:$,isWindows:n.Rt.isWindows()}),
      secureView:require('../js/haituo-inprocess-view-security.js'),menu:require('../js/haituo-context-menu.js'),
      dispatch:(ch,args,ev)=>htProfileCapture.dispatch(ch,args,ev),
      readyConfig:async()=>({'get-config':await htProfileConfig(),'get-user-data-path':p.app.getPath('userData'),'locale-data':Gv().messages,'country-display-names':Gv().countryDisplayNames,'OS.getClassName':n.Rt.getClassName(),'native-theme:init':Bg()}),
      closeDB:async alive=>{if(By){await By;if(alive)await Jy();rp();await Dv.close()}}
    }'''
    injected=b"""const htIsBackend=process.argv.some(x=>x.startsWith('--caisheng-profile=')&&x!=='--caisheng-profile=signal-main'),
    htProfileMedia=require('../js/haituo-signal-media.js'),htMediaRegistry=htProfileMedia.createRegistry(),
    htProfileCapture=htIsBackend?require('../js/haituo-inprocess-ipc.js').capture(p.ipcMain):null;
    if(htIsBackend)htProfileMedia.serve(process,htMediaRegistry.handlers);
    const htAccounts="""+library+b'(p,'+dep+b','+panes+b');'
    swap(at,b'h=e.o(h);'+injected+b'let _=require(`node:diagnostics_channel`)')
    # For internal core restarts, retain its existing shutdown semantics and
    # signal the owner only via a reserved exit status. A normal stop/crash
    # must never respawn the profile. Normal renderer restarts use refresh().
    swap(b'function wm(){if(!n.Rt.isAppImage()',b'function wm(){if(htAccounts.backend){htAccounts.noteCoreRestart();return}if(!n.Rt.isAppImage()')
    swap(b'p.app.relaunch(),p.app.exit(1);return}let l=t.J',b'htAccounts.backend?(htAccounts.noteCoreRestart(),p.app.exit(htAccounts.coreExitCode(1))):(p.app.relaunch(),p.app.exit(1));return}let l=t.J')
    swap(b'onDatabaseInitializationError: Quitting application`),p.app.exit(1)',b'onDatabaseInitializationError: Quitting application`),p.app.exit(htAccounts.coreExitCode(1))')
    # The userData is already isolated. Keep the upstream per-directory single-instance lock.
    swap(b'Q=new p.BrowserWindow(g),Q.webContents.on(',b'Q=new p.BrowserWindow(htAccounts.windowOptions(g)),htAccounts.backend&&htAccounts.hide(Q),Q.webContents.on(')
    swap(b'await ry(Q,a.y()===a.v.Test?',b'!htAccounts.backend&&await ry(Q,a.y()===a.v.Test?')
    swap(b'e===`timeout`&&(Z.info(`sql.initialize is taking more than three seconds;',b'!htAccounts.backend&&e===`timeout`&&(Z.info(`sql.initialize is taking more than three seconds;')
    # Match the desktop shell: only the host owns a tray. Leaving Iv undefined
    # also prevents later settings / unread updates from creating a child icon.
    tray=b'Fv=new lh({i18n:Gv().i18n}),Fv.setMainWindow(Q),Fv.setEnabled(n.X(await Iv.get()))'
    swap(b'Gy=!0,Ky(),'+tray,b'htAccounts.backend&&await htAccounts.ready();Gy=!0,Ky(),!htAccounts.backend&&('+tray+b')')
    swap(b'!m&&Bv&&Bv.maximized&&Q.maximize(),!m&&Bv&&Bv.fullscreen&&Q.setFullScreen(!0)',
         b'!htAccounts.backend&&!m&&Bv&&Bv.maximized&&Q.maximize(),!htAccounts.backend&&!m&&Bv&&Bv.fullscreen&&Q.setFullScreen(!0)')
    for scheme in (b'attachment',b'asset',b'emoji'):
        at=b'p.protocol.handle(`'+scheme+b'`,'
        swap(at,b'htMediaRegistry.handle(p.protocol,`'+scheme+b'`,')
    swap(b'p.ipcMain.on(`get-config`,async e=>{let n=await jv()',b'async function htProfileConfig(){let n=await jv()')
    swap(b'e.returnValue=o.data}),p.ipcMain.on(`locale-data`',b'return o.data}p.ipcMain.on(`get-config`,async e=>{e.returnValue=await htAccounts.guardedSync(e,"get-config",htProfileConfig)}),p.ipcMain.on(`locale-data`')
    for channel,value in ((b'locale-data',b'Gv().messages'),(b'country-display-names',b'Gv().countryDisplayNames'),(b'OS.getClassName',b'n.Rt.getClassName()'),(b'native-theme:init',b'Bg()')):
        at=b'p.ipcMain.on(`'+channel+b'`,e=>{e.returnValue='+value+b'})'
        swap(at,at.replace(b'='+value,b'=htAccounts.guardedSync(e,`'+channel+b'`,()=>'+value+b')'))
    # The beta supplies userDataPath in get-config. Retain the legacy sync
    # channel only on the root/registered child's top frame for the old UI.
    anchor=b'p.ipcMain.on(`locale-data`,'
    if b'p.ipcMain.on(`get-user-data-path`' in raw:raise ValueError('Unexpected duplicate legacy path handler')
    swap(anchor,b'p.ipcMain.on(`get-user-data-path`,e=>{if(e.senderFrame===e.sender.mainFrame&&(e.sender===Q?.webContents||htAccounts.workspaceFor(e)))e.returnValue=htAccounts.guardedSync(e,"get-user-data-path",()=>p.app.getPath("userData"));else e.returnValue=null}),'+anchor)
    return raw
