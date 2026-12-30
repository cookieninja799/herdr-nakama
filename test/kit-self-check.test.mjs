import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { chain, commit, git, setCheck } from './helpers/pre-commit-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

// Onboarding 02: the kit self-check. Every run happens in a scratch repo built by the
// installer helper; no test reads or writes this repo's working files.
const SELF_CHECK_CLI = join(REPO_ROOT, 'kit', 'scripts', 'kit-self-check.mjs');

// A fresh installed scratch repo: the kit copied in, nothing of the repo's own in it yet.
function installedRepo(t) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const res = runInstaller(repo.dir);
  assert.equal(res.status, 0, res.stderr);
  return repo;
}

function runSelfCheck(cwd) {
  return spawnSync(process.execPath, [SELF_CHECK_CLI], { cwd, encoding: 'utf8' });
}

const MISMATCH_SPEC = `# Demo plan

**Status:** ready-for-agent

## Tickets

| # | Ticket | Status |
| - | ------ | ------ |
| 01 | [First slice](issues/01-first.md) | done |
`;

const MISMATCH_TICKET = `# 01: First slice

**Status:** ready-for-agent
`;

function writePlan(repo, spec, ticket) {
  mkdirSync(join(repo.dir, 'docs', 'plans', 'demo', 'issues'), { recursive: true });
  writeFileSync(join(repo.dir, 'docs', 'plans', 'demo', 'spec.md'), spec);
  writeFileSync(join(repo.dir, 'docs', 'plans', 'demo', 'issues', '01-first.md'), ticket);
}

