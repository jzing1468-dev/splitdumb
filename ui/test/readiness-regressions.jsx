// Browser regressions for settlement readiness indicator, household auto-coverage,
// already-done expense confirmation (Quick Add + AddExpense), and Settle tab bug fixes.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Group from '../../client/src/pages/Group';
import { computeSettlementReadiness, I18nProvider } from '../src/index';
import '../src/styles.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const host = document.getElementById('test-root');
const originalFetch = window.fetch;
const results = [];
const assert = (ok, message) => { if (!ok) throw new Error(message); };

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

const findBtn = (text) => [...host.querySelectorAll('button')].find(b => b.getClientRects().length && (b.textContent.trim() === text || b.getAttribute('aria-label') === text));
const clickEl = async (el) => {
  assert(el, 'Missing element to click');
  await act(async () => { el.click(); });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
};
const setInputValue = async (el, value) => {
  assert(el, 'Missing input');
  await act(async () => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

let root;
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: error.message });
  } finally {
    if (root) {
      await act(async () => { root.unmount(); });
      root = null;
    }
    window.fetch = originalFetch;
    localStorage.removeItem('splitdumb_actors');
    localStorage.removeItem('splitdumb_groups');
  }
}

// ── 1. Pure computeSettlementReadiness tests ──

await test('computeSettlementReadiness handles empty, collecting, ready, updated, and settled phases', async () => {
  const members = [
    { id: 'a', name: 'Alice', expenses_done_at: null },
    { id: 'b', name: 'Bob', expenses_done_at: null },
  ];

  // Empty
  const empty = computeSettlementReadiness({ members, expenses: [], settlements: [], transactions: [] });
  assert(empty.phase === 'empty', `Expected empty, got ${empty.phase}`);

  // Collecting
  const exp = [{ id: 'e1', payer_id: 'a', amount: 100, created_at: '2026-12-28T10:00:00.000Z' }];
  const tx = [{ from: { id: 'b', name: 'Bob' }, to: { id: 'a', name: 'Alice' }, amount: 50 }];
  const collecting = computeSettlementReadiness({
    members: [{ ...members[0], expenses_done_at: '2026-12-28T10:05:00.000Z' }, members[1]],
    expenses: exp,
    settlements: [],
    transactions: tx,
    expensesUpdatedAt: '2026-12-28T10:00:00.000Z',
  });
  assert(collecting.phase === 'collecting', `Expected collecting, got ${collecting.phase}`);
  assert(collecting.confirmedMembers.length === 1 && collecting.unconfirmedMembers.length === 1, 'Expected 1/2 done');

  // Ready
  const ready = computeSettlementReadiness({
    members: [
      { ...members[0], expenses_done_at: '2026-12-28T10:05:00.000Z' },
      { ...members[1], expenses_done_at: '2026-12-28T10:10:00.000Z' },
    ],
    expenses: exp,
    settlements: [],
    transactions: tx,
    expensesUpdatedAt: '2026-12-28T10:00:00.000Z',
  });
  assert(ready.phase === 'ready', `Expected ready, got ${ready.phase}`);
  assert(ready.allConfirmed && !ready.hasNewExpenseAlert, 'Expected allConfirmed without alert');

  // Post-ready update
  const readyUpdated = computeSettlementReadiness({
    members: [
      { ...members[0], expenses_done_at: '2026-12-28T10:05:00.000Z' },
      { ...members[1], expenses_done_at: '2026-12-28T10:10:00.000Z' },
    ],
    expenses: exp,
    settlements: [],
    transactions: tx,
    expensesUpdatedAt: '2026-12-28T10:20:00.000Z',
  });
  assert(readyUpdated.phase === 'ready_updated', `Expected ready_updated, got ${readyUpdated.phase}`);
  assert(readyUpdated.changedAfterAllConfirmed && readyUpdated.hasNewExpenseAlert, 'Expected post-ready alert');

  // Post-settlement update while still collecting
  const collectingUpdated = computeSettlementReadiness({
    members: [{ ...members[0], expenses_done_at: '2026-12-28T10:05:00.000Z' }, members[1]],
    expenses: exp,
    settlements: [{ id: 's1', status: 'pending', created_at: '2026-12-28T10:15:00.000Z' }],
    transactions: tx,
    expensesUpdatedAt: '2026-12-28T10:20:00.000Z',
  });
  assert(collectingUpdated.phase === 'collecting_updated', `Expected collecting_updated, got ${collectingUpdated.phase}`);
  assert(collectingUpdated.changedAfterSettlement && collectingUpdated.hasNewExpenseAlert, 'Expected post-settlement alert');

  // Settled overrides alerts
  const settled = computeSettlementReadiness({
    members,
    expenses: exp,
    settlements: [{ id: 's1', status: 'confirmed', created_at: '2026-12-28T10:15:00.000Z' }],
    transactions: [],
    expensesUpdatedAt: '2026-12-28T10:20:00.000Z',
  });
  assert(settled.phase === 'settled' && settled.allSettled && !settled.hasNewExpenseAlert, `Expected settled, got ${settled.phase}`);
});

