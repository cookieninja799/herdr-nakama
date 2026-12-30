import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

const FIXTURES = join(REPO_ROOT, 'test', 'fixtures');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// No word list can tell whether a text shows our own sessions. So the fixtures
// are read whole, and this is the hash of every name and byte in them.
const READ = 'c2cfffcdf49c85ff114c6a0bd6b0eab40938a1cded3448324437c4593e493410';

it('the fixtures are the ones that were read (v1 259)', () => {
  const entries = readdirSync(FIXTURES, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory());
  assert.deepEqual(entries.filter((e) => !e.isFile()).map((e) => e.name), [], 'only regular files belong under test/fixtures/, no symlinks');
  const files = entries
    .map((e) => join(e.parentPath, e.name))
    .sort();
  const now = sha256(files.map((f) => `${relative(FIXTURES, f)}\0${sha256(readFileSync(f))}\n`).join(''));
  assert.equal(now, READ, `A fixture changed. Read the changed fixture whole for anything personal before setting the new hash: READ = ${now}`);
});
