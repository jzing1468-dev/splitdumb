'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const coreCjs = require('../index.cjs');

test('itemized split allocates tax and tip pro rata and reconciles exact pennies', () => {
  // Pre-tax: Alice $20, Bob $30 -> subtotal $50
  // Tax 10% ($5) + Tip 20% ($10) = $65.00
  const { shares, error } = coreCjs.calculateSplits('itemized', 65, ['a', 'b'], {
    itemizedInput: { items: { a: 20, b: 30 }, tax_rate: 10, tip_rate: 20 },
  });
  assert.equal(error, null);
  assert.deepEqual(shares, { a: 26, b: 39 });
});

test('itemized split reconciles odd final bill total to exact cent', () => {
  // Pre-tax: $10, $10, $10 -> bill $35.00 (e.g. tax+tip+fee) -> 11.67, 11.67, 11.66
  const { shares, error } = coreCjs.calculateSplits('itemized', 35, ['a', 'b', 'c'], {
    itemizedInput: { items: { a: 10, b: 10, c: 10 }, tax_rate: 8.875, tip_rate: 18 },
  });
  assert.equal(error, null);
  const sum = Object.values(shares).reduce((s, v) => s + v, 0);
  assert.equal(Math.round(sum * 100), 3500);
});

test('itemized split validates rates and positive subtotal', () => {
  assert.match(coreCjs.calculateSplits('itemized', 50, ['a'], { itemizedInput: { items: { a: 0 }, tax_rate: 8, tip_rate: 15 } }).error, /greater than \$0/);
  assert.match(coreCjs.calculateSplits('itemized', 50, ['a'], { itemizedInput: { items: { a: 20 }, tax_rate: -1, tip_rate: 15 } }).error, /Tax rate/);
  assert.match(coreCjs.calculateSplits('itemized', 50, ['a'], { itemizedInput: { items: { a: 20 }, tax_rate: 8, tip_rate: 250 } }).error, /Tip percentage/);
});

test('applySubgroupHeads rolls family shares onto single head or splits equally across multiple heads', () => {
  // Family A (a1, a2, a3) -> single head a1; Family B (b1, b2) -> two heads b1, b2; Solo c1
  const raw = { a1: 20, a2: 20, a3: 20, b1: 15, b2: 20, c1: 25 };
  const rolled = coreCjs.applySubgroupHeads(raw, [
    { id: 'sgA', label: 'Family A', member_ids: ['a1', 'a2', 'a3'], head_ids: ['a1'] },
    { id: 'sgB', label: 'Family B', member_ids: ['b1', 'b2'], head_ids: ['b1', 'b2'] },
    { id: 'sgMask', label: 'Mask only', member_ids: ['c1'], head_ids: [] },
  ]);
  assert.deepEqual(rolled, { a1: 60, b1: 17.5, b2: 17.5, c1: 25 });
});

test('validateSubgroup works identically in CJS and ESM exports', async () => {
  const esm = await import(pathToFileURL(path.resolve(__dirname, '../src/index.js')).href);
  assert.equal(typeof esm.applySubgroupHeads, 'function');
  assert.equal(typeof esm.validateSubgroup, 'function');

  for (const v of [coreCjs.validateSubgroup, esm.validateSubgroup]) {
    assert.equal(v({ label: 'Zhong Family', member_ids: ['m1', 'm2'], head_ids: ['m1'] }), null);
    assert.equal(v({ label: 'Car 1', member_ids: ['m1', 'm2'], head_ids: [] }), null);
    assert.match(v({ label: '   ', member_ids: ['m1'] }), /label/i);
    assert.match(v({ label: 'Empty', member_ids: [] }), /at least one member/i);
    assert.match(v({ label: 'Bad heads', member_ids: ['m1'], head_ids: 'm1' }), /head_ids/i);
  }
});

