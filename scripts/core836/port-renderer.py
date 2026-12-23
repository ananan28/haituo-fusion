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
anchor = b'...ft,i18n:Pe,Emojify:ve,async getLocalizedEmojiList(e)'
if any(OLD.count(m) != 1 for m in (begin, end)) or src.count(anchor) != 1 or b'caishengIsChildProfile:' in src:
    sys.exit('Non-unique or changed renderer entry point')
api = OLD[OLD.index(begin):OLD.index(end)]
guest=(ROOT/'src/app/js/caisheng-webview-preload.js').read_bytes()
formatter=guest[guest.index(b'function haituoModelError('):guest.index(b'async function haituoInvokeModel(')]
for channel in [b'translate',b'transcribe-audio']:
    call=b'u.ipcRenderer.invoke(`caisheng:'+channel+b'`, e)'
    assert api.count(call)==1
    api=api.replace(call, call+b'.catch(error=>{throw Error(haituoModelError(error))})')
src=src.replace(b'(function(require, __dirname, exports){',b'(function(require, __dirname, exports){'+formatter,1)
assert src.count(b'function haituoModelError(')==1
if b'd=require(`electron`)' not in src or b'setIsCallActive:e=>d.ipcRenderer.send(' not in src:
    sys.exit('8.36 Electron binding changed')
