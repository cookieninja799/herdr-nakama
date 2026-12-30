import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeBin, createScratchRepo, INSTALLER_PATH, runInstaller } from './helpers/scratch-repo.mjs';

for (const mode of ['current folder', 'folder argument', 'dry run']) {
  test(`refuses a subfolder before writing (${mode})`, (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const root = realpathSync(repo.dir);
    const pkg = join(root, 'pkg');
    mkdirSync(pkg);
    execFileSync('git', ['config', 'core.hooksPath', 'custom'], { cwd: root });

    const tools = createFakeBin();
    t.after(tools.cleanup);
    const args = ['--skip-skills'];
    if (mode === 'dry run') args.push('--dry-run');
    if (mode === 'folder argument') args.push(pkg);
    const result = spawnSync('/bin/bash', [INSTALLER_PATH, ...args], {
      cwd: mode === 'folder argument' ? root : pkg,
      env: { ...process.env, PATH: tools.binDir },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.split('\n').some(line => line.includes('install.sh') && line.includes(root)), result.stderr);
    assert.deepEqual(readdirSync(pkg), []);
    assert.deepEqual(readdirSync(root).sort(), ['.git', 'pkg']);
    assert.equal(execFileSync('git', ['config', 'core.hooksPath'], { cwd: root, encoding: 'utf8' }).trim(), 'custom');
  });
}

for (const kind of ['ordinary', 'linked', 'symlinked']) {
  test(`installs at the ${kind} worktree root`, (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    let target = repo.dir;
    if (kind === 'linked') {
      const git = (...args) => execFileSync('git', args, { cwd: repo.dir });
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial', '--allow-empty');
      target = join(repo.dir, 'linked');
      git('worktree', 'add', '-q', '--detach', target);
    } else if (kind === 'symlinked') {
      target = join(repo.dir, 'alias');
      symlinkSync(repo.dir, target, 'dir');
    }

    const result = runInstaller(target);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(target, '.herdr-nakama', 'version')));
  });
}
