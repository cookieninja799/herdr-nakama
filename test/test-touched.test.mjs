import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLog, commitOn, fixture, land, logLines, reviewLog, sh } from './helpers/land.mjs';

it('landing still runs the full command with a passing ticket command configured', () => {
  const f = fixture('echo full-check-failed && false\nticket_check_command=true');
  commitOn(f.work, 't1', 'one.txt');
  logLines(f, [buildLog(), reviewLog(sh(f.work, 'rev-parse', 't1'))]);
  const result = land(f, 't1');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /check command .*full-check-failed.* failed/);
});

function runChanged(files, env = process.env) {
  const { work } = fixture();
  function put(file, text) {
    const path = join(work, file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
  }
  put('package.json', JSON.stringify({ scripts: { test: 'echo FULL-RUN' } }));
  put('test/one.test.mjs', '// kit/scripts/source.mjs\nconsole.log("first-test", process.env.NODE_OPTIONS)');
  put('test/sub/two.test.mjs', '// source.mjs\nconsole.log("second-test")');
  put('test/unrelated.test.mjs', 'throw Error("unrelated")');
  sh(work, 'add', '.');
  sh(work, 'commit', '-qm', 'seed');
  for (const file of files) put(file, file === 'package.json' ? '{"scripts":{"test":"echo FULL-RUN"}}\n' : 'console.log("direct-test")');
  sh(work, 'add', '.');
  const script = fileURLToPath(new URL('../scripts/test-touched.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script], { cwd: work, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

it('runs changed tests and every test naming the source, including nested tests', () => {
  const output = runChanged(['test/new.test.mjs', 'kit/scripts/source.mjs']);
  for (const marker of ['first-test', 'second-test', 'direct-test']) assert.ok(output.includes(marker), output);
  assert.doesNotMatch(output, /FULL-RUN/);
});

for (const file of ['test/helpers/shared.mjs', 'scripts/test.mjs', 'scripts/test-touched.mjs', 'package.json', 'unknown.mjs']) {
  it(`falls back to the suite for ${file} even alongside a changed test`, () => {
    assert.match(runChanged([file, 'test/new.test.mjs']), /FULL-RUN/);
  });
}

it('preserves unrelated options even when a quoted title mentions a filter', () => {
  const options = '--no-warnings --title="keep --test-only here"';
  const output = runChanged(['kit/scripts/source.mjs'], { ...process.env, NODE_OPTIONS: options });
  assert.ok(output.includes('first-test ' + options), output);
});

it('uses the full runner to strip inherited test filters', () => {
  const env = { ...process.env, NODE_OPTIONS: '--no-warnings "--test_skip_pattern=skip"' };
  assert.match(runChanged(['kit/scripts/source.mjs'], env), /FULL-RUN/);
});
