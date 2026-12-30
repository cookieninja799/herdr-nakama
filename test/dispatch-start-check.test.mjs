// v1 193: after the start line is sent, `dispatch` asks Herdr what became of the agent and says which it saw:
// it works, it waits at a box, it is gone, or none of these by the limit.
// Driven through the real dispatch script against a stand-in Herdr command. The missing-agent error is the one a
// real Herdr 0.9.5 printed for `herdr agent get`; the states come from STUB_STATES, one for each read after the rename.
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import * as core from '../kit/scripts/dispatch-core.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// Off the namespace, so a missing one fails its own tests and not the whole file.
const { agentState, judgeStart, lastLines, BLOCKED_SETTLE_MS } = core;
const DISPATCH = join(REPO_ROOT, 'kit', 'scripts', 'dispatch.mjs');
const MACHINE_LIST = readFileSync(join(REPO_ROOT, 'test', 'fixtures', 'machine-list.tsv'), 'utf8').replaceAll('<user@host>', 'user@example.com');
const PANE_TEXT = 'first row\n\n  Usage limit reached\n  ❯ 1. Stop and wait\n\n\n';
const TRUST_DIALOG = 'Do you trust the contents of this project?\n> Yes, I trust this folder\n';
const row = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
const reviewer = { ...row, model: 'other-1', provider: 'otherco', reviews: ['stubco'] };
const ROLE_NAMES = ['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'];
const staffing = { roles: { ...Object.fromEntries(ROLE_NAMES.map((r) => [r, [row]])), swordsman: [reviewer] }, calls: {} };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|HERDR|NAKAMA|DISPATCH)_/.test(k)));

const made = [];
afterEach(() => { for (const p of made.splice(0)) rmSync(p, { recursive: true, force: true }); });

function fixture({ trust = { kind: 'none', checkedVersion: '1.0.0' } } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-start-check-')));
  made.push(dir);
  const root = join(dir, 'repo');
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: root, env: cleanEnv() });
  git('init', '-q');
  git('symbolic-ref', 'HEAD', 'refs/heads/trunk');
  writeFileSync(join(root, '.nakama.conf'), 'main_branch=trunk\n');
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify({
    harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] },
    instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust, providers: ['stubco', 'otherco'],
  }));
  writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  // A builder never starts in the main checkout (v1 250), so a local start names a linked worktree.
  const linked = join(dir, 'linked');
  git('worktree', 'add', '-q', '--detach', linked);
  // A remote start copies its brief over ssh and reads the branch there; this stand-in answers the copy only.
  writeFileSync(join(dir, 'ssh'), '#!/bin/sh\ncase "$5" in *--abbrev-ref*) exit 1 ;; esac\ncat >/dev/null\nid=${5##*briefs/}; id=${id%.md*}; echo "<$id:/work/clone/.git/briefs/copy.md:$id>"\n', { mode: 0o755 });
  const log = join(dir, 'herdr.log');
  const bin = join(dir, 'herdr.mjs');
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
const log = ${JSON.stringify(log)};
const HANG_MS = 20000;
const argv = process.argv.slice(2);
appendFileSync(log, JSON.stringify(argv) + '\\n');
const bare = (c) => (c[0] === '--machine' ? c.slice(2) : c);
const a = bare(argv);
const step = a.slice(0, 2).join(' ');
const refuse = (code) => { console.error(JSON.stringify({ error: { code, message: 'agent target ' + a[2] + ' not found' }, id: 'cli:agent:get' })); process.exit(1); };
const say = (result) => console.log(JSON.stringify({ result }));
if ((process.env.STUB_HANG ?? '').split(',').includes(step)) setTimeout(() => {}, HANG_MS);
else if (step === 'machine list') process.stdout.write(${JSON.stringify(MACHINE_LIST)});
else if (step === 'pane list') say({ panes: [] });
else if (step === 'tab create') say({ tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } });
else if (step === 'pane read') process.stdout.write(process.env.STUB_PANE ?? ${JSON.stringify(PANE_TEXT)});
else if (step === 'agent get') {
  if (process.env.STUB_NEVER_DETECTED) refuse('agent_not_found');
  const steps = readFileSync(log, 'utf8').trim().split('\\n').map((l) => bare(JSON.parse(l)).slice(0, 2).join(' '));
  const renamed = steps.lastIndexOf('agent rename');
  const states = (process.env.STUB_STATES ?? 'working').split(',');
  const nth = steps.slice(renamed + 1).filter((s) => s === 'agent get').length;
  const state = renamed < 0 ? 'idle' : states[Math.min(nth, states.length) - 1];
  if (state === 'gone') refuse('agent_not_found');
  if (state === 'unreachable') refuse('connection_lost');
  say({ agent: { agent: 'stub', pane_id: a[2], ...(state === 'silent' ? {} : { agent_status: state }) } });
}
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { dir, root, linked, bin, log, callLog: join(root, '.git', 'calls.jsonl') };
}
function start(f, states, { argv = ['--cwd', f.linked], timeout, ...extra } = {}) {
  return spawnSync('node', [DISPATCH, 'shipwright', '27', '--workspace', 'w1', ...argv], {
    encoding: 'utf8', cwd: f.root, timeout,
    env: { ...cleanEnv(), PATH: f.dir + delimiter + process.env.PATH, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_AGENT_WAIT_MS: '2000', DISPATCH_TRUST_WAIT_MS: '300', DISPATCH_WORK_WAIT_MS: '8000', STUB_STATES: states, ...extra },
  });
}
const calls = (f) => readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const results = (f) => readFileSync(f.callLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l).result);
const isOpen = (f) => results(f).every((r) => r === null);

