"""Restore the baseline settings UI, screen capture controller and their approved local entry points."""
import subprocess
from port_shell import ROOT, BASE, between

def extend(factory):
    src=subprocess.check_output(['git','show',BASE+':src/app/bundles/main.js'],cwd=ROOT)
    def replace(data,before,after):
        if data.count(before)!=1: raise ValueError('1.6.9 settings/screenshot anchor changed: '+repr(before[:65]))
        return data.replace(before,after)
    # The original settings are applied inside the translation factory. Rebind to the
    # actual desktop controllers without exporting decrypted private config to IPC.
    factory=replace(factory,b'const haituoScreenshotController=deps.screenshotController?.(),caishengSettingsWindow=deps.settingsWindow?.();',b'')
    settings=between(src,b'async function haituoShowSettingsWindow() {',b'p.ipcMain.removeHandler(`caisheng:show-settings-window`)')
    settings=replace(settings,b'async function haituoShowSettingsWindow() {',b'async function haituoShowSettingsWindow() {const Z=deps.getRoot();if($u!=="signal-main"){process.send?.({type:"haituo-show-settings-panel"});return {ok:true}}')
    settings=replace(settings,b'JSON.stringify({ ...$p(), brandBadgeText:',b'JSON.stringify({ ...haituoRedactTranslationConfig($p()), brandBadgeText:')
    block='<label class="check"><input type="checkbox" name="blockChineseOutgoing">禁止直接发送中文</label>'
    settings=replace(settings,block.encode(),(block+block.replace('blockChineseOutgoing','spaceTranslationEnabled').replace('禁止直接发送中文','空格翻译')).encode())
    settings=replace(settings,b",'blockChineseOutgoing']",b",'blockChineseOutgoing','spaceTranslationEnabled']")
    # The reader target is fixed; do not show an unrelated preference as effective.
    row_start='<label class="row"><span>我的语言（WhatsApp 入站 / 回译）'.encode()
    assert settings.count(row_start)==1
    a=settings.index(row_start);b=settings.index(b'</select></label>',a)+len(b'</select></label>')
    settings=settings[:a]+'<div class="row"><span>接收译文语言</span><span>中文</span></div>'.encode()+settings[b:]
    # Keep data: settings inert, allow only the private action scheme; the body contains key-input controls.
    settings=replace(settings,b'if (!url.startsWith(`haituo-settings://`)) return;\n        event.preventDefault();',b'event.preventDefault();if (!url.startsWith(`haituo-settings://`)) return;')
    settings=replace(settings,b'if (action === `close`)',b'if(!["close","save","screenshot","preview"].includes(action))return;if (action === `close`)')
    # As in 1.6.9, appearance changes apply immediately. Only explicit Save/Screenshot
    # may send the rest of the form. Whitelist again on receipt, independent of the UI.
    appearance=b'["chatFontSize","chatTextColor","outgoingBubbleColor","incomingBubbleColor","incomingBubbleLinked","nativeTheme","darkTheme","chatTextGradientIndex","outgoingBubbleGradientIndex"]'
    settings=replace(settings,b"function send(action){location.href=",b"function send(action){const all=action==='close'?{}:collect();const data=action==='preview'?Object.fromEntries("+appearance+b".map(k=>[k,all[k]])):all;location.href=")
    settings=replace(settings,b'encodeURIComponent(JSON.stringify(collect()))',b'encodeURIComponent(JSON.stringify(data))')
    settings=replace(settings,b'const applied = haituoApplyTranslationConfig(payload);',b'const patch=action==="preview"?Object.fromEntries('+appearance+b'.filter(k=>Object.hasOwn(payload,k)).map(k=>[k,payload[k]])):payload;const applied = haituoApplyTranslationConfig(patch);')
    keys=b'["autoTranslateIncoming","backTranslationEnabled","groupBackTranslationEnabled","blockChineseOutgoing","spaceTranslationEnabled"]'
    settings=replace(settings,b'["close","save","screenshot","preview"]',b'["close","save","screenshot","preview","policy"]')
    settings=replace(settings,b'function collect(){',b"for(const k of "+keys+b"){form.elements[k].onchange=()=>{const patch=Object.fromEntries("+keys+b".map(name=>[name,form.elements[name].checked]));location.href='haituo-settings://policy?value='+encodeURIComponent(JSON.stringify(patch))}}function collect(){")
    settings=replace(settings,b'const patch=action==="preview"?',b'const patch=action==="policy"?Object.fromEntries('+keys+b'.filter(k=>typeof payload[k]==="boolean").map(k=>[k,payload[k]])):action==="preview"?')
    settings=replace(settings,b'}), place();haituoSettingsVisibility',b'});caishengSettingsWindow.webContents.setWindowOpenHandler(()=>({action:"deny"}));place();haituoSettingsVisibility')
    # A long-lived dialog must not resubmit old model pools on Save.
    # Compare normalized form values (including disabled and masked fields).
    settings=replace(settings,b"form.onsubmit=e=>",b"const initialForm=collect();form.onsubmit=e=>")
    settings=replace(settings,b")):all;location.href=",b")):Object.fromEntries(Object.entries(all).filter(([key,value])=>JSON.stringify(value)!==JSON.stringify(initialForm[key])));location.href=")
    # Reuse 1.6.9's typed confirmation dialog and platform-specific uninstall entry.
    uninstall=between(src,b"p.ipcMain.handle('haituo:uninstall',async event=>{",b"p.ipcMain.handle('haituo:start-screenshot'")
    uninstall=replace(uninstall,b"Jp(event.senderFrame?.url||'');",b"verifyDesktop(event);const Z=deps.getRoot(),$=p.app.getAppPath(),c=require('node:child_process');")
    control=between(src,b"if ($u === 'signal-main') p.app.whenReady().then(() => {\n    haituoScreenshotController",b"if(process.env.HAITUO_WA_GUEST_TEST")
    control=replace(control,b"getAppWindow:()=>Z,openSettings:async()=>{Z?.show();",b"getAppWindow:deps.getRoot,openSettings:async()=>{const Z=deps.getRoot();Z?.show();")
    css=between(src,b'function haituoNativeSettingsCss(mode) {',b'const haituoNativeSignalCssKeys')
    if css.strip() in factory: css=b''
    suffix=b"""
if(typeof deps.getRoot!=='function')throw Error('Missing 8.36 desktop tools root');
let haituoScreenshotController,caishengSettingsWindow,recording=false,timer;
const owners=new Set();
function verifyDesktop(ev){
 const root=deps.getRoot(),wc=ev?.sender,frame=ev?.senderFrame;
 if(!wc||wc!==root?.webContents||!frame||frame!==wc.mainFrame)throw Error('Untrusted desktop control');
 const url=new URL(frame.url),expected=require('node:url').pathToFileURL(s.join(p.app.getAppPath(),'background.html'));url.search='';url.hash='';
 if(url.href!==expected.href)throw Error('Invalid desktop page');
}
function haituoRaiseOverlayWindow(w){if(!w||w.isDestroyed())return false;w.setAlwaysOnTop(false);w.show();w.focus();return true}
function haituoSettingsVisibility(open,owner){if($u!=='signal-main'){process.send?.({type:'haituo-settings-visibility',open:!!open,owner});return}if(open)owners.add(owner);else owners.delete(owner)}
function setRecording(v){recording=v===true;clearTimeout(timer);if($u!=='signal-main'){process.send?.({type:'haituo-shortcut-recording',active:recording});return}
 if(recording){haituoScreenshotController?.pauseShortcut();timer=setTimeout(()=>setRecording(false),30000);timer.unref?.()}else haituoScreenshotController?.resumeShortcut()}
function closeSettings(){if($u!=='signal-main'){process.send?.({type:'haituo-close-settings'});return}caishengSettingsWindow?.close();deps.getRoot()?.webContents.send('haituo:close-settings');owners.clear();accounts.forEachChild((id,child)=>caishengSendChild(child,{type:'haituo-close-settings-view'}))}
function requestShot(mode){mode=mode==='capture'?'capture':'translate';if($u!=='signal-main'){process.send?.({type:'haituo-start-screenshot',mode});return {ok:true}}
 if(!haituoScreenshotController)throw Error('Screenshot controller not ready');closeSettings();return new Promise((resolve,reject)=>setTimeout(()=>Promise.resolve(haituoScreenshotController.start({mode})).then(resolve,reject),250))}
function show(ev){verifyDesktop(ev);return haituoShowSettingsWindow()}
p.ipcMain.handle('haituo:start-screenshot',(ev,mode)=>{verifyDesktop(ev);return requestShot(mode)});
p.ipcMain.handle('haituo:shortcut-recording',(ev,active)=>{verifyDesktop(ev);setRecording(active);return {ok:true}});
p.ipcMain.on('haituo:settings-visibility',(ev,open,owner)=>{try{verifyDesktop(ev);haituoSettingsVisibility(open,owner==='composer'?'composer':'inline')}catch{}});
p.ipcMain.handle('caisheng:show-settings-window',show);
p.ipcMain.on('caisheng:show-settings-window-event',ev=>{try{show(ev).catch(()=>{})}catch{}});
p.ipcMain.on('caisheng:show-settings-window-sync',ev=>{try{show(ev).catch(()=>{});ev.returnValue={ok:true}}catch{ev.returnValue={ok:false}}});
if($u==='signal-main'){
 accounts.onChildMessage((id,child,msg)=>{switch(msg?.type){
 case 'haituo-show-settings-panel':haituoShowSettingsWindow().catch(()=>{});break;
 case 'haituo-shortcut-recording':setRecording(msg.active);break;
 case 'haituo-close-settings':closeSettings();break;
 case 'haituo-settings-visibility':haituoSettingsVisibility(msg.open,id+':'+(msg.owner==='composer'?'composer':'inline'));break;
 case 'haituo-start-screenshot':requestShot(msg.mode).catch(()=>X.warn('Screenshot failed'));break;
 }});
 p.app.on('web-contents-created',(_,wc)=>{wc.on('before-input-event',(event,input)=>{
 if(recording||input.type!=='keyDown'||!['escape','f5','r'].includes(String(input.key||'').toLowerCase()))return;
 const root=deps.getRoot(),child=accounts.workspaceFor({sender:wc,senderFrame:wc.mainFrame});
 if(!root||(!child&&wc!==root.webContents&&!workspaceForSession(wc.session)))return;
 if(input.key==='Escape'){if(owners.size)closeSettings();return}
 const key=String(input.key||'').toLowerCase(),shortcut=String($p().refreshShortcut??$p().shortcut??'ctrl-r').toLowerCase();
 if((shortcut==='f5'&&key==='f5')||(key==='r'&&input.control&&(shortcut==='ctrl-r'&&!input.shift||shortcut==='ctrl-shift-r'&&input.shift))){event.preventDefault();root.webContents.send('caisheng:refresh-current')}
 })});
}else process.on('message',msg=>{if(msg?.type==='haituo-close-settings-view')deps.getRoot()?.webContents.send('haituo:close-settings')});
"""
    needle=b'return {readPublic:'
    return replace(factory,needle,b'\n'.join([suffix,css,settings,uninstall,control,needle]))

