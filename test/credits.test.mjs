import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// Ticket 162: the credits name every copied or adapted file and every acknowledged inspiration.
const read = (path) => readFileSync(join(REPO_ROOT, path), 'utf8');
const credits = read('CREDITS.md');
const readme = read('README.md');
const readmeCredits = readme.slice(readme.indexOf('\n## Credits'), readme.indexOf('\n## License'));

const ADAPTED = [
  'kit/skills/implement-ticket/SKILL.md',
  'kit/docs/agents/domain.md',
  'kit/docs/agents/issue-tracker.md',
  'kit/docs/agents/triage-labels.md',
];

const section = (text, heading) => text.split(/^## /m).find((s) => s.startsWith(heading)) ?? '';

describe('credits (ticket 162)', () => {
  it('the implement-ticket notice has the year', () => {
    assert.match(read('kit/skills/implement-ticket/LICENSE'), /^Copyright \(c\) 2026 Matt Pocock$/m);
  });

  it('CREDITS.md and the README name every adapted file', () => {
    for (const file of ADAPTED) {
      assert.ok(credits.includes(file), `CREDITS.md does not name ${file}`);
      assert.ok(readmeCredits.includes(file), `README credits do not name ${file}`);
    }
    assert.doesNotMatch(credits + readmeCredits, /one (file|kit skill)\b/i);
  });

  it('domain.md is credited as the unchanged copy it is', () => {
    // The blob of upstream's setup-matt-pocock-skills/domain.md, at the commit in skills-lock.json.
    const body = read('kit/docs/agents/domain.md').split('\n<!-- ')[0];
    const blob = createHash('sha1').update(`blob ${Buffer.byteLength(body)}\0${body}`).digest('hex');
    assert.equal(blob, '4032de016c1e91119d33d477633e2b8f265f4195');
    const line = credits.split('\n').find((l) => l.startsWith('- `kit/docs/agents/domain.md`'));
    assert.match(line, /unchanged copy/);
    for (const file of ['kit/docs/agents/domain.md', 'docs/agents/domain.md']) {
      assert.match(read(file), /^<!-- Unchanged copy of /m, file);
    }
  });

  it('CREDITS.md credits firstmate as an inspiration, with no code copied', () => {
    const part = section(credits, 'Kun Chen');
    assert.match(part, /https:\/\/github\.com\/kunchenguid\/firstmate/);
    assert.match(part, /inspir/i);
    assert.match(part, /no code[^.]*copied/i);
  });

  it('both credits name Lauren Tan and pstack as an inspiration, with nothing copied', () => {
    for (const [name, text] of [['CREDITS.md', section(credits, 'Lauren Tan')], ['README', readmeCredits]]) {
      assert.match(text, /Lauren Tan \(poteto\)/, name);
      assert.match(text, /https:\/\/github\.com\/cursor\/plugins\/tree\/main\/pstack/, name);
      assert.match(text, /inspir/i, name);
      assert.match(text, /no code or text[^.]*copied/i, name);
    }
  });
});

it('credits every bundled copy and the upstream licence', () => {
  for (const name of 'code-review codebase-design diagnosing-bugs domain-modeling grill-with-docs grilling improve-codebase-architecture pr prototype research tdd wayfinder writing-for-agents'.split(' ')) {
    assert.ok(credits.includes('`kit/skills/' + name + '/`'), name);
    assert.match(read('kit/skills/' + name + '/LICENSE'), /^Copyright \(c\) 2026 Matt Pocock$/m);
  }
  for (const text of [credits, readmeCredits]) assert.ok(text.includes('abeeaf95660ba9e8b7c753eb38f441ca707a8823'));
});
