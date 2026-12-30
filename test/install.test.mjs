import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeBin, createScratchRepo, INSTALLER_PATH, runInstaller } from './helpers/scratch-repo.mjs';

// Ticket 162: files adapted from mattpocock/skills carry his notice into the repos that install them.
const DOCS = ['domain.md', 'issue-tracker.md', 'triage-labels.md'];

// The upstream MIT text. Compared with whitespace collapsed, so line wrapping is free.
const NOTICE = `Copyright (c) 2026 Matt Pocock
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const flat = (text) => text.replace(/\s+/g, ' ');

describe('installed notices (ticket 162)', () => {
  it('puts the MIT notice in the target repo for the three docs, and a re-run keeps it', (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    for (const run of ['install', 're-run']) {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      for (const doc of DOCS) {
        const text = readFileSync(join(repo.dir, 'docs', 'agents', doc), 'utf8');
        assert.ok(flat(text).includes(flat(NOTICE)), `${run}: no full notice in docs/agents/${doc}`);
      }
    }
  });
});

const WORKFLOW = 'docs/agents/workflow.md';

function snapshot(repo) {
  return readdirSync(repo, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [path, entry.isDirectory() ? null : readFileSync(path)];
  });
}

describe('installing the workflow doc (ticket 163)', () => {
  for (const args of [[], ['--dry-run'], ['--force']]) {
    it(`refuses a repo's own workflow before writing anything (${args[0] ?? 'install'})`, (t) => {
      const repo = createScratchRepo();
      t.after(repo.cleanup);
      const workflow = join(repo.dir, WORKFLOW);
      const repoWorkflow = 'The repo’s own workflow\n';
      mkdirSync(join(repo.dir, 'docs', 'agents'), { recursive: true });
      writeFileSync(workflow, repoWorkflow);
      const before = snapshot(repo.dir);

      const result = runInstaller(repo.dir, { args });
      assert.equal(result.status, 1, result.stdout || result.stderr);
      assert.ok(result.stderr.includes(WORKFLOW), result.stderr);
      assert.match(result.stderr, /nothing was written/i);
      assert.match(result.stderr, /move or rename.*same command again/i);
      assert.deepEqual(snapshot(repo.dir), before);

      if (args.length === 0) {
        renameSync(workflow, join(repo.dir, 'docs', 'agents', 'repo-workflow.md'));
        const install = runInstaller(repo.dir);
        assert.equal(install.status, 0, install.stderr);
        const unchanged = runInstaller(repo.dir);
        assert.equal(unchanged.status, 0, unchanged.stderr);
        assert.ok(unchanged.stdout.includes(`skip ${WORKFLOW} (unchanged)`));

        const edited = readFileSync(workflow, 'utf8') + '\nRepo-specific instructions\n';
        writeFileSync(workflow, edited);
        const rerun = runInstaller(repo.dir);
        assert.equal(rerun.status, 0, rerun.stderr);
        assert.ok(rerun.stdout.includes(`skip ${WORKFLOW} (edited)`));
        assert.equal(readFileSync(workflow, 'utf8'), edited);
      }
    });
  }
});

