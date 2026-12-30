import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

describe('staffing file, loader and guide (seam 1)', () => {
  it('installs staffing.json, the loader and the guide; the installed check passes, then fails on a bad rung', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      for (const f of ['docs/agents/staffing.json', 'docs/agents/staffing-guide.md', 'scripts/staffing.mjs', 'scripts/check-staffing.mjs']) {
        assert.ok(existsSync(join(repo.dir, f)), f);
      }
      assert.ok(!existsSync(join(repo.dir, 'docs', 'agents', 'staffing.md')), 'old Markdown table is gone');

      const run = () => spawnSync('node', ['scripts/check-staffing.mjs'], { cwd: repo.dir, encoding: 'utf8' });
      assert.equal(run().status, 0, run().stderr);

      const file = join(repo.dir, 'docs', 'agents', 'staffing.json');
      writeFileSync(file, readFileSync(file, 'utf8').replace('"standard"', '"bogus"'));
      const bad = run();
      assert.equal(bad.status, 1);
      assert.match(bad.stderr, /bogus/);
    } finally {
      repo.cleanup();
    }
  });

  it('the guide covers rungs, onboarding a harness and the provider rules', () => {
    const repo = createScratchRepo();
    try {
      runInstaller(repo.dir);
      const guide = readFileSync(join(repo.dir, 'docs', 'agents', 'staffing-guide.md'), 'utf8');
      assert.match(guide, /^## Rungs/m);
      assert.match(guide, /^## Onboarding a new harness/m);
      assert.match(guide, /lowest rung/i);
      assert.match(guide, /^## Provider rules/m);
      assert.match(guide, /different provider than the build/i);
      assert.match(guide, /do not stack one provider/i);
    } finally {
      repo.cleanup();
    }
  });
});

it('acceptLosses requires distinct exact rule names', async () => {
  const { checkStaffing } = await import('../kit/scripts/staffing.mjs');
  const staffing = JSON.parse(readFileSync(new URL('../kit/docs/agents/staffing.json', import.meta.url)));
  const row = staffing.roles.shipwright[0];
  for (const value of [true, 'all', [], [''], ['*'], ['one', 'one'], [1]]) {
    row.acceptLosses = value;
    assert.match(checkStaffing(staffing).errors.join('\n'), /acceptLosses/);
  }
  row.acceptLosses = ['sandbox_mode="read-only"'];
  assert.deepEqual(checkStaffing(staffing).errors, []);
});

it('ships the navigator rows in order: Claude Code first, so it stays the default, then Codex', () => {
  const staffing = JSON.parse(readFileSync(new URL('../kit/docs/agents/staffing.json', import.meta.url)));
  assert.deepEqual(staffing.roles.navigator.map((r) => `${r.harness} ${r.model}`),
    ['claude-code opus', 'claude-code sonnet', 'codex gpt-6.3-astra']);
});

it('offers high-effort Helium last for builds and reviews, with the medium row safeguards', () => {
  const { roles } = JSON.parse(readFileSync(new URL('../kit/docs/agents/staffing.json', import.meta.url)));
  for (const role of ['shipwright', 'swordsman']) {
    const rows = roles[role];
    const medium = rows.find((r) => r.harness === 'agy' && r.model === 'gemini-helium-medium');
    const high = rows.at(-1);
    assert.equal(high.model, 'gemini-helium-high', role);
    assert.equal(high.harness, 'agy');
    assert.equal(high.provider, 'google');
    assert.equal(high.rung, 'standard');
    assert.equal(high.warn, medium.warn);
    assert.deepEqual(high.reviews, medium.reviews);
  }
});

it('allows one preferred row for each role and harness, and rejects a second', async () => {
  const { checkStaffing } = await import('../kit/scripts/staffing.mjs');
  const staffing = JSON.parse(readFileSync(new URL('../kit/docs/agents/staffing.json', import.meta.url)));
  const row = (harness, model, preferred) => ({
    harness, model, provider: 'google', rung: 'standard', when: 'x', reviews: ['xai'], preferred,
  });
  const errors = () => checkStaffing(staffing).errors.filter((e) => /preferred/.test(e));

  // Another harness in the same role, and the same harness in another role, are other pairs.
  staffing.roles.shipwright.push(row('agy', 'a', true), row('codex', 'b', true), row('agy', 'c', false));
  staffing.roles.sniper.push(row('agy', 'a', true));
  assert.deepEqual(errors(), []);

  staffing.roles.shipwright.push(row('agy', 'd', true));
  assert.equal(errors().length, 1);
  assert.match(errors()[0], /shipwright\[\d+\] and shipwright\[\d+\] are both preferred for harness agy; keep "preferred": true on one/);

  staffing.roles.shipwright.pop();
  for (const value of ['yes', 1, null]) {
    staffing.roles.shipwright.at(-1).preferred = value;
    assert.match(errors().join('\n'), /needs preferred to be true or false/);
  }
});
