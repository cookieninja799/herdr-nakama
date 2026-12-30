// crew-visibility 07: the crew-board command gathers the facts, writes the snapshot in the git
// common directory and prints it (--json) or the table rendered from it.
// Driven through a stand-in Herdr command and scratch repos: no real pane is opened here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { appendFileSync, statSync, mkdirSync, writeFileSync, readFileSync, chmodSync, realpathSync, renameSync, symlinkSync, existsSync, rmSync } from 'node:fs';
import { basename, join, parse, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { buildLine, startedLine, resultLine, parseLine } from '../kit/scripts/call-log.mjs';
import { buildClaim, CLAIMS_DIR } from '../kit/scripts/claims.mjs';
import { LANES } from '../kit/scripts/reconcile.mjs';
import { refreshSnapshot, repoDirs, runLive } from '../kit/scripts/crew-board.mjs';
import { renderTable } from '../kit/scripts/crew-render.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const BOARD = join(REPO_ROOT, 'kit/scripts/crew-board.mjs');
const SNAPSHOT = 'crew-snapshot.json';
const T = (n) => `docs/plans/feat/issues/${String(n).padStart(2, '0')}-thing.md`;
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();

function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env });
}

// A start line, its started mark, and (when given) its result, as dispatch writes them.
function callLines({ id, ticket, callee = 'shipwright', pane, agent, machine = null, result = null }) {
  const start = parseLine(buildLine({ id, time: minutesAgo(30), caller: 'helmsman', callee, ticket, depth: 0, pane, agent, name: agent, harness: 'stub-harness', model: 'stub-1', rung: 'standard', host: 'board-test', machine }));
  const lines = [start, startedLine(start, minutesAgo(29))];
  if (result) lines.push(resultLine(start, result, minutesAgo(5)));
  return lines.map((l) => buildLine(l));
}

// A scratch repo with tickets, a call log, a claim file and a stand-in Herdr that prints the
// agent list held in a file the test can change.
// `machines` holds each other machine's agent list; 'hang' never answers, and a label not in it is refused.
function fixture({ rootSuffix = '', tickets = {}, calls = [], claims = {}, agents = [], machines = {}, conf = 'host=board-test\n' } = {}) {
  const base = makeTempRoot('nakama-board-');
  const root = base + rootSuffix;
  if (rootSuffix) renameSync(base, root);
  git(root, 'init', '-q');
  if (conf !== null) writeFileSync(join(root, '.nakama.conf'), conf);
  for (const [p, status] of Object.entries(tickets)) {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), `# ${p}\n\n**Status:** ${status}\n`);
  }
  if (calls.length > 0) writeFileSync(join(root, '.git', 'calls.jsonl'), `${calls.flat().join('\n')}\n`);
  for (const [agent, lines] of Object.entries(claims)) {
    mkdirSync(join(root, '.git', CLAIMS_DIR), { recursive: true });
    writeFileSync(join(root, '.git', CLAIMS_DIR, `${agent}.jsonl`), `${lines.join('\n')}\n`);
  }
  const agentsFile = `${root}-agents.json`;
  const bin = `${root}-herdr.mjs`;
  const argsLog = `${root}-herdr.log`;
  writeFileSync(agentsFile, JSON.stringify(agents));
  writeFileSync(bin, `#!/usr/bin/env node
import { readFileSync, appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(a) + '\\n');
const machines = ${JSON.stringify(machines)};
if (a[0] === '--machine') {
  const there = machines[a[1]];
  if (there === 'hang') { process.on('SIGTERM', () => {}); setTimeout(() => {}, 20000); }
  else if (there && a[2] === 'agent' && a[3] === 'list') console.log(JSON.stringify({ result: { agents: there } }));
  else { console.error('machine does not answer'); process.exit(1); }
} else if (a[0] === 'agent' && a[1] === 'list') console.log(JSON.stringify({ result: { agents: JSON.parse(readFileSync(${JSON.stringify(agentsFile)}, 'utf8')) } }));
else { console.error('stand-in Herdr: not handled'); process.exit(1); }
`);
  chmodSync(bin, 0o755);
  return {
    root, bin, agentsFile, argsLog,
    setAgents: (list) => writeFileSync(agentsFile, JSON.stringify(list)),
    appendCalls: (lines) => writeFileSync(join(root, '.git', 'calls.jsonl'), `${readFileSync(join(root, '.git', 'calls.jsonl'), 'utf8')}${lines.join('\n')}\n`),
    snapshotFile: join(root, '.git', SNAPSHOT),
    cleanup: () => { for (const p of [root, agentsFile, bin, argsLog]) rmSync(p, { recursive: true, force: true }); },
  };
}

function board(f, argv = [], { herdr = f.bin, cwd = f.root, script = BOARD } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_') && !k.startsWith('CREW_BOARD_')));
  return spawnSync('node', [script, ...argv], { cwd, encoding: 'utf8', env: { ...env, ...(herdr ? { CREW_BOARD_HERDR: herdr } : {}) } });
}
const pane = (pane_id, name, agent_status) => ({ agent: 'stub-cli', agent_status, cwd: '/x', name, pane_id, tab_id: 'w1:t1', workspace_id: 'w1' });

function busyFixture() {
  return fixture({
    tickets: { [T(1)]: 'needs-info', [T(2)]: 'in-progress', [T(3)]: 'in-progress', [T(5)]: 'ready-for-agent', [T(6)]: 'done' },
    calls: [
      callLines({ id: 'c2', ticket: T(2), pane: 'w1:p2', agent: 'fe02-a' }),
      callLines({ id: 'c3', ticket: T(3), pane: 'w1:p3', agent: 'fe03-a', callee: 'sniper' }),
      callLines({ id: 'c6', ticket: T(6), pane: 'w1:p6', agent: 'fe06-a', result: 'DONE shipwright fe06-a: built' }),
    ],
    claims: { 'fe03-a': [buildClaim({ call: 'c3', agent: 'fe03-a', time: minutesAgo(1), state: 'blocked', blockedOn: 'ticket 02', text: 'needs the parser' })] },
    agents: [pane('w1:p2', 'fe02-a', 'working'), pane('w1:p3', 'fe03-a', 'done'), pane('w1:p9', 'stray', 'idle')],
  });
}

