import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// Onboarding 04: the domain and standards stubs, and the helper that lists the
// standards sources a repo really has. Every run happens in a scratch repo.
const HELPER = join(REPO_ROOT, 'kit', 'scripts', 'standards-sources.mjs');
const STANDARDS_STUB = join(REPO_ROOT, 'kit', 'docs', 'agents', 'standards.md');
const DOMAIN_STUB = join(REPO_ROOT, 'kit', 'docs', 'agents', 'domain.md');

function scratch(t) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  return repo;
}

function listSources(dir, ...extra) {
  return spawnSync(process.execPath, [HELPER, dir, ...extra], { encoding: 'utf8' });
}

function put(dir, rel, text = 'x\n') {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

describe('domain and standards stubs: install (onboarding 04)', () => {
  it('writes both stubs into a scratch repo that lacks them', (t) => {
    const repo = scratch(t);
    const res = runInstaller(repo.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(existsSync(join(repo.dir, 'docs', 'agents', 'domain.md')));
    assert.ok(existsSync(join(repo.dir, 'docs', 'agents', 'standards.md')));
  });

  it('leaves an existing file of either name unchanged', (t) => {
    const repo = scratch(t);
    put(repo.dir, 'docs/agents/domain.md', 'my own domain notes\n');
    put(repo.dir, 'docs/agents/standards.md', 'my own standards\n');
    const res = runInstaller(repo.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(join(repo.dir, 'docs/agents/domain.md'), 'utf8'), 'my own domain notes\n');
    assert.equal(readFileSync(join(repo.dir, 'docs/agents/standards.md'), 'utf8'), 'my own standards\n');
    // A second run changes nothing either.
    assert.equal(runInstaller(repo.dir).status, 0);
    assert.equal(readFileSync(join(repo.dir, 'docs/agents/standards.md'), 'utf8'), 'my own standards\n');
  });

  it('writes the missing stub next to an existing one without touching it', (t) => {
    const repo = scratch(t);
    put(repo.dir, 'docs/agents/domain.md', 'my own domain notes\n');
    assert.equal(runInstaller(repo.dir).status, 0);
    assert.equal(readFileSync(join(repo.dir, 'docs/agents/domain.md'), 'utf8'), 'my own domain notes\n');
    assert.match(readFileSync(join(repo.dir, 'docs/agents/standards.md'), 'utf8'), /standards/i);
  });

  it('ships the helper with the kit', (t) => {
    const repo = scratch(t);
    assert.equal(runInstaller(repo.dir).status, 0);
    assert.ok(existsSync(join(repo.dir, 'scripts', 'standards-sources.mjs')));
  });
});

describe('standards-sources helper (onboarding 04)', () => {
  it('prints nothing for an empty repo', (t) => {
    const repo = scratch(t);
    const res = listSources(repo.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), '');
  });

  it('lists the sources that exist and only those', (t) => {
    const repo = scratch(t);
    put(repo.dir, 'CONTRIBUTING.md');
    put(repo.dir, 'GLOSSARY.md');
    put(repo.dir, 'VISION.md');
    put(repo.dir, '.editorconfig');
    put(repo.dir, 'eslint.config.js');
    const res = listSources(repo.dir);
    assert.equal(res.status, 0, res.stderr);
    for (const f of ['CONTRIBUTING.md', 'GLOSSARY.md', 'VISION.md', '.editorconfig', 'eslint.config.js']) {
      assert.ok(res.stdout.includes(f), `missing ${f}: ${res.stdout}`);
    }
    for (const f of ['STYLE.md', '.prettierrc', 'ruff.toml', 'docs/VISION.md']) {
      assert.ok(!res.stdout.includes(f), `invented ${f}: ${res.stdout}`);
    }
  });

  it('for an area, cites the files found in that folder and not other folders', (t) => {
    const repo = scratch(t);
    put(repo.dir, 'GLOSSARY.md');
    put(repo.dir, 'api/CONTRIBUTING.md');
    put(repo.dir, 'api/.eslintrc.json');
    put(repo.dir, 'web/CONTRIBUTING.md');
    const res = listSources(repo.dir, '--area', 'api');
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes('api/CONTRIBUTING.md'), res.stdout);
    assert.ok(res.stdout.includes('api/.eslintrc.json'), res.stdout);
    assert.ok(!res.stdout.includes('web/'), res.stdout);
    assert.ok(!res.stdout.includes('GLOSSARY.md'), `root file listed for an area: ${res.stdout}`);
  });

  it('lists AGENTS.md and CLAUDE.md as agent instructions, at the root and in an area (v1 252)', (t) => {
    const repo = scratch(t);
    for (const f of ['AGENTS.md', 'CLAUDE.md', 'api/AGENTS.md', 'api/CLAUDE.md']) put(repo.dir, f);
    const root = listSources(repo.dir);
    assert.equal(root.stdout, 'AGENTS.md (agent instructions)\nCLAUDE.md (agent instructions)\n', root.stderr);
    const area = listSources(repo.dir, '--area', 'api');
    assert.equal(area.stdout, 'api/AGENTS.md (agent instructions)\napi/CLAUDE.md (agent instructions)\n', area.stderr);
  });

  it('lists both from an installed repo too, where the adapters sit elsewhere (v1 252)', (t) => {
    const repo = scratch(t);
    assert.equal(runInstaller(repo.dir).status, 0);
    for (const f of ['api/AGENTS.md', 'api/CLAUDE.md']) put(repo.dir, f);
    const res = spawnSync(process.execPath, ['scripts/standards-sources.mjs', '--area', 'api'], { cwd: repo.dir, encoding: 'utf8' });
    assert.equal(res.stdout, 'api/AGENTS.md (agent instructions)\napi/CLAUDE.md (agent instructions)\n', res.stderr);
  });

  it('lists a CLAUDE.md that links to a file, and not one that leads nowhere (v1 252)', (t) => {
    const repo = scratch(t);
    put(repo.dir, 'AGENTS.md');
    symlinkSync('AGENTS.md', join(repo.dir, 'CLAUDE.md'));
    mkdirSync(join(repo.dir, 'api'));
    symlinkSync('missing.md', join(repo.dir, 'api', 'CLAUDE.md'));
    assert.match(listSources(repo.dir).stdout, /^CLAUDE\.md \(agent instructions\)$/m);
    const area = listSources(repo.dir, '--area', 'api');
    assert.equal(area.status, 0, area.stderr);
    assert.equal(area.stdout, '');
  });

  it('for an area with no sources, prints nothing', (t) => {
    const repo = scratch(t);
    mkdirSync(join(repo.dir, 'api'));
    const res = listSources(repo.dir, '--area', 'api');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), '');
  });

  it('refuses an area outside the repo', (t) => {
    const repo = scratch(t);
    const res = listSources(repo.dir, '--area', '../elsewhere');
    assert.notEqual(res.status, 0);
  });
});

