import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { readRootWorkflow, toRootWorkflow } from './helpers/workflow-mirror.mjs';

// push-back 01: the push-back rule lives once, in the roles README.
const read = (...p) => readFileSync(join(REPO_ROOT, ...p), 'utf8');
const rolesDir = join(REPO_ROOT, 'kit/docs/agents/roles');
const readme = read('kit/docs/agents/roles/README.md');
const calls = readme.split(/^## Calls$/m)[1].split(/^## /m)[0];
const bullets = calls.split('\n').filter((l) => l.startsWith('- '));
const rule = bullets.find((l) => l.startsWith('- **Push back.**'));

describe('push-back rule in docs (push-back 01)', () => {
  it('roles README has one Push back bullet under Calls', () => {
    assert.ok(rule, 'Push back bullet under Calls');
    assert.equal(bullets.filter((l) => l.startsWith('- **Push back.**')).length, 1);
  });

  it('the rule carries triggers, both ways, caller choices, fix-round note, navigator channels and a Why', () => {
    assert.match(rule, /navigator included/);
    assert.match(rule, /unclear/);
    assert.match(rule, /not possible/);
    assert.match(rule, /bad plan/);
    assert.match(rule, /follows the order as written/);
    assert.match(rule, /`NEEDS`/);
    assert.match(rule, /suggested fix/);
    assert.match(rule, /quietly doing something else/i);
    assert.match(rule, /no "do it and flag it"/);
    assert.match(rule, /re-dispatch/);
    assert.match(rule, /does the work itself/);
    assert.match(rule, /passes the `NEEDS` up/);
    assert.match(rule, /never resends the same brief unchanged/);
    assert.match(rule, /does not use up a fix round/);
    assert.match(rule, /in chat/);
    assert.match(rule, /`Open question \(captain\):`/);
    assert.match(rule, /Why:/);
  });

  // push-back 03 replaced the old "A call is optional" bullet (this assertion held it unchanged until then).
  it('the old "A call is optional" bullet is replaced by the call-sheet root line (push-back 03)', () => {
    assert.ok(!bullets.some((l) => l.startsWith('- **A call is optional.**')));
  });

  it('names no harness or model', () => {
    assert.doesNotMatch(rule, /claude|codex|cursor|gemini|grok|opus|sonnet|haiku|gpt|qwen|agy/i);
  });

  it('glossary Nakama entry has the sentence and the Avoid line is unchanged', () => {
    const g = read('GLOSSARY.md');
    const entry = g.split('**Nakama**:')[1].split('\n\n')[0];
    assert.match(entry, /pushes back on an unclear, impossible or bad order/);
    assert.match(entry, /yes man, not nakama/);
    assert.match(entry, /_Avoid_: crewmate, worker, mate, subagent \(a subagent is one harness feature a nakama may use\)/);
  });

  it('workflow points at the README rule without restating it; the mirror matches', () => {
    const w = read('kit/docs/agents/workflow.md');
    assert.equal(readRootWorkflow(), toRootWorkflow(w));
    const call = w.split('\n').find((l) => l.startsWith('- **Call.**'));
    assert.match(call, /roles\/README\.md#calls|push back/i);
    assert.match(call, /\(roles\/README\.md#calls\)/);
    assert.doesNotMatch(call, /yes man|do it and flag it|suggested fix|quietly/i);
  });

  it('no role card or brief template restates the rule', () => {
    const files = [];
    for (const f of readdirSync(rolesDir)) if (f.endsWith('.md') && f !== 'README.md') files.push(join(rolesDir, f));
    for (const f of readdirSync(join(rolesDir, 'briefs'))) files.push(join(rolesDir, 'briefs', f));
    for (const f of files) {
      const t = readFileSync(f, 'utf8');
      assert.doesNotMatch(t, /do it and flag it|\*\*Push back\.\*\*|yes man/i, f);
    }
  });
});

// push-back 03: the call sheet lives once, under Calls in the roles README.
const only = (re) => {
  const hits = bullets.filter((l) => re.test(l));
  assert.equal(hits.length, 1, `exactly one bullet matching ${re}`);
  return hits[0];
};

describe('call sheet in docs (push-back 03)', () => {
  it('root line: optional except at the call-sheet steps, dated reason, old default sentence gone', () => {
    const root = only(/^- \*\*A call is optional, except at the call-sheet steps, where it is the default\.\*\*/);
    assert.match(root, /default/);
    assert.match(root, /dated one-line reason/);
    assert.match(root, /Why:/);
    assert.doesNotMatch(readme, /The default is to do the work yourself/);
  });

  it('states the four steps once', () => {
    const b = only(/^- \*\*The call sheet\.\*\*/);
    assert.match(b, /risky ticket/i);
    assert.match(b, /sniper scouts/);
    assert.match(b, /After build/);
    assert.match(b, /sniper tests the running behaviour/);
    assert.match(b, /FAIL that isn't obvious/);
    assert.match(b, /flake/);
    assert.match(b, /doctor diagnoses/);
    assert.match(b, /Land and drop anchor/);
    assert.match(b, /cook cleans up stray panes and worktrees/);
    assert.match(b, /musician writes the wiki and, at a wave's end, the handoff/);
    assert.match(b, /Why:/);
  });

  it('states what makes a ticket risky and the scout note', () => {
    const b = only(/^- \*\*A risky ticket\*\* touches/);
    for (const w of ['guardrail', '`land`', '`dispatch`', 'adapter', 'one-way door', 'one-line reason', 'dated risk note', '## Comments', 'before the shipwright starts']) {
      assert.ok(b.includes(w), w);
    }
    assert.match(b, /Why:/);
  });

  it("states when the doctor is called", () => {
    const b = only(/^- \*\*The doctor's call\.\*\*/);
    assert.match(b, /same head/);
    assert.match(b, /name the cause of a FAIL in one line/);
    assert.match(b, /before its fix round/);
    assert.match(b, /shipwright or the runner makes the call/);
    assert.match(b, /does not use up a fix round/);
    assert.match(b, /Why:/);
  });

  it("states the cook's narrow cleanup", () => {
    const b = only(/^- \*\*The cook's cleanup is narrow\.\*\*/);
    assert.match(b, /call is closed in the log/);
    assert.match(b, /branch has landed/);
    assert.match(b, /lists anything else/);
    assert.match(b, /panes off the log/);
    assert.match(b, /open calls/);
    assert.match(b, /leaves it alone/);
    assert.match(b, /Why:/);
  });

  it('states the skip line outside a ticket and the logging rule', () => {
    const skip = only(/^- \*\*Skips outside a ticket\.\*\*/);
    assert.match(skip, /drop-anchor or wave-end/);
    assert.match(skip, /dated line in the handoff/);
    assert.match(skip, /Why:/);
    const log = only(/^- \*\*A call-sheet call is always logged/);
    assert.match(log, /subagent call/);
    assert.match(log, /`dispatch --log-result`/);
    assert.match(log, /milestones only/);
    assert.match(log, /never per event/);
    assert.match(log, /Why:/);
  });

  it('workflow Calls bullet points at the call sheet without restating it; the mirror matches', () => {
    const w = read('kit/docs/agents/workflow.md');
    assert.equal(readRootWorkflow(), toRootWorkflow(w));
    const call = w.split('\n').find((l) => l.startsWith('- **Call.**'));
    assert.match(call, /call sheet/i);
    assert.match(call, /\(roles\/README\.md#calls\)/);
    assert.doesNotMatch(call, /scouts|diagnoses|cleans up|dated risk note|log-result|flake/i);
  });

  it('no role card or brief restates the sheet', () => {
    const files = [];
    for (const f of readdirSync(rolesDir)) if (f.endsWith('.md') && f !== 'README.md') files.push(join(rolesDir, f));
    for (const f of readdirSync(join(rolesDir, 'briefs'))) files.push(join(rolesDir, 'briefs', f));
    for (const f of files) {
      assert.doesNotMatch(readFileSync(f, 'utf8'), /call sheet|call-sheet|scouts it first|cleanup is narrow/i, f);
    }
  });

  it('the sheet and its workflow pointer name no persona, character, harness or model', () => {
    const sheet = bullets.filter((l) => /^- \*\*(A call is optional, except|The call sheet|A risky ticket|The doctor's call|The cook's cleanup|Skips outside|A call-sheet call)/.test(l)).join('\n');
    const call = read('kit/docs/agents/workflow.md').split('\n').find((l) => l.startsWith('- **Call.**'));
    const banned = /\b(claude|codex|cursor|gemini|grok|opus|sonnet|haiku|gpt|qwen|agy|franky|usopp|nami|zoro|sanji|robin|chopper|luffy|brook|jinbe|one piece|captain)\b/i;
    assert.doesNotMatch(sheet, banned);
    assert.doesNotMatch(call, banned);
  });

  it('push-back rule from 01 is untouched', () => {
    assert.ok(rule.endsWith('Why: an order followed in silence hides the mistake until it costs more to fix.'));
    assert.ok(rule.startsWith('- **Push back.** Every role, the navigator included, either follows the order as written'));
  });
});
