// multi-lane 10: `dispatch` handles a harness's first-run trust prompt the way its adapter's `trust` entry says.
// Pure decisions are unit tested. The runs go through the real dispatch script against a stand-in Herdr command
// in the temp dir (the real key-send call, `herdr pane send-keys <pane> <key>...`, was found on real panes by the
// scout and is recorded on the ticket). The dialog texts in the fixtures are the real ones the scout captured.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, symlinkSync, existsSync, realpathSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { herdr, buildStartCommand, decideTrust, judgeTrustPane, cloneMadeThisRun } from '../kit/scripts/dispatch-core.mjs';
import { adapterFieldProblems, adapterWarnings } from '../kit/scripts/check-adapters.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const DISPATCH = join(REPO_ROOT, 'kit', 'scripts', 'dispatch.mjs');
const TICKET = 'docs/plans/feat/issues/27-thing.md';

const CLAUDE_DIALOG = ' Trust this folder?\n\n /var/tmp/placeholder\n\n Files here can run code without asking.\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel';
const AGY_DIALOG = 'Accessing workspace:\n\n/tmp/placeholder\n\nDo you trust the contents of this project?\n\nAntigravity CLI requires permission to read, edit, and execute files here.\n\n> Yes, I trust this folder\n  No, exit\n\n  ↑/↓ Navigate · enter Confirm';

const base = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', providers: ['stubco', 'otherco'] };
const flagTrust = { kind: 'flag', flag: '--trust', checkedVersion: '2.0.9' };
const promptTrust = { kind: 'prompt', text: 'Do you trust the contents of this project?', keys: 'Enter', checkedVersion: '1.6.1' };
const ROLE_NAMES = ['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'];
const row = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
const reviewer = { harness: 'stub-harness', model: 'other-1', provider: 'otherco', rung: 'trial', reviews: ['stubco'], when: 'x' };
const staffing = { roles: { ...Object.fromEntries(ROLE_NAMES.map((r) => [r, [row]])), swordsman: [reviewer] }, calls: {} };

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
const git = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();

// A scratch repo on `trunk` and a stand-in Herdr that logs each call and prints `${log}.pane` for `pane read`.
function fixture(trust, paneText = '') {
  const root = makeTempRoot('nakama-trust-');
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify({ ...base, trust }));
  writeFileSync(join(root, TICKET), '# 27\n');
  writeFileSync(join(root, '.nakama.conf'), 'main_branch=trunk\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const stem = `${root}-herdr`;
  const log = `${stem}.log`;
  const bin = `${stem}.mjs`;
  writeFileSync(`${log}.pane`, paneText);
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const step = a.slice(0, 2).join(' ');
if (step === 'pane list') console.log(JSON.stringify({ result: { panes: process.env.HERDR_PANE_ID === 'w1:user' ? [{ pane_id: 'w1:user' }] : [] } }));
else if (step === 'agent get' && ['w1:user', 'w1:unknown', 'w1:broken'].includes(a[2])) { console.error(JSON.stringify({ error: { code: a[2] === 'w1:broken' ? 'server_error' : 'agent_not_found' } })); process.exit(1); }
else if (step === 'agent rename') { writeFileSync(${JSON.stringify(log)} + '.agent', a[3]); console.log('{}'); }
else if (step === 'agent list') console.log(JSON.stringify({ result: { agents: existsSync(${JSON.stringify(log)} + '.agent') ? [{ name: readFileSync(${JSON.stringify(log)} + '.agent', 'utf8'), pane_id: 'w1:p7', tab_id: 'w1:t7' }] : [] } }));
else if (step === 'tab create') console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));
else if (step === 'pane read') {
  // An empty .withdraw file takes consent back during the next read, a number N during the Nth.
  if (existsSync(${JSON.stringify(log)} + '.withdraw')) {
    const left = Number(readFileSync(${JSON.stringify(log)} + '.withdraw', 'utf8')) - 1;
    if (left > 0) writeFileSync(${JSON.stringify(log)} + '.withdraw', String(left));
    else writeFileSync(${JSON.stringify(root)} + '/.git/dispatch-trust.json', '{"machines":[],"declined":true}');
  }
  process.stdout.write(readFileSync(${JSON.stringify(log)} + '.pane', 'utf8'));
  if (process.env.AFTER_FIRST_READ && !existsSync(${JSON.stringify(log)} + '.read')) {
    writeFileSync(${JSON.stringify(log)} + '.read', '');
    writeFileSync(${JSON.stringify(log)} + '.pane', process.env.AFTER_FIRST_READ);
  }
}
else if (step === 'pane send-keys' && process.env.NEXT_SCREEN) writeFileSync(${JSON.stringify(log)} + '.pane', process.env.NEXT_SCREEN);
else if (step === 'agent get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, bin, log, cleanup: () => { for (const p of [root, `${root}-clones`, bin, log, `${log}.withdraw`, `${log}.pane`, `${log}.read`, `${log}.agent`]) rmSync(p, { recursive: true, force: true }); } };
}

// The user's own pane: a Herdr pane with no agent in it.
const asUser = (argv) => (argv[0] === '--trust-machines' ? { HERDR_PANE_ID: 'w1:user' } : {});
function run(f, argv, extraEnv = {}) {
  return spawnSync('node', [DISPATCH, ...argv], { encoding: 'utf8', cwd: f.root, env: { ...cleanEnv(), DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_AGENT_WAIT_MS: '2000', DISPATCH_TRUST_WAIT_MS: '1500', ...asUser(argv), ...extraEnv } });
}
const calls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const sentKeys = (f) => calls(f).filter((c) => c.slice(0, 2).join(' ') === 'pane send-keys');
// A builder never starts in the main checkout, so a shipwright start names a linked worktree.
function linkedWorktree(f) {
  const dir = join(f.root, 'linked');
  git(f.root, 'worktree', 'add', '-q', '--detach', dir);
  return dir;
}
const startLine = (f) => calls(f).find((c) => c.slice(0, 2).join(' ') === 'pane run')[3];

describe('the Herdr key-send call', () => {
  it('is `pane send-keys <pane> <key>...`', () => {
    assert.deepEqual(herdr.paneSendKeys({ pane: 'w1:p7', keys: ['Enter'] }), ['pane', 'send-keys', 'w1:p7', 'Enter']);
    assert.deepEqual(herdr.paneSendKeys({ pane: 'w1:p7', keys: ['y', 'Enter'] }), ['pane', 'send-keys', 'w1:p7', 'y', 'Enter']);
  });
});

describe('the start line', () => {
  const adapter = { ...base, start: { command: 'tool', args: ['--model', '{model}', '{prompt}'] } };
  it('is byte-identical with no trust argument', () => {
    assert.deepEqual(buildStartCommand(adapter, row, 'go'), { command: 'tool', args: ['--model', 'stub-1', 'go'] });
    assert.deepEqual(buildStartCommand(adapter, row, 'go', undefined, null, []), buildStartCommand(adapter, row, 'go'));
  });
  it('carries a trust argument before the other arguments when given', () => {
    assert.deepEqual(buildStartCommand(adapter, row, 'go', undefined, null, ['--trust']).args, ['--trust', '--model', 'stub-1', 'go']);
  });
});

