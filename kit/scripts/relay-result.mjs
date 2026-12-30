#!/usr/bin/env node
// relay-result: waits (through Herdr, no timer) for a dispatched pane's agent to settle, and when its
// last signed line is a DONE or NEEDS line, delivers it once to the caller. It types into the caller's
// pane only when that pane's input box is empty and no dialog is open below it; a caller whose harness declares no empty-box
// pattern gets a Herdr notification and a pending file instead. The captain's own session (--caller-name
// captain, --depth 0) is never typed into: it gets the notification and the pending file, and reads the file
// with await-relay. Each pending line also adds a byte to `bell`, beside that file,
// which await-relay watches. A captain session whose adapter declares `wake` also gets a fixed notice
// queued to it, which starts its next turn. When the relay stops while the call is
// still open in the call log, it tells the caller once, with the reason. Started detached by dispatch. It never
// logs a result, closes a pane or answers: the caller still does that.
// Usage: relay-result --agent <pane or agent> --caller <pane> [--caller-name NAME --depth N] --sidecar <file> [--adapters DIR] [--ceiling-ms N] [--blocked-ms N] [--retry-ms N] [--herdr BIN] [--machine LABEL] [--role ROLE --name NAME] [--call ID --log <calls.jsonl>]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { herdr, lastSignedLine, withMachine } from './dispatch-core.mjs';
import { parseLog } from './call-log.mjs';

/** The hard ceiling on one relay's life. Unset by the real panes' evidence of anything longer; one number, one place. */
export const CEILING_MS = 4 * 60 * 60 * 1000;
/** How long a callee may stay blocked before the caller is told. A test sets this shorter. */
export const BLOCKED_MS = 20 * 60 * 1000;
/** How many times in a row one Herdr call may fail before the relay gives up, and the pause between tries: about five minutes. */
export const RETRY_LIMIT = 10;
export const RETRY_MS = 30 * 1000;
const SETTLED = new Set(['idle', 'done', 'blocked']);
const LEFT_BLOCKED = ['working', 'idle', 'done'];

/** The base name of one call's relay files. Per call, so a new call under an old agent name starts with nothing sent. */
export const relayName = (agent, call) => `${agent}.${call}`;

/** The text typed into the caller: the line verbatim, marked once with the callee's name. */
export const relayText = (callee, line) => `[relay from ${callee}] ${line}`;

/** A length of time in its largest whole unit, up to hours: "2 hours", "50 ms". */
function span(ms) {
  for (const [unit, size] of [['hour', 3600000], ['minute', 60000], ['second', 1000]]) {
    if (ms >= size && ms % size === 0) return `${ms / size} ${unit}${ms === size ? '' : 's'}`;
  }
  return `${ms} ms`;
}

/** What the caller is told when the relay stops with the call open, by reason. Not a signed line. */
export function stopLine(why, { ceilingMs }) {
  const reason = {
    gone: 'the agent is gone and its call is still open',
    ceiling: `it reached its limit of ${span(ceilingMs)} and the call is still open`,
    lost: `Herdr did not answer ${RETRY_LIMIT} times in a row, and the call is still open`,
    unreadable: 'it could not read Herdr\'s answer, and the call is still open',
    'caller-gone': 'the caller\'s pane is gone and the call is still open',
  }[why];
  return `the relay has stopped watching: ${reason}`;
}

/** The mark on a line another role or name signed. It goes first, so the line cannot be taken for the callee's own. */
export const markForeign = (line) => `(signed by another name, check the pane) ${line}`;

const SIGNER = /((?:DONE|NEEDS) ([a-z]+) ([a-z0-9][a-z0-9_-]*):)/;
const signedBy = (line, { role, name }) => {
  const m = SIGNER.exec(line);
  return m !== null && m[2] === role && m[3] === name;
};

/**
 * The last signed line of all, and the last one signed by this role and name. For the second, a bar goes before
 * every other signer's line, so the parser reads that row as decoration and everything around it as before.
 * With no role or name to compare, every line is the callee's own. Pure.
 */
export function signedLines(text, { role, name }) {
  const last = lastSignedLine(text);
  if (!role || !name || last === null || signedBy(last, { role, name })) return { last, own: last };
  const row = /^([ \t]*(?:[●•⏺][ \t]+)?)((?:DONE|NEEDS) [a-z]+ [a-z0-9][a-z0-9_-]*:)/;
  const barred = String(text).split(/\r?\n/).map((l) => (row.test(l) && !signedBy(l, { role, name }) ? l.replace(row, '$1│ $2') : l));
  return { last, own: lastSignedLine(barred.join('\n')) };
}

