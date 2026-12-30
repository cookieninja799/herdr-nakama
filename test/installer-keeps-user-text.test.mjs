import { it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

const START = '<!-- herdr-nakama:start -->';
const END = '<!-- herdr-nakama:end -->';
const HEADING = '## Herdr Nakama';
const SETTINGS = '.claude/settings.json';

function put(dir, path, bytes) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), bytes);
}

function scratch(t, files = {}) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  for (const [path, bytes] of Object.entries(files)) put(repo.dir, path, bytes);
  return repo.dir;
}

function outsideFolder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-outside-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const text = (dir, path) => readFileSync(join(dir, path), 'utf8');
const count = (haystack, needle) => haystack.split(needle).length - 1;

// Every file, link and folder, .git/config included.
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) return [path, readlinkSync(path)];
    return [path, entry.isDirectory() ? null : readFileSync(path)];
  });
}

function install(dir, options) {
  const result = runInstaller(dir, options);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function refuses(dir, path, reason, options = {}) {
  const before = snapshot(dir);
  for (const extra of [[], ['--dry-run']]) {
    const result = runInstaller(dir, { ...options, args: [...(options.args ?? []), ...extra] });
    assert.notEqual(result.status, 0, `${path}: ${result.stdout}`);
    const line = result.stderr.split('\n').find((l) => l.startsWith(`  ${path} (`));
    assert.ok(line, `${path} is not named:\n${result.stderr}`);
    assert.match(line, reason);
    assert.match(result.stderr, /nothing was written/i);
    assert.deepEqual(snapshot(dir), before);
  }
}

it('refuses an instruction file that is not UTF-8', (t) => {
  const encodings = {
    'Latin-1': Buffer.from('# R\xe9gles\n', 'latin1'),
    'UTF-16': Buffer.from('\ufeff# Rules\n', 'utf16le'),
    'UTF-16 without a byte-order mark': Buffer.from('# Rules\n', 'utf16le'),
  };
  for (const path of ['AGENTS.md', 'CLAUDE.md']) {
    for (const bytes of Object.values(encodings)) refuses(scratch(t, { [path]: bytes }), path, /UTF-8/);
  }
});

it("a marker inside a sentence is the user's text", (t) => {
  const mine = `# Mine\n\nThe kit block sits between \`${START}\` and \`${END}\`.\n\n- ${START}\n\nLast rule.\n`;
  const dir = scratch(t, { 'AGENTS.md': mine });
  install(dir);
  const first = text(dir, 'AGENTS.md');
  assert.ok(first.startsWith(mine), first);
  assert.equal(count(first, HEADING), 1);
  install(dir);
  assert.equal(text(dir, 'AGENTS.md'), first);

  // U+2028 and U+2029 end a line in JavaScript, not in Markdown.
  for (const mark of ['\u2028', '\u2029']) {
    const mine = `Keep this.${mark}${START}\n${HEADING}\nMy rule.\n${END}${mark}Keep this too.\n`;
    const dir = scratch(t, { 'AGENTS.md': mine });
    install(dir);
    assert.ok(text(dir, 'AGENTS.md').startsWith(mine));
  }
});

it('refuses marker lines that are not exactly one pair', (t) => {
  const kit = `${START}\n${HEADING}\n\nOld.\n${END}\n`;
  const cases = {
    'a lost end': `${START}\n${HEADING}\n\nOld.\n\nnever delete prod\n`,
    'a lost start': `${HEADING}\n\nOld.\n${END}\n\nnever delete prod\n`,
    'two pairs': `${kit}\nnever delete prod\n\n${kit}`,
    'end before start': `${END}\n${HEADING}\n${START}\n`,
    'a lost end, indented': `  ${START}  \n${HEADING}\n`,
  };
  for (const bytes of Object.values(cases)) refuses(scratch(t, { 'AGENTS.md': bytes }), 'AGENTS.md', /marker/);
  refuses(scratch(t, { 'CLAUDE.md': cases['a lost end'] }), 'CLAUDE.md', /marker/);
});

it("a pair that does not hold the kit's heading is not the kit's section", (t) => {
  for (const body of ['never delete prod', `never delete prod\nSee ${HEADING} below.`]) {
    refuses(scratch(t, { 'AGENTS.md': `# Mine\n\n${START}\n${body}\n${END}\n` }), 'AGENTS.md', /heading/);
  }
});

it('leaves settings it cannot write back as they are', (t) => {
  const deep = '['.repeat(2e4) + ']'.repeat(2e4);
  // Each reason is a fixed sentence: a number, a key or the parser's own text could be a secret.
  const back = 'cannot be written back unchanged';
  const number = `${back}: a number in it would change value`;
  const cases = [
    [Buffer.from('{ "N": "caf\xe9" }\n', 'latin1'), 'not UTF-8 text'],
    ['{ "T": hunter2 }\n', 'not valid JSON'],
    ['["hunter2"]\n', 'not a JSON object'],
    ['{ "x": 9007199254740993 }\n', number],
    ['{ "x": [1e400] }\n', number],
    ['{ "x": 0.12345678901234567890 }\n', number],
    ['{ "x": -0 }\n', number],
    ['{ "env": { "A": "my secret", "\\u0041": "2" } }\n', `${back}: it holds a key twice`],
    ['{ "A": 1, "A": 2, "PIN": 31415926535897932384 }\n', number],
    // Nested too deep, in a value the merge only copies and in one it compares.
    [`{ "x": ${deep} }\n`, back],
    [`{ "hooks": { "PreToolUse": [{ "0": ${deep} }] } }\n`, back],
  ];
  for (const [bytes, reason] of cases) {
    const dir = scratch(t, { [SETTINGS]: bytes });
    for (const args of [['--dry-run'], []]) {
      const line = install(dir, { args }).split('\n').find((l) => l.startsWith(`skip ${SETTINGS} (`));
      assert.equal(line, `skip ${SETTINGS} (${reason}; left as is)`);
      assert.deepEqual(readFileSync(join(dir, SETTINGS)), Buffer.from(bytes));
    }
  }

  // The same meaning in another spelling is no reason to go without the guardrails.
  const mine = '{"a":1,  "e": "caf\\u00e9: 9007199254740993, {\\"", "f": [{ "a": 1 }, { "a": 2 }],'
    + ' "n": [10.0, 1.50, 1E3, 12e-1, 0.0, -2.0, 1e23], "env": { "10": "x", "2": "y" } }';
  const dir = scratch(t, { [SETTINGS]: mine });
  assert.match(install(dir), /^merge \.claude\/settings\.json$/m);
  const { permissions, hooks, ...rest } = JSON.parse(text(dir, SETTINGS));
  assert.deepEqual(rest, JSON.parse(mine));
  assert.ok(permissions.deny.length > 0);
  assert.match(JSON.stringify(hooks), /command-shape-hook/);
});

it("says so when it replaces the kit's section", (t) => {
  const dir = scratch(t);
  install(dir);
  const shipped = text(dir, 'AGENTS.md');
  assert.match(install(dir), /^Nothing changed\.$/m);
  const edited = shipped.replace(END, `my line\n${END}`);
  put(dir, 'AGENTS.md', edited);
  for (const args of [['--dry-run'], []]) {
    assert.equal(text(dir, 'AGENTS.md'), edited);
    const out = install(dir, { args });
    assert.match(out, /^update AGENTS\.md \(replaced the kit's section\)$/m);
    assert.match(out, /^ {2}AGENTS\.md$/m);
    assert.doesNotMatch(out, /Nothing changed/);
  }
  assert.equal(text(dir, 'AGENTS.md'), shipped);
});

it('does not add an import to a file that is AGENTS.md itself', (t) => {
  for (const [file, name] of [['AGENTS.md', 'CLAUDE.md'], ['CLAUDE.md', 'AGENTS.md']]) {
    const dir = scratch(t, { [file]: '# Mine\n' });
    symlinkSync(file, join(dir, name));
    install(dir);
    const first = text(dir, 'AGENTS.md');
    assert.equal(text(dir, 'CLAUDE.md'), first);
    assert.ok(first.startsWith('# Mine\n'));
    assert.equal(count(first, HEADING), 1);
    assert.doesNotMatch(first, /^@AGENTS\.md/m);
    assert.match(install(dir), /^Nothing changed\.$/m);
    assert.equal(text(dir, 'AGENTS.md'), first);
  }
});

it('keeps the line ends of a CRLF file', (t) => {
  const top = '# Mine\r\n\r\nOne rule.\r\n';
  const dir = scratch(t, { 'AGENTS.md': top, 'CLAUDE.md': top });
  install(dir);
  const first = text(dir, 'AGENTS.md');
  for (const path of ['AGENTS.md', 'CLAUDE.md']) {
    assert.ok(text(dir, path).startsWith(top));
    assert.doesNotMatch(text(dir, path), /[^\r]\n/, path);
  }
  assert.match(install(dir), /^Nothing changed\.$/m);
  // An older section between the user's lines, and one stray LF line that stays one.
  const bottom = '\r\nLast rule.\r\nLF line\nEnd.\r\n';
  put(dir, 'AGENTS.md', `${first.replace(END, `old kit line\r\n${END}`)}${bottom}`);
  install(dir);
  assert.equal(text(dir, 'AGENTS.md'), first + bottom);

  // Bare CR ends a line too: the section is still found, and the user's lines stay.
  const mine = ['# Mine\r\rOne rule.\r\r', '\r\rLast rule.\r'];
  put(dir, 'AGENTS.md', `${mine[0]}${START}\r${HEADING}\r\rOld.\r${END}${mine[1]}`);
  install(dir);
  const bare = text(dir, 'AGENTS.md');
  assert.ok(bare.startsWith(mine[0] + START) && bare.endsWith(END + mine[1]), bare);
  assert.doesNotMatch(bare, /Old\./);
});

it('leaves an instruction file that became unclear after the check as it is', (t) => {
  const mine = `# Mine\n${START}\nnever delete prod\n`;
  const dir = scratch(t, { 'AGENTS.md': mine });
  const args = [join(REPO_ROOT, 'scripts/merge-instructions.mjs'), join(REPO_ROOT, 'kit'), dir];
  const out = execFileSync(process.execPath, args, { encoding: 'utf8' });
  assert.match(out, /^skip AGENTS\.md \(the marker lines .*; left as is\)$/m);
  assert.equal(text(dir, 'AGENTS.md'), mine);
  assert.match(text(dir, 'CLAUDE.md'), /^@AGENTS\.md$/m);
});

it('checks and writes the instruction files from any kit path', (t) => {
  const away = outsideFolder(t);
  const installerPath = join(away, 'kit cöpy/install.sh');
  symlinkSync(REPO_ROOT, dirname(installerPath));
  refuses(scratch(t, { 'AGENTS.md': Buffer.from('# R\xe9gles\n', 'latin1') }), 'AGENTS.md', /UTF-8/, { installerPath });
  const dir = scratch(t);
  install(dir, { installerPath });
  assert.equal(count(text(dir, 'AGENTS.md'), HEADING), 1);
  assert.match(text(dir, 'CLAUDE.md'), /^@AGENTS\.md$/m);
});

it('writes nothing when the check of the instruction files does not finish', (t) => {
  const kit = join(outsideFolder(t), 'kit');
  const left = ['.git', '.agents', '.claude', 'private'].map((name) => join(REPO_ROOT, name));
  cpSync(REPO_ROOT, kit, { recursive: true, filter: (path) => !left.includes(path) });
  put(kit, 'scripts/merge-instructions.mjs', ''); // does nothing and exits 0
  const dir = scratch(t, { 'AGENTS.md': '# Mine\n' });
  const before = snapshot(dir);
  for (const args of [[], ['--dry-run']]) {
    const result = runInstaller(dir, { args, installerPath: join(kit, 'install.sh') });
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /nothing was written/i);
    assert.deepEqual(snapshot(dir), before);
  }
});

it('writes to the repo it checked when the path goes through a link', (t) => {
  const [dir, away] = [scratch(t, { 'AGENTS.md': '# Mine\n' }), outsideFolder(t)];
  mkdirSync(join(dir, 'sub'));
  symlinkSync(join(dir, 'sub'), join(away, 'link'));
  install(`${away}/link/..`); // the shell reads this as `dir`, Node's join as `away`
  assert.equal(count(text(dir, 'AGENTS.md'), HEADING), 1);
  assert.deepEqual(readdirSync(away), ['link']);
});

// Git lists untracked files after the preview and any backups, before the first repo write.
// Save then, without a timer or a race with the machine running the test.
function saveDuringInstall(t, dir, path, bytes, args = [], config = false) {
  const bin = createFakeBin();
  t.after(bin.cleanup);
  const git = join(bin.binDir, 'git');
  const realGit = realpathSync(git);
  rmSync(git);
  put(bin.binDir, 'git', `#!/bin/sh
if [ "$3 $4 $5 $6" = "ls-files -z --others --exclude-standard" ]; then
  "$REAL_GIT" "$@" || exit 1
  if [ "$SAVE_CONFIG" = yes ]; then
    "$REAL_GIT" -C "$2" config --local core.hooksPath "$NOTE" || exit 1
  else
    printf '%s' "$NOTE" > "$DEST" || exit 1
  fi
  echo saved >&2
  exit 0
fi
exec "$REAL_GIT" "$@"
`);
  chmodSync(git, 0o755);
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  const result = runInstaller(dir, {
    args: ['--skip-skills', ...args],
    env: { PATH: bin.binDir, REAL_GIT: realGit, SAVE_CONFIG: config ? 'yes' : 'no', NOTE: bytes, DEST: join(dir, path) },
  });
  assert.match(result.stderr, /^saved$/m);
  return result.stdout + result.stderr;
}

it('leaves a new file saved during install alone and names it', (t) => {
  const dir = scratch(t);
  const path = 'docs/agents/habits.md';
  const note = 'My rule.\r\n';
  const out = saveDuringInstall(t, dir, path, note);
  assert.equal(text(dir, path), note);
  assert.match(out, /^skip docs\/agents\/habits\.md .*left (alone|as is)/m);
});

const workflow = 'docs/agents/workflow.md';
const manifest = '.herdr-nakama/manifest';
function olderKit(t) {
  const dir = scratch(t);
  install(dir);
  put(dir, workflow, 'Older workflow.\n');
  const hash = execFileSync('git', ['hash-object', workflow], { cwd: dir, encoding: 'utf8' }).trim();
  put(dir, manifest, text(dir, manifest).replace(/^\w+ docs\/agents\/workflow\.md$/m, `${hash} ${workflow}`));
  return dir;
}

function namedBackup(out, path) {
  const prefix = `copied ${path} to `;
  const line = out.split('\n').find((line) => line.startsWith(prefix));
  return line && readFileSync(line.slice(prefix.length), 'utf8');
}

it('keeps a note saved inside the kit section after an unchanged preview', (t) => {
  const dir = scratch(t);
  install(dir);
  const note = text(dir, 'AGENTS.md').replace(END, `New rule.\n${END}`);
  const out = saveDuringInstall(t, dir, 'AGENTS.md', note);
  assert.ok(text(dir, 'AGENTS.md') === note || namedBackup(out, 'AGENTS.md') === note);
});

for (const force of [false, true]) {
  it(`keeps a save after ${force ? 'the forced replacement backup' : 'planning a kit update'}`, (t) => {
    const dir = olderKit(t);
    if (force) put(dir, workflow, 'First edit.\n');
    const note = 'Latest edit.\n';
    const out = saveDuringInstall(t, dir, workflow, note, force ? ['--force'] : []);
    assert.ok(text(dir, workflow) === note || namedBackup(out, workflow) === note);
  });
}

for (const path of [manifest, '.herdr-nakama/version']) {
  it(`keeps a save to ${path} during an update`, (t) => {
    const dir = olderKit(t);
    const note = 'Saved during install.\n';
    const out = saveDuringInstall(t, dir, path, note);
    assert.ok(text(dir, path) === note || namedBackup(out, path) === note);
  });
}

it('updates unchanged files and names the original backups without a concurrent save', (t) => {
  const dir = olderKit(t);
  const agents = text(dir, 'AGENTS.md');
  const edited = agents.replace(END, `Old rule.\n${END}`);
  put(dir, 'AGENTS.md', edited);
  const out = install(dir);
  assert.equal(text(dir, workflow), text(REPO_ROOT, `kit/${workflow}`));
  assert.equal(text(dir, 'AGENTS.md'), agents);
  assert.equal(namedBackup(out, 'AGENTS.md'), edited);
  assert.equal(namedBackup(out, workflow), undefined);
  put(dir, workflow, 'First edit.\n');
  const forced = install(dir, { args: ['--force'] });
  assert.equal(namedBackup(forced, workflow), 'First edit.\n');
  assert.equal(text(dir, workflow), text(REPO_ROOT, `kit/${workflow}`));
});

const staffing = 'docs/agents/staffing.json';
for (const path of ['CLAUDE.md', SETTINGS, staffing]) {
  it(`leaves a new private ${path} out of the removal index after the untracked listing`, (t) => {
    const dir = scratch(t);
    const note = path === SETTINGS ? '{"mine":true}\n' : 'Private note.\n';
    const out = saveDuringInstall(t, dir, path, note);
    assert.equal(text(dir, path), note);
    assert.ok(out.includes(path) && out.includes('left alone'), out);
    assert.doesNotMatch(out, /git diff|herdr-nakama-diff-index/);
  });
}

// Save while the replacement is being prepared, after the writer read its input.
// Intercept both a direct write and a write to a temporary sibling.
for (const path of ['AGENTS.md', SETTINGS, staffing, workflow]) {
  it(`keeps a late save to ${path} during the write itself`, (t) => {
    const dir = path === workflow ? olderKit(t) : scratch(t);
    if (path === SETTINGS) put(dir, path, '{}');
    if (path === 'AGENTS.md') put(dir, path, 'Old rule.\n');
    const preload = join(outsideFolder(t), 'save.cjs');
    const note = 'Late private note.\n';
    writeFileSync(preload, `
      const fs = require('node:fs');
      const write = fs.writeFileSync;
      const dest = ${JSON.stringify(join(dir, path))};
      fs.writeFileSync = function(file, ...args) {
        if (file === dest || String(file).startsWith(dest + '.')) {
          write(dest, ${JSON.stringify(note)});
          console.error('saved');
        }
        return write(file, ...args);
      };
      require('node:module').syncBuiltinESMExports();
    `);
    const result = runInstaller(dir, { env: { NODE_OPTIONS: `--require="${preload}"` } });
    assert.match(result.stderr, /^saved$/m);
    assert.equal(text(dir, path), note);
  });
}

for (const path of ['AGENTS.md', SETTINGS, workflow]) {
  it(`keeps the former target of a swapped ${path} link`, (t) => {
    const dir = path === workflow ? olderKit(t) : scratch(t);
    const target = join(dir, 'shared');
    const link = join(dir, path);
    const original = path === workflow ? text(dir, path) : path === SETTINGS ? '{}' : 'Original.\n';
    put(dir, 'shared', original);
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { force: true });
    symlinkSync(target, link);
    const preload = join(outsideFolder(t), 'swap.cjs');
    const note = 'Edited former target.\n';
    writeFileSync(preload, `
      const fs = require('node:fs');
      const write = fs.writeFileSync;
      const target = ${JSON.stringify(target)};
      const link = ${JSON.stringify(link)};
      fs.writeFileSync = function(file, ...args) {
        if (String(file).startsWith(target + '.')) {
          fs.unlinkSync(link);
          fs.copyFileSync(target, link);
          write(target, ${JSON.stringify(note)});
          console.error('swapped');
        }
        return write(file, ...args);
      };
    `);
    const result = runInstaller(dir, { env: { NODE_OPTIONS: `--require="${preload}"` } });
    assert.match(result.stderr, /^swapped$/m);
    assert.equal(text(dir, 'shared'), note);
    assert.equal(text(dir, path), original);
    assert.match(result.stderr, /left alone/);
  });
}

for (const [before, saved] of [[null, 'my-hooks'], [null, ''], ['scripts/hooks', 'my-hooks']]) {
  it(`keeps core.hooksPath saved from ${before ?? 'unset'} to "${saved}" after planning`, (t) => {
    const dir = scratch(t);
    const git = (...args) => execFileSync('git', ['config', '--local', ...args], { cwd: dir, encoding: 'utf8' });
    if (before) git('core.hooksPath', before);
    const out = saveDuringInstall(t, dir, '.git/config', saved, [], true);
    assert.equal(git('--get-all', 'core.hooksPath'), saved + '\n');
    assert.match(out, /skip core\.hooksPath .*left alone/);
  });
}

it('keeps a new .gitignore private after the untracked listing', (t) => {
  const dir = scratch(t);
  const note = '# Private note\n';
  const out = saveDuringInstall(t, dir, '.gitignore', note);
  assert.equal(text(dir, '.gitignore'), note);
  assert.match(out, /skip \.gitignore .*left alone/);
  assert.doesNotMatch(out, /git diff|herdr-nakama-diff-index/);
});

it('appends private/ to an existing .gitignore without losing a concurrent edit', (t) => {
  const dir = scratch(t, { '.gitignore': 'dist/\n' });
  saveDuringInstall(t, dir, '.gitignore', 'dist/\r\nmine/');
  assert.equal(text(dir, '.gitignore'), 'dist/\r\nmine/\r\nprivate/\r\n');
});

it('keeps a .gitignore edit during the kit copy out of the suggested diff', (t) => {
  const dir = scratch(t, { '.gitignore': '' });
  const result = kitRace(t, dir, { when: 'copy', path: '.gitignore', note: '# Private note\n' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(text(dir, '.gitignore'), '# Private note\nprivate/\n');
  const diff = execFileSync('git', ['diff', '--', '.gitignore'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: join(dir, '.git/herdr-nakama-diff-index') },
  });
  assert.match(result.stdout, /herdr-nakama-diff-index/);
  assert.equal(diff, '');
});

it('names a new already-protected .gitignore as left alone', (t) => {
  const dir = scratch(t);
  const note = '# Private note\nprivate/\n';
  const out = saveDuringInstall(t, dir, '.gitignore', note);
  assert.equal(text(dir, '.gitignore'), note);
  assert.match(out, /skip \.gitignore .*left alone/);
});

for (const save of [true, false]) {
  it(`after a repo move, ${save ? 'keeps a saved hook setting' : 'migrates the unchanged hook setting'}`, (t) => {
    const dir = scratch(t);
    install(dir);
    const git = (...args) => execFileSync('git', ['config', '--local', ...args], { cwd: dir, encoding: 'utf8' });
    git('core.hooksPath', join(outsideFolder(t), 'old', 'scripts/hooks'));
    if (save) saveDuringInstall(t, dir, '.git/config', 'my-hooks', [], true);
    else install(dir);
    assert.equal(git('--get', 'core.hooksPath'), (save ? 'my-hooks' : join(dir, 'scripts/hooks')) + '\n');
  });
}

const tdd = '.agents/skills/tdd/SKILL.md';
const lock = 'skills-lock.json';
const ignore = '.gitignore';
const mine = '# My private save\n';
function kitRace(t, dir, { when, path = tdd, note = mine, mode = 'kit' }) {
  const bin = createFakeBin();
  t.after(bin.cleanup);
  function wrap(name, body) {
    const file = join(bin.binDir, name);
    const real = name === 'npx' ? '' : `exec "${realpathSync(file)}" "$@"`;
    rmSync(file, { force: true });
    writeFileSync(file, `#!/bin/sh
save() {
  mkdir -p "$(dirname "$DEST")" || exit 90
  printf '%s' "$NOTE" > "$DEST" || exit 91
  echo saved >> "$LOG"
}
${body}
${real}
`, { mode: 0o755 });
  }
  const git = realpathSync(join(bin.binDir, 'git'));
  const node = realpathSync(join(bin.binDir, 'node'));
  wrap('git', `
if [ "$WHEN" = check ] && [ "$5" = check-ignore ] && [ ! -e "$LOG" ]; then
  "${git}" "$@"; code=$?
  save
  exit "$code"
fi
if [ "$3 $4 $5 $6" = "ls-files -z --others --exclude-standard" ]; then
  "${git}" "$@" || exit 1
  echo listed >> "$LOG"
  if [ "$WHEN" = listed ]; then save; fi
  exit 0
fi
if [ "$WHEN" = index ] && [ "$4 $5 $6" = "ls-files -z --others" ]; then
  "${git}" "$@" || exit 1
  save
  exit 0
fi
if [ "$5" = check-ignore ] && [ -e "$LOG" ] && [ "$WHEN" = closing ] && [ ! -e "$LOG.once" ]; then
  : > "$LOG.once"
  save
  mkdir -p "$ADOPTER/.agents/skills/extra"
  echo EXTRA > "$ADOPTER/.agents/skills/extra/SKILL.md"
fi`);
  wrap('node', `
if [ "$1" = --input-type=commonjs ] && [ "$3" = install ]; then
  case "$WHEN" in
    copy) save ;;
    failed) save; exit 19 ;;
    copied) "${node}" "$@"; code=$?; save; exit "$code" ;;
  esac
fi`);
  wrap('npx', 'echo fetch >> "$LOG"; exit 78');
  const log = join(bin.binDir, 'log');
  const env = { PATH: bin.binDir, LOG: log, DEST: join(dir, path), ADOPTER: dir, WHEN: when ?? '', NOTE: note };
  const args = mode === 'skip' ? ['--skip-skills'] : [];
  const result = runInstaller(dir, { args, env });
  const out = result.stdout + result.stderr;
  const events = readFileSync(log, 'utf8');
  if (when) assert.match(events, /^saved$/m, out);
  assert.doesNotMatch(events, /fetch/);
  assert.doesNotMatch(out, /See the install as one diff|Not in that diff|git diff/);
  const records = readdirSync(join(dir, '.git'));
  assert.ok(!records.includes('herdr-nakama-diff-index.patch'));
  const diff = records.includes('herdr-nakama-diff-index') ? execFileSync(git, ['diff'], {
    cwd: dir, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_INDEX_FILE: join(dir, '.git/herdr-nakama-diff-index') },
  }) : '';
  assert.equal(execFileSync(git, ['ls-files'], { cwd: dir, encoding: 'utf8' }), '');
  if (when === 'index' || when === 'closing') assert.match(diff, /diff --git .*docs\/agents\/habits\.md/);
  return { ...result, out, diff, events };
}

for (const [when, mode, path] of [
  ['listed', 'kit', tdd], ['copy', 'kit', tdd], ['copy', 'kit', '.claude/skills/tdd/notes.md'],
  ['listed', 'kit', '.agents/skills/navigator/SKILL.md'],
]) {
  it(`skills race: keeps ${path} saved at ${when} on ${mode}`, (t) => {
    const dir = scratch(t);
    const { status, out, diff } = kitRace(t, dir, { when, mode, path });
    assert.equal(text(dir, path), mine);
    assert.ok(out.split('\n').some(line => line.includes(dirname(path)) && line.includes('left alone')), out);
    assert.doesNotMatch(diff, /My private save/);
    assert.notEqual(status, 0);
    assert.doesNotMatch(out, /Done\. The kit is installed/);
    assert.ok(!readdirSync(dir).includes(lock));
  });
}

for (const when of ['listed', 'copy', 'copied']) for (const protectedAlready of [false, true]) {
  it(`skills race: new .gitignore at ${when}, protected ${protectedAlready}`, (t) => {
    const dir = scratch(t);
    const note = mine + (protectedAlready ? 'private/\n' : '');
    const { out, diff, status } = kitRace(t, dir, { when, path: ignore, note });
    assert.equal(text(dir, ignore), note);
    assert.match(out, /skip \.gitignore .*left alone/);
    assert.doesNotMatch(diff, /My private save/);
    if (!protectedAlready) {
      assert.notEqual(status, 0);
      assert.match(out, /Before saving a handoff/);
    }
  });
}

for (const when of ['check', 'listed', 'copy', 'failed', 'copied', 'closing', 'index']) {
  for (const existing of [false, true]) {
    it(`skills race: preserves ${existing ? 'edited' : 'new'} lock at ${when}`, (t) => {
      const dir = scratch(t, existing ? { [lock]: 'before\n' } : {});
      const { out, status, diff } = kitRace(t, dir, { when, path: lock });
      assert.equal(text(dir, lock), mine);
      assert.equal(status, when === 'failed' ? 1 : 0, out);
      if (when === 'failed') assert.doesNotMatch(out, /Done\. The kit is installed/);
      assert.doesNotMatch(diff, /My private save/);
    });
  }
}

it('skills race: keeps an ignore edit during the copy', (t) => {
  const dir = scratch(t, { [ignore]: 'before\n' });
  const { status } = kitRace(t, dir, { when: 'copy', path: ignore });
  assert.equal(text(dir, ignore), mine + 'private/\n');
  assert.equal(status, 0);
});

for (const [mode, path] of [['skip', lock], ['kit', '.agents/skills/navigator/extra'], ['kit', '.agents/skills/navigator/SKILL.md']]) {
  it(`skills race: closing excludes ${path} and unrelated skill from real diff`, (t) => {
    const dir = scratch(t);
    const { diff, out } = kitRace(t, dir, { when: 'closing', mode, path });
    assert.equal(text(dir, path), mine);
    assert.doesNotMatch(diff, /My private save|^\+EXTRA$/m);
    assert.doesNotMatch(out, /^  (skills-lock\.json|\.agents\/skills\/extra)$/m);
    if (!path.endsWith('SKILL.md')) assert.match(diff, mode === 'kit' ? /navigator\/SKILL.md/ : /AGENTS.md/);
  });
}

it('skills race: a failed copy preserves an ignore edit and a rerun publishes a working alias', (t) => {
  const dir = scratch(t, { [ignore]: 'dist/\n' });
  assert.equal(kitRace(t, dir, { when: 'failed', path: ignore, note: 'TOOL\n' }).status, 1);
  assert.equal(text(dir, ignore), 'TOOL\nprivate/\n');
  assert.equal(kitRace(t, dir, {}).status, 0);
  assert.ok(!readdirSync(join(dir, '.agents/skills')).includes('triage'));
  assert.equal(realpathSync(join(dir, '.claude/skills/tdd')), join(dir, '.agents/skills/tdd'));
  assert.equal(text(dir, tdd), text(REPO_ROOT, 'kit/skills/tdd/SKILL.md'));
});

for (const linked of [false, true]) {
  it(`short write names the planned destination, linked ${linked}`, (t) => {
    const dir = olderKit(t);
    const target = linked ? 'other.md' : workflow;
    if (linked) {
      put(dir, target, text(dir, workflow));
      rmSync(join(dir, workflow));
      symlinkSync(join(dir, target), join(dir, workflow));
    }
    const preload = join(outsideFolder(t), 'short.cjs');
    writeFileSync(preload, `
      const fs = require('node:fs');
      const write = fs.writeFileSync;
      fs.writeFileSync = function(file, ...args) {
        if (String(file).startsWith(${JSON.stringify(join(dir, target) + '.')})) throw new Error('EFBIG');
        return write(file, ...args);
      };
    `);
    const result = runInstaller(dir, { env: { NODE_OPTIONS: `--require="${preload}"` } });
    assert.notEqual(result.status, 0);
    assert.equal(text(dir, workflow), 'Older workflow.\n');
    assert.match(result.stderr, /EFBIG/);
    assert.ok(result.stderr.includes(workflow), result.stderr);
  });
}

it('skills race: names a late exclusive-create conflict in a resumed kit folder', (t) => {
  const dir = scratch(t);
  const path = '.agents/skills/navigator/SKILL.md';
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  const bin = createFakeBin();
  t.after(bin.cleanup);
  const preload = join(bin.binDir, 'kit.cjs');
  writeFileSync(preload, `
    const fs = require('node:fs');
    const copy = fs.copyFileSync;
    fs.copyFileSync = function(src, dest, ...args) {
      if (dest === ${JSON.stringify(join(dir, path))}) {
        fs.writeFileSync(dest, ${JSON.stringify(mine)});
        console.error('saved');
      }
      return copy(src, dest, ...args);
    };
  `);
  const result = runInstaller(dir, { env: { PATH: bin.binDir, NODE_OPTIONS: `--require="${preload}"` } });
  assert.match(result.stderr, /^saved$/m);
  assert.equal(text(dir, path), mine);
  assert.ok((result.stdout + result.stderr).split('\n').some(line => line.includes(path) && line.includes('left alone')));
});

it('skills race: excludes a skill edited during the last untracked listing', (t) => {
  const dir = scratch(t);
  const path = '.agents/skills/navigator/SKILL.md';
  const { diff } = kitRace(t, dir, { when: 'index', mode: 'kit', path });
  assert.equal(text(dir, path), mine);
  assert.ok(!diff.includes('My private save'));
});

it('kit planning: preserves an ignore edit made during the first rule check', (t) => {
  const dir = scratch(t, { [ignore]: 'dist/\n' });
  const { status, diff } = kitRace(t, dir, { when: 'check', path: ignore });
  assert.equal(text(dir, ignore), mine + 'private/\n');
  assert.equal(status, 0);
  assert.doesNotMatch(diff, /My private save/);
});

// These used to feed lock migration and retry. They remain user files even
// during the copy, and must never enter the removal index.
for (const path of ['.agents/skills/.gitignore', '.agents/skills/existing/SKILL.md', 'skills.config.yml', '.agents/skills/wizard/SKILL.md']) {
  it(`skills race: keeps an outside save to ${path} during the kit copy`, (t) => {
    const wizard = path.includes('/wizard/');
    const dir = scratch(t, wizard ? {} : {
      '.agents/skills/.gitignore': 'tdd/\n',
      '.agents/skills/existing/SKILL.md': 'before\n',
      'skills.config.yml': 'gitignore: always\n',
      [lock]: 'original lock\n',
    });
    const { status, out, diff } = kitRace(t, dir, { when: 'copy', path });
    assert.equal(text(dir, path), mine);
    if (wizard) assert.ok(!readdirSync(dir).includes(lock));
    else assert.equal(text(dir, lock), 'original lock\n');
    assert.doesNotMatch(diff, /My private save/);
    assert.equal(status, 0, out);
  });
}

for (const [path, tracked, when] of [
  [ignore, false, 'closing'], [ignore, true, 'closing'],
  [ignore, false, 'listing'], [ignore, true, 'listing'],
  [ignore, true, 'first check'], ['AGENTS.md', false, 'listing'],
]) {
  it(`removal list excludes a save to ${path} at ${when}, tracked ${tracked}`, t => {
    const dir = scratch(t);
    const bin = createFakeBin();
    t.after(bin.cleanup);
    const command = join(bin.binDir, 'git');
    const git = realpathSync(command);
    const run = (...args) => execFileSync(git, args, { cwd: dir });
    if (tracked) {
      put(dir, path, 'dist/\n');
      run('add', '--', path);
    }
    const index = () => readdirSync(join(dir, '.git')).includes('index') ? readFileSync(join(dir, '.git/index')) : null;
    const before = index();
    rmSync(command);
    writeFileSync(command, `#!/bin/sh
at=""
if [ "$4 $5 $6" = "ls-files -z --others" ]; then
  at=listing
elif [ "$5" = check-ignore ]; then
  if [ ! -e "$ROOT/.herdr-nakama/version" ]; then
    at="first check"
  elif [ ! -e "$ROOT/.git/before-append" ]; then
    : > "$ROOT/.git/before-append"
  else
    at=closing
  fi
fi
if [ "$at" = "$WHEN" ] && [ ! -e "$ROOT/.git/saved" ]; then
  "${git}" "$@"; code=$?
  printf '# PRIVATE-SAVE\\n' >> "$ROOT/$FILE"
  : > "$ROOT/.git/saved"
  exit "$code"
fi
exec "${git}" "$@"
`, { mode: 0o755 });
    const result = runInstaller(dir, { args: ['--skip-skills'], env: { PATH: bin.binDir, ROOT: dir, FILE: path, WHEN: when } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(text(dir, path), /PRIVATE-SAVE/);
    run('check-ignore', 'private/note');
    assert.deepEqual(index(), before);
    assert.match(result.stdout, /^  docs\/agents\/habits\.md$/m);
    assert.doesNotMatch(result.stdout, /PRIVATE-SAVE|See the install as one diff|Not in that diff|git diff/);
    assert.ok(!readdirSync(join(dir, '.git')).includes('herdr-nakama-diff-index.patch'));
    const candidates = execFileSync(git, ['diff', '--name-only', '--diff-filter=A'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: join(dir, '.git/herdr-nakama-diff-index') },
    }).split('\n');
    assert.ok(candidates.includes('docs/agents/habits.md'));
    if (when !== 'closing') assert.ok(!candidates.includes(path));
  });
}

for (const [path, tracked, note] of [
  [ignore, false, '# late\n'], [ignore, true, '# late\n'], [ignore, true, '# late\nprivate/\n'],
  ['docs/agents/workflow.md', false, '# late\n'],
]) {
  it(`last listing checks ${path}, tracked ${tracked}, protected ${note.includes('private/')}`, t => {
    const dir = scratch(t);
    const bin = createFakeBin();
    t.after(bin.cleanup);
    const command = join(bin.binDir, 'git');
    const git = realpathSync(command);
    if (tracked) {
      put(dir, path, 'dist/\n');
      execFileSync(git, ['add', path], { cwd: dir });
    }
    const index = () => tracked ? readFileSync(join(dir, '.git/index')) : readdirSync(join(dir, '.git')).includes('index');
    const before = index();
    rmSync(command);
    writeFileSync(command, `#!/bin/sh
if [ "$4 $5 $6" = "ls-files -z --others" ]; then
  "${git}" "$@" || exit 1
  printf '%s' "$NOTE" > "$DEST"
  exit 0
fi
exec "${git}" "$@"
`, { mode: 0o755 });
    const result = runInstaller(dir, { args: ['--skip-skills'], env: { PATH: bin.binDir, DEST: join(dir, path), NOTE: note } });
    assert.equal(text(dir, path), note);
    assert.deepEqual(index(), before);
    if (note.includes('private/')) {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Done\. The kit is installed/);
    } else {
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes(path));
      assert.doesNotMatch(result.stdout, /Done\. The kit is installed|Start your harness/);
      if (path === ignore) assert.match(result.stderr, /Before saving a handoff/);
    }
  });
}
