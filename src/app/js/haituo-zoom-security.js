'use strict';
function isZoomURL(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&(u.hostname==='zoom.us'||u.hostname.endsWith('.zoom.us'))}catch{return false}}
function install({electron:e,session,getOwner,log=()=>{}}){
 bindRuntime({electron:e,session,getOwner,log});
 // fix195: the pane has to send what a released Chrome sends, or Google grades it an unsafe browser
 // before the account form is two seconds old. install() runs once per Zoom pane, so re-asserting the
 // handler here also repairs the case where another branch of the app replaced it on this session.
 // The webContents id is only known from did-attach-webview, which can land after the pane's first
 // request, so the Zoom origin itself is accepted as well: no other surface in this app loads zoom.us.
 installWireHeaders(session,{isZoomRequest:details=>{
  if(zoomContentsIds.has(Number(details&&details.webContentsId)))return true;
  if(isZoomURL(String(details&&details.url||'')))return true;
  return isZoomURL(String(details&&details.initiator||''));
 },log});
 const granted=new Set();
 const trusted=(contents,origin)=>contents&&!contents.isDestroyed()&&isZoomURL(contents.getURL())&&isZoomURL(origin);
 const validTypes=types=>Array.isArray(types)&&types.length>0&&types.every(t=>t==='audio'||t==='video');
 session.setPermissionCheckHandler((contents,permission,origin,details)=>{
  if(!trusted(contents,origin))return false;
  if(permission==='persistent-storage')return true;
  if(permission==='display-capture')return Date.now()-Number(contents.haituoLastGestureAt||0)<8000;
  if(permission==='media'){const types=details?.mediaTypes||(['audio','video'].includes(details?.mediaType)?[details.mediaType]:[]);return validTypes(types)&&types.every(t=>granted.has(t))}
  return permission==='notifications'&&granted.has('notifications');
 });
 session.setPermissionRequestHandler(async(contents,permission,callback,details)=>{
  let done=false;const finish=value=>{if(!done){done=true;callback(value)}};
  try{
   if(!trusted(contents,details?.requestingUrl||details?.securityOrigin||contents?.getURL()))return finish(false);
   if(permission==='persistent-storage')return finish(true);
   if(permission==='display-capture')return finish(Date.now()-Number(contents.haituoLastGestureAt||0)<8000);
   const types=permission==='media'?details?.mediaTypes:permission==='notifications'?['notifications']:[];
   if(!validTypes(types)&&permission!=='notifications')return finish(false);
   if(types.every(t=>granted.has(t)))return finish(true);
   if(Date.now()-Number(contents.haituoLastGestureAt||0)>=8000)return finish(false);
   const names={audio:'麦克风',video:'摄像头',notifications:'通知'};
   const result=await e.dialog.showMessageBox(getOwner(),{type:'question',message:'允许此 Zoom 账号使用'+types.map(t=>names[t]).join('、')+'？',detail:'仅供当前账号使用；会议音视频由 Zoom 处理，海拓不会因此开始录音。',buttons:['取消','允许'],defaultId:0,cancelId:0});
   if(result.response!==1||contents.isDestroyed())return finish(false);
   types.forEach(t=>granted.add(t));finish(true);
  }catch(error){log('Zoom permission failed: '+String(error?.message||error));finish(false)}
 });
 session.setDisplayMediaRequestHandler(async(request,callback)=>{
  let done=false;const finish=value=>{if(!done){done=true;callback(value)}};
  try{
   if(!request.userGesture||!isZoomURL(request.frame?.url))return finish({});
   const sources=await e.desktopCapturer.getSources({types:['screen','window'],thumbnailSize:{width:0,height:0}});
   if(!sources.length)return finish({});
   const result=await e.dialog.showMessageBox(getOwner(),{type:'question',message:'选择此 Zoom 会议要共享的屏幕或窗口',buttons:['取消',...sources.map((s,i)=>(i+1)+'. '+s.name.slice(0,80))],defaultId:0,cancelId:0});
   if(result.response<1||result.response>sources.length||!isZoomURL(request.frame?.url))return finish({});
   finish({video:sources[result.response-1]});
  }catch(error){log('Zoom screen sharing failed: '+String(error?.message||error));finish({})}
 },{useSystemPicker:true});
 return{clearConsent:()=>granted.clear()};
}
module.exports={isZoomURL,install};
// Zoom's own login buttons hand off to these identity providers. Measured
// 2026-11-25 on the shipping kernel: what makes Google answer these hosts with
// "此浏览器或应用可能不安全" is the user agent Haituo itself puts on the pane session -
// Chrome/<full kernel version> with the Electron token removed, a Chrome build that
// never existed, while the kernel's own client hints keep denying being Chrome.
// The same pane, same route, same synthetic address reaches the account lookup
// ("找不到此账号", zero risk calls) as soon as the identity page is sent the plain
// runtime UA instead. These are the hosts the rewrite is dropped for.
const IDENTITY_HOSTS=new Set([`accounts.google.com`,`accounts.youtube.com`,`oauth2.googleapis.com`,`id.apple.com`,`appleid.apple.com`,`login.microsoftonline.com`,`login.microsoft.com`,`login.live.com`,`facebook.com`,`www.facebook.com`,`m.facebook.com`]);
function isIdentityURL(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&IDENTITY_HOSTS.has(u.hostname.toLowerCase())}catch{return false}}
function authPageURL(value){try{const u=new URL(value);return u.origin+u.pathname}catch{return`[invalid auth url]`}}
const runtime={electron:null,session:null,partition:'',getOwner:()=>null,log:()=>{}};
function bindRuntime({electron:e,session,getOwner,log}={}){
 if(e)runtime.electron=e;
 if(session){runtime.session=session;runtime.partition=String(session.partition||'')}
 if(getOwner)runtime.getOwner=getOwner;
 if(log)runtime.log=log;
}
// Zoom's own email and password form is a fallback only: Google's identity page is not
// refused outright, the exit the pane leaves through decides it. Measured 2026-11-25 on
// one machine with the shipped Electron 44/Chromium 152: on the local route - the one
// the installed Chrome uses, egress 203.77.172.98 - Google served the form in 3.1 s and
// held it for the whole 45 s budget; with the translation proxy forced on defaultSession
// (Haituo does this at login, and all 19 pane evidence records read PROXY 127.0.0.1:7897)
// the document never loaded at all. Forging the Chrome brand is worse, card in 12.5 s.
// So the surface stays open and guardIdentityUntilForm re-requests the authorize URL,
// which recovers a transient card without sending the user out of Haituo.
function focusZoomEmail(contents){
 if(!contents||contents.isDestroyed?.())return Promise.resolve(false);
 return Promise.resolve(contents.executeJavaScript(`(()=>{const visible=element=>{const rect=element.getBoundingClientRect();return rect.width>80&&rect.height>20&&getComputedStyle(element).visibility!=='hidden'};const inputs=[...document.querySelectorAll('input')].filter(visible);const input=inputs.find(element=>element.type==='email'||/email/i.test(element.name||'')||/email/i.test(element.placeholder||'')||element.autocomplete==='username')||inputs.find(element=>element.type==='text');if(!input)return false;input.focus();input.scrollIntoView({block:'center'});return true})()`)).catch(()=>false)
}
function notifyIdentityUnsupported({guest,parent}={}){
 const e=runtime.electron,owner=parent||runtime.getOwner();
 if(!e?.dialog?.showMessageBox)return Promise.resolve(false);
 return Promise.resolve(e.dialog.showMessageBox(owner,{type:'info',title:'Zoom 第三方登录',message:'Google、Apple、Facebook 和微软登录不能在海拓里完成。',detail:'请使用 Zoom 页面上的邮箱和密码登录，光标已放到邮箱输入框。海拓不会读取或保存你的密码。',buttons:['使用邮箱登录','取消'],defaultId:0,cancelId:1}))
  .then(result=>result?.response===0?focusZoomEmail(guest):false)
  .catch(error=>{runtime.log('Zoom identity notice failed: '+String(error?.message||error));return false});
}
// ---- Zoom General App public client (PKCE) over a loopback redirect ----
const http=require('node:http');
const fs=require('node:fs');
const nodePath=require('node:path');
const {randomBytes,createHash,timingSafeEqual}=require('node:crypto');
const LOOPBACK_HOST='127.0.0.1';
const CALLBACK_PATH='/callback';
const AUTHORIZE_ENDPOINT='https://zoom.us/oauth/authorize';
const TOKEN_ENDPOINT='https://zoom.us/oauth/token';
const PROFILE_ENDPOINT='https://api.zoom.us/v2/users/me';
const LOGIN_TIMEOUT_MS=3e5;
function oauthClientId(value){
 const direct=String(value||process.env.HAITUO_ZOOM_OAUTH_CLIENT_ID||'').trim();
 const clientId=direct||(()=>{
  try{
   const file=nodePath.join(process.resourcesPath||'','haituo-zoom-oauth.json');
   return String(JSON.parse(fs.readFileSync(file,'utf8')).clientId||'').trim();
  }catch{return''}
 })();
 if(!clientId){const error=Error('Zoom OAuth public client ID is not configured');error.code='ZOOM_OAUTH_NOT_CONFIGURED';throw error}
 if(clientId.length>200||/[\s\x00-\x1f\x7f]/.test(clientId))throw Error('Invalid Zoom OAuth public client ID');
 return clientId;
}
function createPkce(){
 const verifier=randomBytes(32).toString('base64url');
 return{verifier,challenge:createHash('sha256').update(verifier).digest('base64url')};
}
function buildAuthorizeUrl({clientId,redirectUri,challenge,state}){
 const url=new URL(AUTHORIZE_ENDPOINT);
 url.searchParams.set('response_type','code');
 url.searchParams.set('client_id',clientId);
 url.searchParams.set('redirect_uri',redirectUri);
 url.searchParams.set('code_challenge',challenge);
 url.searchParams.set('code_challenge_method','S256');
 url.searchParams.set('state',state);
 return url.toString();
}
function equalState(actual,expected){
 if(typeof actual!=='string'||typeof expected!=='string')return false;
 const left=Buffer.from(actual),right=Buffer.from(expected);
 return left.length===right.length&&timingSafeEqual(left,right);
}
function callbackPage(title,message){
 return`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:system-ui;padding:40px"><h1>${title}</h1><p>${message}</p></body></html>`;
}
function listenForCallback(expectedState,timeoutMs){
 if(!Number.isFinite(timeoutMs)||timeoutMs<1000||timeoutMs>6e5)throw Error('Invalid Zoom OAuth callback timeout');
 return new Promise((resolve,reject)=>{
  let done=false,timer,callbackResolve,callbackReject;
  const callbackResult=new Promise((res,rej)=>{callbackResolve=res;callbackReject=rej});
  callbackResult.catch(()=>{});
  const server=http.createServer((request,response)=>{
   let url;try{url=new URL(request.url,`http://${LOOPBACK_HOST}`)}catch{response.writeHead(400);response.end(callbackPage('无法完成 Zoom 授权','回调地址无效。'));return}
   if(request.method!=='GET'||url.pathname!==CALLBACK_PATH){response.writeHead(404);response.end('Not found');return}
   if(done){response.writeHead(409);response.end(callbackPage('授权已处理','请返回海拓。'));return}
   const code=url.searchParams.get('code'),state=url.searchParams.get('state'),error=url.searchParams.get('error');
   const fail=(status,heading,message,reason)=>{response.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});response.end(callbackPage(heading,message),()=>finish(reason))};
   if(error){fail(400,'Zoom 授权未完成','授权被取消或拒绝，请返回海拓。',Error('Zoom OAuth authorization was cancelled or denied'));return}
   if(!code||code.length>8192){fail(400,'Zoom 授权未完成','回调缺少有效授权代码，请返回海拓重试。',Error('Zoom OAuth callback did not include a valid code'));return}
   if(!equalState(state,expectedState)){fail(400,'Zoom 授权未完成','安全状态校验失败。',Error('Zoom OAuth callback state mismatch'));return}
   response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
   response.end(callbackPage('Zoom 授权成功','请回到海拓，窗口会自动继续。'),()=>finish(null,{code}));
  });
  function finish(error,value){
   if(done)return;
   done=true;clearTimeout(timer);server.closeAllConnections?.();server.close();
   error?callbackReject(error):callbackResolve(value);
  }
  server.once('error',reject);
  server.listen(0,LOOPBACK_HOST,()=>{
   const redirectUri=`http://${LOOPBACK_HOST}:${server.address().port}${CALLBACK_PATH}`;
   timer=setTimeout(()=>finish(Error('Zoom OAuth callback timed out')),timeoutMs);
   resolve({redirectUri,result:callbackResult,close:()=>{if(done)return;done=true;clearTimeout(timer);server.closeAllConnections?.();server.close()}});
  });
 });
}
async function requestTokens(fields,fetchImpl){
 if(typeof fetchImpl!=='function')throw Error('Zoom OAuth requires fetch support');
 const response=await fetchImpl(TOKEN_ENDPOINT,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields).toString(),signal:AbortSignal.timeout(3e4)});
 let data={};try{data=await response.json()}catch{}
 if(!response.ok){
  const reason=typeof data?.error==='string'&&/^[a-z0-9_]{1,80}$/i.test(data.error)?`: ${data.error}`:'';
  throw Error(`Zoom OAuth token request failed (HTTP ${response.status}${reason})`);
 }
 if(!data||typeof data.access_token!=='string'||!data.access_token)throw Error('Zoom OAuth token response did not include an access token');
 return data;
}
async function fetchZoomProfile(accessToken,fetchImpl){
 const response=await fetchImpl(PROFILE_ENDPOINT,{headers:{Authorization:`Bearer ${accessToken}`},signal:AbortSignal.timeout(3e4)});
 let profile={};try{profile=await response.json()}catch{}
 if(!response.ok)throw Error(`Zoom profile request failed (HTTP ${response.status})`);
 if(!profile||typeof profile.id!=='string'||!profile.id)throw Error('Zoom profile response did not include a user ID');
 return profile;
}
function redactZoomEmail(value){
 if(typeof value!=='string'||!value.includes('@'))return null;
 const [name,domain]=value.split('@');
 return`${name.slice(0,2)}***@${domain}`;
}
// Tokens stay in this process only; nothing sensitive is written to disk.
let zoomSession=null;
function getZoomSession(){return zoomSession?{userId:zoomSession.userId,displayName:zoomSession.displayName,scopes:zoomSession.scopes.slice(),expiresAt:zoomSession.expiresAt}:null}
function writeLoginProof(report){
 try{
  const{app}=require('electron');
  const dir=app.getPath('userData');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(nodePath.join(dir,'zoom-login-proof.json'),JSON.stringify(report,null,2)+'\n','utf8');
  return nodePath.join(dir,'zoom-login-proof.json');
 }catch{return null}
}
async function startZoomLogin({openExternal,fetchImpl=globalThis.fetch,timeoutMs=LOGIN_TIMEOUT_MS,log=()=>{},clientId}={}){
 const id=oauthClientId(clientId);
 if(typeof openExternal!=='function')throw Error('Zoom OAuth requires a system browser opener');
 const{verifier,challenge}=createPkce(),state=randomBytes(24).toString('base64url');
 const listener=await listenForCallback(state,timeoutMs);
 try{
  const authorizeUrl=buildAuthorizeUrl({clientId:id,redirectUri:listener.redirectUri,challenge,state});
  log('Zoom login handed to system browser: '+authPageURL(authorizeUrl));
  await openExternal(authorizeUrl);
  const{code}=await listener.result;
  const tokens=await requestTokens({grant_type:'authorization_code',code,client_id:id,redirect_uri:listener.redirectUri,code_verifier:verifier},fetchImpl);
  const profile=await fetchZoomProfile(tokens.access_token,fetchImpl);
  const scopes=typeof tokens.scope==='string'?tokens.scope.split(' ').filter(Boolean):[];
  zoomSession={accessToken:tokens.access_token,refreshToken:typeof tokens.refresh_token==='string'?tokens.refresh_token:null,userId:profile.id,displayName:typeof profile.display_name==='string'?profile.display_name:null,email:redactZoomEmail(profile.email),accountId:typeof profile.account_id==='string'?profile.account_id:null,scopes,expiresAt:Date.now()+Math.max(0,Number(tokens.expires_in)||0)*1000};
  const report={scope:'HAITUO_ZOOM_PUBLIC_CLIENT_PKCE',ok:true,authenticated:true,finishedAt:new Date().toISOString(),userId:profile.id,displayName:zoomSession.displayName,email:zoomSession.email,scopes,expiresIn:Number(tokens.expires_in)||null,hasRefreshToken:Boolean(zoomSession.refreshToken)};
  report.proofFile=writeLoginProof(report);
  return report;
 }catch(error){
  const report={scope:'HAITUO_ZOOM_PUBLIC_CLIENT_PKCE',ok:false,finishedAt:new Date().toISOString(),error:{code:error?.code||'ZOOM_LOGIN_FAILED',message:String(error?.message||error).replace(/https?:\/\/\S+/gi,'[URL]').slice(0,300)}};
  report.proofFile=writeLoginProof(report);
  throw error;
 }finally{listener.close()}
}
let loginInFlight=false,lastLoginAt=0;
async function requestZoomLogin({guest,parent,url,openExternal,log=()=>{},electron:e}={}){
 const dialog=e?.dialog||require('electron').dialog;
 const owner=parent||(()=>{try{const{BrowserWindow}=require('electron');return BrowserWindow.fromWebContents(guest)}catch{return null}})();
 if(loginInFlight){log('Zoom login already in flight, ignoring another hand-off');return false}
 if(Date.now()-lastLoginAt<5000){log('Zoom login request throttled');return false}
 loginInFlight=true;
 let confirmed=false;
 try{
  const ask=await dialog.showMessageBox(owner,{type:'question',title:'Zoom 登录',message:'Zoom 的第三方登录不能在海拓内嵌浏览器里完成。',detail:'海拓可以打开系统浏览器完成登录，授权后自动回到海拓。海拓只会读取你的账号资料，不会保存你的密码。\n\n被拦下的地址：'+authPageURL(url||''),buttons:['取消','用系统浏览器登录'],defaultId:1,cancelId:0});
  confirmed=ask?.response===1;
  if(!confirmed)return false;
  const report=await startZoomLogin({openExternal,log});
  await dialog.showMessageBox(owner,{type:'info',title:'Zoom 登录成功',message:'已登录：'+(report.displayName||report.userId),detail:'账号：'+(report.email||'未提供邮箱')+'\n用户 ID：'+report.userId+'\n授权范围：'+(report.scopes.join('、')||'无')+'\n令牌有效期：'+(report.expiresIn||0)+' 秒（只存在本进程内存，未写入磁盘）'});
  log('Zoom login succeeded for user id '+report.userId);
  return true;
 }catch(error){
  const message=String(error?.message||error).replace(/https?:\/\/\S+/gi,'[URL]').slice(0,200);
  log('Zoom login failed: '+message);
  if(confirmed)await dialog.showMessageBox(owner,{type:'error',title:'Zoom 登录未完成',message:'Zoom 登录未完成',detail:message}).catch(()=>{});
  return false;
 }finally{loginInFlight=false;lastLoginAt=Date.now()}
}
// ---- Evidence for the Google block: what the pane actually presents ----
const GOOGLE_ACCOUNT_HOSTS=new Set([`accounts.google.com`,`accounts.youtube.com`,`oauth2.googleapis.com`,`id.apple.com`,`appleid.apple.com`,`login.microsoftonline.com`,`login.microsoft.com`,`login.live.com`,`facebook.com`,`www.facebook.com`,`m.facebook.com`]);
const BLOCK_MARKERS=[`此浏览器或应用可能不安全`,`This browser or app may not be secure`,`disallowed_useragent`,`无法登录`];
function isGoogleAccountURL(value){try{const u=new URL(value);return u.protocol===`https:`&&GOOGLE_ACCOUNT_HOSTS.has(u.hostname.toLowerCase())}catch{return false}}
const FINGERPRINT_JS=`(()=>{const native=v=>{try{return typeof v==="function"?/native code/.test(String(v)):null}catch(e){return null}};const d=Object.assign({ua:navigator.userAgent,platform:navigator.platform,plugins:navigator.plugins.length,languages:JSON.stringify(navigator.languages),webdriver:navigator.webdriver},navigator.userAgentData?{brands:JSON.stringify(navigator.userAgentData.brands),mobile:navigator.userAgentData.mobile}:{});d.injectedGlobals=Object.keys(window).filter(k=>/^(?:__haituo|__caisheng|haituo)/.test(k));d.notificationNative=native(window.Notification);d.showNotificationNative=native(window.ServiceWorkerRegistration&&ServiceWorkerRegistration.prototype&&ServiceWorkerRegistration.prototype.showNotification);try{const g=Object.getOwnPropertyDescriptor(Navigator.prototype,"userAgentData");d.userAgentDataGetterNative=g&&g.get?native(g.get):null}catch(e){d.userAgentDataGetterNative=null}d.serviceWorker=!!navigator.serviceWorker;d.chromeRuntime=!!(window.chrome&&window.chrome.runtime);return d})()`;
function writeDiagnostic(record){
 try{
  const{app}=require(`electron`);
  const dir=app.getPath(`userData`);
  fs.mkdirSync(dir,{recursive:true});
  const file=nodePath.join(dir,`zoom-google-diagnostic.jsonl`);
  fs.appendFileSync(file,JSON.stringify(record)+`\n`,`utf8`);
  return file;
 }catch{return null}
}
// The pane's own log channel. X.info/X.warn from the main process never reach a file this user
// can read, so anything worth diagnosing goes into the same jsonl the identity evidence uses.
// authPageURL keeps origin+pathname, which is not a trim for these URLs: a floodlight pixel
// carries dc_pre/src/auiddc after semicolons, so the first record written here stored Google's
// advertising ID on disk. Host plus path plus status is all a diagnosis needs.
function trimURL(value){
 try{
  const u=new URL(String(value));
  return u.origin+String(u.pathname).split(`;`)[0].slice(0,160);
 }catch{return`[invalid url]`}
}
const paneEventSeen=new Map();
function notePaneEvent(contents,kind,url,extra={}){
 let host=null;
 try{host=new URL(String(url||``)).hostname.toLowerCase()}catch{return null}
 const key=kind+`:`+host;
 const now=Date.now();
 if(now-Number(paneEventSeen.get(key)||0)<5000)return null;
 paneEventSeen.set(key,now);
 const record={kind,at:new Date(now).toISOString(),host,pageURL:trimURL(url),status:0};
 try{record.uaPolicy=paneUAKind(url)}catch{}
 // The pin is per-URL and a server-side redirect can beat it, which is what the 01:38:51 capture
 // showed. Naming that on every record separates "the policy is wrong" from "the policy lost a race".
 try{record.uaDesync=record.uaPolicy&&contents&&contents.haituoPaneUAKind?contents.haituoPaneUAKind!==record.uaPolicy:null}catch{}
 try{record.partition=String(contents&&contents.session&&contents.session.partition||``)}catch{}
 for(const[key2,value]of Object.entries(extra))record[key2]=value;
 record.evidenceFile=writeDiagnostic(record);
 measureRequestShape(contents,url,kind,record.status);
 runtime.log(`haituo: Zoom pane `+kind+` on `+host+` status=`+record.status);
 return record;
}
module.exports.notePaneEvent=notePaneEvent;
module.exports.trimURL=trimURL;
// The 400 on zoom.us/signin reproduced with a clean profile as 200, so the trigger lives in what
// the pane shares with the other chat surfaces. This measures the two candidates without storing
// anything private: the size of the cookie header the jar would produce, and which user agent the
// webContents actually carries (the WhatsApp branch also rewrites headers on this same session).
async function measureRequestShape(contents,url,parentKind,status){
 try{
  const s=contents&&contents.session;
  if(!s||!s.cookies)return null;
  const host=new URL(String(url||``)).hostname.toLowerCase();
  // Keyed by name+domain+path, which is what actually distinguishes two entries the server will
  // both receive. The value is kept only in memory, only to measure its length.
  const seen=new Map();
  for(const domain of ['.'+host,host]){
   try{
    for(const cookie of await s.cookies.get({domain})||[])seen.set(cookie.name+`|`+cookie.domain+`|`+cookie.path,
     {name:String(cookie.name||``),domain:String(cookie.domain||``),path:String(cookie.path||``),
      length:String(cookie.value||``).length});
   }catch{}
  }
  let bytes=0;
  const names=new Set();
  for(const entry of seen.values()){bytes+=entry.name.length+entry.length+2;names.add(entry.name)}
  // 4,182 bytes over 52 entries is what the pane reported, and 4 KB is exactly where a header
  // buffer ends. Two shapes produce that number and they need different fixes: an honest jar that
  // grew too fat, versus the same name stored twice under zoom.us and .zoom.us so the browser
  // sends both copies. The duplicate count separates them, and the largest entries say whose bytes
  // they are - names, scope and length only, never a value.
  const largest=Array.from(seen.values()).sort((a,b)=>b.length-a.length).slice(0,6)
   .map(e=>({name:e.name,domain:e.domain,path:e.path,bytes:e.length}));
  const contentsUA=String(contents.getUserAgent?.()||``);
  const sessionUA=String(s.getUserAgent?.()||``);
  // trimURL keeps the record free of advertising IDs, but it also hides the one thing that can
  // make Zoom itself answer 400: the parameters the page was asked for. A stale `next`, a
  // half-consumed OAuth `code` or a `state` Zoom never issued all produce an application-level
  // bad request, and the bare /signin my offline arms used answers 200. So the *names* are
  // recorded and never the values - a value can be a code, a token or a subject.
  let queryKeys=[];
  let queryBytes=0;
  try{
   const parsed=new URL(String(url||``));
   queryBytes=String(parsed.search||``).length;
   queryKeys=Array.from(new Set(parsed.searchParams.keys())).slice(0,12);
  }catch{}
  const record={kind:`request-shape`,at:new Date().toISOString(),host,parentKind,
   status:Number(status)||0,
   cookieCount:seen.size,cookieHeaderBytes:bytes,cookieNameCount:names.size,
   cookieDuplicateNames:seen.size-names.size,cookieLargest:largest,
   queryKeyCount:queryKeys.length,queryKeys,queryBytes,
   contentsUAEnd:contentsUA.slice(-46),sessionUAEnd:sessionUA.slice(-46),
   uaMatchesSession:contentsUA===sessionUA};
   // fix189: the pane now also carries a page-visible Chrome identity (see haituo-zoom-preload.js), so
   // the record has to prove the layers agree instead of assuming it - the whole defect class is
   // browsers answering "Chrome/152" in one layer and "no such brand" in another. Brand names,
   // platform, deviceMemory and webdriver are description of the client, never of the user.
   await new Promise(r=>setTimeout(r,400)); // the document has to be committed before its own identity is read
   try{
    const identJS='JSON.stringify((()=>{const d=navigator.userAgentData;return{ua:String(navigator.userAgent).slice(-46),'+
     'brands:d?Array.from(d.brands||[]).map(b=>b.brand+"/"+b.version).join(" "):null,platform:d?d.platform:null,'+
     'hev:d&&typeof d.getHighEntropyValues==="function"?1:0,deviceMemory:navigator.deviceMemory||0,webdriver:navigator.webdriver?1:0}})())';
    const ident=JSON.parse(String(await contents.executeJavaScript(identJS))||`{}`);
    record.pageUAEnd=ident.ua||null;
    record.pageBrands=ident.brands||null;
    record.pagePlatform=ident.platform||null;
    record.pageHighEntropy=!!ident.hev;
    record.pageDeviceMemory=Number(ident.deviceMemory)||0;
    record.pageWebdriver=!!ident.webdriver;
    record.pageUAIsWireUA=!!ident.ua&&ident.ua===record.contentsUAEnd;
    // fix195 moves the claim off contents.getUserAgent() and onto the header handler, so this record
    // has to name the string that actually goes out: pageMatchesWireClaim is the coherence invariant
    // (the page and the wire must be one browser), pageUAIsWireUA is kept because it still detects the
    // older failure where the pane showed Chrome while the app wrote the kernel string.
    let wireClaim=null;try{wireClaim=chromeWireHeaders()[`user-agent`]||null}catch{}
    record.wireClaimUAEnd=wireClaim?wireClaim.slice(-46):null;
    record.pageMatchesWireClaim=!!wireClaim&&ident.ua===wireClaim.slice(-46);
    // fix193 makes the split deliberate, so the record has to name which side of it it saw instead of
    // reporting the intended difference as a defect: a Zoom frame is shown the Chrome identity while
    // the wire stays the honest runtime string, and an identity frame is shown nothing at all. Either
    // one inverted - Chrome to Google, the kernel to Zoom's client - is the failure worth chasing.
    const pageClaimsChrome=!!ident.ua&&!/Electron\//i.test(String(ident.ua));
    record.pageIdentityHostGateOK=pageClaimsChrome===isZoomURL(String(url));
    record.pageClaimsChrome=pageClaimsChrome;
   }catch{record.pageUAEnd=null}
  // Zoom's gateway answers with a bare nginx page; Zoom's own app answers with its marketing
  // shell around "400 Bad Request". Those two need different fixes, so the text decides. The same
  // read is worth doing on a 2xx: fix186 emptied the jar, reloaded and wrote nothing, because only
  // 4xx left a trace - so a successful retry and a retry that never happened looked identical on
  // disk. A success now says which document arrived and whether the login form is in it.
  if(Number(status)>=400||parentKind===`main-frame-nav`){
   await new Promise(r=>setTimeout(r,400));
   try{
    const textJS='document.body?document.body.innerText.replace(/\\s+/g," ").slice(0,90):""';
    record.pageText=String(await contents.executeJavaScript(textJS)).slice(0,90);
   }catch{record.pageText=null}
   try{record.pageTitle=String(contents.getTitle?.()||``).slice(0,60)}catch{record.pageTitle=null}

   // Host and path only: a referrer can itself carry the query that broke the request.
   try{
    const ref=String(await contents.executeJavaScript('document.referrer||``'));
    const refURL=new URL(ref);
    record.referrerHost=refURL.hostname;
    record.referrerPath=String(refURL.pathname).split(`;`)[0].slice(0,120);
   }catch{record.referrerHost=null}
   if(parentKind===`main-frame-nav`){
    // Two booleans, no text: whether Zoom handed back the thing he is asking for.
    try{
     const probeJS='(()=>{const i=document.querySelector(`input[type=email],input[type=password],input#email`);'+
      'const t=Array.from(document.querySelectorAll(`button,a,[role=button]`)).slice(0,40).map(e=>String(e.textContent||``)).join(` `);'+
      'return JSON.stringify([!!i,/google/i.test(t),/登录|sign in/i.test(document.title||``)])})()';
     const probe=JSON.parse(String(await contents.executeJavaScript(probeJS)));
     record.formHasCredentialInput=Boolean(probe[0]);
     record.formHasGoogleButton=Boolean(probe[1]);
     record.formTitleSaysLogin=Boolean(probe[2]);
    }catch{record.formHasCredentialInput=null}
   }
  }
  record.evidenceFile=writeDiagnostic(record);
  runtime.log(`haituo: Zoom pane request-shape on `+host+` cookies=`+seen.size+` bytes=`+bytes+` uaSame=`+record.uaMatchesSession);
  return record;
 }catch{return null}
}
module.exports.measureRequestShape=measureRequestShape;
// Every arm that could be built offline answered https://zoom.us/signin with 200: the empty jar,
// three loads in a row (5 -> 17 -> 19 cookies), his exact 4,182-byte header with synthetic values,
// the WhatsApp session-header rewrite, the honest runtime UA and a 32 KB header - and that last one
// failed as a bare nginx page, not as the Zoom template he photographs. The pane still gets 400
// from Zoom's own application. The one variable no probe can rebuild is a real cookie value his
// session carries, so the first main-frame 4xx from zoom.us drops the jar once and asks for the
// same document again. Either the page comes back, or the cookie was never the cause and the
// removed names say what to look at next. One attempt per webContents: a reload loop would look
// like progress and would also hide the failure behind its own noise.
async function pruneZoomJar(contents){
 const s=contents&&contents.session;
 if(!s||!s.cookies||!s.cookies.remove)return null;
 const seen=new Map();
 for(const domain of [`.zoom.us`,`zoom.us`]){
  try{
   for(const cookie of await s.cookies.get({domain})||[])seen.set(cookie.name+`|`+cookie.domain+`|`+cookie.path,
    {name:String(cookie.name||``),domain:String(cookie.domain||``),path:String(cookie.path||`/`)});
  }catch{}
 }
 const removed=[];
 for(const cookie of seen.values()){
  try{await s.cookies.remove({url:`https://zoom.us/`,name:cookie.name,domain:cookie.domain,path:cookie.path})}
  catch{try{await s.cookies.remove(`https://zoom.us/`,cookie.name)}catch{continue}}
  removed.push(cookie.name);
 }
 let remaining=0;
 try{remaining=(await s.cookies.get({domain:`.zoom.us`})||[]).length}catch{}
 const record={kind:`jar-pruned`,at:new Date().toISOString(),host:`zoom.us`,
  removedCount:removed.length,removedNames:Array.from(new Set(removed)).slice(0,40),remainingCount:remaining};
 record.evidenceFile=writeDiagnostic(record);
 return record;
}
function recoverZoomRequest(contents,url,status){
 if(!isZoomURL(String(url||``))||Number(status)<400)return false;
 if(!contents||contents.isDestroyed?.()||contents.haituoJarPruned)return false;
 /* fix201: two refusals, both read off tonight's evidence file.
    404 is a wrong path, not a rejected browser: emptying the jar cannot make /meeting/login exist, and
    the retry re-loaded the same 404 (prune-reload-failed 05:36:30.911, ERR_ABORTED -3).
    A jar this module wrote inside the protect window is the login itself, not staleness. Both refusals
    are recorded, because a recovery that quietly stopped running is indistinguishable from one that
    never shipped. */
 if(Number(status)===404){notePaneEvent(contents,`prune-refused`,url,{why:`not-found`,status:Number(status)});return false}
 const haituoInjectedAgo=Date.now()-Number(contents.haituoInjectedAt||0);
 if(Number(contents.haituoInjectedAt||0)>0&&haituoInjectedAgo<INJECTED_JAR_PROTECT_MS){
 	notePaneEvent(contents,`prune-refused`,url,{why:`handoff-session`,status:Number(status),injectedSecondsAgo:Math.round(haituoInjectedAgo/1000)});
 	return false;
 }
 contents.haituoJarPruned=Date.now();
 setTimeout(async()=>{
  let record=null;
  try{record=await pruneZoomJar(contents)}catch{}
  // The retry has to be allowed to report its own status, so the five-second dedupe for this host
  // is cleared rather than left to swallow the second 400. All three keys go, because the retry can
  // answer with a status, a load failure or a clean document, and fix186 emptied 51 cookies and then
  // wrote *nothing* - which left the retry unproven instead of successful.
  let retryHost=`zoom.us`;
  try{retryHost=new URL(String(url)).hostname.toLowerCase()}catch{}
  for(const kind of [`main-frame-status`,`main-frame-fail`,`main-frame-nav`])paneEventSeen.delete(kind+`:`+retryHost);
  runtime.log(`haituo: Zoom pane jar pruned cookies=`+(record?record.removedCount:0)+` reloading`);
  if(contents.isDestroyed?.())return;
  armDocumentCapture(contents,15000);
  // Recorded before the reload so the jar state at the moment of the retry is on disk: this is the
  // only line that proves the emptied jar was what actually went out.
  const armedAt=Date.now();
  notePaneEvent(contents,`retry-armed`,url,{removedCount:record?record.removedCount:0});
  try{await contents.loadURL(String(url))}catch(error){
   notePaneEvent(contents,`prune-reload-failed`,url,{error:String(error&&error.message||error).slice(0,60)});
  }
  setTimeout(()=>{retryVerdict(contents,url,retryHost,armedAt).catch(()=>{})},9000);
 },700);
 return true;
}
async function retryVerdict(contents,url,retryHost,armedAt){
 // fix186 emptied 51 cookies, reloaded the same document and wrote nothing afterwards; fix187 armed a
 // capture and still wrote nothing at 01:38:52. A retry that produced a 200 and a retry that produced
 // no document at all were the same evidence. This waits for the verdict and, when none arrives, says
 // what the pane was doing instead of staying quiet.
 if(!contents||contents.isDestroyed?.())return{skipped:'destroyed'};
 let landed=0;
 for(const kind of [`main-frame-status`,`main-frame-fail`,`main-frame-nav`]){
  if(Number(paneEventSeen.get(kind+`:`+retryHost)||0)>=armedAt)landed++;
 }
 if(landed)return{landed};
 let cookieCount=null;
 try{cookieCount=((await contents.session.cookies.get({url:`https://zoom.us`}))||[]).length}catch{}
 try{
  notePaneEvent(contents,`retry-silent`,url,{landedCount:0,restarted:Date.now()-armedAt,
   loading:!!(contents.isLoading&&contents.isLoading()),cookieCount,
   nowURL:trimURL(String(contents.getURL?.()||``)),title:String(contents.getTitle?.()||``).slice(0,60)});
 }catch{}
 return{landed:0,silent:true};
}
module.exports.retryVerdict=retryVerdict;
module.exports.pruneZoomJar=pruneZoomJar;
module.exports.recoverZoomRequest=recoverZoomRequest;
// ---- fix187: the request as it actually leaves this pane ----
// Every offline arm answered 200 for the same document the pane gets 400 on, so the difference
// between the two requests is still unmeasured, and guessing at it is what produced fix186. The
// header set cannot be read with webRequest.onBeforeSendHeaders: one handler per session, and the
// WhatsApp branch already owns this defaultSession (partition="" measured live, so Zoom shares it).
// CDP is the only reader that sees the headers *after* every session handler has had its turn, and
// it attaches per webContents, so it cannot disturb the other surfaces.
// Only names, counts and byte lengths are stored, plus the values of headers that describe the
// client rather than the user. cookie, authorization, referer and set-cookie values are measured
// and dropped on the floor - a cookie value is a session and a set-cookie is a token.
const DOC_CLIENT_HEADERS=[`sec-ch-ua`,`sec-ch-ua-mobile`,`sec-ch-ua-platform`,`sec-fetch-site`,`sec-fetch-mode`,`sec-fetch-dest`,`sec-fetch-storage-access`,`accept`,`accept-language`,`accept-encoding`,`accept-charset`,`upgrade-insecure-requests`,`dnt`,`priority`,`cookie-report`];
const DOC_SERVER_HEADERS=[`server`,`content-type`,`cf-ray`,`cf-cache-status`,`x-request-id`,`x-zoom-request-id`,`x-error-code`,`x-error-message`,`via`,`content-length`,`x-frame-options`,`referrer-policy`,`location`];

