import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// v1 ticket 43: the shipwright's report has five evidence headings.
const ROLE_DIR = join(REPO_ROOT, 'kit/docs/agents/roles');
const read = (f) => readFileSync(join(ROLE_DIR, f), 'utf8');

const HEADINGS = ['Intent', 'What changed', 'Verified', 'Risk', 'Not verified'];

// Locked from the card at fd81d47: the done-line block stays byte-for-byte.
const DONE_LINE_BLOCK = [
  '```',
  'DONE shipwright <name>: <one line>',
  'NEEDS shipwright <name>: <question>',
  '```',
].join('\n');

const outputsOf = (card) => card.split(/^## Outputs$/m)[1].split(/^## /m)[0];
const rulesOf = (card) => card.split(/^## Rules$/m)[1].split(/^## /m)[0];

describe('shipwright report evidence headings (v1 43)', () => {
  it('lists the five headings in order, each present even when none', () => {
    const outputs = outputsOf(read('shipwright.md'));
    let from = 0;
    for (const heading of HEADINGS) {
      const needle = `**${heading}:**`;
      const at = outputs.indexOf(needle, from);
      assert.ok(at >= 0, `missing heading in order: ${heading}`);
      from = at + needle.length;
    }
    assert.match(outputs, /each present even when.{0,20}none/i);
  });

  it('keeps the done-line block byte-for-byte as before', () => {
    const card = read('shipwright.md');
    assert.ok(card.includes(DONE_LINE_BLOCK), 'done-line block drifted');
    assert.match(outputsOf(card), /The last line of the report, one of:/);
  });

  it('has a Not verified rule with a Why that a fake-only check is also listed there', () => {
    const rules = rulesOf(read('shipwright.md'));
    const rule = rules.split('\n').find((l) => /Not verified/.test(l) && /Why:/.test(l));
    assert.ok(rule, 'no Not verified rule with a Why');
    assert.match(rule, /fake/i);
    assert.match(rule, /Verified/);
  });

  it('the shipwright brief points at the five headings in one line', () => {
    const brief = read('briefs/shipwright.md');
    const lines = brief.split('\n').filter((l) => HEADINGS.every((h) => l.includes(h)));
    assert.equal(lines.length, 1, 'brief should point at the headings in one line');
  });

  it('the sniper brief starts the test from the report Not verified list', () => {
    const brief = read('briefs/sniper.md');
    const line = brief.split('\n').find((l) => /Not verified/.test(l));
    assert.ok(line, 'sniper brief does not name the Not verified list');
    assert.match(line, /starts from/i);
    assert.match(line, /real run|NEEDS/);
  });
});
