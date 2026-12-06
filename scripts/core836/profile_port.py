"""Carry forward the original per-account data and IPC boundaries before 8.36 opens Signal SQL."""
from pathlib import Path
import subprocess
import json
import hashlib
from port_shell import ROOT, BASE, HERE
def attach(raw):
    # The original app reads the child flag before opening config.json. Keep stock
    # 8.36 selection on the main account; never fall back to that DB for a malformed child.
    a=b'let cd;if(r.t.has(`storagePath`)?'
    new=b'''const htArg=process.argv.filter(x=>x.startsWith('--caisheng-profile='));if(htArg.length>1)throw Error('Ambiguous Signal account');const htId=htArg.length?htArg[0].slice('--caisheng-profile='.length):'signal-main';if(!/^signal-[a-zA-Z0-9_-]{1,64}$/.test(htId))throw Error('Invalid Signal account');let cd;if(htId!=='signal-main'?cd=s.join(f.app.getPath('appData'),'Haituo','SignalProfiles',htId):r.t.has(`storagePath`)?'''
    if raw.count(a)!=1:raise ValueError('8.36 config initialization changed')
    raw=raw.replace(a,new)
    # Verify a flag on a trusted child is the ONLY change from the 8.36 wrapper.
    rel='bundles/preload/wrapper.js'
    original=subprocess.check_output(['git','show',BASE+':src/app/'+rel],cwd=ROOT)
    upstream=(ROOT/'.build/core-port/8.37.0'/rel).read_bytes()
    length,digest=json.loads((HERE/'lock.json').read_bytes())['upstream'][rel]
    if len(upstream)!=length or hashlib.sha256(upstream).hexdigest()!=digest:raise ValueError('Unexpected 8.36 wrapper')
    hook=b"process.argv.includes(`--caisheng-inprocess`)&&require('../../js/haituo-inprocess-ipc.js').wrapRenderer(t.ipcRenderer);"
    if original.count(hook)!=1 or original.replace(hook,b'').strip()!=upstream.strip():raise ValueError('Original child IPC hook is not the only change to the Signal preload wrapper')
    out=ROOT/'.build/core-port/candidate'/rel
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_bytes(original)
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
    at=b'm=e.o(m);let g=require(`node:diagnostics_channel`)'
    dep=b'''{
      getRoot:()=>Q,getEntry:()=>Kv([$, `background.html`]),getPath:()=>$,
      media:htProfileMedia,mediaFiles:async(session,profileDir)=>{const [userDataPath,installPath]=await Promise.all([W_(profileDir),W_($)]);Fg({session,userDataPath,unresolvedUserDataPath:profileDir,installPath,unresolvedInstallPath:$,isWindows:n.It.isWindows()})},
      secureView:require('../js/haituo-inprocess-view-security.js'),menu:require('../js/haituo-context-menu.js'),
      dispatch:(ch,args,ev)=>htProfileCapture.dispatch(ch,args,ev),
      readyConfig:async()=>({'get-config':await htProfileConfig(),'get-user-data-path':f.app.getPath('userData'),'locale-data':Wv().messages,'country-display-names':Wv().countryDisplayNames,'OS.getClassName':n.It.getClassName(),'native-theme:init':Vg()}),
      closeDB:async alive=>{if(zy){await zy;if(alive)await qy();ip();await Ev.close()}}
    }'''
    injected=b"""const htIsBackend=process.argv.some(x=>x.startsWith('--caisheng-profile=')&&x!=='--caisheng-profile=signal-main'),
    htProfileMedia=require('../js/haituo-signal-media.js'),htMediaRegistry=htProfileMedia.createRegistry(),
    htProfileCapture=htIsBackend?require('../js/haituo-inprocess-ipc.js').capture(f.ipcMain):null;
    if(htIsBackend)htProfileMedia.serve(process,htMediaRegistry.handlers);
    const htAccounts="""+library+b'(f,'+dep+b','+panes+b');'
    swap(at,b'm=e.o(m);'+injected+b'let g=require(`node:diagnostics_channel`)')
    # For internal core restarts, retain its existing shutdown semantics and
    # signal the owner only via a reserved exit status. A normal stop/crash
    # must never respawn the profile. Normal renderer restarts use refresh().
    swap(b'function Tm(){if(!n.It.isAppImage()',b'function Tm(){if(htAccounts.backend){htAccounts.noteCoreRestart();return}if(!n.It.isAppImage()')
    swap(b'f.app.relaunch(),f.app.exit(1);return}let l=t.J',b'htAccounts.backend?(htAccounts.noteCoreRestart(),f.app.exit(htAccounts.coreExitCode(1))):(f.app.relaunch(),f.app.exit(1));return}let l=t.J')
    swap(b'onDatabaseInitializationError: Quitting application`),f.app.exit(1)',b'onDatabaseInitializationError: Quitting application`),f.app.exit(htAccounts.coreExitCode(1))')
    # The userData is already isolated. Keep the upstream per-directory single-instance lock.
    swap(b'Q=new f.BrowserWindow(g),Q.webContents.on(',b'Q=new f.BrowserWindow(htAccounts.windowOptions(g)),htAccounts.backend&&htAccounts.hide(Q),Q.webContents.on(')
    swap(b'await ny(Q,a.y()===a.v.Test?',b'!htAccounts.backend&&await ny(Q,a.y()===a.v.Test?')
    swap(b'e===`timeout`&&(Z.info(`sql.initialize is taking more than three seconds;',b'!htAccounts.backend&&e===`timeout`&&(Z.info(`sql.initialize is taking more than three seconds;')
    # Match the desktop shell: only the host owns a tray. Leaving Pv undefined
    # also prevents later settings / unread updates from creating a child icon.
    tray=b'Pv=new uh({i18n:Wv().i18n}),Pv.setMainWindow(Q),Pv.setEnabled(n.J(await Fv.get()))'
    swap(b'Wy=!0,Gy(),'+tray,b'htAccounts.backend&&await htAccounts.ready();Wy=!0,Gy(),!htAccounts.backend&&('+tray+b')')
    swap(b'!m&&zv&&zv.maximized&&Q.maximize(),!m&&zv&&zv.fullscreen&&Q.setFullScreen(!0)',
         b'!htAccounts.backend&&!m&&zv&&zv.maximized&&Q.maximize(),!htAccounts.backend&&!m&&zv&&zv.fullscreen&&Q.setFullScreen(!0)')
    for scheme in (b'attachment',b'asset',b'emoji'):
        at=b'f.protocol.handle(`'+scheme+b'`,'
        swap(at,b'htMediaRegistry.handle(f.protocol,`'+scheme+b'`,')
    # Signal hands a solved captcha to whichever process owns the notification route, so the token
    # must reach the one account that is still waiting for it and never be guessed for another.
    swap(b'await new Promise(e=>{this.#e.push(e)})',
         b'await new Promise(e=>{this.#e.push(e);htAccounts.captcha.local(t.seq,token=>this.handleCaptcha(token))}).finally(()=>htAccounts.captcha.finished(t.seq))')
    swap(b'e.key===`captcha`?(pv.handleCaptcha(e.args.captchaId),Cv())',
         b'e.key===`captcha`?(htAccounts.captcha.route(e.args.captchaId,token=>pv.handleCaptcha(token)),Cv())')
    swap(b'f.ipcMain.on(`get-config`,async e=>{let n=await Av()',b'async function htProfileConfig(){let n=await Av()')
    swap(b'e.returnValue=o.data}),f.ipcMain.on(`locale-data`',b'return o.data}f.ipcMain.on(`get-config`,async e=>{e.returnValue=await htAccounts.guardedSync(e,"get-config",htProfileConfig)}),f.ipcMain.on(`locale-data`')
    for channel,value in ((b'locale-data',b'Wv().messages'),(b'country-display-names',b'Wv().countryDisplayNames'),(b'OS.getClassName',b'n.It.getClassName()'),(b'native-theme:init',b'Vg()'),(b'get-user-data-path',b'f.app.getPath(`userData`)')):
        at=b'f.ipcMain.on(`'+channel+b'`,e=>{e.returnValue='+value+b'})'
        swap(at,at.replace(b'='+value,b'=htAccounts.guardedSync(e,`'+channel+b'`,()=>'+value+b')'))
    return raw
