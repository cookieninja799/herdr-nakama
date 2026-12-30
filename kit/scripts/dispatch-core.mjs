// Dispatch decision logic and the shared checkout probe (filesystem supplied by the caller).
// The wrapper (dispatch.mjs) gathers inputs, calls these, and runs the Herdr steps.
// Harness details come only from the adapter contract (adapter-contract.md); no
// harness is named here.

import path from 'node:path';
import { ROLES, rowsFor, mayCall, toolSetFor } from './staffing.mjs';
import { adapterFieldProblems, rowEffortProblem, visibilityFieldProblems } from './check-adapters.mjs';

export { onPath } from './on-path.mjs';

/** The depth cap: a chain is caller, callee and one helper at most. One number, one place. */
export const MAX_DEPTH = 2;
/** The pane cap: at most this many open panes on one ticket. A safety net against a runaway loop;
 *  whether a pane is usable is PANE_FLOOR's question. One number, one place. */
export const MAX_PANES = 8;
/** The smallest turn slice a callee may be given. Null until the captain sets it after the dogfood; unset refuses nothing. */
export const SLICE_FLOOR = null;

export const USAGE = [
  'Usage:',
  '  dispatch <role> <ticket> [--row N | --model M | --harness H] [--name NAME] [--brief FILE]',
  '           [--attempt K] [--min-pane <cols>x<rows>] [--machine LABEL] [--workspace ID] [--cwd DIR] [--caller ROLE] [--depth N] [--turns N] [--floor N] [--clone [--branch NAME] | --worktree BRANCH] [--dry-run]',
  '  dispatch helmsman <ticket> --relieve AGENT --handoff FILE [--machine LABEL --workspace ID --cwd DIR] [--caller ROLE] [--brief FILE] [--dry-run]',
  '  dispatch --trust-machines local,LABEL,... | none',
  '  dispatch --check [<role>] [--row N | --model M | --harness H]',
  '  dispatch --log-result <ticket> <callee> "<done line>" [--name NAME] [--caller ROLE] [--depth N] [--turns N] [--keep-pane] [--dry-run]',
  '<ticket> is a ticket number (27) or a path to the ticket file.',
  'When several rows of a role are on one harness, --harness alone takes the row marked',
  '"preferred": true. Pick another with --row, or with --harness and --model together.',
  '--log-result closes the open call of the crew member who signed the done line',
  '(DONE or NEEDS <role> <name>: ...), however the ticket path was spelled when the call',
  'started (a ticket file has one key: its path from the top of its worktree). A line with',
  'no name closes the only open call. When it cannot tell which call is meant, it writes',
  'nothing and lists the open calls; --name <agent name> picks one. With no open call under',
  'any spelling it records a harness-subagent call the caller logs itself. It also closes',
  'the pane that call started, unless --keep-pane is given.',
].join('\n');

const VALUE_FLAGS = ['trust-machines', 'row', 'model', 'harness', 'name', 'brief', 'machine', 'workspace', 'cwd', 'worktree', 'caller', 'depth', 'turns', 'floor', 'attempt', 'branch', 'min-pane', 'relieve', 'handoff'];
const NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const WORKSPACE_PATTERN = /^[A-Za-z0-9_-]+$/;
const isText = (v) => typeof v === 'string' && v.trim() !== '';

export function parseDispatchArgs(argv) {
  const out = { check: false, logResult: false, dryRun: false, keepPane: false, clone: false, positional: [], unknown: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--check') out.check = true;
    else if (arg === '--log-result') out.logResult = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--keep-pane') out.keepPane = true;
    else if (arg === '--clone') out.clone = true;
    else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (!VALUE_FLAGS.includes(key)) out.unknown.push(arg);
      else if (eq !== -1) out[key] = arg.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) { out[key] = argv[i + 1]; i += 1; }
      else out.unknown.push(`${arg} (needs a value)`);
    } else out.positional.push(arg);
  }
  [out.role, out.ticket] = out.positional;
  // --check takes one positional (the role); --log-result takes three (ticket, callee, done line).
  const keep = out.check ? 1 : out.logResult ? 3 : 2;
  out.unknown.push(...out.positional.slice(keep));
  return out;
}

/** Problems with parsed args, as plain sentences. Empty when the call is well formed. */
export function validateDispatchArgs(args) {
  if (args['trust-machines'] !== undefined) {
    return args.unknown.length || args.positional.length || args.check || args.logResult || args.clone || args.dryRun || args.keepPane ||
      VALUE_FLAGS.some(k => k !== 'trust-machines' && args[k] !== undefined) ||
      !trustMachines(args['trust-machines'])
      ? ['use --trust-machines alone with local, comma-separated machine labels or none'] : [];
  }
  const errors = args.unknown.map((a) => `unknown argument ${a}`);
  if (args.branch !== undefined && (!args.clone || args.role !== 'swordsman' || args.check || args.logResult)) errors.push('--branch applies only to a swordsman --clone start');
  if (args.machine !== undefined && (args.check || args.logResult)) errors.push('--machine applies only to a start');
  if (args.relieve !== undefined || args.handoff !== undefined) {
    if (args.relieve === undefined) errors.push('--handoff needs --relieve AGENT, the helmsman that wrote it');
    if (args.handoff === undefined) errors.push('--relieve needs --handoff FILE, the handoff the old helmsman signed for');
    if (args.check || args.logResult || args.role !== 'helmsman') errors.push('only a helmsman start takes --relieve and --handoff');
    for (const flag of VALUE_FLAGS) if (args[flag] === '') errors.push(`--${flag} needs a value`);
    for (const flag of ['clone', 'worktree', 'name', 'attempt']) if (args[flag]) errors.push(`--relieve cannot be combined with --${flag}`);
  }
  if (args['min-pane'] !== undefined) {
    if (args.check || args.logResult) errors.push('--min-pane applies only to a start');
    if (parseMinPane(args['min-pane']) === null) errors.push('--min-pane is the smallest usable pane as <cols>x<rows>, two whole numbers of 1 or more, for example 60x15');
  }
  if (!args.logResult && args.role !== undefined && !ROLES.includes(args.role)) {
    errors.push(`unknown role ${args.role} (known: ${ROLES.join(', ')})`);
  }
  if (args.logResult) {
    const [ticket, callee, result] = args.positional;
    if (ticket === undefined) errors.push('--log-result needs a ticket');
    if (callee === undefined) errors.push('--log-result needs a callee');
    else if (!ROLES.includes(callee)) errors.push(`unknown callee ${callee} (known: ${ROLES.join(', ')})`);
    if (result === undefined) errors.push('--log-result needs the done line in quotes');
    else if (result.trim() === '') errors.push('--log-result needs the done line in quotes: an empty done line is not a result');
  } else if (!args.check) {
    if (args.role === undefined) errors.push('needs a role');
    else if (args.ticket === undefined) errors.push('needs a ticket');
  }
  if (args.row !== undefined && !/^[1-9]\d*$/.test(args.row)) errors.push('--row is a 1-based row number');
  if (args.name !== undefined && !NAME_PATTERN.test(args.name)) {
    errors.push('--name must match [a-z][a-z0-9_-]{0,31}');
  }
  if (args.caller !== undefined && args.caller !== 'captain' && !ROLES.includes(args.caller)) {
    errors.push(`unknown --caller ${args.caller} (known: captain, ${ROLES.join(', ')})`);
  }
  if (args.depth !== undefined && !/^\d+$/.test(args.depth)) errors.push('--depth is the caller\'s depth: a whole number, 0 or more');
  if (args.turns !== undefined && !/^[1-9]\d*$/.test(args.turns)) errors.push('--turns is a whole number of turns, 1 or more');
  if (args.floor !== undefined && !/^\d+$/.test(args.floor)) errors.push('--floor is the smallest turn slice allowed: a whole number, 0 or more');
  if (args.attempt !== undefined && !/^[1-9]\d*$/.test(args.attempt)) errors.push('--attempt is the 1-based number of a best-of-N attempt');
  if (args.row !== undefined && (args.model !== undefined || args.harness !== undefined)) {
    errors.push('--row cannot be combined with --model or --harness');
  }
  return errors;
}

/** The ticket number in "27" or an issue file name like "27-dispatch.md"; null if none. */
export function ticketNumber(ticket) {
  const base = String(ticket ?? '').split('/').pop();
  const m = /^(\d+)(?:-.*)?(?:\.md)?$/.exec(base);
  return m ? m[1] : null;
}

/** The name a nakama runs under: --name, else ticket-<NN>, else the role. */
export function defaultName({ name, ticket, role }) {
  if (name) return name;
  const n = ticketNumber(ticket);
  return n ? `ticket-${n}` : role;
}

/**
 * Pick the staffing row. Default is the first row of the role (file order).
 * --row N is 1-based; --model and --harness narrow the list and must leave exactly one row,
 * except that --harness alone takes the one row marked preferred among several.
 */
export function selectRow(staffing, role, { row, model, harness } = {}) {
  const rows = rowsFor(staffing, role);
  if (rows.length === 0) return { error: `role ${role} has no rows in the staffing file` };
  if (row !== undefined) {
    const picked = rows[Number(row) - 1];
    if (!picked) return { error: `role ${role} has ${rows.length} row(s); --row ${row} is out of range` };
    return { row: picked, index: Number(row) - 1 };
  }
  if (model === undefined && harness === undefined) return { row: rows[0], index: 0 };
  const matches = rows
    .map((r, index) => ({ row: r, index }))
    .filter((c) => (model === undefined || c.row.model === model) && (harness === undefined || c.row.harness === harness));
  if (matches.length === 0) {
    return { error: `no ${role} row matches${model ? ` model ${model}` : ''}${harness ? ` harness ${harness}` : ''}` };
  }
  if (matches.length > 1) {
    const harnessOnly = model === undefined;
    const preferred = harnessOnly ? matches.filter((c) => c.row.preferred === true) : [];
    if (preferred.length === 1) return preferred[0];
    const list = matches.map(({ row: r, index }) => {
      const pairs = rows.filter((o) => o.harness === r.harness && o.model === r.model).length;
      return pairs === 1
        ? `--row ${index + 1} or ${printableCommand(['--harness', r.harness, '--model', r.model])}`
        : `--row ${index + 1} (${r.harness} ${r.model})`;
    }).join('; ');
    const hint = harnessOnly ? '. Or mark one of them "preferred": true in the staffing file, so --harness alone takes it' : '';
    return { error: `${matches.length} ${role} rows match; pick one with --row or its exact selectors: ${list}${hint}` };
  }
  return matches[0];
}

/**
 * The Herdr workspace to place the pane in. Never guessed: it comes from --workspace,
 * HERDR_WORKSPACE_ID, or the workspace part of HERDR_PANE_ID (for example "w1" from "w1:p3").
 * No source, or sources that disagree, is an error that says what to set.
 */
export function resolveWorkspace({ flag, env = {} } = {}) {
  const sources = [];
  if (flag) sources.push({ from: '--workspace', id: flag });
  if (env.HERDR_WORKSPACE_ID) sources.push({ from: 'HERDR_WORKSPACE_ID', id: env.HERDR_WORKSPACE_ID });
  const pane = String(env.HERDR_PANE_ID ?? '');
  if (pane.includes(':')) sources.push({ from: 'HERDR_PANE_ID', id: pane.split(':')[0] });
  if (sources.length === 0) {
    return {
      error: 'cannot tell which Herdr workspace to use. Pass --workspace <id> (see `herdr workspace list`) or run dispatch from a pane inside the workspace. Dispatch never guesses: a guess puts the nakama in the wrong workspace.',
    };
  }
  const ids = [...new Set(sources.map((s) => s.id))];
  if (ids.length > 1) {
    const detail = sources.map((s) => `${s.from}=${s.id}`).join(', ');
    return { error: `the workspace is ambiguous (${detail}). Make them agree: unset the one that is wrong, or pass the right --workspace.` };
  }
  if (!WORKSPACE_PATTERN.test(ids[0])) return { error: `workspace id "${ids[0]}" is not a valid Herdr id` };
  return { workspace: ids[0], from: sources[0].from };
}

