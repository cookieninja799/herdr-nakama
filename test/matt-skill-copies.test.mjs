import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// mattpocock/skills abeeaf95660ba9e8b7c753eb38f441ca707a8823
// Each digest covers the sorted [relative path, mode, SHA-256] rows of
// one upstream folder plus the upstream root LICENSE placed beside SKILL.md.
const pinned = {
  'code-review': 'b70feb769ee5280605582c22b53229f293c5a5417fe104ebe5a6e515ee55c84d',
  'codebase-design': '78e6d4e587538e44ed14a2247126e1391f561e58e1269b967f4141e0f8e31c24',
  'diagnosing-bugs': 'a39f352a00f6939b6ca34eeb0a761654be4f584a76b1de6846e473141cba96c6',
  'domain-modeling': 'd9468ceaca602e0852a980601f1dcb226210e250edf51eb47a71e0bad583c032',
  'grill-with-docs': 'e7c8e19fa747dcd3701fdd1c7eec0ff4216e8e23a587c12b2865562bce6e814a',
  'grilling': '2b5ca46fa94256a36e5de807bda051345edbf50e15cd59d7ea640b82c64b7689',
  'improve-codebase-architecture': '480356757f0988ea0c065a28e0c65382969288ca8ce17f6b21155fa25ffaaa45',
  'pr': '4994767ebedca65d4e9e38a03f62094df7f0a416b14b9d3742e078bd3e69b9f5',
  'prototype': 'baea8ae171dee6af73b97bc98857d2b8334461a66ffac8cfc5fab2c538a1816e',
  'research': 'a4305d91d5a59d49b37cb623e994fa16872fcede46599db014bc4815e57634cc',
  'tdd': '3bc7e49d655d8e6017d50be9f3ede5c549352855374f9765061a45add062a75a',
  'wayfinder': 'cee61d42c4a3a0c6dd6131c34dfdaea9e6b8c8f88a8f2c8720d8b620881c2e9b',
  'writing-for-agents': '359b2f28f5e1546bc1525c4c7fb68e86a785605244705afc2a53617583645396',
};
const names = Object.keys(pinned);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function files(dir) {
  return readdirSync(dir, { recursive: true }).sort().filter(name => !lstatSync(join(dir, name)).isDirectory());
}
function check(dir) {
  for (const [name, expected] of Object.entries(pinned)) {
    const root = join(dir, name);
    const rows = files(root).map(path => {
      const file = join(root, path);
      const stat = lstatSync(file);
      assert.ok(stat.isFile(), file);
      // Git tracks only the exec bit; the other bits follow the checkout's umask.
      return [path, stat.mode & 0o100 ? 0o755 : 0o644, digest(readFileSync(file))];
    });
    assert.equal(digest(JSON.stringify(rows)), expected, root);
  }
}

it('ships the pinned skill folders and licences unchanged', () => {
  check(join(REPO_ROOT, 'kit/skills'));
});

it('packs every pinned file and licence for npm', t => {
  const cache = createScratchRepo({ git: false });
  t.after(cache.cleanup);
  const [pack] = Object.values(JSON.parse(execFileSync('npm',
    ['pack', '--dry-run', '--offline', '--json', '--ignore-scripts', '--cache', cache.dir], { cwd: REPO_ROOT })));
  const paths = new Set(pack.files.map(file => file.path));
  for (const name of names) {
    const root = 'kit/skills/' + name;
    for (const path of ['LICENSE', 'SKILL.md', ...files(join(REPO_ROOT, root))]) {
      assert.ok(paths.has(root + '/' + path), root + '/' + path);
    }
  }
});

function setup(t, installerPath) {
  const { dir, cleanup } = createScratchRepo();
  const bin = createFakeBin();
  t.after(cleanup);
  t.after(bin.cleanup);
  const log = join(dir, '.git/called');
  for (const tool of ['npx', 'skills']) writeFileSync(join(bin.binDir, tool), `#!/bin/sh\necho called >> "${log}"\nexit 78\n`, { mode: 0o755 });
  return { dir, run(...args) {
    const result = runInstaller(dir, { args, installerPath, env: { PATH: bin.binDir } });
    assert.ok(!existsSync(log));
    return result;
  } };
}

