const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const check=vm.runInNewContext(fs.readFileSync(require.resolve('./chat-coverage.cjs'),'utf8')+';htCopiedSentence');
const q='How are your legs feeling today?',s=q+" They aren't as painful as they were yesterday, are they?";
for(const [label,source,lang,result,expected] of [
 ['first sentence',s,'zh-CN',q+'不像昨天那么痛苦了，是吗？',true],
 ['last sentence',s,'zh','你今天感觉怎么样？They aren’t as painful as they were yesterday, are they?',true],
 ['faithful complete',s,'zh','你的腿今天感觉怎么样？没有昨天那么疼了，对吗？',false],
 ['names','Is Microsoft Teams available today?','zh','Microsoft Teams 今天可以用吗？',false],
 ['quoted title','Please read “How I Met Your Mother”.','zh','请阅读“How I Met Your Mother”。',false],
 ['code and urls','Open https://example.com/help and run `how are you today`.','zh','打开 https://example.com/help，然后运行 `how are you today`。',false],
 ['send in English',s,'en',q+' See you.',false],
 ])test(label,()=>assert.equal(check(source,lang,result),expected));
