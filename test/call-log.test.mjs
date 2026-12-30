import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync, appendFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  buildLine, parseLine, parseLog, openCalls, chooseCall, signerOf, resultLine, singleLine, newCallId, countStarts, openCallsFor,
} from '../kit/scripts/call-log.mjs';
import { parseDispatchArgs, validateDispatchArgs, buildPrompt } from '../kit/scripts/dispatch-core.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');

const claude = JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8'));
const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'] };

const staffing = {
  roles: {
    navigator: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'trusted', when: 'x' }],
    sniper: [
      { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' },
      { harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x' },
    ],
    swordsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', reviews: ['stubco'], when: 'x' },
      { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', reviews: ['anthropic'], when: 'x' }],
    cook: [{ harness: 'claude-code', model: 'haiku', provider: 'anthropic', rung: 'supervised', when: 'x' }],
    doctor: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'standard', when: 'x' }],
    archaeologist: [{ harness: 'missing-harness', model: 'm', provider: 'anthropic', rung: 'trial', when: 'x' }],
    helmsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x' }],
    shipwright: [{ harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' }],
    musician: [{ harness: 'claude-code', model: 'haiku', provider: 'anthropic', rung: 'supervised', when: 'x' }],
  },
  calls: {
    navigator: ['helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'],
    helmsman: ['shipwright', 'sniper'],
    shipwright: ['sniper', 'doctor'],
    sniper: ['doctor'],
    archaeologist: ['archaeologist'],
  },
};

// Pure module: build and parse lines, find open calls.
describe('call-log (pure)', () => {
  it('keeps a per-call machine separate from the local host through the result', () => {
    const start = parseLine(buildLine({ id: 'a', time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, host: 'here', machine: 'box-b' }));
    const result = resultLine(start, 'DONE sniper ticket-27: ok');
    assert.equal(result.machine, 'box-b');
    assert.equal(result.host, 'here');
  });
  it('builds a line and parses it back', () => {
    const entry = { id: 'ab12', time: '2026-12-14T09:00:00.000Z', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: 12 };
    const text = buildLine(entry);
    assert.deepEqual(parseLine(text), { ...entry, turns: 12, result: null });
    assert.deepEqual(parseLine(buildLine({ ...entry, result: 'DONE sniper ticket-27: shipped' })).result, 'DONE sniper ticket-27: shipped');
    assert.deepEqual(parseLine(buildLine(entry)).turns, 12);
  });

  it('refuses to parse lines that are not call-log lines', () => {
    assert.equal(parseLine('not json'), null);
    assert.equal(parseLine('[1,2]'), null);
    assert.equal(parseLine('{}'), null);
    assert.equal(parseLine(JSON.stringify({ id: 'x', time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 'zero', turns: null, result: null })), null);
    assert.equal(parseLine(JSON.stringify({ id: 'x', time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: null, result: 5 })), null);
  });

  it('parses a whole log and skips broken lines', () => {
    const good = buildLine({ id: 'a', time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: null });
    const entries = parseLog(`${good}\nbroken\n\n`);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, 'a');
    assert.deepEqual(parseLog(''), []);
    assert.deepEqual(parseLog(null), []);
  });

  it('a start line with no result line is open; a result line closes it', () => {
    const start = { id: 'a', time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: null, result: null };
    const entries = [start];
    assert.deepEqual(openCalls(entries).map((e) => e.id), ['a']);
    const closed = [start, resultLine(start, 'DONE sniper ticket-27: shipped', 't2')];
    assert.deepEqual(openCalls(closed), []);
    assert.equal(resultLine(start, 'x', 't2').id, 'a');
    assert.equal(resultLine(start, 'x', 't2').time, 't2');
    assert.equal(resultLine(start, 'x', 't2').callee, 'sniper');
  });

  it('a refused or failed single line is not open', () => {
    const refused = singleLine({ callee: 'swordsman', ticket: '27', result: 'refused: captain may not call swordsman' });
    assert.deepEqual(openCalls([refused]), []);
    assert.ok(newCallId() !== newCallId());
    assert.ok(typeof refused.time === 'string' && refused.time.length > 0);
  });

  it('finds the open call by ticket and callee, matching a number to a path', () => {
    const start = { id: 'a', time: 't', caller: 'captain', callee: 'sniper', ticket: 'docs/plans/f/issues/27-x.md', depth: 0, turns: null, result: null };
    const other = { id: 'b', time: 't2', caller: 'captain', callee: 'sniper', ticket: '28', depth: 0, turns: null, result: null };
    const entries = [start, other];
    assert.equal(chooseCall(entries, { ticket: '27', callee: 'sniper' }).call.id, 'a');
    assert.equal(chooseCall(entries, { ticket: '28', callee: 'sniper' }).call.id, 'b');
    assert.deepEqual(chooseCall(entries, { ticket: '27', callee: 'doctor' }), { call: null });
    assert.deepEqual(chooseCall(entries, { ticket: '99', callee: 'sniper' }), { call: null });
    assert.equal(chooseCall(entries, { ticket: '27-x.md', callee: 'sniper' }).call.id, 'a');
  });

  it('matches the caller too when a caller is given', () => {
    const nav = { id: 'a', time: 't', caller: 'navigator', callee: 'sniper', ticket: '27', depth: 0, turns: null, result: null };
    assert.equal(chooseCall([nav], { ticket: '27', callee: 'sniper', caller: 'navigator' }).call.id, 'a');
    assert.match(chooseCall([nav], { ticket: '27', callee: 'sniper', caller: 'shipwright' }).refusal, /--caller navigator/);
    // No caller given: the lookup defaults to captain, the same way a start line does.
    assert.match(chooseCall([nav], { ticket: '27', callee: 'sniper' }).refusal, /--caller navigator/);
    const cap = { ...nav, id: 'b', caller: 'captain' };
    assert.equal(chooseCall([cap], { ticket: '27', callee: 'sniper' }).call.id, 'b');
  });
});

describe('dispatch --log-result args', () => {
  it('parses the mode and keeps the done line as one positional', () => {
    const a = parseDispatchArgs(['--log-result', '27', 'sniper', 'DONE sniper ticket-27: shipped']);
    assert.equal(a.logResult, true);
    assert.deepEqual(a.positional, ['27', 'sniper', 'DONE sniper ticket-27: shipped']);
    assert.deepEqual(validateDispatchArgs(a), []);
  });
  it('validates the mode: needs ticket, callee and done line, and a known callee', () => {
    assert.match(validateDispatchArgs(parseDispatchArgs(['--log-result']))[0], /needs/);
    assert.match(validateDispatchArgs(parseDispatchArgs(['--log-result', '27']))[0], /callee/);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['--log-result', '27', 'wizard', 'x'])).some((e) => /unknown callee wizard/.test(e)));
    assert.match(validateDispatchArgs(parseDispatchArgs(['--log-result', '27', 'sniper']))[0], /done line/);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['--log-result', '27', 'sniper', '', '--dry-run'])).some((e) => /done line/.test(e) && /quotes/.test(e)));
    assert.ok(validateDispatchArgs(parseDispatchArgs(['--log-result', '27', 'sniper', 'x', 'extra'])).some((e) => /unknown argument/));
  });
});

// Seam: the same fixture repo and stand-in herdr command the dispatch tests use.
function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

function fixture() {
  const root = makeTempRoot('nakama-calllog-');
  git(root, 'init', '-q');
  mkdirSync(join(root, 'docs/agents/adapters/claude-code'), { recursive: true });
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/claude-code/adapter.json'), JSON.stringify(claude));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  // Commit the fixture so "git status is clean after a call" means something.
  const ident = ['-c', 'user.email=nakama@example.com', '-c', 'user.name=nakama'];
  git(root, ...ident, 'add', '-A');
  git(root, ...ident, 'commit', '-qm', 'fixture');
  const bin = join(root, '..', `${root.split('/').pop()}-herdr.mjs`);
  writeFileSync(bin, `#!/usr/bin/env node\nconsole.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));\n`);
  chmodSync(bin, 0o755);
  return { root, bin };
}

// A builder never starts in the main checkout, so a shipwright start names a linked worktree.
function linkedWorktree(f) {
  git(f.root, 'worktree', 'add', '-q', '--detach', `${f.root}-linked`);
  return `${f.root}-linked`;
}

function run(f, argv, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_TRUST_WAIT_MS: '100', ...extraEnv },
  });
}

const logFile = (f) => join(f.root, '.git/calls.jsonl');
// The started mark is one more line on a call's id, not a second call: these tests count calls.
const logEntries = (f) => (existsSync(logFile(f)) ? parseLog(readFileSync(logFile(f), 'utf8')).filter((e) => !(e.result === null && e.started != null)) : []);

