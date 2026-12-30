import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildLine, parseLine, startedLine, resultLine } from '../kit/scripts/call-log.mjs';
import { buildClaim, parseClaim } from '../kit/scripts/claims.mjs';
import { reconcile, LANES, CREW_LANES, STALL_GRACE_MS, RECENT_DONE_MAX, RECENT_DONE_MS } from '../kit/scripts/reconcile.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

const NOW = '2026-12-19T12:00:00.000Z';
const HOST = 'host-a';
const ago = (ms) => new Date(Date.parse(NOW) - ms).toISOString();
const HOUR = 60 * 60 * 1000;
const PLAN = 'docs/plans/crew/issues';
const path = (n, slug = 'thing') => `${PLAN}/${String(n).padStart(2, '0')}-${slug}.md`;

// A start line as dispatch writes it, parsed back the way the wrapper will read the log.
function start({ id, ticket, callee = 'shipwright', pane = null, agent = null, time = ago(HOUR), ...rest }) {
  return parseLine(buildLine({ id, time, caller: 'helmsman', callee, ticket, depth: 0, pane, agent, name: agent, harness: 'h1', model: 'm1', rung: 'standard', host: HOST, ...rest }));
}
// An open call that launched: the start line and its started mark.
function launched(opts, startedAt = ago(HOUR)) {
  const s = start(opts);
  return [s, startedLine(s, startedAt)];
}
// A closed call: start, started mark and result.
function closed(opts, result, at, usage) {
  const [s, m] = launched(opts);
  return [s, m, resultLine(s, result, at, usage)];
}
const claim = (c) => parseClaim(buildClaim({ time: ago(60_000), ...c }));
// One entry of `herdr agent list`'s result.agents, with the fields Herdr really sends.
const pane = (pane_id, name, agent_status) => ({ agent: 'h1-cli', agent_status, cwd: '/somewhere/local', name, pane_id, tab_id: 'w1:t1', workspace_id: 'w1' });
const ticket = (n, status, slug) => ({ path: path(n, slug), status });
// What the board reads for a started builder that has written no claim.
const startClaim = (time) => ({ value: 'working', source: 'call-log', bound: true, blockedOn: null, text: 'started by dispatch', time });

function run({ tickets = [], calls = [], claims = [], agents = [], machines, now = NOW, host = HOST } = {}) {
  return reconcile({ tickets, calls: calls.flat(), claims, agents, machines, now, host });
}
const rowOf = (snap, id) => snap.rows.find((r) => r.call === id);
const ticketRow = (snap, p) => snap.rows.find((r) => r.kind === 'ticket' && r.ticket === p);

function deepFreeze(v) {
  if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); Object.freeze(v); }
  return v;
}

// One fixture that reaches every lane.
function everyLane() {
  return {
    tickets: [
      ticket(1, 'ready-for-human'), ticket(2, 'in-progress'), ticket(3, 'in-progress'), ticket(4, 'in-progress'),
      ticket(5, 'ready-for-agent'), ticket(6, 'done'), ticket(7, 'in-progress'),
    ],
    calls: [
      launched({ id: 'c2', ticket: path(2), pane: 'w1:p2', agent: 'b-2' }),
      launched({ id: 'c3', ticket: path(3), pane: 'w1:p3', agent: 'b-3' }),
      launched({ id: 'c4', ticket: path(4), pane: 'w1:p4', agent: 'b-4' }),
      closed({ id: 'c6', ticket: path(6), pane: 'w1:p6', agent: 'b-6' }, 'DONE shipwright b-6: built', ago(10 * 60_000)),
      launched({ id: 'c7', ticket: path(7), pane: 'w1:p7', agent: 'b-7' }),
    ],
    claims: [
      claim({ call: 'c2', agent: 'b-2', state: 'blocked', blockedOn: 'ticket 03', text: 'needs its parser' }),
      claim({ call: 'c7', agent: 'b-7', state: 'needs-decision', text: 'which shape?' }),
    ],
    agents: [pane('w1:p2', 'b-2', 'done'), pane('w1:p3', 'b-3', 'working'), pane('w1:p4', 'b-4', 'idle'), pane('w1:p7', 'b-7', 'done')],
  };
}

