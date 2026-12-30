import { probe, sandboxChoice } from '../kit/adapters/grok-build/user-rules.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';
import { validateAdapter } from '../scripts/adapter.mjs';

const DIR = join(REPO_ROOT, 'kit', 'adapters', 'grok-build');
const adapter = JSON.parse(readFileSync(join(DIR, 'adapter.json'), 'utf8'));

describe('Grok Build adapter', () => {
  it('declares no headless review, and the README says what is missing and when that was checked (v1 94)', () => {
    assert.equal(adapter.toolSets['review-headless'], undefined);
    const part = readFileSync(join(DIR, 'README.md'), 'utf8').split('## No headless review\n')[1]?.split('\n## ')[0] ?? '';
    assert.match(part, /2026-12-25/);
    assert.ok(part.includes('--sandbox'), part);
  });

  it('says whether the harness runs subagents', () => assert.equal(typeof adapter.subagents, 'boolean'));
  it('satisfies the contract', () => assert.deepEqual(validateAdapter(adapter), []));
  it('matches the staffing harness id', () => {
    const staffing = readFileSync(join(REPO_ROOT, 'kit', 'docs', 'agents', 'staffing.json'), 'utf8');
    assert.ok(staffing.includes(`"harness": "${adapter.harness}"`));
  });
  it('reads AGENTS.md directly', () => assert.equal(adapter.instructions.file, 'AGENTS.md'));
  it('is installed through a manifest', () => {
    const m = readFileSync(join(REPO_ROOT, 'kit', 'manifest.d', '50-adapter-grok-build.manifest'), 'utf8');
    for (const f of ['adapter.json', 'README.md']) assert.ok(m.includes(`adapters/grok-build/${f}:`));
  });
  it('documents folder trust for project skills', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    assert.match(doc, /\.agents\/skills.*only in a trusted folder/i);
    assert.doesNotMatch(doc, /\.agents\/skills.*unsupported/i);
  });
  it('cites a source for each fact and names what is unsupported', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    assert.match(doc, /grok --help/);
    assert.match(doc, /docs\.grok\.com\/build\/features\/project-rules/);
    assert.match(doc, /docs\.grok\.com\/build\/features\/skills-plugins-marketplaces/);
    assert.match(doc, /docs\.grok\.com\/build\/features\/hooks/);
    assert.match(doc, /[Uu]nsupported/);
  });
});

