import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  probeCheckout, parseDispatchArgs, validateDispatchArgs, selectRow, resolveWorkspace, buildPrompt, buildBrief,
  buildStartCommand, buildHeadlessCommand, adapterDirFor, shellLine, shellQuote, paneLabel, defaultName, ticketNumber, checkRow,
  adapterProblems, paneInWorkspace, readTabCreate, herdr, decideCall, paneEnv, paneCaller, MAX_DEPTH, SLICE_FLOOR,
} from '../kit/scripts/dispatch-core.mjs';
import { validateAdapter } from '../scripts/adapter.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot, makeTempDir } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');

const claude = JSON.parse(readFileSync(join(KIT, 'adapters/claude-code/adapter.json'), 'utf8'));
const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'] };

const staffing = {
  roles: {
    navigator: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'trusted', when: 'x' }],
    sniper: [
      { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' },
      { harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x' },
    ],
    swordsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', reviews: ['stubco'], when: 'x' },
      { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', reviews: ['anthropic'], when: 'x' }],
    cook: [{ harness: 'claude-code', model: 'haiku', provider: 'anthropic', rung: 'supervised', when: 'x' }],
    doctor: [{ harness: 'claude-code', model: 'opus', provider: 'anthropic', rung: 'standard', when: 'x' }],
    archaeologist: [{ harness: 'missing-harness', model: 'm', provider: 'anthropic', rung: 'trial', when: 'x' }],
    helmsman: [{ harness: 'claude-code', model: 'sonnet', provider: 'anthropic', rung: 'standard', when: 'x' }],
    shipwright: [{ harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' }],
    musician: [{ harness: 'claude-code', model: 'haiku', provider: 'anthropic', rung: 'supervised', when: 'x' }],
  },
  calls: {
    navigator: ['helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'],
    helmsman: ['shipwright', 'sniper'],
    shipwright: ['sniper', 'doctor'],
    sniper: ['doctor'],
    archaeologist: ['archaeologist'],
  },
};

describe('dispatch core (pure)', () => {
  it('parses args', () => {
    const a = parseDispatchArgs(['sniper', '27', '--model', 'sonnet', '--dry-run', '--workspace=w2']);
    assert.equal(a.role, 'sniper');
    assert.equal(a.ticket, '27');
    assert.equal(a.model, 'sonnet');
    assert.equal(a.workspace, 'w2');
    assert.equal(a.dryRun, true);
    assert.deepEqual(validateDispatchArgs(a), []);
    assert.ok(parseDispatchArgs(['sniper', '1', '--bogus']).unknown.includes('--bogus'));
    assert.ok(parseDispatchArgs(['sniper', '1', '--row']).unknown.length > 0);
    assert.match(validateDispatchArgs(parseDispatchArgs(['wizard', '1']))[0], /unknown role/);
    assert.match(validateDispatchArgs(parseDispatchArgs(['sniper']))[0], /needs a ticket/);
    assert.deepEqual(validateDispatchArgs(parseDispatchArgs(['--check'])), []);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['sniper', '1', '--row', '1', '--model', 'x'])).length > 0);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['sniper', '1', '--name', 'Bad Name'])).length > 0);
  });

  it('selects rows: default first, --row, --model, --harness, ambiguity and misses', () => {
    assert.equal(selectRow(staffing, 'sniper').row.model, 'stub-1');
    assert.equal(selectRow(staffing, 'sniper', { row: '2' }).row.model, 'sonnet');
    assert.match(selectRow(staffing, 'sniper', { row: '3' }).error, /out of range/);
    assert.equal(selectRow(staffing, 'sniper', { model: 'sonnet' }).index, 1);
    assert.equal(selectRow(staffing, 'sniper', { harness: 'stub-harness' }).index, 0);
    assert.match(selectRow(staffing, 'sniper', { model: 'nope' }).error, /no sniper row matches/);
    const two = { roles: { sniper: [staffing.roles.sniper[1], { ...staffing.roles.sniper[1], rung: 'trusted' }] } };
    assert.match(selectRow(two, 'sniper', { model: 'sonnet' }).error, /pick one with --row/);
    assert.match(selectRow({ roles: {} }, 'sniper').error, /no rows/);
  });

  it('never guesses the workspace', () => {
    assert.match(resolveWorkspace({ env: {} }).error, /--workspace/);
    assert.equal(resolveWorkspace({ flag: 'w2', env: {} }).workspace, 'w2');
    assert.equal(resolveWorkspace({ env: { HERDR_WORKSPACE_ID: 'w1' } }).workspace, 'w1');
    assert.equal(resolveWorkspace({ env: { HERDR_PANE_ID: 'w3:p1' } }).workspace, 'w3');
    assert.equal(resolveWorkspace({ flag: 'w1', env: { HERDR_PANE_ID: 'w1:p4', HERDR_WORKSPACE_ID: 'w1' } }).workspace, 'w1');
    assert.match(resolveWorkspace({ flag: 'w2', env: { HERDR_WORKSPACE_ID: 'w1' } }).error, /ambiguous/);
    assert.match(resolveWorkspace({ env: { HERDR_WORKSPACE_ID: 'w1', HERDR_PANE_ID: 'w2:p1' } }).error, /ambiguous/);
    assert.match(resolveWorkspace({ flag: 'w1; rm' }).error, /not a valid/);
    assert.equal(resolveWorkspace({ env: { HERDR_PANE_ID: 'nocolon' } }).error !== undefined, true);
    assert.equal(paneInWorkspace('w1:p9', 'w1'), true);
    assert.equal(paneInWorkspace('w2:p9', 'w1'), false);
  });

  it('builds prompt, brief, label, names', () => {
    const p = buildPrompt({ role: 'sniper', name: 'ticket-27', briefPath: '/b/x.md' });
    assert.match(p, /docs\/agents\/roles\/sniper\.md/);
    assert.match(p, /\/b\/x\.md/);
    assert.match(p, /DONE sniper ticket-27/);
    assert.match(buildBrief({ role: 'sniper', ticketPath: 'docs/plans/f/issues/27-d.md', branch: 'b' }), /Ticket: docs\/plans\/f\/issues\/27-d\.md, on branch b\./);
    assert.equal(paneLabel({ name: 'ticket-27', role: 'sniper', row: staffing.roles.sniper[0] }), 'ticket-27 sniper stub-1 trial');
    assert.equal(defaultName({ ticket: 'docs/plans/f/issues/27-dispatch.md', role: 'sniper' }), 'ticket-27');
    assert.equal(defaultName({ name: 'x', role: 'sniper' }), 'x');
    assert.equal(defaultName({ ticket: 'notes.md', role: 'cook' }), 'cook');
    assert.equal(ticketNumber('27'), '27');
  });

  it('only build roles get the sandbox instruction once, with and without --brief', () => {
    const instruction = 'Run what the sandbox allows, do not ask to run anything outside it, and name each skipped check and why in your done line. If the commit hook cannot run, leave the work staged and say so in the done line. Never skip the hook.';
    const builders = ['shipwright', 'sniper', 'musician', 'doctor', 'cook'];
    for (const role of [...builders, 'navigator', 'helmsman', 'archaeologist', 'swordsman']) {
      for (const extra of [[], ['Caller: helmsman (depth 0); this call is at depth 1.']]) {
        const prompt = buildPrompt({ role, name: 'n', briefPath: '/b/x.md', extra });
        const form = extra.length ? 'with --brief' : 'without --brief';
        if (builders.includes(role)) {
          assert.equal(prompt.split(instruction).length - 1, 1, `${role} ${form}`);
        } else {
          assert.doesNotMatch(prompt, /sandbox/i, `${role} ${form}`);
        }
      }
    }
  });

  it('start prompt points at the Push back rule in every form, before the done line', () => {
    const forms = {
      path: buildPrompt({ role: 'shipwright', name: 'n', briefPath: '/b/x.md', extra: ['Caller: helmsman (depth 0); this call is at depth 1.'] }),
      inline: buildPrompt({ role: 'shipwright', name: 'n', briefText: 'Do the thing.' }),
      swordsman: buildPrompt({ role: 'swordsman', name: 'n', briefPath: '/b/x.md' }),
      swordsmanInline: buildPrompt({ role: 'swordsman', name: 'n', briefText: 'Review it.' }),
    };
    for (const [form, p] of Object.entries(forms)) {
      const i = p.indexOf('unclear, not possible or a bad plan');
      assert.ok(i > -1, `${form}: pointer missing`);
      assert.match(p, /return `?NEEDS`? with the reason and a suggested fix/, form);
      assert.match(p, /'Push back' rule under Calls in the roles README/, form);
      assert.ok(i < p.indexOf('End your report'), `${form}: pointer after the done line`);
      assert.ok(i > p.indexOf('Read your role card'), `${form}: pointer before the brief`);
    }
    assert.ok(forms.path.indexOf('Turn slice') === -1 && forms.path.indexOf('depth 1.') < forms.path.indexOf('unclear, not possible'), 'pointer after the call lines');
    assert.ok(forms.inline.indexOf('(end of brief)') < forms.inline.indexOf('unclear, not possible'), 'pointer after the inline brief');
  });

  it('keeps the done-line sentences unchanged and the pointer free of quotes and harness names', () => {
    const w = buildPrompt({ role: 'swordsman', name: 'n', briefPath: '/b' });
    assert.ok(w.endsWith('End your report with one done line, where <sha> is the head you reviewed: "DONE swordsman n: PASS <sha>" or "DONE swordsman n: FAIL <sha>: <finding count>" or "NEEDS swordsman n: <question>".'));
    const o = buildPrompt({ role: 'cook', name: 'c', briefPath: '/b' });
    assert.ok(o.endsWith('End your report with one done line: "DONE cook c: <one line>" or "NEEDS cook c: <question>".'));
    const start = o.indexOf('If the order'), end = o.indexOf('End your report');
    const pointer = o.slice(start, end);
    assert.ok(pointer.length > 0 && !pointer.includes('"'), 'pointer has a double quote');
    for (const word of ['claude', 'grok', 'codex', 'gemini', 'cursor', 'anthropic', 'openai', 'sonnet', 'opus', 'haiku']) {
      assert.ok(!pointer.toLowerCase().includes(word), `pointer names ${word}`);
    }
  });

  it('builds the start command from the adapter and quotes it', () => {
    const c = buildStartCommand(claude, { model: 'sonnet' }, "do 'it'", 'shipwright', 'scripts/adapters');
    assert.deepEqual(c, { command: 'claude', args: ['--model', 'sonnet', '--settings', 'scripts/adapters/claude-code/statusline-settings.json', "do 'it'"] });
    assert.equal(shellLine(c), `'claude' '--model' 'sonnet' '--settings' 'scripts/adapters/claude-code/statusline-settings.json' 'do '\\''it'\\'''`);
    assert.equal(shellQuote('a b'), "'a b'");
  });

  it('checks rows: ok, missing adapter, bad adapter, command not on PATH', () => {
    const row = staffing.roles.sniper[0];
    assert.deepEqual(checkRow(row, stub, true), []);
    assert.match(checkRow(row, null, true)[0], /no adapter for harness stub-harness/);
    assert.match(checkRow(row, { ...stub, start: { command: 'node', args: ['{model}'] } }, true)[0], /\{prompt\}/);
    assert.match(checkRow(row, { ...stub, harness: 'other' }, true)[0], /adapter says harness other/);
    assert.match(checkRow(row, stub, false)[0], /not on PATH/);
  });

  it('agrees with the adapter contract validator on start fields', () => {
    const bad = [{ ...stub, start: { command: '', args: [] } }, { ...stub, start: { command: 'x', args: ['{model}'] } }, { ...stub, start: undefined }];
    for (const a of [stub, claude, ...bad]) {
      assert.equal(adapterProblems(a).length === 0, validateAdapter(a).filter((e) => /start/.test(e)).length === 0);
    }
  });

  it('both validators report a missing subagents field, naming it', () => {
    const { subagents, ...without } = stub;
    assert.ok(validateAdapter(without).some((e) => /subagents/.test(e)));
    assert.ok(adapterProblems(without).some((e) => /subagents/.test(e)));
    assert.ok(checkRow(staffing.roles.sniper[0], without, true).some((e) => /subagents/.test(e)));
    for (const v of ['true', 1, null]) {
      assert.ok(validateAdapter({ ...stub, subagents: v }).some((e) => /subagents/.test(e)));
      assert.ok(adapterProblems({ ...stub, subagents: v }).some((e) => /subagents/.test(e)));
    }
    for (const v of [true, false]) {
      assert.deepEqual(validateAdapter({ ...stub, subagents: v }), []);
      assert.deepEqual(adapterProblems({ ...stub, subagents: v }), []);
    }
  });

  it('reads tab create output', () => {
    assert.deepEqual(readTabCreate('{"result":{"tab":{"tab_id":"w1:t2"},"root_pane":{"pane_id":"w1:p5"}}}'), { tab: 'w1:t2', pane: 'w1:p5' });
    assert.equal(readTabCreate('nope'), null);
    assert.ok(herdr.tabCreate({ workspace: 'w1', cwd: '/x', label: 'l' }).includes('--workspace'));
  });

  it('names no harness in the core module', () => {
    const src = readFileSync(join(KIT, 'scripts/dispatch-core.mjs'), 'utf8');
    for (const word of ['claude', 'grok', 'codex', 'gemini', 'cursor', 'anthropic', 'openai']) {
      assert.ok(!src.toLowerCase().includes(word), `core names ${word}`);
    }
  });
});

