#!/usr/bin/env node
// dispatch <role> <ticket>: starts a nakama in a labeled pane of a Herdr workspace.
// dispatch --check [<role>]: says whether staffing rows can start.
// Thin wrapper: dispatch-core.mjs decides, this file reads files and runs Herdr.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkoutScript, settingsProblem, verifiedMain } from './setup-crew.mjs';
import { parseConfig } from './guardrail-config.mjs';
import { resolveKit, rootOverride, overrideRoot, underTmp } from './kit-paths.mjs';
import { checkReviewer } from './land-decision.mjs';
import { visibilityFieldProblems } from './check-adapters.mjs';
import { parseStaffing, mergeMachineOverlay, rowsFor, toolSetFor, ROLES } from './staffing.mjs';
import { buildLine, parseLog, ticketMatcher, buildersOf, openCalls, openCallsFor, countStarts, chooseCall, doneLineProblem, signerOf, resultLine, startedLine, singleLine, newCallId, now } from './call-log.mjs';
import { refreshAfterWrite } from './crew-board.mjs';
import { appendLine } from './append-line.mjs';
import { CLAIMS_DIR, buildClaim, claimFileName } from './claims.mjs';
import { hostLabel } from './host-label.mjs';
import { relayName } from './relay-result.mjs';
import {
  USAGE, sessionSettings, sharedCheckout, probeCheckout, checkoutRefusal, cloneRetry, parseDispatchArgs, validateDispatchArgs, defaultName, selectRow, resolveWorkspace,
  paneInWorkspace, buildBrief, buildPrompt, reviewPromptLines, callLines, paneLabel, buildStartCommand, adapterDirFor, shellLine, checkRow, onPath,
  herdr, shellQuote, headlessShape, buildHeadlessCommand, judgeHeadlessRun, agentNameProblem, AGENT_DETECT_TIMEOUT_MS, AGENT_POLL_MS, WORK_TIMEOUT_MS, HERDR_CALL_TIMEOUT_MS, agentState, judgeStart, lastLines, readTabCreate, planTab, parseMinPane, readPaneSplit, featureCode, featureCodeClashes, whoFor, handles, agentCandidates, ticketNumber, decideCall, decidePaneCap, decidePaneClose, transcriptPath, paneEnv, calleeMark, paneCaller, missingCallerWarning, effortIgnored, effortEnv, effortUsed, checkDoctor,
  withMachine, parseMachineList, machineProblem, remoteStartProblems, decideCapacity, capacityLimit, gitPagerLine,
  cloneInputProblems, machineTarget, buildLocalClone, buildRemoteClone, remoteFreeCheck, cloneRecord,
  trustMachines, decideTrust, judgeTrustPane, cloneMadeThisRun, usageFromOutput, quotaReading, readingVerdict, fillStartValues, toolSetNames, claimWarning,
} from './dispatch-core.mjs';
import { findRelief, checkRelief, lookAt, paneOf, goFile, typedGo, firstPrompt, standbyText, answered, takeoverText } from './relieve.mjs';

const env = process.env;

function fail(text) {
  console.error(text);
  process.exit(1);
}

// DISPATCH_HERDR is honoured only inside the OS temp directory, so it can never redirect a
// real dispatch. The root override (NAKAMA_REPO_ROOT, or DISPATCH_REPO_ROOT) is honoured at any
// path for --check and --dry-run, which start nothing and write nothing; anything that starts
// a pane, runs headless or logs a result keeps the temp-directory guard.
function hook(name) {
  const v = env[name];
  if (!v) return null;
  if (!underTmp(v)) fail(`dispatch: ${name} is honoured only inside the OS temp directory.`);
  return fs.realpathSync(path.resolve(v));
}

const cleanEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GIT_')));
const args = parseDispatchArgs(process.argv.slice(2));
if (args.help) { console.log(USAGE); process.exit(); }
const argErrors = validateDispatchArgs(args);
if (argErrors.length > 0) fail(`dispatch: ${argErrors.join('\ndispatch: ')}\n${USAGE}`);

const marked = paneCaller(args, env);
if (marked.problem) fail(`dispatch: ${marked.problem}`);
Object.assign(args, marked);

let root = null;
const override = rootOverride(env, 'DISPATCH_REPO_ROOT');
if (override !== null) {
  try { root = overrideRoot(override); } catch (e) { fail(`dispatch: ${e.message}`); }
  if (!args.check && !args.dryRun && !underTmp(root)) fail(`dispatch: ${override.name} is honoured only inside the OS temp directory.`);
}
if (root === null) {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', env: cleanEnv });
  if (top.status !== 0) fail('dispatch: not inside a git repository.');
  root = top.stdout.trim();
}
const herdrBin = hook('DISPATCH_HERDR') ?? 'herdr';

// The call log lives in the git directory beside the saved briefs, so worktrees share
// it and git never sees it. Null when there is no git directory: logging is then
// skipped rather than failing a call.
const commonDir = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8', env: cleanEnv });
const gitDir = commonDir.status === 0 ? path.resolve(root, commonDir.stdout.trim()) : null;

// The coordinator can invoke this script from a different folder. Check the repository
// before any trust, logging or adapter operation, allowing linked worktrees of the same repo.
const coordinatorRoot = env.NAKAMA_COORDINATOR_ROOT;
if (coordinatorRoot !== undefined) {
  const expected = path.isAbsolute(coordinatorRoot) && checkoutOf(coordinatorRoot).gitDir;
  const current = override && checkoutOf(process.cwd()).gitDir;
  const refusal = 'dispatch: cannot verify the coordinator repository. Run dispatch from that repository or a linked worktree.';
  if (!expected || !gitDir || (override && !current)) fail(refusal);
  try {
    const common = fs.realpathSync(expected);
    if (fs.realpathSync(gitDir) !== common || (override && fs.realpathSync(current) !== common)) fail(refusal);
  } catch { fail(refusal); }
}

const trustFile = gitDir && path.join(gitDir, 'dispatch-trust.json');
const RECORD_WAIT_MS = 3000;

// Read again before sending keys: another pane may have recorded a no during launch.
function trustRecord() {
  if (!trustFile) return {};
  try {
    if (!fs.lstatSync(trustFile).isFile()) return {};
    return JSON.parse(fs.readFileSync(trustFile, 'utf8')) ?? {};
  } catch (error) { return error.code === 'ENOENT' ? { machines: [] } : {}; }
}

// Older dispatches wrote an empty list before asking. Only a marked decline settles that question.
function trustPending() {
  const { machines, declined } = trustRecord();
  return Array.isArray(machines) && machines.length === 0 && declined !== true;
}

function saveTrust(machines, { fromQuestion = false } = {}) {
  if (!trustFile) fail('dispatch: project trust needs a Git repository.');
  withRecordLock(trustFile, () => {
    // Never overwrite an answer given in another pane while readline was waiting.
    if (fromQuestion && !trustPending()) {
      console.error('dispatch: the trust record changed. Your reply was not saved.');
      return;
    }
    const record = machines.length ? { machines } : { machines, declined: true };
    const temp = trustFile + '.' + crypto.randomUUID();
    fs.writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, trustFile);
    console.log(machines.length ? `dispatch: project trust prompts enabled on ${machines.join(', ')}.`
      : 'dispatch: project permission withdrawn. Trust already saved by a harness stays until you remove it in its settings.');
  });
}

// Herdr knows which panes hold an agent, whatever its harness. Only a pane it lists and says holds no
// agent counts as the user's. It must be listed, because Herdr gives the same "agent_not_found" for a
// pane id it does not know, such as one left in an agent's environment. No answer from Herdr is a no.
function userPane() {
  const pane = env.HERDR_PANE_ID;
  if (!pane) return false;
  const ask = (a) => spawnSync(herdrBin, a, { encoding: 'utf8', env: cleanEnv, timeout: HERDR_CALL_TIMEOUT_MS });
  if (agentState(ask(herdr.agentGet({ target: pane }))) !== 'gone') return false;
  try { return JSON.parse(ask(herdr.paneList()).stdout).result.panes.some((p) => p.pane_id === pane); } catch { return false; }
}

const askUser = `Ask the user. Only they can turn this on: in a Herdr pane with no agent in it, in this repository, they run node ${shellQuote(process.argv[1])} --trust-machines with comma-separated machine labels (local for this machine).`;
if (args['trust-machines'] !== undefined) {
  const machines = trustMachines(args['trust-machines']);
  if (machines.length && !userPane()) fail(`dispatch: refused, and nothing was saved. ${askUser}`);
  saveTrust(machines);
  process.exit(0);
}

// A terminal in the user's own pane can collect consent before launch. Anywhere else, wait for
// success so a failed start adds no diagnostics, and save nothing: an agent may not pass the
// question on, so each later start prints it again until there is an answer.
// Herdr is asked at most once, and only while the question is still open.
let interactive;
const interactiveTrust = () => (interactive ??= Boolean(process.stdin.isTTY && process.stdout.isTTY
  && trustPending() && userPane()));
async function askTrust() {
  if (!trustPending()) return;
  const question = 'Without an answer, dispatch can answer checked trust dialogs in recorded ticket worktrees and fresh clones for non-coordinators. A fresh clone can also get a trust flag. A no stops both. May dispatch automatically answer checked folder trust dialogs for a helmsman and on later starts in recorded clones? Which machines do you approve? A harness may save trust for the entire repository, including the main checkout and linked worktrees.';
  if (!interactiveTrust()) {
    console.error(question);
    console.error(askUser);
    return;
  }
  const { createInterface } = await import('node:readline/promises');
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(question);
    const answer = await input.question('Enter comma-separated machine labels (local for this machine), or press Enter for no: ');
    const machines = !answer || /^(n|no)$/i.test(answer.trim()) ? [] : trustMachines(answer.trim());
    if (machines === null) console.error('dispatch: invalid machine labels. No answer saved.');
    else saveTrust(machines, { fromQuestion: true });
  } finally { input.close(); }
}

function mayAnswer(needsGrant) {
  const { machines, declined } = trustRecord();
  if (declined === true) return false;
  if (!needsGrant) return true;
  return Array.isArray(machines) && machines.every(m => typeof m === 'string' && trustMachines(m)?.length === 1)
    && machines.includes(machine ?? 'local') && machine !== 'local';
}

const callLogFile = gitDir === null ? null : path.join(gitDir, 'calls.jsonl');
// Starting, relieving and logging a helmsman each act on which helmsman is the newest, so one such call runs at a time.
// Each holds this lock until it ends; a relief and a result take it before they read the log. A dry run takes none.
const helmLock = gitDir === null ? null : path.join(gitDir, 'relief.lock');
function lockHelm() {
  if (helmLock === null || args.dryRun) return;
  try { fs.writeFileSync(helmLock, '', { flag: 'wx' }); } catch (e) {
    fail(e.code !== 'EEXIST' ? `dispatch: cannot write ${helmLock}: ${e.message}`
      : `dispatch: another call that starts, relieves or logs a helmsman is running (${helmLock}), so nothing was done. Look at the call log when it is over, before you run this again. A relief starts the successor and logs the old helmsman's line itself: do not start another, and do not log that one again. If no such call is running, one was killed: list the panes to see how far it got, remove the lock and finish that one first. A relief is finished by running it again; it says what to do.`);
  }
  process.on('exit', () => fs.rmSync(helmLock, { force: true }));
}

// The caller and their depth as given, defaulting to captain at depth 0. The log records
// these, not the call depth: the call is one deeper, except for the helmsman.
let callerDepth = args.depth === undefined ? 0 : Number(args.depth);
let callerTurns = args.turns === undefined ? null : Number(args.turns);
// The pane name: --name when given, else ticket-<NN> from the ticket. Every log line
// carries it, so a refusal can name the panes a ticket holds.
let name = defaultName({ name: args.name, ticket: args.ticket, role: args.role });

/** Append one line to the call log. A dry run writes nothing, so it logs nothing either. A line that
 * cannot be written stops the run here, so nothing after it says "logged" or closes a pane. */
function appendCallLine(entry) {
  if (callLogFile === null || args.dryRun) return;
  // buildLine writes the call fields only, so a result line's cost fields (null when unknown) and what a relief reads are put back on.
  const line = JSON.parse(buildLine(entry));
  for (const f of ['tokens', 'costUsd', 'quotaPct', 'cwd', 'row', 'relieves', 'work', 'signed', 'offered', 'given']) if (f in entry) line[f] = entry[f];
  try {
    fs.mkdirSync(path.dirname(callLogFile), { recursive: true });
    appendLine(callLogFile, JSON.stringify(line));
  } catch (e) {
    fail(`dispatch: could not write to the call log ${callLogFile}: ${e.message}${line.result ? `\n  not logged: ${line.result}` : ''}`);
  }
  refreshAfterWrite('dispatch', root, gitDir);
}

function isFolder(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
function configurationRoot() {
  if (args.logResult || (!gitDir && override && !fs.existsSync(path.join(root, '.git')))) return root;
  const verified = verifiedMain(root);
  if (verified) return verified;
  // A separate Git directory may record no main checkout. The default
  // destination is still knowable without loading any branch configuration.
  if (gitDir && args.clone && args.dryRun && !args.machine && !args.cwd && path.basename(gitDir) !== '.git') {
    console.error('dispatch: cannot verify the main checkout for settings. Showing only the default local clone folder.');
    console.log(JSON.stringify({ cwd: physicalPath(path.join(defaultClonesFolder(), name)) }));
    process.exit(0);
  }
  fail('dispatch: cannot verify the main checkout for settings. Nothing was started.');
}
const main = configurationRoot();
const confText = read(path.join(main, '.nakama.conf')) ?? '';
const config = parseConfig(confText);

// The one key a ticket file has: its path from the top of the worktree that holds it, however it was
// typed (absolute, "../<worktree>/...", "./...", or relative to the cwd) and from whichever folder
// dispatch runs. The top comes from git run in the file's own folder. When git cannot tell (a file
// outside any repo), the key is the path from `root`, as it always was.
function ticketKeyOf(file) {
  const real = fs.realpathSync(file);
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: path.dirname(real), encoding: 'utf8', env: cleanEnv });
  if (top.status === 0 && top.stdout.trim() !== '') return path.relative(fs.realpathSync(top.stdout.trim()), real);
  return path.relative(fs.realpathSync(root), real);
}

// The file a ticket argument names, tried against the cwd, then the repo root; null when none is a file.
function ticketFile(ticket) {
  for (const base of [process.cwd(), root]) {
    const f = path.resolve(base, ticket);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
  }
  return null;
}

// Where a ticket's file is: its key (see ticketKeyOf), or why it has none. Never fails: the start
// path fails later, in its own order, and --log-result falls back to the ticket as typed.
function locateTicket(ticket) {
  const direct = ticketFile(ticket);
  if (direct !== null) return { path: ticketKeyOf(direct) };
  const n = ticketNumber(ticket);
  if (n === null) return { error: `ticket "${ticket}" is neither a ticket number nor a file.` };
  const plans = path.join(root, config.plans_dir);
  const found = fs.existsSync(plans)
    ? fs.readdirSync(plans).flatMap((feature) => {
      const dir = path.join(plans, feature, 'issues');
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir)
        .filter((f) => f.endsWith('.md') && Number(ticketNumber(f)) === Number(n))
        .map((f) => path.join(config.plans_dir, feature, 'issues', f));
    })
    : [];
  if (found.length === 0) return { error: `no ticket ${n} under ${config.plans_dir}/*/issues/. Pass the ticket file path.` };
  if (found.length > 1) return { several: true, error: `ticket ${n} matches several files (${found.join(', ')}). Pass the ticket file path.` };
  return { path: found[0] };
}

// The kit's own files: installed under docs/agents/ and scripts/, or in the source tree under kit/.
let kit = null;
let kitError = null;
try { kit = resolveKit({ env: {}, gitTop: main }); } catch (e) { kitError = e; }

// The machine overlay lives in the git common directory, beside the saved briefs, and is never tracked.
// Without an overlay or --machine, every row is local.
const overlayFile = gitDir === null ? null : path.join(gitDir, 'machine-overlay.json');
function mergedStaffing(parsed) {
  if (overlayFile === null || !fs.existsSync(overlayFile)) return { staffing: parsed, errors: [] };
  let overlay;
  try { overlay = JSON.parse(fs.readFileSync(overlayFile, 'utf8')); } catch (e) { return { staffing: parsed, errors: [`machine overlay at ${overlayFile} is not valid JSON: ${e.message}`] }; }
  return mergeMachineOverlay(parsed, overlay, overlayFile);
}

// The machine this call's Herdr calls go to: null for a local row. Every spawn of Herdr goes through here.
let machine = null;
// This machine's saved Herdr list, read once. Declared here because --log-result reads it too.
let savedMachines;
const hv = (a) => withMachine(machine, a);
const spawnHerdr = (label, a, timeout) => spawnSync(herdrBin, withMachine(label, a), { encoding: 'utf8', env: cleanEnv, timeout });
/** One Herdr call on a machine (null: this one): its output, or null when it was refused or ran out of time. */
function herdrOn(label, a, timeout) {
  const res = spawnHerdr(label, a, timeout);
  return res.error || res.status !== 0 ? null : res.stdout;
}
/** Herdr's answer to a question as parsed JSON, a refusal with its error code included; null when there is none. */
function askHerdr(label, a) {
  const res = spawnHerdr(label, a);
  try { return JSON.parse(res.stdout || res.stderr); } catch { return null; }
}