describe('sandbox choice on the target', () => {
  const mine = { deny: ['private-path'], restrict_network: true };
  const files = {
    'config.toml': { sandbox: { profile: 'mine' } },
    'sandbox.toml': { profiles: { mine } },
  };
  it('keeps custom workspace limits for a build, names each loss for review', () => {
    assert.deepEqual(sandboxChoice(files, '', 'workspace').args, ['--sandbox', 'mine']);
    const report = sandboxChoice(files, '', 'read-only');
    assert.equal(report.file, 'sandbox.toml');
    assert.deepEqual(report.rules, ['sandbox.deny', 'sandbox.restrict_network']);
    assert.doesNotMatch(JSON.stringify(report), /private-path|mine/);
  });
  it('uses the pin over the environment and never accepts a weaker pin', () => {
    const pinned = { ...files, 'requirements.toml': { sandbox: { profile: 'workspace' } } };
    assert.match(sandboxChoice(pinned, 'minimal', 'read-only').error, /requirements.toml/);
    assert.equal(sandboxChoice(files, 'minimal', 'read-only').args?.[1], 'minimal');
  });

  it('checks project definitions, with user definitions winning a tie', () => {
    const project = { '.grok/sandbox.toml': { profiles: { mine: { extends: 'read-only' } } } };
    const managed = { 'managed_config.toml': files['config.toml'] };
    assert.equal(sandboxChoice({ ...project, ...managed }, '', 'read-only').args?.[1], 'mine');
    assert.ok(sandboxChoice({ ...project, ...files }, '', 'read-only').rules.includes('sandbox.deny'));
  });

  it('compares writes and network independently', () => {
    const custom = overrides => sandboxChoice({
      'sandbox.toml': { profiles: { mine: { ...mine, workspace_write: false, ...overrides } } },
    }, 'mine', 'read-only');
    assert.equal(custom({}).args?.[1], 'mine');
    for (const override of [{ read_write: ['private-path'] }, { restrict_network: false }, { workspace_write: true }]) {
      assert.ok(custom(override).rules.includes('sandbox.deny'));
    }
    assert.deepEqual(sandboxChoice({}, 'strict', 'read-only').rules, ['sandbox.strict']);
    assert.equal(sandboxChoice({}, 'strict', 'workspace').args?.[1], 'strict');
  });

  it('passes the name enabled as a flag only where the flag selects that profile', () => {
    const enabled = { extends: 'read-only', deny: ['private-path'], network: { allow: ['example.com'] } };
    const project = { '.grok/sandbox.toml': { profiles: { enabled } } };
    const required = { 'requirements.toml': { sandbox: { profiles: { enabled } } } };
    for (const files of [project, required]) {
      const report = sandboxChoice(files, 'enabled', 'workspace');
      assert.equal(report.args, undefined);
      assert.equal(report.file, Object.keys(files)[0]);
      assert.deepEqual(report.rules,
        ['sandbox.deny', 'sandbox.network', 'sandbox.restrict_network', 'sandbox.workspace_write']);
    }
    const strict = { '.grok/sandbox.toml': { profiles: { enabled: { extends: 'minimal' } } } };
    assert.deepEqual(sandboxChoice(strict, 'enabled', 'read-only').rules, ['sandbox.minimal']);
    const user = { ...project, 'sandbox.toml': { profiles: { enabled } } };
    assert.deepEqual(sandboxChoice(user, 'enabled', 'workspace').args, ['--sandbox', 'enabled']);
    const pinned = { 'requirements.toml': { sandbox: { profile: 'enabled', profiles: { enabled } } } };
    assert.deepEqual(sandboxChoice(pinned, '', 'workspace').args, ['--sandbox', 'enabled']);
  });

  it('reads a selected profile named none as off, defined or not, from every source', () => {
    const none = { extends: 'read-only', deny: ['private-path'] };
    for (const defined of [{}, { 'sandbox.toml': { profiles: { none } } }, { '.grok/sandbox.toml': { profiles: { none } } }]) {
      for (const required of ['read-only', 'workspace']) {
        assert.deepEqual(sandboxChoice(defined, 'none', required), { file: 'GROK_SANDBOX', rules: [] });
        for (const file of ['config.toml', 'managed_config.toml']) {
          const files = { ...defined, [file]: { sandbox: { profile: 'none' } } };
          assert.deepEqual(sandboxChoice(files, '', required), { file, rules: [] });
        }
        const pinned = { ...defined, 'requirements.toml': { sandbox: { profile: 'none', profiles: { none } } } };
        assert.match(sandboxChoice(pinned, '', required).error, /requirements\.toml/);
      }
    }
  });

  it('accepts a network default, selected or not, and refuses any other value', () => {
    const choose = (value, selected, required) => sandboxChoice({
      'sandbox.toml': { profiles: { mine: { network: { default: value, deny: ['example.com'] } } } },
    }, selected, required);
    for (const value of ['allow', 'deny']) {
      assert.deepEqual(choose(value, '', 'workspace'), { file: 'sandbox', rules: [] });
      assert.deepEqual(choose(value, 'mine', 'workspace').args, ['--sandbox', 'mine']);
      assert.deepEqual(choose(value, 'mine', 'read-only').rules, ['sandbox.network']);
    }
    for (const value of ['maybe', ['allow'], true]) assert.match(choose(value, '', 'workspace').error, /sandbox.toml/);
  });

  it('refuses unknown keys even in an unselected profile and never echoes values', () => {
    const report = sandboxChoice({ 'sandbox.toml': { profiles: { mine: { typo: 'secret' } } } }, '', 'workspace');
    assert.match(report.error, /sandbox.toml/);
    assert.doesNotMatch(report.error, /secret|mine/);
  });
});

