import { it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, staff, adapter, executable, git, DISPATCH, TICKET } from './helpers/relieve-fixtures.mjs';

const AGY_MANIFEST = JSON.parse(readFileSync(new URL('../kit/adapters/agy/adapter.json', import.meta.url), 'utf8'));
const payload = (...fractions) => JSON.stringify({
  groups: [fractions.map((remaining_fraction, i) => ({ window: `W${i}`, remaining_fraction }))],
});

function setupQuotaCase(t, { id, fractions = [0.8], raw, role = 'sniper', harness = 'agy', provider = 'google', extraManifest, mixed = false }) {
  const f = fixture(t);
  const manifest = structuredClone(AGY_MANIFEST);
  const dir = join(f.root, 'docs/agents/adapters/agy');
  mkdirSync(dir, { recursive: true });
  const marker = join(f.dir, 'ran');
  const data = raw ?? payload(...fractions);
  executable(join(f.dir, 'path', 'agy'), `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(' ') + '\\n');
require('node:fs').writeSync(1, ${JSON.stringify(data)});
if (${JSON.stringify(id)} === 'sign-stderr') console.error('not logged into Antigravity');
if (${JSON.stringify(id)} === 'large-stderr') for (let i = 0; i < 256; i++) require('node:fs').writeSync(2, 'X'.repeat(8192));
if (${JSON.stringify(id)} === 'hang') { process.on('SIGTERM', () => {}); setTimeout(() => {}, 15000); }
if (${JSON.stringify(id)} === 'nonzero') process.exitCode = 1;
`);
  if (extraManifest) extraManifest(manifest);
  writeFileSync(join(dir, 'adapter.json'), JSON.stringify(manifest));
  staff(f, s => {
    s.roles.swordsman[0].reviews.push('google');
    const base = { ...s.roles[role][0], harness, provider };
    s.roles[role] = mixed
      ? [{ ...base, harness: 'agy' }, { ...base, harness: 'stub' }]
      : [base];
  });
  if (harness === 'stub' || mixed) {
    writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify({ ...adapter('node'), providers: ['google'] }));
  }
  const reads = () => existsSync(marker) ? readFileSync(marker, 'utf8').trim() : '';
  return { ...f, marker, reads };
}

function quotaLines(text) {
  return text.split('\n').filter(line => /quota|cannot tell|signed out|not logged into Antigravity/i.test(line));
}

for (const [id, fractions, want, extra] of [
  ['good', [0.92, 0.8], 'ok', {}],
  ['sign-stderr', [0.92, 0.8], 'ok', {}],
  ['large-stderr', [0.92, 0.8], 'ok', {}],
  ['zero', [0.92, 0], 'warn', {}],
  ['tie', [0.92, 0.25], 'warn', {}],
  ['multiple-low', [0.2, 0.1, 0], 'warn', {}],
  ['above', [0.92, 0.25000000000000006], 'ok', {}],
  ['nonzero', [0.92, 0.8], 'cannot tell', {}],
  ['junk', [], 'cannot tell', { raw: 'not-json' }],
  ['hang', [0.92, 0.8], 'cannot tell', {}],
  ['missing-reader', [0.92, 0.8], 'cannot tell', { extraManifest: m => { m.usage.quota.google.command = 'missing-swm-45-reader'; } }],
  ['no-declared-read', [0.92, 0.8], 'silent', { extraManifest: m => { delete m.usage; } }],
  ['other-harness', [0.92, 0.8], 'silent', { harness: 'stub' }],
  ['other-provider', [0.92, 0.8], 'silent', { provider: 'anthropic' }],
  ['dry-run', [0.92, 0.8], 'cannot tell', { flags: ['--dry-run'] }],
  ['pending-clone', [0.92, 0.8], 'cannot tell', { role: 'shipwright', pending: true }],
]) {
  it(`start: ${id}`, t => {
    const f = setupQuotaCase(t, { id, fractions, ...extra });
    const flags = extra.pending ? ['--clone', '--cwd', join(f.dir, 'new')] : (extra.flags ?? []);
    const before = Date.now();
    const r = f.run(DISPATCH, [extra.role ?? 'sniper', TICKET, ...flags]);
    const ms = Date.now() - before;
    assert.equal(r.status, 0, r.stderr);
    assert.equal(f.agents().length, id === 'dry-run' ? 0 : 1);
    const lines = quotaLines(r.stderr);
    assert.equal(lines.length, want === 'silent' ? 0 : 1, `stderr: ${r.stderr}`);
    if (want !== 'silent') assert.ok(lines[0].includes(want), `expected "${want}" in "${lines[0]}"`);
    if (id === 'above') assert.doesNotMatch(lines[0], /75%\s*used/);
    assert.doesNotMatch(r.stdout + r.stderr, /signed out|not logged into Antigravity/i);
    if (id === 'dry-run') assert.doesNotThrow(() => JSON.parse(r.stdout));
    const skipped = ['no-declared-read', 'other-harness', 'other-provider', 'missing-reader', 'dry-run', 'pending-clone'].includes(id);
    assert.equal(f.reads(), skipped ? '' : 'usage --json');
    if (id === 'hang') assert.ok(ms < 10000, `hang took ${ms}ms`);
  });
}

