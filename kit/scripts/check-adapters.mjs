#!/usr/bin/env node
// Fails when a harness named in the staffing file has no adapter. Names no harness itself.
// Usage: node scripts/check-adapters.mjs [staffing.json] [adapters-dir]
// Defaults: the repo's staffing file and adapters directory, installed (docs/agents/...) or in the kit source tree (kit/...).
// An adapter is <dir>/<harness>/adapter.json.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseStaffing } from './staffing.mjs';
import { resolveKit } from './kit-paths.mjs';

/** Harness ids named by staffing rows that `hasAdapter` rejects, each once. */
export function missingAdapters(staffing, hasAdapter) {
  const named = new Set();
  for (const rows of Object.values(staffing.roles ?? {})) for (const row of rows) named.add(row.harness);
  return [...named].filter((h) => !hasAdapter(h));
}

export const GUARD_KINDS = ['hooks', 'settings', 'start-line'];
export const TOOL_SET_NAMES = ['read-only', 'review', 'review-headless', 'build', 'coordinate'];
export const TRUST_KINDS = ['none', 'flag', 'prompt'];

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

function validateToolSets(guard, toolSets, problems) {
  const required = guard === 'settings' || guard === 'start-line';
  if (toolSets === undefined) {
    if (required) problems.push(`needs toolSets (required for guard "${guard}"; known: ${TOOL_SET_NAMES.join(', ')})`);
    return;
  }
  if (!isPlainObject(toolSets)) {
    problems.push(`toolSets must be an object mapping tool set names (${TOOL_SET_NAMES.join(', ')})`);
    return;
  }
  const keys = Object.keys(toolSets);
  if (required && keys.length === 0) {
    problems.push(`needs toolSets (at least one of ${TOOL_SET_NAMES.join(', ')} for guard "${guard}")`);
    return;
  }
  for (const [name, entry] of Object.entries(toolSets)) {
    if (!TOOL_SET_NAMES.includes(name)) {
      problems.push(`toolSets has unknown name "${name}" (known: ${TOOL_SET_NAMES.join(', ')})`);
      continue;
    }
    const isArgs = isStringArray(entry);
    const isHeadlessBase = isPlainObject(entry)
      && entry.headless === true
      && isStringArray(entry.args)
      && (entry.command === undefined || isText(entry.command));
    if (isHeadlessBase && !isText(entry.reason)) {
      problems.push(`toolSets.${name} is a headless start object and needs a non-blank reason (for example: trust prompt, tool guard, output shape or quota read)`);
    } else if (!isArgs && !isHeadlessBase) {
      problems.push(`toolSets.${name} must be an array of argument strings or a headless start object ({ headless: true, reason: "...", args: [...] })`);
    }
  }
}

export const USAGE_FIELDS = ['tokens', 'costUsd', 'quotaPct'];

/**
 * Problems with the optional visibility fields (usage, passesEnv, herdrState, inputBox). Pure.
 * A field that is absent or null is unknown, which lowers trust and is never a problem.
 * A field that is present must be well-formed, so no reader acts on a value it cannot read.
 */
