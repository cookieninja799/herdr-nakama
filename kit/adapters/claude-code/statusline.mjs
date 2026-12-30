// Prints the context a Claude Code pane has used, as `<used>k / <size>k` (for example `113k / 200k`).
// Reads the status line's session JSON on stdin only. Writes nothing else, never throws, exits 0.
// The size is the context window the JSON reports; /context may show a smaller auto-compact window,
// and the counts read 0 before the first reply and after /compact.
import { readFileSync } from 'node:fs';

const k = (n) => `${Math.round(n / 1000)}k`;

try {
  const json = JSON.parse(readFileSync(0, 'utf8'));
  const cw = json?.context_window;
  const size = cw?.context_window_size;
  if (Number.isFinite(size) && size > 0) {
    const used = Number.isFinite(cw.total_input_tokens) && cw.total_input_tokens > 0 ? cw.total_input_tokens : 0;
    process.stdout.write(`${k(used)} / ${k(size)}\n`);
  }
} catch {
  // empty or malformed stdin: print nothing
}
process.exit(0);
