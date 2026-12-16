// Mount in the existing web account slot. Only the selected generation can
// draw or receive input. No remote HTML is inserted into the desktop document.
function htAccountAction(...args){return u.ipcRenderer.invoke("haituo:account-process",...args)}
function HaituoInlineAccount({account,active,ready}){
 const ref=D9.useRef(null),keyboard=D9.useRef(null),status=D9.useRef(null);
 const [attempt,retry]=D9.useState(0);
 const id=account.id;
 D9.useEffect(()=>{
  const canvas=ref.current,keys=keyboard.current,notice=status.current;
  if(!canvas||!keys||!notice)return;
  let disposed=false,started=false,composing=false;
  const ipc=u.ipcRenderer,revision=++window.__htAccountRevision||(window.__htAccountRevision=1);
  const post=data=>ipc.send('haituo:account-view',id,{...data,revision});
  const fail=()=>{if(!disposed){notice.hidden=false;notice.textContent='连接中断，点击重新加载';notice.onclick=()=>retry(x=>x+1)}};
  const size=()=>{if(!started||disposed)return;const r=canvas.getBoundingClientRect();post({type:'viewport',active,width:r.width,height:r.height})};
  const paint=async(_ev,accountId,msg)=>{
   if(accountId!==id||!active||disposed)return;
   if(msg.type==='frame'){
    try{
     if(msg.revision!==revision)return;
     const image=await createImageBitmap(new Blob([msg.png],{type:'image/png'}));
     if(!disposed){
      if(canvas.width!==image.width)canvas.width=image.width;
      if(canvas.height!==image.height)canvas.height=image.height;
      canvas.getContext('2d',{alpha:false}).drawImage(image,0,0);
      notice.hidden=true;
     }
     image.close();
    }catch{fail()}finally{post({type:'ack'})}
   }else if(msg.revision===revision){
    if(msg.type==='failed')fail();
    if(msg.type==='cursor')canvas.style.cursor=({hand:'pointer',ibeam:'text',pointer:'default'})[msg.cursor]||'default';
   }
  };
  const observer=new ResizeObserver(size);observer.observe(canvas);
  ipc.on('haituo:account-paint',paint);
  notice.hidden=false;notice.textContent='正在加载账号…';notice.onclick=null;
  ipc.invoke('haituo:account-process','open',id,account.label).then(()=>{
   if(disposed)return;
   started=true;ready();size();
  }).catch(()=>{ready();fail()});
  const modifiers=e=>['shift','alt','ctrl','meta'].filter(k=>e[k+'Key']).map(k=>k==='ctrl'?'control':k);
  const mouse=e=>{
   if(!active||!started)return;
   const r=canvas.getBoundingClientRect(),x=Math.round(e.clientX-r.left),y=Math.round(e.clientY-r.top);
   const type=({pointermove:'mouseMove',pointerdown:'mouseDown',pointerup:'mouseUp',wheel:'mouseWheel'})[e.type];
   const event={type,x,y,modifiers:modifiers(e)};
   if(type==='mouseWheel'){
    e.preventDefault();const factor=e.deltaMode===1?16:e.deltaMode===2?r.height:1;
    event.deltaX=-Math.round(e.deltaX*factor);event.deltaY=-Math.round(e.deltaY*factor);event.canScroll=true;
   }else{
    if(type==='mouseDown'){
     e.preventDefault();canvas.setPointerCapture(e.pointerId);
     keys.style.left=x+'px';keys.style.top=y+'px';keys.focus({preventScroll:true});
    }
    event.button=e.button===2?'right':e.button===1?'middle':'left';
    if(e.buttons&1)event.modifiers.push('leftButtonDown');
    if(type!=='mouseMove'){
     if(type==='mouseDown'){
      const prev=canvas.__lastPress;
      canvas.__lastPress={x,y,at:e.timeStamp,count:prev&&e.timeStamp-prev.at<400&&Math.abs(x-prev.x)+Math.abs(y-prev.y)<6?prev.count%3+1:1};
     }
     event.clickCount=canvas.__lastPress?.count||1;
    }
   }
   post({type:'input',event});
  };
  const context=e=>e.preventDefault();
  const key=e=>{
   if(!active||!started||composing||e.isComposing||e.keyCode===229||e.key==='Process')return;
   if(e.ctrlKey||e.metaKey){
    const edit=({a:'selectAll',c:'copy',v:'paste',x:'cut',z:e.shiftKey?'redo':'undo',y:'redo'})[e.key.toLowerCase()];
    if(edit){e.preventDefault();e.stopPropagation();if(e.type==='keydown')post({type:'edit',name:edit});return}
   }
   if(e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key!==' ')return;
   const code=({Enter:'Return',ArrowDown:'Down',ArrowUp:'Up',ArrowLeft:'Left',ArrowRight:'Right',Escape:'Escape',' ':'Space'})[e.key]||e.key;
   if(!/^(?:Return|Down|Up|Left|Right|Escape|Space|Backspace|Delete|Tab|Home|End|PageDown|PageUp|[a-zA-Z0-9])$/.test(code))return;
   if(e.key!==' ')e.preventDefault();
   e.stopPropagation();
   post({type:'input',event:{type:e.type==='keydown'?'keyDown':'keyUp',keyCode:code,modifiers:modifiers(e)}});
  };
  const insert=()=>{if(!composing&&active&&keys.value){post({type:'insert',text:keys.value});keys.value=''}};
  const begin=()=>{composing=true},end=()=>{composing=false;queueMicrotask(insert)};
  const events=[[canvas,'contextmenu',context],[canvas,'pointerdown',mouse],[canvas,'pointerup',mouse],[canvas,'pointermove',mouse],[canvas,'wheel',mouse],[keys,'keydown',key],[keys,'keyup',key],[keys,'input',insert],[keys,'compositionstart',begin],[keys,'compositionend',end]];
  for(const [node,name,fn] of events)node.addEventListener(name,fn,{passive:false});
  return ()=>{
   disposed=true;observer.disconnect();ipc.removeListener('haituo:account-paint',paint);
   for(const [node,name,fn] of events)node.removeEventListener(name,fn);
   if(started)post({type:'viewport',active:false});
  };
 },[id,active,attempt]);
 const create=D9.createElement;
 return create('div',{className:'CaishengPlatformShell__webview','data-haituo-inline':id,'data-haituo-active':active?'true':'false',
  style:{position:'absolute',inset:0,overflow:'hidden',visibility:active?'visible':'hidden',pointerEvents:active?'auto':'none',zIndex:active?2:0}},
  create('canvas',{ref,style:{display:'block',width:'100%',height:'100%',touchAction:'none'}}),
  create('textarea',{ref:keyboard,'aria-label':'账号输入',autoComplete:'off',style:{position:'absolute',width:1,height:1,opacity:0,padding:0,border:0,pointerEvents:'none'}}),
  create('button',{ref:status,type:'button',style:{position:'absolute',left:'50%',top:'50%',transform:'translate(-50%,-50%)'}}));
}
