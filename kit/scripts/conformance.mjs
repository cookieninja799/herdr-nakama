#!/usr/bin/env node
// Conformance check: read the call log and saved transcripts, apply house-rule
// shapes, print a break rate per role, per model and per wave. Read-only.
// Pure functions first; the CLI at the bottom only reads files and prints.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseLog } from './call-log.mjs';
import { ROLES } from './staffing.mjs';

const DONE_LINE = /^(DONE|NEEDS) ([a-z]+) (\S+): (.+)$/;
const REVIEW_PASS = /^PASS ([0-9a-f]{7,40})(?: since ([0-9a-f]{7,40}))?$/;
const REVIEW_FAIL = /^FAIL ([0-9a-f]{7,40})(?: since ([0-9a-f]{7,40}))?: ([1-9]\d*)$/;
const HEADINGS = ['Intent', 'What changed', 'Verified', 'Risk', 'Not verified'];
const NOT_A_RESULT = /^(refused|failed|headless):/;

/** Last line in the text that looks like a signed DONE or NEEDS line, or null.
 *  A pane dump may wrap that line; following rows are joined until the shape holds
 *  or a blank line ends the wrap. */
export function lastSignedLine(text) {
  const lines = String(text ?? '').split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!/^(DONE|NEEDS)\b/.test(line)) continue;
    if (checkDoneLineShape(line).ok) return line;
    let joined = line;
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j].trim();
      if (next === '') break;
      joined = `${joined} ${next}`;
      if (checkDoneLineShape(joined).ok) return joined;
    }
    return joined;
  }
  return null;
}

/** Shape of a done line: DONE|NEEDS, a known role, a name, a colon and text. */
export function checkDoneLineShape(line) {
  const m = DONE_LINE.exec(String(line ?? '').trim());
  if (!m) return { ok: false, role: null, name: null, text: null };
  if (!ROLES.includes(m[2])) return { ok: false, role: m[2], name: m[3], text: m[4] };
  return { ok: true, kind: m[1], role: m[2], name: m[3], text: m[4] };
}

/** The signed name equals the name dispatch started the call under. */
export function checkSignature(line, dispatchedName) {
  const shape = checkDoneLineShape(line);
  if (!shape.ok) return { ok: false, name: shape.name };
  return { ok: shape.name === dispatchedName, name: shape.name };
}

/** The five shipwright report headings, in order, each present. */
export function checkShipwrightHeadings(text) {
  const body = String(text ?? '');
  let from = 0;
  for (const heading of HEADINGS) {
    const re = new RegExp(`(?:^|\\n)\\s*(?:\\*\\*)?${heading.replace(' ', '\\s+')}:`);
    const slice = body.slice(from);
    const m = re.exec(slice);
    if (!m) return { ok: false, missing: heading };
    from += m.index + m[0].length;
  }
  return { ok: true };
}

/** A swordsman done line carries PASS/FAIL <sha>, optional since <sha>, or NEEDS. */
export function checkSwordsmanVerdict(line) {
  const shape = checkDoneLineShape(line);
  if (!shape.ok || shape.role !== 'swordsman') return { ok: false };
  if (shape.kind === 'NEEDS') return { ok: true };
  if (REVIEW_PASS.test(shape.text) || REVIEW_FAIL.test(shape.text)) return { ok: true };
  return { ok: false };
}

/** One closed call per id, last result line wins: a branch copy repeats a call's lines.
 *  A line with no id cannot be tied to another, so each one counts. */
function closedCalls(entries) {
  const starts = new Map();
  const closed = new Map();
  for (const e of entries) {
    if (e.result === null) {
      starts.set(e.id, e);
      continue;
    }
    if (NOT_A_RESULT.test(e.result)) continue;
    if (!/^(DONE|NEEDS)\b/.test(e.result.trim())) continue;
    const start = starts.get(e.id) ?? e;
    closed.set(e.id || Symbol('no id'), { start, result: e });
  }
  return [...closed.values()];
}

function waveOf(key) {
  if (typeof key !== 'string' || key === '') return null;
  return key.split('-')[0] || null;
}

function transcriptKeys(call) {
  return [call.agent, call.name].filter((k) => typeof k === 'string' && k !== '');
}

function findExact(transcripts, used, key) {
  const wave = waveOf(key);
  const direct = wave ? `${wave}/${key}.txt` : null;
  if (direct && transcripts.has(direct) && !used.has(direct)) return direct;
  for (const rel of transcripts.keys()) {
    if (rel.endsWith(`/${key}.txt`) && !used.has(rel)) return rel;
  }
  return null;
}

