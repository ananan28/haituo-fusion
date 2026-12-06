"""Port the 1.6.9 SignalContext boundary verbatim into the signed-off 8.36 renderer input.
This intermediate preload is never a standalone installable or connected to guest webviews.
"""
import hashlib
import pathlib
import subprocess
import tempfile
import sys
import json
from port_shell import link
from translation_port import render
from voice_port import render as voice_controls

ROOT = pathlib.Path(__file__).resolve().parents[2]
LOCK = json.loads((pathlib.Path(__file__).with_name('lock.json')).read_bytes())
REL = 'bundles/preload/main.js'
BASE = 'acba10a49ebf7039f22a631a29417d5ff8862da8'
OLD = subprocess.check_output(['git', 'show', BASE + ':src/app/' + REL], cwd=ROOT)
src = (ROOT / '.build/core-port' / LOCK['signal'] / REL).read_bytes()
size, digest = LOCK['upstream'][REL]
if len(src) != size or hashlib.sha256(src).hexdigest() != digest:
    sys.exit('Unexpected upstream Signal preload')
begin = b'            caishengIsChildProfile:'
end = b'            async getLocalizedEmojiList(e)'
anchor = b'mt={...dt,i18n:Ne,Emojify:_e,async getLocalizedEmojiList(e)'
if any(OLD.count(m) != 1 for m in (begin, end)) or src.count(anchor) != 1 or b'caishengIsChildProfile:' in src:
    sys.exit('Non-unique or changed renderer entry point')
api = OLD[OLD.index(begin):OLD.index(end)].replace(b'u.ipcRenderer',b'd.ipcRenderer')
if b'd=require(`electron`)' not in src or b'restartApp:()=>d.ipcRenderer.send(`restart`)' not in src:
    sys.exit('Verified beta Electron binding changed')
out = ROOT / '.build/core-port/candidate' / REL
out.parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
    tmp = pathlib.Path(tmp)
    transformed = src.replace(anchor,anchor.replace(b'async getLocalized',api+b'async getLocalized'))
    transformed = voice_controls(render(link(transformed, OLD, tmp)))
    # Keep the wrapper's script completion value: append a declaration, not an expression.
    begin=OLD.index(b'const haituoSignalChatPreviewInit = (function(){')
    end=OLD.index(b'/* HAITUO_SIGNAL_CHAT_PREVIEW_END */',begin)
    preview=OLD[begin:end].rstrip()
    assert preview.endswith(b'})();') and b'haituoSignalChatPreviewInit' not in transformed
    transformed+=b'\n'+preview+b'\n'
    for old,new in [(b'Math.max(12, Math.min(24, Number(config?.chatFontSize)',b'Math.max(6, Math.min(24, Number(config?.chatFontSize)'),
                    # This span is the shared Signal 8.36 body (plain text and rich runs).
                    (b'(0,PT.jsxs)(`span`,{children:[e&&(0,PT.jsxs)(PT.Fragment',b'(0,PT.jsxs)(`span`,{className:(p===AT.Timeline||p===AT.Quote)?"haituo-signal-message-body":undefined,children:[e&&(0,PT.jsxs)(PT.Fragment'),
                    (b'html body .module-message__text,html body .MessageText,html body .module-message-body__text{line-height:1.34!important;height:auto!important}${fontSize > 18 ? `html body .module-message__container--incoming:has(.module-message__text),html body .module-message__container--outgoing:has(.module-message__text){min-width:${Math.min(300, 160 + (fontSize - 18) * 18)}px!important;box-sizing:border-box!important}` : ``}',
                     b'html body .haituo-signal-message-body,html body .CaishengMessageTranslation__result{font-size:${fontSize}px!important;line-height:1.4!important}'),
                    (b'const size=Math.max(12,Math.min(24,Number(cfg.chatFontSize)||15));',b''),
                    (b'.CaishengPlatformShell .module-message__text,.CaishengPlatformShell .MessageText,.CaishengMessageTranslation__result{font-size:${size}px!important;line-height:1.4!important}',b''),
                    (b'role:`status`,children:visible.error',br"""role:`status`,children:String(visible.error).replace(/^(?:Error invoking remote method 'haituo-child-invoke': (?:Error: )?)+/u,"")"""),
                    (b'type: `range`, min: 12, max: 24, step: 1,\n                            value: m.chatFontSize',b'type: `range`, min: 6, max: 24, step: 1,\n                            value: m.chatFontSize')]:
        if transformed.count(old)!=1:raise ValueError('Unexpected Signal font setting: '+repr(old[:80]))
        transformed=transformed.replace(old,new)
    testfile = tmp/'main.js'
    testfile.write_bytes(transformed)
    subprocess.run(['node','--check',str(testfile)],check=True)
    bridge = tmp/'bridge.cjs'
    bridge.write_bytes(b'module.exports=(d,process)=>({'+api+b'});')
    subprocess.run(['node',str(ROOT/'scripts/core836/check-bridge.cjs'),str(bridge)],check=True)
    testfile.replace(out)
print('8.36 candidate native SignalContext port validated; native host and UI not certified.')
