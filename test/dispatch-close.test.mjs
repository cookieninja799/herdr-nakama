import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decidePaneClose, transcriptPath, herdr, parseDispatchArgs } from '../kit/scripts/dispatch-core.mjs';
import { buildLine, parseLine, resultLine, reviewResults } from '../kit/scripts/call-log.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');

// ---- the pure decider ------------------------------------------------------

const call = { id: 'a1', callee: 'sniper', ticket: '27', pane: 'w1:p7', agent: 'fe27-usopp' };
const agents = [{ pane_id: 'w1:p7', name: 'fe27-usopp' }, { pane_id: 'w1:p8', name: 'fe27-zoro' }];
const ask = (over = {}) => decidePaneClose({ call, agents, ownPane: '', keepPane: false, dryRun: false, ...over });

describe('decidePaneClose (pure)', () => {
  it('closes a pane Herdr still shows holding the recorded agent name', () => {
    assert.equal(ask().action, 'close');
    assert.equal(ask().pane, 'w1:p7');
  });
  it('no pane recorded: skips silently', () => {
    for (const c of [{ ...call, pane: undefined }, { ...call, agent: undefined }, { ...call, pane: undefined, agent: undefined }]) {
      const d = ask({ call: c });
      assert.equal(d.action, 'skip');
      assert.equal(d.say, null);
    }
    assert.equal(ask({ call: null }).action, 'skip');
  });
  it('pane gone: skips and says so', () => {
    const d = ask({ agents: [{ pane_id: 'w1:p8', name: 'fe27-zoro' }] });
    assert.equal(d.action, 'skip');
    assert.match(d.say, /w1:p7/);
    assert.match(d.say, /gone|no longer/);
  });
  it('agent name changed: skips and says so, even when the name is missing', () => {
    const d = ask({ agents: [{ pane_id: 'w1:p7', name: 'fe27-other' }] });
    assert.equal(d.action, 'skip');
    assert.match(d.say, /name/);
    const d2 = ask({ agents: [{ pane_id: 'w1:p7' }] });
    assert.equal(d2.action, 'skip');
    assert.match(d2.say, /name/);
  });
  it('own pane (HERDR_PANE_ID): skips; an empty HERDR_PANE_ID matches nothing', () => {
    const d = ask({ ownPane: 'w1:p7' });
    assert.equal(d.action, 'skip');
    assert.match(d.say, /own pane|this command/);
    assert.equal(ask({ ownPane: '' }).action, 'close');
    assert.equal(ask({ ownPane: undefined }).action, 'close');
    assert.equal(ask({ ownPane: 'w1:p8' }).action, 'close');
  });
  it('--keep-pane: skips', () => {
    const d = ask({ keepPane: true });
    assert.equal(d.action, 'skip');
    assert.match(d.say, /keep-pane/);
  });
  it('dry run: says what it would close, needs no agent list', () => {
    const d = ask({ dryRun: true, agents: null });
    assert.equal(d.action, 'would-close');
    assert.match(d.say, /w1:p7/);
    assert.match(d.say, /fe27-usopp/);
  });
  it('dry run still skips a call with no pane, the own pane and --keep-pane', () => {
    assert.equal(ask({ dryRun: true, agents: null, call: { ...call, pane: undefined } }).action, 'skip');
    assert.equal(ask({ dryRun: true, agents: null, ownPane: 'w1:p7' }).action, 'skip');
    assert.equal(ask({ dryRun: true, agents: null, keepPane: true }).action, 'skip');
  });
  it('an unreadable agent list skips with a line', () => {
    const d = ask({ agents: null });
    assert.equal(d.action, 'skip');
    assert.ok(d.say);
  });
});

describe('Herdr command builders and the transcript path', () => {
  it('pane close and pane read are positional with a fixed line count', () => {
    assert.deepEqual(herdr.paneClose({ pane: 'w1:p7' }), ['pane', 'close', 'w1:p7']);
    const read = herdr.paneRead({ pane: 'w1:p7' });
    assert.deepEqual(read.slice(0, 4), ['pane', 'read', '--source', 'recent-unwrapped']);
    assert.equal(read.at(-1), 'w1:p7');
    assert.ok(read.includes('--lines'));
    assert.match(read[read.indexOf('--lines') + 1], /^\d+$/);
  });
  it('transcriptPath is <what>/<agent>.txt, and refuses a name that could leave the folder', () => {
    assert.equal(transcriptPath('fe27-usopp'), 'fe27/fe27-usopp.txt');
    assert.equal(transcriptPath('ticket-27'), 'ticket/ticket-27.txt');
    assert.equal(transcriptPath('../x'), null);
    assert.equal(transcriptPath('a/b'), null);
    assert.equal(transcriptPath(''), null);
  });
  it('--keep-pane is a boolean flag', () => {
    assert.equal(parseDispatchArgs(['--log-result', '27', 'sniper', 'x', '--keep-pane']).keepPane, true);
    assert.equal(parseDispatchArgs(['--log-result', '27', 'sniper', 'x']).keepPane, false);
    assert.deepEqual(parseDispatchArgs(['--log-result', '27', 'sniper', 'x', '--keep-pane']).unknown, []);
  });
});

