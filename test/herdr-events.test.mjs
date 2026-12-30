// crew-visibility 14: the feed that owns what the live board knows from Herdr, and the live board
// driven through it against a stand-in socket.
//
// The stand-in keeps Herdr's own rules (herdr.dev/docs/socket-api "Event subscriptions" and
// `herdr api schema --json`, protocol 22): one request per connection, a subscription naming a
// missing pane is refused whole, events go only to acknowledged subscriptions that asked for them,
// and none is replayed. A read's reply is fixed when it is asked for, and a test may hold any
// reply and let it go, or close it, in the order it likes. No real Herdr is asked here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildLine, parseLine, parseLog, resultLine, startedLine } from '../kit/scripts/call-log.mjs';
import { runLive } from '../kit/scripts/crew-board.mjs';
import { BASE_SUBSCRIPTIONS, createPaneFacts, herdrSocketPath, parseEventMessage, planSubscriptions, plansEqual, subscribeRequest } from '../kit/scripts/herdr-events.mjs';
import { reconcile } from '../kit/scripts/reconcile.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

const BOARD = join(REPO_ROOT, 'kit/scripts/crew-board.mjs');
const LIMIT = { timeout: 20_000 };
const START = Date.parse('2026-12-21T12:00:00.000Z');
const iso = (seconds) => new Date(START + seconds * 1000).toISOString();
const ticketOf = (n) => `docs/plans/feat/issues/${String(n).padStart(2, '0')}-thing.md`;

// ---- records, with every field the schema requires ----

const paneInfo = (pane_id, agent_status = 'unknown', extra = {}) => ({
  pane_id, terminal_id: `term-${pane_id}`, workspace_id: 'w1', tab_id: 'w1:t1', focused: false, agent_status, revision: 1, ...extra,
});
const agentInfo = (pane_id, name, agent_status, extra = {}) => ({ ...paneInfo(pane_id, agent_status), name, agent: 'stub-cli', ...extra });
const statusEvent = (pane_id, agent_status, agent = 'stub-cli') => ({ event: 'pane.agent_status_changed', data: { pane_id, workspace_id: 'w1', agent_status, agent } });
const paneEvent = (kind, pane_id) => ({ event: kind, data: { type: kind, pane_id, workspace_id: 'w1' } });
const updatedEvent = (pane) => ({ event: 'pane_updated', data: { type: 'pane_updated', pane } });
const createdEvent = (pane_id) => ({ event: 'pane_created', data: { type: 'pane_created', pane: paneInfo(pane_id, 'unknown', { label: 'shipwright · 07' }) } });

/** The log lines of call `c<n>` for ticket n in pane `w1:p<n>`, its agent `a-<n>`. */
function call(n, { pane = `w1:p${n}`, agent = `a-${n}`, id = `c${n}`, machine = null, started = '2026-12-21T11:00:00.000Z', result = null } = {}) {
  const line = parseLine(buildLine({ id, time: started, caller: 'helmsman', callee: 'shipwright', ticket: ticketOf(n), depth: 0, pane, agent, name: agent, harness: 'stub', model: 'm1', rung: 'standard', host: 'h', machine }));
  return [line, startedLine(line, started), ...(result ? [resultLine(line, result, started)] : [])].map((l) => buildLine(l));
}
const log = (...calls) => parseLog(calls.flat().join('\n'));

/** `until(pred)` over a set of wake-ups. It gives up after a while, so a failing test still reaches its cleanup. */
const waitOn = (wakers) => (pred) => new Promise((resolve, reject) => {
  const { stack } = new Error('waited in vain');
  const timer = setTimeout(() => { wakers.delete(look); reject(new Error(`waited in vain for ${pred}\n${stack}`)); }, 5_000);
  const look = () => {
    let hit;
    try { hit = pred(); } catch { hit = false; }
    if (hit) { clearTimeout(timer); wakers.delete(look); resolve(hit); }
  };
  wakers.add(look);
  look();
});

// ---- the stand-in socket ----

async function standIn(sockPath, agents) {
  const panes = new Map(agents.map((a) => [a.pane_id, { pane: paneInfo(a.pane_id, a.agent_status), agent: { ...a } }]));
  const requests = [];
  const sockets = new Set();
  const subs = []; // acknowledged and open: { sock, id, wants }
  const held = { 'session.snapshot': null, 'events.subscribe': null }; // a queue while held
  const watchers = new Set();
  const control = { flap: false }; // flap: acknowledge each subscription, then close it
  const changed = () => { for (const w of [...watchers]) w(); };
  const line = (sock, message) => sock.write(`${JSON.stringify(message)}\n`);

  const answer = (sock, req) => {
    if (req.method === 'session.snapshot') {
      // What was true when it was asked: a held reply is a late one.
      const snapshot = structuredClone({ version: '0.9.5', protocol: 22, workspaces: [], tabs: [], layouts: [], panes: [...panes.values()].map((p) => p.pane), agents: [...panes.values()].flatMap((p) => p.agent ?? []) });
      return () => sock.end(`${JSON.stringify({ id: req.id, result: { type: 'session_snapshot', snapshot } })}\n`);
    }
    return () => {
      const wants = req.params.subscriptions;
      const missing = wants.find((s) => s.pane_id && !panes.has(s.pane_id));
      if (missing) return sock.end(`${JSON.stringify({ id: req.id, error: { code: 'pane_not_found', message: `pane ${missing.pane_id} not found` } })}\n`);
      const sub = { sock, id: req.id, wants };
      subs.push(sub);
      sock.on('close', () => { subs.splice(subs.indexOf(sub), 1); changed(); });
      line(sock, { id: req.id, result: { type: 'subscription_started' } });
      if (control.flap) sock.end();
      return changed();
    };
  };

  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.setEncoding('utf8');
    sock.on('error', () => {});
    sock.on('close', () => sockets.delete(sock));
    let buffer = '';
    let asked = 0;
    sock.on('data', (chunk) => {
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const text of lines) {
        const req = JSON.parse(text);
        requests.push(req);
        asked += 1;
        if (asked > 1 || !(req.method in held)) { sock.destroy(); changed(); return; }
        const reply = answer(sock, req);
        if (held[req.method]) held[req.method].push({ req, reply, close: () => sock.destroy() });
        else reply();
        changed();
      }
    });
  });
  await new Promise((resolve) => server.listen(sockPath, resolve));

  const until = waitOn(watchers);
  const send = (message) => {
    const type = message.event.replace(/^pane_/, 'pane.');
    for (const sub of subs) if (sub.wants.some((s) => s.type === type && (!s.pane_id || s.pane_id === message.data.pane_id))) line(sub.sock, message);
  };
  return {
    requests, panes, subs, control, until, send,
    reads: () => requests.filter((r) => r.method === 'session.snapshot').length,
    open: () => sockets.size,
    watched: () => subs.flatMap((s) => s.wants).filter((s) => s.pane_id).map((s) => s.pane_id),
    hold: (method) => { held[method] = []; },
    /** Answer what comes from now on; what is already held stays held. */
    release: (method) => { held[method] = null; },
    /** The next held request of a method, once it has come. */
    next: async (method) => { const queue = held[method]; await until(() => queue.length > 0); return queue.shift(); },
    /** The held requests of a method so far, without waiting. */
    takeHeld: (method) => held[method].splice(0),
    put: (agent) => panes.set(agent.pane_id, { pane: paneInfo(agent.pane_id, agent.agent_status), agent }),
    putBare: (id) => panes.set(id, { pane: paneInfo(id), agent: null }),
    /** Change a status in Herdr and say so. */
    status: (id, agent_status) => { const p = panes.get(id); p.agent = { ...p.agent, agent_status }; send(statusEvent(id, agent_status)); },
    /** Rename an agent as `herdr agent rename` does on 0.9.5: the event has no name, and the pane's revision stays. */
    rename: (id, name) => { const p = panes.get(id); p.agent = { ...p.agent, name }; send(updatedEvent(p.pane)); },
    /** A new terminal title: the pane's revision goes up. */
    retitle: (id, terminal_title) => { const p = panes.get(id); p.pane = { ...p.pane, terminal_title, revision: p.pane.revision + 1 }; send(updatedEvent(p.pane)); },
    shut: (id) => { panes.delete(id); send(paneEvent('pane_closed', id)); },
    lose: () => { for (const s of [...subs]) s.sock.end(`${JSON.stringify({ id: s.id, error: { code: 'events_lost', message: 'events lost' } })}\n`); },
    /** Herdr stops: every connection ends and no new one is taken. */
    stop: () => new Promise((resolve) => { server.close(resolve); for (const s of sockets) s.destroy(); }),
  };
}

