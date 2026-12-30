// v1 452: a refusal reaches the agent reason first. Claude Code shows the hook's whole settings command ahead
// of its stderr, unless the hook also prints a deny decision on stdout. Exit 2 stays what refuses the call.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';

const ADAPTER = join(REPO_ROOT, 'kit', 'adapters', 'claude-code');
const HOOK = join(ADAPTER, 'command-shape-hook.mjs');
const bashCall = (command) => JSON.stringify({ tool_name: 'Bash', tool_input: { command } });
const run = (input) => spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8' });
const chainAdvice = 'Run each allowed command in its own call, with no separators.';
const pipeAdvice = 'Run each allowed stage on its own and pass the result to the next.';
const editorAdvice = 'Use the editor to write the text to a file, then pass the file to the command.';
const resetAdvice = 'Use git status and git diff to inspect changes. Ask the operator to confirm and discard them if needed.';

/** The whole of stdout is one deny decision, and its reason is what stderr says. Returns the reason. */
function denyReason(r) {
  assert.equal(r.status, 2, r.stderr);
  const out = JSON.parse(r.stdout);
  const reason = out.hookSpecificOutput.permissionDecisionReason;
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
  assert.equal(r.stderr, `${reason}\n`); // what a harness that reads no decision shows
  return reason;
}

