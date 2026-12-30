import { describe, it } from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { makeTempRoot } from './helpers/temp.mjs';
import { REPO_ROOT, SOURCE_INDEX as sourceIndex } from './helpers/scratch-repo.mjs';
import { linksThatDoNotShip, pngProblems, shipStatus } from '../scripts/export-public.mjs';

// The scratch helper clears GIT_* on import and saves the candidate index first.
// Keep both hook variables out of fixture Git and exporter processes.
delete process.env.NAKAMA_SOURCE_INDEX;
delete process.env.NAKAMA_COMMIT_INDEX;

const SCRIPT = join(REPO_ROOT, 'scripts/export-public.mjs');
const NAME = 'Example Author';
// Joined at run time, so the personal-data check does not read it as an address.
const EMAIL = ['0+example-author', 'users.noreply.github.com'].join('@');
const pair = ':'.repeat(2);
const LOCAL_LIST = '.personal-data-local.txt';
const LOCAL_WORD = 'MadeUpCodename';
const PATTERNS = 'scripts/personal-data-patterns.txt';
const REAL_GIT = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();

// The commit hook exports GIT_DIR and friends; a fixture must not inherit them.
// Nor may it read the machine's own git settings. The script drops GIT_* variables,
// and git 2.25 has no GIT_CONFIG_GLOBAL, so the home folder is what is swapped.
const HOME = makeTempRoot('nakama-export-home-');
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  HOME, XDG_CONFIG_HOME: join(HOME, '.config'),
};

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function put(root, files, mode) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content, { mode });
  }
}

// Without the last two settings (the second is for older git) a commit starts maintenance in the
// background, whose lock file comes and goes under .git while `snapshot` reads it.
function commitStaged(root, ...args) {
  git(root, '-c', 'user.name=Private Person', '-c', 'user.email=private@example.com', '-c', 'commit.gpgSign=false',
    '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', 'commit', '-q', '--no-verify', ...args);
}

function commit(root, message) {
  git(root, 'add', '-A');
  commitStaged(root, '-m', message);
}

function uncommittedFixture() {
  const src = makeTempRoot('nakama-export-');
  const target = join(src, '..', 'public');
  git(src, 'init', '-q');
  put(src, {
    '.gitignore': `${LOCAL_LIST}\n`,
    [LOCAL_LIST]: `# made up\n${LOCAL_WORD}\n`,
    VERSION: '0.1.0\n',
    [PATTERNS]: readFileSync(join(REPO_ROOT, PATTERNS), 'utf8'),
  });
  return { src, target };
}

// A private repo with two commits, a local list, and an empty target beside it.
function fixture() {
  const { src, target } = uncommittedFixture();
  put(src, {
    '.nakama.conf': 'check_command=npm test\n',
    'README.md': '# Kit\n\nSee [the doc](docs/agents/a.md#top), [scripts](scripts/) and [out](https://example.com/docs/plans/x.md).\n',
    'docs/agents/a.md': 'See [the readme](../../README.md).\n',
    'docs/plans/v1/spec.md': `${LOCAL_WORD} is planned here.\n`,
    'docs/notes/n.md': 'note\n',
  });
  put(src, { 'scripts/run.sh': '#!/bin/sh\n' }, 0o755);
  commit(src, 'first');
  put(src, { 'kit/b.txt': 'b\n' });
  commit(src, 'second');
  return { src, target };
}

function run({ src, target }, { commit: ref = 'HEAD', name = NAME, email = EMAIL, extra = [], env = ENV, script = SCRIPT } = {}) {
  return spawnSync(process.execPath, [script, ref, target, '--name', name, '--email', email, ...extra],
    { cwd: src, encoding: 'utf8', env });
}

function ok(f, options) {
  const r = run(f, options);
  assert.equal(r.status, 0, r.stderr);
  return r;
}

// Every path under a folder with its bytes, .git included.
function snapshot(dir) {
  if (!existsSync(dir)) return null;
  if (!statSync(dir).isDirectory()) return [['.', readFileSync(dir).toString('base64')]];
  return readdirSync(dir, { recursive: true }).sort().map((p) => {
    const s = statSync(join(dir, p));
    return [p, s.isFile() ? readFileSync(join(dir, p)).toString('base64') : 'dir'];
  });
}

const record = (f) => {
  const file = join(f.src, '.git/nakama-exports');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
};

function refused(f, pattern, options) {
  const before = snapshot(f.target);
  const recorded = record(f);
  const r = run(f, options);
  assert.equal(r.status, 1, `expected a refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, pattern);
  assert.deepEqual(snapshot(f.target), before);
  assert.equal(record(f), recorded);
  return r;
}

describe('export-public: first release into a new folder (v1 462)', () => {
  function freshFixture() {
    const f = fixture();
    return f;
  }

  function withGitShim(body) {
    const bin = makeTempRoot('nakama-export-shim-');
    const shim = join(bin, 'git');
    writeFileSync(shim, `#!/bin/sh\n${body}\nexec "${REAL_GIT}" "$@"\n`, { mode: 0o755 });
    return { ...ENV, PATH: `${bin}${delimiter}${ENV.PATH}` };
  }

  it('refuses an existing empty folder before changing anything', () => {
    const f = fixture();
    mkdirSync(f.target);
    assert.deepEqual(readdirSync(f.target), []);
    refused(f, /already exists/i);
  });

  it('refuses an existing earlier export without changing it or the record', () => {
    const f = freshFixture();
    ok(f);
    refused(f, /already exists/i);
  });

  it('refuses a symlink ancestor before changing anything', () => {
    const f = freshFixture();
    const alias = join(dirname(f.target), 'parent-alias');
    symlinkSync(dirname(f.target), alias);
    const r = run({ src: f.src, target: join(alias, 'public-via-link') });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /symlink/i);
    assert.equal(existsSync(join(dirname(f.target), 'public-via-link')), false);
    assert.equal(record(f), null);
  });

  it('preserves a leaf created by another writer before exclusive mkdir and leaves the record untouched', () => {
    const f = freshFixture();
    const env = withGitShim(`
for arg in "$@"; do
  if [ "$arg" = "index-pack" ]; then
    "${REAL_GIT}" "$@"
    status=$?
    mkdir -p "${f.target}"
    printf 'other-writer\\n' > "${join(f.target, 'keep.txt')}"
    exit $status
  fi
done
`);
    const r = run(f, { env });
    assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /already exists|EEXIST/i);
    assert.equal(readFileSync(join(f.target, 'keep.txt'), 'utf8'), 'other-writer\n');
    assert.equal(record(f), null);
  });

  it('validates the pack privately before creating the target or writing the record', () => {
    const f = freshFixture();
    const env = withGitShim(`
for arg in "$@"; do
  if [ "$arg" = "pack-objects" ]; then
    printf 'PACK\\0\\0\\0\\2\\0\\0\\0\\1bad'
    exit 0
  fi
done
`);
    const r = run(f, { env });
    assert.notEqual(r.status, 0);
    assert.equal(existsSync(f.target), false);
    assert.equal(record(f), null);
  });

  it('quotes a separate source Git directory with special characters in alternates', () => {
    const base = makeTempRoot('nakama-export-alt-');
    const src = join(base, 'src');
    const target = join(base, 'public');
    const oddGit = join(base, 'git-"back\\slash\nend ');
    git(base, 'init', '-q', '--separate-git-dir', oddGit, src);
    put(src, {
      '.gitignore': `${LOCAL_LIST}\n`,
      [LOCAL_LIST]: `${LOCAL_WORD}\n`,
      VERSION: '0.1.0\n',
      [PATTERNS]: readFileSync(join(REPO_ROOT, PATTERNS), 'utf8'),
      'README.md': '# Kit\n',
    });
    commit(src, 'first');
    const r = ok({ src, target });
    assert.match(r.stdout, new RegExp(target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(git(target, 'rev-list', '--count', 'HEAD'), '1');
    assert.equal(git(target, 'rev-parse', '--symbolic-full-name', 'HEAD'), 'refs/heads/main');
    assert.equal(git(target, 'remote'), '');
  });

  it('states new-folder-only, stable parents and private Git administration requirements in help', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8', env: ENV });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /does not exist yet|new folder/i);
    assert.match(r.stdout, /parents/i);
    assert.match(r.stdout, /private Git administration/i);
    assert.doesNotMatch(r.stdout, /hard reset/i);
    assert.match(r.stdout, /earlier export is refused/i);
    assert.match(r.stdout, /physical path/i);
    assert.match(r.stdout, /close editors/i);
    assert.match(r.stdout, /pause other writers/i);
  });
});

describe('export-public: the fixtures', () => {
  it('a fixture commit starts no background maintenance, which could change .git under a snapshot', () => {
    const f = fixture();
    // Older git starts `gc --auto` after every commit, whatever is set, and gc then reads the setting.
    // So make housekeeping due (two packs, a limit of one) and look for its first step.
    git(f.src, 'repack', '-q');
    commitStaged(f.src, '--allow-empty', '-m', 'packed');
    git(f.src, 'repack', '-q');
    git(f.src, 'config', 'gc.autoPackLimit', '1');
    const trace = join(f.src, '..', 'trace.log');
    ENV.GIT_TRACE = trace;
    try {
      commitStaged(f.src, '--allow-empty', '-m', 'traced');
    } finally {
      delete ENV.GIT_TRACE;
    }
    const text = readFileSync(trace, 'utf8');
    assert.match(text, /built-in: git commit/);
    assert.doesNotMatch(text, /maintenance run|pack-refs/);
  });
});

describe('export-public: private pages in any case (v1 475)', () => {
  // One spelling per repo, so Git records the same paths on either kind of disk.
  for (const page of ['docs/agents/Whole-Picture.md', 'Docs/Agents/whole-picture.md', 'docs/agents/whole-picture.md']) {
    it(`excludes ${page} and its contents`, () => {
      const f = uncommittedFixture();
      const note = 'PrivateReviewNote475';
      put(f.src, { [page]: note });
      commit(f.src, 'review notes');
      ok(f);
      const paths = git(f.target, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
      const leaks = paths.filter((path) => git(f.target, 'show', `HEAD:${path}`).includes(note));
      assert.deepEqual({ pagePresent: paths.includes(page), leaks }, { pagePresent: false, leaks: [] });
    });
  }

  for (const link of ['docs/agents/Whole-Picture.md', 'Docs/Agents/whole-picture.md']) {
    it(`refuses a README link to ${link}`, () => {
      const f = uncommittedFixture();
      put(f.src, { 'docs/agents/whole-picture.md': 'notes\n', 'README.md': `[notes](${link})\n` });
      commit(f.src, 'link to notes');
      refused(f, /README\.md:1: links to .*whole-picture\.md, which does not ship/i);
    });
  }

  it('ships a similarly named sibling and accepts its link', () => {
    const f = uncommittedFixture();
    const sibling = 'docs/agents/Whole-Picture-guide.md';
    put(f.src, { [sibling]: 'guide\n', 'README.md': `[guide](${sibling})\n` });
    commit(f.src, 'public guide');
    ok(f);
    assert.equal(git(f.target, 'show', `HEAD:${sibling}`), 'guide');
  });

  it('still requires exact case for public directories', () => {
    const f = uncommittedFixture();
    put(f.src, { 'Docs/Agents/guide.md': 'guide\n' });
    commit(f.src, 'unlisted guide');
    refused(f, /Docs\/Agents\/guide\.md: on neither list/);
  });
});

// Inject changes around real Git calls. Keep the trace outside both the
// export target and TMPDIR so even misplaced scratch cleanup is observable.
function probeExport(f, code, temp = join(f.src, '../scratch')) {
  mkdirSync(temp, { recursive: true });
  const preload = join(f.src, '../probe.cjs');
  const trace = join(f.src, '../trace');
  writeFileSync(preload, `
    const fs = require('node:fs'), cp = require('node:child_process');
    const { join } = require('node:path');
    const { TARGET: target, TRACE: trace, RECORD: record, TMPDIR: temp } = process.env;
    const mark = text => fs.appendFileSync(trace, text + '\\n');
    const { mkdtempSync: create, rmSync: remove } = fs;
    const spawn = cp.spawnSync;
    const after = (step, act) => {
      cp.spawnSync = (cmd, args, options) => {
        const result = spawn(cmd, args, options);
        if (args.includes(step) && result.status === 0) act();
        return result;
      };
    };
    mark('started');
    ${code}
    require('node:module').syncBuiltinESMExports();
  `);
  const r = run(f, { env: { ...ENV, TMPDIR: temp, TARGET: f.target, TRACE: trace,
    RECORD: join(f.src, '.git/nakama-exports'), NODE_OPTIONS: `--require="${preload}"` } });
  return { ...r, trace: readFileSync(trace, 'utf8') };
}

describe('export-public: exact Git paths', () => {
  for (const kind of ['first target', 'source', 'separate Git directory']) {
    it(`keeps the trailing space on the ${kind} and leaves its twin alone`, () => {
      const f = fixture();
      let twin, admin;
      if (kind === 'source') {
        twin = f.src;
        f.src += ' ';
        cpSync(twin, f.src, { recursive: true });
      } else if (kind === 'separate Git directory') {
        twin = join(f.src, '../admin');
        admin = twin + ' ';
        git(f.src, 'init', '-q', '--separate-git-dir', admin);
        mkdirSync(twin);
      } else {
        twin = f.target;
        mkdirSync(twin);
        f.target += ' ';
      }
      const untouched = snapshot(twin);
      const log = join(admin ?? join(f.src, '.git'), 'nakama-exports');
      const initial = existsSync(log) ? readFileSync(log, 'utf8') : '';
      put(f.src, { VERSION: '0.3.0\n' });
      commit(f.src, 'release');
      ok(f);
      const tip = git(f.target, 'rev-parse', 'HEAD');
      assert.equal(readFileSync(join(f.target, 'VERSION'), 'utf8'), '0.3.0\n');
      assert.deepEqual(snapshot(twin), untouched);
      assert.equal(readFileSync(log, 'utf8'), initial + tip + '\n');
      assert.equal(git(f.target, 'status', '--porcelain'), '');
    });
  }
});

describe('export-public: scratch separation', () => {
  const monitor = `
    function observe(event, path) {
      const inside = fs.existsSync(target) && fs.realpathSync(path).startsWith(fs.realpathSync(target) + '/');
      mark(event + (inside ? ' inside' : ' outside'));
    }
    fs.mkdtempSync = prefix => {
      const dir = create(prefix);
      observe('create', dir);
      return dir;
    };
    fs.rmSync = (path, options) => {
      if (options?.recursive) observe('remove', path);
      return remove(path, options);
    };
  `;

  for (const step of ['pack-objects', 'index-pack']) {
    it(`keeps a same-name note when the temp alias moves at ${step}`, () => {
      const f = fixture();
      const recorded = record(f);
      const outside = join(f.src, '../outside');
      const alias = join(f.src, '../alias');
      mkdirSync(outside);
      symlinkSync(outside, alias);
      const r = probeExport(f, monitor + `
        after('${step}', () => {
          const work = fs.readdirSync(temp).find(name => fs.existsSync(join(temp, name, 'stage.git')));
          const dir = join(target, work);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(join(dir, 'my-note'), 'saved');
          fs.unlinkSync(temp);
          fs.symlinkSync(target, temp);
          mark(work + ' ' + fs.readFileSync(join(dir, 'my-note'), 'utf8'));
        });
      `, alias);
      const fired = r.trace.match(/(nakama-export-\S+) saved/);
      assert.ok(fired, r.trace + r.stderr);
      const dir = join(f.target, fired[1]);
      assert.equal(readFileSync(join(dir, 'my-note'), 'utf8'), 'saved', r.trace);
      assert.doesNotMatch(r.trace, /inside/);
      assert.match(r.trace, /remove outside/);
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /Refused/);
      assert.equal(record(f), recorded);
    });
  }

  for (const variant of ['direct', 'alias', 'nested', 'sibling']) {
    it(`checks the ${variant} temp path before Git or scratch writes`, () => {
      const f = fixture();
      const alias = join(f.src, '../alias');
      if (variant !== 'sibling') mkdirSync(f.target);
      if (variant === 'nested') mkdirSync(join(f.target, 'kit'));
      if (variant === 'alias' || variant === 'nested') symlinkSync(f.target, alias);
      const temp = { direct: f.target, alias, nested: join(alias, 'kit'), sibling: f.target + '-tmp' }[variant];
      const before = snapshot(f.target);
      const recorded = record(f);
      const r = probeExport(f, monitor + `
        let launched = false;
        cp.spawnSync = (cmd, args, opts) => {
          if (launched) return spawn(cmd, args, opts);
          launched = true;
          const marker = join(opts.env.TMPDIR, 'launcher-marker');
          fs.writeFileSync(marker, 'started');
          observe('child', marker);
          return spawn(cmd, args, opts);
        };
      `, temp);
      assert.match(r.trace, /started/);
      assert.doesNotMatch(r.trace, /inside/);
      if (variant === 'sibling') {
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.trace, /child outside/);
        assert.match(r.trace, /create outside/);
        assert.match(r.trace, /remove outside/);
      } else {
        assert.equal(r.status, 1, r.stderr);
        assert.match(r.stderr, /Refused/);
        assert.doesNotMatch(r.trace, /child|create|remove/);
        assert.deepEqual(snapshot(f.target), before);
        assert.equal(record(f), recorded);
      }
    });
  }

  it('leaves a replacement scratch directory and reports its location', () => {
    const f = fixture();
    const recorded = record(f);
    const r = probeExport(f, `
      after('pack-objects', () => {
        const work = fs.readdirSync(temp).find(name => fs.existsSync(join(temp, name, 'stage.git')));
        const dir = join(temp, work);
        fs.renameSync(dir, dir + '-old');
        fs.mkdirSync(dir);
        fs.writeFileSync(join(dir, 'my-note'), 'saved');
        mark(dir);
      });
    `);
    const dir = r.trace.trim().split('\n').at(-1);
    assert.match(dir, /nakama-export-/);
    assert.equal(readFileSync(join(dir, 'my-note'), 'utf8'), 'saved');
    assert.deepEqual(readdirSync(dir), ['my-note']);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(dir), r.stderr);
    assert.equal(record(f), recorded);
    assert.equal(existsSync(f.target), false);
  });
});