// The machine the call's start recorded (`local` is this one), so a changed overlay never moves a running call.
// Older lines record none for a mapped row: those are found by the rows the call matches in today's overlay.
function machineOfCall(call) {
  if (call.machine === 'local') return { machine: null };
  if (call.machine) return { machine: call.machine };
  if (overlayFile === null || !fs.existsSync(overlayFile)) return { machine: null };
  try {
    const { staffing: merged } = mergedStaffing(parseStaffing(fs.readFileSync(kit.staffingFile, 'utf8')).staffing);
    const rows = Object.values(merged?.roles ?? {}).flat()
      .filter((r) => r.model === call.model && r.harness === call.harness && (call.provider == null || r.provider === call.provider) && (call.rung == null || r.rung === call.rung));
    const where = [...new Set(rows.map((r) => r.machine ?? null))];
    return where.length <= 1 ? { machine: where[0] ?? null } : { ambiguous: true };
  } catch { return { machine: null }; }
}

/** One word of a command to print: quoted only when a shell would read it as something else. */
const word = (w) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : shellQuote(w));

const transcripts = gitDir === null ? null : path.join(gitDir, 'transcripts');
// Save a pane's text as its agent's transcript. True only when there was text, `owns` still says that the agent
// holds the pane after the read, and the whole text is in place. An earlier transcript always stays as it was.
function saveText({ pane, agent }, label, owns) {
  const rel = transcriptPath(agent);
  const text = rel === null || transcripts === null ? null : herdrOn(label, herdr.paneRead({ pane }));
  if (text && text.trim() !== '' && owns()) {
    const file = path.join(transcripts, rel);
    const part = `${file}.${crypto.randomUUID()}.part`; // its own, so two saves at once never share one
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (fs.existsSync(file)) fs.copyFileSync(file, part); // for its permissions: a read-only one stops the write below
        fs.writeFileSync(part, text);
        placeUntaken(part, file);
      } finally { fs.rmSync(part, { force: true }); }
      return true;
    } catch { /* not saved */ }
  }
  console.log(`dispatch: could not save the text of pane ${pane}; kept it open.`);
  return false;
}

// Close the pane a finished call started. The result line is already written, so nothing here fails
// the result: a Herdr refusal prints one line and the exit stays 0. Never calls fail or runHerdr.
// True when the pane is closed or was already gone, so nothing uses its call's temp folder any more.
function closePane(call) {
  const where = machineOfCall(call);
  if (where.ambiguous) { console.log(`dispatch: kept pane ${call.pane}: rows with this call's model sit on different machines, so its machine is unknown; close it by hand.`); return false; }
  machine = where.machine;
  const ask = (agents) => decidePaneClose({ call, agents, ownPane: machine ? undefined : env.HERDR_PANE_ID, keepPane: args.keepPane, dryRun: args.dryRun });
  // Every case that needs no agent list is decided before any Herdr call.
  const early = ask(null);
  if (!early.needsAgents) { if (early.say !== null) console.log(early.say); return false; }
  let agents;
  const askNow = () => {
    agents = null;
    try { agents = JSON.parse(herdrOn(machine, herdr.agentList()))?.result?.agents ?? null; } catch { /* unreadable: ask decides */ }
    return ask(agents);
  };
  const decision = askNow();
  if (decision.action !== 'close') {
    if (decision.say !== null) console.log(decision.say);
    return Array.isArray(agents) && !agents.some((a) => a?.pane_id === call.pane);
  }
  if (transcripts !== null && fs.existsSync(transcripts) && !saveText(call, machine, () => askNow().action === 'close')) return false;
  if (herdrOn(machine, herdr.paneClose({ pane: decision.pane })) === null) {
    console.log(`dispatch: could not close pane ${decision.pane}; Herdr refused. The result is logged.`);
    return false;
  }
  console.log(`dispatch: closed pane ${decision.pane} (agent ${decision.agent}).`);
  return true;
}

// Gives the finished file `part` the name `file`. A taken name gets `.2`, `.3` and so on before the extension; no
// agent name holds a dot. A link, not a rename: it fails on a taken name, also one taken by a save at the same time.
function placeUntaken(part, file) {
  const { dir, name, ext } = path.parse(file);
  for (let n = 1; ; n += 1) {
    try {
      fs.linkSync(part, n === 1 ? file : path.join(dir, `${name}.${n}${ext}`));
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

// A review's temp folder is named after its call. The Git directory keeps its path, since the shell that
// logs the result can have another TMPDIR than the pane's machine had.
const tempFolderName = (id) => `nakama-review-${id}`;
const tempFolderRecord = (id) => path.join(gitDir, 'review-folders', id);

// Runs unchanged on the pane's machine. It removes only a real folder with this call's own name.
function removeTempFolderOnTarget(folder, name) {
  const fs = require('node:fs');
  if (require('node:path').basename(folder) !== name) throw new Error('not the folder of this call');
  const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory() || stat.uid !== process.getuid()) throw new Error('not a folder of this user');
  fs.rmSync(folder, { recursive: true });
}

// Remove a call's temp folder, or say that it stays. Never fails the caller: the call's own line comes first.
function dropTempFolder(id, unused) {
  if (gitDir === null || !/^[a-f0-9]{16}$/.test(id ?? '')) return;
  const record = tempFolderRecord(id);
  let folder;
  try { folder = fs.readFileSync(record, 'utf8'); } catch { return; }
  const by = 'Delete it once the pane is closed.';
  if (!unused) { console.log(`dispatch: kept the review's temp folder ${folder}: its pane may still use it. ${by}`); return; }
  const input = `(${removeTempFolderOnTarget})(${JSON.stringify(folder)}, ${JSON.stringify(tempFolderName(id))});`;
  let result;
  if (machine) {
    const target = machineTarget(machine, savedMachineList());
    result = target.error ? { error: new Error(target.error) } : targetShell(target.target, input);
  } else result = runOnTarget(input);
  if (result.error || result.status !== 0) {
    const why = result.error?.message ?? /^Error: (.+)$/m.exec(result.stderr)?.[1] ?? `exit ${result.status}`;
    console.log(`dispatch: could not remove the review's temp folder ${folder}: ${why}. ${by}`);
    return;
  }
  fs.rmSync(record, { force: true });
  console.log(`dispatch: removed the review's temp folder ${folder}.`);
}

// What the call cost, read the adapter's own way: its `usage` command prints one JSON object and
// the adapter's shape says which keys hold the numbers. No adapter, no usage command, a command that
// fails or times out, or output that does not parse: all three fields stay null and the result still logs.
function readUsage(call) {
  const none = { tokens: null, costUsd: null, quotaPct: null };
  const usage = call.harness && kit ? loadAdapter(call.harness)?.usage : null;
  if (!usage || typeof usage.command !== 'string') return none;
  return usageFromOutput(runUsage(usage, 15000), usage.shape);
}

function runUsage({ command, args = [] }, timeout, { killSignal = 'SIGTERM', directory = root, ignoreStderr = false } = {}) {
  try {
    const stdio = ignoreStderr ? ['ignore', 'pipe', 'ignore'] : ['ignore', 'pipe', 'pipe'];
    const res = spawnSync(command, args, { cwd: directory, encoding: 'utf8', env: cleanEnv, timeout, killSignal, stdio });
    return res.error || res.status !== 0 ? null : res.stdout;
  } catch { return null; } // unusable command or argument
}

function checkQuota(row, adapter, directory) {
  const { provider, harness } = row;
  const quota = adapter?.usage?.quota;
  if (!quota || !Object.hasOwn(quota, provider)) return null;
  const read = quota[provider];
  if (visibilityFieldProblems({ usage: { quota: { [provider]: read } } }).length) {
    return { verdict: 'cannot tell', line: `quota cannot tell: ${provider}` };
  }
  if (!directory) return { verdict: 'cannot tell', line: `quota cannot tell: ${provider}` };
  const output = runUsage(read, 5000, { killSignal: 'SIGKILL', directory, ignoreStderr: true });
  const reading = output === null ? null : quotaReading(output, read);
  const verdict = readingVerdict(reading);
  let line = `quota ${verdict}: ${provider}`;
  if (reading) {
    const amount = reading.left !== undefined ? `${reading.left * reading.divisor}% left` : `${reading.used}% used`;
    line += ` ${amount} (adapter ${harness})`;
  }
  return { verdict, line };
}

function printQuota(quota) {
  if (!quota) return;
  const prefix = quota.verdict === 'ok' ? 'dispatch:' : 'dispatch: warning:';
  console.error(`${prefix} ${quota.line}`);
}

if (args.logResult) {
  if (callLogFile === null) fail('dispatch: cannot find the git directory for the call log.');
  const [typed, callee, done] = args.positional;
  if (callee === 'helmsman') lockHelm(); // during a relief the newest open one is the standby, and this line is not about it
  const entries = fs.existsSync(callLogFile) ? parseLog(fs.readFileSync(callLogFile, 'utf8')) : [];
  // Starts are logged by the ticket's path, so the lookup is by path too: a number that names one
  // ticket file becomes that path. A ticket with no file is looked up, and logged, as typed.
  const where = locateTicket(typed);
  const ticket = where.path ?? typed;
  // The file an older line spelled another way (for example "../<worktree>/docs/..." from the main
  // checkout) is found by its path from the top of its own worktree. A logged path is tried against
  // the cwd, this root, the main checkout and every worktree; a path that is no longer a file there
  // is read as a path from the top of the worktree that holds it, so a file that is gone from a worktree
  // that is still there keeps its one key. A path under no worktree is never matched by its tail: two
  // different files can share one.
  const worktrees = () => {
    const wt = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8', env: cleanEnv });
    const out = [root, path.dirname(gitDir)];
    if (wt.status === 0) for (const l of wt.stdout.split('\n')) if (l.startsWith('worktree ')) out.push(l.slice(9));
    return out;
  };
  const roots = () => [...new Set([process.cwd(), ...worktrees()])];
  const keyOfLogged = (logged) => {
    for (const base of roots()) {
      const f = path.resolve(base, logged);
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return ticketKeyOf(f);
    }
    const tops = worktrees().map((t) => path.resolve(t));
    for (const base of roots()) {
      const f = path.resolve(base, logged);
      const top = tops.filter((t) => f.startsWith(`${t}${path.sep}`)).sort((a, b) => b.length - a.length)[0];
      if (top !== undefined) return path.relative(top, f);
    }
    return null;
  };
  // The call the done line names (see chooseCall). The result line carries the start's id, which is
  // what land reads. When it cannot tell which call is meant, nothing is written and no pane is closed.
  const signer = signerOf(done, ROLES);
  if (signer.role !== null && signer.role !== callee) {
    fail(`dispatch: the done line is signed by ${signer.role}, but the callee given is ${callee}. Nothing was logged.`);
  }
  const problem = doneLineProblem(callee, done);
  if (problem !== null) fail(`dispatch: ${problem}. Nothing was logged.`);
  const chosen = chooseCall(entries, { ticket, callee, caller: args.caller, signed: signer.name, named: args.name ?? null, keyOf: keyOfLogged });
  if (chosen.refusal) {
    // Confirm a reused or unfamiliar signature with the selected call’s own name.
    let wayOut = '';
    if (chosen.use) wayOut = `\nIf the line is from that call and not from a subagent, run:\n  ${['node', ...process.argv.slice(1), '--name', chosen.use].map(word).join(' ')}`;
    else if (chosen.use === null) wayOut = '\nThe open call recorded no name. If the line is from that reviewer and not from a subagent, log it without a name: "PASS <sha>" or "FAIL <sha>: <n>".';
    const list = chosen.open.map((e) => `\n  agent ${e.agent ?? 'not recorded'}, pane ${e.pane ?? 'not recorded'}, name ${e.name ?? 'not recorded'}, caller ${e.caller}`);
    fail(`dispatch: ${chosen.refusal}. Nothing was logged.${list.length > 0 ? ` Open ${callee} calls on ticket ${ticket}:${list.join('')}` : ''}${wayOut}`);
  }
  const open = chosen.call;
  // --model names the model of a call that has none recorded (a hand-logged call, or a start or
  // headless line written without one), and the provider is the one a staffing row with that model
  // gives. A start that already records a model keeps it. The land rule reads both.
  let givenProvider = null;
  if (args.model !== undefined) {
    try {
      const rows = Object.values(JSON.parse(fs.readFileSync(kit.staffingFile, 'utf8')).roles ?? {}).flat();
      givenProvider = rows.find((r) => r.model === args.model)?.provider ?? null;
    } catch { /* no readable staffing file: the provider stays unknown */ }
  }
  // A number that several plans share closes a call only when the log holds one of them; otherwise
  // nothing is written, since a line filed under the bare number would belong to no ticket.
  if (open === null && where.several) fail(`dispatch: ${where.error}`);
  if (open !== null) {
    const line = resultLine(open, done, undefined, readUsage(open));
    if (open.model == null && args.model !== undefined) {
      line.model = args.model;
      if (givenProvider !== null && open.provider == null) line.provider = givenProvider;
    }
    if (!args.dryRun) appendCallLine(line);
    console.log(`dispatch: ${args.dryRun ? 'would log' : 'logged'} the result of ${callee} on ticket ${ticket}.`);
    const closed = closePane(open);
    if (!args.dryRun) dropTempFolder(open.id, closed);
  } else {
    // No open start for this call: a harness subagent the caller logged itself. One line, closed as written.
    if (!args.dryRun) appendCallLine(singleLine({ caller: args.caller, callee, ticket, depth: callerDepth, turns: callerTurns, result: done, name, model: args.model ?? null, provider: givenProvider }));
    console.log(`dispatch: ${args.dryRun ? 'would log' : 'logged'} a ${args.caller ?? 'captain'} subagent call to ${callee} on ticket ${ticket}.`);
  }
  process.exit(0);
}

const staffingText = kit === null ? null : read(kit.staffingFile);
if (staffingText === null) {
  // An installed repo keeps the line it always printed. The resolver's account of both places
  // is added only when the tree looks like a kit source tree, where the old line is not the whole story.
  const sourceShaped = fs.existsSync(path.join(main, 'kit/scripts/dispatch.mjs'));
  if (root !== main) {
    const installed = path.join(main, 'docs/agents/staffing.json');
    const source = path.join(main, 'kit/docs/agents/staffing.json');
    const checked = kit?.staffingFile ?? (sourceShaped ? `${installed} or ${source}` : installed);
    fail(`dispatch: no staffing file at ${checked}.`);
  }
  fail(`dispatch: no staffing file at docs/agents/staffing.json.${sourceShaped && kitError ? ` ${kitError.message}` : ''}`);
}
const { staffing: parsedStaffing, errors: staffingErrors, warnings: staffingWarnings } = parseStaffing(staffingText, { pairingAdvice: false });
if (staffingErrors.length > 0) {
  fail(`dispatch: the staffing file has problems (run node ${word(path.join(kit.scripts, 'check-staffing.mjs'))} ${word(kit.staffingFile)}):\n  ${staffingErrors.join('\n  ')}`);
}
for (const w of staffingWarnings) console.error(`dispatch: warning: ${w}`);
const { staffing, machines: machineLimits, errors: overlayErrors } = mergedStaffing(parsedStaffing);
if (overlayErrors.length > 0) fail(`dispatch: the machine overlay has problems:\n  ${overlayErrors.join('\n  ')}`);

function loadAdapter(harness) {
  const text = read(path.join(kit.adaptersDir, harness, 'adapter.json'));
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return {}; }
}

function rowProblems(row, role, adapter = loadAdapter(row.harness)) {
  const command = adapter?.start?.command;
  const status = typeof command === 'string' && command ? onPath(command, env.PATH ?? '', fs) : 'missing';
  const hint = root === main ? path.relative(main, kit.adaptersDir) : kit.adaptersDir;
  const problems = checkRow(row, adapter, status !== 'missing', role, hint);
  const warning = status === 'hidden'
    ? `start command "${command}" is on PATH but its file cannot be read from this session. Run the check again outside the sandbox before changing the crew.`
    : null;
  return { adapter, problems, warning };
}

function runHerdr(a) {
  const start = a[0] === 'pane' && a[1] === 'run';
  for (let retries = 0; ; retries++) {
    const res = spawnSync(herdrBin, hv(a), { encoding: 'utf8', env: cleanEnv });
    if (res.error) failCall(`cannot run herdr: ${res.error.message}`);
    if (res.status === 0) return res.stdout;
    const why = (res.stderr || res.stdout).trim();
    // Herdr refuses the whole line before typing anything on this error.
    if (start && retries < 10) {
      let error;
      try { error = JSON.parse(why)?.error; } catch { /* fail below */ }
      if (error?.code === 'pane_send_failed' && typeof error.message === 'string' && error.message.includes('canonical mode')) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
        continue;
      }
    }
    failCall(`herdr ${a.slice(0, 2).join(' ')} failed (exit ${res.status}): ${why}`);
  }
}

// The last lines of a pane, as one block to print.
function paneText(pane) {
  const res = spawnSync(herdrBin, hv(herdr.paneRead({ pane, lines: 60 })), { encoding: 'utf8', env: cleanEnv, timeout: HERDR_CALL_TIMEOUT_MS });
  const lines = res.status === 0 ? lastLines(res.stdout) : '';
  return lines ? `dispatch: pane ${pane}'s last lines:\n${lines}` : `dispatch: pane ${pane} shows no text${res.status === 0 ? '' : ' that Herdr could read'}.`;
}

