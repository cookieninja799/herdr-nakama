import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const roles = 'kit/docs/agents/roles';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const sharedRules = read(`${roles}/README.md`);
const doneRule = sharedRules.split('\n').find(line => line.startsWith('- **Done bookkeeping.**')) ?? '';
const navigatorSkill = read('kit/skills/navigator/SKILL.md');

test('the swordsman names each acceptance box and records its verdict', () => {
  const card = read(`${roles}/swordsman.md`);
  assert.match(card, /name each acceptance box by its ticket wording.*Mark each as `met` or `not met`/);
  assert.match(card, /A box you did not check counts as `not met`/);
});

test('both landers, both workflows and the navigator skill point to shared Done bookkeeping', () => {
  for (const role of ['helmsman', 'navigator']) {
    assert.match(read(`${roles}/${role}.md`), /\[Done bookkeeping\]\(README\.md#shared-rules\)/);
  }
  assert.match(read('kit/docs/agents/workflow.md'), /\[Done bookkeeping\]\(roles\/README\.md#shared-rules\)/);
  assert.match(read('docs/agents/workflow.md'), /\[Done bookkeeping\]\(\.\.\/\.\.\/kit\/docs\/agents\/roles\/README\.md#shared-rules\)/);
  assert.match(navigatorSkill, /^5\. On PASS, land\. Then follow Done bookkeeping/m);
});

test('the landing PASS evidence survives logging and controls which boxes are ticked', () => {
  assert.match(doneRule, /Before logging a PASS, save the box verdicts.*reviewer.*reviewed head/);
  assert.match(navigatorSkill, /On PASS, follow Done bookkeeping before logging/);
  assert.match(doneRule, /Tick only the boxes.*PASS.*explicitly names as `met`/);
  assert.match(doneRule, /Leave all other boxes empty and tell the user which boxes are still empty/);
  assert.match(doneRule, /No script ticks a box/);
});

test('post-landing bookkeeping keeps the review current and limits the commit', () => {
  assert.match(doneRule, /After `land` succeeds.*set.*`Status:`.*`done`.*spec.*table/);
  assert.match(doneRule, /Commit only the ticks, `Status:` and the spec table.*on the main branch/);
  assert.match(doneRule, /Preserve each box's wording and the ticket's `Owns`/);
  assert.match(doneRule, /Tick only the boxes.*in the same edit/);
});