// Seam 1: a fixture repo and a stub herdr command.
function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

function fixture(staff = staffing) {
  const root = makeTempRoot('nakama-dispatch-');
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/work'); // the default branch differs by machine
  mkdirSync(join(root, 'docs/agents/adapters/claude-code'), { recursive: true });
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staff));
  writeFileSync(join(root, 'docs/agents/adapters/claude-code/adapter.json'), JSON.stringify(claude));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  const log = join(root, '..', `${root.split('/').pop()}-herdr.log`);
  const bin = join(root, '..', `${root.split('/').pop()}-herdr.mjs`);
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync } from 'node:fs';
const a = process.argv.slice(2);
if (a[0] === '--machine') a.splice(0, 2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
if (a[0] === 'pane' && a[1] === 'run' && process.env.STUB_RUN_ERROR) {
  const marker = process.argv[1] + '.refused';
  if (!process.env.STUB_REFUSE_ONCE || !existsSync(marker)) {
    appendFileSync(marker, '1');
    console.error(process.env.STUB_RUN_ERROR);
    process.exit(1);
  }
}
const ws = a[a.indexOf('--workspace') + 1] ?? 'w1';
if (a[0] === 'machine' && a[1] === 'list') process.stdout.write(process.env.STUB_MACHINES ?? '');
else if (a[0] === 'pane' && a[1] === 'list') console.log(JSON.stringify({ result: { panes: [] } }));
else if (a[0] === 'tab' && a[1] === 'create') console.log(JSON.stringify({ result: { tab: { tab_id: ws + ':t7' }, root_pane: { pane_id: process.env.STUB_PANE_WS ? process.env.STUB_PANE_WS + ':p7' : ws + ':p7' } } }));
else if (a[0] === 'agent' && a[1] === 'get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, bin, log };
}

/** The brief a start's prompt names. */
const briefIn = (text) => text.match(/read your brief at (.+?\.md)/i)?.[1];

function run(f, argv, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
  return spawnSync('node', [DISPATCH, ...argv], {
    encoding: 'utf8', cwd: f.root,
    env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_TRUST_WAIT_MS: '100', ...extraEnv },
  });
}
describe('default review brief', () => {
  it('refuses a default review on the configured main branch before starting a pane', () => {
    const f = fixture();
    writeFileSync(join(f.root, '.nakama.conf'), 'main_branch=trunk\n');
    git(f.root, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    git(f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--allow-empty', '-qm', 'base');
    const args = ['swordsman', '27', '--workspace', 'w1', '--row', '2'];
    const refused = run(f, args);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /trunk.*--cwd.*--brief/);
    assert.equal(existsSync(join(f.root, '.git', 'briefs')), false);
    assert.deepEqual(calls(f), []);
    writeFileSync(join(f.root, 'custom.md'), 'Review the previous commit.');
    const custom = run(f, [...args, '--brief', 'custom.md']);
    assert.equal(custom.status, 0, custom.stderr);
  });

  it('reviews a mapped primary checkout without recording a call-log branch', () => {
    const f = fixture();
    const env = { PATH: `${f.root}:${process.env.PATH}` };
    env.STUB_MACHINES = readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list.tsv'), 'utf8')
      .replaceAll('<user@host>', 'user@example.com');
    writeFileSync(join(f.root, 'ssh'), `#!/bin/sh
case "$5" in
  *--abbrev-ref*) printf '.git\\n.git\\nfeature\\n' ;;
  *) cat > copied.md && id=\${5##*briefs/}; id=\${id%.md*}; echo "<$id:/work/.git/briefs/copy.md:$id>" ;;
esac
`, { mode: 0o755 });
    const r = run(f, ['swordsman', '27', '--row', '2', '--machine', 'box-a', '--workspace', 'w1', '--cwd', '/work'], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(f.root, 'copied.md'), 'utf8'), /on branch feature/);
    const [start] = readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(start.callee, 'swordsman');
    assert.equal(start.branch, undefined);
  });

  it('writes the target branch, merge base and both axes only for the swordsman', () => {
    const f = fixture();
    writeFileSync(join(f.root, '.nakama.conf'), 'main_branch=trunk\n');
    const commit = (dir, message) => git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--allow-empty', '-qm', message);
    git(f.root, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    commit(f.root, 'trunk');
    const base = git(f.root, 'rev-parse', 'HEAD');
    const wt = join(f.root, 'wt');
    git(f.root, 'worktree', 'add', '-q', '-b', 'feature', wt);
    commit(f.root, 'trunk');
    commit(wt, 'feature');
    for (const role of ['swordsman', 'sniper']) {
      const r = run(f, [role, '27', '--workspace', 'w1', '--cwd', wt, '--row', role === 'swordsman' ? '2' : '1']);
      assert.equal(r.status, 0, r.stderr);
      const body = readFileSync(briefIn(calls(f).filter(c => c[1] === 'run').at(-1)[3]), 'utf8');
      if (role === 'sniper') assert.doesNotMatch(body, /feature|merge base|Standards|Spec/);
      else {
        assert.match(body, /on branch feature/);
        assert.ok(body.includes(base), body);
        assert.match(body, /Standards and Spec/);
      }
    }
    git(wt, 'switch', '--detach', '-q');
    const args = ['swordsman', '27', '--workspace', 'w1', '--cwd', wt, '--row', '2'];
    const refused = run(f, args);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /branch.*--brief/);
    writeFileSync(join(f.root, 'custom.md'), 'Review feature.');
    const custom = run(f, [...args, '--brief', 'custom.md']);
    assert.equal(custom.status, 0, custom.stderr);
  });
});

describe('each start keeps its own brief and output', () => {
  // Two worktrees of one repo, on branches ba and bb, so two reviewers of one ticket read different branches.
  function twoBranches(staff) {
    const f = fixture(staff);
    writeFileSync(join(f.root, '.nakama.conf'), 'main_branch=trunk\n');
    git(f.root, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    git(f.root, '-c', 'user.name=t', '-c', 'user.email=<you@example.com>', 'commit', '--allow-empty', '-qm', 'base');
    for (const b of ['ba', 'bb']) git(f.root, 'worktree', 'add', '-q', '-b', b, join(f.root, b));
    return f;
  }
  const start = (f, branch, ...more) => {
    const r = run(f, ['swordsman', '27', '--row', '2', '--workspace', 'w1', '--cwd', join(f.root, branch), ...more]);
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  const prompts = (f) => calls(f).filter(c => c[0] === 'pane' && c[1] === 'run').map(c => c[3]);

  it('two starts of one role on one ticket: two briefs, each with its own branch, each named by its own prompt', () => {
    const f = twoBranches();
    start(f, 'ba');
    start(f, 'bb');
    const [a, b] = prompts(f).map(briefIn);
    assert.notEqual(a, b);
    assert.match(readFileSync(a, 'utf8'), /on branch ba\b/);
    assert.match(readFileSync(b, 'utf8'), /on branch bb\b/);
  });

  it('a copied brief comes from its own start, not from the file a later start rewrote', () => {
    const f = twoBranches();
    const machines = readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list.tsv'), 'utf8').replaceAll('<user@host>', 'user@example.com');
    const shared = join(f.root, '.git/briefs/ticket-27-swordsman.md');
    writeFileSync(join(f.root, 'ssh'), `#!/bin/sh
case "$5" in
  *--abbrev-ref*) printf '.git\\n.git\\nba\\n' ;;
  *) cat > copied.md && id=\${5##*briefs/}; id=\${id%.md*}; echo "<$id:/work/.git/briefs/copy.md:$id>" ;;
esac
`, { mode: 0o755 });
    // Herdr is asked for the panes after the brief is written and before it is copied: the other start writes then.
    writeFileSync(f.bin, readFileSync(f.bin, 'utf8').replace("const ws =", `if (a[0] === 'pane' && a[1] === 'list' && existsSync(${JSON.stringify(shared)})) appendFileSync(${JSON.stringify(shared)}, 'on branch bb');\nconst ws =`));
    const r = run(f, ['swordsman', '27', '--row', '2', '--machine', 'box-a', '--workspace', 'w1', '--cwd', '/work'],
      { PATH: `${f.root}:${process.env.PATH}`, STUB_MACHINES: machines });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(shared, 'utf8'), /on branch bb/, 'the other start got in between');
    const copied = readFileSync(join(f.root, 'copied.md'), 'utf8');
    assert.match(copied, /on branch ba\b/);
    assert.doesNotMatch(copied, /on branch bb/);
  });

  it('a start with session settings leaves a hand-written <name>-<role>.md and gives the harness the default brief', () => {
    const staff = structuredClone(staffing);
    staff.roles.sniper = [{ ...staff.roles.sniper[0], harness: 'agy', provider: 'google' }];
    const f = fixture(staff);
    cpSync(join(KIT, 'adapters/agy'), join(f.root, 'docs/agents/adapters/agy'), { recursive: true });
    const file = join(f.root, 'docs/agents/adapters/agy/adapter.json');
    const adapter = JSON.parse(readFileSync(file, 'utf8'));
    assert.ok(adapter.sessionSettings, 'the adapter still has session settings');
    delete adapter.userRules;
    writeFileSync(file, JSON.stringify(adapter));
    const mine = join(f.root, '.git/briefs/ticket-27-sniper.md');
    mkdirSync(join(f.root, '.git/briefs'), { recursive: true });
    writeFileSync(mine, 'Written by hand.\n');
    const r = run(f, ['sniper', '27', '--workspace', 'w1'], { ...stubBin(f, ['agy']), HOME: makeTempRoot('nakama-home-') });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(mine, 'utf8'), 'Written by hand.\n');
    const given = briefIn(prompts(f)[0]);
    assert.notEqual(given, mine);
    assert.match(readFileSync(given, 'utf8'), /You are the sniper/);
  });

  it('two dry runs of one start print the same thing, with a placeholder for the call id', () => {
    const f = twoBranches();
    const [a, b] = [start(f, 'ba', '--dry-run'), start(f, 'ba', '--dry-run')].map(r => r.stdout);
    assert.equal(a, b);
    assert.match(JSON.parse(a).brief, /\/ticket-27-<call id>-swordsman\.md$/);
    assert.equal(existsSync(join(f.root, '.git/briefs')), false);
  });

  it('guard: a brief passed with --brief is read where it is, and no copy is made', () => {
    const f = twoBranches();
    const mine = join(f.root, 'mine.md');
    writeFileSync(mine, 'Mine.\n');
    start(f, 'ba', '--brief', mine);
    assert.equal(briefIn(prompts(f)[0]), mine);
    assert.equal(readFileSync(mine, 'utf8'), 'Mine.\n');
    assert.equal(existsSync(join(f.root, '.git/briefs')), false);
  });

  function headlessFixture(answer) {
    const staff = structuredClone(staffing);
    staff.roles.swordsman[1].headless = true;
    const f = twoBranches(staff);
    const harness = join(f.root, 'answer.mjs');
    writeFileSync(harness, answer);
    writeFileSync(join(f.root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify({ ...stub, toolSets: { 'review-headless': {
      headless: true, reason: 'structured review output', args: [harness, '{model}', '{prompt}'],
      output: { answer: ['result'], errorFlags: ['is_error'], denials: ['permission_denials'] },
    } } }));
    return f;
  }
  const ANSWER = 'console.log(JSON.stringify({ result: process.cwd(), permission_denials: [] }));\n';

  it('a successful headless review refreshes without any Herdr command', () => {
    const f = headlessFixture(ANSWER);
    const r = run(f, ['swordsman', '27', '--row', '2', '--workspace', 'w1', '--cwd', join(f.root, 'ba')], { CREW_BOARD_HERDR: f.bin });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(f.root, '.git/calls.jsonl'), 'utf8'), /headless:/);
    assert.ok(existsSync(join(f.root, '.git/crew-snapshot.json')));
    assert.equal(existsSync(f.log), false);
  });

  it('a headless run keeps the output another run wrote while it worked', () => {
    const f = headlessFixture('');
    const plain = join(f.root, '.git/briefs/ticket-27-swordsman.out');
    writeFileSync(join(f.root, 'answer.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(plain)}, 'the other run');\n${ANSWER}`);
    start(f, 'ba');
    assert.equal(readFileSync(plain, 'utf8'), 'the other run');
    const own = JSON.parse(readFileSync(join(f.root, '.git/calls.jsonl'), 'utf8')).result.replace('headless: ', '');
    assert.match(readFileSync(own, 'utf8'), /\/ba"/);
  });

  for (const attempt of [[], ['--attempt', '2']]) {
    it(`two headless runs of one role on one ticket keep both outputs${attempt.length ? ', with the same --attempt too' : ''}`, () => {
      const f = headlessFixture(ANSWER);
      const preview = () => JSON.parse(start(f, 'ba', '--dry-run', ...attempt).stdout).output;
      const first = preview();
      start(f, 'ba', ...attempt);
      assert.notEqual(preview(), first, 'a dry run never names a file that is taken');
      start(f, 'bb', ...attempt);
      const outs = readFileSync(join(f.root, '.git/calls.jsonl'), 'utf8').trim().split('\n')
        .map(l => JSON.parse(l).result.replace('headless: ', ''));
      assert.equal(outs.length, 2);
      assert.equal(outs[0], first);
      assert.match(readFileSync(outs[0], 'utf8'), /\/ba"/);
      assert.match(readFileSync(outs[1], 'utf8'), /\/bb"/);
    });
  }
});

describe('same-model review advice', () => {
  it('starts the chosen model and names the independent row', () => {
    const f = fixture();
    writeFileSync(join(f.root, '.git', 'calls.jsonl'), JSON.stringify({ id: 'b1', time: 't', caller: 'navigator', callee: 'shipwright', ticket: '27', depth: 0, turns: null, result: 'DONE shipwright x: shipped', model: 'sonnet', provider: 'anthropic' }) + '\n');
    const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--caller', 'navigator', '--row', '1'], stubBin(f, ['claude']));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /warning: .*sonnet.*same model.*--row 2.*stub-1/);
  });
});

// A temp folder holding a stub of each named start command, so a test never
// relies on the runner's real PATH having a harness binary (ticket 02).
function stubBin(f, commands) {
  const bin = join(f.root, '..', `${f.root.split('/').pop()}-stub-bin`);
  mkdirSync(bin, { recursive: true });
  for (const c of commands) {
    writeFileSync(join(bin, c), '#!/bin/sh\n');
    chmodSync(join(bin, c), 0o755);
  }
  return { PATH: `${bin}:${process.env.PATH}` };
}

const READS = (c) => (c[0] === 'tab' && c[1] === 'list') || (c[0] === 'agent' && c[1] === 'list') || (c[0] === 'pane' && c[1] === 'layout');
const calls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => !READS(c)) : []);

describe('checkout write probe', () => {
  it('refuses when access passes but the sandbox denies creation', () => {
    const root = makeTempRoot('nakama-probe-');
    const denied = Object.assign(new Error('write denied'), { code: 'EACCES' });
    const sandbox = { ...fs, mkdtempSync() { throw denied; } };
    sandbox.accessSync(root, fs.constants.W_OK);
    assert.throws(() => probeCheckout(sandbox, root), denied);
    assert.deepEqual(fs.readdirSync(root), []);
  });

  it('removes the empty directory even when the first removal fails', () => {
    const root = makeTempRoot('nakama-probe-');
    let attempts = 0;
    const flaky = { ...fs, rmdirSync(dir) {
      if (++attempts === 1) throw new Error('busy');
      fs.rmdirSync(dir);
    } };
    assert.throws(() => probeCheckout(flaky, root), /busy/);
    assert.deepEqual(fs.readdirSync(root), []);
  });

  it('leaves a writable checkout empty', () => {
    const root = makeTempRoot('nakama-probe-');
    probeCheckout(fs, root);
    assert.deepEqual(fs.readdirSync(root), []);
  });
});

describe('dispatch with a read-only shared checkout', () => {
  it('refuses pane and headless starts before writing a brief or call or contacting Herdr', () => {
    const staff = structuredClone(staffing);
    staff.roles.swordsman[1].headless = true;
    const f = fixture(staff);
    const review = {
      headless: true, reason: 'structured review output', args: ['{prompt}'],
      output: { answer: ['result'], errorFlags: ['is_error'], denials: ['permission_denials'] },
    };
    writeFileSync(join(f.root, 'docs/agents/adapters/stub-harness/adapter.json'),
      JSON.stringify({ ...stub, toolSets: { 'review-headless': review } }));
    chmodSync(f.root, 0o555);
    try {
      for (const args of [['sniper', '27', '--workspace', 'w1'], ['swordsman', '27', '--row', '2']]) {
        const r = run(f, args);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /shared checkout.*not writable/);
        assert.ok(r.stderr.includes(f.root), r.stderr);
        assert.ok(r.stderr.includes(`dispatch.mjs ${args.join(' ')}`), r.stderr);
        assert.equal(existsSync(join(f.root, '.git', 'briefs')), false);
        assert.equal(existsSync(join(f.root, '.git', 'calls.jsonl')), false);
        assert.equal(existsSync(f.log), false);
      }
    } finally {
      chmodSync(f.root, 0o755);
    }
  });

  it('still checks, previews and logs a result in the writable git directory', () => {
    const f = fixture();
    chmodSync(f.root, 0o555);
    try {
      for (const args of [['--check', 'sniper', '--row', '1'], ['sniper', '27', '--workspace', 'w1', '--dry-run'],
        ['--log-result', '27', 'sniper', 'DONE sniper x: ok']]) {
        const r = run(f, args);
        assert.equal(r.status, 0, r.stderr);
      }
      assert.match(readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8'), /DONE sniper x: ok/);
    } finally {
      chmodSync(f.root, 0o755);
    }
  });
});

describe('a pane start records its pane and agent (ticket 39)', () => {
  it('the open start line carries the pane id and the agent name Herdr was given', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    const start = readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.result === null);
    assert.equal(start.pane, 'w1:p7');
    const rename = readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((c) => c[0] === 'agent' && c[1] === 'rename');
    assert.equal(start.agent, rename[3]);
  });
});

