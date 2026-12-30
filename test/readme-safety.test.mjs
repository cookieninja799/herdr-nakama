import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

const readme = readPlainReadme(REPO_ROOT);
const quickstart = readme.split('## Quickstart')[1].split('\n## ')[0];
const trust = quickstart.indexOf('trust the folder');
assert.ok(trust > 0, 'expected the folder trust step in Quickstart');
const beforeTrust = quickstart.slice(0, trust).replace(/\s+/g, ' ');

test('before folder trust, explain what separate branches and folders protect', () => {
  assert.match(beforeTrust, /Give each builder its own branch and folder/);
  assert.match(beforeTrust, /keeps code changes separate.*?doesn’t limit what a builder can do on your computer/);
  assert.match(beforeTrust, /We recommend a sandbox/);
  assert.match(beforeTrust, /a script that tried to leave the sandbox stopped and asked first\. The git commands the kit allows are an exception/);
  assert.match(beforeTrust, /a `git commit` that does runs your commit hook outside it, along with any tests the hook runs/);
});

const adapters = join(REPO_ROOT, 'kit/adapters');

function sandboxed({ name, toolSets: { build }, buildProfile }) {
  // Claude Code can enable its sandbox through --settings without --sandbox.
  if (name === 'Claude Code' || name === 'pi') {
    assert.deepEqual(build, [], `unrecognized ${name} build arguments, review the sandbox default`);
    return false;
  }
  if (build.includes('{buildProfile}')) {
    return build.includes('-p') && buildProfile.header.includes('extends = ":workspace"');
  }
  const flag = build.indexOf('--sandbox');
  if (flag < 0) return false;
  const mode = build[flag + 1];
  if (mode === '--settings') return JSON.parse(build[flag + 2]).enableTerminalSandbox === true;
  return mode === 'workspace' || mode === 'read-only';
}

test('before folder trust, the sandbox defaults match every shipped build tool set', () => {
  const defaults = { with: [], without: [] };
  for (const dir of readdirSync(adapters)) {
    const adapter = JSON.parse(readFileSync(join(adapters, dir, 'adapter.json'), 'utf8'));
    defaults[sandboxed(adapter) ? 'with' : 'without'].push(adapter.name);
  }
  const groups = {
    with: /requests a sandbox by default for ([\w ,]+)\./,
    without: /For ([\w ,]+) builders it requests no sandbox by default/,
  };
  for (const [group, pattern] of Object.entries(groups)) {
    const list = beforeTrust.match(pattern);
    assert.ok(list, 'missing builders starting ' + group + ' a sandbox');
    assert.deepEqual(list[1].split(/, | and /).sort(), defaults[group].sort());
  }
  assert.match(beforeTrust, /You can enable Claude Code’s sandbox.*pi has no built-in sandbox/);
});

