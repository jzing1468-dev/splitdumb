const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'splitdumb.db');
const MAX_CACHED_STMTS = 256;
const SQLITE_HEADER = 'SQLite format 3\0';
const VALID_CHECKPOINT_MODES = new Set(['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE']);

let db = null;
let ready = false;
let dirty = false;
let txDepth = 0;
const stmtCache = new Map();

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT UNIQUE NOT NULL,
    admin_token TEXT,
    passcode TEXT,
    invite_token TEXT,
    invite_enabled INTEGER NOT NULL DEFAULT 1,
    access_version INTEGER NOT NULL DEFAULT 1,
    roster_locked INTEGER NOT NULL DEFAULT 0,
    retention_mode TEXT NOT NULL DEFAULT 'auto_archive',
    default_lang TEXT NOT NULL DEFAULT 'zh',
    base_currency TEXT NOT NULL DEFAULT 'USD',
    currency_mode TEXT NOT NULL DEFAULT 'fixed',
    expenses_updated_at TEXT,
    last_activity_at TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    expenses_done_at TEXT,
    joined_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(group_id, name)
  );

  CREATE TABLE IF NOT EXISTS expenses (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    amount REAL NOT NULL,
    payer_id TEXT NOT NULL REFERENCES members(id),
    split_type TEXT NOT NULL,
    date TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT REFERENCES members(id)
  );

  CREATE TABLE IF NOT EXISTS splits (
    expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES members(id),
    share REAL NOT NULL,
    PRIMARY KEY (expense_id, member_id)
  );

  CREATE TABLE IF NOT EXISTS settlements (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    from_id TEXT NOT NULL REFERENCES members(id),
    to_id TEXT NOT NULL REFERENCES members(id),
    amount REAL NOT NULL,
    settled_currency TEXT,
    settled_amount REAL,
    exchange_rate REAL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_members_group ON members(group_id);
  CREATE INDEX IF NOT EXISTS idx_expenses_group ON expenses(group_id);
  CREATE INDEX IF NOT EXISTS idx_expenses_group_created ON expenses(group_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_splits_expense ON splits(expense_id);
  CREATE INDEX IF NOT EXISTS idx_splits_member ON splits(member_id);
  CREATE INDEX IF NOT EXISTS idx_settlements_group ON settlements(group_id);
  CREATE INDEX IF NOT EXISTS idx_settlements_group_created ON settlements(group_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_groups_code ON groups(code);

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    member_id TEXT REFERENCES members(id),
    member_name TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    changes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_audit_group ON audit_log(group_id);
  CREATE INDEX IF NOT EXISTS idx_audit_group_created ON audit_log(group_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_member ON audit_log(member_id);
  CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_type, entity_id);

  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    author_member_id TEXT REFERENCES members(id),
    author_name TEXT,
    title TEXT,
    body TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT,
    revision INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS idx_notes_group ON notes(group_id);

  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mimetype TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_attachments_expense ON attachments(expense_id);

  CREATE TABLE IF NOT EXISTS settlement_attachments (
    id TEXT PRIMARY KEY,
    settlement_id TEXT NOT NULL REFERENCES settlements(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mimetype TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_settlement_attachments_settlement ON settlement_attachments(settlement_id);

  CREATE TABLE IF NOT EXISTS subgroups (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    member_ids TEXT NOT NULL,
    head_ids TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_subgroups_group ON subgroups(group_id);

  CREATE TABLE IF NOT EXISTS group_admins (
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner',
    added_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (group_id, username)
  );
  CREATE INDEX IF NOT EXISTS idx_group_admins_user ON group_admins(username);
`;

function markDirty() { dirty = true; }

function normalizeArgs(args) {
  return args.map(v => (v === undefined ? null : v));
}

function normalizeRow(row) {
  return row ? { ...row } : null;
}

function getCachedStmt(sql) {
  let stmt = stmtCache.get(sql);
  if (!stmt) {
    if (stmtCache.size >= MAX_CACHED_STMTS) {
      const oldestKey = stmtCache.keys().next().value;
      if (oldestKey !== undefined) stmtCache.delete(oldestKey);
    }
    stmt = db.prepare(sql);
    stmtCache.set(sql, stmt);
  }
  return stmt;
}

function wrapStmt(rawStmt) {
  return {
    run(...args) {
      const info = rawStmt.run(...normalizeArgs(args));
      markDirty();
      return {
        changes: Number(info.changes),
        lastInsertRowid: info.lastInsertRowid != null ? Number(info.lastInsertRowid) : null,
      };
    },
    get(...args) {
      return normalizeRow(rawStmt.get(...normalizeArgs(args)));
    },
    all(...args) {
      return rawStmt.all(...normalizeArgs(args)).map(r => ({ ...r }));
    },
    // No-op kept for backward compatibility with callers written for sql.js.
    free() {},
  };
}

function runOnce(sql, ...args) {
  const info = getCachedStmt(sql).run(...normalizeArgs(args));
  markDirty();
  return {
    changes: Number(info.changes),
    lastInsertRowid: info.lastInsertRowid != null ? Number(info.lastInsertRowid) : null,
  };
}

function getOnce(sql, ...args) {
  return normalizeRow(getCachedStmt(sql).get(...normalizeArgs(args)));
}

function allOnce(sql, ...args) {
  return getCachedStmt(sql).all(...normalizeArgs(args)).map(r => ({ ...r }));
}

function prepare(sql) {
  return wrapStmt(db.prepare(sql));
}

function exec(sql) {
  stmtCache.clear();
  db.exec(sql);
  markDirty();
}

// Re-entrant write transaction helper: outermost uses BEGIN IMMEDIATE so
// concurrent writers serialize cleanly; nested calls use SAVEPOINTs.
function transaction(fn) {
  if (!db) throw new Error('Database not initialized');
  if (txDepth === 0) {
    txDepth = 1;
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* rollback best-effort */ }
      throw err;
    } finally {
      txDepth = 0;
    }
  }
  const depth = ++txDepth;
  const spName = `sp_${depth}`;
  db.exec(`SAVEPOINT ${spName}`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${spName}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
      db.exec(`RELEASE SAVEPOINT ${spName}`);
    } catch { /* savepoint rollback best-effort */ }
    throw err;
  } finally {
    txDepth = depth - 1;
  }
}

// Under WAL mode writes are already durable on COMMIT; saveDb() performs a
// fast non-blocking WAL checkpoint and clears the dirty flag.
function saveDb(mode = 'PASSIVE') {
  if (!db) return;
  const safeMode = VALID_CHECKPOINT_MODES.has(mode) ? mode : 'PASSIVE';
  db.exec(`PRAGMA wal_checkpoint(${safeMode})`);
  dirty = false;
}

// Produce a standalone, plain single-file SQLite snapshot atomically.
function backupTo(destPath) {
  if (!db) throw new Error('Database not initialized');
  const tmpPath = destPath + '.tmp';
  try { fs.unlinkSync(tmpPath); } catch { /* may not exist */ }
  try {
    db.prepare('VACUUM INTO ?').run(tmpPath);
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* may not exist */ }
    throw err;
  }
}

function close() {
  stmtCache.clear();
  txDepth = 0;
  if (db) {
    const handle = db;
    db = null;
    try { handle.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* best-effort */ }
    try { handle.close(); } catch { /* best-effort */ }
  }
  ready = false;
  dirty = false;
}

process.once('exit', () => {
  try { close(); } catch { /* ignore on exit */ }
});

function validateExistingDbFile(dbPath) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    throw new Error(`Database directory does not exist: ${dir}`);
  }
  let stat;
  try {
    stat = fs.statSync(dbPath);
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw new Error(`Failed to read existing database at ${dbPath}: ${e.message}`);
  }
  if (stat.isDirectory()) {
    throw new Error(`Database path is a directory: ${dbPath}`);
  }
  if (stat.size === 0) return;
  if (stat.size < 16) {
    throw new Error(`Invalid SQLite database header at ${dbPath}`);
  }
  let fd = null;
  try {
    fd = fs.openSync(dbPath, 'r');
    const headerBuf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, headerBuf, 0, 16, 0);
    if (bytesRead < 16 || headerBuf.subarray(0, 16).toString('utf8') !== SQLITE_HEADER) {
      throw new Error(`Invalid SQLite database header at ${dbPath}`);
    }
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function safeAlter(sql) {
  try {
    db.exec(sql);
    markDirty();
  } catch {
    // Column already exists
  }
}

async function init() {
  if (db) close();

  validateExistingDbFile(DB_PATH);

  db = new DatabaseSync(DB_PATH);
  // Immediately verify B-tree readability before changing journal mode or schema.
  db.prepare('SELECT count(*) AS c FROM sqlite_master').get();

  // Explicitly disable foreign_keys (Node 26 node:sqlite defaults it ON, unlike
  // sql.js): cleanup paths manually detach/delete rows and tests assert 0.
  const busyTimeoutMs = Math.max(50, parseInt(process.env.DB_BUSY_TIMEOUT_MS || '1000', 10) || 1000);
  db.exec(`
    PRAGMA foreign_keys = OFF;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA wal_autocheckpoint = 250;
    PRAGMA busy_timeout = ${busyTimeoutMs};
    PRAGMA cache_size = -64000;
    PRAGMA temp_store = MEMORY;
  `);

  db.exec(SCHEMA);

  // Legacy ALTER TABLE migrations (idempotent)
  safeAlter('ALTER TABLE groups ADD COLUMN admin_token TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN date_range_start TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN date_range_end TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN nights_data TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN category TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN notes TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN payers_data TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN shares_data TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN itemized_data TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN subgroup_data TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN currency TEXT');
  safeAlter('ALTER TABLE expenses ADD COLUMN original_amount REAL');
  safeAlter('ALTER TABLE expenses ADD COLUMN exchange_rate REAL');
  safeAlter('ALTER TABLE settlements ADD COLUMN settled_currency TEXT');
  safeAlter('ALTER TABLE settlements ADD COLUMN settled_amount REAL');
  safeAlter('ALTER TABLE settlements ADD COLUMN exchange_rate REAL');
  safeAlter('ALTER TABLE members ADD COLUMN venmo_link TEXT');
  safeAlter('ALTER TABLE members ADD COLUMN zelle_handle TEXT');
  safeAlter('ALTER TABLE groups ADD COLUMN expenses_updated_at TEXT');
  safeAlter('ALTER TABLE members ADD COLUMN expenses_done_at TEXT');
  {
    const updInfo = db.prepare(`
      UPDATE groups
      SET expenses_updated_at = (SELECT MAX(e.created_at) FROM expenses e WHERE e.group_id = groups.id)
      WHERE expenses_updated_at IS NULL
        AND EXISTS (SELECT 1 FROM expenses e WHERE e.group_id = groups.id)
    `).run();
    if (Number(updInfo.changes) > 0) markDirty();
  }

  // Legacy cleanup: clear deprecated items_data column if present
  try {
    db.exec('UPDATE expenses SET items_data = NULL WHERE items_data IS NOT NULL');
  } catch { /* Column may not exist */ }

  // Migration: notes author survival + revision
  {
    const cols = new Set(db.prepare('PRAGMA table_info(notes)').all().map(c => c.name));
    if (!cols.has('author_name')) {
      transaction(() => {
        db.exec(`CREATE TABLE notes_new (
          id TEXT PRIMARY KEY,
          group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
          author_member_id TEXT REFERENCES members(id),
          author_name TEXT,
          title TEXT,
          body TEXT NOT NULL,
          pinned INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT,
          revision INTEGER NOT NULL DEFAULT 1
        )`);
        db.exec(`INSERT INTO notes_new (id, group_id, author_member_id, author_name, title, body, pinned, created_at, updated_at, revision)
          SELECT n.id, n.group_id, n.author_member_id, m.name, n.title, n.body, n.pinned, n.created_at, n.updated_at, 1
          FROM notes n LEFT JOIN members m ON n.author_member_id = m.id`);
        db.exec('DROP TABLE notes');
        db.exec('ALTER TABLE notes_new RENAME TO notes');
        db.exec('CREATE INDEX IF NOT EXISTS idx_notes_group ON notes(group_id)');
      });
      markDirty();
    }
  }

  // Migration: Releases 1-3 group utilities
  db.exec(`
    CREATE TABLE IF NOT EXISTS stay (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL UNIQUE REFERENCES groups(id) ON DELETE CASCADE,
      title TEXT,
      address TEXT,
      listing_url TEXT,
      checkin_at TEXT,
      checkout_at TEXT,
      timezone TEXT,
      instructions TEXT,
      parking TEXT,
      wifi TEXT,
      contact_name TEXT,
      contact_phone TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_stay_group ON stay(group_id);

    CREATE TABLE IF NOT EXISTS travel_plans (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES members(id),
      arrival_at TEXT,
      arrival_place TEXT,
      arrival_detail TEXT,
      departure_at TEXT,
      departure_place TEXT,
      pickup_requested INTEGER NOT NULL DEFAULT 0,
      pickup_by TEXT REFERENCES members(id),
      status TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(group_id, member_id)
    );
    CREATE INDEX IF NOT EXISTS idx_travel_plans_group ON travel_plans(group_id);
    CREATE INDEX IF NOT EXISTS idx_travel_plans_member ON travel_plans(member_id);

    CREATE TABLE IF NOT EXISTS lists (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      kind TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_lists_group ON lists(group_id);

    CREATE TABLE IF NOT EXISTS list_items (
      id TEXT PRIMARY KEY,
      list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      assignee_id TEXT REFERENCES members(id),
      done INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_list_items_list ON list_items(list_id);
    CREATE INDEX IF NOT EXISTS idx_list_items_assignee ON list_items(assignee_id);
  `);

  // Migration: Group access, retention, language & currency columns
  const groupCols = [
    ['invite_token', 'TEXT'],
    ['invite_enabled', 'INTEGER NOT NULL DEFAULT 1'],
    ['access_version', 'INTEGER NOT NULL DEFAULT 1'],
    ['roster_locked', 'INTEGER NOT NULL DEFAULT 0'],
    ['retention_mode', "TEXT NOT NULL DEFAULT 'auto_archive'"],
    ['default_lang', "TEXT NOT NULL DEFAULT 'zh'"],
    ['base_currency', "TEXT NOT NULL DEFAULT 'USD'"],
    ['currency_mode', "TEXT NOT NULL DEFAULT 'fixed'"],
    ['last_activity_at', 'TEXT'],
    ['archived_at', 'TEXT'],
  ];
  for (const [col, def] of groupCols) {
    safeAlter(`ALTER TABLE groups ADD COLUMN ${col} ${def}`);
  }

  // Backfill invite_token, last_activity_at, retention_mode, default_lang, base_currency, and currency_mode
  {
    const nowIso = new Date().toISOString();
    const toBackfill = db.prepare(
      'SELECT id, invite_token, last_activity_at, retention_mode, default_lang, base_currency, currency_mode FROM groups WHERE invite_token IS NULL OR last_activity_at IS NULL OR retention_mode IS NULL OR default_lang IS NULL OR base_currency IS NULL OR currency_mode IS NULL'
    ).all();
    if (toBackfill.length > 0) {
      transaction(() => {
        const upd = db.prepare(
          'UPDATE groups SET invite_token = ?, last_activity_at = ?, retention_mode = ?, default_lang = ?, base_currency = ?, currency_mode = ? WHERE id = ?'
        );
        for (const row of toBackfill) {
          const nextToken = row.invite_token || crypto.randomBytes(16).toString('base64url');
          const nextActivity = row.last_activity_at || nowIso;
          const nextRetention = row.retention_mode || 'auto_archive';
          const nextLang = row.default_lang || 'en';
          const nextCurrency = row.base_currency || 'USD';
          const nextCurrencyMode = row.currency_mode === 'variable' ? 'variable' : 'fixed';
          upd.run(nextToken, nextActivity, nextRetention, nextLang, nextCurrency, nextCurrencyMode, row.id);
        }
      });
      markDirty();
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_invite_token ON groups(invite_token)');
  }

  // Migration: group_admins ownership table + backfill legacy groups to Master owner
  db.exec(`
    CREATE TABLE IF NOT EXISTS group_admins (
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      username TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      added_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (group_id, username)
    );
    CREATE INDEX IF NOT EXISTS idx_group_admins_user ON group_admins(username);
  `);
  {
    const masterUser = (process.env.MASTER_ADMIN_USER || 'jzing').trim() || 'jzing';
    const unowned = db.prepare(
      'SELECT g.id FROM groups g WHERE NOT EXISTS (SELECT 1 FROM group_admins ga WHERE ga.group_id = g.id)'
    ).all();
    if (unowned.length > 0) {
      transaction(() => {
        const ins = db.prepare(
          "INSERT OR IGNORE INTO group_admins (group_id, username, role, added_by) VALUES (?, ?, 'owner', 'migration')"
        );
        for (const row of unowned) {
          ins.run(row.id, masterUser);
        }
      });
      markDirty();
    }
  }

  // Ensure any statements prepared during schema migrations don't linger stale.
  stmtCache.clear();
  if (dirty) {
    saveDb('PASSIVE');
  }

  ready = true;
  console.log('Database ready');
  return db;
}

function isBusyError(err) {
  if (!err) return false;
  return err.errcode === 5 || err.errcode === 6 || /database (table )?is locked/i.test(String(err.message || ''));
}

module.exports = {
  init,
  prepare,
  exec,
  runOnce,
  getOnce,
  allOnce,
  transaction,
  saveDb,
  backupTo,
  close,
  isBusyError,
  markDirty,
  isReady: () => ready,
  isDirty: () => dirty,
};
