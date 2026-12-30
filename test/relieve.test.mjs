// crew-habits 06: one dispatch call replaces a full helmsman. The runs go through the real
// dispatch script against a stand-in Herdr that keeps which panes are open. The tests are split
// over relieve*.test.mjs so that they run side by side; keep the files about equally long to run.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, utimesSync, symlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  relieving, DISPATCH, TICKET, HANDOFF, adapter, row, staffing, git, executable, fixture, overlay, remote, mapped, alive, realer, wt, printed, REPO_ROOT,
} from './helpers/relieve-fixtures.mjs';

describe('relieve replaces a helmsman', () => {
  it('starts a successor on standby, stops the old one, then hands it the handoff', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    const since = f.calls().length;
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.deepEqual(f.touched(since), ['tab create', 'pane run', 'pane close']);
    assert.deepEqual(f.agents(), ['fe27-helmsman-2']);
    const line = f.calls().findLast((c) => c[0] === 'pane' && c[1] === 'run')[3];
    const brief = /read your brief at (.+?) and do what it says/i.exec(line)[1];
    const text = readFileSync(brief.replace(/['\\]/g, ''), 'utf8');
    assert.match(text, /To do: land ticket 27\./);
    assert.match(text, /fe27-helmsman, which has been stopped/);
    assert.match(text, /verify each carried item/i);
    assert.match(text, /handover is done/);
    assert.ok(f.callLog().some((e) => e.agent === 'fe27-helmsman' && e.result === `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`), 'the signed line is the result');
    assert.match(res.stdout, /relieve: stopped fe27-helmsman.*successor/);
    const first = f.calls().slice(since).find((c) => c[0] === 'pane' && c[1] === 'run')[3];
    assert.match(text, /^You are a helmsman on standby: fe27-helmsman still has the wave\..*Until it exists, only read: send, land, dispatch and change nothing/s);
    assert.doesNotMatch(first, /land ticket 27|handoff/i);
    const [old, successor] = f.callLog().filter((e) => e.pane && e.result === null && !e.started);
    assert.equal(successor.relieves, old.id);
    assert.equal(old.relieves, undefined);
  });

  it('carries the wave brief along', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    writeFileSync(join(f.root, 'private/wave.md'), 'Work until 18:00.\n');
    assert.equal(f.relieve(['--handoff', HANDOFF, '--brief', 'private/wave.md']).status, 0);
    const line = f.calls().findLast((c) => c[0] === 'pane' && c[1] === 'run')[3];
    const brief = /read your brief at (.+?) and do what it says/i.exec(line)[1];
    assert.match(readFileSync(brief.replace(/['\\]/g, ''), 'utf8'), /Work until 18:00\./);
  });

  it('leaves the old pane untouched when the successor cannot start', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    for (const args of [['--row', '2'], ['--row', '9'], ['--brief', 'no-such-brief.md']]) {
      const since = f.calls().length;
      const res = f.relieve(['--handoff', HANDOFF, ...args]);
      assert.notEqual(res.status, 0, args.join(' '));
      assert.match(res.stderr, /the old helmsman was not touched/);
      assert.deepEqual(f.touched(since), []);
      assert.deepEqual(f.agents(), ['fe27-helmsman']);
    }
  });

  it('closes and starts nothing without a handoff', (t) => {
    const f = fixture(t);
    f.start();
    writeFileSync(join(f.root, 'private/handoffs/empty.md'), '\n');
    for (const args of [[], ['--handoff', 'private/handoffs/none.md'], ['--handoff', 'private/handoffs/empty.md']]) {
      const since = f.calls().length;
      const res = f.relieve(args);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /handoff/);
      assert.deepEqual(f.touched(since), []);
    }
  });

  it('refuses a second call for the same wave', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    assert.equal(f.relieve().status, 0);
    for (const [again, why] of [[() => {}, /already/], [() => f.handoff('An older note.\n', -60000), /older than/]]) {
      again();
      const since = f.calls().length;
      const res = f.relieve();
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, why);
      assert.deepEqual(f.touched(since), []);
      assert.deepEqual(f.agents(), ['fe27-helmsman-2']);
      f.change((panes) => { panes.agents[0].screen = ''; });
    }
    // The successor fills up too: its own newer handoff is taken, but not an older one.
    f.handoff('An older note.\n', -60000);
    f.refused(f.relieve(undefined, {}, 'fe27-helmsman-2'), /older than/, f.calls().length);
    f.handoff('Second handover.\n', 4000);
    const res = f.relieve(undefined, {}, 'fe27-helmsman-2');
    assert.equal(res.status, 0, res.stderr);
  });

  it('refuses while another relieve of this helmsman is running', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    writeFileSync(join(f.root, '.git/relief.lock'), '');
    const since = f.calls().length;
    const res = f.relieve();
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /another call that starts, relieves or logs a helmsman is running/);
    assert.deepEqual(f.touched(since), []);
  });

  it('a start that fails can be run again', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    f.flag('run-fails');
    const failed = f.relieve();
    assert.notEqual(failed.status, 0);
    f.noWork(failed, /the old helmsman was not touched.*run the same command again/s);
    rmSync(join(f.dir, 'run-fails'));
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr);
    assert.equal(f.agents().length, 1);
  });

  it('gives the successor no work when the old one is still listed after the close', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    f.flag('close-ignored');
    const since = f.calls().length;
    f.noWork(f.relieve(), /could not see fe27-helmsman stop.*not seen to stop/s);
    assert.deepEqual(f.touched(since), ['tab create', 'pane run', 'pane close']);
  });

  it('refuses from the old helmsman\'s own pane, and without a recorded helmsman', (t) => {
    const f = fixture(t);
    f.handoff();
    const none = f.relieve();
    assert.notEqual(none.status, 0);
    assert.match(none.stderr, /no helmsman/);
    f.start();
    f.handoff();
    const since = f.calls().length;
    const own = f.relieve(undefined, { HERDR_PANE_ID: 'w1:p1' });
    assert.notEqual(own.status, 0);
    assert.match(own.stderr, /navigator/);
    assert.deepEqual(f.touched(since), []);
  });

  it('--dry-run says what it would do and changes nothing', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    const since = f.calls().length;
    const res = f.relieve(['--handoff', HANDOFF, '--dry-run']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /would stop fe27-helmsman/);
    assert.deepEqual(f.touched(since), []);
    assert.equal(existsSync(join(f.root, '.git/relief.json')), false);
  });

  it('works for a helmsman on a named machine', (t) => {
    const f = fixture(t);
    remote(f);
    f.handoff();
    const since = f.calls().length;
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const changed = f.calls().slice(since).filter((c) => ['close', 'create', 'run'].includes(c[3]));
    assert.deepEqual(changed.map((c) => c.slice(0, 4).join(' ')), ['--machine box tab create', '--machine box pane run', '--machine box pane close']);
    assert.deepEqual(f.working(), ['fe27-helmsman-2']);
  });
});