for (const [id, fractions, want, extra] of [
  ['check-ok', [0.92, 0.25000000000000006], 'ok', {}],
  ['check-warn', [0.92, 0], 'warn', {}],
  ['check-junk', [], 'cannot tell', { raw: 'not-json' }],
  ['check-coord', [0.92, 0.8], 'cannot tell', { role: 'helmsman' }],
  ['check-mixed', [0.92, 0.8], 'ok', { mixed: true }],
]) {
  it(`check: ${id}`, t => {
    const f = setupQuotaCase(t, { id, fractions, ...extra });
    const r = f.run(DISPATCH, ['--check', extra.role ?? 'sniper']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(f.agents().length, 0);
    assert.deepEqual(f.calls(), []);
    const lines = quotaLines(r.stdout);
    assert.equal(lines.length, 1, `stdout: ${r.stdout}`);
    assert.ok(lines[0].includes(want), `expected "${want}" in "${lines[0]}"`);
    if (id === 'check-ok') {
      assert.doesNotMatch(lines[0], /75%\s*used/);
      assert.doesNotMatch(r.stdout, /login and usage not checked/);
    }
    if (id === 'check-warn') assert.doesNotMatch(r.stdout, /login and usage not checked/);
    if (id === 'check-junk' || id === 'check-coord') assert.match(r.stdout, /login and usage not checked/);
    assert.doesNotMatch(r.stdout + r.stderr, /signed out|not logged into Antigravity/i);
    assert.equal(f.reads(), id === 'check-coord' ? '' : 'usage --json');
  });
}

it('unit: fractional readings compare directly against 25% remaining without subtraction rounding', async () => {
  const core = await import('../kit/scripts/dispatch-core.mjs');
  const read = { bucketKey: 'window', leftFraction: 'remaining_fraction' };
  const verdict = f => core.readingVerdict(core.quotaReading(payload(0.92, f), read));
  assert.equal(verdict(0), 'warn');
  assert.equal(verdict(0.25), 'warn');
  assert.equal(verdict(0.25000000000000006), 'ok');
  assert.equal(verdict(0.8), 'ok');
  assert.equal(core.readingVerdict(core.quotaReading('{"groups":[[{"window":"W"}]]}', read)), 'cannot tell');
  assert.equal(core.readingVerdict(core.quotaReading('{"groups":[[{"remaining_fraction":0.8}]]}', read)), 'cannot tell');
  assert.equal(core.readingVerdict(core.quotaReading('{"groups":[[{"window":"W","remaining_fraction":1.1}]]}', read)), 'cannot tell');
  assert.equal(core.readingVerdict(core.quotaReading('{"window":[]}', { leftPct: 'window.length' })), 'cannot tell');
  assert.equal(core.readingVerdict(core.quotaReading('{"used":75}', { usedPct: 'used' })), 'warn');
  assert.equal(core.readingVerdict(core.quotaReading('{"used":74.9}', { usedPct: 'used' })), 'ok');
});

it('a timed-out result reader can clean up on SIGTERM and the call still closes', t => {
  const f = fixture(t);
  const script = `
    process.on('SIGTERM', () => {
      require('node:fs').writeFileSync('cleaned', 'yes');
      process.exit(0);
    });
    setInterval(() => {}, 1000);
  `;
  const usage = { command: process.execPath, args: ['-e', script], shape: { costUsd: 'cost' } };
  writeFileSync(join(f.root, 'docs/agents/adapters/stub/adapter.json'), JSON.stringify({ ...adapter('node'), usage }));
  const launch = f.run(DISPATCH, ['helmsman', TICKET, '--caller', 'navigator']);
  assert.equal(launch.status, 0, launch.stderr);
  const r = f.run(DISPATCH, ['--log-result', TICKET, 'helmsman', 'DONE helmsman ticket-27: finished',
    '--caller', 'navigator', '--keep-pane']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(f.callLog().at(-1).result, /finished/);
  assert.equal(f.callLog().at(-1).costUsd, null);
  assert.ok(existsSync(join(f.root, 'cleaned')), 'the reader received SIGTERM and cleaned up');
});

it('an absent window.length on a JSON array gives one cannot tell warning and allows launch', t => {
  const f = fixture(t);
  const dir = join(f.root, 'docs/agents/adapters/agy');
  mkdirSync(dir, { recursive: true });
  const marker = join(f.dir, 'ran');
  executable(join(f.dir, 'path', 'agy'), `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'usage\\n');
require('node:fs').writeSync(1, '{"window":[]}');
`);
  const manifest = structuredClone(AGY_MANIFEST);
  manifest.usage.quota.google = { command: 'agy', args: ['usage', '--json'], leftPct: 'window.length' };
  writeFileSync(join(dir, 'adapter.json'), JSON.stringify(manifest));
  staff(f, s => {
    s.roles.swordsman[0].reviews.push('google');
    s.roles.sniper = [{ ...s.roles.sniper[0], harness: 'agy', provider: 'google' }];
  });
  const r = f.run(DISPATCH, ['sniper', TICKET]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(quotaLines(r.stderr).length, 1);
  assert.ok(quotaLines(r.stderr)[0].includes('cannot tell'));
  assert.equal(f.agents().length, 1);
});

it('a rejected linked project keeps its reader silent even when the dispatch root is clean', t => {
  const f = fixture(t);
  const marker = join(f.dir, 'ran');
  const command = join(f.dir, 'path', 'guarded');
  executable(command, `#!/bin/sh
echo "$@" >> "${marker}"
echo '{"groups":[[{"window":"W","remaining_fraction":0.8}]]}'
`);
  const dir = join(f.root, 'docs/agents/adapters/agy');
  mkdirSync(dir, { recursive: true });
  const manifest = {
    ...adapter('node'), harness: 'agy', userRules: true, providers: ['google'],
    start: { command: 'guarded', args: ['--model', '{model}', '{toolset}', '{prompt}'] },
    toolSets: { 'read-only': ['--sandbox', 'read-only'], build: ['--sandbox', 'workspace'] },
    usage: { quota: { google: { command: 'guarded', args: ['usage', '--json'], bucketKey: 'window', leftFraction: 'remaining_fraction' } } },
  };
  writeFileSync(join(dir, 'adapter.json'), JSON.stringify(manifest));
  staff(f, s => {
    s.roles.swordsman[0].reviews.push('google');
    s.roles.sniper = [{ ...s.roles.sniper[0], harness: 'agy', provider: 'google' }];
  });
  const linked = join(f.dir, 'linked');
  git(f.root, 'worktree', 'add', '-q', '-b', 'linked', linked);
  mkdirSync(join(linked, '.agents'));
  writeFileSync(join(linked, '.agents/hooks.json'), '{}');
  git(linked, 'add', '.agents/hooks.json');
  git(linked, 'commit', '-qm', 'project hooks');
  const r = f.run(DISPATCH, ['sniper', TICKET, '--cwd', linked]);
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /is not one adapter agy allows/);
  assert.ok(!existsSync(marker), 'guarded reader must not run for a rejected linked project');
});

it('a checked local project invokes the guarded reader once in that project directory', t => {
  const f = fixture(t);
  const marker = join(f.dir, 'ran');
  const command = join(f.dir, 'path', 'guarded');
  executable(command, `#!/bin/sh
echo "$PWD" >> "${marker}.cwd"
echo "$@" >> "${marker}"
echo '{"groups":[[{"window":"W","remaining_fraction":0.8}]]}'
`);
  const dir = join(f.root, 'docs/agents/adapters/agy');
  mkdirSync(dir, { recursive: true });
  const manifest = {
    ...adapter('node'), harness: 'agy', userRules: true, providers: ['google'],
    start: { command: 'guarded', args: ['--model', '{model}', '{toolset}', '{prompt}'] },
    toolSets: { 'read-only': ['--sandbox', 'read-only'], build: ['--sandbox', 'workspace'] },
    usage: { quota: { google: { command: 'guarded', args: ['usage', '--json'], bucketKey: 'window', leftFraction: 'remaining_fraction' } } },
  };
  writeFileSync(join(dir, 'adapter.json'), JSON.stringify(manifest));
  staff(f, s => {
    s.roles.swordsman[0].reviews.push('google');
    s.roles.sniper = [{ ...s.roles.sniper[0], harness: 'agy', provider: 'google' }];
  });
  const linked = join(f.dir, 'linked');
  git(f.root, 'worktree', 'add', '-q', '-b', 'linked', linked);
  const r = f.run(DISPATCH, ['sniper', TICKET, '--cwd', linked]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(marker, 'utf8').trim(), 'usage --json');
  assert.equal(readFileSync(`${marker}.cwd`, 'utf8').trim(), linked);
  assert.match(r.stderr, /quota ok: google 80% left \(adapter agy\)/);
});
