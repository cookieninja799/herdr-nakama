import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// Crew-expansion ticket 07: the musician card.
const ROLE_DIR = 'docs/agents/roles';
const read = (f) => readFileSync(join(REPO_ROOT, 'kit', ROLE_DIR, f), 'utf8');

describe('musician card (crew-expansion 07)', () => {
  it('has the same sections as the other cards and a done line', () => {
    const sections = (t) => t.split('\n').filter((l) => l.startsWith('## '));
    assert.deepEqual(sections(read('musician.md')), sections(read('shipwright.md')));
    assert.match(read('musician.md'), /DONE musician <name>: /);
    assert.match(read('musician.md'), /NEEDS musician <name>: /);
  });

  it('makes no code changes, and records the first slip without asking', () => {
    const t = read('musician.md');
    assert.match(t, /makes no code changes/i);
    assert.match(t, /first slip.*retro.*ask nobody/i);
  });

  it('defines the wiki as an index.md plus one page per topic, sources cited and never copied', () => {
    const t = read('musician.md');
    assert.match(t, /index\.md/);
    assert.match(t, /one page per topic/);
    assert.match(t, /cited and never copied/i);
  });

  it('dates every claim, a code claim carries its commit, and a changed claim is superseded, not rewritten', () => {
    const t = read('musician.md');
    assert.match(t, /every claim is dated/i);
    assert.match(t, /a claim about code carries its commit/i);
    assert.match(t, /superseded by a new dated line, not rewritten/i);
  });

  it('waits on the captain for the wiki location: handoffs, retro notes and learned habits only, NEEDS naming the question', () => {
    const t = read('musician.md');
    assert.match(t, /until the captain sets the wiki location/i);
    assert.match(t, /writes only handoffs, retro notes and learned habits/i);
    assert.match(t, /returns `NEEDS` naming the location question/i);
  });

  it('takes orders from the navigator or the helmsman, may call the archaeologist and the cook, and points at the README Calls', () => {
    const t = read('musician.md');
    const takesOrders = t.split('\n').find((l) => l.startsWith('- **Takes orders from**'));
    assert.ok(takesOrders, 'no Takes orders from line');
    assert.match(takesOrders, /the navigator or the helmsman/);
    const mayCall = t.split('\n').find((l) => l.startsWith('- **May call**'));
    assert.ok(mayCall, 'no May call line');
    for (const r of ['archaeologist', 'cook']) assert.match(mayCall, new RegExp(r));
    assert.match(mayCall, /roles README \("Calls"\)/);
  });

  it('has all four rungs', () => {
    const t = read('musician.md');
    for (const rung of ['trial', 'supervised', 'standard', 'trusted']) {
      assert.ok(t.includes(`- **${rung}:**`), `missing rung: ${rung}`);
    }
  });

  it('adds a habit on repetition and lets the captain strike it', () => {
    const t = read('musician.md');
    assert.match(t, /second slip.*add.*habits\.md.*one line.*strike/i);
    assert.match(t, /reword or remove/i);
    assert.doesNotMatch(t, /proposes no rule|not turned into a rule/i);
  });

  it('a handoff opens with the date, the time and a "check state before acting" line', () => {
    const t = read('musician.md');
    assert.match(t, /opens with the date, the time/);
    assert.match(t, /"check state before acting" line/);
  });

  it('a scratch install lands the card', () => {
    const repo = createScratchRepo();
    try {
      const r = runInstaller(repo.dir);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(existsSync(join(repo.dir, ROLE_DIR, 'musician.md')), 'not installed: musician.md');
    } finally {
      repo.cleanup();
    }
  });
});
