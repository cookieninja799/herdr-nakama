// Lists the panes of this repo, one line each: pane id, name, status.
//
//   node scripts/own-panes.mjs
//
// This repo is the one the current folder is in, with its worktrees and the local clones
// dispatch recorded (dispatch-clones.json, machine null). A pane belongs by the folder it
// works in. Nothing else Herdr returned is ever printed: the title or folder of another
// repo's pane must not reach the agent that reads this. So every error is a fixed line.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// GIT_DIR and its like would answer for another repo than the folder's.
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !key.startsWith('GIT_') || key === 'GIT_CEILING_DIRECTORIES'));

/** The real path of the git common folder of `folder`, or null when git names none. */
function commonDir(folder) {
  const run = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: folder, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (run.status !== 0) return null;
  try { return fs.realpathSync(path.resolve(folder, run.stdout.replace(/\n$/, ''))); } catch { return null; }
}

/** The git folders of the recorded local clones. A clone counts only while it holds the mark dispatch
 *  gave it, so a folder that was since reused, or lost its repo, adds nothing. */
function cloneGitDirs(common) {
  let records;
  try { records = JSON.parse(fs.readFileSync(path.join(common, 'dispatch-clones.json'), 'utf8')); } catch { return []; }
  if (!Array.isArray(records)) return [];
  return records.flatMap((record) => {
    if (!record || record.machine != null || typeof record.folder !== 'string' || !path.isAbsolute(record.folder)) return [];
    const dir = path.join(record.folder, '.git');
    try {
      return fs.readFileSync(path.join(dir, 'dispatch-clone'), 'utf8') === record.id ? [fs.realpathSync(dir)] : [];
    } catch { return []; }
  });
}

/** Herdr's agent list, or null when it did not give one. */
function agentList() {
  const run = spawnSync('herdr', ['agent', 'list'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) return null;
  try {
    const agents = JSON.parse(run.stdout)?.result?.agents;
    return Array.isArray(agents) ? agents : null;
  } catch { return null; }
}

const field = (value) => (typeof value === 'string' && value ? value.replace(/[\s\p{Cc}]+/gu, ' ') : '-');

function fail(why) {
  process.stderr.write(`own-panes: ${why} No pane is listed. Do not run a bare \`herdr agent list\` instead.\n`);
  process.exitCode = 1;
}

function main() {
  const common = commonDir(process.cwd());
  if (common === null) return fail('cannot tell which repo this folder is in: run it from the main checkout.');
  const agents = agentList();
  if (agents === null) return fail('could not read Herdr\'s agent list. If the sandbox hides Herdr, run this same command outside it, asking as your harness does.');
  const ours = new Set([common, ...cloneGitDirs(common)]);
  const lines = agents.filter((agent) => {
    const folder = agent?.foreground_cwd || agent?.cwd;
    return typeof folder === 'string' && path.isAbsolute(folder) && ours.has(commonDir(folder));
  }).map((agent) => `${field(agent.pane_id)} ${field(agent.name)} ${field(agent.agent_status)}\n`);
  process.stdout.write(lines.join(''));
}

// A stack trace can quote what was read.
try { main(); } catch { fail('it could not finish.'); }
