'use strict';
module.exports=function applyProductHeader(app){
 const original=app.userAgentFallback;
 const token=' 海拓/'+app.getVersion();
 if(!original.includes(token+' '))return;
 // Match Electron's unbranded runtime. Keep Electron, Chromium, platform
 // and every other field from this installation, for every account.
 app.userAgentFallback=original.replace(token+' ',' ');
};
