#!/usr/bin/env node
// Thin CLI wrapper around plan-check.mjs.
// Reads docs/plans/<plan>/spec.md and docs/plans/<plan>/issues/*.md from the
// checked-out tree (first argument, default the working directory; second is
// the plans folder, default docs/plans), plus — with --branch <ref>
// (repeatable) or --open-plans — plan files of branch plans read with
// git ls-tree / git show, never by checking the branch out.
// Runs checkPlans on the tree, prints each finding with its file, rule and
// fix, and exits 0 if clean or 1 if any finding.
// Owns-overlap, test-outside-owns and box-outside-owns warnings are printed too but never
// change the exit code.

import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { boxesOutsideOwns, checkPlans, ownsOverlaps, testOutsideOwns } from './plan-check.mjs';

/** What a path leads to, links followed; undefined when it leads nowhere. */
function statOf(file) {
  try {
    return fs.statSync(file);
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err.code)) return undefined;
    throw err;
  }
}

function readPlanFiles(repoRoot, plansRel) {
  const plansDir = path.join(repoRoot, plansRel);
  const files = {};
  if (!fs.existsSync(plansDir)) return files;

  for (const entry of fs.readdirSync(plansDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const specPath = path.join(plansDir, entry.name, 'spec.md');
    if (fs.existsSync(specPath)) {
      files[`${entry.name}/spec.md`] = fs.readFileSync(specPath, 'utf8');
    }
    const issuesDir = path.join(plansDir, entry.name, 'issues');
    if (!fs.existsSync(issuesDir)) continue;
    for (const name of fs.readdirSync(issuesDir)) {
      const file = path.join(issuesDir, name);
      if (name.endsWith('.md') && statOf(file)?.isFile()) {
        files[`${entry.name}/issues/${name}`] = fs.readFileSync(file, 'utf8');
      }
    }
  }

  return files;
}

const git = (repoRoot, args) =>
  execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8' });

const lines = (text) => text.split('\n').map((s) => s.trim()).filter(Boolean);

/** Plan files of a branch, keyed the same way as the tree's (never a checkout). */
function readBranchPlanFiles(repoRoot, ref, plansRel) {
  const files = {};
  for (const p of lines(git(repoRoot, ['ls-tree', '-r', '--name-only', ref, '--', plansRel]))) {
    if (!p.startsWith(`${plansRel}/`)) continue;
    const rel = p.slice(plansRel.length + 1);
    if (!/^[^/]+\/(spec\.md|issues\/[^/]+\.md)$/.test(rel)) continue;
    files[rel] = git(repoRoot, ['show', `${ref}:${p}`]);
  }
  return files;
}

/** Local branches that are not merged into HEAD and carry a plan folder the tree does not have. */
function openPlanBranches(repoRoot, plansRel, treePlanNames) {
  const merged = new Set(
    lines(git(repoRoot, ['branch', '--merged', 'HEAD', '--format=%(refname:short)'])),
  );
  const found = [];
  for (const ref of lines(git(repoRoot, ['branch', '--format=%(refname:short)']))) {
    if (merged.has(ref)) continue;
    const names = lines(
      git(repoRoot, ['ls-tree', '-d', '--name-only', ref, '--', `${plansRel}/`]),
    ).map((p) => p.split('/').pop());
    if (names.some((n) => !treePlanNames.has(n))) found.push(ref);
  }
  return found;
}

/** Only regular tracked text files in the working tree can supply evidence. */
function readTrackedFiles(repoRoot) {
  const files = Object.create(null);
  let names;
  try {
    names = execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    return files; // The plan check also runs outside a Git repository.
  }
  for (const name of names.split('\0')) {
    if (!name || name.startsWith('private/')) continue;
    const file = path.join(repoRoot, name);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 200 * 1024) continue;
      const data = fs.readFileSync(file);
      if (!data.includes(0) && isUtf8(data)) files[name] = data.toString('utf8');
    } catch {
      // A tracked file may be deleted or unreadable in this checkout.
    }
  }
  return files;
}

const MAX_LISTED = 5;

/** The message with its list of `items` cut to the first few and a count of the rest. */
function shorten(message, items, before = '') {
  if (items.length <= MAX_LISTED) return message;
  const short = `${items.slice(0, MAX_LISTED).join(', ')} and ${items.length - MAX_LISTED} more`;
  return message.replace(before + items.join(', '), () => before + short);
}

/**
 * A box-outside-owns message with its file list shortened. The list is looked up again, never
 * split out of the message, because a file name may hold a comma. If the lookup and the
 * message ever differ, the message stays whole.
 */
function shortenBox({ file, message }, repoFiles) {
  const before = `"${file}" in `;
  if (!message.includes(before)) return message;
  const homes = Object.keys(repoFiles)
    .sort()
    .filter((name) => !name.startsWith('docs/plans/') && repoFiles[name].includes(file));
  return shorten(message, homes, before);
}

const args = process.argv.slice(2);
const positional = [];
const branches = [];
let openPlans = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--branch') {
    const ref = args[++i];
    if (ref === undefined || ref.startsWith('--')) {
      console.error(
        'usage: check-plans.mjs [repo-root] [plans-folder] [--branch <ref>]... [--open-plans]',
      );
      process.exit(2);
    }
    branches.push(ref);
  } else if (arg === '--open-plans') {
    openPlans = true;
  } else {
    positional.push(arg);
  }
}

const repoRoot = positional[0] ? path.resolve(positional[0]) : process.cwd();
const plansRel = positional[1] ?? 'docs/plans';
const planFiles = readPlanFiles(repoRoot, plansRel);

// Sources for the overlap checks: the tree plus, when asked, branch plans.
const sources = { tree: planFiles };
try {
  for (const ref of branches) {
    if (!sources[ref]) sources[ref] = readBranchPlanFiles(repoRoot, ref, plansRel);
  }
  if (openPlans) {
    const treePlanNames = new Set(
      Object.keys(planFiles).map((p) => p.split('/')[0]),
    );
    for (const ref of openPlanBranches(repoRoot, plansRel, treePlanNames)) {
      if (!sources[ref]) sources[ref] = readBranchPlanFiles(repoRoot, ref, plansRel);
    }
  }
} catch (err) {
  console.error(`check-plans: cannot read branch plans: ${err.message}`);
  process.exit(2);
}

const findings = checkPlans(planFiles);

for (const f of findings) {
  console.log(`${f.file} [${f.rule}]: ${f.message}`);
  console.log(`  Fix: ${f.fix}`);
}

// Warnings only: some overlaps are intended, so they never change the exit code.
for (const w of ownsOverlaps(sources)) {
  console.log(`Warning [owns-overlap]: ${shorten(w.message, w.paths)}`);
}
const trackedFiles = readTrackedFiles(repoRoot);
const testFiles = Object.fromEntries(
  Object.entries(trackedFiles).filter(([name]) => name.startsWith('test/')),
);
for (const w of testOutsideOwns(sources, testFiles)) {
  console.log(`Warning [test-outside-owns]: ${shorten(w.message, w.tests)}`);
}

for (const w of boxesOutsideOwns(sources, trackedFiles)) {
  console.log(`Warning [box-outside-owns]: ${shortenBox(w, trackedFiles)}`);
}

// The commit hook reads this last line: without it, a pass or findings count as a broken check.
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
console.log(
  findings.length === 0 ? 'Plans OK' : `Plans: ${count(findings.length, 'finding')}`,
);
process.exitCode = findings.length === 0 ? 0 : 1;