describe('dispatch --check (fixture staffing file)', () => {
  it('passes for a row that can start', () => {
    const f = fixture();
    const r = run(f, ['--check', 'sniper', '--row', '1']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ok\s+sniper row 1/);
  });
  it('says on an ok row that login and usage were not checked, once per row, and not on a FAIL row', () => {
    const f = fixture();
    const r = run(f, ['--check', 'sniper', '--row', '1']);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.split('\n');
    const at = lines.findIndex((l) => /^ok\s+sniper row 1/.test(l));
    assert.ok(at >= 0, r.stdout);
    assert.match(lines[at + 1], /login and usage not checked/);
    assert.equal((r.stdout.match(/login and usage not checked/g) || []).length, 1);
    const bad = run(f, ['--check', 'archaeologist']);
    assert.equal(bad.status, 1);
    assert.doesNotMatch(bad.stdout, /login and usage not checked/);
  });
  it('fails with the reason when the adapter is missing', () => {
    const f = fixture();
    const r = run(f, ['--check', 'archaeologist']);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL archaeologist row 1.*no adapter for harness missing-harness/);
  });
  it('checks every role when none is given and fails if any row fails', () => {
    const f = fixture();
    const r = run(f, ['--check'], stubBin(f, ['claude']));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /ok\s+navigator/);
    assert.match(r.stdout, /FAIL archaeologist/);
  });
  it('warns about a hidden link target without refusing a start, but refuses a missing command', () => {
    const f = fixture();
    const command = 'hidden-harness-165';
    writeFileSync(join(f.root, 'docs/agents/adapters/stub-harness/adapter.json'),
      JSON.stringify({ ...stub, start: { ...stub.start, command } }));
    const env = { PATH: `${f.root}:${process.env.PATH}` };
    const start = ['sniper', '27', '--workspace', 'w1', '--row', '1', '--dry-run'];
    const missing = run(f, start, env);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /start command "hidden-harness-165" is not on PATH/);

    fs.symlinkSync('unseen-target', join(f.root, command));
    const check = run(f, ['--check', 'sniper', '--row', '1'], env);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.doesNotMatch(check.stdout, /not on PATH/);
    assert.match(check.stdout, /warn .*start command "hidden-harness-165" is on PATH but its file cannot be read from this session.*outside the sandbox before changing the crew/);
    const allowed = run(f, start, env);
    assert.equal(allowed.status, 0, allowed.stderr);
  });
  it('fails when the start command is not on PATH', () => {
    const f = fixture();
    writeFileSync(join(f.root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify({ ...stub, start: { ...stub.start, command: 'no-such-program-xyz' } }));
    const r = run(f, ['--check', 'sniper', '--row', '1']);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /not on PATH/);
  });
});

describe('dispatch --check with the shipped Grok Build adapter', () => {
  it('accepts a Grok Build row', () => {
    const grok = JSON.parse(readFileSync(join(KIT, 'adapters/grok-build/adapter.json'), 'utf8'));
    const withGrok = {
      ...staffing,
      roles: {
        ...staffing.roles,
        sniper: [{ harness: 'grok-build', model: 'grok-test', provider: 'xai', rung: 'trial', when: 'x' }, ...staffing.roles.sniper],
      },
    };
    const f = fixture(withGrok);
    mkdirSync(join(f.root, 'docs/agents/adapters/grok-build'), { recursive: true });
    writeFileSync(join(f.root, 'docs/agents/adapters/grok-build/adapter.json'), JSON.stringify(grok));
    const bin = join(f.root, '..', `${f.root.split('/').pop()}-bin`);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'grok'), '#!/bin/sh\n');
    chmodSync(join(bin, 'grok'), 0o755);
    const r = run(f, ['--check', 'sniper', '--row', '1'], { PATH: `${bin}:${process.env.PATH}` });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /ok\s+sniper row 1 \(grok-build /);
  });
});

describe('dispatch waits for the shell (115)', () => {
  const refusal = JSON.stringify({ error: { code: 'pane_send_failed', message: 'terminal is in canonical mode with a 1024-byte limit' } });
  const runs = (f) => calls(f).filter(([cmd, op]) => cmd === 'pane' && op === 'run');
  const log = (f) => readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);

  it('resends the same line and marks one call started once', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w4'], { STUB_RUN_ERROR: refusal, STUB_REFUSE_ONCE: '1' });
    assert.equal(r.status, 0, r.stderr);
    const attempts = runs(f);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[1], attempts[0]);
    const lines = log(f);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].id, lines[1].id);
    assert.ok(!lines[0].started && lines[1].started);
  });

  it('reports the refusal after ten retries without marking the call started', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w4'], { STUB_RUN_ERROR: refusal });
    assert.notEqual(r.status, 0);
    assert.ok(r.stderr.includes(refusal), r.stderr);
    assert.equal(runs(f).length, 11);
    assert.ok(log(f).every((line) => !line.started));
  });

  it('fails immediately on a different send failure or a different error code', () => {
    for (const error of [refusal.replace('canonical mode', 'another mode'), refusal.replace('pane_send_failed', 'other')]) {
      const f = fixture();
      const r = run(f, ['sniper', '27', '--workspace', 'w4'], { STUB_RUN_ERROR: error });
      assert.notEqual(r.status, 0);
      assert.ok(r.stderr.includes(error), r.stderr);
      assert.equal(runs(f).length, 1);
    }
  });
});

