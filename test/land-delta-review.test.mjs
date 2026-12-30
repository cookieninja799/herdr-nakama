// Ticket 42: land accepts a `since` (delta) review only when the earlier head is a recorded
// review and an ancestor. Pure decision cases first, then a scratch repo run through land.mjs.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decideReview } from '../kit/scripts/land-decision.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit', 'scripts');
const PASTE = { dispatch: 'scripts/dispatch.mjs', folder: '/w t', ticket: '1' };

describe('decideReview with delta reviews (pure)', () => {
  const base = (readable) => ({
    ticket: '1', branchHead: 'abc1234def', builders: [{ model: 'build-1', provider: 'maker-a' }], unreadable: 0, readable,
  });
  const rv = (o) => ({ verdict: 'PASS', head: 'abc1234', model: 'rev-1', provider: 'maker-b', codeChangedSince: false, ...o });

  it('accepts a delta PASS whose since check passed', () => {
    const d = decideReview(base([rv({ since: 'old1234', delta: { ok: true } })]), 'b', PASTE);
    assert.equal(d.refusal, undefined);
  });
  it('refuses a delta PASS that is not recorded, naming the covered range', () => {
    const d = decideReview(base([rv({ since: 'old1234', delta: { ok: false, reason: 'unrecorded' } })]), 'b', PASTE);
    assert.match(d.refusal.why, /covers only old1234\.\.abc1234/);
    assert.match(d.refusal.why, /no recorded review of old1234/);
    assert.match(d.refusal.fix, /dispatch\.mjs swordsman 1/);
  });
  it('refuses a delta PASS whose since is not in the history, naming the rebase and a full review', () => {
    const d = decideReview(base([rv({ since: 'old1234', delta: { ok: false, reason: 'not-ancestor' } })]), 'b', PASTE);
    assert.match(d.refusal.why, /old1234 is not in the history of abc1234 \(the branch was rebased\)/);
    assert.match(d.refusal.fix, /full review/);
  });
  it('a failed delta does not fall back to an older PASS', () => {
    const d = decideReview(base([rv({ head: 'abc1234', codeChangedSince: false }), rv({ since: 'old1234', delta: { ok: false, reason: 'unrecorded' } })]), 'b', PASTE);
    // the older full PASS of the same head is still a full review of it, so this one lands:
    assert.equal(d.refusal, undefined);
    const only = decideReview(base([rv({ since: 'old1234', delta: { ok: false, reason: 'unrecorded' } })]), 'b', PASTE);
    assert.ok(only.refusal);
  });
  it('a delta FAIL still blocks, even when its since check failed', () => {
    const d = decideReview(base([rv({ verdict: 'FAIL', since: 'old1234', delta: { ok: false, reason: 'unrecorded' } })]), 'b', PASTE);
    assert.match(d.refusal.why, /FAIL/);
  });
  it('a full review (no since) is unchanged', () => {
    assert.equal(decideReview(base([rv()]), 'b', PASTE).refusal, undefined);
  });
});

