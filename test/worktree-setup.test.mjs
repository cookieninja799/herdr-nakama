import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, lstatSync, existsSync, rmSync, copyFileSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

const script = join(REPO_ROOT, 'scripts', 'worktree-setup.sh');

describe('worktree-setup.sh', () => {
  it('links present dirs, skips missing ones, and is idempotent', () => {
    const wt = mkdtempSync(join(tmpdir(), 'nakama-wt-'));
    try {
      for (let i = 0; i < 2; i++) {
        const r = spawnSync('bash', [script, wt], { encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
      }
      for (const rel of ['.claude/skills', '.agents/skills', 'private']) {
        const present = existsSync(join(REPO_ROOT, rel));
        const linked = existsSync(join(wt, rel)) && lstatSync(join(wt, rel)).isSymbolicLink();
        assert.equal(linked, present, rel);
      }
    } finally {
      rmSync(wt, { recursive: true, force: true });
    }
  });

  it('links into a linked worktree when run from inside it', () => {
    const base = mkdtempSync(join(tmpdir(), 'nakama-linked-'));
    const main = join(base, 'main');
    const wt = join(base, 'wt');
    const git = (args, cwd = main) =>
      spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' });
    try {
      mkdirSync(main);
      assert.equal(git(['init', '-q']).status, 0);
      mkdirSync(join(main, 'scripts'));
      copyFileSync(script, join(main, 'scripts', 'worktree-setup.sh'));
      writeFileSync(join(main, 'README.md'), 'scratch\n');
      assert.equal(git(['add', '.']).status, 0);
      assert.equal(git(['commit', '-q', '-m', 'init']).status, 0);
      const add = git(['worktree', 'add', '-q', '-b', 'scratch-wt', wt]);
      assert.equal(add.status, 0, add.stderr);

      // The skills and private/ live only in the main checkout (git-ignored there).
      for (const rel of ['.claude/skills', '.agents/skills', 'private']) {
        mkdirSync(join(main, rel), { recursive: true });
      }

      // Run the copy that is inside the linked worktree, against the worktree.
      const r = spawnSync('bash', [join(wt, 'scripts', 'worktree-setup.sh'), wt], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      for (const rel of ['.claude/skills', '.agents/skills', 'private']) {
        const dest = join(wt, rel);
        assert.ok(lstatSync(dest).isSymbolicLink(), `${rel} not linked in worktree`);
        assert.equal(realpathSync(dest), realpathSync(join(main, rel)), rel);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('.gitignore ignores the symlinks the script creates (no trailing-slash patterns)', () => {
    const repo = mkdtempSync(join(tmpdir(), 'nakama-ign-'));
    try {
      spawnSync('git', ['init', '-q'], { cwd: repo });
      copyFileSync(join(REPO_ROOT, '.gitignore'), join(repo, '.gitignore'));
      mkdirSync(join(repo, '.claude'));
      mkdirSync(join(repo, '.agents'));
      const target = mkdtempSync(join(tmpdir(), 'nakama-ign-target-'));
      try {
        for (const rel of ['.claude/skills', '.agents/skills', 'private']) {
          symlinkSync(target, join(repo, rel));
          const r = spawnSync('git', ['check-ignore', '-q', rel], { cwd: repo });
          assert.equal(r.status, 0, `${rel} symlink is not ignored`);
        }
      } finally {
        rmSync(target, { recursive: true, force: true });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
