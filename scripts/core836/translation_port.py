"""Link 1.6.9 translation routes and their original dependency closure into the 8.36 host.

Spans are UTF-8 byte offsets into Git's immutable main bundle, not offsets into the
8.36 build. Native UI/child controller bindings differ between the two Signal cores.
"""
import json
import subprocess
from pathlib import Path
from port_shell import BASE, ROOT, HERE

def module():
    src = subprocess.check_output(['git','show',BASE+':src/app/bundles/main.js'],cwd=ROOT)
    pieces, routes = [], []
    for name,start,end,kind in json.loads((HERE/'translation-spans.json').read_bytes()):
        bit=src[start:end]
        if name.startswith('route:'):
            ch=name.split(':',1)[1]
            routes.append(b'install("caisheng:'+ch.encode()+b'",'+bit+b');')
            continue
        if kind:
            if not bit.startswith(name.encode()):raise ValueError('translation binding changed: '+name)
            bit=kind.encode()+b' '+bit+b';'
        elif not (b'function '+name.encode()+b'(' in bit[:110]):
            raise ValueError('translation declaration changed: '+name)
        if name=='haituoApplyTranslationConfig':
            anchor=b'function haituoApplyTranslationConfig(t) {'
            if bit.count(anchor)!=1:raise ValueError('changed settings entry')
            bit=bit.replace(anchor,anchor+b'\n const haituoScreenshotController=deps.screenshotController?.(),caishengSettingsWindow=deps.settingsWindow?.();')
        pieces.append(bit)
    return b'\n'.join([b"""(function(deps){
'use strict';
const {electron:p, log:X, profile:$u, accounts, workspaceForSession, setTheme:Pm}=deps;
if(typeof workspaceForSession!=='function'||typeof Pm!=='function'||typeof accounts?.forEachChild!=='function'||typeof accounts?.onChildReady!=='function'||typeof accounts?.onChildMessage!=='function')throw Error('Unexpected 8.36 translation host contract');
const s=require('node:path'),m=require('node:fs');
const HaituoWorkspaceBySession={get:workspaceForSession};
const childPairs=()=>{const result=[];accounts.forEachChild((id,child)=>result.push([id,child]));return result;};
const Yg={values:()=>childPairs().map(([,child])=>child),[Symbol.iterator]:()=>childPairs()[Symbol.iterator]()};
const $g=(id,child)=>deps.syncPaneAppearance?.(id,child);
const install=(channel,cb)=>p.ipcMain.handle(channel,(event,...args)=>{
 const url=new URL(event.senderFrame?.url||'about:blank');
 if(url.protocol==='https:'&&(!HaituoWorkspaceBySession.get(event.sender?.session)||!['web.whatsapp.com','web.telegram.org'].includes(url.hostname)||event.senderFrame!==event.sender.mainFrame))throw Error('Unregistered translation guest');
 if(url.protocol!=='file:'&&url.protocol!=='https:')throw Error('Invalid translation sender');
 return cb(event,...args);
});""",*pieces,*routes,"""
const seed=(id,child)=>{
 const cfg=$p();
 caishengSendChild(child,{type:'haituo-global-settings-update',config:{...cfg,__v:Math.max(HaituoConfigVersion,Number(cfg.__v)||0)}});
};
if($u==='signal-main'){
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
 process.on('message',msg=>{
  if(msg?.type==='haituo-global-settings-ack'){
   const item=haituoPendingGlobalSettings.get(msg.requestId);if(!item)return;
   clearTimeout(item.timer);haituoPendingGlobalSettings.delete(msg.requestId);
   msg.ok?item.resolve({ok:true}):item.reject(Error(msg.error||'设置同步失败'));return;
  }
  if(msg?.type!=='haituo-global-settings-update'||!msg.config||typeof msg.config!=='object')return;
  if(typeof msg.config.__v==='number'&&msg.config.__v<HaituoConfigVersion)return;
  if(typeof msg.config.__v==='number')HaituoConfigVersion=Math.max(HaituoConfigVersion,msg.config.__v);
  Zp={...msg.config};
  p.nativeTheme.themeSource=Zp.nativeTheme==='light'?'light':'dark';
  Pm('theme-setting',p.nativeTheme.themeSource);
  haituoBroadcastTranslationConfig(Zp);
 });
}
p.app.whenReady().then(async()=>{
 Zp={...Zp,...$p()};
 await haituoRecoverDeferredProtectedReads();
}).catch(error=>X.warn('Translation settings startup: '+haituoProtectedDescribeError(error)));
return {readPublic:()=>haituoRedactTranslationConfig({...$p(),...HaituoLastTranslationStatus})};
})""".encode()])

if __name__=='__main__':
    import sys
    Path(sys.argv[1]).write_bytes(b'module.exports='+module()+b';\n')
