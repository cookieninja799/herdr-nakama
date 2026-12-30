import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveKit, rootOverride, overrideRoot, underTmp, ADAPTER_DIRS } from '../kit/scripts/kit-paths.mjs';
import { REPO_ROOT, createTempGitDir } from './helpers/scratch-repo.mjs';

function touch(root, rel, text = '{}') {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}
function scratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-paths-')));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const sourceTree = (root) => { touch(root, 'kit/scripts/dispatch.mjs', ''); touch(root, 'kit/docs/agents/staffing.json'); };
const installedTree = (root) => touch(root, 'docs/agents/staffing.json');

describe('resolveKit', () => {
  it('reads a source tree: kit/ paths', () => {
    const s = scratch();
    try {
      sourceTree(s.root);
      const k = resolveKit({ cwd: s.root, env: {}, gitTop: s.root });
      assert.equal(k.layout, 'source');
      assert.equal(k.root, s.root);
      assert.equal(k.scripts, join(s.root, 'kit/scripts'));
      assert.equal(k.staffingFile, join(s.root, 'kit/docs/agents/staffing.json'));
      assert.equal(k.adaptersDir, join(s.root, 'kit/adapters'));
      assert.equal(k.rolesDir, join(s.root, 'kit/docs/agents/roles'));
      assert.equal(k.docsDir, join(s.root, 'kit/docs/agents'));
    } finally { s.cleanup(); }
  });

  it('reads an installed tree: docs/agents and scripts paths', () => {
    const s = scratch();
    try {
      installedTree(s.root);
      const k = resolveKit({ cwd: s.root, env: {}, gitTop: s.root });
      assert.equal(k.layout, 'installed');
      assert.equal(k.scripts, join(s.root, 'scripts'));
      assert.equal(k.staffingFile, join(s.root, 'docs/agents/staffing.json'));
      assert.equal(k.adaptersDir, join(s.root, 'docs/agents/adapters'));
      assert.equal(k.rolesDir, join(s.root, 'docs/agents/roles'));
      assert.equal(k.docsDir, join(s.root, 'docs/agents'));
    } finally { s.cleanup(); }
  });

  it('installed wins when both layouts exist', () => {
    const s = scratch();
    try {
      sourceTree(s.root);
      installedTree(s.root);
      assert.equal(resolveKit({ cwd: s.root, env: {}, gitTop: s.root }).layout, 'installed');
    } finally { s.cleanup(); }
  });

  it('a source tree needs both its script and its staffing file', () => {
    const s = scratch();
    try {
      touch(s.root, 'kit/docs/agents/staffing.json');
      assert.throws(() => resolveKit({ cwd: s.root, env: {}, gitTop: s.root }), /kit\/scripts\/dispatch\.mjs/);
    } finally { s.cleanup(); }
  });

  it('neither layout: the error names both places looked at', () => {
    const s = scratch();
    try {
      assert.throws(() => resolveKit({ cwd: s.root, env: {}, gitTop: s.root }), (e) => {
        assert.match(e.message, /docs\/agents\/staffing\.json/);
        assert.match(e.message, /kit\/docs\/agents\/staffing\.json/);
        assert.ok(e.message.includes(s.root));
        return true;
      });
    } finally { s.cleanup(); }
  });

  it('root: NAKAMA_REPO_ROOT, then the git top level, then the working directory', () => {
    const a = scratch(); const b = scratch(); const c = scratch();
    try {
      installedTree(a.root); installedTree(b.root); installedTree(c.root);
      assert.equal(resolveKit({ cwd: c.root, env: { NAKAMA_REPO_ROOT: a.root }, gitTop: b.root }).root, a.root);
      assert.equal(resolveKit({ cwd: c.root, env: {}, gitTop: b.root }).root, b.root);
      assert.equal(resolveKit({ cwd: c.root, env: {} }).root, c.root);
    } finally { a.cleanup(); b.cleanup(); c.cleanup(); }
  });

  it('the shipped kit resolves from this repo as a source tree', () => {
    assert.equal(resolveKit({ cwd: REPO_ROOT, env: {}, gitTop: REPO_ROOT }).layout, 'source');
  });
});

