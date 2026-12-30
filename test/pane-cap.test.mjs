import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MAX_DEPTH, MAX_PANES, decidePaneCap } from '../kit/scripts/dispatch-core.mjs';
import { parseLog, openCalls, openCallsFor, buildLine, parseLine } from '../kit/scripts/call-log.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');

// Pure module: the caps are each one number in one place, and the pane cap
// decision is a pure function with no filesystem or process behind it.
describe('pane cap (pure)', () => {
  it('the pane cap is one number, set beside the depth cap', () => {
    assert.equal(MAX_PANES, 8);
    assert.equal(MAX_DEPTH, 2);
    const src = readFileSync(join(KIT, 'scripts', 'dispatch-core.mjs'), 'utf8');
    const declarations = src.match(/export const MAX_(?:DEPTH|PANES)\s*=/g) ?? [];
    assert.equal(declarations.length, 2);
    assert.ok(/export const MAX_PANES = \d+;/.test(src));
  });

  it('a ticket with room below the cap is allowed', () => {
    assert.equal(decidePaneCap({ open: [] }).ok, true);
    assert.equal(decidePaneCap({ open: [openEntry('a')] }).ok, true);
    assert.equal(decidePaneCap({ open: [openEntry('a'), openEntry('b')] }).ok, true);
  });

  it('the ninth open pane on a ticket is refused, naming the cap, the holders and the next step', () => {
    const open = [
      { ...openEntry('a'), caller: 'navigator', callee: 'sniper', name: 'alpha' },
      { ...openEntry('b'), caller: 'captain', callee: 'sniper', name: 'beta' },
      { ...openEntry('c'), caller: 'navigator', callee: 'shipwright', name: 'gamma' },
      ...['d', 'e', 'f', 'g', 'h'].map(openEntry),
    ];
    assert.equal(decidePaneCap({ open: open.slice(1) }).ok, true, 'the eighth pane is allowed');
    const decision = decidePaneCap({ open });
    assert.equal(decision.ok, false);
    assert.equal(decision.cap, MAX_PANES);
    const msg = decision.problems.join(' ');
    assert.match(msg, /cap of 8/);
    assert.match(msg, /sniper called by navigator \(pane alpha\)/);
    assert.match(msg, /sniper called by captain \(pane beta\)/);
    assert.match(msg, /shipwright called by navigator \(pane gamma\)/);
    assert.match(msg, /--log-result/);
    assert.match(msg, /done line/);
  });

  it('a holder with no recorded name is still named by callee and caller', () => {
    const decision = decidePaneCap({ open: Array.from({ length: MAX_PANES }, (_, i) => openEntry(`h${i}`)) });
    assert.equal(decision.ok, false);
    assert.match(decision.problems.join(' '), /sniper called by captain/);
  });

  it('the cap setting can be overridden for a decision', () => {
    const open = [openEntry('a'), openEntry('b')];
    assert.equal(decidePaneCap({ open, cap: 2 }).ok, false);
    assert.equal(decidePaneCap({ open, cap: 2 }).cap, 2);
    assert.equal(decidePaneCap({ open, cap: 5 }).ok, true);
    // The refusal names the cap that was set, not the default.
    assert.match(decidePaneCap({ open, cap: 2 }).problems.join(' '), /cap of 2/);
    // The next step names the holder's caller, so the result can be logged back.
    const capped = decidePaneCap({ open: [openEntry('a')], cap: 1 });
    assert.match(capped.problems.join(' '), /--caller/);
  });

  it('the pane name round-trips through buildLine and parseLine', () => {
    const entry = { id: 'ab12', time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: null, name: 'alpha' };
    assert.deepEqual(parseLine(buildLine(entry)), { ...entry, result: null });
    // A line with no name parses back with no name field at all.
    const { name: _dropped, ...bare } = entry;
    assert.deepEqual(parseLine(buildLine(bare)), { ...bare, result: null });
    assert.equal(parseLine(buildLine(bare)).name, undefined);
    // A name that is not a string is not a usable call-log line.
    assert.equal(parseLine(buildLine({ ...entry, name: 42 })), null);
  });
});

