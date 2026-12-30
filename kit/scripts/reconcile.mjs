// The reconciler: four sources in, one snapshot out.
//
// Pure module: it takes the ticket status lines, the parsed call log, the claim lines and
// Herdr's agent lists (this machine's, and one per other machine) as plain data, plus the
// time and the host stamp, and returns the snapshot every view reads. It reads no file, runs
// no command and asks no clock; a thin wrapper gathers the inputs.
//
// Trust order, strongest first. The first rule that fits places the row, and the row
// names it:
//   1. The ticket: `needs-info` or `ready-for-human` is the captain's turn, whatever
//      the other sources say.
//   2. The call log: an open call means someone is assigned; no `started` mark is
//      "assigned, never launched"; an open call whose pane has gone is `lost`.
//   3. The claim written under the current call: the reason, never whether. A
//      `needs-decision` or `blocked` claim names a wait and places the row; `working`,
//      `done` and `failed` claims place nothing and only fill the detail. Only a closed
//      call reaches the done lane.
//   4. Herdr's agent state, as evidence: `working` and `blocked` count; `idle` and `done`
//      say only that a turn ended; `unknown` is never read as idle.
//   An unbound claim (no call id) ranks below Herdr evidence.
//   A started builder with no claim of its own has a start claim, read from the call log:
//   `dispatch` started it, and the agent has said nothing.
//
// The snapshot:
//   { version, host, madeAt, lanes, crew, blockedOn, rows, offLog }
// - rows: one per open call, one per recently closed call, and one per ticket that waits
//   on the captain or is queued with no open call. Each row sits in one lane and carries
//   `state`, `source` (the source that placed it), `rule`, `detail` and `facts` (each
//   fact with its own source). `machine` is the saved label of the other machine a call runs
//   on, or null for this one. No row field holds a machine-local path.
// - crew: the live crew count: call rows in the working, blocked and waiting lanes whose
//   call launched and whose pane is not gone. Stalled, lost and never-launched rows are
//   counted beside it, not inside it.
// - blockedOn: a count per blocked-on target over the blocked lane, the largest first.
// - offLog: panes in this machine's Herdr agent list that no open call names, from Herdr alone.

import { openCalls, ticketMatcher } from './call-log.mjs';
import { latestClaim } from './claims.mjs';

/** How long after `started` an idle or done pane is still a fresh start, not a stall.
 *  About four seconds of `unknown` (and on one harness a brief `idle`) was seen at start,
 *  so this sits a little above that. Tuned by the real-pane check. */
export const STALL_GRACE_MS = 6000;

/** The done lane is recent only: a closed call shows for this long, */
export const RECENT_DONE_MS = 12 * 60 * 60 * 1000;
/** and the lane holds at most this many rows, the newest first. */
export const RECENT_DONE_MAX = 10;

/** The six lanes, top to bottom. */
export const LANES = ['waiting', 'blocked', 'working', 'stalled', 'queued', 'done'];
/** The lanes whose call rows count as live crew. */
export const CREW_LANES = ['waiting', 'blocked', 'working'];

/** The target a blocked row counts under when Herdr says `blocked` and no claim names one. */
export const PANE_PROMPT = 'a prompt in its pane';

const SNAPSHOT_VERSION = 1;
const CAPTAIN_STATUSES = ['needs-info', 'ready-for-human'];
const QUEUED_STATUS = 'ready-for-agent';
const HERDR_STATES = ['idle', 'working', 'blocked', 'done', 'unknown'];
const NOT_DONE_WORK = /^(refused|headless):/;
const FAILED = /^failed:/;
const NEEDS = /^\s*NEEDS\b/; // the callee stopped with a question, so the work is not done
const NO_COST = { tokens: null, costUsd: null, quotaPct: null };

const ms = (time) => Date.parse(String(time ?? ''));
const withText = (lead, text) => (text ? `${lead}: ${text}` : lead);

