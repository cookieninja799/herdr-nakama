// The call log: JSONL lines grouped by call id, kept in the git directory beside the
// saved briefs so worktrees share it and git never sees it.
//
// Pure module: builds and parses lines and finds open calls. No filesystem
// here; dispatch.mjs is the thin wrapper that appends.
//
// Line shape:
//   { "id", "time", "caller", "callee", "ticket", "depth", "turns", "result" }
// - id:     short random hex; all lines for a call share this id.
// - time:   ISO 8601.
// - depth:  the caller's depth. turns: the turn budget given, or null.
// - result: null while the call is open; else the done line, or a refusal
//   ("refused: ..."), or a failure ("failed: ...").
// - name:   the pane name; every line dispatch writes carries one.
// - model, provider: optional. The staffing row a pane started on, or what --log-result
//   was told; a result line copies them from its start line. Review results and the
//   builder's model are read from them (see reviewResults). Older lines have neither.
// - pane, agent: optional. The Herdr pane id and agent name a pane start recorded, so
//   --log-result knows which pane to close. Headless, refused and older lines have neither.
//   A rename appends the new agent name for the same id and pane after launch.
// - machine: optional. Where a pane start runs: the saved Herdr label, from --machine or the
//   machine overlay, or `local` for this machine. Headless and refused lines have none. An older
//   line with a pane and none ran here, or on the machine the overlay mapped its row to.
// - harness, rung, host: optional. The staffing row's harness and rung, and the host
//   label the call started on. The subscription or account name never goes in the log.
// - started: optional. The launch time on a line with result still null,
//   written once the pane really launched. A start line with no started line behind it
//   is "assigned, never launched". The started line never counts as a second call.
// - tokens, costUsd, quotaPct: on a result line only. A number, or null when the
//   harness reports none. Older result lines have none of the three.
// - ticket: the ticket's path when the writer knows it; older lines hold it as typed
//   ("27"). See ticketMatcher for how a path and a bare number match.
// - effort: optional. The reasoning effort the start line asked for, the tool set's own
//   included. Absent when the line set none (the harness's default held) and on older
//   lines, so a reader must treat it as unknown, never as low.
// - branch: optional. The branch checked out in the call's working folder when dispatch
//   wrote the line. A result line copies it. Older lines have none, and buildersOf then
//   counts that build against every branch of its ticket.
// An open call is a start line (result null) with no result line for its id.
// The open calls on a ticket are the panes the pane cap counts.

import { randomBytes } from 'node:crypto';

/** A short random id for a call. Not a UUID: the log is local, short lines are easier to read. */
export function newCallId() {
  return randomBytes(8).toString('hex');
}

/** The current time as an ISO 8601 string. */
export function now() {
  return new Date().toISOString();
}

// The optional text fields a line may carry, in the order a line writes them.
const OPTIONAL_TEXT = ['name', 'model', 'provider', 'pane', 'agent', 'harness', 'rung', 'effort', 'host', 'started', 'branch', 'machine'];
// The cost fields of a result line: a number that is not negative, or null.
const COST_FIELDS = ['tokens', 'costUsd', 'quotaPct'];

/** One log line as a JSON string. `result` is null while the call is open. */
export function buildLine({ id, time, caller, callee, ticket, depth, turns = null, result = null, name = null, model = null, provider = null, pane = null, agent = null, harness = null, rung = null, effort = null, host = null, started = null, branch = null, machine = null }) {
  const line = {
    id, time, caller, callee, ticket, depth,
    turns: turns ?? null,
    result: result ?? null,
  };
  // Every line dispatch writes carries the pane name; a line built without one
  // simply has no name field.
  if (name != null) line.name = name;
  if (model != null) line.model = model;
  if (provider != null) line.provider = provider;
  if (pane != null) line.pane = pane;
  if (agent != null) line.agent = agent;
  if (harness != null) line.harness = harness;
  if (rung != null) line.rung = rung;
  if (effort != null) line.effort = effort;
  if (host != null) line.host = host;
  if (started != null) line.started = started;
  if (branch != null) line.branch = branch;
  if (machine != null) line.machine = machine;
  return JSON.stringify(line);
}

