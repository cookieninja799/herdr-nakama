// v1 77: the README names every skill the kit ships, wherever it lists the kit's own skills.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8').split('\n');
const kitSkills = readdirSync(join(REPO_ROOT, 'kit', 'skills'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

function lineWith(needle) {
  const line = readme.find((candidate) => candidate.includes(needle));
  assert.ok(line, `README has no line containing: ${needle}`);
  return line;
}

describe('README names the kit\'s own skills (v1 77)', () => {
  it('the kit ships at least two skills, so one name cannot stand for all', () => {
    assert.ok(kitSkills.length >= 2, `kit/skills holds: ${kitSkills.join(', ')}`);
  });

  for (const skill of kitSkills) {
    it(`the install step that adds the kit's skills names ${skill}`, () => {
      assert.ok(lineWith("Copies the kit's own skills").includes(`\`${skill}\``));
    });

    it(`the file guide row for the skills folders names ${skill}`, () => {
      assert.ok(lineWith('| `.agents/skills/`, `.claude/skills/` |').includes(`\`${skill}\``));
    });
  }
});

it('names the returning session command in both harnesses', () => {
  assert.match(lineWith('every later session'), /Claude Code.*`\/navigator`.*Codex.*`\$navigator`/);
});
