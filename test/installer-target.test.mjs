import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeBin, createScratchRepo, INSTALLER_PATH, runInstaller } from './helpers/scratch-repo.mjs';

function scratch(t) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  return realpathSync(repo.dir);
}

// Every file and folder of the repo, its git folder included, with the bytes of each file.
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path, entry.isFile() ? readFileSync(path, 'base64') : ''];
    })
    .sort(([a], [b]) => a.localeCompare(b));
}

const elsewhere = {
  GIT_DIR: (other) => join(other, '.git'),
  GIT_COMMON_DIR: (other) => join(other, '.git'),
  GIT_WORK_TREE: (other) => other,
  GIT_CONFIG: (other) => join(other, '.git', 'config'),
};

for (const [name, value] of Object.entries(elsewhere)) {
  test(`an inherited ${name} does not move the install to another repo`, (t) => {
    const target = scratch(t);
    const other = scratch(t);
    const before = snapshot(other);

    const result = runInstaller(target, { env: { [name]: value(other) } });

    assert.equal(result.status, 0, result.stderr);
    const hooksPath = execFileSync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: target, encoding: 'utf8' });
    assert.equal(hooksPath.trim(), join(target, 'scripts', 'hooks'));
    assert.deepEqual(snapshot(other), before);
  });
}

test('two target folders are refused and nothing is written in either', (t) => {
  const first = scratch(t);
  const second = scratch(t);
  const before = [snapshot(first), snapshot(second)];
  const tools = createFakeBin();
  t.after(tools.cleanup);

  const result = spawnSync('/bin/bash', [INSTALLER_PATH, first, '--skip-skills', second], {
    env: { ...process.env, PATH: tools.binDir },
    encoding: 'utf8',
  });

  assert.notEqual(result.status, 0, result.stdout);
  assert.ok(result.stderr.includes(first) && result.stderr.includes(second), result.stderr);
  assert.deepEqual([snapshot(first), snapshot(second)], before);
});
