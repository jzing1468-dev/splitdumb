// Browser regressions for itemized dollar-amount tax & tip, reconciliation, and legacy edit conversion.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import AddExpense from '../src/AddExpense';
import GroupPage from '../src/GroupPage';
import { I18nProvider } from '../src/i18n';
import { calculateSplits } from '../../core/src/splits';
import '../src/styles.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const host = document.getElementById('root');
const results = [];
const assert = (ok, message) => { if (!ok) throw new Error(message); };

const members = [
  { id: 'alice', name: 'Alice', color: '#e11d48' },
  { id: 'bob', name: 'Bob', color: '#2563eb' },
];

let root;
let capturedPayloads;

const shown = (selector) => [...host.querySelectorAll(selector)].filter(el => el.getClientRects().length);
const button = (text) => shown('button').find(el => el.textContent.trim() === text);
const click = async (text) => {
  const el = button(text);
  assert(el, `Missing button: ${text}`);
  await act(async () => { el.click(); });
};
const setInputEl = async (el, value) => {
  assert(el, 'Missing input element');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const setBySelector = async (selector, value) => {
  const el = host.querySelector(selector);
  assert(el, `Missing element: ${selector}`);
  await setInputEl(el, value);
};
const findMemberPriceInput = (memberName) => {
  const rows = [...host.querySelectorAll('.share-section')];
  const row = rows.find(r => r.textContent.includes(memberName));
  return row?.querySelector('input') || null;
};
const modalText = () => host.textContent || '';

async function setupAddExpense(extraProps = {}, lang = 'en') {
  if (root) {
    await act(async () => { root.unmount(); });
  }
  capturedPayloads = [];
  root = createRoot(host);
  const adapter = {
    async addExpense(data) {
      capturedPayloads.push({ op: 'add', data });
      return { id: 'exp-new', ...data };
    },
    async editExpense(id, data) {
      capturedPayloads.push({ op: 'edit', id, data });
      return { id, ...data };
    },
  };
  await act(async () => {
    root.render(
      <I18nProvider initialLang={lang}>
        <AddExpense
          members={members}
          actor={members[0]}
          adapter={adapter}
          onClose={() => {}}
          onSaved={() => {}}
          {...extraProps}
        />
      </I18nProvider>
    );
  });
}

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, passed: true });
  } catch (err) {
    results.push({ name, passed: false, error: err.message });
  } finally {
    if (root) {
      await act(async () => { root.unmount(); });
      root = null;
    }
  }
}

await test('itemized UI renders separate dollar Tax & Tip inputs with no % toggles or quick-tip chips', async () => {
  await setupAddExpense();
  await click('Itemized');
  assert(host.querySelector('#itemized-tax-input'), 'Missing #itemized-tax-input');
  assert(host.querySelector('#itemized-tip-input'), 'Missing #itemized-tip-input');
  const buttons = shown('button').map(b => b.textContent.trim());
  assert(!buttons.some(t => t === 'Use $' || t === 'Use %'), `Unexpected mode toggle button: ${buttons.join(', ')}`);
  assert(!buttons.some(t => ['0%', '15%', '18%', '20%'].includes(t)), `Unexpected quick-tip % button: ${buttons.join(', ')}`);
});

