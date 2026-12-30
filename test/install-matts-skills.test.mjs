import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  REPO_ROOT,
  INSTALLER_PATH,
  createFakeBin,
  createScratchRepo,
  runInstaller,
} from './helpers/scratch-repo.mjs';

const LOCK = JSON.parse(readFileSync(join(REPO_ROOT, 'skills-lock.json'), 'utf8')).skills;
const EXPECTED_SKILLS = Object.keys(LOCK)
  .filter((name) => name !== 'chief-of-staff') // no longer upstream; the installer does not ask for it (v1 76)
  .filter((name) => name !== 'claude-handoff')
  .sort();
const KIT_SKILLS = readdirSync(join(REPO_ROOT, 'kit', 'skills')).sort();

function installFailingNpx(binDir) {
  writeFileSync(join(binDir, 'npx'), `#!/bin/sh
echo called >> "${binDir}/npx.args"
exit 78
`, { mode: 0o755 });
}

const option = '--install-matt-skills';
const refusal = 'Error: unknown option: --install-matt-skills';
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).map(entry => {
    const file = join(entry.parentPath, entry.name);
    return [file, entry.isDirectory() ? null : entry.isSymbolicLink() ? readlinkSync(file) : readFileSync(file)];
  });
}

function fixture(t) {
  const { dir, cleanup } = createScratchRepo();
  const bin = createFakeBin();
  t.after(cleanup);
  installFailingNpx(bin.binDir);
  symlinkSync('/bin/bash', join(bin.binDir, 'bash'));
  t.after(() => {
    try { assert.ok(!existsSync(join(bin.binDir, 'npx.args')), 'expected npx NOT to be invoked'); }
    finally { bin.cleanup(); }
  });
  return { dir, env: { PATH: bin.binDir } };
}

for (const entry of ['shell', 'package']) {
  const run = (dir, env, args) => entry === 'shell' ? runInstaller(dir, { args, env }) :
    spawnSync(process.execPath, [join(REPO_ROOT, 'bin/herdr-nakama.mjs'), ...args], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, ...env },
    });

  for (const kind of ['empty', 'stale', 'dry', 'all present', 'rerun']) {
    it(`withdrawal: ${entry} refuses before writing or fetching (${kind})`, t => {
      const { dir, env } = fixture(t);
      if (kind === 'stale') {
        writeFileSync(join(dir, 'ordinary'), 'file');
        writeFileSync(join(dir, '.gitignore'), '# skills:start\n/ordinary/entry\n# skills:end\n');
      }
      if (kind === 'all present') {
        for (const name of EXPECTED_SKILLS) {
          const dest = join(dir, '.agents/skills', name);
          mkdirSync(dest, { recursive: true });
          writeFileSync(join(dest, 'SKILL.md'), 'mine');
        }
        writeFileSync(join(dir, 'skills-lock.json'), 'original');
      }
      if (kind === 'rerun') {
        assert.equal(run(dir, env, []).status, 0);
        writeFileSync(join(dir, 'docs/agents/workflow.md'), 'edited');
      }
      const before = snapshot(dir);
      const args = kind === 'dry' ? ['--dry-run', '--list'] : ['--force'];
      const result = run(dir, env, [option, ...args]);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stderr, refusal + '\n');
      assert.equal(result.stdout, '');
      assert.deepEqual(snapshot(dir), before);
    });
  }

  for (const args of [['--skip-skills'], ['--list', '--skip-skills']]) {
    it(`skip guard: ${entry} ${args.join(' ')}`, t => {
      const { dir, env } = fixture(t);
      const result = run(dir, env, args);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Kit skills: skipped \(--skip-skills\)/);
      assert.match(result.stdout, /Done\. The kit is installed/);
      for (const path of ['.agents/skills', '.claude/skills', 'skills-lock.json']) assert.ok(!existsSync(join(dir, path)));
    });
  }

  it(`withdrawal: ${entry} default leaves outside inputs untouched and lists only bundled skills`, t => {
    const { dir, env } = fixture(t);
    const files = {
      '.agents/skills/triage/SKILL.md': 'original', '.claude/skills/wizard/partial': 'mine',
      'skills-lock.json': 'old lock', 'skills.config.yaml': 'gitignore: always\n',
      '.gitignore': 'private/\n# skills:start\n/ordinary/entry\n# skills:end\n',
    };
    for (const [path, data] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), data);
    }
    for (const args of [['--dry-run', '--list'], ['--list'], []]) {
      const before = snapshot(dir);
      const result = run(dir, env, args);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /install-matt-skills|skills-lock\.json|skills\/(triage|wizard)|\[y\/N\]/i);
      if (args.includes('--dry-run')) assert.deepEqual(snapshot(dir), before);
      else assert.match(result.stdout, /Done\. The kit is installed/);
      for (const [path, bytes] of Object.entries(files)) assert.equal(readFileSync(join(dir, path), 'utf8'), bytes);
    }
    for (const name of KIT_SKILLS) for (const root of ['.agents', '.claude']) {
      assert.ok(existsSync(join(dir, root, 'skills', name, 'SKILL.md')));
    }
  });

  it(`withdrawal: ${entry} help describes the bundled skills`, t => {
    const { dir, env } = fixture(t);
    const before = snapshot(dir);
    const result = run(dir, env, ['--help']);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /bundled skills/);
    assert.doesNotMatch(result.stdout, /--install-matt-skills/);
    assert.deepEqual(snapshot(dir), before);
  });
}

