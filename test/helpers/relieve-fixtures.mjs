// Fixtures shared by the relieve test files. Not a test file itself: scripts/test.mjs runs *.test.mjs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO_ROOT } from './scratch-repo.mjs';

export { REPO_ROOT };
// Loaded this way so that a version without it fails its tests one by one.
export const relieving = await import('../../kit/scripts/relieve.mjs').catch(() => ({}));

export const DISPATCH = join(REPO_ROOT, 'kit/scripts/dispatch.mjs');
export const TICKET = 'docs/plans/feat/issues/27-thing.md';
export const HANDOFF = 'private/handoffs/2026-12-22-helmsman.md';
// Two boxes of Claude Code, as a pane showed them after a first turn and after a line was typed into the first.
const TEACH_BOX = `✻ Crunched for 9s · done 3:58 PM

────────────────────────────────────────────────────────────
❯
────────────────────────────────────────────────────────────
  41k / 1000k
  ⏵⏵ auto mode on (shift+tab to cycle)

────────────────────────────────────────────────────────────
  Teach auto mode about your environment?

  Auto mode works better when it knows your environment. Takes about a minute.

  ❯ 1. Yes
    2. Not now
    3. Don't show again

  enter to confirm · esc to cancel
`;
const TEACH_SETUP = `✻ Sautéed for 1s · done 3:59 PM

❯ /auto-mode-setup

────────────────────────────────────────────────────────────
  Teach auto mode about your environment?

  Claude Code reads this project, your recent Claude sessions, and optionally your shell history and other
  repositories. Claude analyzes this data and customizes auto mode to make better decisions.

    How you use Claude here     Mixed
  ❯ Also scan shell history     on
    Also scan your other repos  off

    Continue

  ↑/↓ to navigate · space to toggle · esc to cancel
`;

