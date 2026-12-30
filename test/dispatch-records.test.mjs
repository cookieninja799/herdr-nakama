// crew-visibility 02: dispatch records the pane, the start mark and the claim environment.
// Driven through a stand-in Herdr command and a scratch repo: no real pane is opened here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, symlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, hostname } from 'node:os';
import { herdr } from '../kit/scripts/dispatch-core.mjs';
import { hostLabel, configuredHost, maskedHost } from '../kit/scripts/host-label.mjs';
import { parseLog, openCalls } from '../kit/scripts/call-log.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');
const TICKET = 'docs/plans/feat/issues/27-thing.md';

const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'] };
const row = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x', subscription: 'secret-plan-name', account: 'secret-account-name' };
const ROLE_NAMES = ['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'];
const reviewer = { harness: 'stub-harness', model: 'other-1', provider: 'otherco', rung: 'trial', reviews: ['stubco'], when: 'x' };
const staffing = { roles: { ...Object.fromEntries(ROLE_NAMES.map((r) => [r, [row]])), swordsman: [reviewer] }, calls: {} };

function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

// The stand-in Herdr: logs its arguments, copies the call log as it stands when `pane run`
// arrives (so a test can see what was written before the run step), and fails the step
// named in STUB_FAIL ("pane run", "tab create", "pane rename").
function fixture() {
  const root = makeTempRoot('nakama-records-');
  git(root, 'init', '-q');
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, TICKET), '# 27\n');
  const base = join(root, '..', root.split('/').pop());
  const log = `${base}-herdr.log`;
  const snap = `${base}-at-run.jsonl`;
  const bin = `${base}-herdr.mjs`;
  const callLog = join(root, '.git', 'calls.jsonl');
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const step = a.slice(0, 2).join(' ');
if (step === 'pane run' && existsSync('.git/crew-snapshot.json')) {
  writeFileSync('before-run.json', readFileSync('.git/crew-snapshot.json'));
}
if (step === 'pane run') writeFileSync(${JSON.stringify(snap)}, existsSync(${JSON.stringify(callLog)}) ? readFileSync(${JSON.stringify(callLog)}, 'utf8') : '');
if (process.env.STUB_FAIL === step) { console.error('stub refused ' + step); process.exit(1); }
if (step === 'agent rename' && process.env.TAKEN && !existsSync('taken')) {
  writeFileSync('taken', a[3]);
  console.error(JSON.stringify({ error: { code: 'agent_name_taken' } }));
  process.exit(1);
}
const split = process.env.STUB_SPLIT === '1';
if (split && step === 'tab list') console.log(JSON.stringify({ result: { tabs: [{ tab_id: 'w1:t1', label: 'fe27 thing' }] } }));
else if (split && step === 'agent list') console.log(JSON.stringify({ result: { agents: [{ name: 'fe27-earlier', pane_id: 'w1:p1', tab_id: 'w1:t1' }] } }));
else if (step === 'agent list') console.log(JSON.stringify({ result: { agents: [] } }));
else if (split && step === 'pane layout') console.log(JSON.stringify({ result: { layout: { panes: [{ pane_id: 'w1:p1', rect: { x: 0, y: 0, width: 188, height: 47 } }] } } }));
else if (split && step === 'pane split') console.log(JSON.stringify({ result: { pane: { pane_id: 'w1:p2' } } }));
else if (step === 'tab create') console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));
else if (step === 'agent get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, bin, log, snap, callLog };
}

function run(f, argv, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, CREW_BOARD_HERDR: f.bin, ...extraEnv },
  });
}
const lines = (file) => (existsSync(file) ? parseLog(readFileSync(file, 'utf8')) : []);
const herdrCalls = (f) => readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const envOf = (call) => call.flatMap((word, i) => (word === '--env' ? [call[i + 1]] : []));

const snapshot = (f, file = '.git/crew-snapshot.json') => JSON.parse(readFileSync(join(f.root, file), 'utf8'));