await test('computeSettlementReadiness auto-covers dependents unless they paid an expense', async () => {
  const members = [
    { id: 'dad', name: 'Dad', expenses_done_at: '2026-12-28T10:05:00.000Z' },
    { id: 'kid', name: 'Kid', expenses_done_at: null },
    { id: 'mom', name: 'Mom', expenses_done_at: null },
  ];
  const subgroups = [
    { id: 'sg1', label: 'Family', member_ids: ['dad', 'kid', 'mom'], head_ids: ['dad'] },
  ];
  // Kid did NOT pay -> auto-covered; Mom DID pay -> tracked separately
  const expenses = [
    { id: 'e1', payer_id: 'dad', amount: 100, created_at: '2026-12-28T10:00:00.000Z' },
    { id: 'e2', payer_id: 'mom', amount: 30, created_at: '2026-12-28T10:01:00.000Z' },
  ];
  const r = computeSettlementReadiness({
    members,
    subgroups,
    expenses,
    settlements: [],
    transactions: [{ from: { id: 'mom', name: 'Mom' }, to: { id: 'dad', name: 'Dad' }, amount: 20 }],
    expensesUpdatedAt: '2026-12-28T10:01:00.000Z',
  });
  assert(r.trackedMembers.map(m => m.id).join(',') === 'dad,mom', 'Expected dad and mom tracked');
  assert(r.coveredDependents.length === 1 && r.coveredDependents[0].member.id === 'kid', 'Expected kid auto-covered');
  assert(r.coveredDependents[0].headDone === true, 'Expected kid headDone true');
  assert(r.unconfirmedMembers.length === 1 && r.unconfirmedMembers[0].id === 'mom', 'Expected only mom unconfirmed');
});

// ── 2. Real Group + GroupPage integration tests ──