/** Parse one line into an entry, or null when it is not a usable call-log line. */
export function parseLine(text) {
  let e;
  try {
    e = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof e !== 'object' || e === null || Array.isArray(e)) return null;
  for (const f of ['id', 'time', 'caller', 'callee', 'ticket']) {
    if (typeof e[f] !== 'string' || e[f] === '') return null;
  }
  if (!Number.isInteger(e.depth) || e.depth < 0) return null;
  if (!(e.turns === null || Number.isInteger(e.turns))) return null;
  if (!(e.result === null || typeof e.result === 'string')) return null;
  for (const f of OPTIONAL_TEXT) {
    if (e[f] !== undefined && typeof e[f] !== 'string') return null;
  }
  for (const f of COST_FIELDS) {
    if (e[f] !== undefined && e[f] !== null && !(typeof e[f] === 'number' && Number.isFinite(e[f]) && e[f] >= 0)) return null;
  }
  return e;
}

/** Parse a whole log. Broken lines are skipped, not fatal: the log is a record, not a database. */
export function parseLog(text) {
  return String(text ?? '')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(parseLine)
    .filter((e) => e !== null);
}

/** A ticket logged or asked for as a path (it has a slash), not as a bare "27" or "27-x.md". */
function isPath(ticket) {
  return String(ticket ?? '').includes('/');
}

/** A path with any leading "./" dropped, so "./docs/x.md" and "docs/x.md" are one ticket. */
function pathOf(ticket) {
  return String(ticket ?? '').replace(/^(\.\/)+/, '');
}

/** The ticket key: the leading number for "27", "027" or a path like "27-x.md", else the text as given. */
function ticketKey(ticket) {
  const base = String(ticket ?? '').split('/').pop();
  const m = /^(\d+)/.exec(base);
  return m ? String(Number(m[1])) : String(ticket ?? '');
}

/** Two tickets as logged: by path when both are paths, else by number. */
function sameLogged(a, b) {
  return isPath(a) && isPath(b) ? pathOf(a) === pathOf(b) : ticketKey(a) === ticketKey(b);
}

/** A test for "is this logged ticket the one asked for?", for one log and one asked ticket.
 *  - Asked by path: a line logged as a path matches by its path alone, so two plans that
 *    both have a ticket 27 are told apart. A legacy line that holds only a number (or a
 *    bare file name) still matches by number.
 *  - Asked by bare number: legacy lines match by number. Lines logged as a path match by
 *    number only when the log holds one path for that number; when several plans have
 *    logged that number, the bare number matches none of them. */
export function ticketMatcher(entries, ticket) {
  const key = ticketKey(ticket);
  if (isPath(ticket)) {
    const path = pathOf(ticket);
    return (logged) => (isPath(logged) ? pathOf(logged) === path : ticketKey(logged) === key);
  }
  const paths = new Set(entries.filter((e) => isPath(e.ticket) && ticketKey(e.ticket) === key).map((e) => pathOf(e.ticket)));
  return (logged) => ticketKey(logged) === key && (!isPath(logged) || paths.size === 1);
}

/** Open calls: start lines with no result line for the same id, one entry per call.
 *  A started line (same id, result still null, a `started` time) is not a second call:
 *  keep the first launch time and the latest agent name for the original pane. */
export function openCalls(entries) {
  const answered = new Set(entries.filter((e) => e.result !== null).map((e) => e.id));
  const open = new Map();
  for (const e of entries) {
    if (e.result !== null || answered.has(e.id)) continue;
    const first = open.get(e.id);
    if (first === undefined) {
      open.set(e.id, { ...e });
      continue;
    }
    if (e.started != null) first.started ??= e.started;
    if (e.pane === first.pane && e.agent) first.agent = e.agent;
  }
  return [...open.values()];
}

/** The open calls on one ticket, in file order: the panes the pane cap counts.
 *  Tickets match the way `ticketMatcher` says, and every open call counts whatever
 *  its caller or callee: the cap is on the ticket. */
