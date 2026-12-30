// Run from the repo root, like scripts/test.mjs. The hook has already checked
// that the tracked files on disk agree with the commit's index.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, globSync, readFileSync, writeSync } from 'node:fs';
import { basename } from 'node:path';

const index = process.env.NAKAMA_COMMIT_INDEX;
delete process.env.NAKAMA_COMMIT_INDEX;

function touched() {
  // Include both names of a rename. A removed test cannot be run directly.
  const diff = execFileSync('git', ['diff', '--cached', '--no-renames', '--name-only', '-z'], {
    encoding: 'utf8',
    env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
  });
  const files = diff.split('\0').filter(Boolean);
  const tests = globSync('test/**/*.test.mjs').map(path => ({ path, text: readFileSync(path, 'utf8') }));
  const selected = new Set();
  for (const file of files) {
    if (['scripts/test.mjs', 'scripts/test-touched.mjs', 'package.json', '.nakama.conf'].includes(file)
        || file.startsWith('test/') && !file.endsWith('.test.mjs')) return null;

    // Match the basename so relative imports and installed kit paths count too.
    const matches = tests.filter(test => test.path === file || test.text.includes(basename(file)));
    if (file.endsWith('.test.mjs') && !existsSync(file)) return null;
    if (!matches.length && !file.endsWith('.md')) return null;
    for (const test of matches) selected.add(test.path);
  }
  return [...selected];
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

// Match the filters handled by scripts/test.mjs. NODE_OPTIONS separates
// arguments on spaces outside double quotes, with escapes inside quotes.
function hasTestFilter(options = '') {
  const filters = ['--test-name-pattern', '--test-skip-pattern', '--test-shard', '--test-rerun-failures', '--test-only'];
  let quoted = false;
  let arg = '';
  for (let i = 0; i <= options.length; i++) {
    const char = options[i];
    if (i === options.length || (char === ' ' && !quoted)) {
      if (arg.startsWith('--') && filters.includes(arg.split('=', 1)[0].replaceAll('_', '-'))) return true;
      arg = '';
    } else if (char === '"') {
      quoted = !quoted;
    } else if (quoted && char === '\\') {
      arg += options[++i];
    } else {
      arg += char;
    }
  }
  return false;
}

// A hook can itself run inside a Node test. Start an independent runner.
delete process.env.NODE_TEST_CONTEXT;
let tests = null;
try {
  // The full runner strips test filters from NODE_OPTIONS.
  if (!hasTestFilter(process.env.NODE_OPTIONS)) tests = touched();
} catch (error) {
  console.error('Cannot determine touched tests, running the suite.', error.message);
}
const mode = tests === null ? 'full suite' : tests.length ? 'selected tests' : 'no tests';
if (process.env.NAKAMA_CHECK_REPORT_FD === '3') {
  delete process.env.NAKAMA_CHECK_REPORT_FD;
  writeSync(3, mode);
}
if (tests === null) {
  run('npm', ['test']);
} else if (tests.length) {
  const quiet = 'test/helpers/quiet-stdin.mjs';
  const preload = existsSync(quiet) ? ['--import', './' + quiet] : [];
  run(process.execPath, [...preload, '--test', ...tests]);
} else {
  console.log('No touched tests.');
}
