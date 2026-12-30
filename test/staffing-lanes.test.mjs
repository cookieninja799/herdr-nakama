import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';
import {
  parseStaffing, validateStaffing, mergeMachineOverlay, toolSetFor,
} from '../kit/scripts/staffing.mjs';

const KIT = join(REPO_ROOT, 'kit');
const shipped = JSON.parse(readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));

const row = (o = {}) => ({
  harness: 'claude-code',
  model: 'sonnet',
  provider: 'anthropic',
  rung: 'standard',
  when: 'default',
  ...o,
});
const grok = (o = {}) => row({ harness: 'grok-build', model: 'grok-x', provider: 'xai', ...o });

function staffing({ navigator, shipwright, swordsman } = {}) {
  return {
    roles: {
      navigator: navigator ?? [row({ model: 'opus', rung: 'trusted' })],
      helmsman: [row()],
      shipwright: shipwright ?? [grok()],
      sniper: [grok()],
      swordsman: swordsman ?? [row({ reviews: ['xai'] }), grok({ reviews: ['anthropic'] })],
      musician: [row({ model: 'haiku' })],
      cook: [row()],
      doctor: [row()],
      archaeologist: [row()],
    },
    calls: structuredClone(shipped.calls),
  };
}

function installedRepo() {
  const repo = createScratchRepo();
  const res = runInstaller(repo.dir);
  assert.equal(res.status, 0, res.stderr);
  return repo;
}
const writeStaffing = (repo, s) =>
  writeFileSync(join(repo.dir, 'docs/agents/staffing.json'), JSON.stringify(s, null, 2));
const runCheck = (repo) =>
  spawnSync('node', ['scripts/check-staffing.mjs'], { cwd: repo.dir, encoding: 'utf8' });

