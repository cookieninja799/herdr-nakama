// The relief, continued (see relieve.test.mjs): launch first and stop second, the ninth and
// thirteenth reviews and the faults of v1 291.
import './helpers/scratch-repo.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync, utimesSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  relieving, DISPATCH, TICKET, HANDOFF, adapter, row, cleanEnv, git, executable, fixture, overlay, remote, mapped, around, noGo, printed, alive, wt, REPO_ROOT,
} from './helpers/relieve-fixtures.mjs';

describe('relieve launches first and stops second', () => {
  it('F1: with no transcripts folder the old text is still saved before the close', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    assert.equal(f.relieve().status, 0);
    assert.equal(alive(f), false);
    assert.ok(existsSync(join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt')), 'the text of the closed pane is on disk');
  });
  it('F2: the advice for an unreadable line, followed as written, leaves the old pane open', (t) => {
    const f = fixture(t); f.start(); f.write();
    const res = f.relieve();
    assert.notEqual(res.status, 0);
    const logged = printed(f, res);
    assert.equal(logged.status, 0, logged.stderr);
    assert.equal(alive(f), true, 'the old helmsman is still open before any successor exists');
    f.sign('The line scrolled away.');
    const again = f.relieve(); assert.equal(again.status, 0, again.stderr);
  });
  it('F3: cleaning up a failed remote start leaves a pane someone split into its tab', (t) => {
    const f = fixture(t); remote(f); f.handoff();
    const env = around(f, `if (step === 'agent rename') { const s = JSON.parse(readFileSync(stateFile, 'utf8')); s.agents.push({ machine, pane_id: 'w1:p77', tab_id: a[2].replace(':p', ':t'), workspace_id: 'w1', name: 'bystander', screen: '' }); writeFileSync(stateFile, JSON.stringify(s)); fail('rename broke'); }`);
    assert.notEqual(f.relieve(undefined, env).status, 0);
    assert.ok(f.agents().includes('bystander'));
  });
  it('F4a: a directory where an adapter file should be does not cost the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const stub = adapter('node'); stub.start.args = ['--settings', '{adapterDir}/stub/line.json', ...stub.start.args];
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify(stub));
    mkdirSync(join(f.root, 'docs/agents/adapters/stub/line.json'));
    const r = f.relieve(undefined, { STANDBY: 'dead' });
    assert.match(r.stderr, /did not answer/); assert.equal(f.agents().length, 2, 'the successor was launched');
    assert.equal(alive(f), true);
  });
  it('F4b: a start command found only from the caller\'s folder does not cost the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const other = join(f.dir, 'other'); execFileSync('git', ['clone', '-q', f.root, other], { env: cleanEnv() });
    executable(join(f.root, 'only-here'), '#!/bin/sh\n');
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify({ ...adapter('node'), start: { command: 'only-here', args: ['--model', '{model}', '{prompt}'] } }));
    const r = f.relieve(['--handoff', HANDOFF, '--cwd', other], { PATH: `.:${join(f.dir, 'path')}:${process.env.PATH}`, STANDBY: 'dead' });
    assert.match(r.stderr, /did not answer/); assert.equal(f.agents().length, 2, 'the successor was launched');
    assert.equal(alive(f), true);
  });
  it('F4c: a directory where the coordinator script should be does not cost the old pane', (t) => {
    const f = fixture(t); mapped(f); f.handoff();
    const stub = { ...adapter('node'), harness: 'stub', coordinateScript: 'stub/coordinate.mjs', toolSets: { coordinate: ['--ask', 'never'] } };
    stub.start.args = ['--model', '{model}', '{toolset}', '{prompt}'];
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify(stub));
    mkdirSync(join(f.root, 'docs/agents/adapters/stub/coordinate.mjs'));
    const r = f.relieve(undefined, { STANDBY: 'dead' });
    assert.match(r.stderr, /not on machine box/); assert.equal(f.agents().length, 1, 'no successor was launched');
    assert.equal(alive(f), true);
  });
  it('F5: a refused pane label does not cost the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    assert.notEqual(f.relieve(undefined, around(f, "if (step === 'pane rename') fail('no');")).status, 0);
    assert.equal(alive(f), true);
  });
  it('N1: a successor that launches but never works (login, quota, crash) does not cost the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    // The stand-in launches a pane whose screen stays a login prompt: nothing answers in it.
    const r = f.relieve(undefined, { STANDBY: 'dead' });
    assert.match(r.stderr, /did not answer/); assert.equal(f.agents().length, 2, 'the successor was launched');
    assert.equal(alive(f), true);
  });

  const go = (f) => f.working();
  it('H1: order: launch, answer, save, close, work; and a second call is refused', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const since = f.calls().length;
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(f.touched(since), ['tab create', 'pane run', 'pane close']);
    assert.deepEqual(go(f), ['fe27-helmsman-2']);
    const at = f.calls().length;
    f.refused(f.relieve(), /already relieved/, at);
    assert.deepEqual(f.agents(), ['fe27-helmsman-2']);
  });
  it('H2: a failed save keeps the old one and gives the successor no work; the same command then works', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    mkdirSync(join(f.root, '.git/transcripts')); writeFileSync(join(f.root, '.git/transcripts/fe27'), 'x');
    assert.notEqual(f.relieve().status, 0);
    assert.equal(alive(f), true); assert.deepEqual(go(f), []);
    rmSync(join(f.root, '.git/transcripts/fe27'));
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr);
    assert.equal(alive(f), false); assert.equal(go(f).length, 1);
  });
  it('H3: a successor that never answers is given no work, and the same command then works', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const bad = f.relieve(undefined, { STANDBY: 'dead' });
    assert.match(bad.stderr, /did not answer/); assert.equal(alive(f), true); assert.deepEqual(go(f), []);
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr); assert.equal(go(f).length, 1);
  });
  it('H4: when the go cannot be given, the message gives the one command that does', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const res = f.relieve(undefined, noGo(f)); assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Do not run this again; within 5 minutes, make it with:\n {2}touch '\S+\/relief-\w+\.go'/);
    // The start still ends as a start, so the relay runs for the go given by hand, and the call stays open.
    assert.match(res.stdout, /dispatch: started /);
    assert.ok(!f.callLog().some((e) => e.agent === 'fe27-helmsman-2' && e.result !== null));
    // That command still works, so no other successor may be started beside it.
    f.refused(f.relieve(), /fe27-helmsman-2 still waits.*Run that command, or run this again 6 minutes after/, f.calls().length);
    // While something else is at that path the command fails; with the cause gone, it does give it.
    const file = f.callLog().find((e) => e.relieves).work.replace(/\.md$/, '.go');
    const command = /make it with:\n {2}(touch .+)/.exec(res.stderr)[1];
    assert.throws(() => execFileSync('sh', ['-c', command], { stdio: 'ignore' }));
    rmSync(file, { recursive: true }); execFileSync('sh', ['-c', command]);
    assert.ok(statSync(file).isFile()); assert.deepEqual(f.working(), ['fe27-helmsman-2']);
    f.refused(f.relieve(), /already relieved: fe27-helmsman-2 has the wave/, f.calls().length);
  });
  it('H5: the old one swapped out before the close is not closed', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = around(f, "if (step === 'pane read') { const s = JSON.parse(readFileSync(stateFile, 'utf8')); if (s.agents.length > 1 && s.agents[0].name === 'fe27-helmsman') { s.agents[0].name = 'someone-else'; writeFileSync(stateFile, JSON.stringify(s)); } }");
    assert.notEqual(f.relieve(undefined, env).status, 0);
    assert.ok(f.agents().includes('someone-else')); assert.deepEqual(go(f), []);
  });
  it('H7: a handover line already logged, which closed the pane, still counts once', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`, '--caller', 'navigator']);
    assert.equal(alive(f), false);
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr); assert.equal(go(f).length, 1);
    f.refused(f.relieve(), /already relieved/, f.calls().length);
  });
  it('H8: a relief killed while it waits leaves the old one, and the same command then works', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const res = spawnSync(process.execPath, [DISPATCH, 'helmsman', TICKET, '--relieve', 'fe27-helmsman', '--caller', 'navigator', '--handoff', HANDOFF], { cwd: f.root, encoding: 'utf8', env: f.environment({ STANDBY: 'dead', DISPATCH_READY_WAIT_MS: '60000' }), timeout: 6000, killSignal: 'SIGKILL' });
    assert.equal(res.signal, 'SIGKILL'); assert.equal(f.agents().length, 2); assert.equal(alive(f), true); assert.deepEqual(go(f), []);
    assert.match(f.relieve().stderr, /relief\.lock/); rmSync(join(f.root, '.git/relief.lock'));
    const again = f.relieve(); assert.equal(again.status, 0, again.stderr); assert.equal(alive(f), false); assert.equal(go(f).length, 1);
  });
  it('H9: the first prompt and the brief on the screen are not an answer', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = around(f, `const typed = ${JSON.stringify(join(f.dir, 'typed'))};
if (step === 'pane run' && a[2] === 'w1:p2') writeFileSync(typed, a[3]);
if (step === 'pane read' && a.at(-1) === 'w1:p2') { const line = readFileSync(typed, 'utf8'); const text = line + '\\n' + readFileSync(/brief at (.+?) and do/.exec(line)[1], 'utf8'); if (!/READY.*then the code \\w+/.test(text)) fail('no standby text in the brief'); for (let w = 10; w <= 200; w++) console.log(text.replace(new RegExp('(.{1,' + w + '})(\\\\s+|$)', 'g'), '$1\\n')); writeFileSync(typed + '-shown', ''); process.exit(0); }`);
    f.noWork(f.relieve(undefined, { ...env, DISPATCH_READY_WAIT_MS: '2500' }), /did not answer/);
    assert.ok(existsSync(join(f.dir, 'typed-shown')), 'the prompt was on the screen');
  });
  it('H10: an old pane that reads empty is not closed', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`, '--caller', 'navigator', '--keep-pane']);
    f.sign(''); f.change((s) => { s.agents[0].screen = ''; });
    f.noWork(f.relieve(), /could not see fe27-helmsman stop/);
  });
  it('H11: an old pane that is gone with no signed line in the log is refused', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    f.change((s) => { s.agents = []; s.made = []; });
    f.refused(f.relieve(), /signed nothing in the log/, f.calls().length);
  });
  it('H12: the docs say what is given up, how long to allow, and name the log field', () => {
    const read = (file) => readFileSync(join(REPO_ROOT, file), 'utf8');
    for (const file of ['kit/docs/agents/dispatch.md', 'kit/docs/agents/handoffs.md', 'docs/agents/handoffs.md']) {
      assert.match(read(file), /two helmsman sessions can be open for up to about 90 seconds/i, file);
    }
    assert.match(read('kit/docs/agents/dispatch.md'), /^\| `relieves` \|/m);
    assert.doesNotMatch(read('kit/docs/agents/dispatch.md'), /found only after the old one is stopped/);
    assert.match(read('kit/docs/agents/roles/navigator.md'), /--relieve.*3 minutes/);
  });
});