describe('dispatch writes the call log', () => {
  it('an allowed call writes exactly one line with every field', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--caller', 'shipwright', '--depth', '0', '--turns', '12']);
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.equal(entries.length, 1);
    const e = entries[0];
    assert.equal(e.caller, 'shipwright');
    assert.equal(e.callee, 'sniper');
    assert.equal(e.ticket, 'docs/plans/feat/issues/27-thing.md');
    assert.equal(e.depth, 0);
    assert.equal(e.turns, 12);
    assert.equal(e.result, null);
    assert.ok(typeof e.id === 'string' && e.id.length > 0);
    assert.ok(typeof e.time === 'string' && e.time.length > 0);
    assert.equal(openCalls(entries).length, 1);
  });

  it('a refused call writes one line saying it was refused and why', () => {
    const f = fixture();
    const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--caller', 'shipwright']);
    assert.notEqual(r.status, 0);
    const entries = logEntries(f);
    assert.equal(entries.length, 1);
    assert.match(entries[0].result, /^refused: /);
    assert.match(entries[0].result, /shipwright may not call swordsman/);
    assert.deepEqual(openCalls(entries), []);
  });

  it('a call that fails to start writes one line', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--workspace/);
    const entries = logEntries(f);
    assert.equal(entries.length, 1);
    assert.match(entries[0].result, /^failed: /);
    assert.match(entries[0].result, /--workspace/);
    assert.deepEqual(openCalls(entries), []);
  });

  it('with no --caller or --depth the line says captain at depth 0', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    const [e] = logEntries(f);
    assert.equal(e.caller, 'captain');
    assert.equal(e.depth, 0);
    assert.equal(e.turns, null);
  });

  it('--dry-run writes no log line', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(logEntries(f), []);
  });

  it('the log sits in the git directory and git status stays clean after a call', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(logFile(f)));
    assert.ok(r.stdout.includes('.git/calls.jsonl'), r.stdout);
    assert.equal(git(f.root, 'status', '--porcelain'), '');
  });
});

/** The command is refused: non-zero, a message that matches, and not one byte written. */
function refused(f, argv, message) {
  const before = existsSync(logFile(f)) ? readFileSync(logFile(f), 'utf8') : null;
  const r = run(f, argv);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, message);
  assert.equal(existsSync(logFile(f)) ? readFileSync(logFile(f), 'utf8') : null, before);
}

describe('v1 194: signerOf reads who signed a done line', () => {
  const roles = ['sniper', 'swordsman'];
  it('reads the role and the name', () => {
    assert.deepEqual(signerOf('DONE sniper fe27-a: ok', roles), { role: 'sniper', name: 'fe27-a' });
    assert.deepEqual(signerOf(' NEEDS swordsman ticket-27: which?', roles), { role: 'swordsman', name: 'ticket-27' });
  });
  it('(guard) reads the role alone when the name is missing', () => {
    for (const t of ['DONE sniper: ok', 'DONE sniper : ok', 'DONE sniper all boxes ok', 'DONE sniper all boxes\nnote: ok']) {
      assert.deepEqual(signerOf(t, roles), { role: 'sniper', name: null });
    }
  });
  it('v1 300: everything before the colon is the name, as the review reader takes it', () => {
    for (const name of ['quick look', 'quick-look (subagent)']) {
      assert.deepEqual(signerOf(`DONE swordsman ${name}: PASS abc1234: note`, roles), { role: 'swordsman', name });
    }
  });
  it('(guard) free text has no signer', () => {
    for (const t of ['PASS abc1234', 'DONE fixed it: ok', 'sniper x: ok', 'DONE sniperish x: ok']) {
      assert.deepEqual(signerOf(t, roles), { role: null, name: null });
    }
  });
});

describe('v1 194: chooseCall picks the call that was named, or refuses', () => {
  const O = (id, o = {}) => ({ id, time: 't', caller: 'captain', callee: 'swordsman', ticket: '33', depth: 0, turns: null, result: null, name: 'ticket-33', agent: `v33-${id}`, pane: `w1:${id}`, ...o });
  const pick = (entries, o = {}) => chooseCall(entries, { ticket: '33', callee: 'swordsman', ...o });
  const two = [O('a'), O('b')];
  it('the agent name tells two calls with one name apart, by flag or signed', () => {
    assert.equal(pick(two, { signed: 'ticket-33', named: 'v33-a' }).call.id, 'a');
    assert.equal(pick(two, { signed: 'v33-a' }).call.id, 'a');
  });
  it('one name on two calls, free text or an unknown name: refused, both listed', () => {
    for (const o of [{ signed: 'ticket-33' }, {}, { signed: 'stranger' }, { named: 'stranger' }, { named: 'ticket-33' }]) {
      const r = pick(two, o);
      assert.ok(r.refusal, JSON.stringify(o));
      assert.deepEqual(r.open.map((e) => e.id), ['a', 'b']);
    }
  });
  it('a --name that contradicts the signature is refused', () => {
    assert.match(pick([O('a', { name: 'one' }), O('b', { name: 'two' })], { signed: 'two', named: 'v33-a' }).refusal, /signed two/);
  });
  it('a --name no open call goes by is refused even with one call open', () => {
    assert.match(pick([O('a')], { named: 'v33-z' }).refusal, /v33-z/);
  });
  it('the only open call is not closed by a signer whose own call already ended', () => {
    const entries = [O('a', { name: 'one' }), O('b', { name: 'two' }), O('a', { name: 'one', result: 'PASS abc1234' })];
    assert.match(pick(entries, { signed: 'one' }).refusal, /already ended/);
    assert.equal(pick(entries, { signed: 'two' }).call.id, 'b');
  });
  it('a name an ended call shares with the open one is refused; the agent name still closes it', () => {
    const entries = [...two, O('a', { result: 'FAIL abc1234: 1' })];
    for (const o of [{ signed: 'ticket-33' }, { named: 'ticket-33' }]) {
      const r = pick(entries, o);
      assert.match(r.refusal ?? '', /already ended/, JSON.stringify(o));
      assert.deepEqual(r.open.map((e) => e.id), ['b']);
    }
    assert.equal(pick(entries, { signed: 'v33-b' }).call.id, 'b');
    assert.equal(pick(entries, { signed: 'ticket-33', named: 'v33-b' }).call.id, 'b');
  });
  it('the signer under another caller is never swapped for this caller\'s own call', () => {
    const entries = [O('a', { name: 'mine' }), O('b', { name: 'theirs', caller: 'helmsman' })];
    assert.match(pick(entries, { signed: 'theirs' }).refusal, /--caller helmsman/);
    assert.equal(pick(entries, { signed: 'mine' }).call.id, 'a');
  });
  it('two callers with one name each: the caller must be given', () => {
    const entries = [O('a'), O('b', { caller: 'helmsman' })];
    assert.match(pick(entries, { signed: 'ticket-33' }).refusal, /--caller/);
    assert.equal(pick(entries, { signed: 'ticket-33', caller: 'captain' }).call.id, 'a');
    assert.equal(pick(entries, { signed: 'ticket-33', caller: 'helmsman' }).call.id, 'b');
  });
  it('a headless run that signed closes, not the open pane beside it', () => {
    const entries = [O('h', { name: 'run', agent: undefined, pane: undefined, result: 'headless: /x.out' }), O('a', { name: 'pane' })];
    assert.equal(pick(entries, { signed: 'run' }).call.id, 'h');
    assert.equal(pick(entries, { signed: 'pane' }).call.id, 'a');
  });
  it('(guard) one open call closes on free text, and for a callee other than the swordsman on a name the log does not know', () => {
    assert.equal(pick([O('a')]).call.id, 'a');
    for (const callee of ['shipwright', 'sniper']) {
      assert.equal(pick([O('a', { callee })], { callee, signed: 'stranger' }).call.id, 'a');
    }
  });
  it('v1 300: a swordsman line under an unknown name is refused and names the call to pass', () => {
    const run = { agent: undefined, pane: undefined, result: 'headless: /x.out' };
    for (const [entries, use] of [
      [[O('a')], 'v33-a'],
      [[O('a', { agent: undefined, pane: undefined })], 'ticket-33'],
      [[O('h', run)], 'ticket-33'],
      [[O('a', { agent: undefined, name: undefined })], null],
    ]) {
      const r = pick(entries, { signed: 'stranger' });
      assert.match(r.refusal ?? '', /stranger/);
      assert.equal(r.use, use);
      if (use !== null) assert.equal(pick(entries, { signed: 'stranger', named: use }).call.id, entries[0].id);
    }
  });
  it('(guard) v1 300: a known name, no name and no open call work as before for the swordsman', () => {
    const run = O('h', { agent: undefined, pane: undefined, result: 'headless: /x.out' });
    for (const signed of ['ticket-33', 'v33-a', null]) assert.equal(pick([O('a')], { signed }).call.id, 'a');
    for (const signed of ['ticket-33', null]) assert.equal(pick([run], { signed }).call.id, 'h');
    assert.deepEqual(pick([], { signed: 'stranger' }), { call: null });
  });
});