// ---- a scratch repo with a live board on it ----

async function liveBoard({ calls, agents, env = null, sock = null }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nh-')));
  execFileSync('git', ['init', '-q'], { cwd: root, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) });
  writeFileSync(join(root, '.nakama.conf'), 'host=board-test\n');
  for (let n = 1; n < 9; n += 1) {
    mkdirSync(join(root, dirname(ticketOf(n))), { recursive: true });
    writeFileSync(join(root, ticketOf(n)), '# T\n\n**Status:** in-progress\n');
  }
  const commonDir = join(root, '.git');
  const logFile = join(commonDir, 'calls.jsonl');
  const snapshotFile = join(commonDir, 'crew-snapshot.json');
  writeFileSync(logFile, `${calls.flat().join('\n')}\n`);
  const sockPath = sock ? sock(root) : join(root, 's');
  mkdirSync(dirname(sockPath), { recursive: true });
  const srv = await standIn(sockPath, agents);
  // The stand-in command answers as `herdr agent list` does, from what the stand-in socket holds now.
  const bin = join(root, 'herdr.mjs');
  const listFile = join(root, 'list.json');
  writeFileSync(bin, `#!/usr/bin/env node\nimport { readFileSync } from 'node:fs';\nconsole.log(readFileSync(${JSON.stringify(listFile)}, 'utf8'));\n`);
  chmodSync(bin, 0o755);

  let clock = 0;
  let step = 0;
  const boards = [];
  const children = []; // { child, ended } for each board command a test started
  const boardEnv = { CREW_BOARD_HERDR: bin, ...(env ? env(root) : { CREW_BOARD_HERDR_SOCKET: sockPath }) };
  const f = {
    root, srv, snapshotFile, boardEnv, sockPath,
    frames: [],
    seen: [], // every snapshot file this board left behind, as it stood at a frame
    at: (seconds) => { clock = seconds; },
    /** Let every look at the clock move it, as a real one does. */
    run: () => { step = 0.001; },
    open() {
      const frames = [];
      const output = { isTTY: false, write: (text) => { frames.push(text); if (boards[0]?.frames === frames || boards.length === 0) { f.frames.push(text); f.seen.push(f.snap()); } wake(); } };
      const board = runLive({ root, commonDir, env: { PATH: process.env.PATH, ...boardEnv }, output, now: () => iso(clock += step) });
      boards.push({ frames, close: board.close });
      return frames;
    },
    /** Start a command on this fixture; `close()` ends it and waits for it. */
    start(command, args, options) {
      const child = spawn(command, args, options);
      children.push({ child, ended: new Promise((resolve) => child.once('exit', resolve)) });
      return child;
    },
    snap: () => { try { return JSON.parse(readFileSync(snapshotFile, 'utf8')); } catch { return null; } },
    row: (id) => f.snap()?.rows.find((r) => r.call === id),
    herdr: (id) => f.row(id)?.facts.herdr,
    last: () => f.frames.at(-1) ?? '',
    header: () => f.last().split('\n')[0],
    append: (...more) => appendFileSync(logFile, `${more.flat().join('\n')}\n`),
    json({ herdr = bin } = {}) {
      writeFileSync(listFile, JSON.stringify({ result: { agents: [...srv.panes.values()].flatMap((p) => p.agent ?? []) } }));
      const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|HERDR_|NAKAMA_|CREW_BOARD_)/.test(k)));
      const r = spawnSync('node', [BOARD, '--json'], { cwd: root, encoding: 'utf8', env: { ...clean, CREW_BOARD_HERDR: herdr } });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    },
    until: null,
    /** Subscribed, and the read that follows the acknowledgement is in. */
    ready: () => f.until(() => srv.subs.length === 1 && srv.reads() >= 2 && srv.open() === 1 && f.settled()),
    settled: () => f.frames.length > 0 && !/dropped/.test(f.header()),
    async close() {
      for (const b of boards) b.close();
      for (const { child } of children) child.kill('SIGTERM');
      // A board still running can write its snapshot into the folder while it is being removed.
      await Promise.all(children.map(({ ended }) => ended));
      await srv.stop();
      rmSync(root, { recursive: true, force: true });
    },
  };
  const waiting = new Set();
  f.until = waitOn(waiting);
  const wake = () => { for (const w of [...waiting]) w(); };
  // Requests and closed connections wake a waiting test too; so does a tick, for what only the disk shows.
  const tick = setInterval(wake, 10);
  const close = f.close;
  f.close = async () => { clearInterval(tick); await close(); };
  return f;
}

/** Run a test on a live board and always take it down. */
const withBoard = (setup, body) => async () => {
  const f = await liveBoard(setup);
  try { await body(f, f.srv); } finally { await f.close(); }
};

