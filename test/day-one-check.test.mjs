import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
// Importing this also isolates git from the developer's own config, hooksPath included.
import { commit, git, installedRepo } from './helpers/pre-commit-repo.mjs';

// Onboarding 03: the day-one check. Every run happens in a scratch directory; no test touches this repo.
const CLI = join(REPO_ROOT, 'kit', 'scripts', 'day-one-check.mjs');

const run = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
const conf = (dir) => (existsSync(join(dir, '.nakama.conf')) ? readFileSync(join(dir, '.nakama.conf'), 'utf8') : null);

// A plain repo whose package manifest names one check command (the command is a harmless echo).
function npmRepo(t, testScript = 'echo checks-ran') {
  const dir = mkdtempSync(join(tmpdir(), 'day-one-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: testScript } }));
  return dir;
}

// Every file under dir with its content, so a test can prove nothing changed.
function snapshot(dir, rel = '') {
  const out = {};
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(join(dir, r)).isDirectory()) Object.assign(out, snapshot(dir, r));
    else out[r] = readFileSync(join(dir, r), 'utf8');
  }
  return out;
}

describe('day-one check (onboarding 03)', () => {
  it('with a detected candidate it proposes that command, naming its source, and writes nothing', (t) => {
    const dir = npmRepo(t, 'echo checks-ran > ran.marker');
    const before = snapshot(dir);
    const res = run(dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /npm test/);
    assert.match(res.stdout, /package\.json/);
    assert.equal(conf(dir), null);
    assert.equal(existsSync(join(dir, 'ran.marker')), false, 'propose must not run the check');
    assert.doesNotMatch(res.stdout, /Running once|green/i);
    assert.deepEqual(snapshot(dir), before);
  });

  it('on accept it writes check_command to the config', (t) => {
    const dir = npmRepo(t);
    const res = run(dir, '--accept');
    assert.equal(res.status, 0, res.stderr);
    assert.match(conf(dir), /^check_command=npm test$/m);
  });

  it('on decline it writes nothing', (t) => {
    const dir = npmRepo(t);
    const before = snapshot(dir);
    const res = run(dir, '--decline');
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(snapshot(dir), before);
  });

  it('accepting a numbered candidate writes that one', (t) => {
    const dir = npmRepo(t);
    writeFileSync(join(dir, 'Makefile'), 'check:\n\ttrue\n');
    const shown = run(dir);
    assert.match(shown.stdout, /1\. .*npm test/);
    assert.match(shown.stdout, /2\. .*make check/);
    const res = run(dir, '--accept=2');
    assert.equal(res.status, 0, res.stderr);
    assert.match(conf(dir), /^check_command=make check$/m);
  });

  it('with no candidate it proposes the kit self-check', (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    assert.equal(runInstaller(repo.dir).status, 0);
    const confBefore = conf(repo.dir);
    const res = run(repo.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /kit-self-check\.mjs/);
    assert.match(res.stdout, /no check command found/i);
    assert.equal(conf(repo.dir), confBefore, 'propose must leave the config as it was');
    assert.doesNotMatch(conf(repo.dir) ?? '', /^check_command=/m);
  });

  it('accepting the self-check on an installed repo writes it and the run is green', (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    assert.equal(runInstaller(repo.dir).status, 0);
    const res = run(repo.dir, '--accept');
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(conf(repo.dir), /^check_command=node scripts\/kit-self-check\.mjs$/m);
    assert.match(res.stdout, /green/i);
  });

  it('a passing run reports green and shows the output', (t) => {
    const dir = npmRepo(t);
    const res = run(dir, '--accept');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /green/i);
    assert.match(res.stdout, /checks-ran/);
  });

  it('a failing run reports a finding with the output, exits non-zero and edits nothing', (t) => {
    const dir = npmRepo(t, 'echo broken-thing; exit 3');
    writeFileSync(join(dir, '.nakama.conf'), 'check_command=npm test\n');
    const before = snapshot(dir);
    const res = run(dir, '--run');
    assert.notEqual(res.status, 0);
    assert.match(res.stdout, /finding/i);
    assert.match(res.stdout, /broken-thing/);
    assert.doesNotMatch(res.stdout, /green/i);
    assert.deepEqual(snapshot(dir), before);
  });

  it('a failing run on the files the install did not write is a finding, not something it fixes', (t) => {
    const dir = npmRepo(t, 'echo broken-thing; exit 3');
    writeFileSync(join(dir, 'src.txt'), 'repo file\n');
    const res = run(dir, '--accept');
    assert.notEqual(res.status, 0);
    assert.match(res.stdout, /finding/i);
    assert.equal(readFileSync(join(dir, 'src.txt'), 'utf8'), 'repo file\n');
  });

  it('an existing check_command is shown and kept without accept', (t) => {
    const dir = npmRepo(t);
    writeFileSync(join(dir, '.nakama.conf'), 'check_command=make mine\n');
    for (const args of [[], ['--decline']]) {
      const res = run(dir, ...args);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /already set/i);
      assert.match(res.stdout, /make mine/);
      assert.equal(conf(dir), 'check_command=make mine\n');
    }
  });

  it('an existing check_command is replaced only on accept, leaving the other lines alone', (t) => {
    const dir = npmRepo(t);
    writeFileSync(join(dir, '.nakama.conf'), '# note\ncheck_command=make mine\nmain_branch=trunk\n');
    const res = run(dir, '--accept');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(conf(dir), '# note\ncheck_command=npm test\nmain_branch=trunk\n');
  });

  it('a commented template line stays and the accepted command is added', (t) => {
    const dir = npmRepo(t);
    writeFileSync(join(dir, '.nakama.conf'), '# check_command=npm test\n');
    run(dir, '--accept');
    assert.equal(conf(dir), '# check_command=npm test\ncheck_command=npm test\n');
  });
});