// Before 2.1.295 Claude Code ignores `onFailure`, so a guard that times out lets the call through.
describe('a Claude Code that does not block when the guard fails (v1 354)', () => {
  // Runs the installer with a `claude` of the given shell lines on PATH; null takes it away.
  function install(t, dir, lines) {
    const bin = createFakeBin(undefined, { harnesses: ['claude', 'codex'] }); // one harness has to be there
    t.after(bin.cleanup);
    const claude = join(bin.binDir, 'claude');
    rmSync(claude);
    if (lines !== null) writeFileSync(claude, `#!/bin/sh\n${lines}\n`, { mode: 0o755 });
    const result = runInstaller(dir, { args: ['--skip-skills'], env: { PATH: bin.binDir } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.split('\n').filter((line) => line.startsWith('Not in force: ') && line.includes('guard'));
  }
  const scratch = (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    return repo.dir;
  };

  it('names an older version, on a first run and on a rerun', (t) => {
    const dir = scratch(t);
    for (const version of ['2.1.294', '2.0.999', '1.9.400']) {
      const lines = install(t, dir, `echo '${version} (Claude Code)'`);
      assert.equal(lines.length, 1, version);
      assert.ok(lines[0].includes(`Claude Code ${version} is older than 2.1.295`), lines[0]);
      assert.match(lines[0], /lets the call through.*update Claude Code/);
    }
  });

  it('says so when the version cannot be read', (t) => {
    const dir = scratch(t);
    install(t, dir, "echo '2.1.295 (Claude Code)'");
    for (const lines of ['exit 0', "echo 'no version'", "echo '2.1.400 (Claude Code)'; exit 1", null]) {
      const said = install(t, dir, lines);
      assert.equal(said.length, 1, String(lines));
      assert.match(said[0], /version of Claude Code could not be read.*2\.1\.295.*lets the call through/);
    }
  });

  it('says nothing from 2.1.295 on, and nothing where the guard is not installed', (t) => {
    const dir = scratch(t);
    for (const version of ['2.1.295', '2.1.1000', '2.2.0', '3.0.0']) {
      assert.deepEqual(install(t, dir, `echo '${version} (Claude Code)'`), [], version);
    }
    writeFileSync(join(dir, '.claude/settings.json'), '{"hooks": {"PreToolUse": null}}');
    assert.deepEqual(install(t, dir, "echo '2.1.294 (Claude Code)'"), []);
  });
});

// v1 414: install.sh adds private/ to .gitignore so default handoffs stay out of Git.
describe('ignoring private/ on install (v1 414)', () => {
  const HANDOFF = 'private/handoffs/2026-12-27-note.md';
  const scratch = (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    return repo.dir;
  };
  const writeHandoff = (dir, rel = HANDOFF) => {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, 'handoff\n');
  };
  const checkIgnore = (dir, rel) => spawnSync(
    'git',
    ['-C', dir, '-c', 'core.excludesFile=/dev/null', 'check-ignore', '-v', '--', rel],
    { encoding: 'utf8' },
  );
  const assertIgnoredByGitignore = (dir, rel = HANDOFF) => {
    const res = checkIgnore(dir, rel);
    assert.equal(res.status, 0, `${rel} should be ignored (stderr: ${res.stderr})`);
    assert.match(res.stdout, /^\.gitignore:\d+:/, res.stdout);
    const status = execFileSync('git', ['-C', dir, '-c', 'core.excludesFile=/dev/null', 'status', '--porcelain', '-uall'], { encoding: 'utf8' });
    assert.ok(!status.split('\n').some((line) => line.includes('private/')), status);
  };
  const listSection = (stdout, prefix) => {
    const lines = stdout.split('\n');
    const start = lines.findIndex((line) => line.startsWith(prefix));
    assert.ok(start >= 0, stdout);
    const end = lines.indexOf('', start);
    return lines.slice(start + 1, end === -1 ? lines.length : end).map((line) => line.trim());
  };
  const wouldWriteList = (stdout) => listSection(stdout, 'Would write (');
  const writtenList = (stdout) => listSection(stdout, 'Files and skill folders written (');
  const countMatches = (items, value) => items.filter((item) => item === value).length;
  const makeTmpDir = (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-gi-tmp-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  };

  it('fresh install ignores private/ handoffs, and a second install adds no second line', (t) => {
    const dir = scratch(t);
    writeHandoff(dir);

    const first = runInstaller(dir);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /^merge \.gitignore$/m);
    assert.match(first.stdout, /^ {2}\.gitignore$/m);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'private/\n');
    assertIgnoredByGitignore(dir);

    const second = runInstaller(dir);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /^Nothing changed\.$/m);
    assert.doesNotMatch(second.stdout, /^merge \.gitignore$/m);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'private/\n');
    assertIgnoredByGitignore(dir);
  });

  it('preserves existing user .gitignore lines with or without a trailing newline', (t) => {
    for (const [label, initial, expected] of [
      ['with trailing newline', '# mine\ndist/\n*.log\n', '# mine\ndist/\n*.log\nprivate/\n'],
      ['without trailing newline', '# mine\ndist/', '# mine\ndist/\nprivate/\n'],
    ]) {
      const dir = scratch(t);
      writeFileSync(join(dir, '.gitignore'), initial);
      writeHandoff(dir);
      mkdirSync(join(dir, 'dist'), { recursive: true });
      writeFileSync(join(dir, 'dist/app.js'), 'built\n');

      const res = runInstaller(dir);
      assert.equal(res.status, 0, `${label}: ${res.stderr}`);
      assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), expected, label);
      assertIgnoredByGitignore(dir);
      assert.equal(checkIgnore(dir, 'dist/app.js').status, 0, label);

      const again = runInstaller(dir);
      assert.equal(again.status, 0, `${label}: ${again.stderr}`);
      assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), expected, `${label} rerun`);
    }
  });

  it('preserves CRLF line endings when appending private/', (t) => {
    const dir = scratch(t);
    const initial = '# mine\r\ndist/\r\n';
    writeFileSync(join(dir, '.gitignore'), initial);
    writeHandoff(dir);

    const res = runInstaller(dir);
    assert.equal(res.status, 0, res.stderr);
    const after = readFileSync(join(dir, '.gitignore'), 'utf8');
    assert.equal(after, `${initial}private/\r\n`);
    assert.doesNotMatch(after, /[^\r]\n/);
    assertIgnoredByGitignore(dir);
  });

  it('adds private/ when existing rules do not ignore root private/', (t) => {
    for (const [label, initial] of [
      ['negation', 'private/\n!private/\n'],
      ['subdirectory only', 'docs/private/\n'],
      ['handoffs only', 'private/handoffs/\n'],
      ['commented out', '# private/\n'],
    ]) {
      const dir = scratch(t);
      writeFileSync(join(dir, '.gitignore'), initial);
      writeHandoff(dir, 'private/note.md');
      writeHandoff(dir, HANDOFF);

      const res = runInstaller(dir);
      assert.equal(res.status, 0, `${label}: ${res.stderr}`);
      assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), `${initial}private/\n`, label);
      assertIgnoredByGitignore(dir, 'private/note.md');
      assertIgnoredByGitignore(dir, HANDOFF);
    }
  });

  it('adds private/ to .gitignore even when only global excludes or .git/info/exclude ignore it', (t) => {
    const globalDir = scratch(t);
    const globalIgnore = join(globalDir, 'global-ignore');
    writeFileSync(globalIgnore, 'private/\n');

    const withGlobal = scratch(t);
    execFileSync('git', ['-C', withGlobal, 'config', '--local', 'core.excludesFile', globalIgnore]);
    writeHandoff(withGlobal);
    const r1 = runInstaller(withGlobal);
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(readFileSync(join(withGlobal, '.gitignore'), 'utf8'), 'private/\n');
    assertIgnoredByGitignore(withGlobal);

    const withExclude = scratch(t);
    writeFileSync(join(withExclude, '.git/info/exclude'), 'private/\n');
    writeHandoff(withExclude);
    const r2 = runInstaller(withExclude);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(readFileSync(join(withExclude, '.gitignore'), 'utf8'), 'private/\n');
    assert.equal(readFileSync(join(withExclude, '.git/info/exclude'), 'utf8'), 'private/\n');
    assertIgnoredByGitignore(withExclude);
  });

  it('preserves non-UTF-8 bytes in an existing .gitignore', (t) => {
    const dir = scratch(t);
    const raw = Buffer.from('# caf\xe9\ndist/\n', 'latin1');
    writeFileSync(join(dir, '.gitignore'), raw);
    writeHandoff(dir);

    const res = runInstaller(dir);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(
      readFileSync(join(dir, '.gitignore')),
      Buffer.concat([raw, Buffer.from('private/\n', 'ascii')]),
    );
    assertIgnoredByGitignore(dir);
  });

  it('dry run prints merge .gitignore and lists .gitignore under Would write without writing it', (t) => {
    const dir = scratch(t);
    const dry = runInstaller(dir, { args: ['--dry-run'] });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /^merge \.gitignore$/m);
    assert.ok(wouldWriteList(dry.stdout).includes('.gitignore'), dry.stdout);
    assert.equal(existsSync(join(dir, '.gitignore')), false);
  });

  it('guard: leaves .gitignore untouched when root private/ is already ignored', (t) => {
    for (const initial of ['private/\n', '/private/\n', 'private\n', 'private/\r\n']) {
      const dir = scratch(t);
      writeFileSync(join(dir, '.gitignore'), initial);
      writeHandoff(dir);

      const dry = runInstaller(dir, { args: ['--dry-run'] });
      assert.equal(dry.status, 0, dry.stderr);
      assert.doesNotMatch(dry.stdout, /^merge \.gitignore$/m);
      assert.ok(!wouldWriteList(dry.stdout).includes('.gitignore'), dry.stdout);

      const res = runInstaller(dir);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), initial);
      assert.doesNotMatch(res.stdout, /^merge \.gitignore$/m);
      assertIgnoredByGitignore(dir);
    }
  });

  const ADVICE = /Before saving a handoff, make sure the repo's \.gitignore is a regular file and add private\/ on its own line if missing\./;

  // Save from the checkout at the kit copy step, after planning. Run the
  // editor once so a retry must work with the files the first run left.
  function duringCopy(t, scriptBody) {
    const bin = createFakeBin();
    t.after(bin.cleanup);
    const node = join(bin.binDir, 'node');
    const real = realpathSync(node);
    rmSync(node);
    writeFileSync(node, `#!/bin/sh
if [ "$1" = --input-type=commonjs ] && [ "$3" = install ] && [ ! -e "${bin.binDir}/saved" ]; then
  : > "${bin.binDir}/saved"
  cd "$5" || exit 90
  ${scriptBody}
fi
exec "${real}" "$@"
`, { mode: 0o755 });
    return bin;
  }

  it('appends private/ after a concurrent overwrite of .gitignore', (t) => {
    const dir = scratch(t);
    writeFileSync(join(dir, '.gitignore'), 'private/\n');
    writeHandoff(dir);
    const bin = duringCopy(t, `printf '.agents/\\n.claude/\\n' > .gitignore`);
    const res = runInstaller(dir, { env: { PATH: bin.binDir } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), '.agents/\n.claude/\nprivate/\n');
    assert.equal(countMatches(res.stdout.split('\n'), 'merge .gitignore'), 1, res.stdout);
    assert.equal(countMatches(writtenList(res.stdout), '.gitignore'), 1, res.stdout);
    assertIgnoredByGitignore(dir);
  });

  it('refuses a .gitignore symlink pointing outside the repo without writing anything', (t) => {
    const away = mkdtempSync(join(tmpdir(), 'nakama-gi-away-'));
    t.after(() => rmSync(away, { recursive: true, force: true }));
    const target = join(away, 'outside-ignore');
    writeFileSync(target, 'dist/\n');

    const dir = scratch(t);
    symlinkSync(target, join(dir, '.gitignore'));
    const before = snapshot(dir);

    const res = runInstaller(dir);
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /\.gitignore \(a link out of the repo/);
    assert.match(res.stderr, /nothing was written/i);
    assert.equal(readFileSync(target, 'utf8'), 'dist/\n');
    assert.deepEqual(readdirSync(dir).sort(), ['.git', '.gitignore']);
    assert.ok(before.length > 0);
  });

  it('does not print Done when a read-only .gitignore cannot be updated', (t) => {
    const dir = scratch(t);
    const gi = join(dir, '.gitignore');
    writeFileSync(gi, 'dist/\n');
    chmodSync(gi, 0o444);

    try {
      const res = runInstaller(dir);
      assert.notEqual(res.status, 0, res.stdout);
      assert.doesNotMatch(res.stdout, /Done\. The kit is installed\./);
      assert.equal(readFileSync(gi, 'utf8'), 'dist/\n');
    } finally {
      chmodSync(gi, 0o644);
    }
  });

  const terminalDryRun = (dir, binDir) => {
    const command = ['/bin/bash', INSTALLER_PATH, '--builder', 'claude-code:sonnet', '--reviewer', 'claude-code:opus', '--dry-run'];
    const args = process.platform === 'darwin'
      ? ['-q', '/dev/null', ...command]
      : ['-qec', 'exec /bin/bash "$INSTALLER" ' + command.slice(2).join(' '), '/dev/null'];
    const done = join(binDir, `script-done-${process.hrtime.bigint()}`);
    const result = spawnSync('/bin/sh', ['-c', `{ printf '\\n'; n=0; while [ ! -e "$DONE" ] && [ $n -lt 300 ]; do /bin/sleep 0.05; n=$((n+1)); done;
  if [ ! -e "$DONE" ]; then kill -9 "$(/bin/cat "$DONE.pid")" 2>/dev/null; while [ ! -e "$DONE" ]; do /bin/sleep 0.05; done; fi; } |
  { exec 3<&0; /usr/bin/script "$@" <&3 & p=$!; echo $p > "$DONE.pid"; wait $p; s=$?; : > "$DONE"; exit $s; }`, 'sh', ...args], {
      cwd: dir, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, PATH: binDir, SHELL: '/bin/sh', INSTALLER: INSTALLER_PATH, DONE: done },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout.replace(/\r/g, '');
  };

  it('adds private/ when .gitignore only has private/check, private/*, or private/* with negation', (t) => {
    for (const [label, initial] of [
      ['private/check only', 'private/check\n'],
      ['private/* only', 'private/*\n'],
      ['private/* with handoffs negation', 'private/*\n!private/handoffs/\n'],
    ]) {
      const dir = scratch(t);
      writeFileSync(join(dir, '.gitignore'), initial);
      writeHandoff(dir, 'private/handoffs/one.md');

      const first = runInstaller(dir);
      assert.equal(first.status, 0, `${label}: ${first.stderr}`);
      const expected = `${initial}private/\n`;
      assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), expected, label);
      assertIgnoredByGitignore(dir, 'private/handoffs/one.md');

      const second = runInstaller(dir);
      assert.equal(second.status, 0, `${label} rerun: ${second.stderr}`);
      assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), expected, `${label} rerun`);
      assert.match(second.stdout, /^Nothing changed\.$/m, label);
      assertIgnoredByGitignore(dir, 'private/handoffs/one.md');
    }
  });

  it('guard: leaves .gitignore untouched when private/ directory rule precedes !private/handoffs/', (t) => {
    const dir = scratch(t);
    const initial = 'private/\n!private/handoffs/\n';
    writeFileSync(join(dir, '.gitignore'), initial);
    writeHandoff(dir, 'private/handoffs/one.md');

    const dry = runInstaller(dir, { args: ['--dry-run'] });
    assert.equal(dry.status, 0, dry.stderr);
    assert.doesNotMatch(dry.stdout, /^merge \.gitignore$/m);
    assert.ok(!wouldWriteList(dry.stdout).includes('.gitignore'), dry.stdout);

    const res = runInstaller(dir);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), initial);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');
  });

  it('keeps a concurrent edit without final LF when private/ is already ignored', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    writeFileSync(join(dir, '.gitignore'), 'dist/\nprivate/\n');
    writeHandoff(dir, 'private/handoffs/one.md');
    const bin = duringCopy(t, `printf 'mine/' >> .gitignore`);

    const res = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'dist/\nprivate/\nmine/');
    assert.equal(countMatches(res.stdout.split('\n'), 'merge .gitignore'), 0, res.stdout);
    assert.equal(countMatches(writtenList(res.stdout), '.gitignore'), 0, res.stdout);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');
  });

  it('keeps a concurrent edit without final LF and appends private/ with a separator when needed', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    writeFileSync(join(dir, '.gitignore'), 'dist/\n');
    writeHandoff(dir, 'private/handoffs/one.md');
    const bin = duringCopy(t, `printf 'mine/' >> .gitignore`);

    const res = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'dist/\nmine/\nprivate/\n');
    assert.equal(countMatches(res.stdout.split('\n'), 'merge .gitignore'), 1, res.stdout);
    assert.equal(countMatches(writtenList(res.stdout), '.gitignore'), 1, res.stdout);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');

    const retry = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'dist/\nmine/\nprivate/\n');
    assert.equal(countMatches(retry.stdout.split('\n'), 'merge .gitignore'), 0, retry.stdout);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');
  });

  it('appends private/ when a concurrent edit removes private/ despite preflight protection', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    writeFileSync(join(dir, '.gitignore'), 'dist/\nprivate/\n');
    writeHandoff(dir, 'private/handoffs/one.md');
    const bin = duringCopy(t, `printf 'dist/\\nmine' > .gitignore`);

    const res = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'dist/\nmine\nprivate/\n');
    assert.equal(countMatches(res.stdout.split('\n'), 'merge .gitignore'), 1, res.stdout);
    assert.equal(countMatches(writtenList(res.stdout), '.gitignore'), 1, res.stdout);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');
  });

  it('preserves CRLF and non-UTF-8 bytes from a concurrent edit without final LF when appending private/', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    writeFileSync(join(dir, '.gitignore'), Buffer.from('dist/\r\n', 'ascii'));
    writeHandoff(dir, 'private/handoffs/one.md');
    const bin = duringCopy(t, `node -e "require('node:fs').appendFileSync('.gitignore', Buffer.from('# caf\\\\xe9', 'latin1'))"`);

    const res = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(
      readFileSync(join(dir, '.gitignore')),
      Buffer.concat([Buffer.from('dist/\r\n# caf\xe9', 'latin1'), Buffer.from('\r\nprivate/\r\n', 'ascii')]),
    );
    assert.equal(countMatches(res.stdout.split('\n'), 'merge .gitignore'), 1, res.stdout);
    assert.equal(countMatches(writtenList(res.stdout), '.gitignore'), 1, res.stdout);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');
  });

  it('keeps the retry summary, appends private/, and keeps no recovery copy on kit copy failure', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    const initial = 'dist/\nprivate/\n';
    writeFileSync(join(dir, '.gitignore'), initial);
    writeHandoff(dir, 'private/handoffs/one.md');
    const bin = duringCopy(t, `printf '.agents/\\n.claude/\\n' > .gitignore
  exit 19`);
    const failed = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.equal(failed.status, 1, failed.stderr || failed.stdout);
    assert.doesNotMatch(failed.stdout, /Done\. The kit is installed\./);
    assert.match(failed.stderr, /The install is not finished\. The kit files are installed\./);
    assert.match(failed.stderr, /Run the same command again to finish, or add --skip-skills to leave the skills out\./);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), '.agents/\n.claude/\nprivate/\n');
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');
    assert.doesNotMatch(failed.stderr, /Recovery copy of original \.gitignore kept at:/);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);

    const retry = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), '.agents/\n.claude/\nprivate/\n');
    assert.doesNotMatch(retry.stderr, /Recovery copy of original \.gitignore kept at:/);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');

    // Removing protection just after the last pre-append check must
    // stop the closing, name the incomplete install and give handoff advice.
    const blockedDir = scratch(t);
    const insideTmp = join(blockedDir, 'tmp');
    mkdirSync(insideTmp);
    writeFileSync(join(blockedDir, '.gitignore'), 'dist/\nprivate/\n');
    const guardBin = duringCopy(t, 'exit 1');
    const git = join(guardBin.binDir, 'git');
    const realGit = realpathSync(git);
    rmSync(git);
    writeFileSync(git, `#!/bin/sh
if [ "$5" = check-ignore ] && [ -e "${guardBin.binDir}/saved" ] && [ "$2" = "${blockedDir}" ]; then
  "${realGit}" "$@" || exit $?
  printf 'dist/\\n' > "$2/.gitignore"
  exit 0
fi
exec "${realGit}" "$@"
`, { mode: 0o755 });
    const blocked = runInstaller(blockedDir, { env: { PATH: guardBin.binDir, TMPDIR: insideTmp } });
    assert.equal(blocked.status, 1, blocked.stdout);
    assert.doesNotMatch(blocked.stdout, /Done\. The kit is installed/);
    assert.match(blocked.stderr, /Run the same command again to finish/);
    assert.match(blocked.stderr, ADVICE);
    assert.deepEqual(readdirSync(insideTmp), []);
    assert.equal(readFileSync(join(blockedDir, '.gitignore'), 'utf8'), 'dist/\n');
    assert.equal(countMatches(blocked.stdout.split('\n'), 'merge .gitignore'), 0, blocked.stdout);
    assert.doesNotMatch(blocked.stderr, /Recovery copy of original \.gitignore kept at:/);

    const protectedBlockedDir = scratch(t);
    const protectedInsideTmp = join(protectedBlockedDir, 'tmp');
    mkdirSync(protectedInsideTmp);
    writeFileSync(join(protectedBlockedDir, '.gitignore'), 'dist/\nprivate/\n');
    rmSync(join(guardBin.binDir, 'saved'));
    const protectedBlocked = runInstaller(protectedBlockedDir, { env: { PATH: guardBin.binDir, TMPDIR: protectedInsideTmp } });
    assert.equal(protectedBlocked.status, 1, protectedBlocked.stdout);
    assert.deepEqual(readdirSync(protectedInsideTmp), []);
    assert.equal(readFileSync(join(protectedBlockedDir, '.gitignore'), 'utf8'), 'dist/\nprivate/\n');
    assert.equal(countMatches(protectedBlocked.stdout.split('\n'), 'merge .gitignore'), 0, protectedBlocked.stdout);
    assert.equal(countMatches(writtenList(protectedBlocked.stdout), '.gitignore'), 0, protectedBlocked.stdout);
  });

  it('guard: leaves an already-protected .gitignore with no trailing newline untouched during kit installation', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    const initial = 'dist/\nprivate/';
    writeFileSync(join(dir, '.gitignore'), initial);
    writeHandoff(dir, 'private/handoffs/one.md');
    const bin = duringCopy(t, ':');

    const res = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), initial);
    assert.equal(countMatches(res.stdout.split('\n'), 'merge .gitignore'), 0, res.stdout);
    assert.equal(countMatches(writtenList(res.stdout), '.gitignore'), 0, res.stdout);
    assert.doesNotMatch(res.stderr, /Recovery copy of original \.gitignore kept at:/);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');
  });

  it('omits an already-protected .gitignore from previews and skips reporting when the user adds private/', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    writeFileSync(join(dir, '.gitignore'), 'dist/\nprivate/\n');
    writeHandoff(dir, 'private/handoffs/one.md');
    const appendBin = duringCopy(t, `printf '.agents/\\n.claude/\\n' >> .gitignore`);

    const flagged = runInstaller(dir, { args: ['--dry-run'], env: { PATH: appendBin.binDir, TMPDIR: tmp } });
    assert.equal(flagged.status, 0, flagged.stderr);
    assert.equal(countMatches(flagged.stdout.split('\n'), 'merge .gitignore'), 0, flagged.stdout);
    assert.equal(countMatches(wouldWriteList(flagged.stdout), '.gitignore'), 0, flagged.stdout);

    const ttyOut = terminalDryRun(dir, appendBin.binDir);
    assert.equal(countMatches(ttyOut.split('\n'), 'merge .gitignore'), 0, ttyOut);
    assert.equal(countMatches(wouldWriteList(ttyOut), '.gitignore'), 0, ttyOut);

    const real = runInstaller(dir, { env: { PATH: appendBin.binDir, TMPDIR: tmp } });
    assert.equal(real.status, 0, real.stderr);
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'dist/\nprivate/\n.agents/\n.claude/\n');
    assert.equal(countMatches(real.stdout.split('\n'), 'merge .gitignore'), 0, real.stdout);
    assert.equal(countMatches(writtenList(real.stdout), '.gitignore'), 0, real.stdout);
    assert.doesNotMatch(real.stderr, /Recovery copy of original \.gitignore kept at:/);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
    assertIgnoredByGitignore(dir, 'private/handoffs/one.md');

    const absentDir = scratch(t);
    const createBin = duringCopy(t, `printf 'private/\\n' > .gitignore`);
    const previewAbsent = runInstaller(absentDir, { args: ['--dry-run'], env: { PATH: createBin.binDir, TMPDIR: tmp } });
    assert.equal(previewAbsent.status, 0, previewAbsent.stderr);
    assert.equal(countMatches(previewAbsent.stdout.split('\n'), 'merge .gitignore'), 1, previewAbsent.stdout);
    assert.equal(countMatches(wouldWriteList(previewAbsent.stdout), '.gitignore'), 1, previewAbsent.stdout);

    const created = runInstaller(absentDir, { env: { PATH: createBin.binDir, TMPDIR: tmp } });
    assert.equal(created.status, 0, created.stderr);
    assert.equal(readFileSync(join(absentDir, '.gitignore'), 'utf8'), 'private/\n');
    assert.equal(countMatches(created.stdout.split('\n'), 'merge .gitignore'), 0, created.stdout);
    assert.equal(countMatches(writtenList(created.stdout), '.gitignore'), 0, created.stdout);
    assert.doesNotMatch(created.stderr, /Recovery copy of original \.gitignore kept at:/);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
  });

  it('guard: non-TTY dry run without --install-matt-skills omits an already-protected .gitignore', (t) => {
    const dir = scratch(t);
    writeFileSync(join(dir, '.gitignore'), 'dist/\nprivate/\n');
    const bin = createFakeBin(['git', 'node', 'herdr']);
    t.after(bin.cleanup);

    const dry = runInstaller(dir, { args: ['--dry-run'], env: { PATH: bin.binDir } });
    assert.equal(dry.status, 0, dry.stderr);
    assert.doesNotMatch(dry.stdout, /^merge \.gitignore$/m);
    assert.ok(!wouldWriteList(dry.stdout).includes('.gitignore'), dry.stdout);
  });

  it('refuses an in-repo .gitignore symlink before writing anything', (t) => {
    const dir = scratch(t);
    const target = join(dir, 'keep.txt');
    writeFileSync(target, 'dist/\n');
    symlinkSync('keep.txt', join(dir, '.gitignore'));

    const res = runInstaller(dir);
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /\.gitignore \(a symbolic link/);
    assert.match(res.stderr, /nothing was written/i);
    assert.equal(readFileSync(target, 'utf8'), 'dist/\n');
    assert.deepEqual(readdirSync(dir).sort(), ['.git', '.gitignore', 'keep.txt']);
  });

  it('guard: refuses an in-repo .gitignore symlink in preflight even when its target contains private/', (t) => {
    const dir = scratch(t);
    const target = join(dir, 'keep.txt');
    writeFileSync(target, 'private/\n');
    symlinkSync('keep.txt', join(dir, '.gitignore'));

    const res = runInstaller(dir);
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /\.gitignore \(a symbolic link/);
    assert.match(res.stderr, /nothing was written/i);
    assert.equal(readFileSync(target, 'utf8'), 'private/\n');
    assert.deepEqual(readdirSync(dir).sort(), ['.git', '.gitignore', 'keep.txt']);
  });

  it('refuses a .gitignore symlink created during the copy with advice and no recovery copy', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    const target = join(dir, 'keep.txt');
    const initial = 'dist/\nprivate/\n';
    writeFileSync(target, 'dist/\n');
    writeFileSync(join(dir, '.gitignore'), initial);
    const bin = duringCopy(t, `rm -f .gitignore\nnode -e "require('node:fs').symlinkSync('keep.txt', '.gitignore')"`);

    const res = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.notEqual(res.status, 0, res.stdout);
    assert.doesNotMatch(res.stdout, /Done\. The kit is installed\./);
    assert.match(res.stderr, /\.gitignore.*symbolic link/i);
    assert.match(res.stderr, ADVICE);
    assert.equal(readFileSync(target, 'utf8'), 'dist/\n');
    assert.doesNotMatch(res.stderr, /Recovery copy of original \.gitignore kept at:/);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
  });

  it('refuses a .gitignore directory created during the copy with advice', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    writeFileSync(join(dir, '.gitignore'), 'dist/\nprivate/\n');
    const bin = duringCopy(t, `rm -f .gitignore\nmkdir .gitignore`);

    const res = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.notEqual(res.status, 0, res.stdout);
    assert.doesNotMatch(res.stdout, /Done\. The kit is installed\./);
    assert.match(res.stderr, /\.gitignore is not a regular file/i);
    assert.match(res.stderr, ADVICE);
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('herdr-nakama-gi-')), []);
  });

  it('fails loudly with advice when Git check-ignore errors after skills', (t) => {
    const dir = scratch(t);
    const tmp = makeTmpDir(t);
    writeFileSync(join(dir, '.gitignore'), 'dist/\nprivate/\n');
    const failFlag = join(dir, '..', `git-fail-${process.hrtime.bigint()}`);
    t.after(() => rmSync(failFlag, { force: true }));
    const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const bin = duringCopy(t, `: > "${failFlag}"`);
    rmSync(join(bin.binDir, 'git'));
    writeFileSync(join(bin.binDir, 'git'), `#!/bin/sh
if [ -e "${failFlag}" ]; then
  for a in "$@"; do
    if [ "$a" = "check-ignore" ]; then
      printf 'fatal: simulated check-ignore failure\\n' >&2
      exit 128
    fi
  done
fi
exec "${realGit}" "$@"
`, { mode: 0o755 });

    const res = runInstaller(dir, { env: { PATH: bin.binDir, TMPDIR: tmp } });
    assert.notEqual(res.status, 0, res.stdout);
    assert.doesNotMatch(res.stdout, /Done\. The kit is installed\./);
    assert.match(res.stderr, /cannot tell whether Git ignores private\//);
    assert.match(res.stderr, ADVICE);
  });
});
