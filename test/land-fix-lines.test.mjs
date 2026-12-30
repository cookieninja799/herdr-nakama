// The commands in land's Fix lines, typed into a shell as they are printed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const TICKET = 'docs/plans/feat/issues/1-thing.md';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => !/^(GIT|HERDR|DISPATCH|LAND|NAKAMA)_/.test(k)));
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// One row for each role, all on a harness whose start command is `node`.
const row = { harness: 'stub-harness', model: 'rev-1', provider: 'maker-b', rung: 'standard', when: 'x' };
const roles = Object.fromEntries(['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'cook', 'archaeologist']
  .map((role) => [role, [role === 'swordsman' ? { ...row, reviews: ['maker-a'] } : { ...row, model: 'build-1', provider: 'maker-a' }]]));
const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['maker-a', 'maker-b'] };

// A repo that holds the kit itself, installed (`scripts/`) or as its source tree (`kit/scripts/`), with
// a ticket branch, t1 unless named. The ticket file is on main, on the branch, only on origin's main or nowhere.
// The path has a space and a quote in it.
function fixture(layout = 'installed', { ticketOn = 'main', name = 't1' } = {}) {
  const base = makeTempRoot('nakama-fix-lines-');
  const bare = join(base, 'remote.git');
  const work = join(base, "the captain's repo");
  sh(base, 'init', '-q', '--bare', bare);
  sh(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  sh(base, 'clone', '-q', bare, work);
  sh(work, 'config', 'user.name', 'Test');
  sh(work, 'config', 'user.email', 'test@example.com');
  sh(work, 'checkout', '-q', '-B', 'main');
  const put = (file, text) => {
    mkdirSync(dirname(join(work, file)), { recursive: true });
    writeFileSync(join(work, file), text);
  };
  const [scripts, docs, adapters] = layout === 'installed'
    ? ['scripts', 'docs/agents', 'docs/agents/adapters'] : ['kit/scripts', 'kit/docs/agents', 'kit/adapters'];
  cpSync(join(REPO_ROOT, 'kit/scripts'), join(work, scripts), { recursive: true });
  cpSync(join(REPO_ROOT, 'kit/docs/agents/roles'), join(work, docs, 'roles'), { recursive: true });
  put(`${docs}/staffing.json`, JSON.stringify({ roles, calls: { navigator: ['swordsman'] } }));
  put(`${adapters}/stub-harness/adapter.json`, JSON.stringify(stub));
  put('.nakama.conf', 'check_command=true\n');
  put('a.txt', 'a\n');
  if (ticketOn === 'main') put(TICKET, '# 1\n');
  const commit = (text) => { sh(work, 'add', '-A'); sh(work, 'commit', '-q', '-m', text); };
  commit('base');
  sh(work, 'push', '-q', 'origin', 'main');
  sh(work, 'switch', '-q', '-c', name);
  put('a.txt', 'ticket\n');
  if (ticketOn === 'branch') put(TICKET, '# 1\n');
  commit('ticket work');
  sh(work, 'switch', '-q', 'main');
  if (ticketOn === "origin's main") {
    put(TICKET, '# 1\n');
    commit('ticket');
    sh(work, 'push', '-q', 'origin', 'main');
    sh(work, 'reset', '-q', '--hard', 'HEAD~1');
  }
  const f = { name, base, bare, work: realpathSync(work), scripts, put, commit, log: join(work, '.git/calls.jsonl') };
  f.tree = join(realpathSync(base), 'ticket tree');
  return f;
}
const withTree = (f) => { sh(f.work, 'worktree', 'add', '-q', f.tree, f.name); return f; };
const land = (f, ...args) => {
  const res = spawnSync(process.execPath, [join(f.work, f.scripts, 'land.mjs'), ...args], { cwd: f.cwd ?? f.work, encoding: 'utf8', env: cleanEnv() });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  return res.stderr;
};
const paste = (f, command) => spawnSync('sh', ['-c', command], { cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), HERDR_WORKSPACE_ID: 'w1', HERDR_PANE_ID: 'w1:p1' } });
const pasted = (f, command) => {
  const res = paste(f, command);
  assert.equal(res.status, 0, `${command}\n${res.stdout}${res.stderr}`);
  return res;
};
const quoted = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const isStart = (command) => / swordsman /.test(command) && !command.includes('--log-result');
const reviewStart = (said) => {
  const found = quoted(said).find(isStart);
  assert.ok(found, said);
  return found;
};
// The start is a dry run, so no pane opens; it goes through every check of a real one.
const reviewsBranch = (f, said) => {
  const res = pasted(f, `${reviewStart(said)} --dry-run`);
  assert.doesNotMatch(res.stderr, /diff would be empty|cannot determine/);
};
const build = { id: 'b1', time: 't', caller: 'captain', callee: 'shipwright', depth: 0, turns: null, ticket: TICKET, result: 'DONE shipwright x: built' };
const record = (f, ...lines) => appendFileSync(f.log, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));

