import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { commit, git, installedRepo } from './helpers/pre-commit-repo.mjs';

// Onboarding 11: the first-session skill. The skill is prose a navigator runs; the
// assertions pin its order, its asks and the scripts it points at. Same form as
// test/implement-ticket-skill.test.mjs (read the file, regex/string asserts).
//
// Fix round 1 (Grok review f5dc034): the order of the steps is pinned by parsing
// the numbered titles out of the `## Steps` section, and two sentences are asserted
// inside their own step bodies. The skill text is read through one function
// (parseSteps) so the mutation checks below feed mutated text to the very same
// assertion helpers the real tests use; the four mutations stay in this file.

const SKILL_PATH = join(REPO_ROOT, 'kit', 'skills', 'navigator-start', 'SKILL.md');
const skill = readFileSync(SKILL_PATH, 'utf8');
const flat = skill.replace(/\s+/g, ' ').toLowerCase();

function has(re) {
  assert.match(flat, re);
}

// --- the one function that reads the skill text -------------------------------

// The steps as {n, title, body}, in file order, from the `## Steps` section only
// (front matter and later sections cannot match). body runs from the numbered
// title line to the next numbered step (or the section end), so a sentence assert
// against a body cannot be satisfied by the same words elsewhere in the file.
function parseSteps(text) {
  const start = text.indexOf('## Steps');
  assert.notEqual(start, -1, 'the skill has no ## Steps section');
  const section = text.slice(start + '## Steps'.length);
  const end = section.search(/^## /m);
  const steps = end === -1 ? section : section.slice(0, end);
  const starts = [...steps.matchAll(/^(\d+)\. \*\*([^*]+)\*\*/gm)];
  assert.ok(starts.length > 0, 'the ## Steps section holds no numbered steps');
  return starts.map((m, i) => {
    const stop = i + 1 < starts.length ? starts[i + 1].index : steps.length;
    return {
      n: Number(m[1]),
      title: m[2].replace(/\.$/, '').toLowerCase(),
      body: steps.slice(m.index, stop),
    };
  });
}

function stepMatching(text, phrase) {
  const step = parseSteps(text).find((s) => s.title.includes(phrase));
  assert.ok(step, `no numbered step titled to match "${phrase}"`);
  return step;
}

// The order the ticket fixes, each a short stable phrase from its bold title.
const STEP_ORDER = [
  'explore and present',
  'detect the stage and ask',
  'propose the check command',
  'report green or findings',
  "offer this machine's facts",
  'offer the survey',
  'offer the vision and glossary grill',
];

// Throws when the steps are not in this order (a swap or a move fails it).
function assertStepOrder(text) {
  const steps = parseSteps(text);
  assert.ok(steps.length >= STEP_ORDER.length, `expected at least ${STEP_ORDER.length} steps, found ${steps.length}`);
  let prev = -1;
  for (const phrase of STEP_ORDER) {
    const idx = steps.findIndex((s, i) => i > prev && s.title.includes(phrase));
    assert.ok(idx > prev, `the step order is broken: a step matching "${phrase}" must follow position ${prev}`);
    prev = idx;
  }
}

// Throws when the step-4 body no longer calls an install-caused-elsewhere failure
// a finding for the captain.
function assertStep4Finding(text) {
  const step = stepMatching(text, 'report green or findings');
  assert.match(
    step.body,
    /a failure in files the install did not write is a finding to report to the captain, not something to fix on day one/i,
    'step 4 must say a failure the install did not write is a finding for the captain',
  );
}

// Throws when the step-7 body drops either the vision sentence or the skipped-offer
// sentence.
function assertStep7(text) {
  const step = stepMatching(text, 'offer the vision and glossary grill');
  assert.match(
    step.body,
    /the crew never writes the vision for the captain/i,
    'step 7 must say the crew never writes the vision for the captain',
  );
  assert.match(
    step.body,
    /offer can be skipped; if the captain declines, nothing is written/i,
    'step 7 must say a skipped offer costs nothing',
  );
}

// Throws unless reading the card is the first thing step 1 says, with nothing
// between the path and the end of the clause that could put it off.
function assertCardFirst(text) {
  assert.match(
    parseSteps(text)[0].body,
    /^1\. \*\*Explore and present\.\*\* \*\*Step 1 of 8\.\*\* First, read your card, `docs\/agents\/roles\/navigator\.md`;/,
  );
}

// --- the mutation builders: copies of the skill text, the real file is never touched

// Rebuilds the skill with the numbered steps reordered (order = indices into the
// parsed steps) and renumbered, so a mutation is a well-formed skill, not a broken one.
function withStepsInOrder(text, order) {
  const parsed = parseSteps(text);
  const start = text.indexOf('## Steps');
  const rest = text.slice(start + '## Steps'.length);
  const end = rest.search(/^## /m);
  const before = text.slice(0, start);
  const tail = end === -1 ? '' : rest.slice(end);
  let section = '## Steps\n';
  order.forEach((i, n) => {
    section += `\n${parsed[i].body.trim().replace(/^\d+\.\s+\*\*/, `${n + 1}. **`)}\n`;
  });
  return before + section + tail;
}

function dropSentence(text, re) {
  assert.match(text, re, 'the mutation target is not in the skill text');
  return text.replace(re, '');
}

const STEP4_SENTENCE_RE = /A failure in files the install did not write is a finding to report to the captain, not something to fix on day one\.[^\n]*/;
const VISION_SENTENCE_RE = /The crew never writes the vision for the captain\.[^\n]*/;

// --- the real skill ------------------------------------------------------------

describe('navigator-start skill (onboarding 11)', () => {
  it('front matter names the skill and its description', () => {
    assert.match(skill, /^---\nname: navigator-start\n/);
    assert.match(skill, /^description: .+\n/m);
  });

  it('it is a kit skill, not adapted from anyone', () => {
    assert.doesNotMatch(skill, /adapted from/i);
  });

  it('names the seven steps in the fixed order', () => {
    assertStepOrder(skill);
  });

  it('explore is the first step and names what it reads', () => {
    has(/## steps 1\. \*\*explore/);
    has(/package scripts/);
    has(/makefile/);
    has(/ci workflows/);
    has(/existing instruction file/);
    has(/other tools' rule files/);
  });

  it('opens the navigator card as the first instruction of its first step (crew habits 03)', () => {
    assertCardFirst(skill);
  });

  it('fails when step 1 puts off reading the card (crew habits 03)', () => {
    const later = skill.replace('roles/navigator.md`;', 'roles/navigator.md` after presenting the findings;');
    assert.notEqual(later, skill, 'the mutation target is not in the skill text');
    assert.throws(() => assertCardFirst(later));
    const second = skill.replace('First, read your card', 'Present the findings. Then read your card');
    assert.notEqual(second, skill, 'the mutation target is not in the skill text');
    assert.throws(() => assertCardFirst(second));
  });

  it('detects the stage, asks when the detector says ask, and never runs silently', () => {
    has(/node "<root>\/scripts\/detect-stage\.mjs" "<root>"/);
    has(/ask the captain to confirm it/);
    has(/is this (repo )?live with real users\?/);
    has(/never set the stage silently/);
  });

  it('treats an unanswered stage as established, and nothing else', () => {
    const { body } = stepMatching(skill, 'detect the stage and ask');
    assert.match(body, /treat an unanswered question as `established`\./i);
    assert.match(body, /timed out to `established`\./i);
  });

  it('says at every ask that the first release has no live-app guards, and offers none', () => {
    const { body } = stepMatching(skill, 'detect the stage and ask');
    assert.match(body, /each time you ask, say that the first release has no live-app guards, that they come later, and that `live` behaves as `established` until then\. offer no live guards\./i);
  });

  it('points at the Stages section of the workflow doc and says the order comes from there', () => {
    has(/workflow\.md/);
    has(/stages section/);
  });

  it('says the order follows the Stages section, with no "until that section lands" clause', () => {
    has(/the order follows the stages section of `docs\/agents\/workflow\.md`;/);
    assert.doesNotMatch(flat, /until that section lands/);
  });

  it('skips the survey for new and puts the grill first there', () => {
    assertStagedOrder(skill);
  });

  it('puts the survey before the grill for established', () => {
    assertStagedOrder(skill);
  });

  it('the check step takes the script\'s list, kit self-check only for a repo with no code yet', () => {
    assertCheckStep(skill);
  });

  it('points at the Stages section and does not copy its text', () => {
    assert.doesNotMatch(flat, /light risk defaults|normal risk defaults/);
  });

  it('proposes the check command with its source and asks once before running', () => {
    has(/node "<root>\/scripts\/day-one-check\.mjs" "<root>"`/);
    has(/with its source/);
    has(/ask the captain once[^.]*before running/);
  });

  it('step 3 asks for the command and saves the typed one when the script lists no candidate (v1 176)', () => {
    const { body } = stepMatching(skill, 'propose the check command');
    assert.match(body, /lists no candidate[^.]*ask the captain which command runs the project's tests/i);
    assert.match(body, /day-one-check\.mjs" "<root>" --command='COMMAND' --stage=STAGE --main-branch=NAME`[^.]*instead of `--accept=N`/);
  });

  it('step 4 says a failure the install did not write is a finding, reported not fixed on day one', () => {
    assertStep4Finding(skill);
  });

  it('offers the machine facts from machine-facts.mjs for the environments doc', () => {
    has(/machine-facts\.mjs/);
    has(/environments doc|docs\/agents\/environments\.md/);
  });

  it('offers the survey, then the grill, with the grill asked in batches per turn', () => {
    const step = stepMatching(skill, 'offer the vision and glossary grill');
    assert.match(step.body, /batch per turn/i);
    assert.doesNotMatch(step.body, /one question at a time|recommended answer first/i);
  });

  it('never writes a file the captain has not seen as a proposal', () => {
    has(/never writes a file the captain has not seen as a proposal/);
  });

  it('every step is safe to run twice', () => {
    has(/safe to run twice/);
  });

  it('step 7 says the crew never writes the vision and a skipped offer costs nothing', () => {
    assertStep7(skill);
  });

  it('ends with the files written, the diff command and the repo map under a size budget', () => {
    has(/files written/);
    has(/diff command/);
    has(/repo map/);
    has(/size budget/);
  });

  it('names the survey brief by path, not by copy', () => {
    has(/briefs\/archaeologist-survey\.md/);
  });

  it('names no harness or model as a rule', () => {
    assert.doesNotMatch(flat, /\b(claude|claude-code|grok|cursor|codex|hermes|agy|antigravity|gemini|opencode|gpt|sonnet|opus|haiku|qwen)\b/);
  });
});

// Onboarding 14: stage-driven order, asserted inside the step bodies.
function assertStagedOrder(text) {
  const survey = stepMatching(text, 'offer the survey');
  assert.match(survey.body, /skip it for `new`[^.]*no survey/i);
  const grill = stepMatching(text, 'offer the vision and glossary grill');
  assert.match(grill.body, /for `new` there is no survey, so the grill directly follows the machine facts/i);
  // A step that says the grill "comes first" would contradict the numbered order (review finding, fix round 1).
  assert.doesNotMatch(grill.body, /for `new` this comes first/i);
  assert.match(grill.body, /for `established` it comes after the survey \(survey before grill\)/i);
  // The Done when list must be reachable for `new`, where the survey is skipped.
  assert.match(text, /the survey map \(skipped for `new` or an empty repo\) and the grill offer, in this order/i);
}

function assertCheckStep(text) {
  const check = stepMatching(text, 'propose the check command');
  assert.match(check.body, /the script's list decides which check this is: the repo's own commands, or the kit self-check when the repo has no code yet/i);
  // The stage does not decide: the captain may choose `new` for a repo with code (v1 176).
  assert.doesNotMatch(check.body, /for `new` it is the kit self-check/i);
}

describe('navigator-start asserts are red-checked against mutations of the skill', () => {
  // Each mutation is a copy of the skill text fed to the same helpers the real
  // tests call; the real file is never edited. A green suite here proves the
  // helpers reject exactly the mutants the review found.

  it('(a) swapping the survey and the grill steps fails the order assert', () => {
    const swapped = withStepsInOrder(skill, [0, 1, 2, 3, 4, 6, 5]);
    assert.throws(() => assertStepOrder(swapped));
    // the mutant only reorders, so the other step helpers must still pass on it
    assertStep4Finding(swapped);
    assertStep7(swapped);
  });

  it('(b) moving the machine-facts step after the grill fails the order assert', () => {
    const moved = withStepsInOrder(skill, [0, 1, 2, 3, 5, 6, 4]);
    assert.throws(() => assertStepOrder(moved));
    assertStep4Finding(moved);
    assertStep7(moved);
  });

  it('(c) deleting the step-4 finding sentence fails the step-4 assert', () => {
    const cut = dropSentence(skill, STEP4_SENTENCE_RE);
    assert.throws(() => assertStep4Finding(cut));
    assertStepOrder(cut); // the cut must not disturb the order
  });

  it('(d) deleting the step-7 vision sentence fails the step-7 assert', () => {
    const cut = dropSentence(skill, VISION_SENTENCE_RE);
    assert.throws(() => assertStep7(cut));
    assertStepOrder(cut);
  });

  it('(e) dropping the no-survey-for-new sentence fails the staged-order assert', () => {
    const cut = skill.replace('Skip it for `new` (no survey) and for an empty repo.', 'Skip for an empty repo.');
    assert.notEqual(cut, skill);
    assert.throws(() => assertStagedOrder(cut));
    assertCheckStep(cut);
  });

  it('(f) dropping the grill-first-for-new clause fails the staged-order assert', () => {
    const cut = skill.replace('For `new` there is no survey, so the grill directly follows the machine facts; ', '');
    assert.notEqual(cut, skill);
    assert.throws(() => assertStagedOrder(cut));
  });

  it('(h) a Done when line that demands the survey map for every stage fails the staged-order assert', () => {
    const cut = skill.replace(' (skipped for `new` or an empty repo)', '');
    assert.notEqual(cut, skill);
    assert.throws(() => assertStagedOrder(cut));
  });

  it('(i) the old wording, the grill "comes first" for `new`, fails the staged-order assert', () => {
    const old = skill.replace('there is no survey, so the grill directly follows the machine facts;', 'this comes first, with no survey before it;');
    assert.notEqual(old, skill);
    assert.throws(() => assertStagedOrder(old));
  });

  it('(g) dropping the kit self-check pointer fails the check-step assert', () => {
    const cut = skill.replace('The script\'s list decides which check this is: the repo\'s own commands, or the kit self-check when the repo has no code yet. ', '');
    assert.notEqual(cut, skill);
    assert.throws(() => assertCheckStep(cut));
    assertStagedOrder(cut);
  });
});

describe('navigator-start manifest (onboarding 11)', () => {
  it('the manifest ships the skill and a scratch install writes it', () => {
    // The source lives under kit/skills/, so `npx skills add` installs it; the manifest
    // copy under docs/agents/skills/ exists for repos that install without skills.
    assert.ok(existsSync(SKILL_PATH), 'the skill source is missing');
    const manifest = join(REPO_ROOT, 'kit', 'manifest.d', '71-navigator-start.manifest');
    assert.ok(existsSync(manifest), 'the manifest is missing');
    const lines = readFileSync(manifest, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    assert.ok(lines.some((l) => l.startsWith('skills/navigator-start/SKILL.md:')), 'the manifest does not list the skill');
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir);
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      const written = join(repo.dir, 'docs', 'agents', 'skills', 'navigator-start', 'SKILL.md');
      assert.ok(existsSync(written), 'the scratch install did not write the skill');
      assert.equal(readFileSync(written, 'utf8'), readFileSync(SKILL_PATH, 'utf8'));
    } finally {
      repo.cleanup();
    }
  });
});
// --- crew habits 08: plan the first ticket and hand over -------------------------------------
// New block, so a rebase over onboarding 14's edits of the stage-order tests is
// clean. Same shape as above: one reader (step8, doneWhen), asserts that take the
// skill text, and mutations of a copy fed to those same asserts.

const step3 = (text) => stepMatching(text, 'propose the check command');
const step8 = (text) => stepMatching(text, 'plan the first ticket');

function doneWhenLines(text) {
  const at = text.indexOf('## Done when');
  assert.notEqual(at, -1, 'the skill has no ## Done when section');
  return text.slice(at).split('\n').filter((l) => l.startsWith('- [ ]'));
}

// Asserts: step 8 is the last step, after the grill offer, asks what to build
// first, and writes a ready-for-agent ticket in the tracker shape.
function assertStep8Ticket(text) {
  const steps = parseSteps(text);
  const i8 = steps.findIndex((s) => s.title.includes('plan the first ticket'));
  const iGrill = steps.findIndex((s) => s.title.includes('offer the vision and glossary grill'));
  assert.ok(i8 > iGrill && iGrill !== -1, 'step 8 must come after the grill offer');
  const b = steps[i8].body;
  assert.match(b, /what (the crew|we) should build first|what to build first/i, 'step 8 must ask what to build first');
  assert.match(b, /`ready-for-agent` ticket/, 'step 8 must write a ready-for-agent ticket');
  assert.match(b, /docs\/agents\/issue-tracker\.md/, 'step 8 must name the tracker doc for the ticket shape');
}

it('shows the current step and total even for skipped steps', () => {
  const steps = parseSteps(skill);
  assert.match(skill, /show .*before each step.*skipped/i);
  for (const { n, body } of steps) assert.ok(body.includes(`Step ${n} of ${steps.length}`));
});

function assertStep8Run(text) {
  const b = step8(text).body;
  assert.match(b, /write .*handoff.*private\/handoffs\/YYYY-MM-DD-navigator\.md/i);
  assert.match(b, /one plain message.*Onboarding is done.*Set up.*Handoff.*new session.*\/navigator.*\$navigator/i);
  assert.match(b, /Stop here\. Do not start any crew\.\s*$/);
  assert.doesNotMatch(b, /dispatch(ing)? a shipwright/i);
}

// Asserts: points at the workflow doc, does not copy its steps.
function assertStep8Points(text) {
  const b = step8(text).body;
  assert.match(b, /docs\/agents\/workflow\.md/, 'step 8 must point at the workflow doc');
  for (const copied of [/throwaway branch/i, /fast-forward only/i, /run the check command/i, /product-question/i, /fix rounds?/i]) {
    assert.doesNotMatch(b, copied, `step 8 must not restate the workflow: ${copied}`);
  }
}

// Asserts: grill, plan, first dispatch appear in this order, in step 8.
function assertStep8Promise(text) {
  const b = step8(text).body;
  const g = b.search(/\bgrill\b/i);
  const p = b.search(/\bplan it\b/i);
  assert.match(b, /Leave the first dispatch for the new session/);
  const d = b.search(/\bfirst dispatch\b/i);
  assert.ok(g !== -1 && p !== -1 && d !== -1, 'step 8 must hold grill, plan and first dispatch');
  assert.ok(g < p && p < d, 'step 8 must word grill, plan, first dispatch in that order');
}

// Asserts: the Done when list gained the first-ticket and check lines and kept the old order.
function assertDoneWhen(text) {
  const lines = doneWhenLines(text);
  const old = [/captain has seen the exploration/, /session ends with/];
  const at = old.map((re) => lines.findIndex((l) => re.test(l)));
  assert.ok(at.every((n) => n !== -1), 'an existing Done when line is missing');
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'the existing Done when lines changed order');
  const mine = lines.findIndex((l) => /first ticket was planned/i.test(l) && /declined/i.test(l));
  assert.notEqual(mine, -1, 'Done when must gain the first-ticket line');
  assert.equal(lines.length, old.length + 2, 'Done when must gain exactly two lines');
}

// Asserts: the list can end in any repo (v1 269), and only as step 3 settles a check:
// a green run or a verified opt-out (v1 326).
function assertDoneWhenCheck(text) {
  const lines = doneWhenLines(text);
  assert.ok(lines.includes('- [ ] The accepted check ran green, or the captain opted out and `.nakama.conf` shows no `check_command`.'),
    'Done when must accept a green run or a verified opt-out only');
  assert.match(step3(text).body, /settled only by a green run, or by `--no-check` and a read of `\.nakama\.conf` that shows no `check_command`/,
    'step 3 must settle a failing check the same way');
  for (const line of lines) {
    assert.doesNotMatch(line, /\b(npm|npx|pnpm|yarn|bun|pip|poetry|uv|cargo|make|gradle|maven)\b/i, 'Done when names a package manager');
    if (/\b(green|passes|passed)\b/i.test(line)) assert.match(line, /opted out/, 'Done when demands a green check');
  }
}

describe('navigator-start step 8 (v1 74)', () => {
  it('step 8 follows the grill offer, asks what to build first and writes a ready-for-agent ticket', () => {
    assertStep8Ticket(skill);
  });
  it('step 8 writes a handoff, gives one closing message and stops', () => {
    assertStep8Run(skill);
  });
  it('step 8 points at the workflow doc and does not restate it', () => {
    assertStep8Points(skill);
  });
  it('step 8 plans after the grill and defers dispatch to the new session', () => {
    assertStep8Promise(skill);
  });
  it('Done when gains the first-ticket and check lines and keeps the old lines in order', () => {
    assertDoneWhen(skill);
  });
  it('Done when agrees with step 3: a green run or an opt-out, in any repo (v1 326)', () => {
    assertDoneWhenCheck(skill);
  });
  it('guard: step 8 names no harness or model', () => {
    assert.doesNotMatch(step8(skill).body.toLowerCase(), /\b(claude|grok|cursor|codex|hermes|agy|antigravity|gemini|opencode|gpt|sonnet|opus|haiku|qwen)\b/);
  });
});

describe('navigator-start step 8 asserts are red-checked against mutations (v1 74)', () => {
  const cut = (text, re) => dropSentence(text, re);
  const swap = (text, a, b) => {
    assert.ok(text.includes(a), 'the mutation target is not in the skill text');
    return text.replace(a, b);
  };

  it('(a) removing step 8 fails the ticket assert', () => {
    const m = skill.slice(0, skill.search(/^8\. \*\*/m)) + skill.slice(skill.indexOf('## Done when'));
    assert.throws(() => assertStep8Ticket(m));
  });
  it('(b) asking nothing about what to build first fails the ticket assert', () => {
    assert.throws(() => assertStep8Ticket(swap(skill, /ask the captain what to build first/i.exec(skill)[0], 'move on')));
  });
  it('(c) writing a plain ticket instead of ready-for-agent fails the ticket assert', () => {
    assert.throws(() => assertStep8Ticket(swap(skill, 'a `ready-for-agent` ticket', 'a ticket')));
  });
  it('(d) omitting the handoff location fails the run assert', () => {
    assert.throws(() => assertStep8Run(swap(skill, 'private/handoffs/YYYY-MM-DD-navigator.md', 'a file')));
  });
  it('(e) omitting the command fails the run assert', () => {
    assert.throws(() => assertStep8Run(swap(skill, '$navigator', 'resume')));
  });
  it('(f) starting crew after the message fails the run assert', () => {
    assert.throws(() => assertStep8Run(swap(skill, 'Stop here.', 'Dispatch a shipwright.')));
  });
  it('(g) dropping the workflow pointer fails the points assert', () => {
    assert.throws(() => assertStep8Points(skill.split('docs/agents/workflow.md').join('the workflow')));
  });
  it('(h) copying a workflow rule into step 8 fails the points assert', () => {
    assert.throws(() => assertStep8Points(swap(skill, 'this step does not copy them.', 'this step does not copy them. Land rebases on a throwaway branch.')));
  });
  it('(i) moving "first dispatch" before the plan fails the promise assert', () => {
    assert.throws(() => assertStep8Promise(swap(skill, 'After the grill offer', 'After the grill offer and the first dispatch')));
  });
  it('(j) a Done when list without the new line fails the Done when assert', () => {
    assert.throws(() => assertDoneWhen(cut(skill, /- \[ \] The first ticket was planned[^\n]*\n/)));
  });
  it('(k) reordering the old Done when lines fails the Done when assert', () => {
    const lines = doneWhenLines(skill);
    const m = swap(swap(skill, lines[0], 'TMP'), lines[2], lines[0]).replace('TMP', lines[2]);
    assert.throws(() => assertDoneWhen(m));
  });
  it('(l) a Done when line that demands a green npm test fails the check assert (v1 269)', () => {
    assert.throws(() => assertDoneWhenCheck(`${skill}- [ ] \`npm test\` green.\n`), /package manager/);
    assert.throws(() => assertDoneWhenCheck(`${skill}- [ ] The check is green.\n`), /green check/);
  });
  it('(m) a Done when line that accepts a reported result fails the check assert (v1 326)', () => {
    const m = skill.replace(/^- \[ \] The accepted check ran.*$/m, '- [ ] The accepted check ran and its result was reported, or the captain opted out.');
    assert.throws(() => assertDoneWhenCheck(m), /green run or a verified opt-out/);
  });
  it('(n) a step 3 that settles a failing check by a report fails the check assert (v1 326)', () => {
    const m = swap(skill, 'settled only by a green run', 'settled by a report, a green run');
    assert.throws(() => assertDoneWhenCheck(m), /step 3 must settle/);
  });
});

// --- v1 83: the skill names the four steps the first session skipped -----------
// Same shape: one reader per sentence, asserts that take the skill text, and a
// mutation of a copy fed to the same assert. The survey command is also run for
// real with --dry-run in a scratch repo that has the kit installed.

const DISPATCH_DOC = readFileSync(join(REPO_ROOT, 'kit', 'docs', 'agents', 'dispatch.md'), 'utf8');
const WORKFLOW_DOC = readFileSync(join(REPO_ROOT, 'kit', 'docs', 'agents', 'workflow.md'), 'utf8');

function assertOffersInstallCommit(text) {
  const b = stepMatching(text, 'propose the check command').body;
  assert.match(b, /offer to commit the install/i, 'step 3 must offer to commit the install');
  assert.match(b, /ask (the captain )?first/i, 'step 3 must say to ask first, never commit silently');
}

function assertPushBeforeLand(text) {
  const b = stepMatching(text, 'plan the first ticket').body;
  const push = b.search(/push `main` before `land`/i);
  assert.ok(push !== -1, 'step 8 must say to push main before land');
}

// The exact survey command from step 6: the one backticked `node scripts/dispatch.mjs ...` line.
function surveyCommand(text) {
  const b = stepMatching(text, 'offer the survey').body;
  const m = b.match(/`(node scripts\/dispatch\.mjs archaeologist [^`]+)`/);
  assert.ok(m, 'step 6 must give the exact dispatch command for the survey');
  return m[1];
}

function assertSurveyCommandShape(text) {
  const cmd = surveyCommand(text);
  assert.match(cmd, /docs\/agents\/roles\/briefs\/archaeologist-survey\.md --brief docs\/agents\/roles\/briefs\/archaeologist-survey\.md$/, 'the survey has no ticket: the brief path is both the ticket file and the --brief');
  assert.doesNotMatch(cmd, /--dry-run/, 'the skill command is the real one, not a dry run');
}

function assertOneCommandPointer(text) {
  const top = text.slice(0, text.indexOf('## Steps'));
  assert.match(top, /one shell command per call/i, 'the top of the skill must name the one-command rule');
  assert.match(top, /docs\/agents\/workflow\.md/, 'the pointer must name the workflow doc');
  assert.ok(!/in the shape the harness allows\.\*\* Refused/i.test(text), 'the rule text must not be copied into the skill');
}

const swap83 = (text, from, to) => {
  assert.ok(text.includes(from), `mutation target missing: ${from}`);
  return text.replace(from, to);
};

describe('navigator-start names the skipped steps (v1 83)', () => {
  it('offers to commit the install and asks first', () => assertOffersInstallCommit(skill));
  it('says to push main before land', () => assertPushBeforeLand(skill));
  it('gives the exact survey command, with the brief as ticket and --brief', () => assertSurveyCommandShape(skill));
  it('points at the one-command rule by name, and the rule is still in workflow.md', () => {
    assertOneCommandPointer(skill);
    assert.match(WORKFLOW_DOC, /\*\*One shell command per call, in the shape the harness allows\.\*\*/);
  });
  it('dispatch.md carries the same survey command as its example line', () => {
    assert.ok(DISPATCH_DOC.includes(surveyCommand(skill)), 'dispatch.md must hold the survey command the skill gives');
  });
  it('the survey command passes dispatch --dry-run in a scratch repo with the kit installed', () => {
    const repo = createScratchRepo();
    // Not the host's: no Herdr env, and a PATH that holds only a stub harness binary first.
    const fake = createFakeBin(['git', 'node', 'claude']);
    try {
      const inst = runInstaller(repo.dir);
      assert.equal(inst.status, 0, `stderr: ${inst.stderr}`);
      const [, ...argv] = surveyCommand(skill).split(' ');
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HERDR_')));
      const res = spawnSync(process.execPath, [...argv, '--workspace', 'w1', '--dry-run'], { cwd: repo.dir, encoding: 'utf8', env: { ...env, PATH: fake.binDir } });
      assert.equal(res.status, 0, `stdout: ${res.stdout} stderr: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.match(out.brief, /archaeologist-survey\.md$/);
      assert.match(out.agent, /^archaeologist(-|$)/);
    } finally {
      repo.cleanup();
      fake.cleanup();
    }
  });
  it('the skill names no harness, model or provider in the new sentences', () => {
    assert.doesNotMatch(flat, /\b(claude|grok|cursor|codex|gemini|gpt|sonnet|opus|haiku|qwen|anthropic|openai)\b/);
  });

  it('(a) dropping the install-commit offer fails its assert', () => {
    const mutated = swap83(skill, 'offer to commit the install', 'commit the install');
    assert.notEqual(mutated, skill);
    assert.throws(() => assertOffersInstallCommit(mutated), /must offer to commit the install/);
  });
  it('(b) dropping the ask-first clause fails its assert', () => {
    const mutated = skill.replace(/ask first/gi, 'go ahead');
    assert.notEqual(mutated, skill);
    assert.throws(() => assertOffersInstallCommit(mutated), /ask first/);
  });
  it('(c) dropping the push-before-land sentence fails its assert', () => {
    const mutated = swap83(skill, 'Push `main` before `land`', 'Land');
    assert.notEqual(mutated, skill);
    assert.throws(() => assertPushBeforeLand(mutated), /push main before land/);
  });
  it('(d) a survey command with the ticket missing fails the shape assert', () => {
    const cut = skill.replace('archaeologist docs/agents/roles/briefs/archaeologist-survey.md --brief', 'archaeologist --brief');
    assert.notEqual(cut, skill);
    assert.throws(() => assertSurveyCommandShape(cut));
  });
  it('(e) dropping the one-command pointer fails its assert', () => {
    const mutated = skill.replace(/one shell command per call/gi, 'run commands');
    assert.notEqual(mutated, skill);
    assert.throws(() => assertOneCommandPointer(mutated), /one-command rule/);
  });
});