for (const stage of [undefined, 'live']) {
  it(`prints one working save command on a read-only config (${stage ?? 'no stage'})`,
    { skip: process.getuid?.() === 0 }, (t) => {
      const dir = npmRepo(t, 'echo ran > ran.marker');
      const file = join(dir, '.nakama.conf');
      const before = '# note\nstage = new\nmain_branch=trunk\ncheck_command=old\n';
      writeFileSync(file, before);
      chmodSync(file, 0o444);
      const result = run(dir, '--accept', ...(stage ? [`--stage=${stage}`] : []));
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stderr, /\n\s+at /);
      assert.equal(conf(dir), before);
      assert.equal(existsSync(join(dir, 'ran.marker')), false);
      const commands = result.stderr.split('\n').filter(line => line.startsWith('node '));
      assert.equal(commands.length, 1, result.stderr);

      chmodSync(file, 0o644);
      writeFileSync(file, before + '# added while waiting\n');
      const saved = spawnSync(commands[0], { shell: true, encoding: 'utf8' });
      assert.equal(saved.status, 0, saved.stderr);
      assert.equal(conf(dir), `# note\n${stage ? 'stage=live' : 'stage = new'}\nmain_branch=trunk\ncheck_command=npm test\n# added while waiting\n`);
      assert.equal(existsSync(join(dir, 'ran.marker')), false);
    });
}

// v1 176: a project with code whose check command the kit cannot find.
function codeRepo(t) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  assert.equal(runInstaller(repo.dir).status, 0);
  writeFileSync(join(repo.dir, 'main.zig'), 'pub fn main() void {}\n');
  return repo.dir;
}

