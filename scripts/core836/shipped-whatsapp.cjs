// Only for boot-smoke's newly created temporary --user-data-dir; never use with an installed user's profile.
// Use the installed shell's real custom element and handlers, not the offline host harness.
'use strict';
const {markers}=require('./live-whatsapp.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function run(evaluate,{temporaryProfile}){
 if(temporaryProfile!==true)throw Error('Refusing to seed a non-test profile');
 const seed=await evaluate(`(()=>{if(localStorage.getItem('caisheng.workspaces.v3')&&JSON.parse(localStorage.getItem('caisheng.workspaces.v3')).some(x=>x.id!=='signal-main'))return false;localStorage.setItem('caisheng.workspaces.v3',JSON.stringify([{id:'whatsapp-fixture',platformId:'whatsapp',label:'fixture',createdAt:1}]));localStorage.setItem('caisheng.lastWorkspace','whatsapp-fixture');setTimeout(()=>location.reload(),50);return true})()`);
 if(!seed)throw Error('Refusing to modify existing workspace');
 const expression='('+markers.toString()+')()';let state={},until=Date.now()+110000;
 await sleep(600);
 while(Date.now()<until){
  try{state=await evaluate(`(()=>{const w=document.querySelector('webview[partition="persist:caisheng-whatsapp-fixture"]');if(!w||!w.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return {visible:false};const r=w.getBoundingClientRect();if(r.width<150||r.height<150)return {visible:false};if(!window.__htProbeResult&&!window.__htProbePending){window.__htProbePending=true;try{Promise.resolve(w.executeJavaScript(${JSON.stringify(expression)})).then(v=>{if(v)window.__htProbeResult={kind:v.kind}},()=>{}).finally(()=>window.__htProbePending=false)}catch{window.__htProbePending=false}}return {visible:true,partition:true,kind:window.__htProbeResult?.kind||null}})()`);
   if(state?.kind==='qr'||state?.kind==='chat'){console.log('SHIPPED_WA_LIVE '+JSON.stringify({outcome:'PASS',...state,realAccount:'UNTESTED',check:'visible live guest DOM in shipped shell'}));return}
  }catch{}
  await sleep(450);
 }
 console.log('SHIPPED_WA_LIVE '+JSON.stringify({outcome:'NOT_VERIFIED',visible:!!state?.visible,partition:!!state?.partition,realAccount:'UNTESTED'}));throw Error('Shipped WhatsApp guest did not display a recognised login/chat screen');
}
module.exports={run};
