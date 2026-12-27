#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];

function gitFiles(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

const candidateFiles = gitFiles(['ls-files', '--cached', '--others', '--exclude-standard']);

for (const name of ['.env', 'data', 'runtime', 'storage']) {
  if (!existsSync(join(ROOT, name))) continue;
  const tracked = gitFiles(['ls-files', '--cached', '--', name]);
  if (tracked.length) problems.push(`tracked runtime/secret path: ${tracked.slice(0, 5).join(', ')}`);
}

const forbiddenPatterns = [
  { label: 'SQLite runtime file', test: (file) => /\.(sqlite|sqlite3|db)(-wal|-shm)?$/i.test(file) },
  { label: 'private runtime file', test: (file) => /(^|\/)data\/private\//.test(file) },
  { label: 'uploaded media', test: (file) => /(^|\/)(uploads?|library)\//.test(file) && /\.(mp3|flac|wav|ogg|m4a|aac|opus)$/i.test(file) },
  { label: 'backup file', test: (file) => /\.bak(?:[.-]|$)/i.test(file) }
];

for (const file of candidateFiles) {
  for (const rule of forbiddenPatterns) {
    if (rule.test(file)) problems.push(`${rule.label}: ${file}`);
  }
  if (!/\.(js|mjs|cjs|json|md|yml|yaml|html|liq|xml|example|env)$/i.test(file)) continue;
  if (file === 'scripts/check-runtime-artifacts.mjs') continue;
  try {
    const content = readFileSync(join(ROOT, file), 'utf8');
    if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(content)) {
      problems.push(`private key material: ${file}`);
    }
  } catch {}
}

if (problems.length) {
  console.error('Runtime-artifact check failed:');
  for (const problem of [...new Set(problems)]) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`Runtime-artifact check passed (${candidateFiles.length} candidate files).`);