describe('herdr-events: the subscription plan', () => {
  it('names the status of each pane an open call names, plus the pane created, closed, exited and updated events', () => {
    const plan = planSubscriptions({ calls: log(call(2), call(1), call(3, { result: 'DONE shipwright a-3: ok' }), call(4, { pane: null }), call(5, { pane: 'w1:p1', id: 'c5' })) });
    assert.deepEqual(plan, [...BASE_SUBSCRIPTIONS, ...['w1:p1', 'w1:p2'].map((pane_id) => ({ type: 'pane.agent_status_changed', pane_id }))]);
    assert.deepEqual(planSubscriptions(), BASE_SUBSCRIPTIONS);
  });

  it('leaves out a pane Herdr does not have, and a pane on another machine', () => {
    const calls = log(call(1), call(2), call(3, { machine: 'box-a' }));
    const panes = (plan) => plan.filter((s) => s.pane_id).map((s) => s.pane_id);
    assert.deepEqual(panes(planSubscriptions({ calls, knownPanes: ['w1:p1', 'w1:p3'] })), ['w1:p1']);
    assert.deepEqual(panes(planSubscriptions({ calls })), ['w1:p1', 'w1:p2']);
  });

  it('tells two plans apart, and builds the request envelope', () => {
    const a = planSubscriptions({ calls: log(call(1)) });
    assert.ok(plansEqual(a, planSubscriptions({ calls: log(call(1)) })));
    assert.ok(!plansEqual(a, planSubscriptions({ calls: log(call(2)) })));
    assert.deepEqual(subscribeRequest(2, a), { id: '2', method: 'events.subscribe', params: { subscriptions: a } });
  });
});

describe('herdr-events: messages and the socket path', () => {
  it('reads both event spellings, and nothing else', () => {
    assert.equal(parseEventMessage(statusEvent('w1:p1', 'idle')).kind, 'pane_agent_status_changed');
    assert.equal(parseEventMessage(paneEvent('pane_closed', 'w1:p1')).kind, 'pane_closed');
    for (const other of [null, {}, { id: '1', result: { type: 'subscription_started' } }, { event: 'tab_closed', data: {} }, { event: 'pane_closed' }]) assert.equal(parseEventMessage(other), null);
  });

  it('follows Herdr\'s order, and takes the stand-in only inside the temp directory', () => {
    assert.throws(() => herdrSocketPath({ CREW_BOARD_HERDR_SOCKET: '/etc/herdr.sock' }), /OS temp directory/);
    assert.equal(herdrSocketPath({ HERDR_SOCKET_PATH: '/custom/herdr.sock', HERDR_SESSION: 'work' }), '/custom/herdr.sock');
    assert.equal(herdrSocketPath({ XDG_CONFIG_HOME: '/cfg', HERDR_SESSION: 'crew-a' }), join('/cfg', 'herdr', 'sessions', 'crew-a', 'herdr.sock'));
    for (const HERDR_SESSION of ['default', '', undefined]) assert.equal(herdrSocketPath({ XDG_CONFIG_HOME: '/cfg', HERDR_SESSION }), join('/cfg', 'herdr', 'herdr.sock'));
  });
});

describe('herdr-events: the pane facts', () => {
  const reply = (...agents) => ({ panes: agents.map((a) => paneInfo(a.pane_id, a.agent_status)), agents });
  const told = (facts, message, at, calls) => facts.applyEvent(parseEventMessage(message), at, calls);
  const load = (calls, ...agents) => { const facts = createPaneFacts(); facts.finishRead(facts.beginRead(calls), reply(...agents), iso(0)); return facts; };

  it('lets an event that came after a read was asked for win over its reply', () => {
    const calls = log(call(1), call(2));
    const both = [agentInfo('w1:p1', 'a-1', 'working'), agentInfo('w1:p2', 'a-2', 'working')];
    const facts = load(calls, ...both);
    const asked = facts.beginRead(calls);
    told(facts, statusEvent('w1:p1', 'idle'), iso(5), calls);
    told(facts, paneEvent('pane_closed', 'w1:p2'), iso(6), calls);
    assert.equal(facts.finishRead(asked, reply(...both), iso(7)), false);
    const { agents } = facts.view(calls, {}, iso(7));
    assert.deepEqual(agents.map((a) => [a.pane_id, a.agent_status, a.time]), [['w1:p1', 'idle', iso(5)]]);
    // A read asked for after them is the newer word.
    facts.finishRead(facts.beginRead(calls), reply(...both), iso(9));
    assert.deepEqual(facts.view(calls, {}, iso(9)).agents.map((a) => a.agent_status), ['working', 'working']);
  });

  it('never brings a pane back from a status event that trails its close, and asks for a read', () => {
    const calls = log(call(1));
    const facts = load(calls, agentInfo('w1:p1', 'a-1', 'working'));
    assert.deepEqual(told(facts, paneEvent('pane_closed', 'w1:p1'), iso(1), calls), { changed: true, read: false });
    assert.deepEqual(told(facts, statusEvent('w1:p1', 'working'), iso(2), calls), { changed: false, read: true });
    assert.deepEqual(facts.view(calls, {}, iso(2)).agents, []);
  });

  it('gives two calls on one pane their own times', () => {
    const calls = log(call(1, { id: 'old', agent: 'was' }), call(2, { id: 'new', pane: 'w1:p1' }));
    const facts = load(calls, agentInfo('w1:p1', 'a-2', 'working'));
    facts.view(calls, {}, iso(0));
    told(facts, statusEvent('w1:p1', 'idle'), iso(8), calls);
    assert.deepEqual(facts.view(calls, {}, iso(8)).eventTimes, { old: iso(0), new: iso(8) });
  });

  it('gives a pane taken over by another agent the time that was seen, and does not adopt an unnamed one', () => {
    const calls = log(call(1));
    for (const name of ['other', null]) {
      const facts = load(calls, agentInfo('w1:p1', 'a-1', 'working'));
      facts.view(calls, {}, iso(0));
      facts.finishRead(facts.beginRead(calls), reply(agentInfo('w1:p1', name, 'working')), iso(4));
      const view = facts.view(calls, {}, iso(4));
      assert.equal(view.agents[0].name, name);
      assert.equal(view.eventTimes.c1, iso(4));
    }
  });

  it('asks for another read when the reply names another agent than the one a newer event was applied to', () => {
    const calls = log(call(1));
    const readOver = (was, is) => {
      const facts = load(calls, was);
      const asked = facts.beginRead(calls);
      told(facts, statusEvent('w1:p1', 'idle'), iso(5), calls);
      return facts.finishRead(asked, reply(is), iso(6));
    };
    const was = agentInfo('w1:p1', 'a-1', 'working');
    // Herdr's terminal id belongs to the pane's terminal, so it stays when the agent changes.
    for (const is of [agentInfo('w1:p1', 'other', 'idle'), agentInfo('w1:p1', null, 'idle'), agentInfo('w1:p1', 'a-1', 'idle', { agent: 'other-cli' })]) assert.equal(readOver(was, is), true);
    assert.equal(readOver(was, was), false);
    assert.equal(readOver(agentInfo('w1:p1', null, 'working'), was), false, 'a first name is the same agent, named');
  });

  it('gives a new agent in a pane its own time, and one that gets its first name the time it had', () => {
    const calls = log(call(1));
    const timeAfter = (was, is) => {
      const facts = load(calls, was);
      facts.finishRead(facts.beginRead(calls), reply(is), iso(100));
      return facts.view(calls, {}, iso(100)).agents[0].time;
    };
    const first = agentInfo('w1:p9', 'first', 'idle');
    for (const is of [agentInfo('w1:p9', 'second', 'idle'), agentInfo('w1:p9', null, 'idle'), agentInfo('w1:p9', 'first', 'idle', { agent: 'other-cli' })]) assert.equal(timeAfter(first, is), iso(100));
    assert.equal(timeAfter(first, first), iso(0));
    assert.equal(timeAfter(agentInfo('w1:p9', null, 'idle'), first), iso(0));
  });

  it('counts a new pane with no agent yet as its call\'s, but not one whose agent has left', () => {
    const calls = log(call(1), call(7));
    const facts = load(calls, agentInfo('w1:p1', 'a-1', 'working'));
    const bare = { panes: [paneInfo('w1:p1'), paneInfo('w1:p7')], agents: [] };
    facts.finishRead(facts.beginRead(calls), bare, iso(3));
    assert.deepEqual(facts.view(calls, {}, iso(3)).agents.map((a) => [a.pane_id, a.name, a.agent_status]), [['w1:p7', 'a-7', 'unknown']]);
    // An exited pane that Herdr still lists is not a new one.
    told(facts, paneEvent('pane_exited', 'w1:p7'), iso(4), calls);
    facts.finishRead(facts.beginRead(calls), bare, iso(5));
    assert.deepEqual(facts.view(calls, {}, iso(5)).agents, []);
  });

  it('does not call a call gone before a read has looked for it, whatever log the redraw read', () => {
    const calls = log(call(1), call(2));
    const first = calls.filter((c) => c.id === 'c1');
    const facts = createPaneFacts();
    const state = (known) => reconcile({ calls, ...facts.view(known, {}, iso(2)), now: iso(2), host: 'h' }).rows.find((r) => r.call === 'c2').state;
    facts.finishRead(facts.beginRead(first), reply(agentInfo('w1:p1', 'a-1', 'working')), iso(1));
    assert.equal(state(calls), 'working', 'logged after the read was asked for');
    assert.equal(state(first), 'working', 'logged after the view was made');
    facts.finishRead(facts.beginRead(calls), reply(agentInfo('w1:p1', 'a-1', 'working')), iso(2));
    assert.equal(state(calls), 'lost');
  });

  it('looks a call on another machine up in that machine\'s list only', () => {
    const calls = log(call(1, { machine: 'box-a' }));
    const facts = load(calls, agentInfo('w1:p1', 'a-1', 'working'));
    assert.deepEqual(facts.view(calls, { 'box-a': [] }, iso(2)).eventTimes, { c1: iso(2) });
    assert.deepEqual(facts.view(calls, { 'box-a': null }, iso(3)).eventTimes, {});
    assert.equal(facts.needsLook(calls), false);
  });
});