function makeMockServer(initialState) {
  const state = structuredClone(initialState);
  const requests = [];
  window.fetch = async (url, options = {}) => {
    const pathname = new URL(url, location.origin).pathname;
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ method, pathname, body, headers: options.headers || {} });

    if (pathname.endsWith('/auth/me')) return jsonResponse({ role: 'member' });
    if (pathname.includes('/audit')) return jsonResponse(state.audit || []);
    if (pathname.endsWith('/info')) return jsonResponse({ stay: null, travel_plans: [], lists: [], counts: { notes: 0, stay: 0, travel_plans: 0, lists: 0 } });
    if (pathname.endsWith(`/groups/${state.code}`) && method === 'GET') {
      return jsonResponse({
        code: state.code,
        name: state.name,
        default_lang: 'en',
        base_currency: state.base_currency || 'USD',
        currency_mode: 'fixed',
        expenses_updated_at: state.expenses_updated_at,
        members: state.members,
        subgroups: state.subgroups || [],
        expenses: state.expenses,
        settlements: state.settlements || [],
        notes: [],
        balances: state.balances || {},
        simplifiedDebts: state.simplifiedDebts || [],
      });
    }
    const doneMatch = pathname.match(/\/members\/([^/]+)\/expenses-done$/);
    if (doneMatch && method === 'PATCH') {
      const m = state.members.find(x => x.id === doneMatch[1]);
      if (!m) return jsonResponse({ error: 'Not found' }, 404);
      m.expenses_done_at = body.done ? new Date(Date.now() + 5000).toISOString() : null;
      return jsonResponse(m);
    }
    if (pathname.endsWith(`/groups/${state.code}/expenses`) && method === 'POST') {
      const nowIso = new Date().toISOString();
      const exp = { id: `e-${state.expenses.length + 1}`, ...body, created_at: nowIso, splits: [] };
      state.expenses.unshift(exp);
      state.expenses_updated_at = nowIso;
      if (body.clear_actor_done) {
        const actorId = options.headers?.['X-Member-Id'] || options.headers?.['x-member-id'];
        const m = state.members.find(x => x.id === actorId);
        if (m) m.expenses_done_at = null;
      }
      return jsonResponse(exp, 201);
    }
    throw new Error(`Unexpected request: ${method} ${pathname}`);
  };
  return { state, requests };
}

async function mountGroup(code, actor) {
  localStorage.setItem('splitdumb_actors', JSON.stringify({ [code]: actor }));
  root = createRoot(host);
  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <MemoryRouter initialEntries={[`/splitdumb/group/${code}`]}>
          <Routes>
            <Route path="/splitdumb/group/:code" element={<Group />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    );
  });
}

await test('empty group hides readiness bar, shows No expenses yet in Settle tab, and fetches /audit when opening Settle', async () => {
  const alice = { id: 'alice', name: 'Alice', color: '#dd6600', expenses_done_at: null };
  const mock = makeMockServer({
    code: 'EMPTY1',
    name: 'Empty Trip',
    expenses_updated_at: null,
    members: [alice],
    expenses: [],
    settlements: [],
    simplifiedDebts: [],
  });
  await mountGroup('EMPTY1', alice);
  assert(!host.querySelector('[data-testid="settlement-readiness-bar"]'), 'Readiness bar must be hidden on empty group');
  assert(mock.requests.filter(r => r.pathname.includes('/audit')).length === 0, 'Audit should not fetch before Settle or History');

  await clickEl(findBtn('Settle'));
  assert(host.querySelector('[data-testid="settle-empty-state"]'), 'Expected settle-empty-state');
  assert(host.textContent.includes('No expenses yet'), 'Expected No expenses yet copy');
  assert(!host.textContent.includes('All settled!'), 'Must not show All settled! on empty group');
  assert(mock.requests.some(r => r.pathname.includes('/audit')), 'Opening Settle tab should fetch /audit');
});

