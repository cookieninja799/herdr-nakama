// Setup shared by the pre-commit test files.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScratchRepo, runInstaller } from './scratch-repo.mjs';

// Git 2.25 ignores GIT_CONFIG_GLOBAL, so isolate both global config locations.
export const home = createScratchRepo({ git: false });
after(home.cleanup);
process.env.HOME = home.dir;
process.env.XDG_CONFIG_HOME = join(home.dir, '.config');
delete process.env.GIT_CONFIG_GLOBAL;
process.env.GIT_CONFIG_NOSYSTEM = '1';

export const chain = '(exit $?) && /bin/sh -c \'cd -P "./$(unset GIT_DIR; git rev-parse --show-cdup 2>/dev/null)" || exit; set -- "$(k=scripts/hooks/pre-commit; c="$(git rev-parse --git-common-dir)" || exit; g="$(git rev-parse --git-dir)" || exit; if ! [ "$g" -ef "$c" ]; then m=; if [ "$c/../.git" -ef "$c" ]; then w="$(unset GIT_DIR GIT_WORK_TREE; git -C "$c/.." rev-parse --is-inside-work-tree)" || exit; [ "$w" != true ] || m="$c/../$k"; fi; if [ -x "$m" ] && grep -qs "nakama-hook: config-from-main" "$m.mjs"; then k="$m"; elif [ -n "$m" ] && [ -e "$m.mjs" ] || [ -e "$k" ] || [ -e "$m" ]; then echo "Nakama: no current kit pre-commit in the main checkout; update the main checkout" >&2; exit; fi; fi; [ -x "$k" ] || k=:; printf %s "$k")"; [ -n "$1" ] || exit; "$1"\' || exit';
export const mainHooks = (dir) => join(realpathSync(dir), 'scripts/hooks');

export function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
}

export function installedRepo() {
  const repo = createScratchRepo();
  const res = runInstaller(repo.dir);
  assert.equal(res.status, 0, res.stderr);
  git(repo.dir, 'config', 'user.name', 'Test');
  git(repo.dir, 'config', 'user.email', 'test@example.com');
  return repo;
}

export function setCheck(dir, cmd) {
  writeFileSync(join(dir, '.nakama.conf'), `check_command=${cmd}\n`);
}

export function commit(dir, name = 'f.txt', env = process.env) {
  writeFileSync(join(dir, name), `${Math.random()}\n`);
  git(dir, 'add', name);
  return spawnSync('git', ['commit', '-q', '-m', 'x'], { cwd: dir, env, encoding: 'utf8' });
}