describe('call log: pane and agent fields', () => {
  const base = { id: 'a', time: 't', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0 };
  it('buildLine writes pane and agent when given, and not otherwise', () => {
    const l = JSON.parse(buildLine({ ...base, pane: 'w1:p7', agent: 'fe27-usopp' }));
    assert.equal(l.pane, 'w1:p7');
    assert.equal(l.agent, 'fe27-usopp');
    const bare = JSON.parse(buildLine(base));
    assert.ok(!('pane' in bare) && !('agent' in bare));
  });
  it('a line without them still parses; a non-text one does not', () => {
    assert.ok(parseLine(buildLine(base)));
    assert.equal(parseLine(buildLine({ ...base, pane: 'w1:p7', agent: 'x' })).pane, 'w1:p7');
    assert.equal(parseLine(JSON.stringify({ ...JSON.parse(buildLine(base)), pane: 7 })), null);
    assert.equal(parseLine(JSON.stringify({ ...JSON.parse(buildLine(base)), agent: 7 })), null);
  });
  it('a result line copies them from its start', () => {
    const r = resultLine({ ...base, turns: null, pane: 'w1:p7', agent: 'fe27-usopp' }, 'DONE');
    assert.equal(r.pane, 'w1:p7');
    assert.equal(r.agent, 'fe27-usopp');
  });
});

// ---- the wiring, against a fake Herdr runner -------------------------------

function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

function fixture() {
  const root = makeTempRoot('nakama-close-');
  git(root, 'init', '-q');
  mkdirSync(join(root, 'docs/agents'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify({ roles: {}, calls: {} }));
  const tag = root.split('/').pop();
  const log = join(root, '..', `${tag}-herdr.log`);
  const bin = join(root, '..', `${tag}-herdr.mjs`);
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const e = process.env;
if (a[0] === 'agent' && a[1] === 'list') console.log(e.STUB_AGENTS ?? '{"result":{"agents":[]}}');
else if (a[0] === 'pane' && a[1] === 'read') {
  if (e.STUB_READ_FAIL) { console.error('{"error":{"code":"pane_not_found"}}'); process.exit(1); }
  console.log(e.STUB_PANE_TEXT ?? 'pane text line 1\\npane text line 2');
} else if (a[0] === 'pane' && a[1] === 'close') {
  if (e.STUB_CLOSE_FAIL) { console.error('{"error":{"code":"pane_not_found"}}'); process.exit(1); }
  console.log('{"result":{"type":"ok"}}');
} else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, bin, log, logFile: join(root, '.git', 'calls.jsonl') };
}

const agentsJson = (list) => JSON.stringify({ result: { agents: list } });
const seed = (f, lines) => writeFileSync(f.logFile, lines.map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })).join('\n') + '\n');
const logged = (f) => readFileSync(f.logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const herdrCalls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const closes = (f) => herdrCalls(f).filter((c) => c[0] === 'pane' && c[1] === 'close');
const reads = (f) => herdrCalls(f).filter((c) => c[0] === 'pane' && c[1] === 'read');

function run(f, argv, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, ...extraEnv },
  });
}

const START = { id: 's1', callee: 'sniper', ticket: '27', result: null, pane: 'w1:p7', agent: 'fe27-usopp' };
const HOLDING = agentsJson([{ pane_id: 'w1:p7', name: 'fe27-usopp' }, { pane_id: 'w1:p8', name: 'fe27-zoro' }]);
const LOG = ['--log-result', '27', 'sniper', 'DONE sniper fe27-usopp: ok'];

