import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, chmodSync, cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as core from '../kit/scripts/dispatch-core.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

// crew-habits 11: a row's effort reaches the start line, and the doctor starts a step above the builder.
const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts/dispatch.mjs');
const json = (p) => JSON.parse(readFileSync(join(KIT, p), 'utf8'));
const claude = json('adapters/claude-code/adapter.json');
const codex = json('adapters/codex/adapter.json');
const grok = json('adapters/grok-build/adapter.json');
const shipped = json('docs/agents/staffing.json');
// Every child gets this: a GIT_DIR or GIT_INDEX_FILE from the caller would aim the fixture's git at the caller's repo.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|HERDR_|CODEX_|GROK_)/.test(k)));
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, env: cleanEnv });
const TICKET = 'docs/plans/feat/issues/27-thing.md';

const cl = (o = {}) => ({ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'standard', when: 'x', ...o });
const cx = (o = {}) => ({ harness: 'codex', model: 'gpt-x', provider: 'openai', rung: 'standard', when: 'x', ...o });
const claudeArgs = (row, role = 'doctor') => core.buildStartCommand(claude, row, 'go', role, 'A').args;
const codexArgs = (row, role = 'doctor') => core.buildStartCommand(codex, row, 'go', role, 'A', [], 'prof').args;

function fixture(doctor, { builder = doctor, log = [] } = {}) {
  const root = makeTempRoot('nakama-effort-');
  git(root, 'init', '-q');
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, TICKET), '# 27\n');
  const settings = 'adapters/claude-code/statusline-settings.json';
  cpSync(join(KIT, settings), join(root, 'scripts', settings));
  const staffing = structuredClone(shipped);
  staffing.roles.doctor = [doctor];
  staffing.roles.shipwright = [{ ...builder, effort: undefined }];
  for (const a of [claude, codex, grok]) {
    mkdirSync(join(root, 'docs/agents/adapters', a.harness), { recursive: true });
    writeFileSync(join(root, 'docs/agents/adapters', a.harness, 'adapter.json'), JSON.stringify(a));
  }
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  const logFile = join(root, '.git/calls.jsonl');
  if (log.length) writeFileSync(logFile, log.map((l) => JSON.stringify(l)).join('\n') + '\n');
  // A Codex build-set start runs only in a linked worktree.
  const tree = `${root}-tree`;
  git(root, 'commit', '-q', '--allow-empty', '-m', 'x');
  git(root, 'worktree', 'add', '-q', '-b', 'b', tree);
  const herdrLog = `${root}-herdr.log`;
  const herdr = `${root}-herdr.mjs`;
  writeFileSync(herdr, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(herdrLog)}, JSON.stringify(a) + '\\n');