describe('dispatch --log-result', () => {
  it('appends a second line for the same call and the call is no longer open', () => {
    const f = fixture();
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const before = logEntries(f);
    const r = run(f, ['--log-result', '27', 'sniper', 'DONE sniper ticket-27: shipped']);
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.equal(entries.length, 2);
    assert.equal(entries[1].id, before[0].id);
    assert.equal(entries[1].caller, before[0].caller);
    assert.equal(entries[1].callee, 'sniper');
    assert.equal(entries[1].result, 'DONE sniper ticket-27: shipped');
    assert.notEqual(entries[1].time, before[0].time);
    assert.deepEqual(openCalls(entries), []);
  });

  it('v1 80: a build the navigator committed after a NEEDS is logged by two --caller navigator lines under the committer model', () => {
    const f = fixture();
    // the shipwright is started by the navigator, so both result lines must carry --caller navigator
    assert.equal(run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', linkedWorktree(f), '--caller', 'navigator']).status, 0);
    const calleeModel = logEntries(f)[0].model;
    assert.ok(calleeModel, 'the start records the callee row model');
    assert.equal(run(f, ['--log-result', '27', 'shipwright', 'NEEDS shipwright q1: the sandbox could not commit', '--caller', 'navigator']).status, 0);
    assert.deepEqual(openCalls(logEntries(f)), [], 'line 1 closed the callee start');
    // no call is open now, so this records one closed line with the committer's model
    const r = run(f, ['--log-result', '27', 'shipwright', 'DONE shipwright navigator: committed the work', '--caller', 'navigator', '--model', 'commit-y']);
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.deepEqual(openCalls(entries), []);
    const builders = buildersOf(entries, '27');
    assert.deepEqual(builders.map((b) => b.model), ['commit-y']);
    const review = (model) => ({ ticket: '27', branchHead: 'abc1234def', builders, unreadable: 0, readable: [{ verdict: 'PASS', head: 'abc1234def', model, provider: null, codeChangedSince: false }] });
    assert.deepEqual(decideReview(review('commit-y'), 'v1-27'), {});
    assert.equal(decideReview(review(calleeModel), 'v1-27').refusal, undefined);
  });

  it('v1 80: line 1 without the starting caller is refused, and the callee start stays open (why the doc says --caller)', () => {
    const f = fixture();
    assert.equal(run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', linkedWorktree(f), '--caller', 'navigator']).status, 0);
    refused(f, ['--log-result', '27', 'shipwright', 'NEEDS shipwright q1: x'], /--caller navigator/);
    assert.equal(openCalls(logEntries(f)).length, 1);
  });

  it('a start line with no result line reads as open', () => {
    const f = fixture();
    run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(openCalls(logEntries(f)).length, 1);
  });

  it('with no open call it records a subagent call the caller logs itself', () => {
    const f = fixture();
    const r = run(f, ['--log-result', '27', 'doctor', 'DONE doctor ticket-27: fixed it', '--caller', 'navigator']);
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].caller, 'navigator');
    assert.equal(entries[0].callee, 'doctor');
    assert.equal(entries[0].ticket, 'docs/plans/feat/issues/27-thing.md');
    assert.equal(entries[0].depth, 0);
    assert.equal(entries[0].result, 'DONE doctor ticket-27: fixed it');
    assert.deepEqual(openCalls(entries), []);
  });

  it('v1 194: closes the open call the done line names, not the newest', () => {
    const f = fixture();
    run(f, ['sniper', '27', '--workspace', 'w1', '--name', 'first']);
    run(f, ['sniper', '27', '--workspace', 'w1', '--name', 'second']);
    const r = run(f, ['--log-result', '27', 'sniper', 'DONE sniper first: shipped']);
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.equal(entries.length, 3);
    assert.deepEqual(openCalls(entries).map((e) => e.id), [entries[1].id]);
    assert.equal(entries[2].id, entries[0].id);
  });

  it('v1 194: an open call under another caller is refused and that caller is named', () => {
    const f = fixture();
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1', '--caller', 'navigator']).status, 0);
    const LINE = ['--log-result', '27', 'sniper', 'DONE sniper ticket-27: shipped'];
    for (const flags of [[], ['--depth', '1'], ['--caller', 'shipwright', '--depth', '1'], ['--caller', 'shipwright', '--dry-run']]) {
      refused(f, [...LINE, ...flags], /--caller navigator/);
    }
    assert.equal(run(f, [...LINE, '--caller', 'navigator']).status, 0);
    assert.deepEqual(openCalls(logEntries(f)), []);
  });

  it('--dry-run says it would log and writes nothing', () => {
    const f = fixture();
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const before = readFileSync(logFile(f), 'utf8');
    const r = run(f, ['--log-result', '27', 'sniper', 'DONE sniper ticket-27: shipped', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /would log/);
    assert.doesNotMatch(r.stdout, /logged the result/);
    assert.equal(readFileSync(logFile(f), 'utf8'), before);
  });

  it('an empty done line is refused and the message names the fix', () => {
    const f = fixture();
    const r = run(f, ['--log-result', '27', 'sniper', '']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /done line/);
    assert.match(r.stderr, /quotes/);
  });

  it('a bare --log-result still closes a captain-started call', () => {
    const f = fixture();
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const before = logEntries(f);
    const r = run(f, ['--log-result', '27', 'sniper', 'DONE sniper ticket-27: shipped']);
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.equal(entries.length, 2);
    assert.equal(entries[1].id, before[0].id);
    assert.deepEqual(openCalls(entries), []);
  });

  it('--dry-run on the separate-line branch writes nothing', () => {
    const f = fixture();
    const r = run(f, ['--log-result', '27', 'sniper', 'DONE sniper ticket-27: shipped', '--caller', 'shipwright', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /would log/);
    assert.equal(existsSync(logFile(f)), false);
  });
});

describe('v1 197: a half line at the end of the call log', () => {
  const DONE = 'DONE sniper ticket-27: shipped';
  const start = { id: 's1', time: 't', caller: 'captain', callee: 'sniper', ticket: 'docs/plans/feat/issues/27-thing.md', depth: 0, pane: 'w1:p7', agent: 'fe27-usopp' };
  // A Herdr that answers with the agent still in its pane, and records every call it gets.
  function withPane() {
    const f = fixture();
    const herdrLog = join(f.root, '.git', 'herdr.log');
    const bin = join(f.root, '.git', 'herdr.mjs');
    writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(herdrLog)}, a.join(' ') + '\\n');
console.log(a[0] === 'agent' ? '{"result":{"agents":[{"pane_id":"w1:p7","name":"fe27-usopp"}]}}' : '{}');
`);
    chmodSync(bin, 0o755);
    const herdrCalls = () => (existsSync(herdrLog) ? readFileSync(herdrLog, 'utf8') : '');
    return { f, herdrCalls, log: () => run(f, ['--log-result', '27', 'sniper', DONE], { DISPATCH_HERDR: bin }) };
  }

  it('a result logged after a half line is read back and closes its call, and the half line stays', () => {
    const { f, herdrCalls, log } = withPane();
    const half = buildLine({ ...start, id: 's2' }).slice(0, 50);
    writeFileSync(logFile(f), `${buildLine(start)}\n${half}`);
    const r = log();
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.deepEqual(entries.map((e) => [e.id, e.result]), [['s1', null], ['s1', DONE]]);
    assert.deepEqual(openCalls(entries), []);
    assert.equal(readFileSync(logFile(f), 'utf8').split('\n')[1], half);
    assert.match(herdrCalls(), /pane close w1:p7/);
  });

  it('a result that cannot be written keeps the pane, says so and does not exit 0', () => {
    const { f, herdrCalls, log } = withPane();
    writeFileSync(logFile(f), `${buildLine(start)}\n`);
    chmodSync(logFile(f), 0o444);
    const r = log();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^dispatch: could not write to the call log .*\n  not logged: DONE sniper ticket-27: shipped\n$/);
    assert.doesNotMatch(r.stdout, /logged/);
    assert.equal(herdrCalls(), '');
    assert.equal(openCalls(logEntries(f)).length, 1);
  });

  it('a result that cannot be read back is not called logged', () => {
    const { f, log } = withPane();
    symlinkSync('/dev/null', logFile(f));
    const r = log();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /could not write to the call log .*cannot be read back/);
    assert.doesNotMatch(r.stdout, /logged/);
  });

  it('a log that ends in a newline gets no empty line (guard)', () => {
    const { f, log } = withPane();
    writeFileSync(logFile(f), `${buildLine(start)}\n`);
    assert.equal(log().status, 0);
    assert.deepEqual(readFileSync(logFile(f), 'utf8').split('\n').map((l) => l === ''), [false, false, true]);
  });
});

describe('scratch install', () => {
  it('lands the call-log script', () => {
    const repo = createScratchRepo();
    try {
      const r = runInstaller(repo.dir);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(existsSync(join(repo.dir, 'scripts/call-log.mjs')));
    } finally {
      repo.cleanup();
    }
  });
});
// Ticket 33: review results the land rule reads.
import { doneLineProblem, parseReviewDone, reviewResults, buildersOf, findHeadlessCall } from '../kit/scripts/call-log.mjs';
import { checkReviewer, decideReview } from '../kit/scripts/land-decision.mjs';

const L = (o) => ({ id: 'i', time: 't', caller: 'captain', callee: 'swordsman', ticket: '33', depth: 0, turns: null, result: null, ...o });

describe('review results (pure reader)', () => {
  it('reads the verdict and head from a fixed done-line shape', () => {
    assert.equal(parseReviewDone('PASS abc1234 no findings'), null);
    assert.deepEqual(parseReviewDone('DONE swordsman franky: PASS abc1234'), { verdict: 'PASS', head: 'abc1234' });
    assert.deepEqual(parseReviewDone('DONE swordsman franky: FAIL abc1234def'), { verdict: 'FAIL', head: 'abc1234def' });
    for (const bad of ['', 'PASS', 'PASS xyz', 'pass abc1234', 'DONE swordsman x: 2 findings', 'looks fine to me, PASS abc1234', 'PASS abc12']) {
      assert.equal(parseReviewDone(bad), null, bad);
    }
  });
  it('lines carry optional model and provider; old lines still parse', () => {
    const l = JSON.parse(buildLine({ id: 'a', time: 't', caller: 'captain', callee: 'sniper', ticket: '33', depth: 0, model: 'm1', provider: 'p1' }));
    assert.equal(l.model, 'm1');
    assert.equal(l.provider, 'p1');
    const plain = JSON.parse(buildLine({ id: 'a', time: 't', caller: 'captain', callee: 'sniper', ticket: '33', depth: 0 }));
    assert.equal('model' in plain, false);
    assert.ok(parseLine(JSON.stringify({ id: 'a', time: 't', caller: 'c', callee: 'sniper', ticket: '1', depth: 0, turns: null, result: 'x' })));
    assert.equal(parseLine(JSON.stringify({ ...l, model: 5 })), null);
    const start = { id: 'a', time: 't', caller: 'captain', callee: 'swordsman', ticket: '33', depth: 1, turns: null, model: 'm1', provider: 'p1' };
    const r = resultLine(start, 'PASS abc1234');
    assert.equal(r.model, 'm1');
    assert.equal(r.provider, 'p1');
    assert.equal(singleLine({ callee: 'swordsman', ticket: '33', result: 'x', model: 'm2' }).model, 'm2');
  });
  it('lists readable reviews in file order and counts unreadable ones', () => {
    const entries = [
      L({ id: '1', model: 'm1', provider: 'p1' }),                                  // open start: not a result
      L({ id: '1', model: 'm1', provider: 'p1', result: 'PASS abc1234' }),
      L({ id: '2', model: 'm2' }),
      L({ id: '2', model: 'm2', result: 'FAIL def5678' }),
      L({ id: '3', result: 'PASS abc1234' }),                                        // no model
      L({ id: '4', model: 'm1', result: 'looks good' }),                              // no verdict
      L({ id: '5', model: 'm1', result: 'headless: /x.out' }),                        // a run, not a verdict
      L({ id: '6', model: 'm1', result: 'refused: nope' }),
      L({ id: '7', callee: 'sniper', model: 'm1', result: 'PASS abc1234' }),          // not a reviewer
      L({ id: '8', ticket: '34', model: 'm1', result: 'PASS abc1234' }),              // other ticket
      L({ id: '9', ticket: '033', model: 'm9' }),
      L({ id: '9', ticket: '033', model: 'm9', result: 'PASS 1111111' }),             // same ticket, other spelling
    ];
    const r = reviewResults(entries, '33');
    assert.deepEqual(r.readable.map((x) => [x.verdict, x.head, x.model, x.provider ?? null]), [
      ['PASS', 'abc1234', 'm1', 'p1'], ['FAIL', 'def5678', 'm2', null], ['PASS', '1111111', 'm9', null],
    ]);
    assert.equal(r.unreadable, 2);
  });
  it('v1 81: each review carries the rung of its start line; a line with no rung counts as standard', () => {
    const r = reviewResults([
      L({ id: 'a', model: 'm1', rung: 'supervised' }), L({ id: 'a', model: 'm1', rung: 'supervised', result: 'PASS abc1234' }),
      L({ id: 'b', model: 'm2' }), L({ id: 'b', model: 'm2', result: 'PASS abc1234' }),
      L({ id: 'c', model: 'm3', rung: 'trial' }), L({ id: 'c', model: 'm3', result: 'FAIL abc1234' }),
    ], '33');
    assert.deepEqual(r.readable.map((x) => x.rung), ['supervised', 'standard', 'trial']);
  });
  it('v1 81: a headless review closed by --log-result keeps the headless line rung', () => {
    const run = L({ id: 'h', model: 'hm', rung: 'supervised', result: 'headless: /x.out' });
    const closing = resultLine(run, 'PASS abc1234');
    const r = reviewResults([run, closing], '33');
    assert.deepEqual(r.readable.map((x) => x.rung), ['supervised']);
  });
  it('v1 299: says which closed lines state a verdict that cannot be read, and how many reviews came before', () => {
    const closed = (id, result, o = {}) => [L({ id, model: 'm1', ...o }), L({ id, model: 'm1', ...o, result })];
    const bad = ['FAIL: 2 findings', 'DONE swordsman x: fail abc1234', 'PASS abc1234 since v1-1~1', 'DONE swordsman x: FAIL `abc1234`: 1'];
    const r = reviewResults([
      ...closed('a', bad[0]), ...closed('b', 'PASS abc1234'), ...bad.slice(1).flatMap((x, i) => closed(`c${i}`, x)),
      ...closed('d', 'looks good'), ...closed('e', 'NEEDS swordsman x: FAIL or PASS?'), ...closed('f', 'passes, I think'),
      L({ id: 'g', model: 'm1', result: 'FAIL abc1234: 1' }), // hand-made and well shaped
      ...closed('h', 'FAIL', { ticket: '34' }), ...closed('i', 'FAIL', { callee: 'sniper' }),
    ], '33');
    assert.deepEqual(r.unreadableVerdicts, [...bad.map((result, i) => ({ result, after: i === 0 ? 0 : 1 })),
      { result: 'looks good', after: 1 }, { result: 'passes, I think', after: 1 }]);
  });
  it('a closed swordsman PASS with no start behind it is unreadable, not a review', () => {
    const r = reviewResults([L({ id: 'hand', model: 'm1', provider: 'p1', result: 'PASS abc1234' })], '33');
    assert.deepEqual(r.readable, []);
    assert.equal(r.unreadable, 1);
  });
  it('a result line whose id matches only a later start is not a review', () => {
    const r = reviewResults([
      L({ id: 'x', model: 'm1', result: 'PASS abc1234' }),
      L({ id: 'x', model: 'm1' }),
    ], '33');
    assert.deepEqual(r.readable, []);
    assert.equal(r.unreadable, 1);
  });
  it('a start for another callee or ticket does not back a swordsman result', () => {
    const r = reviewResults([
      L({ id: 'x', callee: 'sniper', model: 'm1' }),
      L({ id: 'x', model: 'm1', result: 'PASS abc1234' }),
      L({ id: 'y', ticket: '34', model: 'm1' }),
      L({ id: 'y', model: 'm1', result: 'PASS abc1234' }),
    ], '33');
    assert.deepEqual(r.readable, []);
    assert.equal(r.unreadable, 2);
  });
  it('a result that closes a headless run line is a review, with the run line model', () => {
    const r = reviewResults([
      L({ id: 'h', model: 'hm', provider: 'hp', result: 'headless: /x.out' }),
      L({ id: 'h', model: 'hm', provider: 'hp', result: 'PASS abc1234' }),
    ], '33');
    assert.deepEqual(r.readable.map((x) => [x.verdict, x.model]), [['PASS', 'hm']]);
  });
  it('a result closing a refused or failed line is not a review', () => {
    const r = reviewResults([
      L({ id: 'r', model: 'm', result: 'refused: nope' }),
      L({ id: 'r', model: 'm', result: 'PASS abc1234' }),
    ], '33');
    assert.deepEqual(r.readable, []);
    assert.equal(r.unreadable, 1);
  });
  it('a second start on the ticket (a fix-round re-review) backs its own result by id', () => {
    const r = reviewResults([
      L({ id: 'a', model: 'm1' }), L({ id: 'a', model: 'm1', result: 'FAIL abc1234' }),
      L({ id: 'b', model: 'm1' }), L({ id: 'b', model: 'm1', result: 'PASS def5678' }),
      L({ id: 'c', model: 'm1', result: 'PASS 9999999' }),
    ], '33');
    assert.deepEqual(r.readable.map((x) => x.head), ['abc1234', 'def5678']);
    assert.equal(r.unreadable, 1);
  });
  it('finds every closed shipwright model for the ticket; sniper, open, failed and headless lines never count', () => {
    const entries = [
      L({ id: 'a', callee: 'sniper', model: 'tester', provider: 'pt', result: 'DONE sniper x' }),
      L({ id: 'b', callee: 'shipwright', model: 'one', provider: 'p1' }),                       // open start
      L({ id: 'b', callee: 'shipwright', model: 'one', provider: 'p1', result: 'DONE shipwright x' }),
      L({ id: 'c', callee: 'shipwright', model: 'two', provider: 'p2', result: 'DONE shipwright y' }),
      L({ id: 'd', callee: 'shipwright', model: 'one', provider: 'p1', result: 'DONE shipwright z' }),
      L({ id: 'e', callee: 'shipwright', model: 'bad', result: 'failed: x' }),
      L({ id: 'f', callee: 'shipwright', model: 'hl', result: 'headless: /o' }),
      L({ id: 'g', callee: 'shipwright', ticket: '40', model: 'other', result: 'DONE x' }),
    ];
    assert.deepEqual(buildersOf(entries, '33'), [{ model: 'one', provider: 'p1' }, { model: 'two', provider: 'p2' }]);
    assert.deepEqual(buildersOf(entries, '41'), []);
    assert.deepEqual(buildersOf([], '33'), []);
  });
  it('a line carries an optional branch; old lines still parse, and a result copies the start branch', () => {
    const l = JSON.parse(buildLine({ id: 'a', time: 't', caller: 'captain', callee: 'shipwright', ticket: '60', depth: 0, model: 'm1', provider: 'p1', branch: 'v1-60-a' }));
    assert.equal(l.branch, 'v1-60-a');
    const plain = JSON.parse(buildLine({ id: 'a', time: 't', caller: 'captain', callee: 'shipwright', ticket: '60', depth: 0 }));
    assert.equal('branch' in plain, false);
    assert.ok(parseLine(JSON.stringify({ id: 'a', time: 't', caller: 'c', callee: 'shipwright', ticket: '60', depth: 0, turns: null, result: 'x' })));
    assert.equal(parseLine(JSON.stringify({ ...l, branch: 5 })), null);
    const start = { id: 'a', time: 't', caller: 'captain', callee: 'shipwright', ticket: '60', depth: 1, turns: null, model: 'm1', provider: 'p1', branch: 'v1-60-a' };
    assert.equal(resultLine(start, 'DONE shipwright x: ok').branch, 'v1-60-a');
  });
  it('buildersOf scopes to a branch: a recorded branch counts only for that branch; no branch counts for every branch', () => {
    const entries = [
      L({ id: 'a', callee: 'shipwright', model: 'opus', provider: 'anthropic', branch: 'v1-cv07-a', result: 'DONE shipwright a' }),
      L({ id: 'b', callee: 'shipwright', model: 'sonnet', provider: 'anthropic', branch: 'v1-cv07-b', result: 'DONE shipwright b' }),
      L({ id: 'c', callee: 'shipwright', model: 'legacy', provider: 'p0', result: 'DONE shipwright old' }),
    ];
    assert.deepEqual(buildersOf(entries, '33', 'v1-cv07-a').map((r) => r.model), ['opus', 'legacy']);
    assert.deepEqual(buildersOf(entries, '33', 'v1-cv07-b').map((r) => r.model), ['sonnet', 'legacy']);
    assert.deepEqual(buildersOf(entries, '33').map((r) => r.model), ['opus', 'sonnet', 'legacy']);
  });
});

describe('buildersOf counts only a shipwright line that finished a build (v1 80)', () => {
  it('run A: two NEEDS lines by one model and one DONE line by another give only the second', () => {
    const entries = [
      L({ id: 'a', callee: 'shipwright', model: 'dead-1', provider: 'pa', result: 'NEEDS shipwright q1: never started' }),
      L({ id: 'b', callee: 'shipwright', model: 'dead-1', provider: 'pa', result: 'NEEDS shipwright q2: never started' }),
      L({ id: 'c', callee: 'shipwright', model: 'real-1', provider: 'pb', result: 'DONE shipwright q3: built' }),
    ];
    assert.deepEqual(buildersOf(entries, '33'), [{ model: 'real-1', provider: 'pb' }]);
  });
  it('a line that is neither a DONE nor a NEEDS (free text) is not a finished build either', () => {
    const entries = [L({ id: 'a', callee: 'shipwright', model: 'm1', result: 'built it, honest' })];
    assert.deepEqual(buildersOf(entries, '33'), []);
  });
  it('run B: the callee closed NEEDS, the navigator committed and logged a DONE line under its own model', () => {
    const start = L({ id: 'x', callee: 'shipwright', model: 'callee-x', provider: 'pa', branch: 'v1-80-a' });
    const entries = [
      start,
      resultLine(start, 'NEEDS shipwright q1: my sandbox cannot commit'),
      // the documented hand-made line: no open call is left, so this is one closed line with --model
      singleLine({ caller: 'navigator', callee: 'shipwright', ticket: '33', result: 'DONE shipwright navigator: committed the callee\'s work', model: 'commit-y', provider: 'pb' }),
    ];
    assert.deepEqual(buildersOf(entries, '33', 'v1-80-a'), [{ model: 'commit-y', provider: 'pb' }]);
    const builders = buildersOf(entries, '33', 'v1-80-a');
    // Advice follows the committer even when the original callee used a different model.
    const reviewers = [{ model: 'callee-x', provider: 'pa', reviews: ['pb'] }];
    const review = (model, provider) => ({ reviewers, ticket: '33', branchHead: 'abc1234def', builders, unreadable: 0, readable: [{ verdict: 'PASS', head: 'abc1234def', model, provider, codeChangedSince: false }] });
    assert.match(decideReview(review('commit-y', 'pb'), 'v1-80-a').warning, /commit-y.*same model.*callee-x/);
    assert.deepEqual(decideReview(review('callee-x', 'pa'), 'v1-80-a'), {});
    assert.equal(checkReviewer({ builders, reviewers, model: 'commit-y', provider: 'pb', ticket: '33' }).verdict, 'warn');
  });
});

describe('the done line dispatch tells a swordsman to write is one land can read', () => {
  it('both quoted swordsman lines parse; other roles keep the generic line', () => {
    const prompt = buildPrompt({ role: 'swordsman', name: 'franky', briefPath: '/b.md' });
    const quoted = [...prompt.matchAll(/"((?:DONE|NEEDS) swordsman franky: [^"]*)"/g)].map((m) => m[1]);
    const pass = quoted.find((q) => /PASS/.test(q));
    const fail = quoted.find((q) => /FAIL/.test(q));
    assert.ok(pass && fail, prompt);
    assert.deepEqual(parseReviewDone(pass.replace('<sha>', 'abc1234')), { verdict: 'PASS', head: 'abc1234' });
    assert.deepEqual(parseReviewDone(fail.replace('<sha>', 'abc1234').replace('<finding count>', '2')), { verdict: 'FAIL', head: 'abc1234' });
    assert.match(buildPrompt({ role: 'sniper', name: 'x', briefPath: '/b.md' }), /DONE sniper x: <one line>/);
  });
});

describe('dispatch records the model, so a review can be compared with the build', () => {
  it('a start line carries the staffing row model and provider; its result line too', () => {
    const f = fixture();
    // A stub of the start command on a temp PATH, so the test needs no harness binary (ticket 02).
    const bin = join(f.root, '..', `${f.root.split('/').pop()}-stub-bin`);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\n');
    chmodSync(join(bin, 'claude'), 0o755);
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1', '--model', 'sonnet'], { PATH: `${bin}:${process.env.PATH}` }).status, 0);
    assert.equal(run(f, ['--log-result', '27', 'sniper', 'DONE sniper ticket-27: shipped']).status, 0);
    const [start, end] = logEntries(f);
    assert.equal(start.model, 'sonnet');
    assert.equal(start.provider, 'anthropic');
    assert.equal(end.model, 'sonnet');
    assert.equal(end.provider, 'anthropic');
  });
  it('--log-result with no open call takes --model and finds the provider in staffing', () => {
    const f = fixture();
    const r = run(f, ['--log-result', '27', 'swordsman', 'PASS abc1234', '--model', 'stub-1']);
    assert.equal(r.status, 0, r.stderr);
    const [e] = logEntries(f);
    assert.equal(e.model, 'stub-1');
    assert.equal(e.provider, 'stubco');
  });
});

describe('countStarts: earlier calls of one role on one ticket', () => {
  const e = (o) => ({ id: Math.random().toString(16), time: 't', caller: 'captain', callee: 'sniper', ticket: '37', depth: 0, turns: null, result: null, ...o });
  it('counts start lines for the role and ticket', () => {
    assert.equal(countStarts([], { ticket: '37', callee: 'sniper' }), 0);
    assert.equal(countStarts([e({})], { ticket: '37', callee: 'sniper' }), 1);
    assert.equal(countStarts([e({}), e({})], { ticket: '37', callee: 'sniper' }), 2);
  });
  it('counts a finished call once: its start line, not its result line', () => {
    const start = e({ id: 'a' });
    const done = { ...start, result: 'DONE sniper x: ok' };
    assert.equal(countStarts([start, done], { ticket: '37', callee: 'sniper' }), 1);
  });
  it('does not count refused, failed or headless lines', () => {
    const lines = [e({ result: 'refused: no' }), e({ result: 'failed: no' }), e({ result: 'headless: /x' })];
    assert.equal(countStarts(lines, { ticket: '37', callee: 'sniper' }), 0);
  });
  it('is per role and per ticket; a ticket matches by number and path', () => {
    const lines = [e({ callee: 'swordsman' }), e({ ticket: '38' }), e({ ticket: 'docs/plans/v1/issues/37-x.md' })];
    assert.equal(countStarts(lines, { ticket: '37', callee: 'sniper' }), 1);
    assert.equal(countStarts(lines, { ticket: '37', callee: 'swordsman' }), 1);
    assert.equal(countStarts(lines, { ticket: '38', callee: 'shipwright' }), 0);
  });
});

describe('findHeadlessCall: the newest unclaimed headless run for a caller, callee and ticket', () => {
  const H = (o) => L({ model: 'hm', result: 'headless: /x.out', ...o });
  it('finds the newest headless line that no result has claimed', () => {
    const entries = [H({ id: 'a' }), H({ id: 'b' })];
    assert.equal(findHeadlessCall(entries, { ticket: '33', callee: 'swordsman' }).id, 'b');
  });
  it('skips a claimed run, other callers, callees and tickets', () => {
    const entries = [
      H({ id: 'a' }), L({ id: 'a', model: 'hm', result: 'PASS abc1234' }),
      H({ id: 'c', caller: 'navigator' }), H({ id: 'd', callee: 'sniper' }), H({ id: 'e', ticket: '34' }),
    ];
    assert.equal(findHeadlessCall(entries, { ticket: '33', callee: 'swordsman' }), null);
    assert.equal(findHeadlessCall(entries, { ticket: '33', callee: 'swordsman', caller: 'navigator' }).id, 'c');
  });
  it('a hand-made line is never a headless run', () => {
    assert.equal(findHeadlessCall([L({ id: 'h', model: 'm', result: 'PASS abc1234' })], { ticket: '33', callee: 'swordsman' }), null);
  });
});

describe('--log-result and a headless run', () => {
  const headlessLine = (f, over = {}) => appendFileSync(logFile(f), `${JSON.stringify({ id: 'hl1', time: 't', caller: 'captain', callee: 'swordsman', ticket: '27', depth: 0, turns: null, name: 'ticket-27', result: 'headless: /x.out', model: 'stub-1', provider: 'stubco', ...over })}\n`);
  it('closes the headless line by id and copies its model, so the review is readable', () => {
    const f = fixture();
    headlessLine(f);
    const r = run(f, ['--log-result', '27', 'swordsman', 'PASS abc1234']);
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.equal(entries.length, 2);
    assert.equal(entries[1].id, 'hl1');
    assert.equal(entries[1].model, 'stub-1');
    assert.deepEqual(reviewResults(entries, '27').readable.map((x) => x.verdict), ['PASS']);
  });
  it('a second result does not reuse a claimed headless line', () => {
    const f = fixture();
    headlessLine(f);
    run(f, ['--log-result', '27', 'swordsman', 'PASS abc1234']);
    const r = run(f, ['--log-result', '27', 'swordsman', 'PASS abc1234', '--model', 'stub-1']);
    assert.equal(r.status, 0, r.stderr);
    const entries = logEntries(f);
    assert.equal(entries.length, 3);
    assert.notEqual(entries[2].id, 'hl1');
    assert.equal(reviewResults(entries, '27').readable.length, 1);
    assert.equal(reviewResults(entries, '27').unreadable, 1);
  });
  it('a hand-made line beside a headless run (another caller) is not a review', () => {
    const f = fixture();
    headlessLine(f, { caller: 'navigator' });
    const r = run(f, ['--log-result', '27', 'swordsman', 'PASS abc1234', '--model', 'stub-1']);
    assert.equal(r.status, 0, r.stderr);
    const res = reviewResults(logEntries(f), '27');
    assert.equal(res.readable.length, 0);
    assert.equal(res.unreadable, 1);
  });
  it('a headless run is not an open call: it never counts toward the pane cap', () => {
    const f = fixture();
    headlessLine(f);
    assert.equal(openCallsFor(logEntries(f), '27').length, 0);
  });
});

describe('ticket 42: a delta review done line carries `since`', () => {
  it('returns since for PASS and FAIL, with and without the DONE prefix', () => {
    assert.deepEqual(parseReviewDone('PASS abc1234 since def5678'), { verdict: 'PASS', head: 'abc1234', since: 'def5678' });
    assert.deepEqual(parseReviewDone('DONE swordsman franky: PASS abc1234 since def5678'), { verdict: 'PASS', head: 'abc1234', since: 'def5678' });
    assert.deepEqual(parseReviewDone('FAIL abc1234 since def5678: 2'), { verdict: 'FAIL', head: 'abc1234', since: 'def5678' });
    assert.deepEqual(parseReviewDone('DONE swordsman franky: FAIL abc1234def since def5678abc: 3 findings'), { verdict: 'FAIL', head: 'abc1234def', since: 'def5678abc' });
  });
  it('a line without since has no since key', () => {
    assert.equal('since' in parseReviewDone('PASS abc1234'), false);
    assert.deepEqual(parseReviewDone('FAIL abc1234: 2 findings'), { verdict: 'FAIL', head: 'abc1234' });
  });
  it('a malformed since is not a verdict', () => {
    for (const bad of ['PASS abc1234 since notasha', 'PASS abc1234 since', 'PASS abc1234 since def56', 'PASS abc1234 since def5678zz']) {
      assert.equal(parseReviewDone(bad), null, bad);
    }
    assert.deepEqual(parseReviewDone('FAIL abc1234 since xyz: 2'), { verdict: 'FAIL', head: 'abc1234', since: 'abc1234' });
  });
  const partial = ['PASS abc1234, since def5678', 'PASS abc1234 (since def5678)', 'PASS abc1234: since def5678',
    'PASS abc1234 - since def5678', 'PASS abc1234 delta since def5678', 'PASS abc1234 Since def5678',
    'PASS abc1234  since def5678', 'PASS abc1234 since  def5678', 'PASS abc1234\tsince def5678', 'PASS abc1234 since\tdef5678',
    'PASS abc1234 since def5678~1', 'PASS abc1234 since def5678^', 'PASS abc1234 since def5678..abc9999', 'PASS abc1234 since def5678-dirty'];
  it('v1 383: `since` in any other shape after the first sha is not a verdict', () => {
    // A FAIL counts, with its own head as `since`: an empty range, which no delta review can rest on.
    for (const fail of ['FAIL abc1234: 2, since def5678', 'FAIL abc1234 since def5678~1: 2']) {
      assert.deepEqual(parseReviewDone(fail), { verdict: 'FAIL', head: 'abc1234', since: 'abc1234' }, fail);
    }
    const more = ['PASS abc1234\nRead only the commits SINCE def5678', 'PASS abc1234 since def5678, since the last review',
      'PASS abc1234\nsince def5678', 'PASS abc1234 since def5678:file', 'PASS abc1234 since def5678_x', 'PASS abc1234~1 since def5678'];
    for (const bad of [...partial, ...more]) assert.equal(parseReviewDone(bad), null, bad);
  });
  for (const line of partial) {
    it(`v1 383: --log-result refuses ${JSON.stringify(line)} and writes nothing`, () => {
      const f = fixture();
      appendFileSync(logFile(f), `${buildLine({ id: 'r1', time: 't', caller: 'captain', callee: 'swordsman', ticket: '27', depth: 0, model: 'stub-1', provider: 'stubco' })}\n`);
      const before = readFileSync(logFile(f), 'utf8');
      const r = run(f, ['--log-result', '27', 'swordsman', `DONE swordsman ticket-27: ${line}`]);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /shape land cannot read/);
      assert.equal(readFileSync(logFile(f), 'utf8'), before);
    });
  }
  it('(guard) v1 383: the shapes land reads are read as before', () => {
    assert.deepEqual(parseReviewDone('PASS abc1234 since def5678'), { verdict: 'PASS', head: 'abc1234', since: 'def5678' });
    assert.deepEqual(parseReviewDone('PASS abc1234'), { verdict: 'PASS', head: 'abc1234' });
    assert.deepEqual(parseReviewDone('FAIL abc1234: 2'), { verdict: 'FAIL', head: 'abc1234' });
    for (const end of ['.', ', no findings', ' no findings', ': clean']) {
      assert.equal(parseReviewDone(`PASS abc1234 since def5678${end}`), null, end);
    }
    assert.deepEqual(parseReviewDone('FAIL abc1234: sincere thanks'), { verdict: 'FAIL', head: 'abc1234', since: 'abc1234' });
    assert.deepEqual(parseReviewDone('DONE swordsman since: PASS abc1234'), { verdict: 'PASS', head: 'abc1234' });
  });
  // Each holds a verdict and is not in the exact shape.
  const F = 'DONE swordsman ticket-27: FAIL abc1234: 2';
  const hidden = [
    ...['[relay from v27-zoro] ', '- ', '> ', '**', '`', '1. ', 'My line: ', '> - [relay from v27-zoro] '].map((x) => x + F),
    '**DONE swordsman ticket-27:** FAIL abc1234: 2', '- FAIL abc1234: 2', '[relay from v27-zoro] fail: 2 findings', '[relay from v27-zoro] DONE swordsman ticket-27: PASS abc1234',
    'Verdict: FAIL', 'the verdict is fail abc1234', 'DONE swordsman ticket-27 FAIL abc1234: 2', 'done swordsman ticket-27: FAIL abc1234: 2',
    `Two findings.\n${F}`, `Two findings.\r\n\r\n- ${F}`, `NEEDS swordsman ticket-27: which base?\n${F}`,
    `DONE swordsman ticket-27: PASS abc1234\n${F}`, 'PASS abc1234\n- FAIL abc1234: 2', 'PASS abc1234\n**FAIL**: 2 findings', `PASS abc1234 ${F}`,
    // fix round 1: a numbered or lower-case verdict below the first line, and a `since` or a sha on its own line
    `NEEDS swordsman ticket-27: which base?\n2. ${F}`, 'NEEDS swordsman ticket-27: which base?\n2) FAIL: 2 findings', 'PASS abc1234\n- fail abc1234: 2',
    'PASS abc1234; FAIL abc1234: 2', 'PASS abc1234\nsince def5678', 'PASS\nabc1234', 'Two findings.\n3. FAIL 2 findings',
  ];
  // Fix round 2: what follows or precedes a PASS, and any text that is neither a verdict nor a NEEDS.
  const notWhole = ['PASS abc1234~1', 'PASS abc1234^', 'PASS abc1234@{1}', 'PASS abc1234-dirty', '\nPASS abc1234', 'PASS abc1234\n- fail: 2 findings',
    'PASS abc1234\nDONE swordsman rv FAIL: 2', 'Two findings.\nDONE swordsman rv FAIL: 2', 'The test output printed "FAIL".', 'PASS abc1234\nFAILED: 2 findings',
    'PASS abc1234, read only the last commit', 'looks good', 'NEEDS-REVIEW', 'NEEDS-REVIEW swordsman x: which?', 'NEEDS: which?', 'NEEDS swordsman x:', 'NEEDS swordsman x: which?\n', 'DONE swordsman x\r: PASS abc1234', 'DONE swordsman x: PASS abc1234\n', 'the run failed: no answer', 'NEEDS swordsman x: which?\n- pass it'];
  const ranged = ['PASS abc1234 (def5678..abc1234)', 'PASS abc1234 def5678..abc1234', 'PASS abc1234: def5678...abc1234', 'PASS abc1234 (HEAD~2..HEAD)', 'PASS abc1234 def5678..', 'PASS def5678..abc1234'];
  for (const line of [...hidden, ...notWhole, ...ranged]) {
    it(`v1 386: ${JSON.stringify(line)} is refused, writes nothing and is seen in an old log`, () => {
      assert.equal(parseReviewDone(line), null);
      const f = fixture();
      const start = { id: 'r1', time: 't', caller: 'captain', callee: 'swordsman', ticket: '27', depth: 0, model: 'stub-1', provider: 'stubco' };
      appendFileSync(logFile(f), `${buildLine(start)}\n`);
      const before = readFileSync(logFile(f), 'utf8');
      const r = run(f, ['--log-result', '27', 'swordsman', line]);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /shape land cannot read\. Log the done line alone/);
      assert.equal(readFileSync(logFile(f), 'utf8'), before);
      assert.deepEqual(reviewResults([{ ...start, result: null }, { ...start, result: line }], '27').unreadableVerdicts, [{ result: line, after: 0 }]);
    });
  }
  it('v1 386: a signer name of only spaces is refused, for DONE and NEEDS', () => {
    for (const line of ['DONE swordsman  : PASS abc1234', 'DONE swordsman  \u00a0 : PASS abc1234', 'NEEDS swordsman  : which base?', 'NEEDS swordsman    : which base?']) {
      assert.equal(parseReviewDone(line), null, JSON.stringify(line));
      assert.match(doneLineProblem('swordsman', line) ?? '', /shape land cannot read/, JSON.stringify(line));
    }
  });
  it('(guard) v1 386: a one-line NEEDS and the exact shapes read as before', () => {
    for (const needs of ['NEEDS swordsman x: FAIL or PASS?', 'NEEDS swordsman x: does FAIL abc1234 still stand?']) {
      assert.equal(doneLineProblem('swordsman', needs), null, needs);
      assert.equal(parseReviewDone(needs), null, needs);
    }
    for (const [line, want] of [
      ['PASS abc1234', { verdict: 'PASS', head: 'abc1234' }],
      ['DONE swordsman x: PASS abc1234', { verdict: 'PASS', head: 'abc1234' }],
      ['PASS abc1234 since def5678', { verdict: 'PASS', head: 'abc1234', since: 'def5678' }],
      ['FAIL abc1234: 2', { verdict: 'FAIL', head: 'abc1234' }],
      // A FAIL that can be read always counts, whatever follows it: unread, a newer PASS would clear it.
      ['FAIL abc1234 (def5678..abc1234): 2', { verdict: 'FAIL', head: 'abc1234', since: 'abc1234' }],
      ['FAIL abc1234: 2\nPASS abc1234', { verdict: 'FAIL', head: 'abc1234', since: 'abc1234' }],
    ]) {
      assert.deepEqual(parseReviewDone(line), want, line);
      assert.equal(doneLineProblem('swordsman', line), null, line);
    }
  });
  it('v1 386: no insertion into a valid line counts as a PASS or as a review a delta can rest on', () => {
    const lines = ['PASS abc1234', 'PASS abc1234 since def5678', 'DONE swordsman fr-1: PASS abc1234', 'DONE swordsman fr-1: PASS abc1234 since def5678',
      'FAIL abc1234', 'FAIL abc1234: 2', 'DONE swordsman fr-1: FAIL abc1234: 2 findings', 'DONE swordsman fr-1: FAIL abc1234 since def5678: 2',
      'NEEDS swordsman fr-1: which base?'];
    const control = ['\r', '\n', '\t'];
    const printable = ['~1', '^', '@{1}', '-dirty', ' word'];
    const covers = (r) => r !== null && (r.verdict === 'PASS' || r.since !== r.head);
    for (const line of lines) {
      assert.equal(doneLineProblem('swordsman', line), null, line);
      // The signer name, when there is one: a printable insertion there only spells another name.
      const name = /swordsman ([^:]+):/.exec(line);
      const from = name ? name.index + 'swordsman '.length : -1;
      const to = name ? from + name[1].length : -1;
      const boundaries = new Set([0, line.length, ...[...line.matchAll(/ |:/g)].flatMap((m) => [m.index, m.index + 1])]);
      const inName = name ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [];
      for (const at of new Set([...boundaries, ...inName])) {
        for (const extra of [...control, ...printable]) {
          if (printable.includes(extra) && at >= from && at <= to) continue;
          if (extra === ' word' && at === from - 1) continue; // the word lands before the name, so it is part of it
          const bad = line.slice(0, at) + extra + line.slice(at);
          assert.equal(covers(parseReviewDone(bad)), false, JSON.stringify(bad));
        }
      }
    }
  });
  it('reviewResults carries since on a readable delta review', () => {
    const entries = [
      { id: 'a', time: 't', caller: 'captain', callee: 'swordsman', ticket: '42', depth: 0, turns: null, result: null, model: 'm' },
      { id: 'a', time: 't', caller: 'captain', callee: 'swordsman', ticket: '42', depth: 0, turns: null, result: 'PASS abc1234 since def5678', model: 'm' },
    ];
    assert.equal(reviewResults(entries, '42').readable[0].since, 'def5678');
  });
});