describe('export-public: export record binding', () => {
  for (const change of ['append', 'equal length', 'replace backing', 'replace link', 'stable']) {
    it(`checks a linked record during packing: ${change}`, () => {
      const f = fixture();
      const path = join(f.src, '.git/nakama-exports');
      const backing = join(f.src, '../backing');
      const initial = '# one\n';
      writeFileSync(backing, initial);
      symlinkSync(backing, path);
      const r = probeExport(f, `
        after('pack-objects', () => {
          const dest = fs.realpathSync(record);
          const text = fs.readFileSync(record, 'utf8');
          switch ('${change}') {
            case 'stable': break;
            case 'equal length': fs.writeFileSync(record, text.replace('# one', '# two')); break;
            case 'replace backing':
              fs.writeFileSync(dest + '-new', text);
              fs.renameSync(dest + '-new', dest);
              break;
            case 'replace link':
              fs.symlinkSync(dest, record + '-new');
              fs.renameSync(record + '-new', record);
              break;
            default: fs.appendFileSync(record, 'saved\\n');
          }
          mark('observed ' + fs.readFileSync(record, 'utf8'));
        });
      `);
      const expected = change === 'equal length' ? initial.replace('# one', '# two')
        : change === 'append' ? initial + 'saved\n' : initial;
      assert.ok(r.trace.includes('observed ' + expected), r.trace);
      if (change !== 'stable') {
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stderr, /Refused/);
        assert.equal(record(f), expected);
        assert.equal(readFileSync(backing, 'utf8'), expected);
        assert.equal(existsSync(f.target), false);
      } else {
        assert.equal(r.status, 0, r.stderr);
        assert.equal(readFileSync(backing, 'utf8'), initial + git(f.target, 'rev-parse', 'HEAD') + '\n');
      }
    });
  }

  for (const kind of ['dangling', 'directory', 'inside the target']) {
    it(`refuses a record destination that is ${kind} before publication`, () => {
      const f = fixture();
      const dest = kind === 'inside the target' ? join(f.target, 'record') : join(f.src, '../backing');
      if (kind === 'directory') mkdirSync(dest);
      symlinkSync(dest, join(f.src, '.git/nakama-exports'));
      const r = run(f);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /Refused.*record/is);
      assert.equal(snapshot(f.target), null);
      assert.equal(existsSync(dest), kind === 'directory');
    });
  }
});