function sh(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
}
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}
function fixture() {
  const base = makeTempRoot('nakama-delta-');
  const bare = join(base, 'remote.git');
  const work = join(base, 'work');
  sh(base, 'init', '-q', '--bare', bare);
  sh(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  sh(base, 'clone', '-q', bare, work);
  sh(work, 'config', 'user.name', 'Test');
  sh(work, 'config', 'user.email', 'test@example.com');
  sh(work, 'checkout', '-q', '-B', 'main');
  writeFileSync(join(work, 'a.txt'), 'a\n');
  writeFileSync(join(work, '.nakama.conf'), 'check_command=true\n');
  mkdirSync(join(work, 'docs', 'agents', 'adapters', 'x'), { recursive: true });
  writeFileSync(join(work, 'docs', 'agents', 'adapters', 'x', 'adapter.json'), JSON.stringify({ settings: { target: '.claude/settings.json' } }));
  sh(work, 'add', '.');
  sh(work, 'commit', '-q', '-m', 'base');
  sh(work, 'push', '-q', 'origin', 'main');
  return { base, bare, work, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}
// Branch t1 with commits c1, c2, c3 (code files); returns their shas.
function branchWithThree(work) {
  sh(work, 'switch', '-q', '-c', 't1', 'main');
  const shas = [];
  // The ticket file and the worktree are what land needs to print a review command.
  mkdirSync(join(work, 'docs/plans/v1/issues'), { recursive: true });
  writeFileSync(join(work, 'docs/plans/v1/issues/1-x.md'), '# 1\n');
  sh(work, 'add', 'docs/plans');
  for (const n of ['one', 'two', 'three']) {
    writeFileSync(join(work, `${n}.txt`), `${n}\n`);
    sh(work, 'add', `${n}.txt`);
    sh(work, 'commit', '-q', '-m', `add ${n}`);
    shas.push(sh(work, 'rev-parse', 'HEAD'));
  }
  sh(work, 'switch', '-q', 'main');
  return shas;
}
function logLines(f, lines) {
  const text = lines.flat().map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })).join('\n');
  writeFileSync(join(f.work, '.git', 'calls.jsonl'), `${text}\n`, { flag: 'a' });
}
const buildLog = () => ({ id: 'b1', callee: 'shipwright', ticket: '1', result: 'DONE shipwright x: shipped', model: 'build-1', provider: 'maker-a' });
const review = (result, over = {}) => {
  const id = `r${Math.random()}`;
  const b = { id, callee: 'swordsman', ticket: '1', model: 'rev-1', provider: 'maker-b' };
  return [{ ...b, ...over, result: null }, { ...b, ...over, result }];
};
function land(f) {
  return spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
    cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work },
  });
}
const run = (lines, expect, pattern) => {
  const f = fixture();
  try {
    const shas = branchWithThree(f.work);
    logLines(f, [buildLog(), ...lines(shas, f)]);
    sh(f.work, 'worktree', 'add', '-q', join(f.base, 'ticket'), 't1');
    const res = land(f);
    if (expect === 'accept') assert.equal(res.status, 0, res.stderr);
    else {
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /review-required/);
      if (pattern) assert.match(res.stderr, pattern);
      assert.equal(sh(f.work, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'main'));
    }
  } finally { f.cleanup(); }
};

describe('land with delta reviews on a scratch repo', () => {
  it('accepts FAIL of the early head, then PASS head since early', () => {
    run(([c1, , c3]) => [review(`FAIL ${c1}`), review(`PASS ${c3} since ${c1}`)], 'accept');
  });
  it('accepts a 7-char since that names a recorded 40-char review', () => {
    run(([c1, , c3]) => [review(`FAIL ${c1}`), review(`PASS ${c3.slice(0, 7)} since ${c1.slice(0, 7)}`)], 'accept');
  });
  it('accepts a delta of a delta that chains to a full review', () => {
    run(([c1, c2, c3]) => [review(`FAIL ${c1}`), review(`FAIL ${c2} since ${c1}: 1`), review(`PASS ${c3} since ${c2}`)], 'accept');
  });
  it('refuses a since that is no recorded review', () => {
    run(([c1, c2, c3]) => [review(`FAIL ${c1}`), review(`PASS ${c3} since ${c2}`)], 'refuse', /covers only .*no recorded review of/);
  });
  it('refuses a since that is not an ancestor of the head (a rebased branch)', () => {
    const f = fixture();
    try {
      const [, , c3] = branchWithThree(f.work);
      sh(f.work, 'switch', '-q', '-c', 'side', 'main');
      writeFileSync(join(f.work, 'side.txt'), 's\n');
      sh(f.work, 'add', 'side.txt');
      sh(f.work, 'commit', '-q', '-m', 'side');
      const side = sh(f.work, 'rev-parse', 'HEAD');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(), review(`FAIL ${side}`), review(`PASS ${c3} since ${side}`)]);
      const res = land(f);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /not in the history of .*rebased/);
    } finally { f.cleanup(); }
  });
  it('refuses a chain that does not end at a full review', () => {
    run(([c1, c2, c3]) => [review(`PASS ${c2} since ${c1}`), review(`PASS ${c3} since ${c2}`)], 'refuse', /review-required/);
  });
  it('refuses when the earlier review was written after the delta', () => {
    run(([c1, , c3]) => [review(`PASS ${c3} since ${c1}`), review(`FAIL ${c1}`)], 'refuse', /no recorded review/);
  });
  it('refuses a delta whose since is the head itself', () => {
    run(([c1, , c3]) => [review(`FAIL ${c3}`), review(`PASS ${c3} since ${c3}`)], 'refuse');
  });
  it('a full PASS of the head with no since is accepted as before', () => {
    run(([, , c3]) => [review(`PASS ${c3}`)], 'accept');
  });
});

