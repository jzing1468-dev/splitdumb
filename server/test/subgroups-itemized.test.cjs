'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTH_SECRET = 'test-auth-secret';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-subgroups-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { SignJWT } = require('jose');

let http;
let baseUrl;
let adminCookie;
let groupCode;
let dadId;
let momId;
let kidId;
let friendId;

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
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

before(async () => {
  await db.init();
  adminCookie = `johnzhong_session=${await new SignJWT({ username: 'tester', role: 'admin' })
    .setProtectedHeader({ alg: 'HS256' })
    .sign(new TextEncoder().encode(process.env.AUTH_SECRET))}`;
  http = server.app.listen(0, '127.0.0.1');
  await new Promise(r => http.once('listening', r));
  baseUrl = `http://127.0.0.1:${http.address().port}`;

  const g = await req('POST', '/api/v1/groups', { body: { name: 'Family Trip' } });
  assert.equal(g.status, 201);
  groupCode = g.json.code;

  dadId = (await req('POST', `/api/v1/groups/${groupCode}/members`, { body: { name: 'Dad' } })).json.id;
  momId = (await req('POST', `/api/v1/groups/${groupCode}/members`, { body: { name: 'Mom' } })).json.id;
  kidId = (await req('POST', `/api/v1/groups/${groupCode}/members`, { body: { name: 'Kid' } })).json.id;
  friendId = (await req('POST', `/api/v1/groups/${groupCode}/members`, { body: { name: 'Friend' } })).json.id;
});

after(async () => {
  await new Promise(r => http.close(r));
  try { fs.unlinkSync(DB_PATH); } catch {}
});

test('subgroup CRUD, actor validation, and head-of-household billing on equal & itemized expenses', async () => {
  // Missing actor -> 400
  const noActor = await req('POST', `/api/v1/groups/${groupCode}/subgroups`, {
    body: { label: 'Zhong Family', member_ids: [dadId, momId, kidId], head_ids: [dadId] },
  });
  assert.equal(noActor.status, 400);

  // Create family subgroup with single head
  const createFam = await req('POST', `/api/v1/groups/${groupCode}/subgroups`, {
    headers: { 'x-member-id': dadId },
    body: { label: 'Zhong Family', member_ids: [dadId, momId, kidId], head_ids: [dadId] },
  });
  assert.equal(createFam.status, 201);
  const famId = createFam.json.id;
  assert.deepEqual(createFam.json.head_ids, [dadId]);

  // Create regular mask subgroup (no head)
  const createMask = await req('POST', `/api/v1/groups/${groupCode}/subgroups`, {
    headers: { 'x-member-id': dadId },
    body: { label: 'Adults', member_ids: [dadId, momId, friendId], head_ids: [] },
  });
  assert.equal(createMask.status, 201);
  assert.deepEqual(createMask.json.head_ids, []);

  // Group GET includes subgroups
  const groupRes = await req('GET', `/api/v1/groups/${groupCode}`);
  assert.equal(groupRes.status, 200);
  assert.equal(groupRes.json.subgroups.length, 2);

  // Equal split $100 across all 4, Friend paid, with Zhong Family head billing -> Dad owes $75, Friend $25
  const eqExp = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    headers: { 'x-member-id': friendId },
    body: {
      description: 'Park Tickets',
      amount: 100,
      payer_id: friendId,
      split_type: 'equal',
      split_among: [dadId, momId, kidId, friendId],
      head_subgroup_ids: [famId],
    },
  });
  assert.equal(eqExp.status, 201);
  const eqByMember = Object.fromEntries(eqExp.json.splits.map(s => [s.member_id, s.share]));
  assert.deepEqual(eqByMember, { [dadId]: 75, [friendId]: 25 });

  // Itemized bill with tax 10% + tip 20%: Dad $20, Mom $20, Kid $10, Friend $50 (subtotal $100 -> total $130)
  // With Zhong Family head billing: Dad charged $26+$26+$13 = $65, Friend $65
  const itemExp = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    headers: { 'x-member-id': friendId },
    body: {
      description: 'Dinner',
      amount: 130,
      payer_id: friendId,
      split_type: 'itemized',
      split_among: [dadId, momId, kidId, friendId],
      itemized: {
        items: { [dadId]: 20, [momId]: 20, [kidId]: 10, [friendId]: 50 },
        tax_rate: 10,
        tip_rate: 20,
      },
      head_subgroup_ids: [famId],
    },
  });
  assert.equal(itemExp.status, 201);
  const itemByMember = Object.fromEntries(itemExp.json.splits.map(s => [s.member_id, s.share]));
  assert.deepEqual(itemByMember, { [dadId]: 65, [friendId]: 65 });
  assert.ok(itemExp.json.itemized_data);

  // Simplified debts should only have Dad -> Friend ($75 + $65 = $140), Mom & Kid owe $0
  const afterGroup = await req('GET', `/api/v1/groups/${groupCode}`);
  assert.equal(afterGroup.json.simplifiedDebts.length, 1);
  assert.equal(afterGroup.json.simplifiedDebts[0].from.id, dadId);
  assert.equal(afterGroup.json.simplifiedDebts[0].to.id, friendId);
  assert.equal(afterGroup.json.simplifiedDebts[0].amount, 140);

  // Member removal prunes member from subgroups
  const delKid = await req('DELETE', `/api/v1/groups/${groupCode}/members/${kidId}?force=true`);
  assert.equal(delKid.status, 200);
  const sgsAfter = await req('GET', `/api/v1/groups/${groupCode}/subgroups`);
  const updatedFam = sgsAfter.json.find(s => s.id === famId);
  assert.deepEqual(updatedFam.member_ids, [dadId, momId]);
  assert.deepEqual(updatedFam.head_ids, [dadId]);

  // Delete subgroup
  const delMask = await req('DELETE', `/api/v1/groups/${groupCode}/subgroups/${createMask.json.id}`, {
    headers: { 'x-member-id': dadId },
  });
  assert.equal(delMask.status, 200);
});

