#!/usr/bin/env node
// The kit self-check: one command that runs the kit's own offline checks (the plan
// check, the staffing check, the adapter check) in a repo it is installed in, and exits
// non-zero with the failing check named when any fails. It checks only kit-owned files,
// so it passes on a repo the kit was just installed into and never runs the repo's own
// tests or source. It also says when Git does not run the kit's commit hook here.
//
// Call the existing offline checks so the staffing and adapter rules each have one implementation.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveKit } from './kit-paths.mjs';
import { readPlansDir } from './plans-dir.mjs';

// Each check is one existing script, named by its label, so a failure names the check.
const CHECKS = [
  ['plan check', 'check-plans.mjs'],
  ['staffing check', 'check-staffing.mjs'],
  ['adapter check', 'check-adapters.mjs'],
];

const root = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();

let kit;
try {
  kit = resolveKit({ cwd: root });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// Args each script understands: repo root, staffing file, adapters directory, all
// resolved by kit-paths so no path is built by hand.
let plans = null;
let plansRefusal = null;
try {
  plans = readPlansDir(kit.root);
} catch (err) {
  plansRefusal = err.message;
}
const args = {
  'check-plans.mjs': [kit.root, plans],
  'check-staffing.mjs': [kit.staffingFile],
  'check-adapters.mjs': [kit.staffingFile, kit.adaptersDir],
};

// The last line each script prints when it passed. A script that stopped early or never
// started can exit 0 too, so the exit code and this line must agree, as in the commit hook.
const OK_LINES = {
  'check-plans.mjs': 'Plans OK',
  'check-staffing.mjs': `${kit.staffingFile}: ok`,
  'check-adapters.mjs': `${kit.staffingFile}: every harness has an adapter`,
};

const failures = [];
for (const [label, script] of CHECKS) {
  const target = path.join(kit.scripts, script);
  console.log(`--- ${label} (${script})`);
  if (script === 'check-plans.mjs' && plansRefusal !== null) {
    console.error(plansRefusal);
    failures.push(label);
    continue;
  }
  const res = spawnSync(process.execPath, [target, ...args[script]], {
    cwd: kit.root,
    encoding: 'utf8',
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.status !== 0) {
    failures.push(label);
    continue;
  }
  // The whole last line, never part of it.
  const lastLine = res.stdout.replace(/\r?\n$/, '').split('\n').at(-1);
  if (lastLine !== OK_LINES[script]) {
    console.error(`${label}: ${script} exited 0, but its last line is not "${OK_LINES[script]}", so it counts as failed`);
    failures.push(label);
  }
}

// Git's answer without its closing newline, which is not part of a path. Throws Git's own message.
function git(cwd, ...args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(res.error?.message ?? res.stderr.trim().split('\n')[0]);
  return res.stdout.replace(/\r?\n$/, '');
}

const read = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
};

/** The pre-commit file Git runs here, at whatever scope core.hooksPath is set. */
function activeHook() {
  const top = git(kit.root, 'rev-parse', '--show-toplevel');
  // Git runs hooks from the top of the checkout, so a relative path counts from there.
  return path.resolve(top, git(top, 'rev-parse', '--git-path', 'hooks'), 'pre-commit');
}

function canRun(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** True when the hook module beside this hook is there and reads the main checkout's config, as the installer asks. */
function currentModule(file) {
  return read(path.join(path.dirname(file), 'pre-commit.mjs')).includes('nakama-hook: config-from-main');
}

/** True for the kit's own hook file in a scripts/hooks folder, whatever the age of the module beside it. */
function isKitHook(file) {
  const dir = path.dirname(file);
  return path.basename(dir) === 'hooks' && path.basename(path.dirname(dir)) === 'scripts' && /^# Herdr Nakama pre-commit:/m.test(read(file));
}

/** True for the kit's own hook, and for a hook that names it outside a comment (the line the installer prints). */
function runsKitHook(file) {
  const text = read(file);
  if (text.includes('pre-commit.mjs') && currentModule(file)) return true;
  return text.split('\n').some((line) => !/^\s*#/.test(line) && line.includes('scripts/hooks/pre-commit'));
}

function installCommand() {
  if (kit.layout === 'source') return 'npm run hooks:install';
  // The installed version, so that turning the hook on does not also upgrade the kit.
  const version = read(path.join(kit.root, '.herdr-nakama', 'version')).trim();
  return `npx herdr-nakama${/^\d[\w.+-]*$/.test(version) ? `@${version}` : ''}`;
}

/**
 * Says when Git does not run the kit's commit hook: a clone does not carry core.hooksPath, and Git
 * is silent about it. Only a message, never a failure: CI and land run this check without the hook.
 */
function reportHook() {
  let hook;
  try {
    hook = activeHook();
  } catch (err) {
    console.log(`Not checked: whether the kit's pre-commit hook is on (${err.message})`);
    return;
  }
  if (!canRun(hook)) {
    console.log("Not in force: the kit's pre-commit hook, so commits here are not checked. A clone does not carry the Git setting that turns it on.");
    console.log(`  Git finds no hook it can run at ${hook}`);
    console.log(`  Fix: run the installer from the repo root: ${installCommand()}`);
  } else if (isKitHook(hook) && !currentModule(hook)) {
    const dir = path.dirname(hook);
    console.log(`Not in force: the kit's current pre-commit hook (missing or from an older kit: ${path.join(dir, 'pre-commit.mjs')})`);
    // The source tree's hook comes with its checkout: no installer replaces it.
    console.log(kit.layout === 'source'
      ? `  Fix: update the checkout that holds it: ${dir}`
      : `  Fix: run the installer in ${path.resolve(dir, '..', '..')}; --force replaces an edited hook: ${installCommand()}`);
  } else if (!runsKitHook(hook)) {
    console.log(`Not in force: the kit's pre-commit hook, unless your own hook runs it: ${hook}`);
    console.log(`  Fix: run the installer from the repo root. It prints the line to add to your hook: ${installCommand()}`);
  }
}

if (failures.length > 0) {
  console.error(`Kit self-check FAILED: ${failures.join(', ')}`);
  process.exitCode = 1;
} else {
  console.log('Kit self-check OK: plan, staffing and adapter checks all pass');
}
reportHook();