describe('dispatch (stub herdr)', () => {
  it('refuses a mapped coordinator before launch when the target disables network access', () => {
    const row = { ...staffing.roles.helmsman[0], harness: 'codex', provider: 'openai' };
    const f = fixture({ ...staffing, roles: { ...staffing.roles, helmsman: [row] } });
    fs.cpSync(join(KIT, 'adapters/codex'), join(f.root, 'docs/agents/adapters/codex'), { recursive: true });
    const home = join(f.root, 'target-home');
    mkdirSync(home);
    writeFileSync(join(home, 'config.toml'), '[sandbox_workspace_write]\nnetwork_access=false');
    writeFileSync(join(f.root, 'ssh'), '#!/bin/sh\nCODEX_HOME="$TARGET_HOME" exec node --input-type=commonjs -', { mode: 0o755 });
    const r = run(f, ['helmsman', '27', '--machine', 'box-a', '--workspace', 'w1', '--cwd', '/work'], {
      PATH: `${f.root}:${process.env.PATH}`, TARGET_HOME: home, CODEX_HOME: join(f.root, 'local-home'),
      STUB_MACHINES: readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list.tsv'), 'utf8')
        .replaceAll('<user@host>', 'user@example.com'),
    });
    assert.notEqual(r.status, 0);
    assert.ok(r.stderr.includes(home) && r.stderr.includes('would lose sandbox_workspace_write.network_access=false'), r.stderr);
    assert.equal(calls(f).some(a => a[0] === 'pane' && a[1] === 'run'), false);
  });

  it('runs the coordinator launcher on the mapped checkout with its own paths', () => {
    const row = { ...staffing.roles.helmsman[0], harness: 'codex', provider: 'openai' };
    const f = fixture({ ...staffing, roles: { ...staffing.roles, helmsman: [row] } });
    const target = fixture();
    const folder = 'docs/agents/adapters/codex';
    for (const repo of [f, target]) fs.cpSync(join(KIT, 'adapters/codex'), join(repo.root, folder), { recursive: true });
    const env = { PATH: `${f.root}:${process.env.PATH}`,
      STUB_MACHINES: readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list.tsv'), 'utf8')
        .replaceAll('<user@host>', 'user@example.com') };
    fs.cpSync(join(KIT, 'scripts/guardrail-config.mjs'), join(target.root, 'scripts/guardrail-config.mjs'));
    writeFileSync(join(target.root, '.nakama.conf'), 'plans_dir=target-plans');
    // Run the checkout probes on the target. The other replies stand in for user rules and the brief.
    writeFileSync(join(f.root, 'ssh'), `#!/bin/sh
case "$5" in *--show-toplevel*) exec sh -c "$5" ;; esac
in=$(cat)
if printf '%s' "$in" | grep -q 'process.stdout.write(JSON.stringify'; then
  m=$(printf '%s\\n' "$in" | sed -n 's/^process.stdout.write("<\\([^:]*\\):");$/\\1/p')
  printf '<%s:%s:%s>\\n' "$m" '{"file":"/work/config.toml","rules":[]}' "$m"
else id=\${5##*briefs/}; id=\${id%.md*}; echo "<$id:/work/.git/briefs/copy.md:$id>"; fi
`, { mode: 0o755 });
    writeFileSync(join(f.root, 'codex'), '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))', { mode: 0o755 });
    const r = run(f, ['helmsman', '27', '--machine', 'box-a', '--workspace', 'w1', '--cwd', target.root], env);
    assert.equal(r.status, 0, r.stderr);
    const line = calls(f).find(a => a[0] === 'pane' && a[1] === 'run')[3];
    const args = JSON.parse(execFileSync('sh', ['-c', line], { cwd: target.root, env: { ...process.env, ...env } }));
    const root = realpathSync(target.root);
    assert.ok(args.some(arg => arg.includes(join(root, 'target-plans'))));
    assert.ok(args.at(-1).includes(root));
    assert.match(args.at(-1), /helmsman\.md.*copy\.md/);
    assert.ok(args.includes(row.model));
    assert.ok(args.some(arg => arg.includes(join(root, '.git'))));
    const rules = readFileSync(join(root, '.nakama/codex-coordinate/.codex/rules/nakama.rules'), 'utf8');
    assert.ok(rules.includes(join(root, 'scripts/land.mjs')));
    assert.equal(existsSync(join(f.root, '.nakama')), false);
  });

  it('labels the pane and runs the adapter start command in the named workspace', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w4']);
    assert.equal(r.status, 0, r.stderr);
    const [tab, rename, runCall] = calls(f);
    assert.deepEqual(tab.slice(0, 4), ['tab', 'create', '--workspace', 'w4']);
    // Names follow the scheme (ticket 15): tab is <what> <slug>, pane is <who> · <model>.
    assert.equal(tab[tab.indexOf('--label') + 1], 'fe27 thing');
    assert.deepEqual(rename, ['pane', 'rename', 'w4:p7', 'sniper · stub-1']);
    assert.deepEqual(runCall.slice(0, 3), ['pane', 'run', 'w4:p7']);
    assert.match(runCall[3], /^'node' '--model' 'stub-1' '/);
    assert.match(runCall[3], /docs\/agents\/roles\/sniper\.md/);
    const brief = briefIn(runCall[3]);
    assert.match(brief, /\/\.git\/briefs\/ticket-27-[0-9a-f]{16}-sniper\.md$/);
    assert.match(readFileSync(brief, 'utf8'), /Ticket: docs\/plans\/feat\/issues\/27-thing\.md/);
  });

  it('uses the adapter of the picked row and reads a given brief', () => {
    const f = fixture();
    const brief = join(f.root, 'my-brief.md');
    writeFileSync(brief, 'hello\n');
    const r = run(f, ['sniper', '27', '--model', 'sonnet', '--brief', brief], { ...stubBin(f, ['claude']), HERDR_PANE_ID: 'w2:p1' });
    assert.equal(r.status, 0, r.stderr);
    const runCall = calls(f)[2];
    assert.match(runCall[3], /^'claude' '--model' 'sonnet' '/);
    assert.ok(runCall[3].includes(brief));
    assert.equal(calls(f)[0][3], 'w2');
  });

  it('refuses without a workspace, calls no herdr and says what to set', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--workspace/);
    assert.equal(calls(f).length, 0);
  });

  it('refuses when workspace sources disagree', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w2'], { HERDR_WORKSPACE_ID: 'w1' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /ambiguous/);
    assert.equal(calls(f).length, 0);
  });

  it('stops if herdr places the pane in another workspace', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1'], { STUB_PANE_WS: 'w9' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /outside workspace w1/);
    assert.equal(calls(f).length, 1);
  });

  it('refuses a row that cannot start before calling herdr', () => {
    const f = fixture();
    const r = run(f, ['archaeologist', '27', '--workspace', 'w1']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /cannot start/);
    assert.equal(calls(f).length, 0);
  });

  it('--dry-run prints the plan and writes and calls nothing', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    const plan = JSON.parse(r.stdout);
    assert.equal(plan.workspace, 'w1');
    assert.equal(calls(f).length, 0);
    assert.ok(!existsSync(join(f.root, '.git/briefs')));
  });

  it('ignores the test hooks outside the temp directory', () => {
    const r = spawnSync('node', [DISPATCH, '--check'], { encoding: 'utf8', cwd: REPO_ROOT, env: { ...process.env, NAKAMA_ROLE: undefined, NAKAMA_DEPTH: undefined, DISPATCH_HERDR: '/usr/bin/true' } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /honoured only inside the OS temp directory/);
  });
});

// Guardrail tests (written before the code): what dispatch refuses, and the ordinary calls it must still allow.
const shipped = JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));
const ROLE_LIST = Object.keys(shipped.roles);

describe('pane marks (pure)', () => {
  // Allowed inputs also include all unmarked calls listed below, and matching flags.
  it('carries the chain through navigator, helmsman, builder and helper', () => {
    let args = {};
    for (const [role, depth] of [['navigator', '0'], ['helmsman', '0'], ['shipwright', '1'], ['sniper', '2']]) {
      const call = decideCall({ staffing: shipped, caller: args.caller, depth: Number(args.depth ?? 0), callee: role });
      assert.ok(call.ok, call.problems.join(' '));
      const mark = paneEnv({ role, callerDepth: Number(args.depth ?? 0) });
      args = paneCaller({}, mark);
      assert.deepEqual(args, { caller: role, depth });
      assert.deepEqual(paneCaller(args, mark), args);
    }
    assert.equal(paneEnv({ role: 'helmsman', callerDepth: 1 }).NAKAMA_DEPTH, '1');
    assert.deepEqual(paneCaller({}, {}), {});
  });

  it('rejects incomplete and impossible marks', () => {
    for (const [NAKAMA_ROLE, NAKAMA_DEPTH] of [
      ['shipwright'], [undefined, '1'], ['', '1'], ['captain', '0'], ['unknown', '1'],
      ['navigator', '1'], ...['', '0', '-1', '1.5', ' 1', '3'].map(d => ['shipwright', d]),
    ]) assert.match(paneCaller({}, { NAKAMA_ROLE, NAKAMA_DEPTH }).problem, /mark.*restart/i);
  });
});

describe('decideCall (pure): refusals', () => {
  it('ships a depth cap of 2 and an unset floor', () => {
    assert.equal(MAX_DEPTH, 2);
    assert.equal(SLICE_FLOOR, null);
  });
  it('refuses a pair the table forbids and names the allowed callees', () => {
    const d = decideCall({ staffing: shipped, caller: 'shipwright', callee: 'swordsman', depth: 0 });
    assert.equal(d.ok, false);
    assert.match(d.problems.join(' '), /shipwright may call: sniper, doctor, archaeologist, cook/);
  });
  it('refuses every nakama caller calling the navigator, saying NEEDS returns to the caller', () => {
    for (const caller of ROLE_LIST.filter((r) => r !== 'navigator')) {
      const d = decideCall({ staffing: shipped, caller, callee: 'navigator', depth: 0 });
      assert.equal(d.ok, false, caller);
      assert.match(d.problems.join(' '), /NEEDS/, caller);
    }
    assert.equal(decideCall({ staffing: shipped, caller: 'navigator', callee: 'navigator', depth: 0 }).ok, false);
  });
  it('refuses the helmsman from any role but the navigator or captain', () => {
    for (const caller of ROLE_LIST.filter((r) => !['navigator', 'captain'].includes(r))) {
      assert.equal(decideCall({ staffing: shipped, caller, callee: 'helmsman', depth: 0 }).ok, false, caller);
    }
  });
  it('refuses self-calls except the archaeologist', () => {
    for (const r of ROLE_LIST.filter((x) => x !== 'archaeologist')) {
      assert.equal(decideCall({ staffing: shipped, caller: r, callee: r, depth: 0 }).ok, false, r);
    }
  });
  it('refuses a call at depth 3, naming the cap', () => {
    const d = decideCall({ staffing: shipped, caller: 'archaeologist', callee: 'archaeologist', depth: 2 });
    assert.equal(d.ok, false);
    assert.equal(d.depth, 3);
    assert.match(d.problems.join(' '), /depth 3.*cap of 2/);
  });
  it('refuses a slice under a supplied floor and says to do the work or ask for more', () => {
    const d = decideCall({ staffing: shipped, caller: 'navigator', callee: 'sniper', depth: 0, turns: 4, floor: 10 });
    assert.equal(d.ok, false);
    assert.match(d.problems.join(' '), /do the work yourself or ask for more budget/i);
  });
  it('every refusal names a next step', () => {
    const bad = [
      { caller: 'shipwright', callee: 'swordsman', depth: 0 },
      { caller: 'sniper', callee: 'navigator', depth: 0 },
      { caller: 'archaeologist', callee: 'archaeologist', depth: 2 },
      { caller: 'navigator', callee: 'sniper', depth: 0, turns: 1, floor: 5 },
    ];
    for (const b of bad) {
      const d = decideCall({ staffing: shipped, ...b });
      assert.equal(d.ok, false);
      for (const p of d.problems) assert.match(p, /\b(use|return|do|ask|call|start|raise|pass)\b/i, p);
    }
  });
});

describe('decideCall (pure): ordinary calls stay allowed', () => {
  it('allows every row of the call table at depth 0', () => {
    for (const [caller, list] of Object.entries(shipped.calls)) {
      for (const callee of list) {
        const d = decideCall({ staffing: shipped, caller, callee, depth: 0 });
        assert.equal(d.ok, true, `${caller} -> ${callee}: ${d.problems}`);
      }
    }
  });
  it('lets the captain dispatch any role, the navigator included', () => {
    for (const callee of ROLE_LIST) {
      assert.equal(decideCall({ staffing: shipped, caller: 'captain', callee, depth: 0 }).ok, true, callee);
    }
  });
  it('treats a missing caller and depth as the captain at depth 0', () => {
    const d = decideCall({ staffing: shipped, callee: 'navigator' });
    assert.equal(d.ok, true);
    assert.equal(d.caller, 'captain');
    assert.equal(d.depth, 1);
  });
  it('a depth-1 caller reaches depth 2 and is accepted', () => {
    const d = decideCall({ staffing: shipped, caller: 'shipwright', callee: 'sniper', depth: 1 });
    assert.equal(d.ok, true);
    assert.equal(d.depth, 2);
  });
  it('a call to the helmsman stays at the caller depth', () => {
    for (const caller of ['navigator', 'captain']) {
      const d = decideCall({ staffing: shipped, caller, callee: 'helmsman', depth: 0 });
      assert.equal(d.ok, true);
      assert.equal(d.depth, 0);
    }
  });
  it('the archaeologist may fan out to itself below the cap', () => {
    assert.equal(decideCall({ staffing: shipped, caller: 'archaeologist', callee: 'archaeologist', depth: 1 }).ok, true);
  });
  it('with the floor unset, no --turns value is refused; at or over a supplied floor is fine', () => {
    assert.equal(decideCall({ staffing: shipped, caller: 'navigator', callee: 'sniper', depth: 0, turns: 1 }).ok, true);
    assert.equal(decideCall({ staffing: shipped, caller: 'navigator', callee: 'sniper', depth: 0, turns: 10, floor: 10 }).ok, true);
    assert.equal(decideCall({ staffing: shipped, caller: 'navigator', callee: 'sniper', depth: 0, floor: 10 }).ok, true);
  });
});

describe('dispatch args: caller, depth, turns', () => {
  it('parses them and validates', () => {
    const a = parseDispatchArgs(['sniper', '27', '--caller', 'shipwright', '--depth', '1', '--turns', '12']);
    assert.deepEqual([a.caller, a.depth, a.turns], ['shipwright', '1', '12']);
    assert.deepEqual(validateDispatchArgs(a), []);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['sniper', '1', '--caller', 'wizard'])).length > 0);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['sniper', '1', '--depth', 'x'])).length > 0);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['sniper', '1', '--turns', '0'])).length > 0);
  });
  it('the brief records caller, depth and turns', () => {
    const b = buildBrief({ role: 'sniper', ticketPath: 't.md', caller: 'captain', callDepth: 1, turns: 12 });
    assert.match(b, /Caller: captain/);
    assert.match(b, /depth 1/);
    assert.match(b, /12 turns/);
  });
});

