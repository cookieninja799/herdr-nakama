import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { parseStaffing, validateStaffing } from '../kit/scripts/staffing.mjs';

const KIT = join(REPO_ROOT, 'kit');
const shipped = JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));

const row = (o = {}) => ({
  harness: 'claude-code',
  model: 'sonnet',
  provider: 'anthropic',
  rung: 'standard',
  when: 'default',
  ...o,
});
const grok = (o = {}) => row({ harness: 'grok-build', model: 'grok-x', provider: 'xai', ...o });
const local = (o = {}) => row({ harness: 'pi', model: 'qwen-local', provider: 'local', rung: 'trial', ...o });

function staffing({ navigator, shipwright, swordsman } = {}) {
  return {
    roles: {
      navigator: navigator ?? [row({ model: 'opus', rung: 'trusted' })],
      helmsman: [row()],
      shipwright: shipwright ?? [grok()],
      sniper: [grok()],
      swordsman: swordsman ?? [row({ reviews: ['xai'] }), grok({ reviews: ['anthropic'] })],
      musician: [row({ model: 'haiku' })],
      cook: [row()],
      doctor: [row()],
      archaeologist: [row()],
    },
    calls: structuredClone(shipped.calls),
  };
}

describe('local provider in staffing loader', () => {
  it('refuses a local shipwright with no swordsman covering local, naming the fix', () => {
    const uncovered = staffing({
      shipwright: [grok(), local()],
      swordsman: [row({ reviews: ['xai'] })],
    });
    const errors = validateStaffing(uncovered);
    assert.ok(
      errors.some((e) => /shipwright provider local/i.test(e) && /add/i.test(e)),
      errors.join('\n'),
    );

    const onlyLocalReviewer = staffing({
      shipwright: [grok(), local({ model: 'qwen-7b' })],
      swordsman: [row({ reviews: ['xai'] }), local({ model: 'qwen-32b', reviews: ['local'] })],
    });
    const result = parseStaffing(JSON.stringify(onlyLocalReviewer));
    assert.deepEqual(result.errors, []);
    assert.ok(result.warnings.some(w => /qwen-32b.*non-local/.test(w)));
  });

  it('accepts a local shipwright when a non-local swordsman covers local', () => {
    const s = staffing({
      shipwright: [grok(), local()],
      swordsman: [row({ reviews: ['xai', 'local'] })],
    });
    const r = parseStaffing(JSON.stringify(s));
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });

  it('warns when only a local swordsman covers a builder', () => {
    const alone = staffing({
      shipwright: [grok()],
      swordsman: [local({ reviews: ['xai'] })],
    });
    const result = parseStaffing(JSON.stringify(alone));
    assert.deepEqual(result.errors, []);
    assert.ok(result.warnings.some(w => /swordsman\[0\].*local.*xai.*non-local/.test(w)));
  });

  it('accepts a local swordsman row beside non-local swordsman rows covering the same providers', () => {
    const oneNonLocal = staffing({
      shipwright: [grok()],
      swordsman: [row({ reviews: ['xai'] }), local({ reviews: ['xai'] })],
    });
    const r1 = parseStaffing(JSON.stringify(oneNonLocal));
    assert.deepEqual(r1.errors, []);
    assert.deepEqual(r1.warnings, []);

    const splitNonLocal = staffing({
      shipwright: [grok(), row()],
      swordsman: [
        row({ reviews: ['xai'] }),
        grok({ reviews: ['anthropic'] }),
        local({ reviews: ['xai', 'anthropic'] }),
      ],
    });
    const r2 = parseStaffing(JSON.stringify(splitNonLocal));
    assert.deepEqual(r2.errors, []);
    assert.deepEqual(r2.warnings, []);
  });

  it('warns (not refuses) when navigator and every shipwright share one provider, naming the provider and quota risk; local neither triggers nor clears it', () => {
    const stacked = staffing({
      navigator: [row({ model: 'opus', rung: 'trusted' })],
      shipwright: [row()],
      swordsman: [grok({ reviews: ['anthropic'] })],
    });
    const r1 = parseStaffing(JSON.stringify(stacked));
    assert.deepEqual(r1.errors, []);
    assert.equal(r1.warnings.length, 1);
    assert.match(r1.warnings[0], /anthropic/);
    assert.match(r1.warnings[0], /quota/i);
    assert.deepEqual(parseStaffing(JSON.stringify(stacked), { pairingAdvice: false }).warnings, []);

    const stackedPlusLocal = staffing({
      navigator: [row({ model: 'opus', rung: 'trusted' })],
      shipwright: [row(), local()],
      swordsman: [grok({ reviews: ['anthropic', 'local'] })],
    });
    const r2 = parseStaffing(JSON.stringify(stackedPlusLocal));
    assert.deepEqual(r2.errors, []);
    assert.equal(r2.warnings.length, 1);
    assert.match(r2.warnings[0], /anthropic/);
    assert.match(r2.warnings[0], /quota/i);

    const onlyLocalShipwright = staffing({
      navigator: [row({ model: 'opus', rung: 'trusted' })],
      shipwright: [local()],
      swordsman: [row({ reviews: ['local'] })],
    });
    const r3 = parseStaffing(JSON.stringify(onlyLocalShipwright));
    assert.deepEqual(r3.errors, []);
    assert.deepEqual(r3.warnings, []);

    const localNavAndShipwright = staffing({
      navigator: [local({ model: 'qwen-nav' })],
      shipwright: [local()],
      swordsman: [row({ reviews: ['local'] })],
    });
    const r4 = parseStaffing(JSON.stringify(localNavAndShipwright));
    assert.deepEqual(r4.errors, []);
    assert.deepEqual(r4.warnings, []);
  });

  it('still refuses a shipwright provider with no swordsman covering it', () => {
    const uncovered = staffing({
      shipwright: [grok()],
      swordsman: [grok({ reviews: ['anthropic'] })],
    });
    const errors = validateStaffing(uncovered);
    assert.ok(errors.some((e) => /shipwright provider xai/i.test(e)), errors.join('\n'));

    const sameModelOnly = staffing({
      navigator: [row({ model: 'opus', rung: 'trusted' })],
      shipwright: [row({ model: 'sonnet' })],
      swordsman: [row({ model: 'sonnet', reviews: ['anthropic'] })],
    });
    const same = parseStaffing(JSON.stringify(sameModelOnly));
    assert.deepEqual(same.errors, []);
    assert.ok(same.warnings.some(w => /same model/i.test(w)));
  });

  it('still loads the shipped staffing file with no errors or warnings', () => {
    const text = readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8');
    const r = parseStaffing(text);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });

  it('staffing guide Provider rules explains local, optional non-local review, don\'t-stack warning and load weight', () => {
    const guide = readFileSync(join(KIT, 'docs/agents/staffing-guide.md'), 'utf8');
    const after = guide.split(/^## Provider rules\n/m)[1];
    assert.ok(after, 'Provider rules section exists');
    const section = after.split(/^## /m)[0];
    assert.match(section, /`local`/);
    assert.match(section, /own hardware/i);
    assert.match(section, /paid.*reviewer|non-local.*swordsman/i);
    assert.match(section, /local.*only reviewer/i);
    assert.match(guide, /final say/i);
    assert.match(section, /stack[\s\S]*warn/i);
    assert.doesNotMatch(section, /refuses a file where every.*shipwright row shares/i);
    assert.match(section, /1 toward load/i);
    assert.match(section, /0 toward any provider share/i);
  });
});
