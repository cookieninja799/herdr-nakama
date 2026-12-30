import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkReviewer, decideReview } from '../kit/scripts/land-decision.mjs';
import { parseLog, buildLine } from '../kit/scripts/call-log.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const DISPATCH = join(REPO_ROOT, 'kit', 'scripts', 'dispatch.mjs');

const A = { model: 'build-1', provider: 'maker-a' };
const B = { model: 'build-2', provider: 'maker-b' };

describe('checkReviewer (pure)', () => {
  it('stays quiet without a better reviewer for the build', () => {
    const reviewers = [{ ...B, reviews: ['maker-b'] }];
    assert.equal(checkReviewer({ builders: [A], reviewers, ...A }).verdict, 'ok');
  });

  it('prefers a staffed independent provider over a second model on the same provider', () => {
    const reviewers = [{ ...A, model: 'second', reviews: ['maker-a'] }, { ...B, reviews: ['maker-a'] }];
    const v = checkReviewer({ builders: [A], reviewers, ...A, ticket: '40' });
    assert.equal(v.verdict, 'warn');
    assert.match(v.warning, /ticket 40.*build-1.*same model.*--row 2.*build-2/);
  });

  it('a different provider is ok with no note', () => {
    const v = checkReviewer({ builders: [A], model: 'rev-1', provider: 'maker-b', ticket: '40' });
    assert.equal(v.verdict, 'ok');
    assert.equal(v.note, undefined);
  });

  it('no builders is ok with the cannot-be-checked note', () => {
    const v = checkReviewer({ builders: [], model: 'rev-1', provider: 'maker-b', ticket: '40' });
    assert.equal(v.verdict, 'ok');
    assert.match(v.note, /cannot be checked/);
  });

  it('does not recommend a fix-round builder', () => {
    const reviewers = [{ ...B, reviews: ['maker-a', 'maker-b'] }];
    assert.equal(checkReviewer({ builders: [A, B], reviewers, ...A }).verdict, 'ok');
  });

  it('a missing review provider does not warn', () => {
    assert.equal(checkReviewer({ builders: [A], model: 'rev-1', provider: null, ticket: '40' }).verdict, 'ok');
  });
});

describe('decideReview calls the same function', () => {
  const review = (model, provider, builders) => ({
    ticket: '40', branchHead: 'abc1234def', builders, unreadable: 0,
    readable: [{ verdict: 'PASS', head: 'abc1234def', model, provider, codeChangedSince: false }],
  });
  it('agrees with checkReviewer for same model, same provider and different provider', () => {
    for (const [model, provider] of [['build-1', 'maker-a'], ['rev-1', 'maker-a'], ['rev-1', 'maker-b']]) {
      const v = checkReviewer({ builders: [A], model, provider, ticket: '40' });
      const d = decideReview(review(model, provider, [A]), 'v1-40');
      assert.equal(d.refusal, undefined, `${model}/${provider}`);
      assert.equal(d.warning, v.verdict === 'warn' ? v.warning : undefined, `${model}/${provider}`);
    }
  });
  it('keeps the empty-builders refusal and adds no warnings field', () => {
    const d = decideReview(review('rev-1', 'maker-b', []), 'v1-40');
    assert.match(d.refusal.why, /model is not recorded/);
    assert.equal('warnings' in decideReview(review('rev-1', 'maker-b', [A]), 'v1-40'), false);
  });
});

