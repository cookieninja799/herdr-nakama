import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';
import { deadLinks, readRootWorkflow, toRootWorkflow } from './helpers/workflow-mirror.mjs';

const DOCS = ['workflow.md', 'handoffs.md', 'vision-guide.md'];

describe('workflow, handoff and vision docs (ticket 11)', () => {
  it('installs the three docs and the vision template into an empty repo', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      for (const f of DOCS) assert.ok(existsSync(join(repo.dir, 'docs/agents', f)), f);
      assert.ok(existsSync(join(repo.dir, 'VISION.md')));
    } finally { repo.cleanup(); }
  });

  for (const existing of ['VISION.md', 'docs/vision.md']) {
    it(`skips the vision template when ${existing} exists, still installs the docs`, () => {
      const repo = createScratchRepo();
      try {
        mkdirSync(join(repo.dir, 'docs'), { recursive: true });
        writeFileSync(join(repo.dir, existing), 'my vision\n');
        const dry = runInstaller(repo.dir, { args: ['--dry-run'] });
        assert.doesNotMatch(dry.stdout, /^create VISION\.md$/m);
        const res = runInstaller(repo.dir);
        assert.equal(res.status, 0, res.stderr);
        assert.equal(readFileSync(join(repo.dir, existing), 'utf8'), 'my vision\n');
        if (existing !== 'VISION.md') assert.ok(!existsSync(join(repo.dir, 'VISION.md')));
        for (const f of DOCS) assert.ok(existsSync(join(repo.dir, 'docs/agents', f)), f);
      } finally { repo.cleanup(); }
    });
  }

  it('re-install after the kit wrote VISION.md leaves the captain edits alone', () => {
    const repo = createScratchRepo();
    try {
      runInstaller(repo.dir);
      writeFileSync(join(repo.dir, 'VISION.md'), 'edited\n');
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(readFileSync(join(repo.dir, 'VISION.md'), 'utf8'), 'edited\n');
    } finally { repo.cleanup(); }
  });

  it('handoff doc has the format sections and the Interventions line; docs use glossary terms', () => {
    const h = readFileSync(join(REPO_ROOT, 'kit/docs/agents/handoffs.md'), 'utf8');
    for (const s of ['Goal', 'State', 'Done', 'To do', 'Bring back', 'Rules', 'Interventions:']) {
      assert.ok(h.includes(s), s);
    }
    assert.match(h, /git-ignored/);
    const w = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
    for (const s of ['dispatch', 'land', 'Open question', 'navigator', 'sniper', 'swordsman', 'queue']) {
      assert.ok(w.includes(s), s);
    }
    for (const f of DOCS) {
      const t = readFileSync(join(REPO_ROOT, 'kit/docs/agents', f), 'utf8');
      assert.doesNotMatch(t, /chief of staff|coordinator|builder|\bagent type\b/i, f);
    }
  });

  it('workflow doc names the expanded crew, wave, call, fix rounds, clock rule and the mirror matches (ticket 13)', () => {
    const w = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
    for (const s of ['shipwright', 'helmsman', 'Wave', 'Call', 'NEEDS', 'Fix rounds', 'at most 3', '## Comments',
      'refusal seen twice', 'check command', 'Check the clock before claiming a time', 'different provider', 'warning']) {
      assert.ok(w.includes(s), s);
    }
    assert.match(w, /shipwright builds/i);
    assert.match(w, /sniper checks/i);
    assert.equal(readRootWorkflow(), toRootWorkflow(w));
  });

  for (const dir of ['docs/agents', 'kit/docs/agents']) {
    // Guard for the kit's copy: it had no dead link before this ticket.
    it(`every relative link in ${dir}/workflow.md leads to a file (v1 158)`, () => {
      assert.deepEqual(deadLinks(readFileSync(join(REPO_ROOT, dir, 'workflow.md'), 'utf8'), dir), []);
    });
  }

  it('the link check reports a dead link and skips anchors and web links (v1 158)', () => {
    const text = '[a](handoffs.md) [b](no-such.md#x) [c](#stages) [d](https://example.com/e.md)';
    assert.deepEqual(deadLinks(text, 'docs/agents'), ['no-such.md#x']);
  });

  it('the root text differs from the kit text only in links to files the kit alone has (v1 158)', () => {
    assert.equal(
      toRootWorkflow('`staffing.json` [a](staffing.json) [b](roles/README.md#calls) [c](handoffs.md) [d](#stages) [e](no-such.md)'),
      '`staffing.json` [a](../../kit/docs/agents/staffing.json) [b](../../kit/docs/agents/roles/README.md#calls) [c](handoffs.md) [d](#stages) [e](no-such.md)',
    );
  });

  it('staffing guide covers the new roles, calls, override, hand-through step and the skim rule (ticket 13)', () => {
    const g = readFileSync(join(REPO_ROOT, 'kit/docs/agents/staffing-guide.md'), 'utf8');
    for (const s of ['helmsman', 'shipwright', 'musician', '`calls`', 'cycle', 'one row', 'warning',
      'one ticket through the gates by hand', "role cards' rules", '"Why:"']) {
      assert.ok(g.includes(s), s);
    }
  });

  it('the captain decisions on the sniper are stated once in the roles README and the workflow agrees (2026-12-11)', () => {
    const readme = readFileSync(join(REPO_ROOT, 'kit/docs/agents/roles/README.md'), 'utf8');
    assert.match(readme, /The navigator, the helmsman or the shipwright may call the sniper, and the sniper takes orders from whichever called it/);
    assert.match(readme, /sniper check before review is the default for any ticket that changes how the running app behaves/);
    assert.match(readme, /dated line under the ticket's `## Comments`\), and a docs-only ticket needs none/);
    assert.match(readme, /The sniper tests in the shipwright's worktree, read-only: it runs the app there and changes no code/);
    assert.doesNotMatch(readme, /sniper's pane|same sniper/);
    const nav = readFileSync(join(REPO_ROOT, 'kit/docs/agents/roles/navigator.md'), 'utf8');
    assert.doesNotMatch(nav, /sniper/i);
    const w = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
    const step7 = w.split('\n').find((l) => l.startsWith('7. **Test.**'));
    assert.match(step7, /changes how the running app behaves/);
    assert.match(step7, /docs-only ticket skips this step/);
    assert.match(step7, /in the shipwright's worktree/);
    assert.match(step7, /roles\/README\.md#shared-rules/);
    assert.match(w, /navigator or helmsman sets the ticket's `Status:`|navigator or helmsman sets the ticket/);
  });

  it('the staffing guide says a one-provider crew gets a warning, as the loader does (review M3)', () => {
    const g = readFileSync(join(REPO_ROOT, 'kit/docs/agents/staffing-guide.md'), 'utf8');
    assert.match(g, /single-provider crew gets a warning/);
    assert.doesNotMatch(g, /single-provider crew is refused/);
  });

  describe('suite tests and review evidence (v1 493)', () => {
    const workflow = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
    const policy = workflow.split(/^## Suite tests and review evidence\n/m)[1]?.split(/^## /m)[0] ?? '';

    it('requires registration of repo suite tests in the same branch', () => {
      assert.match(policy, /A ticket that adds tests to the repo's own test suite must register them in the check command in the same branch\./);
    });

    it('records the requested one-off check and leaves the evidence verdict to the reviewer', () => {
      assert.match(policy, /one-off runtime or browser check, record the command and its output on the ticket as evidence\./);
      assert.match(policy, /Reviewers judge whether the evidence shows what the ticket asks for\./);
      assert.match(policy, /A reviewer can require registration of this check in the check command only when the ticket calls for it\./);
    });

    it('counts a dated user waiver for its named finding only', () => {
      assert.match(policy, /a dated line on the ticket records the user's waiver of a named finding\./);
      assert.match(policy, /Apply it only to that finding\./);
      assert.match(policy, /an agent's `Decided without the captain:` line as a decision record only\./);
    });

    it('uses one rule in the kit and installed workflow and links both cards to it', () => {
      assert.equal(readRootWorkflow(), toRootWorkflow(workflow));
      assert.doesNotMatch(workflow, /A ticket that adds tests registers them/);
      for (const role of ['shipwright.md', 'swordsman.md']) {
        const card = readFileSync(join(REPO_ROOT, 'kit/docs/agents/roles', role), 'utf8');
        const rules = card.split(/^## Rules\n/m)[1].split(/^## /m)[0];
        assert.match(rules, /\[suite tests and review evidence\]\(\.\.\/workflow\.md#suite-tests-and-review-evidence\)/i, role);
        assert.doesNotMatch(rules, /A ticket that adds tests registers them|one-off runtime or browser check|Decided without the captain:.*waiver/);
      }
    });
  });

  it('a helmsman runs every wave and the navigator never does (crew habits 03)', () => {
    const w = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
    const wave = w.split('\n').find((l) => l.startsWith('- **Wave.**'));
    assert.match(wave, /two or more tickets[^.]*helmsman/i);
    assert.match(wave, /single ticket stays with the navigator/i);
    assert.doesNotMatch(w, /navigator runs a wave/i);
    const intro = w.split('\n## The flow\n')[1].split('\n1. ')[0];
    assert.match(intro, /two or more tickets/i);
    assert.match(intro, /ends its turn/i);
    assert.equal(readRootWorkflow(), toRootWorkflow(w));
  });

  it('the brief and dispatch steps name who runs them in a wave (crew habits 03)', () => {
    const w = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
    for (const start of ['4. **Brief.**', '5. **Dispatch.**']) {
      const step = w.split('\n').find((l) => l.startsWith(start));
      assert.ok(step.startsWith(`${start} The navigator, or the helmsman in a wave, `), start);
    }
    assert.doesNotMatch(w, /\bbatch(es)?\b/i);
  });

  it('the glossary gives every wave to the helmsman, with no navigator fallback (crew habits 03)', () => {
    const g = readFileSync(join(REPO_ROOT, 'GLOSSARY.md'), 'utf8');
    const wave = g.split('\n**Wave**:\n')[1].split('\n\n')[0];
    assert.match(wave, /two or more tickets[^.]*helmsman/i);
    assert.match(wave, /single ticket stays with the navigator/i);
    assert.match(wave, /do not touch the same files are built at the same time[^.]*the rest wait their turn/i);
    assert.doesNotMatch(wave, /navigator runs/i);
  });

  describe('Day one section (onboarding 09)', () => {
    const w = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
    const start = w.indexOf('\n## Day one\n');
    const rest = start >= 0 ? w.slice(start + 1) : '';
    const section = rest.slice(0, rest.indexOf('\n## ', 5) >= 0 ? rest.indexOf('\n## ', 5) : undefined);

    it('has a Day one section', () => {
      assert.ok(start >= 0, 'no "## Day one" heading in the workflow doc');
    });

    it('lists no steps of its own: navigator-start holds them (v1 251)', () => {
      assert.deepEqual(section.split('\n').filter((l) => /^\d+\. /.test(l)), []);
      assert.match(section, /`navigator-start` holds the steps/);
    });

    it('says each step is safe to run twice', () => {
      assert.match(section, /safe to (re-?run|run again|run twice)/i);
    });

    it('names navigator-start as the runner of the steps', () => {
      assert.match(section, /`navigator-start`/);
    });

    it('says the order depends on the stage and points at the Stages section', () => {
      assert.match(section, /order depends on the stage/i);
      assert.match(section, /\[Stages\]\(#stages\)/);
    });

    it('says an unset stage is treated as established', () => {
      assert.match(section, /unset stage is treated as `?established`?/i);
    });

    it('the mirror matches the kit copy', () => {
      assert.equal(readRootWorkflow(), toRootWorkflow(w));
    });
  });

  describe('Stages section (onboarding 14)', () => {
    const w = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
    const start = w.indexOf('\n## Stages\n');
    const rest = start >= 0 ? w.slice(start + 1) : '';
    const section = rest.slice(0, rest.indexOf('\n## ', 5) >= 0 ? rest.indexOf('\n## ', 5) : undefined);
    const bullet = (name) => section.split('\n').find((l) => l.startsWith(`- **${name}`)) ?? '';

    it('has a heading that is exactly "Stages", so the Day one pointer #stages resolves', () => {
      assert.ok(start >= 0, 'no "## Stages" heading');
      const pointer = w.match(/\]\(#([a-z-]+)\)/g) ?? [];
      assert.ok(pointer.includes('](#stages)'), 'Day one does not point at #stages');
      const slugs = [...w.matchAll(/^## (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-'));
      assert.ok(slugs.includes('stages'));
    });

    it('sits after Day one and before Waves, calls and fix rounds', () => {
      const a = w.indexOf('\n## Day one\n');
      const b = w.indexOf('\n## Waves, calls and fix rounds\n');
      assert.ok(a < start && start < b);
    });

    it('new: no survey, and the grill follows the machine facts', () => {
      assert.match(bullet('`new`'), /no survey; the grill follows the machine facts/i);
    });

    it('new: with no code yet, the kit self-check is the check command until the first ticket adds a real one', () => {
      assert.match(bullet('`new`'), /with no code yet, the kit self-check is the check command until the first ticket adds a real one; a repo with code uses its own/i);
    });

    it('new: light risk defaults, risky only on the existing rules', () => {
      assert.match(bullet('`new`'), /light risk defaults[^.]*only on the existing rules/i);
    });

    it('established: survey first, then the grill from its map', () => {
      assert.match(bullet('`established`'), /survey first, then the grill from its map/i);
    });

    it('established: the repo own check is found and run once with consent; normal risk defaults', () => {
      const b = bullet('`established`');
      assert.match(b, /repo's own check is found and run once, with the captain's consent/i);
      assert.match(b, /normal risk defaults/i);
    });

    it('live: no live-app guards in the first release, they come later, and live behaves as established until then', () => {
      const b = bullet('`live`');
      assert.match(b, /the first release has no live-app guards; they come later\./i);
      assert.match(b, /until then, `live` behaves as `established`\./i);
    });

    it('the glossary promises no live guard the first release lacks', () => {
      const glossary = readFileSync(join(REPO_ROOT, 'GLOSSARY.md'), 'utf8');
      const entry = (term) => {
        const from = glossary.indexOf(`**${term}**:\n`);
        assert.notEqual(from, -1, `no glossary entry for ${term}`);
        return glossary.slice(from, glossary.indexOf('_Avoid_', from));
      };
      assert.match(entry('Stage'), /the first release has no live-app guards; they come later\. Until then, `live` behaves as `established`\./i);
      assert.doesNotMatch(entry('Stage'), /adds guards/i);
      assert.doesNotMatch(entry('Environments doc'), /\blive\b|deploys/i);
    });

    it('an unset stage behaves as established until the skill has asked', () => {
      assert.match(bullet('Unset'), /behaves as `established` until the first-session skill has asked/i);
    });

    it('the mirror matches the kit copy and the section names no harness or model', () => {
      assert.equal(readRootWorkflow(), toRootWorkflow(w));
      assert.doesNotMatch(section, /\b(claude|grok|cursor|codex|hermes|gemini|opencode|gpt|sonnet|opus|haiku|qwen)\b/i);
    });
  });
});

it('an extra round after parking is the captain\'s to buy and still needs review', () => {
  const workflow = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8');
  const last = workflow.split('\n').find(line => line.startsWith('- **Out of rounds.**'));
  assert.ok(last);
  assert.match(last, /only the captain can approve/i);
  assert.match(last, /same shipwright/);
  assert.match(last, /fresh.*PASS.*exact head/);
});

it('step 11 closes the ticket before the next land and leaves the push to the captain', () => {
  const step = readFileSync(join(REPO_ROOT, 'kit/docs/agents/workflow.md'), 'utf8').match(/^11\. .*$/m)[0];
  assert.match(step, /commit only .*status.*spec/i);
  assert.match(step, /ask.*approval/i);
  assert.match(step, /captain.*git push origin/);
  assert.match(step, /after a no.*local.*next `land`.*blocked/i);
});
