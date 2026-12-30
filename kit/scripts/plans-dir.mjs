// The plans folder setting (plans_dir in .nakama.conf), checked in one place for land and
// the kit self-check. A bad value throws: no caller falls back to docs/plans.

import fs from 'node:fs';
import path from 'node:path';
import { parseConfig } from './guardrail-config.mjs';

/**
 * The setting as a plain repo-relative folder with / separators ("./work//plans/" is
 * "work/plans"). The folder need not exist. Throws when the value is absolute, names no
 * folder below the root, or has a part that is not letters, digits, _ . - starting with a
 * letter, digit or _ (so no "..", ".git", ".plans", spaces or pattern characters). It reads
 * the text only: land's folder is in a git tree, not in the checkout. A caller that grants
 * writes must check for links itself.
 */
export function plansDir(value) {
  const refuse = (why) => { throw new Error(`plans_dir in .nakama.conf ("${value}") ${why}`); };
  const text = String(value ?? '');
  const parts = text.split('/').filter((part) => part !== '' && part !== '.');
  // Each part is checked after the split: "./-p" must not come back as "-p".
  if (path.isAbsolute(text) || parts.length === 0 || parts.some((part) => !/^\w[\w.-]*$/.test(part))) {
    refuse('must be a plain folder inside the repository.');
  }
  return parts.join('/');
}

/** plansDir of a .nakama.conf's text; docs/plans without the setting. */
export function plansDirIn(text) {
  // Only this setting's own lines, split as parseConfig splits them: a bad `stage` is not its error.
  return plansDir(parseConfig(text.split('\n').filter((line) => /^\s*plans_dir\s*=/.test(line)).join('\n')).plans_dir);
}

/** plansDirIn of the .nakama.conf in `root`; docs/plans without the file. */
export function readPlansDir(root) {
  const conf = path.join(root, '.nakama.conf');
  return plansDirIn(fs.existsSync(conf) ? fs.readFileSync(conf, 'utf8') : '');
}
