'use strict';
// Security regression tests covering CORS, auth/actor enforcement, secret redaction,
// magic-byte upload checks, DoS caps, rate limiting, error sanitization, and proxy.js hardening.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTH_SECRET = 'test-auth-secret';
delete process.env.CORS_ORIGIN;
process.env.PROXY_NO_LISTEN = '1';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-security-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { createProxyServer } = require('../../proxy');
const { SignJWT } = require('jose');

let apiHttp;
let apiPort;
let apiBase;
let proxyHttp;
let proxyBase;
let staticDir;
let adminCookie;
let memberCookie1;
let memberCookie2;
let groupCode;
let otherGroupCode;
let aliceId;
let outsiderId;
let expenseId;

async function req(method, url, { body, headers, cookie } = {}) {
  const res = await fetch(`${apiBase}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

const { makeAdminCookie, redeemAs } = require('./helpers.cjs');

before(async () => {
  await db.init();
  adminCookie = await makeAdminCookie();

  apiHttp = server.app.listen(0, '127.0.0.1');
  await new Promise(r => apiHttp.once('listening', r));
  apiPort = apiHttp.address().port;
  apiBase = `http://127.0.0.1:${apiPort}`;

  staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitdumb-proxy-static-'));
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
  fs.writeFileSync(path.join(staticDir, 'app.js.map'), '{"secret":"sourcemap"}');
  proxyHttp = createProxyServer({ backendPort: apiPort, staticDir });
  await new Promise(r => proxyHttp.listen(0, '127.0.0.1', r));
  proxyBase = `http://127.0.0.1:${proxyHttp.address().port}`;

  const g1 = await req('POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Sec Trip', passcode: '9999' } });
  assert.equal(g1.status, 201);
  groupCode = g1.json.code;
  memberCookie1 = (await redeemAs(apiBase, g1.json.invite_token)).cookie;

  const g2 = await req('POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Other Trip' } });
  assert.equal(g2.status, 201);
  otherGroupCode = g2.json.code;
  memberCookie2 = (await redeemAs(apiBase, g2.json.invite_token)).cookie;

  const m1 = await req('POST', `/api/v1/groups/${groupCode}/members`, { cookie: memberCookie1, body: { name: 'Alice' } });
  assert.equal(m1.status, 201);
  aliceId = m1.json.id;

  const m2 = await req('POST', `/api/v1/groups/${otherGroupCode}/members`, { cookie: memberCookie2, body: { name: 'Outsider' } });
  assert.equal(m2.status, 201);
  outsiderId = m2.json.id;

  const exp = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': aliceId },
    body: { description: 'Hotel', amount: 100, payer_id: aliceId, split_type: 'equal', split_among: [aliceId] },
  });
  assert.equal(exp.status, 201);
  expenseId = exp.json.id;
});

after(async () => {
  server._resetRateLimiters();
  if (proxyHttp) await new Promise(r => proxyHttp.close(r));
  if (apiHttp) await new Promise(r => apiHttp.close(r));
  for (const p of [DB_PATH, DB_PATH + '.tmp']) { try { fs.unlinkSync(p); } catch {} }
  try { fs.rmSync(staticDir, { recursive: true, force: true }); } catch {}
});