if __name__=='__main__':
    # Write the same combination of modules as port-host.py for the isolated desktop contract.
    import sys
    from pathlib import Path
    from translation_port import module
    from voice_port import extend as with_voice
    dest=Path(sys.argv[1]);dest.parent.mkdir(parents=True,exist_ok=True)
    dest.write_bytes(b'module.exports='+extend(with_voice(module()))+b';\n')

def restore_host(raw):
    """Preserve original primary-account context menu and replay activation on a visible host."""
    import hashlib
    src=subprocess.check_output(['git','show',BASE+':src/app/bundles/main.js'],cwd=ROOT)
    start=b'c.setSpellCheckerLanguages(d),e.webContents.on(`context-menu`'
    if raw.count(start)!=1:raise ValueError('Unexpected native context menu mount')
    i=raw.index(start);j=raw.index(b'};t.Dt(),t.Ba();const Ft=',i)
    if hashlib.sha256(raw[i:j]).hexdigest()!='4ea14bb0e7b3a4c9bf79e9330a781f395ec73c5c6fbc27167c46cc197a92da82':raise ValueError('Unverified native menu implementation')
    old=between(src,b"require('../js/haituo-context-menu.js').install({\n        electron:p,",b'\n};\n\nt.nt(), t.Na();').strip()
    if old.count(b'electron:p,')!=1 or not old.endswith(b'});'):raise ValueError('Unexpected baseline menu')
    raw=raw[:i]+b'c.setSpellCheckerLanguages(d),'+old[:-1].replace(b'electron:p,',b'electron:p,')+raw[j:]
    at=b'Q.on(`show`,x),Q.webContents.on(`devtools-reload-page`,'
    if raw.count(at)!=1:raise ValueError('Unexpected native window activation path')
    return raw.replace(at,b'Q.on(`show`,x),require("../js/haituo-window-activation.js").replayOnRendererReady(Q,x),Q.webContents.on(`devtools-reload-page`,')
