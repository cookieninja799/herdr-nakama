import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildPrompt } from '../kit/scripts/dispatch-core.mjs';
import { parseConfig } from '../kit/scripts/guardrail-config.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');

// Invented for this suite. Never a line from a private persona file.
const VOICE_LINE = 'Voice: Speaks in short shipyard orders and ends with a horn blast.';
const VOICE_TEXT = 'Speaks in short shipyard orders and ends with a horn blast.';
const FIRST_REPLY = 'Make your first reply in this voice; done lines, commits and ticket comments stay plain.';

const PATH_PROMPT = 'You are the sniper, started as ticket-27. Read your role card at docs/agents/roles/sniper.md, then read your brief at /b/x.md and do what it says. Run what the sandbox allows, do not ask to run anything outside it, and name each skipped check and why in your done line. If the commit hook cannot run, leave the work staged and say so in the done line. Never skip the hook. If the order is unclear, not possible or a bad plan, stop and return `NEEDS` with the reason and a suggested fix, as the \'Push back\' rule under Calls in the roles README says. End your report with one done line: "DONE sniper ticket-27: <one line>" or "NEEDS sniper ticket-27: <question>".';
const TEXT_PROMPT = 'You are the sniper, started as ticket-27. Read your role card at docs/agents/roles/sniper.md, then do what your brief says. Your brief:\nDo the thing.\n(end of brief) Run what the sandbox allows, do not ask to run anything outside it, and name each skipped check and why in your done line. If the commit hook cannot run, leave the work staged and say so in the done line. Never skip the hook. If the order is unclear, not possible or a bad plan, stop and return `NEEDS` with the reason and a suggested fix, as the \'Push back\' rule under Calls in the roles README says. End your report with one done line: "DONE sniper ticket-27: <one line>" or "NEEDS sniper ticket-27: <question>".';

const stub = {
  harness: 'stub-harness', name: 'Stub', subagents: false,
  start: { command: 'node', args: ['--model', '{model}', '{prompt}'] },
  instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks',
  trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'],
};
const row = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
const staffing = {
  roles: {
    navigator: [row], helmsman: [row], shipwright: [row], sniper: [row],
    swordsman: [{ harness: 'stub-harness', model: 'stub-2', provider: 'otherco', rung: 'trial', reviews: ['stubco'], when: 'x' }],
    musician: [row], doctor: [row], cook: [row], archaeologist: [row],
  },
  calls: { navigator: ['sniper'], helmsman: ['sniper'], shipwright: ['sniper'] },
};

function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

function fixture() {
  const root = makeTempRoot('nakama-voice-');
  git(root, 'init', '-q');
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  const log = join(root, '..', `${root.split('/').pop()}-herdr.log`);
  const bin = join(root, '..', `${root.split('/').pop()}-herdr.mjs`);
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const ws = a[a.indexOf('--workspace') + 1] ?? 'w1';
if (a[0] === 'tab' && a[1] === 'create') console.log(JSON.stringify({ result: { tab: { tab_id: ws + ':t7' }, root_pane: { pane_id: ws + ':p7' } } }));
else if (a[0] === 'agent' && a[1] === 'get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, bin, log };
}

function run(f, argv, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, ...extraEnv },
  });
}

function dryPrompt(f) {
  const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).command;
}

describe('buildPrompt voice (ticket 54)', () => {
  it('with no voice argument, the prompt is byte-identical for a brief path and for brief text', () => {
    assert.equal(buildPrompt({ role: 'sniper', name: 'ticket-27', briefPath: '/b/x.md' }), PATH_PROMPT);
    assert.equal(buildPrompt({ role: 'sniper', name: 'ticket-27', briefText: 'Do the thing.' }), TEXT_PROMPT);
    assert.equal(buildPrompt({ role: 'sniper', name: 'ticket-27', briefPath: '/b/x.md', voice: undefined }), PATH_PROMPT);
    assert.equal(buildPrompt({ role: 'sniper', name: 'ticket-27', briefText: 'Do the thing.', voice: undefined }), TEXT_PROMPT);
  });

  it('with a Voice line, the prompt holds that line and the first-reply sentence before the role card', () => {
    const p = buildPrompt({ role: 'sniper', name: 'ticket-27', briefPath: '/b/x.md', voice: VOICE_LINE });
    const voiceAt = p.indexOf(VOICE_LINE);
    const sentenceAt = p.indexOf(FIRST_REPLY);
    const cardAt = p.indexOf('Read your role card');
    assert.ok(voiceAt > -1, 'Voice line missing');
    assert.ok(sentenceAt > -1, 'first-reply sentence missing');
    assert.ok(p.includes(`Your voice: ${VOICE_TEXT}`), 'generic Your voice sentence missing');
    assert.ok(cardAt > -1, 'role-card sentence missing');
    assert.ok(voiceAt < cardAt, 'Voice line is not before the role card');
    assert.ok(sentenceAt < cardAt, 'first-reply sentence is not before the role card');
    assert.ok(voiceAt < sentenceAt, 'Voice line is not before the first-reply sentence');
    assert.match(p, /done lines, commits and ticket comments stay plain/);
  });
});

