import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from './helpers/temp.mjs';
import { suitePath } from '../scripts/test.mjs';

const runner = new URL('../scripts/test.mjs', import.meta.url);

function run(root, name, source, { linked = false, outside = false, path, limit, detached, started, nodeOptions, seed } = {}) {
  const repo = join(root, name);
  mkdirSync(join(repo, 'test'), { recursive: true });
  writeFileSync(join(repo, 'test/example.test.mjs'), source);
  const scripts = join(repo, 'scripts');
  mkdirSync(scripts);
  // Never contend with the parent suite's lock.
  const lock = "'/tmp/herdr-nakama-tests.lock'";
  const wrapper = readFileSync(runner, 'utf8');
  assert.ok(wrapper.includes(lock));
  let copy = wrapper.replace(lock, () => JSON.stringify(join(root, 'lock')));
  if (limit) {
    const total = 'const LIMIT = 30 * 60_000;';
    assert.ok(copy.includes(total));
    copy = copy.replace(total, `const LIMIT = ${limit};`);
  }
  writeFileSync(join(scripts, 'test.mjs'), 'process.env.WRAPPER_PID = process.pid;\n' + copy);
  const entry = linked ? join(root, 'linked-scripts') : scripts;
  if (linked) symlinkSync(scripts, entry);
  const cwd = outside ? root : repo;
  // The wrapper makes its temp folder in here, so a killed one leaves nothing outside the fixture.
  const temp = join(repo, 'temp');
  mkdirSync(temp);
  const env = { ...process.env, TMPDIR: temp };
  delete env.NODE_TEST_CONTEXT;
  delete env.TEST_LOCK_SEED;
  if (seed) {
    const prior = spawnSync(process.execPath, ['--test', '--test-rerun-failures=prior.json', 'test/example.test.mjs'], {
      cwd, env: { ...env, NODE_OPTIONS: '', TEST_LOCK_SEED: '1' }, encoding: 'utf8',
    });
    assert.equal(prior.status, 0, prior.stderr + prior.stdout);
  }
  if (nodeOptions !== undefined) env.NODE_OPTIONS = nodeOptions;
  if (path) env.PATH = path;
  const log = join(repo, 'output');
  const fd = openSync(log, 'w');
  const child = spawn(process.execPath, [join(entry, 'test.mjs')], {
    cwd, env, detached, timeout: 15000, stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  started?.(child);
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, output: readFileSync(log, 'utf8'), left: readdirSync(temp) }));
  });
}

it('serializes suites in separate checkouts and tells the waiter who holds the lock', async () => {
  const root = makeTempDir('test-lock-');
  const source = `
    import { appendFileSync } from 'node:fs';
    appendFileSync('../events', 'start ');
    await new Promise(resolve => setTimeout(resolve, 400));
    appendFileSync('../events', 'end ');
  `;
  const runs = await Promise.all(['one', 'two', 'three'].map(name => run(root, name, source)));
  for (const { code, output } of runs) assert.equal(code, 0, output);
  assert.match(runs.map(r => r.output).join(''), /waiting.*PID \d+/);
  assert.equal(readFileSync(join(root, 'events'), 'utf8'), 'start end start end start end ');
});

it('recovers after a killed wrapper and ignores a reused PID', async () => {
  const root = makeTempDir('test-lock-');
  const killed = await run(root, 'killed', `
    process.kill(Number(process.env.WRAPPER_PID), 'SIGKILL');
  `);
  assert.equal(killed.signal, 'SIGKILL', killed.output);
  const next = await run(root, 'next', '');
  assert.equal(next.code, 0, next.output);
  writeFileSync(join(root, 'lock'), String(process.pid));
  const reused = await run(root, 'reused', '');
  assert.equal(reused.code, 0, reused.output);
});

for (const [path, options] of [
  ['the real script path', {}],
  ['a symlinked scripts directory', { linked: true }],
  ['an absolute path from another directory', { outside: true }],
]) {
  it(`returns a failing suite exit code through ${path}`, async () => {
    const root = makeTempDir('test-lock-');
    const result = await run(root, 'failure', 'throw Error("fixture failure");', options);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /fixture failure/);
  });
}