test('CORS fails closed when CORS_ORIGIN is unset and headers omit X-Powered-By', async () => {
  const res = await req('GET', `/api/v1/groups/${groupCode}`, {
    cookie: memberCookie1,
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
});

test('group responses strip admin_token and public GET/admin list omit plaintext passcode', async () => {
  const pub = await req('GET', `/api/v1/groups/${groupCode}`, { cookie: memberCookie1 });
  assert.equal(pub.status, 200);
  assert.equal('admin_token' in pub.json, false);
  assert.equal('passcode' in pub.json, false);

  const adminList = await req('GET', '/api/v1/admin/groups', { cookie: adminCookie });
  assert.equal(adminList.status, 200);
  for (const g of adminList.json) {
    assert.equal('admin_token' in g, false);
    assert.equal('passcode' in g, false);
  }

  // Unauthenticated PATCH rejected
  const unauthPatch = await req('PATCH', `/api/v1/groups/${groupCode}`, { body: { name: 'Hacked' } });
  assert.equal(unauthPatch.status, 401);

  // In-group member rename works and does not leak admin_token or passcode
  const memberRename = await req('PATCH', `/api/v1/groups/${groupCode}`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': aliceId },
    body: { name: 'Sec Trip Renamed' },
  });
  assert.equal(memberRename.status, 200);
  assert.equal('admin_token' in memberRename.json, false);
  assert.equal('passcode' in memberRename.json, false);
});

test('mutations reject unauthenticated callers and cross-group actors', async () => {
  // Member edit without auth
  assert.equal((await req('PATCH', `/api/v1/groups/${groupCode}/members/${aliceId}`, {
    cookie: memberCookie1,
    body: { venmo_link: '@attacker' },
  })).status, 401);

  // Expense create/edit/delete without auth
  assert.equal((await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    cookie: memberCookie1,
    body: { description: 'Fake', amount: 10, payer_id: aliceId, split_type: 'equal' },
  })).status, 401);
  assert.equal((await req('PATCH', `/api/v1/groups/${groupCode}/expenses/${expenseId}`, {
    cookie: memberCookie1,
    body: { description: 'Tampered' },
  })).status, 401);
  assert.equal((await req('DELETE', `/api/v1/groups/${groupCode}/expenses/${expenseId}`, { cookie: memberCookie1 })).status, 401);

  // Cross-group member cannot edit expense
  assert.equal((await req('PATCH', `/api/v1/groups/${groupCode}/expenses/${expenseId}`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': outsiderId },
    body: { description: 'CrossGroup' },
  })).status, 401);

  // Settlement create without auth
  assert.equal((await req('POST', `/api/v1/groups/${groupCode}/settlements`, {
    cookie: memberCookie1,
    body: { from_id: aliceId, to_id: outsiderId, amount: 10 },
  })).status, 401);

  // Note patch/delete without auth
  const note = await req('POST', `/api/v1/groups/${groupCode}/notes`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': aliceId },
    body: { body: 'Door code 1234' },
  });
  assert.equal(note.status, 201);
  assert.equal((await req('PATCH', `/api/v1/groups/${groupCode}/notes/${note.json.id}`, {
    cookie: memberCookie1,
    body: { body: 'Tampered' },
  })).status, 401);
  assert.equal((await req('DELETE', `/api/v1/groups/${groupCode}/notes/${note.json.id}`, { cookie: memberCookie1 })).status, 401);
});

test('attachments enforce actor auth, magic-byte validation, and cross-group delete isolation', async () => {
  // Unauthenticated upload rejected before storage
  const unauthForm = new FormData();
  unauthForm.append('receipt', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' }), 'a.png');
  const unauthUp = await fetch(`${apiBase}/api/v1/groups/${groupCode}/expenses/${expenseId}/attachments`, {
    method: 'POST',
    headers: { cookie: memberCookie1 },
    body: unauthForm,
  });
  assert.equal(unauthUp.status, 401);

  // Disguised HTML/text claiming to be PNG rejected via magic bytes
  const fakeForm = new FormData();
  fakeForm.append('receipt', new Blob(['<html>not a png</html>'], { type: 'image/png' }), 'fake.png');
  const fakeUp = await fetch(`${apiBase}/api/v1/groups/${groupCode}/expenses/${expenseId}/attachments`, {
    method: 'POST',
    headers: { cookie: memberCookie1, 'x-member-id': aliceId },
    body: fakeForm,
  });
  assert.equal(fakeUp.status, 400);
  const fakeBody = await fakeUp.json();
  assert.match(fakeBody.error, /does not match/i);

  // Disallowed extension returns clean JSON 400 (no stack trace HTML)
  const badExtForm = new FormData();
  badExtForm.append('receipt', new Blob(['<svg></svg>'], { type: 'image/svg+xml' }), 'xss.svg');
  const badExtUp = await fetch(`${apiBase}/api/v1/groups/${groupCode}/expenses/${expenseId}/attachments`, {
    method: 'POST',
    headers: { cookie: memberCookie1, 'x-member-id': aliceId },
    body: badExtForm,
  });
  assert.equal(badExtUp.status, 400);
  const badExtText = await badExtUp.text();
  assert.equal(badExtText.includes('at '), false, 'must not leak stack trace');

  // Valid PNG succeeds
  const validForm = new FormData();
  validForm.append('receipt', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' }), 'real.png');
  const validUp = await fetch(`${apiBase}/api/v1/groups/${groupCode}/expenses/${expenseId}/attachments`, {
    method: 'POST',
    headers: { cookie: memberCookie1, 'x-member-id': aliceId },
    body: validForm,
  });
  assert.equal(validUp.status, 201);
  const att = await validUp.json();

  // Unauthenticated and cross-group DELETE rejected
  assert.equal((await req('DELETE', `/api/v1/groups/${groupCode}/attachments/${att.id}`)).status, 401);
  assert.equal((await req('DELETE', `/api/v1/groups/${groupCode}/attachments/${att.id}`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': outsiderId },
  })).status, 401);

  // Owning group member DELETE succeeds
  assert.equal((await req('DELETE', `/api/v1/groups/${groupCode}/attachments/${att.id}`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': aliceId },
  })).status, 200);
});

