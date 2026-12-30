import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from './helpers/temp.mjs';
import { suitePath } from '../scripts/test.mjs';

// Resolve Git before setting the fixture TMPDIR so xcrun caches outside it.
const path = suitePath(process.env.PATH);
const runner = new URL('../scripts/test.mjs', import.meta.url);

function run(root, name, source, { unlocked = false, env: extraEnv = {}, before, umask, prefix = [] } = {}) {
  const repo = join(root, name);
  mkdirSync(join(repo, 'test'), { recursive: true });
  writeFileSync(join(repo, 'test/example.test.mjs'), source);
  const scripts = join(repo, 'scripts');
  mkdirSync(scripts);
  const lock = "'/tmp/herdr-nakama-tests.lock'";
  const wrapper = readFileSync(runner, 'utf8');
  assert.ok(wrapper.includes(lock));
  const copy = wrapper.replace(lock, () => JSON.stringify(join(root, 'lock')));
  writeFileSync(join(scripts, 'test.mjs'), copy);
  if (unlocked) mkdirSync(join(root, 'lock'), { recursive: true });
  before?.(root, repo);
  const temp = join(repo, 'temp');
  mkdirSync(temp);
  const env = { ...process.env, TMPDIR: temp, PATH: path, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  if (!('NODE_OPTIONS' in extraEnv)) delete env.NODE_OPTIONS;
  const entry = join(scripts, 'test.mjs');
  if (umask) prefix = ['/bin/sh', '-c', 'umask "$1" && shift && exec "$@"', 'sh', umask];
  const [command, ...args] = [...prefix, process.execPath, entry];
  const child = spawn(command, args, {
    cwd: repo, env, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve({
      code,
      stdout,
      stderr,
      output: stdout + stderr,
      left: readdirSync(temp),
    }));
  });
}

function reportPathFrom(output) {
  const match = output.match(/full report in (\S+)/);
  assert.ok(match, `expected printed report path in:\n${output}`);
  return match[1];
}

it('prints under 2 KB for a passing suite of 200 tests and leaves no temp leak', async () => {
  const root = makeTempDir('test-output-');
  const source = [
    "import { it } from 'node:test';",
    ...Array.from({ length: 200 }, (_, i) => `it('passing test number ${i} with a descriptive name', () => {});`),
  ].join('\n');
  const result = await run(root, 'pass200', source);
  assert.equal(result.code, 0, result.output);
  assert.ok(Buffer.byteLength(result.output) < 2048, `expected < 2048 bytes, got ${Buffer.byteLength(result.output)}:\n${result.output}`);
  assert.equal(result.stdout.match(/\./g)?.length, 200);
  assert.deepEqual(result.left, []);
});

it('prints a failing test name, error and place in terminal output without passing names', async () => {
  const root = makeTempDir('test-output-');
  const source = `
    import { it } from 'node:test';
    import assert from 'node:assert/strict';
    it('quiet passing case', () => {});
    it('boom case', () => { assert.equal(1, 2); });
  `;
  const result = await run(root, 'fail', source);
  assert.equal(result.code, 1, result.output);
  assert.doesNotMatch(result.stdout, /quiet passing case/);
  assert.match(result.stdout, /boom case/);
  assert.match(result.stdout, /ERR_ASSERTION|1 !== 2/);
  assert.match(result.stdout, /example\.test\.mjs:\d+/);
});

it('writes the full report including passing test names to the printed path', async () => {
  const root = makeTempDir('test-output-');
  const source = `
    import { it } from 'node:test';
    it('first passing alpha', () => {});
    it('second passing beta', () => {});
  `;
  const result = await run(root, 'report', source);
  assert.equal(result.code, 0, result.output);
  const path = reportPathFrom(result.output);
  assert.ok(existsSync(path), `report file missing: ${path}`);
  const content = readFileSync(path, 'utf8');
  assert.match(content, /first passing alpha/);
  assert.match(content, /second passing beta/);
  assert.match(content, /tests 2/);
  assert.match(content, /pass 2/);
});

it('overwrites one report file across runs instead of piling up', async () => {
  const root = makeTempDir('test-output-');
  const first = await run(root, 'one', `import { it } from 'node:test'; it('stale run one', () => {});`);
  const second = await run(root, 'two', `import { it } from 'node:test'; it('fresh run two', () => {});`);
  assert.equal(first.code, 0, first.output);
  assert.equal(second.code, 0, second.output);
  const path1 = reportPathFrom(first.output);
  const path2 = reportPathFrom(second.output);
  assert.equal(path1, path2);
  const content = readFileSync(path2, 'utf8');
  assert.match(content, /fresh run two/);
  assert.doesNotMatch(content, /stale run one/);
});