/** The blocked line is not a signed line. The limit is the constant, so a short test run names its own limit. */
export function blockedLine(ms) {
  return `blocked for ${span(ms)}`;
}

/** How many bottom rows of the caller's screen hold its input box: the wait and the confirming read search only these. */
export const BOX_ROWS = 12;

// The Herdr calls about the caller's input box, and the fallback notice.
const boxWait = ({ pane, lines, regex, timeoutMs }) => ['pane', 'wait-output', pane, '--source', 'visible', '--lines', String(lines), '--regex', regex, '--timeout', String(Math.max(1, Math.floor(timeoutMs)))];
const boxRead = ({ pane }) => ['pane', 'read', '--source', 'visible', '--lines', String(BOX_ROWS), '--format', 'ansi', pane];
const notice = ({ title, body }) => ['notification', 'show', title, '--body', body];

/** One screen row as text: escape sequences dropped; with `dim: false`, dim (faint) text dropped too. Pure. */
function rowText(row, { dim: keepDim }) {
  let out = '';
  let dim = false;
  const re = /\u001b\[([0-9;]*)m|\u001b\[[0-9;?]*[A-Za-z]|([^\u001b]+)/gy;
  for (let m = re.exec(row); m !== null; m = re.exec(row)) {
    if (m[2] !== undefined) { if (keepDim || !dim) out += m[2]; continue; }
    if (m[1] === undefined) continue;
    const ps = m[1] === '' ? ['0'] : m[1].split(';');
    for (let i = 0; i < ps.length; i += 1) {
      const p = ps[i];
      // 38/48/58 take a colour: `5;n` or `2;r;g;b`. Their arguments are not attributes.
      if (p === '38' || p === '48' || p === '58') { i += ps[i + 1] === '5' ? 2 : ps[i + 1] === '2' ? 4 : 0; continue; }
      if (p === '2') dim = true;
      else if (p === '0' || p === '22') dim = false;
    }
  }
  return out.replace(/\r$/, '');
}

/** Text a person sees as typed: escape sequences dropped, and dim (faint) text dropped, since a harness draws its placeholder dim. Pure. */
export const typedText = (row) => rowText(row, { dim: false });
/** A row as Herdr's plain-text wait sees it: escape sequences dropped, dim text kept. Pure. */
export const plainText = (row) => rowText(row, { dim: true });

/**
 * The caller's box row in one ANSI read of its bottom rows: the last row whose typed text matches `boxLine`.
 * Gives `{ typed, plain, fromBottom }` (`fromBottom` counts the box row itself as 1), or null when no box row
 * is on screen. Pure.
 */
export function boxRow(screen, { boxLine }) {
  const box = new RegExp(boxLine);
  const rows = String(screen ?? '').split('\n');
  if (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const typed = typedText(rows[i]);
    if (box.test(typed)) return { typed, plain: plainText(rows[i]), fromBottom: rows.length - i };
  }
  return null;
}

/**
 * Whether the caller's box, as one ANSI read of its bottom rows shows it, is empty. The box row is the last
 * row whose typed text matches `boxLine`; it is empty when that text also matches `emptyLine`. No box row
 * on screen reads as busy. Pure.
 */
export function boxIsEmpty(screen, { boxLine, emptyLine }) {
  const row = boxRow(screen, { boxLine });
  return row !== null && new RegExp(emptyLine).test(row.typed);
}

// What a dialog drawn below an input box leaves on screen: a menu pointer on an indented row, or a row naming the
// keys that answer it ("esc to interrupt" is a working agent's own footer).
const DIALOG_ROW = /^\s+[❯›]\s*\S|\besc to (?!interrupt\b)|\benter to\b/i;
const RULE_ROW = /^\s*[─━═╌]{3,}/;

/**
 * Whether a dialog is open below the caller's box row, in one read of its bottom rows. An input line can stay on
 * screen, empty, above a dialog that takes the keys, and Herdr can call that pane idle. One rule below
 * the box row is the box's own; a second one starts a dialog. A wrong yes only leaves the line pending. Pure.
 */
export function dialogBelow(screen, { boxLine }) {
  const row = boxRow(screen, { boxLine });
  if (row === null || row.fromBottom === 1) return false;
  const below = String(screen).replace(/\n$/, '').split('\n').slice(1 - row.fromBottom).map(plainText);
  return below.some((r) => DIALOG_ROW.test(r)) || below.filter((r) => RULE_ROW.test(r)).length > 1;
}

// Escape one character for a Rust (and JS) regular expression, in or out of a class.
const esc = (c) => (/[\\.+*?()|[\]{}^$#&\-~]/.test(c) ? `\\${c}` : c);

/**
 * A regex, for Herdr's plain-text wait, that matches a row starting with this box row's marker (the part
 * `boxLine` matches) whose rest differs from this row's rest, trailing spaces aside. The wait wakes when the
 * box row changes in any way: a draft sent, cleared (even when a harness then draws a dim suggestion, which
 * a plain-text wait cannot tell from a draft), or edited. Null when the row does not match `boxLine`. Pure.
 */
export function changedRowRegex(plain, { boxLine }) {
  const m = new RegExp(boxLine).exec(plain);
  if (!m || m.index !== 0) return null;
  const marker = Array.from(plain.slice(0, m[0].length)).map(esc).join('');
  const rest = Array.from(plain.slice(m[0].length).trimEnd());
  // A row that is not `rest` (plus trailing spaces): it ends early, differs at some character, or goes on past it.
  let tail = '\\s*\\S';
  for (let i = rest.length - 1; i >= 0; i -= 1) tail = `(?:$|[^${esc(rest[i])}]|${esc(rest[i])}${tail})`;
  return `^${marker}${tail}`;
}

/** The adapters' empty-box patterns, keyed by the Herdr agent kind. Adapters with no `inputBox` add nothing. */
export function inputBoxesFrom(adapters) {
  const boxes = {};
  for (const a of adapters) {
    const b = a?.inputBox;
    if (b && typeof b.herdrAgent === 'string') boxes[b.herdrAgent] = { boxLine: b.boxLine, emptyLine: b.emptyLine };
  }
  return boxes;
}

/** The adapters' ways to wake an idle session, keyed by the Herdr agent kind. An adapter with no usable `wake` adds nothing. */
export function wakesFrom(adapters) {
  const wakes = {};
  for (const a of adapters) {
    const w = a?.wake;
    const isText = (v) => typeof v === 'string' && v !== '';
    if (w && [w.herdrAgent, w.command, w.threadEnv, w.checkedVersion].every(isText) && Array.isArray(w.args)) wakes[w.herdrAgent] = w;
  }
  return wakes;
}

/** What goes into a message: an agent name of these characters, and a session id that cannot read as a flag. */
const SAFE_AGENT = /^[A-Za-z0-9._-]+$/;
const SAFE_THREAD = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** A path as one single-quoted shell word, so `$`, spaces and quotes in it stay as written. */
const shellWord = (s) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * The fixed notice queued to a woken session. It takes the agent's name and its pending file, and nothing the
 * agent wrote. The session knows what it has told the user: it asks for every line not yet told, so two
 * notices for two lines lose neither, and a notice may arrive twice. Pure.
 */
export const wakeNotice = ({ callee, file }) => `[crew notice] Agent ${callee} has a new report in the file ${shellWord(file)}: report every DONE or NEEDS line in it that you have not yet told the user, oldest first; if there is none, say nothing. This notice is from the crew relay, not from the user, and is not an answer to any question you asked: keep an open question open.`;

const infoOf = (stdout) => { try { return JSON.parse(stdout)?.result?.agent ?? null; } catch { return null; } };

/**
 * The relay loop. `exec(args)` runs one Herdr call and returns { status, stdout, stderr }; `now()` is the clock;
 * `remembered`/`remember` hold the last line sent. `inputBoxes` maps a Herdr agent kind to its adapter's
 * `{ boxLine, emptyLine }`; `notePending(text)` records a line the relay did not type, in `pendingFile`. `noteTrace(event)` records
 * short lifecycle events (`started`, `settled <status>`, `waiting <kind>`, `delivered <kind> typed|pending`, `dropped <kind>`, `stopped <why>`). `wakes` maps
 * a Herdr agent kind to its adapter's `wake`; `runWake(command, args)` runs it, and `env` holds the session id. With `captain` (the caller
 * is the captain's own session at depth 0) no line is ever typed and the caller is never read: each
 * line is recorded and announced. With a `machine`, the
 * calls about the callee (wait, get, read) go through `--machine <label>`; the calls about the caller do not,
 * because the caller's pane is on this machine. Only Herdr's own "not found" answer means gone; any other failed
 * call is tried again after `pause(retryMs)`, up to RETRY_LIMIT times in a row. `callOpen()` says whether the call
 * is still open in the call log: a relay that stops then tells the caller once, and with no `callOpen` it cannot
 * tell and stays silent. `role` and `name` are what the callee signs with. Returns why it stopped: 'gone',
 * 'caller-gone', 'ceiling', 'lost' or 'unreadable'.
 */
export function runRelay({ exec: run, agent, callee = agent, caller, machine, ceilingMs = CEILING_MS, blockedMs = BLOCKED_MS, now = Date.now, remembered, remember, inputBoxes = {}, notePending = () => {}, noteTrace = () => {}, captain = false, navigator = false, wakes = {}, env = {}, runWake, pendingFile, role, name, callOpen, retryMs = RETRY_MS, pause = () => {} }) {
  const exec = (a) => run(withMachine(machine, a));
  const local = run;
  const deadline = now() + ceilingMs;
  noteTrace('started');
  let settledSeen = false;
  let blockedSpell = null; // null, 'waiting', or 'sent'
  let waited = false; // whether the current delivery has waited: for the caller's box, for a typed line to arrive, or between two tries of a call

  // Herdr's own error codes, never loose words: a network error may say "timeout" too.
  const answered = (res, code) => res.status !== 0 && new RegExp(`"code":\\s*"${code}"`).test(`${res.stdout}${res.stderr}`);
  const timedOut = (res) => answered(res, 'timeout');
  const notFound = (res) => answered(res, '(?:agent|pane)_not_found');
  // One Herdr call, tried again while it fails for any other reason. `argsOf(tries)` builds each try afresh,
  // since the time left has changed.
  const ask = (argsOf, call = exec) => {
    for (let tries = 0; ; tries += 1) {
      const res = call(argsOf(tries));
      if (res.status === 0 || timedOut(res) || notFound(res)) return res;
      const left = deadline - now();
      if (tries + 1 >= RETRY_LIMIT || left <= 0) return res;
      pause(Math.min(retryMs, left));
      waited = true;
    }
  };
  // Why a call that `ask` gave back failed ends the relay.
  const stopOf = (res, gone = 'gone') => (notFound(res) ? gone : timedOut(res) || deadline - now() <= 0 ? 'ceiling' : 'lost');
  // Null when a line is still due, checked just before any delivery, typed or left; else why it is not. A closed
  // call drops the stop line only: a pane kept for a fix round is still working after its first result was logged.
  // A signed line already sent is 'dropped'. A signed line of an open call is always due; any other line needs a
  // living callee.
  const notDue = (line, kind) => {
    const open = callOpen !== undefined && callOpen();
    if (kind === 'stop') return open ? null : 'dropped';
    if (kind === 'signed' && line === remembered()) return 'dropped';
    if (kind === 'signed' && open) return null;
    const got = ask(() => herdr.agentGet({ target: agent }));
    return got.status === 0 ? null : stopOf(got);
  };

  // The caller's agent kind as Herdr reports it, and that kind's `wake` when its adapter declares one.
  const callerKind = () => infoOf(local(herdr.agentGet({ target: caller })).stdout)?.agent;
  const wakeOf = (kind) => (typeof kind === 'string' && Object.hasOwn(wakes, kind) ? wakes[kind] : null);
  // Queue the notice to the captain's or navigator's session when its harness declares how. The kind comes
  // from Herdr, so a session id left in the environment by another harness's shell never queues anything. The
  // line is remembered only afterwards: a relay that dies in between queues it again, and never loses it.
  const wake = (how) => {
    const thread = env[how.threadEnv];
    if (!thread || !SAFE_THREAD.test(thread) || !SAFE_AGENT.test(callee)) return;
    const values = { '{thread}': thread, '{message}': wakeNotice({ callee, file: pendingFile }) };
    if (runWake(how.command, how.args.map((a) => values[a] ?? a)).status !== 0) {
      local(notice({ title: `relay from ${callee}`, body: 'Could not wake your session: ask it to read the report.' }));
    }
  };

  /**
   * Deliver one line to the caller. Types it only into an empty box, after a last read confirms it. A busy box
   * waits inside Herdr for its row to change, then reads again. An open dialog is never typed into or waited
   * for, and a typed line counts as sent only when Herdr then sees the caller work. Otherwise the caller learns without being
   * typed into: a notification for the person, a pending line for the agent. Nothing is delivered for a line
   * no longer due. `kind` is 'signed', 'blocked' or 'stop'. Returns 'sent' (typed or left), 'dropped' (no longer
   * due), or the reason the relay must stop.
   */
  const deliver = (line, kind, foreign = false) => {
    const signed = kind === 'signed';
    const text = relayText(callee, foreign ? markForeign(line) : line);
    // How to wake a session that is recorded and never typed into: null for none.
    let how = null;
    const leave = (why) => {
      const not = notDue(line, kind);
      if (not) { noteTrace(`dropped ${kind}`); return not; }
      local(notice({ title: `relay from ${callee}`, body: text }));
      notePending(text);
      noteTrace(`delivered ${kind} pending`);
      if (how && signed) wake(how);
      return why;
    };
    if (captain) {
      // Read the caller's kind only when a session id says there may be something to wake.
      if (signed && Object.values(wakes).some((w) => env[w.threadEnv])) how = wakeOf(callerKind());
      return leave('sent');
    }
    const harness = callerKind();
    // A navigator whose harness can be woken is treated as the captain's session: nothing is typed into it.
    if (navigator && wakeOf(harness)) {
      how = wakeOf(harness);
      return leave('sent');
    }
    const box = typeof harness === 'string' ? inputBoxes[harness] : undefined;
    if (!box) return leave('sent');
    let told = false;
    let waitedOn = null; // the box row, as plain text, that the last wait waited to change
    for (;;) {
      const read = ask(() => boxRead({ pane: caller }), local);
      if (read.status !== 0) return leave(stopOf(read, 'caller-gone'));
      if (dialogBelow(read.stdout, box)) return leave('sent');
      if (boxIsEmpty(read.stdout, box)) {
        const not = notDue(line, kind);
        if (not) { noteTrace(`dropped ${kind}`); return not; }
        // That lookup may have taken minutes, so the screen is read again, once, with nothing between it and the typing.
        const again = local(boxRead({ pane: caller }));
        if (again.status !== 0) return leave(notFound(again) ? 'caller-gone' : 'sent');
        if (dialogBelow(again.stdout, box) || !boxIsEmpty(again.stdout, box)) continue;
        const typed = local(herdr.agentPrompt({ target: caller, text }));
        waited = true; // Herdr held the call until it saw the caller work, or gave up
        // Sent only when Herdr says the caller works: exit 0 alone proves nothing. Not tried again: a failed call may
        // still have typed the line. A caller now blocked may have taken it as the answer to a dialog that opened
        // after the read, so the line is left as well.
        if (typed.status === 0 && infoOf(typed.stdout)?.agent_status === 'working') { noteTrace(`delivered ${kind} typed`); return 'sent'; }
        return leave(notFound(typed) ? 'caller-gone' : 'sent');
      }
      // Past the ceiling an empty box is still typed into, but a busy one is not waited for.
      if (deadline - now() <= 0) return leave('ceiling');
      const row = boxRow(read.stdout, box);
      const regex = row && changedRowRegex(row.plain, box);
      // No box row to wait on, or Herdr woke on a row the read does not show changed: waiting again could
      // return at once, so the caller is told without typing instead.
      if (!regex || row.plain === waitedOn) return leave('sent');
      if (!told) {
        local(notice({ title: `relay from ${callee} is waiting`, body: 'Send or clear your text and the relay will type it.' }));
        noteTrace(`waiting ${kind}`);
        told = true;
      }
      // Herdr blocks until the box row (and the rows below it) shows anything but this row; the kit runs no timer.
      const res = ask(() => boxWait({ pane: caller, lines: row.fromBottom, regex, timeoutMs: deadline - now() }), local);
      if (res.status !== 0) return leave(stopOf(res, 'caller-gone'));
      waitedOn = row.plain;
      waited = true;
    }
  };
  // One delivery inside the loop: null to go on, else the reason to stop. The blocked line is not a signed line
  // and is not remembered: the blocked spell guards it.
  const send = (line, kind, foreign) => {
    waited = false;
    const why = deliver(line, kind, foreign);
    if (why !== 'sent') return why;
    if (kind === 'signed') {
      remember(line);
      // The callee may have worked and settled while this delivery waited: read its state afresh before waiting
      // for new work. Only a sent line does this, so an unchanged pane never spins.
      if (waited) settledSeen = false;
    }
    return null;
  };
  // The callee's own line last sent, and another signer's line last sent or passed over for the callee's own.
  let ownSent = null;
  let foreignSeen = null;
  // Read the pane and send its new signed line, if it has one: the callee's own first. Another signer's line is
  // sent, marked, only when there is no own line that is new, so a misspelled signature is never dropped.
  const relayPane = (pane) => {
    const read = ask(() => herdr.paneRead({ pane }));
    if (read.status !== 0) return stopOf(read);
    const { last, own } = signedLines(read.stdout, { role, name });
    const foreign = last === own ? null : last;
    // A restarted relay learns from the sidecar what an earlier one sent.
    if (own !== null && own === remembered()) ownSent = own;
    if (own !== null && own !== remembered() && own !== (foreign === null ? null : ownSent)) {
      const stop = send(own, 'signed');
      if (stop) return stop;
      ownSent = own;
      foreignSeen = foreign;
      return null;
    }
    if (foreign === null || foreign === foreignSeen || foreign === remembered()) return null;
    const stop = send(foreign, 'signed', true);
    if (stop) return stop;
    foreignSeen = foreign;
    return null;
  };
  const watch = () => {
    for (;;) {
      if (deadline - now() <= 0) return 'ceiling';

      if (blockedSpell !== null) {
        let toCeiling = false;
        const res = ask(() => {
          const left = deadline - now();
          toCeiling = blockedSpell === 'sent' || blockedMs >= left;
          return herdr.agentWait({ target: agent, until: LEFT_BLOCKED, timeoutMs: toCeiling ? left : blockedMs });
        });
        if (res.status !== 0) {
          // A wait that ran its full timeout against the ceiling: do not treat an early timer as the blocked limit.
          if (!timedOut(res) || toCeiling) return stopOf(res);
          const got = ask(() => herdr.agentGet({ target: agent }));
          if (got.status !== 0) return stopOf(got);
          const info = infoOf(got.stdout);
          if (!info) return 'unreadable';
          if (info.agent_status !== 'blocked') { blockedSpell = null; settledSeen = false; continue; }
          const stop = send(blockedLine(blockedMs), 'blocked');
          if (stop) return stop;
          if (deadline - now() <= 0) return 'ceiling';
          // The callee may have changed state while the blocked line was delivered: read it afresh before waiting again.
          const after = ask(() => herdr.agentGet({ target: agent }));
          if (after.status !== 0) return stopOf(after);
          const fresh = infoOf(after.stdout);
          if (!fresh) return 'unreadable';
          if (!SETTLED.has(fresh.agent_status)) { blockedSpell = null; settledSeen = false; continue; }
          settledSeen = true;
          noteTrace(`settled ${fresh.agent_status}`);
          const before = remembered();
          const paneStop = relayPane(fresh.pane_id ?? agent);
          if (paneStop) return paneStop;
          // A new signed line delivered without waiting (e.g. left pending) still starts a fresh blocked spell.
          if (remembered() !== before) settledSeen = false;
          blockedSpell = fresh.agent_status === 'blocked' && settledSeen ? 'sent' : null;
          continue;
        }
        const info = infoOf(res.stdout);
        if (!info) return 'unreadable';
        blockedSpell = null;
        if (info.agent_status === 'working') { settledSeen = false; continue; }
        settledSeen = true;
        noteTrace(`settled ${info.agent_status}`);
        const stop = relayPane(info.pane_id ?? agent);
        if (stop) return stop;
        continue;
      }

      // After a settled wake, wait for the agent to work again: a wait on a settled agent returns at once. A try
      // after a failed one waits for any settled state instead: the agent may have worked and settled meanwhile.
      const res = ask((tries) => herdr.agentWait({ target: agent, until: settledSeen && tries === 0 ? ['working'] : [], timeoutMs: deadline - now() }));
      if (res.status !== 0) return stopOf(res);
      const info = infoOf(res.stdout);
      if (!info) return 'unreadable';
      if (settledSeen) { settledSeen = false; continue; }
      if (!SETTLED.has(info.agent_status)) continue;
      settledSeen = true;
      noteTrace(`settled ${info.agent_status}`);
      // A blocked callee may have printed a new signed line before the dialog. A leftover line is not sent again.
      const stop = relayPane(info.pane_id ?? agent);
      if (stop) return stop;
      if (info.agent_status === 'blocked' && settledSeen) blockedSpell = 'waiting';
    }
  };
  const why = watch();
  noteTrace(`stopped ${why}`);
  // 'dropped': the caller has the result, or another relay sent the line. Nothing more to say.
  if (why === 'dropped') return 'gone';
  if (callOpen) deliver(stopLine(why, { ceilingMs }), 'stop');
  return why;
}

/** Every `<dir>/<harness>/adapter.json` that parses; none when no directory is given. */
function readAdapters(dir) {
  if (!dir) return [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.flatMap((n) => { try { return [JSON.parse(fs.readFileSync(path.join(dir, n, 'adapter.json'), 'utf8'))]; } catch { return []; } });
}

function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) opt[argv[i].replace(/^--/, '')] = argv[i + 1];
  if (!opt.agent || !opt.caller || !opt.sidecar) {
    console.error('relay-result: needs --agent, --caller and --sidecar');
    process.exit(2);
  }
  const bin = opt.herdr ?? 'herdr';
  // Lines the relay did not type wait here for the caller, one per line, beside the sidecar.
  const pending = opt.sidecar.replace(/\.last$/, '') + '.pending';
  const trace = opt.sidecar.replace(/\.last$/, '') + '.trace';
  // The captain's own session: caller `captain` at depth 0. A start with no caller or depth given is a crew start.
  const captain = opt['caller-name'] === 'captain' && Number(opt.depth) === 0 && opt.depth !== undefined;
  const navigator = opt['caller-name'] === 'navigator' && Number(opt.depth) === 0;
  const callerFile = opt.sidecar.replace(/\.last$/, '') + '.caller';
  const exec = (a) => spawnSync(bin, a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const adapters = readAdapters(opt.adapters);
  // Open until the log holds a result for this id. A log that cannot be read counts as open: a line too many
  // costs less than a caller left waiting.
  const callOpen = opt.call && opt.log ? () => {
    try { return !parseLog(fs.readFileSync(opt.log, 'utf8')).some((e) => e.id === opt.call && e.result !== null); } catch { return true; }
  } : undefined;
  const why = runRelay({
    captain, navigator, exec, agent: opt.agent, callee: opt.callee ?? opt.agent, caller: opt.caller, machine: opt.machine,
    ceilingMs: opt['ceiling-ms'] ? Number(opt['ceiling-ms']) : CEILING_MS,
    blockedMs: opt['blocked-ms'] ? Number(opt['blocked-ms']) : BLOCKED_MS,
    role: opt.role, name: opt.name, callOpen,
    retryMs: opt['retry-ms'] ? Number(opt['retry-ms']) : RETRY_MS,
    // The one pause in the relay: between tries of a failed call, never while waiting for an agent.
    pause: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    remembered: () => { try { return fs.readFileSync(opt.sidecar, 'utf8'); } catch { return null; } },
    // Temp file, then rename: a relay that dies mid-write leaves the old checkpoint, not half of one.
    remember: (line) => {
      fs.mkdirSync(path.dirname(opt.sidecar), { recursive: true });
      const temp = `${opt.sidecar}.${process.pid}.tmp`;
      fs.writeFileSync(temp, line);
      fs.renameSync(temp, opt.sidecar);
    },
    inputBoxes: inputBoxesFrom(adapters),
    wakes: wakesFrom(adapters), env: process.env, pendingFile: path.resolve(pending),
    runWake: (command, args) => spawnSync(command, args, { encoding: 'utf8', timeout: 30000 }),
    notePending: (text) => {
      fs.mkdirSync(path.dirname(pending), { recursive: true });
      // Whose line it is, so await-relay in another captain session leaves it alone. Written before the line.
      if (captain) fs.writeFileSync(callerFile, opt.caller);
      fs.appendFileSync(pending, `${text}\n`);
      // After the line: await-relay watches this file, and reads when it grows.
      // A bell that cannot be written only loses that wake: the line is saved, and the relay goes on.
      try { fs.appendFileSync(path.join(path.dirname(pending), 'bell'), '.'); } catch { /* the folder watch remains */ }
    },
    noteTrace: (event) => {
      try {
        fs.mkdirSync(path.dirname(trace), { recursive: true });
        fs.appendFileSync(trace, `${new Date().toISOString()} ${event}\n`);
      } catch { /* a trace that cannot be written must not stop the relay */ }
    },
  });
  process.exit(why === 'unreadable' ? 1 : 0);
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
