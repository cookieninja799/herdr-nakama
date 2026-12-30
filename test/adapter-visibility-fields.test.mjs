import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { validateAdapter } from '../scripts/adapter.mjs';
import { adapterFieldProblems, visibilityFieldProblems } from '../kit/scripts/check-adapters.mjs';
import { adapterProblems, checkRow, quotaFromOutput } from '../kit/scripts/dispatch-core.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

const KIT = join(REPO_ROOT, 'kit');
const CHECK = join(KIT, 'scripts', 'check-adapters.mjs');
const FIELDS = ['usage', 'passesEnv', 'herdrState'];
const shipped = (h) => JSON.parse(readFileSync(join(KIT, 'adapters', h, 'adapter.json'), 'utf8'));

const BARE = {
  harness: 'sample-harness',
  name: 'Sample Harness',
  start: { command: 'sample', args: ['--model', '{model}', '{prompt}'] },
  instructions: { file: 'AGENTS.md' },
  subagents: true,
  skillsDir: '.sample/skills',
  guard: 'hooks',
  trust: { kind: 'none', checkedVersion: '1.0.0' },
  providers: ['acme'],
};
const GOOD = {
  usage: { command: 'sample', args: ['usage', '--json'], shape: { tokens: 'total_tokens', quotaPct: 'quota_pct' } },
  passesEnv: true,
  herdrState: { checked: '2026-01-01', note: 'working is truthful; done is not evidence of the outcome.' },
};

