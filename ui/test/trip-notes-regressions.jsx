import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import GroupInfoSheet from '../src/GroupInfoSheet';
import { I18nProvider } from '../src/i18n';
import '../src/styles.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const host = document.getElementById('test-root');
const results = [];
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

const members = [
  { id: 'm1', name: 'Alice', color: '#2563eb' },
  { id: 'm2', name: 'Bob', color: '#059669' },
  { id: 'm3', name: 'Cara', color: '#d97706' },
  { id: 'm4', name: 'Dan', color: '#e11d48' },
];

const setInput = async (selector, value) => {
  const el = typeof selector === 'string' ? host.querySelector(selector) : selector;
  assert(el, `Missing input: ${selector}`);
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const findBtn = (text) => [...host.querySelectorAll('button')].find(b =>
  b.getClientRects().length && (
    b.textContent.trim() === text ||
    b.getAttribute('aria-label') === text ||
    b.querySelector('.ns-row-title')?.textContent === text
  )
);

const click = async (text) => {
  const el = findBtn(text);
  assert(el, `Missing button: ${text}`);
  await act(async () => { el.click(); });
};

const badgeText = (key) => host.querySelector(`[data-subnav-badge="${key}"]`)?.textContent?.trim() ?? null;
const badgeEl = (key) => host.querySelector(`[data-subnav-badge="${key}"]`);

async function test(name, fn) {
  const root = createRoot(host);
  try {
    await fn(root);
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: error.message });
  } finally {
    await act(async () => { root.unmount(); });
  }
}

await test('Trip subtab indicators reflect empty, populated, all-null stay, and live mutations', async (root) => {
  let seq = 10;
  const adapter = {
    async addNote(data) {
      return { id: `n-${seq++}`, title: data.title || null, body: data.body, pinned: Boolean(data.pinned), author_member_id: 'm1', author_name: 'Alice', revision: 1, created_at: '2026-12-20T12:00:00Z', updated_at: '2026-12-20T12:00:00Z' };
    },
    async addList(data) {
      return { id: `l-${seq++}`, title: data.title, kind: data.kind || null, revision: 1, items: [] };
    },
    async saveTravelPlan(memberId, data) {
      return { id: `p-${seq++}`, member_id: memberId, member_name: members.find(m => m.id === memberId)?.name, ...data, revision: 1 };
    },
  };

  // 1) All empty -> no badges
  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <GroupInfoSheet inline open={true} info={{ stay: null, travel_plans: [], lists: [], counts: {} }} notes={[]} members={members} actor={members[0]} adapter={adapter} />
      </I18nProvider>
    );
  });
  await tick();
  for (const key of ['notes', 'stay', 'lists', 'arrivals']) {
    assert(badgeText(key) === null, `Expected no badge for empty ${key}, got ${badgeText(key)}`);
  }

  // 2) All-null stay object should NOT report filled even if stale counts.stay is truthy
  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <GroupInfoSheet inline open={true} info={{ stay: { id: 's1', title: null, address: '   ' }, travel_plans: [], lists: [], counts: { stay: 1 } }} notes={[]} members={members} actor={members[0]} adapter={adapter} />
      </I18nProvider>
    );
  });
  await tick();
  assert(badgeText('stay') === null, 'All-empty stay object must not show filled check');

  // 3) Populated state
  const populatedInfo = {
    stay: { id: 's1', title: 'Lake House', revision: 1 },
    lists: [
      { id: 'l1', title: 'Groceries', kind: 'buy', revision: 1, items: [] },
      { id: 'l2', title: 'Bring', kind: 'bring', revision: 1, items: [] },
    ],
    travel_plans: [
      { id: 'p1', member_id: 'm1', member_name: 'Alice', arrival_place: 'ORD', revision: 1 },
      { id: 'p2', member_id: 'm2', member_name: 'Bob', arrival_place: 'MDW', revision: 1 },
    ],
    counts: { stay: 1, lists: 2, travel_plans: 2, notes: 2 },
  };
  const populatedNotes = [
    { id: 'n1', title: 'Wi-Fi', body: 'Net: `Lake5G`', pinned: true, author_member_id: 'm1', author_name: 'Alice', revision: 1, created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:00:00Z' },
    { id: 'n2', title: 'Door', body: 'Code 1234', pinned: false, author_member_id: 'm2', author_name: 'Bob', revision: 1, created_at: '2026-12-20T11:00:00Z', updated_at: '2026-12-20T11:00:00Z' },
  ];
  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <GroupInfoSheet inline open={true} info={populatedInfo} notes={populatedNotes} members={members} actor={members[0]} adapter={adapter} />
      </I18nProvider>
    );
  });
  await tick();
  assert(badgeText('notes') === '2', `Expected notes badge 2, got ${badgeText('notes')}`);
  assert(Boolean(badgeEl('stay')?.querySelector('svg')) && badgeEl('stay').classList.contains('is-filled'), `Expected stay SVG check is-filled, got ${badgeEl('stay')?.innerHTML}`);
  assert(badgeText('lists') === '2', `Expected lists badge 2, got ${badgeText('lists')}`);
  assert(badgeText('arrivals') === '2/4', `Expected arrivals badge 2/4, got ${badgeText('arrivals')}`);

  // 4) Live mutations update subtab badges immediately
  await setInput('.ns-quick-input', 'Park behind garage');
  await click('+ Note');
  await tick();
  assert(badgeText('notes') === '3', `Expected notes badge 3 after quick-add, got ${badgeText('notes')}`);

  await click('Lists');
  await click('+ New list');
  await setInput('#ns-new-list-title', 'Checkout');
  await click('Create list');
  await tick();
  assert(badgeText('lists') === '3', `Expected lists badge 3 after creating list, got ${badgeText('lists')}`);

  await click('Arrivals');
  await click('＋ Add');
  await setInput('#ns-plan-arrival-place', 'Train Station');
  await click('Save plan');
  await tick();
  assert(badgeText('arrivals') === '3/4', `Expected arrivals badge 3/4 after adding plan, got ${badgeText('arrivals')}`);
});

