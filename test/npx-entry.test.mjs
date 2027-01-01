import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO_ROOT, createFakeBin, createScratchRepo } from './helpers/scratch-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

const ENTRY = 'bin/herdr-nakama.mjs';

function listFiles(root, rel = '') {
  const out = [];
  for (const name of readdirSync(rel ? join(root, rel) : root).sort()) {
    if (!rel && name === '.git') continue;
    const childRel = rel ? `${rel}/${name}` : name;
    if (statSync(join(root, childRel)).isDirectory()) out.push(...listFiles(root, childRel));
    else out.push(childRel);
  }
  return out;
}

// Runs the entry the way npx does: node on the bin file, cwd set to the repo to install into.
function runEntry(checkout, cwd, args = []) {
  const fakeBin = createFakeBin(['git', 'node', 'herdr']);
  try {
    const r = spawnSync(process.execPath, [join(checkout, ENTRY), '--skip-skills', ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${fakeBin.binDir}:${dirOfBash()}` },
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  } finally {
    fakeBin.cleanup();
  }
}

it('--help and -h print usage through the entry and exit 0 (v1 183)', (t) => {
  const dir = createScratchRepo({ git: false });
  t.after(dir.cleanup);
  for (const flag of ['--help', '-h']) {
    const r = spawnSync(process.execPath, [join(REPO_ROOT, ENTRY), flag], { cwd: dir.dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Usage: npx herdr-nakama /);
  }
  assert.deepEqual(readdirSync(dir.dir), []);
});

function dirOfBash() {
  const r = spawnSync('which', ['bash'], { encoding: 'utf8' });
  return r.stdout.trim().replace(/\/bash$/, '');
}

function runInstallSh(cwd, args = [], skills = ['--skip-skills']) {
  const fakeBin = createFakeBin(['git', 'node', 'herdr']);
  try {
    const r = spawnSync('bash', [join(REPO_ROOT, 'install.sh'), ...skills, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${fakeBin.binDir}:${dirOfBash()}` },
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  } finally {
    fakeBin.cleanup();
  }
}

// The last non-empty line a real install prints, read from a real run of install.sh in a scratch repo.
// Quickstart's command takes no --skip-skills, so neither does this run.
function installerLastLine() {
  const repo = createScratchRepo();
  try {
    const r = runInstallSh(repo.dir, [], []);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const lines = r.stdout.split('\n').filter((l) => l.trim() !== '');
    return lines.at(-1);
  } finally {
    repo.cleanup();
  }
}

describe('npx entry (v1 72)', () => {
  it('package.json keeps its scripts and one bin entry', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.type, 'module');
    assert.ok(pkg.scripts.test && pkg.scripts['hooks:install']);
    assert.deepEqual(pkg.bin, { 'herdr-nakama': ENTRY });
  });

  it('installs the same files as install.sh run from the same repo', () => {
    const viaEntry = createScratchRepo();
    const viaScript = createScratchRepo();
    try {
      const a = runEntry(REPO_ROOT, viaEntry.dir);
      const b = runInstallSh(viaScript.dir);
      assert.equal(a.status, 0, a.stderr);
      assert.equal(b.status, 0, b.stderr);
      const filesA = listFiles(viaEntry.dir);
      assert.ok(filesA.length > 20);
      assert.deepEqual(filesA, listFiles(viaScript.dir));
    } finally {
      viaEntry.cleanup();
      viaScript.cleanup();
    }
  });

  it('passes --dry-run through and writes nothing', () => {
    const repo = createScratchRepo();
    try {
      const r = runEntry(REPO_ROOT, repo.dir, ['--dry-run']);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /create /);
      assert.deepEqual(listFiles(repo.dir), []);
    } finally {
      repo.cleanup();
    }
  });

  it('passes a target folder through', () => {
    const cwd = createScratchRepo({ git: false });
    const target = createScratchRepo();
    try {
      const r = runEntry(REPO_ROOT, cwd.dir, [target.dir]);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(listFiles(target.dir).includes('.nakama.conf'));
      assert.deepEqual(listFiles(cwd.dir), []);
    } finally {
      cwd.cleanup();
      target.cleanup();
    }
  });

  it('exits nonzero when the folder is not a git repository', () => {
    const plain = createScratchRepo({ git: false });
    try {
      const r = runEntry(REPO_ROOT, plain.dir);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /not inside a git repo/);
    } finally {
      plain.cleanup();
    }
  });

  it('works through a symlinked checkout and through a copy', () => {
    const holder = mkdtempSync(join(tmpdir(), 'nakama-npx-'));
    const link = join(holder, 'linked');
    const copy = join(holder, 'copied');
    const viaLink = createScratchRepo();
    const viaCopy = createScratchRepo();
    try {
      symlinkSync(REPO_ROOT, link);
      cpSync(REPO_ROOT, copy, {
        recursive: true,
        filter: (src) => !/\/(\.git|private|node_modules)$/.test(src),
      });
      const a = runEntry(link, viaLink.dir);
      const b = runEntry(copy, viaCopy.dir);
      assert.equal(a.status, 0, a.stderr);
      assert.equal(b.status, 0, b.stderr);
      const expected = createScratchRepo();
      try {
        runInstallSh(expected.dir);
        assert.deepEqual(listFiles(viaLink.dir), listFiles(expected.dir));
        assert.deepEqual(listFiles(viaCopy.dir), listFiles(expected.dir));
      } finally {
        expected.cleanup();
      }
    } finally {
      rmSync(holder, { recursive: true, force: true });
      viaLink.cleanup();
      viaCopy.cleanup();
    }
  });

  it('holds no home path, host name or personal data in its source', () => {
    const src = readFileSync(join(REPO_ROOT, ENTRY), 'utf8');
    assert.doesNotMatch(src, /\/home\/|\/Users\/|@[a-z0-9-]+\.[a-z]{2,}/i);
    assert.ok(realpathSync(REPO_ROOT));
  });
});

