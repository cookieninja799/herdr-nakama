// Ticket 372: one Fix line for every staged-files refusal before the checks run.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { git, installedRepo, setCheck } from './helpers/pre-commit-repo.mjs';

// f.txt and other.txt are committed, so only what a test changes can differ.
function cleanRepo(t) {
  const repo = installedRepo();
  t.after(repo.cleanup);
  const { dir } = repo;
  setCheck(dir, 'true');
  const write = (name, text) => writeFileSync(join(dir, name), text);
  write('f.txt', 'one\n');
  write('other.txt', 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--no-verify', '-m', 'base');
  const run = (...args) => spawnSync('git', ['commit', '-q', '-m', 'x', ...args], { cwd: dir, encoding: 'utf8' });
  return { dir, write, run };
}

// The Fix line of the staged-files refusal that `res` must be.
function fixLine(res) {
  assert.notEqual(res.status, 0, res.stdout);
  assert.match(res.stderr, /pre-commit blocked by the staged-files check/);
  return res.stderr.match(/^  Fix: (.*)$/m)[1];
}

function assertPasses(res) {
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout + res.stderr, /plans OK, check OK/);
}

describe('the staged-files refusal', () => {
  function retry({ dir, run }, refused) {
    const fix = fixLine(refused);
    assert.match(fix, /git add -u, then git commit with no file names/);
    assert.match(fix, /replaces any staged version/);
    assert.doesNotMatch(fix, /git (restore|reset)/);
    git(dir, 'add', '-u');
    assertPasses(run());
    return fix;
  }

  it('gives the same working fix beside a staged deletion, after git add -N and for an unstaged commit path', (t) => {
    const deleted = cleanRepo(t);
    git(deleted.dir, 'rm', 'other.txt');
    deleted.write('f.txt', 'two\n');
    const fix = retry(deleted, deleted.run('f.txt'));
    assert.equal(git(deleted.dir, 'show', 'HEAD:f.txt'), 'two');
    assert.equal(git(deleted.dir, 'ls-tree', 'HEAD', 'other.txt'), '');

    const marked = cleanRepo(t);
    marked.write('new.txt', 'text\n');
    git(marked.dir, 'add', '-N', 'new.txt');
    assert.equal(retry(marked, marked.run()), fix);
    assert.equal(git(marked.dir, 'show', 'HEAD:new.txt'), 'text');

    const partial = cleanRepo(t);
    partial.write('f.txt', 'two\n');
    partial.write('other.txt', 'staged\n');
    git(partial.dir, 'add', 'other.txt');
    partial.write('other.txt', 'worktree\n');
    assert.equal(retry(partial, partial.run('f.txt')), fix);
    assert.equal(git(partial.dir, 'show', 'HEAD:f.txt'), 'two');
    assert.equal(git(partial.dir, 'show', 'HEAD:other.txt'), 'worktree');
  });
});

describe('an untracked, malformed plan file', () => {
  it('blocks the commit through the plan check, and both copies of the page say so', (t) => {
    const { dir, write, run } = cleanRepo(t);
    mkdirSync(join(dir, 'docs/plans/demo/issues'), { recursive: true });
    write('docs/plans/demo/issues/01-a.md', '# 01: A\n');
    write('f.txt', 'two\n');
    git(dir, 'add', 'f.txt');
    const res = run();
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /pre-commit blocked by the plan check/);
    for (const page of ['kit/docs/agents/issue-tracker.md', 'docs/agents/issue-tracker.md']) {
      const text = readFileSync(join(REPO_ROOT, page), 'utf8');
      assert.doesNotMatch(text, /Untracked files do not block:/, page);
      assert.match(text, /untracked, malformed plan file still blocks, through the plan check/, page);
    }
  });
});