describe('dispatch says what became of the start', () => {
  it('the agent is gone after the rename: a failed start, with the last lines', () => {
    const f = fixture();
    const r = start(f, 'gone');
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(results(f).at(-1), /^failed: .*w1:p7.* gone/);
    assert.match(r.stdout, /Usage limit reached/);
    assert.doesNotMatch(r.stdout, /dispatch: started/);
  });
  it('the agent works, then is gone from the next read on: not asked again once it worked (a guard)', () => {
    const f = fixture();
    const r = start(f, 'working,gone');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /dispatch: started/);
  });
  it('one missing read between two answers is not a failed start (a guard)', () => {
    const f = fixture();
    const r = start(f, 'idle,gone,working');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /dispatch: started/);
    assert.ok(isOpen(f));
  });
  it('blocked: says it waits at a box, shows the last lines, never says started, and leaves the call open', () => {
    const f = fixture();
    const r = start(f, 'blocked');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /waits at a box/);
    assert.match(r.stdout, /Usage limit reached\n {2}❯ 1\. Stop and wait/);
    assert.doesNotMatch(r.stdout + r.stderr, /started/);
    assert.ok(isOpen(f));
  });
  it('idle until the limit: sent, not confirmed, with the last lines; the call stays open', () => {
    const f = fixture();
    const r = start(f, 'idle', { DISPATCH_WORK_WAIT_MS: '700' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /not confirmed/);
    assert.match(r.stdout, /idle/);
    assert.match(r.stdout, /Usage limit reached/);
    assert.doesNotMatch(r.stdout, /dispatch: started/);
    assert.ok(isOpen(f));
  });
  it('a Herdr that cannot be asked is not a gone agent: not confirmed, and the call stays open', () => {
    const f = fixture();
    const r = start(f, 'unreachable', { DISPATCH_WORK_WAIT_MS: '700' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /not confirmed/);
    assert.ok(isOpen(f));
  });
  it('an answer with no state in it is not waited on', () => {
    const f = fixture();
    const r = start(f, 'silent', { DISPATCH_WORK_WAIT_MS: '60000' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /not confirmed/);
    assert.equal(calls(f).filter((c) => c[1] === 'get').length, 2, 'one read before the rename, one after');
  });
  for (const state of ['gone', 'blocked']) {
    it(`the limit falls on the first ${state} read: not confirmed, nothing is closed, and the call stays open`, () => {
      const f = fixture();
      const r = start(f, state, { DISPATCH_WORK_WAIT_MS: '1', argv: ['--machine', 'box-b', '--cwd', '/work/clone'] });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, new RegExp(`not confirmed.*last read ${state}`));
      assert.doesNotMatch(r.stdout, /waits at a box/);
      assert.ok(!calls(f).some((c) => c.includes('close')));
      assert.ok(isOpen(f));
    });
  }
  it('a pane read that hangs does not hold back the verdict', () => {
    const f = fixture();
    const r = start(f, 'blocked', { STUB_HANG: 'pane read', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /shows no text that Herdr could read/);
    assert.match(r.stdout, /waits at a box/);
  });
  it('a machine that hangs on the read and on the close does not hold back the failure record', () => {
    const f = fixture();
    const r = start(f, 'gone', { STUB_HANG: 'pane read,pane close,tab close', timeout: 15000, argv: ['--machine', 'box-b', '--cwd', '/work/clone'] });
    assert.equal(r.status, 1, r.stderr);
    assert.match(results(f).at(-1), /^failed: .*w1:p7.* gone/);
    assert.match(r.stderr, /could not close pane w1:p7 on machine box-b/);
  });
  it('idle, then working: started (a guard)', () => {
    const f = fixture();
    const r = start(f, 'idle,idle,working');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /dispatch: started .* in pane w1:p7/);
    assert.ok(isOpen(f));
  });
  it('done counts as started (a guard)', () => {
    const f = fixture();
    const r = start(f, 'done');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /dispatch: started/);
  });
  it('an agent Herdr never detected shows the last lines too', () => {
    const f = fixture();
    const r = start(f, 'gone', { STUB_NEVER_DETECTED: '1', DISPATCH_AGENT_WAIT_MS: '300' });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /Usage limit reached/);
    assert.match(results(f).at(-1), /^failed: /);
  });
  it('checks after the trust step: an answered trust question still showing as blocked is not a box', () => {
    const f = fixture({ trust: { kind: 'prompt', text: 'Do you trust the contents of this project?', keys: 'Enter', checkedVersion: '1.6.1' } });
    const r = start(f, 'blocked,blocked,working', { STUB_PANE: TRUST_DIALOG, argv: ['--clone'] });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /dispatch: started/);
    assert.doesNotMatch(r.stdout, /waits at a box/);
    const steps = calls(f).map((c) => c.slice(0, 2).join(' '));
    assert.ok(steps.includes('pane send-keys'), 'the question was answered');
    assert.ok(steps.lastIndexOf('agent get') > steps.lastIndexOf('pane read'), 'the state is asked after the trust step');
  });
  for (const [states, says, status] of [['gone', /dispatch: closed pane w1:p7 on machine box-b/, 1], ['blocked', /waits at a box/, 0]]) {
    it(`on a remote machine the same checks go to that machine: ${states}`, () => {
      const f = fixture();
      const r = start(f, states, { argv: ['--machine', 'box-b', '--cwd', '/work/clone'] });
      assert.equal(r.status, status, r.stderr);
      assert.match(r.stdout, says);
      assert.match(r.stdout, /Usage limit reached/);
      const all = calls(f).filter((c) => c[0] !== 'machine');
      for (const c of all) assert.deepEqual(c.slice(0, 2), ['--machine', 'box-b'], c.join(' '));
      const steps = all.map((c) => c.slice(2, 4).join(' '));
      const after = steps.slice(steps.indexOf('agent rename') + 1);
      assert.ok(after.includes('agent get') && after.includes('pane read'), after.join(', '));
      if (states !== 'gone') return;
      assert.ok(after.includes('pane close') && after.indexOf('pane read') < after.indexOf('pane close'), 'the text is read before the pane closes');
      assert.ok(!after.includes('tab close'), 'another pane may have joined the tab');
    });
  }
});

