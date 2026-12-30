// Browser regressions for Wave 3 (large-group scaling, MoneyFlowAudit, itemized shared pre-tax).
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider, IdentityPicker, GroupPage, AddExpense, AddSettlement } from '../src/index';
import MoneyFlowAudit from '../src/MoneyFlowAudit';
import '../src/styles.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const host = document.getElementById('test-root');
const results = [];
const assert = (ok, message) => { if (!ok) throw new Error(message); };

const setInputValue = async (el, value) => {
  assert(el, 'Missing input');
  await act(async () => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
};
const clickEl = async (el) => {
  assert(el, 'Missing element to click');
  await act(async () => { el.click(); });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
};
const visibleBtn = (text, scope = host) =>
  [...scope.querySelectorAll('button')].find(b => b.getClientRects().length > 0 && (b.textContent.trim() === text || b.getAttribute('aria-label') === text));

let root;
async function mount(node) {
  root = createRoot(host);
  await act(async () => { root.render(node); });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
}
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
    host.innerHTML = '';
    localStorage.clear();
  }
}

const makeMembers = (count) => Array.from({ length: count }, (_, i) => ({
  id: `m${i}`,
  name: `Member ${String(i + 1).padStart(2, '0')}`,
  color: i % 2 === 0 ? '#4f46e5' : '#059669',
  venmo_link: i % 3 === 0 ? `https://venmo.com/u/m${i}` : '',
  zelle_handle: '',
  expenses_done_at: null,
}));

// 1. IdentityPicker scales with 20 members
await test('IdentityPicker with 20 members filters live and offers Join as new for unmatched query', async () => {
  const members = makeMembers(20);
  let picked = null;
  await mount(
    <I18nProvider initialLang="en">
      <IdentityPicker
        members={members}
        title="Big Trip"
        onReady={(m) => { picked = m; }}
        onAddMember={async (name) => ({ id: 'new', name, color: '#000' })}
      />
    </I18nProvider>
  );

  const search = host.querySelector('input[type="search"]');
  assert(search, 'Expected search input for 20 members');
  await setInputValue(search, 'Member 19');
  const btns = [...host.querySelectorAll('.identity-member-btn')];
  assert(btns.length === 1 && btns[0].textContent.includes('Member 19'), `Expected single Member 19 match, got ${btns.length}`);

  await setInputValue(search, 'ZzzNewPerson');
  assert(host.textContent.includes('No matching members'), 'Expected No matching members empty state');
  const joinBtn = [...host.querySelectorAll('button')].find(b => b.textContent.includes('Join as ZzzNewPerson'));
  assert(joinBtn, 'Expected Join as ZzzNewPerson button prefilled from unmatched search');

  await setInputValue(search, 'Member 05');
  const m5 = host.querySelector('.identity-member-btn');
  await clickEl(m5);
  assert(picked?.id === 'm4', `Expected Member 05 (m4) picked, got ${picked?.id}`);
});

// 2. Quick Add with 20 members truncates summary, clears with None, and filters chips
await test('Quick Add with 20 members truncates summary past 3 names, clears on None, and filters chips', async () => {
  const members = makeMembers(20);
  const balances = Object.fromEntries(members.map(m => [m.id, { name: m.name, balance: 0 }]));
  await mount(
    <I18nProvider initialLang="en">
      <GroupPage
        group={{ code: 'BIG', name: 'Big Trip', base_currency: 'USD', currency_mode: 'fixed' }}
        members={members}
        expenses={[]}
        settlements={[]}
        balances={balances}
        debts={[]}
        actor={members[0]}
        features={{ auditLog: false }}
        adapter={{ addExpense: async () => ({ id: 'e1' }) }}
        onRefresh={() => {}}
        onBack={() => {}}
      />
    </I18nProvider>
  );

  const desc = host.querySelector('input[placeholder*="Quick add"]');
  assert(desc, 'Missing quick add input');
  await setInputValue(desc, 'Dinner');

  const noneBtn = visibleBtn('None');
  assert(noneBtn, 'Missing None button in Quick Add');
  await clickEl(noneBtn);
  assert(host.textContent.includes('No one selected'), 'Expected No one selected after clicking None');

  const chipFilter = host.querySelector('.shell-quick-add input[type="search"]');
  assert(chipFilter, 'Expected member filter input inside Quick Add picker for 20 members');

  const allChips = () => [...host.querySelectorAll('.shell-quick-add .member-chip')];
  for (let i = 0; i < 4; i++) {
    await clickEl(allChips()[i]);
  }
  assert(host.textContent.includes('Member 01, Member 02 +2 more'), `Expected truncated summary, got: ${host.querySelector('.shell-qa-confirm')?.textContent}`);

  await setInputValue(chipFilter, 'Member 18');
  assert(allChips().length === 1 && allChips()[0].textContent.includes('Member 18'), 'Expected filter to narrow Quick Add chips');
  assert(host.textContent.includes('Member 01, Member 02 +2 more'), 'Filtering chips must preserve hidden selected members');
});

