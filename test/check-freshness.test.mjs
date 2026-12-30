import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { checkFreshness } from '../kit/scripts/check-freshness.mjs';
import { ownsOverlaps } from '../kit/scripts/plan-check.mjs';
import { REPO_ROOT, createScratchRepo } from './helpers/scratch-repo.mjs';

const CLI = join(REPO_ROOT, 'kit', 'scripts', 'check-freshness.mjs');

// A read interface over plain data: files (path -> text), commits (path -> list), manifests.
function fakeReader({ files = {}, commits = {}, manifests = [] } = {}) {
  return {
    exists: (p) => p in files || Object.keys(files).some((f) => f.startsWith(p.endsWith('/') ? p : `${p}/`)),
    lineCount: (p) => (p in files ? files[p].split('\n').length : undefined),
    found: (name) => Object.values(files).some((t) => t.includes(name)),
    commitsSince: (p) => commits[p] ?? [],
    manifestNames: () => manifests,
  };
}

function ticket(body, { status = 'ready-for-agent', blocked = 'None', owns = '' } = {}) {
  return `# 01: Demo\n\n**Blocked by:** ${blocked}\n\n**Status:** ${status}\n\n${owns ? `**Owns (edit only these):** ${owns}\n\n` : ''}${body}\n`;
}

function run(ticketText, reader, { extra = {} } = {}) {
  return checkFreshness({
    ticketPath: 'docs/plans/demo/issues/01-demo.md',
    plan: { 'docs/plans/demo/issues/01-demo.md': ticketText, ...extra },
    reader,
  });
}

const kinds = (result) => result.hits.map((h) => h.kind);

