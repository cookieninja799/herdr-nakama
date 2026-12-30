import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// The machine's own Git settings may hold a core.hooksPath, and then no run writes .git/config.
const home = mkdtempSync(join(tmpdir(), 'nakama-home-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = home;
delete process.env.XDG_CONFIG_HOME;

function put(dir, path, bytes = 'mine') {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), bytes);
}

// Include .git/config so a change to core.hooksPath fails the check too.
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map(entry => {
      const path = join(entry.parentPath, entry.name);
      if (entry.isSymbolicLink()) return [path, readlinkSync(path)];
      return [path, entry.isDirectory() ? null : readFileSync(path)];
    });
}

function expectRefusal(dir, paths, options = {}) {
  const before = snapshot(dir);
  for (const extra of [[], ['--force'], ['--dry-run']]) {
    const result = runInstaller(dir, { ...options, args: [...(options.args ?? []), ...extra] });
    assert.equal(result.status, 1, result.stderr);
    for (const path of paths) assert.ok(result.stderr.includes(path), result.stderr);
    assert.match(result.stderr, /nothing was written/i);
    assert.match(result.stderr, /move or rename.*same command/i);
    assert.deepEqual(snapshot(dir), before);
  }
}

it('lists every foreign runtime file before writing anything', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const paths = ['scripts/staffing.mjs', 'scripts/land.mjs',
    'docs/agents/adapters/codex/adapter.json', 'docs/agents/roles/shipwright.md'];
  for (const path of paths) put(repo.dir, path);
  put(repo.dir, 'AGENTS.md');
  expectRefusal(repo.dir, paths);
});

it('lists a directory and a dangling symlink at kit file paths together', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  mkdirSync(join(repo.dir, 'scripts/land.mjs'), { recursive: true });
  symlinkSync('missing', join(repo.dir, 'scripts/staffing.mjs'));
  expectRefusal(repo.dir, ['scripts/land.mjs', 'scripts/staffing.mjs']);
});

it('names a file blocking a required parent directory before writing anything', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  put(repo.dir, 'scripts/hooks');
  expectRefusal(repo.dir, ['scripts/hooks']);
});

it('refuses invalid kept staffing before setup, even with force', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const path = 'docs/agents/staffing.json';
  put(repo.dir, path, '{}');
  expectRefusal(repo.dir, [path]);
});

it('keeps a foreign document unclaimed across forced reruns', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const path = 'docs/agents/issue-tracker.md';
  put(repo.dir, path);
  for (const args of [[], ['--force']]) {
    const result = runInstaller(repo.dir, { args });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(`skip ${path} (your own file)`));
    assert.equal(readFileSync(join(repo.dir, path), 'utf8'), 'mine');
    assert.ok(!readFileSync(join(repo.dir, '.herdr-nakama/manifest'), 'utf8').includes(path));
  }
});

it('records matching files again and protects edits without a manifest', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const manifest = join(repo.dir, '.herdr-nakama/manifest');
  const path = 'scripts/land.mjs';
  assert.equal(runInstaller(repo.dir).status, 0);
  const original = readFileSync(join(repo.dir, path));
  unlinkSync(manifest);
  assert.equal(runInstaller(repo.dir).status, 0);
  assert.ok(readFileSync(manifest, 'utf8').includes(path));
  put(repo.dir, path);
  assert.ok(runInstaller(repo.dir).stdout.includes(`skip ${path} (edited)`));
  assert.equal(readFileSync(join(repo.dir, path), 'utf8'), 'mine');
  assert.equal(runInstaller(repo.dir, { args: ['--force'] }).status, 0);
  assert.deepEqual(readFileSync(join(repo.dir, path)), original);
  unlinkSync(manifest);
  put(repo.dir, path);
  expectRefusal(repo.dir, [path, '.herdr-nakama/manifest']);
});

for (const [path, kind] of [
  ['docs/agents/staffing.json', 'directory'],
  ['docs/agents/staffing.json', 'broken link'],
  ['.herdr-nakama', 'file'],
  ['.herdr-nakama', 'broken link'],
  ['.herdr-nakama/version', 'directory'],
  ['.herdr-nakama/manifest', 'directory'],
  ['AGENTS.md', 'directory'],
  ['CLAUDE.md', 'broken link'],
  ['.claude', 'file'],
  ['.claude/settings.json', 'directory'],
  ['VISION.md', 'directory'],
  ['docs/agents/environments.md', 'broken link'],
  ['.git/config.lock', 'file'],
]) {
  it(`refuses a ${kind} at ${path} before any writes`, t => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const dest = join(repo.dir, path);
    mkdirSync(dirname(dest), { recursive: true });
    if (kind === 'directory') mkdirSync(dest);
    else if (kind === 'broken link') symlinkSync('missing', dest);
    else put(repo.dir, path);
    expectRefusal(repo.dir, [path]);
  });
}

