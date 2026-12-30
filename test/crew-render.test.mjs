// crew-visibility 07: the terminal table, rendered from a snapshot and from nothing else.
// Pure: snapshots in (made by the real reconciler from fixture facts), text out.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildLine, parseLine, startedLine, resultLine } from '../kit/scripts/call-log.mjs';
import { buildClaim, parseClaim } from '../kit/scripts/claims.mjs';
import { reconcile, LANES } from '../kit/scripts/reconcile.mjs';
import { renderTable, LANE_TITLES } from '../kit/scripts/crew-render.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

const NOW = '2026-12-19T12:00:00.000Z';
const HOST = 'host-a';
const HOUR = 60 * 60 * 1000;
const ago = (ms) => new Date(Date.parse(NOW) - ms).toISOString();
const path = (n) => `docs/plans/crew/issues/${String(n).padStart(2, '0')}-thing.md`;

// Sample agent names from older crews.
const NICKNAMES = ['Nami', 'Usopp', 'Zoro', 'Sanji', 'Chopper', 'Robin', 'Franky', 'Brook', 'Jinbe'];
const ADAPTERS_DIR = join(REPO_ROOT, 'kit/adapters');
const HARNESSES = readdirSync(ADAPTERS_DIR).flatMap((d) => {
  const a = JSON.parse(readFileSync(join(ADAPTERS_DIR, d, 'adapter.json'), 'utf8'));
  return [a.harness, a.name].filter(Boolean);
});

// Call lines as dispatch writes them: the agent names carry character names, the lines carry
// kit harness names, so the table has something to leak if it reads those fields.
function start({ id, ticket, callee = 'shipwright', pane, agent, harness = HARNESSES[0], model = 'model-x' }) {
  return parseLine(buildLine({ id, time: ago(HOUR), caller: 'helmsman', callee, ticket, depth: 0, pane, agent, name: agent, harness, model, rung: 'standard', host: HOST }));
}
const launched = (o) => { const s = start(o); return [s, startedLine(s, ago(HOUR))]; };
const herdrPane = (pane_id, name, agent_status) => ({ agent: HARNESSES[0], agent_status, cwd: '/x', name, pane_id, tab_id: 'w1:t1', workspace_id: 'w1' });
const claim = (c) => parseClaim(buildClaim({ time: ago(60_000), ...c }));

function everyLane() {
  const nick = (i) => `cook07-${NICKNAMES[i % NICKNAMES.length].toLowerCase()}-a`;
  const calls = [
    launched({ id: 'c2', ticket: path(2), pane: 'w1:p2', agent: nick(0) }),
    launched({ id: 'c3', ticket: path(3), pane: 'w1:p3', agent: nick(1), callee: 'sniper' }),
    launched({ id: 'c4', ticket: path(4), pane: 'w1:p4', agent: nick(2), callee: 'swordsman', harness: HARNESSES[HARNESSES.length - 1] }),
    launched({ id: 'c7', ticket: path(7), pane: 'w1:p7', agent: nick(3) }),
  ].flat();
  const s6 = start({ id: 'c6', ticket: path(6), pane: 'w1:p6', agent: nick(4) });
  // A done line names its agent, as every real one does: the table must drop the name.
  calls.push(s6, startedLine(s6, ago(HOUR)), resultLine(s6, `DONE shipwright ${nick(4)}: built`, ago(10 * 60_000)));
  const s8 = start({ id: 'c8', ticket: path(8), pane: 'w1:p8', agent: nick(6), callee: 'helmsman' });
  calls.push(s8, startedLine(s8, ago(HOUR)), resultLine(s8, `NEEDS helmsman ${nick(6)}: which wave next?`, ago(5 * 60_000)));
  return reconcile({
    tickets: [
      { path: path(1), status: 'ready-for-human' }, { path: path(2), status: 'in-progress' }, { path: path(3), status: 'in-progress' },
      { path: path(4), status: 'in-progress' }, { path: path(5), status: 'ready-for-agent' }, { path: path(6), status: 'done' },
      { path: path(7), status: 'in-progress' },
    ],
    calls,
    claims: [claim({ call: 'c3', agent: nick(1), state: 'blocked', blockedOn: 'ticket 06', text: 'needs the fixture' })],
    agents: [
      herdrPane('w1:p2', nick(0), 'working'), herdrPane('w1:p3', nick(1), 'done'), herdrPane('w1:p4', nick(2), 'idle'),
      herdrPane('w1:p7', nick(3), 'working'), herdrPane('w1:p9', nick(5), 'working'),
    ],
    now: NOW,
    host: HOST,
  });
}
// The `<role> <name>:` of a done line, which the table drops.
const DONE_LINE_NAME = /^(DONE|NEEDS) \S+ \S+:/;
const withTrend = (snap, previous) => ({ ...snap, trend: { previous, direction: previous === null ? 'new' : snap.crew.count > previous ? 'rising' : snap.crew.count < previous ? 'falling' : 'flat' } });

