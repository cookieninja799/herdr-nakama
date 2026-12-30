// v1 236: the README says how to remove the kit. The commands run here are read from the README.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

const read = (path) => readFileSync(join(REPO_ROOT, path), 'utf8');
const readme = readPlainReadme(REPO_ROOT);
const section = (text, title) => text.split(/^## /m).find((part) => part.startsWith(`${title}\n`)) ?? '';
const removal = section(readme, 'Remove the kit');

function commands() {
  const blocks = [...removal.matchAll(/^ *```bash\n([\s\S]*?)^ *```$/gm)].map((m) => m[1]);
  assert.equal(blocks.length, 3, 'expected three command blocks: hooks, look, revert');
  return blocks;
}

// The machine's own Git settings (a global hooks path, signing) stay out of the scratch repos.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_EDITOR: 'true',
};
const start = (dir, command, args) => spawnSync(command, args, { cwd: dir, encoding: 'utf8', env });
const sh = (dir, script) => start(dir, 'bash', ['-c', script]);

function git(dir, ...args) {
  const run = start(dir, 'git', args);
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
}

const commitAll = (dir, message) => {
  git(dir, 'add', '-A');
  // The installed hook needs a check command; these commits only set the scene.
  git(dir, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', message);
};
// Only Git's own newline goes: a value can end in one of its own.
const hooksPath = (dir) => start(dir, 'git', ['config', '--local', '--get', 'core.hooksPath']).stdout.replace(/\n$/, '');

function installKit(dir) {
  const { PATH, ...rest } = env; // without a PATH the helper supplies its fake herdr and harness
  const run = runInstaller(dir, { env: rest, args: ['--skip-skills', '--builder', 'claude-code:sonnet', '--reviewer', 'claude-code:opus'] });
  assert.equal(run.status, 0, run.stderr);
  return run;
}

function setIdentity(dir) {
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
}

function withRepo({ before = () => {}, during = () => {} }, body) {
  const repo = createScratchRepo();
  const { dir } = repo;
  try {
    setIdentity(dir);
    writeFileSync(join(dir, 'AGENTS.md'), '# Mine\n');
    writeFileSync(join(dir, 'app.txt'), 'mine\n');
    commitAll(dir, 'my work');
    before(dir);
    const own = git(dir, 'ls-files', '-s');
    installKit(dir);
    during(dir);
    commitAll(dir, 'install the kit');
    assert.ok(git(dir, 'ls-files').includes('scripts/hooks/pre-commit'));
    body(dir, own);
  } finally {
    repo.cleanup();
  }
}

function assertOwnHookRuns(dir) {
  const hooks = join(dir, '.git', 'hooks');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho ran > .git/own-hook-ran\n', { mode: 0o755 });
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'after');
  assert.ok(existsSync(join(dir, '.git', 'own-hook-ran')), 'the own pre-commit hook did not run');
}

function assertKitGone(dir, own) {
  assert.equal(git(dir, 'ls-files', '-s'), own); // every own file, byte for byte, and no other
  assert.equal(git(dir, 'status', '--porcelain'), '');
}

