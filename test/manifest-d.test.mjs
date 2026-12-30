import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync, mkdtempSync, mkdirSync, cpSync, rmSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// Derived from kit/manifest.d/*.manifest (name order, "src:dest" lines), no hand-kept list.
// Kit files the installer does not copy via manifests (instruction files are merged).
const NOT_MANIFESTED = ['skill-texts.txt', 'AGENTS.md', 'CLAUDE.md', 'docs/agents/staffing.json'];

function readManifests() {
  const dir = join(REPO_ROOT, 'kit', 'manifest.d');
  const entries = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.manifest')).sort()) {
    for (const raw of readFileSync(join(dir, name), 'utf8').split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const [src, dest] = line.split(':');
      entries.push({ src, dest });
    }
  }
  return entries;
}

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name), base) : [relative(base, join(dir, e.name))]);
}

const ENTRIES = readManifests();
const EXPECTED_FILES = ['docs/agents/staffing.json', ...ENTRIES.map((e) => e.dest)];

function kitCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-kit-'));
  cpSync(join(REPO_ROOT, 'install.sh'), join(dir, 'install.sh'));
  cpSync(join(REPO_ROOT, 'VERSION'), join(dir, 'VERSION'));
  cpSync(join(REPO_ROOT, 'kit'), join(dir, 'kit'), { recursive: true });
  cpSync(join(REPO_ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true });
  return dir;
}

describe('installer manifest.d (ticket 22)', () => {
  it('manifests agree with the files on disk under kit/', () => {
    const srcs = ENTRIES.map((e) => e.src);
    assert.equal(new Set(srcs).size, srcs.length, 'duplicate source in manifests');
    assert.equal(new Set(EXPECTED_FILES).size, EXPECTED_FILES.length, 'duplicate destination in manifests');
    for (const s of srcs) assert.ok(existsSync(join(REPO_ROOT, 'kit', s)), `listed but missing: ${s}`);
    const onDisk = walk(join(REPO_ROOT, 'kit'))
      // install.sh copies kit/skills/ to the skill folders itself, not through a manifest.
      .filter((f) => !f.startsWith('manifest.d/') && !f.startsWith('skills/') && !NOT_MANIFESTED.includes(f));
    for (const f of onDisk) assert.ok(srcs.includes(f), `kit file not in any manifest: ${f}`);
  });

  it('install.sh has no hard-coded file list', () => {
    const src = readFileSync(join(REPO_ROOT, 'install.sh'), 'utf8');
    assert.doesNotMatch(src, /KIT_FILES/);
    assert.doesNotMatch(src, /docs\/agents\/staffing/);
    assert.ok(existsSync(join(REPO_ROOT, 'kit', 'manifest.d')));
  });

  it('dry run output and installed file set match the pre-manifest behaviour', () => {
    const repo = createScratchRepo();
    try {
      const dry = runInstaller(repo.dir, { args: ['--dry-run'] });
      assert.equal(dry.status, 0, dry.stderr);
      const creates = dry.stdout.split('\n').filter((l) => l.startsWith('create '));
      assert.deepEqual(creates, EXPECTED_FILES.map((f) => `create ${f}`));

      const real = runInstaller(repo.dir);
      assert.equal(real.status, 0, real.stderr);
      for (const f of EXPECTED_FILES) assert.ok(existsSync(join(repo.dir, f)), f);
      const recorded = readFileSync(join(repo.dir, '.herdr-nakama', 'manifest'), 'utf8')
        .trim().split('\n').map((l) => l.split(' ')[1]);
      assert.deepEqual(recorded, EXPECTED_FILES);
    } finally {
      repo.cleanup();
    }
  });

  it('a manifest added to a scratch kit copy installs its file, in dry run too, in name order', () => {
    const kit = kitCopy();
    const repo = createScratchRepo();
    try {
      mkdirSync(join(kit, 'kit', 'extra'), { recursive: true });
      writeFileSync(join(kit, 'kit', 'extra', 'hello.txt'), 'hi\n');
      writeFileSync(
        join(kit, 'kit', 'manifest.d', 'zz-extra.manifest'),
        '# a comment\n\nextra/hello.txt:out/hello.txt\n',
      );
      const installerPath = join(kit, 'install.sh');
      const dry = runInstaller(repo.dir, { args: ['--dry-run'], installerPath });
      assert.ok(!existsSync(join(repo.dir, 'out')));
      const lines = dry.stdout.split('\n').filter((l) => l.startsWith('create '));
      assert.equal(lines.at(-1), 'create out/hello.txt');

      const real = runInstaller(repo.dir, { installerPath });
      assert.equal(real.status, 0, real.stderr);
      assert.equal(readFileSync(join(repo.dir, 'out', 'hello.txt'), 'utf8'), 'hi\n');
    } finally {
      repo.cleanup();
      rmSync(kit, { recursive: true, force: true });
    }
  });
});

it('records the LF Git blob of each current kit skill outside the manifest', () => {
  const list = readFileSync(join(REPO_ROOT, 'kit/skill-texts.txt'), 'utf8');
  assert.match(list, /^(?:[a-f0-9]{40} [\w-]+\n)+$/);
  assert.ok(!ENTRIES.some(entry => entry.src === 'skill-texts.txt'));
  for (const skill of readdirSync(join(REPO_ROOT, 'kit/skills'))) {
    const path = `kit/skills/${skill}/SKILL.md`;
    const text = readFileSync(join(REPO_ROOT, path), 'utf8').replaceAll('\r\n', '\n');
    const hash = execFileSync('git', ['hash-object', '--stdin'], { input: text, encoding: 'utf8' }).trim();
    assert.ok(list.split('\n').includes(`${hash} ${skill}`),
      `Run: echo "${hash} ${skill}" >> kit/skill-texts.txt`);
  }
});