export function openCallsFor(entries, ticket) {
  const same = ticketMatcher(entries, ticket);
  return openCalls(entries).filter((e) => same(e.ticket));
}

/** How many calls of a role a ticket has had: its start lines (result null), finished or not.
 *  Result, refused, failed and headless lines are not starts, so a finished call counts once;
 *  a started line shares its call's id, so a launched call counts once too.
 *  Tickets match the way `ticketMatcher` says. Pure: the log decides, never Herdr. */
export function countStarts(entries, { ticket, callee }) {
  const same = ticketMatcher(entries, ticket);
  return new Set(entries.filter((e) => e.result === null && e.callee === callee && same(e.ticket)).map((e) => e.id)).size;
}

/** For open and ended calls alike, a ticket matches the
 *  way `ticketMatcher` says, or when its logged path is another spelling of the asked file:
 *  `keyOf(logged)` says which file a logged path names (its path from the top of its worktree), or
 *  null when it cannot tell; dispatch owns that, since it reads the disk. Only path-shaped tickets
 *  are tried: a bare number is the matcher's business, not a spelling. So an older line written
 *  under a "../<worktree>/..." spelling still closes. */
function resultTicketMatcher(entries, ticket, keyOf) {
  const same = ticketMatcher(entries, ticket);
  const respelled = (logged) => isPath(ticket) && isPath(logged) && keyOf(logged) === pathOf(ticket);
  return (logged) => same(logged) || respelled(logged);
}

/** Who signed a done line, `{ role, name }`: `DONE <role> <name>: ...` or `NEEDS <role> <name>: ...`.
 *  The name is everything before the first colon on the line, however many words, as REVIEW_DONE reads it: a
 *  longer name read as no name would close the only open review.
 *  Each is null when the line does not say it; a line whose second word is no known role is free text. */
export function signerOf(text, roles) {
  const m = /^\s*(?:DONE|NEEDS)\s+([\w-]+)(?:\s+([^:\n]+):)?/.exec(String(text ?? ''));
  return m && roles.includes(m[1]) ? { role: m[1], name: m[2]?.trim() || null } : { role: null, name: null };
}

/** The call a result closes: `{ call }`, `{ call: null }` when the ticket has no call for this callee
 *  (a subagent call the caller logs itself), or `{ refusal, open }` when it cannot tell which call is
 *  meant: why, and the open calls to list.
 *  - `signed` is the name in the done line, `named` the --name flag; the flag decides when both are given.
 *    Either may be a call's name or its agent name. `caller` defaults to captain, the same way a start
 *    line with no --caller is recorded: one caller's result never closes another caller's call.
 *  - A headless run is written closed, so it is never listed as open, but it is chosen when it is the
 *    one named, or when nothing is open.
 *  - A reused name needs confirmation by --name with the agent (the call name for a headless run).
 *  - A name the log does not know still closes the only open call: a brief may give its own name.
 *    Not for a swordsman, whose line decides a landing: that is refused, and `use` is the --name
 *    that closes the call (null when the call recorded no name). A line with no name still closes it. */
