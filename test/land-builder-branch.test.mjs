import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { rmSync, writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parseLog } from '../kit/scripts/call-log.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit', 'scripts');
const DISPATCH = join(KIT, 'dispatch.mjs');
const LAND = join(KIT, 'land.mjs');

const staffing = {
  roles: {
    navigator: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'trusted', when: 'x' }],
    helmsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x' }],
    shipwright: [
      { harness: 'stub-harness', model: 'model-a', provider: 'maker-a', rung: 'trial', when: 'x' },
      { harness: 'stub-harness', model: 'model-b', provider: 'maker-b', rung: 'trial', when: 'x' },
      { harness: 'stub-harness', model: 'model-c', provider: 'maker-c', rung: 'trial', when: 'x' },
    ],
    sniper: [{ harness: 'stub-harness', model: 'model-a', provider: 'maker-a', rung: 'trial', when: 'x' }],
    swordsman: [
      { harness: 'stub-harness', model: 'model-a', provider: 'maker-a', rung: 'standard', reviews: ['maker-b', 'maker-c'], when: 'x' },
      { harness: 'stub-harness', model: 'model-b', provider: 'maker-b', rung: 'standard', reviews: ['maker-a', 'maker-c'], when: 'x' },
      { harness: 'stub-harness', model: 'model-c', provider: 'maker-c', rung: 'standard', reviews: ['maker-a', 'maker-b'], when: 'x' },
      { harness: 'stub-harness', model: 'rev-same-a', provider: 'maker-a', rung: 'standard', reviews: ['maker-b', 'maker-c'], when: 'x' },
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
const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['maker-a', 'maker-b', 'maker-c'] };

function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
}
function sh(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
}

