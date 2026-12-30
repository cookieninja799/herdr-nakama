// v1 137: the README install reference matches what the installer does.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeBin, createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';

import { startCommand } from '../kit/scripts/setup-crew.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

const mixedCrew = ['--builder', 'codex:gpt-5', '--reviewer', 'claude-code:opus'];
const readme = readPlainReadme(REPO_ROOT);

function section(title) {
  const start = readme.indexOf(`\n## ${title}\n`);
  assert.notEqual(start, -1, `README has no section: ${title}`);
  const end = readme.indexOf('\n## ', start + 4);
  return readme.slice(start, end === -1 ? undefined : end);
}

const reference = section('Install reference');
const installed = section('What gets installed');

// The paths a table row names. A bare file name takes the folder of the first
// name in its cell; `<role>` stands for each name listed after the colon.
function tablePaths() {
  const paths = [];
  for (const line of installed.split('\n').filter((l) => l.startsWith('| `'))) {
    const [, cell, description] = line.split('|');
    const names = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const folder = names[0].slice(0, names[0].lastIndexOf('/') + 1);
    for (const name of names) {
      const path = name.includes('/') ? name : folder + name;
      if (!path.includes('<role>')) {
        paths.push(path);
        continue;
      }
      const roles = description.split(':')[1].replace(/\./g, '').split(',').map((r) => r.trim());
      paths.push(...roles.map((role) => path.replace('<role>', role)));
    }
  }
  return paths;
}

function manifestDestinations() {
  const dir = join(REPO_ROOT, 'kit', 'manifest.d');
  return readdirSync(dir).flatMap((name) =>
    readFileSync(join(dir, name), 'utf8')
      .split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => line.split(':')[1]));
}

const covers = (row, path) => (row.endsWith('/') ? path.startsWith(row) : row === path);

// The entries of the closing file list, one indented line each.
function wouldWrite(stdout) {
  const lines = stdout.split('\n');
  const start = lines.findIndex((line) => line.startsWith('Would write ('));
  assert.notEqual(start, -1, `no Would write list in:\n${stdout}`);
  const end = lines.indexOf('', start);
  return lines.slice(start + 1, end).map((line) => line.trim());
}

function files(root, rel = '') {
  return readdirSync(join(root, rel)).flatMap((name) => {
    const child = rel ? `${rel}/${name}` : name;
    if (child === '.git') return [];
    return statSync(join(root, child)).isDirectory() ? files(root, child) : [child];
  });
}

describe('README requirements (v1 191)', () => {
  it('name the origin remote that landing needs', () => {
    const requirements = section('Quickstart').split('\n').find((line) => line.startsWith('Requirements:'));
    assert.match(requirements, /remote named `origin`/);
    assert.match(requirements, /push/);
  });
});

describe('README on where the installer stops (v1 263)', () => {
  it('the requirements name the layouts that are refused', () => {
    const quickstart = section('Quickstart');
    const requirements = quickstart.slice(quickstart.indexOf('\nRequirements:'), quickstart.indexOf('\nAny one supported harness'));
    for (const name of ['bare repository with worktrees', 'submodule', 'separate Git directory']) {
      assert.match(requirements, new RegExp(`refuses[^.]*${name}`), name);
    }
  });

  it('the known limits no longer name what is fixed', () => {
    const limits = section('Known limits');
    for (const fixed of [/bare repository/, /submodule/, /separate Git directory/, /ignore `docs\/`/, /`plans_dir`/]) {
      assert.doesNotMatch(limits, fixed);
    }
  });
});

