#!/usr/bin/env node
// The helmsman runs this at turn boundaries. Only a reading below the mark
// clears a previous warning, even if a later check finds no usable reading.
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { mark: { type: 'string', default: '180000' } } });
const mark = Number(values.mark);
if (!Number.isSafeInteger(mark) || mark <= 0) {
  console.error('context-size: --mark needs a positive integer');
  process.exit(2);
}

function newestNamed(dir, matches) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  let newest;
  for (const entry of entries) {
    const file = join(dir, entry.name);
    let candidate;
    if (entry.isDirectory()) candidate = newestNamed(file, matches);
    else if (entry.isFile() && matches(entry.name)) {
      try {
        candidate = { file, time: statSync(file).mtimeMs };
      } catch {
        continue; // A session may have moved during the scan.
      }
    }
    if (candidate && (!newest || candidate.time > newest.time)) newest = candidate;
  }
  return newest;
}

function lastSize(file, tokens) {
  let lines;
  try {
    lines = readFileSync(file, 'utf8').split('\n');
  } catch {
    return;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    let row;
    try {
      row = JSON.parse(lines[i]);
    } catch {
      continue; // The last row may still be in flight.
    }
    const count = tokens(row);
    if (Number.isSafeInteger(count) && count >= 0) return count;
  }
}

async function currentSession() {
  const installed = new URL('./adapters/', import.meta.url);
  const base = existsSync(installed) ? installed : new URL('../adapters/', import.meta.url);
  // Try readers in stable order when a nested session inherits two IDs.
  for (const name of readdirSync(base).sort()) {
    const reader = new URL(`${name}/context-size.mjs`, base);
    if (!existsSync(reader)) continue;
    const adapter = await import(reader);
    const session = adapter.session();
    if (!session) continue;
    const found = newestNamed(session.root, session.matches);
    if (found) return { key: `${name}-${session.id}`, size: lastSize(found.file, adapter.tokens) };
  }
}

const fmt = n => n >= 1000 && n % 1000 === 0 ? `${n / 1000}k` : String(n);

function report({ key, size } = {}) {
  if (size === undefined) {
    console.log('context size is not recorded here');
    return;
  }
  console.log(`context ${fmt(size)} (mark ${fmt(mark)})`);
  const state = join(tmpdir(), `nakama-context-${encodeURIComponent(key)}.warned`);
  if (size < mark) {
    rmSync(state, { force: true });
    return;
  }
  try {
    writeFileSync(state, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST') return;
    throw error;
  }
  console.log(`time to hand over: context ${fmt(size)} is at or over the mark ${fmt(mark)}`);
}

report(await currentSession());
