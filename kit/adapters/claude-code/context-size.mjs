import { homedir } from 'node:os';
import { join } from 'node:path';

export function session() {
  const id = process.env.CLAUDE_CODE_SESSION_ID?.trim();
  if (!id) return;
  const home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return { id, root: join(home, 'projects'), matches: name => name === `${id}.jsonl` };
}

export function tokens(row) {
  if (row?.isSidechain) return;
  if (row?.type === 'system' && row.subtype === 'compact_boundary') {
    return row.compactMetadata?.postTokens;
  }
  if (row?.type !== 'assistant') return;
  const usage = row.message?.usage;
  if (!usage) return;
  const counts = [usage.input_tokens, usage.cache_creation_input_tokens ?? 0, usage.cache_read_input_tokens ?? 0];
  if (counts.every(n => Number.isSafeInteger(n) && n >= 0)) return counts.reduce((a, b) => a + b);
}