export function chooseCall(entries, { ticket, callee, caller, signed = null, named = null, keyOf = () => null }) {
  const who = caller ?? 'captain';
  const same = resultTicketMatcher(entries, ticket, keyOf);
  const open = openCalls(entries).filter((e) => e.callee === callee && same(e.ticket));
  const own = open.filter((e) => e.caller === who);
  const others = open.filter((e) => e.caller !== who);
  const runs = headlessCalls(entries, { ticket, callee, caller }, same);
  const refuse = (refusal) => ({ refusal, open });
  const passCaller = (calls) => {
    const callers = [...new Set(calls.map((e) => e.caller))];
    return `pass the caller that started the call: ${callers.map((c) => `--caller ${c}`).join(' or ')}`;
  };

  const goesBy = (e, n) => n !== null && (e.name === n || e.agent === n);
  const wanted = named ?? signed;
  let hits = open.filter((e) => goesBy(e, wanted));
  // The flag is there to give an agent name, so an agent name beats a call that only shares the word.
  if (named !== null && hits.some((e) => e.agent === named)) hits = hits.filter((e) => e.agent === named);
  const mine = hits.filter((e) => e.caller === who);
  const theirs = hits.filter((e) => e.caller !== who);

  if (mine.length > 1) return refuse(`${mine.length} open calls go by ${wanted}; add --name <agent name>`);
  if (theirs.length > 0 && caller === undefined) return refuse(`${wanted} names an open call under another caller; ${passCaller(hits)}`);
  const run = runs.filter((e) => goesBy(e, wanted)).at(-1);
  let call = mine[0] ?? run;
  if (call && named !== null && !goesBy(call, signed) && open.some((e) => goesBy(e, signed))) {
    return refuse(`the line is signed ${signed}, another open call than --name ${named}`);
  }
  if (!call) {
    if (theirs.length > 0) return refuse(`${wanted} names an open call under another caller; ${passCaller(theirs)}`);
    if (open.length + runs.length === 0) return { call: null };
    if (named !== null) return refuse(`no open call goes by --name ${named}`);
    if (own.length > 1) return refuse(`${own.length} calls are open and the line names none of them; sign it with the call's name or add --name <agent name>`);
    if (others.length > 0 && (caller === undefined || own.length + runs.length === 0)) {
      return refuse(`the open call may be another caller's; ${passCaller(open)}`);
    }
    call = own[0] ?? runs.at(-1);
  }

  // Check the selected call once, whether it matched directly or by elimination.
  const use = call.agent ?? call.name ?? null;
  if (wanted === null || (named !== null && named === use)) return { call };

  // A brief may supply a third name. Review signatures gate landing, while
  // different builders routinely sign with the same shorthand.
  const started = new Set(entries.filter((e) => e.result === null || HEADLESS.test(e.result)).map((e) => e.id));
  const ended = entries.some((e) => {
    if (e.callee !== callee || e.result === null || HEADLESS.test(e.result) || !started.has(e.id)) return false;
    const checkSignature = named === null && (callee === 'swordsman' || (call.agent && call.agent === e.agent));
    return (goesBy(e, wanted) || (checkSignature && signerOf(e.result, [callee]).name === wanted)) && same(e.ticket);
  });
  if (ended) {
    const why = refuse(`a call that goes by ${wanted} has already ended, and the line may be its second`);
    if (named !== null) return refuse(`${why.refusal}; use --name ${use}`);
    return { ...why, use };
  }
  if (named === null && callee === 'swordsman' && signed !== null && !goesBy(call, signed)) {
    return { ...refuse(`no review of this ticket goes by ${signed}`), use };
  }
  return { call };
}

/** The call fields a later line for the same call copies from its start line. */
function callFields(start) {
  return { id: start.id, caller: start.caller, callee: start.callee, ticket: start.ticket, depth: start.depth, turns: start.turns };
}

/** The optional text fields of a start line that it has, in the order a line writes them. */
function optionalFields(start) {
  const out = {};
  for (const f of OPTIONAL_TEXT) if (start[f] != null) out[f] = start[f];
  return out;
}

/** The started mark for an open call: a line with the call's id, no result, and the
 *  time the pane really launched. Written once, after the run step succeeds. */
export function startedLine(start, time = now()) {
  const { id, ...call } = callFields(start);
  return { id, time, ...call, result: null, ...optionalFields(start), started: time };
}

/** A result line closing a start line: same id and call fields, a new time, the done line as result.
 *  `usage` is what the harness reported for the call; each of tokens, costUsd and quotaPct is null when not given. */
export function resultLine(start, result, time = now(), { tokens = null, costUsd = null, quotaPct = null } = {}) {
  const { id, ...call } = callFields(start);
  return {
    id, time, ...call, result,
    ...optionalFields(start),
    tokens: tokens ?? null,
    costUsd: costUsd ?? null,
    quotaPct: quotaPct ?? null,
  };
}