describe('day-one check with code and no candidate (v1 176)', () => {
  it('says it found none, does not offer the self-check, and prints a command that saves a typed one', (t) => {
    const dir = codeRepo(t);
    const before = snapshot(dir);
    const res = run(dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /no check command found/i);
    assert.doesNotMatch(res.stdout, /self-check|Proposed|Candidates/);
    assert.deepEqual(snapshot(dir), before);

    const line = res.stdout.split('\n').find((l) => l.trim().startsWith('node '));
    assert.match(line, /'YOUR TEST COMMAND'/);
    const saved = spawnSync(line.replace('YOUR TEST COMMAND', 'echo typed-ran'), { shell: true, cwd: dir, encoding: 'utf8' });
    assert.equal(saved.status, 0, saved.stderr);
    assert.match(conf(dir), /^check_command=echo typed-ran$/m);
  });

  it('--accept has nothing to accept, whatever stage the captain confirmed', (t) => {
    const dir = codeRepo(t);
    const before = snapshot(dir);
    for (const stage of ['established', 'new']) {
      const res = run(dir, '--accept', `--stage=${stage}`);
      assert.equal(res.status, 1, stage);
      assert.match(res.stdout, new RegExp(`--command='YOUR TEST COMMAND' --stage=${stage}`));
      assert.doesNotMatch(res.stdout, /self-check/);
      assert.deepEqual(snapshot(dir), before);
    }
  });

  it('a typed command is saved with the stage and run once', (t) => {
    const dir = codeRepo(t);
    const res = run(dir, "--command=echo 'typed ran' >> ran.marker", '--stage=established');
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /green/i);
    assert.match(conf(dir), /^check_command=echo 'typed ran' >> ran\.marker$/m);
    assert.match(conf(dir), /^stage=established$/m);
    assert.equal(readFileSync(join(dir, 'ran.marker'), 'utf8'), 'typed ran\n');
  });

  it('a typed command that fails is a finding', (t) => {
    const res = run(codeRepo(t), '--command=exit 3');
    assert.equal(res.status, 1);
    assert.match(res.stdout, /finding/i);
  });

  it('an empty or two-line typed command is refused and nothing is written', (t) => {
    const dir = codeRepo(t);
    const before = snapshot(dir);
    for (const typed of ['', '  ', 'true\nmain_branch=x']) {
      const res = run(dir, `--command=${typed}`);
      assert.equal(res.status, 2, JSON.stringify(typed));
      assert.match(res.stderr, /--command=/);
    }
    assert.deepEqual(snapshot(dir), before);
  });
});

// v1 178: a red check on day one has a way out.
const commandsIn = (text) => text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('node '));

describe('a failing check does not trap the install (v1 178)', () => {
  it('after a failing first run it names three choices, and --no-check removes only the saved command', (t) => {
    const dir = npmRepo(t, 'exit 3');
    writeFileSync(join(dir, '.nakama.conf'), '# note\nmain_branch=trunk\n  check_command = old\n# check_command=sample\n');
    const res = run(dir, '--accept', '--stage=live');
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stdout, /narrower command/i);
    assert.match(res.stdout, /fix the failure/i);
    assert.match(res.stdout, /without a check.*handoff/i);

    const line = commandsIn(res.stdout).find((l) => l.includes('--no-check'));
    assert.ok(line, res.stdout);
    const removed = spawnSync(line, { shell: true, cwd: dir, encoding: 'utf8' });
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(conf(dir), '# note\nmain_branch=trunk\n# check_command=sample\nstage=live\n');
  });

  it('the printed choices also work from another directory, and follow a failing --run', (t) => {
    const dir = npmRepo(t, 'exit 3');
    writeFileSync(join(dir, '.nakama.conf'), 'check_command=npm test\n');
    const res = run(tmpdir(), dir, '--run');
    assert.equal(res.status, 1, res.stderr);
    for (const line of commandsIn(res.stdout).filter((l) => !l.includes('YOUR TEST COMMAND'))) {
      spawnSync(line, { shell: true, cwd: tmpdir(), encoding: 'utf8' });
    }
    assert.equal(conf(dir), '');
  });

  it('after --no-check a commit passes the real hook, which says there is no check_command', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    assert.equal(run(repo.dir, '--command=exit 3').status, 1);
    git(repo.dir, 'add', '-A');
    const blocked = commit(repo.dir);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /blocked by the check command/);

    assert.equal(run(repo.dir, '--no-check').status, 0);
    git(repo.dir, 'add', '-A');
    const res = commit(repo.dir);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /no check_command in \.nakama\.conf/);
  });

  it('the real-hook test ignores a core.hooksPath in the developer\'s git config', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'day-one-home-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const config = join(home, '.gitconfig');
    writeFileSync(config, `[core]\n\thooksPath = ${join(home, 'no-hooks')}\n`);
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_GLOBAL: config };
    delete env.NODE_TEST_CONTEXT;
    const res = spawnSync(process.execPath,
      ['--test', '--test-reporter=tap', '--test-name-pattern=passes the real hook', import.meta.filename],
      { encoding: 'utf8', env });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /^# pass 1$/m);
  });

  it('on a read-only config --no-check prints one command that works', { skip: process.getuid?.() === 0 }, (t) => {
    const dir = npmRepo(t);
    const file = join(dir, '.nakama.conf');
    writeFileSync(file, 'main_branch=trunk\ncheck_command=old\n');
    chmodSync(file, 0o444);
    const res = run(dir, '--no-check');
    assert.equal(res.status, 1);
    const commands = commandsIn(res.stderr);
    assert.equal(commands.length, 1, res.stderr);
    chmodSync(file, 0o644);
    assert.equal(spawnSync(commands[0], { shell: true, encoding: 'utf8' }).status, 0);
    assert.equal(conf(dir), 'main_branch=trunk\n');
  });

  it('does not offer the test script that npm init writes', (t) => {
    const dir = npmRepo(t, 'echo "Error: no test specified" && exit 1');
    writeFileSync(join(dir, 'index.js'), 'module.exports = 1;\n');
    const res = run(dir);
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /npm test|Proposed|Candidates/);
    assert.match(res.stdout, /no check command found/i);
  });

  it('still offers a command the README states, next to the npm init script', (t) => {
    const dir = npmRepo(t, 'echo "Error: no test specified" && exit 1');
    const command = 'npm test || npm run test:unit';
    writeFileSync(join(dir, 'README.md'), `## Build and test\n\n\`${command}\`\n`);
    const res = run(dir);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(`Proposed: ${command}.`), res.stdout);
    assert.doesNotMatch(res.stdout, /from package\.json/);
  });

  it('a passing command that prints 2 MB reports green', (t) => {
    const dir = npmRepo(t);
    const print = `node -e "process.stdout.write('x'.repeat(2 * 1024 * 1024))"`;
    const res = spawnSync(process.execPath, [CLI, `--command=${print}`], { cwd: dir, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    assert.equal(res.status, 0, res.stdout.slice(-300));
    assert.match(res.stdout.slice(-300), /x\nResult: green\./);
    assert.ok(res.stdout.length > 2 * 1024 * 1024, 'the output is shown whole');
  });
});