// crew-visibility 01: the facts the board joins on. Every new field is optional.
import { startedLine } from '../kit/scripts/call-log.mjs';

describe('crew-visibility 01: the new optional call-line fields', () => {
  const base = { id: 'ab12', time: '2026-12-19T09:00:00.000Z', caller: 'helmsman', callee: 'shipwright', ticket: 'docs/plans/f/issues/27-x.md', depth: 0, turns: null };
  const extra = { harness: 'stub-harness', model: 'stub-1', rung: 'trial', host: 'host-1', pane: 'p_1', agent: 'v27-shipwright' };

  it('a line with the new fields builds and parses back', () => {
    const parsed = parseLine(buildLine({ ...base, ...extra }));
    assert.deepEqual(parsed, { ...base, result: null, ...extra });
    assert.equal(parseLine(buildLine({ ...base, started: '2026-12-19T09:00:05.000Z' })).started, '2026-12-19T09:00:05.000Z');
  });

  it('a line built without them has none of the new keys', () => {
    const parsed = parseLine(buildLine(base));
    for (const f of ['harness', 'rung', 'host', 'started', 'tokens', 'costUsd', 'quotaPct']) assert.ok(!(f in parsed), f);
  });

  it('a line from before this change still parses', () => {
    const old = '{"id":"a1","time":"2026-12-01T09:00:00.000Z","caller":"captain","callee":"sniper","ticket":"27","depth":0,"turns":12,"result":null,"name":"v27-sniper","model":"stub-1","provider":"stubco","pane":"p_1","agent":"v27-sniper"}';
    const parsed = parseLine(old);
    assert.equal(parsed.id, 'a1');
    assert.equal(parsed.ticket, '27');
    const oldest = '{"id":"a0","time":"t","caller":"captain","callee":"sniper","ticket":"27","depth":0,"turns":null,"result":"DONE sniper x: ok"}';
    assert.equal(parseLine(oldest).result, 'DONE sniper x: ok');
  });

  it('a new field of the wrong type is not a call-log line', () => {
    const raw = { ...base, result: null };
    for (const f of ['harness', 'rung', 'host', 'started']) {
      assert.equal(parseLine(JSON.stringify({ ...raw, [f]: 5 })), null, f);
    }
    for (const f of ['tokens', 'costUsd', 'quotaPct']) {
      assert.equal(parseLine(JSON.stringify({ ...raw, result: 'x', [f]: 'many' })), null, f);
      assert.equal(parseLine(JSON.stringify({ ...raw, result: 'x', [f]: -1 })), null, f);
      assert.equal(parseLine(JSON.stringify({ ...raw, result: 'x', [f]: null }))[f], null, f);
      assert.equal(parseLine(JSON.stringify({ ...raw, result: 'x', [f]: 1.5 }))[f], 1.5, f);
    }
  });
});

