import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { readRootWorkflow, toRootWorkflow } from './helpers/workflow-mirror.mjs';

// crew-visibility 12: the glossary gains board, snapshot, claim and stalled; the Call
// entry names the call-log fields; the claim rule is stated once in the workflow doc
// and pointed at, never restated, from every role card.
const read = (...p) => readFileSync(join(REPO_ROOT, ...p), 'utf8');
const glossary = read('GLOSSARY.md');
const workflow = read('kit/docs/agents/workflow.md');

const HARNESS_WORDS = /\b(claude|grok|cursor|codex|hermes|agy|antigravity|gemini|opencode)\b/i;

// The rule's key words: a card may point at the rule but may not carry these.
const RULE_WORDS = /change of state|sparingly|end the turn/i;
// The optional call-log fields, named exactly as kit/scripts/call-log.mjs writes them.
const CALL_FIELDS = ['name', 'model', 'provider', 'pane', 'agent', 'harness', 'rung', 'host', 'started', 'branch', 'tokens', 'costUsd', 'quotaPct'];

const cards = () => {
  const dir = join(REPO_ROOT, 'kit/docs/agents/roles');
  return readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort();
};

describe('crew visibility docs (12)', () => {
  it("the glossary defines board, snapshot, claim and stalled in the file's form", () => {
    for (const term of ['Board', 'Snapshot', 'Claim', 'Stalled']) {
      const m = glossary.match(new RegExp(`^\\*\\*${term}\\*\\*:\\n(\\S.+)`, 'm'));
      assert.ok(m, `GLOSSARY.md has an entry for ${term}`);
      assert.ok(m[1].length > 20, `the ${term} entry has a real definition`);
    }
  });

  it("the four entries sit in one section, in the file's order, between Work and The kit", () => {
    const work = glossary.indexOf('## Work');
    const kit = glossary.indexOf('## The kit');
    for (const term of ['Board', 'Snapshot', 'Claim', 'Stalled']) {
      const at = glossary.indexOf(`**${term}**:`);
      assert.ok(at > work && at < kit, `${term} is not between Work and The kit`);
    }
  });

  it('the Call entry names the call-log fields, exactly and in backticks', () => {
    const entry = glossary.split('**Call**:\n')[1].split('\n\n')[0];
    assert.ok(entry, 'the glossary has a Call entry');
    // DONE and NEEDS are backticked too; only lowercase words are field names.
    const named = [...entry.matchAll(/`([a-z][a-zA-Z]*)`/g)].map((m) => m[1]);
    for (const f of CALL_FIELDS) assert.ok(named.includes(f), `the Call entry does not name ${f}`);
    assert.deepEqual(named, CALL_FIELDS, 'the Call entry names no field beyond the call-log fields');
  });

  it('the Stalled entry names both idle and done, keeps "stalled?" and the grace period', () => {
    const entry = glossary.split('**Stalled**:\n')[1].split('\n\n')[0];
    assert.ok(entry, 'the glossary has a Stalled entry');
    assert.match(entry, /\bidle\b/, 'the Stalled entry names idle');
    assert.match(entry, /\bdone\b/, 'the Stalled entry names done');
    assert.match(entry, /"stalled\?"/, 'the Stalled entry keeps "stalled?"');
    assert.match(entry, /grace period/, 'the Stalled entry keeps the grace period');
  });

  it('the Board entry names both redraw triggers: a kit fact changing and a Herdr pane event', () => {
    const entry = glossary.split('**Board**:\n')[1].split('\n\n')[0];
    assert.ok(entry, 'the glossary has a Board entry');
    assert.match(entry, /a kit fact (?:changes|change)/, 'the Board entry names a kit fact changing');
    assert.match(entry, /Herdr pushes an event about a pane/, 'the Board entry names a Herdr pane event');
  });

  it('the claim rule is stated exactly once in the workflow doc, with a Why', () => {
    const lines = workflow.split('\n').filter((l) => l.includes('needs-decision'));
    assert.equal(lines.length, 1, 'the rule is stated once');
    const rule = lines[0];
    assert.match(rule, /^- \*\*Claim/, 'the rule is a bullet under Rules and their reasons');
    assert.match(rule, /change of state/);
    assert.match(rule, /sparingly/);
    assert.match(rule, /end the turn after `needs-decision` or `blocked`/);
    assert.match(rule, /Why:/);
    assert.doesNotMatch(rule, HARNESS_WORDS, 'the rule names a harness');
  });

  it('every role card points at the claim rule with a link and restates none of it', () => {
    for (const f of cards()) {
      const text = read('kit/docs/agents/roles', f);
      const points = text.split('\n').filter((l) => l.includes('claim rule'));
      assert.equal(points.length, 1, `${f} points at the claim rule once`);
      assert.match(points[0], /\[claim rule\]\(\.\.\/workflow\.md#rules-and-their-reasons\)/, `${f} links the rule`);
      assert.doesNotMatch(text, RULE_WORDS, `${f} restates the rule`);
      assert.doesNotMatch(points[0], HARNESS_WORDS, `${f} names a harness on its pointer`);
    }
  });

  it('the briefs restate none of the rule', () => {
    const dir = join(REPO_ROOT, 'kit/docs/agents/roles/briefs');
    for (const f of readdirSync(dir)) {
      assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), RULE_WORDS, f);
    }
  });

  it('the workflow mirror matches the kit copy', () => {
    assert.equal(readRootWorkflow(), toRootWorkflow(workflow));
  });

  it('dispatch.md carries one pointer line at the rule and restates none of it', () => {
    const d = read('kit/docs/agents/dispatch.md');
    const lines = d.split('\n').filter((l) => l.includes('claim rule'));
    assert.equal(lines.length, 1, 'dispatch.md points at the claim rule once');
    assert.match(lines[0], /\[claim rule\]\(workflow\.md#rules-and-their-reasons\)/);
    assert.doesNotMatch(d, RULE_WORDS, 'dispatch.md restates the rule');
  });

  it('the glossary additions name no harness or model', () => {
    const from = glossary.indexOf('**Board**:');
    const to = glossary.indexOf('## The kit');
    const section = glossary.slice(from, to);
    assert.ok(from >= 0 && to > from);
    assert.doesNotMatch(section, HARNESS_WORDS);
  });
});
