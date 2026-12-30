// v1 264: line ends that Git changed are not an edit, and the kit's hook runs in a CRLF checkout.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

const HOOK = 'scripts/hooks/pre-commit';
const HOOK_ATTRIBUTES = 'scripts/hooks/.gitattributes';
const MANIFEST = '.herdr-nakama/manifest';
const SCRIPT = 'scripts/guardrail-config.mjs';
const DOC = 'docs/agents/adapter-contract.md';

const read = (dir, file) => readFileSync(join(dir, file), 'utf8');
const kitText = (file) => read(REPO_ROOT, `kit/${file}`);
const hasCrlf = (dir, file) => read(dir, file).includes('\r\n');

function git(dir, ...args) {
  const run = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout;
}

function install(dir, options) {
  const run = runInstaller(dir, options);
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

const commitAll = (dir) => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'x');
};

// Git writes every tracked file again, as a branch switch can.
function rewrite(dir) {
  for (const file of git(dir, 'ls-files', '-z').split('\0').filter(Boolean)) rmSync(join(dir, file));
  git(dir, 'checkout', '--', '.');
  for (const file of [SCRIPT, DOC, 'AGENTS.md', 'CLAUDE.md', MANIFEST]) assert.ok(hasCrlf(dir, file), `${file} has no CRLF`);
}

const WAYS = {
  'core.autocrlf=true': (dir) => git(dir, 'config', 'core.autocrlf', 'true'),
  // `* text` would convert a binary too, so such a repo names its own.
  '* text eol=crlf': (dir) => writeFileSync(join(dir, '.gitattributes'), '* text eol=crlf\n*.png binary\n'),
};

// Each test runs once for each way a repo gets CRLF, in a repo with the kit committed.
function both(name, body, options) {
  for (const [way, setUp] of Object.entries(WAYS)) {
    it(`${name} (${way})`, (t) => {
      const repo = createScratchRepo();
      t.after(repo.cleanup);
      setUp(repo.dir);
      install(repo.dir, options?.(t));
      body(repo.dir);
    });
  }
}

// What a kit from before this ticket leaves: no attributes file, on disk or in the manifest.
function withoutHookAttributes(dir) {
  rmSync(join(dir, HOOK_ATTRIBUTES), { force: true });
  writeFileSync(join(dir, MANIFEST), read(dir, MANIFEST).split('\n').filter((line) => !line.endsWith(HOOK_ATTRIBUTES)).join('\n'));
}