describe('crew-visibility 01: the started mark', () => {
  const start = { id: 'a', time: 't', caller: 'helmsman', callee: 'shipwright', ticket: 'docs/plans/f/issues/27-x.md', depth: 0, turns: null, result: null, name: 'v27-shipwright', model: 'stub-1', provider: 'stubco', harness: 'stub-harness', rung: 'trial', host: 'host-1', pane: 'p_1', agent: 'v27-shipwright' };

  it('is one more line for the same call id, with no result', () => {
    const mark = startedLine(start, 't1');
    assert.equal(mark.id, 'a');
    assert.equal(mark.started, 't1');
    assert.equal(mark.time, 't1');
    assert.equal(mark.result, null);
    assert.equal(mark.ticket, start.ticket);
    assert.equal(mark.callee, 'shipwright');
    assert.equal(mark.pane, 'p_1');
    assert.deepEqual(parseLine(JSON.stringify(mark)), mark);
  });

  it('keeps the latest renamed agent for the original pane and the first launch time', () => {
    const mark = startedLine(start, 't1');
    const renamed = { ...mark, time: 't2', agent: 'v27-shipwright-2' };
    const other = { ...renamed, pane: 'p_2', agent: 'other' };
    assert.deepEqual(openCalls([start, mark, renamed, other]), [
      { ...start, started: 't1', agent: 'v27-shipwright-2' },
    ]);
  });

  it('leaves the call open once and marks it started', () => {
    const entries = [start, startedLine(start, 't1')];
    const open = openCalls(entries);
    assert.equal(open.length, 1);
    assert.equal(open[0].id, 'a');
    assert.equal(open[0].started, 't1');
    assert.equal(open[0].time, 't');
    assert.equal(openCallsFor(entries, start.ticket).length, 1);
    assert.equal(chooseCall(entries, { ticket: start.ticket, callee: 'shipwright', caller: 'helmsman' }).call.started, 't1');
  });

  it('an open call with no started mark is assigned, never launched', () => {
    const open = openCalls([start]);
    assert.equal(open.length, 1);
    assert.ok(!('started' in open[0]));
  });

  it('a started call counts as one start, not two', () => {
    const entries = [start, startedLine(start, 't1')];
    assert.equal(countStarts(entries, { ticket: start.ticket, callee: 'shipwright' }), 1);
    const closed = [...entries, resultLine(openCalls(entries)[0], 'DONE shipwright x: ok', 't2')];
    assert.equal(countStarts(closed, { ticket: start.ticket, callee: 'shipwright' }), 1);
  });

  it('a result line closes a started call and keeps the mark', () => {
    const entries = [start, startedLine(start, 't1')];
    const done = resultLine(openCalls(entries)[0], 'DONE shipwright x: ok', 't2');
    assert.equal(done.started, 't1');
    assert.equal(done.harness, 'stub-harness');
    assert.equal(done.rung, 'trial');
    assert.equal(done.host, 'host-1');
    assert.deepEqual(openCalls([...entries, done]), []);
  });

  it('a started mark on a swordsman call still backs its review once', () => {
    const s = { ...start, callee: 'swordsman' };
    const entries = [s, startedLine(s, 't1'), resultLine(s, 'PASS abc1234', 't2')];
    const { readable, unreadable } = reviewResults(entries, s.ticket);
    assert.equal(readable.length, 1);
    assert.equal(unreadable, 0);
  });
});

