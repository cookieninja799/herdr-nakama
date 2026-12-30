// The relief, continued (see relieve.test.mjs): the third review, the review of the standby
// design and the real pane.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, readdirSync, rmSync, utimesSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  DISPATCH, TICKET, HANDOFF, adapter, row, staffing, git, executable, fixture, overlay, remote, mapped, around, alive, realer, wt, staff, REPO_ROOT,
} from './helpers/relieve-fixtures.mjs';

describe('relieve, review round 3', () => {
  const COMMON = '.git/handoffs/2026-12-23-helmsman.md';
  const signed = (path) => `NEEDS helmsman ticket-27: relieve me, handoff ${path}`;
  const later = (file, text = 'To do: land ticket 27.\n') => {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
    const at = new Date(Date.now() + 2000);
    utimesSync(file, at, at);
  };
  // An adapter whose coordinator starts through node and a script beside it, as Codex does.
  const wrapped = (command) => {
    const stub = { ...adapter(command), harness: 'stub', coordinateScript: 'stub/coordinate.mjs', toolSets: { coordinate: ['--ask', 'never'] } };
    stub.start.args = ['--model', '{model}', '{toolset}', '{prompt}'];
    return stub;
  };
  const editLog = (f, fn) => writeFileSync(join(f.root, '.git/calls.jsonl'), `${f.callLog().map((e) => { fn(e); return JSON.stringify(e); }).join('\n')}\n`);
  // No message of a relief tells a person to close a pane.
  const noClose = (res, why) => { assert.notEqual(res.status, 0); assert.match(res.stderr, why); assert.doesNotMatch(res.stderr + res.stdout, /pane close|tab close|close (it|tab|pane)/i); };

  it('1: a failed save never ends in advice to close the pane', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    mkdirSync(join(f.root, '.git/transcripts'));
    writeFileSync(join(f.root, '.git/transcripts/fe27'), 'a file where the folder goes');
    const res = f.relieve();
    assert.notEqual(res.status, 0);
    assert.match(res.stdout, /could not save the text of pane w1:p1; kept it open/);
    assert.match(res.stderr, /run the same command again/);
    assert.doesNotMatch(res.stderr, /w1:p1/);
    f.noWork(res, /not seen to stop/);
  });

  it('1: when Herdr does not say who holds the pane, nothing is touched and no close is advised', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    f.change((s) => { s.agents[0].name = 'someone-else'; });
    const since = f.calls().length;
    noClose(f.relieve(), /does not say that fe27-helmsman holds pane w1:p1.*Nothing was changed/);
    noClose(f.relieve(undefined, realer(f, "if (step === 'agent get') no('no answer');")), /does not say that fe27-helmsman holds pane w1:p1.*Nothing was changed/);
    assert.deepEqual(f.touched(since), []);
  });

  it('1: nor for a call with no recorded machine, or a pane left by a failed start', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    editLog(f, (e) => { delete e.machine; });
    noClose(f.relieve(), /which machine/);
    editLog(f, (e) => { if (e.pane) e.machine = 'local'; });
    f.flag('rename-fails');
    noClose(f.relieve(), /successor \S+ is left open: pane w1:p2\./);
    noClose(f.relieve(), /successor \S+ is left open: pane w1:p3\./);
  });

  it('1: a launched remote successor that failed stays open', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    f.flag('rename-fails');
    const res = f.relieve();
    f.noWork(res, /the old helmsman was not touched/);
    assert.equal(f.agents().length, 2, 'kept open');
    noClose(res, /successor \S+ is left open: pane w1:p2 on machine box\./);
  });

  it('2: a wrapper that is not there does not cost the old pane', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    const stub = wrapped('node');
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify(stub));
    f.noWork(f.relieve(undefined, { STANDBY: 'dead' }), /not on machine box.*the old helmsman was not touched/s);
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/coordinate.mjs'), '');
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr);
    const line = f.calls().filter((c) => c.includes('run')).at(-1).at(-1);
    assert.ok(line.includes(`'node' '${join(f.root, 'docs/agents/adapters/stub/coordinate.mjs')}'`), line);
  });

  it('2: nor does a missing node, or a missing harness behind the wrapper', (t) => {
    for (const missing of ['node', 'only-here']) {
      const f = fixture(t);
      mapped(f);
      f.handoff();
      executable(join(f.dir, 'path/only-here'), '#!/bin/sh\n');
      writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify(wrapped('only-here')));
      writeFileSync(join(f.root, 'docs/agents/adapters/stub/coordinate.mjs'), '');
      const far = join(f.dir, 'far-path');
      mkdirSync(far);
      for (const tool of ['sh', 'git', 'cat', 'mkdir', ...(missing === 'node' ? ['only-here'] : ['node'])]) {
        const from = tool === 'node' ? process.execPath : tool === 'only-here' ? join(f.dir, 'path/only-here') : execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
        symlinkSync(from, join(far, tool));
      }
      executable(join(f.dir, 'path/ssh'), `#!/bin/sh\nfor last; do :; done\nPATH=${far} exec /bin/sh -c "$last"\n`);
      f.noWork(f.relieve(undefined, { STANDBY: 'dead' }), /did not answer.*the old helmsman was not touched/s);
    }
  });

  it('2: nor does a local start in a folder without the adapter files', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    const stub = adapter('node');
    stub.start.args = ['--settings', '{adapterDir}/stub/line.json', ...stub.start.args];
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify(stub));
    f.noWork(f.relieve(undefined, { STANDBY: 'dead' }), /did not answer.*the old helmsman was not touched/s);
  });

  it('3: a remote pane with the caller\'s own pane id is still closed', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    const res = f.relieve(undefined, { HERDR_PANE_ID: 'w1:p1' });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.deepEqual(f.agents(), ['fe27-helmsman-2']);
    const logged = f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', 'DONE helmsman x: y', '--caller', 'navigator'], { HERDR_PANE_ID: 'w1:p2' });
    assert.match(logged.stdout, /closed pane w1:p2/);
  });

  it('3: --log-result closes the pane where the call ran, not where the overlay points now', (t) => {
    const f = fixture(t);
    mapped(f);
    rmSync(join(f.root, '.git/machine-overlay.json'));
    f.change((s) => { s.agents.push({ ...s.agents[0], machine: '' }); });
    const since = f.calls().length;
    assert.equal(f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', 'DONE helmsman x: y', '--caller', 'navigator']).status, 0);
    assert.deepEqual(f.calls().slice(since).filter((c) => c.includes('close')), [['--machine', 'box', 'pane', 'close', 'w1:p1']]);
    // And the other way round: a local call after the row was mapped away.
    const g = fixture(t);
    g.start();
    const changed = structuredClone(staffing);
    changed.roles.helmsman = [{ ...row, lane: 'far' }];
    writeFileSync(join(g.root, 'docs/agents/staffing.json'), JSON.stringify(changed));
    writeFileSync(join(g.root, '.git/machine-overlay.json'), JSON.stringify({ lanes: { far: { machine: 'box' } } }));
    assert.equal(g.run(DISPATCH, ['--log-result', TICKET, 'helmsman', 'DONE helmsman x: y', '--caller', 'navigator']).status, 0);
    assert.deepEqual(g.agents(), []);
  });

  it('4: a local successor takes the old one\'s workspace, whoever asks and from wherever', (t) => {
    for (const HERDR_WORKSPACE_ID of [undefined, 'w2']) {
      const f = fixture(t);
      f.start();
      f.handoff();
      const res = f.relieve(undefined, { HERDR_WORKSPACE_ID });
      assert.equal(res.status, 0, res.stderr);
      const made = f.calls().findLast((c) => c[0] === 'tab' && c[1] === 'create');
      assert.equal(made[made.indexOf('--workspace') + 1], 'w1');
    }
  });

  it('4: a local successor stays local though the overlay now maps its row away', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    const changed = structuredClone(staffing);
    changed.roles.helmsman = [{ ...row, lane: 'far' }];
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(changed));
    writeFileSync(join(f.root, '.git/machine-overlay.json'), JSON.stringify({ lanes: { far: { machine: 'box' } } }));
    const since = f.calls().length;
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr);
    assert.ok(!f.calls().slice(since).some((c) => c[0] === '--machine'), 'nothing went to the other machine');
    assert.equal(f.callLog().find((e) => e.relieves).machine, 'local');
  });

  it('writes no brief when the checkout cannot be written', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    const briefs = () => readdirSync(join(f.root, '.git/briefs')).filter((x) => /^relief-.*\.md$/.test(x));
    chmodSync(f.root, 0o555);
    let res;
    try { res = f.relieve(); } finally { chmodSync(f.root, 0o755); }
    assert.match(res.stderr, /not writable/);
    assert.deepEqual(briefs(), []);
    assert.equal(f.relieve().status, 0);
    assert.equal(briefs().length, 1);
  });

  it('reads a handoff in the Git directory, also from a linked worktree', (t) => {
    const f = fixture(t);
    const tree = join(f.dir, 'tree');
    git(f.root, 'worktree', 'add', '-q', '-b', 'side', tree);
    for (const path of [COMMON, join(f.root, COMMON)]) {
      const env = { NAKAMA_REPO_ROOT: tree };
      f.change((s) => { s.agents = []; s.made = []; });
      rmSync(join(f.root, '.git/calls.jsonl'), { force: true });
      f.start([], env);
      later(join(f.root, COMMON));
      f.sign(signed(path));
      const res = f.relieve(['--handoff', path], env);
      assert.equal(res.status, 0, `${path}: ${res.stderr}`);
    }
  });

  it('takes the copy, here, of the handoff a remote helmsman signed for, by the path it signed', (t) => {
    const f = fixture(t);
    const far = join(f.dir, 'far');
    git(f.dir, 'clone', '-q', f.root, far);
    remote(f, far);
    later(join(f.root, COMMON));
    f.sign(signed(join(far, COMMON)));
    f.refused(f.relieve(['--handoff', COMMON]), /handed over with \S+far\/\.git\S+, not the handoff \.git\S+ Give the path as it was signed/, f.calls().length);
    f.sign(signed(COMMON));
    const res = f.relieve(['--handoff', COMMON]);
    assert.equal(res.status, 0, res.stderr);
  });
});

