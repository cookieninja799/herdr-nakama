#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

function normalize(path) {
  return path.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}

const [requested, ...folders] = process.argv.slice(2);
const target = normalize(requested ?? '');
let root;
if (folders[0] === '--root') {
  folders.shift();
  root = folders.shift() ?? '';
}
if (!/^[\w.-]+\/[\w.-]+$/.test(target) || !folders.length ||
    (root !== undefined && !/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(root))) {
  console.error('Usage: node scripts/check-copies.mjs <owner>/<name> [--root <full-commit-id>] <folder> ...');
  process.exit(2);
}

// A caller's checkout must not override the folder being inspected.
// GIT_CONFIG narrows "git config" to one file, but "git push" ignores it.
// Deny transports even on Git versions predating GIT_NO_LAZY_FETCH.
const env = { ...process.env, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_SHALLOW_FILE', 'GIT_INDEX_FILE', 'GIT_CONFIG']) delete env[key];

function git(cwd, args, input) {
  try {
    return execFileSync('git', args, { cwd, env, input, encoding: 'utf8', stdio: 'pipe' }).replace(/\n$/, '');
  } catch {
    throw Error('cannot run git ' + args[0]);
  }
}

function requireFullRepo(folder) {
  if (git(folder, ['rev-parse', '--is-shallow-repository']) !== 'false') throw Error('shallow repository');
  if (git(folder, ['rev-parse', '--show-prefix'])) throw Error('not a repository root');
}

function matches(url) {
  const path = url.replace(/^[\w+.-]+:\/\/[^/]+\/+|^(?:\[[^\]]+\]|(?:[^/@]+@)?(?:\[[^\]]+\]|[^/:]+)):\/*/, '');
  return path !== url && normalize(path) === target;
}

// Direct branch destinations have no remote name for "remote get-url".
// Git chooses the longest matching prefix, once, preferring pushInsteadOf for pushes.
function directUrls(value, rules) {
  function rewrite(kind) {
    const rule = rules.find(r => r.kind === kind && value.startsWith(r.prefix));
    return rule && rule.base + value.slice(rule.prefix.length);
  }
  return [rewrite('insteadof') ?? value, rewrite('pushinsteadof')];
}

// Older Git versions omit these files from "git remote". Both formats
// live in the common directory, including when inspected from a worktree.
function legacySettings(folder) {
  const common = resolve(folder, git(folder, ['rev-parse', '--git-common-dir']));
  const entries = [];
  for (const kind of ['remotes', 'branches']) {
    const dir = join(common, kind);
    let names;
    try {
      names = readdirSync(dir);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const name of names) {
      const lines = readFileSync(join(dir, name), 'utf8').split('\n');
      const urls = kind === 'branches'
        ? [lines[0].split('#')[0]]
        : lines.filter(line => line.startsWith('URL:')).map(line => line.slice(4));
      for (const url of urls) entries.push([kind + '/' + name, url.trim()]);
    }
  }
  return entries;
}

function unsafeSettings(folder) {
  const settings = git(folder, ['config', '--null', '--list']).split('\0').filter(Boolean).map(entry => {
    const split = entry.indexOf('\n');
    return split < 0 ? [entry, ''] : [entry.slice(0, split), entry.slice(split + 1)];
  });
  const rules = [];
  for (const [key, prefix] of settings) {
    const match = /^url\.(.*)\.(pushinsteadof|insteadof)$/.exec(key);
    if (match) rules.push({ base: match[1], kind: match[2], prefix });
  }
  rules.sort((a, b) => b.prefix.length - a.prefix.length);

  const failures = new Set();
  for (const name of git(folder, ['remote']).split('\n').filter(Boolean)) {
    const key = 'remote.' + name + '.';
    const explicit = settings.some(([setting]) => setting === key + 'pushurl');
    for (const push of [false, true]) {
      const args = ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), '--', name];
      if (git(folder, args).split('\n').some(matches)) {
        failures.add(key + (push && explicit ? 'pushurl' : 'url'));
      }
    }
  }
  const direct = settings.filter(([key]) => /^(branch\.|push\.|remote\.pushdefault$|remote\..*\.push$)/.test(key));
  for (const [key, value] of [...direct, ...legacySettings(folder)]) {
    if (directUrls(value, rules).some(url => url && matches(url))) failures.add(key);
  }
  return [...failures];
}

try {
  if (!root) {
    requireFullRepo('.');
    root = git('.', ['rev-list', '--max-parents=0', 'HEAD']);
    if (!root || root.includes('\n')) throw Error('specify a single root with --root');
  }
  console.log('Old root: ' + root);
  let found = false;
  for (const folder of folders) {
    try {
      requireFullRepo(folder);
      const type = git(folder, ['cat-file', '--batch-check=%(objecttype)'], root + '\n');
      if (type === root + ' missing') {
        console.log('PASS ' + folder + ' (old root absent)');
        continue;
      }
      if (type !== 'commit') throw Error('cannot verify old root');
      found = true;
      // Git 2.25 lacks worktree list -z. Fail closed on quoted paths.
      const lines = git(folder, ['worktree', 'list', '--porcelain']).split('\n');
      const paths = lines.filter(line => line.startsWith('worktree ')).map(line => line.slice(9));
      if (!paths.length) throw Error('cannot list worktrees');
      const failures = [];
      for (const path of paths) {
        try {
          if (!path.startsWith('/')) throw Error('cannot resolve worktree path');
          requireFullRepo(path);
          for (const key of unsafeSettings(path)) failures.push(path + ': ' + key);
        } catch (error) {
          failures.push(path + ': ' + error.message);
        }
      }
      if (failures.length) throw Error(failures.join(', '));
      console.log('PASS ' + folder + ' (no matching destination)');
    } catch (error) {
      console.log('FAIL ' + folder + ' (' + error.message + ')');
      process.exitCode = 1;
    }
  }
  if (!found) {
    console.log('FAIL no listed folder holds the old root');
    process.exitCode = 1;
  }
} catch (error) {
  console.error('Cannot determine old root: ' + error.message);
  process.exitCode = 1;
}
console.log('Not covered: folders not on the list, other machines, pushes to URLs typed by hand, or includeIf onbranch settings for inactive branches.');
