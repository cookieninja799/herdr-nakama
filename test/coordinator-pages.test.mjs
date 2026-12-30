import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, createScratchRepo } from './helpers/scratch-repo.mjs';
import { toRootWorkflow } from './helpers/workflow-mirror.mjs';

// v1 ticket 251: a coordinator that follows its pages gets steps that work on its harness.
const read = (f) => readFileSync(join(REPO_ROOT, f), 'utf8');
const PAGES = {
  helmsman: read('kit/docs/agents/roles/helmsman.md'),
  navigator: read('kit/docs/agents/roles/navigator.md'),
  wave: read('kit/templates/wave-brief.md'),
  handoffs: read('kit/docs/agents/handoffs.md'),
  workflow: read('kit/docs/agents/workflow.md'),
  start: read('kit/skills/navigator-start/SKILL.md'),
};
const lineWith = (page, start) => {
  const hits = PAGES[page].split('\n').filter((l) => l.startsWith(start));
  assert.equal(hits.length, 1, `${page}: one line that starts with "${start}"`);
  return hits[0];
};

// The strictest coordinator guard the kit ships, asked the way its harness asks it.
async function piGuard(t) {
  const repo = createScratchRepo(); // no .nakama.conf, so the plans folder is docs/plans
  t.after(repo.cleanup);
  let call;
  const guard = await import(pathToFileURL(join(REPO_ROOT, 'kit/adapters/pi/coordinate-guard.ts')).href);
  guard.default({ on: (event, handler) => { if (event === 'tool_call') call = handler; } });
  const allows = async (toolName, input) => !(await call({ toolName, input }, { cwd: repo.dir }))?.block;
  return { runs: (command) => allows('bash', { command }), writes: (path) => allows('write', { path }) };
}
const filled = (text) => text.replace(/<[^<>]+>/g, 'x');

describe('starting a builder', () => {
  for (const [page, start] of [
    ['workflow', '5. **Dispatch.**'], ['wave', '1. **Staffing.**'], ['helmsman', '13. '], ['navigator', '16. '],
  ]) {
    it(`${page}: names a new worktree and folder, and the same folder for later calls`, () => {
      const line = lineWith(page, start);
      assert.match(line, /`--worktree <branch> --cwd <new-folder>`/);
      assert.match(line, /later calls on the ticket the same `--cwd`,? without `--worktree`/);
    });
  }

  it('says what a harness that needs a clone takes', () => {
    for (const [page, start] of [['workflow', '5. '], ['wave', '1. **Staffing.**'], ['helmsman', '13. ']]) {
      assert.match(lineWith(page, start), /A harness that needs a clone takes `--clone`\./, page);
    }
  });
});

