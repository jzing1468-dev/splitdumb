'use strict';
// Comprehensive pure accounting & debt-simplification edge-case suite (12 cases).
// Verifies money conservation, zero penny drift, exact-match preference,
// deterministic attribution, and CJS/ESM parity.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const { calculateSimplifiedDebts } = require('../src/debts.cjs');

/**
 * Verify fundamental accounting invariants on any result:
 * 1. Sum of all member balances === 0 (within 0.01)
 * 2. Every suggested transaction has amount > 0.01 and from !== to
 * 3. Executing all suggested transactions brings EVERY member's balance to 0.00
 */
function assertConservation(result, label = '') {
  const bals = Object.fromEntries(
    Object.entries(result.balances).map(([id, b]) => [id, Math.round(b.balance * 100)])
  );
  const sumCents = Object.values(bals).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumCents) <= 1, `${label}: sum of balances must be 0, got ${sumCents}c`);

  const after = { ...bals };
  for (const tx of result.transactions) {
    assert.ok(tx.amount > 0.01, `${label}: tx amount must be > 0.01, got ${tx.amount}`);
    assert.notEqual(tx.from.id, tx.to.id, `${label}: self-transfer forbidden`);
    const c = Math.round(tx.amount * 100);
    after[tx.from.id] = (after[tx.from.id] || 0) + c;
    after[tx.to.id] = (after[tx.to.id] || 0) - c;
  }
  for (const [id, c] of Object.entries(after)) {
    assert.ok(Math.abs(c) <= 1, `${label}: member ${id} residual ${c}c after executing transactions`);
  }
}

const mkMembers = (...names) => names.map(n => ({ id: n.toLowerCase(), name: n }));

test('Case 1: CJS and ESM exports produce identical results', async () => {
  const esm = await import(pathToFileURL(path.resolve(__dirname, '../src/debts.js')).href);
  const members = mkMembers('Alice', 'Bob', 'Carol');
  const expenses = [{ id: 'e1', payer_id: 'alice', amount: 90, payers_data: null }];
  const splits = [
    { expense_id: 'e1', member_id: 'alice', share: 30 },
    { expense_id: 'e1', member_id: 'bob', share: 30 },
    { expense_id: 'e1', member_id: 'carol', share: 30 },
  ];
  assert.deepEqual(
    calculateSimplifiedDebts(members, expenses, splits, []),
    esm.calculateSimplifiedDebts(members, expenses, splits, [])
  );
});

test('Case 2: exact 1-to-1 match preference avoids unnecessary splits', () => {
  // Debtors: Bob -50, Dave -30; Creditors: Alice +50, Carol +30
  // Must match Bob->Alice $50 and Dave->Carol $30 (2 simple transfers, never split)
  const members = mkMembers('Alice', 'Bob', 'Carol', 'Dave');
  const expenses = [
    { id: 'e1', payer_id: 'alice', amount: 50, payers_data: null },
    { id: 'e2', payer_id: 'carol', amount: 30, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'bob', share: 50 },
    { expense_id: 'e2', member_id: 'dave', share: 30 },
  ];
  const res = calculateSimplifiedDebts(members, expenses, splits, []);
  assertConservation(res, 'exact match');
  assert.deepEqual(
    res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Bob->Alice:50', 'Dave->Carol:30']
  );
});

test('Case 3: exact match preferred even when greedy largest-first would split', () => {
  // Creditors: Alice +100, Carol +40; Debtors: Bob -70, Dave -40, Eve -30
  // Exact match pairs Dave->Carol $40 directly, leaving Bob->Alice $70 and Eve->Alice $30 (3 transfers, no split!)
  const members = mkMembers('Alice', 'Bob', 'Carol', 'Dave', 'Eve');
  const expenses = [
    { id: 'e1', payer_id: 'alice', amount: 100, payers_data: null },
    { id: 'e2', payer_id: 'carol', amount: 40, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'bob', share: 70 },
    { expense_id: 'e1', member_id: 'eve', share: 30 },
    { expense_id: 'e2', member_id: 'dave', share: 40 },
  ];
  const res = calculateSimplifiedDebts(members, expenses, splits, []);
  assertConservation(res, 'exact match beats greedy split');
  assert.deepEqual(
    res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Bob->Alice:70', 'Dave->Carol:40', 'Eve->Alice:30']
  );
});