describe('crew-visibility 01: a ticket logged as a path matches by its path', () => {
  const A = 'docs/plans/alpha/issues/27-x.md';
  const B = 'docs/plans/beta/issues/27-y.md';
  const e = (o) => ({ id: Math.random().toString(16), time: 't', caller: 'captain', callee: 'sniper', depth: 0, turns: null, result: null, ...o });

  it('two tickets with the same number in different plans are told apart by path', () => {
    const a = e({ id: 'a', ticket: A });
    const b = e({ id: 'b', ticket: B });
    const entries = [a, b];
    assert.deepEqual(openCallsFor(entries, A).map((x) => x.id), ['a']);
    assert.deepEqual(openCallsFor(entries, B).map((x) => x.id), ['b']);
    assert.equal(chooseCall(entries, { ticket: A, callee: 'sniper' }).call.id, 'a');
    assert.equal(chooseCall(entries, { ticket: B, callee: 'sniper' }).call.id, 'b');
    assert.equal(countStarts(entries, { ticket: A, callee: 'sniper' }), 1);
    assert.deepEqual(chooseCall(entries, { ticket: 'docs/plans/gamma/issues/27-z.md', callee: 'sniper' }), { call: null });
  });

  it('a leading ./ does not change a path', () => {
    assert.equal(chooseCall([e({ id: 'a', ticket: A })], { ticket: `./${A}`, callee: 'sniper' }).call.id, 'a');
  });

  it('a bare number never matches tickets in several plans', () => {
    const entries = [e({ id: 'a', ticket: A }), e({ id: 'b', ticket: B })];
    assert.deepEqual(openCallsFor(entries, '27'), []);
    assert.deepEqual(chooseCall(entries, { ticket: '27', callee: 'sniper' }), { call: null });
    assert.equal(countStarts(entries, { ticket: '27', callee: 'sniper' }), 0);
    assert.deepEqual(chooseCall(entries, { ticket: '27-x.md', callee: 'sniper' }), { call: null });
  });

  it('a bare number still matches when the log holds one path for it', () => {
    const entries = [e({ id: 'a', ticket: A }), e({ id: 'c', ticket: 'docs/plans/beta/issues/28-y.md' })];
    assert.equal(chooseCall(entries, { ticket: '27', callee: 'sniper' }).call.id, 'a');
    assert.equal(chooseCall(entries, { ticket: '027', callee: 'sniper' }).call.id, 'a');
  });

  it('a legacy line that holds only a number still matches, by number', () => {
    const legacy = e({ id: 'old', ticket: '27' });
    const entries = [legacy, e({ id: 'b', ticket: B })];
    assert.deepEqual(openCallsFor(entries, A).map((x) => x.id), ['old']);
    assert.deepEqual(openCallsFor(entries, B).map((x) => x.id), ['old', 'b']);
    assert.equal(countStarts(entries, { ticket: A, callee: 'sniper' }), 1);
    assert.deepEqual(openCallsFor([legacy], '27').map((x) => x.id), ['old']);
    assert.deepEqual(openCallsFor([e({ id: 'f', ticket: '27-x.md' })], A).map((x) => x.id), ['f']);
  });

  it('reviews, builders and headless runs are told apart by path too', () => {
    const run = (id, ticket, callee, model) => {
      const s = e({ id, ticket, callee, model, provider: 'stubco' });
      return [s, resultLine(s, callee === 'swordsman' ? 'PASS abc1234' : 'DONE shipwright x: ok', 't2')];
    };
    const entries = [...run('a', A, 'swordsman', 'm-a'), ...run('b', B, 'swordsman', 'm-b'), ...run('c', A, 'shipwright', 'm-c'), ...run('d', B, 'shipwright', 'm-d')];
    assert.deepEqual(reviewResults(entries, A).readable.map((r) => r.model), ['m-a']);
    assert.deepEqual(reviewResults(entries, B).readable.map((r) => r.model), ['m-b']);
    assert.deepEqual(buildersOf(entries, A).map((r) => r.model), ['m-c']);
    assert.deepEqual(reviewResults(entries, '27').readable, []);
    assert.deepEqual(buildersOf(entries, '27'), []);
    const h = [e({ id: 'h1', ticket: A, result: 'headless: /x' }), e({ id: 'h2', ticket: B, result: 'headless: /y' })];
    assert.equal(findHeadlessCall(h, { ticket: A, callee: 'sniper' }).id, 'h1');
    assert.equal(findHeadlessCall(h, { ticket: B, callee: 'sniper' }).id, 'h2');
  });
});

