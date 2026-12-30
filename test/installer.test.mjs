import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  readdirSync,
  statSync,
  mkdtempSync,
  cpSync,
  rmSync,
  unlinkSync,
  mkdirSync,
  renameSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  REPO_ROOT,
  createFakeBin,
  createScratchRepo,
  runInstaller,
} from './helpers/scratch-repo.mjs';
import { chain, commit, git, mainHooks, setCheck } from './helpers/pre-commit-repo.mjs';
import { scanRepo } from '../scripts/personal-data.mjs';
import { COMMAND_FLAG } from '../kit/scripts/check-adapters.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

const KIT_VERSION = readFileSync(join(REPO_ROOT, 'VERSION'), 'utf8').trim();
const PATTERNS_FILE = join(REPO_ROOT, 'scripts', 'personal-data-patterns.txt');
const LOCAL_FILE = join(REPO_ROOT, '.personal-data-local.txt');

function listNonGitEntries(dir) {
  return readdirSync(dir).filter((name) => name !== '.git');
}

function snapshotRepo(rootDir, rel = '') {
  const full = rel ? join(rootDir, rel) : rootDir;
  const entries = readdirSync(full).sort();
  const snapshot = {};
  for (const name of entries) {
    if (!rel && name === '.git') continue;
    const childRel = rel ? `${rel}/${name}` : name;
    const childFull = join(rootDir, childRel);
    const st = statSync(childFull);
    if (st.isDirectory()) {
      Object.assign(snapshot, snapshotRepo(rootDir, childRel));
    } else {
      snapshot[childRel] = readFileSync(childFull);
    }
  }
  return snapshot;
}

