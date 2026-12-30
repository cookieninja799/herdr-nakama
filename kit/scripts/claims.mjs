// Claims: one line an agent writes about its own state, bound to the call that started it.
//
// Pure module: reads the arguments, builds and parses lines, and picks the claims of
// one call. No filesystem and no environment here; crew-status.mjs is the thin wrapper
// that reads the environment and appends. The reconciler reads claims through
// parseClaims, claimsForCall and latestClaim.
//
// Storage: one append-only JSONL file per agent, in the folder CLAIMS_DIR of the git
// common directory, beside the call log, so worktrees share it and git never sees it.
//
// Line shape:
//   { "call", "agent", "time", "state", "blockedOn", "text" }
// - call:      the call id the agent was started under (NAKAMA_CALL_ID), or null. A line
//   with no call id is unbound: it belongs to no call.
// - agent:     the agent's name (NAKAMA_AGENT), or null when the harness passed none.
// - time:      ISO 8601.
// - state:     one of STATES.
// - blockedOn: what a `blocked` claim waits on (a ticket, a role or a thing); null otherwise.
// - text:      one line, may be empty.
// A claim is a claim: it gives the reason and never the current state.

/** The five states. `paused` and `resolved` do not exist. */
export const STATES = ['working', 'needs-decision', 'blocked', 'done', 'failed'];

/** The claim folder's name inside the git common directory. */
export const CLAIMS_DIR = 'claims';

export const USAGE = [
  'usage: crew-status <state> [blocked-on=<ticket|role|thing>] [<one line of text>]',
  `  states: ${STATES.join(', ')}`,
  '  blocked needs a target: crew-status blocked blocked-on=<ticket|role|thing> <text>',
].join('\n');

const BLOCKED_ON = 'blocked-on=';
const oneLine = (s) => !/[\r\n]/.test(s);

/** The problem with a claim's state, target and text, as a message naming the fix; null when it is fine. */
export function claimProblem({ state, blockedOn = null, text = '' }) {
  if (state === undefined || state === null) return `needs a state: one of ${STATES.join(', ')}.`;
  if (!STATES.includes(state)) return `unknown state "${state}". Use one of: ${STATES.join(', ')}.`;
  const target = blockedOn === null ? '' : String(blockedOn).trim();
  if (state === 'blocked' && target === '') {
    return 'blocked needs a target. Say what you wait on: crew-status blocked blocked-on=<ticket|role|thing> <text>.';
  }
  if (state !== 'blocked' && blockedOn !== null) {
    return `blocked-on goes only with blocked, not with ${state}. Drop blocked-on=, or claim blocked.`;
  }
  if (!oneLine(target) || !oneLine(String(text))) return 'a claim is one line. Take the line breaks out of the text and the target.';
  return null;
}

/**
 * The script's arguments as a claim: `<state> [blocked-on=<target>] [<text...>]`.
 * Returns { claim: { state, blockedOn, text } } or { error }. `blocked-on=` is read only
 * as the first word after the state, so text may hold the same letters.
 */
export function parseStatusArgs(argv) {
  const [state, ...rest] = argv;
  let blockedOn = null;
  if (rest.length > 0 && rest[0].startsWith(BLOCKED_ON)) blockedOn = rest.shift().slice(BLOCKED_ON.length).trim();
  const text = rest.join(' ').trim();
  const error = claimProblem({ state, blockedOn, text });
  return error === null ? { claim: { state, blockedOn, text } } : { error };
}

/** One claim line as a JSON string. Throws on a claim the format refuses, so no bad line is ever built. */
export function buildClaim({ call = null, agent = null, time, state, blockedOn = null, text = '' }) {
  const error = claimProblem({ state, blockedOn, text });
  if (error !== null) throw new Error(error);
  return JSON.stringify({
    call: call || null,
    agent: agent || null,
    time,
    state,
    blockedOn: state === 'blocked' ? String(blockedOn).trim() : null,
    text: String(text),
  });
}

/** Parse one line into a claim, or null when it is not a usable claim line. */
export function parseClaim(line) {
  let c;
  try {
    c = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return null;
  const textOrNull = (v) => v === null || (typeof v === 'string' && v !== '');
  if (!textOrNull(c.call) || !textOrNull(c.agent) || !textOrNull(c.blockedOn)) return null;
  if (typeof c.time !== 'string' || c.time === '') return null;
  if (typeof c.text !== 'string') return null;
  if (claimProblem(c) !== null) return null;
  return { call: c.call, agent: c.agent, time: c.time, state: c.state, blockedOn: c.blockedOn, text: c.text };
}

/** Parse a whole claim file, in file order. Broken lines are skipped, not fatal. */
export function parseClaims(text) {
  return String(text ?? '')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(parseClaim)
    .filter((c) => c !== null);
}

/** True when the claim carries no call id. An unbound claim ranks below Herdr evidence. */
export function isUnbound(claim) {
  return claim.call === null;
}

/** The claims written under one call, in file order. No call id matches nothing: unbound is not a call. */
export function claimsForCall(claims, callId) {
  if (!callId) return [];
  return claims.filter((c) => c.call === callId);
}

/** The newest claim written under one call, or null. Newest is last in file order: the file only appends. */
export function latestClaim(claims, callId) {
  const mine = claimsForCall(claims, callId);
  return mine.length > 0 ? mine[mine.length - 1] : null;
}

/**
 * The file name of an agent's claim file inside CLAIMS_DIR. Safe as a file name whatever the
 * agent name holds: no separator and no leading dot survive. An agent with no name writes
 * `_unbound.jsonl`.
 */
export function claimFileName(agent) {
  if (!agent) return '_unbound.jsonl';
  const safe = String(agent).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_');
  return `${safe}.jsonl`;
}