/** Runs the add-a-harness check on the shipped staffing with `change` applied to the Grok Build adapter. */
function runCheckWith(change) {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-visibility-'));
  try {
    for (const h of ['claude-code', 'grok-build', 'pi', 'agy', 'codex']) {
      mkdirSync(join(dir, h), { recursive: true });
      const a = shipped(h);
      if (h === 'grok-build') change(a);
      writeFileSync(join(dir, h, 'adapter.json'), JSON.stringify(a));
    }
    return spawnSync('node', [CHECK, join(KIT, 'docs/agents/staffing.json'), dir], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('adapter contract: usage, passesEnv and herdrState are optional (crew-visibility 04)', () => {
  it('an adapter with none of the three passes the contract check and the start check', () => {
    assert.deepEqual(validateAdapter(BARE), []);
    assert.deepEqual(adapterFieldProblems(BARE), []);
    assert.deepEqual(visibilityFieldProblems(BARE), []);
    assert.deepEqual(adapterProblems(BARE), []);
    assert.deepEqual(checkRow({ harness: 'sample-harness', model: 'm', provider: 'acme' }, BARE, true, 'shipwright'), []);
  });

  it('a field set to null reads as absent', () => {
    const nulls = { ...BARE, usage: null, passesEnv: null, herdrState: null };
    assert.deepEqual(validateAdapter(nulls), []);
    assert.deepEqual(adapterProblems(nulls), []);
  });

  it('the add-a-harness check passes when an adapter carries none of the three', () => {
    const r = runCheckWith((a) => { for (const f of FIELDS) delete a[f]; });
    assert.equal(r.status, 0, r.stderr);
  });

  it('accepts well-formed values, and passesEnv false', () => {
    assert.deepEqual(validateAdapter({ ...BARE, ...GOOD }), []);
    assert.deepEqual(adapterProblems({ ...BARE, ...GOOD }), []);
    assert.deepEqual(validateAdapter({ ...BARE, passesEnv: false }), []);
    assert.deepEqual(validateAdapter({ ...BARE, usage: { command: 'sample', shape: { costUsd: 'usd' } } }), []);
    assert.deepEqual(validateAdapter({ ...BARE, herdrState: { ...GOOD.herdrState, herdrVersion: '1.2.3' } }), []);
  });
});

describe('adapter contract: malformed visibility fields fail, naming the field (crew-visibility 04)', () => {
  const MALFORMED = {
    passesEnv: ['yes', 'true', 1, 0, {}],
    usage: [
      '', 'sample usage', {}, [], true,
      { command: 'sample' },
      { command: '', shape: { tokens: 't' } },
      { shape: { tokens: 't' } },
      { command: 'sample', shape: {} },
      { command: 'sample', shape: { tokens: '' } },
      { command: 'sample', shape: { tokens: 3 } },
      { command: 'sample', shape: { dollars: 'usd' } },
      { command: 'sample', args: '--json', shape: { tokens: 't' } },
      { command: 'sample', args: [1], shape: { tokens: 't' } },
    ],
    herdrState: [
      '', 'reliable', {}, [], true,
      { note: 'no date' },
      { checked: '2026-01-01' },
      { checked: '2026-01-01', note: '' },
      { checked: '', note: 'no date' },
      { checked: '2026-01-01', note: 'n', herdrVersion: 2 },
    ],
  };

  for (const [field, values] of Object.entries(MALFORMED)) {
    it(`a malformed ${field} fails every check, naming ${field} and nothing else`, () => {
      for (const v of values) {
        const bad = { ...BARE, [field]: v };
        const label = `${field}=${JSON.stringify(v)}`;
        for (const [name, problems] of [
          ['validateAdapter', validateAdapter(bad)],
          ['adapterFieldProblems', adapterFieldProblems(bad)],
          ['adapterProblems', adapterProblems(bad)],
        ]) {
          assert.equal(problems.length, 1, `${name} ${label}: ${JSON.stringify(problems)}`);
          assert.ok(problems[0].includes(field), `${name} ${label} did not name the field: ${problems[0]}`);
        }
      }
    });
  }

  it('the add-a-harness check exits 1 and names the adapter and the field', () => {
    const cases = { passesEnv: 'yes', usage: {}, herdrState: '' };
    for (const [field, v] of Object.entries(cases)) {
      const r = runCheckWith((a) => { a[field] = v; });
      assert.equal(r.status, 1, `${field}: ${r.stdout}`);
      assert.match(r.stderr, new RegExp(`grok-build.*${field}`));
      assert.doesNotMatch(r.stderr, /claude-code/);
    }
  });

  it('a start names a malformed field once, not once per check', () => {
    const bad = { ...BARE, passesEnv: 'yes' };
    const problems = checkRow({ harness: 'sample-harness', model: 'm', provider: 'acme' }, bad, true, 'shipwright');
    assert.equal(problems.filter((p) => p.includes('passesEnv')).length, 1, JSON.stringify(problems));
  });
});

describe('docs: the three visibility fields (crew-visibility 04)', () => {
  for (const rel of ['docs/agents/adapter-contract.md', 'docs/agents/add-a-harness.md']) {
    it(`${rel} names all three fields, that they are optional, and the real-pane check`, () => {
      const text = readFileSync(join(KIT, rel), 'utf8');
      for (const f of FIELDS) assert.ok(text.includes(`\`${f}\``), `${rel} lacks ${f}`);
      assert.match(text, /real[- ]pane check/i);
      assert.match(text, /unknown/);
      assert.match(text, /never refuses?/i);
    });
  }

  it('the contract doc gives the shape of each field', () => {
    const text = readFileSync(join(KIT, 'docs/agents/adapter-contract.md'), 'utf8');
    for (const word of ['`command`', '`shape`', '`tokens`', '`costUsd`', '`quotaPct`', '`checked`', '`note`']) {
      assert.ok(text.includes(word), `contract doc lacks ${word}`);
    }
  });
});

describe('shipped adapters: the prototype results of 2026-12-15 (crew-visibility 04)', () => {
  for (const h of ['claude-code', 'grok-build']) {
    it(`${h} records that the environment passes through and what its Herdr state is worth`, () => {
      const a = shipped(h);
      assert.deepEqual(validateAdapter(a), []);
      assert.equal(a.passesEnv, true);
      assert.equal(a.herdrState.checked, '2026-12-15');
      assert.match(a.herdrState.note, /`unknown` for about four seconds after a start/);
      assert.match(a.herdrState.note, /`working` is truthful/);
      assert.match(a.herdrState.note, /`done` is not evidence of the outcome/);
      assert.equal(a.usage?.command, undefined, 'no result reader was verified');
    });
  }

  it('only the adapter that showed it records the single idle sample before working', () => {
    assert.match(shipped('grok-build').herdrState.note, /single `idle` sample before `working`/);
    assert.doesNotMatch(shipped('claude-code').herdrState.note, /idle/);
  });

  it('unobserved visibility fields stay absent', () => {
    for (const f of FIELDS) assert.equal(shipped('pi')[f], undefined);
    for (const f of ['passesEnv', 'herdrState']) assert.equal(shipped('agy')[f], undefined);
    for (const h of ['claude-code', 'codex', 'grok-build']) assert.equal(shipped(h).usage, undefined, `${h}.usage`);
  });

  it('the Grok Build README cites a source for each new row', () => {
    const readme = readFileSync(join(KIT, 'adapters/grok-build/README.md'), 'utf8');
    for (const field of FIELDS) {
      const row = readme.split('\n').find((line) => line.startsWith('|') && line.includes(`\`${field}\``));
      assert.ok(row, `README table missing row for ${field}`);
      const cells = row.split('|').map((c) => c.trim()).filter(Boolean);
      assert.ok(cells.length >= 3 && cells[2].length > 0, `README row for ${field} has no source: ${row}`);
    }
  });

  it('the contract doc records the Claude Code results', () => {
    const text = readFileSync(join(KIT, 'docs/agents/adapter-contract.md'), 'utf8');
    const section = text.slice(text.indexOf('## Claude Code adapter'));
    assert.match(section, /`passesEnv`/);
    assert.match(section, /`herdrState`/);
    assert.match(section, /2026-12-15/);
  });
});

it('quota reads can stand alone or accompany result usage, with exactly one measure', () => {
  const command = 'meter';
  const check = (entry, result = {}) => visibilityFieldProblems({ usage: { ...result, quota: { pool: entry } } });
  assert.deepEqual(check({ command, usedPct: 'window.used' }), []);
  assert.deepEqual(check({ command, leftPct: 'free' }, GOOD.usage), []);
  assert.deepEqual(check({ command, leftFraction: 'groups.*.buckets.*.remaining' }), []);
  for (const entry of [{ command }, { command, leftPct: 'a', usedPct: 'b' }, { command, args: [1], usedPct: 'a' },
    { command, usedPct: 'a..b' }, { command, bucketKey: '', leftFraction: 'left' }, { command, leftFraction: 'x', usedPct: 'y' }, { usedPct: 'a' }]) {
    assert.match(check(entry, GOOD.usage).join(), /usage.quota/);
  }
  assert.ok(check({ command, usedPct: 'used' }, { command }).length);
});

it('only agy declares a quota read for its observed provider', () => {
  const a = shipped('agy');
  assert.deepEqual(validateAdapter(a), []);
  assert.deepEqual(Object.keys(a.usage.quota), ['google']);
  assert.equal(a.usage.command, undefined);
  const read = a.usage.quota.google;
  assert.equal(read.command, 'agy');
  assert.deepEqual(read.args, ['usage', '--json']);
  assert.match(readFileSync(join(KIT, 'adapters', 'agy', 'README.md'), 'utf8'), /scout.*2026-12-26/i);
  for (const harness of ['claude-code', 'codex', 'grok-build', 'pi']) {
    assert.equal(shipped(harness).usage?.quota, undefined, `${harness} should not declare usage.quota`);
  }
});

it('the shipped agy read computes used percent and rejects a missing bucket value', () => {
  const agy = shipped('agy').usage.quota.google;
  const bucket = { window: 'a', remaining_fraction: 0.55 };
  const read = data => quotaFromOutput(JSON.stringify(data), agy);
  assert.equal(read([[{ window: 'b', remaining_fraction: 1 }], [bucket]]), 45);
  assert.equal(read([[bucket, { window: 'b' }]]), null);
  assert.equal(read([]), null);
  assert.equal(read([{ remaining_fraction: 0 }]), null);
});
