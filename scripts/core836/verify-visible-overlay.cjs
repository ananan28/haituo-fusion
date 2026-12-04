const E=require('electron'),path=require('path'),fs=require('fs'),assert=require('assert/strict');
E.app.on('window-all-closed',()=>{});const delay=t=>new Promise(r=>setTimeout(r,t));
E.app.whenReady().then(async()=>{
const a=process.argv[2],out=process.argv[3],w=new E.BrowserWindow({show:true,width:900,height:700,webPreferences:{contextIsolation:true,sandbox:true,preload:path.join(a,'js/haituo-screenshot-preload.js')}});
try{
await w.loadFile(path.join(a,'js/haituo-screenshot.html'));w.show();const wc=w.webContents,ev=s=>wc.executeJavaScript(s);
const data='data:image/png;base64,'+fs.readFileSync(path.join(a,'native/ocr-fixture.png')).toString('base64');
wc.send('haituo:screenshot-result',{type:'capture',mode:'translate',image:data});await ev("(async()=>{for(let i=0;i<100&&!document.querySelector('#screen').src;i++)await new Promise(r=>setTimeout(r,25));await document.querySelector('#screen').decode();rect={x:50,y:60,width:600,height:400};position();return true})()");
const crop={x:58,y:68,width:280,height:108};
async function settle(){await ev('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');await delay(180)}
await settle();const before=(await wc.capturePage(crop)).toBitmap();
wc.send('haituo:screenshot-result',{requestId:0,original:'HELLO 1234',translation:'你好 1234',blocks:[{original:'HELLO 1234',translation:'你好 1234',x:20,y:10,width:320,height:90}],status:'测试完成'});
await ev("(async()=>{for(let i=0;i<120&&!document.querySelector('.pair .target');i++)await new Promise(r=>setTimeout(r,25));if(document.querySelector('.pair .target')?.textContent!=='你好 1234')throw Error('Bilingual text never rendered');return true})()");
const counts=[];for(const ms of [0,500,1000]){await delay(ms);await settle();const img=await wc.capturePage(crop),now=img.toBitmap();assert.equal(before.length,now.length);let diff=0;for(let i=0;i<now.length;i+=4){if(Math.abs(now[i]-before[i])+Math.abs(now[i+1]-before[i+1])+Math.abs(now[i+2]-before[i+2])>64)diff++}counts.push(diff);fs.writeFileSync(path.join(out,'bilingual-visible-'+ms+'.png'),(await wc.capturePage()).toPNG())}
fs.writeFileSync(path.join(out,'paint.json'),JSON.stringify({changedPixels:counts}));console.log('PAINT '+counts);assert(counts.every(n=>n>1000),'Translation overlay did not paint or disappeared');
}finally{w.destroy()}
}).then(()=>E.app.exit(0),err=>{console.error(err);E.app.exit(1)});