describe('open calls per ticket (pure)', () => {
  it('counts only the open calls on one ticket, matched by number', () => {
    const entries = [
      start('a', { ticket: 'docs/plans/f/issues/27-x.md', callee: 'sniper' }),
      start('b', { ticket: '27', callee: 'sniper', caller: 'navigator' }),
      start('c', { ticket: '28', callee: 'sniper' }),
      { ...start('d', { ticket: '27', callee: 'shipwright' }), result: 'DONE shipwright ticket-27: done', time: 't2' },
    ];
    assert.deepEqual(openCallsFor(entries, '27').map((e) => e.id), ['a', 'b']);
    assert.deepEqual(openCallsFor(entries, '28-other.md').map((e) => e.id), ['c']);
    assert.deepEqual(openCallsFor(entries, '29'), []);
    assert.deepEqual(openCallsFor([], '27'), []);
    // The same open calls the whole log holds, for cross-checks: three start, one is closed.
    assert.equal(openCalls(entries).length, 3);
  });
});

function openEntry(id) {
  return { id, time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: null, result: null };
}

function start(id, extra = {}) {
  return { id, time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: null, result: null, ...extra };
}

// Seam: the same fixture repo and stand-in herdr command the dispatch tests use,
// plus a log of every herdr call so a refusal can be shown to call no herdr.
const staffing = {
  roles: {
    navigator: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'trusted', when: 'x' }],
    sniper: [{ harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' }],
    swordsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', reviews: ['stubco'], when: 'x' }],
    shipwright: [{ harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' }],
    cook: [{ harness: 'claude-code', model: 'haiku', provider: 'anthropic', rung: 'supervised', when: 'x' }],
    doctor: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'standard', when: 'x' }],
    archaeologist: [{ harness: 'missing-harness', model: 'm', provider: 'anthropic', rung: 'trial', when: 'x' }],
    helmsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x' }],
    musician: [{ harness: 'claude-code', model: 'haiku', provider: 'anthropic', rung: 'supervised', when: 'x' }],
  },
  calls: {
    navigator: ['helmsman', 'shipwright', 'sniper'],
    helmsman: ['shipwright', 'sniper'],
    shipwright: ['sniper', 'doctor'],
    sniper: ['doctor'],
    archaeologist: ['archaeologist'],
  },
};

const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'] };

function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

function fixture() {
  const root = makeTempRoot('nakama-panecap-');
  git(root, 'init', '-q');
  mkdirSync(join(root, 'docs/agents/adapters/claude-code'), { recursive: true });
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/claude-code/adapter.json'), JSON.stringify({ harness: 'claude-code', name: 'Claude Code', subagents: true, start: { command: 'claude', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.claude/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['anthropic'] }));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  writeFileSync(join(root, 'docs/plans/feat/issues/28-other.md'), '# 28\n');
  const ident = ['-c', 'user.email=nakama@example.com', '-c', 'user.name=nakama'];
  git(root, ...ident, 'add', '-A');
  git(root, ...ident, 'commit', '-qm', 'fixture');
  const bin = join(root, '..', `${root.split('/').pop()}-herdr.mjs`);
  writeFileSync(bin, [
    '#!/usr/bin/env node',
    "import { appendFileSync } from 'node:fs';",
    "appendFileSync(process.env.HERDR_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
    "console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));",
    '',
  ].join('\n'));
  chmodSync(bin, 0o755);
  return { root, bin, log: join(root, 'herdr.log') };
}

function run(f, argv, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, HERDR_LOG: f.log, ...extraEnv },
  });
}

const logFile = (f) => join(f.root, '.git/calls.jsonl');
// The started mark is one more line on a call's id, not a second call: these tests count calls.
const logEntries = (f) => (existsSync(logFile(f)) ? parseLog(readFileSync(logFile(f), 'utf8')).filter((e) => !(e.result === null && e.started != null)) : []);
const herdrCalls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').length : 0);