describe('relieve, review round 1', () => {
  it('1: closes nothing when the pane changes hands during the checks', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    f.flag('swap-after-look');
    const since = f.calls().length;
    f.refusedAtStop(f.relieve(), /no longer match/, since);
    assert.deepEqual(f.agents(), ['someone-else', 'fe27-helmsman-2']);
  });

  it('2: stops the old one on the machine it started on, though the overlay has changed', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    overlay(f, 4);
    const since = f.calls().length;
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.deepEqual(f.calls().slice(since).filter((c) => c.includes('close')), [['--machine', 'box', 'pane', 'close', 'w1:p1']]);
    assert.equal(f.agents().length, 1);
  });

  it('3: a call that waited behind another reads what that one did', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    // Runs a whole other relieve at the moment this one takes its lock.
    const preload = join(f.dir, 'late.mjs');
    writeFileSync(preload, `
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const write = fs.writeFileSync;
let done = false;
fs.writeFileSync = (file, ...rest) => {
  if (!done && String(file).endsWith('.lock') && String(file).includes('relief')) {
    done = true;
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const first = spawnSync(process.execPath, process.argv.slice(1), { env, stdio: 'inherit' });
    if (first.status !== 0) process.exit(99);
  }
  return write(file, ...rest);
};
`);
    const since = f.calls().length;
    const res = f.relieve(undefined, { NODE_OPTIONS: `--import ${preload}` });
    assert.equal(res.status, 1, res.stderr + res.stdout);
    assert.deepEqual(f.touched(since), ['tab create', 'pane run', 'pane close']);
    assert.equal(f.agents().length, 1);
  });

  it('4: takes only the handoff that this helmsman signed for', (t) => {
    const f = fixture(t);
    f.start();
    f.write();
    let since = f.calls().length;
    f.refused(f.relieve(), /handover line/, since);
    f.sign('DONE helmsman ticket-27: wave landed');
    f.refused(f.relieve(), /not `NEEDS helmsman/, since);
    f.sign('NEEDS helmsman ticket-27: relieve me, handoff private/handoffs/other.md');
    f.refused(f.relieve(), /not the handoff/, since);
    f.handoff();
    // The same pane, but its call was started by the captain.
    f.refused(f.relieve(['--handoff', HANDOFF, '--caller', 'captain']), /no helmsman/, since);
    assert.equal(f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', 'DONE helmsman ticket-27: all landed', '--caller', 'navigator', '--keep-pane']).status, 0);
    since = f.calls().length;
    f.refused(f.relieve(), /all landed/, since);
  });

  it('4: a handover line the navigator already logged still counts', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    assert.equal(f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`, '--caller', 'navigator']).status, 0);
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr);
  });

  it('5: a full machine, no workspace, no place for the brief or user rules that refuse are found before the close', (t) => {
    const f = fixture(t);
    mapped(f, {}, 2);
    f.handoff();
    const since = f.calls().length;
    f.change((panes) => { for (const pane_id of ['w1:p8', 'w1:p9']) panes.extra.push({ machine: 'box', pane_id, label: 'franky · stub-1' }); });
    f.refused(f.relieve(), /at the cap/, since);
    f.change((panes) => { panes.extra = []; });
    f.flag('no-workspace');
    // The tab itself is refused, so there is none to close.
    const noTab = f.relieve();
    assert.notEqual(noTab.status, 0);
    assert.match(noTab.stderr, /workspace.*the old helmsman was not touched/s);
    assert.deepEqual(f.touched(since), ['tab create']);
    rmSync(join(f.dir, 'no-workspace'));
    rmSync(join(f.root, '.git/briefs'), { recursive: true });
    symlinkSync(f.dir, join(f.root, '.git/briefs'));
    f.refused(f.relieve(), /cannot copy brief to box/, f.calls().length);
    assert.equal(f.agents().length, 1);
  });

  it('5: the user rules are read on the machine the successor runs on', (t) => {
    const f = fixture(t);
    mkdirSync(join(f.root, 'docs/agents/adapters/codex'), { recursive: true });
    writeFileSync(join(f.root, 'docs/agents/adapters/codex/adapter.json'), JSON.stringify({ ...adapter('node'), harness: 'codex', userRules: true, guard: 'hooks' }));
    mapped(f, { harness: 'codex' });
    f.handoff();
    mkdirSync(join(f.dir, 'codex-box'));
    writeFileSync(join(f.dir, 'codex-box/config.toml'), 'sandbox_mode = "read-only"\n');
    f.refused(f.relieve(), /would lose/, f.calls().length);
  });

  it('6: a remote start that failed leaves the old one, and the handoff to use', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    f.flag('rename-fails');
    const failed = f.relieve();
    f.noWork(failed, /the old helmsman was not touched/);
    rmSync(join(f.dir, 'rename-fails'));
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(f.working(), ['fe27-helmsman-3']);
  });
});

describe('the relief is a dispatch call', () => {
  it('stops only the agent it names, and needs both --relieve and --handoff', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    const since = f.calls().length;
    f.refused(f.relieve(undefined, {}, 'fe27-helmsman-9'), /no helmsman fe27-helmsman-9/, since);
    f.refused(f.run(DISPATCH, ['helmsman', TICKET, '--handoff', HANDOFF, '--caller', 'navigator']), /--relieve/, since);
    f.refused(f.relieve([]), /handoff/, since);
    f.refused(f.run(DISPATCH, ['shipwright', TICKET, '--relieve', 'fe27-helmsman', '--handoff', HANDOFF]), /only a helmsman/, since);
    f.refused(f.relieve(['--handoff', HANDOFF, '--clone']), /--clone/, since);
  });

  it('the cards and docs name the dispatch call, and relieve.mjs is no command', () => {
    const read = (file) => readFileSync(join(REPO_ROOT, file), 'utf8');
    for (const file of ['kit/docs/agents/handoffs.md', 'docs/agents/handoffs.md', 'kit/docs/agents/dispatch.md']) {
      assert.match(read(file), /scripts\/dispatch\.mjs helmsman <ticket> --relieve <old agent> --handoff/, file);
      assert.doesNotMatch(read(file), /scripts\/relieve\.mjs/, file);
    }
    assert.match(read('kit/docs/agents/dispatch.md'), /^\| `cwd` \|/m);
    assert.doesNotMatch(read('kit/scripts/relieve.mjs'), /^#!|process\.argv|process\.exit/m);
  });
});