// Seam: a fixture repo, a stand-in herdr that logs every call, and a staffing file
// with three swordsman rows, so dispatch and land can be fed the same log.
const staffing = {
  roles: {
    navigator: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'trusted', when: 'x' }],
    helmsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x' }],
    shipwright: [{ harness: 'stub-harness', model: 'build-1', provider: 'maker-a', rung: 'trial', when: 'x' }],
    sniper: [{ harness: 'stub-harness', model: 'build-1', provider: 'maker-a', rung: 'trial', when: 'x' }],
    swordsman: [
      { harness: 'stub-harness', model: 'build-1', provider: 'maker-a', rung: 'standard', reviews: ['maker-b'], when: 'x' },
      { harness: 'stub-harness', model: 'rev-same-provider', provider: 'maker-a', rung: 'standard', reviews: ['maker-b'], when: 'x' },
      { harness: 'stub-harness', model: 'rev-other', provider: 'maker-b', rung: 'standard', reviews: ['maker-a'], when: 'x' },
    ],
    musician: [{ harness: 'claude-code', model: 'haiku', provider: 'anthropic', rung: 'supervised', when: 'x' }],
    doctor: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'standard', when: 'x' }],
    cook: [{ harness: 'claude-code', model: 'haiku', provider: 'anthropic', rung: 'supervised', when: 'x' }],
    archaeologist: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x' }],
  },
  calls: {
    navigator: ['helmsman', 'shipwright', 'sniper', 'swordsman'],
    helmsman: ['shipwright', 'sniper', 'swordsman'],
    shipwright: ['sniper', 'doctor'],
    sniper: ['doctor'],
    archaeologist: ['archaeologist'],
  },
};
const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['maker-a', 'maker-b'] };

function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

function fixture() {
  const root = makeTempRoot('nakama-revmodel-');
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/work'); // the default branch differs by machine
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/agents/adapters/claude-code'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, 'docs/agents/adapters/claude-code/adapter.json'), JSON.stringify({ harness: 'claude-code', name: 'Claude Code', subagents: true, start: { command: 'claude', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.claude/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['anthropic'] }));
  writeFileSync(join(root, 'docs/plans/feat/issues/40-thing.md'), '# 40\n');
  const ident = ['-c', 'user.email=nakama@example.com', '-c', 'user.name=nakama'];
  git(root, ...ident, 'add', '-A');
  git(root, ...ident, 'commit', '-qm', 'fixture');
  const bin = join(root, '..', `${root.split('/').pop()}-herdr.mjs`);
  writeFileSync(bin, [
    '#!/usr/bin/env node',
    "import { appendFileSync } from 'node:fs';",
    "appendFileSync(process.env.HERDR_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
    "console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' }, agent: { agent_status: 'working' } } }));",
    '',
  ].join('\n'));
  chmodSync(bin, 0o755);
  return { root, bin, log: join(root, 'herdr.log') };
}

function run(f, argv) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, HERDR_LOG: f.log },
  });
}

const logFile = (f) => join(f.root, '.git/calls.jsonl');
const logEntries = (f) => (existsSync(logFile(f)) ? parseLog(readFileSync(logFile(f), 'utf8')) : []);
const herdrCalls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').length : 0);
function addBuild(f, over = {}) {
  const line = buildLine({ id: 'bld1', time: 't', caller: 'navigator', callee: 'shipwright', ticket: '40', depth: 0, turns: null, result: 'DONE shipwright x: shipped', model: 'build-1', provider: 'maker-a', ...over });
  writeFileSync(logFile(f), (existsSync(logFile(f)) ? readFileSync(logFile(f), 'utf8') : '') + line + '\n');
}
const swordsman = (f, ...extra) => run(f, ['swordsman', '40', '--workspace', 'w1', '--caller', 'navigator', ...extra]);

