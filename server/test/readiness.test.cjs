'use strict';
// End-to-end tests for per-member settlement readiness flags, expenses_updated_at
// tracking, clear_actor_done behavior, millisecond settlement timestamps, and migration backfill.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

process.env.AUTH_SECRET = 'test-auth-secret';
process.env.INVITE_RATE_LIMIT = '100';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-readiness-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { makeAdminCookie, redeemAs, apiReq } = require('./helpers.cjs');

let http;
let baseUrl;
let adminCookie;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const ISO_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

async function createGroupWithMembers(name, memberNames) {
  const g = await apiReq(baseUrl, 'POST', '/api/v1/groups', { body: { name }, cookie: adminCookie });
  assert.equal(g.status, 201);
  const code = g.json.code;
  const inviteToken = g.json.invite_token;
  const members = {};
  for (const mn of memberNames) {
    const r = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/members`, {
      body: { name: mn },
      cookie: adminCookie,
    });
    assert.equal(r.status, 201);
    members[mn] = r.json;
  }
  return { code, groupId: g.json.id, inviteToken, members };
}

before(async () => {
  // Seed a legacy DB missing groups.expenses_updated_at and members.expenses_done_at
  const raw = new DatabaseSync(DB_PATH);
  raw.exec(`
    CREATE TABLE groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT UNIQUE NOT NULL,
      admin_token TEXT,
      passcode TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE members (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(group_id, name)
    );
    CREATE TABLE expenses (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      description TEXT NOT NULL,
      amount REAL NOT NULL,
      payer_id TEXT NOT NULL,
      split_type TEXT NOT NULL,
      date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT
    );
    INSERT INTO groups (id, name, code) VALUES ('legacy-g1', 'Legacy Trip', 'LEG001');
    INSERT INTO members (id, group_id, name, color) VALUES ('legacy-m1', 'legacy-g1', 'Alice', '#0075de');
    INSERT INTO expenses (id, group_id, description, amount, payer_id, split_type, date, created_at)
      VALUES ('legacy-e1', 'legacy-g1', 'Old Dinner', 42, 'legacy-m1', 'equal', '2026-12-01', '2026-12-01 12:34:56');
  `);
  raw.close();

  await db.init();
  adminCookie = await makeAdminCookie(process.env.AUTH_SECRET);
  http = server.app.listen(0, '127.0.0.1');
  await new Promise(r => http.once('listening', r));
  baseUrl = `http://127.0.0.1:${http.address().port}`;
});

after(async () => {
  server._resetRateLimiters();
  if (http) await new Promise(r => http.close(r));
  for (const p of [DB_PATH, DB_PATH + '.tmp', DB_PATH + '-wal', DB_PATH + '-shm']) {
    try { fs.unlinkSync(p); } catch {}
  }
});

test('migration backfills groups.expenses_updated_at from existing expenses and defaults expenses_done_at to null', async () => {
  const res = await apiReq(baseUrl, 'GET', '/api/v1/groups/LEG001', { cookie: adminCookie });
  assert.equal(res.status, 200);
  assert.equal(res.json.expenses_updated_at, '2026-12-01T12:34:56.000Z');
  assert.equal(res.json.members[0].expenses_done_at, null);

  // Re-running init() is idempotent and preserves values
  await db.init();
  const res2 = await apiReq(baseUrl, 'GET', '/api/v1/groups/LEG001', { cookie: adminCookie });
  assert.equal(res2.status, 200);
  assert.equal(res2.json.expenses_updated_at, '2026-12-01T12:34:56.000Z');
});

