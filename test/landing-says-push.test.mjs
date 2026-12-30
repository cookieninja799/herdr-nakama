import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('the navigator names the push and remote in the landing question itself', () => {
  const skill = read('kit/skills/navigator/SKILL.md');
  const step = skill.split('5. On PASS')[1].split('node <root>/scripts/land.mjs')[0];
  const question = 'Land this ticket and push to `origin/<main_branch>`?';
  assert.ok(step.includes(question), question);
  const rule = read('kit/docs/agents/roles/navigator.md').split('\n').find(line => line.startsWith('7. '));
  assert.ok(rule.includes(question), question);
  assert.ok(rule.includes('Why:') && rule.indexOf('Why:') < rule.indexOf(question));
});

const lines = read('README.md').split('\n');
for (const marker of ['Say when to start', 'After a second review', 'Requirements:',
  'In Codex, trusting', '| helmsman |', '- **`land`**']) {
  test(`README names the push where it explains landing (${marker})`, () => {
    const line = lines.find(line => line.includes(marker));
    assert.ok(line, marker);
    assert.match(line, /\bland\b[^.]*\bpush(?:es|ing)\b[^.]*\borigin\b/i);
  });
}