describe('snapshot after a fact changes', () => {
  it('shows the assignment before launch, the start, then a bound claim and its reason', () => {
    const f = fixture();
    const start = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(start.status, 0, start.stderr);
    assert.equal(snapshot(f, 'before-run.json').rows[0].facts.call.value, 'never-launched');
    assert.equal(snapshot(f).rows[0].facts.call.value, 'started');

    const [call] = lines(f.callLog);
    const claim = spawnSync('node', [join(KIT, 'scripts/crew-status.mjs'), 'blocked', 'blocked-on=28', 'waiting for review'], {
      cwd: f.root, encoding: 'utf8',
      env: { ...process.env, NAKAMA_CALL_ID: call.id, NAKAMA_AGENT: call.agent, CREW_BOARD_HERDR: f.bin },
    });
    assert.equal(claim.status, 0, claim.stderr);
    const [row] = snapshot(f).rows;
    assert.equal(row.lane, 'blocked');
    assert.match(row.detail, /waiting for review/);
  });

  it('keeps the eighth pane and refuses the ninth without reaching Herdr', () => {
    const f = fixture();
    const time = new Date().toISOString();
    const calls = Array.from({ length: 8 }, (_, n) => ({
      id: String(n), ticket: TICKET, caller: 'captain', callee: 'sniper', depth: 0, turns: null,
      time, started: time, machine: n ? 'local' : 'away', pane: 'p' + n, result: null,
    }));
    writeFileSync(f.callLog, calls.map(c => JSON.stringify(c)).join('\n') + '\n');
    const refused = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /cap of 8/);
    assert.equal(snapshot(f).rows.length, 8);
    assert.equal(existsSync(f.log), false);
  });

  it('keeps a renamed start until a later explicit board read observes its disappearance', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1'], { TAKEN: '1' });
    assert.equal(r.status, 0, r.stderr);
    const [open, , renamed] = lines(f.callLog);
    assert.notEqual(open.agent, renamed.agent);
    assert.equal(snapshot(f).rows[0].facts.call.value, 'started');
    execFileSync('node', [join(KIT, 'scripts/crew-board.mjs')], {
      cwd: f.root, env: { ...process.env, CREW_BOARD_HERDR: f.bin },
    });
    assert.equal(snapshot(f).rows[0].state, 'lost');
  });

  for (const alias of [false, true]) it(`publishes a ${alias ? 'symlinked' : 'physical'} local clone claim only for the registered call`, () => {
    const f = fixture();
    git(f.root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    git(f.root, '-c', 'user.name=t', '-c', 'user.email=<you@example.com>', 'commit', '--allow-empty', '-qm', 'base');
    const parent = join(f.root, '..', 'parent');
    mkdirSync(parent);
    if (alias) symlinkSync(parent, parent + '-alias', 'dir');
    const clone = join(alias ? parent + '-alias' : parent, 'clone');
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--clone', '--cwd', clone]);
    assert.equal(r.status, 0, r.stderr);
    const pane = envOf(herdrCalls(f).find(c => c[1] === 'create'));
    const env = Object.fromEntries(pane.map(pair => [pair.split('=')[0], pair.slice(pair.indexOf('=') + 1)]));
    const claim = (extra = {}) => execFileSync('node', [join(KIT, 'scripts/crew-status.mjs'), 'needs-decision', 'which design?'], {
      cwd: clone, env: { ...process.env, ...env, CREW_BOARD_HERDR: f.bin, ...extra },
    });
    const before = snapshot(f);
    claim({ NAKAMA_CALL_ID: 'other' });
    assert.deepEqual(snapshot(f), before);
    claim();
    assert.equal(snapshot(f).rows[0].lane, 'waiting');
    assert.match(snapshot(f).rows[0].detail, /which design/);
    assert.ok(!JSON.stringify(snapshot(f)).includes(f.root));
  });

  it('keeps only the latest refusal through a rebuild without moving queued work', () => {
    const f = fixture();
    writeFileSync(join(f.root, TICKET), '**Status:** ready-for-agent\n');
    writeFileSync(join(f.root, '.git/crew-snapshot.json'), '{"rows":[{}]}');
    for (const role of ['swordsman', 'navigator']) {
      const r = run(f, [role, '27', '--workspace', 'w1', '--caller', 'shipwright']);
      assert.notEqual(r.status, 0);
      assert.equal(snapshot(f).latestRefusal.id, lines(f.callLog).at(-1).id);
    }
    execFileSync('node', [join(KIT, 'scripts/crew-board.mjs')], {
      cwd: f.root, env: { ...process.env, CREW_BOARD_HERDR: f.bin },
    });
    const [first, last] = lines(f.callLog);
    const board = snapshot(f);
    assert.deepEqual(board.latestRefusal, { id: last.id, time: last.time, ticket: TICKET, reason: last.result.slice('refused: '.length) });
    assert.ok(!JSON.stringify(board).includes(first.id));
    assert.deepEqual(board.rows.map(r => r.lane), ['queued']);
    assert.equal(board.crew.count, 0);
  });

  it('warns once and keeps the logged result when the snapshot cannot be written', () => {
    const f = fixture();
    mkdirSync(join(f.root, '.git/crew-snapshot.json'));
    const r = run(f, ['--log-result', '27', 'sniper', 'DONE sniper x: ok', '--keep-pane']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(lines(f.callLog).at(-1).result, 'DONE sniper x: ok');
    assert.match(r.stderr.trim(), /^dispatch: warning: .*snapshot.*$/);
  });
});