describe('export-public: what it writes', () => {
  it('makes one commit with no parent, the given author and committer, and no excluded path', () => {
    const f = fixture();
    ok(f);
    assert.equal(git(f.target, 'rev-list', '--all', '--count'), '1');
    assert.equal(git(f.target, 'log', '-1', '--format=%P|%an|%ae|%cn|%ce'), `|${NAME}|${EMAIL}|${NAME}|${EMAIL}`);
    assert.match(git(f.target, 'log', '-1', '--format=%s'), /0\.1\.0/);
    assert.match(git(f.target, 'log', '-1', '--format=%ai %ci'), /\+0000 .*\+0000$/, 'the time zone is not published');
    assert.deepEqual(git(f.target, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n'),
      ['.gitignore', 'README.md', 'VERSION', 'docs/agents/a.md', 'kit/b.txt', PATTERNS, 'scripts/run.sh']);
    assert.match(git(f.target, 'ls-tree', 'HEAD', 'scripts/run.sh'), /^100755 /);
    assert.equal(git(f.target, 'status', '--porcelain'), '');
    assert.ok(existsSync(join(f.target, 'README.md')));
    assert.ok(!existsSync(join(f.target, 'docs/plans')));
  });

  it('carries no object from the private history or an excluded file', () => {
    const f = fixture();
    ok(f);
    for (const object of ['HEAD', 'HEAD~1', 'HEAD:docs/plans/v1/spec.md']) {
      const id = git(f.src, 'rev-parse', object);
      assert.throws(() => git(f.target, 'cat-file', '-e', id), object);
    }
  });

  it('leaves out the whole-picture page, which draws on private records, and ships the pages beside it (v1 365)', () => {
    const f = fixture();
    put(f.src, { 'docs/agents/whole-picture.md': `${LOCAL_WORD}, from [the spec](../plans/v1/spec.md).\n` });
    commit(f.src, 'the whole picture');
    ok(f);
    assert.deepEqual(git(f.target, 'ls-tree', '-r', '--name-only', 'HEAD', 'docs').split('\n'), ['docs/agents/a.md']);
    const id = git(f.src, 'rev-parse', 'HEAD:docs/agents/whole-picture.md');
    assert.throws(() => git(f.target, 'cat-file', '-e', id));
  });

  it("leaves no trace of the caller's git identity in the target", () => {
    const f = fixture();
    const env = { ...ENV, GIT_CONFIG_GLOBAL: join(f.src, '..', 'gitconfig'), HOME: join(f.src, '..') };
    writeFileSync(join(f.src, '..', '.gitconfig'), '[user]\n\tname = Private Person\n\temail = private@example.com\n');
    ok(f, { env });
    for (const [path, bytes] of snapshot(f.target)) {
      assert.doesNotMatch(Buffer.from(bytes, 'base64').toString(), /Private Person|private@/, path);
    }
  });

  it('reads the named commit, not the working tree or the index', () => {
    const f = fixture();
    put(f.src, { 'README.md': `${LOCAL_WORD}\n`, 'stray.txt': 'x\n' });
    git(f.src, 'add', '-A');
    ok(f, { commit: 'HEAD~1' });
    assert.match(readFileSync(join(f.target, 'README.md'), 'utf8'), /^# Kit/);
    assert.ok(!existsSync(join(f.target, 'kit')));
  });

  it('runs no push, fetch or remote, and configures no remote', () => {
    const f = fixture();
    const bin = join(f.src, '..', 'bin');
    const log = join(f.src, '..', 'git.log');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${REAL_GIT}' "$@"\n`, { mode: 0o755 });
    const env = { ...ENV, PATH: `${bin}${delimiter}${ENV.PATH}` };
    ok(f, { env });
    const calls = readFileSync(log, 'utf8');
    assert.match(calls, /commit-tree/);
    assert.doesNotMatch(calls, /(^|\s)(push|send-pack|fetch|pull|clone|remote)(\s|$)/m);
    assert.equal(git(f.target, 'remote'), '');
    assert.doesNotMatch(readFileSync(join(f.target, '.git/config'), 'utf8'), /remote|url/i);
  });
});

describe('export-public: what it refuses, writing nothing', () => {
  const address = ['someone', 'realcorp.org'].join('@');

  it('a finding in a file, generic or from the local list in any case', () => {
    for (const text of [address, LOCAL_WORD, LOCAL_WORD.toLowerCase()]) {
      const f = fixture();
      put(f.src, { 'kit/b.txt': `one\nby ${text}\n` });
      commit(f.src, 'plant');
      refused(f, /kit\/b\.txt:2/);
    }
  });

  for (const path of ['.env.production', 'kit/app/.env', ['scripts/.env', 'local'].join('.'), 'test/nested/.env.txt', 'docs/notes/.env']) {
    it(`names and refuses the tracked environment file ${path}`, () => {
      const f = fixture();
      put(f.src, { [path]: 'setting=value\n' });
      commit(f.src, 'track environment file');
      refused(f, new RegExp(`${path.replaceAll('.', '\\.')}: .*environment file`));
    });
  }

  it('an IPv4 address after an underscore in a file name', () => {
    const f = fixture();
    const ip = [192, 0, 2, 42].join('.');
    put(f.src, { [`kit/log_${ip}.txt`]: 'log\n' });
    commit(f.src, 'track log');
    refused(f, /file path kit\/log_.*\.txt: matches the pattern/);
  });

  it('a finding in a path', () => {
    for (const name of [LOCAL_WORD, address]) {
      const f = fixture();
      put(f.src, { [`kit/${name}.txt`]: 'x\n' });
      commit(f.src, 'plant');
      refused(f, /file path/);
    }
  });

  it('a finding in the message or the author', () => {
    const f = fixture();
    refused(f, /commit message/, { extra: ['--message', `Release for ${address}`] });
    refused(f, /commit message/, { extra: ['--message', `Release\n\n${LOCAL_WORD}`] });
    refused(f, /author/, { name: LOCAL_WORD });
    refused(f, /author/, { email: [`0+${LOCAL_WORD}`, 'users.noreply.github.com'].join('@') });
  });

  it('a finding by a rule the working tree or the index no longer has', () => {
    const f = fixture();
    // The repo's own copy of the script, as in real use: its rules file sits beside it.
    const scripts = ['scripts/export-public.mjs', 'scripts/personal-data.mjs'];
    put(f.src, Object.fromEntries(scripts.map((p) => [p, readFileSync(join(REPO_ROOT, p))])));
    put(f.src, { 'kit/b.txt': `by ${address}\n` });
    commit(f.src, 'plant');
    const script = join(f.src, scripts[0]);
    put(f.src, { [PATTERNS]: 'nothing-matches-this\n' });
    refused(f, /kit\/b\.txt:1/, { script });
    git(f.src, 'add', '-A');
    refused(f, /kit\/b\.txt:1/, { script });
  });

  it('a commit with no generic patterns, even when the working tree has them', () => {
    for (const text of [null, '# none\n']) {
      const f = fixture();
      const rules = readFileSync(join(f.src, PATTERNS), 'utf8');
      if (text === null) rmSync(join(f.src, PATTERNS)); else put(f.src, { [PATTERNS]: text });
      commit(f.src, 'no rules');
      put(f.src, { [PATTERNS]: rules });
      refused(f, /personal-data-patterns\.txt.*missing or empty/);
    }
  });

  it('a missing or empty local list', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), '# nothing yet\n\n');
    refused(f, /local list/);
    rmSync(join(f.src, LOCAL_LIST));
    refused(f, /local list/);
  });

  it('a path on neither list', () => {
    for (const path of ['stray.txt', 'docs/stray.md', 'kitten/a.txt']) {
      const f = fixture();
      put(f.src, { [path]: 'x\n' });
      commit(f.src, 'stray');
      refused(f, new RegExp(`${path}.*neither`));
    }
  });

  it('a symlink and a file the scan cannot read as text', () => {
    const f = fixture();
    const id = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: f.src, input: '../private', encoding: 'utf8', env: ENV }).trim();
    git(f.src, 'update-index', '--add', '--cacheinfo', `120000,${id},kit/link`);
    commitStaged(f.src, '-m', 'link');
    refused(f, /kit\/link.*regular file/);
    const g = fixture();
    put(g.src, { 'kit/b.txt': Buffer.from(LOCAL_WORD, 'utf16le') });
    commit(g.src, 'utf16');
    refused(g, /kit\/b\.txt.*text/);
  });

  it('a file, a path or a local list that is not UTF-8', () => {
    const latin1 = Buffer.from('ExampleCafé\n', 'latin1');
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'ExampleCafé\n');
    put(f.src, { 'kit/b.txt': latin1 });
    commit(f.src, 'latin1');
    refused(f, /kit\/b\.txt.*UTF-8/);

    // A list the script misreads would match nothing.
    const g = fixture();
    put(g.src, { 'kit/b.txt': 'ExampleCafé\n' });
    commit(g.src, 'utf8');
    for (const list of [latin1, Buffer.from('\ufeffExampleCafé\n', 'utf16le')]) {
      writeFileSync(join(g.src, LOCAL_LIST), list);
      refused(g, /local list.*UTF-8/);
    }

    const h = fixture();
    const id = git(h.src, 'rev-parse', 'HEAD:VERSION');
    execFileSync('git', ['update-index', '-z', '--index-info'], {
      cwd: h.src, env: ENV, input: Buffer.concat([Buffer.from(`100644 ${id}\tkit/`), Buffer.from('Café.txt\0', 'latin1')]),
    });
    commitStaged(h.src, '-m', 'path');
    refused(h, /path.*UTF-8/);
  });

  it('a control character that can switch the encoding, and a name split by colour codes', () => {
    for (const text of ['\x1b$B%+%U\x1b(B\n', 'a\x0eb\n', 'a\x9bb\n']) {
      const f = fixture();
      put(f.src, { 'kit/b.txt': text });
      commit(f.src, 'control');
      refused(f, /kit\/b\.txt.*control character/);
    }
    const f = fixture();
    put(f.src, { 'kit/b.txt': 'one\nMadeUp\x1b[1;31mCodename\x1b[0m\n' });
    commit(f.src, 'colour');
    refused(f, /kit\/b\.txt:2.*local list/);
    put(f.src, { 'kit/b.txt': '\x1b[1mfine\x1b[0m\n' });
    commit(f.src, 'colour only');
    ok(f);
  });

  it('a listed name whose accent is written the other way', () => {
    for (const [listed, written] of [['NFC', 'NFD'], ['NFD', 'NFC']]) {
      const f = fixture();
      writeFileSync(join(f.src, LOCAL_LIST), 'ExampleCafé\n'.normalize(listed));
      refused(f, /commit message/, { extra: ['--message', 'ExampleCafé'.normalize(written)] });
      put(f.src, { 'kit/b.txt': 'examplecafé\n'.normalize(written) });
      commit(f.src, 'accent');
      refused(f, /kit\/b\.txt:1/);
    }
  });

  it('a listed name with one more mark after it, in any spelling', () => {
    const f = fixture();
    const marks = ['\u0301', '\u0323', '\u0323\u0301'];
    for (const listed of ['ExampleCafe', 'ExampleCafé'.normalize('NFC'), 'ExampleCafé'.normalize('NFD')]) {
      writeFileSync(join(f.src, LOCAL_LIST), `${listed}\n`);
      for (const mark of marks) refused(f, /commit message/, { extra: ['--message', listed + mark] });
    }
  });

  it('a listed name of several words, whatever space is between them', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'OneName OtherName\n');
    const gaps = [' ', '  ', '\t', '\n', '\r\n', ' \n\n  ', '\u00a0', '\u3000', '\u2028', '\x1b[1m \x1b[0m'];
    for (const gap of gaps) refused(f, /commit message, line 3: matches a name on the local list/, { extra: ['--message', `a\n\nonename${gap}OtherName`] });
    refused(f, /author name/, { name: 'OneName  OtherName' });
    put(f.src, Object.fromEntries(gaps.map((gap, i) => [`kit/n${i}.txt`, `a\nb OneName${gap}OtherName\n`])));
    commit(f.src, 'names');
    refused(f, new RegExp(gaps.map((_, i) => `kit/n${i}\\.txt:2: matches a name[^]*`).join('')));
    // The space in the list may be of another kind too.
    writeFileSync(join(f.src, LOCAL_LIST), 'OneName\u00a0 OtherName\n');
    refused(f, /kit\/n0\.txt:2/);
  });

  it('a listed name that wraps in a quote, a list or a code comment', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'OneName OtherName\n');
    const wraps = {
      'quote.md': '> a\n> by OneName\n> OtherName\n', 'nested.md': 'a\n> > OneName\n> > OtherName\n', 'list.md': 'a\n- OneName\n- OtherName\n',
      'hash.sh': '# a\n# by OneName\n# OtherName\n', 'slashes.mjs': '// a\n  // by OneName\n  // OtherName\n', 'block.mjs': '/*\n * by OneName\n * OtherName\n */\n',
      'comment.md': 'a\n<!-- OneName -->\n<!-- OtherName -->\n', 'other.txt': 'a\n; OneName |\r\n;;\t| OtherName\n',
    };
    for (const [name, text] of Object.entries(wraps)) {
      put(f.src, { [`kit/${name}`]: text });
      commit(f.src, name);
      refused(f, new RegExp(`kit/${name.replace('.', '\\.')}:2: matches a name on the local list`));
      rmSync(join(f.src, 'kit', name));
    }
    put(f.src, { 'kit/b.txt': 'OneName and OtherName\n' });
    commit(f.src, 'apart');
    ok(f);
  });

  it('a listed name of several words, however it is joined or encoded', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Ada Vexley\n');
    const forms = [
      'Ada&nbsp;Vexley', 'Ada&nbspVexley', 'Ada&#32;Vexley', 'Ada&#x20;Vexley', 'Ada&ensp;Vexley', 'Ada%20Vexley', 'Ada+Vexley',
      'ada_vexley', 'ada.vexley', 'AdaVexley', '_Ada_ _Vexley_',
      'Ada \\\nVexley', 'Ada\u200bVexley', 'A\u00adda Vex\ufe0fley', 'Ada&shy;Vex&#8203;ley', '%41da Vexley',
      // A soft hyphen with no semicolon, but not where a capital starts a name.
      'Ada&shyVex%6Cey', 'x&Ada%20Vexley',
      // What cannot be decoded must not stop the scan.
      '%FF%C3 &#99999999; &nosuch; %ZZ Ada%20Vexley',
    ];
    const name = (i) => `kit/n${String(i).padStart(2, '0')}.txt`;
    put(f.src, { ...Object.fromEntries(forms.map((form, i) => [name(i), `a\nb ${form}\n`])), 'kit/ada_vexley.txt': 'x\n' });
    commit(f.src, 'forms');
    const r = run(f, { extra: ['--message', 'Ada%20Vexley'], name: 'ada.vexley' });
    assert.equal(r.status, 1, r.stdout);
    const missed = forms.filter((_, i) => !r.stderr.includes(`${name(i)}:2: matches a name on the local list`));
    assert.deepEqual(missed, []);
    for (const what of ['file path kit/ada_vexley.txt', 'commit message, line 1', 'author name']) assert.ok(r.stderr.includes(`${what}: matches a name`), what);
  });

  it('a listed name with an accent, written as an entity or a percent code', () => {
    for (const list of ['Ada Vexléy\n', 'Vexléy\n']) {
      const f = fixture();
      writeFileSync(join(f.src, LOCAL_LIST), list);
      for (const text of ['Ada Vexl&eacute;y', 'Ada Vexl%C3%A9y', 'Ada Vexl&#233;y']) refused(f, /commit message/, { extra: ['--message', text] });
    }
  });

  it('a single-word name as before, inside a longer word too, and not split apart', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Vexley\n');
    for (const text of ['Vexleyan', 'unvexley', 'Vex\u200bley']) refused(f, /commit message/, { extra: ['--message', text] });
    put(f.src, { 'kit/b.txt': 'vex ley, vex-ley, Vex.Ley and vex\nley\n' });
    commit(f.src, 'apart');
    ok(f);
  });

  it('an invisible character hides no name or address, in the list either', () => {
    const f = fixture();
    for (const code of ['00AD', '034F', '200B', '200D', '2060', 'FE0F', 'FEFF']) {
      const c = String.fromCodePoint(parseInt(code, 16));
      for (const list of ['OneName', `One${c}Name`]) {
        writeFileSync(join(f.src, LOCAL_LIST), `# made up\n${list}\n`);
        refused(f, /commit message, line 1: matches a name/, { extra: ['--message', `One${c}Name`] });
        refused(f, /author name: matches a name/, { name: 'OneName' });
      }
    }
    put(f.src, { 'kit/b.txt': ['someone', '\u200b@', 'real-host.org', '\n'].join('') });
    commit(f.src, 'split address');
    refused(f, /kit\/b\.txt:1: matches the pattern/);
  });

  // Every text in its own file, so one run shows which of them the scan misses.
  function missedBy(f, texts, pattern) {
    const name = (i) => `kit/n${String(i).padStart(2, '0')}.txt`;
    put(f.src, Object.fromEntries(texts.map((text, i) => [name(i), `a\nb ${text}\n`])));
    commit(f.src, 'texts');
    const r = run(f);
    assert.equal(r.status, 1, r.stdout);
    return texts.filter((_, i) => !r.stderr.split('\n').some((l) => l.includes(`${name(i)}:2: `) && pattern.test(l)));
  }

  it('refuses full and compressed IPv6 touching a label or log separator', () => {
    const addresses = [
      ['2001', 'db8', '0', '1', '2', '3', '4', '5'],
      ['2001', 'db8', '', '1'],
      ['2001', 'db8', '', ''],
    ].map((parts) => parts.join(':'));
    const texts = addresses.flatMap((ip) => [`ip:${ip}`, `addr:${ip}`, `${ip}:`, `${ip}: timed out`]);
    assert.deepEqual(missedBy(fixture(), texts, /matches the pattern/), []);
  });

  it('refuses IPv6 beside hex-leading log words in each tracked file', () => {
    const addresses = [
      ['2001', 'db8', '0', '1', '2', '3', '4', '5'],
      ['2001', 'db8', '', '1'],
      ['2001', 'db8', '', '1', '2', '3', '4', '5'],
      ['2001', 'db8', '1', '2', '3', '4', '5', '', ''],
    ].map((parts) => parts.join(':'));
    const texts = addresses.flatMap((ip) =>
      ['failed', 'error', 'connected', 'fg', '', ' timed out'].flatMap((word) =>
        [`${ip}:${word}`, `addr:${ip}:${word}`]));
    assert.deepEqual(missedBy(fixture(), texts, /matches the pattern/), []);
  });

  it('refuses IPv6 beside timestamps, hashes and long hexadecimal words', () => {
    const short = ['2001', 'db8', '', '1'].join(':');
    const full = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    const texts = [`1700000000:${short}`, `deadbeef:${short}`, `${short}:added`, `${full}:added`];
    assert.deepEqual(missedBy(fixture(), texts, /matches the pattern/), []);
  });

  it('refuses IPv6 adjoining clocks, dates, zones and another address in each file', () => {
    const full = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    const iso = '2026-12-29T12:34:56';
    const texts = [['[', pair, ']'].join('')];
    for (const ip of [full, ['2001', 'db8', '', '1', '2', '3', '4', '5'].join(':')]) {
      for (const field of [iso, `${iso}+01:00`, '12:34:56', full]) texts.push(`${field}:${ip}`, `${ip}:${field}`);
    }
    assert.deepEqual(missedBy(fixture(), texts, /matches the pattern/), []);
  });

  it('leaves the target and record intact for a single timestamp-adjacent address', () => {
    const f = fixture();
    const ip = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    put(f.src, { 'kit/log.txt': `2026-12-29T12:34:56:${ip}\n` });
    commit(f.src, 'timestamped log');
    refused(f, /kit\/log\.txt:1: matches the pattern/);
  });

  it('refuses logs with consecutive clocks and an overlapping UTC suffix', () => {
    const full = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    const tail = ['2001', 'db8', '0', '1', '2', '3', '12', '34'].join(':');
    const logs = [`12:34:56:23:59:59:${full}`, `${tail}:07:08:09Z`, `7:08:09:${full}`];
    assert.deepEqual(missedBy(fixture(), logs, /matches the pattern/), []);
  });

  it('refuses the default IPv6 route without changing the target or record', () => {
    const f = fixture();
    put(f.src, { 'kit/routes.txt': ['route=', pair, '/0\n'].join('') });
    commit(f.src, 'default route');
    refused(f, /kit\/routes\.txt:1: matches the pattern/);
  });

  it('refuses a full IPv6 address adjoining a leap-second timestamp', () => {
    const f = fixture();
    const ip = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    put(f.src, { 'kit/log.txt': `2016-12-31T23:59:60:${ip}\n` });
    commit(f.src, 'leap second log');
    refused(f, /kit\/log\.txt:1: matches the pattern/);
  });

  for (const [path, text] of [
    ['kit/network.conf', ['ipv6=', pair].join('')],
    ['kit/network.json', JSON.stringify({ ipv6: ':'.repeat(2) })],
  ]) {
    it(`refuses a labeled unspecified IPv6 address in ${path}`, () => {
      const f = fixture();
      put(f.src, { [path]: text });
      commit(f.src, 'network settings');
      refused(f, new RegExp(`${path.replace('.', '\\.')}:1: matches the pattern`));
    });
  }

  const fullAddress = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
  const joinedClocks = ['11:22:33.001', '12:34:56', '12:34:56', '12:34:56'].join(':');
  for (const [name, path, text, line] of [
    ['tab-separated pair', 'kit/row.tsv', `example\t${pair}\tactive`, 1],
    ['Markdown pair', 'kit/bind.md', `Bind address \`${pair}\``, 1],
    ['leading peer', 'kit/a.txt', `peers=${pair}:${fullAddress}`, 1],
    ['trailing peer', 'kit/b.txt', `peers=${fullAddress}:${pair}`, 1],
    ['fenced call', 'kit/code.md', ['```cpp', `ns${pair}run();`, '```'].join('\n'), 2],
    ['extensionless function', 'kit/helpers', `ns${pair}run() { :; }`, 1],
    ['joined fractional clocks', 'kit/log.txt', joinedClocks, 1],
  ]) {
    it(`shared rule refuses ${name} without writing`, () => {
      const f = fixture();
      put(f.src, { [path]: text });
      commit(f.src, 'review sample');
      const r = refused(f, /matches the pattern/);
      assert.ok(r.stderr.includes(`${path}:${line}: matches the pattern`), r.stderr);
    });
  }

  it('shared rule covers paths, metadata, and decoded content', () => {
    const f = fixture();
    const path = `kit/name${pair}value.txt`;
    put(f.src, { [path]: 'ok\n', 'kit/encoded.txt': ['%3A'.repeat(2), '&#58;'.repeat(2), ''].join('\n') });
    commit(f.src, 'generic inputs');
    const r = refused(f, /matches the pattern/, {
      name: `Some ${pair} Name`, extra: ['--message', `first\nexample ${pair} active`],
    });
    for (const label of [`file path ${path}`, 'author name', 'commit message, line 2', 'kit/encoded.txt:1', 'kit/encoded.txt:2']) {
      assert.ok(r.stderr.includes(`${label}: matches the pattern`), label);
    }
  });

  it('shared rule refuses fragments, fingerprints and mixed forms in separate files', () => {
    const values = [
      ['A', 'bC', '123', 'FfFf', '0', 'e', 'D'].join(':'),
      `xxFFFF${fullAddress}suffix`, `${fullAddress}:abcd`, `label="${pair}"`,
      ['2001', 'DB8', '1', '2', '3', '4', [192, 0, 2, 7].join('.')].join(':'),
      Array(32).fill('ab').join(':'), ['12:34:56', '23:59:59', '07:08:09'].join(':'),
    ];
    assert.deepEqual(missedBy(fixture(), values, /matches the pattern/), []);
  });

  it('shared rule clears a rewritten line only on the corrected revision', () => {
    const f = fixture();
    const path = 'kit/example.txt';
    put(f.src, { [path]: `left ${pair} right` });
    commit(f.src, 'ambiguous separator');
    refused(f, /example\.txt:1: matches the pattern/);
    const clean = ['12:34:56.123', '2026-12-29T12:34:56+01:00', 'a'.repeat(40), 'f'.repeat(64),
      Array(6).fill('ab').join(':'), 'left | right'].join('\n');
    put(f.src, { [path]: clean });
    refused(f, /example\.txt:1: matches the pattern/);
    commit(f.src, 'replace separator');
    ok(f);
    assert.equal(readFileSync(join(f.target, path), 'utf8'), clean);
    put(f.src, { [path]: `${clean}\n${pair}` });
    commit(f.src, 'one more finding');
    const published = snapshot(f.target);
    refused({ src: f.src, target: join(dirname(f.target), 'public-next') }, /example\.txt:7: matches the pattern/);
    assert.deepEqual(snapshot(f.target), published);
  });

  for (const [name, text] of [
    ['day-end log', `2016-12-31T24:00:00:${fullAddress}`],
    ['JSON property', JSON.stringify({ ipv6_address: pair })],
    ['DNS record', `example. IN AAAA ${pair}`],
    ['compact field', `ipv6:${pair}`],
  ]) {
    it(`refuses an IPv6 value in a ${name} without changing the target or record`, () => {
      const f = fixture();
      put(f.src, { 'kit/value.txt': text });
      commit(f.src, 'network value');
      refused(f, /kit\/value\.txt:1: matches the pattern/);
    });
  }

  it('names each file containing an IPv6 value in a record or beside a clock', () => {
    const texts = [pair, `@ 3600 IN AAAA ${pair} ; note`, JSON.stringify({ listen: pair }),
      `sink = "${pair}"`, `addr: ${pair}`, `ipv6_address=${pair} # bind`];
    const addresses = [fullAddress];
    for (let n = 0; n <= 5; n++) {
      addresses.push(['2001', 'db8', '', Array.from({ length: n }, (_, i) => i + 1).join(':')].join(':'));
    }
    for (const stamp of ['2016-12-31T23:00:00', '2016-12-31T24:00:00', '2016-12-31T24:00:00+01:00',
      '2016-12-31T24:00:00.000', '24:00:00', '12:34', '23:59:60', 'deadbeef']) {
      for (const ip of addresses) texts.push(`${stamp}:${ip}`, `${ip}:${stamp}`);
    }
    assert.deepEqual(missedBy(fixture(), texts, /matches the pattern/), []);
  });

  it('refuses simple C++ calls and other scope uses with line numbers', () => {
    const f = fixture();
    const call = ['abc', 'def(42u);'].join(pair);
    const path = 'kit/sample.cpp';
    const source = ['#include <foo//bar.h>', call, `ns${pair}run();`, ''].join('\n');
    put(f.src, { [path]: source });
    commit(f.src, 'simple scope calls');
    const simple = refused(f, /sample\.cpp:2: matches the pattern/);
    assert.match(simple.stderr, /sample\.cpp:3: matches the pattern/);
    assert.equal(existsSync(join(f.target, path)), false);

    put(f.src, { [path]: ['#include <foo//bar.h> /*', call, '*/', `std${pair}vector<int> v;`, `ns${pair}run(other());`].join('\n') });
    commit(f.src, 'ambiguous scope uses');
    const r = refused(f, /sample\.cpp:2: matches the pattern/);
    for (const line of [4, 5]) assert.ok(r.stderr.includes(`${path}:${line}: matches the pattern`));
  });

  it('reports pattern locations for scripts and C++ even for unknown file types', () => {
    const f = fixture();
    const paths = ['kit/sample.mjs', 'kit/sample.sh', 'kit/sample.ts', 'kit/sample.cpp'];
    const lines = ['return', `ns${pair}run();`, `abc${pair}def(variable);`, `"there${pair}$path"`];
    put(f.src, Object.fromEntries(paths.map((path) => [path, lines.join('\n')])));
    commit(f.src, 'source scopes');
    const r = refused(f, /matches the pattern/);
    for (const path of paths) {
      for (const line of [2, 3, 4]) assert.ok(r.stderr.includes(`${path}:${line}: matches the pattern`), path);
    }
  });

  it('guards identical call text in prose and commit messages', () => {
    const f = fixture();
    const call = ['abc', 'def(42u);'].join(pair);
    refused(f, /commit message, line 1: matches the pattern/, { extra: ['--message', call] });
    assert.deepEqual(missedBy(f, [call], /matches the pattern/), []);
  });

  it('an entity for an invisible character hides no name or address', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Vexley\n');
    const invisible = ['ZeroWidthSpace', 'NegativeVeryThinSpace', 'NegativeThinSpace', 'NegativeMediumSpace', 'NegativeThickSpace', 'NoBreak', 'ApplyFunction', 'af',
      'InvisibleTimes', 'it', 'InvisibleComma', 'ic', 'lrm', 'rlm', 'zwj', 'zwnj', 'shy', '#8203', '#x200B', '#x2060'].map((n) => `&${n};`);
    assert.deepEqual(missedBy(f, [...invisible, '&shy'].map((e) => `Vex${e}ley`), /matches a name/), []);
    const g = fixture();
    assert.deepEqual(missedBy(g, invisible.flatMap((e) => [['some', e, 'one@'], ['someone', e, '@'], ['someone@', e]].map((parts) => [...parts, 'real-host.org'].join(''))), /matches the pattern/), []);
  });

  it('an entity the scan does not know, in or beside a word', () => {
    const f = fixture();
    // Joined at run time, so an export of this file is not refused for them.
    const entity = (name) => ['&', name, ';'].join('');
    const names = ['nosuch', 'zerowidthspace', 'Vopf', 'inodot', 'tdot', 'xcirc', 'constructor', 'toString', 'xconstructor', 'hasOwnProperty', 'valueOf'];
    assert.deepEqual(missedBy(f, names.flatMap((n) => [`Vex${entity(n)}ley`, `Vex\u200b${entity(n)}\u200bley`, `${entity(n)}ley`, `x@${entity(n)}`]), /has the entity .*cannot read/), []);
    refused(f, /commit message, line 1: has the entity/, { extra: ['--message', `Vex${entity('constructor')}ley`] });
  });

  it('but an entity that stands alone, or for a space or a sign, exports', () => {
    const f = fixture();
    put(f.src, { 'kit/b.txt': 'a &constructor; &toString; &nosuch; b&mdash;c&ensp;d&rarr;e &amp;&ZeroWidthSpace; if (a && b) { c; }\n' });
    commit(f.src, 'entities');
    ok(f);
  });

  it('a name after "&" that starts like an entity', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Shyvex Quillon\n');
    refused(f, /commit message, line 1: matches a name/, { extra: ['--message', 'R&Shyvex%20Quillon'] });
  });

  it('a name or address written in percent codes, one for each byte', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Ada Vexléy\nQuillön\nŁorveta\n');
    assert.deepEqual(missedBy(f, ['Ada Vexl%C3%A9y', 'Ada%20Vexl%c3%a9y', 'Ada Vexle%CC%81y', 'Ada Vexl%E9y', 'Ada Vexl&#xe9;y', 'Quill%C3%B6n', 'Quil%E2%80%8Bl%C3%B6n', '%FF%C3Quill%C3%B6n', '%C5%81orveta'],
      /matches a name/), []);
    const g = fixture();
    assert.deepEqual(missedBy(g, ['%40', '&#64;', '&#x40;', '&commat;', '%E2%80%8B%40'].map((at) => ['someone', at, 'real-host.org'].join('')), /matches the pattern/), []);
  });

  it('a percent code with an invisible character in it', () => {
    const f = fixture();
    assert.deepEqual(missedBy(f, ['%4\u200b0', '%\u00ad40', '%4\ufe0f0', '%4\x1b[1m0'].map((at) => ['someone', at, 'real-host.org'].join('')), /matches the pattern/), []);
    writeFileSync(join(f.src, LOCAL_LIST), 'Quillon\n');
    refused(f, /commit message, line 1: matches a name/, { extra: ['--message', 'Qu%6\u200b9llon'] });
  });

  it('a character reference as HTML reads it: 128 to 159, and names with no semicolon', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Lušel\nVexléy\nŒrsted\nÉmile Quillon\nVexlé\nStraße\n');
    assert.deepEqual(missedBy(f, ['Lu&#154;el', 'Lu&#x9A;el', 'Lu&#154el', '&#140;rsted', 'Vexl&eacute', 'Vexl&eacute!', 'Vexl&eacutey', 'Vexl&eacute;y', '&Eacutemile Quillon', '&Eacutemile; Quillon', 'Stra&szlige'],
      /matches a name/), []);
  });

  it('a name in a web address whose "&" starts like an entity, or whose "%" is only a sign', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Shyla Quillon\nEthan Vexley\nAda Vexley\n');
    assert.deepEqual(missedBy(f, ['https://example.com/?q=1&shyla%20quillon=2', '?q=1&ethan%20vexley', '?q=1&ethan&#32;vexley', '?q=1&amp;shyla%20quillon', '100%Ada&nbsp;Vexley'], /matches a name/), []);
  });

  it('a name or address in a web address after an "&" that HTML may read as a letter or a sign', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Thorn Vexléy\nRegquillon\nLtquillon\n');
    assert.deepEqual(missedBy(f, ['?q=1&thorn_vexl&#233;y=2', '?q=1&thorn%5Fvexl&#233;y=2', '?q=1&regquill&#111;n', '?q=1&ltquill&#111;n', '[a](https://example.com/?q=1&thorn_vexl&#233;y=2)'], /matches a name/), []);
    const g = fixture();
    assert.deepEqual(missedBy(g, ['&#64;', '&commat;', '%40'].map((at) => ['?q=1&reg', at, 'real-host.org=2'].join('')), /matches the pattern/), []);
  });

  it('a letter or a digit among the signs HTML reads with no semicolon', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Mª Quillon\nNº Vexley\nµnorveta\nOrsted²\nOrsted³\nOrsted¹\nOrsted½\nOrsted¼\nOrsted¾\n');
    assert.deepEqual(missedBy(f, ['M&ordf Quillon', 'M&ordfQuillon', 'N&ordm%20Vexley', '&micronorveta', 'Orsted&sup2', 'Orsted&sup3', 'Orsted&sup1', 'Orsted&frac12', 'Orsted&frac14', 'Orsted&frac34'], /matches a name/), []);
  });

  // Each of these was found by an earlier reading that a later one replaced, or would have.
  it('a name found by reading a code as nothing or as a space, as well as by what it shows', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Quillon\nM Vexley\n');
    assert.deepEqual(missedBy(f, ['Qu&#134;illon', 'M&ordf Vexley', 'M&sup2 Vexley', 'M &shyx; Vexley'], /matches a name/), []);
    refused(f, /has the entity &ordf;, which the scan cannot read/, { extra: ['--message', ['a M&ordf', '; b'].join('')] });
  });

  it('an escape character that starts no complete colour code', () => {
    const texts = ['\x1b[', '\x1b[1', '\x1b[1;31', '\x1b[2J', '\x1b[H', '\x1b[?25h', '\x1b[>4m', '\x1b[1 m', '\x1b[3\u200b1m', '\x1b[1m \x1b['];
    const f = fixture();
    assert.deepEqual(missedBy(f, texts, /./).length, texts.length, 'reported for the file, with no line');
    const r = run(f);
    assert.deepEqual(texts.filter((_, i) => !r.stderr.includes(`kit/n${String(i).padStart(2, '0')}.txt: not plain text: it has the control character U+001B`)), []);
    const g = fixture();
    put(g.src, { 'kit/b.txt': `\x1b[m\x1b[0m\x1b[1;31m\x1b[38;5;12m\x1b[38:2${pair}1:2:3m x\n` });
    commit(g.src, 'colours');
    refused(g, /kit\/b\.txt:1: matches the pattern/);
    put(g.src, { 'kit/b.txt': '\x1b[m\x1b[0m\x1b[1;31m\x1b[38;5;12m x\n' });
    commit(g.src, 'colours without adjacent colons');
    ok(g);
  });

  // The scan catches accidents, not disguise. It reads a backslash as a backslash.
  it('but a string escape is not decoded, and refuses nothing', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Ada Vexley\nNorveta\n');
    put(f.src, { 'kit/b.txt': ['"\\n{name}"', ['Vexl', '\\N', '{LATIN SMALL LETTER E}', 'y'].join(''), 'Ada\\x20Vexley', 'Ada\\u0020Vexley', 'Ada\\040Vexley', 'Nor\\veta', 'Nor\\\nveta',
      'printf "you@example.com\\nyou@example.org\\r\\n" /\\nyou@example\\.com\\n/', ''].join('\n') });
    commit(f.src, 'escapes');
    ok(f);
    // A name as written is found, whatever escapes stand around it.
    const next = { src: f.src, target: join(dirname(f.target), 'public-next') };
    assert.deepEqual(missedBy(next, ['"\\tAda Vexley\\n"', '"by\\nNorveta\\n"', '\\x20Ada Vexley\\x20'], /matches a name/), []);
    assert.deepEqual(missedBy(next, [['"\\nsomeone', 'real-host.org\\n"'].join('@')], /matches the pattern/), []);
  });

  it('says in its help what the scan does not promise', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8', env: ENV });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /accidents, not disguise/);
    assert.match(r.stdout, /read the exported folder before you publish it/i);
  });

  it('but ordinary emoji and soft hyphens export, byte for byte', () => {
    const f = fixture();
    const text = '👨\u200d👩\u200d👧 ❤\ufe0f 1\ufe0f\u20e3 🏳\ufe0f\u200d🌈 hy\u00adphen\n';
    put(f.src, { 'kit/b.txt': text, 'kit/c.md': text });
    commit(f.src, 'emoji');
    ok(f, { extra: ['--message', text.trim()] });
    assert.equal(readFileSync(join(f.target, 'kit/b.txt'), 'utf8'), text);
  });

  it('reads very long lines quickly', () => {
    const f = fixture();
    writeFileSync(join(f.src, LOCAL_LIST), 'Ada Vexley\n');
    put(f.src, {
      'kit/long.txt': `${'Ada &amp;%20 \\n '.repeat(13000)}\n`,
      'kit/long.md': `\`\`\`\n${' '.repeat(200000)}x\n\`\`\`\n`,
    });
    commit(f.src, 'long');
    const start = Date.now();
    ok(f);
    put(f.src, { 'kit/long.txt': `${'Ada Vexle '.repeat(20000)}Ada_Vexley\n` });
    commit(f.src, 'long and named');
    refused({ src: f.src, target: join(dirname(f.target), 'public-next') }, /kit\/long\.txt:1: matches a name/);
    assert.ok(Date.now() - start < 15000, `${Date.now() - start} ms`);
  });

  it('a local list whose lines or names it could misread', () => {
    const f = fixture();
    for (const list of ['OneName\rOtherName\r', '# made up\rOneName\n', 'OneName\u2028OtherName\n', '\x1b[1mOneName\x1b[0m\n']) {
      writeFileSync(join(f.src, LOCAL_LIST), list);
      refused(f, /local list.*one name per line/);
    }
    for (const list of ['OneName\r\nOtherName\r\n', '\ufeffOneName\nOtherName']) {
      writeFileSync(join(f.src, LOCAL_LIST), list);
      for (const name of ['OneName', 'OtherName']) refused(f, /commit message/, { extra: ['--message', name] });
    }
    const g = fixture();
    put(g.src, { [PATTERNS]: 'no-such-text\rno-other-text\n' });
    commit(g.src, 'rules');
    refused(g, /personal-data-patterns\.txt.*one.*per line/);
  });

  it('a kind of file the link check does not know, whatever is in it', () => {
    for (const name of ['c.html', 'c.svg', 'c.xml', 'c.mdx', 'c.rst', 'c.css', 'c.ipynb', 'c.unknown', 'README.en']) {
      const f = fixture();
      put(f.src, { [`kit/${name}`]: 'x\n' });
      commit(f.src, 'kind');
      refused(f, /a kind of file.*does not know/);
    }
  });

  it('an author address that is not a GitHub noreply address', () => {
    const f = fixture();
    for (const email of ['you@example.com', `${EMAIL}.example.com`, `x ${EMAIL}`, '']) refused(f, /noreply/, { email });
  });

  it('a target that already exists is refused', () => {
    const f = fixture();
    ok(f);
    // Copy the old commits in, with no branch naming them.
    const pack = execFileSync('git', ['pack-objects', '--revs', '--stdout', '-q'], { cwd: f.src, input: 'HEAD\n', env: ENV });
    execFileSync('git', ['unpack-objects', '-q'], { cwd: f.target, input: pack, env: ENV });
    refused(f, /already exists/);
    refused({ src: f.src, target: f.src }, /already exists/);
  });

  it('a target that is an existing file, empty folder or missing parent', () => {
    const f = fixture();
    mkdirSync(f.target);
    writeFileSync(join(f.target, 'mine.txt'), 'x');
    refused(f, /already exists/);
    rmSync(f.target, { recursive: true });
    writeFileSync(f.target, 'file');
    refused(f, /already exists/);
    rmSync(f.target);
    const missing = { src: f.src, target: join(f.target, 'child') };
    const r = run(missing);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is not a folder/);
    assert.equal(existsSync(missing.target), false);
  });

  it('a link in a shipped file to a file that does not ship', () => {
    for (const link of ['[spec](../docs/plans/v1/spec.md#why)', '[plans](../docs/plans/)', '[s]: ../docs/plans/v1/spec.md',
      '[conf](/.nakama.conf)', '[gone](../docs/plans/gone.md)']) {
      const f = fixture();
      put(f.src, { 'kit/c.md': `x\n${link}\n` });
      commit(f.src, 'link');
      refused(f, /kit\/c\.md:2.*does not ship/);
    }
  });
});