function headerEvidence(headers){
 const names=[];
 const values={};
 let bytes=0;
 for(const pair of Object.entries(headers||{})){
  const name=String(pair[0]).toLowerCase();
  const value=Array.isArray(pair[1])?pair[1].join(`, `):String(pair[1]||``);
  bytes+=name.length+value.length+4;
  names.push(name);
  if(name===`cookie`){
   values.cookieBytes=value.length;
   values.cookieCount=value.split(`;`).filter(part=>part.trim().length).length;
  }else if(name===`user-agent`){
   values.uaEnd=value.slice(-46);
  }else if(DOC_CLIENT_HEADERS.includes(name)){
   values[name]=value.slice(0,90);
  }
 }
 names.sort();
 return {names,bytes,values};
}

function serverEvidence(headers){
 const picked={};
 const names=[];
 for(const pair of Object.entries(headers||{})){
  const name=String(pair[0]).toLowerCase();
  names.push(name);
  if(DOC_SERVER_HEADERS.includes(name)){
   const value=Array.isArray(pair[1])?pair[1].join(`, `):String(pair[1]||``);
   // A redirect target is where an OAuth code or state travels, so a Location header is kept as
   // origin+path only - the path is the diagnosis (/v3/signin/rejected), the query is not.
   picked[name]=name===`location`?trimURL(value):value.slice(0,90);
  }
 }
 names.sort();
 return {names,picked};
}