describe('the call line and the started mark (crew-visibility 02)', () => {
  it('writes the open line before the run step, with harness, model, rung, host, pane, agent and the ticket path', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    const atRun = lines(f.snap);
    assert.equal(atRun.length, 1, 'one line when the run step arrives');
    const open = atRun[0];
    assert.equal(open.result, null);
    assert.equal(open.started, undefined, 'no started mark before the run step');
    assert.equal(open.harness, 'stub-harness');
    assert.equal(open.model, 'stub-1');
    assert.equal(open.rung, 'trial');
    assert.equal(open.pane, 'w1:p7');
    assert.equal(open.ticket, TICKET);
    assert.equal(open.host, maskedHost(hostname()));
    const rename = herdrCalls(f).find((c) => c[0] === 'agent' && c[1] === 'rename');
    assert.equal(open.agent, rename[3]);
  });

  it('writes started once, after the run step, on the same call id', () => {
    const f = fixture();
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const all = lines(f.callLog);
    assert.equal(all.length, 2);
    assert.equal(all[1].id, all[0].id);
    assert.equal(all[1].result, null);
    assert.match(all[1].started, /^\d{4}-\d\d-\d\dT/);
    const open = openCalls(all);
    assert.equal(open.length, 1, 'the started line is not a second call');
    assert.equal(open[0].started, all[1].started);
  });

  it('a start that fails at the run step has no started and ends as one failed call', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1'], { STUB_FAIL: 'pane run' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /pane run failed/);
    const all = lines(f.callLog);
    assert.ok(all.every((l) => l.started === undefined), 'no started mark');
    assert.equal(new Set(all.map((l) => l.id)).size, 1, 'one call id');
    assert.equal(all.length, 2);
    assert.equal(all[0].result, null);
    assert.equal(snapshot(f).rows[0].state, 'failed');
    assert.match(all[1].result, /^failed: herdr pane run failed/);
    assert.equal(all[1].ticket, TICKET);
    assert.equal(openCalls(all).length, 0, 'the failed call is closed');
  });

  it('a start that fails before any pane exists is one failed line with no started', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1'], { STUB_FAIL: 'tab create' });
    assert.notEqual(r.status, 0);
    const all = lines(f.callLog);
    assert.equal(all.length, 1);
    assert.match(all[0].result, /^failed: herdr tab create failed/);
    assert.equal(all[0].started, undefined);
    assert.equal(all[0].ticket, TICKET);
  });

  it('a start that fails at the pane rename closes the call it opened', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1'], { STUB_FAIL: 'pane rename' });
    assert.notEqual(r.status, 0);
    const all = lines(f.callLog);
    assert.equal(new Set(all.map((l) => l.id)).size, 1);
    assert.ok(all.every((l) => l.started === undefined));
    assert.equal(openCalls(all).length, 0);
    assert.ok(!herdrCalls(f).some((c) => c[0] === 'pane' && c[1] === 'run'), 'the run step never ran');
  });

  it('a dry run writes no line', () => {
    const f = fixture();
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']).status, 0);
    assert.equal(lines(f.callLog).length, 0);
  });

  it('never logs the staffing row\'s subscription or account name', () => {
    const f = fixture();
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const text = readFileSync(f.callLog, 'utf8');
    assert.ok(!text.includes('secret-plan-name') && !text.includes('secret-account-name'));
    assert.ok(!/subscription|account/.test(text));
  });
});