describe('shared ticket status after a write', () => {
  function setup(t, status = 'ready-for-agent', open = T(2), rootSuffix = '') {
    const f = fixture({
      rootSuffix,
      tickets: { [T(1)]: status, [T(2)]: 'in-progress' },
      calls: [
        callLines({ id: 'c1', ticket: T(1), pane: 'w1:p1', agent: 'fe01-a', result: 'DONE shipwright fe01-a: built' }),
        callLines({ id: 'c2', ticket: open, pane: 'w1:p2', agent: 'fe02-a' }),
      ],
    });
    t.after(f.cleanup);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|NAKAMA_|HERDR_)/.test(k)));
    const write = (cwd, script = 'crew-status', ...args) => {
      const r = spawnSync('node', [join(REPO_ROOT, 'kit/scripts', script + '.mjs'), ...(args.length ? args : ['working'])], {
        cwd, encoding: 'utf8', env: { ...env, NAKAMA_CALL_ID: 'c2', NAKAMA_AGENT: 'fe02-a', DISPATCH_HERDR: f.bin },
      });
      assert.equal(r.status, 0, r.stderr || r.stdout);
      return r.stderr;
    };
    const branch = (sibling = false, suffix = '') => {
      git(f.root, 'add', '.');
      git(f.root, 'commit', '-qm', 'base');
      const wt = sibling ? f.root + '-old' : join(f.root, 'older' + suffix);
      git(f.root, 'worktree', 'add', '-q', '--detach', wt);
      return wt;
    };
    const rows = () => JSON.parse(readFileSync(f.snapshotFile, 'utf8')).rows;
    const lanes = ticket => rows().filter(r => r.ticket === ticket).map(r => r.lane);
    const writeWithPath = (cwd, path, ...args) => {
      env.PATH = path;
      return write(cwd, ...args);
    };
    return { ...f, branch, write, lanes, rows, writeWithPath };
  }

  function legacyGit(wt) {
    const bin = join(wt, 'bin');
    mkdirSync(bin);
    const shim = join(bin, 'git');
    const path = bin + ':' + process.env.PATH;
    writeFileSync(shim, `#!/bin/sh
case "$*" in
  *--path-format*|*--absolute-git-dir*|*' -z'*) exit 129 ;;
esac
if test -f bin/fail && test "$2" != "$PWD"; then
  case "$1:$4" in worktree:*|-C:--git-dir) exit 1 ;; esac
fi
PATH="\${PATH#*:}" exec git "$@"
`);
    chmodSync(shim, 0o755);
    return { bin, path };
  }

  for (const writer of ['claim', 'result']) {
    for (const suffix of ['', ' ', '\nx', '\nbare', '\nHEAD abc123', '\n\nworktree other\nbare']) {
      it(`legacy Git publishes a ${writer} from a linked checkout with main suffix ${JSON.stringify(suffix)}`, t => {
        const f = setup(t, 'ready-for-agent', T(2), suffix);
        const wt = f.branch();
        const { path } = legacyGit(wt);
        writeFileSync(join(f.root, T(1)), 'Status: done\n');
        writeFileSync(join(wt, T(3)), 'Status: ready-for-agent\n');
        const args = writer === 'claim' ? [] : ['dispatch', '--log-result', T(2), 'shipwright',
          'DONE shipwright fe02-a: built', '--caller', 'helmsman', '--keep-pane'];
        const err = f.writeWithPath(wt, path, ...args);
        if (writer === 'claim') {
          const claim = JSON.parse(readFileSync(join(f.root, '.git', CLAIMS_DIR, 'fe02-a.jsonl')));
          assert.equal(claim.state, 'working');
          assert.equal(claim.call, 'c2');
        } else {
          assert.match(readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8'), /DONE shipwright fe02-a: built/);
        }
        assert.equal(err, '');
        assert.deepEqual(f.lanes(T(1)), ['done']);
        assert.deepEqual(f.lanes(T(3)), ['queued']);
      });
    }
  }

  for (const suffix of ['', ' ']) {
    it(`publishes from a separate primary Git directory with suffix ${JSON.stringify(suffix)}`, t => {
      const f = setup(t);
      const common = f.root + '-meta' + suffix;
      git(f.root, 'init', '-q', '--separate-git-dir', common);
      writeFileSync(join(f.root, T(3)), 'Status: ready-for-agent\n');
      const err = f.write(f.root);
      const claim = JSON.parse(readFileSync(join(common, CLAIMS_DIR, 'fe02-a.jsonl')));
      assert.equal(claim.call, 'c2');
      assert.equal(err, '');
      const rows = JSON.parse(readFileSync(join(common, SNAPSHOT))).rows;
      assert.deepEqual(rows.filter(r => r.ticket === T(3)).map(r => r.lane), ['queued']);
    });
  }

  it('guard: a bare clone publishes the linked writer’s tickets', t => {
    const f = setup(t);
    f.branch();
    const bare = f.root + '-bare';
    const wt = f.root + '-linked';
    git(f.root, 'clone', '--bare', '-q', f.root, bare);
    git(bare, 'worktree', 'add', '-q', '--detach', wt);
    assert.equal(f.write(wt), '');
    const rows = JSON.parse(readFileSync(join(bare, SNAPSHOT))).rows;
    assert.deepEqual(rows.filter(r => r.ticket === T(1)).map(r => r.lane), ['queued']);
  });

  it('guard: unset core.bare still uses the main checkout', t => {
    const f = setup(t);
    const wt = f.branch();
    git(f.root, 'config', '--unset', 'core.bare');
    writeFileSync(join(f.root, T(1)), 'Status: done\n');
    assert.equal(f.write(wt), '');
    assert.deepEqual(f.lanes(T(1)), ['done']);
  });

  for (const [label, main, reporter] of [
    ['trailing space in main', ' ', ''],
    ['embedded newline in main', '\nsecond', ''],
    ['trailing space in the writer', '', ' '],
  ]) {
    it(`publishes a stale claim despite ${label} path`, t => {
      const f = setup(t, 'ready-for-agent', T(2), main);
      const wt = f.branch(false, reporter);
      writeFileSync(join(f.root, T(1)), 'Status: done\n');
      writeFileSync(join(wt, T(3)), 'Status: ready-for-agent\n');
      assert.equal(f.write(wt), '');
      assert.deepEqual(f.lanes(T(1)), ['done']);
      assert.deepEqual(f.lanes(T(3)), ['queued']);
    });
  }

  it('preserves a trailing space in the Git common directory', () => {
    const root = makeTempRoot('nakama-board-');
    const commonDir = root + '-git ';
    git(root, 'init', '-q', '--separate-git-dir', commonDir);
    assert.deepEqual(repoDirs(root), { root, commonDir });
  });

  for (const writer of ['claim', 'result']) {
    it(`a ${writer} from an older worktree leaves the finished ticket only in done`, t => {
      const { root, branch, write, lanes } = setup(t);
      const wt = branch();
      writeFileSync(join(root, T(1)), '**Status:** done\n');
      git(root, 'commit', '-qam', 'finish ticket 1');
      if (writer === 'claim') write(wt);
      else write(wt, 'dispatch', '--log-result', T(2), 'shipwright', 'DONE shipwright fe02-a: built', '--caller', 'helmsman', '--keep-pane');
      assert.deepEqual(lanes(T(1)), ['done']);
    });
  }

  function movePlansAfterCompletion(t) {
    const { root, branch, write, lanes } = setup(t);
    const wt = branch();
    writeFileSync(join(root, T(1)), '**Status:** done\n');
    git(root, 'commit', '-qam', 'finish ticket 1');
    git(root, 'mv', 'docs/plans', 'plans');
    writeFileSync(join(root, '.nakama.conf'), 'plans_dir=plans\n');
    git(root, 'commit', '-qam', 'move plans');
    return { root, wt, write, lanes, moved: 'plans/feat/issues/01-thing.md' };
  }

  for (const writer of ['claim', 'result']) {
    it(`a stale ${writer} cannot requeue a finished ticket after main moves the plans folder`, t => {
      const { wt, write, lanes, moved } = movePlansAfterCompletion(t);
      if (writer === 'claim') write(wt);
      else write(wt, 'dispatch', '--log-result', T(2), 'shipwright', 'DONE shipwright fe02-a: built', '--caller', 'helmsman', '--keep-pane');
      assert.deepEqual(lanes(T(1)), ['done']);
      assert.deepEqual(lanes(moved), []);
    });
  }

  it('a reopened ticket queues only at its new path after main moves the plans folder', t => {
    const { root, wt, write, lanes, moved } = movePlansAfterCompletion(t);
    writeFileSync(join(root, moved), '**Status:** ready-for-agent\n');
    write(wt);
    assert.deepEqual(lanes(moved), ['queued']);
    assert.deepEqual(lanes(T(1)), ['done']);
  });

  it('guard: moving the plans folder keeps a branch-only ticket with the same filename in another feature', t => {
    const { wt, write, lanes } = movePlansAfterCompletion(t);
    const other = 'docs/plans/other/issues/01-thing.md';
    mkdirSync(join(wt, other, '..'), { recursive: true });
    writeFileSync(join(wt, other), '**Status:** ready-for-agent\n');
    write(wt);
    assert.deepEqual(lanes(other), ['queued']);
  });

  it('a claim sees a deliberate reopening in the main checkout despite an earlier done result', t => {
    const { root, branch, write, lanes } = setup(t, 'done');
    const wt = branch();
    writeFileSync(join(root, T(1)), '**Status:** ready-for-agent\n');
    write(wt);
    assert.ok(lanes(T(1)).includes('queued'));
  });

  it('guard: a ticket only in the reporting worktree stays visible', t => {
    const { branch, write, lanes } = setup(t);
    const wt = branch();
    writeFileSync(join(wt, T(3)), '**Status:** ready-for-agent\n');
    write(wt);
    assert.deepEqual(lanes(T(3)), ['queued']);
  });

  it('a claim includes new tickets under the main checkout’s configured plans folder', t => {
    const { root, branch, write, lanes } = setup(t);
    const wt = branch();
    const ticket = 'plans/feat/issues/03-new.md';
    writeFileSync(join(root, '.nakama.conf'), 'plans_dir=plans\n');
    mkdirSync(join(root, ticket, '..'), { recursive: true });
    writeFileSync(join(root, ticket), '**Status:** ready-for-agent\n');
    write(wt);
    assert.deepEqual(lanes(ticket), ['queued']);
  });

  it('guard: a single checkout still queues a ready ticket', t => {
    const { root, write, lanes } = setup(t);
    write(root);
    assert.ok(lanes(T(1)).includes('queued'));
  });

  it('guard: a failed refresh warns and leaves the bound claim on disk', t => {
    const { root, write } = setup(t);
    writeFileSync(join(root, '.nakama.conf'), 'stage=invalid\n');
    assert.match(write(root), /could not refresh the crew snapshot/);
    const claim = JSON.parse(readFileSync(join(root, '.git', CLAIMS_DIR, 'fe02-a.jsonl'), 'utf8'));
    assert.equal(claim.call, 'c2');
    assert.equal(claim.state, 'working');
  });

  it('keeps the last snapshot through failed main lookups and refreshes on retry with older Git', t => {
    const f = setup(t);
    f.wt = f.branch();
    writeFileSync(join(f.root, T(1)), 'Status: done\n');
    assert.equal(f.write(f.root), '');
    const saved = readFileSync(f.snapshotFile, 'utf8');
    const { bin, path } = legacyGit(f.wt);
    writeFileSync(join(bin, 'fail'), '');
    for (let i = 0; i < 2; i++) {
      assert.match(f.writeWithPath(f.wt, path), /could not refresh/);
      assert.equal(readFileSync(f.snapshotFile, 'utf8'), saved);
    }
    const claims = readFileSync(join(f.root, '.git', CLAIMS_DIR, 'fe02-a.jsonl'), 'utf8');
    assert.deepEqual(claims.trim().split('\n').map(line => JSON.parse(line).state), ['working', 'working', 'working']);
    rmSync(join(bin, 'fail'));
    writeFileSync(join(f.wt, T(3)), 'Status: ready-for-agent\n');
    assert.equal(f.writeWithPath(f.wt, path), '');
    assert.deepEqual(f.rows().filter(r => r.ticket === T(1)).map(r => r.lane), ['done']);
    assert.ok(f.rows().some(r => r.ticket === T(3)));
  });

  for (const spelling of ['plain', 'dot', 'nested', 'sibling', 'symlink']) {
    it(`keeps one working row before and after a plans move (${spelling})`, t => {
      const f = setup(t, 'done');
      const wt = f.branch(spelling === 'sibling');
      const log = join(f.root, '.git', 'calls.jsonl');
      const prefix = { plain: '', dot: './', nested: '../', sibling: '../' + basename(f.root) + '/', symlink: '' };
      const logged = prefix[spelling] + T(2);
      if (spelling === 'nested' || spelling === 'sibling') {
        assert.equal(realpathSync(join(wt, logged)), realpathSync(join(f.root, T(2))));
      }
      const original = readFileSync(log, 'utf8').replaceAll(T(2), logged);
      writeFileSync(log, original);
      writeFileSync(join(f.root, T(2)), 'Status: ready-for-agent\n');
      function check(current, cwd = wt) {
        rmSync(f.snapshotFile, { force: true });
        assert.equal(f.write(cwd), '');
        assert.deepEqual(f.rows().filter(r => r.lane !== 'done').map(r =>
          [r.call, r.lane, r.ticket, r.facts.ticket.value]), [['c2', 'working', current, 'ready-for-agent']]);
        assert.deepEqual(f.lanes(T(1)), ['done']);
        assert.equal(readFileSync(log, 'utf8'), original);
        const claims = readFileSync(join(f.root, '.git', CLAIMS_DIR, 'fe02-a.jsonl'), 'utf8');
        assert.equal(JSON.parse(claims.trim().split('\n').at(-1)).state, 'working');
      }
      check(T(2));
      renameSync(join(f.root, 'docs/plans'), join(f.root, 'plans'));
      writeFileSync(join(f.root, '.nakama.conf'), 'plans_dir=plans\n');
      if (spelling === 'symlink') symlinkSync('../plans', join(f.root, 'docs/plans'));
      check('plans/feat/issues/02-thing.md');
      check('plans/feat/issues/02-thing.md');
      if (!logged.startsWith('../')) check('plans/feat/issues/02-thing.md', f.root);
    });
  }

  it('guard: a distinct file left at the default path is not the moved ticket', t => {
    const f = setup(t, 'done');
    const moved = 'plans/feat/issues/02-thing.md';
    mkdirSync(join(f.root, 'plans/feat/issues'), { recursive: true });
    writeFileSync(join(f.root, moved), 'Status: ready-for-agent\n');
    writeFileSync(join(f.root, '.nakama.conf'), 'plans_dir=plans\n');
    assert.equal(f.write(f.root), '');
    assert.deepEqual(f.lanes(T(2)), ['working']);
    assert.deepEqual(f.lanes(moved), ['queued']);
  });

  for (const other of ['archive', 'missing', '../../outside']) {
    it(`guard: a separate ${other} call leaves the matching filename queued`, t => {
      const logged = other + '/feat/issues/02-thing.md';
      const f = setup(t, 'done', logged);
      const wt = f.branch();
      if (other === 'archive') {
        mkdirSync(join(f.root, other, 'feat/issues'), { recursive: true });
        writeFileSync(join(f.root, logged), 'Status: in-progress\n');
      }
      for (const cwd of [f.root, wt]) {
        writeFileSync(join(cwd, T(2)), 'Status: ready-for-agent\n');
        assert.equal(f.write(cwd), '');
        assert.deepEqual(f.lanes(logged), ['working']);
        assert.deepEqual(f.lanes(T(2)), ['queued']);
      }
    });
  }
});

