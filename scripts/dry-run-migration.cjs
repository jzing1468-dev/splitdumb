#!/usr/bin/env node
// Dry-run SplitDumb DB migration against an isolated temporary copy of a SQLite snapshot.
// Never modifies the source DB file.
// Usage: node scripts/dry-run-migration.cjs /path/to/backup/splitdumb.db

const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const srcDb = process.argv[2];
if (!srcDb) {
  console.error('Usage: node scripts/dry-run-migration.cjs <path-to-db-copy>');
  process.exit(1);
}
if (!fs.existsSync(srcDb)) {
  console.error(`Source DB not found: ${srcDb}`);
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitdumb-migrate-dryrun-'));
const tmpDb = path.join(tmpDir, 'splitdumb.db');
fs.copyFileSync(srcDb, tmpDb);

const TABLES = [
  'groups', 'group_admins', 'members', 'expenses', 'splits', 'settlements',
  'notes', 'attachments', 'settlement_attachments', 'subgroups',
  'stay', 'travel_plans', 'lists', 'list_items', 'audit_log',
];

function countTables(getCount) {
  const counts = {};
  for (const table of TABLES) {
    try {
      counts[table] = getCount(`SELECT COUNT(*) AS c FROM ${table}`)?.c ?? 0;
    } catch {
      counts[table] = null; // table did not exist yet
    }
  }
  return counts;
}

(async () => {
  let dbMod = null;
  try {
    // 1. Read row counts BEFORE migration using node:sqlite read-only handle
    const rawBefore = new DatabaseSync(tmpDb, { readOnly: true });
    const before = countTables((sql) => rawBefore.prepare(sql).get());
    rawBefore.close();

    // 2. Run actual server/db.js init() against the temp copy
    process.env.DB_PATH = tmpDb;
    dbMod = require(path.resolve(__dirname, '../server/db.js'));
    await dbMod.init();
    const after = countTables((sql) => dbMod.getOnce(sql));

    // 3. Compare counts and verify backfill invariants + WAL/integrity
    let failed = false;
    console.log('Table row counts (before -> after):');
    for (const table of TABLES) {
      const b = before[table];
      const a = after[table];
      const ok = b === null ? a >= 0 : a === b;
      if (!ok) failed = true;
      console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${table.padEnd(22)} ${String(b ?? '(new)').padStart(6)} -> ${String(a).padStart(6)}`);
    }

    const missingBackfill = dbMod.getOnce(
      'SELECT COUNT(*) AS c FROM groups WHERE invite_token IS NULL OR last_activity_at IS NULL OR retention_mode IS NULL OR default_lang IS NULL OR base_currency IS NULL OR currency_mode IS NULL'
    )?.c ?? 0;
    const unownedGroups = dbMod.getOnce(
      'SELECT COUNT(*) AS c FROM groups g WHERE NOT EXISTS (SELECT 1 FROM group_admins ga WHERE ga.group_id = g.id)'
    )?.c ?? 0;
    const archivedCount = dbMod.getOnce(
      'SELECT COUNT(*) AS c FROM groups WHERE archived_at IS NOT NULL'
    )?.c ?? 0;
    const journalMode = dbMod.getOnce('PRAGMA journal_mode')?.journal_mode;
    const integrity = dbMod.getOnce('PRAGMA integrity_check')?.integrity_check;

    console.log(`Backfill check: missing_fields=${missingBackfill}, unowned_groups=${unownedGroups}, archived_groups=${archivedCount}`);
    console.log(`Engine check: journal_mode=${journalMode}, integrity_check=${integrity}`);
    if (missingBackfill > 0 || unownedGroups > 0 || journalMode !== 'wal' || integrity !== 'ok') {
      console.error('FAIL: Migration invariants or SQLite WAL/integrity checks failed.');
      failed = true;
    }

    dbMod.close();
    dbMod = null;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (failed) process.exit(1);
    console.log('Dry-run migration PASSED with zero data loss.');
  } catch (err) {
    try { dbMod?.close(); } catch { /* ignore */ }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    console.error('Dry-run migration FAILED:', err);
    process.exit(1);
  }
})();