await test('bottom-up receipt entry supports + expressions and submits valid amt payload', async () => {
  await setupAddExpense();
  await setBySelector('input[placeholder*="Airbnb"]', 'Receipt Lunch');
  await click('Itemized');
  await setInputEl(findMemberPriceInput('Alice'), '20');
  await setInputEl(findMemberPriceInput('Bob'), '30');
  await setBySelector('#itemized-tax-input', '3.50 + 1.25');
  await setBySelector('#itemized-tip-input', '10');

  const text = modalText();
  assert(text.includes('= $4.75'), `Expected inline tax expression sum in: ${text}`);
  assert(text.includes('Total: $64.75'), `Expected Total: $64.75 in: ${text}`);
  assert(text.includes('auto-used as Amount'), `Expected auto-used as Amount hint in: ${text}`);

  await click('Save Expense');
  assert(capturedPayloads.length === 1, `Expected 1 submit call, got ${capturedPayloads.length}`);
  const payload = capturedPayloads[0].data;
  assert(payload.amount === 64.75, `Expected amount 64.75, got ${payload.amount}`);
  assert(payload.itemized.tax_mode === 'amt' && payload.itemized.tax_rate === 0 && payload.itemized.tax_amount === 4.75, `Unexpected tax payload: ${JSON.stringify(payload.itemized)}`);
  assert(payload.itemized.tip_mode === 'amt' && payload.itemized.tip_rate === 0 && payload.itemized.tip_amount === 10, `Unexpected tip payload: ${JSON.stringify(payload.itemized)}`);

  const { shares, error } = calculateSplits('itemized', payload.amount, payload.split_among, { itemizedInput: payload.itemized });
  assert(!error, `calculateSplits failed: ${error}`);
  assert(shares.alice === 25.9 && shares.bob === 38.85, `Unexpected pro rata shares: ${JSON.stringify(shares)}`);
});

await test('exact match between Amount and items+tax+tip shows Matches bill check', async () => {
  await setupAddExpense();
  await click('Itemized');
  await setBySelector('#expense-amount-input', '64.75');
  await setInputEl(findMemberPriceInput('Alice'), '20');
  await setInputEl(findMemberPriceInput('Bob'), '30');
  await setBySelector('#itemized-tax-input', '4.75');
  await setBySelector('#itemized-tip-input', '10');

  const text = modalText();
  assert(text.includes('Matches bill') && host.querySelector('.modal svg'), `Expected Matches bill + CheckIcon SVG in: ${text}`);
  assert(!button('Use $64.75 as Amount'), 'Use as Amount button should not appear on exact match');
});

await test('mismatch shows exact dollar difference and Use as Amount aligns bill to match', async () => {
  await setupAddExpense();
  await click('Itemized');
  await setBySelector('#expense-amount-input', '69.25');
  await setInputEl(findMemberPriceInput('Alice'), '20');
  await setInputEl(findMemberPriceInput('Bob'), '30');
  await setBySelector('#itemized-tax-input', '4.75');
  await setBySelector('#itemized-tip-input', '10');

  let text = modalText();
  assert(text.includes('Bill $69.25 is $4.50 higher — split pro rata'), `Expected exact diff message in: ${text}`);
  await click('Use $64.75 as Amount');
  text = modalText();
  assert(host.querySelector('#expense-amount-input').value === '64.75', 'Amount input did not update to 64.75');
  assert(text.includes('Matches bill') && host.querySelector('.modal svg'), `Expected Matches bill + CheckIcon SVG after clicking Use as Amount: ${text}`);
});

await test('blank Tax & Tip with bill Amount shows implied tax & tip and splits pro rata cleanly', async () => {
  await setupAddExpense();
  await click('Itemized');
  await setBySelector('#expense-amount-input', '65');
  await setInputEl(findMemberPriceInput('Alice'), '20');
  await setInputEl(findMemberPriceInput('Bob'), '30');

  const text = modalText();
  assert(text.includes('Tax & tip from bill: $15.00'), `Expected implied tax & tip readout in: ${text}`);
  assert(text.includes('tax & tip split pro rata'), `Expected pro rata hint in: ${text}`);
  assert(!shown('button').some(b => b.textContent.includes('as Amount')), 'Use as Amount button should not show for implied extras');
  assert(text.includes('$26.00') && text.includes('$39.00'), `Expected preview shares $26.00 and $39.00 in: ${text}`);
});

await test('items exceeding bill with blank Tax & Tip flags exact shortfall', async () => {
  await setupAddExpense();
  await click('Itemized');
  await setBySelector('#expense-amount-input', '45');
  await setInputEl(findMemberPriceInput('Alice'), '20');
  await setInputEl(findMemberPriceInput('Bob'), '30');

  const text = modalText();
  assert(text.includes('Items exceed bill by $5.00'), `Expected shortfall message in: ${text}`);
  assert(button('Use $50.00 as Amount'), 'Expected Use $50.00 as Amount button');
});

