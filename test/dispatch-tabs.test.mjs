// Clears GIT_* for the whole process, so the fixture's git cannot reach the caller's repo.
import './helpers/scratch-repo.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planTab, handles, herdr, readPaneSplit, splitSizes, parseMinPane, parseDispatchArgs, validateDispatchArgs, USAGE, PANE_FLOOR, SPLIT_RATIO } from '../kit/scripts/dispatch-core.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const DISPATCH = fileURLToPath(new URL('../kit/scripts/dispatch.mjs', import.meta.url));
const row = { model: 'stub-1' };

// Layout panes as `herdr pane layout` gives them. Every pane is roomy unless a rect is given.
const ROOMY = { x: 0, y: 0, width: 400, height: 200 };
const rect = (width, height) => ({ x: 0, y: 0, width, height });
const paneOf = (id, r = ROOMY) => ({ pane_id: id, rect: r });

// A world with one ticket tab `fe27 thing` holding the given pane numbers.
function world(n, { label = 'fe27 thing', tab = 'w1:t3' } = {}) {
  const ids = Array.from({ length: n }, (_, i) => `w1:p${i + 4}`);
  return {
    tabs: [{ tab_id: 'w1:t1', label: 'shell', pane_count: 1 }, ...(n ? [{ tab_id: tab, label, pane_count: n }] : [])],
    agents: ids.map((p, i) => ({ name: i === 0 ? 'fe27-franky' : `fe27-zed-${i}`, pane_id: p, tab_id: tab })),
    layouts: n ? { [tab]: ids.map((id) => paneOf(id)) } : {},
  };
}
const plan = (w, extra = {}) => planTab({ label: 'fe27 thing', what: 'fe27', ...w, ...extra });