// Origin gets a commit on the branch that the branch lacks.
const behind = (f) => {
  sh(f.work, 'push', '-q', 'origin', f.name);
  const ahead = sh(f.work, 'commit-tree', '-p', f.name, '-m', 'more', `${f.name}^{tree}`);
  sh(f.work, 'push', '-q', 'origin', `${ahead}:refs/heads/${f.name}`);
  return f;
};

// Who holds the branch, and what is in the way of a folder for it.
const COOK = 'docs/agents/roles/cook.md';
const beside = (f) => `${f.work}-${f.name}`;
const HOLD = {
  'its own worktree': withTree,
  'no worktree': () => {},
  'the main checkout on it': (f) => sh(f.work, 'switch', '-q', f.name),
  'the main checkout on it, with an untracked file that main has': (f) => {
    sh(f.work, 'switch', '-q', f.name);
    sh(f.work, 'rm', '-q', COOK);
    sh(f.work, 'commit', '-q', '-m', 'drop');
    f.put(COOK, 'mine\n');
  },
  'a worktree whose folder is gone': (f) => { withTree(f); rmSync(f.tree, { recursive: true }); },
  'a locked worktree whose folder is gone': (f) => { withTree(f); sh(f.work, 'worktree', 'lock', f.tree); rmSync(f.tree, { recursive: true }); },
  "no worktree, and another branch's gone one beside the repo": (f) => { sh(f.work, 'worktree', 'add', '-q', '-b', 'other', beside(f), 'main'); rmSync(beside(f), { recursive: true }); },
  'no worktree, and a full folder beside the repo': (f) => { mkdirSync(beside(f)); writeFileSync(join(beside(f), 'x'), 'x'); },
};
const OWN = 'its own worktree';
const TICKETS = ['main', 'branch', "origin's main", 'nowhere'];
const STATES = [
  ...Object.keys(HOLD).flatMap((hold) => TICKETS.map((ticketOn) => ({ hold, ticketOn }))),
  ...TICKETS.map((ticketOn) => ({ hold: OWN, ticketOn, from: 'the worktree' })),
  ...[OWN, 'no worktree'].flatMap((hold) => ['main', 'nowhere'].map((ticketOn) => ({ hold, ticketOn, name: 'fix-login' }))),
  ...Object.keys(HOLD).map((hold) => ({ hold, ticketOn: 'main', isBehind: true })),
];