function documentHeaderRecord(entry){
 let host=`zoom.us`;
 try{host=new URL(String(entry.url)).hostname.toLowerCase()}catch{}
 const request=entry.request||{names:[],bytes:0,values:{}};
 const v=request.values||{};
 const record={kind:`zoom-document-headers`,at:new Date().toISOString(),host,
  pageURL:trimURL(entry.url),method:entry.method||null,status:Number(entry.status)||0,
  mimeType:entry.mimeType||null,fromCache:Boolean(entry.fromCache),
  requestHeaderCount:request.names.length,requestHeaderBytes:request.bytes,
  requestHeaderNames:request.names.slice(0,48),
  cookieHeaderBytes:Number(v.cookieBytes)||0,cookieHeaderCount:Number(v.cookieCount)||0,
  uaEnd:v.uaEnd||null,secChUA:v[`sec-ch-ua`]||null,secChUAMobile:v[`sec-ch-ua-mobile`]||null,
  secChUAPlatform:v[`sec-ch-ua-platform`]||null,secFetchSite:v[`sec-fetch-site`]||null,
  secFetchMode:v[`sec-fetch-mode`]||null,secFetchDest:v[`sec-fetch-dest`]||null,
  acceptLanguage:v[`accept-language`]||null,acceptEncoding:v[`accept-encoding`]||null,
  responseHeaderNames:entry.responseNames||[],responseServer:entry.responsePicked||{},
  failed:entry.failed||null,blocked:Array.isArray(entry.blocked)?entry.blocked.slice(0,6):[]};
 // uaDesync compares the pane's policy against what the last pin wrote, which is not the wire:
 // record 41 proved it - the request left with Electron/44.1.0 while the same record read
 // uaPolicy=chrome, uaDesync=false. These fields are read off the captured header itself.
 // fix193 changes what a race means: the pane no longer rewrites the wire anywhere, so the header is
 // expected to carry the kernel. A Chrome-without-kernel string leaving a hand-off host is the defect
 // now worth naming - it means something other than this code (a proxy, another branch) claimed a
 // browser to Google or Zoom, which is the failure that cost two rounds of measurements.
 const wireCarriesKernel=/electron\//i.test(String(v.uaEnd||``));
 const handoff=isZoomURL(entry.url)||isGoogleAccountURL(entry.url);
 record.uaPolicy=paneUAKind(entry.url);
 record.uaWireElectron=wireCarriesKernel;
 record.uaWireRace=handoff&&!wireCarriesKernel;
 // fix195's two claims have to be readable on the record rather than inferred from a header list: the
 // hint set exists, and the version in the string is frozen the way a released Chrome freezes it.
 record.wireHintCount=(request.names||[]).filter(n=>String(n).startsWith(`sec-ch-ua`)).length;
 record.uaWireFrozen=/Chrome\/\d+\.0\.0\.0/.test(String(v.uaEnd||``));
 record.evidenceFile=writeDiagnostic(record);
 return record;
}

async function captureZoomDocumentHeaders(contents,{waitMs=15000}={}){
 const dbg=contents&&contents.debugger;
 if(!dbg||typeof dbg.attach!==`function`||typeof dbg.sendCommand!==`function`||typeof dbg.on!==`function`)return{skipped:`no debugger`};
 let attached=false;
 try{
  if(typeof dbg.isAttached===`function`&&dbg.isAttached())return{skipped:`debugger busy`};
  dbg.attach(`1.3`);
  attached=true;
 }catch(error){return{skipped:String(error&&error.message||error).slice(0,100)}}
 const pending=new Map();
 const records=[];
 let identityCaptured=false;
 const onMessage=(event,method,params)=>{
  try{
   const id=String(params&&params.requestId||``);
   if(!id)return;
   if(method===`Network.requestWillBeSent`){
    const url=String(params.request&&params.request.url||``);
    const entry=pending.get(id);
    // Chromium keeps ONE requestId across a redirect chain, so the response delivered with this event
    // belongs to the hop being left, not to the URL that is now being asked for. Without this the
    // record pairs a Google URL with Zoom's edge headers, which is exactly what 2026-11-26 01:14:30
    // shipped: `accounts.google.com/o/oauth2/v2/auth status=302 server=cloudflare
    // x-zm-trackingid` - true of the request, false of the response, and a diagnosis waiting to be
    // believed. Close the hop first, then open the next one.
    if(entry&&entry.url&&entry.url!==url){
     const redirect=params.redirectResponse;
     if(redirect){
      entry.status=Number(redirect.status)||entry.status||0;
      entry.mimeType=String(redirect.mimeType||entry.mimeType||``).slice(0,40);
      if(redirect.headers){
       const evidence=serverEvidence(redirect.headers);
       entry.responseNames=evidence.names;
       entry.responsePicked=evidence.picked;
      }
     }
     if(entry.request||entry.status||entry.failed){
      pending.delete(id);
      records.push(documentHeaderRecord(entry));
      if(isGoogleAccountURL(String(entry.url)))identityCaptured=true;
     }
    }
    if(params.type!==`Document`||!(isZoomURL(url)||isGoogleAccountURL(url)))return;
    const next=pending.get(id)||{};
    next.url=url;
    next.method=String(params.request.method||``);
    pending.set(id,next);
   }else if(method===`Network.requestWillBeSentExtraInfo`){
    if(!pending.has(id))return;
    pending.get(id).request=headerEvidence(params.headers);
   }else if(method===`Network.responseReceived`){
    if(!pending.has(id))return;
    const response=params.response||{};
    const entry=pending.get(id);
    entry.status=Number(response.status)||0;
    entry.mimeType=String(response.mimeType||``).slice(0,40);
    entry.fromCache=Boolean(response.fromDiskCache||response.fromServiceWorker);
    // The 400 on /signin arrived with responseHeaderNames:[] and no server evidence at all, because
    // names were only ever read from Network.responseReceivedExtraInfo - which Chromium does not
    // have to send for a plain document. responseReceived carries the same headers, so read them
    // here too and let ExtraInfo (the one that also has blockedReasons) overwrite.
    if(!entry.responseNames&&response.headers){
     const evidence=serverEvidence(response.headers);
     entry.responseNames=evidence.names;
     entry.responsePicked=evidence.picked;
    }
   }else if(method===`Network.responseReceivedExtraInfo`){
    if(!pending.has(id))return;
    const evidence=serverEvidence(params.headers);
    const entry=pending.get(id);
    entry.responseNames=evidence.names;
    entry.responsePicked=evidence.picked;
    if(!entry.status)entry.status=Number(params.statusCode)||0;
    entry.blocked=Array.isArray(params.blockedReasons)?params.blockedReasons:[];
   }else if(method===`Network.loadingFailed`){
    if(!pending.has(id))return;
    const entry=pending.get(id);
    entry.failed=String(params.errorText||``).slice(0,40);
    if(params.blocked)entry.blocked=[`blocked`];
   }else return;
   const entry=pending.get(id);
   if(entry&&entry.url&&entry.request&&(entry.status||entry.failed)){
    pending.delete(id);
    records.push(documentHeaderRecord(entry));
    if(isGoogleAccountURL(String(entry.url)))identityCaptured=true;
   }
  }catch{}
 };
 dbg.on('message',onMessage);
 try{await dbg.sendCommand('Network.enable')}catch(error){
  runtime.log(`haituo: Zoom pane header capture enable failed `+String(error&&error.message||error).slice(0,60));
 }
 // Poll instead of sleeping. The identity hop is the leg worth reading - it is the one Google
 // grades - but the browserinfo body evidence also wants this debugger, so the capture keeps the
 // identity host only until it has one identity document, or eight seconds, whichever comes first.
 const stopAt=Date.now()+Math.max(0,Number(waitMs)||0);
 let identitySince=0;
 while(Date.now()<stopAt){
  await new Promise(r=>setTimeout(r,500));
  if(contents.isDestroyed&&contents.isDestroyed())break;
  let nowURL=``;
  try{nowURL=String(contents.getURL?.()||``)}catch{}
  if(!nowURL||!(isGoogleAccountURL(nowURL)||isIdentityURL(nowURL)))continue;
  if(identityCaptured)break;
  if(!identitySince)identitySince=Date.now();
  else if(Date.now()-identitySince>8000)break;
 }
 for(const entry of pending.values())if(entry.url&&entry.request)records.push(documentHeaderRecord(entry));
 pending.clear();
 try{dbg.removeListener('message',onMessage)}catch{}
 try{await dbg.sendCommand('Network.disable')}catch{}
 if(attached)try{await dbg.detach()}catch{}
 return {captured:records.length,records};
}

