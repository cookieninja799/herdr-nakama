// Pre-commit guardrail. Order: staged-files check, plan check (time-bounded), the check command,
// then the staged-files check again.
// Quiet on pass: one summary line. On failure: the failing step's output (of the check command,
// the last lines and the path of the full log), then the reason and fix, and the commit is blocked
// (exit 1).
// The installer and hooks:install point core.hooksPath only at a copy carrying this marker:
// nakama-hook: config-from-main

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../guardrail-config.mjs';

const PLAN_CHECK_TIMEOUT_MS = 30_000;
const MAX_NAMES = 10;
const SHOWN_LINES = 60;
const hooksDir = path.dirname(fileURLToPath(import.meta.url));
const planCheck = path.join(hooksDir, '..', 'check-plans.mjs');

function block(step, why, fix) {
  console.error(`pre-commit blocked by ${step}: ${why}`);
  console.error(`  Fix: ${fix}`);
  process.exit(1);
}

const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
const root = top.status === 0 ? top.stdout.trim() : process.cwd();

// The config says what the hook runs, so it comes from the main checkout, never from a
// linked worktree's branch; trustedConf says which copy counts in a clone dispatch made. Plans and
// the check command still judge `root`.
function gitPath(flag) {
  const r = spawnSync('git', ['rev-parse', flag], { cwd: root, encoding: 'utf8' });
  // An empty answer is none: resolved, it would be the checkout itself.
  return r.status === 0 && r.stdout.trim() !== '' ? fs.realpathSync(path.resolve(root, r.stdout.trim())) : null;
}
// This worktree's own git directory, asked once: the config read and the check log both use it.
const ownGitDir = gitPath('--git-dir');

function mainCheckout() {
  const common = gitPath('--git-common-dir');
  if (common === null) return block('the config read', 'git cannot resolve the common directory', 'check this checkout with git status.');
  if (ownGitDir === common) return root;
  const dotGit = path.join(path.dirname(common), '.git');
  // A bare store can be named .git too. Git's own GIT_DIR would answer for this worktree instead.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: path.dirname(common), encoding: 'utf8', env });
  if (fs.existsSync(dotGit) && fs.realpathSync(dotGit) === common && inside.stdout?.trim() === 'true') return path.dirname(common);
  return block('the config read', 'cannot find the main checkout of this linked worktree (bare or separate git dir)', 'commit from the main checkout.');
}

const CONF = '.nakama.conf';
const checkout = mainCheckout();
const configPath = path.join(checkout, CONF);
const localConf = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
const { text: confText, from: confFrom } = trustedConf();
const config = parseConfig(confText);
if (confFrom && confText !== localConf) console.error(`pre-commit: ${CONF} here is not the one this check follows; that is the one ${confFrom}.`);

// A clone is its own main checkout, so its file can be the builder's own edit. A clone `dispatch --clone`
// made follows the commit it was cloned at, on every branch. Any other checkout follows its file on
// disk: git cannot tell a person's edit there from a builder's, and `land` refuses the change.
function trustedConf() {
  const local = { text: localConf, from: null };
  if (!fs.existsSync(path.join(checkout, '.git', 'dispatch-clone'))) return local;
  // In a linked worktree git's own GIT_DIR names the worktree; these questions are about `checkout`.
  const env = checkout === root ? process.env : Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...a) => spawnSync('git', ['--no-replace-objects', ...a], { cwd: checkout, encoding: 'utf8', env, maxBuffer: Infinity });
  const confAt = (commit, from) => {
    const entry = git('ls-tree', '--full-tree', commit, '--', CONF);
    if (entry.status !== 0) return block('the config read', `git cannot read ${CONF} ${from}: ${entry.stderr.trim()}`, 'check this checkout with git status.');
    if (entry.stdout === '') return { text: '', from };
    const [mode, , blob] = entry.stdout.split(/\s/);
    const file = mode.startsWith('100') ? git('cat-file', 'blob', blob) : null;
    if (file?.status !== 0) return block('the config read', `${CONF} ${from} is not a regular file git can read`, `ask the captain to commit ${CONF} as a plain file on main.`);
    return { text: file.stdout, from };
  };

  const [start, how] = (git('log', '-g', '--format=%H%x09%gs', 'HEAD', '--').stdout ?? '').trimEnd().split('\n').at(-1).split('\t');
  if (!how?.startsWith('clone:')) {
    return block('the config read', 'the reflog of this clone no longer names the commit it was cloned at', 'ask your caller to fetch the branch back and commit in a linked worktree.');
  }
  return confAt(start, `at the commit this clone started from (${start.slice(0, 7)})`);
}

