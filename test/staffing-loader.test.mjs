import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { ROLES, RUNGS, LOCAL_PROVIDER, parseStaffing, checkStaffing, validateStaffing, validateCalls, mayCall } from '../kit/scripts/staffing.mjs';

// The shipped file is data: tests hold it to rules only (a row per role, the staffing check,
// the review rules, the call table), so editing a row needs no test edit. Row-shape checks
// read this fixture instead.
const SHIPPED = join(REPO_ROOT, 'kit', 'docs', 'agents', 'staffing.json');
const FIXTURE = join(REPO_ROOT, 'test', 'fixtures', 'staffing-rows.json');

const row = (o = {}) => ({
  harness: 'claude-code',
  model: 'sonnet',
  provider: 'anthropic',
  rung: 'trial',
  when: 'default',
  ...o,
});

const grok = (o = {}) => row({ harness: 'grok-build', model: 'grok-x', provider: 'xai', ...o });

// The spec's "Full table, checked acyclic".
const FULL_TABLE = {
  navigator: ['helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'],
  helmsman: ['shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'],
  shipwright: ['sniper', 'doctor', 'archaeologist', 'cook'],
  sniper: ['doctor', 'archaeologist', 'cook'],
  swordsman: ['doctor', 'archaeologist'],
  musician: ['archaeologist', 'cook'],
  cook: [],
  doctor: [],
  archaeologist: ['archaeologist'],
};

function good() {
  return {
    roles: {
      navigator: [row({ model: 'opus', rung: 'trusted' })],
      helmsman: [row({ rung: 'standard' })],
      shipwright: [grok()],
      sniper: [grok()],
      swordsman: [row({ reviews: ['xai'] }), grok({ reviews: ['anthropic'] })],
      musician: [row({ model: 'haiku' })],
      cook: [row()],
      doctor: [row()],
      archaeologist: [row()],
    },
    calls: structuredClone(FULL_TABLE),
  };
}

describe('staffing loader (pure decision logic)', () => {
  it('accepts a complete file and exposes the role and rung vocabulary', () => {
    assert.deepEqual(validateStaffing(good()), []);
    assert.deepEqual(RUNGS, ['trial', 'supervised', 'standard', 'trusted']);
    assert.deepEqual(ROLES, [
      'navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman',
      'musician', 'doctor', 'cook', 'archaeologist',
    ]);
  });

  it('reports a missing role', () => {
    const s = good();
    delete s.roles.doctor;
    const errors = validateStaffing(s);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /doctor.*no rows/);
  });

  it('reports a bad rung and a row with no rung', () => {
    const s = good();
    s.roles.sniper[0].rung = 'legendary';
    delete s.roles.archaeologist[0].rung;
    const errors = validateStaffing(s);
    assert.ok(errors.some((e) => /sniper\[0\].*rung.*legendary/.test(e)), errors.join('\n'));
    assert.ok(errors.some((e) => /archaeologist\[0\].*rung/.test(e)), errors.join('\n'));
  });

  it('reports a review row that lists its own provider', () => {
    const s = good();
    s.roles.swordsman[0].reviews = ['xai', 'anthropic'];
    const errors = validateStaffing(s);
    assert.ok(errors.some((e) => /swordsman\[0\].*own provider.*anthropic/.test(e)), errors.join('\n'));
  });

  it('reports a swordsman row that says nothing about what it reviews', () => {
    const s = good();
    delete s.roles.swordsman[0].reviews;
    const errors = validateStaffing(s);
    assert.ok(errors.some((e) => /swordsman\[0\].*reviews/.test(e)), errors.join('\n'));
  });

  it('reports a shipwright provider that no swordsman row may review', () => {
    const s = good();
    s.roles.swordsman = [s.roles.swordsman[0]];
    s.roles.shipwright.push(row());
    const errors = validateStaffing(s);
    assert.ok(errors.some((e) => /shipwright provider anthropic.*no swordsman/.test(e)), errors.join('\n'));
  });

  it('accepts a sniper provider that no swordsman row may review (the sniper tests, it does not build)', () => {
    const s = good();
    s.roles.sniper.push(row({ provider: 'otherco' }));
    assert.deepEqual(validateStaffing(s), []);
  });

  it('warns on a navigator stacked on the only shipwright provider, but not on snipers', () => {
    const s = good();
    s.roles.sniper = [row()];
    assert.deepEqual(checkStaffing(s), { errors: [], warnings: [] });
    s.roles.shipwright = [row()];
    s.roles.swordsman = [grok({ reviews: ['anthropic'] })];
    const { errors, warnings } = checkStaffing(s);
    assert.deepEqual(errors, []);
    assert.ok(warnings.some((w) => /anthropic/.test(w) && /quota/i.test(w)), warnings.join('\n'));
  });

  it('reports missing harness, model, provider or when', () => {
    const s = good();
    s.roles.cook = [{ rung: 'trial' }];
    const errors = validateStaffing(s);
    for (const f of ['harness', 'model', 'provider', 'when']) {
      assert.ok(errors.some((e) => e.includes('cook[0]') && e.includes(f)), f);
    }
  });

  it('accepts an effort that is one plain word and refuses anything else (crew-habits 11)', () => {
    const errors = (effort) => { const s = good(); s.roles.doctor[0].effort = effort; return validateStaffing(s); };
    assert.deepEqual(errors('xhigh'), []);
    for (const bad of ['', 'very high', '-x', 3, null]) assert.match(errors(bad).join(), /doctor\[0\] needs effort/);
  });

  it('parseStaffing turns bad JSON into an error, not a throw', () => {
    assert.match(parseStaffing('{nope').errors[0], /JSON/);
    assert.deepEqual(parseStaffing(JSON.stringify(good())).errors, []);
  });

  it('the row fixture is valid, uses Claude Code and Grok Build, and names no Cursor row', () => {
    const text = readFileSync(FIXTURE, 'utf8');
    assert.deepEqual(parseStaffing(text).errors, []);
    assert.doesNotMatch(text, /cursor/i);
    assert.match(text, /claude-code/);
    assert.match(text, /grok-build/);
    const rows = Object.values(JSON.parse(text).roles).flat();
    assert.ok(rows.length > ROLES.length, 'several rows for at least one role');
  });

  it('the shipped file passes the staffing check', () => {
    assert.deepEqual(parseStaffing(readFileSync(SHIPPED, 'utf8')).errors, []);
  });
});

