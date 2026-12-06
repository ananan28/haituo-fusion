'use strict';
// Use the exact staged application stylesheets in their production order.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.resolve('.upstream-inputs/macos/staging/app'),file=path.join(dir,'__toolbar_layout_fixture.html');
const check=async()=>{
 const links=fs.readFileSync(path.join(dir,'background.html'),'utf8').match(/<link\b[^>]*>/gi).filter(t=>/stylesheet/i.test(t)).join('\n');
 assert(links.includes('haituo-layout.css'));assert(links.includes('manifest.css'));
 fs.writeFileSync(file,'<!doctype html><meta charset=utf-8>'+links+'<div class="CompositionArea"><div class="CaishengComposerTranslator"><div class="CaishengComposerTranslator__toolbar"><strong>海拓翻译</strong><select><option>English</option></select><button>API 设置</button><button>翻译并替换</button><button>翻译并发送</button><label><input type="checkbox" checked>禁止直接发送中文</label><button>⌄</button></div></div></div>');
 const win=new BrowserWindow({show:false,width:1000,height:500});await win.loadFile(file);
 for(const width of [960,520,320]){
  win.setContentSize(width,480);const row=await win.webContents.executeJavaScript('('+async function(width){
   await document.fonts.ready;for(let i=0;i<200&&window.innerWidth!==width;i++)await new Promise(r=>setTimeout(r,20));const area=document.querySelector('.CompositionArea'),bar=document.querySelector('.CaishengComposerTranslator__toolbar');area.style.width=width+'px';
   const rects=[...bar.children].map(el=>el.getBoundingClientRect()).filter(r=>r.width>0);const r=bar.getBoundingClientRect(),label=bar.querySelector('label'),box=label.firstElementChild,labelRect=label.getBoundingClientRect();
   return {width,rows:new Set(rects.map(b=>Math.round(b.y+b.height/2))).size,lines:new Set(rects.filter((_,i)=>i>0).map(b=>Math.round(b.y+b.height/2))).size,inside:rects.every(b=>b.x>=r.x-1&&b.right<=r.right+1),clear:rects.every((b,i)=>rects.slice(i+1).every(c=>Math.min(b.bottom,c.bottom)<=Math.max(b.top,c.top)||c.left-b.right>=7)),gap:parseFloat(getComputedStyle(bar).columnGap),labelWide:labelRect.width>80&&box.getBoundingClientRect().width>=12,labelDisplay:getComputedStyle(label).display,display:getComputedStyle(bar).display,vw:window.innerWidth};
  }.toString()+')('+width+')');
  assert(row.vw===width,JSON.stringify(row));assert(row.display==='flex'&&row.clear&&row.inside&&row.gap>=8,JSON.stringify(row));assert(width===960?row.labelWide&&row.labelDisplay!=='none':row.labelDisplay==='none','1.6.9 shows the guard only above 760px: '+JSON.stringify(row));if(width===320)assert(row.lines>=2,JSON.stringify(row));console.log('Signal composer layout:',JSON.stringify(row));
 }
 await require('./check-chat-font.cjs')(fs.readFileSync(path.resolve('.build/core-port/candidate/bundles/preload/main.js'),'utf8'),s=>win.webContents.executeJavaScript(s));
 win.destroy();
};
app.whenReady().then(check).then(()=>app.exit(0),err=>{console.error(err);app.exit(1)}).finally(()=>fs.rmSync(file,{force:true}));process.on('exit',()=>fs.rmSync(file,{force:true}));