/** A single-line record: a refused, failed or subagent call, closed as it is written. */
export function singleLine({ caller = 'captain', callee, ticket, depth = 0, turns = null, result, name = null, model = null, provider = null }) {
  const line = { id: newCallId(), time: now(), caller, callee, ticket, depth, turns, result };
  if (name != null) line.name = name;
  if (model != null) line.model = model;
  if (provider != null) line.provider = provider;
  return line;
}

// Review results. A review is a closed line whose callee is the swordsman and whose
// done line gives the verdict and the reviewed head: `PASS <sha>` or `FAIL <sha>`
// (the role card's `DONE swordsman <name>: ` prefix is allowed before it). The model
// comes from the line. Anything else is not a verdict, so no claim in a brief,
// handoff or commit message can satisfy the land rule.
// No pattern looks for a verdict inside other text. One pattern reads the whole done line, and a swordsman result
// is that or nothing: one line of printable characters, the signer name included, with nothing before or after it.
const PRINT = String.raw`[^\p{C}\p{Zl}\p{Zp}]`; // no control, format or line-break character
const NAME = String.raw`(?=[^:]*[^:\s])[^:\p{C}\p{Zl}\p{Zp}]+`; // not only spaces
const SHA = '[0-9a-f]{7,40}';
const DONE_LINE = new RegExp('^(?:'
  + `(?:DONE swordsman ${NAME}: )?(?:PASS (?<pass>${SHA})(?: since (?<passSince>${SHA}))?`
  + `|FAIL (?<fail>${SHA})(?: since (?<failSince>${SHA}))?(?:[:] [0-9]+(?: findings?)?)?)`
  + String.raw`|NEEDS swordsman ${NAME}: (?=[^\s])${PRINT}+`
  + ')$', 'u');
// Loose on purpose: a FAIL that is not in the exact shape still blocks, since left unread a newer PASS would clear it.
const LOOSE_FAIL = /^(?:DONE swordsman [^:\n]*: *)?FAIL +([0-9a-f]{7,40})(?![0-9A-Za-z])/;
const NOT_A_RESULT = /^(refused|failed|headless):/;
// A finished build closes with the role card's done line. A `NEEDS` line, free text and the lines above are not one.
const FINISHED_BUILD = /^DONE\b/;

/** { verdict, head } (plus `since` for a delta review) from a done line, or null when it is neither an exact
 *  verdict nor a FAIL. A FAIL that is not exact may have read only a part: its `since` is its own head, which
 *  land reads as an empty range, so the FAIL counts and no later delta review can rest on it. */
export function parseReviewDone(text) {
  const line = String(text ?? '');
  const { pass, passSince, fail, failSince } = DONE_LINE.exec(line)?.groups ?? {};
  if (pass) return { verdict: 'PASS', head: pass, ...(passSince && { since: passSince }) };
  if (fail) return { verdict: 'FAIL', head: fail, ...(failSince && { since: failSince }) };
  const head = LOOSE_FAIL.exec(line.trim())?.[1];
  return head ? { verdict: 'FAIL', head, since: head } : null;
}

// Neither a verdict `land` can read nor a question (the one exact line that has no verdict).
const unreadableVerdict = (text) => parseReviewDone(text) === null && !DONE_LINE.test(String(text ?? ''));

/** Why `--log-result` must not write this done line, as a sentence, or null when it may. */
export function doneLineProblem(callee, text) {
  const own = NOT_A_RESULT.exec(String(text ?? '').trim());
  if (own) return `a done line cannot start "${own[0]}": only dispatch writes that line itself`;
  if (callee === 'swordsman' && unreadableVerdict(text)) {
    return 'the swordsman result is in a shape land cannot read. Log the done line alone: "DONE swordsman <name>: PASS <sha>", "DONE swordsman <name>: FAIL <sha>: <n>", or one line "NEEDS swordsman <name>: <question>". A delta review adds " since <earlier sha>" right after the first sha. Each sha is 7 to 40 lower-case hex characters, with no quotes';
  }
  return null;
}