describe('export-public: which links it reads', () => {
  const tracked = ['docs/plans/a b.md', 'docs/notes/n.md', 'docs/agents/a.md', 'kit/ok.md'];
  const count = (path, text) => Math.min(1, linksThatDoNotShip(path, text, tracked).length);

  it('finds a link that wraps, is percent-encoded or is in angle brackets', () => {
    for (const text of ['[a\nb](../docs/notes/n.md)', '[a](\n  ../docs/notes/n.md)', '> [a](\n> ../docs/notes/n.md)', '[a]:\n  ../docs/notes/n.md',
      '[a](\r\n../docs/notes/n.md)', '[a](../docs/%70lans/x.md)', '[a](%2e%2e/docs%2Fnotes/n.md#x)', '[a](<../docs/plans/a b.md>)',
      '[a]: <../docs/plans/a b.md>']) {
      assert.equal(count('kit/c.md', text), 1, text);
    }
  });

  it('finds a link written with character references or backslashes', () => {
    for (const path of ['kit/c.md', 'kit/C.MD']) {
      for (const link of ['../docs/&#110;otes/n.md', '../docs/&#x6E;otes/n.md', '../docs/&#X6e;otes/n.md', '../docs/&#110otes/n.md', '&period;&period;&sol;docs/notes/n.md',
        '../docs/&#37;6eotes/n.md', '../docs/notes/n.md&#35;top', '../docs/no&#10;tes/n.md', '\\.\\./docs\\/notes/n.md',
        // A name the check does not know could stand for anything.
        '../docs/&nosuch;/n.md']) {
        for (const text of [`[a](${link})`, `[a]: ${link}`]) assert.equal(count(path, text), 1, text);
      }
      for (const link of ['https&colon;//example.com/docs/plans/x.md', 'ok.md?a=1&amp;b=2', 'ok&period;md', '../docs/&amp;#110;otes/n.md', 'R&D.md']) {
        assert.equal(count(path, `[a](${link})`), 0, link);
      }
    }
  });

  it('finds a Markdown link or definition inside any container', () => {
    const to = '../docs/notes/n.md';
    for (const text of ['- [s]: TO', '* [s]: TO', '1. [s]: TO', '2) - > [s]: TO', '- a\n\n  [s]: TO', '- [s]:\n  TO', '> - [s]:\n>   TO', '> 1. [s](\n>    TO)',
      '[a\\]b]: TO', '[a\nb]: TO', '[^1]: [s](TO)', '| [s](TO) |', '[![i](ok.png)](TO)', '![i](TO)', '[s](TO "title")', '[s]: <TO> "title"']) {
      assert.equal(count('kit/c.md', text.replace('TO', to)), 1, text);
    }
  });

  it('finds a link whatever stands around it', () => {
    const to = '../docs/notes/n.md';
    for (const text of ['<https:TO>', '`[a](TO)`', '```\n[a](TO)\n```', '<!-- [a](TO) -->', '[a](x/%2e%2e/TO)', '[a](https:TO)', '[a](http:TO)', '[[TO]]', '[[TO|text]]', '[[text|TO]]']) {
      assert.equal(count('kit/c.md', text.replace('TO', to)), 1, text);
    }
  });

  it('refuses a link it cannot read, or that a renderer could read another way', () => {
    for (const text of ['[a](data:text/html,x)', '[a]: javascript:go()', '<file:../docs/notes/n.md>', '[a](https://[x)', '```mermaid\nclick A "../docs/notes/n.md"\n```', '$\\href{../docs/notes/n.md}{x}$',
      '[[ok&#124;../docs/notes/n.md]]', '[[ok [[../docs/notes/n.md]]', '[[[../docs/notes/n.md]]]', '<https:../docs/notes/n.md?\u00a0>', '[a](h&#9;ttp:../docs/notes/n.md)',
      '[a](../docs/notes/\\&#46;&#46;/ok.md)', '[a](../docs/notes/&#46&#46/ok.md)', '[a](../docs/notes/&#0000000046;/ok.md)', '[a](../docs/notes/x\\\\..\\\\..\\\\ok.md)', '[a](..\\docs/notes/n.md)',
      '[a](../docs/notes/%2e%2e%2fagents/a.md)', '[a](../docs/notes%2f..%2fagents/a.md)', '[a](../docs/notes%5cn.md)', '> [a](\n> -/../../docs/notes/n.md)', '[a](ok.md&#63)', '[a](ok.md?&nosuch;)',
      '[a](ok.md){: href="../docs/notes/n.md"}', '[a](ok.md){href=../docs/notes/n.md}']) {
      assert.equal(count('kit/c.md', text), 1, text);
    }
  });

  it('refuses a link with a space other than a plain one, or an invisible character, wherever it stands', () => {
    const to = '../docs/notes/n.md';
    for (const code of ['00a0', '1680', '2003', '2028', '2029', '202f', '205f', '3000', 'feff', '200b', '2060', '00ad', '034f', 'fe0f', 'fe00', 'e0100', '115f', '3164', '180b', '180e', '17b4', '2065', '0085']) {
      const c = String.fromCodePoint(parseInt(code, 16));
      for (const text of ['[a](CTO)', '[a]( CTO)', '[a](C TO)', '[a](\nCTO)', '[a](TOC)', '[a](<CTO>)', '[a](<TOC>)', '[a]: CTO', '[a]:CTO', '[a]:\n  CTO', '[a]: <CTO>', '![a](CTO)', '> [a](\n> CTO)', '[[CTO]]', '[[a|CTO]]',
        `[a](&#x${code};TO)`, `[a]: &#x${code};TO`, `[[a|&#x${code};TO]]`, '<https:CTO>']) {
        assert.equal(count('kit/c.md', text.replaceAll('C', c).replace('TO', to)), 1, `${code} ${text}`);
      }
    }
    for (const text of ['[a](&nbsp;TO)', '[a](&ZeroWidthSpace;TO)', '[a](&#32;TO)', '[a](<  TO>)', ['[a](&', 'constructor;TO)'].join('')]) assert.equal(count('kit/c.md', text.replace('TO', to)), 1, text);
    for (const text of ['[a\u00a0b](ok.md)\u00a0c', '[a](  ok.md  "b\u00a0c")', 'a\u00a0[b](ok.md)']) assert.equal(count('kit/c.md', text), 0, text);
  });

  it('passes the links and text a Markdown page uses', () => {
    for (const text of ['a < b = c', 'a <3 b', '[a](ok.md?a=1&b=2)', '[a](a\\_b.md)', '[a](mailto:you@example.com)', '<https://example.com/docs/notes/>', 'if [[ -f ok.md ]]']) {
      assert.deepEqual(linksThatDoNotShip('kit/c.md', text, tracked), [], text);
    }
  });

  it('reports the line a link is on', () => {
    assert.match(linksThatDoNotShip('kit/c.md', 'a\r\n\r\n- b\r\n- [s]: ../docs/notes/n.md\r\n', tracked)[0], /^kit\/c\.md:4: links to docs\/notes\/n\.md,/);
  });

  it('passes a private path that is only text', () => {
    for (const text of ['See `docs/plans/x.md` and docs/notes/.', '- docs/notes/n.md', 'a < b, [x] docs/notes/n.md', '[a] (../docs/notes/n.md)', '`<docs/notes/n.md>`']) {
      assert.equal(count('kit/c.md', text), 0, text);
    }
  });

  it('passes shipped files, outside links, dead links and a stray percent sign', () => {
    for (const text of ['[a](\nok.md)', '[a](o%6b.md)', '[a](100%.md)', '[a](https://example.com/docs/plans/x.md)', '[a]:\n\ndocs/plans/ is private']) {
      assert.equal(count('kit/c.md', text), 0, text);
    }
  });
});