describe('decideTrust', () => {
  it('none, or no entry, does nothing', () => {
    assert.deepEqual(decideTrust({ trust: { kind: 'none', checkedVersion: '1' }, clone: true }), { startArgs: [], watch: false, answer: null });
    assert.deepEqual(decideTrust({ trust: undefined, clone: true }), { startArgs: [], watch: false, answer: null });
  });
  it('a flag goes on the start line only for a clone made this run; elsewhere the pane is watched and reported', () => {
    assert.deepEqual(decideTrust({ trust: flagTrust, clone: true }), { startArgs: ['--trust'], watch: false, answer: null });
    assert.deepEqual(decideTrust({ trust: flagTrust, clone: false }), { startArgs: [], watch: true, answer: null });
  });
  it('a prompt is answered with its keys only in a clone and only when its version is checked', () => {
    assert.deepEqual(decideTrust({ trust: promptTrust, clone: true }), { startArgs: [], watch: true, answer: ['Enter'] });
    assert.deepEqual(decideTrust({ trust: promptTrust, clone: false }), { startArgs: [], watch: true, answer: null });
    assert.deepEqual(decideTrust({ trust: { ...promptTrust, checkedVersion: 'unchecked' }, clone: true }), { startArgs: [], watch: true, answer: null });
    assert.deepEqual(decideTrust({ trust: { ...promptTrust, keys: 'y Enter' }, clone: true }).answer, ['y', 'Enter']);
  });
  it('an entry of a kind it does not know is only reported', () => {
    assert.deepEqual(decideTrust({ trust: { kind: 'telepathy', checkedVersion: '1' }, clone: true }), { startArgs: [], watch: true, answer: null });
  });
});

describe('judgeTrustPane', () => {
  const answerable = decideTrust({ trust: promptTrust, clone: true });
  it('answers the adapter\'s own prompt text when answering is allowed', () => {
    assert.equal(judgeTrustPane({ text: AGY_DIALOG, trust: promptTrust, decision: answerable }).action, 'answer');
  });
  it('reports the last lines of a prompt it may not answer', () => {
    const j = judgeTrustPane({ text: AGY_DIALOG, trust: promptTrust, decision: decideTrust({ trust: promptTrust, clone: false }) });
    assert.equal(j.action, 'report');
    assert.match(j.lines, /Do you trust the contents of this project\?/);
    assert.match(j.lines, /enter Confirm/);
  });
  it('reports any other trust prompt, even when answering is allowed', () => {
    const j = judgeTrustPane({ text: CLAUDE_DIALOG, trust: promptTrust, decision: answerable });
    assert.equal(j.action, 'report');
    assert.match(j.lines, /Trust this folder\?/);
  });
  it('does nothing for a pane with no trust prompt', () => {
    assert.equal(judgeTrustPane({ text: 'Welcome back\n> ', trust: promptTrust, decision: answerable }).action, 'none');
    assert.equal(judgeTrustPane({ text: '', trust: promptTrust, decision: answerable }).action, 'none');
  });
});

describe('cloneMadeThisRun', () => {
  const rec = { id: 'call-1', folder: '/c/one', machine: null };
  // Guard against reusing the same folder under a different ticket.
  it('requires a matching ticket even when the call id matches', () => {
    assert.equal(cloneMadeThisRun({ ...rec, records: [{ ...rec, ticket: 'other' }], ticket: TICKET }), false);
  });
  it('needs this run\'s id, the folder and the machine to all match', () => {
    assert.equal(cloneMadeThisRun({ records: [rec], id: 'call-1', folder: '/c/one', machine: null }), true);
    assert.equal(cloneMadeThisRun({ records: [rec], id: 'call-2', folder: '/c/one', machine: null }), false, 'an older run\'s clone');
    assert.equal(cloneMadeThisRun({ records: [rec], id: 'call-1', folder: '/c/two', machine: null }), false);
    assert.equal(cloneMadeThisRun({ records: [rec], id: 'call-1', folder: '/c/one', machine: 'box-a' }), false);
    assert.equal(cloneMadeThisRun({ records: null, id: 'call-1', folder: '/c/one', machine: null }), false);
    assert.equal(cloneMadeThisRun({ records: 'junk', id: 'call-1', folder: '/c/one', machine: null }), false);
  });
});

describe('dispatch: a flag adapter', () => {
  it('carries its trust argument on the start line for a clone made this run', () => {
    const f = fixture(flagTrust);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.match(startLine(f), /^'node' '--trust' '--model' /, startLine(f));
      assert.equal(sentKeys(f).length, 0);
    } finally { f.cleanup(); }
  });
  it('a dry run of a clone shows the argument too', () => {
    const f = fixture(flagTrust);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone', '--dry-run']);
      assert.equal(r.status, 0, r.stderr);
      assert.match(JSON.parse(r.stdout).command, /--trust/);
    } finally { f.cleanup(); }
  });
  it('leaves the start line plain when the folder is not a clone made this run', () => {
    const f = fixture(flagTrust);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', linkedWorktree(f)]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.doesNotMatch(startLine(f), /--trust/);
      assert.match(startLine(f), /^'node' '--model' 'stub-1' /);
    } finally { f.cleanup(); }
  });
  it('reports the dialog and sends nothing when an unflagged folder shows it', () => {
    const f = fixture(flagTrust, 'Do you trust the contents of this directory?\n  Yes, proceed (y)\n  No, quit (n)');
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', linkedWorktree(f)]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(sentKeys(f).length, 0);
      assert.match(r.stdout + r.stderr, /Do you trust the contents of this directory\?/);
    } finally { f.cleanup(); }
  });
});

describe('dispatch: a prompt adapter', () => {
  it('answers the prompt with the adapter\'s keys in a clone made this run, once', () => {
    const f = fixture(promptTrust, AGY_DIALOG);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.deepEqual(sentKeys(f), [['pane', 'send-keys', 'w1:p7', 'Enter']]);
      assert.doesNotMatch(startLine(f), /--trust/);
    } finally { f.cleanup(); }
  });
  it('does not answer in any other folder, and reports the pane\'s last lines', () => {
    const f = fixture(promptTrust, AGY_DIALOG);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', linkedWorktree(f)]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(sentKeys(f).length, 0);
      assert.match(r.stdout + r.stderr, /Do you trust the contents of this project\?/);
      assert.match(r.stdout + r.stderr, /pane w1:p7/);
    } finally { f.cleanup(); }
  });
  it('does not take an older run\'s clone record for this run\'s clone', () => {
    const f = fixture(promptTrust, AGY_DIALOG);
    try {
      const folder = linkedWorktree(f);
      writeFileSync(join(f.root, '.git', 'dispatch-clones.json'), JSON.stringify([{ id: 'older-call', ticket: TICKET, folder, machine: null, base: 'trunk', time: 'x' }]));
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', folder]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(sentKeys(f).length, 0);
      assert.match(r.stdout + r.stderr, /trust the contents/);
    } finally { f.cleanup(); }
  });
  it('an entry whose version is unchecked is report-only, even in a clone', () => {
    const f = fixture({ ...promptTrust, text: 'Do you trust the files in this folder?', checkedVersion: 'unchecked' }, CLAUDE_DIALOG);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(sentKeys(f).length, 0);
      assert.match(r.stdout + r.stderr, /Trust this folder\?/);
      assert.match(r.stdout + r.stderr, /No, exit/);
    } finally { f.cleanup(); }
  });
  it('a trust prompt that is not the adapter\'s own is reported and left, even in a clone', () => {
    const f = fixture(promptTrust, CLAUDE_DIALOG);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(sentKeys(f).length, 0);
      assert.match(r.stdout + r.stderr, /Trust this folder\?/);
    } finally { f.cleanup(); }
  });
  it('sends nothing and says nothing when no dialog shows', () => {
    const f = fixture(promptTrust, 'ready\n> ');
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone'], { DISPATCH_TRUST_WAIT_MS: '600' });
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(sentKeys(f).length, 0);
      assert.doesNotMatch(r.stdout + r.stderr, /trust prompt/i);
    } finally { f.cleanup(); }
  });
  it('a none adapter never reads the pane for a prompt', () => {
    const f = fixture({ kind: 'none', checkedVersion: '1.0.0' }, AGY_DIALOG);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(calls(f).filter((c) => c.slice(0, 2).join(' ') === 'pane read').length, 0);
      assert.equal(sentKeys(f).length, 0);
    } finally { f.cleanup(); }
  });
});