// Ask Herdr until the agent works, waits at a box or is gone, or the limit is reached.
function watchStart(pane) {
  const limit = Number(env.DISPATCH_WORK_WAIT_MS) > 0 ? Number(env.DISPATCH_WORK_WAIT_MS) : WORK_TIMEOUT_MS;
  const deadline = Date.now() + limit;
  let state;
  let since;
  let reads = 0;
  for (;;) {
    // A Herdr that hangs, as one over ssh can, must not outlast the limit by much.
    const res = spawnSync(herdrBin, hv(herdr.agentGet({ target: pane })), { encoding: 'utf8', env: cleanEnv, timeout: Math.max(HERDR_CALL_TIMEOUT_MS, deadline - Date.now()) });
    const at = Date.now();
    const seen = agentState(res);
    if (seen !== state) { state = seen; since = at; reads = 0; }
    reads += 1;
    const verdict = judgeStart({ state, reads, heldMs: at - since, expired: at >= deadline });
    if (verdict !== null) return { verdict, state, limit };
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, AGENT_POLL_MS);
  }
}

// Herdr renames only a pane that hosts a detected agent, and pane run returns before that.
// Ask until it reports one (bounded), then rename. Returns `{ agent }`, or `{ unseen }` with Herdr's answer when no
// agent showed up in time on a local pane that is still there: the harness may only be slow. Any other failure ends the call.
function nameAgent(pane, initial, count) {
  let agentName = initial;
  let seen = false;
  const limit = Number(env.DISPATCH_AGENT_WAIT_MS) > 0 ? Number(env.DISPATCH_AGENT_WAIT_MS) : AGENT_DETECT_TIMEOUT_MS;
  const deadline = Date.now() + limit;
  let res;
  for (;;) {
    res = spawnSync(herdrBin, hv(herdr.agentGet({ target: pane })), { encoding: 'utf8', env: cleanEnv });
    if (res.status === 0 || Date.now() >= deadline) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, AGENT_POLL_MS);
  }
  if (res.status === 0) {
    seen = true;
    for (agentName of agentCandidates(initial, count)) {
      res = spawnSync(herdrBin, hv(herdr.agentRename({ target: pane, name: agentName })), { encoding: 'utf8', env: cleanEnv });
      if (res.status === 0) return { agent: agentName };
      try {
        if (JSON.parse(res.stderr || res.stdout)?.error?.code !== 'agent_name_taken') break;
      } catch { break; }
    }
  }
  // Read before failCall: a failed remote start closes the pane.
  if (agentState(res) === 'gone') console.log(paneText(pane));
  const why = ((res.stderr || res.stdout || res.error?.message) ?? '').trim().replace(/\s+/g, ' ');
  // A remote start is all or nothing, so failCall closes its pane.
  if (!seen && !machine) {
    if (paneThere(pane)) return { unseen: why, limit };
    failCall(`pane ${pane} is gone, so agent name ${agentName} was not set: ${why}`);
  }
  failCall(`pane ${pane} is running but agent name ${agentName} was not set: ${why}`);
}

// Whether Herdr still lists the pane. A list it cannot give is not a gone pane.
function paneThere(pane) {
  const res = spawnSync(herdrBin, hv(herdr.paneList()), { encoding: 'utf8', env: cleanEnv, timeout: HERDR_CALL_TIMEOUT_MS });
  let panes = null;
  try { panes = JSON.parse(res.stdout)?.result?.panes; } catch { /* unreadable */ }
  return !Array.isArray(panes) || panes.some((p) => p?.pane_id === pane);
}

// --check on a mapped label: it is in this machine's saved Herdr list, enabled, and answers. One look per label.
const machineAnswers = new Map();
function savedMachineList() {
  if (savedMachines === undefined) {
    const res = spawnSync(herdrBin, herdr.machineList(), { encoding: 'utf8', env: cleanEnv });
    savedMachines = res.error || res.status !== 0 ? null : parseMachineList(res.stdout);
  }
  return savedMachines;
}
function machineCheck(label) {
  savedMachineList();
  if (!machineAnswers.has(label)) {
    let why = machineProblem(label, savedMachines);
    if (why === null) {
      const res = spawnSync(herdrBin, withMachine(label, herdr.paneList()), { encoding: 'utf8', env: cleanEnv });
      if (res.error || res.status !== 0) why = `machine "${label}" is saved but does not answer: ${((res.stderr || res.stdout || res.error?.message) ?? '').trim().replace(/\s+/g, ' ')}`;
    }
    machineAnswers.set(label, why);
  }
  const why = machineAnswers.get(label);
  return why === null ? [] : [why];
}

// What the user-rules checks have said. Declared before the first call to checkUserRules.
const printedRules = new Set();
// Local folder affirmatively checked by checkUserRules for the current row.
let checkedQuotaDir = null;

// True once this start's tool set has its own permission profile, named below.
let ownProfile = false;
if (args.check) {
  // A running navigator may use a harness outside the staffing list.
  if (args.role === 'navigator' && args.harness && args.model === undefined &&
      !rowsFor(staffing, args.role).some(row => row.harness === args.harness)) {
    console.log(`warn no navigator row matches harness ${args.harness}. Settings were not checked.`);
    process.exit(0);
  }
  const roles = args.role ? [args.role] : ROLES;
  let bad = 0;
  for (const role of roles) {
    const picked = args.row || args.model || args.harness
      ? [selectRow(staffing, role, args)]
      : rowsFor(staffing, role).map((row, index) => ({ row, index }));
    for (const p of picked) {
      if (p.error) { console.log(`FAIL ${role}: ${p.error}`); bad += 1; continue; }
      const { adapter, problems, warning } = rowProblems(p.row, role);
      checkedQuotaDir = null;
      if (adapter?.userRules) {
        const problem = await checkUserRules(adapter, role, p.row);
        if (problem) problems.push(problem);
      }
      if (p.row.machine) problems.push(...machineCheck(p.row.machine));
      const quota = problems.length ? null : checkQuota(p.row, adapter, p.row.machine ? null : checkedQuotaDir);
      const id = `${role} row ${p.index + 1} (${p.row.harness} ${p.row.model})`;
      if (problems.length === 0) {
        console.log(`ok   ${id}`);
        if (!quota || quota.verdict === 'cannot tell') console.log('     login and usage not checked: ok means the adapter loads and the start command is on PATH, not that the harness is logged in or its provider has usage left');
      }
      else { bad += 1; console.log(`FAIL ${id}: ${problems.join('; ')}`); }
      if (quota) console.log(`     ${quota.line}`);
      if (warning) console.log(`warn ${id}: ${warning}`);
      const issue = await settingsProblem(kit, adapter, root);
      if (issue) console.log(`warn ${id}: ${issue}`);
      const ignored = problems.length ? null : effortIgnored(adapter, p.row, role);
      if (ignored) console.log(`note ${id}: ${ignored}`);
      if (p.row.note) console.log(`note ${id}: ${p.row.note}`);
      if (p.row.warn) console.log(`warn ${id}: ${p.row.warn}`);
    }
  }
  process.exit(bad === 0 ? 0 : 1);
}

// Reject a bad override before even a refused call can write a log line.
if (args.machine !== undefined) {
  const list = savedMachineList();
  const problem = machineProblem(args.machine, list);
  if (problem) fail(`dispatch: ${problem}`);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(args.machine)) {
    fail(`dispatch: --machine needs a plain label (saved: ${list.map(m => m.label).join(', ')})`);
  }
}

// The ticket every line of this call is logged under: its path, or as typed when it has no file
// (that start fails below, in its own order). One id for the call: the pane's environment, the
// open line, the started mark and a failure all carry it.
const located = locateTicket(args.ticket);
const ticketRef = located.path ?? args.ticket;
const callId = newCallId();
const host = hostLabel({ confText, hostname: os.hostname() });

// --relieve: this start replaces a helmsman. The successor starts on standby, and handOver() below stops the old
// one. Until then nothing of the old one changes. `end` is what a failed call says last about it.
let relief = null;
if (args.relieve !== undefined && !args.dryRun) {
  if (gitDir === null) fail('dispatch: relieve: cannot find the git directory for the call log.');
  lockHelm();
}
const logged = callLogFile !== null && fs.existsSync(callLogFile) ? parseLog(fs.readFileSync(callLogFile, 'utf8')) : [];
if (args.relieve !== undefined) {
  try {
    relief = findRelief({
      entries: logged, same: ticketMatcher(logged, ticketRef), caller: args.caller ?? 'captain', agent: args.relieve, handoff: args.handoff,
      ownPane: env.HERDR_PANE_ID, here: { root, gitDir }, checkoutOf,
    });
  } catch (e) { fail(`dispatch: relieve: ${e.message}`); }
  relief.end = 'the old helmsman was not touched. Fix the cause and run the same command again.';
  process.on('exit', (code) => {
    if (code === 0 || relief.end === null) return;
    console.error(`dispatch: relieve: ${relief.end}${relief.made ? ` The successor ${relief.made.agent} is left open: ${paneOf(relief.made)}. Read it to see why.` : ''}`);
  });
  // The successor takes from the old one whatever this call leaves out. Workspace and folder belong to one machine.
  const { old } = relief;
  if (args.row === undefined && args.model === undefined && args.harness === undefined) {
    const row = rowsFor(staffing, 'helmsman')[old.row - 1];
    if (row?.model === old.model && row.harness === old.harness) args.row = String(old.row);
    else { args.model = old.model; args.harness = old.harness; }
  }
  if (args.machine === undefined || args.machine === old.placed) {
    args.workspace ??= old.pane.split(':')[0];
    args.cwd ??= old.cwd;
  }
  if (args.depth === undefined) { args.depth = String(old.depth); callerDepth = old.depth; }
  if (args.turns === undefined && old.turns !== null) { args.turns = String(old.turns); callerTurns = old.turns; }
  name = old.name ?? name;
}

// Only a linked worktree identifies a build. Main checkouts, detached heads
// and fresh clones keep the per-ticket fallback in buildersOf.
function mappedBranches(label, dir) {
  const list = savedMachineList();
  const target = machineTarget(label, list);
  if (!machineProblem(label, list) && !target.error) {
    const command = `git -C ${shellQuote(dir)} rev-parse --git-dir --git-common-dir --abbrev-ref HEAD`;
    const read = spawnSync('ssh', ['-o', 'BatchMode=yes', '--', target.target, command],
      { encoding: 'utf8', env: cleanEnv });
    if (read.status === 0) {
      const [git, common, branch, extra] = read.stdout.trimEnd().split('\n');
      if (git && common && branch && extra === undefined) {
        const linked = path.posix.resolve(dir, git) !== path.posix.resolve(dir, common);
        const reviewBranch = branch === 'HEAD' ? null : branch;
        return { reviewBranch, callBranch: linked ? reviewBranch : null };
      }
    }
  }
  console.error('dispatch: warning: could not read the target branch over ssh. Recording no branch.');
  return { reviewBranch: null, callBranch: null };
}