describe('check-freshness (pure analysis)', () => {
  it('hits a named path that is missing, and none for one that exists', () => {
    const r = run(ticket('Edit `kit/scripts/old.mjs` and `kit/scripts/here.mjs`.'), fakeReader({ files: { 'kit/scripts/here.mjs': 'x\n' } }));
    assert.deepEqual(kinds(r), ['missing-path']);
    assert.match(r.hits[0].claim, /kit\/scripts\/old\.mjs/);
  });

  it('gives no hit for a missing path the ticket marks new, in any of the usual forms', () => {
    const body = 'Build `kit/scripts/a.mjs` (new) and new `kit/scripts/b.mjs`, and `test/c.test.mjs` (new, tests). Later `kit/scripts/a.mjs` again.';
    assert.deepEqual(kinds(run(ticket(body), fakeReader())), []);
  });

  it('hits a backticked identifier, flag or dotted name found nowhere, none when found', () => {
    const files = { 'kit/x.mjs': 'function doThing() {} --known-flag a.b' };
    const body = 'Uses `doThing`, `lostThing`, `--known-flag`, `--gone-flag`, `a.b`, `c.d` and `load_config`.';
    const r = run(ticket(body), fakeReader({ files }));
    const claims = r.hits.filter((h) => h.kind === 'missing-symbol').map((h) => h.claim).sort();
    assert.deepEqual(claims, ['`--gone-flag`', '`c.d`', '`load_config`', '`lostThing`'].sort());
  });

  it('does not search plain words, labels or sentences', () => {
    const r = run(ticket('The `done` status and `ready-for-agent`, `Open question`, `npm test`.'), fakeReader());
    assert.deepEqual(kinds(r), []);
  });

  it('hits a file:line citation past the end of the file or to a missing file', () => {
    const files = { 'kit/short.mjs': 'a\nb\nc' };
    const body = 'See `kit/short.mjs:2`, `kit/short.mjs:99`, `kit/short.mjs:1-50` and `kit/gone.mjs:3`.';
    const r = run(ticket(body), fakeReader({ files }));
    const cites = r.hits.filter((h) => h.kind === 'bad-citation').map((h) => h.claim);
    assert.deepEqual(cites, ['`kit/short.mjs:99`', '`kit/short.mjs:1-50`', '`kit/gone.mjs:3`']);
    assert.ok(!kinds(r).includes('missing-path'), 'a bad citation is not also reported as a path');
  });

  it('hits an Owns file with a later commit, listing its sha and subject', () => {
    const files = { 'kit/a.mjs': 'x', 'kit/b.mjs': 'y' };
    const commits = { 'kit/a.mjs': [{ sha: 'abc1234', subject: 'Rework a' }] };
    const r = run(ticket('Body.', { owns: '`kit/a.mjs`, `kit/b.mjs`.' }), fakeReader({ files, commits }));
    const hits = r.hits.filter((h) => h.kind === 'owns-changed');
    assert.equal(hits.length, 1);
    assert.match(hits[0].claim, /kit\/a\.mjs/);
    assert.match(hits[0].looked, /abc1234 Rework a/);
    assert.deepEqual(r.forReader.changed.map((c) => c.path), ['kit/a.mjs']);
  });

  it('keeps every Owns path after a nested parenthesis in a note', () => {
    const owns = '`kit/a.mjs` (call it; `--dry-run` reports it), `kit/b.mjs` (a pure `quotaVerdict(reading, threshold)`), a new `kit/c.mjs` (run it (twice)), `kit/d.mjs`.';
    const files = { 'kit/a.mjs': 'x', 'kit/b.mjs': 'x', 'kit/c.mjs': 'x', 'kit/d.mjs': 'x' };
    const commits = Object.fromEntries(Object.keys(files).map((f) => [f, [{ sha: 'abc1234', subject: 'later' }]]));
    const extra = { 'docs/plans/demo/issues/02-open.md': ticket('B.', { owns: '`kit/d.mjs`' }) };
    const r = run(ticket('Body.', { owns }), fakeReader({ files, commits }), { extra });
    assert.deepEqual(r.forReader.changed.map((c) => c.path), ['kit/a.mjs', 'kit/b.mjs', 'kit/c.mjs', 'kit/d.mjs']);
    assert.equal(r.hits.filter((h) => h.kind === 'owns-overlap').length, 1);
  });

  it('hits a Blocked by ticket that is not done, none for done, and one that is missing', () => {
    const extra = {
      'docs/plans/demo/issues/02-open.md': '# 02\n\n**Status:** ready-for-agent\n',
      'docs/plans/demo/issues/03-shut.md': '# 03\n\n**Status:** done (2026-12-01)\n',
    };
    const r = run(ticket('Body.', { blocked: '02, 03, 09' }), fakeReader(), { extra });
    const hits = r.hits.filter((h) => h.kind === 'blocked-by');
    assert.equal(hits.length, 2);
    assert.match(hits[0].claim, /02/);
    assert.match(hits[1].claim, /09/);
  });

  it('hits an Owns file shared with another ticket that is not done, none when that one is done', () => {
    const files = { 'kit/a.mjs': 'x' };
    const extra = {
      'docs/plans/demo/issues/02-open.md': ticket('B.', { owns: '`kit/a.mjs`' }),
      'docs/plans/demo/issues/03-shut.md': ticket('B.', { owns: '`kit/a.mjs`', status: 'done' }),
    };
    const r = run(ticket('Body.', { owns: '`kit/a.mjs`' }), fakeReader({ files }), { extra });
    const hits = r.hits.filter((h) => h.kind === 'owns-overlap');
    assert.equal(hits.length, 1);
    assert.match(hits[0].looked, /02-open/);
  });

  it('hits a new manifest whose number is already used in kit/manifest.d', () => {
    const body = 'Add `kit/manifest.d/55-new-thing.manifest` (new) and `kit/manifest.d/99-free.manifest` (new).';
    const r = run(ticket(body), fakeReader({ manifests: ['55-other.manifest', '10-x.manifest'] }));
    const hits = r.hits.filter((h) => h.kind === 'manifest-number');
    assert.equal(hits.length, 1);
    assert.match(hits[0].claim, /55-new-thing/);
    assert.match(hits[0].looked, /55-other\.manifest/);
  });

  it('collects claim sentences for the reader, and skips the Comments section', () => {
    const text = ticket('Nothing loads it today. It is fine. The label does not exist. No lane exists here.\n\n## Comments\n\n- It works now.');
    const r = run(text, fakeReader());
    const sentences = r.forReader.sentences.map((s) => s.sentence);
    assert.equal(sentences.length, 3);
    assert.ok(sentences.some((s) => /today/.test(s)));
    assert.ok(!sentences.some((s) => /works now/.test(s)));
  });
});