describe('reconcile: the snapshot', () => {
  it('keeps a renamed agent working on the board', () => {
    const [open, started] = launched({ id: 'a', ticket: path(1), pane: 'w1:p1', agent: 'b' });
    const snap = run({
      calls: [open, started, { ...started, time: ago(1000), agent: 'b-2' }],
      agents: [pane('w1:p1', 'b-2', 'working')],
    });
    assert.equal(rowOf(snap, 'a').rule, 'herdr-working');
  });
  it('keeps a slow start open while its live pane has no agent name yet', () => {
    // Herdr leaves the `name` key out for an agent nobody has named.
    const { name, ...unnamed } = pane('w1:p1', 'b', 'working');
    const snap = run({ tickets: [ticket(1, 'in-progress')], calls: [launched({ id: 'a', ticket: path(1), pane: 'w1:p1', agent: 'b' })], agents: [unnamed] });
    const r = rowOf(snap, 'a');
    assert.deepEqual([r.lane, r.rule, r.crew], ['working', 'herdr-working', true]);
    assert.equal(snap.crew.beside.lost, 0);
    assert.deepEqual(snap.offLog, []);
  });
  it('guard: reads a pane as gone when it holds another agent\'s name, or its name was dropped', () => {
    // The live board passes `name: null` for a pane whose agent lost or never took over the name.
    for (const name of ['other', null]) {
      const snap = run({ calls: [launched({ id: 'a', ticket: path(1), pane: 'w1:p1', agent: 'b' })], agents: [pane('w1:p1', name, 'working')] });
      assert.equal(rowOf(snap, 'a').state, 'lost', String(name));
    }
  });
  it('labels a call closed with NEEDS as needing an answer, under Recent done', () => {
    const snap = run({ calls: [closed({ id: 'a', ticket: path(1), pane: 'w1:p1', agent: 'b' }, 'NEEDS shipwright b: which shape?', ago(60_000))] });
    const r = rowOf(snap, 'a');
    assert.deepEqual([r.lane, r.state, r.detail], ['done', 'needs-answer', 'NEEDS shipwright b: which shape?']);
  });

  it('reaches every lane from a fixture, and each row names its rule, source and detail', () => {
    const snap = run(everyLane());
    assert.deepEqual(LANES, ['waiting', 'blocked', 'working', 'stalled', 'queued', 'done']);
    assert.deepEqual(snap.lanes, LANES);
    const lane = (name) => snap.rows.filter((r) => r.lane === name);

    assert.deepEqual(lane('waiting').map((r) => [r.kind, r.ticket, r.rule]), [
      ['call', path(7), 'claim-needs-decision'],
      ['ticket', path(1), 'ticket-waits-on-captain'],
    ]);
    assert.deepEqual(lane('blocked').map((r) => [r.call, r.rule, r.blockedOn]), [['c2', 'claim-blocked', 'ticket 03']]);
    assert.deepEqual(lane('working').map((r) => [r.call, r.rule]), [['c3', 'herdr-working']]);
    assert.deepEqual(lane('stalled').map((r) => [r.call, r.rule, r.state]), [['c4', 'idle-after-grace', 'stalled?']]);
    assert.deepEqual(lane('queued').map((r) => [r.ticket, r.rule]), [[path(5), 'ticket-ready-no-open-call']]);
    assert.deepEqual(lane('done').map((r) => [r.call, r.rule, r.detail]), [['c6', 'call-closed', 'DONE shipwright b-6: built']]);

    for (const r of snap.rows) {
      assert.ok(LANES.includes(r.lane), `lane of ${r.ticket}`);
      assert.ok(typeof r.rule === 'string' && r.rule !== '', `rule of ${r.ticket}`);
      assert.ok(['ticket', 'call-log', 'claim', 'herdr'].includes(r.source), `source of ${r.ticket}`);
      assert.ok(typeof r.detail === 'string' && r.detail !== '', `detail of ${r.ticket}`);
      assert.ok(typeof r.state === 'string' && r.state !== '', `state of ${r.ticket}`);
    }
    // Rows come out in lane order, and each row sits in one lane only.
    const order = snap.rows.map((r) => LANES.indexOf(r.lane));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.equal(new Set(snap.rows.map((r) => r.call ?? r.ticket)).size, snap.rows.length);
  });

  it('carries the host stamp passed in, the time made and what each row ran on', () => {
    const snap = run(everyLane());
    assert.equal(snap.host, HOST);
    assert.equal(snap.madeAt, NOW);
    const r = rowOf(snap, 'c3');
    assert.deepEqual([r.role, r.name, r.harness, r.model, r.rung, r.pane], ['shipwright', 'b-3', 'h1', 'm1', 'standard', 'w1:p3']);
    assert.deepEqual(r.facts.ticket, { value: 'in-progress', source: 'ticket' });
    assert.deepEqual(r.facts.call, { value: 'started', source: 'call-log' });
    assert.deepEqual(r.facts.herdr, { value: 'working', source: 'herdr' });
    assert.deepEqual(r.facts.claim, startClaim(ago(HOUR)));
    const b = rowOf(snap, 'c2');
    assert.equal(b.facts.claim.source, 'claim');
    assert.equal(b.facts.claim.value, 'blocked');
    assert.equal(b.facts.claim.bound, true);
    assert.equal(b.source, 'claim');
  });

  it('counts the crew from working, blocked and waiting-on-captain call rows only', () => {
    const snap = run(everyLane());
    assert.deepEqual(CREW_LANES, ['waiting', 'blocked', 'working']);
    // c7 waits on the captain, c2 is blocked, c3 works. The stalled c4, the closed c6 and
    // the two ticket-only rows are not crew.
    assert.equal(snap.crew.count, 3);
    assert.deepEqual([snap.crew.waiting, snap.crew.blocked, snap.crew.working], [1, 1, 1]);
    assert.deepEqual(snap.crew.beside, { stalled: 1, lost: 0, neverLaunched: 0 });
    assert.deepEqual(snap.rows.filter((r) => r.crew).map((r) => r.call).sort(), ['c2', 'c3', 'c7']);
  });

  it('is pure: it changes none of its inputs and gives the same snapshot twice', () => {
    const f = everyLane();
    const input = deepFreeze({ tickets: f.tickets, calls: f.calls.flat(), claims: f.claims, agents: f.agents, now: NOW, host: HOST });
    assert.deepEqual(reconcile(input), reconcile(input));
    assert.deepEqual(JSON.parse(JSON.stringify(reconcile(input))), reconcile(input), 'the snapshot is plain JSON');
  });

  it('reads no file and runs no command', () => {
    const src = readFileSync(join(REPO_ROOT, 'kit/scripts/reconcile.mjs'), 'utf8');
    const imports = [...src.matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
    assert.deepEqual(imports.sort(), ['./call-log.mjs', './claims.mjs']);
    assert.doesNotMatch(src, /\bimport\s*\(|\brequire\s*\(|process\.|Date\.now|new Date\(\)|setTimeout|setInterval/);
  });

  it('holds no machine-local path: a pane\'s working folder never reaches the snapshot', () => {
    const f = everyLane();
    f.agents.push(pane('w1:p9', 'by-hand', 'working'));
    assert.doesNotMatch(JSON.stringify(run(f)), /somewhere\/local/);
  });
});

describe('reconcile: a call on another machine (v1 201)', () => {
  const far = (rest = {}) => launched({ id: 'far', ticket: path(1), pane: 'w1:p1', agent: 'b-1', machine: 'box-a', ...rest });
  const tickets = [ticket(1, 'in-progress'), ticket(2, 'in-progress')];

  it('is placed by what its own machine\'s Herdr says, and is counted', () => {
    const snap = run({ tickets, calls: [far()], machines: { 'box-a': [pane('w1:p1', 'b-1', 'working')] } });
    const r = rowOf(snap, 'far');
    assert.deepEqual([r.lane, r.rule, r.crew, r.machine], ['working', 'herdr-working', true, 'box-a']);
    assert.equal(snap.crew.count, 1);
  });

  it('matches on machine and pane: the same pane id and agent name on two machines are two panes', () => {
    const snap = run({
      tickets,
      calls: [far(), launched({ id: 'near', ticket: path(2), pane: 'w1:p1', agent: 'b-1', machine: 'local' })],
      agents: [pane('w1:p1', 'b-1', 'idle')],
      machines: { 'box-a': [pane('w1:p1', 'b-1', 'working')] },
    });
    assert.equal(rowOf(snap, 'far').rule, 'herdr-working');
    assert.equal(rowOf(snap, 'near').rule, 'idle-after-grace');
    assert.equal(rowOf(snap, 'near').machine, null);
  });

  it('guard: a local pane with the same id stays off the log', () => {
    const snap = run({ tickets, calls: [far()], agents: [pane('w1:p1', 'by-hand', 'idle')], machines: { 'box-a': [pane('w1:p1', 'b-1', 'working')] } });
    assert.deepEqual(snap.offLog.map((p) => p.name), ['by-hand']);
  });

  it('a machine that was not read is said to be not read, never lost', () => {
    for (const machines of [{ 'box-a': null }, {}, undefined]) {
      const snap = run({ tickets, calls: [far()], agents: [], machines });
      const r = rowOf(snap, 'far');
      assert.notEqual(r.state, 'lost');
      assert.match(r.detail, /Herdr state on box-a not read/);
      assert.equal(r.facts.herdr, null);
      assert.equal(snap.crew.beside.lost, 0);
    }
  });

  it('is lost when its machine was read and the pane is not there', () => {
    const snap = run({ tickets, calls: [far()], agents: [pane('w1:p1', 'b-1', 'working')], machines: { 'box-a': [] } });
    assert.equal(rowOf(snap, 'far').state, 'lost');
  });

  it('says the claims made there are not read, instead of saying there are none', () => {
    const r = rowOf(run({ tickets, calls: [far()], machines: { 'box-a': [pane('w1:p1', 'b-1', 'idle')] } }), 'far');
    assert.equal(r.detail, 'open call, pane idle; claims on box-a not read');
  });
});

describe('reconcile: the ticket outranks every other source', () => {
  for (const status of ['needs-info', 'ready-for-human']) {
    it(`a ticket in ${status} beats a contrary claim and Herdr state`, () => {
      const snap = run({
        tickets: [ticket(1, status)],
        calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })],
        claims: [claim({ call: 'c1', agent: 'b-1', state: 'working', text: 'all good' })],
        agents: [pane('w1:p1', 'b-1', 'working')],
      });
      const r = rowOf(snap, 'c1');
      assert.deepEqual([r.lane, r.rule, r.source, r.state], ['waiting', 'ticket-waits-on-captain', 'ticket', 'waiting-on-captain']);
      assert.match(r.detail, new RegExp(status));
      // The other sources are still recorded as facts, they just do not place the row.
      assert.equal(r.facts.claim.value, 'working');
      assert.equal(r.facts.herdr.value, 'working');
      assert.equal(snap.rows.length, 1, 'the ticket gets no second row');
    });
  }

  it('beats a blocked claim too, so the row is not counted as a block', () => {
    const snap = run({
      tickets: [ticket(1, 'needs-info')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })],
      claims: [claim({ call: 'c1', agent: 'b-1', state: 'blocked', blockedOn: 'ticket 09', text: 'x' })],
      agents: [pane('w1:p1', 'b-1', 'done')],
    });
    assert.equal(rowOf(snap, 'c1').lane, 'waiting');
    assert.deepEqual(snap.blockedOn, []);
  });

  it('a waiting ticket whose call is lost or never launched is in the captain\'s lane but not in the crew', () => {
    const snap = run({
      tickets: [ticket(1, 'needs-info'), ticket(2, 'ready-for-human')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }), [start({ id: 'c2', ticket: path(2), pane: 'w1:p2', agent: 'b-2' })]],
      agents: [],
    });
    assert.deepEqual(snap.rows.map((r) => [r.call, r.lane, r.crew]), [['c1', 'waiting', false], ['c2', 'waiting', false]]);
    assert.match(rowOf(snap, 'c1').detail, /pane gone/);
    assert.match(rowOf(snap, 'c2').detail, /never launched/);
    assert.equal(snap.crew.count, 0);
    assert.deepEqual(snap.crew.beside, { stalled: 0, lost: 1, neverLaunched: 1 });
  });
});