/** What Git prints in `dir`, less the last newline and no more, since a folder's name may end in a space; null when it fails. */
function gitSays(dir, ...a) {
  const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', env: cleanEnv });
  return r.status === 0 ? r.stdout.replace(/\n$/, '') : null;
}
function git1(dir, ...a) { return gitSays(dir, ...a)?.trim() ?? null; }
/** The checkout a folder here is in. A relative Git directory counts from where Git was asked, so it is asked in the root. */
function checkoutOf(dir) {
  const top = gitSays(dir, 'rev-parse', '--show-toplevel');
  const common = top && gitSays(top, 'rev-parse', '--git-common-dir');
  return common ? { root: top, gitDir: path.resolve(top, common) } : { root: null };
}
function remoteFree(folder, label) {
  const options = { encoding: 'utf8', env: cleanEnv };
  if (!label) return spawnSync('sh', ['-c', remoteFreeCheck(path.resolve(root, folder ?? '.'))], options).status === 0;
  if (args.dryRun || !path.posix.isAbsolute(folder ?? '')) return false;
  const target = machineTarget(label, savedMachineList());
  if (target.error || machineProblem(label, savedMachineList())) return false;
  const check = spawnSync('ssh', ['-o', 'BatchMode=yes', '--', target.target, remoteFreeCheck(folder)], options);
  return check.status === 0 && check.stdout.trim() === '';
}
function checkedOutBranch(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const gd = git1(dir, 'rev-parse', '--git-dir');
  const cd = git1(dir, 'rev-parse', '--git-common-dir');
  if (gd === null || cd === null || path.resolve(dir, gd) === path.resolve(dir, cd)) return null;
  const name = git1(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
  return name && name !== 'HEAD' ? name : null;
}

const picked = selectRow(staffing, args.role, args);
// The relieved helmsman's place wins over the overlay.
if (relief && !picked.error) picked.row = { ...picked.row, machine: relief.old.placed };
const selectedAdapter = picked.error ? null : loadAdapter(picked.row.harness);
const headless = !picked.error && headlessShape(selectedAdapter, args.role, picked.row) !== null;
if (headless && relief) fail('dispatch: a headless row cannot take over from a helmsman. Pass --row.');
if (headless && args.machine !== undefined) fail('dispatch: --machine cannot start a headless row.');
const callerWarning = missingCallerWarning({ args, env, logged, roles: ROLES });
if (callerWarning) console.error(callerWarning);
const toolSet = toolSetFor(args.role);
const reviewClone = args.clone && toolSet === 'review';
// A local build's retry names a folder no earlier clone can hold. --cwd skips the check that refuses a folder inside
// this repo, so that check runs here. The script path is from the caller's folder, where the line is pasted.
const retry = () => {
  const local = gitDir && toolSet !== 'review' && !(args.machine ?? picked.row.machine);
  const folder = local && physicalPath(path.join(defaultClonesFolder(), `${name}-${callId}`));
  return cloneRetry(path.relative(process.cwd(), path.join(kit.scripts, 'dispatch.mjs')), args, toolSet === 'review',
    folder && !insideThisRepo(folder) && folder);
};
let reviewBranch = null;
if (reviewClone) {
  const same = ticketMatcher(logged, ticketRef);
  reviewBranch = args.branch ?? logged.findLast(e => e.callee === 'shipwright' && same(e.ticket) && /^DONE\b/.test(e.result))?.branch;
  if (cloneInputProblems({ folder: '/x', base: reviewBranch }).length ||
      git1(root, 'show-ref', '--verify', '--hash', `refs/heads/${reviewBranch}`) === null) {
    fail(`dispatch: a review clone needs a local build branch. Run ${retry()}`);
  }
}

// Refuse before even the checkout write probe or a refused call log entry.
if (selectedAdapter?.cloneLimits && !args.clone) {
  const label = args.machine ?? picked.row.machine;
  if (toolSet === 'build') fail(`dispatch: ${picked.row.harness} builds require a fresh clone. Run ${retry()}`);
  if (toolSet === 'review' && !remoteFree(args.cwd, label)) {
    fail(`dispatch: ${picked.row.harness} review requires a verified Git folder with no remote. Run ${retry()}`);
  }
}

// A user-rules module can ask for its refusal to precede even the temporary checkout write.
const rulesFirst = selectedAdapter?.userRules
  ? Boolean((await loadUserRules(selectedAdapter.harness).catch(() => null))?.beforeCheckout)
  : false;
if (!args.dryRun && !rulesFirst) checkCheckout();

function checkCheckout() {
  try {
    probeCheckout(fs, sharedCheckout(root, gitDir));
  } catch {
    fail(`dispatch: ${checkoutRefusal(process.cwd(), process.argv[1], process.argv.slice(2))}`);
  }
  if (args.role === 'helmsman' && !relief) lockHelm(); // not sooner: some user rules refuse before anything is written
}

// Start a nakama. Refuse first, before touching anything, any call the table, depth cap or floor forbids.
const decision = decideCall({
  staffing, caller: args.caller, callee: args.role,
  depth: args.depth === undefined ? 0 : Number(args.depth), turns: args.turns,
  floor: args.floor === undefined ? undefined : Number(args.floor),
});

// A refused call is a line too: it says it was refused and why.
if (!decision.ok) {
  appendCallLine({ id: newCallId(), time: now(), caller: decision.caller, callee: args.role, ticket: ticketRef, depth: callerDepth, turns: callerTurns, name, result: `refused: ${decision.problems.join('; ')}` });
  fail(`dispatch: refused: ${decision.problems.join('\ndispatch: refused: ')}`);
}

// The pane cap: at most MAX_PANES open panes on one ticket, a net under a runaway loop. Read the log and refuse
// before any herdr command runs; the refusal is a refused line too.
// A headless run opens no pane, so it never counts toward the cap and is never refused by it.
const cap = headless ? { ok: true } : decidePaneCap({ open: openCallsFor(logged, ticketRef) });
if (!cap.ok) {
  appendCallLine({ id: newCallId(), time: now(), caller: decision.caller, callee: args.role, ticket: ticketRef, depth: callerDepth, turns: callerTurns, name, result: `refused: ${cap.problems.join(' ')}` });
  fail(`dispatch: refused: ${cap.problems.join('\ndispatch: refused: ')}`);
}

/** Is a successor's go file there? null when its machine does not say. */
function hasGo({ placed, work }) {
  if (placed === null) return fs.statSync(goFile(work), { throwIfNoEntry: false })?.isFile() ?? false;
  const { target } = machineTarget(placed, savedMachineList());
  if (!target) return null;
  const res = spawnSync('ssh', ['-o', 'BatchMode=yes', '--', target, `if test -f ${shellQuote(goFile(work))}; then echo go-there; else echo go-missing; fi`], { encoding: 'utf8', env: cleanEnv });
  return res.status !== 0 ? null : { 'go-there': true, 'go-missing': false }[res.stdout.trim().split('\n').at(-1)] ?? null;
}

// Only an allowed call asks Herdr and the old helmsman's machine, and a dry run never does.
if (relief && !args.dryRun) {
  const caller = args.caller ?? 'captain';
  const logCommand = (line) => ['node', process.argv[1], '--log-result', args.ticket, 'helmsman', line, '--caller', caller, '--name', relief.old.agent, '--keep-pane'].map(word).join(' ');
  try { Object.assign(relief, checkRelief({ ...relief, handoff: args.handoff, ask: askHerdr, read: herdrOn, hasGo, logCommand })); } catch (e) {
    relief.end = null; // the refusal says what to do
    fail(`dispatch: relieve: ${e.message}`);
  }
}

// An allowed call that could not start is a line too: it says it failed and why. Once the open
// line is written, the failure closes that same call instead of writing a second one.
let opened = null;
let made = null;
// Whether a harness may be running with this start's temp folder.
let folderInUse = false;
function failCall(reason) {
  // A remote start is all or nothing: a failure at any point after the pane was made, the agent
  // naming step included, closes it on the target through the same prefix. A local start keeps its pane.
  if (machine && made !== null) {
    const mine = made;
    made = null;
    // Only the pane, never its tab: someone may have added another pane there. Herdr closes a tab with its last pane.
    if (herdrOn(machine, herdr.paneClose({ pane: mine }), HERDR_CALL_TIMEOUT_MS) === null) console.error(`dispatch: could not close pane ${mine} on machine ${machine}; ${relief ? 'left it open' : 'close it by hand'}.`);
    else {
      folderInUse = false;
      if (relief) relief.made = null;
      console.log(`dispatch: closed pane ${mine} on machine ${machine}.`);
    }
  }
  if (!args.dryRun) dropTempFolder(callId, !folderInUse);
  if (opened !== null) appendCallLine({ ...opened, time: now(), result: `failed: ${reason}` });
  else appendCallLine({ id: callId, time: now(), caller: decision.caller, callee: args.role, ticket: ticketRef, depth: callerDepth, turns: callerTurns, name, result: `failed: ${reason}` });
  fail(`dispatch: ${reason}`);
}

const cardPath = path.relative(main, path.join(kit.rolesDir, `${args.role}.md`));
if (picked.error) failCall(picked.error);

machine = headless ? null : args.machine ?? picked.row.machine ?? null;
// A mapped row and a --machine call both run on another machine.
const mappedRow = Boolean(machine);
const newWorktree = args.worktree !== undefined;
if (newWorktree && (!args.cwd || !args.worktree || args.clone || mappedRow || headless || !gitDir)) {
  failCall('--worktree BRANCH requires a local pane, --cwd DIR and a git repository, without --clone.');
}
const { adapter, problems, warning } = rowProblems(picked.row, args.role, selectedAdapter);
if (warning) console.error(`dispatch: warning: ${warning}`);
if (problems.length > 0) failCall(`row cannot start: ${problems.join('; ')}`);
const toolSetWarning = adapter.toolSetWarnings?.[toolSetFor(args.role, picked.row)];
if (toolSetWarning) console.error(`dispatch: warning: ${toolSetWarning}`);
const noClaimPath = claimWarning(adapter, picked.row, args.role);
if (noClaimPath) console.error(`dispatch: warning: ${noClaimPath}`);
const ignoredEffort = effortIgnored(adapter, picked.row, args.role);
if (ignoredEffort) console.error(`dispatch: note: ${ignoredEffort}.`);

// A headless run has no pane, so it needs no workspace. On a remote start the workspace comes only from
// --workspace and the folder must be absolute: this machine's ids and paths mean nothing on the target.
if (machine) {
  const remoteProblems = remoteStartProblems({ workspace: args.workspace, cwd: args.cwd });
  if (remoteProblems.length > 0) failCall(remoteProblems.join(' '));
  if (env.HERDR_WORKSPACE_ID || env.HERDR_PANE_ID) console.error('dispatch: note: local HERDR_* ids are ignored for a remote start; the workspace is --workspace.');
}
// A dry run never contacts the target. The reviewer check still uses local branches.
let cwd = machine ? args.cwd : path.resolve(root, args.cwd ?? '.');
if (relief && !machine && !isFolder(cwd)) failCall(`no folder ${cwd} for the successor. Pass --cwd.`);
// Herdr is handed the folder as it is and may open another one for a bad path. --worktree and --clone make theirs.
if (!machine && !args.clone && !newWorktree && !isFolder(cwd)) {
  failCall(`--cwd ${cwd} is not a folder. Pass one that exists, or add --clone or --worktree <new-branch> to make it. Nothing was started.`);
}
let callBranch = reviewBranch;
if (!args.clone) {
  if (newWorktree) callBranch = args.worktree;
  else if (!machine) callBranch = checkedOutBranch(cwd);
  else if (!args.dryRun) ({ callBranch, reviewBranch } = mappedBranches(machine, cwd));
}
// Two builders in the main checkout would share one folder, on main. Git is asked from the folder itself, so a
// subfolder counts; which branch is checked out does not. A folder on another machine cannot be seen from here.
if (args.role === 'shipwright' && !machine && !args.clone && !newWorktree && gitDir) {
  const own = git1(cwd, 'rev-parse', '--absolute-git-dir');
  if (own && fs.realpathSync(own) === fs.realpathSync(gitDir)) {
    const reason = needsWorktree();
    if (!args.dryRun) failCall(reason);
    console.error(`dispatch: warning: ${reason}`);
  }
}
if (args.role === 'swordsman') {
  const builders = buildersOf(logged, ticketRef, callBranch);
  const check = checkReviewer({ builders, reviewers: rowsFor(staffing, 'swordsman'),
    model: picked.row.model, provider: picked.row.provider, ticket: ticketNumber(args.ticket) });
  if (check.verdict === 'warn') console.error(`dispatch: warning: ${check.warning}`);
  if (check.note) console.error(`dispatch: ${check.note}`);
}
const ws = headless ? null : resolveWorkspace({ flag: args.workspace, env: machine || relief ? {} : env });
if (ws?.error) failCall(ws.error);

if (located.error) failCall(located.error);
const ticketPath = located.path;

// Refuse before creating the brief, clone, profile or call-log entry. A dry run
// only previews the start line and never contacts a mapped machine.
// The profile name is new and random for each start: a harness can merge a table of the same name from a config
// file into the start line's, so a name that could be known beforehand could be widened.
const setHolds = (token) => toolSetNames(adapter, args.role, picked.row, token);
// The paths of this start, for buildStartCommand: they go in last, all at once.
const startValues = {};
const usesTempFolder = !headless && toolSet === 'review' && setHolds('{tempFolder}');
const usesClaimFolder = !headless && setHolds('{claimFolder}');
ownProfile = setHolds('{permissionProfile}');
// The name goes in now: the user-rules check reads it from the arguments.
if (ownProfile) {
  const set = toolSetFor(args.role, picked.row);
  const entry = adapter.toolSets[set];
  const filled = fillStartValues(entry?.args ?? entry, { permissionProfile: `nakama-${toolSet}-${args.dryRun ? '<random>' : crypto.randomUUID().replaceAll('-', '')}` });
  adapter.toolSets[set] = entry?.args ? { ...entry, args: filled } : filled;
}
if (args.dryRun && !machine && !args.clone && !newWorktree) await warnProjectSettings();
if (adapter.userRules && !args.dryRun) {
  const problem = await checkUserRules(adapter, args.role, picked.row, cwd);
  if (problem) fail('dispatch: ' + problem);
  if (rulesFirst) checkCheckout();
}

// Read only now: the user rules above may have replaced the tool set, and the log records what the start line asks for.
const effort = effortUsed(adapter, picked.row, args.role);
if (args.role === 'doctor') {
  // Every finished build of the ticket, on any branch. One at a time: buildersOf merges builds that differ only in effort.
  const builders = logged.filter((e) => buildersOf([e], ticketRef).length > 0);
  const check = checkDoctor({ row: picked.row, effort, levels: adapter.effort?.levels, builders });
  if (check.warning) console.error(`dispatch: warning: ${check.warning}`);
  if (check.note) console.error(`dispatch: note: ${check.note}`);
}

// Load shipped code beside dispatch, even when the staffing root is overridden.
function loadUserRules(harness) {
  if (!/^[a-z][a-z0-9-]*$/.test(harness)) return Promise.reject(new Error('invalid userRules harness'));
  const adapters = fs.existsSync(new URL('./adapters/', import.meta.url)) ? './adapters' : '../adapters';
  return import(`${adapters}/${harness}/user-rules.mjs`);
}

// The files a module wants from a checkout that does not exist yet on the target, read from the tree
// dispatch is about to check out, so a bundle is covered too. Base64 by path, '' for a file not in it.
function newCheckoutFiles(files) {
  const ref = args.clone ? 'refs/heads/' + (reviewBranch ?? config.main_branch) : 'HEAD';
  const git = argv => spawnSync('git', argv, { cwd: root, env: cleanEnv });
  const found = {};
  for (const file of files) {
    const error = `cannot read ${file} for the new checkout`;
    const entry = git(['ls-tree', ref, '--', file]);
    if (entry.status !== 0) return { error };
    found[file] = '';
    if (!entry.stdout.length) continue;
    const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry.stdout.toString());
    if (!blob) return { error };
    const content = git(['cat-file', 'blob', blob[1]]);
    if (content.status !== 0) return { error };
    found[file] = content.stdout.toString('base64');
  }
  return { found };
}

// `made`: the second read, of a checkout this start has now made.
async function checkUserRules(adapter, role, row, project = root, made = false) {
  const { harness, acceptLosses = [] } = row;
  if (!/^[a-z][a-z0-9-]*$/.test(harness) || harness !== adapter.harness) return 'invalid userRules harness';
  const rules = await loadUserRules(harness);
  const set = toolSetFor(role, row);
  const newCheckout = !args.check && (args.clone || args.worktree);
  // Before the checkout exists, only the requested tree files are available.
  const readsMade = Boolean(newCheckout && rules.readsNewCheckout?.(set));
  if (made && !readsMade) return;
  if (readsMade && !made) project = null;
  let checkout = null;
  const wanted = typeof rules.checkoutFiles === 'function' ? rules.checkoutFiles(set) : rules.checkoutFiles;
  if (wanted && newCheckout && !made) {
    const { found, error } = newCheckoutFiles(wanted);
    if (error) return error;
    checkout = found;
  }
  // A headless set is an object around its argument list: the module reads and replaces only the list.
  const entry = adapter.toolSets?.[set];
  // A set with its own permission profile is checked as a review is: the user's file must not replace or widen it.
  const checkedAs = ownProfile || toolSetNames(adapter, role, row, '{permissionProfile}') ? 'review' : set;
  const input = await rules.probe(checkedAs, { args: entry?.args ?? entry, project, checkout });
  if (input === null) return;
  // Over ssh a login shell may print around the reply, so the reply stands between two marks.
  const mark = newCallId();
  const [open, close] = [`<${mark}:`, `:${mark}>`];
  const write = (text) => `process.stdout.write(${JSON.stringify(text)});`;
  const result = runOnTarget(machine ? `${write(open)}\n${input}\n;${write(close)}` : input);
  let report;
  if (result.status === 0) {
    try { report = JSON.parse(machine ? markedReply(result.stdout, open, close) : result.stdout); } catch { /* refuse below */ }
  }
  if (report?.error) return report.error;
  if (!report?.file || !Array.isArray(report.rules) || !report.rules.every(r => typeof r === 'string' && r)) {
    return `cannot check ${harness} user rules on ${machine ?? 'this machine'}`;
  }
  // The second read sees the user's file again: say each thing once.
  const say = (line) => { if (!printedRules.has(line)) { printedRules.add(line); console.error(line); } };
  for (const rule of report.rules) {
    const accepted = acceptLosses.includes(rule);
    say(`dispatch: ${report.file}: ${accepted ? 'accepted loss' : 'would lose'} ${rule}`);
  }
  if (report.reason) say(`dispatch: ${report.reason}`);
  if (report.args && !args.check) {
    if (!Array.isArray(report.args) || !report.args.every(a => typeof a === 'string' && a)) {
      return `cannot check ${harness} user rules on ${machine ?? 'this machine'}`;
    }
    // Both probes need the installed arguments. Only the final answer sets the launch arguments.
    if (!readsMade || made) adapter.toolSets[set] = entry?.args ? { ...entry, args: report.args } : report.args;
  }
  if (report.rules.some(rule => !acceptLosses.includes(rule))) {
    return 'refused. Choose another row or name each loss in this row’s acceptLosses.';
  }
  if (!machine && !readsMade && project !== null) checkedQuotaDir = project;
}

// Read the launch checkout, never its code. Only the dispatching kit supplies
// the template and merge logic. A mapped dry run never contacts the target.
async function warnProjectSettings() {
  if (!adapter.settings || kit.layout !== 'installed') return;
  const folder = machine ? cwd : gitSays(cwd, 'rev-parse', '--show-toplevel') || cwd;
  const issue = await settingsProblem(kit, adapter, folder, machine ? readMapped : undefined);
  if (issue) console.error(`dispatch: warning: ${folder}${machine ? ' on ' + machine : ''}: ${issue}`);

  function readMapped() {
    const open = `<${callId}:`;
    const close = `:${callId}>`;
    const result = runSsh(`${checkoutScript(cwd)}
      file="$top"/${shellQuote(adapter.settings.target)}
      printf %s ${shellQuote(open)}
      if test -f "$file"; then base64 < "$file" || exit 1
      elif test -e "$file"; then exit 1
      fi
      printf %s ${shellQuote(close)}`);
    if (result.status !== 0 || !result.stdout.includes(open) || !result.stdout.includes(close)) throw new Error();
    return Buffer.from(markedReply(result.stdout, open, close), 'base64');
  }
}

// The second read: a module that opts in with `readsNewCheckout` reads the checkout this start made, from its own
// files, before any harness starts in it. What Git will put on disk is not guessed from the tree.
async function checkMadeCheckout() {
  await warnProjectSettings();
  if (!adapter.userRules || !(args.clone || newWorktree)) return;
  const problem = await checkUserRules(adapter, args.role, picked.row, cwd, true);
  if (!problem) return;
  const where = machine ? ` on machine ${machine}` : '';
  failCall(`${problem} Nothing was started. ${newWorktree
    ? `The new worktree ${cwd} and its branch ${args.worktree} are left behind. To retry, fix it there, then retry with --cwd ${shellQuote(cwd)} and without --worktree.`
    : `The new clone ${cwd}${where} is left behind. To retry, fix the branch, then pass another --cwd.`}`);
}

// Session settings cover only the pane repository's briefs directory, which exists only after cloning.
const sessionBrief = !headless && adapter.sessionSettings && toolSet !== 'coordinate';
// These starts read a copy named after the call id, made just before the pane opens.
const copyBrief = sessionBrief || machine;
// Keep per-call source names for mapped clones made without session settings.
const sharedSource = sessionBrief || (machine && !args.clone);
// A dry run makes no call, so its preview shows where the id goes.
const fileId = args.dryRun ? '<call id>' : callId;
let briefPath, defaultBrief;
if (args.brief) {
  briefPath = path.resolve(root, args.brief);
  if (!fs.existsSync(briefPath)) failCall(`brief file ${args.brief} does not exist.`);
} else if (!relief) {
  if (gitDir === null) failCall('cannot find the git directory to save the brief in. Pass --brief <file>.');
  const dir = path.join(gitDir, 'briefs');
  briefPath = path.join(dir, sharedSource ? `${name}-${args.role}.md` : `${name}-${fileId}-${args.role}.md`);
  let branch, base;
  if (args.role === 'swordsman') {
    // A primary checkout also names a review branch, even though it has no call-log branch.
    branch = machine || args.clone ? reviewBranch : git1(cwd, 'branch', '--show-current');
    if (!branch || branch === config.main_branch) {
      const reason = branch
        ? `The target is on the main branch ${branch}, so the review diff would be empty. Pass --cwd <worktree> or --brief <file>.`
        : 'cannot determine the review branch. Pass --brief <file> with the branch, base and axes.';
      if (!args.dryRun) failCall(reason);
      console.error(`dispatch: warning: ${reason}`);
    } else {
      // A review clone does not exist yet, so read its merge base from this repo's branch.
      const sha = machine && !args.clone ? null : git1(args.clone ? root : cwd, 'merge-base', args.clone ? `refs/heads/${branch}` : 'HEAD', `refs/heads/${config.main_branch}`);
      base = `merge base with ${config.main_branch}${sha ? ` (${sha})` : ''}`;
    }
  }
  defaultBrief = buildBrief({ role: args.role, ticketPath, branch, base, caller: decision.caller, callDepth: decision.depth, turns: args.turns, card: cardPath });
  if (!args.dryRun) {
    fs.mkdirSync(dir, { recursive: true });
    // A file already under that name may be hand-written, so it stays: the copy is made from memory.
    try { fs.writeFileSync(briefPath, defaultBrief, { flag: 'wx' }); } catch (error) {
      if (!sharedSource || error.code !== 'EEXIST') throw error;
    }
  }
}

// --clone: the run starts in a fresh clone with no remote, made at the selected branch. Planned here, before the
// prompt.
let clonePlan = null;

