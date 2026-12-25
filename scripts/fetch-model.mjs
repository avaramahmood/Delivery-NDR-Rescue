#!/usr/bin/env node
// Downloads our trained reader (too big for git) from the GitHub release named in config/reader-model.json into
// models/reader, and refuses any file whose checksum differs. Without it the app still runs, on rules only.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const { release, files } = JSON.parse(readFileSync(new URL('../config/reader-model.json', import.meta.url), 'utf8'));
const out = process.env.READER_DIR ?? 'models/reader';
const sha = (b) => createHash('sha256').update(b).digest('hex');

for (const { path, asset, sha256 } of files) {
  const target = join(out, path);
  if (existsSync(target) && sha(readFileSync(target)) === sha256) {
    console.log(`${path}: already here`);
    continue;
  }
  let body;
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(`${release}/${asset}`, { signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      body = Buffer.from(await r.arrayBuffer());
      if (sha(body) !== sha256) throw new Error('checksum does not match');
      break;
    } catch (e) {
      if (attempt === 3) {
        console.error(`${path}: ${e.message}`);
        process.exit(1);
      }
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(`${target}.part`, body);
  renameSync(`${target}.part`, target);
  console.log(`${path}: ${(body.length / 1e6).toFixed(1)} MB, checksum ok`);
}