const failingTest = `
  import { it } from 'node:test';
  it('passing case', () => {});
  it('hidden failure', () => {
    if (!process.env.TEST_LOCK_SEED) throw Error('failing body ran');
  });
`;

for (const [flag, value] of [
  ['--test-only'],
  ['--test-name-pattern', '"passing case"'],
  ['--test-skip-pattern', '"hidden failure"'],
  ['--test-shard', '2/2'],
  ['--test-rerun-failures', 'prior.json'],
]) {
  if (!process.allowedNodeEnvironmentFlags.has(flag)) continue;
  for (const nodeOptions of value ? [`${flag}=${value}`, `${flag} ${value}`] : [flag]) {
    it(`runs a failing test despite inherited ${nodeOptions}`, async () => {
      const result = await run(makeTempDir('test-lock-'), 'filtered', failingTest, {
        nodeOptions, seed: flag === '--test-rerun-failures',
      });
      assert.match(result.output, /failing body ran/);
      assert.equal(result.code, 1, result.output);
    });
  }
}

it('warns once for repeated inherited filters', async () => {
  const result = await run(makeTempDir('test-lock-'), 'warning', '', {
    nodeOptions: '--test-skip-pattern=one --test-skip-pattern two',
  });
  assert.equal(result.code, 0, result.output);
  assert.equal(result.output.match(/^npm test: .*ignored.*filter.*$/gm)?.length, 1, result.output);
});

it('keeps unrelated options alongside quoted and underscored inherited filters', async () => {
  const keep = '--conditions __test_only --no-warnings --title="keep --test-only here"';
  const root = makeTempDir('test-lock-');
  const result = await run(root, 'mixed', `
    import { writeFileSync } from 'node:fs';
    writeFileSync('options', process.env.NODE_OPTIONS);
  `, { nodeOptions: `--test_skip_pattern=one ${keep} "--test-only" --test-skip-pattern two` });
  assert.equal(result.code, 0, result.output);
  assert.equal(readFileSync(join(root, 'mixed/options'), 'utf8'), keep);
});

it('guard: leaves unrelated inherited options alone without a filter warning', async () => {
  const root = makeTempDir('test-lock-');
  const nodeOptions = '--no-warnings --title="keep --test-only here"';
  const result = await run(root, 'plain', `
    import { writeFileSync } from 'node:fs';
    writeFileSync('options', process.env.NODE_OPTIONS);
  `, { nodeOptions });
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /ignored.*filter/);
  assert.equal(readFileSync(join(root, 'plain/options'), 'utf8'), nodeOptions);
});

it('warns and runs the suite if the lock cannot be opened', async () => {
  const root = makeTempDir('test-lock-');
  mkdirSync(join(root, 'lock'));
  const result = await run(root, 'fallback', `
    import { writeFileSync } from 'node:fs';
    writeFileSync('../events', 'ran');
  `);
  assert.match(result.output, /running without a lock/);
  assert.equal(result.code, 0, result.output);
  assert.equal(readFileSync(join(root, 'events'), 'utf8'), 'ran');
});

const launcher = '/usr/bin/git';
const real = '/dev-tools/usr/bin/git';
const mac = { platform: 'darwin', canRun: file => file === launcher, xcrun: () => real };

it('puts the real git ahead of the macOS launcher', () => {
  assert.equal(suitePath('/empty:/usr/bin:/bin', mac), '/dev-tools/usr/bin:/empty:/usr/bin:/bin');
});

for (const [name, change] of [
  ['another git comes first', { canRun: file => file === '/brew/bin/git' || file === launcher }],
  ['the platform is not macOS', { platform: 'linux' }],
  ['xcrun gives no path', { xcrun: () => '' }],
]) {
  it(`leaves PATH alone when ${name}`, () => {
    const path = '/brew/bin:/usr/bin:/bin';
    assert.equal(suitePath(path, { ...mac, ...change }), path);
  });
}