/** The one ticket a logged ticket text names, or null when none or several do. */
function ticketFor(matchers, logged) {
  const hits = matchers.filter((m) => m.same(logged));
  return hits.length === 1 ? hits[0].ticket : null;
}

/** The saved label of the other machine a call runs on, or null when it runs on this one.
 *  A line that records no machine (an older one) is read as this machine. */
export function otherMachine(call) {
  return call?.machine && call.machine !== 'local' ? call.machine : null;
}

const timeOr = (value) => (typeof value === 'string' && value !== '' ? value : null);

/** What Herdr shows for a call's pane, from the agent list of the machine the call runs on.
 *  `read` is false when Herdr could not say (no agent list, or the call recorded no pane); `gone` is true when the list was read and the
 *  pane is not in it under the call's agent name. A live pane whose agent has no name key yet is
 *  the call's: a slow start is open before its rename. A `name` of null is a name the live board
 *  saw dropped or never taken over, and reads as gone. `time` is when that was observed, or null: the
 *  call's own time, else the agent's, else (on this machine, as pane ids repeat between machines) the pane's. */
export function herdrFor(agents, call, eventTimes = null) {
  if (!Array.isArray(agents) || typeof call.pane !== 'string' || call.pane === '') return { read: false, gone: false, state: 'unknown', time: null };
  const held = agents.find((a) => a?.pane_id === call.pane && (call.agent == null || a.name === undefined || a.name === call.agent));
  const ofCall = timeOr(eventTimes?.[call.id]);
  const ofPane = otherMachine(call) ? null : timeOr(eventTimes?.[call.pane]);
  // The live board times every call it has looked for, so with no time the call's absence says nothing yet.
  if (!held && eventTimes && !ofCall && !ofPane) return { read: false, gone: false, state: 'unknown', time: null };
  if (!held) return { read: true, gone: true, state: 'unknown', time: ofCall ?? ofPane };
  const time = ofCall ?? timeOr(held.time) ?? ofPane;
  return { read: true, gone: false, state: HERDR_STATES.includes(held.agent_status) ? held.agent_status : 'unknown', time };
}

/** The claim to read for a call: the newest written under its id, else the newest unbound
 *  one its own agent wrote since the call opened. Null when there is neither. */
function claimFor(claims, call) {
  const bound = latestClaim(claims, call.id);
  if (bound) return { ...bound, bound: true };
  const names = [call.agent, call.name].filter((n) => typeof n === 'string' && n !== '');
  const opened = ms(call.time);
  const loose = claims.filter((c) => c.call === null && c.agent !== null && names.includes(c.agent) && ms(c.time) >= opened);
  return loose.length > 0 ? { ...loose[loose.length - 1], bound: false } : null;
}

/** The start claim of a builder, read from its `started` mark, or null.
 *  It is read only when the agent has written no claim for the call. */
function startClaim(call) {
  if (call.callee !== 'shipwright' || call.started == null) return null;
  return { state: 'working', source: 'call-log', bound: true, blockedOn: null, text: 'started by dispatch', time: call.started };
}

/** The two claims that place a row: `needs-decision` is a wait on the captain and `blocked`
 *  names what it waits on. Every other claim (`working`, `done`, `failed`) places nothing
 *  and returns null: the call log and Herdr say where the row is, the claim only why. */
function byClaim(claim) {
  const rule = (name) => (claim.bound ? `claim-${name}` : `unbound-claim-${name}`);
  const said = claim.bound ? '' : ' (unbound claim)';
  switch (claim.state) {
    case 'needs-decision':
      return { lane: 'waiting', state: 'waiting-on-captain', rule: rule('needs-decision'), source: 'claim', detail: withText(`needs a decision${said}`, claim.text) };
    case 'blocked':
      return { lane: 'blocked', state: 'blocked', rule: rule('blocked'), source: 'claim', blockedOn: claim.blockedOn, detail: withText(`blocked on ${claim.blockedOn}${said}`, claim.text) };
    default:
      return null;
  }
}