describe('parseConfig personas_dir (ticket 54)', () => {
  it('reads personas_dir from the config text', () => {
    assert.equal(parseConfig('personas_dir=crew/voices\n').personas_dir, 'crew/voices');
  });

  it('leaves the older parseConfig defaults in place', () => {
    const c = parseConfig('# check_command=nope\n');
    assert.equal(c.check_command, '');
    assert.equal(c.main_branch, 'main');
    assert.equal(c.plans_dir, 'docs/plans');
  });
});

describe('dispatch reads a persona file (ticket 54)', () => {
  it('with no persona file, the dry-run prompt has no Voice line', () => {
    const f = fixture();
    const command = dryPrompt(f);
    assert.equal(command.includes('Voice:'), false);
    assert.equal(command.includes(FIRST_REPLY), false);
    assert.match(command, /Read your role card/);
  });

  it('with a persona file under the default folder, the dry-run prompt carries the invented Voice line first', () => {
    const f = fixture();
    mkdirSync(join(f.root, 'private/personas'), { recursive: true });
    writeFileSync(join(f.root, 'private/personas/sniper.md'), `# Sniper\n${VOICE_LINE}\n`);
    const command = dryPrompt(f);
    const voiceAt = command.indexOf(VOICE_LINE);
    const sentenceAt = command.indexOf(FIRST_REPLY);
    const cardAt = command.indexOf('Read your role card');
    assert.ok(voiceAt > -1, command);
    assert.ok(sentenceAt > -1, command);
    assert.ok(voiceAt < cardAt && sentenceAt < cardAt, command);
  });

  it('personas_dir in .nakama.conf is the folder that is read', () => {
    const f = fixture();
    writeFileSync(join(f.root, '.nakama.conf'), 'personas_dir=crew/voices\n');
    mkdirSync(join(f.root, 'crew/voices'), { recursive: true });
    writeFileSync(join(f.root, 'crew/voices/sniper.md'), `${VOICE_LINE}\n`);
    mkdirSync(join(f.root, 'private/personas'), { recursive: true });
    writeFileSync(join(f.root, 'private/personas/sniper.md'), 'Voice: This default-folder line must not be used.\n');
    const command = dryPrompt(f);
    assert.ok(command.includes(VOICE_LINE), command);
    assert.equal(command.includes('This default-folder line must not be used.'), false);
  });

  it('a persona file with no Voice line leaves the prompt unchanged', () => {
    const f = fixture();
    const before = dryPrompt(f);
    mkdirSync(join(f.root, 'private/personas'), { recursive: true });
    writeFileSync(join(f.root, 'private/personas/sniper.md'), '# Sniper\nNickname: none\n');
    assert.equal(dryPrompt(f), before);
  });

  it('an unreadable persona file leaves the prompt unchanged', () => {
    const f = fixture();
    const before = dryPrompt(f);
    mkdirSync(join(f.root, 'private/personas'), { recursive: true });
    const file = join(f.root, 'private/personas/sniper.md');
    writeFileSync(file, `${VOICE_LINE}\n`);
    chmodSync(file, 0);
    try {
      assert.equal(dryPrompt(f), before);
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it('a missing personas folder leaves the prompt unchanged', () => {
    const f = fixture();
    writeFileSync(join(f.root, '.nakama.conf'), 'personas_dir=no/such/folder\n');
    const command = dryPrompt(f);
    assert.equal(command.includes('Voice:'), false);
    assert.match(command, /Read your role card/);
  });

  it('a start does not write the voice text into the call log', () => {
    const f = fixture();
    mkdirSync(join(f.root, 'private/personas'), { recursive: true });
    writeFileSync(join(f.root, 'private/personas/sniper.md'), `${VOICE_LINE}\n`);
    const r = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    const log = readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8');
    assert.equal(log.includes(VOICE_TEXT), false);
    assert.equal(log.includes('Voice:'), false);
    const herdrLog = existsSync(f.log) ? readFileSync(f.log, 'utf8') : '';
    assert.ok(herdrLog.includes(VOICE_LINE), 'the start command should still carry the voice');
  });
});

describe('dispatch.md names the persona voice (ticket 54)', () => {
  it('says in the What it does section that a persona file adds the voice, where it is read, and the config key', () => {
    const doc = readFileSync(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
    const start = doc.indexOf('## What it does');
    const end = doc.indexOf('## Names and layout');
    const section = doc.slice(start, end);
    assert.match(section, /persona/i);
    assert.match(section, /personas_dir/);
    assert.match(section, /private\/personas/);
    assert.match(section, /Voice:/);
    for (const word of ['claude', 'grok', 'codex', 'gemini', 'cursor', 'anthropic', 'openai', 'franky', 'usopp', 'zoro']) {
      assert.equal(section.toLowerCase().includes(word), false, `dispatch.md What it does names ${word}`);
    }
  });
});
