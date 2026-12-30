#!/usr/bin/env node
// Thin CLI wrapper around staffing.mjs.
// Usage: node scripts/check-staffing.mjs [path/to/staffing.json]
// Defaults to the repo's staffing file: docs/agents/staffing.json installed, kit/docs/agents/staffing.json in the kit source tree. Prints each problem; exits 0 if clean, 1 otherwise.
// Warnings go to stderr and do not change the exit code.
// Reads the machine overlay from the git common directory when present (never tracked)
// and says where it looked; prints each machine's limit and each row's note or warn.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseStaffing, mergeMachineOverlay } from './staffing.mjs';
import { resolveKit } from './kit-paths.mjs';

function defaultFile() {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  try {
    return path.relative(process.cwd(), resolveKit({ gitTop: top.status === 0 ? top.stdout.trim() : undefined }).staffingFile) || '.';
  } catch (err) {
    console.error(`cannot read docs/agents/staffing.json: ${err.message}`);
    process.exit(1);
  }
}
const file = process.argv[2] ?? defaultFile();
let text;
try {
  text = fs.readFileSync(file, 'utf8');
} catch (err) {
  console.error(`cannot read ${file}: ${err.message}`);
  process.exit(1);
}

// The overlay lives in the git common directory, beside the saved briefs, so worktrees
// share it and git never sees it.
const dir = path.dirname(path.resolve(file));
const commonDir = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: dir, encoding: 'utf8' });
const overlayPath = commonDir.status === 0
  ? path.resolve(dir, commonDir.stdout.trim(), 'machine-overlay.json')
  : null;

const { staffing, errors, warnings } = parseStaffing(text);

const overlayErrors = [];
if (overlayPath === null) {
  console.log('machine overlay: not inside a git repository, so no overlay; every row is local');
} else if (fs.existsSync(overlayPath)) {
  let overlayText;
  let overlay;
  try {
    overlayText = fs.readFileSync(overlayPath, 'utf8');
    overlay = JSON.parse(overlayText);
  } catch (err) {
    overlayErrors.push(`machine overlay at ${overlayPath} is not valid JSON: ${err.message}`);
  }
  if (overlay !== undefined) {
    const merged = mergeMachineOverlay(staffing, overlay, overlayPath);
    overlayErrors.push(...merged.errors);
    const mapped = Object.keys(overlay?.lanes ?? {}).length;
    console.log(`machine overlay: ${overlayPath} (${mapped} lane${mapped === 1 ? '' : 's'} mapped; every other row is local)`);
    if (merged.errors.length === 0) {
      const labels = Object.values(merged.staffing?.roles ?? {}).flat().map((r) => r?.machine).filter(Boolean);
      for (const label of new Set([...labels, ...Object.keys(merged.machines)])) {
        const max = merged.machines[label]?.maxPerModel;
        const from = max === undefined ? 'the default; set maxPerModel for it in the machine overlay to raise it' : 'maxPerModel';
        console.log(`machine ${label}: ${max ?? 1} run${(max ?? 1) === 1 ? '' : 's'} of one model at once (${from}); a row's own maxConcurrent wins`);
      }
    }
  }
} else {
  console.log(`machine overlay: looked in ${overlayPath}, none there; every row is local`);
}

if (staffing?.roles) {
  for (const [role, rows] of Object.entries(staffing.roles)) {
    if (!Array.isArray(rows)) continue;
    rows.forEach((r, i) => {
      if (typeof r?.note === 'string' && r.note !== '') console.log(`${file}: ${role}[${i}] note: ${r.note}`);
      if (typeof r?.warn === 'string' && r.warn !== '') console.log(`${file}: ${role}[${i}] warn: ${r.warn}`);
    });
  }
}

for (const w of warnings) console.error(`${file}: warning: ${w}`);
if (errors.length + overlayErrors.length === 0) {
  console.log(`${file}: ok`);
} else {
  for (const e of errors) console.error(`${file}: ${e}`);
  // Not under the staffing file's name: a label belongs in the overlay, never in that committed file.
  for (const e of overlayErrors) console.error(e);
  process.exit(1);
}
