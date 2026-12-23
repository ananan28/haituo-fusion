const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),assert=require('node:assert/strict');
const source=fs.readFileSync('src/app/js/caisheng-webview-preload.js','utf8');
const slice=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
app.setPath('userData',fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'ht-compose-')));
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:900,height:520,useContentSize:true});
 await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<!doctype html><style>footer{position:fixed;bottom:0;left:0;right:0;height:60px}</style><footer><textarea>中文原稿</textarea></footer>'));
 const test=await win.webContents.executeJavaScript('(async()=>{'+
 'let settings={hideTranslationBox:true,spaceTranslationEnabled:false,backTranslationEnabled:false},panel,translatorFooter,localPanelPreference,panelPreferencePendingUntil,activeComposer,changes=[],n=0,sent=0,busy=new Set(),haituoTranslationPolicyEpoch=1;'+
 'const composer=document.querySelector("footer textarea"),findComposer=()=>composer,saveSettings=async x=>changes.push(x.hideTranslationBox),usableComposer=()=>true,webTranslationActive=()=>true,toggleApiSettings=()=>{},read=x=>x.value,toast=()=>{},recentMessageNodes=()=>[],translate=async()=>{n++;return "Original"},sendOnce=()=>{sent++},haituoWithoutQuickComposerSync=fn=>fn(),clearComposer=x=>x.value="",write=(x,v)=>x.value=v,settleComposer=async()=>{},haituoPairQuickComposer=()=>{};'+
 slice('const haituoEditVersions','async function settleComposer')+slice('function haituoSyncOutgoingControls()', 'async function refreshSettings()')+slice('function positionTranslator(', 'window.addEventListener("resize", () => positionTranslator')+
 `syncPanel(composer);
 const rect=panel.getBoundingClientRect(),svg=panel.querySelector('svg').getBoundingClientRect();
 const centered=Math.abs((rect.x+rect.width/2)-(svg.x+svg.width/2))<1;
 panel.click();
 const quick=panel.querySelector('textarea');
 const clean=!quick.placeholder&&panel.querySelectorAll('input[type=checkbox]').length===3&&panel.querySelector('[data-send-policy=blockChineseOutgoing]').checked;
 quick.value='中文原稿';
 for(const key of [' ',' ',' ','Enter'])quick.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 await Promise.resolve();
 const unchanged=n===0&&composer.value==='中文原稿';
 [...panel.querySelectorAll('button')].find(x=>x.textContent==='翻译').click();
 await new Promise(r=>setTimeout(r,30));
 panel.querySelector('[title="收起翻译工具栏"]').click();syncPanel(composer);
 return {centered,bottom:rect.bottom===innerHeight&&panel.getBoundingClientRect().bottom===innerHeight,clean,unchanged,n,sent,manual:composer.value==='Original',changes};})()`);
 console.log(JSON.stringify(test));
 assert.deepEqual(test,{centered:true,bottom:true,clean:true,unchanged:true,n:1,sent:0,manual:true,changes:[false,true]});app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)});