/** A pane Herdr reports must live in the workspace we asked for. */
export function paneInWorkspace(paneId, workspace) {
  return String(paneId ?? '').split(':')[0] === workspace;
}

/**
 * Decide whether a call may start. Pure. `depth` is the caller's depth (default 0); the call is
 * at depth+1, except a call to the helmsman, which stays at the caller's depth.
 * `floor` is the turn-slice floor (default SLICE_FLOOR; null means unset, nothing refused).
 * Returns { ok, caller, depth (the call's), problems } with every problem a plain sentence
 * that names the next step.
 */
export function decideCall({ staffing, caller = 'captain', callee, depth = 0, turns, floor = SLICE_FLOOR }) {
  const problems = [];
  const callDepth = callee === 'helmsman' ? depth : depth + 1;
  if (!mayCall(staffing, caller, callee)) {
    if (callee === 'navigator') {
      problems.push(`${caller} may not call the navigator; nobody does. Return NEEDS to your caller with the question instead.`);
    } else if (callee === 'helmsman') {
      problems.push(`${caller} may not call the helmsman; only the navigator or the captain starts one. Return NEEDS to your caller instead.`);
    } else {
      const allowed = staffing?.calls?.[caller] ?? [];
      problems.push(`${caller} may not call ${callee}. ${caller} may call: ${allowed.length ? allowed.join(', ') : 'nobody'}. Call one of those, or return NEEDS to your caller.`);
    }
  }
  if (callDepth > MAX_DEPTH) {
    problems.push(`a call at depth ${callDepth} is past the cap of ${MAX_DEPTH}. Do the work yourself only if it is your own job or has no listed role. Otherwise return NEEDS to your caller.`);
  }
  if (floor !== null && floor !== undefined && turns !== undefined && Number(turns) < floor) {
    problems.push(`a slice of ${turns} turns is under the floor of ${floor}. If it is your own job or has no listed role, do the work yourself or ask for more budget. Otherwise ask for more budget or return NEEDS.`);
  }
  return { ok: problems.length === 0, caller, depth: callDepth, problems };
}

/**
 * Decide whether another pane may open on a ticket. Pure. `open` is the ticket's
 * open calls (start lines with no result line), whatever their caller or callee.
 * Returns { ok, cap, holders, problems }; each holder is one plain sentence naming
 * the callee, the caller and the pane, and the refusal names the cap and the next step.
 */
export function decidePaneCap({ open, cap = MAX_PANES }) {
  const holders = open.map((e) => `${e.callee} called by ${e.caller}${e.name ? ` (pane ${e.name})` : ''}`);
  if (open.length < cap) return { ok: true, cap, holders: [], problems: [] };
  return {
    ok: false,
    cap,
    holders,
    problems: [
      `the ticket already has ${open.length} open panes, at the cap of ${cap} (${holders.join('; ')}). `
      + `Wait for one pane to return its done line, then log its result with `
      + `dispatch --log-result <ticket> <callee> "<done line>" --caller <the pane's caller> to free a slot.`,
    ],
  };
}

/** The caller, depth and turn-slice lines a callee must see. Empty without a caller. */
export function callLines({ role, caller, callDepth, turns }) {
  const lines = [];
  if (caller) lines.push(`Caller: ${caller} (depth ${callDepth - (role === 'helmsman' ? 0 : 1)}); this call is at depth ${callDepth}.`);
  if (turns) lines.push(`Turn slice: ${turns} turns, out of your caller's remaining budget. If you run out, return NEEDS with your partial state in a file.`);
  return lines;
}

/** Text of a minimal brief, written when no brief file is given. Adds the ticket, branch, caller, depth and turn slice. */
export function buildBrief({ role, ticketPath, branch, base, caller, callDepth, turns, card = `docs/agents/roles/${role}.md` }) {
  const lines = [`You are the ${role}: read your card at ${card}.`];
  if (ticketPath) lines.push(`Ticket: ${ticketPath}${branch ? `, on branch ${branch}` : ''}.`);
  if (role === 'swordsman' && base) lines.push(`Base: ${base}. Review both axes: Standards and Spec.`);
  lines.push(...callLines({ role, caller, callDepth, turns }));
  return `${lines.join('\n')}\n`;
}

/**
 * The adapter's `reviewPrompt` line for a review start, with {commands} filled from the allow list of the settings
 * file it names (`read` takes the path under the adapters folder). No line for another start or without the field.
 */
export function reviewPromptLines(adapter, role, row, read) {
  const set = adapter?.reviewPrompt;
  if (set === undefined || !toolSetFor(role, row)?.startsWith('review')) return [];
  if (!isText(set?.text) || !set.text.includes('{commands}') || !isText(set.allowFrom)) {
    throw new Error('reviewPrompt needs a text holding {commands} and an allowFrom path');
  }
  const allow = JSON.parse(read(set.allowFrom))?.permissions?.allow;
  const commands = (Array.isArray(allow) ? allow : []).flatMap((rule) => /^command\((.*)\)$/.exec(rule)?.[1] ?? []);
  if (commands.length === 0) throw new Error(`no allowed command in ${set.allowFrom}`);
  return [set.text.split('{commands}').join(commands.join(', '))];
}

/** The prompt sent at start: points at the role card and the brief file. `extra` lines (the call lines, when the brief is the caller's own file) are added before the done-line rule. Optional `voice` is the persona file's `Voice:` line; when set, it and one first-reply sentence sit before the role-card sentence. */
export function buildPrompt({ role, name, briefPath, briefText, extra = [], card = `docs/agents/roles/${role}.md`, voice }) {
  // `briefText` hands the brief over inline: a headless reviewer then reads nothing outside its workspace.
  const brief = briefText === undefined
    ? `Read your role card at ${card}, then read your brief at ${briefPath} and do what it says.`
    : `Read your role card at ${card}, then do what your brief says. Your brief:\n${String(briefText).trim()}\n(end of brief)`;
  const voiceLine = typeof voice === 'string' ? voice.trim() : '';
  const voiceText = voiceLine.startsWith('Voice:') ? voiceLine.slice('Voice:'.length).trim() : voiceLine;
  const voiced = voiceLine === '' ? [] : [
    voiceLine.startsWith('Voice:') ? voiceLine : `Voice: ${voiceLine}`,
    `Your voice: ${voiceText} Make your first reply in this voice; done lines, commits and ticket comments stay plain.`,
  ];
  return [
    `You are the ${role}, started as ${name}.`,
    ...voiced,
    brief,
    ...extra,
    ...(toolSetFor(role) === 'build' ? [
      'Run what the sandbox allows, do not ask to run anything outside it, and name each skipped check and why in your done line.',
      'If the commit hook cannot run, leave the work staged and say so in the done line. Never skip the hook.',
    ] : []),
    "If the order is unclear, not possible or a bad plan, stop and return `NEEDS` with the reason and a suggested fix, as the 'Push back' rule under Calls in the roles README says.",
    role === 'swordsman'
      ? `End your report with one done line, where <sha> is the head you reviewed: "DONE ${role} ${name}: PASS <sha>" or "DONE ${role} ${name}: FAIL <sha>: <finding count>" or "NEEDS ${role} ${name}: <question>".`
      : `End your report with one done line: "DONE ${role} ${name}: <one line>" or "NEEDS ${role} ${name}: <question>".`,
  ].join(' ');
}

/** The pane label: agent name, job, model, rung. */
export function paneLabel({ name, role, row }) {
  return [name, role, row.model, row.rung].filter(Boolean).join(' ');
}

/**
 * The what of a ticket: a lowercase feature code plus the ticket number, from a path like
 * docs/plans/<feature>/issues/<NN>-<slug>.md. The code is the initials of a hyphenated
 * folder, or the first two characters of a one-word folder. Null when the path is not a ticket file.
 */
export function featureCode(ticketPath) {
  const m = /([^/]+)\/issues\/(\d+)(?:-([^/]*?))?(?:\.md)?$/.exec(String(ticketPath ?? ''));
  if (!m) return null;
  const [, feature, number, slug] = m;
  const code = codeOf(feature);
  return { feature, code, number, slug: slug ?? '', what: `${code}${number}` };
}

function codeOf(feature) {
  const words = feature.toLowerCase().split('-').filter(Boolean);
  return words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] ?? '').slice(0, 2);
}

/** Feature folders that share a code, as [{ code, features }]. Empty when every code is distinct. */
export function featureCodeClashes(features) {
  const byCode = new Map();
  for (const f of features) byCode.set(codeOf(f), [...(byCode.get(codeOf(f)) ?? []), f]);
  return [...byCode].filter(([, list]) => list.length > 1).map(([code, list]) => ({ code, features: list }));
}

/** An explicit card nickname wins over a private persona heading and the job name. */
export function whoFor(cardText, role, persona) {
  const m = /^Nickname:[ \t]*(.+?)[ \t]*$/m.exec(String(cardText ?? ''))
    ?? /^# [^\r\n]+ — (.+)/.exec(persona ?? '');
  const word = m ? m[1].toLowerCase().replace(/[^a-z0-9]+/g, '') : '';
  return word || role;
}

/** How long to wait for Herdr to report an agent in a new pane, and how often to ask. */
export const AGENT_DETECT_TIMEOUT_MS = 30000;
export const AGENT_POLL_MS = 500;

// After the start: what became of the agent that the start line launched.
/** How long to wait for a started agent to work, wait at a box or go away. Some harnesses read idle for seconds first. */
export const WORK_TIMEOUT_MS = 30000;
/** How long `blocked` must hold: a question just answered can still show as blocked for a moment. */
export const BLOCKED_SETTLE_MS = 2000;
/** How long one Herdr call may take when a start's verdict or its `failed:` line waits on it. */
export const HERDR_CALL_TIMEOUT_MS = 5000;
const AGENT_STATES = ['idle', 'working', 'blocked', 'done', 'unknown'];

/**
 * One `herdr agent get` result as a state: Herdr's own word, 'gone' when it has no such agent, 'none' when its
 * answer holds no state at all, and 'unknown' for anything else. A Herdr that could not be asked is never 'gone'.
 */
export function agentState({ status, stdout, stderr }) {
  let answer;
  try { answer = JSON.parse((status === 0 ? stdout : stderr || stdout) ?? ''); } catch { return 'unknown'; }
  if (status !== 0) return answer?.error?.code === 'agent_not_found' ? 'gone' : 'unknown';
  const state = answer?.result?.agent?.agent_status;
  if (state === undefined) return 'none';
  return AGENT_STATES.includes(state) ? state : 'unknown';
}

/**
 * What a start came to: 'started', 'blocked', 'gone' or 'unconfirmed', or null to ask again.
 * reads and heldMs: how many reads in a row gave this state, and for how long. expired: the limit is reached.
 * One missing read is not a gone agent, because a false one would close a working remote pane. The limit changes
 * neither rule: a `gone` or `blocked` it cuts short is 'unconfirmed'.
 */
export function judgeStart({ state, reads, heldMs, expired }) {
  if (state === 'working' || state === 'done') return 'started';
  if (state === 'none') return 'unconfirmed';
  if (state === 'gone' && reads >= 2) return 'gone';
  if (state === 'blocked' && heldMs >= BLOCKED_SETTLE_MS) return 'blocked';
  return expired ? 'unconfirmed' : null;
}