await test('invalid + expression in tax field blocks submit and displays error', async () => {
  await setupAddExpense();
  await setBySelector('input[placeholder*="Airbnb"]', 'Invalid Tax Test');
  await click('Itemized');
  await setInputEl(findMemberPriceInput('Alice'), '20');
  await setBySelector('#itemized-tax-input', 'abc');
  await click('Save Expense');

  assert(capturedPayloads.length === 0, 'Invalid tax expression must not submit');
  assert(modalText().includes('Use numbers or simple + expressions'), `Expected validation error in: ${modalText()}`);
});

await test('editing legacy percentage itemized expense converts rates to dollar amounts', async () => {
  const legacyExpense = {
    id: 'exp-legacy',
    description: 'Legacy Dinner',
    amount: 65,
    payer_id: 'alice',
    split_type: 'itemized',
    date: '2026-12-01',
    splits: [
      { member_id: 'alice', share: 26 },
      { member_id: 'bob', share: 39 },
    ],
    itemized_data: JSON.stringify({
      items: { alice: 20, bob: 30 },
      tax_mode: 'pct',
      tax_rate: 10,
      tip_mode: 'pct',
      tip_rate: 20,
    }),
  };
  await setupAddExpense({ expense: legacyExpense });

  assert(host.querySelector('#itemized-tax-input').value === '5', `Expected converted tax '5', got '${host.querySelector('#itemized-tax-input').value}'`);
  assert(host.querySelector('#itemized-tip-input').value === '10', `Expected converted tip '10', got '${host.querySelector('#itemized-tip-input').value}'`);
  assert(modalText().includes('Matches bill') && host.querySelector('.modal svg'), `Expected Matches bill + CheckIcon SVG for legacy converted expense: ${modalText()}`);

  await click('Save Changes');
  assert(capturedPayloads.length === 1, 'Expected editExpense call');
  const saved = capturedPayloads[0].data;
  assert(saved.itemized.tax_mode === 'amt' && saved.itemized.tax_amount === 5 && saved.itemized.tax_rate === 0, `Unexpected saved tax: ${JSON.stringify(saved.itemized)}`);
  assert(saved.itemized.tip_mode === 'amt' && saved.itemized.tip_amount === 10 && saved.itemized.tip_rate === 0, `Unexpected saved tip: ${JSON.stringify(saved.itemized)}`);
});

await test('GroupPage expands itemized expenses with implied tax & tip and legacy % cleanly', async () => {
  if (root) {
    await act(async () => { root.unmount(); });
  }
  root = createRoot(host);
  const expenses = [
    {
      id: 'exp-implied',
      description: 'Implied Dinner',
      amount: 65,
      payer_id: 'alice',
      payer_name: 'Alice',
      split_type: 'itemized',
      date: '2026-12-17',
      splits: [
        { member_id: 'alice', member_name: 'Alice', share: 26 },
        { member_id: 'bob', member_name: 'Bob', share: 39 },
      ],
      itemized_data: JSON.stringify({
        items: { alice: 20, bob: 30 },
        shared_items: [],
        tax_mode: 'amt',
        tax_rate: 0,
        tax_amount: 0,
        tip_mode: 'amt',
        tip_rate: 0,
        tip_amount: 0,
      }),
    },
    {
      id: 'exp-legacy-view',
      description: 'Legacy Percent Dinner',
      amount: 65,
      payer_id: 'alice',
      payer_name: 'Alice',
      split_type: 'itemized',
      date: '2026-12-16',
      splits: [
        { member_id: 'alice', member_name: 'Alice', share: 26 },
        { member_id: 'bob', member_name: 'Bob', share: 39 },
      ],
      itemized_data: JSON.stringify({
        items: { alice: 20, bob: 30 },
        tax_mode: 'pct',
        tax_rate: 10,
        tip_mode: 'pct',
        tip_rate: 20,
      }),
    },
  ];

  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <GroupPage
          group={{ name: 'Itemized Test', code: 'ITEM01' }}
          members={members}
          expenses={expenses}
          settlements={[]}
          balances={{ alice: { balance: 39 }, bob: { balance: -39 } }}
          transactions={[]}
          actor={members[0]}
          adapter={{}}
        />
      </I18nProvider>
    );
  });

  const clickExpenseRow = async (title) => {
    const el = [...host.querySelectorAll('div')].find(d => d.textContent === title && d.closest('[style*="cursor: pointer"]'));
    assert(el, `Missing expense row: ${title}`);
    await act(async () => { el.click(); });
  };

  await clickExpenseRow('Implied Dinner');
  assert(modalText().includes('Tax & tip $15.00 (from bill) (Subtotal $50.00)'), `Expected implied tax & tip detail in: ${modalText()}`);

  await clickExpenseRow('Legacy Percent Dinner');
  assert(modalText().includes('Tax 10% · Tip 20% (Subtotal $50.00)'), `Expected legacy % detail in: ${modalText()}`);
});