describe('reconcile: Herdr state is evidence, not truth', () => {
  const one = (status, startedAt = ago(HOUR), claims = []) => run({
    tickets: [ticket(1, 'in-progress')],
    calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }, startedAt)],
    claims,
    agents: [pane('w1:p1', 'b-1', status)],
  });

  for (const status of ['idle', 'done']) {
    it(`Herdr ${status} never places a row as finished on its own`, () => {
      const snap = one(status);
      const r = rowOf(snap, 'c1');
      assert.deepEqual([r.lane, r.state, r.rule], ['stalled', 'stalled?', 'idle-after-grace']);
      assert.equal(snap.rows.filter((x) => x.lane === 'done').length, 0);
      assert.match(r.detail, new RegExp(`open call, pane ${status}, no claim`));
      assert.equal(r.crew, false);
    });
  }

  it('a working claim on a pane Herdr calls done says so in the stalled row', () => {
    const r = rowOf(one('done', ago(HOUR), [claim({ call: 'c1', agent: 'b-1', state: 'working', text: 'building' })]), 'c1');
    assert.deepEqual([r.lane, r.rule], ['stalled', 'idle-after-grace']);
    assert.equal(r.detail, 'claimed working, Herdr says done');
  });

  it('Herdr unknown is never read as idle, however old the start', () => {
    const snap = one('unknown', ago(5 * HOUR));
    const r = rowOf(snap, 'c1');
    assert.deepEqual([r.lane, r.state, r.rule, r.source], ['working', 'working', 'herdr-unknown', 'call-log']);
    assert.equal(snap.rows.filter((x) => x.lane === 'stalled').length, 0);
    assert.equal(r.facts.herdr.value, 'unknown');
  });

  it('a state Herdr does not name is read as unknown, not as idle', () => {
    const r = rowOf(one('napping'), 'c1');
    assert.deepEqual([r.lane, r.rule], ['working', 'herdr-unknown']);
    assert.equal(r.facts.herdr.value, 'unknown');
  });

  it('Herdr working and Herdr blocked count as evidence', () => {
    assert.deepEqual([rowOf(one('working'), 'c1').lane, rowOf(one('working'), 'c1').rule], ['working', 'herdr-working']);
    const snap = one('blocked');
    const r = rowOf(snap, 'c1');
    assert.deepEqual([r.lane, r.state, r.rule, r.source], ['blocked', 'blocked', 'herdr-blocked', 'herdr']);
    assert.equal(snap.crew.count, 1);
  });

  it('the grace period holds a fresh start out of stalled?, as two timestamps compared', () => {
    assert.ok(Number.isInteger(STALL_GRACE_MS) && STALL_GRACE_MS > 4000, 'a little above the four seconds seen');
    for (const status of ['idle', 'done']) {
      const fresh = rowOf(one(status, ago(STALL_GRACE_MS - 1)), 'c1');
      assert.deepEqual([fresh.lane, fresh.state, fresh.rule], ['working', 'working', 'within-grace'], status);
      const edge = rowOf(one(status, ago(STALL_GRACE_MS)), 'c1');
      assert.equal(edge.rule, 'within-grace', `${status} at exactly the grace length`);
      const late = rowOf(one(status, ago(STALL_GRACE_MS + 1)), 'c1');
      assert.deepEqual([late.lane, late.state, late.rule], ['stalled', 'stalled?', 'idle-after-grace'], status);
    }
    // A start stamped after "now" (two clocks) is fresh, not stalled.
    assert.equal(rowOf(one('idle', new Date(Date.parse(NOW) + 5000).toISOString()), 'c1').rule, 'within-grace');
    assert.equal(one('idle', ago(1000)).crew.count, 1, 'a fresh start is live crew');
  });

  it('the grace is counted from started, not from the time the call opened', () => {
    const s = start({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1', time: ago(HOUR) });
    const snap = run({ tickets: [ticket(1, 'in-progress')], calls: [[s, startedLine(s, ago(1000))]], agents: [pane('w1:p1', 'b-1', 'idle')] });
    assert.equal(rowOf(snap, 'c1').rule, 'within-grace');
  });

  it('a done claim never places an open call as finished: it is the reason, and the lane follows the call log and Herdr', () => {
    const said = (bound) => [claim({ call: bound ? 'c1' : null, agent: 'b-1', state: 'done', text: 'pushed' })];
    for (const bound of [true, false]) {
      // A turn that ended, past the grace: the call is still open, so the row is stalled?, not done.
      for (const status of ['idle', 'done']) {
        const snap = one(status, ago(HOUR), said(bound));
        const r = rowOf(snap, 'c1');
        assert.deepEqual([r.lane, r.state, r.rule, r.source], ['stalled', 'stalled?', 'idle-after-grace', 'herdr'], `${status} bound=${bound}`);
        assert.equal(r.detail, `claimed done${bound ? '' : ' (unbound claim)'}, Herdr says ${status}, call still open: pushed`);
        assert.equal(snap.rows.filter((x) => x.lane === 'done').length, 0);
        assert.equal(r.facts.claim.value, 'done');
        assert.deepEqual(r.facts.call, { value: 'started', source: 'call-log' });
      }
      // Inside the grace it is a fresh start like any other, and still live crew.
      const fresh = one('done', ago(1000), said(bound));
      assert.deepEqual([rowOf(fresh, 'c1').lane, rowOf(fresh, 'c1').rule, rowOf(fresh, 'c1').crew], ['working', 'within-grace', true]);
      assert.match(rowOf(fresh, 'c1').detail, /^claimed done.*call still open/);
      // Herdr unknown is never idle, with or without the claim.
      const dark = rowOf(one('unknown', ago(HOUR), said(bound)), 'c1');
      assert.deepEqual([dark.lane, dark.rule, dark.source], ['working', 'herdr-unknown', 'call-log']);
      assert.match(dark.detail, /^claimed done.*call still open/);
      // A pane still working is working.
      const busy = rowOf(one('working', ago(HOUR), said(bound)), 'c1');
      assert.deepEqual([busy.lane, busy.rule], ['working', 'herdr-working']);
      assert.equal(busy.detail, 'claimed done, Herdr says working');
    }
    // No rule lets a claim say the call finished.
    const src = readFileSync(join(REPO_ROOT, 'kit/scripts/reconcile.mjs'), 'utf8');
    assert.doesNotMatch(src, /lane: 'done'[^\n]*claim|claim-done/);
  });

  it('only a closed call reaches the done lane', () => {
    const snap = run({
      tickets: [ticket(1, 'in-progress'), ticket(2, 'in-progress')],
      calls: [
        launched({ id: 'open', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }),
        closed({ id: 'shut', ticket: path(2), pane: 'w1:p2', agent: 'b-2' }, 'DONE shipwright b-2: built', ago(60_000)),
      ],
      claims: [claim({ call: 'open', agent: 'b-1', state: 'done', text: 'pushed' })],
      agents: [pane('w1:p1', 'b-1', 'done')],
    });
    assert.deepEqual(snap.rows.filter((r) => r.lane === 'done').map((r) => [r.call, r.rule]), [['shut', 'call-closed']]);
  });

  it('a failed claim never places an open call: it is the reason, and the row is placed as for any open call', () => {
    const said = (bound) => [claim({ call: bound ? 'c1' : null, agent: 'b-1', state: 'failed', text: 'tests red' })];
    for (const bound of [true, false]) {
      const note = bound ? '' : ' (unbound claim)';
      for (const status of ['idle', 'done']) {
        const snap = one(status, ago(HOUR), said(bound));
        const r = rowOf(snap, 'c1');
        assert.deepEqual([r.lane, r.state, r.rule, r.source], ['stalled', 'stalled?', 'idle-after-grace', 'herdr'], `${status} bound=${bound}`);
        assert.equal(r.detail, `claimed failed${note}, Herdr says ${status}: tests red`);
        assert.equal(r.facts.claim.value, 'failed');
        // The row is a stalled row like any other, so it is counted beside the crew.
        assert.equal(snap.crew.beside.stalled, 1);
      }
      // The grace period holds a fresh start out of stalled?, whatever it claimed.
      const fresh = one('idle', ago(1000), said(bound));
      assert.deepEqual([rowOf(fresh, 'c1').lane, rowOf(fresh, 'c1').state, rowOf(fresh, 'c1').rule, rowOf(fresh, 'c1').crew], ['working', 'working', 'within-grace', true]);
      assert.match(rowOf(fresh, 'c1').detail, /^claimed failed/);
      // Herdr unknown is never read as idle, whatever it claimed.
      const dark = rowOf(one('unknown', ago(HOUR), said(bound)), 'c1');
      assert.deepEqual([dark.lane, dark.state, dark.rule, dark.source], ['working', 'working', 'herdr-unknown', 'call-log']);
      assert.match(dark.detail, /^claimed failed.*tests red$/);
      const busy = rowOf(one('working', ago(HOUR), said(bound)), 'c1');
      assert.deepEqual([busy.lane, busy.rule, busy.detail], ['working', 'herdr-working', 'claimed failed, Herdr says working']);
    }
  });

  it('only needs-decision and blocked claims place a row: any other claim leaves it where no claim would', () => {
    const placing = (r) => [r.lane, r.state, r.rule, r.source, r.blockedOn, r.crew];
    const cases = [['idle', ago(HOUR)], ['done', ago(HOUR)], ['unknown', ago(HOUR)], ['working', ago(HOUR)], ['blocked', ago(HOUR)], ['idle', ago(1000)], ['done', ago(1000)]];
    for (const [status, startedAt] of cases) {
      const bare = one(status, startedAt);
      for (const state of ['working', 'done', 'failed']) {
        for (const bound of [true, false]) {
          const snap = one(status, startedAt, [claim({ call: bound ? 'c1' : null, agent: 'b-1', state, text: 'a reason' })]);
          const label = `${state} claim, bound=${bound}, Herdr ${status}`;
          assert.deepEqual(placing(rowOf(snap, 'c1')), placing(rowOf(bare, 'c1')), label);
          assert.deepEqual(snap.crew, bare.crew, label);
          assert.equal(rowOf(snap, 'c1').facts.claim.value, state, label);
        }
      }
    }
    // Herdr not read at all: the same holds.
    const unread = (claims) => rowOf(reconcile({
      tickets: [ticket(1, 'in-progress')], calls: launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }), claims, agents: null, now: NOW, host: HOST,
    }), 'c1');
    for (const state of ['working', 'done', 'failed']) {
      assert.deepEqual(placing(unread([claim({ call: 'c1', agent: 'b-1', state, text: 'x' })])), placing(unread([])), state);
    }
    // No row of an open call ever takes its state from the claim's own word.
    const src = readFileSync(join(REPO_ROOT, 'kit/scripts/reconcile.mjs'), 'utf8');
    assert.doesNotMatch(src, /claim-failed|claim-done|claim-working|rule\('(?!needs-decision'|blocked')/);
  });

  it('uses the newest claim of the call', () => {
    const r = rowOf(one('done', ago(HOUR), [
      claim({ call: 'c1', agent: 'b-1', state: 'blocked', blockedOn: 'ticket 02', text: 'old', time: ago(30 * 60_000) }),
      claim({ call: 'c1', agent: 'b-1', state: 'needs-decision', text: 'new', time: ago(60_000) }),
    ]), 'c1');
    assert.deepEqual([r.lane, r.rule], ['waiting', 'claim-needs-decision']);
    assert.equal(r.detail, 'needs a decision: new');
  });
});

