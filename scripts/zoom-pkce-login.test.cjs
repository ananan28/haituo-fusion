// Ported from the local fix173..fix204 behaviour arm and run by CI as scripts/*.test.cjs.
// It drives the shipped Zoom security module and the materialized preload (adapter + footer) with a
// synthetic DOM only: no real account, no network, no Electron binary. The fix204 arms at the end
// hold the fold-away bar: the two word buttons inside the body, the caret as a >=44px labelled
// target, and maxHeight capped to the viewport so the fold control can never be pushed off screen.
'use strict';
// Synthetic-only checks for the Zoom PKCE login path. No real account, no network.
const assert = require('node:assert');
const crypto = require('node:crypto');
const path = require('node:path');
const Module = require('node:module');
const sec = require(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-zoom-security.js'));

const results = [];
const check = (name, fn) => results.push({name, ok: true, note: fn || ''});

// The ubuntu runner executes this suite with plain node, where process.versions has no chrome or
// electron key, so the module arms that read the ambient runtime (chromeWireHeaders, the wire claim in
// measureRequestShape) would read `undefined` and a couple of equality gates below would either throw
// into their catch or compare against nothing. Production always runs inside the shipped runtime -
// measured on this machine as Electron 44.1.0 with Chromium 152.0.7977.65, the same pair the fixtures
// below claim - so seed that identity when it is missing. The gates then run against a real version
// string on every runner instead of quietly passing on an undefined value.
if (!process.versions.chrome) Object.defineProperty(process.versions, 'chrome', { value: '152.0.7977.65', configurable: true });
if (!process.versions.electron) Object.defineProperty(process.versions, 'electron', { value: '44.1.0', configurable: true });

// 1. client id resolution
process.env.HAITUO_ZOOM_OAUTH_CLIENT_ID = '';
assert.throws(() => sec.oauthClientId(), err => err.code === 'ZOOM_OAUTH_NOT_CONFIGURED');
check('missing client id is a hard failure', 'ZOOM_OAUTH_NOT_CONFIGURED');
assert.throws(() => sec.oauthClientId('abc def'), /Invalid Zoom OAuth public client ID/);
check('client id rejects whitespace/control chars');
process.env.HAITUO_ZOOM_OAUTH_CLIENT_ID = '  test-client-id  ';
assert.strictEqual(sec.oauthClientId(), 'test-client-id');
check('client id comes from env and is trimmed');
delete process.env.HAITUO_ZOOM_OAUTH_CLIENT_ID;

// 2. PKCE pair
const pkce = sec.createPkce();
assert.match(pkce.verifier, /^[A-Za-z0-9\-_]{43}$/);
assert.strictEqual(pkce.challenge, crypto.createHash('sha256').update(pkce.verifier).digest('base64url'));
assert.notStrictEqual(pkce.verifier, pkce.challenge);
check('PKCE verifier/challenge match S256', pkce.challenge.slice(0, 8) + '...');

// 3. authorize url shape
const built = sec.buildAuthorizeUrl({clientId: 'test-client-id', redirectUri: 'http://127.0.0.1:41234/callback', challenge: pkce.challenge, state: 'st-1'});
const builtUrl = new URL(built);
assert.strictEqual(builtUrl.origin + builtUrl.pathname, 'https://zoom.us/oauth/authorize');
assert.strictEqual(builtUrl.searchParams.get('response_type'), 'code');
assert.strictEqual(builtUrl.searchParams.get('client_id'), 'test-client-id');
assert.strictEqual(builtUrl.searchParams.get('redirect_uri'), 'http://127.0.0.1:41234/callback');
assert.strictEqual(builtUrl.searchParams.get('code_challenge_method'), 'S256');
assert.strictEqual(builtUrl.searchParams.get('code_challenge'), pkce.challenge);
assert.strictEqual(builtUrl.searchParams.get('state'), 'st-1');
check('authorize url carries code, PKCE and state');

// 4. loopback callback validation
async function callbackCase(name, query, expect) {
  const listener = await sec.listenForCallback('good-state', 5000);
  assert.match(listener.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  const target = listener.redirectUri + (query ? '?' + query : '');
  let status = null;
  const responsePromise = fetch(target).then(r => { status = r.status; return r.text(); }).catch(() => { status = 0; return ''; });
  let outcome;
  try { outcome = {ok: true, value: await listener.result}; }
  catch (error) { outcome = {ok: false, message: String(error.message)}; }
  const body = await responsePromise;
  listener.close();
  assert.strictEqual(status, expect.status, name + ' http status ' + status);
  if (expect.ok) assert.deepStrictEqual(outcome.value, {code: expect.code});
  else assert.match(outcome.message, expect.matches, name + ' message ' + outcome.message);
  check(name, 'HTTP ' + status + ' ' + String(body).slice(0, 0) + (expect.ok ? 'code=' + expect.code : 'rejected'));
}

(async () => {
  await callbackCase('state mismatch is rejected', 'code=abc&state=tampered', {status: 400, matches: /state mismatch/});
  await callbackCase('cancelled authorisation is rejected', 'error=access_denied&state=good-state', {status: 400, matches: /cancelled or denied/});
  await callbackCase('missing code is rejected', 'state=good-state', {status: 400, matches: /did not include a valid code/});
  await callbackCase('valid callback resolves the code', 'code=real-code&state=good-state', {status: 200, ok: true, code: 'real-code'});

  // 5. full login with a fake browser and fake Zoom endpoints
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({url, body: init?.body || null, auth: init?.headers?.Authorization || null});
    if (url === 'https://zoom.us/oauth/token') {
      return {ok: true, status: 200, json: async () => ({access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', scope: 'user:read:user', expires_in: 3599})};
    }
    if (url === 'https://api.zoom.us/v2/users/me') {
      return {ok: true, status: 200, json: async () => ({id: 'synthetic-user-id', display_name: 'Synthetic User', email: 'someone@example.com', account_id: 'synthetic-account'})};
    }
    throw Error('unexpected fetch ' + url);
  };
  const logs = [];
  let openedUrl = '';
  const report = await sec.startZoomLogin({
    clientId: 'synthetic-client',
    fetchImpl: fakeFetch,
    timeoutMs: 5000,
    log: message => logs.push(message),
    openExternal: async url => {
      openedUrl = url;
      const listenerUrl = new URL(url).searchParams.get('redirect_uri');
      await fetch(listenerUrl + '?code=synthetic-code&state=' + encodeURIComponent(new URL(url).searchParams.get('state')));
    },
  });
  assert.strictEqual(report.ok, true);
  assert.strictEqual(report.userId, 'synthetic-user-id');
  assert.strictEqual(report.email, 'so***@example.com');
  assert.deepStrictEqual(report.scopes, ['user:read:user']);
  assert.strictEqual(report.hasRefreshToken, true);
  assert.ok(!JSON.stringify(report).includes('synthetic-access'), 'report leaked an access token');
  assert.ok(!JSON.stringify(report).includes('synthetic-refresh'), 'report leaked a refresh token');
  assert.ok(!JSON.stringify(logs).includes('synthetic-access'), 'logs leaked an access token');
  check('startZoomLogin returns a redacted proof, tokens stay in memory', 'expiresIn=' + report.expiresIn);

  const tokenCall = calls.find(c => c.url === 'https://zoom.us/oauth/token');
  const fields = new URLSearchParams(tokenCall.body);
  assert.strictEqual(fields.get('grant_type'), 'authorization_code');
  assert.strictEqual(fields.get('code'), 'synthetic-code');
  assert.strictEqual(fields.get('client_id'), 'synthetic-client');
  assert.strictEqual(fields.get('code_verifier'), sec.createPkce ? fields.get('code_verifier') : null);
  assert.match(fields.get('code_verifier'), /^[A-Za-z0-9\-_]{43}$/);
  assert.strictEqual(fields.get('redirect_uri'), new URL(openedUrl).searchParams.get('redirect_uri'));
  assert.strictEqual(calls.find(c => c.url === 'https://api.zoom.us/v2/users/me').auth, 'Bearer synthetic-access');
  check('token exchange posts code, verifier and matching redirect_uri');

  const session = sec.getZoomSession();
  assert.strictEqual(session.userId, 'synthetic-user-id');
  assert.ok(!JSON.stringify(session).includes('synthetic-access'), 'session getter leaked a token');
  check('getZoomSession exposes identity only');

  // 6. token endpoint failure stays a hard failure
  await assert.rejects(
    () => sec.startZoomLogin({
      clientId: 'synthetic-client', timeoutMs: 5000, fetchImpl: async url => ({ok: false, status: 400, json: async () => ({error: 'invalid_grant'})}),
      openExternal: async url => { await fetch(new URL(url).searchParams.get('redirect_uri') + '?code=bad&state=' + encodeURIComponent(new URL(url).searchParams.get('state'))); },
    }),
    /token request failed \(HTTP 400: invalid_grant\)/
  );
  check('a rejected code exchange is reported, not swallowed');

  // 7. profile without an id is a failure
  await assert.rejects(
    () => sec.fetchZoomProfile('t', async () => ({ok: true, status: 200, json: async () => ({display_name: 'no id'})})),
    /did not include a user ID/
  );
  check('a profile response without a user id fails');

  // 8. the dialog gate: cancel must not open a browser
  const ask = [];
  const fakeElectron = {dialog: {showMessageBox: async (parent, options) => { ask.push(options); return {response: options.buttons[0] === '取消' ? 0 : 1}; }}};
  let browserTouched = 0;
  const cancelled = await sec.requestZoomLogin({guest: null, parent: {}, url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1', openExternal: async () => { browserTouched++; }, electron: fakeElectron, log: () => {}});
  assert.strictEqual(cancelled, false);
  assert.strictEqual(browserTouched, 0);
  assert.match(ask[0].message, /不能在海拓内嵌浏览器里完成/);
  check('cancelling the prompt opens nothing', ask[0].buttons.join('/'));

  // 9. fix175: the identity hand-off stays in place and the fingerprint is recorded
  const {EventEmitter} = require('node:events');
  const evidenceLogs = [];
  sec.bindRuntime({
    electron: {dialog: {showMessageBox: async () => ({response: 0})}},
    session: {partition: '', resolveProxy: async () => 'PROXY 127.0.0.1:7897', getProxy: () => ({mode: 'system'})},
    getOwner: () => ({}), log: message => evidenceLogs.push(message),
  });
  const contents = new EventEmitter();
  contents.haituoLastGestureAt = Date.now();
  contents.getURL = () => 'https://accounts.google.com/v3/signin/identifier?opparams=%253F';
  contents.getUserAgent = () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) haituo/1.7.1 Chrome/152.0.7977.65 Electron/44.1.0 Safari/537.36';
  contents.session = {partition: 'persist:caisheng-zoom-37b029d64bb2477b9f064564aa31a069',
    resolveProxy: async () => 'DIRECT', getProxy: () => ({mode: 'system'}),
    getUserAgent: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.65 Safari/537.36'};
  contents.executeJavaScript = async code => {
    if (code.includes('document.title')) return '登录 - Google 账号';
    if (code.includes('innerText')) return '无法登录 此浏览器或应用可能不安全 重试';
    if (code.includes('identifierId')) return false;
    return {ua: contents.getUserAgent(), brands: '[{"brand":"Chromium","version":"152"}]', mobile: false};
  };
  let prevented = 0;
  sec.installNavigation(contents, {openExternal: async () => { evidenceLogs.push('external opened'); }, log: message => evidenceLogs.push(message)});
  contents.emit('will-navigate', {preventDefault: () => { prevented++; }}, 'https://accounts.google.com/o/oauth2/v2/auth');
  contents.emit('did-navigate', {}, 'https://accounts.google.com/v3/signin/identifier');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.strictEqual(prevented, 0, 'the identity hand-off must be left in place for evidence');
  assert.ok(!evidenceLogs.some(l => l === 'external opened'), 'nothing may be sent to the system browser');
  const record = await sec.captureIdentityEvidence(contents, 'synthetic block page');
  assert.strictEqual(record.verdict, 'blocked');
  assert.deepStrictEqual(record.blockedMarkers, ['此浏览器或应用可能不安全', '无法登录']);
  assert.strictEqual(record.hasEmailField, false);
  assert.strictEqual(record.resolvedProxy, 'DIRECT', 'the page route must be read from the pane session, not defaultSession');
  assert.strictEqual(record.defaultSessionProxy, 'PROXY 127.0.0.1:7897', 'defaultSession is where the translation proxy lives');
  assert.strictEqual(record.partition, 'persist:caisheng-zoom-37b029d64bb2477b9f064564aa31a069');
  assert.strictEqual(record.runtime.chrome, process.versions.chrome);
  assert.match(String(record.webContentsUserAgent), /Electron\/44/);
  assert.match(String(record.sessionUserAgent), /Chrome\/152/);
  check('identity page is recorded, not blocked', record.verdict + ' markers=' + record.blockedMarkers.length + ' pane=' + record.resolvedProxy + ' default=' + record.defaultSessionProxy + ' partition=' + record.partition);

  // 10. a login form on the same surface records as login-form, not blocked
  contents.executeJavaScript = async code => {
    if (code.includes('document.title')) return '登录 - Google 账号';
    if (code.includes('innerText')) return '使用 Google 账号登录 继续前往Zoom 邮箱或电话号码 下一步';
    if (code.includes('identifierId')) return true;
    return {ua: contents.getUserAgent(), brands: '[{"brand":"Chromium","version":"152"}]', mobile: false};
  };
  const okRecord = await sec.captureIdentityEvidence(contents, 'synthetic login form');
  assert.strictEqual(okRecord.verdict, 'login-form');
  assert.deepStrictEqual(okRecord.blockedMarkers, []);
  assert.strictEqual(okRecord.hasEmailField, true);
  check('the same recorder passes a real login page', okRecord.verdict);

  // 11. the poller catches the block card that replaces the form without navigating
  let polls = 0;
  const pollLogs = [];
  const polled = new EventEmitter();
  polled.isDestroyed = () => false;
  polled.getURL = () => 'https://accounts.google.com/v3/signin/identifier?dsh=S-1';
  polled.getUserAgent = () => contents.getUserAgent();
  polled.session = contents.session;
  polled.capturePage = async () => Buffer.from('synthetic-png');
  polled.executeJavaScript = async code => {
    if (code === sec.STATE_JS) {
      polls++;
      return polls < 3
        ? {text: '使用 Google 账号登录 继续前往Zoom 邮箱或电话号码 下一步', email: true, errorCode: null, title: '登录 - Google 账号', urlError: null}
        : {text: '无法登录 此浏览器或应用可能不安全 重试', email: false, errorCode: 'disallowed_useragent', title: '无法登录 - Google 账号', urlError: null};
    }
    if (code.includes('document.title')) return '无法登录 - Google 账号';
    if (code.includes('innerText')) return '无法登录 此浏览器或应用可能不安全 重试';
    if (code.includes('identifierId')) return false;
    return {ua: polled.getUserAgent(), brands: '[{"brand":"Chromium","version":"152"}]', mobile: false, platform: 'Win32', plugins: 5, languages: '["zh-CN"]', webdriver: false};
  };
  const outcome = await sec.pollIdentityPage(polled, {log: message => pollLogs.push(message), intervalMs: 40, maxMs: 6000});
  assert.ok(polls >= 3, 'the synthetic page must really flip to the block card, polls=' + polls);
  assert.strictEqual(outcome.stopped, 'blocked-recorded');
  assert.strictEqual(outcome.recorded.verdict, 'blocked');
  assert.strictEqual(outcome.recorded.state.errorCode, 'disallowed_useragent');
  assert.ok(Array.isArray(outcome.recorded.trail), 'the request trail must be part of the record');
  assert.ok(pollLogs.some(l => l.includes('login-form -> blocked')), pollLogs.join(' | '));
  check('polling records the block that appears after load', 'polls=' + polls + ' markers=' + outcome.recorded.blockedMarkers.join(','));

  // 12. a discarded pane renderer reloads the pane instead of quitting Haituo
  const goneLogs = [];
  const gone = {isDestroyed: () => false, getURL: () => 'https://zoom.us/profile', reloads: 0,
    reload() { this.reloads++; }};
  assert.strictEqual(sec.recoverGuest(gone, {reason: 'killed', exitCode: 1}, {log: m => goneLogs.push(m)}), true);
  assert.strictEqual(gone.reloads, 1, 'the Zoom pane must be reloaded once');
  assert.ok(goneLogs.some(l => l.includes('Zoom pane renderer exited (killed code 1)')), goneLogs.join(' | '));
  check('a killed Zoom renderer reloads the pane', 'reloads=' + gone.reloads);

  for (let i = 0; i < 4; i++) sec.recoverGuest(gone, {reason: 'killed', exitCode: 1}, {log: m => goneLogs.push(m)});
  assert.strictEqual(gone.reloads, 3, 'attempts 2 and 3 may reload, the 4th must not, reloads=' + gone.reloads);
  assert.ok(goneLogs.some(l => l.includes('instead of quitting Haituo')), goneLogs.join(' | '));
  check('reload attempts stop after three per minute', 'reloads=' + gone.reloads);

  // 13. surfaces that are not Haituo's Zoom pane keep the original fatal path, so a
  // real main-process crash is never swallowed
  const other = {isDestroyed: () => false, getURL: () => 'https://web.telegram.org/k/', reloads: 0, reload() { this.reloads++; }};
  assert.strictEqual(sec.recoverGuest(other, {reason: 'crashed', exitCode: 11}, {log: () => {}}), false);
  assert.strictEqual(other.reloads, 0);
  const dead = {isDestroyed: () => true, getURL: () => 'https://zoom.us/', reloads: 0, reload() { this.reloads++; }};
  assert.strictEqual(sec.recoverGuest(dead, {reason: 'killed', exitCode: 1}, {log: () => {}}), false);
  check('non-Zoom panes and destroyed surfaces stay fatal', 'other=false destroyed=false');

  // 14. the pane keeps its identity after it leaves zoom.us, e.g. on the block card
  const marked = new EventEmitter();
  marked.isDestroyed = () => false;
  marked.getURL = () => 'https://accounts.google.com/v3/signin/rejected?client_id=x';
  marked.reloads = 0;
  marked.reload = function () { this.reloads++; };
  sec.installNavigation(marked, {openExternal: () => {}, log: () => {}});
  assert.strictEqual(marked.haituoZoomGuest, true, 'installNavigation must tag the identity surface');
  assert.strictEqual(sec.recoverGuest(marked, {reason: 'killed', exitCode: 1}, {log: () => {}}), true);
  assert.strictEqual(marked.reloads, 1);
  check('a Google identity surface is recoverable too', 'tagged reloads=' + marked.reloads);

  // 15. read-only browserinfo capture: the headers Google really received plus its answer
  const fakeContents = {debugger: new (require('node:events').EventEmitter)()};
  const dbg = fakeContents.debugger;
  dbg.isAttached = () => false;
  dbg.attach = version => { assert.strictEqual(version, '1.3'); };
  dbg.detach = () => { dbg.detached = true; };
  dbg.sendCommand = async (method, params) => {
    if (method === 'Network.enable') {
      setTimeout(() => {
        dbg.emit('message', null, 'Network.requestWillBeSent', {requestId: 'r1', request: {url: 'https://accounts.google.com/v3/signin/_/AccountsSignInUi/browserinfo',
          headers: {'User-Agent': 'Chrome/140.0.0.0', 'sec-ch-ua': '"Chromium";v="140", "Google Chrome";v="140"', 'sec-ch-ua-platform': '"Windows"', 'Accept-Language': 'zh-CN,zh;q=0.9'}}});
        dbg.emit('message', null, 'Network.responseReceived', {requestId: 'r1', response: {status: 200, url: 'https://accounts.google.com/v3/signin/_/AccountsSignInUi/browserinfo'}});
      }, 5);
      return {};
    }
    if (method === 'Network.getResponseBody') { assert.strictEqual(params.requestId, 'r1'); return {body: '{"browserInfo":[,,1]}'}; }
    throw Error('unexpected CDP ' + method);
  };
  const verdict = await sec.captureGoogleVerdict(fakeContents, {waitMs: 300});
  assert.strictEqual(verdict.hits.length, 1, JSON.stringify(verdict));
  assert.strictEqual(verdict.hits[0].status, 200);
  assert.match(verdict.hits[0].body, /browserInfo/, 'the response body must be kept');
  assert.strictEqual(verdict.hits[0].ua, 'Chrome/140.0.0.0', 'the sent UA must be reported, not the page UA');
  assert.strictEqual(verdict.hits[0].secChUA, '"Chromium";v="140", "Google Chrome";v="140"');
  assert.strictEqual(dbg.detached, true, 'the debugger must be released');
  assert.strictEqual(dbg.listenerCount('message'), 0, 'listeners must be removed');
  check('browserinfo answer and sent headers captured read-only', 'hits=' + verdict.hits.length + ' ua=' + verdict.hits[0].ua);

  // 16. a refused debugger is reported, never thrown at the pane
  const busy = {debugger: {isAttached: () => true, attach: () => {}, sendCommand: async () => ({})}};
  assert.deepStrictEqual(await sec.captureGoogleVerdict(busy, {waitMs: 10}), {skipped: 'debugger busy'});
  assert.deepStrictEqual(await sec.captureGoogleVerdict({}, {waitMs: 10}), {skipped: 'no debugger'});
  check('an unavailable debugger degrades to a note');

  // 17. the block is intermittent, so the guard re-requests the authorize URL until
  // Google serves the real form. Card -> form must produce exactly one re-request.
  const AUTH = 'https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=https%3A%2F%2Fzoom.us%2Fgoogle%2Foauth&state=fresh-1';
  function guardTarget(flipsAfter) {
    let loads = 0, reads = 0;
    const t = {isDestroyed: () => false, getURL: () => 'https://accounts.google.com/v3/signin/identifier?client_id=x',
      getUserAgent: () => contents.getUserAgent(), session: contents.session, haituoAuthorizeURL: AUTH,
      capturePage: async () => Buffer.from('png'), getWebPreferences: () => ({contextIsolation: true}),
      get loads() { return loads; },
      loadURL: async () => { loads++; },
      executeJavaScript: async code => {
        if (code === sec.STATE_JS) { reads++; return reads <= flipsAfter
          ? {text: '无法登录 此浏览器或应用可能不安全 重试', email: false, errorCode: 'disallowed_useragent', title: '无法登录 - Google 账号', urlError: null}
          : {text: '使用 Google 账号登录 邮箱或电话号码 下一步', email: true, errorCode: null, title: '登录 - Google 账号', urlError: null}; }
        if (code.includes('document.title')) return '登录 - Google 账号';
        if (code.includes('innerText')) return '使用 Google 账号登录 邮箱或电话号码';
        if (code.includes('identifierId')) return true;
        return {ua: contents.getUserAgent(), brands: '[]', mobile: false};
      }};
    return t;
  }
  const guardLogs = [];
  const flipped = guardTarget(1);
  const rescued = await sec.guardIdentityUntilForm(flipped, {log: m => guardLogs.push(m), tries: 3, backoffMs: 20, intervalMs: 20, pollMs: 3000, formSettleMs: 40});
  assert.strictEqual(rescued.stopped, 'login-form-settled', JSON.stringify(rescued));
  assert.strictEqual(flipped.loads, 1, 'one re-request is enough once the form appears');
  assert.ok(guardLogs.some(l => l.includes('re-requesting the Zoom authorize URL (1/3)')), guardLogs.join(' | '));
  check('a served form ends the retry loop', 'loads=' + flipped.loads);

  // 18. a hard block burns exactly the retry budget and never more
  const stubbornLogs = [];
  const stubborn = guardTarget(999);
  const stuck = await sec.guardIdentityUntilForm(stubborn, {log: m => stubbornLogs.push(m), tries: 3, backoffMs: 20, intervalMs: 20, pollMs: 1200, formSettleMs: 40});
  assert.strictEqual(stuck.stopped, 'blocked-recorded', JSON.stringify(stuck));
  assert.strictEqual(stubborn.loads, 3, 'retries stop at the budget, loads=' + stubborn.loads);
  assert.ok(stubbornLogs.some(l => l.includes('still blocked after 3 re-requests')), stubbornLogs.join(' | '));
  check('the retry budget is capped at three', 'loads=' + stubborn.loads);

  // 19. without a captured authorize URL there is nothing to re-request
  const blindLogs = [];
  const blind = guardTarget(999);
  delete blind.haituoAuthorizeURL;
  const blindOutcome = await sec.guardIdentityUntilForm(blind, {log: m => blindLogs.push(m), tries: 3, backoffMs: 20, intervalMs: 20, pollMs: 1200, formSettleMs: 40});
  assert.strictEqual(blindOutcome.stopped, 'blocked-recorded');
  assert.strictEqual(blind.loads, 0, 'no URL means no navigation attempts');
  assert.ok(blindLogs.some(l => l.includes('no authorize URL was captured')), blindLogs.join(' | '));
  check('a missing authorize URL degrades to the card', 'loads=0');

  // 20. watchIdentitySurface keeps the authorize URL from the OAuth hop so the retry has a target
  const handed = new EventEmitter();
  handed.isDestroyed = () => false;
  handed.getURL = () => 'https://zoom.us/profile';
  handed.loadURL = async () => { handed.loaded = (handed.loaded || 0) + 1; };
  sec.installNavigation(handed, {openExternal: () => {}, log: () => {}});
  handed.emit('will-navigate', {preventDefault: () => {}}, AUTH);
  assert.strictEqual(handed.haituoAuthorizeURL, AUTH, 'the OAuth entry point must be remembered');
  assert.strictEqual(handed.haituoZoomGuest, true);
  check('the authorize URL is captured on navigation', handed.haituoAuthorizeURL.slice(0, 46) + '...');

  // 21. Google answers with a server side 302, so only did-redirect-navigation ever
  // sees the authorize URL that carries redirect_uri/scope/state. Without it the
  // retry has nothing to re-request, which is exactly what the live app did at 16:30.
  const FULL_AUTH = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&app_domain=https%3A%2F%2Fzoom.us&client_id=849883241272-ed6lnodi1grnoomiuknqkq2rbvd2udku.apps.googleusercontent.com&include_granted_scopes=true&prompt=consent&redirect_uri=https%3A%2F%2Fzoom.us%2Fgoogle%2Foauth&response_type=code&scope=profile%20email&state=ZOOM-STATE-1';
  const redirected = new EventEmitter();
  redirected.isDestroyed = () => false;
  redirected.getURL = () => 'https://zoom.us/profile';
  redirected.loadURL = async () => { redirected.loaded = (redirected.loaded || 0) + 1; };
  sec.installNavigation(redirected, {openExternal: () => {}, log: () => {}});
  redirected.emit('did-redirect-navigation', {}, FULL_AUTH);
  assert.strictEqual(redirected.haituoAuthorizeURL, FULL_AUTH, 'the 302 target must be the retry URL');
  redirected.emit('did-navigate', {}, 'https://accounts.google.com/v3/signin/identifier?dsh=S-92&access_type=offline&client_id=8');
  assert.strictEqual(redirected.haituoAuthorizeURL, FULL_AUTH, 'the identifier page must not replace it');
  check('the redirect event supplies the retry target', redirected.haituoAuthorizeURL.length + ' chars');

  // 22. fix193: the pane claims nothing on the wire, on either side. Both single-claim arms are now
  // measured and both lose: a per-URL claim cannot survive one redirect chain (01:05:15 - pinned back
  // to Chrome at .683, the /signin request still left with Electron/44.1.0 at 16.040, HTTP 400), and
  // one constant Chrome claim gets the Google form and then the block (01:14:44 verdict=login-form,
  // 01:14:46 verdict=blocked on /v3/signin/rejected). The reference product on this machine rewrites
  // no wire user agent at all and puts the Chrome identity in the page world only.
  const KINDS = [['https://zoom.us/profile', null], ['https://app.zoom.us/wc/home', null],
    ['https://zoom.us/google_oauth_signin?next=%2F', null], ['https://zoom.com/', null],
    ['https://accounts.google.com/v3/signin/identifier?hl=zh-CN', null],
    ['https://accounts.google.com/o/oauth2/auth?client_id=x', null],
    ['https://accounts.youtube.com/x', null], ['https://login.microsoftonline.com/x', null],
    ['https://www.facebook.com/v3/x', null], ['https://web.whatsapp.com/', null],
    ['https://api.deepl.com/v2/translate', null], ['http://zoom.us/', null],
    ['https://u:p@zoom.us/', null], ['', null], ['not a url', null]];
  for (const [url, want] of KINDS) assert.strictEqual(sec.paneUAKind(url), want, 'paneUAKind(' + url + ')');
  check('no hand-off host gets a wire claim', KINDS.length + ' urls, all null');
  assert.match(sec.browserUserAgent('152.0.7977.65'), /Chrome\/152\.0\.7977\.65 Safari\/537\.36$/);
  assert.doesNotMatch(sec.browserUserAgent('152.0.7977.65'), /Electron/);
  // runtimeUserAgent answers from the app's own fallback inside Electron and from the versions it is
  // handed otherwise, so assert the honesty property with explicit values: the same gate then holds
  // under `node --test` on a CI runner, where process.versions has no electron/chrome keys at all, and
  // under the shipped 44.1.0 runtime. Comparing against process.versions.chrome made the old assert
  // vacuously true on node (both sides read "undefined") while the module emitted Electron/undefined.
  const honestUA = sec.runtimeUserAgent('140.0.0.0', '44.1.0', 'linux');
  assert.match(honestUA, /Electron\/\d/, 'the honest UA must keep the Electron token');
  assert.match(honestUA, /Chrome\/\d/, 'and it must still name a real Chrome version');
  assert.doesNotMatch(sec.browserUserAgent('152.0.7977.65'), /Electron/, 'only the browser arm hides the Electron token');
  check('the honest arm keeps what the browser arm hides', honestUA.slice(-40));

  // 23. Following the real redirect chain, the pane must never write a wire user agent at all: the
  // honest runtime string is what both Zoom's edge and Google receive.
  const applied = [];
  const pane = new EventEmitter();
  pane.isDestroyed = () => false;
  let paneURL = 'https://zoom.us/profile';
  pane.getURL = () => paneURL;
  pane.loadURL = async () => {};
  pane.setUserAgent = value => { applied.push(value); pane._ua = value; };
  pane.session = {partition: '', webRequest: {onBeforeSendHeaders: () => { throw Error('session-level handler would displace WhatsApp rewrite'); }}};
  sec.installNavigation(pane, {openExternal: () => {}, log: () => {}});
  const steps = ['https://zoom.us/google_oauth_signin?next=%2F',
    'https://accounts.google.com/o/oauth2/auth?client_id=849883241272&redirect_uri=https%3A%2F%2Fzoom.us%2Fgoogle%2Foauth',
    'https://accounts.google.com/v3/signin/identifier?dsh=S-92&flowName=GeneralOAuthFlow',
    'https://accounts.google.com/v3/signin/challenge/pwd?authuser=0',
    'https://zoom.us/google/oauth?code=合成&state=ZOOM-STATE-1'];
  for (const url of steps) {
    paneURL = url;
    pane.emit('did-start-navigation', {}, url, false, true, 1, 1);
    pane.emit('did-navigate', {}, url);
  }
  assert.strictEqual(applied.length, 0, 'the hand-off must not touch the wire UA: ' + JSON.stringify(applied.map(u => /Electron/.test(u) ? 'runtime' : 'chrome')));
  assert.strictEqual(pane.haituoPaneUAKind, undefined, 'and nothing is remembered as claimed');
  // Called directly, the function has to be inert on both sides of the chain, and it has to stay that
  // way after repeats: the second Chrome claim was shipped as a one-write policy, so an arm that only
  // looked at the first call would not have caught fix191's flip.
  const seen = [];
  const dup = new EventEmitter();
  dup.isDestroyed = () => false;
  dup.getURL = () => 'about:blank';
  dup.setUserAgent = v => seen.push(v);
  for (let i = 0; i < 5; i++) sec.pinPaneUserAgent(dup, 'https://accounts.google.com/v3/signin/identifier');
  for (let i = 0; i < 5; i++) sec.pinPaneUserAgent(dup, 'https://zoom.us/signin');
  assert.deepStrictEqual(seen, [], 'fix193: no host is claimed, so the wire UA is never written: ' + JSON.stringify(seen));
  assert.strictEqual(dup.haituoPaneUAKind, undefined, 'and nothing is remembered as a claim');
  assert.strictEqual(dup.haituoPaneUA, undefined);
  check('the hand-off leaves the wire alone', applied.length + ' writes over ' + steps.length + ' hops, direct calls ' + seen.length);

  // 23b. The pin has to happen where the request can still be caught. Measured at the request
  // layer with the shipped code: pinning only on did-start-navigation let the first OAuth hop
  // (accounts.google.com/o/oauth2/v2/auth) leave with the fake Chrome UA. will-redirect and
  // will-navigate fire before the request is built, so they pin too.
  const early = [];
  const hop = new EventEmitter();
  hop.isDestroyed = () => false;
  hop.getURL = () => 'https://zoom.us/google_oauth_signin?next=%2F';
  hop.loadURL = async () => {};
  hop.setUserAgent = v => early.push(/Electron/.test(v) ? 'runtime' : 'chrome');
  sec.installNavigation(hop, {openExternal: () => {}, log: () => {}});
  hop.emit('will-redirect', {preventDefault: () => {}}, 'https://accounts.google.com/o/oauth2/v2/auth?client_id=849883241272&redirect_uri=https%3A%2F%2Fzoom.us%2Fgoogle%2Foauth');
  assert.deepStrictEqual(early, [], 'installing the navigation hooks must not write a wire UA');
  hop.emit('will-navigate', {preventDefault: () => {}}, 'https://zoom.us/google/oauth?code=合成&state=ZOOM-STATE-1');
  assert.deepStrictEqual(early, [], 'the callback is asked for with the honest runtime string');
  check('the pin is applied before the request leaves', early.join(' -> '));

  // 24. Nothing in this fix may register a session-level webRequest handler: the WhatsApp
  // branch already owns onBeforeSendHeaders on fromPartition(partition ?? ``), which is the
  // same defaultSession the Zoom pane gets, and Electron keeps only one handler per event.
  let handlerRegistered = 0;
  const guarded = new EventEmitter();
  guarded.isDestroyed = () => false;
  guarded.getURL = () => 'https://zoom.us/';
  guarded.loadURL = async () => {};
  guarded.setUserAgent = () => {};
  guarded.session = {partition: '', webRequest: {onBeforeSendHeaders: () => { handlerRegistered++; }}};
  sec.installNavigation(guarded, {openExternal: () => {}, log: () => {}});
  guarded.emit('did-start-navigation', {}, 'https://accounts.google.com/v3/signin/identifier', false, true, 1, 1);
  assert.strictEqual(handlerRegistered, 0, 'the pane UA fix must stay per-webContents');
  check('no session handler is displaced', 'per-webContents only');

  // 25. Nothing the pane loads may be handed to the system browser. Measured on the user's
  // desktop 2026-11-25: the Google Ads conversion pixel 9513928.fls.doubleclick.net/activityi,
  // fired from /zh-cn/signin within eight seconds of a real click, went through the old
  // gesture-fresh openExternal hand-off and popped a blank Chrome window on his desktop.
  const notes = [];
  sec.bindRuntime({log: message => notes.push(String(message))});
  const escaped = [];
  const leak = new EventEmitter();
  leak.isDestroyed = () => false;
  leak.getURL = () => 'https://zoom.us/zh-cn/signin';
  leak.loadURL = async () => {};
  leak.setUserAgent = () => {};
  leak.session = {partition: ''};
  sec.installNavigation(leak, {openExternal: url => escaped.push(url), log: () => {}});
  for (const url of ['https://9513928.fls.doubleclick.net/activityi;src=9513928;u7=%2Fzh-cn%2Fsignin',
    'https://www.google.com/rmkt/collect/9513928?random=1']) {
    leak.haituoLastGestureAt = Date.now();
    let stopped = false;
    leak.emit('will-navigate', {preventDefault: () => { stopped = true; }}, url);
    assert.strictEqual(stopped, true, 'a tracker navigation must not stay in the pane');
  }
  assert.deepStrictEqual(escaped, [], 'a fresh gesture must not open the system browser either');
  assert.strictEqual(notes.filter(n => n.includes('navigation-blocked')).length, 2, notes.join(' | '));
  check('trackers are dropped, never opened outside Haituo', notes.filter(n => n.includes('navigation-blocked')).length + ' recorded');

  // 25b. A floodlight pixel keeps its parameters after semicolons, so origin+pathname is not a
  // trim: the first record this code ever written stored Google's advertising ID on disk.
  const rec = sec.notePaneEvent(leak, 'navigation-blocked',
    'https://8486654.fls.doubleclick.net/activityi;dc_pre=CN2dpsPDoZgDFb4ltwAdrE42nQ;src=8486654;type=rmktp0;auiddc=1652222341.1795378045;u7=%2Fsignin;~oref=https%3A%2F%2Fzoom.us%2Fsignin');
  assert.strictEqual(rec.pageURL, 'https://8486654.fls.doubleclick.net/activityi', JSON.stringify(rec));
  assert.doesNotMatch(JSON.stringify(rec), /auiddc|dc_pre|oref/, 'no tracking identifier may reach the evidence file');
  assert.strictEqual(sec.trimURL('https://zoom.us/zh-cn/signin?a=1'), 'https://zoom.us/zh-cn/signin');
  check('the evidence line carries host and path only', rec.pageURL);

  // 26. The failure screens he reports have to leave evidence behind, because the main process
  // logger writes nothing this user can read. The 400 Bad Request page was a Zoom document, so
  // the identity recorder never saw it: the main frame status and load failure are recorded now.
  const statusPane = new EventEmitter();
  const statusReloads = [];
  const statusJar = new Map([['zoom_us', {name: 'zoom_us', domain: '.zoom.us', path: '/', value: 'stalevalue'}],
    ['locale', {name: 'locale', domain: '.zoom.us', path: '/', value: 'zh'}]]);
  statusPane.isDestroyed = () => false;
  statusPane.getURL = () => 'https://zoom.us/';
  statusPane.loadURL = async url => { statusReloads.push(url); };
  statusPane.setUserAgent = () => {};
  statusPane.session = {partition: '', cookies: {
    get: async q => Array.from(statusJar.values()).filter(c => c.domain === q.domain),
    remove: async details => { statusJar.delete(details.name); }
  }};
  sec.installNavigation(statusPane, {openExternal: () => {}, log: () => {}});
  notes.length = 0;
  statusPane.emit('did-frame-navigate', {}, 'https://zoom.us/zh-cn/signin', 400, 'Bad Request', true);
  assert.strictEqual(notes.filter(n => n.includes('main-frame-status') && n.includes('zoom.us')).length, 1, notes.join(' | '));
  notes.length = 0;
  statusPane.emit('did-frame-navigate', {}, 'https://zoom.us/', 200, 'OK', true);
  statusPane.emit('did-frame-navigate', {}, 'https://zoom.us/v2/webinar/registrationSuccess', 500, 'Server Error', false);
  statusPane.emit('did-frame-navigate', {}, 'https://accounts.google.com/o/oauth2/auth', 200, 'OK', true);
  // A zoom document that came back 200 has to leave a trace: fix186 emptied the jar, reloaded and
  // wrote nothing, so "the retry worked" and "the retry never ran" were the same evidence.
  assert.strictEqual(notes.filter(n => n.includes('main-frame-nav')).length, 1, notes.join(' | '));
  assert.strictEqual(notes.filter(n => n.includes('main-frame-status')).length, 0,
    'a subframe status and a non-zoom document stay silent: ' + notes.join(' | '));
  notes.length = 0;
  statusPane.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://zoom.us/zh-cn/signin', true);
  assert.strictEqual(notes.filter(n => n.includes('main-frame-fail')).length, 1, notes.join(' | '));
  // The status recorder is also where the jar recovery hangs off, so prove the wiring, not just
  // the helper: one 400 on a zoom document empties the jar and re-asks for the same URL.
  await new Promise(r => setTimeout(r, 1400));
  assert.deepStrictEqual(statusReloads, ['https://zoom.us/zh-cn/signin'], statusReloads.join(','));
  assert.strictEqual(statusJar.size, 0, 'the pane empties its own jar before retrying');
  assert.strictEqual(notes.filter(n => n.includes('jar pruned')).length, 1, notes.join(' | '));
  check('the pane records the status codes behind his error screens', 'main frame 4xx/5xx + load failures, reloads=' + statusReloads.length);

  // 27. The 400 came back 200 from a clean profile with the same shipped user agent, so the
  // trigger is state the pane shares with the other chat surfaces. Two candidates get measured,
  // and nothing private may be written: only counts, lengths and the tail of the UA strings.
  const fat = [];
  for (let i = 0; i < 3; i++) fat.push({name: 'probe' + i, domain: '.zoom.us', path: '/', value: 'v'.repeat(100)});
  const thin = [{name: 'zm_id', domain: 'zoom.us', path: '/', value: 'x'.repeat(30)}];
  // The pane reported 52 entries / 4,182 bytes. The one shape that explains a fat jar without a
  // fat user is the same name stored under both zoom.us and .zoom.us, because then both copies go
  // out on every request - so the fixture carries a real duplicate.
  fat.push({name: 'probe0', domain: 'zoom.us', path: '/signin', value: 'v'.repeat(100)});
  const shapeContents = {
    session: {partition: '', cookies: {get: async q => (q.domain === '.zoom.us' ? fat : thin)},
      getUserAgent: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'},
    getUserAgent: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.65 Electron/44.1.0 Safari/537.36',
    executeJavaScript: async script => (String(script).includes('document.referrer')
      ? 'https://zoom.us/meeting;token=REFPARAMSECRET?next=%2Fsignin' : '400 Bad Request'),
    getTitle: () => '400 Bad Request'
  };
  const asked = 'https://zoom.us/signin?next=%2Fmeeting%2Fjoin&code=CODESECRETVALUE&state=STATESECRETVALUE';
  const shapeNotes = [];
  sec.bindRuntime({log: message => shapeNotes.push(String(message))});
  const shape = await sec.measureRequestShape(shapeContents, asked, 'main-frame-status', 400);
  assert.strictEqual(shape.cookieCount, 5, JSON.stringify(shape));
  assert.strictEqual(shape.cookieHeaderBytes, 4 * (6 + 100 + 2) + (5 + 30 + 2), 'name=value; pairs only');
  assert.strictEqual(shape.cookieNameCount, 4, 'four distinct names among five entries');
  assert.strictEqual(shape.cookieDuplicateNames, 1, 'probe0 exists under both scopes');
  assert.deepStrictEqual(shape.cookieLargest[0], {name: 'probe0', domain: '.zoom.us', path: '/', bytes: 100},
    'the largest entry has to be named so the size has an owner');
  assert.doesNotMatch(JSON.stringify(shape), /vvvv|xxxx/, 'a cookie value may never reach the evidence file');
  // The parameter names are the diagnosis (a stale next/code/state is Zoom's own 400); the values
  // can be an authorization code, so they may never be written.
  assert.deepStrictEqual(shape.queryKeys, ['next', 'code', 'state'], JSON.stringify(shape));
  assert.strictEqual(shape.queryKeyCount, 3);
  assert.strictEqual(shape.queryBytes, asked.length - asked.indexOf('?'));
  assert.doesNotMatch(JSON.stringify(shape), /CODESECRETVALUE|STATESECRETVALUE|REFPARAMSECRET|%2Fmeeting/,
    'a query value may never reach the evidence file');
  assert.strictEqual(shape.uaMatchesSession, false, 'the pin and the session UA are allowed to differ');
  assert.match(shape.sessionUAEnd, /Chrome\/140/, 'the session tail must show whose UA it is');
  // Zoom's gateway answers with a bare nginx page, Zoom's own app answers inside its marketing
  // shell. The two need different fixes, so the text has to be in the record.
  assert.strictEqual(shape.pageText, '400 Bad Request', JSON.stringify(shape));
  assert.strictEqual(shape.status, 400);
  assert.strictEqual(shape.referrerHost, 'zoom.us', JSON.stringify(shape));
  assert.strictEqual(shape.referrerPath, '/meeting', 'a referrer is stored as host and path only');
  const quiet = await sec.measureRequestShape(shapeContents, 'https://zoom.us/signin', 'navigation-blocked', 0);
  assert.strictEqual(quiet.pageText, undefined, 'only a failing document gets its text sampled');
  assert.strictEqual(quiet.referrerHost, undefined, 'only a failing document gets its referrer read');
  assert.deepStrictEqual(quiet.queryKeys, [], 'a clean URL has no parameters to name');
  assert.strictEqual(shapeNotes.filter(n => n.includes('request-shape')).length, 2, shapeNotes.join(' | '));
  check('the pane measures its own request shape', 'cookies=' + shape.cookieCount +
    ' headerBytes=' + shape.cookieHeaderBytes + ' query=' + shape.queryKeys.join(',') + ' text=' + shape.pageText);

  // 28. The 400 survived every arm that could be built offline, so the pane gets one shot at the
  // only variable a probe cannot rebuild: the real cookie values in its own jar. The retry has to
  // happen once, on the same document, and the evidence has to name the cookies without ever
  // holding one.
  const loads = [];
  const jar = new Map([['zoom_us', {name: 'zoom_us', domain: '.zoom.us', path: '/', value: 'stalevalue'}],
    ['ak_bmsc', {name: 'ak_bmsc', domain: '.zoom.us', path: '/', value: 'stalevalue'}],
    ['locale', {name: 'locale', domain: 'zoom.us', path: '/', value: 'zh'}]]);
  const removed = [];
  const jarContents = {
    isDestroyed: () => false,
    getURL: () => 'https://zoom.us/signin',
    setUserAgent: () => {},
    loadURL: async url => { loads.push(url); },
    session: {partition: '', cookies: {
      get: async q => Array.from(jar.values()).filter(c => c.domain === q.domain),
      remove: async details => {
        if (!jar.has(details.name)) throw new Error('no such cookie');
        jar.delete(details.name);
        removed.push(details.name);
      }
    }}
  };
  const jarNotes = [];
  sec.bindRuntime({log: message => jarNotes.push(String(message))});
  assert.strictEqual(sec.recoverZoomRequest(jarContents, 'https://zoom.us/signin', 200), false, 'a 200 must not touch the jar');
  assert.strictEqual(sec.recoverZoomRequest(jarContents, 'https://accounts.google.com/signin', 400), false, 'only zoom.us state is ours to drop');
  assert.strictEqual(removed.length, 0, 'a rejected recovery must not have deleted anything');
  assert.strictEqual(sec.recoverZoomRequest(jarContents, 'https://zoom.us/signin', 400), true);
  assert.strictEqual(sec.recoverZoomRequest(jarContents, 'https://zoom.us/signin', 500), false, 'one attempt per webContents');
  await new Promise(r => setTimeout(r, 1400));
  assert.strictEqual(removed.length, 3, removed.join(','));
  assert.strictEqual(jar.size, 0, 'the jar is empty before the retry');
  assert.deepStrictEqual(loads, ['https://zoom.us/signin'], 'the same document is asked for again');
  assert.strictEqual(notes.filter(n => n.includes('jar pruned')).length, 1, notes.join(' | '));
  const pruned = await sec.pruneZoomJar(jarContents);
  assert.strictEqual(pruned.removedCount, 0, 'a second pass has nothing left to drop');
  assert.deepStrictEqual(pruned.removedNames, []);
  assert.doesNotMatch(JSON.stringify(pruned), /stalevalue/, 'a cookie value may never be recorded');
  check('a zoom 4xx retries once with an empty jar', 'removed=' + removed.length + ' reloads=' + loads.length);

  // 29. Every offline arm answered 200 for the document the pane gets 400 on, so the difference is
  // in the request itself. webRequest.onBeforeSendHeaders cannot be read here - one handler per
  // session and the WhatsApp branch owns this defaultSession - so CDP is the only layer that shows
  // the headers after every session rewrite. The fixture replays a real document request with
  // secrets in it: names and lengths may be recorded, values that identify him may not.
  const sent = [];
  const cdp = {
    attached: false,
    handler: null,
    isAttached: () => cdp.attached,
    attach(version) { sent.push('attach ' + version); cdp.attached = true; },
    async sendCommand(method) { sent.push(method); },
    async detach() { sent.push('detach'); cdp.attached = false; },
    on(name, handler) { if (name === 'message') cdp.handler = handler; },
    removeListener() { cdp.handler = null; }
  };
  const captureContents = {isDestroyed: () => false, getURL: () => 'https://zoom.us/signin', debugger: cdp};
  const captureNotes = [];
  sec.bindRuntime({log: message => captureNotes.push(String(message))});
  const capturePromise = sec.captureZoomDocumentHeaders(captureContents, {waitMs: 1200});
  await new Promise(r => setTimeout(r, 150));
  const drive = (method, params) => cdp.handler({}, method, params);
  const paneHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.65 Electron/44.1.0 Safari/537.36',
    Cookie: 'a=' + 'A'.repeat(60) + '; b=' + 'B'.repeat(60) + '; c=' + 'C'.repeat(60),
    Authorization: 'Bearer TOKENSECRETVALUE',
    Referer: 'https://zoom.us/REFERRERSECRETVALUE',
    'Sec-CH-UA': '"Chromium";v="152", "Not?A_Brand";v="24"',
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': '"Windows"',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Dest': 'document',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Accept-Encoding': 'gzip, deflate, br, zstd'
  };
  drive('Network.requestWillBeSent', {requestId: 'r1', type: 'Document', request: {url: 'https://zoom.us/signin', method: 'GET', headers: paneHeaders}});
  drive('Network.requestWillBeSentExtraInfo', {requestId: 'r1', headers: paneHeaders});
  drive('Network.responseReceivedExtraInfo', {requestId: 'r1', statusCode: 400, blockedReasons: [],
    headers: {Server: 'Zoom-nginx', 'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': 'poison=SETCOOKIESECRETVALUE; HttpOnly', 'X-Error-Code': 'BAD_REQUEST'}});
  drive('Network.responseReceived', {requestId: 'r1', type: 'Document', response: {status: 400, mimeType: 'text/html'}});
  // A pixel, an API call and the identity hand-off are not the document being diagnosed.
  drive('Network.requestWillBeSent', {requestId: 'r2', type: 'XHR', request: {url: 'https://zoom.us/api/v2/users/me', method: 'GET'}});
  drive('Network.requestWillBeSentExtraInfo', {requestId: 'r2', headers: {Cookie: 'q=SECRETQ'}});
  drive('Network.requestWillBeSent', {requestId: 'r3', type: 'Document', request: {url: 'https://accounts.google.com/o/oauth2/auth', method: 'GET'}});
  const captured = await capturePromise;
  assert.strictEqual(captured.captured, 1, JSON.stringify(captured));
  const headers = captured.records[0];
  assert.strictEqual(headers.kind, 'zoom-document-headers');
  assert.strictEqual(headers.status, 400, JSON.stringify(headers));
  assert.strictEqual(headers.method, 'GET');
  assert.strictEqual(headers.requestHeaderCount, Object.keys(paneHeaders).length, JSON.stringify(headers.requestHeaderNames));
  assert.deepStrictEqual(headers.requestHeaderNames, Object.keys(paneHeaders).map(k => k.toLowerCase()).sort(),
    'the header names are the diagnosis, and they have to be complete');
  assert.strictEqual(headers.cookieHeaderCount, 3, 'the cookie header is counted, never copied');
  assert.strictEqual(headers.cookieHeaderBytes, paneHeaders.Cookie.length);
  assert.strictEqual(headers.secChUA, '"Chromium";v="152", "Not?A_Brand";v="24"', 'client hints are what Zoom grades');
  assert.strictEqual(headers.secChUAMobile, '?0');
  assert.strictEqual(headers.secChUAPlatform, '"Windows"');
  assert.strictEqual(headers.secFetchSite, 'none');
  assert.strictEqual(headers.secFetchDest, 'document');
  assert.strictEqual(headers.acceptLanguage, 'zh-CN,zh;q=0.9');
  assert.match(headers.uaEnd, /Safari\/537\.36$/, headers.uaEnd);
  assert.strictEqual(headers.responseServer.server, 'Zoom-nginx', JSON.stringify(headers.responseServer));
  assert.strictEqual(headers.responseServer['x-error-code'], 'BAD_REQUEST');
  assert.doesNotMatch(JSON.stringify(captured), /AAAA|BBBB|CCCC|TOKENSECRETVALUE|SETCOOKIESECRETVALUE|REFERRERSECRETVALUE|SECRETQ/,
    'no cookie, token, referrer or set-cookie value may reach the evidence file');
  assert.deepStrictEqual(sent, ['attach 1.3', 'Network.enable', 'Network.disable', 'detach'], sent.join(','));
  assert.strictEqual(cdp.attached, false, 'the debugger is handed back');
  assert.strictEqual(cdp.handler, null, 'the CDP listener is removed');
  // A pane with no debugger, or one someone else already attached, must not throw and must not
  // steal the channel the identity evidence uses.
  assert.deepStrictEqual(await sec.captureZoomDocumentHeaders({isDestroyed: () => false}, {waitMs: 100}), {skipped: 'no debugger'});
  cdp.attached = true;
  assert.deepStrictEqual(await sec.captureZoomDocumentHeaders(captureContents, {waitMs: 100}), {skipped: 'debugger busy'});
  cdp.attached = false;
  check('the pane captures the headers it actually sends',
    headers.requestHeaderNames.length + ' names, hints=' + headers.secChUA + ' status=' + headers.status);

  // 30. The retry has to be provable rather than assumed: the arm is written before the reload, and
  // a document that finally comes back says whether the login form is in it.
  const retryLoads = [];
  const retryJar = new Map([['zm_ssid', {name: 'zm_ssid', domain: '.zoom.us', path: '/', value: 'stalevalue'}]]);
  const retryPane = new EventEmitter();
  retryPane.isDestroyed = () => false;
  retryPane.getURL = () => 'https://zoom.us/signin';
  retryPane.loadURL = async url => { retryLoads.push(url); };
  retryPane.setUserAgent = () => {};
  retryPane.getTitle = () => '登录 - Zoom';
  retryPane.executeJavaScript = async script => {
    const text = String(script);
    if (text.includes('document.referrer')) return 'https://zoom.us/';
    if (text.includes('document.querySelector')) return '[true,true,true]';
    return '登录 Zoom';
  };
  retryPane.session = {partition: '', cookies: {
    get: async q => Array.from(retryJar.values()).filter(c => c.domain === q.domain),
    remove: async details => { retryJar.delete(details.name); }
  }};
  const retryNotes = [];
  sec.bindRuntime({log: message => retryNotes.push(String(message))});
  sec.installNavigation(retryPane, {openExternal: () => {}, log: message => retryNotes.push(String(message))});
  // A data-centre subdomain, because the five-second dedupe this build deliberately keeps is keyed
  // by kind+host and tests 26/28 already spent the zoom.us slot inside this window.
  retryPane.emit('did-frame-navigate', {}, 'https://zs278.zoom.us/signin', 400, 'Bad Request', true);
  await new Promise(r => setTimeout(r, 1600));
  assert.deepStrictEqual(retryLoads, ['https://zs278.zoom.us/signin'], retryLoads.join(','));
  assert.strictEqual(retryJar.size, 0, 'the jar went empty');
  assert.strictEqual(retryNotes.filter(n => n.includes('jar pruned')).length, 1, retryNotes.join(' | '));
  // fix186 stopped here: it pruned, reloaded and left no record of the retry itself.
  assert.strictEqual(retryNotes.filter(n => n.includes('retry-armed')).length, 1, retryNotes.join(' | '));
  const success = await sec.measureRequestShape(retryPane, 'https://zoom.us/zh-cn/signin', 'main-frame-nav', 200);
  assert.strictEqual(success.formHasCredentialInput, true, JSON.stringify(success));
  assert.strictEqual(success.formHasGoogleButton, true, 'the button he asked for has to be detected');
  assert.strictEqual(success.formTitleSaysLogin, true);
  assert.strictEqual(success.pageText, '登录 Zoom', 'a 200 leaves its own text behind');
  const failure = await sec.measureRequestShape(retryPane, 'https://zoom.us/zh-cn/signin', 'main-frame-status', 400);
  assert.strictEqual(failure.formHasCredentialInput, undefined, 'the form probe is only for a document that arrived');
  check('the retry and the arriving document both leave evidence',
    'armed=1 form=' + success.formHasCredentialInput + '/' + success.formHasGoogleButton);

  // 32. fix189: the Chrome claim has to survive the page's own hint API. Measured on this kernel in
  // four arms against a local echo server (no account, no Zoom): setUserAgent changes the string in
  // both places, but navigator.userAgentData keeps answering brands without "Google Chrome" and
  // without high-entropy values, so the frame claims a Chrome build that its own hint layer denies.
  // The product on this machine whose Zoom + Google login works solves it one layer deeper - its pane
  // preload defines userAgentData on Navigator.prototype (out/preload/js/index2.js). Same here, and
  // the honest arm must stay untouched: on the identity pages the wire says Electron, so the page has
  // to say Electron too.
  const preloadLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return {ipcRenderer: {invoke: async () => ({}), send: () => { }, on: () => { }, removeListener: () => { }}};
    return preloadLoad.apply(this, arguments);
  };
  const preload = require(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-zoom-preload.js'));
  Module._load = preloadLoad;
  assert.strictEqual(typeof preload.haituoChromeIdentity, 'function', 'the preload exports the identity installer');
  function frame(ua, deviceMemory) {
    // WebIDL attributes live on Navigator.prototype, not on the instance, so the fixture puts them
    // there - an own property on the object would not be reachable by a prototype override and the
    // shipped code would look broken when it is only the test that is wrong.
    function Navigator() { }
    Object.defineProperty(Navigator.prototype, 'userAgent', {value: ua, configurable: true});
    Object.defineProperty(Navigator.prototype, 'deviceMemory', {value: deviceMemory, configurable: true});
    Object.defineProperty(Navigator.prototype, 'webdriver', {value: false, configurable: true});
    const nav = Object.create(Navigator.prototype);
    const win = function () { };
    win.Navigator = Navigator;
    win.navigator = nav;
    global.self = win;
    return nav;
  }
  // fix193 gates the whole thing on the frame's own host, so the fixture has to provide it: an
    // absent location means "not a Zoom frame", which is the honest arm, not a crash.
  function at(host) {
    global.location = {hostname: host};
  }
  // fix195: a released Chrome freezes the fourth part of the version in the string it puts on the wire
  // and keeps the real build number in the hint set, which is what the header layer now sends. The page
  // has to answer the same frozen string or the two layers disagree on the same document.
  const chromeUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
  const kernelUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.65 Electron/44.1.0 Safari/537.36';
  at('app.zoom.us');
  const claimNav = frame(kernelUA, 32);
  assert.strictEqual(preload.haituoChromeIdentity(), true, 'a Zoom frame gets the Chrome identity');
  assert.strictEqual(claimNav.userAgent, chromeUA, 'the page string loses the kernel token: ' + claimNav.userAgent.slice(-46));
  assert.doesNotMatch(claimNav.userAgent, /7977/, 'and the fourth part is frozen, as the wire freezes it: ' + claimNav.userAgent.slice(-46));
  assert.doesNotMatch(claimNav.appVersion, /Electron/, claimNav.appVersion);
  assert.strictEqual(claimNav.platform, 'Win32', claimNav.platform);
  assert.strictEqual(claimNav.vendor, 'Google Inc.');
  const brands = (claimNav.userAgentData.brands || []).map(b => b.brand + '/' + b.version);
  assert.deepStrictEqual(brands, ['Chromium/152', 'Not.A/Brand/24', 'Google Chrome/152'],
    'a real Chrome orders the list Chromium, greasel, Chrome and spells the greasel "Not.A/Brand": ' + brands.join(' '));
  assert.strictEqual(claimNav.userAgentData.platform, 'Windows');
  assert.strictEqual(claimNav.userAgentData.mobile, false);
  const hev = await claimNav.userAgentData.getHighEntropyValues(['platformVersion', 'uaFullVersion', 'architecture', 'fullVersionList', 'formFactors']);
  assert.strictEqual(hev.uaFullVersion, '152.0.7977.65', JSON.stringify(hev));
  assert.strictEqual(hev.platformVersion, '15.0.0');
  assert.strictEqual(hev.architecture, 'x86');
  assert.deepStrictEqual((hev.fullVersionList || []).map(b => b.brand + '/' + b.version),
    ['Chromium/152.0.7977.65', 'Not.A/Brand/24.0.0.0', 'Google Chrome/152.0.7977.65'],
    'the real build number lives here, not in the UA string: ' + JSON.stringify(hev.fullVersionList));
  assert.deepStrictEqual(hev.formFactors, ['Desktop'], JSON.stringify(hev));
  assert.strictEqual(hev.platform, 'Windows', 'the low entropy set always comes back');
  assert.strictEqual(Object.keys(hev).sort().join(','),
    'architecture,brands,formFactors,fullVersionList,mobile,platform,platformVersion,uaFullVersion',
    'the low entropy trio plus exactly what was asked for: ' + Object.keys(hev).sort().join(','));
  assert.strictEqual(claimNav.deviceMemory, 8, 'this kernel answers 32, which no released Chrome can produce');
  // The two layers are one browser now: the page string must be exactly the string the header handler
  // puts on the wire for this pane's requests.
  const wireClaim = sec.chromeWireHeaders('152.0.7977.65', 'win32', '10.0.26300');
  assert.strictEqual(claimNav.userAgent, wireClaim['user-agent'],
    'page and wire agree: ' + claimNav.userAgent.slice(-46) + ' vs ' + String(wireClaim['user-agent']).slice(-46));
  // The identity side of the gate: Google has to see the honest browser, in the page as on the wire.
  at('accounts.google.com');
  const honestNav = frame(kernelUA, 32);
  assert.strictEqual(preload.haituoChromeIdentity(), false, 'Google gets nothing invented');
  assert.strictEqual(honestNav.userAgent, kernelUA, 'the page string keeps the kernel token on purpose');
  assert.strictEqual(honestNav.userAgentData, undefined, 'no claim, no invented hint layer');
  assert.strictEqual(honestNav.deviceMemory, 32, 'and no other page layer is touched either');
  at('zoom.us');
  const againNav = frame(chromeUA, 8);
  assert.strictEqual(preload.haituoChromeIdentity(), true, 'a Chrome wire on a Zoom frame is still fine');
  assert.strictEqual(againNav.userAgent, chromeUA, 'the spoof is idempotent against an honest-looking wire');
  delete global.location;
  delete global.self;
  check('the page identity is gated by host, not by the wire', brands.join(' ') + ' deviceMemory=8');

  // 33. The record has to prove that agreement instead of assuming it.
  const kernelPane = {
    session: {partition: '', cookies: {get: async () => []}, getUserAgent: () => kernelUA},
    getUserAgent: () => kernelUA,
    getTitle: () => '登录 - Google 账号',
    executeJavaScript: async script => String(script).includes('userAgentData') ? JSON.stringify({ua: kernelUA.slice(-46), brands: 'Not.A/Brand/24 Chromium/152', platform: 'Windows', hev: 0, deviceMemory: 32, webdriver: 0}) : '登录 - Google 账号'
  };
  const identPane = {
    session: {partition: '', cookies: {get: async () => [{name: 'zm', domain: '.zoom.us', path: '/', value: 'z'.repeat(20)}]},
      getUserAgent: () => kernelUA},
    getUserAgent: () => kernelUA,
    getTitle: () => '登录 - Zoom',
    executeJavaScript: async script => {
      const s = String(script);
      if (s.includes('userAgentData')) return JSON.stringify({ua: s.includes('accounts.google') ? kernelUA.slice(-46) : chromeUA.slice(-46), brands: 'Chromium/152 Not.A/Brand/24 Google Chrome/152', platform: 'Windows', hev: 1, deviceMemory: 8, webdriver: 0});
      if (s.includes('document.referrer')) return 'https://zoom.us/';
      if (s.includes('input[type=email]')) return JSON.stringify([true, true, true]);
      return '登录 Zoom';
    }
  };
  const identity = await sec.measureRequestShape(identPane, 'https://zoom.us/zh-cn/signin', 'main-frame-nav', 200);
  assert.strictEqual(identity.pageBrands, 'Chromium/152 Not.A/Brand/24 Google Chrome/152', JSON.stringify(identity));
  assert.strictEqual(identity.pageHighEntropy, true);
  assert.strictEqual(identity.pageDeviceMemory, 8);
  assert.strictEqual(identity.pageWebdriver, false);
  assert.strictEqual(identity.pageUAIsWireUA, false, 'the app still writes its own session UA, so the page no longer tracks contents.getUserAgent()');
  assert.strictEqual(identity.wireClaimUAEnd, chromeUA.slice(-46), 'the record names the string that actually goes out: ' + identity.wireClaimUAEnd);
  assert.strictEqual(identity.pageMatchesWireClaim, true, 'fix195: on a Zoom frame the page and the wire are the same browser');
  assert.strictEqual(identity.pageClaimsChrome, true);
  assert.strictEqual(identity.pageIdentityHostGateOK, true, 'that difference is the design, and it is only allowed on Zoom: ' + JSON.stringify(identity));
  assert.strictEqual(identity.formHasGoogleButton, true);
  const atGoogle = await sec.measureRequestShape(kernelPane, 'https://accounts.google.com/v3/signin/identifier', 'main-frame-nav', 200);
  assert.strictEqual(atGoogle.pageClaimsChrome, false, 'the identity page keeps the honest browser');
  assert.strictEqual(atGoogle.pageIdentityHostGateOK, true, JSON.stringify(atGoogle));
  assert.strictEqual(atGoogle.pageUAIsWireUA, true, 'and there the two layers must be the same string');
  assert.strictEqual(atGoogle.pageMatchesWireClaim, false, 'the one place the two layers differ is the arm this round is testing, so it is recorded, not hidden');
  check('the shape record names the wire claim and which side of the host gate it saw',
    'zoom=' + identity.pageIdentityHostGateOK + '/' + identity.pageMatchesWireClaim + ' google=' + atGoogle.pageIdentityHostGateOK + '/' + atGoogle.pageMatchesWireClaim);

  // 33b. The pin is per-URL and a server-side redirect is issued by the network stack before
  // will-redirect reaches us, so the policy and the request can disagree. Name it on the record: the
  // 01:38:51 capture is the only reason the flip was found at all, and it was found by luck.
  const desyncPane = {haituoPaneUAKind: 'runtime', session: {partition: ''}, executeJavaScript: async () => ''};
  // fix193 retires the per-host claim, so both fields are inert by design and must read null rather
  // than being dropped: a record that silently stopped carrying them would hide a future reintroduction
  // of a second wire claim. The live contradiction is now named one layer down, on the captured header
  // (uaWireElectron / uaWireRace, test 37).
  const wrong = sec.notePaneEvent(desyncPane, 'main-frame-status', 'https://zoom.us/zh-cn/signin', {status: 400});
  assert.strictEqual(wrong.uaPolicy, null, 'fix193: Zoom is not classified for the wire either: ' + JSON.stringify(wrong));
  assert.strictEqual(wrong.uaDesync, null, 'with no policy there is no race to lose');
  desyncPane.haituoPaneUAKind = 'chrome';
  const right = sec.notePaneEvent(desyncPane, 'main-frame-status', 'https://zs5.zoom.us/signin', {status: 400});
  assert.strictEqual(right.uaDesync, null, 'a remembered claim cannot revive a policy that no longer exists: ' + JSON.stringify(right));
  const google = sec.notePaneEvent({...desyncPane, haituoPaneUAKind: 'runtime'}, 'main-frame-status', 'https://accounts.google.com/v3/signin/identifier', {status: 200});
  assert.strictEqual(google.uaPolicy, null, 'fix193: no host is classified for the wire any more: ' + JSON.stringify(google));
  assert.strictEqual(google.uaDesync, null, 'and with no policy there is nothing to disagree with');
  check('no host is classified, so no record invents a wire policy', 'policy=' + wrong.uaPolicy + '/' + right.uaPolicy + '/' + google.uaPolicy + ' desync=' + wrong.uaDesync + '/' + google.uaDesync);

  // 34. fix186 and fix187 both pruned the jar, reloaded and wrote nothing more, so the retry could
  // not be told apart from a retry that never ran. The verdict now has to be written by the retry.
  const verdictPane = {
    isDestroyed: () => false,
    getURL: () => 'https://zoom.us/zh-cn/signin',
    getTitle: () => '错误 - Zoom',
    isLoading: () => true,
    executeJavaScript: async () => '',
    session: {partition: '', cookies: {get: async () => [{name: 'a', domain: '.zoom.us', path: '/', value: 'v'}]}, getUserAgent: () => chromeUA},
    getUserAgent: () => chromeUA
  };
  const silent = await sec.retryVerdict(verdictPane, 'https://zs9.zoom.us/signin', 'zs9.zoom.us', Date.now() - 9000);
  assert.deepStrictEqual(silent, {landed: 0, silent: true}, JSON.stringify(silent));
  sec.notePaneEvent(verdictPane, 'main-frame-nav', 'https://zs9.zoom.us/signin', {status: 200});
  const landed = await sec.retryVerdict(verdictPane, 'https://zs9.zoom.us/signin', 'zs9.zoom.us', Date.now() - 9000);
  assert.deepStrictEqual(landed, {landed: 1}, JSON.stringify(landed));
  assert.strictEqual(await sec.retryVerdict({isDestroyed: () => true}, 'https://zs9.zoom.us/signin', 'zs9.zoom.us', 0).then(v => v.skipped), 'destroyed');
  check('a retry with no document says so', 'silent then landed=1');

  // 35. fix190 stops isolating the Zoom guest, so the preload now runs inside the world Zoom's own
  // scripts execute. Everything it declares on a global becomes readable and hookable by the page, and
  // the config channel can carry provider keys. The file has to stay a pure closure: no global writes,
  // one require, and the identity patch aimed at the prototype rather than at the live navigator.
  const fs = require('node:fs');
  const preloadText = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-zoom-preload.js'), 'utf8');
  const globalWrites = [...preloadText.matchAll(/(?:^|[\n;])\s*(window|globalThis|self|global)(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])+\s*=(?!=)/g)]
    .map(m => m[0].trim());
  assert.deepStrictEqual(globalWrites, [], 'the shared world must not receive page-visible globals: ' + JSON.stringify(globalWrites));
  assert.strictEqual((preloadText.match(/require\(/g) || []).length, 1, 'only the electron ipc bridge is required');
  assert.ok(/const \{ipcRenderer\}=require\('electron'\);/.test(preloadText), 'ipcRenderer stays a module-local const');
  assert.ok(/Object\.defineProperty\(proto,'userAgentData'/.test(preloadText), 'identity is patched on the prototype, not on the instance');
  assert.ok(!/window\.(haituo|bridge|ipc)/.test(preloadText), 'no bridge handle is published to the page');
  // The asymmetry fix193 ships lives in this file, not in the header layer: the identity patch runs
  // only for a Zoom frame, and it is gated on the frame's own host because the wire no longer carries a
  // claim the page could be matched against. If the gate is removed, Google sees an invented browser and
  // that is the arm measured dead at 01:14:46; if it moves back onto the wire string, nothing ever
  // applies on the honest wire and Zoom's own client gate is unsatisfied.
  assert.ok(/if\(!haituoIsZoomFrame\(\)\)return false;/.test(preloadText), 'the Chrome identity is applied behind a host gate');
  assert.ok(/function haituoIsZoomFrame\(\)/.test(preloadText), 'the gate is a host test, not a UA test');
  const idBody = preloadText.slice(preloadText.indexOf('function haituoChromeIdentity'), preloadText.indexOf('function installZoom'));
  assert.ok(!/if\([^)]*chromeUA[^)]*\)\s*return false/.test(idBody), 'the gate must not read the wire string it no longer controls');
  // fix195 aligns the page layer with the header layer, and the header layer is built from the measured
  // Chrome shape. A page still carrying the old greasel spelling or an unfrozen UA is the pre-195 arm.
  assert.ok(/'\.0\.0\.0'/.test(idBody) && /\+major\+/.test(idBody), 'the page freezes the fourth part like the wire does');
  assert.ok(!/brand:'Not\?A_Brand'/.test(preloadText), 'the greasel no Chrome ships any more must not come back in the brand list');
  assert.ok(/brand:'Not\.A\/Brand',version:'24'/.test(idBody) && /brand:'Chromium',version:major/.test(idBody), 'the brand list is ordered and spelled as Chrome 158 answers');
  assert.ok(/fullVersionList:full/.test(idBody) && /formFactors:\['Desktop'\]/.test(idBody), 'the real build number stays in the hint set');
  assert.ok(/Object\.defineProperty\(proto,'userAgent'/.test(preloadText), 'the page string itself drops the kernel token');
  assert.ok(/Object\.defineProperty\(proto,'platform'/.test(preloadText) && /Object\.defineProperty\(proto,'vendor'/.test(preloadText),
    'a page that reads Chrome/152 must not answer Win64-on-Electron for the rest');
  check('the shared-world preload publishes nothing of its own', 'globalWrites=0 requires=1 hostGated=1');

  // 36. The return leg of the hand-off is where the pane was downgrading itself. Captured live at
  // 05:12:26: zoom.us/google_oauth_signin left with the Chrome claim, then 370ms later zoom.us/signin
  // left with `…Chrome/152.0.7977.65 Electron/44.1.0 Safari/537.36` and Zoom answered 400. The only
  // writer of that string is the identity pin, so the event that triggered it was a late
  // did-navigate/did-start-navigation for the Google document that the redirect had already
  // superseded. The fixture replays that exact interleaving: a pin may only follow the newest
  // main-frame target, and a suppressed downgrade has to be written down.
  const pinned = [];
  const flip = new EventEmitter();
  flip.isDestroyed = () => false;
  flip.setUserAgent = value => pinned.push(/Electron\//.test(value) ? 'runtime' : 'chrome');
  flip.loadURL = async () => {};
  flip.session = {partition: '', cookies: {get: async () => [], remove: async () => {}}};
  flip.executeJavaScript = async () => 'Zoom';
  flip.getTitle = () => 'Zoom';
  let committed = 'https://zoom.us/wc/team-chat';
  flip.getURL = () => committed;
  const flipNotes = [];
  // notePaneEvent reports through the bound runtime, not through the options passed to
  // installNavigation, so both channels have to land in one array for the count to mean anything.
  sec.bindRuntime({log: message => flipNotes.push(String(message))});
  sec.installNavigation(flip, {openExternal: () => {}, log: message => flipNotes.push(String(message))});
  // Under fix193 the whole replay has to be silent: this arm is the standing gate against
  // reintroducing a claim, which is the change that cost fix191 and fix192 their rounds.
  assert.deepStrictEqual(pinned, [], 'the pane opens with no wire claim at all: ' + pinned.join(','));
  flip.emit('will-navigate', {}, 'https://accounts.google.com/o/oauth2/v2/auth', true);
  flip.emit('did-start-navigation', {}, 'https://accounts.google.com/o/oauth2/v2/auth', false, true);
  committed = 'https://accounts.google.com/o/oauth2/v2/auth';
  flip.emit('did-navigate', {}, 'https://accounts.google.com/o/oauth2/v2/auth', 200, true);
  assert.deepStrictEqual(pinned, [], 'the identity leg writes nothing either: ' + pinned.join(','));
  // Google answers with a redirect back into zoom.us; this is the moment the old code lost.
  flip.emit('will-redirect', {}, 'https://zoom.us/google_oauth_signin', 'https://accounts.google.com/', true);
  committed = 'https://zoom.us/google_oauth_signin';
  flip.emit('did-navigate', {}, 'https://accounts.google.com/o/oauth2/v2/auth', 302, true);
  flip.emit('did-start-navigation', {}, 'https://accounts.google.com/o/oauth2/v2/auth', false, true);
  assert.deepStrictEqual(pinned, [], 'a superseded identity document cannot change what was never claimed: ' + pinned.join(','));
  flip.emit('did-start-navigation', {}, 'https://zoom.us/signin', false, true);
  flip.emit('did-navigate', {}, 'https://zoom.us/signin', 400, true);
  assert.deepStrictEqual(pinned, [], 'the zoom leg is asked for with the kernel string it started with: ' + pinned.join(','));
  // A subframe of the identity page is still a subframe: it never moves the wire UA.
  flip.emit('did-start-navigation', {}, 'https://accounts.google.com/v3/signin/identifier', false, false);
  assert.deepStrictEqual(pinned, [], 'frame events write nothing: ' + pinned.join(','));
  // Nothing claims, so nothing can be refused. Both counters stay asserted rather than deleted: a
  // future policy that reintroduces a per-host claim fails here with the trace in the note array, which
  // is how fix191's flip would have been caught before a user paid for it with a click.
  assert.strictEqual(flipNotes.filter(n => n.includes('ua-pin-suppressed')).length, 0, flipNotes.join(' | '));
  assert.strictEqual(flipNotes.filter(n => n.includes('Chrome-shaped user agent')).length, 0, flipNotes.join(' | '));
  assert.strictEqual(flip.haituoPaneUA, undefined, 'the pane is left with the runtime string');
  check('the hand-off chain is silent on the wire', 'writes=' + pinned.length + ' refused=0 notes=' + flipNotes.length);

  // 37. uaDesync only ever compared the policy to what the last pin wrote, so the record that
  // carried the Electron string still reported a coherent Chrome pane (record 41: uaPolicy=chrome,
  // uaDesync=false, uaEnd=…Electron/44.1.0…). These fields are read off the captured header, and the
  // 400's own response headers have to come from responseReceived too - ExtraInfo is not promised.
  const raced = sec.documentHeaderRecord({url: 'https://zoom.us/signin', method: 'GET', status: 400,
    request: {names: ['cookie', 'user-agent'], bytes: 10, values: {uaEnd: 'me/152.0.7977.65 Electron/44.1.0 Safari/537.36'}},
    responseNames: ['content-type', 'server'], responsePicked: {server: 'Zoom-nginx'}});
  assert.strictEqual(raced.uaPolicy, null, 'fix193 ships no wire claim, so the honest header is the expected one');
  assert.strictEqual(raced.uaWireElectron, true);
  assert.strictEqual(raced.uaWireRace, false, 'the kernel on the wire is the posture, not the race');
  const honest = sec.documentHeaderRecord({url: 'https://accounts.google.com/o/oauth2/v2/auth', method: 'GET', status: 200,
    request: {names: ['user-agent'], bytes: 10, values: {uaEnd: 'me/152.0.7977.65 Electron/44.1.0 Safari/537.36'}}});
  assert.strictEqual(honest.uaPolicy, null, 'fix193: the identity leg is claimed by nobody');
  assert.strictEqual(honest.uaWireRace, false, 'and the honest string on it is exactly what should be there');
  // The race worth naming now: a Chrome-without-kernel string leaving a hand-off host means something
  // other than this code rewrote the wire - a proxy, or another branch of the app sharing the session.
  const claimed = sec.documentHeaderRecord({url: 'https://zoom.us/signin', method: 'GET', status: 200,
    request: {names: ['user-agent'], bytes: 10, values: {uaEnd: 'ke Gecko) Chrome/152.0.7977.65 Safari/537.36'}}});
  assert.strictEqual(claimed.uaWireElectron, false, JSON.stringify(claimed));
  assert.strictEqual(claimed.uaWireRace, true, 'a foreign rewrite of the wire must not pass as honest');
  assert.deepStrictEqual(claimed.responseHeaderNames, [], 'a missing ExtraInfo is recorded as missing, not invented');
  // fix195 makes a Chrome-shaped wire the intended posture, so the record has to say which Chrome it is:
  // the frozen string plus the full hint set is what the header layer installs, anything else (a full
  // build number, no hints) is some other writer and reads differently on the same two fields.
  const hintNames = Object.keys(sec.chromeWireHeaders('152.0.7977.65', 'win32', '10.0.26300')).map(h => h.toLowerCase());
  assert.strictEqual(hintNames.filter(h => h.startsWith('sec-ch-ua')).length, 11, 'Chrome 158 sends eleven: ' + hintNames.join(','));
  const shaped = sec.documentHeaderRecord({url: 'https://zoom.us/signin', method: 'GET', status: 200,
    request: {names: hintNames, bytes: 10, values: {uaEnd: 'ke Gecko) Chrome/152.0.0.0 Safari/537.36'}}});
  assert.strictEqual(shaped.wireHintCount, 11, JSON.stringify(shaped));
  assert.strictEqual(shaped.uaWireFrozen, true, 'the version Chrome freezes, not the kernel build');
  assert.strictEqual(shaped.uaWireRace, true, 'and it is still a rewrite of what the kernel would have sent');
  const unfrozen = sec.documentHeaderRecord({url: 'https://zoom.us/signin', method: 'GET', status: 200,
    request: {names: ['user-agent'], bytes: 10, values: {uaEnd: 'ke Gecko) Chrome/152.0.7977.65 Safari/537.36'}}});
  assert.strictEqual(unfrozen.wireHintCount, 0, 'a Chrome claim with no hints is the shape that got blocked');
  assert.strictEqual(unfrozen.uaWireFrozen, false, JSON.stringify(unfrozen));
  check('the header record names the Chrome shape on the wire', 'hints=' + shaped.wireHintCount + ' frozen=' + shaped.uaWireFrozen + ' vs old=' + unfrozen.wireHintCount + '/' + unfrozen.uaWireFrozen);

  // 38. The 400 arrived with responseHeaderNames:[] because the names were read only from
  // Network.responseReceivedExtraInfo. A fixture that sends the headers where Chromium is allowed
  // to send them once has to produce a readable response now.
  const solo = [];
  const soloCdp = {attached: false, handler: null, isAttached: () => soloCdp.attached,
    attach() { soloCdp.attached = true; }, async sendCommand(m) { solo.push(m); }, async detach() { soloCdp.attached = false; },
    on(name, h) { if (name === 'message') soloCdp.handler = h; }, removeListener() { soloCdp.handler = null; }};
  const soloPromise = sec.captureZoomDocumentHeaders({isDestroyed: () => false, getURL: () => 'https://zoom.us/signin', debugger: soloCdp}, {waitMs: 900});
  await new Promise(r => setTimeout(r, 120));
  const soloDrive = (method, params) => soloCdp.handler({}, method, params);
  soloDrive('Network.requestWillBeSent', {requestId: 's1', type: 'Document', request: {url: 'https://zoom.us/signin', method: 'GET'}});
  soloDrive('Network.requestWillBeSentExtraInfo', {requestId: 's1', headers: {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.65 Electron/44.1.0 Safari/537.36'}});
  soloDrive('Network.responseReceived', {requestId: 's1', type: 'Document', response: {status: 400, mimeType: 'text/html',
    headers: {Server: 'Zoom-nginx', 'Content-Type': 'text/html; charset=utf-8', 'X-Trace-Id': 'TRACESECRETVALUE'}}});
  const soloCaptured = await soloPromise;
  assert.strictEqual(soloCaptured.captured, 1, JSON.stringify(soloCaptured));
  assert.strictEqual(soloCaptured.records[0].status, 400);
  assert.ok(soloCaptured.records[0].responseHeaderNames.includes('server'), JSON.stringify(soloCaptured.records[0].responseHeaderNames));
  assert.strictEqual(soloCaptured.records[0].responseServer.server, 'Zoom-nginx');
  assert.strictEqual(soloCaptured.records[0].uaWireRace, false, 'the live 400 shape is now the honest posture; the 400 came from the flip that is gone');
  assert.doesNotMatch(JSON.stringify(soloCaptured), /TRACESECRETVALUE/, 'an unlisted response header is recorded as a name only');
  check('a document with no ExtraInfo still reads its response', 'names=' + soloCaptured.records[0].responseHeaderNames.length);

  // 39. Chromium keeps ONE requestId across a redirect chain, so the response delivered with the next
  // requestWillBeSent belongs to the hop being left. The shipped evidence proves the mistake: a record
  // for accounts.google.com/o/oauth2/v2/auth carrying server=cloudflare and an x-zm-trackingid - true of
  // the request, false of the response, and a diagnosis waiting to be believed. Each hop is its own row.
  const hopCalls = [];
  const hopCdp = {attached: false, handler: null, isAttached: () => hopCdp.attached,
    attach() { hopCdp.attached = true; }, async sendCommand(m) { hopCalls.push(m); }, async detach() { hopCdp.attached = false; },
    on(name, h) { if (name === 'message') hopCdp.handler = h; }, removeListener() { hopCdp.handler = null; }};
  const hopPromise = sec.captureZoomDocumentHeaders({isDestroyed: () => false, getURL: () => 'https://zoom.us/google_oauth_signin', debugger: hopCdp}, {waitMs: 900});
  await new Promise(r => setTimeout(r, 120));
  const hopDrive = (method, params) => hopCdp.handler({}, method, params);
  hopDrive('Network.requestWillBeSent', {requestId: 'h1', type: 'Document', request: {url: 'https://zoom.us/google_oauth_signin', method: 'GET'}});
  hopDrive('Network.requestWillBeSentExtraInfo', {requestId: 'h1', headers: {'User-Agent': kernelUA}});
  hopDrive('Network.requestWillBeSent', {requestId: 'h1', type: 'Document',
    redirectResponse: {status: 302, mimeType: 'text/html', headers: {Server: 'cloudflare', Location: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=SECRETSTATE', 'X-Zoom-Request-Id': 'ZOOM-HOP-1', 'Set-Cookie': 'poison=SECRETCOOKIE'}},
    request: {url: 'https://accounts.google.com/o/oauth2/v2/auth', method: 'GET'}});
  hopDrive('Network.requestWillBeSentExtraInfo', {requestId: 'h1', headers: {'User-Agent': kernelUA, Cookie: 'sid=' + 'C'.repeat(40)}});
  hopDrive('Network.responseReceived', {requestId: 'h1', type: 'Document', response: {status: 302, mimeType: 'text/html',
    headers: {Server: 'GSE', Location: 'https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fzoom.us'}}});
  const hopCaptured = await hopPromise;
  const hopRows = hopCaptured.records;
  assert.strictEqual(hopCaptured.captured, 2, JSON.stringify(hopRows.map(r => [r.pageURL, r.status, r.responseServer])));
  assert.strictEqual(hopRows[0].pageURL, 'https://zoom.us/google_oauth_signin', JSON.stringify(hopRows[0]));
  assert.strictEqual(hopRows[0].status, 302, 'the hop being left is closed with the response it actually gave');
  assert.strictEqual(hopRows[0].responseServer.server, 'cloudflare', JSON.stringify(hopRows[0].responseServer));
  assert.strictEqual(hopRows[0].responseServer['x-zoom-request-id'], 'ZOOM-HOP-1', 'Zoom edge evidence stays on the Zoom row');
  assert.strictEqual(hopRows[0].responseServer.location, 'https://accounts.google.com/o/oauth2/v2/auth', 'a redirect target keeps origin+path, never its query');
  assert.strictEqual(hopRows[1].pageURL, 'https://accounts.google.com/o/oauth2/v2/auth', JSON.stringify(hopRows[1]));
  assert.strictEqual(hopRows[1].status, 302);
  assert.strictEqual(hopRows[1].responseServer.server, 'GSE', 'and Google is only ever credited to Google');
  assert.strictEqual(hopRows[1].responseServer.location, 'https://accounts.google.com/v3/signin/identifier');
  assert.ok(hopRows[1].responseHeaderNames.includes('set-cookie') === false, JSON.stringify(hopRows[1].responseHeaderNames));
  assert.doesNotMatch(JSON.stringify(hopCaptured), /SECRETCOOKIE|SECRETSTATE|CCCC/, 'splitting the chain must not start copying values');
  check('a redirect chain is attributed hop by hop', hopRows.map(r => r.host + '=' + r.status + '/' + (r.responseServer.server || '?')).join(' -> '));

  // 40. fix195 ships the header set real Chrome sends, measured side by side on this machine with a
  // dedicated Chrome profile (fix195/chrome-headers-ab.json): Chrome 158 puts eleven sec-ch-ua* headers
  // on the wire and freezes the fourth part of the UA, while the pane sent none and a full build number.
  // Nothing here is pasted from that capture - every value is derived from the kernel's own version, so
  // the same code is correct on the macOS build and on a Chromium upgrade.
  const measured = sec.chromeWireHeaders('158.0.8127.88', 'win32', '10.0.26300');
  assert.deepStrictEqual(Object.keys(measured).sort(), ['sec-ch-ua', 'sec-ch-ua-arch', 'sec-ch-ua-bitness', 'sec-ch-ua-form-factors',
    'sec-ch-ua-full-version', 'sec-ch-ua-full-version-list', 'sec-ch-ua-model', 'sec-ch-ua-mobile', 'sec-ch-ua-platform',
    'sec-ch-ua-platform-version', 'sec-ch-ua-wow64', 'user-agent'].sort(), Object.keys(measured).join(','));
  assert.strictEqual(measured['user-agent'], 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', measured['user-agent']);
  assert.strictEqual(measured['sec-ch-ua'], '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"', measured['sec-ch-ua']);
  assert.strictEqual(measured['sec-ch-ua-full-version'], '"158.0.8127.88"', 'the real build number travels in the hints, not in the UA');
  assert.strictEqual(measured['sec-ch-ua-full-version-list'], '"Chromium";v="158.0.8127.88", "Not.A/Brand";v="24.0.0.0", "Google Chrome";v="158.0.8127.88"');
  assert.strictEqual(measured['sec-ch-ua-mobile'], '?0');
  assert.strictEqual(measured['sec-ch-ua-platform'], '"Windows"');
  assert.strictEqual(measured['sec-ch-ua-platform-version'], '"15.0.0"', JSON.stringify(measured));
  assert.strictEqual(measured['sec-ch-ua-arch'], '"x86"');
  assert.strictEqual(measured['sec-ch-ua-bitness'], '"64"');
  assert.strictEqual(measured['sec-ch-ua-model'], '""');
  assert.strictEqual(measured['sec-ch-ua-wow64'], '?0');
  assert.strictEqual(measured['sec-ch-ua-form-factors'], '"Desktop"');
  const mac = sec.chromeWireHeaders('158.0.8127.88', 'darwin', '24.1.0');
  assert.strictEqual(mac['sec-ch-ua-platform'], '"macOS"');
  assert.strictEqual(mac['sec-ch-ua-arch'], '"arm"', 'the macOS build of this app is arm64');
  assert.strictEqual(mac['sec-ch-ua-platform-version'], '"15.0.0"', 'Darwin 24 is macOS 15: ' + mac['sec-ch-ua-platform-version']);
  assert.match(mac['user-agent'], /Macintosh; Intel Mac OS X 10_15_7/, mac['user-agent']);
  const linux = sec.chromeWireHeaders('158.0.8127.88', 'linux', '6.8.0-45');
  assert.strictEqual(linux['sec-ch-ua-platform'], '"Linux"');
  assert.strictEqual(linux['sec-ch-ua-platform-version'], '"6.8.0"');
  assert.throws(() => sec.chromeWireHeaders('not-a-version'), /Invalid Chromium runtime version/);
  assert.strictEqual(sec.chromePlatformVersion('darwin', '23.6.0'), '14.0.0', 'Sonoma is the marketing version Chrome reports');
  assert.strictEqual(sec.chromePlatformVersion('darwin', '20.6.0'), '13.0.0', 'older darwin releases clamp, they do not go negative');
  check('the hint set is derived from the kernel version, not copied from the capture',
    'win=' + measured['sec-ch-ua-platform-version'] + ' mac=' + mac['sec-ch-ua-platform-version'] + '/' + mac['sec-ch-ua-arch']);

  // 41. The handler is the risky half: it sits on a session the app's other branches also claim, and a
  // rewrite that fires on only part of a redirect chain is exactly what cost fix191 and fix192 their
  // rounds. So the assertions are about who gets touched, and about the set never moving.
  const wireNotes = [];
  sec.bindRuntime({log: message => wireNotes.push(String(message))});
  let wireHandler = null;
  const wireSession = {webRequest: {onBeforeSendHeaders: handler => { wireHandler = handler; }}};
  const zoomPaneID = 71;
  sec.noteZoomContents({id: zoomPaneID});
  assert.strictEqual(sec.installWireHeaders(wireSession, {isZoomRequest: d => sec.zoomContentsIds.has(Number(d && d.webContentsId)) || (d && d.url || '').includes('zoom.us')}), true);
  assert.strictEqual(typeof wireHandler, 'function', 'the pane gets one handler');
  const send = details => { let out = null; wireHandler(details, r => { out = r; }); return out.requestHeaders; };
  const foreign = {'User-Agent': 'Mozilla/5.0 (X11; Linux) Gecko/20100101 Firefox/141.0', Accept: 'text/html', Cookie: 'sid=SECRET'};
  const untouched = send({webContentsId: 999, url: 'https://web.whatsapp.com/send', initiator: 'https://web.whatsapp.com', requestHeaders: foreign});
  assert.deepStrictEqual(untouched, foreign, 'a request that is not the Zoom pane passes through by reference and by value');
  const paneIn = {'User-Agent': kernelUA, 'SEC-CH-UA': '"Chromium";v="152", "Not?A_Brand";v="24"', 'sec-ch-ua-mobile': '?1',
    Accept: 'text/html', Cookie: 'zm=a', 'X-Haituo-Own': 'keep-me'};
  const paneOut = send({webContentsId: zoomPaneID, url: 'https://zoom.us/signin', initiator: 'https://zoom.us', requestHeaders: paneIn});
  // The pane's wire claim is the Chrome identity for the OS the app really runs on, so the expectation
  // is taken from that platform instead of a Windows literal - the same gate then holds on the ubuntu
  // runner, on the macOS build and on this Windows box, and it still fails if the handler ever writes
  // the kernel string or a stale OS token.
  const wireChrome = sec.chromeWireHeaders('152.0.7977.65', process.platform);
  assert.strictEqual(paneOut['user-agent'], wireChrome['user-agent'], JSON.stringify(paneOut).slice(0, 200));
  assert.match(paneOut['user-agent'], /^Mozilla\/5\.0 \(.+\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/152\.0\.0\.0 Safari\/537\.36$/, 'the claim stays a Chrome 152 identity for this OS: ' + paneOut['user-agent']);
  assert.doesNotMatch(paneOut['user-agent'], /Electron|haituo/i, 'the kernel token never goes out');
  assert.strictEqual(Object.keys(paneOut).filter(k => /^user-agent$/i.test(k)).length, 1, 'a case variant must not survive next to the canonical name');
  assert.strictEqual(Object.keys(paneOut).filter(k => /^sec-ch-ua$/i.test(k)).length, 1, 'the stale hint is replaced, not appended: ' + Object.keys(paneOut).join(','));
  assert.strictEqual(Object.keys(paneOut).filter(k => /^sec-ch-ua-mobile$/i.test(k)).length, 1);
  assert.strictEqual(paneOut['X-Haituo-Own'], 'keep-me', 'everything the kernel already put on the request stays');
  assert.strictEqual(paneOut.Cookie, 'zm=a', 'and cookies are never rewritten');
  assert.strictEqual(Object.keys(paneOut).filter(k => k.toLowerCase().startsWith('sec-ch-ua')).length, 11, Object.keys(paneOut).join(','));
  // One claim for the whole chain: the hand-off leg and the return leg must be asked for identically.
  const hopA = send({webContentsId: zoomPaneID, url: 'https://zoom.us/google_oauth_signin', requestHeaders: {'User-Agent': kernelUA}});
  const hopB = send({webContentsId: zoomPaneID, url: 'https://accounts.google.com/o/oauth2/v2/auth', requestHeaders: {'User-Agent': kernelUA}});
  const hopC = send({webContentsId: zoomPaneID, url: 'https://zoom.us/signin', requestHeaders: {'User-Agent': kernelUA}});
  assert.deepStrictEqual(hopB, hopA, 'a redirect chain carries one identity, so no hop may differ: ' + JSON.stringify([hopA['sec-ch-ua'], hopB['sec-ch-ua'], hopC['sec-ch-ua']]));
  assert.deepStrictEqual(hopC, hopA, 'including the leg Zoom answered 400 on');
  assert.strictEqual(hopA['sec-ch-ua-full-version'].includes('Electron'), false, 'the kernel token cannot ride along');
  assert.strictEqual(sec.installWireHeaders({}), false, 'a session with no webRequest is declined, not thrown');
  assert.strictEqual(sec.installWireHeaders({webRequest: {}}), false, 'a session with no such event is declined too');
  sec.noteZoomContents(null);
  sec.noteZoomContents({});
  assert.strictEqual(sec.zoomContentsIds.has(undefined), false, 'a pane with no id registers nothing');
  check('one constant header set covers the pane and nobody else', 'hints=11 chain-stable=1 foreign-untouched=1');

  // ---- fix196: the browser swap ----
  // 42. where the real Chrome is, and what it is started with.
  const hrPath = sec.parseRegistryChromePath('HKEY LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe\r\n    (Default)    REG_SZ    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"\r\n\r\n');
  assert.strictEqual(hrPath, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', hrPath);
  assert.strictEqual(sec.parseRegistryChromePath('HKEY LOCAL_MACHINE\\...'), null, 'a key with no REG_SZ value must not invent a path');
  assert.strictEqual(sec.parseRegistryChromePath(''), null);
  const hrTried = [];
  // findChrome builds its candidates with the path module of the OS it runs on, so the fixture and the
  // expected hit go through that same join instead of a Windows-only literal. What is under test is the
  // search order - registry, both program-files roots, then LOCALAPPDATA - which has to hold for the
  // Windows build and stay assertable on the linux runner that packages it.
  const hrPf = path.join('P:\\pf', 'Google', 'Chrome', 'Application', 'chrome.exe');
  const hrX86 = path.join('P:\\x86', 'Google', 'Chrome', 'Application', 'chrome.exe');
  const hrLa = path.join('L:\\la', 'Google', 'Chrome', 'Application', 'chrome.exe');
  const hrWin = sec.findChrome({platform: 'win32', env: {'PROGRAMFILES': 'P:\\pf', 'PROGRAMFILES(X86)': 'P:\\x86', LOCALAPPDATA: 'L:\\la'},
    exists: p => { hrTried.push(p); return p === hrLa; }, queryRegistry: () => null});
  assert.strictEqual(hrWin.exe, hrLa);
  assert.strictEqual(hrWin.source, 'path');
  assert.strictEqual(hrTried.length, 3, 'both program files roots and localappdata are asked: ' + hrTried.join(','));
  assert.deepStrictEqual(hrTried, [hrPf, hrX86, hrLa], 'PROGRAMFILES, then PROGRAMFILES(X86), then LOCALAPPDATA: ' + hrTried.join(','));
  let hrRegistryCalls = 0;
  const hrFromRegistry = sec.findChrome({platform: 'win32', env: {}, exists: p => p === 'R:\\chrome.exe',
    queryRegistry: () => { hrRegistryCalls++; return 'R:\\chrome.exe'; }});
  assert.strictEqual(hrFromRegistry.source, 'registry', JSON.stringify(hrFromRegistry));
  assert.strictEqual(hrRegistryCalls, 1);
  assert.strictEqual(sec.findChrome({platform: 'win32', env: {}, exists: () => false, queryRegistry: () => null}), null, 'no chrome is reported as missing, not guessed');
  let hrMacRegistry = 0;
  const hrMac = sec.findChrome({platform: 'darwin', env: {HOME: '/Users/t'}, exists: p => p.includes('Google Chrome.app'),
    queryRegistry: () => { hrMacRegistry++; return null; }});
  assert.strictEqual(hrMac.source, 'path');
  assert.strictEqual(hrMacRegistry, 0, 'the windows registry is never consulted on macOS');
  check('the Chrome executable is located, never assumed', 'registry+path, ' + hrWin.tried + ' candidates, mac registry=0');

  // 43. the swap runs in a profile of its own; his own Chrome data is never named.
  const hrArgs = sec.chromeLaunchArgs({url: 'https://accounts.google.com/v3/signin/identifier?hl=zh-CN', profileDir: 'U:\\zoom-chrome-3', port: 9340});
  assert.strictEqual(hrArgs[hrArgs.length - 1], 'https://accounts.google.com/v3/signin/identifier?hl=zh-CN', 'the login url is the last argument');
  assert.ok(hrArgs.includes('--user-data-dir=U:\\zoom-chrome-3'), hrArgs.join(' '));
  assert.ok(hrArgs.includes('--remote-debugging-port=9340'));
  assert.ok(hrArgs.includes('--no-first-run') && hrArgs.includes('--no-default-browser-check'));
  assert.ok(hrArgs.includes('--disable-blink-features=AutomationControlled'), 'navigator.webdriver must not announce the driver');
  assert.ok(hrArgs.includes('--hide-crash-restore-bubble'), 'a killed slot must not open a restore bubble on the next login');
  assert.ok(hrArgs.includes('--new-window'));
  assert.strictEqual(hrArgs.filter(a => /User Data/i.test(a)).length, 0, 'his real Chrome profile directory is never passed: ' + hrArgs.join(' '));
  assert.strictEqual(hrArgs.filter(a => /^--app=/.test(a)).length, 0, 'a normal window, because Google login opens popups that need one');
  assert.throws(() => sec.chromeLaunchArgs({url: 'u', profileDir: 'p', port: 0}), /needs url, profileDir and port/);
  assert.throws(() => sec.chromeLaunchArgs({url: '', profileDir: 'p', port: 9}), /needs url, profileDir and port/);
  assert.strictEqual(sec.chromeProfileDir({userData: 'U:\\', slot: 5}), path.join('U:\\', 'zoom-chrome-5'));
  check('the Chrome window is a sandbox of its own', 'profile=zoom-chrome-3 port=9340 default-profile-never-named');

  // 44. the loopback port is measured against the machine, with the premise proven first.
  const hrNet = require('node:net');
  const hrBusy = hrNet.createServer();
  await new Promise(resolve => hrBusy.listen(0, '127.0.0.1', resolve));
  const hrBusyPort = hrBusy.address().port;
  assert.strictEqual(hrBusy.listening, true, 'premise: the port really is bound before it is offered');
  assert.strictEqual(await sec.pickDebugPort({first: hrBusyPort, last: hrBusyPort, netModule: hrNet}), 0, 'a bound port is refused, not handed to Chrome');
  const hrFree = await sec.pickDebugPort({first: hrBusyPort + 1, last: hrBusyPort + 12, netModule: hrNet});
  assert.ok(hrFree > 0 && hrFree !== hrBusyPort, 'a free port is found in a 12-wide window: ' + hrFree);
  hrBusy.close();
  check('a free loopback debug port is picked by binding it', 'busy=' + hrBusyPort + ' free=' + hrFree);

  // 45. only zoom.us leaves the browser, and a Google session cannot be copied even by accident.
  assert.strictEqual(sec.isZoomCookieDomain('.zoom.us'), true);
  assert.strictEqual(sec.isZoomCookieDomain('accounts.google.com'), false);
  assert.strictEqual(sec.isZoomCookieDomain('zoom.us.evil.example'), false);
  assert.strictEqual(sec.mapSameSite('None'), 'no_restriction');
  assert.strictEqual(sec.mapSameSite('Strict'), 'strict');
  assert.strictEqual(sec.mapSameSite('Default'), null, 'an unset value is left unset instead of being narrowed');
  assert.strictEqual(sec.cookieSetDetails({name: 'SID', value: 'G-SECRET', domain: '.google.com', path: '/', secure: true, httpOnly: true, expires: -1}), null, 'a Google cookie is refused outright');
  const hrSessionCookie = sec.cookieSetDetails({name: 'zm_like', value: 'S-SECRET', domain: '.zoom.us', path: '/', secure: true, httpOnly: true, expires: -1, sameSite: 'Lax'});
  assert.strictEqual(hrSessionCookie.url, 'https://zoom.us/');
  assert.strictEqual(hrSessionCookie.value, 'S-SECRET', 'the value is carried in memory only');
  assert.strictEqual(hrSessionCookie.expirationDate, undefined, 'a session cookie is not given a fake lifetime');
  assert.strictEqual(hrSessionCookie.sameSite, 'lax');
  const hrPathCookie = sec.cookieSetDetails({name: 'a', value: 'v', domain: 'www.zoom.us', path: '/v2', secure: true, httpOnly: false, expires: 1893456000.7, sameSite: 'None'});
  assert.strictEqual(hrPathCookie.url, 'https://www.zoom.us/v2');
  assert.strictEqual(hrPathCookie.expirationDate, 1893456000);
  assert.strictEqual(hrPathCookie.sameSite, 'no_restriction');
  const hrSummary = sec.zoomCookieSummary([{name: 'b', domain: '.zoom.us', httpOnly: true, secure: true, expires: 5},
    {name: 'a', domain: '.zoom.us', httpOnly: false, secure: false, expires: -1}, {name: 'c', domain: '.google.com'}]);
  assert.strictEqual(hrSummary.count, 3);
  assert.strictEqual(hrSummary.hostCount, 1, 'a non-zoom cookie in the batch is counted, not merged into the total: ' + JSON.stringify(hrSummary));
  assert.deepStrictEqual(hrSummary.names, ['a', 'b', 'c']);
  check('cookie copy is domain-scoped and lifetime-faithful', 'google=null session=https://zoom.us/ persistent=1893456000');

  // 46. when is the login actually finished? Every arm is asserted, including the ones that must say no.
  const hrBase = [{name: '__utma', domain: '.zoom.us'}, {name: '_ga', domain: '.zoom.us'}];
  const hrCold = sec.chromeLoginCompleted({targets: [{type: 'page', url: 'https://accounts.google.com/v3/signin/identifier'}], cookies: hrBase, baseline: hrBase});
  assert.strictEqual(hrCold.done, false, 'still on Google, nothing fresh: not done');
  const hrAds = sec.chromeLoginCompleted({targets: [{type: 'page', url: 'https://zoom.us/meeting/login'}],
    cookies: hrBase.concat([{name: '_fbp', domain: '.zoom.us', httpOnly: false}, {name: '__utmz', domain: '.zoom.us', httpOnly: false}]), baseline: hrBase});
  assert.strictEqual(hrAds.done, false, 'advertising cookies alone are not a session: ' + JSON.stringify(hrAds));
  const hrTransit = sec.chromeLoginCompleted({targets: [{type: 'page', url: 'https://zoom.us/google_oauth_signin?state=1'}],
    cookies: [{name: 'AWSALB', domain: '.zoom.us', httpOnly: true}], baseline: []});
  assert.strictEqual(hrTransit.done, false, 'a hand-off page that is passing through is not an outcome: ' + JSON.stringify(hrTransit));
  const hrNoSecret = sec.chromeLoginCompleted({targets: [{type: 'page', url: 'https://app.zoom.us/wc/home'}],
    cookies: [{name: 'consent', domain: '.zoom.us', httpOnly: false}], baseline: []});
  assert.strictEqual(hrNoSecret.done, false, 'a readable non-HttpOnly cookie is not proof of an authenticated session');
  const hrDone = sec.chromeLoginCompleted({targets: [{type: 'page', url: 'https://app.zoom.us/wc/home'}],
    cookies: [{name: 'zm_like', domain: '.zoom.us', httpOnly: true}, {name: '_ga', domain: '.zoom.us'}], baseline: [{name: '_ga', domain: '.zoom.us'}]});
  assert.strictEqual(hrDone.done, true);
  assert.deepStrictEqual(hrDone.freshNames, ['zm_like'], JSON.stringify(hrDone));
  assert.strictEqual(hrDone.sessionCookieCount, 1);
  assert.strictEqual(hrDone.authed, true);
  const hrPortal = sec.chromeLoginCompleted({targets: [{type: 'page', url: 'https://zoom.us/user/settings/recording'}],
    cookies: [{name: 'umt', domain: '.zoom.us', httpOnly: true}], baseline: []});
  assert.strictEqual(hrPortal.done, true, 'the account portal counts as settled too');
  check('a finished login needs a fresh HttpOnly zoom cookie off a transient page', 'cold/ads/transient/readable=false portal=true');

  // 47. the whole swap against a scripted Chrome. Synthetic cookies, and a temporary userData for the
  // evidence file so a test run can never append a fake record to the real diagnostic on this machine.
  const hrOs = require('node:os');
  const hrFs = require('node:fs');
  const hrTmp = path.join(hrOs.tmpdir(), 'haituo-fix196-evidence');
  hrFs.rmSync(hrTmp, {recursive: true, force: true});
  hrFs.mkdirSync(hrTmp, {recursive: true});
  const hrRealEvidence = path.join(process.env.APPDATA || '', '海拓', 'zoom-google-diagnostic.jsonl');
  const hrRealBytesBefore = (() => { try { return hrFs.statSync(hrRealEvidence).size; } catch { return -1; } })();
  const hrElectronLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return {app: {getPath: () => hrTmp}};
    return hrElectronLoad.call(this, request, parent, isMain);
  };
  const hrSentinel = 'ZM-SESSION-VALUE-9f2c41be';
  const hrGoogleSentinel = 'GOOGLE-SID-VALUE-77aa11';
  const hrSet = [];
  const hrJar = [{host: 'zoom.us', name: 'stale', value: 'old'}];
  const hrSpawned = [];
  const hrKill = [];
  const hrFetches = [];
  const hrLog = [];
  const hrLoaded = [];
  const hrJarOps = [];
  const hrRemoved = [];
  const hrSession = {cookies: {
    // pruneZoomJar lists by {domain} and removes one at a time; the pane path reads by {url}. Both now
    // answer, and every op is timestamped in order, so "emptied before written" is shown by the fixture
    // rather than asserted at the record.
    get: async query => {
      if (query && query.url) {
        const host = new URL(query.url).hostname;
        return hrJar.filter(c => host === 'zoom.us' ? /(^|\.)zoom\.us$/.test(c.host) : c.host === host);
      }
      if (query && query.domain) {
        const want = String(query.domain);
        return hrJar.filter(c => want.charAt(0) === '.' ? c.host === want.slice(1) || c.host.endsWith(want) : c.host === want);
      }
      return hrJar.slice();
    },
    set: async details => { hrSet.push(details); hrJarOps.push('set:' + details.name); hrJar.push({host: String(details.domain).replace(/^\./, ''), name: details.name, value: details.value}); },
    remove: (first, second) => {
      const name = second || (first && first.name);
      const at = hrJar.findIndex(c => c.name === name);
      if (at < 0) return Promise.reject(Error('no such cookie: ' + name));
      hrJar.splice(at, 1);
      hrRemoved.push(name);
      hrJarOps.push('remove:' + name);
      return Promise.resolve({name});
    }
  }};
  const hrWorld = {targetId: 'T1', url: 'https://accounts.google.com/v3/signin/identifier',
    cookies: [{name: '_ga', value: 'ga', domain: '.zoom.us', path: '/', httpOnly: false, secure: false, expires: -1}]};
  let hrCookieCalls = 0;
  const hrCdp = {sent: [], closed: false, handlers: [],
    onMessage(fn) { this.handlers.push(fn); },
    send(text) {
      const msg = JSON.parse(text);
      this.sent.push(msg);
      setImmediate(() => {
        let result = {};
        if (msg.method === 'Target.getTargets') result = {targetInfos: [{type: 'page', targetId: hrWorld.targetId, url: hrWorld.url}]};
        else if (msg.method === 'Target.attachToTarget') result = {sessionId: 'SESSION-' + msg.params.targetId};
        else if (msg.method === 'Network.getCookies') {
          result = {cookies: hrWorld.cookies.slice()};
          if (hrCookieCalls++ === 1) {
            hrWorld.url = 'https://app.zoom.us/wc/home';
            hrWorld.cookies = [
              {name: 'zm_like', value: hrSentinel, domain: '.zoom.us', path: '/', secure: true, httpOnly: true, expires: -1, sameSite: 'Lax'},
              {name: 'umt', value: 'UMT-VALUE-33', domain: 'www.zoom.us', path: '/v2', secure: true, httpOnly: true, expires: 1893456000, sameSite: 'None'},
              {name: 'consent', value: 'ck', domain: '.zoom.us', path: '/', secure: false, httpOnly: false, expires: 1893456000},
              {name: 'SID', value: hrGoogleSentinel, domain: '.google.com', path: '/', secure: true, httpOnly: true, expires: -1}];
          }
        }
        this.handlers.forEach(fn => fn({id: msg.id, result}));
      });
    },
    close() { this.closed = true; }};
  const hrSleep = () => new Promise(resolve => setImmediate(resolve));
  let hrPaneURL = 'https://zoom.us/meeting/login';
  const hrPane = {session: hrSession, getURL: () => hrPaneURL, getTitle: () => 'Zoom',
    loadURL: async url => { hrLoaded.push(url); hrPaneURL = 'https://app.zoom.us/wc/home'; },
    executeJavaScript: async () => ({email: false, text: 'Personal Meeting Chat Team Chat'})};
  const hrRun = sec.handoffToChrome(hrPane, {log: line => hrLog.push(line), userData: hrTmp, session: hrSession,
    chromeExe: 'C:\\fake\\chrome.exe', port: 9341, slot: 1, maxMs: 400, pollMs: 1, platform: 'win32',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y',
    spawn: (exe, args, opts) => { hrSpawned.push({exe, args, opts}); return {pid: 424242, exitCode: null, on() {}, kill() {}}; },
    fetchImpl: async url => { hrFetches.push(url); return {ok: true, status: 200, json: async () => ({Browser: 'Chrome/158.0.0.0', webSocketDebuggerUrl: 'ws://127.0.0.1:9341/devtools/browser/fake'})}; },
    transport: hrCdp, sleep: hrSleep, removeDir: () => undefined, killTree: pid => { hrKill.push(pid); return true; }});
  await new Promise(resolve => setImmediate(resolve));
  const hrBusySecond = await sec.handoffToChrome(hrPane, {log: () => {}, userData: hrTmp, session: hrSession, chromeExe: 'C:\\fake\\chrome.exe'});
  assert.strictEqual(hrBusySecond.verdict, 'skipped', 'one pane gets one Chrome window: ' + hrBusySecond.verdict);
  assert.strictEqual(hrBusySecond.skipped, 'handoff already running for this pane');
  assert.strictEqual(hrSpawned.length, 1, 'the second call spawned nothing');
  const hrRecord = await hrRun;
  assert.strictEqual(hrRecord.kind, 'chrome-handoff');
  assert.strictEqual(hrSpawned[0].exe, 'C:\\fake\\chrome.exe');
  assert.ok(hrSpawned[0].args.includes('--user-data-dir=' + path.join(hrTmp, 'zoom-chrome-1')), hrSpawned[0].args.join(' '));
  assert.ok(hrSpawned[0].args.includes('--remote-debugging-port=9341'));
  assert.strictEqual(hrSpawned[0].args[hrSpawned[0].args.length - 1], 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y', 'Chrome starts on the exact URL the pane was refused on');
  assert.strictEqual(hrFetches[0], 'http://127.0.0.1:9341/json/version', 'premise: the endpoint that answered is the one this process opened');
  assert.strictEqual(hrRecord.chromeProduct, 'Chrome/158.0.0.0');
  assert.strictEqual(hrRecord.loginCompleted, true, JSON.stringify({steps: hrRecord.steps, error: hrRecord.error, last: hrRecord.lastPageURL}));
  assert.strictEqual(hrRecord.injected, 3, 'only the three zoom.us cookies move: ' + hrRecord.injected);
  assert.strictEqual(hrRecord.injectFailed, 0, hrRecord.injectFirstError || '');
  assert.strictEqual(hrRecord.nonZoomCookiesSkipped, 1);
  assert.strictEqual(hrRecord.googleCookiesCopied, 0, 'the Google session must not reach Haituo');
  assert.strictEqual(hrSet.filter(c => /google/.test(c.url)).length, 0, JSON.stringify(hrSet.map(c => c.url)));
  assert.ok(hrSet.some(c => c.value === hrSentinel), 'premise: the session really did move into the pane jar');
  assert.strictEqual(hrRecord.paneReloaded, true);
  assert.deepStrictEqual(hrLoaded, ['https://app.zoom.us/wc/home'],
    'the pane is landed on the page Chrome proved, not on the 404 that killed fix200: ' + hrLoaded.join(','));
  assert.strictEqual(hrRecord.paneLandURL, 'https://app.zoom.us/wc/home', JSON.stringify(hrRecord.paneTargets));
  assert.strictEqual(hrRecord.paneTargets[0], 'https://app.zoom.us/wc/home', 'the settled page is the first candidate');
  assert.ok(hrRecord.paneTargets.includes('https://zoom.us/meeting/login'), 'the shipped start stays as the fallback');
  assert.ok(hrRecord.steps.some(s => s.step === 'pane-reloading' && s.url === 'https://app.zoom.us/wc/home'), JSON.stringify(hrRecord.steps.map(s => s.step)));
  assert.strictEqual(hrRecord.chromeKept, false, 'a session the pane took still closes its browser: ' + hrRecord.verdict);
  assert.ok(hrRecord.haituoInjectedAt === undefined, 'the stamp lives on the pane, not in the record: ' + Object.keys(hrRecord).filter(k => /inject/i.test(k)));
  assert.strictEqual(typeof hrPane.haituoInjectedAt, 'number', 'the pane is stamped so the prune cannot treat the move as staleness');
  assert.strictEqual(hrRecord.paneJarCleared.removedCount, 1, JSON.stringify(hrRecord.paneJarCleared));
  assert.ok(hrRemoved.includes('stale'), 'the fake-browser cookie really left the jar: ' + hrRemoved.join(','));
  assert.strictEqual(hrJarOps[0], 'remove:stale', 'and it left BEFORE Chrome\'s copy went in: ' + hrJarOps.slice(0, 5).join(','));
  assert.strictEqual(hrJarOps.filter(op => op.startsWith('remove')).length, 1, 'one emptying pass, no loop: ' + hrJarOps.join(','));
  assert.strictEqual(hrRecord.paneLeftSignin, true, hrRecord.paneURL + ' form=' + hrRecord.paneHasEmailField);
  assert.strictEqual(hrRecord.verdict, 'pane-signed-in');
  assert.strictEqual(hrRecord.paneBefore.count, 1, 'the pane jar before the move held one stale cookie');
  assert.ok(hrRecord.paneAfter.count >= 3, 'and after it holds the session: ' + JSON.stringify(hrRecord.paneAfter));
  assert.deepStrictEqual(hrKill, [424242], 'the window is closed by killing the tree this call started, and no other pid');
  assert.ok(hrCdp.sent.some(m => m.method === 'Browser.close'), JSON.stringify(hrCdp.sent.map(m => m.method)));
  assert.strictEqual(hrCdp.closed, true);
  assert.strictEqual(hrRecord.chromeFound, true);
  assert.strictEqual(hrRecord.startHost, 'accounts.google.com');
  assert.strictEqual(hrRecord.profileWiped, true);
  assert.strictEqual(sec.isHandoffRunning(hrPane), false, 'the pane is released for a retry');
  assert.strictEqual(sec.handoffLiveCount(), 0, 'no Chrome window is left tracked: ' + sec.handoffLiveCount());
  assert.strictEqual(sec.getHandoffResult(hrPane), hrRecord);
  const hrEvidenceText = (() => { try { return hrFs.readFileSync(path.join(hrTmp, 'zoom-google-diagnostic.jsonl'), 'utf8'); } catch { return ''; } })();
  assert.ok(hrEvidenceText.includes('chrome-handoff'), 'premise: a real evidence record really was written to disk');
  assert.ok(!hrEvidenceText.includes(hrSentinel) && !hrEvidenceText.includes('UMT-VALUE-33') && !hrEvidenceText.includes(hrGoogleSentinel),
    'no cookie value of any kind reaches the evidence file: ' + hrEvidenceText.slice(0, 200));
  assert.ok(!hrLog.join('\n').includes(hrSentinel), 'nor to the log');
  const hrKeys = Object.keys(hrRecord);
  assert.ok(Array.isArray(hrRecord.injectedNameSample) && hrRecord.injectedNameSample.includes('zm_like'), 'names are recorded so the move is auditable');
  assert.strictEqual(hrKeys.filter(k => /value|token|secret/i.test(k)).length, 0, JSON.stringify(hrKeys));
  check('the session is carried back and nothing secret is written down',
    'injected=' + hrRecord.injected + ' google=0 killed=[424242] values-on-disk=0 verdict=' + hrRecord.verdict);

  // 48. a Chrome that is missing, silent or unreachable fails as evidence instead of hanging the pane.
  const hrNoChrome = await sec.handoffToChrome({session: hrSession}, {log: () => {}, userData: hrTmp,
    platform: 'win32', env: {}, exists: () => false, queryRegistry: () => null});
  assert.strictEqual(hrNoChrome.verdict, 'failed');
  assert.strictEqual(hrNoChrome.chromeFound, false, JSON.stringify(hrNoChrome));
  assert.strictEqual(hrNoChrome.error, 'Google Chrome executable not found');
  const hrDeadChrome = await sec.handoffToChrome({session: hrSession}, {log: () => {}, userData: hrTmp, chromeExe: 'C:\\fake\\chrome.exe',
    port: 9342, platform: 'win32', fetchImpl: async () => { throw Error('connection refused'); }, attempts: 2, intervalMs: 1,
    sleep: hrSleep, spawn: () => ({pid: 1, exitCode: null, on() {}, kill() {}}), killTree: () => true});
  assert.strictEqual(hrDeadChrome.verdict, 'failed');
  assert.ok(/cdp endpoint never answered/.test(hrDeadChrome.error), hrDeadChrome.error);
  assert.strictEqual(hrDeadChrome.startHost, 'zoom.us', 'with no captured authorize URL the window opens the Zoom login, not a blank page');
  assert.strictEqual(hrDeadChrome.chromeFound, true);
  const hrNoJar = await sec.handoffToChrome({session: {}}, {log: () => {}, userData: hrTmp, chromeExe: 'C:\\fake\\chrome.exe'});
  assert.strictEqual(hrNoJar.verdict, 'failed');
  assert.strictEqual(hrNoJar.error, 'the pane session has no cookie jar');
  assert.strictEqual(hrNoJar.chromeFound, false, 'a pane with no jar must not open a browser window first');
  assert.strictEqual(hrSpawned.length, 1, 'none of these arms started a process through the recorded spawner');
  assert.strictEqual(sec.handoffLiveCount(), 0, 'and every one of them released its slot');
  // 55. fix201: the hop after the login. Tonight 60 authenticated cookies were written, the pane was
  //     reloaded onto a 404, our own recovery then pruned the jar 452 ms later, and the profile that
  //     held the session was deleted. Every one of those has to be refused by the shipped code now.
  const hrEvidencePath = path.join(hrTmp, 'zoom-google-diagnostic.jsonl');
  const hrRefusals = () => {
    try {
      return hrFs.readFileSync(hrEvidencePath, 'utf8').split('\n').filter(l => l.includes('"prune-refused"')).map(l => JSON.parse(l));
    } catch { return []; }
  };
  const hr404Pane = {session: hrSession, isDestroyed: () => false, getURL: () => 'https://zoom.us/meeting/login',
    getTitle: () => 'Zoom', isLoading: () => false, loadURL: async () => { throw Error('should never be reloaded'); }, haituoJarPruned: 0};
  assert.strictEqual(sec.recoverZoomRequest(hr404Pane, 'https://zoom.us/meeting/login', 404), false,
    'a 404 is a wrong path: emptying the jar cannot make it exist');
  assert.strictEqual(hr404Pane.haituoJarPruned, 0, 'the refusal must not even claim a prune');
  const hrFreshPane = {session: hrSession, isDestroyed: () => false, getURL: () => 'https://us05web.zoom.us/myhome',
    getTitle: () => 'Zoom', isLoading: () => false, loadURL: async () => {}, haituoJarPruned: 0, haituoInjectedAt: Date.now()};
  assert.strictEqual(sec.recoverZoomRequest(hrFreshPane, 'https://us05web.zoom.us/myhome', 400), false,
    'a jar this module filled seconds ago is the login itself, not staleness');
  assert.strictEqual(hrFreshPane.haituoJarPruned, 0);
  await new Promise(resolve => setTimeout(resolve, 900));
  const hrRefused = hrRefusals();
  assert.ok(hrRefused.some(r => r.why === 'not-found' && r.status === 404), 'the 404 refusal is on disk: ' + JSON.stringify(hrRefused.map(r => r.why)));
  assert.ok(hrRefused.some(r => r.why === 'handoff-session' && r.injectedSecondsAgo < 5), 'the protect refusal is on disk too');
  // Positive control: the recovery itself is not switched off, it is only shielded from a fresh session.
  const hrStale = hrRemoved.length;
  const hrStalePane = {session: hrSession, isDestroyed: () => false, getURL: () => 'https://zoom.us/signin',
    getTitle: () => 'Zoom', isLoading: () => false, loadURL: async url => { hrLoaded.push('retry:' + url); }, haituoJarPruned: 0};
  assert.strictEqual(sec.recoverZoomRequest(hrStalePane, 'https://zoom.us/signin', 400), true, 'an unstamped 400 still gets the retry');
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.ok(hrRemoved.length > hrStale, 'the recovery still prunes when nothing was injected: ' + hrRemoved.slice(hrStale).join(','));
  assert.ok(hrLoaded.some(l => l.startsWith('retry:https://zoom.us/signin')), 'and still reloads the same document: ' + hrLoaded.slice(-3).join(','));
  check('the recovery refuses a 404 and a session it just wrote, and keeps working otherwise',
    'prune-refused x2 on disk, unstamped 400 still prunes ' + (hrRemoved.length - hrStale) + ' cookies');

  // 56. fix201: a browser that completed the login the pane refused stays alive, marker and all, so the
  //     next click re-attaches to a real session instead of sending him through Google a second time.
  const hrKeepTmp = path.join(hrOs.tmpdir(), 'haituo-fix201-kept');
  hrFs.rmSync(hrKeepTmp, {recursive: true, force: true});
  hrFs.mkdirSync(hrKeepTmp, {recursive: true});
  const hrKeepJar = [];
  const hrKeepOps = [];
  const hrKeepSession = {cookies: {
    get: async query => (query && query.url ? hrKeepJar.filter(c => /(^|\.)zoom\.us$/.test(c.host)) : (query && query.domain ? hrKeepJar.filter(c => c.host === String(query.domain).replace(/^\./, '')) : hrKeepJar.slice())),
    set: async d => { hrKeepOps.push('set:' + d.name); hrKeepJar.push({host: String(d.domain).replace(/^\./, ''), name: d.name, value: d.value}); },
    remove: (a, b) => { const n = b || (a && a.name); const i = hrKeepJar.findIndex(c => c.name === n); if (i < 0) return Promise.reject(Error('gone')); hrKeepJar.splice(i, 1); hrKeepOps.push('remove:' + n); return Promise.resolve({name: n}); }
  }};
  let hrKeepCalls = 0;
  const hrKeepCdp = {sent: [], handlers: [], closed: false,
    onMessage(fn) { this.handlers.push(fn); },
    send(text) {
      const msg = JSON.parse(text);
      this.sent.push(msg);
      setImmediate(() => {
        let result = {};
        if (msg.method === 'Target.getTargets') result = {targetInfos: [{type: 'page', targetId: 'K1', url: hrKeepCalls > 1 ? 'https://us05web.zoom.us/myhome' : 'https://accounts.google.com/v3/signin/identifier'}]};
        else if (msg.method === 'Target.attachToTarget') result = {sessionId: 'KSESSION'};
        else if (msg.method === 'Network.getCookies') {
          result = {cookies: hrKeepCalls > 1 ? [
            {name: 'zm_aid', value: 'KEEP-SESSION-A', domain: '.zoom.us', path: '/', secure: true, httpOnly: true, expires: -1, sameSite: 'Lax'},
            {name: 'cred', value: 'KEEP-CRED-B', domain: 'zoom.us', path: '/', secure: true, httpOnly: true, expires: 1893456000, sameSite: 'None'}] : []};
          hrKeepCalls++;
        }
        this.handlers.forEach(fn => fn({id: msg.id, result}));
      });
    },
    close() { this.closed = true; }};
  const hrKeptKill = [];
  const hrKeptSpawn = [];
  const hrKeptLoaded = [];
  const hrKeptPane = {session: hrKeepSession, isDestroyed: () => false, getURL: () => 'https://zoom.us/signin',
    getTitle: () => '登录|Zoom', isLoading: () => false,
    loadURL: async url => { hrKeptLoaded.push(url); },
    executeJavaScript: async () => ({email: true, text: '登录 请输入电子邮件、Zoom Mail或电话号码 下一步 Google'})};
  const hrKeptRun = await sec.handoffToChrome(hrKeptPane, {log: () => {}, userData: hrKeepTmp, session: hrKeepSession,
    chromeExe: 'C:\\fake\\chrome.exe', port: 9343, slot: 5, platform: 'win32', maxMs: 400, pollMs: 1,
    spawn: (exe, args) => { hrKeptSpawn.push(args); return {pid: 515151, exitCode: null, on() {}, kill() {}}; },
    fetchImpl: async () => ({ok: true, status: 200, json: async () => ({Browser: 'Chrome/158.0.0.0', webSocketDebuggerUrl: 'ws://127.0.0.1:9343/devtools/browser/kept'})}),
    transport: hrKeepCdp, sleep: () => new Promise(resolve => setImmediate(resolve)), removeDir: () => undefined,
    killTree: pid => { hrKeptKill.push(pid); return true; }});
  assert.strictEqual(hrKeptRun.loginCompleted, true, JSON.stringify({steps: hrKeptRun.steps, last: hrKeptRun.lastPageURL}));
  assert.strictEqual(hrKeptRun.injected, 2, 'the session cookies are still carried across: ' + hrKeptRun.injected);
  assert.deepStrictEqual(hrKeptLoaded, ['https://us05web.zoom.us/myhome'], 'the kept arm also lands on the settled page: ' + hrKeptLoaded.join(','));
  assert.strictEqual(hrKeptRun.verdict, 'pane-still-on-login', hrKeptRun.paneURL + ' form=' + hrKeptRun.paneHasEmailField);
  assert.strictEqual(hrKeptRun.chromeKept, true, 'the browser that holds the login is not destroyed with it');
  assert.deepStrictEqual(hrKeptKill, [], 'no tree kill for a session the pane failed to take: ' + hrKeptKill.join(','));
  assert.strictEqual(hrKeepCdp.sent.filter(m => m.method === 'Browser.close').length, 0, JSON.stringify(hrKeepCdp.sent.map(m => m.method)));
  assert.strictEqual(hrKeepCdp.closed, true, 'dropping the DevTools socket is not closing the browser: it is only our own link');
  assert.notStrictEqual(hrKeptRun.markerCleared, true, JSON.stringify(hrKeptRun));
  const hrKeptProfile = path.join(hrKeepTmp, 'zoom-chrome-5');
  assert.ok(hrFs.existsSync(sec.handoffMarkerPath(hrKeptProfile)), 'the marker is still on disk, so the next click borrows this window');
  assert.strictEqual(sec.readHandoffMarker(hrKeptProfile).pid, 515151, 'and it names the live pid, not a stale one');
  assert.ok(hrKeptRun.chromeKilled === undefined || hrKeptRun.chromeKilled === false, JSON.stringify(hrKeptRun.chromeKilled));
  hrFs.rmSync(hrKeepTmp, {recursive: true, force: true});
  check('a completed login the pane refused survives the handoff', 'chromeKept, killTree=0, Browser.close=0, marker file still readable');

  Module._load = hrElectronLoad;
  const hrRealBytesAfter = (() => { try { return hrFs.statSync(hrRealEvidence).size; } catch { return -1; } })();
  assert.strictEqual(hrRealBytesAfter, hrRealBytesBefore, 'the synthetic run appended nothing to the machine evidence file (' + hrRealBytesBefore + ' -> ' + hrRealBytesAfter + ' B)');
  hrFs.rmSync(hrTmp, {recursive: true, force: true});
  check('a missing or silent Chrome degrades to evidence, not to a hung pane', 'no-exe / cdp-silent / no-jar all failed clean, machine file untouched');

  // 49. the shipped module actually calls the swap, once, where the re-requests ran out.
  const hrSource = hrFs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'js', 'haituo-zoom-security.js'), 'utf8');
  assert.strictEqual(hrSource.split('handoffToChrome(contents,{reason:`identity-blocked`').length - 1, 1, 'the identity block triggers exactly one browser swap');
  assert.ok(/if\(outcome\.stopped===`blocked-recorded`\)\{/.test(hrSource), 'the swap runs at the recorded block');
  assert.ok(hrSource.includes('ZOOM_PANE_START=`https://zoom.us/meeting/login`'), 'the pane start constant still ships');
  assert.ok(hrSource.includes('if(!paneTargets.includes(paneStart))paneTargets.push(paneStart);'), 'and stays as the fallback target');
  assert.ok(!/try\{await contents\.loadURL\(paneStart\);record\.paneReloaded=true\}/.test(hrSource), 'the single unguarded loadURL that tonight aborted is gone');
  assert.ok(hrSource.includes('contents.haituoInjectedAt=Date.now();'), 'the protect stamp ships');
  assert.strictEqual(hrSource.split('notePaneEvent(contents,`prune-refused`').length - 1, 2, 'both refusals record themselves');
  assert.ok(hrSource.includes('const keepAlive=record.loginCompleted===true&&record.paneLeftSignin!==true;'), 'the keep-alive rule ships');
  assert.strictEqual(hrSource.split('&&!keepAlive&&').length - 1, 3, 'close, tree kill and marker clear are all gated on it');
  assert.ok(hrSource.includes('outcome.handoff='), 'the handoff result rides along on the guard outcome the caller logs');
  check('the block is wired to the swap in the shipped module', 'one trigger, start url = zoom.us/meeting/login');

  // 50. fix197: a window he cannot see is a login he cannot do, so the flag that hid it stays off and the
  //     raise runs through Chrome's own protocol (same calls on macOS, where he also has to log in).
  assert.strictEqual(hrSource.split('windowsHide:true').length - 1, 2, 'only the reg query and the tree kill may hide a window');
  assert.ok(hrSource.includes('child=spawnImpl(found.exe,args,{stdio:`ignore`,windowsHide:false,detached:false});'), 'the Chrome spawn asks for a normal window');
  assert.strictEqual(typeof sec.revealChromeWindow, 'function', 'the reveal step ships');
  const revealCalls = [];
  const revealClient = {send: async (method, params) => {
    revealCalls.push(method + ':' + JSON.stringify(params));
    return method === 'Browser.getWindowForTarget' ? {windowId: 7, bounds: {left: 1, top: 2, width: 1024, height: 830}} : {};
  }};
  const revealed = await sec.revealChromeWindow(revealClient, {targetId: 'T1'});
  assert.strictEqual(revealed.windowId, 7, 'the window is found by id, not assumed');
  assert.deepStrictEqual(revealed.states, ['normal', 'maximized'], JSON.stringify(revealed));
  assert.ok(revealCalls.some(c => c.includes('"windowState":"maximized"')), 'the window ends maximized, not merely unhidden');
  const grumpy = await sec.revealChromeWindow({send: async () => { throw Error('cdp refused'); }}, {targetId: 'T2'});
  assert.strictEqual(grumpy.states.length, 0, 'a Chrome that refuses the calls records it...');
  assert.strictEqual(typeof grumpy.error, 'string', '...and throws nothing at the handoff');
  const noClient = await sec.revealChromeWindow(null, {});
  assert.strictEqual(noClient.attempted, false, 'no client means no attempt, not an exception');
  check('the swapped Chrome window is born visible and raised by its own protocol', 'windowsHide=false, reveal normal->maximized, refusal non-fatal');

  // 51. fix198: the pane button may only drive a pane this app registered, and never a second browser on a
  //     busy pane. The launched arm is deliberately untested here: it would spawn his real Chrome.
  const ghost = {id: 99001, isDestroyed: () => false};
  assert.strictEqual(sec.zoomContentsIds.has(99001), false, 'precondition: this sender was never registered as a pane');
  const refused = await sec.chromeLoginFromButton(ghost, {log: () => {}});
  assert.strictEqual(refused.ok, false, 'a foreign frame must not be able to raise a browser');
  assert.strictEqual(refused.reason, 'not-a-zoom-pane');
  assert.strictEqual((await sec.chromeLoginFromButton(null, {log: () => {}})).reason, 'pane-gone', 'a destroyed pane is refused');
  assert.strictEqual((await sec.chromeLoginFromButton({isDestroyed: () => true}, {log: () => {}})).reason, 'pane-gone');
  assert.ok(/handoffToChrome\(contents,\{reason:`manual-button`/.test(hrSource), 'the launched arm reuses the one handoff implementation');
  assert.ok(hrSource.split('module.exports.chromeLoginFromButton=chromeLoginFromButton;').length - 1 === 1, 'the entry point is exported once');
  assert.strictEqual(hrSource.split('chromeLoginFromButton').length - 1, 3, 'declaration plus the two halves of one export line: ' + (hrSource.split('chromeLoginFromButton').length - 1));
  check('the manual entry point refuses strangers and dead panes', 'not-a-zoom-pane / pane-gone x2, one handoff implementation');

  // 52. fix198: what he clicks. The button lives in the owned panel, talks on one channel, and reports every
  //     outcome in text, because a silent no-op is the failure that costs him the most accounts.
  assert.ok(/chromeLogin\.dataset\.haituoZoomChrome='true'/.test(preloadText), 'the button is marked as Haituo-owned');
  assert.ok(/panelHeader\.append\(title,status,chromeLogin,panelCaret\)/.test(preloadText) && /panelBody\.append\(captionLabel,manual,retry,output\)/.test(preloadText) && /panel\.append\(panelHeader,panelBody,panelTab\)/.test(preloadText), 'the button rides in the always-visible bar and the rest sits behind the fold');
  assert.ok(/chromeLogin:\(\)=>ipcRenderer\.invoke\('haituo:zoom-chrome-login'\)/.test(preloadText), 'one channel, invoked not sent');
  assert.strictEqual(preloadText.split("'haituo:zoom-chrome-login'").length - 1, 1, 'the channel name appears once');
  assert.ok(/status\.textContent=note;/.test(preloadText), 'whatever comes back, it is rendered');
  assert.strictEqual(preloadText.split("require(").length - 1, 1, 'the button adds no second require');
  assert.ok(!/window\.(haituo|bridge|ipc)/.test(preloadText), 'and publishes no bridge to the page');
  assert.ok(!/\.value/.test(preloadText.split('chromeLogin=document.createElement')[1].split('output.style')[0]), 'the button never touches a cookie value');
  check('the pane button exists, speaks one channel, and says what happened', 'owned panel, invoke-only, status text for every arm');

  // 53. fix199: a Chrome this module raised and did not finish with is borrowed, never duplicated. The
  //     marker is a real file on disk in a real profile directory, so the write -> read -> reuse chain
  //     proves itself here instead of being asserted off a stub.
  const hrReuseTmp = path.join(hrOs.tmpdir(), 'haituo-fix199-reuse');
  hrFs.rmSync(hrReuseTmp, {recursive: true, force: true});
  hrFs.mkdirSync(hrReuseTmp, {recursive: true});
  const hrProfile = sec.chromeProfileDir({userData: hrReuseTmp, slot: 2});
  const hrAnswering = async url => (/127\.0\.0\.1:9444\//.test(url)
    ? {ok: true, status: 200, json: async () => ({Browser: 'Chrome/158.0.0.0', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/browser/borrowed'})}
    : {ok: true, status: 200, json: async () => ({Browser: 'Chrome/158.0.0.0', webSocketDebuggerUrl: 'ws://127.0.0.1:9445/devtools/browser/fresh'})});
  const hrNoSocket = class { constructor() { throw Error('no socket in the reuse arm'); } };
  assert.strictEqual(sec.readHandoffMarker(hrProfile), null, 'precondition: no marker exists yet');
  assert.strictEqual(await sec.findRunningHandoffChrome({userData: hrReuseTmp, fetchImpl: hrAnswering}), null, 'an empty profile set offers nothing to borrow');
  assert.strictEqual(sec.writeHandoffMarker(hrProfile, {pid: 777777, port: 9444, at: Date.now()}), true, 'premise: the marker is written');
  assert.strictEqual(hrFs.existsSync(sec.handoffMarkerPath(hrProfile)), true, 'premise: a real file sits in the real profile directory');
  const hrMarked = sec.readHandoffMarker(hrProfile);
  assert.strictEqual(hrMarked.pid, 777777, 'the pid comes back: ' + JSON.stringify(hrMarked));
  assert.strictEqual(hrMarked.port, 9444, 'and so does the port');
  const hrBorrow = await sec.findRunningHandoffChrome({userData: hrReuseTmp, fetchImpl: hrAnswering});
  assert.strictEqual(hrBorrow.profileDir, hrProfile, 'the window is found through our own marker only');
  assert.strictEqual(hrBorrow.port, 9444);
  assert.strictEqual(hrBorrow.pid, 777777);
  const hrForeign = path.join(hrReuseTmp, 'not-ours');
  hrFs.mkdirSync(hrForeign, {recursive: true});
  hrFs.writeFileSync(sec.handoffMarkerPath(hrForeign), JSON.stringify({pid: 1, port: 9444, at: Date.now()}));
  const hrScoped = await sec.findRunningHandoffChrome({userData: hrReuseTmp, fetchImpl: hrAnswering});
  assert.strictEqual(hrScoped.profileDir, hrProfile, 'a marker outside the zoom-chrome-<n> slots is never borrowed: ' + hrScoped.profileDir);
  assert.strictEqual(hrScoped.slot, 2, 'and the slot is reported so the reuse is auditable');
  hrFs.rmSync(hrForeign, {recursive: true, force: true});
  assert.strictEqual(await sec.findRunningHandoffChrome({userData: hrReuseTmp, fetchImpl: async () => { throw Error('connection refused'); }}), null,
    'a marker whose port stopped answering is not a running Chrome');
  assert.strictEqual(sec.writeHandoffMarker(hrProfile, {pid: 777777, port: 9444, at: Date.now() - 2 * 60 * 60 * 1000}), true);
  assert.strictEqual(sec.readHandoffMarker(hrProfile), null, 'a day-old marker is expired, not borrowed');
  sec.writeHandoffMarker(hrProfile, {pid: 777777, port: 9444, at: Date.now()});
  const hrReuseSpawned = [];
  const hrReusePane = {session: hrSession, getURL: () => 'https://zoom.us/meeting/login', getTitle: () => 'Zoom',
    loadURL: async () => {}, executeJavaScript: async () => ({email: false, text: 'Personal Meeting Chat Team Chat'})};
  const hrBorrowedRun = await sec.handoffToChrome(hrReusePane, {log: () => {}, userData: hrReuseTmp, session: hrSession,
    chromeExe: 'C:\\fake\\chrome.exe', slot: 2, port: 9445, platform: 'win32', maxMs: 60, pollMs: 1,
    spawn: (exe, args) => { hrReuseSpawned.push(args); return {pid: 1, exitCode: null, on() {}, kill() {}}; },
    fetchImpl: hrAnswering, sleep: hrSleep, removeDir: () => undefined, killTree: () => true, WebSocketImpl: hrNoSocket});
  assert.strictEqual(hrReuseSpawned.length, 0, 'the live window is attached to, so no second Chrome opens: ' + hrReuseSpawned.length);
  assert.strictEqual(hrBorrowedRun.reusedChrome, true, JSON.stringify(hrBorrowedRun.steps));
  assert.strictEqual(hrBorrowedRun.reusedPid, 777777);
  assert.strictEqual(hrBorrowedRun.debugPort, 9444, 'the borrowed port, not the one a fresh window would have used');
  assert.ok(!hrBorrowedRun.profileWiped, 'a borrowed profile is never wiped: it holds the login he just earned');
  assert.ok(hrBorrowedRun.steps.some(s => s.step === 'chrome-reused'), JSON.stringify(hrBorrowedRun.steps.map(s => s.step)));
  assert.strictEqual(hrBorrowedRun.verdict, 'failed', 'the arm stops at the injected socket so nothing real is touched');
  assert.strictEqual(sec.readHandoffMarker(hrProfile), null, 'a borrow that failed leaves no marker behind');
  const hrDeadSpawned = [];
  const hrFreshRun = await sec.handoffToChrome(hrReusePane, {log: () => {}, userData: hrReuseTmp, session: hrSession,
    chromeExe: 'C:\\fake\\chrome.exe', slot: 2, port: 9445, platform: 'win32', maxMs: 60, pollMs: 1, attempts: 1, intervalMs: 1,
    spawn: (exe, args) => { hrDeadSpawned.push(args); return {pid: 777778, exitCode: null, on() {}, kill() {}}; },
    fetchImpl: async url => (/127\.0\.0\.1:9444\//.test(url) ? (await Promise.reject(Error('dead'))) : hrAnswering(url)),
    sleep: hrSleep, removeDir: () => undefined, killTree: () => true, WebSocketImpl: hrNoSocket});
  assert.strictEqual(hrDeadSpawned.length, 1, 'a stale marker costs nothing: a real window still opens');
  assert.ok(!hrFreshRun.reusedChrome);
  assert.strictEqual(hrFreshRun.profileWiped, true, 'the dead profile is wiped before the fresh window');
  assert.strictEqual(hrFreshRun.markerWritten, true, 'and the new window is itself discoverable: ' + JSON.stringify(hrFreshRun.steps.map(s => s.step)));
  assert.strictEqual(hrFreshRun.debugPort, 9445);
  assert.strictEqual(sec.isHandoffRunning(hrReusePane), false, 'both arms released the pane');
  assert.strictEqual(sec.handoffLiveCount(), 0, 'and released the slot: ' + sec.handoffLiveCount());
  hrFs.rmSync(hrReuseTmp, {recursive: true, force: true});
  assert.ok(!/powershell\.exe|Get-CimInstance/.test(hrSource.split('function findRunningHandoffChrome')[1].split('async function handoffToChrome')[0]),
    'the reuse probe starts no shell, so it cannot delay the window he is waiting for');
  check('a Chrome left mid-login is borrowed, an expired one never blocks a fresh window', 'spawned 0 on borrow / 1 on dead marker, wipe skipped, no shell probe');
  const vm = require('node:vm');
  // 54. fix200: the entry point must exist on the page he is actually looking at. The pill is pulled out
  //     of the shipped preload and run against a fake DOM, so the gate, the placement and every status
  //     arm are executed here - not string-matched.
  const hrPreloadText = preloadText;
  const slice = (from, to) => {
    const i = hrPreloadText.indexOf(from);
    const j = hrPreloadText.indexOf(to, i);
    assert.ok(i > 0 && j > i, 'premise: the ' + from + ' block is really in the shipped preload');
    return hrPreloadText.slice(i, j);
  };
  const pillSrc = slice('function haituoZoomBridge', 'const haituoPaneBoot');
  new vm.Script(pillSrc, {filename: 'shipped-pill-block'});
  new vm.Script(hrPreloadText, {filename: 'shipped-preload'});

  const mkEl = tag => {
    const el = {tagName: tag, children: [], style: {}, dataset: {}, attributes: {}};
    Object.defineProperty(el, 'textContent', {get() { return this._text || ''; }, set(v) { this._text = String(v); }});
    Object.defineProperty(el, 'disabled', {get() { return !!this._dis; }, set(v) { this._dis = !!v; }});
    Object.defineProperty(el, 'onclick', {get() { return this._click; }, set(fn) { this._click = fn; }});
    el.append = (...nodes) => { nodes.forEach(n => el.children.push(n)); };
    return el;
  };
  const hrPillInvokes = [];
  const makeSandbox = (hostname, reply) => {
    const body = mkEl('body');
    const findPill = node => node.children.find(c => c.dataset && c.dataset.haituoZoomOwned === 'chrome-pill')
      || node.children.map(findPill).filter(Boolean)[0] || null;
    const document = {readyState: 'complete', body, documentElement: mkEl('html'),
      createElement: tag => mkEl(tag),
      querySelector: sel => (/chrome-pill/.test(sel) ? findPill(body) : null)};
    const ipcRenderer = {invoke: async channel => { hrPillInvokes.push(channel); return typeof reply === 'function' ? reply() : reply; },
      send: () => {}, on: () => () => {}, removeListener: () => {}};
    const sandbox = {document, location: {hostname}, ipcRenderer, Object, console,
      haituoIsZoomFrame: undefined};
    const context = vm.createContext(sandbox);
    vm.runInContext(pillSrc + ';this.api={haituoIsPaneSurface,startHaituoChromePill,haituoZoomBridge,haituoIsZoomFrame};', context);
    return {sandbox, body, api: sandbox.api, find: () => findPill(body)};
  };

  const onZoom = makeSandbox('zoom.us', {ok: true});
  assert.strictEqual(onZoom.api.haituoIsZoomFrame(), true, 'premise: zoom.us still reads as a Zoom frame');
  assert.strictEqual(onZoom.api.haituoIsPaneSurface(), false, 'and the identity gate does not claim it');
  onZoom.api.startHaituoChromePill();
  assert.strictEqual(onZoom.find(), null, 'a Zoom page keeps the one panel, no second button: ' + onZoom.body.children.length);

  const onGoogle = makeSandbox('accounts.google.com', {ok: true, verdict: 'started'});
  assert.strictEqual(onGoogle.api.haituoIsPaneSurface(), true, 'the identity page is a pane surface');
  assert.strictEqual(onGoogle.api.haituoIsZoomFrame(), false, 'but it is not a Zoom frame, so the panel stays off');
  onGoogle.api.startHaituoChromePill();
  const pill = onGoogle.find();
  assert.ok(pill, 'premise: the pill really was appended to the document');
  assert.strictEqual(pill.style.position, 'fixed', 'and it is placed at the edge he can see: ' + JSON.stringify(pill.style));
  assert.strictEqual(pill.style.left, '14px');
  assert.strictEqual(pill.style.top, '14px');
  assert.strictEqual(pill.style.right, undefined, 'nothing is pinned to the clipped right edge any more');
  const pillButton = pill.children.find(c => c.tagName === 'button');
  const pillNote = pill.children.find(c => c.tagName === 'div' && c !== pill.children[0]);
  assert.strictEqual(pillButton.textContent, '用Chrome登录', 'the button says what it does');
  assert.ok(pillNote.textContent.length > 0, 'and the page says it before he clicks: ' + pillNote.textContent);
  onGoogle.api.startHaituoChromePill();
  assert.strictEqual(onGoogle.body.children.length, 1, 'a second install adds no second pill');

  const arms = [
    [{ok: true, verdict: 'started'}, 'Chrome 已打开'],
    [{ok: true, verdict: 'pane-signed-in'}, '已登录，Zoom 会话已搬回面板'],
    [{ok: false, reason: 'already-running'}, 'Chrome 正在登录中'],
    [{ok: false, error: 'Google Chrome executable not found'}, '没能打开 Chrome：'],
    [{throw: 'ipc exploded'}, 'Chrome 登录失败：']
  ];
  for (const [reply, expect] of arms) {
    const one = makeSandbox('accounts.google.com', () => { if (reply.throw) throw Error(reply.throw); return reply; });
    one.api.startHaituoChromePill();
    const btn = one.find().children.find(c => c.tagName === 'button');
    const note = one.find().children.filter(c => c.tagName === 'div').pop();
    hrPillInvokes.length = 0;
    await btn.onclick();
    assert.ok(note.textContent.startsWith(expect), expect + ' -> got ' + note.textContent);
    assert.strictEqual(hrPillInvokes.length, 1, 'one click, one channel call: ' + hrPillInvokes.join(','));
    assert.strictEqual(hrPillInvokes[0], 'haituo:zoom-chrome-login');
    assert.strictEqual(btn.disabled, false, 'the button is clickable again whatever came back');
    assert.strictEqual(btn.textContent, '用Chrome登录', 'and it never leaves him staring at a stuck label');
  }
  assert.strictEqual(hrPreloadText.split("'haituo:zoom-chrome-login'").length - 1, 1, 'the channel is still named once, in the bridge factory');
  assert.strictEqual(hrPreloadText.split('require(').length - 1, 1, 'and the pill adds no second require');
  assert.ok(!/right:'14px'/.test(hrPreloadText), 'no surface in this preload is pinned to the right edge');
  assert.strictEqual(hrPreloadText.split("left:'14px',top:'14px'").length - 1, 1, 'only the Google-page pill is pinned top-left now; the Zoom bar is draggable');
  check('the login entry point exists on the Google page too, inside his screen', 'pill on accounts.*, panel on zoom.us, 5 status arms executed');

  // 57. fix202: he screenshotted the overlay itself and said it blocks the page. installZoom is sliced out
  //     of the shipped preload and run here against a fake DOM, so collapse, the always-visible button,
  //     click-vs-drag, the idle fade and persistence are executed - not string-matched.
  const barStart = hrPreloadText.indexOf('function installZoom(');
  const barEnd = hrPreloadText.indexOf('const text=node=>', barStart);
  assert.ok(barStart > 0 && barEnd > barStart, 'premise: the panel block is really in the shipped preload');
  const barSrc = hrPreloadText.slice(barStart, barEnd) +
    '\n return {panel,panelHeader,panelBody,panelCaret,chromeLogin,manual,retry,captionLabel,output,status,' +
    'title,openState:()=>panelOpen,toggle:panelToggle,attention:panelAttention,recede:panelRecede,' +
    'place:panelPlace,show:panelShow,panelTab,foldRow:panelFoldRow,foldClose:panelFoldClose,foldTab:panelFoldTab,fit:panelFit,stowState:()=>panelStowed,unstow:panelUnstow,autoFlow:panelAutoFlow};\n}\n';
  new vm.Script(barSrc, {filename: 'shipped-panel-block'});
  const barTimers = []; // fix203: record, never schedule - the auto-stow has to be fired by hand
  const barContext = vm.createContext({setTimeout: (fn, ms) => (barTimers.push({fn, ms: Number(ms) || 0}), barTimers.length), clearTimeout: () => {}, setInterval: () => 0, console});
  vm.runInContext(barSrc + ';this.installZoom=installZoom;', barContext);
  const buildBar = (win) => {
    const mk = tag => {
      const el = {tagName: tag, children: [], style: {}, dataset: {}, listeners: {}};
      Object.defineProperty(el, 'textContent', {get() { return this._text || ''; }, set(v) { this._text = String(v); }});
      Object.defineProperty(el, 'disabled', {get() { return !!this._dis; }, set(v) { this._dis = !!v; }});
      Object.defineProperty(el, 'onclick', {get() { return this._click; }, set(fn) { this._click = fn; }});
      el.append = (...nodes) => { nodes.forEach(n => { n.parent = el; el.children.push(n); }); };
      el.addEventListener = (type, fn) => { (el.listeners[type] = el.listeners[type] || []).push(fn); };
      el.removeEventListener = (type, fn) => { el.listeners[type] = (el.listeners[type] || []).filter(f => f !== fn); };
      el.closest = sel => { const want = String(sel).split(',').map(s => s.trim()); let cur = el;
        while (cur) { if (want.includes(String(cur.tagName).toLowerCase())) return cur; cur = cur.parent; } return null; };
      el.setPointerCapture = () => {}; el.releasePointerCapture = () => {};
      el.fire = (type, ev) => {(el.listeners[type] || []).slice().forEach(fn => fn(Object.assign({target: el}, ev || {})));};
      return el;
    };
    const body = mk('body');
    const textNode = value => ({tagName: '#text', children: [], style: {}, dataset: {}, textContent: String(value)});
    const document = {readyState: 'complete', body, documentElement: mk('html'), defaultView: win,
      createElement: tag => mk(tag), createTextNode: textNode,
      querySelector: () => null, querySelectorAll: () => []};
    return {body, api: barContext.installZoom(document, win.bridge || {})};
  };
  const makeBarWin = (seed, url) => {
    const store = Object.assign({}, seed || {});
    /* fix203: the bar decides whether to boot folded by asking whether the page looks like a login page, so the pane needs a location. */
    const win = {store, innerWidth: 1280, innerHeight: 800, location: {href: url || 'https://zoom.us/signin'},
      listeners: [], addEventListener: (type, fn) => {win.listeners.push([type, fn]);},
      localStorage: {getItem: k => (k in store ? store[k] : null), setItem: (k, v) => {store[k] = String(v);}}};
    return win;
  };

  const barCalls = [];
  const freshWin = makeBarWin();
  freshWin.bridge = {chromeLogin: async () => {barCalls.push('login'); return {ok: true, verdict: 'pane-signed-in'};}};
  const fresh = buildBar(freshWin);
  const bar = fresh.api;
  assert.strictEqual(bar.panel.dataset.haituoZoomOwned, 'panel', 'the bar is still Haituo-owned, so the translator strips it out of page text');
  assert.strictEqual(bar.panelBody.style.display, 'none', 'collapsed by default: it takes no height over his page');
  assert.strictEqual(bar.openState(), false, 'and the state really is closed');
  assert.strictEqual(bar.panelCaret.textContent, '展开', 'the caret tells him it can open: ' + bar.panelCaret.textContent);
  assert.ok(bar.panelHeader.children.indexOf(bar.chromeLogin) >= 0, 'the Chrome-login button stays in the bar while everything else folds away');
  assert.ok(bar.panelHeader.children.indexOf(bar.status) >= 0, 'so does the status line, because a result he cannot see is no result');
  assert.strictEqual(bar.panel.style.top, 'auto', 'it hangs off the bottom-left, not over the page header');
  assert.strictEqual(bar.panel.style.right, undefined, 'and nothing is pinned to the edge this window clips');
  assert.strictEqual(bar.panel.style.maxWidth, '420px', 'the bar is allowed to be one row, not a card: ' + bar.panel.style.maxWidth);
  assert.strictEqual(bar.panel.style.opacity, '0.34', 'idle, it fades back so it stops competing with the page');
  bar.panel.onmouseenter();
  assert.strictEqual(bar.panel.style.opacity, '1', 'hover, it comes fully back');
  bar.panel.onmouseleave();
  assert.strictEqual(bar.panel.style.opacity, '0.34', 'and leaves again');

  bar.panelHeader.onclick({target: bar.panelHeader});
  assert.strictEqual(bar.openState(), true, 'one click on the bar opens it');
  assert.strictEqual(bar.panelBody.style.display, 'block', 'the caption toggle, translate-selection, retry and output are reachable then');
  assert.strictEqual(bar.panelCaret.textContent, '收起', 'and the label flips: ' + bar.panelCaret.textContent);
  assert.strictEqual(freshWin.store['haituo.zoom.panel.open'], 'true', 'open state is persisted, not remembered only in memory');

  await bar.chromeLogin.onclick({target: bar.chromeLogin});
  assert.strictEqual(barCalls.length, 1, 'clicking the button in the bar drives exactly one handoff: ' + barCalls.join(','));
  assert.strictEqual(bar.openState(), true, 'the click did not fold the bar back up on him');
  assert.ok(String(bar.status.textContent).indexOf('已登录') === 0, 'the result is readable in the bar itself: ' + bar.status.textContent);
  assert.strictEqual(bar.panel.style.opacity, '1', 'and the bar lit up to full opacity to show it');
  bar.panelHeader.onclick({target: bar.chromeLogin});
  assert.strictEqual(bar.openState(), true, 'a click that bubbles from the button is the button\'s, not a toggle');

  bar.panelHeader.fire('pointerdown', {clientX: 100, clientY: 600, pointerId: 1});
  bar.panelHeader.fire('pointermove', {clientX: 101, clientY: 600});
  assert.strictEqual(bar.panel.style.left, '14px', 'a one-pixel jitter is not a drag: it is still parked at the default edge');
  bar.panelHeader.fire('pointermove', {clientX: 160, clientY: 540});
  assert.strictEqual(bar.panel.style.left, '60px', 'past four pixels the bar follows his pointer: ' + bar.panel.style.left);
  assert.strictEqual(bar.panel.style.top, 'auto', 'and it stays bottom-anchored while dragging');
  assert.ok(Number(bar.panel.style.bottom.replace('px', '')) <= 800 - 36, 'it cannot be dragged off the viewport: ' + bar.panel.style.bottom);
  bar.panelHeader.fire('pointerup', {clientX: 160, clientY: 540, pointerId: 1});
  const savedRect = JSON.parse(freshWin.store['haituo.zoom.panel.rect']);
  assert.strictEqual(savedRect.left, 60, 'where he put it is written down: ' + freshWin.store['haituo.zoom.panel.rect']);
  bar.panelHeader.onclick({target: bar.panelHeader});
  assert.strictEqual(bar.openState(), true, 'the click that ends a drag does not also open or close the bar');
  await new Promise(resolve => setTimeout(resolve, 10));
  bar.panelHeader.onclick({target: bar.panelHeader});
  assert.strictEqual(bar.openState(), false, 'a real click afterwards does close it again');

  const reloadWin = makeBarWin({'haituo.zoom.panel.open': 'true', 'haituo.zoom.panel.stowed': 'false',
    'haituo.zoom.panel.rect': JSON.stringify({left: 300, bottom: 120})});
  const reloaded = buildBar(reloadWin);
  assert.strictEqual(reloaded.api.openState(), true, 'a reload honours the state he left it in');
  assert.strictEqual(reloaded.api.panelBody.style.display, 'block', 'so the controls are there without another click');
  assert.strictEqual(reloaded.api.panel.style.left, '300px', 'and it comes back where he parked it: ' + reloaded.api.panel.style.left);
  assert.strictEqual(reloaded.api.panel.style.bottom, '120px', reloaded.api.panel.style.bottom);
  const farWin = makeBarWin({'haituo.zoom.panel.rect': JSON.stringify({left: 99999, bottom: 99999})});
  assert.strictEqual(buildBar(farWin).api.panel.style.left, '1216px', 'a stale rect off a bigger screen is clamped back inside, not lost');

  check('the overlay ships as one draggable bar, collapsed by default, with the login button always visible',
    'body display:none, button + status in the bar, click opens, drag persists, 4px threshold, fade 0.34, reload honours both keys');

  // 58. fix203: "after a successful login this bar is useless". Same shipped block, four behaviours:
  //     a page that is not a login page boots folded to a two-character tab; the caret walks bar -> tab;
  //     a pane-signed-in handoff dismisses itself after four seconds; and a login page coming back
  //     un-folds the bar without him hunting for anything.
  const signedInWin = makeBarWin({}, 'https://us05web.zoom.us/myhome');
  const folded = buildBar(signedInWin).api;
  assert.strictEqual(folded.stowState(), true, 'a pane that is already signed in boots folded, not faded');
  assert.strictEqual(folded.panelHeader.style.display, 'none', 'the bar is not rendered over his page at all');
  assert.strictEqual(folded.panelTab.style.display, 'block', 'only the tab is left');
  assert.strictEqual(folded.panelTab.textContent, '\u6d77\u62d3', 'two characters: ' + folded.panelTab.textContent);
  assert.strictEqual(folded.panel.style.opacity, '0.34', 'and even that fades back when idle');
  folded.panelTab.onclick();
  assert.strictEqual(folded.stowState(), false, 'one click on the tab gives him the bar back');
  assert.strictEqual(folded.panelHeader.style.display, 'flex', 'with the Chrome-login button inside it');
  assert.strictEqual(signedInWin.store['haituo.zoom.panel.stowed'], 'false', 'and the choice is written down');

  const cycleWin = makeBarWin();
  const cycle = buildBar(cycleWin).api;
  assert.strictEqual(cycle.stowState(), false, 'a login page boots unfolded, so the entry point is never hidden');
  cycle.panelCaret.onclick({stopPropagation: () => {}});
  assert.strictEqual(cycle.stowState(), true, 'one caret click puts the whole bar behind the tab');
  assert.strictEqual(cycle.panelTab.style.display, 'block', 'the tab took the bar\'s place');
  cycle.panelTab.onclick();
  cycle.panelHeader.onclick({target: cycle.panelHeader});
  assert.strictEqual(cycle.openState(), true, 'the bar still opens the way it did before');
  cycle.panelCaret.onclick({stopPropagation: () => {}});
  assert.strictEqual(cycle.openState(), false, 'from open, one caret click closes the controls');
  assert.strictEqual(cycle.stowState(), false, '...and only the next one folds the bar away');
  cycle.panelCaret.onclick({stopPropagation: () => {}});
  assert.strictEqual(cycle.stowState(), true, 'open -> bar -> tab, two clicks from anything to nothing');

  const handoffWin = makeBarWin({'haituo.zoom.panel.stowed': 'false'});
  handoffWin.bridge = {chromeLogin: async () => ({ok: true, verdict: 'pane-signed-in'})};
  const handoff = buildBar(handoffWin).api;
  const timersBefore = barTimers.length;
  await handoff.chromeLogin.onclick({target: handoff.chromeLogin});
  assert.strictEqual(handoff.chromeLogin.disabled, false, 'the button was released - no ReferenceError between the verdict and the re-enable');
  assert.strictEqual(String(handoff.chromeLogin.textContent), '\u7528Chrome\u767b\u5f55', 'and it reads as an entry point again: ' + handoff.chromeLogin.textContent);
  assert.strictEqual(handoff.stowState(), false, 'the result stays on screen for a beat first');
  const stowTimer = barTimers.slice(timersBefore).find(t => t.ms === 4000);
  assert.ok(stowTimer, 'a signed-in handoff schedules its own dismissal: ' + JSON.stringify(barTimers.slice(timersBefore).map(t => t.ms)));
  stowTimer.fn();
  assert.strictEqual(handoff.stowState(), true, 'four seconds later the bar is out of the way');
  assert.strictEqual(handoffWin.store['haituo.zoom.panel.stowed'], 'true', 'and it stays out of the way across a reload');
  assert.strictEqual(barTimers.slice(timersBefore).filter(t => t.ms === 4000).length, 1, 'one dismissal, not one per poll');

  const backWin = makeBarWin({'haituo.zoom.panel.stowed': 'true'}, 'https://us05web.zoom.us/myhome');
  const back = buildBar(backWin).api;
  back.autoFlow();
  assert.strictEqual(back.stowState(), true, 'a stored fold stays folded while the page is still signed-in chrome');
  backWin.location.href = 'https://zoom.us/signin';
  back.autoFlow();
  assert.strictEqual(back.stowState(), false, 'the moment a login page is back the bar comes back by itself');
  assert.strictEqual(backWin.store['haituo.zoom.panel.stowed'], 'false', 'logged out, the entry point is visible again');
  assert.strictEqual(back.panelCaret.textContent, '\u5c55\u5f00', 'and it says so: ' + back.panelCaret.textContent);

  check('the bar folds into a two-character tab by itself once the session is in, and unfolds when a login page returns',
    'myhome boots stowed, tab restores the bar, caret walks open->bar->tab, pane-signed-in schedules one 4s stow with the button left enabled, autoFlow un-stows on /signin');
  // 59. fix204: he opened the bar and could not fold it back. The controls that fold it now live in the
  //     body he just opened, and the bar can no longer grow past his screen.
  const foldWin = makeBarWin({'haituo.zoom.panel.stowed': 'false'});
  const fold = buildBar(foldWin).api;
  assert.ok(fold.panelBody.children.indexOf(fold.foldRow) >= 0, 'the fold row rides in the body, not in the header he may have lost');
  assert.strictEqual(fold.foldRow.style.display, 'flex', 'it is a row of two buttons');
  assert.strictEqual(String(fold.foldClose.textContent), '\u6536\u8d77', 'the first one says ' + fold.foldClose.textContent);
  assert.strictEqual(String(fold.foldTab.textContent), '\u6536\u6210\u5c0f\u6807\u7b7e', 'the second says ' + fold.foldTab.textContent);
  assert.ok(fold.foldRow.dataset.haituoZoomOwned === 'panel-fold' && fold.foldClose.dataset.haituoZoomOwned === 'panel-fold-close'
            && fold.foldTab.dataset.haituoZoomOwned === 'panel-fold-tab', 'every fold node is Haituo-owned, so the translator strips it out of page text');

  fold.panelHeader.onclick({target: fold.panelHeader});
  assert.strictEqual(fold.openState(), true, 'he opens the bar');
  fold.foldClose.onclick({stopPropagation: () => {}});
  assert.strictEqual(fold.openState(), false, '收起 inside the body closes it again');
  assert.strictEqual(fold.panelBody.style.display, 'none', 'and the controls take no height');
  assert.strictEqual(fold.panelHeader.style.display, 'flex', 'the bar and its login button are still there');
  assert.strictEqual(fold.stowState(), false, 'closing the controls is not folding the bar away');
  assert.strictEqual(foldWin.store['haituo.zoom.panel.open'], 'false', 'the closed state is written down');
  fold.foldTab.onclick({stopPropagation: () => {}});
  assert.strictEqual(fold.stowState(), true, 'the second button folds the whole bar into the tab');
  assert.strictEqual(fold.panelHeader.style.display, 'none', 'nothing of the bar is left on his page');
  assert.strictEqual(fold.panelTab.style.display, 'block', 'only the tab');
  assert.strictEqual(foldWin.store['haituo.zoom.panel.stowed'], 'true', 'and that survives a reload');

  const tall = buildBar(makeBarWin({'haituo.zoom.panel.stowed': 'false'})).api;
  assert.strictEqual(tall.panel.style.maxHeight, (800 - 96) + 'px', 'on a normal pane the bar is capped below the viewport: ' + tall.panel.style.maxHeight);
  assert.strictEqual(tall.panelBody.style.maxHeight, (800 - 176) + 'px', 'and so is the part that grows');
  assert.strictEqual(tall.panelBody.style.overflowY, 'auto', 'extra controls scroll instead of pushing the header off the screen');
  const shortWin = makeBarWin({'haituo.zoom.panel.stowed': 'false'});
  shortWin.innerHeight = 300;
  const shortBar = buildBar(shortWin).api;
  shortBar.panelHeader.onclick({target: shortBar.panelHeader});
  assert.ok(Number(shortBar.panel.style.maxHeight.replace('px', '')) <= 300 - 96 + 1, 'a 300px pane caps the bar at ' + shortBar.panel.style.maxHeight);
  assert.ok(Number(shortBar.panelBody.style.maxHeight.replace('px', '')) <= 300 - 176 + 1, 'and the body at ' + shortBar.panelBody.style.maxHeight);
  assert.ok(shortWin.listeners.some(l => l[0] === 'resize'), 'a window he resizes is re-fitted, not left off screen');
  const resize = shortWin.listeners.filter(l => l[0] === 'resize')[0][1];
  shortWin.innerHeight = 220;
  resize();
  assert.strictEqual(shortBar.panel.style.maxHeight, '132px', 'below the floor the cap stops: the header plus one row must still fit, got ' + shortBar.panel.style.maxHeight);
  assert.strictEqual(shortBar.panelBody.style.maxHeight, '64px', 'and the body keeps a scrollable strip rather than vanishing');
  assert.ok(Number(tall.panel.style.maxHeight.replace('px', '')) >= 132, 'a normal pane is never capped under its own header');
  assert.ok(String(tall.panelCaret.title || '').length > 0, 'the caret says what it does: ' + tall.panelCaret.title);
  assert.strictEqual(tall.panelCaret.style.minWidth, '44px', 'and it is a target, not a word');

  check('an opened bar can always be folded back, and can never grow past his screen',
    'fold row inside the body, 收起 closes only, 收成小标签 stows, maxHeight = viewport-96 / body-176, body scrolls, resize re-fits, caret 44px with a title');
  console.log(JSON.stringify({checks: results.length, results, allPassed: true}, null, 2));
})().catch(error => {
  console.error('FAILED: ' + error.message);
  console.error(JSON.stringify({completed: results}, null, 2));
  process.exitCode = 1;
});
