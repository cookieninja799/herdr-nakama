import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plansDir, readPlansDir } from '../kit/scripts/plans-dir.mjs';
import { checkOdd } from './helpers/odd-inputs.mjs';
import { git, installedRepo } from './helpers/pre-commit-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-dir-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('the plans folder setting (v1 174)', () => {
  it('normalises ./, // and a trailing slash', () => {
    for (const value of ['work/plans', './work/plans', 'work//plans/', 'work/./plans']) {
      assert.equal(plansDir(value), 'work/plans', value);
    }
  });

  it('refuses a value that is not a plain folder inside the repo', () => {
    for (const value of ['', '.', './', '..', 'a/../b', '/etc', '~/p', ':p', '-p', './:p', './-p', './~p', 'a/*', 'a?', '[a]', '{a}', '(a)', '$HOME', 'a\\b', '.git', 'a/.GIT/b']) {
      assert.throws(() => plansDir(value), /plans_dir/, JSON.stringify(value));
    }
  });

  it('takes or refuses any odd value, and what it takes is a plain folder (v1 278)', () => {
    const part = '[A-Za-z0-9_][A-Za-z0-9_.-]*';
    const plain = new RegExp(`^${part}(/${part})*$`);
    checkOdd((value) => {
      let folder;
      try {
        folder = plansDir(value);
      } catch (err) {
        assert.match(err.message, /^plans_dir /);
        return;
      }
      assert.match(folder, plain);
    });
  });

  it('is docs/plans without the setting, and reads .nakama.conf with it', (t) => {
    const root = folder(t);
    assert.equal(readPlansDir(root), 'docs/plans');
    writeFileSync(join(root, '.nakama.conf'), 'check_command=true\n');
    assert.equal(readPlansDir(root), 'docs/plans');
    writeFileSync(join(root, '.nakama.conf'), 'plans_dir=work/plans/\n');
    assert.equal(readPlansDir(root), 'work/plans');
    // A bad stage is not this setting's error, and only a line feed ends a line.
    writeFileSync(join(root, '.nakama.conf'), 'stage=preview\nplans_dir=work/plans\n');
    assert.equal(readPlansDir(root), 'work/plans');
    writeFileSync(join(root, '.nakama.conf'), 'plans_dir=work/plans\u2028stage=x\n');
    assert.throws(() => readPlansDir(root), /plans_dir/);
  });
});

describe('the first plan goes where the checks look (v1 484)', () => {
  const broken = `## Tickets

| # | Ticket | Status |
| - | ------ | ------ |
| 01 | [First](issues/01-first.md) | ready-for-agent |
`;

  for (const configured of [true, false]) {
    const root = configured ? 'docs/crew-plans' : 'docs/plans';
    const other = configured ? 'docs/plans' : 'docs/crew-plans';

    it(`checks the example under ${root} with plans_dir ${configured ? 'set' : 'unset'}`, async (t) => {
      const repo = installedRepo();
      t.after(repo.cleanup);
      const { dir } = repo;
      const setting = configured ? `plans_dir=${root}\n` : '';
      writeFileSync(join(dir, '.nakama.conf'), `check_command=true\n${setting}`);

      const steps = readPlainReadme(REPO_ROOT).split('\n## First steps\n')[1].split('\n## ')[0];
      const tracker = readFileSync(join(dir, 'docs/agents/issue-tracker.md'), 'utf8');
      const layout = tracker.split('## Ticket conventions')[0];
      for (const [name, guide] of [['First steps', steps], ['Issue tracker', layout]]) {
        await t.test(name, () => {
          assert.match(guide, /`plans_dir` in `\.nakama\.conf`/);
          assert.match(guide, /[Ii]f `plans_dir` is unset, use `docs\/plans`/);
          assert.doesNotMatch(guide, /docs\/plans\//);
          assert.match(guide, /plans_dir=docs\/crew-plans/);
          // Follow the example with the fallback folder when the setting is absent.
          const example = configured ? guide : guide.replaceAll('docs/crew-plans/', 'docs/plans/');
          assert.ok(example.includes(`\`${root}/example/spec.md\``));
          assert.ok(example.includes(`\`${root}/example/issues/\``));
        });
      }
      if (configured) {
        await t.test('standalone command in Plan check', () => {
          const check = tracker.split('## Plan check')[1].split('\n## ')[0];
          assert.ok(check.includes('`node scripts/check-plans.mjs . docs/crew-plans`'));
        });
      }

      const decoy = join(dir, other, 'unrelated/spec.md');
      mkdirSync(join(dir, other, 'unrelated'), { recursive: true });
      writeFileSync(decoy, broken);
      const plan = join(dir, root, 'example');
      mkdirSync(join(plan, 'issues'), { recursive: true });
      writeFileSync(join(plan, 'spec.md'), broken);

      function runChecks(expected) {
        git(dir, 'add', '.');
        for (const [command, ...args] of [
          [process.execPath, 'scripts/check-plans.mjs', '.', root],
          [process.execPath, 'scripts/kit-self-check.mjs'],
          ['scripts/hooks/pre-commit'],
        ]) {
          const result = spawnSync(command, args, { cwd: dir, encoding: 'utf8' });
          assert.ifError(result.error);
          const output = result.stdout + result.stderr;
          assert.equal(result.status, expected, output);
          if (expected === 1) {
            assert.match(output, /example\/spec\.md/);
            assert.match(output, /missing-ticket/);
            assert.match(output, /issues\/01-first\.md/);
          }
          assert.doesNotMatch(output, /unrelated\/spec\.md/);
          assert.equal(readFileSync(decoy, 'utf8'), broken);
        }
      }

      runChecks(1);
      writeFileSync(join(plan, 'issues/01-first.md'), '**Status:** ready-for-agent\n');
      runChecks(0);
    });
  }
});
