import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { validateAdapter } from '../scripts/adapter.mjs';
import { adapterFieldProblems, adapterWarnings, rowAdapterProblems } from '../kit/scripts/check-adapters.mjs';
import { checkStaffing } from '../kit/scripts/staffing.mjs';
import { buildStartCommand, checkRow, sessionSettings } from '../kit/scripts/dispatch-core.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DIR = join(KIT, 'adapters', 'agy');
const MANIFEST = join(KIT, 'manifest.d', '50-adapter-agy.manifest');

const readAdapter = () => JSON.parse(readFileSync(join(DIR, 'adapter.json'), 'utf8'));
const readReviewerSettings = () => JSON.parse(readFileSync(join(DIR, 'reviewer-settings.json'), 'utf8'));

describe('agy adapter (multi-lane 05)', () => {
  it('satisfies the adapter contract with guard, toolSets, trust and providers', () => {
    const adapter = readAdapter();
    assert.deepEqual(validateAdapter(adapter), []);
    assert.deepEqual(adapterFieldProblems(adapter), []);
    assert.deepEqual(adapterWarnings(adapter), []);
    assert.equal(adapter.harness, 'agy');
    assert.equal(adapter.start.command, 'agy');
    assert.equal(adapter.instructions.file, 'AGENTS.md');
    assert.equal(adapter.skillsDir, '.agents/skills');
    assert.equal(adapter.subagents, true);
    assert.equal(adapter.guard, 'settings');
    assert.equal(adapter.trust.kind, 'prompt');
    assert.ok(adapter.trust.text.length > 0);
    assert.ok(adapter.trust.keys.length > 0);
    assert.match(adapter.trust.checkedVersion, /^\d+\.\d+\.\d+/);
  });

  it('defines a pane-capable review tool set and an opt-in review-headless set passing the reviewer settings file', () => {
    const adapter = readAdapter();
    const review = adapter.toolSets.review;
    assert.ok(Array.isArray(review), 'default review tool set must be a plain argument list for pane runs');
    const modeIdx = review.indexOf('--mode');
    assert.notEqual(modeIdx, -1);
    assert.equal(review[modeIdx + 1], 'plan');
    const paneSettingsIdx = review.indexOf('--settings');
    assert.notEqual(paneSettingsIdx, -1);
    assert.equal(review[paneSettingsIdx + 1], '{adapterDir}/agy/reviewer-settings.json');
    assert.ok(!review.includes('--prompt-interactive'), 'start.args already carries --prompt-interactive');
    assert.ok(!review.includes('-p'), 'pane review set must not pass -p');

    const headless = adapter.toolSets['review-headless'];
    assert.equal(headless?.headless, true);
    assert.equal(typeof headless?.reason, 'string');
    assert.ok(headless.reason.trim().length > 0, 'review-headless must carry a non-blank reason');
    assert.ok(Array.isArray(headless?.args));
    assert.ok(headless.args.includes('-p'));
    const fmtIdx = headless.args.indexOf('--output-format');
    assert.notEqual(fmtIdx, -1);
    assert.equal(headless.args[fmtIdx + 1], 'json');
    assert.ok(headless.args.includes('{model}'));
    assert.ok(headless.args.includes('{prompt}'));

    const settingsIdx = headless.args.indexOf('--settings');
    assert.notEqual(settingsIdx, -1);
    assert.equal(headless.args[settingsIdx + 1], '{adapterDir}/agy/reviewer-settings.json');

    const settingsText = readFileSync(join(DIR, 'reviewer-settings.json'), 'utf8');
    assert.doesNotMatch(settingsText, /~\/|\/home\/|\/Users\//, 'reviewer settings must have no home-folder path rules');

    const settings = readReviewerSettings();
    assert.equal(settings.agentMode, 'plan');
    assert.equal(settings.enableTerminalSandbox, false);
    assert.ok(Array.isArray(settings.permissions?.deny));
    assert.ok(settings.permissions.deny.includes('write_file(*)'));
    assert.ok(Array.isArray(settings.permissions?.allow));
    assert.ok(settings.permissions.allow.length > 0);
    for (const rule of settings.permissions.allow) {
      assert.doesNotMatch(rule, /git (push|commit|add|reset)|rm\b|write_file|edit_file/);
    }
  });

  it('defines both review and build tool sets, build passes contract, and providers lists every provider agy can run', () => {
    const adapter = readAdapter();
    assert.ok(adapter.toolSets.review);
    assert.ok(adapter.toolSets.build);
    assert.ok(Array.isArray(adapter.toolSets.build));
    assert.ok(adapter.toolSets.build.includes('--mode'));
    assert.equal(adapter.toolSets.build[adapter.toolSets.build.indexOf('--mode') + 1], 'accept-edits');
    assert.ok(adapter.toolSets.build.includes('--sandbox'));

    const settingsIdx = adapter.toolSets.build.indexOf('--settings');
    assert.notEqual(settingsIdx, -1);
    const buildSettings = JSON.parse(adapter.toolSets.build[settingsIdx + 1]);
    assert.equal(buildSettings.agentMode, 'accept-edits');
    // v1 447: in auto mode agy decides by itself to let a command leave the sandbox; this one asks.
    assert.equal(buildSettings.toolPermission, 'proceed-in-sandbox');
    assert.equal(buildSettings.enableTerminalSandbox, true);
    assert.ok(Array.isArray(buildSettings.permissions?.allow));
    for (const cmd of ['command(git status)', 'command(git diff)', 'command(git add)', 'command(git commit)']) {
      assert.ok(buildSettings.permissions.allow.includes(cmd), `build allow list missing ${cmd}`);
    }

    for (const provider of ['google', 'anthropic', 'openai']) {
      assert.ok(adapter.providers.includes(provider), `providers missing ${provider}`);
    }
  });

  it('refuses no agy staffing row for any provider agy can run', () => {
    const adapter = readAdapter();
    const claude = JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8'));
    const grok = JSON.parse(readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8'));
    const adapters = { 'claude-code': claude, 'grok-build': grok, agy: adapter };

    for (const provider of adapter.providers) {
      const staffing = JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));
      staffing.roles.swordsman.push({
        harness: 'agy',
        model: `${provider}-sample-medium`,
        provider,
        rung: 'trial',
        reviews: ['xai'],
        when: `test agy row on ${provider}`,
      });
      assert.deepEqual(
        rowAdapterProblems(staffing, adapters),
        [],
        `rowAdapterProblems refused agy on provider ${provider}`,
      );
      assert.deepEqual(
        checkStaffing(staffing).errors,
        [],
        `checkStaffing refused agy on provider ${provider}`,
      );
    }
  });

  it('never passes --effort in any start or toolSet argument', () => {
    const adapter = readAdapter();
    const allArgs = [
      ...adapter.start.args,
      ...adapter.toolSets.review,
      ...adapter.toolSets['review-headless'].args,
      ...adapter.toolSets.build,
    ];
    for (const arg of allArgs) {
      assert.doesNotMatch(arg, /^--effort(?:=|$)/, `found forbidden --effort argument: ${arg}`);
    }
  });

  it('README says what a pane does with an off-list shell command, and promises no denial there', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    const note = doc.split('## Review prompt note')[1].split('\n## ')[0];
    assert.match(note, /pane.*off-list.*approval prompt/is);
    assert.doesNotMatch(note, /denies writes and all shell commands outside/);
  });

  it('README cites a source for each field and names what is unsupported', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    const fields = [
      'start.command',
      'instructions.file',
      'skillsDir',
      'subagents',
      'guard',
      'toolSets',
      'trust',
      'providers',
      'settings.template',
      'guardrails',
    ];
    for (const field of fields) {
      const row = doc.split('\n').find((line) => line.startsWith('|') && line.includes(`\`${field}\``));
      assert.ok(row, `README table missing row for ${field}`);
      const cells = row.split('|').map((c) => c.trim()).filter(Boolean);
      assert.ok(cells.length >= 3 && cells[2].length > 0, `README row for ${field} has no source: ${row}`);
    }
    assert.match(doc, /agy --help/);
    assert.match(doc, /agy models/);
    assert.match(doc, /antigravity\.google\/docs\//);
    assert.match(doc, /[Uu]nsupported/);
    assert.match(doc, /allowed.*commands/i);
  });

  it('is installed through a manifest and lands adapter and reviewer settings in a scratch repo', () => {
    const manifest = readFileSync(MANIFEST, 'utf8');
    for (const f of ['adapter.json', 'README.md', 'reviewer-settings.json']) {
      assert.ok(manifest.includes(`adapters/agy/${f}:`), `manifest missing ${f}`);
    }

    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      for (const f of ['adapter.json', 'README.md', 'reviewer-settings.json']) {
        const dest = join(repo.dir, 'docs', 'agents', 'adapters', 'agy', f);
        assert.ok(existsSync(dest), `installer did not land ${f}`);
        assert.equal(readFileSync(dest, 'utf8'), readFileSync(join(DIR, f), 'utf8'));
      }
    } finally {
      repo.cleanup();
    }
  });
});