describe('a refusal gives its reason first (v1 452)', () => {
  for (const [command, reasons, advice] of [
    ['echo a && echo b', 'chained commands', [chainAdvice]],
    ['echo a && git commit -F file', 'chained commands, git commit with a message file (use -m)',
      ['Use git commit -m with the commit message.', chainAdvice]],
    ['git reset --hard | wc -l', 'pipe (only one trailing pager is allowed), git reset --hard', [resetAdvice, pipeAdvice]],
    ['cat <<EOF\nx\nEOF\ngit push --force', 'heredoc, chained commands, forced push (--force, -f or a + refspec)',
      [editorAdvice, 'Use a regular push. Ask the operator to handle any necessary history rewrite.', chainAdvice]],
    ['cat <<EOF\ngit reset --hard\nEOF', 'heredoc, chained commands, git reset --hard', [editorAdvice, resetAdvice, chainAdvice]],
    ['timeout --bogus 2 git status', 'timeout with an option this check does not read (leave the option out)',
      ['Leave out the option the guard cannot read.']],
  ]) {
    it(`prints every rule's advice without echoing the command: ${JSON.stringify(command)}`, () => {
      assert.deepEqual(denyReason(run(bashCall(command))).split('\n'), [`Refused: ${reasons}.`, ...advice]);
    });
  }

  const inspectReset = /^Use git status and git diff to inspect changes\. Ask the operator to confirm/;
  const useEditor = /^Use the editor to write the text/;

  for (const [command, firstAction] of [
    ['ls | wc -l', /^Run each allowed stage on its own/],
    ['echo $(date)', /^Run the inner command separately/],
    ['echo $(date | wc)', /^Run the inner command separately/],
    ['(date; pwd)', /^Drop the parentheses/],
    ['git reset --hard', inspectReset],
    ['git reset --hard | head', inspectReset],
    ['git reset --hard | wc -l', inspectReset],
    ['git reset --hard;', inspectReset],
    ['echo a && git reset --hard', inspectReset],
    ['rm -rf build', /^Inspect the target and ask the operator to confirm/],
    ['cat <<EOF\nx\nEOF', useEditor],
    ['echo "$(date)" && cat <<EOF\nx\nEOF', useEditor],
  ]) {
    it(`refused with exit 2, the reason and what to do first: ${JSON.stringify(command)}`, () => {
      const reason = denyReason(run(bashCall(command)));
      assert.match(reason, /^Refused: [^\n]+\.\n/);
      const [, action, ...remaining] = reason.split('\n');
      assert.match(action, firstAction);
      assert.doesNotMatch(reason, /Split this|^\d+\. /m);
      assert.doesNotMatch(remaining.join('\n'), /^Run each stage separately/m);
    });
  }

  it('keeps inline Git advice in the heading without previewing the refused spelling', () => {
    const reason = denyReason(run(bashCall('echo a && git commit -F file')));
    assert.match(reason, /^Refused: chained commands, git commit with a message file \(use -m\)\./);
    assert.doesNotMatch(reason, /Split this|^\d+\. |git commit -F/m);
  });

  it('advises running a single plain command without its separator', () => {
    const reason = denyReason(run(bashCall('echo a;')));
    assert.equal(reason, `Refused: chained commands.\n${chainAdvice}`);
  });

  it('gives the same advice for a plain chain with or without a trailing pager', () => {
    for (const command of ['echo a && echo b', 'echo a && git log | head']) {
      const reason = denyReason(run(bashCall(command)));
      assert.match(reason, /^Refused: chained commands\.\n/);
      assert.deepEqual(reason.split('\n').slice(1), [chainAdvice]);
    }
  });

  // Any output on an allowed call could be read as a decision, and an "allow" would skip a permission prompt.
  for (const [why, input] of [
    ['a plain command', bashCall('npm test')],
    ['a trailing pager', bashCall('git log | head')],
    ['another tool', JSON.stringify({ tool_name: 'Read', tool_input: {} })],
  ]) {
    it(`${why} passes and the hook says nothing`, () => {
      const r = run(input);
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
    });
  }

  it('a call the hook cannot check is refused the same way', () => {
    for (const input of ['not json', JSON.stringify({ tool_name: 'Bash', tool_input: {} })]) {
      assert.match(denyReason(run(input)), /^command-shape hook: cannot check this call \(unreadable input\); refusing\./);
    }
  });

  it('a timed-out stdin is refused the same way', async () => {
    const child = spawn(process.execPath, [HOOK], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const status = await new Promise((done) => child.on('close', done));
    assert.match(denyReason({ status, stdout, stderr }), /stdin not closed/);
  });

  it('stdout that cannot be written still refuses, with the reason on stderr', () => {
    const r = spawnSync('sh', ['-c', '"$0" "$1" 1</dev/null', process.execPath, HOOK], { input: bashCall('echo a && echo b'), encoding: 'utf8' });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /^Refused: chained commands\./);
  });

  it('a large refusal returns a complete deny decision without echoing the input', () => {
    const command = `echo ${'a'.repeat(400_000)}; ${'echo b; '.repeat(60_000)}`;
    const r = spawnSync(process.execPath, [HOOK], { input: bashCall(command), encoding: 'utf8', timeout: 5000 });
    const reason = denyReason(r);
    assert.equal(reason, `Refused: chained commands.\n${chainAdvice}`);
    assert.ok(Buffer.byteLength(r.stdout) < 8192);
  });

  it('a large refusal exits 2 even if its output is not read', async () => {
    const child = spawn(process.execPath, [HOOK], { timeout: 5000 });
    child.stdin.end(bashCall('echo a; '.repeat(60_000)));
    assert.deepEqual(await once(child, 'exit'), [2, null]);
  });

  it('an upgrade replaces a legacy settings command and keeps the project\'s settings', (t) => {
    const scratch = createScratchRepo();
    const older = createScratchRepo({ git: false });
    t.after(scratch.cleanup);
    t.after(older.cleanup);
    for (const part of ['install.sh', 'VERSION', 'package.json', 'bin', 'kit', 'scripts']) cpSync(join(REPO_ROOT, part), join(older.dir, part), { recursive: true });
    const oldAdapter = join(older.dir, 'kit', 'adapters', 'claude-code');
    const templatePath = join(oldAdapter, 'settings.template.json');
    const template = JSON.parse(readFileSync(templatePath, 'utf8'));
    const entry = template.hooks.PreToolUse[0].hooks[0];
    const currentCommand = entry.command;
    const legacyCommand = entry.replaces.pop(); // v1 354, the last command before the current one
    entry.command = legacyCommand;
    writeFileSync(templatePath, JSON.stringify(template));
    // Model the old hook's stderr-only protocol. The command above is the actual legacy command.
    writeFileSync(join(oldAdapter, 'command-shape-hook.mjs'), `
import { readFileSync, writeSync } from 'node:fs';
import { checkCommand, refusalMessage } from './command-shape.mjs';
const call = JSON.parse(readFileSync(0, 'utf8'));
const result = checkCommand(call.tool_input.command);
if (!result.ok) {
  writeSync(2, refusalMessage(result) + '\\n');
  process.exitCode = 2;
}
`);
    const first = runInstaller(scratch.dir, { installerPath: join(older.dir, 'install.sh') });
    assert.equal(first.status, 0, first.stderr);

    const settingsFile = join(scratch.dir, '.claude', 'settings.json');
    const readSettings = () => JSON.parse(readFileSync(settingsFile, 'utf8'));
    const settings = readSettings();
    assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, legacyCommand);
    settings.model = 'mine';
    settings.hooks.PreToolUse.push({ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo mine' }] });
    writeFileSync(settingsFile, JSON.stringify(settings));
    // Through the settings command, as the harness runs it: anything it added to stdout would hide the decision.
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), CLAUDE_PROJECT_DIR: scratch.dir };
    const call = () => spawnSync('sh', ['-c', readSettings().hooks.PreToolUse[0].hooks[0].command],
      { cwd: scratch.dir, env, input: bashCall('echo a && echo b'), encoding: 'utf8' });
    const before = call();
    assert.equal(before.status, 2, before.stderr);
    assert.equal(before.stdout, '');
    assert.match(before.stderr, /^Refused: chained commands\./);

    const upgrade = runInstaller(scratch.dir);
    assert.equal(upgrade.status, 0, upgrade.stderr);
    settings.hooks.PreToolUse[0].hooks[0].command = currentCommand;
    assert.deepEqual(readSettings(), settings);
    assert.match(denyReason(call()), /^Refused: chained commands\./);
  });
});
