'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const make = require(process.argv[2]);
const ipc = new EventEmitter(), calls = [];
ipc.invoke = async (...args) => { calls.push(args); return 17; };
ipc.send = (...args) => { calls.push(args); };
(async () => {
  const primary = make({ipcRenderer:ipc},{argv:['app']});
  const child = make({ipcRenderer:ipc},{argv:['app','--caisheng-renderer-profile=synthetic']});
  assert.equal(primary.caishengIsChildProfile,false);
  assert.equal(child.caishengIsChildProfile,true);
  const bounds = {id:'synthetic',x:3,y:12,width:590,height:420};
  assert.equal(await primary.caishengSyncSignalProfile(bounds),17);
  assert.deepEqual(calls.pop(),['caisheng:sync-signal-profile',bounds]);
  assert.equal(await primary.caishengGetWebUnreadCount(42),17);
  assert.deepEqual(calls.pop(),['caisheng:get-web-unread-count',42]);
  const cases=[
    ["Error invoking remote method 'caisheng:translate': Error: 翻译池：主翻译和备用翻译均未成功：HTTP 402（账户余额不足或该接口未开通）；地址：https://api.deepseek.com/v1/chat/completions；模型：deepseek-flash；服务错误：insufficient_balance_error；deepseek 需要 API Key；Google 免费翻译暂时限流，请稍后重试；MyMemory 免费额度已用完或请求被拒绝：PLEASE SELECT TWO DISTINCT LANGUAGES","DeepSeek 余额不足"],
    ["Google 免费翻译暂时限流，请稍后重试","Google 免费翻译限流"],
    ["HTTP 429","限流"],["HTTP 401","API Key 无效"],["insufficient_quota","额度已用完"],
    ["MyMemory 免费额度已用完或请求被拒绝：PLEASE SELECT TWO DISTINCT LANGUAGES","源语言和目标语言相同"],
    ["deepseek 需要 API Key","DeepSeek 未配置 API Key"],["unknown https://fixture.invalid/private","服务暂不可用"]
  ];
  for(const [raw,expected] of cases){
    ipc.invoke=async()=>{throw Error(raw)};
    await assert.rejects(primary.caishengTranslate({text:'测试'}),e=>e.message===expected);
  }
  const changes=[];
  const off=child.caishengOnTranslationConfig(v=>changes.push(v));
  ipc.emit('caisheng:translation-config-changed',{}, {on:false});off();
  ipc.emit('caisheng:translation-config-changed',{}, {on:true});
  assert.deepEqual(changes,[{on:false}]);
  console.log('Verified native profile identity, pane bounds IPC, WhatsApp unread IPC, translation config notification and disposal');
})().catch(e=>{ console.error(e);process.exitCode=1; });