describe('the pane environment (crew-visibility 02)', () => {
  it('the tab create start line carries the call id and the agent name', () => {
    const f = fixture();
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const open = lines(f.callLog)[0];
    const tab = herdrCalls(f).find((c) => c[0] === 'tab' && c[1] === 'create');
    assert.deepEqual(envOf(tab), [`NAKAMA_CALL_ID=${open.id}`, `NAKAMA_AGENT=${open.agent}`, 'NAKAMA_ROLE=sniper', 'NAKAMA_DEPTH=1']);
  });

  it('a split of the ticket tab carries them too, and opens no tab', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1'], { STUB_SPLIT: '1' });
    assert.equal(r.status, 0, r.stderr);
    const open = lines(f.callLog)[0];
    assert.equal(open.pane, 'w1:p2');
    const split = herdrCalls(f).find((c) => c[0] === 'pane' && c[1] === 'split');
    assert.deepEqual(envOf(split), [`NAKAMA_CALL_ID=${open.id}`, `NAKAMA_AGENT=${open.agent}`, 'NAKAMA_ROLE=sniper', 'NAKAMA_DEPTH=1']);
    assert.ok(!herdrCalls(f).some((c) => c[0] === 'tab' && c[1] === 'create'));
  });

  it('a failed start carries the same call id in the environment and in its failed line', () => {
    const f = fixture();
    run(f, ['sniper', '27', '--workspace', 'w1'], { STUB_FAIL: 'tab create' });
    const tab = herdrCalls(f).find((c) => c[0] === 'tab' && c[1] === 'create');
    assert.ok(envOf(tab).includes(`NAKAMA_CALL_ID=${lines(f.callLog)[0].id}`));
  });

  it('tab create and pane split both take the environment; a start with none adds no flag', () => {
    const vars = { NAKAMA_CALL_ID: 'abc', NAKAMA_AGENT: 'fe27-usopp' };
    const tab = herdr.tabCreate({ workspace: 'w1', cwd: '/x', label: 'l', env: vars });
    assert.deepEqual(envOf(tab), ['NAKAMA_CALL_ID=abc', 'NAKAMA_AGENT=fe27-usopp']);
    const split = herdr.paneSplit({ pane: 'w1:p1', direction: 'right', ratio: 0.618, cwd: '/x', env: vars });
    assert.deepEqual(envOf(split), ['NAKAMA_CALL_ID=abc', 'NAKAMA_AGENT=fe27-usopp']);
    assert.equal(split[2], 'w1:p1');
    assert.ok(!herdr.tabCreate({ workspace: 'w1', cwd: '/x', label: 'l' }).includes('--env'));
    assert.ok(!herdr.paneSplit({ pane: 'w1:p1', direction: 'right', ratio: 0.618, cwd: '/x' }).includes('--env'));
  });
});

