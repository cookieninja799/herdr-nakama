#!/usr/bin/env node
// Day-one check: propose a check_command, write it only on accept, run it once, report.
// Usage: node scripts/day-one-check.mjs [repo-path] [(--accept[=N] | --command=COMMAND | --no-check) [--stage=STAGE] [--main-branch=NAME] | --decline | --run]
//   (no flag)    show the candidates and where each came from; write and run nothing
//   --accept[=N] write candidate N (default 1, the proposed one) to .nakama.conf, then run it once
//   --command=COMMAND  write a command the captain typed to .nakama.conf, then run it once
//   --decline    write nothing, run nothing
//   --run        run the check_command already in the config once
//   --no-check   remove the saved check_command from .nakama.conf, keeping the other lines
//   --main-branch=NAME  with any save: the main branch the captain confirmed. Without it --accept saves the branch
//                that was shown, and the other saves keep the config's own
// Before a save it also shows the main branch and where it came from (the config, origin/HEAD, or else the branch
// checked out now), and says that landing cannot work yet when there is no remote named origin.
// The candidates are the repo's own (detect-check). With none, a repo without code gets the kit self-check, and a repo
// with code gets no candidate: the self-check runs none of its tests, so the captain is asked for the command.
// A failing run is a finding: the output is shown with the captain's choices, the exit is non-zero, and no repo file
// is edited.
// Run by the first-session skill, which asks the captain before it passes a flag.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { attribution, detectChecks, redirectWarning } from './detect-check.mjs';
import { detectStage } from './detect-stage.mjs';
import { shellQuote } from './dispatch-core.mjs';
import { DEFAULTS, parseConfig, STAGES } from './guardrail-config.mjs';
import { resolveKit } from './kit-paths.mjs';

