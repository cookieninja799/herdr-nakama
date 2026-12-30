#!/usr/bin/env node
// land [--ticket <path>] <branch>: lands a finished ticket branch on main.
// Rebase on a throwaway branch in its own worktree, run the check command there,
// push the checked commit to origin main (fast-forward only, never with force), then
// fast-forward the shared checkout. The original branch is never touched.
//
// Two lands of different branches may run at once in one checkout. Origin arbitrates:
// the push goes from the throwaway worktree, and a land that loses it rebases, checks
// again and lands after the winner. The shared working tree and index are read and
// moved only under the checkout lock, and moved only after origin took the push.

import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sharedCheckout, probeCheckout, checkoutRefusal, shellQuote, ticketNumber } from './dispatch-core.mjs';
import { redirectWarning } from './detect-check.mjs';
import { parseConfig, DEFAULTS } from './guardrail-config.mjs';
import { plansDir, plansDirIn } from './plans-dir.mjs';
import { resolveKit, rootOverride, overrideRoot, underTmp, ADAPTER_DIRS } from './kit-paths.mjs';
import { carriedReviews, decideLand, decideReview, formatRefusals, formatWarnings, loosenedDeclarations, ownWorktree, parseLandArgs, quoteWord, settingsIn, stoppedMoveFix } from './land-decision.mjs';
import { ownedPaths } from './plan-check.mjs';
import { parseLog, reviewResults, buildersOf, ticketMatcher } from './call-log.mjs';

const MAX_RESTARTS = 3;
const SHOWN_LINES = 60;

// Test hook: NAKAMA_REPO_ROOT (or its alias LAND_REPO_ROOT) points land at another repo.
// Honoured only inside the OS temp directory, so it can never redirect a real landing:
// the override changes which repo is pushed.
function resolveRoot(env) {
  const hook = rootOverride(env, 'LAND_REPO_ROOT');
  if (hook === null) return null;
  let real;
  try { real = overrideRoot(hook); } catch (e) { fail(`land: ${e.message}`); }
  if (!underTmp(real)) fail(`land: ${hook.name} is honoured only inside the OS temp directory.`);
  return real;
}

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
// Review, replay and check the objects that the push will send.
cleanEnv.GIT_NO_REPLACE_OBJECTS = '1';
// Old-style grafts also change ancestry. Point git at a missing file for this run.
cleanEnv.GIT_GRAFT_FILE = path.join(os.tmpdir(), `nakama-no-grafts-${randomUUID()}`);

function fail(text) {
  console.error(text);
  process.exit(1);
}

// `--ticket <path>` (or `--ticket=<path>`) names the ticket file outright. It is taken out
// here, so the rest of the line is parsed as before.
function takeTicketFlag(argv) {
  const rest = [];
  let ticket = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg !== '--ticket' && !arg.startsWith('--ticket=')) { rest.push(arg); continue; }
    const value = arg === '--ticket' ? argv[i += 1] : arg.slice('--ticket='.length);
    if (value === undefined || value === '' || value.startsWith('-')) {
      fail(`land: --ticket needs a path. ${USAGE}`);
    }
    ticket = value;
  }
  return { rest, ticket };
}

const USAGE = 'Usage: land [--ticket <path>] <branch>';
const flag = takeTicketFlag(process.argv.slice(2));
const args = parseLandArgs(flag.rest);
if (args.unknown.length > 0) fail(`land: unknown argument(s) ${args.unknown.join(' ')}. ${USAGE}`);

// Only the final LF belongs to Git. Other whitespace can name another checkout.
const gitPath = (output) => output.replace(/\n$/, '');

let root = resolveRoot(process.env);
if (root === null) {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', env: cleanEnv });
  if (top.status !== 0) fail('land: not inside a git repository.');
  root = gitPath(top.stdout);
}

const gitAt = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: cleanEnv });
// No output cap: the changes since an old review can be over spawnSync's default 1 MiB.
const gitWhole = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: cleanEnv, maxBuffer: Infinity });
const gitBytes = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'latin1', env: cleanEnv, maxBuffer: Infinity });
const git = (...a) => gitAt(root, ...a);
const out = (...a) => git(...a).stdout.trim();
const ok = (...a) => git(...a).status === 0;

// A git call that died says nothing, and nothing must never read as "nothing found".
// `needs` names what the call was to tell.
function refuseGit(needs, res, fix = 'land again; if it fails again, check this repository with `git status` and `git fetch origin`.') {
  const said = (res.stderr || res.error?.message || (res.signal ? `killed by ${res.signal}` : `exit ${res.status}`)).trim();
  refuse('git-failed', `git could not tell ${needs} (${said})`, fix);
}

// Refuses outside decideLand. Our own throwaway goes first, if it exists.
function refuse(rule, why, fix) {
  const text = formatRefusals([{ rule, why, fix }]);
  if (wt) drop(text);
  fail(text);
}

// The output of a call that must succeed. An answer cut short at Node's size limit can still exit 0.
function must(needs, res) {
  if (res.status !== 0 || res.error) refuseGit(needs, res);
  return res.stdout;
}

const isFullId = (id) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id);

// A full commit id, never an empty or partial one: an empty id in a push asks origin to
// delete the branch.
function fullId(needs, res) {
  const id = must(needs, res).trim();
  if (!isFullId(id)) refuseGit(needs, { stderr: `not a full commit id: "${id}"` });
  return id;
}

// The commit `rev` names, or '' when there is none. With --verify --quiet, git exits 1 for
// "none"; any other failure refuses.
function commitOrNone(rev) {
  const res = git('rev-parse', '--verify', '--quiet', rev);
  return res.status === 1 ? '' : fullId(`which commit ${rev} is`, res);
}

// Exit 1 is git's "no"; any other failure refuses.
function isAncestor(a, b, ...options) {
  const res = git(...options, 'merge-base', '--is-ancestor', a, b);
  return res.status === 1 ? false : must(`whether ${a} is in the history of ${b}`, res) !== null;
}

// A writable git directory can still sit inside a read-only checkout.
const commonDir = git('rev-parse', '--git-common-dir');
const gitDir = commonDir.status === 0 ? path.resolve(root, gitPath(commonDir.stdout)) : null;
const sharedRoot = sharedCheckout(root, gitDir);
try {
  probeCheckout(fs, root);
  if (sharedRoot !== root) probeCheckout(fs, sharedRoot);
} catch {
  fail(`land: ${checkoutRefusal(process.cwd(), process.argv[1], process.argv.slice(2))}`);
}

const confPath = path.join(root, '.nakama.conf');
const config = parseConfig(fs.existsSync(confPath) ? fs.readFileSync(confPath, 'utf8') : '');
const main = config.main_branch;
const branch = args.branch;
const throwaway = `land/${branch}`;

const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// Where origin has main and the ticket branch ('' when it has no such branch), as of the
// last fetch that worked. Every decision reads these, never `origin/<main>`: another fetch
// can move that ref at any time, and a tag or a configured refspec can point it elsewhere.
let originMain = '';
let originBranch = '';
let fetchStatus = null;
const unreadableRefs = 'git could not tell what origin holds because it could not read the fetched refs.';

// Fetches main and the ticket branch by name, so no configured refspec can leave them out or
// redirect them (`--refmap=`). They go to the usual remote-tracking refs, for the person, and
// to refs only this call knows, which are read and deleted here. A fetch without main fails;
// the `*` lets one without the ticket branch pass. The branch is asked for whether or not it
// is here yet, and a name git does not allow fails the fetch. Nothing is pruned, so the last
// copy seen of a deleted branch stays.
// Two fetches at once can collide on a remote-tracking ref; the loser tries again.
function fetchOrigin() {
  const own = `refs/nakama-land/${randomUUID()}/`;
  const names = branch ? [main, `${branch}*`] : [main];
  const specs = names.flatMap((n) => [own, 'refs/remotes/origin/'].map((to) => `+refs/heads/${n}:${to}${n}`));
  for (let i = 1; i <= 5; i += 1) {
    fetchStatus = git('fetch', '--quiet', '--no-prune', '--refmap=', 'origin', ...specs).status;
    if (fetchStatus === 0) break;
    sleepSync(100 * i);
  }
  const listing = git('for-each-ref', '--format=%(refname) %(objectname)', own);
  const refs = new Map(listing.stdout.split('\n').filter(Boolean).map((l) => l.split(' ')));
  const deletes = [...refs.keys()].map((ref) => `delete ${ref}\n`).join('');
  spawnSync('git', ['update-ref', '--stdin'], { cwd: root, env: cleanEnv, input: deletes });
  if (fetchStatus !== 0 || listing.status !== 0 || !refs.has(own + main) || ![...refs.values()].every(isFullId)) return false;
  const next = refs.get(own + main);
  // Across retries too, including the fetch after a rejected push. A plain rebase
  // could otherwise replay the commits that were just taken off main.
  if (originMain && next !== originMain && !isAncestor(originMain, next)) {
    refuse('main-rewritten', `origin/${main} lost commits since ${originMain}`, [
      `ask who rewrote ${main}. If intentional, save your work and have the captain bring local ${main} level with origin. Do not retry with a plain rebase.`,
      `  In the clean ${branch} worktree, replay only the ticket, then check the diff for missing or restored work. Stop if unsure.`,
      `    git rebase --onto ${shellQuote(`refs/remotes/origin/${main}`)} ${originMain}`,
      ...afterRewrite(wt ? state.originHead : originBranch, 'the rebase finishes'),
    ].join('\n'));
  }
  originMain = next;
  originBranch = refs.get(own + branch) ?? '';
  return true;
}

// `.nakama.conf` as origin main has it at `base`, one of its commits; null when that commit has none.
// Anything unreadable stops the landing, because what it asks for is unknown.
function stopAtConf(why) {
  const text = `land: .nakama.conf on origin/${main} cannot be read: ${why}\n  Fix: correct that file on ${main}, then land again.`;
  if (wt) drop(text);
  fail(text);
}
function confAt(base) {
  const read = (...a) => {
    // A local replacement object must not stand in for what origin holds.
    const res = git('--no-replace-objects', ...a);
    if (res.status !== 0 || res.error) stopAtConf(res.stderr.trim() || res.error?.message || `git ${a[0]} failed`);
    return res.stdout;
  };
  const entry = read('ls-tree', base, '--', '.nakama.conf');
  if (entry === '') return null;
  const [mode, , sha] = entry.split(/\s/);
  if (!mode.startsWith('100')) stopAtConf('it is a link or a folder, not a regular file');
  return read('cat-file', 'blob', sha);
}

// The check command main has at `base`. The local file, as read at the start, counts only when
// that commit has no `.nakama.conf` or sets no check in it.
function checkCommandAt(base) {
  try {
    return parseConfig(confAt(base)).check_command || config.check_command;
  } catch (err) {
    return stopAtConf(err.message);
  }
}

function mustFetch() {
  if (fetchOrigin()) return;
  if (fetchStatus === 0) refuse('git-failed', unreadableRefs, 'check the local repository with `git status` before trying land again.');
  explainNoMain();
  refuse('git-failed', `could not fetch ${main} from origin; nothing was landed.\n${remoteFailure('fetch', fetchStatus)}`,
    'check the branch name and access to origin before trying land again.');
}

// Distinguish a missing origin or main from a transport failure when Git can tell.
function explainNoMain() {
  const remotes = git('remote');
  if (remotes.status !== 0) return;
  if (!remotes.stdout.split('\n').includes('origin')) {
    refuse('origin-remote', 'this repository has no remote named origin, and land pushes to it',
      'ask the captain to create an empty repository on your git host, add it with `git remote add origin <url>` and push the main branch to it, then land again.');
  }
  const onOrigin = git('ls-remote', 'origin', `refs/heads/${main}`);
  if (onOrigin.status !== 0 || onOrigin.stdout !== '') return;
  if (commitOrNone(`refs/heads/${main}`) !== '') {
    refuse('main-on-origin', `origin has no branch ${main}`,
      `ask the captain to push ${main} to origin, then land again. If ${main} is not your main branch, set \`main_branch\` in .nakama.conf instead.`);
  }
  refuse('main-branch', `there is no branch ${main} here or on origin; land takes that name from main_branch in .nakama.conf, and uses main when it is not set`,
    `ask the captain to set \`main_branch\` in ${sharedRoot}/.nakama.conf to the name of your main branch, commit that file alone on that branch and push the branch to origin, then land again from there.`);
}

// ---- The checkout lock --------------------------------------------------------------
// A directory in the git common directory holding a `pid` file. Ported from a modelled
// lock, made synchronous; the protocol is unchanged, so change it only with
// its model:
// - Acquire writes the pid file into a private directory and renames that onto the lock
//   in one step, so a lock directory never exists without its pid file.
// - Whoever renames the pid file to a claim file holds the right to move the directory,
//   so only one takeover or release can win.
// - A dead holder's lock is taken over; the process start time guards against pid reuse.
// No signal handler is set: a land that is killed leaves a dead holder's lock, which the
// next land takes over.

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

// Process start time (field 22 of /proc/<pid>/stat), or undefined where /proc is missing.
function readStartTime(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The command name (field 2) is in parentheses and may hold spaces; fields after the last ')' start at field 3.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[19] || undefined;
  } catch {
    return undefined;
  }
}

const PID_FILE = 'pid';
const CLAIM_PREFIX = 'pid.claim.';

function parseLockInfo(raw) {
  const [rawPid, startTime] = raw.trim().split(/\s+/);
  if (!/^\d+$/.test(rawPid ?? '')) return undefined;
  const pid = Number(rawPid);
  return Number.isInteger(pid) && pid > 0 ? { pid, startTime } : undefined;
}

const isMissing = (err) => err?.code === 'ENOENT' || err?.code === 'ENOTDIR';

// The file's contents, or undefined when it does not exist (or its directory has gone).
function readIfPresent(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw err;
  }
}

