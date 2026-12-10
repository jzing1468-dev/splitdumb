#!/usr/bin/env node
// Dry-run SplitDumb DB migration against an isolated temporary copy of a SQLite snapshot.
// Never modifies the source DB file.
// Usage: node scripts/dry-run-migration.cjs /path/to/backup/splitdumb.db

const fs = require('fs');
const os = require('os');
const path = require('path');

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
  'notes', 'attachments', 'stay', 'travel_plans', 'lists', 'list_items', 'audit_log',
];

async function countTables(db) {
  const counts = {};
  for (const table of TABLES) {
    try {
      const res = db.exec(`SELECT COUNT(*) FROM ${table}`);
      counts[table] = res[0]?.values?.[0]?.[0] ?? 0;
    } catch {
      counts[table] = null; // table did not exist yet
    }
  }
  return counts;
}

(async () => {
  try {
    // 1. Read row counts BEFORE migration using sql.js directly on the temp copy
    const initSqlJs = require(path.resolve(__dirname, '../server/node_modules/sql.js'));
    const SQL = await initSqlJs();
    const rawBefore = new SQL.Database(fs.readFileSync(tmpDb));
    const before = await countTables(rawBefore);
    rawBefore.close();

    // 2. Run actual server/db.js init() against the temp copy
    process.env.DB_PATH = tmpDb;
    const dbMod = require(path.resolve(__dirname, '../server/db.js'));
    const migrated = await dbMod.init();
    const after = await countTables(migrated);

    // 3. Compare counts and verify backfill invariants
    let failed = false;
    console.log('Table row counts (before -> after):');
    for (const table of TABLES) {
      const b = before[table];
      const a = after[table];
      const ok = b === null ? a >= 0 : a === b;
      if (!ok) failed = true;
      console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${table.padEnd(14)} ${String(b ?? '(new)').padStart(6)} -> ${String(a).padStart(6)}`);
    }

    const missingBackfill = migrated.exec(
      'SELECT COUNT(*) FROM groups WHERE invite_token IS NULL OR last_activity_at IS NULL OR retention_mode IS NULL OR default_lang IS NULL'
    )[0]?.values?.[0]?.[0] ?? 0;
    const unownedGroups = migrated.exec(
      'SELECT COUNT(*) FROM groups g WHERE NOT EXISTS (SELECT 1 FROM group_admins ga WHERE ga.group_id = g.id)'
    )[0]?.values?.[0]?.[0] ?? 0;
    const archivedCount = migrated.exec(
      'SELECT COUNT(*) FROM groups WHERE archived_at IS NOT NULL'
    )[0]?.values?.[0]?.[0] ?? 0;

    console.log(`Backfill check: missing_fields=${missingBackfill}, unowned_groups=${unownedGroups}, archived_groups=${archivedCount}`);
    if (missingBackfill > 0 || unownedGroups > 0) {
      console.error('FAIL: Some groups are missing required backfilled fields or owners.');
      failed = true;
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (failed) process.exit(1);
    console.log('Dry-run migration PASSED with zero data loss.');
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    console.error('Dry-run migration FAILED:', err);
    process.exit(1);
  }
})();