it('agy coordinates in plan mode with brief access and a limited command list', () => {
  const args = readAdapter().toolSets.coordinate;
  assert.deepEqual(args.slice(0, 3), ['--mode', 'plan', '--settings']);
  const { permissions } = JSON.parse(args[3]);
  assert.equal(Object.hasOwn(permissions, 'deny'), false, "keep the user's deny list");
  assert.deepEqual(permissions.allow, ['read_file(.git/briefs)', 'command(git)', 'command(herdr)',
    'command(node scripts/dispatch.mjs)', 'command(node scripts/land.mjs)', 'command(node scripts/crew-status.mjs)']);
});

it('preflights a Helium archaeologist and starts a pane with reviewer rules plus a redirect deny', () => {
  const adapter = readAdapter();
  const row = { harness: 'agy', provider: 'google', model: 'gemini-helium-medium' };
  assert.deepEqual(checkRow(row, adapter, true, 'archaeologist'), []);

  const { command, args } = buildStartCommand(adapter, row, 'Read sources', 'archaeologist');
  assert.equal(command, 'agy');
  assert.deepEqual(args.slice(0, 5), ['--model', row.model, '--mode', 'plan', '--settings']);
  assert.deepEqual(args.slice(6), ['--prompt-interactive', 'Read sources']);
  const expected = readReviewerSettings();
  expected.permissions.deny.push(ESCAPED_REDIRECT_DENY);
  assert.deepEqual(JSON.parse(args[5]), expected);
});

