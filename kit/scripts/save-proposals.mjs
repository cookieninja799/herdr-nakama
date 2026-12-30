#!/usr/bin/env node
// Save approved text into the project when the navigator's sandbox cannot write there.
// Usage: node scripts/save-proposals.mjs [repo-path] [--add=PATH --from=FILE | --save]
//   (no flag)               list the kept proposals; write nothing
//   --add=PATH --from=FILE  keep the text of FILE as the proposal for PATH (relative to the repo root), with what
//                           PATH holds now; writes only in the Git directory, and replaces an earlier one for PATH
//   --save                  list the files, then write them all; the captain runs this in their own terminal
// Every proposal is checked before the first write. One bad path, link or file changed since its proposal, and
// nothing is written. Only Markdown files and .gitignore are taken: that is all onboarding writes this way, and
// a sandboxed session must not get a script or a settings file written by the captain's own hand.

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shellQuote } from './dispatch-core.mjs';

const USAGE = 'usage: save-proposals.mjs [repo-path] [--add=PATH --from=FILE | --save]';
const hash = (data) => createHash('sha256').update(data).digest('hex');

function git(cwd, flag) {
  const res = spawnSync('git', ['rev-parse', flag], { cwd, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`${cwd} is not in a git checkout.`);
  return res.stdout.replace(/\n$/, '');
}

/** The hash of what the project holds at a proposal's path now, null when nothing is there.
 * Throws when the path may not be written. */
function currentHash(root, rel) {
  const shown = JSON.stringify(rel);
  const parts = String(rel).split('/');
  if (typeof rel !== 'string' || /[\x00-\x1f\x7f\\]/.test(rel) ||
      parts.some((p) => ['', '.', '..', '.git'].includes(p.toLowerCase()))) {
    throw new Error(`${shown} is not a path inside the project.`);
  }
  if (!rel.endsWith('.md') && parts.at(-1) !== '.gitignore') {
    throw new Error(`${shown} is refused: only Markdown files and .gitignore are saved this way.`);
  }
  let at = root;
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part);
    const stat = fs.lstatSync(at, { throwIfNoEntry: false });
    if (!stat) return null;
    const last = i === parts.length - 1;
    if (stat.isSymbolicLink() || (last && stat.isFile() && stat.nlink > 1)) throw new Error(`${shown} is refused: ${at} is a link.`);
    if (!last && !stat.isDirectory()) throw new Error(`${shown} is refused: ${at} is not a folder.`);
    if (last && !stat.isFile()) throw new Error(`${shown} is refused: ${at} is not a regular file.`);
  }
  return hash(fs.readFileSync(at));
}

function readList(file) {
  if (!fs.existsSync(file)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (list.every((p) => typeof p.text === 'string' && (p.base === null || typeof p.base === 'string'))) return list;
  } catch { /* said below */ }
  throw new Error(`${file} cannot be read as a list of proposals. Delete it and propose the files again.`);
}

// Through a new file and a rename, so a stop halfway never leaves half a file.
function writeWhole(file, text, mode) {
  const temp = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(temp, text, { flag: 'wx' });
    if (mode !== undefined) fs.chmodSync(temp, mode);
    fs.renameSync(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

function printList(list) {
  for (const p of list) console.log(`  ${p.base === null ? 'create ' : 'replace'} ${p.path}`);
}

function save(root, store, list) {
  const problems = [];
  for (const p of list) {
    try {
      const now = currentHash(root, p.path);
      if (now !== p.base && now !== hash(p.text)) {
        problems.push(`${p.path} changed since the proposal. Read it, then propose the text again.`);
      }
    } catch (err) { problems.push(err.message); }
  }
  if (problems.length > 0) throw new Error(`${problems.join('\n')}\nNothing was written.`);
  console.log(`Files to write in ${root}:`);
  printList(list);
  for (const p of list) {
    const file = path.join(root, p.path);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeWhole(file, p.text, fs.statSync(file, { throwIfNoEntry: false })?.mode);
    } catch (err) {
      throw new Error(`Cannot write ${p.path} (${err.code}). The files listed before it are written. Run the same command again once it can be written.`);
    }
  }
  fs.rmSync(store);
  console.log(`Wrote ${list.length} ${list.length === 1 ? 'file' : 'files'}. Tell the navigator to go on.`);
}

function main(argv) {
  const flags = argv.filter((a) => a.startsWith('--'));
  const places = argv.filter((a) => !a.startsWith('--'));
  const value = (name) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);
  const rel = value('add');
  const from = value('from');
  const adds = flags.length === 2 && rel !== undefined && Boolean(from);
  const saves = flags.length === 1 && flags[0] === '--save';
  if (places.length > 1 || (flags.length > 0 && !adds && !saves)) {
    console.error(USAGE);
    return 2;
  }
  try {
    const cwd = path.resolve(places[0] ?? '.');
    const root = git(cwd, '--show-toplevel');
    // Each worktree has its own, so a proposal is saved in the checkout it was made for.
    const store = path.join(git(cwd, '--absolute-git-dir'), 'nakama-proposals.json');
    let list = readList(store);
    if (adds) {
      const base = currentHash(root, rel);
      list = [...list.filter((p) => p.path !== rel), { path: rel, base, text: fs.readFileSync(from, 'utf8') }];
      writeWhole(store, `${JSON.stringify(list, null, 2)}\n`);
    }
    if (list.length === 0) console.log('No proposals are kept.');
    else if (saves) save(root, store, list);
    else {
      console.log('Kept, not written yet:');
      printList(list);
      console.log('To save them all, the captain runs this in their own terminal:');
      console.log(`  node ${[fileURLToPath(import.meta.url), root, '--save'].map(shellQuote).join(' ')}`);
    }
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