describe('no write outside the repo, the git directory and the clone', () => {
  it('a run that clones, adds a flag and answers a prompt leaves a fake home folder untouched', () => {
    for (const [trust, text] of [[flagTrust, ''], [promptTrust, AGY_DIALOG]]) {
      const f = fixture(trust, text);
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-fakehome-')));
      try {
        const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone'], { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'), XDG_STATE_HOME: join(home, '.local/state'), USERPROFILE: home });
        assert.equal(r.status, 0, r.stderr + r.stdout);
        assert.deepEqual(readdirSync(home), [], 'the fake home folder is still empty');
      } finally { f.cleanup(); rmSync(home, { recursive: true, force: true }); }
    }
  });
});

// Scout captures, with temporary paths replaced (Claude Code 2.1.354, agy 1.6.1).
const adapterTrust = name => JSON.parse(readFileSync(join(REPO_ROOT, 'kit/adapters', name, 'adapter.json'))).trust;
const folderDialog = ` Trust this folder?

 /tmp/placeholder

 Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions

 ❯ No, exit
   Yes, I trust this folder

 enter to confirm · esc to cancel`;
const repositoryDialog = folderDialog.replaceAll('folder', 'repository').replace('/tmp/placeholder', '/tmp/main\n Opened from /tmp/worktree');
const agyDialog = AGY_DIALOG + '\n                                                                           auto · Orchestrator · Gemini Neon · medium';
const start = ['shipwright', '27', '--workspace', 'w1', '--cwd', 'build'];
const create = [...start, '--worktree', 'feat-27'];
const recordFile = f => join(f.root, '.git/dispatch-worktrees.json');

describe('dispatch: coordinator folder trust', () => {
  const dialog = 'Folder access\nTrust this folder?\n› 1. Trust and continue\n  2. Back to Agent Command Center\nenter continue · esc back';
  const trust = adapterTrust('codex');
  for (const role of ['navigator', 'helmsman']) {
    for (const [place, folder] of [['fresh clone', { clone: true }], ['recorded worktree', { worktree: true }]]) {
      it(`leaves folder trust to a person for a ${role} in a ${place}`, () => {
        const decision = decideTrust({ trust, role, ...folder });
        assert.equal(decision.watch, true);
        assert.equal(judgeTrustPane({ text: dialog, trust, decision }).action, 'report');
      });
    }
  }
});

describe('dispatch: ticket worktrees', () => {
  it('creates and records a linked worktree and answers the Claude folder prompt for this ticket', () => {
    const f = fixture(adapterTrust('claude-code'), folderDialog);
    try {
      const r = run(f, create);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const folder = join(f.root, 'build');
      assert.equal(git(folder, 'branch', '--show-current'), 'feat-27');
      const [record] = JSON.parse(readFileSync(recordFile(f)));
      assert.ok(Date.parse(record.time));
      assert.deepEqual(record, { ticket: TICKET, folder, branch: 'feat-27', time: record.time });
      assert.match(r.stdout, /answered .*worktree.*ticket/);
      assert.deepEqual(sentKeys(f), [['pane', 'send-keys', 'w1:p7', 'Down', 'Enter']]);
    } finally { f.cleanup(); }
  });
});

describe('ticket worktree dialogs', () => {
  const claude = adapterTrust('claude-code');
  const agy = adapterTrust('agy');
  function action(text, trust = claude) {
    return judgeTrustPane({ text, trust, decision: decideTrust({ trust, worktree: true }) }).action;
  }
  it('answers the Claude repository dialog without an Opened from line', () => {
    assert.equal(action(folderDialog.replaceAll('folder', 'repository')), 'answer');
  });
  for (const dialog of [folderDialog, repositoryDialog]) {
    it(dialog.trim().split('\n')[0] + ' requires the complete options and the original selection', () => {
      assert.equal(action(dialog), 'answer');
      assert.equal(action(dialog.replace('❯ No', '  No').replace('   Yes', ' ❯ Yes')), 'report');
      assert.equal(action(dialog.replace(/Yes, I trust this .+/, 'Yes, I trust this command')), 'report');
      assert.equal(action(dialog.replace(/(Yes, I trust this .+)/, '$1 and run')), 'report');
      assert.equal(action(dialog + '\nAllow command?'), 'report');
    });
  }
  it('requires the agy selection and checked version', () => {
    assert.equal(action(agyDialog, agy), 'answer');
    assert.equal(action(agyDialog.replace('> Yes', '  Yes'), agy), 'report');
    for (const checkedVersion of ['unchecked', 'unknown', '2.x', '']) {
      assert.equal(action(agyDialog, { ...agy, checkedVersion }), 'report');
    }
    assert.deepEqual(decideTrust({ trust: flagTrust, worktree: true }).startArgs, []);
  });
  for (const text of [
    'Do you trust the contents of this\ndirectory?\n> 1. Yes, continue',
    'Do you trust the files in\nthis folder?\n❯ 1. Yes, proceed',
    'Is this a project you trust\n(or one you created)\n❯ 1. Yes',
    'Do you\ntrust\nthe files in this folder?\n❯ 1. Yes',
    'Do you trust the contents of this\ndirectory?',
    'Trust\nworkspace contents\n> Yes',
  ]) {
    it('reports an unfamiliar wrapped dialog without answering ' + JSON.stringify(text), () => {
      assert.equal(action(text), 'report');
    });
  }
  for (const text of [
    '❯ Trust this folder\n  Exit',
    '> 1. Trust this workspace\n  2. Quit',
    '❯ Trust and continue\n  Quit',
    '1. Trust this workspace\n2. Quit',
  ]) {
    it('reports an unfamiliar trust choice without answering ' + JSON.stringify(text), () => {
      assert.equal(action(text), 'report');
    });
  }
  for (const output of [
    '● The matcher must not trust the pane.',
    '● we trust these records',
    '● Never trust this text',
    'Read docs/plans/v1/issues/113-trust-prompt.md',
    'Read docs/plans/v1/issues/113-\ntrust\n-prompt.md',
    'Read .git/briefs/113-trust.md',
    'Trust prompt in a ticket worktree\nWorking…',
  ]) {
    it('ignores the Claude shortcuts footer after ' + JSON.stringify(output), () => {
      assert.equal(action(output + '\n────────────\n❯ \n────────────\n  ? for shortcuts'), 'none');
    });
  }
  it('keeps watching through a start line naming a trust ticket', () => {
    assert.equal(action('Read docs/plans/v1/issues/113-trust-prompt.md'), 'none');
    const wrapped = 'Read docs/plans/v1/issues/113-\ntrust\n-prompt.md';
    assert.equal(action(wrapped), 'none');
    assert.equal(action('Trust prompt in a ticket worktree\nWorking…'), 'none');
    assert.equal(action('Read .git/briefs/113-trust.md\n> 1. Yes, continue'), 'none');
    assert.equal(action('> ' + wrapped + '\nReady?'), 'none');
    assert.equal(action(wrapped + '\n> Yes'), 'none');
    assert.equal(action(wrapped + '\n' + repositoryDialog), 'answer');
    assert.equal(action('Do you trust this unknown workspace?'), 'report');
  });
});

