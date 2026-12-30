import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, realpathSync, existsSync, mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { decideLand, loosensPermissions, parseLandArgs, formatRefusals } from '../kit/scripts/land-decision.mjs';
import './helpers/scratch-repo.mjs';
import { checkCommand } from '../kit/adapters/claude-code/command-shape.mjs';
import {
  KIT, good, withReviews, rv, readsAs, rules, sh, cleanEnv, fixture, commitOn, logLines, buildLog, reviewLog, land, mainWrites, landWithBadGit, REAL_GIT,
} from './helpers/land.mjs';

const caseBlind = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-case-'));
  writeFileSync(join(dir, 'a'), '');
  const same = existsSync(join(dir, 'A'));
  rmSync(dir, { recursive: true, force: true });
  return same;
})();
const needsCaseBlindDisk = { skip: caseBlind ? false : 'this disk tells the two spellings apart' };

// These tests need a git that can compare merges. The ones with a fake git run everywhere.
const mergeTreeHelp = spawnSync('git', ['merge-tree', '-h'], { encoding: 'utf8', env: cleanEnv() });
const needsWriteTree = {
  skip: `${mergeTreeHelp.stdout}${mergeTreeHelp.stderr}`.includes('--write-tree') ? false : 'git has no `merge-tree --write-tree` (it needs 2.38 or newer)',
};

describe('land names the whole worktree', () => {
  it('lands past a neighbour with a branch line in its path', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    const tree = join(f.base, 'w\nbranch refs/heads/land/t1\nplain');
    sh(f.work, 'worktree', 'add', '-q', '--detach', tree, 'main');
    const r = land(f, 't1');
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(tree, '.git')));
  });

  it('names the holder of an unborn land branch', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    const tree = join(realpathSync(f.base), 'holder');
    sh(f.work, 'worktree', 'add', '-q', '-b', 'land/t1', tree, 'main');
    sh(f.work, 'update-ref', '-d', 'refs/heads/land/t1');
    const r = land(f, 't1');
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(`already checked out at ${tree}`), r.stderr);
    assert.match(r.stderr, /free land\/t1/);
  });

  it('names primary main and its command despite a deleted second checkout', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    commitOn(f.work, 't1', 'one.txt');
    const second = join(f.base, 'second');
    const third = join(f.base, 'third');
    sh(f.work, 'worktree', 'add', '-q', '--force', second, 'main');
    sh(f.work, 'worktree', 'add', '-q', third, 't1');
    rmSync(second, { recursive: true });
    writeFileSync(join(f.work, 'scripts', 'land.mjs'), '');
    const r = land({ ...f, work: third }, 't1');
    assert.equal(r.status, 1);
    const primary = realpathSync(f.work);
    assert.ok(r.stderr.includes(`main is checked out in ${primary},`), r.stderr);
    assert.ok(r.stderr.includes(`cd '${primary}'`), r.stderr);
    assert.ok(r.stderr.includes(`${primary}/scripts/land.mjs`), r.stderr);
  });

  for (const role of ['held', 'main', 'own']) {
    for (const suffix of ['bare', 'HEAD abc123', ...(role === 'main' ? ['plain'] : [])]) {
      it(`${role} with a ${suffix} line, without worktree list -z`, (t) => {
        const f = fixture();
        t.after(f.cleanup);
        commitOn(f.work, 't1', 'one.txt');
        const tree = join(realpathSync(f.base), `w\n${suffix}`);
        if (role !== 'own') logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
        if (role === 'main') sh(f.work, 'switch', '-qc', 'other');
        sh(f.work, 'worktree', 'add', '-q', ...(role === 'held' ? ['-b', 'land/t1', tree, 'main'] : [tree, role === 'main' ? 'main' : 't1']));
        if (role === 'main') {
          writeFileSync(join(f.work, '.git', 'info', 'exclude'), '/kit/\n');
          cpSync(dirname(KIT), join(tree, 'kit'), { recursive: true });
        }
        const args = role === 'own' ? ['--ticket', 'one.txt', 't1'] : ['t1'];
        const r = landWithBadGit(f, "*'worktree list '*'-z'*", 'exit 129', ...args);
        assert.equal(r.died, false);
        assert.equal(r.status, 1, r.stderr);
        assert.match(r.stderr, { held: /already checked out at/, main: /refused by on-main/, own: /refused by review-required/ }[role]);
        if (role === 'held') {
          assert.ok(r.stderr.includes(JSON.stringify(tree)), r.stderr);
          assert.doesNotMatch(r.stderr, /give t1 a worktree|\n    cd |--cwd |git -C /);
          assert.ok(!r.stderr.includes(tree));
        } else if (role === 'own') {
          assert.doesNotMatch(r.stderr, /give t1 a worktree/);
          assert.ok(r.stderr.includes(`--cwd '${tree}'`), r.stderr);
        } else {
          assert.ok(r.stderr.includes(`main is checked out in ${JSON.stringify(tree)},`), r.stderr);
          const command = r.stderr.match(/    (cd '[^']+'\n    node '[^']+' [^\n]+)/);
          assert.ok(command, r.stderr);
          execFileSync('sh', ['-ec', command[1]], { cwd: f.work, env: cleanEnv() });
          assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 't1'));
        }
        assert.ok(existsSync(join(tree, '.git')));
      });
    }
  }

});

describe('land decision (pure)', () => {
  it('allows the good case', () => {
    assert.deepEqual(decideLand(good()), { ok: true, refusals: [] });
  });
  it('refuses each rule, naming the rule and the fix', () => {
    const cases = [
      [{ force: true }, 'never-force'],
      [{ branch: null }, 'branch-required'],
      [{ branch: 'main' }, 'not-main'],
      [{ branchExists: false }, 'branch-missing'],
      [{ currentBranch: 'other' }, 'on-main'],
      [{ dirty: true }, 'clean-tree'],
      [{ mainAheadOfOrigin: true }, 'main-matches-origin'],
      [{ originOnly: [{ sha: 'a', patchOnLocal: false }] }, 'diverged-branch'],
      [{ originOnly: [{ sha: 'a', patchOnLocal: true }] }, 'rebased-branch'],
      [{ commitsAhead: 0 }, 'nothing-to-land'],
      [{ nothingMoves: true }, 'nothing-to-land'],
      [{ contentLoss: { rebase: 'changes a.txt', merge: 'leaves a.txt as main has it', fix: 'choose.' } }, 'keeps-both-sides'],
      [{ check: 'fail' }, 'check-passes'],
      [{ mergeLoss: { merges: [{ sha: 'abc1234def', why: 'differs' }], fix: 'commit it.' } }, 'merge-keeps-changes'],
      [{ permissionFiles: [{ path: '.claude/settings.json', before: readsAs('{}'), after: readsAs('{"permissions":{"allow":["Bash(rm *)"]}}'), plainKeys: null }] }, 'permission-change'],
      [{ configChange: { lines: ['+check_command=true'], ticket: '1', asked: false } }, 'config-change'],
    ];
    for (const [patch, rule] of cases) {
      const d = decideLand({ ...good(), ...patch });
      assert.equal(d.ok, false, rule);
      assert.ok(rules({ ...good(), ...patch }).includes(rule), rule);
      assert.ok(d.refusals.every((r) => r.why && r.fix), rule);
    }
    assert.match(formatRefusals(decideLand({ ...good(), dirty: true }).refusals), /clean-tree.*\n  Fix:/);
  });
  it('names the folder that has main', () => {
    const d = decideLand({ ...good(), currentBranch: 'ticket-1', mainAt: '/shared' });
    assert.deepEqual(d.refusals.map((r) => r.rule), ['on-main']);
    assert.match(d.refusals[0].why, /main is checked out in \/shared/);
    assert.match(d.refusals[0].fix, /land ticket-1 from that folder/);
  });
  it('says for each merge commit what happened, and blames nothing else', () => {
    const says = {
      differs: /would drop changes held in merge commit\(s\) aaaaaaa/,
      parents: /more than two parents/,
      'old-git': /git 2\.38/,
      'git-failed': /git said: fatal: some reason/,
    };
    const whyOf = (...merges) => decideLand({ ...good(), mergeLoss: { merges, fix: 'commit it.' } }).refusals[0].why;
    for (const why of Object.keys(says)) {
      const text = whyOf({ sha: 'aaaaaaa1', why, said: 'fatal: some reason' });
      for (const [other, pattern] of Object.entries(says)) assert.equal(pattern.test(text), other === why, `${why}: ${text}`);
    }
    const mixed = whyOf({ sha: 'aaaaaaa1', why: 'differs' }, { sha: 'bbbbbbb1', why: 'parents' }, { sha: 'ccccccc1', why: 'differs' });
    assert.match(mixed, /changes held in merge commit\(s\) aaaaaaa, ccccccc of ticket-1; merge commit\(s\) bbbbbbb of ticket-1 .*more than two parents/);
  });
  it('suggests a fast-forward only when the ticket is strictly behind origin', () => {
    const d = decideLand({ ...good(), behindOrigin: true, originOnly: [{ sha: 'a', patchOnLocal: false }], paste: { folder: '/w t' } });
    assert.match(d.refusals[0].fix, /git -C '\/w t' pull --ff-only origin 'ticket-1'/);
  });
  it('keeps both origin refusals consistent with conflict recovery', () => {
    for (const patchOnLocal of [true, false]) {
      const d = decideLand({ ...good(), originOnly: [{ sha: 'a', patchOnLocal }] });
      const fix = d.refusals[0].fix;
      assert.match(fix, /conflict/);
      assert.doesNotMatch(fix, /reset|pull --ff-only|do not rebase/);
    }
  });
  it('review rule: no recorded review is refused, naming the ticket and the dispatch command', () => {
    const d = decideLand(withReviews([]));
    assert.equal(d.ok, false);
    const r = d.refusals.find((x) => x.rule === 'review-required');
    assert.match(r.why, /ticket 1/);
    assert.match(r.why, /no recorded review/);
    assert.match(r.fix, /dispatch\.mjs swordsman 1/);
    assert.match(r.fix, /abc1234/);
    assert.equal(decideLand({ ...good(), review: undefined }).ok, false);
  });
  it('review rule: a PASS from a different model on the current head is allowed', () => {
    assert.deepEqual(decideLand(withReviews([rv()])), { ok: true, refusals: [] });
  });
  it('review rule: a FAIL as the newest review is refused with what failed and the next step', () => {
    const d = decideLand(withReviews([rv({ verdict: 'FAIL' })]));
    const r = d.refusals.find((x) => x.rule === 'review-required');
    assert.match(r.why, /FAIL/);
    assert.match(r.fix, /fix .*then .*dispatch\.mjs swordsman 1/);
  });
  it('review rule: a PASS then a newer FAIL on the same head is refused; so is a FAIL then a newer PASS, until the code changes', () => {
    assert.equal(decideLand(withReviews([rv(), rv({ verdict: 'FAIL', model: 'rev-2' })])).ok, false);
    const covered = decideLand(withReviews([rv({ verdict: 'FAIL' }), rv({ model: 'rev-2' })]));
    assert.equal(covered.ok, false);
    assert.match(covered.refusals[0].why, /\(rev-1\) is FAIL/);
    assert.equal(decideLand(withReviews([rv({ verdict: 'FAIL', head: 'old1234', codeChangedSince: true }), rv({ model: 'rev-2' })])).ok, true);
  });
  it('review rule: a PASS for an older head is refused when code changed since, allowed when only docs changed', () => {
    const code = decideLand(withReviews([rv({ head: 'old1234', codeChangedSince: true })]));
    assert.equal(code.ok, false);
    const r = code.refusals.find((x) => x.rule === 'review-required');
    assert.match(r.why, /older head|code changed/);
    assert.match(r.why, /old1234/);
    assert.match(r.fix, /dispatch\.mjs swordsman 1/);
    assert.equal(decideLand(withReviews([rv({ head: 'old1234', codeChangedSince: false })])).ok, true);
  });
  it('review rule: a review of a commit not in the branch history counts as an older head', () => {
    assert.equal(decideLand(withReviews([rv({ head: 'old1234', codeChangedSince: null })])).ok, false);
  });
  it('accepts a shared model or provider quietly without a better staffed reviewer', () => {
    for (const model of ['build-1', 'rev-1']) {
      const d = decideLand(withReviews([rv({ model, provider: 'maker-a' })]));
      assert.deepEqual(d, { ok: true, refusals: [] });
    }
  });
  it('suggests a reviewer covering all builders, excluding fix-round models', () => {
    const builders = [{ model: 'build-1', provider: 'maker-a' }, { model: 'fix-2', provider: 'maker-c' }];
    const reviews = ['maker-a', 'maker-c'];
    const reviewers = [
      { model: 'build-1', provider: 'maker-b', reviews },
      { model: 'partial', provider: 'maker-b', reviews: ['maker-a'] },
      { model: 'independent', provider: 'maker-b', reviews },
    ];
    const d = decideLand(withReviews([rv({ model: 'fix-2', provider: 'maker-c' })], { builders, reviewers }));
    assert.equal(d.ok, true);
    assert.match(d.warnings[0], /fix-2.*independent/);
  });
  it('review rule: an unknown builder model cannot be compared, so it is refused with the next step', () => {
    const d = decideLand(withReviews([rv()], { builders: [] }));
    assert.equal(d.ok, false);
    assert.match(d.refusals.find((x) => x.rule === 'review-required').why, /builder/);
  });
  it('review rule: unreadable results count as no review', () => {
    const d = decideLand(withReviews([], { unreadable: 2 }));
    assert.equal(d.ok, false);
    assert.match(d.refusals.find((x) => x.rule === 'review-required').why, /no readable (model|verdict|head)/);
  });
  it('review rule: unreadable results say a result needs a dispatch start, and the fix is a dispatch, not a hand log', () => {
    const d = decideLand(withReviews([], { unreadable: 1 }));
    const r = d.refusals.find((x) => x.rule === 'review-required');
    assert.match(r.why, /no (recorded )?start|dispatch started|no dispatch start/i);
    assert.match(r.fix, /dispatch\.mjs swordsman 1/);
    assert.doesNotMatch(r.fix, /--model/);
  });
  it('review rule: the next step never offers a hand-logged review with --model', () => {
    for (const s of [withReviews([]), withReviews([rv({ codeChangedSince: true })]), withReviews([rv({ verdict: 'FAIL' })])]) {
      for (const r of decideLand(s).refusals) assert.doesNotMatch(r.fix, /--model/);
    }
  });
  it('review rule: there is no override, and --force is still refused', () => {
    const d = decideLand({ ...withReviews([]), force: true, skipReview: true, review: { ...withReviews([]).review, override: true } });
    assert.ok(d.refusals.some((x) => x.rule === 'never-force'));
    assert.ok(d.refusals.some((x) => x.rule === 'review-required'));
    assert.equal(parseLandArgs(['b', '--skip-review']).unknown[0], '--skip-review');
  });
  it('permission loosening: adds to allow or removes ask/deny; tightening and equal are fine', () => {
    const p = (o) => JSON.stringify({ permissions: o });
    assert.equal(loosensPermissions(p({ allow: ['a'] }), p({ allow: ['a', 'b'] })), true);
    assert.equal(loosensPermissions(p({ deny: ['a', 'b'] }), p({ deny: ['a'] })), true);
    assert.equal(loosensPermissions(p({ ask: ['a'] }), p({})), true);
    assert.equal(loosensPermissions(p({ allow: ['a', 'b'], deny: ['x'] }), p({ allow: ['a'], deny: ['x', 'y'] })), false);
    assert.equal(loosensPermissions('', p({ deny: ['x'] })), false);
    assert.equal(loosensPermissions(p({}), 'not json'), true);
  });
  it('parses args; any force flag is flagged', () => {
    assert.deepEqual(parseLandArgs(['b']), { branch: 'b', force: false, unknown: [] });
    assert.equal(parseLandArgs(['b', '--force-with-lease']).force, true);
    assert.equal(parseLandArgs(['-f', 'b']).force, true);
    assert.deepEqual(parseLandArgs(['b', '--x']).unknown, ['--x']);
  });
});