describe('the relief is one step of a normal start', () => {
  it('moves between named machines even when the pane ids coincide', (t) => {
    const f = fixture(t);
    remote(f);
    f.handoff();
    const move = ['--handoff', HANDOFF, '--machine', 'dock'];
    const cwd = join(f.root, 'docs');
    const since = f.calls().length;
    f.refused(f.relieve([...move, '--cwd', cwd]), /needs --workspace/, since);
    f.refused(f.relieve([...move, '--workspace', 'w1']), /needs --cwd/, since);
    f.change((s) => { s.next = 1; });
    const args = [...move, '--workspace', 'w1', '--cwd', cwd];
    const res = f.relieve(args);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(f.panes().agents.map((a) => [a.machine, a.pane_id]), [['dock', 'w1:p1']]);
    assert.equal(f.callLog().find((c) => c.relieves).cwd, cwd);
    assert.match(readFileSync(join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt'), 'utf8'), /relieve me/);
    assert.equal(f.working().length, 1);
    // Guard: the go arrived but its confirmation was lost.
    const log = join(f.root, '.git/calls.jsonl');
    writeFileSync(log, f.callLog().filter((c) => !c.given).map((c) => JSON.stringify(c)).join('\n') + '\n');
    f.refused(f.relieve(args), /already relieved/, f.calls().length);
  });

  it('replaces only the verified pane at the default machine limit', (t) => {
    const f = fixture(t);
    f.start(['--machine', 'box', '--workspace', 'w1', '--cwd', f.root]);
    f.handoff();
    const since = f.calls().length;
    f.refused(f.relieve(undefined, wt(f, "if (step === 'pane list') fail('offline');")), /could not list/, since);
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(f.agents(), ['fe27-helmsman-2']);
    assert.deepEqual(f.working(), f.agents());
  });

  it('keeps another holder at one and allows the replacement at two', (t) => {
    const f = fixture(t);
    mapped(f, {}, 1);
    f.handoff();
    f.change((s) => { s.extra.push({ machine: 'box', pane_id: 'w1:p9', label: 'renamed' }); });
    fs.appendFileSync(join(f.root, '.git/calls.jsonl'), JSON.stringify({ ...f.callLog()[0], id: 'other', callee: 'doctor', pane: 'w1:p9' }) + '\n');
    f.refused(f.relieve(), /at the cap of 1.*renamed.*or raise the cap.*the old helmsman was not touched/s, f.calls().length);
    overlay(f, 2);
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr);
  });

  function startDoctorDuring(f, target, steps) {
    return wt(f, `
      const earlyRead = step === 'pane read' && S().agents.length < 2;
      if (machine === 'box' && !earlyRead && ${JSON.stringify(steps)}.includes(step) && mark(step)) {
        const other = spawnSync(process.execPath, ${JSON.stringify([DISPATCH, 'doctor', TICKET, ...target])}, {
          encoding: 'utf8', env: { ...process.env, DISPATCH_HERDR: ${JSON.stringify(join(f.dir, 'herdr.mjs'))} }
        });
        writeFileSync(${JSON.stringify(f.dir)} + '/' + step, JSON.stringify([other.status, other.stderr]));
      }`);
  }

  it('accepts a second same-model start under the cap during tab creation', (t) => {
    const f = fixture(t);
    overlay(f, 4);
    const target = ['--machine', 'box', '--workspace', 'w1', '--cwd', f.root];
    f.start(target, startDoctorDuring(f, target, ['tab create']));
    const [status, error] = JSON.parse(readFileSync(join(f.dir, 'tab create')));
    assert.equal(status, 0, error);
  });

  it('counts the old pane for an ordinary start before the standby appears and while it waits', (t) => {
    const f = fixture(t);
    const target = ['--machine', 'box', '--workspace', 'w1', '--cwd', f.root];
    f.start(target);
    f.handoff();
    const steps = ['tab create', 'pane read'];
    const res = f.relieve(undefined, startDoctorDuring(f, target, steps));
    assert.equal(res.status, 0, res.stderr);
    for (const step of steps) {
      const [status, error] = JSON.parse(readFileSync(join(f.dir, step)));
      assert.equal(status, 1, step);
      assert.match(error, /at the cap of 1/);
    }
    assert.deepEqual(f.agents(), f.working());
  });

  it('guard: a matching id on the destination is another holder, even after keep-pane', (t) => {
    const f = fixture(t);
    remote(f);
    f.handoff();
    const move = ['--handoff', HANDOFF, '--machine', 'dock', '--workspace', 'w1', '--cwd', f.root];
    f.change((s) => { s.extra.push({ machine: 'dock', pane_id: 'w1:p1', label: 'other · stub-1' }); });
    f.refused(f.relieve(move), /dock already runs 1.*other/, f.calls().length);
    const kept = f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`, '--caller', 'navigator', '--keep-pane']);
    assert.equal(kept.status, 0, kept.stderr);
    f.refused(f.relieve(move), /dock already runs 1.*other/, f.calls().length);
    assert.ok(alive(f));
  });

  it('guard: a failed standby still counts on a retry with another model', (t) => {
    const f = fixture(t);
    f.start(['--machine', 'box', '--workspace', 'w1', '--cwd', f.root]);
    f.handoff();
    const changed = structuredClone(staffing);
    changed.roles.helmsman.push({ ...row, model: 'next-1' });
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(changed));
    const args = ['--handoff', HANDOFF, '--row', '3'];
    f.flag('close-ignored');
    f.noWork(f.relieve(args), /not seen to stop/);
    f.refused(f.relieve(args), /already runs 1 pane on model next-1/, f.calls().length);
  });

  it('guard: another agent taking the old id during the count gets no exemption', (t) => {
    const f = fixture(t);
    mapped(f, {}, 1);
    f.handoff();
    const env = wt(f, "if (step === 'pane list') { const s = S(); s.agents[0].name = 'other'; W(s); }");
    f.refused(f.relieve(undefined, env), /at the cap of 1/, f.calls().length);
  });

  it('refuses a headless row before anything is closed', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify({ ...adapter('node'), toolSets: { 'coordinate-headless': { headless: true, reason: 'x', args: [] } } }));
    const changed = structuredClone(staffing);
    changed.roles.helmsman = [{ ...row, headless: true }];
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(changed));
    f.refused(f.relieve(), /headless row cannot take over.*the old helmsman was not touched/s, f.calls().length);
  });

  it('refuses a folder that is not there, and the flags that would start something else', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    f.refused(f.relieve(['--handoff', HANDOFF, '--cwd', join(f.dir, 'none')]), /no folder/, f.calls().length);
    for (const extra of [['--worktree', 'b'], ['--name', 'other'], ['--attempt', '2']]) {
      const since = f.calls().length;
      f.refused(f.relieve(['--handoff', HANDOFF, ...extra]), new RegExp(`cannot be combined with ${extra[0]}`), since);
      assert.equal(f.calls().length, since, 'Herdr was asked nothing');
    }
  });
});

describe('the cards on a handover (crew-habits 06)', () => {
  const card = (name) => readFileSync(join(REPO_ROOT, 'kit/docs/agents/roles', `${name}.md`), 'utf8');

  it('the handover rule names the size check', () => {
    const rule = card('helmsman').split('\n').find((l) => /^11\. \*\*Hand over/.test(l));
    assert.match(rule, /end of each turn, run `node scripts\/context-size\.mjs` \(in the kit's own source tree: `node kit\/scripts\/context-size\.mjs`\)/);
  });

  it('the cards say so, and say how the handover and dispatch are run', () => {
    assert.match(card('helmsman'), /NEEDS helmsman <name>: relieve me, handoff <path>/);
    assert.match(card('navigator'), /`dispatch helmsman <ticket> --relieve <old agent> --handoff <path> --caller navigator`, as its own command/);
    assert.match(readFileSync(join(REPO_ROOT, 'kit/docs/agents/handoffs.md'), 'utf8'), /--relieve/);
  });
});

describe('doctor ch06', () => {
  it('S1: an opted-in transcript is saved, and a failed save keeps the old pane', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    mkdirSync(join(f.root, '.git/transcripts'));
    writeFileSync(join(f.root, '.git/transcripts/fe27'), 'a file where the folder goes');
    f.noWork(f.relieve(), /could not see fe27-helmsman stop/);
    rmSync(join(f.root, '.git/transcripts/fe27'));
    const res = f.relieve();
    assert.equal(res.status, 0, res.stderr);
    assert.match(readFileSync(join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt'), 'utf8'), /relieve me/);
  });
  for (const [when, first] of [['from the start', 0], ['during the checks', 1]]) {
    it(`B1: no successor while the old pane is open and Herdr does not know its agent (${when})`, (t) => {
      const f = fixture(t);
      f.start();
      f.handoff();
      f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`, '--caller', 'navigator', '--keep-pane']);
      f.noWork(f.relieve(undefined, realer(f, `if (step === 'agent get' && a[2] === 'fe27-helmsman' && n > ${first}) no('{"error":{"code":"agent_not_found"}}');`)), /relieve:/);
    });
  }
  it('B2a: a harness that dies at once and leaves an empty local shell does not use up the handoff', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    f.flag('dies');
    const env = realer(f, `if (step === 'pane run' && existsSync(${JSON.stringify(join(f.dir, 'dies'))})) say({});`);
    f.noWork(f.relieve(undefined, env), /relieve:/);
    rmSync(join(f.dir, 'dies'));
    // The captain closes the empty shell, as the message must ask; then the same command works.
    const shell = f.callLog().findLast((e) => e.callee === 'helmsman').pane;
    f.run(env.DISPATCH_HERDR, ['pane', 'close', shell]);
    const again = f.relieve(undefined, env);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(f.agents().length, 1);
  });
  it('B2b: a pane list that cannot be read after a failed start does not use up the handoff', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    f.flag('rename-fails');
    const env = realer(f, `if (step === 'pane list' && existsSync(${JSON.stringify(join(f.dir, 'rename-fails'))}) && calls().some(({ c }) => c[1] === 'rename' && c[0] === 'agent' && c[2] === 'w1:p2')) no('unreadable');`);
    f.noWork(f.relieve(undefined, env), /relieve:/);
    rmSync(join(f.dir, 'rename-fails'));
    const again = f.relieve(['--handoff', HANDOFF, '--workspace', 'w1', '--cwd', f.root], env);
    assert.equal(again.status, 0, again.stderr);
  });
  it('B3: a bare number never stops one wave and starts another', (t) => {
    const f = fixture(t);
    f.start();
    f.handoff();
    mkdirSync(join(f.root, 'docs/plans/other/issues'), { recursive: true });
    git(f.root, 'mv', TICKET, 'docs/plans/other/issues/27-else.md');
    const res = f.run(DISPATCH, ['helmsman', '27', '--relieve', 'fe27-helmsman', '--caller', 'navigator', '--handoff', HANDOFF]);
    assert.match(res.stderr, /dispatch: relieve:/);
    assert.deepEqual([...new Set(f.callLog().filter((e) => e.started).map((e) => e.ticket))], [TICKET]);
  });
  it('B4: a remote handoff with the same file name in another folder is refused', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    mkdirSync(join(f.root, 'private/old'));
    writeFileSync(join(f.root, 'private/old/2026-12-22-helmsman.md'), 'Another wave.\n');
    const at = new Date(Date.now() + 2000);
    utimesSync(join(f.root, 'private/old/2026-12-22-helmsman.md'), at, at);
    f.refused(f.relieve(['--handoff', 'private/old/2026-12-22-helmsman.md']), /handoff/, f.calls().length);
  });
  it('B5: a harness that is here but not on the successor\'s machine does not cost the old pane', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    executable(join(f.dir, 'path/only-here'), '#!/bin/sh\n');
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify({ ...adapter('only-here'), harness: 'stub' }));
    executable(join(f.dir, 'path/ssh'), `#!/bin/sh\nfor last; do :; done\nPATH=${JSON.stringify(process.env.PATH)} exec sh -c "$last"\n`);
    f.noWork(f.relieve(undefined, { STANDBY: 'dead' }), /did not answer/);
  });
  it('B6: the same remote command runs again after a start that failed', (t) => {
    const f = fixture(t);
    mapped(f);
    f.handoff();
    f.flag('rename-fails');
    assert.notEqual(f.relieve().status, 0);
    rmSync(join(f.dir, 'rename-fails'));
    const again = f.relieve();
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(f.working(), ['fe27-helmsman-3']);
  });
});