describe('dispatch: recorded worktree boundaries', () => {
  for (const [adapter, dialog, keys] of [
    ['claude-code', repositoryDialog, ['Down', 'Enter']],
    ['agy', agyDialog, ['Enter']],
    ['claude-code', folderDialog.replaceAll('folder', 'command'), null],
  ]) {
    it('on a later call handles ' + dialog.trim().split('\n')[0], () => {
      const f = fixture(adapterTrust(adapter), dialog);
      try {
        const preview = run(f, [...create, '--dry-run']);
        assert.equal(preview.status, 0, preview.stderr);
        assert.equal(existsSync(join(f.root, 'build')), false);
        assert.equal(existsSync(recordFile(f)), false);
        for (const argv of [create, start]) {
          rmSync(f.log, { force: true });
          rmSync(f.log + '.agent', { force: true });
          const r = run(f, argv);
          assert.equal(r.status, 0, r.stderr + r.stdout);
          assert.deepEqual(sentKeys(f), keys ? [['pane', 'send-keys', 'w1:p7', ...keys]] : []);
          if (!keys) assert.match(r.stdout, /left for the captain/);
        }
      } finally { f.cleanup(); }
    });
  }
  for (const branch of ['feat-27', 'replacement']) {
    it('leaves a hand-made replacement on ' + branch + ' for the captain', () => {
      const f = fixture(adapterTrust('claude-code'), repositoryDialog);
      try {
        const first = run(f, create);
        assert.equal(first.status, 0, first.stderr + first.stdout);
        assert.equal(sentKeys(f).length, 1);
        git(f.root, 'worktree', 'remove', 'build');
        git(f.root, 'worktree', 'add', '-q', ...(branch === 'feat-27' ? ['build', branch] : ['-b', branch, 'build']));
        rmSync(f.log);
        rmSync(f.log + '.agent', { force: true });
        const later = run(f, start);
        assert.equal(later.status, 0, later.stderr + later.stdout);
        assert.match(later.stdout, /left for the captain/);
        assert.deepEqual(sentKeys(f), []);
      } finally { f.cleanup(); }
    });
  }
  for (const kind of ['unrecorded', 'other ticket', 'reused folder', 'other repository', 'subfolder', 'main checkout']) {
    it('reports without keys for ' + kind, () => {
      const f = fixture(adapterTrust('claude-code'), repositoryDialog);
      const other = kind === 'other repository' ? fixture(promptTrust) : null;
      try {
        assert.equal(run(f, ['--trust-machines', 'local']).status, 0);
        let folder = join(f.root, 'build');
        git(other?.root ?? f.root, 'worktree', 'add', '-q', '-b', 'feat-27', folder);
        if (kind === 'subfolder') folder = join(folder, 'docs');
        if (kind === 'main checkout') folder = f.root;
        if (kind !== 'unrecorded') writeFileSync(recordFile(f), JSON.stringify([
          ...(kind === 'reused folder' ? [{ ticket: TICKET, folder, branch: 'old', time: 'earlier' }] : []),
          {
            ticket: kind === 'other ticket' || kind === 'reused folder' ? 'another.md' : TICKET,
            folder, branch: 'feat-27', time: new Date().toISOString(),
          },
        ]));
        const r = run(f, [kind === 'main checkout' ? 'sniper' : 'shipwright', ...start.slice(1, -1), folder]);
        assert.equal(r.status, 0, r.stderr + r.stdout);
        assert.deepEqual(sentKeys(f), []);
        assert.match(r.stdout, /left for the captain/);
      } finally { f.cleanup(); other?.cleanup(); }
    });
  }
});

describe('dispatch: Codex ticket worktrees', () => {
  const trust = adapterTrust('codex');
  const folder = readFileSync(join(REPO_ROOT, 'test/fixtures/trust-panes/codex-folder.txt'), 'utf8');
  const hooks = readFileSync(join(REPO_ROOT, 'test/fixtures/trust-panes/codex-hooks.txt'), 'utf8');
  const manual = /trust prompt 2 .*left for the pane's owner \(Hooks need review\)/;
  const reported = /left for the captain/;

  it('sends one Enter on creation and reuse, leaving the following hooks prompt manual', () => {
    const f = fixture(trust, folder);
    try {
      for (const argv of [create, start]) {
        rmSync(f.log, { force: true });
        rmSync(f.log + '.agent', { force: true });
        writeFileSync(f.log + '.pane', folder);
        const r = run(f, argv, { NEXT_SCREEN: hooks });
        assert.equal(r.status, 0, r.stderr + r.stdout);
        assert.deepEqual(sentKeys(f), [['pane', 'send-keys', 'w1:p7', 'Enter']]);
        assert.match(r.stdout, /answered the trust prompt 1 .*recorded worktree/);
        assert.match(r.stdout, manual);
      }
    } finally { f.cleanup(); }
  });

  for (const [name, screen, expected, env] of [
    ['hooks alone', hooks, manual],
    ['hooks with stale folder text', folder + '\n' + hooks, manual],
    ['hooks replacing the folder between reads', folder, manual, { AFTER_FIRST_READ: hooks }],
    ['an unknown dialog', 'Trust this unfamiliar workspace?', reported],
    ['a changed selection', folder.replace('› 1.', '  1.').replace('  2.', '› 2.'), reported],
    ['a changed footer', folder.replace('enter continue', 'enter confirm'), reported],
  ]) {
    it('sends no keys for ' + name, () => {
      const f = fixture(trust, screen);
      try {
        const r = run(f, create, env);
        assert.equal(r.status, 0, r.stderr + r.stdout);
        assert.deepEqual(sentKeys(f), []);
        assert.match(r.stdout, expected);
      } finally { f.cleanup(); }
    });
  }

  for (const kind of ['unrecorded', 'foreign', 'mismatched marker']) {
    it('reports folder access without keys: ' + kind, () => {
      const f = fixture(trust, folder);
      const other = kind === 'foreign' ? fixture(trust) : null;
      try {
        assert.equal(run(f, ['--trust-machines', 'local']).status, 0);
        const dir = join(f.root, 'build');
        git(other?.root ?? f.root, 'worktree', 'add', '-q', '-b', 'feat-27', dir);
        const record = { ticket: TICKET, folder: dir, branch: 'feat-27', time: new Date().toISOString() };
        if (kind !== 'unrecorded') writeFileSync(recordFile(f), JSON.stringify([record]));
        // Even a matching marker cannot make another repository's worktree eligible.
        const marker = join(git(dir, 'rev-parse', '--absolute-git-dir'), 'dispatch-worktree.json');
        writeFileSync(marker, JSON.stringify(kind === 'mismatched marker' ? { ...record, ticket: 'another.md' } : record));
        const r = run(f, start);
        assert.equal(r.status, 0, r.stderr + r.stdout);
        assert.deepEqual(sentKeys(f), []);
        assert.match(r.stdout, reported);
      } finally { f.cleanup(); other?.cleanup(); }
    });
  }
});

