#!/usr/bin/env node
// crew-board [--json] [--last] [--cost] [--live]
// The snapshot command. Gathers the facts (ticket status lines, the call log, the claim files
// and `herdr agent list`, here and on each other machine an open call runs on), runs the
// reconciler, adds the crew trend and keeps the snapshot in the git common directory, so every
// worktree and every reader shares one. Then prints it:
//   (default)  the table, rendered from the snapshot just kept and from nothing else
//   --json     the snapshot itself
//   --last     gather nothing: print the snapshot kept last (with --json, as JSON)
//   --cost     add tokens, dollars and quota to each row of the table (the default view shows none)
//   --live     keep the table on screen; redraw on ticket, snapshot, call log or Herdr changes
//
// Thin wrapper: reconcile.mjs decides every row, crew-render.mjs draws the table, herdr-events.mjs
// holds what the live board knows from Herdr. The parts a later command reuses (refreshSnapshot,
// runLive) are exported; the command runs only when this file is the one started.
//
// CREW_BOARD_HERDR names a stand-in Herdr command, CREW_BOARD_HERDR_SOCKET a stand-in socket. Both
// are honoured only inside the OS temp directory, so they can never redirect a real board.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { threadId } from 'node:worker_threads';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openCalls, parseLog } from './call-log.mjs';
import { CLAIMS_DIR, parseClaims } from './claims.mjs';
import { withMachine } from './dispatch-core.mjs';
import { DEFAULTS, parseConfig } from './guardrail-config.mjs';
import { hostLabel } from './host-label.mjs';
import { plansDir } from './plans-dir.mjs';
import { statusWord } from './plan-check.mjs';
import { otherMachine, reconcile } from './reconcile.mjs';
import { renderTable } from './crew-render.mjs';
import { underTmp } from './kit-paths.mjs';
import { herdrSocketPath, openHerdrFeed } from './herdr-events.mjs';

/** The snapshot's file name in the git common directory, beside the call log. */
export const SNAPSHOT_FILE = 'crew-snapshot.json';

/** How long the board waits for one other machine's Herdr before it calls that machine not read. */
export const MACHINE_TIMEOUT_MS = 5000;

export const USAGE = [
  'usage: crew-board [--json] [--last] [--cost] [--live]',
  '  (no flag)  rebuild the snapshot and print the table',
  '  --json     rebuild the snapshot and print it as JSON',
  '  --last     print the snapshot kept last, gathering nothing',
  '  --cost     show tokens, dollars and quota on each row; the default view shows none',
  '  --live     keep the table on screen and redraw on ticket, snapshot, call log or Herdr changes',
].join('\n');

const STATUS_LINE = /^(?:\*\*Status:\*\*|Status:)(.*)$/m;
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/** The environment with git's own variables taken out, so git answers for the folder asked. */
function cleanEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GIT_') || k === 'GIT_CEILING_DIRECTORIES'));
}

/** The repo's top folder and its git common directory, from a folder inside it. Null when not in a repo. */
export function repoDirs(cwd, env = process.env) {
  const opts = { cwd, encoding: 'utf8', env: cleanEnv(env) };
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], opts);
  const common = spawnSync('git', ['rev-parse', '--git-common-dir'], opts);
  if (top.status !== 0 || common.status !== 0) return null;
  // Git adds one LF. Any preceding whitespace belongs to the path.
  const root = top.stdout.replace(/\n$/, '');
  return { root, commonDir: path.resolve(cwd, common.stdout.replace(/\n$/, '')) };
}