// Renames `from` to `to`; false when `from` is gone (someone else got there first).
function renameIfPresent(from, to) {
  try {
    fs.renameSync(from, to);
    return true;
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
}

function claimerOf(claimName) {
  const [pid, startTime] = claimName.slice(CLAIM_PREFIX.length).split('.');
  return parseLockInfo(`${pid ?? ''} ${startTime === '-' ? '' : (startTime ?? '')}`);
}

// Takes the lock and returns its release. Waits on a live holder, takes over a dead one.
function acquireLock(lockDir, { pollMs = 50, onMessage } = {}) {
  const pid = process.pid;
  const ownStart = readStartTime(pid);
  const content = `${pid} ${ownStart ?? ''}`.trim();
  const nonce = randomUUID();
  const pidFile = path.join(lockDir, PID_FILE);
  const claimFile = path.join(lockDir, `${CLAIM_PREFIX}${pid}.${ownStart ?? '-'}.${nonce}`);
  const newDir = `${lockDir}.new.${pid}.${nonce}`;
  let asideCount = 0;

  // A live pid with a different start time is an unrelated process that reused a dead land's pid.
  const isLive = (info) => {
    const nowStart = info.startTime === undefined ? undefined : readStartTime(info.pid);
    const reused = nowStart !== undefined && nowStart !== info.startTime;
    return isPidAlive(info.pid) && !reused;
  };

  // Moves the lock directory out of the way and deletes it. Only the holder of the claim calls this.
  const removeLockDir = () => {
    const aside = `${lockDir}.stale.${pid}.${nonce}.${asideCount}`;
    asideCount += 1;
    if (renameIfPresent(lockDir, aside)) fs.rmSync(aside, { recursive: true, force: true });
  };

  // Claims the pid file, then re-judges the holder: while we hold the claim a dead holder
  // stays dead; a live one gets its file back.
  const takeOver = () => {
    if (!renameIfPresent(pidFile, claimFile)) return;
    const raw = readIfPresent(claimFile);
    if (raw === undefined) return;
    const holder = parseLockInfo(raw);
    if (holder !== undefined && isLive(holder)) {
      renameIfPresent(claimFile, pidFile);
      return;
    }
    removeLockDir();
  };

  const prepareNewDir = () => {
    fs.rmSync(newDir, { recursive: true, force: true });
    fs.mkdirSync(newDir);
    fs.writeFileSync(path.join(newDir, PID_FILE), `${content}\n`);
  };

  let lastReportedPid;
  let reportedForeign = false;
  prepareNewDir();

  try {
    for (;;) {
      try {
        // rename(2) succeeds when lockDir is absent (or an empty directory) and fails when it holds a lock.
        fs.renameSync(newDir, lockDir);
        break;
      } catch (err) {
        if (err?.code === 'ENOENT' && !fs.existsSync(newDir)) {
          prepareNewDir();
          continue;
        }
        if (err?.code !== 'ENOTEMPTY' && err?.code !== 'EEXIST') throw err;
      }

      const raw = readIfPresent(pidFile);
      if (raw !== undefined) {
        const holder = parseLockInfo(raw);
        if (holder !== undefined && isLive(holder)) {
          if (lastReportedPid !== holder.pid) {
            lastReportedPid = holder.pid;
            onMessage?.(`land: waiting for another land to move the shared checkout (pid ${holder.pid}, lock ${lockDir})`);
          }
          sleepSync(pollMs);
          continue;
        }
        onMessage?.(`land: taking over a stale checkout lock (pid ${holder?.pid ?? raw.trim()})`);
        takeOver();
        continue;
      }

      // No pid file: another land holds a claim on it (a takeover or a release in progress), or the lock just went.
      let names;
      try {
        names = fs.readdirSync(lockDir);
      } catch (err) {
        if (isMissing(err)) continue;
        throw err;
      }
      if (names.includes(PID_FILE) || names.length === 0) continue;
      const claimName = names.find((name) => name.startsWith(CLAIM_PREFIX));
      if (claimName !== undefined) {
        const claimer = claimerOf(claimName);
        if (claimer === undefined || !isLive(claimer)) {
          // The claimer died mid-takeover or mid-release: undo its claim so the lock can be judged again.
          renameIfPresent(path.join(lockDir, claimName), pidFile);
          continue;
        }
      } else if (!reportedForeign) {
        reportedForeign = true;
        onMessage?.(`land: waiting: ${lockDir} has no pid file; if no land is running, delete it`);
      }
      sleepSync(pollMs);
    }
  } catch (err) {
    // Never leave our private directory behind when acquiring fails.
    fs.rmSync(newDir, { recursive: true, force: true });
    throw err;
  }

  // The lock is ours. Release deletes it only through a claim, so it never moves a lock another land made.
  let released = false;
  return () => {
    if (released) return;
    released = true;
    // A waiter may hold a claim on our pid file right now; it finds us alive (gives it back) or gone (deletes it).
    if (!renameIfPresent(pidFile, claimFile)) return;
    if (readIfPresent(claimFile)?.trim() === content) removeLockDir();
    else renameIfPresent(claimFile, pidFile);
  };
}

// Everything that reads or moves the shared working tree and index runs inside `locked`,
// so one land never sees another's half-moved tree. So does adding and removing a throwaway
// worktree: one land would otherwise take the entry another land is still writing for a
// leftover. Held for a few git calls at most, never across the check or the
// push. Released on every exit, `fail` included.
const LOCK_NAME = 'nakama-land.lock';
let releaseLock = null;
let lockDepth = 0;
process.on('exit', () => { if (releaseLock) releaseLock(); });

function locked(fn) {
  if (lockDepth === 0) {
    // The first lock is taken before any throwaway exists, so this never comes back here.
    if (gitDir === null) refuseGit('where the common directory is', commonDir);
    try {
      releaseLock = acquireLock(path.join(gitDir, LOCK_NAME), { onMessage: (m) => console.error(m) });
    } catch (err) {
      removeThrowawayUnlocked();
      fail(`land: could not take the checkout lock: ${err.message}`);
    }
  }
  lockDepth += 1;
  try {
    return fn();
  } finally {
    lockDepth -= 1;
    if (lockDepth === 0) {
      releaseLock();
      releaseLock = null;
    }
  }
}

// Every move of the shared checkout passes --no-overwrite-ignore: by default git replaces a file it
// ignores without a word, and it has no other copy. `read-tree` has no such option. LANGUAGE keeps
// git's words in English for moveAway, and leaves the locale of the user's filters alone.
const sharedGit = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', env: { ...cleanEnv, LANGUAGE: 'C' } });
const noHooks = ['-c', 'core.hooksPath=/dev/null'];
const switchArgs = ['switch', '--quiet', '--no-overwrite-ignore'];

// What git said when it could not move the checkout: each path it lists in quotes, without its
// advice to remove the user's files.
const moveError = (res) => (res.stderr || res.error?.message || (res.signal ? `killed by ${res.signal}` : `exit ${res.status}`))
  .replace(/^Please move or remove them.*\n/gm, '').replace(/^Aborting\n/gm, '').replace(/^\t(.*)$/gm, "  '$1'").trimEnd();

// Puts the shared checkout on main. Returns null, or why it could not. Call it inside `locked`.
function toMain() {
  const res = sharedGit(...switchArgs, main);
  return res.status === 0 ? null : `could not switch to ${main}\n${moveError(res)}`;
}

// ---- A move that stopped partway ------------------------------------------------------
// Before moveShared touches a file it notes the move in the git directory, and deletes the
// note when the move is done or taken back. A note whose `before` is still main's commit means
// the move stopped partway: land was killed, or git could not write or filter a file.
// Nothing in this part refuses: it also runs after origin took the push. It throws instead.
const moveNote = () => path.join(gitDir, 'nakama-land-move.json');
const clearMove = () => fs.rmSync(moveNote(), { force: true });

function told(options, ...a) {
  const res = spawnSync('git', a, { cwd: root, encoding: 'utf8', env: cleanEnv, maxBuffer: Infinity, ...options });
  if (res.status !== 0 || res.error) throw new Error((res.stderr || res.error?.message || `git ${a[0]} failed`).trim());
  return res.stdout;
}

// The paths a move changes, each with what it holds on either side ("<mode> <id>", or null for
// no file). A submodule counts as no file: git moves only its entry in the index.
function movedPaths(before, target) {
  const fields = told({}, 'diff-tree', '-r', '-z', '--no-renames', before, target).split('\0');
  const paths = new Map();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode, newMode, oldId, newId] = fields[i].slice(1).split(' ');
    const side = (mode, id) => (mode === '000000' || mode === '160000' ? null : `${mode} ${id}`);
    paths.set(fields[i + 1], { old: side(oldMode, oldId), now: side(newMode, newId), entry: `${newMode} ${newId}` });
  }
  return paths;
}