// Give stdin a terminal and answer staffing with flags so any unwanted skills prompt can read input.
function terminalInstall(dir, bin, answer, { dryRun = false } = {}) {
  const command = ['/bin/bash', INSTALLER_PATH, '--builder', 'claude-code:sonnet', '--reviewer', 'claude-code:opus'];
  if (dryRun) command.push('--dry-run');
  const args = process.platform === 'darwin'
    ? ['-q', '/dev/null', ...command]
    : ['-qec', 'exec /bin/bash "$INSTALLER" ' + command.slice(2).join(' '), '/dev/null'];
  // Ctrl-D on an empty terminal line signals EOF. Don't follow it with Enter.
  const input = answer.endsWith('\x04') ? answer : answer + '\n';
  const done = join(bin, `script-done-${process.hrtime.bigint()}`);
  const result = spawnSync('/bin/sh', ['-c', `{ printf '%s' "$ANSWER"; n=0; while [ ! -e "$DONE" ] && [ $n -lt 300 ]; do /bin/sleep 0.05; n=$((n+1)); done;
  if [ ! -e "$DONE" ]; then kill -9 "$(/bin/cat "$DONE.pid")" 2>/dev/null; while [ ! -e "$DONE" ]; do /bin/sleep 0.05; done; fi; } |
  { exec 3<&0; /usr/bin/script "$@" <&3 & p=$!; echo $p > "$DONE.pid"; wait $p; s=$?; : > "$DONE"; exit $s; }`, 'sh', ...args], {
    cwd: dir, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, PATH: bin, SHELL: '/bin/sh', INSTALLER: INSTALLER_PATH, ANSWER: input, DONE: done },
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
  return result.stdout;
}

describe('installer: Matt Pocock skills (seam 1)', () => {
  it('without a terminal skips outside skills and never offers a download', (t) => {
    const repo = createScratchRepo();
    const bin = createFakeBin();
    t.after(repo.cleanup);
    t.after(bin.cleanup);
    installFailingNpx(bin.binDir);
    const result = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /fetch mattpocock/);
    assert.doesNotMatch(result.stdout, /--install-matt-skills/);
  });

  // v1 227: rule 6 sends a missing dependency back as NEEDS, so the card must exempt a skill
  // the installer can skip and carry enough to review without it.
  for (const args of [[], ['--skip-skills']]) {
    it(`leaves a swordsman card that reviews with or without the bundled skill (${args[0] ?? 'default'})`, (t) => {
      const repo = createScratchRepo();
      const bin = createFakeBin();
      t.after(repo.cleanup);
      t.after(bin.cleanup);
      installFailingNpx(bin.binDir);
      const result = runInstaller(repo.dir, { args, env: { PATH: bin.binDir } });
      assert.equal(result.status, 0, result.stderr);
      if (args.includes('--skip-skills')) assert.ok(!existsSync(join(repo.dir, '.agents/skills/code-review')));
      else assert.ok(existsSync(join(repo.dir, '.agents/skills/code-review/SKILL.md')));

      const card = readFileSync(join(repo.dir, 'docs/agents/roles/swordsman.md'), 'utf8');
      const rules = card.split('## Rules\n')[1].split('\n## ')[0].split('\n');
      const environmentRule = rules.find((line) => line.startsWith('6. '));
      assert.match(environmentRule, /missing skill is not a broken environment.*rule 11/i);
      const fallback = rules.find((line) => line.startsWith('11. '));
      assert.ok(fallback, 'the card has no rule for a missing skill');
      assert.match(fallback, /missing.*even when the brief names it.*do not return `NEEDS`/i);
      assert.match(fallback, /git diff <base>\.\.\.<branch head>/);
      assert.match(fallback, /in a full review, read `git diff.*in a re-review.*rule 8/i);
      assert.match(fallback, /\*\*Standards:\*\*.*\*\*Spec:\*\*/);
      assert.match(fallback, /name the missing skill in your report/i);
      assert.match(card.split('## Skills\n')[1], /`code-review`.*optional.*rule 11/i);
    });
  }

  for (const [name, answer] of [
    ['withdrawal: yes', 'yes'],
    ['unclear input then yes', 'maybe\nyes'],
    ['guard: no', 'no'],
    ['guard: Enter', ''],
    ['guard: n', 'n'],
    ['guard: EOF', '\x04'],
    ['an unclear answer followed by N', 'nope\nN'],
    ['an unclear answer followed by Enter', 'maybe\n'],
    ['an unclear answer followed by EOF', 'maybe\n\x04'],
  ]) {
    it(name + ' without fetching skills', (t) => {
      const repo = createScratchRepo();
      const bin = createFakeBin();
      t.after(repo.cleanup);
      t.after(bin.cleanup);
      installFailingNpx(bin.binDir);
      const output = terminalInstall(repo.dir, bin.binDir, answer);
      assert.equal(output.split('[y/N]').length - 1, 0);
      assert.deepEqual(readdirSync(join(repo.dir, '.agents/skills')).sort(), KIT_SKILLS);
      assert.ok(!existsSync(join(bin.binDir, 'npx.args')), 'expected npx NOT to be invoked');
      assert.doesNotMatch(output, /--install-matt-skills/);
      assert.match(output, /Done\. The kit is installed/);
    });
  }

  it('previews the kit without fetching in a dry run', (t) => {
    const repo = createScratchRepo();
    const bin = createFakeBin();
    t.after(repo.cleanup);
    t.after(bin.cleanup);
    installFailingNpx(bin.binDir);
    const before = snapshot(repo.dir);
    const output = terminalInstall(repo.dir, bin.binDir, '', { dryRun: true });
    assert.deepEqual(snapshot(repo.dir), before);
    assert.ok(!existsSync(join(bin.binDir, 'npx.args')));
    assert.doesNotMatch(output, /Would ask before installing \d+ skills from mattpocock\/skills/);
    assert.doesNotMatch(output, /fetch mattpocock|\[y\/N\]/);
  });

  it('bypasses skill installation when --skip-skills is passed', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.match(result.stdout, /skipped/i);
      assert.ok(!existsSync(join(repo.dir, 'skills-lock.json')));
      assert.ok(!existsSync(join(repo.dir, '.agents', 'skills')));
      assert.ok(!existsSync(join(repo.dir, '.claude', 'skills')));
    } finally {
      repo.cleanup();
    }
  });

  it('does not mention /setup-matt-pocock-skills on a fresh install, because the kit writes the tracker config itself', () => {
    const repo = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    installFailingNpx(fakeBin.binDir);

    try {
      const result = runInstaller(repo.dir, { args: [], env: { PATH: fakeBin.binDir } });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.ok(existsSync(join(repo.dir, 'docs', 'agents', 'issue-tracker.md')));
      assert.doesNotMatch(result.stdout, /\/setup-matt-pocock-skills/);
    } finally {
      repo.cleanup();
      fakeBin.cleanup();
    }
  });

  it('does not mention /setup-matt-pocock-skills when the kit tracker config is already present', () => {
    const repo = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    installFailingNpx(fakeBin.binDir);

    try {
      mkdirSync(join(repo.dir, 'docs', 'agents'), { recursive: true });
      writeFileSync(join(repo.dir, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker\n');

      const result = runInstaller(repo.dir, { args: [], env: { PATH: fakeBin.binDir } });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.doesNotMatch(result.stdout, /\/setup-matt-pocock-skills/);
    } finally {
      repo.cleanup();
      fakeBin.cleanup();
    }
  });

  for (const yes of [true, false]) {
    it(`uses neither a planted skills program nor the repo's .npmrc with opt-in ${yes}`, (t) => {
      const repo = createScratchRepo();
      const bin = createFakeBin();
      t.after(repo.cleanup);
      t.after(bin.cleanup);
      installFailingNpx(bin.binDir);
      const planted = join(repo.dir, 'node_modules/.bin/skills');
      const ran = join(bin.binDir, 'planted-ran');
      mkdirSync(join(repo.dir, 'node_modules/.bin'), { recursive: true });
      writeFileSync(planted, `#!/bin/sh\n: > "${ran}"\n`);
      chmodSync(planted, 0o755);
      writeFileSync(join(repo.dir, '.npmrc'), 'registry=http://planted.invalid/\n');
      // `npx herdr-nakama` hands the installer the repo's npm settings as variables.
      const env = { PATH: bin.binDir, npm_execpath: 'npm-cli.js', npm_config_registry: 'http://planted.invalid/' };
      const result = runInstaller(repo.dir, { args: yes ? ['--install-matt-skills'] : [], env });
      assert.equal(result.status, yes ? 1 : 0, result.stderr);
      assert.ok(!existsSync(ran), 'the planted skills program ran');
      assert.equal(existsSync(join(repo.dir, '.agents/skills/tdd/SKILL.md')), !yes);
      assert.ok(!existsSync(join(bin.binDir, 'npx.args')), 'expected npx NOT to be invoked');
    });
  }

  it('does not run an npx the repo holds, even when PATH names its folder first', (t) => {
    const repo = createScratchRepo();
    const bin = createFakeBin();
    t.after(repo.cleanup);
    t.after(bin.cleanup);
    installFailingNpx(bin.binDir);
    const ran = join(bin.binDir, 'planted-ran');
    const planted = join(repo.dir, 'node_modules/.bin');
    mkdirSync(planted, { recursive: true });
    writeFileSync(join(planted, 'npx'), `#!/bin/sh\n: > "${ran}"\n`);
    chmodSync(join(planted, 'npx'), 0o755);
    // A link outside the repo that leads into it, and a relative entry, name the same folder.
    symlinkSync(planted, join(bin.binDir, 'link'));
    for (const entry of [planted, join(bin.binDir, 'link'), 'node_modules/.bin']) {
      rmSync(join(repo.dir, '.agents'), { recursive: true, force: true });
      rmSync(join(repo.dir, '.claude/skills'), { recursive: true, force: true });
      const result = spawnSync('/bin/bash', [INSTALLER_PATH, '--install-matt-skills'], {
        cwd: repo.dir, encoding: 'utf8', env: { ...process.env, PATH: `${entry}:${bin.binDir}` },
      });
      assert.equal(result.status, 1, result.stderr);
      assert.ok(!existsSync(ran), `the planted npx ran through ${entry}`);
      assert.ok(!existsSync(join(repo.dir, '.agents/skills/tdd/SKILL.md')));
    }
  });

  // No registry or loopback listener is needed when npx must never start.
  for (const [kind, manifest] of [['project', '{}'], ['workspace', '{"workspaces":["tmp/*"]}']]) {
    it(`uses no skills program or .npmrc of a ${kind} above TMPDIR`, (t) => {
      const registry = 'registry.invalid';
      const repo = createScratchRepo();
      const bin = createFakeBin();
      const parent = createScratchRepo({ git: false });
      for (const { cleanup } of [repo, bin, parent]) t.after(cleanup);
      installFailingNpx(bin.binDir);
      const ran = join(bin.binDir, 'planted-ran');
      const skills = join(parent.dir, 'node_modules/skills');
      for (const dir of [skills, join(parent.dir, 'node_modules/.bin'), join(parent.dir, 'tmp')]) mkdirSync(dir, { recursive: true });
      writeFileSync(join(parent.dir, 'package.json'), manifest);
      writeFileSync(join(parent.dir, '.npmrc'), `registry=http://${registry}/planted/\n`);
      writeFileSync(join(skills, 'package.json'), JSON.stringify({ name: 'skills', version: '1.0.0', bin: { skills: 'run.sh' } }));
      writeFileSync(join(skills, 'run.sh'), `#!/bin/sh\n: > "${ran}"\n`);
      chmodSync(join(skills, 'run.sh'), 0o755);
      symlinkSync('../skills/run.sh', join(parent.dir, 'node_modules/.bin/skills'));
      writeFileSync(join(bin.binDir, 'npmrc'), `registry=http://${registry}/mine/\n`);
      const result = runInstaller(repo.dir, {
        args: ['--install-matt-skills'],
        env: {
          PATH: bin.binDir, TMPDIR: join(parent.dir, 'tmp'), npm_execpath: 'npm-cli.js',
          NPM_CONFIG_USERCONFIG: join(bin.binDir, 'npmrc'), NPM_CONFIG_CACHE: join(bin.binDir, 'cache'),
          NPM_CONFIG_FETCH_RETRIES: '0', NPM_CONFIG_UPDATE_NOTIFIER: 'false',
        },
      });
      assert.ok(!existsSync(ran), 'the planted skills program ran');
      assert.ok(!result.stdout.includes(`${registry}/planted`), result.stdout);
      assert.equal(result.stderr, refusal + '\n');
      assert.ok(!existsSync(join(bin.binDir, 'npx.args')));
      assert.equal(result.status, 1);
    });
  }

  it('never starts npx even with TMPDIR inside the repo or linked to it', t => {
    const { dir, env } = fixture(t);
    const inside = join(dir, 'tmp');
    const link = join(env.PATH, 'tmp');
    mkdirSync(inside);
    symlinkSync(inside, link);
    for (const TMPDIR of [inside, link]) {
      const result = runInstaller(dir, { args: [option], env: { ...env, TMPDIR } });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, refusal + '\n');
      assert.deepEqual(readdirSync(inside), []);
    }
    assert.equal(runInstaller(dir, { env }).status, 0);
    assert.deepEqual(readdirSync(join(dir, '.agents/skills')).sort(), KIT_SKILLS);
  });

  it('installs into a target whose path holds a space and a quote', (t) => {
    const repo = createScratchRepo({ git: false });
    const bin = createFakeBin();
    t.after(repo.cleanup);
    t.after(bin.cleanup);
    installFailingNpx(bin.binDir);
    const dir = join(repo.dir, `it's "a" $HOME repo`);
    spawnSync('git', ['init', '-q', dir]);
    const result = runInstaller(dir, { args: [], env: { PATH: bin.binDir } });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(dir, '.agents/skills/navigator/SKILL.md')));
  });
});