await test('Chinese mode renders consistent Chinese labels across all split modes without English leaks', async () => {
  await setupAddExpense({}, 'zh');

  // Nights mode in Chinese
  await click('按晚数');
  let text = modalText();
  for (const expected of ['输入方式', '日期范围', '按晚数', '计算方式', '按总晚数比例', '按每晚平分', '每人每晚单价相同', '总费用先均摊到每晚']) {
    assert(text.includes(expected), `Missing Chinese label '${expected}' in: ${text}`);
  }
  for (const leak of ['Date range', 'Proportional', 'Daily Split', 'Fill all', 'Night 1']) {
    assert(!text.includes(leak), `Found English leak '${leak}' in Chinese mode`);
  }

  // Night count input & table in Chinese
  const nightCountBtn = [...host.querySelectorAll('.nights-mode-btn')].find(b => b.textContent.includes('按晚数'));
  assert(nightCountBtn, 'Missing 按晚数 mode button');
  await act(async () => { nightCountBtn.click(); });
  await setBySelector('input[placeholder="例如：5"]', '3');
  text = modalText();
  for (const expected of ['入住晚数', '每晚谁入住？', '全选', '清空', '第1晚', '晚数']) {
    assert(text.includes(expected), `Missing Chinese nights table label '${expected}' in: ${text}`);
  }
  assert(!text.includes('Night 1') && !text.includes('Fill all') && !text.includes('Clear'), 'Found English leak in nights table');

  // Shares, Itemized, Exact, Percentage in Chinese
  await click('按份数');
  assert(modalText().includes('份'), 'Missing Chinese share unit 份');

  await click('小票明细');
  text = modalText();
  for (const expected of ['每人税前金额', '支持加法', '共享项目（税前）', '+ 添加共享项']) {
    assert(text.includes(expected), `Missing Chinese itemized label '${expected}'`);
  }

  await setBySelector('#expense-amount-input', '100');
  await click('精确金额');
  assert(modalText().includes('已分配：'), 'Missing Chinese exact live total label');

  await click('百分比 %');
  assert(modalText().includes('合计：'), 'Missing Chinese percentage live total label');
});

await test('per-night split renders modern SVG icons, descriptions, and breakdown icon', async () => {
  await setupAddExpense({}, 'en');
  await setBySelector('#expense-amount-input', '100');
  await click('Nights');

  const modeSvgs = host.querySelectorAll('.nights-mode-toggle button svg');
  const calcSvgs = host.querySelectorAll('.nights-calc-grid button svg');
  assert(modeSvgs.length === 2, `Expected 2 mode SVG icons, got ${modeSvgs.length}`);
  assert(calcSvgs.length === 2, `Expected 2 calc SVG icons, got ${calcSvgs.length}`);

  const text = modalText();
  assert(text.includes('Same rate per person-night'), 'Missing Proportional description');
  assert(text.includes('Each night costs the same'), 'Missing Per Night description');

  const countBtn = [...host.querySelectorAll('.nights-mode-btn')].find(b => b.textContent.includes('Night count'));
  await act(async () => { countBtn.click(); });
  await setBySelector('input[placeholder="e.g. 5"]', '2');
  await click('Fill all');

  const dailyCard = [...host.querySelectorAll('.nights-calc-card')].find(b => b.textContent.includes('Per Night'));
  assert(dailyCard, 'Missing Per Night card');
  await act(async () => { dailyCard.click(); });

  assert(host.querySelector('.breakdown-title svg'), 'Missing SVG icon in breakdown title');
  assert(modalText().includes('2 occupied nights of 2'), `Expected localized daily breakdown summary in: ${modalText()}`);
});