describe('check-freshness and plan-check read a ticket the same way', () => {
  it('give the same Owns files when a note has brackets inside brackets', () => {
    const paths = ['kit/a.mjs', 'kit/b.mjs', 'kit/c.mjs', 'kit/d.mjs'];
    const owns = '`kit/a.mjs` (one line), `kit/b.mjs` (a pure `verdict(reading)`), a new `kit/c.mjs` (run it (twice)), `kit/d.mjs`.';
    const files = Object.fromEntries(paths.map((p) => [p, 'x']));
    const commits = Object.fromEntries(paths.map((p) => [p, [{ sha: 'abc1234', subject: 'later' }]]));
    const text = ticket('Body.', { owns });

    const fresh = run(text, fakeReader({ files, commits })).forReader.changed.map((c) => c.path);
    const [overlap] = ownsOverlaps({
      'demo/issues/01-demo.md': text,
      'demo/issues/02-all.md': ticket('Body.', { owns: paths.map((p) => `\`${p}\``).join(', ') }),
    });
    assert.deepEqual(fresh, paths);
    assert.deepEqual(overlap.paths, fresh);
  });

  it('reads the number after "and" in a Blocked by line as a ticket of this plan', () => {
    const r = run(ticket('Body.', { blocked: '02 and 03' }), fakeReader());
    const claims = r.hits.filter((h) => h.kind === 'blocked-by').map((h) => h.claim);
    assert.deepEqual(claims, ['Blocked by 02', 'Blocked by 03']);
  });

  // What each script reads out of ticket 01, seen from outside: the files both call owned, and the blockers.
  const FILES = ['kit/a.mjs', 'kit/b.mjs'];
  const blockersIn = (text) => run(text, fakeReader()).hits.filter((h) => h.kind === 'blocked-by').map((h) => h.claim);
  const ownedIn = (text) => {
    const reader = fakeReader({
      files: Object.fromEntries(FILES.map((p) => [p, 'x'])),
      commits: Object.fromEntries(FILES.map((p) => [p, [{ sha: 'abc1234', subject: 'later' }]])),
    });
    const overlaps = ownsOverlaps({
      'demo/issues/01-demo.md': text,
      'demo/issues/02-all.md': ticket('Body.', { owns: FILES.map((p) => `\`${p}\``).join(', ') }),
    });
    return { fresh: run(text, reader).forReader.changed.map((c) => c.path), plan: overlaps.flatMap((w) => w.paths) };
  };

  it('reads the blockers around a note whose double-backtick span holds a literal backtick', () => {
    assert.deepEqual(blockersIn(ticket('Body.', { blocked: '02 (the output is ``a ` b``), 03' })), ['Blocked by 02', 'Blocked by 03']);
    assert.deepEqual(blockersIn(ticket('Body.', { blocked: '02 (the output is ``a ` ) 99``), 03' })), ['Blocked by 02', 'Blocked by 03']);
    assert.deepEqual(blockersIn(ticket('Body.', { blocked: '02 (one stray ` here), 03' })), ['Blocked by 02', 'Blocked by 03']);
  });

  it('reads the blockers around a note with backslash-escaped punctuation', () => {
    for (const note of ['(prints \\()', '(prints \\) 99)', '(prints \\` and \\()', '(ends in \\\\)', '(prints `\\`)']) {
      assert.deepEqual(blockersIn(ticket('Body.', { blocked: `02 ${note}, 03` })), ['Blocked by 02', 'Blocked by 03'], note);
    }
  });

  it('reads the Owns files around backslash-escaped punctuation', () => {
    for (const owns of [
      '`kit/a.mjs` (prints \\(), `kit/b.mjs`',
      '`kit/a.mjs` (prints \\`), `kit/b.mjs`',
      '`kit/a.mjs`, prints \\`, `kit/b.mjs`',
      '`kit/a.mjs`, prints \\``kit/b.mjs`',
      '`kit/a.mjs` (prints `\\`), `kit/b.mjs`',
    ]) {
      assert.deepEqual(ownedIn(ticket('Body.', { owns })), { fresh: FILES, plan: FILES }, owns);
    }
    const inNote = '`kit/a.mjs` (prints \\), unlike `kit/b.mjs`)';
    assert.deepEqual(ownedIn(ticket('Body.', { owns: inNote })), { fresh: ['kit/a.mjs'], plan: ['kit/a.mjs'] }, inNote);
  });

  it('reads the Owns files around a double-backtick span that holds a literal backtick', () => {
    for (const owns of ['`kit/a.mjs` (prints ``a ` b``), `kit/b.mjs`', '`kit/a.mjs`, prints ``a ` b``, ``kit/b.mjs``']) {
      assert.deepEqual(ownedIn(ticket('Body.', { owns })), { fresh: FILES, plan: FILES }, owns);
    }
  });

  it('reads no blocker of this plan out of another plan\'s name that holds "and"', () => {
    assert.deepEqual(blockersIn(ticket('Body.', { blocked: 'tools-and-2 03' })), []);
    assert.deepEqual(blockersIn(ticket('Body.', { blocked: '02, and 03' })), ['Blocked by 02', 'Blocked by 03']);
  });

  it('skips a path span wrapped over a newline, and reads the next one', () => {
    for (const wrapped of ['`new\nkit/a.mjs`', '`kit/a.mjs\n`', '`\nkit/a.mjs`']) {
      assert.deepEqual(ownedIn(ticket('Body.', { owns: `${wrapped}, \`kit/b.mjs\`` })), { fresh: ['kit/b.mjs'], plan: ['kit/b.mjs'] }, wrapped);
    }
  });

  it('check-freshness holds no pattern or function of its own for these lines', () => {
    const src = readFileSync(CLI, 'utf8');
    const imported = src.match(/import \{([^}]*)\} from '\.\/plan-check\.mjs'/)[1];
    for (const name of ['ownedPaths', 'blockerRefs', 'sharedPaths']) assert.match(imported, new RegExp(`\\b${name}\\b`));
    assert.doesNotMatch(src, /\b(?:blankNotes|ownsPaths|blockersOf|OWNS_LINE|BLOCKED_LINE)\b/);
    assert.doesNotMatch(src, /\\\*\\\*.*(?:Owns|Blocked by)/, 'a regex for the bold Owns or Blocked by label');
  });
});