// What is at a path of the shared checkout: 'folder', 'file' (a link too) or null.
function kindOf(file) {
  try {
    return fs.lstatSync(path.join(root, file)).isDirectory() ? 'folder' : 'file';
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}
const hasFile = (file) => kindOf(file) === 'file';

// Notes the move, with the paths that already differed from `before`: those are the user's.
function noteMove(before, target) {
  const differs = new Set(told({}, 'diff-index', '--name-only', '-z', '--no-renames', before, '--').split('\0'));
  const mine = [...movedPaths(before, target)].filter(([file, { old }]) => differs.has(file) || hasFile(file) !== (old !== null));
  fs.writeFileSync(moveNote(), JSON.stringify({ before, target, mine: mine.map(([file]) => file) }));
}

// Which of `sides` (path -> "<mode> <id>") the working tree holds otherwise. Git compares, against
// an index of only these paths, so filters and line endings count as they do in `git status`.
function differing(sides) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nakama-land-index-'));
  const env = { ...cleanEnv, GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    told({ env, input: [...sides].map(([file, side]) => `${side}\t${file}\0`).join('') }, 'update-index', '-z', '--index-info');
    // `diff.relative` is set off as a setting: git 2.25 has no `--no-relative` and ignores the setting.
    return new Set(told({ env }, '-c', 'diff.autoRefreshIndex=true', '-c', 'diff.relative=false', 'diff', '--name-only', '-z', '--no-renames', '--no-ext-diff').split('\0'));
  } catch (err) {
    // One file that a broken filter cannot read stops git for all, so ask for each alone.
    if (sides.size === 1) return new Set(sides.keys());
    if (sides.size === 0) throw err;
    return new Set([...sides].flatMap((one) => [...differing(new Map([one]))]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// What a move that stopped partway left, or null. Changes nothing.
//   rm       new files that only the move can have made
//   restore  files the move changed, deleted or staged
//   unclear  files on the move's paths that hold neither side: cut off, or edited since
//   lock     git's own index lock, when it is there
function stoppedMove() {
  let note;
  try { note = JSON.parse(fs.readFileSync(moveNote(), 'utf8')); } catch { return null; }
  const { before, target, mine } = note;
  const ref = `refs/heads/${main}`;
  // With HEAD detached the files are the landing's, and going back to main is the only step.
  if (out('symbolic-ref', '--quiet', 'HEAD') !== ref || out('rev-parse', ref) !== before) return null;
  const paths = movedPaths(before, target);
  for (const file of mine) paths.delete(file);
  const pick = (key) => new Map([...paths].filter(([, sides]) => sides[key]).map(([file, sides]) => [file, sides[key]]));
  const notOld = differing(pick('old'));
  const notNew = differing(pick('now'));
  const staged = new Map();
  const cached = told({}, 'diff-index', '--cached', '-z', '--no-renames', before, '--').split('\0');
  for (let i = 0; i + 1 < cached.length; i += 2) {
    const [, mode, , id] = cached[i].split(' ');
    staged.set(cached[i + 1], `${mode} ${id}`);
  }
  const rm = [];
  const restore = [];
  const unclear = [];
  for (const [file, { old, now, entry }] of paths) {
    const here = hasFile(file);
    const isOld = here ? old !== null && !notOld.has(file) : old === null;
    const isNew = here ? now !== null && !notNew.has(file) : now === null;
    if (isOld && !staged.has(file)) continue;
    // A file that is gone holds no one's work: the move deletes a file before it writes the new one.
    if ((staged.has(file) && staged.get(file) !== entry) || (here && !isOld && !isNew)) unclear.push(file);
    else if (old !== null || staged.has(file)) restore.push(file);
    else rm.push(file);
  }
  // Restoring a file deletes a folder at its path, and a file where one of its folders was, so
  // each of those must be the move's own.
  const own = new Set([...rm, ...restore]);
  const others = (file) => hasFile(file) && !own.has(file);
  const inTheWay = (file) => file.split('/').slice(1).map((_, i) => file.split('/', i + 1).join('/')).find(others);
  const holdsMore = (file) => inTheWay(file) !== undefined
    || (kindOf(file) === 'folder' && fs.readdirSync(path.join(root, file), { recursive: true }).some((name) => others(`${file}/${name}`)));
  const safe = restore.filter((file) => !(paths.get(file).old && holdsMore(file)));
  // Name the file in the way: the path under it is not there to look at.
  unclear.push(...restore.filter((file) => !safe.includes(file)).map((file) => inTheWay(file) ?? file));
  const lockFile = path.resolve(root, gitPath(git('rev-parse', '--git-path', 'index.lock').stdout));
  const lock = fs.existsSync(lockFile) ? lockFile : null;
  if (!lock && rm.length + safe.length + unclear.length === 0) return null;
  return { rm, restore: safe, unclear: [...new Set(unclear)], lock, root, target, follow: followCommand() };
}

// The steps for a move that stopped partway, or null when there is none.
function stoppedFix() {
  try {
    const left = locked(stoppedMove);
    return left && stoppedMoveFix(left);
  } catch (err) {
    return `correct this first: ${err.message}. The next land then says what is left to do`;
  }
}

const followCommand = () => `git merge --ff-only --no-overwrite-ignore ${shellQuote(`refs/remotes/origin/${main}`)}`;

// Whether git could not write a path of the move, though it called the move done: `switch` exits 0
// when a folder is read-only, and the old file left there would undo the landing if committed.
function halfWritten(before, target, said) {
  if (!/^error: /m.test(said ?? '')) return false;
  const changed = new Set(told({}, 'diff-files', '--name-only', '-z').split('\0'));
  return [...movedPaths(before, target)].some(([file, { now }]) => now !== null && changed.has(file));
}

// Fast-forwards the shared checkout's main to the fetched origin main.
// Call it inside `locked`, on main. The tree and index move first, with
// HEAD detached, and git refuses to overwrite a local change or an untracked or ignored file.
// Then the ref moves, by compare-and-swap; if it cannot, the checkout goes back to main. Last,
// HEAD goes back on main. So a land killed at any step leaves no staged undo of the landing.
// Not `git merge --ff-only`: with the ref locked it leaves the change staged, and the user's
// merge settings change what it does. No hook runs for the switches. Returns null, or why the
// checkout did not follow; `stoppedMove` then says what is left half moved.
function moveShared() {
  try {
    return moveFilesThenRef();
  } catch (err) {
    return `it could not be compared with origin/${main}: ${err.message}`;
  }
}
function moveFilesThenRef() {
  const ref = `refs/heads/${main}`;
  const before = out('rev-parse', ref);
  const target = originMain;
  if (!isFullId(before) || !isFullId(target)) return `git could not read ${main} or origin/${main}`;
  if (before === target || ok('merge-base', '--is-ancestor', target, before)) return null;
  if (!ok('merge-base', '--is-ancestor', before, target)) return `${main} cannot fast-forward to origin/${main}`;
  // Someone may have switched since land looked; HEAD must not be put on main from another branch.
  if (out('symbolic-ref', '--quiet', 'HEAD') !== ref) return `the checkout is no longer on ${main}`;
  if (stoppedMove()) return 'an earlier move of it stopped partway';
  git('update-index', '-q', '--refresh');
  noteMove(before, target);
  const detached = `\nHEAD is detached: first run \`git switch --no-overwrite-ignore ${shellQuote(main)}\` there.`;
  const tree = sharedGit(...noHooks, ...switchArgs, '--detach', target);
  if (tree.status !== 0) {
    if (!stoppedMove()) clearMove();
    return `the working tree could not follow\n${moveError(tree)}`;
  }
  if (halfWritten(before, target, tree.stderr)) {
    // Back on the old commit, with the old index: what was written is then a plain leftover.
    const head = git('symbolic-ref', 'HEAD', ref);
    if (head.status !== 0) return `the working tree could not follow\n${moveError(tree)}\n${head.stderr.trimEnd()}${detached}`;
    told({ input: [...movedPaths(before, target).keys()].join('\0') }, '--literal-pathspecs', 'reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul', before);
    return `the working tree could not follow\n${moveError(tree)}`;
  }
  const moved = git('update-ref', ref, target, before);
  if (moved.status !== 0) {
    const back = sharedGit(...noHooks, ...switchArgs, main);
    if (back.status === 0 && !stoppedMove()) clearMove();
    return `the ref ${ref} could not be moved\n${moved.stderr.trimEnd()}${back.status === 0 ? '' : `\n${moveError(back)}${detached}`}`;
  }
  clearMove();
  // A commit made here meanwhile is on the detached HEAD, on top of the landing: main takes it too.
  const here = out('rev-parse', 'HEAD');
  if (here !== target && ok('merge-base', '--is-ancestor', target, here)) git('update-ref', ref, here, target);
  const head = git('symbolic-ref', 'HEAD', ref);
  return head.status === 0 ? null : `HEAD could not be put back on ${main}\n${head.stderr.trimEnd()}${detached}`;
}

// The step for an untracked or ignored file that stopped a move of the checkout, else null. Git's
// own words name the file, and the next land moves the checkout, so there is no command to print.
function moveAway(why) {
  if (!/untracked working tree files would be |would lose untracked files in them/.test(why)) return null;
  return `ask the captain to move each untracked or ignored file git names above, or the untracked or ignored files in a folder it names, out of ${root}`;
}

// ---- Two spellings of one file ---------------------------------------------------------
// A disk that ignores case keeps one file for two names in git that differ only in case. Git then
// shows one of them as changed, which stops a land. This part only words a refusal that already
// stands. It names two spellings only when a changed file of `cwd` and another name in its index
// differ only in case, open the same file, and that file holds what the other name has in the
// index and not what the changed one has: the pair is then shown to be why git sees a change.
const foldCase = (name) => name.toUpperCase().toLowerCase();

// The names git prints, or none when it could not tell: the refusal then keeps its own words.
function namesFrom(cwd, ...a) {
  const res = gitWhole(cwd, ...a);
  return res.status === 0 && !res.error ? res.stdout.split('\0').filter(Boolean) : [];
}

// [the one git shows as changed, the other], or null.
function spellingsIn(cwd) {
  const changed = namesFrom(cwd, 'diff', '--name-only', '-z', '--no-renames', '--no-ext-diff');
  if (changed.length === 0) return null;
  // name -> blob id. An entry reads "<mode> <id> <stage>\t<name>".
  const index = new Map(namesFrom(cwd, 'ls-files', '-s', '-z')
    .map((entry) => [entry.slice(entry.indexOf('\t') + 1), entry.split(' ')[1]]));
  const names = [...index.keys()];
  const onDisk = (name) => {
    try {
      const { dev, ino } = fs.lstatSync(path.join(cwd, name), { bigint: true });
      return `${dev} ${ino}`;
    } catch { return null; }
  };
  for (const file of changed) {
    const twins = names.filter((name) => name !== file && foldCase(name) === foldCase(file)
      && onDisk(file) !== null && onDisk(name) === onDisk(file));
    if (twins.length === 0) continue;
    const held = gitWhole(cwd, 'hash-object', '--', file);
    const disk = held.status === 0 && !held.error ? held.stdout.trim() : null;
    const other = twins.find((name) => index.get(name) === disk && index.get(file) !== disk);
    if (other !== undefined) return [file, other];
  }
  return null;
}

// Which of the two names a commit holds.
function heldAt(ref, pair) {
  const tree = must(`which files ${ref} holds`, gitWhole(root, 'ls-tree', '-r', '-z', '--name-only', '--full-tree', ref)).split('\0');
  return pair.filter((name) => tree.includes(name));
}

const twoNames = (holder, [a, b]) => `${holder} holds two spellings of one file, ${shellQuote(a)} and ${shellQuote(b)}. This disk ignores case and keeps one file for both, so git shows it as changed`;

// A command on one file of the index or disk. Without --literal-pathspecs git reads a name such as
// [ID].tsx as a pattern, and the command reaches other files.
const onFile = (command, file) => `\`git --literal-pathspecs ${command} -- ${shellQuote(file)}\``;
// Takes a name out of git's index only, so no file and no edit of one is lost.
const untrack = (file) => `${onFile('rm --cached', file)}, which deletes no file`;

// The way out when origin's main has already dropped one spelling and this checkout is behind it:
// git will not pull over the change it shows, so the disk gets the kept text first and the dropped
// name leaves the index. Else null.
function pullFixed(pair) {
  const kept = heldAt(originMain, pair);
  if (kept.length !== 1 || heldAt('HEAD', pair).length !== 2) return null;
  if (gitWhole(root, 'symbolic-ref', '-q', 'HEAD').stdout.trim() !== `refs/heads/${main}`) return null;
  if (gitWhole(root, 'merge-base', '--is-ancestor', 'HEAD', originMain).status !== 0) return null;
  const gone = pair.find((name) => name !== kept[0]);
  return `origin/${main} already keeps only ${shellQuote(kept[0])}. Ask the captain to run these in this checkout, in this order, with no commit between: ${onFile('checkout', kept[0])}, then ${onFile('rm --cached', gone)}, then \`git pull --ff-only origin ${shellQuote(main)}\`. git already holds the text the file has now.`;
}

const fixOnMain = ([changed, other]) => `ask the captain to take one spelling out of ${main}; land cannot. Compare them with \`git show ${shellQuote(`refs/remotes/origin/${main}:${changed}`)}\` and \`git show ${shellQuote(`refs/remotes/origin/${main}:${other}`)}\`. Then in a checkout of ${main}, ${untrack(changed)}, commit that alone, and push ${main}; text wanted from that one goes into the other in a later commit. Do not commit the file as git shows it now.`;

// For the shared checkout: what `clean-tree` says when the pair is why, or part of why.
function spellingsRefusal(refusal) {
  const pair = spellingsIn(root);
  if (pair === null) return refusal;
  const onMain = heldAt(originMain, pair).length === 2;
  const fix = onMain ? fixOnMain(pair)
    : pullFixed(pair) ?? `ask the captain to leave one spelling in this checkout: origin/${main} does not hold both. Save any uncommitted edit of the file first.`;
  return { ...refusal, why: `${refusal.why}: ${twoNames(onMain ? main : 'this checkout', pair)}`,
    fix: `${fix} Commit or set aside any other change, then land again.` };
}

// For a rebase that stopped: the refusal's words when the pair is in the throwaway, else null.
function rebaseSpellings(pair, base) {
  if (pair === null) return null;
  const onBase = heldAt(base, pair);
  if (onBase.length === 2) return { why: twoNames(main, pair), fix: `${fixOnMain(pair)} Then land again.` };
  const onBranch = heldAt(state.review.branchHead, pair).length === 2;
  const gone = onBase.length === 1 ? pair.find((name) => name !== onBase[0]) : pair[0];
  const spelled = onBase.length === 1 ? ` ${main} spells it ${shellQuote(onBase[0])}.` : '';
  const step = onBranch ? `on ${branch}, run ${untrack(gone)}, and commit.` : `make the commits of ${branch} again with one spelling.`;
  return {
    why: twoNames(onBranch ? branch : `the rebase of ${branch} onto ${main}`, pair),
    fix: `${step}${spelled} Also no commit that ${branch} adds to ${main} may hold both: if an earlier one does, make those commits again. Then land again.`,
  };
}

// The commit a rebase stopped at, else ''. Some gits write the file for a signing or hook failure
// too, so it does not say why. It picks the words of a refusal, no more.
function stoppedCommit(tree) {
  const file = gitPath(gitAt(tree, 'rev-parse', '--git-path', 'rebase-merge/stopped-sha').stdout);
  try { return fs.readFileSync(path.resolve(tree, file), 'utf8').trim(); } catch { return ''; }
}

// ---- Whether the edits are where they were reviewed ---------------------------------------
// Git replays commits in two ways, as patches or by merging whole files, and which one a plain
// `git rebase` uses depends on its version and the user's settings. Each can put an edit in another
// file or place, or lose it, without a word. So land replays the ticket in both ways and refuses when
// they do not give the files the landing has. It only refuses: the commit that lands is always the one
// the plain rebase made. Both ways can still agree on a wrong place, and land cannot see that.

// The commit the branch left main at, or the empty tree when the two share no history.
function leftMainAt(onto, head) {
  const needs = `where ${branch} left ${main}`;
  const res = git('merge-base', onto, head);
  return fullId(needs, res.status === 1 ? git('hash-object', '-t', 'tree', '/dev/null') : res);
}

function sameFiles(a, b) {
  const res = git('diff-tree', '--quiet', '--ignore-submodules=none', a, b);
  return res.status === 1 && !res.error ? false : must(`what differs between ${a} and ${b}`, res) !== null;
}

// How many renamed and edited files git compares: the default of a git of today, and more than an old one's.
const RENAME_LIMIT = 'merge.renameLimit=7000';

// Replays the ticket in both ways, in a throwaway of its own: its forced checkouts would wipe what a hook
// of the user left in the landing's tree, and the landing must refuse that as it always did. It only notes
// what each way gave, so the landing rebase still refuses in its own words: `commit`, the end of the
// replay; `stoppedAt` with the files in conflict; or `failed`, a git call that did not do its work. The
// user's settings that keep git from following a renamed folder are overruled. It works on the throwaway
// branch, not detached, so that the next land clears the entry of a land killed here.
function replayBothWays(onto, head) {
  const settings = ['merge.renames=true', RENAME_LIMIT, 'merge.directoryRenames=conflict', 'apply.whitespace=nowarn', 'rerere.enabled=false',
    'rebase.updateRefs=false', 'commit.gpgSign=false', 'submodule.recurse=false'].flatMap((one) => ['-c', one]);
  const replay = (way) => {
    const run = (...a) => gitWhole(wt, ...noHooks, ...settings, '-c', `rebase.backend=${way}`, ...a);
    // Git before 2.26 does not know rebase.backend, and replays patches unless told --merge.
    let res = run('rebase', '--quiet', ...(way === 'merge' ? ['--merge'] : []), onto);
    for (let last = ''; res.status !== 0;) {
      const stoppedAt = run('rev-parse', '--verify', '--quiet', 'REBASE_HEAD').stdout.trim();
      const unmerged = run('diff', '--name-only', '--diff-filter=U');
      const status = run('status', '--porcelain');
      const clean = status.stdout === '' && !/^CONFLICT \(/m.test(res.stdout);
      if (res.status === null || res.error || unmerged.status !== 0 || status.status !== 0 || stoppedAt === '' || (clean && stoppedAt === last)) return { way, failed: res };
      if (!clean) return { way, stoppedAt, files: unmerged.stdout.split('\n').filter(Boolean) };
      // Nothing to resolve, as at a commit main already holds. No need to ask why: if the skip loses
      // a change, the files differ.
      last = stoppedAt;
      res = run('rebase', '--skip');
    }
    const end = run('rev-parse', '--verify', 'HEAD^{commit}');
    return end.status === 0 && isFullId(end.stdout.trim()) ? { way, commit: end.stdout.trim() } : { way, failed: end };
  };
  return ['apply', 'merge'].map((way) => {
    const gave = replay(way);
    if (!gave.commit) gitAt(wt, ...noHooks, 'rebase', '--abort');
    // Forced, because a filter or a replaced object can make git see an edit in this tree of land's own.
    must(`where ${branch} starts`, gitAt(wt, ...noHooks, 'checkout', '--quiet', '--force', '-B', throwaway, head));
    return gave;
  });
}

// Refuses a landing whose files a replay does not give.
function checkPlaces(onto, head, rebased, replays) {
  const twoWays = (how) => refuse('lands-where-reviewed', `git can replay ${branch} on ${main} in two ways, and here ${how}. So a change of ${branch} could land in the wrong place or get lost, and land cannot tell. ${branch} was not changed`, rebaseFix(head, state.originHead));
  const needs = `what another replay of ${branch} gives`;
  for (const { way, commit, stoppedAt, files, failed } of replays) {
    if (failed) refuseGit(needs, failed);
    if (stoppedAt && way === 'merge') {
      if (files.length > 0) drop(conflictAdvice(state, state.mergeLoss));
      refuseNoFile(stoppedAt);
    }
    if (stoppedAt) twoWays(`one of them stops at commit ${shortNames([stoppedAt])}`);
    const differ = must(needs, gitWhole(root, 'diff-tree', '-r', '--name-only', '--no-renames', '--ignore-submodules=none', rebased, commit)).split('\n').filter(Boolean);
    if (differ.length > 0) twoWays(`they give different text in ${differ.join(', ')}`);
  }
}

// Stops the land when the checkout is not on main and cannot be put there.
function failOffMain(why) {
  removeThrowaway();
  fail(`land: ${why}\n  Fix: ${moveAway(why) ?? `switch to ${main} yourself`}, then land again.`);
}

// A file's text on a ref, or '' when the ref has no such file. `git show` fails alike for a
// missing file and a dead call, so the tree is asked first.
const show = (ref, file) => {
  const needs = `what ${file} holds at ${ref}`;
  if (must(needs, git('ls-tree', '--full-tree', '--name-only', ref, '--', file)) === '') return '';
  return must(needs, git('show', `${ref}:${file}`));
};

// Permission files are the settings files named by the adapters of either layout (installed
// or kit source), read from origin main so a branch cannot change which files are guarded. The
// rebased branch is read too, only to refuse one that would loosen this for the next branch.
function permissionFiles(ref) {
  const list = must('which permission files are guarded', git('ls-tree', '-r', '--name-only', ref, ...ADAPTER_DIRS)).split('\n');
  return list.filter((f) => f.endsWith('/adapter.json')).flatMap((f) => {
    const text = show(ref, f);
    try {
      const { target, personal } = JSON.parse(text)?.settings ?? {};
      const plainKeys = Array.isArray(personal?.plainKeys) ? personal.plainKeys : [];
      return [{ file: target, plainKeys: null }, { file: personal?.file, plainKeys }]
        .filter((g) => typeof g.file === 'string');
    } catch { return []; }
  });
}

// What the change from one ref to another does to the guarded files, as decideLand reads it.
function permissionState(from, to) {
  const guarded = permissionFiles(from);
  if (guarded.length === 0) return { permissionFiles: [], looserDeclarations: [] };
  const settingsAt = (ref) => {
    const tree = must(`which files ${ref} holds`, gitWhole(root, 'ls-tree', '-r', '-z', '--full-tree', ref));
    const entries = tree.split('\0').filter(Boolean).map((line) => {
      const [mode, , id] = line.split('\t', 1)[0].split(' ');
      return { mode, id, path: line.slice(line.indexOf('\t') + 1) };
    });
    return (file) => settingsIn(entries, file, (p) => must(`what ${p} holds at ${ref}`, git('show', `${ref}:${p}`)));
  };
  const [before, after] = [settingsAt(from), settingsAt(to)];
  return {
    permissionFiles: guarded.map(({ file, plainKeys }) => ({ path: file, before: before(file), after: after(file), plainKeys })),
    looserDeclarations: loosenedDeclarations(guarded, permissionFiles(to)).map((g) => g.file),
  };
}

// What the landing does to `.nakama.conf`, as decideLand reads it, or null when nothing. The ticket asks
// for a change by listing the file under Owns, read at `base`, a commit of origin main: a line the
// branch itself adds to a ticket gives no leave.
function configChange(base, to, ticket) {
  const CONF = '.nakama.conf';
  const read = (needs, ...a) => must(needs, gitWhole(root, '--no-replace-objects', ...a));
  const patch = read(`what ${branch} does to ${CONF}`, 'diff-tree', '-r', '-p', '-U0', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
    '--ignore-submodules=none', base, to, '--', CONF);
  if (patch === '') return null;
  // The changed lines, or git's own words when only the kind of file changed.
  const lines = patch.trimEnd().split('\n');
  const at = lines.findIndex((l) => l.startsWith('@@'));
  const body = at < 0 ? lines : lines.slice(at).filter((l) => /^[-+]/.test(l));
  const mode = lines.slice(0, at < 0 ? 0 : at).filter((l) => /^(?:old|new|deleted) .*mode /.test(l));
  // Without a ticket file the key is a bare number or the branch name, and main may hold a file of that name.
  const onMain = /\/issues\/\d+[^/]*\.md$/.test(ticket ?? '')
    && read(`whether ticket ${ticket} is on ${main}`, 'ls-tree', '--full-tree', base, '--', ticket) !== '';
  const asked = onMain && ownedPaths(read(`what ticket ${ticket} asks for`, 'cat-file', '-p', `${base}:${ticket}`)).includes(CONF);
  return { lines: [...mode, ...body], ticket: onMain ? ticket : null, asked };
}

const refuseTicket = (why, fix) => fail(formatRefusals([{ rule: 'ticket-path', why, fix }]));

// The plans folder that `conf`, a confAt answer, names. Without a file on origin main it is the one the
// local file named at the start, which resolveTicket uses only to refuse.
function plansFolder(conf) {
  try {
    return conf === null ? plansDir(config.plans_dir) : plansDirIn(conf);
  } catch (e) {
    return fail(formatRefusals([{ rule: 'plans-dir', why: e.message, fix: `correct plans_dir in ${confPath} (if git tracks it: on origin/${main}), then land again.` }]));
  }
}

// The ticket files on a ref: <dir>/<plan>/issues/NN-<slug>.md, plus every plan folder.
function plansAt(ref, dir, check = must) {
  // Past local replacement objects, as confAt reads the setting: both are origin's.
  const list = git('--no-replace-objects', 'ls-tree', '-r', '-z', '--name-only', ref, `${dir}/`);
  const files = check(`which tickets ${dir} holds at ${ref}`, list).split('\0').filter(Boolean);
  const plans = new Set();
  const tickets = [];
  for (const file of files) {
    const parts = file.slice(dir.length + 1).split('/');
    if (parts.length < 2) continue;
    plans.add(parts[0]);
    const m = parts.length === 3 && parts[1] === 'issues' ? /^(\d+)[^/]*\.md$/.exec(parts[2]) : null;
    if (m) tickets.push({ plan: parts[0], number: Number(m[1]), path: file });
  }
  return { plans: [...plans], tickets };
}

// A plan folder's prefix: the initials of the words in its name ("crew-visibility" is "cv").
const initialsOf = (plan) => plan.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]).join('').toLowerCase();

// The ticket a branch carries, as the call log is asked for it. Plans are read from origin
// main, so a branch cannot change which ticket it is checked against.
// - `--ticket <path>` wins; the path must be a file on origin main, or a file the branch adds.
// - Else the last run of digits in the branch name is the number ("v1-33" is 33), and the
//   letters just before it are a plan prefix ("v1-cv03" is cv). A prefix that is the
//   initials of exactly one plan folder picks that plan's ticket.
// - Else the number alone: one plan holds it, so that plan's path; several, refused, never
//   guessed; none, the bare number, but refused when plans_dir names another folder.
// A refusal prints a `land --ticket` command for each ticket file with that number whose path
// stays inside the shared checkout, on origin and on disk. That may be none.
// No digits, no ticket: the branch name itself is asked for.
// True when the branch's own commits add `file`: an added path in the diff from the merge base
// with `ref` to `head`, the judged commit (never the branch name: the branch may have moved
// since). Renames and copies are detected, so a ticket the branch moves
// or copies from another file shows as R or C, not A, and is not a true add. `-C` alone sees a
// copy only when its source changed in the same diff; `--find-copies-harder` also checks
// unchanged files, so an exact copy of an untouched ticket is a C, not an A. A path origin main
// already holds never comes here, so the main copy keeps deciding for every ticket that exists there.
function addedByBranch(ref, head, file) {
  const res = gitBytes(root, '--no-replace-objects', 'diff', '--name-only', '-M', '--find-copies-harder', '--diff-filter=A', '-z', `${ref}...${head}`);
  const names = must('which files the branch adds', res).split('\0');
  return names.includes(Buffer.from(file).toString('latin1'));
}

// True when `ref` holds a link at exactly this path; a dead call refuses.
function isLinkAt(ref, file) {
  return ticketEntry(ref, file)?.mode === '120000';
}

// Git names and link contents are bytes. A literal replacement character
// is valid UTF-8 and must remain distinct from a decoding error.
function ticketText(bytes) {
  if (!isUtf8(bytes)) refuseTicket('a ticket path is not valid UTF-8', 'use a UTF-8 file name and link target.');
  return bytes.toString('utf8');
}

// Match one literal name. Two files with identical blobs still have
// different review keys. Read past local replacement objects.
function ticketEntry(ref, key) {
  const env = { ...cleanEnv, GIT_NO_REPLACE_OBJECTS: '1', GIT_LITERAL_PATHSPECS: '1' };
  const ls = spawnSync('git', ['ls-tree', '--full-tree', '-z', ref, '--', key], { cwd: root, env, encoding: 'latin1' });
  const entry = ticketText(Buffer.from(must(`whether ${key} is at ${ref}`, ls), 'latin1'));
  if (!entry) return undefined;
  const tab = entry.indexOf('\t');
  if (entry.slice(tab + 1) !== `${key}\0`) refuseTicket(`cannot read ${key} unambiguously`, 'give the exact ticket path.');
  const [mode, , id] = entry.slice(0, tab).split(' ');
  return { mode, id };
}

// Strip only the shared root. Resolving .. before following a directory
// link can turn a different ticket's FAIL into a veto.
function ticketRelative(value) {
  if (!path.isAbsolute(value)) return value;
  const prefix = sharedRoot + '/';
  return value.startsWith(prefix) ? value.slice(prefix.length) : null;
}

function diskEntry(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (stat.isDirectory()) return { mode: '040000' };
  if (stat.isFile()) return { mode: '100644' };
  if (stat.isSymbolicLink()) return { mode: '120000' };
  return { mode: 'invalid' };
}

// Walk the original checkout for vetoes and absolute-file presence (174).
// Walk each pinned commit separately for the only key that can approve.
// Dispatch records resolved names, so neither walk can recover an alias
// that disappeared from both routes before land began.
function walkTicket(input, ref, aliases = new Set()) {
  const pending = input.split('/').reverse();
  const dirs = [];
  // Only inspect checkout boundaries while the same directories exist
  // on disk. Never look through a stale local link for a Git component.
  let physicalDepth = 0;
  let links = 0;
  while (pending.length) {
    const part = pending.pop();
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!dirs.pop()) return null;
      physicalDepth = Math.min(physicalDepth, dirs.length);
      continue;
    }
    if (part === '.git') return null;
    const key = [...dirs, part].join('/');
    const file = path.join(sharedRoot, key);
    const disk = physicalDepth === dirs.length ? diskEntry(file) : null;
    if (disk?.mode === '040000' && diskEntry(path.join(file, '.git'))) return null;
    const entry = ref ? ticketEntry(ref, key) : disk;
    if (!entry) {
      if (ref && (links || pending.includes('..'))) return null;
      return { absent: true, file: [key, ...pending.reverse()].filter((p) => p && p !== '.').join('/') };
    }
    if (entry.mode === '040000') {
      if (disk?.mode === '040000') physicalDepth += 1;
      dirs.push(part);
    } else if (entry.mode === '120000') {
      if (++links > 40) return null;
      // The suffix belongs to a directory alias only if it stays below
      // that alias. Never normalize an unvisited link target.
      if (!pending.includes('..')) {
        const suffix = pending.slice().reverse().filter((p) => p && p !== '.');
        aliases.add([key, ...suffix].join('/'));
      }
      const bytes = ref
        ? Buffer.from(must(`where ${key} points`, gitBytes(root, '--no-replace-objects', 'cat-file', 'blob', entry.id)), 'latin1')
        : fs.readlinkSync(file, { encoding: 'buffer' });
      const target = ticketText(bytes);
      // The shared root itself, in either spelling, returns the walk to the top.
      if (target === sharedRoot || target === sharedRoot + '/') {
        dirs.length = 0;
        physicalDepth = 0;
        continue;
      }
      const relative = ticketRelative(target);
      if (!relative || relative.includes('\0')) return null;
      if (path.isAbsolute(target)) {
        dirs.length = 0;
        physicalDepth = 0;
      }
      pending.push(...relative.split('/').reverse());
    } else {
      if (!entry.mode.startsWith('100')) return null;
      if (pending.length) return ref ? null : { absent: true };
      return { file: key };
    }
  }
  return ref ? null : { absent: true };
}

function localTicket(input, aliases) {
  try {
    return walkTicket(input, null, aliases);
  } catch {
    return null;
  }
}

// Prefer the shared kit. A standalone script outside the invoking
// worktree is also safe to rerun after changing directories.
function ticketCommand(file, name) {
  const script = ['scripts', 'kit/scripts'].map((dir) => path.join(sharedRoot, dir, 'land.mjs'))
    .find((candidate) => fs.existsSync(candidate)) ?? path.resolve(process.argv[1]);
  if (root !== sharedRoot && script.startsWith(root + '/')) return null;
  return `node ${[script, '--ticket', file, name].map(quoteWord).join(' ')}`;
}

let explicitTicket;
const ticketAliases = new Set();
const loggedFilename = (name) => name.replace(/^(\.\/)+/, '');
function resolveTicket(name, head) {
  const ref = `origin/${main}`;
  if (flag.ticket !== null) {
    const value = flag.ticket;
    const absolute = path.isAbsolute(value);
    const input = ticketRelative(value);
    const advice = `pass --ticket <path> from the shared checkout root (${sharedRoot}), or pass an absolute path inside it. Keep links inside that checkout.`;
    const missing = (fix = advice) => refuseTicket(`--ticket ${value} is outside this repository or missing`, fix);
    if (!input || value.endsWith('/') || value.endsWith('/.')) return missing();
    const wrongFolder = !absolute && process.cwd() !== sharedRoot;
    // Only a worktree root can offer a literal root-relative retry.
    if (wrongFolder && process.cwd() !== root) {
      refuseTicket('relative ticket paths start at the shared checkout root', advice);
    }
    if (!explicitTicket) {
      const local = localTicket(input, ticketAliases);
      if (!local) return missing();
      if (absolute && local.absent) {
        return missing(`${advice} If the ticket is on ${ref}, first run \`git merge --ff-only --no-overwrite-ignore ${originMain}\` on ${main}. For a branch addition use its root-relative path.`);
      }
      if (!local.absent) ticketAliases.add(local.file);
      // Dispatch normalizes the typed argument before calling realpath.
      const normalized = path.normalize(input);
      if (!normalized.startsWith('../')) {
        ticketAliases.add(normalized);
        if (normalized !== input) {
          const old = localTicket(normalized);
          if (old && !old.absent) ticketAliases.add(old.file);
        }
      }
      explicitTicket = input;
    }
    const result = walkTicket(explicitTicket, originMain, ticketAliases);
    if (!result) return missing();
    const { file, absent } = result;
    if (absent && !addedByBranch(originMain, head, file)) {
      refuseTicket(`--ticket ${file} is not a file at ${ref}, and ${name} does not add it`, `${advice} Name a file on ${ref} or one the branch adds.`);
    }
    if (absent) {
      // A branch addition must also stay inside the checkout. The
      // review is still required under the added path itself.
      const added = walkTicket(file, head);
      if (!added || added.absent) return missing();
    }
    if (wrongFolder) {
      const retry = ticketCommand(input, name);
      refuseTicket('relative ticket paths start at the shared checkout root',
        retry ? `${advice}\n    cd ${quoteWord(sharedRoot)}\n    ${retry}` : advice);
    }
    ticketAliases.delete(file);
    return file;
  }
  const m = /([A-Za-z]*)(\d+)(?!.*\d)/.exec(name ?? '');
  if (!m) return name;
  const prefix = m[1].toLowerCase();
  const number = Number(m[2]);
  // One commit for the setting and the tickets, and the one this attempt rebases onto.
  const at = originMain;
  const conf = confAt(at);
  const dir = plansFolder(conf);
  const { plans, tickets } = plansAt(at, dir);
  const held = tickets.filter((t) => t.number === number);
  const added = 'pass `--ticket <path>` for a ticket the branch adds';
  const pick = (list) => {
    const commands = list.filter((t) => walkTicket(t.path, at) && localTicket(t.path))
      .map((t) => ticketCommand(path.join(sharedRoot, t.path), name)).filter(Boolean);
    if (!commands.length) return `${added}.`;
    return [`pass \`--ticket <path>\` to name the ticket file (if this checkout lacks it, first run \`git merge --ff-only --no-overwrite-ignore ${at}\` on ${main}):`,
      ...commands.map((command) => `    ${command}`)].join('\n');
  };
  const several = (list) => refuseTicket(`ticket ${m[2]} of ${name} matches several ticket files:\n${list.map((t) => `    ${t.path}`).join('\n')}`, pick(list));
  if (conf === null && dir !== DEFAULTS.plans_dir) refuseTicket(`plans_dir names ${dir}, but ${ref} has no .nakama.conf: land reads the setting only there, so it cannot tell which ticket ${name} means`, `commit .nakama.conf as a plain file on ${main} and push it, or ${pick(held)}`);
  const byNumber = (file) => {
    if (isLinkAt(at, file)) refuseTicket(`${file} is a link at ${ref}`, 'pass `--ticket <path>` from the shared checkout root to name the reviewed ticket.');
    return file;
  };
  const named = prefix === '' ? [] : plans.filter((p) => initialsOf(p) === prefix);
  if (named.length === 1) {
    const inPlan = held.filter((t) => t.plan === named[0]);
    if (inPlan.length === 1) return byNumber(inPlan[0].path);
    if (inPlan.length > 1) several(inPlan);
    refuseTicket(`${name} names the plan ${named[0]} (prefix ${prefix}), which has no ticket ${m[2]} at ${ref}`, `rename the branch, or ${pick(held)}`);
  }
  if (held.length === 1) return byNumber(held[0].path);
  if (held.length > 1) several(held);
  // A set folder without the ticket is refused, never asked for by bare number: that would
  // pass on any plan's review.
  if (dir !== DEFAULTS.plans_dir) refuseTicket(`no plan under ${dir} (plans_dir) at ${ref} has a ticket ${m[2]} for ${name}`, `pass \`--ticket <path>\` for a ticket the branch adds or one behind a linked folder, or rename the branch. If the folder is wrong, correct plans_dir in ${confPath}.`);
  return m[2];
}

// The only files that may change after a PASS without a new review: tickets and spec.md files.
const isPlanFile = (dir, file) => file.startsWith(`${dir}/`) && /^[^/]+\/(?:spec|issues\/\d+-[^/]+)\.md$/.test(file.slice(dir.length + 1));

// A FAIL follows the files across a rewrite. For a PASS, check each commit since the review,
// including changes later undone and merges against each parent. Renames show as two paths.
function onlyPlanFilesBetween(sha, head, verdict) {
  const args = verdict === 'FAIL'
    ? ['diff-tree', '-r', '--raw', '-z', '--no-renames', '--ignore-submodules=none', sha, head]
    : ['-c', 'log.diffMerges=separate', 'log', '-m', '--format=', '--raw', '-z',
      '--no-renames', '--no-show-signature', '--ignore-submodules=none', `${sha}...${head}`];
  const raw = must(`what changed since the review of ${sha}`, gitWhole(root, ...args));
  if (raw === '') return true;
  // The setting as origin main has it, else the default: never the local file's.
  const dir = plansFolder(confAt(originMain) ?? '');
  // Take out each allowed entry (":<old mode> <new mode> ...", NUL, path, NUL): nothing may be left.
  return raw.replace(/:(?:000000|100644) (?:000000|100644) [^\0]*\0([^\0]*)\0/g, (entry, file) => (isPlanFile(dir, file) ? '' : entry)) === '';
}

// Each review with its commit (`sha`, '' when there is none) and, for a delta review, `delta`.
function withCommits(readable, resolve = (h) => commitOrNone(`${h}^{commit}`), ancestor = isAncestor) {
  const shas = readable.map((x) => resolve(x.head));
  // A delta review (`since`) counts only when an earlier readable review (earlier in the log, not by
  // clock) has that head, the head is a proper ancestor of this review's head, and that review is
  // itself a full review or a delta that passes this check. Earlier lines only: no cycle.
  const deltaCheck = [];
  readable.forEach((x, i) => {
    if (!x.since) { deltaCheck[i] = { ok: true }; return; }
    const since = resolve(x.since);
    if (shas[i] === '' || since === '') { deltaCheck[i] = { ok: false, reason: 'unrecorded' }; return; }
    if (since === shas[i]) { deltaCheck[i] = { ok: false, reason: 'same' }; return; }
    if (!ancestor(since, shas[i])) { deltaCheck[i] = { ok: false, reason: 'not-ancestor' }; return; }
    const earlier = [];
    for (let j = 0; j < i; j += 1) if (shas[j] === since) earlier.push(j);
    if (earlier.length === 0) deltaCheck[i] = { ok: false, reason: 'unrecorded' };
    else deltaCheck[i] = earlier.some((j) => deltaCheck[j].ok) ? { ok: true } : { ok: false, reason: 'chain' };
  });
  return readable.map((x, i) => ({ ...x, sha: shas[i], ...(x.since && { delta: deltaCheck[i] }) }));
}

// For the stacked warning: what the call log holds for each other ticket with a FAIL on a commit this
// landing brings (see carriedReviews), or `lost`, why that could not be read. It only feeds a warning, so
// none of it may refuse: these reads throw where the others stop the landing.
function failedWork(entries, ticket, branchHead) {
  const stop = (needs, res) => {
    const said = String(res.stderr || res.error?.message || `exit ${res.status}`).trim().split('\n')[0];
    throw new Error(`git could not tell ${needs}: ${said}`);
  };
  const read = (needs, res) => (res.status !== 0 || res.error ? stop(needs, res) : res.stdout);
  // Exit 1 is git's "no".
  const answers = (needs, res) => (res.status === 1 ? null : read(needs, res));
  const resolve = (h) => (answers(`which commit ${h} is`, git('rev-parse', '--verify', '--quiet', `${h}^{commit}`)) ?? '').trim();
  const ancestor = (a, b) => answers(`whether ${a} is in the history of ${b}`, git('merge-base', '--is-ancestor', a, b)) !== null;
  // The ticket files on origin main and the logged paths say whether two tickets share a number.
  const ticketFiles = () => {
    const at = (...a) => read('what .nakama.conf says on origin main', git('--no-replace-objects', ...a));
    const entry = at('ls-tree', originMain, '--', '.nakama.conf');
    const dir = plansDirIn(entry === '' ? '' : at('cat-file', 'blob', entry.split(/\s/)[2]));
    const logged = entries.map((e) => e.ticket.replace(/^(\.\/)+/, '')).filter((t) => t.includes('/'));
    return [...plansAt(originMain, dir, read).tickets.map((t) => t.path), ...logged];
  };

  try {
    const isOurs = ticketMatcher(entries, ticket);
    const others = [...new Set(entries.filter((e) => e.callee === 'swordsman' && !isOurs(e.ticket)).map((e) => e.ticket))];
    if (others.length === 0) return { tickets: [] };
    const brought = read('which commits this landing brings', gitWhole(root, 'rev-list', `${originMain}..${branchHead}`)).split('\n').filter(Boolean);
    const loggedAs = new Map(entries.map((e) => [e.id, e.ticket]));
    let files = null;
    const known = () => (files ??= ticketFiles());
    const tickets = [];
    for (const name of others) {
      const readable = reviewResults(entries, name).readable.map((x) => ({ ...x, logged: loggedAs.get(x.id) }));
      const reviews = carriedReviews(name, readable, brought, known);
      if (reviews) tickets.push({ ticket: name, reviews: withCommits(reviews, resolve, ancestor) });
    }
    return { brought, tickets };
  } catch (err) {
    return { lost: err.message };
  }
}

// Dispatch logs the resolved key. Once an alias disappears we cannot
// recover the original spelling, or always distinguish a numeric filename
// from a legacy number. Preserve bare numbers unless we know the filename.
// Give every explicit file (even a root file) a path identity before
// matching starts, results, delta predecessors or builders.
const fileQuery = (name) => `./${loggedFilename(name)}`;
// A numbered file name with no folder, as older lines spell a ticket.
const isBareName = (name) => !name.includes('/') && /^\d+/.test(name) && !/^\d+$/.test(name);
const baseName = (name) => name.slice(name.lastIndexOf('/') + 1);

// A bare name is its own ticket when that file is at the root, or the root
// name is one the walks saw. Such a name is never read as another path.
function isRootName(name, refs) {
  return ticketAliases.has(name) || refs.some((ref) => ticketEntry(ref, name)) || Boolean(diskEntry(path.join(sharedRoot, name)));
}

// Read each bare name once, before any filtering. It becomes a full path
// when the other line of its call says which, or when that file name names
// the target and nothing else that origin, the branch or the log holds.
function namedInFull(entries, ticket, refs) {
  const known = [ticket, ...ticketAliases, ...entries.map((e) => loggedFilename(e.ticket)).filter((t) => t.includes('/'))];
  for (const ref of refs) {
    const res = gitBytes(root, '--no-replace-objects', 'ls-tree', '-r', '-z', '--full-tree', '--name-only', ref);
    for (const file of must(`which files are at ${ref}`, res).split('\0')) known.push(Buffer.from(file, 'latin1').toString('utf8'));
  }
  return entries.map((entry) => {
    const name = loggedFilename(entry.ticket);
    if (entry.ticket !== name || !isBareName(name) || name === ticket || isRootName(name, refs)) return name;
    const paired = new Set(entries.filter((e) => e.id === entry.id && e.ticket.includes('/') && baseName(e.ticket) === name)
      .map((e) => loggedFilename(e.ticket)));
    if (paired.size) return paired.size === 1 ? [...paired][0] : name;
    return known.every((file) => baseName(file) !== name || file === ticket) && baseName(ticket) === name ? ticket : name;
  });
}

function reviewLogFor(entries, ticket, branchHead) {
  if (!explicitTicket) return { ordered: entries, approval: entries, query: ticket, vetoes: ticketAliases };
  const query = fileQuery(ticket);
  const refs = [originMain, branchHead].filter(Boolean);
  const names = namedInFull(entries, ticket, refs);
  const ordered = entries.map((entry, index) => {
    const key = entry.ticket;
    const legacy = /^\d+$/.test(key) && key !== ticket && !ticketAliases.has(key);
    return { ...entry, ticket: legacy ? key : fileQuery(names[index]), time: index };
  });
  // Decide eligibility on the complete log before selecting this history.
  const matches = ticketMatcher(ordered, query);
  // A bare name that could mean the target or an old name cannot approve,
  // and its FAIL still counts.
  const vetoes = new Set(ticketAliases);
  for (const name of [ticket, ...ticketAliases].map(baseName)) {
    if (name !== ticket && isBareName(name) && !isRootName(name, refs)) vetoes.add(name);
  }
  return { ordered, approval: ordered.filter((e) => matches(e.ticket)), query, vetoes };
}

// reviewResults counts preceding readable lines within a single query.
// Recount malformed verdicts against the combined list used by decideReview.
// Only the malformed-line classifier can run without the start history.
function unreadableVetoes(ordered, name, combined) {
  const matches = ticketMatcher(ordered, name);
  const verdicts = [];
  let after = 0;
  for (const entry of ordered) {
    if (entry.callee !== 'swordsman' || !matches(entry.ticket)) continue;
    if (!reviewResults([entry], entry.ticket).unreadableVerdicts.length) continue;
    while (after < combined.length && combined[after].position < entry.time) after += 1;
    verdicts.push({ result: entry.result, after });
  }
  return verdicts;
}

// A PASS logged by number, or by bare file name, matches by number and cannot
// tell which plan was reviewed. A fresh invocation has forgotten the first
// selection, and a ticket added and removed since branching is absent at both
// ends. Include deletions inside merges, and treat a rename as removal of the
// old path.
function refuseRemovedNumber(head, number) {
  const dir = plansFolder(confAt(originMain));
  const log = gitWhole(root, '--no-replace-objects', '--literal-pathspecs', 'log',
    '--full-history', '-m', '--no-renames', '--diff-filter=D', '--format=', '--name-only', '-z',
    `${head}..${originMain}`, '--', `${dir}/`);
  for (const file of new Set(must(`which tickets were removed on origin/${main}`, log).split('\0'))) {
    const m = /^[^/]+\/issues\/(\d+)[^/]*\.md$/.exec(file.slice(dir.length + 1));
    if (m && Number(m[1]) === number && !ticketEntry(originMain, file)) {
      refuseTicket(`${file} was removed on origin/${main}, and a review logged without a folder for ${number} cannot say which ticket it read`,
        'restore the ticket, or pass `--ticket <path>` to name the reviewed file.');
    }
  }
}

// For a land without --ticket: a current PASS must not outlive its ticket. The
// bare number asked for after a removal would still match both kinds of line.
function refuseGoneTicket(entries, checked, ticket, branchHead) {
  const passes = new Set(checked.filter((x) => x.verdict === 'PASS' && x.codeChangedSince === false).map((x) => x.id));
  const logged = entries.filter((e) => passes.has(e.id));
  const numbered = logged.find((e) => !e.ticket.includes('/') && /^\d+/.test(e.ticket));
  if (numbered) refuseRemovedNumber(branchHead, parseInt(numbered.ticket, 10));
  // A bare number also matches one logged path, which may be a standalone ticket
  // outside plans_dir. Only a path origin lacks needs the branch to add it.
  const byPath = logged.find((e) => e.ticket.includes('/'));
  if (!/^\d+$/.test(ticket) || !byPath) return;
  const file = loggedFilename(byPath.ticket);
  const entry = ticketEntry(originMain, file);
  if (entry ? !entry.mode.startsWith('100') : !addedByBranch(originMain, branchHead, file)) {
    refuseTicket(`${file} was reviewed but is neither a plain file at origin/${main} nor a ticket ${branch} adds`,
      'restore the ticket, or pass `--ticket <path>` to name the reviewed file.');
  }
}

// Review state from the call log in the git common directory (dispatch writes it).
// Each review's head is checked against the branch: unchanged, only plan files changed
// since (no new review needed), or anything else changed / unknown commit.
function reviewState(branchHead, ticket) {
  const common = git('rev-parse', '--git-common-dir');
  const file = common.status === 0 ? path.resolve(root, gitPath(common.stdout), 'calls.jsonl') : null;
  const entries = file && fs.existsSync(file) ? parseLog(fs.readFileSync(file, 'utf8')) : [];
  // Preserve result-line order through reviewResults. Calls overlap and
  // their timestamps need not agree. Keep the original entries for advice.
  const { ordered, approval, query, vetoes } = reviewLogFor(entries, ticket, branchHead);
  const { readable, unreadable, unreadableVerdicts } = reviewResults(approval, query);
  const codeChangedSince = ({ sha, verdict }) => {
    if (sha === '') return null;
    const ancestor = isAncestor(sha, branchHead);
    if (!ancestor && verdict !== 'FAIL') return null;
    if (onlyPlanFilesBetween(sha, branchHead, verdict)) return false;
    return ancestor ? true : null;
  };
  const check = (results) => withCommits(results).map((x) => ({
    ...x, codeChangedSince: codeChangedSince(x),
    ...(explicitTicket ? { position: x.time, time: entries[x.time].time } : {}),
  }));
  const checked = check(readable);
  if (flag.ticket === null) refuseGoneTicket(entries, checked, ticket, branchHead);
  // Missing or unreadable staffing means there is no alternative to suggest.
  let reviewers = [];
  try {
    const { staffingFile } = resolveKit({ gitTop: root, env: {} });
    const rows = JSON.parse(fs.readFileSync(staffingFile, 'utf8'))?.roles?.swordsman;
    if (Array.isArray(rows)) reviewers = rows;
  } catch { /* Pairing advice is optional. */ }
  const review = { ticket, branchHead, reviewers, builders: buildersOf(approval, query, branch), readable: checked, unreadable, unreadableVerdicts, failedWork: failedWork(entries, ticket, branchHead) };
  if (vetoes.size) {
    const passes = checked.filter((x) => x.verdict === 'PASS');
    for (const name of vetoes) {
      const aliasQuery = fileQuery(name);
      const alias = reviewResults(ordered, aliasQuery);
      const failures = check(alias.readable).filter((x) => x.verdict === 'FAIL');
      if (!failures.length && !alias.unreadableVerdicts.length) continue;
      // Keep delta validation and all PASS evidence on the target. Its own
      // decision still runs independently, including unreadable results.
      if (!failures.some((x) => x.codeChangedSince === false) && decideReview(review, branch).refusal) continue;
      const combined = [...passes, ...failures].sort((a, b) => a.position - b.position);
      const malformed = alias.unreadableVerdicts.length ? unreadableVetoes(ordered, aliasQuery, combined) : [];
      const { refusal } = decideReview({
        ticket: name, branchHead, readable: combined, unreadableVerdicts: malformed, builders: review.builders, reviewers,
      }, branch);
      if (refusal) refuse(refusal.rule, refusal.why, refusal.fix);
    }
  }
  return review;
}

// The submodules whose checked-out commit is not the one main names, when nothing else is changed;
// else none. An entry reads "1 <XY> S<commit><modified><untracked> <3 modes> <2 ids> <path>"; the
// second id is the commit main names.
function behindSubmodules() {
  const entries = must('what changed', gitWhole(root, 'status', '--porcelain=v2', '-z', '--untracked-files=no')).split('\0').filter(Boolean);
  const found = entries.map((e) => /^1 \.\S SC\S\S (?:\S+ ){4}(\S+) ([^]+)$/.exec(e));
  return found.includes(null) ? [] : found.map(([, commit, path]) => ({ path, commit }));
}

const branchTip = () => out('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);

function leftHere() {
  try { return stoppedMove(); } catch (err) { return refuseGit('what a stopped land left', { stderr: err.message }); }
}

// ---- A push that may still arrive ------------------------------------------------------
// Before each push, land notes the judged head and the commit it pushes, one file for each
// branch. The note goes when the checkout has followed. So a push that broke, and that origin
// took all the same, is known on the next land of that head, which a branch with no commit of
// its own can never look like.
const pushNote = () => path.join(gitDir, 'nakama-land-pushed', createHash('sha256').update(branch).digest('hex'));
const clearPushNote = () => fs.rmSync(pushNote(), { force: true });
function notePush(head, commit) {
  try {
    fs.mkdirSync(path.dirname(pushNote()), { recursive: true });
    fs.appendFileSync(pushNote(), `${head} ${commit}\n`);
  } catch (err) {
    console.error(`land warning: could not note this push (${err.message}); if it breaks, land may not tell later that ${branch} landed.`);
  }
}
// The noted commit of `head` that origin main holds, or ''. A git call that fails says ''.
function landedEarlier(head) {
  if (head === '' || gitDir === null) return '';
  const lines = (readIfPresent(pushNote()) ?? '').split('\n').map((line) => line.split(' '));
  const found = lines.find(([from, commit]) => from === head && isFullId(commit ?? '')
    && ok('--no-replace-objects', 'merge-base', '--is-ancestor', commit, originMain));
  return found ? found[1] : '';
}

// What the Fix lines need to print commands that work when pasted (see PASTE in land-decision.mjs).
function pasteable(mainAt, branchHead, ticket) {
  // The kit of the checkout land belongs in, installed or source, never a ticket worktree's copy.
  const base = mainAt ?? root;
  const own = (name) => ['scripts', 'kit/scripts'].map((dir) => path.join(base, dir, name)).find((file) => fs.existsSync(file));
  const beside = (name) => path.join(path.dirname(path.resolve(process.argv[1])), name);
  const paste = { dispatch: own('dispatch.mjs') ?? beside('dispatch.mjs'), land: own('land.mjs') ?? beside('land.mjs') };
  if (branchHead === '') return paste;
  if (mainAt && own('land.mjs') && (flag.ticket === null || mainAt === sharedRoot)) {
    paste.landAt = `node ${[paste.land, ...(flag.ticket !== null && ticket ? ['--ticket', flag.ticket] : []), branch].map(quoteWord).join(' ')}`;
  }
  // `base` too: a checkout that must go back to main before land runs is no worktree for the branch.
  const here = (folder) => !isAway(folder) && ![sharedRoot, base].some((top) => fs.existsSync(top) && fs.realpathSync(folder) === fs.realpathSync(top));
  paste.folder = worktreeHolders(branch, { stdout: must(`where ${branch} is checked out`, git('worktree', 'list', '--porcelain')) })
    .find((h) => here(h.path))?.path ?? null;
  if (ticket) {
    // `--ticket` already gave the file: a digits-only file name is not a number to look up.
    const key = flag.ticket !== null ? ticket : ticketFileOf(ticket, branchHead);
    paste.logTicket = key;
    // A branch name with no ticket in it stands for itself in the log; a file of that name is no ticket.
    if (flag.ticket === null && key === branch) return paste;
    const tops = [paste.folder, base].filter(Boolean);
    paste.ticket = tops.map((top) => loggedAs(top, key)).find(Boolean) ?? null;
    // The close may be typed in either folder. The path from the top is safe only when neither
    // can turn it into another ticket.
    const elsewhere = numberPicksAnother(base, key);
    const present = (top) => {
      try { return Boolean(fs.lstatSync(path.join(top, key), { throwIfNoEntry: false })); } catch { return true; }
    };
    if (paste.ticket) {
      if (!tops.every((top) => loggedAs(top, key) || (!present(top) && !elsewhere))) paste.logTicket = paste.ticket;
    } else paste.blocked = elsewhere || tops.some(present);
  }
  return paste;
}

// The file at `key` under `top`, when dispatch would log it as `key`: a regular file that
// resolves inside this checkout itself, at that very path (ticketKeyOf in dispatch.mjs).
function loggedAs(top, key) {
  try {
    const file = path.join(top, key);
    const real = fs.realpathSync(file);
    if (!fs.statSync(real).isFile()) return null;
    const info = gitAt(path.dirname(real), 'rev-parse', '--show-toplevel');
    if (info.status !== 0) return null;
    const held = fs.realpathSync(gitPath(info.stdout));
    return held === fs.realpathSync(top) && path.relative(held, real) === key ? file : null;
  } catch {
    return null;
  }
}

// Dispatch reads a path that is no file by its number: true when that finds another ticket.
function numberPicksAnother(top, key) {
  const number = ticketNumber(key);
  if (number === null || fs.existsSync(path.join(top, key))) return false;
  try {
    const plans = path.join(top, config.plans_dir);
    const found = fs.readdirSync(plans).flatMap((feature) => {
      const dir = path.join(plans, feature, 'issues');
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir).filter((f) => f.endsWith('.md') && Number(ticketNumber(f)) === Number(number))
        .map((f) => path.join(config.plans_dir, feature, 'issues', f));
    });
    return found.length === 1 && found[0] !== key;
  } catch {
    return false;
  }
}

// decideLand, with the advice for a ticket no copy here would be logged as.
function judge(state) {
  const decision = decideLand(state);
  if (!state.paste?.blocked) return decision;
  const key = state.paste.logTicket;
  const how = `No copy of ${key} here would be logged by dispatch under that path. Run \`git merge --ff-only --no-overwrite-ignore ${originMain}\` on a clean ${main} in the shared checkout (a ticket the branch adds needs a copy in its worktree that resolves to ${key}), check that ${key} is a plain file, then run land again from ${sharedRoot}.`;
  const advise = (r) => {
    if (r.rule !== 'review-required') return r;
    // A close command for this path would log another ticket.
    return { ...r, fix: r.fix.includes('--log-result') ? `${how} It then prints the command to log the build.` : `${r.fix} ${how}` };
  };
  return { ...decision, refusals: decision.refusals.map(advise) };
}

// The path of a ticket land knows only by its number, when the branch has one file for it.
function ticketFileOf(ticket, branchHead) {
  if (!/^\d+$/.test(ticket)) return ticket;
  const held = plansAt(branchHead, plansFolder(confAt(originMain))).tickets.filter((t) => t.number === Number(ticket));
  return held.length === 1 ? held[0].path : ticket;
}

// Advice only. A failed read or an empty list cannot establish plans-only changes.
function onlyInPlans(result, dir, offset = 0) {
  if (result.status !== 0 || result.error || !result.stdout.endsWith('\0')) return false;
  return result.stdout.slice(0, -1).split('\0').every((entry) => entry.slice(offset).startsWith(`${dir}/`));
}

// Use pinned tips outside the lock. Check each commit against all parents so a revert
// or a merge resolution cannot hide a change outside the folder.
function onlyPlansAhead(localMain, dir) {
  if (!ok('merge-base', '--is-ancestor', originMain, localMain)) return false;
  const commits = gitWhole(root, 'rev-list', `${originMain}..${localMain}`);
  if (commits.status !== 0 || commits.error) return false;
  return commits.stdout.trim().split('\n').every((id) => isFullId(id) && onlyInPlans(
    gitWhole(root, 'diff-tree', '-r', '-m', '--root', '--no-commit-id', '--name-only', '-z',
      '--no-renames', '--ignore-submodules=none', id), dir));
}

function checkedOutBranch() {
  const ref = out('symbolic-ref', '--quiet', 'HEAD');
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : 'HEAD';
}

function gather() {
  mustFetch();
  const shared = locked(() => {
    // Under the lock: another land detaches HEAD for a moment while it moves the checkout.
    const currentBranch = checkedOutBranch();
    const localMain = fullId(`where ${main} is`, git('rev-parse', `refs/heads/${main}`));
    const ahead = () => Number(must(`whether ${main} matches origin`, git('rev-list', '--count', `${originMain}..${localMain}`))) > 0;
    // Another land or a pull may have moved the local main since the fetch: ask origin again
    // before calling it ahead.
    if (ahead()) mustFetch();
    const dirty = must('whether the working tree is clean', git('status', '--porcelain', '--untracked-files=no')) !== '';
    const mainAheadOfOrigin = ahead();
    const dir = dirty || mainAheadOfOrigin ? plansFolder(confAt(originMain) ?? '') : null;
    return {
      currentBranch,
      dirty,
      // Both columns of porcelain status count. Show each rename as deletion and addition.
      dirtyPlans: dirty && onlyInPlans(gitWhole(root, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=no'), dir, 3),
      stoppedMove: currentBranch === main ? leftHere() : null,
      behindSubmodules: dirty ? behindSubmodules() : [],
      mainAheadOfOrigin,
      localMain,
      dir,
    };
  });
  // Read once: the head judged here is the only one this land may take.
  const branchHead = branch ? branchTip() : '';
  const branchExists = branchHead !== '';
  const landedBefore = landedEarlier(branchHead);
  let originOnly = [];
  // Pin the lease to the tip we compared, even if a later fetch moves origin.
  // A branch origin no longer has is still compared with the last copy seen here.
  const originHead = branchExists ? originBranch || commitOrNone(`refs/remotes/origin/${branch}`) : '';
  if (originHead) {
    // Unlike git cherry, include merges while marking equivalent patches.
    const comparison = git('rev-list', '--right-only', '--cherry-mark', `${branchHead}...${originHead}`);
    if (comparison.status !== 0) fail(`land: cannot compare ${branch} with origin/${branch}.\n${comparison.stderr}`);
    const commits = comparison.stdout.trim();
    originOnly = commits === '' ? [] : commits.split('\n').map((line) => ({
      sha: line.slice(1),
      patchOnLocal: line.startsWith('='),
    }));
  }
  const mainAt = shared.currentBranch === main ? null
    : worktreeHolders(main, { stdout: must(`where ${main} is checked out`, git('worktree', 'list', '--porcelain')) })[0]?.path ?? null;
  // What is on origin main already needs no review again.
  const review = branchExists && !landedBefore ? reviewState(branchHead, resolveTicket(branch, branchHead)) : null;
  return {
    branch,
    mainBranch: main,
    force: args.force,
    currentBranch: shared.currentBranch,
    mainAt,
    paste: pasteable(mainAt, branchHead, review?.ticket),
    dirty: shared.dirty,
    dirtyPlans: shared.dirtyPlans,
    stoppedMove: shared.stoppedMove,
    behindSubmodules: shared.behindSubmodules,
    branchExists,
    // A dead count reads as 0, and 0 says the branch may already be landed.
    commitsAhead: branchExists ? Number(must(`how many commits ${branch} has beyond ${main}`, git('rev-list', '--count', `${originMain}..${branchHead}`))) : 0,
    mainAheadOfOrigin: shared.mainAheadOfOrigin,
    aheadPlans: shared.mainAheadOfOrigin && onlyPlansAhead(shared.localMain, shared.dir),
    originOnly,
    behindOrigin: originOnly.length > 0 && ok('merge-base', '--is-ancestor', branchHead, originHead),
    originHead,
    permissionFiles: [],
    mergeLoss: null,
    check: 'not-run',
    checkCommand: config.check_command,
    landedBefore,
    review,
  };
}

// One plain command, so the command-shape guard passes it. It is left out when an earlier attempt's tag
// already holds this head. On a name in use for something else `git tag` fails, and never moves it.
const backupStep = (head) => (out('rev-parse', '--verify', '--quiet', `refs/tags/backup-${head}`) === head
  ? `  The tag backup-${head} already holds this tip, so there is no backup to make.`
  : `    git tag backup-${head} ${head}`);

// The last steps of a fix that rewrites the ticket branch. The new commit stands on main, so land has
// nothing to compare it with: whatever the steps lost or brought back shows only as a change to main.
// So they end by listing every file the landing changes.
function afterRewrite(originHead, when) {
  const ref = `refs/heads/${branch}`;
  const lines = [
    `  Read the list of every file the landing will change on ${main}. An edit of ${main} undone, or work ${main} removed that comes back, shows only there: correct it, commit, and list again.`,
    // diff.relative would hide files. The three dots compare with the merge base, and need no substitution.
    `    git -c diff.relative=false diff --name-status --no-renames --ignore-submodules=none ${shellQuote(`refs/remotes/origin/${main}...HEAD`)}`,
  ];
  if (originHead) {
    lines.push(
      `  Only after ${when}, update just ${branch}. If the lease fails, stop and consult the navigator.`,
      `    git push --no-follow-tags --force-with-lease=${shellQuote(`${ref}:${originHead}`)} origin ${shellQuote(`${ref}:${ref}`)}`,
    );
  }
  lines.push('  Record a passing full review of the new head, then rerun the same land command from the shared checkout on ' + main + '.');
  return lines;
}

// `loss` is from mergeLoss(): with one, a rebase would lose changes, so the advice skips it.
function conflictAdvice({ originHead, review }, loss) {
  const head = review.branchHead;
  if (loss) {
    return [
      `land refused by rebase-conflict: ${branch} conflicts with ${main}, and a rebase would drop any change held in merge commit(s) ${shortNames(loss.merges.map((m) => m.sha))}. ${branch} was not changed.`,
      `  Fix: ${loss.fix}`,
    ].join('\n');
  }
  return `land refused by rebase-conflict: ${branch} conflicts with ${main}. ${branch} was not changed.\n  Fix: ${rebaseFix(head, originHead)}`;
}

// The first lines of the steps that rewrite the branch, which run in its worktree and never in the shared checkout.
const inWorktree = (head, first) => [`in the clean ${branch} worktree at ${head}, ${first}`, `    cd ${shellQuote(state.paste.folder)}`];
const needsWorktree = () => `${ownWorktree(branch)}, then land again: land then prints the steps to follow there.`;

// Whether main or the ticket changes so many files that an old git's own rename limit, 1000, could be passed.
function manyFiles() {
  const head = state.review.branchHead;
  const left = leftMainAt(originMain, head);
  return [originMain, head].some((ref) => must(`which files changed up to ${ref}`,
    gitWhole(root, 'diff-tree', '-r', '--name-only', '--no-renames', left, ref)).split('\n').length > 1000);
}

// The rebase for a person to run. -m follows a renamed folder on every git, unless the user's settings
// or git's rename limit say not to.
function handRebase() {
  const off = ['merge.renames', 'diff.renames', 'merge.directoryRenames', 'merge.renameLimit', 'diff.renameLimit']
    .some((key) => out('config', '--get', key) !== '') || manyFiles();
  const command = off ? `git -c merge.renames=true -c ${RENAME_LIMIT} -c merge.directoryRenames=conflict rebase` : 'git rebase';
  return { start: `${command} -m ${shellQuote(`refs/remotes/origin/${main}`)}`, goOn: `${command} --continue` };
}

// `agreed`: every replay gave land the same files, so the person's gives them too, with no conflict.
// An old git's rebase still stops at a commit main already holds, which replayBothWays() skips by itself.
function rebaseFix(head, originHead, agreed = false) {
  if (!state.paste.folder) return needsWorktree();
  const { start, goOn } = handRebase();
  return [
    ...inWorktree(head, 'back up the tip before rebasing. Stop if the backup fails.'),
    backupStep(head),
    `    ${start}`,
    ...(agreed ? [`  If it stops and \`git status\` shows nothing to resolve, as at a commit ${main} already holds, run \`${goOn}\`. If it stops at a conflict, ${main} has moved since: run \`git rebase --abort\` and land again.`] : [
      `  If it stops, look with \`git status\` and resolve the files, or move a file to the folder it belongs in now, and stage any new files. If git status shows nothing to resolve, read the commit with \`git show REBASE_HEAD\` and make by hand any change of it that ${main} lacks. Then run`,
      '    git add -u :/',
      `    ${goOn}`,
      `  When it is done, compare what ${branch} changed before, \`git diff ${leftMainAt(originMain, head)} ${head}\`, with what it changes now, \`git diff ${shellQuote(`refs/remotes/origin/${main}...HEAD`)}\`. Each change must still be there, in the right file and at the right place in it. Correct what is not, and commit.`,
    ]),
    ...afterRewrite(originHead, 'the rebase finishes'),
  ].join('\n');
}

const noFileFix = () => `rebase ${branch} onto ${main} by hand in its own worktree with \`${handRebase().start}\`, and at the stop check with \`git status\` where git put each file before you go on; or stop and ask the navigator. The steps: ${rebaseFix(state.review.branchHead, state.originHead)}`;

// Refuses a rebase that stopped at a conflict git put in no file. `said`: git's own words, if any.
function refuseNoFile(stoppedAt, said = '') {
  refuse('rebase-failed', `the rebase of ${branch} onto ${main} stopped at commit ${shortNames([stoppedAt])} with no file conflicted, and ${branch} was not changed. git reported a conflict it could not put in any file, such as a folder split in two${said && `. git said:\n${said}`}`,
    noFileFix());
}

// Refuses when the comparison merge hit a conflict git put in no file, after the rebase succeeded.
function refuseMergeNoFile() {
  refuse('rebase-failed', `the comparison merge of ${branch} and ${main} reported a conflict with no file conflicted, and ${branch} was not changed. git reported a conflict it could not put in any file, such as a folder split in two`,
    noFileFix());
}

const shortNames = (commits) => commits.map((c) => c.slice(0, 7)).join(', ');

// A fix without a replay, so nothing in a merge commit can be lost: merge main, then make the
// result one ordinary commit on top of it.
function squashFix(onto, head, merges, originHead) {
  if (!state.paste.folder) return needsWorktree();
  const subject = merges.length === 0 ? `${branch} as one commit` : `${branch} as one commit, with the changes made in merge ${shortNames(merges)}`;
  return [
    ...inWorktree(head, `back up the tip, merge ${main}, then make the result one commit. Stop if a step fails.`),
    backupStep(head),
    // Detached, because the user's branch.<name>.mergeOptions apply only on a branch.
    `    git switch --detach`,
    `    git merge -s recursive --no-ff --no-edit ${onto}`,
    '  If the merge stops at a conflict, resolve the files, stage any new files, run `git add -u :/` and `git commit --no-edit`, then go on.',
    `    git reset --soft ${onto}`,
    `  If git says there is nothing to commit, the result is what ${main} already holds: stop here.`,
    `    git commit -m ${shellQuote(subject)}`,
    `    git switch -C ${shellQuote(branch)}`,
    ...afterRewrite(originHead, 'all of that is committed'),
  ].join('\n');
}

// `git rebase` drops merge commits, and with them any change made inside one. Returns null, or
// the `mergeLoss` for decideLand: the merges in the range that git would not make the same way
// by itself. A conflict resolved by hand is a change too. A merge git cannot remake (an old git,
// more than two parents) counts as one that holds changes.
function mergeLoss(onto, head, originHead) {
  const range = gitAt(wt, 'rev-list', '--merges', '--parents', `${onto}..${head}`);
  if (range.status !== 0) drop(`land: cannot list the merge commits of ${branch}.\n${range.stderr}`);
  const merges = [];
  for (const [sha, ...parents] of range.stdout.split('\n').filter(Boolean).map((line) => line.split(' '))) {
    if (parents.length !== 2) {
      merges.push({ sha, why: 'parents' });
      continue;
    }
    const remade = gitAt(wt, 'merge-tree', '--write-tree', ...parents);
    const tree = fullId(`what merge commit ${sha} holds`, gitAt(wt, 'rev-parse', '--verify', `${sha}^{tree}`));
    if (remade.status === 0 && remade.stdout.split('\n')[0].trim() === tree) continue;
    // Exit 1 is a conflict; anything above it means git could not compare.
    if (remade.status === 0 || remade.status === 1) merges.push({ sha, why: 'differs' });
    else if (!hasWriteTree()) merges.push({ sha, why: 'old-git' });
    else merges.push({ sha, why: 'git-failed', said: remade.stderr.trim().split('\n')[0] || `nothing (exit ${remade.status})` });
  }
  return merges.length === 0 ? null : { merges, fix: squashFix(onto, head, merges.map((m) => m.sha), originHead) };
}

// An old git fails with the same exit code as a new git that cannot make the merge, so ask it.
function hasWriteTree() {
  const help = gitAt(wt, 'merge-tree', '-h');
  if (help.status === null) refuseGit('whether it knows `merge-tree --write-tree`', help);
  return `${help.stdout}${help.stderr}`.includes('--write-tree');
}

// The commits of main that the branch has not taken in and that say they revert another, for the
// warning in decideLand. Whose work each one took back is not asked: a rebase gives work new ids,
// and git keeps no record of which commit became which.
const revertsOnMain = (onto, head) => must(`what ${main} reverted`, gitWhole(root, 'rev-list', '--oneline', '--basic-regexp',
  '--grep=^This reverts commit ', '--grep=^Revert "', `${head}..${onto}`)).split('\n').filter(Boolean);

// The answer of `merge-tree --write-tree --name-only` from a git that does not have it: the same merge,
// made in a checkout and an index inside the throwaway's git directory. `merge-recursive` moves no HEAD and no
// branch, and needs no worktree entry. No hook runs, and no submodule is updated. Both go before the
// check; after a refusal or a kill they go with its marked entry.
function mergeApart(needs, onto, head) {
  const entry = must(needs, gitAt(wt, 'rev-parse', '--absolute-git-dir')).replace(/\n$/, '');
  const files = path.join(entry, 'merge');
  const index = `${files}-index`;
  const env = {
    ...cleanEnv,
    GIT_DIR: entry,
    GIT_WORK_TREE: files,
    GIT_INDEX_FILE: index,
    LANGUAGE: 'C',
    LC_MESSAGES: 'C',
  };
  if (env.LC_ALL) {
    if (!env.LC_CTYPE) env.LC_CTYPE = env.LC_ALL;
    delete env.LC_ALL;
  }
  delete env.GIT_MERGE_VERBOSITY;
  const apart = (input, ...a) => spawnSync('git', [...noHooks, '-c', 'submodule.recurse=false', ...a], { cwd: files, encoding: 'utf8', env, input, maxBuffer: Infinity });
  try {
    fs.mkdirSync(files);
  } catch (err) {
    refuseGit(needs, { stderr: err.message });
  }
  // Exit 1 is "no common commit": then git merges from an empty one.
  const bases = gitAt(wt, 'merge-base', '--all', onto, head);
  if (bases.status !== 1) must(needs, bases);
  must(needs, apart('', 'read-tree', '--reset', '-u', onto));
  // Override merge.verbosity so quiet user config still emits CONFLICT ( for no-file conflict detection.
  const merge = apart('', '-c', 'merge.verbosity=2', 'merge-recursive', ...bases.stdout.split('\n').filter(Boolean), '--', onto, head);
  // Exit 1 is a conflict, as in merge-tree.
  if (merge.status !== 1) must(needs, merge);
  const unmerged = must(needs, apart('', 'ls-files', '--unmerged')).split('\n').filter(Boolean).map((line) => line.slice(line.indexOf('\t') + 1));
  const conflicts = [...new Set(unmerged)];
  // A tree cannot hold a conflicted file, and the caller does not compare those.
  if (conflicts.length > 0) must(needs, apart(`${conflicts.join('\n')}\n`, 'update-index', '--force-remove', '--stdin'));
  const tree = fullId(needs, apart('', 'write-tree'));
  try {
    fs.rmSync(files, { recursive: true, force: true });
    fs.rmSync(index, { force: true });
  } catch { /* it goes with the throwaway */ }
  // git names a conflict it put in no file on stdout only. Read it, never print it: file names can hold a newline.
  const noFile = merge.status === 1 && conflicts.length === 0 && /^CONFLICT \(/m.test(merge.stdout);
  return { status: merge.status, stdout: [tree, ...conflicts].join('\n'), ...(noFile && { noFile }) };
}

// Compares the rebased commit with a merge of the same two sides. A rebase skips a patch main already
// has, also when a later commit took it back, and a merge drops work main took back. So where they
// differ either one can be wrong, and the trees do not say which: land refuses, says what each does to
// each file, and prints the steps for both. Returns the `contentLoss` and `uncompared` for decideLand.
function compareWithMerge(onto, head, rebased, originHead) {
  const needs = `what a merge of ${main} and ${branch} holds`;
  const changed = (from, to) => must(needs, gitWhole(wt, 'diff-tree', '-r', '--name-only', '--no-renames', '--ignore-submodules=none', from, to)).split('\n').filter(Boolean);
  let merged = gitAt(wt, 'merge-tree', '--write-tree', '--allow-unrelated-histories', '--name-only', '--no-messages', onto, head);
  // Exit 1 is a conflict; anything above it means git could not merge.
  if (merged.status > 1 && !hasWriteTree()) merged = mergeApart(needs, onto, head);
  if (merged.status !== 1) must(needs, merged);
  const [tree, ...conflicts] = merged.stdout.split('\n').filter(Boolean);
  if (isFullId(tree ?? '') && merged.noFile) refuseMergeNoFile();
  if (!isFullId(tree ?? '') || (merged.status === 1 && conflicts.length === 0)) refuseGit(needs, { stderr: `its answer cannot be read: "${merged.stdout.trim()}"` });
  // The files that conflict have no merged content; the others do.
  const files = changed(tree, rebased).filter((file) => !conflicts.includes(file));
  const uncompared = conflicts.length > 0 ? { files: conflicts } : null;
  if (files.length === 0) return { contentLoss: null, uncompared };
  const effect = (to) => {
    const touched = changed(onto, to);
    const [changes, leaves] = [files.filter((f) => touched.includes(f)), files.filter((f) => !touched.includes(f))];
    return [changes.length > 0 && `changes ${changes.join(', ')}`, leaves.length > 0 && `leaves ${leaves.join(', ')} as ${main} has it`].filter(Boolean).join(' and ');
  };
  const fix = !state.paste.folder ? needsWorktree() : [
    `look at those files with \`git diff ${onto} ${head} -- <file>\` (${main} against ${branch}), choose, and follow one of the two, not both. Ask the navigator if you cannot tell.`,
    `  (1) To land what the rebase gives: ${rebaseFix(head, originHead, true)}`,
    `  (2) To land what the merge gives: ${squashFix(onto, head, [], originHead)}`,
  ].join('\n');
  return { contentLoss: { rebase: effect(rebased), merge: effect(tree), fix }, uncompared };
}

// Throwaway worktree lives outside the shared checkout so clean-tree stays quiet.
const WT_PREFIX = 'nakama-land-wt-';
let wt = null;

function worktreeEntries(listing) {
  const text = listing.stdout ?? '';
  const holders = [];
  let current = null;
  let inPath = false;
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    // A path can contain a HEAD or bare line. Check the next field too.
    const header = line === 'bare' || (line.startsWith('HEAD ') && isFullId(line.slice(5)));
    if (inPath && !(header && /^(?:$|detached$|branch |locked(?: |$)|prunable(?: |$))/.test(lines[i + 1]))) {
      current.path += `\n${line}`;
      continue;
    }
    // A second header means the path itself copied a record. Don't point at the cut name.
    if (current && !inPath && header) current.ambiguous = true;
    inPath = false;
    if (line.startsWith('worktree ')) {
      current = { path: line.slice('worktree '.length), branch: null };
      inPath = true;
    } else if (line.startsWith('branch ') && current) current.branch = line.slice('branch '.length);
    else if (line === '' && current) {
      holders.push(current);
      current = null;
    }
  }
  if (current) holders.push(current);
  return holders;
}

function worktreeHolders(branchName, listing) {
  const ref = `refs/heads/${branchName}`;
  return worktreeEntries(listing).filter((h) => h.branch === ref || h.branch === branchName);
}

const removeThrowaway = () => locked(removeThrowawayUnlocked);

// Only descend through real directories. A nested gitfile can belong to any repo.
// Keep even uncertain links, except for a submodule in our own entry (no backlink).
// Resolve from the original location, since the folder has moved aside.
function holdsWorktree(dir, original, entry) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (item.name.includes('\uFFFD')) return true; // undecodable names can alias another path
    const file = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (holdsWorktree(file, path.join(original, item.name), entry)) return true;
    } else if (item.name.toLowerCase() === '.git') {
      if (!item.isFile()) return true;
      const link = fs.readFileSync(file, 'utf8');
      if (!link.startsWith('gitdir: ')) return true;
      const target = path.resolve(original, link.slice(8).replace(/\n$/, ''));
      if (original === wt && target === entry) continue;
      if (!target.startsWith(path.join(entry, 'modules') + path.sep)) return true;
      if (fs.lstatSync(path.join(target, 'gitdir'), { throwIfNoEntry: false })) return true;
    }
  }
  return false;
}

