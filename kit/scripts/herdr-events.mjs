// Herdr's socket events, and the one owner of what the live board knows from Herdr.
//
// createPaneFacts (pure) holds which panes exist, who is in them, their status and when each
// fact was observed. openHerdrFeed holds one such store plus the subscription and the reads
// that feed it. Nothing else keeps a copy: the board asks the feed.
//
// Herdr's rules (https://herdr.dev/docs/socket-api/ "Event subscriptions", and `herdr api schema --json`, protocol 22):
//   - One request per connection. A subscription keeps its connection open and events follow the reply.
//   - One missing pane rejects the whole subscription (`pane_not_found`).
//   - Events are not replayed, and share no sequence with a read. After `subscription_started`, read again.
//   - `events_lost` ends the subscription: open a new one, wait for its reply, read again.
//   - `pane.updated` follows a rename and a title change, and does not carry the agent's name. Seen on
//     Herdr 0.9.5: a title change raises the pane's `revision`, a rename leaves it as it was.
//
// How the feed follows them:
//   - One read at a time (`session.snapshot`: it lists panes with no agent yet, which `agent.list`
//     leaves out). Whatever calls for a read sets `dirty`; a read that ends dirty is followed by another.
//   - An event newer than the start of a read wins over that read's reply.
//   - A `pane.updated` calls for a read, unless it only says a new title: an agent may change that many times a minute.
//     The board writes over no snapshot until that read is in: it may have been a rename.
//   - A plain command's snapshot calls for a read, and the board writes over it only once that read is in.
//   - A new subscription replaces the old one only once Herdr acknowledges it; only then is its plan current.
//   - Any failed subscription is followed by a read and a plan made from it, a bounded number of times.
// No clock drives any of this: only a reply, an event, a closed connection or a changed file does.

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { openCalls } from './call-log.mjs';
import { underTmp } from './kit-paths.mjs';
import { herdrFor, otherMachine } from './reconcile.mjs';

/** The pane events every subscription asks for. */
export const BASE_SUBSCRIPTIONS = Object.freeze([
  Object.freeze({ type: 'pane.created' }),
  Object.freeze({ type: 'pane.closed' }),
  Object.freeze({ type: 'pane.exited' }),
  Object.freeze({ type: 'pane.updated' }),
]);

/** How many times in a row one plan may fail before the feed waits for the next event or file change. */
export const MAX_TRIES = 3;

const EVENT_KINDS = {
  'pane.created': 'pane_created',
  pane_created: 'pane_created',
  'pane.closed': 'pane_closed',
  pane_closed: 'pane_closed',
  'pane.exited': 'pane_exited',
  pane_exited: 'pane_exited',
  'pane.updated': 'pane_updated',
  pane_updated: 'pane_updated',
  'pane.agent_status_changed': 'pane_agent_status_changed',
  pane_agent_status_changed: 'pane_agent_status_changed',
};

const isId = (value) => typeof value === 'string' && value !== '';
const nameOf = (agent) => (isId(agent?.name) ? agent.name : null);
/** True when two records of one pane are the same agent. The terminal id is the pane's and outlives
 *  its agent, so the kind and the name count too. An agent that gets its first name is still itself;
 *  a changed or dropped name is another agent, as a rename cannot be told from a takeover. */
const sameAgent = (prev, next) => prev?.terminal_id === next?.terminal_id && prev?.agent === next?.agent
  && (nameOf(prev) === null || nameOf(prev) === nameOf(next));
/** The open calls whose pane is in this machine's Herdr. Pane ids repeat between machines. */
const localCalls = (calls) => openCalls(calls).filter((c) => isId(c.pane) && otherMachine(c) === null);

/**
 * The subscription plan. Pure. `pane.agent_status_changed` for each pane of this machine that an
 * open call names, plus the BASE_SUBSCRIPTIONS. With `knownPanes`, a pane
 * not in it is left out, as one missing pane makes Herdr refuse them all.
 */
