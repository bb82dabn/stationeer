#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(ENGINE_ROOT, '..');
const targets = [join(ENGINE_ROOT, 'src'), join(ENGINE_ROOT, 'scripts'), join(REPO_ROOT, 'scripts'), join(REPO_ROOT, 'web')];

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'data') continue;
      walk(full, files);
    } else if (/\.(m?js)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

const files = targets.flatMap((dir) => walk(dir));
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    console.error(`Syntax check failed: ${file}`);
    console.error(err.stderr?.toString() || err.message);
    process.exit(1);
  }
}
console.log(`Syntax check passed (${files.length} files).`);
