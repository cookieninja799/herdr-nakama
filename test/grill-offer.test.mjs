import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// Onboarding 08: the vision guide's day-one grill offer. The guide has a kit
// copy and a mirror under docs/; both are read here.
const KIT = join(REPO_ROOT, 'kit', 'docs', 'agents', 'vision-guide.md');
const MIRROR = join(REPO_ROOT, 'docs', 'agents', 'vision-guide.md');
const guide = readFileSync(KIT, 'utf8');
const flat = guide.replace(/\s+/g, ' ').toLowerCase();

function has(re) {
  assert.match(flat, re);
}

// One bullet of the guide, by its bold lead-in, flattened and lowercased.
function bullet(lead) {
  const line = guide.split('\n').find((l) => l.startsWith(`- **${lead}`));
  assert.ok(line, `no bullet starting with "${lead}"`);
  return line.replace(/\s+/g, ' ').toLowerCase();
}

describe('vision guide: the offered grill (onboarding 08)', () => {
  it('says the crew never writes the vision', () => {
    has(/crew never writes the vision/);
  });

  it('says the offer can be skipped', () => {
    has(/offer (can|may) be skipped|skip the offer/);
  });

  it('puts the survey first in an existing repo and the offer first in an empty one', () => {
    has(/existing repo[^.]*survey[^.]*(first|before)/);
    has(/empty repo[^.]*offer[^.]*first/);
  });

  it('says propose, then review, then write', () => {
    has(/propos\w+[^.]*review[^.]*(before|then)[^.]*writ/);
  });

  it('has no grill rules of its own: no one-at-a-time, no recommended-answer-first, no skip-what-is-settled', () => {
    assert.doesNotMatch(flat, /one question at a time/);
    assert.doesNotMatch(flat, /recommended answer first/);
    assert.doesNotMatch(flat, /skip what is already settled/);
  });

  it('points at the grilling and domain-modeling skills, asked in batches per turn', () => {
    const b = bullet('The grill is two installed skills');
    assert.match(b, /`grilling`/);
    assert.match(b, /`domain-modeling`/);
    assert.match(b, /batch(es)? per turn/);
  });

  it('names the three outputs', () => {
    const b = bullet('Three outputs');
    assert.match(b, /vision/);
    assert.match(b, /glossary/);
    assert.match(b, /adr/);
    assert.match(b, /decision needs one/);
  });

  it('asks the captain to confirm the standards sources from the helper', () => {
    has(/confirm[^.]*standards[^.]*sources/);
    const b = bullet('Confirm the standards sources');
    // The installed path, not just the kit's own tree: `node kit/scripts/...` alone must fail.
    assert.ok(b.includes('node scripts/standards-sources.mjs'), 'installed path missing');
  });

  it('never overwrites an existing vision, glossary or domain file', () => {
    has(/existing vision, glossary or domain file is never overwritten/);
  });

  it('matches its mirror byte for byte', () => {
    assert.equal(readFileSync(MIRROR, 'utf8'), guide);
  });

  it('holds the few questions to ask when the two skills are not installed (v1 181)', () => {
    assert.match(bullet('The grill is two installed skills'), /either skill is not installed[^.]*#without-the-grill-skills/);
    const part = guide.split('\n## Without the grill skills\n')[1];
    assert.ok(part, 'no section for a repo without the two skills');
    const questions = part.split('\n').filter((l) => /^\d+\. .*\?$/.test(l));
    assert.ok(questions.length >= 3 && questions.length <= 7, `a few questions, not ${questions.length}`);
    for (const topic of [/what is this project/i, /who is it for/i, /working/i, /not do/i, /words/i]) {
      assert.ok(questions.some((q) => topic.test(q)), `no question on ${topic}`);
    }
    assert.doesNotMatch(part, /--install-matt-skills/);
    assert.match(part, /kit bundles `grilling` and `domain-modeling`/);
    assert.match(part, /propose, then review, then write/);
  });

  it('names no harness or model as a rule', () => {
    assert.doesNotMatch(flat, /\b(claude|grok|cursor|codex|hermes|agy|antigravity|gemini|opencode|gpt|sonnet|opus|haiku|qwen)\b/);
  });
});
