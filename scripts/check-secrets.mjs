#!/usr/bin/env node
// Blocks a commit if staged changes contain something shaped like a credential.
// Runs as the git pre-commit hook (see README) and can be run by hand: node scripts/check-secrets.mjs
import { execSync } from 'node:child_process';

const PATTERNS = [
  ['Groq key', /gsk_[A-Za-z0-9]{20,}/],
  ['Vercel token', /vcp_[A-Za-z0-9]{20,}/],
  ['GitHub token', /(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,})/],
  ['OpenRouter key', /sk-or-[A-Za-z0-9-]{20,}/],
  ['Anthropic key', /sk-ant-[A-Za-z0-9-]{20,}/],
  ['Render key', /rnd_[A-Za-z0-9]{20,}/],
  ['JWT (e.g. Turso token)', /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['TMS sandbox key', /tms_[a-f0-9]{30,}/],
];

const diff = execSync('git diff --cached -U0 --no-color', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const hits = [];
let file = '';
for (const line of diff.split('\n')) {
  if (line.startsWith('+++ b/')) file = line.slice(6);
  if (!line.startsWith('+') || line.startsWith('+++')) continue;
  for (const [name, re] of PATTERNS) if (re.test(line)) hits.push(`${file}: looks like a ${name}`);
}
if (hits.length) {
  console.error('Refusing to commit, possible secrets:\n  ' + [...new Set(hits)].join('\n  '));
  process.exit(1);
}
console.log('check-secrets: clean');