// --- v1 84: the day-one grill asks what the captain wants, and uses the installed skills
// Same shape as above: one assert helper per behaviour, fed the real skill and then
// mutants (each mutant is built before assert.throws, so a failed replace cannot pass).

const grillStep = (text) => stepMatching(text, 'offer the vision and glossary grill');

// For `new`: an open, free-text first question; no recommended label, no option list.
function assertGrillNewOpensFree(text) {
  const b = grillStep(text).body;
  assert.match(b, /for `new`[^.]*first question is open and free text/i, 'step 7 must open `new` with a free-text question');
  assert.match(b, /what do you want to build, and what are your goals\?/i, 'step 7 must word the open question');
  assert.match(b, /no menu of options/i, 'step 7 must say there is no menu of options');
  assert.match(b, /no recommended-answer label/i, 'step 7 must say there is no recommended-answer label');
  assert.doesNotMatch(b, /\(recommended\)/i, 'step 7 must not carry a "(Recommended)" label in its text');
  const optionLines = b.split('\n').slice(1).filter((l) => /^\s*([-*]|\d+[.)]|[a-d][.)])\s/.test(l));
  assert.deepEqual(optionLines, [], 'step 7 must hold no option list');
}

// For `established`: the two skills, fed by the survey map.
function assertGrillEstablishedSkills(text) {
  const b = grillStep(text).body;
  assert.match(b, /for `established`[^.]*`grilling` skill[^.]*`domain-modeling` skill/i, 'step 7 must name both skills in the `established` sentence');
  assert.match(b, /repo map[^.]*(as context|feeds|fed)|(feed|fed|giving|give)[^.]*repo map/i, 'step 7 must say the survey map feeds the skills');
  assert.match(b, /captain's words, not the folder name/i, 'step 7 must seed the answers from the captain, not the folder name');
}

// An existing repo: survey, then the docs-aware grill, never a plain grill; batch per turn.
function assertGrillDocsAwareBatch(text) {
  const b = grillStep(text).body;
  assert.match(b, /after the survey map is written[^.]*`grilling`[^.]*then[^.]*`domain-modeling`/i, 'the survey comes first, then the two skills');
  assert.match(b, /never a plain grill/i, 'step 7 must rule out a plain grill');
  assert.match(b, /batch per turn/i, 'step 7 must ask the questions in a batch per turn');
}

describe('navigator-start step 7: the day-one grill (v1 84)', () => {
  it('opens `new` with a free-text question, no recommended label, no option list', () => {
    assertGrillNewOpensFree(skill);
  });

  it('names the grilling and domain-modeling skills for `established`, fed by the survey map', () => {
    assertGrillEstablishedSkills(skill);
  });

  it('starts an existing repo with the survey, then the docs-aware grill, in a batch per turn', () => {
    assertGrillDocsAwareBatch(skill);
  });

  it('keeps propose-review-write, the three outputs and never-overwrite', () => {
    const b = grillStep(skill).body;
    assert.match(b, /propose[^.]*review[^.]*write/i);
    assert.match(b, /vision[^.]*glossary[^.]*ADR/i);
    assert.match(b, /never overwrit/i);
  });

  it('(m1) a `new` step that carries a "(Recommended)" label fails its own assert', () => {
    const mutant = skill.replace('no recommended-answer label', 'no recommended-answer label (Recommended)');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillNewOpensFree(mutant), /must not carry a "\(Recommended\)" label/);
  });

  it('(m1b) dropping the no-recommended-answer-label clause fails its own assert', () => {
    const mutant = skill.replace(' and no recommended-answer label', '');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillNewOpensFree(mutant), /no recommended-answer label/);
  });

  it('(m2) a `new` step with a bulleted option list fails its own assert', () => {
    const mutant = skill.replace('no menu of options', 'no menu of options\n   - option A\n   - option B');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillNewOpensFree(mutant), /must hold no option list/);
  });

  it('(m3) dropping the open first question fails its own assert', () => {
    const mutant = skill.replace('first question is open and free text', 'first question is a choice');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillNewOpensFree(mutant), /free-text question/);
  });

  it('(m4) dropping the domain-modeling skill fails its own assert', () => {
    const mutant = skill.replace('`domain-modeling` skill', 'glossary habit');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillEstablishedSkills(mutant), /both skills in the `established` sentence/);
  });

  it('(m4b) moving the two skills out of the `established` sentence fails its own assert', () => {
    const mutant = skill.replace('For `established`, after the survey map', 'For `new`, after the survey map');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillEstablishedSkills(mutant), /both skills in the `established` sentence/);
  });

  it('(m5) dropping the repo-map feed fails its own assert', () => {
    const mutant = skill.replace(/giving them the repo map as context/, 'giving them nothing');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillEstablishedSkills(mutant), /survey map feeds/);
  });

  it('(m6) allowing a plain grill fails its own assert', () => {
    const mutant = skill.replace('never a plain grill', 'or a plain grill');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillDocsAwareBatch(mutant), /rule out a plain grill/);
  });

  it('(m7) the old one-at-a-time wording fails its own assert', () => {
    const mutant = skill.replace('batch per turn', 'single question per turn');
    assert.notEqual(mutant, skill);
    assert.throws(() => assertGrillDocsAwareBatch(mutant), /batch per turn/);
  });
});