describe('installer (seam 1)', () => {
  it('writes AGENTS.md between markers, CLAUDE.md importing AGENTS.md, and version record into a fresh repo', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);

      const agentsPath = join(repo.dir, 'AGENTS.md');
      const claudePath = join(repo.dir, 'CLAUDE.md');
      const versionPath = join(repo.dir, '.herdr-nakama', 'version');

      assert.ok(existsSync(agentsPath), 'AGENTS.md should exist');
      assert.ok(existsSync(claudePath), 'CLAUDE.md should exist');
      assert.ok(existsSync(versionPath), '.herdr-nakama/version should exist');

      const agents = readFileSync(agentsPath, 'utf8');
      assert.match(agents, /<!-- herdr-nakama:start -->/);
      assert.match(agents, /<!-- herdr-nakama:end -->/);

      const claude = readFileSync(claudePath, 'utf8');
      assert.match(claude, /^@AGENTS\.md$/m);

      const version = readFileSync(versionPath, 'utf8').trim();
      assert.equal(version, KIT_VERSION);
    } finally {
      repo.cleanup();
    }
  });

  for (const tools of [['git', 'node'], ['git', 'node', 'hc']]) {
    it(`stops before writing and says to install herdr when PATH has only ${tools.join(', ')} (v1 183)`, (t) => {
      const repo = createScratchRepo();
      t.after(repo.cleanup);
      const config = readFileSync(join(repo.dir, '.git/config'), 'utf8');
      const result = runInstaller(repo.dir, { tools });
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /missing required prerequisites: herdr$/m);
      assert.match(result.stderr, /Install Herdr so that `herdr` is on PATH/);
      assert.equal(/hc alone is not enough/.test(result.stderr), tools.includes('hc'), result.stderr);
      assert.deepEqual(listNonGitEntries(repo.dir), []);
      assert.equal(readFileSync(join(repo.dir, '.git/config'), 'utf8'), config);
    });
  }

  // Runs the installer with a node that gives the version `says`, and is the real one for all else.
  function withNodeVersion(t, dir, says) {
    const bin = createFakeBin(['git', 'herdr']);
    t.after(bin.cleanup);
    writeFileSync(join(bin.binDir, 'node'),
      `#!/bin/sh\nif [ "$*" = --version ]; then echo '${says}'; exit 0; fi\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
    return runInstaller(dir, { args: ['--skip-skills'], env: { PATH: bin.binDir } });
  }

  it('stops before writing on a Node under the floor and names both versions (v1 183)', (t) => {
    const floor = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).engines.node.replace('>=', '');
    const [major, minor] = floor.split('.').map(Number);
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    for (const old of [`v${major}.${minor - 1}.9`, `v${major - 1}.99.0`, 'v9.11.2']) {
      const result = withNodeVersion(t, repo.dir, old);
      assert.equal(result.status, 1, `${old}: ${result.stdout}`);
      assert.ok(result.stderr.includes(old.slice(1)) && result.stderr.includes(floor), result.stderr);
      assert.deepEqual(listNonGitEntries(repo.dir), []);
    }
    const unread = withNodeVersion(t, repo.dir, 'nonsense');
    assert.equal(unread.status, 1);
    assert.deepEqual(listNonGitEntries(repo.dir), []);
    for (const fine of [`v${floor}`, `v${major + 1}.0.0`]) {
      const result = withNodeVersion(t, repo.dir, fine);
      assert.equal(result.status, 0, `${fine}: ${result.stderr}`);
    }
  });

  for (const flag of ['--help', '-h']) {
    it(`${flag} prints usage and exits 0, outside a repo and with nothing installed (v1 183)`, (t) => {
      const dir = createScratchRepo({ git: false });
      t.after(dir.cleanup);
      const result = runInstaller(dir.dir, { args: [flag], tools: [], harnesses: [] });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^Usage: /);
      const source = readFileSync(join(REPO_ROOT, 'install.sh'), 'utf8');
      const parser = source.slice(source.indexOf('case "$1" in'), source.indexOf('--*)'));
      const options = [...parser.matchAll(/^    (-\S+)\)$/gm)].flatMap((m) => m[1].split('|'));
      assert.ok(options.length > 7, options.join(' '));
      for (const option of options) assert.ok(result.stdout.includes(option), `${option} not in usage`);
      assert.deepEqual(readdirSync(dir.dir), []);
    });
  }

  it("repeats in the ending that the kit's hook is not active (v1 183)", (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    git(repo.dir, 'config', 'core.hooksPath', '.husky');
    mkdirSync(join(repo.dir, '.husky'));
    const result = runInstaller(repo.dir);
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trimEnd().split('\n');
    const above = lines.slice(lines.lastIndexOf('') + 1, lines.indexOf('Done. The kit is installed.'));
    assert.equal(above.filter((line) => /^Not in force: the kit's pre-commit hook/.test(line)).length, 1, result.stdout);
  });

  it('exits non-zero, names git, and writes nothing when git is missing', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { tools: ['node', 'herdr'] });
      assert.notEqual(result.status, 0);
      const output = `${result.stdout}\n${result.stderr}`;
      assert.match(output, /\bgit\b/);
      assert.deepEqual(listNonGitEntries(repo.dir), []);
    } finally {
      repo.cleanup();
    }
  });

  it('exits non-zero, names node, and writes nothing when node is missing', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { tools: ['git', 'herdr'] });
      assert.notEqual(result.status, 0);
      const output = `${result.stdout}\n${result.stderr}`;
      assert.match(output, /\bnode\b/i);
      assert.deepEqual(listNonGitEntries(repo.dir), []);
    } finally {
      repo.cleanup();
    }
  });

  it('refuses to run outside a git repo and writes nothing', () => {
    const dir = createScratchRepo({ git: false });
    try {
      const result = runInstaller(dir.dir);
      assert.notEqual(result.status, 0);
      const output = `${result.stdout}\n${result.stderr}`;
      assert.match(output, /git repo/i);
      assert.deepEqual(listNonGitEntries(dir.dir), []);
    } finally {
      dir.cleanup();
    }
  });

  it('installs files containing no personal data', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);

      execFileSync('git', ['add', '-A'], { cwd: repo.dir });
      const tracked = execFileSync('git', ['ls-files'], {
        cwd: repo.dir,
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
        .filter(Boolean);
      assert.ok(tracked.length >= 3, 'expected installed files to be tracked');

      const findings = scanRepo(repo.dir, {
        patternsFile: PATTERNS_FILE,
        localFile: LOCAL_FILE,
      });
      assert.deepEqual(findings, []);
    } finally {
      repo.cleanup();
    }
  });

  it('dry run prints create for every file and leaves a fresh scratch repo byte-identical', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { args: ['--dry-run'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.match(result.stdout, /create\s+docs\/agents\/staffing\.json/);
      assert.match(result.stdout, /create\s+docs\/agents\/staffing-guide\.md/);
      assert.deepEqual(listNonGitEntries(repo.dir), []);
    } finally {
      repo.cleanup();
    }
  });

  it('second install with no changes is a no-op and reports nothing changed', () => {
    const repo = createScratchRepo();
    try {
      const first = runInstaller(repo.dir);
      assert.equal(first.status, 0, `stderr: ${first.stderr}`);
      const before = snapshotRepo(repo.dir);

      const second = runInstaller(repo.dir);
      assert.equal(second.status, 0, `stderr: ${second.stderr}`);
      assert.match(second.stdout, /skip\s+docs\/agents\/staffing\.json/);
      assert.match(second.stdout, /skip\s+docs\/agents\/staffing-guide\.md/);
      assert.match(second.stdout, /nothing changed/i);
      assert.deepEqual(snapshotRepo(repo.dir), before);
    } finally {
      repo.cleanup();
    }
  });

  it('edited staffing survives a re-run', () => {
    const repo = createScratchRepo();
    try {
      assert.equal(runInstaller(repo.dir).status, 0);
      const agentsPath = join(repo.dir, 'docs', 'agents', 'staffing.json');
      const crew = JSON.parse(readFileSync(agentsPath, 'utf8'));
      crew.roles.shipwright[0].note = 'Custom captain note.';
      const customContent = JSON.stringify(crew);
      writeFileSync(agentsPath, customContent);

      const rerun = runInstaller(repo.dir);
      assert.equal(rerun.status, 0, `stderr: ${rerun.stderr}`);
      assert.match(rerun.stdout, /skip\s+docs\/agents\/staffing\.json\s+\(kept/);
      assert.equal(readFileSync(agentsPath, 'utf8'), customContent);
    } finally {
      repo.cleanup();
    }
  });

  it('replaces an edited kit guide when --force is passed and reports it', () => {
    const repo = createScratchRepo();
    try {
      assert.equal(runInstaller(repo.dir).status, 0);
      const agentsPath = join(repo.dir, 'docs', 'agents', 'adapter-contract.md');
      const original = readFileSync(agentsPath, 'utf8');
      writeFileSync(agentsPath, `${original}\nCustom captain note.\n`);

      const forced = runInstaller(repo.dir, { args: ['--force'] });
      assert.equal(forced.status, 0, `stderr: ${forced.stderr}`);
      assert.match(forced.stdout, /update\s+docs\/agents\/adapter-contract\.md\s+\(forced\)/);
      assert.equal(readFileSync(agentsPath, 'utf8'), original);
    } finally {
      repo.cleanup();
    }
  });

  it('upgrades unedited files and version record to a newer kit version, and dry run previews create/update/skip without writing', () => {
    const repo = createScratchRepo();
    const kitCopy = mkdtempSync(join(tmpdir(), 'nakama-kit-'));
    try {
      cpSync(join(REPO_ROOT, 'install.sh'), join(kitCopy, 'install.sh'));
      cpSync(join(REPO_ROOT, 'VERSION'), join(kitCopy, 'VERSION'));
      cpSync(join(REPO_ROOT, 'kit'), join(kitCopy, 'kit'), { recursive: true });
      cpSync(join(REPO_ROOT, 'scripts'), join(kitCopy, 'scripts'), { recursive: true });
      const kitInstaller = join(kitCopy, 'install.sh');

      // Initial install at v0.1.0
      assert.equal(
        runInstaller(repo.dir, { installerPath: kitInstaller }).status,
        0,
      );

      // Simulate newer kit version with updated adapter-contract.md
      const upgradedAgents = `${readFileSync(join(kitCopy, 'kit', 'docs', 'agents', 'adapter-contract.md'), 'utf8')}\nupgraded\n`;
      writeFileSync(join(kitCopy, 'kit', 'docs', 'agents', 'adapter-contract.md'), upgradedAgents);
      writeFileSync(join(kitCopy, 'VERSION'), '0.2.0\n');

      // Delete staffing guide so dry run exercises create, update, and skip together
      unlinkSync(join(repo.dir, 'docs', 'agents', 'staffing-guide.md'));
      const beforeDryRun = snapshotRepo(repo.dir);

      const dry = runInstaller(repo.dir, {
        args: ['--dry-run'],
        installerPath: kitInstaller,
      });
      assert.equal(dry.status, 0, `stderr: ${dry.stderr}`);
      assert.match(dry.stdout, /update\s+docs\/agents\/adapter-contract\.md/);
      assert.match(dry.stdout, /create\s+docs\/agents\/staffing-guide\.md/);
      assert.deepEqual(snapshotRepo(repo.dir), beforeDryRun);

      // Now run the actual upgrade
      const upgrade = runInstaller(repo.dir, { installerPath: kitInstaller });
      assert.equal(upgrade.status, 0, `stderr: ${upgrade.stderr}`);
      assert.match(upgrade.stdout, /update\s+docs\/agents\/adapter-contract\.md/);
      assert.match(upgrade.stdout, /create\s+docs\/agents\/staffing-guide\.md/);
      assert.equal(readFileSync(join(repo.dir, 'docs', 'agents', 'adapter-contract.md'), 'utf8'), upgradedAgents);
      assert.equal(
        readFileSync(join(repo.dir, '.herdr-nakama', 'version'), 'utf8').trim(),
        '0.2.0',
      );
    } finally {
      repo.cleanup();
      rmSync(kitCopy, { recursive: true, force: true });
    }
  });
  it('shows first-run prompts once per staffed harness before the closing instruction', () => {
    const repo = createScratchRepo();
    try {
      const single = runInstaller(repo.dir, { harnesses: ['codex'] });
      assert.equal(single.status, 0, single.stderr);
      function note(stdout) {
        const lines = stdout.trimEnd().split('\n');
        assert.equal(lines.at(-1), 'Start your harness, then ask it to read and follow docs/agents/skills/navigator-start/SKILL.md');
        const start = lines.findIndex(line => /^Open each staffed harness .*main checkout.*trust/.test(line));
        assert.ok(start >= 0);
        const end = lines.indexOf('Done. The kit is installed.');
        assert.ok(end > start);
        return lines.slice(start, end).filter(Boolean);
      }
      const one = note(single.stdout);
      assert.match(one[1], /^Codex may .*hooks/);
      assert.doesNotMatch(one.join('\n'), /agy|Claude Code|Grok Build|\bpi\b/);
      assert.match(one.at(-2), /only what you recognize.*once.*exact command.*always say no/i);
      assert.match(one.at(-1), /pane/);

      const staffing = 'docs/agents/staffing.json';
      writeFileSync(join(repo.dir, staffing), readFileSync(join(REPO_ROOT, 'kit', staffing)));
      const all = runInstaller(repo.dir);
      assert.equal(all.status, 0, all.stderr);
      const lines = note(all.stdout);
      assert.ok(lines.length < 12);
      assert.doesNotMatch(lines.join('\n'), COMMAND_FLAG);
      assert.doesNotMatch(lines.join('\n'), /Grok Build/i);
      for (const name of ['Codex', 'agy', 'pi']) {
        assert.equal(lines.filter(line => line.startsWith(name + ' may ')).length, 1);
      }
      const dry = runInstaller(repo.dir, { args: ['--dry-run'] });
      assert.equal(dry.status, 0, dry.stderr);
      for (const line of lines) assert.ok(!dry.stdout.includes(line));
    } finally {
      repo.cleanup();
    }
  });

  it('ends with the one navigator-start instruction as its last line, and the marked section points at Day one (onboarding 09, v1 73)', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      const lines = res.stdout.trimEnd().split('\n');
      assert.equal(lines.at(-1), 'Start your harness, then ask it to read and follow docs/agents/skills/navigator-start/SKILL.md');
      assert.equal(lines.filter((l) => /^Start your harness/.test(l)).length, 1, 'the instruction appears once');
      const agents = readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8');
      const block = agents.match(/<!-- herdr-nakama:start -->[\s\S]*<!-- herdr-nakama:end -->/)[0];
      assert.match(block, /docs\/agents\/workflow\.md#day-one/);
    } finally {
      repo.cleanup();
    }
  });

  it('a dry run does not print the instruction, and a second run leaves the marked section and stubs unchanged (onboarding 09)', () => {
    const repo = createScratchRepo();
    try {
      const dry = runInstaller(repo.dir, { args: ['--dry-run'] });
      assert.doesNotMatch(dry.stdout, /^Start your harness/m);
      runInstaller(repo.dir);
      const before = snapshotRepo(repo.dir);
      const second = runInstaller(repo.dir);
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(snapshotRepo(repo.dir), before);
    } finally {
      repo.cleanup();
    }
  });
});

it('a legacy crew and its original record survive upgrades, edits and --force', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  assert.equal(runInstaller(repo.dir).status, 0);
  const path = 'docs/agents/staffing.json';
  const target = join(repo.dir, path);
  const record = join(repo.dir, '.herdr-nakama/manifest');
  const original = readFileSync(join(REPO_ROOT, 'kit', path), 'utf8');
  writeFileSync(target, original);
  const hash = execFileSync('git', ['hash-object', target], { encoding: 'utf8' }).trim();
  const line = `${hash} ${path}`;
  writeFileSync(record, readFileSync(record, 'utf8').replace(`generated ${path}`, line));
  for (const bytes of [original, original + '\n']) {
    writeFileSync(target, bytes);
    writeFileSync(join(repo.dir, '.herdr-nakama/version'), 'old');
    const result = runInstaller(repo.dir, { args: ['--force', '--builder', 'ignored'] });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /setup-crew.mjs to change/);
    assert.equal(readFileSync(target, 'utf8'), bytes);
    assert.ok(readFileSync(record, 'utf8').split('\n').includes(line));
  }
});

describe('a moved repo (v1 161)', () => {
  // The value byte for byte, or '' when there is none.
  const stored = (dir, scope = '--local') =>
    spawnSync('git', ['config', scope, '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout;

  function parent(t) {
    const base = createScratchRepo({ git: false });
    t.after(base.cleanup);
    return base.dir;
  }
  // An installed repo whose folder was then renamed.
  function moved(t) {
    const base = parent(t);
    const before = join(base, 'before');
    const dir = join(base, 'after the move');
    mkdirSync(before);
    git(before, 'init', '-q');
    git(before, 'config', 'user.name', 'Test');
    git(before, 'config', 'user.email', 'test@example.com');
    assert.equal(runInstaller(before).status, 0);
    const old = mainHooks(before);
    assert.equal(stored(before), `${old}\n`);
    renameSync(before, dir);
    return { base, dir, old };
  }
  const replaced = (res, old, dir) => {
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(`replace core.hooksPath ${old} (nothing is there`), res.stdout);
    assert.ok(res.stdout.includes(`set core.hooksPath ${mainHooks(dir)}\n`), res.stdout);
    assert.doesNotMatch(res.stdout, /your own hook|not active|Nothing changed/);
  };

  it('the installer turns the commit hook back on', (t) => {
    const { dir, old } = moved(t);
    setCheck(dir, 'false');
    // The hole: Git says nothing about the missing folder.
    assert.equal(commit(dir, 'unchecked').status, 0);
    replaced(runInstaller(dir), old, dir);
    assert.equal(stored(dir), `${mainHooks(dir)}\n`);
    const blocked = commit(dir, 'checked');
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /check command `false`/);
    assert.match(runInstaller(dir).stdout, /Nothing changed/);
  });

  it('a dry run says what it would replace and changes nothing', (t) => {
    const { dir, old } = moved(t);
    const config = readFileSync(join(dir, '.git/config'));
    const before = snapshotRepo(dir);
    replaced(runInstaller(dir, { args: ['--dry-run'] }), old, dir);
    assert.deepEqual(readFileSync(join(dir, '.git/config')), config);
    assert.deepEqual(snapshotRepo(dir), before);
  });

  it('a linked worktree does not replace it while the main checkout has no kit hook', (t) => {
    const { base, dir, old } = moved(t);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
    const wt = join(base, 'wt');
    git(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
    const hooks = join(dir, 'scripts/hooks');
    renameSync(hooks, join(base, 'aside'));
    const early = runInstaller(wt);
    assert.equal(early.status, 0, early.stderr);
    assert.match(early.stdout, /skip core\.hooksPath \(the main checkout has no/);
    assert.match(early.stdout, /commits are not checked/);
    assert.doesNotMatch(early.stdout, /your own hook|^(?:set|replace) core/m);
    assert.equal(stored(dir), `${old}\n`);
    renameSync(join(base, 'aside'), hooks);
    replaced(runInstaller(wt), old, dir);
    assert.equal(stored(dir), `${mainHooks(dir)}\n`);
  });

  const kept = {
    'an absolute path that exists': (base) => {
      const path = join(base, 'other/scripts/hooks');
      mkdirSync(path, { recursive: true });
      return path;
    },
    'a broken link': (base) => {
      mkdirSync(join(base, 'other/scripts'), { recursive: true });
      const path = join(base, 'other/scripts/hooks');
      symlinkSync(join(base, 'gone'), path);
      return path;
    },
    'a relative path': () => 'gone/scripts/hooks',
    'a path under ~': () => '~/gone/scripts/hooks',
    'a missing absolute path with another ending': (base) => join(base, 'gone/my-hooks'),
    'a missing path that ends in a newline': (base) => `${join(base, 'gone/scripts/hooks')}\n`,
  };
  for (const [name, make] of Object.entries(kept)) {
    it(`keeps ${name}`, (t) => {
      const { base, dir } = moved(t);
      const path = make(base);
      git(dir, 'config', '--local', 'core.hooksPath', path);
      for (const args of [['--dry-run'], []]) {
        const res = runInstaller(dir, { args, env: { HOME: base } });
        assert.equal(res.status, 0, res.stderr);
        assert.doesNotMatch(res.stdout, /^(?:set|replace) core\.hooksPath/m);
        assert.equal(stored(dir), `${path}\n`);
      }
    });
  }

  it('keeps a missing path from the global config', (t) => {
    const { base, dir, old } = moved(t);
    git(dir, 'config', '--local', '--unset', 'core.hooksPath');
    const text = `[core]\n\thooksPath = ${old}\n`;
    writeFileSync(join(base, '.gitconfig'), text);
    const env = { HOME: base, XDG_CONFIG_HOME: join(base, '.config') };
    for (const args of [['--dry-run'], []]) {
      const res = runInstaller(dir, { args, env });
      assert.equal(res.status, 0, res.stderr);
      assert.doesNotMatch(res.stdout, /^(?:set|replace) core\.hooksPath/m);
      assert.equal(stored(dir), '');
      assert.equal(readFileSync(join(base, '.gitconfig'), 'utf8'), text);
    }
  });

  it('keeps a missing path that was there before the first install', (t) => {
    const base = parent(t);
    const dir = join(base, 'repo');
    mkdirSync(dir);
    git(dir, 'init', '-q');
    const path = join(base, 'gone/scripts/hooks');
    git(dir, 'config', '--local', 'core.hooksPath', path);
    for (const args of [['--dry-run'], []]) {
      const res = runInstaller(dir, { args });
      assert.equal(res.status, 0, res.stderr);
      assert.doesNotMatch(res.stdout, /^(?:set|replace) core\.hooksPath/m);
      assert.equal(stored(dir), `${path}\n`);
    }
  });

  it('does not call a kept missing folder your own hooks', (t) => {
    const { base, dir } = moved(t);
    const path = join(base, 'gone/my-hooks');
    git(dir, 'config', '--local', 'core.hooksPath', path);
    const res = runInstaller(dir);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(`core.hooksPath names a folder that is not there: ${path}`), res.stdout);
    assert.doesNotMatch(res.stdout, /your own hooks were kept/);
  });

  it('the README names the unrelated hook that the printed line blocks, and it does', (t) => {
    const step = readPlainReadme(REPO_ROOT).split('\n').find((line) => line.startsWith('3. Points `core.hooksPath`'));
    assert.match(step, /in a linked worktree, the line also blocks every commit in a repo without the kit that has its own `scripts\/hooks\/pre-commit`/);
    assert.match(step, /After moving the repo, run the installer again/);

    const base = parent(t);
    const main = join(base, 'main');
    mkdirSync(join(main, 'scripts/hooks'), { recursive: true });
    git(main, 'init', '-q');
    git(main, 'config', 'user.name', 'Test');
    git(main, 'config', 'user.email', 'test@example.com');
    writeFileSync(join(main, 'scripts/hooks/pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(main, '.git/hooks/pre-commit'), `#!/bin/sh\n${chain}\n`, { mode: 0o755 });
    assert.equal(commit(main, 'in-main').status, 0);
    const wt = join(base, 'wt');
    git(main, 'worktree', 'add', '-q', '-b', 'side', wt);
    const res = commit(wt, 'in-worktree');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /no current kit pre-commit in the main checkout/);
  });
});

