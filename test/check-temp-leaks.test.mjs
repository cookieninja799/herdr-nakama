// scripts/check-temp-leaks.sh says "clean" only when it could look.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from './helpers/temp.mjs';

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'check-temp-leaks.sh');

function check(args, env = {}) {
  const r = spawnSync('bash', [SCRIPT, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(r.error, undefined);
  return { status: r.status, out: r.stdout + r.stderr };
}

describe('scripts/check-temp-leaks.sh', () => {
  it('fails, and runs no test command, when mktemp fails', () => {
    // A fake mktemp: on macOS the real one ignores a TMPDIR that does not exist.
    const dir = makeTempDir('nakama-leakcheck-');
    writeFileSync(join(dir, 'mktemp'), '#!/bin/sh\necho "mktemp: on purpose" >&2\nexit 1\n', { mode: 0o755 });
    const ran = join(dir, 'ran');
    const { status, out } = check(['touch', ran], { PATH: `${dir}:${process.env.PATH}` });
    assert.equal(status, 2, out);
    assert.match(out, /cannot make a temp folder/);
    assert.doesNotMatch(out, /TMPDIR is clean/);
    assert.equal(existsSync(ran), false, 'the test command must not run');
  });

  it('fails when find cannot read the folder', () => {
    const { status, out } = check(['sh', '-c', 'rm -rf "$TMPDIR"']);
    assert.equal(status, 2, out);
    assert.match(out, /cannot list/);
    assert.doesNotMatch(out, /TMPDIR is clean/);
  });

  // Guards: these three pass before the change too, and hold the old behaviour.
  it('says clean and exits 0 when only the compile cache is left', () => {
    const { status, out } = check(['sh', '-c', 'mkdir "$TMPDIR/node-compile-cache"']);
    assert.equal(status, 0, out);
    assert.match(out, /TMPDIR is clean/);
  });

  it('names what is left and exits 1 on a leak', () => {
    const { status, out } = check(['sh', '-c', 'mkdir "$TMPDIR/leaked-folder"']);
    assert.equal(status, 1, out);
    assert.match(out, /1 top-level entries left in TMPDIR:\nleaked-folder\n/);
    assert.doesNotMatch(out, /TMPDIR is clean/);
  });

  it('exits 2 when the test command fails', () => {
    const { status, out } = check(['false']);
    assert.equal(status, 2, out);
    assert.match(out, /the test command failed \(exit 1\)/);
  });
});
