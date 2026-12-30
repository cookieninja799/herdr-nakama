import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { git, installedRepo } from './helpers/pre-commit-repo.mjs';

// Crew-expansion ticket 06: the shipwright card and its brief template.
const ROLE_DIR = 'docs/agents/roles';
const read = (f) => readFileSync(join(REPO_ROOT, 'kit', ROLE_DIR, f), 'utf8');

describe('shipwright card (crew-expansion 06)', () => {
  it('has the same sections as the cook card and a done line', () => {
    const sections = (t) => t.split('\n').filter((l) => l.startsWith('## '));
    assert.deepEqual(sections(read('shipwright.md')), sections(read('sniper.md')));
    assert.match(read('shipwright.md'), /DONE shipwright <name>: /);
    assert.match(read('shipwright.md'), /NEEDS shipwright <name>: /);
  });

  it('says the shipwright builds, the sniper tests, and it never approves its own build', () => {
    const t = read('shipwright.md');
    assert.match(t, /The shipwright builds; the sniper tests/);
    assert.match(t, /never approves its own build/i);
    assert.match(t, /Never merge or push/);
    assert.match(t, /`Status:`, checkboxes and the spec table alone/);
  });

  it('names its callable roles and points at the README for call rules', () => {
    const t = read('shipwright.md');
    const mayCall = t.split('\n').find((l) => l.startsWith('- **May call**'));
    assert.ok(mayCall, 'no May call line');
    for (const r of ['sniper', 'doctor', 'archaeologist', 'cook']) assert.match(mayCall, new RegExp(r));
    assert.match(t, /\*\*Hands off to\*\* the swordsman/);
    assert.match(t, /roles README/);
  });

  it('may call the sniper but never must, and says the sniper tests in its worktree (captain decisions, 2026-12-11)', () => {
    const t = read('shipwright.md');
    assert.doesNotMatch(t, /must call|\*\*Call the sniper/i);
    assert.match(t, /README\.md#shared-rules/);
    assert.match(t, /worktree path/);
    assert.match(t, /worktree stays open until the reviews pass/);
    assert.doesNotMatch(read('briefs/shipwright.md'), /Reviews:/);
  });

  it('has a brief template that points at the card', () => {
    assert.match(read('briefs/shipwright.md'), /docs\/agents\/roles\/shipwright\.md/);
  });

  it('a scratch install lands the card and the brief', () => {
    const repo = createScratchRepo();
    try {
      const r = runInstaller(repo.dir);
      assert.equal(r.status, 0, r.stderr);
      for (const f of ['shipwright.md', 'briefs/shipwright.md']) {
        assert.ok(existsSync(join(repo.dir, ROLE_DIR, f)), `not installed: ${f}`);
      }
    } finally {
      repo.cleanup();
    }
  });

  it('carries the check-registration rule in one line of its Rules section (onboarding 03)', () => {
    const rules = read('shipwright.md').split(/^## Rules$/m)[1].split(/^## /m)[0];
    const hits = rules.split('\n').filter((l) => /check command/i.test(l) && /same branch/i.test(l));
    assert.equal(hits.length, 1);
    assert.match(hits[0], /\bWhy:/);
  });
});

// v1 269: the one exception to leaving a ticket's status alone.
const EXCEPTION = "One exception: whoever writes an `Open question (captain):` line sets that ticket's `Status:` and its row in the spec table to `needs-info`, and nothing else. The navigator sets it back after the answer.";

describe('an open question changes the status and the row (v1 269)', () => {
  const line = (text, re) => text.split('\n').find((l) => re.test(l)) ?? '';

  it('the two cards, the roles README and implement-ticket state the same exception', () => {
    const skill = readFileSync(join(REPO_ROOT, 'kit/skills/implement-ticket/SKILL.md'), 'utf8');
    const homes = {
      shipwright: line(read('shipwright.md'), /^4\. /),
      sniper: line(read('sniper.md'), /^5\. /),
      README: line(read('README.md'), /^- \*\*The role that builds a ticket leaves/),
      'implement-ticket': skill.split('## The ticket file\n')[1].split('\n## ')[0],
    };
    for (const [name, text] of Object.entries(homes)) assert.ok(text.includes(EXCEPTION), name);
  });

  // Does what the card's rule 4 names, so a card that drops the status or the row fails here.
  function askQuestion(t, { skip } = {}) {
    const exception = line(read('shipwright.md'), /^4\. /).split('One exception:')[1] ?? '';
    const status = exception.includes('`Status:`') && skip !== 'status' ? 'needs-info' : 'ready-for-agent';
    const row = exception.includes('its row in the spec table') && skip !== 'row' ? 'needs-info' : 'ready-for-agent';
    const { dir, cleanup } = installedRepo();
    t.after(cleanup);
    const plan = join(dir, 'docs/plans/demo');
    mkdirSync(join(plan, 'issues'), { recursive: true });
    writeFileSync(join(plan, 'spec.md'), `# Demo\n\n| # | Ticket | Status |\n| - | ------ | ------ |\n| 01 | [First](issues/01-first.md) | ${row} |\n`);
    writeFileSync(join(plan, 'issues/01-first.md'), `# 01: First\n\n**Status:** ${status}\n\nOpen question (captain): Red or blue? Recommended: blue.\n`);
    git(dir, 'add', 'docs/plans');
    return spawnSync('git', ['commit', '-q', '-m', 'demo 01: ask the captain'], { cwd: dir, encoding: 'utf8' });
  }

  it('the hook takes the commit of an asker who follows the card', (t) => {
    const r = askQuestion(t);
    assert.equal(r.status, 0, r.stderr);
  });

  // The mismatch shows that the card had the other one changed.
  for (const [skip, rules] of [['status', ['open-question', 'status-mismatch']], ['row', ['status-mismatch']]]) {
    it(`the hook refuses the commit when the ${skip} is left as it was`, (t) => {
      const r = askQuestion(t, { skip });
      assert.notEqual(r.status, 0);
      for (const rule of rules) assert.match(r.stderr, new RegExp(`\\[${rule}\\]`));
    });
  }
});

// v1 248: a session that cannot write in the builder's folder dictates the ticket lines.
describe('a caller that cannot write in the folder dictates the lines (v1 248)', () => {
  const line = (file, re) => read(file).split('\n').find((l) => re.test(l)) ?? '';

  const three = 'fix-round comment line, `Status:` line and spec row';

  it('the roles README adds the exception to the status rule, for three lines only', () => {
    assert.ok(line('README.md', /^- \*\*The role that builds a ticket leaves/).includes(
      `The navigator or helmsman sets them at merge. If its session cannot write in that folder, it dictates the exact ${three}, and the shipwright commits only those.`));
  });

  it("the shipwright's card points to the roles README for the same exception, before its reason", () => {
    const rule = line('shipwright.md', /^4\. /);
    assert.ok(rule.includes("A second exception, ticket lines your caller dictates, follows the roles README's [shared rules](README.md#shared-rules). Why:"), rule);
    assert.ok(!rule.includes(three), rule);
    assert.ok(!rule.includes('The one exception'), rule);
  });
});

// v1 443: a shipwright who starts from the card alone opens the build guide.
describe('the card points at the build guide (v1 443)', () => {
  const INSTALLED = '.agents/skills/implement-ticket/SKILL.md';
  const SOURCE = 'kit/skills/implement-ticket/SKILL.md';
  const pointer = () => {
    const hits = read('shipwright.md').split('\n').filter((l) => l.includes('implement-ticket'));
    assert.equal(hits.length, 1, 'one line on the card names the guide');
    return hits[0];
  };

  it('orders it opened before building, in one sentence', () => {
    const line = pointer();
    assert.match(line, /before you build, open .* and follow/i);
    assert.equal(line.split(/(?<=[.!?])\s+/).length, 1, line);
  });

  it("names the guide's path in the kit's own source tree", () => {
    assert.ok(pointer().includes(`(in the kit's own source tree: \`${SOURCE}\`)`));
    assert.ok(existsSync(join(REPO_ROOT, SOURCE)));
  });

  it("names a path that a scratch install fills in a user's project", () => {
    assert.ok(pointer().includes(`\`${INSTALLED}\``));
    const repo = createScratchRepo();
    // A PATH with no npx: the helper then leaves --skip-skills off, so the kit's skills install.
    const bin = createFakeBin();
    try {
      const r = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(readFileSync(join(repo.dir, INSTALLED), 'utf8'), readFileSync(join(REPO_ROOT, SOURCE), 'utf8'));
    } finally {
      bin.cleanup();
      repo.cleanup();
    }
  });

  it('sits where the card says what to do when a skill is not there', () => {
    const skills = read('shipwright.md').split(/^## Skills$/m)[1].split(/^## /m)[0];
    assert.ok(skills.includes(pointer()), 'the pointer is not under Skills');
    assert.match(skills, /neither at its path nor listed by your harness, go on from this card/);
    assert.match(skills, /README\.md#shared-rules/);
  });
});
