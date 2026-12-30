import { before, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from './helpers/temp.mjs';

// A child says what its stdin is: /dev/null is a character device, a stdin
// pipe is not.
const probe = `process.stdout.write(require('node:fs').fstatSync(0).isCharacterDevice() ? 'none' : 'pipe')`;

// The stand-in test file that the runner runs.
const example = `
  import { execFileSync, execSync, spawnSync } from 'node:child_process';
  import { writeFileSync } from 'node:fs';
  const node = process.execPath;
  const probe = ['-e', ${JSON.stringify(probe)}];
  const command = JSON.stringify(node) + ' -e ' + JSON.stringify(probe[1]);
  const utf8 = { encoding: 'utf8' };
  const set = { stdio: { stdio: 'pipe' }, input: { input: 'x' }, emptyInput: { input: '' } };
  const seen = {
    unset: {
      spawnSync: spawnSync(node, probe, utf8).stdout,
      execFileSync: execFileSync(node, probe, utf8),
      execSync: execSync(command, utf8),
    },
  };
  for (const [name, options] of Object.entries(set)) {
    seen[name] = {
      spawnSync: spawnSync(node, probe, { ...utf8, ...options }).stdout,
      execFileSync: execFileSync(node, probe, { ...utf8, ...options }),
      execSync: execSync(command, { ...utf8, ...options }),
    };
  }
  // Options in the place of the arguments.
  const bare = { ...utf8, cwd: '..' };
  writeFileSync('../bare.sh', '#!/bin/sh\\nif [ -c /dev/stdin ]; then printf none; else printf pipe; fi\\n', { mode: 0o755 });
  seen.noArguments = {
    spawnSync: spawnSync('./bare.sh', bare).stdout,
    execFileSync: execFileSync('./bare.sh', bare),
  };
  // A kit script that a test starts, and the child that script starts.
  writeFileSync('../script.cjs', "process.stdout.write(require('node:child_process').execFileSync(process.execPath, ['-e', " + JSON.stringify(probe[1]) + "]))");
  seen.script = execFileSync(node, ['../script.cjs'], utf8);
  writeFileSync('../seen.json', JSON.stringify(seen));
`;

let seen;

before(() => {
  const root = makeTempDir('quiet-stdin-');
  const repo = join(root, 'repo');
  for (const dir of ['scripts', 'test/helpers']) mkdirSync(join(repo, dir), { recursive: true });
  // A lock of its own: never contend with the parent suite's.
  const lock = "'/tmp/herdr-nakama-tests.lock'";
  const runner = readFileSync(new URL('../scripts/test.mjs', import.meta.url), 'utf8');
  assert.ok(runner.includes(lock));
  writeFileSync(join(repo, 'scripts/test.mjs'), runner.replace(lock, () => JSON.stringify(join(root, 'lock'))));
  copyFileSync(new URL('helpers/quiet-stdin.mjs', import.meta.url), join(repo, 'test/helpers/quiet-stdin.mjs'));
  writeFileSync(join(repo, 'test/example.test.mjs'), example);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [join(repo, 'scripts/test.mjs')], {
    env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  seen = JSON.parse(readFileSync(join(root, 'seen.json'), 'utf8'));
});

const all = value => ({ spawnSync: value, execFileSync: value, execSync: value });

it('gives a sync child with no stdio and no input no stdin pipe', () => {
  assert.deepEqual(seen.unset, all('none'));
  assert.deepEqual(seen.noArguments, { spawnSync: 'none', execFileSync: 'none' });
});

it('leaves a sync child that sets stdio or input alone', () => {
  for (const name of ['stdio', 'input', 'emptyInput']) assert.deepEqual(seen[name], all('pipe'), name);
});

it('does not reach a script that a test starts', () => {
  assert.equal(seen.script, 'pipe');
});