it('holds the first dispatch until the main checkout has the agreed settings or the captain opts out', () => {
  const check = stepMatching(skill, 'propose the check command').body;
  assert.match(check, /--accept=N --stage=STAGE/);
  assert.match(check, /give the captain the one command.*terminal/i);
  assert.match(check, /read .*\.nakama\.conf.*back in the main checkout/i);
  assert.match(check, /do not dispatch the first ticket until .*stage.*check_command.*or the captain explicitly chose to work without a check/i);
});

// --- v1 170: the first push of main is asked for, never assumed -----------------

// Step 3: one question for the commit and the push, naming the remote and what
// goes up, and the commit alone is a valid answer.
function assertAsksCommitAndPush(text) {
  const b = stepMatching(text, 'propose the check command').body;
  assert.match(b, /ask first, in one question for the commit and the push/i, 'step 3 must ask about commit and push in one question');
  assert.match(b, /question names the remote/i, 'the question must name the remote');
  assert.match(b, /what goes up[^.]*kit files[^.]*skills[^.]*plans/i, 'the question must name what goes up');
  assert.match(b, /may accept the commit only/i, 'step 3 must allow a commit without a push');
}

// Step 8: no push without the yes; a no stays local and `land` cannot run.
function assertPushNeedsYes(text) {
  const b = step8(text).body;
  assert.match(b, /push it only after the captain said yes to the push/i, 'step 8 must wait for the yes before pushing main');
  assert.match(b, /after a no,[^.]*everything local[^.]*`land`[^.]*until `main` is pushed/i, 'step 8 must say what a no means for land');
}