function armDocumentCapture(contents,waitMs=15000){
 if(!contents||contents.isDestroyed?.())return false;
 const now=Date.now();
 if(now-Number(contents.haituoCaptureAt||0)<20000)return false;
 contents.haituoCaptureAt=now;
 captureZoomDocumentHeaders(contents,{waitMs}).then(result=>{
  if(result&&result.skipped&&contents.debugger)runtime.log(`haituo: Zoom pane header capture skipped `+String(result.skipped).slice(0,60));
 }).catch(()=>{});
 return true;
}
module.exports.headerEvidence=headerEvidence;
module.exports.serverEvidence=serverEvidence;
module.exports.documentHeaderRecord=documentHeaderRecord;
module.exports.captureZoomDocumentHeaders=captureZoomDocumentHeaders;
module.exports.armDocumentCapture=armDocumentCapture;
async function captureGoogleVerdict(contents,{waitMs=9000}={}){
 const dbg=contents.debugger;
 if(!dbg||typeof dbg.attach!==`function`||typeof dbg.sendCommand!==`function`)return{skipped:`no debugger`};
 let attached=false;
 try{if(dbg.isAttached())return{skipped:`debugger busy`};dbg.attach(`1.3`);attached=true}catch(error){return{skipped:String(error?.message||error).slice(0,120)}}
 const hits=[];const requests=new Map();
 const onSent=p=>{const u=p?.request?.url||``;if(!/AccountsSignInUi|signin\/oauth|\/restart/.test(u))return;
  const h=p.request.headers||{};requests.set(p.requestId,{url:u.slice(0,160),ua:h[`User-Agent`]||null,secChUA:h[`sec-ch-ua`]||null,
   secChUAPlatform:h[`sec-ch-ua-platform`]||null,secChUAMobile:h[`sec-ch-ua-mobile`]||null,acceptLanguage:h[`Accept-Language`]||null,
   referer:h[`Referer`]||h[`referer`]||null,secFetchMode:h[`Sec-Fetch-Mode`]||null})};
 const onResponse=async p=>{
  const u=p?.response?.url||``;
  if(!/browserinfo|batchexecute/.test(u))return;
  const hit=Object.assign({status:p.response.status,body:null},requests.get(p.requestId)||{url:u.slice(0,160)});
  try{const b=await dbg.sendCommand(`Network.getResponseBody`,{requestId:p.requestId});
   hit.body=String(b.body||``).slice(0,900);if(b.base64Encoded)hit.body=`[base64 `+hit.body.length+`]`}
  catch(error){hit.bodyError=String(error?.message||error).slice(0,100)}
  hits.push(hit)};
 dbg.on(`message`,(event,method,params)=>{if(method===`Network.requestWillBeSent`)onSent(params);else if(method===`Network.responseReceived`)onResponse(params)});
 try{await dbg.sendCommand(`Network.enable`,{maxTotalBufferSize:5242880,maxResourceBufferSize:1048576})}catch(error){hits.push({enableError:String(error?.message||error).slice(0,100)})}
 await new Promise(resolve=>setTimeout(resolve,waitMs));
 try{dbg.removeAllListeners(`message`)}catch{}
 if(attached)try{dbg.detach()}catch{}
 return{hits:hits.slice(-6),requestCount:requests.size};
}
async function captureIdentityEvidence(contents,reason,extra){
 if(!contents||contents.isDestroyed?.())return null;
 bindRequestTrail(runtime.session||contents.session||null);
 const url=contents.getURL();
 const record={at:new Date().toISOString(),reason:reason||`did-navigate`,url:url.slice(0,240),
  pageURL:authPageURL(url),runtime:{electron:process.versions.electron,chrome:process.versions.chrome,node:process.versions.node},
  webContentsUserAgent:null,sessionUserAgent:null,partition:null,proxy:null,resolvedProxy:null,
  fingerprint:null,bodyHead:null,blockedMarkers:[],hasEmailField:false,title:null};
 try{record.webContentsUserAgent=contents.getUserAgent();}catch{}
 // Whether the pane presented the Chrome-shaped UA or the runtime one on this page is the whole
 // difference between Google serving the form and serving the block, so record the policy too.
 try{record.uaPolicy=paneUAKind(url);}catch{}
 try{const s=contents.session;record.sessionUserAgent=s?String(s.getUserAgent()||` `):null;record.partition=s?String(s.partition||``):null;}catch{}
 try{const s=contents.session;record.proxy=s&&s.getProxy?JSON.stringify(s.getProxy()||null):null;}catch(error){record.proxy=String(error?.message||error).slice(0,80)}
 try{record.webPreferences=JSON.stringify(contents.getWebPreferences?contents.getWebPreferences():null);}catch(error){record.webPreferences=String(error?.message||error).slice(0,80)}
 // The Zoom pane lives in its own partition (main.js: fromPartition(r.partition ?? ``)), so
 // reading the proxy off defaultSession describes the translation traffic, not this page.
 try{const s=contents.session||runtime.session;record.resolvedProxy=s&&s.resolveProxy?await s.resolveProxy(url):null;}catch(error){record.resolvedProxy=String(error?.message||error)}
 try{record.defaultSessionProxy=runtime.session&&runtime.session.resolveProxy?await runtime.session.resolveProxy(url):null;}catch(error){record.defaultSessionProxy=String(error?.message||error)}
 try{record.title=await contents.executeJavaScript(`document.title`);}catch{}
 try{record.fingerprint=await contents.executeJavaScript(FINGERPRINT_JS);}catch(error){record.fingerprint={error:String(error?.message||error).slice(0,120)}}
 const text=String(await contents.executeJavaScript(`document.body?document.body.innerText.slice(0,4000):""`).catch(()=>``));
 record.bodyHead=text.replace(/\s+/g,` `).slice(0,300);
 record.blockedMarkers=BLOCK_MARKERS.filter(m=>text.includes(m));
 try{record.hasEmailField=await contents.executeJavaScript(`!!document.querySelector("input#identifierId,input[type=email]")`);}catch{}
 record.verdict=record.blockedMarkers.length?`blocked`:record.hasEmailField?`login-form`:`unknown`;
 Object.assign(record,extra||{});
 record.trail=trail.slice(-18);
 const major=value=>(String(value).match(/Chrome\/(\d+)/)||[])[1]||null;
 record.uaMismatch=record.sessionUserAgent&&record.webContentsUserAgent?{session:record.sessionUserAgent,
  page:record.webContentsUserAgent,sessionChrome:major(record.sessionUserAgent),pageChrome:major(record.webContentsUserAgent),
  differs:major(record.sessionUserAgent)!==major(record.webContentsUserAgent)}:null;
 try{record.proxySettings=runtime.session&&runtime.session.getProxy?await runtime.session.getProxy():null;}catch{}
 if(!contents.haituoVerdictCaptured){contents.haituoVerdictCaptured=true;
  try{record.googleVerdict=await captureGoogleVerdict(contents,{waitMs:9000})}catch(error){record.googleVerdict={error:String(error?.message||error).slice(0,120)}}
  runtime.log(`haituo: Zoom google verdict captured hits=`+(record.googleVerdict?.hits?.length??0)+(record.googleVerdict?.skipped?` skipped=`+record.googleVerdict.skipped:``));}
 try{
  const{app}=require(`electron`);
  const shot=nodePath.join(app.getPath(`userData`),`zoom-google-`+record.verdict+`-`+Date.now()+`.png`);
  fs.writeFileSync(shot,await contents.capturePage());
  record.screenshot=shot;
 }catch{record.screenshot=null}
 record.evidenceFile=writeDiagnostic(record);
 runtime.log(`haituo: Zoom identity evidence `+record.verdict+` markers=`+record.blockedMarkers.length+` chrome=`+record.runtime.chrome+` resolvedProxy=`+String(record.resolvedProxy).slice(0,60)+` file=`+(record.evidenceFile||`unwritable`));
 return record;
}
function watchIdentitySurface(contents,{log}={}){
 if(!contents||typeof contents.on!==`function`)return;
 if(!log)log=runtime.log;
 let pending=null;
 const onNavigate=(event,url)=>{pending=isGoogleAccountURL(url)?String(url):null;
  const href=String(url||``);
  if(/accounts\.(google|youtube)\.com\/(o\/oauth2\/auth|v3\/signin\/oauth)/.test(href)&&/[?&]client_id=/.test(href))contents.haituoAuthorizeURL=href;}
 // Google answers Zoom's authorize request with a server side 302, so will-navigate
 // and did-navigate only ever report /v3/signin/identifier, and that URL carries no
 // redirect_uri, scope or state. Only the redirect event sees the full authorize URL,
 // which is what a retry has to re-request.
 const onRedirect=(event,url)=>{
  const href=String(url||``);
  if(/accounts\.(google|youtube)\.com\/(o\/oauth2\/auth|v3\/signin\/oauth)/.test(href)&&/[?&]client_id=/.test(href)){
   contents.haituoAuthorizeURL=href;
   log(`haituo: Zoom authorize URL captured for retry (`+href.length+` chars)`);}
  else if(isGoogleAccountURL(href))pending=href;
 };
 const onLoaded=async()=>{
  const wanted=pending;
  pending=null;
  if(!wanted||!isGoogleAccountURL(contents.getURL()))return;
  try{
   const record=await captureIdentityEvidence(contents,`identity page loaded`);
   log&&log(`haituo: Zoom identity page left open for testing: `+record.verdict+` `+authPageURL(wanted));
   if(contents.haituoGuardActive)return;
   contents.haituoGuardActive=true;
   guardIdentityUntilForm(contents,{log}).finally(()=>{contents.haituoGuardActive=false});
  }
  catch(error){log&&log(`haituo: Zoom identity evidence failed: `+String(error?.message||error));}
 };
 contents.on(`will-navigate`,onNavigate);
 contents.on(`did-navigate`,onNavigate);
 contents.on(`did-redirect-navigation`,onRedirect);
 contents.on(`did-finish-load`,onLoaded);
 contents.once(`destroyed`,()=>{contents.removeListener(`will-navigate`,onNavigate);contents.removeListener(`did-navigate`,onNavigate);contents.removeListener(`did-redirect-navigation`,onRedirect);contents.removeListener(`did-finish-load`,onLoaded)});
}
// Google serves the login form first and only swaps the rendered page for the
// "此浏览器或应用可能不安全" card afterwards, without navigating. A single capture
// at load time therefore reads login-form while the user is looking at the block,
// so the page is polled until the verdict flips.
const STATE_JS=`(()=>{const text=document.body?document.body.innerText:"";const card=document.querySelector("[data-error-code]");const params=new URLSearchParams(location.search);return{text:text.slice(0,3000),email:!!document.querySelector("input#identifierId,input[type=email]"),errorCode:card?card.getAttribute("data-error-code"):null,urlError:params.get("error")||null,title:document.title}})()`;
const TRAIL_LIMIT=40;
const trail=[];
let trailBoundSession=null;
function bindRequestTrail(session){
 if(!session||session===trailBoundSession||!session.webRequest?.onCompleted)return;
 trailBoundSession=session;
 session.webRequest.onCompleted(details=>{
  if(!/accounts\.google\.com|accounts\.youtube\.com|oauth2\.googleapis\.com|zoom\.us/.test(String(details.url)))return;
  trail.push({at:Date.now(),status:details.statusCode,resourceType:details.resourceType||null,ip:details.ip||null,url:String(details.url).slice(0,180)});
  if(trail.length>TRAIL_LIMIT)trail.shift();
 });
}
async function readIdentityState(contents){
 const raw=await contents.executeJavaScript(STATE_JS).catch(()=>null);
 if(!raw)return{verdict:`unreadable`,email:null,errorCode:null,text:``,title:null,urlError:null};
 const markers=BLOCK_MARKERS.filter(m=>String(raw.text||``).includes(m));
 return{verdict:markers.length?`blocked`:raw.email?`login-form`:`unknown`,blockedMarkers:markers,email:raw.email,
  errorCode:raw.errorCode||raw.urlError||null,title:raw.title,text:raw.text.replace(/\s+/g,` `).slice(0,300)};
}
async function pollIdentityPage(contents,{log=int=>runtime.log(int),intervalMs=1500,maxMs=120000,formSettleMs=0}={}){
 if(contents.isDestroyed?.())return{stopped:`destroyed`};
 bindRequestTrail(runtime.session||contents.session||null);
 const startedAt=Date.now();
 let last=null,recorded=null,formSeenAt=null;
 return await new Promise(resolve=>{
  const timer=setInterval(async()=>{
   let state=null;
   try{
    if(contents.isDestroyed?.()){clearInterval(timer);resolve({stopped:`destroyed`,recorded});return;}
    if(Date.now()-startedAt>maxMs){clearInterval(timer);log(`haituo: Zoom identity polling ended after `+maxMs+`ms last=`+last);resolve({stopped:`timeout`,recorded});return;}
    if(!isGoogleAccountURL(contents.getURL()))return;
    state=await readIdentityState(contents);
   }
   catch(error){clearInterval(timer);log(`haituo: Zoom identity polling failed: `+String(error?.message||error));resolve({stopped:`error`,recorded});return;}
   if(state.verdict===`login-form`){if(formSeenAt===null)formSeenAt=Date.now();
    if(formSettleMs&&Date.now()-formSeenAt>=formSettleMs){clearInterval(timer);resolve({stopped:`login-form-settled`,recorded});return;}}
   else formSeenAt=null;
   if(state.verdict===last)return;
   const previous=last;
   last=state.verdict;
   log(`haituo: Zoom identity page state `+(previous||`none`)+` -> `+state.verdict+` errorCode=`+(state.errorCode||`-`));
   if(state.verdict===`blocked`&&!recorded){
    recorded=await captureIdentityEvidence(contents,`polled block after `+(previous||`unknown`),{state});
    log(`haituo: Zoom identity block recorded: markers=`+state.blockedMarkers.join(`,`)+` errorCode=`+(state.errorCode||`-`)+` screenshot=`+(recorded.screenshot||`none`));
    clearInterval(timer);
    resolve({stopped:`blocked-recorded`,recorded});
   }
  },intervalMs);
 });
}
module.exports.readIdentityState=readIdentityState;
module.exports.pollIdentityPage=pollIdentityPage;
// Measured on one machine with one egress IP: an identical arm can hold the login
// form for 92s and then, minutes later, get the card in 22s. The verdict is a
// server side risk decision, so re-requesting the authorize URL is what actually
// changes the outcome - a rejected attempt is retried until Google serves the form.
async function guardIdentityUntilForm(contents,{log=int=>runtime.log(int),tries=3,backoffMs=4000,intervalMs=1500,pollMs=45000,formSettleMs=9000}={}){
 const authorize=contents.haituoAuthorizeURL||null;
 let outcome=await pollIdentityPage(contents,{log,intervalMs,maxMs:pollMs,formSettleMs});
 for(let attempt=1;attempt<=tries;attempt++){
  if(outcome.stopped!==`blocked-recorded`)break;
  if(contents.isDestroyed?.()||contents.haituoZoomGuest===false)break;
  if(!authorize){log(`haituo: Zoom identity blocked and no authorize URL was captured, nothing to re-request`);break;}
  log(`haituo: Zoom identity blocked - re-requesting the Zoom authorize URL (`+attempt+`/`+tries+`)`);
  await new Promise(resolve=>setTimeout(resolve,backoffMs*attempt));
  if(contents.isDestroyed?.())break;
  try{await contents.loadURL(authorize)}
  catch(error){log(`haituo: Zoom identity re-request failed: `+String(error?.message||error));break;}
  outcome=await pollIdentityPage(contents,{log,intervalMs,maxMs:pollMs,formSettleMs});
 }
 if(outcome.stopped===`blocked-recorded`){
  // fix196: four header arms proved the shape of the request is not what Google grades. The card now
  // triggers a browser swap instead of one more re-request: a real Chrome window, the user's own login,
  // and the zoom.us session carried back into this pane.
  log(`haituo: Zoom identity still blocked after `+tries+` re-requests - swapping the browser (fix196)`);
  try{
   const handoff=await handoffToChrome(contents,{reason:`identity-blocked`,authorizeUrl:authorize,log});
   outcome.handoff={verdict:handoff.verdict,chromeFound:handoff.chromeFound,injected:handoff.injected,
    loginCompleted:handoff.loginCompleted,paneURL:handoff.paneURL||null,paneLeftSignin:handoff.paneLeftSignin};
  }catch(error){outcome.handoffError=String(error&&error.message||error).slice(0,160)}
 }
 return outcome;
}
module.exports.guardIdentityUntilForm=guardIdentityUntilForm;
module.exports.STATE_JS=STATE_JS;
module.exports.isGoogleAccountURL=isGoogleAccountURL;
module.exports.captureIdentityEvidence=captureIdentityEvidence;
module.exports.captureGoogleVerdict=captureGoogleVerdict;
module.exports.watchIdentitySurface=watchIdentitySurface;

