'use strict';
// Group access gating, cryptographic invite links, scoped cookies,
// lifecycle/auto-archive, roster lock, and migration backfill tests.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const initSqlJs = require('sql.js');

process.env.AUTH_SECRET = 'test-auth-secret';
process.env.GROUP_ARCHIVE_DAYS = '90';
process.env.INVITE_RATE_LIMIT = '100';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-access-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { makeAdminCookie, redeemAs, apiReq } = require('./helpers.cjs');

let http;
let baseUrl;
let adminCookie;

before(async () => {
  // Seed an old-schema database before db.init() to verify idempotent migration & backfill
  const SQL = await initSqlJs();
  const legacyDb = new SQL.Database();
  legacyDb.run(`
    CREATE TABLE groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT UNIQUE NOT NULL,
      admin_token TEXT,
      passcode TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO groups (id, name, code, admin_token, passcode)
    VALUES ('legacy-grp-1', 'Legacy Trip', 'LEG123', 'old-secret', 'old-pass');
  `);
  fs.writeFileSync(DB_PATH, Buffer.from(legacyDb.export()));
  legacyDb.close();

  await db.init();
  adminCookie = await makeAdminCookie();
  http = server.app.listen(0, '127.0.0.1');
  await new Promise(r => http.once('listening', r));
  baseUrl = `http://127.0.0.1:${http.address().port}`;
});

after(async () => {
  server._resetRateLimiters();
  if (http) await new Promise(r => http.close(r));
  for (const p of [DB_PATH, DB_PATH + '.tmp']) { try { fs.unlinkSync(p); } catch {} }
});

test('migration backfills invite_token, last_activity_at, and retention_mode on legacy groups', async () => {
  const row = db.prepare('SELECT * FROM groups WHERE id = ?').get('legacy-grp-1');
  assert.ok(row.invite_token && row.invite_token.length >= 16);
  assert.ok(row.last_activity_at);
  assert.equal(row.retention_mode, 'auto_archive');
  assert.equal(row.access_version, 1);

  // Admin can read legacy group, and response strips admin_token and passcode
  const res = await apiReq(baseUrl, 'GET', '/api/v1/groups/LEG123', { cookie: adminCookie });
  assert.equal(res.status, 200);
  assert.equal('admin_token' in res.json, false);
  assert.equal('passcode' in res.json, false);
  assert.equal(res.json.invite_token, row.invite_token);
});

test('unauthenticated requests return identical 401 for valid and nonexistent group codes', async () => {
  const created = await apiReq(baseUrl, 'POST', '/api/v1/groups', {
    cookie: adminCookie,
    body: { name: 'Ski Trip' },
  });
  assert.equal(created.status, 201);
  const code = created.json.code;

  for (const suffix of ['', '/info', '/audit', '/attachments/fake/file']) {
    const validRes = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}${suffix}`);
    const missingRes = await apiReq(baseUrl, 'GET', `/api/v1/groups/NOPE00${suffix}`);
    assert.equal(validRes.status, 401, `valid ${suffix} -> 401`);
    assert.equal(missingRes.status, 401, `missing ${suffix} -> 401`);
    assert.deepEqual(validRes.json, missingRes.json, `identical body for ${suffix}`);
    assert.equal(validRes.json.code, 'GROUP_ACCESS_REQUIRED');
  }
});

test('invite status leaks no metadata; redeem sets HttpOnly cookie and merges multiple groups', async () => {
  const g1 = (await apiReq(baseUrl, 'POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Trip A' } })).json;
  const g2 = (await apiReq(baseUrl, 'POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Trip B' } })).json;

  // Status leaks no group name/code
  const st = await apiReq(baseUrl, 'GET', `/api/v1/invite/${g1.invite_token}/status`);
  assert.equal(st.status, 200);
  assert.deepEqual(st.json, { valid: true });

  // Invalid token -> 404
  const bad = await apiReq(baseUrl, 'GET', '/api/v1/invite/does-not-exist/status');
  assert.equal(bad.status, 404);
  assert.deepEqual(bad.json, { valid: false, reason: 'invalid' });

  // Redeem g1
  const r1 = await redeemAs(baseUrl, g1.invite_token);
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.json, { code: g1.code, name: 'Trip A' });
  assert.match(r1.setCookie || '', /HttpOnly/i);
  assert.match(r1.setCookie || '', /SameSite=Lax/i);

  // Redeem g2 with g1's cookie -> merged cookie unlocks both g1 and g2
  const r2 = await redeemAs(baseUrl, g2.invite_token, r1.cookie);
  assert.equal(r2.status, 200);
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g1.code}`, { cookie: r2.cookie })).status, 200);
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g2.code}`, { cookie: r2.cookie })).status, 200);

  // Member can see invite_token when enabled, cannot when paused
  const asMember = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g1.code}`, { cookie: r2.cookie });
  assert.equal(asMember.json.invite_token, g1.invite_token);

  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g1.code}/settings`, {
    cookie: adminCookie,
    body: { invite_enabled: false },
  });
  const pausedMember = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g1.code}`, { cookie: r2.cookie });
  assert.equal(pausedMember.json.invite_token, null);
  assert.equal(pausedMember.json.invite_enabled, false);
  const pausedStatus = await apiReq(baseUrl, 'GET', `/api/v1/invite/${g1.invite_token}/status`);
  assert.equal(pausedStatus.status, 404);
});