describe('crew-board --live: pane identity', () => {
  const two = { calls: [call(2)], agents: [agentInfo('w1:p2', 'a-2', 'working')] };

  // Read, event and naming in the order dispatch makes them: the call is logged, then the agent is named.
  const lateName = (named) => withBoard(two, async (f, srv) => {
    f.open();
    await f.ready();
    srv.put(agentInfo('w1:p7', null, 'unknown'));
    f.append(call(7));
    await f.until(() => srv.watched().includes('w1:p7') && f.row('c7'));
    srv.hold('session.snapshot');
    srv.send(createdEvent('w1:p9')); // any reason for a read
    const early = await srv.next('session.snapshot');
    if (named) srv.panes.get('w1:p7').agent.name = 'a-7';
    f.at(5);
    srv.status('w1:p7', 'working');
    await f.until(() => f.herdr('c7')?.value === 'working');
    early.reply(); // asked before the name was there
    (await srv.next('session.snapshot')).reply();
    f.at(6);
    srv.status('w1:p2', 'idle');
    await f.until(() => f.herdr('c2')?.value === 'idle');
    assert.deepEqual([f.row('c7').lane, f.herdr('c7')], ['working', { value: 'working', source: 'herdr', time: iso(5) }]);
    for (const snap of f.seen.filter(Boolean)) {
      assert.ok(!snap.offLog.some((p) => p.pane === 'w1:p7'), 'never off the log');
      assert.notEqual(snap.rows.find((r) => r.call === 'c7')?.state, 'lost');
    }
  });
  it('joins a call to its pane when a read in flight returns no name', LIMIT, lateName(true));
  it('joins it even when the name never comes', LIMIT, lateName(false));

  for (const name of [null, 'other']) {
    it(`sees that ${name === null ? 'an unnamed' : 'another'} agent took a pane over when its first event beats the read's reply`, LIMIT, withBoard(two, async (f, srv) => {
      f.open();
      await f.ready();
      srv.hold('session.snapshot');
      f.at(3);
      srv.put(agentInfo('w1:p2', name, 'idle'));
      srv.send(statusEvent('w1:p2', 'unknown', null)); // a-2 left, which calls for a read
      const next = await srv.next('session.snapshot');
      f.at(5);
      srv.send(statusEvent('w1:p2', 'idle')); // the new agent's
      await f.until(() => f.herdr('c2').value === 'idle');
      srv.release('session.snapshot');
      f.at(6);
      next.reply();
      await f.until(() => f.herdr('c2').value === 'gone');
      assert.equal(f.snap().offLog[0].name, name);
    }));
  }

  it('finds a pane made between the first read and the acknowledgement, and shows its later call', LIMIT, withBoard(two, async (f, srv) => {
    srv.hold('events.subscribe');
    f.open();
    const first = await srv.next('events.subscribe');
    srv.put(agentInfo('w1:p7', 'a-7', 'idle')); // no subscription stands, so no event tells
    srv.release('events.subscribe');
    first.reply();
    await f.until(() => f.snap()?.offLog.some((p) => p.pane === 'w1:p7'));
    f.append(call(7));
    await f.until(() => srv.watched().includes('w1:p7'));
    srv.status('w1:p7', 'working');
    await f.until(() => f.row('c7')?.lane === 'working');
  }));

  it('keeps every other pane subscribed when one vanishes between the read and the subscription', LIMIT, withBoard(
    { calls: [call(2), call(4), call(5)], agents: [2, 4, 5].map((n) => agentInfo(`w1:p${n}`, `a-${n}`, 'working')) },
    async (f, srv) => {
      srv.hold('events.subscribe');
      f.open();
      const first = await srv.next('events.subscribe');
      srv.panes.delete('w1:p4');
      srv.release('events.subscribe');
      f.at(3);
      first.reply();
      await f.until(() => srv.subs.length === 1 && f.herdr('c4')?.value === 'gone');
      assert.deepEqual(srv.watched(), ['w1:p2', 'w1:p5']);
      assert.equal(f.herdr('c4').time, iso(3));
      f.at(4);
      srv.status('w1:p5', 'blocked');
      await f.until(() => f.row('c5').lane === 'blocked');
      assert.doesNotMatch(f.header(), /dropped|refuses/);
    },
  ));
});