test('parseAmountExpression handles plain numbers, + expressions, and invalid input', () => {
  assert.equal(coreCjs.parseAmountExpression('14.50 + 6 + 3.25'), 23.75);
  assert.equal(coreCjs.parseAmountExpression('$10 + $5.50'), 15.5);
  assert.equal(coreCjs.parseAmountExpression(''), 0);
  assert.equal(Number.isNaN(coreCjs.parseAmountExpression('abc')), true);
  assert.equal(Number.isNaN(coreCjs.parseAmountExpression(-5)), true);
});

test('itemized split supports + expressions, shared pre-tax items, and exact $ tax/tip mode', () => {
  // Alice: 15 + 5 = $20, Bob: $20, Shared appetizer: $20 split between Alice & Bob ($10 each)
  // Effective pre-tax: Alice $30, Bob $30, Charlie $0 (excluded from shared item) -> subtotal $60
  // Exact Tax $6 + Exact Tip $12 = $78 -> Alice $39, Bob $39
  const { shares, error } = coreCjs.calculateSplits('itemized', 78, ['a', 'b', 'c'], {
    itemizedInput: {
      items: { a: '15 + 5', b: '20' },
      shared_items: [{ label: 'Nachos', amount: '20', member_ids: ['a', 'b'] }],
      tax_mode: 'amt',
      tax_amount: 6,
      tip_mode: 'amt',
      tip_amount: 12,
    },
  });
  assert.equal(error, null);
  assert.deepEqual(shares, { a: 39, b: 39 });
});

test('itemized split supports + expressions and inferred amount mode in both CJS and ESM', async () => {
  const esm = await import(pathToFileURL(path.resolve(__dirname, '../src/index.js')).href);
  for (const fn of [coreCjs.calculateSplits, esm.calculateSplits]) {
    // + expressions in tax_amount and tip_amount with explicit 'amt'
    const res1 = fn('itemized', 66.75, ['a', 'b'], {
      itemizedInput: {
        items: { a: 20, b: 30 },
        tax_mode: 'amt',
        tax_amount: '3.50 + 1.25',
        tip_mode: 'amt',
        tip_amount: '10 + 2',
      },
    });
    assert.equal(res1.error, null);
    assert.deepEqual(res1.shares, { a: 26.7, b: 40.05 });

    // Omitting tax_mode / tip_mode infers 'amt' when tax_amount / tip_amount provided without rates
    const res2 = fn('itemized', 64.75, ['a', 'b'], {
      itemizedInput: {
        items: { a: 20, b: 30 },
        tax_amount: 4.75,
        tip_amount: 10,
      },
    });
    assert.equal(res2.error, null);
    assert.deepEqual(res2.shares, { a: 25.9, b: 38.85 });

    // Negative or non-numeric amounts rejected cleanly
    assert.match(fn('itemized', 50, ['a'], {
      itemizedInput: { items: { a: 20 }, tax_mode: 'amt', tax_amount: -1, tip_mode: 'amt', tip_amount: 5 },
    }).error, /Tax amount must be non-negative/);
    assert.match(fn('itemized', 50, ['a'], {
      itemizedInput: { items: { a: 20 }, tax_amount: 'abc', tip_amount: 5 },
    }).error, /Tax amount must be non-negative/);
    assert.match(fn('itemized', 50, ['a'], {
      itemizedInput: { items: { a: 20 }, tax_mode: 'amt', tax_amount: 2, tip_mode: 'amt', tip_amount: -1 },
    }).error, /Tip amount must be non-negative/);
    assert.match(fn('itemized', 50, ['a'], {
      itemizedInput: { items: { a: 20 }, tax_amount: 2, tip_amount: 'xyz' },
    }).error, /Tip amount must be non-negative/);

    // Legacy pct inputs continue to work identically
    const resLegacy = fn('itemized', 65, ['a', 'b'], {
      itemizedInput: { items: { a: 20, b: 30 }, tax_rate: 10, tip_rate: 20 },
    });
    assert.equal(resLegacy.error, null);
    assert.deepEqual(resLegacy.shares, { a: 26, b: 39 });
  }
});