describe('the host label (crew-visibility 02)', () => {
  it('reads the label from the config text', () => {
    assert.equal(configuredHost('# c\nmain_branch=main\nhost=sunny\n'), 'sunny');
    assert.equal(configuredHost('host = going-merry.2 \n'), 'going-merry.2');
    assert.equal(configuredHost('host=first\nhost=last\n'), 'last');
    assert.equal(configuredHost('# host=commented\n'), null);
    assert.equal(configuredHost(''), null);
    assert.equal(configuredHost(null), null);
  });

  it('refuses a label that is not a short plain word', () => {
    for (const bad of ['has space', 'a/b', 'x'.repeat(33), '-lead', 'semi;colon', '"q"']) {
      assert.equal(configuredHost(`host=${bad}\n`), null, bad);
    }
  });

  it('falls back to a masked label that never holds the real hostname', () => {
    const masked = maskedHost('real-box.example.test');
    assert.match(masked, /^host-[0-9a-f]{8}$/);
    assert.equal(masked, maskedHost('real-box.example.test'), 'stable for one machine');
    assert.notEqual(masked, maskedHost('other-box'));
    assert.ok(!masked.includes('real-box'));
    assert.equal(hostLabel({ confText: '', hostname: 'real-box.example.test' }), masked);
    assert.equal(hostLabel({ confText: 'host=bad label\n', hostname: 'real-box' }), maskedHost('real-box'));
    assert.equal(hostLabel({ confText: '', hostname: '' }), 'host-unknown');
  });

  it('never returns the real hostname, even when the config names it', () => {
    assert.equal(hostLabel({ confText: 'host=sunny\n', hostname: 'real-box' }), 'sunny');
    for (const conf of ['host=real-box\n', 'host=REAL-BOX\n', 'host=real-box.example.test\n']) {
      assert.equal(hostLabel({ confText: conf, hostname: 'real-box.example.test' }), maskedHost('real-box.example.test'), conf);
    }
  });

  it('dispatch logs the configured label, and the masked one when the config names the machine', () => {
    const f = fixture();
    writeFileSync(join(f.root, '.nakama.conf'), 'host=sunny\n');
    assert.equal(run(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    assert.equal(lines(f.callLog)[0].host, 'sunny');

    const g = fixture();
    writeFileSync(join(g.root, '.nakama.conf'), `host=${hostname()}\n`);
    assert.equal(run(g, ['sniper', '27', '--workspace', 'w1']).status, 0);
    assert.equal(lines(g.callLog)[0].host, maskedHost(hostname()));
    assert.ok(!readFileSync(g.callLog, 'utf8').includes(`"host":"${hostname()}"`));
  });

  it('the config template shows the host setting with a placeholder', () => {
    const template = readFileSync(join(KIT, 'templates/nakama.conf'), 'utf8');
    assert.match(template, /^# host=\S+$/m);
    assert.ok(!template.includes(hostname()));
  });
});

describe('--log-result finds the call by the ticket path (crew-visibility 02)', () => {
  const start = (f, ticket = '27') => assert.equal(run(f, ['sniper', ticket, '--workspace', 'w1']).status, 0);

  it('closes a start by the ticket path', () => {
    const f = fixture();
    start(f);
    const r = run(f, ['--log-result', TICKET, 'sniper', 'DONE sniper x: ok', '--keep-pane']);
    assert.equal(r.status, 0, r.stderr);
    const all = lines(f.callLog);
    assert.equal(all.at(-1).id, all[0].id);
    assert.equal(snapshot(f).rows[0].detail, 'DONE sniper x: ok');
    assert.equal(all.at(-1).result, 'DONE sniper x: ok');
    assert.equal(all.at(-1).ticket, TICKET);
    assert.equal(openCalls(all).length, 0);
  });

  it('a bare number that names one ticket file is resolved to its path', () => {
    const f = fixture();
    start(f);
    assert.equal(run(f, ['--log-result', '27', 'sniper', 'DONE sniper x: ok', '--keep-pane']).status, 0);
    assert.equal(openCalls(lines(f.callLog)).length, 0);
    // A hand-logged call with no start is filed under the path too.
    assert.equal(run(f, ['--log-result', '27', 'shipwright', 'DONE shipwright y: ok']).status, 0);
    assert.equal(lines(f.callLog).at(-1).ticket, TICKET);
  });

  it('with the same number in two plans, the path closes its own call and the bare number is refused', () => {
    const f = fixture();
    const other = 'docs/plans/other/issues/27-else.md';
    mkdirSync(join(f.root, 'docs/plans/other/issues'), { recursive: true });
    writeFileSync(join(f.root, other), '# 27\n');
    start(f, TICKET);
    start(f, other);
    const bare = run(f, ['--log-result', '27', 'sniper', 'DONE sniper x: ok', '--keep-pane']);
    assert.notEqual(bare.status, 0);
    assert.match(bare.stderr, /matches several files/);
    assert.match(bare.stderr, /Pass the ticket file path/);
    assert.equal(openCalls(lines(f.callLog)).length, 2, 'nothing was closed');
    assert.equal(run(f, ['--log-result', other, 'sniper', 'DONE sniper x: ok', '--keep-pane']).status, 0);
    const open = openCalls(lines(f.callLog));
    assert.equal(open.length, 1);
    assert.equal(open[0].ticket, TICKET);
  });

  it('a ticket with no file is still logged as typed', () => {
    const f = fixture();
    assert.equal(run(f, ['--log-result', '99', 'sniper', 'DONE sniper x: ok']).status, 0);
    assert.equal(lines(f.callLog).at(-1).ticket, '99');
  });
});

describe('dispatch.md documents the new fields (crew-visibility 02)', () => {
  const doc = readFileSync(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
  it('names every new call-line field and the environment names', () => {
    for (const word of ['`harness`', '`rung`', '`host`', '`started`', '`NAKAMA_CALL_ID`', '`NAKAMA_AGENT`']) {
      assert.ok(doc.includes(word), `dispatch.md lacks ${word}`);
    }
    assert.match(doc, /assigned, never launched/);
    assert.match(doc, /host=/);
    assert.match(doc, /never the real hostname/);
    assert.match(doc, /subscription or account name never/);
  });
});
