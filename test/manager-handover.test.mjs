import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// v1 ticket 34: managers hand over before their context goes stale.
const kit = (f) => readFileSync(join(REPO_ROOT, 'kit/docs/agents', f), 'utf8');
const cards = ['roles/navigator.md', 'roles/helmsman.md'];
const ruleLine = (card) => {
  const line = card.split('\n').find((l) => /^\d+\. \*\*Hand over/.test(l));
  assert.ok(line, 'card has a "Hand over" rule');
  return line;
};

describe('manager handover (v1 34)', () => {
  for (const f of cards) {
    it(`${f} has the handover rule (180k for the helmsman), the order, a Why, and the takeover steps`, () => {
      const rule = ruleLine(kit(f));
      // crew-habits 03: only the helmsman hands over for size.
      if (f === 'roles/helmsman.md') assert.match(rule, /180k tokens/);
      assert.match(rule, /push, then retro, then handoff/);
      assert.match(rule, /Why:/);
      assert.match(rule, /no background agent/);
      assert.match(rule, /verif\w+ each carried item against the repo/);
      // v1 246: a navigator follows the takeover section; only a helmsman stops its predecessor.
      if (f === 'roles/helmsman.md') {
        assert.match(rule, /lists panes/);
        assert.match(rule, /stops the previous manager/);
      } else {
        assert.match(rule, /follows "Taking over as navigator" there before it dispatches or lands anything/);
      }
    });

    it(`${f} points to the handoffs doc for where to write and how to find the newest`, () => {
      const rule = ruleLine(kit(f));
      assert.match(rule, /\[handoffs\.md\]\(\.\.\/handoffs\.md\) says where to write it and how to find the newest one on takeover/);
      assert.doesNotMatch(rule, /either folder|both folders|private\/handoffs|git common dir/i);
    });

    it(`${f} names no harness or model in the rule`, () => {
      assert.doesNotMatch(ruleLine(kit(f)), /claude|codex|cursor|gemini|grok|opus|sonnet|haiku|gpt|qwen|agy/i);
    });
  }

  it('the kit handoffs doc states the trigger and the order', () => {
    const d = kit('handoffs.md');
    assert.match(d, /about 180k tokens/);
    assert.match(d, /push, then retro, then handoff/);
    assert.doesNotMatch(d, /getting long/);
  });

  it('only a manager in the coordinate sandbox writes to the Git directory, and readers look in both', () => {
    const d = kit('handoffs.md');
    const where = d.split('\n## Where they live\n')[1].split('\n## ')[0];
    assert.match(where, /by default `private\/handoffs\/`/);
    assert.match(where, /navigator or helmsman[^.]*`coordinate` sandbox[^.]*cannot write[^.]*`<git common dir>\/handoffs\/`/);
    assert.match(where, /every other session keeps `private\/handoffs\/`/i);
    assert.doesNotMatch(where, /when your sandbox cannot/i);
    assert.match(where, /git -C <repo root> rev-parse --git-common-dir/);
    assert.match(where, /do not widen the sandbox/i);
    const naming = d.split('\n## Naming\n')[1].split('\n## ')[0];
    assert.match(naming, /looks in both folders and reads the newest/i);
  });

  it('only the helmsman checks the mark', () => {
    const d = kit('handoffs.md');
    assert.match(d, /helmsman runs .*scripts\/context-size\.mjs/);
    assert.match(d, /navigator skips this check and stays on through compaction/);
  });

  it('the handoff format names state and source per ticket, and the per-machine read route', () => {
    const d = kit('handoffs.md');
    assert.match(d, /For every ticket in flight: the state you read and where you read it from/);
    assert.match(d, /`DONE` line, a commit sha, or "not checked"/);
    assert.match(d, /herdr --machine <label> agent list/);
    assert.match(d, /herdr --machine <label> agent read <pane>/);
  });

  it('the handoffs doc says verify first, then a navigator takes over and a helmsman successor stops the old pane', () => {
    const d = kit('handoffs.md');
    assert.match(d, /verifies each carried item against the repo \(branch, sha, ticket `Status:`\) before repeating it/);
    assert.match(d, /"not checked" item is checked before use/);
    assert.match(d, /A new navigator then follows \[Taking over as navigator\]\(#taking-over-as-navigator\)/);
    assert.match(d, /lists panes, finds the previous helmsman's, and stops it before it dispatches or lands anything/);
  });

  it('the handoff doc names no harness or model', () => {
    const d = kit('handoffs.md');
    assert.doesNotMatch(d, /claude|codex|cursor|gemini|grok|opus|sonnet|haiku|qwen/i);
  });

  it("the repo's own handoffs doc matches the kit copy", () => {
    assert.equal(
      readFileSync(join(REPO_ROOT, 'docs/agents/handoffs.md'), 'utf8'),
      kit('handoffs.md'),
    );
  });
});
