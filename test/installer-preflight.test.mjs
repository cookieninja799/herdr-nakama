// v1 263: before the first write the installer refuses a repo where no ticket can be done, and
// names the cause and a step that works.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { commit, git, mainHooks } from './helpers/pre-commit-repo.mjs';

const BAD_TICKET = 'docs/plans/f/issues/01-a.md';
const BAD_TEXT = '# 01\n\n**Status:** open\n';

function put(dir, path, text) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function folder(t) {
  const made = createScratchRepo({ git: false });
  t.after(made.cleanup);
  return made.dir;
}

function identify(dir) {
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
}

/** A repo with one commit that holds `files`. */
function repo(t, files = {}, dir = folder(t), init = []) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', ...init);
  identify(dir);
  for (const [path, text] of Object.entries(files)) put(dir, path, text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'start');
  return dir;
}

function worktree(t, dir) {
  const wt = join(folder(t), 'wt');
  git(dir, 'worktree', 'add', '-q', '-b', 'ticket', wt);
  return wt;
}

// Every file, link and folder, Git's own included. The index is only a cache.
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.name !== 'index')
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      if (entry.isSymbolicLink()) return [path, readlinkSync(path)];
      return [path, entry.isFile() ? readFileSync(path, 'latin1') : ''];
    }).sort(([a], [b]) => (a < b ? -1 : 1));
}

/** Refused, also on a dry run, with nothing changed under `around`. Returns what a real run says. */
function refuses(dir, around = dir) {
  const before = snapshot(around);
  let said;
  for (const args of [['--dry-run'], []]) {
    const res = runInstaller(dir, { args });
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /^Error: .*Nothing was written\./m);
    assert.doesNotMatch(res.stdout, /^Done\./m);
    assert.deepEqual(snapshot(around), before);
    said = res.stderr;
  }
  return said;
}

function installs(dir, args = []) {
  const res = runInstaller(dir, { args });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return res.stdout;
}