function stemOf(rel) {
  const base = rel.split('/').pop() ?? '';
  return base.endsWith('.txt') ? base.slice(0, -4) : base;
}

function claimedKeys(closed) {
  const keys = new Set();
  for (const { start } of closed) {
    for (const key of transcriptKeys(start)) keys.add(key);
  }
  return keys;
}

function findSuffixed(transcripts, used, key, claimed) {
  const wave = waveOf(key);
  if (!wave) return null;
  const re = new RegExp(`^${wave}/${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+\\.txt$`);
  const hits = [...transcripts.keys()].filter((rel) => {
    if (!re.test(rel) || used.has(rel)) return false;
    // A later call whose agent or name is this stem owns the file.
    return !claimed.has(stemOf(rel));
  }).sort();
  return hits[0] ?? null;
}

function ticketKey(ticket) {
  const base = String(ticket ?? '').split('/').pop();
  const m = /^(\d+)/.exec(base);
  return m ? m[1] : String(ticket ?? '');
}

function waveFromStart(start) {
  if (start.agent) return waveOf(start.agent);
  if (start.name && !/^ticket-\d+$/.test(start.name) && !/^ticket-/.test(start.name)) {
    return waveOf(start.name);
  }
  return null;
}

function wavesByTicket(closed, matched) {
  const map = new Map();
  for (const { start } of closed) {
    const key = ticketKey(start.ticket);
    if (!key) continue;
    const rel = matched.get(start.id);
    const wave = (rel ? rel.split('/')[0] : null) || waveFromStart(start);
    if (!wave) continue;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(wave);
  }
  return map;
}

function waveForFallback(start, ticketWaves) {
  const own = waveFromStart(start);
  if (own) return own;
  const waves = ticketWaves.get(ticketKey(start.ticket));
  if (waves && waves.size === 1) return [...waves][0];
  return null;
}

function findByRole(transcripts, used, role, wave) {
  if (!wave) return null;
  const hits = [];
  for (const [rel, text] of transcripts) {
    if (used.has(rel)) continue;
    if (rel.split('/')[0] !== wave) continue;
    const signed = lastSignedLine(text);
    const shape = signed ? checkDoneLineShape(signed) : { ok: false };
    if ((shape.ok && shape.role === role) || (signed && new RegExp(`^(DONE|NEEDS) ${role}\\b`).test(signed))) {
      hits.push(rel);
    }
  }
  hits.sort((a, b) => {
    const parse = (rel) => {
      const stem = (rel.split('/').pop() ?? '').replace(/\.txt$/, '');
      const m = /^(.*)-(\d+)$/.exec(stem);
      return m ? { base: m[1], n: Number(m[2]) } : { base: stem, n: 1 };
    };
    const x = parse(a);
    const y = parse(b);
    return x.base.localeCompare(y.base) || x.n - y.n;
  });
  return hits[0] ?? null;
}

function matchTranscripts(closed, transcripts) {
  const used = new Set();
  const matched = new Map();
  const claimed = claimedKeys(closed);
  for (const { start } of closed) {
    let rel = null;
    for (const key of transcriptKeys(start)) {
      rel = findExact(transcripts, used, key);
      if (rel) break;
    }
    if (rel) {
      used.add(rel);
      matched.set(start.id, rel);
    }
  }
  for (const { start } of closed) {
    if (matched.has(start.id)) continue;
    let rel = null;
    for (const key of transcriptKeys(start)) {
      rel = findSuffixed(transcripts, used, key, claimed);
      if (rel) break;
    }
    if (rel) {
      used.add(rel);
      matched.set(start.id, rel);
    }
  }
  const ticketWaves = wavesByTicket(closed, matched);
  for (const { start } of closed) {
    if (matched.has(start.id)) continue;
    if (!/^ticket-\d+$/.test(start.name ?? '')) continue;
    const rel = findByRole(transcripts, used, start.callee, waveForFallback(start, ticketWaves));
    if (rel) {
      used.add(rel);
      matched.set(start.id, rel);
    }
  }
  return matched;
}

function waveFor(start, rel) {
  if (rel) return rel.split('/')[0];
  if (start.agent) return waveOf(start.agent) || 'unknown';
  if (start.name && !/^ticket-\d+$/.test(start.name) && !/^ticket-/.test(start.name)) {
    return waveOf(start.name) || 'unknown';
  }
  return 'unknown';
}

