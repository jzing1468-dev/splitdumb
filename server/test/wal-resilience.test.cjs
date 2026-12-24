'use strict';
// WAL operational resilience tests:
//  1) SIGKILL crash recovery vs naive raw cp data loss vs online scripts/backup-db.cjs snapshot.
//  2) scripts/resplit.js refuses active -wal/-shm sidecars and repairs offline DBs safely.
//  3) Multi-process SQLITE_BUSY fast-fail (503), concurrent WAL reads (200), no Express 4 crash,
//     no orphan files on failed upload, and no premature file unlink on rolled-back delete.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const DB_JS = path.resolve(__dirname, '..', 'db.js');
const BACKUP_SCRIPT = path.resolve(__dirname, '..', '..', 'scripts', 'backup-db.cjs');
const RESPLIT_SCRIPT = path.resolve(__dirname, '..', '..', 'scripts', 'resplit.js');
const INDEX_JS = path.resolve(__dirname, '..', 'index.js');
const { makeAdminCookie } = require('./helpers.cjs');

function waitForLine(stream, pattern, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${pattern}; got: ${buf}`));
    }, timeoutMs);
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      if (pattern.test(buf)) {
        cleanup();
        resolve(buf);
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      stream.off('data', onData);
    };
    stream.on('data', onData);
  });
}

test('online backup-db.cjs captures uncheckpointed WAL writes and SIGKILL recovers 100%', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitdumb-wal-backup-'));
  const liveDb = path.join(dir, 'live.db');
  const naiveCopy = path.join(dir, 'naive.db');
  const onlineSnap = path.join(dir, 'online.db');
  const child = spawn(process.execPath, ['-e', `
    process.env.DB_PATH = ${JSON.stringify(liveDb)};
    const db = require(${JSON.stringify(DB_JS)});
    db.init().then(() => {
      db.transaction(() => {
        db.runOnce('INSERT INTO groups (id, name, code) VALUES (?, ?, ?)', 'g-wal', 'WalTrip', 'WAL999');
      });
      console.log('LIVE_READY');
      setInterval(() => {}, 1000);
    });
  `], { stdio: ['ignore', 'pipe', 'pipe'] });

  try {
    await waitForLine(child.stdout, /LIVE_READY/);
    assert.equal(fs.existsSync(liveDb + '-wal'), true, 'WAL sidecar should exist while writer is live');

    // Naive copy of .db only omits uncheckpointed WAL frames
    fs.copyFileSync(liveDb, naiveCopy);
    // Online WAL-safe backup folds committed WAL frames into a standalone file
    execFileSync(process.execPath, [BACKUP_SCRIPT, liveDb, onlineSnap], { encoding: 'utf8' });

    // Crash the writer abruptly with SIGKILL
    const exited = new Promise(resolve => child.once('exit', (code, sig) => resolve({ code, sig })));
    child.kill('SIGKILL');
    const exitInfo = await exited;
    assert.equal(exitInfo.sig, 'SIGKILL');

    const naive = new DatabaseSync(naiveCopy, { readOnly: true });
    try {
      assert.equal(naive.prepare('SELECT id FROM groups WHERE id = ?').get('g-wal'), undefined);
    } finally {
      naive.close();
    }

    const snap = new DatabaseSync(onlineSnap, { readOnly: true });
    try {
      assert.equal(snap.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(snap.prepare('SELECT code FROM groups WHERE id = ?').get('g-wal')?.code, 'WAL999');
    } finally {
      snap.close();
    }
    assert.equal(fs.existsSync(onlineSnap + '.tmp'), false);

    // Restarting db.init() after SIGKILL recovers the committed WAL row cleanly
    const recoverOut = execFileSync(process.execPath, ['-e', `
      process.env.DB_PATH = ${JSON.stringify(liveDb)};
      const db = require(${JSON.stringify(DB_JS)});
      db.init().then(() => {
        console.log('RECOVERED=' + (db.getOnce('SELECT code FROM groups WHERE id = ?', 'g-wal')?.code || ''));
        db.close();
      });
    `], { encoding: 'utf8' });
    assert.match(recoverOut, /RECOVERED=WAL999/);
    assert.equal(fs.existsSync(liveDb + '-wal'), false, 'clean close removes -wal');
    assert.equal(fs.existsSync(liveDb + '-shm'), false, 'clean close removes -shm');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scripts/resplit.js refuses active WAL sidecars and repairs offline DBs safely', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitdumb-resplit-'));
  const dbPath = path.join(dir, 'test.db');

  // Seed DB via db.js, then leave a simulated -wal sidecar
  execFileSync(process.execPath, ['-e', `
    process.env.DB_PATH = ${JSON.stringify(dbPath)};
    const db = require(${JSON.stringify(DB_JS)});
    db.init().then(() => {
      db.runOnce('INSERT INTO groups (id, name, code) VALUES (?, ?, ?)', 'g1', 'G', 'RSPLIT');
      db.runOnce('INSERT INTO members (id, group_id, name, color) VALUES (?, ?, ?, ?)', 'm1', 'g1', 'A', '#111');
      db.runOnce('INSERT INTO members (id, group_id, name, color) VALUES (?, ?, ?, ?)', 'm2', 'g1', 'B', '#222');
      db.runOnce('INSERT INTO expenses (id, group_id, description, amount, payer_id, split_type, date) VALUES (?, ?, ?, ?, ?, ?, ?)',
        'e1', 'g1', 'OffByCent', 10, 'm1', 'equal', '2026-12-24');
      db.runOnce('INSERT INTO splits (expense_id, member_id, share) VALUES (?, ?, ?)', 'e1', 'm1', 5);
      db.runOnce('INSERT INTO splits (expense_id, member_id, share) VALUES (?, ?, ?)', 'e1', 'm2', 4.99);
      db.close();
    });
  `]);

  try {
    fs.writeFileSync(dbPath + '-wal', 'fake-wal');
    assert.throws(() => {
      execFileSync(process.execPath, [RESPLIT_SCRIPT, '--db', dbPath, '--dry'], { stdio: 'pipe' });
    }, (err) => {
      assert.match(String(err.stderr || ''), /WAL/i);
      return true;
    });
    fs.unlinkSync(dbPath + '-wal');

    const out = execFileSync(process.execPath, [RESPLIT_SCRIPT, '--db', dbPath], { encoding: 'utf8' });
    assert.match(out, /1 expense\(s\) repaired/);
    assert.match(out, /all expenses balanced/);

    const verify = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const total = verify.prepare('SELECT ROUND(SUM(share), 2) AS total FROM splits WHERE expense_id = ?').get('e1').total;
      assert.equal(total, 10);
    } finally {
      verify.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLITE_BUSY fast-fails writes with 503 while WAL reads return 200 and files stay intact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitdumb-busy-'));
  const dbPath = path.join(dir, 'busy.db');
  const uploadsDir = path.resolve(__dirname, '..', 'uploads');
  const secret = 'wal-busy-test-secret';
  const adminCookie = await makeAdminCookie(secret);

  const serverChild = spawn(process.execPath, ['-e', `
    process.env.DB_PATH = ${JSON.stringify(dbPath)};
    process.env.AUTH_SECRET = ${JSON.stringify(secret)};
    process.env.DB_BUSY_TIMEOUT_MS = '150';
    process.env.PORT = '0';
    const db = require(${JSON.stringify(DB_JS)});
    const { app } = require(${JSON.stringify(INDEX_JS)});
    db.init().then(() => {
      const s = app.listen(0, '127.0.0.1', () => {
        console.log('PORT=' + s.address().port);
      });
    });
  `], { stdio: ['ignore', 'pipe', 'pipe'] });

  let locker = null;
  let uploadedPathList = [];
  const snapshotUploads = () => new Set(fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir) : []);

  try {
    const out = await waitForLine(serverChild.stdout, /PORT=\d+/);
    const port = Number(out.match(/PORT=(\d+)/)[1]);
    const base = `http://127.0.0.1:${port}`;
    const api = async (method, url, body, headers = {}) => {
      const res = await fetch(`${base}${url}`, {
        method,
        headers: {
          cookie: adminCookie,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => null);
      return { status: res.status, json };
    };

    const g = await api('POST', '/api/v1/groups', { name: 'BusyTrip' });
    assert.equal(g.status, 201);
    const code = g.json.code;
    const m = await api('POST', `/api/v1/groups/${code}/members`, { name: 'Alice' });
    assert.equal(m.status, 201);
    const exp = await api('POST', `/api/v1/groups/${code}/expenses`, {
      description: 'Hotel', amount: 100, payer_id: m.json.id, split_type: 'equal',
    }, { 'x-member-id': m.json.id });
    assert.equal(exp.status, 201);

    const beforeUpload = snapshotUploads();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const form1 = new FormData();
    form1.append('receipt', new Blob([png], { type: 'image/png' }), 'keep.png');
    const attRes = await fetch(`${base}/api/v1/groups/${code}/expenses/${exp.json.id}/attachments`, {
      method: 'POST', headers: { cookie: adminCookie, 'x-member-id': m.json.id }, body: form1,
    });
    assert.equal(attRes.status, 201);
    const att = await attRes.json();
    const afterUpload = snapshotUploads();
    const createdFiles = [...afterUpload].filter(f => !beforeUpload.has(f));
    assert.equal(createdFiles.length, 1);
    uploadedPathList = createdFiles.map(f => path.join(uploadsDir, f));

    // Hold an external uncommitted write lock
    locker = spawn(process.execPath, ['-e', `
      const { DatabaseSync } = require('node:sqlite');
      const d = new DatabaseSync(${JSON.stringify(dbPath)});
      d.exec('BEGIN IMMEDIATE');
      d.prepare('UPDATE groups SET name = name WHERE code = ?').run(${JSON.stringify(code)});
      console.log('LOCKED');
      process.stdin.resume();
      process.stdin.on('end', () => {
        try { d.exec('ROLLBACK'); } catch {}
        d.close();
        process.exit(0);
      });
    `], { stdio: ['pipe', 'pipe', 'pipe'] });
    await waitForLine(locker.stdout, /LOCKED/);

    // 1. WAL read succeeds immediately with 200 despite external write lock
    const readRes = await api('GET', `/api/v1/groups/${code}`);
    assert.equal(readRes.status, 200);

    // 2. Write fails fast with 503 (< 1000 ms)
    const t0 = Date.now();
    const writeRes = await api('POST', `/api/v1/groups/${code}/expenses`, {
      description: 'Blocked', amount: 20, payer_id: m.json.id, split_type: 'equal',
    }, { 'x-member-id': m.json.id });
    assert.equal(writeRes.status, 503);
    assert.match(writeRes.json.error, /busy/i);
    assert.ok(Date.now() - t0 < 1000, 'should fail fast well under 1s');

    // 3. Async DELETE expense with attachment returns 503 without crashing and preserves file on disk
    const delRes = await api('DELETE', `/api/v1/groups/${code}/expenses/${exp.json.id}`, undefined, { 'x-member-id': m.json.id });
    assert.equal(delRes.status, 503);
    assert.equal(fs.existsSync(uploadedPathList[0]), true, 'rolled-back delete must not unlink file');
    const fileStillThere = await fetch(`${base}/api/v1/groups/${code}/attachments/${att.id}/file`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(fileStillThere.status, 200);

    // 4. Upload during lock returns 503 and leaves zero orphan files
    const snapBeforeFail = snapshotUploads();
    const form2 = new FormData();
    form2.append('receipt', new Blob([png], { type: 'image/png' }), 'orphan.png');
    const failUp = await fetch(`${base}/api/v1/groups/${code}/expenses/${exp.json.id}/attachments`, {
      method: 'POST', headers: { cookie: adminCookie, 'x-member-id': m.json.id }, body: form2,
    });
    assert.equal(failUp.status, 503);
    assert.deepEqual([...snapshotUploads()].filter(f => !snapBeforeFail.has(f)), [], 'no orphan upload file left on 503');

    // Release external lock; retries succeed immediately and clean up attachment file
    const lockerExit = new Promise(resolve => locker.once('exit', resolve));
    locker.stdin.end();
    await lockerExit;
    locker = null;

    const retryWrite = await api('POST', `/api/v1/groups/${code}/expenses`, {
      description: 'AfterUnlock', amount: 25, payer_id: m.json.id, split_type: 'equal',
    }, { 'x-member-id': m.json.id });
    assert.equal(retryWrite.status, 201);

    const retryDel = await api('DELETE', `/api/v1/groups/${code}/expenses/${exp.json.id}`, undefined, { 'x-member-id': m.json.id });
    assert.equal(retryDel.status, 200);
    assert.equal(fs.existsSync(uploadedPathList[0]), false, 'committed delete removes file after commit');
    uploadedPathList = [];
  } finally {
    if (locker && locker.exitCode === null) locker.kill('SIGKILL');
    if (serverChild.exitCode === null) serverChild.kill('SIGTERM');
    await new Promise(resolve => (serverChild.exitCode !== null ? resolve() : serverChild.once('exit', resolve)));
    for (const p of uploadedPathList) { try { fs.unlinkSync(p); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