describe('crew-board --json', () => {
  it('prints a snapshot carrying every row, its lane, source, rule, the host stamp and the time made', () => {
    const f = busyFixture();
    try {
      const before = Date.now();
      const r = board(f, ['--json']);
      assert.equal(r.status, 0, r.stderr);
      const snap = JSON.parse(r.stdout);
      assert.equal(snap.host, 'board-test');
      const made = Date.parse(snap.madeAt);
      assert.ok(made >= before - 1000 && made <= Date.now() + 1000, `madeAt ${snap.madeAt}`);
      assert.deepEqual(snap.lanes, LANES);

      const byTicket = (p, kind) => snap.rows.find((row) => row.ticket === p && (!kind || row.kind === kind));
      const expect = [
        [T(1), 'waiting', 'ticket', 'ticket-waits-on-captain'],
        [T(2), 'working', 'herdr', 'herdr-working'],
        [T(3), 'blocked', 'claim', 'claim-blocked'],
        [T(5), 'queued', 'ticket', 'ticket-ready-no-open-call'],
        [T(6), 'done', 'call-log', 'call-closed'],
      ];
      assert.equal(snap.rows.length, expect.length, JSON.stringify(snap.rows.map((x) => [x.ticket, x.lane])));
      for (const [p, lane, source, rule] of expect) {
        const row = byTicket(p);
        assert.ok(row, `no row for ${p}`);
        assert.deepEqual([row.lane, row.source, row.rule], [lane, source, rule], p);
        assert.equal(typeof row.detail, 'string');
      }
      assert.equal(snap.crew.count, 2);
      assert.deepEqual(snap.offLog.map((p) => p.pane), ['w1:p9']);
      assert.deepEqual(snap.herdr, { read: true });

      // The stand-in Herdr was asked for its agent list, and the snapshot was kept in the git common directory.
      assert.ok(readFileSync(f.argsLog, 'utf8').includes('["agent","list"]'));
      assert.deepEqual(JSON.parse(readFileSync(f.snapshotFile, 'utf8')), snap);
    } finally { f.cleanup(); }
  });

  it('writes the snapshot to the common directory when run from a worktree', () => {
    const f = busyFixture();
    try {
      git(f.root, 'commit', '-q', '--allow-empty', '-m', 'base');
      const wt = `${f.root}-wt`;
      git(f.root, 'worktree', 'add', '-q', wt);
      try {
        const r = board(f, ['--json'], { cwd: wt });
        assert.equal(r.status, 0, r.stderr);
        assert.ok(existsSync(f.snapshotFile));
        assert.equal(JSON.parse(r.stdout).crew.count, 2);
      } finally { rmSync(wt, { recursive: true, force: true }); }
    } finally { f.cleanup(); }
  });

  it('falls back to a masked host label, never the real hostname, when none is configured', () => {
    const f = fixture({ conf: null });
    try {
      const snap = JSON.parse(board(f, ['--json']).stdout);
      assert.match(snap.host, /^host-([0-9a-f]{8}|unknown)$/);
    } finally { f.cleanup(); }
  });
});