describe('relieve, the fifth review', () => {
  const gone = "const s = S(); s.agents = s.agents.filter((x) => x.pane_id !== 'w1:p1'); s.made = s.made.filter((x) => x.pane_id !== 'w1:p1'); W(s);";
  it('Q1 a standby that dies during the save does not cost the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p1' && S().agents.length > 1) { const s = S(); s.agents.splice(1, 1); W(s); }`);
    const res = f.relieve(undefined, env);
    assert.notEqual(res.status, 0); assert.ok(alive(f)); assert.deepEqual(f.working(), []);
    const again = f.relieve(); assert.equal(again.status, 0, again.stderr); assert.equal(f.working().length, 1);
  });
  it('Q2 a standby left by a killed try is never offered the wave a later one has', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const kill = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p2' && /READY/.test(S().agents[1]?.screen)) { process.kill(process.ppid, 'SIGKILL'); process.exit(0); }`);
    assert.equal(f.relieve(undefined, kill).signal, 'SIGKILL'); rmSync(join(f.root, '.git/relief.lock'));
    assert.equal(f.relieve().status, 0); assert.deepEqual(f.working(), ['fe27-helmsman-3']);
    const third = f.relieve(); assert.notEqual(third.status, 0);
    assert.match(third.stderr, /already relieved: fe27-helmsman-3 has the wave/);
    assert.doesNotMatch(third.stderr, /w1:p2/);
  });
  it('Q3a an old pane that vanishes during a failed save stops the hand-over', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    mkdirSync(join(f.root, '.git/transcripts')); writeFileSync(join(f.root, '.git/transcripts/fe27'), 'x');
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p1' && S().agents.length > 1) { const text = S().agents[0].screen; ${gone} console.log(text); process.exit(0); }`);
    const res = f.relieve(undefined, env);
    assert.notEqual(res.status, 0); assert.match(res.stderr, /before its text could be saved/); assert.deepEqual(f.working(), []);
  });
  it('Q3b text of another session in the old pane is never saved as the old one\'s', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    // The first read is for the signed line; the pane changes hands just before the next, and is gone after it.
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p1' && !mark('line')) { ${gone} console.log('another session'); process.exit(0); }`);
    const res = f.relieve(undefined, env);
    assert.notEqual(res.status, 0); assert.deepEqual(f.working(), []);
    assert.equal(existsSync(join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt')), false);
  });
  it('Q3c nor is it written over an earlier text', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    mkdirSync(join(f.root, '.git/transcripts/fe27'), { recursive: true }); writeFileSync(join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt'), 'saved before');
    const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p1' && S().agents.length > 1) { const s = S(); s.agents[0].name = 'someone-else'; W(s); console.log('another session'); process.exit(0); }`);
    assert.notEqual(f.relieve(undefined, env).status, 0); assert.ok(f.agents().includes('someone-else'));
    assert.equal(readFileSync(join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt'), 'utf8'), 'saved before');
  });
  for (const [where, begin] of [['here', (f) => f.start()], ['on a machine', remote]]) {
    it(`Q4 a pane Herdr put outside the workspace (${where}) never ends in advice to close its tab`, (t) => {
      const f = fixture(t); begin(f); f.handoff();
      const env = wt(f, `if (step === 'tab create') { console.log(JSON.stringify({ result: { tab: { tab_id: 'w9:t2' }, root_pane: { pane_id: 'w9:p2' } } })); process.exit(0); }
if (step === 'pane close') fail('no');`);
      const res = f.relieve(undefined, env);
      f.noWork(res, /outside workspace w1/);
      assert.doesNotMatch(res.stderr + res.stdout, /Close tab|close it by hand/);
      assert.match(res.stderr, /successor \S+ is left open: pane w9:p2( on machine box)?\./);
    });
  }
  it('Q4 a pane on a machine that the relief did close gets no advice', (t) => {
    const f = fixture(t); remote(f); f.handoff();
    const env = wt(f, `if (step === 'tab create') { console.log(JSON.stringify({ result: { tab: { tab_id: 'w9:t2' }, root_pane: { pane_id: 'w9:p2' } } })); process.exit(0); }`);
    const res = f.relieve(undefined, env);
    f.noWork(res, /outside workspace w1; nothing was started\.$/m);
    assert.match(res.stdout, /closed pane w9:p2 on machine box/);
    assert.doesNotMatch(res.stderr, /left open|by hand/);
  });
});

describe('relieve, the sixth review', () => {
  it('T1 a save that fails as on a full disk keeps the earlier text and the old pane', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const file = join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt'); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, 'saved before');
    writeFileSync(join(f.dir, 'full.mjs'), `import fs from 'node:fs';
const write = fs.writeFileSync;
fs.writeFileSync = (file, ...rest) => { if (!/transcripts.*fe27-helmsman/.test(String(file))) return write(file, ...rest); write(file, ''); throw new Error('ENOSPC: no space left on device'); };`);
    const res = f.relieve(undefined, { NODE_OPTIONS: `--import=${join(f.dir, 'full.mjs')}` });
    f.noWork(res, /could not see fe27-helmsman stop/); assert.match(res.stdout, /could not save the text of pane w1:p1/);
    assert.equal(readFileSync(file, 'utf8'), 'saved before');
  });
});