await test('AddExpense displays clear missing-field warnings in EN and ZH and clears them live', async () => {
  // EN empty submit
  await setupAddExpense({}, 'en');
  await click('Save Expense');
  assert(capturedPayloads.length === 0, 'Empty form must not submit');
  let alert = host.querySelector('[role="alert"]');
  assert(alert, 'Missing alert on empty Save Expense');
  assert(alert.textContent.includes('Please complete the following before saving:'), `Missing header: ${alert.textContent}`);
  assert(alert.textContent.includes('Enter a description'), `Missing description warning: ${alert.textContent}`);
  assert(alert.textContent.includes('Enter an amount greater than $0'), `Missing amount warning: ${alert.textContent}`);

  // Live clear when fields filled
  await setBySelector('input[placeholder*="Airbnb"]', 'Cabin');
  await setBySelector('#expense-amount-input', '120');
  assert(!host.querySelector('[role="alert"]'), 'Warning should clear once missing fields are filled');

  // Nights missing dates & invalid date order
  await click('Nights');
  await click('Save Expense');
  alert = host.querySelector('[role="alert"]');
  assert(alert && alert.textContent.includes('Select both check-in and check-out dates'), `Expected date warning: ${alert?.textContent}`);

  const dateInputs = [...host.querySelectorAll('input[type="date"]:not(#expense-date-input)')];
  await setInputEl(dateInputs[0], '2026-12-20');
  await setInputEl(dateInputs[1], '2026-12-20');
  alert = host.querySelector('[role="alert"]');
  assert(alert && alert.textContent.includes('Check-out date must be after check-in date'), `Expected date order warning: ${alert?.textContent}`);

  // ZH empty submit
  await setupAddExpense({}, 'zh');
  await click('保存消费');
  alert = host.querySelector('[role="alert"]');
  assert(alert, 'Missing Chinese alert on empty submit');
  assert(alert.textContent.includes('保存前请先完善以下内容：'), `Missing Chinese header: ${alert.textContent}`);
  assert(alert.textContent.includes('请填写消费描述'), `Missing Chinese desc warning: ${alert.textContent}`);
  assert(alert.textContent.includes('请输入大于 $0 的金额'), `Missing Chinese amount warning: ${alert.textContent}`);
});

await test('Quick Add displays inline warnings when fields are missing in EN and ZH', async () => {
  for (const [lang, expectedDesc, expectedAmt] of [
    ['en', 'Enter a description', 'Enter an amount greater than $0'],
    ['zh', '请填写消费描述', '请输入大于 $0 的金额'],
  ]) {
    if (root) {
      await act(async () => { root.unmount(); });
    }
    root = createRoot(host);
    await act(async () => {
      root.render(
        <I18nProvider initialLang={lang}>
          <GroupPage
            group={{ name: 'Quick Add Test', code: 'QA0001' }}
            members={members}
            expenses={[]}
            settlements={[]}
            balances={{ alice: { balance: 0 }, bob: { balance: 0 } }}
            transactions={[]}
            actor={members[0]}
            adapter={{ addExpense: async () => { throw new Error('Should not submit empty'); } }}
          />
        </I18nProvider>
      );
    });

    const qaForm = host.querySelector('.shell-quick-add');
    const submitBtn = qaForm?.querySelector('button[type="submit"]');
    assert(submitBtn && !submitBtn.disabled, 'Quick Add button should stay clickable to display warnings');
    await act(async () => { submitBtn.click(); });

    const qaAlert = qaForm.querySelector('[role="alert"]');
    assert(qaAlert, `Missing Quick Add warning in ${lang}`);
    assert(qaAlert.textContent.includes(expectedDesc), `Missing ${lang} desc warning: ${qaAlert.textContent}`);
    assert(qaAlert.textContent.includes(expectedAmt), `Missing ${lang} amount warning: ${qaAlert.textContent}`);

    await setInputEl(qaForm.querySelector('.shell-qa-input'), 'Coffee');
    assert(!qaForm.querySelector('[role="alert"]'), `Quick Add warning should clear on input in ${lang}`);
  }
});