test('itemized dollar-amount UI payload contract on POST and PATCH', async () => {
  const uiPayload = {
    description: 'Receipt Lunch',
    amount: 64.75,
    payer_id: friendId,
    split_type: 'itemized',
    split_among: [dadId, friendId],
    date: '2026-12-17',
    currency: 'USD',
    original_amount: null,
    exchange_rate: null,
    itemized: {
      items: { [dadId]: 20, [friendId]: 30 },
      shared_items: [],
      tax_mode: 'amt',
      tax_rate: 0,
      tax_amount: 4.75,
      tip_mode: 'amt',
      tip_rate: 0,
      tip_amount: 10,
    },
  };

  const postRes = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    headers: { 'x-member-id': friendId },
    body: uiPayload,
  });
  assert.equal(postRes.status, 201);
  const postSplits = Object.fromEntries(postRes.json.splits.map(s => [s.member_id, s.share]));
  assert.deepEqual(postSplits, { [dadId]: 25.9, [friendId]: 38.85 });
  const persisted = JSON.parse(postRes.json.itemized_data);
  assert.deepEqual(persisted, uiPayload.itemized);

  // PATCH switching to blank tax/tip (tax_amount: 0, tip_amount: 0) with bill amount 65
  const patchRes = await req('PATCH', `/api/v1/groups/${groupCode}/expenses/${postRes.json.id}`, {
    headers: { 'x-member-id': friendId },
    body: {
      ...uiPayload,
      amount: 65,
      itemized: {
        ...uiPayload.itemized,
        tax_amount: 0,
        tip_amount: 0,
      },
    },
  });
  assert.equal(patchRes.status, 200);
  const patchSplits = Object.fromEntries(patchRes.json.splits.map(s => [s.member_id, s.share]));
  assert.deepEqual(patchSplits, { [dadId]: 26, [friendId]: 39 });

  // Invalid tax_amount / tip_amount rejected with 400
  const badTax = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    headers: { 'x-member-id': friendId },
    body: {
      ...uiPayload,
      description: 'Bad Tax',
      itemized: { ...uiPayload.itemized, tax_amount: -2 },
    },
  });
  assert.equal(badTax.status, 400);

  const badTip = await req('POST', `/api/v1/groups/${groupCode}/expenses`, {
    headers: { 'x-member-id': friendId },
    body: {
      ...uiPayload,
      description: 'Bad Tip',
      itemized: { ...uiPayload.itemized, tip_amount: 'abc' },
    },
  });
  assert.equal(badTip.status, 400);
});