// v1 179: day one finds the main branch and says when landing cannot work yet.
function branchRepo(t, branch, { origin = false } = {}) {
  const dir = npmRepo(t, 'echo ran > ran.marker');
  git(dir, 'init', '-q');
  git(dir, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
  if (origin) git(dir, 'remote', 'add', 'origin', 'https://example.com/repo.git');
  return dir;
}

describe('day one finds the main branch and the remote (v1 179)', () => {
  it('on master with no setting it shows the branch and its source, and accepting saves it', (t) => {
    const dir = branchRepo(t, 'master');
    const before = snapshot(dir);
    const shown = run(dir);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /^Main branch: master \(from the current branch\)/m);
    assert.match(shown.stdout, /--main-branch=/);
    assert.deepEqual(snapshot(dir), before, 'showing it writes nothing');

    const res = run(dir, '--accept');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Wrote main_branch=master/);
    assert.equal(conf(dir), 'check_command=npm test\nmain_branch=master\n');
  });

  it('takes the branch from origin/HEAD before the current branch', (t) => {
    const dir = branchRepo(t, 'feature/x', { origin: true });
    git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release/trunk');
    assert.match(run(dir).stdout, /^Main branch: release\/trunk \(from origin\/HEAD\)/m);
    assert.equal(run(dir, '--accept').status, 0);
    assert.equal(conf(dir), 'check_command=npm test\nmain_branch=release/trunk\n');
  });

  it('a repo on main gets no new line', (t) => {
    const dir = branchRepo(t, 'main');
    assert.match(run(dir).stdout, /^Main branch: main \(from the current branch\)/m);
    assert.equal(run(dir, '--accept').status, 0);
    assert.equal(conf(dir), 'check_command=npm test\n');
  });

  it('a saved main_branch is shown and kept', (t) => {
    const dir = branchRepo(t, 'feature');
    writeFileSync(join(dir, '.nakama.conf'), 'main_branch=main\n');
    assert.match(run(dir).stdout, /^Main branch: main \(from \.nakama\.conf\)/m);
    assert.equal(run(dir, '--accept').status, 0);
    assert.equal(conf(dir), 'main_branch=main\ncheck_command=npm test\n');
  });

  it('a saved main_branch is kept in a file with CRLF line endings', (t) => {
    const dir = branchRepo(t, 'master');
    writeFileSync(join(dir, '.nakama.conf'), 'main_branch=trunk\r\n');
    assert.match(run(dir).stdout, /^Main branch: trunk \(from \.nakama\.conf\)/m);
    assert.equal(run(dir, '--accept').status, 0);
    assert.equal(conf(dir), 'main_branch=trunk\r\ncheck_command=npm test\n');
  });

  it('a typed command saves no branch it was not given', (t) => {
    const dir = branchRepo(t, 'feature');
    assert.equal(run(dir, '--accept', '--main-branch=main').status, 0);
    const res = run(dir, '--command=true');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(conf(dir), 'check_command=true\n', 'the captain confirmed main, not the branch checked out');
  });

  it('--main-branch saves the name the captain gave, also when they go without a check', (t) => {
    const dir = branchRepo(t, 'feature');
    assert.equal(run(dir, '--accept', '--main-branch=trunk').status, 0);
    assert.equal(conf(dir), 'check_command=npm test\nmain_branch=trunk\n');
    assert.equal(run(dir, '--no-check', '--stage=new', '--main-branch=develop').status, 0);
    assert.equal(conf(dir), 'main_branch=develop\nstage=new\n');
  });

  it('refuses a name git does not allow, or one with nothing to save it with, and writes nothing', (t) => {
    const dir = branchRepo(t, 'master');
    const before = snapshot(dir);
    for (const args of [['--accept', '--main-branch='], ['--accept', '--main-branch=a b'], ['--accept', '--main-branch=-x'],
      ['--accept', '--main-branch=x\nstage=live'], ['--main-branch=trunk'], ['--run', '--main-branch=trunk']]) {
      const res = run(dir, ...args);
      assert.equal(res.status, 2, JSON.stringify(args));
      assert.match(res.stderr, /--main-branch=/);
    }
    assert.deepEqual(snapshot(dir), before);
  });

  it('on a detached HEAD it names no branch and asks for one', (t) => {
    const dir = branchRepo(t, 'master');
    git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'x');
    git(dir, 'checkout', '-q', '--detach');
    assert.match(run(dir).stdout, /^Main branch: not found\..*--main-branch=/m);
    assert.equal(run(dir, '--accept').status, 0);
    assert.equal(conf(dir), 'check_command=npm test\n');
  });

  it('with no origin it says crews can build and review but not land, and what to add, with no push of an unconfirmed branch', (t) => {
    const dir = branchRepo(t, 'master');
    git(dir, 'remote', 'add', 'upstream', 'https://example.com/repo.git');
    const { stdout } = run(dir);
    assert.match(stdout, /no remote named origin.*build and review.*not land/i);
    assert.match(stdout, /git remote add origin <url>/);
    assert.doesNotMatch(stdout, /git push/);
    assert.doesNotMatch(run(branchRepo(t, 'master', { origin: true })).stdout, /no remote named origin/i);
  });

  it('the command printed for a read-only checkout saves branch, stage and check together',
    { skip: process.getuid?.() === 0 }, (t) => {
      const dir = branchRepo(t, 'master');
      const file = join(dir, '.nakama.conf');
      writeFileSync(file, '# note\n');
      chmodSync(file, 0o444);
      const res = run(dir, '--accept', '--stage=new');
      assert.equal(res.status, 1);
      const commands = commandsIn(res.stderr);
      assert.equal(commands.length, 1, res.stderr);

      chmodSync(file, 0o644);
      // The command holds what was accepted, whatever is checked out when it runs.
      git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/other');
      const saved = spawnSync(commands[0], { shell: true, encoding: 'utf8' });
      assert.equal(saved.status, 0, saved.stderr);
      assert.equal(conf(dir), '# note\ncheck_command=npm test\nstage=new\nmain_branch=master\n');
      assert.equal(existsSync(join(dir, 'ran.marker')), false);
    });

  it('after the first save every such command still carries the confirmed branch, with no flag for it',
    { skip: process.getuid?.() === 0 }, (t) => {
      for (const branch of ['trunk', 'main']) {
        for (const flag of ['--command=true', '--no-check']) {
          const dir = branchRepo(t, 'feature');
          const file = join(dir, '.nakama.conf');
          assert.equal(run(dir, '--accept', `--main-branch=${branch}`).status, 0);
          chmodSync(file, 0o444);
          const [command] = commandsIn(run(dir, flag).stderr);

          chmodSync(file, 0o644);
          writeFileSync(file, 'main_branch=other\n');
          const saved = spawnSync(command, { shell: true, encoding: 'utf8' });
          assert.equal(saved.status, 0, saved.stderr);
          assert.match(conf(dir), new RegExp(`^main_branch=${branch}$`, 'm'), `${branch} ${flag}`);
        }
      }
    });
});

