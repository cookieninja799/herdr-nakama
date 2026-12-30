import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, chmodSync, statSync, cpSync, rmSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { buildHeadlessCommand, headlessShape, judgeHeadlessRun, launchProblems, buildStartCommand } from '../kit/scripts/dispatch-core.mjs';
import { buildLine } from '../kit/scripts/call-log.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');
const shipped = JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));
const agy = JSON.parse(readFileSync(join(KIT, 'adapters/agy/adapter.json'), 'utf8'));

// How the fixture harness reports a run: a declaration on the adapter, never a kit rule.
const OUT = { answer: ['result'], errorFlags: ['is_error'], denials: ['permission_denials'] };
const AGY_OUT = agy.toolSets['review-headless']?.output;
const REASON = 'output shape: structured JSON review for fixture';

const headlessAdapter = (o = {}) => ({
  harness: 'hl', name: 'Headless fixture', subagents: false,
  start: { command: 'hl-cmd', args: ['--model', '{model}', '{toolset}', '--interactive', '{prompt}'] },
  instructions: { file: 'AGENTS.md' }, skillsDir: '.hl/skills', guard: 'settings',
  toolSets: { review: ['--ro'], 'review-headless': { headless: true, reason: REASON, args: ['--model', '{model}', '--ro', '--json', '-p', '{prompt}'], output: OUT }, build: ['--bld'] },
  trust: { kind: 'none', checkedVersion: '1.0.0' },
  providers: ['hlco', 'revco'],
  ...o,
});
const hlRow = (o = {}) => ({ harness: 'hl', model: 'hl-small', provider: 'hlco', rung: 'trial', when: 'x', headless: true, ...o });

describe('headless start shape (pure)', () => {
  it('builds the adapter headless argv with the model and prompt filled in', () => {
    const c = buildHeadlessCommand(headlessAdapter(), hlRow(), 'review {this} please', 'swordsman');
    assert.deepEqual(c, { command: 'hl-cmd', args: ['--model', 'hl-small', '--ro', '--json', '-p', 'review {this} please'] });
  });
  it('uses the shape\'s own command when it names one', () => {
    const a = headlessAdapter({ toolSets: { 'review-headless': { headless: true, reason: REASON, command: 'other-cmd', args: ['-p', '{prompt}'], output: OUT } } });
    assert.equal(buildHeadlessCommand(a, hlRow(), 'go', 'swordsman').command, 'other-cmd');
  });
  it('the shipped agy review set builds a pane command by default, and review-headless builds headless when a row opts in', () => {
    const pane = buildStartCommand(agy, { harness: 'agy', model: 'm-1' }, 'go', 'swordsman', 'kit/adapters', [], null, '/repo/kit/adapters');
    assert.equal(pane.command, 'agy');
    assert.deepEqual(pane.args, ['--model', 'm-1', '--mode', 'plan', '--settings', '/repo/kit/adapters/agy/reviewer-settings.json', '--prompt-interactive', 'go']);
    assert.equal(headlessShape(agy, 'swordsman', { harness: 'agy', model: 'm-1' }), null);

    const optInRow = { harness: 'agy', model: 'm-1', headless: true };
    assert.ok(headlessShape(agy, 'swordsman', optInRow));
    const c = buildHeadlessCommand(agy, optInRow, 'go', 'swordsman', '/repo/kit/adapters');
    assert.equal(c.command, 'agy');
    assert.deepEqual(c.args.slice(0, 2), ['--model', 'm-1']);
    const settingsIdx = c.args.indexOf('--settings');
    assert.notEqual(settingsIdx, -1);
    assert.equal(c.args[settingsIdx + 1], '/repo/kit/adapters/agy/reviewer-settings.json');
    assert.equal(c.args.at(-2), '-p');
    assert.equal(c.args.at(-1), 'go');
    assert.throws(() => buildHeadlessCommand(agy, optInRow, 'go', 'swordsman'), /unfilled token \{adapterDir\}/);
  });
  it('refuses an argument left with an unfilled token', () => {
    const a = headlessAdapter({ toolSets: { 'review-headless': { headless: true, reason: REASON, args: ['--backend', '{backend}', '-p', '{prompt}'], output: OUT } } });
    assert.throws(() => buildHeadlessCommand(a, hlRow(), 'go', 'swordsman'), /unfilled token \{backend\}/);
  });
  it('headlessShape is null for a plain argument list, a missing set and a role with no set', () => {
    assert.ok(headlessShape(headlessAdapter(), 'swordsman', hlRow()));
    assert.equal(headlessShape(headlessAdapter(), 'sniper', hlRow()), null);
    assert.equal(headlessShape(headlessAdapter(), 'navigator', hlRow()), null);
  });
  it('a headless object under the plain review name never runs headless without the row opt-in', () => {
    const a = headlessAdapter({ toolSets: { review: { headless: true, reason: REASON, args: ['-p', '{prompt}'], output: OUT }, build: ['--bld'] } });
    for (const headless of [undefined, false]) {
      const row = hlRow({ headless });
      assert.equal(headlessShape(a, 'swordsman', row), null);
      assert.match(launchProblems(a, row, 'swordsman').join('\n'), /headless start shape.*toolSets\.review-headless.*"headless": true/s);
    }
    const f = fixture({ adapter: a });
    const res = run(f, ['swordsman', '27']);
    assert.notEqual(res.status, 0);
    assert.deepEqual(harnessCalls(f), [], 'no process was run');
  });
  it('a headless review tool set is not a launch problem, and a pane start from it is still refused', () => {
    assert.deepEqual(launchProblems(headlessAdapter(), hlRow(), 'swordsman'), []);
    assert.throws(() => buildStartCommand(headlessAdapter(), hlRow(), 'go', 'swordsman'), /headless start shape/);
  });
  it('a headless shape with no {prompt} is a launch problem naming the fix', () => {
    const a = headlessAdapter({ toolSets: { 'review-headless': { headless: true, reason: REASON, args: ['--model', '{model}'], output: OUT } } });
    assert.match(launchProblems(a, hlRow(), 'swordsman').join('\n'), /headless.*\{prompt\}.*adapter\.json/s);
  });
});

