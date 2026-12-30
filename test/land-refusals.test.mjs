import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readlinkSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loosensSettings, settingsIn } from '../kit/scripts/land-decision.mjs';
import { adapterFieldProblems } from '../kit/scripts/check-adapters.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import {
  readsAs, sh, cleanEnv, fixture, commitOn, logLines, buildLog, reviewLog, land, REAL_GIT, landWithBadGit,
} from './helpers/land.mjs';

// v1 191: each refusal names the real cause and a step that ends in a landing.
describe('a land refusal names a fix that works', () => {
  const reviewed = (f, branch = 't1', file = 'one.txt', main = 'main') => {
    sh(f.work, 'switch', '-q', '-c', branch, main);
    mkdirSync(join(f.work, file, '..'), { recursive: true });
    writeFileSync(join(f.work, file), 'ticket\n');
    sh(f.work, 'add', file);
    sh(f.work, 'commit', '-q', '-m', `add ${file}`);
    sh(f.work, 'switch', '-q', main);
    const ticket = /\d+$/.exec(branch)[0];
    logLines(f, [{ ...buildLog(ticket), id: `b${ticket}` }, reviewLog(sh(f.work, 'rev-parse', branch), ticket)]);
  };
  const run = (body) => () => {
    const f = fixture();
    try { body(f); } finally { f.cleanup(); }
  };
  const refused = (res, rule) => {
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, new RegExp(`land refused by ${rule}`));
    return res.stderr;
  };
  const landedOn = (f, res, main = 'main', file = 'one.txt') => {
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^landed /m);
    assert.equal(sh(f.bare, 'show', `${main}:${file}`), 'ticket');
    assert.equal(sh(f.work, 'rev-parse', main), sh(f.bare, 'rev-parse', main));
    assert.equal(readFileSync(join(f.work, file), 'utf8'), 'ticket\n');
  };
  // Runs a printed command as a user would: in a shell, with no test hook set.
  const follow = (cwd, command) => {
    const res = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8', env: cleanEnv() });
    assert.equal(res.status, 0, `${command}\n${res.stderr}`);
    return res;
  };
  const quoted = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const pick = (text, start) => {
    const found = quoted(text).find((c) => c.startsWith(start));
    assert.ok(found, `no \`${start}...\` in:\n${text}`);
    return found;
  };
  // Agents never merge or push to main, so that step is the captain's, in words.
  const captainPushes = (f, said, main = 'main') => {
    assert.match(said, /ask the captain to .*push /);
    assert.doesNotMatch(said, /`git (push|commit|merge|pull)/);
    sh(f.work, 'push', '-q', 'origin', main);
  };

  it('no remote: names the missing origin, and adding it then pushing main ends in a landing', run((f) => {
    reviewed(f);
    sh(f.work, 'remote', 'remove', 'origin');
    sh(f.bare, 'update-ref', '-d', 'refs/heads/main');
    const said = refused(land(f, 't1'), 'origin-remote');
    assert.match(said, /no remote named origin/);
    assert.doesNotMatch(said, /nothing-to-land|already be landed|git fetch origin/);
    follow(f.work, pick(said, 'git remote add origin').replace('<url>', f.bare));
    captainPushes(f, said);
    landedOn(f, land(f, 't1'));
  }));

  it('main never pushed: says so, and pushing it ends in a landing', run((f) => {
    reviewed(f);
    sh(f.bare, 'update-ref', '-d', 'refs/heads/main');
    sh(f.work, 'update-ref', '-d', 'refs/remotes/origin/main');
    const said = refused(land(f, 't1'), 'main-on-origin');
    assert.match(said, /origin has no branch main/);
    assert.doesNotMatch(said, /nothing-to-land|already be landed/);
    captainPushes(f, said);
    landedOn(f, land(f, 't1'));
  }));

  for (const where of ['the shared checkout', "the ticket's worktree"]) {
    it(`main branch is master and main_branch is not set, from ${where}: setting it ends in a landing, and other staged work stays here`, run((f) => {
      sh(f.work, 'branch', '-m', 'main', 'master');
      sh(f.work, 'push', '-q', 'origin', 'master');
      sh(f.bare, 'symbolic-ref', 'HEAD', 'refs/heads/master');
      sh(f.work, 'push', '-q', 'origin', '--delete', 'main');
      reviewed(f, 't1', 'one.txt', 'master');
      const linked = join(f.base, 'linked');
      if (where !== 'the shared checkout') sh(f.work, 'worktree', 'add', '-q', linked, 't1');
      writeFileSync(join(f.work, 'other.txt'), 'not reviewed\n');
      sh(f.work, 'add', 'other.txt');
      const said = refused(land({ work: where === 'the shared checkout' ? f.work : linked }, 't1'), 'main-branch');
      assert.match(said, /no branch main here or on origin/);
      assert.match(said, /main_branch in \.nakama\.conf, and uses main when it is not set/);
      assert.ok(said.includes(join(realpathSync(f.work), '.nakama.conf')), said);
      assert.match(said, /commit that file alone/);
      assert.deepEqual(quoted(said), ['main_branch'], 'no command to run, so none that takes other staged work along');
      writeFileSync(join(f.work, '.nakama.conf'), 'check_command=true\nmain_branch=master\n');
      sh(f.work, 'commit', '-q', '-m', 'main_branch', '--', '.nakama.conf');
      captainPushes(f, said, 'master');
      assert.equal(sh(f.bare, 'ls-tree', '--name-only', 'master', 'other.txt'), '');
      sh(f.work, 'rm', '-q', '--cached', 'other.txt');
      landedOn(f, land(f, 't1'), 'master');
    }));
  }

  it("run from the ticket's worktree: names the shared checkout, and landing from there works", run((f) => {
    reviewed(f);
    const linked = join(f.base, 'linked');
    sh(f.work, 'worktree', 'add', '-q', linked, 't1');
    const said = refused(land({ work: linked }, 't1'), 'on-main');
    assert.ok(said.includes(`main is checked out in ${realpathSync(f.work)}`), said);
    assert.match(said, /land t1 from that folder/);
    assert.deepEqual(quoted(said), [], 'never the path of the copy of land in this worktree');
    landedOn(f, land(f, 't1'));
  }));

  const hookOn = (hooks, name, body) => {
    writeFileSync(join(hooks, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(hooks, name), 0o755);
  };

  it('origin refuses pushes to main: says origin refuses, never to run land again; a lost lock is no refusal', run((f) => {
    reviewed(f);
    const lock = join(f.bare, 'refs', 'heads', 'main.lock');
    writeFileSync(lock, '');
    assert.match(land(f, 't1').stderr, /pushing main failed[\s\S]*land again/);
    rmSync(lock);
    // Main moves on, so land pushes a rebased commit that the branch does not hold.
    writeFileSync(join(f.work, 'more.txt'), 'more\n');
    sh(f.work, 'add', 'more.txt');
    sh(f.work, 'commit', '-q', '-m', 'main moves on');
    sh(f.work, 'push', '-q', 'origin', 'main');
    const moved = sh(f.bare, 'rev-parse', 'main');
    hookOn(join(f.bare, 'hooks'), 'update', '[ "$1" != refs/heads/main ] || { echo "protected branch"; exit 1; }');
    const head = sh(f.work, 'rev-parse', 't1');
    const said = refused(land(f, 't1'), 'origin-takes-main');
    const [, checked] = said.match(/origin '([0-9a-f]{40,64}):refs\/heads\/main'/);
    assert.notEqual(checked, head);
    assert.ok(said.includes(`origin refuses the push to main, so pushing again fails the same way; the shared checkout was not touched.\ngit push failed (exit 1). Location withheld. Inspect locally with \`git push --dry-run --no-follow-tags origin '${checked}:refs/heads/main'\`. A dry run writes no refs and cannot reproduce server hooks.`), said);
    assert.doesNotMatch(said, /hook declined|protected branch|remote rejected|git said:|message above/);
    assert.ok(said.includes(`ask the captain whether to push t1, at its reviewed head commit ${head}, to origin, by the push rule in the role cards' shared rules. On their yes, push that commit to t1 on origin and open a pull request from it to main for the captain to merge.`), said);
    assert.doesNotMatch(said, /land again/);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), moved);
  }));

  // `[the file the ticket adds, the untracked file in its way, what git names]`
  const long = 'n'.repeat(250);
  for (const [file, mine, named] of [['one.txt', 'one.txt', 'one.txt'], ["it's a dir/one.txt", "it's a dir", "it's a dir"], ['one', 'one/mine.txt', 'one'], [long, long, long]]) {
    it(`untracked ${mine.slice(0, 20)} in the way of ${file.slice(0, 20)}: land says to move it out, and the next land then works`, run((f) => {
      if (named !== mine) {
        // The folder also holds a tracked file, which stays where it is.
        mkdirSync(join(f.work, named));
        writeFileSync(join(f.work, named, 'a.txt'), 'a\n');
        sh(f.work, 'add', named);
        sh(f.work, 'commit', '-q', '-m', 'folder');
        sh(f.work, 'push', '-q', 'origin', 'main');
        sh(f.work, 'switch', '-q', '-c', 'folder-gone');
        sh(f.work, 'rm', '-q', '-r', named);
        sh(f.work, 'commit', '-q', '-m', 'remove the folder');
        sh(f.work, 'switch', '-q', 'main');
      }
      reviewed(f, 't1', file, named === mine ? 'main' : 'folder-gone');
      sh(f.work, 'switch', '-q', 'main');
      reviewed(f, 't2', 'two.txt');
      writeFileSync(join(f.work, mine), 'mine\n');
      const says = (text) => {
        assert.ok(text.includes(`'${named}'`), text);
        assert.match(text, /untracked/);
        assert.ok(text.includes(`out of ${realpathSync(f.work)}`), text);
        assert.deepEqual(quoted(text), [], 'no command to run, so none that can go wrong');
      };
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /^landed /m);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
      says(res.stderr);
      // Not moved yet: the next land is refused, and names the same step.
      says(refused(land(f, 't2'), 'main-matches-origin'));

      renameSync(join(f.work, mine), join(f.base, 'mine'));
      landedOn(f, land(f, 't2'), 'main', 'two.txt');
      assert.equal(readFileSync(join(f.work, file), 'utf8'), 'ticket\n');
    }));
  }

  // v1 272: git does not list an ignored file in `git status`, and by default replaces it without a word.
  const ignore = (f, ...lines) => {
    writeFileSync(join(f.work, '.gitignore'), `${lines.join('\n')}\n`);
    sh(f.work, 'add', '.gitignore');
    sh(f.work, 'commit', '-q', '-m', 'ignore');
    sh(f.work, 'push', '-q', 'origin', 'main');
  };
  // t1 adds `file`, though git ignores it. `mine` is the user's own path, made after that.
  const ignoredInTheWay = (f, file, mine) => {
    sh(f.work, 'config', 'advice.addIgnoredFile', 'false');
    sh(f.work, 'switch', '-q', '-c', 't1');
    mkdirSync(join(f.work, file, '..'), { recursive: true });
    writeFileSync(join(f.work, file), 'ticket\n');
    sh(f.work, 'add', '-f', file);
    sh(f.work, 'commit', '-q', '-m', 'add an ignored file');
    sh(f.work, 'switch', '-q', 'main');
    logLines(f, [{ ...buildLog('1'), id: 'b1' }, reviewLog(sh(f.work, 'rev-parse', 't1'), '1')]);
    mkdirSync(join(f.work, mine, '..'), { recursive: true });
    writeFileSync(join(f.work, mine), 'mine\n');
    assert.equal(sh(f.work, 'status', '--porcelain'), '', 'git status says nothing about it');
  };
  const saysInTheWay = (f, text, named) => {
    assert.ok(text.includes(`'${named}'`), text);
    assert.match(text, /untracked or ignored/);
    assert.ok(text.includes(`out of ${realpathSync(f.work)}`), text);
    assert.doesNotMatch(text, /remove them/, "never to delete the user's file");
    assert.deepEqual(quoted(text), [], 'no command to run, so none that can go wrong');
  };
  const keptThenLanded = (f, file, mine, named) => {
    const before = sh(f.work, 'rev-parse', 'main');
    const res = land(f, 't1');
    assert.equal(readFileSync(join(f.work, mine), 'utf8'), 'mine\n');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^landed /m);
    assert.equal(sh(f.bare, 'show', `main:${file}`), 'ticket');
    saysInTheWay(f, res.stderr, named);
    assert.equal(sh(f.work, 'rev-parse', 'main'), before);
    assert.equal(sh(f.work, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
    assert.equal(sh(f.work, 'status', '--porcelain'), '', 'nothing half moved');
  };
  for (const [name, lines, file, mine, named, exclude] of [
    ['an ignored file in the way is kept', ['local.txt'], 'local.txt', 'local.txt', 'local.txt'],
    ['an ignored file in an ignored folder is kept', ['mine/'], 'mine/notes.txt', 'mine/notes.txt', 'mine/notes.txt'],
    ['a file ignored only in this clone is kept', ['local.txt'], 'local.txt', 'local.txt', 'local.txt', true],
    ['an ignored folder in the way is kept', ['mine/'], 'mine', 'mine/notes.txt', 'mine'],
    ['an ignored file where the ticket needs a folder is kept', ['mine'], 'mine/one.txt', 'mine', 'mine'],
  ]) {
    it(name, run((f) => {
      if (exclude) writeFileSync(join(f.work, '.git', 'info', 'exclude'), `${lines.join('\n')}\n`);
      else ignore(f, ...lines);
      ignoredInTheWay(f, file, mine);
      keptThenLanded(f, file, mine, named);
    }));
  }

  it('an ignored link in the way is kept', run((f) => {
    ignore(f, 'link');
    ignoredInTheWay(f, 'link', 'link');
    rmSync(join(f.work, 'link'));
    symlinkSync('a.txt', join(f.work, 'link'));
    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    saysInTheWay(f, res.stderr, 'link');
    assert.equal(readlinkSync(join(f.work, 'link')), 'a.txt');
  }));

  it('an ignored file is kept when main is brought level', run((f) => {
    ignore(f, 'local.txt');
    reviewed(f);
    const other = join(f.base, 'other');
    sh(f.base, 'clone', '-q', f.bare, other);
    writeFileSync(join(other, 'local.txt'), 'theirs\n');
    sh(other, 'add', '-f', 'local.txt');
    sh(other, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '-m', 'theirs');
    sh(other, 'push', '-q', 'origin', 'HEAD:main');
    writeFileSync(join(f.work, 'local.txt'), 'mine\n');
    saysInTheWay(f, refused(land(f, 't1'), 'main-matches-origin'), 'local.txt');
    assert.equal(readFileSync(join(f.work, 'local.txt'), 'utf8'), 'mine\n');
    renameSync(join(f.work, 'local.txt'), join(f.base, 'mine'));
    landedOn(f, land(f, 't1'));
  }));

  it('the steps for an ignored file in the way end in a landing', run((f) => {
    ignore(f, 'local.txt');
    reviewed(f, 't2', 'two.txt');
    ignoredInTheWay(f, 'local.txt', 'local.txt');
    keptThenLanded(f, 'local.txt', 'local.txt', 'local.txt');
    saysInTheWay(f, refused(land(f, 't2'), 'main-matches-origin'), 'local.txt');
    renameSync(join(f.work, 'local.txt'), join(f.base, 'mine'));
    landedOn(f, land(f, 't2'), 'main', 'two.txt');
    assert.equal(readFileSync(join(f.work, 'local.txt'), 'utf8'), 'ticket\n');
    assert.equal(readFileSync(join(f.base, 'mine'), 'utf8'), 'mine\n');
  }));

  it('other ignored files do not stop a land', run((f) => {
    ignore(f, 'local.txt', 'mine/', 'dir/*.log');
    reviewed(f, 't1', 'dir/one.txt');
    mkdirSync(join(f.work, 'mine'));
    mkdirSync(join(f.work, 'dir'), { recursive: true });
    const files = ['local.txt', 'mine/notes.txt', 'dir/x.log'];
    for (const file of files) writeFileSync(join(f.work, file), 'mine\n');
    const res = land(f, 't1');
    landedOn(f, res, 'main', 'dir/one.txt');
    assert.doesNotMatch(res.stderr, /not moved/);
    for (const file of files) assert.equal(readFileSync(join(f.work, file), 'utf8'), 'mine\n');
  }));

  it('the merge that land prints for the shared checkout keeps an ignored file', run((f) => {
    ignore(f, 'local.txt');
    ignoredInTheWay(f, 'local.txt', 'local.txt');
    const lock = join(f.work, '.git', 'refs', 'heads', 'main.lock');
    rmSync(join(f.work, 'local.txt'));
    writeFileSync(lock, '');
    const res = land(f, 't1');
    rmSync(lock);
    assert.equal(res.status, 0, res.stderr);
    writeFileSync(join(f.work, 'local.txt'), 'mine\n');
    const merge = pick(res.stderr, 'git merge');
    const tried = spawnSync('sh', ['-c', merge], { cwd: f.work, encoding: 'utf8', env: cleanEnv() });
    assert.notEqual(tried.status, 0, tried.stdout);
    assert.equal(readFileSync(join(f.work, 'local.txt'), 'utf8'), 'mine\n');
    rmSync(join(f.work, 'local.txt'));
    follow(f.work, merge);
    assert.equal(sh(f.work, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'main'));
  }));

  it('the merge printed with the --ticket advice keeps ignored files too', run((f) => {
    for (const plan of ['aa', 'bb']) {
      mkdirSync(join(f.work, 'docs', 'plans', plan, 'issues'), { recursive: true });
      writeFileSync(join(f.work, 'docs', 'plans', plan, 'issues', '1-x.md'), 'x\n');
    }
    sh(f.work, 'add', 'docs');
    sh(f.work, 'commit', '-q', '-m', 'plans');
    sh(f.work, 'push', '-q', 'origin', 'main');
    reviewed(f);
    assert.match(pick(refused(land(f, 't1'), 'ticket-path'), 'git merge'), / --no-overwrite-ignore /);
  }));

  it('an ignored file is kept when the checkout left main during the check and is put back', run((f) => {
    // main tracks local.txt; the branch `without` does not, and ignores it.
    writeFileSync(join(f.work, 'local.txt'), 'main\n');
    writeFileSync(join(f.work, '.nakama.conf'), `check_command=cd '${f.work}' && git switch -q without && echo mine > local.txt\n`);
    sh(f.work, 'add', '.');
    sh(f.work, 'commit', '-q', '-m', 'local');
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'switch', '-q', '-c', 'without');
    sh(f.work, 'rm', '-q', 'local.txt');
    writeFileSync(join(f.work, '.gitignore'), 'local.txt\n');
    sh(f.work, 'add', '.gitignore');
    sh(f.work, 'commit', '-q', '-m', 'without');
    sh(f.work, 'switch', '-q', 'main');
    reviewed(f);
    const before = sh(f.bare, 'rev-parse', 'main');
    const res = land(f, 't1');
    assert.equal(readFileSync(join(f.work, 'local.txt'), 'utf8'), 'mine\n');
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /could not switch to main/);
    saysInTheWay(f, res.stderr, 'local.txt');
    assert.equal(sh(f.bare, 'rev-parse', 'main'), before, 'nothing pushed');
    assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
  }));

  it('a HEAD that cannot go back on main is said, and the printed step puts it there', run((f) => {
    reviewed(f);
    const res = landWithBadGit(f, "'symbolic-ref HEAD '*", 'echo "no HEAD" >&2; exit 1', 't1');
    assert.ok(res.died, 'the call under test was never made');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /HEAD could not be put back on main\nno HEAD\nHEAD is detached/);
    follow(f.work, pick(res.stderr, 'git switch'));
    assert.equal(sh(f.work, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
    assert.equal(sh(f.work, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'main'));
    assert.equal(sh(f.work, 'status', '--porcelain'), '');
  }));

  it('moving the checkout runs no checkout or merge hook', run((f) => {
    reviewed(f);
    const ran = join(f.base, 'ran');
    for (const name of ['post-checkout', 'post-merge']) {
      hookOn(join(f.work, '.git', 'hooks'), name, `[ "$1" = "$2" ] || [ "$(pwd -P)" != '${realpathSync(f.work)}' ] || echo ${name} >> '${ran}'`);
    }
    landedOn(f, land(f, 't1'));
    assert.equal(existsSync(ran) ? readFileSync(ran, 'utf8') : '', '');
  }));

  // Origin takes the push, but the client never hears it, so its origin/main stays where it was.
  const pushUnheard = `ref=refs/remotes/origin/main; old=$('${REAL_GIT}' rev-parse "$ref"); '${REAL_GIT}' "$@"; '${REAL_GIT}' update-ref "$ref" "$old"`;
  for (const fake of ['tag', 'branch']) {
    it(`a push origin took before the connection dropped is landed, and the checkout follows; a refused push is not, though a local ${fake} origin/main says so`, run((f) => {
      reviewed(f);
      const hooks = join(f.work, '.git', 'hooks');
      hookOn(hooks, 'pre-push', `read -r _ sha _; git ${fake} origin/main "$sha"; exit 1`);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stdout);
      assert.doesNotMatch(res.stdout, /landed/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(sh(f.work, 'rev-parse', 'refs/heads/main'), before);
      rmSync(join(hooks, 'pre-push'));
      sh(f.work, fake, '-d', ...(fake === 'branch' ? ['-f'] : []), 'origin/main');

      const drops = landWithBadGit(f, "'push '*", `${pushUnheard}; echo 'fatal: the remote end hung up unexpectedly' >&2; exit 128`, 't1');
      assert.ok(drops.died, 'the push was never made');
      assert.doesNotMatch(drops.stderr, /failed|land again/);
      landedOn(f, drops);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
    }));
  }

  it('a push origin took, with another commit already on top, is landed too', run((f) => {
    reviewed(f);
    const more = `${pushUnheard}
      new=$('${REAL_GIT}' -C '${f.bare}' -c user.name=x -c user.email=x@example.com commit-tree -p main -m later 'main^{tree}')
      '${REAL_GIT}' -C '${f.bare}' update-ref refs/heads/main "$new"; exit 128`;
    landedOn(f, landWithBadGit(f, "'push '*", more, 't1'));
  }));

  for (const answers of [true, false]) {
    it(`a clone that stopped fetching main, and origin took the push unheard: ${answers ? 'landed' : 'when main cannot be fetched, land claims neither'}`, run((f) => {
      reviewed(f);
      sh(f.work, 'push', '-q', 'origin', 't1');
      sh(f.work, 'config', 'remote.origin.fetch', '+refs/heads/t1:refs/remotes/origin/t1');
      const pushed = join(f.base, 'pushed');
      const fetch = answers ? ':' : `[ ! -e '${pushed}' ] || exit 1`;
      const res = landWithBadGit(f, "'push '*|'fetch '*", `if [ "$1" = push ]; then touch '${pushed}'; ${pushUnheard}; exit 128; fi; ${fetch}`, 't1');
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'ticket', 'origin took it');
      if (answers) return landedOn(f, res);
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /cannot tell whether origin took/);
      assert.doesNotMatch(res.stdout, /landed/);
      assert.doesNotMatch(res.stderr, /pushing main failed/);
    }));
  }

  it('a push lost to a commit that a local replacement puts on top of it is not landed', run((f) => {
    writeFileSync(join(f.work, '.nakama.conf'), 'check_command=test ! -e two.txt\n');
    sh(f.work, 'commit', '-q', '-am', 'check');
    sh(f.work, 'push', '-q', 'origin', 'main');
    reviewed(f);
    reviewed(f, 't2', 'two.txt');
    sh(f.work, 'replace', '--graft', 't2', 't1');
    // t2 reaches origin just before the push of t1, and the check then fails on it.
    const res = landWithBadGit(f, "'push '*", `'${REAL_GIT}' push -q origin t2:main`, 't1');
    assert.ok(res.died, 'the push was never made');
    assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 't2'));
    assert.doesNotMatch(res.stdout, /landed/);
    // Ignoring the graft, land rebases t1 onto the real t2 and the check sees two.txt.
    refused(res, 'check-passes');
  }));

  for (const took of [true, false]) {
    it(`origin out of reach after the push (it ${took ? 'took' : 'did not take'} the commit): land claims neither, and says to look on the git host`, run((f) => {
      reviewed(f);
      reviewed(f, 't2', 'two.txt');
      if (took) writeFileSync(join(f.work, 'one.txt'), 'mine\n');
      const res = landWithBadGit(f, "'push '*", `${took ? pushUnheard : ':'}; mv '${f.bare}' '${f.bare}.gone'; exit 128`, 't1');
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /cannot tell whether origin took/);
      renameSync(`${f.bare}.gone`, f.bare);
      assert.match(res.stderr, /look at main on your git host, not at origin\/main here/);
      assert.deepEqual(quoted(res.stderr), [], 'no command to run: a clone may not fetch main, or may fetch another branch in its place');
      const id = /If main there has commit ([0-9a-f]{40}), t1 landed/.exec(res.stderr)[1];
      assert.equal(sh(f.bare, 'rev-list', 'main').split('\n').includes(id), took);
      if (took) rmSync(join(f.work, 'one.txt'));
      const next = took ? 't2' : 't1';
      landedOn(f, land(f, next), 'main', took ? 'two.txt' : 'one.txt');
      assert.equal(readFileSync(join(f.work, 'one.txt'), 'utf8'), 'ticket\n');
    }));
  }

  // v1 284: the push breaks, origin takes the commit, and the same branch is landed again.
  // `pushed` keeps the commit of the broken push, so a test can let origin take it late.
  const brokenPush = (f, after = ':') => {
    const pushed = join(f.base, 'pushed');
    const res = landWithBadGit(f, "'push '*", `for a; do last="$a"; done; echo "\${last%%:*}" > '${pushed}'; ${after}; exit 128`, 't1');
    assert.ok(res.died, 'the push was never made');
    assert.equal(res.status, 1, res.stdout + res.stderr);
    return { res, commit: readFileSync(pushed, 'utf8').trim() };
  };
  const moveMain = (f) => {
    writeFileSync(join(f.work, 'moved.txt'), 'x\n');
    sh(f.work, 'add', 'moved.txt');
    sh(f.work, 'commit', '-q', '-m', 'main moves');
    sh(f.work, 'push', '-q', 'origin', 'main');
  };
  const alreadyThere = (f, res) => {
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^t1 is already on origin\/main/m);
    assert.equal(sh(f.work, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'main'));
    assert.equal(readFileSync(join(f.work, 'one.txt'), 'utf8'), 'ticket\n');
    assert.equal(sh(f.work, 'status', '--porcelain', '--untracked-files=no'), '');
    assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
  };

  for (const rebased of [false, true]) {
    it(`a push that broke and that origin took late: the next land of ${rebased ? 'a rebased branch' : 'the branch'} brings main level and says so`, run((f) => {
      reviewed(f);
      if (rebased) moveMain(f);
      const { res, commit } = brokenPush(f);
      assert.match(res.stderr, /pushing main failed/);
      assert.equal(commit === sh(f.work, 'rev-parse', 't1'), !rebased);
      sh(f.work, 'push', '-q', 'origin', `${commit}:refs/heads/main`);
      alreadyThere(f, land(f, 't1'));
      // Level once, it is an ordinary landed branch again.
      refused(land(f, 't1'), 'nothing-to-land');
    }));
  }

  it('after "cannot tell whether origin took", the next land of the branch brings main level', run((f) => {
    reviewed(f);
    const { res } = brokenPush(f, `${pushUnheard}; mv '${f.bare}' '${f.bare}.gone'`);
    assert.match(res.stderr, /cannot tell whether origin took/);
    renameSync(`${f.bare}.gone`, f.bare);
    alreadyThere(f, land(f, 't1'));
  }));

  // Guard: passes before v1 284 too.
  it('a branch that never had a commit of its own still gets nothing-to-land', run((f) => {
    sh(f.work, 'branch', 't1');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    moveMain(f);
    const res = land(f, 't1');
    refused(res, 'nothing-to-land');
    assert.doesNotMatch(res.stdout + res.stderr, /already on origin/);
  }));

  it('when the checkout cannot be moved after a late push, nothing of the user\'s changes and land says why', run((f) => {
    reviewed(f);
    const { commit } = brokenPush(f);
    sh(f.work, 'push', '-q', 'origin', `${commit}:refs/heads/main`);
    const before = sh(f.work, 'rev-parse', 'main');
    writeFileSync(join(f.work, 'a.txt'), 'edited\n');
    refused(land(f, 't1'), 'clean-tree');
    assert.equal(readFileSync(join(f.work, 'a.txt'), 'utf8'), 'edited\n');
    sh(f.work, 'restore', 'a.txt');
    writeFileSync(join(f.work, 'one.txt'), 'mine\n');
    const res = land(f, 't1');
    const said = refused(res, 'main-matches-origin');
    assert.match(said, /t1 is already on origin\/main/);
    assert.match(said, /one\.txt/);
    assert.equal(readFileSync(join(f.work, 'one.txt'), 'utf8'), 'mine\n');
    assert.equal(sh(f.work, 'rev-parse', 'main'), before);
    rmSync(join(f.work, 'one.txt'));
    alreadyThere(f, land(f, 't1'));
  }));
});

