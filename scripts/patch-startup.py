from pathlib import Path
import json
app=Path('macos/staging/app')

def once(s,old,new,marker,what):
    # The reviewed Zoom line ships bundles that already carry these edits, so the committed source
    # holds the finished form and this script has to recognize it instead of asserting a pre-edit
    # anchor that no longer exists. Recognition is by a marker inside the inserted text, because the
    # old anchor is a substring of the new block: matching on it would insert the block a second
    # time. Anything that has neither marker nor anchor means the bundle is not what we think it is.
    if marker in s: return s
    assert s.count(old)==1, 'startup anchor drift ('+what+'): neither marker nor a unique anchor'
    return s.replace(old,new,1)

p=app/'bundles/main.js'
s=p.read_text(encoding='utf-8')
# The shared 1.6.1 lifecycle module owns dom-ready replay on both platforms.
# Windows only adds restore notification here; do not match an entire old tail.
s=once(s,'    Z.on(`show`, b),','    Z.on(`show`, b), Z.on(`restore`, b),',
       'Z.on(`show`, b), Z.on(`restore`, b)','restore replay')
assert 'haituo-window-activation.js' in s
assert s.count('Z.on(`restore`, b),')==1,'the restore listener must appear exactly once'
s=once(s,'p.ipcMain.handle(`database-ready`, async () => {','''p.ipcMain.handle(`haituo:is-window-visible`, event => {
    const win = p.BrowserWindow.fromWebContents(event.sender);
    return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
}), p.ipcMain.handle(`database-ready`, async () => {''',
       'p.ipcMain.handle(`haituo:is-window-visible`','window visibility handler')
assert s.count('haituo:is-window-visible')==1,'the visibility handler must be registered exactly once'
p.write_text(s,encoding='utf-8')
p=app/'bundles/preload/main.js'
s=p.read_text(encoding='utf-8')
# hvn is the pane's own show-notification waiter; the visibility probe in front of it is also what
# scripts/zoom-patch.json carries for the Zoom line, so this must be recognized, not re-inserted.
s=once(s,'    async function hvn() {\n        await wvn;\n    }','''    async function hvn() {
        // A reload can miss the original show notification while the window remains visible.
        if (await u.ipcRenderer.invoke(`haituo:is-window-visible`)) return;
        await wvn;
    }''','if (await u.ipcRenderer.invoke(`haituo:is-window-visible`)) return;','hvn visibility probe')
assert s.count('haituo:is-window-visible')==1,'the preload must ask about visibility exactly once'
p.write_text(s,encoding='utf-8')
p=app/'package.json'
pkg=json.loads(p.read_text(encoding='utf-8'))
assert pkg['signalProtocolVersion']=='8.29.0-alpha.1'
pkg['version']=json.loads(Path('project.json').read_text(encoding='utf-8'))['versions']['windows']
p.write_text(json.dumps(pkg,ensure_ascii=False,indent=2),encoding='utf-8')
print('Repaired window visibility handshake and startup replay for Windows release build')
