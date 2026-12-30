// v1 250: a shipwright never starts in the main checkout, and dispatch.md gives a start line each harness's own rules accept.
// The shipped adapters are used as they are. Only the harness commands and Herdr are stand-ins.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, createScratchRepo } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';
import { checkCommand } from '../kit/adapters/claude-code/command-shape.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts/dispatch.mjs');
const TICKET = 'docs/plans/feat/issues/27-thing.md';
const ADAPTERS = readdirSync(join(KIT, 'adapters'))
  .filter((d) => existsSync(join(KIT, 'adapters', d, 'adapter.json')))
  .map((d) => JSON.parse(readFileSync(join(KIT, 'adapters', d, 'adapter.json'), 'utf8')));
const BUILDERS = ADAPTERS.filter((a) => !a.cloneLimits);
const ROLES = ['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'];

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|HERDR|NAKAMA|DISPATCH)_/.test(k)));
const git = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();

// A main checkout on trunk with the shipped adapters and one row per harness, a linked worktree and a second clone.
function fixture() {
  const root = makeTempRoot('nakama-folder-');
  const beside = (name) => join(root, '..', name);
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  cpSync(join(KIT, 'adapters'), join(root, 'docs/agents/adapters'), { recursive: true });
  const settings = 'adapters/claude-code/statusline-settings.json';
  cpSync(join(KIT, settings), join(root, 'scripts', settings));
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  mkdirSync(join(root, 'sub'));
  const row = (a) => ({ harness: a.harness, model: `${a.harness}-m`, provider: a.providers[0], rung: 'trial', when: 'x' });
  const claude = row(ADAPTERS.find((a) => a.harness === 'claude-code'));
  const roles = Object.fromEntries(ROLES.map((r) => [r, [claude]]));
  roles.shipwright = BUILDERS.map(row);
  roles.swordsman = [{ ...claude, reviews: [...new Set(BUILDERS.flatMap((a) => a.providers))] }];
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify({ roles, calls: {} }));
  writeFileSync(join(root, TICKET), '# 27\n');
  writeFileSync(join(root, 'sub/file.txt'), 'x\n');
  writeFileSync(join(root, '.nakama.conf'), 'main_branch=trunk\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const linked = beside('linked');
  const clone = beside('clone');
  git(root, 'worktree', 'add', '-q', '-b', 'linked', linked);
  git(root, 'clone', '-q', root, clone);
  const bin = beside('bin');
  const home = beside('home');
  mkdirSync(bin);
  mkdirSync(home);
  for (const a of BUILDERS) writeFileSync(join(bin, a.start.command), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const log = beside('herdr.log');
  const herdr = beside('herdr.mjs');
  writeFileSync(herdr, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const step = a.slice(0, 2).join(' ');
if (step === 'pane list') console.log(JSON.stringify({ result: { panes: [] } }));
else if (step === 'agent list') console.log(JSON.stringify({ result: { agents: [] } }));
else if (step === 'tab create') console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));
else console.log('{}');
`, { mode: 0o755 });
  const run = (argv, { from = root } = {}) => spawnSync('node', [DISPATCH, ...argv, '--workspace', 'w1'], { encoding: 'utf8', cwd: from,
    env: { ...cleanEnv(), HOME: home, PATH: `${bin}:${process.env.PATH}`, DISPATCH_REPO_ROOT: from, DISPATCH_HERDR: herdr, DISPATCH_AGENT_WAIT_MS: '500', DISPATCH_TRUST_WAIT_MS: '50' } });
  const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { root, linked, clone, beside, run, herdrCalls: () => lines(log), calls: () => lines(join(root, '.git/calls.jsonl')) };
}

const build = (harness, ...rest) => ['shipwright', '27', '--harness', harness, ...rest];
const startedIn = (f) => {
  const call = f.herdrCalls().find((c) => c[0] === 'tab' && c[1] === 'create');
  return call?.[call.indexOf('--cwd') + 1];
};
const bothWaysOut = (text) => {
  const line = text.split('\n').filter((l) => l.includes('needs a linked worktree'));
  assert.equal(line.length, 1, text);
  assert.ok(line[0].includes('--cwd <worktree>'), text);
  assert.ok(line[0].includes('--worktree <new-branch> --cwd <new-folder>'), text);
};

describe('a shipwright start in the main checkout', () => {
  for (const { harness } of BUILDERS) {
    it(`is refused on ${harness} before anything is made: the root, a subfolder, a link to it and a feature branch`, () => {
      const f = fixture();
      const link = f.beside('link');
      symlinkSync(f.root, link);
      const worktrees = git(f.root, 'worktree', 'list');
      const refuse = (argv, opts) => {
        const before = f.calls().length;
        const r = f.run(build(harness, ...argv), opts);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        bothWaysOut(r.stderr);
        const added = f.calls().slice(before);
        assert.equal(added.length, 1, 'one line, as other failed calls');
        assert.match(added[0].result, /^failed: .*needs a linked worktree/);
      };
      refuse([]);
      refuse(['--cwd', 'sub']);
      refuse(['--cwd', link]);
      refuse(['--cwd', f.root], { from: f.linked });
      git(f.root, 'checkout', '-q', '-b', 'feature');
      refuse([]);
      assert.deepEqual(f.herdrCalls(), [], 'no pane');
      assert.ok(!existsSync(join(f.root, '.git/briefs')), 'no brief');
      assert.equal(git(f.root, 'worktree', 'list').replace('[feature]', '[trunk]'), worktrees, 'no worktree');
    });

    it(`warns in a dry run on ${harness} and still prints the start line`, () => {
      const f = fixture();
      const r = f.run(build(harness, '--dry-run'));
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /^dispatch: warning: .*needs a linked worktree/m);
      bothWaysOut(r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.cwd, f.root);
      assert.ok(out.command.includes(`${harness}-m`), out.command);
      assert.deepEqual(f.calls(), []);
      const quiet = f.run(build(harness, '--dry-run', '--cwd', f.linked));
      assert.equal(quiet.status, 0, quiet.stderr);
      assert.doesNotMatch(quiet.stderr, /linked worktree/);
    });

    it(`goes through on ${harness} with a new or an existing worktree`, () => {
      const starts = {
        'a new worktree': (f) => [['--worktree', 't-27', '--cwd', f.beside('new')], f.beside('new')],
        'an existing worktree': (f) => [['--cwd', f.linked], f.linked],
        'called from a worktree': (f) => [[], f.linked, { from: f.linked }],
      };
      for (const [what, start] of Object.entries(starts)) {
        const f = fixture();
        const [argv, folder, opts] = start(f);
        const r = f.run(build(harness, ...argv), opts);
        assert.equal(startedIn(f), folder, `${what}: ${r.stdout}${r.stderr}`);
        assert.doesNotMatch(r.stderr, /needs a linked worktree/, what);
      }
    });
  }

  // An adapter with a build profile takes only a linked worktree, which its own check says.
  for (const { harness } of BUILDERS.filter((a) => !a.buildProfile)) {
    it(`goes through on ${harness} with --clone and in another clone`, () => {
      const fresh = fixture();
      const r = fresh.run(build(harness, '--clone', '--cwd', fresh.beside('fresh')));
      assert.equal(startedIn(fresh), fresh.beside('fresh'), r.stdout + r.stderr);
      const other = fixture();
      const r2 = other.run(build(harness, '--cwd', other.clone));
      assert.equal(startedIn(other), other.clone, r2.stdout + r2.stderr);
    });
  }

  it('leaves every other role as it was (a guard)', () => {
    for (const role of ROLES.filter((r) => r !== 'shipwright')) {
      const f = fixture();
      const r = f.run([role, '27', '--brief', TICKET]);
      assert.equal(startedIn(f), f.root, `${role}: ${r.stdout}${r.stderr}`);
      assert.doesNotMatch(r.stderr, /needs a linked worktree/, role);
    }
  });
});

const DOC = readFileSync(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
const SECTION = DOC.split('\n## The guarded start line\n')[1].split('\n## ')[0];

// What each harness's own guard or rule says about a coordinator's command, in an installed repo at `root`.
const ACCEPTS = {
  'claude-code': () => (command) => checkCommand(command).ok,
  codex: (t, root) => {
    for (const [from, to] of [
      ['scripts/guardrail-config.mjs', 'scripts'], ['scripts/staffing.mjs', 'scripts'],
      ['adapters/codex/user-rules.mjs', 'scripts/adapters/codex'],
      ['adapters/codex/adapter.json', 'docs/agents/adapters/codex'], ['adapters/codex/coordinate.mjs', 'docs/agents/adapters/codex'],
    ]) cpSync(join(KIT, from), join(root, to, from.split('/').at(-1)));
    writeFileSync(join(root, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    execFileSync(process.execPath, ['docs/agents/adapters/codex/coordinate.mjs'],
      { cwd: root, env: { ...cleanEnv(), CODEX_HOME: join(root, 'no-home'), PATH: `${root}:${process.env.PATH}` } });
    const rules = [...readFileSync(join(root, '.nakama/codex-coordinate/.codex/rules/nakama.rules'), 'utf8')
      .matchAll(/^prefix_rule\(pattern=(\[.*\]), decision="(\w+)"\)$/gm)].map((m) => ({ words: JSON.parse(m[1]), decision: m[2] }));
    return (command) => {
      const hits = rules.filter(({ words }) => words.every((w, i) => command.split(' ')[i] === w));
      return hits.length > 0 && hits.every((h) => h.decision === 'allow');
    };
  },
  pi: async (t, root) => {
    let call;
    const guard = await import(pathToFileURL(join(KIT, 'adapters/pi/coordinate-guard.ts')).href);
    guard.default({ on: (event, handler) => { if (event === 'tool_call') call = handler; } });
    return async (command) => !(await call({ toolName: 'bash', input: { command } }, { cwd: root }))?.block;
  },
  'grok-build': (t, root, adapter) => {
    const rules = adapter.toolSets.coordinate.flatMap((a) => /^Bash\((.*) \*\)$/.exec(a)?.[1] ?? []);
    return (command) => rules.some((r) => command.startsWith(`${r} `));
  },
  agy: (t, root, adapter) => {
    const settings = adapter.toolSets.coordinate[adapter.toolSets.coordinate.indexOf('--settings') + 1];
    const rules = JSON.parse(settings).permissions.allow.flatMap((a) => /^command\((.*)\)$/.exec(a)?.[1] ?? []);
    return (command) => rules.some((r) => command === r || command.startsWith(`${r} `));
  },
};

describe('dispatch.md: the start line', () => {
  for (const adapter of ADAPTERS) {
    it(`gives ${adapter.name} a form its own guard accepts`, async (t) => {
      const repo = createScratchRepo();
      t.after(repo.cleanup);
      const root = realpathSync(repo.dir);
      const bullets = [...SECTION.matchAll(/^- \*\*(.+?):\*\* (.*)$/gm)].filter((m) => m[1].split(/, | and /).includes(adapter.name));
      assert.equal(bullets.length, 1, `one line for ${adapter.name}`);
      const forms = [...bullets[0][2].matchAll(/`(node [^`]*)`/g)].map((m) => m[1]);
      for (const script of ['dispatch', 'land']) assert.ok(forms.some((c) => c.endsWith(`scripts/${script}.mjs ...`)), `${script}: ${forms}`);
      assert.ok(ACCEPTS[adapter.harness], `no guard reader for ${adapter.harness}`);
      const accepts = await ACCEPTS[adapter.harness](t, root, adapter);
      for (const form of forms) {
        const command = form.replaceAll('<root>', root).replace('...', 'shipwright 27 --worktree t-27 --cwd ../t-27');
        assert.equal(await accepts(command), true, command);
      }
    });
  }

  it('the synopsis has --worktree and says dispatch and land are not on PATH', () => {
    const [synopsis, after] = DOC.split('```bash\n')[1].split('\n```\n');
    assert.match(synopsis.split('\n')[0], /\[--clone \[--branch NAME\] \| --worktree BRANCH\]/);
    assert.ok(after.trimStart().startsWith('On these pages `dispatch` and `land` are short for `node scripts/dispatch.mjs` and `node scripts/land.mjs`; there is no such command on PATH.'));
  });

  it('names the characters the pi guard refuses, and it does refuse each', async (t) => {
    const line = SECTION.split('\n').find((l) => l.includes('--log-result') && l.includes("pi's guard"));
    assert.ok(line, 'the pi line');
    assert.ok(line.includes('`( ) ; & | < > $`') && line.includes('a backslash') && line.includes('backticks'), line);
    const accepts = await ACCEPTS.pi(t, REPO_ROOT);
    for (const c of ['(', ')', ';', '&', '|', '<', '>', '$', '\\', '`']) {
      assert.equal(await accepts(`node scripts/dispatch.mjs --log-result 27 shipwright "DONE ${c}"`), false, c);
    }
  });
});