// A checkout owns the common directory only if its own Git directory is
// that directory. Linked checkouts share the common directory but not their own.
function mainCheckout(root, commonDir, env) {
  if (commonDir === path.join(root, '.git')) return root;
  const opts = { cwd: root, encoding: 'utf8', env: cleanEnv(env) };
  const common = fs.realpathSync(commonDir);
  function query(dir, ...args) {
    const result = spawnSync('git', ['-C', dir, ...args], opts);
    return result.status === 0 ? result.stdout.replace(/\n$/, '') : null;
  }
  function ownsCommon(dir) {
    const own = query(dir, 'rev-parse', '--git-dir');
    if (!own) throw new Error('cannot verify the checkout Git directory');
    return fs.realpathSync(path.resolve(dir, own)) === common;
  }

  if (ownsCommon(root)) return root; // Includes --separate-git-dir.

  // Query one path at a time. Older Git's worktree list cannot distinguish
  // a newline in a path from the start of another field.
  if (path.basename(common) === '.git') {
    const main = path.dirname(common);
    if (query(main, 'rev-parse', '--show-toplevel') === main && ownsCommon(main)) return main;
  }
  if (query(common, 'config', '--local', '--bool', 'core.bare') === 'true') return root;
  throw new Error('cannot verify the main checkout');
}

// A relative call can name main from a nested or sibling checkout. Resolve
// before checking containment, so a leading ../ can still point at a ticket.
// Only known plans paths (including the old default) survive a missing file.
function currentPath(logged, tickets, checkouts) {
  if (path.isAbsolute(logged)) return logged;
  const key = path.posix.normalize(logged).split('/').slice(-3).join('/');
  const ticket = tickets.get(key);
  if (!ticket || logged === ticket.path) return logged;

  let matched = false;
  for (const { root } of checkouts) {
    const file = path.resolve(root, logged);
    const owner = checkouts.find(c => file.startsWith(c.root + path.sep));
    if (!owner) continue;
    const expected = path.join(owner.root, owner.plans, key);
    if (file === expected) matched = true;
    else if (fs.existsSync(file)) {
      // An old symlink may still point to the ticket. A distinct archive
      // vetoes a match even if the other checkout still uses the old path.
      if (!fs.existsSync(expected) || fs.realpathSync(file) !== fs.realpathSync(expected)) return logged;
      matched = true;
    } else if ([DEFAULTS.plans_dir, ...checkouts.map(c => c.plans)]
      .some(plans => file === path.join(owner.root, plans, key))) matched = true;
  }
  return matched ? ticket.path : logged;
}

function ticketCheckouts(root, commonDir, plansDir, env) {
  const main = mainCheckout(root, commonDir, env);
  const primary = main === root ? plansDir : parseConfig(read(path.join(main, '.nakama.conf')) ?? '').plans_dir;
  const checkouts = [{ root: main, plans: primary }];
  if (main !== root) checkouts.push({ root, plans: plansDir });
  return checkouts;
}

function boardTickets(root, commonDir, plansDir, env, calls, open) {
  const checkouts = ticketCheckouts(root, commonDir, plansDir, env);
  const tickets = new Map();
  for (const checkout of checkouts) addTickets(tickets, checkout.root, checkout.plans);

  // The deepest checkout owns a nested path. Leave closed history untouched.
  checkouts.sort((a, b) => b.root.length - a.root.length);
  const resolved = calls.map(call => open.has(call.id)
    ? { ...call, ticket: currentPath(call.ticket, tickets, checkouts) }
    : call);
  return { tickets: [...tickets.values()], calls: resolved };
}

// Enter each parent before looking for its children. A live board keeps
// that parent covered even when the next directory does not yet exist.
function walkTickets(root, parts, enter, visit) {
  let plans = root;
  if (!enter(plans)) return;
  for (const part of parts) {
    plans = path.join(plans, part);
    if (!enter(plans)) return;
  }
  for (const feature of fs.readdirSync(plans).sort()) {
    const folder = path.join(plans, feature);
    if (!enter(folder)) continue;
    const issues = path.join(folder, 'issues');
    if (enter(issues)) visit?.(feature, issues);
  }
}

/** Match paths relative to each checkout's plans folder, which may have moved on main.
 *  Keep the winning checkout's repo-relative path for the board and call log. */