describe('--log-result closes the pane it started', () => {
  it('uses the marked caller for lookup and refuses a different caller before closing', () => {
    const f = fixture();
    seed(f, [{ ...START, caller: 'shipwright', depth: 1 }]);
    const env = { NAKAMA_ROLE: 'shipwright', NAKAMA_DEPTH: '1', STUB_AGENTS: HOLDING };
    const refused = run(f, [...LOG, '--caller', 'captain'], env);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /--caller.*mark/);
    assert.equal(logged(f).length, 1);
    assert.deepEqual(closes(f), []);
    const r = run(f, LOG, env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 's1');
    assert.equal(closes(f).length, 1);
  });

  it('writes the result line, then closes exactly that pane', () => {
    const f = fixture();
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: HOLDING });
    assert.equal(r.status, 0, r.stderr);
    const last = logged(f).at(-1);
    assert.equal(last.id, 's1');
    assert.match(last.result, /^DONE sniper/);
    assert.deepEqual(closes(f), [['pane', 'close', 'w1:p7']]);
    assert.ok(!herdrCalls(f).some((c) => c[0] === 'tab' && c[1] === 'close'));
  });
  it('a start line with no pane and agent still closes its call, and calls no Herdr', () => {
    const f = fixture();
    seed(f, [{ id: 's2', callee: 'sniper', ticket: '27', result: null }]);
    const r = run(f, LOG, { STUB_AGENTS: HOLDING });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 's2');
    assert.equal(herdrCalls(f).length, 0);
    assert.doesNotMatch(r.stdout, /pane/);
  });
  it('a headless run and a subagent line close no pane', () => {
    const f = fixture();
    seed(f, [{ id: 'h1', callee: 'sniper', ticket: '27', result: 'headless: /x.out' }]);
    assert.equal(run(f, LOG, { STUB_AGENTS: HOLDING }).status, 0);
    const g = fixture();
    seed(g, [{ id: 'z', callee: 'cook', ticket: '9', result: null, pane: 'w1:p7', agent: 'fe27-usopp' }]);
    assert.equal(run(g, LOG, { STUB_AGENTS: HOLDING }).status, 0);
    assert.equal(herdrCalls(f).length, 0);
    assert.equal(herdrCalls(g).length, 0);
  });
  it('pane gone: result written, no close, one stdout line', () => {
    const f = fixture();
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: agentsJson([{ pane_id: 'w1:p8', name: 'fe27-zoro' }]) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 's1');
    assert.equal(closes(f).length, 0);
    assert.match(r.stdout, /w1:p7/);
  });
  it('agent name changed: never closes the reused pane', () => {
    const f = fixture();
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: agentsJson([{ pane_id: 'w1:p7', name: 'fe27-other' }]) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(closes(f).length, 0);
    assert.match(r.stdout, /name/);
  });
  it('own pane via HERDR_PANE_ID: never closed', () => {
    const f = fixture();
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: HOLDING, HERDR_PANE_ID: 'w1:p7' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(closes(f).length, 0);
    assert.equal(logged(f).at(-1).id, 's1');
  });
  it('another pane in HERDR_PANE_ID does not stop the close', () => {
    const f = fixture();
    seed(f, [START]);
    run(f, LOG, { STUB_AGENTS: HOLDING, HERDR_PANE_ID: 'w1:p8' });
    assert.equal(closes(f).length, 1);
  });
  it('--keep-pane: result written, no Herdr call at all', () => {
    const f = fixture();
    seed(f, [START]);
    const r = run(f, [...LOG, '--keep-pane'], { STUB_AGENTS: HOLDING });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 's1');
    assert.equal(herdrCalls(f).length, 0);
  });
  it('--dry-run: zero Herdr calls, nothing logged, says what it would close', () => {
    const f = fixture();
    seed(f, [START]);
    const r = run(f, [...LOG, '--dry-run'], { STUB_AGENTS: HOLDING });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(herdrCalls(f).length, 0);
    assert.equal(logged(f).length, 1);
    assert.match(r.stdout, /would close/);
    assert.match(r.stdout, /w1:p7/);
  });
  it('a Herdr refusal to close: result still written, one line, exit 0', () => {
    const f = fixture();
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: HOLDING, STUB_CLOSE_FAIL: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 's1');
    assert.match(r.stdout, /could not close/);
    assert.equal(r.stdout.trim().split('\n').filter((l) => /close/.test(l)).length, 1);
  });
  it('an agent list Herdr refuses: result written, exit 0, no close', () => {
    const f = fixture();
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: 'not json' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(closes(f).length, 0);
  });
});

