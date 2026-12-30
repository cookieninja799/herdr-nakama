import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const script = join(import.meta.dirname, '../scripts/check-copies.mjs');
const target = 'owner/project';
const safe = 'git@alias:owner/project-private.git';

function fixture(t, publicRepo = target) {
  const dir = mkdtempSync(join(tmpdir(), 'copies-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
  };
  function git(cwd, ...args) {
    return execFileSync('git', ['-c', 'user.name=Example', '-c', 'user.email=git@example.com', ...args],
      { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  }
  function repo(name) {
    const path = join(dir, name);
    git(dir, 'init', '-q', path);
    git(path, 'commit', '-q', '--allow-empty', '-m', name);
    return path;
  }
  const old = repo('old');
  const root = git(old, 'rev-parse', 'HEAD');
  git(old, 'commit', '-q', '--allow-empty', '-m', 'second');
  function check(status, ...args) {
    const result = spawnSync(process.execPath, [script, publicRepo, ...args], { cwd: old, env, encoding: 'utf8' });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result.stdout;
  }
  return { dir, old, root, env, repo, git, check };
}

for (const [key, url] of [
  ['url', 'https://example.com/OWNER/Project.git/'],
  ['pushurl', 'ssh://git@alias:2222/owner/project/'],
  ['url', 'git@alias:owner/project.git'],
  ['pushurl', 'alias:Owner/PROJECT'],
  ['url', '[git@alias:22]:owner/project'],
]) {
  test('detects later ' + key + ' ' + url, t => {
    const { old, git, check } = fixture(t);
    git(old, 'remote', 'add', 'origin', safe);
    git(old, 'remote', 'add', 'second', safe);
    git(old, 'config', 'remote.second.pushurl', safe);
    git(old, 'config', '--add', 'remote.second.' + key, url);
    assert.ok(check(1, old).includes('remote.second.' + key));
  });
}

for (const rule of ['insteadOf', 'pushInsteadOf']) {
  test('Git expands ' + rule + ' for remotes and branch destinations', t => {
    const { old, git, check } = fixture(t);
    git(old, 'config', 'url.git@alias:owner/.' + rule, 'short:');
    git(old, 'remote', 'add', 'origin', 'short:project');
    git(old, 'config', 'branch.topic.pushRemote', 'short:project');
    git(old, 'config', 'remote.pushDefault', 'alias:owner/project');
    const report = check(1, old);
    assert.match(report, /remote.origin.url/);
    assert.match(report, /branch.topic.pushremote/i);
    assert.match(report, /remote.pushdefault/i);
  });
}

test('checks object presence independently of HEAD and reports coverage', t => {
  const { dir, old, root, repo, git, check } = fixture(t);
  git(old, 'remote', 'add', 'origin', safe);
  const fresh = join(dir, 'fresh');
  git(dir, 'clone', '-q', repo('source'), fresh);
  git(fresh, 'remote', 'set-url', 'origin', 'alias:owner/project');
  const report = check(0, '--root', root, old, fresh);
  for (const path of [old, fresh]) assert.ok(report.includes(path));
  assert.match(report, /folders not on the list.*other machines.*typed by hand/i);
  git(fresh, 'fetch', '-q', old, 'HEAD'); // brings the old root; git 2.25 refuses a fetch by commit id
  assert.match(check(1, fresh), /remote.origin.url/);
});

test('linked worktree shares history and reads its own config', t => {
  const { dir, old, git, check } = fixture(t);
  const linked = join(dir, 'linked');
  git(old, 'worktree', 'add', '-q', '--detach', linked);
  git(old, 'config', 'extensions.worktreeConfig', 'true');
  git(linked, 'config', '--worktree', 'branch.topic.remote', 'alias:owner/project');
  git(old, 'remote', 'add', 'origin', safe);
  git(linked, 'config', '--worktree', 'remote.origin.pushurl', 'alias:owner/project');
  const report = check(1, old);
  assert.ok(report.includes('linked'));
  assert.match(report, /remote.origin.pushurl/);
  assert.match(check(1, linked), /branch.topic.remote/);
});

test('reports every missing, non-repository and shallow folder', t => {
  const { dir, old, git, check } = fixture(t);
  const shallow = join(dir, 'shallow');
  git(dir, 'clone', '-q', '--depth=1', 'file://' + old, shallow);
  const empty = join(old, 'empty');
  mkdirSync(empty);
  const plain = join(dir, 'plain');
  mkdirSync(plain);
  const missing = join(dir, 'missing');
  const report = check(1, missing, empty, plain, shallow);
  for (const path of [missing, empty, plain, shallow]) assert.ok(report.includes('FAIL ' + path));
  assert.match(report, /shallow/i);
});

test('flags a remote configured with just a push URL', t => {
  const { old, git, check } = fixture(t);
  git(old, 'config', 'remote.publish.pushurl', 'alias:owner/project');
  assert.match(check(1, old), /remote.publish.pushurl/);
});

test('an explicit private push URL suppresses pushInsteadOf', t => {
  const { old, git, check } = fixture(t);
  git(old, 'config', 'url.git@alias:owner/.pushInsteadOf', 'short:');
  git(old, 'remote', 'add', 'origin', 'short:project');
  git(old, 'config', 'remote.origin.pushurl', safe);
  check(0, old);
});

test('normalizes the public target like a remote URL', t => {
  const { old, git, check } = fixture(t, 'Owner/Project.git/');
  git(old, 'remote', 'add', 'origin', 'alias:owner/project');
  assert.match(check(1, old), /remote.origin.url/);
});

test('prints the chosen root and fails if every listed copy lacks it', t => {
  const { old, root, check } = fixture(t);
  const absent = 'a'.repeat(40);
  const report = check(1, '--root', absent, old);
  assert.ok(report.includes(absent));
  assert.match(report, /no listed folder/i);
  const success = check(0, old);
  assert.ok(success.includes(root));
  assert.match(success, /Not covered:.*onbranch/i);
});

test('reads legacy remotes and branches with URL rewrites', t => {
  const { old, git, check } = fixture(t);
  git(old, 'config', 'url.git@alias:owner/.pushInsteadOf', 'short:');
  for (const kind of ['remotes', 'branches']) {
    mkdirSync(join(old, '.git', kind), { recursive: true });
  }
  writeFileSync(join(old, '.git/remotes/publish'), 'URL: short:project\nPush: main:main\n');
  writeFileSync(join(old, '.git/branches/topic'), 'alias:owner/project.git#main\n');
  const report = check(1, old);
  assert.ok(report.includes('remotes/publish'));
  assert.ok(report.includes('branches/topic'));
});

test('an inherited GIT_CONFIG does not change the verdict', t => {
  const { dir, old, env, git, check } = fixture(t);
  const other = join(dir, 'other-config');
  writeFileSync(other, '[branch "other"]\n\tpushRemote = alias:owner/project\n');
  git(old, 'remote', 'add', 'origin', safe);
  env.GIT_CONFIG = other;
  check(0, old);
  delete env.GIT_CONFIG; // set up the copy's own config, not the other file
  git(old, 'config', 'branch.topic.pushRemote', 'alias:owner/project');
  writeFileSync(other, '');
  env.GIT_CONFIG = other;
  assert.match(check(1, old), /branch.topic.pushremote/i);
});