await test('Quick-jot omits duplicate title and hides in reader/editor; templates open pre-filled without auto-saving', async (root) => {
  const addCalls = [];
  const adapter = {
    async addNote(data) {
      addCalls.push(data);
      return { id: `q-${addCalls.length}`, title: data.title || null, body: data.body, pinned: Boolean(data.pinned), author_member_id: 'm1', author_name: 'Alice', revision: 1, created_at: '2026-12-20T12:00:00Z', updated_at: '2026-12-20T12:00:00Z' };
    },
  };
  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <GroupInfoSheet inline open={true} info={{ stay: null, travel_plans: [], lists: [], counts: {} }} notes={[]} members={members} actor={members[0]} adapter={adapter} />
      </I18nProvider>
    );
  });
  await tick();

  await setInput('.ns-quick-input', 'Door code is 4321');
  await click('+ Note');
  await tick();
  assert(addCalls.length === 1, `Expected 1 addNote call, got ${addCalls.length}`);
  assert(!Object.hasOwn(addCalls[0], 'title') || !addCalls[0].title, `Quick-jot must not duplicate title: ${JSON.stringify(addCalls[0])}`);
  assert(host.querySelector('.ns-row-title')?.textContent === 'Door code is 4321', 'Quick-jot row title mismatch');
  assert(!host.querySelector('.ns-row-preview'), 'Single-line untitled quick-jot should not duplicate preview line');

  // Opening reader hides quick-jot
  await click('Door code is 4321');
  assert(!host.querySelector('.ns-quick-card'), 'Quick-jot must be hidden in NoteReader');
  await click('← Back');

  // Clicking a template opens editor pre-filled WITHOUT saving
  await click('+ Itinerary');
  assert(addCalls.length === 1, 'Template click must not save immediately');
  assert(!host.querySelector('.ns-quick-card'), 'Quick-jot must be hidden in NoteEditor');
  assert(host.querySelector('#ns-editor-title')?.value === 'Trip Itinerary', 'Template title not pre-filled');
  assert(host.querySelector('#ns-editor-body')?.value.includes('- [ ] Check-in'), 'Template body not pre-filled');

  await click('Save note');
  await tick();
  assert(addCalls.length === 2 && addCalls[1].title === 'Trip Itinerary', 'Saving template draft did not persist');
});

