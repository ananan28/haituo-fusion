const e=require('electron'),fs=require('fs'),path=require('path'),assert=require('assert/strict');
const raw=fs.readFileSync(path.join(process.argv[2],'js/caisheng-webview-preload.js'),'utf8');
const code=raw.split('// HAITUO_CHAT_PREVIEW_START')[1].split('// HAITUO_CHAT_PREVIEW_END')[0], report={};
e.app.on('window-all-closed',()=>{});
e.app.whenReady().then(async()=>{
const w=new e.BrowserWindow({width:800,height:500,show:true,webPreferences:{sandbox:true}}),wc=w.webContents;
try{
const row=(i,s,n,key)=>'<div role="row" id="r'+i+'" '+(key?'data-chat-id="'+key+'"':'')+'><b data-testid="cell-frame-title">Same</b><span data-testid="cell-frame-secondary">'+s+'</span><i data-testid="unread-badge">'+n+'</i></div>';
async function page(rows){
 await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<meta charset=utf-8><div id="pane-side">'+rows+'</div>'));
 await wc.executeJavaScript("const isTelegram=()=>false;"+code+";window.actions=0;document.addEventListener('click',()=>actions++);window.start=performance.now();window.h=haituoInstallChatHoverPreview({document,window,delayMs:5,translate:async t=>'translated:'+t});window.mount=performance.now()-start;void 0");
}
async function hover(id){const r=await wc.executeJavaScript("document.getElementById('r"+id+"').getBoundingClientRect().toJSON()");wc.focus();wc.sendInputEvent({type:'mouseMove',x:5,y:410});await new Promise(r=>setTimeout(r,60));wc.sendInputEvent({type:'mouseMove',x:Math.ceil(r.x)+2,y:Math.ceil(r.y)+2});return wc.executeJavaScript("(async()=>{for(let i=0;i<80&&!document.querySelector('.haituo-chat-preview-source');i++)await new Promise(r=>setTimeout(r,25));const values=[...document.querySelectorAll('.haituo-chat-preview-source')].map(x=>x.textContent);if(!values.length)throw Error('Tooltip did not paint');return {values,clicks:actions}})()")}
for(const key of [true,false]){await page(row(1,'ALPHA',1,key?'one':'')+row(2,'BRAVO',2,key?'two':''));report[key?'distinct':'ambiguous']=await hover(2)}
await page(row(1,'previous',1,'one'));for(const count of [2,3]){await wc.executeJavaScript("document.querySelector('#r1 span').textContent='Yes';document.querySelector('#r1 i').textContent='"+count+"'");await new Promise(r=>setTimeout(r,30))}report.repeated=await hover(1);
await page(row(1,'x'.repeat(4400)+'END',2,'one'));const long=await hover(1);report.long=long.values.map(t=>({length:t.length,tail:t.endsWith('END')}));
report.timing={};for(const size of [40,200,500]){await page(Array.from({length:size},(_,i)=>row(i,'msg'+i,1,String(i))).join(''));report.timing[size]=await wc.executeJavaScript('mount')}
console.log('PREVIEW_AUDIT '+JSON.stringify(report));fs.writeFileSync(path.join(process.argv[3],'preview.json'),JSON.stringify(report,null,2));
assert.deepEqual(report.distinct.values,['BRAVO']);assert(!report.ambiguous.values.includes('ALPHA'),'A different conversation was displayed under the same name');assert.deepEqual(report.repeated.values,['previous','Yes','Yes']);assert.deepEqual(report.long,[{length:4403,tail:true}]);
}finally{w.destroy()}
}).then(()=>e.app.exit(0),err=>{console.error(err);e.app.exit(1)});
