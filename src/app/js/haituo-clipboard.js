'use strict';
// Electron 44 uses asynchronous ClipboardItem APIs; retain compatibility with older runtimes.
async function writeImage(e,image){
 if(typeof e.clipboard.writeImage==='function')return await e.clipboard.writeImage(image);
 await e.clipboard.write([new e.ClipboardItem({'image/png':new Blob([image.toPNG()],{type:'image/png'})})]);
}
async function readImage(e){
 if(typeof e.clipboard.readImage==='function')return await e.clipboard.readImage();
 const items=await e.clipboard.read();
 for(const item of items){const type=item.types.find(t=>t==='image/png')||item.types.find(t=>t.startsWith('image/'));if(!type)continue;const blob=await item.getType(type);if(blob.size>32*1024*1024)throw Error('剪贴板图片过大');return e.nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()))}
 return null;
}
/* 划词复制 for a page we do not own.
 *
 * 1.6.9 shipped this from the preload splice, at old-preload.js:231071-231085, installed once per document under
 * the marker `window.__haituoSelectionCopyInstalled`: a keydown capture listener that, on Ctrl/Cmd+C with a
 * non-collapsed selection, cancels Signal's own copy and writes `selection.toString()` to the clipboard itself,
 * falling back to a hidden textarea plus execCommand('copy') when the clipboard API is unavailable or refuses.
 * The effect a user notices is that what lands in the clipboard is the selected words — Signal's handler is in
 * the bubble's React tree and can carry the author line or quote chrome with it.
 *
 * The same three guards are kept, in the same order, because each one is what stops this from breaking an
 * ordinary copy: only the bare `c` key (alt means someone meant a different binding), only a real range, only
 * non-empty text. Anything else falls through to the page untouched.
 *
 * It lives here rather than in js/haituo-renderer.js so the string can be run by itself: the injection payload is
 * assembled by haituo-boot.js from the renderer, the panel, the rail and this, and a page-level intercept needs
 * a test of its own, not one borrowed from the translation layer's fake DOM.
 */
// The trailing ")();" is the whole feature: "("+fn+");" stringifies to a bare function expression, which parses
// fine and installs nothing. scripts/signal-voice-layer.test.cjs caught that by asserting the handler is registered.
function selectionCopySource(){
 return "("+function(){
  if(typeof document==="undefined"||typeof window==="undefined")return;
  if(window.__haituoSelectionCopyInstalled)return;
  window.__haituoSelectionCopyInstalled=true;
  document.addEventListener("keydown",event=>{
   const key=String(event.key||"").toLowerCase();
   if(key!=="c"||!event.ctrlKey&&!event.metaKey||event.altKey)return;
   const selection=window.getSelection?window.getSelection():null;
   if(!selection||selection.isCollapsed||!selection.rangeCount)return;
   const text=String(selection.toString()||"");
   if(!text)return;
   event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();
   const clipboard=window.navigator&&window.navigator.clipboard;
   let written=null;
   try{
    // `?? Promise.reject()` in 1.6.9: a page with no clipboard API has to take the fallback branch, not resolve
    // to nothing and look successful.
    written=clipboard&&typeof clipboard.writeText==="function"?clipboard.writeText(text):Promise.reject(Error("no clipboard api"));
   }catch(error){
    written=Promise.reject(error);
   }
   Promise.resolve(written).catch(()=>{
    // The fallback is why a page with a blocked clipboard (no focus, an insecure context) still copies.
    try{
     const box=document.createElement("textarea");
     box.value=text;box.style.position="fixed";box.style.opacity="0";
     document.body.appendChild(box);box.select();document.execCommand("copy");box.remove();
    }catch{}
   });
  },true);
 }+")();";
}
module.exports={readImage,writeImage,selectionCopySource};