// CLI runs in a real scratch git repo.
const ID = ['-c', 'user.name=test', '-c', 'user.email=test@example.com'];
const git = (cwd, ...args) => {
  const res = spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
};
const put = (dir, rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const ISSUES = 'docs/plans/demo/issues';

function cli(args, cwd, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
}

function scratch() {
  const repo = createScratchRepo();
  put(repo.dir, 'kit/scripts/real.mjs', 'export function realThing() {}\nline2\nline3\n');
  put(repo.dir, 'kit/manifest.d/30-x.manifest', '# x\n');
  put(
    repo.dir,
    `${ISSUES}/01-fresh.md`,
    ticket('Edit `kit/scripts/real.mjs:2`, `kit/scripts/real.mjs:40`, `kit/scripts/gone.mjs`, `realThing` and `lostThing`, plus `kit/scripts/new.mjs` (new). Add `kit/manifest.d/30-y.manifest` (new).', {
      owns: '`kit/scripts/real.mjs`, `kit/scripts/new.mjs` (new).',
      blocked: '02',
    }),
  );
  put(repo.dir, `${ISSUES}/02-open.md`, ticket('Other.', { owns: '`kit/scripts/real.mjs`' }));
  put(repo.dir, `${ISSUES}/03-done.md`, ticket('Edit `kit/scripts/ghost.mjs`.', { status: 'done' }));
  put(repo.dir, `${ISSUES}/04-wontfix.md`, ticket('Edit `kit/scripts/ghost.mjs`.', { status: 'wontfix' }));
  git(repo.dir, 'add', '-A');
  git(repo.dir, 'commit', '-q', '-m', 'Cut tickets');
  put(repo.dir, 'kit/scripts/real.mjs', 'export function realThing() {}\nchanged\nline3\n');
  git(repo.dir, 'commit', '-qam', 'Change real after the ticket');
  return repo;
}

describe('check-freshness CLI', () => {
  it('reports every kind of hit for a ticket file, ends with the reader section, and exits 0', () => {
    const repo = scratch();
    try {
      const res = cli([join(repo.dir, ISSUES, '01-fresh.md')], repo.dir);
      assert.equal(res.status, 0, res.stderr);
      const out = res.stdout;
      assert.match(out, /01-fresh\.md.*\[missing-path\].*kit\/scripts\/gone\.mjs/);
      assert.match(out, /\[bad-citation\].*kit\/scripts\/real\.mjs:40/);
      assert.match(out, /\[missing-symbol\].*lostThing/);
      assert.match(out, /\[owns-changed\].*kit\/scripts\/real\.mjs.*Change real after the ticket/);
      assert.match(out, /\[blocked-by\].*02/);
      assert.match(out, /\[owns-overlap\].*02-open/);
      assert.match(out, /\[manifest-number\].*30-y/);
      assert.ok(!/\[[a-z-]+\].*kit\/scripts\/new\.mjs/.test(out.replace(/.*owns-.*\n/g, '')), 'a new file is no hit');
      assert.doesNotMatch(out, /realThing`.*\[missing-symbol\]|\[missing-symbol\].*`realThing`/);
      assert.doesNotMatch(out, /real\.mjs:2`/);
      assert.match(out, /\nFor the reader\b[\s\S]*$/);
      assert.ok(out.trimEnd().split('\n').slice(-3).join('\n').length > 0);
    } finally {
      repo.cleanup();
    }
  });

  it('given a plan folder, checks the tickets that are not done or wontfix and skips the rest', () => {
    const repo = scratch();
    try {
      const res = cli([join(repo.dir, 'docs/plans/demo')], repo.dir);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /01-fresh\.md/);
      assert.match(res.stdout, /02-open\.md/);
      assert.doesNotMatch(res.stdout, /03-done/);
      assert.doesNotMatch(res.stdout, /04-wontfix/);
      assert.doesNotMatch(res.stdout, /ghost/);
    } finally {
      repo.cleanup();
    }
  });

  it('reads the repo at --base, so a file added later is still missing there', () => {
    const repo = scratch();
    try {
      const first = git(repo.dir, 'rev-list', '--max-parents=0', 'HEAD');
      const res = cli([join(repo.dir, ISSUES, '01-fresh.md'), '--base', first], repo.dir);
      assert.equal(res.status, 0, res.stderr);
      assert.doesNotMatch(res.stdout, /\[owns-changed\]/);
    } finally {
      repo.cleanup();
    }
  });

  // Code in src/, and a name that only tickets hold, wherever the plans are kept (no `plans_dir` set).
  for (const [ticketFile, sibling] of [
    ['docs/plans/demo/issues/01-a.md', 'docs/plans/other/issues/01-b.md'],
    ['work/plans/demo/issues/01-a.md', 'work/plans/other/issues/01-b.md'],
    ['src/roadmap/01-a.md', 'src/roadmap/spec.md'],
  ]) {
    it(`finds a name that only src/ holds and hits one that only tickets hold, given ${ticketFile}`, () => {
      const repo = createScratchRepo();
      try {
        put(repo.dir, 'src/app.js', 'function loadWidget(){}\n');
        put(repo.dir, ticketFile, ticket('Call `loadWidget()` and `onlyInTickets`.'));
        put(repo.dir, sibling, ticket('Add `onlyInTickets`.', { status: 'done' }));
        git(repo.dir, 'add', '-A');
        git(repo.dir, 'commit', '-q', '-m', 'Code and tickets');
        const before = git(repo.dir, 'rev-parse', 'HEAD');
        git(repo.dir, 'mv', dirname(ticketFile), 'moved');
        git(repo.dir, 'commit', '-q', '-m', 'Move the plan');
        const res = cli([join(repo.dir, 'moved/01-a.md'), '--base', before], repo.dir);
        assert.equal(res.status, 0, res.stderr);
        assert.doesNotMatch(res.stdout, /loadWidget/);
        assert.match(res.stdout, /\[missing-symbol\] `onlyInTickets`/);
      } finally {
        repo.cleanup();
      }
    });
  }

  it('leaves Markdown out of the name search whichever pathspec variable is set', () => {
    const repo = createScratchRepo();
    try {
      put(repo.dir, 'src/app.js', 'function loadWidget(){}\n');
      put(repo.dir, `${ISSUES}/01-a.md`, ticket('Call `loadWidget()` and `onlyInTickets`.'));
      git(repo.dir, 'add', '-A');
      git(repo.dir, 'commit', '-q', '-m', 'Code and a ticket');
      for (const name of ['GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_LITERAL_PATHSPECS']) {
        const res = cli([join(repo.dir, ISSUES, '01-a.md')], repo.dir, { [name]: '1' });
        assert.equal(res.status, 0, res.stderr);
        assert.doesNotMatch(res.stdout, /loadWidget/, name);
        assert.match(res.stdout, /\[missing-symbol\] `onlyInTickets`/, name);
      }
    } finally {
      repo.cleanup();
    }
  });

  it('exits non-zero for a bad argument, and 0 for hits', () => {
    const repo = scratch();
    try {
      assert.notEqual(cli([], repo.dir).status, 0);
      assert.notEqual(cli([join(repo.dir, 'nope.md')], repo.dir).status, 0);
      assert.notEqual(cli([join(repo.dir, ISSUES, '01-fresh.md'), '--bogus'], repo.dir).status, 0);
      assert.notEqual(cli([join(repo.dir, ISSUES, '01-fresh.md'), '--base', 'no-such-ref'], repo.dir).status, 0);
      assert.equal(cli([join(repo.dir, ISSUES, '01-fresh.md')], repo.dir).status, 0);
    } finally {
      repo.cleanup();
    }
  });
});