describe('v1 194: --log-result closes the call the done line names', () => {
  const A = { id: 'a', callee: 'swordsman', ticket: '27', result: null, name: 'rev-a', model: 'model-a', pane: 'w1:p7', agent: 'fe27-zoro' };
  const B = { ...A, id: 'b', name: 'rev-b', model: 'model-b', pane: 'w1:p8', agent: 'fe27-zoro-2' };
  const LIVE = { STUB_AGENTS: agentsJson([{ pane_id: 'w1:p7', name: 'fe27-zoro' }, { pane_id: 'w1:p8', name: 'fe27-zoro-2' }]) };
  const log = (f, done, ...flags) => run(f, ['--log-result', '27', 'swordsman', done, ...flags], LIVE);
  /** Refused: non-zero, nothing written, no Herdr call. Returns the message. */
  function refused(f, done, ...flags) {
    const before = readFileSync(f.logFile, 'utf8');
    const r = log(f, done, ...flags);
    assert.notEqual(r.status, 0, r.stdout);
    assert.equal(readFileSync(f.logFile, 'utf8'), before);
    assert.equal(herdrCalls(f).length, 0);
    return r.stderr;
  }

  it('two reviewers open: the signer\'s call, model and pane, whichever is newer', () => {
    for (const [lines, name] of [[[A, B], 'rev-a'], [[B, A], 'rev-a'], [[A, B], 'rev-b'], [[B, A], 'rev-b']]) {
      const f = fixture();
      seed(f, lines);
      const want = name === 'rev-a' ? A : B;
      const r = log(f, `DONE swordsman ${name}: PASS abc1234`);
      assert.equal(r.status, 0, r.stderr);
      const last = logged(f).at(-1);
      assert.deepEqual([last.id, last.model], [want.id, want.model]);
      assert.deepEqual(closes(f), [['pane', 'close', want.pane]]);
    }
  });
  it('two calls with one name: refused with both listed; --name <agent> picks one', () => {
    const f = fixture();
    seed(f, [{ ...A, name: 'ticket-27' }, { ...B, name: 'ticket-27' }]);
    const said = refused(f, 'DONE swordsman ticket-27: PASS abc1234');
    for (const c of [A, B]) assert.match(said, new RegExp(`agent ${c.agent}, pane ${c.pane}`));
    assert.match(said, /--name/);
    const r = log(f, 'DONE swordsman ticket-27: PASS abc1234', '--name', 'fe27-zoro');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 'a');
    assert.deepEqual(closes(f), [['pane', 'close', 'w1:p7']]);
  });
  it('a second line from an ended call never closes the live call that shares its name', () => {
    const f = fixture();
    seed(f, [{ ...A, name: 'ticket-27' }, { ...B, name: 'ticket-27' }]);
    const first = log(f, 'DONE swordsman ticket-27: FAIL abc1234: 1', '--name', 'fe27-zoro', '--keep-pane');
    assert.equal(first.status, 0, first.stderr);
    const said = refused(f, 'DONE swordsman ticket-27: PASS abc1234');
    assert.match(said, /already ended/);
    assert.match(said, new RegExp(`agent ${B.agent}, pane ${B.pane}`));
    const r = log(f, 'DONE swordsman ticket-27: PASS abc1234', '--name', B.agent);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, B.id);
    assert.deepEqual(closes(f), [['pane', 'close', B.pane]]);
  });
  it('a done line signed by another role: refused, with a call open or not', () => {
    const f = fixture();
    seed(f, [{ ...A, callee: 'shipwright' }]);
    const before = readFileSync(f.logFile, 'utf8');
    for (const callee of ['shipwright', 'cook']) {
      const r = run(f, ['--log-result', '27', callee, 'DONE swordsman rev-a: PASS abc1234'], LIVE);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /signed by swordsman/);
      assert.equal(readFileSync(f.logFile, 'utf8'), before);
      assert.equal(herdrCalls(f).length, 0);
    }
  });
  it('a forgotten --caller: refused, and the message names the caller', () => {
    const f = fixture();
    seed(f, [{ ...A, caller: 'helmsman' }]);
    assert.match(refused(f, 'DONE swordsman rev-a: PASS abc1234'), /--caller helmsman/);
  });
  it('(guard) one open call and a result that names no agent still closes it and its pane', () => {
    const f = fixture();
    seed(f, [A]);
    assert.equal(log(f, 'PASS abc1234').status, 0);
    assert.equal(logged(f).at(-1).id, 'a');
    assert.deepEqual(closes(f), [['pane', 'close', 'w1:p7']]);
  });
});