describe('dispatch (stub herdr): call table', () => {
  // A stand-in start command so claude-code rows can start in the fixture.
  function withClaude(f) {
    const bin = join(f.root, '..', `${f.root.split('/').pop()}-claudebin`);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\n');
    chmodSync(join(bin, 'claude'), 0o755);
    return { PATH: `${bin}:${process.env.PATH}` };
  }
  it('shipwright calling a sniper starts; calling a swordsman is refused before herdr', () => {
    const f = fixture();
    const ok = run(f, ['sniper', '27', '--workspace', 'w1', '--caller', 'shipwright', '--depth', '0']);
    assert.equal(ok.status, 0, ok.stderr);
    const f2 = fixture();
    const no = run(f2, ['swordsman', '27', '--workspace', 'w1', '--caller', 'shipwright', '--depth', '0']);
    assert.notEqual(no.status, 0);
    assert.match(no.stderr, /shipwright may call: /);
    assert.equal(calls(f2).length, 0);
  });
  it('refuses a call to the navigator from a nakama with the NEEDS message', () => {
    const f = fixture();
    const r = run(f, ['navigator', '27', '--workspace', 'w1', '--caller', 'sniper']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /NEEDS/);
    assert.equal(calls(f).length, 0);
  });
  it('the captain (no flags) may start the navigator', () => {
    const f = fixture();
    const r = run(f, ['navigator', '27', '--workspace', 'w1'], withClaude(f));
    assert.equal(r.status, 0, r.stderr);
  });
  it('refuses depth 3 and accepts depth 2 and the helmsman at depth 0', () => {
    const f = fixture();
    const no = run(f, ['archaeologist', '27', '--workspace', 'w1', '--caller', 'archaeologist', '--depth', '2', '--dry-run']);
    assert.notEqual(no.status, 0);
    assert.match(no.stderr, /cap of 2/);
    const yes = run(f, ['sniper', '27', '--workspace', 'w1', '--caller', 'shipwright', '--depth', '1', '--dry-run']);
    assert.equal(yes.status, 0, yes.stderr);
    const helm = run(f, ['helmsman', '27', '--workspace', 'w1', '--caller', 'navigator', '--depth', '0', '--dry-run'], withClaude(f));
    assert.equal(helm.status, 0, helm.stderr);
  });
  it('saves captain at depth 0 and the turns in the brief', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--turns', '3']);
    assert.equal(r.status, 0, r.stderr);
    const brief = readFileSync(briefIn(calls(f).find(c => c[1] === 'run')[3]), 'utf8');
    assert.match(brief, /Caller: captain \(depth 0\)/);
    assert.match(brief, /3 turns/);
  });
  it('with the floor unset, --turns 1 is not refused even when --floor is absent (allowed list)', () => {
    for (const t of ['1', '2', '50']) {
      const r = run(fixture(), ['sniper', '27', '--workspace', 'w1', '--turns', t, '--dry-run']);
      assert.equal(r.status, 0, r.stderr);
    }
  });
  it('--floor: a --turns under it is refused with the rule and the fix, and starts nothing', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--turns', '4', '--floor', '10']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /floor of 10/);
    assert.match(r.stderr, /do the work yourself or ask for more budget/i);
    assert.equal(calls(f).length, 0);
    assert.equal(existsSync(join(f.root, '.git/briefs')), false);
  });
  it('--floor: a --turns at or over it, no --turns, and floor 0 are all allowed', () => {
    const f = fixture();
    for (const extra of [['--turns', '10', '--floor', '10'], ['--turns', '11', '--floor=10'], ['--floor', '10'], ['--turns', '1', '--floor', '0']]) {
      const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run', ...extra]);
      assert.equal(r.status, 0, `${extra.join(' ')}: ${r.stderr}`);
    }
  });
  it('--floor must be a whole number, 0 or more', () => {
    for (const bad of [['--floor', '-1'], ['--floor', 'abc'], ['--floor', '1.5'], ['--floor=']]) {
      const r = run(fixture(), ['sniper', '27', '--workspace', 'w1', '--dry-run', ...bad]);
      assert.notEqual(r.status, 0, bad.join(' '));
      assert.match(r.stderr, /--floor/);
    }
  });
  it('with --brief FILE the callee still sees caller, depth and turns, and the file is untouched', () => {
    const f = fixture();
    const file = join(f.root, 'mine.md');
    writeFileSync(file, 'My own brief.\n');
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--caller', 'shipwright', '--depth', '1', '--turns', '7', '--brief', file]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(file, 'utf8'), 'My own brief.\n');
    const started = JSON.stringify(calls(f));
    assert.match(started, /Caller: shipwright \(depth 1\); this call is at depth 2/);
    assert.match(started, /Turn slice: 7 turns/);
  });
  it('with --brief FILE and no flags the callee is told captain at depth 0', () => {
    const f = fixture();
    const file = join(f.root, 'mine.md');
    writeFileSync(file, 'x\n');
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--brief', file]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.stringify(calls(f)), /Caller: captain \(depth 0\); this call is at depth 1/);
    assert.doesNotMatch(JSON.stringify(calls(f)), /Turn slice/);
  });
  it('without --brief the saved brief carries the lines and the prompt does not repeat them', () => {
    const f = fixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--caller', 'shipwright', '--depth', '1', '--turns', '7']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(briefIn(calls(f).find(c => c[1] === 'run')[3]), 'utf8'), /Turn slice: 7 turns/);
    assert.doesNotMatch(JSON.stringify(calls(f)), /Turn slice/);
  });
});

// Ticket 32: the kit runs from its own source tree as well as from an installed repo.
import { renameSync, rmSync, mkdirSync as mkdirp } from 'node:fs';

/** The fixture repo laid out as the kit's source tree: files under kit/, none under docs/agents/. */
function sourceFixture(staff = staffing) {
  const f = fixture(staff);
  mkdirp(join(f.root, 'kit/docs/agents'), { recursive: true });
  mkdirp(join(f.root, 'kit/scripts'), { recursive: true });
  renameSync(join(f.root, 'docs/agents/staffing.json'), join(f.root, 'kit/docs/agents/staffing.json'));
  renameSync(join(f.root, 'docs/agents/adapters'), join(f.root, 'kit/adapters'));
  writeFileSync(join(f.root, 'kit/scripts/dispatch.mjs'), '');
  return f;
}
/** Runs dispatch with a child temp directory, so the fixture root (in the real temp dir) is outside it. */
function runOutsideTmp(f, argv, extra = {}) {
  const childTmp = makeTempDir('dispatch-tmpdir-');
  try { return run(f, argv, { TMPDIR: childTmp, DISPATCH_HERDR: '', ...extra }); } finally { rmSync(childTmp, { recursive: true, force: true }); }
}

describe('installed repo: refusals keep their messages (pinned before ticket 32)', () => {
  it('a missing staffing file', () => {
    const f = fixture();
    rmSync(join(f.root, 'docs/agents/staffing.json'));
    const r = run(f, ['--check']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /dispatch: no staffing file at docs\/agents\/staffing\.json\./);
  });
  it('a missing staffing file prints exactly the fc8ed39 line, and nothing more', () => {
    const f = fixture();
    rmSync(join(f.root, 'docs/agents/staffing.json'));
    const r = run(f, ['--check']);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, 'dispatch: no staffing file at docs/agents/staffing.json.\n');
  });
  it('a malformed staffing file', () => {
    const f = fixture();
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), '{not json');
    const r = run(f, ['--check']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /dispatch: the staffing file has problems/);
  });
  it('an unknown harness', () => {
    const f = fixture();
    const r = run(f, ['--check', 'archaeologist']);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL archaeologist row 1 \(missing-harness m\).*no adapter for harness missing-harness; add docs\/agents\/adapters\/missing-harness\/adapter\.json/);
  });
  it('--dry-run, --row, --model and --harness still plan a start', () => {
    const f = fixture();
    for (const sel of [['--row', '2'], ['--model', 'sonnet'], ['--harness', 'claude-code']]) {
      const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run', ...sel], stubBin(f, ['claude']));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).workspace, 'w1');
    }
  });
});

describe('dispatch in a source-layout tree', () => {
  it('a missing adapter is hinted under kit/adapters', () => {
    const f = sourceFixture();
    const r = run(f, ['--check', 'archaeologist']);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /no adapter for harness missing-harness; add kit\/adapters\/missing-harness\/adapter\.json/);
    assert.doesNotMatch(r.stdout, /docs\/agents\/adapters/);
  });
  it('--check resolves the staffing file and adapters under kit/', () => {
    const f = sourceFixture();
    const r = run(f, ['--check', 'sniper', '--row', '1']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ok\s+sniper row 1/);
  });
  it('--dry-run plans a start from kit/ files', () => {
    const f = sourceFixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).workspace, 'w1');
  });
  it('a real start works from a source tree and calls herdr', () => {
    const f = sourceFixture();
    const r = run(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(calls(f).length > 0);
  });
  it('reads the nickname from the kit role card under kit/docs/agents/roles', () => {
    const f = sourceFixture();
    mkdirp(join(f.root, 'kit/docs/agents/roles'), { recursive: true });
    writeFileSync(join(f.root, 'kit/docs/agents/roles/sniper.md'), '# Sniper\n\nNickname: Usopp\n');
    const r = run(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).label, /^usopp/);
    assert.match(JSON.parse(r.stdout).command, /kit\/docs\/agents\/roles\/sniper\.md/);
  });
  it('an installed tree wins when both layouts exist', () => {
    const f = sourceFixture();
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify({ roles: {} }));
    const r = run(f, ['--check', 'sniper']);
    assert.notEqual(r.status, 0, 'the installed (empty) staffing file is the one read');
  });
  it('neither layout: the refusal names both places', () => {
    const f = sourceFixture();
    rmSync(join(f.root, 'kit/docs/agents/staffing.json'));
    const r = run(f, ['--check']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no staffing file at docs\/agents\/staffing\.json/);
    assert.match(r.stderr, /kit\/docs\/agents\/staffing\.json/);
  });
});

describe('a root override naming a missing path (ticket 35)', () => {
  const missing = () => join(tmpdir(), `nakama-no-such-root-${process.pid}-${Date.now()}`);
  for (const name of ['DISPATCH_REPO_ROOT', 'NAKAMA_REPO_ROOT']) {
    for (const [what, argv] of [['--check', ['--check']], ['--dry-run', ['sniper', '27', '--workspace', 'w1', '--dry-run']], ['a real start', ['sniper', '27', '--workspace', 'w1']]]) {
      it(`${name} with ${what}: one line, no stack trace`, () => {
        const f = fixture();
        const gone = missing();
        const r = run(f, argv, { DISPATCH_REPO_ROOT: '', NAKAMA_REPO_ROOT: '', [name]: gone });
        assert.equal(r.status, 1);
        assert.equal(r.stderr, `dispatch: ${name} names a path that does not exist: ${gone}\n`);
        assert.equal(calls(f).length, 0);
      });
    }
  }
});

describe('the root override at any path (ticket 32)', () => {
  it('--check runs against an override outside the temp directory', () => {
    const f = fixture();
    const r = runOutsideTmp(f, ['--check', 'sniper', '--row', '1']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ok\s+sniper row 1/);
  });
  it('--dry-run runs against an override outside the temp directory, and writes nothing', () => {
    const f = fixture();
    const r = runOutsideTmp(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).workspace, 'w1');
    assert.ok(!existsSync(join(f.root, '.git/briefs')));
  });
  it('NAKAMA_REPO_ROOT names the root as well', () => {
    const f = fixture();
    const elsewhere = makeTempDir('dispatch-cwd-');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
    const r = spawnSync('node', [DISPATCH, '--check', 'sniper', '--row', '1'], { encoding: 'utf8', cwd: elsewhere, env: { ...env, TMPDIR: elsewhere, NAKAMA_REPO_ROOT: f.root } });
    rmSync(elsewhere, { recursive: true, force: true });
    assert.equal(r.status, 0, r.stderr);
  });
  it('a real start with the same override exits 1 with the temp-directory message and calls nothing', () => {
    const f = fixture();
    const r = runOutsideTmp(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /honoured only inside the OS temp directory/);
    assert.equal(calls(f).length, 0);
  });
  it('a real headless or --log-result call with the override is refused too', () => {
    const f = fixture();
    const r = runOutsideTmp(f, ['--log-result', '27', 'sniper', 'DONE sniper x: ok']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /honoured only inside the OS temp directory/);
  });
});