// A submodule can own a linked worktree anywhere. Keep even stale registrations:
// the run's folder is moved aside, so a missing checkout can be temporary.
function holdsModuleWorktree(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (item.name.includes('\uFFFD')) return true;
    if (item.name.toLowerCase() === 'gitdir' && !item.isDirectory()) return true;
    if (item.isDirectory() && holdsModuleWorktree(path.join(dir, item.name))) return true;
  }
  return false;
}

function removableEntry(entry, treeRemovableOrAway) {
  const modules = path.join(entry, 'modules');
  const stat = fs.lstatSync(modules, { throwIfNoEntry: false });
  return !stat || (treeRemovableOrAway && stat.isDirectory() && !holdsModuleWorktree(modules));
}

function removableTree(moved) {
  try {
    if (!moved || !fs.lstatSync(moved).isDirectory()) return false;
    const tree = path.join(moved, 'tree');
    const stat = fs.lstatSync(tree, { bigint: true });
    return stat.isDirectory() && stat.dev === marked.tree.dev && stat.ino === marked.tree.ino
      && !holdsWorktree(tree, wt, marked.entry);
  } catch { return false; } // missing or unreadable
}

// Move aside first as before: if that fails, leave the tree and registration alone.
// A replacement can have the very same path. Remove only the marked entry by name
// (as for a killed land), never whichever registration git finds by that path.
function removeThrowawayUnlocked() {
  if (!wt) return;
  const folder = path.dirname(wt);
  let aside;
  let moved;
  try {
    aside = fs.mkdtempSync(`${folder}-removed-`);
    const dest = path.join(aside, 'moved');
    if (renameIfPresent(folder, dest)) moved = dest;
    if (marked && fs.readFileSync(path.join(marked.entry, MARK)).equals(marked.backlink)
        && fs.readFileSync(path.join(marked.entry, 'gitdir')).equals(marked.backlink)) {
      const ours = removableTree(moved);
      // A kept checkout may depend on an index in our submodule storage.
      if (removableEntry(marked.entry, ours)) {
        fs.rmSync(marked.entry, { recursive: true, force: true });
        if (ours) fs.rmSync(path.join(moved, 'tree'), { recursive: true, force: true });
      } else {
        git('--git-dir', marked.entry, 'update-ref', '--no-deref', 'HEAD', 'HEAD');
        // We deliberately kept this entry for a submodule. Its detached HEAD is no interrupted check.
        fs.unlinkSync(path.join(marked.entry, BRANCH_HINT));
      }
    }
  } catch { /* what we cannot identify or remove stays */ }
  if (moved) {
    try { fs.rmdirSync(moved); } catch {
      let kept = moved;
      try { fs.renameSync(moved, folder); kept = folder; } catch { /* name where it is now */ }
      console.error(`land: kept files in ${kept}`);
    }
  }
  if (aside) {
    try { fs.rmdirSync(aside); } catch { /* not empty */ }
  }
  git('branch', '-D', throwaway);
  marked = null;
  wt = null;
}