describe('export-public: raw HTML in Markdown', () => {
  const check = (text, path = 'kit/c.md') => linksThatDoNotShip(path, text, ['docs/notes/n.md', 'docs/agents/a.md', 'kit/ok.md']);
  const refusedAt = (text, line) => assert.match(check(text).join('\n'), new RegExp(`^kit/c\\.md:${line}: has `, 'm'), text);
  const LIVE = '<a href="../docs/notes/n.md">';

  it('refuses both findings of the last review', () => {
    assert.notDeepEqual(check('<img srcset="ok.png q/r,x/y,z/../../../notes/n.md 2x">', 'docs/agents/a.md'), []);
    assert.notDeepEqual(check('<https:a?b=/style=background:url(../docs/notes/n.md)>'), []);
    assert.notDeepEqual(check('<div>\n<https:a?b=/style=background:url(../docs/notes/n.md)>\n</div>'), []);
  });

  it('refuses every tag but a bare placeholder, with its line', () => {
    for (const tag of ['<br>', '<br/>', '<BR>', '<p align="center">', '<details>', '<summary>', '<base>', '<svg>', '<math>', '<script>', '<plaintext>', '<a>', '<a\nid>', '<img src="ok.md">', LIVE,
      '</p>', '</role>', '</', '<?php ?>', '<!DOCTYPE html>', '<![CDATA[x]]>', '<!x>', '<role id="x">', '<role id=x>', '<role style = x>', '<role "x">', "<role's>", '<role', '<a/b>', '<a,b>', '<a:b>',
      '<docs/<feature>/x.md>', '<https://example.com/?a=b>', '<https://example.com/`x>', '<x:`b> `', '<x`y@example.com> `', '\\<br>']) {
      refusedAt(`one\n\ntwo ${tag}\n`, 3);
    }
    // The ">" is the mark of the quote, not the end of the tag.
    refusedAt('> x <role\n> style="x">', 1);
  });

  it('passes bare placeholders', () => {
    for (const text of ['You are the <role>: read', '<cwd>', '# Brief: <WAVE-ID> (<TICKETS-SHORT>), <DATE>', 'docs/plans/<feature>/issues', '- x: <risky: reason | not risky>. <blocked by / runs beside …>',
      '<One line per ticket: path,\nrisky (guardrail, `land`) or not.>', '<name>=<value>', '<…>', '<harness:model>']) {
      assert.deepEqual(check(text), [], text);
    }
  });

  it('refuses a placeholder with an attribute', () => {
    for (const tag of ['<kit-template hidden>', '<kit-template\thidden>', '<kit-template\nhidden>', '<kit-template hidden inert>', '<kit-template hidden/>', '<kit-template/hidden>', '<kit-template / hidden>',
      '<kit-template :hidden>', '<kit-template _x.y-z>', '<role disabled>', '<kit-template >', '<kit-template/>', '<kit-template\u00a0hidden>', '<your name>']) refusedAt(`one\n\ntwo ${tag}\n`, 3);
    // Elsewhere on a line it starts none, so a web address is only a link.
    for (const text of ['See <role> at <https://example.com/>', '<role> at <https://example.com/>', '- <role>: <https://example.com/>', 'See <role>\nat <https://example.com/>', '<role>, or\n<https://example.com/>',
      '<https://example.com/>\n<https://example.com/a>', 'See <role> at <note: a, b>', '<role> <https://example.com/>', '| <role> | <https://example.com/> |', '<role>\n\nSee <https://example.com/>']) assert.deepEqual(check(text), [], text);
    for (const text of ['<role> \t\n<https://example.com/>', '1. <role>\n   <https://example.com/>', '[^a]: <role>\n<https://example.com/>', 'a\r<role>\r<https://example.com/>', 'See <role>\n<role>\nat <https://example.com/>',
      'See <role> at <kit-template hidden>']) assert.notDeepEqual(check(text), [], text);
    // Alone on its line a bare placeholder starts HTML, where any words in angle brackets are a tag.
    for (const text of ['<role>\n<note: hidden, x>', '<role>\nx\n<https://hidden>', '> <role>\n> <note hidden (x)>', '- <role>\r\n  <note hidden | x>']) assert.notDeepEqual(check(text), [], text);
    for (const text of ['<role>\n\n<note: hidden, x>', '<role>\n<harness:model> <role_name>', '<https://example.com/docs/>']) assert.deepEqual(check(text), [], text);
  });

  it('passes a web address below a heading that holds only a placeholder', () => {
    const link = '<https://example.com/>';
    for (const head of ['# <role>', '###### <role>', '  ## <role>', '#\t<role>', '> # <role>', '- # <role>', '1. > ## <role>', '# <role> #']) {
      for (const end of ['\n', '\r\n']) assert.deepEqual(check(`${head}${end}${link}${end}`), [], head);
    }
    // Any other line with only a placeholder still starts HTML, above the heading or below it.
    for (const text of [`<role>\n# <role>\n${link}`, `# <role>\n<role>\n${link}`, `# a\n<role>\n${link}`, `#. <role>\n${link}`, `> <role>\n> ${link}`]) assert.notDeepEqual(check(text), [], text);
    for (const tag of ['<br>', '<role hidden>', '<https://example.com/?a=b>']) refusedAt(`# <role>\n${tag}\n`, 2);
  });

  it('passes a comment alone on its line, and refuses any other', () => {
    for (const text of ['<!-- a: b, c. -->', 'x\n  <!-- a -->  \ny']) assert.deepEqual(check(text), [], text);
    for (const text of ['<!-- a', '<!-- a\nb -->', 'x <!-- a -->', '<!-- a --> x', `<!-- a --> \`${LIVE}\``, '- <!-- a -->', '<!-->', '<!--->', '<!-- a -- b -->', '<!-- a --!> b -->', '<!-- <br> -->',
      '<!-- ` -->', '<!--a-->', '<!-- a --->']) refusedAt(text, 1);
  });

  it('passes any tag in code that every renderer reads as code', () => {
    for (const text of [`a \`${LIVE}\` b \`</p>\``, `- \`${LIVE}\``, `| \`${LIVE}\` | b |`, `[a](ok.md) \`${LIVE}\``, `\`\`\`html\n${LIVE}\n\n<!-- a\n\`\`\``, `\`\`\`\`\n\`\`\`\n${LIVE}\n\`\`\`\n\`\`\`\``,
      `1. a\n   \`\`\`bash\n   x ${LIVE}\n\n     y\n   \`\`\`\n`, `\`\`\`\r\n${LIVE}\r\n\`\`\`\r\n`, `<role>\n\n\`${LIVE}\``]) {
      assert.deepEqual(check(text), [], text);
    }
  });

  it('refuses a file where what is code is in doubt', () => {
    for (const text of ['a ` b', 'a `b\nc` d', 'a ``b`` c', '```x``` y', '```\na', '~~~\na\n~~~', '> ```\n> a\n> ```', '- ```\n  a\n  ```', '    ```\n    a\n    ```', '\t```\na\n```', '````\na\n```', '```\na\n  ```\n```',
      '```\na\n```b\n```', '```a b\nc\n```', '```mer&#109;aid\nc\n```', '\\`a`', `\\\`${LIVE}\``, `1. a\n   \`\`\`\n${LIVE}\n   \`\`\``, `1. a\n   \`\`\`\n  b\n   \`\`\``, `<role>\n\`\`\`\n${LIVE}\n\`\`\``,
      `---\n\`\`\`\n---\n${LIVE}\n\`\`\``, '\ufeff```\na\n```']) {
      assert.notDeepEqual(check(text), [], text);
    }
  });

  it('takes only spaces and tabs for space, as Markdown does', () => {
    for (const space of ['\u00a0', '\ufeff', '\u3000', '\u2028']) {
      for (const text of [`\`\`\`\nx\n\`\`\`${space}\n\n\`\`\`\n${LIVE}\n\`\`\`\n\`\`\`\n\`\`\`\n`, `- a\n\n  \`\`\`\n${space}\n  ${LIVE}\n  \`\`\`\n`,
        `https://a.com/${space}\`b \` d \`${LIVE}\` e \``, `<x:${space}\`b> \` d \`${LIVE}\` e \``]) {
        assert.notDeepEqual(check(text), [], JSON.stringify(text));
      }
    }
    assert.deepEqual(check(`- a\n\n  \`\`\`\n \t\n  ${LIVE}\n  \`\`\` \t\n`), []);
  });

  it('reads the tags in code that a renderer could show as a page', () => {
    for (const text of [`<role>\n\`${LIVE}\``, `> - <role>\nx\n\`${LIVE}\``, `[^1]: <role>\n\`${LIVE}\``, `\ufeff<role>\n\`${LIVE}\``, `| a | b |\n|---|---|\n| \`a | ${LIVE}\` |`,
      `[a](b\`c) \` d \`${LIVE}\` e \``, `[a](\nb\`c) \` d \`${LIVE}\` e \``, `[a]: b\`c ' \` d \`${LIVE}\` e \``, `[a](b "\`") \` d \`${LIVE}\` e \``, `https://a.com/\`b \` d \`${LIVE}\` e \``, `www.a.com/\`b \` d \`${LIVE}\` e \``]) {
      assert.notDeepEqual(check(text), [], text);
    }
    for (const text of ['| a |\n|---|\n| `<b-c> | x` |', '- `<docs/<feature>/x.md>`: `<risky | not>`']) assert.deepEqual(check(text), [], text);
  });
});