await test('Quick Add "Itemized / More..." flows description, amount, and selected members into AddExpense, preserves on cancel, clears on save, and isolates dock +', async () => {
  if (root) {
    await act(async () => { root.unmount(); });
  }
  const payloads = [];
  root = createRoot(host);
  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <GroupPage
          group={{ name: 'Quick Add Draft Test', code: 'QA0002' }}
          members={members}
          expenses={[]}
          settlements={[]}
          balances={{ alice: { balance: 0 }, bob: { balance: 0 } }}
          transactions={[]}
          actor={members[0]}
          adapter={{
            addExpense: async (data) => {
              payloads.push(data);
              return { id: 'exp-qa-1', ...data };
            },
          }}
        />
      </I18nProvider>
    );
  });

  await setInputEl(host.querySelector('.shell-qa-input'), 'Sushi');
  await setInputEl(host.querySelector('.shell-qa-amt'), '84.50');

  const splitToggle = host.querySelector('.shell-qa-confirm button');
  assert(splitToggle, 'Missing Quick Add split-among toggle button');
  await act(async () => { splitToggle.click(); });

  const bobQaChip = [...host.querySelectorAll('.shell-quick-add .member-chip')].find(el => el.textContent.includes('Bob'));
  assert(bobQaChip, 'Missing Bob chip in Quick Add picker');
  await act(async () => { bobQaChip.click(); });

  const moreBtn = button('Itemized / More...');
  assert(moreBtn, 'Missing Itemized / More... button');
  await act(async () => { moreBtn.click(); });

  const modal = host.querySelector('.modal');
  assert(modal, 'Expected AddExpense modal to open');
  const descInput = modal.querySelector('input[placeholder*="Dinner"], input[maxlength="200"]');
  assert(descInput && descInput.value === 'Sushi', `Expected modal description 'Sushi', got '${descInput?.value}'`);
  const amtInput = modal.querySelector('#expense-amount-input');
  assert(amtInput && amtInput.value === '84.50', `Expected modal amount '84.50', got '${amtInput?.value}'`);
  const modalAlice = [...modal.querySelectorAll('.member-chip')].find(el => el.textContent.includes('Alice'));
  const modalBob = [...modal.querySelectorAll('.member-chip')].find(el => el.textContent.includes('Bob'));
  assert(modalAlice?.classList.contains('selected'), 'Expected Alice chip selected in modal');
  assert(!modalBob?.classList.contains('selected'), 'Expected Bob chip unselected in modal');

  // Cancel preserves Quick Add inputs
  await act(async () => { modal.querySelector('.modal-close').click(); });
  assert(!host.querySelector('.modal'), 'Expected modal to close');
  assert(host.querySelector('.shell-qa-input').value === 'Sushi', 'Expected Quick Add desc preserved on cancel');
  assert(host.querySelector('.shell-qa-amt').value === '84.50', 'Expected Quick Add amount preserved on cancel');

  // Dock + opens blank modal isolated from Quick Add draft
  const dockPlus = host.querySelector('.shell-dock-plus');
  assert(dockPlus, 'Missing dock + button');
  await act(async () => { dockPlus.click(); });
  const blankModal = host.querySelector('.modal');
  assert(blankModal, 'Expected blank AddExpense modal from dock +');
  const blankDesc = blankModal.querySelector('input[maxlength="200"]');
  const blankAmt = blankModal.querySelector('#expense-amount-input');
  assert(blankDesc?.value === '', `Expected blank modal description, got '${blankDesc?.value}'`);
  assert(blankAmt?.value === '', `Expected blank modal amount, got '${blankAmt?.value}'`);
  const blankChips = [...blankModal.querySelectorAll('.member-chip')];
  assert(blankChips.length === 2 && blankChips.every(c => c.classList.contains('selected')), 'Expected all members selected in blank modal');
  await act(async () => { blankModal.querySelector('.modal-close').click(); });

  // Open via Itemized / More... again and save -> clears Quick Add
  await act(async () => { button('Itemized / More...').click(); });
  const draftModal = host.querySelector('.modal');
  assert(draftModal, 'Expected draft modal to reopen');
  const submitBtn = draftModal.querySelector('button[type="submit"]');
  assert(submitBtn, 'Missing submit button in modal');
  await act(async () => {
    submitBtn.click();
    await new Promise(r => setTimeout(r, 0));
  });

  assert(payloads.length === 1, `Expected 1 saved payload, got ${payloads.length}`);
  assert(payloads[0].description === 'Sushi', `Expected description 'Sushi', got '${payloads[0].description}'`);
  assert(payloads[0].amount === 84.5, `Expected amount 84.5, got ${payloads[0].amount}`);
  assert(JSON.stringify(payloads[0].split_among) === JSON.stringify(['alice']), `Expected split_among ['alice'], got ${JSON.stringify(payloads[0].split_among)}`);
  assert(!host.querySelector('.modal'), 'Expected modal to close after save');
  assert(host.querySelector('.shell-qa-input').value === '', 'Expected Quick Add desc cleared after save');
  assert(host.querySelector('.shell-qa-amt').value === '', 'Expected Quick Add amount cleared after save');
});

