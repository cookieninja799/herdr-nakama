#!/usr/bin/env node
// Freshness check: reads a ticket's mechanical claims against the code and lists the ones that
// no longer hold, as hits. A hit is a question, not a verdict: the script reports and never blocks.
//
//   node scripts/check-freshness.mjs <ticket-file | plan-folder> [--base <ref>]
//
// checkFreshness() is the pure analysis: ticket text plus a small read interface in, hits out.
// The CLI at the bottom does the git and file I/O, and runs only when this file is the entry point.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TICKET_LABEL_LINE, blockerRefs, ownedPaths, sharedPaths, statusWord } from './plan-check.mjs';

const STATUS_LINE = /^(?:\*\*Status:\*\*|Status:)(.*)$/m;
const COMMENTS_HEADING = /^##\s+Comments\b/m;
const FENCE = /^```[\s\S]*?^```/gm;

const PLACEHOLDER = /[<>*{}$…]|\.\.\./;
const NEW_AFTER = /^\s*\(\s*new\b|^\s*,\s*new\b/i;
const CITATION = /^(.+?\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?$/;
const FLAG = /^--[A-Za-z][\w-]*$/;
const DOTTED = /^[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)+$/;
const CODE_IDENT = /^(?:[A-Za-z_$][\w$]*\(\)|[A-Za-z$][\w$]*_[\w$]*|_+[A-Za-z][\w$]*|[a-z][\w$]*[A-Z][\w$]*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Z][a-z0-9]+[A-Z][\w$]*)$/;

const isDone = (text) => {
  const w = statusWord(text.match(STATUS_LINE)?.[1] ?? '');
  return w === 'done' || w === 'wontfix';
};
const numberOf = (file) => path.posix.basename(file).match(/^(\d+)-/)?.[1];
const bare = (file) => path.posix.basename(file);

/** Ticket text with fenced blocks blanked and the Comments section (history) cut off. */
function claimText(text) {
  const cut = text.search(COMMENTS_HEADING);
  return (cut < 0 ? text : text.slice(0, cut)).replace(FENCE, (m) => m.replace(/[^\n]/g, ' '));
}

/** Backticked spans with the text that follows each one. */
function spansOf(text) {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => ({
    span: m[1].trim(),
    index: m.index,
    after: text.slice(m.index + m[0].length, m.index + m[0].length + 20),
    before: text.slice(Math.max(0, m.index - 6), m.index),
  }));
}

const looksLikePath = (s) =>
  s.includes('/') && !/\s/.test(s) && !PLACEHOLDER.test(s) && !/^[a-z]+:\/\//i.test(s) && !s.startsWith('--');

/** Owned paths that name one real file or folder: a pattern such as `kit/*.mjs` cannot be looked up. */
const ownsOf = (text) => [...new Set(ownedPaths(text))].filter((p) => !PLACEHOLDER.test(p));

const CLAIM_WORDS = [/\b(?:now|today|currently)\b/i, /\bdoes not\b/i, /\bno\b[^.]*\bexists?\b/i];