describe('export-public: this repo', () => {
  it('exports the complete candidate index and records the shipped test revision', () => {
    const src = makeTempRoot('nakama-candidate-');
    const target = join(src, '..', 'public');
    git(src, 'init', '-q', '--template=');

    // Read staged blobs and modes, including this test, without changing the
    // caller's index or writing a commit or export record in the caller's repo.
    const objects = resolve(REPO_ROOT, git(REPO_ROOT, 'rev-parse', '--git-path', 'objects'));
    writeFileSync(join(src, '.git/objects/info/alternates'), `${objects}\n`);
    const source = { cwd: REPO_ROOT, env: sourceIndex ? { ...ENV, GIT_INDEX_FILE: sourceIndex } : ENV };
    const entries = execFileSync('git', ['ls-files', '--stage', '-z'], source);
    execFileSync('git', ['update-index', '-z', '--index-info'], { cwd: src, env: ENV, input: entries });
    git(src, '-c', 'user.name=Example', '-c', 'user.email=private@example.com', 'commit', '-qm', 'candidate');

    const sentinel = join(src, '..', 'sentinel');
    writeFileSync(sentinel, `Private${git(src, 'rev-parse', 'HEAD')}\n`);
    const f = { src, target };
    ok(f, { extra: ['--local-list', sentinel] });
    const path = 'test/export-public.test.mjs';
    const blob = execFileSync('git', ['rev-parse', `:${path}`], source).toString().trim();
    assert.equal(git(target, 'rev-parse', `HEAD:${path}`), blob);
    assert.equal(record(f), `${git(target, 'rev-parse', 'HEAD')}\n`);
  });

  it('no shipped file links to a file that does not ship', () => {
    const tracked = git(REPO_ROOT, 'ls-files', '-z').split('\0').filter((p) => p && existsSync(join(REPO_ROOT, p)));
    const shipped = tracked.filter((p) => shipStatus(p) === 'ships');
    const found = shipped.flatMap((p) => linksThatDoNotShip(p, readFileSync(join(REPO_ROOT, p), p.endsWith('.png') ? undefined : 'utf8'), tracked));
    assert.deepEqual(found, []);
  });
});

describe('export-public: the README drawings', () => {
  const drawings = readdirSync(join(REPO_ROOT, 'docs/images')).map((f) => `docs/images/${f}`);
  it('each drawing ships by name, with no script and no address outside itself', () => {
    assert.ok(drawings.length > 1);
    for (const path of drawings) {
      assert.equal(shipStatus(path), 'ships', path);
      if (path.endsWith('.png')) {
        const bytes = readFileSync(join(REPO_ROOT, path));
        assert.deepEqual(linksThatDoNotShip(path, bytes, [path]), [], path);
      } else {
        const text = readFileSync(join(REPO_ROOT, path), 'utf8');
        assert.deepEqual(linksThatDoNotShip(path, text, [path]), [], path);
        assert.doesNotMatch(text, /<script|<foreignObject|\son\w+=|href="(?!#)|url\((?!#)|@import/i, path);
      }
    }
  });
  it('guard: an SVG or PNG that is not named is still refused', () => {
    assert.notEqual(shipStatus('docs/images/other.svg'), 'ships');
    assert.equal(linksThatDoNotShip('docs/images/other.svg', '<svg/>', ['docs/images/other.svg']).length, 1);
    assert.notEqual(shipStatus('docs/images/other.png'), 'ships');
    assert.equal(linksThatDoNotShip('docs/images/other.png', Buffer.alloc(0), ['docs/images/other.png']).length, 1);
  });
});

describe('export-public: what a named PNG drawing may hold', () => {
  // Joined at run time, so the personal-data check does not read it as a home path.
  const HOME_TEXT = ['', 'home', 'user', 'secret'].join('/');
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data = Buffer.alloc(0)) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const kind = Buffer.from(type, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([kind, data])) >>> 0, 0);
    return Buffer.concat([len, kind, data, crc]);
  };
  const IHDR = chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
  const VALID_ZLIB = deflateSync(Buffer.from([0, 0, 0, 0]));
  const IDAT = chunk('IDAT', VALID_ZLIB);
  const IEND = chunk('IEND');
  const build = (...chunks) => Buffer.concat([SIG, ...chunks]);
  const check = (bytes) => linksThatDoNotShip('docs/images/aboard.png', bytes, []);
  const makeIhdr = (w, h, bitDepth, colourType, comp = 0, flt = 0, ilace = 0) => {
    const d = Buffer.alloc(13);
    d.writeUInt32BE(w, 0);
    d.writeUInt32BE(h, 4);
    d[8] = bitDepth;
    d[9] = colourType;
    d[10] = comp;
    d[11] = flt;
    d[12] = ilace;
    return chunk('IHDR', d);
  };

  it('passes a valid PNG with allowed chunks only', () => {
    assert.deepEqual(pngProblems(build(IHDR, IDAT, IEND)), []);
    assert.deepEqual(check(build(IHDR, chunk('IDAT', VALID_ZLIB.subarray(0, 4)), chunk('IDAT', VALID_ZLIB.subarray(4)), IEND)), []);
  });

  it('refuses PLTE and tRNS chunks (including repeated PLTE or text payloads)', () => {
    assert.ok(check(build(IHDR, chunk('PLTE', Buffer.from(`Jane Doe ${HOME_TEXT}`)), IDAT, IEND)).length > 0);
    assert.ok(check(build(IHDR, chunk('PLTE', Buffer.alloc(3)), chunk('PLTE', Buffer.alloc(3)), IDAT, IEND)).length > 0);
    assert.ok(check(build(IHDR, chunk('tRNS', Buffer.from('secret')), IDAT, IEND)).length > 0);
  });

  it('refuses invalid IHDR fields', () => {
    assert.ok(check(build(chunk('IHDR', Buffer.from('Jane Doe /hom')), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(0, 1, 8, 2), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(1, 0, 8, 2), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(4097, 1, 8, 2), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(1, 4097, 8, 2), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(1, 1, 8, 3), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(1, 1, 4, 2), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(1, 1, 8, 2, 1), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(1, 1, 8, 2, 0, 1), IDAT, IEND)).length > 0);
    assert.ok(check(build(makeIhdr(1, 1, 8, 2, 0, 0, 1), IDAT, IEND)).length > 0);
  });

  it('refuses raw text IDAT, trailing bytes after zlib stream, and text in extra IDAT', () => {
    assert.ok(check(build(IHDR, chunk('IDAT', Buffer.from(`${HOME_TEXT} name`)), IEND)).length > 0);
    assert.ok(check(build(IHDR, chunk('IDAT', Buffer.concat([VALID_ZLIB, Buffer.from(HOME_TEXT)])), IEND)).length > 0);
    assert.ok(check(build(IHDR, IDAT, chunk('IDAT', Buffer.from(HOME_TEXT)), IEND)).length > 0);
  });

  it('refuses IDAT inflating to the wrong size or invalid row filter byte', () => {
    assert.ok(check(build(IHDR, chunk('IDAT', deflateSync(Buffer.from([0, 0, 0]))), IEND)).length > 0);
    assert.ok(check(build(IHDR, chunk('IDAT', deflateSync(Buffer.from([0, 0, 0, 0, 0]))), IEND)).length > 0);
    assert.ok(check(build(IHDR, chunk('IDAT', deflateSync(Buffer.from([5, 0, 0, 0]))), IEND)).length > 0);
  });

  it('refuses a string instead of raw bytes', () => {
    assert.ok(check(build(IHDR, IDAT, IEND).toString('utf8')).length > 0);
  });

  it('refuses a bad signature or SVG disguised as PNG', () => {
    assert.ok(check(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).length > 0);
    const bad = build(IHDR, IDAT, IEND);
    bad[0] = 0x00;
    assert.ok(check(bad).length > 0);
  });

  it('refuses truncated chunks and lengths past end of file', () => {
    assert.ok(check(build(IHDR.subarray(0, 10))).length > 0);
    const over = Buffer.concat([IHDR]);
    over.writeUInt32BE(999, 0);
    assert.ok(check(build(over)).length > 0);
  });

  it('refuses metadata and unknown chunks (tEXt, iTXt, zTXt, eXIf, tIME, abCd)', () => {
    for (const type of ['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME', 'abCd']) {
      assert.ok(check(build(IHDR, chunk(type, Buffer.from('name')), IDAT, IEND)).length > 0, type);
    }
  });

  it('refuses a bad CRC on any chunk', () => {
    const bad = build(IHDR, IDAT, IEND);
    bad[bad.length - 1] ^= 0xff;
    assert.ok(check(bad).length > 0);
  });

  it('refuses missing, non-first, duplicate or wrong-length IHDR', () => {
    assert.ok(check(build(IDAT, IEND)).length > 0);
    assert.ok(check(build(IDAT, IHDR, IEND)).length > 0);
    assert.ok(check(build(IHDR, IHDR, IDAT, IEND)).length > 0);
    assert.ok(check(build(chunk('IHDR', Buffer.alloc(12)), IDAT, IEND)).length > 0);
  });

  it('refuses missing or non-contiguous IDAT chunks', () => {
    assert.ok(check(build(IHDR, IEND)).length > 0);
    assert.ok(check(build(IHDR, IDAT, chunk('PLTE', Buffer.alloc(3)), IDAT, IEND)).length > 0);
  });

  it('refuses missing IEND, non-empty IEND and trailing bytes after IEND', () => {
    assert.ok(check(build(IHDR, IDAT)).length > 0);
    assert.ok(check(build(IHDR, IDAT, chunk('IEND', Buffer.from([1])))).length > 0);
    assert.ok(check(Buffer.concat([build(IHDR, IDAT, IEND), Buffer.from('extra')])).length > 0);
  });

  it('accepts the five listed PNGs in README HTML when tracked and still refuses unlisted PNGs', () => {
    const allFive = [
      'docs/images/loop-whole-light.png',
      'docs/images/loop-whole-dark.png',
      'docs/images/loop-build-light.png',
      'docs/images/loop-build-dark.png',
      'docs/images/aboard.png',
    ];
    const listed = [
      '<picture>',
      '  <source media="(prefers-color-scheme: dark)" srcset="docs/images/loop-whole-dark.png">',
      '  <img src="docs/images/loop-whole-light.png" alt="Whole loop" width="100%">',
      '</picture>',
      '',
      '<picture>',
      '  <source media="(prefers-color-scheme: dark)" srcset="docs/images/loop-build-dark.png">',
      '  <img src="docs/images/loop-build-light.png" alt="Build loop" width="100%">',
      '</picture>',
      '',
      '<img src="docs/images/aboard.png" alt="Planned ship" width="100%">',
    ].join('\n');
    assert.deepEqual(linksThatDoNotShip('README.md', listed, allFive), []);
    assert.notDeepEqual(linksThatDoNotShip('README.md', listed, []), []);
    assert.notDeepEqual(linksThatDoNotShip('README.md', '<img src="docs/images/other.png" alt="x" width="100%">', allFive), []);
  });

  it('refuses a README that links to a listed PNG missing from the tree', () => {
    assert.notDeepEqual(linksThatDoNotShip('README.md', '<img src="docs/images/aboard.png" alt="Planned ship" width="100%">\n', []), []);
    assert.notDeepEqual(linksThatDoNotShip('README.md', '![Planned ship](docs/images/aboard.png)\n', []), []);
    const f = fixture();
    put(f.src, { 'README.md': '# Kit\n\n<img src="docs/images/aboard.png" alt="Planned ship" width="100%">\n' });
    commit(f.src, 'link missing png');
    refused(f, /aboard\.png/);
  });

  it('exports a tracked valid listed PNG intact and refuses one with iTXt', () => {
    const f = fixture();
    const clean = build(IHDR, IDAT, IEND);
    put(f.src, { 'docs/images/aboard.png': clean });
    commit(f.src, 'add clean png');
    ok(f);
    assert.deepEqual(readFileSync(join(f.target, 'docs/images/aboard.png')), clean);

    put(f.src, { 'docs/images/aboard.png': build(IHDR, chunk('iTXt', Buffer.from('Description\0\0\0\0\0hi')), IDAT, IEND) });
    commit(f.src, 'add bad png');
    refused({ src: f.src, target: `${f.target}-second` }, /disallowed PNG chunk "iTXt"/);
  });
});

