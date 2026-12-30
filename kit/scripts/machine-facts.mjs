#!/usr/bin/env node
// The machine facts command: a read-only command that prints, as
// Markdown ready to paste under the machine's key in the environments doc, what
// this machine offers: the OS family, one line per runtime found (node and git are
// always looked for) and one line per harness found on the PATH, plus one line for
// Herdr if it is there. A thing not found gets no line.
//
// It writes no file anywhere and prints no path: never a hostname, an address, a
// user name, a home path or a Herdr label. It never calls herdr and reads no label;
// it only looks for whether the name is on the PATH. The harnesses are not
// hard-coded here: each adapter folder under the kit's adapters directory (in
// either installed (docs/agents/adapters) or source (kit/adapters) layout) names
// its own start program in its adapter.json (start.command), and the folder name
// is what gets printed when that program is on the PATH.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { findOnPath, HIDDEN, onPath } from './on-path.mjs';

// The OS family by process.platform, nothing finer: no distro, no arch.
function osFamily() {
  switch (process.platform) {
    case 'darwin':
      return 'macOS';
    case 'win32':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return process.platform;
  }
}

// The first line of `<name> --version`, tidied: a leading "git version " or "v"
// dropped, so the line reads "node 24.5.0" and not "node v24.5.0". Runs the
// program the PATH found, with a short timeout; returns null when it fails or
// times out, and the caller prints the runtime without a version. Stdin is ignored
// because a harness's build sandbox can report EPERM for a child given a stdin pipe,
// even when it exits 0.
function versionOf(exe) {
  let res;
  try {
    res = spawnSync(exe, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      env: { PATH: process.env.PATH ?? '' },
    });
  } catch {
    return null;
  }
  if (!res || res.error || res.status !== 0) return null;
  const line = (res.stdout || '')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return null;
  return line.replace(/^git version\s+/i, '').replace(/^v/, '');
}

// The kit's adapters directory, whichever layout this script is installed in,
// or null when neither is there.
function adaptersDir() {
  const here = import.meta.dirname;
  for (const rel of ['../docs/agents/adapters', '../../kit/adapters']) {
    const dir = path.resolve(here, rel);
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

// The program an adapter starts: start.command from its adapter.json, a plain
// program name. null when the file is missing, unreadable, or has no such string.
function startCommand(dir, folder) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(dir, folder, 'adapter.json'), 'utf8'));
  } catch {
    return null;
  }
  const cmd = parsed?.start?.command;
  return typeof cmd === 'string' && cmd ? cmd : null;
}

const lines = [`- OS: ${osFamily()}`];

// Runtimes: node and git are always looked for; a runtime not on the PATH gets no line.
for (const name of ['node', 'git']) {
  const exe = findOnPath(name).file;
  if (!exe) continue;
  const version = versionOf(exe);
  lines.push(`- Runtime: ${name} ${version ?? '(version unknown)'}`);
}

// Harnesses: one line per adapter folder whose start.command program is on the
// PATH, printed with the folder name, and marked when it is hidden. An adapter
// whose adapter.json is missing, unreadable or has no string start.command is
// skipped: no line, no crash.
const adapters = adaptersDir();
if (adapters) {
  const folders = fs
    .readdirSync(adapters, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const folder of folders) {
    const program = startCommand(adapters, folder);
    if (!program) continue;
    const status = onPath(program);
    if (status !== 'missing') lines.push(`- Harness: ${folder}${status === 'hidden' ? ` (${HIDDEN})` : ''}`);
  }
}

// Herdr: found on the PATH or no line at all. Never called, never read.
if (onPath('herdr') === 'found') lines.push('- Herdr: found');

console.log(lines.join('\n'));