/** Place one open call: the first rule that fits, in the trust order. */
function place({ status, callFact, claim, herdr, machine, started, now, graceMs }) {
  // 1. The ticket.
  if (CAPTAIN_STATUSES.includes(status)) {
    const note = callFact === 'lost' ? ' (open call, pane gone)' : callFact === 'never-launched' ? ' (assigned, never launched)' : '';
    return { lane: 'waiting', state: 'waiting-on-captain', rule: 'ticket-waits-on-captain', source: 'ticket', detail: `ticket is ${status}${note}` };
  }
  // 2. The call log.
  if (callFact === 'never-launched') {
    return { lane: 'stalled', state: 'never-launched', rule: 'call-never-launched', source: 'call-log', detail: 'assigned, never launched' };
  }
  if (callFact === 'lost') {
    return { lane: 'stalled', state: 'lost', rule: 'call-pane-gone', source: 'call-log', detail: 'open call, pane gone' };
  }
  // 3. The claim of the current call: a wait or a block it names.
  if (claim?.bound && (claim.state === 'needs-decision' || claim.state === 'blocked')) return byClaim(claim);
  // 4. Herdr's evidence.
  if (herdr.state === 'blocked') {
    return { lane: 'blocked', state: 'blocked', rule: 'herdr-blocked', source: 'herdr', blockedOn: PANE_PROMPT, detail: `Herdr says blocked: ${PANE_PROMPT}` };
  }
  if (herdr.state === 'working') {
    const detail = !claim ? 'Herdr says working'
      : claim.state === 'working' ? withText('working', claim.text)
        : `claimed ${claim.state}, Herdr says working`;
    return { lane: 'working', state: 'working', rule: 'herdr-working', source: 'herdr', detail };
  }
  // No evidence from Herdr: the claim gives the reason, bound first, unbound last.
  if (claim) {
    const placed = byClaim(claim);
    if (placed) return placed;
  }
  // What is left is a `working`, `done` or `failed` claim, or none: the reason only.
  const unbound = claim && !claim.bound ? ' (unbound claim)' : '';
  const claimed = claim?.state === 'done' ? `claimed done${unbound}, call still open; `
    : claim?.state === 'failed' ? `claimed failed${unbound}; ` : '';
  if (herdr.state === 'unknown') {
    const why = herdr.read ? 'Herdr state unknown, which is never read as idle' : machine ? `Herdr state on ${machine} not read` : 'Herdr state not read';
    return { lane: 'working', state: 'working', rule: 'herdr-unknown', source: 'call-log', detail: withText(`${claimed}launched; ${why}`, claim?.text) };
  }
  // Herdr says idle or done: a turn ended. Fresh starts get the grace period, as two
  // timestamps compared; a start with no readable time gets none.
  const age = now - ms(started);
  if (age <= graceMs) {
    return { lane: 'working', state: 'working', rule: 'within-grace', source: 'call-log', detail: `${claimed}Herdr says ${herdr.state}, launched ${Math.max(0, Math.round(age / 1000))}s ago, inside the ${Math.round(graceMs / 1000)}s grace period${claim?.source === 'call-log' && !machine ? ', no claim since the start' : ''}` };
  }
  const detail = !claim ? `open call, pane ${herdr.state}${machine ? '' : ', no claim'}`
    : claim.source === 'call-log' ? `open call, pane ${herdr.state}${machine ? '' : ', no claim since the start'}`
    : claim.state === 'done' ? withText(`claimed done${unbound}, Herdr says ${herdr.state}, call still open`, claim.text)
      : claim.state === 'failed' ? withText(`claimed failed${unbound}, Herdr says ${herdr.state}`, claim.text)
        : `claimed working${unbound}, Herdr says ${herdr.state}`;
  return { lane: 'stalled', state: 'stalled?', rule: 'idle-after-grace', source: 'herdr', detail };
}

