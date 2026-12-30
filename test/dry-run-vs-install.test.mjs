import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeBin, createScratchRepo, INSTALLER_PATH, runInstaller } from './helpers/scratch-repo.mjs';

// Written by a real install but not listed by the dry run: the instruction
// files (merged, not copied from manifests) and the state record.
const NON_MANIFEST_OUTPUTS = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  '.herdr-nakama/version',
  '.herdr-nakama/manifest',
]);

function snapshotRepo(rootDir, rel = '', out = {}) {
  const full = rel ? join(rootDir, rel) : rootDir;
  for (const name of readdirSync(full).sort()) {
    if (!rel && name === '.git') continue;
    const childRel = rel ? `${rel}/${name}` : name;
    if (statSync(join(rootDir, childRel)).isDirectory()) {
      snapshotRepo(rootDir, childRel, out);
    } else {
      out[childRel] = readFileSync(join(rootDir, childRel));
    }
  }
  return out;
}

function changedPaths(before, after) {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...paths]
    .filter((p) => !before[p] || !after[p] || !before[p].equals(after[p]))
    .sort();
}

// Paths the dry run says it would create or update.
function listedPaths(stdout) {
  return stdout
    .split('\n')
    .map((line) => line.match(/^(?:create|update|merge) (.+?)(?: \(forced\))?$/))
    .filter(Boolean)
    .map((m) => m[1])
    .sort();
}

function assertDryRunMatchesInstall(setup) {
  const repo = createScratchRepo();
  try {
    setup(repo.dir);

    const dry = runInstaller(repo.dir, { args: ['--dry-run'] });
    assert.equal(dry.status, 0, `dry run stderr: ${dry.stderr}`);
    const listed = listedPaths(dry.stdout);
    assert.ok(listed.length > 0, 'dry run should list at least one file');

    const before = snapshotRepo(repo.dir);
    const real = runInstaller(repo.dir);
    assert.equal(real.status, 0, `install stderr: ${real.stderr}`);
    const after = snapshotRepo(repo.dir);

    const written = changedPaths(before, after).filter(
      (p) => !NON_MANIFEST_OUTPUTS.has(p),
    );
    assert.deepEqual(listed, written);
  } finally {
    repo.cleanup();
  }
}

describe('dry run lists exactly what a real install writes (seam 1, ticket 23)', () => {
  it('empty repo: dry run listing matches the files the real install writes', () => {
    assertDryRunMatchesInstall(() => {});
  });

  it('repo with an existing AGENTS.md: dry run listing matches the files the real install writes', () => {
    assertDryRunMatchesInstall((dir) => {
      writeFileSync(join(dir, 'AGENTS.md'), '# My Project\n\nKeep this rule.\n');
    });
  });
});

describe('a dry run says when Codex would cut the kit\'s section (v1 360)', () => {
  const CUT = /the kit's section of AGENTS\.md \(it ends at byte \d+, past Codex's default limit/;
  const LONG = `# My Project\n\n${'Keep this rule.\n'.repeat(2100)}`; // past 32 KiB

  function dryRun(files) {
    const repo = createScratchRepo();
    try {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(repo.dir, name), text);
      const before = snapshotRepo(repo.dir);
      const run = runInstaller(repo.dir, { args: ['--dry-run'] });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(changedPaths(before, snapshotRepo(repo.dir)), []);
      return run.stdout;
    } finally {
      repo.cleanup();
    }
  }

  it('an AGENTS.md that Codex would cut: says so', () => {
    assert.match(dryRun({ 'AGENTS.md': LONG }), CUT);
  });

  // Guard: silent before this ticket too.
  it('a short AGENTS.md, or one that Codex does not read for an override: no such line', () => {
    assert.doesNotMatch(dryRun({ 'AGENTS.md': '# My Project\n' }), CUT);
    assert.doesNotMatch(dryRun({ 'AGENTS.md': LONG, 'AGENTS.override.md': '# Mine\n' }), CUT);
  });
});

describe('481: fresh crew defaults use the only listed model', () => {
  for (const [command, model, listing] of [
    ['agy', 'gemini-4-neon-medium', 'gemini-4-neon-medium\tGemini'],
    ['codex', 'gpt-6.2-sol', '{"models":[{"slug":"gpt-6.2-sol","visibility":"list"}]}'],
    ['grok', 'grok-new', '* grok-new'],
    ['pi', 'local-new', 'ollama  local-new'],
  ]) {
    for (const mode of ['preview', 'null input', 'accepted suggestions']) {
      it(`${command} with ${mode}`, t => {
        const repo = createScratchRepo();
        t.after(repo.cleanup);
        const bin = createFakeBin(undefined, { harnesses: [command] });
        t.after(bin.cleanup);
        writeFileSync(join(bin.binDir, command), `#!/bin/sh\necho '${listing}'\n`);
        const options = { cwd: repo.dir, env: { PATH: bin.binDir, HOME: bin.binDir, TMPDIR: bin.binDir },
          encoding: 'utf8', timeout: 30_000 };
        const preview = mode === 'preview';
        const before = snapshotRepo(repo.dir);
        const args = [INSTALLER_PATH, '--skip-skills', ...(preview ? ['--dry-run'] : []), repo.dir];
        const result = mode === 'accepted suggestions'
          ? spawnSync('/bin/bash', ['-c', "printf '\\n\\nn\\n' | /bin/bash \"$@\"", 'sh', ...args], options)
          : spawnSync('/bin/bash', args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
        assert.equal(result.status, 0, result.stderr);
        const harness = command === 'grok' ? 'grok-build' : command;
        const output = result.stdout + result.stderr;
        if (mode === 'accepted suggestions') {
          assert.ok(result.stderr.includes(`> 1. ${harness}:${model} `), result.stderr);
        }
        for (const role of ['navigator', 'shipwright']) {
          const row = output.split('\n').find(line => line.includes(`${role} →`));
          assert.equal(row?.trim(), `${role} → ${harness}:${model}`);
        }
        if (preview) {
          assert.deepEqual(snapshotRepo(repo.dir), before);
          return;
        }
        const { roles } = JSON.parse(readFileSync(join(repo.dir, 'docs/agents/staffing.json')));
        for (const role of ['navigator', 'shipwright']) assert.equal(roles[role][0].model, model);
        const issues = join(repo.dir, 'docs/plans/sample/issues');
        mkdirSync(issues, { recursive: true });
        writeFileSync(join(issues, '481-example.md'), '# Example');
        const plan = spawnSync(process.execPath, ['scripts/dispatch.mjs', 'shipwright', '481',
          '--workspace', 'w1', '--dry-run', ...(command === 'pi' ? ['--clone'] : [])], options);
        assert.equal(plan.status, 0, plan.stderr);
        const start = JSON.parse(plan.stdout).command;
        assert.ok(start.includes(`'--model' '${model}'`), start);
      });
    }
  }
});