it('follows existing links to an instruction file and settings folder', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  put(repo.dir, 'instructions.md');
  mkdirSync(join(repo.dir, 'settings'));
  symlinkSync('instructions.md', join(repo.dir, 'AGENTS.md'));
  symlinkSync('settings', join(repo.dir, '.claude'));
  const result = runInstaller(repo.dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(repo.dir, 'instructions.md'), 'utf8'), /^mine.*herdr-nakama:start/s);
  assert.ok(JSON.parse(readFileSync(join(repo.dir, 'settings/settings.json'), 'utf8')));
});

it('checks only bundled skill destinations unless skills are skipped', t => {
  const repo = createScratchRepo();
  const bin = createFakeBin(['git', 'node', 'herdr', 'npx']);
  t.after(repo.cleanup);
  t.after(bin.cleanup);
  put(repo.dir, '.agents/skills');
  mkdirSync(join(repo.dir, '.claude/skills'), { recursive: true });
  symlinkSync('missing', join(repo.dir, '.claude/skills/tdd'));
  mkdirSync(join(repo.dir, 'skills-lock.json'));
  expectRefusal(repo.dir, ['.agents/skills', '.claude/skills/tdd'], { env: { PATH: bin.binDir } });
  const before = snapshot(repo.dir);
  const refused = runInstaller(repo.dir, { env: { PATH: bin.binDir }, args: ['--install-matt-skills'] });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^Error: unknown option: --install-matt-skills/);
  assert.deepEqual(snapshot(repo.dir), before);
  const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
  assert.equal(result.status, 0, result.stderr);
});

it('ignores settings for an unstaffed adapter', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  put(repo.dir, '.claude');
  const result = runInstaller(repo.dir, { harnesses: ['codex'] });
  assert.equal(result.status, 0, result.stderr);
});

const asRoot = process.getuid?.() === 0 && 'root can read every file';
for (const [name, damage, where, skip] of [
  ['a missing kit file', path => rmSync(path), 'kit', false],
  ['an unreadable kit file', path => chmodSync(path, 0), 'kit', asRoot],
  ['an unreadable file at a destination', path => chmodSync(path, 0), 'target', asRoot],
]) {
  it(`${name} stops the install with a message and writes nothing (ticket 270)`, { skip }, t => {
    const kit = createScratchRepo({ git: false });
    const repo = createScratchRepo();
    t.after(kit.cleanup);
    t.after(repo.cleanup);
    for (const path of ['install.sh', 'VERSION', 'kit', 'scripts']) {
      cpSync(join(REPO_ROOT, path), join(kit.dir, path), { recursive: true });
    }
    const options = { installerPath: join(kit.dir, 'install.sh') };
    // The last manifest entry, so a per-file check would pass every other file first.
    const manifests = readdirSync(join(kit.dir, 'kit/manifest.d')).sort();
    const [source, dest] = readFileSync(join(kit.dir, 'kit/manifest.d', manifests.at(-1)), 'utf8')
      .split('\n').filter(line => line && !line.startsWith('#')).at(-1).split(':');
    if (where === 'target') assert.equal(runInstaller(repo.dir, options).status, 0);
    const before = snapshot(repo.dir);
    const path = where === 'target' ? join(repo.dir, dest) : join(kit.dir, 'kit', source);
    damage(path);
    for (const args of [[], ['--force'], ['--dry-run']]) {
      const result = runInstaller(repo.dir, { ...options, args });
      assert.equal(result.status, 1, result.stderr);
      assert.ok(result.stderr.includes(path), result.stderr);
      assert.match(result.stderr, /nothing was written/i);
    }
    if (where === 'target') chmodSync(path, 0o644);
    assert.deepEqual(snapshot(repo.dir), before);
  });
}

it('refuses a destination folder it cannot search before any writes (ticket 270)', { skip: asRoot }, t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  put(repo.dir, 'scripts/land.mjs');
  const folder = join(repo.dir, 'scripts');
  const before = snapshot(repo.dir);
  for (const args of [[], ['--force'], ['--dry-run']]) {
    chmodSync(folder, 0o600);
    const result = runInstaller(repo.dir, { args });
    chmodSync(folder, 0o755);
    assert.deepEqual(snapshot(repo.dir), before);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /nothing was written/i);
    assert.match(result.stderr, /^  scripts \(no permission to search this folder\)$/m);
  }
});

