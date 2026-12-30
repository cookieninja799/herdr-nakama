import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// Crew-expansion ticket 09: the amended swordsman, doctor and archaeologist cards.
const read = (f) => readFileSync(join(REPO_ROOT, 'kit/docs/agents/roles', f), 'utf8');

describe('amended role cards (crew-expansion 09)', () => {
  it('allows a verdict when the sandbox blocks tests and requires disclosure', () => {
    const rule = read('swordsman.md').split('\n').find(line => line.startsWith('6. '));
    assert.match(rule, /When the sandbox stops tests, you may give a verdict and must list each skipped check in your report/);
    assert.match(rule, /missing tool or dependency.*`NEEDS`/);
    assert.match(rule, /empty `check_command`.*no run backs the verdict/);
  });

  it('the swordsman reviews a shipwright, and the card and brief never name a builder sniper', () => {
    const card = read('swordsman.md');
    assert.match(card, /Review a shipwright's branch/);
    assert.match(card, /sends fixes back to the shipwright/);
    assert.match(card, /different provider than the shipwright/);
    assert.doesNotMatch(card, /sniper/i);
    assert.doesNotMatch(read('briefs/swordsman.md'), /sniper/i);
  });

  it('the doctor hands the fix to a shipwright, and the sniper builds nothing there', () => {
    const doctor = read('doctor.md');
    // The one allowed mention is the call table: a sniper may call the doctor.
    const rest = doctor.split('\n').filter((l) => !l.includes('Takes orders from')).join('\n');
    assert.doesNotMatch(rest, /sniper/i);
    assert.match(doctor, /Hand the fix to a shipwright; do not write it/);
    assert.match(doctor, /hands the fix to a shipwright/);
  });

  it('the swordsman card points at the README for the provider exception and does not restate it', () => {
    const card = read('swordsman.md');
    assert.match(card, /README\.md#shared-rules/);
    assert.doesNotMatch(card, /does not count|accepted with a warning/i);
  });

  it('the swordsman calls the doctor and the archaeologist; its brief says whose turn budget', () => {
    assert.match(read('swordsman.md'), /\*\*May call\*\* the doctor and the archaeologist/);
    assert.match(read('briefs/swordsman.md'), /your turn budget/);
  });
});