const CONF = '.nakama.conf';
// What the hook allows too: a passing check that prints a lot must not be reported as failing.
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
// The test script `npm init` writes. It only fails, so it is no check.
const NPM_PLACEHOLDER = /^echo ["']Error: no test specified["'] && exit 1$/;
/** The candidates to show: the repo's own, else the kit self-check for a repo without code, else none.
 * The files decide, not the captain's stage: the self-check runs no test of code that is there. Throws when a
 * repo without code has no kit. */
export function candidates(root, onRedirect = () => {}) {
  let testScript;
  try { testScript = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.test; } catch { /* none */ }
  const placeholder = NPM_PLACEHOLDER.test(String(testScript).trim());
  // By source, not by spelling: what the repo's docs state is shown as written.
  let held = false;
  const own = detectChecks(root, (message) => {
    held = true;
    onRedirect(message);
  }).filter((c) => !(placeholder && c.source === 'package.json'));
  if (held || own.length > 0) return own;
  if (detectStage(root).suggestion !== 'new') return [];
  const kit = resolveKit({ cwd: root });
  const script = path.relative(kit.root, path.join(kit.scripts, 'kit-self-check.mjs'));
  return [{ command: `node ${script}`, source: 'the kit self-check', selfCheck: true }];
}

function withSetting(text, key, value) {
  const line = `${key}=${value}`;
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
  const setting = new RegExp(`^\\s*${key}\\s*=`);
  const at = lines.findLastIndex(l => setting.test(l));
  if (at === -1) lines.push(line); else lines[at] = line;
  return `${lines.join('\n')}\n`;
}

export function withCheckCommand(text, command) {
  return withSetting(text, 'check_command', command);
}

function withoutCheckCommand(text) {
  return text.split('\n').filter((l) => !/^\s*check_command\s*=/.test(l)).join('\n');
}

function git(root, ...args) {
  const res = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() : null;
}

// The main_branch line in the config, if it has a value. Not parseConfig: that fills in the default. The s flag
// lets the value end in the \r of a CRLF file, which trim removes.
function savedBranch(text) {
  return text.split('\n').map((l) => /^\s*main_branch\s*=(.*)$/s.exec(l)?.[1].trim()).findLast(Boolean);
}

// The main branch and where it came from; null when nothing names one (no git, or a detached HEAD).
function findMainBranch(root, confText) {
  const saved = savedBranch(confText);
  if (saved) return { name: saved, source: CONF };
  const remote = 'refs/remotes/origin/';
  const originHead = git(root, 'symbolic-ref', '--quiet', `${remote}HEAD`);
  if (originHead?.startsWith(remote)) return { name: originHead.slice(remote.length), source: 'origin/HEAD' };
  const current = git(root, 'symbolic-ref', '--quiet', 'HEAD');
  if (current?.startsWith('refs/heads/')) return { name: current.slice('refs/heads/'.length), source: 'the current branch' };
  return null;
}

// What landing needs from this repo: its main branch and a remote named origin. Silent outside git.
function reportLanding(root, branch) {
  const remotes = git(root, 'remote');
  if (remotes === null) return;
  console.log(`Main branch: ${branch ? `${branch.name} (from ${branch.source})` : 'not found'}. Ask the captain to confirm or name it, then pass it as --main-branch=NAME when you save.`);
  if (remotes.split('\n').includes('origin')) return;
  console.log('No remote named origin: crews can build and review tickets here, but not land them.');
  console.log('To land, the captain creates an empty repository on their git host, adds it with `git remote add origin <url>`');
  console.log('and pushes the main branch to it, once its name is confirmed.');
}

// A command line that runs this script again from the current directory.
function again(...args) {
  const script = path.relative(process.cwd(), fileURLToPath(import.meta.url));
  return `node ${[script, ...args].map(shellQuote).join(' ')}`;
}

// Every save goes through here. No command removes the saved one; no branch keeps the one the config gives. When the
// file cannot be written, the command for the captain's terminal pins the check and the branch, so nothing that
// changes before it runs replaces them.
function save(root, text, command, stage, branch) {
  const warning = command && redirectWarning(command);
  if (warning) { console.error(warning); return false; }
  const current = savedBranch(text) ?? DEFAULTS.main_branch;
  const name = branch ?? current;
  let updated = command ? withCheckCommand(text, command) : withoutCheckCommand(text);
  if (stage) updated = withSetting(updated, 'stage', stage);
  if (name !== current) updated = withSetting(updated, 'main_branch', name);
  try {
    fs.writeFileSync(path.join(root, CONF), updated);
  } catch (err) {
    const args = [fileURLToPath(import.meta.url), root, command ? `--save-check=${command}` : '--no-check',
      ...(stage ? [`--stage=${stage}`] : []), `--main-branch=${name}`];
    console.error(`Cannot write ${CONF} (${err.code}). Run this in your terminal:`);
    console.error(`node ${args.map(shellQuote).join(' ')}`);
    return false;
  }
  if (command) console.log(`Wrote check_command=${command} to ${CONF}.`);
  else console.log(`No check_command is saved in ${CONF}. Say in the handoff that the project has no check.`);
  if (name !== current) console.log(`Wrote main_branch=${name} to ${CONF}.`);
  return true;
}

// The ways out of a failing check: the installed hook refuses every commit while the saved command fails.
function printChoices(repoArg) {
  const repo = repoArg ? [repoArg] : [];
  console.log('While this command is saved and fails, the commit hook refuses the install commit. Ask the captain to choose:');
  console.log('  1. Save a different or narrower command:');
  console.log(`  ${again(...repo)} --command='YOUR TEST COMMAND'`);
  console.log('  2. Fix the failure first, then run the check again:');
  console.log(`  ${again(...repo, '--run')}`);
  console.log('  3. Go without a check for now, and say so in the handoff:');
  console.log(`  ${again(...repo, '--no-check')}`);
}

function runCheck(root, command, repoArg) {
  const warning = redirectWarning(command);
  if (warning) { console.error(warning); return 1; }
  console.log(`Running once: ${command}`);
  const res = spawnSync(command, { shell: true, cwd: root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES });
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`.trimEnd();
  if (res.status === 0) {
    console.log(`${output ? `${output}\n` : ''}Result: green.`);
    return 0;
  }
  console.log(`${output ? `${output}\n` : ''}Result: FINDING. The check exited ${res.status ?? res.signal}.`);
  console.log('A failure in files the install did not write is a finding to report to the captain, not something to fix on day one.');
  printChoices(repoArg);
  return 1;
}

// What to do when the repo has code and no command was found. The printed line runs from the current directory.
function askForCommand(repoArg, stage, branch) {
  console.log('No check command found in the repo. Ask the captain which command runs the project\'s tests, then save it and run it once with:');
  console.log(`  ${again(...(repoArg ? [repoArg] : []))} --command='YOUR TEST COMMAND'${stage ? ` --stage=${stage}` : ''}${branch ? ` ${shellQuote(`--main-branch=${branch}`)}` : ''}`);
  if (!stage) console.log(`Add --stage=STAGE (${STAGES.join(', ')}) when the captain has confirmed the stage.`);
}

function main(argv) {
  const flags = argv.filter(a => a.startsWith('--') && !/^--(stage|main-branch)=/.test(a));
  const stages = argv.filter(a => a.startsWith('--stage='));
  const stage = stages[0]?.slice('--stage='.length);
  const branches = argv.filter(a => a.startsWith('--main-branch='));
  const givenBranch = branches[0]?.slice('--main-branch='.length);
  const repoArg = argv.find((a) => !a.startsWith('--'));
  const root = path.resolve(repoArg ?? '.');
  const accept = /^--accept(?:=(\d+))?$/.exec(flags[0]);
  const retry = /^--save-check=(.+)$/.exec(flags[0]);
  const typed = /^--command=\s*(\S.*)$/.exec(flags[0])?.[1].trimEnd();
  const noCheck = flags[0] === '--no-check';
  const saves = accept || retry || typed || noCheck;
  const badBranch = givenBranch !== undefined && (givenBranch.startsWith('-') ||
    spawnSync('git', ['check-ref-format', `refs/heads/${givenBranch}`]).status !== 0);
  if (flags.length > 1 || stages.length > 1 || branches.length > 1 || badBranch ||
      (stages.length && !STAGES.includes(stage)) ||
      (!saves && (stages.length || branches.length || (flags.length && !['--decline', '--run'].includes(flags[0]))))) {
    console.error('usage: day-one-check.mjs [repo-path] [(--accept[=N] | --command=COMMAND | --no-check) [--stage=STAGE] [--main-branch=NAME] | --decline | --run]');
    return 2;
  }
  const confPath = path.join(root, CONF);
  const confText = fs.existsSync(confPath) ? fs.readFileSync(confPath, 'utf8') : '';
  if (retry || noCheck) return save(root, confText, retry?.[1], stage, givenBranch) ? 0 : 1;
  if (typed) return save(root, confText, typed, stage, givenBranch) ? runCheck(root, typed, repoArg) : 1;
  const current = parseConfig(confText).check_command;

  if (flags[0] === '--run') {
    if (!current) { console.error('No check_command is set in .nakama.conf; nothing to run.'); return 1; }
    return runCheck(root, current, repoArg);
  }

  let list;
  try { list = candidates(root, console.error); } catch (err) { console.error(err.message); return 1; }
  if (list.length === 0) askForCommand(repoArg, stage, givenBranch);
  else if (list[0].selfCheck) console.log('No check command found in the repo; the proposal is the kit self-check.');
  if (list.length > 0) console.log('Candidates:');
  list.forEach((c, i) => {
    const note = attribution(c);
    console.log(`  ${i + 1}. ${c.command}  (from ${c.source}${note ? `, ${note}` : ''})`);
  });
  if (current) console.log(`check_command is already set: ${current}. It is kept unless you ${list.length > 0 ? 'accept a candidate' : 'save another'}.`);

  const found = findMainBranch(root, confText);
  if (!accept) reportLanding(root, found);

  if (flags[0] === '--decline') { console.log('Declined; nothing written.'); return 0; }
  if (list.length === 0) { console.log('Nothing written or run.'); return accept ? 1 : 0; }
  if (!accept) { console.log(`Proposed: ${list[0].command}. Nothing written or run yet.`); return 0; }

  const n = Number(accept[1] ?? 1);
  const chosen = list[n - 1];
  if (!chosen) { console.error(`No candidate ${n}; there are ${list.length}.`); return 2; }
  if (!save(root, confText, chosen.command, stage, givenBranch ?? found?.name)) return 1;
  return runCheck(root, chosen.command, repoArg);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