describe('crew-board --live: the subscription', () => {
  const setup = { calls: [call(2), call(3)], agents: [agentInfo('w1:p2', 'a-2', 'working'), agentInfo('w1:p3', 'a-3', 'working')] };
  const addCall = (f, srv) => { srv.put(agentInfo('w1:p7', 'a-7', 'working')); f.append(call(7)); };

  it('loses nothing while it is replaced: a pane that closes meanwhile is gone', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.hold('events.subscribe');
    addCall(f, srv);
    const next = await srv.next('events.subscribe');
    assert.equal(srv.subs.length, 1, 'the old one stands until the new one is acknowledged');
    f.at(9);
    srv.shut('w1:p3');
    await f.until(() => f.herdr('c3').value === 'gone');
    srv.panes.delete('w1:p2'); // closes with no event at all, as in the moment between two subscriptions
    srv.release('events.subscribe');
    next.reply();
    await f.until(() => f.herdr('c2').value === 'gone' && srv.watched().join() === 'w1:p7');
    assert.deepEqual(f.herdr('c3'), { value: 'gone', source: 'herdr', time: iso(9) });
    assert.equal(srv.subs.length, 1);
  }));

  it('warns when the replacement keeps closing before its acknowledgement, and tries again on the next event', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.hold('events.subscribe');
    addCall(f, srv);
    for (let n = 0; n < 3; n += 1) (await srv.next('events.subscribe')).close();
    await f.until(() => /Herdr refuses the new subscription/.test(f.header()));
    assert.deepEqual(srv.watched(), ['w1:p2', 'w1:p3'], 'the old one still stands');
    const asked = srv.requests.length;
    srv.release('events.subscribe');
    f.at(2);
    srv.status('w1:p2', 'idle');
    await f.until(() => srv.watched().includes('w1:p7') && !/refuses/.test(f.header()));
    assert.ok(srv.requests.length > asked);
    f.at(3);
    srv.status('w1:p7', 'idle');
    await f.until(() => f.herdr('c7').time === iso(3));
  }));

  it('after events_lost subscribes anew, waits for the acknowledgement and reads again', LIMIT, withBoard({ calls: [...setup.calls, call(5)], agents: [...setup.agents, agentInfo('w1:p5', 'a-5', 'working')] }, async (f, srv) => {
    f.open();
    await f.ready();
    srv.hold('events.subscribe');
    srv.panes.get('w1:p2').agent.agent_status = 'idle'; // the lost event
    f.at(20);
    srv.lose();
    const next = await srv.next('events.subscribe');
    await f.until(() => /Herdr subscription dropped/.test(f.header()));
    srv.panes.get('w1:p3').agent.agent_status = 'blocked'; // after any read made while waiting
    const reads = srv.reads();
    f.at(30);
    next.reply();
    await f.until(() => f.herdr('c3').value === 'blocked' && f.settled());
    assert.ok(srv.reads() > reads);
    assert.equal(f.herdr('c2').value, 'idle');
    // Unchanged or not, a fact from before the loss does not keep its time.
    for (const id of ['c2', 'c3', 'c5']) assert.ok(f.herdr(id).time >= iso(20), `${id} ${f.herdr(id).time}`);
  }));

  it('shows a dropped subscription with the age of the last state, which a newer snapshot file does not reset', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    f.at(30);
    await srv.stop();
    await f.until(() => /Herdr subscription dropped \(last state 30s old\)/.test(f.header()));
    assert.match(f.last(), /Working \(2\)/);
    f.at(50);
    const newer = { ...f.snap(), madeAt: iso(50), host: 'someone-else' };
    writeFileSync(`${f.snapshotFile}.x`, JSON.stringify(newer));
    renameSync(`${f.snapshotFile}.x`, f.snapshotFile);
    await f.until(() => /last state 50s old/.test(f.header()));
    assert.match(f.last(), /Working \(2\)/);
    assert.equal(f.snap().host, 'someone-else', 'a board that lost Herdr overwrites no newer snapshot');
  }));

  it('gives up on a Herdr that acknowledges and closes, and says so', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.control.flap = true;
    f.at(7);
    srv.subs[0].sock.destroy();
    await f.until(() => srv.requests.filter((r) => r.method === 'events.subscribe').length >= 3 && srv.subs.length === 0);
    await new Promise((r) => setTimeout(r, 200));
    // A late file notification may add a try or two; a loop would add hundreds.
    assert.ok(srv.requests.length < 20, `${srv.requests.length} requests`);
    assert.match(f.header(), /dropped/);
    srv.control.flap = false;
    f.append(call(6, { pane: null })); // a file change is a reason to try again
    await f.until(() => srv.subs.length === 1 && f.settled());
  }));
});

