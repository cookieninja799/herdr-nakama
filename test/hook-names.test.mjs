import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

test('shipped scripts avoid names React treats as hooks', () => {
  // Keep checking kit JavaScript even before it gets a manifest entry.
  const files = new Set(globSync('kit/**/*.{js,cjs,mjs}'));
  // Installer sources are relative to kit/ and can point outside it.
  const manifests = globSync('kit/manifest.d/*');
  assert.ok(manifests.length, 'expected installer manifests');
  for (const manifest of manifests) {
    for (const line of readFileSync(manifest, 'utf8').split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const [src, dest] = line.split(':');
      if (/\.[cm]?[jt]sx?$/.test(dest)) files.add(join('kit', src));
    }
  }
  assert.ok(files.size, 'expected shipped scripts');
  const violations = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    // Match direct and optional calls, named functions and assigned helpers.
    for (const match of source.matchAll(/\buse[A-Z][\w$]*\s*(?:(?:\?\.\s*)?\(|=(?!=|>))/g)) {
      const line = source.slice(0, match.index).split('\n').length;
      violations.push(`${file}:${line} ${match[0].trim()}`);
    }
  }
  assert.deepEqual(violations, []);
});