test('PATCH /members/:id/expenses-done validates input, enforces actor auth, toggles, refreshes timestamp, and audits', async () => {
  const g1 = await createGroupWithMembers('Readiness Auth', ['Alice', 'Bob']);
  const g2 = await createGroupWithMembers('Other Group', ['Carol']);
  const redeemed = await redeemAs(baseUrl, g1.inviteToken);
  assert.equal(redeemed.status, 200);

  // Missing actor/admin -> 401
  const noAuth = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g1.code}/members/${g1.members.Alice.id}/expenses-done`, {
    cookie: redeemed.cookie,
    body: { done: true },
  });
  assert.equal(noAuth.status, 401);

  // Cross-group actor -> 401
  const crossActor = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g1.code}/members/${g1.members.Alice.id}/expenses-done`, {
    cookie: redeemed.cookie,
    headers: { 'x-member-id': g2.members.Carol.id },
    body: { done: true },
  });
  assert.equal(crossActor.status, 401);

  // Nonexistent member -> 404
  const notFound = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g1.code}/members/missing-id/expenses-done`, {
    cookie: redeemed.cookie,
    headers: { 'x-member-id': g1.members.Alice.id },
    body: { done: true },
  });
  assert.equal(notFound.status, 404);

  // Non-boolean body -> 400
  for (const body of [{ done: 'yes' }, { done: 1 }, {}]) {
    const bad = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g1.code}/members/${g1.members.Alice.id}/expenses-done`, {
      cookie: redeemed.cookie,
      headers: { 'x-member-id': g1.members.Alice.id },
      body,
    });
    assert.equal(bad.status, 400);
  }

  // Valid toggle true
  const on1 = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g1.code}/members/${g1.members.Alice.id}/expenses-done`, {
    cookie: redeemed.cookie,
    headers: { 'x-member-id': g1.members.Alice.id },
    body: { done: true },
  });
  assert.equal(on1.status, 200);
  assert.match(on1.json.expenses_done_at, ISO_MS_RE);

  // Repeated true refreshes timestamp
  await sleep(15);
  const on2 = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g1.code}/members/${g1.members.Alice.id}/expenses-done`, {
    cookie: redeemed.cookie,
    headers: { 'x-member-id': g1.members.Bob.id },
    body: { done: true },
  });
  assert.equal(on2.status, 200);
  assert.ok(Date.parse(on2.json.expenses_done_at) > Date.parse(on1.json.expenses_done_at));

  // Toggle false clears timestamp
  const off = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g1.code}/members/${g1.members.Alice.id}/expenses-done`, {
    cookie: redeemed.cookie,
    headers: { 'x-member-id': g1.members.Alice.id },
    body: { done: false },
  });
  assert.equal(off.status, 200);
  assert.equal(off.json.expenses_done_at, null);

  // Audit entries recorded
  const audit = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g1.code}/audit`, { cookie: redeemed.cookie });
  assert.equal(audit.status, 200);
  const actions = audit.json.filter(e => e.entity_type === 'member' && (e.action === 'expenses_done' || e.action === 'expenses_undone'));
  assert.equal(actions.length, 3);
  assert.equal(actions.filter(a => a.action === 'expenses_done').length, 2);
  assert.equal(actions.filter(a => a.action === 'expenses_undone').length, 1);
});

