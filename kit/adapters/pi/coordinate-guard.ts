// @ts-nocheck
// The project's tsc may include this file. pi runs it; that check must not read it.
import { existsSync, lstatSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_PLANS = 'docs/plans';

// Load the folder check from the kit this file is part of, never from the working folder: a copy planted
// there could open any folder. This file's own place names the one path; from any other place, load nothing.
async function plansFolder(cwd) {
  const here = dirname(fileURLToPath(import.meta.url));
  const isIn = (place) => here.endsWith(join(sep, place));
  const scripts = isIn('docs/agents/adapters/pi') ? '../../../../scripts' : isIn('kit/adapters/pi') && '../../scripts';
  const file = scripts && resolve(here, scripts, 'plans-dir.mjs');
  if (!file || !existsSync(file)) {
    throw new Error('the plans_dir check (scripts/plans-dir.mjs) is not where this guard looks. Load the guard by its exact path, or reinstall the kit.');
  }
  // A linked setting could point at a plan, which the coordinator may edit.
  if (lstatSync(resolve(cwd, '.nakama.conf'), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('.nakama.conf is a link. Make it a plain file.');
  }
  return (await import(pathToFileURL(file).href)).readPlansDir(cwd);
}

// pi rewrites some path spellings before it writes, and which ones changes between its versions. A path of only
// these characters is never rewritten, so pi writes the file checked here. Never change the path pi was given.
const PLAIN_PATH = /^[\w./-]+$/;

function planFile(cwd, dir, file) {
  if (!PLAIN_PATH.test(file)) return false;
  const target = resolve(cwd, file);
  const parts = relative(cwd, target).split(sep);
  const plans = dir.split('/');
  if (parts.length <= plans.length || plans.some((part, i) => parts[i] !== part)) return false;
  // The setting may name a folder that holds code, such as scripts.
  if (dir !== DEFAULT_PLANS && !target.endsWith('.md')) return false;

  // A new plan may have missing parents. Never follow a link out of the plans tree.
  let current = cwd;
  let stat;
  for (const part of parts) {
    current = resolve(current, part);
    stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) return false;
  }
  // pi writes in place, so a hard link would change the file under its other name too.
  return !(stat?.isFile() && stat.nlink > 1);
}

function crewCommand(command) {
  // Reject shell operators even inside quotes. Only the named programs may run.
  if (/[;&|<>$()`\\\r\n]/.test(command)) return false;
  return /^(?:git|herdr|node (?:kit\/)?scripts\/(?:dispatch|land|crew-status)\.mjs)(?: |$)/.test(command.trim());
}

export default function coordinateGuard(pi) {
  pi.on('tool_call', async ({ toolName, input }, { cwd }) => {
    if (['edit', 'write'].includes(toolName)) {
      let dir;
      try {
        dir = await plansFolder(cwd);
      } catch (err) {
        return { block: true, reason: `Coordinators may edit nothing: ${err.message}` };
      }
      if (!planFile(cwd, dir, input.path)) {
        return { block: true, reason: `Coordinators may edit only ${dir} files${dir === DEFAULT_PLANS ? '' : ' that end in .md'}, and no links. Give a relative path of only letters, digits and _ . - /.` };
      }
    }
    if (toolName === 'bash' && !crewCommand(input.command)) {
      return { block: true, reason: 'Run one plain git, herdr, dispatch, land or crew-status command.' };
    }
  });
}