function addTickets(tickets, root, plansDir) {
  walkTickets(root, [plansDir], fs.existsSync, (feature, dir) => {
    if (!fs.statSync(dir).isDirectory()) return;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
      const key = path.posix.join(feature, 'issues', file);
      if (tickets.has(key)) continue;
      const ticket = path.posix.join(plansDir.split(path.sep).join('/'), key);
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      const status = statusWord(text.match(STATUS_LINE)?.[1] ?? '') ?? null;
      tickets.set(key, { path: ticket, status });
    }
  });
}

/** The git folders of the clones dispatch made on this machine, from its record. A clone on another machine is not read. */
function localCloneGitDirs(commonDir) {
  let records;
  try { records = JSON.parse(read(path.join(commonDir, 'dispatch-clones.json'))); } catch { return []; }
  if (!Array.isArray(records)) return [];
  const folders = records.filter((r) => r && r.machine == null && typeof r.folder === 'string' && path.isAbsolute(r.folder)).map((r) => r.folder);
  return [...new Set(folders)].map((folder) => path.join(folder, '.git'));
}

/** Every claim line written in this repo and in its local clones, oldest first: one agent may claim in both.
 *  A clone that cannot be read adds none and never stops the board. */
function gatherClaims(commonDir) {
  const inClones = localCloneGitDirs(commonDir).flatMap((dir) => { try { return claimsIn(dir); } catch { return []; } });
  return [...claimsIn(commonDir), ...inClones].sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || 0);
}