describe('relieve, the ninth review', () => {
  const transcript = (f) => join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt');
  const saved = (f, mode) => { mkdirSync(join(transcript(f), '..'), { recursive: true }); writeFileSync(transcript(f), 'saved before'); chmodSync(transcript(f), mode); };
  // Every program this call starts to reach Herdr or a machine: its Herdr commands, and its ssh calls.
  const reached = (f, call) => {
    const ssh = join(f.dir, 'path/ssh');
    writeFileSync(ssh, readFileSync(ssh, 'utf8').replace('\n', `\necho ssh >> ${join(f.dir, 'ssh.log')}\n`));
    const since = f.calls().length;
    const res = call();
    return { res, herdr: f.calls().slice(since).map((c) => c.join(' ')), ssh: existsSync(join(f.dir, 'ssh.log')) };
  };
  it('V1 a save takes the permissions of the transcript already there, and a read-only one stops it', (t) => {
    const f = fixture(t); f.start(); f.handoff(); saved(f, 0o600);
    assert.equal(f.relieve().status, 0);
    const second = transcript(f).replace(/txt$/, '2.txt');
    assert.match(readFileSync(second, 'utf8'), /relieve me/); assert.equal(statSync(second).mode & 0o777, 0o600);
    const g = fixture(t); g.start(); g.handoff(); saved(g, 0o444);
    g.noWork(g.relieve(), /could not see fe27-helmsman stop/);
    assert.equal(readFileSync(transcript(g), 'utf8'), 'saved before');
  });
  it('V2 the old helmsman counts against the ticket\'s cap of 8 panes', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const [open] = f.callLog();
    const worker = (n) => `${JSON.stringify({ ...open, id: `worker${n}`, callee: 'shipwright', pane: `w1:p${n}`, agent: `worker-${n}` })}\n`;
    const file = join(f.root, '.git/calls.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8') + [11, 12, 13, 14, 15, 16, 17].map(worker).join(''));
    const { res, herdr } = reached(f, () => f.relieve());
    assert.notEqual(res.status, 0); assert.match(res.stderr, /already has 8 open panes, at the cap of 8/); assert.deepEqual(herdr, []);
  });
  it('V3 a call that is too deep or under the floor is refused before any Herdr command', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    for (const extra of [['--depth', '3'], ['--turns', '2', '--floor', '5']]) {
      const { res, herdr } = reached(f, () => f.relieve(['--handoff', HANDOFF, ...extra]));
      assert.notEqual(res.status, 0); assert.match(res.stderr, /dispatch: refused:/); assert.deepEqual(herdr, [], extra[0]);
    }
  });
  it('V4 a dry run asks neither Herdr nor the machine anything', (t) => {
    const f = fixture(t); remote(f); f.handoff();
    const { res, herdr, ssh } = reached(f, () => f.relieve(['--handoff', HANDOFF, '--dry-run']));
    assert.equal(res.status, 0, res.stderr); assert.match(res.stdout, /would stop fe27-helmsman \(pane w1:p1 on machine box\)/);
    assert.deepEqual(herdr, []); assert.equal(ssh, false);
  });
  it('V5 a handover line signed with another name is refused', (t) => {
    const f = fixture(t); f.start(); f.write(); f.sign(`NEEDS helmsman other: relieve me, handoff ${HANDOFF}`);
    f.refused(f.relieve(), /not `NEEDS helmsman ticket-27: relieve me/, f.calls().length);
  });
  it('V6 only Herdr saying that it knows neither the agent nor the pane proves that the old one stopped', (t) => {
    // A close that did nothing, then one of these for each question about the old one.
    for (const says of ['', '{}', '{"result":{}}', '{"result":{"agent":{"pane_id":""},"pane":{"pane_id":""}}}', '{"error":{"code":"not_ready"}}']) {
      const f = fixture(t); f.start(); f.handoff();
      f.noWork(f.relieve(undefined, wt(f, `const closed = ${JSON.stringify(join(f.dir, 'm-closed'))};
if (step === 'pane close') { mark('closed'); console.log('{}'); process.exit(0); }
if (existsSync(closed) && / get$/.test(step) && ['fe27-helmsman', 'w1:p1'].includes(a[2])) { console.log(${JSON.stringify(says)}); process.exit(0); }`)), /could not see fe27-helmsman stop/);
    }
    const g = fixture(t); g.start(); g.handoff();
    g.noWork(g.relieve(undefined, wt(g, "if (step === 'pane close') fail('no');")), /could not see fe27-helmsman stop/);
  });
  it('V6 what Herdr says of an agent and a pane: there, gone, or unsure for all else', () => {
    const old = { agent: 'a', pane: 'w1:p1', placed: 'box' };
    const agent = (name, pane_id) => ({ result: { agent: { name, pane_id } } });
    const no = (code) => ({ error: { code } });
    const [noAgent, noPane] = [no('agent_not_found'), no('pane_not_found')];
    for (const [ofAgent, ofPane, want] of [
      [agent('a', 'w1:p1'), { result: { pane: {} } }, 'there'], [noAgent, noPane, 'gone'],
      [agent('a', 'w1:p2'), noPane, 'unsure'], [agent('b', 'w1:p1'), noPane, 'unsure'], [agent('a', ''), noPane, 'unsure'],
      ...[null, {}, { result: {} }, no('not_ready'), noPane].map((x) => [x, noPane, 'unsure']),
      ...[null, {}, { result: {} }, no('not_ready'), noAgent, { result: { pane: { pane_id: '' } } }].map((x) => [noAgent, x, 'unsure']),
    ]) {
      const asked = [];
      const ask = (machine, argv) => { asked.push([machine, ...argv].join(' ')); return argv[0] === 'agent' ? ofAgent : ofPane; };
      assert.equal(relieving.lookAt(ask, old), want, JSON.stringify([ofAgent, ofPane]));
      assert.ok(['box agent get a', 'box pane get w1:p1'].slice(0, asked.length).join() === asked.join(), asked.join());
    }
  });
  it('V7 NOT READY and the code is not an answer', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p2') { console.log(S().agents[1].screen.replace('READY', 'NOT READY')); process.exit(0); }`);
    f.noWork(f.relieve(undefined, { ...env, DISPATCH_READY_WAIT_MS: '2500' }), /did not answer/);
  });
  it('V7 the answer is the word and the code alone, as a harness shows a reply', () => {
    const { answered } = relieving;
    for (const row of ['● READY 12ab', '• READY 12ab', '⏺ READY 12ab', '  READY 12ab', '     READY 12ab                    11:37 AM', '● READY 12ab  ']) assert.equal(answered(`x\n${row}\ny`, '12ab'), true, row);
    for (const row of ['NOT READY 12ab', '❌ READY 12ab', '❯ READY 12ab', '> READY 12ab', '| READY 12ab', '● READY 12abc', '● READY 34cd', '● READY, then the code 12ab', '● READY 12ab?', 'no READY 12ab']) assert.equal(answered(`x\n${row}\ny`, '12ab'), false, row);
  });
  it('V8 a signed name with a space in it is not the file without the space', (t) => {
    const f = fixture(t); f.start();
    writeFileSync(join(f.root, 'README.md'), 'Not a handoff.\n');
    const at = new Date(Date.now() + 2000); utimesSync(join(f.root, 'README.md'), at, at);
    f.sign('NEEDS helmsman ticket-27: relieve me, handoff READ ME.md');
    f.refused(f.relieve(['--handoff', 'README.md']), /handed over with READ ME\.md/, f.calls().length);
  });
});

