#!/usr/bin/env node
// await-relay: blocks until a line the relay left for this pane's calls exists, prints it to stdout, marks it
// consumed and exits 0. For the captain's own session: the relay never types into that session,
// it leaves a pending line, and an agent that runs this as a background task is woken by the line when the
// task ends. Its calls are the calls in the call log whose caller is `captain` at depth 0, scoped to the
// pane it runs in (HERDR_PANE_ID). A closed call counts too: a pane kept for a fix round still signs. It waits on the
// filesystem, never on a timer: a watch on relays/ and one on the file relays/bell, to which the relay adds a byte
// after each pending line. macOS can deliver a folder's events late or never; the file watch does not rely on them.
// Usage: await-relay [--git-dir DIR]   (the git directory holding calls.jsonl and relays/; default: this repo's)

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseLog, openCalls } from './call-log.mjs';
import { relayName } from './relay-result.mjs';

const linesOf = (file) => { try { return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== ''); } catch { return []; } };
const countOf = (file) => { try { return Number(fs.readFileSync(file, 'utf8')) || 0; } catch { return 0; } };

/**
 * The base name of a call's relay files: its own, or the agent name alone for a relay started before files were per
 * call. That older file counts only while the call has none of its own, and only when its pending lines were written
 * after the call started, so a file last written by an earlier call is not read. A file that was written again since
 * is read whole, with any line in it that was not consumed.
 */
function baseOf(relays, call) {
  const own = path.join(relays, relayName(call.agent, call.id));
  if (fs.existsSync(`${own}.caller`) || fs.existsSync(`${own}.pending`)) return own;
  const old = path.join(relays, call.agent);
  try { return fs.statSync(`${old}.pending`).mtimeMs >= Date.parse(call.time) ? old : own; } catch { return own; }
}

/**
 * The lines not yet consumed for this pane's calls: `{ lines, marks }`, where `marks` maps each consumed-count
 * file to the count to write once the lines are printed. A call counts, open or closed, when its caller is the
 * captain at depth 0 and the relay recorded this pane as the caller of its pending line. The relay's files are per
 * call, and of the calls that share an agent name only the latest counts (`baseOf` says which files are its own).
 */
export function unconsumed({ gitDir, pane, firstOnly = false }) {
  const relays = path.join(gitDir, 'relays');
  const entries = parseLog(fs.existsSync(path.join(gitDir, 'calls.jsonl')) ? fs.readFileSync(path.join(gitDir, 'calls.jsonl'), 'utf8') : '');
  const lines = [];
  const marks = {};
  // openCalls over the start lines alone: every call that started, closed ones too, under its latest agent name.
  const latest = new Map(openCalls(entries.filter((e) => e.result === null)).map((call) => [call.agent, call]));
  for (const call of latest.values()) {
    if (call.caller !== 'captain' || call.depth !== 0 || !call.agent) continue;
    const base = baseOf(relays, call);
    let owner = null;
    try { owner = fs.readFileSync(`${base}.caller`, 'utf8'); } catch { /* no line left yet */ }
    if (owner !== pane) continue;
    const all = linesOf(`${base}.pending`);
    const seen = countOf(`${base}.consumed`);
    if (all.length <= seen) continue;
    if (firstOnly) return { lines: [all[seen]], marks: { [`${base}.consumed`]: seen + 1 } };
    lines.push(...all.slice(seen));
    marks[`${base}.consumed`] = all.length;
  }
  return { lines, marks };
}

// SQLite arbitrates the turn without waiting. A FIFO provides the wakeup:
// the kernel returns EOF to all readers when the last writer closes, even
// on SIGKILL. Keep both files outside the watched directory, one pair per pane.
async function takeTurn(gitDir, pane) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const key = createHash('sha256').update(pane).digest('hex');
  const base = path.resolve(gitDir, `await-relay-${key}`);
  const fifo = `${base}.fifo`;
  if (!fs.existsSync(fifo)) {
    // Another contender may create it first. Check the resulting file either way.
    const result = spawnSync('mkfifo', ['-m', '600', fifo], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (result.error) throw result.error;
  }
  if (!fs.lstatSync(fifo).isFIFO()) throw new Error('await-relay: expected a named pipe');
  const db = new DatabaseSync(`${base}.lock`);
  for (;;) {
    // Open before trying the lock so a contender always sees a live writer
    // or immediate EOF. O_RDWR opens without a peer on Linux and macOS.
    const writer = fs.openSync(fifo, 'r+');
    try {
      db.exec('BEGIN IMMEDIATE');
      return () => {
        db.close();
        fs.closeSync(writer);
      };
    } catch (err) {
      if (err.errcode !== 5) throw err; // SQLITE_BUSY
    }
    // Attach the reader before dropping our own writer. Even if the owner
    // already exited, opening the reader cannot block waiting for a new owner.
    const reader = await fs.promises.open(fifo, 'r');
    fs.closeSync(writer);
    try {
      await reader.read(Buffer.alloc(1));
    } finally {
      await reader.close();
    }
  }
}