describe('the module in an install without the Codex adapter', () => {
  it('loads, keeps an empty setup unchanged and refuses a file it cannot parse', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-grok-rules-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'grok-build'));
    mkdirSync(join(dir, 'home'));
    const module = join(dir, 'grok-build/user-rules.mjs');
    cpSync(new URL('../kit/adapters/grok-build/user-rules.mjs', import.meta.url), module);
    const alone = await import(pathToFileURL(module));
    const source = await alone.probe('build', { args: ['--sandbox', 'workspace'], project: dir, checkout: null });
    const run = () => JSON.parse(spawnSync(process.execPath, ['--input-type=commonjs', '-'],
      { input: source, encoding: 'utf8', env: { ...process.env, GROK_HOME: join(dir, 'home'), GROK_SANDBOX: '' } }).stdout);
    assert.deepEqual(run().rules, []);
    writeFileSync(join(dir, 'home/config.toml'), 'sandbox.profile = "strict"');
    assert.match(run().error, /config\.toml.*codex\/user-rules\.mjs/);
  });

  it('has nothing to check for a tool set with no sandbox flag', async () => {
    assert.equal(await probe('coordinate', { args: ['--permission-mode', 'dontAsk'] }), null);
  });
});

function git(cwd, args, input) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k)));
  const r = spawnSync('git', ['-c', 'user.name=sample', '-c', 'user.email=sample@example.com', ...args],
    { cwd, env, input, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

// A real dispatch of a Grok row on a clone or worktree it makes, up to a fake Herdr's `pane run`.
function startOnNewCheckout(entries, { route = 'clone', role = 'swordsman', config = {},
  sandbox, build, deleteTopic = false, acceptLosses = [] } = {}) {
  const root = makeTempRoot('grok-start-');
  const home = makeTempRoot('grok-home-');
  const folder = join(makeTempRoot('grok-made-'), 'made');
  const herdr = join(makeTempRoot('grok-herdr-'), 'herdr');
  const calls = herdr + '-calls';
  writeFileSync(herdr, `#!/bin/sh
echo "$@" >> '${calls}'
case "$1 $2" in
  'tab create') echo '{"result":{"tab":{"tab_id":"w0:t1"},"root_pane":{"pane_id":"w0:p1"}}}' ;;
  'pane rename') exit 0 ;;
  *) exit 1 ;;
esac
`);
  chmodSync(herdr, 0o755);
  // Dispatch refuses a row whose start command is not on PATH; this one is never run.
  const bin = makeTempRoot('grok-bin-');
  writeFileSync(join(bin, 'grok'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'grok'), 0o755);
  if (deleteTopic) {
    const gitPath = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh
'${gitPath}' "$@" || exit $?
case " $* " in *' clone '*) '${gitPath}' -C '${root}' update-ref -d refs/heads/topic ;; esac
`);
    chmodSync(join(bin, 'git'), 0o755);
  }
  for (const [name, text] of Object.entries(config)) writeFileSync(join(home, name), text);
  const kit = join(REPO_ROOT, 'kit');
  cpSync(join(kit, 'docs/agents'), join(root, 'docs/agents'), { recursive: true });
  for (const harness of ['codex', 'grok-build']) {
    cpSync(join(kit, 'adapters', harness), join(root, 'docs/agents/adapters', harness), { recursive: true });
  }
  if (build) {
    const file = join(root, 'docs/agents/adapters/grok-build/adapter.json');
    const installed = JSON.parse(readFileSync(file, 'utf8'));
    installed.toolSets.build = build;
    writeFileSync(file, JSON.stringify(installed));
  }
  // The kit staffs no Grok scout: add one, for the only route that makes a worktree with a Grok sandbox.
  const staffingFile = join(root, 'docs/agents/staffing.json');
  const staffing = JSON.parse(readFileSync(staffingFile, 'utf8'));
  const { model } = staffing.roles.swordsman.find(row => row.harness === 'grok-build');
  staffing.roles.archaeologist.push({ ...staffing.roles.swordsman.find(row => row.harness === 'grok-build') });
  if (acceptLosses.length) staffing.roles[role].find(row => row.harness === 'grok-build').acceptLosses = acceptLosses;
  writeFileSync(staffingFile, JSON.stringify(staffing));
  writeFileSync(join(root, 'ticket.md'), 'sample');
  git(root, ['init', '-q']);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(root, ['add', '-A']);
  for (const [path, text, mode = '100644'] of entries) {
    const blob = git(root, ['hash-object', '-w', '--stdin'], text);
    git(root, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`]);
  }
  git(root, ['commit', '-qm', 'sample']);
  if (role === 'swordsman') git(root, ['branch', 'topic']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|GROK|HERDR|NAKAMA|DISPATCH)_/.test(k)));
  if (sandbox) env.GROK_SANDBOX = sandbox;
  const made = route === 'clone' ? ['--clone'] : ['--worktree', 'made-branch'];
  if (role === 'swordsman') made.push('--branch', 'topic');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../kit/scripts/dispatch.mjs', import.meta.url)), role,
    'ticket.md', '--harness', 'grok-build', '--model', model, '--caller', 'navigator', '--cwd', folder, ...made], {
    cwd: root, encoding: 'utf8',
    env: { ...env, PATH: `${bin}:${env.PATH}`, GROK_HOME: home, DISPATCH_REPO_ROOT: root, DISPATCH_HERDR: herdr, HERDR_WORKSPACE_ID: 'w0' } });
  const log = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
  return { stderr: r.stderr, folder, root, reachedPane: log.includes('tab create'),
    launch: log.split('\n').find(line => line.startsWith('pane run')) ?? '', calls };
}