describe('relieve, the thirteenth review', () => {
  const says = (line) => [DISPATCH, '--log-result', TICKET, 'helmsman', line, '--caller', 'navigator'];
  const SIGNED = `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`;
  const unlock = (f) => rmSync(join(f.root, '.git/relief.lock'), { force: true });
  it('Z1 a start with --machine counts a call that opened while the machine list was read', (t) => {
    const f = fixture(t); f.start(); overlay(f, 9);
    const file = join(f.root, '.git/calls.jsonl'); const [open] = f.callLog();
    const worker = (n) => `${JSON.stringify({ ...open, id: `worker${n}`, callee: 'shipwright', pane: `w1:p${n}`, agent: `worker-${n}` })}\n`;
    writeFileSync(file, readFileSync(file, 'utf8') + [11, 12, 13, 14, 15, 16].map(worker).join(''));
    const env = wt(f, `if (step === 'machine list' && mark('eighth')) writeFileSync(${JSON.stringify(file)}, readFileSync(${JSON.stringify(file)}, 'utf8') + ${JSON.stringify(worker(17))});`);
    const since = f.calls().length;
    const res = f.run(DISPATCH, ['helmsman', TICKET, '--caller', 'navigator', '--machine', 'box', '--workspace', 'w1', '--cwd', f.root], env);
    f.refused(res, /already has 8 open panes, at the cap of 8/, since);
  });
  it('Z2 when the go cannot be given, the command that does is the last thing printed', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const out = join(f.dir, 'screen'); const fd = fs.openSync(out, 'w');
    const res = spawnSync(process.execPath, [DISPATCH, 'helmsman', TICKET, '--relieve', 'fe27-helmsman', '--caller', 'navigator', '--handoff', HANDOFF], { cwd: f.root, stdio: ['ignore', fd, fd], env: f.environment(noGo(f)) });
    fs.closeSync(fd); assert.equal(res.status, 1);
    const { work } = f.callLog().find((e) => e.relieves);
    const file = `'${work.replace(/\.md$/, '.go')}'`;
    assert.ok(readFileSync(out, 'utf8').trimEnd().split('\n').at(-1) === `  touch ${file} && test -f ${file}`, readFileSync(out, 'utf8'));
  });
  it('Z3 while a relief runs, --log-result for a helmsman writes and closes nothing', (t) => {
    // The whole --log-result runs while the successor is on standby, with and without the save switch.
    for (const saves of [false, true]) {
      const f = fixture(t); f.start(); f.handoff(); if (saves) mkdirSync(join(f.root, '.git/transcripts'));
      const seen = join(f.dir, 'logger');
      const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p2' && !process.env.LOGGER && mark('log')) { const r = spawnSync(process.execPath, ${JSON.stringify(says('DONE helmsman ticket-27: all landed'))}, { cwd: ${JSON.stringify(f.root)}, encoding: 'utf8', env: { ...process.env, LOGGER: '1' } }); writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ status: r.status, err: r.stderr, open: S().agents.length })); }`);
      const res = f.relieve(undefined, env);
      const logger = JSON.parse(readFileSync(seen, 'utf8'));
      assert.notEqual(logger.status, 0); assert.match(logger.err, /relief\.lock.*do not log that one again/); assert.equal(logger.open, 2, 'no pane was closed');
      assert.equal(res.status, 0, res.stderr); assert.deepEqual(f.working(), ['fe27-helmsman-2']);
      const results = f.callLog().filter((e) => e.result !== null);
      assert.deepEqual(results.map((e) => [e.agent ?? 'fe27-helmsman', e.result]), [['fe27-helmsman', SIGNED]], 'the successor\'s call is still open');
    }
  });
  it('Z4 a relief killed before its successor ran, with the old pane gone, can be run again', (t) => {
    for (const at of ["step === 'pane rename' && a[2] === 'w1:p2'", "step === 'pane read' && a.at(-1) === 'w1:p2'"]) {
      const f = fixture(t); f.start(); f.handoff(); assert.equal(f.run(DISPATCH, says(SIGNED).slice(1)).status, 0); assert.equal(alive(f), false);
      const kill = wt(f, `if (${at}) { process.kill(process.ppid, 'SIGKILL'); process.exit(0); }`);
      assert.equal(f.relieve(undefined, { ...kill, STANDBY: 'dead' }).signal, 'SIGKILL'); unlock(f);
      const res = f.relieve(); assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(f.working(), ['fe27-helmsman-3']);
    }
  });
});

