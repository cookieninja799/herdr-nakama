import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseDispatchArgs, validateDispatchArgs } from '../kit/scripts/dispatch-core.mjs';
import coordinateGuard from '../kit/adapters/pi/coordinate-guard.ts';
import { createScratchRepo } from './helpers/scratch-repo.mjs';
import { checkCommand } from '../kit/adapters/claude-code/command-shape.mjs';

const read = path => readFileSync(new URL('../kit/' + path, import.meta.url), 'utf8');

it('navigator checks the newest handoff and reports without starting crew, even without a handoff', () => {
  const skill = read('skills/navigator/SKILL.md');
  assert.match(skill, /^name: navigator$/m);
  assert.ok(skill.includes('docs/agents/roles/navigator.md'));
  assert.ok(skill.includes('docs/agents/habits.md'));
  assert.match(skill, /newest .*?-navigator\.md/);
  assert.match(skill, /branch.*commit.*Status:/);
  assert.match(skill, /no handoff.*queue.*open panes/i);
  assert.match(skill, /waiting.*running.*next/);
  assert.match(skill, /Do not start.*crew/);
  assert.ok(read('manifest.d/59-navigator-skill.manifest').includes(
    'skills/navigator/SKILL.md:docs/agents/skills/navigator/SKILL.md'));
});

it('looks for the newest handoff in both folders', () => {
  const step = read('skills/navigator/SKILL.md').split('\n2. ')[1].split('\n3. ')[0];
  assert.match(step, /`private\/handoffs\/` and `<git common dir>\/handoffs\/`/);
  assert.match(step, /no handoff in either folder/i);
});

it('onboarding picks the handoff folder first and edits .gitignore only for private/', () => {
  const step = read('skills/navigator-start/SKILL.md').split('\n8. **')[1];
  const pick = step.search(/first pick the handoff folder by the rule in `docs\/agents\/handoffs\.md`/i);
  const ignore = step.indexOf('`.gitignore`');
  assert.ok(pick !== -1 && pick < ignore, 'the folder is picked before the .gitignore edit');
  assert.match(step, /for `private\/handoffs\/` only, if the repo does not already ignore `private\/`[^.]*`\.gitignore`/i);
});

it('lists and reads local panes before checking remote machines', () => {
  const skill = read('skills/navigator/SKILL.md');
  const commands = [...skill.split('\n3. ')[1].split('\n4. ')[0].matchAll(/`((?:herdr|node) [^`]+)`/g)].map(match => match[1]);
  assert.deepEqual(commands, [
    'node <root>/scripts/own-panes.mjs',
    'herdr agent list',
    'herdr agent read <pane>',
    'herdr --machine <label> agent list',
    'herdr --machine <label> agent read <pane>',
  ]);
});

it('the local list is the shipped script, and a bare local `herdr agent list` is ruled out', () => {
  const step = read('skills/navigator/SKILL.md').split('\n3. ')[1].split('\n4. ')[0];
  assert.match(step, /list panes with `node <root>\/scripts\/own-panes\.mjs` \(`<root>`: this repo's absolute path\), never a bare `herdr agent list`/);
  assert.ok(read('manifest.d/59-navigator-skill.manifest').includes('scripts/own-panes.mjs:scripts/own-panes.mjs'));
});

it('every command on the page passes the command-shape hook', () => {
  const skill = read('skills/navigator/SKILL.md');
  const blocks = [...skill.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap(match => match[1].split('\n'));
  const inline = [...skill.replace(/```bash\n[\s\S]*?```/g, '').matchAll(/`((?:git|herdr|node) [^`]+)`/g)].map(match => match[1]);
  const all = [...blocks.map(line => line.trim()).filter(Boolean), ...inline];
  assert.ok(all.includes('node <root>/scripts/own-panes.mjs') && all.length > 10, 'the page\'s commands are found');
  for (const command of all) {
    // As typed: each <placeholder> filled with a plain word, which the hook would otherwise read as a redirect.
    const typed = command.replace(/<[^<>]+>/g, 'x');
    assert.deepEqual(checkCommand(typed), { ok: true }, command);
  }
});