// 3. AddExpense with 20 members: filter keeps selections, Nights sticky col, itemized shared pre-tax
await test('AddExpense with 20 members preserves hidden selections, adds sticky Nights col, and includes shared items in pre-tax preview', async () => {
  const members = makeMembers(20);
  await mount(
    <I18nProvider initialLang="en">
      <AddExpense
        members={members}
        actor={members[0]}
        adapter={{ addExpense: async () => ({ id: 'e1' }) }}
        onClose={() => {}}
        onSaved={() => {}}
      />
    </I18nProvider>
  );

  const filter = host.querySelector('input[type="search"]');
  assert(filter, 'Expected filter input in AddExpense for 20 members');
  await setInputValue(filter, 'Member 20');
  const visibleChips = [...host.querySelectorAll('.member-chips-scroll .member-chip')];
  assert(visibleChips.length === 1 && visibleChips[0].classList.contains('selected'), 'Expected Member 20 visible and selected');
  await setInputValue(filter, '');
  assert(host.querySelectorAll('.member-chips-scroll .member-chip.selected').length === 20, 'Expected all 20 selections preserved after clearing filter');

  // Nights sticky column
  await clickEl(visibleBtn('Nights'));
  await clickEl(visibleBtn('Night count'));
  const numInput = host.querySelector('input[placeholder*="night" i], input[placeholder*="Nights" i], input[max="366"]');
  assert(numInput, 'Missing num nights input');
  await setInputValue(numInput, '2');
  assert(host.querySelector('th.nights-sticky-col'), 'Expected sticky header cell in Nights table');
  assert(host.querySelector('td.nights-sticky-col'), 'Expected sticky member cell in Nights table');

  // Itemized shared items included in (pre-tax ...) preview
  await clickEl(visibleBtn('Itemized'));
  await clickEl(visibleBtn('Deselect all'));
  const chips = [...host.querySelectorAll('.member-chips-scroll .member-chip')];
  await clickEl(chips[0]);
  await clickEl(chips[1]);
  const amtInput = host.querySelector('#expense-amount-input');
  await setInputValue(amtInput, '40');
  const perPersonInputs = [...host.querySelectorAll('.share-section input[type="text"]')];
  await setInputValue(perPersonInputs[0], '10');
  await clickEl(visibleBtn('+ Add shared item'));
  const sharedAmtInputs = [...host.querySelectorAll('input[placeholder="0.00"][type="text"]')];
  const sharedAmt = sharedAmtInputs[sharedAmtInputs.length - 1];
  await setInputValue(sharedAmt, '20');
  const text = host.textContent;
  assert(text.includes('pre-tax $20.00') && text.includes('pre-tax $10.00'), `Expected shared item reflected in pre-tax preview (20 and 10), got: ${text.slice(text.indexOf('Split preview'))}`);
});