// Haituo's own render-process-gone handler answers a discarded pane renderer with
// a modal plus app.exit(1), so one reclaimed Zoom pane quits every other tab. A
// Zoom surface is reloaded in place instead, and repeated exits are swallowed
// rather than allowed to kill the app.
const GONE_LIMIT=3;
const GONE_WINDOW_MS=60000;
const goneAttempts=new WeakMap();
function isHaituoZoomSurface(contents){
 try{
  if(!contents||contents.isDestroyed?.())return false;
  if(contents.haituoZoomGuest===true)return true;
  const url=String(contents.getURL()||``);
  return isZoomURL(url)||isIdentityURL(url)||isGoogleAccountURL(url);
 }catch{return false}
}
function recoverGuest(contents,details,{log=int=>runtime.log(int)}={}){
 if(!isHaituoZoomSurface(contents))return false;
 const reason=String(details?.reason||`unknown`);
 const now=Date.now();
 const attempts=(goneAttempts.get(contents)||[]).filter(at=>now-at<GONE_WINDOW_MS);
 attempts.push(now);
 goneAttempts.set(contents,attempts);
 if(attempts.length>GONE_LIMIT){
  log(`haituo: Zoom pane renderer exited `+attempts.length+` times in a minute (`+reason+`), leaving the pane blank instead of quitting Haituo`);
  return true;
 }
 log(`haituo: Zoom pane renderer exited (`+reason+` code `+details?.exitCode+`), reloading pane attempt `+attempts.length);
 try{contents.reload()}catch(error){log(`haituo: Zoom pane reload failed: `+String(error?.message||error))}
 return true;
}
module.exports.recoverGuest=recoverGuest;
module.exports.isHaituoZoomSurface=isHaituoZoomSurface;

function installNavigation(contents,{openExternal,log=()=>{}}={}){
 noteZoomContents(contents);
 watchIdentitySurface(contents,{log});
 const markZoom=()=>{try{const u=String(contents.getURL()||``);if(isZoomURL(u)||isIdentityURL(u)||isGoogleAccountURL(u))contents.haituoZoomGuest=true}catch{}};
 markZoom();
 // The identity handoff is a chain of server side redirects, so the UA has to follow every
 // step of it, and did-start-navigation is the only event that also fires for those redirects.
 // Measured on the live return leg (2026-11-25 05:12:26, records 40/41 of the diagnostic file):
 // https://zoom.us/google_oauth_signin left with the Chrome claim and 370ms later
 // https://zoom.us/signin left with `…Chrome/152.0.7977.65 Electron/44.1.0 Safari/537.36` and Zoom
 // answered 400 Bad Request. So the leak was not a race we could not win - it was our own pin
 // answering an event that was not the main frame's current navigation (the superseded identity
 // document committing after the redirect had already been built, or a subframe of it).
 // One rule now: only the newest nominated main-frame target may change the claim. will-navigate and
 // will-redirect are the nominations - they are the events that arrive before the request is built,
 // so they are the only ones that can still shape it. A did-* event for anything else either keeps
 // the claim the same (harmless) or is the leg that already lost, and gets recorded instead of run.
 // Every claim-changing decision is written as `ua-pin` so the next burst says which event drove it.
 let nominatedUrl=String(contents.getURL?.()||``);
 function pinMainFrame(target,isMainFrame,authoritative){
  if(isMainFrame===false)return;
  const url=String(target||``);
  if(!url)return;
  let committed=``;
  try{committed=String(contents.getURL?.()||``)}catch{return}
  const wanted=paneUAKind(url);
  const newest=paneUAKind(nominatedUrl);
  if(!authoritative&&wanted&&newest&&wanted!==newest&&url!==nominatedUrl&&url!==committed){
   notePaneEvent(contents,`ua-pin-suppressed`,url,{newest:trimURL(nominatedUrl),committed:trimURL(committed),
    wantedKind:wanted,currentKind:contents.haituoPaneUAKind||null});
   return;
  }
  if(authoritative)nominatedUrl=url;
  else if(url===committed||url===nominatedUrl)nominatedUrl=url;
  const before=contents.haituoPaneUAKind||null;
  const kind=pinPaneUserAgent(contents,url,{log});
  if(kind&&kind!==before)writeDiagnostic({kind:`ua-pin`,at:new Date().toISOString(),
    via:authoritative?`will`:`did`,host:(()=>{try{return new URL(url).hostname.toLowerCase()}catch{return`?`}})(),
    from:before,to:contents.haituoPaneUAKind||null,url:trimURL(url)});
 }
 contents.on('did-start-navigation',(event,url,isInPlace,isMainFrame)=>pinMainFrame(url,isMainFrame,false));
 contents.on('did-navigate',(...args)=>{markZoom();pinMainFrame(args[1],true,false)});
 contents.on('did-navigate-in-page',(event,url,isMainFrame)=>pinMainFrame(url,isMainFrame,false));
 pinMainFrame(String(contents.getURL?.()||``),true,true);
 const guard=(event,url)=>{
  // will-navigate/will-redirect fire before the request is built, which is the only place the
  // first OAuth hop can still be caught: measured at the request layer, pinning on
  // did-start-navigation alone let accounts.google.com/o/oauth2/v2/auth leave with the fake
  // Chrome UA and only took effect from the identifier document onwards.
  pinMainFrame(url,true,true);
  if(isZoomURL(url)){contents.haituoZoomGuest=true;armDocumentCapture(contents);return;}
  if(isGoogleAccountURL(url)){
   // The identity leg is the one Google grades, and it is the leg that has never been read on the
   // wire: capture it before the page is judged, then hand the debugger back.
   armDocumentCapture(contents,20000);
   log('haituo: Zoom identity navigation left in place for evidence: '+authPageURL(url));
   return;
  }
  event.preventDefault();
  // Measured on the user's desktop 2026-11-25: a Google Ads conversion pixel
  // (9513928.fls.doubleclick.net/activityi, tagged from /zh-cn/signin) reached this line inside
  // eight seconds of a real click, and the gesture-fresh hand-off below handed it to
  // shell.openExternal - which popped a blank Chrome window on his desktop. A tracker is not a
  // link, so a non-Zoom, non-identity target is now recorded and dropped. The deliberate
  // "用系统浏览器登录" dialog still uses openExternal.
  notePaneEvent(contents,`navigation-blocked`,url);
 };
 contents.on('will-navigate',guard);contents.on('will-redirect',guard);
 contents.on('did-frame-navigate',(event,url,httpResponseCode,httpStatusText,isMainFrame)=>{
  // The 400 Bad Request screen was Zoom's own document, so nothing in the identity path ever
  // saw it. This is the only place the main frame's HTTP status is available. Every zoom document
  // is recorded, not only the failing ones: a retry that produced 200 and a retry that never ran
  // were indistinguishable on disk in fix186.
  if(!isMainFrame||!isZoomURL(String(url||``)))return;
  const status=Number(httpResponseCode)||0;
  if(status>=400){
   notePaneEvent(contents,`main-frame-status`,url,{status,statusText:String(httpStatusText||``).slice(0,60),
    afterPrune:Date.now()-Number(contents.haituoJarPruned||0)<120000});
   recoverZoomRequest(contents,url,status);
   return;
  }
  if(status>=200)notePaneEvent(contents,`main-frame-nav`,url,{status,statusText:String(httpStatusText||``).slice(0,60),
   afterPrune:Date.now()-Number(contents.haituoJarPruned||0)<120000});
 });
 contents.on('did-fail-load',(event,errorCode,errorDescription,validatedURL,isMainFrame)=>{
  if(isMainFrame)notePaneEvent(contents,`main-frame-fail`,validatedURL,{errorCode:Number(errorCode),errorDescription:String(errorDescription||``).slice(0,60)});
 });
 contents.on('did-create-window',child=>{child.haituoLastGestureAt=Date.now();installNavigation(child,{openExternal,log})});
 contents.once('destroyed',()=>{contents.removeListener('will-navigate',guard);contents.removeListener('will-redirect',guard)});
}
module.exports.installNavigation=installNavigation;
module.exports.isIdentityURL=isIdentityURL;
module.exports.authPageURL=authPageURL;
module.exports.bindRuntime=bindRuntime;
module.exports.notifyIdentityUnsupported=notifyIdentityUnsupported;
module.exports.focusZoomEmail=focusZoomEmail;

