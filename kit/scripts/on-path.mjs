// The one check for "is this program on this machine". Every kit script asks here.
import nodeFs from 'node:fs';
import path from 'node:path';

/** What to tell a person about a program whose status is 'hidden'. */
export const HIDDEN = 'hidden: on PATH, but its file cannot be read from this session';

/**
 * Looks for a command (a name on searchPath, or a path) and returns { status, file }:
 * - found: `file` is one that can be executed.
 * - hidden: a link is there but its target cannot be read, as inside a sandbox.
 * - missing: neither.
 * A later PATH entry that is found wins over an earlier hidden one.
 */
export function findOnPath(command, searchPath = process.env.PATH ?? '', fs = nodeFs) {
  const candidates = command.includes('/') ? [command]
    : searchPath.split(path.delimiter).filter(Boolean).map(dir => path.join(dir, command));
  let status = 'missing';
  for (const file of candidates) {
    let link;
    try { link = fs.lstatSync(file).isSymbolicLink(); }
    catch { continue; }
    if (link) {
      try { fs.accessSync(file, fs.constants.R_OK); }
      catch {
        status = 'hidden';
        continue;
      }
    }
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return { status: 'found', file };
    } catch { /* Cannot be executed: keep looking. */ }
  }
  return { status, file: null };
}

export const onPath = (...args) => findOnPath(...args).status;