// The checks read the working tree; the commit holds the index. So they must show the same tracked
// files, or a pass would be about something else. Git's GIT_INDEX_FILE stays set here: with
// `git commit -a` or `git commit <file>` it names the index this commit is made from.
// What `git status` does not show (ignored files, assume-unchanged, skip-worktree) is not seen.
function workingTree() {
  const res = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames',
    '--untracked-files=normal', '--ignore-submodules=untracked'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity });
  if (res.status !== 0) {
    block('the staged-files check', `git status failed: ${(res.stderr || res.error?.message || `killed by ${res.signal}`).trim()}`, 'check this checkout with git status.');
  }
  // Each entry is two status letters, a space and the path. The second letter is working tree against index.
  const entries = res.stdout.split('\0').filter(Boolean).map((e) => ({ state: e.slice(0, 2), file: e.slice(3) }));
  return {
    unstaged: entries.filter((e) => e.state !== '??' && e.state[1] !== ' ').map((e) => e.file),
    untracked: entries.filter((e) => e.state === '??').map((e) => e.file),
  };
}

// Every index entry as git prints it: mode, blob, stage, tab, path.
function indexEntries() {
  const res = spawnSync('git', ['ls-files', '--stage', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity });
  if (res.status !== 0) {
    block('the staged-files check', `git ls-files failed: ${(res.stderr || res.error?.message || `killed by ${res.signal}`).trim()}`, 'check this checkout with git status.');
  }
  return new Set(res.stdout.split('\0').filter(Boolean));
}

function listed(files) {
  const names = files.slice(0, MAX_NAMES).map((f) => (/[\x00-\x1f\x7f]/.test(f) ? JSON.stringify(f) : f)).join(', ');
  return files.length > MAX_NAMES ? `${names} and ${files.length - MAX_NAMES} more` : names;
}