describe('crew-board --live: what it holds', () => {
  const quiet = () => new Promise((r) => setTimeout(r, 300));
  const setup = { calls: [call(2), call(3)], agents: [agentInfo('w1:p2', 'a-2', 'working'), agentInfo('w1:p3', 'a-3', 'working')] };

  it('a late reply cannot restore a closed pane or an older status', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.hold('session.snapshot');
    srv.send(createdEvent('w1:p9'));
    const late = await srv.next('session.snapshot');
    f.at(10);
    srv.shut('w1:p2');
    srv.status('w1:p3', 'idle');
    await f.until(() => f.herdr('c2').value === 'gone' && f.herdr('c3').value === 'idle');
    srv.release('session.snapshot');
    f.at(15);
    late.reply();
    await f.until(() => f.snap().madeAt === iso(15));
    assert.deepEqual(f.herdr('c2'), { value: 'gone', source: 'herdr', time: iso(10) });
    assert.deepEqual(f.herdr('c3'), { value: 'idle', source: 'herdr', time: iso(10) });
  }));

  /** c4 is logged, its agent already in Herdr, while the read that will see it is still to answer. */
  const logC4 = (f, srv) => {
    srv.put(agentInfo('w1:p4', 'a-4', 'working'));
    f.append(call(4));
  };
  const neverLost = (f) => assert.deepEqual(f.seen.flatMap((s) => s.rows.filter((r) => r.call === 'c4' && r.state === 'lost')), []);

  it('does not draw a just-logged call as lost when an older reply lands after its log line', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.hold('session.snapshot');
    srv.send(createdEvent('w1:p9'));
    const older = await srv.next('session.snapshot');
    logC4(f, srv);
    f.at(5);
    older.reply();
    const look = await srv.next('session.snapshot');
    await f.until(() => f.row('c4'));
    neverLost(f);
    srv.release('session.snapshot');
    look.reply();
    await f.until(() => f.herdr('c4')?.value === 'working');
    neverLost(f);
  }));

  it('does not draw it as lost on another pane\'s event while the look is out, and a look that never answers holds nothing back', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.hold('session.snapshot');
    logC4(f, srv);
    await srv.next('session.snapshot');
    f.at(5);
    srv.status('w1:p3', 'idle');
    await f.until(() => f.herdr('c3').value === 'idle' && f.row('c4'));
    f.at(8);
    srv.status('w1:p2', 'idle');
    await f.until(() => f.herdr('c2').value === 'idle');
    neverLost(f);
  }));

  it('redraws for the log while the look is held: another call that closes is done', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.hold('session.snapshot');
    logC4(f, srv);
    await srv.next('session.snapshot');
    f.append(call(3, { result: 'DONE shipwright a-3: ok' })[2]);
    await f.until(() => f.row('c3')?.state === 'done');
    neverLost(f);
  }));

  it('does not take a pane with no agent yet for a look: its first status draws no lost row', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.putBare('w1:p4');
    const reads = srv.reads();
    srv.send(createdEvent('w1:p4'));
    await f.until(() => srv.reads() > reads && srv.open() === 1);
    srv.hold('session.snapshot');
    f.append(call(4));
    await srv.next('session.snapshot');
    await f.until(() => srv.watched().includes('w1:p4'));
    f.at(5);
    srv.status('w1:p3', 'idle');
    await f.until(() => f.herdr('c3').value === 'idle' && f.row('c4'));
    srv.panes.get('w1:p4').agent = agentInfo('w1:p4', null, 'working');
    srv.status('w1:p4', 'working');
    f.at(6);
    srv.status('w1:p2', 'idle');
    await f.until(() => f.herdr('c2').value === 'idle');
    neverLost(f);
  }));

  // Guard: holds on 5780f77a too. It fails when a look is asked for only on a file change.
  it('looks again when an older reply no longer has a just-logged call that was seen', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    srv.hold('session.snapshot');
    srv.panes.get('w1:p3').agent.name = 'other';
    srv.send(createdEvent('w1:p9'));
    const older = await srv.next('session.snapshot');
    srv.release('session.snapshot');
    f.append(call(4, { pane: 'w1:p3', agent: 'a-3' }));
    await f.until(() => f.herdr('c4')?.value === 'working');
    f.at(7);
    older.reply();
    await f.until(() => f.row('c4').state === 'lost');
  }));

  it('does not read again for an unresolved name on another pane\'s events', LIMIT, withBoard(
    { calls: [call(2), call(7)], agents: [agentInfo('w1:p2', 'a-2', 'working'), agentInfo('w1:p7', null, 'working')] },
    async (f, srv) => {
      f.open();
      await f.ready();
      await f.until(() => f.row('c7')?.lane === 'working');
      const reads = srv.reads();
      for (let n = 1; n <= 6; n += 1) {
        f.at(n);
        srv.status('w1:p2', n % 2 ? 'idle' : 'working');
        await f.until(() => f.herdr('c2').time === iso(n));
      }
      assert.equal(srv.reads(), reads);
      // The pane's own event is a reason to look, once.
      f.at(7);
      srv.status('w1:p7', 'idle');
      await f.until(() => srv.reads() === reads + 1);
    },
  ));

  it('times each fact by its own observation', LIMIT, withBoard({ calls: [call(2), call(3), call(4)], agents: setup.agents }, async (f, srv) => {
    f.at(1);
    f.open();
    await f.ready();
    assert.deepEqual(f.herdr('c4'), { value: 'gone', source: 'herdr', time: iso(1) }, 'missing at start');
    f.at(5);
    srv.status('w1:p2', 'idle');
    await f.until(() => f.herdr('c2').value === 'idle');
    f.at(8);
    srv.shut('w1:p2');
    await f.until(() => f.herdr('c2').value === 'gone');
    assert.deepEqual(['c2', 'c3', 'c4'].map((id) => f.herdr(id).time), [iso(8), iso(1), iso(1)]);
  }));

  it('puts the times back when crew-board --json writes over its snapshot', LIMIT, withBoard({ ...setup, agents: [...setup.agents, agentInfo('w1:p9', 'stray', 'idle')] }, async (f, srv) => {
    f.open();
    await f.ready();
    f.at(5);
    srv.status('w1:p2', 'idle');
    await f.until(() => f.herdr('c2').value === 'idle');
    f.at(9);
    const reads = srv.reads();
    assert.equal(f.json().rows.find((r) => r.call === 'c2').facts.herdr.time, undefined, 'the plain command has no event times');
    await f.until(() => f.herdr('c2').time === iso(5) && f.herdr('c3').time === iso(0) && f.snap().offLog[0].time === iso(0));
    await quiet();
    assert.equal(srv.reads(), reads + 1, 'one plain command, one read');
  }));

  it('reads Herdr before it writes over a snapshot that says otherwise', LIMIT, withBoard({ ...setup, agents: [agentInfo('w1:p2', 'was', 'working'), setup.agents[1]] }, async (f, srv) => {
    f.open();
    await f.ready();
    assert.equal(f.row('c2').state, 'lost');
    srv.panes.get('w1:p2').agent.name = 'a-2'; // a change no event told
    f.at(4);
    srv.status('w1:p2', 'working');
    await f.until(() => f.snap().madeAt === iso(4));
    assert.equal(f.row('c2').state, 'lost');
    srv.hold('session.snapshot');
    f.at(8);
    assert.equal(f.json().rows.find((r) => r.call === 'c2').state, 'working');
    const asked = await srv.next('session.snapshot');
    // An event in the meantime redraws, and still puts nothing older over that snapshot.
    const frames = f.frames.length;
    srv.status('w1:p3', 'idle');
    await f.until(() => f.frames.length > frames);
    assert.equal(f.row('c2').state, 'working');
    srv.release('session.snapshot');
    asked.reply();
    await f.until(() => f.herdr('c2').time === iso(8) && f.herdr('c3').value === 'idle');
    assert.equal(f.row('c2').state, 'working');
  }));

  it('two live boards do not answer each other\'s snapshots for ever', LIMIT, withBoard(setup, async (f) => {
    f.open();
    await f.ready();
    const other = f.open();
    await f.until(() => other.length > 0 && f.srv.subs.length === 2);
    f.run(); // each write now differs from the last
    f.json();
    await f.until(() => typeof f.herdr('c2').time === 'string');
    await new Promise((r) => setTimeout(r, 300));
    const settled = readFileSync(f.snapshotFile, 'utf8');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(readFileSync(f.snapshotFile, 'utf8'), settled);
  }));

  /** Two boards on one Herdr, the clock running. Gives the frames of the second. */
  const twoBoards = async (f, srv, between = async () => {}) => {
    f.open();
    await f.ready();
    f.run();
    await between();
    const second = f.open();
    await f.until(() => srv.subs.length === 2 && second.length > 0 && !/dropped/.test(second.at(-1)));
    await quiet();
    return second;
  };

  it('a rename reaches a live board, so its next event does not write `lost` over a second board\'s row', LIMIT, withBoard({ ...setup, agents: [agentInfo('w1:p2', 'was', 'working'), setup.agents[1]] }, async (f, srv) => {
    f.open();
    await f.ready();
    assert.equal(f.row('c2').state, 'lost');
    srv.rename('w1:p2', 'a-2');
    await quiet();
    const second = f.open();
    await f.until(() => srv.subs.length === 2 && second.length > 0 && !/dropped/.test(second.at(-1)));
    await f.until(() => f.row('c2').state === 'working');
    await quiet();
    f.at(6);
    srv.subs[0].sock.write(`${JSON.stringify(statusEvent('w1:p3', 'idle'))}\n`); // the first board's alone
    await f.until(() => f.snap().madeAt === iso(6) && f.herdr('c3').value === 'idle');
    assert.equal(f.row('c2').state, 'working');
    assert.match(f.last(), /Working \(1\)/);
  }));

  /** The first board shows `lost`, hears the rename and has its read held. A second board has written `working`. */
  const renameHeld = async (f, srv) => {
    f.open();
    await f.ready();
    assert.equal(f.row('c2').state, 'lost');
    srv.hold('session.snapshot');
    srv.rename('w1:p2', 'a-2');
    const held = await srv.next('session.snapshot');
    srv.release('session.snapshot');
    const second = f.open();
    await f.until(() => srv.subs.length === 2 && second.length > 0 && f.row('c2').state === 'working');
    await quiet();
    return held;
  };
  const renamed = { ...setup, agents: [agentInfo('w1:p2', 'was', 'working'), setup.agents[1]] };

  it('writes nothing over a second board\'s row while the read for a rename is out', LIMIT, withBoard(renamed, async (f, srv) => {
    const held = await renameHeld(f, srv);
    const frames = f.frames.length;
    f.at(6);
    srv.subs[0].sock.write(`${JSON.stringify(statusEvent('w1:p3', 'idle'))}\n`); // the first board's alone
    await f.until(() => f.frames.length > frames);
    assert.equal(f.row('c2').state, 'working');
    held.reply();
    await f.until(() => f.herdr('c3').value === 'idle');
    assert.equal(f.row('c2').state, 'working');
  }));

  it('writes nothing over a second board\'s row when the read for a rename fails', LIMIT, withBoard(renamed, async (f, srv) => {
    const held = await renameHeld(f, srv);
    f.at(6);
    held.close();
    await f.until(() => /did not answer/.test(f.header()));
    assert.equal(f.row('c2').state, 'working');
    // The next event asks again, and the board writes once that read is in.
    srv.panes.get('w1:p3').agent.agent_status = 'idle';
    srv.subs[0].sock.write(`${JSON.stringify(statusEvent('w1:p3', 'idle'))}\n`);
    await f.until(() => f.herdr('c3').value === 'idle');
    assert.equal(f.row('c2').state, 'working');
  }));

  it('reads once for a rename and never for a new title', LIMIT, withBoard(setup, async (f, srv) => {
    f.open();
    await f.ready();
    await quiet();
    const reads = srv.reads();
    for (let n = 0; n < 20; n += 1) srv.retitle('w1:p2', `title ${n}`);
    await quiet();
    assert.equal(srv.reads(), reads);
    srv.rename('w1:p2', 'other');
    await f.until(() => f.row('c2').state === 'lost');
    await quiet();
    assert.equal(srv.reads(), reads + 1);
  }));

  // Guard: passes before 338 too.
  it('does not read Herdr because another live board wrote, even a row that says otherwise', LIMIT, withBoard({ ...setup, agents: [agentInfo('w1:p2', 'was', 'working'), setup.agents[1]] }, async (f, srv) => {
    f.open();
    await f.ready();
    await quiet();
    const reads = srv.reads();
    const frames = f.frames.length;
    const theirs = f.snap();
    theirs.madeAt = iso(9);
    const row = theirs.rows.find((r) => r.call === 'c2');
    Object.assign(row, { lane: 'working', state: 'working' });
    row.facts.herdr.value = 'working';
    f.at(9);
    writeFileSync(join(f.root, ticketOf(1)), '# T\n\n**Status:** needs-info\n'); // so that its redraw shows
    writeFileSync(`${f.snapshotFile}.x`, JSON.stringify(theirs));
    renameSync(`${f.snapshotFile}.x`, f.snapshotFile);
    await f.until(() => f.frames.length > frames);
    await quiet();
    assert.equal(srv.reads(), reads);
    assert.equal(f.row('c2').state, 'working', 'and it wrote nothing');
  }));

  // The first board saw a-2 leave, so to it the unnamed agent is another. The second never saw a-2, so
  // to it the unnamed agent is a-2. No read can settle that.
  // Guard: both pass on 06c0cb26 and fail on 32521609, so they guard against a fault of fix round 1.
  for (const first of ['second', 'first']) {
    it(`two live boards that differ on a takeover each read once for its event, the ${first} board told first`, LIMIT, withBoard({ calls: [call(2)], agents: [setup.agents[0]] }, async (f, srv) => {
      const second = await twoBoards(f, srv, async () => {
        srv.put(agentInfo('w1:p2', null, 'working'));
        srv.send(statusEvent('w1:p2', 'unknown', null));
        await f.until(() => f.herdr('c2').value === 'gone');
      });
      assert.match(second.at(-1), /Working \(1\)/);
      assert.match(f.last(), /Working \(0\)/);
      const reads = srv.reads();
      srv.panes.get('w1:p2').agent.agent_status = 'idle';
      const told = first === 'first' ? [...srv.subs] : [...srv.subs].reverse();
      for (const [n, sub] of told.entries()) {
        sub.sock.write(`${JSON.stringify(statusEvent('w1:p2', 'idle'))}\n`);
        await f.until(() => srv.reads() > reads + n); // an unnamed agent's event calls for a read
      }
      await quiet();
      const settled = readFileSync(f.snapshotFile, 'utf8');
      await quiet();
      assert.equal(srv.reads(), reads + 2);
      assert.equal(readFileSync(f.snapshotFile, 'utf8'), settled);
    }));
  }

  for (const [what, method, cause] of [
    ['reads', 'session.snapshot', (f, srv) => srv.send(createdEvent('w1:p9'))],
    ['a new subscription', 'events.subscribe', (f, srv) => { srv.put(agentInfo('w1:p7', 'a-7', 'working')); f.append(call(7)); }],
  ]) {
    it(`two live boards do not set off each other's retries while Herdr refuses ${what}`, LIMIT, withBoard(setup, async (f, srv) => {
      await twoBoards(f, srv);
      srv.hold(method);
      let refused = 0;
      const refuse = setInterval(() => { for (const held of srv.takeHeld(method)) { held.close(); refused += 1; } }, 5);
      try {
        cause(f, srv);
        await f.until(() => refused >= 2);
        await quiet();
        const tries = refused;
        await quiet();
        assert.equal(refused, tries);
      } finally { clearInterval(refuse); }
    }));
  }

  it('puts its facts back over a snapshot whose writer could not reach Herdr', LIMIT, withBoard(setup, async (f) => {
    f.open();
    await f.ready();
    f.at(9);
    assert.equal(f.json({ herdr: join(f.root, 'no-herdr') }).herdr.read, false);
    await f.until(() => f.herdr('c2')?.time === iso(0) && f.snap().herdr.read);
  }));

  // Guard: holds on 32521609 too.
  it('drops an off-the-log agent that left without an event once a plain snapshot lists none', LIMIT, withBoard({ calls: [], agents: [agentInfo('w1:p9', 'stray', 'idle')] }, async (f, srv) => {
    f.open();
    await f.ready();
    assert.match(f.last(), /Off the log \(1\)/);
    srv.panes.get('w1:p9').agent = null;
    f.json();
    await f.until(() => /Off the log \(0\)/.test(f.last()));
  }));

  it('takes no status from pane_exited, even inside the grace period', LIMIT, withBoard(
    { calls: [call(2, { started: iso(0) })], agents: [setup.agents[0]] },
    async (f, srv) => {
      f.open();
      await f.ready();
      f.at(1);
      srv.panes.delete('w1:p2');
      srv.send(paneEvent('pane_exited', 'w1:p2'));
      await f.until(() => f.row('c2').state === 'lost');
      assert.deepEqual(f.herdr('c2'), { value: 'gone', source: 'herdr', time: iso(1) });
    },
  ));
});