// v1 312: `git worktree prune` drops the entry of every worktree whose folder is away.
describe('land and the worktrees of the user', () => {
  const run = (body, check) => () => {
    const f = fixture(check);
    try {
      // A temp folder of its own, so what land leaves there can be counted.
      f.env = { TMPDIR: f.base };
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      body(f);
    } finally { f.cleanup(); }
  };
  // A worktree on a detached HEAD, with a commit no branch holds and a staged file, then moved away.
  const takeAway = (f) => {
    const folder = join(f.base, 'ext');
    const away = join(f.base, 'ext-away');
    sh(f.work, 'worktree', 'add', '-q', '--detach', folder, 'main');
    writeFileSync(join(folder, 'mine.txt'), 'mine\n');
    sh(folder, 'add', 'mine.txt');
    sh(folder, 'commit', '-qm', 'mine');
    writeFileSync(join(folder, 'staged.txt'), 'staged\n');
    sh(folder, 'add', 'staged.txt');
    const head = sh(folder, 'rev-parse', 'HEAD');
    renameSync(folder, away);
    return () => {
      renameSync(away, folder);
      const status = spawnSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8', env: cleanEnv() });
      assert.equal(status.status, 0, status.stderr);
      assert.equal(status.stdout, 'A  staged.txt\n');
      assert.equal(sh(folder, 'rev-parse', 'HEAD'), head);
    };
  };
  const nothingLeft = (f) => {
    assert.equal(sh(f.work, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1, 'an entry is left');
    assert.deepEqual(readdirSync(f.base).filter((n) => n.startsWith('nakama-land-wt-')), [], 'a folder is left');
    assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'a throwaway branch is left');
  };

  it('a worktree whose folder is away during a landing works when the folder is back', run((f) => {
    const bringBack = takeAway(f);
    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    bringBack();
  }));

  it('a worktree whose folder is away works after a land whose check fails', run((f) => {
    const bringBack = takeAway(f);
    const res = land(f, 't1');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /land refused by check-passes/);
    bringBack();
  }, 'false'));

  it('a worktree whose folder is away works after a land that refuses', run((f) => {
    const bringBack = takeAway(f);
    writeFileSync(join(f.work, 'one.txt'), 'main\n');
    sh(f.work, 'add', 'one.txt');
    sh(f.work, 'commit', '-qm', 'main adds one.txt too');
    sh(f.work, 'push', '-q', 'origin', 'main');
    const res = land(f, 't1');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /land refused by rebase-conflict/);
    bringBack();
  }));

  // An unmounted disk leaves an empty folder, and git's advice for such a disk is to lock the worktree.
  for (const [label, empty, lock] of [
    ['is gone', false, false], ['is empty', true, false],
    ['is gone and locked', false, true], ['is empty and locked', true, true],
  ]) {
    it(`refuses while a worktree whose folder ${label} holds land/<branch>, and leaves it`, run((f) => {
      const folder = join(f.base, "user's ext");
      sh(f.work, 'worktree', 'add', '-q', '-b', 'land/t1', folder, 'main');
      writeFileSync(join(folder, 'staged.txt'), 'staged\n');
      sh(folder, 'add', 'staged.txt');
      if (lock) sh(f.work, 'worktree', 'lock', folder);
      renameSync(folder, `${folder}-away`);
      if (empty) mkdirSync(folder);
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stdout);
      assert.ok(res.stderr.includes("user's ext"), res.stderr);
      assert.doesNotMatch(res.stderr, /another land may be running/);
      assert.match(res.stderr, /land\/t1.*[\s\S]*Fix: save any work there first/);
      assert.doesNotMatch(res.stderr, /`|\bgit (branch|worktree)\b/);
      // The user's worktree is whole when the disk is back.
      if (empty) rmdirSync(folder);
      renameSync(`${folder}-away`, folder);
      assert.equal(sh(folder, 'status', '--porcelain'), 'A  staged.txt');
      assert.equal(sh(folder, 'rev-parse', '--abbrev-ref', 'HEAD'), 'land/t1');
      assert.equal(existsSync(join(sh(folder, 'rev-parse', '--absolute-git-dir'), 'locked')), lock);
    }));
  }

  it("leaves no entry of land's own when the check locks the worktree", run((f) => {
    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    nothingLeft(f);
  }, 'git worktree lock "$PWD"'));

  // A real land, killed in its first check, so that its entry has the mark land clears it by (v1 385).
  const KILL = 'test -e "$TMPDIR/killed" || { touch "$TMPDIR/killed"; kill -9 $PPID; }';
  const killedLand = (f) => {
    assert.equal(land(f, 't1').signal, 'SIGKILL');
    return join(f.base, readdirSync(f.base).find((n) => n.startsWith('nakama-land-wt-')));
  };

  it('lands after a killed land whose entry is locked and whose folder is gone', run((f) => {
    const parent = killedLand(f);
    sh(f.work, 'worktree', 'lock', join(parent, 'tree'));
    rmSync(parent, { recursive: true });
    const res = land(f, 't1');
    assert.equal(res.status, 0, res.stderr);
    nothingLeft(f);
  }, KILL));

  // Guards: these passed before v1 312 too, when the prune did part of this work.
  // Each check leaves a mark outside its folder, to show that it ran there.
  for (const [label, check, status] of [
    ['a landing', 'true', 0],
    ['a failed check', 'false', 1],
    ['a check that deletes the .git file', 'rm .git', 1],
    ['a check that deletes the folder', 'rm -rf "$PWD"', 1],
    ['a check that deletes the folder and the one around it', 'rm -rf "$(dirname "$PWD")"', 1],
  ]) {
    it(`guard: no entry, folder or branch of land's own is left after ${label}`, run((f) => {
      const res = land(f, 't1');
      assert.equal(res.status, status, res.stderr);
      assert.ok(existsSync(join(f.base, 'checked')), 'the check never ran');
      nothingLeft(f);
    }, `touch "$TMPDIR/checked"; ${check}`));

    // As on macOS, where the temp folder is behind a symlink and git lists the real path.
    it(`guard: the same after ${label}, with the temp folder behind a symlink`, run((f) => {
      const link = join(f.base, 'tmp-link');
      symlinkSync(f.base, link);
      f.env.TMPDIR = link;
      const res = land(f, 't1');
      assert.equal(res.status, status, res.stderr);
      assert.ok(existsSync(join(f.base, 'checked')), 'the check never ran');
      nothingLeft(f);
    }, `touch "$TMPDIR/checked"; ${check}`));
  }

  // A land that was killed, and its temp folder cleaned since: whole, or only the files in it.
  for (const [label, clean] of [
    ['is gone', (parent) => rmSync(parent, { recursive: true })],
    ['lost its .git file', (parent) => rmSync(join(parent, 'tree', '.git'))],
  ]) {
    it(`guard: lands after a killed land on its branch whose folder ${label}`, run((f) => {
      clean(killedLand(f));
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.work, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1, 'an entry is left');
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
    }, KILL));

    it(`refuses after a killed land stopped in a rebase whose folder ${label}`, run((f) => {
      const parent = killedLand(f);
      const tree = join(parent, 'tree');
      // What git keeps during a rebase: the branch is named here and by no HEAD.
      sh(tree, 'checkout', '-q', '--detach');
      const entry = sh(tree, 'rev-parse', '--absolute-git-dir');
      const state = join(entry, 'rebase-merge');
      mkdirSync(state);
      writeFileSync(join(state, 'head-name'), 'refs/heads/land/t1\n');
      const index = readFileSync(join(entry, 'index'));
      clean(parent);
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land\/t1.*Find the folder in git's list of worktrees/);
      assert.match(res.stderr, /save any work there first/);
      assert.doesNotMatch(res.stderr, /`|\bgit\s/i);
      assert.equal(readFileSync(join(state, 'head-name'), 'utf8'), 'refs/heads/land/t1\n');
      assert.deepEqual(readFileSync(join(entry, 'index')), index);
    }, KILL));
  }
});

// v1 313. The personal-data check reads the plain name as a hostname, so it is joined here.
describe('a branch cannot loosen permissions through the personal settings file', () => {
  const personal = ['.claude/settings', 'local.json'].join('.');
  const shared = '.claude/settings.json';
  const shipped = JSON.parse(readFileSync(join(REPO_ROOT, 'kit', 'adapters', 'claude-code', 'adapter.json'), 'utf8'));
  const adapterFile = 'docs/agents/adapters/x/adapter.json';
  const json = (permissions, rest = {}) => `${JSON.stringify({ permissions, ...rest })}\n`;
  const loose = json({ allow: ['Bash(*)'], defaultMode: 'bypassPermissions' });
  const link = (to) => ({ link: to });
  const behind = personal.replace('.claude', 'other');
  const declares = (over) => JSON.stringify({ ...shipped, settings: { ...shipped.settings, ...over } });

  // Commits files on the current branch: text, a link, or null to delete.
  const commit = (f, files) => {
    for (const [file, what] of Object.entries(files)) {
      const at = join(f.work, file);
      rmSync(at, { recursive: true, force: true });
      if (what === null) continue;
      mkdirSync(dirname(at), { recursive: true });
      if (typeof what === 'object') symlinkSync(what.link, at);
      else writeFileSync(at, what);
    }
    sh(f.work, 'add', '-A', '-f', '.'); // -f: a user's own git config often ignores the personal file
    sh(f.work, 'commit', '-qm', 'files');
  };
  // Lands a branch that commits `files` on a main that has the shipped adapter and `onMain`.
  const landFiles = (onMain, files, check) => {
    const f = fixture();
    try {
      commit(f, { [adapterFile]: JSON.stringify(shipped), [shared]: json({ allow: [], deny: ['Bash(rm *)'] }), ...onMain });
      sh(f.work, 'push', '-q', 'origin', 'main');
      sh(f.work, 'switch', '-qc', 't1');
      if (typeof files === 'function') files(f);
      else commit(f, files);
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      check(res, sh(f.bare, 'rev-parse', 'main') !== before);
    } finally { f.cleanup(); }
  };
  const refused = (res, moved) => {
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /land refused by permission-change/);
    assert.equal(moved, false);
  };
  const landed = (res, moved) => {
    assert.equal(res.status, 0, res.stderr);
    assert.equal(moved, true);
  };

  const tight = json({ allow: [], ask: ['Bash(git push *)'], deny: ['Bash(curl *)'] });
  for (const [what, onMain, files] of [
    ['adds the file with an allow rule', {}, { [personal]: loose }],
    ['adds only a permission mode', {}, { [personal]: json({ defaultMode: 'bypassPermissions' }) }],
    ['adds only a switch that turns the hooks off', {}, { [personal]: json({}, { disableAllHooks: true }) }],
    ['adds an allow rule to the file', { [personal]: tight }, { [personal]: json({ allow: ['Bash(*)'], ask: ['Bash(git push *)'], deny: ['Bash(curl *)'] }) }],
    ['drops a deny rule from the file', { [personal]: tight }, { [personal]: json({ allow: [], ask: ['Bash(git push *)'] }) }],
    ['deletes the file with its deny rules', { [personal]: tight }, { [personal]: null }],
    ['removes the declaration and adds the file', {}, { [adapterFile]: JSON.stringify({ ...shipped, settings: { template: shipped.settings.template, target: shared } }), [personal]: loose }],
    ['widens the plain keys and uses one', {}, { [adapterFile]: JSON.stringify({ ...shipped, settings: { ...shipped.settings, personal: { file: personal, plainKeys: ['disableAllHooks'] } } }), [personal]: json({}, { disableAllHooks: true }) }],
    ['deletes the adapter and adds the file', {}, { [adapterFile]: null, [personal]: loose }],
    ['adds the file as a link', {}, { [personal]: link('../loose.json'), 'loose.json': loose }],
    ['adds the file as a link out of the repository', {}, { [personal]: link('/etc/loose.json') }],
    ['makes the folder a link', { [shared]: json({}) }, { '.claude': link('other'), 'other/settings.json': json({}), [personal.replace('.claude', 'other')]: loose }],
    ['links the file to an untracked one', {}, { [personal]: link('../untracked.json') }],
    ['links the file into .git', {}, { [personal]: link('../.git/loose.json') }],
    ['links the folder to an untracked one', { [shared]: json({}) }, { '.claude': link('untracked') }],
    ['links the folder to a tracked one that lacks the file', { [shared]: json({}) }, { '.claude': link('other'), 'other/settings.json': json({}) }],
    ['links the shared file to an untracked one', { [shared]: null }, { [shared]: link('../untracked.json') }],
    ['links the shared file into .git', { [shared]: null }, { [shared]: link('../.git/loose.json') }],
    ['only drops the declaration of the personal file', {}, { [adapterFile]: declares({ personal: undefined }) }],
    ['only declares another personal file', {}, { [adapterFile]: declares({ personal: { ...shipped.settings.personal, file: '.claude/other.json' } }) }],
    ['only adds to the plain keys', {}, { [adapterFile]: declares({ personal: { file: personal, plainKeys: [...shipped.settings.personal.plainKeys, 'hooks'] } }) }],
    ['declares the personal file as the shared one', {}, { [adapterFile]: declares({ target: personal, personal: undefined }) }],
    ['only drops the declaration of the shared file', {}, { [adapterFile]: declares({ target: undefined }) }],
    ['only deletes the adapter', {}, { [adapterFile]: null }],
    ['changes what the file on main links to', { [personal]: link('../linked.json'), 'linked.json': tight }, { 'linked.json': loose }],
  ]) {
    it(`refuses a branch that ${what}`, () => landFiles(onMain, files, refused));
  }

  // Built without a checkout: one that ignores case would hold only one of two spellings.
  const commitSpelled = (f, file, text) => {
    sh(f.work, 'switch', '-q', 'main');
    const run = (input, ...args) => execFileSync('git', args, {
      cwd: f.work, input, encoding: 'utf8', env: { ...cleanEnv(), GIT_INDEX_FILE: join(f.base, 'spelled-index') },
    }).trim();
    const id = run(text, 'hash-object', '-w', '--stdin');
    run('', 'read-tree', 't1');
    run('', '-c', 'core.ignoreCase=false', 'update-index', '--add', '--cacheinfo', `100644,${id},${file}`);
    sh(f.work, 'update-ref', 'refs/heads/t1', run('', 'commit-tree', run('', 'write-tree'), '-p', 't1', '-m', 'spelled'));
  };
  it('refuses the file under a spelling that macOS and Windows open as the same file', () => {
    landFiles({}, (f) => commitSpelled(f, personal.replace('settings', 'SETTINGS'), loose), refused);
  });
  it('guard: refuses a loose file behind the folder link of main', () => {
    landFiles({ [shared]: null, '.claude': link('other'), 'other/settings.json': json({}) }, { [behind]: loose }, refused);
  });

  for (const [what, onMain, files] of [
    ['adds a strict personal file behind the folder link of main', { [shared]: null, '.claude': link('other'), 'other/settings.json': json({}) }, { [behind]: tight }],
    ['adds a strict shared file behind the folder link of main', { [shared]: null, '.claude': link('other'), 'other/a.txt': 'x\n' }, { 'other/settings.json': tight }],
    ['deletes a file without permissions behind the folder link of main', { [shared]: null, '.claude': link('other'), 'other/settings.json': json({}), [behind]: json({}) }, { [behind]: null }],
    ['removes a link to nothing on main', { [personal]: link('../untracked.json') }, { [personal]: null }],
    ['replaces a link to nothing on main with a strict file', { [personal]: link('../untracked.json') }, { [personal]: tight }],
    ['makes the folder link of main a folder with the same text', { [shared]: null, '.claude': link('other'), 'other/settings.json': tight }, { '.claude': null, [shared]: tight }],
  ]) {
    it(`lands a branch that ${what}`, () => landFiles(onMain, files, landed));
  }

  for (const [what, onMain, files] of [
    ['adds the file with deny and ask rules and plain keys', {}, { [personal]: json({ allow: [], ask: ['Bash(git push *)'], deny: ['Bash(curl *)'] }, { model: 'some-model' }) }],
    ['tightens the file', { [personal]: loose }, { [personal]: json({ allow: [], defaultMode: 'bypassPermissions' }) }],
    ['leaves a loose file on main alone', { [personal]: loose }, { 'one.txt': 'x\n' }],
    ['has no such file', {}, { 'one.txt': 'x\n' }],
    ['leaves a link to nothing on main alone', { [personal]: link('../untracked.json') }, { 'one.txt': 'x\n' }],
    ['drops a plain key and changes the adapter elsewhere', {}, { [adapterFile]: JSON.stringify({ ...shipped, name: 'Other', settings: { ...shipped.settings, personal: { file: personal, plainKeys: ['model'] } } }) }],
  ]) {
    it(`guard: lands a branch that ${what}`, () => landFiles(onMain, files, landed));
  }

  it('guard: lands a branch that links the folder to one that holds both files, as strict', () => {
    landFiles({}, { '.claude': link('other'), 'other/settings.json': json({ allow: [], deny: ['Bash(rm *)'] }), [personal.replace('.claude', 'other')]: tight }, landed);
  });

  // Trees as { path: [mode, text] }: git cannot check out two spellings of a file on macOS.
  const at = (files, file = '.x/s.json') => settingsIn(
    Object.entries(files).map(([path, [mode, text]]) => ({ mode, id: `id of ${text}`, path })), file, (p) => files[p][1],
  );
  const FILE = '100644';
  const LINK = '120000';
  const MODULE = '160000';

  it('reads a settings file through links and other spellings, and names the links that lead to nothing', () => {
    const reads = (files) => at(files).texts;
    const dead = (files) => at(files).dead.length > 0;
    assert.deepEqual(at({ '.x/s.json': [FILE, '{}'], '.x/s.json.bak': [FILE, 'no'] }), readsAs('{}'));
    assert.deepEqual(at({ '.x': [FILE, 'a file'], 'other.json': [FILE, '{}'] }), readsAs(''));
    // The exact name first, then what a disk that ignores case may keep.
    assert.deepEqual(reads({ '.X/\u017f.json': [FILE, '{}'] }), [[''], ['{}']]);
    assert.deepEqual(reads({ '.X/s.json': [FILE, 'b'], '.x/s.json': [FILE, 'a'] }), [['a'], ['b', 'a']]);
    assert.deepEqual(reads({ '.x': [LINK, 'y'], 'y/s.json': [FILE, '{}'] }), [['{}'], ['{}']]);
    assert.equal(dead({ '.x': [LINK, 'y'], 'y/s.json': [FILE, '{}'] }), false);
    // Where case counts, this link leads to nothing.
    assert.deepEqual(reads({ '.x': [LINK, 'Y'], 'y/s.json': [FILE, '{}'] }), [[''], ['{}']]);
    for (const files of [
      { '.x': [LINK, 'Y'], 'y/s.json': [FILE, '{}'] },
      { '.x': [MODULE, ''] },
      { '.x': [LINK, 'mod/x'], mod: [MODULE, ''] },
      { '.x': [LINK, '../out'] },
      { '.x': [LINK, '/out'] },
      { '.x': [LINK, 'a/../b'], 'b/s.json': [FILE, '{}'] },
      { '.x': [LINK, '.x'] },
      { '.x': [LINK, 'y'], 'y/s.json': [LINK, 'gone'] },
    ]) assert.equal(dead(files), true, JSON.stringify(files));
  });

  it('compares what a checkout could read before and after, and leaves what main holds alone', () => {
    const strict = json({ deny: ['Bash(rm *)'] });
    const stricter = json({ deny: ['Bash(rm *)', 'Bash(curl *)'] });
    const bare = json({});
    const loosens = (before, after) => loosensSettings(at(before), at(after), null);
    const pair = (a, b) => ({ '.x/S.json': [FILE, b], '.x/s.json': [FILE, a] });
    const one = { '.x/s.json': [FILE, strict] };
    for (const [what, before, after, expected] of [
      ['an untouched pair', pair(strict, bare), { ...pair(strict, bare), 'a.txt': [FILE, 'x'] }, false],
      ['a pair with one loosened', pair(strict, strict), pair(strict, bare), true],
      ['a pair with its texts swapped', pair(strict, bare), pair(bare, strict), true],
      ['a rename to the other spelling', one, { '.x/S.json': [FILE, strict] }, true],
      ['a second spelling as strict', one, pair(strict, stricter), false],
      ['a second spelling that holds nothing', one, pair(strict, bare), true],
      ['an untouched link to nothing', { '.x': [LINK, 'gone'] }, { '.x': [LINK, 'gone'], 'a.txt': [FILE, 'x'] }, false],
      ['a link to nothing that changed its target', { '.x': [LINK, 'gone'] }, { '.x': [LINK, 'away'] }, true],
      ['a new link to nothing behind a link of main', { '.x': [LINK, 'y'], 'y/a.txt': [FILE, 'x'] }, { '.x': [LINK, 'y'], 'y/s.json': [LINK, 'gone'] }, true],
      ['an untouched submodule', { '.x': [MODULE, 'one'] }, { '.x': [MODULE, 'one'] }, false],
      ['a moved submodule', { '.x': [MODULE, 'one'] }, { '.x': [MODULE, 'two'] }, true],
      ['an untouched file that is no JSON', { '.x/s.json': [FILE, 'no'] }, { '.x/s.json': [FILE, 'no'] }, false],
    ]) assert.equal(loosens(before, after), expected, what);
  });

  it('the adapter check refuses a declaration that land could not use', () => {
    const problems = (settings) => adapterFieldProblems({ ...shipped, settings: { ...shipped.settings, personal: settings } }).join(' ');
    assert.equal(shipped.settings.personal.file, personal);
    assert.equal(problems({ file: '.x/s.json' }), '');
    for (const bad of [null, 'x', {}, { file: '' }, { file: '/x' }, { file: './x' }, { file: '../x' }, { file: 'x', plainKeys: 'model' }, { file: 'x', plainKeys: ['permissions'] }]) {
      assert.match(problems(bad), /settings\.personal needs file/, JSON.stringify(bad));
    }
  });
});