describe('dispatch swordsman checks the reviewer against the builders', () => {
  it('starts and logs a same-model review with the better row named', () => {
    const f = fixture();
    addBuild(f);
    const r = swordsman(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /warning: .*build-1.*same model.*--row 3.*rev-other/);
    assert.ok(herdrCalls(f) > 0);
    const last = logEntries(f).at(-1);
    assert.equal(last.result, null);
    assert.equal(last.callee, 'swordsman');
  });

  it('does not repeat setup advice when only one model is staffed', () => {
    const f = fixture();
    const crew = structuredClone(staffing);
    const [only] = crew.roles.shipwright;
    for (const role of Object.keys(crew.roles)) crew.roles[role] = [only];
    crew.roles.swordsman = [{ ...only, rung: 'standard', reviews: [only.provider] }];
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(crew));
    addBuild(f);
    const r = swordsman(f, '--dry-run');
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /same model|another provider|--row|quota pool|do not stack/);
    const check = run(f, ['--check', 'navigator']);
    assert.equal(check.status, 0, check.stderr);
    assert.doesNotMatch(check.stderr, /quota pool|do not stack|another provider/);
    assert.equal(herdrCalls(f), 0);
    assert.equal(logEntries(f).length, 1);
  });

  it('--row with a passing row starts', () => {
    const f = fixture();
    addBuild(f);
    const r = swordsman(f, '--row', '3');
    assert.equal(r.status, 0, r.stderr);
    assert.ok(herdrCalls(f) > 0);
    assert.doesNotMatch(r.stderr, /Consider --row/);
  });

  it('a same-provider, different-model row warns once and starts', () => {
    const f = fixture();
    addBuild(f);
    const r = swordsman(f, '--row', '2');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr.match(/Consider --row 3.*rev-other/g)?.length, 1);
    assert.ok(herdrCalls(f) > 0);
  });

  it('no recorded builder starts with one line saying it cannot be checked', () => {
    const f = fixture();
    const r = swordsman(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr + r.stdout, /cannot be checked/);
  });

  it('an open or failed shipwright line is not a builder', () => {
    const f = fixture();
    addBuild(f, { id: 'o1', result: null });
    addBuild(f, { id: 'f1', result: 'failed: nope' });
    const r = swordsman(f);
    assert.equal(r.status, 0, r.stderr);
  });

  it('other roles are not checked', () => {
    const f = fixture();
    addBuild(f);
    const r = run(f, ['sniper', '40', '--workspace', 'w1', '--caller', 'navigator']);
    assert.equal(r.status, 0, r.stderr);
  });

  it('dispatch --check stays builder-blind', () => {
    const f = fixture();
    addBuild(f);
    const r = run(f, ['--check', 'swordsman']);
    assert.doesNotMatch(r.stderr + r.stdout, /refused/);
  });

  it('an unreadable log is a start with no builder known', () => {
    const f = fixture();
    writeFileSync(logFile(f), 'not a log line\n{broken\n');
    const r = swordsman(f);
    assert.equal(r.status, 0, r.stderr);
  });
});

describe('dispatch and land reach the same verdict over the same log and rows', () => {
  const cases = [
    ['same model', 1, 'warn'],
    ['same provider', 2, 'warn'],
    ['different provider', 3, 'ok'],
  ];
  for (const [name, row, verdict] of cases) {
    it(name, () => {
      const f = fixture();
      addBuild(f);
      const r = swordsman(f, '--row', String(row), '--dry-run');
      const picked = staffing.roles.swordsman[row - 1];
      const d = decideReview({
        ticket: '40', branchHead: 'abc1234', reviewers: staffing.roles.swordsman, builders: [A], unreadable: 0,
        readable: [{ verdict: 'PASS', head: 'abc1234', model: picked.model, provider: picked.provider, codeChangedSince: false }],
      }, 'v1-40');
      assert.equal(r.status, 0, r.stderr);
      assert.equal(d.refusal, undefined);
      assert.equal(/Consider --row/.test(r.stderr), verdict === 'warn');
      assert.equal(Boolean(d.warning), verdict === 'warn');
    });
  }
});

