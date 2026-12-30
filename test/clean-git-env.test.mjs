// Running a test file must not change the repo it was started from, even when the caller
// has GIT_DIR and GIT_INDEX_FILE set (a git hook does). Importing helpers/scratch-repo.mjs
// clears them. The caller's repo here is always a scratch one, never a real checkout.
import { createScratchRepo } from './helpers/scratch-repo.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TESTS = import.meta.dirname;

// These clear nothing because they inherit nothing: they build git's environment from an empty object.
const OWN_ENV = ['check-copies.test.mjs'];

// Reads the text only. A file that neither imports the helper nor clears GIT_* from process.env
// has to name `env` in every git call it makes. Not seen: git run through another script or
// through a wrapper that takes 'git' as an argument, what the `env` holds, and options that
// reach a call as one variable (those are flagged).
const CALLS_GIT = /\(\s*(['"`])git\1\s*,|\bexec(?:Sync)?\(\s*['"`]git\s/;
const DIRECT_CALLS = /\b(?:spawn|execFile)(?:Sync)?\(\s*(['"`])git\1|\bexec(?:Sync)?\(\s*['"`]git\s/g;
const IMPORTS_HELPER = /^(?:import|\}) [^\n]*['"](?:\.{1,2}\/)+helpers\/(?:scratch-repo|pre-commit-repo)\.mjs['"]/m;
const CLEARS_GIT = /startsWith\((['"])GIT_\1\)|\/\^\(?GIT_/;
const CLEARS_PROCESS = /delete process\.env\[/;
const STRINGS_AND_COMMENTS = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

// The code of the call that starts `text`, up to its closing bracket, without strings and comments.
function callCode(text) {
  const code = text.replace(STRINGS_AND_COMMENTS, "''");
  let depth = 0;
  for (const { 0: bracket, index } of code.matchAll(/[()]/g)) {
    depth += bracket === '(' ? 1 : -1;
    if (depth === 0) return code.slice(0, index + 1);
  }
  return code;
}
// `env` as an option (`env,` `env }` `env: x`), not as part of a value such as `env.dir`.
const namesEnv = (code) => /[{,]\s*env\s*[:,}]/.test(code);

function unprotected(text) {
  if (!CALLS_GIT.test(text) || IMPORTS_HELPER.test(text)) return false;
  if (!CLEARS_GIT.test(text)) return true;
  if (CLEARS_PROCESS.test(text)) return false;
  return [...text.matchAll(DIRECT_CALLS)].some((m) => !namesEnv(callCode(text.slice(m.index))));
}

function snapshot(dir) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  return {
    head: git('symbolic-ref', 'HEAD') + git('rev-parse', 'HEAD'),
    branches: git('for-each-ref'),
    index: git('ls-files', '-s'),
    worktrees: git('worktree', 'list', '--porcelain'),
    config: readFileSync(join(dir, '.git', 'config'), 'utf8'),
  };
}

describe('test files and the caller\'s repo', () => {
  // Files that import the helper: for their fixtures, or only to clear.
  for (const name of ['worktree-setup.test.mjs', 'personal-data.test.mjs', 'dispatch-tabs.test.mjs']) {
    it(`${name} leaves the caller's repo unchanged with GIT_DIR and GIT_INDEX_FILE set`, (t) => {
      const caller = createScratchRepo();
      t.after(caller.cleanup);
      const git = (...args) => execFileSync('git', args, { cwd: caller.dir });
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
        '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--allow-empty', '-m', 'base');
      writeFileSync(join(caller.dir, 'staged.txt'), 'staged\n');
      git('add', 'staged.txt');
      const before = snapshot(caller.dir);

      const env = { ...process.env, GIT_DIR: join(caller.dir, '.git'), GIT_INDEX_FILE: join(caller.dir, '.git', 'index') };
      delete env.NODE_TEST_CONTEXT; // the child is its own test run, not a worker of this one
      const r = spawnSync(process.execPath, ['--test', join(TESTS, name)], { cwd: caller.dir, env, encoding: 'utf8' });

      assert.deepEqual(snapshot(caller.dir), before);
      assert.equal(r.status, 0, r.stdout + r.stderr);
    });
  }

  it('every test file that calls git imports the helper or clears GIT_* for every call', () => {
    const files = readdirSync(TESTS, { recursive: true }).filter((f) => f.endsWith('.test.mjs'));
    const bad = files.filter((f) => !OWN_ENV.includes(f) && unprotected(readFileSync(join(TESTS, f), 'utf8')));
    assert.deepEqual(bad, [], 'add: import \'./helpers/scratch-repo.mjs\';');
  });

  it('the check flags a file that clears GIT_* for some of its git calls only', () => {
    const filtered = "const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));\n";
    const bare = "const run = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });\n";
    const clean = "spawnSync('git', ['log', '--format=%(x)'], { cwd: join(a, b), env });\n";
    assert.equal(unprotected(`${filtered}${bare}spawnSync('node', ['x.mjs'], { env });\n`), true);
    assert.equal(unprotected(`${filtered}${clean}${bare}`), true);
    assert.equal(unprotected(`${filtered}execSync('git init', { cwd });\n`), true);
    assert.equal(unprotected(`${filtered}execFileSync('git', ['init'], { cwd: env.dir });\n`), true, 'env in a value is not the option');
    assert.equal(unprotected(`${filtered}${clean}execSync('git init', { env: env });\n`), false);
    assert.equal(unprotected(`for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];\n${bare}`), false);
    assert.equal(unprotected(`import './helpers/scratch-repo.mjs';\n${filtered}${bare}`), false);
  });

  // Guard: passes on the old code too, since it tests the check above and not the helper.
  it('the check sees a git call with no protection, and accepts each kind of protection', () => {
    const call = "execFileSync('git', ['init'], { cwd });\n";
    assert.equal(unprotected(call), true);
    assert.equal(unprotected("execSync('git init');\n"), true);
    assert.equal(unprotected(`// see helpers/scratch-repo.mjs\n${call}`), true, 'a mention is not an import');
    assert.equal(unprotected("spawnSync('node', ['x.mjs']);\n"), false);
    assert.equal(unprotected(`import './helpers/scratch-repo.mjs';\n${call}`), false);
    assert.equal(unprotected(`import {\n  git,\n} from './helpers/pre-commit-repo.mjs';\n${call}`), false);
    assert.equal(unprotected("const env = keys.filter((k) => !k.startsWith('GIT_'));\nexecFileSync('git', ['init'], { env });\n"), false);
  });
});

it('scratch repos start without the enclosing pane mark or coordinator root', () => {
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import './helpers/scratch-repo.mjs';
    const { NAKAMA_ROLE, NAKAMA_DEPTH, NAKAMA_COORDINATOR_ROOT } = process.env;
    console.log(JSON.stringify({ NAKAMA_ROLE, NAKAMA_DEPTH, NAKAMA_COORDINATOR_ROOT }));
  `], { cwd: TESTS, env: {
    ...process.env, NAKAMA_ROLE: 'shipwright', NAKAMA_DEPTH: '1', NAKAMA_COORDINATOR_ROOT: '/other-project',
  } });
  assert.deepEqual(JSON.parse(output), {});
});
