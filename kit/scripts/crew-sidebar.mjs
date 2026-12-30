#!/usr/bin/env node
// The sidebar tokens command: prints a suggested
// `[ui.sidebar.agents]` section for the Herdr sidebar, built only from the
// built-in Agent tokens the Herdr v0.9.5 config reference lists, with one comment
// line per board lane saying which Herdr `state_text` value it corresponds to (or
// that the lane has no Herdr state of its own). It is opt-in advice: it does NOT
// edit the Herdr config and writes no file anywhere. Everything goes to stdout.
//
// Before printing the rows it checks the installed Herdr version, because the row
// layouts need Herdr 0.7.4 or newer: below that it warns the version ignores them;
// when Herdr is missing or its version output does not match `herdr MAJOR.MINOR.PATCH`
// it says it cannot confirm. Only the version comparison comes out: never a program
// path, a hostname, a user name or a home path.
//
// The lane names are not a second hard-coded list here: they are read from the
// reconciler's LANES, so the comments always match the board.

import { spawnSync } from 'node:child_process';
import { findOnPath } from './on-path.mjs';
import { LANES } from './reconcile.mjs';

// The minimum Herdr version whose release notes carry these row layouts.
const MIN_ROW_LAYOUT = [0, 7, 4];

// What each board lane means in Herdr terms. A lane with no Herdr state of its own
// says so; a lane with a matching state names the `state_text` value.
const LANE_HERDR = {
  waiting: 'no Herdr state of its own: a call waiting on the captain',
  blocked: 'corresponds to the Herdr state_text "blocked"',
  working: 'corresponds to the Herdr state_text "working"',
  stalled: 'no Herdr state of its own: a pane Herdr reads "idle" past the grace period',
  queued: 'no Herdr state of its own: a ticket waiting for an agent',
  done: 'corresponds to the Herdr state_text "done"',
};

const NO_STATE_NOTE = 'no Herdr state of its own';

// The version of the program as `[major, minor, patch]`, or null when Herdr is not
// found, the run fails or times out, or the output does not match the pattern
// `herdr MAJOR.MINOR.PATCH` (a preview build prints something else, which is an
// unreadable version, never a reason to guess). Runs the program the PATH found
// with a short timeout, as machine-facts does.
function herdrVersion(exe) {
  let res;
  try {
    res = spawnSync(exe, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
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
  const match = /^herdr (\d+)\.(\d+)\.(\d+)/.exec(line);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

// Is `version` at least `min`? Two triples of numbers compared element by element.
function atLeast(version, min) {
  for (let i = 0; i < min.length; i += 1) {
    if (version[i] !== min[i]) return version[i] > min[i];
  }
  return true;
}

const lines = [
  '# crew-sidebar: a suggested [ui.sidebar.agents] section for the Herdr sidebar.',
  '# This command does not edit the Herdr config and it writes no file anywhere:',
  '# it prints this snippet to stdout and nothing else. If you want these rows,',
  '# copy them into your own Herdr config yourself.',
  '# A board lane cannot select sidebar rows: there is no token for a lane, so the',
  '# rows below cannot follow the lanes. One line per board lane, and the Herdr',
  '# state_text value it corresponds to:',
];
for (const lane of LANES) {
  lines.push(`# ${lane}: ${LANE_HERDR[lane] ?? NO_STATE_NOTE}`);
}

// The version check comes before the rows, so the warning sits with the advice.
const exe = findOnPath('herdr').file;
const version = exe ? herdrVersion(exe) : null;
if (version && atLeast(version, MIN_ROW_LAYOUT)) {
  // At least 0.7.4: the rows print with no warning.
} else if (version) {
  lines.push(
    `# warning: the installed Herdr (${version.join('.')}) is older than ${MIN_ROW_LAYOUT.join('.')},`,
    '# so it ignores these rows.',
  );
} else {
  lines.push(
    `# cannot confirm: Herdr is missing or its version could not be read, so this kit`,
    `# cannot confirm the installed version supports these rows (needs ${MIN_ROW_LAYOUT.join('.')} or newer).`,
  );
}

lines.push(
  '[ui.sidebar.agents]',
  'rows = [["state_icon", "state_text", "machine", "workspace", "tab"], ["agent"]]',
);

console.log(lines.join('\n'));