describe('land against a local bare remote (seam 1)', () => {
  it('refuses a read-only shared checkout before fetching or pushing', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const fetchHead = join(f.work, '.git', 'FETCH_HEAD');
      writeFileSync(fetchHead, 'untouched');
      const linked = join(f.base, 'linked');
      sh(f.work, 'worktree', 'add', '-q', '-b', 'side', linked);
      chmodSync(f.work, 0o555);
      const fromLinked = land({ work: linked }, 't1');
      assert.equal(fromLinked.status, 1);
      assert.match(fromLinked.stderr, /shared checkout.*not writable/);
      const res = land(f, 't1');
      assert.equal(readFileSync(fetchHead, 'utf8'), 'untouched');
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /shared checkout.*not writable/);
      assert.ok(res.stderr.includes(f.work), res.stderr);
      assert.match(res.stderr, /node .*land\.mjs t1/);
    } finally {
      chmodSync(f.work, 0o755);
      f.cleanup();
    }
  });

  const ticket = 'docs/plans/feat/issues/27-thing.md';
  for (const [route, ticketArg] of [
    ['under its own name', null],
    ['after fetch-back by path', ticket],
    ['after fetch-back by shared number', '27'],
  ]) {
    it(`lands a mapped build ${route} with same-model advice`, () => {
      const f = fixture();
      try {
        mkdirSync(join(f.work, 'docs/plans/feat/issues'), { recursive: true });
        writeFileSync(join(f.work, ticket), '# 27');
        const alternative = { model: 'rev-1', provider: 'maker-b', reviews: ['maker-a'] };
        writeFileSync(join(f.work, 'docs/agents/staffing.json'), JSON.stringify({ roles: { swordsman: [alternative] } }));
        sh(f.work, 'add', 'docs');
        sh(f.work, 'commit', '-qm', 'ticket and staffing');
        sh(f.work, 'push', '-q', 'origin', 'main');
        const source = 'v1-27';
        commitOn(f.work, source, 'one.txt');
        logLines(f, [{ ...buildLog('docs/plans/other/issues/27-other.md'), id: 'other', branch: 'other-27' }]);
        logLines(f, [{ ...buildLog(ticket), branch: source, machine: 'box-a', tokens: 120, costUsd: 0.25, quotaPct: 3 }]);
        const branch = ticketArg ? '27-far-2' : source;
        if (ticketArg) {
          const clone = join(f.base, 'clone');
          sh(f.base, 'clone', '-q', '-b', source, f.work, clone);
          sh(f.work, 'branch', '-D', source);
          execFileSync(process.execPath, [join(KIT, 'fetch-back.mjs'), clone, ticketArg, 'far', '2'],
            { cwd: f.work, env: cleanEnv() });
          const log = readFileSync(join(f.work, '.git', 'calls.jsonl'), 'utf8');
          const [, original, ...copies] = log.trim().split('\n').map(JSON.parse);
          assert.deepEqual(copies, [{ ...original, branch }]);
        }
        const head = sh(f.work, 'rev-parse', branch);
        logLines(f, reviewLog(head, ticket, { model: 'build-1', provider: 'maker-a' }));
        const res = land(f, '--ticket', ticket, branch);
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stderr, /build-1 uses the same model as the build/);
        assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
      } finally { f.cleanup(); }
    });
  }

  it('lands a pushed branch after following the conflict commands and reviewing the new head', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'a.txt', 'ticket\n');
      sh(f.work, 'push', '-q', 'origin', 't1');
      const old = sh(f.work, 'rev-parse', 't1');
      logLines(f, [buildLog(), reviewLog(old)]);
      const tree = join(f.base, 'ticket');
      sh(f.work, 'worktree', 'add', '-q', tree, 't1');
      writeFileSync(join(f.work, 'a.txt'), 'main\n');
      sh(f.work, 'commit', '-qam', 'main moves');
      sh(f.work, 'push', '-q', 'origin', 'main');
      const main = sh(f.bare, 'rev-parse', 'main');

      const first = land(f, 't1');
      const run = (command) => spawnSync('sh', ['-c', command], {
        cwd: tree, encoding: 'utf8', env: { ...cleanEnv(), GIT_EDITOR: 'true' },
      });
      const commands = (result) => result.stderr.trim().split('\n').map((line) => line.trim())
        .filter((line) => line.startsWith('git '));
      const [firstBackup, firstRebase] = commands(first);
      assert.equal(run(firstBackup).status, 0);
      assert.equal(sh(tree, 'rev-parse', 'backup-' + old), old);
      assert.equal(run(firstRebase).status, 1);
      sh(tree, 'rebase', '--abort');

      const conflict = land(f, 't1');
      assert.equal(conflict.status, 1);
      assert.match(conflict.stderr, /rebase-conflict/);
      assert.match(conflict.stderr, /full review/);
      assert.equal(sh(f.bare, 'rev-parse', 't1'), old);
      const retry = commands(conflict);
      // The backup was made above, so it is not asked for again.
      const [rebase, stage, resume, list, push] = retry;
      assert.equal(retry.length, 5, conflict.stderr);
      assert.match(conflict.stderr, /already holds this tip/);
      assert.equal(run(rebase).status, 1);
      assert.match(sh(tree, 'status', '--short'), /UU a.txt/);
      writeFileSync(join(tree, 'a.txt'), 'resolved\n');
      assert.equal(run(stage).status, 0);
      assert.equal(run(resume).status, 0);
      const head = sh(tree, 'rev-parse', 'HEAD');
      assert.notEqual(head, old);
      assert.equal(sh(tree, 'rev-parse', 'backup-' + old), old);
      assert.equal(run(list).stdout.trim(), 'M\ta.txt');

      // Even a background fetch must not authorize overwriting a newer ticket tip.
      sh(f.bare, 'update-ref', 'refs/heads/t1', main, old);
      sh(tree, 'fetch', '-q', 'origin');
      assert.notEqual(run(push).status, 0);
      assert.equal(sh(f.bare, 'rev-parse', 't1'), main);
      sh(f.bare, 'update-ref', 'refs/heads/t1', old, main);
      assert.equal(run(push).status, 0);
      assert.equal(sh(f.bare, 'rev-parse', 't1'), head);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), main);
      const stale = land(f, 't1');
      assert.equal(stale.status, 1);
      assert.match(stale.stderr, /review-required/);
      assert.doesNotMatch(stale.stderr, /rebased-branch|diverged-branch/);
      logLines(f, reviewLog(head));
      const landed = land(f, 't1');
      assert.equal(landed.status, 0, landed.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), head);
      assert.equal(sh(f.bare, 'show', 'main:a.txt'), 'resolved');
    } finally { f.cleanup(); }
  });

  it('a rebase that stops without a conflict shows git\'s error and no advice to rewrite the branch', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      // Main moved, so the rebase has a commit to write, and signing it fails.
      writeFileSync(join(f.work, 'm.txt'), 'm\n');
      sh(f.work, 'add', 'm.txt');
      sh(f.work, 'commit', '-qm', 'main adds m.txt');
      sh(f.work, 'push', '-q', 'origin', 'main');
      sh(f.work, 'config', 'commit.gpgsign', 'true');
      sh(f.work, 'config', 'gpg.format', 'openpgp');
      sh(f.work, 'config', 'gpg.program', 'false');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by rebase-failed/);
      assert.match(res.stderr, /failed to sign the data/);
      assert.match(res.stderr, /correct what git reports/);
      assert.doesNotMatch(res.stderr, /conflict|force|spelling/i);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
    } finally { f.cleanup(); }
  });

  // Main splits `dir` in two and the branch adds a file to it: git cannot say where that file goes.
  const splitFolder = (f, dir) => {
    mkdirSync(join(f.work, dir));
    mainWrites(f, { [`${dir}/one`]: 'one\n', [`${dir}/two`]: 'two\n' });
    commitOn(f.work, 't1', `${dir}/three`);
    const head = sh(f.work, 'rev-parse', 't1');
    logLines(f, [buildLog(), reviewLog(head)]);
    for (const [file, to] of [['one', 'e'], ['two', 'g']]) {
      mkdirSync(join(f.work, to));
      sh(f.work, 'mv', `${dir}/${file}`, `${to}/${file}`);
    }
    sh(f.work, 'commit', '-qm', 'main splits the folder');
    sh(f.work, 'push', '-q', 'origin', 'main');
    return head;
  };

  it('a rebase that stops with no conflicted file names the commit and says what to do', () => {
    const f = fixture();
    try {
      const head = splitFolder(f, 'd');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by rebase-failed/);
      assert.match(res.stderr, new RegExp(`stopped at commit ${head.slice(0, 7)} with no file conflicted`));
      assert.match(res.stderr, /a conflict it could not put in any file, such as a folder split in two/);
      assert.match(res.stderr, /by hand.*or stop and ask the navigator/);
      assert.doesNotMatch(res.stderr, /correct what git reports|CONFLICT \(/);
      for (const [, command] of res.stderr.matchAll(/`(git [^`]+)`/g)) assert.equal(checkCommand(command).ok, true, command);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(sh(f.work, 'rev-parse', 't1'), head);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
    } finally { f.cleanup(); }
  });

  it('a file name with a newline puts no line of its own into the output of a stopped rebase', () => {
    const f = fixture();
    try {
      splitFolder(f, 'd\nFix: forged');
      const res = land(f, 't1');
      assert.match(res.stderr, /with no file conflicted/);
      assert.doesNotMatch(res.stdout + res.stderr, /^\s*Fix: forged/m);
    } finally { f.cleanup(); }
  });

  describe('two spellings of one file, on a disk that ignores case', () => {
    const [LOWER, UPPER] = ['.claude/settings.json', '.claude/Settings.json'];
    // Git can hold both names; only the index can put the second one there.
    const stage = (dir, file, text) => {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: text, encoding: 'utf8', env: cleanEnv() }).trim();
      sh(dir, 'update-index', '--add', '--cacheinfo', `100644,${blob},${file}`);
    };
    const commitPair = (dir, upper = '{ }\n') => {
      stage(dir, LOWER, '{}\n');
      stage(dir, UPPER, upper);
      sh(dir, 'commit', '-q', '-m', 'pair');
    };
    const branchWithWork = (f, start) => {
      sh(f.work, 'branch', 't1', start);
      const wt = join(f.base, 't1');
      sh(f.work, 'worktree', 'add', '-q', wt, 't1');
      writeFileSync(join(wt, 'one.txt'), 'x\n');
      sh(wt, 'add', 'one.txt');
      sh(wt, 'commit', '-q', '-m', 'add one.txt');
      return wt;
    };
    const refused = (f, rule) => {
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, new RegExp(`land refused by ${rule}`));
      assert.ok(res.stderr.includes(`'${LOWER}'`) && res.stderr.includes(`'${UPPER}'`), res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      return res.stderr;
    };
    // Runs a printed command as a shell reads it.
    const run = (dir, command) => execFileSync('sh', ['-c', command], { cwd: dir, env: cleanEnv(), stdio: 'pipe' });
    const printed = (text) => [...text.matchAll(/`(git [^`]+)`/g)].map((m) => m[1]);
    const drop = (dir, text) => {
      run(dir, printed(text).find((command) => / rm --cached -- /.test(command)));
      sh(dir, 'commit', '-q', '-m', 'one spelling');
    };

    it('on a checked-out main: names both and the way out, which works, also for a branch cut from the pair', needsCaseBlindDisk, () => {
      const f = fixture();
      try {
        mkdirSync(join(f.work, '.claude'));
        commitPair(f.work);
        sh(f.work, 'push', '-q', 'origin', 'main');
        sh(f.work, 'checkout', '-q', '--', '.');
        const wt = branchWithWork(f, 'main');
        const said = refused(f, 'clean-tree');
        assert.match(said, /main holds two spellings/);
        assert.match(said, /ask the captain/);
        assert.doesNotMatch(said, /commit them/);
        drop(f.work, said);
        sh(f.work, 'push', '-q', 'origin', 'main');
        assert.equal(sh(f.work, 'status', '--porcelain', '--untracked-files=no'), '');
        const onBranch = refused(f, 'rebase-failed');
        assert.match(onBranch, /t1 holds two spellings/);
        drop(wt, onBranch);
        logLines(f, reviewLog(sh(f.work, 'rev-parse', 't1')));
        const landed = land(f, 't1');
        assert.equal(landed.status, 0, landed.stderr);
        assert.equal(sh(f.bare, 'ls-tree', '-r', '--name-only', 'main', '.claude'), LOWER);
      } finally { f.cleanup(); }
    });

    it('on origin main only: the stopped rebase names both and says main holds them', needsCaseBlindDisk, () => {
      const f = fixture();
      try {
        const other = join(f.base, 'other');
        sh(f.base, 'clone', '-q', '-b', 'main', f.bare, other);
        sh(other, 'config', 'user.name', 'o');
        sh(other, 'config', 'user.email', 'o@example.com');
        mkdirSync(join(other, '.claude'));
        commitPair(other);
        sh(other, 'push', '-q', 'origin', 'main');
        sh(f.work, 'fetch', '-q');
        branchWithWork(f, 'origin/main');
        const said = refused(f, 'rebase-failed');
        assert.match(said, /main holds two spellings/);
        assert.match(said, /ask the captain.*git --literal-pathspecs rm --cached/s);
      } finally { f.cleanup(); }
    });

    for (const removed of [false, true]) it(`added by the branch${removed ? ' and removed again' : ''}: names both and says to fix the branch`, needsCaseBlindDisk, () => {
      const f = fixture();
      try {
        sh(f.work, 'switch', '-q', '-c', 't1');
        mkdirSync(join(f.work, '.claude'));
        commitPair(f.work);
        if (removed) {
          sh(f.work, 'rm', '-q', '--cached', '--', UPPER);
          sh(f.work, 'commit', '-q', '-m', 'drop');
        }
        sh(f.work, 'switch', '-q', '-f', 'main');
        // Main moved, so the rebase replays the branch's commits one by one.
        mainWrites(f, { 'm.txt': 'm\n' });
        const said = refused(f, 'rebase-failed');
        assert.match(said, removed ? /the rebase of t1 onto main holds two spellings/ : /t1 holds two spellings/);
        assert.match(said, /no commit that t1 adds to main may hold both/);
        assert.doesNotMatch(said, /ask the captain/);
      } finally { f.cleanup(); }
    });

    it('the printed command takes one file name out, not every name it matches as a pattern', needsCaseBlindDisk, () => {
      const f = fixture();
      try {
        for (const [file, text] of [['[ID].tsx', 'one\n'], ['[id].tsx', 'two\n'], ['I.tsx', 'i\n'], ['D.tsx', 'd\n']]) stage(f.work, file, text);
        sh(f.work, 'commit', '-q', '-m', 'pages');
        sh(f.work, 'push', '-q', 'origin', 'main');
        sh(f.work, 'checkout', '-q', '--', '.');
        branchWithWork(f, 'main');
        logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
        const res = land(f, 't1');
        assert.match(res.stderr, /land refused by clean-tree/);
        drop(f.work, res.stderr);
        assert.match(sh(f.work, 'show', '--format=', '--name-status', 'HEAD'), /^D\t\[(ID|id)\]\.tsx$/);
      } finally { f.cleanup(); }
    });

    for (const [pair, upper] of [['an identical', '{}\n'], ['a differing', '{ }\n']]) it(`guard: a user's own edit beside ${pair} pair is refused as an uncommitted change, not as two spellings`, needsCaseBlindDisk, () => {
      const f = fixture();
      try {
        mkdirSync(join(f.work, '.claude'));
        commitPair(f.work, upper);
        sh(f.work, 'push', '-q', 'origin', 'main');
        sh(f.work, 'checkout', '-q', '--', '.');
        branchWithWork(f, 'main');
        writeFileSync(join(f.work, LOWER), '{"mine":1}\n');
        logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
        const res = land(f, 't1');
        assert.match(res.stderr, /land refused by clean-tree/);
        assert.doesNotMatch(res.stderr, /spelling/);
      } finally { f.cleanup(); }
    });

    it('guard: a signing failure while replaying a commit that holds a pair keeps git\'s words', needsCaseBlindDisk, () => {
      const f = fixture();
      try {
        sh(f.work, 'switch', '-q', '-c', 't1');
        mkdirSync(join(f.work, '.claude'));
        commitPair(f.work);
        sh(f.work, 'rm', '-q', '--cached', '--', UPPER);
        sh(f.work, 'commit', '-q', '-m', 'drop');
        sh(f.work, 'switch', '-q', '-f', 'main');
        mainWrites(f, { 'm.txt': 'm\n' });
        sh(f.work, 'config', 'commit.gpgsign', 'true');
        sh(f.work, 'config', 'gpg.program', 'false');
        logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
        const res = land(f, 't1');
        assert.match(res.stderr, /land refused by rebase-failed/);
        assert.match(res.stderr, /failed to sign the data/);
        assert.match(res.stderr, /correct what git reports/);
        assert.doesNotMatch(res.stderr, /spelling/);
      } finally { f.cleanup(); }
    });

    for (const [name, kept] of [['lower', LOWER], ['upper', UPPER]]) it(`origin main already keeps only the ${name}-case one: the printed steps work`, needsCaseBlindDisk, () => {
      const f = fixture();
      try {
        mkdirSync(join(f.work, '.claude'));
        commitPair(f.work);
        sh(f.work, 'push', '-q', 'origin', 'main');
        sh(f.work, 'checkout', '-q', '--', '.');
        const other = join(f.base, 'other');
        sh(f.base, 'clone', '-q', '-b', 'main', f.bare, other);
        sh(other, 'config', 'user.name', 'o');
        sh(other, 'config', 'user.email', 'o@example.com');
        sh(other, 'rm', '-q', '--cached', '--', kept === LOWER ? UPPER : LOWER);
        sh(other, 'commit', '-q', '-m', 'one spelling');
        sh(other, 'push', '-q', 'origin', 'main');
        sh(f.work, 'fetch', '-q');
        branchWithWork(f, 'origin/main');
        const said = refused(f, 'clean-tree');
        assert.match(said, /already keeps only/);
        for (const command of printed(said)) run(f.work, command);
        assert.equal(sh(f.work, 'status', '--porcelain', '--untracked-files=no'), '');
        const landed = land(f, 't1');
        assert.equal(landed.status, 0, landed.stderr);
      } finally { f.cleanup(); }
    });
  });

  it('a conflict git already has a recorded resolution for is still a conflict', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'a.txt', 'ticket\n');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      writeFileSync(join(f.work, 'a.txt'), 'main\n');
      sh(f.work, 'commit', '-qam', 'main moves');
      sh(f.work, 'push', '-q', 'origin', 'main');
      sh(f.work, 'config', 'rerere.enabled', 'true');
      sh(f.work, 'config', 'rerere.autoUpdate', 'true');
      // Resolve it once on a copy of the branch, so git records the resolution.
      sh(f.work, 'switch', '-q', '-c', 'practice', 't1');
      const quietly = (...args) => spawnSync('git', args, { cwd: f.work, encoding: 'utf8', env: cleanEnv() }).status;
      assert.notEqual(quietly('rebase', 'main'), 0);
      writeFileSync(join(f.work, 'a.txt'), 'both\n');
      sh(f.work, 'add', 'a.txt');
      assert.equal(quietly('-c', 'core.editor=true', 'rebase', '--continue'), 0);
      sh(f.work, 'switch', '-q', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by rebase-conflict/);
    } finally { f.cleanup(); }
  });

  // t1 commits one.txt, main moves, and t1 merges main without a conflict. `adapt` then edits
  // the tree inside the merge commit. Returns the merge commit, reviewed and passed.
  function mergedBranch(f, adapt) {
    commitOn(f.work, 't1', 'one.txt', 'v=1\n');
    moveMain(f, 'm.txt');
    sh(f.work, 'switch', '-q', 't1');
    sh(f.work, 'merge', '-q', '--no-ff', '--no-commit', 'main');
    if (adapt) writeFileSync(join(f.work, 'one.txt'), adapt);
    sh(f.work, 'add', '.');
    sh(f.work, 'commit', '-q', '-m', 'merge main');
    const head = sh(f.work, 'rev-parse', 'HEAD');
    sh(f.work, 'switch', '-q', 'main');
    logLines(f, [buildLog(), reviewLog(head)]);
    return head;
  }
  function moveMain(f, file) {
    writeFileSync(join(f.work, file), 'm\n');
    sh(f.work, 'add', file);
    sh(f.work, 'commit', '-q', '-m', `main adds ${file}`);
    sh(f.work, 'push', '-q', 'origin', 'main');
  }

  it('refuses a merge commit that holds a change of its own, naming it, and origin does not move', needsWriteTree, () => {
    const f = fixture();
    try {
      const merge = mergedBranch(f, 'v=2 // adapted to m\n');
      // A plain merge above it is not the one to name.
      moveMain(f, 'n.txt');
      sh(f.work, 'switch', '-q', 't1');
      sh(f.work, 'merge', '-q', '--no-ff', '-m', 'plain merge', 'main');
      const plain = sh(f.work, 'rev-parse', 'HEAD');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, reviewLog(plain));
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /merge-keeps-changes/);
      const why = res.stderr.split('\n').find((l) => l.includes('merge-keeps-changes'));
      assert.ok(why.includes(merge.slice(0, 7)), why);
      assert.ok(!why.includes(plain.slice(0, 7)), why);
      assert.equal(sh(f.work, 'rev-parse', 't1'), plain);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
    } finally { f.cleanup(); }
  });

  it('lands a plain merge of main, also when main moved again since', needsWriteTree, () => {
    for (const movedAgain of [false, true]) {
      const f = fixture();
      try {
        mergedBranch(f, null);
        if (movedAgain) moveMain(f, 'n.txt');
        const res = land(f, 't1');
        assert.equal(res.status, 0, res.stderr);
        assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'v=1');
      } finally { f.cleanup(); }
    }
  });

  it('the printed merge fix, followed on a pushed branch and reviewed, lands the change', needsWriteTree, () => {
    const f = fixture();
    try {
      mergedBranch(f, 'v=2 // adapted to m\n');
      sh(f.work, 'push', '-q', 'origin', 't1');
      moveMain(f, 'n.txt');
      const tree = join(f.base, 'ticket');
      sh(f.work, 'worktree', 'add', '-q', tree, 't1');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /merge-keeps-changes/);
      const commands = res.stderr.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('git '));
      assert.equal(commands.length, 8, res.stderr);
      for (const command of commands) {
        const ran = spawnSync('sh', ['-c', command], { cwd: tree, encoding: 'utf8', env: cleanEnv() });
        assert.equal(ran.status, 0, `${command}\n${ran.stderr}`);
      }
      assert.match(land(f, 't1').stderr, /review-required/);
      logLines(f, reviewLog(sh(tree, 'rev-parse', 'HEAD')));
      const landed = land(f, 't1');
      assert.equal(landed.status, 0, landed.stderr);
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'v=2 // adapted to m');
      assert.equal(sh(f.bare, 'show', 'main:n.txt'), 'm');
    } finally { f.cleanup(); }
  });

  it('the printed push sends the branch and no tag, with push.followTags set', needsWriteTree, () => {
    const f = fixture();
    try {
      mergedBranch(f, 'v=2 // adapted to m\n');
      sh(f.work, 'push', '-q', 'origin', 't1');
      // An annotated tag origin lacks, on a commit every rewrite of t1 still holds.
      sh(f.work, 'tag', '-a', '-m', 'mine', 'local-only', 'main');
      sh(f.work, 'config', 'push.followTags', 'true');
      const res = land(giveTree(f), 't1');
      assert.match(res.stderr, /merge-keeps-changes/);
      const { head } = followFix(f, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 't1'), head);
      assert.equal(sh(f.bare, 'tag', '--list'), '');
    } finally { f.cleanup(); }
  });

  it('refuses a merge commit git cannot compare, or can only remake with a conflict', () => {
    for (const [status, want] of [[129, /git 2\.38/], [1, /would drop changes held in/]]) {
      const f = fixture();
      try {
        const merge = mergedBranch(f, null);
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = landWithMergeTree(f, status);
        assert.equal(res.status, 1, res.stderr);
        assert.match(res.stderr, /merge-keeps-changes/);
        assert.match(res.stderr, want);
        assert.ok(res.stderr.includes(merge.slice(0, 7)), res.stderr);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      } finally { f.cleanup(); }
    }
  });

  it('refuses a merge of more than two parents, which git cannot remake', () => {
    const f = fixture();
    try {
      for (const name of ['t1', 'side1', 'side2']) commitOn(f.work, name, `${name}.txt`);
      sh(f.work, 'switch', '-q', 't1');
      sh(f.work, 'merge', '-q', '-m', 'octopus', 'side1', 'side2');
      const merge = sh(f.work, 'rev-parse', 'HEAD');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(), reviewLog(merge)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /merge-keeps-changes.*more than two parents/);
      assert.doesNotMatch(res.stderr, /2\.38/);
      assert.ok(res.stderr.includes(merge.slice(0, 7)), res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  });

  it('refuses a merge git fails to remake for another reason, and prints what git said', () => {
    const f = fixture();
    try {
      const merge = mergedBranch(f, null);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landWithMergeTree(f, 128, 'fatal: some reason');
      const why = res.stderr.split('\n').find((l) => l.includes('merge-keeps-changes'));
      assert.ok(why.includes(merge.slice(0, 7)), why);
      assert.match(why, /git said: fatal: some reason/);
      assert.doesNotMatch(why, /2\.38|two parents/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  });

  it('a merge of another history is refused with the real reason, and the printed fix lands it', () => {
    const f = fixture();
    try {
      sh(f.work, 'switch', '-q', '--orphan', 'lib');
      writeFileSync(join(f.work, 'lib.txt'), 'lib\n');
      sh(f.work, 'add', 'lib.txt');
      sh(f.work, 'commit', '-q', '-m', 'lib');
      sh(f.work, 'switch', '-q', '-c', 't1', 'main');
      sh(f.work, 'merge', '-q', '--allow-unrelated-histories', '-m', 'import lib', 'lib');
      const merge = sh(f.work, 'rev-parse', 'HEAD');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(), reviewLog(merge)]);
      const res = land(giveTree(f), 't1');
      assert.equal(res.status, 1);
      const why = res.stderr.split('\n').find((l) => l.includes('merge-keeps-changes'));
      assert.ok(why.includes(merge.slice(0, 7)), why);
      // A git older than 2.38 fails with the same exit code, and there it is the reason.
      if (needsWriteTree.skip) assert.match(why, /git 2\.38/);
      else {
        assert.match(why, /unrelated histories/);
        assert.doesNotMatch(why, /2\.38|two parents/);
      }
      const { head } = followFix(f, res.stderr);
      logLines(f, reviewLog(head));
      const landed = land(f, 't1');
      assert.equal(landed.status, 0, landed.stderr);
      assert.equal(sh(f.bare, 'show', 'main:lib.txt'), 'lib');
    } finally { f.cleanup(); }
  });

  // Puts a git first on the PATH whose merge-tree always exits with `status`. With `said` it
  // knows --write-tree and prints that error; without, it is an old git. `line` is shell that sees
  // every other call first, with the real git as $real.
  function landWithMergeTree(f, status, said = '', { line = '', env = { LAND_REPO_ROOT: f.work } } = {}) {
    const bin = join(f.base, 'bin');
    mkdirSync(bin, { recursive: true });
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh
real='${realGit}'
${line}
[ "$1" = merge-tree ] || exec "$real" "$@"
[ -n "${said}" ] && [ "$2" = -h ] && echo 'usage: git merge-tree [--write-tree]' && exit 129
echo "${said}" >&2
exit ${status}
`);
    chmodSync(join(bin, 'git'), 0o755);
    return spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
      cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), ...env, PATH: `${bin}:${process.env.PATH}` },
    });
  }
  // Runs the command lines a refusal printed, in a worktree of t1. `onStop` handles a merge
  // that stops at a conflict. A commit that git says has nothing to commit ends the steps
  // (`nothingLeft`), as the printed sentence says. Returns the new head and the printed list too.
  // The worktree must be there before land runs: without one, land prints no steps.
  function giveTree(f, name = 't1') {
    sh(f.work, 'worktree', 'add', '-q', join(f.base, 'ticket'), name);
    return f;
  }
  function followFix(f, stderr, onStop, name = 't1', folder = '.') {
    const tree = join(f.base, 'ticket');
    const cwd = join(tree, folder);
    mkdirSync(cwd, { recursive: true });
    let list = null;
    for (const command of stderr.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('git '))) {
      const ran = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8', env: cleanEnv() });
      if (ran.status !== 0 && command.startsWith('git commit ') && /nothing to commit/.test(ran.stdout)) {
        return { head: sh(tree, 'rev-parse', 'HEAD'), nothingLeft: true };
      }
      if (ran.status !== 0 && onStop && command.startsWith('git merge ')) onStop(tree);
      else assert.equal(ran.status, 0, `${command}\n${ran.stdout}${ran.stderr}`);
      if (command.startsWith('git -c diff.relative=false diff ')) list = ran.stdout.trim();
    }
    return { head: sh(tree, 'rev-parse', 'HEAD'), nothingLeft: false, list };
  }
  // Follows a printed fix whose result main already holds: git finds nothing to commit, the
  // sentence before that command says what it means, and the backup still holds the old tip.
  function assertNothingLeft(f, stderr) {
    const tip = sh(f.work, 'rev-parse', 't1');
    const { head, nothingLeft } = followFix(f, stderr);
    assert.ok(nothingLeft, stderr);
    const sentence = stderr.indexOf('If git says there is nothing to commit, the result is what main already holds: stop here.');
    assert.ok(sentence > 0 && sentence < stderr.indexOf('git commit -m'), stderr);
    assert.equal(head, sh(f.work, 'rev-parse', 'origin/main'));
    assert.equal(sh(f.work, 'rev-parse', `backup-${tip}`), tip);
  }
  // t1 merges main with a hand-resolved a.txt and a change of its own to one.txt, and is pushed.
  function resolvedBranch(f) {
    commitOn(f.work, 't1', 'one.txt', 'v=1\n');
    sh(f.work, 'switch', '-q', 't1');
    writeFileSync(join(f.work, 'a.txt'), 'ticket\n');
    sh(f.work, 'commit', '-q', '-am', 'ticket edits a.txt');
    sh(f.work, 'switch', '-q', 'main');
    mainWrites(f, { 'a.txt': 'main\n' });
    sh(f.work, 'switch', '-q', 't1');
    assert.notEqual(spawnSync('git', ['merge', '-q', 'main'], { cwd: f.work, env: cleanEnv() }).status, 0);
    writeFileSync(join(f.work, 'a.txt'), 'both\n');
    writeFileSync(join(f.work, 'one.txt'), 'v=2 // adapted\n');
    sh(f.work, 'commit', '-q', '-am', 'merge main');
    const merge = sh(f.work, 'rev-parse', 'HEAD');
    sh(f.work, 'push', '-q', 'origin', 't1');
    sh(f.work, 'switch', '-q', 'main');
    return merge;
  }

  it('a rebase conflict names a merge with changes of its own, and the printed steps keep them', () => {
    for (const mainConflictsAgain of [false, true]) {
      const f = fixture();
      try {
        const merge = resolvedBranch(f);
        if (mainConflictsAgain) mainWrites(f, { 'a.txt': 'main again\n' });
        logLines(f, [buildLog(), reviewLog(merge)]);
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = land(giveTree(f), 't1');
        assert.equal(res.status, 1);
        assert.match(res.stderr, /rebase-conflict/);
        assert.ok(res.stderr.split('\n')[0].includes(merge.slice(0, 7)), res.stderr);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);

        let stops = 0;
        const { head, nothingLeft } = followFix(f, res.stderr, (tree) => {
          stops += 1;
          writeFileSync(join(tree, 'a.txt'), 'all three\n');
          for (const command of ['git add -u :/', 'git commit --no-edit']) {
            assert.ok(res.stderr.includes(`\`${command}\``), res.stderr);
            assert.equal(spawnSync('sh', ['-c', command], { cwd: tree, env: cleanEnv() }).status, 0, command);
          }
        });
        assert.equal(nothingLeft, false);
        assert.equal(stops, mainConflictsAgain ? 1 : 0);
        logLines(f, reviewLog(head));
        const landed = land(f, 't1');
        assert.equal(landed.status, 0, landed.stderr);
        assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'v=2 // adapted');
        assert.equal(sh(f.bare, 'show', 'main:a.txt'), mainConflictsAgain ? 'all three' : 'both');
      } finally { f.cleanup(); }
    }
  });

  it('the printed merge fix keeps everything when the user set merge options for the branch', () => {
    for (const options of ['--squash', '-s ours']) {
      const f = fixture();
      try {
        const merge = resolvedBranch(f);
        moveMain(f, 'n.txt');
        sh(f.work, 'config', 'branch.t1.mergeOptions', options);
        logLines(f, [buildLog(), reviewLog(merge)]);
        const res = land(giveTree(f), 't1');
        assert.equal(res.status, 1);
        const { head, nothingLeft } = followFix(f, res.stderr);
        assert.equal(nothingLeft, false);
        logLines(f, reviewLog(head));
        const landed = land(f, 't1');
        assert.equal(landed.status, 0, landed.stderr);
        assert.equal(sh(f.bare, 'show', 'main:a.txt'), 'both');
        assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'v=2 // adapted');
        assert.equal(sh(f.bare, 'ls-tree', '--name-only', 'main', 'n.txt'), 'n.txt', options);
      } finally { f.cleanup(); }
    }
  });

  it('retries and lands when another land tightens a permission just after the rebase', () => {
    const f = fixture();
    try {
      const settings = '.claude/settings.json';
      const tight = '{"permissions":{"allow":[]}}\n';
      mkdirSync(join(f.work, '.claude'), { recursive: true });
      mainWrites(f, { [settings]: '{"permissions":{"allow":["Bash(rm *)"]}}\n' });
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      // The other land's commit, made now and pushed by the git below after the first rebase.
      const other = join(f.base, 'other');
      sh(f.base, 'clone', '-q', '-b', 'main', f.bare, other);
      writeFileSync(join(other, settings), tight);
      sh(other, '-c', 'user.name=o', '-c', 'user.email=o', 'commit', '-q', '-am', 'tighten');
      const bin = join(f.base, 'bin');
      mkdirSync(bin);
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      writeFileSync(join(bin, 'git'), `#!/bin/sh
case " $* " in *" rebase --quiet "*) ;; *) exec "${realGit}" "$@" ;; esac
"${realGit}" "$@" || exit $?
[ -e "${f.base}/pushed" ] && exit 0
touch "${f.base}/pushed"
"${realGit}" -C "${other}" push -q origin main && "${realGit}" -C "${f.work}" fetch -q origin
`);
      chmodSync(join(bin, 'git'), 0o755);
      const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
        cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /rebasing again/);
      assert.equal(sh(f.bare, 'show', `main:${settings}`), tight.trim());
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
    } finally { f.cleanup(); }
  });

  it('the printed merge fix, followed in a subfolder with diff.relative set, does not stop while changes remain', () => {
    const f = fixture();
    try {
      const merge = resolvedBranch(f);
      mainWrites(f, { 'n.txt': 'm\n' });
      sh(f.work, 'config', 'diff.relative', 'true');
      logLines(f, [buildLog(), reviewLog(merge)]);
      const { head, nothingLeft } = followFix(f, land(giveTree(f), 't1').stderr, undefined, 't1', 'sub');
      assert.equal(nothingLeft, false);
      logLines(f, reviewLog(head));
      const landed = land(f, 't1');
      assert.equal(landed.status, 0, landed.stderr);
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'v=2 // adapted');
      assert.equal(sh(f.bare, 'show', 'main:n.txt'), 'm');
    } finally { f.cleanup(); }
  });

  it('the printed merge fix ignores merge settings, also for a branch name that holds an equals sign', () => {
    for (const [key, value] of [['branch.t=1.mergeOptions', '--squash'], ['branch.t=1.mergeOptions', '-s ours'], ['pull.twohead', 'ours']]) {
      const f = fixture();
      try {
        const merge = resolvedBranch(f);
        moveMain(f, 'n.txt');
        sh(f.work, 'branch', '-m', 't1', 't=1');
        sh(f.work, 'config', key, value);
        logLines(f, [buildLog(), reviewLog(merge)]);
        const { head } = followFix(f, land(giveTree(f, 't=1'), 't=1').stderr, undefined, 't=1');
        logLines(f, reviewLog(head));
        const landed = land(f, 't=1');
        assert.equal(landed.status, 0, landed.stderr);
        assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'v=2 // adapted');
        assert.equal(sh(f.bare, 'ls-tree', '--name-only', 'main', 'n.txt'), 'n.txt', value);
      } finally { f.cleanup(); }
    }
  });

  for (const when of ['rebase', 'check']) it(`refuses when main takes the branch's tightening during the ${when} and the branch loosens it again`, () => {
    const f = fixture();
    try {
      const settings = '.claude/settings.json';
      const loose = '{"permissions":{"allow":["Bash(rm *)"]}}\n';
      mkdirSync(join(f.work, '.claude'), { recursive: true });
      mainWrites(f, { [settings]: loose });
      commitOn(f.work, 't1', 'one.txt');
      sh(f.work, 'switch', '-q', 't1');
      writeFileSync(join(f.work, settings), '{"permissions":{"allow":[]}}\n');
      sh(f.work, 'commit', '-q', '-am', 'tighten');
      const tight = sh(f.work, 'rev-parse', 'HEAD');
      writeFileSync(join(f.work, settings), loose);
      sh(f.work, 'commit', '-q', '-am', 'loosen');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 'HEAD'))]);
      sh(f.work, 'switch', '-q', 'main');
      const bin = join(f.base, 'bin');
      mkdirSync(bin);
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      writeFileSync(join(bin, 'git'), `#!/bin/sh
"${realGit}" "$@"; code=$?
case " $* " in *" rebase --quiet "*) touch "${f.base}/rebased" ;; esac
case " $* " in ${when === 'rebase' ? '*" rebase --quiet "*' : '*" rev-parse HEAD "*'}) ;; *) exit $code ;; esac
[ -e "${f.base}/rebased" ] || exit $code
[ -e "${f.base}/pushed" ] && exit $code
touch "${f.base}/pushed"
"${realGit}" -C "${f.work}" push -q origin ${tight}:refs/heads/main >&2
exit $code
`);
      chmodSync(join(bin, 'git'), 0o755);
      const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
        cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(sh(f.bare, 'rev-parse', 'main'), tight, `status ${res.status} ${res.stderr}`);
      assert.match(res.stderr, /permission-change/);
    } finally { f.cleanup(); }
  });

  it('the steps for a rebase conflict stop when main already holds the merged result', () => {
    const f = fixture();
    try {
      const merge = resolvedBranch(f);
      mainWrites(f, { 'a.txt': 'both\n', 'one.txt': 'v=2 // adapted\n' });
      logLines(f, [buildLog(), reviewLog(merge)]);
      const res = land(giveTree(f), 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /rebase-conflict/);
      assertNothingLeft(f, res.stderr);
    } finally { f.cleanup(); }
  });

  it('lands only commits of the branch, never one land wrote itself', needsWriteTree, () => {
    const f = fixture();
    try {
      // The branch and main make the same edit, and the branch merges main: nothing is lost.
      commitOn(f.work, 't1', 'one.txt');
      sh(f.work, 'switch', '-q', 't1');
      writeFileSync(join(f.work, 'a.txt'), 'same edit\n');
      sh(f.work, 'commit', '-q', '-am', 'edit a.txt');
      const own = sh(f.work, 'log', '--format=%s', 'main..t1').split('\n');
      sh(f.work, 'switch', '-q', 'main');
      mainWrites(f, { 'a.txt': 'same edit\n' });
      sh(f.work, 'switch', '-q', 't1');
      sh(f.work, 'merge', '-q', '--no-ff', '--no-edit', 'main');
      const head = sh(f.work, 'rev-parse', 'HEAD');
      sh(f.work, 'switch', '-q', 'main');
      const before = sh(f.bare, 'rev-parse', 'main');
      logLines(f, [buildLog(), reviewLog(head)]);
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      const landed = sh(f.bare, 'log', '--format=%s', `${before}..main`).split('\n');
      assert.deepEqual(landed.filter((subject) => !own.includes(subject)), []);
    } finally { f.cleanup(); }
  });

  // ---- What a clean rebase can lose (ticket 216) ----
  const bash = (f, script, cwd = f.work) => {
    const ran = spawnSync('bash', ['-ec', script], { cwd, encoding: 'utf8', env: cleanEnv() });
    assert.equal(ran.status, 0, `${script}\n${ran.stdout}${ran.stderr}`);
  };
  const pass = (f, name = 't1', ticket = '1') => logLines(f, [{ ...buildLog(ticket), id: `b${Math.random()}` }, reviewLog(sh(f.work, 'rev-parse', name), ticket)]);
  const has = (f, file) => sh(f.bare, 'ls-tree', '--name-only', 'main', file) === file;
  const refusedBy = (f, rule, ...args) => {
    const before = sh(f.bare, 'rev-parse', 'main');
    return refusal(f, land(f, 't1', ...args), rule, before);
  };
  const refusal = (f, res, rule, before) => {
    assert.equal(sh(f.bare, 'rev-parse', 'main'), before, res.stdout + res.stderr);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.doesNotMatch(res.stdout, /^landed/m);
    assert.match(res.stderr, new RegExp(`land refused by ${rule}`));
    assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
    return res.stderr;
  };
  const lands = (f, name = 't1') => {
    const res = land(f, name);
    assert.equal(res.status, 0, res.stderr);
    return res.stderr;
  };
  const withFixture = (body) => () => {
    const f = fixture();
    try { body(f); } finally { f.cleanup(); }
  };
  // t1 lands feature.txt (as a fast-forward, or rewritten because main moved), and main reverts it.
  // Returns the revert commit.
  function landedAndReverted(f, { rewritten = false, revert = 'git revert --no-edit HEAD' } = {}) {
    commitOn(f.work, 't1', 'feature.txt', 'one\ntwo\n');
    if (rewritten) moveMain(f, 'm.txt');
    pass(f);
    lands(f);
    assert.equal(sh(f.bare, 'rev-parse', 'main') === sh(f.work, 'rev-parse', 't1'), !rewritten);
    bash(f, `${revert}; git push -q origin main`);
    return sh(f.work, 'rev-parse', 'HEAD');
  }
  const addFix = (f, script = 'echo fix > fix.txt') => {
    bash(f, `git switch -q t1; ${script}; git add .; git commit -qm fix; git switch -q main`);
    pass(f);
  };

  // Runs one of the two ways that keeps-both-sides prints: 1 is the rebase, 2 the merge.
  const followWay = (f, said, way) => {
    const [first, second] = [said.indexOf('  (1) To land'), said.indexOf('  (2) To land')];
    assert.ok(first > 0 && second > first, said);
    return followFix(f, way === 1 ? said.slice(first, second) : said.slice(second));
  };

  // land does not ask whose work a revert took back, so none of these needs a rule of its own.
  const REVERTED = {
    'a fast-forward landing': (f) => landedAndReverted(f),
    'a short id in the revert': (f) => landedAndReverted(f, { revert: 'git -c revert.reference=true revert --no-edit HEAD' }),
    'a landing rewritten next to an edit of main': (f) => {
      bash(f, `seq 1 20 > n.txt; git add .; git commit -qm n; git push -q origin main
        git switch -qc t1; sed 's/^10$/ten/' n.txt > x; mv x n.txt; git commit -qam ten; git switch -q main; sed 's/^8$/eight/' n.txt > x; mv x n.txt; git commit -qam eight; git push -q origin main`);
      pass(f);
      lands(f);
      bash(f, 'git revert --no-edit HEAD; git push -q origin main');
      return sh(f.work, 'rev-parse', 'HEAD');
    },
    'a branch rebased onto its own landing': (f) => {
      commitOn(f.work, 't1', 'feature.txt');
      moveMain(f, 'm.txt');
      pass(f);
      lands(f);
      bash(f, 'git switch -q t1; git rebase -q main; git switch -q main; git revert --no-edit HEAD; git push -q origin main');
      return sh(f.work, 'rev-parse', 'HEAD');
    },
  };
  for (const [name, make] of Object.entries(REVERTED)) {
    it(`names a revert on main that the branch lacks, once, and lands: ${name}`, withFixture((f) => {
      const revert = make(f);
      addFix(f);
      const said = lands(f);
      assert.equal(said.match(new RegExp(`land warning: main reverted work since t1 last took it in: ${revert.slice(0, 7)}`, 'g'))?.length, 1, said);
      assert.ok(has(f, 'fix.txt'));
      // t1 holds the revert now.
      bash(f, 'git switch -q t1; git rebase -q main; echo more > more.txt; git add .; git commit -qm more; git switch -q main');
      pass(f);
      assert.doesNotMatch(lands(f), /reverted work/);
    }));
  }

  // The rebase or the merge is right, and only a person knows which: the first two have the same trees.
  const BOTH_WAYS = {
    'main reverted a rewritten landing': [(f) => landedAndReverted(f, { rewritten: true }), 2, true],
    'main removed that work by hand': [(f) => landedAndReverted(f, { rewritten: true, revert: "git rm -q feature.txt; git commit -qm 'drop the feature'" }), 1, false],
    'the branch merged main before the revert': [(f) => {
      commitOn(f.work, 't1', 'feature.txt');
      moveMain(f, 'm.txt');
      pass(f);
      lands(f);
      bash(f, 'git switch -q t1; git merge -q --no-ff --no-edit main; git switch -q main; git revert --no-edit HEAD; git push -q origin main');
    }, 1, true],
  };
  for (const [name, [make, wanted, holds]] of Object.entries(BOTH_WAYS)) {
    it(`refuses where a rebase and a merge differ, says what each does, and each way lands as it says: ${name}`, needsWriteTree, () => {
      for (const way of [1, 2]) {
        const f = fixture();
        try {
          make(f);
          addFix(f);
          const said = refusedBy(giveTree(f), 'keeps-both-sides');
          const effect = new RegExp(`\\(${way}\\) the ${way === 1 ? 'rebase' : 'merge'} (changes|leaves) feature\\.txt`).exec(said)?.[1];
          const before = sh(f.bare, 'rev-parse', 'main');
          const { list } = followWay(f, said, way);
          pass(f);
          lands(f);
          assert.equal(sh(f.bare, 'diff-tree', '-r', '--name-status', '--no-renames', before, 'main'), list);
          assert.equal(has(f, 'feature.txt'), effect === 'changes', said);
          assert.equal(has(f, 'feature.txt') === holds, way === wanted);
          assert.ok(has(f, 'fix.txt'));
        } finally { f.cleanup(); }
      }
    });
  }

  it('says nothing to land when the rebase leaves nothing', withFixture((f) => {
    commitOn(f.work, 't1', 'one.txt');
    moveMain(f, 'm.txt');
    pass(f);
    lands(f);
    const said = refusedBy(f, 'nothing-to-land');
    assert.match(said, /already in the history of main/);
    assert.doesNotMatch(said, /no commits beyond/);
  }));

  // Case C: the branch makes and reverts an edit that main makes too.
  function editAndRevert(f, merge) {
    bash(f, `git switch -qc t1; echo one > one.txt; git add .; git commit -qm one
      echo edit > a.txt; git commit -qam edit; git revert --no-edit HEAD
      git switch -q main; echo edit > a.txt; git commit -qam 'main edits a'; git push -q origin main
      ${merge ? 'git switch -q t1; git merge -q --no-ff --no-edit main; git switch -q main' : ''}`);
    pass(f);
  }

  it("refuses a landing that takes main's edit away", needsWriteTree, () => {
    for (const merge of [false, true]) {
      const f = fixture();
      try {
        editAndRevert(f, merge);
        assert.match(refusedBy(f, 'keeps-both-sides'), /\(1\) the rebase changes a\.txt; \(2\) the merge leaves a\.txt as main has it$/m);
      } finally { f.cleanup(); }
    }
  });

  it("the steps keep main's edit and the branch's work", needsWriteTree, () => {
    for (const merge of [false, true]) {
      const f = fixture();
      try {
        editAndRevert(f, merge);
        const { head } = followWay(f, refusedBy(giveTree(f), 'keeps-both-sides'), 2);
        logLines(f, reviewLog(head));
        lands(f);
        assert.equal(sh(f.bare, 'show', 'main:a.txt'), 'edit');
        assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'one');
      } finally { f.cleanup(); }
    }
  });

  // Main holds `one` inside a bigger commit, which an old git's rebase stops at, and has picked and
  // reverted `two`, which a rebase leaves out: the two ways differ.
  it('the rebase way goes on past a commit that main already holds', withFixture((f) => {
    bash(f, `git switch -qc t1; for n in one two three; do echo $n > $n.txt; git add .; git commit -qm $n; done
      git switch -q main; echo one > one.txt; echo big > big.txt; git add .; git commit -qm big
      git cherry-pick t1~1 >/dev/null; git revert --no-edit HEAD >/dev/null; git push -q origin main`);
    pass(f);
    const said = refusedBy(giveTree(f), 'keeps-both-sides');
    const way = said.slice(said.indexOf('  (1) To land'), said.indexOf('  (2) To land'));
    const tree = join(f.base, 'ticket');
    const run = (command) => {
      assert.equal(checkCommand(command).ok, true, command);
      return spawnSync('sh', ['-c', command], { cwd: tree, encoding: 'utf8', env: { ...cleanEnv(), GIT_EDITOR: 'true' } });
    };
    const before = sh(f.bare, 'rev-parse', 'main');
    let list;
    for (const command of way.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('git '))) {
      let ran = run(command);
      // A newer git drops the commit by itself and does not stop.
      if (ran.status !== 0 && / rebase -m /.test(command)) {
        assert.equal(sh(tree, 'status', '--porcelain'), '');
        const goOn = /shows nothing to resolve, [^`]*run `(git [^`]*rebase --continue)`/.exec(way)?.[1];
        assert.ok(goOn, way);
        ran = run(goOn);
      }
      assert.equal(ran.status, 0, `${command}\n${ran.stdout}${ran.stderr}`);
      if (command.startsWith('git -c diff.relative=false diff ')) list = ran.stdout.trim();
    }
    assert.equal(list, 'A\tthree.txt');
    pass(f);
    lands(f);
    assert.equal(sh(f.bare, 'diff-tree', '-r', '--name-status', '--no-renames', before, 'main'), list);
  }));

  // Main holds the branch's first edit of `q`: the rebase skips it, the merge conflicts.
  function lossBesideConflict(f, q = 'q.txt') {
    bash(f, `echo v0 > '${q}'; git add .; git commit -qm q; git push -q origin main
      git switch -qc t1; echo v1 > '${q}'; git commit -qam v1; echo v2 > '${q}'; git commit -qam v2
      echo edit > a.txt; git commit -qam edit; git revert --no-edit HEAD
      git switch -q main; echo v1 > '${q}'; git commit -qam 'main v1'; echo edit > a.txt; git commit -qam 'main edits a'; git push -q origin main`);
    pass(f);
  }
  it("a conflict in another file does not hide the loss of main's edit", needsWriteTree, withFixture((f) => {
    lossBesideConflict(f);
    const said = refusedBy(f, 'keeps-both-sides');
    assert.match(said, /\(1\) the rebase changes a\.txt; \(2\) the merge leaves a\.txt as main has it$/m);
    assert.match(said, /land warning: a merge of main and t1 conflicts in q\.txt/);
  }));

  // By rule, not by case: whatever the steps bring back or undo, their list names it before the review.
  const STEPS = {
    'rebase-conflict': ['M\ta.txt', (f) => bash(f, `echo q > q.txt; git add .; git commit -qm q; git push -q origin main
      git switch -qc t1; echo edit > a.txt; git commit -qam edit; git revert --no-edit HEAD; echo ticket > q.txt; git commit -qam 'ticket q'
      git switch -q main; echo edit > a.txt; echo main > q.txt; git commit -qam 'main q'; git push -q origin main`)],
    'merge-keeps-changes': ['A\tfeature.txt', (f) => {
      commitOn(f.work, 't1', 'feature.txt');
      moveMain(f, 'm.txt');
      pass(f);
      lands(f);
      bash(f, `git rm -q feature.txt; git commit -qm 'drop the feature'; git push -q origin main
        git switch -qc side t1; echo s > s.txt; git add .; git commit -qm side
        git switch -q t1; git merge -q --no-ff --no-commit side; echo own > own.txt; git add .; git commit -qm 'merge side'; git switch -q main`);
    }],
  };
  for (const [rule, [named, make]] of Object.entries(STEPS)) {
    it(`the steps for ${rule} end in a list of every file the landing changes, also what they undo or bring back`, withFixture((f) => {
      make(f);
      pass(f);
      const before = sh(f.bare, 'rev-parse', 'main');
      const said = refusedBy(giveTree(f), rule);
      const tree = join(f.base, 'ticket');
      let list;
      if (rule === 'rebase-conflict') {
        const at = (start) => said.split('\n').map((l) => l.trim()).find((l) => l.startsWith(start));
        assert.notEqual(spawnSync('sh', ['-c', at('git rebase ')], { cwd: tree, env: cleanEnv() }).status, 0);
        const goOn = `${at('git add ')}; GIT_EDITOR=true ${at('git rebase --continue')}`;
        const conflicted = () => sh(tree, 'diff', '--name-only', '--diff-filter=U');
        // An old git stops first at the edit that main holds: nothing to resolve, and main lacks nothing of it.
        if (conflicted() === '') {
          assert.match(said, /If git status shows nothing to resolve, read the commit with `git show REBASE_HEAD` and make by hand any change of it that main lacks\. Then run$/m);
          assert.equal(sh(tree, 'status', '--porcelain'), '');
          assert.notEqual(spawnSync('sh', ['-c', goOn], { cwd: tree, env: cleanEnv() }).status, 0);
        }
        assert.equal(conflicted(), 'q.txt');
        bash(f, `echo both > q.txt; ${goOn}`, tree);
        list = execFileSync('sh', ['-c', at('git -c diff.relative=false diff ')], { cwd: tree, encoding: 'utf8', env: cleanEnv() }).trim();
      } else ({ list } = followFix(f, said));
      assert.ok(list.split('\n').includes(named), list);
      pass(f);
      lands(f);
      assert.equal(sh(f.bare, 'diff-tree', '-r', '--name-status', '--no-renames', before, 'main'), list);
    }));
  }

  // TICKET and MAIN mark what each side wrote, so a test can say in which file and line of main it is.
  describe('an edit lands where it was reviewed, or land refuses', () => {
    const near = (name) => `for i in $(seq 1 20); do if [ $i = 11 ]; then echo "I am ${name}"; else echo "line $i"; fi; done > d/${name}`;
    const start = `mkdir d; ${near('one')}; ${near('two')}`;
    const sed = (file, script, to = file) => `sed '${script}' ${file} > x; mv x ${to}`;
    const swap = (file, line, text) => sed(file, `s/^line ${line}$/${text}/`);
    const splits = 'mkdir e g; git mv d/one e/one; git mv d/two g/two';
    const renames = 'git mv d e';
    const adds = 'mkdir -p d; echo TICKET > d/three';
    const edits = swap('d/one', 3, 'TICKET');
    const mainEdits = (file) => [17, 18, 19].map((n) => swap(file, n, 'MAIN')).join('; ');
    const body = 'printf "{\\na\\nb\\nc\\nd\\ne\\nf\\ng\\nh\\n}\\n"';
    const blocks = `(seq 1 20; ${body}; ${body}; ${body}; ${body}) > blocks`;
    const numbered = (...list) => list.map((n) => `echo "block ${n}"; ${body}`).join('; ');
    const ours = 'echo "n.txt merge=ours" > .gitattributes; seq 1 40 > n.txt; git config merge.ours.driver true';
    const own = 'echo own > own.txt';
    const then = (first, second) => `${first}; git add -A; git commit -qm first; ${second}`;

    // What the person does at a stop, and at the end when the compare step shows an edit in the wrong place.
    const move = (from, to) => ({ stop: `[ ! -e ${from} ] || { mkdir -p e; git mv -f ${from} ${to}; }` });
    const toE = move('d/three', 'e/three');
    const again = (line) => ({ stop: sed('n.txt', `s/^${line}$/TICKET/`), end: sed('n.txt', `s/^${line}$/TICKET/`) });
    const PLACE = 'lands-where-reviewed';
    // name: [first files, the ticket's change, main's change, where main must hold the marks in the end,
    //   the rule that refuses (none: it lands), the person's part, a setting of the user]
    // `right`: some gits land it rightly both ways, and then nothing refuses it.
    const CASES = {
      'main splits a folder, the ticket adds a file to it': [start, adds, splits, 'e/three:1:TICKET', 'rebase-failed', toE],
      'the ticket splits a folder, main adds a file to it': [start, splits, 'echo MAIN > d/four', 'e/four:1:MAIN', 'rebase-failed', { ...move('d/four', 'e/four'), end: 'git mv d/four e/four' }],
      'main renames a folder, the ticket adds a file to it': [start, adds, renames, 'e/three:1:TICKET', 'rebase-conflict', toE],
      'main splits a folder, the ticket edits a file of it': [start, edits, splits, 'e/one:3:TICKET'],
      'main splits a folder and both edit different lines of one file': [start, edits, `${splits}; ${swap('e/one', 18, 'MAIN')}`, 'e/one:3:TICKET e/one:18:MAIN'],
      'main splits a folder and both edit the same line': [start, edits, `${splits}; ${swap('e/one', 3, 'MAIN')}`, 'e/one:3:TICKET', 'rebase-conflict', { stop: 'git checkout --theirs e/one' }],
      'main renames a folder and both edit different lines of one file': [start, edits, `${renames}; ${swap('e/one', 18, 'MAIN')}`, 'e/one:3:TICKET e/one:18:MAIN'],
      'main splits a folder, one commit edits a file and adds one': [start, `${edits}; ${adds}`, splits, 'e/one:3:TICKET e/three:1:TICKET', 'rebase-failed', toE],
      'the ticket renames a folder, main adds a file to it': [start, renames, 'echo MAIN > d/four', 'e/four:1:MAIN', 'rebase-conflict', move('d/four', 'e/four')],
      'the ticket renames a folder, main edits a file of it': [start, renames, swap('d/one', 3, 'MAIN'), 'e/one:3:MAIN'],
      'main splits near copies and edits one, the ticket edits the same one': [start, edits, `${splits}; ${mainEdits('e/one')}`, 'e/one:3:TICKET e/one:17:MAIN e/one:18:MAIN e/one:19:MAIN', PLACE, { right: true }],
      'main renames the folder of near copies and edits one, the ticket edits the same one': [start, edits, `${renames}; ${mainEdits('e/one')}`, 'e/one:3:TICKET e/one:17:MAIN e/one:18:MAIN e/one:19:MAIN', PLACE, { right: true }],
      'main splits near copies and edits one, the ticket edits the other': [start, edits, `${splits}; ${mainEdits('g/two')}`, 'e/one:3:TICKET g/two:17:MAIN g/two:18:MAIN g/two:19:MAIN'],
      'main renames the folder of near copies and edits one, the ticket edits the other': [start, edits, `${renames}; ${mainEdits('e/two')}`, 'e/one:3:TICKET e/two:17:MAIN e/two:18:MAIN e/two:19:MAIN'],
      'main cuts lines above repeated blocks, the ticket edits the second': [blocks, sed('blocks', '35s/.*/TICKET/'), sed('blocks', '6,15d'), 'blocks:25:TICKET', PLACE, {}],
      'main cuts lines above repeated blocks, and both edit the second': [blocks, sed('blocks', '35s/.*/TICKET/'), sed('blocks', '33,37s/$/ MAIN/;6,15d'), 'blocks:25:TICKET', 'rebase-conflict',
        { stop: `git show refs/remotes/origin/main:blocks | sed '25s/.*/TICKET/;s/ MAIN$//' > blocks` }],
      'main cuts the first of the numbered blocks and adds lines above, the ticket edits the second': [`(${numbered(1, 2, 3, 4)}) > blocks`, sed('blocks', '16s/.*/TICKET/'), `(for i in $(seq 1 10); do echo "head $i"; done; ${numbered(1, 2, 3)}) > blocks`,
        'blocks:15:TICKET', PLACE, { end: `git show refs/remotes/origin/main:blocks | sed '15s/.*/TICKET/' > blocks` }],
      'merge=ours, the ticket edits the file and then adds one': [ours, then(sed('n.txt', 's/^3$/TICKET/'), own), sed('n.txt', 's/^30$/MAIN/'), 'n.txt:3:TICKET n.txt:30:MAIN', PLACE, again(3)],
      'merge=ours, one commit edits the file and adds one': [ours, `${sed('n.txt', 's/^3$/TICKET/')}; ${own}`, sed('n.txt', 's/^30$/MAIN/'), 'n.txt:3:TICKET n.txt:30:MAIN', PLACE, again(3)],
      'main renames a folder, the ticket adds a file to it, merge.directoryRenames=false': [start, adds, renames, 'e/three:1:TICKET', 'rebase-conflict', toE, 'merge.directoryRenames=false'],
      'main splits a folder, the ticket adds a file to it, merge.renames=false': [start, adds, splits, 'e/three:1:TICKET', 'rebase-failed', toE, 'merge.renames=false'],
      'main splits a folder, the ticket adds a file to it, diff.renames=false': [start, adds, splits, 'e/three:1:TICKET', 'rebase-failed', toE, 'diff.renames=false'],
      ...Object.fromEntries(['merge.renameLimit=1', 'diff.renameLimit=1'].map((limit) => [`main renames a folder and edits its files, the ticket adds a file to it, ${limit}`,
        [start, adds, `${renames}; ${swap('e/one', 18, 'MAIN')}; ${swap('e/two', 18, 'MAIN')}`, 'e/one:18:MAIN e/three:1:TICKET e/two:18:MAIN', 'rebase-conflict', toE, limit]])),
    };
    const bothChange = (f, first, ticket, main) => {
      bash(f, `${first}; git add -A; git commit -qm files; git push -q origin main; git switch -qc t1; ${ticket}; git add -A; git commit -qm ticket
        git switch -q main; ${main}; git add -A; git commit -qm 'main moves'; git push -q origin main`);
      pass(f);
    };
    // Every mark on main, as file:line:mark.
    const marks = (f) => spawnSync('git', ['grep', '-no', 'TICKET\\|MAIN', 'main'], { cwd: f.bare, encoding: 'utf8', env: cleanEnv() }).stdout
      .replaceAll('main:', '').trim().split('\n').join(' ');
    // Runs the printed steps in the ticket's worktree as a person would. `end` runs only when the
    // comparison the steps ask for shows a wrong place, which the test tells by the marks.
    const followed = (f, said, wanted, { stop = 'true', end }) => {
      const tree = join(f.base, 'ticket');
      const steps = said.split('\n').map((l) => l.trim());
      const step = (re) => {
        const found = steps.find((l) => re.test(l));
        assert.equal(checkCommand(found).ok, true, found);
        return spawnSync('sh', ['-c', found], { cwd: tree, encoding: 'utf8', env: { ...cleanEnv(), GIT_EDITOR: 'true' } });
      };
      assert.equal(step(/^git tag /).status, 0);
      let ran = step(/^git .*rebase -m /);
      for (let stops = 0; ran.status !== 0 && stops < 3; stops += 1) {
        bash(f, stop, tree);
        assert.equal(step(/^git add /).status, 0);
        ran = step(/^git .*rebase --continue$/);
      }
      assert.equal(ran.status, 0, ran.stderr);
      const compare = /`(git diff [0-9a-f]{40} [0-9a-f]{40})`.*`(git diff [^`]+)`/.exec(said).slice(1);
      const [before, after] = compare.map((c) => {
        assert.equal(checkCommand(c).ok, true, c);
        return execFileSync('sh', ['-c', c], { cwd: tree, encoding: 'utf8', env: cleanEnv() });
      });
      assert.notEqual(before, '');
      const held = spawnSync('git', ['grep', '-no', 'TICKET\\|MAIN'], { cwd: tree, encoding: 'utf8', env: cleanEnv() }).stdout.trim().split('\n').join(' ');
      if (held !== wanted) {
        assert.ok(end, `the edit is at ${held}\n${after}`);
        bash(f, `${end}; git add -A; git commit -qm 'put it right'`, tree);
      }
      pass(f);
      lands(f);
    };
    // Git replays patches when the user asks for it, and an old git does without being asked.
    for (const backend of ['', 'apply']) {
      for (const [name, [first, ticket, main, wanted, rule, hand, setting]] of Object.entries(CASES)) {
        const guard = !rule ? 'guard: lands right when ' : backend && name === 'main splits a folder and both edit the same line' ? 'guard: still a conflict when ' : '';
        it(`${guard}${name}${backend && `, with rebase.backend=${backend}`}`, withFixture((f) => {
          bothChange(f, first, ticket, main);
          if (setting) sh(f.work, 'config', ...setting.split('='));
          if (backend) sh(f.work, 'config', 'rebase.backend', backend);
          const tip = sh(f.work, 'rev-parse', 't1');
          const before = sh(f.bare, 'rev-parse', 'main');
          const res = land(giveTree(f), 't1');
          if (!rule || (hand.right && res.status === 0)) assert.equal(res.status, 0, res.stderr);
          else {
            const said = refusal(f, res, rule, before);
            assert.equal(sh(f.work, 'rev-parse', 't1'), tip);
            if (backend) return;
            followed(f, said, wanted, hand);
          }
          assert.equal(marks(f), wanted);
        }));
      }

      it(`a ticket whose commits change no file has nothing to land${backend && `, with rebase.backend=${backend}`}`, withFixture((f) => {
        bash(f, 'git switch -qc t1; git commit -q --allow-empty -m empty; git switch -q main');
        moveMain(f, 'm.txt');
        pass(f);
        if (backend) sh(f.work, 'config', 'rebase.backend', backend);
        assert.match(refusedBy(f, 'nothing-to-land'), /t1 changes no file since it left main\n  Fix: commit new work on t1/);
      }));
    }

    it('names the files that the two replays give different text', withFixture((f) => {
      const [first, ticket, main] = CASES['merge=ours, the ticket edits the file and then adds one'];
      bothChange(f, first, ticket, main);
      assert.match(refusedBy(f, PLACE), /git can replay t1 on main in two ways, and here they give different text in n\.txt\. .*t1 was not changed$/m);
    }));

    it('an edit that a merge driver threw away is not called one that main holds', withFixture((f) => {
      const [first, , main] = CASES['merge=ours, the ticket edits the file and then adds one'];
      bothChange(f, first, sed('n.txt', 's/^3$/TICKET/'), main);
      const said = refusedBy(f, PLACE);
      assert.match(said, /they give different text in n\.txt/);
      assert.doesNotMatch(said, /nothing-to-land/);
    }));

    // An old git compares at most 1000 renamed and edited files unless told more.
    it('main renames a folder of 1100 files and edits them, the ticket adds a file to it', withFixture((f) => {
      const files = 'mkdir d; for i in $(seq 1 1100); do printf "file $i\\na\\nb\\nc\\nd\\ne\\nf\\n" > d/$i; done';
      bothChange(f, files, adds, `${renames}; for i in $(seq 1 1100); do echo more >> e/$i; done`);
      followed(f, refusedBy(giveTree(f), 'rebase-conflict'), 'e/three:1:TICKET', toE);
      assert.equal(marks(f), 'e/three:1:TICKET');
    }));

    // A hook of the user that changes the landing's tree. `once`: only the first tree it ever sees.
    for (const moved of [false, true]) {
      for (const [name, check, autoStash, once, refused] of [
        ['', 'true', false, false, /land refused by rebase-failed: /],
        [', only the first time', 'true', false, true, /land refused by rebase-failed: /],
        [', with rebase.autoStash=true and a check that reads the tree', 'git diff --quiet', true, false, /land refused by check-passes: /],
      ]) {
        it(`guard: a hook that changes the throwaway still stops the land, main ${moved ? 'moved' : 'not moved'}${name}`, () => {
          const f = fixture(check);
          try {
            commitOn(f.work, 't1', 't.txt', 'TICKET\n');
            if (moved) moveMain(f, 'm.txt');
            pass(f);
            const hook = join(f.work, '.git/hooks/post-checkout');
            const seen = once ? `'${join(f.base, 'hooked')}'` : '"$(git rev-parse --git-dir)/hooked"';
            writeFileSync(hook, `#!/bin/sh\ncase "$PWD" in *nakama-land-wt*) [ -e ${seen} ] || { : > ${seen}; echo DIRT >> a.txt; } ;; esac\n`);
            chmodSync(hook, 0o755);
            if (autoStash) sh(f.work, 'config', 'rebase.autoStash', 'true');
            const before = sh(f.bare, 'rev-parse', 'main');
            const res = land(f, 't1');
            assert.match(res.stderr, refused);
            assert.equal(res.status, 1);
            assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
            assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
          } finally { f.cleanup(); }
        });
      }
    }

    // The replays run in the land's own tree: neither their end nor the user's hooks and signing may matter.
    const REPLAY = "*'rebase.backend=merge rebase '*";
    const plain = (f) => bothChange(f, 'seq 1 40 > n.txt', sed('n.txt', 's/^3$/TICKET/'), sed('n.txt', 's/^30$/MAIN/'));
    it('a land killed during a replay does not stop the next one once its tree is away', withFixture((f) => {
      plain(f);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landWithBadGit(f, REPLAY, 'kill -9 $PPID; exit 1', 't1');
      assert.equal(res.signal, 'SIGKILL');
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      // A restart or a cleaner takes the tree away, and git still has its entry.
      const tree = /^worktree (.*nakama-land-wt-[^/]+)\/tree$/m.exec(sh(f.work, 'worktree', 'list', '--porcelain'))[1];
      rmSync(tree, { recursive: true });
      lands(f);
      assert.equal(marks(f), 'n.txt:3:TICKET n.txt:30:MAIN');
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
      assert.equal(sh(f.work, 'worktree', 'list').split('\n').length, 1);
    }));

    it('a replay whose git dies refuses, and nothing lands', withFixture((f) => {
      plain(f);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landWithBadGit(f, REPLAY, 'kill -9 $$', 't1');
      assert.ok(res.died);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by git-failed: git could not tell what another replay of t1 gives/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
    }));

    it('guard: a land runs the pre-rebase hook of the user only once', withFixture((f) => {
      plain(f);
      const hooks = join(f.base, 'hooks');
      const ran = join(f.base, 'ran');
      mkdirSync(hooks);
      writeFileSync(join(hooks, 'pre-rebase'), `#!/bin/sh\necho ran >> '${ran}'\n`);
      chmodSync(join(hooks, 'pre-rebase'), 0o755);
      sh(f.work, 'config', 'core.hooksPath', hooks);
      lands(f);
      assert.equal(readFileSync(ran, 'utf8'), 'ran\n');
    }));

    // Main holds the whole change of these commits inside one bigger commit, so git's patch ids do not match.
    const bigger = (f, commits) => {
      bash(f, `seq 1 40 > n.txt; git add .; git commit -qm n; git push -q origin main; git switch -qc t1
        ${commits}
        git switch -q main; sed 's/^2$/two/;s/^12$/twelve/;s/^38$/main/' n.txt > x; mv x n.txt; git commit -qam 'main takes both'; git push -q origin main`);
      pass(f);
    };
    const put = (n, word) => `sed 's/^${n}$/${word}/' n.txt > x; mv x n.txt; git commit -qam ${word}`;
    const ownCommit = `${own}; git add .; git commit -qm own`;
    for (const [name, commits] of Object.entries({
      'the first': `${put(2, 'two')}; ${ownCommit}`,
      'the last': `${ownCommit}; ${put(2, 'two')}`,
      'two in a row': `${put(2, 'two')}; ${put(12, 'twelve')}; ${ownCommit}`,
      'one on each side': `${put(2, 'two')}; ${ownCommit}; ${put(12, 'twelve')}`,
    })) {
      it(`guard: drops a commit whose whole change main holds, and lands the rest: ${name}`, withFixture((f) => {
        bigger(f, commits);
        const before = sh(f.bare, 'rev-parse', 'main');
        lands(f);
        assert.equal(sh(f.bare, 'log', '--format=%s', `${before}..main`), 'own');
        assert.equal(sh(f.bare, 'diff-tree', '-r', '--name-status', '--no-renames', before, 'main'), 'A\town.txt');
      }));
    }

    it('guard: says nothing to land when main holds the whole change of every commit', withFixture((f) => {
      bigger(f, `${put(2, 'two')}; ${put(12, 'twelve')}`);
      refusedBy(f, 'nothing-to-land');
    }));

    it('guard: a conflict after a dropped commit is still a conflict', withFixture((f) => {
      bigger(f, `${put(2, 'two')}; ${put(38, 'ticket')}`);
      refusedBy(f, 'rebase-conflict');
    }));

    it('guard: a commit after a dropped one that git cannot sign still stops the land', withFixture((f) => {
      bigger(f, `${put(2, 'two')}; ${ownCommit}`);
      bash(f, 'git config commit.gpgsign true; git config gpg.format openpgp; git config gpg.program false');
      assert.match(refusedBy(f, 'rebase-failed'), /failed to sign the data/);
    }));

    // The printed steps, run as a person would, on a git that replays patches when not told otherwise.
    it('the rebase that land prints puts the edit where it was reviewed, also past a commit main holds', withFixture((f) => {
      bothChange(f, `${start}; seq 1 40 > n.txt; echo q > q.txt`,
        `${put(2, 'two')}; ${edits}; git commit -qam edit; echo ticket > q.txt`,
        `sed 's/^2$/two/;s/^38$/main/' n.txt > x; mv x n.txt; echo main > q.txt; ${splits}; ${mainEdits('e/one')}`);
      sh(f.work, 'config', 'rebase.backend', 'apply');
      const steps = refusedBy(giveTree(f), 'rebase-conflict').split('\n').map((l) => l.trim());
      const tree = join(f.base, 'ticket');
      const run = (command) => spawnSync('sh', ['-c', command], { cwd: tree, encoding: 'utf8', env: { ...cleanEnv(), GIT_EDITOR: 'true' } });
      const step = (first) => steps.find((l) => l.startsWith(first));
      let ran = run(step('git rebase '));
      for (let stops = 0; ran.status !== 0 && stops < 3; stops += 1) {
        if (sh(tree, 'diff', '--name-only', '--diff-filter=U')) writeFileSync(join(tree, 'q.txt'), 'both\n');
        assert.equal(run(step('git add ')).status, 0);
        ran = run(step('git rebase --continue'));
      }
      assert.equal(ran.status, 0, ran.stderr);
      pass(f);
      lands(f);
      assert.match(marks(f), /^e\/one:3:TICKET /);
      assert.equal(marks(f).split('TICKET').length, 2);
      assert.equal(sh(f.bare, 'show', 'main:q.txt'), 'both');
      assert.equal(sh(f.bare, 'log', '--format=%s', 'main~2..main'), 'ticket\nedit');
    }));

    it('the advice for a stop with no conflicted file names a rebase that stops there too', withFixture((f) => {
      bothChange(f, start, adds, splits);
      sh(f.work, 'config', 'rebase.backend', 'apply');
      const command = /`(git rebase [^`]+)`/.exec(refusedBy(giveTree(f), 'rebase-failed'))[1];
      assert.equal(checkCommand(command).ok, true);
      const ran = spawnSync('sh', ['-c', command], { cwd: join(f.base, 'ticket'), encoding: 'utf8', env: cleanEnv() });
      assert.notEqual(ran.status, 0);
      assert.match(ran.stdout, /CONFLICT/);
    }));
  });

  // What a reader of the steps would run: the indented lines and the commands quoted in the sentences.
  const printed = (said) => [
    ...said.split('\n').filter((l) => /^ {4}\S/.test(l)).map((l) => l.trim()),
    ...[...said.matchAll(/`(git [^`]+)`/g)].map((m) => m[1]),
  ];
  const GUARDED = { ...STEPS, 'keeps-both-sides': [null, (f) => editAndRevert(f, false)] };
  for (const [rule, [, make]] of Object.entries(GUARDED)) {
    it(`every command printed with the steps for ${rule} passes the command-shape check`, needsWriteTree, withFixture((f) => {
      make(f);
      pass(f);
      const commands = printed(refusedBy(giveTree(f), rule));
      assert.ok(commands.some((c) => c.includes('backup-')), commands.join('\n'));
      assert.deepEqual(commands.filter((c) => !checkCommand(c).ok), []);
    }));
  }

  for (const rule of ['rebase-conflict', 'merge-keeps-changes']) {
    it(`the backup step for ${rule} is not printed once made, and never moves a tag`, needsWriteTree, withFixture((f) => {
      STEPS[rule][1](f);
      pass(f);
      const tree = join(f.base, 'ticket');
      const tip = sh(f.work, 'rev-parse', 't1');
      const backups = (said) => printed(said).filter((c) => c.includes(`backup-${tip}`));
      const run = (command) => spawnSync('sh', ['-c', command], { cwd: tree, encoding: 'utf8', env: cleanEnv() });
      const [backup, ...others] = backups(refusedBy(giveTree(f), rule));
      assert.deepEqual(others, []);
      assert.equal(run(backup).status, 0);
      assert.equal(sh(f.work, 'rev-parse', `backup-${tip}`), tip);

      const again = refusedBy(f, rule);
      assert.deepEqual(backups(again), []);
      assert.ok(again.includes(`backup-${tip} already holds this tip`), again);

      // A tag of that name on another commit: the step is printed, fails and leaves the tag alone.
      const other = sh(f.work, 'rev-parse', 'main');
      sh(f.work, 'tag', '-f', `backup-${tip}`, other);
      const [retry] = backups(refusedBy(f, rule));
      assert.notEqual(run(retry).status, 0);
      assert.equal(sh(f.work, 'rev-parse', `backup-${tip}`), other);
    }));
  }

  const seq = "seq 1 20 | sed 's/^/line /'";
  const LOSSES = {
    'case 1, content': `mkdir d e; ${seq} > d/conf; git add .; git commit -qm files; git push -q
      git switch -qc t1; sed 's/^line 5$/line 5 FIXED/' d/conf > x; mv x d/conf; git commit -qam 'fix line 5'
      git switch -q main; git mv d/conf e/conf; git commit -qm 'main moves conf'; git push -q
      git switch -q t1; git merge -q --no-ff -m 'merge main' main
      git switch -q main; mkdir -p d; (${seq}; echo extra) > d/conf; git add .; git commit -qm 'main adds another d/conf'; git push -q
      git switch -q t1; git merge -q --no-ff -m 'merge main 2' main; git switch -q main`,
    'case 1, mode': `mkdir d e; ${seq} > d/run; git add .; git commit -qm files; git push -q
      git switch -qc t1; chmod +x d/run; git commit -qam 'make run executable'
      git switch -q main; git mv d/run e/run; git commit -qm 'main moves run'; git push -q
      git switch -q t1; git merge -q --no-ff -m 'merge main' main
      git switch -q main; mkdir -p d; echo 'new other file' > d/run; git add .; git commit -qm 'main adds another d/run'; git push -q
      git switch -q t1; git merge -q --no-ff -m 'merge main 2' main; git switch -q main`,
    'case 2': `echo 'LOG merge=union' > .gitattributes; echo top > LOG; git add .; git commit -qm log; git push -q
      git switch -qc t1; printf 'top\\nT\\n' > LOG; git commit -qam T
      git switch -q main; printf 'top\\nM\\n' > LOG; git commit -qam M; git push -q
      git switch -q t1; git merge -q -m 'merge main' main; sed 's/M/M2/' LOG > x; mv x LOG; git commit -qam 'edit the M line'; git switch -q main`,
    'case 3': `git config merge.ours.driver true; echo 'LOCK merge=ours' > .gitattributes; echo 0 > LOCK; git add .; git commit -qm lock; git push -q
      git switch -qc t1; echo branch > LOCK; git commit -qam T
      git switch -q main; echo main > LOCK; git commit -qam M; git push -q
      git switch -q t1; git merge -q -m 'merge main' main; git switch -q main`,
    'case 4': `git switch -qc t2; echo feature > t2.txt; git add .; git commit -qm t2; git switch -q main
      git switch -qc t1; echo one > one.txt; git add .; git commit -qm one; git merge -q --no-ff -m 'merge t2' t2; git switch -q main
      git cherry-pick t2 > /dev/null; git commit -q --amend -m 't2 landed'; git revert --no-edit HEAD > /dev/null; git push -q`,
    related: `git switch -qc side; echo X > a.txt; git commit -qam 'edit a'; git revert --no-edit HEAD > /dev/null; git switch -q main
      git switch -qc t1; echo X > a.txt; git commit -qam 'same edit on t1'; git merge -q --no-ff -m 'merge side' side; git switch -q main`,
  };
  it('refuses each landing whose content is not the merged content', needsWriteTree, () => {
    for (const [name, script] of Object.entries(LOSSES)) {
      const f = fixture();
      try {
        bash(f, `git config push.default current; ${script}`);
        pass(f);
        const reviewed = sh(f.work, 'rev-parse', 't1^{tree}');
        const { head } = followWay(f, refusedBy(giveTree(f), 'keeps-both-sides'), 2);
        // The steps end in a landing of what was reviewed (case 4: with main's own commits gone again).
        logLines(f, reviewLog(head));
        lands(f);
        assert.equal(sh(f.bare, 'rev-parse', 'main^{tree}'), reviewed, name);
      } finally { f.cleanup(); }
    }
  });

  // An old git refuses every branch with a merge, so only that half needs a newer one.
  for (const merge of [false, true]) {
    it(`a revert on purpose still lands${merge ? ', with a merge of main' : ''}`, merge ? needsWriteTree : {}, withFixture((f) => {
      mainWrites(f, { 'a.txt': 'edit\n' });
      sh(f.work, 'switch', '-q', '-c', 't1');
      moveMainFrom(f, merge);
      bash(f, "git revert --no-edit $(git log --format=%H -1 --grep='main edits a.txt'); git switch -q main");
      pass(f);
      lands(f);
      assert.equal(sh(f.bare, 'show', 'main:a.txt'), 'a');
      assert.ok(has(f, 'm.txt'));
    }));
  }
  // Main moves while t1 is checked out, and t1 may merge it.
  function moveMainFrom(f, merge) {
    sh(f.work, 'switch', '-q', 'main');
    moveMain(f, 'm.txt');
    sh(f.work, 'switch', '-q', 't1');
    if (merge) sh(f.work, 'merge', '-q', '--no-ff', '--no-edit', 'main');
  }

  it('a follow-up and a stacked branch still land', () => {
    for (const rewritten of [false, true]) {
      const f = fixture();
      try {
        commitOn(f.work, 't1', 'one.txt');
        bash(f, 'git switch -qc t2 t1; echo two > two.txt; git add .; git commit -qm two; git switch -q main');
        if (rewritten) moveMain(f, 'm.txt');
        pass(f);
        lands(f);
        pass(f, 't2', '2');
        lands(f, 't2');
        addFix(f);
        lands(f);
        for (const file of ['one.txt', 'two.txt', 'fix.txt']) assert.ok(has(f, file), file);
      } finally { f.cleanup(); }
    }
  });

  // t2 stands on t1, which got a fix on the same line before it landed.
  function stackedConflict(f) {
    commitOn(f.work, 't1', 'one.txt', 'v1\n');
    bash(f, `git switch -qc t2 t1; echo v3 > one.txt; git commit -qam v3; git switch -q main`);
    moveMain(f, 'm.txt');
    pass(f);
    lands(f);
    pass(f, 't2', '2');
  }

  it('warns when the result cannot be compared', needsWriteTree, withFixture((f) => {
    stackedConflict(f);
    const said = lands(f, 't2');
    assert.equal(said.match(/land warning: a merge of main and t2 conflicts in one\.txt/g)?.length, 1, said);
    assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'v3');
  }));

  // On a git without `merge-tree --write-tree` land makes the merge itself (ticket 298). These tests
  // force that path on any git: the fake git refuses merge-tree, and the real one does the rest.
  const LOST = /land refused by keeps-both-sides.*\(1\) the rebase changes a\.txt; \(2\) the merge leaves a\.txt as main has it$/m;
  it("an old git refuses a landing that takes main's edit away, also beside a conflict", () => {
    for (const [make, conflict] of [
      [(f) => editAndRevert(f, false), null],
      [(f) => lossBesideConflict(f, 'q ø.txt'), /land warning: a merge of main and t1 conflicts in "q \\303\\270\.txt", although/],
    ]) {
      const f = fixture();
      try {
        make(f);
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = landWithMergeTree(f, 129);
        assert.equal(res.status, 1, res.stdout + res.stderr);
        assert.match(res.stderr, LOST);
        if (conflict) assert.match(res.stderr, conflict);
        assert.doesNotMatch(res.stderr, /2\.38/);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      } finally { f.cleanup(); }
    }
  });

  // Everything of the user's that a merge could touch, in the shared checkout and in the ticket's.
  const userState = (f) => [f.work, join(f.base, 'ticket')].map((dir) => ({
    head: sh(dir, 'rev-parse', '--symbolic-full-name', 'HEAD'),
    refs: sh(dir, 'for-each-ref').split('\n').filter((l) => !l.includes('refs/heads/land/')),
    index: sh(dir, 'ls-files', '--stage'),
    status: sh(dir, 'status', '--porcelain', '--ignored', '--untracked-files=all'),
    files: execFileSync('sh', ['-c', "find . -name .git -prune -o -type f -print | sort | while read -r f; do echo \"$f\"; cat \"$f\"; done"], { cwd: dir, encoding: 'utf8' }),
    merging: existsSync(resolve(dir, sh(dir, 'rev-parse', '--git-path', 'MERGE_HEAD'))),
  }));
  for (const [when, line, says] of [
    ['when it refuses', '', LOST],
    ['when the merge fails', 'case "$*" in *merge-recursive*) "$real" "$@"; echo broken >&2; exit 128 ;; esac', /land refused by git-failed.*broken/],
    ['when land is killed during the merge', 'case "$*" in *merge-recursive*) "$real" "$@"; kill -9 $PPID; exit 1 ;; esac', null],
  ]) {
    it(`an old git changes no checkout, branch, index or file of the user ${when}`, withFixture((f) => {
      editAndRevert(f, false);
      giveTree(f);
      const tree = join(f.base, 'ticket');
      // An ignored file where the branch has one of its own, and work in progress in the ticket's worktree.
      writeFileSync(join(f.work, '.git', 'info', 'exclude'), 'one.txt\n');
      writeFileSync(join(f.work, 'one.txt'), 'mine\n');
      writeFileSync(join(tree, 'a.txt'), 'staged\n');
      sh(tree, 'add', 'a.txt');
      writeFileSync(join(tree, 'a.txt'), 'not staged\n');
      writeFileSync(join(tree, 'new.txt'), 'untracked\n');
      const hooks = join(f.base, 'hooks.log');
      mkdirSync(join(f.work, '.git', 'hooks'), { recursive: true });
      for (const hook of ['post-index-change', 'post-checkout', 'post-merge', 'pre-merge-commit']) {
        writeFileSync(join(f.work, '.git', 'hooks', hook), `#!/bin/sh\necho "${hook} $(pwd)" >> '${hooks}'\n`, { mode: 0o755 });
      }
      const temp = join(f.base, 'temp');
      mkdirSync(temp);
      const before = userState(f);
      const main = sh(f.bare, 'rev-parse', 'main');
      const res = landWithMergeTree(f, 129, '', { line, env: { TMPDIR: temp } });
      assert.deepEqual(userState(f), before);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), main, res.stderr);
      // The rebase in land's own tree runs hooks, as it always did; the merge runs none.
      const ran = readFileSync(hooks, 'utf8');
      assert.doesNotMatch(ran, /merge/, ran);
      if (says) {
        assert.equal(res.status, 1, res.stdout + res.stderr);
        assert.match(res.stderr, says);
        assert.deepEqual(readdirSync(temp).filter((name) => name.startsWith('nakama-')), []);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
      } else {
        assert.equal(res.signal, 'SIGKILL', res.stderr);
        // Once the temp folder is cleared, the next land clears the rest by itself.
        rmSync(temp, { recursive: true });
        mkdirSync(temp);
        assert.match(landWithMergeTree(f, 129, '', { env: { TMPDIR: temp } }).stderr, LOST);
        assert.deepEqual(userState(f), before);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
      }
    }));
  }

  it('an old git lands a rewritten branch that loses nothing, and still names a revert on main and sees an empty rebase', () => {
    // The check sees land's tree alone: what the merge used is gone by then.
    const f = fixture('test "$(ls ..)" = tree');
    try {
      commitOn(f.work, 't1', 'one.txt');
      moveMain(f, 'm.txt');
      pass(f);
      const res = landWithMergeTree(f, 129);
      assert.equal(res.status, 0, res.stderr);
      assert.doesNotMatch(res.stderr, /land warning/);
      assert.match(landWithMergeTree(f, 129).stderr, /land refused by nothing-to-land/);
      bash(f, 'git revert --no-edit HEAD; git push -q origin main');
      addFix(f);
      const reverted = landWithMergeTree(f, 129).stderr;
      assert.match(reverted, /land warning: main reverted work since t1/);
      assert.match(reverted, /keeps-both-sides.*\(1\) the rebase leaves one\.txt as main has it; \(2\) the merge changes one\.txt$/m);
    } finally { f.cleanup(); }
  });

  // Ticket splits `dir` evenly in one commit and deletes its last file in the next; main adds a file to `dir`.
  const splitThenDeleteFolder = (f, dir = 'd') => {
    mkdirSync(join(f.work, dir));
    mainWrites(f, { [`${dir}/one`]: 'one\n', [`${dir}/two`]: 'two\n', [`${dir}/three`]: 'three\n' });
    sh(f.work, 'switch', '-qc', 't1');
    for (const [file, to] of [['one', 'e'], ['two', 'g']]) {
      mkdirSync(join(f.work, to));
      sh(f.work, 'mv', `${dir}/${file}`, `${to}/${file}`);
    }
    sh(f.work, 'commit', '-qm', 'split folder evenly');
    sh(f.work, 'rm', '-q', `${dir}/three`);
    sh(f.work, 'commit', '-qm', 'delete last file');
    const head = sh(f.work, 'rev-parse', 't1');
    sh(f.work, 'switch', '-q', 'main');
    mainWrites(f, { [`${dir}/four`]: 'four\n' });
    logLines(f, [buildLog(), reviewLog(head)]);
    return head;
  };

  it('an old git refuses when a ticket splits a folder evenly then deletes its last file with 340 words and steps', () => {
    const f = fixture();
    try {
      const head = splitThenDeleteFolder(f);
      giveTree(f);
      const temp = join(f.base, 'temp');
      mkdirSync(temp);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landWithMergeTree(f, 129, '', { env: { TMPDIR: temp } });
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /land refused by rebase-failed/);
      assert.match(res.stderr, /the comparison merge of t1 and main reported a conflict with no file conflicted/);
      assert.doesNotMatch(res.stderr, /the rebase of t1 onto main stopped/);
      assert.doesNotMatch(res.stderr, new RegExp(`stopped at commit ${head.slice(0, 7)}`));
      assert.match(res.stderr, /a conflict it could not put in any file, such as a folder split in two/);
      assert.match(res.stderr, /by hand.*or stop and ask the navigator/);
      assert.match(res.stderr, /git rebase -m/);
      assert.doesNotMatch(res.stderr, /its answer cannot be read|land again; if it fails again|CONFLICT \(/);
      for (const [, command] of res.stderr.matchAll(/`(git [^`]+)`/g)) assert.equal(checkCommand(command).ok, true, command);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(sh(f.work, 'rev-parse', 't1'), head);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
      assert.deepEqual(readdirSync(temp).filter((name) => name.startsWith('nakama-')), []);
    } finally { f.cleanup(); }
  });

  it('an old git split-then-delete still gives 340 steps with merge.verbosity=0', () => {
    const f = fixture();
    try {
      const head = splitThenDeleteFolder(f);
      giveTree(f);
      sh(f.work, 'config', 'merge.verbosity', '0');
      const res = landWithMergeTree(f, 129);
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /land refused by rebase-failed/);
      assert.match(res.stderr, /the comparison merge of t1 and main reported a conflict with no file conflicted/);
      assert.doesNotMatch(res.stderr, /the rebase of t1 onto main stopped/);
      assert.doesNotMatch(res.stderr, new RegExp(`stopped at commit ${head.slice(0, 7)}`));
      assert.match(res.stderr, /by hand.*or stop and ask the navigator/);
      assert.match(res.stderr, /git rebase -m/);
      assert.doesNotMatch(res.stderr, /its answer cannot be read|land again; if it fails again|CONFLICT \(/);
    } finally { f.cleanup(); }
  });

  it('an old git split-then-delete still gives 340 steps under localized environment variables', () => {
    const f = fixture();
    try {
      splitThenDeleteFolder(f);
      giveTree(f);
      // Simulate localized git: only emit English CONFLICT ( when LC_ALL is unset and LANGUAGE/LC_MESSAGES are C.
      const line = `case "$*" in *merge-recursive*)
  if [ -n "$LC_ALL" ] || [ "$LANGUAGE" != C ] || [ "$LC_MESSAGES" != C ]; then
    echo 'CONFLIT (renommage de repertoire divise)'
    exit 1
  fi ;;
esac`;
      const res = landWithMergeTree(f, 129, '', { line, env: { LC_ALL: 'fr_FR.UTF-8', LANGUAGE: 'fr', LC_MESSAGES: 'fr_FR.UTF-8' } });
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /land refused by rebase-failed/);
      assert.match(res.stderr, /the comparison merge of t1 and main reported a conflict with no file conflicted/);
      assert.match(res.stderr, /git rebase -m/);
      assert.doesNotMatch(res.stderr, /its answer cannot be read|CONFLIT \(|CONFLICT \(/);
    } finally { f.cleanup(); }
  });

  it('an old git split-then-delete refusal puts no forged line from a file name with a newline', () => {
    const f = fixture();
    try {
      splitThenDeleteFolder(f, 'd\nFix: forged');
      const res = landWithMergeTree(f, 129);
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /with no file conflicted/);
      assert.doesNotMatch(res.stdout + res.stderr, /^\s*Fix: forged/m);
      assert.doesNotMatch(res.stdout + res.stderr, /CONFLICT \(/);
    } finally { f.cleanup(); }
  });

  it('an old git split-then-delete lands after following the printed rebase -m steps and a new review', () => {
    const f = fixture();
    try {
      splitThenDeleteFolder(f);
      giveTree(f);
      const res = landWithMergeTree(f, 129);
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /git rebase -m/);
      const tree = join(f.base, 'ticket');
      const commands = res.stderr.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('git '));
      const backup = commands.find((c) => c.startsWith('git tag '));
      const rebase = commands.find((c) => c.startsWith('git rebase -m '));
      assert.ok(backup && rebase, res.stderr);
      assert.equal(spawnSync('sh', ['-c', backup], { cwd: tree, encoding: 'utf8', env: cleanEnv() }).status, 0);
      const ran = spawnSync('sh', ['-c', rebase], { cwd: tree, encoding: 'utf8', env: cleanEnv() });
      assert.equal(ran.status, 0, ran.stdout + ran.stderr);
      const head = sh(tree, 'rev-parse', 'HEAD');
      logLines(f, reviewLog(head));
      const landed = landWithMergeTree(f, 129);
      assert.equal(landed.status, 0, landed.stderr);
      assert.equal(sh(f.bare, 'show', 'main:d/four'), 'four');
      assert.equal(sh(f.bare, 'show', 'main:e/one'), 'one');
      assert.equal(sh(f.bare, 'show', 'main:g/two'), 'two');
      assert.throws(() => sh(f.bare, 'show', 'main:d/three'));
    } finally { f.cleanup(); }
  });

  it('guard: an old git merge-recursive exit 1 with no unmerged file and no CONFLICT line still reports unreadable', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      moveMain(f, 'm.txt');
      pass(f);
      const line = 'case "$*" in *merge-recursive*) exit 1 ;; esac';
      const res = landWithMergeTree(f, 129, '', { line });
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /land refused by git-failed.*its answer cannot be read/);
      assert.doesNotMatch(res.stderr, /with no file conflicted/);
    } finally { f.cleanup(); }
  });

  it('a git that knows the comparison but fails at it refuses', withFixture((f) => {
    commitOn(f.work, 't1', 'one.txt');
    moveMain(f, 'm.txt');
    pass(f);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = landWithMergeTree(f, 128, 'fatal: some reason');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /land refused by git-failed.*fatal: some reason/);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
  }));

  it('the fix printed on an old git stops when main already holds the merged result', () => {
    const f = fixture();
    try {
      mergedBranch(f, null);
      mainWrites(f, { 'one.txt': 'v=1\n' });
      const res = landWithMergeTree(giveTree(f), 129);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /git 2\.38/);
      assertNothingLeft(f, res.stderr);
    } finally { f.cleanup(); }
  });

  it('the fix printed on an old git works for a pushed plain merge with nothing to restore', () => {
    const f = fixture();
    try {
      mergedBranch(f, null);
      sh(f.work, 'push', '-q', 'origin', 't1');
      moveMain(f, 'n.txt');
      const res = landWithMergeTree(giveTree(f), 129);
      assert.match(res.stderr, /git 2\.38/);
      assert.doesNotMatch(res.stderr, /put back any change/);
      const { head, nothingLeft } = followFix(f, res.stderr);
      assert.equal(nothingLeft, false);
      logLines(f, reviewLog(head));
      const landed = landWithMergeTree(f, 129);
      assert.equal(landed.status, 0, landed.stderr);
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'v=1');
      assert.equal(sh(f.bare, 'show', 'main:n.txt'), 'm');
    } finally { f.cleanup(); }
  });

  // t2 is stacked on the failed commit of t1. Returns the ids of the failed commit and of t2's head.
  function stacked(f) {
    commitOn(f.work, 't1', 'one.txt');
    const failed = sh(f.work, 'rev-parse', 't1');
    sh(f.work, 'switch', '-qc', 't2', 't1');
    writeFileSync(join(f.work, 'two.txt'), '2\n');
    sh(f.work, 'add', 'two.txt');
    sh(f.work, 'commit', '-qm', 'two');
    const head = sh(f.work, 'rev-parse', 'HEAD');
    sh(f.work, 'switch', '-q', 'main');
    return { failed, head };
  }
  const fails = (sha, ticket = '1') => reviewLog(sha, ticket, { result: `FAIL ${sha}: 1` });
  const carried = /which this landing brings/;

  it('warns about a stacked branch that brings another ticket\'s failed commit, and still lands', () => {
    const f = fixture();
    try {
      const { failed, head } = stacked(f);
      commitOn(f.work, 't4', 'four.txt');
      logLines(f, [fails(failed), buildLog('2'), reviewLog(head, '2'), buildLog('4'), reviewLog(sh(f.work, 'rev-parse', 't4'), '4')]);
      const apart = land(f, 't4');
      assert.equal(apart.status, 0, apart.stderr);
      assert.doesNotMatch(apart.stderr, carried, 'the failed commit is not on this branch');
      const res = land(f, 't2');
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, new RegExp(`land warning: ticket 1 has a FAIL on ${failed.slice(0, 7)}, which this landing brings`));
      assert.equal(res.stderr.split('which this landing brings').length, 2, 'said once');
    } finally { f.cleanup(); }
  });

  it('a git or plan lookup error in the stacked warning warns and still lands', () => {
    const feat = 'docs/plans/feat/issues/02-two.md';
    for (const [label, pattern, args] of [
      ['the commits the landing brings', '"rev-list "[0-9a-f]*', ['t2']],
      ['the ticket files on main', '*"ls-tree -r -z --name-only"*', ['--ticket', feat, 't2']],
    ]) {
      const f = fixture();
      try {
        mainWrites(f, { 'b.txt': 'b\n' });
        mkdirSync(dirname(join(f.work, feat)), { recursive: true });
        mainWrites(f, { [feat]: 'x\n' });
        const { failed, head } = stacked(f);
        logLines(f, [fails(failed), buildLog('2'), reviewLog(head, '2')]);
        const res = landWithBadGit(f, pattern, 'echo broken >&2; exit 128', ...args);
        assert.ok(res.died, label);
        assert.equal(res.status, 0, `${label}: ${res.stderr}`);
        assert.match(res.stderr, /land warning: .*could not check whether t2 brings another ticket's failed commits .*broken/, label);
      } finally { f.cleanup(); }
    }
  });

  it('a later PASS of the failed commit\'s own ticket clears the stacked warning, also when two plans share a number', () => {
    const feat = 'docs/plans/feat/issues/01-one.md';
    const more = 'docs/plans/more/issues/01-two.md';
    for (const [label, plans, failAs, passes, warns] of [
      ['the same path', [feat, more], feat, [feat], false],
      ['the same path, then a bare number', [feat, more], feat, [feat, '1'], false],
      ['a bare number, then the same path', [feat, more], feat, ['1', feat], false],
      ['a number on a path\'s FAIL', [feat, more], feat, ['1'], true],
      ['another plan\'s path', [feat, more], feat, [more], true],
      ['a number on a number\'s FAIL', [feat, more], '1', ['1'], true],
      ['a number, one plan holding it', [feat], feat, ['1'], false],
      ['a PASS of a commit the landing does not bring', [feat], feat, [[feat, 'elsewhere']], true],
      ['a delta PASS since a commit nobody reviewed', [feat], feat, [[feat, 'unreviewed']], true],
      ['a delta PASS since the failed commit', [feat], feat, [[feat, 'delta']], false],
      ['a delta PASS resting on a number\'s review, two plans', [feat, more], feat, [['1', 'base'], [feat, 'unreviewed']], true],
    ]) {
      const f = fixture();
      try {
        for (const file of plans) {
          mkdirSync(dirname(join(f.work, file)), { recursive: true });
          mainWrites(f, { [file]: 'x\n' });
        }
        const { failed, head } = stacked(f);
        sh(f.work, 'switch', '-qc', 't3', failed);
        sh(f.work, 'commit', '-q', '--allow-empty', '-m', 'elsewhere');
        const elsewhere = sh(f.work, 'rev-parse', 'HEAD');
        sh(f.work, 'switch', '-q', 'main');
        const results = { base: `PASS ${sh(f.work, 'rev-parse', 'main')}`, elsewhere: `PASS ${elsewhere}`, unreviewed: `PASS ${head} since ${sh(f.work, 'rev-parse', 'main')}`, delta: `PASS ${head} since ${failed}` };
        logLines(f, [
          fails(failed, failAs),
          ...passes.map((p) => (Array.isArray(p) ? reviewLog(head, p[0], { result: results[p[1]] }) : reviewLog(head, p))),
          buildLog('2'), reviewLog(head, '2'),
        ]);
        const res = land(f, 't2');
        assert.equal(res.status, 0, `${label}: ${res.stderr}`);
        if (warns) assert.match(res.stderr, carried, label);
        else assert.doesNotMatch(res.stderr, /which this landing brings|could not check whether/, label);
      } finally { f.cleanup(); }
    }
  });

  it('refuses when git dies counting the commits of the branch, and never says it may be landed', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      const head = sh(f.work, 'rev-parse', 't1');
      logLines(f, [buildLog(), reviewLog(head)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landWithBadGit(f, `"rev-list --count "*"..${head}"`, 'echo broken >&2; exit 128', 't1');
      assert.ok(res.died);
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /^land refused by git-failed: git could not tell how many commits t1 has beyond main \(broken\)/m);
      assert.doesNotMatch(res.stderr, /nothing-to-land|already be landed/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  });

  it('a PASS whose short commit id git cannot resolve does not clear the stacked warning', () => {
    const f = fixture();
    try {
      const { failed, head } = stacked(f);
      const short = head.slice(0, 7);
      logLines(f, [fails(failed), reviewLog(short), buildLog('2'), reviewLog(head, '2')]);
      // As git answers for an id that two commits start with.
      const res = landWithBadGit(f, `"rev-parse --verify --quiet ${short}^{commit}"`, 'exit 1', 't2');
      assert.ok(res.died);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, carried);
    } finally { f.cleanup(); }
  });

  it('the refusal for a FAIL newer than the PASS names the newest of two', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      const shas = [sh(f.work, 'rev-parse', 't1')];
      sh(f.work, 'switch', '-q', 't1');
      for (const file of ['two.txt', 'three.txt']) {
        writeFileSync(join(f.work, file), 'x\n');
        sh(f.work, 'add', file);
        sh(f.work, 'commit', '-qm', file);
        shas.push(sh(f.work, 'rev-parse', 'HEAD'));
      }
      sh(f.work, 'switch', '-q', 'main');
      const [first, second, head] = shas;
      logLines(f, [buildLog(), reviewLog(head), fails(first), fails(second)]);
      const res = land(f, 't1');
      assert.notEqual(res.status, 0);
      assert.ok(res.stderr.includes(`the newest review of ${second.slice(0, 7)} (rev-1) is FAIL`), res.stderr);
    } finally { f.cleanup(); }
  });
});

describe('land after recording a ticket', () => {
  const plans = 'docs/plans';
  const spec = plans + '/feature/spec.md';
  const setup = (t, dir = plans) => {
    const f = fixture();
    t.after(f.cleanup);
    mkdirSync(join(f.work, dir, 'feature/issues'), { recursive: true });
    mainWrites(f, {
      [dir + '/feature/issues/01-one.md']: '**Status:** ready-for-agent',
      [dir + '/feature/spec.md']: 'open',
      '.nakama.conf': 'check_command=true\n' + (dir === plans ? '' : `plans_dir=${dir}\n`),
    });
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'), dir + '/feature/issues/01-one.md')]);
    return f;
  };
  const refuse = (f, rule, branch = 't1') => {
    const res = land(f, branch);
    assert.equal(res.status, 1, res.stderr);
    assert.ok(res.stderr.includes('land refused by ' + rule), res.stderr);
    return res.stderr;
  };

  it('names only tracked plan edits, including staged and unstaged edits and deletions', (t) => {
    const f = setup(t);
    writeFileSync(join(f.work, 'untracked'), 'x');
    writeFileSync(join(f.work, spec), 'done');
    const dirty = () => refuse(f, 'clean-tree');
    assert.match(dirty(), /only in the plans folder/);
    sh(f.work, 'mv', spec, plans + '/a\n"b');
    assert.match(dirty(), /only in the plans folder/);
    sh(f.work, 'add', '-u');
    assert.match(dirty(), /only in the plans folder/);
    writeFileSync(join(f.work, 'a.txt'), 'staged');
    sh(f.work, 'add', 'a.txt');
    writeFileSync(join(f.work, 'a.txt'), 'a\n');
    assert.doesNotMatch(dirty(), /only in the plans folder/);
    sh(f.work, 'restore', '--staged', 'a.txt');
    sh(f.work, 'rm', '-qf', plans + '/a\n"b');
    assert.match(dirty(), /only in the plans folder/);
    mkdirSync(join(f.work, plans), { recursive: true });
    sh(f.work, 'mv', 'a.txt', plans + '/a');
    assert.doesNotMatch(dirty(), /only in the plans folder/);
  });

  const record = (f, file = spec) => {
    writeFileSync(join(f.work, file), 'done');
    sh(f.work, 'commit', '-qm', 'record status', '--', file);
  };
  const ahead = (f) => refuse(f, 'main-matches-origin');
  const inspect = (said) => {
    assert.match(said, /inspect them with `git log origin\/main\.\.main`/);
    assert.doesNotMatch(said, /git push/);
  };

  it('lands two reviewed tickets with the printed push between them', (t) => {
    const f = setup(t);
    commitOn(f.work, 't2', 'two.txt');
    logLines(f, [buildLog('2'), reviewLog(sh(f.work, 'rev-parse', 't2'), '2')]);
    const first = land(f, 't1');
    assert.equal(first.status, 0, first.stderr);
    const before = sh(f.bare, 'rev-parse', 'main');
    const ticket = plans + '/feature/issues/01-one.md';
    writeFileSync(join(f.work, ticket), '**Status:** done');
    writeFileSync(join(f.work, spec), 'done');
    sh(f.work, 'commit', '-qm', 'record status', '--', ticket, spec);
    const said = refuse(f, 'main-matches-origin', 't2');
    assert.match(said, /only in the plans folder/);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    const command = said.match(/`(git push [^`]+)`/)?.[1];
    assert.equal(command, 'git push origin main');
    execFileSync('sh', ['-c', command], { cwd: f.work, env: cleanEnv(), stdio: 'pipe' });
    const second = land(f, 't2');
    assert.equal(second.status, 0, second.stderr);
    for (const file of ['one.txt', 'two.txt', spec]) assert.ok(sh(f.bare, 'show', 'main:' + file));
  });

  it('uses the fetched plans_dir and quotes the configured main branch', (t) => {
    const f = setup(t, 'work/plans');
    const branch = 'release$one';
    sh(f.work, 'branch', '-m', branch);
    writeFileSync(join(f.work, '.nakama.conf'), `main_branch=${branch}\nplans_dir=work/plans\ncheck_command=true\n`);
    sh(f.work, 'commit', '-qam', 'configure');
    sh(f.work, 'push', '-q', 'origin', branch);
    record(f, 'work/plans/feature/spec.md');
    writeFileSync(join(f.work, 'work/plans/feature/spec.md'), 'again');
    const said = ahead(f);
    assert.match(said, /clean-tree: .*only in the plans folder/);
    assert.ok(said.includes("`git push origin 'release$one'`"), said);
    record(f, 'a.txt');
    assert.doesNotMatch(ahead(f), /git push/);
  });

  it('keeps inspection advice for reverted sibling edits, even with a local plans_dir override', (t) => {
    const f = setup(t);
    mkdirSync(join(f.work, 'docs/plans-old'));
    writeFileSync(join(f.work, 'docs/plans-old/a'), 'sibling');
    sh(f.work, 'add', 'docs/plans-old/a');
    sh(f.work, 'commit', '-qm', 'move');
    writeFileSync(join(f.work, '.nakama.conf'), 'plans_dir=docs\n');
    inspect(ahead(f));
    sh(f.work, 'restore', '.nakama.conf');
    sh(f.work, 'revert', '--no-edit', 'HEAD');
    record(f);
    inspect(ahead(f));
  });

  it('does not trust a rename into plans or a local setting when origin has no config', (t) => {
    const f = setup(t);
    sh(f.work, 'rm', '-q', '.nakama.conf');
    sh(f.work, 'commit', '-qm', 'remove config');
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'branch', 'topic', 't1');
    writeFileSync(join(f.work, '.nakama.conf'), 'check_command=true\nplans_dir=docs\n');
    sh(f.work, 'mv', 'a.txt', plans + '/a');
    sh(f.work, 'commit', '-qm', 'move');
    inspect(refuse(f, 'main-matches-origin', 'topic'));
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'mv', plans + '/a', 'docs/outside.md');
    sh(f.work, 'commit', '-qm', 'outside');
    inspect(refuse(f, 'main-matches-origin', 'topic'));
  });

  it('keeps inspection advice if git cannot list changed files', (t) => {
    const f = setup(t);
    record(f);
    const res = landWithBadGit(f, "'diff-tree -r -m '*", 'exit 1', 't1');
    assert.ok(res.died);
    assert.equal(res.status, 1);
    inspect(res.stderr);
  });

  it('keeps inspection advice when origin diverges', (t) => {
    const f = setup(t);
    commitOn(f.work, 'other', 'other.txt');
    sh(f.work, 'push', '-q', 'origin', 'other:main');
    record(f);
    inspect(ahead(f));
  });

  it('keeps inspection advice for an empty commit or an outside merge resolution', (t) => {
    const f = setup(t);
    sh(f.work, 'commit', '--allow-empty', '-qm', 'empty');
    inspect(ahead(f));
    sh(f.work, 'push', '-q', 'origin', 'main');
    commitOn(f.work, 'side', plans + '/side.md');
    record(f);
    sh(f.work, 'merge', '--no-commit', 'side');
    writeFileSync(join(f.work, 'a.txt'), 'outside');
    sh(f.work, 'commit', '-qam', 'resolve');
    inspect(ahead(f));
  });
});

