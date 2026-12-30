import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, cpSync, existsSync, realpathSync, readFileSync as read } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  featureCode, featureCodeClashes, whoFor, handles, agentCandidates, planTab, herdr, agentNameProblem, parseDispatchArgs, validateDispatchArgs, USAGE,
} from '../kit/scripts/dispatch-core.mjs';
import { parseLog, openCalls, reviewResults } from '../kit/scripts/call-log.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');
const row = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };

describe('what: feature code plus ticket number', () => {
  it('uses initials of a hyphenated folder and two characters of a one-word folder', () => {
    assert.equal(featureCode('docs/plans/crew-expansion/issues/11-call-log.md').what, 'ce11');
    assert.equal(featureCode('docs/plans/multi-lane/issues/01-x.md').what, 'ml01');
    assert.equal(featureCode('docs/plans/v1/issues/22-manifest.md').what, 'v122');
    assert.equal(featureCode('docs/plans/crew-visibility/issues/3-a.md').what, 'cv3');
    assert.equal(featureCode('docs/plans/billing/issues/07-x.md').what, 'bi07');
    assert.equal(featureCode('docs/plans/billing/issues/07-x.md').slug, 'x');
    assert.equal(featureCode('docs/plans/multi-lane/issues/11-call-log.md').slug, 'call-log');
  });
  it('gives null for a path that is not a ticket file', () => {
    assert.equal(featureCode('somewhere/else.md'), null);
  });
  it('reports two features that share a code', () => {
    const clashes = featureCodeClashes(['crew-expansion', 'cold-estuary', 'multi-lane', 'billing']);
    assert.deepEqual(clashes, [{ code: 'ce', features: ['crew-expansion', 'cold-estuary'] }]);
    assert.deepEqual(featureCodeClashes(['crew-expansion', 'multi-lane', 'v1']), []);
  });
});

describe('who: the role card nickname', () => {
  it('reads the Nickname line, lowercased', () => {
    assert.equal(whoFor('# Sniper\n\nNickname: Fixture\n\nbody', 'sniper'), 'fixture');
    assert.equal(whoFor('# Sniper\nNickname: Zed\n', 'sniper'), 'zed');
  });
  it('falls back to the role with no such line or no card', () => {
    assert.equal(whoFor('# Sniper\n\nbody', 'sniper'), 'sniper');
    assert.equal(whoFor(null, 'cook'), 'cook');
  });
});