describe('v1 291: the five faults of the last full review', () => {
  const UNDO = /--log-result|--relieve|touch|run (this|the same command) again|start a new helmsman/i;
  const signedFor = (path) => `NEEDS helmsman ticket-27: relieve me, handoff ${path}`;
  const FIXED = 'private/handoffs/2026-12-23-fixed.md';
  const put = (f, path, text) => { writeFileSync(join(f.root, path), text); const at = new Date(Date.now() + 3000); utimesSync(join(f.root, path), at, at); };
  const briefOf = (f) => readFileSync(f.callLog().findLast((e) => e.relieves).work, 'utf8');
  const unlock = (f) => rmSync(join(f.root, '.git/relief.lock'), { force: true });

  it('1: a relief that fails keeps the old pane its place under the pane cap', (t) => {
    const saveFails = (f) => { mkdirSync(join(f.root, '.git/transcripts')); writeFileSync(join(f.root, '.git/transcripts/fe27'), 'x'); };
    for (const breaks of [(f) => f.flag('close-ignored'), saveFails]) {
      const f = fixture(t); f.start(); f.handoff(); breaks(f);
      f.noWork(f.relieve(), /not seen to stop/);
      const file = join(f.root, '.git/calls.jsonl'); const [open] = f.callLog();
      const worker = (n) => `${JSON.stringify({ ...open, id: `worker${n}`, callee: 'shipwright', pane: `w1:p${n}`, agent: `worker-${n}` })}\n`;
      writeFileSync(file, readFileSync(file, 'utf8') + [11, 12, 13, 14, 15, 16, 17].map(worker).join(''));
      f.refused(f.run(DISPATCH, ['helmsman', TICKET, '--caller', 'navigator']), /already has 8 open panes, at the cap of 8/, f.calls().length);
    }
  });

  it('2: the page names the key a start can send, and the successor gets that one for the trust prompt and no other', (t) => {
    const doc = readFileSync(join(REPO_ROOT, 'kit/docs/agents/dispatch.md'), 'utf8');
    const said = doc.split('\n').find((l) => l.startsWith('**The one key a start can send to a successor**')) ?? '';
    for (const [harness, name] of [['claude-code', 'Claude Code'], ['codex', 'Codex'], ['agy', 'Antigravity']]) {
      const { trust } = JSON.parse(readFileSync(join(REPO_ROOT, 'kit/adapters', harness, 'adapter.json'), 'utf8'));
      const keys = [trust].flat().flatMap((entry) => entry.keys ?? []);
      assert.equal(keys.length, 1, harness);
      assert.match(said, new RegExp(`\\x60${keys[0]}\\x60 in [^()]*${name}`));
    }
    const sent = (f, since) => f.calls().slice(since).filter((c) => ['send-keys', 'send-text', 'prompt'].includes(c[1]));
    for (const asks of [true, false]) {
      const f = fixture(t);
      const stub = { ...adapter('node'), trust: { kind: 'prompt', text: 'Do you trust this folder?', keys: 'Down Enter', checkedVersion: '1.0.0' } };
      writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify(stub));
      git(f.root, 'commit', '-qam', 'a harness that asks');
      writeFileSync(join(f.root, '.git/dispatch-trust.json'), '{"machines":["local"]}');
      f.start(['--worktree', 'wave', '--cwd', join(f.dir, 'wave')]);
      mkdirSync(join(f.dir, 'wave/private/handoffs'), { recursive: true });
      f.handoff(); put(f, '../wave/' + HANDOFF, 'To do: land ticket 27.\n');
      // The successor's folder is asked about until a key comes; then its answer shows, and after it another question.
      const env = asks ? wt(f, `const answered = existsSync(${JSON.stringify(join(f.dir, 'keyed'))});
if (step === 'pane send-keys') writeFileSync(${JSON.stringify(join(f.dir, 'keyed'))}, '');
if (step === 'pane read' && a.at(-1) === 'w1:p2' && !answered) { console.log('Do you trust this folder?'); process.exit(0); }`) : {};
      const since = f.calls().length;
      const res = f.relieve(undefined, { ...env, STANDBY: 'box', DISPATCH_TRUST_WAIT_MS: asks ? '15000' : '300' });
      assert.equal(res.status, 0, res.stderr + res.stdout);
      assert.deepEqual(sent(f, since), asks ? [['pane', 'send-keys', 'w1:p2', 'Down', 'Enter']] : []);
      assert.deepEqual(f.working(), ['fe27-helmsman-2']);
    }
  });

  it('3: a second call after success says so and gives no way to undo it, here and on another machine', (t) => {
    for (const begin of [(f) => f.start(), (f) => remote(f)]) {
      const f = fixture(t); begin(f); f.handoff();
      assert.equal(f.relieve().status, 0);
      const files = () => [f.panes().agents.map((x) => x.name), f.callLog().length];
      const before = files();
      // Also when the go file has been cleaned away, and when the old pane's id has gone to somebody else.
      for (const change of [() => {}, () => rmSync(f.callLog().find((e) => e.relieves).work.replace(/\.md$/, '.go')), () => f.change((p) => { p.extra.push({ machine: p.agents[0].machine, pane_id: 'w1:p1' }); })]) {
        change();
        const again = f.relieve();
        f.refused(again, /fe27-helmsman was already relieved: fe27-helmsman-2 has the wave.*nothing left to do/, f.calls().length);
        assert.doesNotMatch(again.stderr + again.stdout, UNDO);
        assert.deepEqual(files(), before);
      }
    }
  });

  it('4: a handoff that was missing is accepted once it is there, with its text', (t) => {
    const f = fixture(t); f.start(); f.sign(signedFor(HANDOFF));
    f.refused(f.relieve(), /missing or empty/, f.calls().length);
    f.write('Corrected: land ticket 28.\n');
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr);
    assert.match(briefOf(f), /Corrected: land ticket 28\./);
  });

  it('4: a handoff corrected under a new path counts after a failed relief, also once the old pane is gone', (t) => {
    const f = fixture(t); f.start(); f.handoff('Wrong text.\n');
    f.flag('close-ignored'); f.noWork(f.relieve(), /not seen to stop/); rmSync(join(f.dir, 'close-ignored'));
    // The old helmsman signs again, for the corrected file; that relief is cut off right after the close.
    put(f, FIXED, 'Corrected: land ticket 28.\n');
    f.change((s) => { s.agents[0].screen = `⏺ ${signedFor(FIXED)}\n`; });
    const kill = wt(f, `if (step === 'agent get' && a[2] === 'fe27-helmsman-3' && !S().agents.some((x) => x.pane_id === 'w1:p1')) { process.kill(process.ppid, 'SIGKILL'); process.exit(0); }`);
    assert.equal(f.relieve(['--handoff', FIXED], kill).signal, 'SIGKILL'); unlock(f); assert.equal(alive(f), false);
    f.refused(f.relieve(), /handed over with private\/handoffs\/2026-12-23-fixed\.md/, f.calls().length);
    const res = f.relieve(['--handoff', FIXED]); assert.equal(res.status, 0, res.stderr);
    assert.match(briefOf(f), /Corrected: land ticket 28\./); assert.doesNotMatch(briefOf(f), /Wrong text/);
    assert.deepEqual(f.working(), ['fe27-helmsman-4']);
  });

  it('5: the command that gives the wave runs as printed, for a successor on another machine too', (t) => {
    for (const begin of [(f) => f.start(), (f) => remote(f)]) {
      const f = fixture(t); begin(f); f.handoff();
      const res = f.relieve(undefined, noGo(f)); assert.notEqual(res.status, 0);
      const file = f.callLog().find((e) => e.relieves).work.replace(/\.md$/, '.go');
      assert.notEqual(printed(f, res).status, 0, 'a folder is in the way');
      rmSync(file, { recursive: true });
      const done = printed(f, res); assert.equal(done.status, 0, done.stderr);
      assert.deepEqual(f.working(), ['fe27-helmsman-2']);
    }
  });

  it('5: so does the command that logs a line, whatever is in the path', (t) => {
    const f = fixture(t); f.start();
    const odd = "private/handoffs/the $HOME `helm`'s note.md"; put(f, odd, 'To do: land ticket 27.\n');
    const res = f.relieve(['--handoff', odd]); assert.match(res.stderr, /no handover line can be read/);
    const done = printed(f, res); assert.equal(done.status, 0, done.stderr);
    assert.equal(f.callLog().at(-1).result, signedFor(odd)); assert.equal(alive(f), true);
    f.sign('The line scrolled away.');
    const again = f.relieve(['--handoff', odd]); assert.equal(again.status, 0, again.stderr);
  });

  it('5: once a standby has given up on a printed command, the same relief starts another', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    assert.notEqual(f.relieve(undefined, noGo(f)).status, 0);
    f.refused(f.relieve(), /still waits for the file/, f.calls().length);
    rmSync(f.callLog().find((e) => e.relieves).work.replace(/\.md$/, '.go'), { recursive: true });
    const file = join(f.root, '.git/calls.jsonl');
    writeFileSync(file, `${f.callLog().map((e) => JSON.stringify(e.offered ? { ...e, offered: new Date(Date.now() - 7 * 60000).toISOString() } : e)).join('\n')}\n`);
    const res = f.relieve(); assert.equal(res.status, 0, res.stderr); assert.deepEqual(f.working(), ['fe27-helmsman-3']);
  });

  it('a failed relief whose successor asked for the old one\'s name does not stand in its way: the same command then works', (t) => {
    const f = fixture(t);
    // Herdr refuses a name that is taken, so the old helmsman and its successors each get the next free one.
    const taken = around(f, `if (step === 'agent rename' && JSON.parse(readFileSync(stateFile, 'utf8')).agents.some((x) => x.machine === machine && x.name === a[3] && x.pane_id !== a[2])) fail(JSON.stringify({ error: { code: 'agent_name_taken' } }));`);
    f.change((s) => { s.agents.push({ machine: '', pane_id: 'w1:p90', tab_id: 'w1:t90', name: 'fe27-helmsman', screen: '' }); });
    f.start([], taken); f.handoff();
    assert.deepEqual(f.agents(), ['fe27-helmsman', 'fe27-helmsman-2']);
    const relieve = (env = {}) => f.relieve(undefined, { ...taken, ...env }, 'fe27-helmsman-2');
    assert.match(relieve({ STANDBY: 'dead' }).stderr, /did not answer/);
    const failed = f.callLog().at(-1);
    assert.match(failed.result, /^failed:/); assert.equal(failed.agent, 'fe27-helmsman-2', 'logged under the name it asked for');
    const res = relieve(); assert.equal(res.status, 0, res.stderr);
    assert.ok(!f.agents().includes('fe27-helmsman-2'), 'the old helmsman is stopped'); assert.equal(f.working().length, 1);
  });

  it('the pages say one thing: one command, and nobody closes the old helmsman by hand', () => {
    const read = (file) => readFileSync(join(REPO_ROOT, file), 'utf8');
    assert.equal(read('docs/agents/handoffs.md'), read('kit/docs/agents/handoffs.md'));
    const [section] = read('kit/docs/agents/handoffs.md').split('\n## Replacing a full helmsman\n')[1].split('\n## ');
    assert.doesNotMatch(section, /^\d\. |--log-result/m, 'no steps by hand are left');
    assert.match(section, /Do not close, start or log either of them by hand/);
    const after = read('kit/docs/agents/handoffs.md').split('\n## After the fact\n')[1];
    assert.match(after, /first message says `started as <name>`.*closes nothing: if the old helmsman is still listed, it dispatches and lands nothing and returns `NEEDS`/);
    assert.match(after, /without those words was started by hand: it lists panes, finds the previous helmsman's, and stops it/);
    assert.match(read('kit/docs/agents/roles/navigator.md'), /relieve me.*\(\.\.\/handoffs\.md#replacing-a-full-helmsman\)/);
    assert.match(read('kit/docs/agents/dispatch.md'), /relieve it when it asks.*\(handoffs\.md#replacing-a-full-helmsman\)/);
  });
});