describe('v1 299: a review line land cannot read, newer than the PASS', () => {
  const bad = {
    'a since that is no sha': (h) => `DONE swordsman ticket-1: FAIL ${h} since t1~1: 2`,
    'no sha': () => 'DONE swordsman ticket-1: FAIL: 2 findings',
    'the sha in capitals': (h) => `DONE swordsman ticket-1: FAIL ${h.toUpperCase()}: 2`,
    'the sha in backquotes': (h) => `DONE swordsman ticket-1: FAIL \`${h}\`: 2`,
    'words after since': (h) => `DONE swordsman ticket-1: FAIL ${h} since the last review: 2`,
    'a PASS with no sha': () => 'PASS, no findings',
  };
  for (const [what, line] of Object.entries(bad)) {
    it(`refuses and names the line: ${what}`, () => {
      // A FAIL with a sha counts as a FAIL, whatever it says of `since`.
      const why = ['a since that is no sha', 'words after since'].includes(what) ? /is FAIL/
        : /cannot read.*(FAIL|PASS, no findings)[^]*Fix: run .*`node \S*dispatch\.mjs swordsman \S+\/1-x\.md --cwd '[^`]+'`/;
      run(([, , c3]) => [review(`PASS ${c3}`), review(line(c3))], 'refuse', why);
    });
  }
  for (const shape of [', since M', ' (since M)', ': since M', ' - since M', ' delta since M', ' Since M', '  since M', ' since  M', '\tsince M', ' since\tM', ' since M~1']) {
    it(`v1 383: refuses when the only PASS of the head is a partial one: PASS <head>${JSON.stringify(shape)}`, () => {
      run(([c1, c2, c3]) => [review(`FAIL ${c1}: 1`), review(`DONE swordsman rv: PASS ${c3}${shape.replace('M', c2)}`)], 'refuse', /needs a new review of/);
    });
  }
  const marked = {
    'a relay marker': (l) => `[relay from t1-zoro] ${l}`, 'a bullet': (l) => `- ${l}`, 'a quote': (l) => `> ${l}`,
    'bold': (l) => `**${l}**`, 'a line above it': (l) => `Two findings.\n${l}`,
  };
  for (const [what, mark] of Object.entries(marked)) {
    it(`v1 386: refuses on a FAIL with ${what} after the PASS`, () => {
      run(([, , c3]) => [review(`PASS ${c3}`), review(mark(`DONE swordsman rv: FAIL ${c3}: 2`))], 'refuse', /cannot read.*FAIL/);
    });
    it(`v1 386: refuses when the only PASS of the head has ${what}`, () => {
      run(([, , c3]) => [review(mark(`DONE swordsman rv: PASS ${c3}`))], 'refuse', /no recorded review/);
    });
  }
  for (const shape of [' (M..H)', ' M..H']) {
    const line = (c2, c3) => `DONE swordsman rv: PASS ${c3}${shape.replace('M', c2).replace('H', c3)}`;
    it(`v1 386: refuses when the only PASS names a range: PASS <head>${shape}`, () => {
      run(([, c2, c3]) => [review(line(c2, c3))], 'refuse', /no recorded review/);
    });
    it(`v1 386: refuses on a ranged PASS after the PASS: PASS <head>${shape}`, () => {
      run(([, c2, c3]) => [review(`PASS ${c3}`), review(line(c2, c3))], 'refuse', /cannot read/);
    });
  }
  it('v1 386: refuses on a numbered FAIL below a NEEDS after the PASS', () => {
    run(([, , c3]) => [review(`PASS ${c3}`), review(`NEEDS swordsman rv: Which base?\n2. DONE swordsman rv: FAIL ${c3}: 2`)], 'refuse', /cannot read/);
  });
  it('v1 386: refuses a PASS with a lower-case fail below it', () => {
    run(([, , c3]) => [review(`PASS ${c3}\n- fail ${c3}: 2`)], 'refuse', /no recorded review/);
  });
  it('v1 386: refuses a delta PASS whose since stands on the next line', () => {
    run(([c1, , c3]) => [review(`FAIL ${c1}: 1`), review(`PASS ${c3}\nsince ${c1}`)], 'refuse', /needs a new review of/);
  });
  it('v1 386: refuses on free text after the PASS', () => {
    run(([, , c3]) => [review(`PASS ${c3}`), review('I could not reach a PASS')], 'refuse', /cannot read/);
  });
  it('v1 386: refuses when a FAIL stands on the line below the only PASS', () => {
    run(([, , c3]) => [review(`DONE swordsman rv: PASS ${c3}\nDONE swordsman rv: FAIL ${c3}: 1`)], 'refuse', /no recorded review/);
  });
  it('(guard) an unreadable line older than the PASS does not block', () => {
    run(([, , c3]) => [review(bad['no sha']()), review(bad['the sha in backquotes'](c3)), review(`PASS ${c3}`)], 'accept');
  });
  const notWhole = {
    'the parent of the head': (h) => `PASS ${h}~1`, 'a blank line first': (h) => `\nPASS ${h}`,
    'a fail below it': (h) => `PASS ${h}\n- fail: 2 findings`, 'a FAIL with no colon after the name below it': (h) => `PASS ${h}\nDONE swordsman rv FAIL: 2`,
    'FAILED below it': (h) => `PASS ${h}\nFAILED: 2 findings`, 'words after it': (h) => `PASS ${h}, read only the last commit`,
  };
  for (const [what, line] of Object.entries(notWhole)) {
    it(`v1 386: refuses when the only PASS of the head has ${what}`, () => {
      run(([, , c3]) => [review(line(c3))], 'refuse', /no recorded review/);
    });
  }
  for (const after of ['DONE swordsman rv FAIL: 2', 'The test output printed "FAIL".']) {
    it(`v1 386: refuses on ${JSON.stringify(after)} after the PASS`, () => {
      run(([, , c3]) => [review(`PASS ${c3}`), review(`Two findings.\n${after}`)], 'refuse', /cannot read/);
    });
  }
  it('(guard) v1 386: a delta PASS never rests on a FAIL that read only a part', () => {
    run(([c1, c2, c3]) => [review(`FAIL ${c2} since ${c1}~1: 1`), review(`PASS ${c3} since ${c2}`)], 'refuse', /does not end at a full review/);
  });
  it('(guard) free text older than the PASS, a NEEDS line, the lines dispatch writes and a well-shaped hand-made FAIL do not block', () => {
    run(([, , c3]) => [review('looks good'), review(`PASS ${c3}`), review('NEEDS swordsman x: FAIL or PASS?'), review('failed: no pane'),
      review('refused: cap'), review('headless: /x.out'), review(`FAIL ${c3}: 1`).slice(1)], 'accept');
  });
  it('refuses on a newer FAIL of a commit this repo does not have, and names it', () => {
    run(([, , c3]) => [review(`PASS ${c3}`), review(`FAIL ${'d'.repeat(40)}: 2`)], 'refuse', /ddddddd.*not have/);
  });
  it('the two hand logs of repro 6 do not land', () => {
    const f = fixture();
    try {
      const [, , c3] = branchWithThree(f.work);
      logLines(f, [buildLog()]);
      const log = (...argv) => spawnSync(process.execPath, [join(KIT, 'dispatch.mjs'), '--log-result', '1', 'swordsman', ...argv], {
        cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), DISPATCH_REPO_ROOT: f.work },
      });
      assert.notEqual(log('headless: /nowhere.out', '--model', 'rev-1').status, 0);
      log(`DONE swordsman me: PASS ${c3}`);
      const res = land(f);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /review-required/);
    } finally { f.cleanup(); }
  });
});

