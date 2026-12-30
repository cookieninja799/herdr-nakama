import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, appendFileSync, mkdtempSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

const kit = join(REPO_ROOT, 'kit');
const page = 'docs/agents/habits.md';
const source = 'templates/habits.md';
const read = (dir, file = page) => readFileSync(join(dir, file), 'utf8');

it('ships three shared habits and seven choices with reasons and directs workers there', () => {
  assert.equal(read(kit, 'manifest.d/58-habits.manifest').trim(), `${source}:${page}:keep:unless=${page}`);
  const text = read(kit, source);
  assert.match(text, /^# .*\n\nThese are habits, not laws.*Nothing blocks/);
  const [shared, optional] = text.split('## Optional');
  const ids = section => [...section.matchAll(/^(\d+)\. .+ because .+\.$/gm)].map(m => Number(m[1]));
  assert.deepEqual(ids(shared), [1, 2, 3]);
  assert.deepEqual(ids(optional), [4, 5, 6, 7, 8, 9, 10]);
  assert.match(read(kit, 'AGENTS.md'), /Read .*docs\/agents\/habits.md.*follow .*chosen/);
});

for (const [answer, expected] of [['', '4,5,6,7,8,9,10'], ['4,7,10', '4,7,10'], ['none', 'none']]) {
  it(`writes the choice for ${answer || 'Enter'} and changes it on a repeat without losing lessons`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'habits-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'docs/agents'), { recursive: true });
    copyFileSync(join(kit, source), join(dir, page));
    const skill = read(kit, 'skills/navigator-start/SKILL.md');
    const command = skill.match(/^   node -e '([^']+)' CHOICE$/m);
    assert.ok(command, 'missing habits command');
    function choose(input, numbers) {
      const before = read(dir);
      const result = spawnSync(process.execPath, ['-e', command[1], input], { cwd: dir, stdio: 'inherit' });
      assert.equal(result.status, 0);
      assert.equal(read(dir), before.replace(/^Chosen numbers: .*$/m, 'Chosen numbers: ' + numbers));
      assert.ok(read(dir).includes('Chosen numbers: ' + numbers + '\n'));
    }
    choose(answer, expected);
    appendFileSync(join(dir, page), '- Check the handoff before dispatch.\n');
    choose('6', '6');
  });
}

for (const [file, trigger] of [
  ['skills/navigator-start/SKILL.md', 'On later changes'],
  ['docs/agents/roles/musician.md', 'Whenever the habits page changes'],
]) {
  it(`${file} asks before committing and pushing a changed habits page`, () => {
    const instruction = read(kit, file).split('\n').find(line => line.includes(trigger));
    assert.ok(instruction, trigger);
    assert.match(instruction, /ask the captain whether to commit only `docs\/agents\/habits\.md` and whether to push/i);
    assert.match(instruction, /Commit only with approval and push only with separate approval/);
  });
}