await test('Quick Add auto-includes newly added members when set to Everyone, while keeping custom subsets', async () => {
  if (root) {
    await act(async () => { root.unmount(); });
  }
  const renderWithMembers = async (mList) => {
    await act(async () => {
      root.render(
        <I18nProvider initialLang="en">
          <GroupPage
            group={{ name: 'Quick Add Members Test', code: 'QA0003' }}
            members={mList}
            expenses={[]}
            settlements={[]}
            balances={Object.fromEntries(mList.map(m => [m.id, { balance: 0 }]))}
            transactions={[]}
            actor={mList[0]}
            adapter={{ addExpense: async (d) => ({ id: 'x', ...d }) }}
          />
        </I18nProvider>
      );
    });
  };
  const m2 = members;
  const m3 = [...m2, { id: 'carol', name: 'Carol', color: '#16a34a' }];
  const m4 = [...m3, { id: 'dave', name: 'Dave', color: '#f59e0b' }];

  root = createRoot(host);
  await renderWithMembers(m2);
  await setInputEl(host.querySelector('.shell-qa-input'), 'Lunch');
  assert(host.querySelector('.shell-qa-confirm')?.textContent.includes('Everyone (2)'), `Expected Everyone (2), got: ${host.querySelector('.shell-qa-confirm')?.textContent}`);

  await renderWithMembers(m3);
  assert(host.querySelector('.shell-qa-confirm')?.textContent.includes('Everyone (3)'), `Expected Everyone (3), got: ${host.querySelector('.shell-qa-confirm')?.textContent}`);
  assert(host.querySelector('.shell-qa-input')?.value === 'Lunch', 'Expected Quick Add desc preserved when a member is added');

  await act(async () => { host.querySelector('.shell-qa-confirm button').click(); });
  for (const name of ['Bob', 'Carol']) {
    const chip = [...host.querySelectorAll('.shell-quick-add .member-chip')].find(el => el.textContent.includes(name));
    assert(chip, `Missing ${name} chip`);
    await act(async () => { chip.click(); });
  }
  assert(host.querySelector('.shell-qa-confirm button')?.textContent.includes('Alice'), `Expected Alice summary, got: ${host.querySelector('.shell-qa-confirm button')?.textContent}`);

  await renderWithMembers(m4);
  const summaryText = host.querySelector('.shell-qa-confirm button')?.textContent || '';
  assert(summaryText.trim() === 'Alice', `Expected custom subset 'Alice' preserved, got: '${summaryText}'`);
});

window.itemizedRegressionResults = results;
document.getElementById('results').textContent = JSON.stringify(results, null, 2);