test('Case 4: circular debt chain (A->B->C->A) cancels cleanly to zero transfers', () => {
  const members = mkMembers('Alice', 'Bob', 'Carol');
  const expenses = [
    { id: 'e1', payer_id: 'alice', amount: 50, payers_data: null },
    { id: 'e2', payer_id: 'bob', amount: 50, payers_data: null },
    { id: 'e3', payer_id: 'carol', amount: 50, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'bob', share: 50 },
    { expense_id: 'e2', member_id: 'carol', share: 50 },
    { expense_id: 'e3', member_id: 'alice', share: 50 },
  ];
  const res = calculateSimplifiedDebts(members, expenses, splits, []);
  assertConservation(res, 'circular zero');
  assert.equal(res.transactions.length, 0);
});

test('Case 5: asymmetric circular chain simplifies to single minimal transfer', () => {
  const members = mkMembers('Alice', 'Bob', 'Carol');
  const expenses = [
    { id: 'e1', payer_id: 'alice', amount: 80, payers_data: null },
    { id: 'e2', payer_id: 'bob', amount: 50, payers_data: null },
    { id: 'e3', payer_id: 'carol', amount: 50, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'bob', share: 80 },
    { expense_id: 'e2', member_id: 'carol', share: 50 },
    { expense_id: 'e3', member_id: 'alice', share: 50 },
  ];
  const res = calculateSimplifiedDebts(members, expenses, splits, []);
  assertConservation(res, 'asymmetric circular');
  assert.deepEqual(res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`), ['Bob->Alice:30']);
});

test('Case 6: early settlement followed by late expense only charges the exact delta', () => {
  const members = mkMembers('Alice', 'Bob', 'Carol');
  const expenses = [
    { id: 'e1', payer_id: 'alice', amount: 300, payers_data: null },
    // Late expense added after Bob already paid Alice $100
    { id: 'e2', payer_id: 'carol', amount: 60, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'alice', share: 100 },
    { expense_id: 'e1', member_id: 'bob', share: 100 },
    { expense_id: 'e1', member_id: 'carol', share: 100 },
    { expense_id: 'e2', member_id: 'alice', share: 20 },
    { expense_id: 'e2', member_id: 'bob', share: 20 },
    { expense_id: 'e2', member_id: 'carol', share: 20 },
  ];
  const settlements = [{ from_id: 'bob', to_id: 'alice', amount: 100 }];
  const res = calculateSimplifiedDebts(members, expenses, splits, settlements);
  assertConservation(res, 'early settlement + late expense');
  assert.equal(res.balances.bob.balance, -20);
  assert.equal(res.balances.alice.balance, 80);
  assert.equal(res.balances.carol.balance, -60);
  assert.deepEqual(
    res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Bob->Alice:20', 'Carol->Alice:60']
  );
});

test('Case 7: overpaid debtor (e.g. expense removed after settlement) becomes creditor and gets exact refund', () => {
  const members = mkMembers('Alice', 'Bob');
  const expenses = [{ id: 'e1', payer_id: 'alice', amount: 100, payers_data: null }];
  const splits = [
    { expense_id: 'e1', member_id: 'alice', share: 50 },
    { expense_id: 'e1', member_id: 'bob', share: 50 },
  ];
  // Bob had paid $80 before a $60 expense was deleted
  const settlements = [{ from_id: 'bob', to_id: 'alice', amount: 80 }];
  const res = calculateSimplifiedDebts(members, expenses, splits, settlements);
  assertConservation(res, 'overpaid refund');
  assert.equal(res.balances.bob.balance, 30);
  assert.equal(res.balances.alice.balance, -30);
  assert.deepEqual(res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`), ['Alice->Bob:30']);
});