describe('standards stub content (onboarding 04)', () => {
  const text = () => readFileSync(STANDARDS_STUB, 'utf8');

  it('opens with a one-line index, one line per standard: name and what it covers', () => {
    const lines = text().split('\n');
    const at = lines.findIndex((l) => /^##\s+Index\b/i.test(l));
    assert.ok(at >= 0, 'no "## Index" heading');
    const entry = lines.slice(at + 1).find((l) => l.startsWith('- '));
    assert.match(entry, /^- \*\*[^*]+\*\*: .+/, 'index line shape: "- **name**: what it covers"');
    // The index is the first section: no other heading comes before it.
    assert.equal(lines.findIndex((l) => /^##\s+/.test(l)), at);
  });

  it('says every entry cites a file and comes from one area at a time', () => {
    assert.match(text(), /every (standard|entry)[^.]*cites? (a |the )?files?/i);
    assert.match(text(), /one area at a time/i);
  });

  it('names the agent instructions among the sources (v1 252)', () => {
    const rule = text().split('\n').find((l) => l.includes('**Evidence only.**'));
    assert.match(rule, /agent instructions \(`AGENTS\.md`, `CLAUDE\.md`\)/);
  });

  it('tells the reader to use the helper and to leave out what a newcomer would guess', () => {
    assert.match(text(), /standards-sources\.mjs/);
    assert.match(text(), /guess/i);
  });
});

describe('domain stub content (onboarding 04)', () => {
  it('points at the glossary and flags a contradicting ADR', () => {
    const text = readFileSync(DOMAIN_STUB, 'utf8');
    assert.match(text, /GLOSSARY\.md/);
    assert.match(text, /ADR/);
    assert.match(text, /contradict/i);
  });
});