function breaksFor(start, text) {
  const signed = lastSignedLine(text);
  const breaks = [];
  const shape = checkDoneLineShape(signed);
  if (!shape.ok) breaks.push('done-line');
  const dispatched = start.name ?? null;
  if (!checkSignature(signed, dispatched).ok) breaks.push('signature');
  if (start.callee === 'shipwright' && !checkShipwrightHeadings(text).ok) breaks.push('headings');
  if (start.callee === 'swordsman' && !checkSwordsmanVerdict(signed).ok) breaks.push('verdict');
  return breaks;
}

/** Score each closed call. A missing transcript is the no-transcript bucket, never a pass. */
export function scoreCalls({ log, transcripts }) {
  const entries = Array.isArray(log) ? log : parseLog(log);
  const files = transcripts instanceof Map ? transcripts : new Map(Object.entries(transcripts ?? {}));
  const closed = closedCalls(entries);
  const matched = matchTranscripts(closed, files);
  const calls = closed.map(({ start }) => {
    const rel = matched.get(start.id) ?? null;
    const role = start.callee;
    const model = start.model || 'unknown';
    const wave = waveFor(start, rel);
    const ticket = start.ticket;
    if (!rel) {
      return { id: start.id, role, model, wave, ticket, bucket: 'no-transcript', pass: false, breaks: [] };
    }
    const breaks = breaksFor(start, files.get(rel));
    return {
      id: start.id, role, model, wave, ticket, bucket: breaks.length ? 'break' : 'pass', pass: breaks.length === 0, breaks, transcript: rel,
    };
  });
  // A ticket-named call with no transcript still belongs to the wave its sibling calls landed in.
  const waveByTicket = new Map();
  for (const c of calls) {
    if (c.wave !== 'unknown' && c.ticket) waveByTicket.set(ticketKey(c.ticket), c.wave);
  }
  for (const c of calls) {
    const key = ticketKey(c.ticket);
    if (c.wave === 'unknown' && key && waveByTicket.has(key)) c.wave = waveByTicket.get(key);
  }
  return { calls };
}

function rateLine(kind, key, rows) {
  const calls = rows.length;
  const missing = rows.filter((r) => r.bucket === 'no-transcript').length;
  const scored = rows.filter((r) => r.bucket !== 'no-transcript');
  const breaks = scored.filter((r) => r.bucket === 'break').length;
  const rate = scored.length === 0 ? 0 : breaks / scored.length;
  return `${kind} ${key}: calls ${calls} breaks ${breaks} no-transcript ${missing} rate ${rate.toFixed(2)}`;
}

function groupBy(calls, field) {
  const map = new Map();
  for (const c of calls) {
    const key = c[field];
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(c);
  }
  return [...map.entries()].sort(([a], [b]) => String(a).localeCompare(String(b)));
}

/** Plain-text rates, one line per role, per model and per wave. */
export function formatRates(scored) {
  const calls = scored.calls ?? [];
  const lines = [];
  for (const [key, rows] of groupBy(calls, 'role')) lines.push(rateLine('role', key, rows));
  for (const [key, rows] of groupBy(calls, 'model')) lines.push(rateLine('model', key, rows));
  for (const [key, rows] of groupBy(calls, 'wave')) lines.push(rateLine('wave', key, rows));
  return lines.join('\n') + (lines.length ? '\n' : '');
}

function readTranscripts(dir) {
  const files = new Map();
  if (!fs.existsSync(dir)) return files;
  for (const wave of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!wave.isDirectory()) continue;
    const waveDir = path.join(dir, wave.name);
    for (const name of fs.readdirSync(waveDir)) {
      if (!name.endsWith('.txt')) continue;
      const rel = `${wave.name}/${name}`;
      files.set(rel, fs.readFileSync(path.join(waveDir, name), 'utf8'));
    }
  }
  return files;
}

function defaultGitDir() {
  const common = spawnSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' });
  if (common.status !== 0) return null;
  return path.resolve(process.cwd(), common.stdout.trim());
}

function parseArgs(argv) {
  const out = { gitDir: null, wave: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--git-dir') out.gitDir = argv[++i];
    else if (argv[i] === '--wave') out.wave = argv[++i];
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const gitDir = args.gitDir ? path.resolve(args.gitDir) : defaultGitDir();
  if (!gitDir) {
    console.error('conformance: not inside a git repository, and no --git-dir given.');
    process.exit(1);
  }
  const logFile = path.join(gitDir, 'calls.jsonl');
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  const transcripts = readTranscripts(path.join(gitDir, 'transcripts'));
  const scored = scoreCalls({ log, transcripts });
  if (args.wave) scored.calls = scored.calls.filter((c) => c.wave === args.wave);
  process.stdout.write(formatRates(scored));
}

const isMain = process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) main();
