#!/usr/bin/env node
// Safe online WAL-aware SQLite snapshot using node:sqlite VACUUM INTO.
// Reads from a read-only handle so live writers are never blocked and
// uncheckpointed -wal frames are folded atomically into a single file.
//
// Usage: node scripts/backup-db.cjs <src-db-path> <dest-db-path>

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const srcArg = process.argv[2];
const destArg = process.argv[3];

if (!srcArg || !destArg) {
  console.error('Usage: node scripts/backup-db.cjs <src-db-path> <dest-db-path>');
  process.exit(1);
}

const srcDb = path.resolve(srcArg);
const destDb = path.resolve(destArg);

if (srcDb === destDb) {
  console.error('Error: source and destination database paths must differ.');
  process.exit(1);
}

let srcStat;
try {
  srcStat = fs.statSync(srcDb);
} catch (err) {
  console.error(`Error: source DB not accessible (${srcDb}): ${err.message}`);
  process.exit(1);
}
if (!srcStat.isFile()) {
  console.error(`Error: source DB is not a regular file: ${srcDb}`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(destDb), { recursive: true });
const tmpPath = destDb + '.tmp';
try { fs.unlinkSync(tmpPath); } catch { /* may not exist */ }

let src = null;
let check = null;
try {
  src = new DatabaseSync(srcDb, { readOnly: true });
  src.prepare('VACUUM INTO ?').run(tmpPath);
  src.close();
  src = null;

  check = new DatabaseSync(tmpPath, { readOnly: true });
  const integrity = check.prepare('PRAGMA integrity_check').get()?.integrity_check;
  check.close();
  check = null;
  if (integrity !== 'ok') {
    throw new Error(`Integrity check failed: ${integrity}`);
  }

  fs.renameSync(tmpPath, destDb);
  const size = fs.statSync(destDb).size;
  console.log(`Online backup complete: ${destDb} (${size} bytes, integrity=ok)`);
} catch (err) {
  try { src?.close(); } catch { /* ignore */ }
  try { check?.close(); } catch { /* ignore */ }
  try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  console.error(`Backup failed: ${err.message}`);
  process.exit(1);
}