describe('relieve, the review of the standby design', () => {
  it('R1 a failure before launch leaves a pane someone added to the new tab', (t) => {
    const f = fixture(t); remote(f); f.handoff();
    f.relieve(undefined, wt(f, `if (step === 'pane rename') { const s = S(); s.agents.push({ machine, pane_id: 'w1:p77', tab_id: a[2].replace(':p', ':t'), workspace_id: 'w1', name: 'bystander', screen: '' }); W(s); fail('no'); }`));
    assert.ok(f.agents().includes('bystander'));
  });
  it('R4 a pane that changes hands during the save is not closed', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p1' && S().agents.length > 1) { const s = S(); const text = s.agents[0].screen; s.agents[0].name = 'someone-else'; W(s); console.log(text); process.exit(0); }`);
    f.relieve(undefined, env);
    assert.ok(f.agents().includes('someone-else'), 'the other session is still open'); assert.deepEqual(f.working(), []);
  });
  it('R5a a standby that dies after READY does not cost the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'agent get' && a[2] === 'fe27-helmsman-2' && /READY/.test(S().agents[1]?.screen)) { const s = S(); s.agents.splice(1, 1); W(s); }`);
    assert.notEqual(f.relieve(undefined, env).status, 0); assert.ok(alive(f));
  });
  it('R5b the work never goes to another session in the standby\'s pane, and the same call then works', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'pane close') { const s = S(); s.agents.find((x) => x.pane_id === 'w1:p2').name = 'someone-else'; W(s); }`);
    assert.notEqual(f.relieve(undefined, env).status, 0);
    assert.ok(!f.working().includes('someone-else'));
    const again = f.relieve(); assert.equal(again.status, 0, again.stderr);
  });
  it('R6 an old pane that vanishes during standby has its text on disk', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p2' && mark('v')) { const s = S(); s.agents = s.agents.filter((x) => x.pane_id !== 'w1:p1'); s.made = s.made.filter((x) => x.pane_id !== 'w1:p1'); W(s); }`);
    const res = f.relieve(undefined, env);
    const saved = existsSync(join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt'));
    assert.ok(res.status !== 0 || saved, 'handed over with no saved text');
  });
  it('R7 a kill between close and delivery is finished by the same call, and one successor has the wave', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'agent get' && a[2] === 'fe27-helmsman-2' && !S().agents.some((x) => x.pane_id === 'w1:p1')) { process.kill(process.ppid, 'SIGKILL'); process.exit(0); }`);
    const res = f.relieve(undefined, env); assert.equal(res.signal, 'SIGKILL'); assert.equal(alive(f), false);
    rmSync(join(f.root, '.git/relief.lock'), { force: true });
    const again = f.relieve();
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(f.working(), ['fe27-helmsman-3'], 'the standby that was cut off never gets the wave');
  });
  it('R8 the first prompt only names the brief, and the code is not in it', (t) => {
    const f = fixture(t); mkdirSync(join(f.root, 'private/personas'), { recursive: true }); writeFileSync(join(f.root, 'private/personas/helmsman.md'), 'Voice: Loud.\n');
    f.start(); f.handoff(); const since = f.calls().length; f.relieve();
    const first = f.calls().slice(since).find((c) => c[0] === 'pane' && c[1] === 'run')[3];
    assert.doesNotMatch(first, /role card|first reply in this voice|done line, *:|NEEDS helmsman|READY|the code/, first); assert.match(first, /'Read your brief at \S+relief-\w+\.md and do what it says\.'/);
  });
  it('R9 an answer read after the deadline does not stop the old one', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p2' && /READY/.test(S().agents[1]?.screen)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000);`);
    assert.notEqual(f.relieve(undefined, { ...env, DISPATCH_READY_WAIT_MS: '2500' }).status, 0); assert.ok(alive(f));
  });
  it('R9b a status lookup that ends after the deadline does not stop the old one', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'agent get' && a[2] === 'fe27-helmsman-2' && /READY/.test(S().agents[1]?.screen) && mark('slow')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000);`);
    f.noWork(f.relieve(undefined, { ...env, DISPATCH_READY_WAIT_MS: '2500' }), /did not answer/);
  });
  it('R10 two lanes with one model and harness: the successor takes the old one\'s row', (t) => {
    const f = fixture(t); staff(f, (s) => { s.roles.helmsman = [{ ...row, lane: 'a' }, { ...row, lane: 'b' }]; });
    f.start(['--row', '2']); f.handoff();
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr);
    assert.equal(f.callLog().find((e) => e.relieves).row, 2);
  });
  it('R1: the message names the pane it closed', (t) => {
    const f = fixture(t); remote(f); f.handoff();
    const res = f.relieve(undefined, around(f, "if (step === 'pane rename') fail('no');"));
    assert.match(res.stdout, /closed pane w1:p2 on machine box/); assert.deepEqual(f.agents(), ['fe27-helmsman']);
  });
  it('R6: an old pane that vanishes before any text was saved stops the hand-over', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    mkdirSync(join(f.root, '.git/transcripts')); writeFileSync(join(f.root, '.git/transcripts/fe27'), 'x');
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p2' && mark('v')) { const s = S(); s.agents = s.agents.filter((x) => x.pane_id !== 'w1:p1'); s.made = s.made.filter((x) => x.pane_id !== 'w1:p1'); W(s); }`);
    const res = f.relieve(undefined, env);
    assert.notEqual(res.status, 0); assert.match(res.stderr, /before its text could be saved/); assert.deepEqual(f.working(), []);
    assert.doesNotMatch(res.stderr, /was not touched/);
  });
  it('R6: the old one is read on its machine, and the successor starts there', (t) => {
    const f = fixture(t); remote(f); f.handoff(); const since = f.calls().length;
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr);
    const calls = f.calls().slice(since); const at = calls.findIndex((c) => c.includes('create'));
    assert.ok([calls.slice(0, at), calls.slice(at)].every((part) => part.some((c) => c.join(' ').startsWith('--machine box pane read') && c.at(-1) === 'w1:p1')), 'read for its line, later saved');
    assert.deepEqual(calls[at].slice(0, 2), ['--machine', 'box']);
  });
  it('R7: a standby on another machine that got its go there has the wave, though the log does not say so', (t) => {
    const f = fixture(t); remote(f); f.handoff(); assert.equal(f.relieve().status, 0);
    const file = join(f.root, '.git/calls.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter((l) => !l.includes('"given"')).join('\n'));
    f.refused(f.relieve(), /already relieved: fe27-helmsman-2 has the wave/, f.calls().length);
    executable(join(f.dir, 'path/ssh'), '#!/bin/sh\nexit 255\n');
    f.refused(f.relieve(), /cannot tell whether fe27-helmsman-2 already has the wave.*machine box does not say/, f.calls().length);
  });
  it('R8: the full brief carries what a normal start says', (t) => {
    const f = fixture(t); mkdirSync(join(f.root, 'private/personas'), { recursive: true }); writeFileSync(join(f.root, 'private/personas/helmsman.md'), 'Voice: Loud.\n');
    f.start(); f.handoff(); const res = f.relieve(['--handoff', HANDOFF, '--turns', '40']); assert.equal(res.status, 0, res.stderr);
    const text = readFileSync(f.callLog().find((e) => e.relieves).work, 'utf8');
    for (const part of [/You are the helmsman, started as ticket-27/, /Voice: Loud\./, /Read your role card at \S+helmsman\.md/, /Caller: navigator \(depth 0\)/, /Turn slice: 40 turns/, /"DONE helmsman ticket-27: <one line>"/]) assert.match(text, part);
    assert.match(text, /^You are a helmsman on standby.*the word READY, then the code \w{8}\./);
  });
  it('R10: a row that has changed since is not reused by its number', (t) => {
    const f = fixture(t); staff(f, (s) => { s.roles.helmsman = [{ ...row, model: 'x-1' }, row]; });
    f.start(['--row', '2']); f.handoff(); assert.equal(f.callLog().find((e) => e.pane).row, 2);
    staff(f, (s) => { s.roles.helmsman = [row, { ...row, model: 'x-1' }]; });
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr);
    assert.equal(f.callLog().find((e) => e.relieves).model, 'stub-1');
  });
  it('the docs name the new log fields, and promise no save after a failed remote start', () => {
    const doc = readFileSync(join(REPO_ROOT, 'kit/docs/agents/dispatch.md'), 'utf8');
    assert.doesNotMatch(doc.split('\n').find((l) => /A failed start cleans up/.test(l)), /saved first/);
    for (const part of [/^\| `row` \|/m, /^\| `work` \|/m]) assert.match(doc, part);
  });
});

