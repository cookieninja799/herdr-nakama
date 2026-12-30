import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { shipStatus } from '../scripts/export-public.mjs';

const page = 'docs/agents/habits.md';
const read = (...parts) => readFileSync(join(REPO_ROOT, ...parts), 'utf8');
const template = read('kit/templates/habits.md');

// The captain may change the numbers or strike a retro habit at any time, so this holds
// the page to the template and the format, not to today's choice.
it("this repo's habits page is the kit template plus its own choice and retro habits", () => {
  const line = /^Chosen numbers: .*$/m;
  assert.equal(template.match(line)[0], 'Chosen numbers: none');
  const text = read(page);
  const choice = text.match(line)[0];
  assert.match(choice, /^Chosen numbers: (none|(?:[4-9]|10)(?:,(?:[4-9]|10))*)$/);
  const expected = template.replace(line, choice);
  assert.ok(text.startsWith(expected), `${page} drifted from kit/templates/habits.md`);
  for (const habit of text.slice(expected.length).split('\n').filter(Boolean)) {
    assert.match(habit, /^- .+ because .+\.$/);
  }
});

it('AGENTS.md points to the page in the words the kit uses', () => {
  const line = read('kit/AGENTS.md').split('\n').find((l) => l.includes(page));
  assert.ok(line);
  assert.ok(read('AGENTS.md').split('\n').includes(line));
});

it('the page ships in the public export, and an install still gets the template', (t) => {
  assert.equal(shipStatus(page), 'ships');
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const result = runInstaller(repo.dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(repo.dir, page), 'utf8'), template);
});