async function main(argv) {
  const i = argv.indexOf('--git-dir');
  const pane = process.env.HERDR_PANE_ID;
  if (!pane) {
    console.error('await-relay: HERDR_PANE_ID is not set, so there is no pane to scope the calls by; run it in the pane that made the calls.');
    process.exit(1);
  }
  let gitDir = i >= 0 ? argv[i + 1] : null;
  if (!gitDir) {
    const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' });
    if (r.status !== 0) { console.error('await-relay: cannot find the git directory.'); process.exit(1); }
    gitDir = path.resolve(r.stdout.trim());
  }
  const relays = path.join(gitDir, 'relays');
  fs.mkdirSync(relays, { recursive: true });
  // Watch first, then read: a line that lands between the two marks the watch dirty, so it is never missed.
  // The folder watch is never closed: closing it can block on macOS, and the process exits after the print.
  let dirty = true;
  let wake = () => {};
  const changed = () => { dirty = true; wake(); };
  const bell = path.join(relays, 'bell');
  // A failed folder watch must not kill a waiter that can still hear the bell.
  fs.watch(relays, changed).on('error', (err) => {
    if (err.code !== 'EMFILE' || !bellWatcher) throw err;
    changed();
  });
  // A bell deleted or replaced during a wait is watched afresh, including when the replacement reuses the inode or
  // macOS drops the rename before the event loop turns: an open fd both keeps the inode busy and drops to nlink 0.
  // A bell that cannot be made or watched leaves the folder watch, and a pending line is still printed. A new file
  // watch can miss writes and replacements until the event loop turns once, so each new bell watch reads again
  // after setImmediate and checks whether the bell was unlinked or replaced.
  const unlinked = (fd) => { try { return fd !== null && fs.fstatSync(fd).nlink === 0; } catch { return true; } };
  const inode = () => { try { return fs.statSync(bell).ino; } catch { return null; } };
  let bellWatcher = null;
  let bellFd = null;
  let bellIno = null;
  let recheck = false;
  const closeBell = () => {
    if (bellWatcher) { bellWatcher.close(); bellWatcher = null; }
    if (bellFd !== null) { try { fs.closeSync(bellFd); } catch { /* already closed */ } bellFd = null; }
    bellIno = null;
  };
  const watchBell = () => {
    closeBell();
    let fd = null;
    try {
      fd = fs.openSync(bell, 'a');
      const ino = inode();
      const watcher = fs.watch(bell, (event) => {
        if (watcher === bellWatcher && (event === 'rename' || unlinked(fd) || inode() !== ino)) watchBell();
        changed();
      });
      bellWatcher = watcher;
      bellFd = fd;
      bellIno = ino;
      recheck = true;
    } catch {
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
      /* the folder watch remains */
    }
  };
  watchBell();
  for (;;) {
    dirty = false;
    const request = { gitDir, pane, firstOnly: true };
    if (unconsumed(request).lines.length) {
      // The first read is only a hint. Another waiter may have printed while we
      // waited for its turn to end, or died without printing or ringing the bell.
      const release = await takeTurn(gitDir, pane);
      const { lines, marks } = unconsumed(request);
      if (lines.length) {
        process.stdout.write(`${lines[0]}\n`, (err) => {
          if (err) throw err;
          for (const [file, n] of Object.entries(marks)) fs.writeFileSync(file, String(n));
          release();
          process.exit(0);
        });
        return;
      }
      release();
    }
    if (recheck) {
      recheck = false;
      await new Promise((resolve) => setImmediate(resolve));
      if (bellWatcher && (unlinked(bellFd) || inode() !== bellIno)) watchBell();
      continue;
    }
    if (!dirty) await new Promise((resolve) => { wake = resolve; });
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