export function planSubscriptions({ calls = [], knownPanes = null } = {}) {
  const known = knownPanes === null ? null : new Set(knownPanes);
  const panes = new Set(localCalls(calls).map((c) => c.pane).filter((p) => known === null || known.has(p)));
  return [
    ...BASE_SUBSCRIPTIONS.map((s) => ({ ...s })),
    ...[...panes].sort().map((pane_id) => ({ type: 'pane.agent_status_changed', pane_id })),
  ];
}

/** True when two plans ask for the same subscriptions. */
export function plansEqual(a, b) {
  return a.length === b.length && a.every((s, i) => s.type === b[i].type && s.pane_id === b[i].pane_id);
}

export const snapshotRequest = (id) => ({ id: String(id), method: 'session.snapshot', params: {} });
export const subscribeRequest = (id, subscriptions) => ({ id: String(id), method: 'events.subscribe', params: { subscriptions } });

/**
 * Normalize an incoming JSON message from Herdr's socket into `{ kind, data }` when it is
 * one of the board's five pane events, or null for responses and unrelated events.
 */
export function parseEventMessage(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.event !== 'string') return null;
  const kind = EVENT_KINDS[msg.event];
  if (!kind || !msg.data || typeof msg.data !== 'object') return null;
  return { kind, data: msg.data };
}

/**
 * Herdr's Unix socket path, in Herdr's own order:
 *   1. CREW_BOARD_HERDR_SOCKET (OS temp directory only, for tests)
 *   2. HERDR_SOCKET_PATH
 *   3. HERDR_SESSION (named session: `<configHome>/herdr/sessions/<name>/herdr.sock`)
 *   4. Default session: `<configHome>/herdr/herdr.sock`
 */
export function herdrSocketPath(env = process.env) {
  if (env.CREW_BOARD_HERDR_SOCKET) {
    const abs = path.resolve(env.CREW_BOARD_HERDR_SOCKET);
    if (!underTmp(path.dirname(abs))) throw new Error('CREW_BOARD_HERDR_SOCKET is honoured only inside the OS temp directory.');
    return abs;
  }
  if (env.HERDR_SOCKET_PATH) return env.HERDR_SOCKET_PATH;
  const configHome = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const session = typeof env.HERDR_SESSION === 'string' ? env.HERDR_SESSION.trim() : '';
  if (session !== '' && session !== 'default') {
    return path.join(configHome, 'herdr', 'sessions', session, 'herdr.sock');
  }
  return path.join(configHome, 'herdr', 'herdr.sock');
}

/**
 * The pane facts. Pure: it opens no connection and asks no clock.
 *
 * `count` numbers the events. A read remembers the count at which it was asked for, so its reply
 * can be told from an event that came after: that event wins.
 */