function switchToMain() {
  if (checkedOutBranch() === main) return;
  locked(() => {
    const why = toMain();
    if (why !== null) failOffMain(why);
  });
}

function drop(message) {
  removeThrowaway();
  switchToMain();
  fail(message);
}

// A worktree whose folder, or the .git file in it, is not there.
const isAway = (folder) => !fs.existsSync(path.join(folder, '.git'));

// Land's mark on git's entry for a tree it made: a copy of `gitdir`, the path git keeps in that entry.
// So a mark cut short is no mark, nor is one on a worktree that moved since. Git deletes it with the entry.
const MARK = 'nakama-land';
// HEAD can detach during the check. This hint can stop a retry, never authorize deletion.
const BRANCH_HINT = 'nakama-land-branch';
let marked = null;
function markEntry() {
  try {
    const entry = path.resolve(wt, gitPath(fs.readFileSync(path.join(wt, '.git'), 'utf8')).replace(/^gitdir: /, ''));
    if (path.dirname(entry) !== path.join(gitDir, 'worktrees')) return;
    const backlink = fs.readFileSync(path.join(entry, 'gitdir'));
    if (path.resolve(entry, String(backlink).replace(/\n$/, '')) !== path.join(wt, '.git')) return;
    fs.writeFileSync(path.join(entry, MARK), backlink);
    marked = { entry, backlink, tree: fs.lstatSync(wt, { bigint: true }) };
    fs.writeFileSync(path.join(entry, BRANCH_HINT), `refs/heads/${throwaway}\n`);
  } catch { /* Without the hint a detached check cannot be traced. Without the mark no entry is cleared. */ }
}