describe('navigator-start asks before it pushes the install (v1 170)', () => {
  it('step 3 asks for the commit and the push in one question naming the remote and what goes up', () => {
    assertAsksCommitAndPush(skill);
  });
  it('step 8 pushes main only after that yes, and says what a no means for land', () => {
    assertPushNeedsYes(skill);
  });
  it('(a) a question that asks about the commit alone fails the step-3 assert', () => {
    const m = swap83(skill, 'for the commit and the push', 'for the commit');
    assert.throws(() => assertAsksCommitAndPush(m), /in one question/);
  });
  it('(b) pushing without waiting for the yes fails the step-8 assert', () => {
    const m = swap83(skill, ', and push it only after the captain said yes to the push', '');
    assert.throws(() => assertPushNeedsYes(m), /wait for the yes/);
  });
});

it('offers seven habits before the install commit and shows the current choice on repeat', () => {
  const body = stepMatching(skill, 'propose the check command').body.split('offer to commit the install')[0];
  assert.match(body, /docs\/agents\/habits\.md/);
  assert.match(body, /show the current choice.*seven.*reason/i);
  assert.match(body, /`all` for all seven, numbers for some, or `none`\?/);
  assert.match(body, /`""` for `all`/);
  assert.doesNotMatch(body, /\bEnter\b/);
  assert.match(body, /no answer.*unchanged/i);
});