// Default local clones share one folder beside the main checkout: inside it, a harness reads the project's
// instruction files as a parent's. Every worktree must pick the same folder, so it comes only from what they
// share. With a separate git directory and no core.worktree, git cannot name the main checkout from a linked
// worktree (`git worktree list` prints the git directory), so the folder then goes beside the git directory.
function defaultClonesFolder() {
  const set = git1(root, `--git-dir=${gitDir}`, 'config', 'core.worktree');
  const checkout = set ? path.resolve(gitDir, set) : sharedCheckout(gitDir, gitDir);
  return `${checkout}-clones`;
}

/** Where a folder really is, or would be once made: its nearest existing parent with symlinks resolved. */
function physicalPath(folder) {
  let there = folder;
  while (!fs.existsSync(there)) there = path.dirname(there);
  return path.join(fs.realpathSync(there), path.relative(there, folder));
}

/** True when a physical path sits inside this repo's git directory or any of its checkouts. */
function insideThisRepo(folder) {
  const own = fs.realpathSync(gitDir);
  for (let dir = folder; ; dir = path.dirname(dir)) {
    if (dir === own) return true;
    if (fs.existsSync(path.join(dir, '.git'))) {
      const common = git1(dir, 'rev-parse', '--git-common-dir');
      if (common && fs.realpathSync(path.resolve(dir, common)) === own) return true;
    }
    if (dir === path.dirname(dir)) return false;
  }
}

if (args.clone) {
  const base = reviewBranch ?? config.main_branch;
  if (gitDir === null) failCall('--clone needs the git directory to record the clone in.');
  const folder = machine ? args.cwd
    : args.cwd !== undefined ? path.resolve(root, args.cwd)
      : physicalPath(path.join(defaultClonesFolder(), name));
  if (!machine && args.cwd === undefined && insideThisRepo(folder)) {
    failCall(`the default clone folder leads to ${folder}, inside this repo's checkout. Pass --cwd with a folder outside it. Nothing was started.`);
  }
  const bad = cloneInputProblems({ folder: machine ? folder : '/x', base });
  if (bad.length > 0) failCall(bad.join(' '));
  if (machine) {
    const t = machineTarget(machine, savedMachineList());
    if (t.error) failCall(t.error);
    const bundleFile = path.join(gitDir, 'briefs', `${name}-${fileId}-${args.role}.bundle`);
    clonePlan = { machine, base, folder, bundleFile, remote: buildRemoteClone({ marker: callId, target: t.target, base, folder, bundleFile }) };
    clonePlan.steps = [clonePlan.remote.bundle, ...clonePlan.remote.copies, clonePlan.remote.clone];
  } else {
    if (fs.existsSync(folder) && fs.readdirSync(folder).length > 0) failCall(`clone folder ${folder} already exists and is not empty; pass another --cwd. Nothing was started.`);
    clonePlan = { machine: null, base, folder };
    clonePlan.steps = buildLocalClone({ repo: root, base, folder }).map((a) => ({ command: 'git', args: a }));
  }
  cwd = folder;
}
const adapterDir = headless ? kit.adaptersDir : adapterDirFor({ kitAdapters: fs.existsSync(path.join(main, 'kit/adapters')), scriptsAdapters: fs.existsSync(path.join(main, 'scripts/adapters')) });
// A caller's own brief file is never edited, so its call lines travel in the prompt instead.
const extra = args.brief ? callLines({ role: args.role, caller: decision.caller, callDepth: decision.depth, turns: args.turns }) : [];
try {
  extra.push(...reviewPromptLines(adapter, args.role, picked.row, (file) => fs.readFileSync(path.join(kit.adaptersDir, file), 'utf8')));
} catch (e) { failCall(`cannot write the review prompt: ${e.message}. Nothing was started.`); }
// A headless reviewer gets the brief inline: a brief in the shared git directory sits outside a linked worktree's workspace.
const briefText = !headless ? undefined
  : args.brief ? fs.readFileSync(briefPath, 'utf8')
    : defaultBrief;
let voice, persona;
try {
  persona = fs.readFileSync(path.join(root, config.personas_dir ?? 'private/personas', `${args.role}.md`), 'utf8');
  voice = persona.split(/\r?\n/).find((line) => line.startsWith('Voice:'));
} catch { /* missing folder, missing file or unreadable file: no voice, no warning */ }
// A successor's first prompt only names its brief, which holds the standby text and all that a normal first prompt says.
const standbyCode = crypto.randomUUID().slice(0, 8); // not the call's id, which is in the brief's name
let work = null;
if (relief) {
  const wave = args.brief ? fs.readFileSync(briefPath, 'utf8') : null;
  work = `${standbyText({ old: relief.old, code: standbyCode })}\n\n${buildPrompt({
    role: args.role, name, card: cardPath, voice, extra: callLines({ role: args.role, caller: decision.caller, callDepth: decision.depth, turns: args.turns }),
    briefText: takeoverText({ old: relief.old, ticketPath, handoff: args.handoff, text: relief.text, wave }),
  })}`;
  briefPath = path.join(gitDir, 'briefs', `relief-${callId}.md`);
}
const prompt = () => relief ? firstPrompt(briefPath) : buildPrompt({ role: args.role, name, briefPath, briefText, extra, card: cardPath, voice });
// The tab, pane and agent names: what (feature code and ticket), who (nickname or job).
const ticketInfo = featureCode(ticketPath);
const plansRoot = path.join(root, config.plans_dir);
const clash = ticketInfo === null || !fs.existsSync(plansRoot) ? null
  : featureCodeClashes(fs.readdirSync(plansRoot).filter((f) => fs.existsSync(path.join(plansRoot, f, 'issues'))))
    .find((c) => c.features.includes(ticketInfo.feature));
if (clash) failCall(`features ${clash.features.join(' and ')} share the code ${clash.code}; rename one so each code is distinct. Nothing was started.`);
const who = whoFor(read(path.join(root, cardPath)), args.role, persona);
const earlier = countStarts(logged, { ticket: ticketRef, callee: args.role });
const names = handles({
  numbered: ticketInfo !== null,
  what: ticketInfo?.what ?? name, who, slug: ticketInfo?.slug || name, row: picked.row,
  attempt: args.attempt === undefined ? undefined : Number(args.attempt), role: args.role,
  earlier,
});
const nameProblem = agentNameProblem(names.agent);
if (nameProblem) failCall(`${nameProblem}. Nothing was started.`);
const label = names.pane;

const worktreeFile = gitDir && path.join(gitDir, 'dispatch-worktrees.json');
// Git deletes this marker with the worktree, even if the next one reuses its path and branch.
const worktreeMarker = admin => path.join(admin, 'dispatch-worktree.json');
// The folder records decide which trust questions are answered, so a file that cannot be read stops the start.
function readRecords(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  let records = null;
  try { records = JSON.parse(text); } catch { /* reported below */ }
  if (!Array.isArray(records)) throw new Error(`${file} is damaged and was left unchanged. Repair it, or move it aside; folders listed only in it then lose their record.`);
  return records;
}

// Add a record under the file's lock, or with no record only check that one could be added.
function updateRecords(file, record) {
  withRecordLock(file, () => {
    const records = readRecords(file);
    if (!record) return;
    fs.writeFileSync(`${file}.new`, JSON.stringify([...records, record], null, 2) + '\n');
    fs.renameSync(`${file}.new`, file);
  });
}

// The lock is a folder holding one file named `<pid>-<unique>`, renamed into place whole: a rename onto a
// folder that is not empty fails. A takeover deletes the dead owner's file by its unique name, so it can
// never remove a lock another start has just taken, and the emptied folder is free for the next rename.
function withRecordLock(file, update) {
  const lock = `${file}.lock`;
  const mine = `${process.pid}-${crypto.randomUUID()}`;
  const fresh = `${lock}.${mine}`;
  let holding = false;
  try {
    fs.mkdirSync(fresh);
    fs.writeFileSync(path.join(fresh, mine), '');
    for (const until = Date.now() + RECORD_WAIT_MS; ;) {
      try { fs.renameSync(fresh, lock); holding = true; break; } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(error.code)) throw error;
      }
      let held = [];
      try { held = fs.readdirSync(lock); } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      }
      const owner = held.find((f) => /^\d+-/.test(f));
      const pid = owner && Number.parseInt(owner, 10);
      let gone = false;
      if (owner) try { process.kill(pid, 0); } catch (error) { gone = error.code === 'ESRCH'; }
      if (gone) fs.rmSync(path.join(lock, owner), { force: true });
      else if (Date.now() > until) {
        throw new Error(owner ? `${lock} is held by process ${pid}, which is still running. Try again when it is done; if that process is not a dispatch, delete ${lock}.`
          : `${lock} does not say which process holds it. If no dispatch is running, delete it and start again.`);
      } else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    update();
  } finally {
    fs.rmSync(fresh, { recursive: true, force: true });
    if (holding) {
      fs.rmSync(path.join(lock, mine), { force: true });
      try { fs.rmdirSync(lock); } catch { /* another start has it already */ }
    }
  }
}

function makeWorktree() {
  let onDisk = false;
  try {
    // Checked before Git makes anything, so a stuck lock or a damaged file leaves no folder behind.
    updateRecords(worktreeFile);
    const added = spawnSync('git', ['worktree', 'add', '-b', args.worktree, '--', cwd, 'HEAD'],
      { cwd: root, encoding: 'utf8', env: cleanEnv });
    if (added.status !== 0) throw new Error(added.error?.message ?? added.stderr.trim());
    onDisk = true;
    const record = { ticket: ticketRef, folder: fs.realpathSync(cwd), branch: args.worktree, time: now() };
    const admin = linkedWorktreeAdmin(record.folder);
    if (!admin) throw new Error('cannot verify new linked worktree');
    fs.writeFileSync(worktreeMarker(admin), JSON.stringify(record), { flag: 'wx' });
    updateRecords(worktreeFile, record);
  } catch (error) {
    failCall(`could not create or record ticket worktree: ${error.message}${onDisk ? ` The worktree ${cwd} was made and has no record.` : ''}`);
  }
}

// Verify both directions of the link. A subdirectory or a copied .git file is not a worktree root.
function linkedWorktreeAdmin(folder) {
  const common = fs.realpathSync(gitDir);
  const admin = fs.realpathSync(git1(folder, 'rev-parse', '--absolute-git-dir'));
  return path.dirname(admin) === path.join(common, 'worktrees')
    && fs.realpathSync(path.resolve(folder, git1(folder, 'rev-parse', '--git-common-dir'))) === common
    && fs.realpathSync(git1(folder, 'rev-parse', '--show-toplevel')) === folder
    && fs.realpathSync(fs.readFileSync(path.join(admin, 'gitdir'), 'utf8').trimEnd()) === path.join(folder, '.git') ? admin : null;
}

function recordedWorktree() {
  if (machine || clonePlan || !worktreeFile) return false;
  try {
    const folder = fs.realpathSync(cwd);
    const records = JSON.parse(fs.readFileSync(worktreeFile, 'utf8'));
    // Reusing the directory for a new ticket supersedes its earlier record.
    if (!Array.isArray(records)) return false;
    const record = records.findLast(r => r?.folder === folder);
    if (record?.ticket !== ticketRef) return false;
    const admin = linkedWorktreeAdmin(folder);
    return admin !== null && fs.readFileSync(worktreeMarker(admin), 'utf8') === JSON.stringify(record);
  } catch { return false; }
}

function recordedCloneHead() {
  try {
    const records = JSON.parse(fs.readFileSync(path.join(gitDir, 'dispatch-clones.json'), 'utf8'));
    const record = records.findLast(r => r?.folder === cwd && r.machine === machine);
    if (cloneThisRun && record?.id !== callId) return null;
    if (typeof record?.id !== 'string' || !/^[a-f0-9]{16}$/.test(record.id)) return null;
    if (!machine && fs.realpathSync(path.join(cwd, '.git')) === fs.realpathSync(gitDir)) return null;
    // Probe the physical checkout on the machine running the pane. Reject a
    // linked worktree, a redirected marker or extra output from a login shell.
    const probe = [
      `cd ${shellQuote(cwd)}`, 'pwd -P',
      'test -d .git', 'test ! -L .git', 'test -f .git/dispatch-clone', 'test ! -L .git/dispatch-clone',
      'git rev-parse --show-toplevel --absolute-git-dir HEAD',
      'cat .git/dispatch-clone',
    ].join(' && ');
    const options = { encoding: 'utf8', env: cleanEnv, timeout: 5000 };
    const result = machine ? runSsh(probe, options) : spawnSync('sh', ['-c', probe], options);
    if (result.error || result.status !== 0) return null;
    const [physical, top, admin, head, marker, extra] = result.stdout.split('\n');
    return physical === cwd && top === cwd && admin === cwd + '/.git' &&
      marker === record.id && extra === undefined ? head : null;
  } catch { return null; }
}

function eligibleFolder() {
  if (args.role === 'navigator') return null;
  const helm = args.role === 'helmsman';
  const worktree = recordedWorktree();
  const needsGrant = helm || (!worktree && !cloneThisRun);
  if (!mayAnswer(needsGrant)) return null;
  if (helm || !worktree) {
    const head = worktree ? git1(cwd, 'rev-parse', 'HEAD') : recordedCloneHead();
    if (!head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) return null;
    if (helm && git1(root, '--no-replace-objects', 'merge-base', '--is-ancestor', head, 'refs/heads/' + config.main_branch) !== '') return null;
  }
  const why = cloneThisRun ? 'clone made this run' : worktree ? 'recorded worktree for ticket ' + ticketRef : 'recorded clone';
  return { why, needsGrant };
}

// Make the clone: bundle, copy and clone for a remote row, one git clone for a local one. Any failing step fails
// the call and starts nothing. The record is written only when the clone exists.
function makeClone() {
  if (clonePlan === null) return false;
  const file = path.join(gitDir, 'dispatch-clones.json');
  // Checked before anything is made, so a stuck lock or a damaged file leaves no clone behind.
  try { updateRecords(file); } catch (error) { failCall(`cannot record a clone: ${error.message} Nothing was started.`); }
  const fresh = clonePlan.machine === null;
  if (fresh) {
    try {
      fs.mkdirSync(clonePlan.folder, { recursive: true });
    } catch (error) {
      failCall(`cannot write the clone folder ${clonePlan.folder} (${error.code ?? error.message}). Pass --cwd with a folder you can write. Nothing was started.`);
    }
  } else fs.mkdirSync(path.join(gitDir, 'briefs'), { recursive: true });
  // failCall exits the process. Clean up both bundles first, including a partial copy.
  const { remote } = clonePlan;
  let cleanupNeeded = false;
  let failure;
  try {
    for (const step of clonePlan.steps) {
      if (step === remote?.copies[0]) cleanupNeeded = true;
      // Once SSH starts, only the remote shell can tell when the clone is done with the bundle.
      if (step === remote?.clone) cleanupNeeded = false;
      const res = spawnSync(step.command, step.args, { encoding: 'utf8', env: cleanEnv });
      if (res.error || res.status !== 0) {
        failure = `clone step "${step.command} ${step.args[0] === '-o' ? '' : step.args[0]}" failed: ${((res.stderr || res.error?.message) ?? '').trim().replace(/\s+/g, ' ')}. Nothing was started.`;
        if (step === remote?.clone) {
          if (res.error && !res.pid) cleanupNeeded = true;
          else if (res.status === 255 || res.status === null || res.error) {
            failure += ` Cleanup unconfirmed on ${clonePlan.machine}. Check ${remote.remoteBundle} after the remote job stops and remove it if still present.`;
          }
        }
        break;
      }
    }
  } finally {
    if (clonePlan.bundleFile) {
      try { fs.rmSync(clonePlan.bundleFile, { force: true }); }
      catch (error) {
        failure = `${failure ?? 'The clone was made but not recorded.'} Could not remove ${clonePlan.bundleFile} (${error.message}).`;
      }
    }
    if (cleanupNeeded) {
      const { command, args } = remote.cleanup;
      const res = spawnSync(command, args, { encoding: 'utf8', env: cleanEnv });
      if (res.error || res.status !== 0) {
        const reason = res.stderr?.trim() || res.error?.message || 'cleanup failed';
        failure = `${failure ?? 'The clone was made but not recorded.'} Could not remove ${remote.remoteBundle} on ${clonePlan.machine} (${reason}). Check for a leftover bundle there.`;
      }
    }
  }
  if (failure) failCall(failure);
  if (fresh && (!remoteFree(cwd, null) || git1(cwd, 'symbolic-ref', 'HEAD') !== `refs/heads/${clonePlan.base}`)) {
    failCall('clone must have the selected branch checked out and no remote.');
  }
  if (fresh) fs.writeFileSync(path.join(cwd, '.git', 'dispatch-clone'), callId, { flag: 'wx' });
  try {
    updateRecords(file, cloneRecord({ id: callId, ticket: ticketRef, folder: clonePlan.folder, machine: clonePlan.machine, base: clonePlan.base, time: now() }));
  } catch (error) { failCall(`cannot record the clone: ${error.message} The clone ${clonePlan.folder} was made and has no record.`); }
  if (!cloneRecordedThisRun()) failCall('cannot verify the clone record for this ticket and call.');
  return true;
}

