// crew-visibility 10: cost, one step away. `dispatch --log-result` fills tokens, costUsd and
// quotaPct from the adapter's usage command (null when there is none or it fails), and
// `crew-board --cost` shows them per row while the default view shows none.
// The usage command here is a stand-in script that prints JSON: it stands in for a harness's
// real usage reader, which is not run in this suite.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { buildLine, startedLine, parseLine, parseLog } from '../kit/scripts/call-log.mjs';
import { usageFromOutput } from '../kit/scripts/dispatch-core.mjs';
import { renderTable } from '../kit/scripts/crew-render.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const DISPATCH = join(REPO_ROOT, 'kit/scripts/dispatch.mjs');
const BOARD = join(REPO_ROOT, 'kit/scripts/crew-board.mjs');
const TICKET = 'docs/plans/feat/issues/27-thing.md';
const SHAPE = { tokens: 'total_tokens', costUsd: 'cost.usd', quotaPct: 'quota_percent' };

function git(dir, ...a) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
}

// A scratch repo with one open call on a stand-in harness. `usage` is the adapter's usage field
// (left out when null); `script` is the body of the usage command it points at.
function fixture({ usage = null, script = null } = {}) {
  const root = realpathSync(makeTempRoot('nakama-cost-'));
  git(root, 'init', '-q');
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  const row = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
  const roles = Object.fromEntries(['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'].map((r) => [r, [row]]));
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify({ roles, calls: {} }));
  const adapter = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'] };
  if (usage !== null) {
    const file = join(root, 'usage-reader.mjs');
    writeFileSync(file, script);
    adapter.usage = { command: 'node', args: [file], shape: usage };
  }
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(adapter));
  writeFileSync(join(root, TICKET), '**Status:** in-progress\n');
  const start = parseLine(buildLine({ id: 'c27', time: new Date(Date.now() - 600_000).toISOString(), caller: 'helmsman', callee: 'shipwright', ticket: TICKET, depth: 0, name: 'fe27-franky', harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial' }));
  writeFileSync(join(root, '.git', 'calls.jsonl'), `${buildLine(start)}\n${buildLine(startedLine(start, new Date(Date.now() - 590_000).toISOString()))}\n`);
  return { root };
}

function logResult(f) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
  return spawnSync('node', [DISPATCH, '--log-result', TICKET, 'shipwright', 'DONE shipwright fe27-franky: built it', '--caller', 'helmsman'], { cwd: f.root, encoding: 'utf8', env });
}
const resultOf = (f) => { const t = readFileSync(join(f.root, ".git", "calls.jsonl"), "utf8"); if (process.env.DBG) console.error(t); return parseLog(t).find((e) => e.result != null); };

describe('--log-result fills the cost fields from the adapter usage command', () => {
  it('a usage command that prints numbers puts them on the result line', () => {
    const f = fixture({ usage: SHAPE, script: `console.log(JSON.stringify({ total_tokens: 1234, cost: { usd: 0.56 }, quota_percent: 12.5 }));` });
    const r = logResult(f);
    assert.equal(r.status, 0, r.stderr);
    const e = resultOf(f);
    assert.equal(e.tokens, 1234);
    assert.equal(e.costUsd, 0.56);
    assert.equal(e.quotaPct, 12.5);
  });

  it('an adapter with no usage command leaves all three null', () => {
    const f = fixture();
    const r = logResult(f);
    assert.equal(r.status, 0, r.stderr);
    const e = resultOf(f);
    assert.equal(e.tokens, null);
    assert.equal(e.costUsd, null);
    assert.equal(e.quotaPct, null);
  });

  it('a usage command that fails leaves them null and the result still logs', () => {
    const f = fixture({ usage: SHAPE, script: `console.error('no session'); process.exit(3);` });
    const r = logResult(f);
    assert.equal(r.status, 0, r.stderr);
    const e = resultOf(f);
    assert.equal(e.result, 'DONE shipwright fe27-franky: built it');
    assert.deepEqual([e.tokens, e.costUsd, e.quotaPct], [null, null, null]);
  });

  it('output that is not JSON leaves them null', () => {
    const f = fixture({ usage: SHAPE, script: `console.log('about 1200 tokens');` });
    assert.equal(logResult(f).status, 0);
    assert.deepEqual([resultOf(f).tokens, resultOf(f).costUsd, resultOf(f).quotaPct], [null, null, null]);
  });

  it('only the fields the shape names are filled; the rest stay null (a guess is never logged)', () => {
    const f = fixture({ usage: { tokens: 'total_tokens' }, script: `console.log(JSON.stringify({ total_tokens: 99, cost: { usd: 7 }, quota_percent: 50 }));` });
    assert.equal(logResult(f).status, 0);
    const e = resultOf(f);
    assert.equal(e.tokens, 99);
    assert.equal(e.costUsd, null);
    assert.equal(e.quotaPct, null);
  });
});

describe('--log-result with a negative usage value still closes the call', () => {
  const good = { total_tokens: 10, cost: { usd: 2 }, quota_percent: 5 };
  const cases = [
    ['tokens', { ...good, total_tokens: -1 }, [null, 2, 5]],
    ['costUsd', { ...good, cost: { usd: -0.5 } }, [10, null, 5]],
    ['quotaPct', { ...good, quota_percent: -3 }, [10, 2, null]],
  ];
  for (const [name, data, want] of cases) {
    it(`a negative ${name} is nulled, the others kept, and the call closes`, () => {
      const f = fixture({ usage: SHAPE, script: `console.log(JSON.stringify(${JSON.stringify(data)}));` });
      const r = logResult(f);
      assert.equal(r.status, 0, r.stderr);
      const e = resultOf(f);
      assert.ok(e, 'the call must close');
      assert.deepEqual([e.tokens, e.costUsd, e.quotaPct], want);
    });
  }
});

describe('usageFromOutput', () => {
  it('reads dotted keys and keeps only finite numbers', () => {
    assert.deepEqual(usageFromOutput('{"a":{"b":5},"c":"7","d":null}', { tokens: 'a.b', costUsd: 'c', quotaPct: 'd' }), { tokens: 5, costUsd: null, quotaPct: null });
  });
  it('is all null for garbage or no shape', () => {
    const none = { tokens: null, costUsd: null, quotaPct: null };
    assert.deepEqual(usageFromOutput('nope', SHAPE), none);
    assert.deepEqual(usageFromOutput('{"total_tokens":1}', undefined), none);
    assert.deepEqual(usageFromOutput('[1,2]', SHAPE), none);
  });
});

describe('crew-board --cost', () => {
  function board(f, argv) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_') && !k.startsWith('CREW_BOARD_')));
    return spawnSync('node', [BOARD, ...argv], { cwd: f.root, encoding: 'utf8', env: { ...env, CREW_BOARD_HERDR: join(f.root, 'no-such-herdr') } });
  }

  it('shows the three fields on a done row; the default view shows none', () => {
    const f = fixture({ usage: SHAPE, script: `console.log(JSON.stringify({ total_tokens: 4321, cost: { usd: 1.25 }, quota_percent: 8 }));` });
    assert.equal(logResult(f).status, 0);
    const withCost = board(f, ['--cost']);
    assert.equal(withCost.status, 0, withCost.stderr);
    assert.match(withCost.stdout, /tokens 4321/);
    assert.match(withCost.stdout, /\$1\.25/);
    assert.match(withCost.stdout, /quota 8%/);
    const plain = board(f, []);
    assert.equal(plain.status, 0, plain.stderr);
    assert.doesNotMatch(plain.stdout, /tokens|\$1\.25|quota/);
  });

  it('a row with no numbers says unknown, never a zero', () => {
    const f = fixture();
    assert.equal(logResult(f).status, 0);
    const out = board(f, ['--cost']).stdout;
    assert.match(out, /tokens unknown/);
    assert.match(out, /quota unknown/);
    assert.doesNotMatch(out, /tokens 0/);
  });

  it('--cost works with --last, on the snapshot kept', () => {
    const f = fixture({ usage: SHAPE, script: `console.log(JSON.stringify({ total_tokens: 77 }));` });
    assert.equal(logResult(f).status, 0);
    board(f, []);
    assert.match(board(f, ['--last', '--cost']).stdout, /tokens 77/);
  });

  it('renderTable takes the cost option from the snapshot rows alone', () => {
    const snap = { host: 'h', madeAt: 't', crew: { count: 0, beside: {} }, lanes: ['done'], offLog: [], rows: [{ lane: 'done', role: 'shipwright', ticket: TICKET, state: 'done', source: 'call-log', detail: 'DONE: x', cost: { tokens: 5, costUsd: null, quotaPct: 3 } }] };
    assert.doesNotMatch(renderTable(snap), /tokens/);
    const t = renderTable(snap, { cost: true });
    assert.match(t, /tokens 5/);
    assert.match(t, /cost unknown/);
    assert.match(t, /quota 3%/);
  });
});