it('step 8 asks to commit the `.gitignore` line it wrote before it says onboarding is done (v1 429)', () => {
  const body = stepMatching(skill, 'plan the first ticket').body;
  const part = body.slice(body.indexOf('add `private/` to `.gitignore`'), body.indexOf('**Save what was kept.**'));
  assert.match(part, /ask the captain whether to commit `\.gitignore` alone/i);
  assert.match(part, /already held uncommitted edits/i);
  assert.match(part, /only on a yes/i);
  assert.match(part, /push decision from step 3/i);
});

// --- v1 178: a failing check is settled before the install commit is offered ----

function assertSettlesRedCheck(text) {
  const b = stepMatching(text, 'propose the check command').body;
  const settle = b.search(/settle a failing check/i);
  assert.ok(settle !== -1 && settle < b.indexOf('offer to commit the install'), 'step 3 must settle a failing check before the commit offer');
  const part = b.slice(settle, b.indexOf('**Choose habits.**'));
  assert.match(part, /in the day-one run or in the commit hook/i);
  assert.match(part, /narrower command/i);
  assert.match(part, /fix[^.]*first/i);
  assert.match(part, /day-one-check\.mjs" "<root>" --no-check`[^.]*handoff/i);
}

function assertOffersCommitOnlyWhenSettled(text) {
  const b = stepMatching(text, 'propose the check command').body;
  const offer = b.split('\n').find((l) => l.includes('offer to commit the install'));
  assert.match(offer, /once the check has run green, or a read of `\.nakama\.conf` shows no `check_command`/i);
  assert.match(b, /done when[^\n]*run green[^\n]*no `check_command`/i);
}

describe('navigator-start settles a red check (v1 178)', () => {
  it('the install commit is offered only after a green run or a verified removal', () => {
    assertOffersCommitOnlyWhenSettled(skill);
  });
  it('(b) offering it once the check has merely run fails the assert', () => {
    const old = skill.replace(/once the check has run green, or[^,]*, offer/, 'once the check has run or the captain has opted out, offer');
    assert.notEqual(old, skill);
    assert.throws(() => assertOffersCommitOnlyWhenSettled(old));
  });
  it('step 3 gives the three choices before it offers the install commit', () => {
    assertSettlesRedCheck(skill);
  });
  it('(a) settling after the commit offer fails the assert', () => {
    const at = skill.search(/ *\*\*Settle a failing check\.\*\*/);
    assert.notEqual(at, -1);
    const para = skill.slice(at, skill.indexOf('\n', at) + 1);
    const moved = swap83(skill.replace(para, ''), '4. **Report green', `${para}4. **Report green`);
    assert.throws(() => assertSettlesRedCheck(moved), /before the commit offer/);
  });
});

// --- v1 179: the main branch and a missing remote are settled in step 3 --------

function assertTellsMissingRemote(text) {
  const steps = parseSteps(text);
  const at = steps.findIndex((s) => /has no remote named origin[^.]*tell the captain[^.]*build and review[^.]*not land/i.test(s.body.replaceAll('`', '')));
  assert.ok(at !== -1, 'a step must tell the captain about a missing remote');
  assert.ok(at < steps.findIndex((s) => s.title.includes('plan the first ticket')), 'the missing remote comes before the first ticket is planned');
}

// The first save, whichever of the three it is, carries the name the captain confirmed, so none of them looks for it again.
function assertSavesConfirmedBranch(text) {
  const b = stepMatching(text, 'propose the check command').body;
  const first = b.slice(0, b.search(/settle a failing check/i));
  const saves = first.match(/`node "<root>\/scripts\/day-one-check\.mjs" "<root>" --(?:accept|command|no-check)[^`]*`/g) ?? [];
  assert.deepEqual(saves.map((c) => /--(accept|command|no-check)/.exec(c)[1]).sort(), ['accept', 'command', 'no-check']);
  for (const c of saves) assert.match(c, / --main-branch=NAME`$/, `${c} must carry the confirmed branch`);
  assert.doesNotMatch(first, /other than `main`|when it is not `main`/, 'a confirmed main is saved like any other name');
}

