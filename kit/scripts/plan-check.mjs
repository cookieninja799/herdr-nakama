// Pure plan analysis: plan files (path relative to docs/plans/ -> text) in, findings out.
// No filesystem or git I/O here; the CLI wrapper (check-plans.mjs) handles I/O.

export const KNOWN_STATUSES = new Set([
  'needs-triage',
  'needs-info',
  'ready-for-agent',
  'ready-for-human',
  'wontfix',
  'done',
]);

const KNOWN_STATUS_LIST = [...KNOWN_STATUSES].join(', ');

const SPEC_PATH = /^([^/]+)\/spec\.md$/;
const TICKET_PATH = /^([^/]+)\/issues\/((\d+)-[^/]*\.md)$/;
const STATUS_LINE = /^(?:\*\*Status:\*\*|Status:)(.*)$/m;
const TICKET_LINK = /\]\((?:\.\/)?issues\/((\d+)-[^)/]*\.md)\)/;

const RULE_ORDER = [
  'missing-status',
  'unknown-status',
  'status-mismatch',
  'missing-row',
  'missing-ticket',
  'open-question',
];

// An open question line starts (after optional indentation and an optional list marker)
// with the plain or bold form of `Open question (captain):`. Mid-sentence mentions do not count.
const OPEN_QUESTION_LINE =
  /^[ \t]*(?:(?:[-*+]|\d+\.)[ \t]+)?(?:\*\*Open question \(captain\):\*\*|Open question \(captain\):)/;

/** True when any line of a ticket is an open question (an answered line never matches). */
export function hasOpenQuestion(text) {
  return text.split(/\r?\n/).some((line) => OPEN_QUESTION_LINE.test(line));
}

/** First word of a status value, e.g. `done (2026-11-20, on branch x)` -> `done`. */
export function statusWord(text) {
  return text.match(/^[\s*_`]*([A-Za-z-]+)/)?.[1].toLowerCase();
}

function cells(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

/** Parse every ticket table in a spec (`#` and `Status` columns, rows linking `issues/NN-*.md`). */
function ticketTable(spec) {
  const lines = spec.split(/\r?\n/);
  const rows = new Map();
  let found = false;

  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim().startsWith('|')) continue;
    const header = cells(lines[i]);
    const statusColumn = header.findIndex((c) => c.toLowerCase() === 'status');
    if (!header.includes('#') || statusColumn < 0) continue;

    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith('|'); j++) {
      const link = lines[j].match(TICKET_LINK);
      if (!link) continue;
      found = true;
      rows.set(link[1], {
        file: link[1],
        number: link[2],
        status: cells(lines[j])[statusColumn] ?? '',
      });
    }
    i = j;
  }

  return found ? rows : undefined;
}

function groupByPlan(files) {
  const plans = new Map();
  const getPlan = (name) => {
    if (!plans.has(name)) plans.set(name, { tickets: [] });
    return plans.get(name);
  };

  for (const [filePath, text] of Object.entries(files)) {
    const spec = filePath.match(SPEC_PATH);
    if (spec) getPlan(spec[1]).spec = text;
    const ticket = filePath.match(TICKET_PATH);
    if (ticket) {
      getPlan(ticket[1]).tickets.push({
        file: ticket[2],
        number: ticket[3],
        text,
      });
    }
  }

  return plans;
}

