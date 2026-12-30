// The decisions behind `dispatch helmsman <ticket> --relieve AGENT --handoff FILE`: which helmsman is
// replaced, whether it handed over with this file, and what its successor is told. It is no command:
// dispatch.mjs runs Herdr and does the start, and passes in how to ask.

import fs from 'node:fs';
import path from 'node:path';
import { BULLET, CLOCK, herdr, lastSignedLine, shellQuote } from './dispatch-core.mjs';

const FAILED = /^failed:/;
// A standby looks for its go for 5 minutes (standbyText); one more for the start of its turn.
const GIVES_UP_MS = 6 * 60000;

/**
 * What Herdr says of a call's agent and pane: 'there' (this agent holds this pane), 'gone' (it knows neither), or
 * 'unsure' for anything else, no answer included. Only Herdr's own word counts, never that something is missing
 * from a list. `ask(machine, argv)` gives its answer, a refusal too, as parsed JSON, or null.
 */
export function lookAt(ask, { pane, agent, placed }) {
  const held = ask(placed, herdr.agentGet({ target: agent }));
  if (held?.result?.agent?.name === agent && held.result.agent.pane_id === pane) return 'there';
  const noAgent = held?.error?.code === 'agent_not_found';
  return noAgent && ask(placed, herdr.paneGet({ pane }))?.error?.code === 'pane_not_found' ? 'gone' : 'unsure';
}

/** A call's pane in words. The same id can exist on two machines. */
export const paneOf = ({ pane, placed }) => `pane ${pane}${placed ? ` on machine ${placed}` : ''}`;

/**
 * The file beside a successor's brief that gives it the wave: made once the old helmsman is stopped. Nothing is
 * typed into its pane: a harness may show a question there at any time, and a typed line would answer it.
 */
export const goFile = (work) => work.replace(/\.md$/, '.go');
/** The command that makes it, to run here as printed; `target` is the ssh destination of a successor on another
 * machine, else null. It fails when something other than a file is at that path. */
export const typedGo = (work, target) => {
  const file = shellQuote(goFile(work));
  const make = `touch ${file} && test -f ${file}`;
  return target ? `ssh -- ${shellQuote(target)} ${shellQuote(make)}` : make;
};

/** The machine a start line recorded, as the rest of a relief names it: null for this one, undefined when the line does not say. */
const placeOf = ({ machine }) => (machine === 'local' ? null : machine);

/**
 * The helmsman starts of a ticket that got a pane, in file order, each with its latest agent name and result. `line`
 * is the last line it signed: its result, or one a relief noted in `signed` before it closed the pane.
 */
function helmsmen(entries, same) {
  const calls = new Map();
  for (const e of entries) {
    if (e.callee !== 'helmsman' || !same(e.ticket)) continue;
    const call = calls.get(e.id);
    if (call === undefined) {
      if (e.result === null && e.pane && e.agent) calls.set(e.id, { ...e, placed: placeOf(e), line: null });
      continue;
    }
    if (e.pane === call.pane && e.agent) call.agent = e.agent;
    if (e.result !== null) call.result = e.result;
    for (const f of ['given', 'offered']) if (e[f]) call[f] = e[f];
    call.line = e.result ?? e.signed ?? call.line;
  }
  return [...calls.values()];
}

const refuse = (why) => { throw new Error(`${why} Nothing was changed.`); };

/**
 * The helmsman to relieve and its handoff, from the call log and this disk alone: `old`, the helmsmen `later`
 * than it, and the handoff's `text`. Throws, with the reason, when it may not be relieved. The handoff is a path
 * from the repo root, and `.git/` in it is the Git directory that worktrees share. `checkoutOf(folder)` gives both
 * for a folder here, as { root, gitDir }, root null if Git cannot say; for a helmsman on another machine they are `here`, where the copy is.
 */
export function findRelief({ entries, same, caller, agent, handoff, ownPane, here, checkoutOf }) {
  const calls = helmsmen(entries, same);
  // A failed start is logged under the name it asked for, which may be the name the old helmsman holds.
  const at = calls.findLastIndex((c) => c.agent === agent && c.caller === caller && !FAILED.test(c.result ?? ''));
  if (at === -1) refuse(`the call log has no helmsman ${agent} that ${caller} started on this ticket.`);
  const old = calls[at];
  if (old.placed === undefined || !old.cwd) refuse(`the call log does not say on which machine and in which folder ${agent} runs, so it cannot be relieved. Take over from it as handoffs.md says.`);
  if (old.placed === null && ownPane === old.pane) refuse('this is the pane of the helmsman to relieve. Whoever started it runs this, normally the navigator, from another pane.');
  if (old.placed !== null && path.isAbsolute(handoff)) refuse(`handoff ${handoff} is a path on machine ${old.placed}. It must be signed with its path from the repo root, and copied to that path here.`);
  const { root, gitDir } = old.placed === null ? checkoutOf(old.cwd) : here;
  if (root === null) refuse(`${old.cwd}, where ${agent} was started, is no Git checkout, so its handoff cannot be found. Take over from it as handoffs.md says.`);
  const file = handoff.startsWith('.git/') ? path.join(gitDir, handoff.slice(5)) : path.resolve(root, handoff);
  // Text and age come from one open file, and the older age of before and after the read counts: a file that is
  // replaced or rewritten meanwhile never passes with older text. Only a regular file counts, and opening a pipe
  // this way does not wait for a writer. If any step fails, there is no text.
  let text;
  let age = Infinity;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const look = () => { age = Math.min(age, fs.fstatSync(fd).mtimeMs); };
    try { look(); text = fs.fstatSync(fd).isFile() ? fs.readFileSync(fd, 'utf8') : ''; look(); } finally { fs.closeSync(fd); }
  } catch { text = ''; }
  if (text.trim() === '') refuse(`handoff ${handoff} is missing or empty (${file}).`);
  if (age <= Date.parse(old.time)) refuse(`handoff ${handoff} is older than ${agent}, so it is not the one it wrote.`);
  return { old, later: calls.slice(at + 1).filter((c) => !FAILED.test(c.result ?? '')), text };
}

