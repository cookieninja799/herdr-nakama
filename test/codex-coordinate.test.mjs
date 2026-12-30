import { it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo } from './helpers/scratch-repo.mjs';
import { buildStartCommand } from '../kit/scripts/dispatch-core.mjs';

for (const source of [true, false]) {
  function fixture(t, project = null) {
    const repo = createScratchRepo({ git: !project });
    t.after(repo.cleanup);
    const root = join(realpathSync(repo.dir), project ?? '');
    if (project) execFileSync('git', ['init', '-q', root]);
    const docs = source ? 'kit/docs/agents' : 'docs/agents';
    const folder = source ? 'kit/adapters/codex' : join(docs, 'adapters/codex');
    const scripts = source ? 'kit/scripts' : 'scripts';
    for (const name of ['guardrail-config.mjs', 'staffing.mjs']) {
      cpSync(join(REPO_ROOT, 'kit/scripts', name), join(root, scripts, name));
    }
    for (const name of ['adapter.json', 'coordinate.mjs', 'user-rules.mjs']) {
      const dest = !source && name === 'user-rules.mjs' ? 'scripts/adapters/codex' : folder;
      cpSync(join(REPO_ROOT, 'kit/adapters/codex', name), join(root, dest, name));
    }
    const home = join(root, 'unused-home');
    const env = { ...process.env, CODEX_HOME: home, PATH: root + ':' + process.env.PATH };
    writeFileSync(join(root, 'codex'), '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))', { mode: 0o755 });
    return { root, folder, docs, home, env };
  }

  it(`v1 255 passes the ${source ? 'source' : 'installed'} checkout root to the Codex session`, t => {
    const { root, folder, env } = fixture(t, 'project with spaces');
    writeFileSync(join(root, 'codex'), '#!/usr/bin/env node\nconsole.log(process.env.NAKAMA_COORDINATOR_ROOT)');
    const result = execFileSync(process.execPath, [join(folder, 'coordinate.mjs')], { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.trimEnd(), root);
  });

  if (!source) for (const start of ['coordinator', 'root']) {
    it(`runs installed onboarding from the ${start} in a path with spaces (v1 480)`, t => {
      const { root, folder, env } = fixture(t, 'project with spaces');
      for (const name of ['detect-stage.mjs', 'day-one-check.mjs']) {
        symlinkSync(join(REPO_ROOT, 'kit/scripts', name), join(root, 'scripts', name));
      }
      writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node marker.cjs' } }));
      writeFileSync(join(root, 'marker.cjs'), 'require("node:fs").appendFileSync("runs", process.cwd() + "\\n")');
      const args = JSON.parse(execFileSync(process.execPath, [join(folder, 'coordinate.mjs')], { cwd: root, env }));
      const coordinator = args[args.indexOf('-C') + 1];
      assert.equal(coordinator, join(root, '.nakama/codex-coordinate'));
      const checkout = /The repository root is (.+?)\. Resolve relative paths/.exec(args.at(-1))?.[1];
      assert.equal(checkout, root);
      const cwd = start === 'root' ? root : coordinator;
      const skill = readFileSync(join(REPO_ROOT, 'kit/skills/navigator-start/SKILL.md'), 'utf8');
      const steps = skill.slice(skill.indexOf('2. **Detect'), skill.indexOf('4. **Report'));
      const commands = [...steps.matchAll(/`(node [^`]+?\.mjs[^`]*)`/g)].map(m => m[1]);
      function run(name, flag = '') {
        const command = commands.find(c => c.includes(name) && (flag ? c.includes(flag) : !c.includes(' --')));
        assert.ok(command, `missing ${name} ${flag}`);
        assert.match(command, /^node ("<root>\/)?scripts\/(detect-stage|day-one-check)\.mjs"?( "<root>")?( --[a-z-]+(=[A-Z]+)?)*$/);
        // Let the shell test the documented quoting, passing the path as data.
        const line = command.replaceAll('<root>', '$1').replace('--accept=N', '--accept=1')
          .replace('STAGE', 'established').replace('NAME', 'trunk');
        const result = spawnSync('sh', ['-c', line, 'onboarding', checkout], { cwd, env, encoding: 'utf8' });
        return { status: result.status, stdout: result.stdout, stderr: result.stderr };
      }
      const baseline = name => execFileSync(process.execPath, [`scripts/${name}.mjs`], { cwd: root, env, encoding: 'utf8' });
      const stage = baseline('detect-stage');
      const proposal = baseline('day-one-check');
      assert.equal(JSON.parse(stage).suggestion, 'established');
      assert.match(proposal, /1\. npm test /);
      assert.deepEqual([run('detect-stage'), run('day-one-check')], [
        { status: 0, stdout: stage, stderr: '' }, { status: 0, stdout: proposal, stderr: '' },
      ]);
      const config = join(root, '.nakama.conf');
      const runs = join(root, 'runs');
      assert.equal(existsSync(config), false);
      assert.equal(existsSync(runs), false);
      assert.equal(existsSync(join(coordinator, '.nakama.conf')), false);
      for (const [flag, count] of [['--accept', 1], ['--run', 2]]) {
        const result = run('day-one-check', flag);
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.equal(readFileSync(runs, 'utf8'), (root + '\n').repeat(count));
        const saved = readFileSync(config, 'utf8');
        for (const line of ['check_command=npm test', 'stage=established', 'main_branch=trunk']) {
          assert.ok(saved.split('\n').includes(line), saved);
        }
        assert.equal(existsSync(join(coordinator, '.nakama.conf')), false);
      }
    });
  }

  it(`checks manual navigator losses before writing in the ${source ? 'source' : 'installed'} layout`, t => {
    const { root, folder, docs, home, env } = fixture(t);
    mkdirSync(home);
    const file = join(home, 'config.toml');
    const start = () => spawnSync(process.execPath, [join(folder, 'coordinate.mjs')], { cwd: root, env, encoding: 'utf8' });
    const deny = 'permissions.safe.filesystem."/dummy"="deny"';
    const mode = 'sandbox_mode="read-only"';
    const config = mode + '\ndefault_permissions="safe"\n[permissions.safe.filesystem]\n"/dummy"="deny"';
    for (const [text, loss] of [
      [mode, mode],
      ['default_permissions=":read-only"', 'default_permissions=":read-only"'],
      ['default_permissions="safe"\n[permissions.safe]\nextends=":read-only"', 'permissions.safe.extends=":read-only"'],
      ...['exclude_slash_tmp=true', 'exclude_tmpdir_env_var=true', 'network_access=false'].map(entry =>
        ['[sandbox_workspace_write]\n' + entry, 'sandbox_workspace_write.' + entry]),
      [config, deny],
    ]) {
      writeFileSync(file, text);
      const result = start();
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes(file) && result.stderr.includes('would lose ' + loss), result.stderr);
      assert.equal(existsSync(join(root, '.nakama')), false);
    }
    const crew = JSON.parse(readFileSync(join(REPO_ROOT, 'kit/docs/agents/staffing.json')));
    mkdirSync(join(root, docs), { recursive: true });
    const setRow = (harness, acceptLosses) => {
      crew.roles.navigator = [{ ...crew.roles.navigator[0], harness, acceptLosses }];
      writeFileSync(join(root, docs, 'staffing.json'), JSON.stringify(crew));
    };
    setRow('claude-code', [mode, deny]);
    assert.notEqual(start().status, 0);
    setRow('codex', [mode]);
    assert.ok(start().stderr.includes('would lose ' + deny));
    assert.equal(existsSync(join(root, '.nakama')), false);
    setRow('codex', [mode, deny]);
    writeFileSync(join(root, '.nakama.conf'), 'plans_dir=roadmap/issues');
    const result = start();
    assert.equal(result.status, 0, result.stderr);
    for (const rule of [mode, deny]) assert.ok(result.stderr.includes('accepted loss ' + rule), result.stderr);
    const profile = JSON.parse(result.stdout).find(a => a.startsWith('permissions.nakama-coordinate='));
    assert.ok(profile.includes(join(root, 'roadmap/issues')));
    assert.ok(!profile.includes(join(root, 'docs/plans')));
  });

  it(`creates the plans folder before Codex starts in the ${source ? 'source' : 'installed'} layout`, t => {
    const { root, folder, env } = fixture(t);
    // The stand-in Codex reports whether the folder it is given already exists.
    writeFileSync(join(root, 'codex'), '#!/usr/bin/env node\nconsole.log(require("fs").existsSync(process.env.PLANS))', { mode: 0o755 });
    const start = plans => execFileSync(process.execPath, [join(folder, 'coordinate.mjs')],
      { cwd: root, env: { ...env, PLANS: join(root, plans) }, encoding: 'utf8' }).trim();
    assert.equal(start('docs/plans'), 'true');
    writeFileSync(join(root, 'docs/plans/note.md'), 'mine');
    assert.equal(start('docs/plans'), 'true');
    assert.equal(readFileSync(join(root, 'docs/plans/note.md'), 'utf8'), 'mine');
    writeFileSync(join(root, '.nakama.conf'), 'plans_dir=roadmap/deep/issues/');
    assert.equal(start('roadmap/deep/issues'), 'true');
  });

  it(`refuses a plans folder behind a link or outside the repository in the ${source ? 'source' : 'installed'} layout`, t => {
    const { root, folder, env } = fixture(t);
    const outside = createScratchRepo({ git: false });
    t.after(outside.cleanup);
    symlinkSync(outside.dir, join(root, 'out'));
    symlinkSync(join(outside.dir, 'gone'), join(root, 'dangling'));
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'inside'));
    writeFileSync(join(root, 'file'), '');
    for (const [plans, reason] of [
      ['out', /is a link/], ['out/plans', /is a link/], ['dangling', /is a link/], ['inside', /is a link/],
      ['file/plans', /is not a folder/], ['../plans', /inside the repository/], ['.', /inside the repository/],
      [join(outside.dir, 'plans'), /inside the repository/],
    ]) {
      writeFileSync(join(root, '.nakama.conf'), 'plans_dir=' + plans);
      const result = spawnSync(process.execPath, [join(folder, 'coordinate.mjs')], { cwd: root, env, encoding: 'utf8' });
      assert.equal(result.status, 1, plans + result.stderr);
      assert.match(result.stderr, /^coordinate: refused\. plans_dir/, plans);
      assert.match(result.stderr, reason, plans);
      assert.doesNotMatch(result.stderr, /\n\s+at /, plans);
      assert.equal(result.stdout, '', plans);
      assert.equal(existsSync(join(root, '.nakama')), false, plans);
    }
    assert.deepEqual(readdirSync(outside.dir), []);
    assert.deepEqual(readdirSync(join(root, 'real')), []);
  });

  it(`checks again when something appears as the plans folder is made in the ${source ? 'source' : 'installed'} layout`, t => {
    const { root, folder, env } = fixture(t);
    const preload = join(root, 'race.cjs');
    // Another process gets there between the look and the mkdir.
    writeFileSync(preload, `const fs = require('fs');
const mkdir = fs.mkdirSync;
fs.mkdirSync = (path, options) => {
  if (path === process.env.RACE) {
    if (process.env.KIND === 'folder') mkdir(path);
    else if (process.env.KIND === 'link') fs.symlinkSync('elsewhere', path);
    else fs.writeFileSync(path, '');
  }
  return mkdir(path, options);
};`);
    for (const [kind, status, stderr] of [
      ['folder', 0, /^$/], ['link', 1, /^coordinate: refused\..* is a link/], ['file', 1, /^coordinate: refused\..* is not a folder/],
    ]) {
      writeFileSync(join(root, '.nakama.conf'), 'plans_dir=' + kind);
      const result = spawnSync(process.execPath, ['--require', preload, join(folder, 'coordinate.mjs')],
        { cwd: root, env: { ...env, RACE: join(root, kind), KIND: kind }, encoding: 'utf8' });
      assert.equal(result.status, status, kind + result.stderr);
      assert.match(result.stderr, stderr, kind);
    }
  });

  it(`starts a navigator or helmsman at its row's effort, and takes no other extra word, in the ${source ? 'source' : 'installed'} layout`, t => {
    const { root, folder, env } = fixture(t);
    const adapter = JSON.parse(readFileSync(join(root, folder, 'adapter.json')));
    const adapters = join(folder, '..');
    const start = args => spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
    const line = (role, effort) => buildStartCommand(adapter, { harness: 'codex', model: 'gpt-x', provider: 'openai', effort }, 'go', role, adapters).args;
    for (const role of ['navigator', 'helmsman']) {
      const plain = JSON.parse(start(line(role)).stdout);
      const result = start(line(role, 'low'));
      assert.equal(result.status, 0, result.stderr);
      const args = JSON.parse(result.stdout);
      assert.equal(args.filter(a => a.startsWith('model_reasoning_effort=')).at(-1), 'model_reasoning_effort=low');
      // The effort is the only difference: same sandbox, approvals and permissions.
      const at = args.indexOf('model_reasoning_effort=low');
      assert.deepEqual(args.toSpliced(at - 1, 2), plain);
    }
    // An adapter file kept from before the field still starts.
    const plainLine = line('navigator');
    writeFileSync(join(root, folder, 'adapter.json'), JSON.stringify({ ...adapter, effort: undefined }));
    assert.equal(start(plainLine).status, 0);
    assert.notEqual(start(line('navigator', 'low')).status, 0);
    writeFileSync(join(root, folder, 'adapter.json'), JSON.stringify(adapter));
    const good = line('navigator', 'low');
    const extra = (...words) => good.toSpliced(-1, 0, ...words);
    for (const bad of [line('navigator', 'huge'), extra('-c', 'model_reasoning_effort=low'), extra('-c', 'sandbox_mode="danger-full-access"'),
      extra('--search'), good.toSpliced(-2, 1, 'sandbox_mode="danger-full-access"'), good.toSpliced(-2, 1)]) {
      const result = start(bad);
      assert.notEqual(result.status, 0, bad.join(' '));
      assert.match(result.stderr, /Start a navigator with no arguments or use dispatch/);
    }
  });

  it(`starts a navigator with scoped rules in the ${source ? 'source' : 'installed'} layout`, t => {
    const { root, folder, home, env } = fixture(t);
    const launch = () => JSON.parse(execFileSync(process.execPath, [join(folder, 'coordinate.mjs')], { cwd: root, env }));
    const args = launch();
    assert.deepEqual(launch(), args);
    assert.equal(existsSync(home), false);
    assert.throws(() => execFileSync(process.execPath, [join(folder, 'coordinate.mjs'), '--extra', 'go'],
      { cwd: root, env, stdio: 'pipe' }));
    const dir = join(root, '.nakama/codex-coordinate');
    assert.equal(args[args.indexOf('-C') + 1], dir);
    assert.equal(args[args.indexOf('-a') + 1], 'never');
    assert.ok(args.at(-1).includes(root));
    assert.match(args.at(-1), /navigator/);
    assert.doesNotMatch(args.join(' '), /trust|bypass/);
    assert.ok(args.includes('default_permissions="nakama-coordinate"'));
    const profile = args.find(a => a.startsWith('permissions.nakama-coordinate='));
    for (const value of ['extends=":read-only"', 'network={enabled=true}', '":tmpdir"="write"', '":slash_tmp"="write"',
      'docs/plans"="write"', '.git"="write"', '.git/hooks"="read"', '.git/config"="read"']) {
      assert.ok(profile.includes(value), profile);
    }
    const file = join(dir, '.codex/rules/nakama.rules');
    execFileSync('git', ['check-ignore', file], { cwd: root });
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const scripts = source ? 'kit/scripts' : 'scripts';
    assert.equal(lines.filter(l => l.includes('"allow"')).length, 2);
    for (const name of ['dispatch.mjs', 'land.mjs']) {
      for (const [path, decision] of [[join(root, scripts, name), 'allow'], [join(scripts, name), 'forbidden']]) {
        assert.ok(lines.includes(`prefix_rule(pattern=["node", ${JSON.stringify(path)}], decision="${decision}")`));
      }
    }
  });

  const layout = source ? 'source' : 'installed';

  // v1 248: the builder's folder is outside the write list, so the prompt says who commits there.
  it(`tells a navigator and a helmsman who commits a ticket line in a builder's folder in the ${layout} layout`, t => {
    const { root, folder, env } = fixture(t);
    const adapter = JSON.parse(readFileSync(join(root, folder, 'adapter.json')));
    const prompt = args => JSON.parse(execFileSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' })).at(-1);
    const rule = "You cannot write in a builder's folder unless it is under a temporary one. When a ticket's fix-round comment line, `Status:` line or spec row there has to change, prompt its shipwright with the exact lines to commit, then check the commit with `git show`.";
    const manual = prompt([join(folder, 'coordinate.mjs')]);
    assert.ok(manual.includes(`Resolve relative paths from there. ${rule} You are the navigator.`), manual);
    for (const role of ['navigator', 'helmsman']) {
      const line = buildStartCommand(adapter, { harness: 'codex', model: 'gpt-x', provider: 'openai' }, 'go', role, join(folder, '..')).args;
      assert.ok(prompt(line).endsWith(`Resolve relative paths from there. ${rule} go`), role);
    }
  });

  it(`writes no folder beyond the plans, temporary and Git folders in the ${layout} layout (guard)`, t => {
    const { root, folder, env } = fixture(t);
    const args = JSON.parse(execFileSync(process.execPath, [join(folder, 'coordinate.mjs')], { cwd: root, env }));
    const table = [[join(root, 'docs/plans'), 'write'], [':tmpdir', 'write'], [':slash_tmp', 'write'], [join(root, '.git'), 'write'],
      [join(root, '.git/hooks'), 'read'], [join(root, '.git/config'), 'read']]
      .map(([path, access]) => `${JSON.stringify(path)}="${access}"`).join(',');
    assert.deepEqual(args.filter(a => a.startsWith('permissions.')),
      [`permissions.nakama-coordinate={extends=":read-only",filesystem={${table}},network={enabled=true}}`]);
    assert.ok(!args.includes('--add-dir') && !args.includes('-s'), args.join(' '));
  });
}

