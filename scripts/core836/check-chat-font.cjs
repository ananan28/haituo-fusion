'use strict';
const assert=require('node:assert/strict');
// Called with the packaged styles loaded; run the implementation linked into the production preload.
module.exports=async function verifyFont(renderer, evaluate){
 const i=renderer.indexOf('function haituoApplySignalIncomingAppearance(config)'),j=renderer.indexOf('var Mve;',i);
 assert(i>=0&&j>i && renderer.includes('className:(p===Hb.Timeline||p===Hb.Quote)?"haituo-signal-message-body":undefined'));
 await evaluate(renderer.slice(i,j)+';void 0');
 for(const profile of ['main','child']){
  const actual=await evaluate('('+function(profile){
   const saved=document.createElement('section');
   if(profile==='main')saved.className='CaishengPlatformShell';
   document.body.append(saved);
   for(const direction of ['incoming','outgoing']){
    const bubble=document.createElement('div');bubble.className='module-message__container--'+direction;
    bubble.innerHTML='<div class="module-message__text module-message__text--'+direction+'"><span class="haituo-signal-message-body"><span><strong>Beautiful</strong></span><span class="CaishengMessageTranslation"><span class="CaishengMessageTranslation__result">很美</span><button style="font-size:12px">重试</button></span></span></div><time style="font-size:11px">00:00</time>';saved.append(bubble);
   }
   const rows=[];
   try{for(const value of [6,15,24,6,3,32,null]){
    haituoApplySignalIncomingAppearance({chatFontSize:value});
    const sample=el=>{const r=document.createRange();r.selectNodeContents(el);return [parseFloat(getComputedStyle(el).fontSize),r.getBoundingClientRect().height]};
    rows.push([...saved.children].map(b=>({orig:sample(b.querySelector('strong')),translated:sample(b.querySelector('.CaishengMessageTranslation__result')),button:getComputedStyle(b.querySelector('button')).fontSize,time:getComputedStyle(b.querySelector('time')).fontSize,min:getComputedStyle(b).minWidth})));
   }}finally{saved.remove()}return rows;
  }.toString()+')('+JSON.stringify(profile)+')');
  const expected=[6,15,24,6,6,24,15];
  for(const k of [0,1]){
   for(const field of ['orig','translated']){
    assert.deepEqual(actual.map(row=>row[k][field][0]),expected,profile+' '+field);
    const heights=actual.map(row=>row[k][field][1]);assert(heights[0]>0&&heights[0]<heights[1]&&heights[1]<heights[2]&&heights[0]===heights[3],JSON.stringify(heights));
   }
   for(const row of actual){assert.equal(row[k].min,actual[0][k].min);assert.equal(row[k].time,'11px');assert.equal(row[k].button,'12px')}
  }
  console.log('Signal font',profile,'6/15/24px — rendered original/translation heights:',actual.slice(0,3).map(a=>[a[0].orig[1],a[0].translated[1]]));
 }
};