describe('export-public: the HTML of the root README', () => {
  const check = (text, path = 'README.md') => linksThatDoNotShip(path, text, ['docs/images/pilot.svg', 'docs/notes/n.md']);
  const picture = '<img src="docs/images/pilot.svg" alt="A chart" width="100%">';
  const page = ['<details>', '<summary><h3>Known limits</h3> &nbsp;·&nbsp; Sharp edges</summary>', '', 'Words `<a>`.', '', '</details>', '', picture, '',
    '<table>', '<tr>', '<td>', '', '<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> Words `--cwd <folder>`.', '', '</td>', '</tr>', '</table>'].join('\n');
  it('passes the forms the README uses', () => assert.deepEqual(check(page), []));
  it('guard: refuses them in any other file', () => assert.notDeepEqual(check(page, 'kit/c.md'), []));
  it('guard: refuses another address, another attribute, another tag', () => {
    for (const bad of [picture.replace('docs/images/pilot.svg', 'docs/notes/n.md'), picture.replace('docs/images/pilot.svg', 'https://example.com/x.svg'),
      picture.replace('docs/images/pilot.svg', 'docs/images/other.svg'), picture.replace(' width', ' onerror="x" width'), '<a href="docs/notes/n.md">', '<div style="x">', '<script>',
      '<summary><b><a href="x">y</a></b></summary>', '<img align="left" src="docs/images/buoy.svg" alt="b" width="44"> <a href="x">']) {
      assert.notDeepEqual(check(`one\n\n${bad}\n`), [], bad);
    }
  });
  it('guard: refuses text sharing a block with the HTML, where code would be live', () => {
    assert.notDeepEqual(check('<details>\n`<a href="docs/notes/n.md">`\n'), []);
  });
});

describe('export-public: ways through the README HTML', () => {
  const check = (text) => linksThatDoNotShip('README.md', text, ['docs/notes/n.md']);
  const float = '<img align="left" src="docs/images/buoy.svg" alt="b" width="44">';
  const LIVE = '<script>alert(1)</script> <a href="https://evil.example">x</a> <a href="docs/notes/n.md">y</a>';

  it('refuses a fence hidden behind the floating picture (review 1)', () => {
    for (const after of ['```', '```js', '~~~', '````']) {
      assert.notDeepEqual(check(`${float} ${after}\n\n${LIVE}\n\n\`\`\`\n`), [], after);
    }
  });
  it('guard: refuses other block marks behind the floating picture', () => {
    assert.notDeepEqual(check(`${float} <!-- a\n\n${LIVE}\n`), []);
    assert.notDeepEqual(check(`${float} # <a href="x">\n`), []);
  });
  it('refuses an HTML line that ends an indented code block for GitHub only', () => {
    for (const tag of ['</table>', '</details>', '<details>']) {
      assert.notDeepEqual(check(`- item\n\n   \`\`\`\n${tag}\n\n   ${LIVE}\n\n   \`\`\`\n`), [], tag);
    }
  });
  it('guard: refuses a header block at the top that would put the two readings of code out of step', () => {
    assert.notDeepEqual(check(`---\n\`\`\`\n---\n\n\`\`\`\n\n- item\n\n   \`\`\`\n</details>\n\n   ${LIVE}\n\n   \`\`\`\n`), []);
  });
  it('refuses a carriage return that would hide a blank line inside a fixed form', () => {
    // GitHub opens a ~~~ block inside the form and closes it at the next ~~~, which the check took for code.
    assert.notDeepEqual(check(`<summary><b>a\r\r~~~\r</b></summary>\n\n\`\`\`\n~~~\n\n${LIVE}\n\`\`\`\n`), []);
  });
});

describe('export-public: what a named drawing may hold', () => {
  const svg = (inside, root = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"${root}>${inside}</svg>\n`;
  const check = (text) => linksThatDoNotShip('docs/images/pilot.svg', text, []);

  it('refuses script and outside addresses, however written (review 1)', () => {
    for (const bad of ['<script>alert(1)</script>', '<a href="https://evil.example"><text>x</text></a>', "<use href='https://evil.example/x.svg#a'/>",
      '<use xlink:href="https://evil.example/x"/>', '<use href="other.svg#a"/>', '<use href="&#104;ttps:x"/>', '<foreignObject></foreignObject>', '<image href="#a"/>',
      '<g onload="alert(1)"/>', '<g onload = "alert(1)"/>', '<SCRIPT/>', '<x:script xmlns:x="http://www.w3.org/2000/svg"/>', '<g xmlns="http://www.w3.org/1999/xhtml"/>',
      '<style>@import "x.css";</style>', '<style>a{fill:url(x.svg#a)}</style>', '<style>a{fill:URL(https:x)}</style>', '<style>a{fill:u\\72l(x)}</style>',
      '<style>a{background:image-set("x.png" 1x)}</style>', '<path fill="url( \'x\')"/>', '<![CDATA[<script/>]]>', '<!-- x -->']) {
      assert.notDeepEqual(check(svg(bad)), [], bad);
    }
    assert.notDeepEqual(check(svg('', ' onload="x"')), []);
    assert.notDeepEqual(check(`<?xml-stylesheet href="x.css"?>${svg('')}`), []);
    assert.notDeepEqual(check(`<!DOCTYPE svg SYSTEM "x.dtd">${svg('')}`), []);
    assert.notDeepEqual(check('docs/notes/n.md'), []);
    assert.notDeepEqual(check(null), []);
  });
  it('guard: passes the forms a drawing needs', () => {
    assert.deepEqual(check(svg('<title>A (small) chart</title><style>@media (max-width:560px){.a{transform:translate(1px) rotate(2deg)}}</style><defs><g id="a"/></defs><use href="#a"/><path fill="url(#a)" d="M0 0"/>')), []);
  });
});

describe('export-public: pinned skill markup', () => {
  const names = 'code-review codebase-design diagnosing-bugs domain-modeling grill-with-docs grilling improve-codebase-architecture pr prototype research tdd wayfinder writing-for-agents'.split(' ');
  it('exports the complete skill folders, including the two reviewed pages and every licence', () => {
    const f = uncommittedFixture();
    const files = {};
    for (const name of names) {
      const root = 'kit/skills/' + name;
      const folder = join(REPO_ROOT, root);
      for (const path of readdirSync(folder, { recursive: true })) {
        if (statSync(join(folder, path)).isFile()) files[root + '/' + path] = readFileSync(join(folder, path));
      }
      assert.ok(files[root + '/LICENSE']);
    }
    put(f.src, files);
    commit(f.src, 'copies');
    const result = run(f);
    assert.equal(result.status, 0, result.stderr);
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(readFileSync(join(f.target, path)), bytes, path);
  });

  for (const [name, reason, word] of [
    ['diagnosing-bugs', /the tag "<changing [YZ]>"/, 'falsifiable'],
    ['pr', /a mermaid drawing/, 'Humanlayer'],
  ]) {
    const path = 'kit/skills/' + name + '/SKILL.md';
    it(`allows only the reviewed bytes at ${path}`, () => {
      const text = readFileSync(join(REPO_ROOT, path), 'utf8');
      const check = (file, bytes) => linksThatDoNotShip(file, bytes, [file]);
      for (const changed of [text + ' ', '\ufeff' + text, text.replaceAll('\n', '\r\n')]) {
        assert.match(check(path, changed).join('\n'), reason);
      }
      assert.match(check('kit/other.md', text).join('\n'), reason);
      assert.deepEqual(check(path, text), []);
    });

    it(`refuses the export after a one-byte substitution in ${path}`, () => {
      const f = uncommittedFixture();
      const bytes = readFileSync(join(REPO_ROOT, path));
      const at = bytes.indexOf('name: ');
      assert.notEqual(at, -1);
      bytes[at] = 'N'.charCodeAt(0);
      put(f.src, { [path]: bytes });
      commit(f.src, 'one changed byte');
      refused(f, reason);
    });

    it(`still scans ${path} for personal data`, () => {
      const f = uncommittedFixture();
      put(f.src, { [path]: readFileSync(join(REPO_ROOT, path)), [LOCAL_LIST]: word + '\n' });
      commit(f.src, 'copy');
      refused(f, new RegExp(path + ':\\d+: matches a name on the local list'));
    });
  }
});

describe('doctor8: the new folder gets exclusive creates only (blocker 1)', () => {
  function otherRepo(f) {
    const dir = join(f.src, '../other');
    mkdirSync(dir);
    git(dir, 'init', '-q');
    git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/work');
    git(dir, 'config', 'core.logAllRefUpdates', 'true');
    put(dir, { VERSION: 'theirs\n' });
    commit(dir, 'theirs');
    return dir;
  }
  // Another writer's move, as code for the preload. `other` is a repo of theirs.
  const moves = (other) => ({
    'a link to another repo': `fs.rmSync(join(target, '.git'), { recursive: true, force: true }); fs.symlinkSync(${JSON.stringify(join(other, '.git'))}, join(target, '.git'))`,
    'a Git pointer file': `fs.rmSync(join(target, '.git'), { recursive: true, force: true }); write(join(target, '.git'), 'gitdir: ' + ${JSON.stringify(join(other, '.git'))} + '\\n')`,
    'their own git init': `spawn('git', ['init', '-q', '-b', 'theirs', target], {});
      write(temp + '/theirs', fs.readFileSync(join(target, '.git/HEAD'), 'utf8') + fs.readFileSync(join(target, '.git/config'), 'utf8'))`,
    'their own index': `fs.mkdirSync(join(target, '.git'), { recursive: true }); write(join(target, '.git/index'), 'their index\\n')`,
  });
  const moments = {
    'right after the folder is made': (act) => `
      const make = fs.mkdirSync;
      fs.mkdirSync = (path, ...rest) => { const made = make(path, ...rest); if (path === target) act(); return made; };
    `,
    // Whoever makes the first change inside .git: a Git command that names the
    // new folder, or the script itself.
    'at the first change inside .git': () => `
      cp.spawnSync = (cmd, args, options) => {
        const named = options.cwd === target || options.env?.GIT_DIR === join(target, '.git');
        if (named && !args.includes('rev-parse')) act();
        return spawn(cmd, args, options);
      };
      fs.writeFileSync = (path, ...rest) => {
        if (String(path).startsWith(join(target, '.git') + '/')) act();
        return write(path, ...rest);
      };
    `,
  };
  const preload = (move, moment) => `
    const write = fs.writeFileSync;
    let acted = false;
    const act = () => { if (!acted) { acted = true; ${move}; mark('acted'); } };
    ${moment('act')}
  `;

  it('runs no Git command that writes in the new folder', () => {
    const f = fixture();
    const r = probeExport(f, `
      cp.spawnSync = (cmd, args, options) => {
        const named = options.cwd === target || options.env?.GIT_DIR === join(target, '.git');
        if (named && !args.includes('rev-parse')) mark('named ' + args.slice(7).join(' '));
        return spawn(cmd, args, options);
      };
    `);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.trace.split('\n').filter((line) => line.startsWith('named ')), []);
    assert.equal(git(f.target, 'status', '--porcelain'), '');
    git(f.target, 'fsck', '--full', '--strict');
  });

  for (const moment of Object.keys(moments)) {
    for (const move of ['a link to another repo', 'a Git pointer file', 'their own git init', 'their own index']) {
      it(`changes nothing of another writer's: ${move} ${moment}`, () => {
        const f = fixture();
        const other = otherRepo(f);
        const before = snapshot(other);
        const r = probeExport(f, preload(moves(other)[move], moments[moment]));
        assert.match(r.trace, /acted/, r.stderr);
        assert.deepEqual(snapshot(other), before);
        if (move === 'their own git init') {
          assert.equal(readFileSync(join(f.target, '.git/HEAD'), 'utf8') + readFileSync(join(f.target, '.git/config'), 'utf8'),
            readFileSync(join(f.src, '../scratch/theirs'), 'utf8'));
        }
        if (move === 'their own index') assert.equal(readFileSync(join(f.target, '.git/index'), 'utf8'), 'their index\n');
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stderr, /Partial publication/);
      });
    }
  }

  it('does not report success when .git is swapped for a link during installation', () => {
    const f = fixture();
    const other = otherRepo(f);
    const tip = git(other, 'rev-parse', 'HEAD');
    const head = readFileSync(join(other, '.git/HEAD'), 'utf8');
    const config = readFileSync(join(other, '.git/config'), 'utf8');
    const r = probeExport(f, `
      const write = fs.writeFileSync;
      let acted = false;
      fs.writeFileSync = (path, ...rest) => {
        if (!acted && path === join(target, 'VERSION')) {
          acted = true;
          fs.rmSync(join(target, '.git'), { recursive: true, force: true });
          fs.symlinkSync(${JSON.stringify(join(other, '.git'))}, join(target, '.git'));
          mark('acted');
        }
        return write(path, ...rest);
      };
    `);
    assert.match(r.trace, /acted/, r.stderr);
    assert.equal(git(other, 'rev-parse', 'refs/heads/work'), tip);
    assert.equal(readFileSync(join(other, '.git/HEAD'), 'utf8'), head);
    assert.equal(readFileSync(join(other, '.git/config'), 'utf8'), config);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /Partial publication/);
  });

  for (const file of ['VERSION', 'LICENSE']) {
    it(`keeps ${file} saved just before the exporter writes it`, () => {
      const f = fixture();
      put(f.src, { LICENSE: 'MIT\n' });
      commit(f.src, 'add license');
      const r = probeExport(f, `
        const write = fs.writeFileSync;
        fs.writeFileSync = (path, ...rest) => {
          if (path === join(target, '${file}')) { write(path, 'mine\\n'); mark('acted'); }
          return write(path, ...rest);
        };
      `);
      assert.match(r.trace, /acted/, r.stderr);
      assert.equal(readFileSync(join(f.target, file), 'utf8'), 'mine\n');
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Partial publication/);
    });
  }
});