console.log(a[0] === 'tab' && a[1] === 'create' ? JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }) : '{}');
`);
  chmodSync(herdr, 0o755);
  const bin = `${root}-bin`;
  mkdirSync(bin);
  for (const c of ['claude', 'codex', 'grok']) { writeFileSync(join(bin, c), '#!/bin/sh\n'); chmodSync(join(bin, c), 0o755); }
  const run = (argv, script = DISPATCH) => {
    return spawnSync('node', [script, ...argv], { encoding: 'utf8', cwd: root, env: {
      ...cleanEnv, HOME: root, CODEX_HOME: root, DISPATCH_TRUST_WAIT_MS: '1', DISPATCH_AGENT_WAIT_MS: '1',
      PATH: `${bin}:${process.env.PATH}`, DISPATCH_REPO_ROOT: root, DISPATCH_HERDR: herdr } });
  };
  return { run, tree, logFile, herdr: () => (existsSync(herdrLog) ? readFileSync(herdrLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}
const dry = ['doctor', '27', '--workspace', 'w1', '--dry-run'];
const build = (o = {}, id = 'b1') => {
  const line = { id, time: '2026-12-23T00:00:00.000Z', caller: 'captain', callee: 'shipwright', ticket: TICKET, depth: 0, turns: null, result: null, model: 'opus', provider: 'anthropic', harness: 'claude-code', ...o };
  return [line, { ...line, result: 'DONE shipwright x: built' }];
};

describe('a row effort on the start line', () => {
  it('Claude Code gets --effort after the tool set and before the prompt', () => {
    const base = claudeArgs(cl());
    assert.deepEqual(base, ['--model', 'opus', '--settings', 'A/claude-code/statusline-settings.json', 'go']);
    assert.deepEqual(claudeArgs(cl({ effort: 'xhigh' })), [...base.slice(0, 2), '--effort', 'xhigh', ...base.slice(2)]);
  });
  it('Codex gets the row effort after the build set\'s medium, so the row wins', () => {
    const base = codexArgs(cx());
    assert.deepEqual(base, ['--model', 'gpt-x', '-c', 'model_reasoning_effort=high', '--no-alt-screen', '-p', 'prof', '-c', 'model_reasoning_effort=medium', 'go']);
    assert.deepEqual(codexArgs(cx({ effort: 'high' })), [...base.slice(0, -1), '-c', 'model_reasoning_effort=high', 'go']);
  });
  it('an adapter that takes no effort starts as before and says so; a coordinator launcher gets it', () => {
    const row = { harness: 'grok-build', model: 'g', provider: 'xai', effort: 'high' };
    assert.deepEqual(core.buildStartCommand(grok, row, 'go', 'doctor').args, core.buildStartCommand(grok, { ...row, effort: undefined }, 'go', 'doctor').args);
    assert.match(core.effortIgnored(grok, row, 'doctor'), /grok-build.*effort "high"/);
    assert.deepEqual(codexArgs(cx({ effort: 'low' }), 'navigator'), codexArgs(cx(), 'navigator').toSpliced(-1, 0, '-c', 'model_reasoning_effort=low'));
    assert.equal(core.effortIgnored(codex, cx({ effort: 'low' }), 'navigator'), null);
    assert.equal(core.effortUsed(codex, cx({ effort: 'low' }), 'navigator'), 'low');
    assert.equal(core.effortIgnored(claude, cl({ effort: 'high' }), 'doctor'), null);
    assert.equal(core.effortIgnored(grok, { ...row, effort: undefined }, 'doctor'), null);
  });
  it('reads back the effort a start really asks for, the tool set\'s included', () => {
    assert.equal(core.effortUsed(codex, cx(), 'doctor'), 'medium');
    assert.equal(core.effortUsed(codex, cx(), 'swordsman'), 'high');
    assert.equal(core.effortUsed(codex, cx({ effort: 'xhigh' }), 'doctor'), 'xhigh');
    assert.equal(core.effortUsed(claude, cl(), 'doctor'), null);
    assert.equal(core.effortUsed(claude, cl({ effort: 'high' }), 'doctor'), 'high');
    assert.equal(core.effortUsed(grok, { model: 'g' }, 'doctor'), null);
  });
  it('the logged effort is the last one on the built start line, for every role and row effort', () => {
    const lastOn = (args, { args: shape, levels }) => {
      const at = (i) => levels.find((l) => shape.every((w, k) => w.replace('{effort}', l) === args[i + k]));
      return args.map((_, i) => at(i)).findLast(Boolean) ?? null;
    };
    for (const [adapter, row, argsOf] of [[claude, cl, claudeArgs], [codex, cx, codexArgs]]) {
      for (const role of Object.keys(shipped.roles)) {
        for (const effort of [undefined, ...adapter.effort.levels]) {
          const r = row({ effort });
          assert.equal(core.effortUsed(adapter, r, role), lastOn(argsOf(r, role), adapter.effort), `${adapter.harness} ${role} ${effort}`);
        }
      }
    }
  });
  it('one function puts the effort on the words, for the start line and the log alike', () => {
    const src = readFileSync(join(KIT, 'scripts/dispatch-core.mjs'), 'utf8');
    const body = (name) => src.split(`function ${name}(`)[1].split('\n}\n')[0];
    for (const name of ['effortUsed', 'buildStartCommand']) {
      assert.match(body(name), /startWords\(/, name);
      assert.doesNotMatch(body(name), /effortArgs\(/, name);
    }
  });
  it('refuses a level the adapter does not list', () => {
    assert.match(core.launchProblems(claude, cl({ effort: 'hihg' }), 'doctor').join(), /effort "hihg".*low, medium, high, xhigh, max/);
    assert.deepEqual(core.launchProblems(claude, cl({ effort: 'high' }), 'doctor'), []);
  });
  it('a real start sets the variable that would outrank the flag, and logs the effort', () => {
    const f = fixture(cl({ effort: 'xhigh' }));
    const r = f.run(['doctor', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    const calls = f.herdr();
    assert.ok(calls.find((a) => a[0] === 'tab' && a[1] === 'create').includes('CLAUDE_CODE_EFFORT_LEVEL=xhigh'));
    assert.match(calls.find((a) => a[1] === 'run').at(-1), /'--effort' 'xhigh'/);
    assert.equal(JSON.parse(readFileSync(f.logFile, 'utf8').split('\n')[0]).effort, 'xhigh');
    // Without an effort: no variable, and none logged.
    const none = fixture(cl());
    assert.equal(none.run(['doctor', '27', '--workspace', 'w1']).status, 0);
    assert.ok(!JSON.stringify(none.herdr()).includes('EFFORT'));
    assert.ok(!readFileSync(none.logFile, 'utf8').includes('"effort"'));
  });
  it('compares and logs the effort of the tool set the user rules put in place', () => {
    // A copied kit, so a stand-in rules module can replace the build set's medium with low.
    const kit = join(makeTempRoot('nakama-effort-kit-'), 'kit');
    cpSync(KIT, kit, { recursive: true });
    writeFileSync(join(kit, 'adapters/codex/user-rules.mjs'), `export const probe = async () =>
      'process.stdout.write(JSON.stringify({ file: "f", rules: [], args: ["-c", "model_reasoning_effort=low"] }))';\n`);
    const f = fixture(cx(), { log: build({ model: 'gpt-x', provider: 'openai', harness: 'codex', effort: 'low' }) });
    const r = f.run(['doctor', '27', '--workspace', 'w1', '--cwd', f.tree], join(kit, 'scripts/dispatch.mjs'));
    assert.equal(r.status, 0, r.stderr);
    assert.match(f.herdr().find((a) => a[1] === 'run').at(-1), /'model_reasoning_effort=low' 'You are/);
    assert.match(r.stderr, /warning: .*gpt-x, low\) is no stronger/);
    const line = readFileSync(f.logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.callee === 'doctor');
    assert.equal(line.effort, 'low');
  });
  it('a dry run and --check say when an effort is ignored', () => {
    const f = fixture({ harness: 'grok-build', model: 'g', provider: 'xai', rung: 'standard', when: 'x', effort: 'high' });
    for (const argv of [dry, ['--check', 'doctor']]) {
      const r = f.run(argv);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.match(r.stdout + r.stderr, /takes no effort/);
    }
  });
});

describe('shipped doctor rows', () => {
  it('every Claude Code doctor row sits above the middle of the harness\'s levels', () => {
    const rows = shipped.roles.doctor.filter((r) => r.harness === 'claude-code');
    const { levels } = claude.effort;
    assert.ok(rows.length > 0);
    for (const r of rows) assert.ok(levels.indexOf(r.effort) > (levels.length - 1) / 2, `${r.model}: ${r.effort}`);
  });
  it('a Codex doctor starts above the effort of a Codex builder', () => {
    const doctor = shipped.roles.doctor.find((r) => r.harness === 'codex');
    const builder = shipped.roles.shipwright.find((r) => r.harness === 'codex');
    const rank = (row, role) => codex.effort.levels.indexOf(core.effortUsed(codex, row, role));
    assert.ok(rank(doctor, 'doctor') > rank(builder, 'shipwright'));
  });
});

describe('a doctor no stronger than the ticket\'s builder', () => {
  const warn = /dispatch: warning: .*no stronger/;
  const cases = [
    ['same model and effort', cl({ effort: 'high' }), build({ effort: 'high' }), true],
    ['same model, lower effort', cl({ effort: 'medium' }), build({ effort: 'high' }), true],
    ['same model, neither effort known', cl(), build(), true],
    ['same model, higher effort', cl({ effort: 'xhigh' }), build({ effort: 'high' }), false],
    ['another model', cl({ model: 'sonnet' }), build({ effort: 'high' }), false],
    ['another ticket\'s builder', cl(), build({ ticket: 'docs/plans/feat/issues/28-other.md' }), false],
    ['a Codex row left at the build set\'s medium', cx(), build({ model: 'gpt-x', provider: 'openai', harness: 'codex', effort: 'medium' }), true],
    ['the stronger of two builds counts', cl({ effort: 'high' }), [...build({ effort: 'xhigh' }), ...build({ effort: 'low' }, 'b2')], true],
  ];
  const real = ['doctor', '27', '--workspace', 'w1'];
  // Each quiet case first shows the warning it must not print, so none passes on a dispatch that never warns.
  const control = () => assert.match(fixture(cl(), { log: build() }).run(dry).stderr, warn);
  for (const [what, row, log, warns] of cases) {
    it(`${what}: ${warns ? 'warns and still starts' : 'no warning'}`, () => {
      if (!warns) control();
      const f = fixture(row, { log });
      const r = f.run([...real, '--cwd', f.tree]);
      assert.equal(r.status, 0, r.stderr);
      (warns ? assert.match : assert.doesNotMatch)(r.stderr, warn);
      assert.equal(f.herdr().filter((a) => a[0] === 'pane' && a[1] === 'run').length, 1);
      const lines = readFileSync(f.logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.callee === 'doctor');
      assert.ok(lines.length > 0 && !lines.some((l) => /^(failed|refused)/.test(l.result ?? '')));
    });
  }
  it('a builder with no recorded effort is unknown, never read as lower', () => {
    const r = fixture(cl({ effort: 'xhigh' }), { log: build() }).run(dry);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, warn);
    assert.match(r.stderr, /dispatch: note: .*builder's effort is not recorded/);
  });
  it('another role gets no such warning', () => {
    control();
    const r = fixture(cl(), { log: build() }).run(['cook', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, warn);
  });
});

describe('the order is written down', () => {
  for (const file of ['doctor.md', 'README.md']) {
    it(`${file}: effort, then a stronger model, then a different model, said in one line`, () => {
      const line = readFileSync(join(KIT, 'docs/agents/roles', file), 'utf8').split('\n').find((l) => /higher effort/i.test(l)) ?? '';
      assert.match(line, /higher effort.*stronger model.*different model/i);
      assert.match(line, /in one line/);
    });
  }
});