describe('planTab: one tab per ticket, golden split', () => {
  it('first call opens the ticket tab', () => {
    assert.deepEqual(plan(world(0)), { action: 'tab', label: 'fe27 thing' });
  });
  it('second call splits the only pane right', () => {
    assert.deepEqual(plan(world(1)), { action: 'split', pane: 'w1:p4', direction: 'right', ratio: 0.618, tab: 'w1:t3' });
  });
  it('third call splits the newest pane down', () => {
    assert.deepEqual(plan(world(2)), { action: 'split', pane: 'w1:p5', direction: 'down', ratio: 0.618, tab: 'w1:t3' });
  });
  it('fourth call splits the newest pane right', () => {
    assert.deepEqual(plan(world(3)), { action: 'split', pane: 'w1:p6', direction: 'right', ratio: 0.618, tab: 'w1:t3' });
  });
  it('newest is the highest pane number, not the last listed', () => {
    const w = world(2);
    w.layouts['w1:t3'] = ['w1:p9', 'w1:p10'].map((id) => paneOf(id));
    w.agents[0].pane_id = 'w1:p9'; w.agents[1].pane_id = 'w1:p10';
    assert.equal(plan(w).pane, 'w1:p10');
  });
  const newestOf = (ids) => {
    const w = world(ids.length);
    w.layouts['w1:t3'] = ids.map((id) => paneOf(id));
    return plan(w).pane;
  };
  it('newest by Herdr id order: letter-ended ids, whatever the listed order', () => {
    assert.equal(newestOf(['wV:p2A', 'wV:p2B', 'wV:p2C']), 'wV:p2C');
    assert.equal(newestOf(['wV:p2C', 'wV:p2A', 'wV:p2B']), 'wV:p2C');
    assert.equal(newestOf(['wV:p2B', 'wV:p2C', 'wV:p2D']), 'wV:p2D');
    assert.equal(newestOf(['wV:p2D', 'wV:p2B', 'wV:p2C']), 'wV:p2D');
    assert.equal(newestOf(['wV:p2E', 'wV:p2G', 'wV:p2H']), 'wV:p2H');
    assert.equal(newestOf(['wV:p2J', 'wV:p2H', 'wV:p2G']), 'wV:p2J');
    assert.equal(newestOf(['wV:p29', 'wV:p2A', 'wV:p2B']), 'wV:p2B');
  });
  it('newest: digit-only, mixed-length, prefixed and wrapped ids', () => {
    assert.equal(newestOf(['w1:p4', 'w1:p6', 'w1:p5']), 'w1:p6');
    assert.equal(newestOf(['w1:p10', 'w1:p9']), 'w1:p10');
    assert.equal(newestOf(['wV:p2Z', 'wV:p30']), 'wV:p30');
    assert.equal(newestOf(['wV:p28', 'wV:p29', 'wV:p2A']), 'wV:p2A');
  });
  it('a fifth call that fits still splits: the count of panes is no limit', () => {
    assert.deepEqual(plan(world(4)), { action: 'split', pane: 'w1:p7', direction: 'down', ratio: 0.618, tab: 'w1:t3' });
  });
  it('a closed ticket tab means a new tab', () => {
    const w = world(2);
    w.tabs = w.tabs.filter((t) => t.tab_id !== 'w1:t3');
    assert.deepEqual(plan(w), { action: 'tab', label: 'fe27 thing' });
  });
  it('two open tabs with the label: open a new one, never pick', () => {
    const w = world(1);
    w.tabs.push({ tab_id: 'w1:t8', label: 'fe27 thing', pane_count: 1 });
    w.agents.push({ name: 'fe27-x', pane_id: 'w1:p30', tab_id: 'w1:t8' });
    w.layouts['w1:t8'] = [paneOf('w1:p30')];
    assert.deepEqual(plan(w), { action: 'tab', label: 'fe27 thing' });
  });
  it('a tab with the label but none of this ticket\'s agents is not the ticket tab', () => {
    const w = world(1);
    w.agents = [{ name: 'other-agent', pane_id: 'w1:p4', tab_id: 'w1:t3' }];
    assert.deepEqual(plan(w), { action: 'tab', label: 'fe27 thing' });
  });
  it('a best-of-N attempt always gets its own blind tab', () => {
    assert.deepEqual(plan(world(2), { attempt: 1, label: 'fe27 zed 1' }), { action: 'tab', label: 'fe27 zed 1' });
  });
  it('floor and ratio are the ticket\'s', () => {
    assert.deepEqual(PANE_FLOOR, { cols: 60, rows: 15 });
    assert.equal(SPLIT_RATIO, 0.618);
  });
});