describe('relieve, the seventh review', () => {
  it('T3 two calls that save one pane at once never close it with its text lost', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    // A worker's call: two results of a helmsman never run at once.
    const file = join(f.root, '.git/calls.jsonl'); writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"callee":"helmsman"', '"callee":"shipwright"'));
    const folder = join(f.root, '.git/transcripts'); mkdirSync(folder);
    // Both calls read the log while the helmsman's call is open. The first writes its text; before it goes on,
    // the second opens the file it saves to and fails, as on a full disk.
    writeFileSync(join(f.dir, 'race.mjs'), `import fs from 'node:fs';
import { spawn } from 'node:child_process';
const second = process.env.RACE === 'second';
const at = (name) => ${JSON.stringify(f.dir)} + '/race-' + name;
const mark = (name) => fs.closeSync(fs.openSync(at(name), 'w'));
const wait = (name) => { for (let i = 0; !fs.existsSync(at(name)); i++) { if (i > 1000) throw new Error('no ' + name); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); } };
const { readFileSync, writeFileSync } = fs;
// Only the two calls race, not the programs they run.
const call = /dispatch\\.mjs$/.test(process.argv[1]);
if (call && second) process.on('exit', () => mark('over'));
else if (call) spawn(process.execPath, process.argv.slice(1), { env: { ...process.env, RACE: 'second' }, stdio: 'ignore' });
fs.readFileSync = (file, ...rest) => { const text = readFileSync(file, ...rest); if (call && /calls\\.jsonl$/.test(String(file))) { mark(second ? 'read2' : 'read1'); wait(second ? 'read1' : 'read2'); } return text; };
fs.writeFileSync = (file, text, ...rest) => {
  if (!/transcripts.*fe27-helmsman/.test(String(file))) return writeFileSync(file, text, ...rest);
  if (second) { wait('wrote'); writeFileSync(file, '', ...rest); mark('failed'); throw new Error('ENOSPC: no space left on device'); }
  writeFileSync(file, text, ...rest); mark('wrote'); wait('over');
};`);
    const res = f.run(DISPATCH, ['--log-result', TICKET, 'shipwright', 'DONE shipwright ticket-27: x', '--caller', 'navigator'], { NODE_OPTIONS: `--import=${join(f.dir, 'race.mjs')}` });
    assert.equal(res.status, 0, res.stderr); assert.ok(existsSync(join(f.dir, 'race-failed')), 'the second save ran and failed');
    assert.equal(alive(f), false);
    assert.match(readFileSync(join(folder, 'fe27/fe27-helmsman.txt'), 'utf8'), /relieve me/, 'the text of the closed pane is saved');
    assert.deepEqual(readdirSync(join(folder, 'fe27')), ['fe27-helmsman.txt'], 'a failed save leaves nothing behind');
  });
});

describe('relieve, the eighth review', () => {
  const file = (f) => join(f.root, '.git/transcripts/fe27/fe27-helmsman.txt');
  const LINE = `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`;
  const log = [DISPATCH, '--log-result', TICKET, 'helmsman', LINE, '--caller', 'navigator'];
  it('U1 an empty read in --log-result keeps the saved text and the pane', (t) => {
    const f = fixture(t); f.start(); f.sign('');
    mkdirSync(join(f.root, '.git/transcripts/fe27'), { recursive: true }); writeFileSync(file(f), 'saved before');
    f.change((s) => { s.agents[0].screen = ''; });
    const res = f.run(log[0], log.slice(1));
    assert.equal(res.status, 0, res.stderr); assert.match(res.stdout, /could not save the text of pane w1:p1; kept it open/);
    assert.equal(readFileSync(file(f), 'utf8'), 'saved before'); assert.equal(alive(f), true);
  });
  it('U2 without --depth the successor keeps the depth of the old one, and a given depth wins', (t) => {
    for (const [extra, depth] of [[[], 1], [['--depth', '0'], 0]]) {
      const f = fixture(t); f.start(['--depth', '1', '--name', 'wave-a']); f.handoff(); f.sign(`NEEDS helmsman wave-a: relieve me, handoff ${HANDOFF}`);
      const res = f.relieve(['--handoff', HANDOFF, ...extra]); assert.equal(res.status, 0, res.stderr);
      const next = f.callLog().find((e) => e.relieves);
      assert.equal(next.depth, depth); assert.equal(next.name, 'wave-a', 'and the name it signs with');
      assert.match(readFileSync(next.work, 'utf8'), new RegExp(`Caller: navigator \\(depth ${depth}\\); this call is at depth ${depth}\\.`));
    }
  });
});

