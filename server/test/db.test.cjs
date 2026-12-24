'use strict';
// db.js durability and node:sqlite WAL engine tests: schema/indexes, cached helpers,
// atomic transactions + nested savepoints, checkpoint/backupTo, ENOENT vs corrupt/dir
// init behavior, and legacy sql.js migration compatibility.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

process.env.AUTH_SECRET = 'test-auth-secret';
const DB_PATH = path.join(os.tmpdir(), `splitdumb-db-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;

const db = require('../db');
const DB_JS = path.join(__dirname, '..', 'db.js');

function cleanupDbFiles(base) {
  for (const suffix of ['', '-wal', '-shm', '.tmp', '.snap', '.snap.tmp']) {
    try { fs.unlinkSync(base + suffix); } catch {}
  }
}

// Run a snippet against db.js in a child process with its own DB_PATH.
function childDb(dbPath, snippet) {
  const code = `
    process.env.DB_PATH = ${JSON.stringify(dbPath)};
    const db = require(${JSON.stringify(DB_JS)});
    Promise.resolve((function () { return (${snippet}); })()).then(
      () => { db.close(); console.log('DONE'); },
      e => { try { db.close(); } catch {} console.log('FAIL:' + (e && e.message)); }
    );
  `;
  let out;
  try {
    out = execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', env: process.env });
  } catch (e) {
    out = (e.stdout || '') + (e.stderr || '');
  }
  return out;
}

before(async () => {
  await db.init();
});

after(() => {
  db.close();
  cleanupDbFiles(DB_PATH);
});

test('init creates a fresh WAL database with expected tables, columns, and performance indexes', () => {
  assert.equal(db.getOnce('PRAGMA journal_mode').journal_mode, 'wal');
  assert.equal(db.getOnce('PRAGMA foreign_keys').foreign_keys, 0);

  const tables = new Set(db.allOnce('SELECT name FROM sqlite_master WHERE type = ?', 'table').map(t => t.name));
  for (const t of ['groups', 'members', 'expenses', 'splits', 'settlements', 'audit_log', 'notes', 'attachments', 'settlement_attachments', 'subgroups', 'group_admins']) {
    assert.ok(tables.has(t), `table ${t} exists`);
  }
  const cols = new Set(db.allOnce('PRAGMA table_info(notes)').map(c => c.name));
  for (const c of ['author_member_id', 'author_name', 'revision']) {
    assert.ok(cols.has(c), `notes.${c} exists`);
  }
  const indexes = new Set(db.allOnce('SELECT name FROM sqlite_master WHERE type = ?', 'index').map(i => i.name));
  for (const idx of ['idx_splits_member', 'idx_expenses_group_created', 'idx_settlements_group_created', 'idx_audit_group_created']) {
    assert.ok(indexes.has(idx), `index ${idx} exists`);
  }
});

test('cached helpers return plain objects/null and persist immediately across separate connections', () => {
  db.runOnce('INSERT INTO groups (id, name, code) VALUES (?, ?, ?)', 'g-dbtest', 'DbTest', 'DBTEST');
  assert.equal(db.isDirty(), true);

  const hit = db.getOnce('SELECT id, name, code FROM groups WHERE id = ?', 'g-dbtest');
  assert.equal(Object.getPrototypeOf(hit), Object.prototype);
  assert.deepEqual(hit, { id: 'g-dbtest', name: 'DbTest', code: 'DBTEST' });

  const miss = db.getOnce('SELECT id FROM groups WHERE id = ?', 'does-not-exist');
  assert.equal(miss, null);

  const reader = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const external = reader.prepare('SELECT name FROM groups WHERE id = ?').get('g-dbtest');
    assert.equal(external.name, 'DbTest');
  } finally {
    reader.close();
  }
});

test('transaction commits atomically, rolls back on error, and supports nested savepoints', () => {
  const ret = db.transaction(() => {
    db.runOnce('INSERT INTO groups (id, name, code) VALUES (?, ?, ?)', 'g-tx-ok', 'TxOk', 'TXOK01');
    db.transaction(() => {
      db.runOnce('INSERT INTO members (id, group_id, name, color) VALUES (?, ?, ?, ?)', 'm-tx-ok', 'g-tx-ok', 'Alice', '#fff');
    });
    assert.throws(() => {
      db.transaction(() => {
        db.runOnce('INSERT INTO members (id, group_id, name, color) VALUES (?, ?, ?, ?)', 'm-tx-sp', 'g-tx-ok', 'Bob', '#000');
        throw new Error('savepoint abort');
      });
    }, /savepoint abort/);
    return 'committed';
  });
  assert.equal(ret, 'committed');
  assert.ok(db.getOnce('SELECT id FROM groups WHERE id = ?', 'g-tx-ok'));
  assert.ok(db.getOnce('SELECT id FROM members WHERE id = ?', 'm-tx-ok'));
  assert.equal(db.getOnce('SELECT id FROM members WHERE id = ?', 'm-tx-sp'), null);

  assert.throws(() => {
    db.transaction(() => {
      db.runOnce('INSERT INTO groups (id, name, code) VALUES (?, ?, ?)', 'g-tx-fail', 'TxFail', 'TXFAIL');
      throw new Error('outer abort');
    });
  }, /outer abort/);
  assert.equal(db.getOnce('SELECT id FROM groups WHERE id = ?', 'g-tx-fail'), null);
});

test('saveDb checkpoints WAL and clears dirty; backupTo writes a standalone valid SQLite snapshot', () => {
  db.markDirty();
  assert.equal(db.isDirty(), true);
  db.saveDb();
  assert.equal(db.isDirty(), false);

  const snapPath = DB_PATH + '.snap';
  db.backupTo(snapPath);
  assert.ok(fs.existsSync(snapPath));
  assert.equal(fs.existsSync(snapPath + '.tmp'), false);
  const buf = fs.readFileSync(snapPath);
  assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');

  const check = new DatabaseSync(snapPath, { readOnly: true });
  try {
    assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(check.prepare('SELECT name FROM groups WHERE id = ?').get('g-dbtest').name, 'DbTest');
  } finally {
    check.close();
  }
});

test('init rejects nonexistent parent directory', () => {
  const dbPath = path.join(os.tmpdir(), `no-such-dir-${process.pid}-${Date.now()}`, 'test.db');
  const out = childDb(dbPath, 'db.init()');
  assert.match(out, /FAIL:/);
  assert.doesNotMatch(out, /DONE/);
});

test('init distinguishes ENOENT from other read errors (directory as DB_PATH must throw)', () => {
  const dirPath = fs.mkdtempSync(path.join(os.tmpdir(), 'splitdumb-dirtest-'));
  const out = childDb(dirPath, 'db.init()');
  assert.match(out, /FAIL:/);
  assert.doesNotMatch(out, /DONE/);
  fs.rmdirSync(dirPath);
});

test('init rejects a corrupt DB file without modifying it or creating sidecars', () => {
  const corruptPath = path.join(os.tmpdir(), `splitdumb-corrupt-${process.pid}-${Date.now()}.db`);
  fs.writeFileSync(corruptPath, 'this is definitely not a sqlite database');
  const out = childDb(corruptPath, 'db.init()');
  assert.match(out, /FAIL:/);
  assert.doesNotMatch(out, /DONE/);
  assert.equal(fs.readFileSync(corruptPath).toString(), 'this is definitely not a sqlite database');
  assert.equal(fs.existsSync(corruptPath + '-wal'), false);
  assert.equal(fs.existsSync(corruptPath + '-shm'), false);
  cleanupDbFiles(corruptPath);
});

test('migrates a legacy sql.js notes schema (NOT NULL author_member_id, no author_name/revision) preserving rows and names', async () => {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  raw.run("CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))");
  raw.run("CREATE TABLE members (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, joined_at TEXT NOT NULL DEFAULT (datetime('now')))");
  raw.run("CREATE TABLE notes (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, author_member_id TEXT NOT NULL, title TEXT, body TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT)");
  raw.run("INSERT INTO groups (id, name, code) VALUES ('g1', 'Old', 'OLDONE')");
  raw.run("INSERT INTO members (id, group_id, name, color) VALUES ('m1', 'g1', 'Legacy Alice', '#fff')");
  raw.run("INSERT INTO notes (id, group_id, author_member_id, title, body, pinned) VALUES ('n1', 'g1', 'm1', 'Keep me', 'door code', 1)");
  raw.run("INSERT INTO notes (id, group_id, author_member_id, title, body) VALUES ('n2', 'g1', 'm1', NULL, 'orphan body')");
  const oldPath = path.join(os.tmpdir(), `splitdumb-oldschema-${process.pid}-${Date.now()}.db`);
  fs.writeFileSync(oldPath, Buffer.from(raw.export()));
  raw.close();

  const migrateOut = childDb(oldPath, `db.init().then(() => {
    const names = new Set(db.allOnce('PRAGMA table_info(notes)').map(c => c.name));
    console.log('COLS=' + ['author_name', 'revision'].every(c => names.has(c)));
    console.log('ROWS=' + JSON.stringify(db.allOnce('SELECT id, author_member_id, author_name, title, body, pinned, revision FROM notes ORDER BY id')));
  })`);
  assert.match(migrateOut, /COLS=true/);
  const rowsMatch = migrateOut.match(/ROWS=(.*)/);
  const rows = JSON.parse(rowsMatch[1]);
  assert.equal(rows.length, 2);
  const n1 = rows.find(r => r.id === 'n1');
  assert.equal(n1.title, 'Keep me');
  assert.equal(n1.body, 'door code');
  assert.equal(n1.pinned, 1);
  assert.equal(n1.author_member_id, 'm1');
  assert.equal(n1.author_name, 'Legacy Alice');
  assert.equal(n1.revision, 1);
  cleanupDbFiles(oldPath);
});

test('prepare().free() is idempotent and exec clears cached statements cleanly', () => {
  const stmt = db.prepare('SELECT COUNT(*) as n FROM groups');
  assert.equal(stmt.get().n >= 1, true);
  stmt.free();
  stmt.free();
  assert.equal(db.getOnce('SELECT COUNT(*) as n FROM groups').n >= 1, true);
  db.exec('CREATE TEMP TABLE _t_cache_test (id INTEGER PRIMARY KEY)');
  assert.equal(db.allOnce('SELECT * FROM _t_cache_test').length, 0);
  db.exec('DROP TABLE _t_cache_test');
});