function olderKit(t) {
  const kit = mkdtempSync(join(tmpdir(), 'nakama-older-kit-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  const left = ['.git', '.agents', '.claude', 'private'].map((name) => join(REPO_ROOT, name));
  cpSync(REPO_ROOT, kit, { recursive: true, filter: (path) => !left.includes(path) });
  for (const [file, line] of [[SCRIPT, '// older\n'], [DOC, 'older\n']]) appendFileSync(join(kit, 'kit', file), line);
  return { installerPath: join(kit, 'install.sh') };
}

describe('a repo where Git writes CRLF (v1 264)', () => {
  both('a commit passes after Git rewrites the hook', (dir) => {
    commitAll(dir);
    rewrite(dir);
    assert.equal(read(dir, HOOK), kitText(HOOK));
    writeFileSync(join(dir, 'note.txt'), 'one\n');
    commitAll(dir);
  });

  both("a user's binary in the hooks folder keeps its bytes", (dir) => {
    const png = join(dir, 'scripts/hooks/logo.png');
    const bytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'); // CRLF, a lone LF and NULs
    writeFileSync(png, bytes);
    commitAll(dir);
    rewrite(dir);
    assert.deepEqual(readFileSync(png), bytes);
    assert.equal(read(dir, HOOK), kitText(HOOK));
  });

  both('a rerun does not call changed line ends an edit', (dir) => {
    commitAll(dir);
    rewrite(dir);
    writeFileSync(join(dir, HOOK), kitText(HOOK)); // an LF hook, whatever wrote it
    const out = install(dir);
    assert.doesNotMatch(out, /\(edited\)|^update /m);
    assert.match(out, /^Nothing changed\.$/m);
    assert.ok(hasCrlf(dir, SCRIPT) && hasCrlf(dir, 'AGENTS.md'));
    assert.equal(git(dir, 'status', '--porcelain'), '');
  });

  both('an upgrade reaches files that differ only in line ends', (dir) => {
    commitAll(dir);
    rewrite(dir);
    const out = install(dir);
    for (const file of [SCRIPT, DOC]) {
      assert.ok(out.includes(`update ${file}\n`), out);
      assert.equal(read(dir, file), kitText(file));
    }
    assert.doesNotMatch(out, /\(edited\)/);
  }, olderKit);

  both('a real edit in a CRLF file is still kept', (dir) => {
    commitAll(dir);
    rewrite(dir);
    appendFileSync(join(dir, DOC), 'Mine.\r\n');
    const edited = read(dir, DOC);
    assert.ok(install(dir).includes(`skip ${DOC} (edited)\n`));
    assert.equal(read(dir, DOC), edited);
  });

  both('a rerun repairs a hook that already has CRLF', (dir) => {
    withoutHookAttributes(dir);
    commitAll(dir);
    rewrite(dir);
    assert.ok(hasCrlf(dir, HOOK));
    const out = install(dir);
    assert.ok(out.includes(`update ${HOOK}\n`), out);
    assert.equal(read(dir, HOOK), kitText(HOOK));
    assert.doesNotMatch(out, /\(edited\)/);
    assert.ok(hasCrlf(dir, SCRIPT), 'rewrote a file for its line ends alone');
    commitAll(dir); // through the repaired hook
    rewrite(dir);
    assert.equal(read(dir, HOOK), kitText(HOOK));
    assert.match(install(dir), /^Nothing changed\.$/m);
  });

  // v1 359
  it('a manifest with no final newline: the upgrade still updates the file on its last line (v1 359)', (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    install(repo.dir, olderKit(t));
    const lines = read(repo.dir, MANIFEST).trimEnd().split('\n');
    const last = lines.filter((line) => line.endsWith(` ${SCRIPT}`));
    assert.equal(last.length, 1);
    writeFileSync(join(repo.dir, MANIFEST), [...lines.filter((line) => line !== last[0]), ...last].join('\n'));
    const out = install(repo.dir);
    assert.ok(out.includes(`update ${SCRIPT}\n`), out);
    assert.equal(read(repo.dir, SCRIPT), kitText(SCRIPT));
  });

  // v1 335
  const editedHook = (t, lineEnd) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    install(repo.dir);
    const hook = join(repo.dir, HOOK);
    writeFileSync(hook, `${read(repo.dir, HOOK)}# mine\n`.replaceAll('\n', lineEnd));
    return { dir: repo.dir, hook };
  };
  const WARNING = /^warning: scripts\/hooks\/pre-commit has CRLF line ends, so commits that run it will fail\. Save it with LF line ends\.$/m;
  const NOT_IN_FORCE = /^Not in force: the kit's pre-commit hook .*CRLF.*\nDone\. The kit is installed\.$/m;

  it('an edited hook with CRLF is kept, and the run says that commits will fail (v1 335)', (t) => {
    const { dir, hook } = editedHook(t, '\r\n');
    const edited = read(dir, HOOK);
    for (const args of [['--dry-run'], []]) {
      const out = install(dir, { args });
      assert.ok(out.includes(`skip ${HOOK} (edited)\n`), out);
      assert.match(out, WARNING);
      if (args.length === 0) assert.match(out, NOT_IN_FORCE);
      assert.equal(read(dir, HOOK), edited);
    }
    const commit = () => spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x'], { cwd: dir, encoding: 'utf8' });
    git(dir, 'add', '-A');
    assert.notEqual(commit().status, 0, 'the warning names a failure that did not happen');
    writeFileSync(hook, edited.replaceAll('\r\n', '\n')); // what the warning says to do
    const run = commit();
    assert.equal(run.status, 0, run.stderr);
  });

  // Guard: passes before v1 335 too. It fails if the warning no longer looks at the line ends.
  it('an edited hook with LF line ends gets no CRLF warning (v1 335)', (t) => {
    const { dir } = editedHook(t, '\n');
    const out = install(dir);
    assert.ok(out.includes(`skip ${HOOK} (edited)\n`), out);
    assert.doesNotMatch(out, /CRLF/);
  });

  it("the user's own attributes file for the hooks folder stops the install", (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    install(repo.dir);
    withoutHookAttributes(repo.dir);
    writeFileSync(join(repo.dir, HOOK_ATTRIBUTES), '*.sh text\n');
    const run = runInstaller(repo.dir);
    assert.notEqual(run.status, 0);
    assert.ok(run.stderr.includes(`  ${HOOK_ATTRIBUTES}\n`), run.stderr);
    assert.equal(read(repo.dir, HOOK_ATTRIBUTES), '*.sh text\n');
  });

  it("the README's known limits no longer say that the hook stops in a CRLF repo", () => {
    const limits = readPlainReadme(REPO_ROOT).split('\n## Known limits\n')[1].split('\n## ')[0];
    assert.doesNotMatch(limits, /core\.autocrlf|commit a `scripts\/hooks\/\.gitattributes`/);
  });
});