describe('kit self-check (onboarding 02)', () => {
  it('exits 0 on a freshly installed scratch repo', (t) => {
    const repo = installedRepo(t);
    const res = runSelfCheck(repo.dir);
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /plan check/i);
    assert.match(res.stdout, /staffing check/i);
    assert.match(res.stdout, /adapter check/i);
    // The check headers print on every run, so the only proof of a green run is the
    // absence of the failure line the script prints when a check fails.
    assert.doesNotMatch(res.stdout, /FAILED/);
    assert.match(res.stdout, /Kit self-check OK/);
  });

  it('exits non-zero and names the plan check when a ticket disagrees with its spec row', (t) => {
    const repo = installedRepo(t);
    writePlan(repo, MISMATCH_SPEC, MISMATCH_TICKET);
    const res = runSelfCheck(repo.dir);
    assert.notEqual(res.status, 0);
    // The failing check must be named on the failure line, not just in a header.
    assert.match(res.stdout + res.stderr, /Kit self-check FAILED: plan check/);
  });

  it('exits non-zero and names the staffing check when the staffing file is broken', (t) => {
    const repo = installedRepo(t);
    writeFileSync(join(repo.dir, 'docs', 'agents', 'staffing.json'), '{"roles": [oops}\n');
    const res = runSelfCheck(repo.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stdout + res.stderr, /Kit self-check FAILED: staffing check/);
  });

  // v1 262: the check compared its own address with a raw path, and did nothing in such a folder.
  for (const name of ['with space', 'with ü']) {
    it(`fails on a broken adapter in a repo path ${name}`, (t) => {
      const base = createScratchRepo({ git: false });
      t.after(base.cleanup);
      const dir = join(base.dir, name);
      spawnSync('git', ['init', '-q', dir]);
      const install = runInstaller(dir);
      assert.equal(install.status, 0, install.stderr);
      assert.equal(runSelfCheck(dir).status, 0);
      writeFileSync(join(dir, 'docs', 'agents', 'adapters', 'claude-code', 'adapter.json'), '{ oops');
      const res = runSelfCheck(dir);
      assert.notEqual(res.status, 0, res.stdout);
      assert.match(res.stdout + res.stderr, /Kit self-check FAILED: adapter check/);
    });
  }

  it('checks the adapters of a repo named through a link (ticket 273)', (t) => {
    const repo = installedRepo(t);
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    const link = join(base.dir, 'link');
    symlinkSync(repo.dir, link);
    // As an argument: a working directory would be resolved before the self-check sees it.
    const run = () => spawnSync(process.execPath, [SELF_CHECK_CLI, link], { cwd: base.dir, encoding: 'utf8' });
    const good = run();
    assert.equal(good.status, 0, `${good.stdout}\n${good.stderr}`);
    assert.ok(good.stdout.includes(`${join(link, 'docs', 'agents', 'staffing.json')}: every harness has an adapter\n`));
    writeFileSync(join(repo.dir, 'docs', 'agents', 'adapters', 'claude-code', 'adapter.json'), '{ oops');
    const bad = run();
    assert.notEqual(bad.status, 0, bad.stdout);
    assert.match(bad.stderr, /Kit self-check FAILED: adapter check$/m);
  });

  it('ignores the repo\'s own source and tests: a failing unrelated test still passes', (t) => {
    const repo = installedRepo(t);
    writeFileSync(join(repo.dir, 'package.json'), JSON.stringify({ scripts: { test: 'exit 1' } }));
    mkdirSync(join(repo.dir, 'test'), { recursive: true });
    writeFileSync(join(repo.dir, 'test', 'broken.test.mjs'), 'throw new Error("not the kit\'s business");\n');
    const res = runSelfCheck(repo.dir);
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  });

  it('calls the installed check scripts: a stub\'s sentinel proves the self-check invokes them', (t) => {
    // Real run: each installed check script is replaced by a stub that only prints a
    // sentinel. The sentinel appearing in the self-check output proves the self-check
    // invoked the installed script rather than doing the check itself.
    const repo = installedRepo(t);
    const stubs = {
      'check-plans.mjs': 'PLAN_STUB',
      'check-staffing.mjs': 'STAFFING_STUB',
      'check-adapters.mjs': 'ADAPTER_STUB',
    };
    for (const [script, sentinel] of Object.entries(stubs)) {
      writeFileSync(
        join(repo.dir, 'scripts', script),
        `console.log('${sentinel}');\nprocess.exit(1);\n`,
      );
    }
    const res = runSelfCheck(repo.dir);
    assert.notEqual(res.status, 0);
    for (const sentinel of Object.values(stubs)) {
      assert.match(res.stdout, new RegExp(sentinel));
    }
  });

  // Each case is a checker that exits 0 without its own OK line last.
  for (const [label, script, okLine] of [
    ['plan check', 'check-plans.mjs', () => 'Plans OK'],
    ['staffing check', 'check-staffing.mjs', (file) => `${file}: ok`],
    ['adapter check', 'check-adapters.mjs', (file) => `${file}: every harness has an adapter`],
  ]) {
    it(`fails and names the ${label} when its checker exits 0 without its OK line last (ticket 273)`, (t) => {
      const repo = installedRepo(t);
      const ok = okLine(join(realpathSync(repo.dir), 'docs', 'agents', 'staffing.json'));
      const run = (output) => {
        writeFileSync(join(repo.dir, 'scripts', script), `process.stdout.write(${JSON.stringify(output)});\n`);
        return runSelfCheck(repo.dir);
      };
      for (const output of ['', '\n', `${ok}\nSTOPPED-EARLY\n`, `not ${ok}\n`, `${ok} \n`, `${ok}\n\n`]) {
        const res = run(output);
        assert.notEqual(res.status, 0, JSON.stringify(output));
        assert.match(res.stderr, new RegExp(`Kit self-check FAILED: ${label}$`, 'm'), JSON.stringify(output));
        assert.match(res.stderr, /exited 0, but its last line is not/);
        assert.doesNotMatch(res.stdout, /Kit self-check OK/);
      }
      // The same stub passes with the line, so the line alone decided the runs above.
      for (const output of [`${ok}\n`, `Warning\n${ok}\r\n`]) {
        const res = run(output);
        assert.equal(res.status, 0, res.stderr);
      }
    });
  }

  for (const value of ['work/plans', './work/plans/']) {
    it(`finds a bad ticket under plans_dir=${value}`, (t) => {
      const repo = installedRepo(t);
      writeFileSync(join(repo.dir, '.nakama.conf'), `plans_dir=${value}\n`);
      mkdirSync(join(repo.dir, 'work'), { recursive: true });
      writePlan(repo, MISMATCH_SPEC, MISMATCH_TICKET);
      renameSync(join(repo.dir, 'docs', 'plans'), join(repo.dir, 'work', 'plans'));
      const res = runSelfCheck(repo.dir);
      assert.match(res.stdout + res.stderr, /Kit self-check FAILED: plan check/);
      // The finding names the ticket: a refused folder fails the plan check too.
      assert.match(res.stdout + res.stderr, /demo\/issues\/01-first\.md/);
    });
  }

  it('reads a linked docs/plans without the setting, as before', (t) => {
    const repo = installedRepo(t);
    writePlan(repo, MISMATCH_SPEC.replace('done', 'ready-for-agent'), MISMATCH_TICKET);
    renameSync(join(repo.dir, 'docs', 'plans'), join(repo.dir, 'real-plans'));
    symlinkSync(join('..', 'real-plans'), join(repo.dir, 'docs', 'plans'));
    const good = runSelfCheck(repo.dir);
    assert.equal(good.status, 0, `${good.stdout}\n${good.stderr}`);
    writeFileSync(join(repo.dir, 'real-plans', 'demo', 'spec.md'), MISMATCH_SPEC);
    const bad = runSelfCheck(repo.dir);
    assert.match(bad.stdout + bad.stderr, /demo\/issues\/01-first\.md/);
  });

  it('runs the plan check when only stage is wrong, as before', (t) => {
    const repo = installedRepo(t);
    writeFileSync(join(repo.dir, '.nakama.conf'), 'stage=preview\n');
    const good = runSelfCheck(repo.dir);
    assert.equal(good.status, 0, `${good.stdout}\n${good.stderr}`);
    writePlan(repo, MISMATCH_SPEC, MISMATCH_TICKET);
    const bad = runSelfCheck(repo.dir);
    assert.match(bad.stdout + bad.stderr, /demo\/issues\/01-first\.md/);
  });

  it('refuses a plans_dir outside the repo instead of checking docs/plans', (t) => {
    const repo = installedRepo(t);
    writeFileSync(join(repo.dir, '.nakama.conf'), 'plans_dir=..\n');
    const res = runSelfCheck(repo.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /plans_dir/);
    assert.match(res.stderr, /Kit self-check FAILED: plan check/);
  });
});