test('adding expenses preserves other members flags and honors clear_actor_done only for acting member', async () => {
  const { code, members: m } = await createGroupWithMembers('Done Expense Flags', ['Alice', 'Bob']);

  // Mark both Alice and Bob done
  const aDone = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/members/${m.Alice.id}/expenses-done`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { done: true },
  });
  const bDone = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/members/${m.Bob.id}/expenses-done`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id }, body: { done: true },
  });
  assert.equal(aDone.status, 200);
  assert.equal(bDone.status, 200);

  // Invalid clear_actor_done type -> 400
  const badFlag = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Bad flag', amount: 10, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-28', clear_actor_done: 'yes',
    },
  });
  assert.equal(badFlag.status, 400);

  // Bob adds an expense (default omitted clear_actor_done) -> neither flag cleared, expenses_updated_at set
  await sleep(15);
  const e1 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: {
      description: 'Gas', amount: 40, payer_id: m.Bob.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-28',
    },
  });
  assert.equal(e1.status, 201);

  const gAfterE1 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  const alice1 = gAfterE1.json.members.find(x => x.id === m.Alice.id);
  const bob1 = gAfterE1.json.members.find(x => x.id === m.Bob.id);
  assert.equal(alice1.expenses_done_at, aDone.json.expenses_done_at);
  assert.equal(bob1.expenses_done_at, bDone.json.expenses_done_at);
  assert.ok(Date.parse(gAfterE1.json.expenses_updated_at) > Date.parse(bDone.json.expenses_done_at));

  // Alice adds an expense with clear_actor_done: false -> keeps Alice done
  const e2 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Coffee', amount: 12, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-28', clear_actor_done: false,
    },
  });
  assert.equal(e2.status, 201);
  const gAfterE2 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(gAfterE2.json.members.find(x => x.id === m.Alice.id).expenses_done_at, aDone.json.expenses_done_at);

  // Alice adds an expense with clear_actor_done: true -> clears ONLY Alice's flag
  const e3 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Snacks', amount: 18, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-28', clear_actor_done: true,
    },
  });
  assert.equal(e3.status, 201);
  const gAfterE3 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(gAfterE3.json.members.find(x => x.id === m.Alice.id).expenses_done_at, null);
  assert.equal(gAfterE3.json.members.find(x => x.id === m.Bob.id).expenses_done_at, bDone.json.expenses_done_at);

  const audit = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}/audit`, { cookie: adminCookie });
  const undoneEntry = audit.json.find(a => a.entity_type === 'member' && a.action === 'expenses_undone');
  assert.ok(undoneEntry);
  assert.equal(undoneEntry.changes.reason, 'new_expense');
});

test('PATCH expense bumps expenses_updated_at only on balance-changing edits; DELETE always bumps it', async () => {
  const { code, members: m } = await createGroupWithMembers('Updated At Sensitivity', ['Alice', 'Bob']);

  const e = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Dinner', amount: 100, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-28',
    },
  });
  assert.equal(e.status, 201);
  const g0 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  const t0 = g0.json.expenses_updated_at;
  assert.match(t0, ISO_MS_RE);

  // Cosmetic edit (description, category, notes, date) must NOT bump expenses_updated_at
  await sleep(15);
  const patchCosmetic = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: { description: 'Dinner (renamed)', category: 'dining', notes: 'good food', date: '2026-12-27' },
  });
  assert.equal(patchCosmetic.status, 200);
  const g1 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(g1.json.expenses_updated_at, t0);

  // Balance edit (amount) MUST bump expenses_updated_at
  await sleep(15);
  const patchAmt = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: { amount: 120 },
  });
  assert.equal(patchAmt.status, 200);
  const g2 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.ok(Date.parse(g2.json.expenses_updated_at) > Date.parse(t0));

  // Balance edit (payer_id) MUST bump expenses_updated_at
  await sleep(15);
  const patchPayer = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: { payer_id: m.Bob.id },
  });
  assert.equal(patchPayer.status, 200);
  const g3 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.ok(Date.parse(g3.json.expenses_updated_at) > Date.parse(g2.json.expenses_updated_at));

  // DELETE expense MUST bump expenses_updated_at
  await sleep(15);
  const del = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
  });
  assert.equal(del.status, 200);
  const g4 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.ok(Date.parse(g4.json.expenses_updated_at) > Date.parse(g3.json.expenses_updated_at));
});

test('POST /settlements stores millisecond ISO created_at >= preceding expense timestamp', async () => {
  const { code, members: m } = await createGroupWithMembers('Settlement Precision', ['Alice', 'Bob']);

  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Hotel', amount: 100, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-28',
    },
  });
  const gBefore = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });

  const s = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 50 },
  });
  assert.equal(s.status, 201);
  assert.match(s.json.created_at, ISO_MS_RE);
  assert.ok(
    Date.parse(s.json.created_at) >= Date.parse(gBefore.json.expenses_updated_at),
    `Expected settlement ${s.json.created_at} >= expense ${gBefore.json.expenses_updated_at}`
  );
});

test('member deletion and group deletion succeed cleanly with readiness columns present', async () => {
  const { code, members: m } = await createGroupWithMembers('Cleanup Check', ['Alice', 'Bob']);

  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/members/${m.Bob.id}/expenses-done`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id }, body: { done: true },
  });
  const delMember = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/members/${m.Bob.id}`, {
    cookie: adminCookie,
  });
  assert.equal(delMember.status, 200);

  const delGroup = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}`, {
    cookie: adminCookie,
  });
  assert.equal(delGroup.status, 200);
});

