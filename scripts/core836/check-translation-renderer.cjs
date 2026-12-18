'use strict';
// Execute the exact emitted message + composer components. No external provider,
// native-paint claims, or changes to the packaged renderer.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const text=fs.readFileSync(process.argv[2],'utf8'), prefix='const wrap169=',start=text.indexOf(prefix),end=text.indexOf('(e,{A:n.M,k:n.j,i:n.i});KUr=n.j()',start);
assert(start>0&&end>start);const scope=text.slice(start+prefix.length,end);
const filename=path.resolve(__dirname,'../../src/app/bundles/preload/__translationui.cjs'),f=new Module(filename,module);f.filename=filename;f.paths=Module._nodeModulePaths(path.dirname(filename));
f._compile('let htRenderMessage169,htComposer169,htSettings169,htTranslate169,htBindInput169;module.exports=(a,b)=>{('+scope+')(a,b);return {message:htRenderMessage169,composer:htComposer169,settings:htSettings169}}',filename);
let data={autoTranslateIncoming:true,groupBackTranslationEnabled:true,backTranslationEnabled:true};let kind='incoming',group=false,requests=0;
const signal={caishengIsChildProfile:false,async caishengGetTranslationConfig(){return {...data}},caishengOnTranslationConfig(){},caishengTranslate(){requests++;throw Error('unexpected provider lookup');}};
global.window={SignalContext:signal,addEventListener(){},dispatchEvent(){},Event,MessageCache:{getById:id=>({get:k=>({conversationId:'synthetic',type:kind,haituoLocalTranslations:{version:1,entries:{'zh-CN':{source:'Mock incoming text',text:'已有译文'}}}}[k])})},ConversationController:{get:()=>({get:()=>group?'group':'private'})}};
global.localStorage={getItem:()=>JSON.stringify(data),setItem:()=>{}};global.MutationObserver=class { observe(){} };global.document={documentElement:{},getElementById:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const jsx=(type,props)=>({type,props}),runtime={jsx,jsxs:jsx,Fragment:'fragment'};
const react={createContext:v=>({value:v}),useState:v=>[typeof v==='function'?v():v,()=>{}],useRef:v=>({current:v}),useCallback:f=>f,useMemo:f=>f(),useEffect(){},createElement:jsx};
const {message,composer}=f.exports({o:v=>v,n:fn=>{let done=false;return()=>{if(!done){done=true;fn()}}}},{A:()=>react,k:()=>runtime,i:()=>({flushSync:f=>f()})});
function display(){return message({text:'Mock incoming text',messageId:'fixture'});}
assert.equal(display().props.children[0].props.children,'已有译文');
// Previously Han-dominant received text selected the old English cache entry even with myLanguage=zh.
const sample='明日开会 at ten', langs={en:'Wrong cached English', 'zh-CN':'明日十点开会',fr:'Réunion demain'};
const previousCache=window.MessageCache;window.MessageCache={getById:()=>({get:k=>({type:'incoming',conversationId:'fixture',haituoLocalTranslations:{version:1,entries:Object.fromEntries(Object.entries(langs).map(([l,text])=>[l,{source:sample,text}]))}}[k])})};
for(const [lang,expected] of [['zh',langs['zh-CN']],['fr',langs['zh-CN']]]){data.myLanguage=lang;data.targetLanguage='en';assert.equal(message({text:sample,messageId:'fixture2'}).props.children[0].props.children,expected)}
delete data.myLanguage;window.MessageCache=previousCache;
data.autoTranslateIncoming=false;assert.equal(display().props.style.display,'none');
kind='outgoing';assert.equal(display().props.children[0].props.children,'已有译文');
data.backTranslationEnabled=false;assert.equal(display().props.style.display,'none');
data.backTranslationEnabled=true;assert.equal(display().props.children[0].props.children,'已有译文');
group=true;data.groupBackTranslationEnabled=false;data.backTranslationEnabled=true;assert.equal(display().props.style.display,'none');
assert.equal(message({text:'Mock incoming text',messageId:'fixture',quoted:true}),null);assert.equal(requests,0);
const comp=composer({disabled:false,text:'draft',onApplyTranslation:()=>{},onSendTranslation:()=>{}});
assert.equal(comp.props.className,'CaishengComposerTranslator__restore');
assert.equal(comp.props.style.bottom,'0px');
assert(!text.includes('检测到消息中包含中文'));
assert(text.includes('禁止直接发送中文')&&text.includes('空格翻译'));
async function toolbar(){
 const seen=[];signal.caishengTranslate=async payload=>{seen.push(payload.purpose);return {text:'Faithful translation'}};data={blockChineseOutgoing:true,spaceTranslationEnabled:true,hideTranslationBox:false,backTranslationEnabled:false,targetLanguage:'en',chatTranslationProvider:'google-free',inputTranslationProvider:'google-free'};let applied;
 const form=composer({disabled:false,text:'源信息',onApplyTranslation:x=>applied=x,onSendTranslation:()=>{throw Error('Replace must not send')}});
 const labels=form.props.children[0].props.children.filter(el=>el?.type==='label');
 assert.deepEqual(labels.map(x=>x.props.children[1]),['禁止直接发送中文','空格翻译','发送回译']);
 assert.deepEqual(labels.map(x=>x.props.children[0].props.checked),[true,true,false]);
 const button=form.props.children[0].props.children.find(v=>v?.props?.children==='翻译并替换');assert(button);button.props.onClick();await new Promise(r=>setImmediate(r));assert.equal(applied,'Faithful translation');assert.deepEqual(seen,['input']);
}
toolbar().catch(e=>{console.error(e);process.exitCode=1});
console.log('Generated Signal 8.36 React mount: direction/group settings, existing translation synchronous in original message, quote exclusion and original composer verified with synthetic props.');

// Run the emitted settings handler with a slow first save and rapid input.
async function verifyFieldWrites(){
 const start=text.indexOf('function Q(e) {'),end=text.indexOf('async function P()',start);
 assert(start>0&&end>start);
 const writes=[],state={},stale={__v:2,translationPools:{primary:[]}};
 let release;
 const gate=new Promise(resolve=>{release=resolve});
 const update=Function('window','x_','m','h','haituoCheckedConfigSet','_',text.slice(start,end)+';return Q')(
   state,()=>stale,stale,()=>{},async patch=>{writes.push(patch);await gate},assertion);
 function assertion(msg){assert(!msg.includes('Error'))}
 update({chatFontSize:6});await Promise.resolve();
 for(let size=7;size<=24;size++)update({chatFontSize:size});
 update({outgoingBubbleColor:'#123456'});release();
 await state.__htSwitchWrites;
 assert.deepEqual(writes,[{chatFontSize:6},{chatFontSize:24,outgoingBubbleColor:'#123456'}]);
 console.log('Rapid appearance edits coalesced without stale version or model fields.');
}
verifyFieldWrites().catch(err=>{console.error(err);process.exitCode=1});

// Exercise the actual legend labels with an alternate primary and partial setup.
{
 const begin=text.indexOf('const htUsable=p=>'),end=text.indexOf('const drawer=name=>',begin);
 assert(begin>0&&end>begin);
 const primary=[{enabled:false,provider:'google-free'},{provider:'openai',model:'model-A',apiKey:'fixture'},
  {provider:'openai',model:'model-B',apiKey:'fixture2'}, {provider:'custom',model:'model-a',apiKey:'fixture3'},
  {provider:'openai',model:'model-C',apiKey:''}];
 const role=new Function('pools',text.slice(begin,end)+';return htRole')({primary});
 assert.deepEqual(primary.slice(1).map(role),['主模型','并行分流','同型号优先','待配置']);
}

async function verifyConcurrentModelAdd(){
 const a=text.indexOf('function haituoActivePoolProvider('),b=text.indexOf('function haituoPoolControls(',a);
 assert(a>=0&&b>a);
 let seq=0, conflict=0,rows=[{provider:'openai',model:'existing'}];
 const signal={
  async caishengGetTranslationConfig(){return {__v:++seq,translationPools:{primary:rows.slice(),backup:[]}}},
  async caishengSetTranslationConfig(patch){
   assert.equal(patch.__v,seq);
   assert(!('chatFontSize' in patch));
   if(conflict++<2){
    rows.push({provider:'custom',model:'other-'+seq});
    throw Error('设置已被其他窗口更新，请重试');
   }
   rows=patch.translationPools.primary;return {ok:true};
  }
 };
 const add=Function('window',text.slice(a,b)+';return haituoSavePoolChange')({SignalContext:signal});
 await add('text',{},pool=>({...pool,primary:[...pool.primary,{provider:'openai',model:'added'}]}));
 assert.deepEqual(rows.map(r=>r.model),['existing','other-1','other-2','added']);
 signal.caishengSetTranslationConfig=async()=>{throw Error('disk unavailable')};
 await assert.rejects(add('text',{},pool=>pool),/disk unavailable/);
 assert.equal(seq,4);
 console.log('Repeated simultaneous model and appearance changes retained; unrelated failures surfaced.');
}
verifyConcurrentModelAdd().catch(err=>{console.error(err);process.exitCode=1});
