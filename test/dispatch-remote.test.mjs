// multi-lane 08: a row whose lane the machine overlay maps starts on that machine through `herdr --machine`.
// Driven through a stand-in Herdr command and a scratch repo. The stand-in's `machine list` output has the
// shape a real Herdr 0.9.5 printed (test/fixtures/machine-list.tsv), with placeholder labels and targets only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync, cpSync, rmSync, renameSync, symlinkSync } from 'node:fs';
import { delimiter, join, relative } from 'node:path';
import { promisify } from 'node:util';
import {
  herdr, parseMachineList, machineProblem, remoteStartProblems, decideCapacity, gitPagerLine, withMachine,
} from '../kit/scripts/dispatch-core.mjs';
import { shellQuote } from '../kit/scripts/dispatch-core.mjs';
import { runRelay } from '../kit/scripts/relay-result.mjs';
import { parseLog } from '../kit/scripts/call-log.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';
import * as relief from './helpers/relieve-fixtures.mjs';

const DISPATCH = join(REPO_ROOT, 'kit', 'scripts', 'dispatch.mjs');
const MACHINE_LIST = readFileSync(join(REPO_ROOT, 'test', 'fixtures', 'machine-list.tsv'), 'utf8');
const TICKET = 'docs/plans/feat/issues/27-thing.md';
const ABS = '/work/clone';

const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'] };
const ROLE_NAMES = ['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'];
const localRow = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
const remoteRow = { harness: 'stub-harness', model: 'stub-r', provider: 'stubco', rung: 'trial', when: 'x', lane: 'far-lane' };
const reviewer = { harness: 'stub-harness', model: 'other-1', provider: 'otherco', rung: 'trial', reviews: ['stubco'], when: 'x' };
const makeStaffing = (remote = remoteRow) => ({
  roles: { ...Object.fromEntries(ROLE_NAMES.map((r) => [r, [localRow]])), shipwright: [remote, localRow], swordsman: [reviewer] },
  calls: {},
});

function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

// The stand-in Herdr logs every argv. `--machine <label>` must come first; it is recorded and removed
// before the step is read. STUB_FAIL fails the named step; STUB_PANES is the JSON a `pane list` gives.
function fixture({ overlay = { lanes: { 'far-lane': { machine: 'box-a' } } }, remote = remoteRow, machineList = MACHINE_LIST.replaceAll('<user@host>', 'user@example.com') } = {}) {
  const root = makeTempRoot('nakama-remote-');
  git(root, 'init', '-q');
  writeFileSync(join(root, 'ssh'), `#!/bin/sh
test "$4" = user@example.com || exit 1
case "$5" in
  *--abbrev-ref*) exit 1 ;;
esac
cat >/dev/null
id=\${5##*briefs/}
id=\${id%%.md*}
echo "<$id:/work/clone/.git/briefs/copy.md:$id>"
`, { mode: 0o755 });
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(makeStaffing(remote)));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, TICKET), '# 27\n');
  if (overlay !== null) writeFileSync(join(root, '.git', 'machine-overlay.json'), JSON.stringify(overlay));
  const base = join(root, '..', root.split('/').pop());
  const log = `${base}-herdr.log`;
  const bin = `${base}-herdr.mjs`;
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n');
const known = ['box-a', 'box-b', 'box-off'];
let a = argv;
if (a[0] === '--machine') {
  if (!known.includes(a[1])) { console.error('unknown machine ' + a[1]); process.exit(1); }
  a = a.slice(2);
}
const step = a.slice(0, 2).join(' ');
if (process.env.STUB_FAIL === step) { console.error('stub refused ' + step); process.exit(1); }
if (step === 'machine list') process.stdout.write(${JSON.stringify(machineList)});
else if (step === 'pane read' && existsSync(${JSON.stringify(log)} + '.pane')) process.stdout.write(readFileSync(${JSON.stringify(log)} + '.pane'));
else if (step === 'pane list') console.log(process.env.STUB_PANES ?? JSON.stringify({ result: { panes: process.env.HERDR_PANE_ID === 'w1:user' ? [{ pane_id: 'w1:user' }] : [] } }));
else if (step === 'agent get' && a[2] === 'w1:user') { console.error(JSON.stringify({ error: { code: 'agent_not_found' } })); process.exit(1); }
else if (step === 'agent rename') { writeFileSync(${JSON.stringify(log)} + '.agent', a[3]); console.log('{}'); }
else if (step === 'agent list') console.log(JSON.stringify({ result: { agents: existsSync(${JSON.stringify(log)} + '.agent') ? [{ name: readFileSync(${JSON.stringify(log)} + '.agent', 'utf8'), pane_id: 'w1:p7', tab_id: 'w1:t7' }] : [] } }));
else if (step === 'tab create') console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));
else if (step === 'agent get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, bin, log, callLog: join(root, '.git', 'calls.jsonl') };
}

function run(f, argv, extraEnv = {}) {
  return spawnSync(...dispatchCall(f, argv, extraEnv));
}