/** The review results on a ticket, in file order: `readable` ones carry verdict, head
 *  and model, and the `rung` of the row that ran it (from its start line; `standard` when
 *  the line has none, so old logs keep landing); `unreadable` counts closed swordsman lines that lack any of the four.
 *  `unreadableVerdicts` lists the lines that are neither a readable verdict nor a one-line NEEDS, each as
 *  `{ result, after }`: the line, and how many readable reviews stand before it in the log.
 *  A result counts only when it closes a line dispatch wrote: an earlier start line
 *  (result null) or headless run line with the same id. A closed line with no start
 *  behind it, such as a hand-made single line, is unreadable. Open starts, refusals,
 *  failures and headless run lines are not results. */
export function reviewResults(entries, ticket) {
  const readable = [];
  let unreadable = 0;
  const unreadableVerdicts = [];
  const same = ticketMatcher(entries, ticket);
  const started = new Map(); // id -> ticket of the swordsman start or headless run line
  const rungs = new Map(); // id -> the rung that start or run line recorded
  for (const e of entries) {
    const backed = started.has(e.id) && sameLogged(started.get(e.id), e.ticket);
    if (e.callee === 'swordsman' && (e.result === null || /^headless:/.test(e.result))) started.set(e.id, e.ticket);
    if (e.callee === 'swordsman' && (e.result === null || /^headless:/.test(e.result)) && e.rung) rungs.set(e.id, e.rung);
    if (e.callee !== 'swordsman' || !same(e.ticket)) continue;
    if (e.result === null || NOT_A_RESULT.test(e.result)) continue;
    if (unreadableVerdict(e.result)) unreadableVerdicts.push({ result: e.result, after: readable.length });
    const done = parseReviewDone(e.result);
    if (done === null || !e.model || !backed) { unreadable += 1; continue; }
    readable.push({ ...done, model: e.model, provider: e.provider ?? null, rung: rungs.get(e.id) ?? e.rung ?? 'standard', time: e.time, id: e.id });
  }
  return { readable, unreadable, unreadableVerdicts };
}

const HEADLESS = /^headless:/;

/** The headless run lines for a ticket and callee that no result line has closed yet, in file order.
 *  A headless run is written closed (`headless: <path>`), so `openCalls` never sees it; this is
 *  how `--log-result` finds it. The caller defaults to captain, as in `chooseCall`. */
function headlessCalls(entries, { ticket, callee, caller }, same = ticketMatcher(entries, ticket)) {
  const who = caller ?? 'captain';
  const claimed = new Set(entries.filter((e) => e.result !== null && !HEADLESS.test(e.result)).map((e) => e.id));
  return entries.filter((e) => e.result !== null && HEADLESS.test(e.result) && !claimed.has(e.id)
    && e.callee === callee && e.caller === who && same(e.ticket));
}

/** The newest of `headlessCalls`, or null. */
export function findHeadlessCall(entries, call) {
  return headlessCalls(entries, call).at(-1) ?? null;
}

/** The builders of a ticket: the model and provider of every shipwright line that records a
 *  model and closed with a `DONE` line (fix rounds by another model included), without repeats.
 *  The sniper tests and does not build, so its lines never count; open starts, refusals,
 *  failures, headless run lines and a call that closed `NEEDS` are not finished builds. A build
 *  the navigator committed after a `NEEDS` counts through its own `DONE` line and `--model`
 *  (see dispatch.md). Empty when none is recorded.
 *  When `branch` is given, a line that records a different branch is left out; a line
 *  with no branch still counts, so old logs keep today's per-ticket behaviour. */
export function buildersOf(entries, ticket, branch) {
  const seen = new Map();
  const same = ticketMatcher(entries, ticket);
  for (const e of entries) {
    if (e.callee !== 'shipwright' || !same(e.ticket) || !e.model) continue;
    if (e.result === null || NOT_A_RESULT.test(e.result) || !FINISHED_BUILD.test(String(e.result).trim())) continue;
    if (branch && e.branch && e.branch !== branch) continue;
    seen.set(`${e.model}\u0000${e.provider ?? ''}`, { model: e.model, provider: e.provider ?? null });
  }
  return [...seen.values()];
}