// Ticket 211: land prints a short result of the check, and keeps the full output in a file.
describe('land prints a short result of the check and keeps the full log (ticket 211)', () => {
  const landed = (check, run = (f) => land(f, 't1')) => {
    const f = fixture(check);
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    const res = run(f);
    return { f, res, lines: (res.stdout + res.stderr).split('\n').filter(Boolean) };
  };
  const logIn = (res) => /full output: (.+)$/m.exec(res.stderr)?.[1];

  it('a passing check that prints 5,000 lines adds at most 5 lines', (t) => {
    const none = landed('');
    t.after(none.f.cleanup);
    const noisy = landed('seq -f NOISE-%g 1 5000');
    t.after(noisy.f.cleanup);
    assert.equal(noisy.res.status, 0, noisy.res.stderr.slice(-500));
    // Without a check land prints one line about that, which is not part of a land with one.
    const added = noisy.lines.length - (none.lines.length - 1);
    assert.ok(added <= 5, `${added} lines added`);
    assert.doesNotMatch(noisy.res.stdout + noisy.res.stderr, /^NOISE-/m);
  });

  it('a failing check prints its last 60 lines and the path of the full output, standard error included', (t) => {
    const { f, res } = landed('echo FIRST-ERR >&2; seq -f OUT-%g 1 100; echo LAST-ERR >&2; exit 3');
    t.after(f.cleanup);
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /check-passes/);
    const shown = res.stdout.trimEnd().split('\n');
    assert.deepEqual([shown.length, shown[0], shown.at(-1)], [60, 'OUT-42', 'LAST-ERR']);
    const full = readFileSync(logIn(res), 'utf8');
    assert.match(full, /^FIRST-ERR\nOUT-1\n[^]*\nOUT-100\nLAST-ERR\n$/);
    assert.notEqual(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 't1'));
  });

  it('a check that reads from land\'s input gets none, and fails instead of waiting', (t) => {
    const { f, res } = landed('read answer', (f) => spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
      cwd: f.work, encoding: 'utf8', input: 'yes\n', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work },
    }));
    t.after(f.cleanup);
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /check-passes/);
  });

  // A reader that has gone, as `land t1 2>&1 | head -1` or `| true` leaves it: every write gets EPIPE.
  const unread = (f, closed) => new Promise((done) => {
    const child = spawn(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
      cwd: f.work, stdio: ['ignore', 'pipe', 'pipe'], env: { ...cleanEnv(), LAND_REPO_ROOT: f.work },
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (part) => { stderr += part; });
    for (const stream of closed) child[stream].destroy();
    child.on('close', (status) => done({ status, stderr }));
  });

  for (const closed of [['stdout'], ['stdout', 'stderr']]) {
    it(`guard: a failing check still refuses and cleans up when the reader of ${closed.join(' and ')} has gone`, async (t) => {
      const f = fixture('echo OUT; exit 3');
      t.after(f.cleanup);
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const res = await unread(f, closed);
      assert.equal(res.status, 1, res.stderr);
      if (!closed.includes('stderr')) assert.match(res.stderr, /check-passes[^]*\n  Fix: /);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
      assert.equal(sh(f.work, 'worktree', 'list').split('\n').length, 1);
    });
  }

  // The check may not be awaited: an EPIPE from a line already printed would then stop land halfway.
  for (const closed of [['stderr'], ['stdout', 'stderr']]) {
    it(`guard: a passing check lands, also after a retry, when the reader of ${closed.join(' and ')} has gone`, async (t) => {
      const f = fixture();
      t.after(f.cleanup);
      const mate = join(f.base, 'mate');
      writeFileSync(join(f.work, '.nakama.conf'), `check_command=echo RAN >> '${f.base}/ran'; git -C '${mate}' push -q origin main; sleep 0.2\n`);
      sh(f.work, 'commit', '-q', '-am', 'the check');
      sh(f.work, 'push', '-q', 'origin', 'main');
      sh(f.base, 'clone', '-q', f.bare, mate);
      sh(mate, '-c', 'user.name=Mate', '-c', 'user.email=mate@example.com', 'commit', '-q', '--allow-empty', '-m', 'main moves');
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const res = await unread(f, closed);
      assert.equal(readFileSync(join(f.base, 'ran'), 'utf8'), 'RAN\nRAN\n');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
    });
  }

  const reviewed = (check) => {
    const f = fixture(check);
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    return f;
  };
  const logs = (dir) => readdirSync(dir).filter((name) => /^nakama-.*check.*\.log$/.test(name));

  it('two lands at once each keep their own log', (t) => {
    // The first land's check runs the whole second land, so the two overlap with no waiting.
    const land2 = `INNER=1 '${process.execPath}' '${join(KIT, 'land.mjs')}' t2`;
    const f = reviewed(`if [ -n "$INNER" ]; then echo SECOND; else echo FIRST; (cd "$LAND_REPO_ROOT" && ${land2} >inner.txt 2>&1); cp "$LAND_REPO_ROOT/inner.txt" "$LAND_REPO_ROOT/../inner.txt"; rm "$LAND_REPO_ROOT/inner.txt"; fi; exit 3`);
    t.after(f.cleanup);
    commitOn(f.work, 't2', 'two.txt');
    logLines(f, [buildLog('2'), reviewLog(sh(f.work, 'rev-parse', 't2'), '2')]);
    const first = land(f, 't1');
    const second = readFileSync(join(f.base, 'inner.txt'), 'utf8');
    assert.equal(readFileSync(logIn(first), 'utf8'), 'FIRST\n', first.stderr);
    assert.equal(readFileSync(/full output: (.+)$/m.exec(second)[1], 'utf8'), 'SECOND\n', second);
  });

  it('a branch keeps one log over many failed lands, and none once its check passes', (t) => {
    const f = reviewed('echo OUT; [ -e "$LAND_REPO_ROOT/../good" ]');
    t.after(f.cleanup);
    for (let i = 0; i < 3; i += 1) assert.equal(land(f, 't1').status, 1);
    assert.deepEqual(logs(join(f.work, '.git')), ['nakama-land-check-t1.log']);
    writeFileSync(join(f.base, 'good'), '');
    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(logs(join(f.work, '.git')), []);
  });

  it('guard: a failing check shows its last 60 lines whole, however long they are', (t) => {
    const f = reviewed(`echo FIRST; '${process.execPath}' -e "console.log('x'.repeat(3 << 20))"; echo LAST; exit 3`);
    t.after(f.cleanup);
    const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
      cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work }, maxBuffer: 1 << 26,
    });
    assert.equal(res.status, 1, res.stderr);
    assert.deepEqual(res.stdout.split('\n').map((l) => l.length), [5, 3 << 20, 4, 0]);
  });
});