function dispatchCall(f, argv, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
  return ['node', [DISPATCH, ...argv], { encoding: 'utf8', cwd: f.root, env: { ...env, PATH: f.root + delimiter + env.PATH, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, ...(argv[0] === '--trust-machines' ? { HERDR_PANE_ID: 'w1:user' } : {}), ...extraEnv } }];
}
const calls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const stepOf = (c) => (c[0] === '--machine' ? c.slice(2) : c).slice(0, 2).join(' ');
const REMOTE = ['shipwright', '27', '--workspace', 'w1', '--cwd', ABS, '--row', '1'];
const LOCAL = ['shipwright', '27', '--workspace', 'w1', '--row', '2'];
// A builder never starts in the main checkout, so a shipwright start names a linked worktree.
function linkedWorktree(f) {
  git(f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
  git(f.root, 'worktree', 'add', '-q', '--detach', `${f.root}-linked`);
  return `${f.root}-linked`;
}
const panesJson = (...labels) => JSON.stringify({ result: { panes: labels.map((label, i) => ({ pane_id: `w1:p${i + 1}`, tab_id: 'w1:t1', ...(label === null ? {} : { label }) })) } });

describe('pure pieces', () => {
  it('parses the saved machine list a real Herdr printed: id, label, target, session, enabled', () => {
    const list = parseMachineList(MACHINE_LIST);
    assert.deepEqual(list.map((m) => [m.label, m.enabled]), [['box-a', true], ['box-b', true], ['box-off', false]]);
    assert.equal(list[0].id, 'm0000001');
    assert.equal(list[0].session, 'default');
  });
  it('an unknown or disabled label is a problem; a known one is not', () => {
    const list = parseMachineList(MACHINE_LIST);
    assert.equal(machineProblem('box-a', list), null);
    assert.match(machineProblem('nowhere', list), /nowhere.*not in this machine's saved Herdr list/);
    assert.match(machineProblem('box-off', list), /box-off.*disabled.*box-a, box-b, box-off/);
    assert.match(machineProblem('box-a', null), /could not read/);
  });
  it('prefixes argv with --machine only for a label', () => {
    assert.deepEqual(withMachine('box-a', ['pane', 'list']), ['--machine', 'box-a', 'pane', 'list']);
    assert.deepEqual(withMachine(undefined, ['pane', 'list']), ['pane', 'list']);
    assert.deepEqual(herdr.paneList(), ['pane', 'list']);
    assert.deepEqual(herdr.machineList(), ['machine', 'list']);
  });
  it('refuses a missing workspace, and a missing, relative or ~ folder', () => {
    assert.deepEqual(remoteStartProblems({ workspace: 'w1', cwd: ABS }), []);
    assert.equal(remoteStartProblems({ workspace: undefined, cwd: ABS }).length, 1);
    for (const cwd of [undefined, '.', 'rel/dir', '~', '~/x', './x']) {
      assert.equal(remoteStartProblems({ workspace: 'w1', cwd }).length, 1, String(cwd));
    }
  });
  it('capacity counts panes whose label carries the row model; a local row is never counted here', () => {
    const panes = [{ pane_id: 'w1:p1', label: 'franky · stub-r' }, { pane_id: 'w1:p2', label: 'zed · other' }, { pane_id: 'w1:p3' }];
    const full = decideCapacity({ machine: 'box-a', cap: 1, model: 'stub-r', panes });
    assert.equal(full.ok, false);
    assert.match(full.problems[0], /box-a/);
    assert.match(full.problems[0], /cap of 1/);
    assert.match(full.problems[0], /w1:p1/);
    assert.doesNotMatch(full.problems[0], /w1:p2/);
    assert.equal(decideCapacity({ machine: 'box-a', cap: 2, model: 'stub-r', panes }).ok, true);
    assert.equal(decideCapacity({ machine: 'box-a', cap: 1, model: 'stub-r', panes: null }).ok, false, 'an unreadable pane list refuses');
  });
  it('the git pager prefix sits on the start line text', () => {
    assert.equal(gitPagerLine("'node' 'x'"), "GIT_PAGER=cat 'node' 'x'");
  });
});

describe('relay: a mapped relay prefixes the callee calls, never the caller prompt', () => {
  it('runRelay with a machine prefixes agent wait, get and pane read; the calls about the caller stay local', () => {
    const seen = [];
    const exec = (a) => {
      seen.push(a);
      const step = (a[0] === '--machine' ? a.slice(2) : a).slice(0, 2).join(' ');
      // The caller (v1 62): a Claude pane whose input box is empty.
      if (a[0] === 'agent' && a[1] === 'get' && a[2] === 'w9:p1') return { status: 0, stdout: JSON.stringify({ result: { agent: { agent: 'claude', agent_status: 'idle' } } }), stderr: '' };
      if (a[0] === 'pane' && a[1] === 'read' && a.at(-1) === 'w9:p1') return { status: 0, stdout: '──\n❯ \n──\n', stderr: '' };
      if (step === 'agent wait') return { status: 0, stdout: JSON.stringify({ result: { agent: { agent_status: 'done', pane_id: 'w1:p7' } } }), stderr: '' };
      if (step === 'pane read') return { status: 0, stdout: 'DONE a b: ok\n', stderr: '' };
      if (step === 'agent prompt') return { status: 0, stdout: JSON.stringify({ result: { type: 'agent_prompted', agent: { agent_status: 'working' } } }), stderr: '' };
      if (step === 'agent get') return { status: 0, stdout: JSON.stringify({ result: { agent: { agent_status: 'done', pane_id: 'w1:p7' } } }), stderr: '' };
      return { status: 1, stdout: '', stderr: '' };
    };
    let mem = null;
    let n = 0;
    const inputBoxes = { claude: { boxLine: '^❯', emptyLine: '^❯\\s*$' } };
    runRelay({ exec, agent: 'w1:p7', callee: 'a', caller: 'w9:p1', machine: 'box-a', now: () => (n++ > 6 ? 1e12 : 0), ceilingMs: 1000, remembered: () => mem, remember: (l) => { mem = l; }, inputBoxes });
    const prompt = seen.find((a) => a.includes('prompt'));
    assert.ok(prompt, 'the line was relayed');
    assert.equal(prompt[0], 'agent', 'the caller is on this machine: no --machine');
    const aboutCaller = seen.filter((a) => a.includes('w9:p1'));
    for (const a of aboutCaller) assert.notEqual(a[0], '--machine', JSON.stringify(a));
    const others = seen.filter((a) => !a.includes('w9:p1'));
    assert.ok(others.length >= 2);
    for (const a of others) assert.deepEqual(a.slice(0, 2), ['--machine', 'box-a']);
  });
  it('without a machine no call carries --machine', () => {
    const seen = [];
    const exec = (a) => { seen.push(a); return { status: 1, stdout: '', stderr: '' }; };
    runRelay({ exec, agent: 'w1:p7', caller: 'w9:p1', ceilingMs: 1000, remembered: () => null, remember: () => {} });
    assert.ok(seen.length > 0);
    assert.ok(seen.every((a) => !a.includes('--machine')));
  });
});

describe('per-call --machine', () => {
  for (const [label, reason] of [['missing', /not in/], ['box-off', /disabled/], ['/work/box', /label/]]) {
    it(`refuses ${label} before creating a brief, call or tab`, () => {
      const f = fixture({ machineList: MACHINE_LIST + '\nm0000004\t/work/box\t<target>\tdefault\tenabled\n' });
      const r = run(f, [...REMOTE, '--machine', label]);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, reason);
      assert.match(r.stderr, /box-a, box-b, box-off/);
      assert.deepEqual(calls(f), [['machine', 'list']]);
      assert.equal(existsSync(f.callLog), false);
      assert.equal(existsSync(join(f.root, '.git', 'briefs')), false);
    });
  }
  it('requires a target workspace and absolute folder even without a lane', () => {
    const f = fixture();
    const args = ['shipwright', '27', '--row', '2', '--machine', 'box-b', '--cwd'];
    assert.match(run(f, [...args, ABS], { HERDR_WORKSPACE_ID: 'w1' }).stderr, /needs --workspace/);
    assert.match(run(f, [...args, '.', '--workspace', 'w1']).stderr, /absolute folder/);
    assert.ok(calls(f).every(c => stepOf(c) === 'machine list'));
  });
  it('overrides the lane for capacity, start and cleanup', () => {
    const f = fixture();
    const r = run(f, [...REMOTE, '--machine', 'box-b'], { STUB_FAIL: 'pane rename' });
    assert.notEqual(r.status, 0);
    const remote = calls(f).slice(1);
    assert.equal(stepOf(remote[0]), 'pane list');
    for (const c of remote) assert.deepEqual(c.slice(0, 2), ['--machine', 'box-b']);
    assert.deepEqual(remote.at(-1).slice(2), ['pane', 'close', 'w1:p7']);
  });
  it('refuses a headless row', () => {
    const f = fixture({ remote: { ...remoteRow, headless: true } });
    const headless = { headless: true, reason: 'fixture', args: ['{model}', '{prompt}'] };
    writeFileSync(join(f.root, 'docs/agents/adapters/stub-harness/adapter.json'),
      JSON.stringify({ ...stub, toolSets: { 'build-headless': headless } }));
    const r = run(f, [...REMOTE, '--machine', 'box-b']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /headless/);
    assert.equal(existsSync(f.callLog), false);
  });
  it('starts a row without a lane and closes its pane on the saved machine without tracked edits', () => {
    const f = fixture({ overlay: null });
    git(f.root, 'add', 'docs');
    const start = run(f, [...LOCAL, '--cwd', ABS, '--machine', 'box-b']);
    assert.equal(start.status, 0, start.stderr);
    const close = run(f, ['--log-result', '27', 'shipwright', 'DONE shipwright ticket-27: ok']);
    assert.equal(close.status, 0, close.stderr);
    const [list, ...remote] = calls(f);
    assert.deepEqual(list, ['machine', 'list']);
    assert.ok(remote.some(c => stepOf(c) === 'pane list'));
    assert.ok(remote.some(c => stepOf(c) === 'pane run'));
    for (const c of remote) assert.deepEqual(c.slice(0, 2), ['--machine', 'box-b']);
    assert.deepEqual(remote.at(-1).slice(2), ['pane', 'close', 'w1:p7']);
    const log = parseLog(readFileSync(f.callLog, 'utf8'));
    assert.equal(log[0].machine, 'box-b');
    assert.equal(log.at(-1).machine, 'box-b');
    assert.equal(git(f.root, 'diff', '--name-only'), '');
  });
});

describe('a mapped row starts through --machine', () => {
  it('every target Herdr call carries --machine <label>; an unmapped row carries none', () => {
    const f = fixture();
    const r = run(f, REMOTE);
    assert.equal(r.status, 0, r.stderr);
    const all = calls(f).filter(c => stepOf(c) !== 'machine list');
    assert.ok(all.length >= 6, 'tab list, agent list, pane list, tab create, rename, run, agent get, agent rename');
    for (const c of all) assert.deepEqual(c.slice(0, 2), ['--machine', 'box-a'], c.join(' '));
    const steps = all.map(stepOf);
    for (const s of ['pane list', 'tab list', 'agent list', 'tab create', 'pane rename', 'pane run', 'agent get', 'agent rename']) assert.ok(steps.includes(s), s);

    const g = fixture();
    const l = run(g, [...LOCAL, '--cwd', linkedWorktree(g)]);
    assert.equal(l.status, 0, l.stderr);
    assert.ok(calls(g).length >= 5);
    for (const c of calls(g)) assert.ok(!c.includes('--machine'), c.join(' '));
    assert.ok(!calls(g).some((c) => stepOf(c) === 'pane list'), 'a local row lists no panes for capacity');
  });
  it('the detached relay gets the label too, for its own Herdr calls', async () => {
    const f = fixture();
    // The relay outlives dispatch and writes into the fixture until it exits, so it records its pid for this test.
    const pidFile = `${f.bin}.relay-pid`;
    const preload = `${f.bin}.preload.cjs`;
    writeFileSync(preload, `if (process.argv[1]?.endsWith('relay-result.mjs')) require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n`);
    const NODE_OPTIONS = [process.env.NODE_OPTIONS, `--require ${JSON.stringify(preload)}`].filter(Boolean).join(' ');
    const r = run(f, REMOTE, { HERDR_PANE_ID: 'w9:p1', DISPATCH_RELAY: '1', NODE_OPTIONS });
    assert.equal(r.status, 0, r.stderr);
    const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0);
    const running = () => { try { process.kill(pid(), 0); return true; } catch { return false; } };
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && (!pid() || running())) await new Promise((res) => setTimeout(res, 100));
    assert.ok(pid(), 'the relay started');
    const exited = !running();
    if (!exited) process.kill(pid());
    assert.ok(exited, 'the relay exited before the test ends');
    const wait = calls(f).find((c) => stepOf(c) === 'agent wait');
    assert.ok(wait, 'the relay made its first call');
    assert.deepEqual(wait.slice(0, 2), ['--machine', 'box-a']);
  });
  it('the pane start line begins with GIT_PAGER=cat; a local one does not', () => {
    const f = fixture();
    assert.equal(run(f, REMOTE).status, 0);
    const runCall = calls(f).find((c) => stepOf(c) === 'pane run');
    assert.match(runCall[runCall.length - 1], /^GIT_PAGER=cat '/);
    const g = fixture();
    assert.equal(run(g, [...LOCAL, '--cwd', linkedWorktree(g)]).status, 0);
    const lr = calls(g).find((c) => c[0] === 'pane' && c[1] === 'run');
    assert.doesNotMatch(lr[lr.length - 1], /GIT_PAGER/);
  });
  it('the working folder goes to the target as given', () => {
    const f = fixture();
    assert.equal(run(f, REMOTE).status, 0);
    const create = calls(f).find((c) => stepOf(c) === 'tab create');
    assert.equal(create[create.indexOf('--cwd') + 1], ABS);
    assert.ok(create.includes('NAKAMA_ROLE=shipwright'));
    assert.ok(create.includes('NAKAMA_DEPTH=1'));
  });
});

