import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { TOOL_SETS } from '../kit/scripts/staffing.mjs';

const HARNESSES = ['agy', 'claude-code', 'codex', 'grok-build', 'pi'];

// The names of the files the manifests install, by source and by destination.
function kitFileNames() {
  const folder = join(REPO_ROOT, 'kit', 'manifest.d');
  const lines = readdirSync(folder).flatMap((f) => readFileSync(join(folder, f), 'utf8').split('\n'));
  const entries = lines.filter((l) => l.trim() && !l.startsWith('#'));
  return new Set(entries.flatMap((l) => l.trim().split(':').slice(0, 2)).map((p) => basename(p)));
}

// The paths a page gives for a kit file: relative links, and words in code spans that hold a slash.
// A sentence about the kit's own source tree may name that tree's `kit/` paths.
function namedPaths(text, names) {
  const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^([a-z]+:|#)/i.test(l));
  const spans = text.split('\n').flatMap((line) => line.split(/(?<=\.) (?=[A-Z])/)).flatMap((sentence) =>
    [...sentence.matchAll(/`([^`]+)`/g)]
      .flatMap((m) => m[1].split(/\s+/))
      .filter((w) => w.includes('/') && !/[<{*…~]/.test(w))
      .filter((w) => !(w.startsWith('kit/') && /source tree|kit's own repo/.test(sentence))));
  return [...links, ...spans].map((p) => p.split('#')[0]).filter((p) => names.has(basename(p)));
}

describe('the adapter pages in a scratch install', () => {
  let repo;
  const installed = (...parts) => join(repo.dir, 'docs', 'agents', ...parts);
  const page = (harness) => readFileSync(installed('adapters', harness, 'README.md'), 'utf8');

  before(() => {
    repo = createScratchRepo();
    const res = runInstaller(repo.dir);
    assert.equal(res.status, 0, res.stderr);
  });
  after(() => repo.cleanup());

  it('name no kit file by a path that is not there', () => {
    const names = kitFileNames();
    const pages = [...HARNESSES.map((h) => installed('adapters', h, 'README.md')), installed('add-a-harness.md')];
    const missing = [];
    let seen = 0;
    for (const file of pages) {
      for (const path of namedPaths(readFileSync(file, 'utf8'), names)) {
        seen += 1;
        if (!existsSync(join(dirname(file), path)) && !existsSync(join(repo.dir, path))) {
          missing.push(`${file.slice(repo.dir.length + 1)}: ${path}`);
        }
      }
    }
    assert.ok(seen > 10, `only ${seen} paths were read from the pages`);
    assert.deepEqual(missing, []);
  });

  it('give the Codex page no trial row, and name every build role', () => {
    const doc = page('codex');
    assert.doesNotMatch(doc, /trial row|`AGENTS\.md` in this repo/i);
    const part = doc.split('## Starting a build\n')[1].split('\n## ')[0];
    for (const [role, set] of Object.entries(TOOL_SETS)) {
      if (set === 'build') assert.match(part, new RegExp(`\\b${role}\\b`), role);
    }
    assert.ok(part.includes('`--worktree <branch> --cwd <new-folder>`'), part);
  });

  it('state the coordinator limits on the pi and Grok Build pages', () => {
    for (const harness of ['pi', 'grok-build']) {
      const part = page(harness).split('## Coordinator permissions\n')[1].split('\n## ')[0];
      assert.ok(part.includes('A dispatched coordinator can write only under `docs/plans/`, and can run no kit script but `dispatch`, `land` and `crew-status`.'), harness);
      assert.ok(part.includes('relative `node scripts/...` form'), harness);
    }
    assert.ok(page('pi').includes('`( ) ; & | < > $`, a backslash and backticks even inside quotes'));
  });

  it('agree between the pi guard and its page', async () => {
    const guard = await import(pathToFileURL(installed('adapters', 'pi', 'coordinate-guard.ts')).href);
    let call;
    guard.default({ on(event, handler) { if (event === 'tool_call') call = handler; } });
    const blocked = async (toolName, input) => Boolean((await call({ toolName, input }, { cwd: repo.dir }))?.block);
    // The scripts and characters are read from the page, so the page and the guard are compared.
    const part = page('pi').split('## Coordinator permissions\n')[1].split('\n## ')[0];
    const scripts = [...(part.match(/no kit script but (.*?)\./)?.[1] ?? '').matchAll(/`([\w-]+)`/g)].map((m) => m[1]);
    const chars = [...(part.match(/guard refuses `([^`]+)`/)?.[1] ?? '').replace(/ /g, '')];
    assert.deepEqual(scripts, ['dispatch', 'land', 'crew-status']);
    assert.ok(chars.length > 0, 'the page lists the characters the guard refuses');

    assert.equal(await blocked('write', { path: 'docs/plans/v1/spec.md' }), false);
    assert.equal(await blocked('write', { path: 'src/app.js' }), true);
    for (const script of scripts) {
      assert.equal(await blocked('bash', { command: `node scripts/${script}.mjs --help` }), false, script);
      assert.equal(await blocked('bash', { command: `node ${join(repo.dir, 'scripts', `${script}.mjs`)}` }), true, script);
    }
    const others = readdirSync(join(repo.dir, 'scripts')).filter((f) => f.endsWith('.mjs') && !scripts.includes(f.slice(0, -4)));
    assert.ok(others.length > 0);
    for (const script of others) assert.equal(await blocked('bash', { command: `node scripts/${script}` }), true, script);
    for (const char of [...chars, '\\', '`']) {
      assert.equal(await blocked('bash', { command: `node scripts/dispatch.mjs --log-result t shipwright "a ${char} b"` }), true, char);
    }
  });

  it('say on the Claude Code page that the hook is not a security boundary', () => {
    const part = page('claude-code').split('## What the command guard refuses\n')[1].split('\n## ')[0];
    assert.match(part, /hook is not a security boundary/);
  });
});
