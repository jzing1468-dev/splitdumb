'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTH_SECRET = 'test-auth-secret-scenarios';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-currency-100-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const { SignJWT } = require('jose');
const core = require('@splitdumb/core');

let http;
let baseUrl;
let adminCookie;

async function req(method, url, { body, headers, cookie } = {}) {
  const cookieHeader = cookie === null ? undefined : (cookie || adminCookie);
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json, headers: res.headers };
}

async function createGroupWithMembers(name, opts = {}, memberNames = ['Alice', 'Bob']) {
  const g = await req('POST', '/api/v1/groups', { body: { name, ...opts } });
  assert.equal(g.status, 201, `Failed creating group ${name}: ${JSON.stringify(g.json)}`);
  const members = {};
  for (const mn of memberNames) {
    const m = await req('POST', `/api/v1/groups/${g.json.code}/members`, { body: { name: mn } });
    assert.equal(m.status, 201);
    members[mn] = m.json;
  }
  return { group: g.json, code: g.json.code, members };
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

// ============================================================================
// SECTION 1: Core currency helpers, formatting & validation (Cases 1-20)
// ============================================================================

test('Case 01: normalizeCurrencyCode trims and uppercases valid strings', () => {
  assert.equal(core.normalizeCurrencyCode('  eur '), 'EUR');
  assert.equal(core.normalizeCurrencyCode('jpy'), 'JPY');
});

test('Case 02: normalizeCurrencyCode returns empty string for non-strings', () => {
  assert.equal(core.normalizeCurrencyCode(null), '');
  assert.equal(core.normalizeCurrencyCode(undefined), '');
  assert.equal(core.normalizeCurrencyCode(123), '');
});

test('Case 03: isValidCurrencyCode accepts 3-letter ISO codes including unlisted ones', () => {
  assert.equal(core.isValidCurrencyCode('USD'), true);
  assert.equal(core.isValidCurrencyCode('aed'), true);
  assert.equal(core.isValidCurrencyCode('PLN'), true);
});

test('Case 04: isValidCurrencyCode rejects 2-letter, 4-letter, numeric, and symbol codes', () => {
  assert.equal(core.isValidCurrencyCode('US'), false);
  assert.equal(core.isValidCurrencyCode('USDT'), false);
  assert.equal(core.isValidCurrencyCode('123'), false);
  assert.equal(core.isValidCurrencyCode('$US'), false);
});

test('Case 05: getCurrencySymbol returns known symbols and code-prefix fallback', () => {
  assert.equal(core.getCurrencySymbol('USD'), '$');
  assert.equal(core.getCurrencySymbol('EUR'), '€');
  assert.equal(core.getCurrencySymbol('GBP'), '£');
  assert.equal(core.getCurrencySymbol('JPY'), '¥');
  assert.equal(core.getCurrencySymbol('AED'), 'AED ');
});

test('Case 06: formatMoney formats standard 2-decimal currencies', () => {
  assert.equal(core.formatMoney(12.5, 'USD'), '$12.50');
  assert.equal(core.formatMoney(100, 'EUR'), '€100.00');
  assert.equal(core.formatMoney(45.99, 'GBP'), '£45.99');
});

test('Case 07: formatMoney formats multi-char prefix currencies (CAD, AUD, CHF, HKD)', () => {
  assert.equal(core.formatMoney(20, 'CAD'), 'CA$20.00');
  assert.equal(core.formatMoney(20, 'AUD'), 'A$20.00');
  assert.equal(core.formatMoney(20, 'CHF'), 'CHF 20.00');
  assert.equal(core.formatMoney(20, 'HKD'), 'HK$20.00');
});

test('Case 08: formatMoney omits decimals for whole zero-decimal currencies (JPY, KRW, VND, IDR)', () => {
  assert.equal(core.formatMoney(1500, 'JPY'), '¥1500');
  assert.equal(core.formatMoney(50000, 'KRW'), '₩50000');
  assert.equal(core.formatMoney(250000, 'VND'), '₫250000');
  assert.equal(core.formatMoney(100000, 'IDR'), 'Rp100000');
});

test('Case 09: formatMoney preserves 2 decimals when zero-decimal currency has fractional share', () => {
  assert.equal(core.formatMoney(333.33, 'JPY'), '¥333.33');
  assert.equal(core.formatMoney(10.5, 'KRW'), '₩10.50');
});

test('Case 10: formatMoney handles unlisted 3-letter ISO code cleanly', () => {
  assert.equal(core.formatMoney(42, 'PLN'), 'PLN 42.00');
});

test('Case 11: formatMoney formats negative values with minus sign before symbol', () => {
  assert.equal(core.formatMoney(-25.5, 'USD'), '−$25.50');
  assert.equal(core.formatMoney(-1000, 'JPY'), '−¥1000');
});

test('Case 12: formatMoney treats tiny negative float dust (-0.001) as unsigned zero', () => {
  assert.equal(core.formatMoney(-0.001, 'USD'), '$0.00');
  assert.equal(core.formatMoney(0, 'JPY'), '¥0');
});

test('Case 13: formatMoney returns empty string for null, undefined, NaN, Infinity', () => {
  assert.equal(core.formatMoney(null, 'USD'), '');
  assert.equal(core.formatMoney(undefined, 'USD'), '');
  assert.equal(core.formatMoney(NaN, 'USD'), '');
  assert.equal(core.formatMoney(Infinity, 'USD'), '');
});

test('Case 14: formatSignedMoney prefixes + for positive, − for negative, none for zero', () => {
  assert.equal(core.formatSignedMoney(18.25, 'EUR'), '+€18.25');
  assert.equal(core.formatSignedMoney(-18.25, 'EUR'), '−€18.25');
  assert.equal(core.formatSignedMoney(0.002, 'EUR'), '€0.00');
});

test('Case 15: formatSignedMoney handles zero-decimal currencies cleanly', () => {
  assert.equal(core.formatSignedMoney(5000, 'JPY'), '+¥5000');
  assert.equal(core.formatSignedMoney(-5000, 'JPY'), '−¥5000');
});

test('Case 16: validateCurrency returns null for valid 3-letter codes and error for invalid', () => {
  assert.equal(core.validateCurrency('USD'), null);
  assert.equal(core.validateCurrency('  jpy '), null);
  assert.ok(core.validateCurrency(''));
  assert.ok(core.validateCurrency('US1'));
  assert.ok(core.validateCurrency(null));
});

test('Case 17: validateExchangeRate accepts positive finite numbers including micro and large rates', () => {
  assert.equal(core.validateExchangeRate(0.00004), null);
  assert.equal(core.validateExchangeRate(1), null);
  assert.equal(core.validateExchangeRate(25000), null);
});

test('Case 18: validateExchangeRate rejects zero, negative, NaN, Infinity, and strings', () => {
  assert.ok(core.validateExchangeRate(0));
  assert.ok(core.validateExchangeRate(-0.5));
  assert.ok(core.validateExchangeRate(NaN));
  assert.ok(core.validateExchangeRate(Infinity));
  assert.ok(core.validateExchangeRate('1.1'));
});

test('Case 19: CURRENCY_MAP contains every entry in CURRENCIES with unique codes', () => {
  assert.equal(Object.keys(core.CURRENCY_MAP).length, core.CURRENCIES.length);
  assert.ok(core.CURRENCIES.length >= 20);
  assert.equal(core.DEFAULT_CURRENCY, 'USD');
});

test('Case 20: ESM and CJS currency exports match identically', async () => {
  const esm = await import('../../core/src/currencies.js');
  assert.equal(esm.DEFAULT_CURRENCY, core.DEFAULT_CURRENCY);
  assert.deepEqual(esm.CURRENCIES, core.CURRENCIES);
  assert.equal(esm.formatMoney(1234, 'JPY'), core.formatMoney(1234, 'JPY'));
  assert.equal(esm.formatSignedMoney(-9.99, 'GBP'), core.formatSignedMoney(-9.99, 'GBP'));
});

// ============================================================================
// SECTION 2: Group creation, settings, currency_mode & guardrails (Cases 21-35)
// ============================================================================

test('Case 21: new group defaults to base_currency=USD and currency_mode=fixed', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Case 21 Default' } });
  assert.equal(g.status, 201);
  assert.equal(g.json.base_currency, 'USD');
  assert.equal(g.json.currency_mode, 'fixed');
});