await test('toggling Done adding collapses adaptive pill, opens lightweight modal, checks off members & dependents', async () => {
  const alice = { id: 'alice', name: 'Alice', color: '#dd6600', expenses_done_at: null };
  const bob = { id: 'bob', name: 'Bob', color: '#0075de', expenses_done_at: null };
  const kid = { id: 'kid', name: 'Kid', color: '#1aae39', expenses_done_at: null };
  const mock = makeMockServer({
    code: 'RDY001',
    name: 'Lake Trip',
    expenses_updated_at: '2026-12-28T10:00:00.000Z',
    members: [alice, bob, kid],
    subgroups: [{ id: 'sg1', label: 'Family', member_ids: ['alice', 'kid'], head_ids: ['alice'] }],
    expenses: [{ id: 'e1', description: 'Cabin', payer_id: 'alice', payer_name: 'Alice', amount: 200, split_type: 'equal', date: '2026-12-28', created_at: '2026-12-28T10:00:00.000Z', splits: [{ member_id: 'alice', share: 100 }, { member_id: 'bob', share: 100 }] }],
    balances: { alice: { balance: 100 }, bob: { balance: -100 }, kid: { balance: 0 } },
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'alice', name: 'Alice' }, amount: 100 }],
  });
  await mountGroup('RDY001', alice);

  const chip = host.querySelector('[data-testid="readiness-status-btn"]');
  assert(chip, 'Expected readiness chip');
  assert(chip.textContent.includes('0/2 finished adding'), `Expected 0/2 finished adding, got ${chip.textContent}`);
  assert(chip.querySelector('svg circle'), 'Expected SVG progress ring inside collecting chip');
  assert(host.querySelector('[data-testid="actor-done-toggle"]'), 'Expected adaptive Done adding button before confirm');

  // Alice taps adaptive Done adding -> updates chip AND hides header button
  await clickEl(host.querySelector('[data-testid="actor-done-toggle"]'));
  assert(mock.requests.some(r => r.method === 'PATCH' && r.pathname.endsWith('/members/alice/expenses-done') && r.body.done === true), 'Expected PATCH alice done=true');
  assert(host.querySelector('[data-testid="readiness-status-btn"]').textContent.includes('1/2 finished adding'), 'Expected 1/2 finished adding');
  assert(!host.querySelector('[data-testid="actor-done-toggle"]'), 'Adaptive Done adding button should hide once Alice confirms');

  // Open lightweight modal, verify Last expense, pinned toggle, Kid dependent row, check off Bob
  await clickEl(host.querySelector('[data-testid="readiness-status-btn"]'));
  const modal = host.querySelector('[data-testid="readiness-modal"]');
  assert(modal, 'Expected lightweight readiness modal');
  assert(modal.textContent.includes('Last expense'), 'Expected Last expense inside modal');
  assert(modal.querySelector('[data-testid="modal-actor-done-toggle"]'), 'Expected pinned personal toggle inside modal');
  assert(modal.textContent.includes('Follows Alice'), 'Expected Kid dependent row');

  // Pinned toggle inside modal can uncheck Alice and bring adaptive button back
  await clickEl(modal.querySelector('[data-testid="modal-actor-done-toggle"]'));
  assert(mock.requests.some(r => r.method === 'PATCH' && r.pathname.endsWith('/members/alice/expenses-done') && r.body.done === false), 'Expected PATCH alice done=false');
  assert(host.querySelector('[data-testid="actor-done-toggle"]'), 'Adaptive button should reappear after unchecking Alice');

  // Re-confirm Alice and check off Bob -> Ready to settle
  await clickEl(host.querySelector('[data-testid="readiness-modal"] [data-testid="modal-actor-done-toggle"]'));
  await clickEl(host.querySelector('[data-testid="readiness-toggle-bob"]'));
  assert(mock.requests.some(r => r.method === 'PATCH' && r.pathname.endsWith('/members/bob/expenses-done') && r.body.done === true), 'Expected PATCH bob done=true');
  const finalChip = host.querySelector('[data-testid="readiness-status-btn"]');
  assert(finalChip.textContent.includes('Ready to settle'), `Expected Ready to settle, got ${finalChip.textContent}`);
  assert(finalChip.classList.contains('is-ready'), 'Expected green is-ready class');
});

await test('covered dependent whose head confirmed does not see adaptive Done adding button', async () => {
  const dad = { id: 'dad', name: 'Dad', color: '#dd6600', expenses_done_at: '2026-12-28T10:05:00.000Z' };
  const bob = { id: 'bob', name: 'Bob', color: '#0075de', expenses_done_at: null };
  const kid = { id: 'kid', name: 'Kid', color: '#1aae39', expenses_done_at: null };
  makeMockServer({
    code: 'DEP001',
    name: 'Family Trip',
    expenses_updated_at: '2026-12-28T10:00:00.000Z',
    members: [dad, bob, kid],
    subgroups: [{ id: 'sg1', label: 'Family', member_ids: ['dad', 'kid'], head_ids: ['dad'] }],
    expenses: [{ id: 'e1', description: 'Cabin', payer_id: 'dad', payer_name: 'Dad', amount: 200, split_type: 'equal', date: '2026-12-28', created_at: '2026-12-28T10:00:00.000Z', splits: [] }],
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'dad', name: 'Dad' }, amount: 100 }],
  });
  await mountGroup('DEP001', kid);
  assert(!host.querySelector('[data-testid="actor-done-toggle"]'), 'Covered dependent whose head confirmed should not see adaptive Done adding button');
  assert(host.querySelector('[data-testid="readiness-status-btn"]').textContent.includes('1/2 finished adding'), 'Expected 1/2 finished adding');
});