describe('the usable-size floor', () => {
  const sizes = (width, height, direction) => {
    const { kept, fresh } = splitSizes({ rect: rect(width, height), direction });
    return [kept, fresh].map((p) => `${p.cols}x${p.rows}`);
  };
  // A ticket tab whose newest pane has this size, with `n` panes in it.
  const tight = (n, width, height) => {
    const w = world(n);
    w.layouts['w1:t3'].at(-1).rect = rect(width, height);
    return w;
  };

  it('predicts the 188x47 sequence', () => {
    assert.deepEqual(sizes(188, 47, 'right'), ['116x47', '72x47']);
    assert.deepEqual(sizes(72, 47, 'down'), ['72x29', '72x18']);
    assert.deepEqual(sizes(72, 18, 'right'), ['44x18', '28x18']);
  });
  it('rounds as Herdr does: sizes measured on a real 120x40 tab', () => {
    assert.deepEqual(sizes(120, 40, 'right'), ['74x40', '46x40']);
    assert.deepEqual(sizes(46, 40, 'down'), ['46x25', '46x15']);
  });
  it('on a 188x47 tab calls 2 and 3 split and call 4 opens `<label> 2`', () => {
    assert.equal(plan(tight(1, 188, 47)).direction, 'right');
    assert.equal(plan(tight(2, 72, 47)).direction, 'down');
    assert.deepEqual(plan(tight(3, 72, 18)), { action: 'tab', label: 'fe27 thing 2' });
  });
  it('the next call splits in the overflow tab, and a full one leads to `<label> 3`', () => {
    const w = tight(3, 72, 18);
    w.tabs.push({ tab_id: 'w1:t9', label: 'fe27 thing 2', pane_count: 1 });
    w.agents.push({ name: 'fe27-doc', pane_id: 'w1:p20', tab_id: 'w1:t9' });
    w.layouts['w1:t9'] = [paneOf('w1:p20', rect(188, 47))];
    assert.deepEqual(plan(w), { action: 'split', pane: 'w1:p20', direction: 'right', ratio: 0.618, tab: 'w1:t9' });
    w.layouts['w1:t9'] = [paneOf('w1:p20', rect(100, 47))];
    assert.deepEqual(plan(w), { action: 'tab', label: 'fe27 thing 3' });
  });
  it('rows alone refuse a split: 100x20 down gives 12 rows', () => {
    const check = splitSizes({ rect: rect(100, 20), direction: 'down' });
    assert.deepEqual(check.kept, { cols: 100, rows: 12, ok: false });
    assert.deepEqual(plan(tight(2, 100, 20)), { action: 'tab', label: 'fe27 thing 2' });
  });
  it('one pane under the floor is enough: 120 columns gives 74 and 46', () => {
    const check = splitSizes({ rect: rect(120, 47), direction: 'right' });
    assert.deepEqual([check.kept.ok, check.fresh.ok, check.ok], [true, false, false]);
  });
  it('a pane exactly at the floor passes', () => {
    assert.equal(splitSizes({ rect: rect(158, 15), direction: 'right' }).ok, true);
    assert.equal(splitSizes({ rect: rect(158, 14), direction: 'right' }).ok, false);
  });
  it('--min-pane 28x10 lets the 44x18 and 28x18 split through; 40x10 does not', () => {
    assert.equal(plan(tight(3, 72, 18), { floor: parseMinPane('40x10') }).action, 'tab');
    assert.equal(plan(tight(3, 72, 18), { floor: parseMinPane('28x10') }).action, 'split');
  });
  it('a pane with no readable rect opens a new tab and says why, never a blind split', () => {
    for (const bad of [undefined, null, {}, { width: 188 }, { width: '188', height: 47 }, { width: 0, height: 47 }, { width: NaN, height: 47 }]) {
      const w = world(1);
      w.layouts['w1:t3'][0].rect = bad;
      const p = plan(w);
      assert.equal(p.action, 'tab');
      assert.equal(p.label, 'fe27 thing 2');
      assert.match(p.say, /size of pane w1:p4.*new tab/);
    }
  });
  it('a layout that cannot be read at all also says why, and skips over later tabs of the ticket', () => {
    const w = world(1);
    w.layouts = {};
    assert.match(plan(w).say, /layout of tab fe27 thing.*new tab/);
    w.tabs.push({ tab_id: 'w1:t9', label: 'fe27 thing 2', pane_count: 1 });
    w.agents.push({ name: 'fe27-doc', pane_id: 'w1:p20', tab_id: 'w1:t9' });
    w.layouts['w1:t9'] = [paneOf('w1:p20')];
    const p = plan(w);
    assert.deepEqual([p.action, p.label], ['tab', 'fe27 thing 3']);
  });
  it('parses --min-pane and refuses a bad value with the expected form', () => {
    assert.deepEqual(parseMinPane('40x10'), { cols: 40, rows: 10 });
    assert.deepEqual(validateDispatchArgs(parseDispatchArgs(['sniper', '27', '--min-pane', '40x10'])), []);
    for (const bad of ['40', '40x', 'x10', '40X10', '0x10', '40x0', '-4x10', '40x10x2', '4.5x10', ' 40x10', '']) {
      assert.equal(parseMinPane(bad), null, bad);
      assert.match(validateDispatchArgs(parseDispatchArgs(['sniper', '27', `--min-pane=${bad}`])).join(' '), /--min-pane .*<cols>x<rows>/, bad);
    }
    assert.match(validateDispatchArgs(parseDispatchArgs(['--check', '--min-pane', '40x10'])).join(' '), /--min-pane applies only to a start/);
    assert.match(USAGE, /--min-pane <cols>x<rows>/);
  });
});

