'use strict';
// Exercise the generated Signal dispatch functions, not a duplicate shortcut implementation.
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const src=fs.readFileSync(process.argv[2],'utf8');
const part=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert(i>=0&&j>i,a);return s.slice(i,j)};
const records=[];let panel=null,overlay='',composer=false,cfg={targetLanguage:'en',myLanguage:'zh'};
const document={querySelector:s=>overlay&&s.includes(overlay)?{}:null};
const c={document,window:{reduxStore:{getState:()=>({globalModals:{}})},reduxActions:{nav:{popPanelForConversation:()=>records.push('pop')},conversations:{onConversationClosed:id=>records.push(id),showConversation:({conversationId})=>records.push(conversationId)}}},L9:()=>'current',R9:()=>true,XWr:()=>false,Mb:()=>panel,x_:()=>cfg, zzn:e=>e.target.editable};
vm.createContext(c);
vm.runInContext(part(src,'function iGr(e)','function aGr(')+part(src,'function uGr(e)','function dGr(')+part(src,'function HaituoIncomingTarget(e,outgoing=false)', '\nconst '),c);
const ignore=vm.runInContext('('+part(src,'aq(document,{Escape:iGr},{ignore:', '})').split('ignore:')[1]+')',c);
const ev={target:{editable:true,closest:()=>composer},preventDefault(){},stopPropagation(){}};
composer=true;assert.equal(Boolean(ignore(ev)),false);assert(ignore({...ev,isComposing:true}));assert(ignore({...ev,repeat:true}));composer=false;assert(ignore(ev));
c.iGr(ev);assert.deepEqual(records,['current',undefined]);records.length=0;panel={watermark:0,stack:[{}]};c.iGr(ev);assert.deepEqual(records,['pop']);records.length=0;
for(overlay of ['#lightbox','role="dialog"','.CaishengPlatformShell__settings']){c.iGr(ev);assert.deepEqual(records,[])}
const guest=fs.readFileSync(require('node:path').join(__dirname,'../../src/app/js/caisheng-webview-preload.js'),'utf8');
const w={settings:cfg};vm.createContext(w);vm.runInContext(part(guest,'function haituoMessageTarget(text)', 'function haituoInstallMessageScanner'),w);
for(const [my,expected] of [[undefined,'zh-CN'],['zh','zh-CN'],['fr','zh-CN']]){cfg.myLanguage=my;for(const original of ['明日十点 meeting','hello','明日は晴れです','Bonjour']){assert.equal(c.HaituoIncomingTarget(original),expected);assert.equal(w.haituoMessageTarget(original),/明/.test(original)?'en':expected)}}
console.log('Emitted Escape dispatch (conversation, panel, modal, composer, IME), and Signal/guest incoming language vs outgoing preference: PASS.');