describe('land success line names origin (v1 424)', () => {
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

  it('names the configured branch and says origin has the landed commit, distinct from later bookkeeping', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    sh(f.work, 'branch', '-m', 'main', 'trunk');
    sh(f.bare, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    sh(f.bare, 'branch', '-m', 'main', 'trunk');
    writeFileSync(join(f.work, '.nakama.conf'), 'check_command=true\nmain_branch=trunk\n');
    sh(f.work, 'add', '.nakama.conf');
    sh(f.work, 'commit', '-q', '-m', 'use trunk');
    sh(f.work, 'push', '-q', 'origin', 'trunk');
    sh(f.work, 'switch', '-q', '-c', 't1', 'trunk');
    writeFileSync(join(f.work, 'one.txt'), 'x\n');
    sh(f.work, 'add', 'one.txt');
    sh(f.work, 'commit', '-q', '-m', 'add one.txt');
    sh(f.work, 'switch', '-q', 'trunk');
    const head = sh(f.work, 'rev-parse', 't1');
    logLines(f, [buildLog(), reviewLog(head)]);

    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    const originTip = sh(f.bare, 'rev-parse', 'trunk');
    const short = sh(f.bare, 'rev-parse', '--short', originTip);
    const line = res.stdout.trim();
    assert.match(line, new RegExp(`^landed t1 on trunk \\(${short}\\);`));
    assert.match(line, /pushed to origin\/trunk, which has this commit/);
    assert.match(line, /later bookkeeping/i);
    assert.doesNotMatch(line, /origin\/trunk is at\b/i);
    assert.equal(sh(f.bare, 'rev-parse', '--verify', short), originTip);
  });

  it('stays true when origin advances after push before land returns', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    commitOn(f.work, 't1', 'one.txt');
    const head = sh(f.work, 'rev-parse', 't1');
    logLines(f, [buildLog(), reviewLog(head)]);

    const other = join(f.base, 'other');
    sh(f.base, 'clone', '-q', f.bare, other);
    sh(other, 'config', 'user.name', 'Other');
    sh(other, 'config', 'user.email', 'other@example.com');
    writeFileSync(join(other, 'later.txt'), 'later\n');
    sh(other, 'add', 'later.txt');
    sh(other, 'commit', '-q', '-m', 'advance origin');

    const bin = join(f.base, 'bin');
    const marker = join(f.base, 'advanced');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh
'${realGit}' "$@"
status=$?
if [ "$status" -eq 0 ] && [ "$1" = push ] && [ ! -e '${marker}' ]; then
  touch '${marker}'
  '${realGit}' -C '${other}' fetch -q origin main
  '${realGit}' -C '${other}' rebase -q origin/main
  '${realGit}' -C '${other}' push -q origin HEAD:refs/heads/main
fi
exit "$status"
`);
    chmodSync(join(bin, 'git'), 0o755);

    const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
      cwd: f.work, encoding: 'utf8',
      env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(res.status, 0, res.stderr);
    const originTip = sh(f.bare, 'rev-parse', 'main');
    const short = sh(f.bare, 'rev-parse', '--short', head);
    assert.notEqual(originTip, head, 'origin advanced past the landed commit');
    assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', head, originTip], { cwd: f.bare, env: cleanEnv() }).status, 0);
    const line = res.stdout.trim();
    assert.match(line, new RegExp(`^landed t1 on main \\(${short}\\);`));
    assert.match(line, /pushed to origin\/main, which has this commit/);
    assert.doesNotMatch(line, /origin\/main is at\b/i);
  });

  it('stays true when the shared checkout cannot move after push', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    writeFileSync(join(f.work, '.gitignore'), 'local.txt\n');
    sh(f.work, 'add', '.gitignore');
    sh(f.work, 'commit', '-q', '-m', 'ignore local.txt');
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'switch', '-q', '-c', 't1', 'main');
    writeFileSync(join(f.work, 'local.txt'), 'ticket\n');
    sh(f.work, 'add', '-f', 'local.txt');
    sh(f.work, 'commit', '-q', '-m', 'track local.txt');
    sh(f.work, 'switch', '-q', 'main');
    writeFileSync(join(f.work, 'local.txt'), 'captain\n');
    const head = sh(f.work, 'rev-parse', 't1');
    logLines(f, [buildLog(), reviewLog(head)]);

    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    const originTip = sh(f.bare, 'rev-parse', 'main');
    const short = sh(f.bare, 'rev-parse', '--short', originTip);
    const line = res.stdout.trim();
    assert.match(line, new RegExp(`^landed t1 on main \\(${short}\\);`));
    assert.match(line, /pushed to origin\/main, which has this commit/);
    assert.match(res.stderr, /t1 is on origin\/main, but the shared checkout was not moved/);
  });

  it('guard: a failed push never prints the landed success line', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    const hook = join(f.bare, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho rejected >&2\nexit 1\n');
    chmodSync(hook, 0o755);

    const res = land(f, 't1');
    assert.equal(res.status, 1);
    assert.doesNotMatch(res.stdout, /^landed /m);
  });

  it('guard: already-landed output still names origin/<main>', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    writeFileSync(join(f.work, '.gitignore'), 'local.txt\n');
    sh(f.work, 'add', '.gitignore');
    sh(f.work, 'commit', '-q', '-m', 'ignore local.txt');
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'switch', '-q', '-c', 't1', 'main');
    writeFileSync(join(f.work, 'local.txt'), 'ticket\n');
    sh(f.work, 'add', '-f', 'local.txt');
    sh(f.work, 'commit', '-q', '-m', 'track local.txt');
    sh(f.work, 'switch', '-q', 'main');
    writeFileSync(join(f.work, 'local.txt'), 'captain\n');
    const head = sh(f.work, 'rev-parse', 't1');
    logLines(f, [buildLog(), reviewLog(head)]);
    const first = land(f, 't1');
    assert.equal(first.status, 0, first.stderr);
    rmSync(join(f.work, 'local.txt'));

    const second = land(f, 't1');
    assert.equal(second.status, 0, second.stderr);
    const short = head.slice(0, 7);
    assert.match(second.stdout.trim(), new RegExp(`^t1 is already on origin/main \\(${short}\\), from an earlier land;`));
  });
});

describe('land uses only origin main', () => {
  function reviewed(t) {
    const f = fixture();
    t.after(f.cleanup);
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    return f;
  }

  for (const kind of ['local branch', 'tag']) {
    it(`a ${kind} named origin/main is not origin's main`, (t) => {
      const f = reviewed(t);
      commitOn(f.work, 'extra', 'extra.txt');
      sh(f.work, kind === 'tag' ? 'tag' : 'branch', 'origin/main', 'extra');
      const res = landWithBadGit(f, "'update-ref refs/heads/main '*", 'exit 1', 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main^{tree}'), sh(f.work, 'rev-parse', 't1^{tree}'));
      const command = res.stderr.match(/`(git merge --ff-only [^`]+)`/)[1];
      execFileSync('sh', ['-c', command], { cwd: f.work, env: cleanEnv() });
      assert.equal(sh(f.work, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'main'));
    });
  }

  it('a tag named main does not stop a land', (t) => {
    const f = reviewed(t);
    sh(f.work, 'tag', 'main');
    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(sh(f.work, 'rev-parse', 'refs/heads/main'), sh(f.bare, 'rev-parse', 'main'));
    assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
  });

  it('a push that went to another repo is not a landing', (t) => {
    const f = reviewed(t);
    const fork = join(f.base, 'fork.git');
    sh(f.base, 'clone', '-q', '--bare', f.bare, fork);
    sh(f.work, 'remote', 'set-url', '--push', 'origin', fork);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, 't1');
    assert.equal(res.status, 1, res.stderr);
    assert.doesNotMatch(res.stdout + res.stderr, /landed/);
    assert.ok(res.stderr.includes(fork) && res.stderr.includes(f.bare), res.stderr);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    assert.equal(sh(f.work, 'rev-parse', 'main'), before);
    assert.equal(sh(fork, 'show', 'main:one.txt'), 'x');
  });

  it('names the effective pushInsteadOf URL and the fetch URL', (t) => {
    const f = reviewed(t);
    const fork = join(f.base, 'fork.git');
    sh(f.base, 'clone', '-q', '--bare', f.bare, fork);
    sh(f.work, 'remote', 'set-url', 'origin', `file://${f.bare}`);
    sh(f.work, 'config', `url.file://${fork}.pushInsteadOf`, `file://${f.bare}`);
    const res = land(f, 't1');
    assert.equal(res.status, 1, res.stderr);
    assert.ok(res.stderr.includes(`push to file://${fork}`), res.stderr);
    assert.ok(res.stderr.includes(`fetched from file://${f.bare}`), res.stderr);
    assert.equal(sh(fork, 'show', 'main:one.txt'), 'x');
  });

  it('names both network locations without user info, query or fragment', (t) => {
    const f = reviewed(t);
    const res = landWithBadGit(f, "'push '*|'remote get-url '*", `
      case "$*" in
        push*) exit 0 ;;
        *--push*) echo 'ssh://hidden@invalid:22/fork#hidden' ;;
        *) echo 'https://hidden:hidden@invalid/repo?hidden#hidden' ;;
      esac
      exit 0`, 't1');
    assert.equal(res.status, 1, res.stderr);
    assert.ok(res.stderr.includes('push to ssh://invalid:22/fork was accepted'), res.stderr);
    assert.ok(res.stderr.includes('fetched from https://invalid/repo lacks'), res.stderr);
    assert.doesNotMatch(res.stderr + res.stdout, /hidden/);
  });

  it('two spellings of one origin still land', (t) => {
    const f = reviewed(t);
    sh(f.work, 'remote', 'set-url', '--push', 'origin', `file://${f.bare}`);
    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
  });

  it('an accepted push with no confirmation leaves local main alone', (t) => {
    const f = reviewed(t);
    const before = sh(f.work, 'rev-parse', 'main');
    const res = landWithBadGit(f, "'push '*", `'${REAL_GIT}' "$@" && mv '${f.bare}' '${f.bare}.gone'; exit $?`, 't1');
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /accepted.*cannot confirm/);
    withheld(res, 'fetch', 128);
    assert.doesNotMatch(res.stderr, /git push failed/);
    assert.ok(!res.stderr.includes(f.bare), res.stderr);
    assert.match(res.stderr, /look at main on your git host/);
    assert.doesNotMatch(res.stdout, /landed/);
    assert.equal(sh(f.work, 'rev-parse', 'main'), before);
    assert.equal(sh(f.bare + '.gone', 'show', 'main:one.txt'), 'x');
  });

  it('a rejected push followed by a rewrite stops without retrying', (t) => {
    const f = reviewed(t);
    const res = landWithBadGit(f, "'push '*", `
      git -C '${f.bare}' update-ref refs/heads/main "$(git -C '${f.bare}' -c user.name=Test -c user.email=test@example.com commit-tree main^{tree})"
      exit 1`, 't1');
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /who rewrote main/);
    assert.doesNotMatch(res.stderr, /rebasing again/);
  });

  function withheld(res, op, code) {
    assert.equal(res.status, 1, res.stderr);
    const line = op === 'fetch'
      ? new RegExp(`git fetch failed \\(exit ${code}\\)\\. Location withheld\\. Inspect locally with \`git fetch --dry-run origin 'refs/heads/main'\`\\. A dry run writes no refs\\.`)
      : new RegExp(`git push failed \\(exit ${code}\\)\\. Location withheld\\. Inspect locally with \`git push --dry-run --no-follow-tags origin '[0-9a-f]{40}:refs/heads/main'\`\\. A dry run writes no refs and cannot reproduce server hooks\\.`);
    assert.match(res.stderr, line);
    assert.doesNotMatch(res.stdout + res.stderr, /mark|invalid|connection refused|access denied|Permission denied|remote: check repository access|landed t1|--force/);
  }

  it('failed push after main moved prints the rebased commit to inspect', (t) => {
    const f = reviewed(t);
    const unrebased = sh(f.work, 'rev-parse', 't1');
    sh(f.work, 'switch', '-q', 'main');
    writeFileSync(join(f.work, 'moved.txt'), 'moved\n');
    sh(f.work, 'add', 'moved.txt');
    sh(f.work, 'commit', '-q', '-m', 'main moved');
    sh(f.work, 'push', '-q', 'origin', 'main');
    const res = landWithBadGit(f, "'push '*", 'exit 1', 't1');
    assert.equal(res.status, 1, res.stderr);
    const match = res.stderr.match(/git push failed \(exit 1\)\. Location withheld\. Inspect locally with `(git push --dry-run --no-follow-tags origin '([0-9a-f]{40}):refs\/heads\/main')`\. A dry run writes no refs and cannot reproduce server hooks\./);
    assert.ok(match, res.stderr);
    const [, command, checked] = match;
    assert.notEqual(checked, unrebased, 'must print the rebased commit, not the unrebased branch tip');
    const good = spawnSync('sh', ['-c', command], { cwd: f.work, encoding: 'utf8', env: cleanEnv() });
    assert.equal(good.status, 0, good.stderr);
    const stale = spawnSync('git', ['push', '--dry-run', '--no-follow-tags', 'origin', 'refs/heads/t1:refs/heads/main'], { cwd: f.work, encoding: 'utf8', env: cleanEnv() });
    assert.equal(stale.status, 1, 'unrebased branch ref should be non-fast-forward');
  });

  it('withheld push and fetch errors keep credentials out of the report', (t) => {
    for (const op of ['push', 'fetch']) {
      const f = reviewed(t);
      const res = landWithBadGit(f, `'${op} '*`, 'echo "fatal: https://user:private-word@invalid/repo?private-word#private-word: connection refused" >&2; exit 1', 't1');
      assert.equal(res.status, 1);
      assert.doesNotMatch(res.stderr + res.stdout, /private-word|user:/);
      withheld(res, op, 1);
    }
  });

  describe('round 2 URL redaction', () => {
    const push = "ssh://markUser:ma'rkPass@invalid:22/fo'rk?q'markQuery#f'markFragment";
    const fetch = "https://ma'rkName:markPassword@invalid/re'po?q'markSearch#f'markHash";

    function refused(f, res, before) {
      assert.equal(res.status, 1, res.stderr);
      assert.doesNotMatch(res.stdout + res.stderr, /mark|rkPass|rkName|landed t1/);
      assert.equal(sh(f.work, 'rev-parse', 'main'), before);
    }

    it('prints both effective locations with apostrophes only in the safe paths', (t) => {
      const f = reviewed(t);
      const before = sh(f.work, 'rev-parse', 'main');
      const res = landWithBadGit(f, "'push '*|'remote get-url '*", `
        case "$*" in
          push*) exit 0 ;;
          *--push*) echo "${push}" ;;
          *) echo "${fetch}" ;;
        esac
        exit 0`, 't1');
      refused(f, res, before);
      assert.ok(res.stderr.includes("push to ssh://invalid:22/fo'rk was accepted"), res.stderr);
      assert.ok(res.stderr.includes("fetched from https://invalid/re'po lacks"), res.stderr);
    });

    for (const op of ['fetch', 'push']) {
      it(`withheld diagnostics for quoted and unquoted ${op} errors`, (t) => {
        const f = reviewed(t);
        const before = sh(f.work, 'rev-parse', 'main');
        const res = landWithBadGit(f, `'${op} '*`, `
          echo "fatal: unable to access '${fetch}': connection refused" >&2
          echo "error: ${push}: connection refused" >&2
          echo "git@invalid: Permission denied (publickey)." >&2
          exit 1`, 't1');
        refused(f, res, before);
        withheld(res, op, 1);
      });
    }

    it('uncertain locations and raw causes are withheld', (t) => {
      const f = reviewed(t);
      const before = sh(f.work, 'rev-parse', 'main');
      const res = landWithBadGit(f, "'push '*", `
        echo "fatal: 'https://markA:ma'rkPass@[broken/repo?markB': connection refused" >&2
        echo "error: 'https://invalid/path?markC markD': access denied" >&2
        exit 1`, 't1');
      refused(f, res, before);
      withheld(res, 'push', 1);
    });
  });

  for (const [name, diagnostic] of [
    ['unquoted query with a space', 'error: https://invalid/path?markC markD: access denied'],
    ['quoted SCP path with an apostrophe', "fatal: 'markUser@invalid:fo'rk?markQuery#markHash': connection refused"],
    ['quoted query with a colon', "fatal: unable to access 'https://invalid/path?markC: markD': access denied"],
    ['missing HTTPS repository', "fatal: repository 'https://invalid/repo/' not found"],
    ['missing SCP repository', "fatal: 'git@invalid:project.git' does not appear to be a git repository"],
  ]) {
    it(`withheld push diagnostic for ${name}`, (t) => {
      const f = reviewed(t);
      const before = sh(f.work, 'rev-parse', 'main');
      const res = landWithBadGit(f, "'push '*", `
        echo "${diagnostic}" >&2
        echo "remote: check repository access" >&2
        exit 128`, 't1');
      withheld(res, 'push', 128);
      assert.doesNotMatch(res.stdout + res.stderr, /fatal:|error:|not found|does not appear/);
      assert.equal(sh(f.work, 'rev-parse', 'main'), before);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    });
  }

  it('withheld rejection preserves the refusal without quoting the hook', (t) => {
    const f = reviewed(t);
    const before = sh(f.work, 'rev-parse', 'main');
    const res = landWithBadGit(f, "'push '*", `
      echo "remote: markHook" >&2
      echo " ! [remote rejected] t1 -> main (markReason)" >&2
      exit 1`, 't1');
    withheld(res, 'push', 1);
    assert.match(res.stderr, /land refused by origin-takes-main: origin refuses the push to main/);
    assert.doesNotMatch(res.stderr, /land again|message above|git said/);
    assert.equal(sh(f.work, 'rev-parse', 'main'), before);
  });

  it('withheld diagnostics distinguish a failed push and a failed confirmation', (t) => {
    const f = reviewed(t);
    const before = sh(f.work, 'rev-parse', 'main');
    const res = landWithBadGit(f, "'push '*|'fetch '*", `
      if test "$1" = push; then
        touch '${f.base}/attempted'
        echo markPush >&2
        exit 7
      fi
      if test -f '${f.base}/attempted'; then echo markFetch >&2; exit 9; fi`, 't1');
    assert.equal(res.status, 1, res.stderr);
    assert.equal(res.stdout, '');
    // Only the host can confirm this push. Allow no extra commands or remote output.
    const head = sh(f.work, 'rev-parse', 'refs/heads/t1');
    assert.equal(res.stderr, [
      'land: running the check command; this can take minutes.',
      'land: check passed.',
      'land: the push of main broke off and origin does not answer, so land cannot tell whether origin took t1.',
      'git push failed (exit 7). Location withheld.',
      'git fetch failed (exit 9). Location withheld.',
      `  Fix: when origin answers, look at main on your git host, not at origin/main here, which can be wrong. If main there has commit ${head}, t1 landed and the next land brings main level; if not, land again.`,
    ].join('\n') + '\n');
    assert.match(res.stderr, /cannot tell whether origin took t1/);
    assert.equal(sh(f.work, 'rev-parse', 'main'), before);
  });

  it('a local graft cannot make a fork push look confirmed', (t) => {
    const f = reviewed(t);
    const fork = join(f.base, 'fork.git');
    sh(f.base, 'clone', '-q', '--bare', f.bare, fork);
    sh(f.work, 'remote', 'set-url', '--push', 'origin', fork);
    const res = landWithBadGit(f, "'push '*", `
      '${REAL_GIT}' "$@" || exit 1
      echo "$(git rev-parse refs/heads/main) $(git rev-parse refs/heads/t1)" > '${f.work}/.git/info/grafts'
      exit 0`, 't1');
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /was accepted.*lacks/);
  });
});