describe('what a coordinator may run and write', () => {
  // A command the guard refuses needs a line here: the words that say who runs it instead.
  const RUN_BY_ANOTHER = [
    [/^node scripts\/check-freshness\.mjs /, 'wave', /Where the harness refuses this script, the writer of the brief runs it\./],
    [/^mkdir( |$)/, 'wave', /Where the harness refuses `mkdir`, the writer of the brief creates the folder before the wave starts/],
    [/^herdr pane read .* > /, 'wave', /The cook saves by hand/],
  ];
  // handoffs.md says what to do when the size is unavailable.
  const EXEMPT = /^node (kit\/)?scripts\/context-size\.mjs/;

  it('the guard accepts each command on the pages, or the page says who runs it', async (t) => {
    const { runs } = await piGuard(t);
    const unused = new Set(RUN_BY_ANOTHER);
    let accepted = 0;
    for (const page of ['helmsman', 'handoffs', 'wave']) {
      for (const [, span] of PAGES[page].matchAll(/`([^`\n]+)`/g)) {
        if (!/^(node|git|herdr|mkdir|dispatch|land)( |$)/.test(span) || EXEMPT.test(span)) continue;
        // The pages use dispatch and land as short names, as dispatch.md says.
        const command = filled(span.replace(/^(dispatch|land)(?= |$)/, 'node scripts/$1.mjs'));
        if (await runs(command)) { accepted += 1; continue; }
        const other = RUN_BY_ANOTHER.find(([re, on]) => on === page && re.test(command));
        assert.ok(other, `${page}: the guard refuses \`${span}\` and the page names nobody else to run it`);
        assert.match(PAGES[page], other[2], span);
        unused.delete(other);
      }
    }
    assert.ok(accepted > 5, `only ${accepted} commands read from the pages`);
    assert.deepEqual([...unused], [], 'a line that no command needs');
  });

  it('the status file and the briefs have a place the guard lets a coordinator write', async (t) => {
    const { writes } = await piGuard(t);
    const note = lineWith('wave', '- `<STATUS-FILE-PATH>`');
    assert.match(note, /Where the harness refuses writes outside the plans folder, it must be under `docs\/plans\/<feature>\/`, and so must the briefs you write\. Leave them uncommitted\./);
    const folder = filled(note.match(/must be under `([^`]+)`/)[1]);
    assert.equal(await writes(`${folder}wave-w1-status.md`), true);

    const [, usual, other] = PAGES.wave.match(/Copy it to `([^`]+)`, or, where your harness refuses that folder, to `([^`]+)`/) ?? [];
    assert.ok(other, 'the wave brief names a second place for itself');
    assert.equal(await writes(filled(usual)), false, 'the usual place is refused, so the second is needed');
    assert.equal(await writes(filled(other)), true, other);

    assert.match(lineWith('wave', '5. **Status file:'), /Where your harness refuses writes outside the plans folder, keep the briefs you write in `docs\/plans\/<feature>\/` too, uncommitted\./);
  });

  it('a handoff the guard refuses is written by the musician or goes in the report', async (t) => {
    const { writes } = await piGuard(t);
    for (const folder of ['private/handoffs', '.git/handoffs']) assert.equal(await writes(`${folder}/2026-12-23-navigator.md`), false, folder);
    const where = PAGES.handoffs.split('\n## Where they live\n')[1].split('\n## ')[0];
    assert.match(where, /Do not widen the sandbox for a handoff\. Where the harness refuses that folder too, have the musician write the handoff from text the manager dictates, or put its text in the report\./);
    assert.doesNotMatch(where, /can write to the Git directory/);
  });
});

describe('the wave brief', () => {
  it('a wave without a wiki puts its entry in the handoff', () => {
    assert.match(lineWith('wave', '- `<WIKI-FILE>`'), /If the captain has set no wiki, delete this and put the entry in the handoff\./);
    assert.match(lineWith('wave', '2. **The musician.**'), /no wiki[^.]*in the handoff/);
  });
  it('snipers write their artifacts where their brief says', () => {
    assert.match(lineWith('wave', '2. **Real panes.**'), /Snipers write only their artifacts, in the folder the brief names\./);
    assert.doesNotMatch(PAGES.wave, /temp dir/);
  });
});

describe('the cards', () => {
  it('both point into dispatch.md without sending the reader through all of it', () => {
    for (const page of ['navigator', 'helmsman']) {
      assert.match(lineWith(page, 'Follow [the guarded start line]'), /Search `dispatch\.md` for that heading; do not read it whole\./, page);
    }
  });
  it('the navigator runs a wave only when no helmsman can start and the captain says yes', () => {
    assert.match(lineWith('navigator', '1. '), /never run a wave yourself, unless no helmsman row can start \(`dispatch --check helmsman`\) and the captain says yes\./);
  });
  it('a subagent that only reads is no call, and every rung that staffs may use one', () => {
    assert.match(lineWith('navigator', '4. '), /A subagent that only reads for you is not a call and needs no role\./);
    const rungs = PAGES.navigator.split('\n## Rungs\n')[1];
    assert.match(rungs, /a reading helper the navigator waits for is allowed on every rung that staffs/i);
  });
});

describe('the handoff page', () => {
  it('names the option for a model with a smaller window', () => {
    assert.match(PAGES.handoffs, /If the model's window is not well above 180k, choose a lower mark and pass it: `node scripts\/context-size\.mjs --mark 90000`\./);
  });
});

describe('the first session', () => {
  it('step 6 lets a harness use the absolute path, before the command', () => {
    const step = lineWith('start', '6. **Offer the survey.**');
    const note = step.indexOf("If your harness's rules accept only the absolute path, use that.");
    assert.ok(note !== -1 && note < step.indexOf('`node scripts/dispatch.mjs'));
  });
  it('both pages say what the installer does', () => {
    for (const page of ['workflow', 'start']) {
      assert.match(PAGES[page], /The installer sets up the files and the commit hook/, page);
      assert.doesNotMatch(PAGES[page], /only copies files/, page);
    }
  });
  it("Done when does not ask for the kit's own test command", () => {
    assert.doesNotMatch(PAGES.start, /npm test/);
  });
});

it('the claim rule gives the command', () => {
  assert.match(lineWith('workflow', '- **Claim on a change of state'), /`node scripts\/crew-status\.mjs <state>`/);
});

// Guard: passes before and after the change.
it('the repo copies match the kit copies', () => {
  assert.equal(read('docs/agents/handoffs.md'), PAGES.handoffs);
  assert.equal(read('docs/agents/workflow.md'), toRootWorkflow(PAGES.workflow));
});