export function createPaneFacts() {
  let count = 0;
  let loaded = false;
  // pane id -> { agent, seq, time, former, fresh, revision }. agent: Herdr's record, null while the pane has none.
  // seq: its last status event. time: when its status was observed. former: the last name its agent had.
  // fresh: the pane appeared while we watched and has had no agent yet. revision: the highest one Herdr told.
  let panes = new Map();
  const gone = new Map(); // pane id -> the count at which it closed, kept until the next reply
  const ended = new Set(); // panes that closed or exited: one Herdr still lists is not a new pane
  const stamps = new Map(); // call id -> { value, time, remote }: what its row last said, and since when
  let checked = new Set(); // the open calls a read has looked for

  return {
    get loaded() { return loaded; },
    knownPanes: () => [...panes.keys()],

    /** Take before asking for a read; hand it back with the reply. */
    beginRead: (calls) => ({ count, calls: openCalls(calls).map((c) => c.id) }),

    /** Take a read's reply. `renew`: events were missed, so no earlier time stands.
     *  True when the reply and a newer event disagree on what is in a pane, so another read is due. */
    finishRead(asked, reply, at, { renew = false } = {}) {
      const agents = new Map(reply.agents.filter((a) => isId(a?.pane_id)).map((a) => [a.pane_id, a]));
      const ids = new Set([...reply.panes.map((p) => p?.pane_id).filter(isId), ...agents.keys()]);
      const revisions = new Map(reply.panes.map((p) => [p?.pane_id, p?.revision ?? 0]));
      const next = new Map();
      let unsure = false;
      for (const id of ids) {
        if ((gone.get(id) ?? 0) > asked.count) continue;
        const prev = panes.get(id);
        const agent = agents.get(id) ?? null;
        const revision = Math.max(prev?.revision ?? 0, revisions.get(id) ?? 0);
        if (prev && prev.seq > asked.count) {
          if (!sameAgent(prev.agent, agent)) unsure = true;
          else if (nameOf(prev.agent) === null) prev.agent = { ...prev.agent, name: nameOf(agent) };
          prev.revision = revision;
          next.set(id, prev);
          continue;
        }
        const same = !renew && prev && sameAgent(prev.agent, agent) && prev.agent?.agent_status === agent?.agent_status;
        next.set(id, {
          agent,
          seq: 0,
          time: same ? prev.time : at,
          former: nameOf(agent) ?? nameOf(prev?.agent) ?? prev?.former ?? null,
          fresh: agent === null && (prev ? prev.fresh : loaded && !ended.has(id)),
          revision,
        });
      }
      for (const [id, prev] of panes) {
        if (prev.seq > asked.count && !next.has(id)) { next.set(id, prev); unsure = true; }
      }
      panes = next;
      gone.clear();
      for (const id of ended) if (!ids.has(id)) ended.delete(id);
      checked = new Set([...checked, ...asked.calls]);
      if (renew) for (const [id, s] of stamps) if (!s.remote) stamps.delete(id);
      loaded = true;
      return unsure;
    },

    /** True when the event says no more than a new title: the pane's revision moved on. Notes the revision. */
    retitled(event) {
      const pane = event.kind === 'pane_updated' ? event.data.pane : null;
      const held = panes.get(pane?.pane_id);
      if (!held || !(pane.revision > held.revision)) return false;
      held.revision = pane.revision;
      return true;
    },

    /** Take one event. `changed`: a fact changed. `read`: only a read can say what is there now. */
    applyEvent(event, at, calls) {
      count += 1;
      if (event.kind === 'pane_created' || event.kind === 'pane_updated') return { changed: false, read: true };
      const id = event.data.pane_id;
      if (!isId(id)) return { changed: false, read: false };
      if (event.kind !== 'pane_agent_status_changed') { // closed or exited: neither says a status
        gone.set(id, count);
        ended.add(id);
        return { changed: panes.delete(id), read: false };
      }
      const held = panes.get(id);
      // Events of different kinds have no order between them, so a status never brings a pane back.
      const { agent: kind, agent_status } = event.data;
      if (!held?.agent) {
        if (held && agent_status !== 'unknown') held.fresh = false; // it has had an agent
        return { changed: false, read: true };
      }
      const left = kind == null ? agent_status === 'unknown' && held.agent.agent != null : kind !== held.agent.agent;
      const unnamed = nameOf(held.agent) === null && localCalls(calls).some((c) => c.pane === id);
      panes.set(id, { ...held, agent: { ...held.agent, agent_status }, seq: count, time: at });
      return { changed: true, read: left || unnamed };
    },

    /** True when an open call names a pane that does not hold its agent, and no read has looked since the call was logged. */
    needsLook(calls) {
      const agents = [...panes.values()].flatMap((p) => p.agent ?? []);
      return localCalls(calls).some((c) => !checked.has(c.id) && herdrFor(agents, c).gone);
    },

    /**
     * What the reconciler needs: `agents` (null before the first read) and `eventTimes` by call id.
     * dispatch logs a call before Herdr has its agent's name, so an agent with no name yet, and a
     * new pane with no agent yet, belong to the newest open call that names the pane.
     * A fact's time is that of its observation; one that changed gets `at`, never an earlier time.
     * A call that is not in its pane, and that no read has looked for, gets none: it is not known to be gone.
     */
    view(calls, machines, at) {
      if (!loaded) return { agents: null, eventTimes: {} };
      const callOf = new Map(localCalls(calls).filter((c) => isId(c.agent)).map((c) => [c.pane, c]));
      const agents = [];
      for (const [pane_id, { agent, time, former, fresh }] of panes) {
        const awaited = callOf.get(pane_id)?.agent ?? null;
        if (agent) agents.push({ ...agent, name: nameOf(agent) ?? (awaited === former ? null : awaited), time });
        else if (fresh && awaited) agents.push({ pane_id, name: awaited, agent_status: 'unknown', time });
      }
      const eventTimes = {};
      const open = openCalls(calls);
      for (const call of open) {
        const machine = otherMachine(call);
        const fact = herdrFor(machine ? machines[machine] : agents, call);
        if (!fact.read || (fact.gone && !machine && !checked.has(call.id))) { stamps.delete(call.id); continue; }
        const value = fact.gone ? 'gone' : fact.state;
        const prev = stamps.get(call.id);
        const seen = fact.time ?? '';
        const time = !prev ? seen || at : prev.value !== value ? at : seen > prev.time ? seen : prev.time;
        stamps.set(call.id, { value, time, remote: machine !== null });
        eventTimes[call.id] = time;
      }
      const ids = new Set(open.map((c) => c.id));
      for (const id of stamps.keys()) if (!ids.has(id)) stamps.delete(id);
      return { agents, eventTimes };
    },
  };
}

