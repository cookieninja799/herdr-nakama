import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// Onboarding 12: warn about a dirty tree before writing and list the changes.
function snapshotRepo(rootDir, rel = '', out = {}) {
  const full = rel ? join(rootDir, rel) : rootDir;
  for (const name of readdirSync(full).sort()) {
    if (!rel && name === '.git') continue;
    const childRel = rel ? `${rel}/${name}` : name;
    if (statSync(join(rootDir, childRel)).isDirectory()) {
      snapshotRepo(rootDir, childRel, out);
    } else {
      out[childRel] = readFileSync(join(rootDir, childRel), 'utf8');
    }
  }
  return out;
}

const NOTICE = /commit or branch/i;
const HEADING = /^(Files and skill folders written|Would write) \(\d+\):$/m;

// The files named in the closing list: indented lines after its heading,
// up to the first unindented line.
function closingList(stdout) {
  const lines = stdout.split('\n');
  const start = lines.findIndex((l) => HEADING.test(l));
  assert.ok(start >= 0, `no closing list in:\n${stdout}`);
  const files = [];
  for (const line of lines.slice(start + 1)) {
    const m = line.match(/^ {2}(\S.*)$/);
    if (!m) break;
    files.push(m[1]);
  }
  return files.sort();
}

const INSTRUCTION = 'Start your harness, then ask it to run navigator-start';
const SKIP_INSTRUCTION = 'Start your harness, then ask it to read and follow docs/agents/skills/navigator-start/SKILL.md';

function lastLines(stdout) {
  return stdout.trimEnd().split('\n');
}

function recordNpx(binDir) {
  writeFileSync(join(binDir, 'npx'), `#!/bin/sh\necho called >> "${binDir}/requested"\nexit 78\n`, { mode: 0o755 });
}


function removalNames(dir, stdout) {
  assert.doesNotMatch(stdout, /See the install as one diff|Not in that diff|git diff|diff-index\.patch/);
  assert.match(stdout, /^Created a removal index for this first install: herdr-nakama-diff-index\.$/m);
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  const index = join(git('rev-parse', '--absolute-git-dir').trim(), 'herdr-nakama-diff-index');
  assert.ok(!existsSync(index + '.patch'));
  return execFileSync('git', ['-C', dir, 'diff', '--name-only', '--diff-filter=A'], {
    encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: index },
  });
}