await test('Index strips markdown with checklist progress and Reader toggles checkboxes with expected_revision', async (root) => {
  const note = {
    id: 'n-plan',
    title: 'Packing',
    body: '# Essentials\n- [x] Passport\n- [ ] Charger',
    pinned: false,
    author_member_id: 'm1',
    author_name: 'Alice',
    revision: 1,
    created_at: '2026-12-20T12:00:00Z',
    updated_at: '2026-12-20T12:00:00Z',
  };
  const editCalls = [];
  const adapter = {
    async editNote(id, data) {
      editCalls.push({ id, ...data });
      return { ...note, ...data, revision: note.revision + 1 };
    },
  };
  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <GroupInfoSheet inline open={true} info={{ stay: null, travel_plans: [], lists: [], counts: { notes: 1 } }} notes={[note]} members={members} actor={members[0]} adapter={adapter} />
      </I18nProvider>
    );
  });
  await tick();

  const preview = host.querySelector('.ns-row-preview')?.textContent || '';
  assert(!preview.includes('#') && !preview.includes('- [ ]') && preview.includes('Essentials'), `Preview did not strip markdown: ${preview}`);
  assert(host.querySelector('.ns-check-pill')?.textContent?.includes('1/2'), `Expected 1/2 pill, got ${host.querySelector('.ns-check-pill')?.textContent}`);

  await click('Packing');
  const boxes = [...host.querySelectorAll('.ns-md-checkbox')];
  assert(boxes.length === 2 && boxes[0].checked && !boxes[1].checked, 'Expected 2 checkboxes (checked, unchecked)');
  await act(async () => { boxes[1].click(); });
  await tick();

  assert(editCalls.length === 1, `Expected 1 editNote call, got ${editCalls.length}`);
  assert(editCalls[0].expected_revision === 1, `Expected expected_revision 1, got ${editCalls[0].expected_revision}`);
  assert(editCalls[0].body.includes('- [x] Charger'), `Checklist toggle did not flip line: ${editCalls[0].body}`);
  assert(host.querySelector('.ns-check-pill')?.textContent?.includes('2/2'), 'Reader progress pill did not update to 2/2');
});