describe('helm label', () => {
  it('the helmsman keeps its own tab, never its crew\'s label', () => {
    const crew = handles({ what: 'fe27', who: 'franky', slug: 'thing', row });
    const helm = handles({ what: 'fe27', who: 'jinbe', slug: 'thing', row, role: 'helmsman' });
    assert.equal(helm.tab, 'fe27 thing · helm');
    assert.notEqual(helm.tab, crew.tab);
    assert.equal(helm.pane, 'jinbe · stub-1');
    assert.equal(helm.agent, 'fe27-jinbe');
  });
  it('the helm tab is not mistaken for the crew tab by the planner', () => {
    const w = world(1, { label: 'fe27 thing · helm' });
    assert.deepEqual(plan(w), { action: 'tab', label: 'fe27 thing' });
  });
});

describe('herdr builders and readers', () => {
  it('builds list, layout and split calls', () => {
    assert.deepEqual(herdr.tabList({ workspace: 'w1' }), ['tab', 'list', '--workspace', 'w1']);
    assert.deepEqual(herdr.agentList(), ['agent', 'list']);
    assert.deepEqual(herdr.paneLayout({ pane: 'w1:p4' }), ['pane', 'layout', '--pane', 'w1:p4']);
    assert.deepEqual(herdr.paneSplit({ pane: 'w1:p4', direction: 'down', ratio: 0.618, cwd: '/x' }), ['pane', 'split', 'w1:p4', '--direction', 'down', '--ratio', '0.618', '--cwd', '/x', '--no-focus']);
  });
  it('reads a split result', () => {
    assert.equal(readPaneSplit('{"result":{"pane":{"pane_id":"w1:p9"}}}'), 'w1:p9');
    assert.equal(readPaneSplit('nope'), null);
  });
});

