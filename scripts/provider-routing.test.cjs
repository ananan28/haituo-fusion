'use strict';
// 1.5.8 execution-level regressions for provider routing:
//   - Qwen/GLM with an empty address must never fall back to api.openai.com.
//   - Qwen/GLM must not run through the OpenAI backup-profile chain.
//   - MyMemory quota warnings must surface as failures, not as translations.
//   - Microsoft region survives load/save, and provider fields stay reachable.
//   - Credential/cleanup IPC only accepts app frames; webview navigation is locked.
//
// Retargeted for 1.7.5. The preamble read src/app/bundles/main.js / bundles/preload/main.js and vm-executed text
// slices of the splice; both bundles are publisher bytes again. What now owns each behaviour:
//  - haituoProviderDefault / haituoProviderEndpointValue / haituoMyMemoryText -> src/app/js/haituo-translate-engine.js
//    (the port kept them as real module exports, so they execute directly — no slice, no vm);
//  - the splice-local frame guard haituoIsAppFrame -> isAppFrame in src/app/js/haituo-web-routes.js, which is the
//    module that registers caisheng:login / caisheng:clear-workspace-data;
//  - the guest navigation lock -> trackWebviewGuest in src/app/js/haituo-child-routes.js.
// One assertion set could NOT be re-expressed and moved to scripts/legacy/provider-routing-panel.test.cjs: the
// Microsoft-region mapping lived in the settings panel spliced into the preload bundle. See PARITY.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const engine = require('../src/app/js/haituo-translate-engine.js');
const webRoutes = require('../src/app/js/haituo-web-routes.js');
const childSource = fs.readFileSync(path.join(root, 'src', 'app', 'js', 'haituo-child-routes.js'), 'utf8');
const webviewPreload = fs.readFileSync(path.join(root, 'src', 'app', 'js', 'caisheng-webview-preload.js'), 'utf8');