describe('v1 449: land checks the actual commits after a rewrite', () => {
  function advanceMain(work) {
    writeFileSync(join(work, 'a.txt'), 'upstream\n');
    sh(work, 'commit', '-qam', 'advance main');
    sh(work, 'push', '-q', 'origin', 'main');
  }

  for (const change of ['reword', 'squash', 'fix']) {
    it(`v1 449: ${change === 'fix' ? 'clears' : 'keeps'} a FAIL after a ${change} and a new PASS`, () => {
      run(([, , failed], { work }) => {
        sh(work, 'switch', '-q', 't1');
        if (change === 'squash') {
          sh(work, 'reset', '--soft', 'main');
          sh(work, 'commit', '-qm', 'all three');
        } else {
          if (change === 'fix') writeFileSync(join(work, 'three.txt'), 'fixed\n');
          sh(work, 'commit', '-qa', '--amend', '-m', 'add three again');
        }
        const now = sh(work, 'rev-parse', 'HEAD');
        assert.notEqual(now, failed);
        sh(work, 'switch', '-q', 'main');
        return [review(`FAIL ${failed}: 1`), review(`PASS ${now}`)];
      }, change === 'fix' ? 'accept' : 'refuse', /is FAIL/);
    });
  }

  it('v1 449: a rebase onto moved main clears a FAIL but needs its own PASS', () => {
    const f = fixture();
    try {
      const { work } = f;
      const [, , failed] = branchWithThree(work);
      advanceMain(work);
      sh(work, 'rebase', '-q', 'main', 't1');
      const now = sh(work, 'rev-parse', 'HEAD');
      assert.notEqual(now, failed);
      sh(work, 'switch', '-q', 'main');
      sh(work, 'worktree', 'add', '-q', join(f.base, 'ticket'), 't1');
      logLines(f, [buildLog(), review(`FAIL ${failed}: 1`), review(`PASS ${failed}`)]);
      const stale = land(f);
      assert.notEqual(stale.status, 0);
      assert.match(stale.stderr, /needs a new review/);
      logLines(f, [review(`PASS ${now}`)]);
      const fresh = land(f);
      assert.equal(fresh.status, 0, fresh.stderr);
    } finally { f.cleanup(); }
  });

  const lines = Array.from({ length: 40 }, (_, i) => i + 1).join('\n') + '\n';
  function replay({ rejected, upstream, fix }) {
    run((_, { work }) => {
      const file = join(work, 'a.txt');
      writeFileSync(file, lines);
      sh(work, 'commit', '-qam', 'number lines');
      sh(work, 'rebase', '-q', 'main', 't1');
      writeFileSync(file, rejected);
      sh(work, 'commit', '-qam', 'rejected edit');
      const failed = sh(work, 'rev-parse', 'HEAD');
      sh(work, 'switch', '-q', 'main');
      upstream(file);
      sh(work, 'commit', '-qam', 'advance main');
      sh(work, 'push', '-q', 'origin', 'main');
      sh(work, 'rebase', '-q', 'main', 't1');
      if (fix) {
        writeFileSync(file, fix);
        sh(work, 'commit', '-qa', '--amend', '-m', 'move guard');
      }
      const now = sh(work, 'rev-parse', 'HEAD');
      sh(work, 'switch', '-q', 'main');
      return [review(`FAIL ${failed}: 1`), review(`PASS ${now}`)];
    }, 'accept');
  }

  it('v1 449: clears a FAIL when a fix moves a line after a rebase', () => {
    const updated = 'upstream\n' + lines;
    replay({
      rejected: lines.replace('10\n', 'guard()\n10\n'),
      upstream: (file) => writeFileSync(file, updated),
      fix: updated.replace('30\n', 'guard()\n30\n'),
    });
  });

  it('v1 449: clears a FAIL when main edits two lines from the change', () => {
    replay({
      rejected: lines.replace('20\n', 'rejected\n'),
      upstream: (file) => writeFileSync(file, lines.replace('18\n', 'nearby\n')),
    });
  });

  it('v1 449: accepts a ticket comment after the failed commit and its fix landed', () => {
    run(([, failed, fixed], { work }) => {
      sh(work, 'merge', '-q', '--ff-only', fixed);
      sh(work, 'push', '-q', 'origin', 'main');
      sh(work, 'switch', '-q', 't1');
      writeFileSync(join(work, 'docs/plans/v1/issues/1-x.md'), '# 1\n\n## Comments\n- Landed\n');
      sh(work, 'commit', '-qam', 'comment on ticket');
      const now = sh(work, 'rev-parse', 'HEAD');
      sh(work, 'switch', '-q', 'main');
      return [review(`FAIL ${failed}: 1`), review(`PASS ${now}`)];
    }, 'accept');
  });

  it('v1 449: keeps a FAIL after a reword followed by a ticket comment', () => {
    run(([, , failed], { work }) => {
      sh(work, 'switch', '-q', 't1');
      sh(work, 'commit', '-q', '--amend', '-m', 'reword three');
      const ticket = 'docs/plans/v1/issues/1-x.md';
      writeFileSync(join(work, ticket), '# 1\n\n## Comments\n- Fix round 1\n');
      sh(work, 'commit', '-qam', 'comment on ticket');
      const now = sh(work, 'rev-parse', 'HEAD');
      sh(work, 'switch', '-q', 'main');
      return [review(`FAIL ${failed}: 1`), review(`PASS ${now}`)];
    }, 'refuse', /is FAIL/);
  });

  for (const moved of [false, true]) {
    it(`v1 449: ignores a replacement hiding unreviewed code with main ${moved ? 'moved' : 'unchanged'}`, () => {
      run(([, reviewed, head], { work }) => {
        if (moved) advanceMain(work);
        const empty = sh(work, 'commit-tree', `${reviewed}^{tree}`, '-p', reviewed, '-m', 'empty');
        sh(work, 'replace', head, empty);
        return [review(`PASS ${reviewed}`)];
      }, 'refuse', /needs a new review/);
    });
  }
});