describe('judging a headless run (pure): the adapter declares the shape', () => {
  const judge = (o, out = OUT) => judgeHeadlessRun({ status: 0, stderr: '', output: out, ...o });
  const ok = (o, out) => assert.deepEqual(judge(o, out).problems, []);
  const bad = (o, pattern, out) => {
    const j = judge(o, out);
    assert.equal(j.ok, false, JSON.stringify(o));
    assert.match(j.problems.join(' | '), pattern);
  };

  it('a clean exit with an answer passes, on each declared shape', () => {
    ok({ stdout: JSON.stringify({ result: 'findings', permission_denials: [] }) });
    ok({ stdout: JSON.stringify({ status: 'SUCCESS', response: 'findings\n' }) }, AGY_OUT);
  });
  it('an empty answer fails', () => {
    for (const stdout of ['', '  \n', JSON.stringify({ result: '' }), JSON.stringify({ result: '   ' }), JSON.stringify({})]) bad({ stdout }, /empty answer|unknown/);
    bad({ stdout: JSON.stringify({ status: 'SUCCESS', response: '' }) }, /empty answer/, AGY_OUT);
  });
  it('denied actions fail, even with an answer', () => {
    bad({ stdout: JSON.stringify({ result: 'partial', permission_denials: [{ tool_name: 'Bash' }] }) }, /1 denied action/);
  });
  it('a non-zero exit and an error flag fail', () => {
    bad({ status: 2, stdout: JSON.stringify({ result: 'x' }) }, /exit 2/);
    bad({ stdout: JSON.stringify({ result: 'x', is_error: true }) }, /error/);
  });

  // The reviewer's reproductions, on the shape the shipped agy adapter declares.
  it('a soft denial that exists only on stderr fails, whatever the exit and the answer', () => {
    const stderr = 'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.';
    bad({ stdout: JSON.stringify({ status: 'SUCCESS', response: 'Partial review. git diff was denied.\n' }), stderr }, /denied.*stderr|stderr.*denied/i, AGY_OUT);
  });
  it('a status other than the declared ok values fails, and so does a non-empty error', () => {
    bad({ stdout: JSON.stringify({ status: 'ERROR', response: 'stopped after a denied command', error: 'command(git diff) was denied' }) }, /status "ERROR"/, AGY_OUT);
    bad({ stdout: JSON.stringify({ status: 'SUCCESS', response: 'x', error: 'boom' }) }, /boom/, AGY_OUT);
  });
  it('agy\'s real denied_actions list fails even with a non-empty answer', () => {
    bad({ stdout: JSON.stringify({ status: 'SUCCESS', response: 'I tried', denied_actions: [{ action: 'command', display_name: 'Bash' }] }) }, /1 denied action/, AGY_OUT);
  });
  it('a JSON array fails closed', () => {
    bad({ stdout: JSON.stringify([{ response: '', permission_denials: [{ tool_name: 'Bash' }] }]) }, /not a JSON object/);
  });
  it('output that is not JSON fails closed', () => {
    bad({ stdout: 'a review\n' }, /not a JSON object/);
  });
  it('a missing declaration fails closed, and so does a declaration with no answer key', () => {
    bad({ stdout: JSON.stringify({ result: 'x' }) }, /declares no output shape/, null);
    bad({ stdout: JSON.stringify({ result: 'x' }) }, /declares no output shape/, {});
    bad({ stdout: JSON.stringify({ result: 'x' }) }, /declares no output shape/, { answer: [] });
  });
  it('a declared status key that is absent is an unknown shape', () => {
    bad({ stdout: JSON.stringify({ response: 'x' }) }, /status/, AGY_OUT);
  });
  it('the shipped agy adapter declares its output shape from the real run', () => {
    assert.deepEqual(AGY_OUT.answer, ['response']);
    assert.deepEqual(AGY_OUT.status, { key: 'status', ok: ['SUCCESS'] });
    assert.ok(AGY_OUT.denials.includes('denied_actions'));
    assert.ok(AGY_OUT.errorTexts.includes('error'));
    assert.ok(new RegExp(AGY_OUT.stderrDenied).test('jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.'));
  });
  it('the kit rule text names no harness result key', () => {
    const doc = readFileSync(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
    for (const word of ['permission_denials', 'is_error', 'denied_actions', 'response', 'SUCCESS']) assert.ok(!doc.includes(word), word);
    const core = readFileSync(join(KIT, 'scripts/dispatch-core.mjs'), 'utf8');
    for (const word of ['permission_denials', 'is_error', 'denied_actions', 'SUCCESS']) assert.ok(!core.includes(word), word);
  });
  it('a headless shape with no output declaration is a launch problem naming the fix', () => {
    const a = headlessAdapter({ toolSets: { 'review-headless': { headless: true, reason: REASON, args: ['-p', '{prompt}'] } } });
    assert.match(launchProblems(a, hlRow(), 'swordsman').join('\n'), /output.*answer.*adapter\.json/s);
  });
});

// Seam: a fixture repo, a stub herdr that logs every call, and a stand-in harness command.
function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

function fixture({ output = JSON.stringify({ result: 'F1: all fine', permission_denials: [] }), stderr = '', exit = 0, adapter = headlessAdapter(), linked = false } = {}) {
  const main = makeTempRoot('nakama-headless-');
  git(main, 'init', '-q');
  git(main, 'symbolic-ref', 'HEAD', 'refs/heads/work'); // the default branch differs by machine
  let root = main;
  if (linked) {
    // A linked worktree: its .git is a file, and the git directory (briefs, call log) is the main checkout's.
    writeFileSync(join(main, 'seed'), 'x');
    git(main, 'add', 'seed');
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'seed');
    root = join(`${main}-wt`);
    git(main, 'worktree', 'add', '-q', '-b', 'wt', root);
    root = realpathSync(root);
  }
  mkdirSync(join(main, 'docs/agents/adapters/hl'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  const row = (role, o = {}) => ({ harness: 'hl', model: 'hl-small', provider: 'hlco', rung: 'trial', when: 'x', backend: undefined, ...o });
  const roles = Object.fromEntries(Object.keys(shipped.roles).map((r) => [r, [r === 'swordsman' ? row(r, { provider: 'revco', reviews: ['hlco'], headless: true }) : row(r)]]));
  writeFileSync(join(main, 'docs/agents/staffing.json'), JSON.stringify({ roles, calls: shipped.calls }));
  writeFileSync(join(main, 'docs/agents/adapters/hl/adapter.json'), JSON.stringify(adapter));
  const base = `${root}-x`;
  const herdrLog = `${base}-herdr.log`;
  const herdr = `${base}-herdr.mjs`;
  writeFileSync(herdr, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(herdrLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');
console.log('{}');
`);
  chmodSync(herdr, 0o755);
  const bin = `${base}-bin`;
  mkdirSync(bin, { recursive: true });
  const harnessLog = `${base}-harness.log`;
  writeFileSync(join(bin, 'hl-cmd'), `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(harnessLog)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), role: process.env.NAKAMA_ROLE, depth: process.env.NAKAMA_DEPTH }) + '\\n');
process.stdout.write(${JSON.stringify(output)});
process.stderr.write(${JSON.stringify(stderr)});
process.exit(${exit});
`);
  chmodSync(join(bin, 'hl-cmd'), 0o755);
  return { root, gitDir: join(main, '.git'), herdr, herdrLog, bin, harnessLog };
}

function run(f, argv, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, PATH: `${f.bin}:${process.env.PATH}`, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.herdr, ...extraEnv },
  });
}
const herdrCalls = (f) => (existsSync(f.herdrLog) ? readFileSync(f.herdrLog, 'utf8').trim().split('\n') : []);
const harnessCalls = (f) => (existsSync(f.harnessLog) ? readFileSync(f.harnessLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const callLines = (f) => {
  const file = join(f.gitDir, 'calls.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

describe('dispatch runs a headless tool set with no pane', () => {
  it('marks a headless swordsman with its own role and depth even under a navigator', () => {
    for (const parent of [{ NAKAMA_ROLE: 'navigator', NAKAMA_DEPTH: '0' }, {}]) {
      const f = fixture();
      const r = run(f, ['swordsman', '27'], parent);
      assert.equal(r.status, 0, r.stderr);
      const [child] = harnessCalls(f);
      assert.equal(child.role, 'swordsman');
      assert.equal(child.depth, '1');
    }
  });

  it('calls no Herdr command, prints its reason, runs the harness and writes the output file it names', () => {
    const f = fixture();
    const r = run(f, ['swordsman', '27']); // no workspace given: a headless run needs none
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(herdrCalls(f), []);
    assert.ok(r.stdout.includes(REASON), `expected stdout to include headless reason, got:\n${r.stdout}`);
    const calls = harnessCalls(f);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].argv.slice(0, 4), ['--model', 'hl-small', '--ro', '--json']);
    assert.equal(calls[0].cwd, f.root);
    const path = r.stdout.trim().split('\n').at(-1).match(/(\S+\.out)\b/)?.[1];
    assert.ok(path, r.stdout);
    assert.equal(path, join(f.gitDir, 'briefs', 'ticket-27-swordsman.out'));
    assert.match(readFileSync(path, 'utf8'), /F1: all fine/);
  });

  it('is logged as one closed line, so it never reads as an open pane', () => {
    const f = fixture();
    assert.equal(run(f, ['swordsman', '27']).status, 0);
    const lines = callLines(f);
    assert.equal(lines.length, 1);
    assert.match(lines[0].result, /^headless: .*\.out$/);
    assert.equal(lines[0].callee, 'swordsman');
  });

  it('a full pane cap on the ticket does not refuse it', () => {
    const f = fixture();
    const open = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => buildLine({ id, time: '2026-12-17T00:00:00Z', caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, name: `p-${id}` }));
    writeFileSync(join(f.gitDir, 'calls.jsonl'), `${open.join('\n')}\n`);
    const r = run(f, ['swordsman', '27']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(herdrCalls(f), []);
    assert.equal(harnessCalls(f).length, 1);
    // ... while a pane start on the same ticket is still refused at the cap.
    const pane = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.notEqual(pane.status, 0);
    assert.match(pane.stderr, /cap of 8/);
  });

  it('--dry-run prints the headless command, reason and output path, runs nothing, writes nothing', () => {
    const f = fixture();
    const r = run(f, ['swordsman', '27', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.headless, true);
    assert.equal(out.reason, REASON);
    assert.match(out.command, /^'hl-cmd' '--model' 'hl-small' '--ro' '--json' '-p' 'You are the swordsman/);
    assert.equal(out.output, join(f.gitDir, 'briefs', 'ticket-27-swordsman.out'));
    assert.equal(out.workspace, undefined);
    assert.deepEqual(harnessCalls(f), []);
    assert.deepEqual(herdrCalls(f), []);
    assert.equal(existsSync(out.output), false);
    assert.deepEqual(callLines(f), []);
  });

  it('an attempt gets its own output file, so best-of-N reviews do not overwrite each other', () => {
    const f = fixture();
    const a = JSON.parse(run(f, ['swordsman', '27', '--attempt', '1', '--dry-run']).stdout);
    const b = JSON.parse(run(f, ['swordsman', '27', '--attempt', '2', '--dry-run']).stdout);
    assert.notEqual(a.output, b.output);
  });

  it('an empty answer fails the run, keeps the output file and logs a failed line', () => {
    const f = fixture({ output: JSON.stringify({ result: '', permission_denials: [] }) });
    const r = run(f, ['swordsman', '27']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /empty answer/);
    assert.ok(existsSync(join(f.gitDir, 'briefs', 'ticket-27-swordsman.out')));
    assert.match(callLines(f).at(-1).result, /^failed: .*empty answer/);
    assert.deepEqual(herdrCalls(f), []);
  });

  it('denied actions fail the run', () => {
    const f = fixture({ output: JSON.stringify({ result: 'partial', permission_denials: [{ tool_name: 'Bash' }] }) });
    const r = run(f, ['swordsman', '27']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /denied action/);
  });

  it('a non-zero exit fails the run', () => {
    const f = fixture({ exit: 3 });
    const r = run(f, ['swordsman', '27']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /exit 3/);
  });

  it('a role whose tool set is a plain list still starts in a pane (the other side)', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.workspace, 'w1');
    assert.equal(out.headless, undefined);
  });

  it('a soft denial on stderr fails the run even with exit 0 and an answer', () => {
    const a = headlessAdapter({ toolSets: { 'review-headless': { headless: true, reason: REASON, args: ['-p', '{prompt}'], output: { ...OUT, stderrDenied: 'auto-denied' } }, build: ['--bld'] } });
    const f = fixture({ adapter: a, stderr: 'x: a tool was auto-denied' });
    const r = run(f, ['swordsman', '27']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /denied/);
    assert.match(callLines(f).at(-1).result, /^failed: /);
  });

  it('an adapter that declares no output shape fails closed, with no harness run', () => {
    const a = headlessAdapter({ toolSets: { 'review-headless': { headless: true, reason: REASON, args: ['-p', '{prompt}'] }, build: ['--bld'] } });
    const f = fixture({ adapter: a });
    const r = run(f, ['swordsman', '27']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /output/);
    assert.deepEqual(harnessCalls(f), []);
  });
});

describe('a headless run from a linked worktree', () => {
  it('hands the reviewer the brief inline, so nothing it reads sits outside the workspace', () => {
    const f = fixture({ linked: true });
    assert.ok(statSync(join(f.root, '.git')).isFile(), 'the fixture is a linked worktree');
    assert.notEqual(realpathSync(f.gitDir), realpathSync(join(f.root, '.git')));
    const r = run(f, ['swordsman', '27']);
    assert.equal(r.status, 0, r.stderr);
    const prompt = harnessCalls(f)[0].argv.at(-1);
    assert.match(prompt, /You are the swordsman: read your card at docs\/agents\/roles\/swordsman\.md/);
    assert.match(prompt, /Ticket: docs\/plans\/feat\/issues\/27-thing\.md/);
    assert.ok(!prompt.includes(f.gitDir), 'the prompt names no path inside the git directory');
    assert.ok(!prompt.includes(join(f.root, '..')) || !prompt.includes('.out'), 'no output path in the prompt');
    // Dispatch, not the reviewer, writes the output, in the shared git directory.
    assert.ok(existsSync(join(f.gitDir, 'briefs', 'ticket-27-swordsman.out')));
  });

  it('inlines a caller\'s own brief file too', () => {
    const f = fixture({ linked: true });
    writeFileSync(join(f.root, 'my-brief.md'), 'Review only the dispatch change.\n');
    const r = run(f, ['swordsman', '27', '--brief', 'my-brief.md']);
    assert.equal(r.status, 0, r.stderr);
    const prompt = harnessCalls(f)[0].argv.at(-1);
    assert.match(prompt, /Review only the dispatch change\./);
    assert.ok(!prompt.includes('my-brief.md'));
  });

  it('a pane start still points at the brief file (the other side)', () => {
    const f = fixture({ linked: true });
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).command, /read your brief at /);
  });
});

function parseShellLine(line) {
  const tokens = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && line[i] === ' ') i += 1;
    if (i >= line.length) break;
    assert.equal(line[i], "'", `expected single-quoted token in: ${line}`);
    i += 1;
    let tok = '';
    while (i < line.length) {
      if (line[i] === "'") {
        if (line.slice(i, i + 4) === "'\\''") { tok += "'"; i += 4; continue; }
        i += 1;
        break;
      }
      tok += line[i];
      i += 1;
    }
    tokens.push(tok);
  }
  return tokens;
}

function settingsArgFromDryRun(res) {
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  const argv = parseShellLine(out.command);
  const idx = argv.indexOf('--settings');
  assert.notEqual(idx, -1, `no --settings in command: ${out.command}`);
  return argv[idx + 1];
}

function makeFakeHarnessBin(names) {
  const bin = makeTempRoot('nakama-agy-bin-');
  for (const name of names) {
    const file = join(bin, name);
    writeFileSync(file, '#!/bin/sh\nexit 0\n');
    chmodSync(file, 0o755);
  }
  return bin;
}

function makeSourceLayoutRepo() {
  const root = makeTempRoot('nakama-agy-source-');
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/work'); // the default branch differs by machine
  mkdirSync(join(root, 'kit/scripts'), { recursive: true });
  mkdirSync(join(root, 'kit/docs/agents/roles'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/v1/issues'), { recursive: true });
  writeFileSync(join(root, 'kit/scripts/dispatch.mjs'), '// marker for source layout\n');
  cpSync(join(KIT, 'docs/agents/staffing.json'), join(root, 'kit/docs/agents/staffing.json'));
  cpSync(join(KIT, 'docs/agents/roles/swordsman.md'), join(root, 'kit/docs/agents/roles/swordsman.md'));
  cpSync(join(KIT, 'docs/agents/roles/shipwright.md'), join(root, 'kit/docs/agents/roles/shipwright.md'));
  cpSync(join(KIT, 'adapters/agy'), join(root, 'kit/adapters/agy'), { recursive: true });
  cpSync(join(KIT, 'adapters/claude-code'), join(root, 'kit/adapters/claude-code'), { recursive: true });
  writeFileSync(join(root, 'docs/plans/v1/issues/87-agy-settings.md'), '# 87\n');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'seed');
  const detached = `${root}-detached`;
  git(root, 'worktree', 'add', '-q', '--detach', detached);
  return { root, detached: realpathSync(detached) };
}

function runDispatchIn(root, argv, bin) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8',
    cwd: root,
    env: { ...env, PATH: `${bin}:${process.env.PATH}`, DISPATCH_REPO_ROOT: root },
  });
}

describe('agy reviewer settings path resolves in a worktree (v1 87 & v1 86)', () => {
  it('source layout: default pane review and opt-in headless review both pass an existing readable settings path', () => {
    const { root, detached } = makeSourceLayoutRepo();
    const bin = makeFakeHarnessBin(['agy', 'claude']);
    const res = runDispatchIn(root, ['swordsman', '87', '--model', 'gemini-4-neon-medium', '--workspace', 'w1', '--cwd', detached, '--dry-run'], bin);
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.headless, undefined, 'default agy review starts in a pane');
    assert.equal(out.workspace, 'w1');
    const settingsPath = settingsArgFromDryRun(res);
    assert.ok(isAbsolute(settingsPath), `expected absolute settings path, got: ${settingsPath}`);
    assert.ok(existsSync(settingsPath), `settings path does not exist: ${settingsPath}`);
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
    assert.equal(parsed.agentMode, 'plan');

    // A --cwd with neither docs/agents/adapters nor kit/adapters still resolves against the found root.
    const emptyCwd = makeTempRoot('nakama-agy-empty-');
    const resEmpty = runDispatchIn(root, ['swordsman', '87', '--model', 'gemini-4-neon-medium', '--workspace', 'w1', '--cwd', emptyCwd, '--dry-run'], bin);
    const settingsPathEmpty = settingsArgFromDryRun(resEmpty);
    assert.equal(settingsPathEmpty, settingsPath);
    assert.ok(existsSync(settingsPathEmpty));

    // Opt-in headless row also resolves the settings path and runs headless with no workspace.
    const staffingPath = join(root, 'kit/docs/agents/staffing.json');
    const st = JSON.parse(readFileSync(staffingPath, 'utf8'));
    st.roles.swordsman.find((r) => r.model === 'gemini-4-neon-medium').headless = true;
    writeFileSync(staffingPath, JSON.stringify(st));
    const hlRes = runDispatchIn(root, ['swordsman', '87', '--model', 'gemini-4-neon-medium', '--cwd', detached, '--dry-run'], bin);
    assert.equal(hlRes.status, 0, hlRes.stderr);
    assert.equal(JSON.parse(hlRes.stdout).headless, true);
    assert.equal(settingsArgFromDryRun(hlRes), settingsPath);

    // Regression: claude-code start line still gets root-relative kit/adapters.
    const claudeRes = runDispatchIn(root, ['shipwright', '87', '--model', 'sonnet', '--workspace', 'w1', '--dry-run'], bin);
    assert.equal(settingsArgFromDryRun(claudeRes), 'kit/adapters/claude-code/statusline-settings.json');
  });

  it('installed layout: default pane review passes an existing readable settings path, claude-code stays scripts/adapters', () => {
    const repo = createScratchRepo();
    const detached = `${repo.dir}-detached`;
    try {
      const inst = runInstaller(repo.dir);
      assert.equal(inst.status, 0, inst.stderr);
      writeFileSync(join(repo.dir, 'docs/agents/staffing.json'), JSON.stringify(shipped));
      git(repo.dir, 'add', '.');
      git(repo.dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'install');
      mkdirSync(join(repo.dir, 'docs/plans/v1/issues'), { recursive: true });
      writeFileSync(join(repo.dir, 'docs/plans/v1/issues/87-agy-settings.md'), '# 87\n\n**Status:** ready-for-agent\n');
      git(repo.dir, 'worktree', 'add', '-q', '--detach', detached);
      const bin = makeFakeHarnessBin(['agy', 'claude']);

      const res = runDispatchIn(repo.dir, ['swordsman', '87', '--model', 'gemini-4-neon-medium', '--workspace', 'w1', '--cwd', realpathSync(detached), '--dry-run'], bin);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(JSON.parse(res.stdout).headless, undefined);
      const settingsPath = settingsArgFromDryRun(res);
      assert.ok(isAbsolute(settingsPath), `expected absolute settings path, got: ${settingsPath}`);
      assert.ok(existsSync(settingsPath), `settings path does not exist: ${settingsPath}`);
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
      assert.equal(parsed.agentMode, 'plan');

      // A --cwd with no docs/agents/adapters still resolves to the installed root's file.
      const emptyCwd = makeTempRoot('nakama-agy-empty-inst-');
      const resEmpty = runDispatchIn(repo.dir, ['swordsman', '87', '--model', 'gemini-4-neon-medium', '--workspace', 'w1', '--cwd', emptyCwd, '--dry-run'], bin);
      const settingsPathEmpty = settingsArgFromDryRun(resEmpty);
      assert.equal(settingsPathEmpty, settingsPath);
      assert.ok(existsSync(settingsPathEmpty));

      // Regression: claude-code start line still gets root-relative scripts/adapters.
      const claudeRes = runDispatchIn(repo.dir, ['shipwright', '87', '--model', 'sonnet', '--workspace', 'w1', '--dry-run'], bin);
      assert.equal(settingsArgFromDryRun(claudeRes), 'scripts/adapters/claude-code/statusline-settings.json');
      const claudeRev = runDispatchIn(repo.dir, ['swordsman', '87', '--model', 'sonnet', '--workspace', 'w1', '--dry-run'], bin);
      assert.equal(settingsArgFromDryRun(claudeRev), 'scripts/adapters/claude-code/statusline-settings.json');
    } finally {
      rmSync(detached, { recursive: true, force: true });
      repo.cleanup();
    }
  });
});

function makeStatefulFakeHerdr(prefix) {
  const log = `${prefix}-herdr.log`;
  const state = `${prefix}-herdr.json`;
  const bin = `${prefix}-herdr.mjs`;
  writeFileSync(state, JSON.stringify({ tabs: [], panes: {}, next: 4 }));
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const st = JSON.parse(readFileSync(${JSON.stringify(state)}, 'utf8'));
const save = () => writeFileSync(${JSON.stringify(state)}, JSON.stringify(st));
const flag = (n) => a[a.indexOf(n) + 1];
const ws = flag('--workspace') ?? 'w1';
const out = (r) => console.log(JSON.stringify({ result: r }));
if (a[0] === 'tab' && a[1] === 'list') out({ tabs: st.tabs.map((t) => ({ tab_id: t.id, workspace_id: ws, label: t.label, pane_count: st.panes[t.id].length })) });
else if (a[0] === 'tab') { const n = st.next++; const t = { id: ws + ':t' + n, label: flag('--label') }; st.tabs.push(t); st.panes[t.id] = [ws + ':p' + n]; save(); out({ tab: { tab_id: t.id }, root_pane: { pane_id: ws + ':p' + n } }); }
else if (a[0] === 'agent' && a[1] === 'list') out({ agents: st.tabs.flatMap((t) => st.panes[t.id].map((p) => ({ name: (st.names ?? {})[p] ?? 'x', pane_id: p, tab_id: t.id }))) });
else if (a[0] === 'agent' && a[1] === 'rename') { st.names = { ...(st.names ?? {}), [a[2]]: a[3] }; save(); out({}); }
else if (a[0] === 'pane' && a[1] === 'layout') { const t = st.tabs.find((t) => st.panes[t.id].includes(flag('--pane'))); out({ layout: { panes: st.panes[t.id].map((p) => ({ pane_id: p, rect: { x: 0, y: 0, width: 188, height: 47 } })) } }); }
else if (a[0] === 'pane' && a[1] === 'split') { const t = st.tabs.find((t) => st.panes[t.id].includes(a[2])); const n = st.next++; const p = t.id.split(':')[0] + ':p' + n; st.panes[t.id].push(p); save(); out({ pane: { pane_id: p } }); }
else if (a[0] === 'agent' && a[1] === 'get') out({ agent: { agent_status: 'working' } });
else out({});
`);
  chmodSync(bin, 0o755);
  return { bin, log, state };
}

