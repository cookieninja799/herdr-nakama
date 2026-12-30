import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, chmodSync } from 'node:fs';
import path, { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildStartCommand, launchProblems, sessionSettings } from '../kit/scripts/dispatch-core.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempDir, makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');
const shipped = JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));
const grok = JSON.parse(readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8'));
const claude = JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8'));

const fixtureAdapter = (o = {}) => ({
  harness: 'fixt', name: 'Fixture', subagents: false,
  start: { command: 'node', args: ['--backend', '{backend}', '--model', '{model}', '{toolset}', '{prompt}'] },
  instructions: { file: 'AGENTS.md' }, skillsDir: '.fixt/skills',
  guard: 'start-line',
  toolSets: { 'read-only': ['--ro'], review: ['--rv'], build: ['--bld', 'x'], coordinate: ['--coord'] },
  trust: { kind: 'none', checkedVersion: '1.0.0' },
  providers: ['fixtco'],
  ...o,
});
const row = (o = {}) => ({ harness: 'fixt', model: 'm-1', provider: 'fixtco', rung: 'trial', backend: 'bk', when: 'x', ...o });

describe('buildStartCommand with a role (pure)', () => {
  it('fills {toolset} with the build arguments and {backend} from the row', () => {
    const c = buildStartCommand(fixtureAdapter(), row(), 'go', 'shipwright');
    assert.deepEqual(c.args, ['--backend', 'bk', '--model', 'm-1', '--bld', 'x', 'go']);
  });
  it('fills coordinate for the navigator and helmsman', () => {
    for (const role of ['navigator', 'helmsman']) {
      assert.deepEqual(buildStartCommand(fixtureAdapter(), row(), 'go', role).args.slice(4), ['--coord', 'go']);
    }
  });
  it('an empty tool set leaves no argument behind', () => {
    const a = fixtureAdapter({ toolSets: { build: [] } });
    assert.deepEqual(buildStartCommand(a, row(), 'go', 'sniper').args, ['--backend', 'bk', '--model', 'm-1', 'go']);
  });
  it('without a role the old behaviour holds: an unfilled token is refused', () => {
    assert.throws(() => buildStartCommand(fixtureAdapter(), row(), 'go'), /\{toolset\}/);
  });
  it('puts a row effort right after the tool set, and nothing without one', () => {
    const a = fixtureAdapter({ effort: { args: ['--think={effort}'], levels: ['low', 'high'] } });
    const plain = ['--backend', 'bk', '--model', 'm-1', '--bld', 'x', 'go'];
    assert.deepEqual(buildStartCommand(a, row(), 'go', 'doctor').args, plain);
    assert.deepEqual(buildStartCommand(a, row({ effort: 'high' }), 'go', 'doctor').args, plain.toSpliced(-1, 0, '--think=high'));
  });
  it('keeps braces in the prompt', () => {
    const c = buildStartCommand(fixtureAdapter(), row(), 'a {b} {toolset}', 'sniper');
    assert.equal(c.args.at(-1), 'a {b} {toolset}');
  });
});

describe('launchProblems (pure): fail closed', () => {
  it('is empty for a whole adapter', () => {
    assert.deepEqual(launchProblems(fixtureAdapter(), row(), 'shipwright'), []);
  });
  it('names the missing field of a half-built adapter', () => {
    const a = fixtureAdapter();
    delete a.trust; delete a.providers;
    const p = launchProblems(a, row(), 'shipwright').join('\n');
    assert.match(p, /half built/);
    assert.match(p, /trust/);
    assert.match(p, /providers/);
  });
  it('names a missing tool set and the file to fix', () => {
    const a = fixtureAdapter({ toolSets: { build: [] } });
    const p = launchProblems(a, row(), 'navigator').join('\n');
    assert.match(p, /no "coordinate" tool set/);
    assert.match(p, /toolSets\.coordinate/);
  });
  it('names a disallowed provider and the allowed list', () => {
    const p = launchProblems(fixtureAdapter(), row({ provider: 'other' }), 'sniper').join('\n');
    assert.match(p, /provider "other"/);
    assert.match(p, /fixtco/);
  });
  it('names a missing backend', () => {
    const p = launchProblems(fixtureAdapter(), row({ backend: undefined }), 'sniper').join('\n');
    assert.match(p, /backend/);
    assert.match(p, /staffing file/);
  });
  it('a hooks adapter with no {toolset} token needs no tool set', () => {
    const hooks = fixtureAdapter({ guard: 'hooks', toolSets: undefined, start: { command: 'node', args: ['{model}', '{prompt}'] } });
    assert.deepEqual(launchProblems(hooks, row(), 'navigator'), []);
  });
});

// Seam: a fixture repo with a stub herdr that logs its calls, and a fake command on PATH.
function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

function fixture({ staffing, adapters }) {
  const root = makeTempRoot('nakama-toolsets-');
  git(root, 'init', '-q');
  mkdirSync(join(root, 'docs/agents/adapters'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  for (const a of adapters) {
    mkdirSync(join(root, 'docs/agents/adapters', a.harness), { recursive: true });
    writeFileSync(join(root, 'docs/agents/adapters', a.harness, 'adapter.json'), JSON.stringify(a));
  }
  const base = join(root, '..', root.split('/').pop());
  const log = `${base}-herdr.log`;
  const herdr = `${base}-herdr.mjs`;
  writeFileSync(herdr, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
if (a[0] === '--machine') a.splice(0, 2);
const ws = a[a.indexOf('--workspace') + 1] ?? 'w1';
if (a[0] === 'machine') process.stdout.write(${JSON.stringify(readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list-profile.tsv'), 'utf8'))});
else if (a[0] === 'pane' && a[1] === 'list') console.log(JSON.stringify({ result: { panes: [] } }));
else if (a[0] === 'tab') console.log(JSON.stringify({ result: { tab: { tab_id: ws + ':t7' }, root_pane: { pane_id: ws + ':p7' } } }));
else if (a[0] === 'agent' && a[1] === 'list') console.log(process.env.STUB_AGENTS ?? '{}');
else if (a[0] === 'agent' && a[1] === 'rename' && process.env.STUB_NO_RENAME) process.exit(1);
else if (a[0] === 'agent' && a[1] === 'get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(herdr, 0o755);
  const bin = `${base}-bin`;
  mkdirSync(bin, { recursive: true });
  for (const c of ['grok', 'fixt-cmd', 'agy', 'pi', 'codex']) {
    writeFileSync(join(bin, c), '#!/bin/sh\n');
    chmodSync(join(bin, c), 0o755);
  }
  return { root, herdr, log, bin };
}

// A builder never starts in the main checkout, so a shipwright start names a linked worktree.
function linkedWorktree(f) {
  git(f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
  git(f.root, 'worktree', 'add', '-q', '--detach', `${f.root}-linked`);
  return `${f.root}-linked`;
}

function run(f, argv) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
  // Only the coordinator cases supply a root, through f.env below.
  delete env.NAKAMA_COORDINATOR_ROOT;
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, HOME: f.root, GROK_HOME: join(f.root, 'grok'), GROK_SANDBOX: f.sandbox ?? '', CODEX_HOME: f.root, ...f.env, DISPATCH_TRUST_WAIT_MS: '1', PATH: `${f.bin}:${process.env.PATH}`, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.herdr },
  });
}
// The shipped Codex read-only set as dispatch fills it: one profile, the claim folder its one write path.
const READ_ONLY = /'permissions\.nakama-read-only-[a-f0-9]{32}=\{extends=\\?":read-only\\?",filesystem=\{[^{}]*\.git\/claims[^,{}]*=[^,{}]*write[^,{}]*\}\}' '-a' 'never'/;
const herdrCalls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n') : []);

const srow = (role, o = {}) => ({ harness: 'fixt', model: 'm-1', provider: 'fixtco', rung: 'trial', backend: 'bk', when: 'x', ...(role === 'swordsman' ? { harness: 'fixt2', provider: 'revco', reviews: ['fixtco', 'nope'] } : {}), ...o });
const staffingFor = (o = {}) => ({
  roles: {
    navigator: [srow('navigator', o.navigator)],
    helmsman: [srow('helmsman')],
    shipwright: [srow('shipwright', o.shipwright)],
    sniper: [srow('sniper')],
    swordsman: [srow('swordsman')],
    musician: [srow('musician')],
    doctor: [srow('doctor')],
    cook: [srow('cook')],
    archaeologist: [srow('archaeologist')],
  },
  calls: shipped.calls,
});
const fixt = (o = {}) => fixtureAdapter({ start: { command: 'fixt-cmd', args: ['--backend', '{backend}', '--model', '{model}', '{toolset}', '{prompt}'] }, ...o });
const fixt2 = () => fixt({ harness: 'fixt2', providers: ['revco'] });
const start = (f, role, extra = []) => run(f, [role, '27', '--workspace', 'w1', '--dry-run', ...extra]);

describe('dispatch builds the guarded start line', () => {
  it('a build role gets the adapter build arguments and the row backend', t => {
    const f = fixture({ staffing: staffingFor(), adapters: [fixt(), fixt2()] });
    // A coordinator running the suite belongs to a different repo from this fixture.
    const previous = process.env.NAKAMA_COORDINATOR_ROOT;
    t.after(() => {
      if (previous === undefined) delete process.env.NAKAMA_COORDINATOR_ROOT;
      else process.env.NAKAMA_COORDINATOR_ROOT = previous;
    });
    process.env.NAKAMA_COORDINATOR_ROOT = REPO_ROOT;
    const r = start(f, 'shipwright');
    assert.equal(r.status, 0, r.stderr);
    const { command } = JSON.parse(r.stdout);
    assert.match(command, /^'fixt-cmd' '--backend' 'bk' '--model' 'm-1' '--bld' 'x' '/);
  });

  it('a navigator and a helmsman start with the coordinate arguments and adapter warning', () => {
    const adapter = fixt({ toolSetWarnings: { coordinate: 'fixture coordinator limit' } });
    const f = fixture({ staffing: staffingFor(), adapters: [adapter, fixt2()] });
    for (const role of ['navigator', 'helmsman']) {
      const r = start(f, role);
      assert.equal(r.status, 0, r.stderr);
      assert.match(JSON.parse(r.stdout).command, /'--coord' '/);
      assert.match(r.stderr, /dispatch: warning: fixture coordinator limit/);
    }
  });

  it('a navigator on an adapter with no coordinate set is refused with no Herdr call', () => {
    const noCoord = fixt({ toolSets: { build: ['--bld'] } });
    const f = fixture({ staffing: staffingFor(), adapters: [noCoord, fixt2()] });
    const r = run(f, ['navigator', '27', '--workspace', 'w1']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no "coordinate" tool set/);
    assert.match(r.stderr, /toolSets\.coordinate/);
    assert.deepEqual(herdrCalls(f), []);
  });

  for (const [what, adapter, staffing, pattern] of [
    ['a half-built adapter', (() => { const a = fixt(); delete a.guard; delete a.trust; return a; })(), staffingFor(), /half built.*guard/s],
    ['a missing tool set', fixt({ toolSets: { 'read-only': ['--ro'] } }), staffingFor(), /no "build" tool set.*toolSets\.build/],
    ['a disallowed provider', fixt(), staffingFor({ shipwright: { provider: 'nope' } }), /provider "nope".*fixtco/],
    ['a missing backend', fixt(), staffingFor({ shipwright: { backend: undefined } }), /needs a \{backend\}.*staffing file/],
  ]) {
    it(`${what} is refused with the fix named and no Herdr call`, () => {
      const f = fixture({ staffing, adapters: [adapter, fixt2()] });
      const r = run(f, ['shipwright', '27', '--workspace', 'w1']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, pattern);
      assert.deepEqual(herdrCalls(f), []);
    });
    it(`--check reports ${what} as a FAIL line`, () => {
      const f = fixture({ staffing, adapters: [adapter, fixt2()] });
      const r = run(f, ['--check', 'shipwright']);
      assert.equal(r.status, 1);
      assert.match(r.stdout, /^FAIL shipwright row 1.*/m);
      assert.match(r.stdout, pattern);
      assert.deepEqual(herdrCalls(f), []);
    });
  }

  it('--check skips provider advice and still shows the row note and warn', () => {
    const staffing = staffingFor({ navigator: { provider: 'fixtco', note: 'a nav note', warn: 'a nav warn' } });
    const f = fixture({ staffing, adapters: [fixt(), fixt2()] });
    const r = run(f, ['--check', 'navigator']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stderr, /do not stack one provider/);
    assert.doesNotMatch(r.stdout, /do not stack one provider/);
    assert.match(r.stdout, /note navigator row 1.*a nav note/);
    assert.match(r.stdout, /warn navigator row 1.*a nav warn/);
  });
});

describe('shipped adapters keep their argv', () => {
  it('Claude Code removes edit and unused tools only for review and read-only roles', () => {
    const start = role => buildStartCommand(claude, { model: 'sonnet' }, 'go', role, 'scripts/adapters').args;
    const model = ['--model', 'sonnet'];
    const tail = ['--settings', 'scripts/adapters/claude-code/statusline-settings.json', 'go'];
    // v1 213: tools a reviewer has no use for. Agent, Bash, Read and Skill stay (the code-review skill needs them).
    const removed = ['Edit', 'Write', 'NotebookEdit', 'Workflow', 'ScheduleWakeup', 'AskUserQuestion', 'ListAgents',
      'ReportFindings', 'Artifact', 'ArtifactComments', 'ArtifactData', 'ArtifactCheck', 'mcp__*'];
    for (const role of ['swordsman', 'archaeologist']) {
      assert.deepEqual(start(role), [...model, '--add-dir', '{claimFolder}', '--disallowedTools', ...removed, ...tail], role);
    }
    for (const role of ['shipwright', 'navigator']) {
      assert.deepEqual(start(role), [...model, ...tail], role);
    }
  });

  const shippedFixture = () => fixture({ staffing: shipped, adapters: [claude, grok] });
  it('preflights Helium by model and launches an agy shipwright with sandboxed build settings', () => {
    const agy = JSON.parse(readFileSync(join(KIT, 'adapters/agy/adapter.json'), 'utf8'));
    const model = 'gemini-helium-medium';
    const f = fixture({ staffing: shipped, adapters: [agy] });
    const select = ['--model', model];
    const check = run(f, ['--check', 'shipwright', ...select]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /ok\s+shipwright row \d+ \(agy gemini-helium-medium\)/);

    const launch = start(f, 'shipwright', select);
    assert.equal(launch.status, 0, launch.stderr);
    const { command } = JSON.parse(launch.stdout);
    assert.doesNotMatch(launch.stderr, /product-file edits are not blocked/);
    const match = command.match(/^'agy' '--model' 'gemini-helium-medium' '--mode' 'accept-edits' '--sandbox' '--settings' '([^']+)' '--prompt-interactive' 'You are the shipwright, /);
    assert.ok(match, command);
    assert.deepEqual(JSON.parse(match[1]), {
      agentMode: 'accept-edits',
      enableTerminalSandbox: true,
      toolPermission: 'proceed-in-sandbox',
      permissions: {
        allow: ['status', 'diff', 'log', 'show', 'add', 'commit', 'rev-parse', 'branch', 'merge-base']
          .map((subcommand) => `command(git ${subcommand})`),
      },
    });
    assert.deepEqual(herdrCalls(f), []);
  });

  it('adds Git directories to the agy build argv only', () => {
    const agy = JSON.parse(readFileSync(join(KIT, 'adapters/agy/adapter.json'), 'utf8'));
    const row = { harness: 'agy', model: 'gemini-helium-medium' };
    const startFor = role => buildStartCommand(agy, row, 'go', role, 'kit/adapters', [], null, 'kit/adapters', ['/git dir', '/objects']).args;
    assert.deepEqual(startFor('shipwright'), ['--model', row.model, ...agy.toolSets.build,
      '--add-dir', '/git dir', '--add-dir', '/objects', '--prompt-interactive', 'go']);
    assert.ok(!startFor('swordsman').includes('--add-dir'));
  });

  for (const branch of ['ticket', 'wave/ticket']) {
    it(`gives a linked Helium builder only the Git directories for ${branch}`, () => {
      const agy = JSON.parse(readFileSync(join(KIT, 'adapters/agy/adapter.json'), 'utf8'));
      const f = fixture({ staffing: shipped, adapters: [agy] });
      const cwd = f.root + ' linked';
      git(f.root, '-c', 'user.name=fixture', '-c', 'user.email=<you@example.com>', 'commit', '--allow-empty', '-qm', 'base');
      git(f.root, 'worktree', 'add', '-qb', branch, cwd);
      const launch = run(f, ['shipwright', '27', '--workspace', 'w1', '--model', 'gemini-helium-medium', '--cwd', cwd]);
      assert.equal(launch.status, 0, launch.stderr);
      const command = herdrCalls(f).map(JSON.parse).find(a => a[0] === 'pane' && a[1] === 'run')[3];
      const common = realpathSync(join(f.root, '.git'));
      const dirs = [git(cwd, 'rev-parse', '--absolute-git-dir'), join(common, 'objects'), join(common, 'logs'),
        join(common, branch === 'ticket' ? 'refs/heads' : 'refs/heads/wave'), join(common, 'claims')];
      assert.deepEqual(Array.from(command.matchAll(/'--add-dir' '([^']+)'/g), m => m[1]), dirs);
      assert.ok(dirs.every(dir => realpathSync(dir) === dir));
      const settings = command.match(/'--sandbox' '--settings' '([^']+)'/)[1];
      const { permissions } = JSON.parse(settings);
      assert.deepEqual(permissions.allow.filter(rule => rule.startsWith('read_file')), [`read_file(${common}/briefs)`]);
      assert.ok(!('deny' in permissions));
    });
  }

  it('a Claude Code row starts with the same argv as before', () => {
    const f = shippedFixture();
    writeFileSync(join(f.bin, 'claude'), '#!/bin/sh\n');
    chmodSync(join(f.bin, 'claude'), 0o755);
    const r = start(f, 'cook');
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).command, /^'claude' '--model' 'haiku' '--settings' 'scripts\/adapters\/claude-code\/statusline-settings\.json' 'You are the cook, /);
  });
  it('a Grok Build review row starts with the sandbox flags in place of {toolset}', () => {
    const f = shippedFixture();
    const r = start(f, 'swordsman', ['--harness', 'grok-build']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).command, /^'grok' '--model' 'grok-4\.7-medium' '--sandbox' 'read-only' 'You are the swordsman/);
  });
  it('the Grok Build adapter defines build as --sandbox workspace, and the README says the network stays open', () => {
    assert.deepEqual(grok.toolSets.build, ['--sandbox', 'workspace']);
    const readme = readFileSync(join(KIT, 'adapters/grok-build/README.md'), 'utf8');
    assert.match(readme, /sandbox leaves network access open|`workspace` sandbox leaves network access open/i);
  });
  it('the shipped Grok shipwright and sniper rows pass dispatch --check and start with the build sandbox', () => {
    const f = shippedFixture();
    for (const role of ['shipwright', 'sniper']) {
      const r = run(f, ['--check', role, '--harness', 'grok-build']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, new RegExp(`ok\\s+${role} row 1 \\(grok-build `));
      const s = start(f, role, ['--harness', 'grok-build']);
      assert.equal(s.status, 0, s.stderr);
      assert.match(JSON.parse(s.stdout).command, /'--sandbox' 'workspace' 'You are the/);
    }
  });
});

for (const harness of ['grok-build', 'pi', 'agy', 'codex']) {
  it(`checks and starts a navigator with the shipped ${harness} coordinate set`, () => {
    const adapter = JSON.parse(readFileSync(join(KIT, 'adapters', harness, 'adapter.json')));
    const navigator = { harness, provider: adapter.providers[0] };
    const staffing = staffingFor({ navigator });
    staffing.roles.helmsman = [srow('helmsman', navigator)];
    const f = fixture({ staffing, adapters: [adapter, fixt(), fixt2()] });
    const check = run(f, ['--check', 'navigator']);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.notDeepEqual(adapter.toolSets.coordinate, adapter.toolSets.build);
    const launch = start(f, 'navigator');
    assert.equal(launch.status, 0, launch.stderr);
    const { command } = JSON.parse(launch.stdout);
    const warning = /agy.*product-file edits are not blocked/;
    if (harness === 'agy') {
      assert.match(launch.stderr, warning);
      const helm = start(f, 'helmsman');
      assert.equal(helm.status, 0, helm.stderr);
      assert.match(helm.stderr, warning);
    } else {
      assert.doesNotMatch(launch.stderr, warning);
    }
    if (harness === 'codex') assert.ok(command.includes(join(realpathSync(f.root), 'docs/agents/adapters/codex/coordinate.mjs')), command);
    if (harness === 'pi') {
      // Guard both coordinator roles against clone trust.
      const helm = start(f, 'helmsman');
      assert.equal(helm.status, 0, helm.stderr);
      for (const line of [command, JSON.parse(helm.stdout).command]) {
        assert.ok(line.includes(join(realpathSync(f.root), 'docs/agents/adapters/pi/coordinate-guard.ts')), line);
        assert.match(line, /--no-approve/);
        assert.doesNotMatch(line, /--trust-kit-clone|clone-trust\.ts|--approve/);
      }
    }
    if (harness === 'grok-build') {
      for (const rule of ['git', 'herdr', 'node scripts/dispatch.mjs', 'node scripts/land.mjs', 'node scripts/crew-status.mjs']) {
        assert.ok(command.includes(`'--allow' 'Bash(${rule} *)'`), command);
      }
    }
  });
}

describe('v1 255 coordinator repository', () => {
  const project = () => fixture({ staffing: staffingFor(), adapters: [fixt(), fixt2()] });
  it('v1 255 refuses another repository before reading its adapters', () => {
    const origin = project();
    const other = project();
    const marker = join(other.root, 'adapter-read');
    const probe = join(other.root, 'observe.cjs');
    writeFileSync(probe, `const fs = require('node:fs');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...args) {
  if (String(file).endsWith('/adapter.json')) fs.writeFileSync(${JSON.stringify(marker)}, 'read');
  return read.call(this, file, ...args);
};`);
    other.env = { NAKAMA_COORDINATOR_ROOT: origin.root, NODE_OPTIONS: '--require=' + JSON.stringify(probe) };
    const result = run(other, ['--check', 'shipwright']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /coordinator.*repository/i);
    assert.equal(existsSync(marker), false);
  });

  it('v1 255 refuses an unverifiable coordinator root', () => {
    const f = project();
    for (const root of ['', join(f.root, 'missing')]) {
      f.env = { NAKAMA_COORDINATOR_ROOT: root };
      const result = run(f, ['--check', 'shipwright']);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /coordinator.*repository/i);
    }
  });

  it('v1 255 guard accepts a linked worktree of the same repository', () => {
    const f = project();
    const linked = linkedWorktree(f);
    const result = run({ ...f, root: linked, env: { NAKAMA_COORDINATOR_ROOT: f.root } }, ['--check', 'shipwright']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /ok\s+shipwright/);
  });
});

describe('Codex rules', () => {
  const adapter = JSON.parse(readFileSync(join(KIT, 'adapters/codex/adapter.json')));
  const deny = 'default_permissions = "sample"\n[permissions.sample]\nextends = ":workspace"\n[permissions.sample.filesystem]\n"/dummy" = "deny"';
  function setup(role, acceptLosses) {
    const staffing = staffingFor();
    Object.assign(staffing.roles[role][0], { harness: 'codex', provider: 'openai', acceptLosses });
    if (role === 'shipwright') staffing.roles.swordsman[0].reviews.push('openai');
    const f = fixture({ staffing, adapters: [adapter, fixt(), fixt2()] });
    writeFileSync(join(f.root, 'config.toml'), deny);
    return f;
  }
  it('v1 255 protects the linked Git metadata even before config.worktree exists', () => {
    const f = setup('shipwright');
    writeFileSync(join(f.root, 'config.toml'), '');
    const cwd = linkedWorktree(f);
    const dir = git(cwd, 'rev-parse', '--absolute-git-dir');
    assert.equal(existsSync(join(dir, 'config.worktree')), false);
    const result = run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', cwd]);
    assert.equal(result.status, 0, result.stderr);
    const command = herdrCalls(f).map(JSON.parse).find(a => a[0] === 'pane' && a[1] === 'run')[3];
    const name = command.match(/'-p' '(nakama-build-[a-f0-9]{32})'/)[1];
    const lines = readFileSync(join(f.root, name + '.config.toml'), 'utf8').split('\n');
    assert.ok(lines.includes(JSON.stringify(dir) + ' = "write"'));
    assert.deepEqual(lines.filter(line => line.endsWith(' = "read"')),
      ['commondir', 'gitdir', 'config.worktree'].map(file => JSON.stringify(join(dir, file)) + ' = "read"'));
  });

  for (const role of ['archaeologist', 'swordsman', 'shipwright']) {
    it(role + ' refuses a denied read before writing the brief', () => {
      const f = setup(role);
      const r = run(f, [role, '27', '--workspace', 'w1', ...(role === 'shipwright' ? ['--cwd', linkedWorktree(f)] : [])]);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /config\.toml.*permissions\.sample\.filesystem.*dummy.*deny/s);
      assert.equal(existsSync(join(f.root, '.git/briefs')), false);
      assert.deepEqual(herdrCalls(f), []);
    });
  }
  const launch = ['archaeologist', '27', '--workspace', 'w1'];
  it('refuses an inherited denied read even when the row accepts the parent name', () => {
    const f = setup('archaeologist', ['permissions.child.extends="sample"']);
    writeFileSync(join(f.root, 'config.toml'), deny.replace('= "sample"', '= "child"\n[permissions.child]\nextends = "sample"'));
    const r = run(f, launch);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /accepted loss permissions\.child\.extends="sample"/);
    assert.match(r.stderr, /would lose permissions\.sample\.filesystem.*dummy.*deny/);
    assert.equal(existsSync(join(f.root, '.git/briefs')), false);
    assert.deepEqual(herdrCalls(f), []);
  });

  it('starts with only trust and TUI settings and an old python3 on PATH', () => {
    const f = setup('archaeologist');
    writeFileSync(join(f.bin, 'python3'), '#!/bin/sh\nexit 11\n', { mode: 0o755 });
    writeFileSync(join(f.root, 'config.toml'), '[projects."/sample"]\ntrust_level = "trusted"\n[tui]\n"theme".clock = 12:34\n');
    const r = run(f, launch);
    assert.equal(r.status, 0, r.stderr);
    assert.match(herdrCalls(f).join('\n'), READ_ONLY);
  });

  it('reports the same uncertain key on check and start without leaking values', () => {
    const f = setup('archaeologist');
    writeFileSync(join(f.root, 'config.toml'), 'model = "private-value"\nprofile = "secret-value"');
    for (const args of [['--check', 'archaeologist'], launch]) {
      const r = run(f, args);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /would lose config-uncertain.*line 2.*profile/s);
      assert.doesNotMatch(r.stderr, /private-value|secret-value/);
      assert.equal(existsSync(join(f.root, '.git/briefs')), false);
      assert.deepEqual(herdrCalls(f), []);
    }
  });

  it('checks local losses read-only with an old python3 on PATH', () => {
    for (const accepted of [false, true]) {
      const rule = 'permissions.sample.filesystem."/dummy"="deny"';
      const f = setup('archaeologist', accepted ? [rule] : undefined);
      writeFileSync(join(f.bin, 'python3'), '#!/bin/sh\nexit 11\n', { mode: 0o755 });
      const r = run(f, ['--check', 'archaeologist']);
      assert.equal(r.status, accepted ? 0 : 1, r.stdout + r.stderr);
      assert.ok((r.stdout + r.stderr).includes((accepted ? 'accepted loss ' : 'would lose ') + rule), r.stdout + r.stderr);
      assert.equal(existsSync(join(f.root, '.git/briefs')), false);
      assert.deepEqual(herdrCalls(f), []);
    }
  });

  it('refuses an unparsed protection before starting a pane', () => {
    const f = setup('archaeologist');
    writeFileSync(join(f.root, 'config.toml'), 'clock = 12:34\n["permissions".sample]');
    const r = run(f, launch);
    assert.notEqual(r.status, 0);
    // Refused outright, as for a review: read-only now runs on a permission profile too.
    assert.match(r.stderr, /config\.toml cannot be read, and line 2.*permissions.*may widen/s);
    assert.deepEqual(herdrCalls(f), []);
  });

  it('prints an exact accepted loss, refuses a different one and keeps the same flags', () => {
    const rule = 'permissions.sample.filesystem."/dummy"="deny"';
    const wrong = setup('archaeologist', [rule.replace('dummy', 'other')]);
    assert.match(run(wrong, launch).stderr, /would lose.*dummy/);
    for (const accept of [true, false]) {
      const f = setup('archaeologist', accept ? [rule] : undefined);
      if (!accept) writeFileSync(join(f.root, 'config.toml'), 'model = "sample"');
      const r = run(f, launch);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr.includes('accepted loss ' + rule), accept);
      assert.match(herdrCalls(f).join('\n'), READ_ONLY);
    }
  });

  it('reads the mapped login home before copying a brief', () => {
    const f = setup('archaeologist');
    const target = join(f.root, 'target');
    mkdirSync(target);
    writeFileSync(join(target, 'config.toml'), deny.replace('dummy', 'remote'));
    writeFileSync(join(f.bin, 'ssh'), `#!/bin/sh
case "$5" in git*) exit 1 ;; esac
export HOME="$HOME/target" CODEX_HOME="$CODEX_HOME/target"
exec node --input-type=commonjs -
`, { mode: 0o755 });
    const r = run(f, [...launch, '--machine', 'box-a', '--cwd', '/repo']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /target\/config\.toml.*remote.*deny/);
    assert.doesNotMatch(r.stderr, /dummy/);
    assert.equal(existsSync(join(f.root, '.git/briefs')), false);
  });
});