describe('refused before any Herdr call', () => {
  for (const [what, cwd] of [['a relative folder', 'rel/dir'], ['a ~ folder', '~/clone'], ['no folder', null]]) {
    it(`a remote start with ${what}`, () => {
      const f = fixture();
      const argv = ['shipwright', '27', '--workspace', 'w1', '--row', '1', ...(cwd === null ? [] : ['--cwd', cwd])];
      const r = run(f, argv);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /absolute/);
      assert.equal(calls(f).length, 0, 'no Herdr call');
    });
  }
  it('a remote start with no --workspace, even with local HERDR_* ids set', () => {
    const f = fixture();
    const r = run(f, ['shipwright', '27', '--cwd', ABS, '--row', '1'], { HERDR_WORKSPACE_ID: 'w3', HERDR_PANE_ID: 'w3:p1' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--workspace/);
    assert.equal(calls(f).length, 0);
  });
  it('local HERDR_* ids are ignored with a note when --workspace is given', () => {
    const f = fixture();
    const r = run(f, REMOTE, { HERDR_WORKSPACE_ID: 'w3' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /local HERDR_\* .*ignored/);
    assert.match(r.stdout, /workspace w1/);
  });
  it('a local row keeps its old rules: the workspace may come from HERDR_*, the folder may be relative', () => {
    const f = fixture();
    const r = run(f, ['shipwright', '27', '--row', '2', '--cwd', relative(f.root, linkedWorktree(f))], { HERDR_WORKSPACE_ID: 'w1' });
    assert.equal(r.status, 0, r.stderr);
  });
});

describe('capacity on the target', () => {
  it('at maxConcurrent panes of the row model, a start is refused naming machine, cap and holders', () => {
    const f = fixture();
    const r = run(f, REMOTE, { STUB_PANES: panesJson('franky · stub-r', 'zed · other-1', null) });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /box-a/);
    assert.match(r.stderr, /cap of 1/);
    assert.match(r.stderr, /w1:p1/);
    assert.deepEqual(calls(f).map(stepOf), ['machine list', 'pane list'], 'only listings ran; nothing was made');
    const log = parseLog(readFileSync(f.callLog, 'utf8'));
    assert.match(log[log.length - 1].result, /^(refused|failed):/);
  });
  it('under the cap it starts: a higher maxConcurrent, or other models only', () => {
    const f = fixture({ remote: { ...remoteRow, maxConcurrent: 2 } });
    const ok = run(f, REMOTE, { STUB_PANES: panesJson('franky · stub-r') });
    assert.equal(ok.status, 0, ok.stderr);
    const g = fixture();
    const other = run(g, REMOTE, { STUB_PANES: panesJson('franky · other-1', null) });
    assert.equal(other.status, 0, other.stderr);
  });
  it('a pane list Herdr will not give refuses the start', () => {
    const f = fixture();
    const r = run(f, REMOTE, { STUB_FAIL: 'pane list' });
    assert.notEqual(r.status, 0);
    assert.deepEqual(calls(f).map(stepOf), ['machine list', 'pane list']);
  });
});

describe('attempts count toward a machine\'s limit (v1 203)', () => {
  const attempt = (f, k, extraEnv) => run(f, [...REMOTE, '--attempt', String(k)], extraEnv);
  const renamed = (f, step) => calls(f).filter((c) => stepOf(c) === step).map((c) => c.at(-1));
  // Attempt 1 runs in the stand-in's pane w1:p7, listed under the label dispatch gave it.
  function firstAttempt() {
    const f = fixture();
    const first = attempt(f, 1);
    assert.equal(first.status, 0, first.stderr);
    const [label] = renamed(f, 'pane rename');
    return { f, label, listed: { STUB_PANES: JSON.stringify({ result: { panes: [{ pane_id: 'w1:p7', tab_id: 'w1:t7', label }] } }) } };
  }

  it('with a limit of 1, a second attempt on the same machine and model is refused, naming the first', () => {
    const { f, label, listed } = firstAttempt();
    const before = calls(f).length;
    const second = attempt(f, 2, listed);
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /machine box-a already runs 1 pane on model stub-r, at the cap of 1/);
    assert.ok(second.stderr.includes(`${label} (pane w1:p7)`), second.stderr);
    assert.deepEqual(calls(f).slice(before).map(stepOf), ['machine list', 'pane list'], 'nothing was made');
  });
  it('a pane counts once by label or open call, and only for a call on this machine and model', () => {
    const call = (pane, machine = 'box-a', model = 'stub-r') => ({ pane, machine, model });
    const panes = [
      { pane_id: 'w1:p1', label: 'franky · stub-r' }, { pane_id: 'w1:p2', label: 'franky 1' }, { pane_id: 'w1:p3' },
      { pane_id: 'w1:p4', label: 'franky 2' }, { pane_id: 'w1:p5', label: 'franky 3' },
    ];
    const open = [call('w1:p1'), call('w1:p2'), call('w1:p3'), call('w1:p4', 'box-b'), call('w1:p5', 'box-a', 'other-1'), call('w1:p9'), call(undefined)];
    const { holders } = decideCapacity({ machine: 'box-a', cap: 9, model: 'stub-r', panes, calls: open });
    assert.deepEqual(holders, ['franky · stub-r (pane w1:p1)', 'franky 1 (pane w1:p2)', 'no label (pane w1:p3)']);
  });
  it('guard: an attempt whose pane is gone does not count', () => {
    const { f } = firstAttempt();
    const second = attempt(f, 2, { STUB_PANES: panesJson('zed · other-1') });
    assert.equal(second.status, 0, second.stderr);
  });
  it('guard: the tab, pane and agent names of an attempt show no model or harness', () => {
    const { f, label } = firstAttempt();
    const create = calls(f).find((c) => stepOf(c) === 'tab create');
    const names = [create[create.indexOf('--label') + 1], label, ...renamed(f, 'agent rename')];
    assert.equal(names.length, 3);
    for (const name of names) {
      assert.match(name, /1$/);
      assert.doesNotMatch(name, /stub/i);
    }
  });
});

describe('a limit per machine (v1 215)', () => {
  const lanes = { 'far-lane': { machine: 'box-a' } };
  const full = (n, model = 'stub-r') => ({ STUB_PANES: panesJson(...Array.from({ length: n }, (_, i) => `run${i} · ${model}`)) });
  const TO_B = ['shipwright', '27', '--workspace', 'w1', '--cwd', ABS, '--row', '2', '--machine', 'box-b'];

  for (const [how, argv, label, model] of [['a mapped lane', REMOTE, 'box-a', 'stub-r'], ['--machine', TO_B, 'box-b', 'stub-1']]) {
    it(`with maxPerModel 3 a third run starts and a fourth is refused, for ${how}`, () => {
      const overlay = { lanes, machines: { [label]: { maxPerModel: 3 } } };
      const third = run(fixture({ overlay }), argv, full(2, model));
      assert.equal(third.status, 0, third.stderr);
      const f = fixture({ overlay });
      const fourth = run(f, argv, full(3, model));
      assert.notEqual(fourth.status, 0);
      assert.match(fourth.stderr, new RegExp(`${label}.*cap of 3`));
      assert.match(fourth.stderr, new RegExp(`or raise the cap \\(set by machines\\.${label}\\.maxPerModel in .*machine-overlay\\.json; raise it there\\)`));
      assert.doesNotMatch(fourth.stderr, /maxConcurrent/);
      assert.deepEqual(calls(f).map(stepOf), ['machine list', 'pane list'], 'nothing was made');
    });
  }
  it('--machine takes its limit from an overlay with only machines', () => {
    const r = run(fixture({ overlay: { machines: { 'box-b': { maxPerModel: 3 } } } }), TO_B, full(2, 'stub-1'));
    assert.equal(r.status, 0, r.stderr);
  });
  it('guard: with no machines entry for the target the limit stays 1', () => {
    for (const overlay of [{ lanes }, { lanes, machines: {} }]) {
      const r = run(fixture({ overlay }), REMOTE, full(1));
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /cap of 1/);
    }
    assert.match(run(fixture({ overlay: null }), TO_B, full(1, 'stub-1')).stderr, /cap of 1/);
  });
  it('the default says how to raise it in the overlay, in the same words for every overlay shape', () => {
    const other = { 'box-b': { maxPerModel: 3 } };
    for (const overlay of [null, { lanes }, { lanes, machines: {} }, { lanes, machines: other }, { machines: other }]) {
      const argv = [...TO_B.slice(0, -1), 'box-a'];
      const r = run(fixture({ overlay }), argv, full(1, 'stub-1'));
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /cap of 1.*or raise the cap \(the default, as nothing sets a limit; to raise it, set machines\.box-a\.maxPerModel to 2 in .*machine-overlay\.json; the staffing guide shows the file\)/);
    }
  });
  it('the row\'s own maxConcurrent wins over the machine\'s limit, lower or higher', () => {
    const at = (rowCap, machineCap, n) => run(fixture({ remote: { ...remoteRow, maxConcurrent: rowCap }, overlay: { lanes, machines: { 'box-a': { maxPerModel: machineCap } } } }), REMOTE, full(n));
    const low = at(1, 3, 1);
    assert.notEqual(low.status, 0);
    assert.match(low.stderr, /cap of 1.*or raise the cap \(set by maxConcurrent on the row in the staffing file; raise it there\)/);
    assert.doesNotMatch(low.stderr, /maxPerModel/);
    const high = at(3, 1, 2);
    assert.equal(high.status, 0, high.stderr);
  });
  it('a bad limit stops dispatch before any Herdr call, naming the overlay file', () => {
    const f = fixture({ overlay: { lanes, machines: { 'box-a': { maxPerModel: 0 } } } });
    const r = run(f, REMOTE);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /machine-overlay\.json.*box-a.*whole number/);
    assert.equal(calls(f).length, 0);
  });
});

