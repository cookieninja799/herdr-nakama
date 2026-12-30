// A write the installer cannot finish leaves the user's file as it was. The write really fails
// halfway: the child runs under a file size limit smaller than the text it has to write.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { makeTempDir } from './helpers/temp.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

const KIT = join(REPO_ROOT, 'kit');
const SETTINGS = '.claude/settings.json';
const BIG = `# Mine\n\n${'Keep this rule.\n'.repeat(1000)}`;
const FILES = {
  'AGENTS.md': { script: 'merge-instructions.mjs', text: BIG, added: '<!-- herdr-nakama:start -->' },
  'CLAUDE.md': { script: 'merge-instructions.mjs', text: BIG, added: '@AGENTS.md' },
  [SETTINGS]: { script: 'install-adapters.mjs', text: JSON.stringify({ mine: BIG }), added: '"hooks"' },
};

function run(script, dir, { limit = false } = {}) {
  const command = `${limit ? 'trap "" XFSZ; ulimit -f 4; ' : ''}exec "$@"`;
  return spawnSync('bash', ['-c', command, 'bash', process.execPath, join(REPO_ROOT, 'scripts', script), KIT, dir],
    { encoding: 'utf8' });
}

// A repo where `file` is the only one of the three still to be written.
function repoFor(file) {
  const dir = makeTempDir('nakama-whole-write-');
  mkdirSync(join(dir, 'docs/agents'), { recursive: true });
  mkdirSync(join(dir, '.claude'));
  writeFileSync(join(dir, 'docs/agents/staffing.json'), JSON.stringify({ roles: { shipwright: [{ harness: 'claude-code' }] } }));
  assert.equal(run('merge-instructions.mjs', dir).status, 0);
  writeFileSync(join(dir, file), FILES[file].text);
  return dir;
}

const names = (dir) => readdirSync(dir, { recursive: true }).sort();
const mode = (path) => statSync(path).mode & 0o7777;
const asRoot = process.getuid?.() === 0 && 'root ignores file modes';

for (const [file, { script, text, added }] of Object.entries(FILES)) {
  it(`${file}: a write that fails halfway changes nothing and leaves no extra file`, () => {
    const dir = repoFor(file);
    const before = names(dir);
    const result = run(script, dir, { limit: true });
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /EFBIG/);
    assert.equal(readFileSync(join(dir, file), 'utf8'), text);
    assert.deepEqual(names(dir), before);
  });

  it(`${file}: a link stays a link, and the mode does not change`, () => {
    const dir = repoFor(file);
    const path = join(dir, file);
    const real = join(dir, 'shared', basename(file));
    mkdirSync(dirname(real));
    writeFileSync(real, text);
    chmodSync(real, 0o666); // a mode the usual umask would narrow
    rmSync(path);
    symlinkSync(real, path);
    const before = names(dir);

    assert.notEqual(run(script, dir, { limit: true }).status, 0);
    assert.equal(readFileSync(real, 'utf8'), text);
    assert.deepEqual(names(dir), before);

    const result = run(script, dir);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(lstatSync(path).isSymbolicLink());
    assert.equal(readlinkSync(path), real);
    assert.ok(readFileSync(real, 'utf8').includes(added));
    assert.equal(mode(real), 0o666);
    assert.deepEqual(names(dir), before);
  });

  it(`${file}: a read-only file is not replaced`, { skip: asRoot }, () => {
    const dir = repoFor(file);
    chmodSync(join(dir, file), 0o444);
    const before = names(dir);
    const result = run(script, dir);
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /EACCES/);
    assert.equal(readFileSync(join(dir, file), 'utf8'), text);
    assert.deepEqual(names(dir), before);
  });
}

it('CLAUDE.md linked to a file that does not exist yet creates that file', () => {
  const dir = repoFor('CLAUDE.md');
  mkdirSync(join(dir, 'shared'));
  rmSync(join(dir, 'CLAUDE.md'));
  symlinkSync('shared/claude.md', join(dir, 'CLAUDE.md'));
  const result = run('merge-instructions.mjs', dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readlinkSync(join(dir, 'CLAUDE.md')), 'shared/claude.md');
  assert.equal(readFileSync(join(dir, 'shared/claude.md'), 'utf8'), '@AGENTS.md\n');
});

it('two hard-linked names stay one file', () => {
  const dir = repoFor('AGENTS.md');
  rmSync(join(dir, 'CLAUDE.md'));
  linkSync(join(dir, 'AGENTS.md'), join(dir, 'CLAUDE.md'));
  const result = run('merge-instructions.mjs', dir);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(readFileSync(join(dir, 'CLAUDE.md'), 'utf8').includes(FILES['AGENTS.md'].added));
  assert.equal(statSync(join(dir, 'CLAUDE.md')).ino, statSync(join(dir, 'AGENTS.md')).ino);
});
