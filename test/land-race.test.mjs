// Ticket 51: two land runs in one checkout must not let a check run on another tree.
// Ticket 56: two land runs for different branches must never leave the shared tree torn.
// Scratch repos live under the OS temp dir (LAND_REPO_ROOT). Never the real remote.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync, chmodSync, realpathSync, readdirSync, renameSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decideLand, formatRefusals } from '../kit/scripts/land-decision.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit', 'scripts');
const LAND = join(KIT, 'land.mjs');

function sh(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
}
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}

function fixture(check = 'true', prefix = 'nakama-land-race-') {
  const base = makeTempRoot(prefix);
  const bare = join(base, 'remote.git');
  const work = join(base, 'work');
  sh(base, 'init', '-q', '--bare', bare);
  sh(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  sh(base, 'clone', '-q', bare, work);
  sh(work, 'config', 'user.name', 'Test');
  sh(work, 'config', 'user.email', 'test@example.com');
  sh(work, 'checkout', '-q', '-B', 'main');
  writeFileSync(join(work, 'a.txt'), 'a\n');
  writeFileSync(join(work, 'marker.txt'), 'main\n');
  writeFileSync(join(work, '.nakama.conf'), `check_command=${check}\n`);
  mkdirSync(join(work, 'docs', 'agents', 'adapters', 'x'), { recursive: true });
  writeFileSync(join(work, 'docs', 'agents', 'adapters', 'x', 'adapter.json'), JSON.stringify({ settings: { target: '.claude/settings.json' } }));
  sh(work, 'add', '.');
  sh(work, 'commit', '-q', '-m', 'base');
  sh(work, 'push', '-q', 'origin', 'main');
  return { base, bare, work, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

function commitOn(work, branch, file, text = 'x\n') {
  sh(work, 'switch', '-q', '-c', branch, 'main');
  writeFileSync(join(work, file), text);
  sh(work, 'add', file);
  sh(work, 'commit', '-q', '-m', `add ${file}`);
  sh(work, 'switch', '-q', 'main');
}

function logLines(f, lines) {
  const file = join(f.work, '.git', 'calls.jsonl');
  const text = lines.flat().map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })).join('\n');
  writeFileSync(file, `${text}\n`, { flag: 'a' });
}
const buildLog = (ticket = '1') => ({ id: 'b1', callee: 'shipwright', ticket, result: 'DONE shipwright x: shipped', model: 'build-1', provider: 'maker-a' });
const reviewLog = (head, ticket = '1') => {
  const id = `r${Math.random()}`;
  const base = { id, callee: 'swordsman', ticket, model: 'rev-1', provider: 'maker-b' };
  return [{ ...base, result: null }, { ...base, result: `PASS ${head}` }];
};

function land(f, ...args) {
  return spawnSync(process.execPath, [LAND, ...args], {
    cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work },
  });
}

function worktrees(work) {
  return sh(work, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => realpathSync(l.slice('worktree '.length)));
}

function assertCleaned(f) {
  assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'land/* removed');
  const listed = worktrees(f.work);
  assert.deepEqual(listed, [realpathSync(f.work)], `leftover worktree: ${listed.join(', ')}`);
  const locks = readdirSync(join(f.work, '.git')).filter((n) => n.startsWith(LOCK_NAME));
  assert.deepEqual(locks, [], `leftover checkout lock: ${locks.join(', ')}`);
}

// The checkout lock land takes in the git common directory (ticket 56).
const LOCK_NAME = 'nakama-land.lock';

// Every change in the shared checkout, untracked files included.
const porcelain = (work) => sh(work, 'status', '--porcelain');

function landAsync(f, branch, env = {}) {
  const child = spawn(process.execPath, [LAND, branch], {
    cwd: f.work, env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, ...env },
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  child.stdout.resume();
  return waitExit(child, 60000).then((r) => ({ ...r, stderr }));
}

// Two reviewed branches off main, each adding one file: t1 (one.txt) and t2 (two.txt).
function twoBranches(f) {
  commitOn(f.work, 't1', 'one.txt');
  commitOn(f.work, 't2', 'two.txt');
  logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
  logLines(f, [buildLog('2'), reviewLog(sh(f.work, 'rev-parse', 't2'), '2')]);
}

// A check command that records the commit it ran on.
const RECORD_CHECK = 'git rev-parse HEAD >> "$LAND_CHECK_LOG"';
const checkedShas = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

function waitFor(file, ms = 15000) {
  const start = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${file}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
}

function waitExit(child, ms = 20000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('land did not exit')), ms);
    child.on('exit', (code, signal) => {
      clearTimeout(t);
      resolve({ code, signal });
    });
  });
}

const good = () => ({
  branch: 'ticket-1', mainBranch: 'main', currentBranch: 'main', force: false, dirty: false,
  branchExists: true, commitsAhead: 2, mainAheadOfOrigin: false, originOnly: [],
  permissionFiles: [], check: 'pass', checkCommand: 'npm test',
  review: {
    ticket: '1', branchHead: 'abc1234def', builders: [{ model: 'build-1', provider: 'maker-a' }], unreadable: 0,
    readable: [{ verdict: 'PASS', head: 'abc1234', model: 'rev-1', provider: 'maker-b', codeChangedSince: false }],
  },
});

describe('land race (pure on-main wording)', () => {
  it('on land/* the refusal says another land is running and to wait; Fix has no git switch', () => {
    const d = decideLand({ ...good(), currentBranch: 'land/t1' });
    assert.equal(d.ok, false);
    const r = d.refusals.find((x) => x.rule === 'on-main');
    assert.ok(r, 'on-main');
    assert.match(r.why, /another land is running/i);
    assert.match(`${r.why} ${r.fix}`, /wait/i);
    assert.doesNotMatch(r.fix, /git switch/);
    assert.doesNotMatch(formatRefusals(d.refusals), /git switch/);
  });

  it('on any other branch the on-main text is unchanged', () => {
    const d = decideLand({ ...good(), currentBranch: 'other' });
    const r = d.refusals.find((x) => x.rule === 'on-main');
    assert.equal(r.why, 'the checkout is on other, not main');
    assert.equal(r.fix, 'run `git switch --no-overwrite-ignore main`, then land again.');
  });
});