const calls = (edit) => {
  const t = structuredClone(FULL_TABLE);
  edit(t);
  return validateCalls(t);
};

describe('call table (pure decision logic)', () => {
  it('accepts the spec table, including the archaeologist self-edge', () => {
    assert.deepEqual(validateCalls(FULL_TABLE), []);
    assert.deepEqual(validateStaffing(good()), []);
  });

  it('accepts ordinary tables that must stay allowed', () => {
    assert.deepEqual(validateCalls({}), []);
    assert.deepEqual(validateCalls({ navigator: [] }), []);
    assert.deepEqual(validateCalls({ navigator: ['helmsman'] }), []);
    assert.deepEqual(validateCalls({ helmsman: ['shipwright'], shipwright: ['sniper'] }), []);
    assert.deepEqual(validateCalls({ archaeologist: ['archaeologist'] }), []);
    assert.deepEqual(validateCalls({ shipwright: ['sniper', 'sniper'] }), [], 'a repeated edge is not a cycle');
    // a diamond is not a cycle
    assert.deepEqual(validateCalls({ shipwright: ['sniper', 'doctor'], sniper: ['doctor'] }), []);
  });

  it('refuses a missing calls section and a non-object, naming the fix', () => {
    for (const bad of [undefined, null, [], 'x']) {
      const errors = validateCalls(bad);
      assert.match(errors[0], /needs a "calls" object/);
    }
    const s = good();
    delete s.calls;
    assert.ok(validateStaffing(s).some((e) => /"calls" object/.test(e)));
  });

  it('refuses an unknown role, as caller or callee, with the fix named', () => {
    const e1 = calls((t) => { t.wizard = ['cook']; });
    assert.ok(e1.some((e) => /unknown role wizard.*remove/.test(e)), e1.join('\n'));
    const e2 = calls((t) => { t.shipwright.push('wizard'); });
    assert.ok(e2.some((e) => /calls\.shipwright.*unknown role "wizard".*fix the name/.test(e)), e2.join('\n'));
    const e3 = calls((t) => { t.cook = 'doctor'; });
    assert.ok(e3.some((e) => /calls\.cook must be a list/.test(e)), e3.join('\n'));
  });

  it('refuses any edge into the navigator', () => {
    for (const from of ['helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'cook', 'archaeologist', 'navigator']) {
      const errors = calls((t) => { t[from] = [...t[from], 'navigator']; });
      assert.ok(errors.some((e) => e.includes(`calls.${from} calls the navigator`) && /remove/.test(e)), `${from}: ${errors.join('\n')}`);
    }
  });

  it('refuses a helmsman edge from any role but the navigator, naming the fix', () => {
    for (const from of ['helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'cook', 'archaeologist']) {
      const errors = calls((t) => { t[from] = [...t[from], 'helmsman']; });
      assert.ok(errors.some((e) => e.includes(`calls.${from} calls the helmsman`) && /only the navigator/.test(e) && /remove/.test(e)), `${from}: ${errors.join('\n')}`);
    }
  });

  it('refuses a self-edge for every role but the archaeologist', () => {
    for (const from of ROLES.filter((r) => r !== 'archaeologist' && r !== 'navigator' && r !== 'helmsman')) {
      const errors = calls((t) => { t[from] = [...t[from], from]; });
      assert.ok(errors.some((e) => e.includes(`calls.${from} calls itself`)), `${from}: ${errors.join('\n')}`);
    }
  });

  it('refuses a cycle and names it', () => {
    const two = calls((t) => { t.doctor = ['sniper']; });
    assert.ok(two.some((e) => /cycle: (sniper -> doctor -> sniper|doctor -> sniper -> doctor)/.test(e)), two.join('\n'));
    const three = calls((t) => { t.cook = ['shipwright']; });
    const hit = three.find((e) => /cycle/.test(e));
    assert.ok(hit, three.join('\n'));
    assert.match(hit, /shipwright/);
    assert.match(hit, /cook/);
    assert.match(hit, /remove one of those edges/);
    const upward = calls((t) => { t.sniper = [...t.sniper, 'shipwright']; });
    assert.ok(upward.some((e) => /cycle: .*shipwright.*sniper/.test(e)), upward.join('\n'));
  });

  it('the archaeologist self-edge does not hide a real cycle through the archaeologist', () => {
    const errors = calls((t) => { t.archaeologist = ['archaeologist', 'cook']; t.cook = ['archaeologist']; });
    assert.ok(errors.some((e) => /cycle: .*archaeologist.*cook/.test(e)), errors.join('\n'));
  });

  it('may-call is true for every row of the full table and false for the rest', () => {
    const staffing = good();
    for (const [from, tos] of Object.entries(FULL_TABLE)) {
      for (const to of ROLES) {
        assert.equal(mayCall(staffing, from, to), tos.includes(to), `${from} -> ${to}`);
      }
    }
  });

  it('may-call refuses a sample of forbidden pairs', () => {
    const staffing = good();
    for (const [from, to] of [
      ['swordsman', 'cook'], ['swordsman', 'shipwright'], ['sniper', 'sniper'], ['doctor', 'doctor'],
      ['doctor', 'archaeologist'], ['cook', 'doctor'], ['shipwright', 'swordsman'], ['musician', 'shipwright'],
      ['helmsman', 'navigator'], ['helmsman', 'helmsman'], ['shipwright', 'helmsman'], ['sniper', 'navigator'],
    ]) {
      assert.equal(mayCall(staffing, from, to), false, `${from} -> ${to}`);
    }
    assert.equal(mayCall({ roles: {} }, 'navigator', 'cook'), false, 'no table, no calls');
    assert.equal(mayCall(staffing, 'wizard', 'cook'), false);
  });

  it('the captain is not bound by the table, but may only name a real role', () => {
    const staffing = good();
    for (const to of ROLES) assert.equal(mayCall(staffing, 'captain', to), true, to);
    assert.equal(mayCall(staffing, 'captain', 'wizard'), false);
  });

  it('the shipped staffing file carries the spec table exactly, and nine roles with rows', () => {
    const shipped = JSON.parse(readFileSync(SHIPPED, 'utf8'));
    assert.deepEqual(shipped.calls, FULL_TABLE);
    for (const role of ROLES) assert.ok(shipped.roles[role]?.length > 0, role);
    assert.deepEqual(Object.keys(shipped.roles).sort(), [...ROLES].sort(), 'no role outside the nine');
  });

  it('the shipped file keeps the review rules', () => {
    const { roles } = JSON.parse(readFileSync(SHIPPED, 'utf8'));
    const gates = roles.swordsman.filter((r) => r.provider !== LOCAL_PROVIDER);
    for (const r of roles.swordsman) {
      assert.ok(Array.isArray(r.reviews) && r.reviews.length > 0, `swordsman ${r.harness}/${r.model} says what it reviews`);
    }
    for (const p of new Set(roles.shipwright.map((r) => r.provider))) {
      assert.ok(gates.some((g) => g.reviews.includes(p)), `shipwright provider ${p} has a non-local swordsman that reviews it`);
    }
    for (const g of gates.filter((x) => x.reviews.includes(x.provider))) {
      const same = roles.shipwright.filter((b) => b.provider === g.provider);
      assert.ok(same.some((b) => b.model !== g.model), `swordsman ${g.harness}/${g.model} is no same-model review of its own provider`);
    }
  });

  it('fixture new-role rows follow the spec', () => {
    const { roles } = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    const key = (r) => `${r.harness}/${r.model}/${r.provider}/${r.rung}`;
    assert.deepEqual(roles.shipwright.filter((r) => r.provider !== 'local').map(key), roles.sniper.map(key), 'shipwright inherits the sniper rows, in order (local rows are exempt)');
    for (const r of roles.helmsman) assert.equal(r.rung, 'standard');
    const known = new Set(Object.entries(roles).filter(([k]) => !['helmsman', 'shipwright', 'musician'].includes(k)).flatMap(([, v]) => v.map((r) => `${r.harness}/${r.model}`)));
    for (const role of ['helmsman', 'shipwright', 'musician']) {
      for (const r of roles[role].filter((x) => x.provider !== 'local')) assert.ok(known.has(`${r.harness}/${r.model}`), `${role} reuses a shipped model: ${r.harness}/${r.model}`);
    }
    assert.deepEqual([...new Set(roles.musician.map((r) => r.harness))].sort(), [...new Set(roles.sniper.map((r) => r.harness))].sort(), 'one musician row per supported harness');
  });
});