describe('relieve, the eleventh review', () => {
  // Each signs a path that is also the name of a fresh file in a place it does not mean.
  const dated = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); const at = new Date(Date.now() + 5000); utimesSync(file, at, at); };
  const given = (f) => readFileSync(f.callLog().findLast((e) => e.relieves).work, 'utf8');
  const signs = (f, path) => { f.sign(`NEEDS helmsman ticket-27: relieve me, handoff ${path}`); return f.relieve(['--handoff', path]); };

  it('X1 an empty flag is refused before any Herdr command, a dry run included', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const since = f.calls().length;
    for (const extra of [['--machine='], ['--machine', ''], ['--machine=', '--dry-run'], ['--worktree='], ['--cwd='], ['--brief='], ['--workspace=']]) {
      f.refused(f.relieve(['--handoff', HANDOFF, ...extra]), new RegExp(`${extra[0].replace('=', '')} needs a value`), since);
      assert.equal(f.calls().length, since, extra.join(' '));
    }
  });
  it('X2 a path signed on another machine is refused when it is absolute, though a file here has it', (t) => {
    const f = fixture(t); const far = join(f.dir, 'far');
    git(f.dir, 'clone', '-q', f.root, far);
    remote(f, far); dated(join(far, HANDOFF), 'Of another wave.\n');
    const since = f.calls().length;
    f.refused(signs(f, join(far, HANDOFF)), /is a path on machine box.*from the repo root/, since);
  });
  it('X3 a signed path is from the repo root, not from the folder the helmsman was started in', (t) => {
    const f = fixture(t);
    f.start(['--cwd', 'docs']); dated(join(f.root, 'docs/HAND.md'), 'Of the folder.\n');
    f.refused(signs(f, 'HAND.md'), /missing or empty/, f.calls().length);
    dated(join(f.root, 'HAND.md'), 'Of the root.\n');
    const res = signs(f, 'HAND.md');
    assert.equal(res.status, 0, res.stderr); assert.match(given(f), /Of the root/); assert.doesNotMatch(given(f), /Of the folder/);
  });
  it('X3 for a helmsman in a separate clone, .git/ is that clone\'s Git directory', (t) => {
    const f = fixture(t); const clone = join(f.dir, 'clone'); const path = '.git/handoffs/hand.md';
    git(f.dir, 'clone', '-q', f.root, clone);
    f.start(['--cwd', clone]); dated(join(f.root, path), 'Of this repo.\n'); dated(join(clone, path), 'Of the clone.\n');
    const res = signs(f, path);
    assert.equal(res.status, 0, res.stderr); assert.match(given(f), /Of the clone/);
  });
  it('X3 a helmsman whose folder is no checkout any more is refused', (t) => {
    const f = fixture(t); const tree = join(f.dir, 'tree');
    git(f.root, 'worktree', 'add', '-q', '-b', 'side', tree); f.start(['--cwd', tree]); f.handoff();
    rmSync(tree, { recursive: true });
    f.refused(f.relieve(), /is no Git checkout.*Take over from it as handoffs\.md says/, f.calls().length);
  });
  it('X4 text older than the helmsman is never taken, whenever and however the file is replaced', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-swap-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'hand.md');
    const old = { id: 'a', callee: 'helmsman', caller: 'navigator', ticket: 'x', agent: 'h', pane: 'w1:p1', result: null, machine: 'local', cwd: dir, time: new Date().toISOString() };
    const put = (to, text) => { fs.writeFileSync(to, text); const at = new Date(Date.now() + (text === 'NEW' ? 60000 : -60000)); fs.utimesSync(to, at, at); };
    const names = ['statSync', 'openSync', 'fstatSync', 'readFileSync', 'closeSync', 'existsSync'];
    const real = Object.fromEntries(names.map((n) => [n, fs[n]]));
    // Calls findRelief and replaces the file right after the `when`th time it touches it. Gives the text taken, null when refused, and whether it was replaced.
    const swapped = (how, from, to, when) => {
      put(file, from);
      let touches = 0; const fds = new Set();
      for (const n of names) fs[n] = (x, ...rest) => {
        const got = real[n](x, ...rest);
        if (x !== file && !fds.has(x)) return got;
        if (n === 'openSync') fds.add(got);
        touches += 1;
        if (touches === when) { Object.assign(fs, real); if (how === 'in place') put(file, to); else { put(`${file}.new`, to); fs.renameSync(`${file}.new`, file); } }
        return got;
      };
      let text = null;
      try { text = relieving.findRelief({ entries: [old], same: () => true, caller: 'navigator', agent: 'h', handoff: 'hand.md', ownPane: 'w1:p9', here: null, checkoutOf: () => ({ root: dir, gitDir: dir }) }).text; } catch (e) { assert.match(e.message, /is older than h/); } finally { Object.assign(fs, real); }
      return { text, done: touches >= when };
    };
    assert.equal(swapped('in place', 'NEW', 'NEW', 0).text, 'NEW');
    for (const how of ['in place', 'by a rename']) for (const [from, to] of [['NEW', 'OLD'], ['OLD', 'NEW']]) {
      let when = 1;
      for (; ; when += 1) { const { text, done } = swapped(how, from, to, when); assert.notEqual(text, 'OLD', `${from} to ${to} ${how}, after touch ${when}`); if (!done) break; }
      assert.ok(when > 2, 'the file was replaced at least twice');
    }
  });
});