describe('ordered trust prompts', () => {
  const second = { ...promptTrust, text: 'Trust these files?', keys: 'y Enter' };
  const manual = { kind: 'prompt', checkedVersion: '1.0', text: 'Owner review', leaveManual: true };
  const problems = trust => adapterFieldProblems({ ...base, trust });

  it('checks every entry and locates placeholder versions', () => {
    assert.deepEqual(problems([flagTrust, promptTrust, manual]), []);
    assert.match(problems([]).join(), /non-empty/);
    for (const bad of [null, {}, { ...manual, text: '' }, { ...manual, keys: 'Enter' },
      { ...manual, leaveManual: 'yes' }, { ...second, checkedVersion: '' }]) {
      assert.match(problems([promptTrust, bad]).join(), /trust\[2\]/);
    }
    assert.match(adapterWarnings({ trust: [manual, { ...second, checkedVersion: '2.x' }] }).join(), /trust\[2\]/);
  });

  it('selects keys per match, skips absent prompts and preserves folder restrictions', () => {
    const trust = [flagTrust, promptTrust, second, { ...flagTrust, flag: '--other' }];
    const decision = decideTrust({ trust, clone: true });
    assert.deepEqual(decision.startArgs, ['--trust', '--other']);
    const judge = (text, after = 0) => judgeTrustPane({ text, trust, decision, after });
    assert.deepEqual(judge(promptTrust.text).keys, ['Enter']);
    assert.deepEqual(judge(second.text, 2).keys, ['y', 'Enter']);
    assert.equal(judge(second.text).position, 3);
    assert.equal(judge(promptTrust.text, 2).action, 'none');
    assert.equal(judge('Trust this directory?').action, 'report');
    assert.equal(judge(promptTrust.text + '\nTrust this directory?', 2).action, 'report');
    const outside = decideTrust({ trust, clone: false });
    assert.deepEqual(outside.startArgs, []);
    assert.equal(judgeTrustPane({ text: second.text, trust, decision: outside }).action, 'report');
  });

  it('sends two different answers in order within one wait', () => {
    const f = fixture([promptTrust, second], promptTrust.text);
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone'], { NEXT_SCREEN: second.text });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(sentKeys(f).map(call => call.slice(3)), [['Enter'], ['y', 'Enter']]);
      assert.match(r.stdout, /answered the trust prompt 1 .*Enter[\s\S]*answered the trust prompt 2 .*y Enter/);
    } finally { f.cleanup(); }
  });

  const trust = adapterTrust('codex');
  const folder = 'Folder access\nTrust this folder?\n› 1. Trust and continue\n  2. Back to Agent Command Center\nenter continue · esc back';
  const hooks = 'Hooks need review\n1 hook is new or changed.\n› 1. Review hooks\n  2. Trust all and continue\nenter confirm · esc skip';
  for (const [name, screen, sends] of [['first', hooks, 0], ['with stale folder text', folder + '\n' + hooks, 0], ['after folder approval', folder, 1]]) {
    it('leaves hooks for the owner ' + name, () => {
      const f = fixture(trust, screen);
      try {
        const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone'], { NEXT_SCREEN: hooks });
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(sentKeys(f).map(call => call.slice(3)), sends ? [['Enter']] : []);
        assert.match(r.stdout, /trust prompt 2 .*left for the pane's owner/);
        assert.doesNotMatch(r.stdout, /left for the captain/);
        if (sends) assert.match(r.stdout, /answered the trust prompt 1 .*Enter/);
      } finally { f.cleanup(); }
    });
  }

  it('requires the current selection and gives manual prompts priority even above an intact folder dialog', () => {
    const decision = decideTrust({ trust, worktree: true });
    const judge = text => judgeTrustPane({ text, trust, decision }).action;
    assert.equal(judge(folder + ' · ^c quit'), 'answer');
    assert.equal(judge(folder.replace('› 1.', '1.')), 'report');
    assert.equal(judge(hooks + '\n' + 'line\n'.repeat(16) + folder), 'manual');
  });
});

