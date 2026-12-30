// v1 491: a yes to a push covers only what its question named.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL('../kit/' + path, import.meta.url), 'utf8');
const start = read('skills/navigator-start/SKILL.md');
const skill = read('skills/navigator/SKILL.md');
const card = read('docs/agents/roles/navigator.md');
const line = (text, part) => {
  const found = text.split('\n').find(l => l.includes(part));
  assert.ok(found, `missing line: ${part}`);
  return found;
};

test('the handoff records what was pushed and that a later push needs a new yes', () => {
  const handoff = line(start, 'Then propose and write the handoff');
  assert.match(handoff, /what was pushed, by commit and remote/);
  assert.match(handoff, /a later push needs a new yes/);
});

test('the handoff carries a standing yes only when the captain said in words that it stands', () => {
  assert.match(line(start, 'Then propose and write the handoff'), /standing yes only if the captain said in words that it stands/);
});

test('the next session is not told that the recorded yes covers later commits', () => {
  const next = line(start, 'Point the next navigator to');
  assert.match(next, /what the push question in step 3 named/);
  assert.match(next, /If no yes named the commits that would go up, ask first/);
  assert.doesNotMatch(next, /If the decision is missing/);
  assert.match(line(start, 'add `private/` to `.gitignore`'), /push decision from step 3, which does not cover this commit/);
});

test('the card sends what a yes covers to the shared rule', () => {
  assert.match(line(card, '7. **Land only reviewed work'), /a yes covers only what the push rule in the \[shared rules\]\(README\.md#shared-rules\) allows\./);
});

test('a question that leads to a push names the push and the remote, a staffing change before a dispatch included', () => {
  assert.match(line(card, '7. **Land only reviewed work'),
    /question whose answer leads to a push, a staffing change just before a dispatch included, names the push and the remote in the question itself/);
});

test('step 11 and the earlier-ruling step do not stretch a recorded yes past the commits its question named', () => {
  assert.match(line(read('docs/agents/workflow.md'), '11. **Done.**'),
    /Ask for approval again unless the yes covers this push \(remote, branch and every commit\) by the push rule in the \[role cards' shared rules\]\([^)]*roles\/README\.md#shared-rules\)\./);
  assert.match(line(skill, '6. Before each decision'),
    /a push yes covers what the cards' shared rules say, else ask again\./);
});

test('ending a session asks once before it pushes, and keeps the branches local without a yes', () => {
  const step = line(read('docs/agents/handoffs.md').split('## Ending a navigator session')[1], '1. ');
  assert.match(step, /ask once before you push, naming each ticket branch with unlanded commits, its head commit and the remote, never main\./i);
  assert.match(step, /On a no, or with nobody there to answer, keep them local and list them in the handoff\./);
  assert.match(step, /The push rule in the role cards' shared rules says what a yes covers, a standing one included\./);
  assert.match(step, /what went up, by commit and remote/);
});

test('land still has one question, in the card and in the skill', () => {
  for (const text of [skill, card]) assert.equal(text.split('Land this ticket and push to').length - 1, 1);
});

const shared = () => line(read('docs/agents/roles/README.md').split('\n## Shared rules\n')[1], '- **A push needs a yes');

test('one shared rule: a commit added after the yes is not covered, so ask again or keep the branch local', () => {
  const rule = shared();
  assert.match(rule, /A push needs a yes that names the branches and the remote and covers every commit the push would send up\./);
  assert.match(rule, /check the remote, the branches and the commits against the yes/);
  assert.doesNotMatch(rule, /or those on the branches it named when it was asked/);
  assert.match(rule, /A yes covers only the commits its question named, and none added since\. Naming a branch's head commit names the unpushed commits below it\./);
  assert.match(rule, /if any of the three is outside the yes, ask again or keep the branch local/);
});

test('the shared rule keeps a standing yes within what the captain said, over any skill or printed step', () => {
  assert.match(shared(), /A standing yes counts only if the captain said in words that it stands, and only for what those words cover\./);
  assert.match(shared(), /This holds over any skill or printed step that says to push\./);
});

test('a helmsman handover pushes only on a held yes that covers every outgoing commit', () => {
  const rule = line(read('docs/agents/handoffs.md'), '- The helmsman hands over');
  assert.match(rule, /Push only on a yes you already hold that names the branches and the remote, never main, and covers every commit the push would send up, by the push rule in the role cards' shared rules; do not ask the captain yourself\./);
  assert.match(rule, /Without such a yes, after a no, or with no answer, keep the branches local and list them in the handoff\./);
  assert.doesNotMatch(rule, /the work is safe on the remote first/);
});

test('the helmsman card sends its handover push through that rule', () => {
  const rule = line(read('docs/agents/roles/helmsman.md'), '11. **Hand over');
  assert.match(rule, /The push follows \[the handover rule\]\(\.\.\/handoffs\.md#when-to-write-one\); without the yes it asks for, the branches stay local, listed in the handoff\./);
  assert.doesNotMatch(rule, /Push only|the work is safe on the remote first/);
});

test('the navigator card sends its handover push through the session-end question', () => {
  const rule = line(read('docs/agents/roles/navigator.md'), '12. **Hand over');
  assert.match(rule, /The push waits for the yes that \[Ending a navigator session\]\(\.\.\/handoffs\.md#ending-a-navigator-session\) asks for; without it the branches stay local, listed in the handoff\./);
  assert.doesNotMatch(rule, /the work is safe on the remote first/);
});

test('the wayfinder route asks before it pushes a research branch, under the shared rule', () => {
  const rule = line(read('docs/agents/issue-tracker.md').split('\n## Wayfinding operations\n')[1], '- **Research branch**');
  assert.match(rule, /Ask before you push it, by the push rule in the role cards' shared rules\./);
  assert.match(rule, /Say so in each research subagent's prompt: it leaves the branch local, and the session that started it asks\./);
});
