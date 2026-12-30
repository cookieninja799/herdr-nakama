import { decideCall } from '../kit/scripts/dispatch-core.mjs';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../kit/' + path, import.meta.url), 'utf8');

it('the swordsman and workflow keep a strict first review and limit later blockers', () => {
  for (const path of ['docs/agents/roles/swordsman.md', 'docs/agents/workflow.md']) {
    const doc = read(path);
    assert.match(doc, /First review[^\n]*every blocker/i, path);
    const later = doc.split('\n').find(line => line.includes('Later reviews'));
    assert.ok(later, path);
    assert.match(later, /report each fix checked/i);
    assert.match(later, /block only on unresolved blockers, regressions caused by the fix, or .*break the product or lose data/i);
    assert.match(later, /old minor problems as notes/i);
  }
});

it('a rebased fix keeps the earlier findings but drops the delta range', () => {
  const brief = read('docs/agents/roles/briefs/swordsman.md');
  assert.match(brief, /rebase.*keep the earlier findings.*omit the range.*no `since`/i);
});

it('the wave brief uses the roles README fix-round limit for both counting and stopping', () => {
  const roles = read('docs/agents/roles/README.md');
  const wave = read('templates/wave-brief.md');
  const limit = roles.match(/Fix rounds: (\d+) per ticket/);
  const rule = wave.match(/(\d+) fix rounds per ticket.*after (\d+) fix rounds/i);
  assert.ok(limit && rule);
  assert.deepEqual(rule.slice(1), [limit[1], limit[1]]);
});

it('depth and budget refusals reserve self-service for own or unlisted work', () => {
  const staffing = JSON.parse(read('docs/agents/staffing.json'));
  const call = { staffing, caller: 'navigator', callee: 'sniper', depth: 0 };
  for (const args of [{ depth: 2 }, { turns: 1, floor: 2 }]) {
    const refusal = decideCall({ ...call, ...args }).problems.join(' ');
    assert.match(refusal, /your own job or .*no listed role/i);
    assert.match(refusal, /return NEEDS/);
  }
});

const bullet = (path, title) => {
  const line = read(path).split('\n').find(l => l.startsWith(`- **${title}`));
  assert.ok(line, `${path}: ${title}`);
  return line;
};
const ROUNDS = ['docs/agents/roles/README.md', 'docs/agents/workflow.md'];

it('three fix rounds, with the doctor before the second and no patch-or-rebuild verdict', () => {
  assert.match(bullet(ROUNDS[0], 'Fix rounds'), /Fix rounds: 3 per ticket/);
  assert.match(bullet(ROUNDS[1], 'Fix rounds'), /at most 3/);
  for (const path of ROUNDS) {
    const rounds = bullet(path, 'Fix rounds');
    assert.match(rounds, /second failed review[^.]*doctor diagnoses before anyone changes code/i, path);
    assert.match(rounds, /rounds 2 and 3 work from the diagnosis/i, path);
    assert.match(rounds, /rebuilt or shrunk[^.]*navigator/i, path);
  }
  const call = bullet(ROUNDS[0], "The doctor's call");
  assert.match(call, /always[^.]*second failed review/i);
  assert.match(read('docs/agents/roles/doctor.md'), /rebuilt or shrunk/i);
  for (const path of [...ROUNDS, 'templates/wave-brief.md']) assert.doesNotMatch(read(path), /patch-or-rebuild/i, path);
});

it('a ticket out of rounds is parked with three priced choices while the wave goes on', () => {
  for (const path of ROUNDS) {
    const parked = bullet(path, 'Out of rounds');
    assert.match(parked, /third fix round/i, path);
    assert.match(parked, /park/i, path);
    assert.match(parked, /three choices, each with its price: shrink it, drop it or pay for another round/i, path);
    assert.match(parked, /wave goes on without waiting/i, path);
  }
  const wave = read('templates/wave-brief.md').split('\n').find(l => l.startsWith('7. **Fix rounds.**'));
  assert.match(wave, /doctor diagnoses before anyone changes code/i);
  assert.match(wave, /park the ticket.*shrink it, drop it or pay for another round.*go on with the rest of the wave/i);
});

it('the navigator skill sends a second FAIL to the doctor before the shipwright, and the cap to "Out of rounds"', () => {
  const step = read('skills/navigator/SKILL.md').split('\n4. On FAIL')[1].split('\n5. ')[0];
  const at = text => {
    const i = step.indexOf(text);
    assert.notEqual(i, -1, text);
    return i;
  };
  assert.ok(at('second FAIL, call the doctor before any fix') < at('prompt the shipwright'));
  assert.match(step, /diagnosis to the findings/);
  assert.match(step, /check "Fix rounds" in that README\. At the cap, stop and follow "Out of rounds" there/);
  for (const title of ['Fix rounds', 'Out of rounds']) bullet(ROUNDS[0], title);
});