test('Case 8: multi-payer expense (payers_data) conserves exact balances', () => {
  const members = mkMembers('Alice', 'Bob', 'Carol', 'Dave');
  const expenses = [{
    id: 'e1',
    payer_id: 'alice',
    amount: 200,
    payers_data: JSON.stringify([
      { member_id: 'alice', amount: 120 },
      { member_id: 'bob', amount: 80 },
    ]),
  }];
  const splits = [
    { expense_id: 'e1', member_id: 'alice', share: 50 },
    { expense_id: 'e1', member_id: 'bob', share: 50 },
    { expense_id: 'e1', member_id: 'carol', share: 50 },
    { expense_id: 'e1', member_id: 'dave', share: 50 },
  ];
  const res = calculateSimplifiedDebts(members, expenses, splits, []);
  assertConservation(res, 'multi-payer');
  assert.equal(res.balances.alice.balance, 70);
  assert.equal(res.balances.bob.balance, 30);
  assert.equal(res.balances.carol.balance, -50);
  assert.equal(res.balances.dave.balance, -50);
});

test('Case 9: odd-cent splits ($100/3, $10/7, $1/3) conserve pennies with zero drift', () => {
  const members = mkMembers('M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7');
  const expenses = [
    { id: 'e1', payer_id: 'm1', amount: 100.00, payers_data: null },
    { id: 'e2', payer_id: 'm2', amount: 10.00, payers_data: null },
    { id: 'e3', payer_id: 'm3', amount: 1.00, payers_data: null },
  ];
  const splits = [
    // $100 / 3 = 33.34 + 33.33 + 33.33
    { expense_id: 'e1', member_id: 'm1', share: 33.34 },
    { expense_id: 'e1', member_id: 'm2', share: 33.33 },
    { expense_id: 'e1', member_id: 'm3', share: 33.33 },
    // $10 / 7 = 1.43*6 + 1.42 = 10.00
    { expense_id: 'e2', member_id: 'm1', share: 1.43 },
    { expense_id: 'e2', member_id: 'm2', share: 1.43 },
    { expense_id: 'e2', member_id: 'm3', share: 1.43 },
    { expense_id: 'e2', member_id: 'm4', share: 1.43 },
    { expense_id: 'e2', member_id: 'm5', share: 1.43 },
    { expense_id: 'e2', member_id: 'm6', share: 1.43 },
    { expense_id: 'e2', member_id: 'm7', share: 1.42 },
    // $1 / 3 = 0.34 + 0.33 + 0.33
    { expense_id: 'e3', member_id: 'm4', share: 0.34 },
    { expense_id: 'e3', member_id: 'm5', share: 0.33 },
    { expense_id: 'e3', member_id: 'm6', share: 0.33 },
  ];
  const res = calculateSimplifiedDebts(members, expenses, splits, []);
  assertConservation(res, 'odd-cent splits');
});

test('Case 10: off-graph direct settlement between non-suggested pair still conserves group total', () => {
  // Alice +100, Bob +50, Carol -100, Dave -50. Dave pays Alice $50 directly instead of Bob.
  const members = mkMembers('Alice', 'Bob', 'Carol', 'Dave');
  const expenses = [
    { id: 'e1', payer_id: 'alice', amount: 100, payers_data: null },
    { id: 'e2', payer_id: 'bob', amount: 50, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'carol', share: 100 },
    { expense_id: 'e2', member_id: 'dave', share: 50 },
  ];
  const settlements = [{ from_id: 'dave', to_id: 'alice', amount: 50 }];
  const res = calculateSimplifiedDebts(members, expenses, splits, settlements);
  assertConservation(res, 'off-graph settlement');
  assert.equal(res.balances.dave.balance, 0);
  assert.deepEqual(
    res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Carol->Alice:50', 'Carol->Bob:50']
  );
});

test('Case 11: deterministic tie-breaking produces identical output regardless of input member order', () => {
  const mA = mkMembers('Alice', 'Bob', 'Carol', 'Dave');
  const mB = mkMembers('Dave', 'Carol', 'Bob', 'Alice');
  const expenses = [
    { id: 'e1', payer_id: 'alice', amount: 40, payers_data: null },
    { id: 'e2', payer_id: 'bob', amount: 40, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'carol', share: 40 },
    { expense_id: 'e2', member_id: 'dave', share: 40 },
  ];
  const r1 = calculateSimplifiedDebts(mA, expenses, splits, []);
  const r2 = calculateSimplifiedDebts(mB, expenses, splits, []);
  assertConservation(r1, 'tie-break 1');
  assert.deepEqual(r1.transactions, r2.transactions);
});