describe('agentState', () => {
  const answer = (agent) => ({ status: 0, stdout: JSON.stringify({ result: { agent } }), stderr: '' });
  it('reads the state, a gone agent, no state, and everything else as unknown', () => {
    for (const s of ['idle', 'working', 'blocked', 'done', 'unknown']) assert.equal(agentState(answer({ agent_status: s })), s);
    assert.equal(agentState(answer({ agent_status: 'dreaming' })), 'unknown');
    assert.equal(agentState(answer({})), 'none');
    assert.equal(agentState({ status: 0, stdout: 'not json', stderr: '' }), 'unknown');
    assert.equal(agentState({ status: 1, stdout: '', stderr: '{"error":{"code":"agent_not_found"}}' }), 'gone');
    assert.equal(agentState({ status: 1, stdout: '{"error":{"code":"agent_not_found"}}', stderr: '' }), 'gone');
    assert.equal(agentState({ status: 1, stdout: '', stderr: 'ssh: no route' }), 'unknown');
    assert.equal(agentState({ status: null, stdout: null, stderr: null, error: new Error('timed out') }), 'unknown');
  });
});

describe('judgeStart', () => {
  const judge = (state, over = {}) => judgeStart({ state, reads: 1, heldMs: 0, expired: false, ...over });
  it('decides at once on work, and waits on the rest', () => {
    assert.equal(judge('working'), 'started');
    assert.equal(judge('done'), 'started');
    assert.equal(judge('none'), 'unconfirmed');
    for (const s of ['idle', 'unknown', 'gone', 'blocked']) assert.equal(judge(s), null, s);
  });
  it('believes gone on the second read and blocked once it has held', () => {
    assert.equal(judge('gone', { reads: 2 }), 'gone');
    assert.equal(judge('blocked', { reads: 9, heldMs: BLOCKED_SETTLE_MS - 1 }), null);
    assert.equal(judge('blocked', { heldMs: BLOCKED_SETTLE_MS }), 'blocked');
  });
  it('at the limit still needs the second gone read and the held blocked', () => {
    for (const s of ['idle', 'unknown', 'gone', 'blocked']) assert.equal(judge(s, { expired: true }), 'unconfirmed', s);
    assert.equal(judge('gone', { reads: 2, expired: true }), 'gone');
    assert.equal(judge('blocked', { heldMs: BLOCKED_SETTLE_MS, expired: true }), 'blocked');
  });
});

describe('lastLines', () => {
  it('keeps the last rows with text and drops the blank ones', () => {
    assert.equal(lastLines('a\n\n  b  \r\n\n'), 'a\n  b');
    assert.equal(lastLines(Array.from({ length: 40 }, (_, i) => `r${i}`).join('\n')).split('\n').at(-1), 'r39');
    assert.ok(lastLines(Array.from({ length: 40 }, (_, i) => `r${i}`).join('\n')).split('\n').length < 40);
    assert.equal(lastLines(null), '');
  });
});
