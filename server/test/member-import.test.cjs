'use strict';
// Member batch-add and local OCR screenshot extraction API contract tests,
// backed by an isolated temp DB_PATH and real HTTP requests against app.listen(0).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTH_SECRET = 'test-auth-secret';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-member-import-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const server = require('../index');
const memberOcr = require('../memberOcr');
const { makeAdminCookie, redeemAs, apiReq } = require('./helpers.cjs');

const SAMPLE_SCREENSHOT =
  '/home/jzing/.gemini/antigravity-cli/brain/5d3b3574-eae2-4b93-a214-c9336431ff17/.user_uploaded/media_1798238047244_085b484b.jpg';
const SAMPLE_WHATSAPP =
  '/home/jzing/.gemini/antigravity-cli/brain/5d3b3574-eae2-4b93-a214-c9336431ff17/scratch/synth_platforms/whatsapp_dark.png';
const UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');

let http;
let baseUrl;
let adminCookie;

function listOcrUploads() {
  if (!fs.existsSync(UPLOADS_DIR)) return [];
  return fs.readdirSync(UPLOADS_DIR).filter((f) => f.startsWith('ocr-'));
}

before(async () => {
  await db.init();
  adminCookie = await makeAdminCookie();
  http = server.app.listen(0, '127.0.0.1');
  await new Promise((r) => http.once('listening', r));
  baseUrl = `http://127.0.0.1:${http.address().port}`;
});

after(async () => {
  memberOcr._setExtractorOverride(null);
  server._resetRateLimiters();
  if (http) await new Promise((r) => http.close(r));
  for (const p of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm', DB_PATH + '.tmp']) {
    try { fs.unlinkSync(p); } catch {}
  }
});

async function createGroup(name = 'Import Trip') {
  const g = await apiReq(baseUrl, 'POST', '/api/v1/groups', { cookie: adminCookie, body: { name } });
  assert.equal(g.status, 201);
  return g.json;
}

