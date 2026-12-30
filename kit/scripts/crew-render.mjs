// The terminal table: one snapshot in, the board's text out.
//
// Pure: it reads the snapshot and nothing else (no file, no call log, no Herdr), so every
// reader of one snapshot sees the same table. Rows show role titles only; the agent's name,
// harness and model stay in the snapshot and off this view.
//
// Layout:
//   crew board · <host> · made <time>[ · Herdr not read]
//   crew <n> · <trend> · beside: <s> stalled, <l> lost, <n> never launched
//   <one block per lane, in lane order: its title and count, then its rows or "none">
//   Off the log (<n>): <one line per pane, from Herdr alone>
// A row reads `<role> <ticket>  <state> · <source> · <detail>`; a done line's detail drops the
// agent name it carries.

import { LANES } from './reconcile.mjs';

/** Each lane's heading on the board. */
export const LANE_TITLES = {
  waiting: 'Waiting on you',
  blocked: 'Blocked',
  working: 'Working',
  stalled: 'Stalled?',
  queued: 'Queued',
  done: 'Recent done',
};

const INDENT = '  ';
const NONE = `${INDENT}none`;

/** The ticket as the board names it: `<feature>/<file>` for a plan ticket, else as given. */
function ticketLabel(ticket) {
  if (typeof ticket !== 'string' || ticket === '') return 'no ticket';
  const m = ticket.match(/([^/]+)\/issues\/([^/]+?)(?:\.md)?$/);
  return m ? `${m[1]}/${m[2]}` : ticket;
}

/** The trend phrase, from the count kept in the previous snapshot. */
function trendText(trend, count) {
  const previous = trend?.previous;
  if (typeof previous !== 'number') return 'no earlier count';
  if (count > previous) return `rising from ${previous}`;
  if (count < previous) return `falling from ${previous}`;
  return 'flat';
}

function ageText(madeAt, at) {
  const madeMs = Date.parse(String(madeAt ?? ''));
  const atMs = typeof at === 'number' ? at : Date.parse(String(at ?? ''));
  if (!Number.isFinite(madeMs) || !Number.isFinite(atMs)) return 'age unknown';
  const secs = Math.max(0, Math.round((atMs - madeMs) / 1000));
  if (secs < 60) return `${secs}s old`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${secs % 60}s old`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m old`;
}

function header(snapshot, live) {
  const herdr = snapshot.herdr?.read === false ? ' · Herdr not read' : '';
  const wrong = live?.dropped ? 'Herdr subscription dropped' : live?.warning;
  const warning = wrong ? ` · ${wrong} (last state ${ageText(live.since ?? snapshot.madeAt, live.at)})` : '';
  const stuck = live?.error ? ` · not updated: ${live.error}` : '';
  return `crew board · ${snapshot.host} · made ${snapshot.madeAt}${herdr}${warning}${stuck}`;
}

function crewLine(snapshot) {
  const crew = snapshot.crew ?? {};
  const count = crew.count ?? 0;
  const b = crew.beside ?? {};
  return `crew ${count} · ${trendText(snapshot.trend, count)} · beside: ${b.stalled ?? 0} stalled, ${b.lost ?? 0} lost, ${b.neverLaunched ?? 0} never launched`;
}

/** A done line (`DONE <role> <name>: <line>`, or NEEDS) names its agent, and an agent's name may
 *  carry a character name. The row already shows the role, so the view drops both words; the
 *  snapshot keeps the whole line. */
const DONE_LINE_NAME = /^(DONE|NEEDS) \S+ \S+:/;
const detailText = (detail) => String(detail ?? '').replace(DONE_LINE_NAME, '$1:');

/** One row's cost, from the numbers the snapshot holds: a missing number reads "unknown", never zero. */
function costText(cost) {
  const num = (v) => (typeof v === 'number' ? v : null);
  const tokens = num(cost?.tokens);
  const usd = num(cost?.costUsd);
  const quota = num(cost?.quotaPct);
  return [
    tokens === null ? 'tokens unknown' : `tokens ${tokens}`,
    usd === null ? 'cost unknown' : `cost $${usd}`,
    quota === null ? 'quota unknown' : `quota ${quota}%`,
  ].join(' · ');
}

function rowLines(rows, showCost) {
  if (rows.length === 0) return [NONE];
  const labels = rows.map((r) => `${r.role ?? 'ticket'} ${ticketLabel(r.ticket)}`);
  const width = Math.max(...labels.map((l) => l.length));
  return rows.map((r, i) => `${INDENT}${labels[i].padEnd(width)}  ${r.state} · ${r.source} · ${detailText(r.detail)}${showCost ? ` · ${costText(r.cost)}` : ''}`);
}

function laneBlock(snapshot, lane, showCost) {
  const rows = (snapshot.rows ?? []).filter((r) => r.lane === lane);
  const lines = [`${LANE_TITLES[lane]} (${rows.length})`];
  if (lane === 'blocked' && Array.isArray(snapshot.blockedOn) && snapshot.blockedOn.length > 0) {
    lines.push(`${INDENT}${snapshot.blockedOn.map((b) => `on ${b.target}: ${b.count}`).join(' · ')}`);
  }
  return [...lines, ...rowLines(rows, showCost)];
}

function offLogBlock(offLog) {
  const panes = Array.isArray(offLog) ? offLog : [];
  const lines = [`Off the log (${panes.length}), from Herdr alone, not counted`];
  if (panes.length === 0) return [...lines, NONE];
  const width = Math.max(...panes.map((p) => p.pane.length));
  return [...lines, ...panes.map((p) => `${INDENT}${p.pane.padEnd(width)}  ${p.state} · ${p.source}`)];
}

/** The board's text for one snapshot. Same snapshot, same text. With `cost`, each row also shows its
 *  tokens, dollars and quota; the default view shows none. With `live.dropped` or a
 *  `live.warning`, the header names what is wrong and the age of the last state; with `live.error`,
 *  why the snapshot could not be made anew. */
export function renderTable(snapshot, { cost = false, live = null } = {}) {
  const lanes = Array.isArray(snapshot.lanes) && snapshot.lanes.length > 0 ? snapshot.lanes : LANES;
  const blocks = [[header(snapshot, live), crewLine(snapshot)], ...lanes.map((lane) => laneBlock(snapshot, lane, cost)), offLogBlock(snapshot.offLog)];
  return `${blocks.map((b) => b.join('\n')).join('\n\n')}\n`;
}