function checkPlan(name, plan) {
  const findings = [];
  const add = ({ ticket, file, rule, message, fix }) =>
    findings.push({ plan: name, ticket, file, rule, message, fix });

  const specFile = `${name}/spec.md`;
  const table = plan.spec === undefined ? undefined : ticketTable(plan.spec);

  for (const ticket of plan.tickets) {
    const ticketFile = `${name}/issues/${ticket.file}`;
    const statusMatch = ticket.text.match(STATUS_LINE);
    const statusText = statusMatch?.[1].trim();
    const status = statusText === undefined ? undefined : statusWord(statusText);
    const statusKnown = status !== undefined && KNOWN_STATUSES.has(status);

    if (statusText === undefined || status === undefined) {
      add({
        ticket: ticket.number,
        file: ticketFile,
        rule: 'missing-status',
        message: `${ticketFile} has no Status line`,
        fix: `Add a "**Status:** <status>" line using one of: ${KNOWN_STATUS_LIST}`,
      });
    } else if (!statusKnown) {
      add({
        ticket: ticket.number,
        file: ticketFile,
        rule: 'unknown-status',
        message: `${ticketFile} has unknown status "${status}"`,
        fix: `Set the Status line to one of: ${KNOWN_STATUS_LIST}`,
      });
    }

    if (status !== 'needs-info' && hasOpenQuestion(ticket.text)) {
      add({
        ticket: ticket.number,
        file: ticketFile,
        rule: 'open-question',
        message: `${ticketFile} has an open question but its status is ${status ?? 'missing'}`,
        fix: 'Set the Status line to needs-info while the question is open, or answer it with an "Answered (captain, YYYY-MM-DD):" line and set the ticket back to ready',
      });
    }

    if (!table) continue;

    const row = table.get(ticket.file);
    if (!row) {
      add({
        ticket: ticket.number,
        file: ticketFile,
        rule: 'missing-row',
        message: `${ticketFile} has no row in ${specFile}'s ticket table`,
        fix: `Add a row linking issues/${ticket.file} to ${specFile}'s ticket table`,
      });
      continue;
    }

    const rowStatus = statusWord(row.status);
    const rowKnown = rowStatus !== undefined && KNOWN_STATUSES.has(rowStatus);

    if (!rowKnown) {
      add({
        ticket: ticket.number,
        file: specFile,
        rule: 'unknown-status',
        message: `${specFile}'s table has unknown status "${row.status}" for issues/${ticket.file}`,
        fix: `Set the Status cell for issues/${ticket.file} in ${specFile} to one of: ${KNOWN_STATUS_LIST}`,
      });
    }

    if (statusKnown && rowKnown && status !== rowStatus) {
      add({
        ticket: ticket.number,
        file: ticketFile,
        rule: 'status-mismatch',
        message: `${ticketFile} says ${status}, but ${specFile}'s table says ${rowStatus}`,
        fix: `Update ${ticketFile} or ${specFile}'s ticket table so both show the same status`,
      });
    }
  }

  if (table) {
    const ticketFiles = new Set(plan.tickets.map((t) => t.file));
    for (const row of table.values()) {
      if (!ticketFiles.has(row.file)) {
        add({
          ticket: row.number,
          file: specFile,
          rule: 'missing-ticket',
          message: `${specFile}'s table links issues/${row.file}, which does not exist`,
          fix: `Create ${name}/issues/${row.file} or remove its row from ${specFile}`,
        });
      }
    }
  }

  return findings;
}

/** Return all findings across the given plan files, sorted by plan, ticket number, then rule. */
export function checkPlans(files) {
  const findings = [...groupByPlan(files)].flatMap(([name, plan]) =>
    checkPlan(name, plan),
  );
  return findings.sort(
    (a, b) =>
      a.plan.localeCompare(b.plan) ||
      Number(a.ticket) - Number(b.ticket) ||
      RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule),
  );
}

const OWNS_LINE = /^\*\*Owns \(edit only these\):\*\*(.*(?:\n(?!\s*\n).*)*)/m;
const BLOCKED_LINE = /^\*\*Blocked by:\*\*(.*)$/m;
const OVERLAP_LINES =
  /^(?:\*\*Overlap(?:\s*\([^)]*\))?:\*\*|Overlap(?:\s*\([^)]*\))?:)(.*)$/gm;

/** A line that is one of a ticket's bold labels, not prose. */
export const TICKET_LABEL_LINE = /^\*\*(?:Blocked by|Status|Labels?|Owns[^:]*):\*\*/;