describe('lanes, the machine overlay and the new row fields (multi-lane 03)', () => {
  it('accepts a row note or warn, refuses non-text, and the staffing check shows both', () => {
    const ok = staffing({
      navigator: [row({ model: 'opus', rung: 'trusted', note: 'scarce Claude quota this week' })],
      shipwright: [grok({ warn: 'slow lane; use for well-specified tickets only' })],
    });
    const r = parseStaffing(JSON.stringify(ok));
    assert.deepEqual(r.errors, []);

    const bad = staffing({
      navigator: [row({ model: 'opus', rung: 'trusted', note: 42 })],
    });
    const badErrors = validateStaffing(bad);
    assert.ok(badErrors.some((e) => /navigator\[0\]/.test(e) && /note/i.test(e) && /text/i.test(e)), badErrors.join('\n'));
    const badWarn = staffing({ shipwright: [grok({ warn: ['not text'] })] });
    const warnErrors = validateStaffing(badWarn);
    assert.ok(warnErrors.some((e) => /shipwright\[0\]/.test(e) && /warn/i.test(e) && /text/i.test(e)), warnErrors.join('\n'));

    const repo = installedRepo();
    try {
      writeStaffing(repo, ok);
      const run = runCheck(repo);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /note:\s*scarce Claude quota this week/);
      assert.match(run.stdout, /warn:\s*slow lane; use for well-specified tickets only/);
    } finally { repo.cleanup(); }
  });

  it('the staffing check shows the loader\'s don\'t-stack warning', () => {
    const repo = installedRepo();
    try {
      writeStaffing(repo, staffing({
        navigator: [row({ model: 'opus', rung: 'trusted' })],
        shipwright: [row()],
        swordsman: [grok({ reviews: ['anthropic'] })],
      }));
      const run = runCheck(repo);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stderr, /anthropic/);
      assert.match(run.stderr, /quota/i);
      assert.match(run.stderr, /stack/i);
    } finally { repo.cleanup(); }
  });

  it('loads a row with a valid lane, maxConcurrent and backend; refuses a duplicate lane, a bad maxConcurrent and a non-text backend', () => {
    const good = staffing({
      shipwright: [grok({ lane: 'local-builder', maxConcurrent: 2, backend: 'ollama' })],
    });
    const goodRun = parseStaffing(JSON.stringify(good));
    assert.deepEqual(goodRun.errors, []);

    const dup = staffing({
      shipwright: [grok({ lane: 'local-builder' }), grok({ lane: 'local-builder' })],
    });
    const dupErrors = validateStaffing(dup);
    assert.ok(dupErrors.some((e) => /lane/.test(e) && /unique|more than one/i.test(e)), dupErrors.join('\n'));

    const zero = staffing({ shipwright: [grok({ lane: 'a', maxConcurrent: 0 })] });
    assert.ok(validateStaffing(zero).some((e) => /maxConcurrent/.test(e)), 'maxConcurrent 0 refused');
    const frac = staffing({ shipwright: [grok({ lane: 'a', maxConcurrent: 1.5 })] });
    assert.ok(validateStaffing(frac).some((e) => /maxConcurrent/.test(e)), 'maxConcurrent 1.5 refused');
    const str = staffing({ shipwright: [grok({ lane: 'a', maxConcurrent: '2' })] });
    assert.ok(validateStaffing(str).some((e) => /maxConcurrent/.test(e)), 'maxConcurrent "2" refused');
    const message = validateStaffing(zero).find((e) => /maxConcurrent/.test(e));
    assert.match(message, /left out, the machine's maxPerModel in the machine overlay counts, else 1/);
    assert.doesNotMatch(message, /default 1/, 'without a row limit the machine\'s limit may be higher than 1');

    const badBackend = staffing({ shipwright: [grok({ lane: 'a', backend: 7 })] });
    assert.ok(validateStaffing(badBackend).some((e) => /backend/.test(e) && /text/i.test(e)), 'non-text backend refused');
  });

  it('merges the overlay so the row carries its machine label, and refuses an entry for a lane no row names', () => {
    const s = staffing({ shipwright: [grok({ lane: 'local-builder' })] });
    const overlay = { lanes: { 'local-builder': { machine: 'studio-box' } } };
    const merged = mergeMachineOverlay(s, overlay);
    assert.deepEqual(merged.errors, []);
    const laneRow = merged.staffing.roles.shipwright.find((r) => r.lane === 'local-builder');
    assert.equal(laneRow.machine, 'studio-box');
    const otherRow = merged.staffing.roles.navigator[0];
    assert.equal(otherRow.machine, undefined, 'rows without a mapped lane carry no label');

    const unknown = mergeMachineOverlay(s, { lanes: { 'ghost-lane': { machine: 'studio-box' } } });
    assert.ok(unknown.errors.some((e) => /ghost-lane/.test(e) && /no .*row names|names no/i.test(e)), unknown.errors.join('\n'));
  });

  it('with no overlay, every row is local', () => {
    const s = staffing({ shipwright: [grok({ lane: 'local-builder' })] });
    const merged = mergeMachineOverlay(s, undefined);
    assert.deepEqual(merged.errors, []);
    for (const rows of Object.values(merged.staffing.roles)) {
      for (const r of rows) assert.equal(r.machine, undefined);
    }
    const text = readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8');
    assert.doesNotMatch(text, /"machine"/);
  });

  it('the role-to-tool-set table maps the roles the plan names and none for every other role', () => {
    const expected = {
      archaeologist: 'read-only',
      swordsman: 'review',
      shipwright: 'build',
      sniper: 'build',
      musician: 'build',
      navigator: 'coordinate',
      helmsman: 'coordinate',
      doctor: 'build',
      cook: 'build',
    };
    for (const [role, set] of Object.entries(expected)) {
      assert.equal(toolSetFor(role), set, role);
    }
    assert.equal(toolSetFor('stowaway'), null);
  });

  it('the staffing guide and the shipped staffing file contain no machine label; the guide uses <label>', () => {
    const guide = readFileSync(join(KIT, 'docs/agents/staffing-guide.md'), 'utf8');
    assert.match(guide, /<label>/);
    const labels = [...guide.matchAll(/"machine"\s*:\s*"([^"]*)"/g)];
    assert.ok(labels.length > 0, 'the guide shows the overlay shape');
    for (const [, value] of labels) {
      assert.equal(value, '<label>', `guide carries a concrete machine label: ${value}`);
    }
    const shippedText = readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8');
    assert.doesNotMatch(shippedText, /"machine"/);
    // The guide matches the code: no "every role" claim, and coordinate is defined only
    // as running dispatch and git on the guarded start line, with no approval-prompt claim.
    assert.doesNotMatch(guide, /Every role has a tool set/);
    assert.match(guide, /toolSetFor[^.]*null/);
    assert.doesNotMatch(guide, /asks you before/);
    assert.match(guide, /coordinate[^.]*dispatch and git[^.]*guarded start line/);
  });
});