// ---- wiring, with a fake herdr that keeps state ----
const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'] };
const claude = stub;
function fixture(opts = {}) {
  const root = makeTempRoot('tabs-');
  const srow = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
  const staff = {
    roles: Object.fromEntries(['navigator', 'helmsman', 'shipwright', 'sniper', 'musician', 'doctor', 'cook', 'archaeologist'].map((r) => [r, [srow]]).concat([['swordsman', [{ ...srow, provider: 'otherco', reviews: ['stubco'] }]]])),
    calls: { navigator: ['helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'], helmsman: ['shipwright', 'sniper'], shipwright: ['sniper', 'doctor'] },
  };
  const run = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  run('init', '-q');
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staff));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  run('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
  const linked = `${root}-linked`;
  run('worktree', 'add', '-q', '--detach', linked);
  const log = join(root, '..', `${root.split('/').pop()}-herdr.log`);
  const state = join(root, '..', `${root.split('/').pop()}-herdr.json`);
  const bin = join(root, '..', `${root.split('/').pop()}-herdr.mjs`);
  writeFileSync(state, JSON.stringify({ tabs: [], panes: {}, rects: {}, next: 4 }));
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const st = JSON.parse(readFileSync(${JSON.stringify(state)}, 'utf8'));
const save = () => writeFileSync(${JSON.stringify(state)}, JSON.stringify(st));
const flag = (n) => a[a.indexOf(n) + 1];
const ws = flag('--workspace') ?? 'w1';
const out = (r) => console.log(JSON.stringify({ result: r }));
if (a[0] === 'tab' && a[1] === 'list') out({ tabs: st.tabs.map((t) => ({ tab_id: t.id, workspace_id: ws, label: t.label, pane_count: st.panes[t.id].length })) });
else if (a[0] === 'tab') { const n = st.next++; const t = { id: ws + ':t' + n, label: flag('--label') }; st.tabs.push(t); st.panes[t.id] = [ws + ':p' + n]; st.rects[ws + ':p' + n] = { x: 0, y: 0, width: 188, height: 47 }; save(); out({ tab: { tab_id: t.id }, root_pane: { pane_id: ws + ':p' + n } }); }
else if (a[0] === 'agent' && a[1] === 'list') out({ agents: st.tabs.flatMap((t) => st.panes[t.id].map((p) => ({ name: (st.names ?? {})[p] ?? 'x', pane_id: p, tab_id: t.id }))) });
else if (a[0] === 'agent' && a[1] === 'rename') { st.names = { ...(st.names ?? {}), [a[2]]: a[3] }; save(); out({}); }
else if (a[0] === 'pane' && a[1] === 'layout') { st.nl = (st.nl ?? 0) + 1; save(); if (st.nl === ${JSON.stringify(opts.failLayoutNth ?? 0)}) { console.error('layout failed'); process.exit(1); } const t = st.tabs.find((t) => st.panes[t.id].includes(flag('--pane'))); out({ layout: { panes: st.panes[t.id].map((p) => (${JSON.stringify(opts.noRect ?? false)} ? { pane_id: p } : { pane_id: p, rect: st.rects[p] })) } }); }
else if (a[0] === 'pane' && a[1] === 'split') { if (${JSON.stringify(opts.refuseSplit ?? false)}) { console.error('split refused'); process.exit(1); } const t = st.tabs.find((t) => st.panes[t.id].includes(a[2])); const n = st.next++; const p = t.id.split(':')[0] + ':p' + n; st.panes[t.id].push(p);
  const old = st.rects[a[2]]; const side = flag('--direction') === 'right' ? 'width' : 'height'; const kept = Math.round(old[side] * Number(flag('--ratio')));
  st.rects[p] = { ...old, [side]: old[side] - kept }; st.rects[a[2]] = { ...old, [side]: kept }; save(); out(${JSON.stringify(opts.splitNoId ?? false)} ? {} : { pane: { pane_id: p } }); }
else if (a[0] === 'agent' && a[1] === 'get') out({ agent: { agent_status: 'working' } });
else out({});
`);
  chmodSync(bin, 0o755);
  return { root, linked, bin, log, state };
}
function dispatch(f, argv) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HERDR_')));
  return spawnSync('node', [DISPATCH, ...argv], { encoding: 'utf8', cwd: f.root, env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_AGENT_WAIT_MS: '1000' } });
}
// A builder never starts in the main checkout, so a shipwright start names a linked worktree.
const build = (f, ...rest) => dispatch(f, ['shipwright', '27', '--workspace', 'w1', '--cwd', f.linked, ...rest]);
const calls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const stateOf = (f) => JSON.parse(readFileSync(f.state, 'utf8'));

describe('dispatch wiring (stateful fake herdr)', () => {
  it('first call creates the tab; second call splits it right', () => {
    const f = fixture();
    const r1 = dispatch(f, ['sniper', '27', '--workspace', 'w1']);
    assert.equal(r1.status, 0, r1.stderr);
    const r2 = build(f);
    assert.equal(r2.status, 0, r2.stderr);
    const st = stateOf(f);
    assert.equal(st.tabs.length, 1);
    assert.equal(st.panes[st.tabs[0].id].length, 2);
    const split = calls(f).find((c) => c[0] === 'pane' && c[1] === 'split');
    assert.ok(split, 'a split was made');
    assert.deepEqual(split.slice(3, 7), ['--direction', 'right', '--ratio', '0.618']);
    assert.match(r2.stdout, /split/);
  });
  const start3 = (f) => {
    for (const role of ['sniper', 'shipwright', 'doctor']) {
      const r = role === 'shipwright' ? build(f) : dispatch(f, [role, '27', '--workspace', 'w1']);
      assert.equal(r.status, 0, r.stderr);
    }
  };
  it('on a 188x47 tab the fourth call opens the overflow tab and the fifth splits in it', () => {
    const f = fixture();
    start3(f);
    assert.equal(stateOf(f).tabs.length, 1);
    assert.equal(dispatch(f, ['cook', '27', '--workspace', 'w1']).status, 0);
    const [first, second] = stateOf(f).tabs;
    assert.equal(second.label, `${first.label} 2`);
    assert.equal(dispatch(f, ['musician', '27', '--workspace', 'w1']).status, 0);
    const st = stateOf(f);
    assert.deepEqual(st.tabs.map((t) => st.panes[t.id].length), [3, 2]);
  });
  it('--min-pane reaches the planner: a low floor splits the fourth call too', () => {
    const f = fixture();
    start3(f);
    const r = dispatch(f, ['cook', '27', '--workspace', 'w1', '--min-pane', '28x10']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(stateOf(f).tabs.length, 1);
  });
  it('a layout with no rect opens a new tab, prints why and never splits', () => {
    const f = fixture({ noRect: true });
    assert.equal(dispatch(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const r = build(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /could not read the size of pane w1:p4.*new tab/);
    assert.equal(stateOf(f).tabs.length, 2);
    assert.ok(!calls(f).some((c) => c[0] === 'pane' && c[1] === 'split'));
  });
  it('a bad --min-pane is refused before any herdr call', () => {
    const f = fixture();
    const r = dispatch(f, ['sniper', '27', '--workspace', 'w1', '--min-pane', '60']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /<cols>x<rows>/);
    assert.equal(calls(f).length, 0);
  });
  it('a refused split falls back to a new tab, says so, and the call still starts', () => {
    const f = fixture({ refuseSplit: true });
    assert.equal(dispatch(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const r = build(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /split.*refused|refused.*split/i);
    assert.equal(stateOf(f).tabs.length, 2);
    assert.ok(calls(f).some((c) => c[0] === 'pane' && c[1] === 'run' && c[2] === 'w1:p5'));
  });
  it('a failed pre-split layout with no id in the split output adopts no pane: falls back to a new tab', () => {
    // layout calls: 1 = planning (first call has no tab, so none), then plan for call 2 = 1, pre-split = 2
    const f = fixture({ failLayoutNth: 2, splitNoId: true });
    assert.equal(dispatch(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const r = build(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /refused|did not/i);
    assert.equal(stateOf(f).tabs.length, 2);
    const runs = calls(f).filter((c) => c[0] === 'pane' && c[1] === 'run').map((c) => c[2]);
    assert.equal(runs.filter((x) => x === 'w1:p4').length, 1, 'the first tab pane was not reused');
    assert.equal(runs.length, 2);
  });
  it('a missing split id with a good pre-split snapshot showing one new pane still works', () => {
    const f = fixture({ splitNoId: true });
    assert.equal(dispatch(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const r = build(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /split pane/);
    assert.equal(stateOf(f).tabs.length, 1);
  });
  it('--dry-run makes zero herdr calls', () => {
    const f = fixture();
    const r = dispatch(f, ['sniper', '27', '--workspace', 'w1', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(calls(f).length, 0);
  });
  it('--attempt keeps its own tab and never lists or splits', () => {
    const f = fixture();
    assert.equal(dispatch(f, ['sniper', '27', '--workspace', 'w1']).status, 0);
    const before = calls(f).length;
    const r = build(f, '--attempt', '1');
    assert.equal(r.status, 0, r.stderr);
    const after = calls(f).slice(before);
    assert.ok(after.every((c) => !(c[0] === 'pane' && c[1] === 'split')));
    assert.ok(after.every((c) => !(c[0] === 'tab' && c[1] === 'list')));
    assert.equal(stateOf(f).tabs.length, 2);
  });
  it('the helmsman opens its own `· helm` tab', () => {
    const f = fixture();
    const r = dispatch(f, ['helmsman', '27', '--workspace', 'w1']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(stateOf(f).tabs[0].label, / · helm$/);
  });
});