// The one claim of an agent whose tool set cannot name the claim folder, written where the board reads: beside this
// call log, for a pane on another machine too. Before the launch, so no such agent runs without one.
function writeClaimFor() {
  if (!noClaimPath) return;
  const own = claimFileName(names.agent);
  const file = path.join(makeClaimFolder(root, null, own), own);
  try {
    appendLine(file, buildClaim({ call: callId, agent: names.agent, time: now(), state: 'working', text: 'written by dispatch at the start' }));
  } catch (e) { failCall(`cannot write the claim for ${names.agent}: ${e.message}. Nothing was started.`); }
  refreshAfterWrite('dispatch', root, gitDir);
}

// As it would be typed: plain words stay bare, anything else is quoted.
const cloneCommands = () => clonePlan.steps.map((s) => [s.command, ...s.args].map((w) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : shellQuote(w))).join(' '));

if (headless) {
  // No Herdr call anywhere on this path. The output lands beside the saved briefs.
  if (gitDir === null) failCall('cannot find the git directory to save the output in.');
  // An earlier run keeps its output: when the plain name is taken, this run's file carries its call id.
  const outBase = path.join(gitDir, 'briefs', `${name}-${args.role}${args.attempt === undefined ? '' : `-${args.attempt}`}`);
  const ownOut = `${outBase}-${fileId}.out`;
  let outPath = fs.existsSync(`${outBase}.out`) ? ownOut : `${outBase}.out`;
  const shape = headlessShape(adapter, args.role, picked.row);
  const build = () => { try { return buildHeadlessCommand(adapter, picked.row, prompt(), args.role, adapterDir); } catch (e) { failCall(e.message); } };
  let headlessCommand = build();
  printQuota(checkQuota(picked.row, adapter, args.dryRun || machine || args.clone || newWorktree ? null : checkedQuotaDir));
  if (args.dryRun) {
    console.log(JSON.stringify({ headless: true, reason: shape.reason, output: outPath, cwd, brief: briefPath, command: shellLine(headlessCommand), ...(clonePlan ? { clone: cloneCommands() } : {}) }, null, 2));
    process.exit(0);
  }
  if (interactiveTrust()) await askTrust();
  console.log(`dispatch: running ${args.role} headless (reason: ${shape.reason})`);
  makeClone();
  await checkMadeCheckout();
  // The second check may have replaced the arguments.
  headlessCommand = build();
  prepareSettings(headlessCommand);
  writeClaimFor();
  const headlessEnv = { ...cleanEnv, ...calleeMark(args.role, callerDepth) };
  const res = spawnSync(headlessCommand.command, headlessCommand.args, { cwd, encoding: 'utf8', env: headlessEnv, maxBuffer: 256 * 1024 * 1024 });
  if (res.error) failCall(`cannot run ${headlessCommand.command}: ${res.error.message}`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  try { fs.writeFileSync(outPath, res.stdout ?? '', { flag: 'wx' }); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    // A run beside this one took the name while the harness worked.
    outPath = ownOut;
    fs.writeFileSync(outPath, res.stdout ?? '', { flag: 'wx' });
  }
  const verdict = judgeHeadlessRun({ status: res.status, stdout: res.stdout, stderr: res.stderr, output: shape.output });
  if (!verdict.ok) {
    const err = (res.stderr ?? '').trim().replace(/\s+/g, ' ').slice(0, 300);
    failCall(`headless ${args.role} failed: ${verdict.problems.join('; ')}${err ? ` (stderr: ${err})` : ''}. Output kept at ${outPath}`);
  }
  if (!interactiveTrust()) await askTrust();
  // One closed line: a headless run holds no pane, so it is never an open call.
  appendCallLine({ id: callId, time: now(), caller: decision.caller, callee: args.role, ticket: ticketRef, depth: callerDepth, turns: callerTurns, name, result: `headless: ${outPath}`, model: picked.row.model, provider: picked.row.provider, harness: picked.row.harness, rung: picked.row.rung, host, branch: callBranch, effort });
  console.log(`dispatch: ran ${args.role} headless with no pane; output ${outPath}`);
  process.exit(0);
}

// Runs unchanged on the pane's machine. Send the code and input over stdin so
// neither checkout paths nor adapter text have to survive a remote shell.
function prepareBuildOnTarget(cwd, profile) {
  const fs = require('node:fs');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const { execFileSync } = require('node:child_process');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const paths = execFileSync('git', ['rev-parse', '--absolute-git-dir', '--git-common-dir'], { cwd, env, encoding: 'utf8' }).replace(/\n$/, '').split('\n');
  if (paths.length !== 2 || !paths.every(Boolean)) throw new Error('cannot resolve Git directories');
  const [git, common] = paths.map(p => fs.realpathSync(path.resolve(cwd, p)));
  // A normal checkout already includes its Git directory in the sandbox.
  if (!profile && git === common) return process.stdout.write('[]');
  if (path.dirname(git) !== path.join(common, 'worktrees')) {
    // Its own exit status, so the caller words the refusal and no stack trace is printed.
    if (profile) process.exit(3);
    throw new Error('build profile requires a linked worktree');
  }

  let heads = 'refs/heads';
  if (!profile) {
    // Git creates <branch>.lock beside the ref and renames it over the ref.
    const ref = execFileSync('git', ['symbolic-ref', 'HEAD'], { cwd, env, encoding: 'utf8' }).trimEnd();
    if (!ref.startsWith('refs/heads/')) throw new Error('expected a local branch');
    heads = path.posix.dirname(ref);
  }
  const roots = [git];
  for (const child of ['objects', 'logs', heads, 'claims']) {
    let dir = common;
    for (const part of child.split('/')) {
      if (!part || part === '.' || part === '..') throw new Error('invalid Git directory');
      dir = path.join(dir, part);
      fs.mkdirSync(dir, { recursive: true });
      if (fs.realpathSync(dir) !== dir) throw new Error('unexpected Git directory link: ' + dir);
    }
    roots.push(dir);
  }
  if (roots.some(p => /[\x7f]/.test(p))) throw new Error('Git directory paths cannot contain DEL');
  if (!profile) return process.stdout.write(JSON.stringify(roots));
  const entry = (template, file) => template.replace('{path}', () => JSON.stringify(file));
  const lines = [...profile.header, ...roots.map(p => entry(profile.writeEntry, p))];
  if (profile.readEntry !== undefined) {
    // Include config.worktree even before Git creates it.
    for (const file of ['commondir', 'gitdir', 'config.worktree']) {
      lines.push(entry(profile.readEntry, path.join(git, file)));
    }
  }
  const body = lines.join('\n') + '\n';
  const home = env[profile.homeEnv] || path.join(require('node:os').homedir(), profile.homeDir);
  if (!path.isAbsolute(home)) throw new Error(profile.homeEnv + ' must be absolute');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const name = profile.prefix + crypto.createHash('sha256').update(git).digest('hex').slice(0, 32);
  const file = path.join(home, name + profile.suffix);
  // The harness may save text of its own at the end of this file, such as folder trust. Keep the file only when
  // that text is whole tables from the adapter's savedTables, with no table or key twice: anything else, such as
  // a permission or a line the harness could not read, writes the file new.
  const onlySavedTables = (text) => {
    if (!text.endsWith('\n')) return false;
    const match = (pattern, line) => line.match(new RegExp('^(?:' + pattern + ')$'));
    const seen = new Set();
    let table = null;
    let keys = new Set();
    for (const line of text.split('\n').filter(Boolean)) {
      const next = (profile.savedTables ?? []).find(t => match(t.table, line));
      if (next) {
        if (seen.has(line) || (table && !keys.size)) return false;
        seen.add(line);
        [table, keys] = [next, new Set()];
        continue;
      }
      const key = table && match(table.line, line)?.slice(1).find(group => group !== undefined);
      if (!key || keys.has(key)) return false;
      keys.add(key);
    }
    return keys.size > 0;
  };
  let current = '';
  try { current = fs.readFileSync(file, 'utf8'); } catch { /* no readable profile: write it below */ }
  if (current.startsWith(body) && onlySavedTables(current.slice(body.length))) return process.stdout.write(name);
  const temp = file + '.' + crypto.randomUUID();
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, body);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  process.stdout.write(name);
}

// Run one command line on the mapped machine, at its saved ssh destination.
function runSsh(command, options = {}) {
  const list = savedMachineList();
  const problem = machineProblem(machine, list);
  if (problem) failCall(problem);
  const target = machineTarget(machine, list);
  if (target.error) failCall(target.error);
  return spawnSync('ssh', ['-o', 'BatchMode=yes', '--', target.target, command], { ...options, encoding: 'utf8', env: cleanEnv });
}

function copyPaneBrief(source) {
  // A written brief goes from memory: another start may have rewritten the file since.
  let input;
  try { input = defaultBrief ?? fs.readFileSync(source); } catch (e) { failCall(`cannot read brief: ${e.message}`); }
  return copyPaneFile(input, callId + '.md', 'brief');
}

function copyPaneFile(input, name, label) {
  // The path is what stands between two marks, which no login or logout message can know.
  // The braces on the shell's ${file} matter: zsh reads $file:a, and :c and :e, as modifiers.
  const open = `<${callId}:`;
  const close = `:${callId}>`;
  // An inline or absent settings argument made no file probe. Verify the
  // checkout in the same SSH request, before creating the target briefs folder.
  const verify = machine && !clonePlan && targetSettings.size === 0;
  const locate = verify
    ? checkoutScript(cwd)
    : `CDPATH= cd -P ${shellQuote(cwd)} && common=$(git rev-parse --git-common-dir) || exit 1`;
  const command = `${locate}
    CDPATH= cd -P "$common" &&
    umask 077 && test ! -L briefs && mkdir -p briefs && set -C &&
    file="$PWD/briefs/${name}" && cat > "$file" && printf '%s' "${open}\${file}${close}"`;
  const options = { input, encoding: 'utf8', env: cleanEnv };
  const copy = machine
    ? runSsh(command, { input })
    : spawnSync('sh', ['-c', command], options);
  if (verify && copy.status === 42) {
    failCall(`cannot verify the main checkout for ${cwd} on machine ${machine}. Nothing was started.`);
  }
  const file = markedReply(copy.stdout ?? '', open, close);
  if (copy.error || copy.status !== 0 || !file.startsWith('/') || file.includes('\n')) {
    failCall(`cannot copy ${label} to ${machine ?? cwd}: ${copy.error?.message || copy.stderr?.trim() || 'no target path'}. Nothing was started.`);
  }
  return file;
}

// Keep user rules off the pane command line and off the dispatching machine.
function settingsOnTarget(cwd, paneBrief, config, template, merge) {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const dir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd, env, encoding: 'utf8' }).replace(/\n$/, '');
  if (!dir) throw new Error('cannot resolve Git common directory');
  const common = fs.realpathSync(path.resolve(cwd, dir));
  if (paneBrief && path.dirname(paneBrief) !== path.join(common, 'briefs')) {
    throw new Error('pane brief is outside the Git briefs directory');
  }
  const settings = merge(fs, path, common, os.homedir(), config, template);
  const json = JSON.stringify(settings);
  if (!Object.hasOwn(settings.permissions, 'deny')) return process.stdout.write(json);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nakama-settings-'));
  const file = path.join(folder, 'settings.json');
  fs.writeFileSync(file, json, { flag: 'wx', mode: 0o600 });
  process.stdout.write(file);
}

function prepareSettings(command) {
  // Pin files when dispatch and the pane could resolve a relative path
  // differently. A start in the main checkout keeps its usual harness checks.
  if (!machine && (root !== main || cwd !== main)) {
    command.args = mapSettings(command.args, value => {
      if (inlineSettings(value)) return value;
      const file = path.resolve(main, value);
      if (!args.dryRun) {
        try {
          if (!fs.statSync(file).isFile()) throw new Error('not a file');
          fs.accessSync(file, fs.constants.R_OK);
        } catch (e) { failCall(`cannot read settings file ${file}: ${e.message}`); }
      }
      return file;
    });
  }
  const config = adapter.sessionSettings;
  if (!config || args.dryRun || toolSet === 'coordinate') return;
  const index = command.args.indexOf(config.flag);
  if (index < 0 || !command.args[index + 1]) failCall('missing session settings');
  const source = command.args[index + 1];
  let template;
  try {
    template = source.trimStart().startsWith('{') ? source : fs.readFileSync(path.resolve(main, source), 'utf8');
  } catch (e) { failCall(`cannot read session settings: ${e.message}`); }
  const input = `(${settingsOnTarget})(${JSON.stringify(cwd)}, ${JSON.stringify(sessionBrief ? briefPath : null)}, ${JSON.stringify(config)}, ${JSON.stringify(template)}, ${sessionSettings});`;
  // Over ssh the reply is what stands between two marks, which no login or logout message can know.
  const open = `<${callId}:`;
  const close = `:${callId}>`;
  const write = (text) => `process.stdout.write(${JSON.stringify(text)});`;
  const result = runOnTarget(machine ? write(open) + input + write(close) : input);
  const reply = machine ? markedSettings(result.stdout ?? '', open, close) : result.stdout;
  if (result.error || result.status !== 0 || !reply || reply.includes('\n')) {
    const why = result.error?.message || (result.status !== 0 && result.stderr?.trim()) || 'invalid target response';
    failCall(`cannot prepare session settings: ${why}`);
  }
  command.args[index + 1] = reply;
}

// What stands between the two marks, or '' when they are not there exactly once.
function markedReply(stdout, open, close) {
  const parts = stdout.split(open);
  const end = parts.length === 2 ? parts[1].indexOf(close) : -1;
  return end < 0 ? '' : parts[1].slice(0, end);
}

// The one marked reply, when it is what settingsOnTarget writes: the settings themselves, or its file's path.
function markedSettings(stdout, open, close) {
  const reply = markedReply(stdout, open, close);
  return inlineSettings(reply) || /^\/[^\x00-\x1f\x7f]*\/nakama-settings-[^/]+\/settings\.json$/.test(reply) ? reply : null;
}

// Runs unchanged on the pane's machine: one new folder, private to the user, that the reviewer may write to.
// Refused inside the checkout, another worktree of its repo or the Git directory, where it would open part of them.
function makeTempFolderOnTarget(cwd, name, open, close) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...argv) => {
    const r = spawnSync('git', argv, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  };
  const real = (p) => { try { return fs.realpathSync(path.resolve(cwd, p)); } catch { return path.resolve(cwd, p); } };
  const folder = path.join(fs.realpathSync(require('node:os').tmpdir()), name);
  if (/[\x00-\x1f\x7f]/.test(folder)) throw new Error('its path holds a control character');
  const trees = git('worktree', 'list', '--porcelain').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
  const kept = [cwd, ...git('rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'), ...trees].map(real);
  const within = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
  if (kept.some((p) => within(folder, p) || within(p, folder))) throw new Error('it would be inside a checkout or Git directory. Set TMPDIR to a folder outside them');
  // Not recursive, so a folder or a link that is already there fails the start.
  fs.mkdirSync(folder, { mode: 0o700 });
  fs.chmodSync(folder, 0o700);
  const stat = fs.lstatSync(folder);
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700 || stat.uid !== process.getuid() || fs.realpathSync(folder) !== folder) {
    throw new Error('it is not a private folder');
  }
  process.stdout.write(open + folder + close);
}

function makeTempFolder() {
  if (gitDir === null) failCall("cannot find the git directory to record the review's temp folder in. Nothing was started.");
  const name = tempFolderName(callId);
  const open = `<${callId}:`;
  const close = `:${callId}>`;
  const result = runOnTarget(`(${makeTempFolderOnTarget})(${[cwd, name, open, close].map((v) => JSON.stringify(v)).join(', ')});`);
  const folder = markedReply(result.stdout ?? '', open, close);
  if (result.error || result.status !== 0 || !path.isAbsolute(folder) || path.basename(folder) !== name) {
    const why = result.error?.message ?? /^Error: (.+)$/m.exec(result.stderr ?? '')?.[1] ?? 'invalid target response';
    failCall(`cannot make the review's temp folder on ${machine ?? 'this machine'}: ${why}. Nothing was started.`);
  }
  try {
    fs.mkdirSync(path.dirname(tempFolderRecord(callId)), { recursive: true });
    fs.writeFileSync(tempFolderRecord(callId), folder, { flag: 'wx', mode: 0o600 });
  } catch (error) { failCall(`cannot record the review's temp folder ${folder}: ${error.message}. Delete it. Nothing was started.`); }
  return folder;
}

// Runs unchanged on the pane's machine: the claim folder of the repo `cwd` is in, made when missing. A write in it must
// not land elsewhere, so the folder may not be a link, and each entry must be a plain file with one name. `own` is the
// one entry dispatch writes itself; without it the agent may write them all, so all are checked.
function makeClaimFolderOnTarget(cwd, name, own, open, close) {
  const fs = require('node:fs');
  const path = require('node:path');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  // Git's answer can be relative to the real folder, so a link is followed first.
  const at = fs.realpathSync(cwd);
  const git = require('node:child_process').spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: at, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (git.status !== 0) throw new Error(cwd + ' is not in a Git repository');
  const folder = path.join(fs.realpathSync(path.resolve(at, git.stdout.replace(/\n$/, ''))), name);
  if (/[\x00-\x1f\x7f]/.test(folder)) throw new Error('its path holds a control character');
  try { fs.mkdirSync(folder); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!fs.lstatSync(folder).isDirectory()) throw new Error(folder + ' is a link or a file, not a folder');
  for (const entry of own === null ? fs.readdirSync(folder) : [own]) {
    const file = path.join(folder, entry);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) {
      throw new Error(file + ' is not a plain file with one name. Copy a linked file and move the copy over it; move anything else out of the folder');
    }
  }
  process.stdout.write(open + folder + close);
}