describe('navigator-start settles the main branch and the remote (v1 179)', () => {
  it('every first save carries the confirmed branch', () => {
    assertSavesConfirmedBranch(skill);
  });
  it('(b) a save without the branch fails the assert', () => {
    const m = swap83(skill, "--command='COMMAND' --stage=STAGE --main-branch=NAME", "--command='COMMAND' --stage=STAGE");
    assert.throws(() => assertSavesConfirmedBranch(m), /must carry the confirmed branch/);
  });
  it('going without a check does not waive the branch', () => {
    const b = stepMatching(skill, 'propose the check command').body;
    assert.match(b, /until it shows the confirmed `stage`[^.]*`main_branch`[^.]*, and either it shows the accepted `check_command` or the captain explicitly chose to work without a check/i);
    assert.match(b, /done when the saved settings are verified, and the check has run green or the captain explicitly opted out/i);
  });
  it('after a save from the terminal it runs the check only when the file shows one', () => {
    const b = stepMatching(skill, 'propose the check command').body;
    assert.match(b, /if the file now shows a `check_command`, run `node "<root>\/scripts\/day-one-check\.mjs" "<root>" --run` once/i);
  });
  it('tells the captain about a missing remote before it plans a ticket', () => {
    assertTellsMissingRemote(skill);
  });
  it('(a) telling it only after the ticket is planned fails the assert', () => {
    const at = skill.search(/ *\*\*Name a missing remote\.\*\*/);
    assert.notEqual(at, -1);
    const para = skill.slice(at, skill.indexOf('\n', at) + 1);
    const moved = swap83(skill.replace(para, ''), '   Leave the first dispatch', `${para}\n   Leave the first dispatch`);
    assert.throws(() => assertTellsMissingRemote(moved), /before the first ticket is planned/);
  });
  it('step 3 shows the branch with its source, asks, and reads the saved name back', () => {
    const b = stepMatching(skill, 'propose the check command').body;
    assert.match(b, /main branch[^.]*its source/i);
    assert.match(b, /--main-branch=NAME/);
    assert.match(b, /do not dispatch the first ticket until[^.]*`main_branch`/i);
  });
});

