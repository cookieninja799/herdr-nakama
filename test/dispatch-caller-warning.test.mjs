// Clears GIT_* for the whole process, so the fixture's git cannot reach the caller's repo.
import './helpers/scratch-repo.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const DISPATCH = join(REPO_ROOT, 'kit', 'scripts', 'dispatch.mjs');
const TICKET = 'docs/plans/billing/issues/07-x.md';

const openLine = (callee, depth = 0, id = 'c1') => JSON.stringify({ id, time: '2026-01-01T00:00:00.000Z', caller: 'captain', callee, ticket: 'other', depth, turns: null, result: null });

// A repo with one staffing row per role, a stub Herdr, and `log` as its call log.
function fixture(log = [openLine('helmsman')]) {
  const root = makeTempRoot('nakama-caller-');
  spawnSync('git', ['init', '-q'], { cwd: root });
  const row = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
  const staffing = {
    roles: Object.fromEntries(['navigator', 'helmsman', 'shipwright', 'sniper', 'musician', 'doctor', 'cook', 'archaeologist'].map((r) => [r, [row]])
      .concat([['swordsman', [{ ...row, provider: 'otherco', reviews: ['stubco'] }]]])),
    calls: { navigator: ['helmsman'], helmsman: ['sniper'], shipwright: ['sniper'] },
  };
  const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco', 'otherco'] };
  for (const dir of ['docs/agents/adapters/stub-harness', 'docs/agents/roles', 'docs/plans/billing/issues']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, TICKET), '# 07\n');
  const calls = join(root, '.git', 'calls.jsonl');
  if (log !== null) writeFileSync(calls, log.map((l) => `${l}\n`).join(''));
  const bin = join(root, '..', 'herdr.mjs');
  writeFileSync(bin, `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === 'tab' && a[1] === 'create') console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));
else if (a[0] === 'agent' && a[1] === 'get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, bin, calls };
}

// This process may itself run in a crew pane, so every name is cleared and set here.
const CREW = { NAKAMA_CALL_ID: 'c1', NAKAMA_AGENT: 'bi07-jinbe', HERDR_PANE_ID: 'w1:p1' };
function run(f, argv, extra = CREW) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|HERDR_|NAKAMA_|DISPATCH_)/.test(k)));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_TRUST_WAIT_MS: '100', ...extra },
  });
}
const start = (f, flags = [], extra = CREW) => run(f, ['sniper', TICKET, '--workspace', 'w1', ...flags], extra);
const warnings = (r) => r.stderr.split('\n').filter((l) => l.includes('--caller'));
const silent = (r) => {
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(warnings(r), []);
};
const lines = (f) => readFileSync(f.calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

describe('dispatch warns when a crew pane starts someone without --caller', () => {
  it('prints one stderr line that names the flag and gives the part to paste', () => {
    const r = start(fixture());
    assert.equal(r.status, 0, r.stderr);
    assert.equal(warnings(r).length, 1, r.stderr);
    assert.match(warnings(r)[0], /^dispatch: warning: no --caller.*Add: --caller helmsman$/);
    assert.doesNotMatch(r.stdout, /--caller/);
  });

  it('leaves the start, its output, its exit status and its log lines as they were', () => {
    const results = [CREW, { HERDR_PANE_ID: 'w1:p1' }].map((extra) => {
      const f = fixture();
      const r = start(f, [], extra);
      const added = lines(f).slice(1).map(({ id, time, started, branch, ...rest }) => JSON.parse(JSON.stringify(rest).replaceAll(f.root, '<root>')));
      const stdout = r.stdout.replaceAll(f.root, '<root>').replaceAll(basename(f.root), '<name>')
        .replaceAll(lines(f)[1].id, '<id>');
      return { status: r.status, stdout, added };
    });
    assert.equal(results[0].status, 0);
    assert.match(results[0].stdout, /dispatch: started/);
    assert.deepEqual(results[0], results[1]);
  });

  it('adds the depth of a starter below depth 0, and not when --depth was given', () => {
    const f = fixture([openLine('shipwright', 0)]);
    assert.match(warnings(start(f, ['--dry-run']))[0], /Add: --caller shipwright --depth 1$/);
    assert.match(warnings(start(f, ['--dry-run', '--depth', '1']))[0], /Add: --caller shipwright$/);
  });

  it('gives a dispatched navigator no depth, since a navigator is at depth 0', () => {
    const r = start(fixture([openLine('navigator', 0)]), ['--dry-run']);
    assert.match(warnings(r)[0], /Add: --caller navigator$/);
  });

  it('is silent on --relieve, where adding --caller would get a refusal', () => {
    const old = { ...JSON.parse(openLine('helmsman', 0, 'h1')), ticket: TICKET, pane: 'w1:p5', agent: 'bi07-old', cwd: null, machine: 'local', row: 1, model: 'stub-1', harness: 'stub-harness' };
    const f = fixture([openLine('helmsman')]);
    writeFileSync(f.calls, `${openLine('helmsman')}\n${JSON.stringify({ ...old, cwd: f.root })}\n`);
    writeFileSync(join(f.root, 'handoff.md'), 'the wave\n');
    silent(run(f, ['helmsman', TICKET, '--relieve', 'bi07-old', '--handoff', 'handoff.md', '--dry-run']));
  });

  it('keeps a refusal as it was', () => {
    const f = fixture();
    const r = start(f, ['--depth', '2']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /dispatch: refused: .*past the cap/);
    assert.equal(warnings(r).filter((l) => l.startsWith('dispatch: warning')).length, 1, r.stderr);
  });

  it('is silent when --caller is given, the captain included', () => {
    silent(start(fixture(), ['--caller', 'helmsman']));
    silent(start(fixture(), ['--caller=captain']));
  });

  it('is silent for the captain or a plain user, whose shell has no crew names', () => {
    silent(start(fixture(), [], { HERDR_PANE_ID: 'w1:p1' }));
  });

  it('is silent outside Herdr, even with the crew names left in the shell', () => {
    const { HERDR_PANE_ID, ...outside } = CREW;
    silent(start(fixture(), [], outside));
  });

  it('is silent with only one of the two names, or an empty one', () => {
    for (const extra of [{ NAKAMA_CALL_ID: '' }, { NAKAMA_AGENT: '' }]) silent(start(fixture(), ['--dry-run'], { ...CREW, ...extra }));
  });

  it('is silent when the log does not say which role the call was', () => {
    for (const log of [null, [], [openLine('helmsman', 0, 'other')], [openLine('nobody')], ['not json']]) {
      silent(start(fixture(log), ['--dry-run']));
    }
  });

  it('says nothing on --log-result or --check, which start nobody', () => {
    const f = fixture();
    silent(run(f, ['--log-result', TICKET, 'sniper', 'DONE sniper x: ok']));
    const r = run(f, ['--check']);
    assert.deepEqual(warnings(r), [], r.stderr);
  });

  it('a dry run warns too and writes nothing', () => {
    const f = fixture();
    const r = start(f, ['--dry-run']);
    assert.equal(warnings(r).length, 1, r.stderr);
    JSON.parse(r.stdout);
    assert.equal(lines(f).length, 1);
    assert.ok(!existsSync(join(f.root, '.git', 'briefs')));
  });
});

describe('marked starts', () => {
  const mark = { NAKAMA_ROLE: 'shipwright', NAKAMA_DEPTH: '1' };
  it('uses the mark without a log and suppresses the legacy warning with a log', () => {
    for (const log of [null, [openLine('helmsman')]]) {
      const f = fixture(log);
      silent(start(f, [], { ...CREW, ...mark }));
      const added = lines(f).at(-1);
      assert.equal(added.caller, 'shipwright');
      assert.equal(added.depth, 1);
    }
  });

  it('enforces the table, cap and flag agreement without a local call record', () => {
    for (const [role, flags, env, message] of [
      ['navigator', [], mark, /shipwright may not call the navigator/],
      ['sniper', [], { ...mark, NAKAMA_DEPTH: '2' }, /past the cap/],
      ['sniper', ['--caller', 'captain'], mark, /--caller.*mark.*omit/i],
      ['sniper', ['--depth', '0'], mark, /--depth.*mark.*omit/i],
      ['sniper', ['--depth', '2'], mark, /--depth.*mark.*omit/i],
      ['sniper', [], { NAKAMA_ROLE: 'shipwright' }, /mark.*restart/i],
    ]) {
      const r = run(fixture(null), [role, TICKET, '--dry-run', '--workspace', 'w1', ...flags], env);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, message);
    }
  });

  it('finds the navigator’s helmsman on relief without --caller', () => {
    const f = fixture();
    const old = { ...JSON.parse(openLine('helmsman', 2)), caller: 'navigator', ticket: TICKET, pane: 'w1:p5', agent: 'bi07-old', cwd: f.root, machine: 'local', row: 1, model: 'stub-1', harness: 'stub-harness' };
    writeFileSync(f.calls, JSON.stringify(old) + '\n');
    writeFileSync(join(f.root, 'handoff.md'), 'the wave\n');
    silent(run(f, ['helmsman', TICKET, '--relieve', old.agent, '--handoff', 'handoff.md', '--dry-run'],
      { NAKAMA_ROLE: 'navigator', NAKAMA_DEPTH: '0' }));
  });
});
