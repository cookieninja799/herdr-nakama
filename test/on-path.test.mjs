import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { delimiter, join } from 'node:path';
import { onPath } from '../kit/scripts/on-path.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempDir } from './helpers/temp.mjs';

it('distinguishes an unseen target from an absent command and prefers a visible match', () => {
  const bin = makeTempDir('path-bin-');
  const other = makeTempDir('path-other-');
  const link = join(bin, 'tool');
  const target = join(other, 'tool');
  assert.equal(onPath('tool', bin, fs), 'missing');
  fs.symlinkSync(target, link);
  assert.equal(onPath('tool', bin, fs), 'hidden');
  fs.writeFileSync(join(bin, 'plain'), '', { mode: 0o755 });
  assert.equal(onPath('plain', bin, fs), 'found');
  fs.symlinkSync('unseen', join(other, 'plain'));
  assert.equal(onPath('plain', [other, bin].join(delimiter), fs), 'found');
  fs.writeFileSync(target, '', { mode: 0o755 });
  assert.equal(onPath('tool', bin, fs), 'found');
  assert.equal(onPath(link, '', fs), 'found');
});

it('does not find a file that cannot be executed, a folder, or a link to either', () => {
  const bin = makeTempDir('path-bin-');
  const other = makeTempDir('path-other-');
  fs.writeFileSync(join(bin, 'plain'), '', { mode: 0o644 });
  fs.mkdirSync(join(bin, 'folder'));
  fs.symlinkSync(join(bin, 'plain'), join(bin, 'to-plain'));
  fs.symlinkSync(join(bin, 'folder'), join(bin, 'to-folder'));
  for (const name of ['plain', 'folder', 'to-plain', 'to-folder']) {
    assert.equal(onPath(name, bin, fs), 'missing', name);
    assert.equal(onPath(join(bin, name), '', fs), 'missing', name);
  }
  fs.writeFileSync(join(other, 'plain'), '', { mode: 0o755 });
  assert.equal(onPath('plain', [bin, other].join(delimiter), fs), 'found');
});

it('no other kit script, nor the installer, searches PATH for itself', () => {
  const scripts = join(REPO_ROOT, 'kit/scripts');
  const files = fs.readdirSync(scripts, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile()).map(e => join(e.parentPath, e.name));
  const search = /\bdelimiter\b|\bPATH\b[^\n]*\.split\(|\bcommand -v\b|['"]which['"]/;
  const own = join(scripts, 'on-path.mjs');
  assert.match(fs.readFileSync(own, 'utf8'), search);
  assert.deepEqual(files.filter(f => f !== own && search.test(fs.readFileSync(f, 'utf8'))), []);
  // Its prerequisite check runs before node is known to be there, so it may ask the shell.
  assert.doesNotMatch(fs.readFileSync(join(REPO_ROOT, 'install.sh'), 'utf8'), /\bdelimiter\b|\bPATH\b[^\n]*\.split\(/);
});
