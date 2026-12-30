import { homedir } from 'node:os';
import { join } from 'node:path';

export function session() {
  const id = process.env.CODEX_THREAD_ID?.trim();
  if (!id) return;
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  return {
    id, root: join(home, 'sessions'),
    matches: name => name.startsWith('rollout-') && name.endsWith(`-${id}.jsonl`),
  };
}

export function tokens(row) {
  if (row?.type === 'event_msg' && row.payload?.type === 'token_count') {
    return row.payload.info?.last_token_usage?.total_tokens;
  }
}
