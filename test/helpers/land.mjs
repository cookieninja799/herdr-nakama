// Fixtures shared by the land test files. Not a test file itself: scripts/test.mjs runs *.test.mjs.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideLand } from '../../kit/scripts/land-decision.mjs';
import { REPO_ROOT } from './scratch-repo.mjs';
import { makeTempRoot } from './temp.mjs';

export const KIT = join(REPO_ROOT, 'kit', 'scripts');

export const good = () => ({
  branch: 'ticket-1', mainBranch: 'main', currentBranch: 'main', force: false, dirty: false,
  branchExists: true, commitsAhead: 2, mainAheadOfOrigin: false, originOnly: [],
  permissionFiles: [], check: 'pass', checkCommand: 'npm test',
  review: {
    ticket: '1', branchHead: 'abc1234def', builders: [{ model: 'build-1', provider: 'maker-a' }], unreadable: 0,
    readable: [{ verdict: 'PASS', head: 'abc1234', model: 'rev-1', provider: 'maker-b', codeChangedSince: false }],
  },
  paste: { folder: '/w t', ticket: '1' },
});

export const withReviews = (readable, extra = {}) => ({ ...good(), review: { ...good().review, readable, ...extra } });

export const rv = (o) => ({ verdict: 'PASS', head: 'abc1234', model: 'rev-1', provider: 'maker-b', codeChangedSince: false, ...o });

// What settingsIn returns for a plain file of this text.
export const readsAs = (text) => ({ texts: [[text], [text]], links: [], dead: [] });

export const rules = (s) => decideLand(s).refusals.map((r) => r.rule);

// Seam 1: a local bare remote.
export function sh(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
}

export function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}

export function fixture(check = 'true') {
  const base = makeTempRoot('nakama-land-');
  const bare = join(base, 'remote.git');
  const work = join(base, 'work');
  sh(base, 'init', '-q', '--bare', bare);
  sh(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  sh(base, 'clone', '-q', bare, work);
  sh(work, 'config', 'user.name', 'Test');
  sh(work, 'config', 'user.email', 'test@example.com');
  sh(work, 'checkout', '-q', '-B', 'main');
  writeFileSync(join(work, 'a.txt'), 'a\n');
  writeFileSync(join(work, '.nakama.conf'), `check_command=${check}\n`);
  mkdirSync(join(work, 'docs', 'agents', 'adapters', 'x'), { recursive: true });
  writeFileSync(join(work, 'docs', 'agents', 'adapters', 'x', 'adapter.json'), JSON.stringify({ settings: { target: '.claude/settings.json' } }));
  sh(work, 'add', '.');
  sh(work, 'commit', '-q', '-m', 'base');
  sh(work, 'push', '-q', 'origin', 'main');
  mkdirSync(join(work, 'scripts'), { recursive: true });
  return { base, bare, work, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

export function commitOn(work, branch, file, text = 'x\n') {
  sh(work, 'switch', '-q', '-c', branch, 'main');
  writeFileSync(join(work, file), text);
  sh(work, 'add', file);
  sh(work, 'commit', '-q', '-m', `add ${file}`);
  sh(work, 'switch', '-q', 'main');
}

// Writes review lines into the call log in the git directory, as dispatch --log-result does.
export function logLines(f, lines) {
  const file = join(f.work, '.git', 'calls.jsonl');
  const text = lines.flat().map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })).join('\n');
  writeFileSync(file, `${text}\n`, { flag: 'a' });
}

export const buildLog = (ticket = '1') => ({ id: 'b1', callee: 'shipwright', ticket, result: 'DONE shipwright x: shipped', model: 'build-1', provider: 'maker-a' });

// A review as dispatch records it: a start line, then a result line with the same id.
export const reviewLog = (head, ticket = '1', over = {}) => {
  const id = `r${Math.random()}`;
  const base = { id, callee: 'swordsman', ticket, model: 'rev-1', provider: 'maker-b' };
  return [{ ...base, ...over, result: null }, { ...base, result: `PASS ${head}`, ...over }];
};

export function land(f, ...args) {
  return spawnSync(process.execPath, [join(KIT, 'land.mjs'), ...args], {
    cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, ...f.env },
  });
}

// A git that dies (SIGKILL) on one call and is the real git for every other. `pattern` is a shell
// `case` pattern over the arguments. It logs what died and every push it was asked for.
// While the file `alive` stands in the fixture's base, no call dies.
export const REAL_GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

export const landWithDeadGit = (f, pattern, ...args) => landWithBadGit(f, pattern, 'kill -9 $$', ...args);

// The same, with `action` (shell) in place of the death.
export function landWithBadGit(f, pattern, action, ...args) {
  const bin = join(f.base, 'bin');
  mkdirSync(bin);
  const died = join(f.base, 'died');
  const pushes = join(f.base, 'pushes');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
[ -e '${join(f.base, 'alive')}' ] || case "$*" in ${pattern}) echo "$*" >> '${died}'; ${action} ;; esac
case "$1" in push) echo "$*" >> '${pushes}' ;; esac
exec '${REAL_GIT}' "$@"
`);
  chmodSync(join(bin, 'git'), 0o755);
  const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), ...args], {
    cwd: f.work, encoding: 'utf8',
    env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
  });
  return { ...res, died: existsSync(died), pushes: existsSync(pushes) ? readFileSync(pushes, 'utf8') : '' };
}

export function mainWrites(f, files) {
  for (const [file, text] of Object.entries(files)) writeFileSync(join(f.work, file), text);
  sh(f.work, 'add', ...Object.keys(files));
  sh(f.work, 'commit', '-q', '-m', `main edits ${Object.keys(files)}`);
  sh(f.work, 'push', '-q', 'origin', 'main');
}
