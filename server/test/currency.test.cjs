'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTH_SECRET = 'test-auth-secret';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-currency-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { SignJWT } = require('jose');

let http;
let baseUrl;
let adminCookie;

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
});

after(async () => {
  await new Promise(r => http.close(r));
  try { fs.unlinkSync(DB_PATH); } catch {}
});

test('group base_currency defaults to USD, can be set on create and updated via settings', async () => {
  const bad = await req('POST', '/api/v1/groups', { body: { name: 'Bad Cur', base_currency: 'INVALID' } });
  assert.equal(bad.status, 400);

  const g1 = await req('POST', '/api/v1/groups', { body: { name: 'Default Group' } });
  assert.equal(g1.status, 201);
  assert.equal(g1.json.base_currency, 'USD');
  assert.equal(g1.json.currency_mode, 'fixed');

  const g2 = await req('POST', '/api/v1/groups', { body: { name: 'Euro Trip', base_currency: 'eur', currency_mode: 'variable' } });
  assert.equal(g2.status, 201);
  assert.equal(g2.json.base_currency, 'EUR');
  assert.equal(g2.json.currency_mode, 'variable');

  const patchBad = await req('PATCH', `/api/v1/groups/${g2.json.code}/settings`, { body: { base_currency: '12' } });
  assert.equal(patchBad.status, 400);

  const patchBadMode = await req('PATCH', `/api/v1/groups/${g2.json.code}/settings`, { body: { currency_mode: 'floating' } });
  assert.equal(patchBadMode.status, 400);

  const patchOk = await req('PATCH', `/api/v1/groups/${g2.json.code}/settings`, { body: { base_currency: 'GBP', currency_mode: 'fixed' } });
  assert.equal(patchOk.status, 200);
  assert.equal(patchOk.json.base_currency, 'GBP');
  assert.equal(patchOk.json.currency_mode, 'fixed');
});

test('foreign currency expense converts into group base currency and clears when switched back', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Tokyo Trip', base_currency: 'USD', currency_mode: 'variable' } });
  assert.equal(g.status, 201);
  const code = g.json.code;

  const alice = (await req('POST', `/api/v1/groups/${code}/members`, { body: { name: 'Alice' } })).json;
  const bob = (await req('POST', `/api/v1/groups/${code}/members`, { body: { name: 'Bob' } })).json;

  // Missing exchange_rate -> 400
  const missingRate = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': alice.id },
    body: {
      description: 'Ramen',
      currency: 'JPY',
      original_amount: 3000,
      payer_id: alice.id,
      split_type: 'equal',
    },
  });
  assert.equal(missingRate.status, 400);

  // Valid JPY expense: 10000 JPY * 0.0067 = 67.00 USD
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': alice.id },
    body: {
      description: 'Sushi Dinner',
      currency: 'JPY',
      original_amount: 10000,
      exchange_rate: 0.0067,
      amount: 67,
      payer_id: alice.id,
      split_type: 'equal',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.amount, 67);
  assert.equal(created.json.currency, 'JPY');
  assert.equal(created.json.original_amount, 10000);
  assert.equal(created.json.exchange_rate, 0.0067);

  // Group balances & simplifiedDebts are in USD (base currency)
  const groupRes = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(groupRes.status, 200);
  assert.equal(groupRes.json.simplifiedDebts.length, 1);
  assert.equal(groupRes.json.simplifiedDebts[0].amount, 33.5);

  // Edit expense rate -> 10000 JPY * 0.007 = 70.00 USD
  const edited = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': alice.id },
    body: { exchange_rate: 0.007 },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.amount, 70);
  assert.equal(edited.json.currency, 'JPY');

  // Switch back to group base currency (USD) clears foreign currency fields
  const cleared = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': alice.id },
    body: { currency: 'USD', amount: 50, original_amount: null, exchange_rate: null },
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.amount, 50);
  assert.equal(cleared.json.currency, null);
  assert.equal(cleared.json.original_amount, null);
  assert.equal(cleared.json.exchange_rate, null);
});

