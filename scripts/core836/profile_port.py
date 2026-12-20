"""Carry forward the original per-account data and IPC boundaries before 8.36 opens Signal SQL."""
from pathlib import Path
import subprocess
import json
import hashlib
from port_shell import ROOT, BASE, HERE
def attach(raw):
    # The original app reads the child flag before opening config.json. Keep stock
    # 8.36 selection on the main account; never fall back to that DB for a malformed child.
    a=b'let ud;if(process.env.SIGNAL_TEST_INFRA_TEST)'
    new=b'''const htArg=process.argv.filter(x=>x.startsWith('--caisheng-profile='));if(htArg.length>1)throw Error('Ambiguous Signal account');const htId=htArg.length?htArg[0].slice('--caisheng-profile='.length):'signal-main';if(!/^signal-[a-zA-Z0-9_-]{1,64}$/.test(htId))throw Error('Invalid Signal account');let ud;if(htId!=='signal-main'){ud=s.join(p.app.getPath('appData'),'Haituo','SignalProfiles',htId)}else if(process.env.SIGNAL_TEST_INFRA_TEST)'''
    if raw.count(a)!=1:raise ValueError('8.36 config initialization changed')
    raw=raw.replace(a,new)
    # Verify a flag on a trusted child is the ONLY change from the 8.36 wrapper.
    rel='bundles/preload/wrapper.js'
    original=subprocess.check_output(['git','show',BASE+':src/app/'+rel],cwd=ROOT)
    lock=json.loads((HERE/'lock.json').read_bytes())
    upstream=(ROOT/'.build/core-port'/lock['signal']/rel).read_bytes()
    length,digest=lock['upstream'][rel]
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
    at=b'h=e.o(h);let _=require(`node:diagnostics_channel`)'
    dep=b'''{
      getRoot:()=>Q,getEntry:()=>Xv([$, `background.html`]),getPath:()=>$,
      media:htProfileMedia,mediaFiles:async(session,profileDir)=>{const [userDataPath,installPath]=await Promise.all([J_(profileDir),J_($)]);Lg({session,userDataPath,unresolvedUserDataPath:profileDir,installPath,unresolvedInstallPath:$,isWindows:n.sn.isWindows()})},
      secureView:require('../js/haituo-inprocess-view-security.js'),menu:require('../js/haituo-context-menu.js'),
      dispatch:(ch,args,ev)=>htProfileCapture.dispatch(ch,args,ev),
      readyConfig:async()=>({'get-config':await htProfileConfig(),'get-user-data-path':p.app.getPath('userData'),'locale-data':Jv().messages,'country-display-names':Jv().countryDisplayNames,'OS.getClassName':n.sn.getClassName(),'native-theme:init':Ug()}),
      closeDB:async alive=>{if(Uy){await Uy;if(alive)await Zy();op();await Av.close()}}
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
    swap(b'function Dm(){if(!n.sn.isAppImage()',b'function Dm(){if(htAccounts.backend){htAccounts.noteCoreRestart();return}if(!n.sn.isAppImage()')
    swap(b'p.app.relaunch(),p.app.exit(1);return}let l=t.Z',b'htAccounts.backend?(htAccounts.noteCoreRestart(),p.app.exit(htAccounts.coreExitCode(1))):(p.app.relaunch(),p.app.exit(1));return}let l=t.Z')
    swap(b'onDatabaseInitializationError: Quitting application`),p.app.exit(1)',b'onDatabaseInitializationError: Quitting application`),p.app.exit(htAccounts.coreExitCode(1))')
    # The userData is already isolated. Keep the upstream per-directory single-instance lock.
    swap(b'Q=new p.BrowserWindow(g),Q.webContents.on(',b'Q=new p.BrowserWindow(htAccounts.windowOptions(g)),htAccounts.backend&&htAccounts.hide(Q),Q.webContents.on(')
    swap(b'await oy(Q,a.y()===a.v.Test?',b'!htAccounts.backend&&await oy(Q,a.y()===a.v.Test?')
    swap(b'e===`timeout`&&(Z.info(`sql.initialize is taking more than three seconds;',b'!htAccounts.backend&&e===`timeout`&&(Z.info(`sql.initialize is taking more than three seconds;')
    # Match the desktop shell: only the host owns a tray. Leaving Rv undefined
    # also prevents later settings / unread updates from creating a child icon.
    tray=b'Rv=new fh({i18n:Jv().i18n}),Rv.setMainWindow(Q),Rv.setEnabled(n.X(await zv.get()))'
    swap(b'Jy=!0,Yy(),'+tray,b'htAccounts.backend&&await htAccounts.ready();Jy=!0,Yy(),!htAccounts.backend&&('+tray+b')')
    swap(b'!m&&Uv&&Uv.maximized&&Q.maximize(),!m&&Uv&&Uv.fullscreen&&Q.setFullScreen(!0)',
         b'!htAccounts.backend&&!m&&Uv&&Uv.maximized&&Q.maximize(),!htAccounts.backend&&!m&&Uv&&Uv.fullscreen&&Q.setFullScreen(!0)')
    for scheme in (b'attachment',b'asset',b'emoji'):
        at=b'p.protocol.handle(`'+scheme+b'`,'
        swap(at,b'htMediaRegistry.handle(p.protocol,`'+scheme+b'`,')
    # Signal hands a solved captcha to whichever process owns the notification route, so the token
    # must reach the one account that is still waiting for it and never be guessed for another.
    swap(b'await new Promise(e=>{this.#e.push(e)})',
         b'await new Promise(e=>{this.#e.push(e);htAccounts.captcha.local(t.seq,token=>this.handleCaptcha(token))}).finally(()=>htAccounts.captcha.finished(t.seq))')
    swap(b'e.key===`captcha`?(_v.handleCaptcha(e.args.captchaId),Dv())',
         b'e.key===`captcha`?(htAccounts.captcha.route(e.args.captchaId,token=>_v.handleCaptcha(token)),Dv())')
    swap(b'p.ipcMain.on(`get-config`,async e=>{let n=await Pv()',b'async function htProfileConfig(){let n=await Pv()')
    swap(b'e.returnValue=o.data}),p.ipcMain.on(`locale-data`',b'return o.data}p.ipcMain.on(`get-config`,async e=>{e.returnValue=await htAccounts.guardedSync(e,"get-config",htProfileConfig)}),p.ipcMain.on(`locale-data`')
    for channel,value in ((b'locale-data',b'Jv().messages'),(b'country-display-names',b'Jv().countryDisplayNames'),(b'OS.getClassName',b'n.sn.getClassName()'),(b'native-theme:init',b'Ug()')):
        at=b'p.ipcMain.on(`'+channel+b'`,e=>{e.returnValue='+value+b'})'
        swap(at,at.replace(b'='+value,b'=htAccounts.guardedSync(e,`'+channel+b'`,()=>'+value+b')'))
    return raw