test('Case 22: create group with explicit fixed JPY', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Case 22 Japan', base_currency: 'JPY', currency_mode: 'fixed' } });
  assert.equal(g.status, 201);
  assert.equal(g.json.base_currency, 'JPY');
  assert.equal(g.json.currency_mode, 'fixed');
});

test('Case 23: create group with explicit variable EUR', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Case 23 Euro', base_currency: 'eur', currency_mode: 'variable' } });
  assert.equal(g.status, 201);
  assert.equal(g.json.base_currency, 'EUR');
  assert.equal(g.json.currency_mode, 'variable');
});

test('Case 24: create group normalizes lowercase and padded base_currency', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Case 24 Norm', base_currency: ' gbp ' } });
  assert.equal(g.status, 201);
  assert.equal(g.json.base_currency, 'GBP');
});

test('Case 25: create group accepts unlisted valid 3-letter ISO currency (PLN)', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Case 25 Warsaw', base_currency: 'PLN' } });
  assert.equal(g.status, 201);
  assert.equal(g.json.base_currency, 'PLN');
});

test('Case 26: create group rejects invalid base_currency', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Case 26 Bad', base_currency: 'US$' } });
  assert.equal(g.status, 400);
});

test('Case 27: create group rejects invalid currency_mode', async () => {
  const g = await req('POST', '/api/v1/groups', { body: { name: 'Case 27 Bad Mode', currency_mode: 'hybrid' } });
  assert.equal(g.status, 400);
});

test('Case 28: PATCH settings rejects invalid base_currency', async () => {
  const { code } = await createGroupWithMembers('Case 28', {}, []);
  const res = await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { base_currency: '123' } });
  assert.equal(res.status, 400);
});

test('Case 29: PATCH settings rejects invalid currency_mode', async () => {
  const { code } = await createGroupWithMembers('Case 29', {}, []);
  const res = await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { currency_mode: 'auto' } });
  assert.equal(res.status, 400);
});

test('Case 30: PATCH settings toggles currency_mode fixed <-> variable', async () => {
  const { code } = await createGroupWithMembers('Case 30', {}, []);
  const r1 = await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { currency_mode: 'variable' } });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.currency_mode, 'variable');
  const r2 = await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { currency_mode: 'fixed' } });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.currency_mode, 'fixed');
});

test('Case 31: PATCH settings allows changing base_currency on empty group', async () => {
  const { code } = await createGroupWithMembers('Case 31', { base_currency: 'USD' }, []);
  const res = await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { base_currency: 'CAD' } });
  assert.equal(res.status, 200);
  assert.equal(res.json.base_currency, 'CAD');
});