// v1 398: a project file the tree does not show under its plain path is still on the new checkout's disk.
const redefined = '[profiles.read-only]\ndeny = ["private-path"]';
const linked = text => [['cfg/sandbox.toml', text], ['.grok', 'cfg', '120000']];
describe('a Grok start on a new checkout', () => {
  for (const [route, role] of [['clone', 'swordsman'], ['clone', 'shipwright'], ['worktree', 'archaeologist']]) {
    for (const [what, text, error] of [
      ['redefines a built-in profile', redefined, /cannot resolve sandbox settings in \.grok\/sandbox\.toml/],
      ['does not parse', '[profiles', /cannot read or parse \.grok\/sandbox\.toml/],
    ]) {
      it(`refuses the ${role} on a new ${route} whose linked .grok holds a file that ${what}`, () => {
        const { stderr, reachedPane, folder } = startOnNewCheckout(linked(text), { route, role });
        assert.match(stderr, error);
        assert.equal(reachedPane, false);
        assert.ok(stderr.includes('left behind') && stderr.includes(folder), stderr);
        assert.doesNotMatch(stderr, /private-path/);
      });
    }
  }

  it('keeps the installed build arguments (guard)', () => {
    for (const build of [['--sandbox', 'strict'], ['--sandbox', 'workspace', '--extra-flag']]) {
      const { launch, stderr } = startOnNewCheckout([], { role: 'shipwright', build });
      assert.ok(launch.includes(build.map(word => `'${word}'`).join(' ')), launch || stderr);
    }
  });

  it('starts even if the source branch disappears after cloning (guard)', () => {
    const { root, launch, stderr } = startOnNewCheckout([], { deleteTopic: true });
    assert.equal(git(root, ['branch', '--list', 'topic']), '');
    assert.match(launch, /'--sandbox' 'read-only'/, stderr);
  });

  const deny = '[profiles.mine]\ndeny = ["private-path"]';
  for (const [route, role] of [['clone', 'swordsman'], ['worktree', 'archaeologist']]) {
    const selected = { route, role, sandbox: 'mine' };
    it(`keeps a compatible profile selected through a link on a ${route}`, () => {
      const { launch, stderr } = startOnNewCheckout(linked('[profiles.mine]\nextends = "read-only"'), selected);
      assert.match(launch, /'--sandbox' 'mine'/, stderr);
    });

    it(`refuses a plain incompatible profile before writing a ${route} or call records (guard)`, () => {
      const { root, folder, calls, stderr } = startOnNewCheckout([['.grok/sandbox.toml', deny]], selected);
      assert.match(stderr, /\.grok\/sandbox\.toml: would lose sandbox\.deny/);
      for (const path of [folder, calls, join(root, '.git/briefs'), join(root, '.git/calls.jsonl')]) {
        assert.equal(existsSync(path), false, path);
      }
    });

    it(`asks the disk about another letter case on a ${route}`, () => {
      for (const path of ['.GROK/sandbox.toml', '.grok/Sandbox.toml']) {
        const { stderr, reachedPane, folder } = startOnNewCheckout([[path, redefined]], { route, role });
        // The case-sensitive path is a guard. Only a disk that opens both cases exposes the original bug.
        const opens = existsSync(join(folder, '.grok/sandbox.toml'));
        if (opens) assert.match(stderr, /cannot resolve sandbox settings in \.grok\/sandbox\.toml/);
        assert.equal(reachedPane, !opens, path + ' ' + stderr);
      }
    });
  }

  it('names the loss in a selected linked profile and refuses before launch', () => {
    const { stderr, reachedPane } = startOnNewCheckout(linked(deny), { sandbox: 'mine' });
    assert.match(stderr, /\.grok\/sandbox\.toml: would lose sandbox\.deny/);
    assert.equal(reachedPane, false);
  });

  it('uses the review flag when the row accepts the linked profile loss', () => {
    const { launch, stderr } = startOnNewCheckout(linked(deny), { sandbox: 'mine', acceptLosses: ['sandbox.deny'] });
    assert.match(launch, /'--sandbox' 'read-only'/, stderr);
  });

  it('reaches its pane with a harmless file, linked or not, or none (guard)', () => {
    const harmless = '[profiles.other]\nextends = "strict"';
    for (const entries of [[], [['.grok/sandbox.toml', harmless]], linked(harmless)]) {
      const { stderr, reachedPane } = startOnNewCheckout(entries);
      assert.equal(reachedPane, true, stderr);
    }
  });

  it('keeps a build on the user\'s own profile, which the second read does not judge as a review (guard)', () => {
    const { stderr, launch } = startOnNewCheckout([], { role: 'shipwright', config: {
      'config.toml': '[sandbox]\nprofile = "mine"',
      'sandbox.toml': '[profiles.mine]\ndeny = ["private-path"]',
    } });
    assert.match(launch, /'--sandbox' 'mine'/, stderr);
    assert.doesNotMatch(stderr, /would lose/);
  });

  it('keeps extra build flags when keeping a compatible user profile', () => {
    const { stderr, launch } = startOnNewCheckout([], {
      role: 'shipwright',
      build: ['--sandbox', 'workspace', '--extra-flag'],
      config: {
        'config.toml': '[sandbox]\nprofile = "mine"',
        'sandbox.toml': '[profiles.mine]\ndeny = ["private-path"]',
      },
    });
    assert.match(launch, /'--sandbox' 'mine' '--extra-flag'/, stderr);
  });
});