// ripgrep runs the program that --hostname-bin names (v1 254).
it('both read-only agy sets deny rg --hostname-bin and still allow a plain rg', () => {
  const { toolSets } = readAdapter();
  const readOnly = JSON.parse(toolSets['read-only'][toolSets['read-only'].indexOf('--settings') + 1]);
  for (const [name, { permissions }] of [['read-only', readOnly], ['review', readReviewerSettings()]]) {
    const patterns = permissions.deny.map((r) => r.match(/^command\(regex:(.*)\)$/)?.[1]).filter(Boolean);
    const denied = (line) => patterns.some((p) => new RegExp(p).test(line));
    for (const line of [
      "rg --hostname-bin=./x.sh --hyperlink-format='file:/{host}{path}' --color=always a",
      "rg --hostname-bin ./x.sh --hyperlink-format='file:/{host}{path}' --color=always a",
      'rg a --hostname-bin=./x.sh',
    ]) assert.ok(denied(line), `${name} does not deny ${line}`);
    assert.ok(permissions.allow.includes('command(rg)'), `${name} no longer allows rg`);
    for (const line of ['rg a', 'rg -n hostname kit', 'rg --files', 'rg --color=always a']) {
      assert.ok(!denied(line), `${name} denies ${line}`);
    }
  }
});