// 4. People tab with 15 members pins actor first and filters by Owes/Owed/No pay handle
await test('People tab with 15 members pins actor first and filters by search and status pills', async () => {
  const members = makeMembers(15);
  const balances = Object.fromEntries(members.map((m, i) => [
    m.id,
    { name: m.name, balance: i === 1 ? -50 : i === 2 ? 50 : 0 },
  ]));
  await mount(
    <I18nProvider initialLang="en">
      <GroupPage
        group={{ code: 'PPL', name: 'People Test', base_currency: 'USD', currency_mode: 'fixed' }}
        members={members}
        expenses={[]}
        settlements={[]}
        balances={balances}
        debts={[{ from: members[1], to: members[2], amount: 50 }]}
        actor={members[7]}
        features={{ auditLog: false }}
        adapter={{ editMember: async () => ({}) }}
        onRefresh={() => {}}
        onBack={() => {}}
      />
    </I18nProvider>
  );

  await clickEl(visibleBtn('People'));
  const firstRowText = host.querySelector('.shell-card')?.textContent || '';
  const m8Idx = firstRowText.indexOf('Member 08 (you)');
  const m1Idx = firstRowText.indexOf('Member 01');
  assert(m8Idx > -1 && m1Idx > -1 && m8Idx < m1Idx, 'Expected actor Member 08 (you) pinned before Member 01');

  await clickEl(visibleBtn('Owes'));
  const owesText = host.querySelector('.shell-card')?.textContent || '';
  assert(owesText.includes('Member 02') && !owesText.includes('Member 03'), 'Expected Owes filter to show only Member 02');

  await clickEl(visibleBtn('Owed'));
  const owedText = host.querySelector('.shell-card')?.textContent || '';
  assert(owedText.includes('Member 03') && !owedText.includes('Member 02'), 'Expected Owed filter to show only Member 03');

  await clickEl(visibleBtn('No pay handle'));
  const nhText = host.querySelector('.shell-card')?.textContent || '';
  assert(nhText.includes('Member 02') && !nhText.includes('Member 01'), 'Expected No pay handle filter to exclude Member 01 (has Venmo)');

  await clickEl(visibleBtn('All'));
  const pSearch = host.querySelector('input[placeholder="Search people..."]');
  assert(pSearch, 'Expected Search people input');
  await setInputValue(pSearch, 'Member 14');
  assert((host.querySelector('.shell-card')?.textContent || '').includes('Member 14') && !(host.querySelector('.shell-card')?.textContent || '').includes('Member 02'), 'Expected People search to narrow list');
});

// 5. Readiness modal with 15 members supports search and Not yet only toggle
await test('Readiness modal with 15 members filters by search and Not yet only toggle', async () => {
  const members = makeMembers(15).map((m, i) => ({
    ...m,
    expenses_done_at: i >= 1 && i <= 5 ? '2026-12-29T10:00:00Z' : null,
  }));
  const expenses = [{
    id: 'e1', description: 'Hotel', amount: 150, payer_id: 'm0', date: '2026-12-29',
    splits: members.map(m => ({ member_id: m.id, share: 10 })),
  }];
  const balances = Object.fromEntries(members.map((m, i) => [m.id, { name: m.name, balance: i === 0 ? 140 : -10 }]));
  await mount(
    <I18nProvider initialLang="en">
      <GroupPage
        group={{ code: 'RDY', name: 'Readiness Test', base_currency: 'USD', currency_mode: 'fixed' }}
        members={members}
        expenses={expenses}
        settlements={[]}
        balances={balances}
        debts={[]}
        actor={members[0]}
        features={{ auditLog: false }}
        adapter={{ setMemberExpensesDone: async () => ({}) }}
        onRefresh={() => {}}
        onBack={() => {}}
      />
    </I18nProvider>
  );

  await clickEl(host.querySelector('[data-testid="readiness-status-btn"]'));
  const modal = host.querySelector('[data-testid="readiness-modal"]');
  assert(modal, 'Expected readiness modal open');
  const toggle = modal.querySelector('[data-testid="readiness-not-yet-toggle"]');
  assert(toggle, 'Expected Not yet only toggle for 15 members');
  assert(modal.querySelector('[data-testid="readiness-row-m1"]'), 'Expected confirmed m1 visible initially');

  await clickEl(toggle);
  assert(!modal.querySelector('[data-testid="readiness-row-m1"]'), 'Expected confirmed m1 hidden when Not yet only is active');
  assert(modal.querySelector('[data-testid="readiness-row-m6"]'), 'Expected unconfirmed m6 visible');

  const rSearch = modal.querySelector('input[type="search"]');
  await setInputValue(rSearch, 'Member 12');
  assert(modal.querySelector('[data-testid="readiness-row-m11"]') && !modal.querySelector('[data-testid="readiness-row-m6"]'), 'Expected readiness search to show only Member 12');
});