const PANE_TAIL_LINES = 14;
/** The last rows with text in a pane read, for a person to see why a start did not work. */
export function lastLines(text) {
  return String(text ?? '').split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim() !== '').slice(-PANE_TAIL_LINES).join('\n');
}
const AGENT_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

/** Null when Herdr accepts the agent name; else a sentence naming it. */
export function agentNameProblem(name) {
  return AGENT_NAME_PATTERN.test(name) ? null : `agent name "${name}" must match [a-z][a-z0-9_-]{0,31}; shorten the role card's Nickname or the feature folder name`;
}

// Remove only the overlap at the join, keeping the spelling of the remaining words.
function joinLabel(left, right, separator) {
  const end = left.toLowerCase().match(/[^-_\s]+/g) ?? [];
  const start = [...right.matchAll(/[^-_\s]+/g)];
  for (let n = Math.min(end.length, start.length); n > 0; n--) {
    if (end.slice(-n).every((word, i) => word === start[i][0].toLowerCase())) {
      return n === start.length ? left : left + separator + right.slice(start[n].index);
    }
  }
  return left + separator + right;
}

/**
 * Tab label, pane label and agent name for one start. An attempt of best-of-N is blind:
 * no model or harness in any of the three until the pick, unless revealed is set.
 * `earlier` is how many calls of this role the ticket has had (from the call log): a plain call
 * after the first gets `-<earlier + 1>` on the agent name only. An attempt keeps its `-<k>`.
 * The helmsman runs the whole wave, so its tab is `<what> <slug> · helm`, never its crew's label.
 */
export function handles({ what, who, slug, row, attempt, revealed = false, earlier = 0, role, numbered = false }) {
  const k = attempt === undefined ? null : String(attempt);
  const showModel = k === null || revealed;
  const join = numbered ? (a, b, sep) => a + sep + b : joinLabel;
  const tab = k === null
    ? join(what, slug, ' ') + (role === 'helmsman' ? ' · helm' : '')
    : join(what, who, ' ') + ' ' + k + (revealed ? ' · ' + row.model : '');
  const pane = (showModel ? join(who, row.model, ' · ') : who) + (k === null ? '' : ' ' + k);
  const suffix = k ?? (earlier > 0 ? earlier + 1 : null);
  const tail = suffix === null ? '' : '-' + suffix;
  // planTab needs the full ticket prefix. Shorten only a default job name.
  const stem = join(what, who, '-');
  const agent = (numbered && who === role ? stem.slice(0, 32 - tail.length) : stem) + tail;
  return { tab: tab.toLowerCase(), pane, agent: agent.toLowerCase() };
}

// Keep the first choice intact. Only shorten the stem to fit a retry suffix.
export function* agentCandidates(name, count) {
  yield name;
  const stem = count === 1 ? name : name.slice(0, -String(count).length - 1);
  for (let offset = 1; offset < 5; offset++) {
    const suffix = '-' + (count + offset);
    yield stem.slice(0, 32 - suffix.length) + suffix;
  }
}

/**
 * The one refusal text for a role's tool set: null when the adapter defines it as a plain
 * argument list, else the sentence saying what to add or fix. Shared by launchProblems and
 * buildStartCommand so the wording lives in one place.
 */
function toolSetRefusal(adapter, row, toolSet, role) {
  const entry = adapter.toolSets?.[toolSet];
  const name = adapter.harness ?? row.harness;
  if (entry === undefined) {
    return `adapter ${name} defines no "${toolSet}" tool set, which the ${role} needs; add toolSets.${toolSet} to its adapter.json, or use a row on another adapter`;
  }
  if (!Array.isArray(entry)) {
    if (headlessObject(adapter, role, row) !== null) {
      if (row.headless !== true) {
        return `tool set "${toolSet}" of adapter ${name} is a headless start shape, which runs only as a named opt-in; move it to toolSets.${toolSet}-headless, make toolSets.${toolSet} an argument list, and set "headless": true on a ${role} row that must run with no pane`;
      }
      return `tool set "${toolSet}" of adapter ${name} is a headless start shape; the ${role} cannot start in a pane from it (a headless run starts with no pane)`;
    }
    return `tool set "${toolSet}" of adapter ${name} must be an argument list or a headless start object ({ "headless": true, "reason": "...", "args": [...] }); fix toolSets.${toolSet} in its adapter.json`;
  }
  return null;
}

/**
 * A tool set's words with this start's own values filled in: {permissionProfile}, a profile name, and
 * {tempFolder}, a path as a quoted string. {claimFolder} is quoted too, unless it is the whole word: then it is
 * the bare path, an argument of its own. {adapterDir} is always bare. A value not given stays as it is. One pass
 * fills them all, so a path that holds a token's text is never filled in turn. Pure.
 */
export function fillStartValues(words, values) {
  return words.map((word) => word.replace(/\{(permissionProfile|tempFolder|claimFolder|adapterDir)\}/g, (token, name) => {
    const value = values[name];
    if (value === undefined) return token;
    return name === 'tempFolder' || (name === 'claimFolder' && word !== token) ? JSON.stringify(value) : value;
  }));
}

/** The words of the tool set a row starts with: its argument list, or a headless shape's. Empty without one. */
function toolSetWords(adapter, role, row) {
  const entry = adapter?.toolSets?.[toolSetFor(role, row)];
  const words = Array.isArray(entry) ? entry : entry?.args;
  return Array.isArray(words) ? words : [];
}

/** Whether this start's tool set holds `token`, such as `{claimFolder}`. */
export function toolSetNames(adapter, role, row, token) {
  return toolSetWords(adapter, role, row).some((word) => word.includes(token));
}

/**
 * The warning for a start whose tool set limits writes and cannot name the claim folder as the one writable path:
 * dispatch then writes the claim. Null when the set names it, or limits no writes (build, coordinate, none).
 */
export function claimWarning(adapter, row, role) {
  const set = toolSetFor(role, row);
  if (set !== 'read-only' && !set?.startsWith('review')) return null;
  if (toolSetNames(adapter, role, row, '{claimFolder}')) return null;
  return `adapter ${adapter.harness ?? row.harness} cannot name the claim folder as its one writable path, so the ${role} starts as before and dispatch writes one working claim for it`;
}

/** The headless start shape a call runs with: null unless the row opts in with `headless: true`. */
export function headlessShape(adapter, role, row) {
  return row?.headless === true ? headlessObject(adapter, role, row) : null;
}

/** The headless start object ({ headless: true, reason, args, command? }) in the tool set the row selects, or null when it is a plain list or absent. */
function headlessObject(adapter, role, row) {
  const set = toolSetFor(role, row);
  const entry = set === null ? undefined : adapter?.toolSets?.[set];
  return entry !== null && typeof entry === 'object' && !Array.isArray(entry) && entry.headless === true ? entry : null;
}

/**
 * The headless command from the adapter: the shape's own command or the adapter's start command,
 * with {model}, {backend}, {prompt} and, when the caller passes a directory, {adapterDir} filled in.
 * Refuses an argument still holding a {...} token.
 */
export function buildHeadlessCommand(adapter, row, prompt, role, adapterDir = null) {
  const shape = headlessObject(adapter, role, row); // whether the call runs headless is headlessShape's decision
  if (shape === null) throw new Error(`the ${role} has no headless start shape in adapter ${adapter?.harness ?? row.harness}`);
  const backend = isText(row.backend) ? row.backend : null;
  const args = shape.args.map((a) => {
    let rest = a.split('{model}').join('').split('{prompt}').join('');
    if (backend !== null) rest = rest.split('{backend}').join('');
    if (adapterDir !== null) rest = rest.split('{adapterDir}').join('');
    const unfilled = rest.match(/\{[^{}]+\}/);
    if (unfilled) throw new Error(`headless argument still holds unfilled token ${unfilled[0]}; cannot start until it is filled`);
    let out = a.split('{model}').join(row.model);
    if (backend !== null) out = out.split('{backend}').join(backend);
    if (adapterDir !== null) out = out.split('{adapterDir}').join(adapterDir);
    return out.split('{prompt}').join(prompt);
  });
  return { command: isText(shape.command) ? shape.command : adapter.start.command, args };
}

const textList = (v) => (Array.isArray(v) && v.length > 0 && v.every(isText) ? v : null);

/** Problems with the output declaration of a headless shape, as plain sentences; empty when it can be read. */
export function outputDeclarationProblems(output) {
  const problems = [];
  if (output === null || typeof output !== 'object' || Array.isArray(output) || textList(output.answer) === null) {
    return ['declares no output shape: add output.answer (the JSON keys that hold the answer) to the headless tool set'];
  }
  if (output.status !== undefined && (!isText(output.status?.key) || textList(output.status?.ok) === null)) problems.push('output.status needs a key and a non-empty ok list');
  for (const k of ['errorFlags', 'errorTexts', 'denials']) {
    if (output[k] !== undefined && textList(output[k]) === null) problems.push(`output.${k} must be a non-empty list of JSON keys`);
  }
  if (output.stderrDenied !== undefined) {
    try { new RegExp(output.stderrDenied); } catch { problems.push('output.stderrDenied must be a valid regular expression'); }
  }
  return problems;
}

/**
 * Whether a finished headless run counts as a result. Pure. The harness's result shape is
 * a fact the adapter declares (`output` on the headless tool set): the answer keys, the
 * status key and its ok values, error flags and texts, denial lists, and a stderr pattern
 * for denials that never reach the JSON. Fail closed: no usable declaration, output that
 * is not one JSON object, or any error or denial signal means the run failed.
 */
export function judgeHeadlessRun({ status, stdout, stderr = '', output }) {
  const bad = outputDeclarationProblems(output);
  if (bad.length > 0) return { ok: false, answer: '', problems: bad.map((p) => `adapter ${p}`) };
  const problems = [];
  let answer = '';
  let json = null;
  try { json = JSON.parse(String(stdout ?? '')); } catch { /* reported below */ }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    problems.push('the output is not a JSON object, so its shape is unknown');
  } else {
    answer = output.answer.map((k) => json[k]).find((v) => typeof v === 'string') ?? '';
    if (output.status !== undefined) {
      const seen = json[output.status.key];
      if (seen === undefined) problems.push(`the output has no ${output.status.key}, so its shape is unknown`);
      else if (!output.status.ok.includes(seen)) problems.push(`the run reported ${output.status.key} ${JSON.stringify(seen)}`);
    }
    for (const k of output.errorFlags ?? []) if (json[k] === true) problems.push(`the run reported an error (${k})`);
    for (const k of output.errorTexts ?? []) {
      const v = json[k];
      if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)) problems.push(`the run reported an error: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
    }
    const denied = (output.denials ?? []).reduce((n, k) => n + (Array.isArray(json[k]) ? json[k].length : 0), 0);
    if (denied > 0) problems.push(`the run had ${denied} denied action${denied === 1 ? '' : 's'}; the review is incomplete. Widen the reviewer's allow list or name the allowed commands in the prompt, then run it again`);
    if (answer.trim() === '') problems.push('the run gave an empty answer');
  }
  if (status !== 0) problems.push(`the harness exited with exit ${status}`);
  if (isText(output.stderrDenied) && new RegExp(output.stderrDenied).test(String(stderr ?? ''))) {
    problems.push('the harness reported on stderr that an action was denied; the review is incomplete');
  }
  return { ok: problems.length === 0, answer, problems };
}

/**
 * The adapter directory a start argument's {adapterDir} token names, relative to the repo root:
 * `kit/adapters` in a source repo (kit/adapters present, scripts/adapters absent), else the
 * installed `scripts/adapters`. Pure: the caller says what exists.
 */
