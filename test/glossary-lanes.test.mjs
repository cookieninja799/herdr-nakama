import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// multi-lane 13: glossary updates for Harness and Provider, plus new entries for
// lane, machine overlay, tool set, free filter and blind review.
const glossary = readFileSync(join(REPO_ROOT, 'GLOSSARY.md'), 'utf8');

function entryFor(term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = glossary.match(new RegExp(`^\\*\\*${escaped}\\*\\*:\\n([\\s\\S]*?)(?=\\n\\n|\\n?(?![\\s\\S]))`, 'm'));
  assert.ok(m, `GLOSSARY.md has an entry for ${term}`);
  const lines = m[1].split('\n').filter(Boolean);
  const avoidLine = lines.find((l) => l.startsWith('_Avoid_:')) ?? null;
  const definition = lines.filter((l) => !l.startsWith('_Avoid_:')).join(' ').trim();
  return { raw: m[1], definition, avoidLine };
}

function sentenceCount(text) {
  const sentences = text.split(/[.!?](?:\s+|$)/).map((s) => s.trim()).filter(Boolean);
  return sentences.length;
}

describe('glossary: multi-lane updates (multi-lane 13)', () => {
  it('defines Harness with examples, any one supported harness being enough (ADR 0001)', () => {
    const { definition } = entryFor('Harness');
    assert.match(definition, /program a nakama runs in, such as /i);
    assert.match(definition, /\bClaude Code\b/);
    assert.match(definition, /\bCodex\b/);
    assert.match(definition, /\bagy\b/);
    assert.match(definition, /any one supported harness is enough to run the whole crew/i);
  });

  it('updates Provider to note the reserved local value', () => {
    const { definition } = entryFor('Provider');
    assert.match(definition, /\breserved\b/i);
    assert.match(definition, /`local`/);
    assert.match(definition, /counts toward load/i);
    assert.match(definition, /not recommended as the only reviewer/i);
    assert.match(definition, /left out of provider-stacking warnings/i);
  });

  const newTerms = ['Lane', 'Machine overlay', 'Tool set', 'Free filter', 'Blind review'];

  for (const term of newTerms) {
    it(`defines "${term}" in one or two sentences`, () => {
      const { definition } = entryFor(term);
      assert.ok(definition.length > 20, `${term} has a real definition`);
      const count = sentenceCount(definition);
      assert.ok(count >= 1 && count <= 2, `${term} has ${count} sentences, expected 1 or 2`);
    });
  }

  it('places Lane, Machine overlay and Tool set under Staffing, and Free filter and Blind review under Work', () => {
    const staffing = glossary.indexOf('## Staffing');
    const work = glossary.indexOf('## Work');
    const visibility = glossary.indexOf('## Crew visibility');
    assert.ok(staffing >= 0 && work > staffing && visibility > work);

    for (const term of ['Lane', 'Machine overlay', 'Tool set']) {
      const at = glossary.indexOf(`**${term}**:`);
      assert.ok(at > staffing && at < work, `${term} sits under ## Staffing`);
    }
    for (const term of ['Free filter', 'Blind review']) {
      const at = glossary.indexOf(`**${term}**:`);
      assert.ok(at > work && at < visibility, `${term} sits under ## Work`);
    }
  });

  it('captures the core meaning of each new entry', () => {
    const lane = entryFor('Lane');
    assert.match(lane.definition, /staffing row/i);
    assert.match(lane.definition, /harness/i);
    assert.match(lane.definition, /model/i);
    assert.match(lane.definition, /machine/i);

    const overlay = entryFor('Machine overlay');
    assert.match(overlay.definition, /untracked|outside git/i);
    assert.match(overlay.definition, /lane/i);
    assert.match(overlay.definition, /Herdr/i);

    const toolSet = entryFor('Tool set');
    for (const name of ['read-only', 'review', 'build', 'coordinate']) {
      assert.match(toolSet.definition, new RegExp(`\`${name}\``), `Tool set names ${name}`);
    }

    const freeFilter = entryFor('Free filter');
    assert.match(freeFilter.definition, /check command/i);
    assert.match(freeFilter.definition, /paid/i);

    const blindReview = entryFor('Blind review');
    assert.match(blindReview.definition, /`index`/);
    assert.match(blindReview.definition, /shuffled|neutral/i);
    assert.match(blindReview.definition, /mapping/i);
  });

  it('"tool profile" appears only under an _Avoid_ line (under Tool set)', () => {
    const toolSet = entryFor('Tool set');
    assert.ok(toolSet.avoidLine, 'Tool set has an _Avoid_ line');
    assert.match(toolSet.avoidLine, /\btool profile\b/i, 'Tool set _Avoid_ lists "tool profile"');

    const matches = glossary.split('\n').filter((line) => /tool profile/i.test(line));
    assert.ok(matches.length >= 1, 'GLOSSARY.md mentions "tool profile" at least once');
    for (const line of matches) {
      assert.match(line, /^_Avoid_:/, `found "tool profile" outside an _Avoid_ line: ${line}`);
    }
  });

  it('names no specific harness, model or paid provider in the five new entries', () => {
    const specific = /\b(claude|codex|gemini|grok|cursor|opus|sonnet|haiku|anthropic|openai|agy|pi|qwen)\b/i;
    for (const term of newTerms) {
      const { raw } = entryFor(term);
      assert.doesNotMatch(raw, specific, `${term} stays harness- and provider-agnostic`);
    }
  });
});
