// Where the kit's files are: one answer for every script, in an installed repo or in the
// kit's own source tree. No script builds a docs/agents/... path by hand.
//
//   installed: scripts/, docs/agents/staffing.json, docs/agents/adapters, docs/agents/roles
//   source:    kit/scripts/, kit/docs/agents/staffing.json, kit/adapters, kit/docs/agents/roles
//
// The layout is told by the files themselves. Installed wins when both exist, so an
// installed repo is never read as source.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Adapter directories of both layouts, relative to the root. land guards the settings files of either. */
export const ADAPTER_DIRS = ['docs/agents/adapters', 'kit/adapters'];

const INSTALLED_STAFFING = 'docs/agents/staffing.json';
const SOURCE_SCRIPT = 'kit/scripts/dispatch.mjs';
const SOURCE_STAFFING = 'kit/docs/agents/staffing.json';

/** The root override: NAKAMA_REPO_ROOT, else the calling script's own alias. Null when neither is set. */
export function rootOverride(env, alias) {
  for (const name of ['NAKAMA_REPO_ROOT', alias]) {
    if (name && env?.[name]) return { name, value: env[name] };
  }
  return null;
}

/**
 * The real path of a root override. Throws one clean Error naming the variable when the path
 * does not exist, so a caller can print it as a single line instead of an ENOENT stack.
 */
export function overrideRoot(override) {
  const abs = path.resolve(override.value);
  if (!fs.existsSync(abs)) throw new Error(`${override.name} names a path that does not exist: ${override.value}`);
  return fs.realpathSync(abs);
}

/** True when the path is the OS temp directory or inside it (real paths compared). */
export function underTmp(p) {
  const real = fs.realpathSync(path.resolve(p));
  const tmp = fs.realpathSync(os.tmpdir());
  return real === tmp || real.startsWith(tmp + path.sep);
}

/**
 * Paths of the kit under a root. root is NAKAMA_REPO_ROOT, else gitTop, else cwd.
 * Throws an Error naming both places looked at when the root holds neither layout.
 */
export function resolveKit({ cwd = process.cwd(), env = process.env, gitTop } = {}) {
  const override = rootOverride(env);
  const root = override ? overrideRoot(override) : path.resolve(gitTop ?? cwd);
  const has = (rel) => fs.existsSync(path.join(root, rel));
  let layout;
  if (has(INSTALLED_STAFFING)) layout = 'installed';
  else if (has(SOURCE_SCRIPT) && has(SOURCE_STAFFING)) layout = 'source';
  else {
    throw new Error(`no kit found at ${root}: looked for ${INSTALLED_STAFFING} (installed repo) and ${SOURCE_SCRIPT} with ${SOURCE_STAFFING} (kit source tree)`);
  }
  const at = (...parts) => path.join(root, ...parts);
  return layout === 'installed'
    ? { root, layout, scripts: at('scripts'), staffingFile: at(INSTALLED_STAFFING), adaptersDir: at('docs/agents/adapters'), rolesDir: at('docs/agents/roles'), docsDir: at('docs/agents') }
    : { root, layout, scripts: at('kit/scripts'), staffingFile: at(SOURCE_STAFFING), adaptersDir: at('kit/adapters'), rolesDir: at('kit/docs/agents/roles'), docsDir: at('kit/docs/agents') };
}
