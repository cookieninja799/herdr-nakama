import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseStaffing, validateStaffing } from '../kit/scripts/staffing.mjs';
import { REPO_ROOT, createTempGitDir } from './helpers/scratch-repo.mjs';
import { makeTempDir } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const CHECK = join(KIT, 'scripts', 'check-staffing.mjs');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');
const shipped = JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));

const row = (o = {}) => ({ harness: 'stub-harness', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x', ...o });
const grok = (o = {}) => row({ model: 'grok-x', provider: 'xai', ...o });

// An ordinary staffing file; `tweak` edits the swordsman and shipwright rows.
function file({ shipwright, swordsman } = {}) {
  return {
    roles: {
      navigator: [row({ model: 'opus', rung: 'trusted' })],
      helmsman: [row()],
      shipwright: shipwright ?? [grok()],
      sniper: [grok()],
      swordsman: swordsman ?? [row({ reviews: ['xai'] }), grok({ reviews: ['anthropic'] })],
      musician: [row({ model: 'haiku' })],
      cook: [row()],
      doctor: [row()],
      archaeologist: [row()],
    },
    calls: structuredClone(shipped.calls),
  };
}
const load = (s) => parseStaffing(JSON.stringify(s));

// Fixtures for the rule itself.
const sameProviderDiffModel = () => file({
  shipwright: [grok(), row({ model: 'sonnet' })],
  swordsman: [row({ model: 'opus', reviews: ['anthropic', 'xai'] }), grok({ reviews: ['anthropic'] })],
});
const sameProviderSameModel = () => file({
  shipwright: [grok(), row({ model: 'sonnet' })],
  swordsman: [row({ model: 'sonnet', reviews: ['anthropic', 'xai'] }), grok({ reviews: ['anthropic'] })],
});
const twoBuilders = (reviewerModel) => file({
  shipwright: [grok(), row({ model: 'sonnet' }), row({ model: 'haiku' })],
  swordsman: [row({ model: reviewerModel, reviews: ['anthropic', 'xai'] }), grok({ reviews: ['anthropic'] })],
});

describe('same-provider reviewer (loader)', () => {
  it('accepts a different model with one warning naming both models and the fix', () => {
    const r = load(sameProviderDiffModel());
    assert.deepEqual(r.errors, []);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /opus/);
    assert.match(r.warnings[0], /sonnet/);
    assert.match(r.warnings[0], /another provider/);
  });

  it('warns about the same model', () => {
    const r = load(sameProviderSameModel());
    assert.deepEqual(r.errors, []);
    assert.match(r.warnings[0], /swordsman\[0\].*same model.*sonnet/);
    assert.match(r.warnings[0], /another provider/);
  });

  it('with two builder rows on one provider: matching one warns, matching both warns', () => {
    const one = load(twoBuilders('sonnet'));
    assert.deepEqual(one.errors, []);
    assert.equal(one.warnings.length, 1);
    const both = file({
      shipwright: [grok(), row({ model: 'sonnet' }), row({ model: 'sonnet', rung: 'trial' })],
      swordsman: [row({ model: 'sonnet', reviews: ['anthropic', 'xai'] }), grok({ reviews: ['anthropic'] })],
    });
    assert.ok(load(both).warnings.some((e) => /same model/.test(e)));
    const none = load(twoBuilders('opus'));
    assert.deepEqual(none.errors, []);
    assert.equal(none.warnings.length, 1);
  });

  it('keeps refusing a row that lists its own provider when no shipwright row is on it', () => {
    const s = file({ swordsman: [row({ reviews: ['xai', 'anthropic'] }), grok({ reviews: ['anthropic'] })] });
    const errors = validateStaffing(s);
    assert.ok(errors.some((e) => /swordsman\[0\].*own provider.*anthropic/.test(e)), errors.join('\n'));
  });

  it('validateStaffing still returns a plain list of errors', () => {
    assert.ok(Array.isArray(validateStaffing(sameProviderDiffModel())));
    assert.deepEqual(validateStaffing(sameProviderDiffModel()), []);
  });
});

describe('ordinary staffing files stay accepted with no warning', () => {
  it('the shipped file', () => {
    const r = load(shipped);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });
  it('a plain two-provider file', () => {
    const r = load(file());
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });
  it('a swordsman row on the builders provider reviewing only others, even with the same model', () => {
    const r = load(file({ shipwright: [row({ model: 'sonnet' }), grok()], swordsman: [row({ model: 'sonnet', reviews: ['xai'] }), grok({ reviews: ['anthropic'] })] }));
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });
  it('a reviewer that lists several other providers', () => {
    const r = load(file({ swordsman: [row({ reviews: ['xai', 'otherco'] }), grok({ reviews: ['anthropic'] })] }));
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });
  it('bad JSON still reports an error and no warnings', () => {
    const r = parseStaffing('{nope');
    assert.equal(r.errors.length, 1);
    assert.deepEqual(r.warnings, []);
  });
});

const scratch = () => makeTempDir('nakama-review-warning-');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));

describe('check-staffing CLI', () => {
  const runCheck = (s) => {
    const dir = scratch();
    const f = join(dir, 'staffing.json');
    writeFileSync(f, JSON.stringify(s));
    return spawnSync('node', [CHECK, f], { encoding: 'utf8', cwd: KIT });
  };
  it('prints the warning to stderr and exits 0', () => {
    const r = runCheck(sameProviderDiffModel());
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ok/);
    assert.match(r.stderr, /warning.*opus.*sonnet/i);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  });
  it('accepts the same model with a warning', () => {
    const r = runCheck(sameProviderSameModel());
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /warning.*same model/);
  });
  it('the shipped file is ok with an empty stderr', () => {
    // check-staffing reads the machine overlay from the git common directory of the
    // file it is given, so GIT_DIR points git at a temporary git directory and this
    // run never sees this checkout's real overlay (herdr-first 01).
    const g = createTempGitDir();
    try {
      const r = spawnSync('node', [CHECK, join(KIT, 'docs/agents/staffing.json')], { encoding: 'utf8', cwd: KIT, env: { ...cleanEnv(), GIT_DIR: g.gitDir } });
      assert.equal(r.status, 0);
      assert.equal(r.stderr, '');
    } finally { g.cleanup(); }
  });
});

describe('dispatch --check', () => {
  const stub = { harness: 'stub-harness', name: 'Stub', start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', subagents: false, guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['anthropic', 'xai'] };
  function runDispatch(s) {
    const root = scratch();
    mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
    writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(s));
    writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
    spawnSync('git', ['init', '-q'], { cwd: root, env: cleanEnv() });
    return spawnSync('node', [DISPATCH, '--check', 'cook'], {
      encoding: 'utf8', cwd: root, env: { ...cleanEnv(), DISPATCH_REPO_ROOT: root },
    });
  }
  it('skips setup pairing advice', () => {
    const r = runDispatch(sameProviderDiffModel());
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stderr, '');
  });
  it('prints no warning for an ordinary file', () => {
    const r = runDispatch(file());
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stderr, '');
  });
  it('accepts the same model quietly', () => {
    const r = runDispatch(sameProviderSameModel());
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
  });
});