// v1 215: the overlay says how many runs of one model a machine holds.
describe('a limit per machine in the overlay (v1 215)', () => {
  const s = () => staffing({ shipwright: [grok({ lane: 'local-builder' })] });
  const lanes = { 'local-builder': { machine: 'box-a' } };
  const FILE = '/repo/.git/machine-overlay.json';

  it('accepts an overlay with only machines, and one with both keys', () => {
    const only = mergeMachineOverlay(s(), { machines: { 'box-a': { maxPerModel: 3 } } }, FILE);
    assert.deepEqual(only.errors, []);
    assert.deepEqual(only.machines, { 'box-a': { maxPerModel: 3 } });
    assert.equal(only.staffing.roles.shipwright[0].machine, undefined);
    const both = mergeMachineOverlay(s(), { lanes, machines: { 'box-a': { maxPerModel: 3 } } }, FILE);
    assert.deepEqual(both.errors, []);
    assert.equal(both.staffing.roles.shipwright[0].machine, 'box-a');
    assert.deepEqual(both.machines, { 'box-a': { maxPerModel: 3 } });
  });

  it('guard: an overlay with only lanes works as before, and one with neither key is refused', () => {
    const only = mergeMachineOverlay(s(), { lanes }, FILE);
    assert.deepEqual(only.errors, []);
    assert.equal(only.staffing.roles.shipwright[0].machine, 'box-a');
    assert.match(mergeMachineOverlay(s(), {}, FILE).errors.join(), /"lanes"/);
  });

  it('refuses a maxPerModel that is not a whole number of 1 or more, with the file, the label and a fix', () => {
    for (const bad of [0, -1, 1.5, '3', null, true]) {
      const { errors, machines } = mergeMachineOverlay(s(), { machines: { 'box-a': { maxPerModel: bad } } }, FILE);
      assert.equal(errors.length, 1, String(bad));
      assert.ok(errors[0].includes(FILE), errors[0]);
      assert.match(errors[0], /box-a/);
      assert.match(errors[0], /whole number of 1 or more.*"maxPerModel": 2/);
      assert.deepEqual(machines, {});
    }
  });

  it('refuses an unknown key under a machine, with the file, the label and a fix', () => {
    const { errors } = mergeMachineOverlay(s(), { machines: { 'box-a': { maxPerModel: 3, maxConcurrent: 2 } } }, FILE);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes(FILE), errors[0]);
    assert.match(errors[0], /box-a.*unknown key "maxConcurrent".*maxPerModel/);
  });

  it('refuses machines or lanes that are not objects, and a machine entry that sets nothing', () => {
    for (const bad of [null, [], 3]) {
      assert.match(mergeMachineOverlay(s(), { machines: bad }, FILE).errors.join(), /"machines"/, JSON.stringify(bad));
      assert.match(mergeMachineOverlay(s(), { lanes: bad, machines: {} }, FILE).errors.join(), /"lanes"/, JSON.stringify(bad));
      assert.match(mergeMachineOverlay(s(), { machines: { 'box-a': bad } }, FILE).errors.join(), /box-a/, JSON.stringify(bad));
    }
    assert.match(mergeMachineOverlay(s(), { machines: { 'box-a': {} } }, FILE).errors.join(), /box-a.*maxPerModel/);
  });

  it('check-staffing prints each machine\'s limit, and names the overlay file when one is bad', () => {
    const repo = installedRepo();
    writeStaffing(repo, s());
    const file = join(repo.dir, '.git', 'machine-overlay.json');
    writeFileSync(file, JSON.stringify({ lanes, machines: { 'box-b': { maxPerModel: 3 } } }));
    const ok = runCheck(repo);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /box-a: 1 run of one model at once \(the default/);
    assert.match(ok.stdout, /box-b: 3 runs of one model at once \(maxPerModel/);
    for (const line of ok.stdout.split('\n').filter((l) => /box-/.test(l))) assert.doesNotMatch(line, /staffing\.json/);

    writeFileSync(file, JSON.stringify({ machines: { 'box-b': { maxPerModel: 0 } } }));
    const bad = runCheck(repo);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /machine-overlay\.json.*box-b/);
    assert.doesNotMatch(bad.stderr, /staffing\.json/, 'a label is never asked for in the committed staffing file');
  });
});