describe('crew-board --live: the command', () => {
  const setup = { calls: [call(2)], agents: [agentInfo('w1:p2', 'a-2', 'working')] };
  const startBoard = (f) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|HERDR_|NAKAMA_|CREW_BOARD_)/.test(k)));
    return f.start('node', [BOARD, '--live'], { cwd: f.root, env: { ...clean, ...f.boardEnv } });
  };

  it('redraws when another command writes the snapshot', LIMIT, withBoard(setup, async (f) => {
    f.open();
    await f.ready();
    writeFileSync(join(f.root, ticketOf(1)), '# T\n\n**Status:** needs-info\n');
    f.json();
    await f.until(() => /Waiting on you \(1\)/.test(f.last()));
  }));

  it('reads a named Herdr session from its own socket', LIMIT, withBoard({
    ...setup, env: (root) => ({ XDG_CONFIG_HOME: root, HERDR_SESSION: 'x' }), sock: (root) => join(root, 'herdr', 'sessions', 'x', 'herdr.sock'),
  }, async (f) => {
    f.open();
    await f.ready();
    assert.equal(f.row('c2').lane, 'working');
  }));

  it('says so when there is no Herdr to ask', LIMIT, withBoard(setup, async (f, srv) => {
    await srv.stop();
    f.open();
    await f.until(() => /Herdr not read · Herdr subscription dropped/.test(f.header()));
    assert.match(f.last(), /Working \(1\)/);
  }));

  it('runs from the command line, redraws on an event and stops on a signal', LIMIT, withBoard(setup, async (f, srv) => {
    const child = startBoard(f);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const ended = new Promise((resolve) => child.once('exit', resolve));
    try {
      await f.until(() => srv.subs.length === 1 && srv.reads() >= 2 && /Working \(1\)/.test(out));
      srv.status('w1:p2', 'idle');
      await f.until(() => /Stalled\? \(1\)/.test(out));
    } finally { child.kill('SIGTERM'); }
    assert.equal(await ended, 0);
  }));

  it('does not start on a config it cannot read, and says why in one line', LIMIT, withBoard(setup, async (f) => {
    writeFileSync(join(f.root, '.nakama.conf'), 'stage=es\n');
    const child = startBoard(f);
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    const code = await new Promise((resolve) => child.once('close', resolve));
    assert.deepEqual([code, err], [1, 'crew-board: stage must be one of new, established, live (got "es")\n']);
    assert.equal(f.srv.requests.length, 0);
  }));

  it('keeps the last frame when the config breaks while it runs, says why on the header, and goes on once it is mended', LIMIT, withBoard(setup, async (f, srv) => {
    const child = startBoard(f);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    let code = null;
    child.once('exit', (c) => { code = c ?? 'killed'; });
    const last = () => out.slice(out.lastIndexOf('crew board ·'));
    try {
      await f.until(() => srv.subs.length === 1 && srv.reads() >= 2 && /Working \(1\)/.test(out));
      writeFileSync(join(f.root, '.nakama.conf'), 'stage=es\n');
      srv.status('w1:p2', 'idle');
      await f.until(() => code !== null || /not updated: stage must be one of new, established, live \(got "es"\)\n/.test(last()));
      assert.equal(code, null, 'it still runs');
      assert.match(last(), /Working \(1\)/);
      writeFileSync(join(f.root, '.nakama.conf'), 'stage=live\n');
      srv.status('w1:p2', 'done');
      await f.until(() => /Stalled\? \(1\)/.test(last()) && !/not updated/.test(last()));
    } finally { child.kill('SIGTERM'); }
  }));

  it('says why when its first snapshot cannot be made and none was kept', LIMIT, withBoard(setup, async (f) => {
    mkdirSync(join(f.root, 'docs/plans/feat/issues/20-x.md')); // a folder where a ticket file belongs
    f.open();
    await f.until(() => /^crew board · not made: EISDIR/.test(f.last()));
  }));

  it('the fixture removes its folder only after the command it started has ended', LIMIT, async () => {
    const f = await liveBoard(setup);
    const child = startBoard(f);
    let folderAtExit = null;
    child.once('exit', () => { folderAtExit = existsSync(f.root); });
    await f.close();
    assert.equal(folderAtExit, true);
    assert.equal(existsSync(f.root), false);
  });

  it('has no timer and no watch command in the live path', () => {
    for (const file of ['herdr-events.mjs', 'crew-board.mjs', 'crew-render.mjs', 'reconcile.mjs']) {
      const src = readFileSync(join(REPO_ROOT, 'kit/scripts', file), 'utf8');
      assert.doesNotMatch(src, /\b(setInterval|setTimeout|setImmediate|watchFile)\b|node:timers/, file);
      assert.doesNotMatch(src, /\b(spawn|exec|execFile)(Sync)?\s*\(\s*['"`]watch\b/, file);
    }
  });
});
