const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const check=vm.runInNewContext(fs.readFileSync(require.resolve('./chat-coverage.cjs'),'utf8')+';htCopiedSentence');
const q='How are your legs feeling today?',s=q+" They aren't as painful as they were yesterday, are they?";
for(const [label,source,lang,result,expected] of [
 ['first sentence',s,'zh-CN',q+'不像昨天那么痛苦了，是吗？',true],
 ['last sentence',s,'zh','你今天感觉怎么样？They aren’t as painful as they were yesterday, are they?',true],
 ['copied unquoted imperative clause','Bring the blue folder tomorrow. I will call later.','zh','Bring the blue folder tomorrow. 我稍后打电话。',true],
 ['quoted imperative retained','Read “Bring the blue folder tomorrow”.','zh','请阅读“Bring the blue folder tomorrow”。',false],
 ['faithful complete',s,'zh','你的腿今天感觉怎么样？没有昨天那么疼了，对吗？',false],
 ['names','Is Microsoft Teams available today?','zh','Microsoft Teams 今天可以用吗？',false],
 ['quoted title','Please read “How I Met Your Mother”.','zh','请阅读“How I Met Your Mother”。',false],
 ['code and urls','Open https://example.com/help and run `how are you today`.','zh','打开 https://example.com/help，然后运行 `how are you today`。',false],
 ['send in English',s,'en',q+' See you.',false],
 ])test(label,()=>assert.equal(check(source,lang,result),expected));
const repair=vm.runInNewContext(fs.readFileSync(require.resolve('./chat-coverage.cjs'),'utf8')+';htRepairCopied');
test('repair only the short middle sentence and preserve translated context and named entities',async()=>{
 const req={text:'I spoke to Mark. Are you OK? Please reply when you can.',purpose:'chat',targetLanguage:'zh-CN'};
 const calls=[];assert.equal(await repair(req,'我和 Mark 说过了。Are you OK?有空请回复。',async v=>{calls.push(v.text);return {text:'你还好吗？'}}),'我和 Mark 说过了。你还好吗？有空请回复。');
 assert.deepEqual(calls,['Are you OK?']);
});
test('an echoed repair must fail, not overwrite the message with partial text',async()=>{
 await assert.rejects(repair({text:s,purpose:'chat',targetLanguage:'zh'},q+'不像昨天那么痛了。',async()=>({text:q})),/未翻译/);
});
test('a translated result makes no further provider call',async()=>{
 const v='今天你的腿感觉如何？没有昨天那么疼了，是吗？';assert.equal(await repair({text:s,purpose:'chat',targetLanguage:'zh'},v,()=>assert.fail()),v);
});