out = ROOT / '.build/core-port/candidate' / REL
out.parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
    tmp = pathlib.Path(tmp)
    transformed = src.replace(anchor,anchor.replace(b'async getLocalized',api+b'async getLocalized'))
    transformed = voice_controls(render(link(transformed, OLD, tmp)))
    # Bind notification activation to this renderer, never a profile supplied by the page.
    def patch_notice(key, replacement):
        global transformed
        assert transformed.count(key)==1,key
        transformed=transformed.replace(key,replacement)
    hook=b'async function HMt({job:e,isLastAttempt:n,'
    patch_notice(hook,'''function htDownloadHint(job,message,error,last){
 try{
  if(!job.isManualDownload||document.hidden||!message.attributes.conversationId||
     jb(window.reduxStore.getState())!==message.attributes.conversationId)return;
  const status=Number(error?.status||error?.code);
  const reason=error instanceof jA?'附件过大':error?.code==='ENOSPC'?'存储空间不足':
      status===429?'附件下载限流':navigator.onLine===false?'网络已断开':
      status>=500&&status<600?'附件服务暂不可用':'附件下载失败';
  const node=document.createElement('div');
  node.id='haituo-download-status';
  node.setAttribute('role','status');
  node.style.cssText='position:fixed;bottom:80px;left:50%;transform:translateX(-50%);pointer-events:none;background:#333;color:white;padding:10px 14px;border-radius:10px;z-index:2147483646';
  node.textContent=reason+(error instanceof jA?'':last?'，请稍后点击下载箭头重试':'，稍后自动重试');
  document.getElementById(node.id)?.remove();
  document.body.appendChild(node);
  setTimeout(()=>node.remove(),3600);
 }catch{}
}
'''.encode()+hook)
    hook=b'if(l instanceof jA)return HP.info('
    patch_notice(hook,b'if(l instanceof jA)return !r.abortSignal.aborted&&htDownloadHint(e,c,l,true),HP.info(')
    hook=b'let u=`${s}: Failed to fetch attachment, attempt'
    patch_notice(hook,b'if(!r.abortSignal.aborted)htDownloadHint(e,c,l,n);'+hook)
    # Both Signal's picker and drop feed the same native attachment action.
    photo=guest[guest.index(b'function haituoTransferFiles('):guest.index(b'function haituoInstallPhotoTransfer(')]
    hook=b'function aon({conversationId:e,files:n,flags:r}){return async(a,o)=>{if(!n.length||jb(o())!==e)return;'
    patch_notice(hook,photo+hook+b'n=n.map(haituoPhotoFile);')
    patch_notice(b'if(t.stopPropagation(),t.preventDefault(),!t.dataTransfer||t.dataTransfer.types[0]!==`Files`)return;let{files:n}=t.dataTransfer;o({conversationId:e,files:Array.from(n),flags:null})',
                 b't.stopPropagation();t.preventDefault();let n=haituoTransferFiles(t.dataTransfer);if(n.length)o({conversationId:e,files:n,flags:null})')
    hook=b'd.ipcRenderer.on(`show-conversation-via-token`,'
    patch_notice(hook,b'''d.ipcRenderer.on("haituo:notification-selected",(_,id,route)=>{
        const tab=document.querySelector('button[data-caisheng-tab-workspace="'+CSS.escape(id)+'"]');
        if(!tab)return;
        tab.click();
        if(!route)return;
        let attempts=0;
        requestAnimationFrame(function deliver(){
            const view=document.querySelector('webview[data-caisheng-workspace="'+CSS.escape(id)+'"]');
            if(!view||view.getWebContentsId()!==route.contentsId)return;
            if(view.getAttribute("data-haituo-active")==="true")
                Promise.resolve(view.send("haituo:open-notified-chat",route.key)).catch(()=>{});
            else if(++attempts<10)requestAnimationFrame(deliver);
        });
    }),'''+hook)
    hook=b'showConversationViaNotification({conversationId:e,messageId:t,storyId:n}){'
    patch_notice(hook,hook+b'window.SignalContext.haituoSignalNoticeClick();')
    hook=b'            caishengIsChildProfile:'
    patch_notice(hook,b'            haituoSignalNoticeClick(){u.ipcRenderer.send("haituo:signal-notification-click")},'+hook)
    hook=b'u.ipcRenderer.invoke(`caisheng:show-web-notification`, {'
    patch_notice(hook,hook+b'workspaceId:e.id,contentsId:node.getWebContentsId(),route:payload.noticeRoute,')
    patch_notice('body: `收到新的 WhatsApp 消息`'.encode(),'body: e.platformId==="telegram"?"收到新的 Telegram 消息":"收到新的 WhatsApp 消息"'.encode())
    # Keep the wrapper's script completion value: append a declaration, not an expression.
    begin=OLD.index(b'const haituoSignalChatPreviewInit = (function(){')
    end=OLD.index(b'/* HAITUO_SIGNAL_CHAT_PREVIEW_END */',begin)
    preview=OLD[begin:end].rstrip()
    assert preview.endswith(b'})();') and b'haituoSignalChatPreviewInit' not in transformed
    transformed+=b'\n'+preview+b'\n'
    for old,new in [(b'Math.max(12, Math.min(24, Number(config?.chatFontSize)',b'Math.max(6, Math.min(24, Number(config?.chatFontSize)'),
                    # This span is the shared Signal 8.36 body (plain text and rich runs).
                    (b'(0,RT.jsxs)(`span`,{children:[e&&(0,RT.jsxs)(RT.Fragment',b'(0,RT.jsxs)(`span`,{className:(p===NT.Timeline||p===NT.Quote)?"haituo-signal-message-body":undefined,children:[e&&(0,RT.jsxs)(RT.Fragment'),
                    (b'html body .module-message__text,html body .MessageText,html body .module-message-body__text{line-height:1.34!important;height:auto!important}${fontSize > 18 ? `html body .module-message__container--incoming:has(.module-message__text),html body .module-message__container--outgoing:has(.module-message__text){min-width:${Math.min(300, 160 + (fontSize - 18) * 18)}px!important;box-sizing:border-box!important}` : ``}',
                     b'html body .haituo-signal-message-body,html body .CaishengMessageTranslation__result{font-size:${fontSize}px!important;line-height:1.4!important}'),
                    (b'const size=Math.max(12,Math.min(24,Number(cfg.chatFontSize)||15));',b''),
                    (b'.CaishengPlatformShell .module-message__text,.CaishengPlatformShell .MessageText,.CaishengMessageTranslation__result{font-size:${size}px!important;line-height:1.4!important}',b''),
                    (b'role:`status`,children:visible.error',br"""role:`status`,children:String(visible.error).replace(/^(?:Error invoking remote method 'haituo-child-invoke': (?:Error: )?)+/u,"")"""),
                    (b'type: `range`, min: 12, max: 24, step: 1,\n                            value: m.chatFontSize',b'type: `range`, min: 6, max: 24, step: 1,\n                            value: m.chatFontSize')]:
        if transformed.count(old)!=1:raise ValueError('Unexpected Signal font setting')
        transformed=transformed.replace(old,new)
    # Preserve Signal's request schema, response handling and native installer.
    # Stored relative paths can contain Windows separators. Serialize like
    # the official read URL, without changing the actual account file path.
    patch_notice(b'n.pathname=t,n.searchParams.set(`disposition`,e);let r=await fetch(n,{method:`DELETE`})',
                 br'n.pathname=t.replace(/\\/g,"/"),n.searchParams.set(`disposition`,e);let r=await fetch(n,{method:`DELETE`})')
    patch_notice(b'        if (!window.__haituoIncomingColorTimer) window.__haituoIncomingColorTimer = setInterval(() => window.__haituoApplyBubbleColors?.(), 800);',
                 b'''        if (!window.__haituoBubbleObserver && typeof MutationObserver==="function" && document.documentElement) {
            // New bubbles get the stylesheet immediately. Resolve inline overrides only
            // for changed subtrees, including React reusing the same node on scroll.
            const selector=".module-message__container--incoming,.module-message__container--outgoing,.module-message__container";
            const paint=bubble=>{
                const incoming=bubble.matches(".module-message__container--incoming,.module-message--incoming .module-message__container");
                const outgoing=bubble.matches(".module-message__container--outgoing,.module-message--outgoing .module-message__container");
                const selected=incoming?window.__haituoIncomingColor:outgoing?window.__haituoOutgoingColor:null;
                if(selected){
                    bubble.style.setProperty("background",selected,"important");
                    bubble.style.setProperty("background-image","none","important");
                    bubble.dataset.haituoIncomingCustom="1";
                }else if(bubble.dataset.haituoIncomingCustom){
                    bubble.style.removeProperty("background");
                    bubble.style.removeProperty("background-image");
                    delete bubble.dataset.haituoIncomingCustom;
                }
            };
            window.__haituoBubbleObserver=new MutationObserver(records=>{
                const pending=new Set();
                for(const record of records){
                    const nodes=record.type==="attributes"?[record.target]:record.addedNodes;
                    for(const node of nodes){
                        if(node.nodeType!==1||!node.isConnected)continue;
                        if(node.matches(selector))pending.add(node);
                        if(record.type==="childList"||node.matches(".module-message--incoming,.module-message--outgoing"))
                            for(const child of node.querySelectorAll(selector))pending.add(child);
                    }
                }
                for(const bubble of pending)paint(bubble);
            });
            window.__haituoBubbleObserver.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["class"]});
        }
''')
    # A 204 means the phone hasn't finished uploading. Upstream 8.37 tests
    # remaining != null even after Math.max returns zero, creating a tight loop.
    start=transformed.index(b'async function Fkn({timeout:e=t.Xn,abortSignal:n})')
    end=transformed.index(b'async function Ikn(',start)
    old=transformed[start:end]
    assert b'while(!e||a!=null)' in old and old.count(b'call:`transferArchive`')==1
    request=old[old.index(b'jG({host:'):old.index(b';if(c.status===200)')]
    poll=(ROOT/'scripts/core836/link-history.cjs').read_bytes().split(b'module.exports=',1)[1].strip().rstrip(b';')
    request=request.replace(b'abortSignal:n,',b'abortSignal:signal,')
    assert b'abortSignal:signal,' in request
    transformed=transformed[:start]+b'async function Fkn({timeout:e,abortSignal:n}){return ('+poll+b')({timeout:e,abortSignal:n,request:(o,signal)=>'+request.replace(b'urlParameters:e?',b'urlParameters:o?')+b'})}'+transformed[end:]
    patch_notice(b'children:a(`icu:BackupImportScreen__progressbar-hint--preparing`)', 'children:navigator.language.startsWith("zh")?"正在等待手机上传聊天记录，请保持手机上的 Signal 联网。":a(`icu:BackupImportScreen__progressbar-hint--preparing`)'.encode())
    patch_notice(b'description:t(`icu:BackupImportScreen__error__body`)', 'description:n===Tg.WaitForBackup&&navigator.language.startsWith("zh")?"未收到完整的聊天记录。请检查手机和电脑网络，然后点击重试。":t(`icu:BackupImportScreen__error__body`)'.encode())
    # Re-enter the official download path only after the previous stream
    # has settled. It stats the partial file and uses the stored CDN archive.
    hook=b'async#d({downloadPath:e,ephemeralBackupKey:n,onProgress:a}){'
    patch_notice(hook,hook.replace(b'onProgress:a',b'onProgress:a,htAttempt=0'))
    hook=b'let c=(e,t)=>{a?.(Tg.Download,e,t)};'
    patch_notice(hook,hook+b'''const htResume=async()=>{
      await new Promise(resolve=>{
        function done(){clearTimeout(timer);o.signal.removeEventListener("abort",done);resolve()}
        const timer=setTimeout(done,1000*2**htAttempt);
        o.signal.addEventListener("abort",done,{once:true});
        if(o.signal.aborted)done();
      });
      if(o.signal.aborted)throw new PL;
      return this.#d({downloadPath:e,ephemeralBackupKey:n,onProgress:a,htAttempt:htAttempt+1})
    };
    const htTransient=err=>n!=null&&htAttempt<3&&V.get("backupTransitArchive")!=null&&
      !(err instanceof NL)&&err.name!=="AbortError"&&
      [-1,408,502,503,504,"ETIMEDOUT","ECONNRESET","ERR_STREAM_PREMATURE_CLOSE","EPIPE"].includes(err.code);
    ''')
    hook=b'if(e instanceof t.Ra&&e.code===404)return!1;throw e instanceof NL?e:(nG.error('
    patch_notice(hook,b'if(htTransient(e))return htResume();'+hook)
    hook=b'await(0,_.pipeline)(l,(0,f.createWriteStream)(e,{flags:`a`,start:s})),o.signal.aborted'
    patch_notice(b'if('+hook,b'try{'+hook.split(b',o.signal')[0]+b'}catch(err){if(o.signal.aborted)throw new PL;if(htTransient(err))return htResume();throw err}if(o.signal.aborted')
    # The donor used u for Electron. Isolate it from the new URL binding.
    transformed=transformed.replace(b'u.ipcRenderer',b'htNativeElectron.ipcRenderer')
    transformed=transformed.replace(b'let d=require(`electron`),',b'let d=require(`electron`),htNativeElectron=d,',1)
    assert b'htNativeElectron=d,' in transformed
    testfile = tmp/'main.js'
    testfile.write_bytes(transformed)
    subprocess.run(['node','--check',str(testfile)],check=True)
    subprocess.run(['node',str(ROOT/'scripts/core836/check-link-history.cjs'),str(testfile)],check=True)
    bridge = tmp/'bridge.cjs'
    bridge.write_bytes(formatter+b'module.exports=(u,process)=>({'+api+b'});')
    subprocess.run(['node',str(ROOT/'scripts/core836/check-bridge.cjs'),str(bridge)],check=True)
    testfile.replace(out)
print('8.36 candidate native SignalContext port validated; native host and UI not certified.')