describe('dispatch.md: the review-result rule', () => {
  const doc = readFileSync(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
  const section = doc.slice(doc.indexOf('### Logging a review result'), doc.indexOf('### The land review rule'));
  it('states that a review counts only when it closes a swordsman start dispatch wrote', () => {
    assert.match(section, /closes a (swordsman )?start/i);
    assert.match(section, /hand-made|hand-logged|caller-logged/i);
    assert.match(section, /does not (count|gate)|never counts|is not a review/i);
  });
  it('names the re-review path: a second dispatch swordsman', () => {
    assert.match(section, /second `?dispatch swordsman/i);
    assert.match(section, /headless/i);
  });
  it('no longer offers --log-result with --model as the way to log a review dispatch did not start', () => {
    assert.doesNotMatch(section, /for a reviewer dispatch did not start/i);
    assert.doesNotMatch(section, /swordsman "[^"]*(PASS|FAIL)[^"]*" --model/);
  });
});

describe('--log-result --model reaches a start with no model (ticket 36, fix round 1)', () => {
  const logFile = (f) => join(f.root, '.git', 'calls.jsonl');
  const seed = (f, lines) => writeFileSync(logFile(f), lines.map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })).join('\n') + '\n');
  const lines = (f) => readFileSync(logFile(f), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  it('an open start with no model: the result line carries --model and its staffing provider', () => {
    const f = fixture();
    seed(f, [{ id: 's1', callee: 'swordsman', ticket: '27', result: null }]);
    const r = run(f, ['--log-result', '27', 'swordsman', 'PASS abc1234', '--model', 'sonnet']);
    assert.equal(r.status, 0, r.stderr);
    const last = lines(f).at(-1);
    assert.equal(last.id, 's1');
    assert.equal(last.model, 'sonnet');
    assert.equal(last.provider, 'anthropic');
  });
  it('a headless line with no model: the result line carries --model and its staffing provider', () => {
    const f = fixture();
    seed(f, [{ id: 'h1', callee: 'swordsman', ticket: '27', result: 'headless: /x.out' }]);
    const r = run(f, ['--log-result', '27', 'swordsman', 'PASS abc1234', '--model', 'sonnet']);
    assert.equal(r.status, 0, r.stderr);
    const last = lines(f).at(-1);
    assert.equal(last.id, 'h1');
    assert.equal(last.model, 'sonnet');
    assert.equal(last.provider, 'anthropic');
  });
  it('a start that already records a model keeps it', () => {
    const f = fixture();
    seed(f, [{ id: 's2', callee: 'swordsman', ticket: '27', result: null, model: 'stub-1', provider: 'stubco' }]);
    const r = run(f, ['--log-result', '27', 'swordsman', 'PASS abc1234', '--model', 'sonnet']);
    assert.equal(r.status, 0, r.stderr);
    const last = lines(f).at(-1);
    assert.equal(last.model, 'stub-1');
    assert.equal(last.provider, 'stubco');
  });
});

describe('dispatch.md: the land review rule bullet (ticket 36, fix round 1)', () => {
  const doc = readFileSync(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
  const rule = doc.slice(doc.indexOf('### The land review rule'));
  it('says a result counts only when it closes a swordsman start or headless line dispatch wrote', () => {
    assert.match(rule, /closes a swordsman (start|headless)/i);
    assert.match(rule, /headless line/i);
    assert.match(rule, /hand-made line is no review/i);
  });
  it('no longer says a swordsman line with a model is a review', () => {
    assert.doesNotMatch(rule, /on a swordsman line that has a model/i);
  });
});

describe('the {adapterDir} start token (ticket 41, fix round 1)', () => {
  const SET = 'claude-code/statusline-settings.json';
  const adapter = { harness: 'h', start: { command: 'c', args: ['--model', '{model}', '--settings', `{adapterDir}/${SET}`, '{prompt}'] } };
  const row = { model: 'm1' };

  it('adapterDirFor: kit/adapters alone means the source repo; anything else the installed layout', () => {
    assert.equal(adapterDirFor({ kitAdapters: true, scriptsAdapters: false }), 'kit/adapters');
    assert.equal(adapterDirFor({ kitAdapters: true, scriptsAdapters: true }), 'scripts/adapters');
    assert.equal(adapterDirFor({ kitAdapters: false, scriptsAdapters: true }), 'scripts/adapters');
    assert.equal(adapterDirFor({ kitAdapters: false, scriptsAdapters: false }), 'scripts/adapters');
  });

  it('buildStartCommand fills it in both layouts', () => {
    for (const dir of ['scripts/adapters', 'kit/adapters']) {
      const { args } = buildStartCommand(adapter, row, 'go', undefined, dir);
      assert.deepEqual(args, ['--model', 'm1', '--settings', `${dir}/${SET}`, 'go']);
    }
  });

  it('with no directory given the token stays unfilled and is refused', () => {
    assert.throws(() => buildStartCommand(adapter, row, 'go'), /\{adapterDir\}/);
  });

  it('other unfilled tokens are still refused when the directory is given', () => {
    const bad = { ...adapter, start: { command: 'c', args: ['{adapterDir}/x', '{nope}', '{prompt}'] } };
    assert.throws(() => buildStartCommand(bad, row, 'go', undefined, 'kit/adapters'), /\{nope\}/);
  });

  it('a prompt that holds the token text is not rewritten', () => {
    const { args } = buildStartCommand(adapter, row, 'say {adapterDir}', undefined, 'kit/adapters');
    assert.equal(args.at(-1), 'say {adapterDir}');
  });

  it('the headless path fills it too, and refuses other unfilled tokens', () => {
    const hl = { harness: 'h', start: { command: 'c', args: ['{prompt}'] }, toolSets: { review: { headless: true, args: ['-p', '--settings', `{adapterDir}/${SET}`, '{prompt}'] } } };
    assert.deepEqual(buildHeadlessCommand(hl, row, 'go', 'swordsman', 'kit/adapters').args, ['-p', '--settings', `kit/adapters/${SET}`, 'go']);
    assert.throws(() => buildHeadlessCommand(hl, row, 'go', 'swordsman'), /\{adapterDir\}/);
    hl.toolSets.review.args.push('{nope}');
    assert.throws(() => buildHeadlessCommand(hl, row, 'go', 'swordsman', 'kit/adapters'), /\{nope\}/);
  });

  it('the shipped adapter uses the token, and its settings command finds the script in both layouts', () => {
    assert.ok(claude.start.args.includes(`{adapterDir}/${SET}`));
    const cmd = JSON.parse(readFileSync(join(KIT, 'adapters/claude-code', 'statusline-settings.json'), 'utf8')).statusLine.command;
    for (const dir of ['scripts/adapters', 'kit/adapters']) {
      const root = makeTempDir('nakama-statusline-');
      mkdirSync(join(root, dir, 'claude-code'), { recursive: true });
      writeFileSync(join(root, dir, 'claude-code', 'statusline.mjs'), "console.log('found')\n");
      const r = spawnSync('sh', ['-c', cmd], { env: { ...process.env, CLAUDE_PROJECT_DIR: root }, cwd: root, encoding: 'utf8' });
      assert.equal(r.stdout.trim(), 'found', `${dir}: ${r.stderr}`);
    }
  });
});

// Ticket 65: a ticket file has one call-log key, whatever the cwd or the spelling of the path.
describe('one ticket key whatever the cwd or spelling (ticket 65)', () => {
  const KEY = 'docs/plans/feat/issues/27-thing.md';
  // The fixture repo with one commit and a linked worktree beside it that holds the same ticket.
  function withWorktree(f = fixture()) {
    git(f.root, 'config', 'user.name', 'Test');
    git(f.root, 'config', 'user.email', 'test@example.com');
    git(f.root, 'add', '.');
    git(f.root, 'commit', '-q', '-m', 'base');
    const wt = join(f.root, '..', 'wt');
    git(f.root, 'worktree', 'add', '-q', '-b', 'side', wt);
    return { ...f, wt };
  }
  const logOf = (f) => readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const runIn = (f, cwd, argv) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
    return spawnSync('node', [DISPATCH, ...argv], { encoding: 'utf8', cwd, env: { ...env, DISPATCH_HERDR: f.bin } });
  };
  const seed = (f, lines) => writeFileSync(join(f.root, '.git', 'calls.jsonl'), lines.map((l) => JSON.stringify({ time: 't', caller: 'captain', depth: 0, turns: null, ...l })).join('\n') + '\n');

  for (const source of [false, true]) {
    for (const missing of ['staffing.json', 'adapters/stub-harness/adapter.json']) {
      const base = source ? 'kit' : 'docs/agents';
      const file = join(base, source && missing === 'staffing.json' ? 'docs/agents' : '', missing);
      it(`linked refusals name the missing main copy of ${file} (160)`, () => {
        const f = withWorktree(source ? sourceFixture() : fixture());
        fs.unlinkSync(join(f.root, file));
        assert.ok(existsSync(join(f.wt, file)));
        for (const argv of [['--check', 'sniper', '--row', '1'], ['sniper', '27', '--workspace', 'w1']]) {
          const r = runIn(f, f.wt, argv);
          assert.equal(r.status, 1);
          assert.ok((r.stdout + r.stderr).includes(join(f.root, file)), r.stdout + r.stderr);
          assert.equal(existsSync(f.log), false);
        }
      });
    }
  }

  it('warns about a custom skills link even when the adapter declares it (160)', () => {
    const f = withWorktree();
    git(f.root, 'branch', 'main');
    cpSync(join(REPO_ROOT, 'scripts/worktree-setup.sh'), join(f.root, 'scripts/worktree-setup.sh'));
    mkdirSync(join(f.root, stub.skillsDir), { recursive: true });
    mkdirSync(join(f.wt, '.stub'));
    fs.symlinkSync(join(f.root, stub.skillsDir), join(f.wt, stub.skillsDir));
    const r = runIn(f, f.wt, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stderr.includes(stub.skillsDir), r.stderr);
  });

  it('warns about literal settings and project files up to the worktree root (160)', () => {
    const f = withWorktree();
    git(f.root, 'branch', 'main');
    const outside = join(f.root, '..', 'outside.json');
    writeFileSync(outside, '{}');
    const args = ['{model}', '--settings=./cfg.json', '--settings', join(f.root, 'a[1].json'), '--settings', outside, '{prompt}'];
    writeFileSync(join(f.root, 'docs/agents/adapters/stub-harness/adapter.json'),
      JSON.stringify({ ...stub, start: { command: 'node', args } }));
    for (const file of ['cfg.json', 'a[1].json']) writeFileSync(join(f.root, file), '{}');
    const files = ['cfg.json', 'a[1].json', '.agent/hooks.json', '_agent/hooks.json', '_agents/hooks.json',
      '_agent/plugins.json', '_agents/plugins/a/p.json', 'sub/.agents/hooks.json', 'sub/_agent/sidecars/p/x',
      'sub/.codex/config.toml', 'sub/.codex/rules/test.rules'];
    for (const file of [...files, 'a1.json', 'outside.json', 'sibling/.agents/hooks.json']) {
      mkdirSync(join(f.wt, file, '..'), { recursive: true });
      writeFileSync(join(f.wt, file), 'changed');
    }
    const r = runIn(f, f.wt, ['sniper', '27', '--workspace', 'w1', '--cwd', 'sub']);
    assert.equal(r.status, 0, r.stderr);
    const listed = r.stderr.split('\n').map(line => line.trim());
    assert.deepEqual(files.filter(file => !listed.includes(file)), [], r.stderr);
    for (const file of ['a1.json', 'outside.json', 'sibling/.agents/hooks.json']) assert.ok(!listed.includes(file), r.stderr);
  });

  it('names stale settings, extensions, plugins and uncertain skills links (160)', () => {
    const f = withWorktree();
    git(f.root, 'branch', '-M', 'main');
    mkdirSync(join(f.root, '.claude/skills'), { recursive: true });
    writeFileSync(join(f.root, '.claude/settings.json'), '{}');
    git(f.root, 'add', '.claude/settings.json');
    git(f.root, 'commit', '-qm', 'new main settings');
    mkdirSync(join(f.root, 'docs/agents/adapters/pi'));
    const files = ['.pi/extensions/tool.ts', '.agents/plugins.json', '.agents/plugins/plugin.js', '.claude/agents/helper.md'];
    for (const file of files) {
      mkdirSync(join(f.wt, file, '..'), { recursive: true });
      writeFileSync(join(f.wt, file), 'changed');
    }
    fs.symlinkSync(join(f.root, '.claude/skills'), join(f.wt, '.agents/skills'));
    fs.symlinkSync(join(f.root, 'missing'), join(f.wt, '.claude/skills'));
    const launch = () => runIn(f, f.wt, ['sniper', '27', '--workspace', 'w1']);
    const r = launch();
    assert.equal(r.status, 0, r.stderr);
    for (const file of [...files, '.agents/skills', '.claude/skills', '.claude/settings.json']) {
      assert.ok(r.stderr.includes(file), r.stderr);
    }
    fs.unlinkSync(join(f.wt, '.claude/skills'));
    fs.symlinkSync(join(f.root, '.claude/skills'), join(f.wt, '.claude/skills'));
    git(f.wt, 'add', '-f', '.claude/skills');
    const tracked = launch();
    assert.equal(tracked.status, 0, tracked.stderr);
    assert.ok(tracked.stderr.includes('.claude/skills'), tracked.stderr);
  });

  it('keeps unchanged setup links out of the notice but names ignored settings and adapter code (160)', () => {
    const f = withWorktree();
    git(f.root, 'branch', 'main');
    for (const folder of ['.agents', '.claude']) {
      mkdirSync(join(f.root, folder, 'skills'), { recursive: true });
    }
    const localSettings = '.claude/' + ['settings', 'local', 'json'].join('.');
    writeFileSync(join(f.wt, '.gitignore'), '.agents/skills\n.claude/skills\n' + localSettings + '\n');
    const setup = join(f.root, 'scripts/worktree-setup.sh');
    cpSync(join(REPO_ROOT, 'scripts/worktree-setup.sh'), setup);
    execFileSync(setup, [f.wt], {
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    });
    for (const folder of ['.agents', '.claude']) assert.ok(fs.lstatSync(join(f.wt, folder, 'skills')).isSymbolicLink());
    const launch = () => runIn(f, f.wt, ['sniper', '27', '--workspace', 'w1']);
    const quiet = launch();
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.doesNotMatch(quiet.stderr, /harness settings|hook files/);

    const adapter = 'docs/agents/adapters/stub-harness';
    mkdirSync(join(f.wt, '.grok'));
    writeFileSync(join(f.wt, '.grok/sandbox.toml'), '# sandbox');
    writeFileSync(join(f.wt, adapter, 'README.md'), 'documentation');
    writeFileSync(join(f.wt, adapter, 'coordinate.mjs'), 'export {};');
    writeFileSync(join(f.wt, localSettings), '{}');
    const changed = launch();
    assert.equal(changed.status, 0, changed.stderr);
    assert.match(changed.stderr, /\.claude\/settings\.local\.json/);
    assert.ok(changed.stderr.includes('.grok/sandbox.toml'), changed.stderr);
    assert.ok(changed.stderr.includes(adapter + '/coordinate.mjs'), changed.stderr);
    assert.doesNotMatch(changed.stderr, /skills/);
    assert.ok(changed.stderr.includes(adapter + '/README.md'), changed.stderr);
  });

  it('the staffing refusal gives a working check of the main file from a linked tree (160)', () => {
    const f = withWorktree();
    const file = join(f.root, 'docs/agents/staffing.json');
    writeFileSync(file, '{}');
    for (const script of ['check-staffing.mjs', 'staffing.mjs', 'kit-paths.mjs']) {
      cpSync(join(KIT, 'scripts', script), join(f.root, 'scripts', script));
    }
    const refused = runIn(f, f.wt, ['--check', 'sniper']);
    assert.equal(refused.status, 1);
    const command = refused.stderr.match(/\(run (node .*)\):/u)?.[1];
    assert.ok(command, refused.stderr);
    const check = spawnSync('/bin/sh', ['-c', command], { cwd: f.wt, encoding: 'utf8' });
    assert.equal(check.status, 1, check.stdout + check.stderr);
    assert.ok(check.stderr.includes(file), check.stderr);
    assert.match(check.stderr, /roles/);
  });

  it('uses main staffing and adapters from a linked tree but keeps its ticket and cwd (160)', () => {
    const f = withWorktree();
    writeFileSync(join(f.wt, 'docs/agents/staffing.json'), '{}');
    for (const harness of ['stub-harness', 'claude-code']) {
      writeFileSync(join(f.wt, 'docs/agents/adapters', harness, 'adapter.json'), '{}');
    }
    writeFileSync(join(f.wt, 'docs/plans/feat/issues/28-local.md'), '# 28');
    const check = runIn(f, f.wt, ['--check', 'sniper', '--row', '1']);
    assert.equal(check.status, 0, check.stderr);
    const start = runIn(f, f.wt, ['sniper', '28', '--workspace', 'w1']);
    assert.equal(start.status, 0, start.stderr);
    assert.ok(readFileSync(f.log, 'utf8').includes(f.wt));
  });

  it('refuses check and launch from a linked tree with no verifiable main checkout (160)', () => {
    const f = withWorktree();
    const bare = join(f.root, 'store.git');
    const wt = join(f.root, 'orphan');
    git(f.root, 'clone', '-q', '--bare', '.', bare);
    git(bare, 'worktree', 'add', '-q', '--detach', wt);
    for (const args of [['--check', 'sniper'], ['sniper', '27', '--workspace', 'w1']]) {
      const r = runIn(f, wt, args);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /cannot verify the main checkout/);
    }
    assert.equal(existsSync(f.log), false);
  });

  it('pins local settings to main and refuses a branch-only file (160)', () => {
    const f = withWorktree();
    git(f.root, 'branch', 'main');
    const start = { command: 'node', args: ['{model}', '--settings=cfg.json', '--settings', '{adapterDir}/guard.json', '{prompt}'] };
    writeFileSync(join(f.root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify({ ...stub, start }));
    mkdirSync(join(f.root, 'scripts/adapters'), { recursive: true });
    writeFileSync(join(f.root, 'scripts/adapters/guard.json'), '{}');
    writeFileSync(join(f.wt, 'cfg.json'), '{}');
    writeFileSync(join(f.wt, '.mcp.json'), '{}');
    const launch = () => runIn(f, f.wt, ['sniper', '27', '--workspace', 'w1']);
    const missing = launch();
    assert.equal(missing.status, 1, missing.stderr);
    assert.ok(missing.stderr.includes(join(f.root, 'cfg.json')), missing.stderr);
    writeFileSync(join(f.root, 'cfg.json'), '{}');
    const r = launch();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /\.mcp\.json/);
    const log = readFileSync(f.log, 'utf8');
    for (const file of ['cfg.json', 'scripts/adapters/guard.json']) assert.ok(log.includes(join(f.root, file)), log);
  });

  it('the same file spelled four ways, from the main checkout and from the worktree, closes one start', () => {
    const f = withWorktree();
    const spellings = [
      [f.root, `../wt/${KEY}`],
      [f.root, join(f.wt, KEY)],
      [f.wt, `./${KEY}`],
      [f.wt, KEY],
    ];
    for (const [cwd, ticket] of spellings) {
      seed(f, [{ id: 's1', callee: 'swordsman', ticket: KEY, result: null, model: 'm1', provider: 'p1' }]);
      const r = runIn(f, cwd, ['--log-result', ticket, 'swordsman', 'PASS abc1234']);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /logged the result of swordsman/, `${ticket} from ${cwd}: ${r.stdout}`);
      const last = logOf(f).at(-1);
      assert.equal(last.id, 's1');
      assert.equal(last.model, 'm1');
      assert.equal(logOf(f).length, 2, 'no captain call is logged');
    }
  });

  it('a start from the main checkout with a sibling-worktree path is logged under the path from the worktree top', () => {
    const f = withWorktree();
    const r = runIn(f, f.root, ['sniper', `../wt/${KEY}`, '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    // A dry run writes no log; the real start must key the same way, so check the line a real start writes.
    const real = runIn(f, f.root, ['sniper', `../wt/${KEY}`, '--workspace', 'w1']);
    assert.equal(real.status, 0, real.stderr);
    const tickets = logOf(f).map((l) => l.ticket);
    assert.ok(tickets.length > 0);
    for (const t of tickets) assert.equal(t, KEY);
  });

  it('an older start under a ../ spelling is closed by --log-result, never a captain call beside it (close, not refuse)', () => {
    const f = withWorktree();
    seed(f, [{ id: 'old1', callee: 'swordsman', ticket: `../wt/${KEY}`, result: null, model: 'm1', provider: 'p1' }]);
    const r = runIn(f, f.wt, ['--log-result', KEY, 'swordsman', 'PASS abc1234']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /logged the result of swordsman/);
    const lines = logOf(f);
    assert.equal(lines.length, 2);
    assert.equal(lines[1].id, 'old1');
    assert.equal(lines[1].model, 'm1');
  });

  it('no open call under any spelling still logs a captain subagent call', () => {
    const f = withWorktree();
    seed(f, [{ id: 'other', callee: 'swordsman', ticket: `../wt/docs/plans/feat/issues/99-x.md`, result: null }]);
    const r = runIn(f, f.wt, ['--log-result', KEY, 'swordsman', 'PASS abc1234']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /logged a captain subagent call to swordsman/);
    assert.equal(logOf(f).length, 2);
  });

  it('two different files that share a tail never close each other (a gone path is not matched by suffix)', () => {
    const f = withWorktree();
    seed(f, [{ id: 'far', callee: 'swordsman', ticket: `../wt/extra/${KEY}`, result: null }]);
    const r = runIn(f, f.wt, ['--log-result', KEY, 'swordsman', 'PASS abc1234']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /logged a captain subagent call to swordsman/);
    assert.equal(logOf(f).length, 2);
    assert.notEqual(logOf(f).at(-1).id, 'far');
  });

  it('an older ../ line of the same file whose file is gone still closes (same worktree, same key)', () => {
    const f = withWorktree();
    seed(f, [{ id: 'gone1', callee: 'swordsman', ticket: `../wt/${KEY}`, result: null }]);
    rmSync(join(f.wt, KEY));
    const r = runIn(f, f.wt, ['--log-result', KEY, 'swordsman', 'PASS abc1234']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /logged the result of swordsman/);
    assert.equal(logOf(f).at(-1).id, 'gone1');
  });

  it('a ticket number keeps today\'s behaviour', () => {
    const f = withWorktree();
    seed(f, [{ id: 's9', callee: 'swordsman', ticket: KEY, result: null }]);
    const r = runIn(f, f.wt, ['--log-result', '27', 'swordsman', 'PASS abc1234']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /logged the result of swordsman on ticket docs\/plans\/feat\/issues\/27-thing\.md/);
  });
});

describe('a --cwd that is not a folder (ticket 200)', () => {
  // The path is typed relative to the repo root; the refusal names the full one.
  const cases = { 'a missing folder': 'gone/wt', 'a file': 'notes.md', 'a path under a file': 'notes.md/wt' };
  const start = (f, folder, ...more) => run(f, ['sniper', '27', '--workspace', 'w1', '--cwd', folder, ...more]);
  const withFile = () => {
    const f = fixture();
    writeFileSync(join(f.root, 'notes.md'), 'x\n');
    return f;
  };

  for (const [what, folder] of Object.entries(cases)) {
    it(`refuses ${what}, names the path and makes no Herdr call`, () => {
      const f = withFile();
      const r = start(f, folder);
      assert.equal(r.status, 1, r.stdout);
      assert.ok(r.stderr.includes(`--cwd ${join(f.root, folder)} is not a folder`), r.stderr);
      assert.doesNotMatch(r.stdout, /started/);
      assert.equal(existsSync(f.log), false, 'no Herdr call, reads included');
      assert.equal(existsSync(join(f.root, '.git', 'briefs')), false);
      assert.equal(existsSync(join(f.root, 'gone')), false);
      const lines = readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(lines.length, 1);
      assert.match(lines[0].result, /^failed: --cwd .* is not a folder/);
    });

    it(`a dry run refuses ${what} in the same words and logs nothing`, () => {
      const f = withFile();
      const dry = start(f, folder, '--dry-run');
      assert.equal(dry.status, 1, dry.stdout);
      assert.equal(existsSync(join(f.root, '.git', 'calls.jsonl')), false);
      assert.equal(existsSync(f.log), false);
      assert.ok(dry.stderr.includes('is not a folder'), dry.stderr);
      assert.equal(dry.stderr, start(f, folder).stderr);
    });
  }

  it('guard: a folder that exists, or a link to one, still starts', () => {
    const f = fixture();
    mkdirSync(join(f.root, 'sub'));
    fs.symlinkSync(join(f.root, 'sub'), join(f.root, 'link'));
    for (const folder of ['sub', 'link']) {
      const r = start(f, folder);
      assert.equal(r.status, 0, r.stderr);
    }
  });

  it('guard: --worktree and --clone still make a new folder and start in it', () => {
    for (const flag of [['--worktree', 't-27'], ['--clone']]) {
      const f = fixture();
      writeFileSync(join(f.root, '.nakama.conf'), 'main_branch=work\n');
      git(f.root, 'add', '.');
      git(f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
      const folder = join(makeTempDir('nakama-cwd-'), 'new');
      const args = ['shipwright', '27', '--workspace', 'w1', '--cwd', folder, ...flag];
      const dry = run(f, [...args, '--dry-run']);
      assert.equal(dry.status, 0, dry.stderr);
      assert.equal(existsSync(folder), false);
      const r = run(f, args);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(existsSync(join(folder, '.git')));
      assert.ok(calls(f).some((c) => c.includes(folder)), JSON.stringify(calls(f)));
    }
  });
});

for (const flag of ['--help', '-h']) {
  it(`dispatch ${flag} prints the options, exits 0, calls no Herdr and writes nothing`, () => {
    const f = fixture();
    const snapshot = () => fs.readdirSync(f.root, { recursive: true }).sort()
      .map(path => [path, fs.statSync(join(f.root, path)).isFile() ? readFileSync(join(f.root, path), 'base64') : null]);
    const before = snapshot();
    for (const argv of [[flag], ['sniper', '1', flag]]) {
      const result = run(f, argv);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.startsWith('Usage:\n  dispatch <role> <ticket>'), result.stdout);
      for (const option of ['--row', '--dry-run', '--check', '--log-result']) assert.ok(result.stdout.includes(option), option);
      assert.equal(result.stderr, '');
    }
    assert.ok(!existsSync(f.log));
    assert.deepEqual(snapshot(), before);
  });
}

describe('a preferred row for a harness (v1 ticket 103)', () => {
  const agy = (model, more) => ({ harness: 'agy', model, provider: 'stubco', rung: 'trial', when: 'x', ...more });
  const helium = agy('gemini-helium-medium');
  const neon = agy('gemini-4-neon-medium', { preferred: true });
  const other = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
  const staffed = (...sniper) => ({ ...staffing, roles: { ...staffing.roles, sniper } });
  const pick = (rows, selectors) => selectRow(staffed(...rows), 'sniper', selectors);

  function agyFixture(...sniper) {
    const f = fixture(staffed(...sniper));
    mkdirSync(join(f.root, 'docs/agents/adapters/agy'), { recursive: true });
    writeFileSync(join(f.root, 'docs/agents/adapters/agy/adapter.json'), JSON.stringify({ ...stub, harness: 'agy' }));
    return f;
  }

  it('preflight and dry-run pick the preferred row in either row order', () => {
    for (const rows of [[other, helium, neon], [neon, other, helium]]) {
      const f = agyFixture(...rows);
      const check = run(f, ['--check', 'sniper', '--harness', 'agy']);
      assert.equal(check.status, 0, check.stdout + check.stderr);
      assert.match(check.stdout, new RegExp(`ok +sniper row ${rows.indexOf(neon) + 1} \\(agy gemini-4-neon-medium\\)`));
      const dry = run(f, ['sniper', '27', '--workspace', 'w1', '--harness', 'agy', '--dry-run']);
      assert.equal(dry.status, 0, dry.stderr);
      assert.match(dry.stdout, /gemini-4-neon-medium/);
      assert.doesNotMatch(dry.stdout, /gemini-helium-medium/);
    }
  });

  it('leaves model, row and unfiltered selection as they were', () => {
    const rows = [other, helium, neon];
    assert.equal(pick(rows, { harness: 'agy', model: helium.model }).index, 1);
    assert.equal(pick(rows, { row: '2' }).index, 1);
    assert.equal(pick(rows, {}).index, 0);
    assert.equal(pick(rows, { model: neon.model }).index, 2);
    // The preference answers a harness-only pick and no other: these two still refuse.
    const elsewhere = { ...other, model: neon.model };
    assert.match(pick([elsewhere, neon], { model: neon.model }).error, /2 sniper rows match/);
    assert.match(pick([neon, { ...neon, preferred: false }], { harness: 'agy', model: neon.model }).error, /2 sniper rows match/);
  });

  it('a copied selector keeps a model with spaces and shell characters intact', () => {
    const rows = [agy("pilot's $model name"), helium];
    const { error } = pick(rows, { harness: 'agy' });
    const selector = error.match(/--row 1 or (.*?); --row 2/)[1];
    const words = execFileSync('sh', ['-c', `printf '%s\\0' ${selector}`], { encoding: 'utf8' });
    const args = parseDispatchArgs(['--check', 'sniper', ...words.split('\0').slice(0, -1)]);
    assert.deepEqual(args.unknown, []);
    assert.equal(pick(rows, args).index, 0);
  });

  it('with no preference, names the exact selectors for each row', () => {
    const unmarked = { ...neon, preferred: false };
    const { error } = pick([other, helium, unmarked], { harness: 'agy' });
    assert.match(error, /pick one with --row/);
    assert.ok(error.includes('--row 2 or --harness agy --model gemini-helium-medium'), error);
    assert.ok(error.includes('--row 3 or --harness agy --model gemini-4-neon-medium'), error);
    assert.match(error, /"preferred": true/);

    // Where harness and model do not single a row out, only --row is offered.
    const twice = pick([helium, helium], { harness: 'agy' }).error;
    assert.ok(twice.includes('--row 1 (agy gemini-helium-medium)'), twice);
    assert.doesNotMatch(twice, /--model/);

    // The hint is for a harness-only pick: a preference would not settle a model-only one.
    assert.doesNotMatch(pick([{ ...other, model: helium.model }, helium], { model: helium.model }).error, /preferred/);
  });
});

describe('455: staffing settings at dispatch', () => {
  const notice = /\.claude\/settings\.json.*missing.*node scripts\/setup-crew.mjs --sync-settings/;
  function project() {
    const f = fixture();
    cpSync(join(KIT, 'adapters/claude-code'), join(f.root, 'docs/agents/adapters/claude-code'), { recursive: true });
    cpSync(join(KIT, 'adapters/claude-code/statusline-settings.json'), join(f.root, 'scripts/adapters/claude-code/statusline-settings.json'));
    writeFileSync(join(f.root, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    f.env = { PATH: f.root + ':' + process.env.PATH };
    return f;
  }

  // The committed crew predates the change in main. A new clone and a new
  // worktree both get the old file, but only the worktree shares a Git directory.
  const crewFile = 'docs/agents/staffing.json';
  function restaffed() {
    const f = project();
    cpSync(join(KIT, 'scripts'), join(f.root, 'scripts'), { recursive: true });
    cpSync(join(REPO_ROOT, 'scripts/merge-settings.mjs'), join(f.root, 'scripts/merge-settings.mjs'));
    const old = structuredClone(staffing);
    for (const role of Object.keys(old.roles)) old.roles[role] = staffing.roles.shipwright;
    old.roles.swordsman = [{ ...staffing.roles.shipwright[0], model: 'other', reviews: ['stubco'] }];
    writeFileSync(join(f.root, crewFile), JSON.stringify(old));
    writeFileSync(join(f.root, '.nakama.conf'), 'main_branch=work\n');
    git(f.root, 'add', '.');
    git(f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'old crew');
    writeFileSync(join(f.root, crewFile), JSON.stringify(staffing));
    return f;
  }
  const setup = (cwd, ...args) => spawnSync(process.execPath, ['scripts/setup-crew.mjs', ...args], { cwd, encoding: 'utf8' });
  function repair(cwd, warning) {
    const command = warning.match(/node scripts\/setup-crew\.mjs (--sync-settings(?: --harness [\w-]+)?)/)?.[1];
    assert.ok(command, warning);
    const result = setup(cwd, ...command.split(' '));
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(cwd, claude.settings.target)), result.stdout || warning);
  }

  it('455: linked repair and navigator start use main staffing and templates but local settings', () => {
    const f = restaffed();
    const wt = join(f.root, '..', 'old worktree');
    git(f.root, 'worktree', 'add', '-q', '--detach', wt);
    const stale = readFileSync(join(wt, crewFile), 'utf8');
    writeFileSync(join(wt, 'docs/agents', claude.settings.template), '{}');
    writeFileSync(join(wt, 'docs/agents/adapters/claude-code/adapter.json'), '{}');
    const check = () => run({ ...f, root: wt }, ['--check', 'navigator', '--row', '1'], f.env);
    const before = check();
    assert.equal(before.status, 0, before.stderr);
    assert.match(before.stdout, notice);
    repair(wt, before.stdout);
    const after = check();
    assert.equal(after.status, 0, after.stderr);
    assert.doesNotMatch(after.stdout, /--sync-settings/);
    assert.equal(setup(wt, '--start-command').stdout, 'claude --model opus\n');
    writeFileSync(join(wt, claude.settings.target), '{"theme":"dark"}');
    assert.match(setup(wt, '--start-command').stderr, notice);
    assert.equal(setup(wt, '--sync-settings').status, 0);
    assert.doesNotMatch(check().stdout, /--sync-settings/);
    assert.equal(JSON.parse(readFileSync(join(wt, claude.settings.target))).theme, 'dark');
    assert.equal(readFileSync(join(wt, crewFile), 'utf8'), stale);
    assert.equal(existsSync(join(f.root, claude.settings.target)), false);
  });

  for (const option of ['--sync-settings', '--start-command']) {
    it(`455: ${option} refuses a linked tree with no verifiable main`, () => {
      const f = restaffed();
      const bare = join(f.root, '..', 'store.git');
      const wt = join(f.root, '..', 'orphan');
      git(f.root, 'clone', '-q', '--bare', '.', bare);
      git(bare, 'worktree', 'add', '-q', '--detach', wt);
      writeFileSync(join(wt, crewFile), JSON.stringify(staffing));
      const result = setup(wt, option);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /cannot verify the main checkout/i);
      assert.equal(existsSync(join(wt, claude.settings.target)), false);
    });
  }

  it('455: a stale independent clone can run the selected secondary row’s repair and recheck it', () => {
    const f = restaffed();
    const clone = join(f.root, '..', 'independent');
    const args = ['sniper', '27', '--row', '2', '--workspace', 'w1', '--cwd', clone];
    const launched = run(f, [...args, '--clone'], f.env);
    assert.equal(launched.status, 0, launched.stderr);
    assert.match(launched.stderr, notice);
    const stale = readFileSync(join(clone, crewFile), 'utf8');
    assert.doesNotMatch(stale, /claude-code/);
    repair(clone, launched.stderr);
    assert.match(launched.stderr, /--sync-settings --harness claude-code/);
    const again = run(f, [...args, '--dry-run'], f.env);
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stderr, /--sync-settings/);
    assert.equal(readFileSync(join(clone, crewFile), 'utf8'), stale);
    assert.equal(existsSync(join(f.root, claude.settings.target)), false);
  });

  it('455: --check, preview and launch see the selected secondary row without changing files', () => {
    const f = project();
    const args = ['sniper', '27', '--row', '2', '--workspace', 'w1'];
    const check = run(f, ['--check', 'sniper', '--row', '2'], f.env);
    assert.match(check.stdout, notice);
    for (const flags of [['--dry-run'], []]) {
      const result = run(f, [...args, ...flags], f.env);
      assert.match(result.stderr, notice);
      assert.equal(existsSync(join(f.root, claude.settings.target)), false);
    }
    assert.doesNotMatch(run(f, ['--check', 'sniper', '--row', '1'], f.env).stdout, notice);
  });

  for (const kind of ['worktree', 'clone', 'mapped clone']) {
    it(`455: the ${kind} lacks rules even though main has them`, async () => {
      const f = project();
      writeFileSync(join(f.root, '.nakama.conf'), 'main_branch=work\n');
      git(f.root, 'add', '.');
      git(f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
      const { mergeSettings } = await import('../scripts/merge-settings.mjs');
      mkdirSync(join(f.root, '.claude'));
      writeFileSync(join(f.root, claude.settings.target), mergeSettings(null, readFileSync(join(KIT, claude.settings.template), 'utf8')).text);
      const check = run(f, ['--check', 'sniper', '--row', '2'], f.env);
      assert.equal(check.status, 0, check.stdout + check.stderr);
      assert.doesNotMatch(check.stdout, /--sync-settings/);
      const folder = join(makeTempDir('nakama-settings-'), 'new');
      const flags = kind === 'worktree' ? ['--worktree', 't-27'] : ['--clone'];
      if (kind === 'mapped clone') {
        flags.push('--machine', 'box-a');
        f.env.STUB_MACHINES = readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list.tsv'), 'utf8')
          .replaceAll('<user@host>', 'user@example.com');
        writeFileSync(join(f.root, 'scp'), '#!/bin/sh\ncp "$4" "${5#*:}"\n', { mode: 0o755 });
        writeFileSync(join(f.root, 'ssh'), `#!/bin/sh
case "$5" in
  *--input-type*) exec node --input-type=commonjs - ;;
  *) exec sh -c "$5" ;;
esac
`, { mode: 0o755 });
      }
      const r = run(f, ['sniper', '27', '--row', '2', '--workspace', 'w1', '--cwd', folder, ...flags], f.env);
      assert.match(r.stderr, notice);
      assert.ok(existsSync(join(folder, '.git')));
      assert.equal(existsSync(join(folder, claude.settings.target)), false);
    });
  }

  it('455: relief checks the successor settings too', async t => {
    const { fixture, adapter } = await import('./helpers/relieve-fixtures.mjs');
    const f = fixture(t);
    f.start();
    f.handoff();
    const dir = join(f.root, 'docs/agents/adapters');
    cpSync(join(KIT, claude.settings.template), join(dir, 'stub/settings.template.json'));
    writeFileSync(join(dir, 'stub/adapter.json'), JSON.stringify({ ...adapter('node'),
      settings: { target: claude.settings.target, template: 'adapters/stub/settings.template.json' } }));
    assert.match(f.relieve().stderr, notice);
  });
});