// Keep a detached entry for this branch even when its folder is away: its index and rebase state
// may still hold work. Only clear a marked entry whose HEAD still names the branch and whose tree
// is surely away. No file outside the entry goes, because someone can have put theirs there.
function clearStaleEntry() {
  const admin = path.join(gitDir, 'worktrees');
  let names = [];
  try { names = fs.readdirSync(admin); } catch { /* no worktree yet, or not readable */ }
  for (const name of names) {
    const entry = path.join(admin, name);
    try {
      // Compared as bytes: read as text, two paths can look the same.
      const gitFile = fs.readFileSync(path.join(entry, 'gitdir'));
      if (gitFile.length === 0 || !fs.readFileSync(path.join(entry, MARK)).equals(gitFile)) continue;
      const read = (...at) => readIfPresent(path.join(entry, ...at)) ?? '';
      const heads = [read('HEAD').replace('ref: ', ''), read('rebase-merge', 'head-name'), read('rebase-apply', 'head-name')];
      const ref = `refs/heads/${throwaway}\n`;
      if (isFullId(heads[0].trim()) && (heads.includes(ref) || read(BRANCH_HINT) === ref)) {
        refuseDetached(entry, gitFile);
      }
      if (heads[0] === ref && isSurelyAway(entry, gitFile) && removableEntry(entry, true)) {
        fs.rmSync(entry, { recursive: true, force: true });
      }
    } catch { /* not land's, or not readable */ }
  }
}