function inPlans(file) {
  const rel = path.relative(path.resolve(root, config.plans_dir), path.join(root, file));
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// Detached HEAD or a failed branch lookup keeps the full check.
let ticketCheck = false;
if (config.ticket_check_command) {
  const branch = spawnSync('git', ['symbolic-ref', '--quiet', 'HEAD'], { cwd: root, encoding: 'utf8' });
  const ref = branch.stdout?.trim();
  if (branch.status === 0 && ref.startsWith('refs/heads/') && ref !== `refs/heads/${config.main_branch}`) {
    ticketCheck = true;
  }
}

const command = ticketCheck ? config.ticket_check_command : config.check_command;
const before = workingTree();
const stagedBefore = indexEntries();
// Without a check command only the plan check runs, and it judges the plans folder alone.
const unstaged = command === '' ? before.unstaged.filter(inPlans) : before.unstaged;
if (unstaged.length > 0) {
  block(
    'the staged-files check',
    `the checks read the working tree, and these files differ there from what this commit holds: ${listed(unstaged)}`,
    'make the files on disk match what this commit holds, then commit again. ' +
      'Save any staged work you want to keep first. ' +
      'To commit every tracked change as it is on disk, run git add -u, then git commit with no file names (this replaces any staged version). ' +
      'To leave an edit out, save it outside the repo and undo it here. Avoid git stash, which can drop a merge in progress.',
  );
}

/** Refuses with the check's whole output; exits only once stderr has taken all of it. */
async function blockPlans(why, fix) {
  const refusal = Buffer.from(`pre-commit blocked by the plan check: ${why}\n  Fix: ${fix}\n`);
  await new Promise((done) => process.stderr.write(Buffer.concat([planOut, planErr, refusal]), done));
  process.exit(1);
}

const quote = (arg) => `'${arg.replaceAll("'", "'\\''")}'`;

const planArgs = [planCheck, root, config.plans_dir];
const byHand = `run it by hand: node ${planArgs.map(quote).join(' ')}`;
// SIGKILL, because spawnSync waits for the check to exit and a check can ignore SIGTERM.
const plans = spawnSync(process.execPath, planArgs, {
  timeout: PLAN_CHECK_TIMEOUT_MS,
  killSignal: 'SIGKILL',
  maxBuffer: Infinity,
});
const planOut = plans.stdout ?? Buffer.alloc(0);
const planErr = plans.stderr ?? Buffer.alloc(0);
// A check that times out may already have printed a pass, so the timeout is judged first.
if (plans.error?.code === 'ETIMEDOUT') {
  await blockPlans(`it took longer than ${PLAN_CHECK_TIMEOUT_MS / 1000}s`, byHand);
}
// A crash exits 1 as findings do, and an empty script exits 0 as a pass does. Only a check
// that ran to its end prints its result last, so the exit code and that line must agree.
// The whole final line, never part of it. Only that line becomes a string: all the output can be too long for one.
let end = planOut.length;
if (planOut[end - 1] === 0x0a) end -= planOut[end - 2] === 0x0d ? 2 : 1;
const result = planOut.subarray(planOut.lastIndexOf('\n', end - 1) + 1, end).toString();
if (plans.status === 1 && /^Plans: \d+ findings?$/.test(result)) {
  await blockPlans('a plan file is malformed (see findings above)', 'apply each Fix line, then commit again.');
}
if (plans.error || plans.status !== 0 || result !== 'Plans OK') {
  const how = plans.error?.message ?? `it ended with ${plans.status ?? plans.signal} and no result line`;
  await blockPlans(`the plan check itself broke (${how}); this is not a plan finding`, byHand);
}

if (command === '') {
  console.error('pre-commit: no check_command in .nakama.conf, skipping the check command.');
  process.exit(0);
}

// The standalone hook cannot import detect-check.mjs. Keep this in sync with redirectWarning.
if (command.includes('&>')) {
  block('the check command', 'unsafe shell redirection',
    'Dash can run a check containing &> in the background and report success before it finishes. Use > file 2>&1 instead. If you need a literal &>, put the command in a script file and run that script as the check.');
}

// Hooks run with GIT_DIR, GIT_INDEX_FILE and friends set; they would leak into
// any git repo the check command touches (tests that make scratch repos).
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
// Output goes to a file in this worktree's git directory, not to the terminal: a passing check prints
// one line, a failing one its last lines. So each worktree has its own log, which goes when the worktree
// does. No input, so a question on stdin reads end of file.
// Trouble with the file decides nothing: the check then prints as it goes.
let log = null;
let fd = null;
try {
  log = path.join(ownGitDir, 'nakama-pre-commit-check.log');
  fs.rmSync(log, { force: true });
  fd = fs.openSync(log, 'a');
} catch { /* No log. */ }
// A partial commit or commit -a may use a temporary index. Keep its path
// available to source checks even after the ticket selector consumes its copy.
if (process.env.GIT_INDEX_FILE) env.NAKAMA_SOURCE_INDEX = path.resolve(root, process.env.GIT_INDEX_FILE);
else delete env.NAKAMA_SOURCE_INDEX;
const stdio = ['ignore', fd ?? 'inherit', fd ?? 'inherit'];
if (ticketCheck) {
  if (process.env.GIT_INDEX_FILE) env.NAKAMA_COMMIT_INDEX = process.env.GIT_INDEX_FILE;
  // Keep the selector's short report separate from arbitrary test output.
  env.NAKAMA_CHECK_REPORT_FD = '3';
  stdio.push('pipe');
}
const check = spawnSync(command, {
  shell: true,
  cwd: root,
  env,
  stdio,
});
const report = check.output?.[3]?.toString();
const mode = ['selected tests', 'full suite', 'no tests'].includes(report) ? ` — ${report}` : '';
if (check.status !== 0) {
  if (fd !== null) {
    // tail writes the lines itself, however long they are and however slowly they are read.
    spawnSync('tail', ['-n', String(SHOWN_LINES), log], { stdio: ['ignore', 'inherit', 'inherit'] });
    console.error(`pre-commit: the last ${SHOWN_LINES} lines at most of the check output are above; full output: ${log}`);
  }
  block(
    `the check command \`${command}\`${mode}`,
    `it exited with ${check.status ?? check.signal}`,
    'fix what it reports, then commit again.',
  );
}

// A check that fixes files passes on the fixed ones, while the commit holds the old ones. One that
// also stages its change moves both sides, so the index must match its own state from before too.
const stagedAfter = indexEntries();
const restaged = [...stagedBefore].filter((e) => !stagedAfter.has(e))
  .concat([...stagedAfter].filter((e) => !stagedBefore.has(e)))
  .map((e) => e.slice(e.indexOf('\t') + 1));
const changed = [...new Set([...workingTree().unstaged, ...restaged])];
if (changed.length > 0) {
  block(
    'the staged-files check',
    `these files changed while the check ran, so what it passed on may not be what this commit would hold: ${listed(changed)}`,
    'look at the changes (git diff HEAD), stage the ones you want with git add, undo the rest, then commit again.',
  );
}

const leftOut = before.untracked.length > 0 ? `, but run with untracked files this commit leaves out: ${listed(before.untracked)}` : '';
console.log(`pre-commit: plans OK, check OK${config.ticket_check_command ? ` (${command}${mode})` : ''}${leftOut}`);