await test('Quick Add and AddExpense prompt when actor is already marked done and support Cancel/Keep/Uncheck', async () => {
  const doneAt = new Date(Date.now() - 60_000).toISOString();
  const alice = { id: 'alice', name: 'Alice', color: '#dd6600', expenses_done_at: doneAt };
  const bob = { id: 'bob', name: 'Bob', color: '#0075de', expenses_done_at: doneAt };
  const mock = makeMockServer({
    code: 'PRMT01',
    name: 'Prompt Trip',
    expenses_updated_at: new Date(Date.now() - 120_000).toISOString(),
    members: [alice, bob],
    expenses: [{ id: 'e1', description: 'Lunch', payer_id: 'alice', payer_name: 'Alice', amount: 40, split_type: 'equal', date: '2026-12-28', created_at: new Date(Date.now() - 120_000).toISOString(), splits: [] }],
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'alice', name: 'Alice' }, amount: 20 }],
  });
  await mountGroup('PRMT01', alice);

  // Quick Add -> Cancel aborts without POST
  await setInputValue(host.querySelector('.shell-qa-input'), 'Ice');
  await setInputValue(host.querySelector('.shell-qa-amt'), '10');
  await clickEl(findBtn('+ Add'));
  let dlg = host.querySelector('[data-testid="already-done-expense-dialog"]');
  assert(dlg, 'Expected confirmation dialog for Quick Add');
  await clickEl(findBtn('Cancel'));
  assert(!host.querySelector('[data-testid="already-done-expense-dialog"]'), 'Dialog should close');
  assert(mock.requests.filter(r => r.method === 'POST' && r.pathname.endsWith('/expenses')).length === 0, 'Cancel must not POST');

  // Quick Add -> Keep saves without clear_actor_done
  await clickEl(findBtn('+ Add'));
  await clickEl(findBtn("Keep 'Done adding' & save"));
  let postReqs = mock.requests.filter(r => r.method === 'POST' && r.pathname.endsWith('/expenses'));
  assert(postReqs.length === 1 && !postReqs[0].body.clear_actor_done, 'Keep must not pass clear_actor_done');

  // AddExpense modal -> clicking inner backdrop closes only confirmation dialog (preserves unsaved form)
  await clickEl(findBtn('+ Add expense'));
  await setInputValue(host.querySelector('.modal input[placeholder*="Airbnb"]'), 'Tolls');
  await setInputValue(host.querySelector('#expense-amount-input'), '15');
  await clickEl(findBtn('Save Expense'));
  dlg = host.querySelector('[data-testid="already-done-expense-dialog"]');
  assert(dlg, 'Expected confirmation dialog for AddExpense');
  await clickEl(dlg.parentElement);
  assert(!host.querySelector('[data-testid="already-done-expense-dialog"]'), 'Inner backdrop should close confirmation dialog');
  assert(host.querySelector('#expense-amount-input')?.value === '15', 'Outer AddExpense modal and draft must stay intact');

  // AddExpense modal -> Uncheck sends clear_actor_done: true
  await clickEl(findBtn('Save Expense'));
  dlg = host.querySelector('[data-testid="already-done-expense-dialog"]');
  assert(dlg, 'Expected confirmation dialog for AddExpense retry');
  await clickEl(findBtn("Uncheck 'Done adding' & save"));
  postReqs = mock.requests.filter(r => r.method === 'POST' && r.pathname.endsWith('/expenses'));
  assert(postReqs.length === 2 && postReqs[1].body.clear_actor_done === true, 'Uncheck must pass clear_actor_done: true');
  assert(mock.state.members.find(m => m.id === 'alice').expenses_done_at === null, 'Alice flag should now be cleared');
});