export function adapterDirFor({ kitAdapters, scriptsAdapters }) {
  return kitAdapters && !scriptsAdapters ? 'kit/adapters' : 'scripts/adapters';
}

/** Whether this start can carry the row's effort: the adapter says how, and the start is in a pane. */
function takesEffort(adapter, row) {
  return Boolean(adapter?.effort) && row?.headless !== true;
}

/** The arguments that set the row's effort; none when the row has none or this start cannot carry it. */
function effortArgs(adapter, row) {
  if (!isText(row?.effort) || !takesEffort(adapter, row)) return [];
  return adapter.effort.args.map((a) => a.split('{effort}').join(row.effort));
}

/** One line saying a row's effort goes unused, or null. */
export function effortIgnored(adapter, row, role) {
  if (!isText(row?.effort) || takesEffort(adapter, row)) return null;
  return `adapter ${row.harness} takes no effort for this ${role} start, so effort "${row.effort}" is ignored and the row starts as it would without one`;
}

/** The variable that would outrank the effort arguments, set to the same level on the pane. Empty without one. */
export function effortEnv(adapter, row) {
  return adapter?.effort?.env && effortArgs(adapter, row).length ? { [adapter.effort.env]: row.effort } : {};
}

/**
 * The pane start line's words in order, each { word, from }: 'start' for the adapter's own arguments, 'toolSet'
 * for the tool set put in place of {toolset}, and 'done' for words that need no filling (the build folders, then
 * the row's effort). Tokens are still in the words. The start command and the logged effort both read this list.
 */
function startWords(adapter, row, role, buildDirs = []) {
  const toolSet = toolSetFor(role, row);
  const from = (kind) => (word) => ({ word, from: kind });
  return adapter.start.args.flatMap((a) => {
    if (a !== '{toolset}' || toolSet === null) return [{ word: a, from: 'start' }];
    const refusal = toolSetRefusal(adapter, row, toolSet, role);
    if (refusal !== null) throw new Error(refusal);
    const dirs = toolSet === 'build' && adapter.buildDirectoryFlag ? buildDirs.flatMap((dir) => [adapter.buildDirectoryFlag, dir]) : [];
    // The row's effort goes after the tool set, which may set an effort of its own: the last one wins.
    return [...adapter.toolSets[toolSet].map(from('toolSet')), ...[...dirs, ...effortArgs(adapter, row)].map(from('done'))];
  });
}

/** The effort a start asks for: the last one on its line, whether from the start line, the tool set or
 *  the row. Null when nothing on the line sets one, so the harness's own default (not known here) holds. */
export function effortUsed(adapter, row, role) {
  if (!adapter?.effort) return null;
  const words = headlessObject(adapter, role, row)?.args ?? startWords(adapter, row, role).map((w) => w.word);
  const shape = adapter.effort.args;
  let used = null;
  for (let i = 0; i + shape.length <= words.length; i++) {
    for (const level of adapter.effort.levels) {
      if (shape.every((a, k) => a.split('{effort}').join(level) === words[i + k])) used = level;
    }
  }
  return used;
}

/**
 * Whether the doctor is a step above the builders of its ticket. Pure. Compares only the same model: the kit
 * does not rank models. `builders` are call-log lines; one with no `effort` is unknown.
 * Returns { warning } when the doctor is no stronger, { note } when that cannot be told, else {}.
 */
export function checkDoctor({ row, effort, levels = [], builders }) {
  const same = builders.filter((b) => b.model === row.model && (b.provider == null || b.provider === row.provider));
  if (same.length === 0) return {};
  const next = 'Pick a row with a higher effort, then a stronger model, then a different model';
  const mine = levels.indexOf(effort);
  if (mine < 0) {
    return { warning: `the doctor runs the builder's model (${row.model}) and its own effort is not known, so it may be no stronger than the builder. ${next}. Starting anyway.` };
  }
  const top = same.reduce((a, b) => (levels.indexOf(b.effort) > levels.indexOf(a.effort) ? b : a));
  if (levels.indexOf(top.effort) >= mine) {
    return { warning: `the doctor (${row.model}, ${effort}) is no stronger than the ticket's builder (${top.model}, ${top.effort}). ${next}. Starting anyway.` };
  }
  if (same.some((b) => !levels.includes(b.effort))) {
    return { note: `the doctor runs the builder's model (${row.model}) at ${effort}; the builder's effort is not recorded, so check that this is a step up.` };
  }
  return {};
}

/**
 * The start command from the adapter, with {model}, {backend}, {adapterDir} and {prompt} filled in.
 * {adapterDir} is filled only when the caller passes the directory; otherwise it stays unfilled and is refused.
 * With a role, {toolset} is replaced by that role's tool set arguments from the adapter
 * (an empty tool set leaves nothing) and the row's effort, if any; without one it stays unfilled.
 * A tool set argument of {buildProfile} requires a prepared profile name. Refuses any argument
 * still holding a {...} token after filling, and a tool set that is not a plain argument list.
 * `trustArgs` (decideTrust's startArgs) go right after the command; none leaves the line as it was.
 * `toolSetAdapterDir` fills {adapterDir} inside the tool set's arguments; it defaults to `adapterDir`.
 * `startValues` are this start's own values for the tool set, as fillStartValues takes them.
 */
export function buildStartCommand(adapter, row, prompt, role, adapterDir = null, trustArgs = [], buildProfile = null, toolSetAdapterDir = adapterDir, buildDirs = [], startValues = {}) {
  const backend = isText(row.backend) ? row.backend : null;
  const args = startWords(adapter, row, role, buildDirs).map(({ word: a, from }) => {
    if (from === 'done') return a;
    if (from === 'toolSet') {
      if (a === '{buildProfile}') {
        if (!isText(buildProfile)) throw new Error('build profile has not been prepared');
        return buildProfile;
      }
      if (a.includes('{adapterDir}') && toolSetAdapterDir === null) {
        throw new Error('start argument still holds unfilled token {adapterDir}; cannot start until it is filled');
      }
      return fillStartValues([a], { ...startValues, adapterDir: toolSetAdapterDir ?? undefined })[0];
    }
    let rest = a.split('{model}').join('').split('{prompt}').join('');
    if (backend !== null) rest = rest.split('{backend}').join('');
    if (adapterDir !== null) rest = rest.split('{adapterDir}').join('');
    const unfilled = rest.match(/\{[^{}]+\}/);
    if (unfilled) {
      throw new Error(`start argument still holds unfilled token ${unfilled[0]}; cannot start until it is filled`);
    }
    let out = a.split('{model}').join(row.model);
    if (backend !== null) out = out.split('{backend}').join(backend);
    if (adapterDir !== null) out = out.split('{adapterDir}').join(adapterDir);
    return out.split('{prompt}').join(prompt);
  });
  if (toolSetFor(role, row) === 'coordinate' && adapter.coordinateScript) {
    if (!toolSetAdapterDir) throw new Error('coordinateScript needs the adapters directory');
    return { command: 'node', args: [path.join(toolSetAdapterDir, adapter.coordinateScript), ...args] };
  }
  return { command: adapter.start.command, args: [...trustArgs, ...args] };
}

/**
 * Why a row may not start in this role: the fail-closed refusals, each saying what to add or fix.
 * Pure. Empty when the adapter is whole, defines the role's tool set (when it needs one), lists
 * the row's provider, and the row carries the backend a {backend} adapter needs.
 * `hooks` adapters need no tool set unless their start line asks for {toolset}.
 */
export function launchProblems(adapter, row, role) {
  if (adapter === null || typeof adapter !== 'object' || Array.isArray(adapter)) return [];
  const problems = adapterFieldProblems(adapter, { subagents: false }) // adapterProblems owns the subagents check
    .map((p) => `adapter ${adapter.harness ?? row.harness} is half built: ${p}; add it to its adapter.json`);
  const args = Array.isArray(adapter.start?.args) ? adapter.start.args : [];
  const toolSet = toolSetFor(role, row);
  const shape = headlessShape(adapter, role, row);
  if (row.headless !== undefined && typeof row.headless !== 'boolean') {
    problems.push(`row "headless" must be true or false, not ${JSON.stringify(row.headless)}; fix the ${role} row in the staffing file`);
  }
  // An opt-in that selects no headless shape is refused: it must never quietly start a pane instead.
  if (row.headless === true && toolSet !== null && shape === null) {
    problems.push(`row asks for headless but adapter ${adapter.harness ?? row.harness} has no headless start object "${toolSet}"; add toolSets.${toolSet} to its adapter.json, or remove "headless" from the ${role} row`);
  } else if (shape !== null) {
    if (!Array.isArray(shape.args) || !shape.args.includes('{prompt}')) {
      problems.push(`adapter ${adapter.harness ?? row.harness} headless tool set "${toolSet}" needs an args array with a {prompt} token; add it to its adapter.json`);
    }
    for (const p of outputDeclarationProblems(shape.output)) {
      problems.push(`adapter ${adapter.harness ?? row.harness} headless tool set "${toolSet}" ${p}; fix it in its adapter.json`);
    }
  } else if (toolSet !== null && (adapter.guard !== 'hooks' || args.includes('{toolset}'))) {
    const refusal = toolSetRefusal(adapter, row, toolSet, role);
    if (refusal !== null) problems.push(refusal);
  }
  if (Array.isArray(adapter.providers) && adapter.providers.length > 0 && isText(row.provider) && !adapter.providers.includes(row.provider)) {
    problems.push(`row provider "${row.provider}" is not one adapter ${adapter.harness ?? row.harness} allows (allowed: ${adapter.providers.join(', ')}); fix the row's provider, or add it to the adapter's providers if the harness really runs it`);
  }
  const effort = rowEffortProblem(adapter, row);
  if (effort) problems.push(`the ${role} row ${effort}; fix it in the staffing file`);
  if (args.includes('{backend}') && !isText(row.backend)) {
    problems.push(`adapter ${adapter.harness ?? row.harness} needs a {backend} but the row has none; add "backend" to the ${role} row in the staffing file`);
  }
  return problems;
}

/** POSIX single-quote a word so a shell line keeps it as one argument. */
export function shellQuote(word) {
  return `'${String(word).replace(/'/g, "'\\''")}'`;
}

// A linked worktree can be writable while the checkout containing the common .git is read-only.
export function sharedCheckout(root, gitDir) {
  return gitDir && path.basename(gitDir) === '.git' ? path.dirname(gitDir) : root;
}

// Landlock can allow access(W_OK) but deny creation. Git ignores an empty directory.
export function probeCheckout(fs, root) {
  const dir = fs.mkdtempSync(path.join(root, '.nakama-probe-'));
  try {
    fs.rmdirSync(dir);
  } catch (error) {
    // Retry cleanup after a transient failure, but still refuse the operation.
    fs.rmdirSync(dir);
    throw error;
  }
}

// Keep simple commands readable and preserve paths and arguments with shell metacharacters.
function printableCommand(words) {
  return words.map((word) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : shellQuote(word)).join(' ');
}

// --clone refuses --worktree. A start with no `folder` of its own needs the folder and the workspace filled in.
export function cloneRetry(script, args, review, folder) {
  const words = ['node', script, args.role, args.ticket];
  for (const key of VALUE_FLAGS) {
    if (['cwd', 'branch', 'worktree'].includes(key) || args[key] === undefined) continue;
    if (args[key].startsWith('--')) words.push(`--${key}=${args[key]}`);
    else words.push(`--${key}`, args[key]);
  }
  if (args.dryRun) words.push('--dry-run');
  if (args.keepPane) words.push('--keep-pane');
  return [printableCommand(words), '--clone', review && '--branch <branch>',
    !args.workspace && !folder && '--workspace <workspace>',
    '--cwd ' + (folder ? printableCommand([folder]) : '<fresh-absolute-folder>')].filter(Boolean).join(' ');
}

