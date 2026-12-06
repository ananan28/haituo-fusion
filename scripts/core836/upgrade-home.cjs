'use strict';
// Read only the directory entries, never DB contents, keys, or cookies. Never move/merge profiles.
module.exports=function upgradeHome(app,fs,path,platform){
 if(!['win32','darwin'].includes(platform)||app.commandLine.hasSwitch('user-data-dir'))return;
 const base=app.getPath('appData'),legacy=path.join(base,'海拓'),ascii=path.join(base,'Haituo'),current=app.getPath('userData');
 function stat(p){try{const s=fs.lstatSync(p);if(s.isSymbolicLink())throw Error('海拓用户目录包含链接。请确认原数据目录后再启动，未迁移数据。');return s}catch(e){if(e.code==='ENOENT')return null;throw e}}
 function owned(p){if(!stat(p))return false;const dir=path.join(p,'Partitions');return stat(dir)?.isDirectory()&&fs.readdirSync(dir,{withFileTypes:true}).some(e=>e.isDirectory()&&/^caisheng-(whatsapp|telegram)-/i.test(e.name))}
 function state(p){return stat(p)&&['sql','Local State','Partitions','Local Storage','config.json'].some(k=>stat(path.join(p,k)))}
 const chosen=state(legacy)?legacy:state(ascii)?ascii:owned(current)?current:legacy;
 // The custom account registry alone is not a Chromium profile. Likewise an
 // unmarked, unbranded Signal database might belong to the standalone product.
 if(!state(legacy)&&!state(ascii)&&!owned(current)&&
    path.resolve(current)!==path.resolve(legacy)&&path.resolve(current)!==path.resolve(ascii)&&state(current)&&
    (stat(path.join(ascii,'translation-settings.json'))||stat(path.join(ascii,'SignalProfiles')))){
    throw Error('检测到未标记归属的 Signal 数据。为避免打开其他应用的账号或显示空配置，海拓已停止启动。请先备份；确认目录归属后可用 --user-data-dir 指定原海拓目录。');
 }
 if(!stat(chosen))fs.mkdirSync(chosen,{recursive:true});
 app.setPath('userData',chosen);app.setPath('sessionData',chosen);
 return chosen;
};