describe('relieve, the twelfth review', () => {
  const HAND = '.git/handoffs/hand.md';
  const dated = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); const at = new Date(Date.now() + 5000); utimesSync(file, at, at); };
  const signs = (f, path, env) => { f.sign(`NEEDS helmsman ticket-27: relieve me, handoff ${path}`); return f.relieve(['--handoff', path], env); };
  const takes = (f, res, what) => { assert.equal(res.status, 0, res.stderr); assert.match(readFileSync(f.callLog().findLast((e) => e.relieves).work, 'utf8'), what); };
  const clone = (f, name, ...how) => { const dir = join(f.dir, name); git(f.dir, 'clone', '-q', ...how, f.root, dir); return dir; };
  // findRelief on the hand.md that `make` puts in a new folder, with one fs call replaced. Gives the text it takes.
  const finds = (t, make, name, fake) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-hand-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
    const done = make(join(dir, 'hand.md')); const real = fs[name];
    const old = { id: 'a', callee: 'helmsman', caller: 'navigator', ticket: 'x', agent: 'h', pane: 'w1:p1', result: null, machine: 'local', cwd: dir, time: new Date().toISOString() };
    fs[name] = (...a) => fake(real, ...a);
    try { return relieving.findRelief({ entries: [old], same: () => true, caller: 'navigator', agent: 'h', handoff: 'hand.md', ownPane: 'w1:p9', here: null, checkoutOf: () => ({ root: dir, gitDir: dir }) }).text; } finally { fs[name] = real; done?.(); }
  };

  it('Y1 a pipe that nobody writes to is refused and does not hold the call up', (t) => {
    const f = fixture(t); f.start(); execFileSync('mkfifo', [join(f.root, HANDOFF)]);
    f.refused(signs(f, HANDOFF), /missing or empty/, f.calls().length);
    assert.ok(!existsSync(join(f.root, '.git/relief.lock')), 'the lock is gone');
  });
  it('Y1 nor is text from a pipe taken for a handoff', (t) => {
    const pipe = (file) => { execFileSync('mkfifo', [file]); const fd = fs.openSync(file, 'r+'); const at = new Date(Date.now() + 60000); utimesSync(file, at, at); return () => fs.closeSync(fd); };
    assert.throws(() => finds(t, pipe, 'readFileSync', () => 'Piped.'), /missing or empty/);
  });
  it('Y2 text whose age cannot be read again is refused', (t) => {
    // The first try counts the looks at the open file; in the second the last look fails.
    let looks = 0; let bad = 0;
    const read = () => finds(t, (file) => dated(file, 'New.'), 'fstatSync', (real, ...a) => { looks += 1; if (looks === bad) throw new Error('EIO'); return real(...a); });
    assert.equal(read(), 'New.');
    bad = looks; looks = 0;
    assert.throws(read, /missing or empty/);
  });
  it('Y3 when Git cannot name the shared directory, no other folder is taken for it', (t) => {
    const f = fixture(t); const dir = clone(f, 'clone'); f.start(['--cwd', dir]);
    dated(join(dir, HAND), 'Right.\n'); dated(join(dir, 'handoffs/hand.md'), 'Wrong.\n');
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    executable(join(f.dir, 'path/git'), `#!/bin/sh\ncase "$PWD $*" in *"/clone rev-parse --git-common-dir") exit 128;; esac\nexec '${real}' "$@"\n`);
    f.refused(signs(f, HAND), /is no Git checkout/, f.calls().length);
  });
  it('Y3 a space at the end of a folder\'s name counts, in the checkout and in the Git directory', (t) => {
    const f = fixture(t); const dir = clone(f, 'tree ', '--separate-git-dir', join(f.dir, 'store ')); f.start(['--cwd', dir]);
    dated(join(dir, HANDOFF), 'Right.\n'); dated(join(f.dir, 'tree', HANDOFF), 'Wrong.\n');
    takes(f, signs(f, HANDOFF), /Right\./);
    const g = fixture(t); const other = clone(g, 'tree ', '--separate-git-dir', join(g.dir, 'store ')); g.start(['--cwd', other]);
    dated(join(g.dir, 'store /handoffs/hand.md'), 'Right.\n'); dated(join(g.dir, 'store/handoffs/hand.md'), 'Wrong.\n');
    takes(g, signs(g, HAND), /Right\./);
  });
  it('Y3 for a folder reached through a link, .git/ is still that checkout\'s Git directory', (t) => {
    const f = fixture(t); const dir = clone(f, 'clone'); mkdirSync(join(f.dir, 'links')); symlinkSync(join(dir, 'docs'), join(f.dir, 'links/docs'));
    f.start(['--cwd', join(f.dir, 'links/docs')]); dated(join(dir, HAND), 'Right.\n'); dated(join(f.dir, 'links', HAND), 'Wrong.\n');
    takes(f, signs(f, HAND), /Right\./);
  });
});