test('Case 12: 50-scenario deterministic stress fuzz conserves every cent with zero drift', () => {
  let seed = 42;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0xffffffff; };
  const members = mkMembers('M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8');
  for (let trial = 0; trial < 50; trial++) {
    const expenses = [];
    const splits = [];
    const settlements = [];
    const expCount = 3 + Math.floor(rand() * 10);
    for (let e = 0; e < expCount; e++) {
      const payer = members[Math.floor(rand() * members.length)].id;
      const totalCents = 100 + Math.floor(rand() * 25000);
      const participants = members.filter(() => rand() > 0.35);
      if (participants.length === 0) participants.push(members[0]);
      const base = Math.floor(totalCents / participants.length);
      let rem = totalCents - base * participants.length;
      expenses.push({ id: `e${e}`, payer_id: payer, amount: totalCents / 100, payers_data: null });
      for (const p of participants) {
        const shareCents = base + (rem-- > 0 ? 1 : 0);
        splits.push({ expense_id: `e${e}`, member_id: p.id, share: shareCents / 100 });
      }
    }
    const setCount = Math.floor(rand() * 5);
    for (let s = 0; s < setCount; s++) {
      const from = members[Math.floor(rand() * members.length)].id;
      let to = members[Math.floor(rand() * members.length)].id;
      if (to === from) to = members[(members.findIndex(m => m.id === from) + 1) % members.length].id;
      settlements.push({ from_id: from, to_id: to, amount: Math.round((5 + rand() * 80) * 100) / 100 });
    }
    const res = calculateSimplifiedDebts(members, expenses, splits, settlements);
    assertConservation(res, `fuzz trial ${trial}`);
  }
});

test('Case 13: affinity-guided greedy keeps existing payees stable when a small new expense flips creditor rank', () => {
  // Alice paid $200 hotel (Alice $100, Carol $100) -> Alice +100, Carol -100
  // Bob paid $199 car (Bob $100, Dave $79, Carol $20) -> Bob +99, Dave -79, Carol -20
  const members = mkMembers('Alice', 'Bob', 'Carol', 'Dave');
  const baseExpenses = [
    { id: 'e1', payer_id: 'alice', amount: 200, payers_data: null },
    { id: 'e2', payer_id: 'bob', amount: 199, payers_data: null },
  ];
  const baseSplits = [
    { expense_id: 'e1', member_id: 'alice', share: 100 },
    { expense_id: 'e1', member_id: 'carol', share: 100 },
    { expense_id: 'e2', member_id: 'bob', share: 100 },
    { expense_id: 'e2', member_id: 'dave', share: 79 },
    { expense_id: 'e2', member_id: 'carol', share: 20 },
  ];

  const before = calculateSimplifiedDebts(members, baseExpenses, baseSplits, []);
  assertConservation(before, 'affinity before coffee');
  assert.deepEqual(
    before.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Carol->Alice:100', 'Carol->Bob:20', 'Dave->Bob:79']
  );

  // Bob buys $10 coffee split Bob $5 / Dave $5 -> Bob (+104) overtakes Alice (+100)
  // Affinity-guided greedy MUST keep Carol->Alice:100 and Carol->Bob:20 unchanged!
  const after = calculateSimplifiedDebts(
    members,
    [...baseExpenses, { id: 'e3', payer_id: 'bob', amount: 10, payers_data: null }],
    [
      ...baseSplits,
      { expense_id: 'e3', member_id: 'bob', share: 5 },
      { expense_id: 'e3', member_id: 'dave', share: 5 },
    ],
    []
  );
  assertConservation(after, 'affinity after coffee');
  assert.deepEqual(
    after.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Carol->Alice:100', 'Carol->Bob:20', 'Dave->Bob:84']
  );
});