it('refuses a redirected rules directory before writing', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const outside = join(repo.dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(repo.dir, '.nakama'));
  assert.throws(() => execFileSync(process.execPath, [join(REPO_ROOT, 'kit/adapters/codex/coordinate.mjs')],
    { cwd: repo.dir, env: { ...process.env, CODEX_HOME: outside }, stdio: 'pipe' }));
  assert.equal(existsSync(join(outside, '.gitignore')), false);
});

it('protects the shared hooks and config from nested folders on Git before 2.31', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const root = realpathSync(repo.dir);
  const linked = join(root, 'linked');
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com',
    'commit', '--allow-empty', '-qm', 'base'], { cwd: root });
  execFileSync('git', ['worktree', 'add', '-q', '--detach', linked], { cwd: root });

  // Older rev-parse echoes unknown flags. Delegate all path discovery to real Git.
  writeFileSync(join(root, 'git'), `#!/bin/sh
PATH="$ORIGINAL_PATH"
if [ "$1" = rev-parse ] && [ "$2" = --path-format=absolute ]; then
  echo "$2"
  shift 2
  exec git rev-parse "$@"
fi
exec git "$@"
`, { mode: 0o755 });
  writeFileSync(join(root, 'codex'), '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))', { mode: 0o755 });
  const env = { ...process.env, CODEX_HOME: join(root, 'unused-home'), ORIGINAL_PATH: process.env.PATH, PATH: root + ':' + process.env.PATH };
  for (const checkout of [root, linked]) {
    const cwd = join(checkout, 'nested');
    mkdirSync(cwd);
    const args = JSON.parse(execFileSync(process.execPath, [join(REPO_ROOT, 'kit/adapters/codex/coordinate.mjs')], { cwd, env }));
    const profile = args.find(a => a.startsWith('permissions.nakama-coordinate='));
    for (const [path, access] of [['.git', 'write'], ['.git/hooks', 'read'], ['.git/config', 'read']]) {
      assert.ok(profile.includes(`"${join(root, path)}"="${access}"`), profile);
    }
  }
});