it('writes separate report files when running without the lock', async () => {
  const root = makeTempDir('test-output-');
  const [first, second] = await Promise.all([
    run(root, 'unlocked-a', `import { it } from 'node:test'; it('alpha unlocked', () => {});`, { unlocked: true }),
    run(root, 'unlocked-b', `import { it } from 'node:test'; it('beta unlocked', () => {});`, { unlocked: true }),
  ]);
  assert.equal(first.code, 0, first.output);
  assert.equal(second.code, 0, second.output);
  const path1 = reportPathFrom(first.output);
  const path2 = reportPathFrom(second.output);
  assert.notEqual(path1, path2);
  const content1 = readFileSync(path1, 'utf8');
  const content2 = readFileSync(path2, 'utf8');
  assert.match(content1, /alpha unlocked/);
  assert.doesNotMatch(content1, /beta unlocked/);
  assert.match(content2, /beta unlocked/);
  assert.doesNotMatch(content2, /alpha unlocked/);
});

it('keeps the same exit code as bare node --test for pass, failure and unloadable file', async () => {
  const root = makeTempDir('test-output-');
  const cases = [
    ['pass', `import { it } from 'node:test'; it('ok', () => {});`],
    ['fail', `import { it } from 'node:test'; it('bad', () => { throw Error('nope'); });`],
    ['unloadable', `import 'missing-module-for-279';`],
  ];
  for (const [name, source] of cases) {
    const bareDir = join(root, `bare-${name}`);
    mkdirSync(bareDir, { recursive: true });
    writeFileSync(join(bareDir, 'example.test.mjs'), source);
    const bareEnv = { ...process.env, NODE_OPTIONS: '' };
    delete bareEnv.NODE_TEST_CONTEXT;
    const bare = spawnSync(process.execPath, ['--test', 'example.test.mjs'], {
      cwd: bareDir,
      env: bareEnv,
      encoding: 'utf8',
    });
    const result = await run(root, `wrap-${name}`, source);
    assert.equal(result.code, bare.status, `${name}: expected ${bare.status}, got ${result.code}\n${result.output}`);
    const report = readFileSync(reportPathFrom(result.output), 'utf8');
    if (name === 'unloadable') {
      assert.match(result.output, /imported from .*example\.test\.mjs/);
      assert.match(result.output, /missing-module-for-279/);
      assert.match(result.output, /ERR_MODULE_NOT_FOUND/);
      assert.match(report, /missing-module-for-279/);
      assert.match(report, /ERR_MODULE_NOT_FOUND/);
    }
  }
});

it('surfaces top-level throw error and location in terminal output', async () => {
  const root = makeTempDir('test-output-');
  const result = await run(root, 'throw', 'throw Error("fixture failure");');
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /fixture failure/);
  assert.match(result.output, /example\.test\.mjs:\d+/);
  const report = readFileSync(reportPathFrom(result.output), 'utf8');
  assert.match(report, /fixture failure/);
  assert.match(report, /example\.test\.mjs:\d+/);
});

it('ignores inherited test reporter options in NODE_OPTIONS', async () => {
  const root = makeTempDir('test-output-');
  const result = await run(root, 'inherited', `import { it } from 'node:test'; it('ok', () => {});`, {
    env: { NODE_OPTIONS: '--test-reporter=tap' },
  });
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.stdout, /TAP version/);
  assert.match(result.stderr, /ignored.*filter/);
  assert.match(readFileSync(reportPathFrom(result.output), 'utf8'), /\bok\b/);
});

it('does not advertise stale log or change exit code when report destination is read-only', async () => {
  const root = makeTempDir('test-output-');
  const log = join(root, 'lock.log');
  const result = await run(root, 'readonly', `import { it } from 'node:test'; it('quiet pass name', () => {});`, {
    before: () => {
      writeFileSync(log, 'stale');
      chmodSync(log, 0o400);
    },
  });
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /full report in/);
  assert.match(result.stderr, /could not write report/);
  assert.doesNotMatch(result.stdout, /quiet pass name/);
});

it('preserves exit code 0 and writes the full report under umask 0222', async () => {
  const root = makeTempDir('test-output-');
  const { code, output } = await run(root, 'umask', "import { it } from 'node:test'; it('umask ok', () => {});", { umask: '0222' });
  assert.equal(code, 0, output);
  const path = reportPathFrom(output);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.match(readFileSync(path, 'utf8'), /umask ok/);
});

it('preserves timeout location in terminal output', async () => {
  const root = makeTempDir('test-output-');
  const source = [
    "import { it } from 'node:test';",
    "it('slow case', { timeout: 50 }, () => new Promise(r => setTimeout(r, 500)));",
  ].join('\n');
  const result = await run(root, 'timeout', source);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /slow case/);
  assert.match(result.output, /timed out/);
  assert.match(readFileSync(reportPathFrom(result.output), 'utf8'), /slow case/);
  assert.match(result.output, /example\.test\.mjs:2:1/);
});