describe('doctor8: first-export guards brought back (blocker 2)', () => {
  // One failed lookup, then everything works again: scratch must stay, and be named.
  const faults = {
    'the temp parent after packing': `path === temp && packed`,
    'the new folder once it exists': `path === target`,
    'the walk up from the new folder': `path === target && new Error().stack.includes('at within')`,
    'the nested checkout folder': `packed && path === nested`,
  };
  for (const [fault, when] of Object.entries(faults)) {
    it(`keeps and names all scratch after a failed lookup of ${fault}`, () => {
      const f = fixture();
      const r = probeExport(f, `
        const stat = fs.statSync;
        let packed = false, fired = false, nested;
        const active = new Set();
        after('pack-objects', () => { packed = true; });
        fs.mkdtempSync = prefix => {
          const dir = create(prefix);
          active.add(dir);
          if (packed) nested = dir;
          return dir;
        };
        fs.rmSync = (path, opts) => {
          if (fired && opts?.recursive) mark('removed ' + path);
          active.delete(path);
          return remove(path, opts);
        };
        fs.statSync = (path, ...args) => {
          if (!fired && (${when})) {
            fired = true;
            for (const dir of active) mark('active ' + dir);
            throw Error('lookup EIO');
          }
          return stat(path, ...args);
        };
      `);
      const active = [...r.trace.matchAll(/^active (.+)$/gm)].map((m) => m[1]);
      assert.ok(active.length > 0, r.trace + r.stderr);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /lookup EIO/);
      assert.doesNotMatch(r.trace, /^removed/m);
      for (const dir of active) {
        assert.ok(existsSync(dir), dir);
        assert.ok(r.stderr.includes(dir), r.stderr);
      }
    });
  }

  // HEAD advances by a Git command or by the script's own write, whichever it uses.
  const afterAdvance = (act) => `
    const write = fs.writeFileSync;
    after('update-ref', () => { ${act} });
    fs.writeFileSync = (path, ...rest) => {
      const result = write(path, ...rest);
      if (path === join(target, '.git/refs/heads/main')) { ${act} }
      return result;
    };
  `;
  for (const fault of ['a failure', 'a failure and a cleanup fault']) {
    it(`reports the advanced tip after ${fault}`, () => {
      const f = fixture();
      const r = probeExport(f, `
        let failed = false;
        ${afterAdvance("failed = true; mark('acted'); throw Error('late fault');")}
        fs.rmSync = (path, opts) => {
          if (failed && opts?.recursive && '${fault}'.includes('cleanup')) { mark('cleanup ' + path); throw Error('scratch cleanup fault'); }
          return remove(path, opts);
        };
      `);
      assert.match(r.trace, /acted/, r.stderr);
      assert.equal(r.status, 1);
      const tip = git(f.target, 'rev-parse', 'HEAD');
      assert.ok(r.stderr.includes(`HEAD advanced to ${tip}`), r.stderr);
      assert.match(r.stderr, /late fault/);
      assert.ok(r.stderr.includes(f.target), r.stderr);
      assert.match(r.stderr, /nakama-exports/);
      assert.equal(record(f), tip + '\n');
      if (fault.includes('cleanup')) {
        assert.match(r.stderr, /scratch cleanup fault/);
        for (const [, dir] of r.trace.matchAll(/^cleanup (.+)$/gm)) assert.ok(r.stderr.includes(`Inspect retained scratch at ${dir}`), r.stderr);
      }
    });
  }

  it('reports a cleanup fault after a complete publication, with the scratch path', () => {
    const f = fixture();
    const r = probeExport(f, `
      let armed = false;
      after('pack-objects', () => { armed = true; });
      fs.rmSync = (path, opts) => {
        if (armed && opts?.recursive && fs.existsSync(join(path, 'stage.git'))) { mark('cleanup ' + path); throw Error('scratch cleanup fault'); }
        return remove(path, opts);
      };
    `);
    const dir = r.trace.match(/^cleanup (.+)$/m)?.[1];
    assert.ok(dir, r.trace + r.stderr);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Partial publication/);
    assert.ok(r.stderr.includes(`HEAD advanced to ${git(f.target, 'rev-parse', 'HEAD')}`), r.stderr);
    assert.ok(r.stderr.includes(`Inspect retained scratch at ${dir}`), r.stderr);
    assert.match(r.stderr, /scratch cleanup fault/);
  });

  it('reports a tip another writer put there, not its own', () => {
    const f = fixture();
    const other = '1'.repeat(40);
    const r = probeExport(f, `
      const write = fs.writeFileSync, launch = cp.spawnSync;
      const ref = join(target, '.git/refs/heads/main');
      let acted = false;
      const act = () => { if (!acted) { acted = true; write(ref, '${other}\\n'); mark('acted'); } };
      cp.spawnSync = (cmd, args, options) => { if (args.includes('update-ref')) act(); return launch(cmd, args, options); };
      fs.writeFileSync = (path, ...rest) => { if (path === ref) act(); return write(path, ...rest); };
    `);
    assert.match(r.trace, /acted/, r.stderr);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(`HEAD now points to ${other}`), r.stderr);
    assert.equal(readFileSync(join(f.target, '.git/refs/heads/main'), 'utf8'), other + '\n');
  });

  it('says it cannot verify HEAD when the lookup after a late failure fails too', () => {
    const f = fixture();
    const r = probeExport(f, `
      let failed = false;
      ${afterAdvance("failed = true; mark('acted'); throw Error('late fault');")}
      const launch = cp.spawnSync;
      cp.spawnSync = (...args) => { if (failed) throw Error('tip lookup fault'); return launch(...args); };
    `);
    assert.match(r.trace, /acted/, r.stderr);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Partial publication: late fault/);
    assert.match(r.stderr, /Cannot verify HEAD\. tip lookup fault/);
  });

  it('reports an unborn HEAD after a failure right after the record append', () => {
    const f = fixture();
    const r = probeExport(f, `
      const append = fs.appendFileSync;
      fs.appendFileSync = (path, ...args) => {
        const result = append(path, ...args);
        if (path === record) throw Error('append fault');
        return result;
      };
    `);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Partial publication: append fault/);
    assert.match(r.stderr, /HEAD unchanged/);
    assert.match(record(f), /^[a-f0-9]{40,64}\n$/);
  });
});

describe('export-public: a fault right around the exclusive mkdir (v1 462)', () => {
  it('names the output, the record, HEAD, the error and the cleanup errors when the first look at the new folder fails', () => {
    const f = fixture();
    const r = probeExport(f, `
      const stat = fs.statSync;
      let fired = false;
      fs.statSync = (path, ...args) => {
        if (!fired && path === target) { fired = true; mark('acted'); throw Error('lookup EIO'); }
        return stat(path, ...args);
      };
    `);
    assert.match(r.trace, /acted/, r.stderr);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /Partial publication: lookup EIO/);
    assert.ok(r.stderr.includes(f.target), r.stderr);
    assert.match(r.stderr, /nakama-exports/);
    assert.match(r.stderr, /Cannot verify HEAD/);
    assert.match(r.stderr, /Scratch cleanup failed\. Inspect retained scratch at /);
    assert.deepEqual(readdirSync(f.target), []);
    assert.equal(record(f), null);
  });

  it('claims no publication when the mkdir itself fails', () => {
    const f = fixture();
    const r = probeExport(f, `
      const make = fs.mkdirSync;
      fs.mkdirSync = (path, ...args) => {
        if (path === target) { mark('acted'); throw Object.assign(Error('mkdir EACCES'), { code: 'EACCES' }); }
        return make(path, ...args);
      };
    `);
    assert.match(r.trace, /acted/, r.stderr);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /mkdir EACCES/);
    assert.doesNotMatch(r.stderr, /Partial publication/);
    assert.equal(existsSync(f.target), false);
    assert.equal(record(f), null);
  });
});

describe('doctor8: more first-export guards brought back', () => {
  for (const kind of ['leaf', 'ancestor']) {
    it(`refuses ${kind === 'leaf' ? 'a leaf' : 'an ancestor'} symlink before any export activity`, () => {
      const f = fixture();
      const link = join(f.src, '../alias');
      symlinkSync(kind === 'leaf' ? f.target : dirname(f.target), link);
      const r = probeExport({ ...f, target: kind === 'leaf' ? link : join(link, 'public') }, `
        cp.spawnSync = (...args) => { mark('child'); return spawn(...args); };
        fs.mkdtempSync = prefix => { mark('scratch'); return create(prefix); };
        for (const method of ['readFileSync', 'appendFileSync', 'lstatSync']) {
          const original = fs[method];
          fs[method] = (path, ...args) => { if (path === record) mark('record'); return original(path, ...args); };
        }
      `);
      assert.equal(r.trace, 'started\n');
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Refused[\s\S]*physical path/i);
      assert.equal(existsSync(f.target), false);
      assert.equal(record(f), null);
    });
  }

  it('refuses a parent folder replaced during packing, writing in neither', () => {
    const f = fixture();
    const parent = join(f.src, '../outer');
    mkdirSync(parent);
    f.target = join(parent, 'public');
    const r = probeExport(f, `
      after('pack-objects', () => {
        fs.renameSync(join(target, '..'), join(target, '../../old'));
        fs.mkdirSync(join(target, '..'));
        mark('acted');
      });
    `);
    assert.match(r.trace, /acted/, r.stderr);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /Refused/);
    assert.deepEqual(readdirSync(parent), []);
    assert.deepEqual(readdirSync(join(parent, '../old')), []);
    assert.equal(record(f), null);
  });

  for (const [attributes, text] of [['*.txt text eol=crlf\n', 'one\ntwo\n'], ['*.txt ident\n', '$Id$\n'], ['*.txt text working-tree-encoding=UTF-16LE\n', 'one\n']]) {
    it(`installs what a clean checkout writes under ${attributes.trim()}`, () => {
      const f = fixture();
      put(f.src, { 'kit/.gitattributes': attributes });
      const id = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: f.src, input: text, encoding: 'utf8', env: ENV }).trim();
      git(f.src, 'add', '-A');
      git(f.src, 'update-index', '--add', '--cacheinfo', `100644,${id},kit/b.txt`);
      commitStaged(f.src, '-m', 'attributes');
      ok(f);
      const clone = join(f.src, '../clone');
      git(f.src, 'clone', '-q', f.target, clone);
      assert.deepEqual(readFileSync(join(f.target, 'kit/b.txt')), readFileSync(join(clone, 'kit/b.txt')));
      assert.equal(git(f.target, 'status', '--porcelain'), '');
    });
  }
});