await test('Mark up to date clears Expense updated warning and All settled shows settled chip', async () => {
  const alice = { id: 'alice', name: 'Alice', color: '#dd6600', expenses_done_at: '2026-12-28T10:05:00.000Z' };
  const bob = { id: 'bob', name: 'Bob', color: '#0075de', expenses_done_at: '2026-12-28T10:06:00.000Z' };
  const mock = makeMockServer({
    code: 'UPD001',
    name: 'Drift Trip',
    expenses_updated_at: '2026-12-28T10:15:00.000Z',
    members: [alice, bob],
    expenses: [{ id: 'e1', description: 'Late toll', payer_id: 'alice', payer_name: 'Alice', amount: 25, split_type: 'equal', date: '2026-12-28', created_at: '2026-12-28T10:15:00.000Z', splits: [] }],
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'alice', name: 'Alice' }, amount: 12.5 }],
  });
  await mountGroup('UPD001', alice);
  assert(host.querySelector('[data-testid="readiness-status-btn"]').textContent.includes('Expense updated'), 'Expected Expense updated warning');
  await clickEl(host.querySelector('[data-testid="readiness-status-btn"]'));
  const markBtn = host.querySelector('[data-testid="readiness-mark-up-to-date"]');
  assert(markBtn, 'Expected Mark up to date button');
  await clickEl(markBtn);
  assert(mock.requests.some(r => r.method === 'PATCH' && r.pathname.endsWith('/members/alice/expenses-done') && r.body.done === true), 'Expected refresh PATCH');
  assert(host.querySelector('[data-testid="readiness-status-btn"]').textContent.includes('Ready to settle'), 'Expected warning cleared to Ready to settle');

  // Mount settled group
  await act(async () => { root.unmount(); root = null; });
  makeMockServer({
    code: 'SET001',
    name: 'Done Trip',
    expenses_updated_at: '2026-12-28T10:00:00.000Z',
    members: [alice, bob],
    expenses: [{ id: 'e1', description: 'Dinner', payer_id: 'alice', payer_name: 'Alice', amount: 50, split_type: 'equal', date: '2026-12-28', created_at: '2026-12-28T10:00:00.000Z', splits: [] }],
    settlements: [{ id: 's1', status: 'confirmed', from_id: 'bob', to_id: 'alice', amount: 25, created_at: '2026-12-28T10:05:00.000Z' }],
    simplifiedDebts: [],
  });
  await mountGroup('SET001', alice);
  const settledChip = host.querySelector('[data-testid="readiness-status-btn"]');
  assert(settledChip && settledChip.textContent.includes('All settled'), 'Expected All settled chip');
  assert(settledChip.classList.contains('is-settled'), 'Expected is-settled class');
  assert(!host.querySelector('[data-testid="actor-done-toggle"]'), 'No Done adding button when settled');
});