describe('README start command (v1 183)', () => {
  const quickstart = section('Quickstart');
  const step3 = quickstart.slice(quickstart.indexOf('\n3. '), quickstart.indexOf('\n> '));

  it('keeps the staffed command and gives installed pages for both sessions with --skip-skills', (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
    assert.equal(result.status, 0, result.stderr);
    const step2 = quickstart.slice(quickstart.indexOf('\n2. Start your harness'), quickstart.indexOf('\n3. '));
    assert.ok(step2.includes('Start every navigator session with'));
    assert.match(step3, /same start command/);
    for (const [step, skill] of [[step2, 'navigator-start'], [step3, 'navigator']]) {
      const page = step.match(/With `--skip-skills`, ask it to read and follow `([^`]+)`/)?.[1];
      assert.equal(page, `docs/agents/skills/${skill}/SKILL.md`);
      assert.ok(readFileSync(join(repo.dir, page), 'utf8').trim());
    }
  });

  it('Quickstart follows both printed paths for paired navigator pages after a collision', t => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const folder = join(repo.dir, 'docs/agents/skills/navigator');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), 'local');
    const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trimEnd().split('\n');
    const step2 = quickstart.slice(quickstart.indexOf('\n2. Start your harness'), quickstart.indexOf('\n3. '));
    for (const [step, skill, line] of [[step2, 'navigator-start', lines.at(-1)], [step3, 'navigator', lines.at(-3)]]) {
      const cue = step.match(/If the installer prints a different path after `([^`]+)`, use that path instead/)?.[1];
      assert.ok(cue && line.endsWith(cue + ' docs/agents/skills/' + skill + '/SKILL.kit.md'));
      const path = line.split(cue + ' ').at(-1);
      assert.deepEqual(readFileSync(join(repo.dir, path)), readFileSync(join(REPO_ROOT, 'kit/skills', skill, 'SKILL.md')));
    }
  });

  it('step 3 gives the start command of every supported harness', () => {
    const adapters = join(REPO_ROOT, 'kit/adapters');
    for (const name of readdirSync(adapters)) {
      const adapter = JSON.parse(readFileSync(join(adapters, name, 'adapter.json'), 'utf8'));
      const command = startCommand(adapter, { model: 'MODEL', backend: 'BACKEND' })
        .replace('MODEL', '<model>').replace('BACKEND', '<backend>');
      assert.ok(step3.includes(`n ${adapter.name} run \`${command}\``), `${name}: ${command}`);
    }
  });

  it('step 3 and the navigator skill name the same command to print it', () => {
    const skill = readFileSync(join(REPO_ROOT, 'kit/skills/navigator/SKILL.md'), 'utf8');
    assert.ok(step3.includes('`node scripts/setup-crew.mjs --start-command`'));
    assert.ok(skill.includes('`node <root>/scripts/setup-crew.mjs --start-command`'));
  });
});

it('limits the preview to the proposed crew and distinguishes generated staffing from hashes', () => {
  assert.match(reference, /suggested crew unless you pass staffing flags.*If files would change.*crew and options/);
  assert.match(installed, /If files would change.*`Would write`/);
  assert.match(installed, /managed files.*staffing.*`generated`/);
  assert.ok(reference.includes('`.codex/hooks.json`'));
  assert.ok(tablePaths().includes('.codex/hooks.json'));
});