describe('handles: tab, pane and agent name', () => {
  const base = { what: 'ce11', who: 'zed', slug: 'call-log', row };
  it('fits the longest job, a long feature code, ticket and relief suffix in 32 characters', () => {
    const role = 'archaeologist';
    const ticket = featureCode('docs/plans/a-b-c-d-e-f-g-h-i-j-k-l-m-n-o-p/issues/492-test.md');
    const names = handles({ ...ticket, numbered: true, role, who: role, row, earlier: 9 });
    assert.equal(names.agent, 'abcdefghijklmnop492-archaeolo-10');
    assert.equal(agentNameProblem(names.agent), null);
    assert.equal(names.pane, 'archaeologist · stub-1');
  });
  it('keeps numbered ticket labels and call suffixes unchanged', () => {
    const ticket = { ...featureCode('v1/issues/88-pane-limit-is-a-usable-size-floor.md'), role: 'helmsman', who: 'jinbe', row, numbered: true };
    assert.deepEqual(handles(ticket), {
      tab: 'v188 pane-limit-is-a-usable-size-floor · helm', pane: 'jinbe · stub-1', agent: 'v188-jinbe',
    });
    assert.equal(handles({ ...ticket, attempt: 3 }).agent, 'v188-jinbe-3');
    assert.equal(handles({ ...ticket, earlier: 1 }).agent, 'v188-jinbe-2');
    assert.equal(handles({ ...ticket, slug: 'v188-update' }).tab, 'v188 v188-update · helm');
  });
  it('drops repeated parts and boundary words for other roles', () => {
    const survey = { ...base, role: 'sniper', what: 'crew-survey', slug: 'crew-survey' };
    assert.equal(handles(survey).tab, 'crew-survey');
    assert.equal(handles({ ...survey, slug: 'survey-results' }).tab, 'crew-survey results');
    assert.equal(handles({ ...survey, who: 'stub' }).pane, 'stub · 1');
  });
  it('single build', () => {
    const h = handles(base);
    assert.deepEqual(h, { tab: 'ce11 call-log', pane: 'zed · stub-1', agent: 'ce11-zed' });
    assert.notEqual(h.tab, h.pane);
  });
  it('a second and third call of the same role get -2 and -3 on the agent only', () => {
    const first = handles({ ...base, earlier: 0 });
    assert.deepEqual(first, handles(base));
    const second = handles({ ...base, earlier: 1 });
    const third = handles({ ...base, earlier: 2 });
    assert.equal(second.agent, 'ce11-zed-2');
    assert.equal(third.agent, 'ce11-zed-3');
    assert.equal(second.tab, first.tab);
    assert.equal(second.pane, first.pane);
  });
  it('continues the call count and fits retries into 32 characters', () => {
    const stem = 'a'.repeat(30);
    const names = [...agentCandidates(stem + '-9', 9)];
    assert.equal(names[0], stem + '-9');
    assert.equal(names[1], stem.slice(0, 29) + '-10');
    assert.ok(names.every(name => agentNameProblem(name) === null));
  });
  it('the same inputs always give the same name', () => {
    assert.deepEqual(handles({ ...base, earlier: 4 }), handles({ ...base, earlier: 4 }));
    assert.equal(handles({ ...base, earlier: 4 }).agent, 'ce11-zed-5');
  });
  it('an attempt keeps -k and ignores the count', () => {
    const h = handles({ ...base, attempt: 2, earlier: 5 });
    assert.equal(h.agent, 'ce11-zed-2');
    assert.ok(!JSON.stringify(h).includes('stub-1'));
  });
  it('attempt k of best-of-N is blind: no model or harness anywhere', () => {
    const h = handles({ ...base, attempt: 2 });
    assert.deepEqual(h, { tab: 'ce11 zed 2', pane: 'zed 2', agent: 'ce11-zed-2' });
    for (const v of Object.values(h)) {
      assert.ok(!v.includes('stub-1') && !v.includes('stub-harness'), v);
    }
    assert.notEqual(h.tab, h.pane);
  });
  it('after the pick the label may show the model', () => {
    const h = handles({ ...base, attempt: 2, revealed: true });
    assert.equal(h.pane, 'zed · stub-1 2');
    assert.match(h.tab, /stub-1/);
    assert.equal(h.agent, 'ce11-zed-2');
  });
  it('agent names are lowercase words that herdr agent rename takes as one argument', () => {
    const h = handles({ ...base, who: 'Zed', what: 'CE11' });
    assert.match(h.agent, /^[a-z0-9]+(-[a-z0-9]+)+$/);
  });
  it('validates the agent name against the herdr pattern', () => {
    assert.equal(agentNameProblem('ce11-zed-2'), null);
    assert.match(agentNameProblem('1abc'), /1abc/);
    assert.match(agentNameProblem('a'.repeat(33)), /a{33}/);
    assert.deepEqual(herdr.agentGet({ target: 'w1:p7' }), ['agent', 'get', 'w1:p7']);
  });
  it('the agent name goes by herdr agent rename <target> <name>', () => {
    assert.deepEqual(herdr.agentRename({ target: 'w1:p7', name: 'ce11-zed' }), ['agent', 'rename', 'w1:p7', 'ce11-zed']);
  });
});

describe('planTab with a shortened agent name', () => {
  for (const [what, who] of [['foo-zoro', 'zoro'], ['sniper', 'sniper']]) {
    it(`splits the existing tab when the agent is named ${what}`, () => {
      const { tab: label, agent } = handles({ what, who, slug: what, row });
      assert.equal(agent, what);
      const plan = planTab({
        what, label, tabs: [{ tab_id: 'w1:t1', label }],
        agents: [{ name: agent, tab_id: 'w1:t1', pane_id: 'w1:p1' }],
        layouts: { 'w1:t1': [{ pane_id: 'w1:p1', rect: { x: 0, y: 0, width: 188, height: 47 } }] },
      });
      assert.equal(plan.action, 'split');
      assert.equal(plan.pane, 'w1:p1');
    });
  }
});