/** The fields every row has, from a call-log entry (or none, for a ticket-only row). */
function rowBase(kind, call, ticketPath) {
  return {
    kind,
    call: call?.id ?? null,
    ticket: ticketPath,
    role: call?.callee ?? null,
    name: call?.name ?? call?.agent ?? null,
    harness: call?.harness ?? null,
    model: call?.model ?? null,
    rung: call?.rung ?? null,
    pane: call?.pane ?? null,
    machine: otherMachine(call),
  };
}

/**
 * The snapshot. Pure.
 * - tickets: `[{ path, status }]`, the path as the repo names it (never a machine-local path).
 * - calls:   the parsed call log (`parseLog`), in file order.
 * - claims:  the parsed claim lines of every claim file (`parseClaims`); one agent's lines in file order.
 * - agents:  `herdr agent list`'s `result.agents` (`{ pane_id, name, agent_status }`), or null
 *            when Herdr could not be read; then no call is called lost.
 * - machines: `{ <label>: agents }`, the same list from each other machine asked, null for one
 *            that did not answer. A call on a machine with no list here is not read, never lost.
 * - eventTimes: `{ <call id or pane id>: ISO time }`, when each Herdr fact was observed, or null.
 *            An agent may carry its own `time`; a fact with no known time gets none.
 * - now:     the time the snapshot is made, ISO 8601 (or milliseconds).
 * - host:    the host stamp, a label and never the real hostname.
 */