export function visibilityFieldProblems(adapter) {
  const problems = [];
  const given = (v) => v !== undefined && v !== null;
  const { usage, passesEnv, herdrState, inputBox } = adapter ?? {};
  if (given(usage)) {
    const shape = usage.shape;
    const shapeOk = isPlainObject(shape)
      && Object.keys(shape).length > 0
      && Object.entries(shape).every(([k, v]) => USAGE_FIELDS.includes(k) && isText(v));
    const ok = isPlainObject(usage) && isText(usage.command) && (usage.args === undefined || isStringArray(usage.args)) && shapeOk;
    const quotaOnly = usage.quota !== undefined && [usage.command, usage.args, shape].every(v => v === undefined);
    if (usage.quota !== undefined) {
      const entries = isPlainObject(usage.quota) ? Object.entries(usage.quota) : [];
      if (!entries.length) problems.push('usage.quota needs a provider and a read');
      for (const [provider, read] of entries) {
        const keys = ['usedPct', 'leftPct', 'leftFraction'].filter(k => read?.[k] !== undefined);
        if (!isText(provider) || !isPlainObject(read) || !isText(read.command)
            || (read.args !== undefined && !isStringArray(read.args))
            || keys.length !== 1 || !isText(read[keys[0]]) || !read[keys[0]].split('.').every(isText)
            || (read.bucketKey !== undefined && !isText(read.bucketKey))
            || Object.keys(read).some(k => !['command', 'args', 'bucketKey', ...keys].includes(k))) {
          problems.push(`usage.quota.${provider} needs command, optional string args and one dotted key (usedPct, leftPct or leftFraction)`);
        }
      }
    }
    if (!ok && !quotaOnly) {
      problems.push(`usage must be an object with command, optional args (list of strings) and shape (at least one of ${USAGE_FIELDS.join(', ')}, each naming an output key); leave usage out when unknown`);
    }
  }
  if (given(passesEnv) && typeof passesEnv !== 'boolean') {
    problems.push('passesEnv must be true or false; leave passesEnv out when unknown');
  }
  if (given(herdrState)) {
    const ok = isPlainObject(herdrState)
      && isText(herdrState.checked)
      && isText(herdrState.note)
      && (herdrState.herdrVersion === undefined || isText(herdrState.herdrVersion));
    if (!ok) {
      problems.push('herdrState must be an object with checked (the date of the real-pane check), note (what was seen) and optional herdrVersion; leave herdrState out when unknown');
    }
  }
  if (given(inputBox)) {
    const isRegex = (v) => { if (!isText(v)) return false; try { new RegExp(v); return true; } catch { return false; } };
    const ok = isPlainObject(inputBox)
      && isText(inputBox.herdrAgent)
      && isRegex(inputBox.boxLine)
      && isRegex(inputBox.emptyLine)
      && isText(inputBox.checked)
      && isText(inputBox.note)
      && (inputBox.herdrVersion === undefined || isText(inputBox.herdrVersion));
    if (!ok) {
      problems.push('inputBox must be an object with herdrAgent (the agent kind Herdr reports), boxLine and emptyLine (one-line regexes for the input box row, and for that row when empty), checked (the date of the real-pane check), note and optional herdrVersion; leave inputBox out when unknown');
    }
  }
  return problems;
}

/** A hyphen or two that begins a word: a command-line flag. A hyphen inside a word does not match. */
export const COMMAND_FLAG = /(?<![\p{L}\p{M}\p{N}-])--?[\p{L}\p{N}]/u;

/**
 * Problems with one adapter's required fields that the existence check cannot see.
 * `visibility` follows `subagents`: a caller that checks subagents itself (the start step's
 * adapterProblems) checks the visibility fields itself too, so a start names each problem once.
 */