export function checkoutRefusal(cwd, script, args) {
  const command = printableCommand([path.relative(cwd, script), ...args]);
  return `shared checkout is not writable.\n  Fix: in a shell with write access, from ${shellQuote(cwd)} run node ${command}`;
}

export function shellLine({ command, args }) {
  return [command, ...args].map(shellQuote).join(' ');
}

/** What the start step needs from an adapter, per adapter-contract.md. */
export function adapterProblems(a) {
  if (a === null || typeof a !== 'object' || Array.isArray(a)) return ['adapter must be a JSON object'];
  const problems = [];
  if (!isText(a.start?.command)) problems.push('needs start.command');
  if (!Array.isArray(a.start?.args)) problems.push('needs start.args (array)');
  else {
    if (!a.start.args.includes('{model}')) problems.push('start.args needs a {model} token');
    if (!a.start.args.includes('{prompt}')) problems.push('start.args needs a {prompt} token');
  }
  if (typeof a.subagents !== 'boolean') problems.push('needs subagents (true or false)');
  problems.push(...visibilityFieldProblems(a)); // absent is unknown and never refuses a start; malformed does
  return problems;
}

/**
 * Whether a row can start. Problems are plain sentences; an empty list means it can.
 * adapter: the parsed adapter.json, or null when none is installed for the row's harness.
 * commandFound: whether the adapter's start command is on PATH.
 * role: when given, the fail-closed launch refusals for that role are included (launchProblems).
 * adaptersDir: the adapters directory of the layout in use, as the missing-adapter hint names it.
 */
export function checkRow(row, adapter, commandFound, role, adaptersDir = 'docs/agents/adapters') {
  if (!adapter) {
    return [`no adapter for harness ${row.harness}; add ${adaptersDir}/${row.harness}/adapter.json (see adapter-contract.md)`];
  }
  const problems = adapterProblems(adapter).map((e) => `adapter: ${e}`);
  if (adapter.harness !== row.harness) problems.push(`adapter says harness ${adapter.harness}, row says ${row.harness}`);
  if (role !== undefined) problems.push(...launchProblems(adapter, row, role));
  if (problems.length === 0 && !commandFound) problems.push(`start command "${adapter.start.command}" is not on PATH`);
  return problems;
}

// A navigator runs at depth zero even though the captain's call counts as one.
function paneDepth(role, callerDepth) {
  return role === 'navigator' ? 0 : role === 'helmsman' ? callerDepth : callerDepth + 1;
}

export function calleeMark(role, callerDepth) {
  return { NAKAMA_ROLE: role, NAKAMA_DEPTH: String(paneDepth(role, callerDepth)) };
}

export function paneEnv({ callId, agent, role, callerDepth }) {
  return {
    NAKAMA_CALL_ID: callId, NAKAMA_AGENT: agent,
    ...calleeMark(role, callerDepth),
  };
}

/** Fill in caller flags before start, relief or result lookup. Leave unmarked defaults alone. */
export function paneCaller(args, { NAKAMA_ROLE: caller, NAKAMA_DEPTH: depth }) {
  if (caller === undefined && depth === undefined) return {};
  if (!ROLES.includes(caller) || !/^\d+$/.test(depth) || Number(depth) > MAX_DEPTH
      || (caller === 'navigator' && Number(depth) !== 0)
      || (caller !== 'navigator' && caller !== 'helmsman' && Number(depth) === 0)) {
    return { problem: 'Invalid pane mark. Restart the pane through dispatch with both NAKAMA_ROLE and NAKAMA_DEPTH.' };
  }
  if ((args.caller !== undefined && args.caller !== caller)
      || (args.depth !== undefined && Number(args.depth) !== Number(depth))) {
    return { problem: `--caller and --depth must match the pane mark (${caller} at depth ${depth}). Omit both flags to use it.` };
  }
  return { caller, depth };
}

/**
 * The warning for a start from a crew pane that left out --caller, or null. The pane is known by its
 * two names (paneEnv) and Herdr's pane id, and its role by the callee of its own call in `logged`.
 * Anything missing means unknown, and unknown is silent. So is --relieve, which finds the old helmsman by
 * its caller, so an added --caller would be refused.
 */
export function missingCallerWarning({ args, env, logged, roles }) {
  if (args.caller !== undefined || args.relieve !== undefined || !env.HERDR_PANE_ID || !env.NAKAMA_CALL_ID || !env.NAKAMA_AGENT) return null;
  const own = logged.find((e) => e.id === env.NAKAMA_CALL_ID);
  if (!own || !roles.includes(own.callee)) return null;
  // The log holds the starter's caller's depth. A navigator is at depth 0, and a helmsman stays at its caller's.
  const depth = paneDepth(own.callee, own.depth);
  const paste = `--caller ${own.callee}${args.depth === undefined && depth > 0 ? ` --depth ${depth}` : ''}`;
  return `dispatch: warning: no --caller: this is a ${own.callee}'s pane, but the call is logged as the captain's and its done line may never reach you. Add: ${paste}`;
}

/** `--env KEY=VALUE` for each variable; nothing when none is given. Only the step that creates the
 *  pane's shell (tab create, pane split) takes them: a prefix on the run line would not reach the shell. */
const envArgs = (env) => Object.entries(env ?? {}).flatMap(([k, v]) => ['--env', `${k}=${v}`]);

/** Args for each Herdr call. Every placement names its workspace. */
export const herdr = {
  tabCreate: ({ workspace, cwd, label, env }) => ['tab', 'create', '--workspace', workspace, '--cwd', cwd, '--label', label, ...envArgs(env), '--no-focus'],
  tabList: ({ workspace }) => ['tab', 'list', '--workspace', workspace],
  agentList: () => ['agent', 'list'],
  paneLayout: ({ pane }) => ['pane', 'layout', '--pane', pane],
  paneSplit: ({ pane, direction, ratio, cwd, env }) => ['pane', 'split', pane, '--direction', direction, '--ratio', String(ratio), '--cwd', cwd, ...envArgs(env), '--no-focus'],
  paneRename: ({ pane, label }) => ['pane', 'rename', pane, label],
  paneRun: ({ pane, line }) => ['pane', 'run', pane, line],
  agentGet: ({ target }) => ['agent', 'get', target],
  agentRename: ({ target, name }) => ['agent', 'rename', target, name],
  paneClose: ({ pane }) => ['pane', 'close', pane],
  paneSendKeys: ({ pane, keys }) => ['pane', 'send-keys', pane, ...keys],
  paneRead: ({ pane, lines = TRANSCRIPT_LINES }) => ['pane', 'read', '--source', 'recent-unwrapped', '--lines', String(lines), pane],
};

// Remote start: a row the machine overlay maps to a saved Herdr machine.
herdr.paneList = () => ['pane', 'list'];
herdr.paneGet = ({ pane }) => ['pane', 'get', pane];
herdr.machineList = () => ['machine', 'list'];

/** `--machine <label>` goes before the Herdr subcommand, never after it. No label, no prefix: a local call is unchanged. */
export function withMachine(machine, argv) {
  return isText(machine) ? ['--machine', machine, ...argv] : argv;
}

/**
 * The saved machines from `herdr machine list`: tab-separated, no header, five fields per line
 * (id, label, target, session, enabled). Lines that do not fit that shape are skipped.
 */
export function parseMachineList(text) {
  return String(text ?? '').split(/\r?\n/).filter((l) => l.trim() !== '').flatMap((l) => {
    const f = l.split('\t');
    if (f.length < 5 || f[1].trim() === '') return [];
    return [{ id: f[0], label: f[1], target: f[2], session: f[3], enabled: f[4].trim() === 'enabled' }];
  });
}

/** Why a mapped label cannot be used, or null. `list` is parseMachineList's result, null when it could not be read. */
export function machineProblem(label, list) {
  if (!Array.isArray(list)) return `could not read this machine's saved Herdr list (herdr machine list), so machine "${label}" is unchecked`;
  const found = list.find((m) => m.label === label);
  const saved = list.map((m) => m.label).join(', ') || 'none';
  if (!found) return `machine "${label}" is not in this machine's saved Herdr list (saved: ${saved}); choose a saved label or save the machine in Herdr`;
  if (!found.enabled) return `machine "${label}" is saved but disabled in Herdr (saved: ${saved}); enable it or choose another label`;
  return null;
}

/** Problems with a remote start's workspace and folder, as plain sentences. Pure. Both are required: neither is guessed or read from this machine. */
export function remoteStartProblems({ workspace, cwd }) {
  const problems = [];
  if (!isText(workspace)) problems.push('a remote start needs --workspace <id> on the target machine; this machine\'s HERDR_* ids name a workspace that is not there. Nothing was started.');
  if (!isText(cwd) || !cwd.startsWith('/')) problems.push(`a remote start needs --cwd as an absolute folder on the target machine (got ${isText(cwd) ? `"${cwd}"` : 'none'}); a relative or ~ path would open the target's home. Nothing was started.`);
  return problems;
}

/**
 * How many runs of the row's model the machine holds, and where that number came from. Pure. The row's own
 * maxConcurrent wins, else the overlay's maxPerModel for this machine, else 1.
 */
export function capacityLimit({ row, machine, machines, overlayFile }) {
  const file = overlayFile ?? 'machine-overlay.json';
  if (row.maxConcurrent !== undefined) return { cap: row.maxConcurrent, source: 'set by maxConcurrent on the row in the staffing file; raise it there' };
  const max = machines?.[machine]?.maxPerModel;
  if (max !== undefined) return { cap: max, source: `set by machines.${machine}.maxPerModel in ${file}; raise it there` };
  return { cap: 1, source: `the default, as nothing sets a limit; to raise it, set machines.${machine}.maxPerModel to 2 in ${file}; the staffing guide shows the file` };
}

/**
 * Decide whether another run may start on a machine. Pure. `panes` is `pane list`'s panes on the target
 * (null when unreadable: refuse, since capacity cannot be counted). A pane counts when its label carries the
 * row's model (`<who> · <model>`); a pane label holds no lane, so two lanes on one model share the count.
 * A best-of-N attempt's label hides the model, so a listed pane also counts when one of `calls` (the call
 * log's open calls) holds it on this machine and model. Pane ids repeat between machines, so both must match.
 */
export function decideCapacity({ machine, cap = 1, source, model, panes, calls = [] }) {
  if (!Array.isArray(panes)) {
    return { ok: false, cap, holders: [], problems: [`could not list the panes on machine ${machine}, so its capacity is unknown. Nothing was started.`] };
  }
  const called = new Set(calls.filter((c) => c.pane && c.machine === machine && c.model === model).map((c) => c.pane));
  const holders = panes.filter((p) => (typeof p?.label === 'string' && p.label.endsWith(` · ${model}`)) || called.has(p?.pane_id))
    .map((p) => `${p.label ?? 'no label'} (pane ${p.pane_id})`);
  if (holders.length < cap) return { ok: true, cap, holders, problems: [] };
  return {
    ok: false,
    cap,
    holders,
    problems: [`machine ${machine} already runs ${holders.length} pane${holders.length === 1 ? '' : 's'} on model ${model}, at the cap of ${cap} (${holders.join('; ')}). Wait for one to finish and be closed, or raise the cap${source ? ` (${source})` : ''}.`],
  };
}

/** The pane's start line with a plain git pager. A prefix, not an environment variable: dispatch strips every GIT_* variable from its children. */
export function gitPagerLine(line) {
  return `GIT_PAGER=cat ${line}`;
}

/** How many lines of a pane a saved transcript holds. Fixed, so a save is the same size every time. */
export const TRANSCRIPT_LINES = 2000;