export function reconcile({ tickets = [], calls = [], claims = [], agents = [], machines = {}, eventTimes = null, now, host, graceMs = STALL_GRACE_MS }) {
  if (typeof host !== 'string' || host === '') throw new Error('reconcile: needs a host stamp.');
  const nowMs = typeof now === 'number' ? now : ms(now);
  if (!Number.isFinite(nowMs)) throw new Error('reconcile: needs the time the snapshot is made.');

  const matchers = tickets.map((ticket) => ({ ticket, same: ticketMatcher(calls, ticket.path) }));
  const open = openCalls(calls);
  const rows = [];
  const hasOpenCall = new Set(); // ticket paths
  const namedPanes = new Set();

  // One row per open call.
  for (const call of open) {
    const ticket = ticketFor(matchers, call.ticket);
    if (ticket) hasOpenCall.add(ticket.path);
    const machine = otherMachine(call);
    // Pane ids repeat between machines, so a call is looked up only in its own machine's list.
    const herdr = herdrFor(machine ? machines[machine] : agents, call, eventTimes);
    if (!machine && herdr.read && !herdr.gone) namedPanes.add(call.pane);
    const callFact = call.started == null ? 'never-launched' : herdr.gone ? 'lost' : 'started';
    const claim = claimFor(claims, call) ?? startClaim(call);
    const placed = place({ status: ticket?.status ?? null, callFact, claim, herdr, machine, started: call.started, now: nowMs, graceMs });
    // Claims written on another machine stay there: say so, so a silent row is not read as "no claim".
    const unread = machine && (!claim || claim.source === 'call-log') && callFact === 'started' && placed.source !== 'ticket' ? `; claims on ${machine} not read` : '';
    rows.push({
      ...rowBase('call', call, ticket?.path ?? call.ticket),
      lane: placed.lane,
      state: placed.state,
      source: placed.source,
      rule: placed.rule,
      detail: `${placed.detail}${unread}`,
      blockedOn: placed.blockedOn ?? null,
      crew: CREW_LANES.includes(placed.lane) && callFact === 'started',
      facts: {
        ticket: { value: ticket?.status ?? null, source: 'ticket' },
        call: { value: callFact, source: 'call-log' },
        claim: claim && { value: claim.state, source: claim.source ?? 'claim', bound: claim.bound, blockedOn: claim.blockedOn, text: claim.text, time: claim.time },
        herdr: herdr.read ? { value: herdr.gone ? 'gone' : herdr.state, source: 'herdr', ...(herdr.time ? { time: herdr.time } : {}) } : null,
      },
      cost: { ...NO_COST },
    });
  }

  // Tickets no open call holds: the captain's from their status, or queued.
  for (const { path, status } of tickets) {
    if (hasOpenCall.has(path)) continue;
    const placed = CAPTAIN_STATUSES.includes(status)
      ? { lane: 'waiting', state: 'waiting-on-captain', rule: 'ticket-waits-on-captain', detail: `ticket is ${status}` }
      : status === QUEUED_STATUS
        ? { lane: 'queued', state: 'queued', rule: 'ticket-ready-no-open-call', detail: `ticket is ${status}, no open call` }
        : null;
    if (!placed) continue;
    rows.push({
      ...rowBase('ticket', null, path),
      ...placed,
      source: 'ticket',
      blockedOn: null,
      crew: false,
      facts: { ticket: { value: status, source: 'ticket' }, call: null, claim: null, herdr: null },
      cost: { ...NO_COST },
    });
  }

  // Recently closed calls: the done lane, newest first.
  const results = new Map(); // id -> its last result line
  for (const e of calls) if (e.result !== null && !NOT_DONE_WORK.test(e.result)) results.set(e.id, e);
  const recent = [...results.values()]
    .filter((e) => nowMs - ms(e.time) <= RECENT_DONE_MS)
    .sort((a, b) => ms(b.time) - ms(a.time))
    .slice(0, RECENT_DONE_MAX);
  for (const e of recent) {
    const ticket = ticketFor(matchers, e.ticket);
    rows.push({
      ...rowBase('call', e, ticket?.path ?? e.ticket),
      lane: 'done',
      state: FAILED.test(e.result) ? 'failed' : NEEDS.test(e.result) ? 'needs-answer' : 'done',
      source: 'call-log',
      rule: 'call-closed',
      detail: e.result,
      blockedOn: null,
      crew: false,
      facts: { ticket: { value: ticket?.status ?? null, source: 'ticket' }, call: { value: 'closed', source: 'call-log' }, claim: null, herdr: null },
      cost: { tokens: e.tokens ?? null, costUsd: e.costUsd ?? null, quotaPct: e.quotaPct ?? null },
      closedAt: e.time,
    });
  }

  // Lane order; inside a lane the order above stands (the sort is stable).
  rows.sort((a, b) => LANES.indexOf(a.lane) - LANES.indexOf(b.lane));

  const crewIn = (lane) => rows.filter((r) => r.crew && r.lane === lane).length;
  const callFactIs = (value) => rows.filter((r) => r.facts.call?.value === value).length;
  const crew = {
    count: rows.filter((r) => r.crew).length,
    waiting: crewIn('waiting'),
    blocked: crewIn('blocked'),
    working: crewIn('working'),
    beside: { stalled: rows.filter((r) => r.state === 'stalled?').length, lost: callFactIs('lost'), neverLaunched: callFactIs('never-launched') },
  };

  const targets = new Map();
  for (const r of rows) if (r.lane === 'blocked') targets.set(r.blockedOn, (targets.get(r.blockedOn) ?? 0) + 1);
  const blockedOn = [...targets]
    .map(([target, count]) => ({ target, count }))
    .sort((a, b) => b.count - a.count || (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));

  // Panes no open call names: from Herdr alone, counted nowhere above.
  const offLog = (Array.isArray(agents) ? agents : [])
    .filter((a) => a && typeof a.pane_id === 'string' && !namedPanes.has(a.pane_id))
    .map((a) => {
      const time = timeOr(a.time) ?? timeOr(eventTimes?.[a.pane_id]);
      return {
        pane: a.pane_id,
        name: typeof a.name === 'string' && a.name !== '' ? a.name : null,
        state: HERDR_STATES.includes(a.agent_status) ? a.agent_status : 'unknown',
        source: 'herdr',
        ...(time ? { time } : {}),
      };
    });

  return { version: SNAPSHOT_VERSION, host, madeAt: new Date(nowMs).toISOString(), lanes: [...LANES], crew, blockedOn, rows, offLog };
}