describe('the printed hook line in a user hook (v1 388)', () => {
  // A repo whose own hook was kept, and the line the installer printed for it.
  function kept(t) {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const { dir } = repo;
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.com');
    const hook = (...lines) => writeFileSync(join(dir, '.git/hooks/pre-commit'), ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 });
    mkdirSync(join(dir, '.git/hooks'), { recursive: true });
    hook('true');
    const { status, stdout, stderr } = runInstaller(dir);
    assert.equal(status, 0, stderr);
    const lines = stdout.split('\n');
    const told = lines.findIndex((text) => text.startsWith('The kit pre-commit is not active.'));
    assert.notEqual(told, -1, stdout);
    return { dir, hook, told: lines[told], line: lines[told + 1] };
  }

  it('a user hook that fails still refuses the commit, and one that passes does not', (t) => {
    const { dir, hook, line } = kept(t);
    setCheck(dir, 'true');
    hook('echo user hook refuses >&2; (exit 3)', line);
    const refused = commit(dir);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /user hook refuses/);
    hook('true', line);
    const passed = commit(dir);
    assert.equal(passed.status, 0, passed.stderr);
  });

  it('a status the hook saved before its cleanup still refuses the commit, whatever its name', (t) => {
    const { dir, hook, line } = kept(t);
    setCheck(dir, 'true');
    for (const name of ['s', 'c', 'k', 'm']) {
      hook('(exit 3)', `${name}=$?`, 'true', line, `exit "$${name}"`);
      assert.notEqual(commit(dir).status, 0, name);
    }
  });

  for (const closing of ['exec true', 'exit 0']) {
    it(`a kit refusal still refuses the commit before a closing ${closing}`, (t) => {
      const { dir, hook, line } = kept(t);
      hook('true', line, closing);
      setCheck(dir, 'true');
      const passed = commit(dir);
      assert.equal(passed.status, 0, passed.stderr);
      setCheck(dir, 'false');
      const refused = commit(dir);
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /check command `false`/);
    });
  }

  function linked(t, dir, hook) {
    const out = createScratchRepo({ git: false });
    t.after(out.cleanup);
    const wt = join(out.dir, 'wt');
    hook('exit 0');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'without the kit');
    git(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
    return wt;
  }

  for (const mode of ['set +e', 'set -e']) {
    it(`a hook that left the repo refuses the commit under ${mode}`, (t) => {
      const { dir, hook, line } = kept(t);
      setCheck(dir, 'true');
      hook(mode, 'cd /', line);
      const res = commit(dir);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /not a git repository/);
    });

    it(`a hook that went into a subfolder is still refused by a failing kit check under ${mode}`, (t) => {
      const { dir, hook, line } = kept(t);
      setCheck(dir, 'true');
      const wt = linked(t, dir, hook);
      for (const [at, ...folders] of [[dir, 'sub/deeper'], [wt, 'sub/deeper']]) {
        mkdirSync(join(at, 'sub/deeper'), { recursive: true });
        for (const to of folders) {
          hook(mode, `cd ${to}`, line);
          setCheck(dir, 'true');
          const passed = commit(at);
          assert.equal(passed.status, 0, passed.stderr);
          assert.match(passed.stdout + passed.stderr, /check OK/);
          setCheck(dir, 'false');
          const refused = commit(at);
          assert.notEqual(refused.status, 0, `${at}: cd ${to}`);
          assert.match(refused.stderr, /check command `false`/);
        }
      }
    });

    it(`an empty .git folder in a subfolder does not hide the checkout under ${mode}`, (t) => {
      const { dir, hook, line } = kept(t);
      setCheck(dir, 'true');
      const wt = linked(t, dir, hook);
      for (const at of [dir, wt]) {
        mkdirSync(join(at, 'sub/.git'), { recursive: true });
        mkdirSync(join(at, 'sub/deeper'), { recursive: true });
        for (const to of ['sub', 'sub/deeper']) {
          hook(mode, `cd ${to}`, line);
          setCheck(dir, 'false');
          const refused = commit(at);
          assert.notEqual(refused.status, 0, `${at}: cd ${to}`);
          assert.match(refused.stderr, /check command `false`/);
        }
      }
    });

    // Git puts its own folder first on a hook's PATH, so the hook itself puts the failing Git before it.
    function failingGit(t, lookup) {
      const bin = createScratchRepo({ git: false });
      t.after(bin.cleanup);
      writeFileSync(join(bin.dir, 'git'), `#!/bin/sh\nPATH="\${PATH#*:}"\ncase " $* " in *" ${lookup} "*) echo true; echo "lookup stopped" >&2; exit 128;; esac\nexec git "$@"\n`, { mode: 0o755 });
      return `PATH="${bin.dir}:$PATH"`;
    }

    for (const lookup of ['--git-common-dir', '--git-dir', '--is-inside-work-tree']) {
      it(`a failed ${lookup} refuses the commit in a linked worktree under ${mode}`, (t) => {
        const { dir, hook, line } = kept(t);
        setCheck(dir, 'true');
        const wt = linked(t, dir, hook);
        hook(mode, line);
        const passed = commit(wt);
        assert.equal(passed.status, 0, passed.stderr);
        hook(mode, failingGit(t, lookup), line);
        const res = commit(wt);
        assert.notEqual(res.status, 0);
        assert.match(res.stderr, /lookup stopped/);
        assert.doesNotMatch(res.stdout + res.stderr, /pre-commit: plans OK/);
      });
    }

    it(`names the hook made readonly, exported or turned into functions change nothing under ${mode}`, (t) => {
      const { dir, hook, line } = kept(t);
      setCheck(dir, 'test "$c$g$k$m$t$w" = 000000');
      const wt = linked(t, dir, hook);
      hook(mode, 'for n in c g k m t w; do export "$n=0"; readonly "$n"; done',
        'if [ -n "${GIT_DIR-}" ]; then readonly GIT_DIR; fi',
        'git() { return 1; }; grep() { return 1; }', line);
      for (const at of [dir, wt]) {
        const res = commit(at);
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stdout + res.stderr, /check OK/);
      }
    });

    // A linked worktree on a bare `.git` store, with a hook that marks its run beside the store.
    function bareStore(t, ...before) {
      const { dir, hook, line } = kept(t);
      hook('exit 0');
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'without the kit');
      const out = createScratchRepo({ git: false });
      t.after(out.cleanup);
      const store = join(out.dir, '.git');
      const wt = join(out.dir, 'wt');
      git(dir, 'clone', '-q', '--bare', dir, store);
      git(store, 'config', 'user.name', 'Test');
      git(store, 'config', 'user.email', 'test@example.com');
      git(store, 'worktree', 'add', '-q', '-b', 'side', wt);
      mkdirSync(join(store, 'hooks'), { recursive: true });
      writeFileSync(join(store, 'hooks/pre-commit'), ['#!/bin/sh', mode, ...before, line, ''].join('\n'), { mode: 0o755 });
      const ran = join(out.dir, 'stray-ran');
      mkdirSync(join(out.dir, 'scripts/hooks'), { recursive: true });
      writeFileSync(join(out.dir, 'scripts/hooks/pre-commit'), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
      writeFileSync(join(out.dir, 'scripts/hooks/pre-commit.mjs'), '// nakama-hook: config-from-main\n');
      return { wt, ran };
    }

    it(`a failed lookup on a bare store runs no hook beside it under ${mode}`, (t) => {
      const { wt, ran } = bareStore(t, failingGit(t, '--is-inside-work-tree'));
      const res = commit(wt);
      assert.notEqual(res.status, 0);
      assert.equal(existsSync(ran), false, 'the stray hook ran');
    });

    it(`a worktree on a bare store commits and runs no hook beside it under ${mode}`, (t) => {
      const { wt, ran } = bareStore(t);
      const res = commit(wt);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(existsSync(ran), false, 'the stray hook ran');
    });
  }

  it('a checkout without the kit commits when its folder name ends in a newline', (t) => {
    const { line } = kept(t);
    const out = createScratchRepo({ git: false });
    t.after(out.cleanup);
    const dir = join(out.dir, 'repo\n');
    mkdirSync(dir);
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.com');
    mkdirSync(join(dir, '.git/hooks'), { recursive: true });
    writeFileSync(join(dir, '.git/hooks/pre-commit'), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
    const res = commit(dir);
    assert.equal(res.status, 0, res.stderr);
  });

  it('the installer says shell hook, last command, and before a closing exec or exit', (t) => {
    const { told, line } = kept(t);
    assert.equal(line, chain);
    assert.match(told, /as the last command in your pre-commit shell hook, but before a closing `exec` or `exit`:$/);
  });
});

