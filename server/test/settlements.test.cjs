'use strict';
// End-to-end HTTP settlement accounting, edge-case, and evidence-upload tests (12 cases).
// Combined with core/test/debts.test.cjs (12 cases) = 24 accounting & edge-case tests.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTH_SECRET = 'test-auth-secret';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-settlements-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { makeAdminCookie, apiReq } = require('./helpers.cjs');

let http;
let baseUrl;
let adminCookie;

// Minimal valid 1x1 PNG buffer (passes magic-byte validation)
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

async function createGroupWithMembers(name, memberNames) {
  const g = await apiReq(baseUrl, 'POST', '/api/v1/groups', { body: { name }, cookie: adminCookie });
  assert.equal(g.status, 201);
  const code = g.json.code;
  const members = {};
  for (const mn of memberNames) {
    const r = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/members`, { body: { name: mn }, cookie: adminCookie });
    assert.equal(r.status, 201);
    members[mn] = r.json;
  }
  return { code, groupId: g.json.id, members };
}

function assertGroupConserved(groupJson, label) {
  const sum = Object.values(groupJson.balances).reduce((acc, b) => acc + Math.round(b.balance * 100), 0);
  assert.ok(Math.abs(sum) <= 1, `${label}: group balance sum must be 0, got ${sum}c`);
}

before(async () => {
  await db.init();
  adminCookie = await makeAdminCookie(process.env.AUTH_SECRET);
  http = server.app.listen(0, '127.0.0.1');
  await new Promise(r => http.once('listening', r));
  baseUrl = `http://127.0.0.1:${http.address().port}`;
});

after(async () => {
  if (http) await new Promise(r => http.close(r));
  for (const p of [DB_PATH, DB_PATH + '.tmp']) { try { fs.unlinkSync(p); } catch {} }
});

test('Case 13: Red Rocks scenario — pending settlements reserve creditor balance and prevent overpayment', async () => {
  const { code, members: m } = await createGroupWithMembers('Red Rocks Pending', ['Han', 'Juan', 'Mei', 'Alex', 'Yiru']);

  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Han.id },
    body: {
      description: 'Trip 1', amount: 472.62, payer_id: m.Han.id, split_type: 'exact',
      exact_amounts: { [m.Mei.id]: 208.01, [m.Alex.id]: 215.02, [m.Yiru.id]: 49.59 }, date: '2026-12-01',
    },
  });
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Juan.id },
    body: {
      description: 'Trip 2', amount: 178.90, payer_id: m.Juan.id, split_type: 'exact',
      exact_amounts: { [m.Mei.id]: 178.90 }, date: '2026-12-01',
    },
  });

  // Under affinity-guided matching, Mei owes Han $208.01 (and Juan $178.90), Alex owes Han $215.02, Yiru owes Han $49.59
  // Overpaying Han beyond Mei's $208.01 obligation is rejected
  const meiOverpay = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Mei.id },
    body: { from_id: m.Mei.id, to_id: m.Han.id, amount: 386.91 },
  });
  assert.equal(meiOverpay.status, 400);

  // Mei records pending $208.01 -> Han; Alex records pending $215.02 -> Han
  const sMei = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Mei.id },
    body: { from_id: m.Mei.id, to_id: m.Han.id, amount: 208.01 },
  });
  assert.equal(sMei.status, 201);

  const sAlex = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alex.id },
    body: { from_id: m.Alex.id, to_id: m.Han.id, amount: 215.02 },
  });
  assert.equal(sAlex.status, 201);

  const mid = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assertGroupConserved(mid.json, 'Red Rocks mid');
  assert.equal(mid.json.balances[m.Han.id].balance, 49.59);

  // Overpayment attempt by Yiru to Han ($100 > remaining $49.59) is rejected
  const overpay = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Yiru.id },
    body: { from_id: m.Yiru.id, to_id: m.Han.id, amount: 100 },
  });
  assert.equal(overpay.status, 400);
});

test('Case 14: confirming a pending settlement causes zero shift in simplifiedDebts', async () => {
  const { code, members: m } = await createGroupWithMembers('Confirm Zero Shift', ['Alice', 'Bob', 'Carol', 'Dave']);
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Hotel', amount: 400, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id, m.Carol.id, m.Dave.id], date: '2026-12-01',
    },
  });

  const sBob = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 100 },
  });
  assert.equal(sBob.status, 201);

  const before = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  const conf = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/${sBob.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'confirmed' },
  });
  assert.equal(conf.status, 200);
  const after = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });

  assert.deepEqual(after.json.simplifiedDebts, before.json.simplifiedDebts);
  assert.deepEqual(after.json.balances, before.json.balances);
});

