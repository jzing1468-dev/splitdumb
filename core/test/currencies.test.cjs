'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const coreCjs = require(path.join(__dirname, '..', 'index.cjs'));

test('CJS and ESM currency helpers and validators match', async () => {
  const coreEsm = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'index.js')).href);
  assert.equal(coreCjs.DEFAULT_CURRENCY, coreEsm.DEFAULT_CURRENCY);
  assert.deepEqual(coreCjs.CURRENCIES, coreEsm.CURRENCIES);
  assert.equal(coreCjs.formatMoney(12.5, 'EUR'), coreEsm.formatMoney(12.5, 'EUR'));
  assert.equal(coreCjs.formatMoney(10000, 'JPY'), coreEsm.formatMoney(10000, 'JPY'));
  assert.equal(coreCjs.formatSignedMoney(-12.5, 'GBP'), coreEsm.formatSignedMoney(-12.5, 'GBP'));
  assert.equal(coreCjs.validateCurrency('usd'), coreEsm.validateCurrency('usd'));
  assert.equal(coreCjs.validateCurrency('US'), coreEsm.validateCurrency('US'));
  assert.equal(coreCjs.validateExchangeRate(1.1), coreEsm.validateExchangeRate(1.1));
  assert.equal(coreCjs.validateExchangeRate(0), coreEsm.validateExchangeRate(0));
});

test('formatMoney and formatSignedMoney format currencies accurately', () => {
  assert.equal(coreCjs.formatMoney(42.5, 'USD'), '$42.50');
  assert.equal(coreCjs.formatMoney(42.5, 'EUR'), '€42.50');
  assert.equal(coreCjs.formatMoney(10000, 'JPY'), '¥10000');
  assert.equal(coreCjs.formatMoney(100.5, 'JPY'), '¥100.50');
  assert.equal(coreCjs.formatSignedMoney(15, 'GBP'), '+£15.00');
  assert.equal(coreCjs.formatSignedMoney(-15, 'GBP'), '−£15.00');
  assert.equal(coreCjs.formatSignedMoney(0, 'USD'), '$0.00');
});

test('validateCurrency and validateExchangeRate reject invalid inputs', () => {
  assert.equal(coreCjs.validateCurrency('USD'), null);
  assert.equal(coreCjs.validateCurrency('eur'), null);
  assert.ok(coreCjs.validateCurrency('US'));
  assert.ok(coreCjs.validateCurrency('123'));
  assert.ok(coreCjs.validateCurrency(null));
  assert.equal(coreCjs.validateExchangeRate(0.0067), null);
  assert.ok(coreCjs.validateExchangeRate(0));
  assert.ok(coreCjs.validateExchangeRate(-1.2));
  assert.ok(coreCjs.validateExchangeRate('1.2'));
});