// An agy command allow rule also approves the command outside the sandbox (v1 114), so no set may cover a test run.
it('no agy tool set pre-approves a test run, the plan checker or find', () => {
  const words = (s) => s.trim().split(/\s+/);
  const covers = (rule, line) => {
    const target = rule.match(/^(?:command|unsandboxed)\((.*)\)$/s)?.[1];
    if (target === undefined) return false;
    if (target === '*') return true;
    if (target.startsWith('regex:')) {
      const pattern = target.slice('regex:'.length);
      // The docs describe both a whole-line and a word-by-word match; a rule covers the line if either does.
      const tokens = words(pattern);
      return new RegExp(`^(?:${pattern})$`).test(line)
        || tokens.every((t, i) => { try { return new RegExp(`^(?:${t})$`).test(words(line)[i] ?? ''); } catch { return false; } });
    }
    return words(target).every((w, i) => w === words(line)[i]);
  };
  for (const rule of ['command(*)', 'command(npm)', 'command(node --test)', 'unsandboxed(npm test)', 'command(regex:npm (run )?test)', 'command(regex:n.* test)']) {
    assert.ok(['npm test', 'node --test test/a.test.mjs'].some((line) => covers(rule, line)), `the matcher misses ${rule}`);
  }

  const lines = ['npm test', 'npm run test', 'node --test', 'node --test test/a.test.mjs',
    'node kit/scripts/check-plans.mjs', 'node scripts/check-plans.mjs', 'find . -name AGENTS.md'];
  const sets = Object.entries(readAdapter().toolSets);
  assert.ok(sets.length > 0);
  for (const [name, set] of sets) {
    const args = Array.isArray(set) ? set : set.args;
    const value = args[args.indexOf('--settings') + 1];
    const settings = value.startsWith('{') && !value.startsWith('{adapterDir}') ? JSON.parse(value) : readReviewerSettings();
    assert.ok(settings.permissions.allow.length > 0, `${name} has no allow list to check`);
    for (const rule of settings.permissions.allow) {
      for (const line of lines) assert.ok(!covers(rule, line), `${name}: ${rule} pre-approves "${line}"`);
    }
  }
});

// Every permission list the kit passes to agy, by tool set.
const agyPermissions = () => {
  const lists = {};
  for (const [name, set] of Object.entries(readAdapter().toolSets)) {
    const args = Array.isArray(set) ? set : set.args;
    const value = args[args.indexOf('--settings') + 1];
    lists[name] = (value.startsWith('{adapterDir}') ? readReviewerSettings() : JSON.parse(value)).permissions;
  }
  return lists;
};

// agy 1.6.3 ignores edit_file(*); write_file(*) is what refuses an edit (v1 282).
it('no agy tool set, settings file or README names edit_file, and write_file(*) stays denied', () => {
  for (const file of ['adapter.json', 'reviewer-settings.json', 'README.md']) {
    assert.doesNotMatch(readFileSync(join(DIR, file), 'utf8'), /edit_file/, `${file} names edit_file`);
  }
  const lists = agyPermissions();
  for (const name of ['read-only', 'review', 'review-headless']) {
    assert.ok(lists[name].deny.includes('write_file(*)'), `${name} does not deny write_file(*)`);
  }
  const row = readFileSync(join(DIR, 'README.md'), 'utf8').split('\n').find((line) => line.startsWith('| `toolSets`'));
  assert.match(row, /`write_file\(\*\)` denied, which also refuses an edit \(seen on agy 1\.6\.3\)/);
});

it('guard: every other agy allow and deny entry is unchanged (v1 282)', () => {
  const readAllow = ['command(git diff)', 'command(git log)', 'command(git show)', 'command(git status)',
    'command(git merge-base)', 'command(git rev-parse)', 'command(cat)', 'command(rg)', 'command(ls)',
    'command(head)', 'command(tail)', 'command(wc)'];
  const readDeny = ['write_file(*)', 'command(regex:^git (diff|log|show) .*--output.*$)',
    'command(regex:^rg .*--pre.*$)', 'command(regex:^rg .*--hostname-bin.*$)'];
  const lists = agyPermissions();
  for (const permissions of Object.values(lists)) {
    if (permissions.deny) permissions.deny = permissions.deny.filter((rule) => rule !== 'edit_file(*)');
  }
  assert.deepEqual(lists, {
    coordinate: { allow: ['read_file(.git/briefs)', 'command(git)', 'command(herdr)', 'command(node scripts/dispatch.mjs)',
      'command(node scripts/land.mjs)', 'command(node scripts/crew-status.mjs)'] },
    'read-only': { allow: readAllow, deny: [...readDeny, ESCAPED_REDIRECT_DENY] },
    review: { allow: readAllow, deny: readDeny },
    'review-headless': { allow: readAllow, deny: readDeny },
    build: { allow: ['command(git status)', 'command(git diff)', 'command(git log)', 'command(git show)', 'command(git add)',
      'command(git commit)', 'command(git rev-parse)', 'command(git branch)', 'command(git merge-base)'] },
  });
});