describe('crew-board: the table', () => {
  it('is the kept snapshot rendered, and the same with the Herdr command removed', () => {
    const f = busyFixture();
    try {
      const r = board(f);
      assert.equal(r.status, 0, r.stderr);
      const kept = JSON.parse(readFileSync(f.snapshotFile, 'utf8'));
      assert.equal(r.stdout, renderTable(kept));

      const again = board(f, ['--last']);
      assert.equal(again.status, 0, again.stderr);
      assert.equal(again.stdout, r.stdout);

      const calls = readFileSync(f.argsLog, 'utf8');
      rmSync(f.bin);
      const noHerdr = board(f, ['--last']);
      assert.equal(noHerdr.status, 0, noHerdr.stderr);
      assert.equal(noHerdr.stdout, r.stdout);
      assert.equal(readFileSync(f.argsLog, 'utf8'), calls, '--last must not ask Herdr');
      assert.equal(JSON.parse(board(f, ['--last', '--json']).stdout).madeAt, kept.madeAt);
    } finally { f.cleanup(); }
  });

  it('names role titles and not the agent names, harness or model', () => {
    const f = busyFixture();
    try {
      const out = board(f).stdout;
      assert.match(out, /\bshipwright\b/);
      assert.match(out, /\bsniper\b/);
      for (const word of ['fe02-a', 'fe03-a', 'stray', 'stub-harness', 'stub-1', 'stub-cli']) assert.ok(!out.includes(word), word);
    } finally { f.cleanup(); }
  });

  it('shows the crew trend against the count kept in the previous snapshot', () => {
    const f = busyFixture();
    try {
      const first = board(f);
      assert.match(first.stdout, /crew 2 · no earlier count/);
      assert.match(board(f).stdout, /crew 2 · flat/);
      // The working call closes: the crew shrinks by one.
      f.appendCalls([buildLine(resultLine(parseLine(callLines({ id: 'c2', ticket: T(2), pane: 'w1:p2', agent: 'fe02-a' })[0]), 'DONE shipwright fe02-a: built'))]);
      const third = board(f, ['--json']);
      const snap = JSON.parse(third.stdout);
      assert.equal(snap.crew.count, 1);
      assert.deepEqual(snap.trend, { previous: 2, direction: 'falling' });
      assert.match(board(f).stdout, /crew 1 · flat/);
    } finally { f.cleanup(); }
  });

  it('renders an empty crew and an empty log', () => {
    const f = fixture();
    try {
      assert.equal(existsSync(join(f.root, '.git', 'calls.jsonl')), false);
      const r = board(f);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /crew 0 · no earlier count/);
      assert.match(r.stdout, /Waiting on you \(0\)/);
      assert.match(r.stdout, /Recent done \(0\)/);
    } finally { f.cleanup(); }
  });

  it('still renders when Herdr cannot be read, and says so', () => {
    const f = fixture({ tickets: { [T(5)]: 'ready-for-agent' } });
    try {
      rmSync(f.bin);
      const r = board(f);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout.split('\n')[0], /Herdr not read/);
      assert.match(r.stdout, /Queued \(1\)/);
    } finally { f.cleanup(); }
  });

  it('--last with no kept snapshot fails with a message naming the fix', () => {
    const f = fixture();
    try {
      const r = board(f, ['--last']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /no snapshot yet.*crew-board/);
    } finally { f.cleanup(); }
  });

  it('refuses an unknown flag', () => {
    const f = fixture();
    try {
      const r = board(f, ['--colour']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /usage: crew-board/);
    } finally { f.cleanup(); }
  });

  it('honours CREW_BOARD_HERDR only inside the OS temp directory', () => {
    const f = fixture();
    try {
      const r = board(f, ['--json'], { herdr: join(parse(tmpdir()).root, 'nakama-no-herdr') });
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /CREW_BOARD_HERDR is honoured only inside the OS temp directory/);
    } finally { f.cleanup(); }
  });
});

