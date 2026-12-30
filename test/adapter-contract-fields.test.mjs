import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, chmodSync, cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { validateAdapter } from '../scripts/adapter.mjs';
import { adapterFieldProblems, adapterWarnings, rowAdapterProblems } from '../kit/scripts/check-adapters.mjs';
import { buildStartCommand } from '../kit/scripts/dispatch-core.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

const KIT = join(REPO_ROOT, 'kit');
const CHECK = join(KIT, 'scripts', 'check-adapters.mjs');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');
const runCheck = (...args) => spawnSync('node', [CHECK, ...args], { encoding: 'utf8' });

const VALID_HOOKS_ADAPTER = {
  harness: 'sample-harness',
  name: 'Sample Harness',
  start: { command: 'sample', args: ['--model', '{model}', '{prompt}'] },
  instructions: { file: 'AGENTS.md' },
  subagents: true,
  skillsDir: '.sample/skills',
  guard: 'hooks',
  trust: { kind: 'none', checkedVersion: '1.0.0' },
  providers: ['acme'],
};

function withCheckFixture({ staffing, adapters }, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-contract-'));
  try {
    const staffingPath = join(dir, 'staffing.json');
    const adaptersDir = join(dir, 'adapters');
    writeFileSync(staffingPath, JSON.stringify(staffing));
    for (const [harness, adapter] of Object.entries(adapters)) {
      mkdirSync(join(adaptersDir, harness), { recursive: true });
      writeFileSync(join(adaptersDir, harness, 'adapter.json'), JSON.stringify(adapter));
    }
    return fn({ staffingPath, adaptersDir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function baseStaffing() {
  return JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));
}

describe('adapter contract: guard, trust, providers (multi-lane 01)', () => {
  it('accepts a valid hooks adapter with guard, trust and providers', () => {
    assert.deepEqual(validateAdapter(VALID_HOOKS_ADAPTER), []);
    assert.deepEqual(adapterFieldProblems(VALID_HOOKS_ADAPTER), []);
  });

  it('allows optional plain first-run lines without flags', () => {
    const check = firstRun => adapterFieldProblems({ ...VALID_HOOKS_ADAPTER, firstRun });
    assert.deepEqual(check(['Sample may ask for folder trust.']), []);
    for (const bad of ['text', [1], [' '], ['two\nlines'], ['try --skip'], ['use -x']]) {
      assert.match(check(bad).join(' '), /firstRun/);
    }
  });

  it('refuses a flag after any punctuation and keeps hyphenated words (v1 144)', () => {
    const check = line => adapterFieldProblems({ ...VALID_HOOKS_ADAPTER, firstRun: [line] });
    for (const bad of ['--yolo', 'use `--yolo`', 'skip it (--skip)', 'pass "-y"', 'done a.--yolo', 'set flag=--yolo']) {
      assert.match(check(bad).join(' '), /firstRun/, bad);
    }
    for (const good of ['command-line', 'a read-only run', 'trust it - then wait', 'trust it -- then wait', 'an 8-bit caf\u00e9-style screen']) {
      assert.deepEqual(check(good), [], good);
    }
  });

  it('accepts flag and prompt trust shapes', () => {
    const flagAdapter = {
      ...VALID_HOOKS_ADAPTER,
      trust: { kind: 'flag', flag: '--trust', checkedVersion: '2.0.0' },
    };
    const promptAdapter = {
      ...VALID_HOOKS_ADAPTER,
      trust: { kind: 'prompt', text: 'Trust this folder?', keys: 'Enter', checkedVersion: '1.2.0' },
    };
    assert.deepEqual(validateAdapter(flagAdapter), []);
    assert.deepEqual(adapterFieldProblems(flagAdapter), []);
    assert.deepEqual(validateAdapter(promptAdapter), []);
    assert.deepEqual(adapterFieldProblems(promptAdapter), []);
  });

  for (const field of ['guard', 'trust', 'providers']) {
    it(`fails validateAdapter and add-a-harness check when ${field} is missing, naming ${field}`, () => {
      const broken = { ...VALID_HOOKS_ADAPTER };
      delete broken[field];
      assert.ok(validateAdapter(broken).some((e) => e.includes(field)), `validateAdapter did not name ${field}`);
      assert.ok(adapterFieldProblems(broken).some((e) => e.includes(field)), `adapterFieldProblems did not name ${field}`);

      const claude = {
        ...JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8')),
        guard: 'hooks',
        trust: { kind: 'prompt', text: 'Trust?', keys: 'Enter', checkedVersion: '2.x' },
        providers: ['anthropic'],
      };
      const grok = {
        ...JSON.parse(readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8')),
        guard: 'hooks',
        trust: { kind: 'flag', flag: '--trust', checkedVersion: '2.0.9' },
        providers: ['xai'],
      };
      delete grok[field];

      const r = withCheckFixture(
        { staffing: baseStaffing(), adapters: { 'claude-code': claude, 'grok-build': grok } },
        ({ staffingPath, adaptersDir }) => runCheck(staffingPath, adaptersDir),
      );
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`grok-build.*${field}`));
    });
  }

  it('refuses invalid guard, trust and providers values', () => {
    assert.ok(validateAdapter({ ...VALID_HOOKS_ADAPTER, guard: 'magic' }).some((e) => e.includes('guard')));
    assert.ok(adapterFieldProblems({ ...VALID_HOOKS_ADAPTER, guard: 'magic' }).some((e) => e.includes('guard')));

    assert.ok(validateAdapter({ ...VALID_HOOKS_ADAPTER, trust: { kind: 'none' } }).some((e) => e.includes('trust')));
    assert.ok(validateAdapter({ ...VALID_HOOKS_ADAPTER, trust: { kind: 'flag', checkedVersion: '1.0' } }).some((e) => e.includes('trust')));
    assert.ok(validateAdapter({ ...VALID_HOOKS_ADAPTER, trust: { kind: 'prompt', text: 'Trust?', checkedVersion: '1.0' } }).some((e) => e.includes('trust')));
    assert.ok(validateAdapter({ ...VALID_HOOKS_ADAPTER, trust: { kind: 'other', checkedVersion: '1.0' } }).some((e) => e.includes('trust')));

    assert.ok(validateAdapter({ ...VALID_HOOKS_ADAPTER, providers: [] }).some((e) => e.includes('providers')));
    assert.ok(validateAdapter({ ...VALID_HOOKS_ADAPTER, providers: 'acme' }).some((e) => e.includes('providers')));
    assert.ok(validateAdapter({ ...VALID_HOOKS_ADAPTER, providers: [''] }).some((e) => e.includes('providers')));
  });
});

describe('adapter contract: toolSets (multi-lane 01)', () => {
  const startLineAdapter = {
    ...VALID_HOOKS_ADAPTER,
    guard: 'start-line',
    start: { command: 'sample', args: ['--model', '{model}', '{toolset}', '{prompt}'] },
    toolSets: {
      'read-only': ['--tools', 'read,grep,find,ls'],
      review: ['--tools', 'read,grep,find,ls,bash'],
      build: [],
      coordinate: ['--tools', 'read,grep,find,ls'],
    },
  };

  const settingsHeadlessAdapter = {
    ...VALID_HOOKS_ADAPTER,
    guard: 'settings',
    toolSets: {
      review: ['--mode', 'plan', '--settings', 'reviewer-settings.json'],
      'review-headless': {
        headless: true,
        reason: 'tool guard and output shape: non-interactive JSON review when a row opts in',
        args: ['-p', '--model', '{model}', '--settings', 'reviewer-settings.json', '{prompt}'],
      },
    },
  };

  it('accepts a start-line adapter with known toolSets and a settings adapter with a headless toolSet', () => {
    assert.deepEqual(validateAdapter(startLineAdapter), []);
    assert.deepEqual(adapterFieldProblems(startLineAdapter), []);
    assert.deepEqual(validateAdapter(settingsHeadlessAdapter), []);
    assert.deepEqual(adapterFieldProblems(settingsHeadlessAdapter), []);
  });

  for (const guard of ['start-line', 'settings']) {
    it(`fails when a ${guard} adapter has no toolSets or empty toolSets`, () => {
      const noSets = { ...VALID_HOOKS_ADAPTER, guard };
      assert.ok(validateAdapter(noSets).some((e) => e.includes('toolSets')));
      assert.ok(adapterFieldProblems(noSets).some((e) => e.includes('toolSets')));

      const emptySets = { ...VALID_HOOKS_ADAPTER, guard, toolSets: {} };
      assert.ok(validateAdapter(emptySets).some((e) => e.includes('toolSets')));
      assert.ok(adapterFieldProblems(emptySets).some((e) => e.includes('toolSets')));

      const claude = {
        ...JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8')),
        guard: 'hooks',
        trust: { kind: 'prompt', text: 'Trust?', keys: 'Enter', checkedVersion: '2.x' },
        providers: ['anthropic'],
      };
      const grok = {
        ...JSON.parse(readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8')),
        guard,
        trust: { kind: 'flag', flag: '--trust', checkedVersion: '2.0.9' },
        providers: ['xai'],
      };
      delete grok.toolSets;
      const r = withCheckFixture(
        { staffing: baseStaffing(), adapters: { 'claude-code': claude, 'grok-build': grok } },
        ({ staffingPath, adaptersDir }) => runCheck(staffingPath, adaptersDir),
      );
      assert.equal(r.status, 1);
      assert.match(r.stderr, /grok-build.*toolSets/);
    });
  }

  it('fails when toolSets contains an unknown tool set name, naming it', () => {
    const unknown = {
      ...startLineAdapter,
      toolSets: { ...startLineAdapter.toolSets, deploy: ['--all'] },
    };
    assert.ok(validateAdapter(unknown).some((e) => e.includes('toolSets') && e.includes('deploy')));
    assert.ok(adapterFieldProblems(unknown).some((e) => e.includes('toolSets') && e.includes('deploy')));

    const hooksWithUnknown = { ...VALID_HOOKS_ADAPTER, toolSets: { admin: [] } };
    assert.ok(validateAdapter(hooksWithUnknown).some((e) => e.includes('toolSets') && e.includes('admin')));
    assert.ok(adapterFieldProblems(hooksWithUnknown).some((e) => e.includes('toolSets') && e.includes('admin')));
  });

  it('fails on malformed toolSet entry values', () => {
    const badString = { ...startLineAdapter, toolSets: { build: '--all' } };
    assert.ok(validateAdapter(badString).some((e) => e.includes('toolSets')));
    assert.ok(adapterFieldProblems(badString).some((e) => e.includes('toolSets')));

    const badHeadless = { ...settingsHeadlessAdapter, toolSets: { review: { headless: true } } };
    assert.ok(validateAdapter(badHeadless).some((e) => e.includes('toolSets')));
    assert.ok(adapterFieldProblems(badHeadless).some((e) => e.includes('toolSets')));
  });

  it('fails when a headless toolSet has a missing or blank reason, naming reason', () => {
    const noReason = {
      ...settingsHeadlessAdapter,
      toolSets: {
        'review-headless': {
          headless: true,
          args: ['-p', '--model', '{model}', '{prompt}'],
        },
      },
    };
    assert.ok(validateAdapter(noReason).some((e) => e.includes('toolSets') && e.includes('reason')));
    assert.ok(adapterFieldProblems(noReason).some((e) => e.includes('toolSets') && e.includes('reason')));

    for (const blank of ['', '   ', '\t\n']) {
      const blankReason = {
        ...settingsHeadlessAdapter,
        toolSets: {
          'review-headless': {
            headless: true,
            reason: blank,
            args: ['-p', '--model', '{model}', '{prompt}'],
          },
        },
      };
      assert.ok(validateAdapter(blankReason).some((e) => e.includes('toolSets') && e.includes('reason')), `expected failure for ${JSON.stringify(blank)}`);
      assert.ok(adapterFieldProblems(blankReason).some((e) => e.includes('toolSets') && e.includes('reason')), `expected failure for ${JSON.stringify(blank)}`);
    }
  });
});

describe('add-a-harness check: staffing row vs adapter (multi-lane 01)', () => {
  const claudeFixture = {
    ...JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8')),
    guard: 'hooks',
    trust: { kind: 'prompt', text: 'Trust?', keys: 'Enter', checkedVersion: '2.x' },
    providers: ['anthropic'],
  };
  const grokFixture = {
    ...JSON.parse(readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8')),
    guard: 'hooks',
    trust: { kind: 'flag', flag: '--trust', checkedVersion: '2.0.9' },
    providers: ['xai'],
  };
  const piFixture = JSON.parse(readFileSync(join(KIT, 'adapters/pi/adapter.json'), 'utf8'));
  const agyFixture = JSON.parse(readFileSync(join(KIT, 'adapters/agy/adapter.json'), 'utf8'));
  const codexFixture = JSON.parse(readFileSync(join(KIT, 'adapters/codex/adapter.json'), 'utf8'));

  it('refuses a staffing row whose provider is not in its adapter providers, naming both', () => {
    const staffing = baseStaffing();
    staffing.roles.sniper.push({
      harness: 'grok-build',
      model: 'wrong-model',
      provider: 'anthropic',
      rung: 'trial',
      when: 'disallowed provider test',
    });

    const problems = rowAdapterProblems(staffing, { 'claude-code': claudeFixture, 'grok-build': grokFixture });
    assert.ok(problems.some((p) => p.includes('anthropic') && p.includes('grok-build')), JSON.stringify(problems));

    const r = withCheckFixture(
      { staffing, adapters: { 'claude-code': claudeFixture, 'grok-build': grokFixture } },
      ({ staffingPath, adaptersDir }) => runCheck(staffingPath, adaptersDir),
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /anthropic/);
    assert.match(r.stderr, /grok-build/);
  });

  it('allows rows whose providers are listed by their adapters', () => {
    const staffing = baseStaffing();
    assert.deepEqual(
      rowAdapterProblems(staffing, { 'claude-code': claudeFixture, 'grok-build': grokFixture, pi: piFixture, agy: agyFixture, codex: codexFixture }),
      [],
    );
    const r = withCheckFixture(
      { staffing, adapters: { 'claude-code': claudeFixture, 'grok-build': grokFixture, pi: piFixture, agy: agyFixture, codex: codexFixture } },
      ({ staffingPath, adaptersDir }) => runCheck(staffingPath, adaptersDir),
    );
    assert.equal(r.status, 0, r.stderr);
  });

  it('refuses a row without backend on a {backend} adapter, and allows it when backend is set', () => {
    const backendAdapter = {
      ...VALID_HOOKS_ADAPTER,
      harness: 'backend-harness',
      start: { command: 'sample', args: ['--provider', '{backend}', '--model', '{model}', '{prompt}'] },
      providers: ['acme'],
    };

    const missingBackend = baseStaffing();
    missingBackend.roles.sniper.push({
      harness: 'backend-harness',
      model: 'm1',
      provider: 'acme',
      rung: 'trial',
      when: 'missing backend test',
    });
    const problems = rowAdapterProblems(missingBackend, {
      'claude-code': claudeFixture,
      'grok-build': grokFixture, pi: piFixture, agy: agyFixture, codex: codexFixture,
      'backend-harness': backendAdapter,
    });
    assert.ok(problems.some((p) => p.includes('backend') && p.includes('backend-harness')), JSON.stringify(problems));

    const rFail = withCheckFixture(
      {
        staffing: missingBackend,
        adapters: { 'claude-code': claudeFixture, 'grok-build': grokFixture, pi: piFixture, agy: agyFixture, codex: codexFixture, 'backend-harness': backendAdapter },
      },
      ({ staffingPath, adaptersDir }) => runCheck(staffingPath, adaptersDir),
    );
    assert.equal(rFail.status, 1);
    assert.match(rFail.stderr, /backend/);
    assert.match(rFail.stderr, /backend-harness/);

    const withBackend = baseStaffing();
    withBackend.roles.sniper.push({
      harness: 'backend-harness',
      model: 'm1',
      provider: 'acme',
      backend: 'acme-cloud',
      rung: 'trial',
      when: 'with backend test',
    });
    assert.deepEqual(
      rowAdapterProblems(withBackend, {
        'claude-code': claudeFixture,
        'grok-build': grokFixture, pi: piFixture, agy: agyFixture, codex: codexFixture,
        'backend-harness': backendAdapter,
      }),
      [],
    );
    const rOk = withCheckFixture(
      {
        staffing: withBackend,
        adapters: { 'claude-code': claudeFixture, 'grok-build': grokFixture, pi: piFixture, agy: agyFixture, codex: codexFixture, 'backend-harness': backendAdapter },
      },
      ({ staffingPath, adaptersDir }) => runCheck(staffingPath, adaptersDir),
    );
    assert.equal(rOk.status, 0, rOk.stderr);
  });
});

describe('shipped adapters: Claude Code and Grok Build (multi-lane 01)', () => {
  it('Claude Code and Grok Build adapters pass contract validation and add-a-harness check with the new fields', () => {
    const claude = JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8'));
    const grok = JSON.parse(readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8'));

    assert.deepEqual(validateAdapter(claude), []);
    assert.deepEqual(adapterFieldProblems(claude), []);
    assert.equal(claude.guard, 'hooks');
    assert.ok(claude.providers.includes('anthropic'));
    assert.equal(claude.trust[0].checkedVersion, '2.1.354');
    assert.equal(claude.trust[0].text, '❯ No, exit\n   Yes, I trust this folder');
    assert.equal(claude.trust[0].alternateText, '❯ No, exit\n   Yes, I trust this repository');

    assert.deepEqual(validateAdapter(grok), []);
    assert.deepEqual(adapterFieldProblems(grok), []);
    assert.equal(grok.guard, 'start-line');
    assert.deepEqual(Object.keys(grok.toolSets).sort(), ['build', 'coordinate', 'read-only', 'review']);
    assert.deepEqual(grok.toolSets.build, ['--sandbox', 'workspace']);
    assert.deepEqual(grok.toolSets.coordinate.slice(0, 2), ['--permission-mode', 'dontAsk']);
    assert.ok(grok.toolSets.coordinate.includes('Edit(docs/plans/**)'));
    assert.ok(grok.start.args.includes('{toolset}'));
    assert.ok(grok.providers.includes('xai'));
    assert.equal(grok.trust?.kind, 'flag');
    assert.equal(grok.trust?.flag, '--trust');
    assert.equal(grok.trust?.checkedVersion, '2.0.9');

    const r = runCheck(join(KIT, 'docs/agents/staffing.json'), join(KIT, 'adapters'));
    assert.equal(r.status, 0, r.stderr);
  });

  it('Grok Build README cites a source for guard, toolSets, trust and providers', () => {
    const readme = readFileSync(join(KIT, 'adapters/grok-build/README.md'), 'utf8');
    for (const field of ['guard', 'toolSets', 'trust', 'providers']) {
      const row = readme.split('\n').find((line) => line.startsWith('|') && line.includes(`\`${field}\``));
      assert.ok(row, `README table missing row for ${field}`);
      const cells = row.split('|').map((c) => c.trim()).filter(Boolean);
      assert.ok(cells.length >= 3 && cells[2].length > 0, `README row for ${field} has no source: ${row}`);
    }
  });
});

describe('docs: adapter contract and add-a-harness guide (multi-lane 01)', () => {
  for (const [label, relPath] of [
    ['adapter-contract.md', 'docs/agents/adapter-contract.md'],
    ['add-a-harness.md', 'docs/agents/add-a-harness.md'],
  ]) {
    it(`${label} names the four fields, the two tokens and the fail-closed rule`, () => {
      const text = readFileSync(join(KIT, relPath), 'utf8');
      for (const field of ['guard', 'toolSets', 'trust', 'providers']) {
        assert.ok(text.includes(`\`${field}\``), `${label} missing field ${field}`);
      }
      for (const token of ['{toolset}', '{backend}']) {
        assert.ok(text.includes(token), `${label} missing token ${token}`);
      }
      assert.match(text, /fail[- ]closed/i, `${label} missing fail-closed rule`);
    });
  }
});

describe('dispatch-core: refuse unfilled start tokens (multi-lane 01)', () => {
  it('buildStartCommand refuses an adapter argument with a leftover {...} token, naming it', () => {
    const grok = JSON.parse(readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8'));
    assert.throws(
      () => buildStartCommand(grok, { model: 'grok-4.7-medium' }, 'do the review'),
      /\{toolset\}/,
    );

    const backendAdapter = {
      ...VALID_HOOKS_ADAPTER,
      start: { command: 'sample', args: ['--provider', '{backend}', '--model', '{model}', '{prompt}'] },
    };
    assert.throws(
      () => buildStartCommand(backendAdapter, { model: 'm1' }, 'do it'),
      /\{backend\}/,
    );
  });

  it('buildStartCommand still allows ordinary adapters even when the prompt contains {braces}', () => {
    const claude = JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8'));
    const cmd = buildStartCommand(claude, { model: 'sonnet' }, 'fix {toolset} handling in JSON {a: 1}', 'shipwright', 'scripts/adapters');
    assert.equal(cmd.command, 'claude');
    assert.deepEqual(cmd.args, ['--model', 'sonnet', '--settings', 'scripts/adapters/claude-code/statusline-settings.json', 'fix {toolset} handling in JSON {a: 1}']);
  });

  it('dispatch starts a Grok Build swordsman row with its review tool set filled in', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-dispatch-grok-'));
    try {
      const root = join(dir, 'repo');
      const bin = join(dir, 'bin');
      const herdrLog = join(dir, 'herdr.log');
      mkdirSync(join(root, 'docs/agents/adapters/grok-build'), { recursive: true });
      mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
      mkdirSync(bin, { recursive: true });
      execFileSync('git', ['init', '-q'], { cwd: root });
      writeFileSync(join(root, 'docs/agents/staffing.json'), readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));
      writeFileSync(join(root, 'docs/agents/adapters/grok-build/adapter.json'), readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8'));
      writeFileSync(join(root, 'docs/plans/feat/issues/01-test.md'), '# 01: test\n');
      writeFileSync(join(bin, 'grok'), '#!/bin/sh\nexit 0\n');
      chmodSync(join(bin, 'grok'), 0o755);
      const fakeHerdr = join(bin, 'herdr');
      writeFileSync(fakeHerdr, `#!/bin/sh\necho "$@" >> "${herdrLog}"\nexit 0\n`);
      chmodSync(fakeHerdr, 0o755);

      const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, DISPATCH_REPO_ROOT: root, DISPATCH_HERDR: fakeHerdr };
      delete env.HERDR_WORKSPACE_ID;
      delete env.HERDR_PANE_ID;
      const r = spawnSync('node', [DISPATCH, 'swordsman', '01', '--harness', 'grok-build', '--workspace', 'w1', '--dry-run'], {
        encoding: 'utf8',
        env,
      });
      assert.equal(r.status, 0, r.stderr);
      const { command } = JSON.parse(r.stdout);
      assert.match(command, /^'grok' '--model' 'grok-4\.7-medium' '--sandbox' 'read-only' /);
      assert.doesNotMatch(command, /\{toolset\}/);
      assert.throws(() => readFileSync(herdrLog, 'utf8'), { code: 'ENOENT' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('add-a-harness check: placeholder trust checkedVersion warning (multi-lane 01)', () => {
  it('adapterWarnings warns on placeholder checkedVersion and stays quiet on real versions', () => {
    for (const v of ['unchecked', '2.x', '2.*', 'unknown', 'TBD', '<version>']) {
      const w = adapterWarnings({ ...VALID_HOOKS_ADAPTER, trust: { kind: 'none', checkedVersion: v } });
      assert.ok(w.length > 0 && w.some((m) => m.includes('checkedVersion')), `expected warning for ${v}`);
    }
    for (const v of ['2.0.9', '1.9.0', '1.0.0-beta.1']) {
      assert.deepEqual(adapterWarnings({ ...VALID_HOOKS_ADAPTER, trust: { kind: 'none', checkedVersion: v } }), []);
    }
  });

  it('check-adapters CLI prints a warning naming the adapter and exits 0 when checkedVersion is a placeholder', () => {
    // The real claude-code entry is now checked (v1 63), so copy the adapters and set its placeholder back.
    const dir = mkdtempSync(join(tmpdir(), 'adapters-'));
    try {
      cpSync(join(KIT, 'adapters'), dir, { recursive: true });
      const f = join(dir, 'claude-code', 'adapter.json');
      const a = JSON.parse(readFileSync(f, 'utf8'));
      a.trust[0].checkedVersion = 'unchecked';
      writeFileSync(f, JSON.stringify(a));
      const r = runCheck(join(KIT, 'docs/agents/staffing.json'), dir);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /warning.*claude-code.*unchecked/i);
      assert.doesNotMatch(r.stdout, /warning.*grok-build/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('adapter contract: inputBox (v1 62)', () => {
  const BOX = { herdrAgent: 'sample', boxLine: '^> ', emptyLine: '^>\\s*$', checked: '2026-12-20', herdrVersion: '0.9.5', note: 'seen on a real pane' };
  it('is optional: an adapter with no inputBox has no problem', () => {
    assert.deepEqual(adapterFieldProblems(VALID_HOOKS_ADAPTER), []);
    assert.deepEqual(adapterFieldProblems({ ...VALID_HOOKS_ADAPTER, inputBox: null }), []);
  });
  it('a well-formed inputBox passes', () => {
    assert.deepEqual(adapterFieldProblems({ ...VALID_HOOKS_ADAPTER, inputBox: BOX }), []);
    const { herdrVersion, ...noVersion } = BOX;
    assert.deepEqual(adapterFieldProblems({ ...VALID_HOOKS_ADAPTER, inputBox: noVersion }), []);
  });
  for (const [label, box] of [
    ['not an object', 'yes'],
    ['no herdrAgent', { ...BOX, herdrAgent: undefined }],
    ['no boxLine', { ...BOX, boxLine: '' }],
    ['no emptyLine', { ...BOX, emptyLine: undefined }],
    ['an emptyLine that is not a regex', { ...BOX, emptyLine: '^(>' }],
    ['a boxLine that is not a regex', { ...BOX, boxLine: '[' }],
    ['no checked date', { ...BOX, checked: undefined }],
    ['no note', { ...BOX, note: '' }],
  ]) {
    it(`fails closed, naming inputBox, on ${label}`, () => {
      const problems = adapterFieldProblems({ ...VALID_HOOKS_ADAPTER, inputBox: box });
      assert.equal(problems.length, 1, problems.join('; '));
      assert.match(problems[0], /inputBox/);
    });
  }
  it('the shipped Claude Code and Grok Build adapters declare a checked inputBox; pi and Antigravity leave it out', () => {
    const read = (h) => JSON.parse(readFileSync(join(KIT, 'adapters', h, 'adapter.json'), 'utf8'));
    assert.equal(read('claude-code').inputBox?.herdrAgent, 'claude');
    assert.equal(read('grok-build').inputBox?.herdrAgent, 'grok');
    for (const h of ['claude-code', 'grok-build']) {
      assert.deepEqual(adapterFieldProblems(read(h)), [], h);
      assert.match(read(h).inputBox.checked, /^\d{4}-\d{2}-\d{2}$/, h);
    }
    assert.equal(read('pi').inputBox, undefined);
    assert.equal(read('agy').inputBox, undefined);
  });
  it('the contract and the add-a-harness guide describe inputBox', () => {
    for (const rel of ['docs/agents/adapter-contract.md', 'docs/agents/add-a-harness.md']) {
      const text = readFileSync(join(KIT, rel), 'utf8');
      assert.ok(text.includes('`inputBox`'), rel);
      assert.match(text, /emptyLine/, rel);
    }
  });
  it('a scratch install lands the Claude Code adapter README that carries the inputBox row', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, `install stderr: ${res.stderr}`);
      const landed = join(repo.dir, 'docs/agents/adapters/claude-code/README.md');
      assert.ok(existsSync(landed), 'install did not land the Claude Code adapter README');
      assert.ok(readFileSync(landed, 'utf8').includes('`inputBox`'));
    } finally {
      repo.cleanup();
    }
  });
});

it('requires a complete build profile declaration and matching argument', () => {
  const adapter = JSON.parse(readFileSync(join(KIT, 'adapters/codex/adapter.json')));
  assert.deepEqual(adapterFieldProblems(adapter), []);
  for (const buildProfile of [undefined, {}, { ...adapter.buildProfile, prefix: '../escape' }, { ...adapter.buildProfile, writeEntry: '' }]) {
    assert.match(adapterFieldProblems({ ...adapter, buildProfile }).join(' '), /buildProfile/);
  }
  assert.match(adapterFieldProblems({ ...adapter, toolSets: { build: [] } }).join(' '), /buildProfile/);
});

it('takes optional savedTables in a build profile and refuses a malformed list', () => {
  const adapter = JSON.parse(readFileSync(join(KIT, 'adapters/codex/adapter.json')));
  const problems = savedTables => adapterFieldProblems({ ...adapter, buildProfile: { ...adapter.buildProfile, savedTables } }).join(' ');
  assert.equal(problems(undefined), '');
  assert.equal(problems([{ table: 'one', line: '(two) = 1' }]), '');
  for (const bad of [null, {}, ['one'], [{ table: 'one' }], [{ table: '(', line: '(two)' }], [{ table: 'one', line: 'no group' }]]) {
    assert.match(problems(bad), /savedTables/, JSON.stringify(bad));
  }
});

it('optional starter models name a supported provider, distinct ids and a date', () => {
  const starter = { provider: 'acme', builder: 'one', reviewer: 'two', dated: '2026-12-21' };
  const problems = value => adapterFieldProblems({ ...VALID_HOOKS_ADAPTER, starter: value });
  assert.deepEqual(problems(starter), []);
  for (const bad of [null, { reviewer: 'one' }, { builder: '' }, { dated: 'later' }, { provider: 'unknown' }]) {
    assert.ok(problems(bad === null ? null : { ...starter, ...bad })
      .some(problem => problem.includes('starter')));
  }
});

it('keeps coordinator launchers inside their own adapter and requires a coordinate set', () => {
  const adapter = JSON.parse(readFileSync(join(KIT, 'adapters/codex/adapter.json')));
  for (const coordinateScript of ['../start.mjs', 'other/start.mjs', 'codex/start.mjs --flag', null]) {
    assert.match(adapterFieldProblems({ ...adapter, coordinateScript }).join(' '), /coordinateScript/);
  }
  assert.match(adapterFieldProblems({ ...adapter, toolSets: { build: [] } }).join(' '), /coordinateScript/);
});

it('effort is optional and, when present, says how the harness takes a level (crew-habits 11)', () => {
  const adapter = JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json')));
  const problems = effort => adapterFieldProblems({ ...adapter, effort }).filter(p => p.includes('effort'));
  assert.ok(adapter.effort);
  assert.deepEqual(problems(adapter.effort), []);
  assert.deepEqual(problems(undefined), []);
  for (const bad of [null, 'high', {}, { args: ['--effort'] }, { args: ['{effort}', '{effort}'] }, { levels: [] }, { levels: ['low', 'low'] }, { levels: ['a b'] }, { env: 'not a name' },
    { args: ['{effort}{oops}'] }, { args: ['{{effort}}'] }, { args: ['{e{effort}}'] }, { args: ['{}', '{effort}'] }, { args: ['{model}', '{effort}'] }, { env: 'NAKAMA_CALL_ID' }, { env: 'NAKAMA_AGENT' }, { env: 'PATH' }]) {
    const value = bad && typeof bad === 'object' && Object.keys(bad).length ? { ...adapter.effort, ...bad } : bad;
    assert.equal(problems(value).length, 1, JSON.stringify(bad));
  }
  const noToolset = { ...adapter, start: { ...adapter.start, args: ['{model}', '{prompt}'] } };
  assert.match(adapterFieldProblems(noToolset).join(), /effort needs \{toolset\}/);
});

it('a row effort must be a level its adapter lists; an adapter without the field accepts any (crew-habits 11)', () => {
  const adapters = { sample: { ...VALID_HOOKS_ADAPTER, effort: { args: ['--effort', '{effort}'], levels: ['low', 'high'] } }, plain: VALID_HOOKS_ADAPTER };
  const problems = (harness, effort) => rowAdapterProblems({ roles: { doctor: [{ harness, provider: 'acme', effort }] } }, adapters);
  assert.deepEqual([problems('sample', 'high'), problems('sample', undefined), problems('plain', 'huge')], [[], [], []]);
  assert.match(problems('sample', 'huge').join(), /doctor\[0\].*effort "huge".*low, high/);
});

it('v1 255 accepts an optional readEntry and rejects malformed templates', () => {
  const adapter = JSON.parse(readFileSync(join(KIT, 'adapters/codex/adapter.json')));
  const problems = readEntry => adapterFieldProblems({ ...adapter, buildProfile: { ...adapter.buildProfile, readEntry } });
  assert.deepEqual(problems(undefined), []);
  assert.deepEqual(problems('{path} = "read"'), []);
  for (const bad of [null, 1, '', 'read', '{path} {path}', '{path}\nother']) {
    assert.match(problems(bad).join(' '), /buildProfile.readEntry/, JSON.stringify(bad));
  }
});

it('v1 255 documents the build permissions and Claude Code checks', () => {
  const contract = readFileSync(join(KIT, 'docs/agents/adapter-contract.md'), 'utf8');
  assert.match(contract, /^\| `buildDirectoryFlag` .*Antigravity.*`--add-dir`.*whole directories/m);
  assert.match(contract, /^\| `buildProfile` .*readEntry.*commondir.*gitdir.*config\.worktree/m);
  assert.match(contract, /Asks before reading .*\`less\`.*\`more\`/);
  assert.match(contract, /corpus test in the kit's own repo/);
  assert.match(contract, /Command-shape hook.*forced pushes.*core\.hooksPath.*alias\./);
  assert.match(contract, /Command-shape hook.*refuses `env` with options, `git --config-env` and `git --attr-source`/);
});

it('v1 255 documents coordinator scope, profile and settings writes, and a decline', () => {
  const page = readFileSync(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
  assert.match(page, /NAKAMA_COORDINATOR_ROOT.*common Git directory/);
  assert.match(page, /build profile in .*CODEX_HOME.*settings file in .*temporary folder/);
  assert.doesNotMatch(page, /kit writes nothing outside/);
  assert.match(page, /After a no, .*no keys.*no trust flag.*reports/);
});