await test('balance header applies has-capsule state and adaptive length tiers without scientific notation', async () => {
  const alice = { id: 'alice', name: 'Alice', color: '#dd6600', expenses_done_at: null };
  const bob = { id: 'bob', name: 'Bob', color: '#0075de', expenses_done_at: null };
  const baseExpense = (amount) => ({
    id: 'e1',
    description: 'Stay',
    payer_id: 'alice',
    payer_name: 'Alice',
    amount,
    split_type: 'equal',
    date: '2026-12-28',
    created_at: '2026-12-28T10:00:00.000Z',
    splits: [{ member_id: 'alice', share: amount / 2 }, { member_id: 'bob', share: amount / 2 }],
  });

  // Normal balance (+$100.00, 8 chars): no size tier; has-capsule toggles cleanly
  makeMockServer({
    code: 'BAL001',
    name: 'Normal Trip',
    expenses_updated_at: '2026-12-28T10:00:00.000Z',
    members: [alice, bob],
    expenses: [baseExpense(200)],
    balances: { alice: { balance: 100 }, bob: { balance: -100 } },
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'alice', name: 'Alice' }, amount: 100 }],
  });
  await mountGroup('BAL001', alice);
  let top = host.querySelector('.shell-balance-top');
  let amt = host.querySelector('.shell-balance-amt');
  assert(top && top.classList.contains('has-capsule'), 'Expected has-capsule before actor confirms');
  assert(amt && amt.textContent === '+$100.00', `Expected +$100.00, got ${amt?.textContent}`);
  assert(!amt.classList.contains('is-md') && !amt.classList.contains('is-sm') && !amt.classList.contains('is-xs'), 'Normal 8-char balance should not get a size tier');

  await clickEl(host.querySelector('[data-testid="actor-done-toggle"]'));
  top = host.querySelector('.shell-balance-top');
  assert(top && !top.classList.contains('has-capsule'), 'Expected has-capsule removed after actor confirms');
  assert(host.querySelector('.shell-settle-solo'), 'Expected standalone Settle Up button after confirm');

  // Large USD balance (+$1240.50, 9 chars): applies is-md
  await act(async () => { root.unmount(); root = null; });
  makeMockServer({
    code: 'BAL002',
    name: 'Large USD Trip',
    expenses_updated_at: '2026-12-28T10:00:00.000Z',
    members: [alice, bob],
    expenses: [baseExpense(2481)],
    balances: { alice: { balance: 1240.5 }, bob: { balance: -1240.5 } },
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'alice', name: 'Alice' }, amount: 1240.5 }],
  });
  await mountGroup('BAL002', alice);
  amt = host.querySelector('.shell-balance-amt');
  assert(amt && amt.textContent === '+$1240.50', `Expected +$1240.50, got ${amt?.textContent}`);
  assert(amt.classList.contains('is-md'), 'Expected is-md for 9-char balance');

  // High-nominal VND balance (+₫1250000000, 12 chars): applies is-sm without scientific notation
  await act(async () => { root.unmount(); root = null; });
  makeMockServer({
    code: 'BAL003',
    name: 'Vietnam Trip',
    base_currency: 'VND',
    expenses_updated_at: '2026-12-28T10:00:00.000Z',
    members: [alice, bob],
    expenses: [baseExpense(2500000000)],
    balances: { alice: { balance: 1250000000 }, bob: { balance: -1250000000 } },
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'alice', name: 'Alice' }, amount: 1250000000 }],
  });
  await mountGroup('BAL003', alice);
  amt = host.querySelector('.shell-balance-amt');
  assert(amt && amt.textContent === '+₫1250000000', `Expected +₫1250000000, got ${amt?.textContent}`);
  assert(!/e[+-]/i.test(amt.textContent), 'Balance must never use scientific notation');
  assert(amt.classList.contains('is-sm'), 'Expected is-sm for 12-char VND balance');

  // Extreme 16+ char balance applies is-xs
  await act(async () => { root.unmount(); root = null; });
  makeMockServer({
    code: 'BAL004',
    name: 'Huge VND Trip',
    base_currency: 'VND',
    expenses_updated_at: '2026-12-28T10:00:00.000Z',
    members: [alice, bob],
    expenses: [baseExpense(250000000000000)],
    balances: { alice: { balance: 125000000000000 }, bob: { balance: -125000000000000 } },
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'alice', name: 'Alice' }, amount: 125000000000000 }],
  });
  await mountGroup('BAL004', alice);
  amt = host.querySelector('.shell-balance-amt');
  assert(amt && amt.textContent.length >= 16 && amt.classList.contains('is-xs'), `Expected is-xs for ${amt?.textContent}`);
});