/** One request on its own connection. `onMessages` gets each batch of parsed lines; `onEnd` is
 *  called once if the connection ends before `close()`. */
function ask(socketPath, request, onMessages, onEnd) {
  let buffer = '';
  let open = true;
  const socket = net.createConnection(socketPath);
  const end = () => { if (open) { open = false; socket.destroy(); onEnd(); } };
  socket.setEncoding('utf8');
  socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
  socket.on('data', (chunk) => {
    if (!open) return;
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    const messages = lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
    if (messages.length > 0) onMessages(messages);
  });
  socket.on('error', end);
  socket.on('close', end);
  return { close() { open = false; socket.destroy(); } };
}

/**
 * The live feed: the only holder of the subscription, the reads and the pane facts.
 * - calls:    returns the parsed call log as it is now.
 * - onChange: called with the time observed when a fact or a warning changed.
 * Returns:
 * - view(machines, at): see createPaneFacts.
 * - status(): `{ loaded, dropped, doubted, warning, since }`. dropped: no subscription covers what is
 *   shown. doubted: a plain command wrote the snapshot, or a pane was updated (a rename, maybe),
 *   and no read asked for since is in yet.
 *   warning: what else is wrong, or null. since: when Herdr was last heard.
 * - recheck(plain): a file changed (`plain`: it is the snapshot, written by a plain command): make the
 *   plan again, and retry what had failed. True when a read is under way that the board should wait
 *   for (onChange follows).
 */