describe('check-freshness wiring', () => {
  const read = (p) => readFileSync(join(REPO_ROOT, p), 'utf8');

  it('is listed in the plan-check manifest', () => {
    assert.match(read('kit/manifest.d/30-plan-check.manifest'), /^scripts\/check-freshness\.mjs:scripts\/check-freshness\.mjs$/m);
  });

  it('the wave-brief template carries the step, without a harness or model name', () => {
    const t = read('kit/templates/wave-brief.md');
    assert.match(t, /node scripts\/check-freshness\.mjs docs\/plans\/<feature>/);
    assert.match(t, /older than a few days/);
    assert.match(t, /For the reader/);
  });

  it('the issue-tracker doc says where the freshness check looks for a name', () => {
    const doc = read('kit/docs/agents/issue-tracker.md');
    const section = doc.slice(doc.indexOf('## Freshness check'), doc.indexOf('## When a skill says "publish'));
    assert.match(section, /in no tracked file at the base ref other than Markdown/);
  });

  it('the issue-tracker doc has the Freshness check paragraph and the spec-row line, and the mirror matches', () => {
    const doc = read('kit/docs/agents/issue-tracker.md');
    assert.match(doc, /## Freshness check/);
    assert.ok(doc.indexOf('## Plan check') < doc.indexOf('## Freshness check'));
    assert.ok(doc.indexOf('## Freshness check') < doc.indexOf('## When a skill says "publish to the issue tracker"'));
    assert.match(doc, /after the last row/);
    assert.match(doc, /missing-row/);
    assert.equal(read('docs/agents/issue-tracker.md'), doc);
  });
});
