import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { KNOWN_STATUSES } from '../kit/scripts/plan-check.mjs';

// v1 252: the role cards and the tracker page match what the kit does.
const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');
const page = (rel) => read(join('kit/docs/agents', rel));
const card = (role) => page(`roles/${role}.md`);
const section = (text, title) => {
  const part = text.split(`\n## ${title}\n`)[1];
  assert.ok(part !== undefined, `no section "${title}"`);
  return part.split('\n## ')[0];
};
const bullet = (text, title) => {
  const hits = text.split('\n').filter((l) => l.startsWith(`- **${title}`));
  assert.equal(hits.length, 1, `one bullet "${title}"`);
  return hits[0];
};

describe('tracker page: the Wayfinder format passes the plan check', () => {
  const wayfinding = () => section(page('issue-tracker.md'), 'Wayfinding operations');
  // Each `Key: value` line the bullet tells the agent to write, taken from the page itself.
  const linesToWrite = (title) =>
    [...bullet(wayfinding(), title).matchAll(/`((?:Status|Claimed by): [^`]+)`/g)].map((m) => m[1]);
  const write = (ticket, line) => {
    const key = line.slice(0, line.indexOf(':') + 1);
    const lines = ticket.split('\n');
    const at = lines.findIndex((l) => l.startsWith(key));
    if (at >= 0) lines[at] = line;
    else lines.splice(2, 0, line);
    return lines.join('\n');
  };
  const planCheck = (ticket) => {
    const dir = mkdtempSync(join(tmpdir(), 'wayfinder-'));
    try {
      mkdirSync(join(dir, 'docs/plans/effort/issues'), { recursive: true });
      writeFileSync(join(dir, 'docs/plans/effort/map.md'), '# Map\n\n## Decisions so far\n');
      writeFileSync(join(dir, 'docs/plans/effort/issues/01-question.md'), ticket);
      const res = spawnSync(process.execPath, [join(REPO_ROOT, 'kit/scripts/check-plans.mjs'), dir], { encoding: 'utf8' });
      return { status: res.status, out: res.stdout + res.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('at each stage: open, claimed, resolved', () => {
    let ticket = '# Which store?\n\nType: research\nBlocked by: None\n\n## Question\n\nWhich store?\n';
    assert.equal(planCheck(ticket).status, 1, 'the check must see this ticket: it has no status yet');
    for (const [stage, title, wanted] of [
      ['open', 'Child ticket', /^Status: /],
      ['claimed', 'Claim', /^Claimed by: /],
      ['resolved', 'Resolve', /^Status: done$/],
    ]) {
      const lines = linesToWrite(title);
      assert.ok(lines.some((l) => wanted.test(l)), `${stage}: the page names no ${wanted} line`);
      for (const line of lines) ticket = write(ticket, line);
      const { status, out } = planCheck(ticket);
      assert.equal(status, 0, `${stage}: ${out}`);
    }
  });

  it('says what unblocked and unclaimed mean in words the format has', () => {
    assert.match(bullet(wayfinding(), 'Blocking'), /unblocked when every file it lists is `done`/);
    assert.match(bullet(wayfinding(), 'Frontier'), /unclaimed[^.;]*no `Claimed by:` line/);
  });

  it('no page names a status word that the check refuses', () => {
    const pages = ['kit', 'docs/agents'].flatMap((root) =>
      readdirSync(join(REPO_ROOT, root), { recursive: true })
        .filter((f) => f.endsWith('.md')).map((f) => join(root, f)));
    assert.ok(pages.includes('kit/docs/agents/issue-tracker.md'));
    const named = [...pages, 'README.md', 'GLOSSARY.md'].flatMap((rel) =>
      read(rel).split('\n').flatMap((line, i) =>
        // The rest of the clause after each `Status:`, then its value and any word in backticks.
        [...line.matchAll(/Status:([^.,;()]*)/g)].flatMap(([, rest]) => [
          ...[...rest.matchAll(/^(?:\*\*)? *([a-z][a-z-]*)/g)],
          ...[...rest.matchAll(/`([a-z][a-z-]*)`/g)],
        ].map((m) => ({ at: `${rel}:${i + 1}`, word: m[1] })))));
    assert.ok(named.some((n) => n.word === 'done'), 'the scan finds no status word at all');
    assert.deepEqual(named.filter((n) => !KNOWN_STATUSES.has(n.word)), []);
  });

  it('names the check command, not one project\'s own', () => {
    const check = section(page('issue-tracker.md'), 'Plan check');
    assert.doesNotMatch(check, /npm test/);
    assert.match(check, /the check command may not pass without editing it/);
  });
});

describe('role pages promise only what the kit does', () => {
  const guardrails = () => section(page('roles/README.md'), 'Guardrails');

  it('no last look and no author check', () => {
    for (const text of [page('roles/README.md'), card('shipwright'), card('sniper')]) {
      assert.doesNotMatch(text, /captain's last look|captain keeps the last look/);
      assert.doesNotMatch(text, /pre-commit check refuses any other author/);
    }
    for (const role of ['shipwright', 'sniper']) {
      const rule = card(role).split('\n').find((l) => /^\d+\. \*\*Never merge or push\.\*\*/.test(l));
      assert.match(rule, /Why: landing is the navigator's or helmsman's step, after a review\.$/, role);
    }
    assert.match(bullet(guardrails(), "A commit carries the captain's git identity"), /No check enforces this\./);
  });

  it('says who lands and how the captain gets the last look', () => {
    const rule = bullet(guardrails(), 'Only `land` puts work on `main`');
    assert.match(rule, /navigator or helmsman runs it on a reviewed branch \(workflow step 10\)/);
    assert.match(rule, /No agent merges or pushes `main` by hand/);
    assert.match(rule, /set the navigator and helmsman rows to `supervised` and say so in the brief/);
    assert.match(rule, /`land` itself does not ask/);
    assert.match(page('workflow.md'), /^10\. \*\*Land\.\*\*/m, 'the step number the rule cites');
  });

  it('the roles README has no dead pointer, and NEEDS stops for the caller', () => {
    const text = page('roles/README.md');
    assert.doesNotMatch(text, /"Words"|fourteen/);
    assert.match(text, /many files drifts into many versions/);
    assert.match(section(text, 'The done line'), /`NEEDS` means it stopped for its caller/);
  });

  it('the shipwright and swordsman cards ask one review, and a second for a risky ticket or on request', () => {
    const second = /second review for a risky ticket or when the captain asks/;
    const rungs = section(card('shipwright'), 'Rungs');
    for (const rung of ['supervised:', 'standard:']) {
      assert.match(bullet(rungs, rung), /; reviewed, with a /, rung);
      assert.match(bullet(rungs, rung), second, rung);
    }
    assert.match(section(card('swordsman'), 'Rungs'), second);
    assert.match(bullet(card('swordsman'), 'standard:'), /any well-specified ticket's diff\.$/);
    for (const role of ['shipwright', 'swordsman']) assert.doesNotMatch(card(role), /two rows|two review rows/, role);
  });

  it('the swordsman takes orders from and hands off to the navigator or the helmsman', () => {
    for (const title of ['Takes orders from', 'Hands off to']) {
      assert.match(bullet(card('swordsman'), title), /the navigator or the helmsman/, title);
    }
  });

  it('the doctor card gives the conformance command', () => {
    assert.match(card('doctor'), /`node scripts\/conformance\.mjs`/);
  });

  it('the staffing guide picks models and tells no history', () => {
    const guide = page('staffing-guide.md');
    const roles = section(guide, 'Picking a model for a role');
    assert.match(roles, /long-running, dependable, mid-priced model/);
    assert.match(roles, /cheapest model that writes clearly/);
    assert.doesNotMatch(guide, /## The new roles|held before|no longer builds|have wider jobs/);
    assert.doesNotMatch(guide, /May not touch/);
    assert.match(guide, /a breach of the role card's Rules/);
  });
});