describe('crew-visibility 01: the result line carries the cost fields', () => {
  const start = { id: 'a', time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: null, result: null };

  it('each is null when not given', () => {
    const done = resultLine(start, 'DONE sniper x: ok', 't2');
    assert.equal(done.tokens, null);
    assert.equal(done.costUsd, null);
    assert.equal(done.quotaPct, null);
    const some = resultLine(start, 'DONE sniper x: ok', 't2', { tokens: 1200 });
    assert.equal(some.tokens, 1200);
    assert.equal(some.costUsd, null);
    assert.equal(some.quotaPct, null);
  });

  it('carries what it is given, and the line parses back', () => {
    const done = resultLine(start, 'DONE sniper x: ok', 't2', { tokens: 1200, costUsd: 0.42, quotaPct: 3 });
    assert.equal(done.tokens, 1200);
    assert.equal(done.costUsd, 0.42);
    assert.equal(done.quotaPct, 3);
    assert.deepEqual(parseLine(JSON.stringify(done)), done);
  });
});

describe('ticket 65: an open call under another spelling of the same file', () => {
  const KEY = 'docs/plans/x/issues/05-a.md';
  const open = (id, ticket, extra = {}) => ({ id, time: 't', caller: 'captain', callee: 'swordsman', ticket, depth: 0, turns: null, result: null, ...extra });
  const keyOf = (p) => (p === `../wt/${KEY}` ? KEY : null);

  it('finds the open call whose logged spelling resolves to the asked key, beside one under the key itself', () => {
    const entries = [open('a', `../wt/${KEY}`, { name: 'one' }), open('b', KEY, { name: 'two' })];
    assert.equal(chooseCall(entries.slice(0, 1), { ticket: KEY, callee: 'swordsman', keyOf }).call.id, 'a');
    assert.equal(chooseCall(entries, { ticket: KEY, callee: 'swordsman', signed: 'one', keyOf }).call.id, 'a');
  });
  it('skips a closed call, another callee, another caller and a spelling that names another file', () => {
    const entries = [
      open('a', `../wt/${KEY}`), open('a', `../wt/${KEY}`, { result: 'PASS x' }),
      open('b', `../wt/${KEY}`, { callee: 'sniper' }),
      open('d', '../wt/docs/plans/x/issues/06-b.md'),
    ];
    assert.deepEqual(chooseCall(entries, { ticket: KEY, callee: 'swordsman', keyOf }), { call: null });
    const other = open('c', `../wt/${KEY}`, { caller: 'helmsman' });
    assert.match(chooseCall([...entries, other], { ticket: KEY, callee: 'swordsman', keyOf }).refusal, /--caller helmsman/);
  });
  it('a bare number is no spelling of a file', () => {
    assert.deepEqual(chooseCall([open('a', '6')], { ticket: '5', callee: 'swordsman', keyOf: () => '5' }), { call: null });
  });
});