it('surfaces late uncaught exception diagnostics in terminal output', async () => {
  const root = makeTempDir('test-output-');
  const source = `
    import { it } from 'node:test';
    it('passes first', () => {
      setTimeout(() => { throw Error('late boom'); }, 20);
    });
    await new Promise(r => setTimeout(r, 100));
  `;
  const result = await run(root, 'late', source);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /passes first/);
  assert.match(result.output, /late boom/);
  assert.match(readFileSync(reportPathFrom(result.output), 'utf8'), /late boom/);
});

it('prints under 2 KB for 200 passing tests even when FORCE_COLOR=1', async () => {
  const root = makeTempDir('test-output-');
  const source = [
    "import { it } from 'node:test';",
    ...Array.from({ length: 200 }, (_, i) => `it('case ${i}', () => {});`),
  ].join('\n');
  const result = await run(root, 'color', source, { env: { FORCE_COLOR: '1' } });
  assert.equal(result.code, 0, result.output);
  assert.ok(Buffer.byteLength(result.output) < 2048, `expected < 2048 bytes, got ${Buffer.byteLength(result.output)}`);
});

it('reuses one private report file across sequential unlocked runs', async () => {
  const root = makeTempDir('test-output-');
  const paths = new Set();
  for (let i = 0; i < 3; i++) {
    const result = await run(root, `seq-${i}`, `import { it } from 'node:test'; it('seq ${i}', () => {});`, { unlocked: true });
    assert.equal(result.code, 0, result.output);
    const p = reportPathFrom(result.output);
    assert.equal(statSync(p).mode & 0o777, 0o600);
    paths.add(p);
  }
  assert.equal(paths.size, 1, `expected 1 reused path, got ${[...paths].join(', ')}`);
});

it('leaves a shared report untouched and still runs the tests', async () => {
  const root = makeTempDir('test-output-');
  const log = join(root, 'lock.log');
  writeFileSync(log, 'existing content');
  chmodSync(log, 0o644);
  const result = await run(root, 'shared', "import { it } from 'node:test'; it('private name', () => {});");
  assert.equal(result.code, 0, result.output);
  assert.equal(readFileSync(log, 'utf8'), 'existing content');
  assert.match(result.stderr, /could not write report/);
  assert.doesNotMatch(result.output, /full report in/);
});

it('keeps a passing status and never advertises a partial report on a write error', async () => {
  const root = makeTempDir('test-output-');
  // Reproduce the 64-byte limit exactly when possible. Bash only accepts
  // whole blocks, so make the first spec line longer than a block too.
  const exact = spawnSync('python3', ['-V']).status === 0;
  const prefix = exact
    ? ['python3', '-c', `
import os, resource, sys
resource.setrlimit(resource.RLIMIT_FSIZE, (64, 64))
os.execv(sys.argv[1], sys.argv[1:])
`]
    : ['bash', '-c', 'trap "" XFSZ; ulimit -f 1 && exec "$@"', 'bash'];
  const source = `import { it } from 'node:test';\nit('passing case ${'x'.repeat(1100)}', () => {});`;
  const result = await run(root, 'limited', source, { prefix });
  assert.equal(result.code, 0, result.output);
  assert.match(result.stdout, /\./);
  assert.equal(result.stderr.match(/report write failed/g)?.length, 1, result.output);
  assert.doesNotMatch(result.output, /full report in/);
  assert.ok(statSync(join(root, 'lock.log')).size <= (exact ? 64 : 1024));
});

it('prints an ordinary failure and a late exception in the same file', async () => {
  const root = makeTempDir('test-output-');
  const result = await run(root, 'mixed', `
    import { it } from 'node:test';
    it('early', () => { throw Error('first failure'); });
    it('later', () => { setTimeout(() => { throw Error('late boom'); }, 20); });
    await new Promise(r => setTimeout(r, 100));
  `);
  assert.equal(result.code, 1, result.output);
  assert.match(result.stdout, /first failure/);
  assert.match(result.stdout, /late boom/);
  assert.match(readFileSync(reportPathFrom(result.output), 'utf8'), /late boom/);
});

it('prints the declaration location for a string throw', async () => {
  const root = makeTempDir('test-output-');
  const result = await run(root, 'string', "import { it } from 'node:test';\nit('stackless', () => { throw 'bad'; });");
  assert.equal(result.code, 1, result.output);
  assert.match(result.stdout, /stackless/);
  assert.match(result.stdout, /bad/);
  assert.match(result.stdout, /example\.test\.mjs:2:1/);
  assert.match(readFileSync(reportPathFrom(result.output), 'utf8'), /bad/);
});
