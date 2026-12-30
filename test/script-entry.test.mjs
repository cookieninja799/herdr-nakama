import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

// v1 ticket 266: a kit script called by a path that goes through a link does its work.

// One finished call, so conformance has a rate to print. With an empty log it prints nothing by any path.
const CALL = {
  id: 'aa', time: '2026-12-17T12:00:00.000Z', caller: 'helmsman', callee: 'shipwright', ticket: '46',
  depth: 0, turns: 10, result: null, name: 'wave-ship', agent: 'wave-agent', model: 'model-a',
};

// What each script does by its real path when it runs: the exit code and a piece of its output.
const SCRIPTS = {
  'relay-result.mjs': { status: 2, stderr: /needs --agent, --caller and --sidecar/ },
  'await-relay.mjs': { status: 1, stderr: /HERDR_PANE_ID is not set/ },
  'detect-stage.mjs': { status: 0, stdout: /"suggestion"/ },
  'conformance.mjs': { status: 0, stdout: /^role shipwright: calls 1 /m, args: ['--git-dir', 'log'] },
  'setup-crew.mjs': { status: 1, stderr: /no kit found/ },
};

function fixture(folder) {
  const parent = makeTempRoot('nakama-entry-');
  const repo = join(parent, folder);
  const cwd = join(parent, 'cwd');
  cpSync(join(REPO_ROOT, 'kit/scripts'), join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(cwd, 'log'), { recursive: true });
  writeFileSync(join(cwd, 'log/calls.jsonl'),
    `${JSON.stringify(CALL)}\n${JSON.stringify({ ...CALL, result: 'DONE shipwright wave-ship: built' })}\n`);
  symlinkSync(repo, join(parent, 'linked repo'));
  return { cwd, real: join(repo, 'scripts'), link: join(parent, 'linked repo', 'scripts') };
}

function run(cwd, script, args = []) {
  const env = { ...process.env };
  for (const name of ['HERDR_PANE_ID', 'NAKAMA_REPO_ROOT']) delete env[name];
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8', timeout: 30000 });
  return { status, stdout, stderr };
}

describe('runs the same through a link', () => {
  for (const folder of ['repo', 'a repo']) {
    for (const [name, want] of Object.entries(SCRIPTS)) {
      it(`${name}, in "${folder}"`, () => {
        const f = fixture(folder);
        const real = run(f.cwd, join(f.real, name), want.args);
        assert.equal(real.status, want.status, real.stderr);
        for (const stream of ['stdout', 'stderr']) if (want[stream]) assert.match(real[stream], want[stream]);
        assert.deepEqual(run(f.cwd, join(f.link, name), want.args), real);
      });
    }
  }
});

const RESOLVED = /realpathSync\(process\.argv\[1\]\)/g;
const RESOLVED_SELF = /realpathSync\(fileURLToPath\(import\.meta\.url\)\)/g;

/** Statements that compare the started path, as it was typed or resolved, with an unresolved one. */
function unresolvedChecks(text) {
  return text.replace(RESOLVED, 'RESOLVED').replace(RESOLVED_SELF, 'SELF').split(/[;{}]|&&|\|\|/)
    .filter((part) => /[!=]==?/.test(part)
      && (part.includes('process.argv[1]') || (part.includes('RESOLVED') && part.includes('import.meta'))))
    .map((part) => part.trim());
}

describe('no script compares unresolved paths', () => {
  // Guard: tests the sweep itself, so it holds before this ticket.
  it('finds the old forms and leaves the resolved ones', () => {
    for (const old of [
      'if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();',
      'const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;',
      'if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {',
      'if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {',
      'if (path.resolve(process.argv[1]) ===\n  fileURLToPath(import.meta.url)) main();',
    ]) assert.equal(unresolvedChecks(old).length, 1, old);
    for (const good of [
      'if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) main();',
      "if (existsSync(process.argv[1] ?? '') && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {",
    ]) assert.deepEqual(unresolvedChecks(good), [], good);
  });

  it('fails a check that resolves the started path only', () => {
    for (const half of [
      'if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();',
      'if (fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();',
      'if (pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) main();',
    ]) assert.equal(unresolvedChecks(half).length, 1, half);
  });

  // Guard for `scripts`: it held no old form before this ticket.
  for (const dir of ['kit/scripts', 'scripts']) {
    it(dir, () => {
      const files = readdirSync(join(REPO_ROOT, dir), { recursive: true }).filter((f) => f.endsWith('.mjs'));
      assert.ok(files.length > 0);
      const found = files.flatMap((f) => unresolvedChecks(readFileSync(join(REPO_ROOT, dir, f), 'utf8')).map((part) => `${dir}/${f}: ${part}`));
      assert.deepEqual(found, []);
    });
  }
});
