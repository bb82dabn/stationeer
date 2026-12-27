#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';

const config = loadConfig();
if (!existsSync(config.dbPath)) {
  console.error(`Database not found at ${config.dbPath}`);
  process.exit(1);
}

await mkdir(config.backupDir, { recursive: true, mode: 0o750 });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const destination = join(config.backupDir, `stationeer-${stamp}.sqlite`);
const db = openDatabase(config.dbPath);
try {
  await db.backup(destination);
  await chmod(destination, 0o600);
} finally {
  db.close();
}

const files = (await readdir(config.backupDir))
  .filter((name) => /^stationeer-.*\.sqlite$/.test(name))
  .map((name) => join(config.backupDir, name));
const detailed = await Promise.all(files.map(async (path) => ({ path, modified: (await stat(path)).mtimeMs })));
detailed.sort((a, b) => b.modified - a.modified);
for (const old of detailed.slice(config.backup.retentionCount)) {
  try { await unlink(old.path); } catch {}
}

console.log(`Backup written: ${destination}`);
