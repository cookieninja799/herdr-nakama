// SessionStart hook for the `compact` source, run by Claude Code and by Codex: tells a navigator
// or helmsman to reread its card. Plain stdout becomes context. Every other case, broken
// input included, prints nothing and exits 0, so it never blocks a session.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const MANAGERS = ['navigator', 'helmsman'];

// The role a session took by hand, from how it was started. Only what the person or the agent did
// counts: a page read, a tool result or a summary may quote any of these words. Every role is
// matched, so that a session given another one loses the reminder.
const ROLE = '(navigator|helmsman|shipwright|sniper|swordsman|musician|doctor|cook|archaeologist)';
const NAMED = new RegExp(ROLE);
const COMMAND = new RegExp(`<command-name>/${ROLE}(?:-start)?</command-name>`);
// The role's name ends the clause: "the navigator's reviewer" assigns nothing.
const PROMPT = new RegExp(String.raw`^(?:The repository root is [\s\S]*?\. )?You are (?:now )?the ${ROLE}(?=\s*(?:[.,:;!(—\n]|$))`);
const CODEX_SKILL = new RegExp(String.raw`^\$${ROLE}(?:-start)?(?![\w-])`);
const SKILL = new RegExp(`^${ROLE}(?:-start)?$`);

function roleIn(record) {
  if (record?.isSidechain || record?.isMeta || record?.isCompactSummary) return null;
  const claude = record?.type === 'user' || record?.type === 'assistant';
  const message = claude ? record.message : record?.type === 'response_item' ? record.payload : null;
  const content = typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : message?.content;
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (message.role === 'user' && typeof part?.text === 'string') {
      const text = part.text.trimStart();
      const found = (text.startsWith('<command-') && text.match(COMMAND)) || text.match(PROMPT) || text.match(CODEX_SKILL);
      if (found) return found[1];
    }
    if (record.type === 'assistant' && part?.type === 'tool_use' && part.name === 'Skill') {
      const found = SKILL.exec(part.input?.skill);
      if (found) return found[1];
    }
  }
  return null;
}

function roleFromTranscript(path) {
  // A pipe would wait forever.
  if (typeof path !== 'string' || !statSync(path).isFile()) return null;
  let role = null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!NAMED.test(line)) continue;
    try {
      role = roleIn(JSON.parse(line)) ?? role;
    } catch { /* a cut-off line */ }
  }
  return role;
}

// A linked worktree's `.git` is a file, so the folder is asked of git.
function sharedGitDir() {
  try {
    const out = execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 });
    return resolve(out.replace(/\r?\n$/, ''));
  } catch {
    return '<git common dir>';
  }
}

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (input?.source === 'compact' && !input.agent_id) {
    // Dispatch marks its panes, and the mark outranks what the transcript says.
    const role = process.env.NAKAMA_ROLE ?? roleFromTranscript(input.transcript_path);
    if (MANAGERS.includes(role)) {
      const tree = /[\\/]kit[\\/]adapters[\\/]claude-code$/.test(import.meta.dirname) ? 'kit/' : '';
      console.log(`Context was compacted. Before your next action or report, a status answer included, reread ${tree}docs/agents/roles/${role}.md, `
        + `docs/agents/habits.md and the newest notes (the latest handoff in private/handoffs/ or ${sharedGitDir()}/handoffs/).`);
    }
  }
} catch { /* never block a session */ }