for (const layout of ['clean', 'linked', 'upgrade']) {
  it(`installs the bundle intact on ${layout} and rerun`, t => {
    const { dir, run } = setup(t);
    if (layout === 'linked') {
      mkdirSync(join(dir, '.agents'));
      mkdirSync(join(dir, 'shared'));
      symlinkSync('../shared', join(dir, '.agents/skills'));
    }
    if (layout === 'upgrade') {
      assert.equal(run('--skip-skills').status, 0);
      writeFileSync(join(dir, '.herdr-nakama/version'), '0.0.1\n');
      writeFileSync(join(dir, 'skills-lock.json'), 'old');
    }
    for (const args of [['--list'], []]) {
      const result = run(...args);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Done\. The kit is installed/);
      for (const root of ['.agents', '.claude']) check(join(dir, root, 'skills'));
      if (layout === 'upgrade') assert.equal(readFileSync(join(dir, 'skills-lock.json'), 'utf8'), 'old');
      else assert.ok(!existsSync(join(dir, 'skills-lock.json')));
    }
  });
}
for (const root of ['.agents', '.claude']) {
  it(`keeps and names every occupied copied skill in ${root}`, t => {
    const { dir, run } = setup(t);
    for (const name of names) {
      const path = join(dir, root, 'skills', name, 'SKILL.md');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'mine');
    }
    const result = run('--force');
    assert.equal(result.status, 0, result.stderr);
    for (const name of names) {
      const path = join(root, 'skills', name);
      assert.ok(result.stdout.split('\n').some(line => line.includes(path) && line.includes('kept')), path);
      assert.equal(readFileSync(join(dir, path, 'SKILL.md'), 'utf8'), 'mine');
      assert.deepEqual(readdirSync(join(dir, path)), ['SKILL.md']);
      assert.ok(!existsSync(join(dir, root === '.agents' ? '.claude' : '.agents', 'skills', name)));
    }
  });
}