test('Case 32: PATCH settings allows changing base_currency when only base-currency expenses exist', async () => {
  const { code, members } = await createGroupWithMembers('Case 32', { base_currency: 'USD' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Snacks', amount: 20, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const res = await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { base_currency: 'CAD' } });
  assert.equal(res.status, 200);
  assert.equal(res.json.base_currency, 'CAD');
});

test('Case 33: PATCH settings blocks changing base_currency when foreign expenses exist', async () => {
  const { code, members } = await createGroupWithMembers('Case 33', { base_currency: 'USD', currency_mode: 'variable' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Gelato', currency: 'EUR', original_amount: 10, exchange_rate: 1.1, amount: 11, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const res = await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { base_currency: 'EUR' } });
  assert.equal(res.status, 400);
});

test('Case 34: PATCH settings blocks changing base_currency when converted settlements exist', async () => {
  const { code, members } = await createGroupWithMembers('Case 34', { base_currency: 'JPY', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Sushi', amount: 10000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 5000, settled_currency: 'USD', exchange_rate: 0.0067 },
  });
  const res = await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { base_currency: 'USD' } });
  assert.equal(res.status, 400);
});

test('Case 35: non-admin member cannot change base_currency or currency_mode', async () => {
  const { group, code } = await createGroupWithMembers('Case 35', {}, ['Alice']);
  const redeem = await req('POST', `/api/v1/invite/${group.invite_token}/redeem`, { cookie: null });
  const friendCookie = (redeem.headers.get('set-cookie') || '').split(';')[0];
  const res = await req('PATCH', `/api/v1/groups/${code}/settings`, {
    cookie: friendCookie,
    body: { currency_mode: 'variable' },
  });
  assert.ok([401, 403].includes(res.status));
});

// ============================================================================
// SECTION 3: Variable-mode foreign expenses across all 6 split types (Cases 36-55)
// ============================================================================

test('Case 36: equal split JPY->USD converts accurately', async () => {
  const { code, members } = await createGroupWithMembers('Case 36', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Ramen', currency: 'JPY', original_amount: 4000, exchange_rate: 0.0065, amount: 26, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.amount, 26);
  assert.equal(res.json.splits.length, 2);
  assert.equal(res.json.splits[0].share, 13);
});

test('Case 37: equal split EUR->USD converts accurately', async () => {
  const { code, members } = await createGroupWithMembers('Case 37', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Bistro', currency: 'EUR', original_amount: 80, exchange_rate: 1.08, amount: 86.4, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.amount, 86.4);
  assert.equal(res.json.splits.reduce((s, x) => s + x.share, 0), 86.4);
});

test('Case 38: odd-cent 3-way JPY->USD equal split conserves exact penny', async () => {
  const { code, members } = await createGroupWithMembers('Case 38', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Izakaya', currency: 'JPY', original_amount: 10000, exchange_rate: 0.0067, amount: 67, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 201);
  const sum = Math.round(res.json.splits.reduce((s, x) => s + x.share, 0) * 100) / 100;
  assert.equal(sum, 67);
});

test('Case 39: USD expense inside a variable JPY group converts upward cleanly', async () => {
  const { code, members } = await createGroupWithMembers('Case 39', { base_currency: 'JPY', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Airport Uber', currency: 'USD', original_amount: 40, exchange_rate: 150.5, amount: 6020, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.amount, 6020);
  assert.equal(res.json.currency, 'USD');
});

test('Case 40: GBP expense inside a variable EUR group', async () => {
  const { code, members } = await createGroupWithMembers('Case 40', { base_currency: 'EUR', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Pub', currency: 'GBP', original_amount: 60, exchange_rate: 1.18, amount: 70.8, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.amount, 70.8);
});

test('Case 41: shares split (2:1) on foreign currency expense', async () => {
  const { code, members } = await createGroupWithMembers('Case 41', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Car Rental',
      currency: 'EUR',
      original_amount: 150,
      exchange_rate: 1.2,
      amount: 180,
      payer_id: members.Alice.id,
      split_type: 'shares',
      shares: { [members.Alice.id]: 2, [members.Bob.id]: 1 },
    },
  });
  assert.equal(res.status, 201);
  const byId = Object.fromEntries(res.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 120);
  assert.equal(byId[members.Bob.id], 60);
});

test('Case 42: 3-way uneven shares on foreign currency conserves cents', async () => {
  const { code, members } = await createGroupWithMembers('Case 42', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Groceries',
      currency: 'CAD',
      original_amount: 100,
      exchange_rate: 0.73,
      amount: 73,
      payer_id: members.Alice.id,
      split_type: 'shares',
      shares: { [members.Alice.id]: 3, [members.Bob.id]: 2, [members.Cara.id]: 2 },
    },
  });
  assert.equal(res.status, 201);
  const sum = Math.round(res.json.splits.reduce((s, x) => s + x.share, 0) * 100) / 100;
  assert.equal(sum, 73);
});

test('Case 43: PATCH exchange_rate on foreign shares expense hydrates stored shares_data', async () => {
  const { code, members } = await createGroupWithMembers('Case 43', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Boat',
      currency: 'EUR',
      original_amount: 100,
      exchange_rate: 1.0,
      amount: 100,
      payer_id: members.Alice.id,
      split_type: 'shares',
      shares: { [members.Alice.id]: 3, [members.Bob.id]: 1 },
    },
  });
  assert.equal(created.status, 201);
  const patched = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { exchange_rate: 1.2 },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.amount, 120);
  const byId = Object.fromEntries(patched.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 90);
  assert.equal(byId[members.Bob.id], 30);
});

test('Case 44: shares split with invalid total shares rejected on foreign expense', async () => {
  const { code, members } = await createGroupWithMembers('Case 44', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Bad Shares',
      currency: 'EUR',
      original_amount: 50,
      exchange_rate: 1.1,
      amount: 55,
      payer_id: members.Alice.id,
      split_type: 'shares',
      shares: { [members.Alice.id]: 0, [members.Bob.id]: 0 },
    },
  });
  assert.equal(res.status, 400);
});

test('Case 45: percentage split (50/30/20) on foreign currency expense', async () => {
  const { code, members } = await createGroupWithMembers('Case 45', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Villa Deposit',
      currency: 'EUR',
      original_amount: 500,
      exchange_rate: 1.1,
      amount: 550,
      payer_id: members.Alice.id,
      split_type: 'percentage',
      percentages: { [members.Alice.id]: 50, [members.Bob.id]: 30, [members.Cara.id]: 20 },
    },
  });
  assert.equal(res.status, 201);
  const byId = Object.fromEntries(res.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 275);
  assert.equal(byId[members.Bob.id], 165);
  assert.equal(byId[members.Cara.id], 110);
});

test('Case 46: percentage split (33.33/33.33/33.34) conserves cents on foreign expense', async () => {
  const { code, members } = await createGroupWithMembers('Case 46', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Taxi',
      currency: 'GBP',
      original_amount: 50,
      exchange_rate: 1.27,
      amount: 63.5,
      payer_id: members.Alice.id,
      split_type: 'percentage',
      percentages: { [members.Alice.id]: 33.33, [members.Bob.id]: 33.33, [members.Cara.id]: 33.34 },
    },
  });
  assert.equal(res.status, 201);
  const sum = Math.round(res.json.splits.reduce((s, x) => s + x.share, 0) * 100) / 100;
  assert.equal(sum, 63.5);
});

test('Case 47: percentage split not totaling 100% rejected on foreign expense', async () => {
  const { code, members } = await createGroupWithMembers('Case 47', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Bad Pct',
      currency: 'EUR',
      original_amount: 50,
      exchange_rate: 1.1,
      amount: 55,
      payer_id: members.Alice.id,
      split_type: 'percentage',
      percentages: { [members.Alice.id]: 60, [members.Bob.id]: 30 },
    },
  });
  assert.equal(res.status, 400);
});

test('Case 48: exact split in base currency matching converted foreign total', async () => {
  const { code, members } = await createGroupWithMembers('Case 48', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Souvenirs',
      currency: 'JPY',
      original_amount: 5000,
      exchange_rate: 0.007,
      amount: 35,
      payer_id: members.Alice.id,
      split_type: 'exact',
      exact_amounts: { [members.Alice.id]: 20, [members.Bob.id]: 15 },
    },
  });
  assert.equal(res.status, 201);
  const byId = Object.fromEntries(res.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 20);
  assert.equal(byId[members.Bob.id], 15);
});

test('Case 49: exact split mismatching converted foreign total rejected', async () => {
  const { code, members } = await createGroupWithMembers('Case 49', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Bad Exact',
      currency: 'JPY',
      original_amount: 5000,
      exchange_rate: 0.007,
      amount: 35,
      payer_id: members.Alice.id,
      split_type: 'exact',
      exact_amounts: { [members.Alice.id]: 2500, [members.Bob.id]: 2500 },
    },
  });
  assert.equal(res.status, 400);
});