/** The transcript file under `transcripts/`: `<what>/<agent>.txt`, where `what` is the agent name's
 *  first word. Null for a name that is not a plain agent name, so a save never leaves the folder. */
export function transcriptPath(agent) {
  if (typeof agent !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(agent)) return null;
  return `${agent.split('-')[0]}/${agent}.txt`;
}

/**
 * Whether `--log-result` closes the pane of the call it closes. Pure: the caller reads Herdr and passes
 * what it saw. `call` is the start line; `agents` is `agent list`'s `result.agents` (null when not read:
 * an unread or unreadable list; the skip then carries `needsAgents`); `ownPane` is this process's
 * HERDR_PANE_ID. Returns `{ action: 'close' | 'would-close' | 'skip', pane, agent, say }`; `say` is the
 * one stdout line, or null when the skip is silent (a call that started no pane).
 */
export function decidePaneClose({ call, agents, ownPane, keepPane, dryRun }) {
  const pane = call?.pane;
  const agent = call?.agent;
  const skip = (say) => ({ action: 'skip', pane, agent, say });
  if (typeof pane !== 'string' || pane === '' || typeof agent !== 'string' || agent === '') return { action: 'skip', pane: null, agent: null, say: null };
  if (keepPane) return skip(`dispatch: kept pane ${pane} (--keep-pane).`);
  if (typeof ownPane === 'string' && ownPane !== '' && ownPane === pane) return skip(`dispatch: kept pane ${pane}: it is this command's own pane.`);
  if (dryRun) return { action: 'would-close', pane, agent, say: `dispatch: would close pane ${pane} (agent ${agent}).` };
  if (!Array.isArray(agents)) return { ...skip(`dispatch: kept pane ${pane}: could not read Herdr's agent list.`), needsAgents: true };
  const held = agents.find((a) => a?.pane_id === pane);
  if (!held) return skip(`dispatch: kept pane ${pane}: it is gone from Herdr's agent list.`);
  if (held.name !== agent) return skip(`dispatch: kept pane ${pane}: its agent name is no longer ${agent}.`);
  return { action: 'close', pane, agent, say: null };
}

export const SPLIT_RATIO = 0.618;
/** The smallest usable pane, in columns and rows. `--min-pane <cols>x<rows>` changes it for one start. */
export const PANE_FLOOR = { cols: 60, rows: 15 };

/** `<cols>x<rows>` as `{ cols, rows }`, or null when it is not that form. */
export function parseMinPane(text) {
  const m = /^([1-9]\d*)x([1-9]\d*)$/.exec(text);
  return m ? { cols: Number(m[1]), rows: Number(m[2]) } : null;
}

/**
 * The sizes a split would leave, and whether each meets the floor. Pure. `rect` is the pane's from
 * `pane layout`. `kept` is the pane being split, `fresh` the new one. Null when the rect is unreadable.
 */
export function splitSizes({ rect, direction, ratio = SPLIT_RATIO, floor = PANE_FLOOR }) {
  const { width, height } = rect ?? {};
  if (![width, height].every((n) => Number.isInteger(n) && n > 0)) return null;
  const sized = (cols, rows) => ({ cols, rows, ok: cols >= floor.cols && rows >= floor.rows });
  const keep = (size) => Math.round(size * ratio); // Herdr rounds to the nearest cell: 40 rows keep 25
  const [kept, fresh] = direction === 'right'
    ? [sized(keep(width), height), sized(width - keep(width), height)]
    : [sized(width, keep(height)), sized(width, height - keep(height))];
  return { kept, fresh, ok: kept.ok && fresh.ok };
}

/** Herdr's pane id suffix after the `p` (`wV:p2A` gives `2A`). Shorter is older; same length compares by character code. */
const paneSuffix = (id) => /p([0-9A-Za-z]+)$/.exec(id)?.[1] ?? '';
const newerPane = (a, b) => {
  const x = paneSuffix(a);
  const y = paneSuffix(b);
  return x.length !== y.length ? x.length > y.length : x > y;
};

/**
 * Where a start goes: a new tab, or a split of the ticket tab's newest pane. Pure.
 * `tabs` is `tab list` (`{tab_id, label}`), `agents` is `agent list` (`{name, pane_id, tab_id}`),
 * `layouts` maps a tab id to its panes (`{pane_id, rect}`, from `pane layout`). A tab is the ticket's when its label is the ticket's
 * (or `<label> N` for a later tab) and an agent named `<what>` or `<what>-...` lives in it. Two such tabs
 * with one label: open a new tab, never pick. An attempt is blind and always opens its own tab.
 * A split that would leave either pane under `floor` moves on to the `<label> N` tab. A size that cannot be
 * read opens a new tab, never a blind split; `say` is then the stdout line that tells why.
 */
export function planTab({ attempt, label, what, tabs = [], agents = [], layouts = {}, floor = PANE_FLOOR }) {
  if (attempt !== undefined) return { action: 'tab', label };
  const mine = (t) => agents.some((a) =>
    a.tab_id === t.tab_id && (a.name === what || String(a.name).startsWith(`${what}-`)));
  let say;
  const newTab = (l) => ({ action: 'tab', label: l, ...(say && { say }) });
  for (let n = 1; ; n++) {
    const wanted = n === 1 ? label : `${label} ${n}`;
    const found = tabs.filter((t) => t.label === wanted && mine(t));
    if (found.length !== 1) return newTab(wanted);
    if (say) continue; // a size was unreadable: only the next free label is wanted now
    const panes = layouts[found[0].tab_id] ?? [];
    if (panes.length === 0) {
      say = `could not read the layout of tab ${wanted}; opening a new tab instead of splitting blind.`;
      continue;
    }
    const newest = panes.reduce((a, b) => (newerPane(b.pane_id, a.pane_id) ? b : a));
    const direction = panes.length % 2 === 1 ? 'right' : 'down';
    const sizes = splitSizes({ rect: newest.rect, direction, floor });
    if (sizes === null) {
      say = `could not read the size of pane ${newest.pane_id} in tab ${wanted}; opening a new tab instead of splitting blind.`;
      continue;
    }
    if (!sizes.ok) continue;
    return { action: 'split', pane: newest.pane_id, direction, ratio: SPLIT_RATIO, tab: found[0].tab_id };
  }
}

/** The new pane id from `herdr pane split` JSON; null when missing. */
export function readPaneSplit(text) {
  try {
    const result = JSON.parse(text)?.result;
    return result?.pane?.pane_id ?? result?.new_pane?.pane_id ?? null;
  } catch {
    return null;
  }
}

/** The new tab and its root pane from `herdr tab create` JSON; null when missing. */
export function readTabCreate(text) {
  try {
    const result = JSON.parse(text)?.result;
    const tab = result?.tab?.tab_id;
    const pane = result?.root_pane?.pane_id;
    return tab && pane ? { tab, pane } : null;
  } catch {
    return null;
  }
}

// The Herdr calls the result relay makes.
herdr.agentWait = ({ target, until = [], timeoutMs }) => [
  'agent', 'wait', target, ...until.flatMap((u) => ['--until', u]), ...(timeoutMs === undefined ? [] : ['--timeout', String(Math.max(1, Math.floor(timeoutMs)))]),
];
// Exit 0 only once the agent is seen working or blocked. With no such state in 5 seconds Herdr answers
// `agent_prompt_stalled`; the timeout only bounds a call that gets neither. Any failure may come after the text
// was submitted, so a caller never sends it again.
herdr.agentPrompt = ({ target, text }) => ['agent', 'prompt', target, text, '--wait', '--until', 'working', '--until', 'blocked', '--timeout', '10000'];

// A signed line as a pane shows it: optional indent, optional one bullet glyph, then the done-line shape.
// A prompt echo (❯, >, |, #, a code fence) is not a signed line; neither is a placeholder like <name>.
export const BULLET = '●•⏺';
const SIGNED = new RegExp(`^[ \\t]*(?:[${BULLET}][ \\t]+)?((?:DONE|NEEDS) [a-z]+ [a-z0-9][a-z0-9_-]*:(?: .*)?)$`);
export const CLOCK = /[ \t]{2,}\d{1,2}:\d{2}(?:[ \t]?[AaPp][Mm])?[ \t]*$/;
const STOPS_WRAP = new RegExp(`^[ \\t]*[❯${BULLET}✻◆◇╭╰│─▼>|#$\`~]`);

const FENCE = new RegExp(`^[ \\t]*(?:[${BULLET}][ \\t]+)?(\`\`\`|~~~)`);
const CODE_HEADER = /^[ \t]*◇[ \t].*\[Copy\][ \t]*$/;
// The timing footer row some harnesses draw right under a reply. Only a row that is wholly the footer ends a wrap.
const WORKED_FOR = /^[ \t]*Worked for (?:\d+h )?(?:\d+m )?\d+(?:\.\d+)?s(?: • \d{1,2}:\d{2}(?: ?[AP]M)?)?[ \t]*$/;
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const stripAnsi = (s) => String(s).replace(ANSI, '');
const PROMPT = /^[ \t]*[❯>]/;
const REPLY = new RegExp(`^[ \\t]*[${BULLET}◆]`);

function indentOf(row) {
  const m = /^[ \t]*/.exec(row);
  return m ? m[0].length : 0;
}