for (const root of ['.agents', '.claude']) {
  it(`skips a skill folder it cannot search in ${root} as already present (ticket 270)`, { skip: asRoot }, t => {
    const repo = createScratchRepo();
    const bin = createFakeBin(['git', 'node', 'herdr', 'npx']);
    t.after(repo.cleanup);
    t.after(bin.cleanup);
    const folder = join(repo.dir, root, 'skills/tdd');
    mkdirSync(folder, { recursive: true });
    chmodSync(folder, 0o600);
    const result = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
    chmodSync(folder, 0o755);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(root + '/skills/tdd'));
    assert.deepEqual(readdirSync(folder), []);
  });
}

function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
}

// Exercise Git's index spelling even on case-sensitive CI.
function caseFixture(t, paths, dir) {
  if (dir) {
    mkdirSync(dir);
    git(dir, 'init', '-q');
  } else {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    dir = repo.dir;
  }
  git(dir, 'config', 'core.ignoreCase', 'true');
  git(dir, 'config', 'core.hooksPath', 'custom-hooks');
  for (const path of paths) put(dir, path, path.toLowerCase() === '.gitignore' ? 'build/\n' : 'mine');
  git(dir, 'add', '-A');
  return dir;
}

function checkCaseRefusal(result, dir, before, pairs) {
  assert.equal(result.status, 1, result.stderr);
  for (const [tracked, required] of pairs) {
    const message = `Git tracks ${tracked} but the kit needs ${required}.`;
    assert.equal(result.stderr.split(message).length - 1, 1, result.stderr);
  }
  assert.match(result.stderr, /nothing was written/i);
  assert.match(result.stderr, /git mv/);
  assert.deepEqual(snapshot(dir), before);
}

// A third field supplies the sibling that puts a conflicting parent in the index.
const conflicts = [
  ['Scripts', 'scripts', 'Scripts/marker'],
  ['Docs', 'docs', 'Docs/marker'],
  ['.Gitignore', '.gitignore'],
];
const planned = [
  ['.herdr-nakama/Manifest', '.herdr-nakama/manifest'],
  ['.herdr-nakama/Version', '.herdr-nakama/version'],
  ['.claude/Settings.json', '.claude/settings.json'],
  ['Agents.md', 'AGENTS.md'],
  ['Claude.md', 'CLAUDE.md'],
  ['.Nakama.conf', '.nakama.conf'],
];

const mixed = [...planned, conflicts[0], ['docs/agents/Staffing.json', 'docs/agents/staffing.json']];
const stateParent = ['.Herdr-Nakama', '.herdr-nakama', '.Herdr-Nakama/marker'];
const singles = [...conflicts, ...planned, stateParent].map(pair => [pair]);

for (const args of [[], ['--dry-run']]) {
  const mode = args.length ? 'preview' : 'install';
  for (const pairs of [...singles, conflicts, mixed]) {
    const paths = pairs.map(([tracked, , sibling]) => sibling ?? tracked);
    it(`tracked case conflict stops ${mode} for ${paths.join(', ')}`, t => {
      const dir = caseFixture(t, paths);
      // Leave the new leaves staged only, so their contents cannot change what is planned
      // on a case-insensitive volume. Keep the original .Gitignore and parent fixtures on disk.
      for (const [tracked, , sibling] of pairs) {
        if (!sibling && tracked !== '.Gitignore') unlinkSync(join(dir, tracked));
      }
      const before = snapshot(dir);
      checkCaseRefusal(runInstaller(dir, { args }), dir, before, pairs);
    });
  }

  it(`tracked case change as crew questions finish stops ${mode}`, t => {
    const dir = caseFixture(t, ['Scripts/marker']);
    const before = snapshot(dir);
    const result = restoreIndexAfterQuestions(dir, args, mode);
    assert.equal(git(dir, 'ls-files'), 'Scripts/marker');
    checkCaseRefusal(result, dir, before, [['Scripts', 'scripts']]);
  });

  it(`tracked case stops ${mode} when the index becomes unreadable after questions`, t => {
    const dir = caseFixture(t, ['scripts/marker']);
    put(dir, '.git/index', 'invalid');
    const before = snapshot(dir);
    const result = restoreIndexAfterQuestions(dir, args, mode);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /cannot read.*index/i);
    assert.match(result.stderr, /nothing was written/i);
    assert.deepEqual(snapshot(dir), before);
  });
}