/** Every claim line of every claim file in one git folder, one agent's lines in file order. */
function claimsIn(commonDir) {
  const dir = path.join(commonDir, CLAIMS_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()
    .flatMap((f) => parseClaims(fs.readFileSync(path.join(dir, f), 'utf8')));
}

/** Herdr's agent list, or null when Herdr could not be read (not installed, not running, or an answer that does not parse).
 *  With a machine label, that machine's list, or null when it has not answered in `timeout` ms. */
function gatherAgents(herdrBin, env, machine = null, timeout = undefined) {
  const res = spawnSync(herdrBin, withMachine(machine, ['agent', 'list']), { encoding: 'utf8', env: cleanEnv(env), timeout, killSignal: 'SIGKILL' });
  if (res.error || res.status !== 0) return null;
  try {
    const agents = JSON.parse(res.stdout)?.result?.agents;
    return Array.isArray(agents) ? agents : null;
  } catch {
    return null;
  }
}

/** The agent list of each other machine a launched open call runs on, by label. No such call, no Herdr call. */
function gatherMachines(calls, herdrBin, env, timeout) {
  const labels = new Set(openCalls(calls).filter((c) => c.started != null).map(otherMachine).filter(Boolean));
  return Object.fromEntries([...labels].map((label) => [label, gatherAgents(herdrBin, env, label, timeout)]));
}

/** The Herdr command: the stand-in named by CREW_BOARD_HERDR (temp directory only), else `herdr`. */
export function herdrCommand(env = process.env) {
  const v = env.CREW_BOARD_HERDR;
  if (!v) return 'herdr';
  const abs = path.resolve(v);
  if (!underTmp(path.dirname(abs))) throw new Error('CREW_BOARD_HERDR is honoured only inside the OS temp directory.');
  return abs;
}

const readCalls = (commonDir) => parseLog(read(path.join(commonDir, 'calls.jsonl')) ?? '');

/** The trend of the crew count against the count kept in the previous snapshot. */
function trendOf(count, previousSnapshot) {
  const previous = previousSnapshot?.crew?.count;
  if (typeof previous !== 'number') return { previous: null, direction: 'new' };
  return { previous, direction: count > previous ? 'rising' : count < previous ? 'falling' : 'flat' };
}

const snapshotText = (snapshot) => `${JSON.stringify(snapshot, null, 2)}\n`;

/** The snapshot kept last, or null when there is none or it does not parse. */
export function lastSnapshot(commonDir) {
  const text = read(path.join(commonDir, SNAPSHOT_FILE));
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// Carry forward evidence only for the same started call and agent. An empty list
// with a time for a call means gone. With no time it means we have not looked.
function savedEvidence(previous, byId) {
  const agents = [];
  const machines = Object.create(null);
  const eventTimes = Object.create(null);
  const rows = new Map((previous?.rows ?? []).map(row => [row.call, row]));
  for (const call of byId.values()) {
    const row = rows.get(call.id);
    const fact = row?.facts?.herdr;
    const machine = otherMachine(call);
    if (!fact || !call.started || row.facts.call.value === 'never-launched' ||
        row.machine !== machine || row.pane !== call.pane ||
        (row.agent !== undefined && row.agent !== call.agent)) continue;
    const list = machine ? (machines[machine] ??= []) : agents;
    eventTimes[call.id] = fact.time ?? previous.madeAt;
    if (fact.value !== 'gone') list.push({ pane_id: call.pane, name: call.agent, agent_status: fact.value });
  }
  return { agents, machines, eventTimes };
}

// A refusal is a fact outside the lanes. Only repo-relative ticket names and
// plain reasons belong here. The full diagnostic remains in the local log.
function latestRefusal(calls) {
  const entry = calls.findLast(c => c.result?.startsWith('refused:'));
  if (!entry) return null;
  const { id, time, ticket, result } = entry;
  const reason = result.slice('refused:'.length).trim();
  return {
    id, time,
    ticket: /^[\w.-]+(?:\/[\w.-]+)*$/.test(ticket) && !ticket.split('/').includes('..') ? ticket : null,
    reason: /[/\\~]/.test(reason) ? 'call refused' : reason,
  };
}

// Node 22 warns when loading SQLite, even for a successful claim. Keep the
// command's stderr for real failures and forward unrelated warnings unchanged.
function loadSQLite() {
  const emit = process.emitWarning;
  try {
    process.emitWarning = (warning, ...args) => {
      if (typeof warning === 'string' && warning.startsWith('SQLite ')) return;
      return emit.call(process, warning, ...args);
    };
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
}

// A short exclusive SQLite transaction supplies a cross-process file lock.
// No data lives in the database. The OS releases the lock on process death.
// Gather slow Herdr evidence before taking it, then reread the disk facts inside.
function publish(commonDir, build) {
  const { DatabaseSync } = loadSQLite();
  const lock = new DatabaseSync(path.join(commonDir, 'crew-snapshot.lock'));
  try {
    lock.exec('PRAGMA busy_timeout = 5000; BEGIN EXCLUSIVE');
    const kept = build();
    const file = path.join(commonDir, SNAPSHOT_FILE);
    const part = `${file}.${process.pid}.${threadId}.part`;
    try {
      fs.writeFileSync(part, snapshotText(kept));
      fs.renameSync(part, file);
    } finally {
      fs.rmSync(part, { force: true });
    }
    return kept;
  } finally {
    lock.close();
  }
}

/** Explicit boards read Herdr, live boards supply their feed, and fact writers use disk only. */
export function refreshSnapshot({ root, commonDir, env = process.env, now, machineMs = MACHINE_TIMEOUT_MS, herdr = null, keep = true, diskOnly = false, saved }) {
  let evidence = herdr;
  let observed = null;
  if (!diskOnly && !herdr) {
    const bin = herdrCommand(env);
    const calls = readCalls(commonDir);
    observed = new Map(openCalls(calls).map(c => [c.id, c]));
    evidence = { agents: gatherAgents(bin, env), machines: gatherMachines(calls, bin, env, machineMs) };
  }
  const build = () => {
    const confText = read(path.join(root, '.nakama.conf')) ?? '';
    const config = parseConfig(confText);
    const previous = saved ?? lastSnapshot(commonDir);
    const calls = readCalls(commonDir);
    const byId = new Map(openCalls(calls).map(c => [c.id, c]));
    const { agents, machines, eventTimes } = evidence ?? savedEvidence(previous, byId);
    // A launch or rename during a slow explicit read was never checked under
    // its current identity. Only calls present for that read can be missing.
    let times = eventTimes;
    if (observed) {
      const checked = [...byId.values()].filter(c => {
        const prior = observed.get(c.id);
        return prior && prior.started === c.started && prior.agent === c.agent;
      });
      if (checked.length !== byId.size) {
        const at = new Date(now ?? Date.now()).toISOString();
        times = Object.fromEntries(checked.map(c => [c.id, at]));
      }
    }
    const snapshot = reconcile({
      ...boardTickets(root, commonDir, config.plans_dir, env, calls, byId), claims: gatherClaims(commonDir),
      agents, machines, eventTimes: times, now: now ?? Date.now(),
      host: hostLabel({ confText, hostname: os.hostname() }),
    });
    for (const row of snapshot.rows) {
      if (byId.has(row.call)) row.agent = byId.get(row.call).agent;
    }
    if (diskOnly) {
      // A lost call may share its pane id with a hand-started agent.
      const local = [...byId.values()].filter(c => !otherMachine(c));
      snapshot.offLog = (previous?.offLog ?? []).filter(a => !local.some(c =>
        c.pane === a.pane && (a.name == null || c.agent == null || a.name === c.agent)));
    }
    return {
      ...snapshot, latestRefusal: latestRefusal(calls),
      trend: trendOf(snapshot.crew.count, previous),
      herdr: { read: !diskOnly && agents !== null, ...(herdr ? { live: true } : {}) },
    };
  };
  return keep ? publish(commonDir, build) : build();
}

// Only a local clone dispatch made for this open call may refresh its launcher.
// Resolve both Git directories ourselves. The pane environment alone grants nothing.
function launcherFor(root, commonDir, call, launcher) {
  if (!call || !launcher || !path.isAbsolute(launcher)) return null;
  const marker = path.join(commonDir, 'dispatch-clone');
  if (commonDir !== path.join(root, '.git') || fs.realpathSync(commonDir) !== commonDir ||
      !fs.existsSync(marker) || !fs.lstatSync(marker).isFile() || read(marker) !== call) return null;
  const dirs = repoDirs(launcher);
  if (!dirs || dirs.root !== launcher || dirs.commonDir === commonDir) return null;
  const records = JSON.parse(read(path.join(dirs.commonDir, 'dispatch-clones.json')));
  // Git reports the physical root, but dispatch records --cwd as supplied.
  const sameClone = folder => {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) return false;
    try { return fs.realpathSync(folder) === root; } catch { return false; }
  };
  const record = Array.isArray(records) && records.findLast(r => r?.machine == null && sameClone(r?.folder));
  if (record?.id !== call) return null;
  const open = openCalls(readCalls(dirs.commonDir)).find(c => c.id === call);
  return open && !otherMachine(open) && sameClone(open.cwd) && open.ticket === record.ticket ? dirs : null;
}

// The fact is already on disk. A stale snapshot must never turn that success into a failure.
export function refreshAfterWrite(command, root, commonDir, call = null, launcher = null) {
  try {
    const dirs = launcherFor(root, commonDir, call, launcher) ?? { root, commonDir };
    refreshSnapshot({ ...dirs, diskOnly: true });
  } catch (e) {
    console.error(`${command}: warning: could not refresh the crew snapshot: ${e.message.replace(/\s+/g, ' ')}`);
  }
}

// macOS needs an already settled recursive subscription for the first write
// in a new folder. Linux registers each directory synchronously instead.
function watchTickets({ root, plans }, changed, failed) {
  const recursive = process.platform === 'darwin';
  const config = path.join(root, '.nakama.conf');
  const folders = new Map();
  let parts = plansDir(plans).split('/');

  function relevant(file) {
    const names = path.relative(root, file).split(path.sep);
    if (names.some((name, i) => i < parts.length && name !== parts[i])) return false;
    if (names.length <= parts.length) return true;
    const tail = names.slice(parts.length);
    // A feature may have just disappeared. Ignore ordinary files under plans.
    if (tail.length === 1) return folders.has(file) || fs.statSync(file, { throwIfNoEntry: false })?.isDirectory();
    return tail[1] === 'issues' && (tail.length === 2 || (tail.length === 3 && tail[2].endsWith('.md')));
  }

  function onEvent(dir, name) {
    const file = name && path.resolve(dir, name);
    try {
      if (!file || file === config) {
        parts = plansDir(parseConfig(read(config) ?? '').plans_dir).split('/');
      } else if (!relevant(file)) return;
      sync();
      changed();
    } catch (e) { failed(e); }
  }

  function sync() {
    const wanted = new Set();
    function enter(dir) {
      const stat = fs.statSync(dir, { throwIfNoEntry: false });
      if (!stat?.isDirectory()) return false;
      wanted.add(dir);
      const old = folders.get(dir);
      if (old?.dev === stat.dev && old.ino === stat.ino) return true;
      // The same path can now point to a different inode, even when its
      // tickets are identical. Keep the old handle until the new one is up.
      const watcher = !recursive || dir === root
        ? fs.watch(dir, { recursive }, (_event, name) => onEvent(dir, name))
        : null;
      old?.watcher?.close();
      folders.set(dir, { dev: stat.dev, ino: stat.ino, watcher });
      if (!watcher) return true;
      const current = fs.statSync(dir, { throwIfNoEntry: false });
      return current?.dev === stat.dev && current.ino === stat.ino;
    }
    try { walkTickets(root, parts, enter); }
    catch (e) {
      // A child vanished during the walk. Its parent is still listening.
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return;
      throw e;
    }
    for (const [dir, { watcher }] of folders) {
      if (wanted.has(dir)) continue;
      watcher?.close();
      folders.delete(dir);
    }
  }

  function close() {
    for (const { watcher } of folders.values()) watcher?.close();
    folders.clear();
  }
  try { sync(); } catch (e) { close(); throw e; }
  return { close };
}

/**
 * The live board: draws, then draws again when Herdr sends an event or a file changes, never on a
 * clock. The feed holds every Herdr fact; this only turns them into a snapshot and a frame.
 *
 * A plain command's snapshot is a sign that a fact changed, not a source: the board reads Herdr again
 * and then writes its own over it, with the observed times. Another live board's snapshot it never
 * answers: it draws again, and asks and writes nothing. Two live boards may differ for good (each
 * knows only what it saw itself), so any answer could go on for ever. With the subscription dropped,
 * or a read for a plain snapshot not in yet, it writes nothing: its Herdr facts may be the older ones.
 *
 * It throws on a config it cannot read at the start. Later, what stops a new snapshot leaves the
 * last frame standing with the reason on its header, until a snapshot can be made again. With no
 * frame yet, the reason stands alone.
 */
export function runLive({ root, commonDir, env = process.env, cost = false, output = process.stdout, now = () => new Date().toISOString() }) {
  const config = parseConfig(read(path.join(root, '.nakama.conf')) ?? '');
  const checkouts = ticketCheckouts(root, commonDir, config.plans_dir, env);
  const snapshotFile = path.join(commonDir, SNAPSHOT_FILE);
  const logFile = path.join(commonDir, 'calls.jsonl');
  const herdrBin = herdrCommand(env);
  let machines = {};
  let savedSince = null; // Local rebuilds advance madeAt without observing Herdr.
  let shown = null; // the snapshot on screen
  let seen = null; // the snapshot file's text as last written or acted on
  let frame = null;
  let error = null; // why the snapshot on screen could not be made anew

  const askMachines = () => { machines = gatherMachines(readCalls(commonDir), herdrBin, env, MACHINE_TIMEOUT_MS); };

  const draw = () => {
    if (!shown && !error) return;
    const status = feed.status();
    const live = { ...status, since: status.since ?? savedSince, error, at: now() };
    const next = shown ? renderTable(shown, { cost, live }) : `crew board · not made: ${error}\n`;
    if (next === frame) return;
    frame = next;
    output.write(`${output.isTTY ? '\x1b[2J\x1b[H' : ''}${next}`);
  };

  const rebuild = (at, { write = true } = {}) => {
    const { loaded, dropped, doubted } = feed.status();
    const keep = write && loaded && !dropped && !doubted;
    // Until Herdr answers, carry forward saved pane evidence on every rebuild.
    // Restoring the whole snapshot would undo ticket edits on the next log event.
    try {
      const saved = loaded ? null : lastSnapshot(commonDir);
      const source = saved
        ? { diskOnly: true, saved }
        : { herdr: { ...feed.view(machines, at), machines } };
      shown = refreshSnapshot({ root, commonDir, env, now: Date.parse(at), ...source, keep });
      if (saved && (saved.herdr?.read || !savedSince)) savedSince = saved.madeAt;
      if (keep) seen = snapshotText(shown);
      error = null;
    } catch (e) { if (e.code !== 'ENOENT') error = e.message; }
    draw();
  };

  const feed = openHerdrFeed({ socketPath: herdrSocketPath(env), calls: () => readCalls(commonDir), now, onChange: rebuild });

  let logged = null; // the call log's text as last acted on
  const onFile = (_type, name) => {
    if (name && name !== SNAPSHOT_FILE && name !== 'calls.jsonl') return;
    const isLog = name === 'calls.jsonl';
    let plain = false; // a plain command wrote the snapshot
    if (isLog) {
      const text = read(logFile);
      if (text === logged) return; // told twice
      logged = text;
    } else {
      const text = read(snapshotFile);
      if (name && text === seen) return; // its own write, or told twice
      const theirs = text === seen ? null : lastSnapshot(commonDir);
      seen = text;
      if (name && theirs?.herdr?.live) { rebuild(now(), { write: false }); return; }
      plain = theirs !== null && !theirs.herdr?.live;
    }
    if (isLog || plain) askMachines();
    if (!feed.recheck(plain)) rebuild(now(), { write: isLog });
  };
  // macOS starts a folder's watch in the background and never tells what changed in its first
  // moments; a file's watch stands at once. So the log, which is only appended to, has its own.
  const watchers = [];
  const close = () => { for (const w of watchers) w.close(); feed.close(); };
  const onTicket = () => rebuild(now(), { write: false });
  const failed = e => { error = e.message; draw(); };
  try {
    for (const file of [commonDir, logFile]) {
      if (fs.existsSync(file)) watchers.push(fs.watch(file, onFile));
    }
    for (const checkout of checkouts) watchers.push(watchTickets(checkout, onTicket, failed));
    logged = read(logFile);

    shown = lastSnapshot(commonDir);
    savedSince = shown?.madeAt;
    draw();
    askMachines();
    return { close };
  } catch (e) { close(); throw e; }
}

function main(argv) {
  const fail = (text) => { console.error(text); process.exit(1); };
  const flags = new Set(argv);
  const unknown = argv.filter((a) => a !== '--json' && a !== '--last' && a !== '--cost' && a !== '--live');
  if (argv.includes('--help') || argv.includes('-h')) { console.log(USAGE); return; }
  if (unknown.length > 0) fail(`crew-board: unknown argument ${unknown.join(' ')}\n${USAGE}`);

  const dirs = repoDirs(process.cwd());
  if (dirs === null) fail('crew-board: not inside a git repository. Run it from the repo or one of its worktrees.');

  if (flags.has('--live')) {
    if (flags.has('--json') || flags.has('--last')) fail(`crew-board: --live goes with --cost only\n${USAGE}`);
    let live;
    try { live = runLive({ ...dirs, cost: flags.has('--cost') }); } catch (e) { fail(`crew-board: ${e.message}`); }
    const stop = () => { live.close(); process.exit(0); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }

  let snapshot;
  if (flags.has('--last')) {
    snapshot = lastSnapshot(dirs.commonDir);
    if (snapshot === null) fail('crew-board: no snapshot yet. Run crew-board (without --last) to make one.');
  } else {
    try { snapshot = refreshSnapshot({ ...dirs }); } catch (e) { fail(`crew-board: ${e.message}`); }
  }
  process.stdout.write(flags.has('--json') ? `${JSON.stringify(snapshot, null, 2)}\n` : renderTable(snapshot, { cost: flags.has('--cost') }));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