// --- v1 181: a refused write keeps the approved text, and one command saves it all ----

const REFUSED = '[When a write is refused](#when-a-write-is-refused)';

function assertRefusedWriteRoute(text) {
  const start = text.indexOf('\n## When a write is refused\n');
  assert.ok(start !== -1 && start < text.indexOf('\n## Steps\n'), 'the route has its own section before the steps');
  const route = text.slice(start, text.indexOf('\n## Steps\n'));
  assert.match(route, /`node scripts\/save-proposals\.mjs --add=PATH --from=DRAFT`/);
  assert.match(route, /do not ask for wider access/i);
  for (const title of ['propose the check command', 'offer the survey', 'offer the vision and glossary grill', 'plan the first ticket']) {
    const { n, body } = stepMatching(text, title);
    assert.ok(body.includes(REFUSED), `step ${n} must name the route for a refused write`);
    assert.match(body, /read(s)?\b[^.]*\bback/i, `step ${n} must read the files back`);
  }
}

// One save for everything, before the handoff, and the files read back before the commit is asked for.
function assertOneSave(text) {
  const b = stepMatching(text, 'plan the first ticket').body;
  const order = ['`.gitignore` before writing', '`node scripts/save-proposals.mjs`', 'read every listed file back', 'ask in one question whether to commit exactly those files', 'write the handoff in that folder']
    .map((phrase) => b.indexOf(phrase));
  assert.ok(order.every((at, i) => at !== -1 && (i === 0 || at > order[i - 1])), `step 8 must save, read back, commit, then hand over: ${order}`);
}

