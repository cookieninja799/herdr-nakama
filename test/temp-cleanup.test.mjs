// The shared temp helper removes every fixture after its own test, even when a
// test fails. Proof: a scratch test file makes two fixtures in two tests, the
// second test fails, a third test looks at the disk, and this file reads what
// the third test saw. The exit handler cannot hide a leak here, because the look
// happens while the child run is still going.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { makeTempDir } from './helpers/temp.mjs';

const HELPER = pathToFileURL(join(import.meta.dirname, 'helpers', 'temp.mjs')).href;

describe('test/helpers/temp.mjs', () => {
  it('removes each fixture after its own test, a failing one included', () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-tempcheck-')));
    try {
      const out = join(scratch, 'seen.json');
      const file = join(scratch, 'child.test.mjs');
      writeFileSync(file, `
import { it } from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
import { makeTempRoot, makeTempDir } from ${JSON.stringify(HELPER)};
const made = [];
it('first fixture', () => { const r = makeTempRoot('nakama-child-one-'); writeFileSync(r + '-herdr.mjs', 'x'); made.push(r, r + '-herdr.mjs'); });
it('second fixture, and it fails', () => { made.push(makeTempDir('nakama-child-two-')); throw new Error('on purpose'); });
it('looks at the disk', () => { writeFileSync(${JSON.stringify(out)}, JSON.stringify(made.map((p) => existsSync(p)))); });
`);
      const env = { ...process.env, TMPDIR: scratch };
      delete env.NODE_TEST_CONTEXT; // the child is its own test run, not a worker of this one
      const r = spawnSync(process.execPath, ['--test', file], { env, encoding: 'utf8' });
      assert.notEqual(r.status, 0, 'the child run must fail, because its second test throws');
      const seen = JSON.parse(readFileSync(out, 'utf8'));
      assert.equal(seen.length, 3, 'the child made three paths');
      assert.deepEqual(seen, [false, false, false], 'every fixture and sibling is gone before the child run ends');
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
});

// Run a test file with a `git` that always fails, and list what it leaves in its temp folder.
function leftWithoutGit(file) {
  const root = makeTempDir('nakama-nogit-');
  const bin = join(root, 'bin');
  const temp = join(root, 'temp');
  mkdirSync(bin);
  mkdirSync(temp);
  writeFileSync(join(bin, 'git'), '#!/bin/sh\necho "stand-in git fails" >&2\nexit 1\n', { mode: 0o755 });
  const env = { ...process.env, TMPDIR: temp, PATH: bin + delimiter + process.env.PATH };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', file], { env, encoding: 'utf8' });
  assert.notEqual(r.status, 0, 'the child run must fail, because its git does');
  assert.match(r.stdout, /stand-in git fails/);
  return readdirSync(temp).filter((name) => name !== 'node-compile-cache');
}

describe('a fixture whose first git call throws leaves nothing', () => {
  it('scratch-repo.mjs', () => {
    const file = join(makeTempDir('nakama-nogit-file-'), 'child.test.mjs');
    const helper = pathToFileURL(join(import.meta.dirname, 'helpers', 'scratch-repo.mjs')).href;
    writeFileSync(file, `
import { it } from 'node:test';
import { createScratchRepo, createTempGitDir } from ${JSON.stringify(helper)};
it('scratch repo', () => { createScratchRepo(); });
it('git dir', () => { createTempGitDir(); });
`);
    assert.deepEqual(leftWithoutGit(file), []);
  });
  for (const name of ['crew-board', 'dispatch-clone', 'dispatch-trust', 'land', 'land-gates', 'land-refusals', 'land-race', 'land-delta-review', 'land-ticket-path', 'land-builder-branch']) {
    it(`${name}.test.mjs`, () => {
      assert.deepEqual(leftWithoutGit(join(import.meta.dirname, `${name}.test.mjs`)), []);
    });
  }
});