test('Case 50: exact split with one member having $0 share', async () => {
  const { code, members } = await createGroupWithMembers('Case 50', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Gift for Bob',
      currency: 'EUR',
      original_amount: 20,
      exchange_rate: 1.1,
      amount: 22,
      payer_id: members.Alice.id,
      split_type: 'exact',
      exact_amounts: { [members.Alice.id]: 0, [members.Bob.id]: 22 },
    },
  });
  assert.equal(res.status, 201);
  const byId = Object.fromEntries(res.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Bob.id], 22);
});

test('Case 51: itemized split on foreign JPY bill with % tax and tip', async () => {
  const { code, members } = await createGroupWithMembers('Case 51', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Omakase',
      currency: 'JPY',
      original_amount: 11000,
      exchange_rate: 0.007,
      amount: 77,
      payer_id: members.Alice.id,
      split_type: 'itemized',
      itemized: {
        items: { [members.Alice.id]: 6000, [members.Bob.id]: 4000 },
        tax_mode: 'pct',
        tax_rate: 10,
        tip_mode: 'pct',
        tip_rate: 0,
      },
    },
  });
  assert.equal(res.status, 201);
  const byId = Object.fromEntries(res.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 46.2);
  assert.equal(byId[members.Bob.id], 30.8);
});

test('Case 52: itemized split with shared foreign items and fixed tax/tip', async () => {
  const { code, members } = await createGroupWithMembers('Case 52', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Tapas',
      currency: 'EUR',
      original_amount: 100,
      exchange_rate: 1.1,
      amount: 110,
      payer_id: members.Alice.id,
      split_type: 'itemized',
      itemized: {
        items: { [members.Alice.id]: 30, [members.Bob.id]: 20, [members.Cara.id]: 20 },
        shared_items: [{ label: 'Sangria', amount: 15, member_ids: [members.Alice.id, members.Bob.id, members.Cara.id] }],
        tax_mode: 'amt',
        tax_amount: 10,
        tip_mode: 'amt',
        tip_amount: 5,
      },
    },
  });
  assert.equal(res.status, 201);
  const sum = Math.round(res.json.splits.reduce((s, x) => s + x.share, 0) * 100) / 100;
  assert.equal(sum, 110);
});

test('Case 53: itemized foreign bill reconciles pro rata when bill differs from computed total', async () => {
  const { code, members } = await createGroupWithMembers('Case 53', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Trattoria',
      currency: 'EUR',
      original_amount: 105,
      exchange_rate: 1.1,
      amount: 115.5,
      payer_id: members.Alice.id,
      split_type: 'itemized',
      itemized: {
        items: { [members.Alice.id]: 50, [members.Bob.id]: 50 },
        tax_mode: 'pct',
        tax_rate: 0,
        tip_mode: 'pct',
        tip_rate: 0,
      },
    },
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.amount, 115.5);
  const byId = Object.fromEntries(res.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 57.75);
  assert.equal(byId[members.Bob.id], 57.75);
});

test('Case 54: nights split (proportional) on foreign EUR Airbnb in USD group', async () => {
  const { code, members } = await createGroupWithMembers('Case 54', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Paris Loft',
      currency: 'EUR',
      original_amount: 300,
      exchange_rate: 1.1,
      amount: 330,
      payer_id: members.Alice.id,
      split_type: 'nights',
      nights_mode: 'count',
      num_nights: 3,
      calc_method: 'proportional',
      nights: {
        [members.Alice.id]: ['Night 1', 'Night 2', 'Night 3'],
        [members.Bob.id]: ['Night 1', 'Night 2'],
      },
    },
  });
  assert.equal(res.status, 201);
  const byId = Object.fromEntries(res.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 198);
  assert.equal(byId[members.Bob.id], 132);
});

test('Case 55: nights split (daily) on foreign JPY Ryokan in USD group', async () => {
  const { code, members } = await createGroupWithMembers('Case 55', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Kyoto Ryokan',
      currency: 'JPY',
      original_amount: 40000,
      exchange_rate: 0.007,
      amount: 280,
      payer_id: members.Alice.id,
      split_type: 'nights',
      nights_mode: 'dates',
      date_range_start: '2026-10-01',
      date_range_end: '2026-10-03',
      calc_method: 'daily',
      nights: {
        [members.Alice.id]: ['2026-10-01', '2026-10-02'],
        [members.Bob.id]: ['2026-10-01'],
      },
    },
  });
  assert.equal(res.status, 201);
  const byId = Object.fromEntries(res.json.splits.map(s => [s.member_id, s.share]));
  // 2 nights @ $140/night -> Night 1 split $70/$70, Night 2 Alice $140 => Alice $210, Bob $70
  assert.equal(byId[members.Alice.id], 210);
  assert.equal(byId[members.Bob.id], 70);
});

// ============================================================================
// SECTION 4: Multi-payer & subgroups with foreign currencies (Cases 56-65)
// ============================================================================

test('Case 56: 2-payer foreign currency expense conserves exact balances', async () => {
  const { code, members } = await createGroupWithMembers('Case 56', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Train',
      currency: 'EUR',
      original_amount: 100,
      exchange_rate: 1.1,
      amount: 110,
      payer_id: members.Alice.id,
      payers: [
        { member_id: members.Alice.id, amount: 70 },
        { member_id: members.Bob.id, amount: 40 },
      ],
      split_type: 'equal',
    },
  });
  assert.equal(res.status, 201);
  const grp = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(grp.json.simplifiedDebts.length, 1);
  assert.equal(grp.json.simplifiedDebts[0].amount, 15);
});

test('Case 57: 3-payer foreign expense with odd-cent remainder conserves zero-sum balances', async () => {
  const { code, members } = await createGroupWithMembers('Case 57', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Group Tour',
      currency: 'JPY',
      original_amount: 10000,
      exchange_rate: 0.0067,
      amount: 67,
      payer_id: members.Alice.id,
      payers: [
        { member_id: members.Alice.id, amount: 22.34 },
        { member_id: members.Bob.id, amount: 22.33 },
        { member_id: members.Cara.id, amount: 22.33 },
      ],
      split_type: 'equal',
    },
  });
  assert.equal(res.status, 201);
  const grp = await req('GET', `/api/v1/groups/${code}`);
  const netSum = Object.values(grp.json.balances).reduce((s, b) => s + b.balance, 0);
  assert.ok(Math.abs(netSum) < 0.01);
});

test('Case 58: POST rejects multi-payer amounts that do not sum to converted base amount', async () => {
  const { code, members } = await createGroupWithMembers('Case 58', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Bad Multi',
      currency: 'EUR',
      original_amount: 100,
      exchange_rate: 1.1,
      amount: 110,
      payer_id: members.Alice.id,
      payers: [
        { member_id: members.Alice.id, amount: 50 },
        { member_id: members.Bob.id, amount: 50 },
      ],
      split_type: 'equal',
    },
  });
  assert.equal(res.status, 400);
});