describe('relieve, the real pane (chig06d): a question of the harness covers its input line', () => {
  it('BB1 the successor that has the wave has its brief, and no line is typed into its pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const since = f.calls().length;
    const res = f.relieve(undefined, { STANDBY: 'box' });
    assert.equal(res.status, 0, res.stderr); assert.match(res.stdout, /its successor fe27-helmsman-2 has the wave/);
    const [next] = f.panes().agents;
    assert.match(next.brief ?? '', /relief-/, `it was told it has the wave, and its pane shows:\n${next.screen}`);
    assert.deepEqual(f.calls().slice(since).filter((c) => ['run', 'send-keys', 'send-text', 'prompt'].includes(c[1])).length, 1, 'only its start line');
    assert.match(next.screen, /Teach auto mode[\s\S]*1\. Yes/, 'the question is still there for its owner');
  });
  it('BB2 a successor that answered and then ended its turn, or waits on a question, does not cost the old pane', (t) => {
    for (const state of ['idle', 'done', 'blocked']) {
      const f = fixture(t); f.start(); f.handoff();
      f.noWork(f.relieve(undefined, { STANDBY: 'box', TURN: state, DISPATCH_READY_WAIT_MS: '5000' }), new RegExp(`read its brief, but Herdr says it is ${state}.*the old helmsman was not touched`, 's'));
      const again = f.relieve(undefined, { TURN: 'working' }); assert.equal(again.status, 0, again.stderr); assert.deepEqual(f.working(), ['fe27-helmsman-3']);
    }
  });
  it('BB3 a turn that ends during the save does not cost the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p1' && S().agents.length > 1) { const s = S(); s.agents[1].agent_status = 'done'; W(s); }`);
    f.noWork(f.relieve(undefined, { ...env, TURN: 'working' }), /says it is done/);
  });
  it('BB4 a state that lags behind the answer is waited out', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'agent get' && a[2] === 'fe27-helmsman-2' && !mark('lag')) { const s = S(); s.agents.at(-1).agent_status = 'working'; W(s); }`);
    const res = f.relieve(undefined, { ...env, TURN: 'idle' }); assert.equal(res.status, 0, res.stderr);
  });
  it('BB5 the go is not there while the old pane is open, here and on another machine', (t) => {
    for (const away of [false, true]) {
      const f = fixture(t); if (away) remote(f); else f.start(); f.handoff();
      const seen = join(f.dir, 'early');
      const env = wt(f, `const b = S().agents[1]?.brief; if (b && S().agents[0].pane_id === 'w1:p1' && existsSync(b.replace(/\\.md$/, '.go'))) writeFileSync(${JSON.stringify(seen)}, step);`);
      const res = f.relieve(undefined, env); assert.equal(res.status, 0, res.stderr);
      assert.equal(existsSync(seen), false); assert.deepEqual(f.working(), ['fe27-helmsman-2']);
    }
  });
  it('CC1 a turn that ends while the successor is looked at does not cost the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    // After the save, Herdr calls the successor `working` twice and then `idle`. The old pane may close only if nobody was told.
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p1' && S().agents.length > 1) mark('save');
if (step === 'agent get' && ['w1:p2', 'fe27-helmsman-2'].includes(a[2]) && S().agents[0].pane_id === 'w1:p1' && existsSync(${JSON.stringify(f.dir)} + '/m-save') && !mark('look1') && !mark('look2')) { mark('told'); const s = S(); s.agents[1].agent_status = 'idle'; W(s); }`);
    f.relieve(undefined, { ...env, TURN: 'working' });
    assert.ok(alive(f) || !existsSync(join(f.dir, 'm-told')), 'Herdr said idle, and the old pane was closed');
  });
  it('CC2 a turn that ends during the close is no success, and the same call then gives the wave', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'pane close') { const s = S(); s.agents.find((x) => x.pane_id === 'w1:p2').agent_status = 'idle'; W(s); }`);
    const res = f.relieve(undefined, { ...env, TURN: 'working' });
    assert.notEqual(res.status, 0, res.stdout); assert.match(res.stderr, /says it is idle[\s\S]*is stopped, but its successor has no work\. Run the same command again/);
    assert.deepEqual(f.working(), []);
    const again = f.relieve(undefined, { TURN: 'working' }); assert.equal(again.status, 0, again.stderr); assert.deepEqual(f.working(), ['fe27-helmsman-3']);
  });
  it('CC3 the code is nowhere in the first prompt, the brief\'s name included', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr);
    const [next] = f.panes().agents;
    const code = /then the code (\w+)/.exec(readFileSync(next.brief, 'utf8'))[1];
    assert.ok(!next.brief.includes(code), `${code} is in ${next.brief}`);
  });
});