function browserUserAgent(chrome=process.versions.chrome,platform=process.platform){
 if(!/^\d+(?:\.\d+){1,3}$/.test(String(chrome)))throw Error('Invalid Chromium runtime version');
 const os=platform==='win32'?'Windows NT 10.0; Win64; x64':platform==='darwin'?'Macintosh; Intel Mac OS X 10_15_7':'X11; Linux x86_64';
 return 'Mozilla/5.0 ('+os+') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/'+chrome+' Safari/537.36';
}
module.exports.browserUserAgent=browserUserAgent;
// fix195: what a real Chrome puts on the wire for the very URL this pane was blocked on. Measured on
// this machine 2026-11-26 09:41, Chrome 158.0.8127.88, a dedicated profile, one top-level navigation to
// accounts.google.com/v3/signin/identifier, read out of Chrome's own request through its debugging port
// (fix195/chrome-headers-ab.json - names and value lengths only, never a value):
//   user-agent  "…Chrome/158.0.0.0 Safari/537.36" (111 chars - the fourth part is FROZEN)
//   sec-ch-ua   "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158" (65)
//   sec-ch-ua-full-version "158.0.8127.88" (15) - the real version travels only in the hints
//   plus -platform "Windows" (9), -platform-version "15.0.0" (8), -arch "x86" (5), -bitness "64" (4),
//   -model "" (2), -form-factors "Desktop" (9), -mobile ?0 (2), -wow64 ?0 (2), -full-version-list (91)
// The same request from this pane, captured fifteen minutes earlier by our own recorder: 15 header names,
// not one of them a sec-ch-ua, and a user-agent carrying the FULL version 152.0.7977.65.
// So the difference Google grades is not which brand the string names - it is that a released Chrome
// freezes the fourth part and sends the hint set, while this pane sends neither. There is no
// brand-signed header to copy, which is why this is fixable in the pane instead of by shipping another
// browser. Every value below is derived from this kernel's own version, not pasted from the capture.
function chromePlatformVersion(platform,release){
 const parts=String(release||'').split('.');
 if(platform==='win32')return'15.0.0';
 // Measured on Windows only. On macOS Chrome reports the marketing version, which the kernel does not
 // expose, so it is derived from the Darwin major (23 -> 14, 24 -> 15); on Linux it is the kernel.
 if(platform==='darwin'){const major=Number(parts[0]);return major>=23?(major-9)+'.0.0':'13.0.0'}
 return [parts[0]||'6',parts[1]||'0',String(parts[2]||'0').replace(/\D.*$/,'')].join('.');
}
function chromeWireHeaders(chrome=process.versions.chrome,platform=process.platform,release){
 const full=String(chrome||'');
 const major=/^(\d+)/.exec(full);
 if(!major)throw Error('Invalid Chromium runtime version');
 if(release===undefined)release=require(`node:os`).release();
 const platformName=platform==='win32'?'Windows':platform==='darwin'?'macOS':'Linux';
 const hints={
  'user-agent':browserUserAgent(major[1]+`.0.0.0`,platform),
  'sec-ch-ua':`"Chromium";v="`+major[1]+`", "Not.A/Brand";v="24", "Google Chrome";v="`+major[1]+`"`,
  'sec-ch-ua-mobile':`?0`,
  'sec-ch-ua-platform':`"`+platformName+`"`,
  'sec-ch-ua-arch':`"x86"`,
  'sec-ch-ua-bitness':`"64"`,
  'sec-ch-ua-model':`""`,
  'sec-ch-ua-platform-version':`"`+chromePlatformVersion(platform,release)+`"`,
  'sec-ch-ua-full-version':`"`+full+`"`,
  'sec-ch-ua-full-version-list':`"Chromium";v="`+full+`", "Not.A/Brand";v="24.0.0.0", "Google Chrome";v="`+full+`"`,
  'sec-ch-ua-form-factors':`"Desktop"`,
  'sec-ch-ua-wow64':`?0`};
 if(platform==='darwin')hints['sec-ch-ua-arch']=`"arm"`;
 return hints;
}
const zoomContentsIds=new Set();
function noteZoomContents(contents){try{if(contents&&typeof contents.id===`number`)zoomContentsIds.add(contents.id)}catch{}}
// One handler, one constant header set, applied to the Zoom pane's requests and to nothing else. The
// app's WhatsApp branch registers its own onBeforeSendHeaders on the same default session when a
// WhatsApp pane is created, and Electron keeps only one handler per session event, so two rules matter:
// every request that is not the Zoom pane is passed through untouched, and the set never changes
// mid-chain, because a redirect chain is built with the headers in effect when it starts.
function installWireHeaders(session,{isZoomRequest,log=int=>runtime.log(int)}={}){
 const wr=session&&session.webRequest;
 if(!wr||typeof wr.onBeforeSendHeaders!==`function`)return false;
 let wanted;
 try{wanted=chromeWireHeaders()}catch(error){log(`haituo: Zoom wire headers unavailable `+String(error&&error.message||error).slice(0,80));return false}
 try{
  wr.onBeforeSendHeaders((details,callback)=>{
   const headers=details&&details.requestHeaders||{};
   try{
    if(typeof isZoomRequest===`function`&&!isZoomRequest(details))return callback({requestHeaders:headers});
    const merged={};
    for(const pair of Object.entries(headers)){
     if(!Object.prototype.hasOwnProperty.call(wanted,String(pair[0]).toLowerCase()))merged[pair[0]]=pair[1];
    }
    for(const pair of Object.entries(wanted))merged[pair[0]]=pair[1];
    callback({requestHeaders:merged});
   }catch(error){log(`haituo: Zoom wire header merge failed `+String(error&&error.message||error).slice(0,80));callback({requestHeaders:headers})}
  });
  return true;
 }catch(error){log(`haituo: Zoom wire header handler failed `+String(error&&error.message||error).slice(0,80));return false}
}
module.exports.chromeWireHeaders=chromeWireHeaders;
module.exports.chromePlatformVersion=chromePlatformVersion;
module.exports.installWireHeaders=installWireHeaders;
module.exports.noteZoomContents=noteZoomContents;
module.exports.zoomContentsIds=zoomContentsIds;
function runtimeUserAgent(chrome=process.versions.chrome,electron=process.versions.electron,platform=process.platform){
 let base;
 try{const{app}=require(`electron`);const ua=String(app&&app.userAgentFallback||``);base=/Electron\/\d/.test(ua)?ua:null}catch{base=null}
 if(base)return base;
 const os=platform==='win32'?'Windows NT 10.0; Win64; x64':platform==='darwin'?'Macintosh; Intel Mac OS X 10_15_7':'X11; Linux x86_64';
 return 'Mozilla/5.0 ('+os+') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/'+chrome+' Electron/'+electron+' Safari/537.36';
}
function paneUAKind(url){
 try{
  const u=new URL(String(url||``));
  if(u.protocol!==`https:`||u.username||u.password)return null;
  // fix193: the pane presents no wire claim on any host, so nothing here is classified. The URL is
  // still parsed because the callers use this as "is this a hand-off host at all", and a credential
  // in a URL is never one.
  // Two measurements retire the two claims that used to be here. fix183's per-URL flip, one click at
  // 2026-11-26 01:05:15:
  //   .670 zoom.us/google_oauth_signin            leaves as Chrome, net::ERR_ABORTED (the 302 to Google)
  //   .674 ua-pin via=will  chrome->runtime       accounts.google.com/o/oauth2/v2/auth
  //   .683 ua-pin via=did   runtime->chrome       zoom.us/signin            (9ms later: Google was
  //                                               already handing the browser back)
  //   16.040 zoom.us/signin                       leaves as `…Chrome/152.0.7977.65 Electron/44.1.0
  //                                               Safari/537.36`, HTTP 400, uaWireRace=true
  // So the pin won the race - and the request still carried the kernel string, 357ms after the pane
  // was pinned back to Chrome. A redirect chain is built with ONE wire user agent: the one in effect
  // when the chain starts. Flipping it mid-chain cannot be undone by any later event, and Zoom's
  // return leg then presents a different browser than the session it opened with, which is exactly
  // the 400 that reproduced every single time. fix191's monotonic pin stays as hygiene, but the only
  // real fix is to stop flipping: the pane now keeps one claim for the whole hand-off.
  // What justified the flip was measured before fix190 made the claim self-consistent, and fix192
  // shipped the coherent arm to find out what Google does with it. Measured 2026-11-26 01:14, one
  // click, one transaction, one claim end to end:
  //   .703 the authorize request leaves under the Chrome claim and Google 302s to the identifier page
  //   31.017 accounts.google.com/v3/signin/identifier 302, server=GSE
  //   44     verdict=login-form on /v3/signin/identifier, ua=chrome, proxy=DIRECT, chrome=152.0.7977.65
  //   46     verdict=blocked on /v3/signin/rejected, markers=2
  // Google served the account form for two seconds and then graded this browser unsafe - so the
  // constant Chrome claim is measured and rejected too, and the 400 it replaced was too.
  // Two arms now stand on measurements: a per-URL claim cannot survive one redirect chain (fix191's
  // trace), and one Chrome claim loses Google (fix192's trace). The reference product on this machine,
  // whose Zoom login through Google works, is measured doing neither: zero wire user agent writers
  // anywhere in its shipped archive (setUserAgent=0, userAgentFallback=0, --user-agent=0,
  // webRequest.onBeforeSendHeaders=0), a full Chrome identity in the PAGE world of its pane preload,
  // and an explicit no-spoof gate for accounts.google.com. The asymmetry is deliberate and lives one
  // layer deeper than the header: the wire stays the honest runtime string for the whole chain, and
  // only a Zoom frame is shown the Chrome identity - see haituo-zoom-preload.js, whose gate is now the
  // host rather than the wire claim. So this function claims nothing.
  return null;
 }catch{return null}
}
// The client-hints idea was measured and rejected rather than shipped: Electron 44 accepts a second
// argument to setUserAgent without complaining, but exposes no navigator.userAgentData in the page
// at all (three arms on this kernel: noOverride / stringOnly / withMetadata), so a header-only claim
// cannot be made coherent with the page layer - which is why the identity lives in the preload instead.
// Zoom's web client sniffs for a Chrome token, and the honest runtime string carries one
// (…Chrome/152.0.7977.65 Electron/44.1.0…); the fix173-era build shipped no wire writer at all and the
// pane did render zoom.us, which is the observation this posture is built on.
// Kept as the single place a wire claim would be written, because the alternative was measured and is
// worse: rewriting the header per URL cannot survive one redirect chain (see paneUAKind above). It is
// called from every navigation hook so that if a claim is ever reintroduced, it is applied where the
// request can still be caught - before the request is built - rather than after it has left.
// Never through session.webRequest.onBeforeSendHeaders: the WhatsApp branch registers that handler on
// fromPartition(partition ?? ``), which is the same defaultSession this pane gets, and Electron keeps
// only one handler per session event, so adding ours would silently disable WhatsApp's UA rewrite.
function pinPaneUserAgent(contents,url,{log=int=>runtime.log(int)}={}){
 const kind=paneUAKind(url);
 if(!kind||!contents||contents.isDestroyed?.())return kind;
 if(contents.haituoPaneUAKind===kind)return kind;
 const value=browserUserAgent();
 try{
  contents.setUserAgent(value);
  contents.haituoPaneUAKind=kind;
  contents.haituoPaneUA=value;
  log(`haituo: Zoom pane presents the Chrome-shaped user agent for the whole hand-off chain`);
 }catch(error){log(`haituo: Zoom pane user agent pin failed: `+String(error?.message||error))}
 return kind;
}
module.exports.runtimeUserAgent=runtimeUserAgent;
module.exports.paneUAKind=paneUAKind;
module.exports.pinPaneUserAgent=pinPaneUserAgent;
module.exports.oauthClientId=oauthClientId;
module.exports.createPkce=createPkce;
module.exports.buildAuthorizeUrl=buildAuthorizeUrl;
module.exports.listenForCallback=listenForCallback;
module.exports.fetchZoomProfile=fetchZoomProfile;
module.exports.redactZoomEmail=redactZoomEmail;
module.exports.startZoomLogin=startZoomLogin;
module.exports.requestZoomLogin=requestZoomLogin;
module.exports.getZoomSession=getZoomSession;

// ---- fix196: swap the browser that performs the login ----
// Four header arms are measured and lost (fix190..fix195). With the full hint set on every hop of the
// hand-off chain (2026-11-26 01:54:42: hints=11, uaWireFrozen=true on all three hops, one identical set)
// and the page layer answering the same string the wire carried (pageMatchesWireClaim=true), Google still
// served the account form at 01:54:55 and the "this browser or app may not be secure" card at 01:54:59
// (markers=2, resolvedProxy=DIRECT). The Chrome 158 installed on this same machine, same network, same
// account logs into Zoom through Google normally. The remaining variable is the browser binary, so this
// block stops arguing about what Haituo sends and changes who sends it: Haituo starts the real Chrome, the
// user logs in there once, the authenticated zoom.us cookies are read back over a loopback CDP socket,
// injected into the pane's own session, and the pane reloads. The pane stays the Zoom surface, so Haituo's
// translation IPC and the panel keep working - the browser swap is invisible after the one login.
//
// Secret policy, proven by a test rather than intended: a cookie value lives only in the memory of
// handoffToChrome and in the arguments of session.cookies.set. Every chrome-handoff record carries counts,
// names, domains, lengths, booleans and trimmed URLs. The suite plants a sentinel cookie value in a fake
// Chrome and fails if that string appears anywhere in what is written to disk or logged.
const childProcess=require('node:child_process');
const net=require('node:net');
const REG_CHROME_KEY=`HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe`;
const ZOOM_COOKIE_URLS=[`https://zoom.us/`,`https://www.zoom.us/`,`https://app.zoom.us/`];
const ZOOM_PANE_START=`https://zoom.us/meeting/login`;
/* fix199: the pane and the browser need different start urls. Measured on his machine with his own
   screenshot: the swapped Chrome opened https://zoom.us/meeting/login and Zoom answered its own
   "糟糕！页面未找到" 404 in a real browser, so there was no login button for him to click. The pane's own
   entry works inside Electron; a real Chrome has to be pointed at https://zoom.us/signin. */
const CHROME_START_URL=`https://zoom.us/signin`;
const CHROME_PORT_FIRST=9333,CHROME_PORT_LAST=9392,CHROME_PROFILE_SLOTS=8;
const MAX_CHROME_HANDOFFS=2;
const HANDOFF_MAX_MS=18e5,HANDOFF_POLL_MS=2000;
// Advertising and consent cookies appear on their own within a second of a blank Chrome window, so a
// cookie that shows up without one of these names is the signal that an identity was actually written.
const ANALYTICS_COOKIE=/^(?:__utm|_ga$|_gid$|_gat|_cb$|_gcl|_fbp|_ttp|_tt_|ttwid|mbox|s_cc|s_sq|_clck|_clsk|_uet|_hj|cf_|__cf|_zm_fingerprint|_zm_deviceid|optimizely|_gsdata|mp_|ajs_|hubspot|luckyorange|ruxit|sc_|mx_|visid|ide|nid|cs_)/i;
// Pages the user passes *through* on the way to a session. Landing on one of these says nothing yet.
const TRANSIENT_AUTH_PATH=/\/(meeting\/)?(signin|login|oauth|sso|dsso|waiting|consent|password|google_oauth_signin)(\/|$)/i;
const AUTHED_ZOOM_PATH=/app\.zoom\.us\/wc|zoom\.us\/(user|profile|dashboard|account|settings)(\/|$)/i;
const handoffInFlight=new WeakSet();
let handoffLive=0;
const lastHandoffResult=new WeakMap();
let handoffSlotCounter=0;
function hostOf(url){try{return new URL(String(url)).hostname.toLowerCase()}catch{return``}}
function pathOf(url){try{return String(new URL(String(url)).pathname)}catch{return``}}
function chromeExecutablePaths({platform=process.platform,env=process.env}={}){
	if(platform===`darwin`)return[`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,nodePath.join(env.HOME||``,`Applications/Google Chrome.app/Contents/MacOS/Google Chrome`)];
	if(platform!==`win32`)return[`/usr/bin/google-chrome`,`/usr/bin/google-chrome-stable`];
	const out=[env.PROGRAMFILES,env[`PROGRAMFILES(X86)`]].filter(Boolean).map(root=>nodePath.join(root,`Google`,`Chrome`,`Application`,`chrome.exe`));
	if(env.LOCALAPPDATA)out.push(nodePath.join(env.LOCALAPPDATA,`Google`,`Chrome`,`Application`,`chrome.exe`));
	return out;
}
function parseRegistryChromePath(stdout){
	const match=/REG_SZ\s+(.+?chrome\.exe)/i.exec(String(stdout||``));
	return match?match[1].replace(/"/g,``).trim():null;
}
function readRegistryChromePath({spawnSyncImpl=childProcess.spawnSync}={}){
	try{
		const result=spawnSyncImpl(`reg`,[`query`,REG_CHROME_KEY,`/ve`],{encoding:`utf8`,windowsHide:true,timeout:5000});
		if(Number(result.status)!==0)return null;
		return parseRegistryChromePath(result.stdout);
	}catch{return null}
}
function findChrome({platform=process.platform,env=process.env,exists,queryRegistry=readRegistryChromePath}={}){
	const stat=path=>{try{return fs.statSync(path).isFile()}catch{return false}};
	const test=exists||stat;
	const registry=platform===`win32`?queryRegistry({spawnSyncImpl:childProcess.spawnSync}):null;
	const candidates=[registry,...chromeExecutablePaths({platform,env})].filter(Boolean);
	for(const candidate of candidates)if(test(candidate))return{exe:candidate,source:registry&&candidate===registry?`registry`:`path`,tried:candidates.length};
	return null;
}
function chromeProfileDir({userData,slot=0}={}){return nodePath.join(String(userData),`zoom-chrome-`+Number(slot))}
// A dedicated user-data-dir is what makes this legal to do at all: Haituo never touches the profile his own
// Chrome keeps, and --remote-debugging-port is refused by Chrome 136+ against the *default* profile.
// AutomationControlled keeps navigator.webdriver false so the window does not announce itself as driven.
function chromeLaunchArgs({url,profileDir,port}={}){
	if(!url||!profileDir||!(Number(port)>0))throw Error('chrome launch needs url, profileDir and port');
	return[`--user-data-dir=`+profileDir,`--remote-debugging-port=`+port,`--new-window`,
		`--no-first-run`,`--no-default-browser-check`,`--no-service-autorun`,`--disable-sync`,
		`--disable-background-networking`,`--disable-component-update`,`--disable-component-extensions-with-background-pages`,
		`--disable-blink-features=AutomationControlled`,`--hide-crash-restore-bubble`,
		`--disable-features=Translate,MediaRouter,DialMediaRouteProvider,SigninIntercept,DesktopSignoutIntercept,SigninPromo`,
		`--window-size=1024,830`,`--window-position=140,110`,url];
}
function isFreePort(port,{netModule=net}={}){
	return new Promise(resolve=>{
		let settled=false;
		const done=value=>{if(!settled){settled=true;try{server.close()}catch{}resolve(value)}};
		const server=netModule.createServer();
		server.once(`error`,()=>done(false));
		server.listen(port,`127.0.0.1`,()=>done(true));
	});
}
async function pickDebugPort({first=CHROME_PORT_FIRST,last=CHROME_PORT_LAST,netModule=net}={}){
	for(let port=Number(first);port<=Number(last);port++)if(await isFreePort(port,{netModule}))return port;
	return 0;
}
function isZoomCookieDomain(domain){
	const value=String(domain||``).toLowerCase().replace(/^\./,``);
	return value===`zoom.us`||value.endsWith(`.zoom.us`);
}
function mapSameSite(value){
	const name=String(value||``).toLowerCase();
	if(name===`strict`)return`strict`;
	if(name===`lax`)return`lax`;
	if(name===`no_restriction`||name===`none`)return`no_restriction`;
	return null;
}
// Electron's cookies.set requires a url, so rebuild one from the cookie's own domain+path. Non-zoom
// cookies - above all the Google session that a human being just typed a password into - are refused here,
// and test 45 asserts that refusal.
function cookieSetDetails(cookie){
	const name=String(cookie&&cookie.name||``);
	if(!name||!isZoomCookieDomain(cookie&&cookie.domain))return null;
	const host=String(cookie.domain).toLowerCase().replace(/^\./,``);
	const path=String(cookie.path||`/`);
	const details={url:(cookie.secure?`https`:`http`)+`://`+host+(path.startsWith(`/`)?path:`/`+path),name,value:String(cookie.value||``),
		domain:String(cookie.domain),path,secure:!!cookie.secure,httpOnly:!!cookie.httpOnly};
	const expiry=Number(cookie.expires);
	if(expiry>0)details.expirationDate=Math.floor(expiry);
	const sameSite=mapSameSite(cookie.sameSite);
	if(sameSite)details.sameSite=sameSite;
	return details;
}
function zoomCookieSummary(cookies){
	const list=Array.isArray(cookies)?cookies:[];
	return{count:list.length,httpOnly:list.filter(c=>c&&c.httpOnly).length,secure:list.filter(c=>c&&c.secure).length,
		persistent:list.filter(c=>c&&Number(c.expires)>0).length,names:list.map(c=>String(c&&c.name||``)).sort(),
		domains:[...new Set(list.map(c=>String(c&&c.domain||``).toLowerCase()))].sort(),hostCount:list.filter(c=>!isZoomCookieDomain(c&&c.domain)).length};
}
function chromeLoginCompleted({targets=[],cookies=[],baseline=[]}={}){
	const key=c=>String(c&&c.name||``)+`|`+String(c&&c.domain||``).toLowerCase();
	const seen=new Set((baseline||[]).map(key));
	const fresh=(cookies||[]).filter(c=>isZoomCookieDomain(c&&c.domain)&&!seen.has(key(c))&&!ANALYTICS_COOKIE.test(String(c&&c.name||``)));
	const pages=(targets||[]).filter(t=>t&&t.type===`page`&&/zoom\.us$/.test(hostOf(t.url)));
	const settled=pages.filter(t=>!TRANSIENT_AUTH_PATH.test(pathOf(t.url)));
	const authed=pages.some(t=>AUTHED_ZOOM_PATH.test(String(t.url||``)));
	const sessionCookie=fresh.filter(c=>c.httpOnly);
	return{done:sessionCookie.length>0&&(authed||settled.length>0),sessionCookieCount:sessionCookie.length,
		freshNames:fresh.map(c=>String(c&&c.name||``)).sort(),freshCount:fresh.length,authed,
		settledURL:settled.length?trimURL(settled[settled.length-1].url):null,
		pageCount:pages.length,transientURL:pages.length?trimURL(pages[pages.length-1].url):null};
}
function connectWebSocket(url,{WebSocketImpl=globalThis.WebSocket}={}){
	return new Promise((resolve,reject)=>{
		if(typeof WebSocketImpl!==`function`)return reject(Error('this runtime has no global WebSocket'));
		let ws=null;
		try{ws=new WebSocketImpl(url)}catch(error){return reject(Error(String(error&&error.message||error).slice(0,120)))}
		const queued=[];
		let handler=null;
		const api={send(text){if(ws.readyState===1)ws.send(text);else queued.push(text)},
			onMessage(fn){handler=fn;if(fn)queued.splice(0).forEach(msg=>handler&&handler(msg))},
			close(){try{ws.close()}catch{}}};
		ws.onopen=()=>{queued.splice(0).forEach(text=>{try{ws.send(text)}catch{}});resolve(api)};
		ws.onerror=event=>reject(Error(String(event&&event.message||`websocket error`).slice(0,120)));
		ws.onmessage=event=>{let msg=null;try{msg=JSON.parse(String(event&&event.data))}catch{return}handler&&handler(msg)};
	});
}
function createCdpClient({transport}={}){
	let nextId=0;
	const waits=new Map();
	const listeners=[];
	transport.onMessage(msg=>{
		if(msg&&msg.id&&waits.has(msg.id)){
			const pending=waits.get(msg.id);
			waits.delete(msg.id);
			if(msg.error)pending.reject(Error(String(msg.error.message||JSON.stringify(msg.error)).slice(0,160)));
			else pending.resolve(msg.result||{});
			return;
		}
		if(msg&&msg.method)listeners.forEach(fn=>{try{fn(msg)}catch{}});
	});
	return{
		send(method,params,sessionId){
			return new Promise((resolve,reject)=>{
				const id=++nextId;
				waits.set(id,{resolve,reject});
				transport.send(JSON.stringify(sessionId?{id,method,params,sessionId}:{id,method,params}));
			});
		},
		on(fn){listeners.push(fn)},
		close(){transport.close()}
	};
}
function killChromeTree(pid,{platform=process.platform,spawnImpl=childProcess.spawn}={}){
	if(!(Number(pid)>0))return false;
	try{
		if(platform===`win32`)spawnImpl(`taskkill`,[`/PID`,String(pid),`/T`,`/F`],{stdio:`ignore`,windowsHide:true});
		else process.kill(Number(pid),`SIGKILL`);
		return true;
	}catch{return false}
}
async function fetchJson(url,{fetchImpl=globalThis.fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),attempts=40,intervalMs=500}={}){
	if(typeof fetchImpl!==`function`)throw Error('this runtime has no global fetch');
	let last=null;
	for(let i=0;i<attempts;i++){
		try{
			const response=await fetchImpl(url);
			if(response&&response.ok)return await response.json();
			last=`http `+(response&&response.status);
		}catch(error){last=String(error&&error.message||error).slice(0,100)}
		await sleep(intervalMs);
	}
	throw Error('cdp endpoint never answered: '+String(last));
}
async function readPaneZoomCookies(session){
	const out=[];
	for(const url of ZOOM_COOKIE_URLS){
		let list=[];
		try{list=await session.cookies.get({url})||[]}catch{}
		for(const cookie of list)if(!out.some(c=>c.name===cookie.name&&String(c.domain)===String(cookie.domain)&&c.path===cookie.path))out.push(cookie);
	}
	return out;
}
/* fix197: raise the window through the browser's own protocol instead of a foreign ShowWindow - Chrome owns
   that HWND, and the same two calls work on macOS, which matters because the delivery target is both systems
   and he logs into hundreds of accounts, so every one of them has to be clickable without me at the machine.
   normal then maximized: the first call clears a hidden or restored state, the second gives the same roomy
   login surface the panel had. Nothing here is fatal - a Chrome that refuses these calls still has a window,
   and the handoff must never die on a cosmetic step. */