function assertGrillWithoutSkills(text) {
  const b = stepMatching(text, 'offer the vision and glossary grill').body;
  const part = b.slice(b.indexOf('**Without the two skills.**'));
  assert.match(part, /`grilling` and `domain-modeling`[^.]*installed\. If either is missing, tell the captain so/i);
  assert.doesNotMatch(part, /--install-matt-skills/);
  assert.match(part, /kit bundles both skills from Matt Pocock and team/);
  assert.match(part, /ask the questions under "Without the grill skills" in `docs\/agents\/vision-guide\.md`/);
}

describe('navigator-start finishes without write access (v1 181)', () => {
  it('steps 3, 6, 7 and 8 name the route for a refused write and read the files back', () => {
    assertRefusedWriteRoute(skill);
  });
  it('(a) a step that drops the route fails the assert', () => {
    const steps = parseSteps(skill).filter((s) => s.body.includes(REFUSED));
    assert.deepEqual(steps.map((s) => s.n), [3, 6, 7, 8]);
    for (const step of steps) {
      const m = swap83(skill, step.body, step.body.split(REFUSED).join('the captain'));
      assert.throws(() => assertRefusedWriteRoute(m), new RegExp(`step ${step.n} must name the route`));
    }
  });
  it('step 8 saves everything with one command, reads it back and asks for the commit', () => {
    assertOneSave(skill);
  });
  it('(b) asking for the commit without reading back fails the assert', () => {
    assert.throws(() => assertOneSave(swap83(skill, 'read every listed file back', 'go on')), /read back/);
  });
  it('step 7 goes on without the two skills', () => {
    assertGrillWithoutSkills(skill);
  });
  it('(c) offering the retired command fails the assert', () => {
    const m = swap83(skill, 'The kit bundles both skills from Matt Pocock and team', '`npx herdr-nakama --install-matt-skills`');
    assert.throws(() => assertGrillWithoutSkills(m), /install-matt-skills/);
  });
  it('guard: the installer never suggests the retired command', () => {
    assert.ok(!readFileSync(join(REPO_ROOT, 'install.sh'), 'utf8').includes('npx herdr-nakama --install-matt-skills'));
  });
});

// --- v1 285: the install commit holds the check setting the captain chose last ----

function settleRule(text) {
  const b = stepMatching(text, 'propose the check command').body;
  return b.slice(b.search(/\*\*settle a failing check/i), b.indexOf('**Choose habits.**'));
}

function assertStagesSettledConfig(text) {
  const part = settleRule(text);
  assert.match(part, /after `--no-check` or `--command`, stage[^.]* again with `git add \.nakama\.conf` before the install commit/i, 'the settle rule must stage the config again');
  assert.match(part, /after the commit, check that `git status --short \.nakama\.conf` prints nothing/i, 'the settle rule must check the config after the commit');
}

describe('navigator-start commits the settled check setting (v1 285)', () => {
  it('the settle rule stages .nakama.conf again and checks it after the commit', () => {
    assertStagesSettledConfig(skill);
  });

  it('with the real hook, the commands in the settle rule put the dropped check in HEAD', (t) => {
    const repo = installedRepo();
    t.after(repo.cleanup);
    const dayOne = (...args) => spawnSync(process.execPath, [join(REPO_ROOT, 'kit', 'scripts', 'day-one-check.mjs'), ...args], { cwd: repo.dir, encoding: 'utf8' });
    const fromRule = (re) => {
      const command = re.exec(settleRule(skill))?.[1];
      assert.ok(command, `the settle rule gives no command for ${re}`);
      const res = spawnSync(command, { shell: true, cwd: repo.dir, encoding: 'utf8' });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout;
    };

    writeFileSync(join(repo.dir, 'package.json'), JSON.stringify({ scripts: { test: 'exit 3' } }));
    const accepted = dayOne('--accept');
    assert.equal(accepted.status, 1, accepted.stdout + accepted.stderr);
    git(repo.dir, 'add', '-A');
    const refused = commit(repo.dir);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /blocked by the check command/);
    assert.match(git(repo.dir, 'show', ':.nakama.conf'), /^check_command=npm test$/m, 'the index holds the failing check');

    assert.equal(dayOne('--no-check').status, 0);
    fromRule(/`(git add [^`]*)`/);
    const res = commit(repo.dir);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.doesNotMatch(git(repo.dir, 'show', 'HEAD:.nakama.conf'), /^\s*check_command\s*=/m);
    assert.equal(fromRule(/`(git status [^`]*)`/), '');
  });
});

it('the trust question reaches every repo before the optional survey (v1 425)', () => {
  const before = skill.split('6. **Offer the survey.**')[0];
  assert.ok(before.length < skill.indexOf('node scripts/dispatch.mjs archaeologist'));
  const trust = before.split('**Folder trust.**')[1] ?? '';
  assert.match(trust, /every repo.*new.*empty.*declined survey/i);
  assert.match(trust, /empty list.*unanswered.*skip.*recorded answer/i);
  assert.match(trust, /tell the captain.*May dispatch answer checked folder trust prompts in folders it made for this project\? Which machines do you approve\? A harness may save trust for the entire repository, including the main checkout and linked worktrees\./i);
  assert.match(trust, /Only the captain.*Herdr pane with no agent.*node scripts\/dispatch.mjs --trust-machines <labels>.*only.*approve/);
  assert.match(trust, /silence.*never.*none/i);
});