// The parts of a line, read left to right: a backslash-escaped punctuation mark (plain text), a backticked
// span (it closes at the next run of as many backticks as opened it, and a backslash inside it escapes
// nothing), a run of backticks that nothing closes (plain text), or one other character.
const PART = /\\[!-/:-@[-`{-~]|(`+)(?!`)([\s\S]*?[^`])\1(?!`)|`+|[^`]/g;

/** Blank out parenthetical notes, nested ones included. Parentheses that are escaped or inside a
 * backticked span do not count. */
function blankNotes(body) {
  let depth = 0;
  return body.replace(PART, (part) => {
    if (part === '(') depth++;
    else if (part === ')' && depth > 0) depth--;
    else if (depth === 0) return part;
    return part.replace(/[^\n]/g, ' ');
  });
}

/** Paths a ticket owns: backticked spans in its Owns paragraph, minus parenthetical notes.
 * A span wrapped over a newline is skipped. A path with `*` is kept: whether it counts is the caller's choice. */
export function ownedPaths(text) {
  const body = text.match(OWNS_LINE)?.[1];
  if (body === undefined) return [];
  const paths = [];
  for (const [, , span] of blankNotes(body).matchAll(PART)) {
    if (span === undefined || span.includes('\n')) continue;
    const path = span.trim().replace(/^new\s+/, '');
    if (!/\s/.test(path) && /[/.]/.test(path)) paths.push(path);
  }
  return paths;
}

/** References in a ticket's Blocked by line: a bare `NN` targets this plan's ticket NN;
 * a `<plan> NN` reference is an edge to that plan's ticket NN. */
export function blockerRefs(text) {
  const line = text.match(BLOCKED_LINE)?.[1] ?? '';
  // Drop the parenthetical notes first: only the bare references are dependencies.
  // A standalone "and" is a conjunction, never a plan name; `tools-and-2` is a plan name.
  const body = blankNotes(line).replace(/(?<![^\s,;])and(?![^\s,;])/gi, ' ');
  const refs = [];
  for (const m of body.matchAll(/([A-Za-z][\w-]*)\s+(\d+)\b|(\d+)\b/g)) {
    refs.push(m[1] ? { plan: m[1], number: m[2] } : { plan: null, number: m[3] });
  }
  return refs;
}

/** Paths two Owns lists share; a path ending in / covers the files under it. */
export const sharedPaths = (a, b) => {
  const shared = new Set();
  for (const x of a) {
    for (const y of b) {
      if (x === y) shared.add(x);
      else if (x.endsWith('/') && y.startsWith(x)) shared.add(y);
      else if (y.endsWith('/') && x.startsWith(y)) shared.add(x);
    }
  }
  return [...shared].sort();
};

/** Plan files as sources: a flat map is one source (the checked-out tree); a map whose
 * values are maps is keyed by source, e.g. `{ tree: {...}, 't-67': {...} }`. */
function toSources(files) {
  const values = Object.values(files);
  if (values.length > 0 && typeof values[0] !== 'string') {
    const sources = new Map();
    if (typeof files.tree !== 'undefined') sources.set('tree', files.tree);
    for (const [name, planFiles] of Object.entries(files)) {
      if (name !== 'tree') sources.set(name, planFiles);
    }
    return sources;
  }
  return new Map([['tree', files]]);
}

/** Open tickets across every source, one entry per ticket path: a ticket seen on two
 * sources is one ticket, and the branch copy wins when the copies differ (the warning
 * then names the branch). */
function openTickets(files) {
  const copies = new Map();
  for (const [source, planFiles] of toSources(files)) {
    for (const [filePath, text] of Object.entries(planFiles)) {
      if (!TICKET_PATH.test(filePath)) continue;
      const list = copies.get(filePath) ?? [];
      list.push({ source, text });
      copies.set(filePath, list);
    }
  }

  const tickets = [];
  for (const [filePath, list] of copies) {
    const [plan, file, number] = filePath.match(TICKET_PATH).slice(1);
    const treeCopy = list.find((c) => c.source === 'tree');
    const branches = list.filter((c) => c.source !== 'tree');
    let text = treeCopy?.text;
    let branch = null;
    if (branches.length > 0) {
      const winner = branches[branches.length - 1];
      const differs = !treeCopy || branches.some((c) => c.text !== treeCopy.text);
      text = winner.text;
      branch = differs ? winner.source : null;
    }
    const status = statusWord(text.match(STATUS_LINE)?.[1] ?? '');
    if (status === 'done' || status === 'wontfix') continue;
    tickets.push({ path: filePath, plan, file, number, text, branch, paths: ownedPaths(text) });
  }
  return tickets.sort(
    (a, b) => a.plan.localeCompare(b.plan) || Number(a.number) - Number(b.number),
  );
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when ANY Overlap line of a ticket names another ticket. A same-plan ticket is
 * named by its number alone; a ticket of another plan is named only by the `<plan> NN`
 * form, so a bare number never crosses plans. An `Overlap: none...` line names
 * nothing, and lines that do not name the other ticket are skipped. */
function overlapNames(t, other) {
  for (const m of t.text.matchAll(OVERLAP_LINES)) {
    const text = m[1].replace(/\([^)]*\)/g, '');
    if (!text.trim() || /^none\b/i.test(text.trim())) continue;
    const named = other.plan === t.plan
      ? new RegExp(`\\b${escapeRe(other.number)}\\b`).test(text)
      : new RegExp(`\\b${escapeRe(other.plan)}\\s+${escapeRe(other.number)}\\b`).test(text);
    if (named) return true;
  }
  return false;
}

/**
 * Warnings (never findings) for open tickets that may run in parallel and share an
 * Owns path: within a plan and across plans, on the checked-out tree and across the
 * branch plans named by the sources. Two tickets are ordered when either reaches the
 * other through `Blocked by`, where a `<plan> NN` reference is an edge to that plan.
 */
export function ownsOverlaps(files) {
  const open = openTickets(files);
  const key = (plan, number) => `${plan}\u0000${number}`;
  const byKey = new Map(open.map((t) => [key(t.plan, t.number), t]));
  const reaches = (from, to, seen = new Set()) => {
    if (seen.has(from)) return false;
    seen.add(from);
    const ticket = byKey.get(from);
    if (!ticket) return false;
    return blockerRefs(ticket.text).some((r) => {
      const target = key(r.plan ?? ticket.plan, r.number);
      return target === to || reaches(target, to, seen);
    });
  };
  const refOf = (t) => (t.branch ? `${t.number} (on branch ${t.branch})` : t.number);

  const warnings = [];
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const a = open[i];
      const b = open[j];
      if (reaches(key(a.plan, a.number), key(b.plan, b.number))) continue;
      if (reaches(key(b.plan, b.number), key(a.plan, a.number))) continue;
      const paths = sharedPaths(a.paths, b.paths);
      if (paths.length === 0) continue;
      const note = overlapNames(a, b) || overlapNames(b, a)
        ? 'Overlap line present'
        : 'no Overlap line';
      const message =
        a.plan === b.plan
          ? `${a.plan}: tickets ${refOf(a)} and ${refOf(b)} may run in parallel and both own ${paths.join(', ')} - ${note}`
          : `cross-plan: ${a.plan} ${refOf(a)} and ${b.plan} ${refOf(b)} may run in parallel and both own ${paths.join(', ')} - ${note}`;
      warnings.push({
        plan: a.plan,
        plans: [a.plan, b.plan],
        a: a.number,
        b: b.number,
        paths,
        branch: a.branch ?? b.branch ?? null,
        message,
      });
    }
  }
  return warnings;
}

const isTestFile = (p) => p.startsWith('test/') || /\.test\.[^/]+$/.test(p);

/**
 * Warnings (never findings) for open tickets that own a non-test file which a file
 * under test/ references by path or by name while no open ticket owns that test file:
 * the ticket's "`npm test` green" acceptance may not pass without editing it.
 * `testFiles` maps a test file path to its text; with none, this says nothing.
 */
export function testOutsideOwns(files, testFiles = {}) {
  const warnings = [];
  const names = Object.keys(testFiles).sort();
  if (names.length === 0) return warnings;
  const open = openTickets(files);
  const allOwned = open.flatMap((t) => t.paths);
  const ownedBy = (name) =>
    allOwned.some((p) => p === name || (p.endsWith('/') && name.startsWith(p)));

  for (const t of open) {
    for (const owned of new Set(t.paths)) {
      if (isTestFile(owned)) continue;
      const base = owned.split('/').pop();
      // A directory Owns (ending in /) has an empty basename, which every string
      // contains; match it by its path text only.
      const tests = names.filter(
        (name) =>
          testFiles[name].includes(owned) || (base !== '' && testFiles[name].includes(base)),
      );
      const unowned = tests.filter((name) => !ownedBy(name));
      if (unowned.length === 0) continue;
      warnings.push({
        plan: t.plan,
        ticket: t.number,
        file: owned,
        tests: unowned,
        message: `${t.plan}: ticket ${t.number} owns ${owned}, which the test files ${unowned.join(
          ', ',
        )} reference and no open ticket owns`,
      });
    }
  }
  return warnings.sort(
    (x, y) =>
      x.plan.localeCompare(y.plan) ||
      Number(x.ticket) - Number(y.ticket) ||
      x.file.localeCompare(y.file),
  );
}

function* boxLines(text) {
  let inSection = false;
  for (const line of text.split('\n')) {
    if (/^## Comments\b/.test(line)) break;
    if (/^##\s/.test(line)) {
      inSection = /^## (Evidence|What to do)\b/.test(line);
    }
    if (/^(?:\*\*)?(?:Owns|Overlap|Blocked by)(?:\s*\([^)]*\))?:/.test(line)) continue;
    if (inSection || /^- \[[ xX]\]/.test(line)) yield line;
  }
}

/** References in an open ticket that may require edits outside its Owns list. */
export function boxesOutsideOwns(files, repoFiles = {}) {
  const warnings = [];
  const names = Object.keys(repoFiles).sort();
  if (!names.length) return warnings;
  const searchable = names.filter(name => !/^(docs\/plans|private)\//.test(name));
  for (const t of openTickets(files)) {
    const owns = (file) => t.paths.some(p => p === file || (p.endsWith('/') && file.startsWith(p)));
    const outside = new Map();
    for (const line of boxLines(t.text)) {
      for (const match of line.matchAll(/`([^`]+)`|"([^"]+)"/g)) {
        const value = match[1] ?? match[2];
        const file = value.replace(/\s*\([^)]*\)$/, '').replace(/:\d+$/, '');
        if (/^\S+\/\S+$/.test(file)) {
          if (!match[1] || owns(file) || !Object.hasOwn(repoFiles, file)) continue;
          const after = line.slice(match.index + match[0].length);
          if (!/^\s*\(read[ -]only\)/i.test(after)) outside.set(file, file);
          continue;
        }
        if (value.length < 12 || /^(npm|node|git) /.test(value)) continue;
        const homes = searchable.filter(name => repoFiles[name].includes(value));
        if (homes.length && !homes.some(owns)) {
          outside.set(value, `"${value}" in ${homes.join(', ')}`);
        }
      }
    }
    for (const file of [...outside.keys()].sort()) {
      warnings.push({
        plan: t.plan,
        ticket: t.number,
        file,
        message: `${t.plan}: ticket ${t.number} names ${outside.get(file)} outside Owns`,
      });
    }
  }
  return warnings;
}