describe('a failure after the tab is made closes its pane through the same prefix', () => {
  for (const step of ['pane rename', 'pane run']) {
    it(`a failed ${step}`, () => {
      const f = fixture();
      const r = run(f, REMOTE, { STUB_FAIL: step });
      assert.notEqual(r.status, 0);
      const last = calls(f).pop();
      assert.deepEqual(last, ['--machine', 'box-a', 'pane', 'close', 'w1:p7']);
    });
  }
  it('a failure after the run step (agent rename) closes the pane too, says so, and still logs failed:', () => {
    const f = fixture();
    const r = run(f, REMOTE, { STUB_FAIL: 'agent rename', DISPATCH_AGENT_WAIT_MS: '200' });
    assert.notEqual(r.status, 0);
    assert.ok(calls(f).some((c) => stepOf(c) === 'pane run'), 'the run step had succeeded');
    assert.deepEqual(calls(f).pop(), ['--machine', 'box-a', 'pane', 'close', 'w1:p7']);
    assert.match(r.stdout, /closed pane w1:p7 on machine box-a/);
    const log = parseLog(readFileSync(f.callLog, 'utf8'));
    assert.match(log[log.length - 1].result, /^failed: pane w1:p7 is running but agent name/);
  });
  it('a local row keeps its pane after the run step, as before', () => {
    const f = fixture();
    const r = run(f, LOCAL, { STUB_FAIL: 'agent rename', DISPATCH_AGENT_WAIT_MS: '200' });
    assert.notEqual(r.status, 0);
    assert.ok(!calls(f).some((c) => c.includes('close')));
  });
  it('a local row closes nothing on failure', () => {
    const f = fixture();
    const r = run(f, LOCAL, { STUB_FAIL: 'pane run' });
    assert.notEqual(r.status, 0);
    assert.ok(!calls(f).some((c) => c.includes('close')));
  });
  it('--log-result closes the pane through the same prefix', () => {
    const f = fixture();
    assert.equal(run(f, REMOTE).status, 0);
    const before = calls(f).length;
    const r = run(f, ['--log-result', '27', 'shipwright', 'DONE shipwright x: ok']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /closed pane w1:p7/);
    const after = calls(f).slice(before);
    assert.ok(after.length >= 2);
    for (const c of after) assert.deepEqual(c.slice(0, 2), ['--machine', 'box-a'], c.join(' '));
    assert.deepEqual(after[after.length - 1], ['--machine', 'box-a', 'pane', 'close', 'w1:p7']);
  });
  for (const [what, argv, before, after, label] of [
    ['a mapped start', REMOTE, 'box-a', 'box-b', 'box-a'],
    ['a mapped start whose mapping is gone', REMOTE, 'box-a', null, 'box-a'],
    ['a local start mapped later', ['shipwright', '27', '--workspace', 'w1', '--row', '1'], null, 'box-b', 'local'],
  ]) {
    it(`${what} records ${label}, and the result closes the pane there after the overlay changed`, () => {
      const overlay = (to) => ({ lanes: to === null ? {} : { 'far-lane': { machine: to } } });
      const f = fixture({ overlay: overlay(before) });
      // The local row starts here, so it needs a linked worktree; the mapped starts name a folder over there.
      const start = run(f, label === 'local' ? [...argv, '--cwd', linkedWorktree(f)] : argv);
      assert.equal(start.status, 0, start.stderr);
      assert.ok(parseLog(readFileSync(f.callLog, 'utf8')).every((e) => e.machine === label));
      writeFileSync(join(f.root, '.git', 'machine-overlay.json'), JSON.stringify(overlay(after)));
      const from = calls(f).length;
      const r = run(f, ['--log-result', '27', 'shipwright', 'DONE shipwright x: ok']);
      assert.equal(r.status, 0, r.stderr);
      const prefix = label === 'local' ? [] : ['--machine', label];
      assert.deepEqual(calls(f).slice(from), [[...prefix, 'agent', 'list'], [...prefix, 'pane', 'close', 'w1:p7']]);
    });
  }
  it('--log-result keeps the pane when an older line cannot be tied to one machine', () => {
    const f = fixture({ remote: { ...remoteRow, model: 'stub-1' } }); // the same model as the local row: its machine is unknown
    assert.equal(run(f, REMOTE).status, 0);
    // As lines were written before the machine was always recorded.
    writeFileSync(f.callLog, readFileSync(f.callLog, 'utf8').replaceAll(',"machine":"box-a"', ''));
    const before = calls(f).length;
    const r = run(f, ['--log-result', '27', 'shipwright', 'DONE shipwright x: ok']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /kept pane w1:p7.*different machines/);
    assert.equal(calls(f).length, before, 'no Herdr call guessed a machine');
  });
});