// The copy really fails halfway: land.mjs is larger than the file size limit the installer runs under.
describe('an upgrade that stops while copying (v1 347)', () => {
  const LAND = 'scripts/land.mjs';
  const EDITED = 'scripts/dispatch.mjs';
  const big = (name) => `// ${name}\n`.repeat(200_000);

  // A repo with the old kit, and the kit to upgrade it to.
  function oldInstall(t) {
    const base = mkdtempSync(join(tmpdir(), 'nakama-cut-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const kit = join(base, 'kit');
    for (const path of ['install.sh', 'VERSION', 'package.json', 'bin', 'kit', 'scripts']) {
      cpSync(join(REPO_ROOT, path), join(kit, path), { recursive: true });
    }
    const dir = join(base, 'repo');
    mkdirSync(dir);
    git(dir, 'init', '-q');
    const installerPath = join(kit, 'install.sh');
    const setLand = (name) => writeFileSync(join(kit, 'kit', LAND), big(name));
    setLand('old');
    const upgrade = () => runInstaller(dir, { installerPath });
    const first = upgrade();
    assert.equal(first.status, 0, first.stderr);
    setLand('new');
    const cutUpgrade = () => spawnSync('bash', ['-c', 'trap "" XFSZ; ulimit -f 600; exec bash "$@"', 'bash',
      installerPath, '--skip-skills', dir], { encoding: 'utf8' });
    return { base, dir, upgrade, cutUpgrade };
  }
  const land = (dir) => readFileSync(join(dir, LAND), 'utf8');

  function assertStopped(result) {
    assert.notEqual(result.status, 0, result.stdout);
    assert.ok(result.stderr.includes(LAND), result.stderr);
    assert.match(result.stderr, /The install is not finished\. .*run the installer again/);
  }

  it('leaves the old file whole and no extra file, and the next run updates it', (t) => {
    const { dir, upgrade, cutUpgrade } = oldInstall(t);
    const before = snapshotRepo(dir);
    const stopped = cutUpgrade();
    assert.ok(land(dir) === big('old'), 'the old file is not whole');
    assert.deepEqual(Object.keys(snapshotRepo(dir)), Object.keys(before));
    assertStopped(stopped);

    const result = upgrade();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^update scripts\/land\.mjs$/m);
    assert.ok(land(dir) === big('new'), 'the next run did not update the file');
    assert.deepEqual(Object.keys(snapshotRepo(dir)), Object.keys(before));
  });

  it('leaves no part of a file that was not there, and the next run creates it', (t) => {
    const { dir, upgrade, cutUpgrade } = oldInstall(t);
    unlinkSync(join(dir, LAND));
    const before = Object.keys(snapshotRepo(dir));
    const stopped = cutUpgrade();
    assert.deepEqual(Object.keys(snapshotRepo(dir)), before);
    assertStopped(stopped);

    const result = upgrade();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(land(dir) === big('new'), 'the next run did not create the file');
  });

  it('keeps a real edit, in the stopped run and in the next one', (t) => {
    const { dir, upgrade, cutUpgrade } = oldInstall(t);
    writeFileSync(join(dir, EDITED), '// mine\n');
    assert.notEqual(cutUpgrade().status, 0);
    assert.equal(readFileSync(join(dir, EDITED), 'utf8'), '// mine\n');
    const result = upgrade();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^skip scripts\/dispatch\.mjs \(edited\)$/m);
    assert.equal(readFileSync(join(dir, EDITED), 'utf8'), '// mine\n');
  });

  for (const kind of ['a symbolic link', 'a hard link']) {
    it(`an update keeps ${kind} and the mode`, (t) => {
      const { dir, upgrade, cutUpgrade } = oldInstall(t);
      const other = join(dir, 'land.mjs');
      renameSync(join(dir, LAND), other);
      if (kind === 'a hard link') linkSync(other, join(dir, LAND));
      else symlinkSync(other, join(dir, LAND));
      chmodSync(other, 0o600);
      const keptLinkAndMode = () => {
        assert.equal(lstatSync(join(dir, LAND)).isSymbolicLink(), kind === 'a symbolic link');
        assert.equal(statSync(join(dir, LAND)).ino, statSync(other).ino);
        assert.equal(statSync(other).mode & 0o777, 0o600);
      };
      // A hard link is written in place, so there a stopped copy can still cut the text.
      if (kind === 'a symbolic link') {
        const before = Object.keys(snapshotRepo(dir));
        assertStopped(cutUpgrade());
        assert.ok(readFileSync(other, 'utf8') === big('old'), 'the old file is not whole');
        assert.deepEqual(Object.keys(snapshotRepo(dir)), before);
        keptLinkAndMode();
      }
      const result = upgrade();
      assert.equal(result.status, 0, result.stderr);
      keptLinkAndMode();
      assert.ok(readFileSync(other, 'utf8') === big('new'), 'the other name does not hold the new text');
    });
  }
});