test('DoS caps reject huge nights ranges, oversized descriptions, malformed JSON, and excessive 401 probes', async () => {
  const hugeNights = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': aliceId },
    body: {
      description: 'Huge stay',
      amount: 100,
      payer_id: aliceId,
      split_type: 'nights',
      split_among: [aliceId],
      num_nights: 500000,
      nights: { [aliceId]: ['Night 1'] },
    },
  });
  assert.equal(hugeNights.status, 400);
  assert.match(hugeNights.json.error, /366/);

  const hugeDateRange = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': aliceId },
    body: {
      description: 'Decade stay',
      amount: 100,
      payer_id: aliceId,
      split_type: 'nights',
      split_among: [aliceId],
      date_range_start: '2020-01-01',
      date_range_end: '2030-01-01',
      nights: { [aliceId]: ['2020-01-01'] },
    },
  });
  assert.equal(hugeDateRange.status, 400);

  const longDesc = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': aliceId },
    body: {
      description: 'x'.repeat(201),
      amount: 10,
      payer_id: aliceId,
      split_type: 'equal',
    },
  });
  assert.equal(longDesc.status, 400);

  // Malformed JSON returns clean 400 JSON without stack trace
  const badJson = await req('POST', `/api/v1/groups/${groupCode}/members`, { cookie: memberCookie1, body: '{bad json' });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.json.error, 'Invalid JSON body');

  // Rate limiter kicks in after 30 unauthenticated group code probes from one IP
  server._resetRateLimiters();
  for (let i = 0; i < 30; i++) {
    const r = await req('GET', `/api/v1/groups/NOPE${String(i).padStart(2, '0')}`, {
      headers: { 'cf-connecting-ip': '203.0.113.99' },
    });
    assert.equal(r.status, 401);
  }
  const blocked = await req('GET', `/api/v1/groups/${groupCode}`, {
    headers: { 'cf-connecting-ip': '203.0.113.99' },
  });
  assert.equal(blocked.status, 429);
  server._resetRateLimiters();
});

test('proxy.js sets security headers, blocks path traversal and .map files, and caps body size', async () => {
  const html = await fetch(`${proxyBase}/splitdumb/`);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(html.headers.get('x-frame-options'), 'DENY');
  assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
  assert.match(html.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);

  // Traversal encoded attempt rejected
  const traversal = await fetch(`${proxyBase}/splitdumb/..%2f..%2fetc/passwd`);
  assert.equal(traversal.status, 403);

  // Source maps blocked
  const mapRes = await fetch(`${proxyBase}/splitdumb/app.js.map`);
  assert.equal(mapRes.status, 404);

  // Oversized non-multipart body rejected with 413
  const bigBody = JSON.stringify({ name: 'a'.repeat(1024 * 1024 + 100) });
  const bigRes = await fetch(`${proxyBase}/splitdumb/api/v1/groups/${groupCode}/members`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: memberCookie1 },
    body: bigBody,
  });
  assert.equal(bigRes.status, 413);

  // Valid API proxying works with security headers
  const apiRes = await fetch(`${proxyBase}/splitdumb/api/v1/groups/${groupCode}`, {
    headers: { cookie: memberCookie1 },
  });
  assert.equal(apiRes.status, 200);
  assert.equal(apiRes.headers.get('referrer-policy'), 'no-referrer');
  assert.match(apiRes.headers.get('cache-control') || '', /no-store/);
});