describe('README install reference (v1 137)', () => {
  let bin;
  let repo;
  let listed;
  let rolledUp;
  let written;
  let rerun;

  before(() => {
    bin = createFakeBin(undefined, { harnesses: ['claude', 'codex'] });
    repo = createScratchRepo();
    // Passing a PATH keeps the skills step, which a dry run only predicts.
    const env = { PATH: bin.binDir };
    const dry = (args) => {
      const run = runInstaller(repo.dir, { args: ['--dry-run', ...args], env });
      assert.equal(run.status, 0, run.stderr);
      return run.stdout;
    };
    listed = wouldWrite(dry(['--list', ...mixedCrew]));
    rolledUp = dry([]);
    const real = runInstaller(repo.dir, { args: mixedCrew, harnesses: ['claude', 'codex'] });
    assert.equal(real.status, 0, real.stderr);
    written = files(repo.dir);
    rerun = dry(['--skip-skills']);
  });

  after(() => {
    repo?.cleanup();
    bin?.cleanup();
  });

  it('every manifest destination has a table row', () => {
    const rows = tablePaths();
    const missing = manifestDestinations().filter((path) => !rows.some((row) => covers(row, path)));
    assert.deepEqual(missing, []);
  });

  it('every path a dry run lists has a table row', () => {
    const rows = tablePaths();
    assert.deepEqual(listed.filter((path) => !rows.some((row) => covers(row, path))), []);
  });

  it('every table row names something the installer writes', () => {
    const paths = [...manifestDestinations(), ...listed];
    assert.deepEqual(tablePaths().filter((row) => !paths.some((path) => covers(row, path))), []);
  });

  it('a dry run lists every file a real install writes', () => {
    assert.deepEqual(written.filter((path) => !listed.includes(path)), []);
  });

  it('the dry-run text names only paths the dry run lists', () => {
    const bullet = reference.split('\n').find((line) => line.startsWith('- `--dry-run`'));
    const sentence = bullet.match(/`Would write` list.*?\(one line/)?.[0];
    assert.ok(sentence, 'the --dry-run bullet should say what the Would write list includes');
    const named = [...sentence.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((n) => n !== 'Would write');
    assert.ok(named.includes('AGENTS.md') && !named.includes('skills-lock.json'), named.join(', '));
    assert.deepEqual(named.filter((path) => !listed.includes(path)), []);
    assert.doesNotMatch(rerun, /^Would write/m);
    assert.ok(listed.includes('.codex/hooks.json'));
  });

  it('the hook line is for a shell hook, last but before a closing exec or exit (v1 388)', () => {
    const step = reference.split('\n').find((line) => line.startsWith('3. Points `core.hooksPath`'));
    assert.match(step, /as the last command in your pre-commit shell hook, but before a closing `exec` or `exit`;/);
  });

  it('the --force line says what is left alone and where copies go (v1 230)', () => {
    const bullet = reference.split('\n').find((line) => line.startsWith('- `--force`'));
    for (const name of ['VISION.md', '.nakama.conf', 'environments.md', 'habits.md', 'standards.md', 'domain.md']) {
      assert.ok(bullet.includes(`\`${name}\``), `left alone: ${name}`);
    }
    assert.match(bullet, /left alone/);
    assert.match(bullet, /copied into a new folder under `nakama-replaced\/` in the Git directory/);
    const again = reference.split('\n').find((line) => line.startsWith('**Running it again**'));
    assert.match(again, /first copies `AGENTS\.md` into `nakama-replaced\/`/);
  });

  it('the lines the dry-run text quotes are what a dry run prints', () => {
    for (const line of ['Kit skills: skipped (dry run).']) {
      assert.ok(reference.includes(`\`${line}\``), `README should quote: ${line}`);
      assert.ok(rolledUp.includes(line), `a dry run should print: ${line}`);
    }
    assert.ok(reference.includes('`Nothing changed.`'));
    assert.ok(rerun.includes('\nNothing changed.\n'), rerun);
  });

  it('the skill folders are one line unless --list names each', () => {
    assert.match(rolledUp, /^ {2}\.agents\/skills\/, \.claude\/skills\/: \d+ skill folders \(--list names each\)$/m);
    assert.ok(listed.includes('.agents/skills/navigator'));
    assert.ok(listed.includes('.agents/skills/tdd'));
    assert.ok(reference.includes('- `--list`:'));
  });
});

// v1 265: the paths to give a formatter or linter.
describe('README lists the kit paths to ignore (v1 265)', () => {
  const tools = reference.split('\n### Your other tools\n')[1]?.split('\n### ')[0] ?? '';
  const block = tools.match(/```gitignore\n([\s\S]*?)```/);
  const listedPaths = block?.[1].split('\n').filter(Boolean) ?? [];
  // What Prettier, ESLint and TypeScript read, including generated staffing.
  const code = /\.(md|json|mjs|cjs|js|ts)$/;
  const kit = [...manifestDestinations().map((path) => path.replace(/:keep.*$/, '')), 'docs/agents/staffing.json'];

  it('every such manifest destination is covered', () => {
    assert.ok(block, 'README should have the list');
    assert.deepEqual(kit.filter((path) => code.test(path) && !listedPaths.some((row) => covers(row, path))), []);
  });

  it('every listed path covers something the kit writes', () => {
    assert.ok(block && listedPaths.length, 'README should have a nonempty list');
    assert.deepEqual(listedPaths.filter((row) => !kit.some((path) => covers(row, path))), []);
  });

  it('the Prettier command preserves a last ignore rule without a final newline', (t) => {
    const command = tools.match(/```sh\n([\s\S]*?)```/);
    assert.ok(command, 'README should have the Prettier command');
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const ignore = join(repo.dir, '.prettierignore');
    writeFileSync(ignore, 'dist');
    mkdirSync(join(repo.dir, '.herdr-nakama'));
    writeFileSync(join(repo.dir, '.herdr-nakama/manifest'), 'hash docs/agents/staffing.json\n');
    execFileSync('sh', ['-c', command[1]], { cwd: repo.dir });
    assert.equal(readFileSync(ignore, 'utf8'), 'dist\ndocs/agents/staffing.json\n');
  });
});

// v1 399: the cases the printed hook line does not cover.
describe('README says where a cd in the user hook skips the kit (v1 399)', () => {
  it('names the four cases and the brackets', () => {
    const step = reference.split('\n').find((line) => line.startsWith('3. '));
    assert.ok(step.includes('If your hook changes to a folder inside the checkout, the line goes back to the top by itself.'));
    assert.ok(step.includes('After a `cd` into another Git repo (a submodule, for one), into `.git` or out of the checkout, it can skip the kit\'s checks without a message. In a checkout opened with `git --git-dir ... --work-tree ...`, a `cd` even into a subfolder does the same'));
    assert.ok(step.includes('Put any such `cd` in brackets, as in `(cd vendor/lib && make)`.'));
  });
});

// v1 249: what the installer fetches, and when.
describe('README says what is fetched (v1 249)', () => {
  const quickstart = section('Quickstart').replace(/\s+/g, ' ');

  it('the kit skills are copied, without running a downloader', () => {
    const step = reference.split('\n').find((line) => line.startsWith('4. '));
    assert.match(step, /Copies the kit's own skills.*This fetches nothing\. Existing outside skills and `skills-lock\.json` stay untouched/);
    const row = installed.split('\n').find((line) => line.startsWith('| `.agents/skills/`'));
    assert.match(row, /copies only the bundled skills/);
    assert.doesNotMatch(readme, /npx skills add/);
    assert.doesNotMatch(readme, /npx herdr-nakama --install-matt-skills/);
  });

  it('the quickstart explains how to work without optional skills', () => {
    assert.ok(quickstart.includes('The installer copies only the bundled skills.'));
  });

  it('the Codex row names the navigator starter', () => {
    const row = installed.split('\n').find((line) => line.startsWith('| `docs/agents/adapters/codex/`'));
    assert.ok(row.includes('and `coordinate.mjs`, which starts a Codex navigator'));
  });

  it('the dispatch line shows how to start a builder in its own folder', () => {
    assert.match(section('How work moves'), /dispatch\.mjs <role> <ticket> \[--worktree BRANCH --cwd DIR\]/);
  });
});

// v1 433: the two refusals for where a write would land.
describe('README on links and two writes into one file (v1 433)', () => {
  it('lists both refusals and says linked docs and .claude folders still install', () => {
    const paragraph = reference.split('\n').find((line) => line.startsWith('**Links**'));
    assert.ok(paragraph, 'the install reference should have a Links paragraph');
    assert.match(paragraph, /stops, writing nothing/);
    assert.match(paragraph, /leave the repo through a link/);
    assert.match(paragraph, /into the Git directory/);
    assert.match(paragraph, /two writes would land in one file/);
    assert.match(paragraph, /A linked `docs` or `\.claude` folder still installs/);
  });
});

// v1 435: the way out for an install that was never committed.
describe('README removes an install that was never committed (v1 435)', () => {
  const removal = section('Remove the kit');
  const uncommitted = section('Remove an install you never committed');
  const bash = (text) => [...text.matchAll(/^( *)```bash\n([\s\S]*?)^\1```/gm)]
    .map(([, indent, body]) => body.replaceAll(new RegExp(`^${indent}`, 'gm'), ''));

  it('says how, and that untracked files of yours stay', () => {
    assert.match(removal, /\*\*Never committed the install\?\*\*.*\(#remove-an-install-you-never-committed\)/);
    assert.match(uncommitted, /your own untracked files stay/);
    assert.match(uncommitted, /Created a removal index for this first install/);
    assert.match(uncommitted, /uncommitted edits of yours/);
    // What test/remove-the-kit.test.mjs holds "Remove the kit" to holds here too.
    assert.doesNotMatch(uncommitted, /rm -r|git clean|git restore|git checkout|skills remove|manifest|template/);
  });

  it('limits removal staging to a fresh index', () => {
    assert.match(uncommitted, /only once.*Created a removal index for this first install/);
  });

  it('calls for manual cleanup of ignored Codex settings too', () => {
    assert.match(uncommitted, /ignored files such as `\.codex\/hooks\.json`.*remove only the kit’s additions by hand/i);
  });

  it('gives a fallback for a missing index and pauses for review before committing', () => {
    const [lead] = uncommitted.split('```bash');
    assert.match(lead, /no fresh removal index.*git status/);
    assert.match(uncommitted, /git add --[\s\S]*Review `git diff --cached`[\s\S]*git commit/);
  });

  it('the written steps leave the repo\'s own files as they were', () => {
    const repo = createScratchRepo();
    const bin = createFakeBin(undefined, { harnesses: ['claude', 'codex'] });
    try {
      const run = (command, args) => execFileSync(command, args, { cwd: repo.dir, encoding: 'utf8', stdio: 'pipe' });
      const put = (path, text) => writeFileSync(join(repo.dir, path), text);
      run('git', ['config', 'user.name', 'Scratch']);
      run('git', ['config', 'user.email', 'you@example.com']);
      mkdirSync(join(repo.dir, 'docs'));
      mkdirSync(join(repo.dir, 'scripts'));
      put('app.txt', 'app\n');
      put('AGENTS.md', 'my rules\n');
      put('scripts/mine.sh', 'echo mine\n');
      run('git', ['add', '-A']);
      run('git', ['commit', '-qm', 'base']);
      put('app.txt', 'app, edited\n');
      put('notes.txt', 'untracked\n');
      put('docs/mine.md', 'untracked\n');
      const own = ['app.txt', 'AGENTS.md', 'scripts/mine.sh', 'notes.txt', 'docs/mine.md'];
      const state = () => [run('git', ['status', '--porcelain', '-uall']), files(repo.dir).sort(),
        own.map((path) => readFileSync(join(repo.dir, path), 'utf8'))];
      const before = state();

      // Passing a PATH keeps the skills step, so the kit's own skills are installed too.
      const install = runInstaller(repo.dir, { args: mixedCrew, env: { PATH: bin.binDir } });
      assert.equal(install.status, 0, install.stderr);
      assert.match(install.stdout, /^Created a removal index for this first install:/m);

      assert.match(readFileSync(join(repo.dir, '.codex/hooks.json'), 'utf8'), /compact-reminder/);
      assert.match(readFileSync(join(repo.dir, '.claude/settings.json'), 'utf8'), /command-shape-hook/);
      const [hooks, look, revert, ...more] = bash(removal);
      const [stage, commit, ...others] = bash(uncommitted);
      assert.deepEqual([more, others], [[], []], 'steps 1 to 3, then stage and commit separately');
      for (const block of [hooks, stage, commit, look, revert]) run('bash', ['-e', '-c', block]);

      assert.deepEqual(state(), before);
      assert.throws(() => run('git', ['config', '--local', '--get', 'core.hooksPath']));
    } finally {
      repo.cleanup();
      bin.cleanup();
    }
  });

  it('reverts only the kit\'s private/ line from a tracked .gitignore', () => {
    const repo = createScratchRepo();
    const bin = createFakeBin();
    try {
      const run = (command, args) => execFileSync(command, args, { cwd: repo.dir, encoding: 'utf8', stdio: 'pipe' });
      const put = (path, text) => writeFileSync(join(repo.dir, path), text);
      run('git', ['config', 'user.name', 'Scratch']);
      run('git', ['config', 'user.email', 'you@example.com']);
      put('.gitignore', 'dist/\n');
      run('git', ['add', '-A']);
      run('git', ['commit', '-qm', 'base']);
      const before = run('git', ['status', '--porcelain', '-uall']);

      const install = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
      assert.equal(install.status, 0, install.stderr);
      assert.equal(readFileSync(join(repo.dir, '.gitignore'), 'utf8'), 'dist/\nprivate/\n');

      const [hooks, , revert] = bash(removal);
      const [stage, commit] = bash(uncommitted);
      for (const block of [hooks, stage, commit, revert]) run('bash', ['-e', '-c', block]);

      assert.equal(readFileSync(join(repo.dir, '.gitignore'), 'utf8'), 'dist/\n');
      assert.equal(run('git', ['status', '--porcelain', '-uall']), before);
    } finally {
      repo.cleanup();
      bin.cleanup();
    }
  });

  it('guard: leaves an untracked .gitignore and a tracked .gitignore that already ignores private/ untouched', () => {
    for (const [tracked, initial] of [[false, 'dist/\n'], [true, 'dist/\nprivate/\n']]) {
      const repo = createScratchRepo();
      const bin = createFakeBin();
      try {
        const run = (command, args) => execFileSync(command, args, { cwd: repo.dir, encoding: 'utf8', stdio: 'pipe' });
        const put = (path, text) => writeFileSync(join(repo.dir, path), text);
        run('git', ['config', 'user.name', 'Scratch']);
        run('git', ['config', 'user.email', 'you@example.com']);
        put('app.txt', 'app\n');
        if (tracked) put('.gitignore', initial);
        run('git', ['add', '-A']);
        run('git', ['commit', '-qm', 'base']);
        if (!tracked) put('.gitignore', initial);
        const before = run('git', ['status', '--porcelain', '-uall']);

        const install = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
        assert.equal(install.status, 0, install.stderr);

        const [hooks, , revert] = bash(removal);
        const [stage, commit] = bash(uncommitted);
        for (const block of [hooks, stage, commit, revert]) run('bash', ['-e', '-c', block]);

        assert.equal(readFileSync(join(repo.dir, '.gitignore'), 'utf8'), tracked ? initial : `${initial}private/\n`);
        assert.equal(run('git', ['status', '--porcelain', '-uall']), before);
      } finally {
        repo.cleanup();
        bin.cleanup();
      }
    }
  });
});

// v1 436: the removal index.
describe('README leftover list names the diff index (v1 436)', () => {
  it('names it under the kit\'s own records', () => {
    const line = section('Remove the kit').split('\n').find((l) => l.startsWith("- **The kit's own records:**"));
    assert.match(line, /`herdr-nakama-diff-index`/);
    assert.match(line, /`worktrees\/<name>\/`/);
  });
});

it('explains how to refresh older kit skills without losing edits', () => {
  assert.match(reference, /never replaces an existing kit skill.*--force/i);
  assert.match(reference, /older kit skill.*move both.*owning checkout.*rerun.*keep your copies/i);
});

// v1 356: a stranger can start from the README alone.
describe('README stranger quickstart (v1 356)', () => {
  const quickstart = section('Quickstart');
  const rawReadme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
  const open = rawReadme.replace(/<details>[\s\S]*?<\/details>/g, '');

  const step1 = quickstart.slice(quickstart.indexOf('\n1. '), quickstart.indexOf('\n2. Start your harness'));

  const blocks = (text) => [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) =>
    m[1].split('\n').map((line) => line.trim()).filter(Boolean),
  );

  it('step 1 installs from npm only, in the target repo', () => {
    assert.match(step1.split('```')[0], /root of the git repo you want the crew in/);
    assert.deepEqual(blocks(step1), [['npx herdr-nakama']]);
    assert.doesNotMatch(step1, /clone/i);
  });

  it('cloning is a separate option after the steps, for changing the kit', () => {
    const option = quickstart.indexOf('\n### If you want to change the kit\n');
    assert.ok(option > quickstart.indexOf('\n3. '), 'the clone option should come after the numbered steps');
    assert.deepEqual(blocks(quickstart.slice(option))[0], [
      'git clone https://github.com/cookieninja799/herdr-nakama.git',
      'cd <your-repo>',
      'npx <path-to-this-checkout>',
    ]);
  });

  it('has no unpublished notice or placeholder clone URL', () => {
    assert.doesNotMatch(rawReadme, /isn['’]t published|not published|not tested from npm|<public[-]url>/i);
  });

  it('pins the kit version in the npm example', () => {
    const version = readFileSync(join(REPO_ROOT, 'VERSION'), 'utf8').trim();
    assert.equal(step1.match(/`npx herdr-nakama@([^`]+)`/)?.[1], version);
  });

  it('quickstart says how to install and start Herdr before the install step', () => {
    const beforeStep1 = quickstart.slice(0, quickstart.indexOf('\n1. '));
    assert.ok(beforeStep1.includes('`brew install herdr`'), 'missing Homebrew install command');
    assert.ok(beforeStep1.includes('`curl -fsSL https://herdr.dev/install.sh | sh`'), 'missing curl install command');
    assert.ok(beforeStep1.includes('run `herdr`'), 'missing how to start Herdr');
    assert.ok(beforeStep1.includes('`herdr workspace create --cwd <your-repo>`'), 'missing how to open the repo when Herdr is already running');
  });

  it('the landing step says how to add the origin remote and push main', () => {
    const moving = section('How work moves');
    assert.match(moving, /create an empty repository on your Git host/i);
    assert.ok(moving.includes('`git remote add origin <url>`'), 'missing git remote add origin');
    assert.ok(moving.includes('`git push -u origin main`'), 'missing push command for main');
  });

  it('the command guard warning advises blocking forced pushes on the Git host in 2 or 3 plain sentences', () => {
    const marker = 'The command guard reads each command as text.';
    const start = open.indexOf(marker);
    assert.ok(start > 0, 'guard warning should stay in the open');
    const paragraph = open.slice(start).split('\n\n')[0].replace(/\s+/g, ' ').trim();
    const sentences = paragraph.split(/(?<=\.)\s+/).filter(Boolean);
    assert.ok(sentences.length >= 2 && sentences.length <= 3, `expected 2 or 3 sentences, got ${sentences.length}: ${paragraph}`);
    assert.match(paragraph, /reads each command as text/i);
    assert.match(paragraph, /catches slips, not someone determined to get round it/i);
    assert.match(paragraph, /block forced pushes on your Git host, which holds however the command is spelled/i);
  });

  it('guard: already-covered stranger items stay intact', () => {
    const requirements = quickstart.split('\n').find((line) => line.startsWith('Requirements:'));
    assert.ok(requirements.includes('classic Herdr'));
    const step2 = quickstart.slice(quickstart.indexOf('\n2. Start your harness'), quickstart.indexOf('\n3. '));
    assert.ok(step2.includes('`/navigator-start`'));
    assert.match(step2, /walk you through setup/);
    assert.ok(section('First steps').includes('**Commit the install.**'));
    const warning = quickstart.indexOf("Run the installer only in a repo you trust. `npx` looks at that repo's own packages and npm settings first.");
    const localInstall = quickstart.indexOf('npx <path-to-this-checkout>');
    const npmInstall = quickstart.indexOf('npx herdr-nakama');
    assert.ok(warning > 0, 'Quickstart is missing the npx trust warning');
    assert.ok(localInstall > warning, 'trust warning must precede the first local install command');
    assert.ok(npmInstall > warning, 'trust warning must precede the npm install example');
  });
});