async function revealChromeWindow(client,{targetId}={}){
	const out={attempted:false,windowId:null,states:[]};
	if(!client||typeof client.send!==`function`)return out;
	out.attempted=true;
	try{
		const params={};
		if(targetId)params.targetId=String(targetId);
		const info=await client.send(`Browser.getWindowForTarget`,params);
		const windowId=Number(info&&info.windowId);
		if(!Number.isFinite(windowId))throw Error('Browser.getWindowForTarget returned no numeric windowId');
		out.windowId=windowId;
		for(const state of [`normal`,`maximized`]){
			try{
				await client.send(`Browser.setWindowBounds`,{windowId,bounds:{windowState:state}});
				out.states.push(state);
			}catch(error){
				out.states.push(state+`-failed`);
				out.lastError=String(error&&error.message||error).slice(0,90);
			}
		}
	}catch(error){out.error=String(error&&error.message||error).slice(0,90)}
	return out;
}
/* fix199: find a Chrome this module launched and did not finish with. Matched on the two markers only this
   module ever puts on a command line - a --user-data-dir inside Haituo's own userData named
   zoom-chrome-<n>, plus a loopback --remote-debugging-port - and the port is then confirmed by a
   /json/version answer on loopback. His own browser carries neither marker, so it can never be selected
   here, and nothing is ever read from it. The process list is read, never written; no cookie value crosses
   this boundary, only a pid, a port and a directory path. */
/* fix199: a Chrome this module launched leaves a marker inside the profile directory it owns - pid, port,
   timestamp - and removes it again when it closes that window. A later handoff reads the marker (a
   synchronous file read, so it never delays the window it is about to open) and confirms the pid still
   answers on loopback before borrowing it. His own browser never carries this file, so it can never be
   selected here, and nothing is read from it. Only a pid, a port and a directory path cross this
   boundary; no cookie value ever does. */
const HANDOFF_MARKER_NAME=`haituo-handoff.json`;
const HANDOFF_MARKER_TTL_MS=60*60*1000;
/* fix201: how long a jar this module filled stays off limits to the pane's own cookie recovery.
   Measured tonight: the recovery fired 452 ms after 60 authenticated cookies landed and took zm_aid,
   sa-user-id and cred down with the stale values it was written to clear. */