function refuseDetached(entry, gitFile) {
  // The backlink is one path, even if it spans lines. Check the link back before naming it.
  const file = path.resolve(entry, String(gitFile).replace(/\n$/, ''));
  let where = "Find the folder in git's list of worktrees.";
  try {
    const tree = path.dirname(file);
    const link = !file.includes('\uFFFD') && fs.lstatSync(file).isFile()
      ? fs.readFileSync(file, 'utf8').replace(/\n$/, '') : '';
    if (link.startsWith('gitdir: ') && path.resolve(tree, link.slice(8)) === entry) {
      where = `The folder is ${tree.includes('\n') ? JSON.stringify(tree) : tree}.`;
    }
  } catch { /* missing or unreadable: use the lookup hint */ }
  fail(`land: a worktree for ${throwaway} has detached HEAD. ${where}\n  Fix: if another land is running, wait for it to finish. Otherwise, save any work there first, then resolve the leftover worktree by hand, then land again.`);
}

// Only "not there" counts: a folder land may not read can hold another user's running land. Joined, not
// resolved: with git's `worktree.useRelativePaths` the path starts at the entry, and a link can be on the way.
function isSurelyAway(entry, gitFile) {
  const file = String(gitFile).replace(/\n$/, '');
  try {
    fs.lstatSync(path.isAbsolute(file) ? file : `${entry}/${file}`);
    return false;
  } catch (err) {
    return isMissing(err);
  }
}

function clearStaleThrowaway() {
  const list = () => {
    const listing = git('worktree', 'list', '--porcelain');
    must(`whether another land holds ${throwaway}`, listing);
    return listing;
  };
  clearStaleEntry();
  // A worktree land cannot show is its own stays. Land prints no command for it: each one tried could lose work.
  const free = `save any work there first, then free ${throwaway} from that worktree, then land again`;
  const held = worktreeHolders(throwaway, list());
  if (held.length > 0) {
    const { path: at, ambiguous } = held[0];
    const lookup = "Find the folder in git's list of worktrees.";
    if (ambiguous || at.includes('\uFFFD')) {
      fail(`land: ${throwaway} is already checked out but its folder cannot be named reliably. ${lookup}\n  Fix: if another land is running, wait for it to finish. Otherwise, ${free}.`);
    }
    const away = isAway(at);
    // Written as \n, so the whole name stays on the one line.
    const folder = at.includes('\n') ? JSON.stringify(at) : at;
    if (away) {
      const hint = fs.existsSync(at) ? '' : ` ${lookup}`;
      fail(`land: ${throwaway}, the branch land works on, is checked out in a worktree whose folder is away or empty: ${folder}.${hint}\n  Fix: ${free}.`);
    }
    fail(`land: ${throwaway} is already checked out at ${folder}; another land may be running.\n  Fix: wait for it to finish, then land again. If none is running, ${free}.`);
  }
  // A worktree stopped in a rebase or a bisect of the branch is not in that list, and git keeps the branch for it.
  const kept = sharedGit('branch', '-D', throwaway);
  if (kept.status !== 0 && commitOrNone(`refs/heads/${throwaway}`) !== '') {
    fail(`land: git keeps ${throwaway}, the branch land works on.\n${moveError(kept)}\n  Fix: if a land of ${branch} is running, wait for it to finish, then land again. If none is, the worktree git names above is in the way: ${free}.`);
  }
}

// Starts from the judged head, never the branch name: the branch may have moved since.
// `config`: settings for git while it makes the tree, such as noHooks.
function addThrowaway(...config) {
  const add = locked(() => {
    clearStaleThrowaway();
    // The real path, as git lists it: git cannot match a symlinked one once its folder is gone.
    wt = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), WT_PREFIX))), 'tree');
    const added = git(...config, 'worktree', 'add', '--quiet', '-b', throwaway, wt, state.review.branchHead);
    if (added.status === 0) markEntry();
    return added;
  });
  if (add.status !== 0) {
    drop(`land: could not create the throwaway worktree ${throwaway}.\n${add.stderr}`);
  }
}