test('Case 59: POST rejects multi-payer with non-member or <= 0 payer amount', async () => {
  const { code, members } = await createGroupWithMembers('Case 59', { base_currency: 'USD', currency_mode: 'variable' });
  const r1 = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Bad Payer',
      currency: 'EUR',
      original_amount: 100,
      exchange_rate: 1.1,
      amount: 110,
      payer_id: members.Alice.id,
      payers: [{ member_id: 'nonexistent', amount: 110 }],
      split_type: 'equal',
    },
  });
  assert.equal(r1.status, 400);
  const r2 = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Zero Payer',
      currency: 'EUR',
      original_amount: 100,
      exchange_rate: 1.1,
      amount: 110,
      payer_id: members.Alice.id,
      payers: [{ member_id: members.Alice.id, amount: 110 }, { member_id: members.Bob.id, amount: 0 }],
      split_type: 'equal',
    },
  });
  assert.equal(r2.status, 400);
});

test('Case 60: PATCH exchange_rate on multi-payer foreign expense auto-rescales payers_data', async () => {
  const { code, members } = await createGroupWithMembers('Case 60', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Hotel',
      currency: 'EUR',
      original_amount: 100,
      exchange_rate: 1.0,
      amount: 100,
      payer_id: members.Alice.id,
      payers: [
        { member_id: members.Alice.id, amount: 60 },
        { member_id: members.Bob.id, amount: 40 },
      ],
      split_type: 'equal',
    },
  });
  assert.equal(created.status, 201);
  const patched = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { exchange_rate: 1.2 },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.amount, 120);
  const rescaledPayers = JSON.parse(patched.json.payers_data);
  const payerSum = Math.round(rescaledPayers.reduce((s, p) => s + p.amount, 0) * 100) / 100;
  assert.equal(payerSum, 120);
  const grp = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(grp.json.simplifiedDebts[0].amount, 12);
});

test('Case 61: PATCH rejects mismatched payers array against new converted amount', async () => {
  const { code, members } = await createGroupWithMembers('Case 61', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Dinner', currency: 'EUR', original_amount: 100, exchange_rate: 1.0, amount: 100, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const bad = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { exchange_rate: 1.2, payers: [{ member_id: members.Alice.id, amount: 50 }, { member_id: members.Bob.id, amount: 50 }] },
  });
  assert.equal(bad.status, 400);
});

test('Case 62: GET group formats multi-payer display with non-USD base currency symbol', async () => {
  const { code, members } = await createGroupWithMembers('Case 62', { base_currency: 'GBP', currency_mode: 'variable' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Museum',
      currency: 'EUR',
      original_amount: 100,
      exchange_rate: 0.85,
      amount: 85,
      payer_id: members.Alice.id,
      payers: [{ member_id: members.Alice.id, amount: 45 }, { member_id: members.Bob.id, amount: 40 }],
      split_type: 'equal',
    },
  });
  const grp = await req('GET', `/api/v1/groups/${code}`);
  assert.match(grp.json.expenses[0].payer_name, /£45\.00/);
  assert.match(grp.json.expenses[0].payer_name, /£40\.00/);
});

test('Case 63: subgroup head-of-household billing on foreign equal expense', async () => {
  const { code, members } = await createGroupWithMembers('Case 63', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const sg = await req('POST', `/api/v1/groups/${code}/subgroups`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { label: 'Couple', member_ids: [members.Bob.id, members.Cara.id], head_ids: [members.Bob.id] },
  });
  assert.equal(sg.status, 201);
  const exp = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Ferry',
      currency: 'EUR',
      original_amount: 90,
      exchange_rate: 1.1,
      amount: 99,
      payer_id: members.Alice.id,
      split_type: 'equal',
      head_subgroup_ids: [sg.json.id],
    },
  });
  assert.equal(exp.status, 201);
  const byId = Object.fromEntries(exp.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 33);
  assert.equal(byId[members.Bob.id], 66);
  assert.equal(byId[members.Cara.id], undefined);
});

test('Case 64: subgroup head-of-household billing on foreign itemized expense', async () => {
  const { code, members } = await createGroupWithMembers('Case 64', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const sg = await req('POST', `/api/v1/groups/${code}/subgroups`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { label: 'Family', member_ids: [members.Bob.id, members.Cara.id], head_ids: [members.Bob.id] },
  });
  const exp = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Sushi',
      currency: 'JPY',
      original_amount: 10000,
      exchange_rate: 0.007,
      amount: 70,
      payer_id: members.Alice.id,
      split_type: 'itemized',
      head_subgroup_ids: [sg.json.id],
      itemized: {
        items: { [members.Alice.id]: 4000, [members.Bob.id]: 3000, [members.Cara.id]: 3000 },
        tax_mode: 'pct',
        tax_rate: 0,
        tip_mode: 'pct',
        tip_rate: 0,
      },
    },
  });
  assert.equal(exp.status, 201);
  const byId = Object.fromEntries(exp.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 28);
  assert.equal(byId[members.Bob.id], 42);
});