/** Active SGR state at the DONE/NEEDS token, so a rendered code row can be told from a plain signed line. */
function payloadSgr(raw) {
  const plainFull = stripAnsi(raw);
  const m = SIGNED.exec(plainFull.replace(CLOCK, ''));
  if (!m) return null;
  const tokenAt = plainFull.search(/(?:DONE|NEEDS) /);
  if (tokenAt < 0) return null;
  let visible = 0;
  let state = '';
  const re = /\u001b\[[0-9;?]*m|\u001b\[[0-9;?]*[A-Za-z]|./gs;
  let hit;
  while ((hit = re.exec(raw))) {
    const piece = hit[0];
    if (piece.startsWith('\u001b[')) {
      if (piece.endsWith('m')) state = piece === '\u001b[0m' || piece === '\u001b[m' ? '' : `${state}${piece}`;
      continue;
    }
    if (visible === tokenAt) return state;
    visible += 1;
  }
  return state;
}

/** Colour SGRs only: bold and other emphasis are not a rendered-code paint. */
function colourSgr(state) {
  if (!state) return '';
  let colour = '';
  const re = /\u001b\[([0-9;]*)m/g;
  let hit;
  while ((hit = re.exec(state))) {
    const params = hit[1] === '' ? [0] : hit[1].split(';').map((n) => Number(n));
    for (let i = 0; i < params.length; i += 1) {
      const p = params[i];
      if (p === 0) { colour = ''; continue; }
      if (p === 38 || p === 48) {
        if (params[i + 1] === 5) {
          colour = `\u001b[${p};5;${params[i + 2]}m`;
          i += 2;
          continue;
        }
        if (params[i + 1] === 2) {
          colour = `\u001b[${p};2;${params[i + 2]};${params[i + 3]};${params[i + 4]}m`;
          i += 4;
          continue;
        }
      }
      if ((p >= 30 && p <= 49) || (p >= 90 && p <= 97) || (p >= 100 && p <= 107)) {
        colour = `\u001b[${p}m`;
      }
    }
  }
  return colour;
}

/** Which rows sit inside a markdown fence or a rendered code block (a `◇ ... [Copy]` header row placed after its content, which hides the signed line just above it). */
function codeRows(rows) {
  const code = new Array(rows.length).fill(false);
  let fence = null;
  rows.forEach((row, i) => {
    const f = FENCE.exec(row);
    if (fence !== null) {
      code[i] = true;
      if (f && f[1] === fence) fence = null;
    } else if (f) {
      code[i] = true;
      // An echoed prompt can show an opening fence that never closes, while the
      // rendered block later ends with a `◇ ... [Copy]` header. That echo must
      // not hide the signed lines after it.
      let renderedEcho = false;
      for (let j = i + 1; j < rows.length; j += 1) {
        const next = FENCE.exec(rows[j]);
        if (next && next[1] === f[1]) break;
        if (CODE_HEADER.test(rows[j])) { renderedEcho = true; break; }
      }
      if (!renderedEcho) fence = f[1];
    } else if (CODE_HEADER.test(row)) {
      code[i] = true;
      // The renderer puts the header after the content: mark the signed line just above it, and its wrapped rows.
      let top = i;
      while (top > 0 && rows[top - 1].trim() !== '') top -= 1;
      let first = -1;
      for (let k = i - 1; k >= top; k -= 1) if (SIGNED.test(rows[k].replace(CLOCK, ''))) { first = k; break; }
      if (first !== -1) for (let k = first; k < i; k += 1) code[k] = true;
    }
  });
  return code;
}

/**
 * Prompt-echo rows, including an indented DONE/NEEDS continuation, never count.
 * Echo ends when a later row returns to the prompt indent or a reply marker, so a
 * short pane whose reply marker has scrolled out still yields the real signed line.
 */
function markEcho(plainRows, skip) {
  let echoIndent = null;
  plainRows.forEach((row, i) => {
    if (PROMPT.test(row)) {
      echoIndent = indentOf(row);
      skip[i] = true;
      return;
    }
    if (echoIndent === null) return;
    if (row.trim() === '') { skip[i] = true; return; }
    if (REPLY.test(row) || indentOf(row) <= echoIndent) {
      echoIndent = null;
      return;
    }
    skip[i] = true;
  });
}

/** SGR at the first visible non-space character, for comparing a row with the rows around it. */
function rowSgr(raw) {
  let state = '';
  const re = /\u001b\[[0-9;?]*m|\u001b\[[0-9;?]*[A-Za-z]|./gs;
  let hit;
  while ((hit = re.exec(raw))) {
    const piece = hit[0];
    if (piece.startsWith('\u001b[')) {
      if (piece.endsWith('m')) state = piece === '\u001b[0m' || piece === '\u001b[m' ? '' : `${state}${piece}`;
      continue;
    }
    if (piece.trim() === '') continue;
    return state;
  }
  return state;
}

function neighbourSgr(rawRows, plainRows, i) {
  const out = [];
  for (const dir of [-1, 1]) {
    for (let j = i + dir; j >= 0 && j < plainRows.length; j += dir) {
      if (plainRows[j].trim() === '') continue;
      const signed = payloadSgr(rawRows[j]);
      out.push(signed === null ? rowSgr(rawRows[j]) : signed);
      break;
    }
  }
  return out;
}

function textSuspectsCode(plainRows, i) {
  const row = plainRows[i];
  if (!SIGNED.test(row.replace(CLOCK, ''))) return false;
  if (REPLY.test(row)) return false;
  return i > 0 && plainRows[i - 1].trim() === '';
}

function paneHasRenderedHeader(plainRows) {
  return plainRows.some((row) => CODE_HEADER.test(row) || FENCE.test(row));
}

/** SGR may only demote a line the text rules already suspect. It never picks or drops a line on its own. */
function markSgrCode(rawRows, plainRows, code) {
  if (paneHasRenderedHeader(plainRows)) return;
  rawRows.forEach((raw, i) => {
    if (code[i]) return;
    if (!textSuspectsCode(plainRows, i)) return;
    const print = colourSgr(payloadSgr(raw) ?? '');
    if (print === '') return;
    const around = neighbourSgr(rawRows, plainRows, i).map(colourSgr);
    if (around.some((other) => other !== print)) code[i] = true;
  });
}

function lastSignedFrom(rows, code) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (code[i]) continue;
    const m = SIGNED.exec(rows[i].replace(CLOCK, ''));
    if (!m) continue;
    const parts = [m[1].trim()];
    for (let j = i + 1; j < rows.length; j += 1) {
      const row = rows[j].replace(CLOCK, '');
      if (row.trim() === '' || STOPS_WRAP.test(row) || WORKED_FOR.test(rows[j]) || code[j]) break;
      const next = row.trim();
      // A hard wrap can split after a hyphen (`WRAP-` / `END-49`); join that pair with no extra space.
      if (parts[parts.length - 1].endsWith('-')) parts[parts.length - 1] += next;
      else parts.push(next);
    }
    return joinWraps(parts);
  }
  return null;
}

// Join wrapped rows with spaces unless the hex pieces form a full 40-character SHA.
function joinWraps(parts) {
  const cut = /(?<![0-9A-Za-z])[0-9a-f]+(?:\n[0-9a-f]+)+(?![0-9A-Za-z])/g;
  return parts.join('\n').replace(cut, (run) => {
    const sha = run.replaceAll('\n', '');
    return sha.length === 40 ? sha : run;
  }).replaceAll('\n', ' ');
}

/**
 * The last signed `DONE <role> <name>: ...` or `NEEDS <role> <name>: ...` line in a pane's text, or null.
 * Pane text decorates the line (indent, a bullet, a trailing clock on its first row) and hard-wraps long
 * ones, so this strips the decoration and joins the wrapped rows (up to the next blank row, glyph row or `Worked for` footer row)
 * with single spaces, with none inside a SHA the wrap cut. An echoed prompt (starts with a prompt glyph) and a line inside a code fence or rendered code block never count.
 * When the read carries escape sequences, those sequences may demote a signed line the text rules already suspect sits in a rendered block.
 * Only a colour unlike a neighbour demotes; bold or other emphasis alone does not. A later signed line still wins; SGR never picks or drops a line on its own. If demotion would hide every remaining signed line, the last line the text rules accept is returned.
 */
export function lastSignedLine(text) {
  const rawRows = String(text ?? '').split(/\r?\n/);
  const rows = rawRows.map(stripAnsi);
  const textCode = codeRows(rows);
  markEcho(rows, textCode);
  const code = textCode.slice();
  markSgrCode(rawRows, rows, code);
  const found = lastSignedFrom(rows, code);
  return found ?? lastSignedFrom(rows, textCode);
}

// Fresh clones: `--clone` starts the nakama in a clone made for the run. The commands are
// built here, pure; dispatch.mjs runs them. A clone has no remote. Only a git bundle and the brief are ever
// copied to a target; no key, token or config file is named by any command.

const SAFE_FOLDER = /^\/[A-Za-z0-9_.\/-]+$/;
const SAFE_REF = /^[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/;
const SAFE_TARGET = /^[^\s'"`$;&|<>\\-][^\s'"`$;&|<>\\]*$/;

/** Problems with a clone's folder and base, as plain sentences. The folder must be absolute and plain: it goes into a remote shell line. */
export function cloneInputProblems({ folder, base }) {
  const problems = [];
  if (!isText(folder) || !SAFE_FOLDER.test(folder) || folder.split('/').includes('..')) problems.push(`a clone folder must be an absolute path of letters, digits and . _ - / only (got ${isText(folder) ? `"${folder}"` : 'none'}). Nothing was started.`);
  if (!isText(base) || !SAFE_REF.test(base) || base.includes('..')) problems.push(`the base branch (main_branch in .nakama.conf) is not a plain branch name (got ${isText(base) ? `"${base}"` : 'none'}). Nothing was started.`);
  return problems;
}

/** The ssh destination Herdr saved for a label, from parseMachineList's result; a problem sentence when it cannot be used. */
export function machineTarget(label, list) {
  const found = Array.isArray(list) ? list.find((m) => m.label === label) : undefined;
  if (!found) return { error: `no saved Herdr machine profile for "${label}", so its ssh destination is unknown. Nothing was started.` };
  if (!SAFE_TARGET.test(String(found.target ?? ''))) return { error: `the saved Herdr profile for "${label}" has no usable ssh destination. Nothing was started.` };
  return { target: found.target };
}

/** Only the bundle travels beside the clone folder. */
export function remoteClonePaths(folder, marker) {
  return { bundle: `${folder}${marker ? '.' + marker : ''}.bundle` };
}

/**
 * A local clone: one `git clone` of the repo at the base branch, then the remote removed.
 * Returns argv lists (each run as `git <argv>`; the second runs in the clone).
 */
export function buildLocalClone({ repo, base, folder }) {
  return [
    ['clone', '--quiet', '--single-branch', '--branch', base, '--', repo, folder],
    ['-C', folder, 'remote', 'remove', 'origin'],
  ];
}

// Older Git can push to named files that 'git remote' does not list.
// Check the common directory so linked worktrees see those files too.
export function remoteFreeCheck(folder) {
  return `(CDPATH= cd -P ${shellQuote(folder)} && remotes=$(git remote) && test -z "$remotes" &&
    common=$(git rev-parse --git-common-dir) && CDPATH= cd -P "$common" &&
    for dir in remotes branches; do
      if test -d "$dir"; then
        entries=$(ls -A "$dir") && test -z "$entries" || exit 1
      fi
    done)`;
}

/**
 * Cut a bundle here, copy it to the target, clone there and drop the remote.
 * Dispatch copies the brief into the new repository only after these steps succeed.
 */
export function buildRemoteClone({ target, base, folder, bundleFile, marker }) {
  const at = remoteClonePaths(folder, marker);
  const ssh = ['-o', 'BatchMode=yes'];
  const q = shellQuote;
  const git = `git -C ${q(folder)}`;
  // Keep the shell alive to remove this upload even when a clone check fails.
  const cleanup = `rm -f ${q(at.bundle)}`;
  const trap = `clone_status=$?
if ! ${cleanup}; then
  echo ${q('Could not remove ' + at.bundle + ' on ' + target)} >&2
  test "$clone_status" -ne 0 || clone_status=1
fi
exit "$clone_status"`;
  const script = [
    `git clone --quiet --single-branch --branch ${q(base)} ${q(at.bundle)} ${q(folder)}`,
    `${git} remote remove origin`,
    remoteFreeCheck(folder),
    ...(marker ? [`(set -C && printf %s ${q(marker)} > ${q(folder + '/.git/dispatch-clone')})`] : []),
    `test "$(${git} symbolic-ref HEAD)" = ${q('refs/heads/' + base)}`,
  ].join(' && ');
  return {
    bundle: { command: 'git', args: ['bundle', 'create', bundleFile, base] },
    copies: [
      { command: 'scp', args: [...ssh, '--', bundleFile, `${target}:${at.bundle}`] },
    ],
    clone: { command: 'ssh', args: [...ssh, '--', target, `trap ${q(trap)} EXIT && ${script}`] },
    cleanup: { command: 'ssh', args: [...ssh, '--', target, cleanup] },
    remoteBundle: at.bundle,
  };
}

/** One record in dispatch-clones.json: a clone this run made. */
export function cloneRecord({ id, ticket, folder, machine, base, time }) {
  return { id, ticket, folder, machine: machine ?? null, base, time };
}

/**
 * Where fetch-back fetches from for a clone on a mapped machine: the destination in Herdr's saved profile for the
 * label, joined to the absolute clone folder. `list` is parseMachineList's result (null when unreadable). An unknown
 * or disabled label, or a folder that is not plain and absolute, is an error sentence with the fix.
 */
export function fetchBackSource({ machine, folder, list }) {
  const why = machineProblem(machine, list);
  if (why !== null) return { error: why };
  const t = machineTarget(machine, list);
  if (t.error) return { error: t.error };
  if (cloneInputProblems({ folder, base: 'x' }).length > 0) return { error: `the clone folder on ${machine} must be an absolute path of letters, digits and . _ - / only (got ${isText(folder) ? `"${folder}"` : 'none'}).` };
  return { source: `${t.target}:${folder}` };
}

// Trust prompts. What dispatch does about a harness's first-run trust prompt, from the adapter's
// `trust` entry. Pure: the wrapper reads the pane and sends the keys. The kit writes no harness config: a `flag`
// makes the harness write its own trust store, and a `prompt` is answered inside the harness's own dialog.

export function trustMachines(value) {
  if (value === 'none') return [];
  const labels = value.split(',');
  return labels.every(label => label !== 'none' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(label)) ? labels : null;
}

const TRUST_TAIL_LINES = PANE_TAIL_LINES;

/**
 * What to do for a trust entry. `clone` is true only for a folder `dispatch --clone` made in this run.
 *  - none (or no entry): nothing.
 *  - flag: the flag goes on the start line only for such a clone; any other folder is watched and reported.
 *  - prompt: answered with the entry's keys for such a clone or a recorded ticket worktree when `checkedVersion` is a real
 *    version (`unchecked` is report-only); any other folder is watched and reported.
 *  - any other kind: watched and reported.
 * A list combines start arguments and keeps each decision in entries. Only the pane
 * match determines which answer to use. Single entries retain their original shape.
 */
export function decideTrust({ trust, role, clone, worktree = false, projectFolder = false }) {
  // A coordinator never gets a launch flag. Only the helmsman can use project permission.
  if (toolSetFor(role) === 'coordinate') {
    clone = false;
    worktree = false;
    if (role !== 'helmsman') projectFolder = false;
  }
  if (Array.isArray(trust)) {
    const entries = trust.map(entry => decideTrust({ trust: entry, clone, worktree, projectFolder }));
    return {
      startArgs: entries.flatMap(entry => entry.startArgs),
      watch: entries.some(entry => entry.watch),
      answer: null,
      entries,
    };
  }
  const none = { startArgs: [], watch: false, answer: null };
  if (trust === undefined || trust === null || trust.kind === 'none') return none;
  if (trust.kind === 'flag') {
    const plain = isText(trust.flag) && /^-[-A-Za-z0-9_]+$/.test(trust.flag);
    return clone && plain ? { startArgs: [trust.flag], watch: false, answer: null } : { startArgs: [], watch: true, answer: null };
  }
  if (trust.kind === 'prompt') {
    const checked = isText(trust.checkedVersion) && trust.checkedVersion !== 'unchecked';
    const keys = isText(trust.keys) ? trust.keys.split(/\s+/).filter(Boolean) : [];
    const verifiedFolder = (worktree || projectFolder) && /^\d+(?:\.\d+)+(?:[-+][\w.-]+)?$/.test(trust.checkedVersion);
    return { startArgs: [], watch: true, answer: !trust.leaveManual && (clone || verifiedFolder) && checked && keys.length > 0 ? keys : null };
  }
  return { startArgs: [], watch: true, answer: null };
}

/**
 * Read a pane's text for a trust prompt. 'answer' only when answering is allowed and the adapter's own prompt
 * text is on screen; 'report' (with the last lines) for any other trust prompt or a prompt that may not be
 * answered; 'manual' for owner-only prompts; 'none' when no new trust prompt shows.
 */
export function judgeTrustPane({ text, trust, decision, after = 0 }) {
  const shown = typeof text === 'string' ? text : '';
  const screen = shown.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.trim() !== '');
  const tail = screen.slice(-TRUST_TAIL_LINES);
  const lines = tail.join('\n');
  const entries = Array.isArray(trust) ? trust : [trust];
  const matchesAt = (rows, pattern, i) => {
    const count = pattern.split('\n').length;
    return i >= 0 && rows.slice(i, i + count).join('\n').trimStart() === pattern;
  };
  const matches = (entry, rows) => [entry?.text, entry?.alternateText].filter(isText)
    .filter(option => rows.some((_, i) => matchesAt(rows, option, i)));

  // An owner-only prompt anywhere in the read vetoes even a complete stale dialog.
  const manual = entries.findIndex(entry => entry?.leaveManual && matches(entry, screen).length);
  if (manual >= 0) return { action: 'manual', position: manual + 1, lines };

  let reportFrom = 0;
  for (const [index, entry] of entries.entries()) {
    if (entry?.kind !== 'prompt') continue;
    const options = matches(entry, tail);
    if (!options.length) continue;
    const position = index + 1;
    if (position <= after) {
      // Ignore the answered dialog while it scrolls away, but still report a new question below it.
      for (const option of options) {
        const start = tail.findLastIndex((_, i) => matchesAt(tail, option, i));
        const end = tail.findIndex((line, i) => i >= start && [entry.footer, entry.alternateFooter].includes(line.trim()));
        reportFrom = Math.max(reportFrom, end >= 0 ? end + 1 : start + option.split('\n').length);
      }
      continue;
    }
    let footer = tail.length - 1;
    if ([entry.statusPrefix].flat().filter(isText).some(prefix => tail[footer]?.trimStart().startsWith(prefix))) footer--;
    const active = !entry.footer || ([entry.footer, entry.alternateFooter].filter(isText).includes(tail[footer]?.trim())
      && options.some(option => {
        const selection = entry.selection ?? option;
        return isText(selection) && matchesAt(tail, selection, footer - selection.split('\n').length);
      }));
    const keys = (decision.entries?.[index] ?? decision).answer;
    if (active && keys) return { action: 'answer', position, keys, lines };
    return { action: 'report', lines };
  }
  const remaining = tail.slice(reportFrom);
  const context = remaining.join('\n');
  // Only reporting can use context across lines. A wrapped path can leave "trust"
  // alone before an unrelated question, so require wording from a trust prompt.
  // A question cannot continue through the input box or into "? for shortcuts".
  const wrappedQuestion = context.split(/^[ \t]*(?:❯|\? for shortcuts\b)/m)
    .some(block => /\b(?:you\s+trust\b|trust\s+(?:this|the|these)\b)[^?]*\?/i.test(block));
  const prose = context.replace(/(?<=[-_/])\n\s*|\n\s*(?=[-_/])/g, '');
  const withChoices = /(?:^|\s)trust(?=\s|[?:,]|$)/i.test(prose)
    && /^\s*[❯>]\s*(?:\d+[.)]\s*)?(?:yes|no)\b/im.test(context);
  const prompt = remaining.some(line => /\btrust\b/i.test(line) &&
    (/\?/.test(line) ||
      /^\s*(?:[❯>]\s+(?:\d+[.)]\s+)?|\d+[.)]\s+)trust\s+/i.test(line) ||
      /^\s*(?:[❯>]\s+)?(?:\d+[.)]\s+)?(?:yes\b|no\b|i trust\b|trust all\b)/i.test(line)));
  if (wrappedQuestion || withChoices || prompt) return { action: 'report', lines };
  return { action: 'none', lines };
}

