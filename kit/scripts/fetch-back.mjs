#!/usr/bin/env node
// fetch-back <clone> <ticket> <lane> <k> [--machine LABEL --branch NAME]: fetches a candidate's branch from the
// clone a `dispatch --clone` run worked in, back into this repo as the local branch <ticket>-<lane>-<k>.
// A clone on a mapped machine is named by its saved Herdr machine label: the ssh destination is read from Herdr's
// saved machine profile, never typed.
// Ships through 51-fetch-back.manifest. It also uses scripts/kit-paths.mjs and scripts/dispatch-core.mjs (with the
// files that one imports), which 50-dispatch.manifest ships.
// scripts/call-log.mjs (51-call-log.manifest) identifies builder results to copy under the new branch name,
// and scripts/append-line.mjs (the same manifest) appends the copies.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { appendLine } from './append-line.mjs';
import { buildersOf, parseLog } from './call-log.mjs';
import path from 'node:path';
import { rootOverride, overrideRoot, underTmp } from './kit-paths.mjs';
import { herdr, parseMachineList, fetchBackSource } from './dispatch-core.mjs';

const USAGE = [
  'Usage: fetch-back <clone> <ticket> <lane> <k> [--branch NAME]',
  '       fetch-back <clone> <ticket> <lane> <k> --machine LABEL --branch NAME',
  '  <clone>   a local clone folder; with --machine, the absolute clone folder on that machine',
  '  --machine the saved Herdr machine label the clone is on; its ssh destination is read from Herdr\'s saved profile (herdr machine list)',
  '  <ticket>  the ticket number (09) or the ticket file path',
  '  <lane>    the lane name; <k> is the candidate number, 1 or more',
  '  --branch  the branch to fetch; default is the branch a local clone has checked out (required with --machine)',
  'Creates the local branch <ticket>-<lane>-<k>. An existing branch of that name is never overwritten.',
].join('\n');

const fail = (text) => { console.error(text); process.exit(1); };

const argv = process.argv.slice(2);
const positional = [];
let branch;
let machine;
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--branch' || a.startsWith('--branch=')) {
    branch = a === '--branch' ? argv[(i += 1)] : a.slice('--branch='.length);
    if (!branch) fail(`fetch-back: --branch needs a name.\n${USAGE}`);
  } else if (a === '--machine' || a.startsWith('--machine=')) {
    machine = a === '--machine' ? argv[(i += 1)] : a.slice('--machine='.length);
    if (!machine) fail(`fetch-back: --machine needs a saved machine label.\n${USAGE}`);
  } else positional.push(a);
}
if (positional.length !== 4) fail(USAGE.replace(/^/, positional.length === 0 ? '' : 'fetch-back: needs a clone, a ticket, a lane and a k.\n'));
const [clone, ticketArg, lane, k] = positional;

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv });

// The ticket number as the plan writes it: "09" from 09 or from .../09-slug.md.
const base = ticketArg.split('/').pop();
const m = /^(\d+)(?:-.*)?(?:\.md)?$/.exec(base);
if (!m) fail(`fetch-back: "${ticketArg}" is neither a ticket number nor a ticket file.`);
const ticket = m[1];
if (!/^[a-z0-9][a-z0-9-]*$/.test(lane)) fail(`fetch-back: lane "${lane}" must be lowercase letters, digits and hyphens.`);
if (!/^[1-9]\d*$/.test(k)) fail(`fetch-back: k "${k}" must be a whole number, 1 or more.`);
if (clone.startsWith('-') || clone.trim() === '') fail('fetch-back: the clone must be a folder, not an option.');
if (machine === undefined && /^[^/]*:/.test(clone)) fail(`fetch-back: "${clone}" looks like a typed remote address, which is not accepted. For a clone on a mapped machine pass the absolute folder with --machine <saved label>; the destination comes from Herdr's saved machine profile.`);
if (machine !== undefined && branch === undefined) fail('fetch-back: a clone on a machine needs --branch NAME.');

let repo;
const override = rootOverride(process.env, 'FETCH_BACK_REPO_ROOT');
if (override !== null) {
  try { repo = overrideRoot(override); } catch (e) { fail(`fetch-back: ${e.message}`); }
} else {
  const top = git(['rev-parse', '--show-toplevel'], process.cwd());
  if (top.status !== 0) fail('fetch-back: not inside a git repository.');
  repo = top.stdout.trim();
}

const name = `${ticket}-${lane}-${k}`;
if (git(['check-ref-format', '--branch', name], repo).status !== 0) fail(`fetch-back: "${name}" is not a valid branch name.`);
if (git(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], repo).status === 0) fail(`fetch-back: branch ${name} already exists; it is never overwritten. Pick another k.`);

// The source: a local folder, or the saved profile's destination plus the folder on the machine.
let source;
if (machine !== undefined) {
  let herdrBin = 'herdr';
  if (process.env.FETCH_BACK_HERDR) {
    if (!underTmp(process.env.FETCH_BACK_HERDR)) fail('fetch-back: FETCH_BACK_HERDR is honoured only inside the OS temp directory.');
    herdrBin = process.env.FETCH_BACK_HERDR;
  }
  const listed = spawnSync(herdrBin, herdr.machineList(), { encoding: 'utf8', env: cleanEnv });
  const list = listed.error || listed.status !== 0 ? null : parseMachineList(listed.stdout);
  const got = fetchBackSource({ machine, folder: clone, list });
  if (got.error) fail(`fetch-back: ${got.error}`);
  source = got.source;
} else source = path.resolve(clone);

// The candidate's branch: --branch, else what the clone has checked out (a local folder only).
if (branch === undefined) {
  const here = git(['-C', path.resolve(clone), 'symbolic-ref', '--short', 'HEAD'], repo);
  if (here.status !== 0) fail(`fetch-back: could not read the branch checked out in ${clone}; pass --branch NAME.`);
  branch = here.stdout.trim();
}
if (!/^[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/.test(branch)) fail(`fetch-back: "${branch}" is not a plain branch name.`);

const res = git(['-c', 'core.sshCommand=ssh -o BatchMode=yes', 'fetch', '--quiet', '--no-tags', '--', source, `refs/heads/${branch}:refs/heads/${name}`], repo);
if (res.status !== 0) fail(`fetch-back: could not fetch ${branch} from ${machine ? `${clone} on ${machine}` : clone}: ${(res.stderr || res.stdout).trim().replace(/\s+/g, ' ')}`);
// Keep the original call id and ticket on a branch alias. No new start,
// review or cost is recorded. Branchless builds already match every name.
function recordBuilders() {
  if (name === branch) return;
  const common = git(['rev-parse', '--git-common-dir'], repo);
  if (common.status !== 0) fail(`fetch-back: created ${name} but cannot locate the call log.`);
  const file = path.resolve(repo, common.stdout.trim(), 'calls.jsonl');
  if (!fs.existsSync(file)) return;
  const entries = parseLog(fs.readFileSync(file, 'utf8'));
  // The source branch selects the build even when other features share its ticket number.
  const aliases = entries.filter(e => e.branch === branch && buildersOf([e], ticketArg, branch).length > 0);
  if (aliases.length) {
    for (const e of aliases) appendLine(file, JSON.stringify({ ...e, branch: name }));
  }
}
recordBuilders();
console.log(`fetch-back: branch ${name} created from ${branch} in ${clone}.`);