describe('crew-render: the table', () => {
  it('renders the same snapshot twice to the same table', () => {
    const snap = withTrend(everyLane(), 1);
    const copy = JSON.parse(JSON.stringify(snap));
    assert.equal(renderTable(snap), renderTable(snap));
    assert.equal(renderTable(copy), renderTable(snap));
  });

  it('shows every lane, in lane order, each lane once', () => {
    const text = renderTable(withTrend(everyLane(), 1));
    const at = LANES.map((lane) => text.indexOf(`\n${LANE_TITLES[lane]}`));
    for (const [i, pos] of at.entries()) assert.notEqual(pos, -1, `lane ${LANES[i]} missing`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, 'lanes out of order');
    for (const lane of LANES) assert.equal(text.split(`\n${LANE_TITLES[lane]}`).length, 2, `lane ${lane} shown more than once`);
  });

  it('shows each row as state · source · detail, under its own lane', () => {
    const snap = everyLane();
    const text = renderTable(withTrend(snap, null));
    for (const row of snap.rows) {
      const line = `${row.state} · ${row.source} · ${row.detail.replace(DONE_LINE_NAME, '$1:')}`;
      assert.ok(text.includes(line), `missing row: ${line}`);
      const lanePos = text.indexOf(`\n${LANE_TITLES[row.lane]}`);
      const nextLanes = LANES.slice(LANES.indexOf(row.lane) + 1).map((l) => text.indexOf(`\n${LANE_TITLES[l]}`));
      const rowPos = text.indexOf(line);
      assert.ok(rowPos > lanePos, `${line} above its lane`);
      for (const n of nextLanes) assert.ok(rowPos < n, `${line} below a later lane`);
    }
  });

  it('shows a done or needs line by its role, without the agent name it carries', () => {
    const snap = everyLane();
    const text = renderTable(withTrend(snap, null));
    assert.match(text, /shipwright crew\/06-thing +done · call-log · DONE: built/);
    assert.match(text, /helmsman crew\/08-thing +needs-answer · call-log · NEEDS: which wave next\?/);
    // The snapshot itself keeps the whole line: only the view drops the name.
    assert.ok(snap.rows.some((r) => /^DONE shipwright \S+: built$/.test(r.detail)));
  });

  it('shows the crew count and its trend above the lanes', () => {
    const snap = everyLane();
    assert.ok(snap.crew.count > 1, 'fixture should have a crew');
    const firstLane = (t) => t.indexOf(`\n${LANE_TITLES[LANES[0]]}`);
    const cases = [
      [snap.crew.count - 1, /crew \d+ · rising from \d+/],
      [snap.crew.count + 1, /crew \d+ · falling from \d+/],
      [snap.crew.count, /crew \d+ · flat/],
      [null, /crew \d+ · no earlier count/],
    ];
    for (const [previous, shape] of cases) {
      const text = renderTable(withTrend(snap, previous));
      const m = text.match(shape);
      assert.ok(m, `${previous}: ${text.split('\n').slice(0, 3).join(' / ')}`);
      assert.ok(m.index < firstLane(text), 'crew line must sit above the lanes');
      assert.ok(m[0].startsWith(`crew ${snap.crew.count} `));
    }
  });

  it('shows the host stamp and the time made', () => {
    const text = renderTable(withTrend(everyLane(), null));
    const head = text.split('\n').slice(0, 2).join('\n');
    assert.ok(head.includes(HOST));
    assert.ok(head.includes(NOW));
  });

  it('shows the blocked-on counts and the off-the-log section apart from the crew', () => {
    const text = renderTable(withTrend(everyLane(), null));
    assert.match(text, /on ticket 06: 1/);
    assert.match(text, /\nOff the log/);
    assert.match(text, /w1:p9 +working · herdr/);
    assert.ok(text.indexOf('\nOff the log') > text.indexOf(`\n${LANE_TITLES.done}`), 'off the log sits below the lanes');
  });

  it('uses role titles and names no character and no harness from the kit', () => {
    assert.ok(NICKNAMES.length >= 5 && HARNESSES.length >= 2, 'the kit lists should not be empty');
    const snap = everyLane();
    const text = renderTable(withTrend(snap, 2));
    for (const role of ['shipwright', 'sniper', 'swordsman']) assert.match(text, new RegExp(`\\b${role}\\b`));
    for (const word of [...NICKNAMES, ...HARNESSES]) {
      assert.doesNotMatch(text, new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), `the table names ${word}`);
    }
    assert.doesNotMatch(text, /model-x/);
  });

  it('keeps cost off the main view', () => {
    const snap = everyLane();
    for (const r of snap.rows) r.cost = { tokens: 123456, costUsd: 7.89, quotaPct: 42 };
    const text = renderTable(withTrend(snap, null));
    assert.doesNotMatch(text, /123456|7\.89|\$|quota|tokens/i);
  });

  it('renders an empty crew and an empty log', () => {
    const snap = reconcile({ tickets: [], calls: [], claims: [], agents: [], now: NOW, host: HOST });
    const text = renderTable(withTrend(snap, null));
    assert.match(text, /crew 0 · no earlier count/);
    for (const lane of LANES) assert.ok(text.includes(`\n${LANE_TITLES[lane]}`), lane);
    assert.match(text, /none/);
  });

  it('says when Herdr was not read', () => {
    const snap = reconcile({ tickets: [{ path: path(5), status: 'ready-for-agent' }], calls: [], claims: [], agents: null, now: NOW, host: HOST });
    const text = renderTable({ ...withTrend(snap, null), herdr: { read: false } });
    assert.match(text.split('\n')[0], /Herdr not read/);
    assert.doesNotMatch(renderTable({ ...withTrend(snap, null), herdr: { read: true } }).split('\n')[0], /Herdr not read/);
  });

  it('shows a dropped subscription on the header with the age of the last state, keeping the rows', () => {
    const snap = withTrend(everyLane(), 1);
    const droppedAt = new Date(Date.parse(NOW) + 45_000).toISOString();
    const text = renderTable(snap, { live: { dropped: true, at: droppedAt } });
    const head = text.split('\n')[0];
    assert.match(head, /subscription dropped/i);
    assert.match(head, /45s/);
    // The last state's rows remain on screen unchanged.
    assert.match(text, /Working \(2\)/);
    assert.match(text, /Blocked \(1\)/);

    const laterAt = new Date(Date.parse(NOW) + 3 * 60_000 + 5_000).toISOString();
    const laterHead = renderTable(snap, { live: { dropped: true, at: laterAt } }).split('\n')[0];
    assert.match(laterHead, /subscription dropped/i);
    assert.match(laterHead, /3m/);

    // When a newer snapshot arrives after disconnect, `live.since` preserves the last Herdr observation age.
    const newerSnap = { ...snap, madeAt: new Date(Date.parse(NOW) + 50_000).toISOString() };
    const afterRedraw = renderTable(newerSnap, { live: { dropped: true, since: NOW, at: new Date(Date.parse(NOW) + 60_000).toISOString() } }).split('\n')[0];
    assert.match(afterRedraw, /subscription dropped/i);
    assert.match(afterRedraw, /1m 0s old/);

    // Any other trouble is named the same way; no trouble says nothing.
    const at = new Date(Date.parse(NOW) + 5_000).toISOString();
    assert.match(renderTable(snap, { live: { dropped: false, warning: 'Herdr did not answer', since: NOW, at } }).split('\n')[0], / · Herdr did not answer \(last state 5s old\)$/);
    assert.equal(renderTable(snap, { live: { dropped: false, warning: null, since: NOW, at } }), renderTable(snap));
  });
});
