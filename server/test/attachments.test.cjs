'use strict';
// Attachment upload, list, inline file serving, and delete API contract tests
// against the Express app backed by an isolated temp sql.js database (DB_PATH).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTH_SECRET = 'test-auth-secret';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-attachments-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { SignJWT } = require('jose');

let http;
let baseUrl;
let adminCookie;
let groupCode;
let inviteToken;
let memberId;
let expenseId;

async function req(method, url, { body, headers } = {}) {
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(adminCookie ? { cookie: adminCookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  return { status: res.status, json, headers: res.headers };
}

before(async () => {
  await db.init();
  adminCookie = `johnzhong_session=${await new SignJWT({ username: 'tester', role: 'admin' })
    .setProtectedHeader({ alg: 'HS256' })
    .sign(new TextEncoder().encode(process.env.AUTH_SECRET))}`;
  http = server.app.listen(0, '127.0.0.1');
  await new Promise(r => http.once('listening', r));
  baseUrl = `http://127.0.0.1:${http.address().port}`;

  const g = await req('POST', '/api/v1/groups', { body: { name: 'Receipt Trip' } });
  assert.equal(g.status, 201);
  groupCode = g.json.code;
  inviteToken = g.json.invite_token;

  const m = await req('POST', `/api/v1/groups/${groupCode}/members`, { body: { name: 'Alice' } });
  assert.equal(m.status, 201);
  memberId = m.json.id;

  const exp = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    headers: { 'x-member-id': memberId },
    body: {
      description: 'Dinner',
      amount: 42.5,
      payer_id: memberId,
      split_type: 'equal',
      split_members: [memberId],
    },
  });
  assert.equal(exp.status, 201);
  expenseId = exp.json.id;
});

after(async () => {
  await new Promise(r => http.close(r));
  try { fs.unlinkSync(DB_PATH); } catch {}
});

test('upload, list, view inline file, and delete attachment', async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const form = new FormData();
  form.append('receipt', new Blob([pngBytes], { type: 'image/png' }), 'receipt-test.png');

  const { redeemAs } = require('./helpers.cjs');
  const memberCookie = (await redeemAs(baseUrl, inviteToken)).cookie;

  const uploadRes = await fetch(`${baseUrl}/api/v1/groups/${groupCode}/expenses/${expenseId}/attachments`, {
    method: 'POST',
    headers: { cookie: memberCookie, 'x-member-id': memberId },
    body: form,
  });
  assert.equal(uploadRes.status, 201);
  const uploaded = await uploadRes.json();
  assert.ok(uploaded.id);
  assert.equal(uploaded.filename, 'receipt-test.png');
  assert.equal(uploaded.mimetype, 'image/png');

  const listRes = await req('GET', `/api/v1/groups/${groupCode}/expenses/${expenseId}/attachments`);
  assert.equal(listRes.status, 200);
  assert.equal(listRes.json.length, 1);
  assert.equal(listRes.json[0].id, uploaded.id);

  const fileRes = await fetch(`${baseUrl}/api/v1/groups/${groupCode}/attachments/${uploaded.id}/file`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(fileRes.status, 200);
  assert.match(fileRes.headers.get('content-type') || '', /image\/png/);
  assert.match(fileRes.headers.get('content-disposition') || '', /^inline; filename="receipt-test\.png"$/);
  assert.equal(fileRes.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  const bodyBuf = Buffer.from(await fileRes.arrayBuffer());
  assert.deepEqual(bodyBuf, pngBytes);

  const delRes = await req('DELETE', `/api/v1/groups/${groupCode}/attachments/${uploaded.id}`, {
    headers: { 'x-member-id': memberId },
  });
  assert.equal(delRes.status, 200);

  const missingRes = await fetch(`${baseUrl}/api/v1/groups/${groupCode}/attachments/${uploaded.id}/file`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(missingRes.status, 404);
});

test('GET /api/v1/groups/:code/attachments/:id/file returns 404 for unknown id', async () => {
  const res = await fetch(`${baseUrl}/api/v1/groups/${groupCode}/attachments/nonexistent-id/file`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(res.status, 404);
});