export function adapterFieldProblems(adapter, { subagents = true, visibility = subagents } = {}) {
  const problems = [];
  if (subagents && typeof adapter?.subagents !== 'boolean') problems.push('needs subagents (true or false: whether the harness can run subagents)');
  if (!GUARD_KINDS.includes(adapter?.guard)) {
    problems.push(`needs guard (one of ${GUARD_KINDS.join(', ')})`);
  }
  if (adapter?.cloneLimits !== undefined && typeof adapter.cloneLimits !== 'boolean') {
    problems.push('cloneLimits must be a boolean');
  }
  const firstRun = adapter?.firstRun;
  if (firstRun !== undefined && (!Array.isArray(firstRun) || firstRun.some(line =>
    !isText(line) || /[\x00-\x1f\x7f\u2028\u2029]/.test(line) || COMMAND_FLAG.test(line)))) {
    problems.push('firstRun must be a list of nonblank plain lines without command-line flags');
  }
  const starter = adapter?.starter;
  if (starter !== undefined && (!isPlainObject(starter)
    || !Array.isArray(adapter.providers) || !adapter.providers.includes(starter.provider)
    || !isText(starter.builder) || !isText(starter.reviewer) || starter.builder === starter.reviewer
    || !/^\d{4}-\d{2}-\d{2}$/.test(starter.dated))) {
    problems.push('starter needs an allowed provider, distinct builder and reviewer model ids and dated (YYYY-MM-DD)');
  }
  const personal = adapter?.settings?.personal;
  if (personal !== undefined && (!isPlainObject(personal) || !isText(personal.file)
    || personal.file.split('/').some((part) => ['', '.', '..'].includes(part))
    || (personal.plainKeys !== undefined && (!isStringArray(personal.plainKeys) || personal.plainKeys.includes('permissions'))))) {
    problems.push('settings.personal needs file (a plain path from the repo root) and optional plainKeys (a list of top-level keys, never "permissions")');
  }
  validateToolSets(adapter?.guard, adapter?.toolSets, problems);
  const effort = adapter?.effort;
  if (effort !== undefined) {
    if (!isPlainObject(effort) || !isStringArray(effort.args) || effort.args.join(' ').split('{effort}').length !== 2
      || /[{}]/.test(effort.args.join(' ').replace('{effort}', ''))
      || !isStringArray(effort.levels) || !effort.levels.length || !effort.levels.every(l => /^[a-z][a-z0-9-]*$/.test(l))
      || new Set(effort.levels).size !== effort.levels.length
      || (effort.env !== undefined && !(isText(effort.env) && /^[A-Z_]*EFFORT[A-Z_]*$/.test(effort.env)))) {
      problems.push('effort needs args with one {effort} and no other brace, levels (distinct names, lowest first) and optional env (a variable name containing EFFORT)');
    } else if (!Array.isArray(adapter.start?.args) || !adapter.start.args.includes('{toolset}')) {
      problems.push('effort needs {toolset} in start.args: its arguments go right after the tool set');
    }
  }
  if (adapter?.userRules !== undefined && (adapter.userRules !== true || !/^[a-z][a-z0-9-]*$/.test(adapter.harness))) {
    problems.push('userRules needs true and a plain harness name');
  }
  const script = adapter?.coordinateScript;
  if (script !== undefined && (!isText(script) || !/^[a-z0-9-]+\/[a-z0-9-]+\.mjs$/.test(script)
    || !script.startsWith(adapter.harness + '/') || !Array.isArray(adapter.toolSets?.coordinate)
    || !isStringArray(adapter.start?.args) || !adapter.start.args.includes('{toolset}'))) {
    problems.push('coordinateScript needs <harness>/<script>.mjs, toolSets.coordinate arguments and {toolset} in start.args');
  }
  const profile = adapter?.buildProfile;
  const build = adapter?.toolSets?.build;
  const selectsProfile = Array.isArray(build) && build.includes('{buildProfile}');
  if (profile !== undefined || selectsProfile) {
    const component = v => isText(v) && /^[a-zA-Z0-9_.-]+$/.test(v) && v !== '.' && v !== '..';
    if (!selectsProfile || !isStringArray(adapter.start?.args) || !adapter.start.args.includes('{toolset}')) {
      problems.push('buildProfile needs {toolset} in start.args and {buildProfile} in toolSets.build');
    }
    if (!isPlainObject(profile) || !isText(profile.homeEnv) || !/^[A-Z_][A-Z0-9_]*$/.test(profile.homeEnv)
      || !component(profile.homeDir) || !component(profile.prefix) || !component(profile.suffix)
      || !isStringArray(profile.header) || !profile.header.some(isText)
      || !isText(profile.writeEntry) || !profile.writeEntry.includes('{path}')) {
      problems.push('buildProfile needs homeEnv, homeDir, prefix, suffix, header lines and a writeEntry containing {path}');
    }
    const readEntry = profile?.readEntry;
    if (readEntry !== undefined && (!isText(readEntry) || /[\r\n]/.test(readEntry) || readEntry.split('{path}').length !== 2)) {
      problems.push('buildProfile.readEntry needs one line containing one {path}');
    }
    // An added empty alternative matches '', and the match then lists every group.
    const groups = v => { try { return new RegExp(`${v}|`).exec('').length - 1; } catch { return -1; } };
    if (profile?.savedTables !== undefined && !(Array.isArray(profile.savedTables)
      && profile.savedTables.every(t => isPlainObject(t) && isText(t.table) && groups(t.table) >= 0 && isText(t.line) && groups(t.line) > 0))) {
      problems.push('buildProfile.savedTables needs a list of { table, line } regular expressions, with the key of line in a group');
    }
  }
  const list = Array.isArray(adapter?.trust);
  const entries = list ? adapter.trust : [adapter?.trust];
  if (!entries.length) problems.push('trust needs a non-empty list');
  for (const [index, trust] of entries.entries()) {
    const field = list ? `trust[${index + 1}]` : 'trust';
    if (!isPlainObject(trust)) {
      problems.push(`needs ${field} (object with kind: ${TRUST_KINDS.join(', ')} and checkedVersion)`);
      continue;
    }
    if (!TRUST_KINDS.includes(trust.kind)) problems.push(`${field}.kind must be one of ${TRUST_KINDS.join(', ')}`);
    if (!isText(trust.checkedVersion)) problems.push(`${field} needs checkedVersion (harness version checked)`);
    if (trust.kind === 'flag' && !isText(trust.flag)) problems.push(`${field} with kind "flag" needs flag (the per-run argument)`);
    if ('leaveManual' in trust) {
      if (trust.kind !== 'prompt' || typeof trust.leaveManual !== 'boolean') problems.push(`${field}.leaveManual must be a boolean on a prompt`);
      if ('keys' in trust) problems.push(`${field} cannot combine leaveManual and keys`);
    }
    if (trust.kind === 'prompt') {
      if (!isText(trust.text)) problems.push(`${field} with kind "prompt" needs text (prompt text to match)`);
      const keysOk = isText(trust.keys) || (Array.isArray(trust.keys) && trust.keys.length > 0 && trust.keys.every(isText));
      if (trust.leaveManual !== true && !keysOk) problems.push(`${field} with kind "prompt" needs keys (non-empty string or list of strings)`);
    }
  }
  if (!Array.isArray(adapter?.providers) || adapter.providers.length === 0 || !adapter.providers.every(isText)) {
    problems.push('needs providers (non-empty list of provider ids)');
  }
  if (visibility) problems.push(...visibilityFieldProblems(adapter));
  return problems;
}

