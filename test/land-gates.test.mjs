import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { decideLand } from '../kit/scripts/land-decision.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import {
  KIT, withReviews, rv, sh, cleanEnv, fixture, commitOn, logLines, buildLog, reviewLog, land, REAL_GIT, landWithDeadGit, landWithBadGit, mainWrites,
} from './helpers/land.mjs';

// A branch t1 that adds the file of ticket 1, in a worktree of its own: what land needs to print a review command.
function commitTicket(f) {
  mkdirSync(join(f.work, 'docs/plans/feat/issues'), { recursive: true });
  commitOn(f.work, 't1', 'docs/plans/feat/issues/1-x.md');
  sh(f.work, 'worktree', 'add', '-q', join(f.base, 'ticket'), 't1');
}
// A hand-made line: what `--log-result` wrote when no start was open. One closed line, no start.
const handLog = (head, ticket = '1', over = {}) => ({ id: `h${Math.random()}`, callee: 'swordsman', ticket, result: `PASS ${head}`, model: 'rev-1', provider: 'maker-b', ...over });

describe('land against a local bare remote (seam 1)', () => {
  // Let Git discover the checkout, as it does outside the fixture.
  function landHere(work, ...args) {
    return land({ work, env: { LAND_REPO_ROOT: undefined, NAKAMA_REPO_ROOT: undefined } }, ...args, 't1');
  }

  function reviewedBranch(f, file, ticket = '1') {
    commitOn(f.work, 't1', file);
    const head = sh(f.work, 'rev-parse', 't1');
    logLines(f, [buildLog(ticket), reviewLog(head, ticket)]);
    return head;
  }

  it('lands from work with a trailing space without touching its neighbour work', () => {
    const neighbour = fixture();
    const f = fixture();
    try {
      reviewedBranch(neighbour, 'neighbour.txt');
      const before = sh(neighbour.bare, 'rev-parse', 'main');
      const refs = sh(neighbour.work, 'show-ref');
      const head = reviewedBranch(f, 'ours.txt');
      const work = neighbour.work + ' ';
      renameSync(f.work, work);
      const res = landHere(work);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(neighbour.bare, 'rev-parse', 'main'), before, 'neighbour remote moved');
      assert.equal(sh(neighbour.work, 'show-ref'), refs);
      assert.equal(sh(neighbour.work, 'status', '--porcelain'), '');
      assert.equal(sh(f.bare, 'rev-parse', 'main'), head);
      assert.equal(sh(work, 'rev-parse', 'main'), head);
    } finally { f.cleanup(); neighbour.cleanup(); }
  });

  it('guard: lands from a folder with an internal space', () => {
    const f = fixture();
    try {
      const head = reviewedBranch(f, 'ours.txt');
      const work = join(f.base, 'my work');
      renameSync(f.work, work);
      const res = landHere(work);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), head);
    } finally { f.cleanup(); }
  });

  it('lands with an explicit ticket and a Git common directory ending in a space', () => {
    const f = fixture();
    try {
      const ticket = 'docs/plans/feat/issues/1-x.md';
      mkdirSync(dirname(join(f.work, ticket)), { recursive: true });
      mainWrites(f, { [ticket]: '# 1\n' });
      const head = reviewedBranch(f, 'ours.txt', ticket);
      sh(f.work, 'init', '-q', '--separate-git-dir', join(f.base, 'metadata '));
      const res = landHere(f.work, '--ticket', ticket);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), head);
      assert.equal(existsSync(join(f.base, 'metadata')), false);
    } finally { f.cleanup(); }
  });

  it('lands a good branch, rebased over a moved main, fast-forward only', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      // main moves on after the branch was cut
      writeFileSync(join(f.work, 'm.txt'), 'm\n');
      sh(f.work, 'add', 'm.txt');
      sh(f.work, 'commit', '-q', '-m', 'main moves');
      sh(f.work, 'push', '-q', 'origin', 'main');
      const t1Before = sh(f.work, 'rev-parse', 't1');
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'main'));
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
      assert.equal(sh(f.bare, 'rev-list', '--merges', '--count', 'main'), '0');
      assert.equal(sh(f.work, 'rev-parse', 't1'), t1Before, 'original branch untouched');
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
    } finally { f.cleanup(); }
  });

  it('refuses an unreviewed branch, naming the ticket and the next step, and leaves main alone', () => {
    const f = fixture();
    try {
      commitTicket(f);
      logLines(f, [buildLog()]);
      writeFileSync(join(f.work, '.git', 'calls.jsonl'), 'garbage line\n{"old":"shape"}\n', { flag: 'a' });
      const head = sh(f.work, 'rev-parse', '--short', 't1');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /review-required/);
      assert.match(res.stderr, /ticket 1/);
      assert.match(res.stderr, /no recorded review/);
      assert.match(res.stderr, new RegExp(`dispatch\\.mjs swordsman \\S*/1-x\\.md --cwd .*${head}`));
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'main'));
    } finally { f.cleanup(); }
  });

  it('a review claim that is not a recorded result (a commit message, a pane line) never lands a branch', () => {
    const f = fixture();
    try {
      sh(f.work, 'switch', '-q', '-c', 't1', 'main');
      writeFileSync(join(f.work, 'one.txt'), 'x\n');
      sh(f.work, 'add', 'one.txt');
      sh(f.work, 'commit', '-q', '-m', 'add one\n\nPASS reviewed by another model');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(), reviewLog('abc1234', '1', { result: 'audit says PASS abc1234', model: 'rev-1' })]);
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /review-required/);
    } finally { f.cleanup(); }
  });

  it('a code commit after the PASS needs a new review; a plan-files commit after it does not', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      sh(f.work, 'switch', '-q', 't1');
      mkdirSync(join(f.work, 'docs', 'plans', 'feat', 'issues'), { recursive: true });
      writeFileSync(join(f.work, 'docs', 'plans', 'feat', 'issues', '01-thing.md'), 'n\n');
      writeFileSync(join(f.work, 'docs', 'plans', 'feat', 'spec.md'), 'r\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'plan files only');
      writeFileSync(join(f.work, 'two.txt'), '2\n');
      sh(f.work, 'add', 'two.txt');
      sh(f.work, 'commit', '-q', '-m', 'code');
      sh(f.work, 'switch', '-q', 'main');
      const refused = land(f, 't1');
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /review-required/);
      assert.match(refused.stderr, /older head|code changed/);
      logLines(f, [reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      assert.equal(land(f, 't1').status, 0);
    } finally { f.cleanup(); }
  });

  // A branch t1 with a PASS, then one more commit that writes `files`.
  const lateChange = (f, files) => {
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    sh(f.work, 'switch', '-q', 't1');
    for (const file of files) {
      mkdirSync(dirname(join(f.work, file)), { recursive: true });
      writeFileSync(join(f.work, file), 'late\n');
    }
    sh(f.work, 'add', '.');
    sh(f.work, 'commit', '-q', '-m', 'late');
    sh(f.work, 'switch', '-q', 'main');
  };

  it('a late change to plan files still lands', () => {
    const f = fixture();
    try {
      lateChange(f, ['docs/plans/feat/issues/01-thing.md', 'docs/plans/feat/spec.md']);
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'show', 'main:docs/plans/feat/spec.md'), 'late');
    } finally { f.cleanup(); }
  });

  it('with plans_dir set on origin main, only files in that folder are plan files', () => {
    const ticketFile = 'work/plans/feat/issues/01-thing.md';
    for (const [file, lands] of [['work/plans/feat/spec.md', true], ['docs/plans/feat/spec.md', false]]) {
      const f = fixture();
      try {
        mkdirSync(dirname(join(f.work, ticketFile)), { recursive: true });
        writeFileSync(join(f.work, ticketFile), '# 01\n');
        writeFileSync(join(f.work, '.nakama.conf'), 'check_command=true\nplans_dir=work/plans\n');
        sh(f.work, 'add', '.');
        sh(f.work, 'commit', '-qm', 'plans folder');
        sh(f.work, 'push', '-q', 'origin', 'main');
        lateChange(f, [file]);
        const reviewed = sh(f.work, 'rev-parse', 't1~1');
        logLines(f, [buildLog(ticketFile), reviewLog(reviewed, ticketFile)]);
        const res = land(f, 't1');
        assert.equal(res.status, lands ? 0 : 1, `${file}: ${res.stderr}`);
        if (!lands) assert.match(res.stderr, /land refused by review-required[^]*changes outside the plan files/);
      } finally { f.cleanup(); }
    }
  });

  for (const file of [
    'docs/agents/adapters/x/adapter.json', 'docs/build.js', 'docs/agents/roles/shipwright.md', 'AGENTS.md', 'NOTES.md',
    'docs/plans/CLAUDE.md', 'docs/plans/feat/AGENTS.md', 'docs/plans/feat/claude.md', 'docs/plans/feat/run.mjs', 'docs/plans-old/spec.md',
    'docs/plans/feat/issues/CLAUDE.md', 'docs/plans/feat/issues/1.md', 'docs/plans/feat/issues/2notes.md',
  ]) {
    it(`a late change outside the plan files needs a new review: ${file}`, () => {
      const f = fixture();
      try {
        lateChange(f, [file, 'docs/plans/feat/spec.md']);
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = land(f, 't1');
        assert.equal(res.status, 1);
        assert.match(res.stderr, /land refused by review-required/);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      } finally { f.cleanup(); }
    });
  }

  // A reviewed t1, then what `late` does on it (it gets the reviewed head). It must not land.
  const refusedAfter = (late, prepare = () => {}) => {
    const f = fixture();
    try {
      prepare(f);
      commitOn(f.work, 't1', 'one.txt');
      const reviewed = sh(f.work, 'rev-parse', 't1');
      logLines(f, [buildLog(), reviewLog(reviewed)]);
      sh(f.work, 'switch', '-q', 't1');
      late(f, reviewed);
      sh(f.work, 'switch', '-q', 'main');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /land refused by review-required/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  };

  it('a late change that a later commit takes back needs a new review', () => {
    refusedAfter((f, reviewed) => {
      writeFileSync(join(f.work, 'one.txt'), 'unreviewed\n');
      sh(f.work, 'commit', '-qam', 'edit');
      sh(f.work, 'revert', '--no-edit', 'HEAD');
      assert.equal(sh(f.work, 'diff', '--name-only', reviewed, 't1'), '', 'the two ends are the same');
    });
  });

  it('a late submodule or link with the name of a plan file needs a new review', () => {
    for (const mode of ['160000', '120000']) {
      refusedAfter((f) => {
        const id = mode === '160000' ? '1'.repeat(40) : sh(f.work, 'rev-parse', 'HEAD:one.txt');
        sh(f.work, 'update-index', '--add', '--cacheinfo', `${mode},${id},docs/plans/feat/spec.md`);
        sh(f.work, 'commit', '-qm', 'not a file');
        // So the switch back to main finds a clean tree.
        sh(f.work, 'reset', '-q', '--hard');
      });
    }
  });

  it('a late merge needs a new review, whatever the setting for merges in the log', () => {
    refusedAfter((f) => {
      sh(f.work, 'config', 'log.diffMerges', 'off');
      sh(f.work, 'switch', '-q', 'main');
      mkdirSync(join(f.work, 'docs', 'plans', 'feat'), { recursive: true });
      mainWrites(f, { 'docs/plans/feat/spec.md': 's\n' });
      sh(f.work, 'switch', '-q', 't1');
      sh(f.work, 'merge', '-q', '--no-edit', 'main');
    });
  });

  it('a FAIL of an earlier commit, recorded after the PASS, refuses', () => {
    for (const file of ['two.txt', 'README.md']) {
      refusedAfter((f, reviewed) => {
        writeFileSync(join(f.work, file), 'x\n');
        sh(f.work, 'add', file);
        sh(f.work, 'commit', '-qm', file);
        logLines(f, [reviewLog(sh(f.work, 'rev-parse', 't1')), reviewLog(reviewed, '1', { result: `FAIL ${reviewed}: 1` })]);
      });
    }
  });

  it('a late submodule bump needs a new review whatever the ignore setting', () => {
    const f = fixture();
    try {
      // The recorded commits need not exist here: land compares only what the branch records.
      const pin = (digit) => sh(f.work, 'update-index', '--add', '--cacheinfo', `160000,${digit.repeat(40)},sub`);
      writeFileSync(join(f.work, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ../sub\n\tignore = all\n');
      mkdirSync(join(f.work, 'sub'));
      sh(f.work, 'add', '.gitmodules');
      pin('1');
      sh(f.work, 'commit', '-qm', 'submodule');
      sh(f.work, 'push', '-q', 'origin', 'main');
      commitOn(f.work, 't1', 'one.txt');
      const reviewed = sh(f.work, 'rev-parse', 't1');
      logLines(f, [buildLog(), reviewLog(reviewed)]);
      sh(f.work, 'switch', '-q', 't1');
      pin('2');
      sh(f.work, 'commit', '-qm', 'bump');
      sh(f.work, 'switch', '-q', 'main');
      assert.equal(sh(f.work, 'diff', '--name-only', reviewed, 't1'), '', 'the ignore setting hides the bump');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /land refused by review-required/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  });

  // Lands a reviewed t1 whose f.txt holds "bad", with this check command.
  const landWithCheck = (check, verify, addToBranch = () => {}) => {
    const f = fixture(check);
    try {
      commitOn(f.work, 't1', 'f.txt', 'bad\n');
      sh(f.work, 'switch', '-q', 't1');
      addToBranch(f);
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const before = sh(f.bare, 'rev-parse', 'main');
      verify(f, land(f, 't1'), before);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
    } finally { f.cleanup(); }
  };
  const refusedAsChanged = (what) => (f, res, before) => {
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /land refused by check-passes/);
    // Read from what the check did, because the message also repeats the command.
    const did = /passed, but it (.*), so it did not pass on what would land/.exec(res.stderr)?.[1];
    assert.ok(did?.includes(what), res.stderr);
    assert.match(res.stderr, /commit what it changes/);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
  };

  for (const [label, check] of [
    ['an edit', 'echo good > f.txt'],
    ['a deletion', 'rm f.txt'],
    ['a mode change', 'chmod +x f.txt'],
    ['a staged repair', 'echo good > f.txt; git add f.txt'],
  ]) {
    it(`a check that changes a tracked file does not count as a pass: ${label}`, () => {
      landWithCheck(check, refusedAsChanged('changed f.txt'));
    });
  }

  it('a check that changes a file with a non-ASCII name is refused under that name', () => {
    landWithCheck('echo good > é.txt', refusedAsChanged('changed "\\303\\251.txt"'), (f) => {
      writeFileSync(join(f.work, 'é.txt'), 'bad\n');
      sh(f.work, 'add', 'é.txt');
      sh(f.work, 'commit', '-qm', 'accent');
    });
  });

  // Read as UTF-8, both names would print as one replacement character and ".txt". They are only
  // in the index, marked skip-worktree, so no filesystem has to hold them.
  it('two changed names that would print alike are printed as git escapes them', () => {
    const add = (byte) => `n=$(printf '\\${byte}.txt'); git update-index --add --cacheinfo "100644,$b,$n" && git update-index --skip-worktree "$n"`;
    landWithCheck(`b=$(git hash-object -w f.txt); ${add('376')}; ${add('377')}`, refusedAsChanged('changed "\\376.txt", "\\377.txt"'));
  });

  // A fake git answers the two diffs: not every filesystem can hold a name that is not UTF-8.
  it('the check comparison loses no bytes and counts its patches', () => {
    const patch = (byte) => Buffer.concat(['diff --git ', byte, ' ', byte, '\ndeleted file mode 100644\n'].map((part) => Buffer.from(part)));
    const one = patch(Buffer.from([0xff]));
    const other = patch(Buffer.from([0xfe]));
    for (const [label, before, after] of [
      ['two names that are not UTF-8', [one], [one, other]],
      ['the same patch twice', [one], [one, one]],
    ]) {
      const f = fixture();
      try {
        commitOn(f.work, 't1', 'one.txt');
        logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
        const main = sh(f.bare, 'rev-parse', 'main');
        const [first, then, asked] = ['before', 'after', 'asked'].map((name) => join(f.base, name));
        writeFileSync(first, Buffer.concat(before));
        writeFileSync(then, Buffer.concat(after));
        const res = landWithBadGit(f, '*"diff --no-ext-diff"*', `if [ -e '${asked}' ]; then cat '${then}'; else touch '${asked}'; cat '${first}'; fi; exit 0`, 't1');
        assert.ok(res.died, label);
        assert.equal(res.status, 1, `${label}: ${res.stderr}`);
        assert.match(res.stderr, /land refused by check-passes: .* passed, but it changed /, label);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), main, label);
      } finally { f.cleanup(); }
    }
  });

  it('a check that commits does not count as a pass', () => {
    landWithCheck('echo good > f.txt; git commit -qam repair', refusedAsChanged('changed f.txt'));
    landWithCheck('echo new > made.txt; git add made.txt; git commit -qm made', refusedAsChanged('changed made.txt'));
    landWithCheck('git commit -q --allow-empty -m empty', refusedAsChanged('made a commit'));
  });

  it('a check that leaves untracked files still lands', () => {
    landWithCheck('echo x > made.txt', (f, res) => {
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'show', 'main:f.txt'), 'bad');
    });
  });

  // A hook of the repo that runs this after the rebase, before the check.
  const withHook = (script) => (f) => {
    const hook = join(f.work, '.git', 'hooks', 'post-rewrite');
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\n${script}\n`);
    chmodSync(hook, 0o755);
    // A rebase that rewrites nothing does not run it.
    sh(f.work, 'switch', '-q', 'main');
    mainWrites(f, { 'm.txt': 'm\n' });
  };

  it('a check that writes what git would commit unchanged still lands', () => {
    landWithCheck("printf 'bad\\r\\n' > f.txt", (f, res) => assert.equal(res.status, 0, res.stderr), (f) => {
      writeFileSync(join(f.work, '.gitattributes'), 'f.txt text\n');
      sh(f.work, 'add', '.gitattributes');
      sh(f.work, 'commit', '-qm', 'text');
    });
  });

  // What git cannot read refuses, before the check or after it, and git names the file.
  const refusedAsUnread = (file) => (f, res, before) => {
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /land refused by git-failed/);
    assert.ok(res.stderr.includes(file), res.stderr);
    assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
  };

  it('a check that edits a file git cannot read does not count as a pass', { skip: process.getuid?.() === 0 && 'root reads every file' }, () => {
    landWithCheck('touch -r f.txt time; chmod 644 f.txt; echo good > f.txt; touch -r time f.txt; chmod 000 f.txt',
      refusedAsUnread('f.txt'), withHook('chmod 000 f.txt'));
  });

  it('a check that replaces a folder of tracked files does not count as a pass', () => {
    const withFolder = (f) => {
      mkdirSync(join(f.work, 'd'));
      writeFileSync(join(f.work, 'd', 'x.txt'), 'x\n');
      sh(f.work, 'add', 'd');
      sh(f.work, 'commit', '-qm', 'folder');
    };
    landWithCheck('mv d real; ln -s real d', refusedAsChanged('changed d/x.txt'), withFolder);
    landWithCheck('rm -r d; echo x > d', refusedAsChanged('changed d/x.txt'), withFolder);
  });

  it('a check that rewrites a file staged just before it does not count as a pass', () => {
    landWithCheck('grep -q bad n.txt && echo good > n.txt', refusedAsChanged('changed n.txt'), withHook('echo bad > n.txt; git add n.txt'));
  });

  it('a check that writes a tracked file that was missing before it does not count as a pass', () => {
    landWithCheck('test ! -e f.txt && echo good > f.txt', refusedAsChanged('changed f.txt'), withHook('rm f.txt'));
  });

  it('a file that differs from its commit before the check is compared with that state, not with the commit', () => {
    // A filter can do the same as this hook, but whether the rebase then refuses depends on timing.
    const hooked = withHook('echo hooked >> f.txt');
    landWithCheck('grep -q hooked f.txt', (f, res) => {
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'show', 'main:f.txt'), 'bad');
    }, hooked);
    landWithCheck('grep -q hooked f.txt && echo more >> f.txt', refusedAsChanged('changed f.txt'), hooked);
  });

  it('a check that edits or moves a submodule does not count as a pass, also when it was edited before', () => {
    const git = 'git -c protocol.file.allow=always';
    const withSubmodule = (f) => {
      const lib = join(f.base, 'lib');
      sh(f.base, 'init', '-q', lib);
      writeFileSync(join(lib, 'l.txt'), 'bad\n');
      sh(lib, 'add', '.');
      sh(lib, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'lib');
      sh(f.work, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'sub');
      sh(f.work, 'config', '-f', '.gitmodules', 'submodule.sub.ignore', 'all');
      sh(f.work, 'add', '.gitmodules');
      sh(f.work, 'commit', '-qm', 'submodule');
      // The switch back to main leaves the folder behind.
      sh(f.work, 'submodule', '--quiet', 'deinit', '-f', 'sub');
    };
    const editedBefore = (f) => {
      withSubmodule(f);
      withHook(`unset $(git rev-parse --local-env-vars)\n${git} submodule --quiet update --init && echo hooked >> sub/l.txt`)(f);
    };
    const setUp = `${git} submodule --quiet update --init`;
    landWithCheck(setUp, (f, res) => assert.equal(res.status, 0, res.stderr), withSubmodule);
    landWithCheck(`${setUp}; echo good > sub/l.txt`, refusedAsChanged('changed sub'), withSubmodule);
    landWithCheck(`${setUp}; git -C sub -c user.name=T -c user.email=t@example.com commit -q --allow-empty -m on`, refusedAsChanged('changed sub'), withSubmodule);
    landWithCheck('grep -q hooked sub/l.txt && git -C sub checkout -q l.txt', refusedAsChanged('changed sub'), editedBefore);
  });

  it('the land review rule names the plans folder', () => {
    const text = readFileSync(join(REPO_ROOT, 'kit', 'docs', 'agents', 'dispatch.md'), 'utf8');
    const section = text.split('### The land review rule')[1].split('\n## ')[0];
    assert.match(section, /only plan files: tickets and `spec\.md` files under `docs\/plans\/`/);
    assert.match(section, /`AGENTS\.md` or `CLAUDE\.md`/);
    assert.match(section, /a merge is read against each parent/i);
    assert.doesNotMatch(section, /only files under `docs\/` or `\*\.md`|docs-only/);
    const unseen = text.split('## Checks in a sandboxed build')[1].split('\n## ')[0].split('\n').filter((line) => line.startsWith('- ')).join('\n');
    for (const blind of [/edits and puts back/, /git would not commit/, /--assume-unchanged.*--skip-worktree.*core\.ignoreStat.*core\.fileMode.*core\.symlinks/,
      /taken out of the index before the check/, /in a submodule, a further edit/]) assert.match(unseen, blind);
  });

  it('lands a shared model quietly with no alternative', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      const head = sh(f.work, 'rev-parse', 't1');
      logLines(f, [buildLog(), reviewLog(head, '1', { model: 'build-1', provider: 'maker-a' })]);
      const same = land(f, 't1');
      assert.equal(same.status, 0, same.stderr);
      assert.doesNotMatch(same.stderr, /land warning/);
    } finally { f.cleanup(); }
  });

  it('a sniper line never hides the shipwright: the shipwright\'s own model triggers a suggestion', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      const head = sh(f.work, 'rev-parse', 't1');
      mkdirSync(join(f.work, 'docs/agents'), { recursive: true });
      const swordsman = [{ model: 'test-9', provider: 'maker-a', reviews: ['maker-a'] }];
      writeFileSync(join(f.work, 'docs/agents/staffing.json'), JSON.stringify({ roles: { swordsman } }));
      logLines(f, [
        buildLog(), // shipwright build-1
        { id: 's1', callee: 'sniper', ticket: '1', result: 'DONE sniper x: tested', model: 'test-9', provider: 'maker-z' },
        { id: 's2', callee: 'sniper', ticket: '1', result: null, model: 'test-9', provider: 'maker-z' },
        reviewLog(head, '1', { model: 'build-1', provider: 'maker-a' }),
      ]);
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /same model.*test-9/);
      assert.doesNotMatch(res.stderr, /another provider/);
    } finally { f.cleanup(); }
  });

  for (const [label, move] of [
    ['a rename to a .md name', (w) => { sh(w, 'mv', 'one.mjs', 'one.md'); }],
    ['a move under docs/', (w) => { mkdirSync(join(w, 'docs'), { recursive: true }); sh(w, 'mv', 'one.mjs', 'docs/one.mjs'); }],
  ]) {
    it(`code moved away after the PASS is seen: ${label} needs a new review`, () => {
      const f = fixture();
      try {
        sh(f.work, 'switch', '-q', '-c', 't1', 'main');
        writeFileSync(join(f.work, 'one.mjs'), 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n');
        sh(f.work, 'add', '.');
        sh(f.work, 'commit', '-q', '-m', 'code');
        logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
        move(f.work);
        sh(f.work, 'add', '-A');
        sh(f.work, 'commit', '-q', '-m', 'move');
        sh(f.work, 'switch', '-q', 'main');
        const res = land(f, 't1');
        assert.equal(res.status, 1);
        assert.match(res.stderr, /review-required/);
      } finally { f.cleanup(); }
    });
  }

  it('refuses a dirty tree', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      writeFileSync(join(f.work, 'a.txt'), 'changed\n');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /clean-tree/);
      assert.match(res.stderr, /Fix:/);
    } finally { f.cleanup(); }
  });

  it('refuses an origin-only merge even when both parents are local', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'a.txt', 'ticket\n');
      sh(f.work, 'switch', '-qc', 'other', 'main');
      sh(f.work, 'merge', '--no-ff', '-qm', 'remote merge', 't1');
      sh(f.work, 'push', '-q', 'origin', 'other:t1');
      sh(f.work, 'switch', '-q', 'main');
      writeFileSync(join(f.work, 'a.txt'), 'main\n');
      sh(f.work, 'commit', '-qam', 'main moves');
      sh(f.work, 'push', '-q', 'origin', 'main');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /diverged-branch/);
      assert.doesNotMatch(res.stderr, /--force/);
    } finally { f.cleanup(); }
  });

  it('refuses a branch behind origin and suggests a fast-forward', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      sh(f.work, 'push', '-q', 'origin', 't1');
      // someone else adds a commit to origin/t1
      const other = join(f.base, 'other');
      sh(f.base, 'clone', '-q', '--branch', 't1', f.bare, other);
      sh(other, 'config', 'user.name', 'O');
      sh(other, 'config', 'user.email', 'o@example.com');
      writeFileSync(join(other, 'o.txt'), 'o\n');
      sh(other, 'add', 'o.txt');
      sh(other, 'commit', '-q', '-m', 'other');
      sh(other, 'push', '-q', 'origin', 't1');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /diverged-branch/);
      assert.match(res.stderr, /give t1 a worktree of its own/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'origin/main'));
    } finally { f.cleanup(); }
  });

  it('refuses an already-rebased branch', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      sh(f.work, 'push', '-q', 'origin', 't1');
      // rebase locally (amend changes the sha, keeps the patch)
      sh(f.work, 'switch', '-q', 't1');
      sh(f.work, 'commit', '-q', '--amend', '-m', 'reworded');
      sh(f.work, 'switch', '-q', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /rebased-branch/);
    } finally { f.cleanup(); }
  });

  it('refuses a failing configured check and leaves main and the ticket branch unchanged', () => {
    const f = fixture('echo check-failed >&2 && exit 1');
    try {
      commitOn(f.work, 't1', 'one.txt');
      const main = sh(f.work, 'rev-parse', 'main');
      const ticket = sh(f.work, 'rev-parse', 't1');
      logLines(f, [buildLog(), reviewLog(ticket)]);
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stdout, /^check-failed$/m);
      assert.match(res.stderr, /check-passes/);
      assert.equal(sh(f.work, 'rev-parse', 't1'), ticket);
      assert.equal(sh(f.work, 'rev-parse', 'main'), main);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), main);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
      assert.equal(sh(f.work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    } finally { f.cleanup(); }
  });

  // The check comes from origin main. A teammate's clone pushes the config there; the local
  // main only hears of it when land fetches. `conf` null removes the file.
  function teammate(f, conf) {
    const mate = join(f.base, 'mate');
    sh(f.base, 'clone', '-q', f.bare, mate);
    sh(mate, 'config', 'user.name', 'Mate');
    sh(mate, 'config', 'user.email', 'mate@example.com');
    if (conf === null) sh(mate, 'rm', '-q', '.nakama.conf');
    else {
      writeFileSync(join(mate, '.nakama.conf'), conf);
      sh(mate, 'add', '.nakama.conf');
    }
    sh(mate, 'commit', '-q', '-m', 'mate sets the check');
    return mate;
  }
  function reviewedT1(f) {
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
  }
  const REFUSING = 'check_command=echo ORIGIN-CHECK; false\n';
  // Ticket 1 on main asks for a config change, so land lets a stacked branch carry one (ticket 226).
  // Commit and push it with the rest of the setup.
  const ASKING = 'docs/plans/feat/issues/1-x.md';
  function askForConf(f) {
    mkdirSync(join(f.work, dirname(ASKING)), { recursive: true });
    writeFileSync(join(f.work, ASKING), '# 1\n\n**Owns (edit only these):** `.nakama.conf`\n');
    sh(f.work, 'add', ASKING);
  }

  it('with the local main behind, a failing check that is only on origin stops the landing', () => {
    for (const local of ['', 'true']) {
      const f = fixture(local);
      try {
        reviewedT1(f);
        sh(teammate(f, REFUSING), 'push', '-q', 'origin', 'main');
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = land(f, 't1');
        assert.equal(res.status, 1, res.stderr);
        assert.match(res.stdout, /^ORIGIN-CHECK$/m);
        assert.match(res.stderr, /check-passes: the check command `echo ORIGIN-CHECK; false` failed/);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
      } finally { f.cleanup(); }
    }
  });

  it('when main gets a new check during a land, the restarted try runs the new one', () => {
    const f = fixture();
    try {
      // The check runs in a worktree at an unknown path, so it names the clone outright.
      const mate = join(f.base, 'mate');
      const ran = join(f.base, 'ran');
      writeFileSync(join(f.work, '.nakama.conf'), `check_command=echo OLD-CHECK >> '${ran}'; git -C '${mate}' push -q origin main\n`);
      sh(f.work, 'commit', '-q', '-am', 'the old check');
      sh(f.work, 'push', '-q', 'origin', 'main');
      teammate(f, REFUSING);
      reviewedT1(f);
      const res = land(f, 't1');
      assert.match(res.stderr, /moved during the check; rebasing again/);
      assert.equal(res.status, 1, res.stderr);
      assert.equal(readFileSync(ran, 'utf8'), 'OLD-CHECK\n');
      assert.deepEqual(res.stdout.trim().split('\n'), ['ORIGIN-CHECK']);
      assert.match(res.stderr, /check-passes: the check command `echo ORIGIN-CHECK; false` failed/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(mate, 'rev-parse', 'main'));
    } finally { f.cleanup(); }
  });

  // Ticket 226. `owns` is the Owns line of ticket 1 on main (null: no ticket file), `change` edits the branch.
  function confBranch(owns, change) {
    const f = fixture();
    const ticket = 'docs/plans/feat/issues/1-x.md';
    const write = (text) => {
      mkdirSync(join(f.work, dirname(ticket)), { recursive: true });
      writeFileSync(join(f.work, ticket), text);
    };
    if (owns !== null) {
      write(`# 1\n\n${owns}\n`);
      sh(f.work, 'add', 'docs');
      sh(f.work, 'commit', '-q', '-m', 'ticket');
      sh(f.work, 'push', '-q', 'origin', 'main');
    }
    sh(f.work, 'switch', '-q', '-c', 't1');
    writeFileSync(join(f.work, 'one.txt'), 'x\n');
    change({ work: f.work, write });
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'build');
    sh(f.work, 'switch', '-q', 'main');
    logLines(f, [buildLog(owns === null ? '1' : ticket), reviewLog(sh(f.work, 'rev-parse', 't1'), owns === null ? '1' : ticket)]);
    return f;
  }
  const OWNS_CONF = '**Owns (edit only these):** `one.txt`, `.nakama.conf`';
  const setConf = (text) => ({ work }) => writeFileSync(join(work, '.nakama.conf'), text);

  for (const [what, owns, change, names] of [
    ['a changed check', '**Owns (edit only these):** `one.txt`', setConf('check_command=echo MINE\n'), [/^    -check_command=true$/m, /^    \+check_command=echo MINE$/m]],
    ['a change the ticket only talks about', '**Owns (edit only these):** `one.txt`\n\nLeave `.nakama.conf` alone.', setConf('check_command=echo MINE\n'), [/does not list that file under Owns/]],
    ['a change with no ticket file on main', null, setConf('check_command=echo MINE\n'), [/origin\/main has no ticket file/, /echo MINE/]],
    ['a deleted file', '**Owns (edit only these):** `one.txt`', ({ work }) => rmSync(join(work, '.nakama.conf')), [/deleted file mode/, /^    -check_command=true$/m]],
    ['a file made executable', '**Owns (edit only these):** `one.txt`', ({ work }) => chmodSync(join(work, '.nakama.conf'), 0o755), [/new mode 100755/]],
    ['a line hidden by control characters', '**Owns (edit only these):** `one.txt`', setConf('check_command=true\n#\u001b[8m\rmain_branch=x\n'), [/\+#\\u\{1b\}\[8m\\u\{d\}main_branch=x/]],
    ['leave the branch gives itself in the ticket', '**Owns (edit only these):** `one.txt`', ({ work, write }) => {
      setConf('check_command=echo MINE\n')({ work });
      write(`# 1\n\n${OWNS_CONF}\n`);
    }, [/ticket docs\/plans\/feat\/issues\/1-x\.md on origin\/main does not list/]],
  ]) {
    it(`refuses a .nakama.conf change the ticket does not ask for, and names it: ${what}`, () => {
      const f = confBranch(owns, change);
      try {
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = land(f, 't1');
        assert.equal(res.status, 1, res.stdout + res.stderr);
        assert.match(res.stderr, /^land refused by config-change: t1 changes \.nakama\.conf/m);
        assert.match(res.stderr, /^  Fix: put \.nakama\.conf on t1 back/m);
        for (const name of names) assert.match(res.stderr, name);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
      } finally { f.cleanup(); }
    });
  }

  it('lands a .nakama.conf change the ticket on main lists under Owns, and prints the changed lines', () => {
    const f = confBranch(OWNS_CONF, setConf('check_command=echo ASKED\n'));
    try {
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /^land warning: t1 changes \.nakama\.conf, as ticket docs\/plans\/feat\/issues\/1-x\.md asks:\n    -check_command=true\n    \+check_command=echo ASKED$/m);
      assert.equal(sh(f.bare, 'show', 'main:.nakama.conf'), 'check_command=echo ASKED');
    } finally { f.cleanup(); }
  });

  it('refuses a .nakama.conf change when a tag has the name of the throwaway branch', () => {
    const f = confBranch('**Owns (edit only these):** `one.txt`', setConf('check_command=echo MINE\n'));
    try {
      sh(f.work, 'tag', 'land/t1', 'main');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /^land refused by config-change: /m);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  });

  it('takes no leave from a file on main that has the name of the bare ticket number', () => {
    const f = confBranch(null, setConf('check_command=echo MINE\n'));
    try {
      writeFileSync(join(f.work, '1'), `# 1\n\n${OWNS_CONF}\n`);
      sh(f.work, 'add', '1');
      sh(f.work, 'commit', '-q', '-m', 'a file named 1');
      sh(f.work, 'push', '-q', 'origin', 'main');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /origin\/main has no ticket file/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  });

  it('with no .nakama.conf on origin main, the local file is used', () => {
    const f = fixture();
    try {
      sh(f.work, 'rm', '-q', '.nakama.conf');
      sh(f.work, 'commit', '-q', '-m', 'the config is not committed');
      sh(f.work, 'push', '-q', 'origin', 'main');
      reviewedT1(f);
      writeFileSync(join(f.work, '.nakama.conf'), 'check_command=echo LOCAL-CHECK; false\n');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stdout, /^LOCAL-CHECK$/m);
      assert.match(res.stderr, /check-passes/);
    } finally { f.cleanup(); }
  });

  it('a config on origin main that sets no check does not switch off the local one', () => {
    for (const conf of ['main_branch=main\n', null]) {
      const f = fixture('echo LOCAL-CHECK; false');
      try {
        reviewedT1(f);
        sh(teammate(f, conf), 'push', '-q', 'origin', 'main');
        const res = land(f, 't1');
        assert.equal(res.status, 1, res.stderr);
        assert.match(res.stdout, /^LOCAL-CHECK$/m);
      } finally { f.cleanup(); }
    }
  });

  it('a config on origin main that cannot be read stops the landing and leaves nothing behind', () => {
    const f = fixture();
    try {
      reviewedT1(f);
      sh(teammate(f, 'stage=nonsense\ncheck_command=true\n'), 'push', '-q', 'origin', 'main');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /^land: \.nakama\.conf on origin\/main cannot be read: stage must be one of/m);
      assert.match(res.stderr, /\n  Fix: /);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
    } finally { f.cleanup(); }
  });

  it('when a commit the branch already holds brings a new check to main during a land, that check runs', () => {
    const f = fixture();
    try {
      const mate = join(f.base, 'mate');
      const ran = join(f.base, 'ran');
      writeFileSync(join(f.work, '.nakama.conf'), `check_command=echo OLD-CHECK >> '${ran}'; git -C '${mate}' push -q origin main\n`);
      askForConf(f);
      sh(f.work, 'commit', '-q', '-am', 'the old check');
      sh(f.work, 'push', '-q', 'origin', 'main');
      // t1 is stacked on t2, the commit with the new check. t2 reaches main during t1's check.
      teammate(f, REFUSING);
      sh(mate, 'push', '-q', 'origin', 'main:t2');
      sh(f.work, 'fetch', '-q');
      sh(f.work, 'switch', '-q', '-c', 't1', '--no-track', 'origin/t2');
      writeFileSync(join(f.work, 'one.txt'), 'x\n');
      sh(f.work, 'add', 'one.txt');
      sh(f.work, 'commit', '-q', '-m', 'add one.txt');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(ASKING), reviewLog(sh(f.work, 'rev-parse', 't1'), ASKING)]);
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.equal(readFileSync(ran, 'utf8'), 'OLD-CHECK\n');
      assert.deepEqual(res.stdout.trim().split('\n'), ['ORIGIN-CHECK']);
      assert.match(res.stderr, /moved during the check; rebasing again/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(mate, 'rev-parse', 'main'));
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
    } finally { f.cleanup(); }
  });

  it('when main moves right after the rebase, the new check never runs on a tree without the new main', () => {
    // Both checks pass, so each records that it ran in a file.
    const f = fixture('echo OLD-CHECK >> "$RAN"');
    const ran = join(f.base, 'ran');
    try {
      reviewedT1(f);
      const mate = teammate(f, 'check_command=sh new-check.sh\n');
      writeFileSync(join(mate, 'new-check.sh'), 'echo NEW-CHECK >> "$RAN"\n');
      sh(mate, 'add', 'new-check.sh');
      sh(mate, 'commit', '-q', '-m', 'the script of the new check');
      // A git on PATH that, once, pushes the new main and fetches it right after land's rebase.
      const bin = join(f.base, 'bin');
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), `#!/bin/sh
"${real}" "$@"
s=$?
case " $* " in *" rebase --quiet "*)
  if [ ! -e "${f.base}/once" ]; then
    : > "${f.base}/once"
    "${real}" -C "${mate}" push -q origin main
    "${real}" -C "${f.work}" fetch -q origin
  fi;;
esac
exit $s
`);
      chmodSync(join(bin, 'git'), 0o755);
      const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
        cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}`, RAN: ran },
      });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /moved during the check; rebasing again/);
      assert.equal(readFileSync(ran, 'utf8'), 'OLD-CHECK\nNEW-CHECK\n');
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
    } finally { f.cleanup(); }
  });

  it('a .nakama.conf that is a symlink on origin main stops the landing instead of reading as no check', () => {
    const f = fixture();
    try {
      mkdirSync(join(f.work, 'cfg'));
      sh(f.work, 'mv', '.nakama.conf', 'cfg/n.conf');
      symlinkSync('cfg/n.conf', join(f.work, '.nakama.conf'));
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'link the config');
      sh(f.work, 'push', '-q', 'origin', 'main');
      reviewedT1(f);
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /^land: \.nakama\.conf on origin\/main cannot be read: it is a link or a folder, not a regular file\n  Fix: /m);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
    } finally { f.cleanup(); }
  });

  it('when main tightens a permission during a land, a branch that undoes it is refused', () => {
    const f = fixture();
    try {
      const mate = join(f.base, 'mate');
      const settings = join('.claude', 'settings.json');
      const open = '{"permissions":{"deny":[]}}\n';
      mkdirSync(join(f.work, '.claude'));
      writeFileSync(join(f.work, settings), open);
      const conf = `check_command=git -C '${mate}' push -q origin main\n`;
      writeFileSync(join(f.work, '.nakama.conf'), conf);
      askForConf(f);
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'open settings');
      sh(f.work, 'push', '-q', 'origin', 'main');
      // t2 tightens and keeps the check; t1 is stacked on it and undoes it.
      teammate(f, `${conf}# same check\n`);
      writeFileSync(join(mate, settings), '{"permissions":{"deny":["Bash(rm *)"]}}\n');
      sh(mate, 'commit', '-q', '-am', 'tighten');
      sh(mate, 'push', '-q', 'origin', 'main:t2');
      sh(f.work, 'fetch', '-q');
      sh(f.work, 'switch', '-q', '-c', 't1', '--no-track', 'origin/t2');
      writeFileSync(join(f.work, settings), open);
      sh(f.work, 'commit', '-q', '-am', 'undo it');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(ASKING), reviewLog(sh(f.work, 'rev-parse', 't1'), ASKING)]);
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /permission-change/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(mate, 'rev-parse', 'main'));
    } finally { f.cleanup(); }
  });

  it('a failed fetch stops the landing, before the check and after it, even when a push would work', () => {
    for (const when of ['before', 'after']) {
      const f = fixture(`: > "$LAND_REPO_ROOT/../check-ran"${when === 'after' ? ' && git config remote.origin.url /nonexistent/remote.git' : ''}`);
      const marker = join(f.base, 'check-ran');
      try {
        reviewedT1(f);
        sh(f.work, 'config', 'remote.origin.pushurl', f.bare);
        if (when === 'before') sh(f.work, 'config', 'remote.origin.url', '/nonexistent/remote.git');
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = land(f, 't1');
        assert.equal(res.status, 1, `${when}: ${res.stderr}`);
        assert.match(res.stderr, /^land refused by git-failed: .*could not fetch main from origin/m);
        assert.match(res.stderr, /\n  Fix: /);
        assert.ok(res.stderr.includes("git fetch failed (exit 128). Location withheld. Inspect locally with `git fetch --dry-run origin 'refs/heads/main'`."), res.stderr);
        assert.doesNotMatch(res.stdout + res.stderr, /\/nonexistent\/remote\.git|does not appear to be a git repository|Could not read from remote repository/);
        assert.equal(existsSync(marker), when === 'after', `${when}: ${res.stderr}`);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '');
      } finally { f.cleanup(); }
    }
  });

  it('main is fetched whatever the configured refspecs leave out, exclude or put in its place', () => {
    const cases = [
      ['+refs/heads/other:refs/remotes/origin/other'],
      ['+refs/heads/other:refs/remotes/origin/main'],
    ];
    // Git before 2.29 has no negative refspecs: it refuses to fetch at all.
    const [major, minor] = sh(tmpdir(), 'version').match(/\d+/g).map(Number);
    if (major > 2 || minor >= 29) cases.push(['+refs/heads/*:refs/remotes/origin/*', '^refs/heads/main']);
    for (const refspecs of cases) {
      const f = fixture();
      try {
        reviewedT1(f);
        sh(f.work, 'push', '-q', 'origin', 'main:other');
        sh(teammate(f, REFUSING), 'push', '-q', 'origin', 'main');
        sh(f.work, 'config', '--unset-all', 'remote.origin.fetch');
        for (const r of refspecs) sh(f.work, 'config', '--add', 'remote.origin.fetch', r);
        const res = land(f, 't1');
        assert.equal(res.status, 1, res.stderr);
        assert.match(res.stdout, /^ORIGIN-CHECK$/m, `${refspecs}: ${res.stderr}`);
      } finally { f.cleanup(); }
    }
  });

  it('another fetch that puts an older branch in place of main does not hide a move of main', () => {
    const f = fixture();
    try {
      const mate = join(f.base, 'mate');
      const ran = join(f.base, 'ran');
      writeFileSync(join(f.work, '.nakama.conf'), `check_command=echo OLD-CHECK >> '${ran}'; git -C '${mate}' push -q origin main\n`);
      askForConf(f);
      sh(f.work, 'commit', '-q', '-am', 'the old check');
      sh(f.work, 'push', '-q', 'origin', 'main', 'main:other');
      // t1 is stacked on t2, the commit with the new check. t2 reaches main during t1's check.
      teammate(f, REFUSING);
      sh(mate, 'push', '-q', 'origin', 'main:t2');
      sh(f.work, 'fetch', '-q');
      sh(f.work, 'branch', '-q', '--no-track', 't1', 'origin/t2');
      sh(f.work, 'switch', '-q', 't1');
      writeFileSync(join(f.work, 'one.txt'), 'x\n');
      sh(f.work, 'add', 'one.txt');
      sh(f.work, 'commit', '-q', '-m', 'add one.txt');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(ASKING), reviewLog(sh(f.work, 'rev-parse', 't1'), ASKING)]);
      sh(f.work, 'config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/main');
      // A git on PATH that runs someone else's plain fetch right after each fetch of land.
      const bin = join(f.base, 'bin');
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), `#!/bin/sh
"${real}" "$@"
s=$?
case " $* " in *" fetch "*) "${real}" -C "${f.work}" fetch -q origin;; esac
exit $s
`);
      chmodSync(join(bin, 'git'), 0o755);
      const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
        cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(res.status, 1, res.stderr);
      assert.equal(readFileSync(ran, 'utf8'), 'OLD-CHECK\n');
      assert.deepEqual(res.stdout.trim().split('\n'), ['ORIGIN-CHECK']);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(mate, 'rev-parse', 'main'));
    } finally { f.cleanup(); }
  });

  it('fetching main by name never writes it over the ticket branch', (t) => {
    // Git before 2.29 has no negative refspecs: it refuses to fetch at all.
    const [major, minor] = sh(tmpdir(), 'version').match(/\d+/g).map(Number);
    if (major === 2 && minor < 29) return t.skip('git has no negative refspecs');
    const f = fixture();
    try {
      reviewedT1(f);
      const tip = sh(f.work, 'rev-parse', 't1');
      const ran = join(f.base, 'ran');
      sh(teammate(f, `check_command=echo ORIGIN-CHECK >> '${ran}'\n`), 'push', '-q', 'origin', 'main');
      sh(f.work, 'config', '--add', 'remote.origin.fetch', '+refs/heads/main:refs/heads/t1');
      sh(f.work, 'config', '--add', 'remote.origin.fetch', '^refs/heads/main');
      const res = land(f, 't1');
      assert.equal(sh(f.work, 'rev-parse', 't1'), tip, res.stderr);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(readFileSync(ran, 'utf8'), 'ORIGIN-CHECK\n');
    } finally { f.cleanup(); }
  });

  it('another land that finishes right after the first fetch does not get this one refused', () => {
    const f = fixture();
    try {
      reviewedT1(f);
      commitOn(f.work, 't2', 'two.txt');
      logLines(f, [buildLog('2'), reviewLog(sh(f.work, 'rev-parse', 't2'), '2')]);
      // A git on PATH that, once, lands t1 in full right after the first fetch of land t2.
      const bin = join(f.base, 'bin');
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), `#!/bin/sh
"${real}" "$@"
s=$?
if [ "$1" = fetch ] && [ ! -e "${f.base}/once" ]; then
  : > "${f.base}/once"
  PATH='${process.env.PATH}' "${process.execPath}" "${join(KIT, 'land.mjs')}" t1 >&2
fi
exit $s
`);
      chmodSync(join(bin, 'git'), 0o755);
      const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't2'], {
        cwd: f.work, encoding: 'utf8', timeout: 60000, env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(sh(f.bare, 'log', '--format=%s', 'main').split('\n'), ['add two.txt', 'add one.txt', 'base']);
      assert.equal(sh(f.work, 'rev-parse', 'main'), sh(f.bare, 'rev-parse', 'main'));
    } finally { f.cleanup(); }
  });

  it('a local commit that origin has only on another branch still counts as ahead of main', () => {
    const f = fixture();
    try {
      writeFileSync(join(f.work, 'x.txt'), 'x\n');
      sh(f.work, 'add', 'x.txt');
      sh(f.work, 'commit', '-q', '-m', 'only local');
      sh(f.work, 'push', '-q', 'origin', 'main:other');
      reviewedT1(f);
      sh(f.work, 'config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/main');
      sh(f.work, 'fetch', '-q', 'origin');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /main-matches-origin/);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  });

  it("a teammate's commit on origin's copy of the branch is seen when git is set to fetch main only", () => {
    const f = fixture();
    try {
      reviewedT1(f);
      sh(f.work, 'push', '-q', 'origin', 't1');
      sh(f.work, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
      const mate = join(f.base, 'mate');
      sh(f.base, 'clone', '-q', '-b', 't1', f.bare, mate);
      sh(mate, '-c', 'user.name=Mate', '-c', 'user.email=mate@example.com', 'commit', '-q', '--allow-empty', '-m', 'more');
      sh(mate, 'push', '-q', 'origin', 't1');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /diverged-branch/);
    } finally { f.cleanup(); }
  });

  it('commits last seen on a branch that origin has since deleted still stop the landing', () => {
    const f = fixture();
    try {
      reviewedT1(f);
      const mate = join(f.base, 'mate');
      sh(f.work, 'push', '-q', 'origin', 't1');
      sh(f.base, 'clone', '-q', '-b', 't1', f.bare, mate);
      sh(mate, '-c', 'user.name=Mate', '-c', 'user.email=mate@example.com', 'commit', '-q', '--allow-empty', '-m', 'more');
      sh(mate, 'push', '-q', 'origin', 't1');
      sh(f.work, 'fetch', '-q', 'origin');
      sh(mate, 'push', '-q', 'origin', ':t1');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /diverged-branch/);
    } finally { f.cleanup(); }
  });

  it('a local replacement object does not swap the check origin main has', () => {
    for (const kind of ['blob', 'tree']) {
      const f = fixture();
      try {
        reviewedT1(f);
        sh(teammate(f, REFUSING), 'push', '-q', 'origin', 'main');
        sh(f.work, 'fetch', '-q', 'origin');
        const [real, fake] = kind === 'blob'
          ? ['origin/main:.nakama.conf', 'main:.nakama.conf']
          : ['origin/main^{tree}', 'main^{tree}'];
        sh(f.work, 'replace', sh(f.work, 'rev-parse', real), sh(f.work, 'rev-parse', fake));
        const before = sh(f.bare, 'rev-parse', 'main');
        const res = land(f, 't1');
        assert.equal(res.status, 1, `${kind}: ${res.stderr}`);
        assert.match(res.stdout, /^ORIGIN-CHECK$/m);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
      } finally { f.cleanup(); }
    }
  });

  // A teammate adds a commit to origin's copy of t1, which this clone has pushed before.
  function mateOnT1(f) {
    reviewedT1(f);
    sh(f.work, 'push', '-q', 'origin', 't1');
    const mate = join(f.base, 'mate');
    sh(f.base, 'clone', '-q', '-b', 't1', f.bare, mate);
    sh(mate, '-c', 'user.name=Mate', '-c', 'user.email=mate@example.com', 'commit', '-q', '--allow-empty', '-m', 'more');
    sh(mate, 'push', '-q', 'origin', 't1');
    return mate;
  }

  it('pruning set in git does not drop the last copy seen of a branch origin has deleted', () => {
    const f = fixture();
    try {
      const mate = mateOnT1(f);
      sh(f.work, 'fetch', '-q', 'origin');
      sh(mate, 'push', '-q', 'origin', ':t1');
      sh(f.work, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
      sh(f.work, 'config', 'fetch.prune', 'true');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /diverged-branch/);
    } finally { f.cleanup(); }
  });

  it("a branch that appears locally only after the fetch is still compared with origin's copy", () => {
    const f = fixture();
    try {
      mateOnT1(f);
      const tip = sh(f.work, 'rev-parse', 't1');
      sh(f.work, 'branch', '-q', '-D', 't1');
      // A git on PATH that restores t1 right after each fetch of land.
      const bin = join(f.base, 'bin');
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), `#!/bin/sh
"${real}" "$@"
s=$?
if [ "$1" = fetch ]; then "${real}" -C "${f.work}" update-ref refs/heads/t1 ${tip}; fi
exit $s
`);
      chmodSync(join(bin, 'git'), 0o755);
      const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
        cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
      });
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /diverged-branch/);
    } finally { f.cleanup(); }
  });

  it('no single git call that dies hides a commit on origin\'s copy of the branch', () => {
    const f = fixture();
    try {
      mateOnT1(f);
      const [before, tip] = [sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 't1')];
      // A git on PATH that dies on the call numbered in `die`, before it does anything.
      const bin = join(f.base, 'bin');
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), `#!/bin/sh
n=$(($(cat "${f.base}/n") + 1)); echo $n > "${f.base}/n"
[ $n = "$(cat "${f.base}/die")" ] && kill -TERM $$
exec "${real}" "$@"
`);
      chmodSync(join(bin, 'git'), 0o755);
      // Until a land makes fewer calls than `die`, so every call has had its turn.
      for (let die = 1, calls = 1; die <= calls; die += 1) {
        writeFileSync(join(f.base, 'die'), String(die));
        writeFileSync(join(f.base, 'n'), '0');
        sh(f.work, 'update-ref', 'refs/remotes/origin/t1', tip); // the last copy seen here is old
        const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
          cwd: f.work, encoding: 'utf8', env: { ...cleanEnv(), LAND_REPO_ROOT: f.work, PATH: `${bin}:${process.env.PATH}` },
        });
        calls = Number(readFileSync(join(f.base, 'n'), 'utf8'));
        assert.equal(res.status, 1, `call ${die}: ${res.stderr}`);
        assert.equal(sh(f.bare, 'rev-parse', 'main'), before, `call ${die}`);
      }
    } finally { f.cleanup(); }
  });

  it('a land leaves none of its own refs behind', () => {
    const f = fixture();
    try {
      reviewedT1(f);
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.work, 'for-each-ref', 'refs/nakama-land'), '');
      assert.equal(sh(f.work, 'rev-parse', 'refs/remotes/origin/main'), sh(f.bare, 'rev-parse', 'main'));
    } finally { f.cleanup(); }
  });

  it('a config on origin main that git cannot hand over stops the landing instead of using the local check', () => {
    const f = fixture();
    try {
      reviewedT1(f);
      // Larger than the output buffer of a child process, so `git show` fails.
      sh(teammate(f, `${REFUSING}#${'x'.repeat(2 ** 21)}\n`), 'push', '-q', 'origin', 'main');
      const before = sh(f.bare, 'rev-parse', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /^land: \.nakama\.conf on origin\/main cannot be read: /m);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), before);
    } finally { f.cleanup(); }
  });

  it('a local tag or branch named origin/main does not pick the check', () => {
    for (const kind of ['tags', 'heads']) {
      const f = fixture();
      try {
        reviewedT1(f);
        sh(f.work, 'update-ref', `refs/${kind}/origin/main`, 'main');
        sh(teammate(f, REFUSING), 'push', '-q', 'origin', 'main');
        const res = land(f, 't1');
        assert.equal(res.status, 1, res.stderr);
        assert.match(res.stdout, /^ORIGIN-CHECK$/m, kind);
      } finally { f.cleanup(); }
    }
  });

  for (const tagged of [false, true]) it(`refuses a branch that loosens a permission${tagged ? ', also when a tag has the name of the throwaway branch' : ''}`, () => {
    const f = fixture();
    try {
      sh(f.work, 'switch', '-q', '-c', 't1', 'main');
      mkdirSync(join(f.work, '.claude'));
      writeFileSync(join(f.work, '.claude', 'settings.json'), '{"permissions":{"allow":["Bash(rm *)"]}}\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'loosen');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      sh(f.work, 'switch', '-q', 'main');
      if (tagged) sh(f.work, 'tag', 'land/t1', 'main');
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /permission-change/);
      assert.match(res.stderr, /pull request/);
    } finally { f.cleanup(); }
  });

  it('a hand-made PASS line with no start behind it does not land, and the refusal names the dispatch to run', () => {
    const f = fixture();
    try {
      commitTicket(f);
      const head = sh(f.work, 'rev-parse', 't1');
      logLines(f, [buildLog(), handLog(head)]);
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /review-required/);
      assert.match(res.stderr, /no (dispatch )?start|not started by dispatch/i);
      assert.match(res.stderr, /dispatch\.mjs swordsman \S*\/1-x\.md --cwd /);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'main'));
    } finally { f.cleanup(); }
  });

  it('a fix-round re-review (a second start, closed by its own result) lands; the same PASS as a hand-made line does not', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      const first = sh(f.work, 'rev-parse', 't1');
      sh(f.work, 'switch', '-q', 't1');
      writeFileSync(join(f.work, 'two.txt'), '2\n');
      sh(f.work, 'add', 'two.txt');
      sh(f.work, 'commit', '-q', '-m', 'fix round');
      sh(f.work, 'switch', '-q', 'main');
      const second = sh(f.work, 'rev-parse', 't1');
      const failed = reviewLog(first);
      failed[1].result = `FAIL ${first}: 1`;
      logLines(f, [buildLog(), failed, handLog(second)]);
      const refused = land(f, 't1');
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /review-required/);
      logLines(f, [reviewLog(second)]);
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
    } finally { f.cleanup(); }
  });

  it('a headless reviewer closed by --log-result lands; a hand-made line beside the headless run does not', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      const head = sh(f.work, 'rev-parse', 't1');
      const run = { id: 'hl1', callee: 'swordsman', ticket: '1', result: 'headless: /x.out', model: 'rev-1', provider: 'maker-b' };
      logLines(f, [buildLog(), run, handLog(head)]);
      assert.equal(land(f, 't1').status, 1);
      logLines(f, [{ ...run, result: `PASS ${head}` }]);
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
    } finally { f.cleanup(); }
  });

  it('an old log with a reviewed start and result pair (no head on the start) still lands', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      const head = sh(f.work, 'rev-parse', 't1');
      logLines(f, [
        { id: 'o1', callee: 'shipwright', ticket: '1', result: null, model: 'build-1', provider: 'maker-a' },
        { id: 'o1', callee: 'shipwright', ticket: '1', result: 'DONE shipwright x: ok', model: 'build-1', provider: 'maker-a' },
        { id: 'o2', callee: 'swordsman', ticket: '1', result: null, model: 'rev-1', provider: 'maker-b' },
        { id: 'o2', callee: 'swordsman', ticket: '1', result: `PASS ${head}`, model: 'rev-1', provider: 'maker-b' },
      ]);
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
    } finally { f.cleanup(); }
  });

  for (const name of ['LAND_REPO_ROOT', 'NAKAMA_REPO_ROOT']) {
    it(`${name} naming a missing path exits 1 with one clean line and no stack trace`, () => {
      const base = mkdtempSync(join(tmpdir(), 'land-missing-'));
      try {
        const missing = join(base, 'nope');
        const env = { ...cleanEnv(), [name]: missing };
        delete env.LAND_REPO_ROOT; delete env.NAKAMA_REPO_ROOT;
        env[name] = missing;
        const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], { cwd: base, encoding: 'utf8', env });
        assert.equal(res.status, 1);
        const lines = res.stderr.trim().split('\n');
        assert.equal(lines.length, 1, res.stderr);
        assert.match(lines[0], new RegExp(`${name}.*does not exist`));
        assert.doesNotMatch(res.stderr, /ENOENT|\n\s+at /);
      } finally { rmSync(base, { recursive: true, force: true }); }
    });
  }

  it('refuses a force flag', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      const res = land(f, 't1', '--force');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /never-force/);
    } finally { f.cleanup(); }
  });

  it('honours the root override only inside the temp directory, wherever the checkout sits', () => {
    // Two sibling temp directories: the child TMPDIR, and a repo root beside it that is
    // outside it. The test never uses this checkout's own path.
    for (const name of ['LAND_REPO_ROOT', 'NAKAMA_REPO_ROOT']) {
      const f = fixture();
      const childTmp = mkdtempSync(join(tmpdir(), 'land-tmpdir-'));
      try {
        const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], {
          cwd: f.work, encoding: 'utf8',
          env: { ...cleanEnv(), TMPDIR: childTmp, [name]: f.work },
        });
        assert.equal(res.status, 1, name);
        assert.match(res.stderr, new RegExp(`land: ${name} is honoured only inside the OS temp directory`));
      } finally { rmSync(childTmp, { recursive: true, force: true }); f.cleanup(); }
    }
  });

  it('with no override, land finds its root from inside a real repo', () => {
    const f = fixture();
    try {
      commitOn(f.work, 't1', 'one.txt');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const res = spawnSync(process.execPath, [join(KIT, 'land.mjs'), 't1'], { cwd: f.work, encoding: 'utf8', env: cleanEnv() });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), sh(f.work, 'rev-parse', 'main'));
    } finally { f.cleanup(); }
  });

  it('guards the settings files named by adapters in a source tree (kit/adapters) too', () => {
    const f = fixture();
    try {
      mkdirSync(join(f.work, 'kit', 'adapters', 'y'), { recursive: true });
      writeFileSync(join(f.work, 'kit', 'adapters', 'y', 'adapter.json'), JSON.stringify({ settings: { target: '.src/settings.json' } }));
      mkdirSync(join(f.work, '.src'), { recursive: true });
      writeFileSync(join(f.work, '.src', 'settings.json'), '{"permissions":{"allow":[]}}\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'source layout');
      sh(f.work, 'push', '-q', 'origin', 'main');
      commitOn(f.work, 't1', 'one.txt');
      sh(f.work, 'switch', '-q', 't1');
      writeFileSync(join(f.work, '.src', 'settings.json'), '{"permissions":{"allow":["Bash(rm *)"]}}\n');
      sh(f.work, 'add', '.');
      sh(f.work, 'commit', '-q', '-m', 'loosen');
      sh(f.work, 'switch', '-q', 'main');
      logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
      const res = land(f, 't1');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /permission-change/);
    } finally { f.cleanup(); }
  });

  // v1 314: git adds every annotated tag the pushed commit reaches when push.followTags is set.
  const followTags = (f) => {
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
    sh(f.work, 'config', 'push.followTags', 'true');
    sh(f.work, 'tag', '-a', '-m', 'on main', 'v1-main', 'main');
    sh(f.work, 'tag', '-a', '-m', 'on the branch', 'v1-branch', 't1');
  };

  it('pushes no tag when push.followTags is set, and the commit lands', () => {
    const f = fixture();
    try {
      followTags(f);
      const head = sh(f.work, 'rev-parse', 't1');
      const res = land(f, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(sh(f.bare, 'rev-parse', 'main'), head);
      assert.equal(sh(f.work, 'ls-remote', '--tags', 'origin'), '');
      assert.equal(sh(f.work, 'tag', '--list'), 'v1-branch\nv1-main', 'the local tags stay');
    } finally { f.cleanup(); }
  });

  // The part about the other commit is a guard: it held before v1 314 too. The push names no lease,
  // origin takes it only as a fast-forward.
  it('pushes no tag either when origin moves under the push, and keeps the commit that got there first', () => {
    const f = fixture();
    try {
      followTags(f);
      const theirs = sh(f.bare, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit-tree', '-p', 'main', '-m', 'theirs', 'main^{tree}');
      // Origin moves just before the first push reaches it, after land last fetched: a forced push would drop `theirs`.
      const moved = join(f.base, 'moved');
      const res = landWithBadGit(f, "'push '*", `[ -e '${moved}' ] || { touch '${moved}'; '${REAL_GIT}' --git-dir='${f.bare}' update-ref refs/heads/main ${theirs}; }`, 't1');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.pushes.trim().split('\n').length, 2, 'the first push was refused');
      assert.equal(sh(f.bare, 'rev-parse', 'main^'), theirs);
      assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
      assert.equal(sh(f.work, 'ls-remote', '--tags', 'origin'), '');
    } finally { f.cleanup(); }
  });

  it('never pushes with force and hard-codes no credentials', () => {
    for (const f of ['land.mjs', 'land-decision.mjs']) {
      const src = readFileSync(join(KIT, f), 'utf8');
      assert.doesNotMatch(src, /'push'[^\n]*(--force|'-f')/);
      assert.doesNotMatch(src, /token|password|credential|https?:\/\/[^\s'"]*@/i);
    }
  });
});

describe('land treats reviewer rungs as advice', () => {
  it('skips rung advice after a fresh standard or trusted PASS, including legacy reviews', () => {
    for (const rung of ['standard', 'trusted', undefined]) {
      const d = decideLand(withReviews([rv({ rung }), rv({ model: 'rev-2', rung: 'supervised' })]));
      assert.deepEqual(d, { ok: true, refusals: [] });
    }
  });

  it('still advises when the earlier standard PASS is stale, with or without a FAIL after it; a FAIL of the same code refuses instead', () => {
    const standard = rv({ rung: 'standard' });
    const trial = rv({ model: 'rev-2', rung: 'trial' });
    const stale = (x) => ({ ...x, codeChangedSince: true });
    for (const earlier of [[stale(standard)], [stale(standard), stale(rv({ verdict: 'FAIL' }))]]) {
      const d = decideLand(withReviews([...earlier, trial]));
      assert.equal(d.ok, true);
      assert.match(d.warnings[0], /rev-2.*trial.*standard/);
    }
    const superseded = decideLand(withReviews([standard, rv({ verdict: 'FAIL' }), trial]));
    assert.equal(superseded.ok, false);
    assert.match(superseded.refusals[0].why, /is FAIL/);
  });

  for (const rung of ['trial', 'supervised', 'standard', 'trusted', undefined]) {
    it(`a fresh PASS on the builder model counts at ${rung}`, () => {
      const d = decideLand(withReviews([rv({ rung, model: 'build-1', provider: 'maker-a' })]));
      assert.equal(d.ok, true);
      if (rung === 'trial' || rung === 'supervised') assert.match(d.warnings[0], /build-1.*standard/);
      else assert.equal(d.warnings, undefined);
    });
    it(`a newest FAIL still refuses on the builder model at ${rung}`, () => {
      const d = decideLand(withReviews([rv(), rv({ rung, model: 'build-1', verdict: 'FAIL' })]));
      assert.match(d.refusals[0].why, /FAIL/);
    });
  }
  for (const rung of ['trial', 'supervised']) {
    it(`lands a lone ${rung} PASS with rung advice`, () => {
      const f = fixture();
      try {
        commitOn(f.work, 't1', 'one.txt');
        const head = sh(f.work, 'rev-parse', 't1');
        logLines(f, [buildLog(), reviewLog(head, '1', { rung, model: 'new-reviewer' })]);
        const landed = land(f, 't1');
        assert.equal(landed.status, 0, landed.stderr);
        assert.match(landed.stderr, new RegExp(`land warning: .*new-reviewer.*${rung}.*standard`));
        assert.equal(sh(f.bare, 'show', 'main:one.txt'), 'x');
      } finally { f.cleanup(); }
    });
  }
});

describe('a git call that fails refuses the landing', () => {
  // Every push here goes to the fixture's scratch bare repo, which would accept a delete of main.
  const reviewed = (f) => {
    sh(f.bare, 'config', 'receive.denyDeleteCurrent', 'ignore');
    commitOn(f.work, 't1', 'one.txt');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
  };
  const loosened = (f) => {
    mkdirSync(join(f.work, '.claude'));
    writeFileSync(join(f.work, '.claude/settings.json'), '{"permissions":{"allow":[]}}\n');
    sh(f.work, 'add', '.claude');
    sh(f.work, 'commit', '-qm', 'settings');
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'switch', '-qc', 't1');
    writeFileSync(join(f.work, '.claude/settings.json'), '{"permissions":{"allow":["Bash(rm *)"]}}\n');
    sh(f.work, 'commit', '-qam', 'loosen');
    sh(f.work, 'switch', '-q', 'main');
    logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
  };
  const teammate = (f) => {
    reviewed(f);
    sh(f.work, 'switch', '-qc', 'theirs', 't1');
    sh(f.work, 'commit', '-q', '--allow-empty', '-m', 'teammate');
    sh(f.work, 'push', '-q', 'origin', 'theirs:t1');
    // Origin has deleted the branch, so only the last copy seen here still holds that commit.
    sh(f.bare, 'update-ref', '-d', 'refs/heads/t1');
    sh(f.work, 'switch', '-q', 'main');
  };
  const failedReview = (f) => {
    reviewed(f);
    const head = sh(f.work, 'rev-parse', 't1^{commit}');
    // Named by a short id, so the call that reads this review alone can die.
    logLines(f, reviewLog(head.slice(0, 12), '1', { result: `FAIL ${head.slice(0, 12)}: 1` }));
    return `*"--quiet ${head.slice(0, 12)}^{commit}"`;
  };
  const staleReview = (f) => {
    reviewed(f);
    sh(f.work, 'switch', '-q', 't1');
    writeFileSync(join(f.work, 'two.txt'), '2\n');
    sh(f.work, 'add', 'two.txt');
    sh(f.work, 'commit', '-qm', 'unreviewed code');
    sh(f.work, 'switch', '-q', 'main');
  };
  const dirty = (f) => { reviewed(f); writeFileSync(join(f.work, 'a.txt'), 'changed\n'); };
  const ahead = (f) => {
    reviewed(f);
    const origin = sh(f.work, 'rev-parse', 'main');
    sh(f.work, 'commit', '-q', '--allow-empty', '-m', 'local only');
    return `'rev-list --count ${origin}..${sh(f.work, 'rev-parse', 'main')}'`;
  };

  // The check command removes `alive`, or makes it, so only calls after the check, or before it, die.
  const afterCheck = (f) => { writeFileSync(join(f.base, 'alive'), ''); checkRuns('rm', f); };
  const beforeCheck = (f) => checkRuns('touch', f);
  const checkRuns = (command, f) => {
    writeFileSync(join(f.work, '.nakama.conf'), `check_command=${command} '${join(f.base, 'alive')}'\n`);
    sh(f.work, 'commit', '-qam', 'check');
    sh(f.work, 'push', '-q', 'origin', 'main');
    reviewed(f);
  };
  const newTicket = 'docs/plans/feat/issues/01-new.md';
  const addsTicket = (f) => {
    mkdirSync(join(f.work, 'docs/plans/feat/issues'), { recursive: true });
    commitOn(f.work, 't1', newTicket);
    logLines(f, [buildLog(newTicket), reviewLog(sh(f.work, 'rev-parse', 't1'), newTicket)]);
  };
  // A full review of the first commit, a delta review of the second, then a docs-only commit, so
  // the calls that check the delta have arguments no other call has.
  const deltaReview = (call) => (f) => {
    commitOn(f.work, 't1', 'one.txt');
    const since = sh(f.work, 'rev-parse', 't1');
    sh(f.work, 'switch', '-q', 't1');
    const commit = (file) => {
      writeFileSync(join(f.work, file), 'x\n');
      sh(f.work, 'add', file);
      sh(f.work, 'commit', '-qm', file);
      return sh(f.work, 'rev-parse', 'HEAD');
    };
    const head = commit('two.txt');
    commit('note.md');
    sh(f.work, 'switch', '-q', 'main');
    const short = since.slice(0, 12);
    logLines(f, [buildLog(), reviewLog(since), reviewLog(head, '1', { result: `PASS ${head} since ${short}` })]);
    return call === 'resolve' ? `*"--quiet ${short}^{commit}"` : `'merge-base --is-ancestor ${since} ${head}'`;
  };

  for (const [label, setup, pattern, ...flags] of [
    ['the read of the commit to push', reviewed, "'rev-parse HEAD'"],
    ['the adapter listing', loosened, "'ls-tree -r --name-only '*"],
    ['the read of an adapter', loosened, "'show '*adapter.json"],
    ['the read of a permission file on the branch', loosened, "'show refs/heads/land/t1:'*"],
    ["the read of origin's copy of the branch", teammate, "*refs/remotes/origin/t1"],
    ['the fetch before the check', beforeCheck, "'fetch '*"],
    ['the read of a FAIL review\'s head', failedReview, null],
    ['the read of the commits since the review', staleReview, "*' log -m '*"],
    ['the read of what the check changed', reviewed, "*' diff --no-ext-diff '*"],
    ['the read of the working tree', dirty, "'status '*"],
    ['the count of local commits on main', ahead, null],
    ['the read of the local main', ahead, "'rev-parse refs/heads/main'"],
    ['the listing of what was fetched', reviewed, "'for-each-ref '*"],
    ['the ticket listing', reviewed, "'--no-replace-objects ls-tree -r -z '*"],
    ['the worktree listing', reviewed, "'worktree list '*"],
    ['the fetch after the check', afterCheck, "'fetch '*"],
    ['the look for the --ticket file on main', addsTicket, "'ls-tree --full-tree -z '*", '--ticket', newTicket],
    ["the read of a delta review's earlier head", deltaReview('resolve'), null],
    ["the history check of a delta review", deltaReview('ancestor'), null],
  ]) {
    it(`refuses when ${label} dies, and origin main still stands`, () => {
      const f = fixture();
      try {
        const own = setup(f);
        const before = sh(f.bare, 'rev-parse', 'refs/heads/main');
        const res = landWithDeadGit(f, pattern ?? own, ...flags, 't1');
        assert.ok(res.died, 'the call under test was never made');
        assert.equal(res.status, 1, res.stderr);
        assert.match(res.stderr, /land refused by git-failed/);
        assert.equal(res.pushes, '', 'nothing may be pushed');
        assert.equal(sh(f.bare, 'rev-parse', 'refs/heads/main'), before);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
      } finally { f.cleanup(); }
    });
  }

  // A plain merge of main, which lands when every git call works.
  const plainMerge = (f) => {
    reviewed(f);
    writeFileSync(join(f.work, 'm.txt'), 'm\n');
    sh(f.work, 'add', 'm.txt');
    sh(f.work, 'commit', '-qm', 'main adds m.txt');
    sh(f.work, 'push', '-q', 'origin', 'main');
    sh(f.work, 'switch', '-q', 't1');
    sh(f.work, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
    sh(f.work, 'switch', '-q', 'main');
    logLines(f, reviewLog(sh(f.work, 'rev-parse', 't1')));
  };

  // Only the call with this number dies, because other reads have the same arguments.
  // The head row has no merge: a git before 2.38 refuses a merge before land reads that head.
  for (const [label, setup, pattern, nth] of [
    ['the read of the main commit to rebase on', plainMerge, "'for-each-ref '*", 1],
    ["the first read of the throwaway's head", reviewed, "'rev-parse HEAD'", 1],
    ['the read of what a merge commit holds', plainMerge, "'rev-parse --verify '*'^{tree}'", 1],
  ]) {
    it(`refuses as git-failed when ${label} dies, with no advice to rebase`, () => {
      const f = fixture();
      try {
        setup(f);
        const before = sh(f.bare, 'rev-parse', 'refs/heads/main');
        const killed = join(f.base, 'killed');
        const res = landWithBadGit(f, pattern, `[ $(wc -l < '${join(f.base, 'died')}') -ne ${nth} ] || { touch '${killed}'; kill -9 $$; }`, 't1');
        assert.ok(existsSync(killed), 'the call under test was never made');
        assert.equal(res.status, 1, res.stderr);
        assert.match(res.stderr, /land refused by git-failed/);
        assert.doesNotMatch(res.stderr, /rebase-conflict|merge-keeps-changes|git rebase/);
        assert.equal(res.pushes, '', 'nothing may be pushed');
        assert.equal(sh(f.bare, 'rev-parse', 'refs/heads/main'), before);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
      } finally { f.cleanup(); }
    });
  }

  // A git that exits 0 with a wrong answer about the commit to push.
  for (const [label, pattern, answer] of [
    ['an empty id', "'rev-parse HEAD'", () => ''],
    ['a short id', "'rev-parse HEAD'", (f) => sh(f.work, 'rev-parse', '--short', 't1')],
    ['the full id of a file', "'rev-parse HEAD'", (f) => sh(f.work, 'rev-parse', 't1:one.txt')],
    ['the full id of a tree', "'rev-parse HEAD'", (f) => sh(f.work, 'rev-parse', 't1^{tree}')],
    ['the full id of another commit', "'rev-parse HEAD'", (f) => sh(f.work, 'commit-tree', '-p', 'main', '-m', 'unreviewed', 'main^{tree}')],
    ['no type for the commit', "'cat-file -t '*", () => ''],
    // The id and the branch tip agree, so only the type check can refuse this one.
    ['the type "tree" for the real HEAD', "'cat-file -t '*", () => 'tree'],
  ]) {
    it(`refuses before the push when git exits 0 with ${label}`, () => {
      const f = fixture();
      try {
        reviewed(f);
        const before = sh(f.bare, 'rev-parse', 'refs/heads/main');
        const res = landWithBadGit(f, pattern, `echo '${answer(f)}'; exit 0`, 't1');
        assert.ok(res.died, 'the call under test was never made');
        assert.equal(res.status, 1, res.stderr);
        assert.match(res.stderr, /land refused by git-failed/);
        assert.equal(res.pushes, '', 'nothing may be pushed');
        assert.equal(sh(f.bare, 'rev-parse', 'refs/heads/main'), before);
        assert.equal(sh(f.work, 'branch', '--list', 'land/*'), '', 'throwaway removed');
      } finally { f.cleanup(); }
    });
  }

  // Another land of the same branch is running: its worktree holds land/t1.
  const withOtherLand = (run) => {
    const f = fixture();
    try {
      reviewed(f);
      const other = join(f.base, 'other-land');
      sh(f.work, 'worktree', 'add', '-q', '-b', 'land/t1', other, 't1');
      writeFileSync(join(other, 'in-progress.txt'), 'x\n');
      const before = sh(f.bare, 'rev-parse', 'refs/heads/main');
      const res = run(f);
      assert.equal(res.status, 1, res.stderr);
      assert.ok(existsSync(join(other, 'in-progress.txt')), "the other land's worktree was removed");
      assert.equal(sh(other, 'rev-parse', '--abbrev-ref', 'HEAD'), 'land/t1');
      assert.equal(sh(f.bare, 'rev-parse', 'refs/heads/main'), before);
      return res;
    } finally { f.cleanup(); }
  };
  it("leaves another land's worktree alone when git cannot name the common directory", () => {
    const res = withOtherLand((f) => landWithDeadGit(f, "'rev-parse --git-common-dir'", 't1'));
    assert.ok(res.died, 'the call under test was never made');
    assert.match(res.stderr, /land refused by git-failed/);
  });
  it("leaves another land's worktree alone when the checkout lock cannot be taken", () => {
    const res = withOtherLand((f) => {
      writeFileSync(join(f.work, '.git', 'nakama-land.lock'), 'not a directory\n');
      return land(f, 't1');
    });
    assert.match(res.stderr, /could not take the checkout lock/);
  });
});