it('rechecks nested files in a resumed copy and leaves a late save alone', t => {
  // Only the original kit skills can have been interrupted before whole-folder publication.
  const kit = createScratchRepo();
  t.after(kit.cleanup);
  for (const file of ['install.sh', 'VERSION', 'kit', 'scripts']) {
    cpSync(join(REPO_ROOT, file), join(kit.dir, file), { recursive: true });
  }
  const nested = 'implement-ticket/agents/openai.yaml';
  mkdirSync(dirname(join(kit.dir, 'kit/skills', nested)), { recursive: true });
  writeFileSync(join(kit.dir, 'kit/skills', nested), 'nested companion');
  const { dir, run } = setup(t, join(kit.dir, 'install.sh'));
  const path = '.agents/skills/' + nested;
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  const script = join(dir, '.git/save.cjs');
  writeFileSync(script, `
    const fs = require('node:fs');
    const copy = fs.copyFileSync;
    fs.copyFileSync = function(from, to, ...args) {
      if (to === ${JSON.stringify(join(dir, path))}) fs.writeFileSync(to, 'mine');
      return copy(from, to, ...args);
    };
  `);
  const old = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require="${script}"`;
  let result;
  try { result = run(); } finally {
    if (old === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = old;
  }
  assert.equal(result.status, 1);
  assert.equal(readFileSync(join(dir, path), 'utf8'), 'mine');
  assert.ok(result.stderr.includes(path + ' (changed during install, left alone)'));
  assert.doesNotMatch(result.stdout, /Done\. The kit is installed/);
});

it('drops the former option and credits the bundle in help, previews and the closing', t => {
  const { dir, run } = setup(t);
  const retired = '--install-matt-skills';
  const source = readFileSync(join(REPO_ROOT, 'install.sh'), 'utf8');
  assert.doesNotMatch(source, /--install-matt-skills|MATT_SKILLS_COMMIT|SKILLS_TOOL_VERSION/);
  for (const args of [[retired], ['--skip-skills', retired], [retired, '--dry-run']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'Error: unknown option: ' + retired + '\n');
    assert.deepEqual(readdirSync(dir), ['.git']);
  }
  for (const args of [['--help'], ['--dry-run'], ['--dry-run', '--list'], ['--list'], []]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /13 .*Matt Pocock/);
    assert.ok(result.stdout.includes('https://github.com/mattpocock/skills'));
    assert.ok(!result.stdout.includes(retired));
    if (args.includes('--list')) for (const name of names) assert.ok(result.stdout.includes('.agents/skills/' + name));
  }
});

it('names a prior upstream copy even when its SKILL.md matches the bundle', t => {
  const { dir, run } = setup(t);
  const original = readFileSync(join(REPO_ROOT, 'kit/skills/tdd/SKILL.md'));
  const prior = join(dir, '.claude/skills/tdd');
  mkdirSync(prior, { recursive: true });
  writeFileSync(join(prior, 'SKILL.md'), original);
  writeFileSync(join(prior, 'tests.md'), 'mine');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\.claude\/skills\/tdd.*kept/);
  assert.deepEqual(readFileSync(join(prior, 'SKILL.md')), original);
  assert.equal(readFileSync(join(prior, 'tests.md'), 'utf8'), 'mine');
  assert.ok(!existsSync(join(prior, 'LICENSE')));
  assert.ok(!existsSync(join(dir, '.agents/skills/tdd')));
});

for (const [root, other] of [['.agents', '.claude'], ['.claude', '.agents']]) {
  for (const prefix of ['', '#']) {
    it(`keeps incomplete user folder in ${root} with ${prefix.length} byte companion`, t => {
      const { dir, run } = setup(t);
      const folder = root + '/skills/tdd';
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, 'tests.md'), prefix);
      const result = run('--list');
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(readdirSync(join(dir, folder)), ['tests.md']);
      assert.equal(readFileSync(join(dir, folder, 'tests.md'), 'utf8'), prefix);
      assert.ok(result.stdout.split('\n').some(line => line.includes(folder) && line.includes('kept')));
      assert.equal(lstatSync(join(dir, other, 'skills/tdd'), { throwIfNoEntry: false }), undefined);
    });
  }
}

function inventory(root) {
  return readdirSync(root, { recursive: true }).sort().map(path => {
    const file = join(root, path);
    const stat = lstatSync(file);
    return [path, stat.mode, stat.isDirectory() ? null : stat.isSymbolicLink() ? readlinkSync(file) : readFileSync(file)];
  });
}

for (const [root, other] of [['.agents', '.claude'], ['.claude', '.agents']]) {
  it('full inventory keeps user skills in ' + root, t => {
    const { dir, run } = setup(t);
    const base = join(dir, root, 'skills');
    const extras = ['my-notes.md', '.hidden', 'nested/notes', 'agents/SKILL.md', 'empty', 'dangling', 'main-link', 'LICENSE'];
    const skills = [...names.filter(x => x !== 'tdd').slice(0, 3), 'tdd', ...names.filter(x => x !== 'tdd').slice(3, 7)];
    for (const [i, name] of skills.entries()) {
      const src = join(REPO_ROOT, 'kit/skills', name);
      const dest = join(base, name);
      cpSync(src, dest, { recursive: true });
      const file = join(dest, extras[i]);
      mkdirSync(dirname(file), { recursive: true });
      if (extras[i] === 'main-link') {
        rmSync(join(dest, 'SKILL.md'));
        symlinkSync(join(src, 'SKILL.md'), join(dest, 'SKILL.md'));
      } else if (extras[i] === 'empty') mkdirSync(file);
      else if (extras[i] === 'dangling') symlinkSync('missing', file);
      else writeFileSync(file, 'mine');
    }
    const before = skills.map(name => inventory(join(base, name)));
    for (const args of [['--dry-run', '--force'], ['--force'], []]) {
      const result = run(...args);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(skills.map(name => inventory(join(base, name))), before);
      for (const name of skills) {
        assert.ok(result.stdout.split('\n').some(line => line.includes(root + '/skills/' + name) && line.includes('kept')), name);
        assert.equal(lstatSync(join(dir, other, 'skills', name), { throwIfNoEntry: false }), undefined);
      }
    }
  });
}

it('full inventory keeps extras in a shared root', t => {
  const { dir, run } = setup(t);
  const path = join(dir, '.agents/skills/tdd');
  cpSync(join(REPO_ROOT, 'kit/skills/tdd'), path, { recursive: true });
  writeFileSync(join(path, '.mine'), 'note');
  mkdirSync(join(dir, '.claude'));
  symlinkSync('../.agents/skills', join(dir, '.claude/skills'));
  const before = inventory(path);
  const result = run('--force');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(inventory(path), before);
  assert.match(result.stdout, /\.agents\/skills\/tdd.*kept/);
});

for (const when of ['fill', 'owner', 'alias']) {
  it('owner publication preserves late user entry at ' + when, t => {
    const { dir, run } = setup(t);
    const owner = join(dir, '.agents/skills/tdd');
    const alias = join(dir, '.claude/skills/tdd');
    const dest = when === 'alias' ? alias : owner;
    const preload = join(dir, '.git/late.cjs');
    writeFileSync(preload, `
      const fs = require('node:fs');
      const copy = fs.copyFileSync, rename = fs.renameSync;
      const save = () => {
        fs.mkdirSync(${JSON.stringify(dest)}, { recursive: true });
        fs.writeFileSync(${JSON.stringify(join(dest, 'user.md'))}, 'saved');
      };
      fs.copyFileSync = (from, to, ...args) => {
        if (from.endsWith('/skills/tdd/SKILL.md') && '${when}' === 'fill') save();
        return copy(from, to, ...args);
      };
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (to === ${JSON.stringify(owner)} && '${when}' !== 'fill') save();
      };
    `);
    const old = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `--require="${preload}"`;
    let result;
    try { result = run('--list'); } finally {
      if (old === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = old;
    }
    assert.equal(readFileSync(join(dest, 'user.md'), 'utf8'), 'saved');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /tdd/);
    assert.doesNotMatch(result.stdout, /Done\. The kit is installed|Start your harness/);
    if (when === 'alias') assert.ok(lstatSync(alias).isDirectory());
    else assert.equal(lstatSync(alias, { throwIfNoEntry: false }), undefined);
  });
}