describe('an upgrade and the folder it is started from (v1 350)', () => {
  const LAND = 'scripts/land.mjs';
  const body = (name) => `// ${name}\n// second line\n`;

  // Not every Git can make a SHA-256 repo, so ask this one. The cases that need one are
  // skipped where it cannot.
  const noSha256 = (() => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-probe-'));
    const probe = spawnSync('git', ['init', '-q', '--object-format=sha256', dir]);
    rmSync(dir, { recursive: true, force: true });
    return probe.status === 0 ? false : 'this Git cannot make a SHA-256 repo';
  })();

  // A Git without --object-format makes SHA-1 repos only, so none is asked for. The
  // variable keeps a newer Git on SHA-1 whatever its default is.
  const initRepo = (dir, format) => {
    if (format === 'sha256') git(dir, 'init', '-q', '--object-format=sha256');
    else execFileSync('git', ['init', '-q'], { cwd: dir, env: { ...process.env, GIT_DEFAULT_HASH: 'sha1' } });
  };

  // A repo of one hash type with the old kit, the kit to upgrade it to, and a
  // folder of each sort to start from.
  function oldInstall(t, format) {
    const base = mkdtempSync(join(tmpdir(), 'nakama-hash-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const bin = createFakeBin();
    t.after(bin.cleanup);
    const kit = join(base, 'kit');
    for (const path of ['install.sh', 'VERSION', 'package.json', 'bin', 'kit', 'scripts']) {
      cpSync(join(REPO_ROOT, path), join(kit, path), { recursive: true });
    }
    const dir = join(base, 'repo');
    const outside = join(base, 'outside');
    const otherType = join(base, 'other type');
    for (const path of [dir, outside, otherType]) mkdirSync(path);
    initRepo(dir, format);
    const other = format === 'sha1' ? 'sha256' : 'sha1';
    if (other === 'sha1' || !noSha256) initRepo(otherType, other);
    const setLand = (name) => writeFileSync(join(kit, 'kit', LAND), body(name));
    const run = (cwd) => {
      const result = spawnSync('/bin/bash', [join(kit, 'install.sh'), '--skip-skills', dir], {
        cwd, encoding: 'utf8', env: { ...process.env, PATH: bin.binDir },
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    setLand('old');
    run(dir);
    setLand('new');
    return { dir, outside, otherType, run };
  }
  const land = (dir) => readFileSync(join(dir, LAND), 'utf8');
  const manifest = (dir) => join(dir, '.herdr-nakama/manifest');

  for (const format of ['sha256', 'sha1']) {
    for (const from of ['dir', 'outside', 'otherType']) {
      const skip = (format === 'sha256' || from === 'otherType') && noSha256;
      it(`updates an untouched file in a ${format} repo, started from ${from}`, { skip }, (t) => {
        const repo = oldInstall(t, format);
        const output = repo.run(repo[from]);
        assert.match(output, /^update scripts\/land\.mjs$/m);
        assert.doesNotMatch(output, /\(edited\)/);
        assert.equal(land(repo.dir), body('new'));
      });
    }
  }

  // An earlier kit hashed by the type of the folder it was started from, so a
  // manifest can hold the type that is not the repo's.
  for (const format of ['sha256', 'sha1']) {
    const earlier = format === 'sha1' ? 'sha256' : 'sha1';
    // The earlier type is only a record in the manifest: just the repo's type needs Git.
    const skip = format === 'sha256' && noSha256;
    const recorded = (text) => createHash(earlier).update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');
    const record = (dir, hash) => {
      const lines = readFileSync(manifest(dir), 'utf8').split('\n')
        .map((line) => (line.endsWith(` ${LAND}`) ? `${hash} ${LAND}` : line));
      writeFileSync(manifest(dir), lines.join('\n'));
    };

    for (const [how, text] of [['as written', body('old')], ['with CRLF line ends', body('old').replaceAll('\n', '\r\n')]]) {
      it(`reads a ${earlier} record in a ${format} repo, the file ${how}`, { skip }, (t) => {
        const repo = oldInstall(t, format);
        record(repo.dir, recorded(body('old')));
        writeFileSync(join(repo.dir, LAND), text);
        assert.match(repo.run(repo.outside), /^update scripts\/land\.mjs$/m);
        assert.equal(land(repo.dir), body('new'));
      });
    }

    it(`keeps an edited file and its ${earlier} record in a ${format} repo`, { skip }, (t) => {
      const repo = oldInstall(t, format);
      record(repo.dir, recorded(body('old')));
      writeFileSync(join(repo.dir, LAND), '// mine\n');
      assert.match(repo.run(repo.outside), /^skip scripts\/land\.mjs \(edited\)$/m);
      assert.equal(land(repo.dir), '// mine\n');
      assert.ok(readFileSync(manifest(repo.dir), 'utf8').split('\n').includes(`${recorded(body('old'))} ${LAND}`));
    });
  }
});

describe('a folder Git will not use (v1 349)', () => {
  // The machine's own Git settings could trust every folder, so none are read.
  const env = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

  it("prints Git's own reason and fix, and writes nothing", (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const before = snapshotRepo(repo.dir);
    const result = runInstaller(repo.dir, {
      args: ['--skip-skills'],
      env: { ...env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' },
    });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /detected dubious ownership/);
    assert.match(result.stderr, /git config --global --add safe\.directory /);
    assert.doesNotMatch(result.stderr, /not inside a git repo/);
    assert.deepEqual(snapshotRepo(repo.dir), before);
  });

  it('still says a folder that is no repo is not inside one', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plain-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const result = runInstaller(dir, { args: ['--skip-skills'], env });
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stderr, `Error: target directory is not inside a git repo: ${dir}\n`);
    assert.deepEqual(readdirSync(dir), []);
  });
});