test('1.5.8: Qwen and GLM keep their own endpoint and model defaults', () => {
  assert.equal(engine.haituoProviderDefault('qwen', 'endpoint'), 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  assert.equal(engine.haituoProviderDefault('qwen', 'model'), 'qwen-plus');
  assert.equal(engine.haituoProviderDefault('glm', 'endpoint'), 'https://open.bigmodel.cn/api/paas/v4');
  assert.equal(engine.haituoProviderDefault('glm', 'model'), 'glm-4.5');
  assert.equal(engine.haituoProviderDefault('openai', 'endpoint'), 'https://api.openai.com/v1');
  assert.equal(engine.haituoProviderDefault('deepseek', 'model'), 'deepseek-flash');
  assert.equal(engine.haituoProviderDefault('groq', 'endpoint'), 'https://api.groq.com/openai/v1');
  assert.equal(engine.haituoProviderDefault('unknown', 'endpoint'), 'https://api.openai.com/v1');
  // The splice was checked by searching bundle text for the call sites; the same call sites live in the engine now.
  const engineSource = fs.readFileSync(path.join(root, 'src', 'app', 'js', 'haituo-translate-engine.js'), 'utf8');
  assert.match(engineSource, /haituoProviderDefault\(r, `endpoint`\)/u);
  assert.match(engineSource, /haituoProviderDefault\(r, `model`\)/u);
});

test('1.5.8: a leftover OpenAI address never receives a Qwen/GLM key', () => {
  assert.equal(engine.haituoProviderEndpointValue('qwen', 'https://api.openai.com/v1'), '');
  assert.equal(engine.haituoProviderEndpointValue('glm', 'https://api.openai.com'), '');
  assert.equal(engine.haituoProviderEndpointValue('qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1'), 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  assert.equal(engine.haituoProviderEndpointValue('openai', 'https://api.openai.com/v1'), 'https://api.openai.com/v1');
  const engineSource = fs.readFileSync(path.join(root, 'src', 'app', 'js', 'haituo-translate-engine.js'), 'utf8');
  assert.match(engineSource, /haituoProviderEndpointValue\(provider, route\.endpoint\)/u);
});

test('1.5.8: only OpenAI and DeepSeek use the OpenAI backup-profile chain', () => {
  const engineSource = fs.readFileSync(path.join(root, 'src', 'app', 'js', 'haituo-translate-engine.js'), 'utf8');
  assert.match(engineSource, /\[`openai`,`deepseek`\]\.includes\(provider\) && haituoOpenAIProfiles\(route\)\.length/u);
  assert.doesNotMatch(engineSource, /\[`openai`,`deepseek`,`qwen`,`glm`\]\.includes\(provider\)/u);
});

test('1.5.8: MyMemory quota and invalid-pair responses fail instead of showing warnings', () => {
  assert.equal(engine.haituoMyMemoryText({ responseStatus: 200, responseData: { translatedText: ' 你好 ' } }), '你好');
  assert.equal(engine.haituoMyMemoryText({ responseData: { translatedText: 'hello' } }), 'hello');
  assert.throws(
    () => engine.haituoMyMemoryText({ responseStatus: 429, responseDetails: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' }),
    /额度|请求被拒绝/u
  );
  assert.throws(
    () => engine.haituoMyMemoryText({ responseStatus: 200, responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' } }),
    /额度|请求被拒绝/u
  );
  assert.throws(
    () => engine.haituoMyMemoryText({ responseStatus: 403, responseDetails: 'INVALID LANGUAGE PAIR' }),
    /额度|请求被拒绝|错误状态/u
  );
  assert.throws(() => engine.haituoMyMemoryText({ responseStatus: 500 }), /错误状态 500/u);
  const engineSource = fs.readFileSync(path.join(root, 'src', 'app', 'js', 'haituo-translate-engine.js'), 'utf8');
  assert.match(engineSource, /haituoMyMemoryText\(await moduleExports\.Yp\(r\.href, \{\}, a\)\)/u,
    'the quota check has to sit on the real MyMemory response path, not just next to it');
});

test('credential and cleanup IPC reject webview frames', () => {
  // Executed against the module that registers the channels, exactly like the old slice of haituoIsAppFrame.
  assert.equal(webRoutes.isAppFrame('file:///opt/Haituo/resources/app.asar/renderer/index.html'), true);
  assert.equal(webRoutes.isAppFrame('http://localhost:1234/index.html'), true);
  assert.equal(webRoutes.isAppFrame('https://web.whatsapp.com/'), false);
  assert.equal(webRoutes.isAppFrame('https://web.telegram.org/a/'), false);
  assert.equal(webRoutes.isAppFrame('not a url'), false);
  const source = fs.readFileSync(path.join(root, 'src', 'app', 'js', 'haituo-web-routes.js'), 'utf8');
  // The splice put the guard inline in each handler; the port put it behind guardLoginOrigin/guardClearOrigin,
  // both fed by senderUrl(), which resolves event.senderFrame.url first — the same precedence the splice used.
  assert.match(source, /async function login\(_event, incoming\) \{\s*guardLoginOrigin\(senderUrl\(_event\)\);/u);
  // haituo-workbench.js reaches this route through the bridge, where the request carries no senderFrame, so the
  // clear route reads an injected-token origin as well. What must not change is the order: the guard before any
  // partition is opened, whatever the payload shape.
  const clearAt = source.indexOf('async function clearWorkspaceData(event, body)');
  assert.ok(clearAt >= 0, 'clearWorkspaceData must keep its two-shape signature (string from ipc, object from the bridge)');
  const clearBody = source.slice(clearAt, clearAt + 1400);
  assert.ok(clearBody.indexOf('guardClearOrigin(originOf(event, body));') >= 0, 'the clear route keeps its origin guard');
  assert.ok(clearBody.indexOf('guardClearOrigin(originOf(event, body));') < clearBody.indexOf('session.fromPartition(partition)'),
    'and runs it before any partition is touched');
  assert.match(source, /if \(eventOrRequest\.senderFrame\) return String\(eventOrRequest\.senderFrame\.url \|\| ""\)/u);
  assert.match(source, /return String\(eventOrRequest\.sender\?\.getURL\?\.\(\) \|\| ""\)/u);
});

test('webview gestures must be trusted and foreign navigation leaves the app', () => {
  assert.match(webviewPreload, /const haituoReportGesture = event => \{ if \(!event\?\.isTrusted\) return;/u);
  // The splice registered this on the bundle's guest handler; haituo-child-routes.js owns guest wiring now.
  assert.match(childSource, /guest\.on\("will-navigate", \(navEvent, url\) => \{/u);
  assert.match(childSource, /host === "web\.whatsapp\.com" \|\| host === "web\.telegram\.org" \|\| host\.endsWith\("\.whatsapp\.com"\) \|\| host\.endsWith\("\.telegram\.org"\)/u);
  assert.match(childSource, /blocked webview navigation[\s\S]{0,120}shell\.openExternal\(url\)/u);
});
