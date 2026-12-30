import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkCommand } from '../kit/adapters/claude-code/command-shape.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// The words both pages use, each with a command the guard must refuse for it to stay true.
const REFUSALS = [
  ['`a && b`', 'a && b'],
  ['`;`', 'a; b'],
  ['`||`', 'a || b'],
  ['`&`', 'a & b'],
  ['pipes other than one trailing `less`, `more`, `head` or `tail`', 'a | grep b'],
  ['command substitution', 'echo $(a)'],
  ['heredocs', 'cat <<EOF'],
  ['multi-line commands', 'a\nb'],
  ['subshells', '(a)'],
  ['`pushd`/`popd`', 'pushd d'],
  ['`sh -c`', 'sh -c a'],
  ['`git commit -F`', 'git commit -F m'],
  ['`git commit --no-verify`', 'git commit --no-verify'],
  ['`git reset --hard`', 'git reset --hard'],
  ['a forced `git push`', 'git push --force'],
  ['`rm -rf`', 'rm -rf d'],
  ['a change to `core.hooksPath`', 'git config core.hooksPath d'],
];

for (const page of ['README.md', 'kit/adapters/claude-code/README.md']) {
  test(`${page} says what the command guard refuses, your own sessions included (v1 392)`, () => {
    const text = readFileSync(join(REPO_ROOT, page), 'utf8');
    const said = text.split('\n').find((line) => line.includes('checks Bash calls') || line.includes('checks every Bash command Claude Code runs'));
    assert.ok(said, 'missing what the guard checks');
    if (page === 'README.md') {
      assert.match(said, /When active, .*checks Bash calls/);
      assert.match(said, /before 2.1.295.*cannot start or times out/);
    }
    assert.match(said, /in your own sessions as well as crew panes/);
    for (const [words, command] of REFUSALS) {
      assert.ok(said.includes(words), `missing ${words}`);
      assert.equal(checkCommand(command).ok, false, `the guard allows ${command}`);
    }
  });
}