const PLACEHOLDER_VERSION = /^(unchecked|unknown|tbd|todo|pending|none|n\/a|latest|<[^>]+>)$/i;
const WILDCARD_VERSION = /(?:^|\.)[xX*]$/;
const isPlaceholderVersion = (v) => isText(v) && (PLACEHOLDER_VERSION.test(v.trim()) || WILDCARD_VERSION.test(v.trim()));

/** Non-fatal warnings for one adapter (e.g. a placeholder trust.checkedVersion). */
export function adapterWarnings(adapter) {
  const warnings = [];
  const list = Array.isArray(adapter?.trust);
  const entries = list ? adapter.trust : [adapter?.trust];
  for (const [index, entry] of entries.entries()) {
    const v = entry?.checkedVersion;
    if (isPlaceholderVersion(v)) {
      const field = list ? `trust[${index + 1}]` : 'trust';
      warnings.push(`${field}.checkedVersion "${v}" is a placeholder; verify on a real version`);
    }
  }
  return warnings;
}

/** Why a row's effort is not one its adapter can pass on, or null. An adapter without the field ignores any effort. */
export function rowEffortProblem(adapter, row) {
  const levels = adapter?.effort?.levels;
  if (row?.effort === undefined || !Array.isArray(levels) || levels.includes(row.effort)) return null;
  return `has effort "${row.effort}", which adapter ${row.harness} does not list (levels: ${levels.join(', ')})`;
}

