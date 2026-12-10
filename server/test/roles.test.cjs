'use strict';
// Role hierarchy & per-group ownership tests:
// Master (admin) vs Group Admin (group_admin) vs Viewer vs Invite Participant + future co_admin.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const initSqlJs = require('sql.js');

process.env.AUTH_SECRET = 'test-auth-secret';
process.env.MASTER_ADMIN_USER = 'jzing';
process.env.INVITE_RATE_LIMIT = '100';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-roles-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { makeSessionCookie, redeemAs, apiReq } = require('./helpers.cjs');

let http;
let baseUrl;
let masterCookie;
let aliceCookie;
let bobCookie;
let viewerCookie;

before(async () => {
  // Seed a pre-group_admins DB to verify backfill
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
    INSERT INTO groups (id, name, code) VALUES ('legacy-1', 'Legacy Group', 'LEG001');
  `);
  fs.writeFileSync(DB_PATH, Buffer.from(legacyDb.export()));
  legacyDb.close();

  await db.init();
  masterCookie = await makeSessionCookie('jzing', 'admin');
  aliceCookie = await makeSessionCookie('alice', 'group_admin');
  bobCookie = await makeSessionCookie('bob', 'group_admin');
  viewerCookie = await makeSessionCookie('viewer1', 'viewer');

  http = server.app.listen(0, '127.0.0.1');
  await new Promise(r => http.once('listening', r));
  baseUrl = `http://127.0.0.1:${http.address().port}`;
});

after(async () => {
  server._resetRateLimiters();
  if (http) await new Promise(r => http.close(r));
  for (const p of [DB_PATH, DB_PATH + '.tmp']) { try { fs.unlinkSync(p); } catch {} }
});

test('migration backfills legacy groups to MASTER_ADMIN_USER as owner', async () => {
  const row = db.prepare('SELECT * FROM group_admins WHERE group_id = ?').get('legacy-1');
  assert.ok(row);
  assert.equal(row.username, 'jzing');
  assert.equal(row.role, 'owner');
});

test('viewer cannot list admin groups or create groups', async () => {
  const listRes = await apiReq(baseUrl, 'GET', '/api/v1/admin/groups', { cookie: viewerCookie });
  assert.equal(listRes.status, 403);

  const createRes = await apiReq(baseUrl, 'POST', '/api/v1/groups', {
    cookie: viewerCookie,
    body: { name: 'Nope' },
  });
  assert.equal(createRes.status, 403);
});