test('Case 65: PATCH exchange_rate preserves subgroup head-of-household billing on foreign expense', async () => {
  const { code, members } = await createGroupWithMembers('Case 65', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  const sg = await req('POST', `/api/v1/groups/${code}/subgroups`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { label: 'Couple', member_ids: [members.Bob.id, members.Cara.id], head_ids: [members.Bob.id] },
  });
  const exp = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: {
      description: 'Tickets',
      currency: 'EUR',
      original_amount: 90,
      exchange_rate: 1.0,
      amount: 90,
      payer_id: members.Alice.id,
      split_type: 'equal',
      head_subgroup_ids: [sg.json.id],
    },
  });
  const patched = await req('PATCH', `/api/v1/groups/${code}/expenses/${exp.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { exchange_rate: 1.2 },
  });
  assert.equal(patched.status, 200);
  const byId = Object.fromEntries(patched.json.splits.map(s => [s.member_id, s.share]));
  assert.equal(byId[members.Alice.id], 36);
  assert.equal(byId[members.Bob.id], 72);
});

// ============================================================================
// SECTION 5: Expense editing, mode transitions & validation edge cases (Cases 66-80)
// ============================================================================

test('Case 66: foreign expense rejected when exchange_rate is missing', async () => {
  const { code, members } = await createGroupWithMembers('Case 66', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'No Rate', currency: 'EUR', original_amount: 50, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 400);
});

test('Case 67: foreign expense rejected when original_amount is missing', async () => {
  const { code, members } = await createGroupWithMembers('Case 67', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'No Orig', currency: 'EUR', exchange_rate: 1.1, amount: 55, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 400);
});

test('Case 68: foreign expense rejected when exchange_rate <= 0', async () => {
  const { code, members } = await createGroupWithMembers('Case 68', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Zero Rate', currency: 'EUR', original_amount: 50, exchange_rate: 0, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 400);
});

test('Case 69: foreign expense rejected when original_amount <= 0', async () => {
  const { code, members } = await createGroupWithMembers('Case 69', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Neg Orig', currency: 'EUR', original_amount: -10, exchange_rate: 1.1, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 400);
});

test('Case 70: foreign expense rejected when converted amount rounds to 0.00', async () => {
  const { code, members } = await createGroupWithMembers('Case 70', { base_currency: 'USD', currency_mode: 'variable' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Dust', currency: 'VND', original_amount: 1, exchange_rate: 0.00004, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 400);
});

test('Case 71: PATCH description/notes/category on foreign expense preserves currency metadata', async () => {
  const { code, members } = await createGroupWithMembers('Case 71', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Cafe', currency: 'EUR', original_amount: 20, exchange_rate: 1.1, amount: 22, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const patched = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Morning Cafe', notes: 'Croissants', category: 'dining' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.currency, 'EUR');
  assert.equal(patched.json.original_amount, 20);
  assert.equal(patched.json.exchange_rate, 1.1);
  assert.equal(patched.json.amount, 22);
});

test('Case 72: PATCH original_amount recomputes base amount and splits', async () => {
  const { code, members } = await createGroupWithMembers('Case 72', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Wine', currency: 'EUR', original_amount: 20, exchange_rate: 1.1, amount: 22, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const patched = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { original_amount: 40 },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.amount, 44);
  assert.equal(patched.json.splits[0].share, 22);
});

test('Case 73: PATCH exchange_rate recomputes base amount and splits', async () => {
  const { code, members } = await createGroupWithMembers('Case 73', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Bus', currency: 'JPY', original_amount: 10000, exchange_rate: 0.006, amount: 60, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const patched = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { exchange_rate: 0.007 },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.amount, 70);
  assert.equal(patched.json.splits[0].share, 35);
});

test('Case 74: PATCH amount alone on foreign expense returns 400 instead of silently ignoring', async () => {
  const { code, members } = await createGroupWithMembers('Case 74', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Metro', currency: 'EUR', original_amount: 10, exchange_rate: 1.1, amount: 11, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const bad = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { amount: 25 },
  });
  assert.equal(bad.status, 400);
});

test('Case 75: PATCH switching foreign expense back to base currency clears foreign fields', async () => {
  const { code, members } = await createGroupWithMembers('Case 75', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Flight', currency: 'EUR', original_amount: 200, exchange_rate: 1.1, amount: 220, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const cleared = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { currency: 'USD', amount: 215, original_amount: null, exchange_rate: null },
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.amount, 215);
  assert.equal(cleared.json.currency, null);
  assert.equal(cleared.json.original_amount, null);
  assert.equal(cleared.json.exchange_rate, null);
});

test('Case 76: PATCH switching base expense to foreign currency in variable mode succeeds', async () => {
  const { code, members } = await createGroupWithMembers('Case 76', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Dinner', amount: 50, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const upgraded = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { currency: 'GBP', original_amount: 40, exchange_rate: 1.25, amount: 50 },
  });
  assert.equal(upgraded.status, 200);
  assert.equal(upgraded.json.currency, 'GBP');
  assert.equal(upgraded.json.original_amount, 40);
  assert.equal(upgraded.json.amount, 50);
});

test('Case 77: editing pre-existing foreign expense still works after switching group variable -> fixed', async () => {
  const { code, members } = await createGroupWithMembers('Case 77', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Ramen', currency: 'JPY', original_amount: 2000, exchange_rate: 0.007, amount: 14, payer_id: members.Alice.id, split_type: 'equal' },
  });
  await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { currency_mode: 'fixed' } });
  const edited = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Spicy Ramen', currency: 'JPY', original_amount: 2000, exchange_rate: 0.007, amount: 14 },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.description, 'Spicy Ramen');
});

test('Case 78: changing to a different foreign currency on PATCH is rejected when group is fixed', async () => {
  const { code, members } = await createGroupWithMembers('Case 78', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Ramen', currency: 'JPY', original_amount: 2000, exchange_rate: 0.007, amount: 14, payer_id: members.Alice.id, split_type: 'equal' },
  });
  await req('PATCH', `/api/v1/groups/${code}/settings`, { body: { currency_mode: 'fixed' } });
  const bad = await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { currency: 'EUR', original_amount: 20, exchange_rate: 1.1, amount: 22 },
  });
  assert.equal(bad.status, 400);
});

test('Case 79: deleting foreign expense clears debt completely', async () => {
  const { code, members } = await createGroupWithMembers('Case 79', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Cancelled Ticket', currency: 'EUR', original_amount: 50, exchange_rate: 1.1, amount: 55, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const del = await req('DELETE', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
  });
  assert.equal(del.status, 200);
  const grp = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(grp.json.simplifiedDebts.length, 0);
});

test('Case 80: audit log records foreign currency metadata on expense create and update', async () => {
  const { code, members } = await createGroupWithMembers('Case 80', { base_currency: 'USD', currency_mode: 'variable' });
  const created = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Museum', currency: 'EUR', original_amount: 30, exchange_rate: 1.1, amount: 33, payer_id: members.Alice.id, split_type: 'equal' },
  });
  await req('PATCH', `/api/v1/groups/${code}/expenses/${created.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { exchange_rate: 1.2 },
  });
  const audit = await req('GET', `/api/v1/groups/${code}/audit`);
  assert.equal(audit.status, 200);
  const expLogs = audit.json.filter(a => a.entity_type === 'expense');
  const createLog = expLogs.find(a => a.action === 'create');
  const updateLog = expLogs.find(a => a.action === 'update');
  assert.equal(createLog.changes.currency, 'EUR');
  assert.equal(createLog.changes.original_amount, 30);
  assert.equal(updateLog.changes.currency, 'EUR');
  assert.equal(updateLog.changes.amount, 36);
});

// ============================================================================
// SECTION 6: Fixed-mode enforcement & auditable settlement conversion (Cases 81-94)
// ============================================================================