test('exchange-rate endpoint requires auth, validates currency codes, and handles same-currency', async () => {
  // Unauthenticated request -> 401
  const unauthRes = await fetch(`${baseUrl}/api/v1/exchange-rate?from=USD&to=USD`);
  assert.equal(unauthRes.status, 401);

  // Admin cookie -> validates codes & returns rate 1 for same-currency
  const bad = await req('GET', '/api/v1/exchange-rate?from=XX&to=USD');
  assert.equal(bad.status, 400);

  const same = await req('GET', '/api/v1/exchange-rate?from=usd&to=USD');
  assert.equal(same.status, 200);
  assert.equal(same.json.from, 'USD');
  assert.equal(same.json.to, 'USD');
  assert.equal(same.json.rate, 1);

  // Group access cookie (non-admin friend) -> allowed
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Rate Access Group', base_currency: 'EUR' } });
  const redeemRes = await fetch(`${baseUrl}/api/v1/invite/${g.json.invite_token}/redeem`, { method: 'POST' });
  assert.equal(redeemRes.status, 200);
  const groupCookie = (redeemRes.headers.get('set-cookie') || '').split(';')[0];
  const memberRateRes = await fetch(`${baseUrl}/api/v1/exchange-rate?from=EUR&to=EUR`, {
    headers: { cookie: groupCookie },
  });
  assert.equal(memberRateRes.status, 200);
  const memberRateJson = await memberRateRes.json();
  assert.equal(memberRateJson.rate, 1);
});

test('foreign multi-payer expense and unrelated PATCH preserve currency fields and format payer display', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Europe Multi-Payer', base_currency: 'EUR', currency_mode: 'variable' } });
  const code = g.json.code;
  const alice = (await req('POST', `/api/v1/groups/${code}/members`, { body: { name: 'Alice' } })).json;
  const bob = (await req('POST', `/api/v1/groups/${code}/members`, { body: { name: 'Bob' } })).json;

  // 100 GBP * 1.15 = 115.00 EUR, paid 57.50 EUR each
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': alice.id },
    body: {
      description: 'Eurostar Tickets',
      currency: 'GBP',
      original_amount: 100,
      exchange_rate: 1.15,
      amount: 115,
      payer_id: alice.id,
      payers: [
        { member_id: alice.id, amount: 57.5 },
        { member_id: bob.id, amount: 57.5 },
      ],
      split_type: 'equal',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.amount, 115);
  assert.equal(created.json.currency, 'GBP');

  // Unrelated PATCH (description only) preserves currency metadata
  const patched = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': alice.id },
    body: { description: 'Eurostar Return' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.description, 'Eurostar Return');
  assert.equal(patched.json.amount, 115);
  assert.equal(patched.json.currency, 'GBP');
  assert.equal(patched.json.original_amount, 100);
  assert.equal(patched.json.exchange_rate, 1.15);

  // GET group formats multi-payer display in EUR
  const groupRes = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(groupRes.status, 200);
  assert.match(groupRes.json.expenses[0].payer_name, /€57\.50/);
});

test('fixed currency mode rejects foreign expenses and supports auditable settlement conversion', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Japan Fixed JPY', base_currency: 'JPY', currency_mode: 'fixed' } });
  assert.equal(g.status, 201);
  const code = g.json.code;
  const alice = (await req('POST', `/api/v1/groups/${code}/members`, { body: { name: 'Alice' } })).json;
  const bob = (await req('POST', `/api/v1/groups/${code}/members`, { body: { name: 'Bob' } })).json;

  // Foreign expense rejected in fixed mode
  const rejected = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': alice.id },
    body: {
      description: 'USD Coffee',
      currency: 'USD',
      original_amount: 10,
      exchange_rate: 150,
      amount: 1500,
      payer_id: alice.id,
      split_type: 'equal',
    },
  });
  assert.equal(rejected.status, 400);

  // JPY expense accepted
  const exp = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': alice.id },
    body: {
      description: 'Ryokan',
      amount: 30000,
      payer_id: alice.id,
      split_type: 'equal',
    },
  });
  assert.equal(exp.status, 201);

  // Bob settles 15000 JPY converted to USD @ 0.0067 = $100.50
  const settled = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': bob.id },
    body: {
      from_id: bob.id,
      to_id: alice.id,
      amount: 15000,
      settled_currency: 'USD',
      exchange_rate: 0.0067,
      settled_amount: 100.5,
    },
  });
  assert.equal(settled.status, 201);
  assert.equal(settled.json.amount, 15000);
  assert.equal(settled.json.settled_currency, 'USD');
  assert.equal(settled.json.settled_amount, 100.5);
  assert.equal(settled.json.exchange_rate, 0.0067);

  // Group debts are now settled to 0 and settlement metadata is returned
  const groupRes = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(groupRes.status, 200);
  assert.equal(groupRes.json.simplifiedDebts.length, 0);
  assert.equal(groupRes.json.settlements[0].settled_currency, 'USD');
  assert.equal(groupRes.json.settlements[0].settled_amount, 100.5);
});
