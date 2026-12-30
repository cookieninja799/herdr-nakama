import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// Onboarding 10: day-one glossary entries and the instruction-block size cap.
const glossary = readFileSync(join(REPO_ROOT, 'GLOSSARY.md'), 'utf8');
const agents = readFileSync(join(REPO_ROOT, 'kit', 'AGENTS.md'), 'utf8');

// The cap is over the marked section the installer writes, markers included.
// Single source: the "Size cap: ... under N KiB" comment inside the block itself.
function capBytes(text) {
  const m = block(text).match(/Size cap:[^>]*?under (\d+) KiB/);
  assert.ok(m, 'the block states its cap as "under N KiB"');
  return Number(m[1]) * 1024;
}

function block(text) {
  const m = text.match(/<!-- herdr-nakama:start -->[\s\S]*?<!-- herdr-nakama:end -->/);
  assert.ok(m, 'kit/AGENTS.md has a marked instruction section');
  return m[0];
}

describe('glossary: day-one terms (onboarding 10)', () => {
  const terms = ['Day one', 'Repo map', 'Survey', 'Self-check', 'Environments doc', 'Stage', 'Machine key', 'First-session skill'];
  for (const term of terms) {
    it(`defines "${term}" with a definition`, () => {
      const re = new RegExp(`^\\*\\*${term}\\*\\*:\\n(\\S.+)`, 'm');
      const m = glossary.match(re);
      assert.ok(m, `GLOSSARY.md has an entry for ${term}`);
      assert.ok(m[1].length > 20, 'the entry has a real definition');
    });
  }

  it('names no harness, model or provider in the new entries', () => {
    const start = glossary.indexOf('**Day one**');
    assert.ok(start >= 0);
    const section = glossary.slice(start);
    assert.doesNotMatch(section, /\b(claude|codex|gemini|grok|cursor|opus|sonnet|haiku|anthropic|openai|agy)\b/i);
  });
});

describe('instruction block cap (onboarding 10)', () => {
  it('stays under the stated cap', () => {
    const size = Buffer.byteLength(block(agents), 'utf8');
    const cap = capBytes(agents);
    assert.equal(cap, 2048, 'the stated cap is 2 KiB');
    assert.ok(size <= cap, `block is ${size} bytes, cap is ${cap}`);
  });

  it('states the cap in the block', () => {
    assert.match(block(agents), /2 KiB/);
  });

  it('carries a one-line index of the standards and domain docs', () => {
    const lines = block(agents).split('\n').filter((l) => l.includes('docs/agents/standards.md') && l.includes('docs/agents/domain.md'));
    assert.equal(lines.length, 1, 'exactly one index line names both docs');
  });
});

// Ticket 322: the entries match the installer and navigator-start.
describe('glossary: day one as the pages do (322)', () => {
  const entry = term => glossary.match(new RegExp(`^\\*\\*${term}\\*\\*:\\n(.+)`, 'm'))[1];

  it('says what the installer does', () => {
    const text = entry('First-session skill');
    assert.doesNotMatch(text, /only copies/);
    for (const does of [/copies files/, /sets the git hooks path/, /`AGENTS\.md`/, /asks staffing questions/]) {
      assert.match(text, does);
    }
  });

  it('says a new repo has no survey before the grill', () => {
    const text = entry('Stage');
    assert.match(text, /a new repo has no survey before the grill/);
    assert.doesNotMatch(text, /grills first/);
  });
});