describe('root override naming a missing path (ticket 35)', () => {
  it('resolveKit throws one clean error naming the variable and the path', () => {
    const gone = join(tmpdir(), `nakama-kp-missing-${process.pid}`);
    assert.throws(() => resolveKit({ env: { NAKAMA_REPO_ROOT: gone } }), (e) => {
      assert.equal(e.message, `NAKAMA_REPO_ROOT names a path that does not exist: ${gone}`);
      return true;
    });
  });
  it('overrideRoot returns the real path of an existing root and throws for a missing one', () => {
    const s = scratch();
    try {
      assert.equal(overrideRoot({ name: 'LAND_REPO_ROOT', value: s.root }), realpathSync(s.root));
      assert.throws(() => overrideRoot({ name: 'LAND_REPO_ROOT', value: join(s.root, 'nope') }), /^Error: LAND_REPO_ROOT names a path that does not exist: /);
    } finally { s.cleanup(); }
  });
});

describe('root override', () => {
  it('rootOverride prefers NAKAMA_REPO_ROOT, then the script alias, else null', () => {
    assert.deepEqual(rootOverride({ NAKAMA_REPO_ROOT: '/a', LAND_REPO_ROOT: '/b' }, 'LAND_REPO_ROOT'), { name: 'NAKAMA_REPO_ROOT', value: '/a' });
    assert.deepEqual(rootOverride({ LAND_REPO_ROOT: '/b' }, 'LAND_REPO_ROOT'), { name: 'LAND_REPO_ROOT', value: '/b' });
    assert.equal(rootOverride({}, 'LAND_REPO_ROOT'), null);
  });
  it('underTmp is true for the temp directory and below, false beside it', () => {
    const s = scratch();
    try {
      assert.equal(underTmp(s.root), true);
      assert.equal(underTmp(tmpdir()), true);
      assert.equal(underTmp(join(s.root, '..', '..')), false);
    } finally { s.cleanup(); }
  });
  it('names both adapter directories so land guards either layout', () => {
    assert.deepEqual([...ADAPTER_DIRS].sort(), ['docs/agents/adapters', 'kit/adapters']);
  });
});

describe('documented commands run from this repo root', () => {
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.endsWith('_REPO_ROOT')));
  // check-staffing and dispatch read the machine overlay from the git common directory.
  // Git is resolved to a temporary git directory (herdr-first 01), so these runs never
  // see this checkout's real overlay; the checks themselves still run against the
  // shipped files in this repo.
  const run = (argv, extraEnv = {}) => spawnSync(process.execPath, argv, { cwd: REPO_ROOT, encoding: 'utf8', env: { ...baseEnv, ...extraEnv } });
  for (const cmd of ['check-plans', 'check-adapters']) {
    it(`node kit/scripts/${cmd}.mjs`, () => {
      const r = run([`kit/scripts/${cmd}.mjs`]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
    });
  }
  it('node kit/scripts/check-staffing.mjs', () => {
    const g = createTempGitDir();
    try {
      const r = run(['kit/scripts/check-staffing.mjs'], { GIT_DIR: g.gitDir, GIT_WORK_TREE: REPO_ROOT });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    } finally { g.cleanup(); }
  });
  it('node kit/scripts/check-staffing.mjs reads the overlay from GIT_DIR, not from this repo', () => {
    // The redirect above must not switch the overlay off: an overlay in the temporary
    // git directory is still read, so the fix is a redirection and not a suppression.
    const g = createTempGitDir();
    try {
      writeFileSync(join(g.gitDir, 'machine-overlay.json'), JSON.stringify({ lanes: { 'no-such-lane': { machine: 'box-a' } } }));
      const r = run(['kit/scripts/check-staffing.mjs'], { GIT_DIR: g.gitDir, GIT_WORK_TREE: REPO_ROOT });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /machine overlay names lane "no-such-lane"/);
    } finally { g.cleanup(); }
  });
  it('node kit/scripts/dispatch.mjs --check reads the staffing file (rows may fail on this machine)', () => {
    // dispatch strips GIT_* from its own git runs, so the redirect goes through the
    // root override: a temporary git repo whose kit/ is this repo's kit, so the
    // shipped staffing file is the one read and the overlay is looked for in the
    // temporary git directory only.
    const g = createTempGitDir();
    try {
      symlinkSync(join(REPO_ROOT, 'kit'), join(g.dir, 'kit'));
      const r = run(['kit/scripts/dispatch.mjs', '--check'], { DISPATCH_REPO_ROOT: g.dir });
      assert.doesNotMatch(r.stderr, /no staffing file/);
      assert.match(r.stdout, /(ok|FAIL)\s+navigator row 1/);
    } finally { g.cleanup(); }
  });
});