const INJECTED_JAR_PROTECT_MS=10*60*1000;
function handoffMarkerPath(profileDir){return nodePath.join(String(profileDir),HANDOFF_MARKER_NAME)}
function readHandoffMarker(profileDir){
	try{
		const info=JSON.parse(fs.readFileSync(handoffMarkerPath(profileDir),`utf8`));
		const pid=Number(info&&info.pid),port=Number(info&&info.port);
		const at=Number(info&&info.at);
		if(!(pid>0)||!(port>0)||!(at>0))return null;
		if(Date.now()-at>HANDOFF_MARKER_TTL_MS)return null;
		return{pid,port,profileDir:String(profileDir),at};
	}catch(error){return null}
}
function writeHandoffMarker(profileDir,info){
	try{
		fs.mkdirSync(profileDir,{recursive:true});
		fs.writeFileSync(handoffMarkerPath(profileDir),JSON.stringify({pid:Number(info&&info.pid)||0,port:Number(info&&info.port)||0,at:Number(info&&info.at)||Date.now()}));
		return true;
	}catch(error){return false}
}
function clearHandoffMarker(profileDir){
	try{fs.rmSync(handoffMarkerPath(profileDir),{force:true});return true}catch(error){return false}
}
async function findRunningHandoffChrome({userData,slots=CHROME_PROFILE_SLOTS,fetchImpl=globalThis.fetch,readMarker=readHandoffMarker,profileFor=chromeProfileDir}={}){
	if(!userData||typeof fetchImpl!==`function`)return null;
	for(let slot=0;slot<slots;slot++){
		const profileDir=profileFor({userData,slot});
		const marker=readMarker(profileDir);
		if(!marker)continue;
		try{
			const response=await fetchImpl(`http://127.0.0.1:`+marker.port+`/json/version`);
			if(!response||!response.ok)continue;
			const info=await response.json();
			if(info&&(info.webSocketDebuggerUrl||info.WebSocketDebuggerUrl))return{pid:marker.pid,port:marker.port,profileDir:marker.profileDir,slot};
		}catch(error){}
	}
	return null;
}
async function handoffToChrome(contents,options={}){
	const log=typeof options.log===`function`?options.log:(int=>runtime.log(int));
	const startedAt=Date.now();
	const record={at:new Date(startedAt).toISOString(),kind:`chrome-handoff`,reason:options.reason||`manual`,
		verdict:`started`,chromeFound:false,cdpUp:false,loginCompleted:false,googleCookiesCopied:0,
		injected:0,injectFailed:0,paneLeftSignin:null,steps:[]};
	const note=(step,extra)=>{record.steps.push(Object.assign({step,ms:Date.now()-startedAt},extra||{}))};
	const app=runtime.electron&&runtime.electron.app;
	const userData=options.userData||(app?app.getPath(`userData`):null);
	const session=options.session||(contents&&contents.session)||runtime.session;
	let child=null;
	let reused=false;
	let client=null;
	let spawnError=null;
	let markerDir=null;
	let counted=false;
	const cleanup=async()=>{
		// fix199: a browser we only borrowed stays open when the deadline passes, so the next click can
		// re-attach to the login he finished late; a browser we spawned is always closed.
		// fix201: a browser that finished the login but whose session the pane did not take stays open with its
		// marker, so the next click re-attaches to a live session instead of asking him through Google again.
		const keepAlive=record.loginCompleted===true&&record.paneLeftSignin!==true;
		record.chromeKept=keepAlive;
		if(client&&!keepAlive&&!(reused&&record.verdict===`timeout`))try{await client.send(`Browser.close`)}catch{}
		if(child&&!keepAlive&&Number(child.pid)>0&&child.exitCode===null){record.chromeKilled=(options.killTree||killChromeTree)(child.pid,{platform:options.platform});if(record.chromeKilled!==true&&typeof child.kill===`function`)try{child.kill()}catch{}}
		if(markerDir&&!keepAlive&&!(reused&&record.verdict===`timeout`))record.markerCleared=clearHandoffMarker(markerDir);
		if(client)try{client.close()}catch{}
		if(counted){if(contents)handoffInFlight.delete(contents);handoffLive=Math.max(0,handoffLive-1);counted=false}
	};
	const settle=async value=>{
		try{await cleanup()}catch(error){record.cleanupError=String(error&&error.message||error).slice(0,120)}
		record.totalMs=Date.now()-startedAt;
		if(contents)lastHandoffResult.set(contents,record);
		record.evidenceFile=writeDiagnostic(record);
		log(`haituo: chrome handoff `+record.verdict+` injected=`+record.injected+` pane=`+String(record.paneURL||`-`)+` file=`+(record.evidenceFile||`unwritable`));
		return value;
	};
	if(contents&&handoffInFlight.has(contents)){record.verdict=`skipped`;record.skipped=`handoff already running for this pane`;return record}
	if(handoffLive>=MAX_CHROME_HANDOFFS){record.verdict=`skipped`;record.skipped=`at most `+MAX_CHROME_HANDOFFS+` Chrome logins run at a time`;return record}
	if(!session||!session.cookies||typeof session.cookies.set!==`function`){record.verdict=`failed`;record.error=`the pane session has no cookie jar`;return await settle(record)}
	if(!userData){record.verdict=`failed`;record.error=`no userData path`;return await settle(record)}
	if(contents)handoffInFlight.add(contents);
	handoffLive++;
	counted=true;
	try{
		const found=options.chromeExe?{exe:String(options.chromeExe),source:`option`}:findChrome({platform:options.platform,env:options.env,exists:options.exists,queryRegistry:options.queryRegistry});
		record.chromeFound=!!found;
		note(`chrome-lookup`,{source:found&&found.source,exists:!!found});
		if(!found){record.verdict=`failed`;record.error=`Google Chrome executable not found`;return await settle(record)}
		const slot=options.slot!==undefined?Number(options.slot):handoffSlotCounter++%CHROME_PROFILE_SLOTS;
		record.profileSlot=slot;
		let profileDir=options.profileDir||chromeProfileDir({userData,slot});
		record.profileDir=profileDir;
		/* fix199: look for a Chrome this module launched earlier and did not finish with, before wiping a
		   profile and raising a second window. Both of tonight's handoffs died at the deadline while he was
		   still mid-OAuth - chrome-handoff 03:39:03 totalMs=902527 and 04:24:41 totalMs=902934, both
		   verdict=timeout injected=0 - and the second left a browser answering on 9333 whose page target was
		   accounts.google.com/v3/signin/accountchooser, i.e. the login was being reached but nobody was
		   reading it any more. Reusing it means: no wipe (which would delete the session he just earned),
		   no second window, and an empty baseline so a session that already exists counts as fresh on the
		   very first poll. */
		let running=null;
		if(options.reuseRunning!==false)running=options.runningChrome!==undefined?options.runningChrome:await findRunningHandoffChrome({userData,fetchImpl:options.fetchImpl||globalThis.fetch,readMarker:options.readMarker});
		let port=0;
		if(running&&Number(running.port)>0&&running.profileDir){
			port=Number(running.port);profileDir=running.profileDir;reused=true;
			record.reusedChrome=true;record.reusedPid=Number(running.pid)||null;record.profileDir=profileDir;
			note(`chrome-reused`,{port:port,pid:record.reusedPid});
		}else{
			// Only ever a directory this module created, inside Haituo's own userData, matching the slot name.
			const resolved=nodePath.resolve(profileDir);
			if(resolved.toLowerCase().startsWith(nodePath.resolve(userData).toLowerCase()+nodePath.sep)){
				try{(options.removeDir||fs.rmSync)(resolved,{recursive:true,force:true});record.profileWiped=true}catch(error){record.profileWiped=false}
			}else record.profileWiped=`outside userData, untouched`;
			port=options.port>0?Number(options.port):await pickDebugPort({netModule:options.netModule||net});
		}
		markerDir=profileDir;
		record.debugPort=port;
		if(!(port>0)){record.verdict=`failed`;record.error=`no free loopback debug port`;return await settle(record)}
		const startUrl=/^https:\/\/(accounts\.(google|youtube)\.com|zoom\.us)\//i.test(String(options.authorizeUrl||``))?String(options.authorizeUrl):CHROME_START_URL;
		record.startHost=hostOf(startUrl);
		const spawnImpl=options.spawn||childProcess.spawn;
		if(!reused){
			const args=chromeLaunchArgs({url:startUrl,profileDir,port});
			record.argCount=args.length;
			note(`launching`);
		/* fix197: the invisible window was ours, not Chrome's. Node's windowsHide passes
		   STARTF_USESHOWWINDOW with SW_HIDE and Chrome honors nCmdShow for its first browser window, so the
		   whole swap ran in a top-level window Win32 reports visible=false - measured 2026-11-26T03:46:
		   hwnd 70191738, pid 79360, rect 140,110 1024x830, title "...Zoom - Google Chrome", page target
		   https://zoom.us/signin, and CDP answering on 9333. He could not click a login that was only ever
		   painted into a hidden window. The flag goes off, and the CDP reveal below is the belt, because an
		   unhidden window can still sit behind the app. stdio stays ignore: a GUI child needs no console. */
		child=spawnImpl(found.exe,args,{stdio:`ignore`,windowsHide:false,detached:false});
		record.chromePid=Number(child.pid)||null;
		if(typeof child.on===`function`)child.on(`error`,error=>{spawnError=String(error&&error.message||error).slice(0,120)});
		if(child.exitCode!==null){record.verdict=`failed`;record.error=`chrome exited immediately code=`+child.exitCode;return await settle(record)}
		record.markerWritten=writeHandoffMarker(profileDir,{pid:child.pid,port,at:Date.now()});
		}
		const fetchImpl=options.fetchImpl||globalThis.fetch;
		const sleep=options.sleep||(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
		const version=await fetchJson(`http://127.0.0.1:`+port+`/json/version`,{fetchImpl,sleep,attempts:options.attempts||40,intervalMs:options.intervalMs||500});
		record.chromeProduct=String(version&&version.Browser||``).slice(0,40);
		const wsUrl=version&&(version.webSocketDebuggerUrl||version.WebSocketDebuggerUrl);
		if(!wsUrl){record.verdict=`failed`;record.error=`cdp version has no browser websocket url`;return await settle(record)}
		const transport=options.transport||await connectWebSocket(wsUrl,{WebSocketImpl:options.WebSocketImpl||globalThis.WebSocket});
		client=createCdpClient({transport});
		record.cdpUp=true;
		note(`cdp-up`,{product:record.chromeProduct});
		const listTargets=async()=>{try{return (await client.send(`Target.getTargets`)).targetInfos||[]}catch(error){record.targetError=String(error&&error.message||error).slice(0,100);return[]}};
		let targets=await listTargets();
		record.targetsAtOpen=targets.length;
		const pageTarget=targets.filter(t=>t&&t.type===`page`&&t.url&&t.url!==`about:blank`).pop()||targets.filter(t=>t&&t.type===`page`)[0]||null;
		if(!pageTarget){record.verdict=`failed`;record.error=`chrome exposed no page target`;return await settle(record)}
		let sessionId=null;
		let attachedId=null;
		const attachTo=targetId=>client.send(`Target.attachToTarget`,{targetId,flatten:true}).then(r=>r&&r.sessionId||null).catch(()=>null);
		sessionId=await attachTo(pageTarget.targetId);
		if(!sessionId){record.verdict=`failed`;record.error=`could not attach to the Chrome page target`;return await settle(record)}
		attachedId=pageTarget.targetId;
		record.attachedTarget=String(pageTarget.targetId||``).slice(0,16);
		try{await client.send(`Network.enable`,{maxTotalBufferSize:2097152},sessionId)}catch{}
		try{await client.send(`Target.setAutoAttach`,{autoAttach:true,waitForDebuggerOnStart:false,flatten:true})}catch{}
		// fix197: the login is his to click, so the window has to be on screen before the poll loop starts.
		const reveal=await revealChromeWindow(client,{targetId:pageTarget.targetId});
		record.windowRevealAttempted=reveal.attempted;
		record.windowId=reveal.windowId;
		record.windowStates=reveal.states.join(`,`);
		record.windowRevealed=reveal.states.indexOf(`maximized`)>=0;
		if(reveal.lastError)record.windowRevealError=reveal.lastError;
		if(reveal.error)record.windowRevealError=reveal.error;
		note(`window-revealed`,{states:record.windowStates||null,windowId:record.windowId});
		const readCookies=async()=>{
			try{
				const result=await client.send(`Network.getCookies`,{urls:ZOOM_COOKIE_URLS},sessionId);
				return (result&&result.cookies)||[];
			}catch(error){
				record.cookieReadError=String(error&&error.message||error).slice(0,120);
				try{return ((await client.send(`Network.getCookies`,{urls:ZOOM_COOKIE_URLS}))||{}).cookies||[]}catch{return[]}
			}
		};
		// fix199: with a borrowed browser the baseline is empty on purpose - the session he already
		// completed in it is the thing we are here to collect, not a pre-existing state to subtract.
		const baseline=reused?[]:await readCookies();
		record.baseline=zoomCookieSummary(baseline);
		note(`baseline-read`,{count:record.baseline.count});
		const deadline=Date.now()+(options.maxMs||HANDOFF_MAX_MS);
		let stable=0,completed=null,polls=0;
		while(Date.now()<deadline){
			await sleep(options.pollMs||HANDOFF_POLL_MS);
			polls++;
			if(child&&child.exitCode!==null&&!completed){record.chromeExitedEarly=true;break}
			const live=await listTargets();
			if(live.length)targets=live;
			const anyPage=targets.filter(t=>t&&t.type===`page`);
			const zoomPage=anyPage.filter(t=>/zoom\.us$/.test(hostOf(t.url))).pop();
			const wanted=zoomPage||anyPage[anyPage.length-1];
			if(wanted&&wanted.targetId!==attachedId){
				const re=await attachTo(wanted.targetId);
				if(re){sessionId=re;attachedId=wanted.targetId;record.attachedTarget=String(wanted.targetId||``).slice(0,16);
					record.targetSwitches=(record.targetSwitches||0)+1;
					try{await client.send(`Network.enable`,{maxTotalBufferSize:2097152},sessionId)}catch{}}
			}
			const cookies=await readCookies();
			const state=chromeLoginCompleted({targets,cookies,baseline});
			record.polls=polls;
			record.lastPageURL=state.settledURL||state.transientURL;
			record.seenHosts=[...new Set(anyPage.map(t=>hostOf(t.url)).filter(Boolean))].slice(0,8);
			if(state.done){stable++;record.pendingFresh=state.freshCount;if(stable>=2){completed=state;break}}
			else stable=0;
		}
		record.loginCompleted=!!completed;
		if(!completed){record.verdict=record.chromeExitedEarly?`failed`:`timeout`;record.error=`no authenticated zoom.us session appeared in Chrome`;
			record.final=zoomCookieSummary(await readCookies());return await settle(record)}
		record.completedAt=new Date().toISOString();
		record.freshNames=completed.freshNames;
		record.settledURL=completed.settledURL;
		record.authed=completed.authed;
		const cookies=await readCookies();
		record.final=zoomCookieSummary(cookies);
		record.copiedDomains=[...new Set(cookies.filter(c=>isZoomCookieDomain(c.domain)).map(c=>String(c.domain).toLowerCase()))].sort();
		const paneJar=await readPaneZoomCookies(session);
		record.paneBefore=zoomCookieSummary(paneJar);
		/* fix201: the pane arrives carrying the fake-browser session - the request Zoom answered 404 to held 73
		   cookies, 11 of them duplicate names, 6,057 bytes of Cookie header. Chrome's copy laid on top of that
		   leaves both values in flight, so the stale one can win on path length. Empty first, then write, so
		   what leaves this jar is exactly what Chrome proved. The stamp goes on before the first write: a
		   navigation between the prune and the inject must not be read as a stale jar. */
		contents.haituoInjectedAt=Date.now();
		try{record.paneJarCleared=await pruneZoomJar(contents)}catch(error){record.paneJarClearError=String(error&&error.message||error).slice(0,100)}
		let googleSeen=0;
		for(const cookie of cookies){
			const details=cookieSetDetails(cookie);
			if(!details){googleSeen++;continue}
			// Counted from the object that is about to be written, so a leak here cannot be reported as zero.
			if(!isZoomCookieDomain(details.domain))record.googleCookiesCopied++;
			record.injectedNameSample=record.injectedNameSample||[];
			if(record.injectedNameSample.length<12)record.injectedNameSample.push(details.name);
			try{
				if(typeof session.cookies.set===`function`)await session.cookies.set(details);
				else if(session.cookies.setFromCookie)session.cookies.setFromCookie(details);
				record.injected++;
			}catch(error){
				record.injectFailed++;
				record.injectFirstError=record.injectFirstError||String(error&&error.message||error).slice(0,100);
			}
		}
		record.nonZoomCookiesSkipped=googleSeen;
		note(`cookies-injected`,{injected:record.injected,failed:record.injectFailed,skipped:googleSeen});
		/* fix201: https://zoom.us/meeting/login answers 404 for the pane too, so it can never be the address a
		   completed session returns to. Chrome settled on a page that proves the session and that URL is on disk
		   in record.settledURL - the only landing target with evidence behind it. The shipped pane start stays
		   as the fallback, and a navigation the page aborts (ERR_ABORTED -3, which is what a redirect chain in
		   flight does to loadURL) is retried instead of being reported as a reload. */
		const paneStart=options.paneStart||ZOOM_PANE_START;
		const paneTargets=[];
		const settledTarget=String(record.settledURL||``);
		if(/^https:\/\/([a-z0-9.-]*\.)?zoom\.us(\/|$)/i.test(settledTarget)&&!/\/(meeting\/)?(signin|login)(\/|$)/i.test(pathOf(settledTarget)))paneTargets.push(settledTarget);
		if(!paneTargets.includes(paneStart))paneTargets.push(paneStart);
		record.paneTargets=paneTargets;
		for(const paneTarget of paneTargets){
			for(let paneTry=0;paneTry<2;paneTry++){
				try{if(typeof contents.stop===`function`)contents.stop()}catch(error){}
				try{await contents.loadURL(paneTarget);record.paneReloaded=true;record.paneLandURL=paneTarget;break}catch(error){
					record.paneReloaded=false;record.paneReloadError=String(error&&error.message||error).slice(0,120);
					record.paneReloadTries=(record.paneReloadTries||0)+1;
				}
			}
			if(record.paneReloaded)break;
		}
		note(`pane-reloading`,{reloaded:record.paneReloaded,url:record.paneLandURL||null,tries:record.paneReloadTries||0});
		let state=null;
		for(let i=0;i<20;i++){
			await sleep(1500);
			state={url:String(contents.getURL&&contents.getURL()||``),title:String(contents.getTitle&&contents.getTitle()||``).slice(0,60)};
			try{
				state.form=await contents.executeJavaScript(`(()=>{const t=document.body?document.body.innerText:"";return{email:!!document.querySelector("input[type=email],input#input_35,#join_email,#email"),text:t.replace(/\\s+/g," ").slice(0,200)}})()`);
			}catch(error){state.form=null}
			if(state.url&&!/\/(meeting\/)?(signin|login)(\/|$)/i.test(pathOf(state.url))&&!state.form?.email)break;
		}
		record.paneURL=state?trimURL(state.url):null;
		record.paneTitle=state?state.title:null;
		record.paneHasEmailField=state&&state.form?!!state.form.email:null;
		record.paneLeftSignin=!!(record.paneURL&&!/\/(meeting\/)?(signin|login)(\/|$)/i.test(pathOf(state.url))&&!record.paneHasEmailField);
		record.paneTextSample=state&&state.form?String(state.form.text||``).slice(0,140):null;
		note(`pane-verified`,{leftSignin:record.paneLeftSignin});
		const jarAfter=await readPaneZoomCookies(session);
		record.paneAfter=zoomCookieSummary(jarAfter);
		record.verdict=record.paneLeftSignin?`pane-signed-in`:`pane-still-on-login`;
		return await settle(record);
	}catch(error){
		record.verdict=`failed`;
		record.error=String(error&&error.message||error).slice(0,200);
		if(spawnError)record.spawnError=spawnError;
		return await settle(record);
	}
}
/* fix198: the pane's own button. He asked for exactly this - one click, the browser opens, the session comes
   back - and for hundreds of accounts a path that depends on Google first refusing us is the wrong shape:
   it costs 30-150 s of re-requests before Chrome even appears, and it only fires on the arm Google grades.
   So the swap gets a direct entry point, gated on the same facts the automatic trigger uses:
     * the caller must be a webContents this app registered as a Zoom pane (zoomContentsIds), because the
       IPC channel is reachable from any frame the app loads and WhatsApp/telegram must not raise a Chrome;
     * one handoff per pane at a time, and at most MAX_CHROME_HANDOFFS live, which is what keeps a
       double-click from stacking browsers;
     * nothing here reads or returns cookie values - the caller gets a verdict and counters only.
   The return object is what the button renders, so a failure is visible on screen instead of only in the
   evidence file. */
async function chromeLoginFromButton(contents,{log=runtime.log}={}){
	const out={ok:false,reason:null,verdict:null,injected:0,paneLeftSignin:null};
	if(!contents||typeof contents.isDestroyed===`function`&&contents.isDestroyed()){out.reason=`pane-gone`;return out}
	if(!zoomContentsIds.has(Number(contents.id))){out.reason=`not-a-zoom-pane`;return out}
	if(handoffInFlight.has(contents)){
		out.reason=`already-running`;
		out.verdict=(lastHandoffResult.get(contents)||{}).verdict||null;
		return out;
	}
	const authorize=contents.haituoAuthorizeURL||null;
	out.reason=`launched`;
	out.ok=true;
	log(`haituo: Zoom pane button asked for a real Chrome login (fix198)`);
	try{
		const record=await handoffToChrome(contents,{reason:`manual-button`,authorizeUrl:authorize,log});
		out.verdict=record&&record.verdict||null;
		out.injected=Number(record&&record.injected)||0;
		out.paneLeftSignin=record?record.paneLeftSignin:null;
	}catch(error){
		out.verdict=`failed`;
		out.error=String(error&&error.message||error).slice(0,160);
	}
	return out;
}
module.exports.chromeLoginFromButton=chromeLoginFromButton;
module.exports.chromeExecutablePaths=chromeExecutablePaths;
module.exports.parseRegistryChromePath=parseRegistryChromePath;
module.exports.findChrome=findChrome;
module.exports.chromeProfileDir=chromeProfileDir;
module.exports.chromeLaunchArgs=chromeLaunchArgs;
module.exports.pickDebugPort=pickDebugPort;
module.exports.isZoomCookieDomain=isZoomCookieDomain;
module.exports.mapSameSite=mapSameSite;
module.exports.cookieSetDetails=cookieSetDetails;
module.exports.zoomCookieSummary=zoomCookieSummary;
module.exports.chromeLoginCompleted=chromeLoginCompleted;
module.exports.handoffMarkerPath=handoffMarkerPath;
module.exports.readHandoffMarker=readHandoffMarker;
module.exports.writeHandoffMarker=writeHandoffMarker;
module.exports.clearHandoffMarker=clearHandoffMarker;
module.exports.findRunningHandoffChrome=findRunningHandoffChrome;
module.exports.connectWebSocket=connectWebSocket;
module.exports.createCdpClient=createCdpClient;
module.exports.killChromeTree=killChromeTree;
module.exports.revealChromeWindow=revealChromeWindow;
module.exports.fetchJson=fetchJson;
module.exports.handoffToChrome=handoffToChrome;
module.exports.getHandoffResult=contents=>lastHandoffResult.get(contents)||null;
module.exports.handoffLiveCount=()=>handoffLive;
module.exports.ZOOM_COOKIE_URLS=ZOOM_COOKIE_URLS;
module.exports.ZOOM_PANE_START=ZOOM_PANE_START;
module.exports.isHandoffRunning=contents=>handoffInFlight.has(contents);
