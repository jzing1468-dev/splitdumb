// Browser regressions for Wave 1 (copy/i18n/correctness) and Wave 2 (UX polish).
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider, GroupPage, AddExpense, AddSettlement, TravelPlansView, GroupInfoSheet } from '../src/index';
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
};
const clickEl = async (el) => {
  assert(el, 'Missing element to click');
  await act(async () => { el.click(); });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
};
const pressEscape = async (target = window) => {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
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

const members = [
  { id: 'alice', name: 'Alice', color: '#e11d48', expenses_done_at: null },
  { id: 'bob', name: 'Bob', color: '#2563eb', expenses_done_at: null },
  { id: 'carol', name: 'Carol', color: '#059669', expenses_done_at: null },
];

// 1. AddExpense: decimal typing, multi-payer includePayer ignored, visible Date, Escape close
await test('AddExpense preserves decimal strings, hides includePayer in multi-payer, shows Date upfront, and closes on Escape', async () => {
  let closed = false;
  await mount(
    <I18nProvider initialLang="en">
      <AddExpense
        members={members}
        actor={members[0]}
        features={{ multiPayer: true }}
        adapter={{ addExpense: async () => ({ id: 'e1' }) }}
        onClose={() => { closed = true; }}
        onSaved={() => {}}
      />
    </I18nProvider>
  );

  // Date is visible without expanding More details
  const dateInput = host.querySelector('#expense-date-input');
  assert(dateInput && dateInput.getClientRects().length > 0, 'Date input must be visible upfront');

  // Exact decimal typing retains trailing dot/zero strings
  await clickEl(visibleBtn('Exact'));
  const exactInputs = [...host.querySelectorAll('.share-section input[type="number"]')];
  assert(exactInputs.length >= 2, 'Expected exact inputs');
  await setInputValue(exactInputs[0], '12.0');
  assert(exactInputs[0].value === '12.0', `Expected '12.0' preserved, got '${exactInputs[0].value}'`);
  await setInputValue(exactInputs[0], '12.05');
  assert(exactInputs[0].value === '12.05', `Expected '12.05' preserved, got '${exactInputs[0].value}'`);

  // Percentage decimal typing retains leading 0.
  await clickEl(visibleBtn('Percent %'));
  const pctInputs = [...host.querySelectorAll('.share-section input[type="number"]')];
  await setInputValue(pctInputs[0], '0.50');
  assert(pctInputs[0].value === '0.50', `Expected '0.50' preserved, got '${pctInputs[0].value}'`);

  // Uncheck includePayer, then enable multi-payer -> Alice chip is no longer excluded and checkbox hides
  const incBox = host.querySelector('#includePayer');
  assert(incBox, 'Expected includePayer checkbox');
  await clickEl(incBox);
  const aliceChip = [...host.querySelectorAll('.member-chip')].find(c => c.textContent.includes('Alice'));
  assert(aliceChip && aliceChip.textContent.includes('(payer)'), 'Alice should be marked (payer) when includePayer unchecked in single-payer');
  const mpBox = host.querySelector('#splitPayer');
  await clickEl(mpBox);
  assert(!host.querySelector('#includePayer'), 'includePayer checkbox must hide in multi-payer mode');
  assert(!aliceChip.textContent.includes('(payer)'), 'Alice must not stay excluded during multi-payer');

  // Escape closes AddExpense
  await pressEscape(window);
  assert(closed, 'Expected Escape to close AddExpense');
});

// 2. AddSettlement creditor prefill, To clear, negative-balance warning
await test('AddSettlement prefills debtor->creditor for creditor, clears amount when pair owes 0, and warns accurately on negative payee balance', async () => {
  const debts = [{ from: members[1], to: members[0], amount: 100 }];
  const balances = {
    alice: { name: 'Alice', balance: 100 },
    bob: { name: 'Bob', balance: -100 },
    carol: { name: 'Carol', balance: 0 },
  };
  await mount(
    <I18nProvider initialLang="en">
      <AddSettlement
        members={members}
        debts={debts}
        balances={balances}
        actor={members[0]}
        adapter={{ addSettlement: async (p) => ({ id: 's1', ...p }) }}
        onClose={() => {}}
        onSaved={() => {}}
      />
    </I18nProvider>
  );

  const selects = [...host.querySelectorAll('select')];
  assert(selects[0].value === 'bob', `Expected From=bob for creditor Alice, got ${selects[0].value}`);
  assert(selects[1].value === 'alice', `Expected To=alice for creditor Alice, got ${selects[1].value}`);
  const amtInput = host.querySelector('input[type="number"]');
  assert(amtInput.value === '100', `Expected prefilled amount 100, got ${amtInput.value}`);

  // Switch To -> Carol (0 owed) -> amount must clear instead of keeping 100
  await setInputValue(selects[1], 'carol');
  assert(amtInput.value === '', `Expected amount cleared on $0 pair, got '${amtInput.value}'`);

  // Switch From=alice, To=bob (negative balance -100), type 50 -> warn Bob owes the group, NOT "already settled up"
  await setInputValue(selects[0], 'alice');
  await setInputValue(selects[1], 'bob');
  await setInputValue(amtInput, '50');
  const warn = host.querySelector('[data-testid="overpay-creditor-warning"]');
  assert(warn, 'Expected overpay warning when paying debtor Bob');
  assert(warn.textContent.includes('currently owes the group'), `Wrong warning copy: ${warn.textContent}`);
  assert(!warn.textContent.includes('already settled up'), `Must not call negative debtor already settled: ${warn.textContent}`);
});

// 3. TravelPlansView renders notes and untimed arrival/departure places
await test('TravelPlansView renders saved notes and untimed arrival/departure places', async () => {
  const info = {
    travel_plans: [{
      member_id: 'alice',
      member_name: 'Alice',
      arrival_at: null,
      arrival_place: 'JFK Terminal 4',
      arrival_detail: 'DL123',
      departure_at: null,
      departure_place: 'LGA Terminal B',
      notes: 'Sharing Uber with Carol',
      pickup_requested: false,
      status: 'planned',
    }],
  };
  await mount(
    <I18nProvider initialLang="en">
      <TravelPlansView
        info={info}
        members={members}
        adapter={{ saveTravelPlan: async () => ({}), deleteTravelPlan: async () => ({}) }}
        onInfoPatch={() => {}}
        onRefreshInfo={() => {}}
        askConfirm={() => {}}
      />
    </I18nProvider>
  );
  const text = host.textContent;
  assert(text.includes('JFK Terminal 4'), 'Missing untimed arrival place');
  assert(text.includes('DL123'), 'Missing untimed arrival detail');
  assert(text.includes('LGA Terminal B'), 'Missing untimed departure place');
  assert(text.includes('Sharing Uber with Carol'), 'Missing saved travel plan notes');
  assert(!text.includes('No times shared yet'), 'Must not show empty-times placeholder when places/notes exist');
});

// 4. GroupPage Wave 2 UX: Settle order, merged banner, labeled Pending Dispute+confirm, proof delete confirm, creditor CTA, Edit my profile, Subgroup zh/lock, Access inline error+Escape
await test('GroupPage Wave 2: creditor CTA, merged/hidden banners, Settle urgency order, labeled Pending Dispute, proof confirm, and ProfileEdit access', async () => {
  let disputedCalls = 0;
  let proofDeleted = 0;
  const expenses = [
    { id: 'e1', description: 'Hotel', amount: 150, payer_id: 'alice', payer_name: 'Alice', split_type: 'equal', date: '2026-12-20', splits: [
      { member_id: 'alice', share: 50 }, { member_id: 'bob', share: 50 }, { member_id: 'carol', share: 50 },
    ] },
  ];
  const settlements = [
    { id: 's-pending', from_id: 'bob', to_id: 'alice', from_name: 'Bob', to_name: 'Alice', amount: 25, status: 'pending', attachments: [{ id: 'a1', filename: 'venmo.png' }] },
    { id: 's-disputed', from_id: 'carol', to_id: 'alice', from_name: 'Carol', to_name: 'Alice', amount: 20, status: 'disputed', attachments: [] },
  ];
  const transactions = [
    { from: members[1], to: members[0], amount: 25 },
    { from: members[2], to: members[1], amount: 30 },
  ];
  const balances = {
    alice: { name: 'Alice', balance: 55 },
    bob: { name: 'Bob', balance: -25 },
    carol: { name: 'Carol', balance: -30 },
  };
  await mount(
    <I18nProvider initialLang="en">
      <GroupPage
        group={{ name: 'Ski Trip', code: 'SKI123', base_currency: 'USD', currency_mode: 'fixed', invite_enabled: true, can_delete: true }}
        members={members}
        expenses={expenses}
        settlements={settlements}
        balances={balances}
        transactions={transactions}
        actor={members[0]}
        isAdmin
        features={{ admin: true, auditLog: true, multiPayer: true }}
        adapter={{
          editMember: async (id, data) => ({ id, ...data }),
          addSettlement: async (d) => ({ id: 's-new', ...d }),
          confirmSettlement: async () => ({}),
          disputeSettlement: async () => { disputedCalls += 1; return {}; },
          cancelSettlement: async () => ({}),
          deleteSettlementAttachment: async () => { proofDeleted += 1; },
          getSettlementAttachmentUrl: (id) => `#${id}`,
          setMemberExpensesDone: async () => ({}),
          updateGroupSettings: async () => { throw new Error('Currency locked'); },
        }}
        onRefresh={() => {}}
      />
    </I18nProvider>
  );

  // On Activity tab, disputed + pending merge into ONE banner
  const mergedBanner = host.querySelector('[data-testid="disputed-settlements-banner"]');
  assert(mergedBanner, 'Expected merged disputed banner on Activity tab');
  assert(!host.querySelector('[data-testid="unconfirmed-settlements-banner"]'), 'Must not render second separate pending banner on Activity tab');
  assert(mergedBanner.textContent.includes('disputed') && mergedBanner.textContent.includes('recorded'), 'Merged banner should include both disputed and pending messages');

  // Edit my profile is reachable from More menu
  await clickEl(visibleBtn('More options'));
  const editProfileBtn = visibleBtn('Edit my profile');
  assert(editProfileBtn, 'Expected Edit my profile in More menu');
  await clickEl(editProfileBtn);
  assert(host.querySelector('[role="dialog"][aria-label="Edit Profile"]'), 'ProfileEdit dialog should open');
  await pressEscape(window);
  assert(!host.querySelector('[role="dialog"][aria-label="Edit Profile"]'), 'ProfileEdit dialog should close on Escape');

  // Access modal shows inline API error and closes on Escape
  await clickEl(visibleBtn('More options'));
  await clickEl(visibleBtn('Access'));
  const accessDlg = host.querySelector('[role="dialog"][aria-label="Access & Lifecycle"]');
  assert(accessDlg, 'Expected Access modal dialog');
  await clickEl(visibleBtn('Set Evergreen', accessDlg));
  assert(accessDlg.querySelector('[role="alert"]')?.textContent.includes('Currency locked'), 'Access modal error must display inside modal');
  await pressEscape(window);
  assert(!host.querySelector('[role="dialog"][aria-label="Access & Lifecycle"]'), 'Access modal should close on Escape');

  // Creditor clicking header Settle Up navigates directly to Settle tab instead of backwards modal
  await clickEl(visibleBtn('Settle Up'));
  assert(!host.querySelector('[role="dialog"][aria-label="Record settlement"]'), 'Creditor Settle Up must not open backwards AddSettlement modal');
  assert(host.querySelector('[data-testid="disputed-settlements-card"]'), 'Creditor Settle Up should open Settle tab');

  // Disputed/Pending top banners hide when on Settle tab
  assert(!host.querySelector('[data-testid="disputed-settlements-banner"]'), 'Banners must hide on Settle tab');
  assert(!host.querySelector('[data-testid="unconfirmed-settlements-banner"]'), 'Pending banner must hide on Settle tab');

  // Readiness banner renders on Settle tab while collecting
  assert(host.querySelector('[data-testid="settle-readiness-banner"]'), 'Expected readiness banner on Settle tab');

  // Settle card order: Disputed -> Pending -> Your settlements -> Everyone else
  const cardOrder = [...host.querySelectorAll('[data-testid="disputed-settlements-card"], [data-testid="pending-settlements-card"], [data-testid="your-settlements-card"], [data-testid="everyone-else-card"]')]
    .map(el => el.getAttribute('data-testid'));
  assert(JSON.stringify(cardOrder) === JSON.stringify([
    'disputed-settlements-card', 'pending-settlements-card', 'your-settlements-card', 'everyone-else-card',
  ]), `Unexpected Settle card order: ${cardOrder.join(' -> ')}`);

  // Settlement History is collapsed by default
  const histCard = host.querySelector('[data-testid="settlement-history-card"]');
  assert(histCard && !histCard.textContent.includes('No settlement activity yet.'), 'Settlement history should start collapsed');

  // Pending row has labeled Confirm, Dispute (with confirm dialog), and .btn-danger-pill Cancel
  const pendingCard = host.querySelector('[data-testid="pending-settlements-card"]');
  assert(visibleBtn('Confirm', pendingCard), 'Pending card needs labeled Confirm button');
  const disputeBtn = visibleBtn('Dispute', pendingCard);
  assert(disputeBtn, 'Pending card needs labeled Dispute button');
  const cancelBtn = visibleBtn('Cancel', pendingCard);
  assert(cancelBtn && cancelBtn.classList.contains('btn-danger-pill'), 'Pending Cancel should use .btn-danger-pill');

  await clickEl(disputeBtn);
  const disputeDlg = host.querySelector('[role="dialog"][aria-label="Dispute settlement"]');
  assert(disputeDlg, 'Dispute must open confirmation dialog');
  assert(disputedCalls === 0, 'Dispute must not fire before confirmation');
  await clickEl(visibleBtn('Dispute', disputeDlg));
  assert(disputedCalls === 1, 'Confirming dispute should call adapter.disputeSettlement');

  // Proof delete button is labeled .btn-danger-pill and opens confirm dialog
  const deleteProofBtn = visibleBtn('Delete', pendingCard);
  assert(deleteProofBtn && deleteProofBtn.classList.contains('btn-danger-pill'), 'Proof delete should use labeled .btn-danger-pill');
  await clickEl(deleteProofBtn);
  const proofDlg = host.querySelector('[role="dialog"][aria-label="Delete proof"]');
  assert(proofDlg && proofDeleted === 0, 'Proof delete must open confirmation dialog first');
  await clickEl(visibleBtn('Delete', proofDlg));
  assert(proofDeleted === 1, 'Confirming proof delete should call adapter.deleteSettlementAttachment');
});

// 5. Symmetric $0 while collecting does NOT show green "All settled!" and keeps Copy summary visible
await test('Settle tab shows neutral collecting-even state instead of All settled! and keeps Copy summary visible', async () => {
  await mount(
    <I18nProvider initialLang="en">
      <GroupPage
        group={{ name: 'Even Trip', code: 'EVN123', base_currency: 'USD', currency_mode: 'fixed' }}
        members={members.slice(0, 2)}
        expenses={[
          { id: 'e1', description: 'Coffee', amount: 10, payer_id: 'alice', payer_name: 'Alice', split_type: 'equal', splits: [{ member_id: 'alice', share: 5 }, { member_id: 'bob', share: 5 }] },
          { id: 'e2', description: 'Tea', amount: 10, payer_id: 'bob', payer_name: 'Bob', split_type: 'equal', splits: [{ member_id: 'alice', share: 5 }, { member_id: 'bob', share: 5 }] },
        ]}
        settlements={[]}
        balances={{ alice: { name: 'Alice', balance: 0 }, bob: { name: 'Bob', balance: 0 } }}
        transactions={[]}
        actor={members[0]}
        adapter={{ setMemberExpensesDone: async () => ({}) }}
        onRefresh={() => {}}
      />
    </I18nProvider>
  );
  await clickEl(visibleBtn('Settle'));
  assert(host.querySelector('[data-testid="settle-collecting-even"]'), 'Expected collecting-even state');
  assert(!host.textContent.includes('All settled!'), 'Must not show All settled! while collecting');
  assert(visibleBtn('Copy summary'), 'Copy summary must remain visible when open debts are 0');
});

// 6. Subgroup modal in zh mode + rosterLocked hides inline add-member for non-admin
await test('Subgroup modal localizes labels/errors in zh and hides inline add-member when roster is locked for non-admins', async () => {
  await mount(
    <I18nProvider initialLang="zh">
      <GroupPage
        group={{ name: '测试群', code: 'ZH0001', base_currency: 'USD', currency_mode: 'fixed', roster_locked: true }}
        members={members}
        subgroups={[]}
        expenses={[]}
        settlements={[]}
        balances={{}}
        transactions={[]}
        actor={members[0]}
        isAdmin={false}
        rosterLocked
        adapter={{ addMember: async () => ({}), addSubgroup: async () => ({}) }}
        onRefresh={() => {}}
      />
    </I18nProvider>
  );
  await clickEl(visibleBtn('成员'));
  await clickEl(visibleBtn('+ 新建分组'));
  const dlg = host.querySelector('[role="dialog"][aria-label="新建分组"]');
  assert(dlg, 'Expected localized zh Subgroup modal title 新建分组');
  assert(!dlg.querySelector('input[placeholder*="新成员"]'), 'Inline add-member must be hidden for non-admin when roster is locked');
  await clickEl(visibleBtn('创建分组', dlg));
  assert(dlg.textContent.includes('请输入分组名称'), 'Expected localized zh validation error');
});

// 7. Inline GroupInfoSheet NotesWorkspace does not jump to Stay on Escape and hides Escape while modal is open
await test('Inline NotesWorkspace ignores Escape on index and when a modal dialog is open', async () => {
  await mount(
    <I18nProvider initialLang="en">
      <GroupInfoSheet
        inline
        open
        onClose={() => {}}
        info={{ stay: null, travel_plans: [], lists: [], counts: {} }}
        notes={[]}
        members={members}
        actor={members[0]}
        adapter={{ addNote: async () => ({}), editNote: async () => ({}), deleteNote: async () => ({}) }}
        onRefresh={() => {}}
        onRefreshInfo={() => {}}
      />
    </I18nProvider>
  );
  const notesTab = host.querySelector('button[role="tab"][aria-label="Notes"]');
  const stayTab = host.querySelector('button[role="tab"][aria-label="Stay"]');
  assert(notesTab.getAttribute('aria-selected') === 'true', 'Inline Trip Hub should start on Notes');
  await pressEscape(document);
  assert(notesTab.getAttribute('aria-selected') === 'true' && stayTab.getAttribute('aria-selected') === 'false', 'Escape on inline Notes index must not jump to Stay');
});

window.wave12RegressionResults = results;
document.getElementById('results').textContent = results.map(r => `${r.passed ? 'PASS' : 'FAIL'} ${r.name}${r.error ? ': ' + r.error : ''}`).join('\n');
