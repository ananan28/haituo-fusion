'use strict';
// The owner is a native View, not a window positioned in screen coordinates.
function panes(root,focus,reveal){
 if(typeof reveal!=='function')throw Error('Signal panes must report visibility to their renderers');
 const views=new Map(),activation=new WeakMap();let selected=null,box=null;
 function sync(){
  const win=root();if(!win||win.isDestroyed())return;
  const content=win.getContentBounds();
  for(const [id,v] of views){
   if(id!==selected||!box||!win.isVisible()||win.isMinimized()||content.width<=box.x+box.r||content.height<=box.y+box.b){
    if(v.getVisible()){v.setVisible(false);focus(v,false)}
    reveal(v,false)
   }
  }
  const v=views.get(selected);if(!v||!box||!win.isVisible()||win.isMinimized())return;
  const bounds={x:box.x,y:box.y,width:content.width-box.x-box.r,height:content.height-box.y-box.b};
  if(bounds.width<=0||bounds.height<=0)return;
  v.setBounds(bounds);
  if(win.contentView.children.at(-1)!==v)win.contentView.addChildView(v);
  const was=v.getVisible();v.setVisible(true);focus(v,win.isFocused());reveal(v,true);
  if(!was&&win.isFocused())v.webContents.focus();
  // Signal 8.36 gates first-run onboarding on IPC "activate", independently
  // of focus. A child backend deliberately never shows a BrowserWindow.
  // Deliver once for each ready document, only on its selected native pane.
  if(activation.get(v)==='pending'&&!v.webContents.isDestroyed()){
   v.webContents.send('haituo-child-push:activate',{args:[]});
   activation.set(v,'delivered');
  }
 }
 function select(data){
  if(!data||!['x','y','width','height'].every(k=>typeof data[k]==='number'&&Number.isFinite(data[k])))throw Error('Invalid Signal pane rectangle');
  const win=root();const b=win.getContentBounds();selected=data.id;
  const [x,y,w,h]=['x','y','width','height'].map(k=>Math.max(0,Math.round(data[k])));
  box=w&&h?{x,y,r:Math.max(0,b.width-x-w),b:Math.max(0,b.height-y-h)}:null;sync();
 }
 function add(id,v){if(views.has(id))throw Error('Duplicate Signal pane');v.webContents.on('dom-ready',()=>{if(views.get(id)!==v)return;activation.set(v,'pending');sync()});
  v.setVisible(false);root().contentView.addChildView(v);views.set(id,v);sync()}
 function drop(id){const v=views.get(id);if(!v)return;views.delete(id);const win=root();if(win&&!win.isDestroyed())win.contentView.removeChildView(v);if(!v.webContents.isDestroyed())v.webContents.close()}
 return {add,select,sync,drop};
}
module.exports=panes;