describe('install on a baseline (onboarding 12)', () => {
  it('on a dirty tree prints the commit-or-branch notice, then still writes on a real run', () => {
    const repo = createScratchRepo();
    try {
      writeFileSync(join(repo.dir, 'notes.txt'), 'uncommitted\n');
      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.match(result.stdout, NOTICE);
      const snap = snapshotRepo(repo.dir);
      assert.ok('AGENTS.md' in snap, 'a real run writes AGENTS.md');
      assert.ok('.herdr-nakama/version' in snap, 'a real run records the version');
      // The notice comes before anything is written or listed.
      assert.ok(result.stdout.search(NOTICE) < result.stdout.search(/^create /m));
    } finally {
      repo.cleanup();
    }
  });

  it('on a dirty tree a dry run prints the notice and writes nothing', () => {
    const repo = createScratchRepo();
    try {
      writeFileSync(join(repo.dir, 'notes.txt'), 'uncommitted\n');
      const before = snapshotRepo(repo.dir);
      const result = runInstaller(repo.dir, { args: ['--dry-run'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.match(result.stdout, NOTICE);
      assert.deepEqual(snapshotRepo(repo.dir), before);
    } finally {
      repo.cleanup();
    }
  });

  it('--list names every file written, and the removal notice sits above the closing instruction (onboarding 12, v1 73)', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { args: ['--list'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      const written = Object.keys(snapshotRepo(repo.dir)).sort();
      assert.deepEqual(closingList(result.stdout), written);
      const lines = lastLines(result.stdout);
      assert.equal(lines.at(-1), SKIP_INSTRUCTION, 'the instruction is the last line');
      assert.ok(lines.findIndex(l => l.startsWith('Created a removal index')) < lines.length - 1);
      assert.deepEqual(removalNames(repo.dir, result.stdout).trim().split('\n').sort(), written);
    } finally {
      repo.cleanup();
    }
  });

  it('a real install ends with the one instruction; the skills tool outro is not last (v1 73)', () => {
    const repo = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    recordNpx(fakeBin.binDir);
    try {
      const result = runInstaller(repo.dir, { args: [], env: { PATH: fakeBin.binDir } });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.doesNotMatch(result.stdout, /Review skills before use/);
      const lines = lastLines(result.stdout);
      assert.equal(lines.at(-1), INSTRUCTION);
      // The closing block is short: a done line, the one example, the instruction; blank line before it.
      assert.equal(lines.at(-4), '', 'a blank line opens the closing block');
      assert.match(lines.at(-3), /^Done\b/);
      assert.match(lines.at(-2), /claude\s*$/);
      assert.ok(!lines.some((l) => /Review skills before use/.test(l) && lines.indexOf(l) > lines.length - 5));
      assert.ok(!/^Next step:.*navigator-start/m.test(result.stdout), 'the old buried line is gone');
    } finally {
      repo.cleanup();
      fakeBin.cleanup();
    }
  });

  it('the default file list is compact: shorter than --list for the same install, skills rolled up (v1 73)', () => {
    const compact = createScratchRepo();
    const full = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    recordNpx(fakeBin.binDir);
    try {
      const a = runInstaller(compact.dir, { env: { PATH: fakeBin.binDir } });
      const b = runInstaller(full.dir, { args: ['--list'], env: { PATH: fakeBin.binDir } });
      assert.equal(a.status, 0, `stderr: ${a.stderr}`);
      assert.ok(a.stdout.split('\n').length < b.stdout.split('\n').length, 'the default output is shorter');
      assert.ok(closingList(a.stdout).length < closingList(b.stdout).length);
      assert.ok(!closingList(a.stdout).some((f) => /^\.(agents|claude)\/skills\/[^/]+$/.test(f)), 'no per-skill lines');
      assert.match(a.stdout, /skill folders/);
      assert.match(removalNames(compact.dir, a.stdout), /AGENTS\.md/);
    } finally {
      compact.cleanup();
      full.cleanup();
      fakeBin.cleanup();
    }
  });

  it('a second run ends with the same instruction (v1 73)', () => {
    const repo = createScratchRepo();
    try {
      runInstaller(repo.dir);
      const again = runInstaller(repo.dir);
      assert.equal(again.status, 0, `stderr: ${again.stderr}`);
      assert.match(again.stdout, /Nothing changed/);
      assert.equal(lastLines(again.stdout).at(-1), SKIP_INSTRUCTION);
    } finally {
      repo.cleanup();
    }
  });

  it('a dry run ends with its own line, not the instruction, and writes nothing (v1 73)', () => {
    const repo = createScratchRepo();
    try {
      const before = snapshotRepo(repo.dir);
      const result = runInstaller(repo.dir, { args: ['--dry-run'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.deepEqual(snapshotRepo(repo.dir), before);
      assert.doesNotMatch(result.stdout, /^Start your harness/m);
      assert.match(lastLines(result.stdout).at(-1), /^Dry run: nothing was written\. Run again without --dry-run/);
    } finally {
      repo.cleanup();
    }
  });

  it('the removal index names every freshly installed file', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      // A plain diff is empty after a fresh install: the new files are untracked.
      assert.equal(execFileSync('git', ['-C', repo.dir, 'diff'], { encoding: 'utf8' }), '');
      const shown = removalNames(repo.dir, result.stdout);
      const files = closingList(result.stdout);
      assert.ok(files.length > 0);
      assert.deepEqual(shown.trim().split('\n').sort(), files);
    } finally {
      repo.cleanup();
    }
  });

  it('the removal index leaves the index, git stash and git commit -am as they were, and shows no other untracked file (v1 311)', () => {
    const repo = createScratchRepo();
    const git = (...args) => execFileSync('git', ['-C', repo.dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' });
    try {
      writeFileSync(join(repo.dir, 'tracked.txt'), 'one\n');
      git('add', 'tracked.txt');
      git('commit', '-qm', 'base');
      mkdirSync(join(repo.dir, 'docs/agents'), { recursive: true });
      // One at the root and one in a folder the installer writes to.
      const secrets = ['secret.txt', 'docs/agents/secret.txt'];
      for (const file of secrets) writeFileSync(join(repo.dir, file), 'hunter2\n');
      writeFileSync(join(repo.dir, 'staged.txt'), 'staged\n');
      git('add', 'staged.txt');
      const index = join(repo.dir, '.git/index');
      const before = readFileSync(index);

      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      const shown = removalNames(repo.dir, result.stdout);
      assert.match(shown, /AGENTS\.md/);
      assert.doesNotMatch(shown, /hunter2|secret\.txt/, 'an untracked file of the user is not shown');
      assert.deepEqual(readFileSync(index), before, 'the index is byte for byte the same');

      writeFileSync(join(repo.dir, 'tracked.txt'), 'two\n');
      git('stash');
      git('stash', 'pop', '--index');
      git('commit', '-qam', 'mine');
      assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort(), ['staged.txt', 'tracked.txt']);
      for (const file of secrets) assert.equal(readFileSync(join(repo.dir, file), 'utf8'), 'hunter2\n');
    } finally {
      repo.cleanup();
    }
  });

  it('the removal index works in a repo with no index and in a linked worktree (v1 311)', () => {
    const repo = createScratchRepo();
    const tree = `${repo.dir}-tree with space`;
    try {
      const run = (dir) => {
        const result = runInstaller(dir);
        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        return removalNames(dir, result.stdout);
      };
      const empty = join(repo.dir, 'empty repo');
      execFileSync('git', ['init', '-q', empty]);
      assert.match(run(empty), /AGENTS\.md/);
      assert.equal(existsSync(join(empty, '.git/index')), false, 'no index is made');

      execFileSync('git', ['-C', repo.dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base']);
      execFileSync('git', ['-C', repo.dir, 'worktree', 'add', '-q', '--detach', tree]);
      assert.match(run(tree), /AGENTS\.md/);
      assert.equal(execFileSync('git', ['-C', tree, 'ls-files'], { encoding: 'utf8' }), '');
    } finally {
      rmSync(tree, { recursive: true, force: true });
      repo.cleanup();
    }
  });

  it('the removal index shows no untracked file the installer merged into, and the closing names them (v1 311)', () => {
    const repo = createScratchRepo();
    try {
      mkdirSync(join(repo.dir, '.claude'));
      writeFileSync(join(repo.dir, '.claude/settings.json'), '{"env":{"API_KEY":"hunter2"}}\n');
      writeFileSync(join(repo.dir, 'AGENTS.md'), '# Mine\n\nThe password is hunter2\n');
      writeFileSync(join(repo.dir, 'notes.txt'), 'hunter2\n');
      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      for (const file of ['.claude/settings.json', 'AGENTS.md']) {
        assert.ok(closingList(result.stdout).includes(file), `the installer merged into ${file}`);
        assert.match(readFileSync(join(repo.dir, file), 'utf8'), /hunter2/);
      }
      const shown = removalNames(repo.dir, result.stdout);
      assert.doesNotMatch(shown, /hunter2/);
      assert.match(shown, /\.herdr-nakama\/version/, 'the new files are still shown');
      assert.doesNotMatch(shown, /^(?:\.claude\/settings\.json|AGENTS\.md)$/m);
      assert.doesNotMatch(result.stdout, /hunter2|Not in that diff/);
    } finally {
      repo.cleanup();
    }
  });

  it('the removal index works for a relative target with CDPATH set (v1 311)', () => {
    const repo = createScratchRepo();
    const cwd = process.cwd();
    try {
      process.chdir(join(repo.dir, '..'));
      const result = runInstaller(basename(repo.dir), { env: { CDPATH: join(repo.dir, '..') } });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      const shown = removalNames(repo.dir, result.stdout);
      assert.match(shown, /AGENTS\.md/);
    } finally {
      process.chdir(cwd);
      repo.cleanup();
    }
  });

  it('when the copy of the index cannot be made, the closing says so and prints no command (v1 311)', () => {
    const repo = createScratchRepo();
    try {
      mkdirSync(join(repo.dir, '.git/herdr-nakama-diff-index'));
      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.doesNotMatch(result.stdout, /^See the install as one diff/m);
      assert.match(result.stdout, /^warning: .*removal index.*manually/m);
      assert.equal(lastLines(result.stdout).at(-1), SKIP_INSTRUCTION);
    } finally {
      repo.cleanup();
    }
  });

  it('a clean tree gets no notice', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.doesNotMatch(result.stdout, NOTICE);
    } finally {
      repo.cleanup();
    }
  });

  it('a dry run writes nothing and lists the same files a real install writes', () => {
    const dry = createScratchRepo();
    const real = createScratchRepo();
    try {
      const before = snapshotRepo(dry.dir);
      const dryResult = runInstaller(dry.dir, { args: ['--dry-run'] });
      assert.equal(dryResult.status, 0, `stderr: ${dryResult.stderr}`);
      assert.deepEqual(snapshotRepo(dry.dir), before);
      const realResult = runInstaller(real.dir);
      assert.equal(realResult.status, 0, `stderr: ${realResult.stderr}`);
      const dryList = closingList(dryResult.stdout);
      assert.ok(dryList.length > 0);
      assert.deepEqual(dryList, closingList(realResult.stdout));
    } finally {
      dry.cleanup();
      real.cleanup();
    }
  });

  it('with skills: the closing list names the skill files on disk, even when git ignores them', () => {
    const repo = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    recordNpx(fakeBin.binDir);
    writeFileSync(join(repo.dir, '.gitignore'), '.agents/\n.claude/\n');
    try {
      const result = runInstaller(repo.dir, { args: ['--list'], env: { PATH: fakeBin.binDir } });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      const list = closingList(result.stdout);
      const skillEntries = list.filter((f) => /^\.(agents|claude)\/skills\//.test(f));
      assert.ok(skillEntries.length > 0, `no skill files in the list:\n${list.join('\n')}`);
      assert.ok(!list.includes('skills-lock.json'), 'the lock file is not listed');
      // Every skill file on disk sits under a listed entry, and git does not show them.
      for (const dirName of ['.agents', '.claude']) {
        for (const name of readdirSync(join(repo.dir, dirName, 'skills'))) {
          assert.ok(list.includes(`${dirName}/skills/${name}`), `${dirName}/skills/${name} written but not listed`);
        }
      }
      const status = execFileSync('git', ['-C', repo.dir, 'status', '--porcelain', '-uall'], { encoding: 'utf8' });
      assert.doesNotMatch(status, /\.(agents|claude)\/skills\//, 'the skill files are git-ignored in this scenario');
      // The other written files are still listed once each.
      assert.ok(list.includes('AGENTS.md'));
      assert.equal(new Set(list).size, list.length);
    } finally {
      repo.cleanup();
      fakeBin.cleanup();
    }
  });

  it('with skills: a dry run writes nothing and lists the same files the real install lists', () => {
    const dry = createScratchRepo();
    const real = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    recordNpx(fakeBin.binDir);
    try {
      const before = snapshotRepo(dry.dir);
      const dryResult = runInstaller(dry.dir, { args: ['--dry-run', '--list'], env: { PATH: fakeBin.binDir } });
      assert.equal(dryResult.status, 0, `stderr: ${dryResult.stderr}`);
      assert.deepEqual(snapshotRepo(dry.dir), before);
      assert.ok(!existsSync(join(dry.dir, 'skills-lock.json')));
      const realResult = runInstaller(real.dir, { args: ['--list'], env: { PATH: fakeBin.binDir } });
      assert.equal(realResult.status, 0, `stderr: ${realResult.stderr}`);
      const dryList = closingList(dryResult.stdout);
      assert.ok(dryList.some((f) => f.startsWith('.agents/skills/')), 'the dry run lists skill files');
      assert.doesNotMatch(dryResult.stdout, /--install-matt-skills/);
      assert.ok(dryList.includes('.agents/skills/tdd'));
      assert.deepEqual(dryList, closingList(realResult.stdout));
    } finally {
      dry.cleanup();
      real.cleanup();
      fakeBin.cleanup();
    }
  });

  it('a re-run that changes nothing lists no files', () => {
    const repo = createScratchRepo();
    try {
      runInstaller(repo.dir);
      const again = runInstaller(repo.dir);
      assert.equal(again.status, 0, `stderr: ${again.stderr}`);
      assert.match(again.stdout, /Nothing changed/);
      assert.doesNotMatch(again.stdout, HEADING);
    } finally {
      repo.cleanup();
    }
  });
});

describe('skills outside the bundle (v1 76)', () => {
  it('reruns end with the instruction without contacting a skill source', () => {
    const repo = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    recordNpx(fakeBin.binDir);
    try {
      for (const run of ['first', 'second']) {
        const result = runInstaller(repo.dir, { args: [], env: { PATH: fakeBin.binDir } });
        assert.equal(result.status, 0, `${run} run stderr: ${result.stderr}`);
        assert.equal(lastLines(result.stdout).at(-1), INSTRUCTION, `${run} run ends with the instruction`);
        assert.doesNotMatch(result.stdout + result.stderr, /warning:.*\bwizard\b/i);
      }
      assert.ok(existsSync(join(repo.dir, '.agents/skills/tdd')), 'the other skills still installed');
    } finally {
      repo.cleanup();
      fakeBin.cleanup();
    }
  });

  it('chief-of-staff is no longer asked for', () => {
    const repo = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    recordNpx(fakeBin.binDir);
    try {
      const result = runInstaller(repo.dir, { env: { PATH: fakeBin.binDir } });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.ok(!existsSync(join(fakeBin.binDir, 'requested')));
      assert.ok(!existsSync(join(repo.dir, '.agents/skills/chief-of-staff')));
    } finally {
      repo.cleanup();
      fakeBin.cleanup();
    }
  });

  it('the retired option fails before starting a tool', () => {
    const repo = createScratchRepo();
    const fakeBin = createFakeBin(['git', 'node', 'herdr']);
    recordNpx(fakeBin.binDir);
    try {
      const result = runInstaller(repo.dir, { args: ['--install-matt-skills'], env: { PATH: fakeBin.binDir } });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /unknown option: --install-matt-skills/);
      assert.ok(!existsSync(join(fakeBin.binDir, 'requested')));
      assert.notEqual(lastLines(result.stdout).at(-1), INSTRUCTION);
    } finally {
      repo.cleanup();
      fakeBin.cleanup();
    }
  });
});

it('removal names stay fixed after a later save and excludes unrelated tracked edits', t => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const file = join(repo.dir, 'user.md');
  writeFileSync(file, 'original\n');
  execFileSync('git', ['-C', repo.dir, 'add', 'user.md']);
  writeFileSync(file, 'unrelated edit\n');
  const result = runInstaller(repo.dir);
  assert.equal(result.status, 0, result.stderr);
  const show = () => removalNames(repo.dir, result.stdout);
  const first = show();
  assert.match(first, /^AGENTS\.md$/m);
  assert.match(first, /^\.gitignore$/m);
  writeFileSync(join(repo.dir, 'AGENTS.md'), 'private later save\n');
  const later = show();
  assert.ok(!later.includes('private later save'));
  assert.ok(!first.includes('unrelated edit'));
  assert.ok(later === first);
});

it('removal index includes new skills and excludes tracked merges', t => {
  const repo = createScratchRepo();
  const bin = createFakeBin();
  t.after(repo.cleanup);
  t.after(bin.cleanup);
  const put = (path, data) => writeFileSync(join(repo.dir, path), data);
  mkdirSync(join(repo.dir, '.claude'));
  put('.gitignore', 'dist/\r\ncache/');
  put('AGENTS.md', '# Rules\n');
  put('CLAUDE.md', '# Other\n');
  put('.claude/settings.json', '{}\n');
  execFileSync('git', ['-C', repo.dir, 'add', '.']);
  put('CLAUDE.md', 'private instruction\n');
  put('.claude/settings.json', '{"note": "private setting"}\n');
  const result = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
  assert.equal(result.status, 0, result.stderr);
  const diff = removalNames(repo.dir, result.stdout);
  for (const path of ['AGENTS.md', '.gitignore', 'CLAUDE.md', '.claude/settings.json']) {
    assert.ok(closingList(result.stdout).includes(path));
    assert.ok(!diff.split('\n').includes(path));
  }
  for (const path of ['.agents/skills/tdd/LICENSE', '.claude/skills/tdd']) assert.ok(diff.split('\n').includes(path));
  assert.ok(!diff.includes('private instruction') && !diff.includes('private setting'));
});

for (const existing of [false, true]) {
  it('removal metadata survives a rerun, preexisting ' + existing, t => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const index = join(repo.dir, '.git/herdr-nakama-diff-index');
    const patch = index + '.patch';
    if (existing) writeFileSync(index, 'saved index');
    writeFileSync(patch, 'saved patch');
    const first = runInstaller(repo.dir);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(readFileSync(patch, 'utf8'), 'saved patch');
    if (existing) {
      assert.equal(readFileSync(index, 'utf8'), 'saved index');
      assert.match(first.stdout, /warning: .*removal index.*manually/);
    } else assert.match(first.stdout, /Created a removal index/);
    const before = readFileSync(index);
    const bin = createFakeBin();
    t.after(bin.cleanup);
    const next = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, /removal index.*manually/);
    assert.doesNotMatch(next.stdout, /Created a removal index|See the install as one diff/);
    assert.deepEqual(readFileSync(index), before);
    assert.equal(readFileSync(patch, 'utf8'), 'saved patch');
    assert.ok(!existsSync(join(repo.dir, '.git/index')));
  });
}

it('removal metadata avoids clean filter output and dry run leaves no record', t => {
  const { dir, cleanup } = createScratchRepo();
  t.after(cleanup);
  writeFileSync(join(dir, '.git/info/attributes'), 'AGENTS.md filter=demo\n');
  execFileSync('git', ['-C', dir, 'config', 'filter.demo.clean', 'cat; echo LOCAL-MARKER']);
  const index = join(dir, '.git/herdr-nakama-diff-index');
  const dry = runInstaller(dir, { args: ['--dry-run'] });
  assert.equal(dry.status, 0);
  assert.ok(!existsSync(index) && !existsSync(index + '.patch'));
  const result = runInstaller(dir);
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout + result.stderr, /LOCAL-MARKER/);
  assert.ok(!existsSync(index + '.patch'));
  assert.match(removalNames(dir, result.stdout), /^AGENTS\.md$/m);
});