describe('land prints a command only when it works as pasted, else what is missing', () => {
  for (const { hold, ticketOn, from = 'the main checkout', name = 't1', isBehind = false } of STATES) {
    it(`${name}: ${hold}; ticket on ${ticketOn}; run from ${from}${isBehind ? '; behind origin' : ''}`, () => {
      const f = fixture('installed', { ticketOn, name });
      HOLD[hold](f);
      if (isBehind) behind(f);
      const cwd = from === 'the worktree' ? f.tree : f.work;
      let said = land({ ...f, cwd }, name);
      // Git itself names the untracked file that stops the switch to main.
      if (hold.includes('untracked')) said = said.replace(/land refused by on-main[^]*?(?=\nland refused by|$)/, '');
      const commands = quoted(said).filter((c) => /^(git|node) /.test(c) && !/<[^>]+>/.test(c));
      for (const command of new Set(commands)) pasted({ ...f, work: cwd }, isStart(command) ? `${command} --dry-run` : command);
      const ready = hold === OWN && name === 't1' && ['main', 'branch'].includes(ticketOn);
      assert.equal(commands.some(isStart), ready, said);
      if (ready) return reviewsBranch(f, said);

      const missing = said.split('\n').findLast((l) => l.startsWith('  Fix: '));
      assert.equal(/give \S+ a worktree of its own/.test(missing), hold !== OWN, said);
      assert.match(missing, /the ticket file of \S+ is in its worktree or in the main checkout/);
      // Do what the line says, and the next land prints a review command that works.
      if (hold.includes('untracked')) rmSync(join(f.work, COOK), { force: true });
      if (sh(f.work, 'rev-parse', '--abbrev-ref', 'HEAD') !== 'main') sh(f.work, 'switch', '-q', 'main');
      f.tree = join(f.base, 'made by hand');
      if (hold !== OWN) sh(f.work, 'worktree', 'add', '-q', '--force', '--force', f.tree, name);
      if (ticketOn === "origin's main") sh(f.work, 'merge', '-q', '--ff-only', 'origin/main');
      if (ticketOn === 'nowhere') { f.put(TICKET, '# 1\n'); f.commit('ticket'); sh(f.work, 'push', '-q', 'origin', 'main'); }
      return reviewsBranch(f, land(f, ...(name === 't1' ? [] : ['--ticket', TICKET]), name));
    });
  }
});