it('remote machines come only from the overlay\'s lanes and the open calls, and none means no remote command', () => {
  const step = read('skills/navigator/SKILL.md').split('\n3. ')[1].split('\n4. ')[0];
  const sources = step.search(/Remote machines come only from two places: the `machine` of each entry under `lanes` in `<git common dir>\/machine-overlay\.json`, and the `machine` of each open call in `<git common dir>\/calls\.jsonl`/);
  const none = step.search(/With no machine in either place, run no `--machine` command/);
  const remote = step.indexOf('`herdr --machine <label> agent list`');
  assert.ok(sources !== -1, 'the two sources are named as the only ones');
  assert.ok(none > sources && none < remote, 'the stop comes after the sources and before the first remote command');
  assert.match(step, /open call in `[^`]+` \(open: every line with its `id` has a `result` of `null`\)/);
});

it('reads and reports only panes in this project\'s folders, here and on a remote machine', () => {
  const step = read('skills/navigator/SKILL.md').split('\n3. ')[1].split('\n4. ')[0];
  const limit = step.search(/On every machine, this one included, read and report only panes whose folder is this repo or one of its worktrees or clones/);
  assert.ok(limit !== -1 && limit < step.indexOf('`herdr agent read <pane>`'), 'the limit comes before the first pane is read');
});

it('after the helper reports, the navigator reads no pane itself until the order, and still verifies before it acts', () => {
  const skill = read('skills/navigator/SKILL.md');
  assert.match(skill, /Verify a claim yourself before you act on it; a report is no act\./);
  const wait = skill.split('\n5. ')[1].split('\n')[0];
  assert.match(wait, /reading helper\. After its report, read no pane yourself until the order; ask a helper\./);
});

it('onboarding protects the private folder before writing the handoff', () => {
  const step = read('skills/navigator-start/SKILL.md').split('\n8. **')[1];
  assert.match(step, /add `private\/` to `\.gitignore`[\s\S]*write the handoff[^.]*`private\/handoffs\//i);
});

// v1 ticket 321: a harness may refuse a write to the Git common directory. pi's coordinator guard is one.
const writes = async (t, path) => {
  const repo = createScratchRepo(); // no .nakama.conf, so the plans folder is docs/plans
  t.after(repo.cleanup);
  let call;
  coordinateGuard({ on: (event, handler) => { call = handler; } });
  return !(await call({ toolName: 'write', input: { path } }, { cwd: repo.dir }))?.block;
};