test('rotate invite keeps existing cookies valid; revoke invalidates both token and cookies', async () => {
  const g = (await apiReq(baseUrl, 'POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Rotate Trip' } })).json;
  const oldToken = g.invite_token;
  const redeemed = await redeemAs(baseUrl, oldToken);
  assert.equal(redeemed.status, 200);

  // Rotate invite link
  const rotated = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/invite/rotate`, { cookie: adminCookie });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.json.invite_token, oldToken);

  // Old invite token fails; existing member cookie still works
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/invite/${oldToken}/status`)).status, 404);
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: redeemed.cookie })).status, 200);

  // Revoke all access
  const revoked = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/access/revoke`, { cookie: adminCookie });
  assert.equal(revoked.status, 200);
  assert.notEqual(revoked.json.invite_token, rotated.json.invite_token);
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: redeemed.cookie })).status, 401);
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/invite/${rotated.json.invite_token}/status`)).status, 404);

  // New invite token works
  const rNew = await redeemAs(baseUrl, revoked.json.invite_token);
  assert.equal(rNew.status, 200);
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: rNew.cookie })).status, 200);
});

test('rolling 90-day archive, GET non-extension, admin edit non-reopen, evergreen, and reopen', async () => {
  const g = (await apiReq(baseUrl, 'POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Archive Trip' } })).json;
  const redeemed = await redeemAs(baseUrl, g.invite_token);
  const member = (await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members`, {
    cookie: redeemed.cookie,
    body: { name: 'Bob' },
  })).json;

  // GET does not extend last_activity_at
  const beforeGet = (await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: adminCookie })).json.last_activity_at;
  await new Promise(r => setTimeout(r, 20));
  await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: redeemed.cookie });
  const afterGet = (await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: adminCookie })).json.last_activity_at;
  assert.equal(afterGet, beforeGet);

  // Content mutation extends last_activity_at
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/notes`, {
    cookie: redeemed.cookie,
    headers: { 'x-member-id': member.id },
    body: { body: 'Packing list' },
  });
  const afterNote = (await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: adminCookie })).json.last_activity_at;
  assert.notEqual(afterNote, beforeGet);

  // Backdate last_activity_at > 90 days -> 410 for member & invite, 200 for Admin
  const staleIso = new Date(Date.now() - 91 * 86400_000).toISOString();
  db.prepare('UPDATE groups SET last_activity_at = ? WHERE id = ?').run(staleIso, g.id);

  const memberStale = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: redeemed.cookie });
  assert.equal(memberStale.status, 410);
  assert.equal(memberStale.json.code, 'GROUP_ARCHIVED');
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/invite/${g.invite_token}/status`)).status, 410);

  const adminStale = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: adminCookie });
  assert.equal(adminStale.status, 200);
  assert.equal(adminStale.json.is_archived, true);

  // Admin editing an inactivity-archived group does NOT auto-reopen it (D2)
  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g.code}`, {
    cookie: adminCookie,
    body: { name: 'Archive Trip Renamed' },
  });
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: redeemed.cookie })).status, 410);

  // Toggling evergreen restores member access
  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g.code}/settings`, {
    cookie: adminCookie,
    body: { retention_mode: 'evergreen' },
  });
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: redeemed.cookie })).status, 200);

  // Manual archive -> 410, Reopen -> 200
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/archive`, { cookie: adminCookie });
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: redeemed.cookie })).status, 410);
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/reopen`, { cookie: adminCookie });
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: redeemed.cookie })).status, 200);
});

test('roster_locked blocks non-admin add and delete member (403) while allowing Admin', async () => {
  const g = (await apiReq(baseUrl, 'POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Locked Roster' } })).json;
  const redeemed = await redeemAs(baseUrl, g.invite_token);
  const alice = (await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members`, {
    cookie: redeemed.cookie,
    body: { name: 'Alice' },
  })).json;
  const bob = (await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members`, {
    cookie: redeemed.cookie,
    body: { name: 'Bob' },
  })).json;

  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g.code}/settings`, {
    cookie: adminCookie,
    body: { roster_locked: true },
  });

  // Member cannot add or delete
  assert.equal((await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members`, {
    cookie: redeemed.cookie,
    body: { name: 'Carol' },
  })).status, 403);
  assert.equal((await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${g.code}/members/${bob.id}?force=true`, {
    cookie: redeemed.cookie,
    headers: { 'x-member-id': alice.id },
  })).status, 403);

  // Admin can add and delete
  const carol = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members`, {
    cookie: adminCookie,
    body: { name: 'Carol' },
  });
  assert.equal(carol.status, 201);
  assert.equal((await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${g.code}/members/${bob.id}?force=true`, {
    cookie: adminCookie,
  })).status, 200);
});

