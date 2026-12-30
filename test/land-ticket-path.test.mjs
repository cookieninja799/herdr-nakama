// Ticket 57: land resolves the ticket to its plan path and asks the call log by that path,
// so a ticket number shared across plans is told apart. Each test runs the real land script
// against a scratch repo with a local bare remote under the OS temp directory.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { rmSync, writeFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit', 'scripts');
const CV03 = 'docs/plans/crew-visibility/issues/03-crew-status.md';
const PB03 = 'docs/plans/push-back/issues/03-call-sheet.md';
const V33 = 'docs/plans/v1/issues/33-land-requires-review.md';
const PLAN_FILES = [CV03, PB03, V33, 'docs/plans/crew-visibility/spec.md'];

function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}
function sh(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
}

// A scratch repo whose main holds three plans: crew-visibility and push-back both have a 03,
// v1 alone has a 33.
function fixture(files = PLAN_FILES, conf = '') {
  const base = makeTempRoot('nakama-land-ticket-');
  const bare = join(base, 'remote.git');
  const work = join(base, 'work');
  sh(base, 'init', '-q', '--bare', bare);
  sh(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  sh(base, 'clone', '-q', bare, work);
  sh(work, 'config', 'user.name', 'Test');
  sh(work, 'config', 'user.email', 'test@example.com');
  sh(work, 'checkout', '-q', '-B', 'main');
  writeFileSync(join(work, '.nakama.conf'), `check_command=true\n${conf}`);
  for (const f of files) {
    mkdirSync(dirname(join(work, f)), { recursive: true });
    writeFileSync(join(work, f), `# ${f}\n`);
  }
  sh(work, 'add', '.');
  sh(work, 'commit', '-q', '-m', 'base');
  sh(work, 'push', '-q', 'origin', 'main');
  return { base, bare, work, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

// Cuts a branch with one code commit and returns its head.
function branchWithWork(f, branch) {
  sh(f.work, 'switch', '-q', '-c', branch, 'main');
  writeFileSync(join(f.work, `${branch}.txt`), 'x\n');
  sh(f.work, 'add', '.');
  sh(f.work, 'commit', '-q', '-m', `work on ${branch}`);
  sh(f.work, 'switch', '-q', 'main');
  return sh(f.work, 'rev-parse', branch);
}

function logLines(f, lines) {
  const text = lines.flat().map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })).join('\n');
  writeFileSync(join(f.work, '.git', 'calls.jsonl'), `${text}\n`, { flag: 'a' });
}
let n = 0;
const buildLog = (ticket) => ({ id: `b${n += 1}`, callee: 'shipwright', ticket, result: 'DONE shipwright x: shipped', model: 'build-1', provider: 'maker-a' });
// A review as dispatch records it: a start line, then a result line with the same id.
const reviewLog = (head, ticket) => {
  const b = { id: `r${n += 1}`, callee: 'swordsman', ticket, model: 'rev-1', provider: 'maker-b' };
  return [{ ...b, result: null }, { ...b, result: `PASS ${head}` }];
};

function land(f, ...args) {
  return spawnSync(process.execPath, [join(KIT, 'land.mjs'), ...args], {
    cwd: f.cwd ?? f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, ...f.env },
  });
}
const landed = (f, branch) => sh(f.bare, 'rev-parse', 'main') === sh(f.work, 'rev-parse', 'main')
  && sh(f.bare, 'ls-tree', '--name-only', 'main').split('\n').includes(`${branch}.txt`);
const mainUnmoved = (f, before) => sh(f.bare, 'rev-parse', 'main') === before;

describe('land finds the ticket by its plan path (ticket 57)', () => {
  it('a plan prefix in the branch name picks the plan: v1-cv03 lands on a review logged under the crew-visibility path, though push-back also logged a 03', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'v1-cv03');
      // push-back's 03 is in the log too, so a bare "03" would match neither path.
      logLines(f, [buildLog(PB03), buildLog(CV03), reviewLog(head, CV03)]);
      const res = land(f, 'v1-cv03');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-cv03'));
    } finally { f.cleanup(); }
  });

  it('the prefix picks only its own plan: a review logged under push-back 03 does not land v1-cv03, and the refusal names the resolved path', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'v1-cv03');
      const before = sh(f.bare, 'rev-parse', 'main');
      logLines(f, [buildLog(PB03), reviewLog(head, PB03)]);
      sh(f.work, 'worktree', 'add', '-q', join(f.base, 'ticket'), 'v1-cv03');
      const res = land(f, 'v1-cv03');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /review-required/);
      assert.ok(res.stderr.includes(`ticket ${CV03} has no recorded review of v1-cv03`), res.stderr);
      assert.ok(res.stderr.includes(`/ticket/${CV03} --cwd `), res.stderr);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('--ticket <path> asks by that path, whatever the branch name says', () => {
    const f = fixture();
    try {
      // The branch name says push-back 03; the flag says crew-visibility 03.
      const head = branchWithWork(f, 'v1-pb03');
      logLines(f, [buildLog(CV03), reviewLog(head, CV03)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const byName = land(f, 'v1-pb03');
      assert.equal(byName.status, 1);
      assert.ok(byName.stderr.includes(`ticket ${PB03} has no recorded review`), byName.stderr);
      assert.ok(mainUnmoved(f, before));
      const res = land(f, '--ticket', CV03, 'v1-pb03');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-pb03'));
    } finally { f.cleanup(); }
  });

  it('--ticket works after the branch, in the --ticket=<path> form, with a leading ./, and for a branch with no number', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'status-board');
      logLines(f, [buildLog(CV03), reviewLog(head, CV03)]);
      const res = land(f, 'status-board', `--ticket=./${CV03}`);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'status-board'));
    } finally { f.cleanup(); }
  });

  it('--ticket with a path that is not on origin main is refused, and so is --ticket with no path', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'v1-cv03');
      logLines(f, [buildLog(CV03), reviewLog(head, CV03)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const missing = 'docs/plans/crew-visibility/issues/99-nope.md';
      const res = land(f, '--ticket', missing, 'v1-cv03');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(res.stderr.includes(missing), res.stderr);
      assert.match(res.stderr, /origin\/main/);
      assert.match(res.stderr, /\n {2}Fix: /);
      const bare = land(f, 'v1-cv03', '--ticket');
      assert.equal(bare.status, 1);
      assert.match(bare.stderr, /--ticket needs a path/);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('a bare number held by one plan (v1-33) is asked by its path, and lands with the review logged by path', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'v1-33');
      // Another plan's path for another number is in the log; it does not get in the way.
      logLines(f, [buildLog(CV03), buildLog(V33)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const unreviewed = land(f, 'v1-33');
      assert.equal(unreviewed.status, 1);
      assert.ok(unreviewed.stderr.includes(`ticket ${V33} has no recorded review of v1-33`), unreviewed.stderr);
      assert.ok(mainUnmoved(f, before));
      logLines(f, [reviewLog(head, V33)]);
      const res = land(f, 'v1-33');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-33'));
    } finally { f.cleanup(); }
  });

  it('a bare number held by one plan (v1-33) lands with the build and review logged by number, as before', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'v1-33');
      logLines(f, [buildLog('33')]);
      const unreviewed = land(f, 'v1-33');
      assert.equal(unreviewed.status, 1);
      assert.ok(unreviewed.stderr.includes(`ticket ${V33} has no recorded review of v1-33`), unreviewed.stderr);
      logLines(f, [reviewLog(head, '33')]);
      const res = land(f, 'v1-33');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-33'));
    } finally { f.cleanup(); }
  });

  it('a bare number held by several plans, with no prefix or flag, is refused naming each candidate and --ticket <path>', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'v1-03');
      // Even a legacy review by bare number does not let land guess the plan.
      logLines(f, [buildLog('03'), reviewLog(head, '03')]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 'v1-03');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(res.stderr.includes(CV03), res.stderr);
      assert.ok(res.stderr.includes(PB03), res.stderr);
      assert.ok(res.stderr.includes('--ticket <path>'), res.stderr);
      assert.ok(mainUnmoved(f, before));
      // The flag picks one, and the legacy line still counts for it.
      const picked = land(f, '--ticket', CV03, 'v1-03');
      assert.equal(picked.status, 0, picked.stderr);
      assert.ok(landed(f, 'v1-03'));
    } finally { f.cleanup(); }
  });

  it('a prefix that matches no plan folder is not usable: the bare-number rule applies', () => {
    const f = fixture();
    try {
      const head33 = branchWithWork(f, 'fix33');
      const head03 = branchWithWork(f, 'fix03');
      logLines(f, [buildLog(V33), reviewLog(head33, V33), buildLog(CV03), reviewLog(head03, CV03)]);
      const amb = land(f, 'fix03');
      assert.equal(amb.status, 1);
      assert.match(amb.stderr, /land refused by ticket-path/);
      assert.ok(amb.stderr.includes(CV03) && amb.stderr.includes(PB03), amb.stderr);
      const res = land(f, 'fix33');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'fix33'));
    } finally { f.cleanup(); }
  });

  it('a prefix shared by two plan folders is not usable either', () => {
    const other = 'docs/plans/code-vault/issues/03-locks.md';
    const f = fixture([...PLAN_FILES, other]);
    try {
      const head = branchWithWork(f, 'v1-cv03');
      logLines(f, [buildLog(CV03), reviewLog(head, CV03)]);
      const res = land(f, 'v1-cv03');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by ticket-path/);
      for (const p of [CV03, PB03, other]) assert.ok(res.stderr.includes(p), res.stderr);
    } finally { f.cleanup(); }
  });

  it('a prefix that picks a plan with no such ticket is refused, not sent to another plan', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'v1-cv33');
      logLines(f, [buildLog(V33), reviewLog(head, V33)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 'v1-cv33');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.match(res.stderr, /crew-visibility/);
      assert.ok(res.stderr.includes('--ticket <path>'), res.stderr);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('the plan folders are read from origin main, so a ticket file added on the branch does not change the answer', () => {
    const f = fixture();
    try {
      // The branch adds a second 33 in another plan; origin main still holds one.
      sh(f.work, 'switch', '-q', '-c', 'v1-33', 'main');
      const extra = 'docs/plans/push-back/issues/33-extra.md';
      writeFileSync(join(f.work, extra), '# extra\n');
      writeFileSync(join(f.work, 'v1-33.txt'), 'x\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'work');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(V33)]);
      const unreviewed = land(f, 'v1-33');
      assert.equal(unreviewed.status, 1);
      assert.ok(unreviewed.stderr.includes(`ticket ${V33} has no recorded review of v1-33`), unreviewed.stderr);
      logLines(f, [reviewLog(sh(f.work, 'rev-parse', 'v1-33'), V33)]);
      const res = land(f, 'v1-33');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-33'));
    } finally { f.cleanup(); }
  });
});

// Ticket 59: a branch whose own commits add the ticket file it lands is accepted by --ticket.
const V58 = 'docs/plans/v1/issues/58-ticket-freshness-check.md';

// Cuts a branch that adds the given files (plus one code file) and returns its head.
function branchAdding(f, branch, files, changes = {}) {
  sh(f.work, 'switch', '-q', '-c', branch, 'main');
  for (const file of files) {
    mkdirSync(dirname(join(f.work, file)), { recursive: true });
    writeFileSync(join(f.work, file), `# ${file}\n`);
  }
  for (const [file, text] of Object.entries(changes)) writeFileSync(join(f.work, file), text);
  writeFileSync(join(f.work, `${branch}.txt`), 'x\n');
  sh(f.work, 'add', '.');
  sh(f.work, 'commit', '-q', '-m', `work on ${branch}`);
  sh(f.work, 'switch', '-q', 'main');
  return sh(f.work, 'rev-parse', branch);
}