/** Sentences holding the shape of a claim the script cannot judge. */
function claimSentences(text) {
  const out = [];
  const prose = claimText(text)
    .split('\n')
    .filter((l) => !TICKET_LABEL_LINE.test(l))
    .join('\n');
  for (const raw of prose.split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.replace(/^[\s>*#-]+/, '').replace(/\s+/g, ' ').trim();
    if (sentence && CLAIM_WORDS.some((re) => re.test(sentence))) {
      out.push(sentence.length > 220 ? `${sentence.slice(0, 217)}...` : sentence);
    }
  }
  return out;
}

/**
 * Pure analysis of one ticket.
 *   ticketPath: the ticket's path (repo-relative)
 *   plan:       path -> text of every ticket in its plan folder, the ticket itself included
 *   reader:     { exists(path), lineCount(path), found(name), commitsSince(path), manifestNames() }
 * Returns { hits: [{ticket, kind, claim, looked}], forReader: { changed, sentences } }.
 */
export function checkFreshness({ ticketPath, plan, reader }) {
  const text = plan[ticketPath];
  const claims = claimText(text);
  const hits = [];
  const seen = new Set();
  const add = (kind, claim, looked) => {
    const key = `${kind}\n${claim}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ ticket: ticketPath, kind, claim, looked });
  };

  const spans = spansOf(claims);

  // Paths the ticket marks new anywhere are expected to be missing everywhere.
  const marked = new Set();
  for (const s of spans) {
    if (NEW_AFTER.test(s.after) || /\bnew\s*$/i.test(s.before)) marked.add(s.span.replace(/^new\s+/, ''));
    if (/^new\s+\S+$/.test(s.span)) marked.add(s.span.replace(/^new\s+/, ''));
  }

  const manifestNames = reader.manifestNames();
  for (const { span: raw } of spans) {
    const span = raw.replace(/^new\s+/, '');
    if (/\s/.test(span) || PLACEHOLDER.test(span)) continue;

    const cite = span.match(CITATION);
    if (cite && looksLikePath(cite[1])) {
      const [, file, from, to] = cite;
      const last = Number(to ?? from);
      if (!reader.exists(file)) {
        add('bad-citation', `\`${span}\``, `${file} does not exist`);
      } else {
        const count = reader.lineCount(file);
        if (count !== undefined && last > count) {
          add('bad-citation', `\`${span}\``, `line ${last} in ${file}, which has ${count} lines`);
        }
      }
      continue;
    }

    if (looksLikePath(span)) {
      if (!reader.exists(span) && !marked.has(span)) {
        add('missing-path', `\`${span}\``, `${span} at the base ref`);
      }
      const manifest = span.match(/^kit\/manifest\.d\/(\d+)-[^/]*\.manifest$/);
      if (manifest && marked.has(span)) {
        const clash = manifestNames.filter((n) => n.startsWith(`${manifest[1]}-`));
        if (clash.length > 0) {
          add('manifest-number', `\`${span}\``, `number ${manifest[1]} is already used by ${clash.join(', ')}`);
        }
      }
      continue;
    }

    if (FLAG.test(span) || DOTTED.test(span) || CODE_IDENT.test(span)) {
      const name = span.replace(/\(\)$/, '');
      if (!reader.found(name)) {
        add('missing-symbol', `\`${span}\``, `${name} in tracked files other than Markdown`);
      }
    }
  }

  // Owns files with commits after the ticket's last commit.
  const changed = [];
  const owns = ownsOf(claims);
  for (const p of owns) {
    if (!reader.exists(p)) continue;
    const commits = reader.commitsSince(p);
    if (commits.length === 0) continue;
    changed.push({ path: p, commits });
    add('owns-changed', `Owns \`${p}\``, `${commits.length} commit(s) since the ticket's last commit: ${commits.map((c) => `${c.sha} ${c.subject}`).join('; ')}`);
  }

  // Blocked by tickets that are not done, and Owns shared with another open ticket.
  const byNumber = new Map(Object.entries(plan).map(([p, t]) => [numberOf(p), { path: p, text: t }]));
  for (const { plan: otherPlan, number: n } of blockerRefs(claims)) {
    if (otherPlan) continue; // only this plan's tickets are at hand
    const other = byNumber.get(n);
    if (!other) add('blocked-by', `Blocked by ${n}`, `no ticket ${n} in this plan`);
    else if (statusWord(other.text.match(STATUS_LINE)?.[1] ?? '') !== 'done') {
      add('blocked-by', `Blocked by ${n}`, `${bare(other.path)} has status ${statusWord(other.text.match(STATUS_LINE)?.[1] ?? '') ?? 'missing'}, not done`);
    }
  }
  for (const [p, other] of Object.entries(plan)) {
    if (p === ticketPath || isDone(other)) continue;
    const both = sharedPaths(owns, ownsOf(claimText(other)));
    if (both.length > 0) add('owns-overlap', `Owns ${both.map((b) => `\`${b}\``).join(', ')}`, `also owned by ${bare(p)}, which is not done`);
  }

  return { hits, forReader: { changed, sentences: claimSentences(text).map((sentence) => ({ sentence })) } };
}

/** Text report for one or more results: one line per hit, then the "For the reader" section. */
export function formatReport(results) {
  const lines = [];
  let total = 0;
  for (const r of results) {
    for (const h of r.hits) {
      total++;
      lines.push(`${h.ticket} [${h.kind}] ${h.claim}: ${h.looked}`);
    }
  }
  lines.push(total === 0 ? 'Freshness: no hits' : `Freshness: ${total} hit${total === 1 ? '' : 's'}`);
  lines.push('', 'For the reader');
  for (const r of results) {
    const ticket = r.ticket;
    for (const c of r.forReader.changed) {
      lines.push(`${ticket}: Owns \`${c.path}\` had commits: ${c.commits.map((x) => `${x.sha} ${x.subject}`).join('; ')}`);
    }
    for (const s of r.forReader.sentences) lines.push(`${ticket}: "${s.sentence}"`);
  }
  return `${lines.join('\n')}\n`;
}

