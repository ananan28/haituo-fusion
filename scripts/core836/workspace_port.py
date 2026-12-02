"""Link only original menu labels, account rename overlay and DOM unread heuristic into guarded 8.36 workspace IPC."""
from port_shell import HERE, ROOT, BASE, between
import subprocess, tempfile
from pathlib import Path

def factory():
    raw=subprocess.check_output(['git','show',BASE+':src/app/bundles/main.js'],cwd=ROOT)
    ui=(HERE/'workspace-ops.cjs').read_bytes()
    marker=b'module.exports='
    assert ui.count(marker)==1
    prompt=between(raw,b'function haituoPromptAccountLabelInPage(ownerWindow, label)',b'p.ipcMain.handle(`caisheng:edit-account-label`')
    add=between(raw,'async () => caishengShowTopMenu(`新增账号`, '.encode(),b')), p.ipcMain.handle(`caisheng:show-account-menu`').split(b', ',1)[1]
    account=between(raw,'async () => caishengShowTopMenu(`账号管理`, '.encode(),b'])), process.env.HAITUO_INPROCESS === `1` && $u === `signal-main`').split(b', ',1)[1]+b']'
    a=b'        const value = await n.executeJavaScript(`(()=>{try{let labelled=0,visual=0;'
    b=b'    }), p.ipcMain.removeHandler(`caisheng:web-native-send`)'
    unread=between(raw,a,b)
    linked=b'(function(d){'+prompt+b';const make=(function(){'+ui.replace(marker,b'return ')+b'\n})();return make(d,{promptLabel:haituoPromptAccountLabelInPage,addMenu:'+add+b',accountMenu:'+account+b',readUnread:async function(n){'+unread+b'}})})'

    with tempfile.TemporaryDirectory() as tmp:
        contract=Path(tmp)/'workspace-contract.cjs'
        contract.write_bytes(b'module.exports='+linked+b';')
        subprocess.run(['node',str(HERE/'check-workspaces.cjs'),str(contract)],cwd=ROOT,check=True)
    return linked