describe('v1 364: a PASS does not cover a FAIL of the same code', () => {
  it('a later PASS does not cover an earlier FAIL of the same code', () => {
    const r = (verdict, model) => ({ verdict, model, head: 'a'.repeat(40), provider: 'x', rung: 'standard', codeChangedSince: false });
    const d = decideReview({ ticket: '1', readable: [r('FAIL', 'm1'), r('PASS', 'm2')], reviewers: [], builders: [{ model: 'b', provider: 'y' }], unreadable: 0 }, 'br');
    assert.ok(d.refusal);
  });
  const next = /is FAIL, and a PASS of the same code does not replace it[^]*Fix: fix what the review found on t1 and commit it.*then run .*`node \S*dispatch\.mjs swordsman \S+\/1-x\.md --cwd '[^`]+'` to review the new head/;
  for (const model of ['rev-1', 'rev-2']) {
    const by = model === 'rev-1' ? 'the same model' : 'another model';
    it(`refuses FAIL then PASS of one commit, by ${by}, and says what to do next`, () => {
      run(([, , c3]) => [review(`FAIL ${c3}: 1`), review(`PASS ${c3}`, { model })], 'refuse', next);
    });
    it(`refuses PASS then FAIL of one commit, by ${by}, and says what to do next`, () => {
      run(([, , c3]) => [review(`PASS ${c3}`), review(`FAIL ${c3}: 1`, { model })], 'refuse', next);
    });
  }
  it('refuses a FAIL between two PASSes of one commit', () => {
    run(([, , c3]) => [review(`PASS ${c3}`), review(`FAIL ${c3}: 1`), review(`PASS ${c3}`)], 'refuse', next);
  });
  // Commits one file on t1 and returns the new head.
  const commitOnT1 = (f, file) => {
    sh(f.work, 'switch', '-q', 't1');
    mkdirSync(join(f.work, file, '..'), { recursive: true });
    writeFileSync(join(f.work, file), 'more\n');
    sh(f.work, 'add', file);
    sh(f.work, 'commit', '-q', '-m', `add ${file}`);
    const now = sh(f.work, 'rev-parse', 'HEAD');
    sh(f.work, 'switch', '-q', 'main');
    return now;
  };
  it('refuses when only a plan file changed between the FAIL and the PASS', () => {
    run(([, , c3], f) => [review(`FAIL ${c3}: 1`), review(`PASS ${commitOnT1(f, 'docs/plans/v1/issues/1-x.md')}`)], 'refuse', next);
  });
  for (const laterPass of [false, true]) {
    it(`v1 400: explains how to clear a FAIL after a plan-only fix ${laterPass ? 'with' : 'without'} a later PASS`, () => {
      run(([, , c3], f) => {
        const plan = commitOnT1(f, 'docs/plans/v1/issues/1-x.md');
        return [review(`FAIL ${c3}: 1`), ...(laterPass ? [review(`PASS ${plan}`)] : [])];
      }, 'refuse', /is FAIL[^]*Fix: .*plan-only fix does not clear a FAIL.*change outside the plan files.*PASS on the new head/);
    });
  }
  it('guard: v1 400: a change outside the plan files and a PASS on the new head clear the FAIL', () => {
    run(([, , c3], f) => {
      const plan = commitOnT1(f, 'docs/plans/v1/issues/1-x.md');
      const fix = commitOnT1(f, 'fix.txt');
      return [review(`FAIL ${c3}: 1`), review(`PASS ${plan}`), review(`PASS ${fix}`)];
    }, 'accept');
  });
  // A plan-only commit on t1 that is then taken out of the branch by `drop`; returns it and the new head.
  const droppedPlanCommit = (f, drop) => {
    const gone = commitOnT1(f, 'docs/plans/v1/issues/1-x.md');
    sh(f.work, 'switch', '-q', 't1');
    drop();
    const now = sh(f.work, 'rev-parse', 'HEAD');
    sh(f.work, 'switch', '-q', 'main');
    return { gone, now };
  };
  const amend = (f) => () => {
    writeFileSync(join(f.work, 'docs/plans/v1/issues/1-x.md'), 'other words\n');
    sh(f.work, 'commit', '-q', '-a', '--amend', '-m', 'the ticket again');
  };
  const reset = (f) => () => sh(f.work, 'reset', '-q', '--hard', 'HEAD~1');
  for (const [how, drop] of Object.entries({ amended: amend, 'reset away': reset })) {
    it(`refuses the old PASS when the FAIL is of a plan-only commit that was ${how}`, () => {
      run(([, , c3], f) => [review(`PASS ${c3}`), review(`FAIL ${droppedPlanCommit(f, drop(f)).gone}: 1`)], 'refuse', next);
    });
    it(`refuses a new PASS when the FAIL is of a plan-only commit that was ${how}`, () => {
      run((_, f) => {
        const { gone, now } = droppedPlanCommit(f, drop(f));
        return [review(`FAIL ${gone}: 1`), review(`PASS ${now}`)];
      }, 'refuse', next);
    });
  }
  it('lands a fix with its own PASS after the failed plan-only commit was reset away', () => {
    run((_, f) => {
      const { gone } = droppedPlanCommit(f, reset(f));
      return [review(`FAIL ${gone}: 1`), review(`PASS ${commitOnT1(f, 'fix.txt')}`)];
    }, 'accept');
  });
  it('lands the old PASS when the failed commit held code and was reset away', () => {
    run(([, , c3], f) => {
      const gone = commitOnT1(f, 'bad.txt');
      sh(f.work, 'branch', '-q', '-f', 't1', c3);
      return [review(`PASS ${c3}`), review(`FAIL ${gone}: 1`)];
    }, 'accept');
  });
  it('lands a FAIL followed by a fix commit with its own PASS', () => {
    run(([, , c3], f) => [review(`FAIL ${c3}: 1`), review(`PASS ${commitOnT1(f, 'fix.txt')}`)], 'accept');
  });
  it('lands a PASS of a head whose code changed after the FAIL, when the failed commit had a PASS too', () => {
    run(([, c2, c3]) => [review(`FAIL ${c2}: 1`), review(`PASS ${c2}`), review(`PASS ${c3}`)], 'accept');
  });
});