await test('Editor formatting toolbar and smart Enter list continuation work cleanly', async (root) => {
  await act(async () => {
    root.render(
      <I18nProvider initialLang="en">
        <GroupInfoSheet inline open={true} info={{ stay: null, travel_plans: [], lists: [], counts: {} }} notes={[]} members={members} actor={members[0]} adapter={{ async addNote(d) { return { id: 'x', ...d, revision: 1 }; } }} />
      </I18nProvider>
    );
  });
  await tick();
  await click('+ New note');

  // Bold wraps selected text
  await setInput('#ns-editor-body', 'hello world');
  const ta = host.querySelector('#ns-editor-body');
  ta.setSelectionRange(6, 11);
  await act(async () => { host.querySelector('.ns-format-btn[title="Bold"]').click(); });
  await tick();
  assert(ta.value === 'hello **world**', `Bold failed: ${ta.value}`);

  // Checklist prefixes current line
  await setInput('#ns-editor-body', 'Pack shoes');
  ta.setSelectionRange(10, 10);
  await act(async () => { host.querySelector('.ns-format-btn[title="Checklist"]').click(); });
  await tick();
  assert(ta.value === '- [ ] Pack shoes', `Checklist prefix failed: ${ta.value}`);

  // Enter continues checklist
  ta.setSelectionRange(ta.value.length, ta.value.length);
  await act(async () => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await tick();
  assert(ta.value === '- [ ] Pack shoes\n- [ ] ', `Enter continuation failed: ${JSON.stringify(ta.value)}`);

  // Enter on empty checklist line exits list
  ta.setSelectionRange(ta.value.length, ta.value.length);
  await act(async () => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await tick();
  assert(ta.value === '- [ ] Pack shoes\n', `Enter exit failed: ${JSON.stringify(ta.value)}`);
});

await test('Chinese (zh) mode localizes Notes, Stay, Lists, and Arrivals without English leaks', async (root) => {
  const note = {
    id: 'n-zh',
    title: '民宿门锁',
    body: '密码 `8888`',
    pinned: true,
    author_member_id: 'm1',
    author_name: 'Alice',
    revision: 1,
    created_at: '2026-12-20T12:00:00Z',
    updated_at: '2026-12-21T12:00:00Z',
  };
  const zhInfo = {
    stay: {
      id: 's1',
      title: '湖边小屋',
      address: '123 Lake Rd',
      instructions: '门口密码 1234',
      parking: '免费车位',
      wifi: 'Lake5G',
      contact_name: '房东',
      updated_at: '2026-12-21T12:00:00Z',
      revision: 1,
    },
    lists: [
      { id: 'l1', title: '超市采购', kind: 'buy', revision: 1, items: [] },
    ],
    travel_plans: [
      {
        id: 'p1',
        member_id: 'm1',
        member_name: 'Alice',
        arrival_at: '2026-12-24T14:00',
        arrival_place: 'SFO',
        pickup_requested: true,
        status: 'on_the_way',
        updated_at: '2026-12-21T12:00:00Z',
        revision: 1,
      },
    ],
    counts: { notes: 1, stay: 1, lists: 1, travel_plans: 1 },
  };
  await act(async () => {
    root.render(
      <I18nProvider initialLang="zh">
        <GroupInfoSheet inline open={true} info={zhInfo} notes={[note]} members={members} actor={members[0]} adapter={{ async editNote(id, d) { return { ...note, ...d, revision: 2 }; } }} />
      </I18nProvider>
    );
  });
  await tick();

  // Notes subtab (Index -> Reader -> Editor)
  const indexText = host.textContent;
  assert(indexText.includes('备注') && indexText.includes('住宿') && indexText.includes('清单') && indexText.includes('行程抵达'), 'Missing Chinese subtab labels');
  assert(indexText.includes('置顶') && indexText.includes('最近更新'), 'Missing Chinese NotesIndex labels');
  for (const leak of ['Recently updated', 'No matching notes', 'Pinned', 'All notes']) {
    assert(!indexText.includes(leak), `Found leaked English string in zh index: ${leak}`);
  }

  await click('民宿门锁');
  const readerText = host.textContent;
  assert(readerText.includes('已置顶') && readerText.includes('编辑于'), 'Missing Chinese NoteReader labels');

  await click('编辑');
  assert(!host.textContent.includes('有未保存的修改'), 'Clean editor should not show unsaved changes');
  await setInput('#ns-editor-body', '密码 `9999`');
  const editorText = host.textContent;
  assert(editorText.includes('保存备注') && editorText.includes('有未保存的修改'), 'Missing Chinese NoteEditor labels');
  assert(!editorText.includes('Unsaved changes'), 'Leaked English "Unsaved changes" in zh editor');

  // Stay subtab
  await click('住宿');
  const stayText = host.querySelector('.ns-stay')?.textContent || '';
  assert(stayText.includes('入住说明') && stayText.includes('停车信息') && stayText.includes('联系人') && stayText.includes('清除住宿'), `Missing Chinese Stay labels: ${stayText}`);
  for (const leak of ['Instructions', 'Parking', 'Contact', 'Clear stay', 'Updated']) {
    assert(!stayText.includes(leak), `Leaked English in zh Stay: ${leak}`);
  }

  // Lists subtab
  await click('清单');
  const listsText = host.querySelector('.ns-lists')?.textContent || '';
  assert(listsText.includes('采购') && listsText.includes('暂无项目') && listsText.includes('勾选完成项目不会自动生成账单'), `Missing Chinese Lists labels: ${listsText}`);
  for (const leak of ['Buy', 'No items yet', 'Checking something off', 'Delete']) {
    assert(!listsText.includes(leak), `Leaked English in zh Lists: ${leak}`);
  }

  // Arrivals subtab
  await click('行程抵达');
  const arrivalsText = host.querySelector('.ns-travel')?.textContent || '';
  assert(arrivalsText.includes('抵达与离开') && arrivalsText.includes('需要接机/接送') && arrivalsText.includes('在路上') && arrivalsText.includes('暂未填写'), `Missing Chinese Arrivals labels: ${arrivalsText}`);
  for (const leak of ['Arrivals & departures', 'Needs pickup', 'On the way', 'Not shared yet', 'No arrival plan yet']) {
    assert(!arrivalsText.includes(leak), `Leaked English in zh Arrivals: ${leak}`);
  }
});

window.tripNotesRegressionResults = results;
document.getElementById('results').textContent = JSON.stringify(results, null, 2);
document.title = results.every(r => r.passed) ? 'PASS trip-notes regressions' : 'FAIL trip-notes regressions';
