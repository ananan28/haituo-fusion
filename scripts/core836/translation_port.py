"""Link 1.6.9 translation routes and their original dependency closure into the 8.36 host.

Spans are UTF-8 byte offsets into Git's immutable main bundle, not offsets into the
8.36 build. Native UI/child controller bindings differ between the two Signal cores.
"""
import json
import subprocess
from pathlib import Path
from port_shell import BASE, ROOT, HERE

def coverage():
    policy=(ROOT/'src/app/js/haituo-literal.js').read_bytes().split(b'\nmodule.exports=',1)[0]
    return policy+b'\nconst htPolicy=htLiteralPolicy();\n'+(HERE/'chat-coverage.cjs').read_bytes()

def replace_one(text, old, new):
    if text.count(old)!=1: raise ValueError('Changed translation coverage boundary: '+repr(old))
    return text.replace(old,new)

def module():
    src = subprocess.check_output(['git','show',BASE+':src/app/bundles/main.js'],cwd=ROOT)
    pieces, routes = [], []
    for name,start,end,kind in json.loads((HERE/'translation-spans.json').read_bytes()):
        bit=src[start:end]
        if name=='haituoRecoverDeferredProtectedReads':
            # A denied Windows decrypt is not proof that the original key is gone.
            # Keep the ciphertext at its original path for the next correct-profile launch.
            start=b'                if (file === Qp && $u === `signal-main` && process.platform === `win32`) try {'
            stop=b'                if (file === HaituoTranslationCachePath) try {'
            if bit.count(start)!=1 or bit.count(stop)!=1:raise ValueError('Changed protected recovery path')
            a=bit.index(start);b=bit.index(stop,a)
            bit=bit[:a]+"""                if(file===Qp && ['win32','darwin'].includes(process.platform)){
                    HaituoProtectedReadOk.delete(file);HaituoProtectedBlockedFiles.add(file);
                    p.dialog.showMessageBox({type:'warning',buttons:['知道了'],title:'旧翻译设置尚未解锁',message:'海拓没有重置旧设置。请退出并确认使用原系统用户和原海拓数据目录，并在 Mac 上解锁原钥匙串，不必重新填写 API。'}).catch(()=>{});
                }
""".encode()+bit[b:]
            # Keep the bytes we validated. Re-reading an unreadable primary from the
            # generic save routine used to re-lock it before the backup could be installed.
            bit=replace_one(bit,b'let payload = null;',b"""const snapshot=()=>{try{return m.readFileSync(file,'utf8')}catch(e){if(e.code==='ENOENT')return null;throw e}};
            const before=snapshot(); let payload = null;""")
            bit=replace_one(bit,b'let backupValue = null;',b'let backupBytes,backupValue = null;')
            bit=replace_one(bit,b'JSON.parse((0, m.readFileSync)(backup, `utf8`))',b"JSON.parse(backupBytes=m.readFileSync(backup))")
            bit=replace_one(bit,b'await haituoRecoverProtectedFile(file, backupValue);',b"""if(file===Qp){
                    if(snapshot()!==before)break;
                    const id=require('node:crypto').randomUUID(),tmp=file+'.restore-'+id;
                    if(before!==null)m.copyFileSync(file,file+'.before-recovery-'+id,m.constants.COPYFILE_EXCL);
                    try{m.writeFileSync(tmp,backupBytes,{flag:'wx',mode:0o600});m.renameSync(tmp,file)}
                    finally{try{m.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e}}
                }
                if((await haituoRecoverProtectedFile(file, backupValue))?.ok===false)break;""")
            # Decryption yields: a newer foreground save must beat an older async recovery.
            bit=replace_one(bit,b'if (value) {',b'if(file===Qp && HaituoProtectedReadOk.has(file)&&!HaituoProtectedDeferred.has(file)&&!HaituoProtectedBlockedFiles.has(file))continue; if (value) {')
            bit=replace_one(bit,b'if (!backupValue) continue;',b'if (!backupValue) continue; if(file===Qp && HaituoProtectedReadOk.has(file)&&!HaituoProtectedDeferred.has(file)&&!HaituoProtectedBlockedFiles.has(file))break;')
        if name=='haituoProtectedRead':
            bit=replace_one(bit,b'if (value && typeof value === `object`) {', b'if (value && typeof value === `object` && !Array.isArray(value)) { HaituoProtectedDeferred.delete(file);')
            bit=replace_one(bit,b'return parsed;',b'HaituoProtectedDeferred.delete(file);return parsed;')
            bit=replace_one(bit,b'X.warn(`haituoProtectedRead: cannot read',b'HaituoProtectedReadOk.delete(file);HaituoProtectedBlockedFiles.add(file);X.warn(`haituoProtectedRead: cannot read')
            anchor=b'if (error && error.code === `ENOENT`) {'
            bit=replace_one(bit,anchor,anchor+b"""
                if(file===Qp && ['win32','darwin'].includes(process.platform) && haituoListProtectedBackups(file).length){
                    HaituoProtectedReadOk.delete(file);HaituoProtectedBlockedFiles.add(file);
                    HaituoProtectedDeferred.set(file,{fallback});return fallback;
                }
""")
            anchor=b'if (parsed && typeof parsed === `object`) {'
            bit=replace_one(bit,anchor,b"""if(file===Qp && (Array.isArray(parsed)||parsed && 'object'===typeof parsed && 'haituoEncrypted' in parsed)){
        HaituoProtectedReadOk.delete(file);HaituoProtectedBlockedFiles.add(file);return fallback;
    }
    """+anchor)
        if name=='haituoProtectedWrite':
            anchor=b'function haituoProtectedWrite(file, value) {'
            bit=replace_one(bit,anchor,anchor+b"""
    if(file===Qp && ['win32','darwin'].includes(process.platform) && (HaituoProtectedBlockedFiles.has(file)||HaituoProtectedDeferred.has(file)))return false;
""")
            anchor=b'payload || (payload = JSON.stringify(value));'
            bit=replace_one(bit,anchor,b"""if(!payload && file===Qp && ['win32','darwin'].includes(process.platform)){
        // Preserve an encrypted original when the OS credential store is locked.
        try{if(JSON.parse(m.readFileSync(file,'utf8')).haituoEncrypted===1)return false}
        catch(e){if(e.code!=='ENOENT')return false}
    }
    """+anchor)
        if name=='cachedHaituoTranslate':
            bit=replace_one(bit,b'if (!t && r[n]',b'if (!t && !htBadChat(e,r[n]) && r[n]')
            bit=replace_one(bit,b'() => r[n] && typeof',b'() => !htBadChat(e,r[n]) && r[n] && typeof')
            bit=replace_one(bit,b'r[n] = {',"if(htBadChat(e,a))throw Error('译文中仍有整句未翻译，请重试或切换翻译服务'); r[n] = {".encode())
        if name=='haituoMyMemoryText':
            bit=replace_one(bit,b'haituoMyMemoryText(payload)',b'haituoMyMemoryText(payload,source)')
            bit=replace_one(bit,b'return text;',r"""const norm=v=>String(v||'').normalize('NFKC').trim().replace(/\s+/gu,' ');
    const score=payload?.responseData?.match;
    if(score!=null && Number.isFinite(Number(score)) && Number(score)<1)throw Error('翻译记忆仅近似匹配，已拒绝');
    const matches=Array.isArray(payload.matches)?payload.matches.filter(x=>x?.segment&&norm(x.translation)===norm(text)):[];
    if(matches.length&&!matches.some(x=>norm(x.segment)===norm(source)))throw Error('翻译记忆不是当前原文，已拒绝');
    return text;""".encode())
        if name=='haituoMyMemoryText':
            a=bit.index(b'    if (status === 429 ||')
            b=bit.index(b'    if (status && status !== 200)',a)
            bit=bit[:a]+'''    const details=String(payload?.responseDetails || "")+" "+text;
    if(/PLEASE SELECT TWO DISTINCT LANGUAGES/i.test(details))throw Error("源语言和目标语言相同");
    if(/INVALID LANGUAGE PAIR/i.test(details))throw Error("语言对不支持");
    if(/QUOTA EXCEEDED|DAILY LIMIT EXCEEDED|USED ALL AVAILABLE/i.test(details))throw Error("MyMemory 额度已用完");
    if(status===429)throw Error("MyMemory 限流");
    if(/MYMEMORY WARNING|IS NOT AVAILABLE/iu.test(text))throw Error("MyMemory 服务不可用");
'''.encode()+bit[b:]
        if name=='Xp':
            bit=replace_one(bit,b'haituoMyMemoryText(await Yp(r.href, {}, a))',b'haituoMyMemoryText(await Yp(r.href, {}, a),t)')
            key=b'new URL(`https://api.mymemory.translated.net/get`);'
            bit=replace_one(bit,key,key+'''
        if(e.split('-')[0].toLowerCase()===n.split('-')[0].toLowerCase())throw Error("源语言和目标语言相同");'''.encode())
            start=bit.index(b'content: `Translate the message directly')
            end=bit.index(b'`',start+len(b'content: `'))
            bit=bit[:start]+b'content: htLiteralPrompt(n)'+bit[end+1:]
            start=bit.index(b'content: `${typeof e.context')
            end=bit.index(b'Message to translate:',start)
            end=bit.index(b'${t}`',end)+len(b'${t}`')
            bit=bit[:start]+b'content: t'+bit[end:]
            bit=replace_one(bit,b'if (!o) throw',b'o=htRestoreAcknowledgement(t,n,htPolicy.repair(t,n,o)); if (!o) throw')
            bit=replace_one(bit,b'if (!o) throw',"if(htInvalidLiteral(t,n,o))throw Error('译文含无关内容或数值不符，请重试或切换翻译服务'); if (!o) throw".encode())
            bit=replace_one(bit,b'if (!o) throw',b'o=await htRepairCopied(e,o,Xp); if (!o) throw')
            bit=replace_one(bit,b'&& existing?.text?.trim()',b'&& !htBadChat(part,existing) && existing?.text?.trim()')
            bit=replace_one(bit,b'cache[key] = {',"if(htBadChat(part,result))throw Error('译文中仍有整句未翻译，请重试或切换翻译服务'); cache[key] = {".encode())
        if name=='haituoPumpRequests':
            bit=replace_one(bit,b'(e.priority ? 3 : 2)',b'(e.priority ? 13 : e.history ? 12 : 2)')
        if name=='haituoScheduleRequest':
            bit=replace_one(bit,b'priority = false)',b'priority = false, history = false)')
            bit=replace_one(bit,b'priority, queuedAt:',b'priority, history, queuedAt:')
        if name=='haituoRunProvider':
            bit=replace_one(bit,b'.includes(e.purpose));',b'.includes(e.purpose),!!e.__haituoHistory);')
        if name=='haituoSharedChatCacheKey':
            bit=replace_one(bit,b'function haituoSharedChatCacheKey(e) {',b'''function haituoSharedChatCacheKey(e) {
    if(e.__haituoWhatsAppSession)return JSON.stringify(['wa-history-v2',e.messageScope,e.messageId||'',e.targetLanguage||'zh-CN',String(e.text||'').trim()]);''')
        if name=='haituoTranslationCacheKey':
            bit=replace_one(bit,b'...(e.messageScope ? [e.messageScope] : [])',b'...(e.messageScope ? [e.messageScope,e.messageId||""] : [])')
        if name=='haituoExistingChatTranslation':
            bit=replace_one(bit,b'if (shared?.text',b'if (!htBadChat(e,shared) && shared?.text')
            bit=replace_one(bit,b'if (!value?.text',b'if (htBadChat(e,value) || !value?.text')
        if name=='haituoTranslateAttached':
            bit=replace_one(bit,b'return existing ||',b'return (!htBadChat(request,existing) && existing) ||')
            bit=replace_one(bit,b'return HaituoMessageAttachments.translate(',b'const stored=HaituoMessageAttachments.get({platform,account,messageId:request.messageId},request); if(htBadChat(request,stored)){if(request.attachmentOnly)return {text:"",notFound:true};request={...request,forceRefresh:true}} return HaituoMessageAttachments.translate(')
        if name.startswith('route:'):
            ch=name.split(':',1)[1]
            if ch=='translate':
                anchor=b'let n = $p(), r = haituoUnredactConfigPatch(t ?? {}), selectedProvider = r.provider;'
                if bit.count(anchor)!=1:raise ValueError('unexpected native message route')
                bit=bit.replace(anchor,anchor+b"""
        if(e.senderFrame.url.startsWith('file:') && r.purpose==='chat' && r.localMessageRecord===true){
            // The message renderer owns the source, target and retry intent. It
            // does not own API configuration (its localStorage can be stale).
            const msg={};for(const k of ['text','targetLanguage','purpose','messageId','localMessageRecord','context','forceRefresh','attachmentOnly'])msg[k]=r[k];
            selectedProvider=msg.forceRefresh===true?'smart-retranslate':n.chatTranslationProvider;
            r=msg;
        }""")
            # Scope both guest IPC routes, including keyboard translations and previews.
            if ch in ('translate','webview-translate'):
                anchor=b'        let a = {' if ch=='translate' else b'        const startedAt = Date.now();'
                if ch=='translate':
                    i=bit.index(b'        const waSession=')
                    bit=bit[:i]+b'        delete r.__haituoWhatsAppSession;\n'+bit[bit.index(anchor,i):]
                bit=replace_one(bit,anchor,b'''        if(new URL(e.senderFrame.url).protocol==='https:'){
            const id=HaituoWorkspaceBySession.get(e.sender.session);
            r.messageScope='web-session:'+id;
            r.__haituoWhatsAppSession=id;
            if(new URL(e.senderFrame.url).hostname==='web.whatsapp.com'){
                const saved=haituoExistingChatTranslation(r);if(saved)return saved;
            }
        }
'''+anchor)
            routes.append(b'install("caisheng:'+ch.encode()+b'",'+bit+b');')
            continue
        if kind:
            if not bit.startswith(name.encode()):raise ValueError('translation binding changed: '+name)
            bit=kind.encode()+b' '+bit+b';'
        elif not (b'function '+name.encode()+b'(' in bit[:110]):
            raise ValueError('translation declaration changed: '+name)
        if name=='$p':
            # Collapse once on upgrade. A later explicit choice survives restarts.
            bit=replace_one(bit,b'let changed = !1;',b"""let changed = !1;
        if(!e._toolbar195){e.hideTranslationBox=true;e._toolbar195=true;changed=true}
        if(!e._send198){e.blockChineseOutgoing=true;e.spaceTranslationEnabled=true;e._send198=true;changed=true}""")

            # Startup publishes a new revision without rewriting protected storage.
            # Return that same revision on every read, including retry/status reads.
            read=b'const e = haituoProtectedRead(Qp, {});'
            bit=replace_one(bit,read,read+b'\n    if(HaituoConfigVersion>0)e.__v=Math.max(HaituoConfigVersion,Number(e.__v)||0);')
            bit=replace_one(bit,b'e.screenshotEnabled=false;e.screenshotCopyEnabled=false;',b'if(typeof e.screenshotEnabled!=="boolean")e.screenshotEnabled=false;if(typeof e.screenshotCopyEnabled!=="boolean")e.screenshotCopyEnabled=false;')
        bit=bit.replace(b'blockChineseOutgoing: !0, backTranslationEnabled:',b'blockChineseOutgoing: true, spaceTranslationEnabled:true, hideTranslationBox:true, backTranslationEnabled:')
        if name=='haituoApplyTranslationConfig':
            bit=replace_one(bit,b'blockChineseOutgoing: t?.blockChineseOutgoing !== !1,',b'blockChineseOutgoing: t?.blockChineseOutgoing !== !1, spaceTranslationEnabled:t?.spaceTranslationEnabled!==false,_send198:true,_toolbar195:true,')
            bit=replace_one(bit,b'_nativeAppearanceV1111: true,',b'_nativeAppearanceV1111: true,_screenshotDefaultsV144:true,')
            anchor=b'function haituoApplyTranslationConfig(t) {'
            if bit.count(anchor)!=1:raise ValueError('changed settings entry')
            bit=bit.replace(anchor,anchor+b'\n const haituoScreenshotController=deps.screenshotController?.(),caishengSettingsWindow=deps.settingsWindow?.();')
            bit=replace_one(bit,b'if (haituoScreenshotController) {',"""if(!haituoAppReady())return {ok:false,error:'设置尚在加载，请稍后再保存。'};
    let undoShortcut; const priorVersion=HaituoConfigVersion;
    if (haituoScreenshotController) {""".encode())
            bit=replace_one(bit,b'haituoScreenshotController.configure({ ...current, ...t });',b'{haituoScreenshotController.configure({ ...current, ...t });undoShortcut=()=>haituoScreenshotController.configure(current)}')
            start=bit.index(b'    Zp = {');end=bit.index(b'    haituoBroadcastTranslationConfig(Zp);',start)
            draft=bit[start:end].replace(b'    Zp = {',b'    const nextConfig = {').replace(b'Zp.',b'nextConfig.')
            draft=draft.replace(b'const haituoPersisted = em(Zp);',"""try {
        if(em(nextConfig)!==true)throw Object.assign(Error(),{code:HaituoProtectedDeferred.has(Qp)?'LOCKED':HaituoProtectedBlockedFiles.has(Qp)?'UNREADABLE':'PROTECT'});
    }catch(err){
        HaituoConfigVersion=priorVersion;if(undoShortcut)undoShortcut();
        const why=({LOCKED:'旧设置暂未解锁，请使用原系统账户，解锁后可在本窗口重试。',UNREADABLE:'旧设置未能完整读取，原文件已保留。',PROTECT:'系统未能安全加密或读取设置，原文件已保留。',EPERM:'系统拒绝替换设置文件，请检查权限或文件占用。',EBUSY:'设置文件正被占用，请稍后重试。',EACCES:'没有设置目录的写入权限。',ENOSPC:'磁盘空间不足。'})[err?.code]||'系统未完成写入，请检查磁盘和目录权限。';
        return {ok:false,error:'设置未保存。'+why};
    }
    Zp=nextConfig;""".encode())
            bit=bit[:start]+draft+bit[end:]
            start=bit.index(b'    if (haituoPersisted === !1) return');end=bit.index(b'    return { ok: !0 };',start);bit=bit[:start]+bit[end:]
        if name=='haituoPublishGlobalSettings':
            anchor=b'if ($u !== `signal-main`) return;'
            if bit.count(anchor)!=1:raise ValueError('unexpected settings publication')
            bit=bit.replace(anchor,anchor+b' latestSettings=config;')
        if name=='HaituoWhatsAppSessionCache':
            bit=b'''function htGuestCache(){
 const sizes=new Map();let total=0;
 // The host has three write paths (message, shared translation, chunk).
 // Account-local O(1) eviction applies to all three without enumerating history.
 return new Proxy(Object.create(null),{set(target,key,value){
   total-=sizes.get(key)||0;sizes.delete(key);
   const cost=String(key).length+String(value?.text||'').length+64;
   if(cost>1048576){delete target[key];return true}
   sizes.set(key,cost);total+=cost;target[key]=value;
   while(sizes.size>2000||total>1048576){
    const first=sizes.keys().next().value;
    total-=sizes.get(first);sizes.delete(first);delete target[first];
   }
   return true;
 }});
}
class HTAccountCache extends Map {
 get(id){const hit=super.get(id);if(hit){super.delete(id);super.set(id,hit)}return hit}
 set(id,cache){super.set(id,cache);if(this.size>32)super.delete(this.keys().next().value);return this}
}
'''+replace_one(bit,b'new Map',b'new HTAccountCache')
        bit=bit.replace(b'const cache={};HaituoWhatsAppSessionCache.set(',b'const cache=htGuestCache();HaituoWhatsAppSessionCache.set(')
        bit=bit.replace(b'else{const keys=Object.keys(r);for(const key of keys.slice(0,Math.max(0,keys.length-2000)))delete r[key]}',b'')
        pieces.append(bit)
    return b'\n'.join([b"""(function(deps){
'use strict';
const {electron:p, log:X, profile:$u, accounts, workspaceForSession, setTheme:Pm}=deps;
if(typeof workspaceForSession!=='function'||typeof Pm!=='function'||typeof accounts?.forEachChild!=='function'||typeof accounts?.onChildReady!=='function'||typeof accounts?.onChildMessage!=='function')throw Error('Unexpected 8.36 translation host contract');
const s=require('node:path'),m=require('node:fs');
const HaituoWorkspaceBySession={get:workspaceForSession};
let latestSettings=null, appliedVersion=-1;
const childPairs=()=>{const result=[];accounts.forEachChild((id,child)=>result.push([id,child]));return result;};
const Yg={values:()=>childPairs().map(([,child])=>child),[Symbol.iterator]:()=>childPairs()[Symbol.iterator]()};
const $g=(id,child)=>deps.syncPaneAppearance?.(id,child);
const install=(channel,cb)=>p.ipcMain.handle(channel,(event,...args)=>{
 const relayed=accounts.translationOrigin?.(event);
 if(relayed)event={...event,senderFrame:{url:relayed}};
 const url=new URL(event.senderFrame?.url||'about:blank');
 if(url.protocol==='https:'&&(!HaituoWorkspaceBySession.get(event.sender?.session)||!['web.whatsapp.com','web.telegram.org'].includes(url.hostname)||event.senderFrame!==event.sender.mainFrame))throw Error('Unregistered translation guest');
 if(url.protocol!=='file:'&&url.protocol!=='https:')throw Error('Invalid translation sender');
 return cb(event,...args);
});""",coverage(),*pieces,*routes,"""
const seed=(id,child)=>{
 if(!latestSettings){if(!haituoAppReady())return;const cfg=$p();if(HaituoProtectedBlockedFiles.has(Qp)||HaituoProtectedDeferred.has(Qp))return;latestSettings={...cfg,__v:Math.max(HaituoConfigVersion,Number(cfg.__v)||0)}}
 caishengSendChild(child,{type:'haituo-global-settings-update',config:latestSettings});
};
if($u==='signal-main'){
 accounts.setTranslationSync?.({current:()=>latestSettings});
 accounts.onChildReady(seed);
 accounts.onChildMessage((id,child,msg)=>{
  if(msg?.type!=='haituo-global-settings-request')return;
  try{
   if(typeof msg.config?.__v==='number'&&msg.config.__v<HaituoConfigVersion)throw Error('设置已被其他窗口更新，请重试');
   const result=haituoApplyTranslationConfig({...$p(),...msg.config});
   if(result?.ok===false)throw Error(result.error||'设置保存失败');
   caishengSendChild(child,{type:'haituo-global-settings-ack',requestId:msg.requestId,ok:true});
  }catch(err){caishengSendChild(child,{type:'haituo-global-settings-ack',requestId:msg.requestId,ok:false,error:String(err.message||err)});}
 });
}else{
 const apply=cfg=>{
  if(!cfg||!Number.isSafeInteger(cfg.__v)||cfg.__v<=appliedVersion)return;
  Zp={...cfg};appliedVersion=HaituoConfigVersion=cfg.__v;
  if(process.connected)process.send({type:'ht836:config-applied',version:cfg.__v},()=>{});
  p.nativeTheme.themeSource=Zp.nativeTheme==='light'?'light':'dark';
  Pm('theme-setting',p.nativeTheme.themeSource);
  haituoBroadcastTranslationConfig(Zp);
 };
 accounts.setTranslationSync?.({apply,version:()=>appliedVersion});
 process.on('message',msg=>{
  if(msg?.type==='haituo-global-settings-ack'){
   const item=haituoPendingGlobalSettings.get(msg.requestId);if(!item)return;
   clearTimeout(item.timer);haituoPendingGlobalSettings.delete(msg.requestId);
   msg.ok?item.resolve({ok:true}):item.reject(Error(msg.error||'设置同步失败'));return;
  }
  if(msg?.type!=='haituo-global-settings-update'||!msg.config||typeof msg.config!=='object')return;
  apply(msg.config);
 });
}
p.app.whenReady().then(async()=>{
 Zp={...Zp,...$p()};
 await haituoRecoverDeferredProtectedReads();
 if($u==='signal-main' && !HaituoProtectedBlockedFiles.has(Qp) && !HaituoProtectedDeferred.has(Qp)){
   const cfg=$p();
   if(!HaituoProtectedBlockedFiles.has(Qp)&&!HaituoProtectedDeferred.has(Qp)){
     HaituoConfigVersion=Math.max(HaituoConfigVersion,Number(cfg.__v)||0);
     Zp={...cfg,__v:haituoNextConfigVersion()};haituoBroadcastTranslationConfig(Zp);haituoPublishGlobalSettings(Zp);
   }
 }

}).catch(error=>X.warn('Translation settings startup: '+haituoProtectedDescribeError(error)));
return {readPublic:()=>haituoRedactTranslationConfig({...$p(),...HaituoLastTranslationStatus})};
})""".encode()])