describe('crew-board: crew on other machines and in clones (v1 201)', () => {
  const far = callLines({ id: 'far', ticket: T(2), pane: 'w1:p2', agent: 'fe02-a', machine: 'box-a' });
  const tickets = { [T(2)]: 'in-progress' };
  const asked = (f) => readFileSync(f.argsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  it('shows a remote call working by its own machine\'s Herdr, and counts it', () => {
    const f = fixture({ tickets, calls: [far], machines: { 'box-a': [pane('w1:p2', 'fe02-a', 'working')] } });
    try {
      const r = board(f);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /crew 1 /);
      assert.match(r.stdout, /Working \(1\)\n.*working: started by dispatch; claims on box-a not read/);
    } finally { f.cleanup(); }
  });

  it('asks each machine once, and only for open calls that launched', () => {
    const f = fixture({
      tickets,
      calls: [
        far, callLines({ id: 'far2', ticket: T(3), pane: 'w1:p3', agent: 'fe03-a', machine: 'box-a' }),
        callLines({ id: 'shut', ticket: T(4), pane: 'w1:p4', agent: 'fe04-a', machine: 'box-b', result: 'DONE shipwright x: ok' }),
        callLines({ id: 'never', ticket: T(5), pane: 'w1:p5', agent: 'fe05-a', machine: 'box-c' }).slice(0, 1),
      ],
      machines: { 'box-a': [] },
    });
    try {
      board(f);
      assert.deepEqual(asked(f).filter((a) => a[0] === '--machine'), [['--machine', 'box-a', 'agent', 'list']]);
    } finally { f.cleanup(); }
  });

  it('says the state was not read, not lost, when the machine refuses', () => {
    const f = fixture({ tickets, calls: [far] });
    try {
      const r = board(f);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /Herdr state on box-a not read/);
      assert.match(r.stdout, /, 0 lost,/);
    } finally { f.cleanup(); }
  });

  it('stops waiting for a machine that never answers', () => {
    const f = fixture({ tickets, calls: [far], machines: { 'box-a': 'hang' } });
    try {
      const began = Date.now();
      const snap = refreshSnapshot({ root: f.root, commonDir: join(f.root, '.git'), env: { ...process.env, CREW_BOARD_HERDR: f.bin }, machineMs: 1000 });
      assert.ok(Date.now() - began < 10_000);
      assert.match(snap.rows[0].detail, /Herdr state on box-a not read/);
    } finally { f.cleanup(); }
  });

  it('guard: with no remote call it asks no other machine', () => {
    const f = fixture({ tickets, calls: [callLines({ id: 'near', ticket: T(2), pane: 'w1:p2', agent: 'fe02-a', machine: 'local' })], agents: [pane('w1:p2', 'fe02-a', 'working')] });
    try {
      assert.match(board(f).stdout, /crew 1 /);
      assert.deepEqual(asked(f), [['agent', 'list']]);
    } finally { f.cleanup(); }
  });

  it('shows a decision claimed in a local clone under Waiting on you, and keeps its folder out of the snapshot', () => {
    const f = fixture({ tickets, calls: [callLines({ id: 'c2', ticket: T(2), pane: 'w1:p2', agent: 'fe02-a', machine: 'local' })], agents: [pane('w1:p2', 'fe02-a', 'done')],
      claims: { 'fe02-a': [buildClaim({ call: 'c2', agent: 'fe02-a', time: minutesAgo(9), state: 'blocked', blockedOn: 'ticket 09', text: 'older' })] } });
    const clone = `${f.root}-clone`;
    try {
      mkdirSync(clone);
      git(clone, 'init', '-q');
      // A clone since deleted, one on another machine and a broken record are passed over.
      writeFileSync(join(f.root, '.git', 'dispatch-clones.json'), JSON.stringify([
        { id: 'c0', folder: `${clone}-deleted`, machine: null }, { id: 'c1', folder: clone, machine: 'box-a' }, null, { id: 'c9' },
        { id: 'c2', ticket: T(2), folder: clone, machine: null, base: 'main', time: minutesAgo(30) },
      ]));
      const claimed = spawnSync('node', [join(REPO_ROOT, 'kit/scripts/crew-status.mjs'), 'needs-decision', 'which', 'shape?'],
        { cwd: clone, encoding: 'utf8', env: { ...process.env, NAKAMA_CALL_ID: 'c2', NAKAMA_AGENT: 'fe02-a' } });
      assert.equal(claimed.status, 0, claimed.stderr);
      const r = board(f);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /Waiting on you \(1\)\n.*which shape\?/);
      assert.ok(!readFileSync(f.snapshotFile, 'utf8').includes(clone));
    } finally { rmSync(clone, { recursive: true, force: true }); f.cleanup(); }
  });
});

