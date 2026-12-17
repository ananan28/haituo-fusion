'use strict';
module.exports=function applyProductHeader(app){
 const original=app.userAgentFallback;
 const token=' 海拓/'+app.getVersion();
 if(!original.includes(token+' '))return;
 const browser=original.replace(token+' ',' ');
 app.userAgentFallback=browser+' Haituo/'+app.getVersion();
};