function launch(f, role, ...extra) {
  rmSync(f.log, { force: true });
  rmSync(f.log + '.agent', { force: true });
  const r = run(f, [role, '27', '--workspace', 'w1', '--cwd', 'build', '--brief', TICKET, ...extra]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r;
}

for (const trust of [promptTrust, flagTrust]) {
  for (const folder of [['--clone'], ['--worktree', 'task']]) {
    const label = trust.kind + ' ' + folder[0];
    const guard = trust === flagTrust && folder[0] === '--worktree' ? ' (guard)' : '';
    it('v1 255 reports the dialog after none for ' + label + guard, t => {
      const f = fixture(trust, AGY_DIALOG);
      t.after(f.cleanup);
      assert.equal(run(f, ['--trust-machines', 'none']).status, 0);
      const r = launch(f, 'shipwright', ...folder);
      assert.deepEqual(sentKeys(f), []);
      assert.doesNotMatch(startLine(f), /'--trust'/);
      assert.match(r.stdout, /left for the captain[^]*Do you trust the contents/);
    });

    for (const answer of ['unanswered', 'yes after no']) {
      it('v1 255 guard ' + answer + ' for ' + label, t => {
        const f = fixture(trust, AGY_DIALOG);
        t.after(f.cleanup);
        if (answer === 'unanswered') writeFileSync(join(f.root, '.git/dispatch-trust.json'), '{"machines":[]}');
        else for (const value of ['none', 'local']) assert.equal(run(f, ['--trust-machines', value]).status, 0);
        launch(f, 'shipwright', ...folder);
        assert.equal(sentKeys(f).length, trust === promptTrust ? 1 : 0);
        assert.equal(startLine(f).includes("'--trust'"), trust === flagTrust && folder[0] === '--clone');
      });
    }
  }
}

it('v1 255 honors a decline on the second pane read in a fresh clone', t => {
  const f = fixture(promptTrust, AGY_DIALOG);
  t.after(f.cleanup);
  writeFileSync(f.log + '.withdraw', '2');
  const r = launch(f, 'shipwright', '--clone');
  assert.equal(JSON.parse(readFileSync(join(f.root, '.git/dispatch-trust.json'))).declined, true);
  assert.deepEqual(sentKeys(f), []);
  assert.match(r.stdout, /left for the captain/);
});

it('v1 255 explains the unanswered defaults in the question and guide', t => {
  const f = fixture(promptTrust, AGY_DIALOG);
  t.after(f.cleanup);
  const guide = readFileSync(join(REPO_ROOT, 'kit/docs/agents/dispatch.md'), 'utf8');
  for (const text of [launch(f, 'shipwright', '--clone').stderr, guide]) {
    assert.match(text, /Without an answer, [^.]*recorded ticket worktrees[^.]*fresh clones/i);
    assert.doesNotMatch(text, /No extra prompts will be answered by default/);
  }
});

it('extends checked reviewer prompts only to a named, still recorded clone, and asks until answered', () => {
  const f = fixture(promptTrust, AGY_DIALOG);
  try {
    const first = launch(f, 'shipwright', '--clone');
    assert.match(first.stderr, /entire repository.*main checkout.*linked worktrees/);
    assert.match(launch(f, 'swordsman').stderr, /entire repository/);
    assert.equal(sentKeys(f).length, 0);
    for (const [machines, count] of [['box-a', 0], ['local', 1], ['none', 0], ['local', 1]]) {
      const grant = run(f, ['--trust-machines', machines]);
      assert.equal(grant.status, 0, grant.stderr);
      if (!count && machines === 'none') assert.match(grant.stdout, /saved.*remove/);
      launch(f, 'swordsman');
      assert.equal(sentKeys(f).length, count, machines);
    }
    rmSync(join(f.root, 'build'), { recursive: true });
    git(f.root, 'clone', '-q', '.', 'build');
    launch(f, 'swordsman');
    assert.equal(sentKeys(f).length, 0);
  } finally { f.cleanup(); }
});

it('a helmsman needs a recorded folder and a commit landed on the project branch', () => {
  const f = fixture(promptTrust, AGY_DIALOG);
  try {
    launch(f, 'shipwright', '--worktree', 'task');
    const check = (count, role = 'helmsman') => {
      launch(f, role);
      assert.equal(sentKeys(f).length, count, role);
    };
    check(0);
    assert.equal(run(f, ['--trust-machines', 'local']).status, 0);
    check(1);
    check(0, 'navigator');
    git(f.root, 'commit', '--allow-empty', '-qm', 'later');
    check(1);
    git(join(f.root, 'build'), 'commit', '--allow-empty', '-qm', 'divergent');
    check(0);
    git(f.root, 'branch', '-m', 'elsewhere');
    check(0);
  } finally { f.cleanup(); }
});

it('ignores malformed, redirected and withdrawn permission at the moment of the prompt', () => {
  const f = fixture(promptTrust, AGY_DIALOG);
  try {
    launch(f, 'shipwright', '--clone');
    const file = join(f.root, '.git/dispatch-trust.json');
    writeFileSync(file, '{"machines":["local",null]}');
    launch(f, 'swordsman');
    assert.deepEqual(sentKeys(f), []);
    rmSync(file);
    writeFileSync(join(f.root, 'outside'), '{"machines":["local"]}');
    symlinkSync(join(f.root, 'outside'), file);
    launch(f, 'swordsman');
    assert.deepEqual(sentKeys(f), []);
    assert.equal(run(f, ['--trust-machines', 'local']).status, 0);
    writeFileSync(f.log + '.withdraw', '');
    launch(f, 'swordsman');
    assert.deepEqual(sentKeys(f), []);
  } finally { f.cleanup(); }
});

it('sends no keys when permission is withdrawn during the second pane read', () => {
  const f = fixture(promptTrust, AGY_DIALOG);
  try {
    launch(f, 'shipwright', '--clone');
    assert.equal(run(f, ['--trust-machines', 'local']).status, 0);
    writeFileSync(f.log + '.withdraw', '2');
    const r = launch(f, 'swordsman');
    // The grant is emptied only by the second read, so this proves the run got that far.
    assert.deepEqual(JSON.parse(readFileSync(join(f.root, '.git/dispatch-trust.json'), 'utf8')).machines, []);
    assert.deepEqual(sentKeys(f), []);
    assert.match(r.stdout, /left for the captain/);
  } finally { f.cleanup(); }
});

describe('a recorded clone on a later call', () => {
  for (const [place, folderOf] of [
    ['beside the repo (the default)', (f) => join(`${f.root}-clones`, 'ticket-27')],
    ['in the old place inside the git directory', (f) => join(f.root, '.git/clones/ticket-27')],
  ]) {
    it('is still answered after a yes when it is ' + place, () => {
      const f = fixture(adapterTrust('claude-code'), folderDialog);
      try {
        assert.equal(run(f, ['--trust-machines', 'local']).status, 0);
        const folder = folderOf(f);
        const made = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone', ...(folder.startsWith(f.root + '/') ? ['--cwd', folder] : [])]);
        assert.equal(made.status, 0, made.stderr + made.stdout);
        rmSync(f.log);
        rmSync(f.log + '.agent', { force: true });
        const later = run(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', folder]);
        assert.equal(later.status, 0, later.stderr + later.stdout);
        assert.match(later.stdout, /answered .*recorded clone/);
        assert.deepEqual(sentKeys(f), [['pane', 'send-keys', 'w1:p7', 'Down', 'Enter']]);
      } finally { f.cleanup(); }
    });
  }
});

describe('the external CLAUDE.md imports prompt', () => {
  const imports = readFileSync(join(REPO_ROOT, 'test/fixtures/trust-panes/claude-imports.txt'), 'utf8');
  const waiting = /is waiting in pane w1:p7, left for the pane's owner \(Allow external CLAUDE\.md file imports\?\)/;

  for (const [consent, answer] of [['with the recorded yes', 'local'], ['without an answer (guard)', null], ['after a no', 'none']]) {
    it('stops at the first prompt that needs a person, ' + consent, () => {
      const f = fixture(adapterTrust('claude-code'), folderDialog);
      try {
        if (answer) assert.equal(run(f, ['--trust-machines', answer]).status, 0);
        const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone'], { NEXT_SCREEN: imports });
        assert.equal(r.status, 0, r.stderr + r.stdout);
        if (answer === 'none') {
          assert.match(r.stdout, /left for the captain[^]*Trust this folder/);
          assert.deepEqual(sentKeys(f), []);
        } else {
          assert.match(r.stdout, waiting);
          assert.deepEqual(sentKeys(f), [['pane', 'send-keys', 'w1:p7', 'Down', 'Enter']]);
        }
      } finally { f.cleanup(); }
    });
    it('is reported as waiting and gets no keys when it is the first prompt, ' + consent, () => {
      const f = fixture(adapterTrust('claude-code'), imports);
      try {
        if (answer) assert.equal(run(f, ['--trust-machines', answer]).status, 0);
        for (const argv of [['--clone'], ['--cwd', linkedWorktree(f)]]) {
          rmSync(f.log, { force: true });
          rmSync(f.log + '.agent', { force: true });
          const r = run(f, ['shipwright', '27', '--workspace', 'w1', ...argv]);
          assert.equal(r.status, 0, r.stderr + r.stdout);
          assert.match(r.stdout, waiting);
          assert.deepEqual(sentKeys(f), []);
        }
      } finally { f.cleanup(); }
    });
  }
});

describe('a pane that changes between the read and the answer', () => {
  const imports = readFileSync(join(REPO_ROOT, 'test/fixtures/trust-panes/claude-imports.txt'), 'utf8');
  const changed = /trust prompt 1 in pane w1:p7 changed before it was answered; no keys were sent/;
  const start = (f, next) => {
    const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone'], { AFTER_FIRST_READ: next });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, changed);
    return r;
  };

  it('sends no keys to the imports prompt that took the folder prompt\'s place', () => {
    const f = fixture(adapterTrust('claude-code'), folderDialog);
    try {
      const r = start(f, imports);
      assert.deepEqual(sentKeys(f), []);
      assert.match(r.stdout, /is waiting in pane w1:p7, left for the pane's owner/);
    } finally { f.cleanup(); }
  });
  it('sends no keys once the prompt is gone', () => {
    const f = fixture(promptTrust, AGY_DIALOG);
    try {
      start(f, 'ready\n> ');
      assert.deepEqual(sentKeys(f), []);
    } finally { f.cleanup(); }
  });
  it('never sends one prompt\'s keys to another checked prompt', () => {
    const next = { ...promptTrust, text: 'Trust the tools of this project?', keys: 'y Enter' };
    const f = fixture([promptTrust, next], AGY_DIALOG);
    try {
      start(f, next.text);
      assert.deepEqual(sentKeys(f).map(call => call.slice(3)), [['y', 'Enter']]);
    } finally { f.cleanup(); }
  });
});

describe('dispatch: the worktree record file under crashes and starts at once', () => {
  const lockOf = f => `${recordFile(f)}.lock`;
  const recorded = f => JSON.parse(readFileSync(recordFile(f), 'utf8'));
  // The lock is a folder holding one file, named by the owner's process id and a unique part.
  const holdAs = (f, pid) => { mkdirSync(lockOf(f)); writeFileSync(join(lockOf(f), `${pid}-held`), ''); };
  const leftovers = f => readdirSync(join(f.root, '.git')).filter(n => n.startsWith('dispatch-worktrees.json') && n !== 'dispatch-worktrees.json');
  function startAsync(f, argv) {
    return new Promise((done) => {
      const child = spawn('node', [DISPATCH, ...argv], { cwd: f.root, env: { ...cleanEnv(), DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_AGENT_WAIT_MS: '2000', DISPATCH_TRUST_WAIT_MS: '100' } });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output += d; });
      child.on('close', status => done({ status, output }));
    });
  }

  it('takes over a lock whose process is gone', () => {
    const f = fixture(promptTrust);
    try {
      holdAs(f, spawnSync('node', ['-e', '']).pid);
      const r = run(f, create);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.deepEqual(recorded(f).map(x => x.branch), ['feat-27']);
      assert.deepEqual(leftovers(f), []);
    } finally { f.cleanup(); }
  });

  it('refuses while a live process holds the lock, names the lock and makes nothing', () => {
    const f = fixture(promptTrust);
    try {
      holdAs(f, process.pid);
      const r = run(f, create);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(lockOf(f)), r.stderr);
      assert.match(r.stderr, new RegExp(`process ${process.pid}\\b`));
      assert.deepEqual(readdirSync(lockOf(f)), [`${process.pid}-held`], 'the lock is still its owner\'s');
      assert.equal(existsSync(join(f.root, 'build')), false);
      assert.equal(git(f.root, 'branch', '--list', 'feat-27'), '');
      assert.equal(existsSync(recordFile(f)), false);
    } finally { f.cleanup(); }
  });

  it('waits for a live holder that lets go', async () => {
    const f = fixture(promptTrust);
    try {
      holdAs(f, process.pid);
      const started = startAsync(f, create);
      setTimeout(() => rmSync(lockOf(f), { recursive: true }), 1500);
      const r = await started;
      assert.equal(r.status, 0, r.output);
      assert.equal(recorded(f).length, 1);
    } finally { f.cleanup(); }
  });

  it('says an older dispatch\'s empty lock file may be deleted, and leaves it', () => {
    const f = fixture(promptTrust);
    try {
      writeFileSync(lockOf(f), '');
      const r = run(f, create);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(lockOf(f)), r.stderr);
      assert.match(r.stderr, /no dispatch is running, delete it/);
      assert.equal(readFileSync(lockOf(f), 'utf8'), '');
      assert.equal(existsSync(join(f.root, 'build')), false);
    } finally { f.cleanup(); }
  });

  it('refuses a damaged record file before Git makes anything', () => {
    const f = fixture(promptTrust);
    try {
      writeFileSync(recordFile(f), '[{"ticket":');
      const r = run(f, create);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(recordFile(f)), r.stderr);
      assert.equal(readFileSync(recordFile(f), 'utf8'), '[{"ticket":');
      assert.equal(existsSync(join(f.root, 'build')), false);
      assert.deepEqual(leftovers(f), []);
    } finally { f.cleanup(); }
  });

  it('guard: a worktree Git refuses to make is not recorded', () => {
    const f = fixture(promptTrust);
    try {
      git(f.root, 'branch', 'feat-27');
      const r = run(f, create);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /already exists/);
      assert.equal(existsSync(recordFile(f)), false);
      assert.deepEqual(leftovers(f), []);
    } finally { f.cleanup(); }
  });

  it('two starts at once both start and both are recorded', async () => {
    const f = fixture(promptTrust);
    try {
      // Git runs this hook inside `worktree add`: each start waits there until the other one arrives.
      const met = join(f.root, '.git', 'met');
      mkdirSync(met);
      mkdirSync(join(f.root, '.git/hooks'), { recursive: true });
      writeFileSync(join(f.root, '.git/hooks/post-checkout'), `#!/bin/sh\n: > '${met}'/$$\ni=0\nwhile [ "$(ls '${met}' | wc -l)" -lt 2 ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done\n`);
      chmodSync(join(f.root, '.git/hooks/post-checkout'), 0o755);
      const both = await Promise.all(['one', 'two'].map(n => startAsync(f,
        ['shipwright', '27', '--workspace', 'w1', '--name', n, '--cwd', `build-${n}`, '--worktree', `feat-${n}`])));
      for (const r of both) assert.equal(r.status, 0, r.output);
      assert.equal(readdirSync(met).length, 2, 'both were inside Git');
      assert.deepEqual(recorded(f).map(x => x.branch).sort(), ['feat-one', 'feat-two']);
      assert.deepEqual(leftovers(f), []);
    } finally { f.cleanup(); }
  });
});

