import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { chain, commit, git, mainHooks, setCheck } from './helpers/pre-commit-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

// Ticket 131: a linked worktree runs the main checkout's hook and reads its config.
describe('a ticket branch cannot change what the pre-commit runs (ticket 131)', () => {
  // An installed, committed repo and a linked worktree beside it, in a path with spaces.
  function withWorktree(t, { install = true } = {}) {
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    const main = join(base.dir, 'main checkout');
    const wt = join(base.dir, 'work tree');
    mkdirSync(main);
    git(main, 'init', '-q');
    git(main, 'config', 'user.name', 'Test');
    git(main, 'config', 'user.email', 'test@example.com');
    if (install) assert.equal(runInstaller(main).status, 0);
    git(main, 'add', '-A');
    git(main, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'base');
    git(main, 'worktree', 'add', '-q', '-b', 'side', wt);
    return { base: base.dir, main, wt };
  }
  const marker = (file, word) => writeFileSync(file, `#!/bin/sh\necho ${word} >> "${file.split('/scripts/')[0]}/../ran"\n`, { mode: 0o755 });

  it('a pre-commit, script and config edited in the worktree do not run there; main\'s do', (t) => {
    const { main, wt } = withWorktree(t);
    setCheck(main, 'echo main-check; exit 7');
    setCheck(wt, 'true');
    writeFileSync(join(wt, 'scripts/hooks/pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(wt, 'scripts/hooks/pre-commit.mjs'), 'process.exit(0);\n');
    git(wt, 'add', '-A');
    const res = commit(wt);
    assert.notEqual(res.status, 0);
    assert.match(res.stdout + res.stderr, /main-check/);
    setCheck(main, 'true');
    setCheck(wt, 'false');
    git(wt, 'add', '-A');
    assert.equal(commit(wt).status, 0);
  });

  it('the check command and plan check still judge the worktree', (t) => {
    const { main, wt } = withWorktree(t);
    setCheck(main, 'test -f only-in-worktree');
    writeFileSync(join(wt, 'only-in-worktree'), '');
    const res = commit(wt);
    assert.equal(res.status, 0, res.stderr);
  });

  it('the source layout: hooks:install sets the main checkout\'s hooks, also from a worktree', (t) => {
    const { main, wt } = withWorktree(t, { install: false });
    cpSync(join(REPO_ROOT, 'kit/scripts'), join(main, 'kit/scripts'), { recursive: true });
    const script = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts['hooks:install'];
    for (const cwd of [main, wt]) {
      execFileSync('sh', ['-c', script], { cwd });
      assert.equal(git(cwd, 'config', '--local', 'core.hooksPath'), join(realpathSync(main), 'kit/scripts/hooks'));
      git(main, 'config', '--unset', 'core.hooksPath');
    }
  });

  it('hooks:install refuses in a linked worktree whose main checkout git does not record', (t) => {
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    const main = join(base.dir, 'main');
    const wt = join(base.dir, 'wt');
    mkdirSync(main);
    git(main, 'init', '-q', `--separate-git-dir=${join(base.dir, 'store')}`);
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
    git(main, 'worktree', 'add', '-q', '-b', 'side', wt);
    // The parent of the git store holds a hook of its own.
    cpSync(join(REPO_ROOT, 'kit/scripts'), join(base.dir, 'kit/scripts'), { recursive: true });
    const script = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts['hooks:install'];
    const res = spawnSync('sh', ['-c', script], { cwd: wt, encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /cannot find the main checkout/);
    assert.equal(spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: wt }).status, 1);
  });

  it('the printed chain line runs the main checkout\'s hook, and blocks when main has none', (t) => {
    const { main, wt } = withWorktree(t);
    git(main, 'config', '--unset', 'core.hooksPath');
    writeFileSync(join(main, '.git/hooks/pre-commit'), `#!/bin/sh\n${chain}\n`, { mode: 0o755 });
    setCheck(main, 'echo main-check; exit 7');
    writeFileSync(join(wt, 'scripts/hooks/pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    for (const dir of [main, wt]) {
      git(dir, 'add', '-A');
      const res = commit(dir);
      assert.notEqual(res.status, 0, dir);
      assert.match(res.stdout + res.stderr, /main-check/);
    }
    rmSync(join(main, 'scripts/hooks'), { recursive: true });
    const res = commit(wt);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /no current kit pre-commit in the main checkout/);
  });

  it('a re-run migrates the old relative value once, then changes nothing', (t) => {
    const { main } = withWorktree(t);
    git(main, 'config', '--local', 'core.hooksPath', 'scripts/hooks');
    const dry = runInstaller(main, { args: ['--dry-run'] });
    assert.ok(dry.stdout.includes(`set core.hooksPath ${mainHooks(main)}`), dry.stdout);
    assert.equal(git(main, 'config', '--local', 'core.hooksPath'), 'scripts/hooks');
    writeFileSync(join(main, '.git/config.lock'), '');
    assert.notEqual(runInstaller(main).status, 0);
    rmSync(join(main, '.git/config.lock'));
    assert.equal(runInstaller(main).status, 0);
    assert.equal(git(main, 'config', '--local', 'core.hooksPath'), mainHooks(main));
    const again = runInstaller(main);
    assert.match(again.stdout, /Nothing changed/);
    assert.doesNotMatch(again.stdout, /not active/);
  });

  const hooksPath = (dir) => spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim();

  it('install from a worktree whose main checkout has no hook leaves the setting unset and says so', (t) => {
    const { main, wt } = withWorktree(t, { install: false });
    for (const args of [['--dry-run'], []]) {
      const res = runInstaller(wt, { args });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /skip core\.hooksPath \(the main checkout has no scripts\/hooks\/pre-commit\)\nwarning: the kit pre-commit is not active/);
      assert.doesNotMatch(res.stdout, /^set core\.hooksPath/m);
      assert.equal(hooksPath(main), '');
    }
    // Once the main checkout has the kit, the same command sets its hook.
    assert.equal(runInstaller(main).status, 0);
    git(main, 'config', '--unset', 'core.hooksPath');
    assert.equal(runInstaller(wt).status, 0);
    assert.equal(hooksPath(main), mainHooks(main));
  });

  it('that install keeps the user\'s own hooks and prints the chaining line', (t) => {
    for (const own of ['setting', 'default folder']) {
      const { main, wt } = withWorktree(t, { install: false });
      if (own === 'setting') git(main, 'config', 'core.hooksPath', 'my-hooks');
      else {
        mkdirSync(join(main, '.git/hooks'), { recursive: true });
        writeFileSync(join(main, '.git/hooks/pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
      }
      const res = runInstaller(wt);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(res.stdout.split('\n').includes(chain), res.stdout);
      assert.equal(hooksPath(main), own === 'setting' ? 'my-hooks' : '');
    }
  });

  const snapshot = (dir) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8' });
  const assertRefused = (res) => {
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /core\.hooksPath is still scripts\/hooks/);
    assert.match(res.stderr, /Nothing was written/);
  };
  // A kit hook from before ticket 131: it reads the config of whatever checkout it judges.
  function oldHook(dir, folder = 'scripts/hooks') {
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, 'pre-commit'), '#!/bin/sh\nexec node "$(dirname "$0")/pre-commit.mjs"\n', { mode: 0o755 });
    writeFileSync(join(dir, folder, 'pre-commit.mjs'), '// Pre-commit guardrail.\n');
  }

  it('a re-run from such a worktree refuses to keep an old relative value', (t) => {
    const { main, wt } = withWorktree(t, { install: false });
    git(main, 'config', 'core.hooksPath', 'scripts/hooks');
    for (const args of [['--dry-run'], []]) {
      assertRefused(runInstaller(wt, { args }));
      assert.equal(hooksPath(main), 'scripts/hooks');
      assert.equal(snapshot(wt), '');
    }
  });

  it('a separate git dir with an old relative value refuses the migration', (t) => {
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    const main = join(base.dir, 'main');
    const wt = join(base.dir, 'wt');
    mkdirSync(main);
    git(main, 'init', '-q', `--separate-git-dir=${join(base.dir, 'store')}`);
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
    git(main, 'worktree', 'add', '-q', '-b', 'side', wt);
    git(main, 'config', 'core.hooksPath', 'scripts/hooks');
    const res = runInstaller(wt);
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /could not find its main checkout[^]*Nothing was written/);
    assert.equal(hooksPath(main), 'scripts/hooks');
  });

  it('install from a worktree does not point at an older hook in the main checkout', (t) => {
    const { main, wt } = withWorktree(t, { install: false });
    oldHook(main);
    for (const args of [['--dry-run'], []]) {
      const res = runInstaller(wt, { args });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /skip core\.hooksPath \(.*older kit/);
      assert.doesNotMatch(res.stdout, /^set core\.hooksPath/m);
      assert.equal(hooksPath(main), '');
    }
    git(main, 'config', 'core.hooksPath', 'scripts/hooks');
    assertRefused(runInstaller(wt));
    assert.equal(hooksPath(main), 'scripts/hooks');
  });

  it('an edited older hook in the main checkout is not migrated to until it is upgraded', (t) => {
    const { main } = withWorktree(t);
    // Recorded in the manifest as installed, then edited: the installer keeps it.
    const mjs = join(main, 'scripts/hooks/pre-commit.mjs');
    writeFileSync(mjs, '// my older hook\n');
    git(main, 'config', 'core.hooksPath', 'scripts/hooks');
    assertRefused(runInstaller(main));
    assert.equal(readFileSync(mjs, 'utf8'), '// my older hook\n');
    const forced = runInstaller(main, { args: ['--force'] });
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(hooksPath(main), mainHooks(main));
  });

  it('the README carries the printed chain line', () => {
    assert.ok(readPlainReadme(REPO_ROOT).includes(`\`${chain}\``));
  });

  // Every main-checkout hook the chain line must neither run nor skip.
  const brokenMainHooks = {
    'an older hook': (dir) => writeFileSync(join(dir, 'pre-commit.mjs'), '// Pre-commit guardrail.\n'),
    'a wrapper without its module': (dir) => rmSync(join(dir, 'pre-commit.mjs')),
    'a module without its wrapper': (dir) => rmSync(join(dir, 'pre-commit')),
    'a wrapper that is not executable': (dir) => chmodSync(join(dir, 'pre-commit'), 0o644),
  };
  for (const [name, damage] of Object.entries(brokenMainHooks)) {
    it(`the chain line blocks a worktree on ${name} in the main checkout`, (t) => {
      const { base, main, wt } = withWorktree(t);
      git(main, 'config', '--unset', 'core.hooksPath');
      writeFileSync(join(main, '.git/hooks/pre-commit'), `#!/bin/sh\n${chain}\n`, { mode: 0o755 });
      writeFileSync(join(main, 'scripts/hooks/pre-commit'), `#!/bin/sh\ntouch "${join(base, 'ran')}"\n`, { mode: 0o755 });
      damage(join(main, 'scripts/hooks'));
      // With and without the kit's hook on the branch.
      for (const branchHasHook of [true, false]) {
        if (!branchHasHook) rmSync(join(wt, 'scripts/hooks'), { recursive: true });
        const res = commit(wt);
        assert.notEqual(res.status, 0, `branch hook: ${branchHasHook}`);
        assert.match(res.stderr, /no current kit pre-commit in the main checkout/);
        assert.equal(existsSync(join(base, 'ran')), false);
      }
    });
  }

  it('the chain line skips a repo without the kit, also in a linked worktree', (t) => {
    const { main, wt } = withWorktree(t, { install: false });
    mkdirSync(join(main, '.git/hooks'), { recursive: true });
    writeFileSync(join(main, '.git/hooks/pre-commit'), `#!/bin/sh\n${chain}\n`, { mode: 0o755 });
    for (const dir of [main, wt]) {
      const res = commit(dir);
      assert.equal(res.status, 0, res.stderr);
    }
  });

  it('install does not point at a main-checkout wrapper without its module', (t) => {
    const { main, wt } = withWorktree(t);
    git(main, 'config', '--unset', 'core.hooksPath');
    rmSync(join(main, 'scripts/hooks/pre-commit.mjs'));
    for (const args of [['--dry-run'], []]) {
      const res = runInstaller(wt, { args });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /skip core\.hooksPath \(.*pre-commit\.mjs is missing or from an older kit/);
      assert.doesNotMatch(res.stdout, /^set core\.hooksPath/m);
      assert.equal(hooksPath(main), '');
    }
    git(main, 'config', 'core.hooksPath', 'scripts/hooks');
    assertRefused(runInstaller(wt));
    assert.equal(hooksPath(main), 'scripts/hooks');
    // A run in the main checkout supplies the module, so it may point there.
    const res = runInstaller(main);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(hooksPath(main), mainHooks(main));
  });

  describe('hooks:install', () => {
    const script = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts['hooks:install'];
    const run = (cwd, env = process.env) => spawnSync('sh', ['-c', script], { cwd, env, encoding: 'utf8' });
    const source = (t) => {
      const repos = withWorktree(t, { install: false });
      cpSync(join(REPO_ROOT, 'kit/scripts'), join(repos.main, 'kit/scripts'), { recursive: true });
      return repos;
    };
    const stored = (dir) => spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout;

    it('keeps a user\'s own local value', (t) => {
      const { main, wt } = source(t);
      for (const value of ['my-hooks', 'kit/scripts/hooks\n', '']) {
        git(main, 'config', 'core.hooksPath', value);
        for (const cwd of [main, wt]) {
          const res = run(cwd);
          assert.equal(res.status, 0, res.stderr);
          assert.match(res.stderr, /left as is/);
          assert.equal(stored(main), `${value}\n`);
        }
      }
    });

    it('does not override an inherited value', (t) => {
      const { base, main } = source(t);
      const env = { ...process.env, HOME: base, XDG_CONFIG_HOME: join(base, '.config') };
      writeFileSync(join(base, '.gitconfig'), '[core]\n\thooksPath = global-hooks\n');
      const res = run(main, env);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /global-hooks; left as is/);
      assert.equal(stored(main), '');
    });

    it('migrates the exact old kit value', (t) => {
      const { main, wt } = source(t);
      for (const cwd of [main, wt]) {
        git(main, 'config', 'core.hooksPath', 'kit/scripts/hooks');
        const res = run(cwd);
        assert.equal(res.status, 0, res.stderr);
        assert.equal(stored(main), `${join(realpathSync(main), 'kit/scripts/hooks')}\n`);
      }
    });

    it('refuses a main-checkout wrapper without its module', (t) => {
      const { main, wt } = source(t);
      rmSync(join(main, 'kit/scripts/hooks/pre-commit.mjs'));
      for (const cwd of [main, wt]) {
        const res = run(cwd);
        assert.notEqual(res.status, 0);
        assert.match(res.stderr, /update the main checkout first/);
        assert.equal(stored(main), '');
      }
    });

    it('refuses while the main checkout\'s hook is older', (t) => {
      const { main, wt } = withWorktree(t, { install: false });
      oldHook(main, 'kit/scripts/hooks');
      for (const value of [null, 'kit/scripts/hooks']) {
        if (value) git(main, 'config', 'core.hooksPath', value);
        const res = run(wt);
        assert.notEqual(res.status, 0);
        assert.match(res.stderr, /update the main checkout first/);
        assert.equal(stored(main), value ? `${value}\n` : '');
      }
    });
  });

  it('blocks when git cannot resolve the common directory, without using the branch\'s config', (t) => {
    const { base, wt } = withWorktree(t);
    setCheck(wt, `touch "${join(base, 'ran')}"`);
    const res = spawnSync(process.execPath, [join(wt, 'scripts/hooks/pre-commit.mjs')], {
      cwd: wt, encoding: 'utf8', env: { ...process.env, GIT_DIR: join(base, 'no such dir') },
    });
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /pre-commit blocked by the config read/);
    assert.equal(existsSync(join(base, 'ran')), false);
  });

  // A checkout turned into a bare store named .git, its old files still beside it.
  it('a bare store named .git is not a main checkout: nothing beside it is used', (t) => {
    const { main, wt } = withWorktree(t);
    cpSync(join(REPO_ROOT, 'kit/scripts'), join(main, 'kit/scripts'), { recursive: true });
    setCheck(main, 'true');
    git(main, 'config', 'core.bare', 'true');
    const res = commit(wt);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /cannot find the main checkout/);

    git(wt, 'config', '--local', '--unset', 'core.hooksPath');
    const script = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts['hooks:install'];
    const source = spawnSync('sh', ['-c', script], { cwd: wt, encoding: 'utf8' });
    assert.notEqual(source.status, 0);
    assert.match(source.stderr, /cannot find the main checkout/);
    const install = runInstaller(wt);
    assert.notEqual(install.status, 0, install.stdout);
    assert.match(install.stderr, /bare repository\. Nothing was written/);
    assert.equal(hooksPath(wt), '');

    mkdirSync(join(main, '.git/hooks'), { recursive: true });
    writeFileSync(join(main, '.git/hooks/pre-commit'), `#!/bin/sh\n${chain}\n`, { mode: 0o755 });
    writeFileSync(join(main, 'scripts/hooks/pre-commit'), '#!/bin/sh\necho stray\n', { mode: 0o755 });
    const chained = commit(wt);
    assert.notEqual(chained.status, 0);
    assert.doesNotMatch(chained.stdout + chained.stderr, /stray/);
    assert.match(chained.stderr, /no current kit pre-commit in the main checkout/);
  });

  it('a linked worktree with no findable main checkout blocks the commit', (t) => {
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    const main = join(base.dir, 'main');
    const wt = join(base.dir, 'wt');
    mkdirSync(main);
    git(main, 'init', '-q');
    git(main, 'config', 'user.name', 'Test');
    git(main, 'config', 'user.email', 'test@example.com');
    assert.equal(runInstaller(main).status, 0);
    git(main, 'init', '-q', `--separate-git-dir=${join(base.dir, 'store')}`);
    assert.equal(git(main, 'config', '--local', 'core.hooksPath'), mainHooks(main));
    git(main, 'add', '-A');
    git(main, 'commit', '-q', '-m', 'base');
    git(main, 'worktree', 'add', '-q', '-b', 'side', wt);
    const res = commit(wt);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /main checkout/);
    git(main, 'config', '--unset', 'core.hooksPath');
    const again = runInstaller(wt, { args: ['--dry-run'] });
    assert.notEqual(again.status, 0, again.stdout);
    assert.match(again.stderr, /could not find its main checkout/);
  });
});