await test('QA regressions: symmetric $0 stays collecting, post-settlement and dependent Mark up to date clear alert', async () => {
  // Symmetric $0 net balance with 0 settlements and 0 confirmed stays collecting
  const a0 = { id: 'a0', name: 'Alice', color: '#dd6600', expenses_done_at: null };
  const b0 = { id: 'b0', name: 'Bob', color: '#0075de', expenses_done_at: null };
  const sym = computeSettlementReadiness({
    members: [a0, b0],
    expenses: [
      { id: 'e1', payer_id: 'a0', amount: 50, created_at: '2026-12-28T10:00:00.000Z' },
      { id: 'e2', payer_id: 'b0', amount: 50, created_at: '2026-12-28T10:01:00.000Z' },
    ],
    settlements: [],
    transactions: [],
    expensesUpdatedAt: '2026-12-28T10:01:00.000Z',
  });
  assert(sym.phase === 'collecting' && !sym.allSettled, `Expected symmetric $0 unconfirmed to stay collecting, got ${sym.phase}`);

  // Multi-head subgroup reports only confirmedHeadNames
  const dad = { id: 'dad', name: 'Dad', color: '#dd6600', expenses_done_at: '2026-12-28T10:05:00.000Z' };
  const mom = { id: 'mom', name: 'Mom', color: '#0075de', expenses_done_at: null };
  const kid = { id: 'kid', name: 'Kid', color: '#1aae39', expenses_done_at: null };
  const multiHead = computeSettlementReadiness({
    members: [dad, mom, kid],
    subgroups: [{ id: 'sg1', label: 'Family', member_ids: ['dad', 'mom', 'kid'], head_ids: ['dad', 'mom'] }],
    expenses: [{ id: 'e1', payer_id: 'dad', amount: 100, created_at: '2026-12-28T10:00:00.000Z' }],
    settlements: [],
    transactions: [{ from: { id: 'mom', name: 'Mom' }, to: { id: 'dad', name: 'Dad' }, amount: 50 }],
    expensesUpdatedAt: '2026-12-28T10:00:00.000Z',
  });
  assert(multiHead.coveredDependents[0].confirmedHeadNames === 'Dad', `Expected confirmedHeadNames Dad, got ${multiHead.coveredDependents[0].confirmedHeadNames}`);

  // Post-settlement expense drift acknowledged via Mark up to date clears alert even as covered dependent
  const bobDone = { id: 'bob', name: 'Bob', color: '#0075de', expenses_done_at: '2026-12-28T10:06:00.000Z' };
  const mock = makeMockServer({
    code: 'PST001',
    name: 'Post Settlement Drift',
    expenses_updated_at: '2026-12-28T10:20:00.000Z',
    members: [dad, bobDone, kid],
    subgroups: [{ id: 'sg1', label: 'Family', member_ids: ['dad', 'kid'], head_ids: ['dad'] }],
    expenses: [{ id: 'e1', description: 'Late cab', payer_id: 'dad', payer_name: 'Dad', amount: 30, split_type: 'equal', date: '2026-12-28', created_at: '2026-12-28T10:20:00.000Z', splits: [] }],
    settlements: [{ id: 's1', status: 'pending', from_id: 'bob', to_id: 'dad', amount: 15, created_at: '2026-12-28T10:15:00.000Z' }],
    simplifiedDebts: [{ from: { id: 'bob', name: 'Bob' }, to: { id: 'dad', name: 'Dad' }, amount: 15 }],
  });
  await mountGroup('PST001', kid);
  assert(host.querySelector('[data-testid="readiness-status-btn"]').textContent.includes('Expense updated'), 'Expected Expense updated alert');
  await clickEl(host.querySelector('[data-testid="readiness-status-btn"]'));
  await clickEl(host.querySelector('[data-testid="readiness-mark-up-to-date"]'));
  assert(mock.requests.some(r => r.method === 'PATCH' && r.pathname.endsWith('/members/dad/expenses-done') && r.body.done === true), 'Covered dependent Mark up to date should refresh head Dad');
  assert(host.querySelector('[data-testid="readiness-status-btn"]').textContent.includes('Ready to settle'), 'Expected post-settlement alert cleared after Mark up to date');
});

window.readinessRegressionResults = results;
document.getElementById('results').textContent = JSON.stringify(results, null, 2);
document.title = results.every(r => r.passed) ? 'PASS readiness regressions' : 'FAIL readiness regressions';