it('the wave brief has a second place, in the plan\'s folder, that pi lets the navigator write', async (t) => {
  const start = read('docs/agents/dispatch.md').split('\n### Starting a helmsman\n')[1].split('\n### ')[0];
  const [, first, second] = start.match(/to `(<git common dir>\/[^`]+)`, or, where your harness refuses that folder, to `([^`]+)` in the plan's folder \(leave it uncommitted\), and fill it in\./) ?? [];
  assert.ok(second, 'the page names a second place for the wave brief');
  assert.equal(second, 'docs/plans/<feature>/wave-<id>-helmsman.md');
  assert.equal(await writes(t, first.replace('<git common dir>', '.git').replace('<id>', 'east')), false);
  assert.equal(await writes(t, second.replace('<feature>', 'x').replace('<id>', 'east')), true);
});

it('saved findings have a second place, in the plan\'s folder, that pi lets the navigator write', async (t) => {
  const step = read('skills/navigator/SKILL.md').split('\n3. Review')[1].split('\n4. ')[0];
  assert.match(step, /save the findings, word for word, in `<git common dir>\/briefs\/` \(if refused, in the plan's folder, uncommitted\)\./);
  assert.equal(await writes(t, '.git/briefs/findings.md'), false);
  assert.equal(await writes(t, 'docs/plans/x/findings.md'), true);
});

// The skill is pinned whole and never parsed: any edit to it, visible or hidden, fails until the same edit is made here.
const commands = {
  build: 'node <root>/scripts/dispatch.mjs shipwright <ticket> --worktree <branch> --cwd <folder> --caller navigator --turns 60',
  wait: 'herdr agent wait <agent>',
  read: 'herdr agent read <agent>',
  logBuild: 'node <root>/scripts/dispatch.mjs --log-result <ticket> shipwright "<done line>" --name <agent> --caller navigator --keep-pane',
  review: 'node <root>/scripts/dispatch.mjs swordsman <ticket> --cwd <folder> --caller navigator --turns 40',
  logReview: 'node <root>/scripts/dispatch.mjs --log-result <ticket> swordsman "<done line>" --name <agent> --caller navigator',
  fix: 'herdr agent prompt <agent> "<path to the findings>"',
  reviewAgain: 'node <root>/scripts/dispatch.mjs swordsman <ticket> --cwd <folder> --caller navigator --turns 40 --brief <brief>',
  land: 'node <root>/scripts/land.mjs <branch> --ticket <ticket>',
};
const opening = `---
name: navigator
description: Resume a crew session after onboarding. Check the current state and report. Then act on the captain's standing order; with none, start no crew and wait.
---

# Resume as navigator
**Reading:** give panes, logs and long reports to a helper: a subagent that only reads, writes at most a file you name, and answers in a few lines. Keep for yourself one short lookup or one-file edit, the decisions, the price and the talk with the captain. Verify a claim yourself before you act on it; a report is no act. With no subagents, read it yourself, only what the step needs.

1. Read your card \`docs/agents/roles/navigator.md\` and \`docs/agents/habits.md\`. Apply the habits in force. Then point a helper at steps 2 and 3 of this page and wait. It reports in at most 20 lines: any waiting prompt first, each claim with its evidence, the unknowns, the captain's queue order, the handoff's path, and word for word the captain's goal and any standing order.
2. Read \`docs/agents/handoffs.md\` and the newest \`*-navigator.md\` across \`private/handoffs/\` and \`<git common dir>/handoffs/\`, found as it says. Verify each carried claim, “not checked” ones too, against the branch, commit and ticket \`Status:\` before repeating it. Flag mismatches. With no handoff in either folder, say so and use the queue and open panes.
3. Read queue and blockers per \`docs/agents/issue-tracker.md\`. On every machine, this one included, read and report only panes whose folder is this repo or one of its worktrees or clones. Here, list panes with \`node <root>/scripts/own-panes.mjs\` (\`<root>\`: this repo's absolute path), never a bare \`herdr agent list\`; read relevant ones with \`herdr agent read <pane>\`. Remote machines come only from two places: the \`machine\` of each entry under \`lanes\` in \`<git common dir>/machine-overlay.json\`, and the \`machine\` of each open call in \`<git common dir>/calls.jsonl\` (open: every line with its \`id\` has a \`result\` of \`null\`). With no machine in either place, run no \`--machine\` command. Otherwise, on each, use \`herdr --machine <label> agent list\` and \`herdr --machine <label> agent read <pane>\`. Mark the unverified unknown.
4. Report any waiting prompt first, then the goal in the captain's own words, what is running, what needs the captain and what you recommend next. This and every later report says what moved toward the goal, who is idle and why. Name empty categories. Cite evidence for each status.
5. Do not start any crew, stop panes or land work during this report. The one exception is a reading helper. After its report, read no pane yourself until the order; ask a helper. A result arriving meanwhile goes in the report; act on it only after the order. Before you act on an order, follow "Taking over as navigator" in \`docs/agents/handoffs.md\`.
   - **The newest handoff has a standing order still in force** (a night shift, “take the wheel”): after the report, act on it within its limits without asking again. Publishing, spending money, deleting and every other one-way door still need the captain's yes naming it. So does a wave, after its price: start none of its tickets before that yes.
   - **None, or it has run out or is unclear:** stop and wait for the captain's order.
6. Before each decision, limit or change of layout, search all handoffs, the habits page, \`docs/adr/\` and the ticket comments for an earlier ruling. Follow it, and pass on its reason with it; a push yes covers what the cards' shared rules say, else ask again. Anything of your own that would shrink, stop or delay the captain's order goes to the captain first, with who set it and why. Until they answer, the order stands as given.

`;
const section = `# One ticket, dispatch to land

Only on the captain's order, new or standing. Before any start, follow "Trust prompts". For gaps and quoted headings, search \`docs/agents/dispatch.md\`; never read it whole.

Two or more tickets always go to a helmsman: after the price and the captain's yes (card, rule 2), follow "Starting a helmsman".

Run each line alone from main checkout (kit source: \`<root>/kit/scripts/\`); no \`cd\`, pipe or redirect. \`<ticket>\`: path.

**Sandbox:** when one of these commands fails because the sandbox hides \`.git\` or the Herdr server, run \`git\`, \`herdr\`, \`dispatch\` and \`land\` outside the sandbox from then on, asking as your harness does. Nothing else leaves.

1. The ticket must be on origin's main, with local main matching. If not or unsure, ask the captain. Build in a new folder. \`dispatch\` prints agent name and pane. If refused, follow "A refused build start". A wait ending is no result: read the done line. If none, "No done line".

   \`\`\`bash
   ${commands.build}
   ${commands.wait}
   ${commands.read}
   \`\`\`

2. Log the done line as written. Keep the pane for fixes.

   \`\`\`bash
   ${commands.logBuild}
   \`\`\`

   On \`NEEDS\`, stop: answer or ask the captain. \`docs/agents/roles/README.md\` call sheet says when the sniper tests first.

3. Review in the same folder; wait and read (step 1). On PASS, follow Done bookkeeping before logging (roles README). On FAIL, first have a helper save the findings, word for word, in \`<git common dir>/briefs/\` (if refused, in the plan's folder, uncommitted).

   \`\`\`bash
   ${commands.review}
   ${commands.logReview}
   \`\`\`

4. On FAIL, check "Fix rounds" in that README. At the cap, stop and follow "Out of rounds" there. On a second FAIL, call the doctor before any fix and add the diagnosis to the findings. Then commit a dated fix round line, nothing else, in \`## Comments\` on the branch and prompt the shipwright: it fixes every finding, even a missing ticket line. Wait and read (step 1); log (step 2). Only on the shipwright's \`DONE\`, repeat step 3 with the line below. \`<brief>\` uses both templates in \`docs/agents/roles/briefs/swordsman.md\`.

   \`\`\`bash
   ${commands.fix}
   ${commands.reviewAgain}
   \`\`\`

5. On PASS, land. Then follow Done bookkeeping (roles README). A landed ticket is already pushed to origin: say origin has that commit, and do not ask to push it again. Only later bookkeeping pushes at workflow step 11. Keep the shipwright's pane for the cook. To ask, say “Land this ticket and push to \`origin/<main_branch>\`?”

   \`\`\`bash
   ${commands.land}
   \`\`\`

`;
const ending = `# When the captain ends the session
Follow "Ending a navigator session" in \`docs/agents/handoffs.md\`. \`node <root>/scripts/setup-crew.mjs --start-command\` prints each later session's start line.
`;
const assertPinned = () => assert.equal(read('skills/navigator/SKILL.md'), opening + section + ending);
const wordsOf = command => [...command.matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]);

it('one ticket, dispatch to land, is the pinned text with every step\'s command, in 3,120 bytes, and the file in 6,988', () => {
  assertPinned();
  const size = Buffer.byteLength(section);
  assert.ok(size <= 3120, `the section is ${size} bytes`);
  const whole = Buffer.byteLength(read('skills/navigator/SKILL.md'));
  assert.ok(whole <= 6988, `the file is ${whole} bytes`);
});

it('every flag the one-ticket section shows passes the scripts\' own parsers', () => {
  assertPinned();
  const { build, logBuild, review, reviewAgain, logReview, land } = commands;
  // Only the flags that each script's own parser is given come out of the text. Any hyphen left on the page fails.
  let unchecked = section;
  const argsOf = (script, command) => {
    const args = command.replace(`node <root>/scripts/${script}.mjs`, '');
    unchecked = unchecked.replace(args, args.replace(/ --[a-z-]+/g, ''));
    return wordsOf(args.replace('--name <agent>', '--name builder'));
  };
  for (const command of [build, logBuild, reviewAgain, review, logReview]) {
    assert.deepEqual(validateDispatchArgs(parseDispatchArgs(argsOf('dispatch', command))), [], command);
  }
  // The added unknown flag stops land at its argument check, before it looks at any repo. It must be the only one refused.
  const script = fileURLToPath(new URL('../kit/scripts/land.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, ...argsOf('land', land), '--not-a-flag'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^land: unknown argument\(s\) --not-a-flag\. /);
  assert.ok(!unchecked.includes('-'), 'the page has a hyphen that no parser checked: write the word without one');
});

it('the sandbox rule names the four commands and no harness', () => {
  assertPinned();
  assert.match(section, /when one of these commands fails because the sandbox hides .* run `git`, `herdr`, `dispatch` and `land` outside the sandbox/);
  const adapters = new URL('../kit/adapters/', import.meta.url);
  const folders = readdirSync(adapters, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  assert.ok(folders.length > 1, 'the adapters name the harnesses');
  for (const folder of folders) {
    const { name } = JSON.parse(readFileSync(new URL(`${folder}/adapter.json`, adapters), 'utf8'));
    assert.ok(name, `${folder} has a display name`);
    for (const word of [folder, folder.split('-')[0], name]) assert.doesNotMatch(section, new RegExp(`\\b${word}\\b`, 'i'));
  }
});

it('every finding goes back to the shipwright, and only its DONE starts the next review', () => {
  assertPinned();
  const step = section.split('\n4. ')[1].split('\n5. ')[0];
  assert.match(step, /commit a dated fix round line, nothing else, .* and prompt the shipwright: it fixes every finding, even a missing ticket line\./);
  assert.match(step, /Only on the shipwright's `DONE`, repeat step 3/);
});

// v1 450: each change is matched inside the numbered step where it applies.
const resume = n => read('skills/navigator/SKILL.md').split('\n# One ticket')[0].split(`\n${n}. `)[1]?.split(/\n\d\. /)[0] ?? '';

it('a standing order that still holds is acted on after the report, and the helper brings it word for word', () => {
  assert.match(resume(1), /word for word the captain's goal and any standing order\./);
  assert.match(resume(5), /newest handoff has a standing order still in force\*\*.*: after the report, act on it within its limits without asking again\./);
  const skill = read('skills/navigator/SKILL.md');
  assert.match(skill, /^description: .*report\. Then act on the captain's standing order; with none, start no crew and wait\.$/m);
  assert.match(skill.split('# One ticket')[1], /^[^\n]*\n\nOnly on the captain's order, new or standing\./);
});

it('guard: with no order in force she reports, starts nothing and waits', () => {
  assert.match(resume(5), /Do not start any crew, stop panes or land work during this report\./);
  assert.match(resume(5), /stop and wait for the captain's order\./i);
});

it('an order that has run out or is unclear counts as none', () => {
  assert.match(resume(5), /\*\*None, or it has run out or is unclear:\*\* stop and wait for the captain's order\./);
});

it('under a standing order a one-way door and a wave still need the captain\'s yes, and no ticket of the wave starts before it', () => {
  assert.match(resume(5), /Publishing, spending money, deleting and every other one-way door still need the captain's yes naming it\./);
  assert.match(resume(5), /So does a wave, after its price: start none of its tickets before that yes\./);
  // The card's rule 2 rules out one ticket of the wave as a stopgap while the captain's answer is out.
  assert.match(read('docs/agents/roles/navigator.md'), /nothing after it, not "I'll proceed with ticket 01 meanwhile"/);
  assert.doesNotMatch(resume(5), /ticket alone|meanwhile, /);
});

it('before a decision, a limit or a change of layout she looks for an earlier ruling and passes on its reason', () => {
  assert.match(resume(6), /^Before each decision, limit or change of layout, search all handoffs, the habits page, `docs\/adr\/` and the ticket comments for an earlier ruling\./);
  assert.match(resume(6), /Follow it, and pass on its reason with it;/);
});

it('a limit of her own goes to the captain first, and the order stands until they answer', () => {
  assert.match(resume(6), /Anything of your own that would shrink, stop or delay the captain's order goes to the captain first, with who set it and why\. Until they answer, the order stands as given\./);
});

it('the report names the goal in the captain\'s own words, and every report says what moved and who is idle', () => {
  assert.match(resume(4), /^Report any waiting prompt first, then the goal in the captain's own words,/);
  assert.match(resume(4), /This and every later report says what moved toward the goal, who is idle and why\./);
});

it('step 5 says a landed ticket is already pushed to origin, distinct from the permission question and later bookkeeping', () => {
  const step5 = read('skills/navigator/SKILL.md').split('\n5. On PASS, land.')[1]?.split('\n   ```bash')[0] ?? '';
  const afterLand = step5.split('To ask, say')[0] ?? '';
  assert.match(afterLand, /landed ticket is already pushed to origin/i);
  assert.match(afterLand, /origin has that commit/i);
  assert.match(afterLand, /do not ask to push it again/i);
  assert.match(afterLand, /later bookkeeping pushes at workflow step 11/i);
});

it('guard: step 5 keeps the landing permission question after the post-land note', () => {
  const step5 = read('skills/navigator/SKILL.md').split('\n5. On PASS, land.')[1]?.split('\n   ```bash')[0] ?? '';
  const askAt = step5.indexOf('To ask, say');
  assert.ok(askAt > 0, 'step 5 keeps the permission question');
  assert.ok(step5.slice(askAt).includes('Land this ticket and push to `origin/<main_branch>`?'));
});

it('new and standing orders reach the trust question before a wave or single start (v1 425)', () => {
  const skill = read('skills/navigator/SKILL.md');
  const rule = skill.match(/Only on the captain's order, new or standing\. Before any start, follow "([^"]+)"\./);
  assert.ok(rule && rule.index < skill.indexOf('Two or more tickets') && rule.index < skill.indexOf('dispatch.mjs shipwright'));
  const guide = read('docs/agents/dispatch.md');
  const doc = guide.split('\n## ' + rule[1] + '\n')[1]?.split('\n## ')[0] ?? '';
  assert.match(doc, /Before the first crew start.*navigator.*captain.*question and.*command/);
  assert.match(doc, /May dispatch answer checked folder trust prompts.*Which machines do you approve\?.*entire repository.*main checkout and linked worktrees/);
  assert.match(doc, /Only the captain.*Herdr pane with no agent.*node scripts\/dispatch.mjs --trust-machines <labels>.*only.*approve/);
  assert.match(doc, /empty.*unanswered.*skip.*recorded answer/i);
  assert.match(doc, /silence.*never.*none/i);
});