describe('--dry-run', () => {
  it('prints every prefixed command and the plain git pager, and makes no Herdr call', () => {
    const f = fixture();
    const r = run(f, [...REMOTE, '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(calls(f).length, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.machine, 'box-a');
    assert.equal(out.copyBrief.from, join(f.root, '.git/briefs/ticket-27-shipwright.md'));
    assert.equal(out.copyBrief.to, out.brief);
    assert.match(out.brief, /<git-common-dir>\/briefs\//);
    assert.ok(out.command.includes(out.brief));
    assert.ok(out.commands.length >= 6);
    for (const c of out.commands) assert.match(c, /^herdr --machine box-a /, c);
    assert.ok(out.commands.some((c) => /pane run/.test(c) && /GIT_PAGER=cat /.test(c)));
    assert.match(out.command, /^GIT_PAGER=cat '/);
  });
  it('an unmapped dry run prints exactly the old keys', () => {
    const f = fixture();
    const out = JSON.parse(run(f, [...LOCAL, '--dry-run']).stdout);
    assert.deepEqual(Object.keys(out), ['workspace', 'tab', 'label', 'agent', 'cwd', 'brief', 'command']);
  });
});

describe('--check', () => {
  it('reports an unknown label as FAIL, an unmapped row ok, and calls Herdr only for a mapped label', () => {
    const f = fixture({ overlay: { lanes: { 'far-lane': { machine: 'nowhere' } } } });
    const r = run(f, ['--check', 'shipwright']);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL shipwright row 1 .*nowhere.*saved Herdr list/);
    assert.match(r.stdout, /ok {3}shipwright row 2/);
    assert.deepEqual(calls(f).map(stepOf), ['machine list']);
  });
  it('a known label that answers is ok', () => {
    const f = fixture();
    const r = run(f, ['--check', 'shipwright']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /ok {3}shipwright row 1/);
    assert.deepEqual(calls(f).map(stepOf), ['machine list', 'pane list']);
    assert.deepEqual(calls(f)[1].slice(0, 2), ['--machine', 'box-a']);
  });
  it('a saved but disabled label, and a label that does not answer, are FAIL', () => {
    const off = run(fixture({ overlay: { lanes: { 'far-lane': { machine: 'box-off' } } } }), ['--check', 'shipwright']);
    assert.equal(off.status, 1);
    assert.match(off.stdout, /box-off.*disabled/);
    const dead = run(fixture(), ['--check', 'shipwright'], { STUB_FAIL: 'pane list' });
    assert.equal(dead.status, 1);
    assert.match(dead.stdout, /box-a.*does not answer/);
  });
  it('with no overlay --check makes no Herdr call', () => {
    const f = fixture({ overlay: null });
    const r = run(f, ['--check', 'shipwright']);
    assert.equal(r.status, 0, r.stdout);
    assert.equal(calls(f).length, 0);
  });
});

for (const mode of ['overlay', 'override', 'main', 'failed', 'detached']) {
  it('records only a mapped linked branch over ssh: ' + mode, () => {
    const f = fixture({ machineList: readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list-profile.tsv'), 'utf8') });
    git(f.root, '-c', 'user.name=fixture', '-c', 'user.email=<you@example.com>', 'commit', '--allow-empty', '-qm', 'base');
    const tree = join(f.root, "tree ' one");
    git(f.root, 'worktree', 'add', '-qb', 'feature/27', tree);
    if (mode === 'detached') git(tree, 'switch', '--detach');
    const cwd = mode === 'main' ? f.root : tree;
    writeFileSync(join(f.root, 'ssh'), `#!/bin/sh
test "$4" = user@example.com || exit 1
case "$5" in *--abbrev-ref*) test "${mode}" != failed || exit 1 ;; esac
exec sh -c "$5"
`, { mode: 0o755 });
    const args = mode === 'override' ? [...LOCAL, '--machine', 'box-a'] : ['shipwright', '27', '--workspace', 'w1'];
    const source = join(f.root, "caller's brief.md");
    if (mode === 'override') {
      writeFileSync(source, 'Read this exactly.\n');
      args.push('--brief', source);
    }
    const r = run(f, [...args, '--cwd', cwd]);
    assert.equal(r.status, 0, r.stderr);
    const prompt = calls(f).find(c => stepOf(c) === 'pane run').at(-1);
    const copy = prompt.match(/read your brief at (.+?\.md)/i)?.[1];
    assert.ok(copy?.startsWith(join(f.root, '.git', 'briefs') + '/'), prompt);
    const original = mode === 'override' ? source : join(f.root, '.git/briefs/ticket-27-shipwright.md');
    assert.notEqual(copy, original);
    assert.equal(readFileSync(copy, 'utf8'), readFileSync(original, 'utf8'));
    const expected = ['overlay', 'override'].includes(mode) ? 'feature/27' : null;
    assert.equal(parseLog(readFileSync(f.callLog, 'utf8'))[0].branch ?? null, expected);
    if (mode === 'failed') assert.match(r.stderr, /could not read.*branch/i);
  });
}

it('refuses a failed brief copy before opening a tab or splitting a pane', () => {
  const f = fixture();
  writeFileSync(join(f.root, 'ssh'), '#!/bin/sh\nexit 1\n');
  const r = run(f, REMOTE);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /cannot copy brief/);
  assert.deepEqual(calls(f).map(stepOf), ['machine list', 'pane list']);
});

describe('the brief copy reads its path between marks (v1 156)', () => {
  // The stand-in runs the real copy command, with noise or damage around its reply.
  function copyWith(script) {
    const f = fixture();
    writeFileSync(join(f.root, 'ssh'), `#!/bin/sh\ncase "$5" in *--abbrev-ref*) exit 1 ;; esac\n${script}`);
    const target = targetRepo();
    const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', target, '--row', '1']);
    return { f, r, target };
  }

  for (const [where, script] of [
    ['a line before the path', 'echo welcome\nexec sh -c "$5"\n'],
    ['text before the path that starts with / and has no newline', 'printf /etc/motd\nexec sh -c "$5"\n'],
    ['text after the path', 'sh -c "$5"; s=$?\nprintf trailer\nexit $s\n'],
    ['a line after the path', 'sh -c "$5"; s=$?\necho\necho bye\nexit $s\n'],
  ]) {
    it(`starts with the right brief path after ${where}`, () => {
      const { f, r, target } = copyWith(script);
      assert.equal(r.status, 0, r.stderr);
      const id = parseLog(readFileSync(f.callLog, 'utf8'))[0].id;
      const copy = join(target, '.git/briefs', `${id}.md`);
      const line = calls(f).find((c) => stepOf(c) === 'pane run').at(-1);
      assert.ok(line.includes(`read your brief at ${copy} `), line);
      assert.equal(readFileSync(copy, 'utf8'), readFileSync(join(f.root, '.git/briefs/ticket-27-shipwright.md'), 'utf8'));
    });
  }

  // ssh runs the command in the target user's own shell. In zsh, $file:a, $file:c and $file:e are modifiers.
  const noZsh = spawnSync('zsh', ['-fc', 'exit 0']).status !== 0 && 'zsh is not installed';
  for (const first of ['a', 'c', 'e']) {
    it(`starts on a zsh target when the call id starts with ${first}`, { skip: noZsh }, () => {
      // Call ids are random, so the stand-in swaps in a fixed one for the shell and swaps it back in the reply.
      const { f, r, target } = copyWith(`id=\${5##*briefs/}; id=\${id%%.md*}
command=$(printf %s "$5" | sed "s/$id/${first}0d1e2f3/g")
reply=$(zsh -fc "$command") || exit 1
printf %s "$reply" | sed "s/${first}0d1e2f3/$id/g"
`);
      assert.equal(r.status, 0, r.stderr);
      const id = parseLog(readFileSync(f.callLog, 'utf8'))[0].id;
      const line = calls(f).find((c) => stepOf(c) === 'pane run').at(-1);
      assert.ok(line.includes(`read your brief at ${join(target, '.git/briefs', `${id}.md`)} `), line);
    });
  }

  it('a local copy works as before (a guard)', () => {
    const f = reviewFixture('agy', 'agy', { sessionSettings: true });
    rmSync(join(f.root, '.git/machine-overlay.json')); // no lane is mapped, so the start stays here
    const target = targetRepo();
    const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--cwd', target, '--brief', 'brief.md'],
      { DISPATCH_TRUST_WAIT_MS: '1', HOME: makeTempRoot('nakama-home-'), TMPDIR: join(f.root, '..') });
    assert.equal(r.status, 0, r.stderr);
    const start = calls(f).find((c) => stepOf(c) === 'pane run');
    assert.notEqual(start[0], '--machine');
    const copy = join(target, '.git/briefs', `${parseLog(readFileSync(f.callLog, 'utf8'))[0].id}.md`);
    assert.ok(start.at(-1).includes(`read your brief at ${copy} `), start.at(-1));
    assert.equal(readFileSync(copy, 'utf8'), 'Review it.\n');
  });

  for (const [kind, script] of [
    ['with no marks', 'cat >/dev/null\necho /work/clone/.git/briefs/copy.md\n'],
    ['with the marks twice', 'out=$(sh -c "$5") || exit 1\nprintf %s%s "$out" "$out"\n'],
    ['with a path that is not absolute', 'sh -c "$5" | sed "s|:/|:|"\n'],
  ]) {
    it(`refuses a reply ${kind} and starts nothing`, () => {
      const { f, r } = copyWith(script);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /cannot copy brief to box-a: no target path\. Nothing was started\./);
      assert.deepEqual(calls(f).map(stepOf), ['machine list', 'pane list']);
    });
  }
});

function profileFixture(mapped = false) {
  const f = fixture({
    overlay: mapped ? undefined : null,
    remote: { ...remoteRow, harness: 'codex', provider: 'openai' },
    machineList: readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list-profile.tsv'), 'utf8'),
  });
  const staffing = makeStaffing({ ...remoteRow, harness: 'codex', provider: 'openai' });
  staffing.roles.swordsman = [{ ...reviewer, reviews: ['stubco', 'openai'] }];
  staffing.roles.musician = [{ ...localRow, harness: 'codex', provider: 'openai' }];
  writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  mkdirSync(join(f.root, 'docs/agents/adapters/codex'));
  writeFileSync(join(f.root, 'docs/agents/adapters/codex/adapter.json'), readFileSync(join(REPO_ROOT, 'kit/adapters/codex/adapter.json')));
  git(f.root, '-c', 'user.name=fixture', '-c', 'user.email=<you@example.com>', 'commit', '--allow-empty', '-qm', 'base');
  const trees = ['one', 'two'].map(branch => {
    const dir = join(f.root, '..', "tree ' " + branch);
    git(f.root, 'worktree', 'add', '-qb', branch, dir);
    return dir;
  });
  const home = join(f.root, '..', 'profiles');
  const remoteHome = join(f.root, '..', 'remote-profiles');
  const bin = join(f.root, '..', 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const sshLog = join(bin, 'ssh.log');
  const login = join(bin, 'login-shell');
  writeFileSync(login, `#!/bin/sh
test "$1" = -lc || exit 1
PATH="$LOGIN_PATH" exec /bin/sh -c "$2"
`, { mode: 0o755 });
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh
printf '%s\\n' "$@" >> ${JSON.stringify(sshLog)}
test "$#" = 5 || exit 1
case "$5" in
  git*|cd*|CDPATH=*) exec sh -c "$5" ;;
esac
export CODEX_HOME=${JSON.stringify(remoteHome)} SHELL=${JSON.stringify(login)} LOGIN_PATH="$PATH"
PATH=/missing exec /bin/sh -c "$5"
`, { mode: 0o755 });
  const invocation = (cwd, args = [], role = 'shipwright') => dispatchCall(f, [role, '27', '--workspace', 'w1', '--row', '1', '--cwd', cwd, ...args],
    { CODEX_HOME: home, PATH: bin + delimiter + process.env.PATH, DISPATCH_TRUST_WAIT_MS: '1' });
  const start = (cwd, args, role) => spawnSync(...invocation(cwd, args, role));
  const startAsync = (cwd, args) => promisify(execFile)(...invocation(cwd, args));
  return { f, home, remoteHome, sshLog, trees, start, startAsync };
}

function selectedProfile(f, home, cwd, callName) {
  const line = calls(f).filter(c => stepOf(c) === 'pane run').map(c => c.at(-1))
    .find(line => line.includes('started as ' + callName + '.'));
  assert.ok(line, 'pane run for ' + callName);
  const name = line.match(/'-p' '(nakama-build-[a-f0-9]{32})'/)?.[1];
  assert.ok(name, line);
  const body = readFileSync(join(home, name + '.config.toml'), 'utf8');
  const common = join(f.root, '.git');
  const grants = [git(cwd, 'rev-parse', '--absolute-git-dir'), ...['objects', 'logs', 'refs/heads', 'claims'].map(p => join(common, p))];
  assert.equal(body, ['default_permissions = "nakama-build"', '', '[permissions.nakama-build]', 'extends = ":workspace"', '',
    '[permissions.nakama-build.filesystem]', ...grants.map(p => JSON.stringify(p) + ' = "write"'),
    ...['commondir', 'gitdir', 'config.worktree'].map(file => JSON.stringify(join(grants[0], file)) + ' = "read"'), ''].join('\n'));
  return name;
}

it('selects distinct build profiles for overlapping starts and reuses the name on retry', async () => {
  const { f, home, trees, start, startAsync } = profileFixture();
  await Promise.all(trees.map((cwd, i) => startAsync(cwd, ['--name', 'build-' + i])));
  const names = trees.map((cwd, i) => selectedProfile(f, home, cwd, 'build-' + i));
  assert.notEqual(names[0], names[1]);
  const retry = start(trees[0], ['--name', 'build-retry']);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(selectedProfile(f, home, trees[0], 'build-retry'), names[0]);
});

it('prepares the mapped profile when only the saved target login shell finds node', () => {
  const { f, home, remoteHome, sshLog, trees, start } = profileFixture(true);
  const result = start(trees[0], ['--name', 'mapped-build']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(sshLog, 'utf8'), /^-o\nBatchMode=yes\n--\nuser@example\.com\n/);
  selectedProfile(f, remoteHome, trees[0], 'mapped-build');
  assert.equal(existsSync(home), false);
});

// v1 297: Codex saves the person's folder trust, and two screen tables, at the end of the build profile.
const savedTrust = '\n[projects."/work/tree \' one"]\ntrust_level = "trusted"\n';
const savedScreen = '\n[tui]\nscreen_reader_detection_done = true\n\n[tui.model_availability_nux]\n"gpt-6.1-sol" = 2\ngpt-6 = 1\n';

for (const mapped of [false, true]) {
  it(`keeps the folder trust Codex saved in a ${mapped ? 'mapped' : 'local'} build profile and adds none of its own`, () => {
    const { f, home, remoteHome, trees, start } = profileFixture(mapped);
    const dir = mapped ? remoteHome : home;
    assert.equal(start(trees[0], ['--name', 'first']).status, 0);
    // The exact text of a new profile, so it holds no trust entry.
    const file = join(dir, selectedProfile(f, dir, trees[0], 'first') + '.config.toml');
    const kitText = readFileSync(file, 'utf8');
    for (const [i, saved] of [savedTrust, savedTrust + savedScreen, savedScreen + savedTrust.replace('"trusted"', '"untrusted"')].entries()) {
      writeFileSync(file, kitText + saved);
      const again = start(trees[0], ['--name', 'again-' + i]);
      assert.equal(again.status, 0, again.stderr);
      assert.equal(readFileSync(file, 'utf8'), kitText + saved);
    }
  });
}

it('writes a build profile new when it holds anything beside the saved trust and screen tables', () => {
  const { f, home, trees, start } = profileFixture();
  assert.equal(start(trees[0], ['--name', 'first']).status, 0);
  const file = join(home, selectedProfile(f, home, trees[0], 'first') + '.config.toml');
  const kitText = readFileSync(file, 'utf8');
  const kept = kitText + savedTrust + savedScreen;
  writeFileSync(file, kept);
  assert.equal(start(trees[0], ['--name', 'kept']).status, 0);
  assert.equal(readFileSync(file, 'utf8'), kept, 'the same file without the extra line is kept');
  const cases = {
    'a grant right after the kit text': kitText + '"/" = "write"\n' + savedTrust,
    'a permission table': kept + '\n[permissions.nakama-build.network]\nenabled = true\n',
    'a permission line in [tui]': kitText + savedTrust + '\n[tui]\nscreen_reader_detection_done = true\ndefault_permissions = ":danger-full-access"\n',
    'only a permission line in [tui]': kitText + savedTrust + '\n[tui]\ndefault_permissions = ":danger-full-access"\n',
    'a second key in a projects table': kitText + savedTrust + 'sandbox_mode = "danger-full-access"\n',
    'a model count that is not an integer': kitText + savedTrust + '\n[tui.model_availability_nux]\n"gpt-6.1-sol" = "write"\n',
    'another tui table': kept + '\n[tui.other]\n"gpt-6.1-sol" = 2\n',
    'a comment': kept + '# mine\n',
    // Text a TOML parser rejects, so a kept file would stop the harness from starting.
    'a table twice': kept + '\n[tui]\nscreen_reader_detection_done = true\n',
    'a folder twice': kept + savedTrust,
    'a key twice in a table': kitText + savedTrust + 'trust_level = "trusted"\n',
    'a model twice, quoted and bare': kitText + savedTrust + '\n[tui.model_availability_nux]\n"gpt-6" = 1\ngpt-6 = 2\n',
    'a count with a leading zero': kitText + savedTrust + '\n[tui.model_availability_nux]\n"gpt-6.1-sol" = 01\n',
    'a count past 64 bits': kitText + savedTrust + '\n[tui.model_availability_nux]\n"gpt-6.1-sol" = 99999999999999999999\n',
    'an unknown escape in a folder': kitText + savedTrust.replace('/work', '/\\qwork'),
    'a DEL in a folder': kitText + savedTrust.replace('/work', '/\x7fwork'),
    'bytes that are not UTF-8': Buffer.concat([Buffer.from(kitText + '\n[projects."/'), Buffer.from([0xff]), Buffer.from('"]\ntrust_level = "trusted"\n')]),
    'a table with no line': kitText + savedTrust + '\n[tui]\n',
    'a line cut short': kitText + savedTrust.slice(0, -4),
    'a changed kit text': kept.replace('":workspace"', '":danger-full-access"'),
  };
  for (const [i, [label, text]] of Object.entries(cases).entries()) {
    writeFileSync(file, text);
    rmSync(f.callLog); // each case is a start of its own, not a ninth open pane
    const again = start(trees[0], ['--name', 'again-' + i]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readFileSync(file, 'utf8'), kitText, label);
  }
});

// v1 229: the refusal used to be the stack trace of the script that writes the profile.
for (const mapped of [false, true]) {
  for (const role of ['musician', 'shipwright']) {
    it(`refuses a ${mapped ? 'mapped' : 'local'} ${role} build from the main checkout in one line that names the fix`, () => {
      const { f, home, remoteHome, start } = profileFixture(mapped);
      // A lane name is unique in the staffing file, so the musician's machine comes per call.
      const result = start(f.root, mapped && role === 'musician' ? ['--machine', 'box-a'] : [], role);
      assert.equal(result.status, 1, result.stderr);
      const lines = result.stderr.split('\n').filter(line => line.includes('linked worktree'));
      assert.equal(lines.length, 1, result.stderr);
      assert.match(lines[0], /^dispatch: .*needs a linked worktree.*--cwd <worktree>.*Nothing was started\./);
      assert.equal(lines[0].includes('--worktree <new-branch>'), !mapped, 'a mapped start cannot use --worktree');
      assert.equal(/private\/handoffs\//.test(lines[0]), role === 'musician');
      // A worktree's private/ can be a link into the main checkout, which the profile cannot write.
      assert.equal(/handoffs\/ under the folder `git rev-parse --git-dir` prints/.test(lines[0]), role === 'musician');
      assert.doesNotMatch(lines[0], /worktree's private\//);
      assert.doesNotMatch(result.stderr, /^\s+at |Error:|Node\.js v/m);
      assert.ok(!calls(f).some(c => ['tab create', 'pane split', 'pane run'].includes(stepOf(c))));
      for (const dir of [home, remoteHome]) assert.equal(existsSync(dir), false);
    });
  }
}

it('refuses to open a pane when the profile home is a plain file', () => {
  const { f, home, trees, start } = profileFixture();
  writeFileSync(home, '');
  const result = start(trees[0]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /would lose config-uncertain/);
  assert.deepEqual(calls(f), []);
});

it('describes a mapped build profile on dry-run without writing or contacting the machine', () => {
  const { f, home, remoteHome, sshLog, trees, start } = profileFixture(true);
  const result = start(trees[0], ['--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).command, /'-p' 'nakama-build-<worktree>'/);
  for (const file of [home, remoteHome, sshLog]) assert.equal(existsSync(file), false);
  assert.deepEqual(calls(f), []);
});

// v1 91: a mapped review names a settings file that exists on the target, as an absolute path. The fake ssh
// runs the command on this machine, so "the target" is a second folder here, with its own layout.
// By default agy's adapter loses sessionSettings, so it stands for one whose start line names a file on the
// target. With sessionSettings (v1 124) the file is read on this machine instead.
function reviewFixture(harness = 'agy', command = 'agy', { sessionSettings = false } = {}) {
  const f = fixture();
  const staffing = makeStaffing(localRow);
  staffing.roles.swordsman = [{ ...reviewer, harness, provider: 'anthropic', lane: 'far-lane' }];
  writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  cpSync(join(REPO_ROOT, 'kit/adapters', harness), join(f.root, 'docs/agents/adapters', harness), { recursive: true });
  if (!sessionSettings) {
    const file = join(f.root, 'docs/agents/adapters', harness, 'adapter.json');
    const adapter = JSON.parse(readFileSync(file, 'utf8'));
    delete adapter.sessionSettings;
    // Nor does it read the project for programs (v1 394): these stubs answer the settings lookup only.
    delete adapter.userRules;
    writeFileSync(file, JSON.stringify(adapter));
  }
  writeFileSync(join(f.root, command), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(f.root, 'ssh'), '#!/bin/sh\ntest "$4" = user@example.com || exit 1\nexec sh -c "$5"\n', { mode: 0o755 });
  writeFileSync(join(f.root, 'brief.md'), 'Review it.\n');
  return f;
}

function targetRepo(...files) {
  const root = realpathSync(makeTempRoot('nakama-target-'));
  git(root, 'init', '-q');
  for (const file of files) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), '{}\n');
  }
  return root;
}

const review = (f, cwd, ...more) => run(f, ['swordsman', '27', '--workspace', 'w1', '--cwd', cwd, '--brief', 'brief.md', ...more],
  { DISPATCH_TRUST_WAIT_MS: '1' });
const settingsOnLine = (f) => calls(f).find((c) => stepOf(c) === 'pane run')?.at(-1).match(/'--settings' '([^']+)'/)?.[1];

describe('a mapped review passes a settings path that exists on the target (v1 91)', () => {
  for (const [layout, file, harness, command] of [
    ['kit source', 'kit/adapters/agy/reviewer-settings.json', 'agy', 'agy'],
    ['installed', 'docs/agents/adapters/agy/reviewer-settings.json', 'agy', 'agy'],
    ['installed, claude-code', 'scripts/adapters/claude-code/statusline-settings.json', 'claude-code', 'claude'],
    ['kit source, claude-code', 'kit/adapters/claude-code/statusline-settings.json', 'claude-code', 'claude'],
  ]) {
    it(`${layout} layout, from a subdirectory --cwd`, () => {
      const f = reviewFixture(harness, command);
      const target = targetRepo(file);
      mkdirSync(join(target, 'sub/dir'), { recursive: true });
      const r = review(f, join(target, 'sub/dir'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(settingsOnLine(f), join(target, file));
    });
  }

  // A session-settings adapter's file is read here and written on the target, which names it in its reply.
  // HOME and SHELL are fixed so neither this machine's agy settings nor its login files reach the test.
  function sessionReview(script) {
    const f = reviewFixture('agy', 'agy', { sessionSettings: true });
    writeFileSync(join(f.root, 'ssh'), `#!/bin/sh\ncase "$5" in *--input-type*) ;; *) exec sh -c "$5" ;; esac\n${script}`);
    const home = makeTempRoot('nakama-home-');
    const target = targetRepo();
    const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--cwd', target, '--brief', 'brief.md'],
      { DISPATCH_TRUST_WAIT_MS: '1', HOME: home, SHELL: '/bin/sh', TMPDIR: join(f.root, '..') });
    return { f, r, target };
  }

  for (const [where, script] of [
    ['with no newline', 'printf /etc/motd\nsh -c "$5"; s=$?\nprintf trailer\nexit $s\n'],
    ['on their own lines', 'echo "/etc/motd: welcome"\nsh -c "$5"; s=$?\necho bye\nexit $s\n'],
  ]) {
    it(`passes the session settings file written on the target, with text around the reply ${where}`, () => {
      const { f, r, target } = sessionReview(script);
      assert.equal(r.status, 0, r.stderr);
      const file = settingsOnLine(f);
      assert.ok(file?.startsWith(join(f.root, '..', 'nakama-settings-')) && file.endsWith('/settings.json'), file);
      const { allow } = JSON.parse(readFileSync(file, 'utf8')).permissions;
      assert.ok(allow.includes(`read_file(${join(target, '.git/briefs')})`), String(allow));
    });
  }

  for (const [kind, script] of [
    // The project check (v1 394) comes first and is answered as it is; only the settings reply is wrong.
    ['without markers', 'in=$(cat)\ncase "$in" in *findProjectPrograms*) printf %s "$in" | node --input-type=commonjs - ;; *) printf /tmp/nakama-settings-abcdef/settings.json ;; esac\n'],
    ['with text inside the path', 'sh -c "$5" | sed "s|/settings.json|/noise/settings.json|"\n'],
    ['that is a relative path', 'sh -c "$5" | sed "s|:/[^>]*/nakama|:nakama|"\n'],
  ]) {
    it(`refuses a session settings reply ${kind}`, () => {
      const { f, r } = sessionReview(script);
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /cannot prepare session settings: invalid target response/);
      assert.equal(settingsOnLine(f), undefined);
    });
  }

  it('refuses a project check reply that lacks the marks, and starts nothing (v1 394)', () => {
    const { f, r } = sessionReview(`printf '{"file":"sample","rules":[]}'\n`);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /cannot check agy user rules on box-a/);
    assert.equal(calls(f).some((c) => stepOf(c) === 'pane run'), false);
  });

  it('refuses a missing file with one line naming the path and the machine, and starts nothing', () => {
    const f = reviewFixture();
    const target = targetRepo();
    const r = review(f, target);
    assert.equal(r.status, 1);
    const line = r.stderr.split('\n').find((l) => l.includes('reviewer-settings.json'));
    assert.ok(line?.includes('box-a') && line.includes(`${target}/`), r.stderr);
    assert.deepEqual([...new Set(calls(f).map(stepOf))], ['machine list', 'pane list']);
    assert.equal(existsSync(join(target, '.git/briefs')), false);
    assert.match(parseLog(readFileSync(f.callLog, 'utf8'))[0].result, /^failed: .*reviewer-settings\.json/);
  });

  for (const [kind, stray, harness, command] of [
    ['a tool-set file under scripts/adapters', 'scripts/adapters/agy/reviewer-settings.json', 'agy', 'agy'],
    ['a start-argument file under docs/agents/adapters', 'docs/agents/adapters/claude-code/statusline-settings.json', 'claude-code', 'claude'],
  ]) {
    it(`does not accept ${kind}`, () => {
      const f = reviewFixture(harness, command);
      const r = review(f, targetRepo(stray));
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /settings\.json is not on machine box-a/);
      assert.equal(settingsOnLine(f), undefined);
    });
  }

  // The fixture's agy adapter, with its review settings written another way.
  function setSettings(f, words) {
    const file = join(f.root, 'docs/agents/adapters/agy/adapter.json');
    const adapter = JSON.parse(readFileSync(file, 'utf8'));
    adapter.toolSets.review = ['--mode', 'plan', ...words];
    writeFileSync(file, JSON.stringify(adapter));
  }

  for (const [kind, name] of [['', 'reviewer-settings.json'], [' and an apostrophe in the path', "reviewer's-settings.json"]]) {
    it(`checks --settings=<path>${kind}`, () => {
      const f = reviewFixture();
      setSettings(f, [`--settings={adapterDir}/agy/${name}`]);
      const missing = review(f, targetRepo());
      assert.equal(missing.status, 1, missing.stderr);
      assert.ok(missing.stderr.includes(`${name} is not on machine box-a`), missing.stderr);
      const target = targetRepo(`kit/adapters/agy/${name}`);
      const r = review(f, target);
      assert.equal(r.status, 0, r.stderr);
      const line = calls(f).find((c) => stepOf(c) === 'pane run').at(-1);
      assert.ok(line.includes(shellQuote(`--settings=${join(target, 'kit/adapters/agy', name)}`)), line);
    });
  }

  it('checks a separate --settings path that holds an apostrophe', () => {
    const f = reviewFixture();
    setSettings(f, ['--settings', "{adapterDir}/agy/reviewer's-settings.json"]);
    const r = review(f, targetRepo());
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /reviewer's-settings\.json is not on machine box-a/);
  });

  const settingsFile = 'kit/adapters/agy/reviewer-settings.json';
  const runLine = (f) => calls(f).find((c) => stepOf(c) === 'pane run')?.at(-1);
  const settingsValues = (f) => [...(runLine(f) ?? '').matchAll(/'--settings' '([^']+)'/g)].map((m) => m[1]);

  for (const [mode, settings] of [['absent', []], ['inline', ['--settings', '{}']]]) {
    it(`verifies mapped main before copying a brief with ${mode} settings (160)`, () => {
      const f = reviewFixture();
      setSettings(f, settings);
      const target = targetRepo();
      git(target, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base', '--allow-empty');
      const store = join(target, 'store.git');
      const wt = join(target, 'linked');
      git(target, 'clone', '-q', '--bare', '.', store);
      git(store, 'worktree', 'add', '-q', '--detach', wt);
      const refused = review(f, wt);
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /cannot verify.*main checkout/);
      assert.ok(refused.stderr.includes(wt) && refused.stderr.includes('box-a'), refused.stderr);
      assert.equal(existsSync(join(store, 'briefs')), false);
      assert.ok(!calls(f).some(c => ['tab create', 'pane split', 'pane run'].includes(stepOf(c))));
      const unborn = review(f, targetRepo());
      assert.equal(unborn.status, 0, unborn.stderr);
    });
  }

  it('recognizes main setup links under the mapped login shell (160)', { skip: spawnSync('zsh', ['-fc', 'exit 0']).status !== 0 }, () => {
    const f = reviewFixture();
    setSettings(f, []);
    writeFileSync(join(f.root, 'ssh'), '#!/bin/sh\nexec zsh -fc "$5"\n');
    const target = targetRepo();
    git(target, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    const setup = join(target, 'scripts/worktree-setup.sh');
    cpSync(join(REPO_ROOT, 'scripts/worktree-setup.sh'), setup);
    git(target, 'add', '.');
    git(target, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base');
    const wt = join(target, 'linked');
    git(target, 'worktree', 'add', '-q', '--detach', wt);
    mkdirSync(join(target, '.agents/skills'), { recursive: true });
    execFileSync(setup, [wt], { env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))) });
    writeFileSync(join(wt, '.agents/plugins.json'), '{}');
    const r = review(f, wt);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stderr.includes('.agents/plugins.json'), r.stderr);
    assert.doesNotMatch(r.stderr, /\.agents\/skills/);
  });

  it('keeps a missing comparison ref advisory on a verified mapped checkout (160)', () => {
    const f = reviewFixture();
    setSettings(f, []);
    const target = targetRepo();
    git(target, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    git(target, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base', '--allow-empty');
    const wt = join(target, 'linked');
    git(target, 'worktree', 'add', '-q', '--detach', wt);
    const r = review(f, wt);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /cannot compare/);
    assert.ok(runLine(f));
  });

  for (const missing of [false, true]) {
    it(`mapped coordinator ${missing ? 'refuses a branch-only launcher' : 'runs the main launcher in the linked project'} (160)`, () => {
      const f = reviewFixture('codex', 'codex');
      const staffing = makeStaffing(localRow);
      staffing.roles.helmsman = [{ ...remoteRow, harness: 'codex', provider: 'openai' }];
      writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
      const launcher = 'docs/agents/adapters/codex/coordinate.mjs';
      const target = targetRepo(launcher);
      writeFileSync(join(target, launcher), 'console.log("main", process.cwd())');
      git(target, 'add', '.');
      git(target, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base');
      const wt = join(target, 'linked');
      git(target, 'worktree', 'add', '-q', '--detach', wt);
      writeFileSync(join(wt, launcher), 'console.log("branch", process.cwd())');
      if (missing) rmSync(join(target, launcher));
      const r = run(f, ['helmsman', '27', '--workspace', 'w1', '--cwd', wt, '--brief', 'brief.md'], { DISPATCH_TRUST_WAIT_MS: '1' });
      if (missing) {
        assert.equal(r.status, 1, r.stderr);
        assert.ok(r.stderr.includes(join(target, launcher)), r.stderr);
        assert.ok(!calls(f).some(c => ['tab create', 'pane split', 'pane run'].includes(stepOf(c))));
      } else {
        assert.equal(r.status, 0, r.stderr);
        assert.ok(calls(f).find(c => stepOf(c) === 'tab create').includes(wt));
        const output = execFileSync('sh', ['-c', runLine(f)], { cwd: wt, encoding: 'utf8' });
        assert.equal(output.trim(), 'main ' + wt);
      }
    });
  }

  it('pins a mapped pi coordinator guard to main and refuses a branch-only guard (160)', () => {
    const f = reviewFixture('pi', 'pi');
    const staffing = makeStaffing(localRow);
    staffing.roles.helmsman = [{ ...remoteRow, harness: 'pi', provider: 'local', backend: 'ollama' }];
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
    const guard = 'docs/agents/adapters/pi/coordinate-guard.ts';
    const target = targetRepo(guard);
    git(target, 'add', '.');
    git(target, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base');
    const wt = join(target, 'linked');
    git(target, 'worktree', 'add', '-qb', 'side', wt);
    const launch = () => run(f, ['helmsman', '27', '--workspace', 'w1', '--cwd', wt, '--brief', 'brief.md'], { DISPATCH_TRUST_WAIT_MS: '1' });
    const r = launch();
    assert.equal(r.status, 0, r.stderr);
    assert.ok(runLine(f).includes(join(target, guard)), runLine(f));
    rmSync(join(target, guard));
    const missing = launch();
    assert.equal(missing.status, 1, missing.stderr);
    assert.ok(missing.stderr.includes(join(target, guard)), missing.stderr);
  });

  it('uses the mapped main checkout for literal and token settings and reports changes through banners (160)', () => {
    const target = targetRepo(settingsFile, 'cfg/review.json');
    git(target, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    git(target, 'add', '.');
    git(target, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base');
    const wt = join(target, 'linked');
    git(target, 'worktree', 'add', '-qb', 'side', wt);
    mkdirSync(join(wt, '.claude'));
    writeFileSync(join(wt, '.claude/settings.json'), '{}');
    git(wt, 'add', '.claude');
    git(wt, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'settings');
    writeFileSync(join(wt, settingsFile), 'changed');
    writeFileSync(join(wt, 'cfg/review.json'), 'changed');
    mkdirSync(join(wt, 'sub/.codex'), { recursive: true });
    writeFileSync(join(wt, 'sub/.codex/config.toml'), '# changed');
    mkdirSync(join(wt, 'scripts/hooks'), { recursive: true });
    writeFileSync(join(wt, 'scripts/hooks/pre-commit'), 'changed');
    const f = reviewFixture();
    setStartSettings(f, 'cfg/review.json');
    writeFileSync(join(f.root, 'ssh'), `#!/bin/sh
case "$5" in *--show-toplevel*) printf welcome ;; *) exec sh -c "$5" ;; esac
sh -c "$5"; s=$?; printf bye; exit $s
`);
    const r = review(f, join(wt, 'sub'));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(settingsValues(f), [join(target, 'cfg/review.json'), join(target, settingsFile)]);
    for (const file of ['.claude/settings.json', settingsFile, 'scripts/hooks/pre-commit', 'cfg/review.json', 'sub/.codex/config.toml']) {
      assert.ok(r.stderr.includes(file), r.stderr);
    }
    rmSync(join(target, 'cfg/review.json'));
    const missing = review(f, wt);
    assert.equal(missing.status, 1);
    assert.ok(missing.stderr.includes('settings file ' + join(target, 'cfg/review.json')), missing.stderr);
  });

  it('checks a literal relative --settings path from the repo root of cwd', () => {
    const f = reviewFixture();
    setSettings(f, ['--settings', 'cfg/review.json']);
    const missing = review(f, targetRepo());
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /cfg\/review\.json is not on machine box-a/);
    const target = targetRepo('cfg/review.json', 'sub/keep');
    const r = review(f, join(target, 'sub'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(settingsOnLine(f), join(target, 'cfg/review.json'));
  });

  it('checks a literal absolute --settings path where it says', () => {
    const f = reviewFixture();
    const there = join(targetRepo('review.json'), 'review.json');
    setSettings(f, ['--settings', `${there}.gone`]);
    const missing = review(f, targetRepo());
    assert.equal(missing.status, 1, missing.stderr);
    assert.ok(missing.stderr.includes(`settings file ${there}.gone is not on machine box-a`), missing.stderr);
    assert.equal(settingsOnLine(f), undefined);
    setSettings(f, [`--settings=${there}`]);
    const r = review(f, targetRepo());
    assert.equal(r.status, 0, r.stderr);
    assert.ok(runLine(f).includes(shellQuote(`--settings=${there}`)), runLine(f));
  });

  it('passes an inline JSON object as written, and looks up null or a list as a path', () => {
    const f = reviewFixture();
    setSettings(f, ['--settings', '{"agentMode":"plan"}']);
    const r = review(f, targetRepo());
    assert.equal(r.status, 0, r.stderr);
    assert.equal(settingsOnLine(f), '{"agentMode":"plan"}');
    for (const name of ['null', '[]']) {
      const other = reviewFixture();
      setSettings(other, ['--settings', name]);
      const missing = review(other, targetRepo());
      assert.equal(missing.status, 1, missing.stderr);
      assert.ok(missing.stderr.includes(`/${name} is not on machine box-a`), missing.stderr);
      assert.equal(settingsOnLine(other), undefined);
    }
  });

  it('looks up ./{adapterDir} in the target layouts', () => {
    const f = reviewFixture();
    setSettings(f, ['--settings', './{adapterDir}/agy/reviewer-settings.json']);
    const target = targetRepo(settingsFile);
    const r = review(f, target);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(settingsOnLine(f), join(target, settingsFile));
  });

  it('keeps the refusal on one line when the missing name holds a newline', () => {
    const f = reviewFixture();
    setSettings(f, ['--settings', 'cfg/re\nview.json']);
    const r = review(f, targetRepo());
    assert.equal(r.status, 1, r.stderr);
    const line = r.stderr.split('\n').find((l) => l.includes('Nothing was started'));
    assert.match(line ?? '', /settings file \/.*cfg\/re view\.json is not on machine box-a/);
  });

  // The start line's own --settings, before the tool set's.
  function setStartSettings(f, value) {
    const file = join(f.root, 'docs/agents/adapters/agy/adapter.json');
    const adapter = JSON.parse(readFileSync(file, 'utf8'));
    adapter.start.args.splice(adapter.start.args.indexOf('{toolset}'), 0, '--settings', value);
    writeFileSync(file, JSON.stringify(adapter));
  }

  it('looks up a literal path apart from a filled one spelled the same here', () => {
    const f = reviewFixture();
    setStartSettings(f, '{adapterDir}/agy/reviewer-settings.json');
    setSettings(f, ['--settings', 'scripts/adapters/agy/reviewer-settings.json']);
    const r = review(f, targetRepo(settingsFile));
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /scripts\/adapters\/agy\/reviewer-settings\.json is not on machine box-a/);
    assert.equal(settingsOnLine(f), undefined);
  });

  it('looks up a start argument apart from a tool-set one when both name one folder here', () => {
    const f = reviewFixture();
    setStartSettings(f, '{adapterDir}/agy/reviewer-settings.json');
    cpSync(join(f.root, 'docs/agents/adapters'), join(f.root, 'kit/adapters'), { recursive: true });
    // Now a kit source tree, where both kinds read kit/adapters here.
    mkdirSync(join(f.root, 'kit/scripts'), { recursive: true });
    mkdirSync(join(f.root, 'kit/docs/agents'), { recursive: true });
    writeFileSync(join(f.root, 'kit/scripts/dispatch.mjs'), '');
    renameSync(join(f.root, 'docs/agents/staffing.json'), join(f.root, 'kit/docs/agents/staffing.json'));
    rmSync(join(f.root, 'docs/agents/adapters'), { recursive: true });
    const files = ['scripts/adapters/agy/reviewer-settings.json', 'docs/agents/adapters/agy/reviewer-settings.json'];
    const target = targetRepo(...files);
    const r = review(f, target);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(settingsValues(f), files.map((file) => join(target, file)));
  });

  for (const [where, script] of [
    ['on their own lines', 'echo "/etc/motd: welcome"\nsh -c "$5"; s=$?\necho bye\nexit $s\n'],
    ['with no newline', 'printf /etc/motd\nsh -c "$5"; s=$?\nprintf trailer\nexit $s\n'],
  ]) {
    it(`keeps text before and after the reply ${where} out of the path`, () => {
      const f = reviewFixture();
      // Only the settings lookup is noisy here; the brief copy is another reply.
      writeFileSync(join(f.root, 'ssh'), `#!/bin/sh\ncase "$5" in *--show-toplevel*) ;; *) exec sh -c "$5" ;; esac\n${script}`);
      const target = targetRepo(settingsFile);
      const r = review(f, target);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(settingsOnLine(f), join(target, settingsFile));
      const missing = review(f, targetRepo());
      assert.equal(missing.status, 1, missing.stderr);
      assert.match(missing.stderr, /settings file \/\S+reviewer-settings\.json is not on machine box-a/);
      assert.doesNotMatch(missing.stderr, /motd/);
    });
  }

  for (const [kind, script] of [['without markers', 'echo /work/clone/x\n'], ['holding a second path line', 'sh -c "$5" | sed "s|/kit/|\\n/kit/|"\n']]) {
    it(`refuses a reply ${kind}`, () => {
      const f = reviewFixture();
      writeFileSync(join(f.root, 'ssh'), `#!/bin/sh\n${script}`);
      const r = review(f, targetRepo(settingsFile));
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /cannot check settings file .* on machine box-a: unexpected reply/);
      assert.equal(settingsOnLine(f), undefined);
    });
  }

  it('refuses when the target cannot be asked', () => {
    const f = reviewFixture();
    writeFileSync(join(f.root, 'ssh'), '#!/bin/sh\necho "no route" >&2\nexit 255\n');
    const r = review(f, ABS);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cannot check .*reviewer-settings\.json on machine box-a: no route/);
    assert.equal(settingsOnLine(f), undefined);
  });

  it('with --clone, looks in the clone once it exists', () => {
    const f = reviewFixture();
    git(f.root, 'add', 'docs/agents/adapters');
    git(f.root, '-c', 'user.name=fixture', '-c', 'user.email=<you@example.com>', 'commit', '-qm', 'base');
    git(f.root, 'branch', '-M', 'main');
    git(f.root, 'branch', 'build/27');
    writeFileSync(join(f.root, 'scp'), '#!/bin/sh\ncp "$4" "${5#*:}"\n', { mode: 0o755 });
    const clone = join(realpathSync(makeTempRoot('nakama-target-')), 'clone');
    const r = review(f, clone, '--clone', '--branch', 'build/27');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(settingsOnLine(f), join(clone, 'docs/agents/adapters/agy/reviewer-settings.json'));
  });
});

it('a later mapped reviewer needs the named machine and the marker in the target clone', () => {
  const f = reviewFixture();
  git(f.root, 'add', 'docs/agents/adapters');
  git(f.root, '-c', 'user.name=fixture', '-c', 'user.email=<you@example.com>', 'commit', '-qm', 'base');
  git(f.root, 'branch', '-M', 'main');
  git(f.root, 'branch', 'build/27');
  writeFileSync(join(f.root, 'scp'), '#!/bin/sh\ncp "$4" "${5#*:}"\n', { mode: 0o755 });
  const clone = join(realpathSync(makeTempRoot('nakama-target-')), 'clone');
  const first = review(f, clone, '--clone', '--branch', 'build/27');
  assert.equal(first.status, 0, first.stderr);
  cpSync(join(REPO_ROOT, 'test/fixtures/trust-panes/agy.txt'), f.log + '.pane');
  function check(label, count) {
    assert.equal(run(f, ['--trust-machines', label]).status, 0);
    rmSync(f.log + '.agent', { force: true });
    rmSync(f.log);
    const later = review(f, clone);
    assert.equal(later.status, 0, later.stderr);
    assert.equal(calls(f).filter(c => stepOf(c) === 'pane send-keys').length, count, later.stdout);
  }
  check('local', 0);
  check('box-a', 1);
  rmSync(join(clone, '.git/dispatch-clone'));
  check('box-a', 0);
});

for (const variant of ['trailing slash', 'symlink']) {
  it(`mapped coordinator relief resolves the launcher with a ${variant} in --cwd`, (t) => {
    const f = relief.fixture(t);
    relief.mapped(f);
    f.handoff();
    const wrapper = { ...relief.adapter('node'), harness: 'stub', coordinateScript: 'stub/coordinate.mjs', toolSets: { coordinate: ['--ask', 'never'] } };
    wrapper.start.args = ['--model', '{model}', '{toolset}', '{prompt}'];
    const adapters = join(f.root, 'docs/agents/adapters');
    writeFileSync(join(adapters, 'stub/adapter.json'), JSON.stringify(wrapper));
    const launcher = join(adapters, wrapper.coordinateScript);
    writeFileSync(launcher, '');
    const cwd = variant === 'symlink' ? join(f.dir, 'linked-root') : `${f.root}/`;
    if (variant === 'symlink') symlinkSync(f.root, cwd, 'dir');
    const result = f.relieve(['--handoff', relief.HANDOFF, '--cwd', cwd]);
    assert.equal(result.status, 0, result.stderr);
    const line = f.calls().filter((c) => c.includes('run')).at(-1).at(-1);
    assert.ok(line.includes(shellQuote(launcher)), line);
  });
}