describe('only the user turns on trust answering', () => {
  const file = (f) => join(f.root, '.git/dispatch-trust.json');
  for (const [where, extra] of [
    ['a pane that holds an agent', { HERDR_PANE_ID: 'w1:agent' }],
    ['no Herdr pane', { HERDR_PANE_ID: '' }],
    ['a pane id Herdr does not know', { HERDR_PANE_ID: 'w1:unknown' }],
    ['a pane Herdr answers with another error', { HERDR_PANE_ID: 'w1:broken' }],
    ['a pane when Herdr cannot be run', (f) => ({ HERDR_PANE_ID: 'w1:user', DISPATCH_HERDR: f.log + '.pane' })],
  ]) {
    it('refuses from ' + where + ' and saves nothing', () => {
      const f = fixture(promptTrust);
      try {
        const r = run(f, ['--trust-machines', 'local'], typeof extra === 'function' ? extra(f) : extra);
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stderr, /refused, and nothing was saved\. Ask the user\. .*in a Herdr pane with no agent in it.*--trust-machines/);
        assert.equal(existsSync(file(f)), false);
      } finally { f.cleanup(); }
    });
  }
  it('keeps the yes already saved when an agent is refused, and lets an agent withdraw it', () => {
    const f = fixture(promptTrust);
    try {
      assert.equal(run(f, ['--trust-machines', 'local']).status, 0);
      assert.equal(run(f, ['--trust-machines', 'local,box-a'], { HERDR_PANE_ID: 'w1:agent' }).status, 1);
      assert.deepEqual(JSON.parse(readFileSync(file(f), 'utf8')), { machines: ['local'] });
      assert.equal(run(f, ['--trust-machines', 'none'], { HERDR_PANE_ID: 'w1:agent' }).status, 0);
      assert.deepEqual(JSON.parse(readFileSync(file(f), 'utf8')), { machines: [], declined: true });
    } finally { f.cleanup(); }
  });

  // The question. The preload stands in for a terminal, which agy and Codex give their agents.
  function ask(f, pane, input = 'local\n', beforeAnswer = '') {
    const tty = f.log + '.tty.cjs';
    writeFileSync(tty, 'process.stdin.isTTY = true; process.stdout.isTTY = true;\n' + beforeAnswer);
    try {
      return spawnSync('node', ['--require', tty, DISPATCH, 'navigator', '27', '--workspace', 'w1', '--brief', TICKET], {
        encoding: 'utf8', cwd: f.root, input, timeout: 30000,
        env: { ...cleanEnv(), DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_AGENT_WAIT_MS: '2000', DISPATCH_TRUST_WAIT_MS: '1500', HERDR_PANE_ID: pane },
      });
    } finally { rmSync(tty, { force: true }); }
  }
  it('prints an unanswered question again after each start, until a yes or a no', () => {
    for (const [answer, extra] of [['local', {}], ['none', { HERDR_PANE_ID: 'w1:agent' }]]) {
      const f = fixture(promptTrust);
      try {
        const printed = (role = 'swordsman', ...extra) => /May dispatch automatically answer[^]*Ask the user\. Only they can turn this on[^\n]*--trust-machines/.test(launch(f, role, ...extra).stderr);
        assert.equal(printed('shipwright', '--clone'), true, 'first start');
        assert.equal(existsSync(file(f)), false, 'nothing is saved without an answer');
        assert.equal(printed(), true, 'second start');
        assert.equal(run(f, ['--trust-machines', answer], extra).status, 0);
        assert.equal(printed(), false, 'after ' + answer);
      } finally { f.cleanup(); }
    }
  });
  it('prints the question to an agent with a terminal, and takes no answer from it', () => {
    const f = fixture(promptTrust);
    try {
      const r = ask(f, 'w1:agent');
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(existsSync(file(f)), false);
      assert.match(r.stderr, /May dispatch automatically answer[^]*Ask the user\. Only they can turn this on/);
      assert.doesNotMatch(r.stdout, /Enter comma-separated/);
    } finally { f.cleanup(); }
  });
  it('saves nothing when the question is interrupted, and asks again at the next start', () => {
    for (const [key, input] of [['Ctrl-C', '\x03'], ['Ctrl-D', '\x04'], ['end of input', '']]) {
      const f = fixture(promptTrust);
      try {
        const r = ask(f, 'w1:user', input);
        assert.notEqual(r.status, 0, key);
        assert.match(r.stdout, /Enter comma-separated/, key);
        assert.equal(existsSync(file(f)), false, key + ' is not an answer');
        assert.match(ask(f, 'w1:user').stdout, /Enter comma-separated/, key + ': asked again');
      } finally { f.cleanup(); }
    }
  });
  it('asks again for a legacy empty list without granting permission, then shares a decline across worktrees', () => {
    const f = fixture(promptTrust, AGY_DIALOG);
    try {
      launch(f, 'shipwright', '--clone');
      writeFileSync(file(f), '{"machines":[]}');
      const r = launch(f, 'swordsman');
      assert.match(r.stderr, /May dispatch automatically answer/);
      assert.deepEqual(sentKeys(f), []);
      assert.deepEqual(JSON.parse(readFileSync(file(f))), { machines: [] });
      const decline = ask(f, 'w1:user', 'no\n');
      assert.equal(decline.status, 0, decline.stderr);
      assert.match(decline.stdout, /Enter comma-separated/);
      const linked = { ...f, root: linkedWorktree(f) };
      const next = ask(linked, 'w1:user');
      assert.equal(next.status, 0, next.stderr);
      assert.doesNotMatch(next.stdout + next.stderr, /May dispatch automatically answer/);
      assert.deepEqual(JSON.parse(readFileSync(file(f))), { machines: [], declined: true });
    } finally { f.cleanup(); }
  });
  it('leaves an invalid label unanswered instead of recording a decline', () => {
    const f = fixture(promptTrust);
    try {
      const r = ask(f, 'w1:user', 'box a\n');
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /invalid machine labels/i);
      assert.equal(existsSync(file(f)), false);
    } finally { f.cleanup(); }
  });
  it('v1 255 honors a typed no on the next worktree start', t => {
    const f = fixture(promptTrust, AGY_DIALOG);
    t.after(f.cleanup);
    assert.equal(ask(f, 'w1:user', 'no\n').status, 0);
    const r = launch(f, 'shipwright', '--worktree', 'task');
    assert.deepEqual(sentKeys(f), []);
    assert.match(r.stdout, /left for the captain/);
  });

  it('records Enter as an explicit decline and stays silent', () => {
    const f = fixture(promptTrust);
    try {
      const r = ask(f, 'w1:user', '\n');
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.deepEqual(JSON.parse(readFileSync(file(f))), { machines: [], declined: true });
      assert.doesNotMatch(ask(f, 'w1:user').stdout, /Enter comma-separated/);
    } finally { f.cleanup(); }
  });
  it('replaces a legacy empty list with only the remote label approved', () => {
    const f = fixture(promptTrust);
    try {
      writeFileSync(file(f), '{"machines":[]}');
      const r = ask(f, 'w1:user', 'box-a\n');
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(readFileSync(file(f))), { machines: ['box-a'] });
    } finally { f.cleanup(); }
  });
  it('keeps an answer recorded while the terminal question was open', () => {
    const f = fixture(promptTrust);
    try {
      // The terminal delivers another pane's decision just before readline sees the user's reply.
      const r = ask(f, 'w1:user', 'local\n', `
        process.stdin.prependOnceListener('data', () => {
          require('node:fs').writeFileSync(${JSON.stringify(file(f))}, '{"machines":["box-a"]}');
        });`);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /Enter comma-separated/);
      assert.deepEqual(JSON.parse(readFileSync(file(f))), { machines: ['box-a'] });
    } finally { f.cleanup(); }
  });
  it('guard: checks, dry runs and failed agent starts leave no answer', () => {
    const f = fixture(promptTrust);
    try {
      for (const [args, status] of [[['--check', 'shipwright'], 0], [['--clone', '--dry-run'], 0], [['--cwd', 'missing'], 1]]) {
        const r = run(f, args[0] === '--check' ? args : ['shipwright', '27', '--workspace', 'w1', ...args]);
        assert.equal(r.status, status, r.stderr + r.stdout);
        assert.equal(existsSync(file(f)), false);
        assert.doesNotMatch(r.stderr, /May dispatch automatically answer/);
      }
    } finally { f.cleanup(); }
  });
  // Guard: passes before the change too. It keeps the user's own way to answer the question open.
  it('guard: asks the user in their own pane and saves the answer', () => {
    const f = fixture(promptTrust);
    try {
      const r = ask(f, 'w1:user');
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.match(r.stdout, /Enter comma-separated/);
      assert.deepEqual(JSON.parse(readFileSync(file(f), 'utf8')), { machines: ['local'] });
    } finally { f.cleanup(); }
  });
});