// Format one complete location. Never print a parser error: it can echo the input.
function safeLocation(value) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    if (/[\s\\]/.test(value)) return '[redacted]';
    const url = URL.parse(value);
    if (!url || (!url.host && url.protocol !== 'file:')) return '[redacted]';
    return `${url.protocol}//${url.host}${url.pathname}`;
  }
  // Git also accepts local paths and [user@]host:path.
  if (path.isAbsolute(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:{2}/i.test(value)) return '[redacted]';
  return value.replace(/^[^/]*@(?=\[[^\]]+\]:|[^/:]+:)/, '').split(/[?#]/, 1)[0];
}

// Remote output can include private locations anywhere, even in hook messages.
// Build the report from the operation and exit status alone.
function remoteFailure(operation, status, { inspect = true, commit } = {}) {
  const exit = status === null ? 'no exit code' : `exit ${status}`;
  const summary = `git ${operation} failed (${exit}). Location withheld.`;
  if (!inspect) return summary;
  const why = `${summary} Inspect locally with`;
  const target = `refs/heads/${main}`;
  if (operation === 'fetch') return `${why} \`git fetch --dry-run origin ${shellQuote(target)}\`. A dry run writes no refs.`;
  const spec = shellQuote(`${commit}:${target}`);
  return `${why} \`git push --dry-run --no-follow-tags origin ${spec}\`. A dry run writes no refs and cannot reproduce server hooks.`;
}

// Ask Git for the effective URL, including pushInsteadOf. Only the fetched
// history tells us whether the two spellings reach the same repository.
function originLocation(push) {
  const result = gitAt(push ? wt : root, 'remote', 'get-url', ...(push ? ['--push'] : []), 'origin');
  const url = result.stdout.trimEnd();
  if (result.status !== 0 || !url || /[\r\n]/.test(url)) return push ? 'origin (push)' : 'origin (fetch)';
  return safeLocation(url);
}

// Classify the rejection only. A lost race for a ref lock is not a refusal.
function originRefuses(stderr) {
  return /^ ! \[remote rejected\].*? \(.*\)$/m.test(stderr)
    && !/cannot lock ref|failed to (lock|update ref)|incorrect old value/i.test(stderr);
}

// What git shows as different from `commit` in the throwaway, one patch per file. As pre-commit does,
// land asks git before and after the check; what git does not show is not seen (dispatch.md lists it).
// Read as latin1, one character for each byte: as UTF-8, two contents could read the same. Names stay
// as git escapes them, so no two print alike.
function changesSince(commit) {
  const text = must('what the check changed', gitBytes(wt, '-c', 'core.quotePath=true', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
    '--no-renames', '--no-prefix', '--full-index', '--submodule=short', '--ignore-submodules=untracked', commit, '--'));
  return text.split(/(?<=\n)(?=diff --git )/).filter(Boolean);
}

// Null when git shows the same after the check as before it, else what the check changed. Compared
// with the state before the check, not with "clean": a filter can make a fresh checkout look changed.
function changedByCheck(before, commit) {
  const after = changesSince(commit);
  // Counted as well as compared: each patch from before answers for one patch after.
  const gone = [...before];
  const added = after.filter((patch) => {
    const at = gone.indexOf(patch);
    if (at < 0) return true;
    gone.splice(at, 1);
    return false;
  });
  const changed = [...added, ...gone];
  // A patch starts "diff --git <name> <name>"; an unmerged file has a line of its own.
  const names = changed.map((patch) => patch.split('\n')[0].replace(/^diff --git (.*) \1$/, '$1'));
  const files = [...new Set(names)].sort();
  const headMoved = fullId('what the check changed', gitAt(wt, 'rev-parse', 'HEAD')) !== commit;
  return files.length === 0 && !headMoved ? null : { files, headMoved };
}

const state = gather();
const first = judge(state);
if (!first.ok) {
  // A stopped move has its own steps, so its words stay.
  fail(formatRefusals(first.refusals.map((r) => (r.rule === 'clean-tree' && !state.stoppedMove ? spellingsRefusal(r) : r))));
}
// Warnings already printed, so a later decision repeats none.
const warned = [];
function warn({ warnings = [] }) {
  const news = warnings.filter((w) => !warned.includes(w));
  if (news.length > 0) console.error(formatWarnings(news));
  warned.push(...news);
}
warn(first);

const already = state.landedBefore && `${branch} is already on origin/${main} (${state.landedBefore.slice(0, 7)}), from an earlier land`;

// Bring local main level with origin before rebasing.
const behind = locked(() => moveShared());
if (behind !== null) {
  if (already) console.error(`land: ${already}.`);
  fail(`land refused by main-matches-origin: ${behind}\n  Fix: ${stoppedFix() ?? moveAway(behind) ?? `reconcile ${main} with origin/${main} by hand`}, then land again.`);
}
if (already) {
  clearPushNote();
  console.log(`${already}; ${main} here is level with it.`);
  process.exit(0);
}

// Runs the check with both streams going to one file, so that only a short result reaches the
// caller. It gets no input: a question on stdin reads end of file instead of waiting. Trouble with
// the file decides nothing: the check then prints as it goes. Only the exit status is returned to judge.
// The file is named by the ticket branch: of two lands of one branch, only one gets as far as its check.
// Nothing here may be awaited. While land works it never turns the event loop, so a reader that has
// gone (`land t1 | head -1`) cannot stop it halfway with an EPIPE.
function runCheck(command, cwd) {
  const warning = redirectWarning(command);
  if (warning) drop(`land: ${warning}`);
  const log = path.join(gitDir, `nakama-land-check-${encodeURIComponent(branch)}.log`);
  let fd = null;
  try {
    fs.rmSync(log, { force: true });
    fd = fs.openSync(log, 'a');
  } catch { /* No log. */ }
  // No backticks: what land quotes that way reads as a command to run.
  console.error('land: running the check command; this can take minutes.');
  const { status } = spawnSync(command, { shell: true, cwd, env: cleanEnv, stdio: ['ignore', fd ?? 'inherit', fd ?? 'inherit'] });
  if (fd === null) return status;
  fs.closeSync(fd);
  if (status === 0) {
    try { fs.rmSync(log, { force: true }); } catch { /* it stays */ }
    console.error('land: check passed.');
  } else {
    // tail writes the lines itself, however long they are and however slowly they are read.
    spawnSync('tail', ['-n', String(SHOWN_LINES), log], { stdio: ['ignore', 'inherit', 'inherit'] });
    console.error(`land: check failed; its last ${SHOWN_LINES} lines at most are shown; full output: ${log}`);
  }
  return status;
}

let landed = null;
// Only a ticket file is probed: a bare number or a branch name is a review key, not a path at the root.
const ticketFile = flag.ticket !== null || /\/issues\/\d+[^/]*\.md$/.test(state.review.ticket);
// What the ticket was at the main last looked at: it can turn plain and then into a link again.
let linked = ticketFile && isLinkAt(originMain, state.review.ticket);
for (let attempt = 1; ; attempt += 1) {
  if (attempt > MAX_RESTARTS) drop(`land: origin/${main} kept moving; try again in a moment.`);
  if (wt) removeThrowaway();
  // One commit of origin main per try, for the ticket, the rebase, the permission files and the check.
  const base = originMain;
  // The same path can come back as a link, and the PASS read for the file would still match it.
  const wasLinked = linked;
  linked = ticketFile && isLinkAt(base, state.review.ticket);
  if (!wasLinked && linked) {
    refuseTicket(`${state.review.ticket} turned into a link on origin/${main} during this land`, `ask the captain to make it a plain file on ${main} again and push it, then land again.`);
  }
  // Each attempt asks for the ticket again at the main it rebases onto: the push needs that same
  // main. It can only refuse: the first ticket stays the one checked.
  if (resolveTicket(branch, state.review.branchHead) !== state.review.ticket) {
    refuseTicket(`${branch} meant ${state.review.ticket} when this land began, and means another ticket on origin/${main} now`, 'land again: that run checks the review of the ticket it means now.');
  }
  addThrowaway(...noHooks);
  // Only now: a refusal here removes the throwaway, which must be this land's own.
  state.checkCommand = checkCommandAt(base);
  state.mainReverts = revertsOnMain(base, state.review.branchHead);
  warn(judge(state));
  state.mergeLoss = mergeLoss(base, state.review.branchHead, state.originHead);
  // Some gits push an empty commit, and others drop it.
  if (sameFiles(leftMainAt(base, state.review.branchHead), state.review.branchHead)) {
    refuse('nothing-to-land', `${branch} changes no file since it left ${main}`, `commit new work on ${branch} before you land it again.`);
  }
  const replays = replayBothWays(base, state.review.branchHead);
  // A fresh tree for the landing, and the only one the user's hooks see.
  removeThrowaway();
  addThrowaway();
  // With the user's rebase.updateRefs=true the rebase would move the ticket branch itself.
  // Set as config, because git before 2.38 does not know --no-update-refs.
  // With rerere.autoUpdate git stages a remembered resolution, and a real conflict leaves no unmerged file.
  const rebase = gitAt(wt, '-c', 'rebase.updateRefs=false', '-c', 'rerere.autoUpdate=false', 'rebase', '--quiet', base);
  if (rebase.status !== 0) {
    // Only unmerged files make it a conflict. A rebase also stops when git cannot sign or name a commit.
    const unmerged = gitAt(wt, 'diff', '--name-only', '--diff-filter=U').stdout;
    // Read before the abort, which takes back the index that shows them. A staged change means git
    // made the commit's change and then failed for a cause of its own, such as signing: the pair is
    // blamed only when git stopped on the unstaged change, with nothing staged.
    const pair = !unmerged && gitAt(wt, 'diff', '--cached', '--quiet', '--no-ext-diff').status === 0 ? spellingsIn(wt) : null;
    const stoppedAt = unmerged ? '' : stoppedCommit(wt);
    gitAt(wt, 'rebase', '--abort');
    if (unmerged) drop(conflictAdvice(state, state.mergeLoss));
    const said = (rebase.stderr || rebase.error?.message || `killed by ${rebase.signal}`).trim();
    const spellings = rebaseSpellings(pair, base);
    // git names a conflict it put in no file on stdout only. That output holds file names, which can
    // hold a newline, so it is read and never printed.
    if (!spellings && stoppedAt && /^CONFLICT \(/m.test(rebase.stdout)) {
      refuseNoFile(stoppedAt, said);
    }
    refuse('rebase-failed', `the rebase of ${branch} onto ${main} stopped, and ${branch} was not changed. ${spellings ? `${spellings.why}. ` : ''}git said:\n${said}`,
      spellings?.fix ?? 'correct what git reports, then land again.');
  }

  // The full ref: git resolves a short name to a tag before a branch.
  const rebased = `refs/heads/${throwaway}`;
  Object.assign(state, permissionState(base, rebased));
  state.configChange = configChange(base, rebased, state.review.ticket);
  const pre = judge(state);
  if (!pre.ok) drop(formatRefusals(pre.refusals));
  warn(pre);

  // The commit the check runs on is the only commit this attempt may push.
  // A git that exits 0 can still answer wrong, so the id must be full, a commit, and the tip of the
  // throwaway branch: a second call must give the same id.
  const checked = fullId('which commit was rebased', gitAt(wt, 'rev-parse', 'HEAD'));
  const type = must(`what ${checked} is`, gitAt(wt, 'cat-file', '-t', checked)).trim();
  if (type !== 'commit') refuseGit('which commit was rebased', { stderr: `${checked} is not a commit but "${type}"` });
  if (commitOrNone(`refs/heads/${throwaway}`) !== checked) refuseGit('which commit was rebased', { stderr: `${checked} is not the tip of ${throwaway}` });

  // The rebase was clean, but it may have lost work. Without a rewrite there is nothing to compare.
  state.nothingMoves = checked === base || sameFiles(base, checked);
  if (checked !== state.review.branchHead) checkPlaces(base, state.review.branchHead, checked, replays);
  Object.assign(state, checked === state.review.branchHead ? { contentLoss: null, uncompared: null }
    : compareWithMerge(base, state.review.branchHead, checked, state.originHead));
  const kept = judge(state);
  warn(kept);
  if (!kept.ok) drop(formatRefusals(kept.refusals));

  if (state.checkCommand === '') {
    console.error('land: no check_command in .nakama.conf; landing without a check.');
    state.check = 'pass';
  } else {
    const before = changesSince(checked);
    state.check = runCheck(state.checkCommand, wt) === 0 ? 'pass' : 'fail';
    state.checkChanged = state.check === 'pass' ? changedByCheck(before, checked) : null;
  }
  const post = judge(state);
  if (!post.ok) drop(formatRefusals(post.refusals));

  mustFetch();
  // Any move starts again, also to a commit the branch already holds: it can bring a new
  // check or a tighter permission.
  if (originMain !== base) {
    console.error(`land: origin/${main} moved during the check; rebasing again.`);
    continue;
  }

  // The shared checkout must be on main before anything is pushed.
  locked(() => {
    const why = toMain();
    if (why !== null) failOffMain(why);
  });

  // The check can take minutes: a FAIL logged meanwhile must stop the push.
  state.review = reviewState(state.review.branchHead, state.review.ticket);
  const last = judge(state);
  if (!last.ok) drop(formatRefusals(last.refusals));
  warn(last);

  // Push from the throwaway worktree: origin takes a fast-forward or refuses, and the
  // shared working tree and index are not touched either way.
  // No tags: they were not judged, and the user's push.followTags would send them along.
  notePush(state.review.branchHead, checked);
  const push = gitAt(wt, 'push', '--quiet', '--no-follow-tags', 'origin', `${checked}:refs/heads/${main}`);
  // If both commands fail, only the host can settle whether it took the push.
  if (!fetchOrigin()) {
    const why = push.status === 0
      ? `the push of ${main} was accepted, but land cannot confirm it on origin`
      : `the push of ${main} broke off and origin does not answer, so land cannot tell whether origin took ${branch}`;
    const fetchError = fetchStatus === 0 ? unreadableRefs : remoteFailure('fetch', fetchStatus, { inspect: push.status === 0 });
    const detail = push.status === 0 ? fetchError : `${remoteFailure('push', push.status, { inspect: false })}\n${fetchError}`;
    drop(`land: ${why}.\n${detail}\n  Fix: when origin answers, look at ${main} on your git host, not at origin/${main} here, which can be wrong. If ${main} there has commit ${checked}, ${branch} landed and the next land brings ${main} level; if not, land again.`);
  }
  // Origin can take the push and the connection drop before it says so. A local
  // replacement object must not stand in for what origin holds.
  if (isAncestor(checked, originMain, '--no-replace-objects')) {
    landed = checked;
    break;
  }
  if (push.status === 0) {
    refuse('push-confirmed', `the push to ${originLocation(true)} was accepted, but ${main} fetched from ${originLocation(false)} lacks ${checked}`,
      'check the push and fetch URLs of origin with the captain. Confirm where the commit went before trying again.');
  }
  if (ok('merge-base', '--is-ancestor', originMain, checked)) {
    const detail = remoteFailure('push', push.status, { commit: checked });
    if (originRefuses(push.stderr)) {
      refuse('origin-takes-main', `origin refuses the push to ${main}, so pushing again fails the same way; the shared checkout was not touched.\n${detail}`,
        `ask the captain whether to push ${branch}, at its reviewed head commit ${state.review.branchHead}, to origin, by the push rule in the role cards' shared rules. On their yes, push that commit to ${branch} on origin and open a pull request from it to ${main} for the captain to merge. To use land here, the repository's owner must let this account push to ${main}.`);
    }
    drop(`land: pushing ${main} failed; the shared checkout was not touched.\n${detail}\n  Fix: resolve the push failure before trying land again; land never forces.`);
  }
  console.error(`land: another land reached origin/${main} first; rebasing again.`);
}

// Origin holds the commit. Now, and only now, move the shared checkout.
const stuck = locked(() => {
  const off = checkedOutBranch() === main ? null : toMain();
  return off ?? moveShared();
});
const half = stuck === null ? null : stoppedFix();
if (stuck === null) clearPushNote();
removeThrowaway();
console.log(`landed ${branch} on ${main} (${out('rev-parse', '--short', landed)}); pushed to origin/${main}, which has this commit (later bookkeeping is separate)`);
if (stuck !== null) {
  const away = moveAway(stuck);
  const follows = ok('merge-base', '--is-ancestor', `refs/heads/${main}`, landed);
  const fix = half ? `${half}, the next land works`
    : away ? `${away}; the next land then brings ${main} level`
      : follows ? `ask the captain to run \`${followCommand()}\` on ${main}`
        : `${main} has commits origin/${main} lacks: ask the captain to look at them with \`git log ${quoteWord(`refs/remotes/origin/${main}..refs/heads/${main}`)}\` and reconcile the two`;
  console.error(`land: ${branch} is on origin/${main}, but the shared checkout was ${half ? 'only partly' : 'not'} moved: ${stuck}\n  Fix: ${fix}.`);
}
const judged = state.review.branchHead;
const tip = branchTip();
if (tip !== '' && tip !== judged) {
  console.error(`land: ${branch} moved during the land, from ${judged.slice(0, 7)} to ${tip.slice(0, 7)}; the newer commits are not in this landing.\n  Fix: get ${tip.slice(0, 7)} reviewed, then land ${branch} again.`);
}
