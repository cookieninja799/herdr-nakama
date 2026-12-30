// v1 181: approved text is kept in the Git directory and saved into the project by one command.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO_ROOT, createTempGitDir } from './helpers/scratch-repo.mjs';

const SCRIPT = join(REPO_ROOT, 'kit', 'scripts', 'save-proposals.mjs');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

describe('save-proposals (v1 181)', () => {
  let repo;
  let drafts;
  const run = (args, cwd = repo.dir) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: 'utf8' });
  const at = (path) => join(repo.dir, path);
  const read = (path) => readFileSync(at(path), 'utf8');
  const add = (path, text) => {
    const draft = join(drafts, 'draft.md');
    writeFileSync(draft, text);
    return run([`--add=${path}`, `--from=${draft}`]);
  };
  const added = (path, text) => {
    const res = add(path, text);
    assert.equal(res.status, 0, res.stderr);
    return res;
  };
  // Rewrites the stored list the way a hand edit would, past the checks of --add.
  const store = () => join(repo.gitDir, 'nakama-proposals.json');
  const forge = (change) => writeFileSync(store(), JSON.stringify(change(JSON.parse(readFileSync(store(), 'utf8')))));

  beforeEach(() => {
    repo = createTempGitDir();
    drafts = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-drafts-')));
    mkdirSync(at('docs/agents'), { recursive: true });
    writeFileSync(at('docs/agents/habits.md'), 'Chosen numbers: none\n');
    writeFileSync(at('README.md'), 'mine\n');
  });
  afterEach(() => {
    repo.cleanup();
    rmSync(drafts, { recursive: true, force: true });
  });

  it('--add writes nothing in the project and prints the one command, which works from any folder', () => {
    added('VISION.md', '# Vision\n');
    const res = added('docs/agents/habits.md', 'Chosen numbers: 4\n');
    assert.equal(existsSync(at('VISION.md')), false);
    assert.equal(read('docs/agents/habits.md'), 'Chosen numbers: none\n');
    const command = res.stdout.trim().split('\n').at(-1).trim();
    const saved = spawnSync('sh', ['-c', command], { cwd: tmpdir(), env, encoding: 'utf8' });
    assert.equal(saved.status, 0, saved.stderr);
    assert.equal(read('VISION.md'), '# Vision\n');
    assert.equal(read('docs/agents/habits.md'), 'Chosen numbers: 4\n');
  });

  it('lists every file before it writes, writes them all and leaves other files alone', () => {
    chmodSync(at('docs/agents/habits.md'), 0o640);
    added('docs/agents/habits.md', 'Chosen numbers: 4,7\n');
    added('docs/adr/0001-first.md', 'Decision: é\n');
    added('.gitignore', 'private/\n');
    const res = run(['--save']);
    assert.equal(res.status, 0, res.stderr);
    const lines = res.stdout.split('\n');
    const wrote = lines.findIndex((l) => l.startsWith('Wrote'));
    for (const line of ['  replace docs/agents/habits.md', '  create  docs/adr/0001-first.md', '  create  .gitignore']) {
      const i = lines.indexOf(line);
      assert.ok(i !== -1 && i < wrote, `${line} must be listed before the write:\n${res.stdout}`);
    }
    assert.equal(read('docs/agents/habits.md'), 'Chosen numbers: 4,7\n');
    assert.equal(statSync(at('docs/agents/habits.md')).mode & 0o777, 0o640);
    assert.equal(read('docs/adr/0001-first.md'), 'Decision: é\n');
    assert.equal(read('.gitignore'), 'private/\n');
    assert.equal(read('README.md'), 'mine\n');
    assert.deepEqual(readdirSync(repo.dir).sort(), ['.git', '.gitignore', 'README.md', 'docs']);
    assert.deepEqual(readdirSync(at('docs/agents')), ['habits.md']);
    // The list is used up: a second run has nothing to write.
    const again = run(['--save']);
    assert.equal(again.status, 0);
    assert.match(again.stdout, /No proposals/);
  });

  it('without a flag it lists and writes nothing', () => {
    added('VISION.md', '# Vision\n');
    const res = run([]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /create {2}VISION\.md/);
    assert.equal(existsSync(at('VISION.md')), false);
  });

  it('a second proposal for a file replaces the first', () => {
    added('VISION.md', 'one\n');
    added('VISION.md', 'two\n');
    assert.equal(run(['--save']).status, 0);
    assert.equal(read('VISION.md'), 'two\n');
  });

  // Every refusal leaves the good proposal beside it unwritten too, and keeps the list.
  const refusesAll = (why, name) => {
    const res = run(['--save']);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, why);
    assert.ok(res.stderr.includes(name), res.stderr);
    assert.match(res.stderr, /Nothing was written/);
    assert.equal(existsSync(at('GLOSSARY.md')), false);
    assert.ok(existsSync(store()));
  };

  it('refuses a file changed since the proposal, and one created or deleted since', () => {
    added('GLOSSARY.md', 'terms\n');
    added('docs/agents/habits.md', 'Chosen numbers: 4\n');
    writeFileSync(at('docs/agents/habits.md'), 'Chosen numbers: 9\n');
    refusesAll(/changed since the proposal/, 'docs/agents/habits.md');
    assert.equal(read('docs/agents/habits.md'), 'Chosen numbers: 9\n');
    rmSync(at('docs/agents/habits.md'));
    refusesAll(/changed since the proposal/, 'docs/agents/habits.md');
    writeFileSync(at('docs/agents/habits.md'), 'Chosen numbers: none\n');
    added('VISION.md', 'proposed\n');
    writeFileSync(at('VISION.md'), 'the captain\'s own\n');
    refusesAll(/changed since the proposal/, 'VISION.md');
    assert.equal(read('VISION.md'), 'the captain\'s own\n');
  });

  it('a file that already holds the proposed text is no refusal', () => {
    added('GLOSSARY.md', 'terms\n');
    added('VISION.md', '# Vision\n');
    writeFileSync(at('VISION.md'), '# Vision\n');
    const res = run(['--save']);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(read('GLOSSARY.md'), 'terms\n');
  });

  for (const path of ['../outside.md', 'docs/../../outside.md', '/outside.md', '.git/notes.md', '.GIT/notes.md', 'docs/a\nb.md', '']) {
    it(`refuses the path ${JSON.stringify(path)}, when proposed and when saved`, () => {
      const absolute = path === '/outside.md' ? join(drafts, 'outside.md') : path;
      assert.equal(add(absolute, 'x\n').status, 1);
      assert.equal(existsSync(store()), false);
      added('GLOSSARY.md', 'terms\n');
      forge((list) => [...list, { path: absolute, base: null, text: 'x\n' }]);
      refusesAll(/not a path inside the project/, JSON.stringify(absolute));
      assert.equal(existsSync(join(drafts, 'outside.md')), false);
      assert.equal(existsSync(join(repo.dir, '..', 'outside.md')), false);
    });
  }

  it('refuses a file type that onboarding does not write', () => {
    for (const path of ['scripts/hooks/pre-commit', 'package.json', '.claude/settings.json', '.nakama.conf']) {
      const res = add(path, 'x\n');
      assert.equal(res.status, 1, path);
      assert.match(res.stderr, /only Markdown files and \.gitignore/);
    }
  });

  it('refuses a linked file, a linked folder and a hard link, also when the link came later', () => {
    const outside = join(drafts, 'target.md');
    writeFileSync(outside, 'outside\n');
    symlinkSync(outside, at('LINK.md'));
    symlinkSync(join(drafts, 'gone.md'), at('BROKEN.md'));
    linkSync(outside, at('HARD.md'));
    symlinkSync(drafts, at('linked'));
    for (const path of ['LINK.md', 'BROKEN.md', 'HARD.md', 'linked/new.md']) {
      const res = add(path, 'x\n');
      assert.equal(res.status, 1, path);
      assert.match(res.stderr, /link/);
    }
    added('GLOSSARY.md', 'terms\n');
    added('docs/adr/0001.md', 'x\n');
    symlinkSync(drafts, at('docs/adr'));
    refusesAll(/link/, 'docs/adr');
    assert.equal(existsSync(join(drafts, '0001.md')), false);
    assert.equal(readFileSync(outside, 'utf8'), 'outside\n');
  });

  it('refuses a folder where a file should go, and a file where a folder should go', () => {
    mkdirSync(at('folder.md'));
    assert.match(add('folder.md', 'x\n').stderr, /not a regular file/);
    assert.match(add('README.md/new.md', 'x\n').stderr, /not a folder/);
  });

  it('refuses a damaged list and an unknown flag with a message, not a stack', () => {
    writeFileSync(store(), '{"path":');
    const damaged = run(['--save']);
    assert.equal(damaged.status, 1);
    assert.match(damaged.stderr, /nakama-proposals\.json/);
    assert.doesNotMatch(damaged.stderr, /\n\s+at /);
    assert.equal(run(['--force']).status, 2);
    assert.equal(run(['--add=VISION.md']).status, 2);
  });

  it('works from a folder inside the project, where a sandboxed navigator starts', () => {
    writeFileSync(join(drafts, 'v.md'), 'v\n');
    const res = run(['--add=VISION.md', `--from=${join(drafts, 'v.md')}`], at('docs/agents'));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(run(['--save'], at('docs')).status, 0);
    assert.equal(read('VISION.md'), 'v\n');
  });
});