// What npm would put in the tarball. A private npm cache keeps the machine's own out of it.
function packedFiles(root) {
  const cache = mkdtempSync(join(tmpdir(), 'nakama-npm-cache-'));
  try {
    const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts', '--cache', cache], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    // npm 11 prints a list; npm 12 prints an object keyed by package name.
    const [pack] = Object.values(out);
    return pack.files.map((f) => f.path).sort();
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

describe('npm package (v1 145)', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const packed = packedFiles(REPO_ROOT);

  it('can be published, with a version equal to VERSION', () => {
    assert.equal(pkg.private, undefined);
    assert.equal(pkg.version, readFileSync(join(REPO_ROOT, 'VERSION'), 'utf8').trim());
    assert.equal(pkg.license, 'MIT');
    assert.match(pkg.engines.node, /^>=\d+\.\d+\.\d+$/);
    assert.equal(pkg.repository, undefined);
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.scripts.prepare, undefined);
  });

  it('packs nothing under docs/ or test/, and none of the repo notes', () => {
    const stray = packed.filter((f) => /^(docs|test|private|\.[^/]*)(\/|$)|^(AGENTS|CLAUDE|GLOSSARY)\.md$/.test(f));
    assert.deepEqual(stray, []);
  });

  it('holds the attributes file that keeps the hook runnable (v1 264)', () => {
    assert.ok(packed.includes('kit/scripts/hooks/.gitattributes'));
  });

  // The packed files alone, installed the way the entry does it. A file the
  // installer copies, imports or reads and the list leaves out fails here.
  it('holds every file the installer needs', () => {
    const unpacked = mkdtempSync(join(tmpdir(), 'nakama-packed-'));
    const viaPacked = createScratchRepo();
    const viaCheckout = createScratchRepo();
    try {
      for (const f of packed) cpSync(join(REPO_ROOT, f), join(unpacked, f));
      const a = runEntry(unpacked, viaPacked.dir);
      const b = runInstallSh(viaCheckout.dir);
      assert.equal(a.status, 0, a.stderr);
      assert.equal(b.status, 0, b.stderr);
      assert.deepEqual(listFiles(viaPacked.dir), listFiles(viaCheckout.dir));
      // --skip-skills leaves the kit skills out of the run, so name them here.
      const skills = listFiles(join(REPO_ROOT, 'kit/skills')).map((f) => `kit/skills/${f}`);
      assert.ok(skills.length > 0);
      for (const f of [...skills, 'VERSION', 'install.sh']) assert.ok(packed.includes(f), `not packed: ${f}`);
    } finally {
      rmSync(unpacked, { recursive: true, force: true });
      viaPacked.cleanup();
      viaCheckout.cleanup();
    }
  });
});

describe('README Quickstart (v1 72)', () => {
  const readme = readPlainReadme(REPO_ROOT);
  const INSTALLER_LAST_LINE = installerLastLine();
  const at = (needle) => {
    const i = readme.indexOf(needle);
    assert.notEqual(i, -1, `README is missing: ${needle}`);
    return i;
  };

  it('has a numbered Quickstart of three steps before the options and the file guide', () => {
    const quick = at('## Quickstart');
    const s1 = at('1. ');
    assert.ok(s1 > 0);
    const step1 = readme.indexOf('npx ', quick);
    const step2 = at(`2. ${INSTALLER_LAST_LINE}`);
    const step3 = readme.indexOf('3. ', step2);
    // Quickstart names --skip-skills itself, so look for the option in the reference.
    const reference = at('## Install reference');
    const options = readme.indexOf('--skip-skills', reference);
    assert.notEqual(options, -1, 'Install reference is missing --skip-skills');
    const guide = at('## What gets installed');
    assert.ok(quick < step1 && step1 < step2 && step2 < step3);
    assert.ok(step3 < reference && step3 < guide);
  });

  it('step 1 is npx herdr-nakama, with the version-pinned form', () => {
    const quick = readme.slice(readme.indexOf('## Quickstart'), readme.indexOf('## Install reference'));
    const step1 = quick.slice(quick.indexOf('\n1. '), quick.indexOf('\n2. '));
    const version = readFileSync(join(REPO_ROOT, 'VERSION'), 'utf8').trim();
    assert.match(step1, /^ *npx herdr-nakama$/m);
    assert.ok(step1.includes(`npx herdr-nakama@${version}`), 'README is missing the pinned form');
    assert.doesNotMatch(step1, /path-to-this-checkout/);
    assert.match(readme, /^npx <path-to-this-checkout>$/m);
  });

  it('no longer says there is no publish step, or names the github: form', () => {
    assert.doesNotMatch(readme, /no npm publish step|npx github:/i);
  });

  it('step 2 matches the installer last line exactly, and requirements fit one line', () => {
    assert.ok(readme.split('\n').some((l) => l.replace(/^2\.\s+/, '') === INSTALLER_LAST_LINE && /^2\./.test(l)));
    assert.match(readme, /^Requirements: .*git.*Node.*Herdr(\]\(https:\/\/herdr\.dev\))? \(`herdr` on PATH/m);
  });
});