describe('--log-result saves the pane text first when the common git dir has transcripts/', () => {
  it('with the folder: reads then closes, and the file holds the text', () => {
    const f = fixture();
    mkdirSync(join(f.root, '.git', 'transcripts'));
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: HOLDING });
    assert.equal(r.status, 0, r.stderr);
    const file = join(f.root, '.git', 'transcripts', 'fe27', 'fe27-usopp.txt');
    assert.match(readFileSync(file, 'utf8'), /pane text line 1/);
    const order = herdrCalls(f).map((c) => `${c[0]} ${c[1]}`);
    assert.ok(order.indexOf('pane read') < order.indexOf('pane close'));
    assert.equal(closes(f).length, 1);
  });
  it('two saves under one transcript name keep both texts', () => {
    const f = fixture();
    mkdirSync(join(f.root, '.git', 'transcripts'));
    for (const [id, text] of [['s1', 'first run'], ['s2', 'second run'], ['s3', 'third run']]) {
      seed(f, [{ ...START, id }]);
      const r = run(f, LOG, { STUB_AGENTS: HOLDING, STUB_PANE_TEXT: text });
      assert.equal(r.status, 0, r.stderr);
    }
    const dir = join(f.root, '.git', 'transcripts', 'fe27');
    const read = (name) => readFileSync(join(dir, name), 'utf8');
    assert.equal(read('fe27-usopp.txt'), 'first run\n');
    assert.equal(read('fe27-usopp.2.txt'), 'second run\n');
    assert.equal(read('fe27-usopp.3.txt'), 'third run\n');
    assert.equal(closes(f).length, 3);
  });
  it('an empty read with exit 0 replaces no saved text, adds no file and keeps the pane open', () => {
    const f = fixture();
    const dir = join(f.root, '.git', 'transcripts', 'fe27');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fe27-usopp.txt'), 'saved before\n');
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: HOLDING, STUB_PANE_TEXT: '' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dir, 'fe27-usopp.txt'), 'utf8'), 'saved before\n');
    assert.deepEqual(readdirSync(dir), ['fe27-usopp.txt']);
    assert.equal(closes(f).length, 0);
    assert.match(r.stdout, /kept it open/);
  });
  it('without the folder: nothing is read or saved, the pane still closes', () => {
    const f = fixture();
    seed(f, [START]);
    run(f, LOG, { STUB_AGENTS: HOLDING });
    assert.equal(reads(f).length, 0);
    assert.ok(!existsSync(join(f.root, '.git', 'transcripts')));
    assert.equal(closes(f).length, 1);
  });
  it('from a linked worktree, the save goes to the common dir, not <worktree>/.git', () => {
    const f = fixture();
    git(f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
    const wt = join(f.root, '..', `${f.root.split('/').pop()}-wt`);
    git(f.root, 'worktree', 'add', '-q', '-b', 'wt', wt);
    mkdirSync(join(f.root, '.git', 'transcripts'));
    seed(f, [START]);
    mkdirSync(join(wt, 'docs/agents'), { recursive: true });
    writeFileSync(join(wt, 'docs/agents/staffing.json'), JSON.stringify({ roles: {}, calls: {} }));
    const r = run({ ...f, root: wt }, LOG, { STUB_AGENTS: HOLDING });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(f.root, '.git', 'transcripts', 'fe27', 'fe27-usopp.txt')));
    assert.equal(closes(f).length, 1);
  });
  it('a failed read keeps the pane open and says so; the result is still written', () => {
    const f = fixture();
    mkdirSync(join(f.root, '.git', 'transcripts'));
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: HOLDING, STUB_READ_FAIL: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(closes(f).length, 0);
    assert.equal(logged(f).at(-1).id, 's1');
    assert.match(r.stdout, /kept it open/);
  });
  it('a failed write keeps the pane open and says so', () => {
    const f = fixture();
    mkdirSync(join(f.root, '.git', 'transcripts'));
    // A file where the <what> folder must go: the write cannot succeed.
    writeFileSync(join(f.root, '.git', 'transcripts', 'fe27'), 'in the way');
    seed(f, [START]);
    const r = run(f, LOG, { STUB_AGENTS: HOLDING });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(closes(f).length, 0);
    assert.match(r.stdout, /kept it open/);
  });
  it('--keep-pane saves nothing', () => {
    const f = fixture();
    mkdirSync(join(f.root, '.git', 'transcripts'));
    seed(f, [START]);
    run(f, [...LOG, '--keep-pane'], { STUB_AGENTS: HOLDING });
    assert.equal(reads(f).length, 0);
  });
});