it('gives the suite that PATH', async () => {
  const root = makeTempDir('test-lock-');
  const path = '/usr/bin:/bin';
  const result = await run(root, 'path', `
    import { writeFileSync } from 'node:fs';
    writeFileSync('../events', process.env.PATH);
  `, { path });
  assert.equal(result.code, 0, result.output);
  assert.equal(readFileSync(join(root, 'events'), 'utf8'), suitePath(path));
});

// A stand-in test file that never ends and has a child of its own. It records
// both PIDs, so the test can check that neither is left.
const hung = `
  import { spawn } from 'node:child_process';
  import { renameSync, writeFileSync } from 'node:fs';
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  writeFileSync('../pids.tmp', process.pid + ' ' + child.pid);
  renameSync('../pids.tmp', '../pids');
  for (;;);
`;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check, what) {
  for (const end = Date.now() + 10000; !check();) {
    assert.ok(Date.now() < end, what);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function recorded(root) {
  return existsSync(join(root, 'pids')) ? readFileSync(join(root, 'pids'), 'utf8').split(' ').map(Number) : [];
}

// A failing test must not leave a busy loop behind. Call this before
// makeTempDir, whose own hook removes the folder that holds the PIDs.
function sweep(t, root) {
  t.after(() => recorded(root()).filter(alive).forEach(pid => process.kill(pid, 'SIGKILL')));
}

async function assertGone(root) {
  const pids = recorded(root);
  assert.equal(pids.length, 2);
  await until(() => !pids.some(alive), `still running: ${pids.filter(alive)}`);
  const next = await run(root, 'next', '');
  assert.equal(next.code, 0, next.output);
  assert.doesNotMatch(next.output, /waiting/);
}

it('ends a hung suite and its children at the total limit and frees the lock', async t => {
  let root;
  sweep(t, () => root);
  root = makeTempDir('test-lock-');
  const result = await run(root, 'hung', hung, { limit: 4000 });
  assert.equal(result.code, 1, result.output);
  assert.equal(result.output.match(/^npm test: .*limit.*$/gm)?.length, 1, result.output);
  await assertGone(root);
});

it('does not count the wait for the lock against the limit', async () => {
  const root = makeTempDir('test-lock-');
  const holder = run(root, 'holder', `
    import { writeFileSync } from 'node:fs';
    writeFileSync('../held', '');
    await new Promise(resolve => setTimeout(resolve, 5000));
  `);
  await until(() => existsSync(join(root, 'held')), 'the holder never started');
  const waiter = await run(root, 'waiter', '', { limit: 4000 });
  assert.match(waiter.output, /waiting/);
  assert.doesNotMatch(waiter.output, /limit/);
  assert.equal(waiter.code, 0, waiter.output);
  assert.equal((await holder).code, 0);
});

for (const [name, signal, group] of [
  ['Ctrl-C', 'SIGINT', true],
  ['a kill of the runner', 'SIGTERM', false],
  ['a SIGKILL of the runner and its group', 'SIGKILL', true],
]) {
  it(`ends the tests on ${name}`, async t => {
    let root;
    sweep(t, () => root);
    root = makeTempDir('test-lock-');
    let child;
    const result = run(root, 'hung', hung, { detached: true, started: c => { child = c; } });
    await until(() => recorded(root).length === 2, 'the stand-in never started');
    process.kill(group ? -child.pid : child.pid, signal);
    assert.equal((await result).signal, signal);
    await assertGone(root);
  });
}

it('fails a passing suite that leaves a temp folder, names the entry and removes it', async () => {
  const root = makeTempDir('test-lock-');
  const result = await run(root, 'leak', `
    import { mkdirSync, mkdtempSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    mkdtempSync(join(tmpdir(), 'left-behind-'));
    mkdirSync(join(tmpdir(), 'node-compile-cache'), { recursive: true });
  `);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /left 1 entry in the temp folder:\n {2}left-behind-\w{6}\n/);
  assert.deepEqual(result.left, []);
});
