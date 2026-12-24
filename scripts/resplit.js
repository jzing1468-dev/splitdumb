#!/usr/bin/env node
// One-time migration: repair stored splits whose shares don't sum to the expense amount.
//
// Root cause: calculateSplits had rounding bugs where negative remainder was never
// distributed (equal/shares) or no remainder handling existed at all (percentage).
// Expenses stored before the fix (core/src/splits.{js,cjs}) carry ±cent residuals,
// which accumulate into group balances that can never sum to zero ("unsettleable").
//
// Run:  node scripts/resplit.js [--db /path/to/splitdumb.db] [--dry]
// The backend service MUST be stopped cleanly before running this script so no
// active -wal or -shm sidecar files remain on disk.

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
let dbArg = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--db') {
    if (!args[i + 1]) {
      console.error('Error: --db requires a file path.');
      process.exit(1);
    }
    dbArg = args[++i];
  } else if (args[i].startsWith('--db=')) {
    dbArg = args[i].slice('--db='.length);
  }
}

const DB_PATH = path.resolve(dbArg || path.join(__dirname, '..', 'server', 'splitdumb.db'));

if (!fs.existsSync(DB_PATH)) {
  console.error(`Error: database file not found: ${DB_PATH}`);
  process.exit(1);
}

const walPath = DB_PATH + '-wal';
const shmPath = DB_PATH + '-shm';
if (fs.existsSync(walPath) || fs.existsSync(shmPath)) {
  console.error(
    `Error: active or uncheckpointed WAL sidecar detected (${walPath} / ${shmPath}).\n` +
    'Stop the SplitDumb backend cleanly first so SQLite checkpoints and removes -wal/-shm before running resplit.js.'
  );
  process.exit(1);
}

const db = new DatabaseSync(DB_PATH, { readOnly: DRY });
try {
  const expenses = db.prepare('SELECT id, description, amount FROM expenses').all();
  const selectSplits = db.prepare(
    'SELECT member_id, share FROM splits WHERE expense_id = ? ORDER BY share DESC, member_id'
  );
  const updateSplit = DRY
    ? null
    : db.prepare('UPDATE splits SET share = ? WHERE expense_id = ? AND member_id = ?');

  let fixed = 0;
  let totalCents = 0;
  const changes = [];

  if (!DRY) db.exec('BEGIN IMMEDIATE');
  try {
    for (const { id, description: desc, amount } of expenses) {
      const rows = selectSplits.all(id);
      if (rows.length === 0) continue;

      const sumShares = rows.reduce((s, r) => s + r.share, 0);
      const diffCents = Math.round(amount * 100) - Math.round(sumShares * 100);
      if (diffCents === 0) continue;

      const dir = diffCents > 0 ? 0.01 : -0.01;
      const steps = Math.min(Math.abs(diffCents), rows.length);
      for (let i = 0; i < steps; i++) {
        const { member_id: memberId, share } = rows[i];
        const newShare = Math.round((share + dir) * 100) / 100;
        if (!DRY) updateSplit.run(newShare, id, memberId);
      }
      fixed++;
      totalCents += Math.abs(diffCents);
      changes.push(`  ${desc} ($${amount.toFixed(2)}): diff ${diffCents > 0 ? '+' : ''}${(diffCents / 100).toFixed(2)} -> adjusted ${steps} member(s)`);
    }

    if (changes.length) console.log('Expenses repaired:');
    changes.forEach(c => console.log(c));
    console.log(`\n${DRY ? '[DRY RUN] ' : ''}${fixed} expense(s) repaired, ${totalCents} cent(s) redistributed total.`);

    if (DRY) {
      console.log('Sanity check skipped (dry run).');
    } else {
      let bad = 0;
      const selectCheck = db.prepare('SELECT share FROM splits WHERE expense_id = ?');
      for (const { id, description: desc, amount } of expenses) {
        const rows = selectCheck.all(id);
        const diff = Math.round(amount * 100) - Math.round(rows.reduce((s, r) => s + r.share, 0) * 100);
        if (diff !== 0) {
          bad++;
          console.log(`STILL OFF: ${desc} by ${diff}c`);
        }
      }
      if (bad > 0) {
        db.exec('ROLLBACK');
        console.log(`SANITY FAIL: ${bad} expense(s) still off (rolled back)`);
        process.exitCode = 1;
      } else {
        db.exec('COMMIT');
        console.log('Sanity check: all expenses balanced.');
      }
    }
  } catch (err) {
    if (!DRY) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    }
    throw err;
  }
} finally {
  db.close();
}