// 6. AddSettlement sorts debtors/creditors first with balance cues
await test('AddSettlement sorts debtors and creditors first with balance cues', async () => {
  const members = [
    { id: 'even', name: 'Even', color: '#64748b' },
    { id: 'cred', name: 'Creditor', color: '#059669' },
    { id: 'debt', name: 'Debtor', color: '#e11d48' },
  ];
  const debts = [{ from: members[2], to: members[1], amount: 42 }];
  const balances = {
    even: { name: 'Even', balance: 0 },
    cred: { name: 'Creditor', balance: 42 },
    debt: { name: 'Debtor', balance: -42 },
  };
  await mount(
    <I18nProvider initialLang="en">
      <AddSettlement
        members={members}
        debts={debts}
        balances={balances}
        actor={members[0]}
        adapter={{ addSettlement: async () => ({ id: 's1' }) }}
        onClose={() => {}}
        onSaved={() => {}}
      />
    </I18nProvider>
  );

  const selects = [...host.querySelectorAll('select.form-input')];
  assert(selects.length === 2, 'Expected From and To selects');
  const fromOpts = [...selects[0].options].slice(1);
  assert(fromOpts[0].value === 'debt' && fromOpts[0].textContent.includes('owes $42.00'), `Expected Debtor first with owes cue, got ${fromOpts[0]?.textContent}`);
  const toOpts = [...selects[1].options].slice(1);
  assert(toOpts[0].value === 'cred' && toOpts[0].textContent.includes('owed $42.00'), `Expected Creditor first with owed cue, got ${toOpts[0]?.textContent}`);
});

// 7. MoneyFlowAudit with 15 members: dropdown inspects $0 dependent, Focus on me filters, Shared shows multi-payer names
await test('MoneyFlowAudit with 15 members inspects covered dependent, focuses on actor, and lists multi-payer names in Shared', async () => {
  const members = makeMembers(15);
  const coveredDepId = 'm14';
  const expenses = [
    {
      id: 'e1',
      description: 'Group Feast',
      amount: 140,
      date: '2026-12-29',
      payer_id: 'm0',
      payers_data: JSON.stringify([{ member_id: 'm0', amount: 80 }, { member_id: 'm1', amount: 60 }]),
      splits: members.slice(0, 14).map(m => ({ member_id: m.id, share: 10 })),
    },
  ];
  await mount(
    <I18nProvider initialLang="en">
      <MoneyFlowAudit
        members={members}
        expenses={expenses}
        settlements={[]}
        actor={members[0]}
        coveredByHead={{ [coveredDepId]: 'Member 01' }}
      />
    </I18nProvider>
  );

  // Focus on me button visible when actor in links and links.length > 8
  const focusBtn = host.querySelector('[data-testid="flow-focus-me"]');
  assert(focusBtn, 'Expected Focus on me button for >8 links');
  const linksBefore = host.querySelectorAll('path.mfa-link').length;
  assert(linksBefore > 8, `Expected >8 links before focus, got ${linksBefore}`);
  await clickEl(focusBtn);
  const linksAfter = host.querySelectorAll('path.mfa-link').length;
  assert(linksAfter < linksBefore && linksAfter > 0, `Expected fewer links with Focus on me (${linksAfter} vs ${linksBefore})`);

  // Dropdown inspects $0 covered dependent not in graph
  const select = host.querySelector('[data-testid="flow-member-select"]');
  assert(select, 'Expected flow member select dropdown');
  await setInputValue(select, coveredDepId);
  const inspector = host.querySelector('[data-testid="flow-person-breakdown"]');
  assert(inspector && inspector.textContent.includes('Member 15') && inspector.textContent.includes('All settled up'), 'Expected $0 covered dependent inspector');

  // Multi-payer names in Shared tab for Member 01 (m0)
  await setInputValue(select, 'm0');
  const sharedTab = [...host.querySelectorAll('[role="tab"]')].find(b => b.textContent.includes('Shared'));
  await clickEl(sharedTab);
  const sharedText = host.querySelector('[data-testid="flow-person-breakdown"]')?.textContent || '';
  assert(sharedText.includes('Member 01, Member 02'), `Expected both multi-payer names joined in Shared tab, got: ${sharedText}`);
});

window.wave3RegressionResults = results;
document.getElementById('results').textContent = results.map(r => `${r.passed ? 'PASS' : 'FAIL'} ${r.name}${r.error ? ': ' + r.error : ''}`).join('\n');