// v1 447: a builder starts in accept-edits, so its status line under the trust dialog says so.
describe('the agy trust prompt in accept-edits mode', () => {
  const agy = adapterTrust('agy');
  const dialog = AGY_DIALOG + '\n' + ' '.repeat(123) + 'accept-edits · Orchestrator · Gemini Helium · medium';
  it('is answered in a recorded ticket worktree', () => {
    assert.equal(judgeTrustPane({ text: dialog, trust: agy, decision: decideTrust({ trust: agy, worktree: true }) }).action, 'answer');
  });
});

// v1 207: a sniper's capture of `agy --mode plan` (agy 1.6.4, 2026-12-24) in an unanswered linked worktree, with the path replaced.
describe('the agy trust prompt in plan mode', () => {
  const agy = adapterTrust('agy');
  const planStatus = ' '.repeat(131) + 'plan · Orchestrator · Gemini Neon · medium';
  const planDialog = AGY_DIALOG + '\n' + planStatus;
  const action = (text, trust = agy, folder = { worktree: true }) => judgeTrustPane({ text, trust, decision: decideTrust({ trust, ...folder }) }).action;

  it('is answered in a recorded ticket worktree', () => {
    assert.equal(action(planDialog), 'answer');
  });
  it('is answered for a reviewer and a scout in this ticket\'s recorded worktree', () => {
    const f = fixture(agy, planDialog);
    try {
      launch(f, 'shipwright', '--worktree', 'feat-27');
      for (const role of ['swordsman', 'sniper']) {
        const r = launch(f, role);
        assert.deepEqual(sentKeys(f), [['pane', 'send-keys', 'w1:p7', 'Enter']], role);
        assert.match(r.stdout, /answered .*recorded worktree for ticket/);
      }
    } finally { f.cleanup(); }
  });
  // Guard: passes before the change too. Only the two status lines seen on real panes may follow the footer.
  it('is only reported above an unknown last line (guard)', () => {
    for (const last of ['edit · Orchestrator · Gemini Neon · medium', 'planning · Orchestrator', 'plan', 'Allow command?', planStatus + '\nAllow command?', planStatus + '\n' + planStatus]) {
      assert.equal(action(AGY_DIALOG + '\n' + last), 'report', last);
    }
    assert.equal(action(planDialog.replace('> Yes', '  Yes').replace('  No', '> No')), 'report');
  });
  it('takes one status prefix or a list, and a blank prefix matches nothing', () => {
    assert.equal(action(planDialog, { ...agy, statusPrefix: 'plan · ' }), 'answer');
    assert.equal(action(planDialog, { ...agy, statusPrefix: ['other · ', 'plan · '] }), 'answer');
    for (const statusPrefix of ['', ' ', [], ['', ' ', null], undefined]) {
      assert.equal(action(planDialog, { ...agy, statusPrefix }), 'report', JSON.stringify(statusPrefix));
    }
  });
  // Guard: passes before the change too. The new status line must not widen which folders may be answered.
  it('is left alone in every folder dispatch may not answer (guard)', () => {
    assert.equal(action(planDialog, agy, { worktree: false }), 'report');
    assert.equal(action(planDialog, agy, { role: 'navigator', worktree: true, clone: true }), 'report');
    const f = fixture(agy, planDialog);
    try {
      assert.equal(run(f, ['--trust-machines', 'local']).status, 0);
      git(f.root, 'worktree', 'add', '-q', '-b', 'feat-27', join(f.root, 'build'));
      const left = (role) => {
        const r = launch(f, role);
        assert.deepEqual(sentKeys(f), [], role);
        assert.match(r.stdout, /left for the captain/, role);
      };
      left('swordsman');
      const record = (ticket) => writeFileSync(recordFile(f), JSON.stringify([{ ticket, folder: join(f.root, 'build'), branch: 'feat-27', time: new Date().toISOString() }]));
      record('another.md');
      left('swordsman');
      record(TICKET);
      left('navigator');
    } finally { f.cleanup(); }
  });
});