describe('land lands a branch that adds its own ticket file (ticket 59)', () => {
  it('--ticket <path> of a file the branch adds is accepted, and the review is asked by that path', () => {
    const f = fixture();
    try {
      const head = branchAdding(f, 'v1-58', [V58]);
      logLines(f, [buildLog(V58)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const unreviewed = land(f, '--ticket', V58, 'v1-58');
      assert.equal(unreviewed.status, 1);
      assert.doesNotMatch(unreviewed.stderr, /ticket-path/);
      assert.ok(unreviewed.stderr.includes(`ticket ${V58} has no recorded review of v1-58`), unreviewed.stderr);
      assert.ok(mainUnmoved(f, before));
      logLines(f, [reviewLog(head, V58)]);
      const res = land(f, '--ticket', V58, 'v1-58');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-58'));
    } finally { f.cleanup(); }
  });

  it('open point: with no --ticket, a branch that adds its ticket falls back to the bare number and already lands on a review logged by number', () => {
    const f = fixture();
    try {
      const head = branchAdding(f, 'v1-58', [V58]);
      logLines(f, [buildLog('58'), reviewLog(head, '58')]);
      const res = land(f, 'v1-58');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-58'));
    } finally { f.cleanup(); }
  });

  it('open point: a review logged under the added ticket path is readable, with --ticket and by the bare number too', () => {
    const f = fixture();
    try {
      const head = branchAdding(f, 'v1-58', [V58]);
      logLines(f, [buildLog(V58), reviewLog(head, V58)]);
      const res = land(f, 'v1-58', '--ticket', V58);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-58'));
      // Same log, a fresh scratch: the bare number 58 finds the path-logged review as well.
      const g = fixture();
      try {
        const gh = branchAdding(g, 'v1-58', [V58]);
        logLines(g, [buildLog(V58), reviewLog(gh, V58)]);
        const bare = land(g, 'v1-58');
        assert.equal(bare.status, 0, bare.stderr);
        assert.ok(landed(g, 'v1-58'));
      } finally { g.cleanup(); }
    } finally { f.cleanup(); }
  });

  it('a path that is on neither origin main nor added by the branch is refused, and the refusal says a ticket the branch adds is accepted', () => {
    const f = fixture();
    try {
      // The branch adds a different ticket; the named one exists nowhere.
      const head = branchAdding(f, 'v1-58', [V58]);
      logLines(f, [buildLog(V58), reviewLog(head, V58)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const missing = 'docs/plans/v1/issues/77-nope.md';
      const res = land(f, '--ticket', missing, 'v1-58');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(res.stderr.includes(missing), res.stderr);
      assert.match(res.stderr, /adds/);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('a ticket file the branch renames is refused: the destination is not a true add, so the branch cannot pick its own ticket', () => {
    const f = fixture();
    try {
      const moved = 'docs/plans/v1/issues/61-moved.md';
      sh(f.work, 'switch', '-q', '-c', 'v1-61', 'main');
      sh(f.work, 'mv', V33, moved);
      writeFileSync(join(f.work, 'v1-61.txt'), 'x\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'rename');
      sh(f.work, 'switch', '-q', 'main');
      const head = sh(f.work, 'rev-parse', 'v1-61');
      logLines(f, [buildLog(moved), reviewLog(head, moved)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', moved, 'v1-61');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(res.stderr.includes(moved), res.stderr);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('a ticket file the branch copies (the source edited in the same branch) is refused too', () => {
    const f = fixture();
    try {
      const copy = 'docs/plans/v1/issues/62-copied.md';
      sh(f.work, 'switch', '-q', '-c', 'v1-62', 'main');
      writeFileSync(join(f.work, copy), `# ${V33}\n`);
      writeFileSync(join(f.work, V33), `# ${V33}\nedited on the branch\n`);
      writeFileSync(join(f.work, 'v1-62.txt'), 'x\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'copy');
      sh(f.work, 'switch', '-q', 'main');
      const head = sh(f.work, 'rev-parse', 'v1-62');
      logLines(f, [buildLog(copy), reviewLog(head, copy)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', copy, 'v1-62');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('a ticket file the branch copies unchanged from an untouched origin ticket is refused', () => {
    const f = fixture();
    try {
      const copy = 'docs/plans/v1/issues/63-copied.md';
      sh(f.work, 'switch', '-q', '-c', 'v1-63', 'main');
      writeFileSync(join(f.work, copy), readFileSync(join(f.work, V33)));
      writeFileSync(join(f.work, 'v1-63.txt'), 'x\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'copy');
      sh(f.work, 'switch', '-q', 'main');
      const head = sh(f.work, 'rev-parse', 'v1-63');
      logLines(f, [buildLog(copy), reviewLog(head, copy)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', copy, 'v1-63');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('a ticket file added to the branch after its head was read is refused: the head being landed does not hold it (ticket 187)', () => {
    const f = fixture();
    try {
      const later = branchAdding(f, 'later', [V58]);
      const head = branchAdding(f, 'v1-58', []);
      logLines(f, [buildLog(V58), reviewLog(head, V58)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      // A git on PATH that moves the branch right after land's first read of its head.
      const bin = join(f.base, 'bin');
      mkdirSync(bin);
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      writeFileSync(join(bin, 'git'), `#!/bin/sh
"${real}" "$@"
code=$?
if [ "$*" = 'rev-parse --verify --quiet refs/heads/v1-58' ] && [ ! -e "${f.base}/moved" ]; then
  : > "${f.base}/moved"
  "${real}" update-ref refs/heads/v1-58 ${later}
fi
exit $code
`, { mode: 0o755 });
      const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), '--ticket', V58, 'v1-58'], {
        cwd: f.work, encoding: 'utf8',
        env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(sh(f.work, 'rev-parse', 'v1-58'), later, 'the branch moved during the land');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('a ticket file the branch adds and then deletes is refused: the branch ends without it', () => {
    const f = fixture();
    try {
      sh(f.work, 'switch', '-q', '-c', 'v1-58', 'main');
      mkdirSync(dirname(join(f.work, V58)), { recursive: true });
      writeFileSync(join(f.work, V58), '# draft\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'add ticket');
      sh(f.work, 'rm', '-q', V58);
      writeFileSync(join(f.work, 'v1-58.txt'), 'x\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'drop ticket');
      sh(f.work, 'switch', '-q', 'main');
      const head = sh(f.work, 'rev-parse', 'v1-58');
      logLines(f, [buildLog(V58), reviewLog(head, V58)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', V58, 'v1-58');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('an untracked file (never committed on the branch) is refused', () => {
    const f = fixture();
    try {
      const head = branchAdding(f, 'v1-58', []);
      mkdirSync(dirname(join(f.work, V58)), { recursive: true });
      writeFileSync(join(f.work, V58), '# only on disk\n');
      logLines(f, [buildLog(V58), reviewLog(head, V58)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', V58, 'v1-58');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(mainUnmoved(f, before));
    } finally { f.cleanup(); }
  });

  it('a ticket file on origin main that the branch deletes: asked by the main copy', () => {
    const f = fixture();
    try {
      sh(f.work, 'switch', '-q', '-c', 'v1-60', 'main');
      sh(f.work, 'rm', '-q', V33);
      writeFileSync(join(f.work, 'v1-60.txt'), 'x\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'delete');
      sh(f.work, 'switch', '-q', 'main');
      const head = sh(f.work, 'rev-parse', 'v1-60');
      logLines(f, [buildLog(V33), reviewLog(head, V33)]);
      const res = land(f, '--ticket', V33, 'v1-60');
      // The path is on origin main, so the main copy decides; the branch cannot change that by deleting it.
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-60'));
    } finally { f.cleanup(); }
  });

  it('a branch that modifies a ticket file already on origin main is still checked against the main copy', () => {
    const f = fixture();
    try {
      const head = branchAdding(f, 'v1-33', [], { [V33]: '# rewritten on the branch\n' });
      logLines(f, [buildLog(V33), reviewLog(head, V33)]);
      const res = land(f, '--ticket', V33, 'v1-33');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-33'));
      // The main copy is the one asked: a path the branch modifies is not read as added.
      assert.equal(sh(f.work, 'cat-file', '-t', `origin/main:${V33}`), 'blob');
    } finally { f.cleanup(); }
  });
});

describe('land finds a call started under the canonical key (ticket 65)', () => {
  it('a review logged under the path from the worktree top lands from the main checkout, though the start came from a sibling spelling', () => {
    const f = fixture();
    try {
      const head = branchWithWork(f, 'v1-cv03');
      // dispatch run from another checkout logs the plain path, never "../<worktree>/...".
      logLines(f, [buildLog(CV03), reviewLog(head, CV03)]);
      const res = land(f, 'v1-cv03');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-cv03'));
    } finally { f.cleanup(); }
  });
});

function expectWithdrawn(f, res, before) {
  assert.ok(mainUnmoved(f, before), res.stderr);
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /land refused by ticket-path/);
  assert.match(res.stderr, /Fix: .*--ticket .*shared checkout.*absolute/);
  assert.ok(res.stderr.includes(realpathSync(f.work)), res.stderr);
}

describe('land resolves --ticket from the shared checkout (tickets 116 and 267)', () => {
  for (const [label, ticket] of [
    ['absolute', (f) => join(f.work, CV03)],
    ['relative to a subfolder', () => '../crew-visibility/issues/03-crew-status.md'],
    ['in a linked worktree', (f) => {
      const sibling = join(f.base, 'sibling');
      sh(f.work, 'worktree', 'add', '-q', '--detach', sibling, 'main');
      return join(sibling, CV03);
    }],
  ]) {
    it(`267 narrow: ${label} argument`, () => {
      const f = fixture();
      try {
        const head = branchWithWork(f, 'v1-pb03');
        logLines(f, [buildLog(CV03), reviewLog(head, CV03)]);
        f.cwd = join(f.work, 'docs/plans/v1');
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = land(f, '--ticket', ticket(f), 'v1-pb03');
        if (label === 'absolute') {
          assert.equal(res.status, 0, res.stderr);
          assert.ok(landed(f, 'v1-pb03'));
        } else expectWithdrawn(f, res, before);
      } finally { f.cleanup(); }
    });
  }

  it('refuses the same ticket path in a different repository', () => {
    const f = fixture();
    const other = fixture();
    try {
      const head = branchWithWork(f, 'v1-cv03');
      const before = sh(f.bare, 'rev-parse', 'main');
      logLines(f, [buildLog(CV03), reviewLog(head, CV03)]);
      const res = land(f, '--ticket', join(other.work, CV03), 'v1-cv03');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land refused by ticket-path/);
      expectWithdrawn(f, res, before);
      // Through "..", to no file at all: the same refusal, not a git error.
      assert.match(land(f, '--ticket', `${realpathSync(f.work)}/../gone/${CV03}`, 'v1-cv03').stderr, /land refused by ticket-path/);
      assert.ok(mainUnmoved(f, before));
    } finally { other.cleanup(); f.cleanup(); }
  });
});

describe('land reads the plans folder setting (v1 174)', () => {
  const W33 = 'work/plans/v1/issues/33-land-requires-review.md';
  const ON3 = 'docs/plans/onboarding/issues/03-first.md';

  // Lands `branch` with a passing review logged under `ticket`.
  function tryLand(t, f, branch, ticket, args = [branch]) {
    t.after(f.cleanup);
    const head = branchWithWork(f, branch);
    logLines(f, [buildLog(ticket), reviewLog(head, ticket)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    return { res: land(f, ...args), before };
  }

  for (const value of ['work/plans', './work//plans/']) {
    it(`finds the ticket under plans_dir=${value}`, (t) => {
      // docs/plans holds a 33 too: reading the fixed folder would pick that one.
      const f = fixture([V33, W33], `plans_dir=${value}\n`);
      const { res } = tryLand(t, f, 'v1-33', W33);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-33'));
    });
  }

  for (const value of ['..', '/etc', '.', 'work/*', 'wrok/plans']) {
    it(`refuses plans_dir=${value}, and never falls back to docs/plans`, (t) => {
      const f = fixture([V33, W33], `plans_dir=${value}\n`);
      const { res, before } = tryLand(t, f, 'v1-33', V33);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /plans_dir/);
      assert.ok(mainUnmoved(f, before));
    });
  }

  it('refuses a branch whose ticket a set folder lacks, never asking by bare number', (t) => {
    const W04 = 'work/plans/v1/issues/04-x.md';
    const A03 = 'docs/plans/alpha/issues/03-a.md';
    const f = fixture([W04, A03, 'docs/plans/beta/issues/03-b.md'], 'plans_dir=work/plans\n');
    const { res, before } = tryLand(t, f, 'x-3', A03);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /land refused by ticket-path/);
    assert.match(res.stderr, /\(plans_dir\).*ticket 3 for x-3/);
    assert.match(res.stderr, /\n {2}Fix: .*--ticket <path>.*rename the branch/);
    assert.ok(mainUnmoved(f, before));
  });

  it('does not let a stale checkout with a file on the way veto origin\'s folder', (t) => {
    const f = fixture([V33], 'plans_dir=work/plans\n');
    writeFileSync(join(f.work, 'work'), '');
    sh(f.work, 'add', 'work');
    sh(f.work, 'commit', '-q', '-m', 'a file at work');
    const old = sh(f.work, 'rev-parse', 'HEAD');
    sh(f.work, 'rm', '-q', 'work');
    mkdirSync(dirname(join(f.work, W33)), { recursive: true });
    writeFileSync(join(f.work, W33), '# 33\n');
    sh(f.work, 'add', '.');
    sh(f.work, 'commit', '-q', '-m', 'the plans folder');
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'reset', '-q', '--hard', old);
    const { res } = tryLand(t, f, 'v1-33', W33);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(landed(f, 'v1-33'));
  });

  for (const [was, now, right] of [['', 'plans_dir=work/plans\n', W33], ['plans_dir=work/plans\n', '', V33], ['plans_dir=..\n', 'plans_dir=work/plans\n', W33]]) {
    it(`asks by origin's setting (${now.trim() || 'none'}) from a stale checkout (${was.trim() || 'none'})`, (t) => {
      const f = fixture([V33, W33], was);
      const old = sh(f.work, 'rev-parse', 'HEAD');
      writeFileSync(join(f.work, '.nakama.conf'), `check_command=true\n${now}`);
      sh(f.work, 'commit', '-q', '-a', '-m', 'change the setting');
      sh(f.work, 'push', '-q', 'origin', 'main');
      sh(f.work, 'reset', '-q', '--hard', old);
      const { res } = tryLand(t, f, 'v1-33', right);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'v1-33'));
    });
  }

  it('lands with --ticket while the setting is refused, so it can be corrected', (t) => {
    const f = fixture([V33], 'plans_dir=..\n');
    const { res } = tryLand(t, f, 'v1-33', V33, ['--ticket', V33, 'v1-33']);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(landed(f, 'v1-33'));
  });

  it('does not let a branch worktree\'s .nakama.conf pick the folder: land runs on main only', (t) => {
    const theirs = 'work/plans/v1/issues/03-theirs.md';
    const mine = 'docs/plans/v1/issues/03-mine.md';
    const f = fixture([theirs, mine], 'plans_dir=work/plans\n');
    t.after(f.cleanup);
    const tree = join(f.base, 'tree');
    sh(f.work, 'worktree', 'add', '-q', '-b', 'v1-03', tree, 'main');
    writeFileSync(join(tree, '.nakama.conf'), 'check_command=true\nplans_dir=docs/plans\n');
    sh(tree, 'add', '.');
    sh(tree, 'commit', '-q', '-m', 'own plans folder');
    logLines(f, [buildLog(mine), reviewLog(sh(tree, 'rev-parse', 'HEAD'), mine)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land({ ...f, work: tree }, 'v1-03');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /land refused by on-main/);
    assert.ok(mainUnmoved(f, before));
  });

  // The commands a refusal prints, whole, and one of them typed into a shell.
  const printedCommands = (res) => [...res.stderr.matchAll(/^ {4}(\S+ .*--ticket .*)$/gm)].map((m) => m[1]);
  const script = join(KIT, 'land.mjs');
  const word = (text) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
  const printed = (f, file) => `node ${word(script)} --ticket ${word(join(realpathSync(f.work), file))} on03`;
  const typed = (f, command, repo = f.work) => spawnSync('/bin/sh', ['-c', command], { cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: repo } });

  // Origin's main is asked for the setting: a link there stops land, and a file it does not have may only refuse.
  for (const [how, target] of [['linked to a tracked file', 'config/n.conf'], ['linked to a git-ignored file', 'private/n.conf'], ['linked to a file outside the repo', '../n.conf'], ['not tracked', null]]) {
    it(`does not pick a ticket by a .nakama.conf that is ${how}${target ? '' : ', and prints a command that lands'}`, (t) => {
      const f = fixture([V33, W33]);
      const file = join(f.work, target ?? '.nakama.conf');
      sh(f.work, 'rm', '-q', '.nakama.conf');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'check_command=true\nplans_dir=work/plans\n');
      if (target) symlinkSync(target, join(f.work, '.nakama.conf'));
      writeFileSync(join(f.work, '.gitignore'), target ? 'private/\n' : '.nakama.conf\n');
      sh(f.work, 'add', '-A');
      sh(f.work, 'commit', '-q', '-m', 'the config');
      sh(f.work, 'push', '-q', 'origin', 'main');
      const { res, before } = tryLand(t, f, 'v1-33', W33);
      assert.notEqual(res.status, 0);
      assert.ok(mainUnmoved(f, before));
      if (target) {
        assert.match(res.stderr, /^land: \.nakama\.conf on origin\/main cannot be read: it is a link/);
        // Nothing lands while the config is a link, so no command may be offered.
        assert.doesNotMatch(res.stderr, /--ticket/);
        return;
      }
      assert.match(res.stderr, /plans_dir names work\/plans, but origin\/main has no \.nakama\.conf/);
      const [command, ...more] = printedCommands(res);
      assert.deepEqual(more, []);
      const right = typed(f, command);
      assert.equal(right.status, 0, right.stderr);
      assert.ok(landed(f, 'v1-33'));
    });
  }

  // Origin's setting is work/plans, where ticket 33 has a FAIL. A local replacement object shows git something else.
  for (const [what, real, fake] of [
    ['the config', 'origin/main:.nakama.conf', 'fake:.nakama.conf'],
    ['the whole tree', 'origin/main^{tree}', 'fake^{tree}'],
    ['the plans folder', 'origin/main:work/plans', 'fake:work/plans'],
  ]) {
    it(`does not land over a FAIL when a local replacement object stands in for ${what}`, (t) => {
      const f = fixture([V33, W33], 'plans_dir=work/plans\n');
      t.after(f.cleanup);
      const stray = 'work/plans/q/issues/33-land-requires-review.md';
      const head = branchWithWork(f, 'x-33');
      sh(f.work, 'switch', '-q', '-c', 'fake');
      if (what === 'the plans folder') sh(f.work, 'mv', 'work/plans/v1', 'work/plans/q');
      else writeFileSync(join(f.work, '.nakama.conf'), 'check_command=true\n');
      sh(f.work, 'commit', '-q', '-a', '-m', 'not on origin');
      sh(f.work, 'switch', '-q', 'main');
      sh(f.work, 'replace', sh(f.work, 'rev-parse', real), sh(f.work, 'rev-parse', fake));
      sh(f.work, 'reset', '-q', '--hard');
      logLines(f, [[V33, 'PASS'], [stray, 'PASS'], [W33, 'FAIL']].flatMap(([ticket, verdict]) => [buildLog(ticket), reviewLog(head, ticket).map((l) => ({ ...l, result: l.result && `${verdict} ${head}` }))]));
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 'x-33');
      assert.notEqual(res.status, 0);
      assert.ok(res.stderr.includes(`ticket ${W33}: the newest review of`), res.stderr);
      assert.ok(mainUnmoved(f, before));
    });
  }

  // The checkout is behind origin, and an old link there must not decide which review counts.
  // Origin's main (or its branch `to`) moves on by `change`; the checkout stays where it was.
  function leaveBehind(f, change, to = 'main') {
    const old = sh(f.work, 'rev-parse', 'HEAD');
    change();
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'the next main');
    sh(f.work, 'push', '-q', 'origin', `HEAD:refs/heads/${to}`);
    sh(f.work, 'reset', '-q', '--hard', old);
  }
  const relink = (f, file, target) => {
    rmSync(join(f.work, file), { force: true });
    mkdirSync(dirname(join(f.work, file)), { recursive: true });
    symlinkSync(target, join(f.work, file));
  };

  for (const [what, before] of [['is still a plain file without the setting', false], ['is the same link, to a file without the setting', true]]) {
    it(`does not land by docs/plans from a stale checkout whose .nakama.conf ${what}, when origin's link names another folder`, (t) => {
      const f = fixture([V33, W33, 'config/n.conf']);
      if (before) {
        relink(f, '.nakama.conf', 'config/n.conf');
        sh(f.work, 'commit', '-q', '-a', '-m', 'link the config');
        sh(f.work, 'push', '-q', 'origin', 'main');
      }
      leaveBehind(f, () => {
        writeFileSync(join(f.work, 'config/n.conf'), 'check_command=true\nplans_dir=work/plans\n');
        relink(f, '.nakama.conf', 'config/n.conf');
      });
      const { res, before: main } = tryLand(t, f, 'x-33', V33);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /^land: \.nakama\.conf on origin\/main cannot be read: it is a link/);
      assert.ok(mainUnmoved(f, main));
    });
  }

  it('does not land on a FAIL logged during the check, when the ticket means another file once a stale checkout is level', (t) => {
    const mine = 'docs/plans/alpha/issues/03-a.md';
    const other = 'docs/plans/beta/issues/03-b.md';
    const f = fixture([mine, other]);
    t.after(f.cleanup);
    // The check itself logs the FAIL, as a review that ends while the check runs would.
    writeFileSync(join(f.work, '.nakama.conf'), `check_command=cat "${join(f.base, 'fail')}" >> "${join(f.work, '.git', 'calls.jsonl')}"\n`);
    sh(f.work, 'commit', '-q', '-a', '-m', 'the check');
    sh(f.work, 'push', '-q', 'origin', 'main');
    leaveBehind(f, () => relink(f, mine, '../../beta/issues/03-b.md'));
    const head = branchWithWork(f, 'x-03');
    writeFileSync(join(f.base, 'fail'), reviewLog(head, mine).map((l) => `${JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l, result: l.result && `FAIL ${head}` })}\n`).join(''));
    logLines(f, [buildLog(mine), buildLog(other), reviewLog(head, mine), reviewLog(head, other)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, '--ticket', mine, 'x-03');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, new RegExp(`ticket ${mine}: the newest review of .* is FAIL`));
    assert.ok(mainUnmoved(f, before));
  });

  const A03 = 'docs/plans/alpha/issues/03-a.md';
  const B03 = 'docs/plans/beta/issues/03-b.md';
  const pushAll = (f, message) => {
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', message);
    sh(f.work, 'push', '-q', 'origin', 'main');
  };
  const plainFile = (f, file) => {
    mkdirSync(dirname(join(f.work, file)), { recursive: true });
    writeFileSync(join(f.work, file), `# ${file}\n`);
  };

  for (const [what, link, target, typedAs] of [
    ['file', A03, '../../beta/issues/03-b.md', () => A03],
    ['file, given by its absolute path', A03, '../../beta/issues/03-b.md', (f) => join(f.work, A03)],
    ['file in another worktree', A03, '../../beta/issues/03-b.md', (f) => {
      const sibling = join(f.base, 'another\ncheckout');
      sh(f.work, 'worktree', 'add', '-q', '--detach', sibling, 'main');
      return join(sibling, A03);
    }],
    ['file from a subfolder', A03, '../../beta/issues/03-b.md', (f) => {
      f.cwd = join(f.work, 'docs/plans/beta');
      return '../alpha/issues/03-a.md';
    }],
    ['folder', 'docs/plans/alpha', '../old/alpha', () => A03],
  ]) {
    it(`267: check a linked ticket ${what} that origin made plain`, (t) => {
      const old = link === A03 ? B03 : 'docs/old/alpha/issues/03-a.md';
      const f = fixture([V33, old]);
      relink(f, link, target);
      pushAll(f, 'link the ticket');
      leaveBehind(f, () => {
        rmSync(join(f.work, link));
        plainFile(f, A03);
      });
      const typedPath = typedAs(f);
      const { res, before } = tryLand(t, f, 'x-03', old, ['--ticket', typedPath, 'x-03']);
      const withdrawn = what === 'file in another worktree' || what === 'file from a subfolder';
      assert.notEqual(res.status, 0);
      if (withdrawn) expectWithdrawn(f, res, before);
      else assert.ok(res.stderr.includes(`ticket ${A03} has no recorded review`), res.stderr);
      assert.ok(mainUnmoved(f, before));
      // The refusal moved nothing, so the second land also starts from the old link.
      logLines(f, [buildLog(A03), reviewLog(sh(f.work, 'rev-parse', 'x-03'), A03)]);
      const own = land(f, '--ticket', typedPath, 'x-03');
      if (withdrawn) expectWithdrawn(f, own, before);
      else {
        assert.equal(own.status, 0, own.stderr);
        assert.ok(landed(f, 'x-03'));
      }
    });
  }

  it('267: a linked ticket that origin deleted is refused, not taken for the file the old link led to', (t) => {
    const f = fixture([V33, B03]);
    relink(f, A03, '../../beta/issues/03-b.md');
    pushAll(f, 'link the ticket');
    leaveBehind(f, () => rmSync(join(f.work, A03)));
    const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', A03, 'x-03']);
    assert.notEqual(res.status, 0);
    assert.ok(res.stderr.includes(`--ticket ${A03} is not a file at origin/main`), res.stderr);
    assert.ok(mainUnmoved(f, before));
  });

  for (const target of ['missing', '03-a.md', '/outside', 'missing/../03-a.md']) {
    it(`267: a dead, cyclic or external origin link cannot use the checkout PASS (${target})`, (t) => {
      const f = fixture([A03]);
      leaveBehind(f, () => relink(f, A03, target));
      const { res, before } = tryLand(t, f, 'x-03', A03, ['--ticket', A03, 'x-03']);
      assert.match(res.stderr, /land refused by ticket-path/);
      assert.ok(mainUnmoved(f, before));
    });
  }

  for (const wasLink of [false, true]) {
    it(`267: origin's new target needs its own PASS after replacing a ${wasLink ? 'link' : 'file'}`, (t) => {
      const f = fixture([A03, B03, V33]);
      // Identical blobs still have different review keys.
      writeFileSync(join(f.work, B03), readFileSync(join(f.work, V33)));
      if (wasLink) relink(f, A03, '../../v1/issues/33-land-requires-review.md');
      pushAll(f, 'old checkout');
      leaveBehind(f, () => relink(f, A03, '../../beta/issues/03-b.md'));
      const { res, before } = tryLand(t, f, 'x-03', wasLink ? V33 : A03, ['--ticket', A03, 'x-03']);
      assert.ok(res.stderr.includes(`ticket ${B03} has no recorded review`), res.stderr);
      assert.ok(mainUnmoved(f, before));
      logLines(f, [buildLog(B03), reviewLog(sh(f.work, 'rev-parse', 'x-03'), B03)]);
      const own = land(f, '--ticket', A03, 'x-03');
      assert.equal(own.status, 0, own.stderr);
      assert.ok(landed(f, 'x-03'));
    });
  }

  it('267: a linked folder followed by .. uses the real parent of the target', (t) => {
    const f = fixture([B03]);
    relink(f, 'docs/plans/shortcut', 'beta/issues');
    pushAll(f, 'folder link');
    const { res } = tryLand(t, f, 'x-03', B03, ['--ticket', 'docs/plans/shortcut/../issues/03-b.md', 'x-03']);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(landed(f, 'x-03'));
  });

  it('267: a directory that becomes a link on origin changes the meaning of ..', (t) => {
    const f = fixture(['docs/plans/shortcut/old', 'docs/plans/issues/03-b.md', B03]);
    leaveBehind(f, () => {
      rmSync(join(f.work, 'docs/plans/shortcut'), { recursive: true });
      relink(f, 'docs/plans/shortcut', 'beta/issues');
    });
    const { res, before } = tryLand(t, f, 'x-03', 'docs/plans/issues/03-b.md',
      ['--ticket', 'docs/plans/shortcut/../issues/03-b.md', 'x-03']);
    assert.ok(res.stderr.includes(`ticket ${B03} has no recorded review`), res.stderr);
    assert.ok(mainUnmoved(f, before));
  });

  const failAt = (head, ticket) => reviewLog(head, ticket).map((line) => ({
    ...line, result: line.result && `FAIL ${head}`,
  }));
  function expectBlock(f, res, before, reason) {
    assert.ok(mainUnmoved(f, before), `remote moved, status ${res.status} ${res.stderr}`);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, reason);
  }

  for (const plain of [true, false]) {
    it('267 narrow: a FAIL on the lexical parent of a link target is unrelated, plain ' + plain, (t) => {
      const stray = 'stray/03-other.md';
      const f = fixture([stray, 'deep/' + stray, 'deep/child/keep', B03]);
      t.after(f.cleanup);
      relink(f, 'jump', 'deep/child');
      relink(f, 'ticket', 'jump/../' + stray);
      pushAll(f, 'link through a directory');
      assert.equal(realpathSync.native(join(f.work, 'ticket')), join(f.work, 'deep', stray));
      leaveBehind(f, () => {
        rmSync(join(f.work, 'ticket'));
        if (plain) plainFile(f, 'ticket');
        else relink(f, 'ticket', B03);
      });
      const head = branchWithWork(f, 'x-03');
      const own = plain ? 'ticket' : B03;
      logLines(f, [buildLog(own), reviewLog(head, own), failAt(head, stray)]);
      const res = land(f, '--ticket', 'ticket', 'x-03');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'x-03'));
    });
  }

  for (const route of ['origin', 'disk', 'typed']) {
    it('267 narrow: refuse a path leaving and reentering the checkout on ' + route, (t) => {
      const f = fixture([B03]);
      const outside = '../work/' + B03;
      if (route === 'disk') {
        relink(f, 'ticket', outside);
        pushAll(f, 'old way out');
        leaveBehind(f, () => relink(f, 'ticket', B03));
      } else if (route === 'origin') leaveBehind(f, () => relink(f, 'ticket', outside));
      const input = route === 'typed' ? outside : 'ticket';
      const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', input, 'x-03']);
      expectWithdrawn(f, res, before);
    });
  }

  it('267 narrow: refuse a new origin link into a nested repository', (t) => {
    const f = fixture([B03, 'inside/ticket.md']);
    leaveBehind(f, () => relink(f, B03, '../../../../inside/ticket.md'));
    sh(f.work, 'init', '-q', 'inside');
    const { res, before } = tryLand(t, f, 'x-03', 'inside/ticket.md', ['--ticket', B03, 'x-03']);
    expectWithdrawn(f, res, before);
  });

  it('267 narrow: refuse a branch addition linked outside the checkout', (t) => {
    const f = fixture([B03]);
    t.after(f.cleanup);
    sh(f.work, 'switch', '-q', '-c', 'x-03');
    relink(f, 'ticket', '../elsewhere');
    sh(f.work, 'add', 'ticket');
    sh(f.work, 'commit', '-qm', 'external ticket');
    const head = sh(f.work, 'rev-parse', 'HEAD');
    sh(f.work, 'switch', '-q', 'main');
    logLines(f, [buildLog('ticket'), reviewLog(head, 'ticket')]);
    const before = sh(f.bare, 'rev-parse', 'main');
    expectWithdrawn(f, land(f, '--ticket', 'ticket', 'x-03'), before);
  });

  it('267 narrow: the retry from a ticket worktree runs in the shared checkout', (t) => {
    const f = fixture([B03]);
    t.after(f.cleanup);
    const head = branchWithWork(f, 'x-03');
    logLines(f, [buildLog(B03), reviewLog(head, B03)]);
    const other = join(f.base, 'sibling');
    sh(f.work, 'worktree', 'add', '-q', other, 'x-03');
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land({ ...f, work: other }, '--ticket', B03, 'x-03');
    expectWithdrawn(f, res, before);
    const commands = res.stderr.split('\n').filter((line) => line.startsWith('    '));
    assert.equal(commands.length, 2, res.stderr);
    const right = spawnSync('/bin/sh', ['-c', commands.join('\n')], { cwd: other, encoding: 'utf8', env: cleanEnv() });
    assert.equal(right.status, 0, right.stderr);
    assert.ok(landed(f, 'x-03'));
  });

  it('267 narrow: never print a candidate command through an escaping link', (t) => {
    const f = fixture([B03]);
    relink(f, A03, '../../../../../work/' + B03);
    assert.equal(realpathSync.native(join(f.work, A03)), realpathSync.native(join(f.work, B03)));
    pushAll(f, 'link out and back');
    const { res, before } = tryLand(t, f, 'x-03', B03);
    expectBlock(f, res, before, /ticket-path/);
    const commands = printedCommands(res);
    assert.equal(commands.length, 1, res.stderr);
    assert.ok(commands[0].includes(join(f.work, B03)), res.stderr);
    const right = typed(f, commands[0]);
    assert.equal(right.status, 0, right.stderr);
    assert.ok(landed(f, 'x-03'));
  });

  it('267 narrow: never print a candidate command through a dangling link', (t) => {
    const f = fixture([B03]);
    relink(f, A03, 'missing.md');
    pushAll(f, 'dangling link');
    const { res, before } = tryLand(t, f, 'x-03', B03);
    expectBlock(f, res, before, /ticket-path/);
    assert.equal(printedCommands(res).length, 1, res.stderr);
  });

  // A record that names a ticket by its bare file name, as old dispatch lines do.
  const BARE = '03-a.md';
  for (const [variant, lines] of [
    ['a FAIL after the PASS', (h) => [...reviewLog(h, A03), ...failAt(h, BARE)]],
    ['a FAIL before the PASS', (h) => [...failAt(h, BARE), ...reviewLog(h, A03)]],
    ['a bare start and a full result', (h) => {
      const [start, end] = failAt(h, A03);
      return [...reviewLog(h, A03), { ...start, ticket: BARE }, end];
    }],
    ['a full start and a bare result', (h) => {
      const [start, end] = failAt(h, A03);
      return [...reviewLog(h, A03), start, { ...end, ticket: BARE }];
    }],
    ['a newer unreadable verdict', (h) => {
      const [start, end] = failAt(h, BARE);
      return [...reviewLog(h, A03), start, { ...end, result: 'FAIL unknown' }];
    }],
  ]) {
    it('267: a bare file name keeps its history, ' + variant, (t) => {
      const f = fixture([A03]);
      t.after(f.cleanup);
      const h = branchWithWork(f, 'x-03');
      logLines(f, [buildLog(A03), ...lines(h)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      expectBlock(f, land(f, '--ticket', A03, 'x-03'), before, /review-required/);
    });
  }

  it('267: a bare file name FAIL appended by the check blocks the push', (t) => {
    const f = fixture([A03]);
    t.after(f.cleanup);
    const log = join(f.work, '.git', 'calls.jsonl');
    const extra = join(f.base, 'late');
    writeFileSync(join(f.work, '.nakama.conf'), `check_command=cat "${extra}" >> "${log}"\n`);
    pushAll(f, 'check');
    const h = branchWithWork(f, 'x-03');
    writeFileSync(extra, failAt(h, BARE).map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l }) + '\n').join(''));
    logLines(f, [buildLog(A03), reviewLog(h, A03)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    expectBlock(f, land(f, '--ticket', A03, 'x-03'), before, /is FAIL/);
  });

  it('267: an unambiguous bare file name supplies the builder and the PASS', (t) => {
    const f = fixture([A03, B03]);
    t.after(f.cleanup);
    const h = branchWithWork(f, 'x-03');
    logLines(f, [buildLog(BARE), reviewLog(h, BARE)]);
    const res = land(f, '--ticket', A03, 'x-03');
    assert.equal(res.status, 0, res.stderr);
    assert.ok(landed(f, 'x-03'));
  });

  const OTHER_A = 'docs/plans/other/issues/03-a.md';
  for (const [variant, files, name] of [
    ['a distinct ticket with the same number', [A03, B03], '03-b.md'],
    ['a root file of that name', [A03, BARE], BARE],
  ]) {
    it('267: a bare FAIL of ' + variant + ' does not block', (t) => {
      const f = fixture(files);
      t.after(f.cleanup);
      const h = branchWithWork(f, 'x-03');
      logLines(f, [buildLog(A03), reviewLog(h, A03), failAt(h, name)]);
      const res = land(f, '--ticket', A03, 'x-03');
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'x-03'));
    });
  }

  it('267: a file name two plans share cannot supply a PASS, and its FAIL still blocks', (t) => {
    const f = fixture([A03, OTHER_A]);
    t.after(f.cleanup);
    const h = branchWithWork(f, 'x-03');
    logLines(f, [buildLog(A03), reviewLog(h, BARE)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    expectBlock(f, land(f, '--ticket', A03, 'x-03'), before, /review-required/);
    logLines(f, [reviewLog(h, A03), failAt(h, BARE)]);
    expectBlock(f, land(f, '--ticket', A03, 'x-03'), before, /is FAIL/);
  });

  for (const [variant, target, old, bare] of [
    ['a surviving link, the old name', B03, A03, '03-a.md'],
    ['a link origin made plain, the old target', A03, B03, '03-b.md'],
  ]) {
    it('267: a bare FAIL blocks after ' + variant, (t) => {
      const f = fixture([B03]);
      t.after(f.cleanup);
      relink(f, A03, '../../beta/issues/03-b.md');
      pushAll(f, 'link');
      if (target === A03) {
        leaveBehind(f, () => {
          rmSync(join(f.work, A03));
          plainFile(f, A03);
        });
      }
      const h = branchWithWork(f, 'x-03');
      logLines(f, [buildLog(target), reviewLog(h, target), failAt(h, bare)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      expectBlock(f, land(f, '--ticket', A03, 'x-03'), before, /is FAIL/);
    });
  }

  for (const verdict of ['PASS', 'FAIL']) {
    it('267: a bare name shared with an old folder cannot approve, ' + verdict, (t) => {
      const old = 'docs/old/alpha/issues/03-a.md';
      const f = fixture([old]);
      t.after(f.cleanup);
      relink(f, 'docs/plans/alpha', '../old/alpha');
      pushAll(f, 'link');
      leaveBehind(f, () => {
        rmSync(join(f.work, 'docs/plans/alpha'));
        plainFile(f, A03);
      });
      const h = branchWithWork(f, 'x-03');
      logLines(f, [buildLog(A03), ...(verdict === 'PASS' ? reviewLog(h, BARE) : [...reviewLog(h, A03), ...failAt(h, BARE)])]);
      const before = sh(f.bare, 'rev-parse', 'main');
      expectBlock(f, land(f, '--ticket', A03, 'x-03'), before, /review-required/);
    });
  }

  for (const [variant, suffix, link, input] of [
    ['exact', '', 'shortcut', () => 'shortcut/' + B03],
    ['with a slash', '/', 'shortcut', () => 'shortcut/' + B03],
    ['nested', '', 'nested/shortcut', () => 'nested/shortcut/' + B03],
    ['chained', '', 'shortcut', () => 'next/' + B03],
    ['typed absolute', '', 'shortcut', (f) => join(f.work, 'shortcut', B03)],
  ]) {
    it('267: a surviving link to the shared checkout root lands, ' + variant, (t) => {
      const f = fixture([B03]);
      relink(f, link, f.work + suffix);
      if (variant === 'chained') relink(f, 'next', 'shortcut');
      pushAll(f, 'shortcut');
      const { res } = tryLand(t, f, 'x-03', B03, ['--ticket', input(f), 'x-03']);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'x-03'));
    });
  }

  it('267: a FAIL under the root shortcut name vetoes the target PASS', (t) => {
    const f = fixture([B03]);
    t.after(f.cleanup);
    relink(f, 'shortcut', f.work);
    pushAll(f, 'shortcut');
    const h = branchWithWork(f, 'x-03');
    logLines(f, [buildLog(B03), reviewLog(h, B03), failAt(h, 'shortcut/' + B03)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    expectBlock(f, land(f, '--ticket', 'shortcut/' + B03, 'x-03'), before, /review-required/);
  });

  for (const input of ['shortcut', 'shortcut/../work/' + B03]) {
    it('267 narrow: a root shortcut names no ticket as ' + input, (t) => {
      const f = fixture([B03]);
      relink(f, 'shortcut', f.work);
      pushAll(f, 'shortcut');
      const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', input, 'x-03']);
      expectBlock(f, res, before, /ticket-path/);
    });
  }

  // The path dispatch would log a file under: from the top of the worktree that holds it.
  const dispatchKey = (file) => {
    const real = realpathSync(file);
    return real.slice(sh(dirname(real), 'rev-parse', '--show-toplevel').length + 1);
  };
  const startOperand = (res) => res.stderr.match(/swordsman (\S+) --cwd/)?.[1];
  const closeOperand = (res) => res.stderr.match(/--log-result (\S+) (?:swordsman|shipwright)/)?.[1];

  // Origin made `ticket` plain. The shared checkout still holds the old link to B, and each
  // copy (the branch worktree's, the shared one) is set up by the case.
  function staleTicket(t, { ticket = A03, linkAt = ticket, target = '../../beta/issues/03-b.md' } = {}) {
    const f = fixture([B03, 'docs/old/alpha/issues/03-a.md']);
    t.after(f.cleanup);
    relink(f, linkAt, target);
    pushAll(f, 'link');
    leaveBehind(f, () => {
      rmSync(join(f.work, linkAt));
      plainFile(f, ticket);
    });
    const head = branchWithWork(f, 'x-03');
    const tree = join(f.base, 'ticket');
    sh(f.work, 'worktree', 'add', '-q', tree, 'x-03');
    return { f, head, tree };
  }
  const makePlain = (top, file) => {
    rmSync(join(top, file), { force: true });
    plainFile({ work: top }, file);
  };

  for (const [branchCopy, mainCopy, from] of [
    ['link', 'link', null], ['link', 'plain', 'main'], ['plain', 'link', 'tree'], ['plain', 'plain', 'tree'],
  ]) {
    it(`267: the printed review command logs the required ticket, branch ${branchCopy}, main ${mainCopy}`, (t) => {
      const { f, tree } = staleTicket(t);
      if (mainCopy === 'plain') sh(f.work, 'merge', '-q', '--ff-only', 'origin/main');
      if (branchCopy === 'plain') makePlain(tree, A03);
      else if (mainCopy === 'plain') relink({ work: tree }, A03, '../../beta/issues/03-b.md');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', A03, 'x-03');
      expectBlock(f, res, before, /review-required/);
      assert.ok(res.stderr.includes('ticket ' + A03), res.stderr);
      if (from === null) {
        assert.equal(startOperand(res), undefined, res.stderr);
        assert.match(res.stderr, /merge --ff-only --no-overwrite-ignore/);
        return;
      }
      const start = startOperand(res);
      assert.ok(start.startsWith(realpathSync(from === 'tree' ? tree : f.work) + '/'), res.stderr);
      assert.equal(dispatchKey(start), A03, res.stderr);
      assert.equal(dispatchKey(resolve(f.work, closeOperand(res))), A03, res.stderr);
      assert.ok(res.stderr.includes(`--cwd '${realpathSync(tree)}'`), res.stderr);
    });
  }

  for (const which of ['a nested repository', 'a link out of the checkout', 'a link loop', 'a branch-only link']) {
    it('267: the printed review command skips a branch copy behind ' + which, (t) => {
      const { f, tree } = staleTicket(t);
      sh(f.work, 'merge', '-q', '--ff-only', 'origin/main');
      if (which === 'a nested repository') sh(tree, 'init', '-q', 'docs/plans');
      else if (which === 'a link loop') relink({ work: tree }, A03, '03-a.md');
      else if (which === 'a link out of the checkout') {
        writeFileSync(join(f.base, 'outside.md'), '# outside\n');
        relink({ work: tree }, A03, join(f.base, 'outside.md'));
      } else relink({ work: tree }, A03, '../../beta/issues/03-b.md');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', A03, 'x-03');
      expectBlock(f, res, before, /review-required/);
      const start = startOperand(res);
      assert.ok(start?.startsWith(realpathSync(f.work) + '/'), res.stderr);
      assert.equal(dispatchKey(start), A03, res.stderr);
    });
  }

  it('267: an explicit ticket file named 03 is not expanded to the plan of that number', (t) => {
    const f = fixture([B03, '03']);
    t.after(f.cleanup);
    branchWithWork(f, 'x-03');
    sh(f.work, 'worktree', 'add', '-q', join(f.base, 'ticket'), 'x-03');
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, '--ticket', '03', 'x-03');
    expectBlock(f, res, before, /review-required/);
    assert.equal(dispatchKey(startOperand(res)), '03', res.stderr);
  });

  it('267: no close command is printed when no copy logs as the required ticket', (t) => {
    const { f, head } = staleTicket(t);
    relink({ work: join(f.base, 'ticket') }, A03, '../../beta/issues/03-b.md');
    logLines(f, reviewLog(head, A03));
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, '--ticket', A03, 'x-03');
    expectBlock(f, res, before, /review-required/);
    assert.equal(closeOperand(res), undefined, res.stderr);
    assert.match(res.stderr, /merge --ff-only --no-overwrite-ignore/);
  });

  for (const evidence of ['destination only', 'both keys', 'alone', 'during the check']) {
    it(`267: middle FAIL in the local chain vetoes landing (${evidence})`, (t) => {
      const f = fixture([V33]);
      t.after(f.cleanup);
      relink(f, B03, '../../v1/issues/33-land-requires-review.md');
      relink(f, A03, '../../beta/issues/03-b.md');
      const late = evidence === 'during the check';
      const log = join(f.work, '.git', 'calls.jsonl');
      const extra = join(f.base, 'late');
      if (late) writeFileSync(join(f.work, '.nakama.conf'), `check_command=cat "${extra}" >> "${log}"\n`);
      pushAll(f, 'chain');
      leaveBehind(f, () => {
        rmSync(join(f.work, A03));
        plainFile(f, A03);
      });
      const head = branchWithWork(f, 'x-03');
      if (evidence !== 'alone') logLines(f, [buildLog(A03), reviewLog(head, A03)]);
      if (late || evidence === 'both keys') logLines(f, [buildLog(V33), reviewLog(head, V33)]);
      const fail = failAt(head, B03);
      const pair = fail.map((line) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...line })).join('\n') + '\n';
      if (late) writeFileSync(extra, pair);
      else logLines(f, fail);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', A03, 'x-03');
      if (late) assert.ok(readFileSync(log, 'utf8').includes(pair));
      expectBlock(f, res, before, /is FAIL/);
      assert.ok(res.stderr.includes(`ticket ${B03}:`), res.stderr);
    });
  }

  for (const folderLink of [true, false]) {
    for (const plain of [true, false]) {
      for (const stale of [true, false]) {
        const layout = `${folderLink ? 'folder link' : 'directory'}, ${plain ? 'plain' : 'linked'} leaf`;
        it(`267 narrow: refuse a sibling with a nested foreign checkout (${layout}, ${stale ? 'stale' : 'own'} PASS)`, (t) => {
          const f = fixture([B03, V33]);
          t.after(f.cleanup);
          const leaf = 'via/03-a.md';
          relink(f, leaf, '../' + B03);
          pushAll(f, 'ticket through folder');
          const other = join(f.base, 'sibling');
          sh(f.work, 'worktree', 'add', '-q', '--detach', other, 'main');
          sh(other, 'init', '-q', 'via');
          const input = join(other, leaf);
          assert.equal(realpathSync.native(input), join(other, B03));
          const file = folderLink ? A03 : leaf;
          leaveBehind(f, () => {
            if (folderLink) {
              rmSync(join(f.work, 'via'), { recursive: true });
              relink(f, 'via', dirname(A03));
            } else rmSync(join(f.work, leaf));
            if (plain) plainFile(f, file);
            else relink(f, file, folderLink ? '../../v1/issues/33-land-requires-review.md' : '../' + V33);
          });
          const head = branchWithWork(f, 'x-03');
          const own = plain ? file : V33;
          const key = stale ? B03 : own;
          logLines(f, [buildLog(key), reviewLog(head, key)]);
          const before = sh(f.bare, 'rev-parse', 'main');
          const res = land(f, '--ticket', input, 'x-03');
          expectWithdrawn(f, res, before);
        });
      }
    }
  }

  for (const variant of ['FAIL', 'PASS', 'reverse FAIL', 'late FAIL', 'other plan']) {
    it('267: root replacement with another logged 03, ' + variant, (t) => {
      const own = '03-own.md';
      const f = fixture([V33, B03]);
      t.after(f.cleanup);
      const late = variant === 'late FAIL';
      const log = join(f.work, '.git', 'calls.jsonl');
      const extra = join(f.base, 'extra');
      if (late) writeFileSync(join(f.work, '.nakama.conf'), `check_command=cat "${extra}" >> "${log}"\n`);
      relink(f, own, V33);
      pushAll(f, 'old link');
      leaveBehind(f, () => {
        rmSync(join(f.work, own));
        plainFile(f, own);
      });
      const h = branchWithWork(f, 'x-03');
      if (variant !== 'PASS') logLines(f, [buildLog(V33), reviewLog(h, V33)]);
      const [start, end] = reviewLog(h, own);
      const pass = variant === 'PASS';
      const reverse = variant === 'reverse FAIL';
      const pair = [
        { ...start, ticket: reverse ? own : './' + own },
        { ...end, ticket: reverse ? './' + own : own, result: (pass ? 'PASS ' : 'FAIL ') + h },
      ];
      if (variant === 'other plan') {
        logLines(f, [buildLog(B03), reviewLog(h, B03)]);
      } else {
        logLines(f, [buildLog(B03), buildLog(own), ...(pass ? [] : reviewLog(h, own))]);
        if (late) {
          writeFileSync(extra, pair.map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l }) + '\n').join(''));
        } else logLines(f, pair);
      }
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', own, 'x-03');
      if (late) assert.ok(readFileSync(log, 'utf8').includes('FAIL ' + h));
      if (pass) {
        assert.equal(res.status, 0, res.stderr);
        assert.ok(landed(f, 'x-03'));
      } else {
        expectBlock(f, res, before, variant === 'other plan' ? /review-required/ : /is FAIL/);
        assert.ok(res.stderr.includes('ticket ' + own), res.stderr);
      }
    });
  }

  for (const via of ['direct', 'surviving', 'side directory']) {
    it('267 narrow: refuse an external shortcut to the shared checkout, ' + via, (t) => {
      const f = fixture([V33]);
      sh(f.base, 'init', '-q');
      const side = via === 'side directory';
      if (side) mkdirSync(join(f.base, 'side'));
      const shortcut = join(f.base, side ? 'side/via' : 'via');
      symlinkSync(side ? '../work' : 'work', shortcut);
      relink(f, B03, '../../v1/issues/33-land-requires-review.md');
      if (via === 'surviving') relink(f, A03, '../../beta/issues/03-b.md');
      pushAll(f, 'stale target');
      leaveBehind(f, () => {
        rmSync(join(f.work, B03));
        plainFile(f, B03);
      });
      const input = join(shortcut, via === 'surviving' ? A03 : B03);
      assert.equal(realpathSync.native(input), join(f.work, V33));
      const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', input, 'x-03']);
      expectWithdrawn(f, res, before);
    });
  }

  it('267 narrow: refuse an origin shortcut into a sibling', (t) => {
    const f = fixture([A03, B03]);
    const outer = join(f.base, 'outer');
    sh(f.base, 'init', '-q', outer);
    sh(f.work, 'worktree', 'add', '-q', '--detach', join(outer, 'sibling'), 'main');
    symlinkSync('sibling', join(outer, 'via'));
    leaveBehind(f, () => relink(f, A03, join(outer, 'via', B03)));
    const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', A03, 'x-03']);
    expectWithdrawn(f, res, before);
  });

  for (const evidence of ['build and PASS', 'builder', 'delta base', 'start']) {
    it('267: a former root filename supplies no ' + evidence + ' for its replacement', (t) => {
      const old = '03-a.md';
      const f = fixture([old]);
      t.after(f.cleanup);
      relink(f, B03, '../../../../' + old);
      pushAll(f, 'old root link');
      leaveBehind(f, () => {
        rmSync(join(f.work, B03));
        plainFile(f, B03);
      });
      const h = branchWithWork(f, 'x-03');
      const first = sh(f.work, 'rev-parse', h + '^');
      const pass = reviewLog(h, B03);
      const lines = {
        'build and PASS': [buildLog(old), reviewLog(h, old)],
        'builder': [buildLog(old), pass],
        'delta base': [buildLog(B03), reviewLog(first, old),
          pass.map((l) => ({ ...l, result: l.result && l.result + ' since ' + first }))],
        'start': [buildLog(B03), { ...pass[0], ticket: old }, pass[1]],
      };
      logLines(f, lines[evidence]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', B03, 'x-03');
      expectBlock(f, res, before, /review-required/);
      assert.ok(res.stderr.includes('ticket ' + B03), res.stderr);
      logLines(f, [buildLog(B03), reviewLog(h, B03)]);
      const yes = land(f, '--ticket', B03, 'x-03');
      assert.equal(yes.status, 0, yes.stderr);
      assert.ok(landed(f, 'x-03'));
    });
  }

  it('267: an unreadable old-name result newer than the destination PASS blocks until a new destination PASS', (t) => {
    const f = fixture([B03]);
    t.after(f.cleanup);
    relink(f, A03, '../../beta/issues/03-b.md');
    pushAll(f, 'surviving link');
    const h = branchWithWork(f, 'x-03');
    const bad = reviewLog(h, A03).map((l) => ({ ...l, result: l.result && 'FAIL unknown' }));
    logLines(f, [buildLog(B03), bad[0], reviewLog(h, B03), bad[1], reviewLog(h, A03)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    expectBlock(f, land(f, '--ticket', A03, 'x-03'), before, /FAIL unknown/);
    logLines(f, [reviewLog(h, B03)]);
    const yes = land(f, '--ticket', A03, 'x-03');
    assert.equal(yes.status, 0, yes.stderr);
    assert.ok(landed(f, 'x-03'));
  });

  for (const link of [false, true]) {
    it('267: an enclosed checkout lands the replacement on its own review, surviving outer link ' + link, (t) => {
      const f = fixture([V33]);
      sh(f.base, 'init', '-q');
      relink(f, B03, '../../v1/issues/33-land-requires-review.md');
      if (link) relink(f, A03, '../../beta/issues/03-b.md');
      pushAll(f, 'stale target');
      leaveBehind(f, () => {
        rmSync(join(f.work, B03));
        plainFile(f, B03);
      });
      const input = join(f.work, link ? A03 : B03);
      const { res } = tryLand(t, f, 'x-03', B03, ['--ticket', input, 'x-03']);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'x-03'));
    });
  }

  it('267 narrow: refuse an absolute origin link to an enclosed worktree', (t) => {
    const f = fixture([A03, B03]);
    const outer = join(f.base, 'outer');
    const sibling = join(outer, 'sibling');
    sh(f.base, 'init', '-q', outer);
    sh(f.work, 'worktree', 'add', '-q', '--detach', sibling, 'main');
    leaveBehind(f, () => relink(f, A03, join(sibling, B03)));
    const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', A03, 'x-03']);
    expectWithdrawn(f, res, before);
  });

  it('267: a late unreadable alias line vetoes at the last log read', (t) => {
    const f = fixture([B03]);
    t.after(f.cleanup);
    relink(f, A03, '../../beta/issues/03-b.md');
    writeFileSync(join(f.work, '.nakama.conf'), 'check_command=cat "' + join(f.base, 'late') + '" >> "' + join(f.work, '.git', 'calls.jsonl') + '"\n');
    pushAll(f, 'surviving link and check');
    const h = branchWithWork(f, 'x-03');
    const [start, end] = reviewLog(h, A03);
    logLines(f, [start, buildLog(B03), reviewLog(h, B03)]);
    writeFileSync(join(f.base, 'late'), JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...end, result: 'FAIL unknown' }) + '\n');
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, '--ticket', A03, 'x-03');
    assert.match(readFileSync(join(f.work, '.git', 'calls.jsonl'), 'utf8'), /FAIL unknown/);
    expectBlock(f, res, before, /FAIL unknown/);
  });

  it('267: an origin link cannot claim a foreign file reached after a directory link and ..', (t) => {
    const f = fixture(['owned/t.md', 'dir/sub/keep']);
    relink(f, 'link', 'dir/sub');
    relink(f, 'island', 'owned');
    pushAll(f, 'local shortcut');
    leaveBehind(f, () => relink(f, 'dir/island', '../owned'));
    const other = join(f.base, 'other');
    sh(f.work, 'worktree', 'add', '-q', '--detach', other, 'main');
    sh(other, 'init', '-q', 'dir/island');
    const leaf = join(other, 'dir/island/t.md');
    writeFileSync(leaf, 'foreign');
    const input = other + '/link/../island/t.md';
    assert.equal(realpathSync.native(input), leaf);
    const { res, before } = tryLand(t, f, 'x-03', 'owned/t.md', ['--ticket', input, 'x-03']);
    expectBlock(f, res, before, /land refused by ticket-path/);
  });

  for (const kind of ['replaced', 'untracked']) {
    it('267 narrow: refuse a leading .. from a subfolder, ' + kind, (t) => {
      const right = 'issues/new.md';
      const wrong = 'other/issues/new.md';
      const f = fixture([wrong, 'other/child/file', ...(kind === 'replaced' ? ['here/file'] : [])]);
      writeFileSync(join(f.work, '.git/info/exclude'), '/here/\n');
      relink(f, right, '../' + wrong);
      pushAll(f, 'old ticket');
      leaveBehind(f, () => {
        rmSync(join(f.work, right));
        plainFile(f, right);
        if (kind === 'replaced') {
          rmSync(join(f.work, 'here'), { recursive: true });
          relink(f, 'here', 'other/child');
        }
      });
      if (kind === 'untracked') plainFile(f, 'here/file');
      f.cwd = join(f.work, 'here');
      const args = ['--ticket', '../' + right, 'x-03'];
      const { res, before } = tryLand(t, f, 'x-03', wrong, args);
      expectWithdrawn(f, res, before);
      logLines(f, [buildLog(right), reviewLog(sh(f.work, 'rev-parse', 'x-03'), right)]);
      const own = land(f, ...args);
      expectWithdrawn(f, own, before);
    });
  }

  for (const kind of ['alias', 'typed']) {
    it('267 narrow: refuse paths leaving a nested worktree, ' + kind, (t) => {
      const f = fixture([V33]);
      const right = 'space/t.md';
      writeFileSync(join(f.work, '.git/info/exclude'), '/space/child/\n');
      const child = join(f.work, 'space/child');
      relink(f, right, '../' + V33);
      relink(f, 'alias', '../t.md');
      pushAll(f, 'link');
      leaveBehind(f, () => {
        rmSync(join(f.work, right));
        plainFile(f, right);
      });
      sh(f.work, 'worktree', 'add', '-q', '--detach', child, 'main');
      const input = child + (kind === 'alias' ? '/alias' : '/../t.md');
      assert.equal(realpathSync.native(input), join(f.work, V33));
      const args = ['--ticket', input, 'x-03'];
      const { res, before } = tryLand(t, f, 'x-03', V33, args);
      expectWithdrawn(f, res, before);
      logLines(f, [buildLog(right), reviewLog(sh(f.work, 'rev-parse', 'x-03'), right)]);
      const own = land(f, ...args);
      expectWithdrawn(f, own, before);
    });
  }

  it('267 narrow: refuse a nested checkout link even with a standalone FAIL', (t) => {
    const f = fixture(['space/t.md']);
    t.after(f.cleanup);
    const child = join(f.work, 'space/child');
    writeFileSync(join(f.work, '.git/info/exclude'), '/space/child/\n');
    relink(f, 'alias.md', '../t.md');
    pushAll(f, 'surviving link');
    const head = branchWithWork(f, 'x-03');
    sh(f.work, 'worktree', 'add', '-q', '--detach', child, 'main');
    const input = join(child, 'alias.md');
    assert.equal(realpathSync.native(input), join(f.work, 'space/t.md'));
    logLines(f, [failAt(head, 'alias.md')]);
    const before = sh(f.bare, 'rev-parse', 'main');
    expectWithdrawn(f, land(f, '--ticket', input, 'x-03'), before);
  });

  it('267: an absolute path missing under an old directory link needs the merge, then its old name can veto', (t) => {
    const f = fixture([B03, 'old/other']);
    const name = 'dir/new.md';
    const input = join(f.work, name);
    relink(f, 'dir', 'old');
    pushAll(f, 'old directory link');
    leaveBehind(f, () => {
      rmSync(join(f.work, 'dir'));
      relink(f, name, '../' + B03);
    });
    assert.throws(() => realpathSync(input), { code: 'ENOENT' });
    const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', input, 'x-03']);
    expectBlock(f, res, before, /refused by ticket-path[^]*is outside this repository or missing/);
    sh(f.work, 'merge', '--ff-only', before);
    assert.equal(realpathSync(input), join(f.work, B03));
    logLines(f, [failAt(sh(f.work, 'rev-parse', 'x-03'), name)]);
    expectBlock(f, land(f, '--ticket', input, 'x-03'), before, /ticket dir\/new\.md: .*is FAIL/);
  });

  for (const form of ['file', 'directory', 'two hops']) {
    it('267 narrow: refuse a relative link into a sibling via ' + form, (t) => {
      const f = fixture([V33]);
      const sibling = join(f.base, 'sibling');
      relink(f, B03, '../../v1/issues/33-land-requires-review.md');
      pushAll(f, 'old ticket');
      sh(f.work, 'worktree', 'add', '-q', '--detach', sibling, 'main');
      const input = form === 'directory' ? 'alias/' + B03 : 'alias';
      if (form === 'two hops') {
        const second = join(f.base, 'nested', 'second');
        relink(f, 'step', '../../sibling/' + B03);
        pushAll(f, 'relative to a deeper checkout');
        sh(f.work, 'worktree', 'add', '-q', '--detach', second, 'main');
        relink(f, 'alias', join(second, 'step'));
      } else relink(f, 'alias', form === 'directory' ? '../sibling' : '../sibling/' + B03);
      pushAll(f, 'surviving link');
      leaveBehind(f, () => {
        rmSync(join(f.work, B03));
        plainFile(f, B03);
      });
      assert.equal(realpathSync(join(f.work, input)), join(sibling, V33));
      const { res, before } = tryLand(t, f, 'x-03', V33, ['--ticket', input, 'x-03']);
      expectWithdrawn(f, res, before);
      logLines(f, [buildLog(B03), reviewLog(sh(f.work, 'rev-parse', 'x-03'), B03)]);
      const own = land(f, '--ticket', input, 'x-03');
      expectWithdrawn(f, own, before);
    });
  }

  it('267 narrow: refuse a stale climb through a sibling', (t) => {
    const f = fixture([B03, 'sub/file', 'deep/a/b/keep', 'deep/sibling/' + B03]);
    sh(f.work, 'worktree', 'add', '-q', '--detach', join(f.base, 'sibling'), 'main');
    leaveBehind(f, () => {
      rmSync(join(f.work, 'sub'), { recursive: true });
      relink(f, 'sub', 'deep/a/b');
    });
    const typed = f.work + '/sub/../../sibling/' + B03;
    const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', typed, 'x-03']);
    expectWithdrawn(f, res, before);
  });

  for (const commit of ['earlier', 'unknown']) {
    it(`267: a later FAIL under the old name vetoes a target PASS (${commit} commit)`, (t) => {
      const f = fixture([B03]);
      t.after(f.cleanup);
      relink(f, A03, '../../beta/issues/03-b.md');
      pushAll(f, 'alias');
      const first = branchWithWork(f, 'x-03');
      sh(f.work, 'switch', '-q', 'x-03');
      plainFile(f, 'second.txt');
      sh(f.work, 'add', 'second.txt');
      sh(f.work, 'commit', '-qm', 'second');
      sh(f.work, 'switch', '-q', 'main');
      const head = sh(f.work, 'rev-parse', 'x-03');
      logLines(f, [buildLog(B03), reviewLog(head, B03), failAt(commit === 'earlier' ? first : 'f'.repeat(40), A03)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', A03, 'x-03');
      expectBlock(f, res, before, /is FAIL/);
      assert.ok(res.stderr.includes(`ticket ${A03}:`), res.stderr);
    });
  }

  it('267 narrow: refuse subfolder input before the check can move origin', (t) => {
    const f = fixture([B03, 'sub/old'], 'check_command=sh "$LAND_TEST_CHECK"\n');
    t.after(f.cleanup);
    f.cwd = join(f.work, 'sub');
    const head = branchWithWork(f, 'x-03');
    leaveBehind(f, () => plainFile(f, `sub/${B03}`), 'next');
    const script = join(f.base, 'move.sh');
    writeFileSync(script, `git -C "${f.bare}" update-ref refs/heads/main refs/heads/next\n`);
    logLines(f, [buildLog(B03), reviewLog(head, B03)]);
    const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), '--ticket', B03, 'x-03'], {
      cwd: f.cwd, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, LAND_TEST_CHECK: script },
    });
    expectWithdrawn(f, res, sh(f.work, 'rev-parse', 'main'));
  });

  it('267: the normalized name before a directory link and .. can veto but cannot approve', (t) => {
    const old = 'issues/03-b.md';
    const input = `shortcut/../${old}`;
    const f = fixture(['shortcut/old', old, B03]);
    leaveBehind(f, () => {
      rmSync(join(f.work, 'shortcut'), { recursive: true });
      relink(f, 'shortcut', dirname(B03));
    });
    const { res, before } = tryLand(t, f, 'x-03', old, ['--ticket', input, 'x-03']);
    expectBlock(f, res, before, /review-required/);
    assert.ok(res.stderr.includes(`ticket ${B03} has no recorded review`), res.stderr);
    const head = sh(f.work, 'rev-parse', 'x-03');
    logLines(f, [buildLog(B03), reviewLog(head, B03), failAt(head, old)]);
    const again = land(f, '--ticket', input, 'x-03');
    expectBlock(f, again, before, /is FAIL/);
    assert.ok(again.stderr.includes(`ticket ${old}:`), again.stderr);
  });

  it('267: an intermediate directory link retains the full filename for a veto', (t) => {
    const old = 'old/issues/03-b.md';
    const f = fixture([B03, old]);
    t.after(f.cleanup);
    relink(f, 'shortcut', 'old/issues');
    pushAll(f, 'shortcut');
    leaveBehind(f, () => {
      rmSync(join(f.work, 'old/issues'), { recursive: true });
      relink(f, 'old/issues', `../${dirname(B03)}`);
    });
    const head = branchWithWork(f, 'x-03');
    logLines(f, [buildLog(B03), reviewLog(head, B03), failAt(head, old)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, '--ticket', 'shortcut/03-b.md', 'x-03');
    expectBlock(f, res, before, /is FAIL/);
    assert.ok(res.stderr.includes(`ticket ${old}:`), res.stderr);
  });

  it('267 narrow: refuse an external shortcut crossing a stale link into a sibling', (t) => {
    const f = fixture([B03]);
    sh(f.work, 'worktree', 'add', '-q', '--detach', join(f.base, 'sibling'), 'main');
    relink(f, 'was', '../sibling');
    pushAll(f, 'old link to sibling');
    const shortcut = join(f.base, 'shortcut');
    symlinkSync(join(f.work, 'was'), shortcut);
    leaveBehind(f, () => {
      rmSync(join(f.work, 'was'));
      plainFile(f, `was/${B03}`);
    });
    const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', join(shortcut, B03), 'x-03']);
    expectWithdrawn(f, res, before);
  });

  for (const variant of ['absolute', 'literal U+FFFD']) {
    it(`267: a retargeted link lands on the destination review (${variant})`, (t) => {
      const key = variant === 'absolute' ? B03 : 'docs/plans/beta/issues/03-\uFFFD.md';
      const f = fixture([V33, key]);
      // land keeps its throwaway folder on a U+FFFD name, so make that folder inside the fixture.
      // Not deeper than f.base: land wants LAND_REPO_ROOT inside its temp folder.
      if (variant === 'literal U+FFFD') f.env = { TMPDIR: f.base };
      relink(f, A03, '../../v1/issues/33-land-requires-review.md');
      pushAll(f, 'old link');
      leaveBehind(f, () => relink(f, A03, variant === 'absolute' ? join(f.work, key) : '../../beta/issues/03-\uFFFD.md'));
      const { res, before } = tryLand(t, f, 'x-03', V33, ['--ticket', A03, 'x-03']);
      expectBlock(f, res, before, /review-required/);
      assert.ok(res.stderr.includes(`ticket ${key} has no recorded review`), res.stderr);
      logLines(f, [buildLog(key), reviewLog(sh(f.work, 'rev-parse', 'x-03'), key)]);
      // Git 2.25 lacks -z for the worktree list.
      const own = variant === 'absolute'
        ? landWithGit(f, 'x-03', () => 'case "$*" in "worktree list --porcelain -z") code=129 ;; esac', ['--ticket', A03])
        : land(f, '--ticket', A03, 'x-03');
      assert.equal(own.status, 0, own.stderr);
      assert.ok(landed(f, 'x-03'));
    });
  }

  for (const local of ['folder', 'absent']) {
    it(`267 narrow: refuse subfolder input even with a root PASS (local ${local})`, (t) => {
      const f = fixture([B03, local === 'folder' ? `sub/${B03}/old` : 'sub/old']);
      f.cwd = join(f.work, 'sub');
      leaveBehind(f, () => {
        if (local === 'folder') rmSync(join(f.cwd, B03), { recursive: true });
        plainFile(f, `sub/${B03}`);
      });
      const { res, before } = tryLand(t, f, 'x-03', B03, ['--ticket', B03, 'x-03']);
      expectWithdrawn(f, res, before);
      assert.ok(mainUnmoved(f, before));
      if (local === 'folder') {
        const stale = fixture([B03, 'sub/local/03-b.md/old']);
        stale.cwd = join(stale.work, 'sub');
        relink(stale, `sub/${dirname(B03)}`, '../../../local');
        pushAll(stale, 'old linked parent');
        assert.ok(readFileSync(join(stale.cwd, B03, 'old'), 'utf8').length > 0);
        leaveBehind(stale, () => {
          rmSync(join(stale.cwd, dirname(B03)));
          plainFile(stale, `sub/${B03}`);
        });
        const attempt = tryLand(t, stale, 'x-03', B03, ['--ticket', B03, 'x-03']);
        expectWithdrawn(stale, attempt.res, attempt.before);
      }
    });
  }

  it('267: returning to the checkout top on disk must not erase a link on origin', (t) => {
    const f = fixture(['shortcut/old', 'issues/03-b.md', B03]);
    leaveBehind(f, () => {
      rmSync(join(f.work, 'shortcut'), { recursive: true });
      relink(f, 'shortcut', 'docs/plans/beta/issues');
    });
    const { res, before } = tryLand(t, f, 'x-03', 'issues/03-b.md',
      ['--ticket', 'shortcut/../issues/03-b.md', 'x-03']);
    assert.ok(res.stderr.includes(`ticket ${B03} has no recorded review`), res.stderr);
    assert.ok(mainUnmoved(f, before));
  });

  for (const typed of [A03, 'alias']) {
    it(`267: a surviving link cannot hide a FAIL under the old filename via ${typed}`, (t) => {
      const f = fixture([B03]);
      t.after(f.cleanup);
      relink(f, A03, '../../beta/issues/03-b.md');
      if (typed !== A03) relink(f, typed, A03);
      pushAll(f, 'linked ticket');
      const head = branchWithWork(f, 'x-03');
      logLines(f, [buildLog(B03), reviewLog(head, B03),
        reviewLog(head, A03).map((l) => ({ ...l, result: l.result && `FAIL ${head}` }))]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, '--ticket', typed, 'x-03');
      assert.ok(res.stderr.includes(`ticket ${A03}: the newest review`), res.stderr);
      assert.match(res.stderr, /is FAIL/);
      assert.ok(mainUnmoved(f, before));
    });
  }

  // A git on PATH that runs `script` after each real call; $code is that call's exit code.
  function landWithGit(f, branch, script, flags = [], env = {}) {
    const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const bin = join(f.base, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n"${real}" "$@"\ncode=$?\n${script(real)}\nexit $code\n`, { mode: 0o755 });
    return spawnSync(process.execPath, [join(KIT, 'land.mjs'), ...flags, branch], {
      cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}`, ...env },
    });
  }

  // Origin's main moves on by `change` right after land made its throwaway worktree: after the question, before the rebase.
  function landWhileMoving(t, f, change) {
    t.after(f.cleanup);
    const head = branchWithWork(f, 'x-33');
    leaveBehind(f, change, 'next');
    const mark = join(f.base, 'moved');
    const res = () => landWithGit(f, 'x-33', (real) => `case "$*" in "worktree add "*)
  : > "${mark}"
  "${real}" -C "${f.bare}" update-ref refs/heads/main refs/heads/next
  "${real}" -C "${f.work}" fetch -q origin ;;
esac`);
    return { head, land: () => { const r = res(); assert.equal(readFileSync(mark, 'utf8'), ''); return r; } };
  }
  const setTo = (f, dir) => writeFileSync(join(f.work, '.nakama.conf'), `check_command=true\n${dir}`);
  const O33 = 'other/plans/v1/issues/33-land-requires-review.md';
  const Q33 = 'work/plans/q/issues/33-land-requires-review.md';

  for (const [what, was, change, first, last] of [
    ['names another folder', 'plans_dir=work/plans\n', (f) => setTo(f, 'plans_dir=other/plans\n'), W33, O33],
    ['sets a folder', '', (f) => setTo(f, 'plans_dir=work/plans\n'), V33, W33],
    ['drops the setting', 'plans_dir=work/plans\n', (f) => setTo(f, ''), W33, V33],
    ['renames the plan in a set folder', 'plans_dir=work/plans\n', (f) => sh(f.work, 'mv', 'work/plans/v1', 'work/plans/q'), W33, Q33],
  ]) {
    it(`does not land on the first ticket's review when origin main ${what} during the land`, (t) => {
      const f = fixture([V33, W33, O33], was);
      const { head, land: go } = landWhileMoving(t, f, () => change(f));
      logLines(f, [buildLog(first), buildLog(last), reviewLog(head, first), reviewLog(head, last).map((l) => ({ ...l, result: l.result && `FAIL ${head}` }))]);
      const res = go();
      assert.notEqual(res.status, 0);
      assert.ok(res.stderr.includes(`x-33 meant ${first} when this land began, and means another ticket on origin/main now`), res.stderr);
      assert.ok(mainUnmoved(f, sh(f.bare, 'rev-parse', 'next')));
      assert.equal(sh(f.work, 'worktree', 'list').split('\n').length, 1);
    });
  }

  // Origin's main moves on by `change` during the check: the check command itself moves it, once.
  // `asked` gives land's git calls, one per line.
  function landWhileChecking(t, files, change, flags = [], branch = 'x-33', afterBranch) {
    const f = fixture(files, 'check_command=sh "$LAND_TEST_CHECK"\n');
    t.after(f.cleanup);
    const head = branchWithWork(f, branch);
    afterBranch?.(f);
    leaveBehind(f, () => change(f), 'next');
    const mark = join(f.base, 'moved');
    const script = join(f.base, 'check.sh');
    writeFileSync(script, `[ -f "${mark}" ] && exit 0\n: > "${mark}"\ngit -C "${f.bare}" update-ref refs/heads/main refs/heads/next\n`);
    const calls = join(f.base, 'git-calls');
    return { f, head, asked: () => readFileSync(calls, 'utf8').split('\n'), land: () => {
      const res = landWithGit(f, branch, () => `printf '%s\\n' "$*" >> "${calls}"`, flags, { LAND_TEST_CHECK: script });
      assert.equal(readFileSync(mark, 'utf8'), '', res.stderr);
      return res;
    } };
  }

  it('267: retargeting a link during the check invalidates the first review', (t) => {
    const f = fixture([B03, V33], 'check_command=sh "$LAND_TEST_CHECK"\n');
    t.after(f.cleanup);
    relink(f, A03, '../../beta/issues/03-b.md');
    pushAll(f, 'linked ticket');
    const head = branchWithWork(f, 'x-03');
    leaveBehind(f, () => relink(f, A03, '../../v1/issues/33-land-requires-review.md'), 'next');
    const script = join(f.base, 'move.sh');
    writeFileSync(script, `git -C "${f.bare}" update-ref refs/heads/main refs/heads/next\n`);
    logLines(f, [buildLog(B03), reviewLog(head, B03)]);
    const res = landWithGit(f, 'x-03', () => '', ['--ticket', A03], { LAND_TEST_CHECK: script });
    assert.match(res.stderr, /means another ticket/);
    assert.ok(mainUnmoved(f, sh(f.bare, 'rev-parse', 'next')));
  });

  // v1 268: without the setting too, each attempt asks which ticket the branch, or `--ticket`, means.
  const NEW33 = 'docs/plans/q/issues/33-land-requires-review.md';
  const rename = (f) => sh(f.work, 'mv', 'docs/plans/v1', 'docs/plans/q');
  const addPlan = (file) => (f) => {
    mkdirSync(dirname(join(f.work, file)), { recursive: true });
    writeFileSync(join(f.work, file), '# q\n');
  };
  for (const [what, change, flags, says] of [
    ['renames the plan', rename, [], /x-33 meant docs\/plans\/v1\/\S+ when this land began, and means another ticket on origin\/main now/],
    ['gains another plan with that number', addPlan(NEW33), [], /ticket 33 of x-33 matches several ticket files/],
    ['renames the --ticket file', rename, ['--ticket', V33], /--ticket docs\/plans\/v1\/\S+ is not a file at origin\/main, and x-33 does not add it/],
  ]) {
    it(`268: without the setting does not land on the first ticket's review when origin main ${what} during the check`, (t) => {
      const { f, head, land: go } = landWhileChecking(t, [V33, PB03], change, flags);
      logLines(f, [buildLog(V33), buildLog(NEW33), reviewLog(head, V33), reviewLog(head, NEW33).map((l) => ({ ...l, result: l.result && `FAIL ${head}` }))]);
      const res = go();
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, says);
      assert.ok(mainUnmoved(f, sh(f.bare, 'rev-parse', 'next')));
      assert.equal(sh(f.work, 'worktree', 'list').split('\n').length, 1);
    });
  }

  // v1 296: the path stays, so the question finds the same ticket, but origin made it a link.
  const CV33 = 'docs/plans/crew-visibility/issues/33-crew.md';
  for (const [how, ticket, branch, target, flags, others] of [
    ['by number, to another ticket', V33, 'x-33', '../../push-back/issues/03-call-sheet.md', [], []],
    ['by prefix, to a file outside the plans folder', CV33, 'v1-cv33', '../../../../.nakama.conf', [], [V33]],
    ['by --ticket', V33, 'x-33', '../../push-back/issues/03-call-sheet.md', ['--ticket', V33], []],
  ]) {
    it(`296: does not land on the old PASS when origin main turns the ticket into a link during the check, ${how}`, (t) => {
      const { f, head, land: go } = landWhileChecking(t, [ticket, PB03, ...others], (f) => relink(f, ticket, target), flags, branch);
      logLines(f, [buildLog(ticket), reviewLog(head, ticket)]);
      const res = go();
      assert.notEqual(res.status, 0);
      assert.ok(res.stderr.includes(`${ticket} turned into a link on origin/main during this land`), res.stderr);
      assert.ok(mainUnmoved(f, sh(f.bare, 'rev-parse', 'next')));
      assert.equal(sh(f.work, 'worktree', 'list').split('\n').length, 1);
    });
  }

  it('guard: 296: a link at the repository root does not block a ticket that is only a number', (t) => {
    const { f, head, land: go } = landWhileChecking(t, [PB03], (f) => relink(f, '33', 'a.txt'));
    logLines(f, [buildLog('33'), reviewLog(head, '33')]);
    const res = go();
    assert.equal(res.status, 0, res.stderr);
    assert.ok(landed(f, 'x-33'));
  });

  // v1 280: a ticket origin removed or turned into a link never lets an old review land, on any run.
  function refusesTwice(f, go, removed) {
    for (const attempt of [1, 2]) {
      const res = go();
      assert.notEqual(res.status, 0, `run ${attempt}: ${res.stdout}`);
      assert.match(res.stderr, /ticket-path/, `run ${attempt}`);
      assert.ok(mainUnmoved(f, removed));
      assert.equal(sh(f.work, 'worktree', 'list').split('\n').length, 1);
    }
  }

  for (const logged of [V33, '33', '33-land-requires-review.md']) {
    it(`280: removing the ticket during the check refuses both runs with a PASS for ${logged}`, (t) => {
      const { f, head, land: go } = landWhileChecking(t, [V33, PB03], (f) => rmSync(join(f.work, V33)));
      logLines(f, [buildLog(logged), reviewLog(head, logged)]);
      refusesTwice(f, go, sh(f.bare, 'rev-parse', 'next'));
    });
  }

  for (const [what, files, ticket, branch, afterBranch] of [
    ['removing a ticket added after branching', [PB03], V33, 'x-33', (f) => {
      addPlan(V33)(f);
      sh(f.work, 'add', V33);
      sh(f.work, 'commit', '-q', '-m', 'add ticket after branching');
      sh(f.work, 'push', '-q', 'origin', 'main');
    }],
    ['removing the prefixed plan\'s ticket, leaving a different 33,', [CV33, V33], CV33, 'v1-cv33'],
  ]) {
    it(`280: ${what} during the check cannot reuse a numeric PASS on retry`, (t) => {
      const { f, head, land: go } = landWhileChecking(t, files, (f) => rmSync(join(f.work, ticket)), [], branch, afterBranch);
      logLines(f, [buildLog('33'), reviewLog(head, '33')]);
      refusesTwice(f, go, sh(f.bare, 'rev-parse', 'next'));
    });
  }

  it('280: renaming the ticket during the check cannot reuse a numeric PASS on retry', (t) => {
    const { f, head, land: go } = landWhileChecking(t, [V33], (f) => sh(f.work, 'mv', V33, 'docs/plans/v1/issues/33-other.md'));
    logLines(f, [buildLog('33'), reviewLog(head, '33')]);
    refusesTwice(f, go, sh(f.bare, 'rev-parse', 'next'));
  });

  for (const logged of [V33, '33']) {
    it(`280: turning the issues folder into a link during the check refuses both runs with a PASS for ${logged}`, (t) => {
      const { f, head, land: go } = landWhileChecking(t, [V33], (f) => {
        sh(f.work, 'mv', 'docs/plans/v1/issues', 'docs/moved');
        symlinkSync('../../moved', join(f.work, 'docs/plans/v1/issues'));
      });
      logLines(f, [buildLog(logged), reviewLog(head, logged)]);
      refusesTwice(f, go, sh(f.bare, 'rev-parse', 'next'));
    });
  }

  it('guard: 280: a PASS for a standalone 33 logged first does not cover a removed ticket 33', (t) => {
    const other = 'notes/33-other.md';
    const { f, head, land: go } = landWhileChecking(t, [V33, other, PB03], (f) => rmSync(join(f.work, V33)));
    logLines(f, [buildLog(V33), reviewLog(head, other), reviewLog(head, V33)]);
    const removed = sh(f.bare, 'rev-parse', 'next');
    // The second run has two logged paths for 33, so a bare 33 matches neither PASS.
    for (const rule of [/ticket-path/, /review-required/]) {
      const res = go();
      assert.notEqual(res.status, 0, res.stdout);
      assert.match(res.stderr, rule);
      assert.ok(mainUnmoved(f, removed));
      assert.equal(sh(f.work, 'worktree', 'list').split('\n').length, 1);
    }
  });

  it('280: a path PASS cannot supply a bare review when origin added and removed the ticket after branching', (t) => {
    const f = fixture([PB03]);
    t.after(f.cleanup);
    const head = branchWithWork(f, 'x-33');
    addPlan(V33)(f);
    sh(f.work, 'add', V33);
    sh(f.work, 'commit', '-q', '-m', 'add ticket');
    sh(f.work, 'push', '-q', 'origin', 'main');
    logLines(f, [buildLog(V33), reviewLog(head, V33)]);
    leaveBehind(f, () => rmSync(join(f.work, V33)));
    const removed = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, 'x-33');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /ticket-path/);
    assert.ok(mainUnmoved(f, removed));
  });

  it('guard: 280: a standalone ticket still on origin lands with its path PASS', (t) => {
    const ticket = 'notes/33-task.md';
    const f = fixture([ticket]);
    t.after(f.cleanup);
    const head = branchWithWork(f, 'ticket-33');
    logLines(f, [buildLog(ticket), reviewLog(head, ticket)]);
    const res = land(f, 'ticket-33');
    assert.equal(res.status, 0, res.stderr);
    assert.ok(landed(f, 'ticket-33'));
  });

  // The link's own PASS and the target's are both logged: neither lands it by number.
  for (const [branch, ticket, others] of [['x-33', V33, []], ['v1-cv33', CV33, [V33]]]) {
    it(`280: refuses an origin link before the check for ${branch} and names --ticket`, (t) => {
      const f = fixture([ticket, PB03, ...others], 'check_command=sh "$LAND_TEST_CHECK"\n');
      t.after(f.cleanup);
      relink(f, ticket, '../../push-back/issues/03-call-sheet.md');
      sh(f.work, 'commit', '-q', '-a', '-m', 'the ticket is a link');
      sh(f.work, 'push', '-q', 'origin', 'main');
      const head = branchWithWork(f, branch);
      const linked = sh(f.bare, 'rev-parse', 'main');
      const script = join(f.base, 'check.sh');
      const mark = join(f.base, 'checked');
      writeFileSync(script, `: > "${mark}"\n`);
      logLines(f, [buildLog(ticket), reviewLog(head, ticket), reviewLog(head, PB03)]);
      const res = landWithGit(f, branch, () => '', [], { LAND_TEST_CHECK: script });
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /ticket-path/);
      assert.match(res.stderr, /--ticket/);
      assert.ok(mainUnmoved(f, linked));
      assert.throws(() => readFileSync(mark), { code: 'ENOENT' });
      assert.equal(sh(f.work, 'worktree', 'list').split('\n').length, 1);
    });
  }

  // The landing alone would also pass if land never asked again, so the question at the new main is asserted too.
  for (const [how, flags, question] of [
    ['by number', [], (at) => `--no-replace-objects ls-tree -r -z --name-only ${at} docs/plans/`],
    ['by --ticket', ['--ticket', V33], (at) => `ls-tree --full-tree -z ${at} -- ${V33}`],
  ]) {
    it(`268: without the setting asks again and still lands ${how} when origin main moves during the check and the ticket stays`, (t) => {
      const { f, head, asked, land: go } = landWhileChecking(t, [V33], addPlan('docs/plans/q/issues/34-q.md'), flags);
      logLines(f, [buildLog(V33), reviewLog(head, V33)]);
      const res = go();
      assert.equal(res.status, 0, res.stderr);
      const again = question(sh(f.bare, 'rev-parse', 'next'));
      assert.ok(asked().includes(again), `land never asked: git ${again}`);
      assert.ok(landed(f, 'x-33'));
    });
  }

  // v1 never read the setting, so none of these could pick a ticket there. $git is the real git.
  for (const [what, change] of [
    ['switched to the branch', '"$git" switch -q x-33'],
    ['given an unpushed commit', 'cp ../set.conf .nakama.conf; "$git" commit -q -a -m local'],
    ['edited', 'cp ../set.conf .nakama.conf'],
  ]) {
    it(`does not take the plans folder from a checkout that is ${what} after land checked it`, (t) => {
      const f = fixture([V33, W33]);
      t.after(f.cleanup);
      const set = 'check_command=true\nplans_dir=work/plans\n';
      writeFileSync(join(f.base, 'set.conf'), set);
      sh(f.work, 'switch', '-q', '-c', 'x-33');
      writeFileSync(join(f.work, '.nakama.conf'), set);
      sh(f.work, 'commit', '-q', '-a', '-m', 'own plans folder');
      sh(f.work, 'switch', '-q', 'main');
      const head = sh(f.work, 'rev-parse', 'x-33');
      logLines(f, [buildLog(W33), reviewLog(head, W33)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const mark = join(f.base, 'changed');
      // The first call after the checks of the checkout: how far the branch is ahead.
      const res = landWithGit(f, 'x-33', (real) => `case "$*" in "rev-list --count "*"..${head}")
  if [ ! -e "${mark}" ]; then : > "${mark}"; git="${real}"; cd "${f.work}" && { ${change}; }; fi ;;
esac`);
      assert.equal(readFileSync(mark, 'utf8'), '');
      assert.notEqual(res.status, 0);
      assert.ok(res.stderr.includes(`ticket ${V33} has no recorded review`), res.stderr);
      assert.ok(mainUnmoved(f, before));
    });
  }

  it('reads the setting and the tickets from one commit when origin main moves between the two', (t) => {
    const stray = 'work/plans/q/issues/33-land-requires-review.md';
    const f = fixture([V33, W33], 'plans_dir=work/plans\n');
    t.after(f.cleanup);
    // The next main: the setting dropped, the plan renamed. Origin holds it on another branch.
    sh(f.work, 'switch', '-q', '-c', 'next');
    writeFileSync(join(f.work, '.nakama.conf'), 'check_command=true\n');
    sh(f.work, 'mv', 'work/plans/v1', 'work/plans/q');
    sh(f.work, 'commit', '-q', '-a', '-m', 'move the plan');
    sh(f.work, 'push', '-q', 'origin', 'next');
    sh(f.work, 'switch', '-q', 'main');
    const head = branchWithWork(f, 'x-33');
    logLines(f, [buildLog(stray), reviewLog(head, stray)]);
    const mark = join(f.base, 'moved');
    const res = landWithGit(f, 'x-33', (real) => `case "$*" in "--no-replace-objects ls-tree "*" -- .nakama.conf")
  if [ ! -e "${mark}" ]; then
    : > "${mark}"
    "${real}" -C "${f.bare}" update-ref refs/heads/main refs/heads/next
    "${real}" -C "${f.work}" fetch -q origin
  fi ;;
esac`);
    assert.equal(readFileSync(mark, 'utf8'), '');
    assert.notEqual(res.status, 0);
    assert.ok(res.stderr.includes(`ticket ${W33} has no recorded review`), res.stderr);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'next'));
  });

  // Each call gives its answer and then dies, once: a git call that fails refuses, whatever it said.
  // `nth` is which call of that form dies: each fetch lists the commits it got, and the one after the check names
  // the commit a new attempt would rebase onto.
  const unfetched = /refused by git-failed[^]*what origin holds/;
  for (const [what, call, said, nth = 1] of [
    ['the commit', '"for-each-ref "*', unfetched],
    ['the commit an attempt rebases onto', '"for-each-ref "*', unfetched, 2],
    ['whether the config is a plain file', '"--no-replace-objects ls-tree "*" -- .nakama.conf"', /^land: \.nakama\.conf on origin\/main cannot be read: git ls-tree failed/],
    ['the config', '"--no-replace-objects cat-file blob "*', /^land: \.nakama\.conf on origin\/main cannot be read: git cat-file failed/],
  ]) {
    it(`refuses when git dies while land reads the setting: ${what}`, (t) => {
      const f = fixture([V33, W33], 'plans_dir=work/plans\n');
      t.after(f.cleanup);
      logLines(f, [buildLog(W33), reviewLog(branchWithWork(f, 'v1-33'), W33)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const mark = join(f.base, 'died');
      const res = landWithGit(f, 'v1-33', () => `case "$*" in ${call}) echo x >> "${mark}"; [ "$(wc -l < "${mark}")" -eq ${nth} ] && code=128 ;; esac`);
      assert.equal(readFileSync(mark, 'utf8'), 'x\n'.repeat(nth));
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, said);
      assert.ok(mainUnmoved(f, before));
    });
  }

  it('prints a command that lands when the ticket file is a link, and refuses --ticket :/ alone', (t) => {
    const real = 'docs/tickets/real-03.md';
    const f = fixture([real, 'docs/plans/beta/issues/03-b.md']);
    const link = join(f.work, 'docs/plans/alpha/issues/03-a.md');
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync('../../../tickets/real-03.md', link);
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'link the ticket');
    sh(f.work, 'push', '-q', 'origin', 'main');
    const { res } = tryLand(t, f, 'x-03', real);
    const top = land(f, '--ticket', ':/', 'x-03');
    assert.match(top.stderr, /land refused by ticket-path/);
    const right = typed(f, printedCommands(res).find((c) => c.includes('/alpha/')));
    assert.equal(right.status, 0, right.stderr);
    assert.ok(landed(f, 'x-03'));
  });

  it('takes --ticket sub/:/<path> as a folder named ":", as v1 did, never as the top of the repository', (t) => {
    const f = fixture([V33, `sub/:/${V33}`]);
    t.after(f.cleanup);
    const head = branchWithWork(f, 'v1-33');
    logLines(f, [buildLog(V33), buildLog(`sub/:/${V33}`), reviewLog(head, V33)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, '--ticket', `sub/:/${V33}`, 'v1-33');
    assert.notEqual(res.status, 0);
    assert.ok(res.stderr.includes(`ticket sub/:/${V33} has no recorded review`), res.stderr);
    assert.ok(mainUnmoved(f, before));
  });

  it('refuses the absolute path of a ticket file the checkout lacks, as v1 did, when only the branch adds it; its repo-relative path lands', (t) => {
    const f = fixture([PB03]);
    t.after(f.cleanup);
    sh(f.work, 'switch', '-q', '-c', 'x-03', 'main');
    mkdirSync(dirname(join(f.work, CV03)), { recursive: true });
    writeFileSync(join(f.work, CV03), '# 03\n');
    writeFileSync(join(f.work, 'x-03.txt'), 'x\n');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'work with its own ticket');
    sh(f.work, 'switch', '-q', 'main');
    logLines(f, [buildLog(CV03), reviewLog(sh(f.work, 'rev-parse', 'x-03'), CV03)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, '--ticket', join(realpathSync(f.work), CV03), 'x-03');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /refused by ticket-path[^]*is outside this repository or missing/);
    assert.ok(mainUnmoved(f, before));
    const relative = land(f, '--ticket', CV03, 'x-03');
    assert.equal(relative.status, 0, relative.stderr);
    assert.ok(landed(f, 'x-03'));
  });

  it('in a checkout behind origin that lacks the ticket file, the printed command refuses, and lands after the merge printed with it', (t) => {
    const f = fixture([PB03]);
    t.after(f.cleanup);
    const head = branchWithWork(f, 'x-03');
    // A name git accepts and a shell expands, so an unquoted ref names another branch.
    const main = 'release$next';
    sh(f.work, 'branch', '-q', '-m', main);
    writeFileSync(join(f.work, '.nakama.conf'), `check_command=true\nmain_branch=${main}\n`);
    sh(f.work, 'commit', '-q', '-am', 'the main branch');
    sh(f.work, 'push', '-q', 'origin', main);
    leaveBehind(f, () => {
      mkdirSync(dirname(join(f.work, CV03)), { recursive: true });
      writeFileSync(join(f.work, CV03), '# 03\n');
    }, main);
    logLines(f, [buildLog(CV03), reviewLog(head, CV03)]);
    const before = sh(f.bare, 'rev-parse', main);
    // A local tag wins over the remote-tracking branch of the same name, and this one is ahead of origin.
    sh(f.work, 'tag', `origin/${main}`, sh(f.work, 'commit-tree', '-p', before, '-m', 'not on origin', `${before}^{tree}`));
    const res = land(f, 'x-03');
    // Typed in a folder with a file of that name, which must not be taken for the ticket.
    mkdirSync(dirname(join(f.work, 'docs', CV03)), { recursive: true });
    writeFileSync(join(f.work, 'docs', CV03), '# another file\n');
    const command = printedCommands(res).find((c) => c.includes(CV03));
    const early = typed({ work: join(f.work, 'docs') }, command, f.work);
    assert.notEqual(early.status, 0);
    assert.match(early.stderr, /refused by ticket-path[^]*is outside this repository or missing/);
    assert.equal(sh(f.bare, 'rev-parse', main), before);
    const [, merge] = /first run `(git merge [^`]+)` on release\$next/.exec(res.stderr);
    const merged = typed(f, merge);
    assert.equal(merged.status, 0, merged.stderr);
    assert.equal(sh(f.work, 'rev-parse', `refs/heads/${main}`), before);
    const right = typed({ work: join(f.work, 'docs') }, command, f.work);
    assert.equal(right.status, 0, right.stderr);
    assert.ok(sh(f.bare, 'ls-tree', '--name-only', main).split('\n').includes('x-03.txt'));
  });

  it('refuses when git fails part way through the ticket list', (t) => {
    const f = fixture([V33]);
    t.after(f.cleanup);
    logLines(f, [buildLog(V33), reviewLog(branchWithWork(f, 'v1-33'), V33)]);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = landWithGit(f, 'v1-33', () => 'case "$*" in "--no-replace-objects ls-tree -r -z"*) code=128 ;; esac');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /refused by git-failed[^]*which tickets docs\/plans holds/);
    assert.ok(mainUnmoved(f, before));
  });

  // Node stops reading at 1 MiB, and a git that has finished by then exits 0: the traps make that happen each time.
  for (const [what, call, late, said] of [
    ['the ticket list', '"--no-replace-objects ls-tree -r -z"*', 'work/plans/zz/issues/33-late.md\\0', /refused by git-failed[^]*which tickets work\/plans holds/],
    ['the setting', '"--no-replace-objects cat-file blob "*', '\\nplans_dir=docs/plans\\n', /^land: \.nakama\.conf on origin\/main cannot be read/],
  ]) {
    it(`refuses when ${what} is too long to read whole, never going by a part of it`, (t) => {
      const f = fixture([V33, W33], 'plans_dir=work/plans\n');
      t.after(f.cleanup);
      logLines(f, [buildLog(W33), reviewLog(branchWithWork(f, 'x-33'), W33)]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = landWithGit(f, 'x-33', () => `case "$*" in ${call}) trap '' TERM PIPE; head -c 1200000 /dev/zero 2>/dev/null; printf '${late}' 2>/dev/null ;; esac`);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, said);
      assert.ok(mainUnmoved(f, before));
    });
  }

  it('names the file to correct when the refused .nakama.conf is not tracked', (t) => {
    const f = fixture([V33]);
    sh(f.work, 'rm', '-q', '--cached', '.nakama.conf');
    writeFileSync(join(f.work, '.gitignore'), '.nakama.conf\n');
    sh(f.work, 'add', '.gitignore');
    sh(f.work, 'commit', '-q', '-m', 'untrack the config');
    sh(f.work, 'push', '-q', 'origin', 'main');
    writeFileSync(join(f.work, '.nakama.conf'), 'check_command=true\nplans_dir=..\n');
    const { res, before } = tryLand(t, f, 'v1-33', V33);
    assert.notEqual(res.status, 0);
    assert.ok(res.stderr.includes(`Fix: correct plans_dir in ${realpathSync(join(f.work, '.nakama.conf'))} (if git tracks it:`), res.stderr);
    assert.ok(mainUnmoved(f, before));
  });

  it('prints no empty command list when the named plan lacks the number and no other plan has it (o03)', (t) => {
    const f = fixture(['docs/plans/onboarding/issues/04-x.md']);
    const { res, before } = tryLand(t, f, 'o03', '03');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Fix: rename the branch, or pass `--ticket <path>` for a ticket the branch adds\.\n/);
    assert.ok(mainUnmoved(f, before));
  });

  it('a bad stage on origin main is refused by the check\'s read (v1 189), never as a bad plans folder', (t) => {
    const f = fixture([V33]);
    const old = sh(f.work, 'rev-parse', 'HEAD');
    writeFileSync(join(f.work, '.nakama.conf'), 'check_command=true\nstage=preview\n');
    sh(f.work, 'commit', '-q', '-a', '-m', 'a bad stage');
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'reset', '-q', '--hard', old);
    const { res, before } = tryLand(t, f, 'v1-33', V33);
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /^land: \.nakama\.conf on origin\/main cannot be read: stage must be one of/m);
    assert.doesNotMatch(res.stderr, /plans-dir/);
    assert.ok(mainUnmoved(f, before));
  });

  it('refuses a_3 for a plan whose code holds an underscore, and prints commands that land, quotes in names included', (t) => {
    const mine = "docs/plans/a_b/issues/03-it's.md";
    const f = fixture([mine, 'docs/plans/beta/issues/03-b.md']);
    const { res, before } = tryLand(t, f, 'a_3', mine);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /several ticket files/);
    assert.equal(printedCommands(res).length, 2);
    assert.ok(mainUnmoved(f, before));
    // Typed in a folder that holds another file at the same relative path.
    const shadow = join(f.work, 'docs', mine);
    mkdirSync(dirname(shadow), { recursive: true });
    writeFileSync(shadow, '# another file\n');
    const picked = typed({ work: join(f.work, 'docs') }, printedCommands(res).find((c) => c.includes('a_b')), f.work);
    assert.equal(picked.status, 0, picked.stderr);
    assert.ok(landed(f, 'a_3'));
  });

  for (const [dir, conf] of [['docs/plans', ''], ['work/plans', 'plans_dir=work/plans\n']]) {
    it(`finds a one-word plan's ticket when only that plan under ${dir} holds the number (on03)`, (t) => {
      const mine = `${dir}/onboarding/issues/03-first.md`;
      // docs/plans holds a 03 too when the folder is another one: v1 would take that.
      const f = fixture([mine, `${dir}/push-back/issues/04-x.md`, ...(conf ? [PB03] : [])], conf);
      const { res } = tryLand(t, f, 'on03', mine);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(landed(f, 'on03'));
    });

    it(`refuses on03 when two plans under ${dir} hold a 03, and prints a command for each that lands`, (t) => {
      const mine = `${dir}/onboarding/issues/03-first.md`;
      const other = `${dir}/beta/issues/03-b.md`;
      const f = fixture([mine, other], conf);
      const { res, before } = tryLand(t, f, 'on03', mine);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /several ticket files/);
      assert.deepEqual(printedCommands(res).sort(), [printed(f, other), printed(f, mine)]);
      assert.ok(mainUnmoved(f, before));
      const picked = typed(f, printedCommands(res).find((c) => c.includes(mine)));
      assert.equal(picked.status, 0, picked.stderr);
      assert.ok(landed(f, 'on03'));
    });
  }

  it('refuses on03 when the initials name a plan without a 03, and prints the command for the plan that has one', (t) => {
    const f = fixture([ON3, 'docs/plans/open_notes/issues/04-x.md']);
    const { res, before } = tryLand(t, f, 'on03', ON3);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /names the plan open_notes/);
    assert.deepEqual(printedCommands(res), [printed(f, ON3)]);
    assert.ok(mainUnmoved(f, before));
    const picked = typed(f, printedCommands(res)[0]);
    assert.equal(picked.status, 0, picked.stderr);
    assert.ok(landed(f, 'on03'));
  });

  it('with the setting unset, asks by bare number when no plan holds it, as v1 did (on03)', (t) => {
    const f = fixture(['docs/plans/onboarding/issues/04-x.md']);
    const { res } = tryLand(t, f, 'on03', '03');
    assert.equal(res.status, 0, res.stderr);
    assert.ok(landed(f, 'on03'));
  });

  it('still refuses the initials prefix o3 when that plan has no 3', (t) => {
    const f = fixture(['docs/plans/onboarding/issues/04-x.md', PB03]);
    const { res, before } = tryLand(t, f, 'o3', PB03);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /names the plan onboarding/);
    assert.ok(mainUnmoved(f, before));
  });

  it('takes the plan the initials name, as v1 did, when another one-word plan holds the number too (on03)', (t) => {
    const open = 'docs/plans/open_notes/issues/03-x.md';
    const f = fixture([ON3, open]);
    const { res } = tryLand(t, f, 'on03', open);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(landed(f, 'on03'));
  });
});