/** True only when dispatch-clones.json holds a clone this call (`id`) made, for this folder on this machine. */
export function cloneMadeThisRun({ records, id, ticket, folder, machine }) {
  if (!Array.isArray(records)) return false;
  return records.some((r) => r && r.id === id && r.ticket === ticket && r.folder === folder && (r.machine ?? null) === (machine ?? null));
}

/**
 * The cost fields from a usage command's output. `output` is the JSON object the command printed;
 * `shape` names the key (dotted for a nested one) that holds each field. A field is a finite number
 * that is not negative, or null: output that is not a JSON object, a key that is missing and a value that is not a number
 * all give null, so a guess never reaches the log. Pure.
 */
export function usageFromOutput(output, shape) {
  const out = { tokens: null, costUsd: null, quotaPct: null };
  let data;
  try { data = JSON.parse(output); } catch { return out; }
  if (data === null || typeof data !== 'object' || Array.isArray(data) || shape === null || typeof shape !== 'object') return out;
  for (const field of Object.keys(out)) {
    const key = shape[field];
    if (typeof key !== 'string' || key === '') continue;
    const value = key.split('.').reduce((o, k) => (o !== null && typeof o === 'object' ? o[k] : undefined), data);
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[field] = value;
  }
  return out;
}

// Self-contained so dispatch can send the same function to a mapped machine.
export function sessionSettings(fs, path, common, home, config, template) {
  const briefs = path.join(common, 'briefs');
  if (!path.isAbsolute(common) || /[()*?\[\]{}\\\x00-\x1f\x7f]/.test(briefs)) {
    throw new Error('cannot express a literal briefs directory in session settings');
  }
  if (fs.lstatSync(briefs, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('refusing a linked briefs directory');
  }
  const settings = JSON.parse(template);
  settings.permissions.allow.push(`${config.briefRead}(${briefs})`);
  // An omitted list is inherited. Only a template that replaces deny needs a merge.
  if (!Object.hasOwn(settings.permissions, 'deny')) return settings;
  const file = path.join(home, config.userFile);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return settings;
  if (!fs.statSync(file).isFile()) throw new Error(`expected a settings file at ${file}`);
  const text = fs.readFileSync(file, 'utf8');
  let user;
  try { user = JSON.parse(text); } catch { throw new Error(`invalid JSON in ${file}`); }
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!record(user) || ('permissions' in user && !record(user.permissions))) {
    throw new Error(`invalid settings in ${file}`);
  }
  const deny = user.permissions?.deny;
  if (deny !== undefined) {
    if (!Array.isArray(deny) || !deny.every(rule => typeof rule === 'string')) {
      throw new Error(`invalid permissions.deny in ${file}`);
    }
    settings.permissions.deny = settings.permissions.deny.concat(deny);
  }
  return settings;
}

// Compare in the reader's units so a reading just above the remaining-capacity limit stays ok.
export function readingVerdict(reading) {
  if (!reading) return 'cannot tell';
  if (reading.left === undefined) return reading.used >= 75 ? 'warn' : 'ok';
  return reading.left <= 25 / reading.divisor ? 'warn' : 'ok';
}

// Group labels can vary. Identify each bucket by the field the adapter observed.
function quotaBuckets(root, key) {
  const pending = [root];
  const buckets = [];
  while (pending.length) {
    const value = pending.pop();
    if (value === null || typeof value !== 'object') continue;
    if (!Array.isArray(value) && Object.hasOwn(value, key)) buckets.push(value);
    else for (const child of Object.values(value)) pending.push(child);
  }
  return buckets;
}

// A wildcard selects all buckets. Never infer spare capacity from a partial reading.
export function quotaReading(output, read) {
  let values;
  try { values = [JSON.parse(output)]; } catch { return null; }
  if (read.bucketKey) values = quotaBuckets(values[0], read.bucketKey);
  if (!values.length) return null;
  for (const key of (read.usedPct ?? read.leftPct ?? read.leftFraction).split('.')) {
    const next = [];
    for (const value of values) {
      if (value === null || typeof value !== 'object') return null;
      if (key === '*') {
        const children = Object.values(value);
        if (!children.length) return null;
        for (const child of children) next.push(child);
      } else if (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) return null;
      else if (Object.hasOwn(value, key)) next.push(value[key]);
      else return null;
    }
    values = next;
  }
  const scale = read.leftFraction ? 1 : 100;
  let value = values[0];
  for (const n of values) {
    if (!Number.isFinite(n) || n < 0 || n > scale) return null;
    value = read.usedPct ? Math.max(value, n) : Math.min(value, n);
  }
  if (read.usedPct) return { used: value };
  const divisor = read.leftFraction ? 100 : 1;
  // Keep exact hundredths readable even when multiplication adds a few bits.
  const percent = value * divisor;
  const whole = Math.round(percent);
  const used = 100 - (whole / divisor === value ? whole : percent);
  return { used, left: value, divisor };
}

export function quotaFromOutput(output, read) {
  return quotaReading(output, read)?.used ?? null;
}