describe('reconcile: what the call log alone says', () => {
  it('a call whose pane is gone is lost, an open call with no started is never launched, and neither is crew', () => {
    const snap = run({
      tickets: [ticket(1, 'in-progress'), ticket(2, 'in-progress'), ticket(3, 'in-progress')],
      calls: [
        launched({ id: 'gone', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }),
        [start({ id: 'never', ticket: path(2), pane: 'w1:p2', agent: 'b-2' })],
        launched({ id: 'live', ticket: path(3), pane: 'w1:p3', agent: 'b-3' }),
      ],
      // The never-launched call's pane even shows working: the call log still outranks Herdr.
      claims: [claim({ call: 'gone', agent: 'b-1', state: 'working', text: 'still here, honest' })],
      agents: [pane('w1:p2', 'b-2', 'working'), pane('w1:p3', 'b-3', 'working')],
    });
    const gone = rowOf(snap, 'gone');
    assert.deepEqual([gone.lane, gone.state, gone.rule, gone.source, gone.detail], ['stalled', 'lost', 'call-pane-gone', 'call-log', 'open call, pane gone']);
    assert.deepEqual(gone.facts.call, { value: 'lost', source: 'call-log' });
    const never = rowOf(snap, 'never');
    assert.deepEqual([never.lane, never.state, never.rule, never.source, never.detail], ['stalled', 'never-launched', 'call-never-launched', 'call-log', 'assigned, never launched']);
    assert.deepEqual(never.facts.call, { value: 'never-launched', source: 'call-log' });
    assert.equal(snap.crew.count, 1);
    assert.deepEqual(snap.crew.beside, { stalled: 0, lost: 1, neverLaunched: 1 });
    assert.deepEqual([gone.crew, never.crew, rowOf(snap, 'live').crew], [false, false, true]);
  });

  it('a pane that now holds another agent is not the call\'s pane: the call is lost and the pane is off the log', () => {
    const snap = run({
      tickets: [ticket(1, 'in-progress')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })],
      agents: [pane('w1:p1', 'someone-else', 'working')],
    });
    assert.equal(rowOf(snap, 'c1').state, 'lost');
    assert.deepEqual(snap.offLog.map((p) => p.name), ['someone-else']);
  });

  it('carries the event time on each Herdr-sourced fact when provided', () => {
    const t1 = ago(5_000);
    const t2 = ago(2_000);
    const t3 = ago(1_000);
    const snap = reconcile({
      tickets: [ticket(1, 'in-progress'), ticket(2, 'in-progress')],
      calls: [
        ...launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }),
        ...launched({ id: 'c2', ticket: path(2), pane: 'w1:p2', agent: 'b-2' }),
      ],
      claims: [],
      agents: [
        { ...pane('w1:p1', 'b-1', 'working'), time: t1 },
        { ...pane('w1:p9', 'stray', 'idle'), time: t2 },
      ],
      eventTimes: { 'w1:p2': t3 },
      now: NOW,
      host: HOST,
    });
    assert.deepEqual(rowOf(snap, 'c1').facts.herdr, { value: 'working', source: 'herdr', time: t1 });
    assert.deepEqual(rowOf(snap, 'c2').facts.herdr, { value: 'gone', source: 'herdr', time: t3 });
    assert.deepEqual(snap.offLog, [{ pane: 'w1:p9', name: 'stray', state: 'idle', source: 'herdr', time: t2 }]);
  });

  it('takes a call\'s own time before its pane\'s, and never another machine\'s pane time', () => {
    const own = ago(1_000);
    const snap = reconcile({
      tickets: [],
      calls: [
        ...launched({ id: 'old', ticket: path(1), pane: 'w1:p1', agent: 'was' }),
        ...launched({ id: 'new', ticket: path(2), pane: 'w1:p1', agent: 'is' }),
        ...launched({ id: 'far', ticket: path(3), pane: 'w1:p1', agent: 'is', machine: 'box-a' }),
      ],
      agents: [pane('w1:p1', 'is', 'working')],
      machines: { 'box-a': [pane('w1:p1', 'is', 'idle')] },
      eventTimes: { 'w1:p1': ago(9_000), old: own },
      now: NOW,
      host: HOST,
    });
    assert.deepEqual(['old', 'new', 'far'].map((id) => rowOf(snap, id).facts.herdr.time), [own, ago(9_000), undefined]);
  });

  it('when Herdr could not be read (no agent list), no call is called lost', () => {
    const snap = reconcile({
      tickets: [ticket(1, 'in-progress')],
      calls: launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }),
      claims: [], agents: null, now: NOW, host: HOST,
    });
    const r = rowOf(snap, 'c1');
    assert.deepEqual([r.lane, r.rule, r.state], ['working', 'herdr-unknown', 'working']);
    assert.equal(r.facts.herdr, null);
    assert.deepEqual(snap.offLog, []);
  });

  it('a closed call is not an open one: its ticket can queue again, and its row is done', () => {
    const snap = run({
      tickets: [ticket(1, 'ready-for-agent')],
      calls: [closed({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }, 'DONE shipwright b-1: built', ago(60_000), { tokens: 1200, costUsd: null, quotaPct: 3 })],
      agents: [pane('w1:p1', 'b-1', 'done')],
    });
    assert.deepEqual(snap.rows.map((r) => [r.lane, r.kind]), [['queued', 'ticket'], ['done', 'call']]);
    assert.deepEqual(rowOf(snap, 'c1').cost, { tokens: 1200, costUsd: null, quotaPct: 3 });
    assert.equal(snap.crew.count, 0);
    // Its pane is still up but no open call names it.
    assert.deepEqual(snap.offLog.map((p) => p.pane), ['w1:p1']);
  });

  it('the done lane is recent only: old results drop out, and the lane is capped', () => {
    const calls = [];
    for (let i = 0; i < RECENT_DONE_MAX + 3; i += 1) {
      calls.push(closed({ id: `n${i}`, ticket: path(20 + i) }, `DONE shipwright x: ${i}`, ago((i + 1) * 60_000)));
    }
    calls.push(closed({ id: 'old', ticket: path(90) }, 'DONE shipwright x: old', ago(RECENT_DONE_MS + 60_000)));
    calls.push([parseLine(buildLine({ id: 'ref', time: ago(1000), caller: 'helmsman', callee: 'shipwright', ticket: path(91), depth: 0, result: 'refused: pane cap' }))]);
    calls.push(closed({ id: 'bad', ticket: path(92) }, 'failed: herdr run step', ago(500)));
    const done = run({ calls }).rows.filter((r) => r.lane === 'done');
    assert.equal(done.length, RECENT_DONE_MAX);
    assert.deepEqual(done.slice(0, 3).map((r) => [r.call, r.state]), [['bad', 'failed'], ['n0', 'done'], ['n1', 'done']]);
    assert.ok(!done.some((r) => r.call === 'old' || r.call === 'ref'));
  });

  it('an open row carries null cost fields, one level down', () => {
    const snap = run({ tickets: [ticket(1, 'in-progress')], calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })], agents: [pane('w1:p1', 'b-1', 'working')] });
    assert.deepEqual(rowOf(snap, 'c1').cost, { tokens: null, costUsd: null, quotaPct: null });
  });

  it('joins a call to its ticket by path, so the same number in two plans stays apart', () => {
    const other = 'docs/plans/other/issues/01-thing.md';
    const snap = run({
      tickets: [ticket(1, 'needs-info'), { path: other, status: 'in-progress' }],
      calls: [launched({ id: 'c1', ticket: other, pane: 'w1:p1', agent: 'b-1' })],
      agents: [pane('w1:p1', 'b-1', 'working')],
    });
    assert.deepEqual([rowOf(snap, 'c1').lane, rowOf(snap, 'c1').ticket], ['working', other]);
    assert.equal(ticketRow(snap, path(1)).lane, 'waiting');
  });

  it('a legacy call logged by bare number joins its ticket when one ticket has that number, and none when several do', () => {
    const one = run({
      tickets: [ticket(7, 'needs-info')],
      calls: [launched({ id: 'c1', ticket: '7', pane: 'w1:p1', agent: 'b-1' })],
      agents: [pane('w1:p1', 'b-1', 'working')],
    });
    assert.deepEqual([rowOf(one, 'c1').lane, rowOf(one, 'c1').ticket], ['waiting', path(7)]);
    const two = run({
      tickets: [ticket(7, 'needs-info'), { path: 'docs/plans/other/issues/07-x.md', status: 'ready-for-agent' }],
      calls: [launched({ id: 'c1', ticket: '7', pane: 'w1:p1', agent: 'b-1' })],
      agents: [pane('w1:p1', 'b-1', 'working')],
    });
    const r = rowOf(two, 'c1');
    assert.deepEqual([r.lane, r.ticket, r.facts.ticket.value], ['working', '7', null]);
    // Neither ticket is claimed by the ambiguous call, so both show from their own status.
    assert.equal(ticketRow(two, path(7)).lane, 'waiting');
    assert.equal(ticketRow(two, 'docs/plans/other/issues/07-x.md').lane, 'queued');
  });
});

