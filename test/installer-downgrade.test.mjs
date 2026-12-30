// v1 307: an older installer stops before it replaces a newer install.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';

const GUARD = 'scripts/land.mjs';
const RECORD = '.herdr-nakama/version';

const read = (dir, file) => readFileSync(join(dir, file), 'utf8');

function kit(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-kit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ['install.sh', 'VERSION', 'kit', 'scripts']) {
    cpSync(join(REPO_ROOT, path), join(dir, path), { recursive: true });
  }
  return (version) => {
    writeFileSync(join(dir, 'VERSION'), `${version}\n`);
    writeFileSync(join(dir, 'kit', GUARD), `${read(REPO_ROOT, `kit/${GUARD}`)}// from ${version}\n`);
    return (target, ...args) => runInstaller(target, { args, installerPath: join(dir, 'install.sh') });
  };
}

// A repo with the kit at `version`, and the function that turns the same kit into another version.
function installed(t, version) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const at = kit(t);
  const first = at(version)(repo.dir);
  assert.equal(first.status, 0, first.stderr);
  return { dir: repo.dir, at };
}

// Every file, the Git directory's too: the installer also sets a config value and keeps copies there.
const snapshot = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true }).sort()
  .filter((file) => statSync(join(dir, file)).isFile())
  .map((file) => [file, readFileSync(join(dir, file), 'latin1')]));

describe('an older installer over a newer install', () => {
  for (const args of [[], ['--force'], ['--dry-run']]) {
    it(`stops and changes nothing${args.length ? ` with ${args}` : ''}`, (t) => {
      const { dir, at } = installed(t, '0.2.0');
      const before = snapshot(dir);
      const run = at('0.1.0')(dir, ...args);
      assert.equal(run.status, 1, run.stdout);
      assert.match(run.stderr, /^Error: this repo has kit 0\.2\.0 and this installer is 0\.1\.0, so this would be a downgrade\. Nothing was written\.$/m);
      assert.match(run.stderr, /delete \.herdr-nakama\/version/);
      assert.doesNotMatch(run.stdout, /^(create|update|skip|Done)/m);
      assert.deepEqual(snapshot(dir), before);
    });
  }

  for (const [newer, older] of [['0.10.0', '0.9.0'], ['1.0.0', '0.99.99'], ['0.2.0', '0.2.0-beta.1'],
    ['0.2.0-beta.10', '0.2.0-beta.9'], ['0.2.0-beta.1.1', '0.2.0-beta.1'], ['0.2.0-rc.1', '0.2.0-beta.2'],
    ['0.2.0-beta', '0.2.0-1']]) {
    it(`${older} is older than ${newer}, and not the other way round`, (t) => {
      const { dir, at } = installed(t, newer);
      assert.equal(at(older)(dir, '--dry-run').status, 1);
      writeFileSync(join(dir, RECORD), `${older}\n`);
      const up = at(newer)(dir, '--dry-run');
      assert.equal(up.status, 0, up.stderr);
    });
  }

  it('goes ahead once the version record is deleted, as the message says', (t) => {
    const { dir, at } = installed(t, '0.2.0');
    const older = at('0.1.0');
    assert.equal(older(dir).status, 1);
    rmSync(join(dir, RECORD));
    const run = older(dir);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(read(dir, RECORD), '0.1.0\n');
    assert.match(read(dir, GUARD), /\/\/ from 0\.1\.0\n$/);
  });

  for (const [name, record] of [['a word', 'old\n'], ['empty', ''], ['blank', ' \r\n\n']]) {
    it(`says when the record is not a version (${name}), then goes on`, (t) => {
      const { dir, at } = installed(t, '0.2.0');
      writeFileSync(join(dir, RECORD), record);
      const run = at('0.1.0')(dir);
      assert.equal(run.status, 0, run.stderr);
      const notice = run.stdout.indexOf('Notice: .herdr-nakama/version does not hold a version number');
      assert.ok(notice >= 0 && notice < run.stdout.search(/^(create|update|skip) /m), run.stdout);
      assert.equal(read(dir, RECORD), '0.1.0\n');
    });
  }
});

// A guard: this passed before the change too.
it('the same version and a newer installer run as before', (t) => {
  const { dir, at } = installed(t, '0.2.0');
  const same = at('0.2.0')(dir);
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /^Nothing changed\.$/m);
  const newer = at('0.3.0')(dir);
  assert.equal(newer.status, 0, newer.stderr);
  assert.match(newer.stdout, /^update scripts\/land\.mjs/m);
  assert.equal(read(dir, RECORD), '0.3.0\n');
  assert.doesNotMatch(same.stdout + newer.stdout, /downgrade|version number/);
});