describe('the commands in a Fix line of land work when pasted', () => {
  for (const layout of ['installed', 'source']) {
    it(`review-required, from the main checkout (${layout}): the review reads the branch's worktree`, () => {
      const f = withTree(fixture(layout));
      const said = land(f, 't1');
      assert.match(said, /refused by review-required/);
      assert.ok(reviewStart(said).includes(`${f.scripts}/dispatch.mjs`), said);
      assert.ok(reviewStart(said).endsWith(` --cwd '${f.tree}'`), said);
      reviewsBranch(f, said);
      const close = quoted(said).find((c) => c.includes('--log-result'));
      pasted(f, close);
      const last = JSON.parse(readFileSync(f.log, 'utf8').trim().split('\n').at(-1));
      assert.deepEqual([last.callee, last.ticket, last.result], ['swordsman', TICKET, `PASS ${sh(f.work, 'rev-parse', 't1').slice(0, 7)}`]);
    });
  }

  for (const [what, ticket] of [['its path', TICKET], ['its number, from the branch name', null]]) {
    it(`a ticket only the branch has, with no worktree, named by ${what}: --log-result logs the path land reads`, () => {
      const f = fixture('installed', { ticketOn: 'branch' });
      const args = ticket ? ['--ticket', ticket, 't1'] : ['t1'];
      const head = sh(f.work, 'rev-parse', 't1');
      const review = { ...build, id: 'r1', callee: 'swordsman', model: 'rev-1', provider: 'maker-b' };
      record(f, build, { ...review, result: null }, { ...review, result: `PASS ${head}` });
      const command = quoted(land(f, ...args)).find((c) => c.includes('--log-result'));
      pasted(f, command.replace('<done line>', 'DONE shipwright x: built').replace('<model>', 'build-1'));
      assert.equal(JSON.parse(readFileSync(f.log, 'utf8').trim().split('\n').at(-1)).ticket, TICKET);
      const res = spawnSync(process.execPath, [join(f.work, f.scripts, 'land.mjs'), ...args], { cwd: f.work, encoding: 'utf8', env: cleanEnv() });
      assert.equal(res.status, 0, res.stderr);
    });
  }

  it("the builder's model is not recorded: the line logs it, and fails in the shell while a blank is left", () => {
    const f = withTree(fixture());
    const review = { ...build, id: 'r1', callee: 'swordsman', model: 'rev-1', provider: 'maker-b' };
    record(f, build, { ...review, result: null }, { ...review, result: `PASS ${sh(f.work, 'rev-parse', 't1')}` });
    const command = quoted(land(f, 't1')).find((c) => c.includes('--log-result'));
    const before = readFileSync(f.log, 'utf8');
    assert.notEqual(paste(f, command).status, 0);
    assert.equal(readFileSync(f.log, 'utf8'), before);
    pasted(f, command.replace('<done line>', 'DONE shipwright x: built').replace('<model>', 'build-1'));
    const res = spawnSync(process.execPath, [join(f.work, f.scripts, 'land.mjs'), 't1'], { cwd: f.work, encoding: 'utf8', env: cleanEnv() });
    assert.equal(res.status, 0, res.stderr);
  });

  it("run from the ticket's worktree: the printed lines land from the main checkout, with its own land", () => {
    const f = withTree(fixture());
    const said = land({ ...f, cwd: f.tree }, '--ticket', TICKET, 't1');
    const lines = said.split('\n').filter((l) => l.startsWith('    '));
    assert.equal(lines.length, 2, said);
    const res = paste({ ...f, work: f.tree }, lines.join('\n'));
    assert.ok(lines[1].includes('/scripts/land.mjs') && !lines[1].includes(f.tree), said);
    assert.doesNotMatch(res.stderr, /on-main/);
    assert.match(res.stderr, /refused by review-required/);
  });

  it('a branch behind origin: the line brings the branch level and leaves main alone', () => {
    const f = behind(withTree(fixture()));
    const main = sh(f.work, 'rev-parse', 'main');
    const said = land(f, 't1');
    assert.match(said, /diverged-branch/);
    pasted(f, quoted(said).find((c) => /^git .*pull .*origin/.test(c)));
    assert.equal(sh(f.work, 'rev-parse', 't1'), sh(f.bare, 'rev-parse', 't1'));
    assert.equal(sh(f.work, 'rev-parse', 'main'), main);
    assert.equal(sh(f.work, 'status', '--porcelain'), '');
  });

  it('a rebase conflict: no steps without a worktree; with one, the steps pasted in the main checkout rebase the branch and not main', () => {
    const f = fixture();
    f.put('a.txt', 'main\n');
    f.commit('main moves');
    sh(f.work, 'push', '-q', 'origin', 'main');
    const review = { ...build, id: 'r1', callee: 'swordsman', model: 'rev-1', provider: 'maker-b' };
    record(f, { ...build, model: 'build-1', provider: 'maker-a' }, { ...review, result: null }, { ...review, result: `PASS ${sh(f.work, 'rev-parse', 't1')}` });
    const main = sh(f.work, 'rev-parse', 'main');
    const without = land(f, 't1');
    assert.match(without, /refused by rebase-conflict[^]*Fix: give t1 a worktree of its own, .*then land again/);
    assert.deepEqual(without.split('\n').filter((l) => l.startsWith('    ')), []);
    const said = land(withTree(f), 't1');
    const [enter, backup, rebase, ...rest] = said.split('\n').filter((l) => l.startsWith('    '));
    assert.notEqual(paste(f, [enter, backup, rebase].join('\n')).status, 0, 'the rebase stops at the conflict');
    pasted(f, `${enter}\necho both > a.txt\nGIT_EDITOR=true; export GIT_EDITOR\n${rest.slice(0, 2).join('\n')}`);
    assert.equal(sh(f.work, 'show', 't1:a.txt'), 'both');
    assert.equal(sh(f.work, 'rev-parse', 'main'), main);
    assert.equal(sh(f.work, 'rev-parse', 't1^'), main);
  });

  it('without --ticket, none is in the line that lands from the main checkout', () => {
    const f = withTree(fixture());
    const said = land({ ...f, cwd: f.tree }, 't1');
    assert.doesNotMatch(said.split('\n').find((l) => l.startsWith('    node ')), /--ticket/);
  });

  it('no branch named: prints the path of land', () => {
    const f = fixture();
    const command = quoted(land(f)).find((c) => c.includes('land.mjs'));
    assert.match(paste(f, command.replace('<branch>', 't1')).stderr, /refused by review-required/);
  });
});