describe('reconcile: claims are bound to their call', () => {
  it('a claim from an earlier call is ignored', () => {
    const snap = run({
      tickets: [ticket(1, 'in-progress')],
      calls: [
        closed({ id: 'old', ticket: path(1), pane: 'w1:p0', agent: 'b-1' }, 'DONE shipwright b-1: first go', ago(2 * HOUR)),
        launched({ id: 'new', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }),
      ],
      claims: [claim({ call: 'old', agent: 'b-1', state: 'needs-decision', text: 'stale question', time: ago(3 * HOUR) })],
      agents: [pane('w1:p1', 'b-1', 'working')],
    });
    const r = rowOf(snap, 'new');
    assert.deepEqual([r.lane, r.rule], ['working', 'herdr-working']);
    assert.deepEqual(r.facts.claim, startClaim(ago(HOUR)));
    assert.equal(snap.rows.filter((x) => x.lane === 'waiting').length, 0);
  });

  it('an unbound claim ranks below Herdr evidence', () => {
    const fixture = (status) => run({
      tickets: [ticket(1, 'in-progress')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })],
      claims: [claim({ call: null, agent: 'b-1', state: 'needs-decision', text: 'which shape?' })],
      agents: [pane('w1:p1', 'b-1', status)],
    });
    // Herdr has evidence: it places the row, and the unbound claim is only recorded.
    const busy = rowOf(fixture('working'), 'c1');
    assert.deepEqual([busy.lane, busy.rule, busy.source], ['working', 'herdr-working', 'herdr']);
    assert.equal(busy.facts.claim.bound, false);
    assert.equal(rowOf(fixture('blocked'), 'c1').rule, 'herdr-blocked');
    // Herdr has none (done says only that a turn ended): the unbound claim gives the reason.
    const quiet = rowOf(fixture('done'), 'c1');
    assert.deepEqual([quiet.lane, quiet.rule, quiet.source], ['waiting', 'unbound-claim-needs-decision', 'claim']);
    assert.match(quiet.detail, /unbound/);
    // The same claim bound to the call outranks Herdr.
    const bound = run({
      tickets: [ticket(1, 'in-progress')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })],
      claims: [claim({ call: 'c1', agent: 'b-1', state: 'needs-decision', text: 'which shape?' })],
      agents: [pane('w1:p1', 'b-1', 'working')],
    });
    assert.deepEqual([rowOf(bound, 'c1').lane, rowOf(bound, 'c1').rule], ['waiting', 'claim-needs-decision']);
  });

  it('an unbound claim is read only for the agent that wrote it, and only if written since the call opened', () => {
    const base = {
      tickets: [ticket(1, 'in-progress')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1', time: ago(HOUR) })],
      agents: [pane('w1:p1', 'b-1', 'done')],
    };
    const before = run({ ...base, claims: [claim({ call: null, agent: 'b-1', state: 'needs-decision', text: 'old', time: ago(2 * HOUR) })] });
    assert.equal(rowOf(before, 'c1').rule, 'idle-after-grace');
    const other = run({ ...base, claims: [claim({ call: null, agent: 'b-9', state: 'needs-decision', text: 'not mine' })] });
    assert.equal(rowOf(other, 'c1').rule, 'idle-after-grace');
    const nameless = run({ ...base, claims: [claim({ call: null, agent: null, state: 'needs-decision', text: 'who?' })] });
    assert.equal(rowOf(nameless, 'c1').rule, 'idle-after-grace');
  });
});

