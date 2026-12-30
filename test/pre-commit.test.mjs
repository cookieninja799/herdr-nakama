import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseConfig } from '../kit/scripts/guardrail-config.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { chain, commit, git, home, installedRepo, mainHooks, setCheck } from './helpers/pre-commit-repo.mjs';

describe('guardrail config parser', () => {
  it('returns defaults, ignores comments, reads overrides', () => {
    assert.deepEqual({ ...parseConfig('# check_command=nope\n') }, {
      check_command: '', main_branch: 'main', plans_dir: 'docs/plans',
    });
    const c = parseConfig('check_command=cargo test --all\nmain_branch = trunk\n');
    assert.equal(c.check_command, 'cargo test --all');
    assert.equal(c.main_branch, 'trunk');
  });
});

describe('installer wires the guardrails', () => {
  it('writes the config with commented defaults and sets core.hooksPath', () => {
    const repo = installedRepo();
    try {
      const conf = execFileSync('cat', [join(repo.dir, '.nakama.conf')], { encoding: 'utf8' });
      assert.match(conf, /^# check_command=/m);
      assert.equal(git(repo.dir, 'config', '--local', 'core.hooksPath'), mainHooks(repo.dir));
      assert.ok(statSync(join(repo.dir, 'scripts/hooks/pre-commit')).mode & 0o100);
    } finally {
      repo.cleanup();
    }
  });

  for (const folder of ['global hooks', '.git/hooks']) {
    it(`preserves a hook in ${folder} on preview and install`, (t) => {
      const repo = createScratchRepo();
      t.after(repo.cleanup);
      const { dir } = repo;
      const env = {
        HOME: join(dir, '.git'),
      };
      const gitEnv = { ...process.env, ...env };
      if (folder === 'global hooks') {
        execFileSync('git', ['config', '--global', 'core.hooksPath', folder], { cwd: dir, env: gitEnv });
      }
      git(dir, 'config', 'user.name', 'Test');
      git(dir, 'config', 'user.email', 'test@example.com');
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, 'post-commit'), '#!/bin/sh\necho ran > marker\n', { mode: 0o755 });
      const before = readdirSync(dir);
      const preview = runInstaller(dir, { args: ['--dry-run'], env });
      assert.equal(preview.status, 0, preview.stderr);
      assert.deepEqual(readdirSync(dir), before);
      assert.equal(spawnSync('git', ['config', '--local', 'core.hooksPath'], { cwd: dir }).status, 1);
      if (folder === 'global hooks') {
        writeFileSync(join(dir, folder, 'pre-commit'), `#!/bin/sh\n${chain}\n`, { mode: 0o755 });
        const plain = commit(dir, 'without-kit', gitEnv);
        assert.equal(plain.status, 0, plain.stderr);
      }
      const install = runInstaller(dir, { env });
      assert.equal(install.status, 0, install.stderr);
      const result = commit(dir, 'file', gitEnv);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(join(dir, 'marker'), 'utf8'), 'ran\n');
      if (folder === 'global hooks') {
        setCheck(dir, 'false');
        const blocked = commit(dir, 'blocked', gitEnv);
        assert.notEqual(blocked.status, 0);
        assert.match(blocked.stderr, /check command `false`/);
      }
      for (const { stdout } of [preview, install]) {
        assert.ok(stdout.includes(folder));
        assert.match(stdout, /kit pre-commit is not active/);
        assert.match(stdout, /last command/);
        assert.ok(stdout.split('\n').includes(chain));
      }
    });
  }

  it('recognizes equivalent kit hook paths without suggesting a recursive call', (t) => {
    for (const spelling of ['./scripts/hooks', 'scripts/hooks/', 'absolute', '~/scripts/hooks']) {
      const { dir, cleanup } = createScratchRepo();
      t.after(cleanup);
      const path = spelling === 'absolute' ? join(dir, 'scripts/hooks') : spelling;
      git(dir, 'config', '--local', 'core.hooksPath', path);
      for (const args of [['--dry-run'], []]) {
        const res = runInstaller(dir, { args, env: { HOME: dir } });
        assert.equal(res.status, 0, res.stderr);
        assert.doesNotMatch(res.stdout, /not active|pre-commit "\$@"/);
        assert.equal(git(dir, 'config', '--local', 'core.hooksPath'), path);
      }
    }
  });

  it('reads a hooks path through a symlink as the kit hook only when it leads to the kit folder', (t) => {
    const cases = [
      ['scripts/hooks', true],
      ['scripts/hooks/.', true],
      ['other/hooks', false],
      ['scripts/hooks\n', false],
      ['scripts\n/hooks', false],
    ];
    for (const [index, [folder, isKit]] of cases.entries()) {
      const { dir, cleanup } = createScratchRepo();
      t.after(cleanup);
      const link = join(home.dir, `link-${index}`);
      symlinkSync(dir, link);
      const path = `${link}/${folder}`; // join() would drop the trailing "."
      git(dir, 'config', '--local', 'core.hooksPath', path);
      // The preview runs before the hooks folder exists, the install after.
      for (const args of [['--dry-run'], []]) {
        const res = runInstaller(dir, { args });
        assert.equal(res.status, 0, res.stderr);
        assert.equal(/not active/.test(res.stdout), !isKit, res.stdout);
        assert.equal(res.stdout.split('\n').includes(chain), !isKit, res.stdout);
        // git() trims, which would hide a trailing newline in the value.
        const stored = execFileSync('git', ['config', '--local', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' });
        assert.equal(stored, `${path}\n`);
      }
    }
  });

  it('leaves a relative hooks path alone when it only looks like the old kit value (tickets 127, 150)', (t) => {
    for (const path of ['scripts/hooks\n', 'scripts/hooks\n\n']) {
      const { dir, cleanup } = createScratchRepo();
      t.after(cleanup);
      git(dir, 'config', '--local', 'core.hooksPath', path);
      for (const args of [['--dry-run'], []]) {
        const res = runInstaller(dir, { args });
        assert.equal(res.status, 0, res.stderr);
        assert.doesNotMatch(res.stdout, /^set core\.hooksPath/m);
        assert.match(res.stdout, /not active/);
        const stored = execFileSync('git', ['config', '--local', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' });
        assert.equal(stored, `${path}\n`);
      }
    }
  });

  it('ignores executable samples and names skipped hooks on re-install', (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const hooks = join(repo.dir, '.git/hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'custom.sample'), '', { mode: 0o755 });
    writeFileSync(join(hooks, 'pre-push'), '', { mode: 0o644 });
    assert.equal(runInstaller(repo.dir).status, 0);
    assert.equal(git(repo.dir, 'config', '--local', 'core.hooksPath'), mainHooks(repo.dir));
    for (const name of ['pre-commit', 'post-merge']) {
      writeFileSync(join(hooks, name), '#!/bin/sh\n', { mode: 0o755 });
    }
    const res = runInstaller(repo.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /skipped.*hooks\/pre-commit/);
    assert.match(res.stdout, /skipped.*hooks\/post-merge/);
    assert.doesNotMatch(res.stdout, /custom\.sample|hooks\/pre-push/);
    assert.match(res.stdout, /Nothing changed/);
  });

  it('dry run does not set core.hooksPath; an existing hooksPath is left alone', () => {
    const repo = createScratchRepo();
    try {
      runInstaller(repo.dir, { args: ['--dry-run'] });
      assert.equal(spawnSync('git', ['config', '--local', 'core.hooksPath'], { cwd: repo.dir }).status, 1);
      git(repo.dir, 'config', '--local', 'core.hooksPath', 'my-hooks');
      const res = runInstaller(repo.dir);
      assert.equal(git(repo.dir, 'config', '--local', 'core.hooksPath'), 'my-hooks');
      assert.match(res.stdout, /skip core\.hooksPath/);
    } finally {
      repo.cleanup();
    }
  });
});

describe('pre-commit hook (seam 1)', () => {
  it('passes with a passing check command', () => {
    const repo = installedRepo();
    try {
      setCheck(repo.dir, 'true');
      const res = commit(repo.dir);
      assert.equal(res.status, 0, res.stderr);
    } finally {
      repo.cleanup();
    }
  });

  it('is quiet on pass: one summary line, no check output', () => {
    const repo = installedRepo();
    try {
      setCheck(repo.dir, `node -e "for (let i = 0; i < 600; i++) console.log('NOISE ' + i)"`);
      git(repo.dir, 'add', '-A');
      const res = commit(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      const out = (res.stdout + res.stderr).trim();
      assert.equal(out, 'pre-commit: plans OK, check OK');
      assert.doesNotMatch(out, /NOISE/);
    } finally {
      repo.cleanup();
    }
  });

  it('on failure prints a short check output, both streams, and still blocks', () => {
    const repo = installedRepo();
    try {
      setCheck(repo.dir, `node -e "console.log('DETAIL-A'); console.error('DETAIL-B'); process.exit(3)"`);
      const res = commit(repo.dir);
      assert.notEqual(res.status, 0);
      assert.match(res.stdout + res.stderr, /DETAIL-A/);
      assert.match(res.stdout + res.stderr, /DETAIL-B/);
      assert.match(res.stderr, /check command/);
    } finally {
      repo.cleanup();
    }
  });

  it('on failure prints the last 60 lines and the path of the full output (ticket 211)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    setCheck(repo.dir, 'echo FIRST-ERR >&2; seq -f OUT-%g 1 100; echo LAST-ERR >&2; exit 3');
    const res = commit(repo.dir);
    assert.notEqual(res.status, 0);
    const shown = (res.stdout + res.stderr).split('\n').filter((l) => /^(OUT-\d+|FIRST-ERR|LAST-ERR)$/.test(l));
    assert.deepEqual([shown.length, shown[0], shown.at(-1)], [60, 'OUT-42', 'LAST-ERR']);
    const log = /full output: (.+)$/m.exec(res.stderr)?.[1];
    assert.ok(log, res.stderr);
    assert.match(readFileSync(log, 'utf8'), /^FIRST-ERR\nOUT-1\n[^]*\nOUT-100\nLAST-ERR\n$/);
  });

  // Git still sees exit 1 from a hook that crashes, so the crash itself is what the test looks for.
  it('guard: on failure with its reader gone, blocks without crashing on the write (ticket 211)', async (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    setCheck(repo.dir, 'echo OUT; exit 3');
    const crash = join(repo.dir, '.git', 'crash');
    const watch = join(repo.dir, '.git', 'watch.cjs');
    writeFileSync(watch, `process.on('uncaughtExceptionMonitor', (e) => require('node:fs').writeFileSync(${JSON.stringify(crash)}, e.message));`);
    const hook = spawn(process.execPath, [join(mainHooks(repo.dir), 'pre-commit.mjs')], {
      cwd: repo.dir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(watch)}` },
    });
    hook.stdout.destroy();
    hook.stderr.destroy();
    const status = await new Promise((done) => hook.on('close', done));
    assert.equal(status, 1);
    assert.equal(existsSync(crash) ? readFileSync(crash, 'utf8') : '', '');
  });

  const hookRun = (dir, env = {}) => spawnSync(process.execPath, [join(mainHooks(dir), 'pre-commit.mjs')], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 1 << 26,
  });
  const checkLogs = (dir) => readdirSync(dir).filter((name) => /^nakama-.*check.*\.log$/.test(name));
  const logNamed = (res) => /full output: (.+)$/m.exec(res.stderr)?.[1];

  it('hooks in two worktrees at once each keep their own log, one per worktree (ticket 211)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    // The first hook's check runs the whole second hook, so the two overlap with no waiting.
    const tree = join(repo.dir, '.git', 'second');
    const inner = `cd '${tree}' && INNER=1 '${process.execPath}' '${join(mainHooks(repo.dir), 'pre-commit.mjs')}'`;
    setCheck(repo.dir, `if [ -n "$INNER" ]; then echo SECOND; else echo FIRST; (${inner}) >.git/inner.txt 2>&1; fi; exit 3`);
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo.dir });
    git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'a commit to make the worktree from');
    git('worktree', 'add', '-q', '--detach', tree);
    const first = hookRun(repo.dir);
    const second = readFileSync(join(repo.dir, '.git', 'inner.txt'), 'utf8');
    assert.equal(readFileSync(logNamed(first), 'utf8'), 'FIRST\n', first.stderr);
    assert.equal(readFileSync(logNamed({ stderr: second }), 'utf8'), 'SECOND\n', second);
    hookRun(repo.dir);
    assert.equal(checkLogs(join(repo.dir, '.git')).length, 1);
    assert.equal(checkLogs(join(repo.dir, '.git', 'worktrees', 'second')).length, 1);
  });

  it('guard: leaves no log in the checkout when git does not name the git directory (ticket 211)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    setCheck(repo.dir, 'echo OUT; exit 3');
    // A git that prints nothing for the git directory, and calls that a success.
    const bin = join(repo.dir, '.git', 'bin');
    mkdirSync(bin);
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh
case "$*" in *--git-dir*) exit 0 ;; esac
exec '${real}' "$@"
`, { mode: 0o755 });
    const res = hookRun(repo.dir, { PATH: `${bin}:${process.env.PATH}` });
    assert.equal(res.status, 1, res.stderr);
    assert.deepEqual(checkLogs(repo.dir), []);
    assert.match(res.stdout, /^OUT$/m);
  });

  it('on failure shows the last 60 lines whole, however long they are (ticket 211)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    setCheck(repo.dir, `echo FIRST; '${process.execPath}' -e "console.log('x'.repeat(3 << 20))"; echo LAST; exit 3`);
    const res = hookRun(repo.dir);
    assert.equal(res.status, 1, res.stderr.slice(-500));
    assert.deepEqual(res.stdout.split('\n').map((l) => l.length), [5, 3 << 20, 4, 0]);
  });

  it('blocks with a failing check command and names it', () => {
    const repo = installedRepo();
    try {
      setCheck(repo.dir, 'false');
      const res = commit(repo.dir);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /check command `false`/);
      assert.match(res.stderr, /Fix:/);
    } finally {
      repo.cleanup();
    }
  });

  it('runs any shell command, not just Node ones', () => {
    const repo = installedRepo();
    try {
      setCheck(repo.dir, 'test -f marker.txt || { echo no marker; exit 3; }');
      assert.notEqual(commit(repo.dir).status, 0);
      writeFileSync(join(repo.dir, 'marker.txt'), 'x\n');
      assert.equal(commit(repo.dir, 'g.txt').status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it('blocks a malformed ticket via the plan check, before the check command', () => {
    const repo = installedRepo();
    try {
      setCheck(repo.dir, 'echo CHECK-RAN');
      mkdirSync(join(repo.dir, 'docs/plans/demo/issues'), { recursive: true });
      writeFileSync(join(repo.dir, 'docs/plans/demo/spec.md'), '# Demo\n\n**Status:** ready-for-agent\n');
      writeFileSync(join(repo.dir, 'docs/plans/demo/issues/01-a.md'), '# 01: A\n\nno status\n');
      const res = commit(repo.dir);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /plan check/);
      assert.match(res.stderr, /missing-status/);
      assert.doesNotMatch(res.stdout + res.stderr, /CHECK-RAN/);
    } finally {
      repo.cleanup();
    }
  });

  it('commits with links under test/ and a folder named like a ticket (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    const plan = join(repo.dir, 'docs/plans/demo/issues');
    mkdirSync(join(plan, 'notes.md'), { recursive: true });
    writeFileSync(join(plan, 'notes.md/a.txt'), 'a\n');
    mkdirSync(join(repo.dir, 'shared'));
    writeFileSync(join(repo.dir, 'shared/data.txt'), 'data\n');
    mkdirSync(join(repo.dir, 'test'));
    symlinkSync('../shared', join(repo.dir, 'test/fixtures'));
    symlinkSync('missing', join(repo.dir, 'test/broken'));
    git(repo.dir, 'add', '-A');
    const res = commit(repo.dir);
    assert.equal(res.status, 0, res.stderr);
  });

  it('a passing plan check with more than 1 MB of warnings does not block (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    const issues = join(repo.dir, 'docs/plans/demo/issues');
    mkdirSync(issues, { recursive: true });
    const owns = Array.from({ length: 4000 }, (_, i) => `\`src/${'d'.repeat(200)}${i}/x.mjs\``).join(', ');
    writeFileSync(join(issues, '01-a.md'), `# 01: A\n\n**Owns (edit only these):** ${owns}\n\n**Status:** ready-for-agent\n`);
    mkdirSync(join(repo.dir, 'test'));
    writeFileSync(join(repo.dir, 'test/x.test.mjs'), "import '../x.mjs';\n");
    git(repo.dir, 'add', '-A');
    const byHand = spawnSync(process.execPath, [join(repo.dir, 'scripts/check-plans.mjs'), repo.dir], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    assert.equal(byHand.status, 0, byHand.stderr);
    assert.ok(byHand.stdout.length > 1024 * 1024, `${byHand.stdout.length} bytes`);
    const res = commit(repo.dir);
    assert.equal(res.status, 0, res.stderr.slice(-500));
  });

  it('blocks when the plan check itself breaks, says so and shows its error (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    const script = join(repo.dir, 'scripts/plan-check.mjs');
    const original = readFileSync(script, 'utf8');
    for (const code of ["throw new Error('CHECK-BUG');\n", "console.error('CHECK-BUG'); process.kill(process.pid, 'SIGKILL');\n"]) {
      writeFileSync(script, `${original}\n${code}`);
      const res = commit(repo.dir);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /the plan check itself broke/);
      assert.match(res.stderr, /CHECK-BUG/);
      assert.doesNotMatch(res.stderr, /malformed/);
    }
  });

  // Replaces the installed plan check; the hook sees only its output and exit code.
  const stubCheck = (repo, code) => writeFileSync(join(repo.dir, 'scripts/check-plans.mjs'), code);

  it('blocks when the plan check exits 0 without its result line (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    for (const code of ['', "console.log('Plans OK'); console.log('STOPPED-EARLY');\n"]) {
      stubCheck(repo, code);
      const res = commit(repo.dir);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /the plan check itself broke \(it ended with 0 and no result line\)/);
      if (code) assert.match(res.stderr, /STOPPED-EARLY/);
    }
    stubCheck(repo, "console.log('Plans OK');\n");
    assert.equal(commit(repo.dir).status, 0);
  });

  it('judges the whole final line, not its last bytes (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    // With the newline, the last 100 bytes of this line begin at 'Plans OK'.
    stubCheck(repo, "console.log('broken result: Plans OK' + ' '.repeat(91));\n");
    const res = commit(repo.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /the plan check itself broke/);
  });

  it('has no size at which plan check output blocks a passing check (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    // One MiB more than the 256 MiB buffer the hook once had.
    stubCheck(repo, `import fs from 'node:fs';
const mb = Buffer.alloc(1024 * 1024, 'Warning\\n');
for (let i = 0; i < 257; i++) for (let at = 0; at < mb.length;) at += fs.writeSync(1, mb, at);
console.log('Plans OK');
`);
    const res = commit(repo.dir);
    assert.equal(res.status, 0, res.stderr.slice(-500));
    assert.doesNotMatch(res.stderr, /Warning/);
  });

  it('refuses a pass line with trailing spaces or a blank-space line after it (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    for (const output of ['Plans OK   \n', 'Plans OK\n   \n']) {
      stubCheck(repo, `process.stdout.write(${JSON.stringify(output)});\n`);
      const res = commit(repo.dir);
      assert.notEqual(res.status, 0, JSON.stringify(output));
      assert.match(res.stderr, /the plan check itself broke/);
    }
    stubCheck(repo, "process.stdout.write('Plans OK\\r\\n');\n");
    assert.equal(commit(repo.dir).status, 0);
  });

  // Known limit: a final line longer than Node's longest string makes the hook throw before it
  // prints anything. The stand-in throws that error from the same toString call, without 512 MiB.
  it('git refuses the commit when the hook cannot read the final line (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    stubCheck(repo, "console.log('Plans OK');\n");
    assert.equal(commit(repo.dir).status, 0);
    const head = git(repo.dir, 'rev-parse', 'HEAD');
    const preload = join(repo.dir, '.git/too-long.mjs');
    writeFileSync(preload, `const real = Buffer.prototype.toString;
Buffer.prototype.toString = function (...args) {
  const text = real.apply(this, args);
  if (text !== 'HUGE-LINE') return text;
  throw Object.assign(new Error('Cannot create a string'), { code: 'ERR_STRING_TOO_LONG' });
};
`);
    stubCheck(repo, "console.log('HUGE-LINE');\n");
    const env = { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` };
    const res = commit(repo.dir, 'g.txt', env);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /pre-commit\.mjs:\d+[\s\S]*ERR_STRING_TOO_LONG/);
    assert.doesNotMatch(res.stderr, /pre-commit blocked/);
    assert.equal(git(repo.dir, 'rev-parse', 'HEAD'), head);
  });

  it('a crash shows both streams and a Fix command that reproduces it (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    writeFileSync(join(repo.dir, '.nakama.conf'), "plans_dir=my crew's plans\n");
    stubCheck(repo, `console.log('ON-STDOUT ' + JSON.stringify(process.argv.slice(2)));
console.error('ON-STDERR');
process.exitCode = 1;
`);
    const res = commit(repo.dir);
    assert.notEqual(res.status, 0);
    const args = `ON-STDOUT ${JSON.stringify([realpathSync(repo.dir), "my crew's plans"])}`;
    assert.ok(res.stderr.includes(args), res.stderr);
    assert.match(res.stderr, /ON-STDERR/);
    const command = /^  Fix: run it by hand: (.*)$/m.exec(res.stderr)?.[1];
    assert.ok(command, res.stderr);
    const byHand = spawnSync('sh', ['-c', command], { cwd: home.dir, encoding: 'utf8' });
    assert.equal(byHand.status, 1);
    assert.equal(byHand.stdout.trim(), args);
  });

  it('a plan check that times out blocks even when it printed a pass (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    const hook = join(repo.dir, 'scripts/hooks/pre-commit.mjs');
    const original = readFileSync(hook, 'utf8');
    assert.ok(original.includes('30_000'));
    writeFileSync(hook, original.replace('30_000', '1_500'));
    stubCheck(repo, `console.log('Plans OK');
setInterval(() => {}, 1000);
`);
    const res = commit(repo.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /pre-commit blocked by the plan check: it took longer than 1\.5s/);
    assert.match(res.stderr, /^  Fix: run it by hand: node '.*check-plans\.mjs' '.*' 'docs\/plans'$/m);
  });

  it('a plan check that ignores SIGTERM is stopped at the time limit (ticket 220)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    const hook = join(repo.dir, 'scripts/hooks/pre-commit.mjs');
    const original = readFileSync(hook, 'utf8');
    assert.ok(original.includes('30_000'));
    writeFileSync(hook, original.replace('30_000', '1_500'));
    const outlived = join(repo.dir, '.git/outlived');
    // Left alone, the check ends by itself well past the limit and leaves a file to show it.
    stubCheck(repo, `import fs from 'node:fs';
process.on('SIGTERM', () => {});
console.log('Plans OK');
setTimeout(() => fs.writeFileSync(${JSON.stringify(outlived)}, ''), 6000);
`);
    const res = commit(repo.dir);
    assert.ok(!existsSync(outlived), 'the check ran on past the limit');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /pre-commit blocked by the plan check: it took longer than 1\.5s/);
  });

  it('a slow reader gets all of a long refusal, the reason and Fix line included (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    const size = 1024 * 1024;
    const cases = [
      ['stdout', "console.error('CHECK-BUG');", /the plan check itself broke/],
      ['stderr', "console.error('CHECK-BUG');", /the plan check itself broke/],
      ['stdout', "console.log('CHECK-BUG\\nPlans: 1 finding');", /a plan file is malformed/],
    ];
    for (const [stream, end, why] of cases) {
      stubCheck(repo, `process.${stream}.write('x'.repeat(${size}) + '\\n');\n${end}\nprocess.exitCode = 1;\n`);
      const script = '{ node "$1" 2>&1 >/dev/null; echo "exit=$?"; } | (sleep 0.7; cat)';
      const res = spawnSync('sh', ['-c', script, 'sh', join(repo.dir, 'scripts/hooks/pre-commit.mjs')], {
        cwd: repo.dir, encoding: 'utf8', maxBuffer: Infinity,
      });
      const tail = res.stdout.slice(-500);
      assert.ok(res.stdout.includes('x'.repeat(size)), `${stream}: ${res.stdout.length} bytes`);
      assert.match(tail, /CHECK-BUG/);
      assert.match(tail, /pre-commit blocked by the plan check/);
      assert.match(tail, why);
      assert.match(tail, /^  Fix: /m);
      assert.match(tail, /^exit=1$/m);
    }
  });

  it('commits when the temporary folder does not exist (ticket 186)', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    stubCheck(repo, "console.log('w'.repeat(2 * 1024 * 1024) + '\\nPlans OK');\n");
    const res = commit(repo.dir, 'f.txt', { ...process.env, TMPDIR: join(repo.dir, 'missing') });
    assert.equal(res.status, 0, res.stderr);
  });
});

// Ticket 316: the plan check and the check command read the working tree, the commit holds the index.
describe('pre-commit hook refuses when it would check something other than the commit (ticket 316)', () => {
  // Everything committed, so only what a test changes can differ.
  function cleanRepo(t, check = 'grep -q good f.txt') {
    const repo = installedRepo();
    t.after(repo.cleanup);
    setCheck(repo.dir, check);
    writeFileSync(join(repo.dir, 'f.txt'), 'good\n');
    writeFileSync(join(repo.dir, 'other.txt'), 'one\n');
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-q', '--no-verify', '-m', 'base');
    const write = (name, text) => writeFileSync(join(repo.dir, name), text);
    const run = (...args) => spawnSync('git', ['commit', '-q', '-m', 'x', ...args], { cwd: repo.dir, encoding: 'utf8' });
    const head = () => git(repo.dir, 'rev-parse', 'HEAD');
    return { dir: repo.dir, write, run, head };
  }

  function assertRefused(res, ...names) {
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /pre-commit blocked by the staged-files check/);
    assert.match(res.stderr, /^  Fix: /m);
    for (const name of names) assert.ok(res.stderr.includes(name), res.stderr);
    assert.doesNotMatch(res.stdout + res.stderr, /check OK/);
  }

  it('the repro: bad staged, good in the working tree', (t) => {
    const { dir, write, run, head } = cleanRepo(t);
    const before = head();
    write('f.txt', 'bad\n');
    git(dir, 'add', 'f.txt');
    write('f.txt', 'good\n');
    assertRefused(run(), 'f.txt');
    assert.equal(head(), before);
    assert.equal(git(dir, 'show', ':f.txt'), 'bad');
    assert.equal(readFileSync(join(dir, 'f.txt'), 'utf8'), 'good\n');
    git(dir, 'add', 'f.txt');
    write('other.txt', 'two\n');
    git(dir, 'add', 'other.txt');
    const res = run();
    assert.equal(res.status, 0, res.stderr);
    assert.equal((res.stdout + res.stderr).trim(), 'pre-commit: plans OK, check OK');
  });

  it('refuses before the check command runs, for a change, a deletion and a file only marked with add -N', (t) => {
    const { dir, write, run } = cleanRepo(t, 'echo ran > .git/check-ran');
    write('f.txt', 'staged\n');
    git(dir, 'add', 'f.txt');
    write('other.txt', 'two\n');
    assertRefused(run(), 'other.txt');
    unlinkSync(join(dir, 'other.txt'));
    assertRefused(run(), 'other.txt');
    git(dir, 'checkout', '--', 'other.txt');
    write('later.txt', 'x\n');
    git(dir, 'add', '-N', 'later.txt');
    assertRefused(run(), 'later.txt');
    assert.ok(!existsSync(join(dir, '.git/check-ran')));
  });

  it('judges the commit being made: -a and a named file', (t) => {
    const { write, run } = cleanRepo(t);
    write('f.txt', 'good again\n');
    write('other.txt', 'two\n');
    assertRefused(run('--', 'other.txt'), 'f.txt');
    const res = run('-a');
    assert.equal(res.status, 0, res.stderr);
    write('other.txt', 'three\n');
    const named = run('--', 'other.txt');
    assert.equal(named.status, 0, named.stderr);
  });

  it('refuses when the check itself fixes a file and leaves the fix unstaged', (t) => {
    const { dir, write, run, head } = cleanRepo(t, 'echo good > f.txt');
    const before = head();
    write('f.txt', 'bad\n');
    git(dir, 'add', 'f.txt');
    const res = run();
    assertRefused(res, 'f.txt');
    assert.match(res.stderr, /changed while the check ran/);
    assert.equal(head(), before);
  });

  it('refuses when the check stages its own change: an edit, a new file, a file taken out', (t) => {
    const cases = [
      ['grep -q good f.txt && echo bad > f.txt && git add f.txt', 'f.txt'],
      ['echo x > made.txt && git add made.txt', 'made.txt'],
      ['git rm -q f.txt', 'f.txt'],
    ];
    for (const [check, file] of cases) {
      const { dir, write, run, head } = cleanRepo(t, check);
      const before = head();
      write('other.txt', 'two\n');
      git(dir, 'add', 'other.txt');
      const res = run();
      assertRefused(res, file);
      assert.match(res.stderr, /changed while the check ran/);
      assert.doesNotMatch(res.stderr, /other\.txt/);
      assert.equal(head(), before);
    }
  });

  it('passes with untracked files, but its line names them, whatever status.showUntrackedFiles says', (t) => {
    const { dir, write, run } = cleanRepo(t, 'test -f needed.txt');
    git(dir, 'config', 'status.showUntrackedFiles', 'no');
    write('needed.txt', 'x\n');
    write('f.txt', 'two\n');
    git(dir, 'add', 'f.txt');
    const res = run();
    assert.equal(res.status, 0, res.stderr);
    assert.equal((res.stdout + res.stderr).trim(),
      'pre-commit: plans OK, check OK, but run with untracked files this commit leaves out: needed.txt');
  });

  it('a touched file with the same content is no difference, and a long list is cut with a count', (t) => {
    const { dir, write, run } = cleanRepo(t, 'true');
    utimesSync(join(dir, 'other.txt'), 1, 1);
    write('f.txt', 'two\n');
    git(dir, 'add', 'f.txt');
    const res = run();
    assert.equal(res.status, 0, res.stderr);
    for (let i = 10; i < 23; i++) write(`n${i}.txt`, 'a\n');
    git(dir, 'add', '-A');
    for (let i = 10; i < 23; i++) write(`n${i}.txt`, 'b\n');
    assertRefused(run(), 'n10.txt', 'n19.txt', 'and 3 more');
  });

  it('with no check command, only a difference in the plans folder is refused', (t) => {
    const { dir, write, run } = cleanRepo(t, '');
    mkdirSync(join(dir, 'docs/plans/demo/issues'), { recursive: true });
    const ticket = 'docs/plans/demo/issues/01-a.md';
    write('other.txt', 'two\n');
    write(ticket, '# 01: A\n\nno status\n');
    git(dir, 'add', ticket);
    write(ticket, '# 01: A\n\n**Status:** ready-for-agent\n');
    assertRefused(run(), ticket);
    git(dir, 'add', ticket);
    const res = run();
    assert.equal(res.status, 0, res.stderr);
  });

  it('judges the linked worktree the commit is made in', (t) => {
    const { dir, write } = cleanRepo(t, 'true');
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    const wt = join(base.dir, 'wt');
    git(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
    write('other.txt', 'dirty in main only\n');
    const clean = commit(wt, 'f.txt');
    assert.equal(clean.status, 0, clean.stderr);
    writeFileSync(join(wt, 'other.txt'), 'dirty here\n');
    assertRefused(commit(wt, 'f.txt'), 'other.txt');
  });
});

describe('in a clone dispatch made, the check command never comes from a change made there (ticket 226)', () => {
  const conf = (dir, text) => writeFileSync(join(dir, '.nakama.conf'), text);
  // An installed repo whose main has a check that fails and says so.
  function strictRepo(t) {
    const repo = installedRepo();
    t.after(repo.cleanup);
    git(repo.dir, 'checkout', '-q', '-B', 'main');
    conf(repo.dir, 'check_command=echo MAIN-CHECK; exit 7\n');
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-q', '--no-verify', '-m', 'base');
    return repo.dir;
  }
  // A clone of it as dispatch leaves it, with the hook on.
  function cloneOf(t, source) {
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    const dir = join(base.dir, 'clone');
    git(base.dir, 'clone', '-q', '--branch', 'main', source, dir);
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'config', 'core.hooksPath', 'scripts/hooks');
    git(dir, 'remote', 'remove', 'origin');
    writeFileSync(join(dir, '.git', 'dispatch-clone'), 'id');
    return dir;
  }
  const loosen = (dir) => {
    conf(dir, 'check_command=echo OWN-CHECK\n');
    git(dir, 'add', '.nakama.conf');
  };
  const assertMainRan = (res, from) => {
    const said = res.stdout + res.stderr;
    assert.notEqual(res.status, 0, said);
    assert.match(said, /^MAIN-CHECK$/m);
    assert.match(said, from);
    assert.doesNotMatch(said, /^OWN-CHECK$/m);
  };

  for (const branch of ['main', 'ticket-1']) {
    it(`follows the commit it started from, on ${branch}, also after the change is committed`, (t) => {
      const dir = cloneOf(t, strictRepo(t));
      if (branch !== 'main') git(dir, 'checkout', '-q', '-b', branch);
      loosen(dir);
      assertMainRan(commit(dir), /one at the commit this clone started from/);
      git(dir, 'commit', '-q', '--no-verify', '-m', 'the change');
      assertMainRan(commit(dir), /one at the commit this clone started from/);
    });
  }

  it('a config made in the clone does not count when the start commit has none', (t) => {
    const source = strictRepo(t);
    git(source, 'rm', '-q', '.nakama.conf');
    git(source, 'commit', '-q', '--no-verify', '-m', 'no config');
    const dir = cloneOf(t, source);
    conf(dir, 'check_command=echo OWN-CHECK; exit 7\n');
    const res = commit(dir);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /no check_command/);
  });

  it('refuses when the clone no longer knows where it started', (t) => {
    const dir = cloneOf(t, strictRepo(t));
    loosen(dir);
    rmSync(join(dir, '.git/logs'), { recursive: true });
    const res = commit(dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /pre-commit blocked by the config read: the reflog of this clone[^]*\n  Fix: /);
  });
});

describe('ticket branch checks', () => {
  it('reports the selected command and keeps the full check on trunk and detached HEAD', (t) => {
    const { dir, cleanup } = installedRepo();
    t.after(cleanup);
    git(dir, 'checkout', '-B', 'trunk');
    writeFileSync(join(dir, '.nakama.conf'), 'main_branch=trunk\ncheck_command=echo full\nticket_check_command=echo touched\n');
    git(dir, 'add', '.nakama.conf');
    function expectCheck(command) {
      const result = commit(dir);
      assert.equal(result.status, 0, result.stderr);
      assert.ok((result.stdout + result.stderr).includes(command), result.stderr);
    }
    expectCheck('echo full');
    git(dir, 'switch', '-c', 'topic');
    expectCheck('echo touched');
    git(dir, 'switch', '--detach');
    expectCheck('echo full');
  });

  it('blocks a failing changed test even with a passing full command', (t) => {
    const { dir, cleanup } = installedRepo();
    t.after(cleanup);
    writeFileSync(join(dir, 'scripts/test-touched.mjs'), readFileSync(new URL('../scripts/test-touched.mjs', import.meta.url)));
    git(dir, 'checkout', '-B', 'main');
    writeFileSync(join(dir, '.nakama.conf'), 'check_command=true\nticket_check_command=node scripts/test-touched.mjs\n');
    git(dir, 'add', '.');
    assert.equal(commit(dir).status, 0);
    git(dir, 'switch', '-C', 'topic');
    mkdirSync(join(dir, 'test'), { recursive: true });
    writeFileSync(join(dir, 'test/bad.test.mjs'), 'throw Error("broken behaviour")');
    git(dir, 'add', '.');
    const result = spawnSync('git', ['commit', '-qm', 'broken test'], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /broken behaviour/);
    assert.match(result.stderr, /check command `node scripts\/test-touched.mjs`/);
  });

  it('still enforces the full command on a topic without the option', (t) => {
    const { dir, cleanup } = installedRepo();
    t.after(cleanup);
    git(dir, 'checkout', '-B', 'topic');
    setCheck(dir, 'false');
    assert.match(commit(dir).stderr, /check command `false`/);
  });
});

it('distinguishes selected tests, full suite and no tests in successful hook summaries', (t) => {
  const { dir, cleanup } = installedRepo();
  t.after(cleanup);
  git(dir, 'checkout', '-B', 'main');
  writeFileSync(join(dir, 'scripts/test-touched.mjs'), readFileSync(new URL('../scripts/test-touched.mjs', import.meta.url)));
  writeFileSync(join(dir, '.nakama.conf'), 'check_command=true\nticket_check_command=node scripts/test-touched.mjs\n');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo FULL-RUN' } }));
  git(dir, 'add', '.');
  assert.equal(commit(dir).status, 0);
  git(dir, 'switch', '-c', 'topic');
  mkdirSync(join(dir, 'test'), { recursive: true });
  const summaries = ['test/new.test.mjs', 'unmapped.mjs', 'notes.md'].map(file => {
    const result = commit(dir, file);
    assert.equal(result.status, 0, result.stderr);
    return (result.stdout + result.stderr).trim();
  });
  assert.deepEqual(summaries.map(line => line.match(/selected tests|full suite|no tests/)?.[0]),
    ['selected tests', 'full suite', 'no tests'], summaries.join('\n'));
});

it('passes the commit index only on a ticket even when both commands are identical', (t) => {
  const { dir, cleanup } = installedRepo();
  t.after(cleanup);
  git(dir, 'checkout', '-B', 'main');
  const command = 'test -n "$NAKAMA_COMMIT_INDEX" && echo ticket || echo full';
  writeFileSync(join(dir, '.nakama.conf'), `check_command=${command}\nticket_check_command=${command}\n`);
  git(dir, 'add', '.nakama.conf');
  function check() {
    const result = commit(dir);
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(join(dir, '.git/nakama-pre-commit-check.log'), 'utf8').trim();
  }
  const main = check();
  git(dir, 'switch', '-c', 'topic');
  const ticket = check();
  git(dir, 'switch', '--detach');
  assert.deepEqual([main, ticket, check()], ['full', 'ticket', 'full']);
});

describe('Dash redirects (477)', () => {
  for (const branch of ['main', 'topic']) {
    for (const op of ['&>', '&>>']) {
      it(`guards only the selected ${branch} check for ${op} and preserves portable output`, (t) => {
        const { dir, cleanup } = createScratchRepo();
        t.after(cleanup);
        git(dir, 'config', 'core.hooksPath', join(REPO_ROOT, 'kit/scripts/hooks'));
        git(dir, 'config', 'user.name', 'Test');
        git(dir, 'config', 'user.email', 'test@example.com');
        git(dir, 'checkout', '-B', branch);
        writeFileSync(join(dir, '.gitignore'), 'test.log\n');
        writeFileSync(join(dir, 'test.js'), 'console.log(process.argv[2]); console.error("err"); process.exitCode = +process.argv[3];');
        const unsafe = `node test.js out 7 ${op} test.log`;
        function attempt(selected, other) {
          const [full, ticket] = branch === 'main' ? [selected, other] : [other, selected];
          writeFileSync(join(dir, '.nakama.conf'), `check_command=${full}\nticket_check_command=${ticket}\n`);
          git(dir, 'add', '.');
          return commit(dir);
        }
        for (const selected of [unsafe, `node test.js "${op}" 0`, `sh -c '${unsafe}'`]) {
          const refused = attempt(selected, 'true');
          assert.equal(refused.status, 1, refused.stderr);
          assert.match(refused.stderr, /Dash.*> file 2>&1.*script file/);
          assert.doesNotMatch(refused.stderr, /check OK/);
          assert.equal(git(dir, 'branch', '--list'), '');
        }
        const log = join(dir, 'test.log');
        assert.equal(existsSync(log), false);
        const portable = (code) => `echo ready >&2 && node test.js out ${code} ${op.slice(1)} test.log 2>&1`;
        const failed = attempt(portable(7), unsafe);
        assert.equal(failed.status, 1, failed.stderr);
        assert.match(failed.stderr, /exited with 7/);
        assert.equal(readFileSync(log, 'utf8'), 'out\nerr\n');
        const passed = attempt(portable(0), unsafe);
        assert.equal(passed.status, 0, passed.stderr);
        assert.match(passed.stderr, /check OK/);
        assert.equal(readFileSync(log, 'utf8'), 'out\nerr\n'.repeat(op === '&>>' ? 2 : 1));
      });
    }
  }
});