/** The whole install goes into one commit, through the hook the install set. */
function commitsTheInstall(dir) {
  assert.equal(git(dir, 'config', '--get', 'core.hooksPath'), mainHooks(dir));
  git(dir, 'add', '-A');
  const res = spawnSync('git', ['commit', '-q', '-m', 'the install'], { cwd: dir, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stderr, /no check_command/);
}

describe('a layout whose worktrees cannot find the main checkout (v1 263)', () => {
  const layouts = {
    'a bare repository with worktrees': (t) => {
      const base = folder(t);
      const source = repo(t);
      execFileSync('git', ['clone', '-q', '--bare', source, join(base, '.bare')]);
      writeFileSync(join(base, '.git'), 'gitdir: ./.bare\n');
      const wt = join(base, 'main');
      git(base, 'worktree', 'add', '-q', '-b', 'side', wt);
      return { dir: wt, around: base, cause: /bare repository/ };
    },
    'a bare store named .git': (t) => {
      const base = folder(t);
      const source = repo(t);
      execFileSync('git', ['clone', '-q', '--bare', source, join(base, '.git')]);
      const wt = join(base, 'main');
      git(join(base, '.git'), 'worktree', 'add', '-q', '-b', 'side', wt);
      return { dir: wt, around: base, cause: /bare repository/ };
    },
    'a submodule': (t) => {
      const source = repo(t, { 'f.txt': 'x\n' });
      const top = repo(t);
      git(top, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', source, 'sub');
      return { dir: join(top, 'sub'), around: top, cause: /submodule/ };
    },
    'a separate Git directory': (t) => {
      const base = folder(t);
      const dir = repo(t, {}, join(base, 'work'), [`--separate-git-dir=${join(base, 'store')}`]);
      return { dir, around: base, cause: /--separate-git-dir/ };
    },
    'a separate Git directory named .git': (t) => {
      const base = folder(t);
      mkdirSync(join(base, 'away'));
      const dir = repo(t, {}, join(base, 'work'), [`--separate-git-dir=${join(base, 'away/.git')}`]);
      return { dir, around: base, cause: /--separate-git-dir/ };
    },
    'a linked .git folder': (t) => {
      const base = folder(t);
      const dir = repo(t, {}, join(base, 'work'));
      renameSync(join(dir, '.git'), join(base, 'store'));
      symlinkSync(join(base, 'store'), join(dir, '.git'));
      return { dir, around: base, cause: /\.git here is a link to/ };
    },
  };

  for (const [name, make] of Object.entries(layouts)) {
    it(`refuses ${name}, and the printed clone installs`, (t) => {
      const { dir, around, cause } = make(t);
      const said = refuses(dir, around);
      assert.match(said, cause);
      const step = said.match(/^ {2}git clone -- (.+) <folder>$/m);
      assert.ok(step, said);
      const clone = join(folder(t), 'clone');
      execFileSync('sh', ['-c', `git clone -q -- ${step[1]} '${clone}'`]);
      identify(clone);
      installs(clone);
      commitsTheInstall(clone);
    });
  }

  it('refuses an upgrade in such a layout too', (t) => {
    const base = folder(t);
    const dir = repo(t, {}, join(base, 'work'));
    installs(dir);
    git(dir, 'init', '-q', `--separate-git-dir=${join(base, 'store')}`);
    assert.match(refuses(dir, base), /--separate-git-dir/);
  });

  // Holds today's behaviour.
  it('installs from a linked worktree of a normal repo', (t) => {
    const main = repo(t);
    installs(main);
    git(main, 'add', '-A');
    git(main, 'commit', '-q', '-m', 'the install');
    const wt = worktree(t, main);
    assert.match(installs(wt), /^Done\./m);
  });
});

describe('plan files the hook would block (v1 263)', () => {
  it('refuses them and names plans_dir; after the printed step the install commits', (t) => {
    const dir = repo(t, { [BAD_TICKET]: BAD_TEXT });
    const said = refuses(dir);
    assert.ok(said.includes('f/issues/01-a.md [unknown-status]'), said);
    const step = said.match(/add the line (plans_dir=\S+) to (.+\.nakama\.conf),/);
    assert.ok(step, said);
    writeFileSync(step[2], `${step[1]}\n`);
    installs(dir);
    commitsTheInstall(dir);
  });

  it('reads plans_dir from the main checkout, as the hook does', (t) => {
    const main = repo(t, { [BAD_TICKET]: BAD_TEXT });
    const wt = worktree(t, main);
    assert.match(installs(wt, ['--dry-run']), /^warning: .*plans_dir|^ {2}.*plans_dir/m);
    writeFileSync(join(main, '.nakama.conf'), 'plans_dir=docs/crew-plans\n');
    assert.doesNotMatch(installs(wt), /plans_dir/);
  });

  for (const [whose, make] of [
    ['a hook in .git/hooks', (dir) => writeFileSync(join(dir, '.git/hooks/pre-commit'), '#!/bin/sh\n', { mode: 0o755 })],
    ['Husky', (dir) => {
      put(dir, '.husky/pre-commit', 'true\n');
      git(dir, 'config', 'core.hooksPath', '.husky/_');
    }],
    ['its own core.hooksPath', (dir) => git(dir, 'config', 'core.hooksPath', 'my/hooks')],
  ]) {
    it(`only warns where the kit's hook will not run: ${whose}`, (t) => {
      const dir = repo(t, { [BAD_TICKET]: BAD_TEXT });
      make(dir);
      for (const args of [['--dry-run'], []]) {
        const said = installs(dir, args);
        assert.match(said, /^warning: the kit's commit hook is not switched on here.*would block every commit/m);
        assert.ok(said.includes('f/issues/01-a.md [unknown-status]'), said);
        assert.doesNotMatch(said, /Nothing was written/);
      }
    });
  }

  it('refuses where the repo already points Git at the kit\'s hook', (t) => {
    const dir = repo(t, { [BAD_TICKET]: BAD_TEXT });
    git(dir, 'config', 'core.hooksPath', 'scripts/hooks');
    assert.match(refuses(dir), /would block every commit/);
  });

  it('refuses when the plan check cannot finish', (t) => {
    const dir = repo(t, { 'docs/plans/f/issues': 'not a folder\n' });
    assert.match(refuses(dir), /plan check did not finish/);
  });
});

describe('kit files Git ignores (v1 263)', () => {
  it('refuses and names the rule; without the rule the install goes on', (t) => {
    const dir = repo(t, { '.gitignore': '# mine\ndocs/\nscripts/\n' });
    const said = refuses(dir);
    assert.match(said, /\.gitignore:2: docs\/ \(docs\//);
    assert.match(said, /\.gitignore:3: scripts\/ \(scripts\//);
    // A rule that leaves a file in, and a linked folder Git does not ignore, are no reason to refuse.
    writeFileSync(join(dir, '.gitignore'), '*.mjs\n!*.mjs\n');
    symlinkSync(folder(t), join(dir, 'docs'));
    assert.match(installs(dir), /^Done\./m);
  });

  it('names a rule of info/exclude that covers one kit file', (t) => {
    const dir = repo(t);
    put(dir, '.git/info/exclude', 'land.mjs\n');
    assert.match(refuses(dir), /info\/exclude:1: land\.mjs \(scripts\/land\.mjs\)/);
  });

  it('refuses an ignored linked docs folder', (t) => {
    const dir = repo(t, { '.gitignore': '/docs\n' });
    symlinkSync(folder(t), join(dir, 'docs'));
    assert.match(refuses(dir), /\.gitignore:1: \/docs \(docs\)/);
  });

  it('warns when only .claude is ignored, and says what a worktree will lack', (t) => {
    const dir = repo(t, { '.gitignore': '.claude/\n' });
    for (const args of [['--dry-run'], []]) {
      const said = installs(dir, args);
      assert.match(said, /^warning: Git ignores \.claude\/settings\.json \(\.gitignore:1: \.claude\/\).*worktree will lack/m);
    }
    assert.ok(existsSync(join(dir, '.claude/settings.json')));
  });
});

describe('a submodule where kit files go (v1 263)', () => {
  function withSubmodule(t, at) {
    const source = repo(t, { 'f.txt': 'x\n' });
    const dir = repo(t);
    git(dir, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', source, at);
    git(dir, 'commit', '-q', '-m', 'the submodule');
    return dir;
  }

  for (const at of ['docs', 'scripts', 'docs/agents']) {
    it(`refuses one at ${at}; after the printed step the install commits`, (t) => {
      const dir = withSubmodule(t, at);
      const said = refuses(dir);
      assert.ok(said.includes(`${at} is a submodule`), said);
      assert.doesNotMatch(said, /Git says/);
      const step = said.match(/git mv -- (\S+) <folder>/);
      assert.ok(step, said);
      git(dir, 'mv', '--', step[1], 'moved-away');
      git(dir, 'commit', '-q', '-m', 'moved');
      installs(dir);
      commitsTheInstall(dir);
    });
  }

  it('only warns for one at .claude', (t) => {
    const dir = withSubmodule(t, '.claude');
    for (const args of [['--dry-run'], []]) {
      assert.match(installs(dir, args), /^warning: \.claude is a submodule.*worktree will lack \.claude\/settings\.json/m);
    }
    commitsTheInstall(dir);
  });
});

describe('an upgrade warns and goes on (v1 263)', () => {
  for (const [why, path, text, named] of [
    ['a malformed plan file', BAD_TICKET, BAD_TEXT, 'f/issues/01-a.md [unknown-status]'],
    ['an ignored path', '.gitignore', 'scripts/\n', '.gitignore:1: scripts/'],
  ]) {
    it(`for ${why}`, (t) => {
      const dir = repo(t);
      installs(dir);
      put(dir, path, text);
      for (const args of [['--dry-run'], []]) {
        const said = installs(dir, args);
        assert.match(said, /^warning: /m);
        assert.ok(said.includes(named), said);
        assert.doesNotMatch(said, /Nothing was written/);
      }
    });
  }
});

describe('after Done (v1 263)', () => {
  // Holds today's behaviour.
  it('the install commits and a worktree can commit, with the real hook', (t) => {
    const dir = repo(t);
    assert.match(installs(dir), /^Done\./m);
    commitsTheInstall(dir);
    const wt = worktree(t, dir);
    assert.ok(existsSync(join(wt, 'scripts/land.mjs')));
    assert.ok(existsSync(join(wt, 'docs/agents/roles/shipwright.md')));
    const res = commit(wt);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /no check_command/);
  });
});
