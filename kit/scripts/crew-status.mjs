#!/usr/bin/env node
// crew-status <state> [blocked-on=<ticket|role|thing>] [<one line of text>]
// Writes one claim about the calling agent's own state: one line appended to that agent's
// own file in the claim folder of the git common directory, beside the call log.
// Thin wrapper: claims.mjs decides and builds the line; this file reads the environment
// (NAKAMA_CALL_ID and NAKAMA_AGENT, set by dispatch in the pane) and appends.
// With no call id the line is written unbound.

import fs from 'node:fs';
import path from 'node:path';
import { repoDirs, refreshAfterWrite } from './crew-board.mjs';
import { appendLine } from './append-line.mjs';
import { CLAIMS_DIR, USAGE, parseStatusArgs, buildClaim, claimFileName } from './claims.mjs';

const env = process.env;

function fail(text) {
  console.error(text);
  process.exit(1);
}

const argv = process.argv.slice(2);
if (argv[0] === '--help' || argv[0] === '-h') {
  console.log(USAGE);
  process.exit(0);
}

const parsed = parseStatusArgs(argv);
if (parsed.error) fail(`crew-status: ${parsed.error}\n${USAGE}`);

// The git common directory, so every worktree of one repo writes to the same folder.
const dirs = repoDirs(process.cwd());
if (!dirs) fail('crew-status: not inside a git repository. Run it from the repo or one of its worktrees.');
const dir = path.join(dirs.commonDir, CLAIMS_DIR);

const call = env.NAKAMA_CALL_ID || null;
const agent = env.NAKAMA_AGENT || null;
const line = buildClaim({ ...parsed.claim, call, agent, time: new Date().toISOString() });
const file = path.join(dir, claimFileName(agent));

try {
  fs.mkdirSync(dir, { recursive: true });
  // Append only: one write per claim, never a rewrite of the file.
  appendLine(file, line);
} catch (e) {
  fail(`crew-status: could not write the claim to ${file}: ${e.message}`);
}

refreshAfterWrite('crew-status', dirs.root, dirs.commonDir, call, env.NAKAMA_LAUNCHER_ROOT);

const { state, blockedOn } = parsed.claim;
const what = blockedOn === null ? state : `${state} on ${blockedOn}`;
console.log(`crew-status: claimed ${what}${call === null ? ' (unbound: no NAKAMA_CALL_ID in the environment)' : ''}`);