function makeClaimFolder(from, target, own = null) {
  const open = `<${callId}:`;
  const close = `:${callId}>`;
  const result = runOnTarget(`(${makeClaimFolderOnTarget})(${[from, CLAIMS_DIR, own, open, close].map((v) => JSON.stringify(v)).join(', ')});`, target);
  const folder = markedReply(result.stdout ?? '', open, close);
  if (result.error || result.status !== 0 || !path.isAbsolute(folder) || path.basename(folder) !== CLAIMS_DIR) {
    const why = result.error?.message ?? /^Error: (.+)$/m.exec(result.stderr ?? '')?.[1] ?? 'invalid target response';
    failCall(`cannot open the claim folder on ${target ?? 'this machine'}: ${why}. Nothing was started.`);
  }
  return folder;
}

// A login shell on another machine, which may not be the one this start runs on.
function targetShell(target, input) {
  return spawnSync('ssh', ['-o', 'BatchMode=yes', '--', target, `"$SHELL" -lc 'node --input-type=commonjs -'`], { input, encoding: 'utf8', env: cleanEnv });
}

function runOnTarget(input, target = machine) {
  if (target) return runSsh(`"$SHELL" -lc 'node --input-type=commonjs -'`, { input });
  return spawnSync(process.execPath, ['--input-type=commonjs', '-'], { input, encoding: 'utf8', env: cleanEnv });
}

// The one wording for a build that may not start in its folder.
function needsWorktree() {
  const fix = machine ? `pass --cwd <worktree>, a linked worktree on machine ${machine}`
    : 'pass --cwd <worktree> for one that exists, or --worktree <new-branch> --cwd <new-folder> to make one';
  return `a ${picked.row.harness} ${args.role} needs a linked worktree, and ${cwd} is not one: ${fix}. Nothing was started.`;
}

function prepareBuild(profile) {
  const input = `(${prepareBuildOnTarget})(${JSON.stringify(cwd)}, ${JSON.stringify(profile)});`;
  const result = runOnTarget(input);
  if (!profile) {
    if (result.status !== 0) failCall('cannot prepare build directories: ' + (result.error?.message || result.stderr?.trim()));
    let dirs;
    try { dirs = JSON.parse(result.stdout); } catch { /* refuse malformed output below */ }
    if (!Array.isArray(dirs) || !dirs.every(dir => typeof dir === 'string' && path.isAbsolute(dir))) {
      failCall('cannot prepare build directories: invalid paths');
    }
    return dirs;
  }
  if (result.status === 3) {
    // The profile cannot write to the main checkout, where the next session looks for the handoff, and a
    // worktree's private/ can be a link into it. The worktree's Git directory is writable and never committed.
    const handoff = args.role === 'musician'
      ? " Its profile cannot write to the main checkout, a linked private/ included: in the brief, have it write the handoff in handoffs/ under the folder `git rev-parse --git-dir` prints in that worktree. Then copy it to the main checkout's private/handoffs/, where the next session reads it, before removing the worktree." : '';
    failCall(needsWorktree() + handoff);
  }
  if (result.status !== 0 || !result.stdout.startsWith(profile.prefix) || !/^[a-f0-9]{32}$/.test(result.stdout.slice(profile.prefix.length))) {
    failCall('cannot prepare build profile: ' + (result.error?.message || result.stderr?.trim() || 'invalid profile name'));
  }
  return result.stdout;
}

// The trust entry decides the start line's trust argument: only a non-coordinator in a clone made this run gets one. A dry run has
// planned the clone but not made it, so it shows the line the real run would use.
const profile = toolSetFor(args.role) === 'build' && adapter.buildProfile;
if (profile && clonePlan) failCall('build profile requires a linked worktree, so --clone cannot be used');
// The pane review set's {adapterDir} names the layout's real adapters folder (installed: docs/agents/adapters),
// absolute here and repo-relative on a mapped machine, whose paths differ. Every other token keeps adapterDir.
const reviewDir = machine ? path.relative(main, kit.adaptersDir) : kit.adaptersDir;
// Session templates come from the dispatching adapter, even for a mapped pane.
const toolSetDirFor = () => (adapter.sessionSettings && !args.dryRun ? kit.adaptersDir
  : ['review', 'coordinate'].includes(toolSetFor(args.role, picked.row)) ? reviewDir : adapterDir);
// Use the dispatching kit's extension even when the target branch predates it.
// A mapped clone gets its own copy beside the pane briefs, outside tracked files.
function piCloneExtension() {
  const source = path.join(kit.adaptersDir, 'pi/clone-trust.ts');
  if (args.dryRun) return machine ? '<git-common-dir>/briefs/<call>-clone-trust.ts' : source;
  let input;
  try { input = fs.readFileSync(source); } catch (e) { failCall(`cannot read pi clone extension: ${e.message}`); }
  return machine ? copyPaneFile(input, callId + '-clone-trust.ts', 'pi clone extension') : source;
}
const startCommandFor = (clone, profileName, buildDirs, startDir, toolSetDir) => {
  const { startArgs } = decideTrust({ trust: adapter.trust, role: args.role, clone: clone && mayAnswer(false) });
  if (adapter.harness === 'pi' && startArgs.includes('--trust-kit-clone')) {
    startArgs.unshift('-e', piCloneExtension());
    startArgs.push(clonePlan.folder);
  }
  return buildStartCommand(adapter, picked.row, prompt(), args.role, startDir, startArgs, profileName, toolSetDir, buildDirs, startValues);
};
// Each --settings value, as its own argument or after "=", passed through change. The one a session-settings
// adapter fills is left alone: its template is read on this machine, so nothing is looked up on the target.
function mapSettings(words, change, includeTemplate = false) {
  return words.map((word, i) => {
    if (!includeTemplate && adapter.sessionSettings && i > 0 && i === words.indexOf(adapter.sessionSettings.flag) + 1) return word;
    if (words[i - 1] === '--settings') return change(word);
    // A mapped launcher and its guards come from main. The pane keeps its project cwd.
    if (machine && (word.startsWith(START_MARK) || word.startsWith(TOOL_MARK))) return change(word);
    return word.startsWith('--settings=') ? `--settings=${change(word.slice('--settings='.length))}` : word;
  });
}
// A mapped pane's {adapterDir} is first filled with a mark per kind of argument, as each kind has its own
// folders on the target (source or installed). The marks also keep every kind of value apart, so two that
// read the same here never share a lookup.
const START_MARK = '\0start';
const TOOL_MARK = '\0tool';
const unmark = (word) => word.split(START_MARK).join(adapterDir).split(TOOL_MARK).join(toolSetDirFor());
const startLineFor = (clone, profileName, buildDirs) => {
  const command = machine
    ? startCommandFor(clone, profileName, buildDirs, START_MARK, TOOL_MARK)
    : startCommandFor(clone, profileName, buildDirs, adapterDir, toolSetDirFor());
  // A dry run has looked nothing up, so each value keeps its caller-side spelling.
  if (machine) command.args = mapSettings(command.args, (value) => {
    if (args.dryRun || inlineSettings(value)) return value;
    if (!targetSettings.has(value)) failCall('cannot verify mapped settings. Nothing was started.');
    return targetSettings.get(value);
  }).map(unmark);
  prepareSettings(command);
  const sl = shellLine(command);
  return machine ? gitPagerLine(sl) : sl;
};

// A mapped pane's settings files must exist on the target, whose layout and folder may differ from this
// one. Every --settings path the start command names is looked up there, from the main checkout unless it
// is absolute, and passed absolute. A dry run never contacts the target.
const targetSettings = new Map();
// Inline settings are a JSON object, the value itself and not a path.
function inlineSettings(value) { try { const parsed = JSON.parse(value); return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed); } catch { return false; } }
// Reuse the arguments selected for launch. The target has already resolved
// mapped files. Session templates are local even for a mapped pane.
function settingsForNotice() {
  if (machine) return [...targetSettings.values()].map(file => path.normalize(file));
  const command = startCommandFor(false, profile ? profile.prefix + '<worktree>' : null, [], adapterDir, toolSetDirFor());
  const files = [];
  mapSettings(command.args, value => {
    if (!inlineSettings(value)) files.push(path.resolve(main, value));
    return value;
  }, true);
  return files;
}

// Compare the pane's working files, including ignored local settings. A main
// checkout (including an unborn one) needs no comparison or readable HEAD.
function warnChangedSettings() {
  if (clonePlan) return;
  const adapters = fs.readdirSync(kit.adaptersDir, { withFileTypes: true }).filter(entry => entry.isDirectory());
  const harnesses = adapters.map(entry => '.' + entry.name.split('-')[0]);
  const project = ['.agents', '.agent', '_agents', '_agent'].map(dir => ':(icase,literal)' + dir);
  project.push(':(glob).*/config.toml', ':(glob).*/rules/*.rules');
  const guarded = [...harnesses, ...project, ':(glob).*/**/settings*.json', ':(glob).*/hooks/**',
    ':(glob).*/sandbox.toml', ':(glob).*/mcp.json', ':(glob).*/hooks.json', '.mcp.json',
    '.nakama.conf', 'scripts/hooks', 'kit/scripts/hooks', 'scripts/adapters', 'kit/adapters', 'docs/agents/adapters'];
  const paths = [...new Set(guarded)].map(shellQuote).join(' ');
  const filesToCheck = settingsForNotice().map(shellQuote).join(' ');
  const open = `<guard-${callId}:`;
  const close = `:${callId}-guard>`;
  const script = `${checkoutScript(cwd)}
    printf %s ${shellQuote(open)}
    if test "$top" != "$root"; then
      tracked() {
        git -c diff.relative=false diff --no-renames --name-only -z ${shellQuote('refs/heads/' + config.main_branch)} -- "$@" || exit 1
      }
      others() { git ls-files --full-name -z --others -- "$@" || exit 1; }
      # Read project configuration along the pane's actual path on this machine.
      while test "$PWD" != "$top"; do
        test "$PWD" != / || exit 1
        set -- ${project.map(shellQuote).join(' ')}
        tracked "$@"
        others "$@"
        cd -P .. || exit 1
      done
      set -- ${paths}
      for file in ${filesToCheck}; do
        case "$file" in "$root"/*) set -- "$@" ":(literal)\${file#"$root"/}" ;; esac
      done
      tracked "$@"
      # Only the setup script in main can identify its links. Never execute it.
      # If the declaration is absent or unfamiliar, leave every link visible.
      setup="$root/scripts/worktree-setup.sh"
      if test -f "$setup" && test ! -L "$setup"; then
        links=$(sed -n 's|^for rel in \\(\\.[a-z0-9-]*/skills \\.agents/skills\\) private; do$|\\1|p' "$setup") || links=
        for link in "\${links%% *}" "\${links#* }"; do
          if test -L "$link" && test -d "$root/$link" &&
             test "$(readlink "$link")" = "$root/$link" &&
             test "$(cd -P "$link" && pwd -P)" = "$root/$link"; then
            set -- "$@" ":(exclude,literal)$link"
          fi
        done
      fi
      others "$@"
    fi
    printf %s ${shellQuote(close)}`;
  const result = machine ? runSsh(script) : spawnSync('sh', ['-c', script], { env: cleanEnv, encoding: 'utf8' });
  const output = result.stdout ?? '';
  if (result.status !== 0 || !output.includes(open) || !output.includes(close)) {
    console.error(`dispatch: warning: cannot compare harness settings and hook files in ${cwd} with ${config.main_branch}.`);
    return;
  }
  const files = markedReply(output, open, close).split('\0').filter(Boolean);
  if (files.length) console.error(`dispatch: warning: ${cwd} differs from ${config.main_branch} in harness settings or hook files:\n  ${[...new Set(files)].sort().join('\n  ')}`);
}

function findTargetSettings() {
  if (!machine) return;
  const kinds = [
    { mark: `${START_MARK}/`, here: adapterDir, there: ['scripts/adapters', 'kit/adapters'] },
    { mark: `${TOOL_MARK}/`, here: toolSetDirFor(), there: ['docs/agents/adapters', 'kit/adapters'] },
  ];
  const values = [];
  mapSettings(startCommandFor(false, profile ? profile.prefix + '<worktree>' : null, [], START_MARK, TOOL_MARK).args, (value) => { values.push(value); return value; });
  // The reply is what stands between these two, which no login or logout message can know.
  const open = `<${callId}:`;
  const close = `:${callId}>`;
  for (const value of values) {
    if (inlineSettings(value)) continue;
    const bare = value.replace(/^(\.\/+)+/, '');
    const kind = kinds.find((k) => bare.startsWith(k.mark));
    const file = kind ? bare.slice(kind.mark.length) : unmark(value);
    // A refusal is one line, whatever the name holds.
    const named = (kind ? `${kind.here}/${file}` : file).replace(/[\x00-\x1f\x7f]+/g, ' ');
    const places = kind ? kind.there.map((dir) => `${dir}/${file}`) : [file];
    const result = runSsh(`${checkoutScript(cwd)}
      reply() { printf '%s%s%s' ${shellQuote(open)} "$1" ${shellQuote(close)}; }
      for f in ${places.map(shellQuote).join(' ')}; do case $f in /*) p=$f ;; *) p=$root/$f ;; esac
        if test -f "$p" && test -r "$p"; then reply "$p"; exit 0; fi; done
      reply "$root"; exit 3`);
    const parts = (result.stdout ?? '').split(open);
    const end = parts.length === 2 ? parts[1].indexOf(close) : -1;
    const answer = end < 0 ? '' : parts[1].slice(0, end);
    const clean = answer.startsWith('/') && !/[\x00-\x1f\x7f]/.test(answer);
    if (result.status === 3 && clean) failCall(`settings file ${named.startsWith('/') ? named : `${answer}/${named}`} is not on machine ${machine}${kind ? ', in this layout or another' : ''}. Nothing was started.`);
    const found = (place) => (place.startsWith('/') ? answer === place : answer.endsWith(`/${place}`));
    if (result.status !== 0 || !clean || !places.some(found)) {
      const why = (result.error?.message || result.stderr?.trim() || (result.stdout ? 'unexpected reply' : 'no path returned')).replace(/\s+/g, ' ');
      failCall(`cannot check settings file ${named} on machine ${machine}: ${why}. Nothing was started.`);
    }
    targetSettings.set(value, answer);
  }
}