describe('Dash redirects (477)', () => {
  function fixture(t) {
    const { dir, cleanup } = createScratchRepo();
    t.after(cleanup);
    writeFileSync(join(dir, '.gitignore'), 'test.log\n');
    writeFileSync(join(dir, 'test.js'), 'console.log("out"); console.error("one failed"); process.exitCode = 7;');
    return dir;
  }

  for (const op of ['&>', '&>>']) {
    it(`holds the README ${op} that real Dash reports as successful on exit 7`, (t) => {
      const dir = fixture(t);
      const command = `node test.js ${op} test.log`;
      writeFileSync(join(dir, 'README.md'), '## Tests\n\n```bash\n' + command + '\n```\n');
      const dash = (line) => spawnSync('dash', ['-c', line], { cwd: dir, encoding: 'utf8' });
      const unsafe = dash(command);
      if (unsafe.error?.code === 'ENOENT') return t.skip('Dash unavailable');
      assert.equal(unsafe.status, 0);
      assert.match(unsafe.stderr, /one failed/);
      assert.equal(dash('node test.js > test.log 2>&1').status, 7);
      const shown = run(dir);
      assert.match(shown.stderr, /> file 2>&1/);
      assert.doesNotMatch(shown.stdout, /Proposed:|node test.js/);
    });

    for (const command of [`node test.js ${op} test.log`, `node test.js "${op}"`, `sh -c 'node test.js ${op} test.log'`]) {
      for (const flag of ['--accept=1', '--command', '--save-check', '--run']) {
        it(`refuses ${command} on ${flag} without running or changing any setting`, (t) => {
          const dir = fixture(t);
          writeFileSync(join(dir, 'README.md'), '## Tests\n\n```bash\n' + command + '\n```\n');
          const original = `check_command=${flag === '--run' ? command : 'true'}\n`;
          writeFileSync(join(dir, '.nakama.conf'), original);
          const arg = ['--command', '--save-check'].includes(flag) ? `${flag}=${command}` : flag;
          const result = run(dir, arg, ...(flag === '--run' ? [] : ['--stage=live', '--main-branch=trunk']));
          const output = result.stdout + result.stderr;
          assert.equal(result.status, 1, output);
          assert.match(output, /Dash.*> file 2>&1.*script file/);
          assert.doesNotMatch(output, /green|Running once|Proposed:/);
          assert.equal(conf(dir), original);
          assert.equal(existsSync(join(dir, 'test.log')), false);
        });
      }
    }

    it(`captures both streams and preserves exit status with portable ${op.slice(1)}`, (t) => {
      const dir = fixture(t);
      const log = join(dir, 'test.log');
      writeFileSync(log, 'old\n');
      const failed = run(dir, `--command=node test.js ${op.slice(1)} test.log 2>&1`);
      assert.equal(failed.status, 1);
      assert.match(failed.stdout, /FINDING.*exited 7/);
      const first = (op === '&>>' ? 'old\n' : '') + 'out\none failed\n';
      assert.equal(readFileSync(log, 'utf8'), first);
      writeFileSync(join(dir, 'test.js'), 'console.log("ok"); console.error("err");');
      const passed = run(dir, '--run');
      assert.equal(passed.status, 0, passed.stderr);
      assert.match(passed.stdout, /green/);
      assert.equal(readFileSync(log, 'utf8'), (op === '&>>' ? first : '') + 'ok\nerr\n');
    });
  }

  it('a held README in an otherwise empty repo asks for a command without proposing the self-check', (t) => {
    const { dir, cleanup } = createScratchRepo();
    t.after(cleanup);
    writeFileSync(join(dir, 'README.md'), '## Tests\n\n`node test.js &> test.log`\n');
    const shown = run(dir);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stderr, /> file 2>&1/);
    assert.match(shown.stdout, /--command=/);
    assert.doesNotMatch(shown.stdout, /self-check|Proposed:/);
    assert.equal(run(dir, '--decline').status, 0);
    assert.equal(conf(dir), null);
  });

  it('runs a script file that needs a literal operator', (t) => {
    const dir = fixture(t);
    writeFileSync(join(dir, 'test.sh'), "echo '&>' >&2\n");
    const result = run(dir, '--command=true && sh test.sh 2>&1');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^&>$/m);
  });
});
