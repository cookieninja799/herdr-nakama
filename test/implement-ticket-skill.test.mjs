import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { validateStaffing } from '../kit/scripts/staffing.mjs';

// Ticket 30: the ported implement-ticket skill.
const skillDir = join(REPO_ROOT, 'kit', 'skills', 'implement-ticket');
const text = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');

describe('implement-ticket skill (ticket 30)', () => {
  it('has valid front matter naming the skill', () => {
    const m = text.match(/^---\nname: implement-ticket\ndescription: (.+)\n---\n/);
    assert.ok(m, 'front matter missing or malformed');
    assert.ok(m[1].length > 20);
  });

  it('keeps the adapted-from line and points at the licence, which holds the MIT notice', () => {
    assert.match(text, /Adapted from Matt Pocock's `\/implement`/);
    assert.match(text, /`LICENSE`/);
    assert.doesNotMatch(text, /Permission is hereby granted|^## What changed$/m);
    const license = readFileSync(join(skillDir, 'LICENSE'), 'utf8');
    assert.match(license, /MIT License/);
    assert.match(license, /Copyright \(c\) .*Matt Pocock/);
    assert.match(license, /Permission is hereby granted[\s\S]*The above copyright notice and this permission notice shall be included/);
  });

  it('carries no source-project names, paths or commands', () => {
    for (const bad of [/lifting/i, /worktree:deps/, /npm run check/, /UX_COPY/, /CONTEXT\.md/, /Phone-check/, /\bBuilder\b/, /models\.md/, /Open question \(user\)/]) {
      assert.doesNotMatch(text, bad, `found ${bad}`);
    }
  });

  it('reads the check command from the config', () => {
    assert.match(text, /\.nakama\.conf/);
    assert.match(text, /check_command/);
  });

  it('names the shipwright as the builder, with its card and done lines (ticket 149)', () => {
    assert.match(text, /You are the shipwright/);
    assert.match(text, /docs\/agents\/roles\/shipwright\.md/);
    assert.match(text, /DONE shipwright <name>:/);
    assert.match(text, /NEEDS shipwright <name>:/);
    assert.doesNotMatch(text, /You are the sniper|roles\/sniper\.md|DONE sniper|NEEDS sniper/);
  });

  it('does not send a reader the card sent back to the card, and gives way to it (v1 443)', () => {
    const lead = text.split('\n').find((l) => l.startsWith('You are the shipwright'));
    assert.match(lead, /if you have not read your card, `docs\/agents\/roles\/shipwright\.md`, read it first/i);
    assert.match(lead, /Where they and this skill disagree, the card wins\./);
    // Any other order to read the card would be the circle again.
    assert.equal(text.replace('if you have not read your card', '').match(/\bread (your|the) (shipwright )?card\b/gi), null);
  });

  // v1 443: the self-review is one reread by the builder, not two subagents.
  const rereadStep = () => text.split('\n').find((l) => /^\d+\. \*\*Reread your build/.test(l));
  const reportLine = () => text.split('\n').find((l) => l.startsWith('- **What changed:**'));

  it('has the builder reread alone: no subagent, no code-review skill (v1 443)', () => {
    assert.match(rereadStep(), /start no subagent for it and run no code-review skill/i);
    assert.doesNotMatch(rereadStep(), /skills\/code-review|both axes/i);
  });

  it('rereads once, against the boxes, the failure list and the standards, and fixes (v1 443)', () => {
    const step = rereadStep();
    assert.match(step, /read your own diff once, against the branch you were cut from/i);
    assert.match(step, /ticket's checkboxes/);
    assert.match(step, /your failure list \(when your brief asked for one\)/);
    assert.match(step, /`docs\/agents\/standards\.md`/);
    assert.ok(existsSync(join(REPO_ROOT, 'kit/docs/agents/standards.md')));
    assert.match(step, /fix what you find/i);
  });

  it("leaves the review to the swordsman, still owed (v1 269, 443)", () => {
    const step = rereadStep();
    assert.match(step, /a builder never approves its own build/);
    assert.match(step, /the swordsman's review is still owed/);
    assert.match(step, /your caller starts it/i);
  });

  it('tells a person with no outside review that only the builder has read the build (v1 443)', () => {
    const step = rereadStep();
    assert.match(step, /with no caller to start one/i);
    assert.match(step, /report that only the builder has read this build/i);
    assert.match(step, /ask the person to have a fresh agent or session review it before it lands/i);
  });

  it('commits before the reread, and commits the fixes (v1 329)', () => {
    const steps = text.split('\n').filter((l) => /^\d+\. /.test(l));
    const commit = steps.findIndex((l) => /^\d+\. \*\*Commit\*\*/.test(l));
    const reread = steps.findIndex((l) => /^\d+\. \*\*Reread your build/.test(l));
    assert.ok(commit >= 0 && reread >= 0, 'commit or reread step missing');
    assert.ok(commit < reread, 'the reread step comes before the commit step');
    assert.match(steps[reread], /commit your fixes, as in step 5/i);
    // With no commit, a diff of commits is empty: the reread takes the staged changes.
    assert.match(steps[commit], /have step 6 read `git diff --cached --merge-base <the branch you were cut from>`/);
  });

  it('got shorter than the two-subagent step it replaces (v1 443)', () => {
    assert.ok(rereadStep().length < 774, `${rereadStep().length} characters`);
  });

  it('asks the report for the reread, not a self-check (v1 443)', () => {
    assert.match(reportLine(), /what your reread found and what you fixed or left/);
    // "Self-check" is the glossary's name for the kit's own check command.
    assert.doesNotMatch(text, /self-check/i);
  });

  it('no other page promises a self-review by code-review or subagents (v1 443)', () => {
    assert.doesNotMatch(text.split('\n---\n')[0], /\breview\b/i, 'the description promises a review');
    const card = readFileSync(join(REPO_ROOT, 'kit/docs/agents/roles/shipwright.md'), 'utf8');
    assert.match(card, /follow its steps, the reread included/);
    const pages = ['README.md', ...readdirSync(join(REPO_ROOT, 'kit'), { recursive: true })
      .filter((f) => f.endsWith('.md')).map((f) => join('kit', f))];
    const promise = /two (review )?sub-?agents|self-review|(shipwright|builder)\b[^.\n]*code-review|code-review[^.\n]*your own/i;
    // The swordsman's own two review subagents stay: a line that names the swordsman is theirs.
    assert.deepEqual(pages.filter((f) => readFileSync(join(REPO_ROOT, f), 'utf8').split('\n')
      .some((l) => promise.test(l) && !/swordsman's two review subagents/.test(l))), []);
  });

  it('sends the builder to no role the shipped call table refuses it (v1 269)', () => {
    const { calls } = JSON.parse(readFileSync(join(REPO_ROOT, 'kit/docs/agents/staffing.json'), 'utf8'));
    const refused = Object.keys(calls).filter((role) => role !== 'shipwright' && !calls.shipwright.includes(role));
    assert.ok(refused.includes('swordsman'), 'the table lets a shipwright call a swordsman');
    // A refused role may be named as someone else's to start, never as the builder's.
    const sends = (page) => page.split(/(?<=[.;:])\s+/).filter((s) => !/\byour caller\b/i.test(s)).filter((s) =>
      refused.some((role) => new RegExp(`\\b(call|ask|start|run|dispatch|choose|pick)\\b[^.]*\\b${role}\\b|\\b${role} rows?\\b`, 'i').test(s)));
    assert.deepEqual(sends(text), []);
    for (const bad of ['Call the swordsman.', 'The swordsman rows in `staffing.json` name the reviewers.']) {
      assert.equal(sends(`${text}\n${bad}\n`).length, 1, bad);
    }
  });

  it('follows the card where they meet: report headings, status, uncommitted work (ticket 149)', () => {
    for (const heading of ['Intent', 'What changed', 'Verified', 'Risk', 'Not verified']) {
      assert.match(text, new RegExp(`^- \\*\\*${heading}:\\*\\*`, 'm'), heading);
    }
    assert.doesNotMatch(text, /unless your brief says otherwise|the navigator sets it\./);
    assert.match(text, /leave the work staged[^.]*`NEEDS`/i);
  });

  it('stops on a product question with an open question line and reports the required lines', () => {
    assert.match(text, /Open question \(captain\):/);
    assert.match(text, /needs-info/);
    assert.match(text, /Interventions:/);
    assert.match(text, /Merge danger/);
  });
});

describe('staffing check wording (ticket 149)', () => {
  it('says a swordsman row reviews shipwright providers', () => {
    const errors = validateStaffing({
      roles: { swordsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'trial', when: 'default' }] },
    });
    assert.ok(errors.some((e) => /needs reviews: the shipwright providers it may review/.test(e)), errors.join('\n'));
  });
});