test('before folder trust, explain the Codex exceptions and what the scripts do', () => {
  const warning = beforeTrust.match(/In Codex, trusting the folder lets .*? run outside its sandbox/);
  assert.ok(warning, 'missing Codex trust warning');
  const coordinator = readFileSync(join(adapters, 'codex/coordinate.mjs'), 'utf8');
  const commands = coordinator.match(/for \(const command of \[(.*?)\]\)/);
  assert.ok(commands, 'expected Codex command rules');
  const scripts = [...commands[1].matchAll(/['"]([\w-]+)\.mjs['"]/g)].map(m => m[1]);
  assert.ok(scripts.length, 'expected scripts in the Codex rules');
  const documented = [...warning[0].matchAll(/`([\w-]+)`/g)].map(m => m[1]);
  assert.deepEqual(documented.sort(), scripts.sort());
  assert.match(beforeTrust, /`dispatch` starts crew members/);
  assert.match(beforeTrust, /`land` runs your check command if configured and lands finished work/);
  assert.match(beforeTrust, /That check runs the builder’s code outside the sandbox, so read the change before trusting it/);
});

test('before the install command, say to trust the repo first (v1 249)', () => {
  const warning = quickstart.indexOf("Run the installer only in a repo you trust. `npx` looks at that repo's own packages and npm settings first.");
  assert.ok(warning > 0, 'missing the warning');
  assert.ok(warning < quickstart.indexOf('npx herdr-nakama'), 'the warning comes after the command');
});

test('distinguish local and remote builders and manual navigator starts', () => {
  assert.match(beforeTrust, /local worktree.*--worktree <branch> --cwd <new-folder>.*Codex needs a linked worktree.*pi needs a fresh clone .*--clone/);
  assert.match(beforeTrust, /another machine.*separate checkout/);
  assert.match(beforeTrust, /When `dispatch` starts builders/);
  assert.match(quickstart, /manual Antigravity, Grok Build and pi starts.*role settings/);
});

test('automatic trust depends on the live prompt, folder and role', () => {
  assert.match(beforeTrust, /ten seconds by default.*still visible.*navigator and the helmsman.*recorded.*clone it made in that run/);
  assert.match(beforeTrust, /--trust-machines none.*default answers.*saved trust/);
  assert.match(beforeTrust, /Grok Build.*project hooks.*Claude Code review clone.*branch/);
  assert.ok(quickstart.includes("A harness may save that trust for the whole repository. To widen that to a helmsman, and to later starts in a clone it recorded, run `node scripts/dispatch.mjs --trust-machines local` yourself, in your repo, in a Herdr pane with no agent in it (add other machines by their Herdr labels, comma-separated)."));
});

test('the known limits sit before the credits (v1 249)', () => {
  const limits = readme.split('\n## Known limits\n')[1]?.split('\n## ');
  assert.ok(limits, 'missing Known limits');
  assert.match(limits[1], /^Credits\n/);
  const lines = limits[0].trim().split('\n').slice(-4);
  const expected = [
    [/Grok Build/, /shipwright, sniper and swordsman have run on real panes/, /musician is not tested/],
    [/^- Do not rewrite main while `land` runs\. A rewrite between the last fetch and the push can bring removed commits back\.$/],
    [/Stay on `main`/, /deletes a branch named `land\/<branch>`/],
    [/CRLF/, /`scripts\/hooks\/\.gitattributes`/, /`\/pre-commit text eol=lf`/],
  ];
  assert.equal(lines.length, expected.length);
  expected.forEach((patterns, i) => patterns.forEach((pattern) => assert.match(lines[i], pattern)));
});

test('name the first-run prompts as Claude Code examples and say which harnesses the installer covers (v1 376)', () => {
  const step = quickstart.split('\n').find((line) => line.includes('open each staffed harness once by hand'));
  assert.ok(step, 'missing the first-run step');
  assert.match(quickstart, /Requirements:.*Bash on PATH/);
  assert.match(step, /After the installer names your crew/);
  assert.match(step, /Claude Code, for example, may show a theme picker, a sign-in and “Trust this folder\?”/);
  const listed = step.match(/first-run tips only for staffed harnesses\. It has tips for ([^.]+)\./);
  assert.ok(listed, 'missing what the installer prints');
  const withLines = readdirSync(adapters)
    .map((dir) => JSON.parse(readFileSync(join(adapters, dir, 'adapter.json'), 'utf8')))
    .filter((adapter) => adapter.firstRun?.length)
    .map((adapter) => adapter.name);
  assert.deepEqual(listed[1].split(/, | and /).sort(), withLines.sort());
});

test('First steps commits the install before any worktree is cut (v1 376)', () => {
  const steps = readme.split('\n## First steps\n')[1].split('\n## ')[0];
  const commit = steps.indexOf('**Commit the install.**');
  assert.ok(commit > steps.indexOf('**Set the check command.**'), 'commit after the check command is set');
  assert.ok(commit < steps.indexOf('**Order the queue.**'), 'commit before the first ticket');
  assert.match(steps, /before any worktree is cut.*A worktree cut earlier starts without the kit/);
});

test('before the first session, say which permission mode the kit sets and that Claude Code boxes will appear (v1 434)', () => {
  const session = quickstart.indexOf('2. Start your harness');
  assert.ok(session > 0, 'missing the first session step');
  const before = quickstart.slice(0, session);
  assert.match(before, /The kit sets no permission mode for Claude Code; which one you use is your choice\./);
  assert.match(before, /In manual mode, expect a permission box before the kit’s `node scripts\/…` and git commands, and before it saves a file\./);
  const { firstRun = [] } = JSON.parse(readFileSync(join(adapters, 'claude-code/adapter.json'), 'utf8'));
  assert.deepEqual(firstRun, ["Claude Code may ask before the kit's node scripts and git commands, and before it saves a file. The kit sets no permission mode; in manual mode, expect these boxes."]);
});

test('explain pi clone trust before the first manual start', () => {
  assert.match(beforeTrust, /pi loads the repo’s own extensions and settings without asking/);
  assert.match(beforeTrust, /Everywhere else, you answer any pi trust dialog/);
  assert.match(beforeTrust, /\x60\/reload\x60 can save trust for the clone’s own folder in \x60~\/.pi\/agent\/trust.json\x60/);
  assert.match(beforeTrust, /context files.*first .*sessionDir.*lookup/);
  const pi = JSON.parse(readFileSync(join(adapters, 'pi/adapter.json'), 'utf8'));
  for (const text of [beforeTrust, pi.firstRun.join(' '), readFileSync(join(adapters, 'pi/README.md'), 'utf8')]) {
    assert.match(text, /install missing packages.*\.pi\/settings\.json/);
    assert.match(text, /start enabled MCP servers.*\.pi\/mcp\.json/);
  }
  assert.match(pi.firstRun.join(' '), /clone.*pi loads the repo’s own extensions and settings without asking.*you answer/i);
});

test('landing can skip the check and leave the shared checkout behind', () => {
  assert.match(readme, /`land` runs the check command if configured, even if the commit hook is off/);
  assert.match(readme, /fast-forwards local main.*rebases.*temporary worktree.*without a check.*fast-forward.*push succeeds.*shared checkout/);
});

test('trial claims include the help needed and the five Antigravity outcomes', () => {
  assert.match(readme, /Claude Code in auto mode.*setup answers and go-aheads.*one small ticket/);
  assert.doesNotMatch(readme, /tested the most|without help, beyond trusting/);
  const trials = readme.split('| Role | Shown with Antigravity |')[1].split('## Known limits')[0];
  for (const [role, result] of Object.entries({
    helmsman: /command prompt/, doctor: /planted bug/, archaeologist: /permissions blocked/,
    cook: /could not commit/, musician: /read prompt/,
  })) assert.match(trials.split(`| ${role} |`)[1].split('\n')[0], result);
});