describe('reconcile: panes off the log', () => {
  it('lists panes no open call names, from Herdr alone, and counts them nowhere else', () => {
    const snap = run({
      tickets: [ticket(1, 'in-progress')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })],
      agents: [pane('w1:p1', 'b-1', 'working'), pane('w1:p8', 'by-hand', 'working'), { agent_status: 'blocked', pane_id: 'w1:p9' }],
    });
    assert.deepEqual(snap.offLog, [
      { pane: 'w1:p8', name: 'by-hand', state: 'working', source: 'herdr' },
      { pane: 'w1:p9', name: null, state: 'blocked', source: 'herdr' },
    ]);
    assert.equal(snap.rows.length, 1);
    assert.equal(snap.crew.count, 1);
    assert.deepEqual(snap.blockedOn, []);
    assert.ok(!snap.rows.some((r) => r.pane === 'w1:p8' || r.pane === 'w1:p9'));
  });

  it('the pane of a never-launched call is named by its call, so it is not off the log', () => {
    const snap = run({
      tickets: [ticket(1, 'in-progress')],
      calls: [[start({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })]],
      agents: [pane('w1:p1', 'b-1', 'unknown')],
    });
    assert.deepEqual(snap.offLog, []);
  });
});

describe('reconcile: the bottleneck counts', () => {
  it('blocked rows carry a count per blocked-on target, the largest first', () => {
    const mk = (id, n, target) => ({
      call: launched({ id, ticket: path(n), pane: `w1:p${n}`, agent: `b-${n}` }),
      claim: claim({ call: id, agent: `b-${n}`, state: 'blocked', blockedOn: target, text: 'waiting' }),
      agent: pane(`w1:p${n}`, `b-${n}`, 'done'),
    });
    const parts = [mk('a', 1, 'navigator'), mk('b', 2, 'ticket 06'), mk('c', 3, 'ticket 06'), mk('d', 4, 'ticket 06')];
    const snap = run({
      tickets: [1, 2, 3, 4].map((n) => ticket(n, 'in-progress')),
      calls: parts.map((p) => p.call),
      claims: parts.map((p) => p.claim),
      agents: parts.map((p) => p.agent),
    });
    assert.deepEqual(snap.blockedOn, [{ target: 'ticket 06', count: 3 }, { target: 'navigator', count: 1 }]);
    assert.deepEqual(snap.rows.filter((r) => r.lane === 'blocked').map((r) => r.blockedOn), ['navigator', 'ticket 06', 'ticket 06', 'ticket 06']);
    assert.equal(snap.crew.blocked, 4);
    assert.equal(rowOf(snap, 'b').detail, 'blocked on ticket 06: waiting');
  });

  it('a pane Herdr calls blocked counts under its own target', () => {
    const snap = run({
      tickets: [ticket(1, 'in-progress')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })],
      agents: [pane('w1:p1', 'b-1', 'blocked')],
    });
    assert.deepEqual(snap.blockedOn, [{ target: 'a prompt in its pane', count: 1 }]);
  });
});