test('Case 14: Pass 1 exact-match keeps minimal transfer count (2 transfers) and prefers direct affinity on ties', () => {
  // Alice +50, Bob +50, Carol -50, Dave -50 — Carol directly owes Alice $50, Dave directly owes Bob $50
  const members = mkMembers('Alice', 'Bob', 'Carol', 'Dave');
  const expenses = [
    { id: 'e1', payer_id: 'alice', amount: 100, payers_data: null },
    { id: 'e2', payer_id: 'bob', amount: 100, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'alice', share: 50 },
    { expense_id: 'e1', member_id: 'carol', share: 50 },
    { expense_id: 'e2', member_id: 'bob', share: 50 },
    { expense_id: 'e2', member_id: 'dave', share: 50 },
  ];
  const res = calculateSimplifiedDebts(members, expenses, splits, []);
  assertConservation(res, 'pass 1 affinity tie');
  assert.deepEqual(
    res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Carol->Alice:50', 'Dave->Bob:50']
  );

  // Even when both debtors owe both creditors equally ($25 each), Pass 1 still yields 2 minimal transfers (not 4)
  const sharedSplits = [
    { expense_id: 'e1', member_id: 'alice', share: 50 },
    { expense_id: 'e1', member_id: 'carol', share: 25 },
    { expense_id: 'e1', member_id: 'dave', share: 25 },
    { expense_id: 'e2', member_id: 'bob', share: 50 },
    { expense_id: 'e2', member_id: 'carol', share: 25 },
    { expense_id: 'e2', member_id: 'dave', share: 25 },
  ];
  const resShared = calculateSimplifiedDebts(members, expenses, sharedSplits, []);
  assertConservation(resShared, 'shared minimal transfers');
  assert.equal(resShared.transactions.length, 2);
});

test('Case 15: settlements reduce directOwed so paid-off pairs do not retain stale affinity', () => {
  // Alice owed Bob $500 (Airbnb) and Carol $100 (Dinner). Alice already paid Bob $500.
  // Later Bob pays $100 for Dave. Alice should still pay Carol $100 and Dave should pay Bob $100.
  const members = mkMembers('Alice', 'Bob', 'Carol', 'Dave');
  const expenses = [
    { id: 'e1', payer_id: 'bob', amount: 500, payers_data: null },
    { id: 'e2', payer_id: 'carol', amount: 100, payers_data: null },
    { id: 'e3', payer_id: 'bob', amount: 100, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'alice', share: 500 },
    { expense_id: 'e2', member_id: 'alice', share: 100 },
    { expense_id: 'e3', member_id: 'dave', share: 100 },
  ];
  const settlements = [{ from_id: 'alice', to_id: 'bob', amount: 500 }];
  const res = calculateSimplifiedDebts(members, expenses, splits, settlements);
  assertConservation(res, 'stale affinity after settlement');
  assert.deepEqual(
    res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Alice->Carol:100', 'Dave->Bob:100']
  );
});

test('Case 16: global highest-affinity pair first avoids debtor rank-flip cascades', () => {
  // Bob paid $300 for Carol (directOwed Carol->Bob = 300)
  // Alice paid $200 for Dave (directOwed Dave->Alice = 200)
  // Bob paid $80 for Dave (directOwed Dave->Bob = 80)
  // Dave owes $280 total, Carol owes $300 total -> Carol->Bob $300, Dave->Alice $200, Dave->Bob $80.
  // Now Carol pays $40 for Eve (Carol drops to -$260, below Dave's -$280):
  // Global highest-affinity pair (Carol->Bob $300) still matches first so Dave->Alice $200 stays untouched!
  const members = mkMembers('Alice', 'Bob', 'Carol', 'Dave', 'Eve');
  const expenses = [
    { id: 'e1', payer_id: 'bob', amount: 300, payers_data: null },
    { id: 'e2', payer_id: 'alice', amount: 200, payers_data: null },
    { id: 'e3', payer_id: 'bob', amount: 80, payers_data: null },
    { id: 'e4', payer_id: 'carol', amount: 40, payers_data: null },
  ];
  const splits = [
    { expense_id: 'e1', member_id: 'carol', share: 300 },
    { expense_id: 'e2', member_id: 'dave', share: 200 },
    { expense_id: 'e3', member_id: 'dave', share: 80 },
    { expense_id: 'e4', member_id: 'eve', share: 40 },
  ];
  const res = calculateSimplifiedDebts(members, expenses, splits, []);
  assertConservation(res, 'debtor rank-flip stability');
  assert.deepEqual(
    res.transactions.map(t => `${t.from.name}->${t.to.name}:${t.amount}`).sort(),
    ['Carol->Bob:260', 'Dave->Alice:200', 'Dave->Bob:80', 'Eve->Bob:40']
  );
});