describe('v1 300: a swordsman line under a name the log does not know', () => {
  const OPEN = { id: 'a', callee: 'swordsman', ticket: '27', result: null, name: 'ticket-27', model: 'model-a', pane: 'w1:p7', agent: 'fe27-zoro' };
  const RUN = { ...OPEN, id: 'h', pane: undefined, agent: undefined, result: 'headless: /x.out' };
  const LIVE = { STUB_AGENTS: agentsJson([{ pane_id: 'w1:p7', name: 'fe27-zoro' }]) };
  const DONE = 'DONE swordsman quick-look: PASS abc1234';

  /** Refused with nothing written and no Herdr call; returns the command the message prints. */
  function refusedWith(f, ...argv) {
    const before = readFileSync(f.logFile, 'utf8');
    const r = run(f, argv, LIVE);
    assert.notEqual(r.status, 0, r.stdout);
    assert.equal(readFileSync(f.logFile, 'utf8'), before);
    assert.equal(herdrCalls(f).length, 0);
    assert.ok(r.stderr.includes(argv[3].split(":")[0].split(" ").slice(2).join(" ")), r.stderr);
    const command = r.stderr.split('\n').map((l) => l.trim()).find((l) => l.startsWith('node '));
    assert.ok(command, r.stderr);
    return command;
  }
  /** Runs the printed command as it stands, in a shell. */
  function paste(f, command) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
    return spawnSync('sh', ['-c', command], { encoding: 'utf8', cwd: f.root, env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, ...LIVE } });
  }

  it('an open reviewer: refused, and the printed command closes it as a review', () => {
    const f = fixture();
    seed(f, [OPEN]);
    const command = refusedWith(f, '--log-result', '27', 'swordsman', DONE);
    assert.match(command, /--name fe27-zoro$/);
    const r = paste(f, command);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 'a');
    assert.deepEqual(closes(f), [['pane', 'close', 'w1:p7']]);
    assert.deepEqual(reviewResults(logged(f), '27').readable.map((x) => [x.verdict, x.model]), [['PASS', 'model-a']]);
  });
  it('a headless review with no result yet: refused, and the printed command closes it as a review', () => {
    const f = fixture();
    seed(f, [RUN]);
    const command = refusedWith(f, '--log-result', '27', 'swordsman', DONE);
    assert.match(command, /--name ticket-27$/);
    const r = paste(f, command);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 'h');
    assert.deepEqual(reviewResults(logged(f), '27').readable.map((x) => x.verdict), ['PASS']);
  });
  for (const signed of ['quick look', 'quick-look (subagent)']) {
    for (const [kind, call, use] of [['an open reviewer', OPEN, 'fe27-zoro'], ['a headless review', RUN, 'ticket-27']]) {
      it(`${kind}, signed "${signed}": refused, and the printed command closes it as a review`, () => {
        const f = fixture();
        seed(f, [call]);
        const command = refusedWith(f, '--log-result', '27', 'swordsman', `DONE swordsman ${signed}: PASS abc1234`);
        assert.ok(command.endsWith(`--name ${use}`), command);
        const r = paste(f, command);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(logged(f).at(-1).id, call.id);
        assert.deepEqual(reviewResults(logged(f), '27').readable.map((x) => x.verdict), ['PASS']);
      });
    }
  }
  for (const [kind, start, signer] of [['pane', OPEN, OPEN.agent], ['headless', RUN, RUN.name]]) {
    it(`v1 460: a restarted ${kind} reviewer needs confirmation for a reused signature`, () => {
      const f = fixture();
      const done = `DONE swordsman ${signer}: PASS abc1234`;
      seed(f, [start, { ...start, result: done }, { ...start, id: 'next', model: 'model-b' }]);
      const command = refusedWith(f, '--log-result', '27', 'swordsman', done);
      assert.deepEqual(reviewResults(logged(f), '27').readable.map(x => x.model), ['model-a']);
      assert.ok(command.endsWith(`--name ${signer}`), command);
      const r = paste(f, command);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(logged(f).at(-1).id, 'next');
      assert.deepEqual(closes(f), start.pane ? [['pane', 'close', start.pane]] : []);
    });
  }
  it('v1 460: repeated brief signature prints a working headless retry', () => {
    const f = fixture();
    seed(f, [OPEN, { ...OPEN, result: DONE }, { ...RUN, name: 'retry', model: 'model-b' }]);
    const command = refusedWith(f, '--log-result', '27', 'swordsman', DONE);
    assert.match(command, /--name retry$/);
    const r = paste(f, command);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, RUN.id);
  });
  it('v1 460: explicit --name may reuse an earlier brief signature on a fresh bare PASS', () => {
    const f = fixture();
    seed(f, [RUN, { ...RUN, result: DONE }, { ...OPEN, name: 'quick-look' }]);
    const r = run(f, ['--log-result', '27', 'swordsman', 'PASS def4567', '--name', 'quick-look'], LIVE);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, OPEN.id);
    assert.equal(closes(f).length, 1);
  });
  it('v1 460: an earlier brief signature cannot automatically select a new reviewer by name', () => {
    const f = fixture();
    seed(f, [RUN, { ...RUN, result: DONE }, { ...OPEN, name: 'quick-look' }]);
    const command = refusedWith(f, '--log-result', '27', 'swordsman', DONE);
    assert.match(command, /--name fe27-zoro$/);
  });
  for (const agent of ['builder', 'other']) {
    it(`v1 460: a repeated shipwright brief signature with agent ${agent}`, () => {
      const f = fixture();
      const old = { ...OPEN, callee: 'shipwright', agent: 'builder' };
      const done = 'DONE shipwright x: built';
      seed(f, [old, { ...old, result: done }, { ...old, agent, id: 'next' }]);
      if (agent === 'builder') {
        const command = refusedWith(f, '--log-result', '27', 'shipwright', done);
        assert.match(command, /--name builder$/);
      } else {
        const r = run(f, ['--log-result', '27', 'shipwright', done]);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(logged(f).at(-1).id, 'next');
      }
    });
  }
  it('v1 460: a different spelling of the ended ticket cannot hide a replay', () => {
    const f = fixture();
    const ticket = 'docs/plans/example/issues/27-review.md';
    mkdirSync(join(f.root, 'docs/plans/example/issues'), { recursive: true });
    writeFileSync(join(f.root, ticket), '# Review');
    const old = { ...OPEN, ticket: join(f.root, ticket) };
    const done = 'DONE swordsman fe27-zoro: PASS abc1234';
    seed(f, [old, { ...old, result: done }, { ...OPEN, ticket, id: 'next' }]);
    refusedWith(f, '--log-result', ticket, 'swordsman', done);
  });
  it('v1 460: the restarted reviewer can sign with its fresh call name', () => {
    const f = fixture();
    seed(f, [OPEN, { ...OPEN, result: 'DONE swordsman fe27-zoro: PASS abc1234' },
      { ...OPEN, id: 'next', name: 'retry', model: 'model-b' }]);
    const r = run(f, ['--log-result', '27', 'swordsman', 'DONE swordsman retry: PASS def4567'], LIVE);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(f).at(-1).id, 'next');
    assert.deepEqual(closes(f), [['pane', 'close', OPEN.pane]]);
  });
  it('the printed command keeps the flags given and quotes the line for the shell', () => {
    const f = fixture();
    seed(f, [{ ...OPEN, caller: 'navigator' }]);
    const done = "DONE swordsman quick-look: FAIL abc1234: 1, it's `$HOME`";
    const r = paste(f, refusedWith(f, '--log-result', '27', 'swordsman', done, '--caller', 'navigator', '--keep-pane'));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([logged(f).at(-1).id, logged(f).at(-1).result], ['a', done]);
    assert.equal(closes(f).length, 0);
  });
  it('a call with no name recorded: refused, and told to log the line without a name', () => {
    const f = fixture();
    seed(f, [{ ...OPEN, name: undefined, pane: undefined, agent: undefined }]);
    const before = readFileSync(f.logFile, 'utf8');
    const r = run(f, ['--log-result', '27', 'swordsman', DONE], LIVE);
    assert.notEqual(r.status, 0);
    assert.equal(readFileSync(f.logFile, 'utf8'), before);
    assert.match(r.stderr, /without a name/);
  });
  it('(guard) the call\'s name, its agent name and a line with no name still close it', () => {
    for (const done of ['DONE swordsman ticket-27: PASS abc1234', 'DONE swordsman fe27-zoro: PASS abc1234', 'PASS abc1234']) {
      const f = fixture();
      seed(f, [OPEN]);
      const r = run(f, ['--log-result', '27', 'swordsman', done], LIVE);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(logged(f).at(-1).id, 'a');
      assert.equal(closes(f).length, 1);
    }
  });
  it('(guard) with no call open the line is logged, and is no review', () => {
    const f = fixture();
    seed(f, [{ ...OPEN, callee: 'sniper' }]);
    const r = run(f, ['--log-result', '27', 'swordsman', DONE], LIVE);
    assert.equal(r.status, 0, r.stderr);
    assert.notEqual(logged(f).at(-1).id, 'a');
    assert.deepEqual(reviewResults(logged(f), '27').readable, []);
  });
  it('(guard) another callee still closes its call under a name of its own', () => {
    for (const own of ['own-name', 'own name (round 2)']) {
      const f = fixture();
      seed(f, [{ ...OPEN, callee: 'shipwright' }]);
      const r = run(f, ['--log-result', '27', 'shipwright', `DONE shipwright ${own}: built`], LIVE);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(logged(f).at(-1).id, 'a');
    }
  });
});