describe('reconcile: an empty log', () => {
  it('with no agents returns a valid snapshot with queued and waiting rows from tickets alone', () => {
    const snap = run({
      tickets: [ticket(1, 'ready-for-agent'), ticket(2, 'needs-info'), ticket(3, 'ready-for-human'), ticket(4, 'done'), ticket(5, 'wontfix'), ticket(6, 'needs-triage')],
    });
    assert.deepEqual(snap.rows.map((r) => [r.lane, r.ticket, r.kind, r.source, r.call]), [
      ['waiting', path(2), 'ticket', 'ticket', null],
      ['waiting', path(3), 'ticket', 'ticket', null],
      ['queued', path(1), 'ticket', 'ticket', null],
    ]);
    assert.deepEqual(snap.crew, { count: 0, waiting: 0, blocked: 0, working: 0, beside: { stalled: 0, lost: 0, neverLaunched: 0 } });
    assert.deepEqual(snap.blockedOn, []);
    assert.deepEqual(snap.offLog, []);
    assert.equal(snap.host, HOST);
    assert.equal(snap.madeAt, NOW);
  });

  it('with nothing at all still returns a valid snapshot', () => {
    const snap = reconcile({ tickets: [], calls: [], claims: [], agents: [], now: NOW, host: HOST });
    assert.deepEqual(snap.rows, []);
    assert.equal(snap.crew.count, 0);
    assert.deepEqual(snap.lanes, LANES);
  });

  it('refuses a missing host stamp or time, since every snapshot must carry both', () => {
    assert.throws(() => reconcile({ tickets: [], calls: [], claims: [], agents: [], now: NOW }), /host/);
    assert.throws(() => reconcile({ tickets: [], calls: [], claims: [], agents: [], host: HOST }), /time/);
    assert.throws(() => reconcile({ tickets: [], calls: [], claims: [], agents: [], host: HOST, now: 'not a time' }), /time/);
  });
});