export function openHerdrFeed({ socketPath, calls, onChange, now = () => new Date().toISOString() }) {
  const facts = createPaneFacts();
  let closed = false;
  let ids = 0;
  let since = null;
  // Reads.
  let dirty = true; // a read is due
  let reading = null; // { asked, stream, stale, conn }: the one under way
  let readFailed = false; // the last one failed; wait for an event or a file change
  let doubted = false; // the snapshot or a pane changed, until a read asked for after it is in
  // Subscriptions, each { plan, conn }.
  let active = null; // acknowledged: the only one whose events count
  let pending = null; // asked for
  let planDue = true; // the next plan must wait for a read asked for after the last failure
  let failedPlan = null;
  let tries = MAX_TRIES;
  let dropped = false;
  let stuck = false; // the active one stands, but its replacement keeps failing

  const settle = (at, changed) => {
    if (closed) return;
    if (!reading && facts.needsLook(calls())) dirty = true;
    if (dirty && !reading && !readFailed) read();
    if (!pending && !planDue && tries > 0) {
      const plan = planSubscriptions({ calls: calls(), knownPanes: facts.knownPanes() });
      if (active && plansEqual(active.plan, plan)) stuck = false;
      else subscribe(plan);
    }
    if (changed) onChange(at);
  };

  const nudge = () => {
    readFailed = false;
    if (tries === 0) tries = 1;
    else if (active && !pending && !planDue && !dropped && !stuck) { tries = MAX_TRIES; failedPlan = null; }
  };

  function read() {
    dirty = false;
    const mine = { asked: facts.beginRead(calls()), stream: active, stale: false, conn: null };
    reading = mine;
    const finish = (reply) => {
      mine.conn.close();
      reading = null;
      const at = now();
      if (reply) {
        if (facts.finishRead(mine.asked, reply, at, { renew: dropped })) dirty = true;
        if (!dirty) doubted = false;
        since = at;
        if (!mine.stale) planDue = false;
        if (active && mine.stream === active) dropped = false;
      } else {
        dirty = true;
        readFailed = true;
        if (!active) dropped = true;
      }
      settle(at, true);
    };
    mine.conn = ask(socketPath, snapshotRequest(++ids), (messages) => {
      const reply = messages.find((m) => m?.result || m?.error)?.result?.snapshot;
      finish(Array.isArray(reply?.panes) && Array.isArray(reply?.agents) ? reply : null);
    }, () => finish(null));
  }

  function subscribe(plan) {
    const mine = { plan, conn: null };
    pending = mine;
    mine.conn = ask(socketPath, subscribeRequest(++ids, plan), (messages) => {
      const at = now();
      let changed = false;
      let heard = false; // more than new titles
      for (const message of messages) {
        if (message?.error) { fail(mine); changed = heard = true; break; } // a refused plan, or events_lost
        if (mine === pending && message?.result?.type === 'subscription_started') {
          active?.conn.close();
          active = mine;
          heard = true;
          pending = null;
          stuck = false;
          readFailed = false;
          dirty = true; // what happened before this reply was not sent
          continue;
        }
        const event = mine === active ? parseEventMessage(message) : null;
        if (!event || facts.retitled(event)) continue;
        heard = true;
        nudge();
        since = at;
        if (event.kind === 'pane_updated') doubted = true; // a rename: what is held may be wrong
        const told = facts.applyEvent(event, at, calls());
        changed ||= told.changed;
        dirty ||= told.read;
      }
      if (heard) settle(at, changed);
    }, () => { fail(mine); settle(now(), true); });
  }

  function fail(stream) {
    stream.conn.close();
    if (stream === active) { active = null; dropped = true; } else pending = null;
    tries = failedPlan && plansEqual(failedPlan, stream.plan) ? tries - 1 : MAX_TRIES - 1;
    failedPlan = stream.plan;
    if (tries === 0) { if (active) stuck = true; else dropped = true; }
    dirty = true;
    readFailed = false;
    planDue = true;
    if (reading) reading.stale = true;
  }

  settle(null, false);

  return {
    view: (machines, at) => facts.view(calls(), machines, at),
    status: () => ({
      loaded: facts.loaded,
      dropped,
      doubted,
      warning: stuck ? 'Herdr refuses the new subscription' : readFailed ? 'Herdr did not answer the last read' : null,
      since,
    }),
    recheck(plain = false) {
      nudge();
      if (plain) { doubted = true; dirty = true; }
      settle(null, false);
      return plain && facts.loaded;
    },
    close() {
      closed = true;
      for (const held of [active, pending, reading]) held?.conn.close();
    },
  };
}
