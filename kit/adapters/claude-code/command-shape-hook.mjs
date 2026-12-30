#!/usr/bin/env node
// PreToolUse hook: reads the tool call as JSON on stdin and refuses a Bash
// command that breaks the command-shape rule (exit 2, reason on stderr).
// Never hangs: if stdin does not finish within BOUND_MS the hook refuses the call.
// It also refuses when it cannot read the input or the check throws. A crash before this code
// runs exits 1; the settings entry's command turns that into a refusal and prints hook-help.txt.
import { checkCommand, refusalMessage } from './command-shape.mjs';

const BOUND_MS = 2000;
const OUTPUT_BOUND_MS = 500;
let blocking = false;

// Exit 2 refuses the call. Claude Code shows the whole settings command ahead of stderr, so the reason also
// goes to stdout as a deny decision, which it shows without the command. If that cannot be written or read,
// stderr and exit 2 still refuse.
const block = (reason) => {
  if (blocking) return;
  blocking = true;
  clearTimeout(timer);

  // The harness reads from pipes. Let Node complete short writes and stop waiting if a reader stalls.
  setTimeout(() => process.exit(2), OUTPUT_BOUND_MS);
  let pending = 2;
  const written = () => {
    if (--pending === 0) process.exit(2);
  };
  const decision = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
  for (const [stream, text] of [[process.stderr, `${reason}\n`], [process.stdout, JSON.stringify(decision)]]) {
    stream.on('error', () => {}); // A closed output must not change the refusal exit code.
    stream.write(text, written);
  }
};

// Every Bash call may be refused now, so the way out cannot need the agent.
const refuse = (why) => block(`command-shape hook: cannot check this call (${why}); refusing.\n`
    + 'If every command is refused, the guard is broken. In a terminal outside the agent, run the kit\'s installer again in the main checkout'
    + ' (with --force if a hook file is there but damaged or edited: it replaces every kit file you edited, after a copy), '
    + 'or remove the command-shape hook from the .claude/settings.json of the folder the agent runs in (in a linked worktree, the worktree\'s own copy). See docs/agents/adapter-contract.md, "Claude Code adapter".');

const timer = setTimeout(() => refuse(`stdin not closed within ${BOUND_MS} ms`), BOUND_MS);
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('error', () => refuse('stdin error'));
process.stdin.on('end', () => {
  if (blocking) return;
  clearTimeout(timer);
  let call;
  try {
    call = JSON.parse(raw);
  } catch { /* refused below */ }
  if (typeof call?.tool_name !== 'string') return refuse('unreadable input');
  if (call.tool_name !== 'Bash') process.exit(0);
  if (typeof call.tool_input?.command !== 'string') return refuse('unreadable input');
  let message;
  try {
    const result = checkCommand(call.tool_input.command);
    if (!result.ok) message = refusalMessage(result);
  } catch {
    return refuse('the check failed');
  }
  if (message === undefined) process.exit(0);
  block(message);
});