describe('reconcile: the kit ships it', () => {
  it('a scratch install lands the reconciler beside the modules it imports', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      for (const f of ['scripts/reconcile.mjs', 'scripts/call-log.mjs', 'scripts/claims.mjs']) {
        assert.ok(existsSync(join(repo.dir, f)), `installed: ${f}`);
      }
    } finally { repo.cleanup(); }
  });
});

describe('reconcile: the start claim of a builder', () => {
  const board = ({ status = 'working', claims = [], ...opts } = {}) => rowOf(run({
    calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1', ...opts })],
    claims,
    agents: [pane('w1:p1', 'b-1', status)],
  }), 'c1');

  it('a started shipwright with no claim of its own has one from the call log', () => {
    const r = board();
    assert.deepEqual(r.facts.claim, startClaim(ago(HOUR)));
    assert.equal(r.detail, 'working: started by dispatch');
  });

  it('an idle or done pane never reads as claimed working', () => {
    for (const status of ['idle', 'done']) {
      const r = board({ status });
      assert.deepEqual([r.state, r.detail], ['stalled?', `open call, pane ${status}, no claim since the start`]);
    }
  });

  it('inside the grace period an idle or done pane says there is no claim since the start', () => {
    for (const status of ['idle', 'done']) {
      const r = rowOf(run({
        calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' }, ago(2000))],
        agents: [pane('w1:p1', 'b-1', status)],
      }), 'c1');
      assert.deepEqual([r.lane, r.state, r.rule], ['working', 'working', 'within-grace']);
      assert.equal(r.detail, `Herdr says ${status}, launched 2s ago, inside the 6s grace period, no claim since the start`);
    }
  });

  it('a claim the agent wrote, bound or unbound, is read before the start claim', () => {
    for (const call of ['c1', null]) {
      const r = board({ status: 'idle', claims: [claim({ call, agent: 'b-1', state: 'working', text: 'on the parser' })] });
      assert.deepEqual([r.facts.claim.source, r.facts.claim.bound, r.facts.claim.text], ['claim', call !== null, 'on the parser']);
      assert.match(r.detail, /^claimed working/);
    }
  });

  it('a started shipwright on another machine has a start claim and still says claims there were not read', () => {
    const startedAt = ago(HOUR);
    const remote = (status, machines = { box: [pane('w1:p1', 'b-1', status)] }, at = startedAt) => rowOf(run({
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1', machine: 'box' }, at)],
      machines,
    }), 'c1');

    const working = remote('working');
    assert.deepEqual(working.facts.claim, startClaim(startedAt));
    assert.equal(working.detail, 'working: started by dispatch; claims on box not read');

    const blocked = remote('blocked');
    assert.deepEqual(blocked.facts.claim, startClaim(startedAt));
    assert.equal(blocked.detail, 'Herdr says blocked: a prompt in its pane; claims on box not read');

    const unknown = remote('unknown');
    assert.deepEqual(unknown.facts.claim, startClaim(startedAt));
    assert.equal(unknown.detail, 'launched; Herdr state unknown, which is never read as idle: started by dispatch; claims on box not read');

    const unreadHerdr = remote('working', { box: null });
    assert.deepEqual(unreadHerdr.facts.claim, startClaim(startedAt));
    assert.equal(unreadHerdr.detail, 'launched; Herdr state on box not read: started by dispatch; claims on box not read');

    for (const status of ['idle', 'done']) {
      const stale = remote(status);
      assert.deepEqual(stale.facts.claim, startClaim(startedAt));
      assert.equal(stale.detail, `open call, pane ${status}; claims on box not read`);

      const fresh = remote(status, { box: [pane('w1:p1', 'b-1', status)] }, ago(2000));
      assert.deepEqual(fresh.facts.claim, startClaim(ago(2000)));
      assert.deepEqual([fresh.lane, fresh.state, fresh.rule], ['working', 'working', 'within-grace']);
      assert.equal(fresh.detail, `Herdr says ${status}, launched 2s ago, inside the 6s grace period; claims on box not read`);
    }
  });

  it('a remote shipwright on a waiting ticket has a start claim and keeps the ticket detail', () => {
    const startedAt = ago(HOUR);
    const r = rowOf(run({
      tickets: [ticket(1, 'needs-info')],
      calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1', machine: 'box' }, startedAt)],
      machines: { box: [pane('w1:p1', 'b-1', 'working')] },
    }), 'c1');
    assert.deepEqual(r.facts.claim, startClaim(startedAt));
    assert.equal(r.detail, 'ticket is needs-info');
  });

  it('guard: an agent-written claim for a remote shipwright is read before the start claim and omits the unread notice', () => {
    for (const call of ['c1', null]) {
      const r = rowOf(run({
        calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1', machine: 'box' })],
        claims: [claim({ call, agent: 'b-1', state: 'working', text: 'on the parser' })],
        machines: { box: [pane('w1:p1', 'b-1', 'idle')] },
      }), 'c1');
      assert.deepEqual([r.facts.claim.source, r.facts.claim.bound, r.facts.claim.text], ['claim', call !== null, 'on the parser']);
      assert.doesNotMatch(r.detail, /claims on box not read/);
    }
  });

  it('another role and a start never launched get none, locally or on another machine', () => {
    for (const callee of ['sniper', 'doctor', 'cook', 'musician']) {
      assert.equal(board({ callee }).facts.claim, null, callee);
      const remoteOther = rowOf(run({
        calls: [launched({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1', callee, machine: 'box' })],
        machines: { box: [pane('w1:p1', 'b-1', 'working')] },
      }), 'c1');
      assert.equal(remoteOther.facts.claim, null, `remote ${callee}`);
      assert.match(remoteOther.detail, /claims on box not read/);
    }
    const unlaunched = rowOf(run({ calls: [start({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1' })] }), 'c1');
    assert.equal(unlaunched.facts.claim, null);
    const remoteUnlaunched = rowOf(run({ calls: [start({ id: 'c1', ticket: path(1), pane: 'w1:p1', agent: 'b-1', machine: 'box' })] }), 'c1');
    assert.equal(remoteUnlaunched.facts.claim, null);
  });
});