describe('crew-board --live: its flags', () => {
  it('goes with --cost only, and says so', () => {
    const f = fixture();
    try {
      for (const other of ['--json', '--last']) {
        const r = board(f, ['--live', other]);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /--live goes with --cost only/);
      }
      assert.match(board(f, ['--help']).stdout, /--live /);
    } finally { f.cleanup(); }
  });
});

// With no socket, only checkout changes can move a settled board after startup.
describe('crew-board --live: ticket changes', () => {
  async function settled(t, options = {}) {
    const root = makeTempRoot('board-live-');
    const commonDir = join(root, '.git');
    mkdirSync(commonDir);
    if (options.conf) writeFileSync(join(root, '.nakama.conf'), options.conf);
    if (!options.conf || options.seed) {
      const file = join(root, options.seed ?? T(1));
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, '**Status:** ready-for-agent\n');
    }
    const snapshotFile = join(commonDir, SNAPSHOT);
    if (options.saved) {
      const calls = callLines({ id: 'c9', ticket: T(9), pane: 'w1:p9', agent: 'fe09-a' });
      writeFileSync(join(commonDir, 'calls.jsonl'), calls.join('\n') + '\n');
      const herdr = { agents: [pane('w1:p9', 'fe09-a', 'working')], machines: {} };
      refreshSnapshot({ root, commonDir, herdr });
    }
    let checkout = root;
    if (options.linked) {
      git(root, 'init', '-q');
      git(root, 'add', '.');
      git(root, 'commit', '-qm', 'base');
      checkout = join(root, 'older');
      git(root, 'worktree', 'add', '-q', '--detach', checkout);
    }
    const frames = [];
    const live = runLive({
      root: checkout, commonDir, env: { PATH: process.env.PATH, CREW_BOARD_HERDR_SOCKET: join(root, 'absent.sock') },
      now: options.now,
      output: { write: frame => frames.push(frame) },
    });
    t.after(() => live.close());
    const expect = pattern => t.waitFor(() => assert.match(frames.at(-1) ?? '', pattern), { timeout: 2000 });
    await expect(/Herdr subscription dropped/);
    const atDrop = frames.length;
    await delay(200); // Let folder watches start on macOS.
    assert.match(frames.at(-1), /Waiting on you \(0\)/);
    return { root, frames, expect, snapshotFile, atDrop, close: live.close };
  }

  const waiting = '**Status:** needs-info\n';
  for (const [action, file, replace] of [
    ['editing a ticket in place', T(1)],
    ['replacing a ticket', T(1), true],
    ['adding a ticket', T(2)],
    ['adding a feature with its first ticket', 'docs/plans/new/issues/03-thing.md'],
  ]) {
    for (const saved of [false, true]) {
      it(action + ' shows the waiting row' + (saved ? ' with a saved snapshot' : ''), async t => {
        const { root, expect, frames, snapshotFile } = await settled(t, { saved });
        const before = saved && readFileSync(snapshotFile, 'utf8');
        assert.match(frames.at(-1), /Queued \(1\)/);
        const target = join(root, file);
        mkdirSync(join(target, '..'), { recursive: true });
        if (replace) {
          writeFileSync(join(root, 'replacement'), waiting);
          renameSync(join(root, 'replacement'), target);
        } else writeFileSync(target, waiting);
        await expect(/Waiting on you \(1\)\n[^\n]*-thing/);
        if (saved) {
          assert.match(frames.at(-1), /feat\/09-thing +working · herdr/);
          assert.equal(readFileSync(snapshotFile, 'utf8'), before);
        }
      });
    }
  }

  it('shows the first ticket when the configured plans folder appears', async t => {
    const { root, expect } = await settled(t, { conf: 'plans_dir=custom/plans\n' });
    const dir = join(root, 'custom/plans/new/issues');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '01-first.md'), waiting);
    await expect(/Waiting on you \(1\)\n[^\n]*new\/01-first/);
  });

  it('follows main ticket edits from a linked worktree', async t => {
    const { root, expect } = await settled(t, { linked: true });
    writeFileSync(join(root, T(1)), waiting);
    await expect(/Waiting on you \(1\)\n[^\n]*01-thing/);
  });

  for (const folder of ['docs/plans', 'docs/plans/feat/issues']) {
    it('follows later edits after replacing ' + folder, async t => {
      const { root, expect } = await settled(t);
      renameSync(join(root, folder), join(root, 'old'));
      mkdirSync(join(root, T(1), '..'), { recursive: true });
      writeFileSync(join(root, T(1)), '**Status:** ready-for-agent\n');
      await delay(300);
      writeFileSync(join(root, T(1)), waiting);
      await expect(/Waiting on you \(1\)\n[^\n]*01-thing/);
    });
  }

  it('retains a waiting ticket when an unrelated call arrives offline', async t => {
    const { root, expect, frames, snapshotFile } = await settled(t, { saved: true });
    const before = readFileSync(snapshotFile, 'utf8');
    writeFileSync(join(root, T(1)), waiting);
    await expect(/Waiting on you \(1\)/);
    const count = frames.length;
    const lines = callLines({ id: 'c8', ticket: T(8), pane: 'w1:p8', agent: 'fe08-a' });
    appendFileSync(join(root, '.git/calls.jsonl'), lines.join('\n') + '\n');
    await t.waitFor(() => assert.ok(frames.length > count));
    assert.match(frames.at(-1), /Waiting on you \(1\)\n[^\n]*01-thing/);
    assert.match(frames.at(-1), /feat\/08-thing/);
    assert.match(frames.at(-1), /feat\/09-thing +working · herdr/);
    assert.equal(readFileSync(snapshotFile, 'utf8'), before);
  });

  // Deliver events synchronously so the mkdir scan finishes before the write.
  // On macOS only watches already active at mkdir can be relied on immediately.
  function manualEvents(t, platform, failAt) {
    if (platform) {
      const original = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: platform });
      t.after(() => Object.defineProperty(process, 'platform', original));
    }
    const watches = new Set();
    t.mock.method(fs, 'watch', (dir, ...args) => {
      if (watches.size === failAt) throw new Error('watch failed');
      const { dev, ino } = statSync(dir);
      const watch = { dir: realpathSync(dir), dev, ino, recursive: args[0]?.recursive, notify: args.at(-1) };
      watches.add(watch);
      return { close: () => watches.delete(watch) };
    });
    return {
      active: () => new Set(watches),
      send(file, active = watches) {
        for (const watch of [...watches]) {
          const current = statSync(watch.dir, { throwIfNoEntry: false });
          if (!active.has(watch) || current?.dev !== watch.dev || current.ino !== watch.ino) continue;
          if (watch.dir === file) { watch.notify('rename', null); continue; }
          if (!file.startsWith(watch.dir + sep)) continue;
          const name = file.slice(watch.dir.length + 1);
          if (watch.recursive || !name.includes(sep)) watch.notify('rename', name);
        }
      },
    };
  }

  const showsTicket = frames => assert.match(frames.at(-1), /Waiting on you \(1\)\n[^\n]*feat\/01-thing/);

  for (const [plans, ancestor] of [
    ['docs/plans', 'docs'],
    ['docs/deeper/plans', 'docs'],
    ['docs/deeper/plans', 'docs/deeper'],
  ]) {
    it('linux follows ' + plans + ' after replacing ' + ancestor, async t => {
      const events = manualEvents(t, 'linux');
      const seed = join(plans, 'feat/issues/01-thing.md');
      const { root, frames } = await settled(t, { conf: 'plans_dir=' + plans + '\n', seed });
      const target = join(root, seed);
      const folder = join(root, ancestor);
      renameSync(folder, join(root, 'old'));
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, '**Status:** ready-for-agent\n');
      events.send(folder);
      assert.match(frames.at(-1), /Queued \(1\)/);
      writeFileSync(target, waiting);
      events.send(target);
      await t.waitFor(() => showsTicket(frames), { timeout: 800 });
    });
  }

  for (const platform of ['darwin', 'linux']) {
    for (const [plans, reload] of [['docs/plans/'], ['./docs//plans/', true], ['./docs//plans']]) {
      it(platform + ' recognizes ' + plans + (reload ? ' after config replacement' : ' at startup'), async t => {
        const events = manualEvents(t, platform);
        const conf = 'plans_dir=' + plans + '\n';
        const { root, frames } = await settled(t, { conf: reload ? undefined : conf, seed: T(1) });
        if (reload) {
          const config = join(root, '.nakama.conf');
          writeFileSync(config + '.new', conf);
          renameSync(config + '.new', config);
          events.send(config);
        }
        if (platform === 'darwin') {
          writeFileSync(join(root, T(1)), waiting);
          events.send(join(root, T(1)));
          await t.waitFor(() => showsTicket(frames), { timeout: 800 });
        } else {
          const feature = join(root, 'docs/plans/new');
          mkdirSync(join(feature, 'issues'), { recursive: true });
          writeFileSync(join(feature, 'issues/03-thing.md'), waiting);
          events.send(feature);
          await t.waitFor(() => assert.match(frames.at(-1), /Waiting on you \(1\)\n[^\n]*new\/03-thing/), { timeout: 800 });
        }
      });
    }

    it(platform + ' follows main moving plans to a sibling with a trailing slash', async t => {
      const events = manualEvents(t, platform);
      const { root, frames } = await settled(t, { linked: true });
      const config = join(root, '.nakama.conf');
      writeFileSync(config, 'plans_dir=docs/next/\n');
      events.send(config);
      const next = join(root, 'docs/next');
      renameSync(join(root, 'docs/plans'), next);
      events.send(next);
      const target = join(next, 'feat/issues/01-thing.md');
      writeFileSync(target, waiting);
      events.send(target);
      await t.waitFor(() => showsTicket(frames), { timeout: 800 });
    });

    it(platform + ' covers missing ancestors and unnamed events and ignores sibling prefixes', async t => {
      const events = manualEvents(t, platform);
      const { root, frames, close } = await settled(t, { conf: 'plans_dir=docs/next\n' });
      let dir = root;
      for (const part of ['docs', 'next', 'feat', 'issues']) {
        dir = join(dir, part);
        mkdirSync(dir);
        events.send(dir);
      }
      const count = frames.length;
      events.send(join(root, 'docs/next-old/feat/issues/01-thing.md'));
      events.send(join(root, 'docs/next-old'));
      assert.equal(frames.length, count);
      const target = join(dir, '01-thing.md');
      writeFileSync(target, waiting);
      events.send(target);
      showsTicket(frames);
      rmSync(target);
      events.send(root);
      assert.match(frames.at(-1), /Waiting on you \(0\)/);
      close();
      assert.equal(events.active().size, 0);
    });

    it(platform + ' distinguishes removing a feature from deleting unrelated notes', async t => {
      const events = manualEvents(t, platform);
      const { root, frames } = await settled(t);
      const notes = join(root, 'docs/plans/notes.md');
      writeFileSync(notes, 'notes');
      const count = frames.length;
      rmSync(notes);
      events.send(notes);
      assert.equal(frames.length, count);
      const feature = join(root, 'docs/plans/feat');
      renameSync(feature, join(root, 'archive'));
      events.send(feature);
      assert.match(frames.at(-1), /Queued \(0\)/);
    });

    it(platform + ' closes earlier handles when watch startup fails', async t => {
      const events = manualEvents(t, platform, 1);
      await assert.rejects(settled(t), /watch failed/);
      assert.equal(events.active().size, 0);
    });
  }

  it('darwin handles a deep ticket event without a mkdir notification', async t => {
    const events = manualEvents(t, 'darwin');
    const { root, frames } = await settled(t, { conf: 'plans_dir=docs/plans/\n' });
    const ticket = join(root, T(1));
    mkdirSync(join(ticket, '..'), { recursive: true });
    writeFileSync(ticket, waiting);
    events.send(ticket);
    showsTicket(frames);
  });

  for (const [label, ms, move, deliver] of [
    ['while a new folder watch starts', 0],
    ['after the initial folder scan', 225],
    ['after changing plans_dir', 225, true],
    ['with all watches active (guard)', 225, false, true],
  ]) {
    it('finds a first ticket written ' + label, async t => {
      const events = manualEvents(t);
      const { root, frames } = await settled(t);
      const active = events.active();
      const feature = join(root, move ? 'moved' : 'docs/plans', 'late');
      const dir = join(feature, 'issues');
      mkdirSync(dir, { recursive: true });
      const config = join(root, '.nakama.conf');
      if (move) writeFileSync(config, 'plans_dir=moved\n');
      const count = frames.length;
      events.send(move ? config : feature);
      await t.waitFor(() => assert.ok(frames.length > count));
      assert.match(frames.at(-1), /Waiting on you \(0\)/);
      await delay(ms);
      const file = join(dir, '01-late.md');
      writeFileSync(file, waiting);
      events.send(file, deliver || process.platform !== 'darwin' ? undefined : active);
      await t.waitFor(() => assert.match(frames.at(-1), /Waiting on you \(1\)\n[^\n]*late\/01-late/), { timeout: 800 });
    });
  }

  it('preserves saved observation age at drop, ticket edit and log append', async t => {
    const events = manualEvents(t);
    const { root, frames, snapshotFile, atDrop } = await settled(t, {
      saved: true, now: () => minutesAgo(-120),
    });
    const before = readFileSync(snapshotFile, 'utf8');
    const age = /last state 2h 0m old/;
    assert.match(frames[atDrop - 1], age);
    writeFileSync(join(root, T(1)), waiting);
    events.send(join(root, T(1)));
    assert.match(frames.at(-1), age);
    assert.match(frames.at(-1), /Waiting on you \(1\)\n[^\n]*01-thing/);
    const log = join(root, '.git/calls.jsonl');
    const lines = callLines({ id: 'c8', ticket: T(8), pane: 'w1:p8', agent: 'fe08-a' });
    appendFileSync(log, lines.join('\n') + '\n');
    events.send(log);
    assert.match(frames.at(-1), age);
    assert.match(frames.at(-1), /Waiting on you \(1\)\n[^\n]*01-thing/);
    assert.match(frames.at(-1), /feat\/08-thing/);
    assert.match(frames.at(-1), /feat\/09-thing +working · herdr/);
    assert.equal(readFileSync(snapshotFile, 'utf8'), before);
  });

  it('draws no extra startup frame after the drop', async t => {
    manualEvents(t);
    const { frames, atDrop } = await settled(t, { saved: true });
    assert.equal(frames.length, atDrop);
  });

  it('ignores unrelated plans files', async t => {
    const events = manualEvents(t);
    const { root, frames } = await settled(t);
    const count = frames.length;
    const file = join(root, 'docs/plans/README.md');
    writeFileSync(file, 'notes');
    events.send(file);
    assert.equal(frames.length, count);
  });

  for (const linked of [false, true]) {
    it('follows a moved plans_dir' + (linked ? ' on main from a linked checkout' : ''), async t => {
      const { root, expect } = await settled(t, { linked });
      renameSync(join(root, 'docs/plans'), join(root, 'moved'));
      await delay(300);
      writeFileSync(join(root, '.nakama.conf'), 'plans_dir=moved\n');
      await delay(400);
      writeFileSync(join(root, 'moved/feat/issues/01-thing.md'), waiting);
      await expect(/Waiting on you \(1\)\n[^\n]*01-thing/);
    });
  }

  it('guard: a settled board draws no new frame while idle', async t => {
    const { frames, snapshotFile } = await settled(t, { saved: true });
    const before = statSync(snapshotFile).mtimeMs;
    const count = frames.length;
    await delay(800);
    assert.equal(frames.length, count);
    assert.equal(statSync(snapshotFile).mtimeMs, before);
  });
});

describe('crew-board install', () => {
  it('a scratch install lands the commands, and the landed board runs', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      for (const f of ['scripts/crew-board.mjs', 'scripts/crew-render.mjs', 'scripts/herdr-events.mjs', 'scripts/reconcile.mjs', 'scripts/host-label.mjs', 'scripts/plan-check.mjs']) {
        assert.ok(existsSync(join(repo.dir, f)), f);
      }
      // A missing stand-in: the landed board must render with no Herdr, whatever this machine has on its PATH.
      const r = board({ root: repo.dir }, [], { herdr: join(tmpdir(), 'nakama-no-herdr-here'), script: join(repo.dir, 'scripts/crew-board.mjs') });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /^crew board · /);
      assert.ok(existsSync(join(repo.dir, '.git', SNAPSHOT)));
    } finally { repo.cleanup(); }
  });
});