test('scoped attachment routes block cross-group access and legacy unscoped routes are gone', async () => {
  const g1 = (await apiReq(baseUrl, 'POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Att 1' } })).json;
  const g2 = (await apiReq(baseUrl, 'POST', '/api/v1/groups', { cookie: adminCookie, body: { name: 'Att 2' } })).json;
  const c1 = (await redeemAs(baseUrl, g1.invite_token)).cookie;
  const c2 = (await redeemAs(baseUrl, g2.invite_token)).cookie;

  const m1 = (await apiReq(baseUrl, 'POST', `/api/v1/groups/${g1.code}/members`, { cookie: c1, body: { name: 'M1' } })).json;
  const exp1 = (await apiReq(baseUrl, 'POST', `/api/v1/groups/${g1.code}/expenses`, {
    cookie: c1,
    headers: { 'x-member-id': m1.id },
    body: { description: 'Receipt', amount: 25, payer_id: m1.id, split_type: 'equal', split_among: [m1.id] },
  })).json;

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const form = new FormData();
  form.append('receipt', new Blob([pngBytes], { type: 'image/png' }), 'r.png');
  const up = await fetch(`${baseUrl}/api/v1/groups/${g1.code}/expenses/${exp1.id}/attachments`, {
    method: 'POST',
    headers: { cookie: c1, 'x-member-id': m1.id },
    body: form,
  });
  assert.equal(up.status, 201);
  const att = await up.json();

  // Scoped fetch works for g1 member, fails 404 for g2 member (using g2's code) & 401 for g2 member (using g1's code)
  assert.equal((await fetch(`${baseUrl}/api/v1/groups/${g1.code}/attachments/${att.id}/file`, { headers: { cookie: c1 } })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/v1/groups/${g2.code}/attachments/${att.id}/file`, { headers: { cookie: c2 } })).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/v1/groups/${g1.code}/attachments/${att.id}/file`, { headers: { cookie: c2 } })).status, 401);

  // Legacy unscoped routes removed
  assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${att.id}/file`, { headers: { cookie: adminCookie } })).status, 404);
  assert.equal((await apiReq(baseUrl, 'DELETE', `/api/v1/attachments/${att.id}`, { cookie: adminCookie })).status, 404);

  // Scoped delete works for g1 member
  assert.equal((await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${g1.code}/attachments/${att.id}`, {
    cookie: c1,
    headers: { 'x-member-id': m1.id },
  })).status, 200);
});

test('default_lang can be set on create and updated via settings (validates en/zh)', async () => {
  const bad = await apiReq(baseUrl, 'POST', '/api/v1/groups', {
    cookie: adminCookie,
    body: { name: 'Bad Lang', default_lang: 'fr' },
  });
  assert.equal(bad.status, 400);

  const created = await apiReq(baseUrl, 'POST', '/api/v1/groups', {
    cookie: adminCookie,
    body: { name: '中文群组', default_lang: 'zh' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.default_lang, 'zh');

  const updated = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${created.json.code}/settings`, {
    cookie: adminCookie,
    body: { default_lang: 'en' },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.default_lang, 'en');

  const badUpdate = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${created.json.code}/settings`, {
    cookie: adminCookie,
    body: { default_lang: 'es' },
  });
  assert.equal(badUpdate.status, 400);
});