// v1 423: a headless Grok Build review runs its sandbox check wherever --sandbox sits
// and preserves the other headless arguments when keeping a compatible user profile.
describe('headless Grok Build review sandbox guard', () => {
  async function runProbe(args, { config = {}, sandbox = '' } = {}) {
    const dir = makeTempRoot('grok-headless-probe-');
    const home = join(dir, 'home');
    mkdirSync(home);
    for (const [name, text] of Object.entries(config)) writeFileSync(join(home, name), text);
    const source = await probe('review-headless', { args, project: dir, checkout: null });
    if (source === null) return null;
    const r = spawnSync(process.execPath, ['--input-type=commonjs', '-'], {
      input: source, encoding: 'utf8',
      env: { ...process.env, GROK_HOME: home, GROK_SANDBOX: sandbox },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  }

  const shapes = [
    ['first', ['--sandbox', 'read-only', '--model', '{model}', '-p', '{prompt}', '--output-format', 'json'],
      ['--sandbox', 'mine', '--model', '{model}', '-p', '{prompt}', '--output-format', 'json']],
    ['middle', ['-p', '{prompt}', '--model', '{model}', '--sandbox', 'read-only', '--output-format', 'json'],
      ['-p', '{prompt}', '--model', '{model}', '--sandbox', 'mine', '--output-format', 'json']],
    ['end', ['-p', '{prompt}', '--model', '{model}', '--sandbox', 'read-only'],
      ['-p', '{prompt}', '--model', '{model}', '--sandbox', 'mine']],
    ['inline', ['-p', '{prompt}', '--sandbox=read-only', '--model', '{model}'],
      ['-p', '{prompt}', '--sandbox=mine', '--model', '{model}']],
  ];

  for (const [where, args, kept] of shapes) {
    const checkTitle = where === 'first'
      ? 'guard: checks an incompatible profile when --sandbox is first'
      : `checks an incompatible profile when --sandbox is ${where}`;
    it(checkTitle, async () => {
      const report = await runProbe(args, {
        sandbox: 'mine',
        config: { 'sandbox.toml': '[profiles.mine]\ndeny = ["private-path"]' },
      });
      assert.ok(report !== null, 'probe skipped --sandbox');
      assert.deepEqual(report.rules, ['sandbox.deny']);
    });

    it(`keeps other headless arguments when keeping a compatible profile and --sandbox is ${where}`, async () => {
      const report = await runProbe(args, {
        sandbox: 'mine',
        config: { 'sandbox.toml': '[profiles.mine]\nextends = "read-only"' },
      });
      assert.ok(report !== null, 'probe skipped --sandbox');
      assert.deepEqual(report.rules, []);
      assert.deepEqual(report.args, kept);
    });
  }

  for (const [what, args] of [
    ['trailing --sandbox alone', ['--sandbox']],
    ['trailing --sandbox after other flags', ['--model', '{model}', '--sandbox']],
    ['--sandbox followed by -p', ['--sandbox', '-p', '{prompt}', '--model', '{model}']],
    ['--sandbox followed by another flag', ['-p', '{prompt}', '--sandbox', '--model', '{model}']],
    ['empty --sandbox=', ['-p', '{prompt}', '--sandbox=', '--model', '{model}']],
    ['--sandbox with empty string', ['-p', '{prompt}', '--sandbox', '', '--model', '{model}']],
    ['--sandbox= followed by a flag-like value', ['-p', '{prompt}', '--sandbox=-p', '--model', '{model}']],
  ]) {
    it(`refuses when sandbox value is missing (${what})`, async () => {
      const report = await runProbe(args, {
        sandbox: 'mine',
        config: { 'sandbox.toml': '[profiles.mine]\nextends = "read-only"' },
      });
      assert.ok(report !== null, 'probe skipped missing --sandbox value');
      assert.match(report.error ?? '', /missing value for --sandbox/);
      assert.equal(report.args, undefined);
    });
  }

  function startHeadlessGrokReview(entries, { shapeArgs, config = {}, sandbox } = {}) {
    const root = makeTempRoot('grok-hl-');
    const home = makeTempRoot('grok-hl-home-');
    const folder = join(makeTempRoot('grok-hl-made-'), 'made');
    const bin = makeTempRoot('grok-hl-bin-');
    const ranFile = join(bin, 'ran.json');
    writeFileSync(join(bin, 'grok'), `#!/bin/sh
${process.execPath} -e 'require("node:fs").writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))' '${ranFile}' "$@"
echo '{"response":"DONE swordsman test: PASS deadbeef"}'
`);
    chmodSync(join(bin, 'grok'), 0o755);
    for (const [name, text] of Object.entries(config)) writeFileSync(join(home, name), text);
    const kit = join(REPO_ROOT, 'kit');
    cpSync(join(kit, 'docs/agents'), join(root, 'docs/agents'), { recursive: true });
    for (const harness of ['codex', 'grok-build']) {
      cpSync(join(kit, 'adapters', harness), join(root, 'docs/agents/adapters', harness), { recursive: true });
    }
    const adapterFile = join(root, 'docs/agents/adapters/grok-build/adapter.json');
    const installed = JSON.parse(readFileSync(adapterFile, 'utf8'));
    installed.toolSets['review-headless'] = {
      headless: true,
      reason: 'test headless grok review',
      args: shapeArgs ?? ['-p', '{prompt}', '--model', '{model}', '--sandbox', 'read-only', '--output-format', 'json'],
      output: { answer: ['response'] },
    };
    writeFileSync(adapterFile, JSON.stringify(installed));
    const staffingFile = join(root, 'docs/agents/staffing.json');
    const staffing = JSON.parse(readFileSync(staffingFile, 'utf8'));
    const row = staffing.roles.swordsman.find(r => r.harness === 'grok-build');
    row.headless = true;
    writeFileSync(staffingFile, JSON.stringify(staffing));
    writeFileSync(join(root, 'ticket.md'), 'sample');
    git(root, ['init', '-q']);
    git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    git(root, ['add', '-A']);
    for (const [path, text, mode = '100644'] of entries) {
      const blob = git(root, ['hash-object', '-w', '--stdin'], text);
      git(root, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`]);
    }
    git(root, ['commit', '-qm', 'sample']);
    git(root, ['branch', 'topic']);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|GROK|HERDR|NAKAMA|DISPATCH)_/.test(k)));
    if (sandbox) env.GROK_SANDBOX = sandbox;
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../kit/scripts/dispatch.mjs', import.meta.url)), 'swordsman',
      'ticket.md', '--harness', 'grok-build', '--model', row.model, '--caller', 'navigator', '--cwd', folder, '--clone', '--branch', 'topic'], {
      cwd: root, encoding: 'utf8',
      env: { ...env, PATH: `${bin}:${env.PATH}`, GROK_HOME: home, DISPATCH_REPO_ROOT: root },
    });
    return { status: r.status, stderr: r.stderr, folder, model: row.model,
      ran: existsSync(ranFile), argv: existsSync(ranFile) ? JSON.parse(readFileSync(ranFile, 'utf8')) : null };
  }

  it('refuses a dispatched headless review with an incompatible profile when --sandbox is not first', () => {
    const { status, stderr, ran, folder } = startHeadlessGrokReview([], {
      sandbox: 'mine',
      config: { 'sandbox.toml': '[profiles.mine]\ndeny = ["private-path"]' },
    });
    assert.notEqual(status, 0);
    assert.match(stderr, /sandbox\.toml: would lose sandbox\.deny/);
    assert.equal(ran, false);
    assert.equal(existsSync(folder), false);
  });

  it('refuses a dispatched headless review on a clone with a broken linked .grok/sandbox.toml', () => {
    const { status, stderr, ran } = startHeadlessGrokReview(linked('[profiles'));
    assert.notEqual(status, 0);
    assert.match(stderr, /cannot read or parse \.grok\/sandbox\.toml.*left behind/);
    assert.equal(ran, false);
  });

  for (const [where, shapeArgs] of [
    ['middle', ['-p', '{prompt}', '--model', '{model}', '--sandbox', 'read-only', '--output-format', 'json']],
    ['first', ['--sandbox', 'read-only', '--model', '{model}', '-p', '{prompt}', '--output-format', 'json']],
  ]) {
    it(`keeps a compatible user profile and preserves -p and --model on a dispatched headless review (--sandbox ${where})`, () => {
      const { status, stderr, ran, argv, model } = startHeadlessGrokReview([], {
        shapeArgs,
        sandbox: 'mine',
        config: { 'sandbox.toml': '[profiles.mine]\nextends = "read-only"' },
      });
      assert.equal(status, 0, stderr);
      assert.equal(ran, true);
      const sandboxAt = argv.indexOf('--sandbox');
      assert.ok(sandboxAt >= 0 && argv[sandboxAt + 1] === 'mine', JSON.stringify(argv));
      const modelAt = argv.indexOf('--model');
      assert.ok(modelAt >= 0 && argv[modelAt + 1] === model, JSON.stringify(argv));
      const promptAt = argv.indexOf('-p');
      assert.ok(promptAt >= 0 && typeof argv[promptAt + 1] === 'string' && argv[promptAt + 1].length > 0, JSON.stringify(argv));
      const formatAt = argv.indexOf('--output-format');
      assert.ok(formatAt >= 0 && argv[formatAt + 1] === 'json', JSON.stringify(argv));
    });
  }

  it('guard: runs a dispatched headless review with installed arguments when no user profile is selected', () => {
    const { status, stderr, ran, argv, model } = startHeadlessGrokReview([]);
    assert.equal(status, 0, stderr);
    assert.equal(ran, true);
    assert.ok(argv.includes('-p') && argv.includes('--model') && argv.includes(model) && argv.includes('--sandbox') && argv.includes('read-only'), JSON.stringify(argv));
  });

  for (const [what, args] of [
    ['two --sandbox flags', ['--sandbox', 'read-only', '--sandbox', 'off', '--model', '{model}', '-p', '{prompt}']],
    ['two inline --sandbox= flags', ['-p', '{prompt}', '--sandbox=read-only', '--sandbox=off', '--model', '{model}']],
    ['--sandbox followed by --sandbox=', ['--sandbox', 'read-only', '--model', '{model}', '--sandbox=off']],
    ['--sandbox= followed by --sandbox', ['--sandbox=read-only', '--model', '{model}', '--sandbox', 'off']],
    ['valid --sandbox followed by trailing --sandbox', ['--sandbox', 'read-only', '--model', '{model}', '--sandbox']],
    ['back-to-back --sandbox flags', ['--sandbox', '--sandbox', 'read-only']],
  ]) {
    it(`refuses duplicate sandbox options before -- (${what})`, async () => {
      const report = await runProbe(args, {
        sandbox: 'mine',
        config: { 'sandbox.toml': '[profiles.mine]\nextends = "read-only"' },
      });
      assert.ok(report !== null, 'probe skipped duplicate --sandbox');
      assert.match(report.error ?? '', /duplicate --sandbox/);
      assert.equal(report.args, undefined);
    });
  }

  it('guard: ignores --sandbox after -- when one valid --sandbox precedes --', async () => {
    const report = await runProbe(['--sandbox', 'read-only', '--model', '{model}', '--', '--sandbox', 'off'], {
      sandbox: 'mine',
      config: { 'sandbox.toml': '[profiles.mine]\nextends = "read-only"' },
    });
    assert.ok(report !== null);
    assert.equal(report.error, undefined);
    assert.deepEqual(report.args, ['--sandbox', 'mine', '--model', '{model}', '--', '--sandbox', 'off']);
  });

  for (const [what, shapeArgs] of [
    ['--sandbox consuming {prompt}', ['--model', '{model}', '-p', '--sandbox', '{prompt}']],
    ['--sandbox consuming {model}', ['--model', '--sandbox', '{model}', '-p', '{prompt}']],
    ['--sandbox consuming an embedded placeholder', ['--sandbox=prefix-{model}', '-p', '{prompt}']],
    ['--sandbox followed by -p', ['--sandbox', '-p', '{prompt}', '--model', '{model}', '--output-format', 'json']],
    ['trailing --sandbox', ['-p', '{prompt}', '--model', '{model}', '--output-format', 'json', '--sandbox']],
  ]) {
    it(`refuses a dispatched headless review with ${what}`, () => {
      const { status, stderr, ran, folder } = startHeadlessGrokReview([], {
        shapeArgs,
        sandbox: 'mine',
        config: { 'sandbox.toml': '[profiles.mine]\nextends = "read-only"' },
      });
      assert.notEqual(status, 0);
      assert.match(stderr, /missing value for --sandbox/);
      assert.equal(ran, false);
      assert.equal(existsSync(folder), false);
    });
  }

  it('refuses a dispatched headless review with duplicate --sandbox options before --', () => {
    const { status, stderr, ran, folder } = startHeadlessGrokReview([], {
      shapeArgs: ['-p', '{prompt}', '--model', '{model}', '--sandbox', 'read-only', '--sandbox', 'off', '--output-format', 'json'],
      sandbox: 'mine',
      config: { 'sandbox.toml': '[profiles.mine]\nextends = "read-only"' },
    });
    assert.notEqual(status, 0);
    assert.match(stderr, /duplicate --sandbox/);
    assert.equal(ran, false);
    assert.equal(existsSync(folder), false);
  });
});