describe('Dash redirects (477)', () => {
  function checkedBranch(t, check) {
    const f = fixture(check);
    t.after(f.cleanup);
    commitOn(f.work, 't1', 'test.js', 'console.log("out"); console.error("err"); process.exitCode = +process.argv[2];');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    return f;
  }

  for (const check of ['node test.js 7 &> test.log', 'node test.js 7 &>> test.log',
    'node test.js 0 "&>"', "sh -c 'node test.js 7 &> test.log'"]) {
    it(`refuses ${check} before running it or moving either main`, (t) => {
      const f = checkedBranch(t, check);
      const before = sh(f.work, 'rev-parse', 'main');
      const result = land(f, 't1');
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Dash.*> file 2>&1.*script file/);
      assert.doesNotMatch(result.stderr, /running the check command|check passed/);
      assert.equal(sh(f.work, 'rev-parse', 'main'), before);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(sh(f.work, 'branch', '--list', 'land/t1'), '');
    });
  }

  for (const code of [7, 0]) {
    it(`captures both streams with a portable redirect and lands only on success (exit ${code})`, (t) => {
      const check = `echo ready >&2 && node test.js ${code} > "$(git rev-parse --git-common-dir)/test.log" 2>&1`;
      const f = checkedBranch(t, check);
      const expected = sh(f.work, 'rev-parse', code ? 'main' : 't1');
      const result = land(f, 't1');
      assert.equal(result.status, code ? 1 : 0, result.stderr);
      assert.equal(readFileSync(join(f.work, '.git', 'test.log'), 'utf8'), 'out\nerr\n');
      assert.equal(sh(f.work, 'rev-parse', 'main'), expected);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), expected);
    });
  }
});