describe('ticket 65: the reconciler finds a call started under the canonical key', () => {
  it('an open call logged under the path from the worktree top is the ticket\'s open call', async () => {
    const { reconcile } = await import('../kit/scripts/reconcile.mjs');
    const p = 'docs/plans/x/issues/05-a.md';
    const call = parseLine(buildLine({ id: 'c1', time: '2026-12-19T11:00:00.000Z', caller: 'helmsman', callee: 'shipwright', ticket: p, depth: 0, host: 'h' }));
    const snap = reconcile({ tickets: [{ path: p, status: 'ready-for-agent' }], calls: [call], claims: [], agents: [], now: '2026-12-19T12:00:00.000Z', host: 'h' });
    assert.ok(snap.rows.some((r) => r.call === 'c1'), JSON.stringify(snap.rows));
  });
});

it('a line carries the effort its start asked for, and the started and result lines copy it (crew-habits 11)', () => {
  const start = parseLine(buildLine({ id: 'e1', time: 't', caller: 'captain', callee: 'shipwright', ticket: '27', depth: 0, model: 'm', effort: 'medium' }));
  assert.equal(start.effort, 'medium');
  assert.equal(startedLine(start).effort, 'medium');
  assert.equal(resultLine(start, 'DONE shipwright x: built').effort, 'medium');
  assert.equal('effort' in parseLine(buildLine({ id: 'e2', time: 't', caller: 'captain', callee: 'cook', ticket: '27', depth: 0 })), false);
  assert.equal(parseLine(JSON.stringify({ ...start, effort: 3 })), null);
});
