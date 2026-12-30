import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, chmodSync, cpSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseStaffing } from '../kit/scripts/staffing.mjs';
import { REPO_ROOT, createTempGitDir } from './helpers/scratch-repo.mjs';
import { makeTempDir } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts', 'dispatch.mjs');
const FILE = process.env.SHIPPED_STAFFING_FILE ?? join(KIT, 'docs/agents/staffing.json');
const text = readFileSync(FILE, 'utf8');
const shipped = JSON.parse(text);
const rows = (role) => shipped.roles[role];
const allRows = () => Object.entries(shipped.roles).flatMap(([role, list]) => list.map((row) => ({ role, row })));
const adapterFor = (harness) => JSON.parse(readFileSync(join(KIT, 'adapters', harness, 'adapter.json'), 'utf8'));

describe('shipped staffing rows follow the lane rules (multi-lane 11, herdr-first 03)', () => {
  it('every local row sets a lane, a backend and a positive maxConcurrent', () => {
    for (const { role, row } of allRows().filter((x) => x.row.provider === 'local')) {
      for (const f of ['lane', 'backend']) assert.match(row[f] ?? '', /\S/, `${role} ${row.harness}: local row needs ${f}`);
      assert.ok(Number.isInteger(row.maxConcurrent) && row.maxConcurrent >= 1, `${role} ${row.harness}: maxConcurrent`);
    }
  });

  it('every local shipwright can be reviewed by a non-local swordsman', () => {
    const gates = rows('swordsman').filter((r) => r.provider !== 'local');
    assert.ok(gates.some((r) => r.reviews.includes('local')), 'a non-local swordsman row reviews local');
  });

  it('no row staffs a provider its adapter refuses', () => {
    const r = parseStaffing(text);
    assert.deepEqual(r.errors, []);
    for (const { role, row } of allRows()) {
      const adapter = adapterFor(row.harness);
      assert.ok(adapter.providers.includes(row.provider), `${role}: ${row.harness} refuses ${row.provider}`);
    }
  });

  it('a provider that has its own harness is never staffed through another harness', () => {
    const adapterDirs = readdirSync(join(KIT, 'adapters'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    const own = new Map();
    for (const dir of adapterDirs) {
      const { providers } = adapterFor(dir);
      if (providers.length === 1) own.set(providers[0], dir);
    }
    for (const { role, row } of allRows()) {
      if (own.has(row.provider)) assert.equal(row.harness, own.get(row.provider), `${role}: ${row.provider} runs only in its own harness`);
    }
  });

  it('holds no machine label and passes the staffing check script', () => {
    for (const { row } of allRows()) assert.equal(row.machine, undefined);
    assert.doesNotMatch(text, /"machine"/);
    // check-staffing reads the machine overlay from the git common directory of the
    // file it is given, so GIT_DIR points git at a temporary git directory and this
    // run never sees this checkout's real overlay (herdr-first 01).
    const g = createTempGitDir();
    try {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
      const res = spawnSync('node', [join(KIT, 'scripts/check-staffing.mjs'), FILE], { encoding: 'utf8', env: { ...env, GIT_DIR: g.gitDir } });
      assert.equal(res.status, 0, res.stderr);
    } finally { g.cleanup(); }
  });

  it('every helmsman row names a harness that has an adapter', () => {
    for (const row of rows('helmsman')) assert.ok(adapterFor(row.harness).harness);
  });

  it('every shipped row passes dispatch --check', () => {
    const root = makeTempDir('nakama-shipped-lanes-');
    const env0 = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_')));
    execFileSync('git', ['init', '-q'], { cwd: root, env: env0 });
    mkdirSync(join(root, 'docs/agents'), { recursive: true });
    writeFileSync(join(root, 'docs/agents/staffing.json'), text);
    cpSync(join(KIT, 'adapters'), join(root, 'docs/agents/adapters'), { recursive: true });
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const harness of new Set(allRows().map((x) => x.row.harness))) {
      const cmd = adapterFor(harness).start.command;
      writeFileSync(join(bin, cmd), '#!/bin/sh\n');
      chmodSync(join(bin, cmd), 0o755);
    }
    const r = spawnSync('node', [DISPATCH, '--check'], {
      encoding: 'utf8', cwd: root,
      env: { ...env0, PATH: `${bin}:${process.env.PATH}`, DISPATCH_REPO_ROOT: root },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /^FAIL/m);
    for (const { role, row } of allRows()) {
      assert.match(r.stdout, new RegExp(`ok\\s+${role} row \\d+ \\(${row.harness} `), `${role} ${row.harness}`);
    }
  });
});