describe('relieve, the fourteenth review: one call about a helmsman at a time', () => {
  const LOCKED = /another call that starts, relieves or logs a helmsman is running.*relief\.lock/;
  const PLAIN = ['helmsman', TICKET, '--caller', 'navigator', '--depth', '0'];
  const RELIEF = ['helmsman', TICKET, '--relieve', 'fe27-helmsman', '--caller', 'navigator', '--handoff', HANDOFF];
  const DONE = ['--log-result', TICKET, 'helmsman', 'DONE helmsman ticket-27: all landed', '--caller', 'navigator'];
  // At the Herdr command `when` of the first call, a second whole dispatch call runs; what became of it is in `second()`.
  const during = (f, when, args) => {
    const seen = join(f.dir, 'second');
    const env = wt(f, `if (${when} && !process.env.SECOND && mark('second')) { const n = S().agents.length; const r = spawnSync(process.execPath, ${JSON.stringify([DISPATCH, ...args])}, { cwd: ${JSON.stringify(f.root)}, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', SECOND: '1' } }); writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ status: r.status, err: r.stderr, opened: S().agents.length - n })); }`);
    return { env, second: () => JSON.parse(readFileSync(seen, 'utf8')) };
  };
  const held = (f) => existsSync(join(f.root, '.git/relief.lock'));

  it('AA1 a plain start while the successor is on standby is refused, and the wave has one helmsman', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const { env, second } = during(f, "step === 'pane read' && a.at(-1) === 'w1:p2'", PLAIN);
    const res = f.relieve(undefined, env);
    assert.notEqual(second().status, 0); assert.match(second().err, LOCKED); assert.equal(second().opened, 0);
    assert.equal(res.status, 0, res.stderr); assert.deepEqual(f.agents(), ['fe27-helmsman-2']); assert.deepEqual(f.working(), ['fe27-helmsman-2']);
    assert.equal(held(f), false);
  });
  it('AA2 a relief while a plain start is under way is refused, and refused again once that helmsman is in the log', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    const { env, second } = during(f, "step === 'tab create'", RELIEF);
    const res = f.run(DISPATCH, PLAIN, env);
    assert.equal(res.status, 0, res.stderr); assert.notEqual(second().status, 0); assert.match(second().err, LOCKED);
    assert.equal(alive(f), true); assert.equal(held(f), false);
    f.refused(f.relieve(), /not the last helmsman of this ticket; fe27-helmsman-2 is .*no relief started it/, f.calls().length);
  });
  it('AA3 a relief that starts while a result is being logged is refused, so that result never closes a successor', (t) => {
    // The relief comes as the log is read, right after the look at the lock, and again before the pane is closed.
    for (const early of [true, false]) {
      const f = fixture(t); f.start(); f.handoff();
      const { env, second } = during(f, early ? 'false' : "step === 'agent list'", RELIEF);
      const seen = join(f.dir, 'second');
      const pre = join(f.dir, 'early.mjs');
      writeFileSync(pre, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const { readFileSync } = fs; let first = /dispatch\\.mjs$/.test(process.argv[1]) && !process.env.SECOND;
fs.readFileSync = (file, ...rest) => { if (first && /calls\\.jsonl$/.test(String(file))) { first = false; const r = spawnSync(process.execPath, ${JSON.stringify([DISPATCH, ...RELIEF])}, { encoding: 'utf8', env: { ...process.env, SECOND: '1' } }); fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ status: r.status, err: r.stderr })); } return readFileSync(file, ...rest); };`);
      const res = f.run(DISPATCH, DONE, { ...env, ...(early ? { NODE_OPTIONS: `--import=${pre}` } : {}) });
      assert.equal(res.status, 0, res.stderr); assert.match(res.stdout, /closed pane w1:p1 \(agent fe27-helmsman\)/);
      assert.notEqual(second().status, 0); assert.match(second().err, LOCKED);
      assert.equal(f.callLog().some((e) => e.relieves), false, 'no successor was started'); assert.equal(held(f), false);
    }
  });
  it('AA4 the lock holds up a start and a result of a helmsman, but no dry run and no worker\'s call', (t) => {
    const f = fixture(t); f.start();
    const lock = join(f.root, '.git/relief.lock'); writeFileSync(lock, '');
    for (const args of [[...PLAIN, '--dry-run'], [...DONE, '--dry-run'], ['--log-result', TICKET, 'shipwright', 'DONE shipwright x: y', '--caller', 'navigator']]) {
      const res = f.run(DISPATCH, args); assert.equal(res.status, 0, res.stderr);
    }
    for (const args of [PLAIN, DONE]) { const since = f.calls().length; f.refused(f.run(DISPATCH, args), LOCKED, since); }
    assert.equal(held(f), true, 'another call\'s lock is left alone');
  });
});

describe('relieve keeps every saved transcript (ticket 304), here and on another machine', () => {
  const LINE = `NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`;
  const logResult = (f, env) => f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', LINE, '--caller', 'navigator'], env);
  const folder = (f) => join(f.root, '.git/transcripts/fe27');
  const text = (f, name) => readFileSync(join(folder(f), name), 'utf8');
  for (const [where, begin, prefix] of [['here', (f) => f.start(), []], ['on a machine', remote, ['--machine', 'box']]]) {
    for (const [what, save] of [['--log-result', logResult], ['a relief', (f, env) => f.relieve(undefined, env)]]) {
      const begun = (t) => {
        const f = fixture(t); begin(f); f.handoff();
        mkdirSync(folder(f), { recursive: true }); writeFileSync(join(folder(f), 'fe27-helmsman.txt'), 'saved before');
        return f;
      };
      it(`${what} (${where}) writes beside the earlier transcripts, never over one`, (t) => {
        const f = begun(t); writeFileSync(join(folder(f), 'fe27-helmsman.2.txt'), 'saved second');
        const res = save(f); assert.equal(res.status, 0, res.stderr);
        assert.equal(alive(f), false);
        assert.ok(f.calls().some((c) => c.join(' ') === [...prefix, 'pane', 'close', 'w1:p1'].join(' ')), 'the pane was closed there');
        assert.equal(text(f, 'fe27-helmsman.txt'), 'saved before');
        assert.equal(text(f, 'fe27-helmsman.2.txt'), 'saved second');
        assert.match(text(f, 'fe27-helmsman.3.txt'), /relieve me/);
        assert.equal(readdirSync(folder(f)).length, 3, 'and nothing else is left there');
      });
      it(`${what} (${where}) saves nothing on a blank read and keeps the pane open`, (t) => {
        const f = begun(t);
        // A relief reads the pane for the signed line first; only the read that is saved comes back blank.
        const env = wt(f, `if (step === 'pane read' && a.at(-1) === 'w1:p1' && ${what === 'a relief' ? 'S().agents.length > 1' : 'true'}) { console.log(' '); process.exit(0); }`);
        const res = save(f, env);
        assert.match(res.stdout, /could not save the text of pane w1:p1; kept it open/);
        assert.equal(alive(f), true);
        assert.deepEqual(readdirSync(folder(f)), ['fe27-helmsman.txt']);
        assert.equal(text(f, 'fe27-helmsman.txt'), 'saved before');
      });
    }
  }
});

describe('v1 422: relief panes left open and the pane cap', () => {
  const reliefKnownLimits = () => {
    const doc = readFileSync(join(REPO_ROOT, 'kit/docs/agents/dispatch.md'), 'utf8');
    const section = doc.split('\n## Relieving a helmsman\n')[1].split('\n## ')[0];
    return section.split('\nKnown limits:\n\n')[1].split('\n\n')[0];
  };
  const addWorkers = (f, ids) => {
    const file = join(f.root, '.git/calls.jsonl');
    const [open] = f.callLog();
    const lines = ids.map((n) => `${JSON.stringify({ ...open, id: `worker${n}`, callee: 'shipwright', pane: `w1:p${n}`, agent: `worker-${n}` })}\n`).join('');
    writeFileSync(file, readFileSync(file, 'utf8') + lines);
  };

  it('records in dispatch.md that a failed successor\'s open pane does not count under the pane cap', () => {
    const limits = reliefKnownLimits();
    assert.match(limits, /^- [^\n]*failed[^\n]*successor[^\n]*`failed:`[^\n]*\[the pane cap\]\(#the-pane-cap\)/m);
  });

  it('guard: dispatch.md records that the printed --keep-pane command removes the old pane from the pane cap', () => {
    const limits = reliefKnownLimits();
    assert.match(limits, /^- [^\n]*--log-result \.\.\. --keep-pane[^\n]*\[the pane cap\]\(#the-pane-cap\)[^\n]*fails\./m);
  });

  it('guard: after the printed --keep-pane command and a failed relief, the old pane stays open but uncounted by the pane cap', (t) => {
    const f = fixture(t); f.start(); f.write();
    const ask = f.relieve();
    assert.notEqual(ask.status, 0);
    const logged = printed(f, ask);
    assert.equal(logged.status, 0, logged.stderr);
    assert.equal(alive(f), true, 'the old pane stays open');
    f.noWork(f.relieve(undefined, { STANDBY: 'dead' }), /did not answer/);
    addWorkers(f, [11, 12, 13, 14, 15, 16, 17]);
    const under = f.run(DISPATCH, ['helmsman', TICKET, '--caller', 'navigator', '--dry-run']);
    assert.equal(under.status, 0, under.stderr);
    addWorkers(f, [18]);
    const atCap = f.run(DISPATCH, ['helmsman', TICKET, '--caller', 'navigator', '--dry-run']);
    assert.notEqual(atCap.status, 0);
    assert.match(atCap.stderr, /already has 8 open panes, at the cap of 8/);
  });

  it('guard: a failed successor leaves its pane open with a failed: call, uncounted by the pane cap', (t) => {
    const f = fixture(t); f.start(); f.handoff();
    f.noWork(f.relieve(undefined, { STANDBY: 'dead' }), /did not answer/);
    assert.deepEqual(f.agents(), ['fe27-helmsman', 'fe27-helmsman-2']);
    assert.match(f.callLog().at(-1).result, /^failed:/);
    addWorkers(f, [11, 12, 13, 14, 15, 16]);
    const under = f.run(DISPATCH, ['helmsman', TICKET, '--caller', 'navigator', '--dry-run']);
    assert.equal(under.status, 0, under.stderr);
    addWorkers(f, [17]);
    const atCap = f.run(DISPATCH, ['helmsman', TICKET, '--caller', 'navigator', '--dry-run']);
    assert.notEqual(atCap.status, 0);
    assert.match(atCap.stderr, /already has 8 open panes, at the cap of 8/);
  });
});