// ---- CLI ----

function usage(message) {
  if (message) console.error(`check-freshness: ${message}`);
  console.error('usage: node scripts/check-freshness.mjs <ticket-file | plan-folder> [--base <ref>]');
  process.exit(2);
}

function gitIn(root, args, env) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
}

// Any of these, set by the caller, changes what the Markdown exclusion means, so the name search turns them off.
const PLAIN_PATHSPECS = { GIT_GLOB_PATHSPECS: '0', GIT_NOGLOB_PATHSPECS: '0', GIT_LITERAL_PATHSPECS: '0' };

function makeReader(root, base, ticketRel) {
  const lastCommit = (() => {
    try {
      return gitIn(root, ['log', '-1', '--format=%H', base, '--', ticketRel]).trim();
    } catch {
      return '';
    }
  })();
  const ok = (args, env) => {
    try {
      gitIn(root, args, env);
      return true;
    } catch {
      return false;
    }
  };
  return {
    exists: (p) => ok(['cat-file', '-e', `${base}:${p.replace(/\/$/, '')}`]),
    lineCount: (p) => {
      try {
        const text = gitIn(root, ['show', `${base}:${p}`]);
        return text === '' ? 0 : text.replace(/\n$/, '').split('\n').length;
      } catch {
        return undefined;
      }
    },
    found: (name) => ok(['grep', '-F', '-q', '-e', name, base, '--', '.', ':(exclude)*.md'], PLAIN_PATHSPECS),
    commitsSince: (p) => {
      if (!lastCommit) return [];
      try {
        return gitIn(root, ['log', '--format=%h%x09%s', `${lastCommit}..${base}`, '--', p])
          .split('\n')
          .filter(Boolean)
          .map((l) => ({ sha: l.split('\t')[0], subject: l.split('\t').slice(1).join('\t') }));
      } catch {
        return [];
      }
    },
    manifestNames: () => {
      try {
        return gitIn(root, ['ls-tree', '--name-only', base, 'kit/manifest.d/'])
          .split('\n')
          .filter(Boolean)
          .map((f) => path.posix.basename(f));
      } catch {
        return [];
      }
    },
  };
}

function main(argv) {
  let target;
  let base = 'HEAD';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') {
      base = argv[++i];
      if (!base) usage('--base needs a ref');
    } else if (argv[i].startsWith('--')) usage(`unknown option ${argv[i]}`);
    else if (target === undefined) target = argv[i];
    else usage('only one ticket file or plan folder');
  }
  if (!target) usage('give a ticket file or a plan folder');

  const abs = path.resolve(target);
  if (!fs.existsSync(abs)) usage(`${target} does not exist`);
  const isDir = fs.statSync(abs).isDirectory();
  const dir = isDir ? abs : path.dirname(abs);

  let root;
  try {
    root = gitIn(dir, ['rev-parse', '--show-toplevel']).trim();
    gitIn(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
  } catch {
    usage(`${target} is not in a git repo with a ref named ${base}`);
  }
  const rel = (p) => path.relative(fs.realpathSync(root), fs.realpathSync(p)).split(path.sep).join('/');

  // The plan's tickets live in <plan>/issues/, or directly in the folder given.
  const issuesDir = isDir ? (fs.existsSync(path.join(abs, 'issues')) ? path.join(abs, 'issues') : abs) : dir;
  const plan = {};
  for (const name of fs.readdirSync(issuesDir).sort()) {
    if (/^\d+-.*\.md$/.test(name)) plan[rel(path.join(issuesDir, name))] = fs.readFileSync(path.join(issuesDir, name), 'utf8');
  }

  const targets = isDir
    ? Object.keys(plan).filter((p) => !isDone(plan[p]))
    : [rel(abs)];
  if (!isDir) plan[targets[0]] ??= fs.readFileSync(abs, 'utf8');

  const results = targets.map((ticketPath) => ({
    ticket: ticketPath,
    ...checkFreshness({ ticketPath, plan, reader: makeReader(root, base, ticketPath) }),
  }));
  process.stdout.write(formatReport(results));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2));
}