describe('v1 299: --log-result refuses a line that land cannot read or that dispatch writes itself', () => {
  const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
  const OPEN = { id: 'a', callee: 'swordsman', ticket: '27', result: null, name: 'ticket-27', model: 'model-a', pane: 'w1:p7', agent: 'fe27-zoro' };
  const LIVE = { STUB_AGENTS: agentsJson([{ pane_id: 'w1:p7', name: 'fe27-zoro' }]) };

  function refused(callee, done, pattern) {
    const f = fixture();
    seed(f, [{ ...OPEN, callee }]);
    const before = readFileSync(f.logFile, 'utf8');
    const r = run(f, ['--log-result', '27', callee, done], LIVE);
    assert.notEqual(r.status, 0, done);
    assert.match(r.stderr, pattern);
    assert.equal(readFileSync(f.logFile, 'utf8'), before);
    assert.equal(herdrCalls(f).length, 0);
  }
  for (const verdict of ['FAIL', 'PASS']) {
    for (const rest of [` ${HEAD} since v1-1~1: 2`, ': 2 findings', ` ${HEAD.toUpperCase()}: 2`, ` \`${HEAD}\`: 2`, ` ${HEAD} since the last review: 2`]) {
      // A FAIL with a sha counts as a FAIL, whatever it says of `since`, so it is logged.
      if (verdict === 'FAIL' && / since /.test(rest)) {
        it(`logs "${verdict}${rest}"`, () => {
          const done = `DONE swordsman ticket-27: ${verdict}${rest}`;
          const f = fixture();
          seed(f, [OPEN]);
          const r = run(f, ['--log-result', '27', 'swordsman', done], LIVE);
          assert.equal(r.status, 0, r.stderr);
          assert.deepEqual([logged(f).at(-1).id, logged(f).at(-1).result], ['a', done]);
        });
        continue;
      }
      it(`refuses "${verdict}${rest}" and shows the shape`, () => {
        refused('swordsman', `DONE swordsman ticket-27: ${verdict}${rest}`, /PASS <sha>.*FAIL <sha>: <n>/);
        refused('swordsman', `${verdict}${rest}`, /PASS <sha>.*FAIL <sha>: <n>/);
      });
    }
  }
  it('refuses it with no call open too', () => {
    const f = fixture();
    const r = run(f, ['--log-result', '27', 'swordsman', 'FAIL: 2 findings']);
    assert.notEqual(r.status, 0);
    assert.equal(existsSync(f.logFile), false);
  });
  it('refuses a line that starts headless:, refused: or failed: for any callee', () => {
    for (const callee of ['swordsman', 'shipwright', 'sniper']) {
      for (const word of ['headless', 'refused', 'failed']) refused(callee, `${word}: /nowhere.out`, new RegExp(`${word}:.*dispatch writes`));
    }
  });
  it('(guard) a well-shaped verdict and a NEEDS line are still logged', () => {
    const lines = [`DONE swordsman ticket-27: FAIL ${HEAD}: 2 findings`, `PASS ${HEAD} since ${HEAD.slice(0, 7)}`, 'NEEDS swordsman ticket-27: FAIL or PASS?'];
    for (const done of lines) {
      const f = fixture();
      seed(f, [OPEN]);
      const r = run(f, ['--log-result', '27', 'swordsman', done], LIVE);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual([logged(f).at(-1).id, logged(f).at(-1).result], ['a', done]);
    }
    const f = fixture();
    seed(f, [{ ...OPEN, callee: 'sniper' }]);
    assert.equal(run(f, ['--log-result', '27', 'sniper', 'FAIL: the button does nothing'], LIVE).status, 0);
  });
});
