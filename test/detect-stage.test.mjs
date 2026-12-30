import './helpers/scratch-repo.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, statSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { detectStage, resolveStage } from '../kit/scripts/detect-stage.mjs';
import { makeTempDir } from './helpers/temp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', 'kit', 'scripts', 'detect-stage.mjs');

function repo(files = {}) {
  const dir = makeTempDir('ds-');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}
const files = (r) => r.evidence.map((e) => e.file);

describe('detectStage', () => {
  it('an empty tree gives new', () => {
    const r = detectStage(repo());
    assert.equal(r.suggestion, 'new');
    assert.deepEqual(r.evidence, []);
  });
  it('a tree holding only a git folder gives new', () => {
    assert.equal(detectStage(repo({ '.git/HEAD': 'ref: x' })).suggestion, 'new');
  });
  it('a code-only tree gives established, naming a code file as evidence', () => {
    const r = detectStage(repo({ 'src/main.rs': 'fn main() {}', 'README.md': 'hi' }));
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['src/main.rs']);
  });
  it('deploy config gives ask naming the file', () => {
    const r = detectStage(repo({ 'src/a.py': 'x', 'fly.toml': 'app = "x"' }));
    assert.equal(r.suggestion, 'ask');
    assert.deepEqual(files(r), ['fly.toml']);
  });
  it('a migrations folder gives ask naming the folder', () => {
    const r = detectStage(repo({ 'src/a.py': 'x', 'db/migrations/001_init.sql': 'create' }));
    assert.equal(r.suggestion, 'ask');
    assert.deepEqual(files(r), ['db/migrations']);
  });
  it('a CI deploy job gives ask naming the workflow file', () => {
    const r = detectStage(repo({
      'src/a.py': 'x',
      '.github/workflows/ship.yml': 'jobs:\n  test:\n    runs-on: x\n  deploy:\n    runs-on: x\n',
    }));
    assert.equal(r.suggestion, 'ask');
    assert.deepEqual(files(r), ['.github/workflows/ship.yml']);
  });
  it('a CI file with no deploy job does not ask', () => {
    const r = detectStage(repo({ 'src/a.py': 'x', '.github/workflows/ci.yml': 'jobs:\n  test:\n    runs-on: x\n' }));
    assert.equal(r.suggestion, 'established');
  });
  it('an env file gives ask naming the file', () => {
    const r = detectStage(repo({ 'src/a.py': 'x', '.env': 'A=1' }));
    assert.equal(r.suggestion, 'ask');
    assert.deepEqual(files(r), ['.env']);
  });
  it('several signs are all listed, in path order', () => {
    const r = detectStage(repo({ '.env.production': 'A=1', 'Dockerfile': 'FROM x' }));
    assert.deepEqual(files(r), ['.env.production', 'Dockerfile']);
  });
  it('spawns no process and writes nothing: run with no spawn or write permission, it still detects', () => {
    const dir = repo({ 'src/a.py': 'x', 'Dockerfile': 'FROM x' });
    const snap = () => readdirSync(dir, { recursive: true }).sort().map((f) => `${f}:${statSync(join(dir, f)).mtimeMs}`);
    const before = snap();
    const code = `import { detectStage } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
      process.stdout.write(JSON.stringify(detectStage(${JSON.stringify(dir)})));`;
    const r = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dir}`, `--allow-fs-read=${SCRIPT}`,
      '--input-type=module', '-e', code], { encoding: 'utf8', cwd: tmpdir() });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.suggestion, 'ask');
    assert.deepEqual(out.evidence.map((e) => e.file), ['Dockerfile']);
    assert.deepEqual(snap(), before);
  });
});

// The kit's own installed files (what the installer writes), as repo-relative paths: every manifest
// destination, the instruction files, the skill folders and the state folder.
const KIT_MANIFEST_DIR = join(HERE, '..', 'kit', 'manifest.d');
function manifestDests(dir = KIT_MANIFEST_DIR) {
  const out = [];
  for (const f of readdirSync(dir)) {
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (line.trim() === '' || line.startsWith('#')) continue;
      out.push(line.split(':')[1]);
    }
  }
  return out;
}
function kitInstalled(extra = {}) {
  const block = '<!-- herdr-nakama:start -->\nkit\n<!-- herdr-nakama:end -->\n';
  const files = { 'AGENTS.md': block, 'CLAUDE.md': '@AGENTS.md\n', 'skills-lock.json': '{}',
    '.agents/skills/tdd/SKILL.md': 'x', '.claude/skills/tdd/SKILL.md': 'x', '.claude/settings.json': '{}',
    '.herdr-nakama/version': '1', '.herdr-nakama/manifest': manifestDests().map((d) => `h ${d}`).join('\n') };
  for (const d of manifestDests()) files[d] = 'x';
  return repo({ ...files, ...extra });
}

describe('detectStage: the kit\'s own installed files are noise', () => {
  it('an empty repo with the kit installed into it gives new', () => {
    const r = detectStage(kitInstalled());
    assert.equal(r.suggestion, 'new');
    assert.deepEqual(r.evidence, []);
  });
  it('the kit installed beside the usual noise still gives new', () => {
    assert.equal(detectStage(kitInstalled({ 'README.md': 'hi', LICENSE: 'x', '.gitignore': 'x' })).suggestion, 'new');
  });
  it('a CLAUDE.md that is only the installer\'s @AGENTS.md pointer is the kit\'s, not code', () => {
    const marked = '<!-- herdr-nakama:start -->\nkit\n<!-- herdr-nakama:end -->\n';
    const r = detectStage(repo({ 'AGENTS.md': marked, 'CLAUDE.md': '@AGENTS.md\n' }));
    assert.equal(r.suggestion, 'new');
    assert.deepEqual(r.evidence, []);
  });
  it('a pointer to a file the installer did not merge is the repo\'s own, not the kit\'s', () => {
    const a = detectStage(repo({ 'notes.md': '@guide.md\n' }));
    assert.equal(a.suggestion, 'established');
    assert.deepEqual(files(a), ['notes.md']);
    const b = detectStage(repo({ 'CLAUDE.md': '@docs/rules.md\n' }));
    assert.equal(b.suggestion, 'established');
    assert.deepEqual(files(b), ['CLAUDE.md']);
  });
  it('a pointer with no merged instruction file to point at is the repo\'s own', () => {
    assert.equal(detectStage(repo({ 'CLAUDE.md': '@AGENTS.md\n' })).suggestion, 'established');
  });
  it('an AGENTS.md with the user\'s own prose beside the installer block is still the repo\'s own', () => {
    const r = detectStage(repo({ 'AGENTS.md': '# Mine\nUse tabs.\n<!-- herdr-nakama:start -->\nkit\n<!-- herdr-nakama:end -->\n' }));
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['AGENTS.md']);
  });
  it('a CLAUDE.md with real content beside the pointer still counts as code', () => {
    const r = detectStage(repo({ 'CLAUDE.md': ['# My rules', 'Use tabs.', '@AGENTS.md', ''].join('\n') }));
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['CLAUDE.md']);
  });
  it('the repo\'s own code beside the kit\'s files is still established, naming the code', () => {
    const r = detectStage(kitInstalled({ 'src/main.rs': 'fn main() {}' }));
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['src/main.rs']);
  });
  it('the repo\'s own file in a folder the kit also writes into is still code', () => {
    const r = detectStage(kitInstalled({ 'docs/guide.md': 'mine' }));
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['docs/guide.md']);
  });
  it('the kit\'s files with a CI deploy job or an env file are still judged by those signs', () => {
    const ci = detectStage(kitInstalled({ '.github/workflows/ship.yml': 'jobs:\n  deploy:\n    runs-on: x\n' }));
    assert.equal(ci.suggestion, 'ask');
    assert.deepEqual(files(ci), ['.github/workflows/ship.yml']);
    const env = detectStage(kitInstalled({ '.env': 'A=1' }));
    assert.equal(env.suggestion, 'ask');
    assert.deepEqual(files(env), ['.env']);
  });
  it('a destination added to a manifest is ignored, with no second list to update', () => {
    const manifests = repo({ '10-x.manifest': '# new\nsome/src.txt:tools/new-thing.txt\nt.md:docs/x.md:unless=docs/x.md\n' });
    const dir = repo({ 'tools/new-thing.txt': 'x', 'docs/x.md': 'x' });
    assert.equal(detectStage(dir, { manifestDir: manifests }).suggestion, 'new');
    assert.equal(detectStage(dir, { manifestDir: join(manifests, 'none') }).suggestion, 'established');
  });
  it('an installed repo with no kit folder beside the detector reads the installer\'s own record', () => {
    const none = join(repo(), 'none');
    const dir = repo({ 'scripts/a.mjs': 'x', '.herdr-nakama/manifest': 'abc123 scripts/a.mjs\n' });
    assert.equal(detectStage(dir, { manifestDir: none }).suggestion, 'new');
    assert.equal(detectStage(repo({ 'scripts/a.mjs': 'x' }), { manifestDir: none }).suggestion, 'established');
  });
});

function gitRepo(files = {}, { exclude = '', commit = false } = {}) {
  const dir = repo(files);
  const init = spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  if (exclude) {
    mkdirSync(join(dir, '.git', 'info'), { recursive: true });
    writeFileSync(join(dir, '.git', 'info', 'exclude'), exclude);
  }
  if (commit) {
    spawnSync('git', ['add', '-A'], { cwd: dir });
    const c = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir, encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
  }
  return dir;
}

describe('detectStage: files Git ignores', () => {
  it('a repo whose only code is in an excluded folder (.git/info/exclude) gives new', () => {
    const dir = gitRepo({ 'scratch/notes.js': 'x' }, { exclude: 'scratch/\n', commit: true });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'new');
    assert.deepEqual(r.evidence, []);
  });

  it('a repo whose only code is in a .gitignore folder gives new', () => {
    const dir = gitRepo({ '.gitignore': 'build/\n', 'build/out.js': 'x' }, { commit: true });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'new');
    assert.deepEqual(r.evidence, []);
  });

  it('ignored code sorting before real code is skipped so the real code is named', () => {
    const dir = gitRepo({ '.gitignore': 'a-ignored/\n', 'a-ignored/gen.js': 'x', 'src/main.js': 'x' }, { commit: true });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['src/main.js']);
  });

  it('ignored file names with spaces are filtered out and give new', () => {
    const dir = gitRepo({
      '.gitignore': 'my scratch/\n',
      'my scratch/some file.js': 'x',
      'my scratch/it\'s "quoted".js': 'x',
    }, { commit: true });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'new');
    assert.deepEqual(r.evidence, []);
  });

  it('a git repo with no commits yet still filters ignored code and gives new', () => {
    const dir = gitRepo({ '.gitignore': 'tmp/\n', 'tmp/scratch.js': 'x' }, { exclude: 'local/\n', commit: false });
    mkdirSync(join(dir, 'local'), { recursive: true });
    writeFileSync(join(dir, 'local', 'x.js'), 'x');
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'new');
    assert.deepEqual(r.evidence, []);
  });

  it('multiple candidate code files make one read-only git ls-files call and write nothing', () => {
    const dir = gitRepo({ '.gitignore': 'ignored/\n', 'ignored/a.js': 'x', 'ignored/b.js': 'x', 'src/c.js': 'x' });
    const bin = mkdtempSync(join(tmpdir(), 'ds-bin-'));
    const log = join(bin, 'calls.log');
    const shim = join(bin, 'git');
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(realGit)} "$@"\n`);
    chmodSync(shim, 0o755);
    const snap = () => readdirSync(dir, { recursive: true }).sort().map((f) => `${f}:${statSync(join(dir, f)).mtimeMs}`);
    try {
      const before = snap();
      const code = `import { detectStage } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
        process.stdout.write(JSON.stringify(detectStage(${JSON.stringify(dir)})));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.suggestion, 'established');
      assert.deepEqual(out.evidence.map((e) => e.file), ['src/c.js']);
      const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
      assert.equal(calls.length, 1, `expected 1 git call, got ${calls.length}: ${calls.join(' | ')}`);
      assert.match(calls[0], /ls-files/);
      assert.match(calls[0], /--others/);
      assert.match(calls[0], /--ignored/);
      assert.match(calls[0], /--exclude-standard/);
      assert.match(calls[0], /core\.fsmonitor=false/);
      assert.match(calls[0], /--no-optional-locks/);
      assert.match(calls[0], /:\(glob,exclude\)\*\*\/node_modules\/\*\*/);
      assert.deepEqual(snap(), before);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('a hanging git call times out and preserves established', () => {
    const dir = gitRepo({ '.gitignore': 'scratch/\n', 'scratch/a.js': 'x' });
    const bin = mkdtempSync(join(tmpdir(), 'ds-hang-'));
    const marker = join(bin, 'ran');
    const shim = join(bin, 'git');
    writeFileSync(shim, `#!/bin/sh\nprintf 'ran\\n' > ${JSON.stringify(marker)}\nexec sleep 5\n`);
    chmodSync(shim, 0o755);
    try {
      const code = `import { detectStage } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
        process.stdout.write(JSON.stringify(detectStage(${JSON.stringify(dir)})));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 3000,
        killSignal: 'SIGKILL',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.ifError(r.error);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(existsSync(marker), true, 'expected fake git shim to run before timing out');
      const out = JSON.parse(r.stdout);
      assert.equal(out.suggestion, 'established');
      assert.deepEqual(out.evidence.map((e) => e.file), ['scratch/a.js']);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('caller GIT_* variables do not redirect detection to another repository', () => {
    const repoA = gitRepo({ 'scratch/a.js': 'x' }, { exclude: 'scratch/\n', commit: false });
    const repoB = gitRepo({ 'scratch/a.js': 'x' }, { commit: false });
    const bin = mkdtempSync(join(tmpdir(), 'ds-env-'));
    const envLog = join(bin, 'git-env.log');
    const shim = join(bin, 'git');
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(shim, `#!/bin/sh\nenv | grep '^GIT_' >> ${JSON.stringify(envLog)} || true\nexec ${JSON.stringify(realGit)} "$@"\n`);
    chmodSync(shim, 0o755);
    const gitVarsFor = (target) => ({
      GIT_DIR: join(target, '.git'),
      GIT_COMMON_DIR: join(target, '.git'),
      GIT_WORK_TREE: target,
      GIT_INDEX_FILE: join(target, '.git', 'index'),
    });
    const runDetect = (target, other) => {
      const code = `import { detectStage } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
        process.stdout.write(JSON.stringify(detectStage(${JSON.stringify(target)})));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 3000,
        killSignal: 'SIGKILL',
        env: { ...process.env, ...gitVarsFor(other), PATH: `${bin}:${process.env.PATH}` },
      });
      assert.ifError(r.error);
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    try {
      const a = runDetect(repoA, repoB);
      assert.equal(a.suggestion, 'new');
      assert.deepEqual(a.evidence, []);
      const b = runDetect(repoB, repoA);
      assert.equal(b.suggestion, 'established');
      assert.deepEqual(b.evidence.map((e) => e.file), ['scratch/a.js']);
      const leaked = existsSync(envLog) ? readFileSync(envLog, 'utf8').trim() : '';
      assert.equal(leaked, '', `git saw leaked GIT_* vars:\n${leaked}`);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('guard: a tracked file inside an ignored folder still counts as code and gives established', () => {
    const dir = gitRepo({ '.gitignore': 'scratch/\n', 'scratch/a-untracked.js': 'x', 'scratch/tracked.js': 'x' });
    spawnSync('git', ['add', '-f', 'scratch/tracked.js'], { cwd: dir });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['scratch/tracked.js']);
  });

  it('guard: a noise-only repo makes no git call', () => {
    const dir = gitRepo({ 'README.md': 'hi' });
    const bin = mkdtempSync(join(tmpdir(), 'ds-nocall-'));
    const log = join(bin, 'calls.log');
    const shim = join(bin, 'git');
    writeFileSync(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexit 1\n`);
    chmodSync(shim, 0o755);
    try {
      const code = `import { detectStage } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
        process.stdout.write(JSON.stringify(detectStage(${JSON.stringify(dir)})));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.suggestion, 'new');
      assert.deepEqual(out.evidence, []);
      const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
      assert.equal(calls.length, 0, `expected 0 git calls, got ${calls.length}: ${calls.join(' | ')}`);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('guard: an ignored .env file still gives ask', () => {
    const dir = gitRepo({ '.gitignore': '.env\nscratch/\n', '.env': 'A=1', 'scratch/a.js': 'x' }, { commit: true });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'ask');
    assert.deepEqual(files(r), ['.env']);
  });

  it('guard: an ignored deploy config, migration dir or CI deploy job still gives ask', () => {
    const dir = gitRepo({
      '.gitignore': 'Dockerfile\ndb/migrations/\n.github/workflows/ship.yml\n',
      'Dockerfile': 'FROM x',
      'db/migrations/001.sql': 'create',
      '.github/workflows/ship.yml': 'jobs:\n  deploy:\n    runs-on: x\n',
    }, { commit: true });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'ask');
    assert.deepEqual(files(r), ['.github/workflows/ship.yml', 'Dockerfile', 'db/migrations']);
  });

  it('a negated ignore rule still counts as code and gives established', () => {
    const dir = gitRepo({ '.gitignore': '*.log\n!keep.log\n', 'keep.log': 'x', 'drop.log': 'x' }, { commit: true });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['keep.log']);
  });

  it('guard: a tracked file matching .gitignore still counts as code and gives established', () => {
    const dir = gitRepo({ '.gitignore': 'tracked.tmp\n', 'tracked.tmp': 'x' });
    spawnSync('git', ['add', '-f', 'tracked.tmp'], { cwd: dir });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['tracked.tmp']);
  });

  it('guard: not a git repo still gives established even with a .gitignore file', () => {
    const dir = repo({ '.gitignore': 'src/\n', 'src/main.js': 'x' });
    const r = detectStage(dir);
    assert.equal(r.suggestion, 'established');
    assert.deepEqual(files(r), ['src/main.js']);
  });

  it('guard: missing git on PATH preserves established without throwing', () => {
    const dir = gitRepo({ '.gitignore': 'src/\n', 'src/main.js': 'x' });
    const emptyBin = mkdtempSync(join(tmpdir(), 'ds-empty-'));
    try {
      const code = `import { detectStage } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
        process.stdout.write(JSON.stringify(detectStage(${JSON.stringify(dir)})));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        encoding: 'utf8',
        env: { PATH: emptyBin },
      });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.suggestion, 'established');
      assert.deepEqual(out.evidence.map((e) => e.file), ['src/main.js']);
    } finally {
      rmSync(emptyBin, { recursive: true, force: true });
    }
  });

  it('guard: child-process denial under --permission on a code-only repo preserves established', () => {
    const dir = gitRepo({ '.gitignore': 'src/\n', 'src/main.js': 'x' });
    const code = `import { detectStage } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
      process.stdout.write(JSON.stringify(detectStage(${JSON.stringify(dir)})));`;
    const r = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dir}`, `--allow-fs-read=${SCRIPT}`,
      '--input-type=module', '-e', code], { encoding: 'utf8', cwd: tmpdir() });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.suggestion, 'established');
    assert.deepEqual(out.evidence.map((e) => e.file), ['src/main.js']);
  });

  it('guard: core.fsmonitor is not executed when checking ignored files', () => {
    const dir = gitRepo({ '.gitignore': 'scratch/\n', 'scratch/a.js': 'x' });
    const marker = join(dir, 'fsmonitor-ran');
    const hook = join(dir, 'hook.sh');
    writeFileSync(hook, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\n`);
    chmodSync(hook, 0o755);
    spawnSync('git', ['config', 'core.fsmonitor', hook], { cwd: dir });
    const r = detectStage(dir);
    assert.equal(existsSync(marker), false, 'core.fsmonitor must not run');
    assert.ok(r.suggestion === 'new' || r.suggestion === 'established');
  });
});

describe('resolveStage', () => {
  it('an ask with no answer is established with the live guards offered', () => {
    assert.deepEqual(resolveStage('ask', 'none'), { stage: 'established', offerLiveGuards: true });
    assert.deepEqual(resolveStage('ask', undefined), { stage: 'established', offerLiveGuards: true });
  });
  it('an ask is live only on an explicit yes', () => {
    assert.deepEqual(resolveStage('ask', 'live'), { stage: 'live', offerLiveGuards: false });
  });
  it('an explicit no is established without the offer', () => {
    assert.deepEqual(resolveStage('ask', 'not live'), { stage: 'established', offerLiveGuards: false });
  });
  it('new and established stand as suggested, with no offer', () => {
    assert.deepEqual(resolveStage('new', 'none'), { stage: 'new', offerLiveGuards: false });
    assert.deepEqual(resolveStage('established', 'none'), { stage: 'established', offerLiveGuards: false });
  });
  it('an unknown suggestion or answer is refused', () => {
    assert.throws(() => resolveStage('maybe', 'none'));
    assert.throws(() => resolveStage('ask', 'yes please'));
  });
});