test('batch add: unauthenticated -> 401; admin & unlocked member -> 201 with audit log', async () => {
  const g = await createGroup('Batch Happy');
  const unauth = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    body: { names: ['Alice'] },
  });
  assert.equal(unauth.status, 401);

  const memberCookie = (await redeemAs(baseUrl, g.invite_token)).cookie;
  const r1 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    cookie: memberCookie,
    body: { names: ['  Alice  ', 'Bob'] },
  });
  assert.equal(r1.status, 201, JSON.stringify(r1.json));
  assert.deepEqual(r1.json.added.map((m) => m.name), ['Alice', 'Bob']);
  assert.deepEqual(r1.json.skipped, []);

  // Admin add with case-insensitive existing and duplicate names inside batch
  const r2 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    cookie: adminCookie,
    body: { names: ['alice', 'Charlie', 'CHARLIE'] },
  });
  assert.equal(r2.status, 201, JSON.stringify(r2.json));
  assert.deepEqual(r2.json.added.map((m) => m.name), ['Charlie']);
  assert.deepEqual(r2.json.skipped, [
    { name: 'alice', reason: 'already_exists' },
    { name: 'CHARLIE', reason: 'duplicate_in_batch' },
  ]);

  // All duplicates -> 200 with empty added
  const r3 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    cookie: adminCookie,
    body: { names: ['bob', 'ALICE'] },
  });
  assert.equal(r3.status, 200);
  assert.deepEqual(r3.json.added, []);
  assert.equal(r3.json.skipped.length, 2);

  // Verify persistence & audit log
  const grp = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: adminCookie });
  assert.deepEqual(grp.json.members.map((m) => m.name), ['Alice', 'Bob', 'Charlie']);
  const audit = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}/audit`, { cookie: adminCookie });
  const importEntries = audit.json.filter((e) => e.entity_type === 'member' && e.action === 'create' && e.changes?.source === 'import');
  assert.equal(importEntries.length, 3);
});

test('batch add: validation, boundary length 30, roster_locked, and atomic 100-member cap', async () => {
  const g = await createGroup('Batch Rules');
  const memberCookie = (await redeemAs(baseUrl, g.invite_token)).cookie;

  for (const [body, label] of [
    [{}, 'missing names'],
    [{ names: [] }, 'empty array'],
    [{ names: [''] }, 'blank name'],
    [{ names: ['   '] }, 'whitespace name'],
    [{ names: [123] }, 'non-string element'],
    [{ names: ['x'.repeat(31)] }, 'over 30 chars'],
    [{ names: Array.from({ length: 101 }, (_, i) => `M${i}`) }, '101 names'],
  ]) {
    const r = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
      cookie: adminCookie,
      body,
    });
    assert.equal(r.status, 400, `${label} -> 400`);
  }

  // Exact boundary: 30-char name succeeds
  const exact30 = 'a'.repeat(30);
  const ok30 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    cookie: adminCookie,
    body: { names: [exact30] },
  });
  assert.equal(ok30.status, 201);

  // Fill to 99 members total (1 already added above + 98)
  const seed98 = Array.from({ length: 98 }, (_, i) => `Seed${i + 1}`);
  const rSeed = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    cookie: adminCookie,
    body: { names: seed98 },
  });
  assert.equal(rSeed.status, 201);

  // Overflow by 1 (99 + 2 > 100) must reject atomically with 0 inserted
  const overflow = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    cookie: adminCookie,
    body: { names: ['Over1', 'Over2'] },
  });
  assert.equal(overflow.status, 400);
  assert.match(overflow.json.error, /1 slots remaining/);
  const afterOverflow = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: adminCookie });
  assert.equal(afterOverflow.json.members.length, 99);

  // Lock roster: member -> 403, admin -> 201 (fills the 100th slot)
  const lock = await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g.code}/settings`, {
    cookie: adminCookie,
    body: { roster_locked: true },
  });
  assert.equal(lock.status, 200);
  const lockedMember = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    cookie: memberCookie,
    body: { names: ['Last'] },
  });
  assert.equal(lockedMember.status, 403);
  const lockedAdmin = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members/batch`, {
    cookie: adminCookie,
    body: { names: ['Last'] },
  });
  assert.equal(lockedAdmin.status, 201);
  const after100 = await apiReq(baseUrl, 'GET', `/api/v1/groups/${g.code}`, { cookie: adminCookie });
  assert.equal(after100.json.members.length, 100);

  // Single-member route also rejects the 101st member
  const single101 = await apiReq(baseUrl, 'POST', `/api/v1/groups/${g.code}/members`, {
    cookie: adminCookie,
    body: { name: 'TooMany' },
  });
  assert.equal(single101.status, 400);
  assert.match(single101.json.error, /Maximum 100 members/);
});

test('extract-image: auth, roster lock, file validation, spoofed magic bytes, OCR error mapping', async () => {
  const g = await createGroup('Extract Rules');
  const memberCookie = (await redeemAs(baseUrl, g.invite_token)).cookie;

  // Unauth -> 401
  const unauth = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, { method: 'POST' });
  assert.equal(unauth.status, 401);

  // Missing file -> 400
  const noFile = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
    method: 'POST',
    headers: { cookie: memberCookie },
  });
  assert.equal(noFile.status, 400);

  // Reject PDF -> 400
  const pdfForm = new FormData();
  pdfForm.append('screenshot', new Blob([Buffer.from('%PDF-1.4')], { type: 'application/pdf' }), 'doc.pdf');
  const pdfRes = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
    method: 'POST',
    headers: { cookie: memberCookie },
    body: pdfForm,
  });
  assert.equal(pdfRes.status, 400);

  // Spoofed PNG magic bytes -> 400 and cleaned up
  const beforeSpoof = listOcrUploads();
  const spoofForm = new FormData();
  spoofForm.append('screenshot', new Blob([Buffer.from('not-really-a-png')], { type: 'image/png' }), 'fake.png');
  const spoofRes = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
    method: 'POST',
    headers: { cookie: memberCookie },
    body: spoofForm,
  });
  assert.equal(spoofRes.status, 400);
  assert.deepEqual(listOcrUploads(), beforeSpoof);

  // Locked roster -> 403 for member
  await apiReq(baseUrl, 'PATCH', `/api/v1/groups/${g.code}/settings`, {
    cookie: adminCookie,
    body: { roster_locked: true },
  });
  const lockedRes = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
    method: 'POST',
    headers: { cookie: memberCookie },
  });
  assert.equal(lockedRes.status, 403);

  // Invalid OCR mode -> 400 and cleaned up
  const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
  const badModeForm = new FormData();
  badModeForm.append('screenshot', new Blob([validPng], { type: 'image/png' }), 'ok.png');
  badModeForm.append('mode', 'bogus');
  const badModeRes = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
    method: 'POST',
    headers: { cookie: adminCookie },
    body: badModeForm,
  });
  assert.equal(badModeRes.status, 400);
  assert.deepEqual(listOcrUploads(), beforeSpoof);

  // Mocked OCR_BUSY (503) and OCR_TIMEOUT (504)
  try {
    memberOcr._setExtractorOverride(async () => {
      const err = new Error('OCR is busy');
      err.code = 'OCR_BUSY';
      throw err;
    });
    const busyForm = new FormData();
    busyForm.append('screenshot', new Blob([validPng], { type: 'image/png' }), 'ok.png');
    const busyRes = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
      method: 'POST',
      headers: { cookie: adminCookie },
      body: busyForm,
    });
    assert.equal(busyRes.status, 503);

    memberOcr._setExtractorOverride(async () => {
      const err = new Error('Timed out');
      err.code = 'OCR_TIMEOUT';
      throw err;
    });
    const toForm = new FormData();
    toForm.append('screenshot', new Blob([validPng], { type: 'image/png' }), 'ok.png');
    const toRes = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
      method: 'POST',
      headers: { cookie: adminCookie },
      body: toForm,
    });
    assert.equal(toRes.status, 504);
  } finally {
    memberOcr._setExtractorOverride(null);
  }
  assert.deepEqual(listOcrUploads(), beforeSpoof);
});

test('extract-image: real local OCR on sample WeChat screenshot leaves no temp files', { skip: !fs.existsSync(SAMPLE_SCREENSHOT) }, async () => {
  const g = await createGroup('Real OCR');
  const beforeFiles = listOcrUploads();
  const imgBuf = fs.readFileSync(SAMPLE_SCREENSHOT);
  const form = new FormData();
  form.append('screenshot', new Blob([imgBuf], { type: 'image/jpeg' }), 'wechat.jpg');

  const res = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
    method: 'POST',
    headers: { cookie: adminCookie },
    body: form,
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.detected_layout, 'wechat_grid');
  assert.equal(data.expected_count, 10);
  assert.deepEqual(data.warnings, []);
  assert.deepEqual(
    data.members.map((m) => m.name),
    ['Steven...', 'Elliot', 'RoSaLiè', 'JZ', 'Bonnie', '王研', 'NSP阿笛', '马潇玥', 'Venus', 'Jordan...']
  );
  assert.deepEqual(listOcrUploads(), beforeFiles, 'temporary OCR screenshot must be deleted');
});

test('extract-image: auto-detects vertical member list (WhatsApp dark) and resolves ~Alias', { skip: !fs.existsSync(SAMPLE_WHATSAPP) }, async () => {
  const g = await createGroup('WhatsApp OCR');
  const beforeFiles = listOcrUploads();
  const imgBuf = fs.readFileSync(SAMPLE_WHATSAPP);
  const form = new FormData();
  form.append('screenshot', new Blob([imgBuf], { type: 'image/png' }), 'wa.png');
  form.append('mode', 'auto');

  const res = await fetch(`${baseUrl}/api/v1/groups/${g.code}/members/extract-image`, {
    method: 'POST',
    headers: { cookie: adminCookie },
    body: form,
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.detected_layout, 'member_list');
  assert.equal(data.expected_count, 12);
  assert.deepEqual(
    data.members.map((m) => m.name),
    ['Sarah Chen', 'David Kim', 'Mike', 'Priya Patel', 'Lucas Meyer', 'Hannah Wu']
  );
  assert.deepEqual(listOcrUploads(), beforeFiles, 'temporary OCR screenshot must be deleted');
});
