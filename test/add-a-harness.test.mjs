import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { missingAdapters, adapterFieldProblems } from '../kit/scripts/check-adapters.mjs';
import { createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempDir } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const CHECK = join(KIT, 'scripts', 'check-adapters.mjs');
const run = (...args) => spawnSync('node', [CHECK, ...args], { encoding: 'utf8' });

describe('add-a-harness check (ticket 31)', () => {
  it('passes on the shipped staffing file and adapters', () => {
    const r = run(join(KIT, 'docs/agents/staffing.json'), join(KIT, 'adapters'));
    assert.equal(r.status, 0, r.stderr);
  });

  it('fails on a fixture naming a harness with no adapter, and names it', () => {
    const dir = makeTempDir('nakama-check-');
    const staffing = JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));
    staffing.roles.sniper.push({ harness: 'unadapted-harness', model: 'm', provider: 'anthropic', rung: 'trial', when: 'x' });
    const file = join(dir, 'staffing.json');
    writeFileSync(file, JSON.stringify(staffing));
    const r = run(file, join(KIT, 'adapters'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unadapted-harness/);
    assert.doesNotMatch(r.stderr, /grok-build|claude-code/);
  });

  it('missingAdapters lists each unadapted harness once', () => {
    const s = { roles: { sniper: [{ harness: 'a' }, { harness: 'b' }], cook: [{ harness: 'a' }] } };
    assert.deepEqual(missingAdapters(s, (h) => h === 'b'), ['a']);
  });

  it('fails on an adapter with no subagents field, and names the field', () => {
    const dir = makeTempDir('nakama-check-');
    const adapters = join(dir, 'adapters');
    for (const h of ['claude-code', 'grok-build']) {
      mkdirSync(join(adapters, h), { recursive: true });
      const a = JSON.parse(readFileSync(join(KIT, 'adapters', h, 'adapter.json'), 'utf8'));
      if (h === 'grok-build') delete a.subagents;
      writeFileSync(join(adapters, h, 'adapter.json'), JSON.stringify(a));
    }
    const r = run(join(KIT, 'docs/agents/staffing.json'), adapters);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /grok-build.*subagents/);
    assert.doesNotMatch(r.stderr, /claude-code/);
  });

  it('adapterFieldProblems wants a boolean subagents', () => {
    const base = { guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['acme'] };
    assert.deepEqual(adapterFieldProblems({ ...base, subagents: true }), []);
    assert.deepEqual(adapterFieldProblems({ ...base, subagents: false }), []);
    assert.match(adapterFieldProblems({})[0], /subagents/);
    assert.match(adapterFieldProblems({ subagents: 'true' })[0], /subagents/);
  });

  it('installs the guide and check, and the installed check passes', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, result.stderr);
      for (const f of ['docs/agents/add-a-harness.md', 'scripts/check-adapters.mjs']) assert.ok(existsSync(join(repo.dir, f)), f);
      const r = spawnSync('node', ['scripts/check-adapters.mjs'], { cwd: repo.dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    } finally {
      repo.cleanup();
    }
  });

  it('the guide uses the Grok Build adapter as its worked example', () => {
    const text = readFileSync(join(KIT, 'docs/agents/add-a-harness.md'), 'utf8');
    assert.match(text, /grok-build/);
    assert.match(text, /dispatch\.mjs --check/);
  });
});
