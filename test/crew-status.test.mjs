import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, mkdirSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  STATES, CLAIMS_DIR, parseStatusArgs, buildClaim, parseClaim, parseClaims, claimFileName, claimsForCall, latestClaim, isUnbound,
} from '../kit/scripts/claims.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

const SCRIPT = join(REPO_ROOT, 'kit/scripts/crew-status.mjs');
const TIME = '2026-12-19T09:00:00.000Z';

// Runs the real script in a directory, with only the claim environment the test names.
function run(cwd, args, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NAKAMA_') && !k.startsWith('GIT_')));
  return spawnSync('node', [SCRIPT, ...args], { cwd, encoding: 'utf8', env: { ...env, CREW_BOARD_HERDR: join(cwd, 'absent-herdr'), ...extra } });
}

function claimsIn(dir) {
  const folder = join(dir, '.git', CLAIMS_DIR);
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

describe('claims (pure)', () => {
  it('has the five states and no others', () => {
    assert.deepEqual(STATES, ['working', 'needs-decision', 'blocked', 'done', 'failed']);
  });

  it('each of the five states builds a line and parses back', () => {
    for (const state of STATES) {
      const blockedOn = state === 'blocked' ? 'ticket 06' : null;
      const parsed = parseStatusArgs(state === 'blocked' ? [state, 'blocked-on=ticket 06', 'waiting', 'on', 'it'] : [state, 'one', 'line']);
      assert.equal(parsed.error, undefined, state);
      const line = buildClaim({ ...parsed.claim, call: 'ab12', agent: 'franky-1', time: TIME });
      assert.equal(line.includes('\n'), false);
      assert.deepEqual(parseClaim(line), {
        call: 'ab12', agent: 'franky-1', time: TIME, state, blockedOn, text: state === 'blocked' ? 'waiting on it' : 'one line',
      });
    }
  });

  it('refuses an unknown state with a message naming the fix', () => {
    for (const bad of ['paused', 'resolved', 'Working', '']) {
      const r = parseStatusArgs([bad, 'text']);
      assert.equal(r.claim, undefined);
      assert.match(r.error, /unknown state/);
      assert.match(r.error, /working, needs-decision, blocked, done, failed/);
    }
    assert.match(parseStatusArgs([]).error, /needs a state/);
  });

  it('refuses a blocked with no target with a message naming the fix', () => {
    for (const args of [['blocked', 'stuck'], ['blocked'], ['blocked', 'blocked-on=', 'stuck'], ['blocked', 'blocked-on=  ', 'stuck']]) {
      const r = parseStatusArgs(args);
      assert.equal(r.claim, undefined);
      assert.match(r.error, /blocked needs a target/);
      assert.match(r.error, /blocked-on=<ticket\|role\|thing>/);
    }
  });

  it('refuses a blocked-on with any other state, and text that is not one line', () => {
    assert.match(parseStatusArgs(['working', 'blocked-on=06', 'x']).error, /only with blocked/);
    assert.match(parseStatusArgs(['done', 'two\nlines']).error, /one line/);
    assert.match(parseStatusArgs(['blocked', 'blocked-on=a\nb', 'x']).error, /one line/);
  });

  it('reads blocked-on only as the first word after the state, and allows no text', () => {
    const r = parseStatusArgs(['working', 'next:', 'blocked-on=x', 'is', 'a', 'flag']);
    assert.deepEqual(r.claim, { state: 'working', blockedOn: null, text: 'next: blocked-on=x is a flag' });
    assert.deepEqual(parseStatusArgs(['done']).claim, { state: 'done', blockedOn: null, text: '' });
  });

  it('builds an unbound line when there is no call id', () => {
    const line = buildClaim({ state: 'working', text: 'x', time: TIME, call: undefined, agent: undefined });
    const claim = parseClaim(line);
    assert.equal(claim.call, null);
    assert.equal(claim.agent, null);
    assert.equal(isUnbound(claim), true);
    assert.equal(isUnbound(parseClaim(buildClaim({ state: 'working', text: 'x', time: TIME, call: 'ab12', agent: 'a' }))), false);
    // An empty variable is no call id either.
    assert.equal(parseClaim(buildClaim({ state: 'done', text: '', time: TIME, call: '', agent: '' })).call, null);
  });

  it('buildClaim throws on a claim the format refuses', () => {
    assert.throws(() => buildClaim({ state: 'paused', text: 'x', time: TIME }), /unknown state/);
    assert.throws(() => buildClaim({ state: 'blocked', text: 'x', time: TIME }), /blocked needs a target/);
  });

  it('does not parse lines that are not claims', () => {
    const good = { call: 'a', agent: 'b', time: TIME, state: 'working', blockedOn: null, text: 'x' };
    assert.deepEqual(parseClaim(JSON.stringify(good)), good);
    assert.equal(parseClaim('not json'), null);
    assert.equal(parseClaim('[1]'), null);
    assert.equal(parseClaim('{}'), null);
    assert.equal(parseClaim(JSON.stringify({ ...good, state: 'paused' })), null);
    assert.equal(parseClaim(JSON.stringify({ ...good, state: 'blocked' })), null);
    assert.equal(parseClaim(JSON.stringify({ ...good, call: 5 })), null);
    assert.equal(parseClaim(JSON.stringify({ ...good, time: '' })), null);
    assert.equal(parseClaim(JSON.stringify({ ...good, text: 5 })), null);
  });

  it('parses a whole file, skips broken lines, and binds by call id', () => {
    const mk = (call, state, text) => buildClaim({ call, agent: 'a', time: TIME, state, text });
    const entries = parseClaims(`${mk('one', 'working', 'old')}\nbroken\n\n${mk('two', 'working', 'new')}\n${mk(null, 'done', 'loose')}\n${mk('two', 'done', 'newest')}\n`);
    assert.equal(entries.length, 4);
    assert.deepEqual(claimsForCall(entries, 'two').map((c) => c.text), ['new', 'newest']);
    assert.equal(latestClaim(entries, 'two').text, 'newest');
    assert.equal(latestClaim(entries, 'one').text, 'old');
    assert.equal(latestClaim(entries, 'three'), null);
    // No call id never matches the unbound lines: unbound is not a call.
    assert.deepEqual(claimsForCall(entries, null), []);
    assert.deepEqual(parseClaims(null), []);
  });

  it('names one file per agent, safe as a file name', () => {
    assert.equal(claimFileName('cv03-franky-3'), 'cv03-franky-3.jsonl');
    assert.equal(claimFileName('../../etc/passwd'), '__.._etc_passwd.jsonl');
    assert.equal(claimFileName('..'), '_.jsonl');
    assert.equal(claimFileName('a b/c'), 'a_b_c.jsonl');
    assert.equal(claimFileName(null), '_unbound.jsonl');
    assert.equal(claimFileName(''), '_unbound.jsonl');
    for (const n of ['../x', '..', '.', '/abs', 'a/b']) assert.doesNotMatch(claimFileName(n), /^\.|\//);
  });
});

describe('crew-status (the script, in a scratch repo)', () => {
  for (const blocked of [false, true]) {
    it(`SQLite loading leaves ${blocked ? 'one warning on lock failure' : 'a successful claim silent'}`, () => {
      const repo = createScratchRepo();
      try {
        // Newer Node releases no longer emit the Node 22 SQLite warning.
        const preload = join(repo.dir, 'sqlite-warning.mjs');
        writeFileSync(preload, `
          const load = process.getBuiltinModule;
          process.getBuiltinModule = function (name) {
            if (name === 'node:sqlite') process.emitWarning('SQLite is an experimental feature', 'ExperimentalWarning');
            return load(name);
          };
        `);
        if (blocked) mkdirSync(join(repo.dir, '.git/crew-snapshot.lock'));
        const r = run(repo.dir, ['working'], { NODE_OPTIONS: '--import=' + pathToFileURL(preload).href });
        assert.equal(r.status, 0, r.stderr);
        if (blocked) assert.match(r.stderr.trim(), /^crew-status: warning: .*snapshot.*$/);
        else assert.equal(r.stderr, '');
      } finally { repo.cleanup(); }
    });
  }

  it('keeps the claim and warns once when the snapshot cannot be replaced', () => {
    const repo = createScratchRepo();
    try {
      mkdirSync(join(repo.dir, '.git', 'crew-snapshot.json'));
      const time = new Date().toISOString();
      writeFileSync(join(repo.dir, '.git/calls.jsonl'), JSON.stringify({
        id: 'a', time, caller: 'captain', callee: 'shipwright', ticket: '27', depth: 0, turns: null, result: null, started: time,
      }) + '\n');
      const r = run(repo.dir, ['needs-decision', 'which design?'], { NAKAMA_AGENT: 'builder', NAKAMA_CALL_ID: 'a' });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr.trim(), /^crew-status: warning: .*snapshot.*$/);
      assert.deepEqual(claimsIn(repo.dir), ['builder.jsonl']);
      rmdirSync(join(repo.dir, '.git/crew-snapshot.json'));
      const rebuilt = execFileSync('node', [join(REPO_ROOT, 'kit/scripts/crew-board.mjs'), '--json'], {
        cwd: repo.dir, env: { ...process.env, CREW_BOARD_HERDR: join(repo.dir, 'absent-herdr') },
      });
      assert.match(JSON.parse(rebuilt).rows[0].detail, /which design/);
    } finally { repo.cleanup(); }
  });

  it('stamps the call id and agent name from the environment', () => {
    const repo = createScratchRepo();
    try {
      const r = run(repo.dir, ['working', 'building', 'the', 'parser'], { NAKAMA_CALL_ID: 'ab12cd34', NAKAMA_AGENT: 'franky-1' });
      assert.equal(r.status, 0, r.stderr);
      const [claim] = parseClaims(readFileSync(join(repo.dir, '.git', CLAIMS_DIR, 'franky-1.jsonl'), 'utf8'));
      assert.equal(claim.call, 'ab12cd34');
      assert.equal(claim.agent, 'franky-1');
      assert.equal(claim.state, 'working');
      assert.equal(claim.text, 'building the parser');
      assert.equal(claim.blockedOn, null);
      assert.equal(new Date(claim.time).toISOString(), claim.time);
    } finally { repo.cleanup(); }
  });

  it('writes an unbound line when the environment has no call id', () => {
    const repo = createScratchRepo();
    try {
      const named = run(repo.dir, ['done', 'shipped'], { NAKAMA_AGENT: 'usopp-1' });
      assert.equal(named.status, 0, named.stderr);
      assert.match(named.stdout, /unbound/);
      const [a] = parseClaims(readFileSync(join(repo.dir, '.git', CLAIMS_DIR, 'usopp-1.jsonl'), 'utf8'));
      assert.equal(a.call, null);
      assert.equal(a.agent, 'usopp-1');
      const bare = run(repo.dir, ['done', 'shipped']);
      assert.equal(bare.status, 0, bare.stderr);
      const [b] = parseClaims(readFileSync(join(repo.dir, '.git', CLAIMS_DIR, '_unbound.jsonl'), 'utf8'));
      assert.equal(b.call, null);
      assert.equal(b.agent, null);
    } finally { repo.cleanup(); }
  });

  it('two agents write two files and one agent\'s lines append', () => {
    const repo = createScratchRepo();
    try {
      const franky = { NAKAMA_CALL_ID: 'aaaa', NAKAMA_AGENT: 'franky-1' };
      const zoro = { NAKAMA_CALL_ID: 'bbbb', NAKAMA_AGENT: 'zoro-1' };
      assert.equal(run(repo.dir, ['working', 'first'], franky).status, 0);
      assert.equal(run(repo.dir, ['working', 'reviewing'], zoro).status, 0);
      assert.equal(run(repo.dir, ['blocked', 'blocked-on=ticket 06', 'second'], franky).status, 0);
      assert.equal(run(repo.dir, ['done', 'third'], franky).status, 0);
      assert.deepEqual(claimsIn(repo.dir), ['franky-1.jsonl', 'zoro-1.jsonl']);
      const mine = parseClaims(readFileSync(join(repo.dir, '.git', CLAIMS_DIR, 'franky-1.jsonl'), 'utf8'));
      assert.deepEqual(mine.map((c) => c.text), ['first', 'second', 'third']);
      assert.deepEqual(mine.map((c) => c.state), ['working', 'blocked', 'done']);
      assert.equal(mine[1].blockedOn, 'ticket 06');
      const theirs = parseClaims(readFileSync(join(repo.dir, '.git', CLAIMS_DIR, 'zoro-1.jsonl'), 'utf8'));
      assert.deepEqual(theirs.map((c) => c.text), ['reviewing']);
      assert.equal(readFileSync(join(repo.dir, '.git', CLAIMS_DIR, 'franky-1.jsonl'), 'utf8').endsWith('\n'), true);
    } finally { repo.cleanup(); }
  });

  it('v1 197: a claim written after a half line is read back, and the half line stays', () => {
    const repo = createScratchRepo();
    try {
      const file = join(repo.dir, '.git', CLAIMS_DIR, 'franky-1.jsonl');
      const half = buildClaim({ call: 'aaaa', agent: 'franky-1', time: TIME, state: 'working', text: 'cut off' }).slice(0, 40);
      mkdirSync(join(repo.dir, '.git', CLAIMS_DIR), { recursive: true });
      writeFileSync(file, half);
      const who = { NAKAMA_CALL_ID: 'aaaa', NAKAMA_AGENT: 'franky-1' };
      const r = run(repo.dir, ['done', 'after the half line'], who);
      assert.equal(r.status, 0, r.stderr);
      const text = readFileSync(file, 'utf8');
      assert.deepEqual(parseClaims(text).map((c) => c.text), ['after the half line']);
      assert.ok(text.startsWith(`${half}\n`), text);
    } finally { repo.cleanup(); }
  });

  it('v1 197: a claim that cannot be read back is not called claimed', () => {
    const repo = createScratchRepo();
    try {
      mkdirSync(join(repo.dir, '.git', CLAIMS_DIR), { recursive: true });
      symlinkSync('/dev/null', join(repo.dir, '.git', CLAIMS_DIR, 'franky-1.jsonl'));
      const r = run(repo.dir, ['done', 'lost'], { NAKAMA_CALL_ID: 'aaaa', NAKAMA_AGENT: 'franky-1' });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /could not write the claim .*cannot be read back/);
      assert.doesNotMatch(r.stdout, /claimed/);
    } finally { repo.cleanup(); }
  });

  it('v1 197: a claim file that ends in a newline gets no empty line (guard)', () => {
    const repo = createScratchRepo();
    try {
      const who = { NAKAMA_CALL_ID: 'aaaa', NAKAMA_AGENT: 'franky-1' };
      for (const text of ['one', 'two']) assert.equal(run(repo.dir, ['working', text], who).status, 0);
      const lines = readFileSync(join(repo.dir, '.git', CLAIMS_DIR, 'franky-1.jsonl'), 'utf8').split('\n');
      assert.equal(lines.length, 3);
      assert.deepEqual(lines.map((l) => l === ''), [false, false, true]);
    } finally { repo.cleanup(); }
  });

  it('a worktree writes to the same folder, in the git common directory', () => {
    const repo = createScratchRepo();
    const tree = createScratchRepo({ git: false });
    try {
      const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo.dir, stdio: 'pipe' });
      git('commit', '-q', '--allow-empty', '-m', 'first');
      git('worktree', 'add', '-q', join(tree.dir, 'wt'));
      mkdirSync(join(tree.dir, 'wt', 'deep'));
      const r = run(join(tree.dir, 'wt', 'deep'), ['working', 'from a worktree'], { NAKAMA_CALL_ID: 'cccc', NAKAMA_AGENT: 'franky-2' });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(claimsIn(repo.dir), ['franky-2.jsonl']);
    } finally { repo.cleanup(); tree.cleanup(); }
  });

  it('refuses a bad claim, names the fix and writes nothing', () => {
    const repo = createScratchRepo();
    try {
      const who = { NAKAMA_CALL_ID: 'aaaa', NAKAMA_AGENT: 'franky-1' };
      const unknown = run(repo.dir, ['paused', 'x'], who);
      assert.equal(unknown.status, 1);
      assert.match(unknown.stderr, /crew-status: unknown state "paused"/);
      assert.match(unknown.stderr, /working, needs-decision, blocked, done, failed/);
      const blocked = run(repo.dir, ['blocked', 'stuck'], who);
      assert.equal(blocked.status, 1);
      assert.match(blocked.stderr, /blocked-on=<ticket\|role\|thing>/);
      assert.equal(run(repo.dir, [], who).status, 1);
      assert.deepEqual(claimsIn(repo.dir), []);
    } finally { repo.cleanup(); }
  });

  it('fails cleanly outside a git repository', () => {
    const dir = createScratchRepo({ git: false });
    try {
      const r = run(dir.dir, ['working', 'x'], { GIT_CEILING_DIRECTORIES: join(dir.dir, '..') });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /crew-status: not inside a git repository/);
    } finally { dir.cleanup(); }
  });
});

describe('crew-status install', () => {
  it('a scratch install lands the script and its module, and the landed script runs', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(existsSync(join(repo.dir, 'scripts/crew-status.mjs')));
      assert.ok(existsSync(join(repo.dir, 'scripts/claims.mjs')));
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NAKAMA_') && !k.startsWith('GIT_')));
      const r = spawnSync('node', [join(repo.dir, 'scripts/crew-status.mjs'), 'needs-decision', 'which', 'colour?'], {
        cwd: repo.dir, encoding: 'utf8', env: { ...env, NAKAMA_CALL_ID: 'dddd', NAKAMA_AGENT: 'franky-9' },
      });
      assert.equal(r.status, 0, r.stderr);
      const [claim] = parseClaims(readFileSync(join(repo.dir, '.git', CLAIMS_DIR, 'franky-9.jsonl'), 'utf8'));
      assert.equal(claim.state, 'needs-decision');
      assert.equal(claim.call, 'dddd');
    } finally { repo.cleanup(); }
  });
});