test('Case 81: fixed mode rejects foreign currency expense on POST', async () => {
  const { code, members } = await createGroupWithMembers('Case 81', { base_currency: 'USD', currency_mode: 'fixed' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Euro Lunch', currency: 'EUR', original_amount: 20, exchange_rate: 1.1, amount: 22, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 400);
});

test('Case 82: fixed mode accepts base-currency expense without currency fields', async () => {
  const { code, members } = await createGroupWithMembers('Case 82', { base_currency: 'JPY', currency_mode: 'fixed' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Shinkansen', amount: 28000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.amount, 28000);
  assert.equal(res.json.currency, null);
});

test('Case 83: fixed mode accepts explicit currency === base_currency and stores nulls', async () => {
  const { code, members } = await createGroupWithMembers('Case 83', { base_currency: 'USD', currency_mode: 'fixed' });
  const res = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Burgers', currency: 'USD', original_amount: null, exchange_rate: null, amount: 40, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.currency, null);
  assert.equal(res.json.original_amount, null);
});

test('Case 84: default Fixed + USD group settles directly in USD with no conversion fields', async () => {
  const { code, members } = await createGroupWithMembers('Case 84');
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Pizza', amount: 30, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const s = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 15 },
  });
  assert.equal(s.status, 201);
  assert.equal(s.json.amount, 15);
  assert.equal(s.json.settled_currency, null);
  assert.equal(s.json.settled_amount, null);
  assert.equal(s.json.exchange_rate, null);
});

test('Case 85: fixed JPY group records settlement converted to USD (server computes settled_amount)', async () => {
  const { code, members } = await createGroupWithMembers('Case 85', { base_currency: 'JPY', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Hotel', amount: 20000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const s = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 10000, settled_currency: 'USD', exchange_rate: 0.0067 },
  });
  assert.equal(s.status, 201);
  assert.equal(s.json.amount, 10000);
  assert.equal(s.json.settled_currency, 'USD');
  assert.equal(s.json.settled_amount, 67);
  assert.equal(s.json.exchange_rate, 0.0067);
});

test('Case 86: settlement rejects spoofed settled_amount that disagrees with amount * exchange_rate', async () => {
  const { code, members } = await createGroupWithMembers('Case 86', { base_currency: 'JPY', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Hotel', amount: 20000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const bad = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 10000, settled_currency: 'USD', exchange_rate: 0.0067, settled_amount: 999999 },
  });
  assert.equal(bad.status, 400);
});

test('Case 87: settlement rejects converted currency without valid exchange_rate', async () => {
  const { code, members } = await createGroupWithMembers('Case 87', { base_currency: 'JPY', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Ramen', amount: 4000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const bad = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 2000, settled_currency: 'USD' },
  });
  assert.equal(bad.status, 400);
});

test('Case 88: settlement rejects invalid settled_currency code', async () => {
  const { code, members } = await createGroupWithMembers('Case 88', { base_currency: 'JPY', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Ramen', amount: 4000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const bad = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 2000, settled_currency: '$$$', exchange_rate: 1 },
  });
  assert.equal(bad.status, 400);
});

test('Case 89: settlement with settled_currency === base_currency stores null conversion fields', async () => {
  const { code, members } = await createGroupWithMembers('Case 89', { base_currency: 'EUR', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Wine', amount: 40, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const s = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 20, settled_currency: 'eur' },
  });
  assert.equal(s.status, 201);
  assert.equal(s.json.settled_currency, null);
  assert.equal(s.json.settled_amount, null);
});

test('Case 90: partial converted settlement leaves exact base remainder for second payment', async () => {
  const { code, members } = await createGroupWithMembers('Case 90', { base_currency: 'EUR', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Villa', amount: 200, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const s1 = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 40, settled_currency: 'USD', exchange_rate: 1.1 },
  });
  assert.equal(s1.status, 201);
  assert.equal(s1.json.settled_amount, 44);
  const gMid = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(gMid.json.simplifiedDebts[0].amount, 60);
  const s2 = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 60, settled_currency: 'USD', exchange_rate: 1.12 },
  });
  assert.equal(s2.status, 201);
  assert.equal(s2.json.settled_amount, 67.2);
  const gEnd = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(gEnd.json.simplifiedDebts.length, 0);
});

test('Case 91: confirm, dispute, undo, and cancel preserve converted settlement lifecycle', async () => {
  const { code, members } = await createGroupWithMembers('Case 91', { base_currency: 'JPY', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Dinner', amount: 10000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const s = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 5000, settled_currency: 'USD', exchange_rate: 0.007 },
  });
  const disputed = await req('PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { status: 'disputed' },
  });
  assert.equal(disputed.status, 200);
  const confirmed = await req('PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { status: 'confirmed' },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.json.settled_currency, 'USD');
  assert.equal(confirmed.json.settled_amount, 35);
  const undone = await req('PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { status: 'pending' },
  });
  assert.equal(undone.status, 200);
  const del = await req('DELETE', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
    headers: { 'x-member-id': members.Bob.id },
  });
  assert.equal(del.status, 200);
  const gAfter = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(gAfter.json.simplifiedDebts[0].amount, 5000);
});

test('Case 92: overpay cap on settlement formats error in group base_currency', async () => {
  const { code, members } = await createGroupWithMembers('Case 92', { base_currency: 'EUR', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Lunch', amount: 50, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const bad = await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 40 },
  });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /€25\.00/);
});

test('Case 93: settlement audit_log stores settled_currency, settled_amount, and exchange_rate', async () => {
  const { code, members } = await createGroupWithMembers('Case 93', { base_currency: 'JPY', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Onsen', amount: 6000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  await req('POST', `/api/v1/groups/${code}/settlements`, {
    headers: { 'x-member-id': members.Bob.id },
    body: { from_id: members.Bob.id, to_id: members.Alice.id, amount: 3000, settled_currency: 'USD', exchange_rate: 0.0067 },
  });
  const audit = await req('GET', `/api/v1/groups/${code}/audit`);
  const sLog = audit.json.find(a => a.entity_type === 'settlement' && a.action === 'create');
  assert.equal(sLog.changes.settled_currency, 'USD');
  assert.equal(sLog.changes.settled_amount, 20.1);
  assert.equal(sLog.changes.exchange_rate, 0.0067);
});

test('Case 94: removing member with non-zero balance formats error in group base_currency', async () => {
  const { code, members } = await createGroupWithMembers('Case 94', { base_currency: 'EUR', currency_mode: 'fixed' });
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Dinner', amount: 60, payer_id: members.Alice.id, split_type: 'equal' },
  });
  const del = await req('DELETE', `/api/v1/groups/${code}/members/${members.Bob.id}`);
  assert.equal(del.status, 400);
  assert.match(del.json.error, /€30\.00/);
});

// ============================================================================
// SECTION 7: Exchange-rate endpoint & full end-to-end trip flows (Cases 95-100)
// ============================================================================

test('Case 95: /api/v1/exchange-rate rejects unauthenticated caller with 401', async () => {
  const res = await req('GET', '/api/v1/exchange-rate?from=EUR&to=USD', { cookie: null });
  assert.equal(res.status, 401);
});