describe('the self-check says when commits are not checked (v1 306)', () => {
  const VERSION = readFileSync(join(REPO_ROOT, 'VERSION'), 'utf8').trim();
  const identify = (dir) => {
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.com');
  };
  // An installed, committed repo and a clone of it, both real.
  function cloned(t) {
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    const origin = join(base.dir, 'origin');
    mkdirSync(origin);
    git(origin, 'init', '-q');
    identify(origin);
    const res = runInstaller(origin);
    assert.equal(res.status, 0, res.stderr);
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'install');
    const clone = join(base.dir, 'a clone');
    git(base.dir, 'clone', '-q', origin, clone);
    identify(clone);
    return { base: base.dir, origin, clone };
  }
  // The clone's own copy of the script, as a user runs it.
  function check(dir) {
    const res = spawnSync(process.execPath, ['scripts/kit-self-check.mjs'], { cwd: dir, encoding: 'utf8' });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /^Kit self-check OK/m);
    return res.stdout;
  }
  const off = /^Not in force: the kit's pre-commit hook, so commits here are not checked/m;
  const own = /^Not in force: the kit's pre-commit hook, unless your own hook runs it/m;
  const silent = (dir) => assert.doesNotMatch(check(dir), /Not in force|Not checked/);

  it('a clone is told, and the installer it names turns the check on', (t) => {
    const { origin, clone } = cloned(t);
    silent(origin);
    setCheck(clone, 'false');
    // Staged, so it goes in with this commit: the hook refuses while a tracked file differs (v1 316).
    git(clone, 'add', '.nakama.conf');
    // The hole: Git says nothing about the missing hook.
    assert.equal(commit(clone, 'unchecked').status, 0);
    const out = check(clone);
    assert.match(out, off);
    assert.ok(out.includes(`npx herdr-nakama@${VERSION}\n`), out);
    const install = runInstaller(clone);
    assert.equal(install.status, 0, install.stderr);
    // The installer leaves nothing to stage, so the next commit reaches the check command.
    assert.equal(git(clone, 'status', '--porcelain'), '');
    silent(clone);
    const blocked = commit(clone, 'checked');
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /check command `false`/);
  });

  it('a linked worktree of an installed repo is not told', (t) => {
    const { base, origin } = cloned(t);
    const wt = join(base, 'wt');
    git(origin, 'worktree', 'add', '-q', '-b', 'side', wt);
    silent(wt);
  });

  it('a hooks folder that is not there and a hook that cannot run are told', (t) => {
    const { base, origin } = cloned(t);
    chmodSync(join(origin, 'scripts/hooks/pre-commit'), 0o644);
    assert.match(check(origin), off);
    chmodSync(join(origin, 'scripts/hooks/pre-commit'), 0o755);
    silent(origin);
    git(origin, 'config', 'core.hooksPath', join(base, 'gone'));
    const out = check(origin);
    assert.match(out, off);
    assert.ok(out.includes(join(base, 'gone', 'pre-commit')), out);
  });

  it('your own hook is named, unless it holds the line that runs the kit\'s', (t) => {
    const { clone } = cloned(t);
    const hook = join(clone, '.git/hooks/pre-commit');
    writeFileSync(hook, '#!/bin/sh\n# not yet: scripts/hooks/pre-commit\nexit 0\n', { mode: 0o755 });
    const out = check(clone);
    assert.match(out, own);
    assert.doesNotMatch(out, off);
    assert.ok(out.includes(realpathSync(hook)), out);
    writeFileSync(hook, `#!/bin/sh\n${chain}\n`);
    silent(clone);
  });

  it('the kit\'s hook with an older or missing module is not current, and is not called your own', (t) => {
    const { origin } = cloned(t);
    const module = join(origin, 'scripts/hooks/pre-commit.mjs');
    const text = readFileSync(module, 'utf8');
    assert.ok(text.includes('nakama-hook: config-from-main'));
    // The hook's folder as Git names it: the path the installer set.
    const path = join(git(origin, 'config', 'core.hooksPath'), 'pre-commit.mjs');
    const expectNotCurrent = () => {
      const out = check(origin);
      assert.ok(out.includes(`Not in force: the kit's current pre-commit hook (missing or from an older kit: ${path})\n`), out);
      assert.ok(out.includes(`Fix: run the installer in ${realpathSync(origin)}; --force replaces an edited hook: npx herdr-nakama@${VERSION}\n`), out);
      assert.doesNotMatch(out, /your own hook|your hook/);
    };
    writeFileSync(module, text.replace('nakama-hook: config-from-main', 'older'));
    expectNotCurrent();
    rmSync(module);
    expectNotCurrent();
    const install = runInstaller(origin, { args: ['--force'] });
    assert.equal(install.status, 0, install.stderr);
    silent(origin);
  });

  it('a relative hooks path counts from the top of the checkout', (t) => {
    const { clone } = cloned(t);
    git(clone, 'config', 'core.hooksPath', 'scripts/hooks');
    silent(clone);
  });

  it('the README says a clone has no commit check until the installer runs there', () => {
    const readme = readPlainReadme(REPO_ROOT);
    const line = readme.split('\n').find((l) => l.startsWith('**After cloning an installed repo**'));
    assert.match(line ?? '', /commits in the clone are not checked/);
    assert.match(line, /run the installer once in the clone/);
    assert.match(line, /node scripts\/kit-self-check\.mjs/);
  });
});