/**
 * What Herdr says: { line, gone }, the line the old helmsman signed for this handoff and whether its pane is gone.
 * Throws like findRelief, and changes nothing. `read(machine, argv)` gives Herdr's output as text, or null;
 * `hasGo(call)` says whether a standby's go file is there, or null when that cannot be told; `logCommand(line)` is the
 * command that logs a line as the old one's.
 */
export function checkRelief({ old, later: starts, handoff, ask, read, hasGo, logCommand }) {
  const { agent } = old;
  // Asked first, and answered with no way to undo it: after a relief the old one is gone for good. A standby that
  // never got its go has no wave and never will, so a relief that broke off is finished by running it again.
  for (const call of starts.toReversed()) {
    const has = !call.relieves || Boolean(call.given) || hasGo(call);
    if (has === null) refuse(`cannot tell whether ${call.agent} already has the wave of ${agent}: machine ${call.placed} does not say. Run this again when it can be reached.`);
    if (has && call.relieves) refuse(`${agent} was already relieved: ${call.agent} has the wave (${paneOf(call)}). There is nothing left to do for ${agent}.`);
    if (has) refuse(`${agent} is not the last helmsman of this ticket; ${call.agent} is (${paneOf(call)}), and no relief started it. Look which of them has the wave.`);
    // The command that was printed still works while that standby looks for its file.
    if (Date.now() - Date.parse(call.offered) < GIVES_UP_MS) refuse(`${call.agent} still waits for the file that gives it the wave, and the command that makes it was printed at ${call.offered}. Run that command, or run this again 6 minutes after that time, when ${call.agent} has given up.`);
  }
  const state = lookAt(ask, old);
  if (state === 'unsure') refuse(`Herdr does not say that ${agent} holds ${paneOf(old)}, nor that both are gone. Look at that pane, then run this again.`);

  const says = `NEEDS helmsman ${old.name}: relieve me, handoff `;
  let line = old.line;
  if (state === 'there' && (line === null || line.startsWith(says))) line = lastSignedLine(read(old.placed, herdr.paneRead({ pane: old.pane }))) ?? line;
  if (line === null) {
    refuse(state === 'gone' ? `${agent} is gone and signed nothing in the log. Start a new helmsman and give it the handoff with --brief.`
      : `no handover line can be read in the pane of ${agent}. If you see it there, log it with the command below, then run this again.\n  ${logCommand(says + handoff)}\n`);
  }
  if (!line.startsWith(says)) refuse(`${agent} signed "${line}", not \`${says}<path>\`.`);
  const signed = line.slice(says.length).replace(/^[`'"]|[`'"]$/g, '');
  if (signed !== handoff) refuse(`${agent} handed over with ${signed}, not the handoff ${handoff}. Give the path as it was signed.`);
  return { line, gone: state === 'gone' };
}

/** The successor's first prompt. The code to answer with is only in the brief, so the answer shows that the brief was read. */
export const firstPrompt = (work) => `Read your brief at ${work} and do what it says.`;
/** The top of that brief. The words between READY and the code keep the text itself from reading as the answer. */
export function standbyText({ old, code }) {
  return [
    `You are a helmsman on standby: ${old.agent} still has the wave. First, before anything else, answer with one line: the word READY, then the code ${code}. Then go on in the same turn, since no message will follow.`,
    `Your go is a file: the path of this brief with .go in place of .md. Until it exists, only read: send, land, dispatch and change nothing. Read what the brief below names, then look for the file. It normally comes within seconds: if it is not there yet, look again about every 5 seconds, with one short command each time and never a long sleep, for up to 5 minutes. When it is there, ${old.agent} is stopped and the wave is yours. If it does not come, the relief failed: end with "NEEDS helmsman ${old.name}: the relief did not finish".`,
  ].join('\n\n');
}
/** Is a row of the pane that answer and no more, as a harness shows a reply: after its bullet or an indent, maybe with a clock? */
export const answered = (text, code) => String(text ?? '').split('\n')
  .some((row) => new RegExp(`^\\s*(?:[${BULLET}]\\s+)?READY ${code}\\s*$`).test(row.replace(CLOCK, '')));

/** What the successor is told of the wave. */
export function takeoverText({ old, ticketPath, handoff, text, wave }) {
  return [
    `Ticket: ${ticketPath}.`,
    `You take over the wave of ${old.agent}, which has been stopped once your go is there. From then on the handover is done, so do not act on a line below that asks for relief.`,
    'Verify each carried item against the repo before you repeat it or act on it. The agents it started still report to its closed pane, so read their panes yourself.',
    ...(wave ? [`The wave's brief:\n${wave.trim()}`] : []),
    `The handoff (${handoff}):\n${text.trim()}`,
  ].join('\n\n');
}