function inBothShells(title, tests) {
  for (const shell of ['bash', 'zsh']) describe(`${title} in ${shell}`, {
    skip: shell === 'zsh' && start(REPO_ROOT, shell, ['-f', '-c', ':']).error?.code === 'ENOENT',
  }, () => {
    const args = shell === 'zsh' ? ['-f', '-c'] : ['-c'];
    const run = (dir, script, input = '') => spawnSync(shell, [...args, script], {
      cwd: dir, env, input, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
    tests(run);
  });
}

inBothShells('README: removing the kit touches only the kit (v1 471)', (sh) => {
  const uncommitted = section(readme, 'Remove an install you never committed');
  const stage = uncommitted.match(/^```bash\n([\s\S]*?)^```$/m)?.[1] ?? '';

  it('stages all five kit edits and leaves tracked page[1].md and untracked page1.md out', () => {
    const repo = createScratchRepo();
    const { dir } = repo;
    try {
      mkdirSync(join(dir, 'docs'));
      writeFileSync(join(dir, 'docs/page[1].md'), 'original\n');
      mkdirSync(join(dir, '.codex'));
      writeFileSync(join(dir, '.codex/hooks.json'), '{}\n');
      mkdirSync(join(dir, '.claude'));
      writeFileSync(join(dir, '.claude/settings.json'), '{}\n');
      writeFileSync(join(dir, 'AGENTS.md'), 'mine\n');
      writeFileSync(join(dir, 'CLAUDE.md'), 'mine\n');
      writeFileSync(join(dir, '.gitignore'), 'dist/\n');
      setIdentity(dir);
      commitAll(dir, 'original files');
      // The installer keeps a copy of the index for its diff.
      copyFileSync(join(dir, '.git/index'), join(dir, '.git/herdr-nakama-diff-index'));
      mkdirSync(join(dir, '.herdr-nakama'));
      writeFileSync(join(dir, '.herdr-nakama/version'), '1\n');
      assert.equal(sh(dir, 'GIT_INDEX_FILE=.git/herdr-nakama-diff-index git add -N .herdr-nakama/version').status, 0);
      appendFileSync(join(dir, 'docs/page[1].md'), 'edited\n');
      writeFileSync(join(dir, 'docs/page1.md'), 'mine\n');
      writeFileSync(join(dir, '.claude/settings.json'), read('kit/adapters/claude-code/settings.template.json'));
      appendFileSync(join(dir, 'AGENTS.md'), read('kit/AGENTS.md'));
      appendFileSync(join(dir, 'CLAUDE.md'), read('kit/CLAUDE.md'));
      appendFileSync(join(dir, '.gitignore'), 'private/\n');
      writeFileSync(join(dir, '.codex/hooks.json'), read('kit/adapters/codex/hooks.template.json'));
      const run = sh(dir, stage);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(git(dir, 'diff', '--cached', '--name-only'), '.claude/settings.json\n.codex/hooks.json\n.gitignore\n.herdr-nakama/version\nAGENTS.md\nCLAUDE.md');
      assert.equal(git(dir, 'diff', '--name-only'), 'docs/page[1].md');
      assert.equal(git(dir, 'ls-files', '--others', '--', 'docs/page1.md'), 'docs/page1.md');
      assert.equal(readFileSync(join(dir, 'docs/page1.md'), 'utf8'), 'mine\n');
    } finally {
      repo.cleanup();
    }
  });

  it('stages the new kit marker while leaving unrelated tracked edits unstaged', () => {
    const repo = createScratchRepo();
    const { dir } = repo;
    try {
      setIdentity(dir);
      mkdirSync(join(dir, 'docs'));
      writeFileSync(join(dir, 'docs/user-guide.md'), 'original\n');
      mkdirSync(join(dir, '.codex'));
      writeFileSync(join(dir, '.codex/hooks.json'), '{}\n');
      writeFileSync(join(dir, '.gitignore'), 'private/\ndist/\n');
      commitAll(dir, 'app files');
      copyFileSync(join(dir, '.git/index'), join(dir, '.git/herdr-nakama-diff-index'));
      mkdirSync(join(dir, '.herdr-nakama'));
      writeFileSync(join(dir, '.herdr-nakama/version'), '1\n');
      const mark = sh(dir, 'GIT_INDEX_FILE=.git/herdr-nakama-diff-index git add -N .herdr-nakama/version');
      assert.equal(mark.status, 0, mark.stderr);
      writeFileSync(join(dir, '.gitignore'), 'dist/\n');
      appendFileSync(join(dir, 'docs/user-guide.md'), 'my changes\n');
      writeFileSync(join(dir, '.codex/hooks.json'), '{"hooks":{}}\n');
      const run = sh(dir, stage);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(git(dir, 'diff', '--cached', '--name-only'), '.herdr-nakama/version');
      assert.equal(git(dir, 'diff', '--name-only'), '.codex/hooks.json\n.gitignore\ndocs/user-guide.md');
    } finally {
      repo.cleanup();
    }
  });

  it('both staging commands take literal paths, including the Codex hooks file', () => {
    const adds = stage.split('\n').filter((line) => line.includes('git add'));
    assert.equal(adds.length, 2);
    assert.match(stage, /\.codex\/hooks\.json[\s\S]*git add --/);
    for (const line of adds) assert.match(line, /GIT_LITERAL_PATHSPECS=1 xargs -0 git add --/);
  });

  for (const depth of [1, 2, null]) {
    it(depth ? `stops at depth ${depth} and removes only the kit after fetching history`
      : 'a full clone keeps the app and its later edits', () => {
      const repo = createScratchRepo();
      const { dir } = repo;
      try {
        setIdentity(dir);
        writeFileSync(join(dir, 'app.txt'), 'mine\n');
        commitAll(dir, 'my work');
        mkdirSync(join(dir, '.herdr-nakama'));
        writeFileSync(join(dir, '.herdr-nakama/version'), '1\n');
        commitAll(dir, 'install the kit');
        // Both possible shallow boundaries are app commits that never touched the kit.
        appendFileSync(join(dir, 'app.txt'), 'edited\n');
        commitAll(dir, 'app edit one');
        writeFileSync(join(dir, 'notes.txt'), 'notes\n');
        commitAll(dir, 'app edit two');
        const clone = join(dir, 'clone');
        git(dir, 'clone', '--no-local', ...(depth ? ['--depth', String(depth)] : []), '.', clone);
        setIdentity(clone);
        const [hooks, look, revert] = commands();
        if (depth) {
          git(clone, 'config', 'core.hooksPath', 'scripts/hooks');
          const first = sh(clone, hooks);
          assert.equal(hooksPath(clone), 'scripts/hooks');
          assert.equal(git(clone, 'rev-list', '--count', 'HEAD'), String(depth));
          const head = git(clone, 'rev-parse', 'HEAD');
          const list = sh(clone, look);
          const undo = sh(clone, revert);
          assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
          assert.equal(git(clone, 'status', '--porcelain'), '');
          for (const run of [first, list, undo]) {
            assert.notEqual(run.status, 0);
            assert.doesNotMatch(run.stdout, /app edit/);
            assert.match(run.stderr, /git fetch --unshallow/);
          }
          git(clone, 'fetch', '--unshallow');
        }
        assert.equal(sh(clone, hooks).status, 0);
        const listed = sh(clone, look);
        assert.equal(listed.status, 0, listed.stderr);
        assert.match(listed.stdout, /install the kit/);
        assert.doesNotMatch(listed.stdout, /app edit/);
        const removed = sh(clone, revert);
        assert.equal(removed.status, 0, removed.stderr);
        assertKitGone(clone, git(dir, 'ls-files', '-s', 'app.txt', 'notes.txt'));
      } finally {
        repo.cleanup();
      }
    });
  }
});

describe('README: ignored instruction files (v1 487)', () => {
  const guidance = removal.split('**Ignored instruction files.**')[1]?.split('What these steps leave behind')[0] ?? '';

  it('points both routes to inspection even after a clean revert', () => {
    assert.match(guidance, /After step 3.*even if the revert succeeded.*clean/);
    assert.match(guidance, /git status.*omits ignored files.*revert.*cannot restore them/);
    assert.match(section(readme, 'Remove an install you never committed'),
      /Ignored instruction files.*\[Remove the kit\]\(#remove-the-kit\)/);
  });

  it('stops before uncertain edits and keeps user instructions out of the index', () => {
    assert.match(guidance, /Before editing.*compare.*saved copy.*before installation/);
    assert.match(guidance, /ownership or marker boundaries are unclear.*leave.*alone/);
    assert.match(guidance, /Keep.*own.*edits.*[Dd]o not stage/);
  });

  it('removes a separator only when the saved copy confirms the install added it', () => {
    assert.match(guidance, /blank line.*only if.*saved copy.*install added it/);
  });

  for (const { route, existing } of [
    { route: 'committed', existing: false },
    { route: 'uncommitted', existing: true },
  ]) {
    const action = existing ? 'keeps an earlier import' : 'removes the import added by this install';
    it(`${route} removal finds both ignored files with untracked files hidden and ${action}`, (t) => {
      const repo = createScratchRepo();
      t.after(repo.cleanup);
      const { dir } = repo;
      setIdentity(dir);
      const agents = join(dir, 'AGENTS.md');
      const claude = join(dir, 'CLAUDE.md');
      writeFileSync(join(dir, '.gitignore'), 'AGENTS.md\nCLAUDE.md\n');
      writeFileSync(agents, 'My rule\n');
      writeFileSync(claude, ['My instructions', '@other.md', ...(existing ? ['@AGENTS.md'] : []), ''].join('\n'));
      const contents = (file) => readFileSync(file, 'utf8');
      const originalAgents = contents(agents);
      const originalClaude = contents(claude);
      commitAll(dir, 'base');
      const own = git(dir, 'ls-files', '-s');
      git(dir, 'config', 'status.showUntrackedFiles', 'no');
      installKit(dir);
      const [hooks, look, revert] = commands();
      if (route === 'uncommitted') {
        const [stage, commit] = [...section(readme, 'Remove an install you never committed')
          .matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
        for (const block of [hooks, stage, commit]) {
          const run = sh(dir, block);
          assert.equal(run.status, 0, run.stderr);
        }
        assert.equal(git(dir, 'ls-files', '--', 'AGENTS.md', 'CLAUDE.md'), '');
      } else {
        commitAll(dir, 'install');
        assert.equal(sh(dir, hooks).status, 0);
      }
      const edit = 'A later rule\n';
      appendFileSync(agents, edit);
      appendFileSync(claude, edit);
      for (const block of [look, revert]) {
        const run = sh(dir, block);
        assert.equal(run.status, 0, run.stderr);
      }
      assertKitGone(dir, own);
      assert.match(contents(agents), /herdr-nakama:start/);
      assert.match(contents(claude), /^@AGENTS\.md$/m);

      const inspect = guidance.match(/`(git status --ignored [^`]+)`/)?.[1];
      assert.ok(inspect, 'show both ignored instruction files after a successful revert');
      for (const shell of ['bash', 'zsh']) {
        const run = start(dir, shell, ['-f', '-c', inspect]);
        if (shell === 'zsh' && run.error?.code === 'ENOENT') continue;
        assert.equal(run.status, 0, run.stderr);
        assert.equal(run.stdout, '!! AGENTS.md\n!! CLAUDE.md\n');
      }

      // Follow the manual edits, including the blank lines added by the installer.
      git(dir, 'config', '--unset', 'status.showUntrackedFiles');
      assert.match(guidance, /AGENTS\.md.*remove only.*herdr-nakama:start.*herdr-nakama:end.*including both markers/);
      writeFileSync(agents, contents(agents).replace(/\n<!-- herdr-nakama:start -->[\s\S]*?<!-- herdr-nakama:end -->\n/, ''));
      assert.match(guidance, /CLAUDE\.md.*remove.*@AGENTS\.md.*only if this install added it.*[Kk]eep.*earlier import/);
      if (!originalClaude.includes('@AGENTS.md')) {
        writeFileSync(claude, contents(claude).replace('\n' + '@AGENTS.md\n', ''));
      }
      assert.equal(contents(agents), originalAgents + edit);
      assert.equal(contents(claude), originalClaude + edit);
      assert.equal(git(dir, 'check-ignore', 'AGENTS.md', 'CLAUDE.md'), 'AGENTS.md\nCLAUDE.md');
      assertKitGone(dir, own);
    });
  }
});

describe('README: ignored install records (v1 486)', () => {
  const [hooks, look, revert] = commands();
  const [stage, commit] = [...section(readme, 'Remove an install you never committed')
    .matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((m) => m[1]);

  inBothShells('removal', (sh) => checkIgnoredRecords(sh, { hooks, look, revert, stage, commit }));
});

function checkIgnoredRecords(sh, { hooks, look, revert, stage, commit }) {
  const ignored = ['.herdr-nakama/version', '.herdr-nakama/manifest', '.agents/skills/mine',
    '.claude/settings.json', '.codex/hooks.json'];

  function fixture(t) {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const { dir } = repo;
    setIdentity(dir);
    git(dir, 'config', 'core.hooksPath', '.custom');
    writeFileSync(join(dir, 'AGENTS.md'), 'my rule\n');
    writeFileSync(join(dir, '.gitignore'), '.herdr-nakama/\n.agents/\n.claude/\n.codex/\n');
    commitAll(dir, 'base');
    for (const folder of ['scripts', '.herdr-nakama', '.agents/skills', '.claude', '.codex']) {
      mkdirSync(join(dir, folder), { recursive: true });
    }
    for (const file of ignored) {
      writeFileSync(join(dir, file), file);
    }
    return dir;
  }

  function install(dir) {
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(join(dir, 'scripts/land.mjs'), 'kit script\n');
    appendFileSync(join(dir, 'AGENTS.md'), '<!-- herdr-nakama:start -->\nkit rule\n');
  }

  function recordInstall(dir) {
    writeFileSync(join(dir, '.gitignore'), '.agents/\n.claude/\n.codex/\n');
    install(dir);
    commitAll(dir, 'recorded install');
    const id = git(dir, 'rev-parse', 'HEAD');
    appendFileSync(join(dir, '.herdr-nakama/version'), 'update');
    commitAll(dir, 'update');
    const update = git(dir, 'rev-parse', 'HEAD');
    return { id, update };
  }

  // Trace real Git, including an attempted revert that would fail without changing HEAD.
  function trace(dir, block, input = '') {
    return sh(dir, `git() {
      if [ "$1" = revert ]; then echo "called $*" >&2; fi
      command git "$@"
    }
    ${block}`, input);
  }

  function snapshot(dir) {
    const paths = git(dir, 'ls-files', '--cached', '--others', '-z').split('\0').filter(Boolean);
    return {
      head: git(dir, 'rev-parse', 'HEAD'),
      hooks: hooksPath(dir),
      paths,
      hashes: git(dir, 'hash-object', '--no-filters', '--', '.git/config', '.git/index', ...paths),
    };
  }

  function manualOnly(dir, block, id) {
    const before = snapshot(dir);
    const run = trace(dir, block, `${id}\n${id}\n`);
    assert.deepEqual(snapshot(dir), before);
    assert.notEqual(run.status, 0);
    assert.doesNotMatch(run.stderr, /called revert|install ID|candidate/i);
    assert.match(run.stderr, /stop.*by hand/i);
    assert.match(run.stderr, /git diff/);
    assert.match(run.stderr, /git status --ignored/);
    assert.match(run.stderr, /remove only.*kit/i);
    assert.match(run.stderr, /keep.*(own|unrelated|uncertain)/i);
  }

  for (const committed of [true, false]) {
    const route = committed ? 'a committed' : 'an uncommitted';
    it(`stops before changing ${route} install with ignored records`, (t) => {
      const repo = createScratchRepo();
      t.after(repo.cleanup);
      const { dir } = repo;
      setIdentity(dir);
      writeFileSync(join(dir, '.gitignore'), '.herdr-nakama/\nAGENTS.md\nCLAUDE.md\n');
      writeFileSync(join(dir, 'app'), 'original\n');
      commitAll(dir, 'app');
      installKit(dir);
      assert.equal(hooksPath(dir), join(dir, 'scripts/hooks'));
      assert.equal(git(dir, 'ls-files', '--', '.herdr-nakama/'), '');
      for (const file of ['.herdr-nakama/version', '.herdr-nakama/manifest', 'AGENTS.md', 'CLAUDE.md']) {
        assert.equal(git(dir, 'check-ignore', file), file);
      }
      if (committed) commitAll(dir, 'install');
      const id = git(dir, 'rev-parse', 'HEAD');
      appendFileSync(join(dir, 'app'), 'later\n');
      if (committed) {
        commitAll(dir, 'later app work');
      } else {
        git(dir, 'add', 'app');
        appendFileSync(join(dir, 'app'), 'unstaged\n');
        writeFileSync(join(dir, 'notes'), 'untracked\n');
      }
      for (const block of committed ? [hooks, look, revert] : [hooks, stage, commit]) {
        manualOnly(dir, block, id);
      }
    });
  }

  it('refuses a saved ID even when the install is recognizable', (t) => {
    const dir = fixture(t);
    install(dir);
    commitAll(dir, 'install');
    const id = git(dir, 'rev-parse', 'HEAD');
    manualOnly(dir, revert, id);
    manualOnly(dir, look, id);
  });

  it('refuses to stage an ignored marker or commit unrelated staged work', (t) => {
    const dir = fixture(t);
    copyFileSync(join(dir, '.git/index'), join(dir, '.git/herdr-nakama-diff-index'));
    install(dir);
    const id = git(dir, 'rev-parse', 'HEAD');
    manualOnly(dir, stage, id);
    writeFileSync(join(dir, 'notes'), 'mine');
    git(dir, 'add', 'notes');
    manualOnly(dir, commit, id);
  });

  it('refuses an empty version record before clearing hooks or reverting', (t) => {
    const dir = fixture(t);
    git(dir, 'config', 'core.hooksPath', 'scripts/hooks');
    writeFileSync(join(dir, '.gitignore'), '.agents/\n.claude/\n.codex/\n');
    writeFileSync(join(dir, '.herdr-nakama/version'), '');
    commitAll(dir, 'empty record');
    for (const block of [hooks, look, revert]) manualOnly(dir, block, git(dir, 'rev-parse', 'HEAD'));
  });

  it('does not guess from script or instruction history or ask for IDs', () => {
    const sections = removal + section(readme, 'Remove an install you never committed');
    assert.doesNotMatch(sections, /install ID|saved ID|candidate|kit_change|read -r|git log .*land\.mjs/i);
  });

  it('excludes sibling and app edits while reverting both record updates', (t) => {
    const dir = fixture(t);
    const { id, update } = recordInstall(dir);
    appendFileSync(join(dir, '.herdr-nakama/manifest'), 'new paths');
    commitAll(dir, 'manifest update');
    const latest = git(dir, 'rev-parse', 'HEAD');
    for (const file of ['.herdr-nakama/notes', 'app']) writeFileSync(join(dir, file), 'mine');
    commitAll(dir, 'unrelated work');
    const list = sh(dir, look);
    assert.equal(list.status, 0, list.stderr);
    assert.doesNotMatch(list.stdout, /unrelated work/);
    assert.match(list.stdout, /manifest update/);
    const run = trace(dir, revert);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr.trim(), `called revert --no-edit ${latest} ${update} ${id}`);
    for (const file of ['.herdr-nakama/notes', 'app']) assert.equal(readFileSync(join(dir, file), 'utf8'), 'mine');
  });

  it('shows mixed record and app changes and says to stop before step 3', (t) => {
    const dir = fixture(t);
    recordInstall(dir);
    appendFileSync(join(dir, '.herdr-nakama/version'), 'mixed');
    writeFileSync(join(dir, 'app'), 'personal change\n');
    commitAll(dir, 'mixed work');
    const list = sh(dir, look);
    assert.equal(list.status, 0, list.stderr);
    const mixed = git(dir, 'rev-parse', 'HEAD');
    assert.ok(list.stdout.includes(mixed));
    const inspect = removal.match(/`(git show [^`]+<id>)`/)?.[1] ?? '';
    assert.match(sh(dir, inspect.replace('<id>', mixed)).stdout, /[+]personal change/);
    assert.match(removal.split('\n3. ')[0], /stop before step 3.*only.*kit.*by hand/i);
  });

  it('limits a second recorded removal to the current install', (t) => {
    const dir = fixture(t);
    const own = git(dir, 'ls-files', '-s');
    for (let round = 0; round < 2; round++) {
      mkdirSync(join(dir, '.herdr-nakama'), { recursive: true });
      for (const file of ['version', 'manifest']) writeFileSync(join(dir, '.herdr-nakama', file), file);
      const { id, update } = recordInstall(dir);
      const run = trace(dir, revert);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stderr.trim(), `called revert --no-edit ${update} ${id}`);
      assertKitGone(dir, own);
      manualOnly(dir, revert, id);
    }
  });

  it('points both routes to ignored records even with a clean status', (t) => {
    assert.match(removal, /clean.*\.herdr-nakama\/version.*\.herdr-nakama\//i);
    const inspect = removal.match(/`(git status --ignored [^`]+ -- \.herdr-nakama\/)`/)?.[1] ?? '';
    const dir = fixture(t);
    assert.deepEqual(sh(dir, inspect).stdout.trim().split('\n'),
      ['!! .herdr-nakama/manifest', '!! .herdr-nakama/version']);
    assert.match(section(readme, 'Remove an install you never committed'), /\.herdr-nakama\/.*#remove-the-kit/);
  });
}

describe('README: Remove the kit (v1 236)', () => {
  it('has the section, and the install reference points to it', () => {
    assert.ok(removal, 'README has no section: Remove the kit');
    assert.ok(section(readme, 'Install reference').includes('(#remove-the-kit)'));
  });

  it('its commands remove every tracked kit file, and the own hook runs again', () => {
    withRepo({}, (dir, own) => {
      assert.equal(hooksPath(dir), join(git(dir, 'rev-parse', '--show-toplevel'), 'scripts/hooks'));
      for (const block of commands()) {
        const run = sh(dir, block);
        assert.equal(run.status, 0, run.stderr);
      }
      assert.equal(hooksPath(dir), '');
      assertKitGone(dir, own);
      assertOwnHookRuns(dir);
    });
  });

  it('they undo a later kit update too, and a file edited since stops for a choice', () => {
    withRepo({}, (dir, own) => {
      appendFileSync(join(dir, 'scripts/land.mjs'), '// newer\n');
      writeFileSync(join(dir, '.herdr-nakama/version'), '9.9.9\n');
      commitAll(dir, 'update the kit');
      appendFileSync(join(dir, '.nakama.conf'), 'check_command=true\n');
      commitAll(dir, 'set the check command');
      const [hooks, look, revert] = commands();
      assert.equal(sh(dir, hooks).status, 0);
      const listed = sh(dir, look).stdout;
      assert.ok(listed.indexOf('update the kit') >= 0 && listed.includes('install the kit'), listed);
      assert.ok(listed.includes('scripts/land.mjs'), 'the look step should list all files of each commit');
      assert.doesNotMatch(listed, /my work/);
      assert.notEqual(sh(dir, revert).status, 0);
      assert.match(git(dir, 'status', '--porcelain'), /^\w\w \.nakama\.conf$/m);
      assert.ok(existsSync(join(dir, '.nakama.conf')), 'the edited file should wait for a choice');
      for (const step of ['git add <file>', 'git rm <file>', 'git revert --continue']) {
        assert.ok(removal.includes(`\`${step}\``), `the section should name: ${step}`);
      }
      git(dir, 'rm', '-q', '.nakama.conf');
      git(dir, 'revert', '--continue');
      assertKitGone(dir, own);
    });
  });

  it('a second removal takes only the second install (v1 389)', () => {
    withRepo({}, (dir) => {
      const remove = () => {
        for (const block of commands()) {
          const run = sh(dir, block);
          assert.equal(run.status, 0, run.stderr);
        }
      };
      remove();
      appendFileSync(join(dir, 'app.txt'), 'more of mine\n');
      commitAll(dir, 'edit my work');
      const own = git(dir, 'ls-files', '-s');
      installKit(dir);
      commitAll(dir, 'install the kit again');
      const listed = sh(dir, commands()[1]).stdout;
      assert.match(listed, /install the kit again/);
      assert.doesNotMatch(listed, /Revert/);
      remove();
      assert.equal(hooksPath(dir), '');
      assertKitGone(dir, own);
    });
  });

  it('the leftover hook comes out of the main checkout too (v1 389)', () => {
    const item = removal.split('\n').find((line) => line.startsWith('- **May be yours or the kit\'s:**')) ?? '';
    assert.match(item, /main checkout and each linked worktree.*Remove .*command-shape-hook\.mjs.*compact-reminder\.mjs.*\.codex\/hooks\.json/);
  });

  it('warns that an active Claude guard without its script refuses every Bash command', () => {
    assert.match(removal, /If Claude Code’s command-shape hook stays active after `command-shape-hook\.mjs` is gone, it refuses every Bash command\./);
    assert.doesNotMatch(removal, /refuses every command/);
  });

  it('the hooks step also clears the older relative value', () => {
    withRepo({}, (dir) => {
      git(dir, 'config', '--local', 'core.hooksPath', 'scripts/hooks');
      assert.equal(sh(dir, commands()[0]).status, 0);
      assert.equal(hooksPath(dir), '');
    });
  });

  for (const value of ['.husky/_', '/elsewhere/scripts/hooks', 'scripts/hooks\n']) {
    it(`a core.hooksPath someone else set stays: ${JSON.stringify(value)}`, () => {
      const before = (dir) => git(dir, 'config', '--local', 'core.hooksPath', value);
      withRepo({ before }, (dir, own) => {
        for (const block of commands()) {
          const run = sh(dir, block);
          assert.equal(run.status, 0, run.stderr);
        }
        assert.equal(hooksPath(dir), value);
        assertKitGone(dir, own);
      });
    });
  }

  // What the installer finds and leaves alone, so the kit's own records and templates name it too.
  for (const kind of ['relative', 'absolute']) {
    it(`what looks like the kit's but was there before stays, with an own ${kind} scripts/hooks`, () => {
      const put = (dir, file, text, mode) => {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), text, { mode });
      };
      const main = (dir) => join(git(dir, 'rev-parse', '--show-toplevel'), 'scripts/hooks');
      const before = (dir) => {
        put(dir, 'docs/agents/triage-labels.md', read('kit/docs/agents/triage-labels.md'));
        put(dir, '.agents/skills/navigator/SKILL.md', 'mine\n');
        put(dir, '.claude/settings.json', '{ "permissions": { "deny": ["Bash(rm -rf *)", "Bash(mine)"] } }\n');
        put(dir, 'scripts/hooks/commit-msg', '#!/bin/sh\necho ran > .git/own-hook-ran\n', 0o755);
        commitAll(dir, 'more of my work');
        git(dir, 'config', '--local', 'core.hooksPath', kind === 'relative' ? 'scripts/hooks' : main(dir));
      };
      withRepo({ before }, (dir, own) => {
        // The section tells this user to skip the hooks command.
        for (const block of commands().slice(1)) assert.equal(sh(dir, block).status, 0);
        assertKitGone(dir, own);
        assert.equal(hooksPath(dir), main(dir)); // the installer, not these steps, makes a relative one absolute
        git(dir, 'commit', '-q', '--allow-empty', '-m', 'after');
        assert.ok(existsSync(join(dir, '.git/own-hook-ran')), 'the own hook did not run');
      });
    });
  }

  it('a sample or a note in scripts/hooks does not keep the own hook off', () => {
    const before = (dir) => {
      mkdirSync(join(dir, 'scripts/hooks'), { recursive: true });
      writeFileSync(join(dir, 'scripts/hooks/pre-commit.sample'), '#!/bin/sh\n');
      writeFileSync(join(dir, 'scripts/hooks/README.md'), 'notes\n');
      commitAll(dir, 'a sample and a note');
    };
    withRepo({ before }, (dir, own) => {
      for (const block of commands()) assert.equal(sh(dir, block).status, 0);
      assert.equal(hooksPath(dir), '');
      assertKitGone(dir, own);
      assertOwnHookRuns(dir);
    });
  });

  it('own work in the install commit is read with the command it names, and only own lines go back', () => {
    const during = (dir) => {
      appendFileSync(join(dir, 'AGENTS.md'), 'my own rule\n');
      writeFileSync(join(dir, '.gitignore'), 'private/\n');
    };
    withRepo({ during }, (dir, own) => {
      const last = git(dir, 'rev-parse', 'HEAD');
      for (const block of commands()) assert.equal(sh(dir, block).status, 0);
      assertKitGone(dir, own);
      const show = removal.match(/`(git show [^`]+<file>)`/)?.[1] ?? '';
      const old = sh(dir, show.replace('<commit>', last).replace('<file>', 'AGENTS.md'));
      assert.equal(old.status, 0, old.stderr);
      assert.match(old.stdout, /^my own rule$/m);
      assert.match(old.stdout, /Herdr Nakama/); // the old file holds the kit's part too
      assert.match(removal, /Copy back only your own lines/);
      assert.doesNotMatch(removal, /git restore|git checkout/);
      assert.match(removal, /check that `\.gitignore` still lists it before your next commit/);
    });
  });

  it('a kit file you added to later is cut down to your own lines before it is kept', () => {
    const before = (dir) => {
      git(dir, 'rm', '-q', 'AGENTS.md');
      commitAll(dir, 'no instructions file of my own');
    };
    withRepo({ before }, (dir) => {
      appendFileSync(join(dir, 'AGENTS.md'), 'my own rule\n');
      commitAll(dir, 'add my rule');
      const [hooks, , revert] = commands();
      assert.equal(sh(dir, hooks).status, 0);
      assert.notEqual(sh(dir, revert).status, 0);
      assert.match(removal, /Cut it down to your own lines, then keep it with `git add <file>`/);
      writeFileSync(join(dir, 'AGENTS.md'), 'my own rule\n');
      git(dir, 'add', 'AGENTS.md');
      git(dir, 'revert', '--continue');
      assert.equal(readFileSync(join(dir, 'AGENTS.md'), 'utf8'), 'my own rule\n');
      assert.equal(git(dir, 'status', '--porcelain'), '');
    });
  });

  it('says before the command who skips it, and what clearing the path does', () => {
    const [lead] = removal.slice(removal.indexOf('\n1. ')).split('```bash');
    assert.match(lead, /Git stops running the hooks in `scripts\/hooks`/);
    assert.match(lead, /if you keep hooks of your own there, skip this command/);
    assert.match(removal, /`git config --local --unset core\.hooksPath` if it is the kit's/);
  });

  it('protects edits even on a clean revert', () => {
    assert.match(removal, /Save a copy of your edits.*before reverting/);
    assert.match(removal, /If Git stops on a conflict/);
    assert.doesNotMatch(removal, /Git stops at a file you changed/);
  });

  it('the hooks step comes first', () => {
    assert.match(commands()[0], /--unset core\.hooksPath/);
    assert.ok(!commands()[0].includes('revert'));
  });

  it('names what stays behind, and which of it can be the user\'s work', () => {
    const names = {
      'May hold your own work': ['private/', 'docs/plans/', 'handoffs/', 'nakama-replaced/'],
      'May be yours or the kit\'s': ['.agents/skills/', '.claude/skills/', 'skills-lock.json', '.claude/settings.json'],
      'The kit\'s own records': ['briefs/', 'claims/', 'relays/', 'transcripts/', 'calls.jsonl', 'crew-snapshot.json', 'machine-overlay.json', 'dispatch-*.json', '.nakama/', 'nakama-build-*.config.toml'],
    };
    for (const [title, left] of Object.entries(names)) {
      const item = removal.split('\n').find((line) => line.startsWith(`- **${title}:**`)) ?? '';
      for (const name of left) assert.ok(item.includes(`\`${name}\``), `${title}: ${name}`);
    }
    assert.match(removal, /Read each one before you delete anything/);
  });

  it('proves nothing by name: what may be the user\'s is kept, and no command deletes it', () => {
    assert.match(removal, /can't tell whether something left over is yours or the kit's, keep it/);
    assert.doesNotMatch(removal.replaceAll('.herdr-nakama/manifest', ''), /rm -r|git clean|skills remove|manifest|template/);
  });
});

describe('Coming from Matt Pocock\'s skills (v1 236)', () => {
  it('the README holds the approved note right after the /navigator step', () => {
    const note = '> **Coming from Matt Pocock\'s skills?** `/navigator` takes the place of `/ea` (formerly `/chief-of-staff`) here. His is a general assistant that hands work to subagents and remembers what it learns. Ours, inspired by Kun Chen\'s First Mate, does one job: it runs a crew of coding agents on your repo, with set steps for building, reviewing and landing each ticket. His work is still underneath: the crew uses his skills for grilling, domain modeling, TDD, code review and bug diagnosis, and our retrospectives grew out of his `/retro`.';
    const lines = readme.split('\n').filter(Boolean);
    const step = lines.findIndex((line) => /^3\. .*every later session.*`\/navigator`/.test(line));
    assert.ok(step > 0, 'expected the /navigator step');
    assert.equal(lines[step + 1].trim(), note);
  });

  it('CREDITS.md names /retro as the source of the retrospectives', () => {
    assert.ok(section(read('CREDITS.md'), 'Matt Pocock and team').includes(
      '\nThe crew\'s retrospectives, held before a handover, were inspired by his `/retro` skill.\n'));
  });
});