describe('--attempt flag', () => {
  it('parses, validates and is in the usage text', () => {
    const a = parseDispatchArgs(['sniper', '27', '--attempt', '2']);
    assert.equal(a.attempt, '2');
    assert.deepEqual(validateDispatchArgs(a), []);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['sniper', '27', '--attempt', '0'])).length > 0);
    assert.ok(validateDispatchArgs(parseDispatchArgs(['sniper', '27', '--attempt', 'x'])).length > 0);
    assert.match(USAGE, /--attempt/);
  });
});

const MACHINE_LIST = read(join(REPO_ROOT, 'test', 'fixtures', 'machine-list.tsv'), 'utf8').replaceAll('<user@host>', 'user@example.com');
function fixture(cards = {}, features = ['crew-expansion']) {
  const root = makeTempRoot('nakama-names-');
  const git = (...a) => spawnSync('git', a, { cwd: root });
  git('init', '-q');
  const staffing = {
    roles: Object.fromEntries(['navigator', 'helmsman', 'shipwright', 'sniper', 'musician', 'doctor', 'cook', 'archaeologist'].map((r) => [r, [row]]).concat([['swordsman', [{ ...row, provider: 'otherco', reviews: ['stubco'] }]]])),
    calls: { navigator: ['sniper'] },
  };
  const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco', 'otherco'] };
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/agents/roles'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  for (const f of features) {
    mkdirSync(join(root, 'docs/plans', f, 'issues'), { recursive: true });
    writeFileSync(join(root, 'docs/plans', f, 'issues/11-call-log.md'), '# 11\n');
  }
  for (const [role, text] of Object.entries(cards)) writeFileSync(join(root, 'docs/agents/roles', `${role}.md`), text);
  const log = join(root, '..', `${root.split('/').pop()}-herdr.log`);
  const bin = join(root, '..', `${root.split('/').pop()}-herdr.mjs`);
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n');
const a = argv[0] === '--machine' ? argv.slice(2) : argv;
const ws = a[a.indexOf('--workspace') + 1] ?? 'w1';
// Real Herdr only names a pane once it hosts a detected agent: not found for the first two reads.
const seen = readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').map((l) => JSON.parse(l));
const gets = seen.filter((c) => c[0] === 'agent' && c[1] === 'get').length;
// STUB_NEVER_DETECTED holds that back for good, or until the file it names exists.
const detected = process.env.STUB_NEVER_DETECTED ? existsSync(process.env.STUB_NEVER_DETECTED) : gets >= 3;
const notFound = () => { console.error(JSON.stringify({ error: { code: 'agent_not_found', message: 'agent target ' + a[2] + ' not found' } })); process.exit(1); };
if (a[0] === 'agent' && !detected && (a[1] === 'get' || a[1] === 'rename')) notFound();
else if (a[0] === 'agent' && a[1] === 'rename' && process.env.STUB_TAKEN?.split(',').includes(a[3])) {
  console.error(JSON.stringify({ error: { code: process.env.STUB_ERROR ?? 'agent_name_taken' } }));
  process.exit(1);
}
else if (a[0] === 'agent' && a[1] === 'list') {
  const last = seen.findLast(c => c[0] === 'agent' && c[1] === 'rename');
  console.log(JSON.stringify({ result: { agents: last ? [{ pane_id: last[2], name: last[3] }] : [] } }));
}
else if (a[0] === 'machine') process.stdout.write(${JSON.stringify(MACHINE_LIST)});
else if (a[0] === 'pane' && a[1] === 'list') console.log(process.env.STUB_PANES ?? JSON.stringify({ result: { panes: [{ pane_id: 'w4:p7' }] } }));
else if (a[0] === 'pane' && a[1] === 'read') console.log('DONE sniper ticket-11: late but fine');
else if (a[0] === 'agent' && a[1] === 'wait') {
  // The callee has finished its turn; the wait after that finds it gone, so a relay under test ends.
  if (!detected || seen.filter((c) => c[0] === 'agent' && c[1] === 'wait').length > 1) notFound();
  console.log(JSON.stringify({ result: { agent: { agent_status: 'done', pane_id: a[2] } } }));
}
else if (a[0] === 'tab' && a[1] === 'create') console.log(JSON.stringify({ result: { tab: { tab_id: ws + ':t7' }, root_pane: { pane_id: ws + ':p7' } } }));
else if (a[0] === 'agent' && a[1] === 'get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, bin, log };
}
function run(f, argv, extra = {}, script = DISPATCH) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
  return spawnSync('node', [script, ...argv], { encoding: 'utf8', cwd: f.root, env: { ...env, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, ...extra } });
}
const READS = (c) => (c[0] === 'tab' && c[1] === 'list') || (c[0] === 'agent' && c[1] === 'list') || (c[0] === 'pane' && c[1] === 'layout');
// The reads after the rename ask whether the agent works (test/dispatch-start-check.test.mjs), not whether it can be named.
const isStateCheck = (c, i, all) => c[0] === 'agent' && c[1] === 'get' && all.slice(0, i).some((b) => b[0] === 'agent' && b[1] === 'rename');
const calls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  .filter((c, i, all) => !READS(c) && !isStateCheck(c, i, all)) : []);
const card = '# Sniper\n\nNickname: Zed\n\nbody\n';

