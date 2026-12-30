import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// v1 ticket 246: one navigator hands over to the next.
const kit = (f) => readFileSync(join(REPO_ROOT, 'kit/docs/agents', f), 'utf8');
const section = (doc, title) => {
  const body = doc.split(`\n## ${title}\n`)[1];
  assert.ok(body, `has a "${title}" section`);
  return body.split('\n## ')[0];
};
const handoffs = kit('handoffs.md');
const card = kit('roles/navigator.md');
const rule12 = card.split('\n').find((l) => l.startsWith('12. ')) ?? '';

describe('navigator handover pages (v1 246)', () => {
  it('the format asks a navigator for queue order, pane id and machine, and has a Retro bullet', () => {
    const format = section(handoffs, 'Format');
    const state = format.split('\n').find((l) => l.startsWith('- **State:**'));
    assert.match(state, /A navigator adds the captain's queue order, its own pane id \(`HERDR_PANE_ID`, or "none"\) and its machine/);
    assert.match(state, /`docs\/agents\/environments\.md`/);
    assert.match(format, /^- \*\*Retro:\*\* what went wrong and the lesson, one line each, or "none"/m);
  });

  it('a second handoff on one day has a name that still ends in -navigator.md', () => {
    const naming = section(handoffs, 'Naming');
    const second = naming.match(/If today's name is taken, put the time before the topic: `([^`]+)`/);
    assert.ok(second, 'naming rule for a taken name');
    assert.match(second[1], /^\d{4}-\d{2}-\d{2}-\d{4}-navigator\.md$/);
  });

  it('ending a navigator session never pushes main', () => {
    const ending = section(handoffs, 'Ending a navigator session');
    assert.match(ending, /never main/);
    assert.match(ending, /Write the handoff yourself/);
    assert.match(ending, /Leave the helmsman's and the crew's panes open/);
  });

  // v1 ticket 324.
  it('step 2 of ending a navigator session names the exception at the top, in both copies', () => {
    for (const dir of ['kit/docs/agents', 'docs/agents']) {
      const doc = readFileSync(join(REPO_ROOT, dir, 'handoffs.md'), 'utf8');
      assert.match(section(doc, 'Where they live'), /^One exception: .*have the musician write the handoff/m, dir);
      const step = section(doc, 'Ending a navigator session').split('\n').find((l) => l.startsWith('2. ')) ?? '';
      assert.match(step, /where the harness refuses the folder, follow the exception in \[Where they live\]\(#where-they-live\)/, dir);
    }
  });

  it('taking over as navigator never stops a helmsman or crew member', () => {
    const taking = section(handoffs, 'Taking over as navigator');
    assert.match(taking, /helmsman and the crew it left keep running: never stop one/);
    assert.match(taking, /ask the captain to close it, and wait/);
  });

  it('neither page tells a navigator to stop the previous manager', () => {
    for (const text of [handoffs, card]) assert.doesNotMatch(text, /previous manager/i);
  });

  it('rule 12 names both sections', () => {
    assert.match(rule12, /"Taking over as navigator"/);
    assert.match(rule12, /"Ending a navigator session"/);
  });

  // Guard: passes before and after the change.
  it("a helmsman's successor still stops the previous helmsman before it dispatches or lands", () => {
    assert.match(handoffs, /lists panes, finds the previous (manager|helmsman)'s, and stops it before it dispatches or lands anything/);
  });

  it('the call sheet and the navigator card agree on who writes the handoff', () => {
    const sheet = kit('roles/README.md').split('\n').find((l) => l.startsWith('- **The call sheet.**'));
    assert.match(sheet, /musician writes the wiki and, at a wave's end, the handoff/);
    assert.match(sheet, /A navigator or helmsman that ends its own session writes its own handoff/);
    assert.match(card, /^- A handoff at the end of the session/m);
  });

  it('the queue order is written down', () => {
    const order = section(kit('issue-tracker.md'), 'Queue order');
    assert.match(order, /The captain's order comes first; the newest navigator handoff carries it/);
    assert.match(order, /row order of its spec's ticket table/);
    assert.match(order, /ask the captain/);
  });

  it('workflow does not promise a glossary', () => {
    assert.match(kit('workflow.md').split('\n')[2], /Words are defined in `GLOSSARY\.md`, if the repo has one;/);
  });
});
