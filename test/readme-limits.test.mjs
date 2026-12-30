import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkCommand } from '../kit/adapters/claude-code/command-shape.mjs';
import { BLOCKED_MS } from '../kit/scripts/relay-result.mjs';
import { toolSetFor } from '../kit/scripts/staffing.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

const readme = readPlainReadme(REPO_ROOT);
const section = (title) => {
  const parts = readme.split(`\n## ${title}\n`);
  assert.equal(parts.length, 2, `expected one "${title}" heading`);
  return parts[1].split('\n## ')[0];
};
// Every nonblank line, so an extra paragraph counts as much as an extra bullet.
const limits = () => section('Known limits').split('\n').filter((line) => line.trim());
const read = (path) => readFileSync(join(REPO_ROOT, path), 'utf8');

// Most users first. Each entry is found by words only its own bullet has.
const COMMON = [
  [/rough guess at the work, not an amount of money or a share of your allowance/, /whose allowance/, /two or more tickets/],
  [/doesn’t show how many tokens .* or what it cost/, /a Claude Code or Codex call/],
  [/command guard refuses chained commands/, /Claude Code/, /try again/],
  [/helmsman is only waiting for builders/, /20 minutes/, /look at the panes/],
  [/doesn’t install a browser/, /sniper/, /needs one it can use/, /Playwright/,
    /testers on Codex and on Antigravity stopped by their sandboxes/, /blocked the browser or the local page/,
    /One Antigravity run worked after it asked to run its test script outside the sandbox/,
    /the navigator read the script and approved it once with my yes/],
  [/two projects at once on one computer/, /can slow down if they compete for processor time or memory/, /same AI accounts, they share those allowances/],
  [/cook on Codex blocked by its sandbox from listing Herdr panes/, /couldn’t clean up/, /Give that job to another harness/],
  [/Codex may stop at “Hooks need review” in a new folder/, /The kit leaves that prompt to you/,
    /Read the hooks before you trust them/, /a trusted hook runs outside the sandbox/],
  [/When a session ends, the helmsman and builders can stay open/, /Ask the navigator which ones are left/],
  [/Setting up a second computer and changing who does which job later still take some work by hand/],
];
// The four earlier technical limits, with every fact they held.
const TECHNICAL = [
  [/With Grok Build, the shipwright, sniper and swordsman have run on real panes on this kit's own repo \(2026-12-18 and 12-19\)\./,
    /The musician is not tested\./, /`--trust-machines` with machine names\) from an agent's own Herdr pane/,
    /checked in Claude Code, Codex, Antigravity and pi, not in Grok Build/, /types into a plain pane through Herdr, or writes the saved file itself/],
  [/Do not rewrite main while `land` runs\./, /between the last fetch and the push can bring removed commits back/],
  [/Stay on `main` in the main checkout while `land` runs/, /may switch the checkout back/, /deletes a branch named `land\/<branch>`, yours included/],
  [/`eol=crlf` rule in the Git directory's `info\/attributes`/, /`scripts\/hooks\/\.gitattributes` \(`\/pre-commit text eol=lf`\)/,
    /CRLF line ends, and commits fail/, /Take the rule out and run the installer again/],
];

test('"What it can\'t promise" links to "Known limits"', () => {
  assert.match(section('What it can\'t promise'), /\[[^\]]*known limits[^\]]*\]\(#known-limits\)/i);
  section('Known limits');
});

test('known limits put the common ones first and keep the four technical ones whole', () => {
  const bullets = limits();
  const wanted = [...COMMON, ...TECHNICAL];
  assert.equal(bullets.length, wanted.length, 'a limit was added or dropped');
  wanted.forEach((facts, i) => {
    assert.match(bullets[i], /^- /);
    facts.forEach((fact) => assert.match(bullets[i], fact));
  });
});

test('known limits leave out what does not hold or was not asked for', () => {
  const text = limits().join('\n');
  // Ticket 478 landed: the brief no longer travels beside the work folder.
  assert.doesNotMatch(text, /brief\.md/);
  assert.doesNotMatch(read('kit/scripts/dispatch-core.mjs'), /brief\.md/);
  assert.doesNotMatch(text, /\bdash\b/i);
  assert.doesNotMatch(text, /any other harness|project already has|expect both|likely/i);
});

// The lines above that rest on one fact in the kit: each breaks when that fact changes.
test('the Claude Code and Codex adapters report no tokens or cost of a call', () => {
  for (const name of ['claude-code', 'codex']) {
    const adapter = JSON.parse(read(`kit/adapters/${name}/adapter.json`));
    assert.equal(adapter.usage?.command, undefined, `${name} now reports usage: fix the README line`);
  }
});

test('a Codex sniper starts in a sandbox', () => {
  const adapter = JSON.parse(read('kit/adapters/codex/adapter.json'));
  assert.equal(toolSetFor('sniper', { harness: 'codex' }), 'build');
  assert.ok(adapter.toolSets.build.includes('{buildProfile}'));
  assert.ok(adapter.buildProfile.header.includes('extends = ":workspace"'));
});

test('the command guard refuses a chain', () => {
  assert.equal(checkCommand('a && b').ok, false);
});

test('a price is asked before a wave, and a blocked notice takes 20 minutes', () => {
  assert.match(read('kit/docs/agents/roles/navigator.md'), /Before a wave, .*the price.*whose allowance it uses/);
  assert.equal(BLOCKED_MS, 20 * 60 * 1000);
});