test('group_admin isolation: Alice and Bob only see and manage their own groups', async () => {
  // Alice creates a group
  const aCreate = await apiReq(baseUrl, 'POST', '/api/v1/groups', {
    cookie: aliceCookie,
    body: { name: 'Alice Trip' },
  });
  assert.equal(aCreate.status, 201);
  assert.equal(aCreate.json.owner_username, 'alice');
  assert.equal(aCreate.json.can_manage, true);
  assert.equal(aCreate.json.can_delete, true);
  const aliceCode = aCreate.json.code;

  // Bob creates a group
  const bCreate = await apiReq(baseUrl, 'POST', '/api/v1/groups', {
    cookie: bobCookie,
    body: { name: 'Bob Trip' },
  });
  assert.equal(bCreate.status, 201);
  assert.equal(bCreate.json.owner_username, 'bob');
  const bobCode = bCreate.json.code;
  const bobInvite = bCreate.json.invite_token;

  // Alice's admin list only includes Alice Trip
  const aList = await apiReq(baseUrl, 'GET', '/api/v1/admin/groups', { cookie: aliceCookie });
  assert.equal(aList.status, 200);
  assert.deepEqual(aList.json.map(g => g.code), [aliceCode]);

  // Bob's admin list only includes Bob Trip
  const bList = await apiReq(baseUrl, 'GET', '/api/v1/admin/groups', { cookie: bobCookie });
  assert.equal(bList.status, 200);
  assert.deepEqual(bList.json.map(g => g.code), [bobCode]);

  // Master sees all groups (Legacy + Alice + Bob)
  const mList = await apiReq(baseUrl, 'GET', '/api/v1/admin/groups', { cookie: masterCookie });
  assert.equal(mList.status, 200);
  const mCodes = new Set(mList.json.map(g => g.code));
  assert.ok(mCodes.has('LEG001'));
  assert.ok(mCodes.has(aliceCode));
  assert.ok(mCodes.has(bobCode));

  // Alice cannot open or manage Bob's group without invite cookie
  assert.equal((await apiReq(baseUrl, 'GET', `/api/v1/groups/${bobCode}`, { cookie: aliceCookie })).status, 401);
  assert.equal((await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${bobCode}/settings`, { cookie: aliceCookie, body: { roster_locked: true } })).status, 401);
  assert.equal((await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${bobCode}`, { cookie: aliceCookie })).status, 401);

  // Alice joins Bob's group via invite link — acts as participant, NOT admin
  const redeemed = await redeemAs(baseUrl, bobInvite);
  assert.equal(redeemed.status, 200);
  const aliceWithInvite = `${aliceCookie}; ${redeemed.cookie}`;

  const aReadBob = await apiReq(baseUrl, 'GET', `/api/v1/groups/${bobCode}`, { cookie: aliceWithInvite });
  assert.equal(aReadBob.status, 200);
  assert.equal(aReadBob.json.can_manage, false);
  assert.equal(aReadBob.json.can_delete, false);

  // Even with invite cookie + group_admin session, Alice gets 403 on Bob's admin endpoints
  assert.equal((await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${bobCode}/settings`, { cookie: aliceWithInvite, body: { roster_locked: true } })).status, 403);
  assert.equal((await apiReq(baseUrl, 'POST', `/api/v1/groups/${bobCode}/archive`, { cookie: aliceWithInvite })).status, 403);
  assert.equal((await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${bobCode}`, { cookie: aliceWithInvite })).status, 403);

  // Alice can manage and delete her own group
  const aSettings = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${aliceCode}/settings`, {
    cookie: aliceCookie,
    body: { roster_locked: true },
  });
  assert.equal(aSettings.status, 200);
  assert.equal(aSettings.json.roster_locked, true);

  const aArchive = await apiReq(baseUrl, 'POST', `/api/v1/groups/${aliceCode}/archive`, { cookie: aliceCookie });
  assert.equal(aArchive.status, 200);
  assert.equal(aArchive.json.is_archived, true);

  const aDelete = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${aliceCode}`, { cookie: aliceCookie });
  assert.equal(aDelete.status, 200);

  // Master can manage and delete Bob's group
  const mDeleteBob = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${bobCode}`, { cookie: masterCookie });
  assert.equal(mDeleteBob.status, 200);
});

test('future co_admin can manage group settings but cannot permanently delete group', async () => {
  const created = await apiReq(baseUrl, 'POST', '/api/v1/groups', {
    cookie: aliceCookie,
    body: { name: 'Shared Trip' },
  });
  assert.equal(created.status, 201);
  const { id, code } = created.json;

  // Grant Bob co_admin directly in DB
  db.prepare("INSERT INTO group_admins (group_id, username, role, added_by) VALUES (?, ?, 'co_admin', 'alice')").run(id, 'bob');

  const bRead = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: bobCookie });
  assert.equal(bRead.status, 200);
  assert.equal(bRead.json.can_manage, true);
  assert.equal(bRead.json.can_delete, false);

  const bSettings = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settings`, {
    cookie: bobCookie,
    body: { default_lang: 'zh' },
  });
  assert.equal(bSettings.status, 200);
  assert.equal(bSettings.json.default_lang, 'zh');

  const bDelete = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}`, { cookie: bobCookie });
  assert.equal(bDelete.status, 403);

  // Owner Alice can still delete it
  const aDelete = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}`, { cookie: aliceCookie });
  assert.equal(aDelete.status, 200);
});
