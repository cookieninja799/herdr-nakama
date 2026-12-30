// @ts-nocheck
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export default function cloneTrust(pi) {
  pi.registerFlag('trust-kit-clone', { type: 'string', description: 'Path of the fresh kit clone to trust' });
  // In pi 1.9.0 project_trust runs before getFlag has a value. Dispatch puts
  // these arguments first so a later argument (including a prompt) cannot opt in.
  const [option, extension, flag, folder] = process.argv.slice(2);
  let clone;
  if (option === '-e' && flag === '--trust-kit-clone' && folder && isAbsolute(folder)) {
    try {
      const self = realpathSync(fileURLToPath(import.meta.url));
      const launch = realpathSync(process.cwd());
      if (realpathSync(extension) === self && realpathSync(folder) === launch) clone = launch;
    } catch { /* Leave unresolved paths to pi. */ }
  }
  pi.on('project_trust', ({ cwd }) => {
    try {
      if (clone && realpathSync(cwd) === clone) return { trusted: 'yes' };
    } catch { /* Leave an unresolved folder to pi. */ }
    return { trusted: 'undecided' };
  });
}