describe('land race against a local bare remote', () => {
  it('while one land check is running, a second land or git switch cannot make that check read another tree, and the pushed commits are the ones the check ran on', async () => {
    const checkSrc = `
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const log = process.env.LAND_RACE_LOG;
const ready = process.env.LAND_RACE_READY;
const go = process.env.LAND_RACE_GO;
fs.writeFileSync(ready, '1');
const start = Date.now();
while (!fs.existsSync(go)) {
  if (Date.now() - start > 20000) process.exit(2);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
}
const head = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
let marker = '';
try { marker = fs.readFileSync('marker.txt', 'utf8'); } catch {}
fs.writeFileSync(log, JSON.stringify({ cwd: process.cwd(), head, sha, marker }));
`;
    const f = fixture('node check.mjs');
    try {
      writeFileSync(join(f.work, 'check.mjs'), checkSrc);
      sh(f.work, 'add', 'check.mjs');
      sh(f.work, 'commit', '-q', '-m', 'slow check');
      sh(f.work, 'push', '-q', 'origin', 'main');
      commitOn(f.work, 't1', 'marker.txt', 'ticket\n');
      sh(f.work, 'switch', '-q', '-c', 'other', 'main');
      writeFileSync(join(f.work, 'marker.txt'), 'other\n');
      sh(f.work, 'add', 'marker.txt');
      sh(f.work, 'commit', '-q', '-m', 'other');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);

      const log = join(f.base, 'check.json');
      const ready = join(f.base, 'ready');
      const go = join(f.base, 'go');
      const child = spawn(process.execPath, [LAND, 't1'], {
        cwd: f.work,
        env: {
          ...cleanEnv(),
          LAND_REPO_ROOT: f.work,
          LAND_RACE_LOG: log,
          LAND_RACE_READY: ready,
          LAND_RACE_GO: go,
        },
      });
      let stderr = '';
      child.stderr.on('data', (c) => { stderr += c; });
      waitFor(ready);

      land(f, 't1');
      sh(f.work, 'switch', '-q', 'other');
      writeFileSync(go, '1');
      const { code } = await waitExit(child);
      assert.equal(code, 0, stderr);

      const seen = JSON.parse(readFileSync(log, 'utf8'));
      assert.equal(seen.marker, 'ticket\n', `check read marker ${JSON.stringify(seen.marker)} at ${seen.cwd} HEAD ${seen.head}`);
      assert.notEqual(seen.cwd, f.work, 'check cwd is the throwaway worktree, not the shared checkout');
      assert.notEqual(seen.cwd, realpathSync(f.work), 'check cwd is the throwaway worktree, not the shared checkout');
      assert.equal(sh(f.bare, 'show', 'main:marker.txt'), 'ticket');
      assert.equal(sh(f.bare, 'rev-parse', 'main'), seen.sha, 'pushed commit is the one the check ran on');
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('check_command runs in a throwaway worktree, and the worktree plus land/* are gone after a pass', () => {
    const f = fixture('pwd > "$LAND_CHECK_CWD" && test "$(cat marker.txt)" = ticket');
    try {
      commitOn(f.work, 't1', 'marker.txt', 'ticket\n');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const cwdFile = join(f.base, 'check-cwd');
      const res = spawnSync(process.execPath, [LAND, 't1'], {
        cwd: f.work, encoding: 'utf8',
        env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, LAND_CHECK_CWD: cwdFile },
      });
      assert.equal(res.status, 0, res.stderr);
      const cwd = readFileSync(cwdFile, 'utf8').trim();
      assert.notEqual(cwd, f.work);
      assert.notEqual(cwd, realpathSync(f.work));
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('the worktree and land/* are removed after a check fail', () => {
    const f = fixture('pwd > "$LAND_CHECK_CWD"; exit 1');
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const cwdFile = join(f.base, 'check-cwd');
      const res = spawnSync(process.execPath, [LAND, 't1'], {
        cwd: f.work, encoding: 'utf8',
        env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, LAND_CHECK_CWD: cwdFile },
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /check-passes/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'main'));
      const cwd = readFileSync(cwdFile, 'utf8').trim();
      assert.notEqual(cwd, f.work, 'check cwd is the throwaway worktree');
      assert.notEqual(cwd, realpathSync(f.work), 'check cwd is the throwaway worktree');
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('the worktree and land/* are removed after a rebase conflict', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'marker.txt', 'ticket\n');
      writeFileSync(join(f.work, 'marker.txt'), 'main-moved\n');
      sh(f.work, 'add', 'marker.txt');
      sh(f.work, 'commit', '-q', '-m', 'main moves');
      sh(f.work, 'push', '-q', 'origin', 'main');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const hookLog = join(f.base, 'checkout.log');
      const hook = join(f.work, '.git', 'hooks', 'post-checkout');
      writeFileSync(hook, `#!/bin/sh\npwd >> "${hookLog}"\n`);
      chmodSync(hook, 0o755);
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /rebase-conflict/);
      const checkouts = existsSync(hookLog) ? readFileSync(hookLog, 'utf8').trim().split('\n').filter(Boolean) : [];
      const shared = realpathSync(f.work);
      assert.ok(checkouts.some((p) => p !== f.work && p !== shared), 'rebase ran in a throwaway worktree, not the shared checkout');
      assertCleaned(f);
      assert.equal(sh(f.work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    } finally { f.cleanup(); }
  });

  it('the worktree and land/* are removed after a push fail, and the shared checkout is untouched', () => {
    const f = fixture('pwd > "$LAND_CHECK_CWD"');
    try {
      commitOn(f.work, 't1', 'marker.txt', 'ticket\n');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const hook = join(f.bare, 'hooks', 'pre-receive');
      writeFileSync(hook, '#!/bin/sh\nexit 1\n');
      chmodSync(hook, 0o755);
      const cwdFile = join(f.base, 'check-cwd');
      const res = spawnSync(process.execPath, [LAND, 't1'], {
        cwd: f.work, encoding: 'utf8',
        env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, LAND_CHECK_CWD: cwdFile },
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /pushing/);
      assert.equal(sh(f.work, 'rev-parse', 'main'), before);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(porcelain(f.work), '');
      const cwd = readFileSync(cwdFile, 'utf8').trim();
      assert.notEqual(cwd, f.work, 'check cwd is the throwaway worktree');
      assert.notEqual(cwd, realpathSync(f.work), 'check cwd is the throwaway worktree');
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('every switch call has its return code checked', () => {
    const src = readFileSync(LAND, 'utf8');
    const unchecked = [];
    for (const [i, line] of src.split('\n').entries()) {
      if (!/\bswitch\b/.test(line)) continue;
      if (/^\s*\/\//.test(line)) continue;
      if (/git\('switch'/.test(line) && !/\bok\(|must\(|\.status/.test(line)) unchecked.push(`${i + 1}:${line.trim()}`);
    }
    assert.deepEqual(unchecked, [], `unchecked switch: ${unchecked.join(' | ')}`);
  });

  it('a failed switch stops land with a message', () => {
    const f = fixture();
    const bin = mkdtempSync(join(tmpdir(), 'nakama-land-git-'));
    try {
      commitOn(f.work, 't1', 'marker.txt', 'ticket\n');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      writeFileSync(join(bin, 'git'), `#!/bin/sh
# Fail the switch back to main; creating the throwaway branch still uses switch -c.
if [ "$1" = "switch" ]; then
  case " $* " in
    *" -c "*) ;;
    *)
      echo "simulated switch failure" >&2
      exit 1
      ;;
  esac
fi
exec "${realGit}" "$@"
`);
      chmodSync(join(bin, 'git'), 0o755);
      const res = spawnSync(process.execPath, [LAND, 't1'], {
        cwd: f.work, encoding: 'utf8',
        env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /switch/i);
      assert.equal(sh(f.bare, 'show', 'main:marker.txt'), 'main');
    } finally {
      rmSync(bin, { recursive: true, force: true });
      f.cleanup();
    }
  });
});

describe('concurrent lands of different branches (ticket 56)', () => {
  it('with refs/heads/main.lock held during the final step, the shared tree is clean after land exits', () => {
    const f = fixture(RECORD_CHECK);
    try {
      twoBranches(f);
      const log = join(f.base, 'checked');
      const base = sh(f.work, 'rev-parse', 'main');
      const refLock = join(f.work, '.git', 'refs', 'heads', 'main.lock');
      writeFileSync(refLock, '');
      const res = spawnSync(process.execPath, [LAND, 't1'], {
        cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, LAND_CHECK_LOG: log },
      });
      rmSync(refLock);
      assert.equal(porcelain(f.work), '', `torn tree after land (exit ${res.status}): ${res.stderr}`);
      assert.equal(sh(f.work, 'rev-parse', 'main'), base, 'local main cannot move while its ref is held');
      assert.equal(sh(f.work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
      // Origin took the checked commit; land says the shared checkout was left behind.
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(checkedShas(log), [sh(f.bare, 'rev-parse', 'main')]);
      assert.match(res.stderr, /shared checkout was not moved/);
      assertCleaned(f);

      // The next land is not refused on clean-tree, and brings the shared checkout level.
      const next = spawnSync(process.execPath, [LAND, 't2'], {
        cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, LAND_CHECK_LOG: log },
      });
      assert.equal(next.status, 0, next.stderr);
      assert.equal(sh(f.work, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'main'));
      assert.ok(existsSync(join(f.work, 'one.txt')) && existsSync(join(f.work, 'two.txt')));
      assert.equal(porcelain(f.work), '');
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  // LAND_RACE_RUNS=100 (or more) is the acceptance run; the suite keeps a short one.
  const RUNS = Number(process.env.LAND_RACE_RUNS) || 6;
  it(`two lands started together (${RUNS} runs): both land, the tree is never torn, every pushed commit was checked`, { timeout: RUNS * 60000 }, async () => {
    const bad = [];
    for (let run = 1; run <= RUNS; run += 1) {
      const f = fixture(RECORD_CHECK);
      try {
        twoBranches(f);
        const base = sh(f.work, 'rev-parse', 'main');
        const log = join(f.base, 'checked');
        const [a, b] = await Promise.all([
          landAsync(f, 't1', { LAND_CHECK_LOG: log }),
          landAsync(f, 't2', { LAND_CHECK_LOG: log }),
        ]);
        const why = [];
        const status = porcelain(f.work);
        if (status !== '') why.push(`torn tree: ${JSON.stringify(status)}`);
        if (a.code !== 0) why.push(`land t1 exit ${a.code}: ${a.stderr.trim()}`);
        if (b.code !== 0) why.push(`land t2 exit ${b.code}: ${b.stderr.trim()}`);
        const origin = sh(f.bare, 'rev-parse', 'main');
        if (sh(f.work, 'rev-parse', 'main') !== origin) why.push('local main is not origin main');
        const pushed = sh(f.bare, 'rev-list', `${base}..main`).split('\n').filter(Boolean);
        if (pushed.length !== 2) why.push(`origin holds ${pushed.length} new commit(s), not 2`);
        const checked = checkedShas(log);
        for (const sha of pushed) if (!checked.includes(sha)) why.push(`origin holds unchecked commit ${sha}`);
        for (const file of ['one.txt', 'two.txt']) if (!existsSync(join(f.work, file))) why.push(`${file} is missing from the shared checkout`);
        try { assertCleaned(f); } catch (e) { why.push(e.message); }
        if (why.length > 0) bad.push(`run ${run}: ${why.join('; ')}`);
      } finally { f.cleanup(); }
    }
    assert.deepEqual(bad, [], `${bad.length} of ${RUNS} runs went wrong`);
  });

  it('a land that loses the push rebases, checks again and lands after the winner', () => {
    const f = fixture('git rev-parse HEAD >> "$LAND_CHECK_LOG"; git log -1 --format=%P >> "$LAND_PARENT_LOG"');
    const bin = mkdtempSync(join(tmpdir(), 'nakama-land-git-'));
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
      const base = sh(f.work, 'rev-parse', 'main');
      // A winner in another clone: its commit reaches origin just before this land's first push.
      const other = join(f.base, 'other');
      sh(f.base, 'clone', '-q', f.bare, other);
      sh(other, 'config', 'user.name', 'Test');
      sh(other, 'config', 'user.email', 'test@example.com');
      writeFileSync(join(other, 'two.txt'), 'x\n');
      sh(other, 'add', 'two.txt');
      sh(other, 'commit', '-q', '-m', 'winner');
      const winner = sh(other, 'rev-parse', 'HEAD');
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      const once = join(f.base, 'winner-pushed');
      writeFileSync(join(bin, 'git'), `#!/bin/sh
if [ "$1" = "push" ] && [ ! -e "${once}" ]; then
  : > "${once}"
  "${realGit}" -C "${other}" push -q origin HEAD:main || exit 9
fi
exec "${realGit}" "$@"
`);
      chmodSync(join(bin, 'git'), 0o755);
      const log = join(f.base, 'checked');
      const parents = join(f.base, 'parents');
      const res = spawnSync(process.execPath, [LAND, 't1'], {
        cwd: f.work, encoding: 'utf8',
        env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, LAND_CHECK_LOG: log, LAND_PARENT_LOG: parents, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(res.status, 0, res.stderr);
      const origin = sh(f.bare, 'rev-parse', 'main');
      // Origin holds both commits in order: the winner, then this land's rebased commit.
      assert.deepEqual(sh(f.bare, 'rev-list', `${base}..main`).split('\n'), [origin, winner]);
      // The check ran twice: on the first rebase, then on the commit rebased onto the winner.
      const checked = checkedShas(log);
      assert.equal(checked.length, 2, `checks: ${checked.join(', ')}`);
      assert.equal(checked[1], origin, 'the pushed commit is the one the second check ran on');
      assert.deepEqual(checkedShas(parents), [base, winner]);
      assert.notEqual(sh(f.bare, 'rev-parse', 'main'), checked[0], 'the commit that lost the push never reached origin');
      assert.equal(sh(f.work, 'rev-parse', 'main'), origin);
      assert.equal(porcelain(f.work), '');
      assert.ok(existsSync(join(f.work, 'one.txt')) && existsSync(join(f.work, 'two.txt')));
      assertCleaned(f);
    } finally {
      rmSync(bin, { recursive: true, force: true });
      f.cleanup();
    }
  });

  it('a push that fails with origin unmoved never touches the shared checkout', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const hook = join(f.bare, 'hooks', 'pre-receive');
      writeFileSync(hook, '#!/bin/sh\nexit 1\n');
      chmodSync(hook, 0o755);
      // A post-checkout or reference-transaction trace would be git-version bound; the reflog is not.
      const reflog = () => sh(f.work, 'reflog', 'show', 'main', '--format=%H %gs');
      const logBefore = reflog();
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /pushing/);
      assert.equal(reflog(), logBefore, 'local main never moved, so nothing had to be moved back');
      assert.equal(porcelain(f.work), '');
      assert.equal(existsSync(join(f.work, 'one.txt')), false);
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('a checkout lock left by a dead land is taken over, and is gone afterwards', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
      const dead = spawnSync(process.execPath, ['-e', '']).pid;
      const lock = join(f.work, '.git', LOCK_NAME);
      mkdirSync(lock);
      writeFileSync(join(lock, 'pid'), `${dead}\n`);
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'main'));
      assert.equal(porcelain(f.work), '');
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('a land waits while a live process holds the checkout lock, then lands once it is released', async () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
      const base = sh(f.work, 'rev-parse', 'main');
      const lock = join(f.work, '.git', LOCK_NAME);
      mkdirSync(lock);
      writeFileSync(join(lock, 'pid'), `${process.pid}\n`);
      let exited = false;
      const done = landAsync(f, 't1').then((r) => { exited = true; return r; });
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(exited, false, 'land waits for the live holder');
      assert.equal(sh(f.work, 'rev-parse', 'main'), base);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), base);
      // Let go in one step, as land does. A delete in place empties the folder first, and the waiting
      // land can take the lock in that moment, so the delete then fails with ENOTEMPTY.
      renameSync(lock, join(f.base, 'released-lock'));
      const res = await done;
      assert.equal(res.code, 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'main'));
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('the lock is gone after a check fail, a rebase conflict and a permission change', () => {
    for (const [name, check, prep, want] of [
      ['check fail', 'exit 1', () => {}, /check-passes/],
      ['rebase conflict', 'true', (f) => {
        writeFileSync(join(f.work, 'one.txt'), 'main\n');
        sh(f.work, 'add', 'one.txt');
        sh(f.work, 'commit', '-q', '-m', 'main moves');
        sh(f.work, 'push', '-q', 'origin', 'main');
      }, /rebase-conflict/],
    ]) {
      const f = fixture(check);
      try {
        commitOn(f.work, 't1', 'one.txt');
        prep(f);
        logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
        const res = land(f, 't1');
        assert.equal(res.status, 1, name);
        assert.match(res.stderr, want, name);
        assert.equal(porcelain(f.work), '', name);
        assertCleaned(f);
      } finally { f.cleanup(); }
    }
    const f = fixture();
    try {
      sh(f.work, 'switch', '-q', '-c', 't1', 'main');
      mkdirSync(join(f.work, '.claude'), { recursive: true });
      writeFileSync(join(f.work, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(rm:*)'] } }));
      sh(f.work, 'add', '.claude/settings.json');
      sh(f.work, 'commit', '-q', '-m', 'loosen');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /permission-change/);
      assert.equal(porcelain(f.work), '');
      assertCleaned(f);
    } finally { f.cleanup(); }
  });
});

// v1 385: the cleanup of a leftover deleted what was the user's, each time on another guess of what is land's.
// Now land marks git's entry of each tree it makes, clears only a marked one, and deletes no file of a leftover.
describe('land clears only the entry it marked, and deletes only what it made (v1 385)', () => {
  const landIn = (f, temp = f.base) => spawnSync(process.execPath, [LAND, 't1'], {
    cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, TMPDIR: temp },
  });
  const run = (body, check) => () => {
    const f = fixture(check);
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
      body(f, join(f.base, 'nakama-land-wt-user'));
    } finally { f.cleanup(); }
  };
  // A real land, killed in its first check: a mark written by hand would prove nothing. Gives the folder around its tree.
  const KILL = 'test -e "$TMPDIR/killed" || { touch "$TMPDIR/killed"; kill -9 $PPID; }';
  const killed = (body) => run((f) => {
    assert.equal(landIn(f).signal, 'SIGKILL');
    const left = readdirSync(f.base).filter((n) => n.startsWith('nakama-land-wt-'));
    assert.equal(left.length, 1, left.join());
    body(f, join(realpathSync(f.base), left[0]));
  }, KILL);
  const entryOf = (folder) => sh(folder, 'rev-parse', '--absolute-git-dir');
  const addWorktree = (f, folder, branch) => {
    sh(f.work, 'worktree', 'add', '-q', '-b', branch, folder, 'main');
    stage(folder);
  };
  const stage = (folder) => {
    writeFileSync(join(folder, 'staged.txt'), 'staged\n');
    sh(folder, 'add', 'staged.txt');
  };
  const landed = (f) => {
    const res = landIn(f);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'main'));
    assert.equal(sh(f.work, 'branch', '--list', 'land/t1'), '', 'land/t1 removed');
  };
  const refused = (f) => {
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = landIn(f);
    assert.equal(res.status, 1, `land did not refuse: ${res.stderr}`);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    assert.match(res.stderr, /^ {2}Fix: .*then land again\.$/m);
    return res.stderr;
  };
  // For a worktree land cannot mark: it names the folder and the branch, says to save the work, and prints no command.
  const leftAlone = (said, folder) => {
    assert.ok(said.includes(folder), said);
    assert.match(said, /land\/t1/);
    assert.match(said, /save any work there first/);
    assert.doesNotMatch(said, /`|\bgit (-C|branch|worktree|rebase|bisect)\b/);
  };
  const works = (folder) => {
    assert.ok(existsSync(folder), `deleted: ${folder}`);
    assert.equal(sh(folder, 'status', '--porcelain'), 'A  staged.txt');
  };

  for (const [what, clean] of [
    ['is gone', (parent) => rmSync(parent, { recursive: true })],
    ['lost its .git file', (parent) => rmSync(join(parent, 'tree', '.git'))],
  ]) {
    it(`${what === 'is gone' ? 'guard: ' : ''}a killed land whose folder ${what}: its entry is cleared, the land goes through, and no file is deleted`, killed((f, parent) => {
      writeFileSync(join(parent, 'tree', 'notes.txt'), 'mine\n');
      clean(parent);
      landed(f);
      assertCleaned(f);
      assert.equal(existsSync(join(parent, 'tree', 'notes.txt')), what !== 'is gone', 'files deleted');
    }));
  }

  it('a live worktree and a loose file beside a tree that is away are kept', killed((f, parent) => {
    addWorktree(f, join(parent, 'two'), 'two');
    rmSync(join(parent, 'tree'), { recursive: true });
    writeFileSync(join(parent, 'notes.txt'), 'mine\n');
    landed(f);
    works(join(parent, 'two'));
    assert.ok(existsSync(join(parent, 'notes.txt')), 'the loose file was deleted');
  }));

  for (const whose of ['this repo', 'another repo']) {
    it(`a live worktree of ${whose} inside a killed land's tree works after a land`, killed((f, parent) => {
      const inside = join(parent, 'tree', 'new\nline');
      const other = join(f.base, 'other');
      sh(f.base, 'clone', '-q', '-b', 'main', f.bare, other);
      addWorktree(whose === 'this repo' ? f : { work: other }, inside, 'two');
      rmSync(join(parent, 'tree', '.git'));
      landed(f);
      works(inside);
    }));
  }

  // Git's list cuts a path at a newline, and what is left can name land's folder or another worktree.
  for (const branch of ['two', 'land/t1']) {
    it(`a live worktree on ${branch} whose path git cuts at a newline works, and everything beside it stays where it was`, run((f, parent) => {
      const live = join(parent, 'tree\ntwo');
      addWorktree(f, live, branch);
      mkdirSync(join(parent, 'tree'));
      const mine = [join(parent, 'notes.txt'), join(parent, 'tree', 'notes.txt')];
      for (const file of mine) writeFileSync(file, 'mine\n');
      if (branch === 'two') landed(f);
      // The whole path on one line, its newline written as \n: never a neighbour's name.
      else leftAlone(refused(f), JSON.stringify(join(realpathSync(parent), 'tree\ntwo')));
      works(live);
      for (const file of mine) assert.ok(existsSync(file), `deleted or moved: ${file}`);
    }));
  }

  for (const branch of ['mine', 'land/manual']) {
    it(`a user's worktree on ${branch} whose .git file is away for a moment keeps its files and its entry`, run((f, parent) => {
      const tree = join(parent, 'tree');
      addWorktree(f, tree, branch);
      renameSync(join(tree, '.git'), join(parent, 'git-away'));
      landed(f);
      renameSync(join(parent, 'git-away'), join(tree, '.git'));
      works(tree);
    }));
  }

  // Also what a land from before the mark left: nothing shows whose it is.
  it('a worktree without the mark on land/<branch>, its .git file away: land leaves it and refuses', run((f, parent) => {
    const tree = join(parent, 'tree');
    addWorktree(f, tree, 'land/t1');
    renameSync(join(tree, '.git'), join(parent, 'git-away'));
    leftAlone(refused(f), realpathSync(tree));
    renameSync(join(parent, 'git-away'), join(tree, '.git'));
    works(tree);
    assert.equal(sh(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'land/t1');
  }));

  // A real stop, with content staged that differs from the file on disk: a refusing land must change none of it.
  const stopped = (f, tree, how) => {
    addWorktree(f, tree, 'land/t1');
    sh(tree, 'commit', '-q', '-m', 'first');
    writeFileSync(join(tree, 'both.txt'), 'mine\n');
    sh(tree, 'add', 'both.txt');
    sh(tree, 'commit', '-q', '-m', 'second');
    if (how === 'bisect') sh(tree, 'bisect', 'start', 'land/t1', 'main');
    else {
      sh(tree, 'switch', '-q', '-c', 'side', 'main');
      writeFileSync(join(tree, 'both.txt'), 'theirs\n');
      sh(tree, 'add', 'both.txt');
      sh(tree, 'commit', '-q', '-m', 'side');
      assert.throws(() => sh(tree, 'rebase', '-q', '--merge', 'side', 'land/t1'), /CONFLICT|could not apply/);
    }
    writeFileSync(join(tree, 'a.txt'), 'staged\n');
    sh(tree, 'add', 'a.txt');
    writeFileSync(join(tree, 'a.txt'), 'on disk\n');
  };
  const holds = (tree) => [
    sh(tree, 'rev-parse', 'HEAD'), sh(tree, 'log', '-1', '--format=%s'), sh(tree, 'ls-files', '--stage'),
    sh(tree, 'show', ':a.txt'), readFileSync(join(tree, 'a.txt'), 'utf8'), sh(tree, 'status', '--porcelain'),
  ];
  for (const how of ['rebase', 'bisect']) {
    it(`a worktree without the mark, stopped in a ${how} of land/<branch>: land leaves all of it and refuses`, run((f, parent) => {
      const tree = join(parent, 'tree');
      stopped(f, tree, how);
      const before = holds(tree);
      assert.deepEqual([before[1], before[3], before[4]], ['first', 'staged', 'on disk\n']);
      // The real path, as git gives it: on macOS the temp folder is behind a link.
      leftAlone(refused(f), realpathSync(tree));
      assert.deepEqual(holds(tree), before);
    }));
  }

  // The Codex finding on 8cd84254. Read as text, the byte 0xFF becomes another character, so land looked in the wrong
  // place, saw no .git file and deleted the entry of a live worktree.
  it('guard: a live worktree on land/<branch> with a byte in its path that is not UTF-8 works after a land', { skip: process.platform === 'darwin' && 'macOS refuses such a name' }, run((f) => {
    const inTree = (text) => spawnSync('sh', ['-c', `tree=$(printf '%s/nakama-land-wt-\\377/tree' "$BASE"); ${text}`], {
      cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), BASE: f.base },
    });
    const made = inTree('git worktree add -q -b land/t1 "$tree" main && cd "$tree" && echo staged > staged.txt && git add staged.txt');
    assert.equal(made.status, 0, made.stderr);
    refused(f);
    const status = inTree('cd "$tree" && git status --porcelain');
    assert.equal(status.stdout, 'A  staged.txt\n', status.stderr);
  }));

  // The mark says who made the entry; these say it is no longer land's to clear.
  for (const [what, take] of [
    ['whose branch was renamed', (f) => { sh(f.work, 'branch', '-m', 'land/t1', 't1-away'); }],
    ['switched to another branch', (f, tree) => { sh(tree, 'switch', '-q', '-c', 'mine'); }],
  ]) {
    it(`guard: a killed land's worktree ${what} keeps its entry`, killed((f, parent) => {
      const tree = join(parent, 'tree');
      take(f, tree);
      stage(tree);
      renameSync(join(tree, '.git'), join(parent, 'git-away'));
      landed(f);
      renameSync(join(parent, 'git-away'), join(tree, '.git'));
      works(tree);
    }));
  }

  // Another user's land can be running there. Only "not there" is away.
  it("a killed land's folder that cannot be read: land refuses and keeps the entry", killed((f, parent) => {
    const entry = entryOf(join(parent, 'tree'));
    chmodSync(parent, 0);
    try {
      refused(f);
    } finally { chmodSync(parent, 0o700); }
    assert.ok(existsSync(join(entry, 'index')), 'the entry was deleted');
  }));

  // Unsure means: leave it alone. Damage the ownership mark, leaving the branch hint intact.
  for (const [what, spoil] of [
    ['a mark that was cut short', (f, tree, mark) => writeFileSync(mark, readFileSync(mark, 'utf8').slice(0, 9))],
    ['a mark that cannot be read', (f, tree, mark) => { rmSync(mark); mkdirSync(mark); }],
    ['a worktree moved since', (f, tree) => sh(f.work, 'worktree', 'move', tree, join(f.base, 'moved'))],
  ]) {
    it(`${what}: land refuses and keeps the entry`, killed((f, parent) => {
      const tree = join(parent, 'tree');
      const entry = entryOf(tree);
      const mark = join(entry, 'nakama-land');
      assert.ok(existsSync(mark), 'no mark');
      spoil(f, tree, mark);
      rmSync(existsSync(tree) ? join(tree, '.git') : join(f.base, 'moved', '.git'));
      refused(f);
      assert.ok(existsSync(join(entry, 'index')), 'the entry was deleted');
    }));
  }

  // The other Codex finding on 8cd84254: land deleted `<folder>-removed` whoever made it. The check knows the name.
  for (const [what, make] of [
    ['file', 'echo mine > "$d-removed"'],
    ['folder with a file in it', 'mkdir "$d-removed"; echo mine > "$d-removed/notes.txt"'],
    ['empty folder', 'mkdir "$d-removed"'],
  ]) {
    it(`guard: the user's ${what} named like this run's folder, with -removed after it, is kept`, run((f) => {
      landed(f);
      assertCleaned(f);
      const left = readdirSync(f.base).filter((n) => n.startsWith('nakama-land-wt-'));
      assert.equal(left.length, 1, `left: ${left.join()}`);
      assert.match(left[0], /-removed$/);
    }, `d=$(dirname "$PWD"); ${make}`));
  }

  for (const [what, location, setup = ':', fails = false] of [
    ['beside tree', 'user'],
    ['beside tree on refusal', 'user', ':', true],
    ['in a swapped folder', 'user', 'mv "$d" "$TMPDIR/away"; mkdir "$d"; mv "$TMPDIR/away/tree" "$d/tree"'],
    ['inside tree', 'tree/deep/user'],
    ['inside tree from another repo', 'tree/user', 'git clone -q "$TMPDIR/remote.git" "$TMPDIR/other"; cd "$TMPDIR/other"'],
    ['at tree itself', 'tree', 'mv "$d" "$TMPDIR/away"; mkdir "$d"'],
  ]) {
    const replacement = location === 'tree';
    it(`409 keeps a worktree ${what} and names the folder once`, run((f) => {
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landIn(f);
      assert.equal(res.status, fails ? 1 : 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), fails ? before : sh(f.work, 'rev-parse', 't1'));
      const folder = readFileSync(join(f.base, 'folder'), 'utf8').trim();
      const user = join(folder, location);
      assert.equal(readFileSync(join(user, 'staged.txt'), 'utf8'), 'staged\n');
      assert.equal(sh(user, 'status', '--porcelain'), replacement ? '?? staged.txt' : 'A  staged.txt');
      assert.equal(readFileSync(join(folder, 'loose'), 'utf8'), 'mine\n');
      assert.equal(res.stderr.split('\n').filter(line => line.includes(folder)).length, 1, res.stderr);
      assert.equal(sh(f.work, 'branch', '--list', 'land/t1'), '');
      if (what === 'inside tree') {
        sh(f.work, 'switch', 't1');
        writeFileSync(join(f.work, 'one.txt'), 'another\n');
        sh(f.work, 'commit', '-qam', 'another');
        sh(f.work, 'switch', 'main');
        logLines(f, [reviewLog(sh(f.work, 'rev-parse', 't1'))]);
        landed(f);
        works(user);
      }
    }, [
      'set -e', 'test ! -e "$TMPDIR/folder" || exit 0', 'd=$(dirname "$PWD")', 'cd "$TMPDIR/work"', setup,
      `p="$d/${location}"`, `git worktree add -q -f -b user "$p" ${replacement ? 't1' : 'HEAD'}`,
      'echo staged > "$p/staged.txt"', replacement ? ':' : 'git -C "$p" add staged.txt', 'echo mine > "$d/loose"',
      'echo "$d" > "$TMPDIR/folder"', fails ? 'false' : 'true',
    ].join('; ')));
  }

  function addSubmodule(f) {
    sh(f.work, 'switch', '-q', 't1');
    sh(f.work, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', f.bare, 'sub');
    sh(f.work, 'commit', '-qm', 'add submodule');
    sh(f.work, 'submodule', 'deinit', '-f', 'sub');
    sh(f.work, 'switch', '-q', 'main');
    logLines(f, [reviewLog(sh(f.work, 'rev-parse', 't1'))]);
  }

  for (const [what, repo, target] of [
    ['an outside worktree of the running tree’s submodule', 'sub', '$TMPDIR/user'],
    ['this repo’s worktree inside tree with an initialized submodule', '.', '$PWD/user'],
  ]) {
    it(`409 keeps ${what} and allows the next land`, run((f) => {
      addSubmodule(f);
      const result = landIn(f);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 't1'));
      const folder = readFileSync(join(f.base, 'folder'), 'utf8').trim();
      const messages = result.stderr.split('\n').filter(line => line.startsWith('land:') && line.includes(folder));
      assert.equal(messages.length, 1, result.stderr);
      const branch = sh(f.work, 'branch', '--list', 'land/t1');
      const user = repo === 'sub' ? join(f.base, 'user') : join(folder, 'tree', 'user');
      works(user);

      function landAnother(content) {
        sh(f.work, 'switch', 't1');
        writeFileSync(join(f.work, 'one.txt'), content);
        sh(f.work, 'commit', '-qam', 'another');
        sh(f.work, 'switch', 'main');
        logLines(f, [reviewLog(sh(f.work, 'rev-parse', 't1'))]);
        landed(f);
        works(user);
      }
      landAnother('another\n');
      assert.equal(branch, '');
      if (repo === 'sub') {
        // Even if the parent checkout disappears, its entry still owns the user's index.
        rmSync(join(folder, 'tree', '.git'));
        landAnother('again\n');
      }
    }, [
      'set -e', 'test ! -e "$TMPDIR/folder" || exit 0',
      'echo "$(dirname "$PWD")" > "$TMPDIR/folder"',
      'git -c protocol.file.allow=always submodule update --init',
      `p="${target}"`, `git -C ${repo} worktree add -q --detach "$p" HEAD`,
      'echo staged > "$p/staged.txt"', 'git -C "$p" add staged.txt',
    ].join('; ')));
  }

  it('409 guard: deleting the running tree’s .git file leaves no folder', run((f) => {
    const result = landIn(f);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(existsSync(join(f.base, 'deleted')));
    assertCleaned(f);
    assert.deepEqual(readdirSync(f.base).filter(n => n.startsWith('nakama-land-wt-')), []);
  }, 'rm .git && touch "$TMPDIR/deleted"'));

  it('409 guard: build output and an initialized submodule leave no folder', run((f) => {
    addSubmodule(f);
    landed(f);
    assert.deepEqual(readdirSync(f.base).filter(n => n.startsWith('nakama-land-wt-')), []);
  }, 'mkdir dist && echo built > dist/output && git -c protocol.file.allow=always submodule update --init && test -f sub/a.txt'));

  // A folder land cannot move aside stays where git can reach it, and git would delete the tree with all that is in it.
  it("when this run's folder cannot be moved aside, a live worktree inside its tree is kept", run((f) => {
    try {
      const res = landIn(f);
      assert.equal(res.status, 0, res.stderr);
      const around = readdirSync(f.base).filter((n) => n.startsWith('nakama-land-wt-'));
      assert.equal(around.length, 1, `left: ${around.join()}`);
      works(join(f.base, around[0], 'tree', 'two'));
    } finally { chmodSync(f.base, 0o700); }
  }, 'git worktree add -q -b two two HEAD && echo staged > two/staged.txt && git -C two add staged.txt && chmod a-w "$TMPDIR"'));

  // The check removes git's entry for the worktree, so git refuses to remove it.
  it("when git refuses to remove this run's own worktree, its files stay", run((f) => {
    const res = landIn(f);
    assert.equal(res.status, 1, res.stdout);
    const around = readdirSync(f.base).filter((n) => n.startsWith('nakama-land-wt-'));
    assert.equal(around.length, 1, 'the folder was deleted');
    assert.deepEqual(readdirSync(join(f.base, around[0])), ['tree']);
    assert.ok(existsSync(join(f.base, around[0], 'tree', 'kept.txt')), 'the file was deleted');
  }, 'touch kept.txt; rm -rf "$(git rev-parse --absolute-git-dir)"; false'));
});

describe('land lands only the commit it judged (ticket 187)', () => {
  // Runs `script` as the check command, with WORK, BARE and BASE set to the fixture's folders.
  function landWithCheck(f, script) {
    const file = join(f.base, 'check.sh');
    writeFileSync(file, `set -e\n${script}\n`);
    return spawnSync(process.execPath, [LAND, 't1'], {
      cwd: f.work, encoding: 'utf8',
      env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, CHECK: file, WORK: f.work, BARE: f.bare, BASE: f.base },
    });
  }
  const CHECK = 'sh "$CHECK"';
  // Adds an empty commit to t1 without a checkout.
  const GROW = `git -C "$WORK" update-ref refs/heads/t1 "$(git -C "$WORK" commit-tree -p t1 -m 'not reviewed' 't1^{tree}')"`;

  function reviewedBranch(f) {
    commitOn(f.work, 't1', 'one.txt');
    const head = sh(f.work, 'rev-parse', 't1');
    logLines(f, [buildLog(), reviewLog(head)]);
    return head;
  }
  function moveMain(f) {
    writeFileSync(join(f.work, 'two.txt'), 'x\n');
    sh(f.work, 'add', 'two.txt');
    sh(f.work, 'commit', '-q', '-m', 'main moves');
    sh(f.work, 'push', '-q', 'origin', 'main');
  }

  it('a commit added during a check that restarts is not landed, and land says the branch moved', () => {
    const f = fixture(CHECK);
    try {
      const head = reviewedBranch(f);
      const res = landWithCheck(f, `
[ -e "$BASE/ran" ] && exit 0
: > "$BASE/ran"
echo new > "$BASE/new.txt"
blob=$(git -C "$WORK" hash-object -w "$BASE/new.txt")
export GIT_INDEX_FILE="$BASE/index"
git -C "$WORK" read-tree t1
git -C "$WORK" update-index --add --cacheinfo "100644,$blob,new.txt"
tree=$(git -C "$WORK" write-tree)
git -C "$WORK" update-ref refs/heads/t1 "$(git -C "$WORK" commit-tree -p t1 -m 'not reviewed' "$tree")"
other=$(git -C "$WORK" commit-tree -p main -m 'someone else' 'main^{tree}')
git -C "$WORK" push -q origin "$other:refs/heads/main"`);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /moved during the check; rebasing again/);
      const subjects = sh(f.bare, 'log', '--format=%s', 'main').split('\n');
      assert.deepEqual(subjects, ['add one.txt', 'someone else', 'base']);
      const now = sh(f.work, 'rev-parse', 't1');
      assert.notEqual(now, head);
      assert.match(res.stderr, new RegExp(`t1 moved .*${head.slice(0, 7)}.*${now.slice(0, 7)}`));
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('a commit added during a check that passes at once is reported as not landed', () => {
    const f = fixture(CHECK);
    try {
      reviewedBranch(f);
      const res = landWithCheck(f, GROW);
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(sh(f.bare, 'log', '--format=%s', 'main').split('\n'), ['add one.txt', 'base']);
      assert.match(res.stderr, /t1 moved .*not in this landing/);
    } finally { f.cleanup(); }
  });

  it('a FAIL for the judged head logged during the check stops the push', () => {
    const f = fixture(CHECK);
    try {
      const head = reviewedBranch(f);
      const [start, result] = reviewLog(head);
      writeFileSync(join(f.base, 'fail.jsonl'), [start, { ...result, result: `FAIL ${head}: 1` }]
        .map((l) => `${JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })}\n`).join(''));
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landWithCheck(f, 'cat "$BASE/fail.jsonl" >> "$WORK/.git/calls.jsonl"');
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /review-required.*FAIL/);
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('a FAIL and then a PASS of the judged head, both logged during the check, stop the push', () => {
    const f = fixture(CHECK);
    try {
      const head = reviewedBranch(f);
      const failed = reviewLog(head).map((l) => (l.result ? { ...l, result: `FAIL ${head}: 1` } : l));
      writeFileSync(join(f.base, 'both.jsonl'), [...failed, ...reviewLog(head)]
        .map((l) => `${JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })}\n`).join(''));
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landWithCheck(f, 'cat "$BASE/both.jsonl" >> "$WORK/.git/calls.jsonl"');
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /review-required.*FAIL/);
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  it('a review logged during the check that lands with a warning prints that warning, and an unchanged one is not repeated', () => {
    for (const rungs of [['supervised', 'trial'], ['trial']]) {
      const f = fixture(CHECK);
      try {
        commitOn(f.work, 't1', 'one.txt');
        const head = sh(f.work, 'rev-parse', 't1');
        const onRung = (rung) => reviewLog(head).map((l) => ({ ...l, rung }));
        logLines(f, [buildLog(), onRung(rungs[0])]);
        const [start, result] = onRung('trial');
        const during = rungs.length === 1 ? [] : [start, result];
        writeFileSync(join(f.base, 'more.jsonl'), during
          .map((l) => `${JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })}\n`).join(''));
        const res = landWithCheck(f, 'cat "$BASE/more.jsonl" >> "$WORK/.git/calls.jsonl"');
        assert.equal(res.status, 0, res.stderr);
        assert.equal(res.stderr.split('is on rung trial').length - 1, 1, res.stderr);
      } finally { f.cleanup(); }
    }
  });

  it('with rebase.updateRefs=true the ticket branch keeps its head, after a landing and after a failed check', () => {
    for (const [script, status] of [['exit 0', 0], ['exit 1', 1]]) {
      const f = fixture(CHECK);
      try {
        const head = reviewedBranch(f);
        moveMain(f);
        sh(f.work, 'config', 'rebase.updateRefs', 'true');
        const res = landWithCheck(f, script);
        assert.equal(res.status, status, res.stderr);
        assert.equal(sh(f.work, 'rev-parse', 't1'), head);
        assertCleaned(f);
      } finally { f.cleanup(); }
    }
  });
});

// v1 241: a land that cannot move the shared checkout, or is killed while it does, never leaves
// a staged undo of the landing, and the steps it prints repair the checkout.
describe('the shared checkout never holds an undo of a landing (ticket 241)', () => {
  const REAL_GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const run = (body) => async () => {
    const f = fixture();
    try { await body(f); } finally { f.cleanup(); }
  };
  const put = (dir, file, text) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const push = (f) => sh(f.work, 'push', '-q', 'origin', 'main');
  // A reviewed branch: `change` edits the shared checkout, and all of it is committed.
  const reviewed = (f, branch, change) => {
    sh(f.work, 'switch', '-q', '-c', branch, 'main');
    change(f.work);
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', branch);
    sh(f.work, 'switch', '-q', 'main');
    const ticket = branch.slice(1);
    logLines(f, [{ ...buildLog(ticket), id: `b${ticket}` }, reviewLog(sh(f.work, 'rev-parse', branch), ticket)]);
  };
  const landing = (dir) => {
    put(dir, 'a.txt', 'ticket\n');
    put(dir, '0n', 'new\n');
    put(dir, 'big.bin', 'big\n');
  };
  const second = (dir) => put(dir, 'two.txt', 'two\n');

  // From now on the smudge filter runs `body` for *.bin in the shared checkout, never in a throwaway.
  const filter = (f, body) => {
    const script = join(f.base, 'smudge.sh');
    writeFileSync(script, `if [ -d .git ] && [ -e '${f.base}/gate' ]; then ${body}; fi\ncat\n`);
    writeFileSync(join(f.base, 'gate'), '');
    writeFileSync(join(f.work, '.git', 'info', 'attributes'), '*.bin filter=t\n');
    sh(f.work, 'config', 'filter.t.smudge', `sh '${script}'`);
    sh(f.work, 'config', 'filter.t.clean', 'cat');
    sh(f.work, 'config', 'filter.t.required', 'true');
    return () => rmSync(join(f.base, 'gate'));
  };
  // A killed land cannot remove its throwaway worktree, so its TMPDIR is the fixture's own folder.
  // Lands t1 and kills its whole process group while the filter runs.
  const killedLand = async (f, signal) => {
    const started = join(f.base, 'started');
    const open = filter(f, `touch '${started}'; sleep 60`);
    const child = spawn(process.execPath, [LAND, 't1'], {
      cwd: f.work, env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, TMPDIR: f.base }, detached: true, stdio: 'ignore',
    });
    const gone = waitExit(child, 30000);
    try { waitFor(started); } finally { process.kill(-child.pid, signal); }
    await gone;
    open();
  };
  // Lands with a git that runs `action` before the call that moves local main.
  const landWithGit = (f, action, branch = 't1') => {
    const bin = join(f.base, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in "update-ref refs/heads/main "*) ${action} ;; esac\nexec '${REAL_GIT}' "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    return spawnSync(process.execPath, [LAND, branch], {
      cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, TMPDIR: f.base, PATH: `${bin}:${process.env.PATH}` },
    });
  };
  const commands = (text) => text.split('\n').filter((l) => l.startsWith('    ')).map((l) => l.trim());
  const follow = (f, text) => {
    const list = commands(text);
    assert.ok(list.length > 0, `no steps in:\n${text}`);
    for (const command of list) {
      const res = spawnSync('sh', ['-c', command], { cwd: f.work, encoding: 'utf8', env: cleanEnv() });
      assert.equal(res.status, 0, `${command}\n${res.stderr}\nfrom:\n${text}`);
    }
  };
  const level = (f) => {
    assert.equal(porcelain(f.work), '');
    assert.equal(sh(f.work, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'main'));
  };
  const refusedTree = (res) => {
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /refused by clean-tree/);
    assert.doesNotMatch(res.stderr, /commit them/);
    return res.stderr;
  };
  const lands = (f, branch) => {
    const res = land(f, branch);
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stderr, /shared checkout/);
    level(f);
  };
  const holdsLanding = (f) => {
    assert.equal(sh(f.bare, 'show', 'main:a.txt'), 'ticket');
    assert.equal(sh(f.bare, 'show', 'main:0n'), 'new');
    assert.equal(sh(f.bare, 'show', 'main:big.bin'), 'big');
  };

  it('a land killed while the checkout follows stages no undo', run(async (f) => {
    reviewed(f, 't1', landing);
    await killedLand(f, 'SIGINT');
    holdsLanding(f);
    assert.equal(sh(f.work, 'diff', '--cached', '--name-only'), '', 'nothing is staged');
    assert.equal(readFileSync(join(f.work, 'a.txt'), 'utf8'), 'ticket\n', 'the kill came while the files moved');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'as told by an older land');
    assert.notEqual(spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: f.work, env: cleanEnv() }).status, 0);
    holdsLanding(f);
  }));

  it('the steps after a killed move end in a landing', run(async (f) => {
    reviewed(f, 't1', landing);
    reviewed(f, 't2', second);
    await killedLand(f, 'SIGINT');
    // Origin moves on, so its tip no longer holds what the stopped land wrote.
    const other = join(f.base, 'other');
    sh(f.base, 'clone', '-q', f.bare, other);
    put(other, 'a.txt', 'later\n');
    sh(other, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-qam', 'later');
    sh(other, 'push', '-q', 'origin', 'main');
    const said = refusedTree(land(f, 't2'));
    assert.ok(commands(said)[0].includes("'0n'") && commands(said)[1].includes("'a.txt'"), said);
    follow(f, said);
    level(f);
    lands(f, 't2');
    assert.equal(sh(f.bare, 'show', 'main:0n'), 'new');
    assert.equal(sh(f.bare, 'show', 'main:a.txt'), 'later');
  }));

  it('a stale index lock is named', run(async (f) => {
    reviewed(f, 't1', landing);
    reviewed(f, 't2', second);
    await killedLand(f, 'SIGKILL');
    const lock = join(realpathSync(f.work), '.git', 'index.lock');
    assert.ok(existsSync(lock));
    const said = refusedTree(land(f, 't2'));
    assert.ok(said.includes(`${lock} is there`), said);
    assert.match(said, /still running .*wait/);
    rmSync(lock);
    follow(f, said);
    lands(f, 't2');
    holdsLanding(f);
  }));

  it('a landing of new files only, killed: the leftovers are named, not called the user\'s', run(async (f) => {
    reviewed(f, 't1', (dir) => { put(dir, '0n', 'new\n'); put(dir, 'big.bin', 'big\n'); });
    reviewed(f, 't2', second);
    await killedLand(f, 'SIGINT');
    assert.equal(porcelain(f.work), '?? 0n');
    // The same branch again: it has landed, and the steps still lead on.
    const again = refusedTree(land(f, 't1'));
    assert.match(again, /nothing-to-land.*\n  Fix: the stopped land may have landed it/);
    follow(f, again);
    lands(f, 't2');
  }));

  it('a land killed between the files and the ref: the staged landing is taken back by the steps', run((f) => {
    put(f.work, 'gone.txt', 'gone\n');
    put(f.work, 'folder/x', 'x\n');
    put(f.work, 'file', 'file\n');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'more');
    push(f);
    reviewed(f, 't1', (dir) => {
      landing(dir);
      for (const file of ['gone.txt', 'folder', 'file']) rmSync(join(dir, file), { recursive: true });
      put(dir, 'folder', 'now a file\n');
      put(dir, 'file/y', 'now a folder\n');
      put(dir, 'glob*', 'star\n');
    });
    reviewed(f, 't2', second);
    landWithGit(f, 'kill -9 $PPID; exit 1');
    // The move runs with HEAD detached, so this is what a kill of `git switch` itself leaves,
    // after it wrote the index and before it moved HEAD.
    assert.equal(porcelain(f.work), '');
    sh(f.work, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    assert.match(porcelain(f.work), /^M {2}a\.txt$/m);
    // A user's file that the pattern in 'glob*' would match.
    put(f.work, 'globe', 'mine\n');
    follow(f, refusedTree(land(f, 't2')));
    assert.equal(porcelain(f.work), '?? globe');
    assert.equal(readFileSync(join(f.work, 'folder'), 'utf8'), 'now a file\n');
    rmSync(join(f.work, 'globe'));
    lands(f, 't2');
  }));

  it('a land killed between the files and the ref leaves HEAD detached and clean, and the printed step leads on', run((f) => {
    reviewed(f, 't1', landing);
    reviewed(f, 't2', second);
    landWithGit(f, 'kill -9 $PPID; exit 1');
    assert.equal(porcelain(f.work), '');
    assert.equal(sh(f.work, 'rev-parse', 'HEAD'), sh(f.bare, 'rev-parse', 'main'));
    const res = land(f, 't2');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /refused by on-main/);
    assert.doesNotMatch(res.stderr, /clean-tree/);
    sh(f.work, ...(/`git (switch [^`]+)`/.exec(res.stderr)[1].split(' ')));
    assert.equal(porcelain(f.work), '');
    lands(f, 't2');
    holdsLanding(f);
  }));

  it('a folder that became a file and back, killed before the index moved', run(async (f) => {
    put(f.work, 'folder/x', 'x\n');
    put(f.work, 'file', 'file\n');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'more');
    push(f);
    reviewed(f, 't1', (dir) => {
      rmSync(join(dir, 'folder'), { recursive: true });
      rmSync(join(dir, 'file'));
      put(dir, 'folder', 'now a file\n');
      put(dir, 'file/y', 'now a folder\n');
      put(dir, 'z.bin', 'big\n');
    });
    reviewed(f, 't2', second);
    await killedLand(f, 'SIGINT');
    assert.equal(readFileSync(join(f.work, 'folder'), 'utf8'), 'now a file\n');
    follow(f, refusedTree(land(f, 't2')));
    lands(f, 't2');
  }));

  it('a file cut off or edited after the kill is in no printed command', run(async (f) => {
    reviewed(f, 't1', landing);
    reviewed(f, 't2', second);
    await killedLand(f, 'SIGINT');
    writeFileSync(join(f.work, 'a.txt'), 'tic');
    const said = refusedTree(land(f, 't2'));
    assert.match(said, /Look at 'a\.txt'/);
    assert.ok(commands(said).every((c) => !c.includes('a.txt')), said);
    // Put back as the text says.
    sh(f.work, 'restore', 'a.txt');
    follow(f, said);
    lands(f, 't2');
    holdsLanding(f);
  }));

  it('line endings that git changes are no edit', run(async (f) => {
    sh(f.work, 'config', 'core.autocrlf', 'true');
    reviewed(f, 't1', landing);
    reviewed(f, 't2', second);
    await killedLand(f, 'SIGINT');
    assert.equal(readFileSync(join(f.work, 'a.txt'), 'utf8'), 'ticket\r\n');
    const said = refusedTree(land(f, 't2'));
    assert.doesNotMatch(said, /Look at/);
    follow(f, said);
    lands(f, 't2');
  }));

  it('a commit made while the checkout follows is kept, and the landing is not undone', run((f) => {
    reviewed(f, 't1', landing);
    const res = landWithGit(f, `[ -e '${f.base}/once' ] || { touch '${f.base}/once'; '${REAL_GIT}' commit -q --allow-empty -m mine; }`);
    assert.equal(res.status, 0, res.stderr);
    // HEAD is detached at the landing then, so the commit is on top of it, and main takes it.
    assert.equal(sh(f.work, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
    assert.equal(sh(f.work, 'log', '-1', '--format=%s', 'main'), 'mine');
    assert.equal(sh(f.work, 'rev-parse', 'main~1'), sh(f.bare, 'rev-parse', 'main'));
    assert.equal(porcelain(f.work), '');
    assert.equal(sh(f.work, 'show', 'main:0n'), 'new');
    holdsLanding(f);
  }));

  // The user's own file, not in the landing's way, must never be in a step.
  const stuckHalf = (f, res) => {
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^landed t1/m);
    assert.match(res.stderr, /only partly moved/);
    assert.ok(commands(res.stderr).some((c) => c.startsWith('rm -- ') && c.includes("'0n'")), res.stderr);
    assert.ok(commands(res.stderr).some((c) => c.includes('restore') && c.includes("'a.txt'")), res.stderr);
    return res.stderr;
  };

  it('a half-moved checkout gets steps that work', { skip: process.getuid?.() === 0 && 'root can write to a read-only folder' }, run((f) => {
    put(f.work, 'ro/x.txt', 'x\n');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'folder');
    push(f);
    reviewed(f, 't1', (dir) => { landing(dir); put(dir, 'ro/x.txt', 'changed\n'); put(dir, 'ro/y.txt', 'y\n'); });
    reviewed(f, 't2', second);
    let said;
    chmodSync(join(f.work, 'ro'), 0o555);
    try { said = stuckHalf(f, land(f, 't1')); } finally { chmodSync(join(f.work, 'ro'), 0o755); }
    assert.ok(commands(said).every((c) => !c.includes('ro/')), 'only what the move changed');
    refusedTree(land(f, 't2'));
    follow(f, said);
    level(f);
    lands(f, 't2');
    holdsLanding(f);
  }));

  it('a failing filter gets steps that work', run((f) => {
    reviewed(f, 't1', landing);
    reviewed(f, 't2', second);
    const open = filter(f, 'exit 1');
    const said = stuckHalf(f, land(f, 't1'));
    open();
    follow(f, said);
    level(f);
    lands(f, 't2');
    holdsLanding(f);
  }));

  it('the steps never remove a file the user made', run(async (f) => {
    reviewed(f, 't1', landing);
    reviewed(f, 't2', second);
    // The user's file stops the move, though it holds what the landing brings.
    put(f.work, '0n', 'new\n');
    const res = land(f, 't1');
    assert.match(res.stderr, /was not moved/);
    assert.match(res.stderr, /out of /);
    const next = land(f, 't2');
    assert.equal(next.status, 1);
    for (const text of [res.stderr, next.stderr]) assert.deepEqual(commands(text), [], text);
    rmSync(join(f.work, '0n'));
    // Another untracked file beside a half-moved landing.
    put(f.work, 'mine.txt', 'mine\n');
    const open = filter(f, 'exit 1');
    const half = land(f, 't2');
    open();
    assert.match(half.stderr, /main-matches-origin/);
    assert.ok(commands(half.stderr).some((c) => c.startsWith('rm -- ')), half.stderr);
    assert.doesNotMatch(half.stderr, /mine\.txt/);
    follow(f, half.stderr);
    assert.equal(readFileSync(join(f.work, 'mine.txt'), 'utf8'), 'mine\n');
  }));

  it('a submodule left behind is updated, not committed', run((f) => {
    // Git refuses a submodule on a local path unless told otherwise; this reaches land's gits too.
    const allow = ['-c', 'protocol.file.allow=always'];
    const lib = join(f.base, 'lib');
    sh(f.base, 'init', '-q', lib);
    const commitLib = (text) => {
      writeFileSync(join(lib, 'l.txt'), text);
      sh(lib, 'add', '-f', '.');
      sh(lib, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '-m', text);
      return sh(lib, 'rev-parse', 'HEAD');
    };
    put(lib, '.gitignore', 'local.cfg\n');
    commitLib('one');
    sh(f.work, ...allow, 'submodule', '--quiet', 'add', lib, 'sub');
    sh(f.work, 'commit', '-q', '-m', 'sub');
    push(f);
    const old = sh(join(f.work, 'sub'), 'rev-parse', 'HEAD');
    put(lib, 'local.cfg', 'theirs\n');
    const bump = commitLib('two');
    sh(join(f.work, 'sub'), 'fetch', '-q');
    reviewed(f, 't1', (dir) => sh(join(dir, 'sub'), 'checkout', '-q', bump));
    sh(join(f.work, 'sub'), 'checkout', '-q', old);
    reviewed(f, 't2', second);
    sh(join(f.work, 'sub'), 'checkout', '-q', old);
    assert.equal(land(f, 't1').status, 0);
    const said = refusedTree(land(f, 't2'));
    const command = /`(git -C [^`]+)`/.exec(said)?.[1];
    assert.ok(command, said);
    assert.match(said, /someone works in there/);
    // Any other change keeps the usual text.
    writeFileSync(join(f.work, 'a.txt'), 'mine\n');
    assert.match(land(f, 't2').stderr, /commit them or set them aside/);
    sh(f.work, 'restore', 'a.txt');
    // A file the submodule ignores, which the new commit holds.
    put(f.work, 'sub/local.cfg', 'mine\n');
    const step = () => spawnSync('sh', ['-c', command], { cwd: f.work, env: cleanEnv() });
    assert.notEqual(step().status, 0);
    assert.equal(readFileSync(join(f.work, 'sub', 'local.cfg'), 'utf8'), 'mine\n');
    rmSync(join(f.work, 'sub', 'local.cfg'));
    assert.equal(step().status, 0);
    lands(f, 't2');
    assert.equal(sh(f.bare, 'rev-parse', 'main:sub'), bump);
  }));

  it('the printed switch keeps a file the landing ignores', run((f) => {
    put(f.work, 'conf.txt', 'old\n');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'conf');
    push(f);
    reviewed(f, 't1', (dir) => { rmSync(join(dir, 'conf.txt')); put(dir, '.gitignore', 'conf.txt\n'); });
    reviewed(f, 't2', second);
    landWithGit(f, 'kill -9 $PPID; exit 1');
    put(f.work, 'conf.txt', 'mine\n');
    const command = /`(git switch [^`]+)`/.exec(land(f, 't2').stderr)[1];
    assert.notEqual(spawnSync('sh', ['-c', command], { cwd: f.work, env: cleanEnv() }).status, 0);
    assert.equal(readFileSync(join(f.work, 'conf.txt'), 'utf8'), 'mine\n');
  }));

  it('no step restores over a file where the landing removed a folder', run(async (f) => {
    put(f.work, 'd/x', 'x\n');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'd');
    push(f);
    reviewed(f, 't1', (dir) => { rmSync(join(dir, 'd'), { recursive: true }); landing(dir); });
    reviewed(f, 't2', second);
    await killedLand(f, 'SIGINT');
    put(f.work, 'd', 'mine\n');
    const said = refusedTree(land(f, 't2'));
    assert.match(said, /Look at 'd':/);
    assert.ok(!commands(said).some((c) => c.includes("'d/x'")), said);
  }));
});

describe('a land that was killed (tickets 188 and 293)', () => {
  // The first check says where it runs, then waits for `go` (or the fixture's end); a later one passes at once.
  const HOLD_CHECK = 'if [ ! -e "$LAND_READY" ]; then pwd > "$LAND_READY.new"; mv "$LAND_READY.new" "$LAND_READY"; while [ -e "$LAND_READY" ] && [ ! -e "$LAND_GO" ]; do sleep 0.05; done; fi';

  function reviewed(f) {
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog('1'), reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
  }

  // Starts a land in a process group of its own and waits until `ready` is there.
  function startLand(f) {
    const ready = join(f.base, 'ready');
    const go = join(f.base, 'go');
    // A killed land leaves its temporary folder; here it goes with the fixture.
    const env = { ...cleanEnv(), LAND_REPO_ROOT: f.work, LAND_READY: ready, LAND_GO: go, TMPDIR: f.base };
    const child = spawn(process.execPath, [LAND, 't1'], { cwd: f.work, env, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    let stderr = '';
    child.stderr.on('data', (c) => { stderr += c; });
    const exited = waitExit(child, 60000);
    waitFor(ready);
    return {
      child, exited, stderr: () => stderr,
      tree: realpathSync(readFileSync(ready, 'utf8').trim()),
      release: () => writeFileSync(go, ''),
      again: () => spawnSync(process.execPath, [LAND, 't1'], { cwd: f.work, encoding: 'utf8', env }),
    };
  }

  function heldLand(f) {
    reviewed(f);
    return startLand(f);
  }

  const DETACH_CHECK = `if [ -n "$LAND_READY" ] && [ ! -e "$LAND_READY" ]; then git switch -q --detach && ${HOLD_CHECK}; fi`;
  for (const how of ['rebase', 'rebase with a missing folder', 'detached check', 'detached check with a missing folder']) {
    it(`293: retry keeps the leftover after a killed ${how}`, async () => {
      const rebasing = how.startsWith('rebase');
      const missing = how.endsWith('missing folder');
      const f = fixture(rebasing ? 'true' : DETACH_CHECK, 'nakama-land-race-one\ntwo-');
      try {
        reviewed(f);
        if (rebasing) {
          // Force a replay. Only the final rebase runs the user's hooks.
          sh(f.work, 'commit', '-q', '--allow-empty', '-m', 'advance');
          sh(f.work, 'push', '-q', 'origin', 'main');
          sh(f.work, 'config', 'rebase.backend', 'merge');
          const hook = join(f.work, '.git', 'hooks', 'post-commit');
          writeFileSync(hook, `#!/bin/sh\n${HOLD_CHECK}\n`);
          chmodSync(hook, 0o755);
        }
        const first = startLand(f);
        process.kill(-first.child.pid, 'SIGKILL');
        assert.equal((await first.exited).signal, 'SIGKILL');
        const tree = first.tree;
        assert.equal(sh(tree, 'branch', '--show-current'), '');
        const rebaseHead = rebasing
          ? join(sh(tree, 'rev-parse', '--absolute-git-dir'), 'rebase-merge', 'head-name')
          : null;
        if (rebaseHead) assert.equal(readFileSync(rebaseHead, 'utf8'), 'refs/heads/land/t1\n');
        writeFileSync(join(tree, 'one.txt'), 'saved in index\n');
        sh(tree, 'add', 'one.txt');
        writeFileSync(join(tree, 'one.txt'), 'on disk\n');
        if (missing) renameSync(tree, tree + '-away');
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = first.again();
        if (rebaseHead) assert.equal(readFileSync(rebaseHead, 'utf8'), 'refs/heads/land/t1\n');
        if (missing) {
          assertLookup(res);
          renameSync(tree + '-away', tree);
        } else {
          assert.equal(res.status, 1, res.stderr);
          assert.ok(res.stderr.includes(JSON.stringify(tree)), res.stderr);
          assert.match(res.stderr, /land\/t1/);
          assert.match(res.stderr, /save any work there first/);
          assert.doesNotMatch(res.stderr, /`|\bgit (?:-C|branch|worktree|rebase|bisect)\b/);
        }
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
        assert.equal(sh(tree, 'show', ':one.txt'), 'saved in index');
        assert.equal(readFileSync(join(tree, 'one.txt'), 'utf8'), 'on disk\n');
        sh(f.work, 'worktree', 'remove', '--force', tree);
        const next = first.again();
        assert.equal(next.status, 0, next.stderr);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
        assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
      } finally { f.cleanup(); }
    });
  }

  it('guard: 293: a detached check on another branch does not block landing', async () => {
    const f = fixture(DETACH_CHECK);
    try {
      twoBranches(f);
      const first = startLand(f);
      process.kill(-first.child.pid, 'SIGKILL');
      await first.exited;
      const res = land(f, 't2');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(first.tree, 'show', ':one.txt'), 'x');
    } finally { f.cleanup(); }
  });

  function assertHeld(res, tree) {
    assert.equal(res.status, 1, res.stderr);
    const folder = tree.includes('\n') ? JSON.stringify(tree) : tree;
    assert.ok(res.stderr.includes(`land/t1 is already checked out at ${folder};`), res.stderr);
    assert.match(res.stderr, /wait for it to finish/);
    assert.match(res.stderr, /save any work there first, then free land\/t1 from that worktree/);
    assert.doesNotMatch(res.stderr, /`|\bgit (?:-C|branch|worktree|rebase|bisect)\b/);
    assert.equal(sh(tree, 'symbolic-ref', 'HEAD'), 'refs/heads/land/t1');
  }

  // The operator chooses how to free the branch. Land must never suggest deleting the tree.
  function assertRefusedThenLands(f, step, tree, again, kept = 'one.txt') {
    assertHeld(again(), tree);
    assert.ok(existsSync(join(tree, kept)), 'the worktree is kept');
    if (step === 'rename') sh(f.work, 'branch', '-m', 'land/t1', 't1-away');
    else sh(f.work, 'worktree', 'remove', '--force', '--force', tree);
    const next = again();
    assert.equal(next.status, 0, next.stderr);
    assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
    if (step === 'rename') {
      assert.ok(existsSync(join(tree, kept)), 'the rename keeps the worktree');
      assert.equal(sh(tree, 'symbolic-ref', 'HEAD'), 'refs/heads/t1-away');
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'land/* removed');
    } else assertCleaned(f);
  }

  for (const step of ['rename', 'removal']) {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      it(`guard: after ${signal} during the check, land refuses, and lands after the ${step}`, async () => {
        const f = fixture(HOLD_CHECK);
        try {
          const first = heldLand(f);
          first.child.kill(signal);
          assert.equal((await first.exited).signal, signal);
          first.release();
          assertRefusedThenLands(f, step, first.tree, first.again);
        } finally { f.cleanup(); }
      });
    }

    it(`guard: after SIGKILL while git adds the worktree, land refuses, and lands after the ${step} of the locked rest`, async () => {
      const f = fixture();
      try {
        reviewed(f);
        // Git checks one.txt out through this filter, which holds `git worktree add` the first time.
        const filter = join(f.base, 'hold.sh');
        writeFileSync(filter, `#!/bin/sh\n${HOLD_CHECK}\ncat\n`);
        chmodSync(filter, 0o755);
        sh(f.work, 'config', 'filter.hold.smudge', `'${filter}'`);
        writeFileSync(join(f.work, '.git', 'info', 'attributes'), 'one.txt filter=hold\n');
        const first = startLand(f);
        process.kill(-first.child.pid, 'SIGKILL');
        assert.equal((await first.exited).signal, 'SIGKILL');
        const gitDir = sh(first.tree, 'rev-parse', '--absolute-git-dir');
        assert.ok(existsSync(join(gitDir, 'locked')), 'git left its lock');
        assert.equal(existsSync(join(first.tree, 'one.txt')), false, 'the checkout was cut short');
        assertRefusedThenLands(f, step, first.tree, first.again, '.git');
      } finally { f.cleanup(); }
    });
  }

  it('guard: a locked worktree on land/<branch> and a stale pid beside it are kept', () => {
    const f = fixture();
    try {
      reviewed(f);
      const parent = join(realpathSync(f.base), 'nakama-land-wt-it\'s "old" $x');
      const tree = join(parent, 'tree');
      sh(f.work, 'worktree', 'add', '-q', '--lock', '-b', 'land/t1', tree, 't1');
      const pid = `${spawnSync(process.execPath, ['-e', '']).pid}\n${tree}\n`;
      writeFileSync(join(parent, 'pid'), pid);
      assertHeld(land(f, 't1'), tree);
      assert.equal(readFileSync(join(parent, 'pid'), 'utf8'), pid);
      assert.equal(readFileSync(join(tree, 'one.txt'), 'utf8'), 'x\n');
    } finally { f.cleanup(); }
  });

  it('guard: a second land of the same branch is refused, and the first one lands', async () => {
    const f = fixture(HOLD_CHECK);
    try {
      const first = heldLand(f);
      assertHeld(first.again(), first.tree);
      assert.ok(existsSync(join(first.tree, 'one.txt')), 'the running land keeps its worktree');
      first.release();
      assert.equal((await first.exited).code, 0, first.stderr());
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
      assertCleaned(f);
    } finally { f.cleanup(); }
  });

  function assertLookup(res) {
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /land\/t1/);
    assert.match(res.stderr, /find the folder in git's list of worktrees/i);
    assert.match(res.stderr, /save any work there first/);
    assert.doesNotMatch(res.stderr, /`|\bgit\s/i);
  }

  for (const [label, suffix, lookup] of [
    ['guard: a newline in the path', () => '\ntwo'],
    ['guard: the cut path quoted inside the real path', (cut) => `\nx'${cut}'`],
    ['guard: a HEAD line in the path', () => '\nHEAD abc\ntwo'],
    ['guard: a bare line in the path', () => '\nbare\ntwo'],
    ['a copied worktree record in the path', () => `\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/other`, true],
  ]) {
    it(`${label} leaves both trees intact and prints no recovery command`, () => {
      const f = fixture();
      try {
        reviewed(f);
        const cut = join(realpathSync(f.base), 'wt');
        const tree = cut + suffix(cut);
        sh(f.work, 'worktree', 'add', '-q', '-b', 'other', cut, 'main');
        writeFileSync(join(cut, 'untracked.txt'), 'mine\n');
        sh(f.work, 'worktree', 'add', '-q', '-b', 'land/t1', tree, 't1');
        const res = land(f, 't1');
        if (lookup) {
          assertLookup(res);
          assert.ok(!res.stderr.includes(`at ${cut};`), res.stderr);
        } else assertHeld(res, tree);
        assert.equal(readFileSync(join(tree, 'one.txt'), 'utf8'), 'x\n');
        assert.equal(readFileSync(join(cut, 'untracked.txt'), 'utf8'), 'mine\n');
      } finally { f.cleanup(); }
    });
  }

  for (const lock of [false, true]) {
    it(`a missing ${lock ? 'locked' : 'unlocked'} worktree without a mark gets a lookup hint and no recovery command`, () => {
      const f = fixture();
      try {
        reviewed(f);
        const tree = join(realpathSync(f.base), 'ext');
        sh(f.work, 'worktree', 'add', '-q', ...(lock ? ['--lock'] : []), '-b', 'land/t1', tree, 't1');
        rmSync(tree, { recursive: true });
        assertLookup(land(f, 't1'));
        assert.ok(sh(f.work, 'worktree', 'list', '--porcelain').includes(`worktree ${tree}\n`));
      } finally { f.cleanup(); }
    });
  }
});

describe('origin main lost commits', () => {
  function rewind(t) {
    const f = fixture('remote=$(git remote get-url origin); if test -f removed.txt && git -C "$remote" rev-parse --verify -q main^; then git -C "$remote" update-ref refs/heads/main main^; fi');
    t.after(f.cleanup);
    const base = sh(f.work, 'rev-parse', 'main');
    writeFileSync(join(f.work, 'removed.txt'), 'removed');
    sh(f.work, 'add', '.');
    sh(f.work, 'commit', '-qm', 'removed');
    sh(f.work, 'push', '-q', 'origin', 'main');
    const old = sh(f.work, 'rev-parse', 'main');
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    return { ...f, base, old, res: land(f, 't1') };
  }

  it('refuses when origin main was rewound during the check', (t) => {
    const f = rewind(t);
    assert.equal(f.res.status, 1, f.res.stderr);
    assert.match(f.res.stderr, /who rewrote main/);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), f.base);
    assert.equal(sh(f.work, 'rev-parse', 'main'), f.old);
    assertCleaned(f);
  });

  it('the steps after a rewound main land only the ticket', (t) => {
    const f = rewind(t);
    assert.match(f.res.stderr, /bring local main level with origin/);
    assert.match(f.res.stderr, /passing full review/);
    const command = f.res.stderr.match(/^    git rebase --onto .*$/m)[0].trim();
    assert.ok(command.endsWith(f.old));
    sh(f.work, 'reset', '--hard', 'refs/remotes/origin/main');
    sh(f.work, 'switch', 't1');
    execFileSync('sh', ['-c', command], { cwd: f.work, env: cleanEnv() });
    logLines(f, reviewLog(sh(f.work, 'rev-parse', 't1')));
    sh(f.work, 'switch', 'main');
    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(sh(f.bare, 'rev-parse', 'main^'), f.base);
    assert.equal(sh(f.bare, 'diff', '--name-only', f.base, 'main'), 'one.txt');
  });
});