export const adapter = (command) => ({ harness: command === 'node' ? 'stub' : 'gone', name: 'Stub', subagents: false, start: { command, args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', providers: ['stubco', 'otherco'], trust: { kind: 'flag', flag: '--trust', checkedVersion: '1' } });
const ROLES = ['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'];
export const row = { harness: 'stub', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
export const staffing = {
  roles: {
    ...Object.fromEntries(ROLES.map((r) => [r, [row]])),
    helmsman: [row, { ...row, harness: 'gone', model: 'gone-1' }],
    swordsman: [{ ...row, model: 'other-1', provider: 'otherco', reviews: ['stubco'] }],
  },
  calls: { navigator: ['helmsman'] },
};

export const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
export const git = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();

export function executable(file, body) {
  writeFileSync(file, body);
  chmodSync(file, 0o755);
}

export function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-relieve-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'repo');
  mkdirSync(root);
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  for (const [name, command] of [['stub', 'node'], ['gone', 'no-such-harness-command']]) {
    mkdirSync(join(root, 'docs/agents/adapters', name), { recursive: true });
    writeFileSync(join(root, 'docs/agents/adapters', name, 'adapter.json'), JSON.stringify(adapter(command)));
  }
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  mkdirSync(join(root, 'private/handoffs'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), 'private/\n');
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, TICKET), '# 27\n');
  writeFileSync(join(root, '.nakama.conf'), 'main_branch=trunk\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');

  const log = join(dir, 'herdr.log');
  const state = join(dir, 'panes.json');
  const bin = join(dir, 'herdr.mjs');
  writeFileSync(state, JSON.stringify({ next: 1, agents: [], made: [], extra: [] }));
  executable(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n');
const machine = argv[0] === '--machine' ? argv[1] : '';
const a = machine ? argv.slice(2) : argv;
const flag = (name) => existsSync(${JSON.stringify(dir)} + '/' + name);
const state = JSON.parse(readFileSync(${JSON.stringify(state)}, 'utf8'));
const save = () => writeFileSync(${JSON.stringify(state)}, JSON.stringify(state));
const here = () => state.agents.filter((x) => x.machine === machine);
const out = (result) => console.log(JSON.stringify({ result }));
const fail = (why) => { console.error(why); process.exit(1); };
const none = (what) => fail(JSON.stringify({ error: { code: what + '_not_found' } }));
const step = a.slice(0, 2).join(' ');
// A pane made by \`tab create\` is there until it is closed, whether or not an agent runs in it.
const panes = () => [...here(), ...[...state.made, ...state.extra].filter((x) => x.machine === machine && !here().some((y) => y.pane_id === x.pane_id))];
if (step === 'machine list') console.log('1\\tbox\\tbox-target\\tmain\\tenabled\\n2\\tdock\\tdock-target\\tmain\\tenabled');
else if (step === 'pane list') out({ panes: panes() });
else if (step === 'pane get') { const pane = panes().find((x) => x.pane_id === a[2]); if (!pane) none('pane'); out({ pane }); }
else if (step === 'pane rename') { for (const x of [...state.agents, ...state.made]) if (x.machine === machine && x.pane_id === a[2]) x.label = a[3]; save(); out({}); }
else if (step === 'tab list') out({ tabs: [] });
else if (step === 'tab create') { if (flag('no-workspace')) fail('no such workspace'); const n = state.next++; state.made.push({ machine, pane_id: 'w1:p' + n, tab_id: 'w1:t' + n }); save(); out({ tab: { tab_id: 'w1:t' + n }, root_pane: { pane_id: 'w1:p' + n } }); }
else if (step === 'pane run' && state.agents.some((x) => x.machine === machine && x.pane_id === a[2])) {
  const agent = here().find((x) => x.pane_id === a[2]);
  // A question of the harness is up: the text is lost, and Enter picks the answer under the cursor.
  if (agent.box) agent.screen = ${JSON.stringify(TEACH_SETUP)}; else agent.screen += a[3];
  save();
}
else if (step === 'pane run') {
  if (flag('run-fails')) fail('pane run broke');
  // A harness starts with its first prompt, and reads the brief that names.
  const brief = /brief at (.+?) and do what it says/.exec(a[3])?.[1];
  const code = /then the code (\\w+)/.exec(a[3] + (brief && existsSync(brief) ? readFileSync(brief, 'utf8') : ''))?.[1];
  const box = code !== undefined && process.env.STANDBY === 'box';
  const screen = process.env.STANDBY === 'dead' ? 'Please log in' : (code ? '⏺ READY ' + code : '') + (box ? '\\n\\n' + ${JSON.stringify(TEACH_BOX)} : '');
  state.agents.push({ machine, pane_id: a[2], tab_id: a[2].replace(':p', ':t'), workspace_id: 'w1', cwd: ${JSON.stringify(root)}, name: null, label: state.made.find((x) => x.machine === machine && x.pane_id === a[2])?.label, brief, box, screen, ...(code && process.env.TURN ? { agent_status: process.env.TURN } : {}) }); save();
}
else if (step === 'agent rename') { if (flag('rename-fails')) fail('rename broke'); here().find((x) => x.pane_id === a[2]).name = a[3]; save(); out({}); }
else if (step === 'agent list') out({ agents: here() });
else if (step === 'agent get') {
  const agent = here().find((x) => x.name === a[2] || x.pane_id === a[2]);
  if (!agent) none('agent');
  out({ agent });
  // Once: another agent takes the pane right after it was looked at.
  if (flag('swap-after-look')) { rmSync(${JSON.stringify(dir)} + '/swap-after-look'); for (const x of here()) x.name = 'someone-else'; save(); }
}
else if (step === 'pane read') console.log(here().find((x) => x.pane_id === a.at(-1))?.screen ?? '');
else if (step === 'pane close') { if (!flag('close-ignored')) for (const k of ['agents', 'made']) state[k] = state[k].filter((x) => !(x.machine === machine && x.pane_id === a[2])); save(); out({}); }
else if (step === 'tab close') { for (const k of ['agents', 'made']) state[k] = state[k].filter((x) => !(x.machine === machine && x.tab_id === a[2])); save(); out({}); }
else out({});
`);
  // ssh to either saved machine runs the command here, with that machine's own codex home.
  const path = join(dir, 'path');
  mkdirSync(path);
  executable(join(path, 'ssh'), '#!/bin/sh\nfor last; do :; done\nCODEX_HOME="$BOX_CODEX_HOME" exec sh -c "$last"\n');

  // A successor that should answer gets a wait no busy machine uses up; only a test that waits for the end of it sets a short one.
  const environment = (env) => ({ ...cleanEnv(), PATH: `${path}:${process.env.PATH}`, SHELL: '/bin/sh', CODEX_HOME: join(dir, 'codex-here'), BOX_CODEX_HOME: join(dir, 'codex-box'), NAKAMA_REPO_ROOT: root, DISPATCH_HERDR: bin, DISPATCH_READY_WAIT_MS: env.STANDBY === 'dead' ? '2500' : '30000', DISPATCH_AGENT_WAIT_MS: '300', DISPATCH_WORK_WAIT_MS: '300', DISPATCH_TRUST_WAIT_MS: '100', HERDR_WORKSPACE_ID: 'w1', ...env });
  const run = (script, args, env = {}) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', timeout: 60000, env: environment(env) });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const callLog = () => readFileSync(join(root, '.git/calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const panes = () => JSON.parse(readFileSync(state, 'utf8'));
  const change = (fn) => { const s = panes(); fn(s); writeFileSync(state, JSON.stringify(s)); };
  const agents = () => panes().agents.map((x) => x.name);
  const sign = (text) => change((s) => { s.agents.at(-1).screen = `⏺ ${text}\n`; });
  const write = (text = 'To do: land ticket 27.\n', offsetMs = 2000) => {
    writeFileSync(join(root, HANDOFF), text);
    const at = new Date(Date.now() + offsetMs);
    utimesSync(join(root, HANDOFF), at, at);
  };
  // What a full helmsman does: writes its handoff, then signs the line that names it.
  const handoff = (text, offsetMs) => {
    write(text, offsetMs);
    if (panes().agents.length) sign(`NEEDS helmsman ticket-27: relieve me, handoff ${HANDOFF}`);
  };
  const start = (args = [], env = {}) => {
    const res = run(DISPATCH, ['helmsman', TICKET, '--caller', 'navigator', '--depth', '0', ...args], env);
    assert.equal(res.status, 0, res.stderr);
  };
  // Every relief test needs the relief itself: a dispatch that does not know --relieve fails it.
  const known = (res) => { assert.doesNotMatch(res.stderr, /unknown argument/); return res; };
  const relieve = (args = ['--handoff', HANDOFF], env = {}, agent = 'fe27-helmsman') => known(run(DISPATCH, ['helmsman', TICKET, '--relieve', agent, '--caller', 'navigator', ...args], env));
  // What changes a pane: nothing of these may happen on a refusal.
  const changes = ['pane close', 'pane run', 'tab create', 'pane split'];
  const touched = (since) => calls().slice(since).map((c) => (c[0] === '--machine' ? c.slice(2) : c).slice(0, 2).join(' '))
    .filter((s) => changes.includes(s));
  const refused = (res, why, since) => {
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, why);
    assert.deepEqual(touched(since), []);
  };
  // The successors that were given the wave: the ones whose go file is there.
  const working = () => panes().agents.filter((x) => x.brief && existsSync(x.brief.replace(/\.md$/, '.go'))).map((x) => x.name);
  const noWork = (res, why) => {
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, why);
    assert.ok(agents().includes('fe27-helmsman'), 'the old helmsman is still open');
    assert.deepEqual(working(), [], 'no successor was given work');
  };
  const refusedAtStop = (res, why, since) => {
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, why);
    assert.deepEqual(touched(since), ['tab create', 'pane run']);
    assert.deepEqual(working(), []);
  };
  return { dir, root, run, environment, start, relieve, handoff, write, sign, change, calls, callLog, panes, agents, touched, refused, refusedAtStop, working, noWork, flag: (name) => writeFileSync(join(dir, name), '') };
}

// A machine's default cap is 1 pane per model; only the pane being replaced is exempt during relief.
export const overlay = (f, maxPerModel, lanes = {}) => writeFileSync(join(f.root, '.git/machine-overlay.json'), JSON.stringify({ lanes, machines: { box: { maxPerModel } } }));
export const remote = (f, cwd = f.root) => { overlay(f, 4); f.start(['--machine', 'box', '--workspace', 'w1', '--cwd', cwd]); };
// The helmsman row mapped to the saved machine by the overlay, not by --machine.
export function mapped(f, extra = {}, cap = 4) {
  const changed = structuredClone(staffing);
  changed.roles.helmsman = [{ ...row, lane: 'far', ...extra }];
  writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(changed));
  overlay(f, cap, { far: { machine: 'box' } });
  f.start(['--workspace', 'w1', '--cwd', f.root]);
}
// A Herdr that runs `js` first (step, a, machine, fail in scope), then the fixture's own stand-in.
export function around(f, js) {
  const bin = join(f.dir, 'around.mjs');
  executable(bin, `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const machine = argv[0] === '--machine' ? argv[1] : '';
const a = machine ? argv.slice(2) : argv;
const step = a.slice(0, 2).join(' ');
const stateFile = ${JSON.stringify(join(f.dir, 'panes.json'))};
const fail = (why) => { console.error(why); process.exit(1); };
${js}
const res = spawnSync(${JSON.stringify(join(f.dir, 'herdr.mjs'))}, argv, { encoding: 'utf8' });
process.stdout.write(res.stdout); process.stderr.write(res.stderr); process.exit(res.status);
`);
  return { DISPATCH_HERDR: bin };
}
// The go file of the successor cannot be made: a folder is in its place by the time the old pane is closed.
export const noGo = (f) => around(f, `if (step === 'pane close') { const { mkdirSync } = await import('node:fs'); mkdirSync(JSON.parse(readFileSync(stateFile, 'utf8')).agents.at(-1).brief.replace(/\\.md$/, '.go')); }`);
// Runs the line a call printed as a command, in a shell, exactly as printed.
export function printed(f, res, env = {}) {
  const command = /^ {2}(\S.*)$/m.exec(res.stderr)?.[1];
  assert.ok(command, res.stderr);
  return spawnSync('sh', ['-c', command], { cwd: f.root, encoding: 'utf8', env: f.environment(env) });
}
export const alive = (f) => f.agents().includes('fe27-helmsman');

// Stand-in Herdr closer to the real one: a pane made by `tab create` is listed until it is closed, even when
// nothing runs in it. `behave` is JS run first, with `step`, `a`, `machine`, `n` (how often this step was asked).
export function realer(f, behave = '') {
  const file = join(f.dir, 'realer.mjs');
  const log = join(f.dir, 'herdr.log');
  executable(file, `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const machine = argv[0] === '--machine' ? argv[1] : '';
const a = machine ? argv.slice(2) : argv;
const step = a.slice(0, 2).join(' ');
appendFileSync(${JSON.stringify(join(f.dir, 'asked.log'))}, step + '\\n');
const n = readFileSync(${JSON.stringify(join(f.dir, 'asked.log'))}, 'utf8').split('\\n').filter((l) => l === step).length;
const say = (result) => { console.log(JSON.stringify({ result })); process.exit(0); };
const no = (why) => { console.error(why); process.exit(1); };
const calls = () => readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').map((l) => JSON.parse(l)).map((c) => (c[0] === '--machine' ? { m: c[1], c: c.slice(2) } : { m: '', c }));
${behave}
const res = spawnSync(${JSON.stringify(join(f.dir, 'herdr.mjs'))}, argv, { encoding: 'utf8' });
if (step === 'pane list' && res.status === 0) {
  const { panes } = JSON.parse(res.stdout).result;
  let made = 0;
  const open = new Map();
  for (const { m, c } of calls()) {
    const s = c.slice(0, 2).join(' ');
    if (s === 'tab create') { made += 1; open.set('w1:p' + made, m); }
    if (s === 'pane close' || s === 'tab close') open.delete(c[2].replace(':t', ':p'));
  }
  for (const [id, m] of open) if (m === machine && !panes.some((p) => p.pane_id === id)) panes.push({ pane_id: id });
  say({ panes });
}
process.stdout.write(res.stdout); process.stderr.write(res.stderr); process.exit(res.status);
`);
  return { DISPATCH_HERDR: file };
}

export const wt = (f, js) => around(f, `const S = () => JSON.parse(readFileSync(stateFile, 'utf8')); const W = (s) => writeFileSync(stateFile, JSON.stringify(s)); const mark = (n) => { const p = ${JSON.stringify(f.dir)} + '/m-' + n; const had = existsSync(p); writeFileSync(p, ''); return !had; };\n` + js);
export const staff = (f, fn) => { const s = structuredClone(staffing); fn(s); writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify(s)); };