describe('dispatch passes the names to Herdr', () => {
  it('uses the private persona heading only when the card has no nickname', () => {
    const f = fixture({ sniper: '# Sniper\n' });
    const preview = () => {
      const r = run(f, ['sniper', '11', '--workspace', 'w4', '--dry-run']);
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout).agent;
    };
    assert.equal(preview(), 'ce11-sniper');
    mkdirSync(join(f.root, 'private/personas'), { recursive: true });
    writeFileSync(join(f.root, 'private/personas/sniper.md'), '# Sniper — Scout\n');
    assert.equal(preview(), 'ce11-scout');
    writeFileSync(join(f.root, 'docs/agents/roles/sniper.md'), card);
    assert.equal(preview(), 'ce11-zed');
  });
  it('names a non-ticket helmsman once with or without --name', () => {
    const f = fixture({ helmsman: '# Helmsman\nNickname: Jinbe\n' });
    writeFileSync(join(f.root, 'plan.md'), '# Plan\n');
    function preview(...flags) {
      const r = run(f, ['helmsman', 'plan.md', '--workspace', 'w4', '--dry-run', ...flags]);
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    }
    const named = preview('--name', 'he-jinbe');
    assert.equal(named.tab, 'he-jinbe · helm');
    assert.equal(named.agent, 'he-jinbe');
    assert.equal(preview().tab, 'helmsman · helm');
  });
  it('single build: tab, pane and agent names follow the scheme, and the card supplies who', () => {
    const f = fixture({ sniper: card });
    const r = run(f, ['sniper', '11', '--workspace', 'w4']);
    assert.equal(r.status, 0, r.stderr);
    const all = calls(f);
    const [tab, rename, runCall] = all;
    const agent = all[all.length - 1];
    assert.equal(tab[tab.indexOf('--label') + 1], 'ce11 call-log');
    assert.deepEqual(rename, ['pane', 'rename', 'w4:p7', 'zed · stub-1']);
    assert.equal(runCall[0], 'pane');
    assert.deepEqual(agent, ['agent', 'rename', 'w4:p7', 'ce11-zed']);
  });
  it('records a replacement on the same call and closes the pane under that name', () => {
    const f = fixture({ sniper: card });
    const r = run(f, ['sniper', '11', '--workspace', 'w4'], { STUB_TAKEN: 'ce11-zed,ce11-zed-2' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /agent ce11-zed-3/);
    const log = () => readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const lines = log();
    assert.equal(lines[0].agent, 'ce11-zed');
    assert.equal(lines.at(-1).agent, 'ce11-zed-3');
    assert.ok(lines.every(l => l.id === lines[0].id && l.result === null));
    const close = run(f, ['--log-result', '11', 'sniper', 'DONE sniper ticket-11: checked']);
    assert.equal(close.status, 0, close.stderr);
    assert.equal(log().at(-1).agent, 'ce11-zed-3');
    assert.deepEqual(calls(f).at(-1), ['pane', 'close', 'w4:p7']);
  });
  it('stops after five taken names and immediately on other errors', () => {
    for (const [code, tries] of [['agent_name_taken', 5], ['agent_not_found', 1]]) {
      const f = fixture({ sniper: card });
      const r = run(f, ['sniper', '11', '--workspace', 'w4'], {
        STUB_TAKEN: 'ce11-zed,ce11-zed-2,ce11-zed-3,ce11-zed-4,ce11-zed-5', STUB_ERROR: code,
      });
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, new RegExp(code));
      assert.equal(calls(f).filter(c => c[0] === 'agent' && c[1] === 'rename').length, tries);
    }
  });
  it('falls back to the role name with no card line', () => {
    const f = fixture({});
    const r = run(f, ['sniper', '11', '--workspace', 'w4']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(calls(f).at(-1), ['agent', 'rename', 'w4:p7', 'ce11-sniper']);
  });
  it('--attempt starts blind', () => {
    const f = fixture({ sniper: card });
    const r = run(f, ['sniper', '11', '--workspace', 'w4', '--attempt', '3']);
    assert.equal(r.status, 0, r.stderr);
    const all = calls(f);
    const [tab, rename] = all;
    const agent = all.at(-1);
    assert.equal(tab[tab.indexOf('--label') + 1], 'ce11 zed 3');
    assert.deepEqual(rename, ['pane', 'rename', 'w4:p7', 'zed 3']);
    assert.deepEqual(agent, ['agent', 'rename', 'w4:p7', 'ce11-zed-3']);
    for (const c of [tab, rename, agent]) assert.ok(!JSON.stringify(c).includes('stub-1'));
  });
  it('waits for agent detection before renaming: reads the agent until Herdr reports it, then renames once', () => {
    const f = fixture({ sniper: card });
    const r = run(f, ['sniper', '11', '--workspace', 'w4']);
    assert.equal(r.status, 0, r.stderr);
    const all = calls(f);
    const gets = all.filter((c) => c[0] === 'agent' && c[1] === 'get');
    assert.equal(gets.length, 3);
    assert.deepEqual(gets[0], ['agent', 'get', 'w4:p7']);
    assert.equal(all.filter((c) => c[1] === 'rename' && c[0] === 'agent').length, 1);
    assert.ok(all.indexOf(gets[2]) < all.length - 1);
  });
  it('refuses an agent name herdr would reject, before any herdr call', () => {
    const f = fixture({ sniper: '# S\n\nNickname: Averyveryveryverylongnicknameforacard\n' });
    const r = run(f, ['sniper', '11', '--workspace', 'w4']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /ce11-averyvery/);
    assert.equal(calls(f).length, 0);
  });
  it('a second same-role call on one ticket gets -2 from the call log, and a start line', () => {
    const f = fixture({ sniper: card });
    const logFile = join(f.root, '.git', 'calls.jsonl');
    const start = { id: 'aa', time: '2026-12-17T00:00:00Z', caller: 'captain', callee: 'sniper', ticket: '11', depth: 0, turns: null, result: null };
    const lines = [start, { ...start, result: 'DONE sniper x: ok' }, { ...start, id: 'bb', result: 'failed: x' }, { ...start, id: 'cc', callee: 'doctor' }];
    writeFileSync(logFile, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const r = run(f, ['sniper', '11', '--workspace', 'w4']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(calls(f).at(-1), ['agent', 'rename', 'w4:p7', 'ce11-zed-2']);
    const written = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(written.at(-1).result, null);
    assert.equal(written.at(-1).callee, 'sniper');
  });
  it('refuses a name that is too long with the suffix, before any herdr call', () => {
    const f = fixture({ sniper: '# S\n\nNickname: Averyveryveryverylongnickx\n' });
    const logFile = join(f.root, '.git', 'calls.jsonl');
    const start = { id: 'aa', time: '2026-12-17T00:00:00Z', caller: 'captain', callee: 'sniper', ticket: '11', depth: 0, turns: null, result: null };
    writeFileSync(logFile, JSON.stringify(start) + '\n');
    const r = run(f, ['sniper', '11', '--workspace', 'w4']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /must match/);
    assert.equal(calls(f).length, 0);
  });
  it('refuses, before any herdr call, when two features share a code', () => {
    const f = fixture({ sniper: card }, ['crew-expansion', 'cold-estuary']);
    const r = run(f, ['sniper', 'docs/plans/crew-expansion/issues/11-call-log.md', '--workspace', 'w4']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /crew-expansion/);
    assert.match(r.stderr, /cold-estuary/);
    assert.equal(calls(f).length, 0);
  });
});

describe('a slow start (v1 196): no agent seen in time', () => {
  const SLOW = { STUB_NEVER_DETECTED: '1', DISPATCH_AGENT_WAIT_MS: '300' };
  const logged = (f) => parseLog(readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8'));
  const start = (f, extra = {}) => run(f, ['sniper', '11', '--workspace', 'w4'], { ...SLOW, ...extra });

  it('the pane is still there: the call stays open and the output says the name was not set', () => {
    const f = fixture({ sniper: card });
    const r = start(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /not confirmed.*w4:p7.*ce11-zed was not set.*agent_not_found.*the call stays open/);
    assert.doesNotMatch(r.stdout, /dispatch: started/);
    assert.equal(openCalls(logged(f)).length, 1);
  });
  it('a pane list Herdr cannot give is not a gone pane: the call stays open', () => {
    const f = fixture({ sniper: card });
    const r = start(f, { STUB_PANES: 'no answer' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(openCalls(logged(f)).length, 1);
  });
  it('the relay is started, waits for the agent, names it and relays its line; the result then closes the pane', async () => {
    const f = fixture({ sniper: card });
    const seen = `${f.log}.seen`;
    const late = { STUB_NEVER_DETECTED: seen };
    const r = start(f, { ...late, HERDR_PANE_ID: 'w4:p1', DISPATCH_RELAY: '1' });
    assert.equal(r.status, 0, r.stderr);
    writeFileSync(seen, '');
    const pending = join(f.root, '.git', 'relays', `ce11-zed.${logged(f)[0].id}.pending`);
    for (let i = 0; i < 200 && !existsSync(pending); i += 1) await new Promise((done) => { setTimeout(done, 100); });
    assert.match(readFileSync(pending, 'utf8'), /^\[relay from ce11-zed\] DONE sniper ticket-11: late but fine\n/);
    const steps = readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l).slice(0, 4).join(' '));
    const named = steps.indexOf('agent rename w4:p7 ce11-zed');
    assert.ok(named >= 0 && named < steps.findIndex((c) => c.startsWith('agent wait')), 'named before the relay waits on it');
    const close = run(f, ['--log-result', '11', 'sniper', 'DONE sniper ticket-11: late but fine'], late);
    assert.equal(close.status, 0, close.stderr);
    assert.match(close.stdout, /closed pane w4:p7 \(agent ce11-zed\)/);
    assert.equal(openCalls(logged(f)).length, 0);
  });
  it('the result closes that call, and a PASS reads as a review', () => {
    const f = fixture({});
    writeFileSync(join(f.root, 'brief.md'), 'review it\n');
    run(f, ['swordsman', '11', '--workspace', 'w4', '--brief', join(f.root, 'brief.md')], SLOW);
    assert.ok(logged(f).some((l) => l.started), 'the start line was sent');
    const r = run(f, ['--log-result', '11', 'swordsman', 'DONE swordsman ticket-11: PASS abc1234'], SLOW);
    assert.equal(r.status, 0, r.stderr);
    const all = logged(f);
    assert.equal(all.at(-1).id, all[0].id);
    assert.equal(openCalls(all).length, 0);
    const { readable, unreadable } = reviewResults(all, all[0].ticket);
    assert.deepEqual(readable.map((x) => [x.verdict, x.head]), [['PASS', 'abc1234']]);
    assert.equal(unreadable, 0);
  });
  it('the pane is gone: closed as failed, with one line that says so and no rename', () => {
    const f = fixture({ sniper: card });
    const r = start(f, { STUB_PANES: JSON.stringify({ result: { panes: [{ pane_id: 'w4:p1' }] } }) });
    assert.notEqual(r.status, 0);
    const said = r.stderr.trim().split('\n').filter((l) => !l.includes('warning:'));
    assert.equal(said.length, 1, r.stderr);
    assert.match(said[0], /pane w4:p7 is gone.*ce11-zed.*agent_not_found/);
    assert.match(logged(f).at(-1).result, /^failed: pane w4:p7 is gone/);
    assert.equal(openCalls(logged(f)).length, 0);
    assert.equal(calls(f).filter((c) => c[0] === 'agent' && c[1] === 'rename').length, 0);
  });
  // Guard: passes before the change too. A remote start not seen in time is still closed and logged as failed.
  it('a remote start is closed and logged as failed, though its pane is there (a guard)', () => {
    const f = fixture({ sniper: card });
    const bin = `${f.bin}.d`;
    mkdirSync(bin);
    // Answers the brief copy; the branch read fails, which only warns.
    writeFileSync(join(bin, 'ssh'), '#!/bin/sh\ncase "$5" in *--abbrev-ref*) exit 1 ;; esac\ncat >/dev/null\nid=${5##*briefs/}; id=${id%.md*}; echo "<$id:/work/clone/.git/briefs/copy.md:$id>"\n', { mode: 0o755 });
    const r = run(f, ['sniper', '11', '--workspace', 'w4', '--machine', 'box-b', '--cwd', '/work/clone'], { ...SLOW, PATH: `${bin}:${process.env.PATH}` });
    assert.notEqual(r.status, 0);
    assert.match(logged(f).at(-1).result, /^failed: .*w4:p7.*agent_not_found/);
    assert.equal(openCalls(logged(f)).length, 0);
    assert.ok(calls(f).some((c) => c.join(' ') === '--machine box-b pane close w4:p7'), 'the pane is closed on its machine');
  });
});

describe('the relay from a kit path that holds a space (v1 334)', () => {
  it('starts, and the caller gets the line', async () => {
    const f = fixture({ sniper: card });
    const kit = join(f.root, '..', 'a kit');
    cpSync(KIT, kit, { recursive: true });
    const r = run(f, ['sniper', '11', '--workspace', 'w4'], { HERDR_PANE_ID: 'w4:p1', DISPATCH_RELAY: '1' }, join(kit, 'scripts', 'dispatch.mjs'));
    assert.equal(r.status, 0, r.stderr);
    // The captain is never typed into: the line waits in the pending file.
    const pending = join(f.root, '.git', 'relays', `ce11-zed.${JSON.parse(read(join(f.root, '.git', 'calls.jsonl'), 'utf8').split('\n')[0]).id}.pending`);
    for (let i = 0; i < 100 && !(existsSync(pending) && readFileSync(pending, 'utf8').includes('stopped watching')); i += 1) await new Promise((done) => { setTimeout(done, 100); });
    assert.ok(existsSync(pending), 'no line from the relay');
    assert.match(readFileSync(pending, 'utf8'), /^\[relay from ce11-zed\] DONE sniper ticket-11: late but fine\n\[relay from ce11-zed\] the relay has stopped watching: .*\n$/);
  });
});

describe('dispatch doc', () => {
  const doc = read(join(KIT, 'docs/agents/dispatch.md'), 'utf8');
  it('states the hands-off rule', () => {
    assert.match(doc, /never touches a pane it did not start/i);
    assert.match(doc, /captain's yes/i);
  });
  it('says a path outside docs/plans/<feature>/issues falls back to ticket-<NN> with no clash check', () => {
    assert.match(doc, /ticket-<NN>/);
    assert.match(doc, /no clash check/i);
  });
  it('describes the suffix for a second call of the same role', () => {
    assert.match(doc, /<what>-<who>-2/);
    assert.match(doc, /earlier calls/i);
  });
  it('states the layout', () => {
    for (const s of [/one crew workspace per machine/i, /tab per attempt/i, /losing tabs closed/i, /splits in the ticket's tab/i, /tab closed when the ticket lands/i, /--attempt/, /herdr agent rename/]) {
      assert.match(doc, s);
    }
  });
});

it('uses a private heading as a fallback behind the card and ahead of the job', () => {
  const persona = '# Sniper — Scout\nVoice: example';
  assert.equal(whoFor('# Sniper', 'sniper', persona), 'scout');
  assert.equal(whoFor(card, 'sniper', persona), 'zed');
  assert.equal(whoFor('# Sniper', 'sniper', '# Sniper\nVoice: example'), 'sniper');
});