if __name__=='__main__':
    import sys
    Path(sys.argv[1]).write_bytes(b'module.exports='+module()+b';\n')

def render(linked):
    """Mount the unchanged 1.6.9 translation component inside the actual Signal message body.
    Use the shell's original configuration store/listener instead of two competing copies.
    """
    src=subprocess.check_output(['git','show',BASE+':src/app/bundles/preload/main.js'],cwd=ROOT)
    shared={row['key'] for row in json.loads((HERE/'shell-spans.json').read_bytes())}
    pieces=[coverage(),(HERE/'visible-history.cjs').read_bytes()]
    for rec in [*json.loads((HERE/'translation-message-spans.json').read_bytes()),*json.loads((HERE/'translation-composer-spans.json').read_bytes())]:
        name=rec['key']
        if name in shared:continue
        shared.add(name)
        part=src[rec['start']:rec['end']]
        if name=='HaituoIncomingTarget':
            # Keep the 1.6.8 outgoing bubble rule; inbound text always targets Chinese.
            before=b'function HaituoIncomingTarget(e) {'
            assert part.count(before)==1
            part=part.replace(before,b'function HaituoIncomingTarget(e,outgoing=false) {if(!outgoing)return "zh-CN";')
        if name=='Ive':
            part=replace_one(part,b"const outgoing=model?.get('type')==='outgoing'",b"const outgoing=direction==='outgoing'||model?.get('type')==='outgoing'")
            part=replace_one(part,b"if (!quote && enabled && e.trim()) run();",b"const cancel=!quote && enabled && !saved && e.trim()?htScheduleHistory(reference.current,()=>current.current===identity&&allowed(),()=>run()):null;")
            part=replace_one(part,b"return ()=>{generation.current++;};",b"return ()=>{cancel?.();generation.current++;};")
            part=replace_one(part,b"            changed();",b"            if(enabled!==allowed())changed();")
            part=replace_one(part,b'const saved = quote',b'const stored = quote')
            part=replace_one(part,b'const identity =',b'const partial=!!stored && (htInvalidLiteral(e,targetLanguage,stored.text)||htCopiedSentence(e,targetLanguage,stored.text)), saved=partial?null:stored; const identity =')
            part=replace_one(part,b'e,target,force,()=>',b'e,target,force||partial,()=>')
            assert part.count(b'function Ive({text: e, messageId,')==1
            part=part.replace(b'function Ive({text: e, messageId,',b'function Ive({text: e, messageId, direction,')
            part=part.replace(b'targetLanguage = HaituoIncomingTarget(e)',b'targetLanguage = HaituoIncomingTarget(e,(direction || window.MessageCache?.getById(messageId)?.get("type")) === "outgoing")')
            assert part.count(b'target=HaituoIncomingTarget(e)')==1
            part=part.replace(b'target=HaituoIncomingTarget(e)',b'target=targetLanguage')
        if name=='aor':
            part=part.replace(b'targetLanguage: `zh-CN`',b'targetLanguage: HaituoIncomingTarget()').replace(b'targetLanguage:`zh-CN`',b'targetLanguage:HaituoIncomingTarget()')
            # The toolbar replace action also honors the outgoing switch. The
            # quick-input path already has this gate in the 1.6.9 source.
            old=b'n(o), m(!0), window.__haituoSignalExpectedText = o.trim(),'
            if part.count(old)!=1:raise ValueError('Unexpected toolbar back translation path')
            part=part.replace(old,b'n(o), m(!0); if(x_().backTranslationEnabled===false){window.__haituoHideSignalTranslation?.();return} const policyEpoch=window.__haituoBackPolicyEpoch||0; window.__haituoSignalExpectedText = o.trim(),')
            old=b'window.__haituoSignalExpectedText === o.trim() ?'
            if part.count(old)!=2:raise ValueError('Unexpected toolbar result path')
            part=part.replace(old,b'x_().backTranslationEnabled!==false && policyEpoch===(window.__haituoBackPolicyEpoch||0) && window.__haituoSignalExpectedText === o.trim() ?')
        pieces.append(part if not rec['kind'] else rec['kind'].encode()+b' '+part+b';')
    def one(a,b):
        nonlocal linked
        if linked.count(a)!=1:raise ValueError('Expected a unique Signal 8.36 translation mount: '+repr(a[:100]))
        linked=linked.replace(a,b)
    # Restore the 1.6.9 shortcut using the actual 8.36 navigation actions.
    one(b'aq(document,{Escape:iGr})',b'aq(document,{Escape:iGr},{ignore:e=>e.repeat||e.isComposing||e.defaultPrevented||(zzn(e)&&!e.target.closest?.(".ql-editor,.CaishengComposerTranslator"))})')
    one(b'let t=document.activeElement;if(!(t&&t.attributes&&t.attributes.class',b"""if(document.querySelector('[role="dialog"],[role="menu"],.CaishengPlatformShell__settings'))return;let t=document.activeElement;if(!(t&&t.attributes&&t.attributes.class""")
    one(b'&&R9()){window.reduxActions.nav.popPanelForConversation(),e.preventDefault(),e.stopPropagation();return}}function aGr',b'&&R9()){const panels=Mb(window.reduxStore.getState());if(!panels?.stack?.[panels.watermark]){uGr(e);return}window.reduxActions.nav.popPanelForConversation(),e.preventDefault(),e.stopPropagation();return}}function aGr')
    one(b'const key=JSON.stringify([config.autoTranslateIncoming!==false,config.backTranslationEnabled!==false,config.groupBackTranslationEnabled!==false]);',b'const key=JSON.stringify([config.autoTranslateIncoming!==false,config.backTranslationEnabled!==false,config.groupBackTranslationEnabled!==false,config.myLanguage||"zh",config.__v||0]);')
    # On a concurrent appearance edit, re-read the pool and apply just this
    # operation. Preserve both edits even if another slider write arrives.
    begin=linked.index(b'        return apply().catch(async error => {',linked.index(b'async function haituoSavePoolChange('))
    end=linked.index(b'function haituoCheckedConfigSet(',begin)
    assert "已被其他窗口更新".encode() in linked[begin:end]
    linked=linked[:begin]+"""        for(let attempt=0;;attempt++){
            try{return await apply()}catch(error){
                if(attempt>=4||!/已被其他窗口更新/u.test(String(error?.message||error)))throw error;
                await new Promise(done=>setTimeout(done,25*(attempt+1)));
            }
        }
    }
""".encode()+linked[end:]
    # Serialize inline checkbox writes. An ACK must never restore the full stale
    # form snapshot: it can arrive after the authoritative config broadcast.
    one(b'window.SignalContext.caishengIsChildProfile && window.SignalContext.caishengGetTranslationConfig().then(e => {',b'window.SignalContext.caishengGetTranslationConfig().then(e => {if(Number.isSafeInteger(e?.__v)&&e.__v<Pve.__v)return;')
    one(b'const next=haituoRedactConfigSecrets({ ...cur, ...cfg });',b'if(Number.isSafeInteger(cfg?.__v)&&cfg.__v<cur.__v)return;const next=haituoRedactConfigSecrets({ ...cur, ...cfg });')
    one(b'let t = { ...e, openAIModel: e.model ?? Pve.openAIModel,',b'if(Number.isSafeInteger(e.__v)&&e.__v<Pve.__v)return;let t = { ...e, openAIModel: e.model ?? Pve.openAIModel,')
    one(b'h(next), kve(next).then(',b'h(next), haituoCheckedConfigSet({translationMode:next.translationMode,efficiencyMode:next.efficiencyMode}).then(')
    one(b'h(t), kve(t, e).then(', b'h(t);const write=()=>haituoCheckedConfigSet(e);const op=(window.__htSwitchWrites||Promise.resolve()).then(write);window.__htSwitchWrites=op.catch(()=>{});op.then(')
    # Q receives only independently editable fields. Never replay a full form
    # (including model lists and secrets) on each slider or color input.
    one(b'h(t), kve(t).then(', b"""h(t);
            // Dragging can generate hundreds of changes while the protected
            // settings file is being written. Merge pending edits, last value wins.
            const pending=window.__htPendingFields||={};
            Object.assign(pending,e);
            if(pending.__scheduled)return;
            Object.defineProperty(pending,"__scheduled",{value:true});
            const write=()=>{window.__htPendingFields=null;return haituoCheckedConfigSet({...pending})};
            const op=(window.__htSwitchWrites||Promise.resolve()).then(write);
            window.__htSwitchWrites=op.catch(()=>{});op.then(""")
    one(b'if (!stopped) h(current => ({ ...current, ...cfg,',b'if (!stopped) h(current => cfg.__v<current.__v ? current : ({ ...current, ...cfg,')
    one(b'h(current => ({ ...current, ...next }));',b'h(current => next.__v<current.__v ? current : ({ ...current, ...next }));')
    inputjs=(HERE/'translation-input.cjs').read_bytes()
    if inputjs.count(b'module.exports=function bindTranslationInput')!=1:raise ValueError('changed input adapter')
    inputjs=inputjs[inputjs.index(b'function bindTranslationInput'):].rstrip(b';\n')
    preview=src[src.index(b'    function HaituoShowSignalTranslation(text, isError = !1) {'):src.index(b'    function HaituoInstallSignalVoiceTranscription() {')]
    pieces.append(preview)
    one(b'DCr();return function(signal)', b'DCr();const w_=e.o(upstream.A()),T_=upstream.k(),haituoSignalReactDOM=e.o(upstream.i()),l6=w_,u6=T_;\n'+b'\n'.join(pieces)+b'\nhtRenderMessage169=Ive;htComposer169=aor;htSettings169=x_;htTranslate169=S_;htBindInput169='+inputjs+b';return function(signal)')
    one(b'function LT({author:e,bodyRanges:t,',b'let htRenderMessage169,htComposer169,htSettings169,htTranslate169,htBindInput169;function LT({haituoMessageId,author:e,bodyRanges:t,')
    one(b'renderLocation:p,textLength:h.length}),x]})}var RT,',b'renderLocation:p,textLength:h.length}),x,(p===NT.Timeline||p===NT.Quote)&&h.trim()?(0,RT.jsx)(htRenderMessage169,{text:_||h,messageId:haituoMessageId,direction:n,quoted:p===NT.Quote}):null]})}var RT,')
    one(b'(0,wqe.jsx)(LT,{bodyRanges:e,direction:t,',b'(0,wqe.jsx)(LT,{haituoMessageId:o,bodyRanges:e,direction:t,')
    one(b'getById(e){let t=this.#e.messages.get(e);', b'async haituoGetOrLoadById(id){const model=this.getById(id);if(model)return model;const record=await H.getMessageById(id);return record?this.register(new a_(record)):undefined}getById(e){let t=this.#e.messages.get(e);')
    one(b'let ke=()=>(De(),!1),Ae=uP(m,m)', b'''(0,GQ.useEffect)(()=>{const quill=pe.current,element=quill?.root;if(!o||s||!element)return;
      return htBindInput169({element,active:()=>!!element.isConnected&&pe.current===quill&&me.current.conversationId===o&&!me.current.disabled,
        settings:htSettings169,read:()=>Se().text,replace:value=>{Ee(value,[],true);me.current.onEditorStateChange?.({bodyRanges:[],conversationId:o,messageText:value,sendCounter:me.current.sendCounter})},
        translate:htTranslate169,preview:(...args)=>window.__haituoShowSignalTranslation?.(...args),hide:()=>window.__haituoHideSignalTranslation?.()})},[o,s,Ee]);
      let ke=()=>(De(),!1),Ae=uP(m,m)''')
    # Preserve the native Signal submit handler, including IME, attachments and edits.
    def remove_span(start,end):
        nonlocal linked
        if linked.count(start)!=1:raise ValueError('Unexpected composer: '+repr(start))
        i=linked.index(start)
        linked=linked[:i]+linked[linked.index(end,i+len(start)):]
    remove_span(b'        (0, l6.useEffect)(() => {\n            const onEnter = event => {',b'        (0, l6.useEffect)(() => {\n            const esc = e => {')
    # Reuse the original label styles in both the toolbar and settings panel.
    for name,react,label in [('blockChineseOutgoing','u6','禁止直接发送中文'),('backTranslationEnabled','O9','发送回译')]:
        pos=linked.index(b'checked: !!a.blockChineseOutgoing' if react=='u6' else b'checked: m.backTranslationEnabled')
        start=linked.rindex(('(0, '+react+'.jsxs)(`label`, {').encode(),0,pos)
        end=linked.index(b'}), (0, ',linked.index(b']',pos))+4
        original=linked[start:end]
        assert label.encode() in original
        extra=b''
        for key,title in [('spaceTranslationEnabled','空格翻译'),('backTranslationEnabled','发送回译') if react=='u6' else ('blockChineseOutgoing','禁止直接发送中文')]:
            extra+=original.replace(name.encode(),key.encode()).replace(label.encode(),title.encode())
        linked=linked[:end]+extra+linked[end:]
    one(b'blockChineseOutgoing: e.blockChineseOutgoing,',b'blockChineseOutgoing: e.blockChineseOutgoing,spaceTranslationEnabled:e.spaceTranslationEnabled,')
    remove_span(b'                    placeholder: a.translateShortcut ===',b'\n')
    one(b'const nativeEvent = e.nativeEvent ?? e, shortcut',b'const isSpace=e.key===` `||e.code===`Space`;if(isSpace?x_().spaceTranslationEnabled===false:x_().backTranslationEnabled===false){haituoQuickSpaceRef.current.count=0;return} const nativeEvent = e.nativeEvent ?? e, shortcut')
    one(b'async (forceAi = !1, sendAfter = !1) => {',b'async (forceAi = !1, sendAfter = !1, shortcut = false) => {const startEpoch=window.__haituoBackPolicyEpoch||0;')
    one(b'const keepQuickFocus = document.activeElement',b'if(shortcut&&((shortcut==="space"?x_().spaceTranslationEnabled:x_().backTranslationEnabled)===false||startEpoch!==(window.__haituoBackPolicyEpoch||0))){y("");return} const keepQuickFocus = document.activeElement')
    linked=linked.replace(b'void haituoQuickTranslate(!1);',b'void haituoQuickTranslate(false,false,true);').replace(b'void haituoQuickTranslate(!1, !1);',b'void haituoQuickTranslate(false,false,true);')
    pos=linked.index(b'if (shortcut === `triple-space` && (e.key')
    linked=linked[:pos]+linked[pos:].replace(b'haituoQuickTranslate(false,false,true)',b'haituoQuickTranslate(false,false,"space")',1)
    one(b'checked: !!a.spaceTranslationEnabled',b'checked:a.spaceTranslationEnabled!==false')
    one(b'checked: !!a.backTranslationEnabled',b'checked:a.backTranslationEnabled!==false')
    one(b'checked: !!a.blockChineseOutgoing',b'checked:a.blockChineseOutgoing!==false')
    one(b'blockChineseOutgoing: !0,',b'blockChineseOutgoing:true,spaceTranslationEnabled:true,')
    one(b'hideTranslationBox: !1,',b'hideTranslationBox: true,')
    one(b'e.hideTranslationBox=false',b'e.hideTranslationBox=true')
    one(b'o(t), kve(t).catch(',b'o(t), (Object.keys(e).every(k=>["hideTranslationBox","blockChineseOutgoing","spaceTranslationEnabled","backTranslationEnabled"].includes(k)) ? haituoCheckedConfigSet(e) : kve(t)).catch(')
    one(b'right: `24px`, bottom: `76px`, width: `38px`, height: `34px`, borderRadius: `17px`',b'right: `64px`, bottom: `0px`, width: `36px`, height: `17px`, lineHeight: `17px`, borderRadius: `7px 7px 0 0`')
    # Retain Signal's current edit/attachment/quote routing. A translated draft
    # belongs to the conversation where its request started, even if its promise
    # finishes after switching conversations.
    one(b'let Et=(0,q6.useCallback)((e,t,r)=>Tt?','''const htCurrent=q6.useRef(null);(0,q6.useLayoutEffect)(()=>{htCurrent.current=n;return()=>{htCurrent.current=null}},[n]);
    const htCanApply=()=>{if(!yt.current||htCurrent.current!==n||d)throw Error("This conversation is no longer active")};
    const htApply=value=>{htCanApply();yt.current.setContents(value,[],true);_e({bodyRanges:[],conversationId:n,messageText:value,sendCounter:be});ut(!!value)};
    const htSend=value=>{htCanApply();if(!value.trim()||M.some(item=>item.pending))throw Error("Message or attachment is not ready");
      if(htSettings169().blockChineseOutgoing!==false&&/[㐀-鿿豈-﫿]/u.test(value))throw Error("已禁止直接发送中文");
      if(wt){if(!Et(value,[],Date.now()))throw Error("Unable to submit edited message")}else w(n,{draftAttachments:M,bodyRanges:[],message:value,timestamp:Date.now(),isViewOnce:ce});
      htApply("");ft(false)};
    let Et=(0,q6.useCallback)((e,t,r)=>htSettings169().blockChineseOutgoing!==false&&/[㐀-鿿豈-﫿]/u.test(e)?(window.__haituoShowSignalTranslation?.("已禁止直接发送中文",true),false):Tt?'''.encode())
    one(b'!Gt&&dt?(0,Y6.jsxs)(`div`,{className:(0,J6.default)(`CompositionArea__row`,',b'Gt?null:(0,Y6.jsx)(htComposer169,{disabled:d||!(me??"").trim(),text:me??"",onApplyTranslation:htApply,onSendTranslation:htSend},n),!Gt&&dt?(0,Y6.jsxs)(`div`,{className:(0,J6.default)(`CompositionArea__row`,')
    # The settings panel reflects the same ordering as historyEntries.
    one(b'const drawer=name=>{const rows=pools[name]', '''const htUsable=p=>p&&p.enabled!==false&&(p.apiKey?.trim()||['google-free','mymemory','libre'].includes(p.provider));
        const htModel=p=>String(p.model||p.provider).trim().toLowerCase();
        const htFirst=[...(pools.primary||[]),...(pools.backup||[])].find(htUsable);
        const htRole=p=>!htUsable(p)?'待配置':p===htFirst?'主模型':htModel(p)===htModel(htFirst)?'同型号优先':'并行分流';
        const drawer=name=>{const rows=pools[name]'''.encode())
    start=linked.index("F.jsx('small',{children:name==='backup'?'只在主池".encode())
    end=linked.index("'可选择 Google 本地识字".encode(),start)
    linked=linked[:start]+'''F.jsx('small',{style:{display:'block',lineHeight:1.6,margin:'6px 0 10px',opacity:.85},children:name==='backup'?'复盘时，已启用的备用接口也会接收历史消息。手动翻译仍在主接口失败后使用备用接口。':name==='primary'?'首个启用且已配置的接口为主模型。复盘时优先使用同型号接口，其余接口并行分担。全部暂停时沿用免费翻译。':''' .encode()+linked[end:]
    one("F.jsx('legend',{children:title+' '+(index+1)+(entry.enabled===false?'（已暂停）':'')})".encode(),'''F.jsxs('legend',{children:[title+' '+(index+1),entry.enabled===false?'（已暂停）':kind==='image'?null:F.jsx('span',{'data-ht-history-role':htRole(entry),style:{display:'inline-block',fontSize:'12px',lineHeight:'19px',padding:'0 7px',borderRadius:'6px',marginLeft:'8px',fontWeight:500,background:htUsable(entry)&&htModel(entry)===htModel(htFirst)?'rgba(55,139,245,.23)':'rgba(128,128,128,.15)'},children:htRole(entry)})]})'''.encode())
    return linked