function fixture() {
  const base = makeTempRoot('nakama-branch-');
  const bare = join(base, 'remote.git');
  const work = join(base, 'work');
  sh(base, 'init', '-q', '--bare', bare);
  sh(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  sh(base, 'clone', '-q', bare, work);
  sh(work, 'config', 'user.name', 'Test');
  sh(work, 'config', 'user.email', 'test@example.com');
  sh(work, 'checkout', '-q', '-B', 'main');
  writeFileSync(join(work, 'a.txt'), 'a\n');
  writeFileSync(join(work, '.nakama.conf'), 'check_command=true\nmain_branch=main\n');
  mkdirSync(join(work, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(work, 'docs/agents/adapters/claude-code'), { recursive: true });
  mkdirSync(join(work, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(work, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(work, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(work, 'docs/agents/adapters/claude-code/adapter.json'), JSON.stringify({ harness: 'claude-code', name: 'Claude Code', subagents: true, start: { command: 'claude', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.claude/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['anthropic'] }));
  writeFileSync(join(work, 'docs/plans/feat/issues/60-thing.md'), '# 60\n');
  sh(work, 'add', '.');
  sh(work, 'commit', '-q', '-m', 'base');
  sh(work, 'push', '-q', 'origin', 'main');
  const bin = join(base, 'herdr.mjs');
  writeFileSync(bin, [
    '#!/usr/bin/env node',
    "import { appendFileSync } from 'node:fs';",
    "appendFileSync(process.env.HERDR_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
    "console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));",
    '',
  ].join('\n'));
  chmodSync(bin, 0o755);
  return { base, bare, work: realpathSync(work), bin, log: join(base, 'herdr.log'), cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

function addSide(f, branch, file) {
  const wt = join(f.base, branch);
  sh(f.work, 'worktree', 'add', '-q', '-b', branch, wt);
  writeFileSync(join(wt, file), `${file}\n`);
  sh(wt, 'add', file);
  sh(wt, 'commit', '-q', '-m', `add ${file}`);
  return realpathSync(wt);
}

function dispatch(cwd, f, argv) {
  return spawnSync(process.execPath, [DISPATCH, ...argv], {
    encoding: 'utf8', cwd,
    env: { ...cleanEnv(), DISPATCH_REPO_ROOT: cwd, DISPATCH_HERDR: f.bin, HERDR_LOG: f.log },
  });
}
function land(f, ...args) {
  return spawnSync(process.execPath, [LAND, ...args], {
    cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work },
  });
}
const logFile = (f) => join(f.work, '.git/calls.jsonl');
const logEntries = (f) => (existsSync(logFile(f)) ? parseLog(readFileSync(logFile(f), 'utf8')) : []);

function buildOn(f, cwd, model) {
  const start = dispatch(cwd, f, ['shipwright', '60', '--workspace', 'w1', '--caller', 'navigator', '--model', model]);
  assert.equal(start.status, 0, start.stderr);
  const close = dispatch(cwd, f, ['--log-result', '60', 'shipwright', 'DONE shipwright x: shipped', '--caller', 'navigator', '--keep-pane']);
  assert.equal(close.status, 0, close.stderr);
}

function reviewOn(f, cwd, branch, model) {
  const start = dispatch(cwd, f, ['swordsman', '60', '--workspace', 'w1', '--caller', 'navigator', '--model', model]);
  assert.equal(start.status, 0, start.stderr);
  const head = sh(f.work, 'rev-parse', '--short', branch);
  const close = dispatch(cwd, f, ['--log-result', '60', 'swordsman', `DONE swordsman ticket-60: PASS ${head}`, '--caller', 'navigator', '--keep-pane']);
  assert.equal(close.status, 0, close.stderr);
}

describe('same-model review rule scopes builders by branch', () => {
  it('dispatch and land: a reviewer on branch A\'s model is quiet for B and warns for A', () => {
    const f = fixture();
    try {
      const a = addSide(f, 't60-a', 'a-side.txt');
      const b = addSide(f, 't60-b', 'b-side.txt');
      buildOn(f, a, 'model-a');
      buildOn(f, b, 'model-b');
      const forB = dispatch(b, f, ['swordsman', '60', '--workspace', 'w1', '--caller', 'navigator', '--model', 'model-a', '--dry-run']);
      assert.equal(forB.status, 0, forB.stderr);
      const forA = dispatch(a, f, ['swordsman', '60', '--workspace', 'w1', '--caller', 'navigator', '--model', 'model-a', '--dry-run']);
      assert.equal(forA.status, 0, forA.stderr);
      assert.doesNotMatch(forB.stderr, /same model/);
      assert.match(forA.stderr, /model-a.*same model.*model-b/);
      reviewOn(f, b, 't60-b', 'model-a');
      const landed = land(f, 't60-b');
      assert.equal(landed.status, 0, landed.stderr);
    } finally { f.cleanup(); }
  });

  it('land warns only for a match on the branch being landed', () => {
    const f = fixture();
    try {
      const a = addSide(f, 't60-a', 'a-side.txt');
      const b = addSide(f, 't60-b', 'b-side.txt');
      buildOn(f, a, 'model-a');
      buildOn(f, b, 'model-b');
      reviewOn(f, b, 't60-b', 'model-a');
      const ok = land(f, 't60-b');
      assert.equal(ok.status, 0, ok.stderr);
      assert.doesNotMatch(ok.stderr, /same model/);
    } finally { f.cleanup(); }

    const g = fixture();
    try {
      const a = addSide(g, 't60-a', 'a-side.txt');
      const b = addSide(g, 't60-b', 'b-side.txt');
      buildOn(g, a, 'model-a');
      buildOn(g, b, 'model-b');
      reviewOn(g, b, 't60-b', 'model-b');
      const landed = land(g, 't60-b');
      assert.equal(landed.status, 0, landed.stderr);
      assert.match(landed.stderr, /model-b.*same model.*model-a/);
    } finally { g.cleanup(); }
  });

  it('a build call with no recorded branch still counts against every branch of its ticket', () => {
    const f = fixture();
    try {
      addSide(f, 't60-a', 'a-side.txt');
      const b = addSide(f, 't60-b', 'b-side.txt');
      writeFileSync(logFile(f), `${JSON.stringify({ id: 'old', time: 't', caller: 'navigator', callee: 'shipwright', ticket: '60', depth: 0, turns: null, result: 'DONE shipwright x: shipped', model: 'model-a', provider: 'maker-a' })}\n`);
      reviewOn(f, b, 't60-b', 'model-a');
      const landed = land(f, 't60-b');
      assert.equal(landed.status, 0, landed.stderr);
      assert.match(landed.stderr, /model-a.*same model.*model-b/);
    } finally { f.cleanup(); }
  });

  it('a same-provider reviewer still warns, scoped the same way', () => {
    const f = fixture();
    try {
      const a = addSide(f, 't60-a', 'a-side.txt');
      const b = addSide(f, 't60-b', 'b-side.txt');
      buildOn(f, a, 'model-a');
      buildOn(f, b, 'model-b');
      const onA = dispatch(a, f, ['swordsman', '60', '--workspace', 'w1', '--caller', 'navigator', '--model', 'rev-same-a', '--dry-run']);
      assert.equal(onA.status, 0, onA.stderr);
      assert.match(onA.stderr, /Consider --row 2.*model-b/);
      const onB = dispatch(b, f, ['swordsman', '60', '--workspace', 'w1', '--caller', 'navigator', '--model', 'rev-same-a', '--dry-run']);
      assert.equal(onB.status, 0, onB.stderr);
      assert.doesNotMatch(onB.stderr, /Consider --row 2.*model-b/);
      reviewOn(f, b, 't60-b', 'rev-same-a');
      const landed = land(f, 't60-b');
      assert.equal(landed.status, 0, landed.stderr);
      assert.doesNotMatch(landed.stderr, /Consider --row/);
    } finally { f.cleanup(); }
  });

  it('best-of-N: all three branches allow both reviewers and warn only for their own builder', () => {
    const f = fixture();
    try {
      const sides = [
        ['t60-a', 'model-a', 'model-b'],
        ['t60-b', 'model-b', 'model-c'],
        ['t60-c', 'model-c', 'model-a'],
      ];
      const trees = {};
      for (const [branch, builder] of sides) {
        trees[branch] = addSide(f, branch, `${branch}.txt`);
        buildOn(f, trees[branch], builder);
      }
      for (const [branch, builder, reviewer] of sides) {
        const ok = dispatch(trees[branch], f, ['swordsman', '60', '--workspace', 'w1', '--caller', 'navigator', '--model', reviewer, '--dry-run']);
        assert.equal(ok.status, 0, `${branch} reviewed by ${reviewer}: ${ok.stderr}`);
        assert.doesNotMatch(ok.stderr, /Consider --row/);
        const same = dispatch(trees[branch], f, ['swordsman', '60', '--workspace', 'w1', '--caller', 'navigator', '--model', builder, '--dry-run']);
        assert.equal(same.status, 0, `${branch} reviewed by its builder ${builder}: ${same.stderr}`);
        assert.match(same.stderr, new RegExp(`reviewer ${builder} .*same model.*Consider --row`));
      }
      reviewOn(f, trees['t60-a'], 't60-a', 'model-b');
      const landed = land(f, 't60-a');
      assert.equal(landed.status, 0, landed.stderr);
      assert.doesNotMatch(landed.stderr, /Consider --row/);
    } finally { f.cleanup(); }
  });
});
