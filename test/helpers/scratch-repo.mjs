import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
  existsSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// An inherited GIT_DIR or GIT_INDEX_FILE beats `cwd` and would aim a fixture's git at the
// caller's repo. Importing this file clears every GIT_* variable for the whole test process;
// a test that needs one sets it itself, after the import.
// The index being committed is read first, for a test that checks the candidate itself.
export const SOURCE_INDEX = process.env.NAKAMA_SOURCE_INDEX || process.env.GIT_INDEX_FILE;
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];

// Dispatch fixtures choose their own caller and coordinator root, even when a crew pane runs the suite.
delete process.env.NAKAMA_ROLE;
delete process.env.NAKAMA_DEPTH;
delete process.env.NAKAMA_COORDINATOR_ROOT;

export const REPO_ROOT = join(import.meta.dirname, '..', '..');
export const INSTALLER_PATH = join(REPO_ROOT, 'install.sh');

// Folders not cleaned up by their test are removed when the test file's process ends. Not with temp.mjs's
// `after`: these fixtures are also made in `beforeEach`, where an `after` runs before the test starts.
const made = new Set();
process.on('exit', () => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
function makeDir(prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.add(dir);
  return dir;
}
// Removes a path once, then forgets it: whatever is made there later is not ours to remove.
function release(dir) {
  if (made.delete(dir)) rmSync(dir, { recursive: true, force: true });
}

const BASE_UTILS = [
  'basename',
  'cat',
  'chmod',
  'cp',
  'dirname',
  'mkdir',
  'mv',
  'rm',
  'tr',
  'wc',
];

// What `which` found, per PATH and name. Misses are not kept: a test may add the tool later.
const found = new Map();

function findExecutable(name) {
  const key = `${process.env.PATH}\0${name}`;
  if (found.has(key)) return found.get(key);
  const res = spawnSync('which', [name], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  found.set(key, res.stdout.trim());
  return found.get(key);
}

export function createFakeBin(tools = ['git', 'node', 'herdr'], { harnesses = ['claude'] } = {}) {
  const binDir = makeDir('nakama-bin-');

  for (const util of BASE_UTILS) {
    const target = findExecutable(util);
    if (target && !existsSync(join(binDir, util))) {
      symlinkSync(target, join(binDir, util));
    }
  }

  for (const tool of [...tools, ...harnesses]) {
    const dest = join(binDir, tool);
    if (existsSync(dest)) continue;
    const real = tool === 'git' || tool === 'node' ? findExecutable(tool) : null;
    if (real) {
      symlinkSync(real, dest);
    } else {
      writeFileSync(dest, tool === 'claude' ? '#!/bin/sh\necho "2.1.358 (Claude Code)"\n' : '#!/bin/sh\nexit 0\n');
      chmodSync(dest, 0o755);
    }
  }

  return {
    binDir,
    cleanup: () => release(binDir),
  };
}

// A temporary git directory: a git command run with GIT_DIR set to `gitDir` reads this
// instead of the real checkout's .git, so a test can point check-staffing or dispatch
// away from the real machine overlay in the repo's own git common directory
// (herdr-first 01). GIT_DIR must name the git directory itself (`gitDir`), not the
// scratch directory: a path that is not a git directory makes git fail rather than
// redirect.
export function createTempGitDir() {
  const dir = makeDir('nakama-gitdir-');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  execFileSync('git', ['init', '-q'], { cwd: dir, env });
  return {
    dir,
    gitDir: join(dir, '.git'),
    cleanup: () => release(dir),
  };
}

export function createScratchRepo({ git = true } = {}) {
  const dir = makeDir('nakama-scratch-');
  if (git) {
    execFileSync('git', ['init', '-q'], { cwd: dir });
  }
  return {
    dir,
    cleanup: () => release(dir),
  };
}

const BASH_BIN = findExecutable('bash') ?? '/bin/bash';

export function runInstaller(
  targetDir,
  {
    args = [],
    tools = ['git', 'node', 'herdr'],
    harnesses,
    env = {},
    installerPath = INSTALLER_PATH,
  } = {},
) {
  const fakeBin = env.PATH ? null : createFakeBin(tools, { harnesses });
  try {
    // Offline by default: tests that supply their own PATH (with a fake npx) exercise the skills step.
    const skillArgs = env.PATH || args.includes('--skip-skills') ? [] : ['--skip-skills'];
    const result = spawnSync(BASH_BIN, [installerPath, ...skillArgs, ...args, targetDir], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...(fakeBin ? { PATH: fakeBin.binDir } : {}),
        ...env,
      },
    });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      dir: targetDir,
    };
  } finally {
    if (fakeBin) fakeBin.cleanup();
  }
}