/** Problems where a staffing row disagrees with its adapter (disallowed provider, missing backend, unlisted effort). */
export function rowAdapterProblems(staffing, adaptersByHarness) {
  const problems = [];
  for (const [role, rows] of Object.entries(staffing?.roles ?? {})) {
    if (!Array.isArray(rows)) continue;
    rows.forEach((row, i) => {
      const adapter = adaptersByHarness?.[row?.harness];
      if (!adapter) return;
      const at = `${role}[${i}]`;
      if (Array.isArray(adapter.providers) && adapter.providers.length > 0 && isText(row?.provider)) {
        if (!adapter.providers.includes(row.provider)) {
          problems.push(`${at} uses provider "${row.provider}", which adapter ${row.harness} does not allow (allowed: ${adapter.providers.join(', ')})`);
        }
      }
      if (Array.isArray(adapter.start?.args) && adapter.start.args.includes('{backend}') && !isText(row?.backend)) {
        problems.push(`${at} uses adapter ${row.harness} whose start.args require {backend}, but the row has no backend`);
      }
      const effort = rowEffortProblem(adapter, row);
      if (effort) problems.push(`${at} ${effort}`);
    });
  }
  return problems;
}

// Links resolved on both sides. Imported by an inline script, argv[1] names no file.
if (fs.existsSync(process.argv[1] ?? '') && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  let kit = null;
  if (process.argv[2] === undefined || process.argv[3] === undefined) {
    const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
    try {
      kit = resolveKit({ gitTop: top.status === 0 ? top.stdout.trim() : undefined });
    } catch (err) {
      console.error(`cannot read ${process.argv[2] ?? 'docs/agents/staffing.json'}: ${err.message}`);
      process.exit(1);
    }
  }
  const rel = (p) => path.relative(process.cwd(), p) || '.';
  const file = process.argv[2] ?? rel(kit.staffingFile);
  const dir = process.argv[3] ?? rel(kit.adaptersDir);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`cannot read ${file}: ${err.message}`);
    process.exit(1);
  }
  const { staffing, errors } = parseStaffing(text);
  if (errors.length > 0) {
    for (const e of errors) console.error(`${file}: ${e}`);
    process.exit(1);
  }
  const missing = missingAdapters(staffing, (h) => fs.existsSync(path.join(dir, h, 'adapter.json')));
  for (const h of missing) {
    console.error(`${file} names harness ${h} but ${path.join(dir, h, 'adapter.json')} does not exist (see docs/agents/add-a-harness.md)`);
  }
  let bad = 0;
  const loaded = {};
  for (const h of new Set(Object.values(staffing.roles ?? {}).flat().map((r) => r.harness))) {
    if (missing.includes(h)) continue;
    let adapter;
    try {
      adapter = JSON.parse(fs.readFileSync(path.join(dir, h, 'adapter.json'), 'utf8'));
    } catch (err) {
      console.error(`${path.join(dir, h, 'adapter.json')} is not valid JSON: ${err.message}`);
      bad++;
      continue;
    }
    loaded[h] = adapter;
    for (const p of adapterFieldProblems(adapter)) {
      console.error(`${path.join(dir, h, 'adapter.json')} (${h}): ${p}`);
      bad++;
    }
    for (const w of adapterWarnings(adapter)) {
      console.log(`warning: ${path.join(dir, h, 'adapter.json')} (${h}): ${w}`);
    }
  }
  for (const p of rowAdapterProblems(staffing, loaded)) {
    console.error(`${file}: ${p}`);
    bad++;
  }
  if (missing.length > 0 || bad > 0) process.exit(1);
  console.log(`${file}: every harness has an adapter`);
}