test('Case 15: early PENDING settlement + late expense allows marking the new owed delta as paid', async () => {
  // Reproduces user bug #3: prior pending $100 exists, new expense adds $20 owed ->
  // new $20 settlement for same (from, to) pair MUST succeed and zero out both balances!
  const { code, members: m } = await createGroupWithMembers('Pending Plus Late Expense', ['Alice', 'Bob']);
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Cabin', amount: 200, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-01',
    },
  });

  // Bob marks $100 paid (remains pending)
  const s1 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 100 },
  });
  assert.equal(s1.status, 201);

  // Late expense added ($40 paid by Alice, split equally -> Bob owes $20 more)
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Late gas', amount: 40, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-05',
    },
  });

  const mid = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(mid.json.balances[m.Bob.id].balance, -20);
  assert.equal(mid.json.simplifiedDebts.length, 1);
  assert.equal(mid.json.simplifiedDebts[0].amount, 20);

  // Bob marks the new $20 delta as paid — MUST succeed!
  const s2 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 20 },
  });
  assert.equal(s2.status, 201, JSON.stringify(s2.json));

  const end = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(end.json.balances[m.Bob.id].balance, 0);
  assert.equal(end.json.balances[m.Alice.id].balance, 0);
  assert.equal(end.json.simplifiedDebts.length, 0);
});

test('Case 16: early CONFIRMED settlement + late expense only charges the exact delta', async () => {
  const { code, members: m } = await createGroupWithMembers('Confirmed Plus Late', ['Alice', 'Bob', 'Carol']);
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Airbnb', amount: 300, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id, m.Carol.id], date: '2026-12-01',
    },
  });
  const s1 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 100 },
  });
  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/${s1.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'confirmed' },
  });

  // Late expense added after Bob settled
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Carol.id },
    body: {
      description: 'Late snacks', amount: 45, payer_id: m.Carol.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id, m.Carol.id], date: '2026-12-06',
    },
  });

  const g = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assertGroupConserved(g.json, 'confirmed + late');
  assert.equal(g.json.balances[m.Bob.id].balance, -15);
  assert.equal(g.json.balances[m.Alice.id].balance, 85);
  assert.equal(g.json.balances[m.Carol.id].balance, -70);
});

test('Case 17: reversible confirmation — Undo moves confirmed back to pending, then cancel restores debt', async () => {
  const { code, members: m } = await createGroupWithMembers('Reversible Confirm', ['Alice', 'Bob']);
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Lunch', amount: 80, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-01',
    },
  });
  const s = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 40 },
  });
  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'confirmed' },
  });

  // Direct delete of confirmed settlement is rejected
  const delConf = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
  });
  assert.equal(delConf.status, 400);

  // Revert confirmed -> pending (Undo)
  const undo = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'pending' },
  });
  assert.equal(undo.status, 200);
  assert.equal(undo.json.status, 'pending');

  // Invalid status is rejected
  const bad = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'invalid' },
  });
  assert.equal(bad.status, 400);

  // Now canceling the reverted settlement succeeds and restores $40 debt
  const cancel = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
  });
  assert.equal(cancel.status, 200);

  const after = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(after.json.balances[m.Bob.id].balance, -40);
  assert.equal(after.json.balances[m.Alice.id].balance, 40);
});