test('full AddExpense-shaped cosmetic PATCH does not bump expenses_updated_at; payers-only and member delete work accurately', async () => {
  const { code, members: m } = await createGroupWithMembers('QA Contract Checks', ['Alice', 'Bob', 'Carol']);
  const e = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Dinner', amount: 90, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id, m.Carol.id], date: '2026-12-28',
    },
  });
  assert.equal(e.status, 201);
  const g0 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  const t0 = g0.json.expenses_updated_at;

  // Replay full AddExpense.jsx payload changing ONLY description/category/notes/date
  await sleep(15);
  const fullCosmetic = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Dinner updated',
      amount: 90,
      currency: 'USD',
      original_amount: null,
      exchange_rate: null,
      payer_id: m.Alice.id,
      split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id, m.Carol.id],
      date: '2026-12-27',
      category: 'dining',
      notes: 'added note',
      head_subgroup_ids: [],
      payers: [],
    },
  });
  assert.equal(fullCosmetic.status, 200);
  const g1 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(g1.json.expenses_updated_at, t0, 'Full-payload cosmetic PATCH must NOT bump expenses_updated_at');

  // Standalone { payers } PATCH validates and persists payers_data; clearing removes it
  await sleep(15);
  const badPayers = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: { payers: 'not-an-array' },
  });
  assert.equal(badPayers.status, 400);

  const validPayers = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: { payers: [{ member_id: m.Alice.id, amount: 40 }, { member_id: m.Bob.id, amount: 50 }] },
  });
  assert.equal(validPayers.status, 200);
  assert.ok(validPayers.json.payers_data && JSON.parse(validPayers.json.payers_data).length === 2);

  const clearedPayers = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: { payer_id: m.Bob.id, payers: [] },
  });
  assert.equal(clearedPayers.status, 200);
  assert.equal(clearedPayers.json.payers_data, null);

  // Repeated done:false on already-null member produces no spurious audit entry
  const auditBefore = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}/audit?limit=100`, { cookie: adminCookie });
  const undoNoop = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/members/${m.Carol.id}/expenses-done`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Carol.id }, body: { done: false },
  });
  assert.equal(undoNoop.status, 200);
  const auditAfter = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}/audit?limit=100`, { cookie: adminCookie });
  assert.equal(auditAfter.json.length, auditBefore.json.length, 'No-op done:false must not add audit row');

  // DELETE /members/:id bumps expenses_updated_at when splits are removed
  const tBeforeDel = (await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie })).json.expenses_updated_at;
  await sleep(15);
  const delCarol = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/members/${m.Carol.id}?force=true`, {
    cookie: adminCookie,
  });
  assert.equal(delCarol.status, 200);
  const tAfterDel = (await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie })).json.expenses_updated_at;
  assert.ok(Date.parse(tAfterDel) > Date.parse(tBeforeDel), 'Deleting member with splits must bump expenses_updated_at');

  // Same-second GET /audit tie-breaker orders newest id first
  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/members/${m.Alice.id}/expenses-done`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { done: true },
  });
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Coffee', amount: 12, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-28', clear_actor_done: true,
    },
  });
  const ordAudit = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}/audit?limit=10`, { cookie: adminCookie });
  for (let i = 1; i < ordAudit.json.length; i++) {
    if (ordAudit.json[i - 1].created_at === ordAudit.json[i].created_at) {
      assert.ok(ordAudit.json[i - 1].id > ordAudit.json[i].id, 'Same-second audit rows must be ordered by id DESC');
    }
  }
});

test('PATCH /settlements/:id normalizes legacy created_at to ISO format', async () => {
  const { code, members: m } = await createGroupWithMembers('Legacy Settlement Patch', ['Alice', 'Bob']);
  const groupRow = db.getOnce('SELECT id FROM groups WHERE code = ?', code);
  db.runOnce(
    'INSERT INTO settlements (id, group_id, from_id, to_id, amount, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'leg-patch-s1', groupRow.id, m.Bob.id, m.Alice.id, 25, 'pending', '2026-12-01 12:34:56'
  );
  const res = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/leg-patch-s1`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'confirmed' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.created_at, '2026-12-01T12:34:56.000Z');
});