// The pane's shell gets the call id and the agent name when Herdr creates it.
const startEnv = { ...paneEnv({ callId, agent: names.agent, role: args.role, callerDepth }), ...effortEnv(adapter, picked.row) };
if (clonePlan?.machine === null) startEnv.NAKAMA_LAUNCHER_ROOT = root;
// The reviewer's one writable folder is the only one TMPDIR may name.
const setTempFolder = (folder) => { startValues.tempFolder = folder; startEnv.TMPDIR = folder; };
if (args.dryRun) {
  if (usesClaimFolder) startValues.claimFolder = '<claim folder>';
  if (usesTempFolder) setTempFolder('<temp folder>');
  const source = briefPath;
  if (copyBrief) briefPath = `<git-common-dir>/briefs/${callId}.md`;
  const line = startLineFor(clonePlan !== null, profile ? profile.prefix + '<worktree>' : null);
  const out = { workspace: ws.workspace, tab: names.tab, label, agent: names.agent, cwd, brief: briefPath, command: line };
  if (copyBrief) out.copyBrief = { from: source, to: briefPath };
  if (newWorktree) out.worktree = args.worktree;
  if (relief) out.relieve = `would stop ${relief.old.agent} (${paneOf(relief.old)}) once its successor has read its brief and answers, then give the successor the wave`;
  if (clonePlan) out.clone = cloneCommands();
  if (machine) {
    // Every Herdr command a new-tab start would send, as it would be typed. The real run may split a ticket tab instead.
    const typed = (a) => `herdr ${withMachine(machine, a).map(word).join(' ')}`;
    out.machine = machine;
    out.commands = [
      herdr.paneList(), herdr.tabList({ workspace: ws.workspace }), herdr.agentList(),
      herdr.tabCreate({ workspace: ws.workspace, cwd, label: names.tab, env: startEnv }),
      herdr.paneRename({ pane: '<pane>', label }), herdr.paneRun({ pane: '<pane>', line }),
      herdr.agentGet({ target: '<pane>' }), herdr.agentRename({ target: '<pane>', name: names.agent }),
    ].map(typed);
  }
  printQuota(checkQuota(picked.row, adapter, null));
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

if (interactiveTrust()) await askTrust();

// A layout read or split that Herdr refuses is never fatal: fall back to a new tab.
const tryHerdr = (a) => herdrOn(machine, a);
const resultOf = (text) => { try { return JSON.parse(text)?.result ?? null; } catch { return null; } };

if (machine) {
  const { model } = picked.row;
  const panes = resultOf(tryHerdr(herdr.paneList()))?.panes;
  const old = relief?.old;
  // A pane id can be reused after a stop or on another machine. Confirm ownership after listing.
  const replacing = old?.placed === machine && !relief.gone && old.model === model && lookAt(askHerdr, old) === 'there';
  const calls = callLogFile && fs.existsSync(callLogFile) ? openCalls(parseLog(fs.readFileSync(callLogFile, 'utf8'))) : [];
  const capacity = decideCapacity({
    machine, model, calls, ...capacityLimit({ row: picked.row, machine, machines: machineLimits, overlayFile }),
    panes: replacing && Array.isArray(panes) ? panes.filter((p) => p?.pane_id !== old.pane) : panes,
  });
  if (!capacity.ok) {
    appendCallLine({ id: newCallId(), time: now(), caller: decision.caller, callee: args.role, ticket: ticketRef, depth: callerDepth, turns: callerTurns, name, result: `refused: ${capacity.problems.join(' ')}` });
    fail(`dispatch: refused: ${capacity.problems.join('\ndispatch: refused: ')}`);
  }
}

// Before anything is made on the target; a clone's files are there only once it is made.
if (!clonePlan) findTargetSettings();
printQuota(checkQuota(picked.row, adapter, machine || args.clone || newWorktree ? null : checkedQuotaDir));
if (newWorktree) makeWorktree();
const cloneThisRun = makeClone();
await checkMadeCheckout();
if (clonePlan) findTargetSettings();
warnChangedSettings();
if (relief) {
  fs.mkdirSync(path.dirname(briefPath), { recursive: true });
  fs.writeFileSync(briefPath, work);
}
if (copyBrief) briefPath = copyPaneBrief(briefPath);

// The clone is made: read the record file, not the plan, to tell a clone made in this run.
function cloneRecordedThisRun() {
  if (clonePlan === null || gitDir === null) return false;
  let records = null;
  try { records = JSON.parse(fs.readFileSync(path.join(gitDir, 'dispatch-clones.json'), 'utf8')); } catch { /* none */ }
  return cloneMadeThisRun({ records, id: callId, ticket: ticketRef, folder: clonePlan.folder, machine: clonePlan.machine });
}
const buildDirs = toolSetFor(args.role) === 'build' && adapter.buildDirectoryFlag ? prepareBuild(null) : [];
if (usesClaimFolder) startValues.claimFolder = makeClaimFolder(cwd, machine);
if (usesTempFolder) setTempFolder(makeTempFolder());
const line = startLineFor(cloneThisRun, profile ? prepareBuild(profile) : null, buildDirs);

// The ticket's tab, if one is open: ask Herdr, then split its newest pane or open a tab.
function planStart() {
  const attempt = args.attempt === undefined ? undefined : Number(args.attempt);
  if (attempt !== undefined || names.tab.endsWith(' · helm')) return { action: 'tab', label: names.tab };
  const tabs = resultOf(tryHerdr(herdr.tabList({ workspace: ws.workspace })))?.tabs;
  const agents = resultOf(tryHerdr(herdr.agentList()))?.agents;
  if (!Array.isArray(tabs) || !Array.isArray(agents)) return { action: 'tab', label: names.tab };
  const layouts = {};
  for (const t of tabs) {
    const a = agents.find((x) => x.tab_id === t.tab_id);
    const panes = a ? resultOf(tryHerdr(herdr.paneLayout({ pane: a.pane_id })))?.layout?.panes : null;
    if (Array.isArray(panes)) layouts[t.tab_id] = panes;
  }
  return planTab({ attempt, label: names.tab, what: ticketInfo?.what ?? name, tabs, agents, layouts, floor: args['min-pane'] === undefined ? undefined : parseMinPane(args['min-pane']) });
}

let tab = null;
const startPlan = planStart();
if (startPlan.say) console.log(`dispatch: ${startPlan.say}`);
if (startPlan.action === 'split') {
  const beforeIds = resultOf(tryHerdr(herdr.paneLayout({ pane: startPlan.pane })))?.layout?.panes?.map((p) => p.pane_id);
  const before = Array.isArray(beforeIds) && beforeIds.length ? new Set(beforeIds) : null;
  const out = tryHerdr(herdr.paneSplit({ pane: startPlan.pane, direction: startPlan.direction, ratio: startPlan.ratio, cwd, env: startEnv }));
  let pane = out === null ? null : readPaneSplit(out);
  if (out !== null && !pane && before) {
    // Adopt an id only when the layout shows exactly one new pane; never guess.
    const after = resultOf(tryHerdr(herdr.paneLayout({ pane: startPlan.pane })))?.layout?.panes?.map((p) => p.pane_id) ?? [];
    const fresh = after.filter((id) => !before.has(id));
    pane = fresh.length === 1 ? fresh[0] : null;
  }
  if (pane) {
    tab = { tab: startPlan.tab, pane };
    console.log(`dispatch: split pane ${startPlan.pane} ${startPlan.direction} in tab ${names.tab}.`);
  } else {
    console.log(`dispatch: herdr refused the split of pane ${startPlan.pane}; opening a new tab instead.`);
  }
}
if (!tab) {
  tab = readTabCreate(runHerdr(herdr.tabCreate({ workspace: ws.workspace, cwd, label: startPlan.action === 'tab' ? startPlan.label : names.tab, env: startEnv })));
  if (!tab) failCall('herdr tab create gave no tab and pane id; nothing was started.');
}
// What this start made on the target, so a failure before launch can close it through the same prefix.
made = tab.pane;
if (relief) relief.made = { pane: tab.pane, agent: names.agent, placed: machine, work: briefPath };
if (!paneInWorkspace(tab.pane, ws.workspace)) {
  failCall(`herdr put pane ${tab.pane} outside workspace ${ws.workspace}; nothing was started.${relief ? '' : ` Close tab ${tab.tab} by hand.`}`);
}
// The call is assigned: one open line, written before anything launches. Its staffing fields are the
// row's harness, model, provider and rung only; the row's subscription or account name is never logged.
opened = { id: callId, time: now(), caller: decision.caller, callee: args.role, ticket: ticketRef, depth: callerDepth, turns: callerTurns, name, result: null, model: picked.row.model, provider: picked.row.provider, pane: tab.pane, agent: names.agent, machine: machine ?? 'local', harness: picked.row.harness, rung: picked.row.rung, host, branch: callBranch, effort,
  cwd, row: picked.index + 1, ...(relief ? { relieves: relief.old.id, work: briefPath } : {}) };
appendCallLine(opened);
writeClaimFor();
runHerdr(herdr.paneRename({ pane: tab.pane, label }));
runHerdr(herdr.paneRun({ pane: tab.pane, line }));
folderInUse = true;
const launchedAt = Date.now();
// A launched successor is never closed: its pane shows why it failed.
if (relief) made = null;
// The run step succeeded: the started mark, one more line on the same id. A call with no such line
// was assigned and never launched.
const started = startedLine(opened);
appendCallLine(started);
const naming = nameAgent(tab.pane, names.agent, args.attempt === undefined ? earlier + 1 : 1);
const unseen = naming.unseen !== undefined;
if (!unseen) names.agent = naming.agent;
if (names.agent !== opened.agent) {
  appendCallLine({ ...started, time: now(), agent: names.agent });
}

// Match the dialog first. Check the actual target and permission before sending keys.
function handleTrust() {
  const trust = adapter.trust;
  const decision = decideTrust({ trust, role: args.role, clone: cloneThisRun && mayAnswer(false), projectFolder: true });
  if (!decision.watch) return;
  const entries = Array.isArray(trust) ? trust : [trust];
  let after = 0;
  const limit = Number(env.DISPATCH_TRUST_WAIT_MS) > 0 ? Number(env.DISPATCH_TRUST_WAIT_MS) : 10000;
  const deadline = Date.now() + limit;
  const judgePane = () => {
    const res = spawnSync(herdrBin, hv(herdr.paneRead({ pane: tab.pane, lines: 60 })), { encoding: 'utf8', env: cleanEnv });
    return judgeTrustPane({ text: res.status === 0 ? res.stdout : '', trust, decision, after });
  };
  let verdict = judgePane();
  for (;;) {
    if (verdict.action === 'manual') {
      console.log(`dispatch: trust prompt ${verdict.position} is waiting in pane ${tab.pane}, left for the pane's owner (${entries[verdict.position - 1].text}).`);
      return;
    }
    const folder = verdict.action === 'answer' && eligibleFolder();
    // The folder check takes time, so the pane is read again right before the keys go: they are for this prompt only.
    const current = folder ? judgePane() : verdict;
    if (folder && (current.action !== 'answer' || current.position !== verdict.position || current.keys.join(' ') !== verdict.keys.join(' '))) {
      console.log(`dispatch: trust prompt ${verdict.position} in pane ${tab.pane} changed before it was answered; no keys were sent.`);
      if (current.action === 'manual' || current.action === 'report') {
        verdict = current;
        continue;
      }
    } else if (folder && mayAnswer(folder.needsGrant)) {
      // Permission is checked last: it can be withdrawn during the pane reads.
      const sent = spawnSync(herdrBin, hv(herdr.paneSendKeys({ pane: tab.pane, keys: verdict.keys })), { encoding: 'utf8', env: cleanEnv });
      if (sent.error || sent.status !== 0) {
        console.log(`dispatch: trust prompt ${verdict.position} in pane ${tab.pane} was NOT answered (herdr pane send-keys failed: ${((sent.stderr || sent.error?.message) ?? '').trim().replace(/\s+/g, ' ')}). Pane's last lines:\n${verdict.lines}`);
        return;
      }
      console.log(`dispatch: answered the trust prompt ${verdict.position} in pane ${tab.pane} (${folder.why}) with ${verdict.keys.join(' ')}.`);
      after = verdict.position;
      if (!entries.slice(after).some(entry => entry.kind === 'prompt')) return;
    } else if (verdict.action !== 'none') {
      console.log(`dispatch: trust prompt in pane ${tab.pane} left for the captain (${verdict.action === 'answer' ? 'the folder does not qualify for automatic trust' : 'no checked answer for this prompt and folder'}). Pane's last lines:\n${verdict.lines}`);
      return;
    }
    if (Date.now() >= deadline) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, AGENT_POLL_MS);
    verdict = judgePane();
  }
}
// The successor is up. Wait until it has read its brief, stop the old helmsman, then give the successor the wave, in
// that order. Herdr closes by pane id, so who holds a pane is looked at again right before. It sends no key.
function handOver() {
  const { old, made: next } = relief;
  next.agent = names.agent;
  const limit = Number(env.DISPATCH_READY_WAIT_MS) > 0 ? Number(env.DISPATCH_READY_WAIT_MS) : 90000;
  const stuck = (state) => failCall(`the successor ${next.agent} read its brief, but Herdr says it is ${state}, so it does not wait for the wave.`);
  // The successor must hold its pane, and its turn must still run: once that has ended, or waits on a question, it
  // would never look for its go. Both are read from one answer of Herdr. Gives the state that rules it out, if any.
  const settled = () => {
    const agent = askHerdr(machine, herdr.agentGet({ target: next.agent }))?.result?.agent;
    if (agent?.name !== next.agent || agent.pane_id !== next.pane) failCall(`the successor ${next.agent} no longer holds pane ${next.pane}.`);
    return ['idle', 'done', 'blocked'].find((s) => s === agent.agent_status);
  };
  const stillWaits = () => { const ended = settled(); if (ended) stuck(ended); };
  let state = null;
  for (;;) {
    const left = launchedAt + limit - Date.now();
    if (left <= 0 && state) stuck(state);
    if (left <= 0) failCall(`the successor ${next.agent} did not answer from its brief within ${limit / 1000} seconds of its launch.`);
    const text = herdrOn(machine, herdr.paneRead({ pane: next.pane, lines: 200 }), left);
    // The status lookup takes time of its own, so the deadline is checked again after it.
    if (Date.now() < launchedAt + limit && answered(text, standbyCode) && !(state = settled()) && Date.now() < launchedAt + limit) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, AGENT_POLL_MS);
  }
  // The line it signed is on record before its pane goes. Its call stays open until then, since the pane cap counts
  // open calls: a relief that fails here must not free the place of a pane that is still open.
  if (relief.line !== old.line) appendCallLine(old.result === null ? { ...old, time: now(), signed: relief.line } : resultLine(old, relief.line, undefined, readUsage(old)));

  state = lookAt(askHerdr, old);
  let saved = relief.gone; // before this call: --log-result or an earlier relief closed it
  if (state === 'there') {
    saved = saveText(old, old.placed, () => lookAt(askHerdr, old) === 'there');
    stillWaits();
    state = lookAt(askHerdr, old);
  }
  if (state === 'there') {
    relief.end = `${old.agent} was not seen to stop, and its successor has no work. Fix the cause and run the same command again.`;
    if (saved && herdrOn(old.placed, herdr.paneClose({ pane: old.pane })) !== null) state = lookAt(askHerdr, old);
    if (state !== 'gone') failCall(`could not see ${old.agent} stop, so its successor gets no work.`);
  }
  if (state !== 'gone') failCall(`pane ${old.pane} and agent ${old.agent} no longer match in Herdr, so nothing was closed.`);
  if (old.result === null) appendCallLine(resultLine(old, relief.line, undefined, readUsage(old)));
  if (!saved) {
    relief.end = `${old.agent} is gone, and its successor has no work. To go on without that text, run the same command again.`;
    failCall(`${old.agent} went away before its text could be saved.`);
  }
  relief.end = `${old.agent} is stopped, but its successor has no work. Run the same command again.`;
  stillWaits();
  relief.end = null;
  let given = true;
  try {
    if (machine) given = runSsh(`: > ${shellQuote(goFile(next.work))}`).status === 0;
    else fs.writeFileSync(goFile(next.work), '');
  } catch { given = false; }
  if (!given) {
    appendCallLine({ ...started, time: now(), agent: next.agent, offered: now() });
    // Said last, after the lines of a start: the command to run is what the caller must act on.
    relief.made = null;
    relief.end = `${old.agent} is stopped, but the file that gives ${next.agent} the wave could not be made. Do not run this again; within 5 minutes, make it with:\n  ${typedGo(next.work, machine ? machineTarget(machine, savedMachineList()).target : null)}`;
    process.exitCode = 1;
    return;
  }
  appendCallLine({ ...started, time: now(), agent: next.agent, given: now() });
  console.log(`dispatch: relieve: stopped ${old.agent}; its successor ${next.agent} has the wave.`);
}
if (!interactiveTrust()) await askTrust();
if (!unseen) handleTrust();
if (relief) {
  if (unseen) failCall(`Herdr saw no agent in the successor's pane ${tab.pane} after ${naming.limit / 1000} s: ${naming.unseen}`);
  handOver();
}
const outcome = relief ? { verdict: 'started' } : unseen ? { verdict: 'unseen' } : watchStart(tab.pane);
const startedAs = `${names.tab} (${label}, agent ${names.agent}) in pane ${tab.pane} (workspace ${ws.workspace})`;
const records = `brief ${briefPath}; call ${callLogFile}`;
if (outcome.verdict === 'started') console.log(`dispatch: started ${startedAs}; ${records}`);
else if (unseen) {
  // nameAgent has printed the pane's last lines when Herdr said there is no agent.
  console.log(`dispatch: sent, not confirmed: ${names.tab} (${label}) in pane ${tab.pane} (workspace ${ws.workspace}). Herdr saw no agent there after ${naming.limit / 1000} s, so agent name ${names.agent} was not set: ${naming.unseen}. Look at its pane; the call stays open; ${records}`);
} else {
  console.log(paneText(tab.pane));
  if (outcome.verdict === 'gone') {
    folderInUse = false;
    failCall(`the agent in pane ${tab.pane} is gone: its harness exited after the start line was sent.`);
  }
  if (outcome.verdict === 'blocked') console.log(`dispatch: ${startedAs} waits at a box and is not working. Its pane needs an answer; the call stays open; ${records}`);
  else {
    const saw = outcome.state === 'none' ? 'Herdr gave no state for the agent' : `the agent last read ${outcome.state} after ${outcome.limit / 1000} s`;
    console.log(`dispatch: sent, not confirmed: ${startedAs}. ${saw}. Look at its pane; the call stays open; ${records}`);
  }
}

// Relay the callee's last DONE or NEEDS line to the caller's pane. A detached child that
// outlives dispatch. A DISPATCH_HERDR test stub never gets a real relay unless DISPATCH_RELAY=1 asks.
if (!env.HERDR_PANE_ID) {
  console.error('dispatch: no HERDR_PANE_ID, so no caller pane to relay the callee\'s last line to; the caller must watch the callee itself.');
} else if (!env.DISPATCH_HERDR || env.DISPATCH_RELAY === '1') {
  const sidecar = gitDir === null ? null : path.join(gitDir, 'relays', `${relayName(names.agent, callId)}.last`);
  if (sidecar !== null) {
    const relay = [process.execPath,
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'relay-result.mjs'),
      '--agent', tab.pane, '--callee', names.agent, '--caller', env.HERDR_PANE_ID, '--caller-name', decision.caller ?? 'captain', '--depth', String(callerDepth), '--sidecar', sidecar, '--role', args.role, '--name', name, '--call', callId, '--log', callLogFile, '--herdr', herdrBin, ...(kit ? ['--adapters', kit.adaptersDir] : []), ...(machine ? ['--machine', machine] : []),
    ];
    // The relay takes a pane with no agent for a gone one. So for an agent not seen yet, a shell first waits up to
    // 10 minutes for it and gives it the name the log holds, then becomes the relay, which says so if it never came.
    const [command, ...rest] = unseen ? ['sh', '-c', `herdr=$1 pane=$2 name=$3 n=0; shift 3
      until "$herdr" agent get "$pane" >/dev/null 2>&1 || [ $n -ge 600 ]; do n=$((n+1)); sleep 1; done
      "$herdr" agent rename "$pane" "$name" >/dev/null 2>&1; exec "$@"`, 'sh', herdrBin, tab.pane, names.agent, ...relay] : relay;
    const child = spawn(command, rest, { detached: true, stdio: 'ignore', env: cleanEnv });
    child.unref();
  }
}