// v1 412: on agy 1.6.4, omitting only command(regex:.*>.*) restored plain git log -1 --oneline (cause unknown).
const ESCAPED_REDIRECT_DENY = 'command(regex:.*\\x3e.*)';

it('read-only uses escaped greater-than regex with no literal > and blocks redirects without refusing plain reads', () => {
  const { deny } = agyPermissions()['read-only'];
  assert.ok(deny.includes(ESCAPED_REDIRECT_DENY), `read-only deny missing ${ESCAPED_REDIRECT_DENY}`);
  assert.ok(!deny.includes('command(regex:.*>.*)'), 'read-only deny still contains literal > redirect rule');

  const pattern = ESCAPED_REDIRECT_DENY.match(/^command\(regex:(.*)\)$/)?.[1];
  assert.equal(pattern, '.*\\x3e.*');
  assert.ok(!pattern.includes('>'), 'escaped redirect regex must not contain literal >');

  const unanchored = new RegExp(pattern);
  const anchored = new RegExp(`^(?:${pattern})$`);
  for (const line of [
    'git log -1 > out.txt',
    'git log -1>out.txt',
    'git log -1 >> out.txt',
    'cat README.md 2> err.txt',
    'git status &> all.txt',
    '>',
  ]) {
    assert.ok(unanchored.test(line), `unanchored regex misses ${line}`);
    assert.ok(anchored.test(line), `anchored regex misses ${line}`);
  }
  assert.ok(unanchored.test('git log -1\necho x > out.txt'), 'unanchored regex misses multiline redirect');

  for (const line of [
    'git log -1 --oneline',
    'git diff --stat',
    'git show HEAD:README.md',
    'git status',
    'cat README.md',
    'rg foo kit',
    'git log -1 x3e',
  ]) {
    assert.ok(!unanchored.test(line), `unanchored regex falsely matches ${line}`);
    assert.ok(!anchored.test(line), `anchored regex falsely matches ${line}`);
  }
});

it('only the read-only tool set carries the escaped redirect deny rule', () => {
  const lists = agyPermissions();
  assert.ok(lists['read-only'].deny.includes(ESCAPED_REDIRECT_DENY), `read-only missing ${ESCAPED_REDIRECT_DENY}`);
  for (const [name, permissions] of Object.entries(lists)) {
    if (name === 'read-only') continue;
    const deny = permissions.deny ?? [];
    assert.ok(!deny.includes('command(regex:.*>.*)'), `${name} carries old redirect rule`);
    assert.ok(!deny.includes(ESCAPED_REDIRECT_DENY), `${name} carries read-only redirect rule`);
  }
});

it('README Read-only scout documents the escaped redirect rule and agy 1.6.4 evidence', () => {
  const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
  const section = doc.split('## Read-only scout')[1].split('\n## ')[0];
  assert.ok(section.includes(ESCAPED_REDIRECT_DENY), `README Read-only scout missing ${ESCAPED_REDIRECT_DENY}`);
  assert.doesNotMatch(section, /adds `command\(regex:\.\*>\.\*\)`/);
  assert.match(section, /agy 1\.6\.4/);
  assert.match(section, /git log -1 --oneline/);
  assert.match(section, /unknown/i);
  assert.match(section, /not yet verified|not verified|not checked/i);
});

it('guard: sessionSettings keeps all kit read-only denies and appends user-added denies', () => {
  const adapter = readAdapter();
  const readOnlyArgs = adapter.toolSets['read-only'];
  const template = readOnlyArgs[readOnlyArgs.indexOf('--settings') + 1];
  const expectedKitDenies = JSON.parse(template).permissions.deny;
  const home = fs.mkdtempSync(path.join(tmpdir(), 'agy-412-'));
  try {
    const settingsDir = path.join(home, path.dirname(adapter.sessionSettings.userFile));
    fs.mkdirSync(settingsDir, { recursive: true });
    const userDenies = ['command(rm)', 'write_file(/tmp/secret)'];
    fs.writeFileSync(
      path.join(home, adapter.sessionSettings.userFile),
      JSON.stringify({ permissions: { deny: userDenies } }),
    );
    const merged = sessionSettings(fs, path, path.join(home, '.git'), home, adapter.sessionSettings, template);
    assert.deepEqual(merged.permissions.deny, [...expectedKitDenies, ...userDenies]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