test('groups-summary returns batch auth-gated statuses without leaking existence', async () => {
  // Authorized member sees active group name; other group and nonexistent code both return identical 401
  const memberRes = await req('GET', `/api/v1/groups-summary?codes=${groupCode},${otherGroupCode},NOPE99`, {
    cookie: memberCookie1,
  });
  assert.equal(memberRes.status, 200);
  assert.equal(memberRes.json.results[groupCode].status, 200);
  assert.ok(memberRes.json.results[groupCode].name);
  assert.deepEqual(memberRes.json.results[otherGroupCode], { status: 401 });
  assert.deepEqual(memberRes.json.results.NOPE99, { status: 401 });

  // Unauthenticated caller sees identical 401 for existing and missing codes
  const anonRes = await req('GET', `/api/v1/groups-summary?codes=${groupCode},NOPE99`);
  assert.equal(anonRes.status, 200);
  assert.deepEqual(anonRes.json.results[groupCode], { status: 401 });
  assert.deepEqual(anonRes.json.results.NOPE99, { status: 401 });

  // Master admin sees 200 for existing and 404 for missing
  const adminRes = await req('GET', `/api/v1/groups-summary?codes=${groupCode},NOPE99`, {
    cookie: adminCookie,
  });
  assert.equal(adminRes.status, 200);
  assert.equal(adminRes.json.results[groupCode].status, 200);
  assert.deepEqual(adminRes.json.results.NOPE99, { status: 404 });

  // Archived group returns 410 for member cookie
  const arch = await req('POST', `/api/v1/groups/${groupCode}/archive`, { cookie: adminCookie });
  assert.equal(arch.status, 200);
  const archSummary = await req('GET', `/api/v1/groups-summary?codes=${groupCode}`, { cookie: memberCookie1 });
  assert.deepEqual(archSummary.json.results[groupCode], { status: 410 });
  const reopen = await req('POST', `/api/v1/groups/${groupCode}/reopen`, { cookie: adminCookie });
  assert.equal(reopen.status, 200);
});

test('proxy.js serves gzip, ETag 304, immutable hashed assets, and preserves immutable attachment cache-control', async () => {
  const assetsDir = path.join(staticDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'bundle-abc123.js'), 'console.log("hello");'.repeat(40));

  const assetRes = await fetch(`${proxyBase}/splitdumb/assets/bundle-abc123.js`, {
    headers: { 'accept-encoding': 'gzip' },
  });
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(assetRes.headers.get('content-encoding'), 'gzip');
  assert.match(assetRes.headers.get('vary') || '', /Accept-Encoding/i);
  const etag = assetRes.headers.get('etag');
  assert.ok(etag);

  const notMod = await fetch(`${proxyBase}/splitdumb/assets/bundle-abc123.js`, {
    headers: { 'if-none-match': etag },
  });
  assert.equal(notMod.status, 304);

  // Upload attachment and confirm immutable Cache-Control survives proxy.js
  const form = new FormData();
  form.append('receipt', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' }), 'cache.png');
  const up = await fetch(`${proxyBase}/splitdumb/api/v1/groups/${groupCode}/expenses/${expenseId}/attachments`, {
    method: 'POST',
    headers: { cookie: memberCookie1, 'x-member-id': aliceId },
    body: form,
  });
  assert.equal(up.status, 201);
  const att = await up.json();

  const fileRes = await fetch(`${proxyBase}/splitdumb/api/v1/groups/${groupCode}/attachments/${att.id}/file`, {
    headers: { cookie: memberCookie1 },
  });
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(fileRes.headers.get('pragma'), null);
  assert.equal(fileRes.headers.get('expires'), null);

  await req('DELETE', `/api/v1/groups/${groupCode}/attachments/${att.id}`, {
    cookie: memberCookie1,
    headers: { 'x-member-id': aliceId },
  });
});