describe('default agy review opens a split pane in the ticket tab (v1 86)', () => {
  it('builder opens the ticket tab and default agy swordsman splits a pane beside it', () => {
    const { root, detached } = makeSourceLayoutRepo();
    const bin = makeFakeHarnessBin(['agy', 'claude']);
    const fakeHerdr = makeStatefulFakeHerdr(`${root}-stateful`);
    const runHere = (argv) => {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
      return spawnSync('node', [DISPATCH, ...argv], {
        encoding: 'utf8',
        cwd: root,
        env: { ...env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: join(root, '..'), DISPATCH_REPO_ROOT: root, DISPATCH_HERDR: fakeHerdr.bin, DISPATCH_AGENT_WAIT_MS: '1000', DISPATCH_TRUST_WAIT_MS: '100' },
      });
    };

    const r1 = runHere(['shipwright', '87', '--model', 'sonnet', '--workspace', 'w1', '--cwd', detached]);
    assert.equal(r1.status, 0, r1.stderr);
    const r2 = runHere(['swordsman', '87', '--model', 'gemini-4-neon-medium', '--workspace', 'w1']);
    assert.equal(r2.status, 0, r2.stderr);

    const calls = readFileSync(fakeHerdr.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const st = JSON.parse(readFileSync(fakeHerdr.state, 'utf8'));
    assert.equal(st.tabs.length, 1, 'reviewer should share the builder tab');
    assert.equal(st.panes[st.tabs[0].id].length, 2, 'ticket tab should hold builder and reviewer panes');
    const split = calls.find((c) => c[0] === 'pane' && c[1] === 'split');
    assert.ok(split, 'expected a pane split call for the agy reviewer');
    assert.deepEqual(split.slice(3, 7), ['--direction', 'right', '--ratio', '0.618']);

    const revRun = calls.filter((c) => c[0] === 'pane' && c[1] === 'run').at(-1);
    assert.ok(revRun, 'expected pane run call for agy reviewer');
    const argv = parseShellLine(revRun[3]);
    assert.equal(argv[0], 'agy');
    assert.equal(argv[argv.indexOf('--mode') + 1], 'plan');
    assert.ok(argv.includes('--prompt-interactive'));
    const settingsPath = argv[argv.indexOf('--settings') + 1];
    assert.ok(isAbsolute(settingsPath) && existsSync(settingsPath), `settings path missing: ${settingsPath}`);
  });
});

describe('a row\'s headless opt-in is validated (v1 86)', () => {
  it('refuses a non-boolean headless value instead of quietly starting a pane', () => {
    for (const headless of ['true', 1, null]) {
      const problems = launchProblems(agy, { harness: 'agy', model: 'm-1', headless }, 'swordsman').join('\n');
      assert.match(problems, /"headless" must be true or false/, JSON.stringify(headless));
    }
    assert.deepEqual(launchProblems(agy, { harness: 'agy', model: 'm-1', headless: false }, 'swordsman'), []);
  });
  it('refuses an opt-in the adapter has no headless start object for, even on a hooks adapter', () => {
    const hooks = headlessAdapter({ guard: 'hooks', toolSets: undefined, start: { command: 'hl-cmd', args: ['--model', '{model}', '{prompt}'] } });
    assert.match(launchProblems(hooks, hlRow({ headless: true }), 'swordsman').join('\n'), /no headless start object "review-headless"/);
    const asList = headlessAdapter({ toolSets: { review: ['--ro'], 'review-headless': ['--ro'], build: ['--bld'] } });
    assert.match(launchProblems(asList, hlRow({ headless: true }), 'swordsman').join('\n'), /no headless start object "review-headless"/);
  });
});

describe('agy pane review on a mapped machine (v1 86)', () => {
  it('passes a repo-relative settings path, not this machine\'s absolute one', () => {
    const { root } = makeSourceLayoutRepo();
    const staffingPath = join(root, 'kit/docs/agents/staffing.json');
    const st = JSON.parse(readFileSync(staffingPath, 'utf8'));
    st.roles.swordsman.find((r) => r.model === 'gemini-4-neon-medium').lane = 'far-lane';
    writeFileSync(staffingPath, JSON.stringify(st));
    writeFileSync(join(root, '.git', 'machine-overlay.json'), JSON.stringify({ lanes: { 'far-lane': { machine: 'box-a' } } }));
    const res = runDispatchIn(root, ['swordsman', '87', '--model', 'gemini-4-neon-medium', '--workspace', 'w1', '--cwd', '/work/clone', '--dry-run'], makeFakeHarnessBin(['agy']));
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.machine, 'box-a');
    assert.match(out.command, /'--settings' 'kit\/adapters\/agy\/reviewer-settings\.json'/);
  });
});