describe('dispatch records the worktree branch and scopes the swordsman check to it', () => {
  function cookOff() {
    const f = fixture();
    const twoBuilders = {
      ...staffing,
      roles: {
        ...staffing.roles,
        shipwright: [
          { harness: 'stub-harness', model: 'build-1', provider: 'maker-a', rung: 'trial', when: 'x' },
          { harness: 'stub-harness', model: 'rev-other', provider: 'maker-b', rung: 'trial', when: 'x' },
        ],
      },
    };
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(twoBuilders));
    git(f.root, 'add', 'docs/agents/staffing.json');
    git(f.root, '-c', 'user.email=nakama@example.com', '-c', 'user.name=nakama', 'commit', '-qm', 'two builders');
    git(f.root, 'branch', '-M', 'main');
    const a = `${f.root}-a`;
    const b = `${f.root}-b`;
    git(f.root, 'worktree', 'add', '-q', '-b', 'v1-cv07-a', a);
    git(f.root, 'worktree', 'add', '-q', '-b', 'v1-cv07-b', b);
    return { ...f, a: realpathSync(a), b: realpathSync(b) };
  }
  function runAt(f, cwd, argv) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
    return spawnSync('node', [DISPATCH, ...argv], {
      encoding: 'utf8', cwd,
      env: { ...env, DISPATCH_REPO_ROOT: cwd, DISPATCH_HERDR: f.bin, HERDR_LOG: f.log },
    });
  }
  function buildOn(f, cwd, model, provider) {
    const start = runAt(f, cwd, ['shipwright', '40', '--workspace', 'w1', '--caller', 'navigator', '--model', model]);
    assert.equal(start.status, 0, start.stderr);
    const close = runAt(f, cwd, ['--log-result', '40', 'shipwright', 'DONE shipwright x: shipped', '--caller', 'navigator', '--keep-pane']);
    assert.equal(close.status, 0, close.stderr);
    const closed = logEntries(f).filter((e) => e.callee === 'shipwright' && e.result && !/^headless:/.test(e.result)).at(-1);
    assert.equal(closed.model, model);
    assert.equal(closed.provider, provider);
    return closed;
  }

  it('a start line records the checked-out branch of --cwd, and the result line copies it', () => {
    const f = cookOff();
    const closed = buildOn(f, f.a, 'build-1', 'maker-a');
    assert.equal(closed.branch, 'v1-cv07-a');
    const start = logEntries(f).find((e) => e.callee === 'shipwright' && e.result === null);
    assert.equal(start.branch, 'v1-cv07-a');
  });

  it('with two builds of one ticket on two branches, a reviewer on branch A\'s model is quiet for B and warns for A', () => {
    const f = cookOff();
    buildOn(f, f.a, 'build-1', 'maker-a');
    buildOn(f, f.b, 'rev-other', 'maker-b');
    const forB = runAt(f, f.b, ['swordsman', '40', '--workspace', 'w1', '--caller', 'navigator', '--model', 'build-1', '--dry-run']);
    assert.equal(forB.status, 0, forB.stderr);
    assert.doesNotMatch(forB.stderr, /same model/);
    const forA = runAt(f, f.a, ['swordsman', '40', '--workspace', 'w1', '--caller', 'navigator', '--model', 'build-1', '--dry-run']);
    assert.equal(forA.status, 0);
    assert.match(forA.stderr, /warning: .*build-1.*same model/);
  });

  it('a same-provider reviewer still warns, scoped to the branch under review', () => {
    const f = cookOff();
    buildOn(f, f.a, 'build-1', 'maker-a');
    buildOn(f, f.b, 'rev-other', 'maker-b');
    const onA = runAt(f, f.a, ['swordsman', '40', '--workspace', 'w1', '--caller', 'navigator', '--model', 'rev-same-provider', '--dry-run']);
    assert.equal(onA.status, 0, onA.stderr);
    assert.match(onA.stderr, /Consider --row 3.*rev-other/);
    const onB = runAt(f, f.b, ['swordsman', '40', '--workspace', 'w1', '--caller', 'navigator', '--model', 'rev-same-provider', '--dry-run']);
    assert.equal(onB.status, 0, onB.stderr);
    assert.doesNotMatch(onB.stderr, /Consider --row 3.*rev-other/);
  });

  it('a start in a worktree on no branch records none, so the build still counts against every branch', () => {
    const f = cookOff();
    const detached = `${f.root}-detached`;
    git(f.root, 'worktree', 'add', '-q', '--detach', detached);
    const closed = buildOn(f, detached, 'build-1', 'maker-a');
    assert.equal(closed.branch, undefined);
    const start = logEntries(f).find((e) => e.callee === 'shipwright' && e.result === null);
    assert.equal(start.branch, undefined);
    const onB = runAt(f, f.b, ['swordsman', '40', '--workspace', 'w1', '--caller', 'navigator', '--model', 'build-1', '--dry-run']);
    assert.equal(onB.status, 0);
    assert.match(onB.stderr, /warning: .*build-1.*same model/);
  });

  it('a start with --cwd on the main checkout (. or its path) records no branch', () => {
    for (const cwdArg of ['.', null]) {
      const f = cookOff();
      const start = runAt(f, f.root, ['sniper', '40', '--workspace', 'w1', '--caller', 'navigator', '--cwd', cwdArg ?? f.root]);
      assert.equal(start.status, 0, start.stderr);
      assert.equal(logEntries(f).find((e) => e.callee === 'sniper' && e.result === null).branch, undefined);
    }
  });

  it('a start from the main checkout with --cwd on a worktree records that worktree\'s branch', () => {
    const f = cookOff();
    const start = runAt(f, f.root, ['shipwright', '40', '--workspace', 'w1', '--caller', 'navigator', '--model', 'build-1', '--cwd', f.a]);
    assert.equal(start.status, 0, start.stderr);
    assert.equal(logEntries(f).find((e) => e.callee === 'shipwright' && e.result === null).branch, 'v1-cv07-a');
  });

  it('a mapped row without a usable ssh destination never falls back to the local branch', () => {
    const f = cookOff();
    writeFileSync(join(f.root, '.git', 'machine-overlay.json'), JSON.stringify({ lanes: { 'far-lane': { machine: 'box-a' } } }));
    const mapped = { ...staffing.roles.shipwright[0], model: 'build-1', provider: 'maker-a', lane: 'far-lane' };
    const sf = JSON.parse(readFileSync(join(f.root, 'docs/agents/staffing.json'), 'utf8'));
    sf.roles.shipwright = [mapped];
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(sf));
    writeFileSync(f.bin, [
      '#!/usr/bin/env node',
      "import { appendFileSync, readFileSync } from 'node:fs';",
      "appendFileSync(process.env.HERDR_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
      "const a = process.argv.slice(2);",
      "const step = (a[0] === '--machine' ? a.slice(2) : a).slice(0, 2).join(' ');",
      `if (step === 'machine list') process.stdout.write(${JSON.stringify(readFileSync(join(REPO_ROOT, 'test', 'fixtures', 'machine-list.tsv'), 'utf8'))});`,
      "else if (step === 'pane list') console.log(JSON.stringify({ result: { panes: [] } }));",
      "else console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));",
      '',
    ].join('\n'));
    const start = runAt(f, f.root, ['shipwright', '40', '--workspace', 'w1', '--caller', 'navigator', '--cwd', f.a]);
    assert.notEqual(start.status, 0);
    assert.match(start.stderr, /no usable ssh destination/);
    assert.match(start.stderr, /could not read the target branch/);
    const line = logEntries(f).find((e) => e.callee === 'shipwright' && e.result === null);
    assert.equal(line, undefined);
  });

  it('a build call with no recorded branch still counts against every branch of its ticket', () => {
    const f = cookOff();
    addBuild(f);
    const onA = runAt(f, f.a, ['swordsman', '40', '--workspace', 'w1', '--caller', 'navigator', '--dry-run']);
    const onB = runAt(f, f.b, ['swordsman', '40', '--workspace', 'w1', '--caller', 'navigator', '--dry-run']);
    assert.equal(onA.status, 0);
    assert.equal(onB.status, 0);
    assert.match(onA.stderr, /warning: .*build-1.*same model/);
    assert.match(onB.stderr, /warning: .*build-1.*same model/);
  });
});
