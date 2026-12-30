// Pure parser for the guardrail config (.nakama.conf): key=value lines, # comments.
// `stage` has no default: it is absent until set, and any value but new, established or live throws.

export const DEFAULTS = Object.freeze({
  check_command: '',
  main_branch: 'main',
  plans_dir: 'docs/plans',
});

export const STAGES = Object.freeze(['new', 'established', 'live']);

export function parseConfig(text) {
  const config = { ...DEFAULTS };
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key === 'stage' && value !== '') {
      if (!STAGES.includes(value)) throw new Error(`stage must be one of ${STAGES.join(', ')} (got "${value}")`);
      config.stage = value;
      continue;
    }
    if ((key in DEFAULTS || key === 'personas_dir' || key === 'ticket_check_command') && value !== '') config[key] = value;
  }
  return config;
}