test('Case 96: /api/v1/exchange-rate allows admin and returns rate 1 for same currency', async () => {
  const res = await req('GET', '/api/v1/exchange-rate?from=jpy&to=JPY');
  assert.equal(res.status, 200);
  assert.equal(res.json.rate, 1);
  assert.equal(res.json.from, 'JPY');
  assert.equal(res.json.to, 'JPY');
});

test('Case 97: /api/v1/exchange-rate allows non-admin with redeemed group cookie', async () => {
  const { group } = await createGroupWithMembers('Case 97', {}, ['Alice']);
  const redeem = await req('POST', `/api/v1/invite/${group.invite_token}/redeem`, { cookie: null });
  const friendCookie = (redeem.headers.get('set-cookie') || '').split(';')[0];
  const res = await req('GET', '/api/v1/exchange-rate?from=GBP&to=GBP', { cookie: friendCookie });
  assert.equal(res.status, 200);
  assert.equal(res.json.rate, 1);
});

test('Case 98: /api/v1/exchange-rate rejects invalid from or to currency codes with 400', async () => {
  const r1 = await req('GET', '/api/v1/exchange-rate?from=BAD1&to=USD');
  const r2 = await req('GET', '/api/v1/exchange-rate?from=USD&to=X');
  assert.equal(r1.status, 400);
  assert.equal(r2.status, 400);
});

test('Case 99: E2E Tokyo Fixed-JPY trip (4 friends, equal/itemized/nights, settle all in USD)', async () => {
  const { code, members } = await createGroupWithMembers('Tokyo Trip E2E', { base_currency: 'JPY', currency_mode: 'fixed' }, ['Alice', 'Bob', 'Cara', 'Dan']);
  // 1. Equal: Train 12000 JPY paid by Alice
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Narita Express', amount: 12000, payer_id: members.Alice.id, split_type: 'equal' },
  });
  // 2. Itemized: Sushi 20000 JPY paid by Bob
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Bob.id },
    body: {
      description: 'Tsukiji Sushi',
      amount: 20000,
      payer_id: members.Bob.id,
      split_type: 'itemized',
      itemized: {
        items: { [members.Alice.id]: 6000, [members.Bob.id]: 5000, [members.Cara.id]: 5000, [members.Dan.id]: 4000 },
        tax_mode: 'pct', tax_rate: 0, tip_mode: 'pct', tip_rate: 0,
      },
    },
  });
  // 3. Nights: Ryokan 36000 JPY paid by Cara
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Cara.id },
    body: {
      description: 'Hakone Ryokan',
      amount: 36000,
      payer_id: members.Cara.id,
      split_type: 'nights',
      nights_mode: 'count',
      num_nights: 2,
      calc_method: 'proportional',
      nights: {
        [members.Alice.id]: ['Night 1', 'Night 2'],
        [members.Bob.id]: ['Night 1', 'Night 2'],
        [members.Cara.id]: ['Night 1', 'Night 2'],
        [members.Dan.id]: ['Night 1'],
      },
    },
  });

  const beforeSettle = await req('GET', `/api/v1/groups/${code}`);
  assert.ok(beforeSettle.json.simplifiedDebts.length > 0);
  // Settle every debt in USD @ 0.0067 and confirm each
  for (const d of beforeSettle.json.simplifiedDebts) {
    const s = await req('POST', `/api/v1/groups/${code}/settlements`, {
      headers: { 'x-member-id': d.from.id },
      body: { from_id: d.from.id, to_id: d.to.id, amount: d.amount, settled_currency: 'USD', exchange_rate: 0.0067 },
    });
    assert.equal(s.status, 201);
    assert.equal(s.json.settled_currency, 'USD');
    const c = await req('PATCH', `/api/v1/groups/${code}/settlements/${s.json.id}`, {
      headers: { 'x-member-id': d.to.id },
      body: { status: 'confirmed' },
    });
    assert.equal(c.status, 200);
  }
  const afterSettle = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(afterSettle.json.simplifiedDebts.length, 0);
  assert.ok(afterSettle.json.settlements.every(s => s.status === 'confirmed' && s.settled_currency === 'USD'));
});

test('Case 100: E2E Europe Variable-USD trip (EUR+GBP+CHF+USD, multi-payer, edit rate, delete, settle)', async () => {
  const { code, members } = await createGroupWithMembers('Europe Trip E2E', { base_currency: 'USD', currency_mode: 'variable' }, ['Alice', 'Bob', 'Cara']);
  // 1. EUR equal
  const e1 = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Paris Dinner', currency: 'EUR', original_amount: 90, exchange_rate: 1.1, amount: 99, payer_id: members.Alice.id, split_type: 'equal' },
  });
  assert.equal(e1.status, 201);
  // 2. GBP multi-payer
  const e2 = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Bob.id },
    body: {
      description: 'London Hotel',
      currency: 'GBP',
      original_amount: 200,
      exchange_rate: 1.25,
      amount: 250,
      payer_id: members.Bob.id,
      payers: [{ member_id: members.Bob.id, amount: 150 }, { member_id: members.Cara.id, amount: 100 }],
      split_type: 'equal',
    },
  });
  assert.equal(e2.status, 201);
  // 3. CHF expense then deleted
  const e3 = await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Cara.id },
    body: { description: 'Wrong Train', currency: 'CHF', original_amount: 60, exchange_rate: 1.15, amount: 69, payer_id: members.Cara.id, split_type: 'equal' },
  });
  assert.equal(e3.status, 201);
  await req('DELETE', `/api/v1/groups/${code}/expenses/${e3.json.id}`, { headers: { 'x-member-id': members.Cara.id } });
  // 4. USD native expense
  await req('POST', `/api/v1/groups/${code}/expenses`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { description: 'Travel Insurance', amount: 60, payer_id: members.Alice.id, split_type: 'equal' },
  });
  // 5. Edit e1 rate from 1.1 -> 1.15 (90 EUR -> $103.50)
  const edited = await req('PATCH', `/api/v1/groups/${code}/expenses/${e1.json.id}`, {
    headers: { 'x-member-id': members.Alice.id },
    body: { exchange_rate: 1.15 },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.amount, 103.5);

  // Settle all remaining USD debts
  const before = await req('GET', `/api/v1/groups/${code}`);
  assert.ok(before.json.simplifiedDebts.length > 0);
  for (const d of before.json.simplifiedDebts) {
    const s = await req('POST', `/api/v1/groups/${code}/settlements`, {
      headers: { 'x-member-id': d.from.id },
      body: { from_id: d.from.id, to_id: d.to.id, amount: d.amount },
    });
    assert.equal(s.status, 201);
  }
  const after = await req('GET', `/api/v1/groups/${code}`);
  assert.equal(after.json.simplifiedDebts.length, 0);
});