function restoreIndexAfterQuestions(dir, args, mode) {
  // Hold the staged index aside until the real question step returns, without a timing race.
  const index = join(dir, '.git/index');
  const held = join(home, mode + '.index');
  renameSync(index, held);
  assert.equal(git(dir, 'ls-files'), '');
  const preload = join(home, mode + '.cjs');
  writeFileSync(preload, `
    if (process.argv[1]?.endsWith('/install-adapters.mjs') && process.argv[4] === '--ask') {
      process.on('exit', () => require('node:fs').renameSync(${JSON.stringify(held)}, ${JSON.stringify(index)}));
    }
  `);
  const env = { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(preload)}` };
  return runInstaller(dir, { args, env });
}

it('tracked case allows unselected settings and skipped skill destinations', t => {
  const dir = caseFixture(t, ['.claude/Settings.json', '.Agents/marker']);
  const result = runInstaller(dir, { harnesses: ['codex'] });
  assert.equal(result.status, 0, result.stderr);
});

it('tracked case checks planned skill files with an offline skills preview', t => {
  const path = '.agents/skills/implement-ticket/Skill.md';
  const dir = caseFixture(t, [path]);
  unlinkSync(join(dir, path));
  const bin = createFakeBin(['git', 'node', 'herdr', 'npx']);
  t.after(bin.cleanup);
  const before = snapshot(dir);
  const result = runInstaller(dir, { args: ['--dry-run'], env: { PATH: bin.binDir } });
  checkCaseRefusal(result, dir, before, [[path, '.agents/skills/implement-ticket/SKILL.md']]);

  const control = caseFixture(t, ['.agents/marker']);
  const preview = runInstaller(control, { args: ['--dry-run'], env: { PATH: bin.binDir } });
  assert.equal(preview.status, 0, preview.stderr);
});

it('tracked case conflicts in nested folders and leaves stop even forced upgrades', t => {
  const dir = caseFixture(t, ['scripts/Hooks/marker', 'docs/agents/Staffing.json', 'scripts/Dispatch.mjs']);
  put(dir, '.herdr-nakama/version', '0.1.0\n');
  expectRefusal(dir, ['scripts/Hooks', 'scripts/hooks', 'docs/agents/Staffing.json',
    'docs/agents/staffing.json', 'scripts/Dispatch.mjs', 'scripts/dispatch.mjs']);
});

it('tracked case control keeps required paths and ignore rules in a fresh checkout', t => {
  const dir = caseFixture(t, ['scripts/marker', 'docs/marker', '.gitignore',
    'ScriptsExtra/marker', 'docs/Other/marker', '.Gitignore.old']);
  for (const args of [['--dry-run'], []]) {
    const result = runInstaller(dir, { args });
    assert.equal(result.status, 0, result.stderr);
  }
  git(dir, 'add', '-A');
  const tree = git(dir, 'write-tree');
  for (const path of ['.gitignore', 'scripts/dispatch.mjs', 'scripts/hooks/pre-commit', 'docs/agents/staffing.json']) {
    git(dir, 'cat-file', '-e', `${tree}:${path}`);
  }
  const fresh = createScratchRepo();
  t.after(fresh.cleanup);
  git(dir, 'checkout-index', '--all', `--prefix=${fresh.dir}/`);
  for (const path of ['private/handoff.md', 'build/output']) {
    put(fresh.dir, path);
    assert.equal(git(fresh.dir, 'check-ignore', path), path);
  }
});

it('tracked case check stops an upgrade when Git cannot read the index', t => {
  const dir = caseFixture(t, ['Scripts/marker']);
  put(dir, '.herdr-nakama/version', '0.1.0\n');
  put(dir, '.git/index', 'invalid');
  const before = snapshot(dir);
  const result = runInstaller(dir, { args: ['--dry-run'] });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /cannot read.*index/i);
  assert.match(result.stderr, /nothing was written/i);
  assert.deepEqual(snapshot(dir), before);
});

function checkBothModes(dir, pairs, options = {}) {
  const before = snapshot(dir);
  for (const extra of [[], ['--dry-run']]) {
    const args = [...(options.args ?? []), ...extra];
    checkCaseRefusal(runInstaller(dir, { ...options, args }), dir, before, pairs);
  }
}

function linkedScripts(t, paths, target = 'tools') {
  const dir = caseFixture(t, paths);
  mkdirSync(join(dir, 'tools'), { recursive: true });
  symlinkSync(target, join(dir, 'scripts'));
  git(dir, 'add', 'scripts');
  return dir;
}

for (const args of [[], ['--dry-run']]) {
  const mode = args.length ? 'preview' : 'install';
  for (const [marker, tracked, required] of [
    ['tools/Hooks/marker', 'tools/Hooks', 'tools/hooks'],
    ['Tools/marker', 'Tools', 'tools'],
  ]) {
    it(`tracked case behind linked scripts stops ${mode} for ${marker}`, t => {
      const dir = linkedScripts(t, [marker]);
      const before = snapshot(dir);
      checkCaseRefusal(runInstaller(dir, { args }), dir, before, [[tracked, required]]);
    });
  }

  it(`tracked case behind linked folders follows links before .. and lists direct conflicts on ${mode}`, t => {
    const dir = linkedScripts(t, ['area/tools/Hooks/marker', '.Gitignore'], 'bridge/../tools');
    mkdirSync(join(dir, 'area/nested'));
    symlinkSync('area/nested', join(dir, 'bridge'));
    git(dir, 'add', 'bridge');
    const before = snapshot(dir);
    checkCaseRefusal(runInstaller(dir, { args }), dir, before,
      [['area/tools/Hooks', 'area/tools/hooks'], ['.Gitignore', '.gitignore']]);
  });
}

it('tracked case behind an absolute linked folder catches an index-only leaf', t => {
  const dir = caseFixture(t, ['tools/Dispatch.mjs']);
  unlinkSync(join(dir, 'tools/Dispatch.mjs'));
  symlinkSync(join(dir, 'tools'), join(dir, 'scripts'));
  git(dir, 'add', 'scripts');
  checkBothModes(dir, [['tools/Dispatch.mjs', 'tools/dispatch.mjs']]);
});

it('tracked case behind linked folders retains both requested spellings', t => {
  const dir = linkedScripts(t, ['Tools/marker']);
  mkdirSync(join(dir, 'TOOLS'), { recursive: true });
  symlinkSync('TOOLS', join(dir, 'docs'));
  git(dir, 'add', 'docs');
  checkBothModes(dir, [['Tools', 'tools'], ['Tools', 'TOOLS']]);
});

it('tracked case check stops safely at a linked folder loop', t => {
  const dir = linkedScripts(t, [], 'scripts');
  expectRefusal(dir, ['scripts']);
});

it('tracked case control keeps linked scripts usable in a fresh checkout', t => {
  const dir = linkedScripts(t, ['tools/hooks/marker']);
  for (const args of [['--dry-run'], []]) {
    const result = runInstaller(dir, { args });
    assert.equal(result.status, 0, result.stderr);
  }
  git(dir, 'add', '-A');
  const tree = git(dir, 'write-tree');
  const commands = ['dispatch.mjs', 'hooks/pre-commit'];
  for (const path of ['scripts', ...commands.map(name => 'tools/' + name)]) {
    git(dir, 'cat-file', '-e', `${tree}:${path}`);
  }
  const fresh = createScratchRepo();
  t.after(fresh.cleanup);
  git(dir, 'checkout-index', '--all', `--prefix=${fresh.dir}/`);
  assert.equal(readlinkSync(join(fresh.dir, 'scripts')), 'tools');
  for (const name of commands) {
    assert.deepEqual(readFileSync(join(fresh.dir, 'scripts', name)), readFileSync(join(dir, 'tools', name)));
  }
});

it('tracked case lists linked docs, staffing, settings and instructions with root writes', t => {
  const pairs = [
    ['manual/agents/Workflow.md', 'manual/agents/workflow.md'],
    ['manual/agents/skills/navigator/Skill.md', 'manual/agents/skills/navigator/SKILL.md'],
    ['manual/agents/skills/navigator-start/Skill.md', 'manual/agents/skills/navigator-start/SKILL.md'],
    ['manual/agents/Staffing.json', 'manual/agents/staffing.json'],
    ['prefs/Settings.json', 'prefs/settings.json'],
    ['Guide.md', 'guide.md'],
    ['Rules.md', 'rules.md'],
    ['Vision.md', 'VISION.md'],
  ];
  const dir = caseFixture(t, pairs.map(([tracked]) => tracked));
  for (const [tracked] of pairs) unlinkSync(join(dir, tracked));
  put(dir, 'guide.md');
  symlinkSync('manual', join(dir, 'docs'));
  symlinkSync('prefs', join(dir, '.claude'));
  symlinkSync('guide.md', join(dir, 'AGENTS.md'));
  put(dir, 'rules.md');
  symlinkSync('rules.md', join(dir, 'CLAUDE.md'));
  git(dir, 'add', 'docs', '.claude', 'AGENTS.md', 'CLAUDE.md');
  checkBothModes(dir, pairs);
});

it('tracked case checks linked Codex settings when selected', t => {
  const dir = caseFixture(t, ['prefs/Hooks.json']);
  unlinkSync(join(dir, 'prefs/Hooks.json'));
  symlinkSync('prefs', join(dir, '.codex'));
  git(dir, 'add', '.codex');
  checkBothModes(dir, [['prefs/Hooks.json', 'prefs/hooks.json']], { harnesses: ['codex'] });
});

it('tracked case checks linked skill files and planned copy folders, not the lock, offline', t => {
  const pairs = [
    ['cache/skills/implement-ticket/Skill.md', 'cache/skills/implement-ticket/SKILL.md'],
    ['cache/skills/implement-ticket/license', 'cache/skills/implement-ticket/LICENSE'],
    ['cache/skills/Tdd', 'cache/skills/tdd'],
    ['prefs/skills/Navigator', 'prefs/skills/navigator'],
    ['prefs/skills/Tdd', 'prefs/skills/tdd'],
    ['Skills-lock.json', 'skills-lock.json'],
    ['Lock.json', 'lock.json'],
  ];
  const dir = caseFixture(t, pairs.map(([tracked]) => tracked));
  for (const [tracked] of pairs) unlinkSync(join(dir, tracked));
  symlinkSync('cache', join(dir, '.agents'));
  symlinkSync('prefs', join(dir, '.claude'));
  put(dir, 'lock.json', '{}');
  symlinkSync('lock.json', join(dir, 'skills-lock.json'));
  const bin = createFakeBin(['git', 'node', 'herdr', 'npx']);
  t.after(bin.cleanup);
  // The lock stays tracked under other spellings: the installer writes no lock, so it names neither.
  const [copies, locks] = [pairs.slice(0, -2), pairs.slice(-2)];
  checkBothModes(dir, copies, { env: { PATH: bin.binDir } });
  const { stderr } = runInstaller(dir, { args: ['--dry-run'], env: { PATH: bin.binDir } });
  for (const [tracked] of locks) assert.ok(!stderr.includes(tracked), stderr);
});

// Native volumes can resolve ../repo back to Repo. On case-sensitive hosts a link
// provides the same route, while a separate directory below tests the boundary.
for (const absolute of [false, true]) {
  it(`tracked case checks linked ${absolute ? 'absolute' : 'relative'} re-entry through the checkout root`, t => {
    const parent = createScratchRepo({ git: false });
    t.after(parent.cleanup);
    const dir = caseFixture(t, ['tools/Hooks/marker'], join(parent.dir, 'Repo'));
    const alias = join(parent.dir, 'repo');
    if (!existsSync(alias)) symlinkSync('Repo', alias);
    symlinkSync(absolute ? join(alias, 'tools') : '../repo/tools', join(dir, 'scripts'));
    git(dir, 'add', 'scripts');
    checkBothModes(dir, [['tools/Hooks', 'tools/hooks']]);
  });
}

it('tracked case keeps a linked external docs folder in a distinct sibling separate', t => {
  const parent = createScratchRepo({ git: false });
  t.after(parent.cleanup);
  const dir = caseFixture(t, ['manual/Agents/marker'], join(parent.dir, 'Repo'));
  const sibling = existsSync(join(parent.dir, 'repo')) ? 'Repo-other' : 'repo';
  mkdirSync(join(parent.dir, sibling, 'manual'), { recursive: true });
  symlinkSync('../' + sibling + '/manual', join(dir, 'docs'));
  for (const args of [['--dry-run'], []]) {
    const result = runInstaller(dir, { args });
    assert.equal(result.status, 0, result.stderr);
  }
});

it('tracked case checks an intermediate linked name even with a clean landing', t => {
  const dir = linkedScripts(t, ['Bridge'], 'bridge');
  unlinkSync(join(dir, 'Bridge'));
  symlinkSync('tools', join(dir, 'bridge'));
  checkBothModes(dir, [['Bridge', 'bridge']]);
});

it('tracked case checks direct Codex settings when selected', t => {
  const dir = caseFixture(t, ['.codex/Hooks.json', 'Hooks.json']);
  unlinkSync(join(dir, '.codex/Hooks.json'));
  unlinkSync(join(dir, 'Hooks.json'));
  put(dir, 'hooks.json', '{}');
  symlinkSync('../hooks.json', join(dir, '.codex/hooks.json'));
  checkBothModes(dir, [['.codex/Hooks.json', '.codex/hooks.json'], ['Hooks.json', 'hooks.json']],
    { harnesses: ['codex'] });
});

it('tracked case checks linked settings leaves and records within the state folder', t => {
  const pairs = [
    ['Settings.json', 'settings.json'],
    ['.herdr-nakama/Saved', '.herdr-nakama/saved'],
    ['.herdr-nakama/Ownership', '.herdr-nakama/ownership'],
  ];
  const dir = caseFixture(t, pairs.map(([tracked]) => tracked));
  for (const [tracked] of pairs) unlinkSync(join(dir, tracked));
  put(dir, 'settings.json', '{}');
  mkdirSync(join(dir, '.claude'));
  symlinkSync('../settings.json', join(dir, '.claude/settings.json'));
  put(dir, '.herdr-nakama/saved', '0.1.0\n');
  put(dir, '.herdr-nakama/ownership', '');
  symlinkSync('saved', join(dir, '.herdr-nakama/version'));
  symlinkSync('ownership', join(dir, '.herdr-nakama/manifest'));
  checkBothModes(dir, pairs);
});

it('tracked case checks forced edits behind linked folders and owned template updates', t => {
  const pairs = [
    ['tools/Dispatch.mjs', 'tools/dispatch.mjs'],
    ['manual/agents/Workflow.md', 'manual/agents/workflow.md'],
    ['Config', 'config'],
    ['Plan.md', 'plan.md'],
  ];
  const dir = linkedScripts(t, pairs.map(([tracked]) => tracked));
  for (const [tracked] of pairs) unlinkSync(join(dir, tracked));
  symlinkSync('manual', join(dir, 'docs'));
  symlinkSync('config', join(dir, '.nakama.conf'));
  symlinkSync('plan.md', join(dir, 'VISION.md'));
  put(dir, 'config', '# old\n');
  put(dir, 'plan.md', '# old\n');
  const old = git(dir, 'hash-object', 'config');
  const owned = ['scripts/dispatch.mjs', 'docs/agents/workflow.md', '.nakama.conf', 'VISION.md'];
  put(dir, '.herdr-nakama/manifest', owned.map(path => `${old} ${path}\n`).join(''));
  put(dir, 'tools/dispatch.mjs', 'edited');
  put(dir, 'manual/agents/workflow.md', 'edited');
  checkBothModes(dir, pairs, { args: ['--force'] });
});

it('tracked case checks a linked hook folder when the hook only needs its mode repaired', t => {
  const dir = linkedScripts(t, ['tools/Hooks/marker']);
  const hook = 'scripts/hooks/pre-commit';
  put(dir, hook, readFileSync(join(REPO_ROOT, 'kit', hook)));
  const mode = () => lstatSync(join(dir, hook)).mode;
  assert.equal(mode() & 0o111, 0);
  const before = snapshot(dir);
  checkCaseRefusal(runInstaller(dir, { args: ['--dry-run'] }), dir, before, [['tools/Hooks', 'tools/hooks']]);
  assert.equal(mode() & 0o111, 0);
});

// macOS treats the composed and decomposed forms of a name as one file. Link text keeps
// the form it was written in, while Git may store the other.
const composed = 'caf\u00e9';
const decomposed = 'cafe\u0301';

function formFixture(t, { folder, link, marker = 'Hooks', precompose = true }) {
  const dir = caseFixture(t, []);
  git(dir, 'config', 'core.precomposeUnicode', String(precompose));
  put(dir, `${folder}/${marker}/marker`);
  // Only a case-sensitive host needs this: there the two forms are two folders.
  mkdirSync(join(dir, link), { recursive: true });
  symlinkSync(link, join(dir, 'scripts'));
  git(dir, 'add', '-A');
  return dir;
}

for (const args of [[], ['--dry-run']]) {
  const mode = args.length ? 'preview' : 'install';
  for (const [name, options] of [
    ['a decomposed link to a composed folder', { folder: composed, link: decomposed }],
    ['a composed link to a decomposed folder', { folder: decomposed, link: composed, precompose: false }],
    ['a decomposed link and folder', { folder: decomposed, link: decomposed }],
  ]) {
    it(`tracked case behind ${name} stops ${mode}`, t => {
      const dir = formFixture(t, options);
      const before = snapshot(dir);
      const result = runInstaller(dir, { args });
      checkCaseRefusal({ ...result, stderr: result.stderr.normalize('NFC') }, dir, before,
        [[`${composed}/Hooks`, `${composed}/hooks`]]);
    });
  }
}

for (const [name, options] of [
  ['a decomposed link to a composed folder', { folder: composed, link: decomposed }],
  ['a composed link to a decomposed folder', { folder: decomposed, link: composed, precompose: false }],
  ['a composed link and folder', { folder: composed, link: composed }],
  ['a decomposed link and folder', { folder: decomposed, link: decomposed, precompose: false }],
]) {
  it(`tracked case control allows ${name}`, t => {
    const dir = formFixture(t, { ...options, marker: 'hooks' });
    // Unrelated non-ASCII names, in either form, are no conflict.
    for (const path of ['r\u00e9sum\u00e9/notes', 'Ame\u0301lie/notes', '\u65e5\u672c/\u30ac.md']) put(dir, path);
    git(dir, 'add', '-A');
    for (const extra of [['--dry-run'], []]) {
      const result = runInstaller(dir, { args: extra });
      assert.equal(result.status, 0, result.stderr);
    }
    assert.ok(existsSync(join(dir, 'scripts/hooks/pre-commit')));
  });
}

it('tracked case names a conflict once when links ask for both Unicode forms', t => {
  const dir = formFixture(t, { folder: composed, link: decomposed });
  put(dir, `${composed}/agents/marker`);
  symlinkSync(composed, join(dir, 'docs'));
  git(dir, 'add', '-A');
  const before = snapshot(dir);
  for (const args of [['--dry-run'], []]) {
    const result = runInstaller(dir, { args });
    checkCaseRefusal({ ...result, stderr: result.stderr.normalize('NFC') }, dir, before,
      [[`${composed}/Hooks`, `${composed}/hooks`]]);
  }
});

function checkStoredLink(t, dir, target) {
  git(dir, 'add', '-A');
  const tree = git(dir, 'write-tree');
  const bytes = execFileSync('git', ['cat-file', 'blob', tree + ':scripts'], { cwd: dir });
  assert.deepEqual(bytes, Buffer.from(target));
  const fresh = createScratchRepo();
  t.after(fresh.cleanup);
  git(dir, 'checkout-index', '--all', '--prefix=' + fresh.dir + '/');
  assert.deepEqual(readlinkSync(join(fresh.dir, 'scripts'), 'buffer'), bytes);
  for (const file of ['dispatch.mjs', 'hooks/pre-commit']) {
    git(dir, 'cat-file', '-e', tree + ':' + bytes.toString() + '/' + file);
    assert.ok(existsSync(join(fresh.dir, 'scripts', file)));
  }
}

for (const args of [['--dry-run'], []]) {
  const mode = args.length ? 'preview' : 'install';
  for (const [tracked, target] of [['ΟΣ', 'οσ'], ['Σ', 'ς'], ['STRASSE', 'straße'], ['SS', 'ß']]) {
    for (const missing of [false, true]) {
      it(`alias ${tracked}/${target} (${missing ? 'deleted' : 'present'}) stops ${mode}`, t => {
        const dir = linkedScripts(t, [tracked + '/marker'], target);
        if (missing) rmSync(join(dir, tracked), { recursive: true });
        const before = snapshot(dir);
        checkCaseRefusal(runInstaller(dir, { args }), dir, before, [[tracked, target]]);
      });
    }
  }

  it(`literal rename advice from ${mode} survives staging and checkout`, t => {
    const tracked = decomposed.toUpperCase();
    const dir = formFixture(t, { folder: tracked, link: decomposed, marker: 'other', precompose: false });
    const before = snapshot(dir);
    const result = runInstaller(dir, { args });
    checkCaseRefusal(result, dir, before, [[tracked, decomposed]]);
    const destination = result.stderr.match(/but the kit needs (.+)\./)[1];
    assert.deepEqual(Buffer.from(destination), Buffer.from(decomposed));
    git(dir, 'mv', tracked, 'temporary');
    git(dir, 'mv', 'temporary', destination);
    const retry = runInstaller(dir);
    assert.equal(retry.status, 0, retry.stderr);
    checkStoredLink(t, dir, decomposed);
  });

  it(`multiple literal link spellings need agreement before a rename in ${mode}`, t => {
    const tracked = composed.toUpperCase();
    const dir = formFixture(t, { folder: tracked, link: decomposed, marker: 'other' });
    symlinkSync(composed, join(dir, 'docs'));
    git(dir, 'add', 'docs');
    const before = snapshot(dir);
    const result = runInstaller(dir, { args });
    assert.equal(result.status, 1);
    for (const name of [tracked, composed, decomposed]) assert.ok(result.stderr.includes(name), result.stderr);
    assert.match(result.stderr, /links.*different spellings/i);
    assert.doesNotMatch(result.stderr, /git mv/);
    assert.deepEqual(snapshot(dir), before);
  });
}

for (const target of ['straße', 'οσ', 'ı']) {
  it(`valid literal link to ${target} survives staging and checkout`, t => {
    const dir = linkedScripts(t, [target + '/marker', 'I/other'], target);
    for (const args of [['--dry-run'], []]) {
      const result = runInstaller(dir, { args });
      assert.equal(result.status, 0, result.stderr);
    }
    checkStoredLink(t, dir, target);
  });
}