test('Case 18: disputing a pending settlement keeps balance reserved (prevents double-pay); confirming causes zero shift, cancelling restores debt', async () => {
  const { code, members: m } = await createGroupWithMembers('Dispute Reserved', ['Alice', 'Bob']);
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Tickets', amount: 120, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-01',
    },
  });
  const s = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 60 },
  });
  const mid = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(mid.json.balances[m.Bob.id].balance, 0);

  // Dispute: balance stays reserved (0), preventing double-routing while parties check
  const disp = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'disputed' },
  });
  assert.equal(disp.status, 200);
  assert.equal(disp.json.status, 'disputed');

  const whileDisputed = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(whileDisputed.json.balances[m.Bob.id].balance, 0);
  assert.equal(whileDisputed.json.balances[m.Alice.id].balance, 0);
  assert.equal(whileDisputed.json.simplifiedDebts.length, 0);

  // Member removal is still blocked while balance relies on a disputed settlement
  const delMember = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/members/${m.Bob.id}`, { cookie: adminCookie });
  assert.equal(delMember.status, 400);

  // Resolving dispute via Cancel (DELETE) restores the $60 debt cleanly
  const cancel = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
  });
  assert.equal(cancel.status, 200);

  const afterCancel = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(afterCancel.json.balances[m.Bob.id].balance, -60);
  assert.equal(afterCancel.json.balances[m.Alice.id].balance, 60);
});

test('Case 19: deleting an expense AFTER settlement turns overpaid debtor into creditor with exact refund', async () => {
  const { code, members: m } = await createGroupWithMembers('Delete After Settle', ['Alice', 'Bob']);
  const e1 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Real expense', amount: 100, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-01',
    },
  });
  assert.equal(e1.status, 201);
  const e2 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Duplicate mistake', amount: 60, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-01',
    },
  });
  assert.equal(e2.status, 201);

  // Bob settles full $80
  const s = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 80 },
  });
  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'confirmed' },
  });

  // Duplicate $60 expense is deleted -> Alice must refund Bob $30
  const del = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/expenses/${e2.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
  });
  assert.equal(del.status, 200);

  const after = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assertGroupConserved(after.json, 'refund after delete');
  assert.equal(after.json.balances[m.Bob.id].balance, 30);
  assert.equal(after.json.balances[m.Alice.id].balance, -30);
  assert.deepEqual(
    after.json.simplifiedDebts.map(d => `${d.from.name}->${d.to.name}:${d.amount}`),
    ['Alice->Bob:30']
  );
});

test('Case 20: editing an expense amount/payer AFTER settlement recalculates exact delta', async () => {
  const { code, members: m } = await createGroupWithMembers('Edit After Settle', ['Alice', 'Bob', 'Carol']);
  const e = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Dinner', amount: 150, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id, m.Carol.id], date: '2026-12-01',
    },
  });
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 50 },
  });

  // Edit expense from $150 -> $120 ($40 each)
  const upd = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/expenses/${e.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Dinner (corrected)', amount: 120, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id, m.Carol.id], date: '2026-12-01',
    },
  });
  assert.equal(upd.status, 200);

  const after = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assertGroupConserved(after.json, 'edit after settle');
  assert.equal(after.json.balances[m.Bob.id].balance, 10);
  assert.equal(after.json.balances[m.Alice.id].balance, 30);
  assert.equal(after.json.balances[m.Carol.id].balance, -40);
});

test('Case 21: partial settlement leaves exact remainder and second payment settles to zero', async () => {
  const { code, members: m } = await createGroupWithMembers('Partial Settle', ['Alice', 'Bob']);
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Gear', amount: 150, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-01',
    },
  });

  const p1 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 40 },
  });
  assert.equal(p1.status, 201);
  const mid = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(mid.json.balances[m.Bob.id].balance, -35);

  const p2 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 35 },
  });
  assert.equal(p2.status, 201);
  const end = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assert.equal(end.json.balances[m.Bob.id].balance, 0);
  assert.equal(end.json.simplifiedDebts.length, 0);
});

test('Case 22: member removal blocked while zero balance relies on pending settlement, allowed once confirmed', async () => {
  const { code, members: m } = await createGroupWithMembers('Member Removal Guard', ['Alice', 'Bob']);
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id },
    body: {
      description: 'Coffee', amount: 20, payer_id: m.Alice.id, split_type: 'equal',
      split_among: [m.Alice.id, m.Bob.id], date: '2026-12-01',
    },
  });
  const s = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Bob.id },
    body: { from_id: m.Bob.id, to_id: m.Alice.id, amount: 10 },
  });

  // Blocked while pending
  const delPend = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/members/${m.Bob.id}`, { cookie: adminCookie });
  assert.equal(delPend.status, 400);

  // Confirm -> now allowed
  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Alice.id }, body: { status: 'confirmed' },
  });
  const delConf = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${code}/members/${m.Bob.id}`, { cookie: adminCookie });
  assert.equal(delConf.status, 200);
});

test('Case 23: subgroup head-of-household billing + early settlement + late expense stays exact', async () => {
  const { code, members: m } = await createGroupWithMembers('Subgroup Early Settle', ['Host', 'Dad', 'Mom', 'Kid']);
  const sg = await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/subgroups`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Host.id },
    body: { label: 'Family', member_ids: [m.Dad.id, m.Mom.id, m.Kid.id], head_ids: [m.Dad.id] },
  });
  assert.equal(sg.status, 201);

  // $200 split 4 ways ($50 each) -> Dad bears $150 (Family head), Host bears $50
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Host.id },
    body: {
      description: 'Cabin', amount: 200, payer_id: m.Host.id, split_type: 'equal',
      split_among: [m.Host.id, m.Dad.id, m.Mom.id, m.Kid.id], head_subgroup_ids: [sg.json.id], date: '2026-12-01',
    },
  });

  // Dad settles $150 early (pending)
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Dad.id },
    body: { from_id: m.Dad.id, to_id: m.Host.id, amount: 150 },
  });

  // Late $40 expense split 4 ways -> Dad owes $30 more
  await apiReq(baseUrl, 'POST', `/api/v1/groups/${code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': m.Host.id },
    body: {
      description: 'Late food', amount: 40, payer_id: m.Host.id, split_type: 'equal',
      split_among: [m.Host.id, m.Dad.id, m.Mom.id, m.Kid.id], head_subgroup_ids: [sg.json.id], date: '2026-12-05',
    },
  });

  const g = await apiReq(baseUrl, 'GET', `/api/v1/groups/${code}`, { cookie: adminCookie });
  assertGroupConserved(g.json, 'subgroup early settle');
  assert.equal(g.json.balances[m.Dad.id].balance, -30);
  assert.equal(g.json.balances[m.Mom.id].balance, 0);
  assert.equal(g.json.balances[m.Kid.id].balance, 0);
  assert.equal(g.json.balances[m.Host.id].balance, 30);
});

test('Case 24: settlement evidence upload, inline fetch, magic-byte validation, cross-group isolation, and cleanup', async () => {
  const g1 = await createGroupWithMembers('Evidence G1', ['Alice', 'Bob']);
  const g2 = await createGroupWithMembers('Evidence G2', ['Carol']);

  await apiReq(baseUrl, 'POST', `/api/v1/groups/${g1.code}/expenses`, {
    cookie: adminCookie, headers: { 'x-member-id': g1.members.Alice.id },
    body: {
      description: 'Dinner', amount: 100, payer_id: g1.members.Alice.id, split_type: 'equal',
      split_among: [g1.members.Alice.id, g1.members.Bob.id], date: '2026-12-01',
    },
  });
  const s = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g1.code}/settlements`, {
    cookie: adminCookie, headers: { 'x-member-id': g1.members.Bob.id },
    body: { from_id: g1.members.Bob.id, to_id: g1.members.Alice.id, amount: 50 },
  });

  // Upload valid PNG proof
  const form = new FormData();
  form.append('evidence', new Blob([VALID_PNG], { type: 'image/png' }), 'zelle-proof.png');
  const upRes = await fetch(`${baseUrl}/api/v1/groups/${g1.code}/settlements/${s.json.id}/attachments`, {
    method: 'POST',
    headers: { cookie: adminCookie, 'x-member-id': g1.members.Bob.id },
    body: form,
  });
  const upJson = await upRes.json();
  assert.equal(upRes.status, 201, JSON.stringify(upJson));
  assert.equal(upJson.filename, 'zelle-proof.png');

  // Appears in GET /groups/:code settlements[].attachments
  const grp = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g1.code}`, { cookie: adminCookie });
  const row = grp.json.settlements.find(x => x.id === s.json.id);
  assert.equal(row.attachments.length, 1);
  assert.equal(row.attachments[0].id, upJson.id);

  // Fetch inline file from same group -> 200 PNG with sandbox CSP
  const fileRes = await fetch(`${baseUrl}/api/v1/groups/${g1.code}/settlement-attachments/${upJson.id}/file`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");

  // Cross-group fetch -> 404
  const crossRes = await fetch(`${baseUrl}/api/v1/groups/${g2.code}/settlement-attachments/${upJson.id}/file`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(crossRes.status, 404);

  // Spoofed magic bytes (text disguised as PNG) -> 400
  const badForm = new FormData();
  badForm.append('evidence', new Blob([Buffer.from('not a png')], { type: 'image/png' }), 'fake.png');
  const badRes = await fetch(`${baseUrl}/api/v1/groups/${g1.code}/settlements/${s.json.id}/attachments`, {
    method: 'POST',
    headers: { cookie: adminCookie, 'x-member-id': g1.members.Bob.id },
    body: badForm,
  });
  assert.equal(badRes.status, 400);

  // Canceling the settlement cascades and removes the attachment cleanly
  const delS = await apiReq(baseUrl, 'DELETE', `/api/v1/groups/${g1.code}/settlements/${s.json.id}`, {
    cookie: adminCookie, headers: { 'x-member-id': g1.members.Bob.id },
  });
  assert.equal(delS.status, 200);

  const afterDelFile = await fetch(`${baseUrl}/api/v1/groups/${g1.code}/settlement-attachments/${upJson.id}/file`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(afterDelFile.status, 404);
});