const EIGHT = ['alpha', 'beta', 'gamma', 'p4', 'p5', 'p6', 'p7', 'p8'];
// Fill the log with open calls directly: starting each one through dispatch would only repeat the first test.
function fill(f, names) {
  const lines = names.map((name) => buildLine({ id: `id-${name}`, time: '2026-12-22T00:00:00Z', caller: 'navigator', callee: 'sniper', ticket: '27', depth: 0, name }));
  writeFileSync(logFile(f), `${lines.join('\n')}\n`);
}

describe('dispatch refuses a ninth pane on a ticket', () => {
  it('eight allowed calls start; the ninth is refused naming the cap and the pane holders', () => {
    const f = fixture();
    for (const name of EIGHT) {
      const r = run(f, ['sniper', '27', '--workspace', 'w1', '--name', name, '--caller', 'navigator']);
      assert.equal(r.status, 0, r.stderr);
    }
    const before = herdrCalls(f);
    assert.equal(openCalls(logEntries(f)).length, 8);
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--name', 'delta', '--caller', 'navigator']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /cap of 8/);
    assert.match(r.stderr, /sniper called by navigator \(pane alpha\)/);
    assert.match(r.stderr, /sniper called by navigator \(pane beta\)/);
    assert.match(r.stderr, /sniper called by navigator \(pane gamma\)/);
    assert.match(r.stderr, /--log-result/);
    assert.match(r.stderr, /done line/);
    // The refusal names the cap before any herdr command runs.
    assert.equal(herdrCalls(f), before);
    // And the refusal is logged as a refused line, not an open pane.
    const entries = logEntries(f);
    assert.equal(entries.length, 9);
    assert.match(entries[8].result, /^refused: /);
    assert.deepEqual(openCalls(entries).map((e) => e.name), EIGHT);
  });

  it('logging a result for one of them lets a ninth call start', () => {
    const f = fixture();
    fill(f, EIGHT);
    const logged = run(f, ['--log-result', '27', 'sniper', 'DONE sniper alpha: shipped', '--caller', 'navigator']);
    assert.equal(logged.status, 0, logged.stderr);
    assert.equal(openCalls(logEntries(f)).length, 7);
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--name', 'delta', '--caller', 'navigator']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(openCalls(logEntries(f)).length, 8);
  });

  it('panes on a different ticket do not count toward the cap', () => {
    const f = fixture();
    fill(f, EIGHT);
    const r = run(f, ['sniper', '28', '--workspace', 'w1', '--caller', 'navigator']);
    assert.equal(r.status, 0, r.stderr);
  });

  it('a call with no result line counts as open, however many callers started it', () => {
    const f = fixture();
    fill(f, EIGHT.slice(3));
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1', '--name', 'alpha', '--caller', 'navigator']).status, 0);
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1', '--name', 'beta']).status, 0);
    // A builder never starts in the main checkout.
    git(f.root, 'worktree', 'add', '-q', '--detach', `${f.root}-linked`);
    assert.equal(run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', `${f.root}-linked`, '--name', 'gamma', '--caller', 'navigator']).status, 0);
    assert.deepEqual(openCalls(logEntries(f)).map((e) => e.name), [...EIGHT.slice(3), 'alpha', 'beta', 'gamma']);
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--name', 'delta', '--caller', 'navigator']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /cap of 8/);
  });

  it('--dry-run with the cap reached refuses and writes nothing', () => {
    const f = fixture();
    fill(f, EIGHT);
    const before = readFileSync(logFile(f), 'utf8');
    const herdrBefore = herdrCalls(f);
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--name', 'delta', '--dry-run']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /cap of 8/);
    assert.equal(readFileSync(logFile(f), 'utf8'), before);
    assert.equal(herdrCalls(f), herdrBefore);
  });
});