// v1 277: a Codex review gets one fresh folder it may write to, named by TMPDIR.
describe('Codex review temp folder', () => {
  const adapter = JSON.parse(readFileSync(join(KIT, 'adapters/codex/adapter.json')));
  const review = ['swordsman', '27', '--workspace', 'w1', '--cwd'];
  function setup() {
    const staffing = staffingFor();
    staffing.roles.swordsman = [srow('swordsman', { harness: 'codex', provider: 'openai' })];
    const f = fixture({ staffing, adapters: [adapter, fixt()] });
    // The folders land beside the fixture's repo, so the checkout itself is in the temp folder.
    f.tmp = path.dirname(f.root);
    f.env = { TMPDIR: f.tmp, DISPATCH_AGENT_WAIT_MS: '1' };
    git(f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
    git(f.root, 'worktree', 'add', '-qb', 'ticket', `${f.root}-tree`);
    f.tree = `${f.root}-tree`;
    return f;
  }
  const folders = (f) => fs.readdirSync(f.tmp).filter((n) => n.startsWith('nakama-review-')).map((n) => join(f.tmp, n));
  const logLines = (f) => readFileSync(join(f.root, '.git/calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const calls = (f) => herdrCalls(f).filter(Boolean).map((l) => JSON.parse(l));
  // The words of the last start line, as the pane's shell would split them.
  const words = (f) => [...calls(f).findLast((a) => a[1] === 'run').at(-1).matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1].replaceAll("'\\''", "'"));
  const pathOf = (f) => calls(f).findLast((a) => a.includes('tab') && a.includes('create')).find((w) => w.startsWith('TMPDIR='))?.slice(7);
  function launch(f, extra = []) {
    const r = run(f, [...review, f.tree, ...extra]);
    assert.equal(r.status, 0, r.stderr);
    return r;
  }

  it('starts with a random profile whose write paths are the claim folder and a new private folder, and no sandbox mode', () => {
    const f = setup();
    const seen = [];
    for (const name of ['one', 'two']) {
      launch(f, ['--name', name]);
      const args = words(f);
      const folder = pathOf(f);
      const profile = args.find((a) => a.startsWith('default_permissions=')).match(/^default_permissions="(nakama-review-[a-f0-9]{32})"$/)[1];
      assert.ok(args.includes(`permissions.${profile}={extends=":read-only",filesystem={${JSON.stringify(join(realpathSync(f.root), '.git/claims'))}="write",${JSON.stringify(folder)}="write"}}`), args.join(' '));
      assert.deepEqual(args.slice(args.indexOf('-a'), args.indexOf('-a') + 2), ['-a', 'never']);
      for (const flag of ['-s', '--sandbox']) assert.ok(!args.includes(flag));
      assert.ok(!args.join(' ').includes('sandbox_mode'));
      const stat = fs.lstatSync(folder);
      assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
      assert.equal(stat.mode & 0o777, 0o700);
      assert.equal(realpathSync(folder), folder);
      assert.deepEqual(fs.readdirSync(folder), []);
      assert.equal(path.basename(folder), `nakama-review-${logLines(f).at(-1).id}`);
      assert.ok(!readFileSync(join(f.root, '.git/calls.jsonl'), 'utf8').includes(profile), 'the profile name is not written down');
      seen.push(folder, profile);
    }
    assert.equal(new Set(seen).size, 4, 'a second review shares neither the folder nor the name');
  });

  it('makes the folder private under a loose or a strict umask', () => {
    for (const mask of ['000', '777']) {
      const f = setup();
      const wrapper = join(f.bin, 'node-mask.cjs');
      // Only the folder-making child runs under this mask: 777 would break every other file of the start.
      writeFileSync(wrapper, `const cp = require('node:fs'); const mk = cp.mkdirSync;
cp.mkdirSync = (p, o) => { if (!String(p).includes('nakama-review-')) return mk(p, o); const old = process.umask(0o${mask}); try { return mk(p, o); } finally { process.umask(old); } };`);
      f.env.NODE_OPTIONS = `--require ${wrapper}`;
      launch(f);
      assert.equal(fs.lstatSync(pathOf(f)).mode & 0o777, 0o700, mask);
    }
  });

  it('refuses the start when the folder cannot be made', () => {
    const f = setup();
    // The checks before the folder need no temp folder, so only the folder's own step meets the missing one.
    const missing = join(f.tmp, 'missing');
    const wrapper = join(f.bin, 'no-temp.cjs');
    writeFileSync(wrapper, `if (process.argv.includes('-')) process.env.TMPDIR = ${JSON.stringify(missing)};`);
    f.env.NODE_OPTIONS = `--require ${wrapper}`;
    const r = run(f, [...review, f.tree]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /cannot make the review's temp folder.*Nothing was started/);
    assert.ok(!calls(f).some((a) => a[0] === 'tab'));
    assert.match(logLines(f).at(-1).result, /^failed: cannot make the review's temp folder/);
  });

  it('refuses a temp folder inside a checkout or the Git directory', () => {
    for (const inside of ['root', 'tree', 'git']) {
      const f = setup();
      const dir = { root: join(f.root, 'tmp'), tree: join(f.tree, 'tmp'), git: join(f.root, '.git/tmp') }[inside];
      mkdirSync(dir);
      const wrapper = join(f.bin, 'inside.cjs');
      writeFileSync(wrapper, `if (process.argv.includes('-')) process.env.TMPDIR = ${JSON.stringify(dir)};`);
      f.env.NODE_OPTIONS = `--require ${wrapper}`;
      const r = run(f, [...review, f.tree]);
      assert.equal(r.status, 1, inside);
      assert.match(r.stderr, /temp folder.*inside.*checkout or Git directory/, inside);
      assert.deepEqual(fs.readdirSync(dir), [], inside);
      assert.ok(!calls(f).some((a) => a[0] === 'tab'));
    }
  });

  it('refuses a user or project file that could widen the review, whatever the row accepts', () => {
    for (const where of ['user', 'project']) {
      const f = setup();
      const staffingFile = join(f.root, 'docs/agents/staffing.json');
      const staffing = JSON.parse(readFileSync(staffingFile, 'utf8'));
      staffing.roles.swordsman[0].acceptLosses = ['config-uncertain', 'sandbox_mode="danger-full-access"'];
      writeFileSync(staffingFile, JSON.stringify(staffing));
      const file = where === 'user' ? join(f.root, 'config.toml') : join(f.tree, '.codex/config.toml');
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'sandbox_mode = "danger-full-access"');
      const r = run(f, [...review, f.tree]);
      assert.equal(r.status, 1, where);
      assert.match(r.stderr, /config\.toml sets sandbox_mode/, where);
      assert.deepEqual([folders(f), herdrCalls(f)], [[], []], where);
    }
  });

  it('checks the project file a new review clone will hold', () => {
    const f = setup();
    mkdirSync(join(f.tree, '.codex'));
    writeFileSync(join(f.tree, '.codex/config.toml'), 'sandbox_mode = "danger-full-access"');
    git(f.tree, 'add', '.');
    git(f.tree, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'widen');
    const clone = join(f.tmp, 'clone');
    const r = run(f, [...review, clone, '--clone', '--branch', 'ticket']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /config\.toml sets sandbox_mode.*left behind/s);
    assert.equal(existsSync(clone), true);
    assert.deepEqual([folders(f), herdrCalls(f)], [[], []]);
  });

  it('removes the folder with its call, and only once the pane is closed', () => {
    const f = setup();
    launch(f);
    const [folder] = folders(f);
    writeFileSync(join(folder, 'left'), 'x');
    const { pane, agent, name } = logLines(f).at(-1);
    const close = (...extra) => run(f, ['--log-result', '27', 'swordsman', `NEEDS swordsman ${name}: q`, ...extra]);
    f.env.STUB_AGENTS = JSON.stringify({ result: { agents: [{ pane_id: pane, name: agent }] } });
    assert.equal(close('--dry-run').status, 0);
    assert.ok(existsSync(folder), 'a dry run removes nothing');
    const r = close();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /closed pane.*removed the review's temp folder/s);
    assert.equal(existsSync(folder), false);
  });

  it('keeps the folder of a pane that stays open, and says who removes it', () => {
    const f = setup();
    launch(f);
    const [folder] = folders(f);
    const { name } = logLines(f).at(-1);
    const r = run(f, ['--log-result', '27', 'swordsman', `NEEDS swordsman ${name}: q`, '--keep-pane']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(folder));
    assert.ok(r.stdout.includes(`kept the review's temp folder ${folder}`), r.stdout);
  });

  it('never removes a path that is not this call\'s own folder', () => {
    const f = setup();
    launch(f);
    const { id, name } = logLines(f).at(-1);
    const [folder] = folders(f);
    const other = join(f.tmp, 'nakama-review-other');
    mkdirSync(other);
    fs.rmdirSync(folder);
    fs.symlinkSync(other, folder);
    f.env.STUB_AGENTS = JSON.stringify({ result: { agents: [] } });
    const r = run(f, ['--log-result', '27', 'swordsman', `NEEDS swordsman ${name}: q`]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /could not remove the review's temp folder/);
    assert.ok(existsSync(other));
    // A record that was changed to name another folder removes nothing either.
    writeFileSync(join(f.root, '.git/review-folders', id), other);
    launch(f, ['--name', 'again']);
    const next = logLines(f).at(-1);
    writeFileSync(join(f.root, '.git/review-folders', next.id), other);
    assert.equal(run(f, ['--log-result', '27', 'swordsman', 'NEEDS swordsman again: q']).status, 0);
    assert.ok(existsSync(other));
  });

  it('removes the folder of a start that fails before the harness runs', () => {
    const f = setup();
    writeFileSync(f.herdr, readFileSync(f.herdr, 'utf8').replace("else if (a[0] === 'tab')", "else if (a[0] === 'tab') process.exit(1);\nelse if (a[0] === 'tab')"));
    const r = run(f, [...review, f.tree]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /herdr tab create failed/);
    assert.match(r.stdout, /removed the review's temp folder/);
    assert.deepEqual(folders(f), []);
  });

  it('keeps the folder when the start fails with the harness already running', () => {
    const f = setup();
    f.env.STUB_NO_RENAME = '1';
    const r = run(f, [...review, f.tree]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /agent name .* was not set/);
    assert.match(r.stdout, /kept the review's temp folder/);
    assert.equal(folders(f).length, 1);
  });

  it('makes the folder on the machine that runs a mapped review, and removes it there', () => {
    const f = setup();
    const far = join(f.tmp, 'far');
    mkdirSync(far);
    // Login output before the reply must not become part of the path. The rules probe wants a bare reply.
    writeFileSync(join(f.bin, 'ssh'), `#!/bin/sh
case "$5" in
  *--input-type*) export TMPDIR='${far}'; in=$(cat)
    case "$in" in *inspectOnTarget*) ;; *) echo hello ;; esac
    printf '%s' "$in" | node --input-type=commonjs - ;;
  *) exec sh -c "$5" ;;
esac
`, { mode: 0o755 });
    launch(f, ['--machine', 'box-a']);
    const [name] = fs.readdirSync(far);
    assert.match(name, /^nakama-review-[a-f0-9]{16}$/);
    assert.equal(pathOf(f), join(far, name));
    assert.deepEqual(folders(f), []);
    const call = logLines(f).at(-1);
    f.env.STUB_AGENTS = JSON.stringify({ result: { agents: [{ pane_id: call.pane, name: call.agent }] } });
    const r = run(f, ['--log-result', '27', 'swordsman', `NEEDS swordsman ${call.name}: q`]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fs.readdirSync(far), [], r.stdout);
  });

  it('a dry run shows the shape and makes nothing', () => {
    const f = setup();
    const r = run(f, [...review, f.tree, '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).command, /'permissions\.nakama-review-<random>=\{extends=":read-only",filesystem=\{"<claim folder>"="write","<temp folder>"="write"\}\}'/);
    assert.deepEqual(folders(f), []);
  });

  it('gives the other tool sets no folder', () => {
    // Guard: this held before the change.
    const f = setup();
    const staffingFile = join(f.root, 'docs/agents/staffing.json');
    const staffing = JSON.parse(readFileSync(staffingFile, 'utf8'));
    Object.assign(staffing.roles.archaeologist[0], { harness: 'codex', provider: 'openai' });
    writeFileSync(staffingFile, JSON.stringify(staffing));
    const r = run(f, ['archaeologist', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(calls(f).findLast((a) => a[1] === 'run').at(-1), READ_ONLY);
    assert.equal(pathOf(f), undefined);
    assert.deepEqual(folders(f), []);
  });

  it('dispatch.md names the folder and who removes it', () => {
    const doc = readFileSync(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
    const section = doc.split(/^#+ /m).find((part) => part.startsWith('The review temp folder'));
    assert.ok(section);
    assert.match(section, /`nakama-review-<call id>`/);
    assert.match(section, /`--log-result`/);
    const roles = readFileSync(join(KIT, 'docs/agents/roles/README.md'), 'utf8');
    const rule = roles.split('\n').find((line) => line.startsWith("- **The cook's cleanup is narrow.**"));
    assert.match(rule, /removes a leftover `nakama-review-<call id>` folder, only when that call is closed in the log and its pane is gone/);
  });

  // The real sandbox, with no model turn. It cannot run inside another sandbox or without Codex.
  // On Linux Codex leaves a lock folder in its TMPDIR, so the probe gets one that is removed.
  const works = spawnSync('codex', ['sandbox', '-c', 'default_permissions=":read-only"', '--', 'true'],
    { encoding: 'utf8', env: { ...process.env, TMPDIR: makeTempDir('codex-probe-') } }).status === 0;
  it('the real Codex sandbox lets the start line write its folder and nothing else', { skip: works ? false : 'codex sandbox does not run here' }, () => {
    const f = setup();
    launch(f, ['--name', 'one']);
    const args = words(f);
    const folder = pathOf(f);
    launch(f, ['--name', 'two']);
    const second = folders(f).find((dir) => dir !== folder);
    const land = fs.mkdtempSync(join(f.tmp, 'nakama-land-wt-'));
    const home = join(f.tmp, 'codex-home');
    mkdirSync(home);
    // fs.writeSync, not console.log: in the Linux sandbox console.log is lost when stdout is spawnSync's socket.
    const script = `const fs = require('node:fs'), out = {};
for (const dir of JSON.parse(process.argv[1])) { const file = dir + '/nakama-277-probe';
  try { fs.writeFileSync(file, 'x', { flag: 'wx' }); fs.unlinkSync(file); out[dir] = 'written'; } catch (e) { out[dir] = 'refused'; } }
const socket = require('node:net').connect({ host: 'localhost', port: Number(process.argv[2]) });
const end = (net) => { fs.writeSync(1, JSON.stringify({ out, net })); process.exit(); };
socket.on('connect', () => end('on')).on('error', (e) => end(e.code));`;
    const refused = [f.tree, f.root, join(f.root, '.git'), git(f.tree, 'rev-parse', '--absolute-git-dir'), second, land, f.tmp, '/tmp', realpathSync(process.env.HOME)];
    const settings = args.flatMap((a, i) => (a === '-c' && /permissions/.test(args[i + 1]) ? [a, args[i + 1]] : []));
    const r = spawnSync('codex', ['sandbox', ...settings, '--', process.execPath, '-e', script, JSON.stringify([folder, ...refused]), '9'],
      { cwd: f.tree, encoding: 'utf8', env: { ...process.env, CODEX_HOME: home, TMPDIR: folder } });
    assert.equal(r.status, 0, r.stderr);
    const { out, net } = JSON.parse(r.stdout);
    assert.deepEqual(out, { [folder]: 'written', ...Object.fromEntries(refused.map((dir) => [dir, 'refused'])) });
    // A closed local port answers ECONNREFUSED when the network is on.
    assert.match(net, /^(EPERM|EACCES|ENETUNREACH)$/);
  });
});

const agyAdapter = JSON.parse(readFileSync(join(KIT, 'adapters/agy/adapter.json'), 'utf8'));
const buildArgs = agyAdapter.toolSets.build;
const buildTemplate = buildArgs[buildArgs.indexOf('--settings') + 1];

it('adds only the absolute briefs read to build settings and leaves deny inherited', () => {
  const settings = sessionSettings(fs, path, '/shared git', '/unused', agyAdapter.sessionSettings, buildTemplate);
  const original = JSON.parse(buildTemplate);
  original.permissions.allow.push('read_file(/shared git/briefs)');
  assert.deepEqual(settings, original);
  const dir = makeTempRoot('linked-briefs-');
  fs.symlinkSync(dir, join(dir, 'briefs'));
  for (const common of ['/wild*', '/bad)', dir]) {
    assert.throws(() => sessionSettings(fs, path, common, '/unused', agyAdapter.sessionSettings, buildTemplate), /briefs/);
  }
});

it('keeps kit and user denies, replaces allows and fails closed on unreadable user settings', () => {
  const home = makeTempRoot('permissions-');
  const file = join(home, '.gemini/antigravity-cli/settings.json');
  mkdirSync(path.dirname(file), { recursive: true });
  const template = readFileSync(join(KIT, 'adapters/agy/reviewer-settings.json'), 'utf8');
  const prepare = () => sessionSettings(fs, path, '/common', home, agyAdapter.sessionSettings, template);
  const expected = JSON.parse(template);
  expected.permissions.allow.push('read_file(/common/briefs)');
  assert.deepEqual(prepare(), expected);
  const deny = ['command(custom)', 'read_file(secret)'];
  const user = JSON.stringify({ permissions: { allow: ['command(*)'], deny } });
  writeFileSync(file, user);
  expected.permissions.deny.push(...deny);
  assert.deepEqual(prepare(), expected);
  assert.equal(readFileSync(file, 'utf8'), user);
  for (const bad of ['{', '{"permissions":{"deny":"invalid"}}']) {
    writeFileSync(file, bad);
    assert.throws(prepare, /settings.json/);
  }
  fs.unlinkSync(file);
  mkdirSync(file);
  assert.throws(prepare, /settings.json/);
});

for (const layout of ['plain', 'linked', 'linked literal', 'mapped', 'local clone', 'mapped clone']) {
  for (const [role, set] of [['shipwright', 'build'], ['swordsman', 'review'], ['swordsman', 'review-headless'], ['archaeologist', 'read-only']]) {
    const clone = layout.endsWith('clone');
    if (layout === 'linked literal' && set !== 'review') continue;
    if (clone && set === 'review-headless') continue;
    if (layout === 'plain' && set === 'build') continue; // A builder never starts in the main checkout.
    it(`dispatch prepares ${set} settings for a ${layout} row`, () => {
      const headless = set === 'review-headless';
      const remote = layout.startsWith('mapped') && !headless; // Headless rows always run locally.
      const staffing = staffingFor();
      staffing.roles[role] = [srow(role, { harness: 'agy', provider: 'google', lane: 'crew', headless })];
      const adapter = structuredClone(agyAdapter);
      if (set === 'build') staffing.roles.swordsman[0].reviews.push('google');
      const template = 'adapters/agy/reviewer-settings.json';
      if (layout === 'linked literal') adapter.toolSets.review = ['--mode', 'plan', '--settings', 'docs/agents/' + template];
      const kit = JSON.parse(readFileSync(join(KIT, template), 'utf8'));
      adapter.toolSets['read-only'] = ['--mode', 'plan', '--settings', JSON.stringify(kit)];
      const f = fixture({ staffing, adapters: [adapter] });
      fs.copyFileSync(join(KIT, template), join(f.root, 'docs/agents', template));
      const target = remote ? makeTempRoot('mapped-') : f.root;
      git(target, 'init', '-q');
      git(target, '-c', 'user.name=fixture', '-c', 'user.email=<you@example.com>', 'commit', '--allow-empty', '-qm', 'base');
      let cwd = target;
      if (layout.startsWith('linked')) {
        cwd += ' linked';
        git(target, 'worktree', 'add', '-qb', 'ticket', cwd);
        if (layout === 'linked literal') {
          mkdirSync(join(cwd, 'docs/plans/feat/issues'), { recursive: true });
          fs.copyFileSync(join(f.root, 'docs/plans/feat/issues/27-thing.md'), join(cwd, 'docs/plans/feat/issues/27-thing.md'));
        }
      }
      if (clone) {
        cwd = join(target, 'clone');
        git(f.root, '-c', 'user.name=fixture', '-c', 'user.email=<you@example.com>', 'commit', '--allow-empty', '-qm', 'base');
        git(f.root, 'branch', '-M', 'main');
        git(f.root, 'branch', 'ticket');
        writeFileSync(join(f.bin, 'scp'), '#!/bin/sh\ncp "$4" "${5#*:}"\n', { mode: 0o755 });
      }
      if (remote) {
        writeFileSync(join(f.root, '.git/machine-overlay.json'), JSON.stringify({ lanes: { crew: { machine: 'box-a' } } }));
      }
      f.env = { HOME: f.root, TMPDIR: path.dirname(f.root), DISPATCH_AGENT_WAIT_MS: '1' };
      writeFileSync(join(f.bin, 'ssh'), `#!/bin/sh
export HOME="${target}"
case "$5" in
  *--input-type*) exec node --input-type=commonjs - ;;
  *) exec sh -c "$5" ;;
esac
`, { mode: 0o755 });
      const user = join(target, '.gemini/antigravity-cli/settings.json');
      mkdirSync(path.dirname(user), { recursive: true });
      const original = '{"permissions":{"deny":["command(custom)"],"allow":["command(*)"]}}';
      writeFileSync(user, original);
      const output = join(f.root, 'argv');
      writeFileSync(join(f.bin, 'agy'), `#!/bin/sh
printf '%s\\n' "$@" > "${output}"
echo '{"status":"SUCCESS","response":"ok"}'
`);
      const launch = () => run(layout === 'linked literal' ? { ...f, root: cwd } : f, [role, '27', '--workspace', 'w1', '--cwd', cwd,
        ...(clone ? ['--clone', ...(set === 'review' ? ['--branch', 'ticket'] : [])] : []),
        ...(clone && set === 'build' ? [] : ['--brief', 'docs/plans/feat/issues/27-thing.md'])]);
      const result = launch();
      assert.equal(result.status, 0, result.stderr);
      const arg = headless ? readFileSync(output, 'utf8').split('\n')[3]
        : herdrCalls(f).map(JSON.parse).find(a => a.includes('run')).at(-1).match(/'--settings' '([^']+)'/)[1];
      const settings = JSON.parse(arg.startsWith('{') ? arg : readFileSync(arg, 'utf8'));
      const expected = set === 'build' ? JSON.parse(buildTemplate) : kit;
      const briefs = join(clone ? cwd : target, '.git/briefs');
      expected.permissions.allow.push(`read_file(${briefs})`);
      if (!headless) {
        const line = herdrCalls(f).map(JSON.parse).find(a => a.includes('run')).at(-1);
        const brief = line.match(/read your brief at (.*?) and do what/)[1];
        assert.equal(path.dirname(brief), briefs);
        const source = clone && set === 'build' ? '.git/briefs/ticket-27-shipwright.md' : 'docs/plans/feat/issues/27-thing.md';
        assert.equal(readFileSync(brief, 'utf8'), readFileSync(join(f.root, source), 'utf8'));
        if (remote && clone) assert.equal(existsSync(cwd + '.brief.md'), false);
      }
      if (set !== 'build') expected.permissions.deny.push('command(custom)');
      assert.deepEqual(settings, expected);
      assert.equal(readFileSync(user, 'utf8'), original);
      if (set === 'review' && !clone) {
        fs.unlinkSync(user);
        mkdirSync(user);
        const refused = launch();
        assert.notEqual(refused.status, 0);
        assert.match(refused.stderr, /settings.json/);
        assert.equal(herdrCalls(f).map(JSON.parse).filter(a => a.includes('run')).length, 1);
      }
    });
  }
}

describe('Grok sandbox at dispatch', () => {
  function setup(role = 'archaeologist', acceptLosses) {
    const staffing = staffingFor();
    Object.assign(staffing.roles[role][0], { harness: 'grok-build', provider: 'xai', acceptLosses });
    if (role === 'shipwright') staffing.roles.swordsman[0].reviews.push('xai');
    const f = fixture({ staffing, adapters: [grok, fixt(), fixt2()] });
    f.home = join(f.root, 'grok');
    mkdirSync(f.home);
    f.cwd = role === 'shipwright' ? linkedWorktree(f) : f.root;
    f.start = () => run(f, [role, '27', '--workspace', 'w1', '--cwd', f.cwd]);
    return f;
  }

  it('keeps a read-only config on a build', () => {
    const f = setup('shipwright');
    writeFileSync(join(f.home, 'config.toml'), 'sandbox.profile = "read-only"');
    const r = f.start();
    assert.equal(r.status, 0, r.stderr);
    assert.match(herdrCalls(f).join('\n'), /'--sandbox' 'read-only'/);
  });

  it('refuses before writing unless the row accepts the deny loss', () => {
    for (const accepted of [false, true]) {
      const f = setup('archaeologist', accepted ? ['sandbox.deny'] : undefined);
      f.sandbox = 'privateprofile';
      writeFileSync(join(f.home, 'sandbox.toml'), '[profiles.privateprofile]\ndeny = ["private-path"]');
      const r = f.start();
      assert.equal(r.status, accepted ? 0 : 1, r.stderr);
      assert.match(r.stderr, accepted ? /sandbox.toml: accepted loss sandbox.deny/ : /sandbox.toml: would lose sandbox.deny/);
      assert.doesNotMatch(r.stdout + r.stderr, /privateprofile|private-path/);
      if (accepted) assert.match(herdrCalls(f).join('\n'), /'--sandbox' 'read-only'/);
      else {
        assert.equal(existsSync(join(f.root, '.git/briefs')), false);
        assert.deepEqual(herdrCalls(f), []);
      }
    }
  });

  it('refuses a selected profile named enabled that only the project defines', () => {
    const f = setup('shipwright');
    f.sandbox = 'enabled';
    mkdirSync(join(f.cwd, '.grok'), { recursive: true });
    writeFileSync(join(f.cwd, '.grok/sandbox.toml'), '[profiles.enabled]\ndeny = ["private-path"]');
    const r = f.start();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /\.grok\/sandbox\.toml: would lose sandbox\.deny/);
    assert.deepEqual(herdrCalls(f), []);
  });

  it('starts a role with its own sandbox when the selected profile is named none', () => {
    for (const [role, flag] of [['archaeologist', 'read-only'], ['shipwright', 'workspace']]) {
      const f = setup(role);
      f.sandbox = 'none';
      writeFileSync(join(f.home, 'sandbox.toml'), '[profiles.none]\nextends = "read-only"');
      const r = f.start();
      assert.equal(r.status, 0, r.stderr);
      assert.ok(herdrCalls(f).join('\n').includes(`'--sandbox' '${flag}'`));
      assert.doesNotMatch(herdrCalls(f).join('\n'), /'--sandbox' 'none'/);
    }
  });

  it('starts with a network default in a profile, selected or not', () => {
    for (const sandbox of ['', 'mine']) {
      const f = setup('shipwright');
      f.sandbox = sandbox;
      writeFileSync(join(f.home, 'sandbox.toml'), '[profiles.mine]\nnetwork.default = "deny"');
      const r = f.start();
      assert.equal(r.status, 0, r.stderr);
      assert.ok(herdrCalls(f).join('\n').includes(`'--sandbox' '${sandbox || 'workspace'}'`));
    }
  });

  it('refuses unreadable and malformed files even with accepted losses', () => {
    for (const file of ['config.toml', 'sandbox.toml']) {
      const f = setup('archaeologist', ['sandbox.deny', 'config-uncertain']);
      if (file === 'config.toml') mkdirSync(join(f.home, file));
      else writeFileSync(join(f.home, file), '[profiles.secret');
      const r = f.start();
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(file), r.stderr);
      assert.doesNotMatch(r.stderr, /secret/);
      assert.deepEqual(herdrCalls(f), []);
    }
  });

  it('keeps the default flag without a profile or Python', () => {
    const f = setup();
    writeFileSync(join(f.home, 'config.toml'), '[tui]\ntheme = "dark"');
    writeFileSync(join(f.bin, 'python3'), '#!/bin/sh\nexit 11\n', { mode: 0o755 });
    const r = f.start();
    assert.equal(r.status, 0, r.stderr);
    assert.match(herdrCalls(f).join('\n'), /'--sandbox' 'read-only'/);
  });
});

// An agy pane stops at a prompt for any shell part off the review allow list, joined lines included (v1 407).
describe('an agy review start prompt says how to run commands (v1 407)', () => {
  const allow = JSON.parse(readFileSync(join(KIT, 'adapters/agy/reviewer-settings.json'), 'utf8'))
    .permissions.allow.map((rule) => rule.match(/^command\((.*)\)$/)[1]);
  const rule = `Run one shell command per call: no \`&&\`, no \`;\`, no \`echo\`. Run only these commands: ${allow.join(', ')}. `
    + 'Do not run tests or the check command; report each one as skipped, with the reason.';
  const { reviewPrompt, ...without } = agyAdapter;
  const before = "If the order is unclear";

  function agyFixture(headless) {
    const roles = ['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'cook', 'archaeologist'];
    const staffing = staffingFor();
    for (const role of roles) {
      staffing.roles[role] = [srow(role, { harness: 'agy', provider: 'google', ...(role === 'swordsman' ? { headless, reviews: ['google'] } : {}) })];
    }
    const f = fixture({ staffing, adapters: [agyAdapter] });
    fs.copyFileSync(join(KIT, 'adapters/agy/reviewer-settings.json'), join(f.root, 'docs/agents/adapters/agy/reviewer-settings.json'));
    const cwd = linkedWorktree(f);
    const prompt = (role, adapter) => {
      writeFileSync(join(f.root, 'docs/agents/adapters/agy/adapter.json'), JSON.stringify(adapter));
      const r = start(f, role, ['--cwd', cwd, '--brief', 'docs/plans/feat/issues/27-thing.md']);
      assert.equal(r.status, 0, `${role}: ${r.stderr}`);
      // Each call names its own copy of the brief.
      return JSON.parse(r.stdout).command.match(/'(?:--prompt-interactive|-p)' '([\s\S]*)'$/)[1]
        .replace(/briefs\/[0-9a-f]+\.md/, 'briefs/<id>.md');
    };
    return { roles, prompt };
  }

  for (const [shape, headless] of [['pane', false], ['headless', true]]) {
    it(`a ${shape} review prompt carries the rule and names every command on the allow list`, () => {
      const { prompt } = agyFixture(headless);
      const bare = prompt('swordsman', without);
      assert.equal(prompt('swordsman', agyAdapter), bare.replace(before, `${rule} ${before}`));
    });
  }

  it("no other start's prompt changes", () => {
    const { roles, prompt } = agyFixture(false);
    const changed = roles.filter((role) => prompt(role, agyAdapter) !== prompt(role, without));
    assert.deepEqual(changed, ['swordsman']);
    const others = fs.readdirSync(join(KIT, 'adapters')).filter((h) => h !== 'agy' && existsSync(join(KIT, 'adapters', h, 'adapter.json')))
      .filter((h) => JSON.parse(readFileSync(join(KIT, 'adapters', h, 'adapter.json'), 'utf8')).reviewPrompt !== undefined);
    assert.deepEqual(others, []);
  });
});
