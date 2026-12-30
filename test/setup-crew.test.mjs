import { it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { setupCrew, startCommand } from '../kit/scripts/setup-crew.mjs';
import { decideReview } from '../kit/scripts/land-decision.mjs';
import { detectStage } from '../kit/scripts/detect-stage.mjs';
import coordinateGuard from '../kit/adapters/pi/coordinate-guard.ts';
import { checkCommand } from '../kit/adapters/claude-code/command-shape.mjs';

const commands = ['agy', 'claude', 'codex', 'grok', 'pi'];
const file = 'docs/agents/staffing.json';
const manifest = '.herdr-nakama/manifest';
const read = (dir, path = file) => readFileSync(join(dir, path), 'utf8');
function scratch(t) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  return repo.dir;
}

it('lists all supported commands and leaves the target untouched without a harness', t => {
  const dir = scratch(t);
  const before = read(dir, '.git/config');
  const result = runInstaller(dir, { harnesses: [] });
  assert.notEqual(result.status, 0);
  for (const command of commands) assert.ok(result.stderr.includes(command));
  assert.deepEqual(readdirSync(dir), ['.git']);
  assert.equal(read(dir, '.git/config'), before);
});

it('an adapter without starter models needs manual setup', t => {
  const dir = scratch(t);
  const result = runInstaller(dir, { harnesses: ['pi'] });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /pi.*no starter models/);
  assert.deepEqual(readdirSync(dir), ['.git']);
});

function check(dir) {
  execFileSync(process.execPath, ['scripts/check-staffing.mjs'], { cwd: dir, stdio: 'pipe' });
  return JSON.parse(read(dir));
}

for (const harnesses of [...commands.slice(0, 4).map(c => [c]), ['pi', 'codex'], ['agy', 'claude'], commands]) {
  it(`installs a landable crew with ${harnesses.join(', ')}`, t => {
    const dir = scratch(t);
    const result = runInstaller(dir, { harnesses });
    assert.equal(result.status, 0, result.stderr);
    const { roles } = check(dir);
    for (const row of Object.values(roles).flat()) {
      assert.ok(harnesses.includes(row.harness.replace('-code', '').replace('-build', '')));
      assert.equal(row.rung, 'standard');
      for (const key of ['lane', 'warn', 'machine']) assert.ok(!(key in row));
    }
    const [builder] = roles.shipwright;
    const [reviewer] = roles.swordsman;
    assert.notEqual(builder.model, reviewer.model);
    if (harnesses.includes('claude') && harnesses.includes('agy')) {
      assert.notEqual(builder.provider, reviewer.provider);
    }
    const coordinator = builder.harness;
    assert.equal(roles.navigator[0].harness, coordinator);
    assert.equal(roles.helmsman[0].harness, coordinator);
    assert.doesNotMatch(result.stdout, /Cannot start yet:[^.]*\b(navigator|helmsman)\b/i);
    if (coordinator === 'codex') {
      const script = 'docs/agents/adapters/codex/coordinate.mjs';
      assert.ok(result.stdout.split('\n').some(line => line.includes('`node ' + script + '`')), result.stdout);
      assert.ok(existsSync(join(dir, script)));
    }
    if (!harnesses.includes('claude')) {
      assert.ok(!existsSync(join(dir, '.claude/settings.json')));
    }
    const decision = decideReview({ ticket: '01', builders: [builder],
      readable: [{ ...reviewer, verdict: 'PASS', codeChangedSince: false }] }, 'ticket-01');
    assert.equal(decision.refusal, undefined);
    assert.equal(detectStage(dir).suggestion, 'new');
    assert.ok(read(dir, manifest).split('\n').includes(`generated ${file}`));
  });
}

it('Enter twice, explicit flags and non-interactive setup produce the same file', async t => {
  const bin = createFakeBin();
  t.after(bin.cleanup);
  const prompts = [];
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; });
  process.env.PATH = bin.binDir;
  async function run(args, question) {
    const { dir, cleanup } = createScratchRepo({ git: false });
    t.after(cleanup);
    await setupCrew({ target: dir, adaptersDir: join(REPO_ROOT, 'kit/adapters'), args,
      install: true, log: () => {}, question });
    return read(dir);
  }
  const enter = await run([], prompt => { prompts.push(prompt); return ''; });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /sonnet.*2026-/);
  assert.match(prompts[1], /opus.*2026-/);
  assert.equal(await run(['--builder', 'claude-code:sonnet', '--reviewer', 'claude-code:opus']), enter);
  assert.equal(await run([]), enter);
});

it('installs one harness with a single chosen model for both roles', t => {
  const dir = scratch(t);
  const args = ['--builder', 'codex:custom-id'];
  const harnesses = ['codex'];
  const dry = runInstaller(dir, { harnesses, args: [...args, '--dry-run'] });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /shipwright.*custom-id/);
  assert.doesNotMatch(dry.stdout, /merge .claude/);
  const real = runInstaller(dir, { harnesses, args: [...args, '--reviewer', 'custom-id'] });
  assert.match(real.stdout, /warning: .*same model.*custom-id/);
  assert.equal(check(dir).roles.swordsman[0].model, 'custom-id');
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /has not tested model custom-id/);
  const [row] = check(dir).roles.shipwright;
  assert.equal(row.model, 'custom-id');
  assert.equal(row.rung, 'standard');
});

it('later setup adds a builder and its settings while retaining other rows and the generated record', t => {
  const dir = scratch(t);
  assert.equal(runInstaller(dir, { harnesses: ['codex'] }).status, 0);
  const crew = check(dir);
  crew.roles.shipwright.push({ ...crew.roles.shipwright[0], model: 'alternate' });
  crew.roles.doctor[0].note = 'custom';
  writeFileSync(join(dir, file), JSON.stringify(crew));
  writeFileSync(join(dir, manifest), read(dir, manifest).replace('generated ', 'oldhash '));
  const bin = createFakeBin(undefined, { harnesses: ['claude', 'codex'] });
  t.after(bin.cleanup);
  const result = spawnSync(process.execPath, ['scripts/setup-crew.mjs', '--builder', 'claude-code:sonnet'],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: bin.binDir } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /shipwright.*sonnet/);
  assert.ok(existsSync(join(dir, '.claude/settings.json')));
  const next = check(dir);
  assert.equal(next.roles.shipwright[0].model, 'sonnet');
  assert.deepEqual(next.roles.shipwright[1], crew.roles.shipwright[1]);
  assert.deepEqual(next.roles.doctor, crew.roles.doctor);
  assert.deepEqual(next.calls, crew.calls);
  writeFileSync(join(dir, '.herdr-nakama/version'), 'old');
  assert.equal(runInstaller(dir).status, 0);
  assert.deepEqual(read(dir, manifest).split('\n').filter(l => l.endsWith(file)), [`generated ${file}`]);
});

function crewFixture(t, harnesses) {
  const bin = createFakeBin(undefined, { harnesses });
  const repo = createScratchRepo({ git: false });
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; });
  t.after(bin.cleanup);
  t.after(repo.cleanup);
  process.env.PATH = bin.binDir;
  const messages = [];
  const run = (args, options = {}) => setupCrew({
    target: repo.dir, adaptersDir: join(REPO_ROOT, 'kit/adapters'), args,
    install: true, log: line => messages.push(line), ...options,
  });
  return { dir: repo.dir, run, messages };
}

it('multi-provider custom ids require an explicit allowed maker for flags and answers', async t => {
  const { run, dir, messages } = crewFixture(t, ['agy']);
  for (const choice of ['agy:claude-opus-4-6', 'claude-opus-4-6', 'agy:custom@unknown', 'agy:custom@']) {
    await assert.rejects(run(['--builder', choice]), /harness:model@provider.*anthropic/);
  }
  const crew = await run(['--builder', 'agy:claude-opus-4-6@anthropic', '--reviewer', 'agy:other@anthropic']);
  assert.equal(crew.roles.shipwright[0].model, 'claude-opus-4-6');
  assert.equal(crew.roles.shipwright[0].provider, 'anthropic');
  assert.equal(crew.roles.swordsman[0].provider, 'anthropic');
  assert.deepEqual(crew.roles.swordsman[0].reviews, ['anthropic']);
  assert.match(messages.join('\n'), /reviews its own provider \(anthropic\)/);
  assert.deepEqual(await run([], { install: false, question: () => '' }), crew);
});

it('prints crew warnings for single-provider installs and dry runs', async t => {
  const { run, messages, dir } = crewFixture(t, ['claude']);
  for (const args of [['--dry-run'], []]) {
    messages.length = 0;
    await run(args);
    assert.match(messages.join('\n'), /warning: .*reviews its own provider/);
    assert.match(messages.join('\n'), /warning: .*share one quota pool/);
    if (args.length) assert.deepEqual(readdirSync(dir), []);
  }
});

it('a listed harness without starters explains how to staff it manually', async t => {
  const { run, dir } = crewFixture(t, ['pi', 'codex']);
  for (const choice of ['pi', 'pi:custom']) {
    await assert.rejects(run(['--reviewer', choice]), /pi has no starter models.*hand-written row/);
  }
  assert.deepEqual(readdirSync(dir), []);
});

it('defaults both roles to the sole starter model without prompting', async t => {
  const { run, messages, dir } = crewFixture(t, ['claude']);
  const kit = join(dir, 'kit');
  const adaptersDir = join(kit, 'adapters');
  mkdirSync(join(adaptersDir, 'claude-code'), { recursive: true });
  mkdirSync(join(kit, 'docs/agents'), { recursive: true });
  writeFileSync(join(kit, file), read(join(REPO_ROOT, 'kit')));
  const adapter = JSON.parse(read(join(REPO_ROOT, 'kit'), 'adapters/claude-code/adapter.json'));
  adapter.starter.reviewer = adapter.starter.builder;
  writeFileSync(join(adaptersDir, 'claude-code/adapter.json'), JSON.stringify(adapter));
  const crew = await run([], { adaptersDir });
  assert.equal(crew.roles.shipwright[0].model, adapter.starter.builder);
  assert.equal(crew.roles.swordsman[0].model, adapter.starter.builder);
  assert.ok(messages.some(line => /warning: .*same model/.test(line)));
});

it('keeps one chosen model and prints pairing advice once', async t => {
  const { run, messages } = crewFixture(t, ['claude']);
  const crew = await run(['--builder', 'sonnet', '--reviewer', 'sonnet']);
  assert.equal(crew.roles.swordsman[0].model, 'sonnet');
  assert.equal(messages.filter(line => /same model.*sonnet.*another provider/.test(line)).length, 1);
});

it('warns on an unknown maker without stripping a possible model pin', async t => {
  const { run, messages } = crewFixture(t, ['claude']);
  const crew = await run(['--builder', 'claude-code:sonnet@anthropik']);
  assert.ok(messages.some(line => /^warning: .*unknown.*@anthropik.*anthropic/i.test(line)));
  assert.equal(crew.roles.shipwright[0].model, 'sonnet@anthropik');
});

it('single-provider choices keep a pinned model id with or without a maker suffix', async t => {
  const { run, dir, messages } = crewFixture(t, ['claude']);
  const pin = 'claude-haiku-4-5@20251001';
  for (const suffix of ['', '@anthropic']) {
    messages.length = 0;
    await run(['--builder', `claude-code:${pin}${suffix}`], { install: false });
    const [row] = JSON.parse(read(dir)).roles.shipwright;
    assert.equal(row.model, pin);
    assert.equal(row.provider, 'anthropic');
    assert.equal(row.rung, 'standard');
    if (!suffix) assert.ok(messages.includes(`The kit has not tested model ${pin}.`));
  }
});

it('multi-provider choices keep a pinned model id and require a valid final maker', async t => {
  const { run, dir } = crewFixture(t, ['agy']);
  const pin = 'claude-haiku-4-5@20251001';
  for (const suffix of ['', '@anthropik']) {
    await assert.rejects(run(['--reviewer', `agy:${pin}${suffix}`]), /harness:model@provider/);
  }
  assert.deepEqual(readdirSync(dir), []);
  await run(['--reviewer', `agy:${pin}@anthropic`]);
  const [row] = JSON.parse(read(dir)).roles.swordsman;
  assert.equal(row.model, pin);
  assert.equal(row.provider, 'anthropic');
});

it('shows a provider-only change before writing the new default', async t => {
  const { run, dir } = crewFixture(t, ['agy']);
  await run(['--builder', 'agy:x@google']);
  const before = read(dir);
  const messages = [];
  await run(['--builder', 'agy:x@anthropic'], { install: false, log(line) {
    if (read(dir) === before) messages.push(line);
  } });
  assert.match(messages.join('\n'), /shipwright → agy:x@google → agy:x@anthropic/);
  assert.equal(JSON.parse(read(dir)).roles.shipwright[0].provider, 'anthropic');
});

it('names a hidden harness, staffs the crew without it, and explains when it is the only one or was asked for', async t => {
  const { run, messages } = crewFixture(t, ['codex']);
  symlinkSync('unseen-target', join(process.env.PATH, 'claude'));
  const crew = await run([]);
  assert.ok(messages.some(line => /claude-code.*hidden.*cannot be read from this session.*outside the sandbox/.test(line)), messages.join('\n'));
  assert.ok(Object.values(crew.roles).flat().every(row => row.harness === 'codex'));
  await assert.rejects(run(['--builder', 'claude-code:sonnet'], { install: false }), /claude-code.*hidden/);
});

it('says the only harness is hidden, and ignores a file that cannot be executed', t => {
  const dir = scratch(t);
  const bin = createFakeBin(undefined, { harnesses: [] });
  t.after(bin.cleanup);
  symlinkSync('unseen-target', join(bin.binDir, 'claude'));
  writeFileSync(join(bin.binDir, 'codex'), '', { mode: 0o644 });
  const result = runInstaller(dir, { args: ['--skip-skills'], env: { PATH: bin.binDir } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /claude-code.*hidden/);
  assert.doesNotMatch(result.stderr, /codex.*hidden/);
  assert.doesNotMatch(result.stderr, /No supported harness on PATH|Install one of/);
  assert.deepEqual(readdirSync(dir), ['.git']);
});

it('an upgrade keeps starting the staffed navigator while its harness is hidden', async t => {
  const { run, messages } = crewFixture(t, ['claude', 'codex']);
  await run(['--builder', 'claude-code:sonnet', '--reviewer', 'claude-code:opus']);
  rmSync(join(process.env.PATH, 'claude'));
  symlinkSync('unseen-target', join(process.env.PATH, 'claude'));
  messages.length = 0;
  await run([]);
  assert.ok(messages.some(line => line.startsWith('start ') && line.includes('`claude --model sonnet`')), messages.join('\n'));
  assert.ok(messages.some(line => /claude-code.*hidden.*outside the sandbox/.test(line)), messages.join('\n'));
  assert.ok(!messages.some(line => /is missing|not on PATH/.test(line)), messages.join('\n'));
});

// The start command of each harness, as a person types it (v1 183).
const STARTS = {
  agy: 'agy --model M', 'claude-code': 'claude --model M', codex: 'node docs/agents/adapters/codex/coordinate.mjs',
  'grok-build': 'grok --model M', pi: 'pi --provider B --model M',
};
const adapterOf = name => JSON.parse(read(REPO_ROOT, `kit/adapters/${name}/adapter.json`));

it('has a start command for every adapter', () => {
  assert.deepEqual(Object.keys(STARTS).sort(), readdirSync(join(REPO_ROOT, 'kit/adapters')).sort());
});

for (const [harness, command] of Object.entries(STARTS)) {
  it(`the ending and --start-command name the staffed navigator's command for ${harness}`, t => {
    const adapter = adapterOf(harness);
    const program = adapter.start.command;
    const dir = scratch(t);
    const harnesses = [...new Set(['claude', program])];
    assert.equal(runInstaller(dir, { harnesses }).status, 0);
    const crew = JSON.parse(read(dir));
    const provider = adapter.providers[0];
    crew.roles.navigator = [{ harness, model: 'M', provider, ...(harness === 'pi' ? { backend: 'B' } : {}), rung: 'standard', when: 'default' }];
    writeFileSync(join(dir, file), JSON.stringify(crew));
    const again = runInstaller(dir, { harnesses });
    assert.equal(again.status, 0, again.stderr);
    const lines = again.stdout.trimEnd().split('\n');
    const line = lines[lines.indexOf('Done. The kit is installed.') + 1];
    assert.ok(line.includes('every navigator session with `' + command + '`, not a plain ' + program), line);
    assert.equal(/lacks the rules that let dispatch and land run/.test(line), harness === 'codex', line);
    assert.doesNotMatch(line, /is missing|not on PATH/);
    const printed = spawnSync(process.execPath, ['scripts/setup-crew.mjs', '--start-command'], { cwd: dir, encoding: 'utf8' });
    assert.equal(printed.status, 0, printed.stderr);
    assert.equal(printed.stdout, command + '\n');
  });
}

for (const harness of ['claude-code', 'codex']) {
  it(`a reinstall names the staffed ${harness} navigator and its program when that is off PATH`, t => {
    const program = adapterOf(harness).start.command;
    const other = program === 'claude' ? 'codex' : 'claude';
    const command = STARTS[harness];
    const dir = scratch(t);
    assert.equal(runInstaller(dir, { harnesses: ['claude', 'codex'] }).status, 0);
    const crew = JSON.parse(read(dir));
    crew.roles.navigator = [{ harness, model: 'M', provider: adapterOf(harness).providers[0], rung: 'standard', when: 'default' }];
    writeFileSync(join(dir, file), JSON.stringify(crew));
    const startLine = harnesses => {
      const again = runInstaller(dir, { harnesses });
      assert.equal(again.status, 0, again.stderr);
      const lines = again.stdout.trimEnd().split('\n');
      return lines[lines.indexOf('Done. The kit is installed.') + 1];
    };
    const present = startLine([program]);
    const missing = startLine([other]);
    assert.equal(missing, `${present} (${program} is missing: it is not on PATH)`);
    assert.ok(present.includes('every navigator session with `' + command + '`'), present);
    const printed = spawnSync(process.execPath, ['scripts/setup-crew.mjs', '--start-command'], { cwd: dir, encoding: 'utf8' });
    assert.equal(printed.status, 0, printed.stderr);
    assert.equal(printed.stdout, command + '\n');
  });
}

it('a start command quotes a model the shell would read, and needs no model', () => {
  const claude = adapterOf('claude-code');
  assert.equal(startCommand(claude, { model: 'opus[1m]' }), "claude --model 'opus[1m]'");
  assert.equal(startCommand(claude, { model: "a'b" }), "claude --model 'a'\\''b'");
  assert.equal(startCommand(claude, {}), 'claude');
  assert.equal(startCommand(claude), 'claude');
  assert.equal(startCommand(adapterOf('pi'), { model: 'M' }), 'pi');
});

it('--start-command says so when no navigator is staffed, and changes nothing', t => {
  const dir = scratch(t);
  assert.equal(runInstaller(dir).status, 0);
  const crew = JSON.parse(read(dir));
  delete crew.roles.navigator;
  writeFileSync(join(dir, file), JSON.stringify(crew));
  const before = read(dir);
  const run = spawnSync(process.execPath, ['scripts/setup-crew.mjs', '--start-command'], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no navigator/i);
  assert.equal(read(dir), before);
});

for (const flag of ['--help', '-h']) {
  it(`setup-crew ${flag} prints the options, exits 0 and writes nothing`, t => {
    const installed = scratch(t);
    assert.equal(runInstaller(installed).status, 0);
    const source = scratch(t);
    const snapshot = dir => readdirSync(dir, { recursive: true }).sort()
      .map(path => [path, statSync(join(dir, path)).isFile() ? readFileSync(join(dir, path), 'base64') : null]);
    for (const [dir, script] of [[installed, 'scripts/setup-crew.mjs'], [source, join(REPO_ROOT, 'kit/scripts/setup-crew.mjs')]]) {
      const before = snapshot(dir);
      const result = spawnSync(process.execPath, [script, flag], { cwd: dir, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      for (const option of ['--builder', '--reviewer', '--dry-run', '--start-command']) assert.ok(result.stdout.includes(option), option);
      assert.equal(result.stderr, '');
      assert.deepEqual(snapshot(dir), before);
    }
  });
}

function answering(...answers) {
  const prompts = [];
  const question = prompt => {
    prompts.push(prompt);
    assert.ok(answers.length, `unexpected question:\n${prompt}`);
    return answers.shift();
  };
  return { prompts, question };
}

function fake(name, script) {
  writeFileSync(join(process.env.PATH, name), `#!/bin/sh\n${script}\n`);
}

const codexModels = JSON.stringify({ models: [
  { slug: 'gpt-new', visibility: 'list' }, { slug: 'gpt-secret', visibility: 'hide' },
  { slug: 'gpt-6.3-astra', visibility: 'list' }, { slug: 'gpt-6.2-sol', visibility: 'list' },
] });

it('asks an unclear answer again and keeps the earlier answers', async t => {
  const { run, messages } = crewFixture(t, ['claude']);
  const { prompts, question } = answering('claude-code:opus', 'wym choose?', 'what', '99', 'claude-code:a b', 'sonnet');
  const crew = await run([], { question });
  assert.equal(crew.roles.shipwright[0].model, 'opus');
  assert.equal(crew.roles.swordsman[0].model, 'sonnet');
  assert.equal(prompts.length, 6);
  assert.equal(new Set(prompts.slice(1)).size, 1);
  assert.ok(messages.some(line => line.includes('wym choose?')));
});

it('a multi-provider name with no maker is asked again', async t => {
  const { run } = crewFixture(t, ['agy']);
  const { prompts, question } = answering('agy:custom', 'agy:custom@anthropic', '');
  const crew = await run([], { question });
  assert.equal(crew.roles.shipwright[0].model, 'custom');
  assert.equal(prompts.length, 3);
});

function setTerm(t, value) {
  const original = process.env.TERM;
  t.after(() => {
    if (original === undefined) delete process.env.TERM;
    else process.env.TERM = original;
  });
  process.env.TERM = value;
}

function terminal(replies) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode(raw) { this.raw = raw; } });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 100, rows: 40 });
  const seen = { text: '' };
  output.on('data', chunk => {
    seen.text += chunk;
    const [wanted, keys] = replies[0] ?? [];
    if (wanted && seen.text.includes(wanted)) {
      replies.shift();
      seen.text += '<reply>';
      setImmediate(() => input.write(keys));
    }
  });
  return { input, output, seen, replies };
}

const down = '\x1b[B';
const up = '\x1b[A';

it('the reviewer question says that sign-in is not checked (378)', async t => {
  const { run } = crewFixture(t, ['claude', 'codex']);
  const prompts = [];
  await run([], { question: prompt => { prompts.push(prompt); return ''; } });
  const reviewer = prompts[1];
  assert.match(reviewer.split('\n')[0], /^reviewer .*Sign-in not checked\.$/);
  assert.match(reviewer, /> \d+\. codex:/);
});

it('shows each role job and a marked suggestion, and arrow keys and Enter pick', { timeout: 10_000 }, async t => {
  setTerm(t, 'xterm-256color');
  const { run } = crewFixture(t, ['claude']);
  const tty = terminal([['builds', down + down + up + '\r'], ['reviews', down + '\r']]);
  const crew = await run([], { input: tty.input, output: tty.output });
  assert.deepEqual(tty.replies, []);
  assert.match(tty.seen.text, /builder.*builds/);
  assert.match(tty.seen.text, /reviewer.*reviews/);
  assert.match(tty.seen.text, /> 1\. claude-code:sonnet.*suggested/);
  assert.match(tty.seen.text, /Type a name/);
  assert.equal(crew.roles.shipwright[0].model, 'opus');
  assert.equal(crew.roles.swordsman[0].model, 'opus');
  assert.equal(tty.input.raw, false);
});

it('the last entry takes a typed name, and an unclear one gets the question again', { timeout: 10_000 }, async t => {
  setTerm(t, 'xterm-256color');
  const { run } = crewFixture(t, ['claude']);
  const tty = terminal([['builds', up + '\r'], ['Name (', 'wym choose?\r'],
    ['Not understood', up + '\r'], ['Name (', 'claude-code:mine\r'], ['reviews', '\r']]);
  const crew = await run([], { input: tty.input, output: tty.output });
  assert.deepEqual(tty.replies, []);
  assert.equal(crew.roles.shipwright[0].model, 'mine');
});

it('Ctrl-C at the list writes nothing and leaves the terminal as it was', { timeout: 10_000 }, async t => {
  setTerm(t, 'xterm-256color');
  const { run, dir } = crewFixture(t, ['claude']);
  const tty = terminal([['builds', '\x03']]);
  await assert.rejects(run([], { input: tty.input, output: tty.output }), /cancelled/i);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(tty.input.raw, false);
});

it('guard: a dumb terminal accepts typed numbers even when raw mode is available', { timeout: 10_000 }, async t => {
  setTerm(t, 'dumb');
  const { run } = crewFixture(t, ['claude']);
  const tty = terminal([['builds', '2\r'], ['reviews', '1\r']]);
  const crew = await run([], { input: tty.input, output: tty.output });
  assert.deepEqual(tty.replies, []);
  assert.equal(crew.roles.shipwright[0].model, 'opus');
  assert.equal(crew.roles.swordsman[0].model, 'sonnet');
});

it('without arrow keys the same list works by number', { timeout: 10_000 }, async t => {
  const { run } = crewFixture(t, ['claude']);
  const tty = terminal([['builds', '2\r'], ['reviews', '1\r']]);
  delete tty.input.setRawMode;
  const crew = await run([], { input: tty.input, output: tty.output });
  assert.deepEqual(tty.replies, []);
  assert.match(tty.seen.text, /2\. claude-code:opus/);
  assert.equal(crew.roles.shipwright[0].model, 'opus');
  assert.equal(crew.roles.swordsman[0].model, 'sonnet');
});

it('fills the list from the harnesses that can list their models', async t => {
  const { run } = crewFixture(t, ['claude', 'codex', 'agy', 'grok', 'pi']);
  fake('codex', `[ "$*" = "debug models" ] && echo '${codexModels}'`);
  fake('agy', `[ "$*" = models ] && printf 'Fetching available models...\\ngemini-new\\tGemini\\nclaude-new\\tClaude\\n'`);
  fake('grok', `[ "$*" = models ] && printf 'Available models:\\n  * grok-new (default)\\n  - grok-4.7\\n'`);
  fake('pi', `[ "$*" = --list-models ] && printf 'provider  model  context\\nollama  local-new  65K\\nopenai  cloud-new  65K\\n'`);
  const { prompts, question } = answering('pi:local-new', '');
  const crew = await run([], { question });
  for (const name of ['codex:gpt-new', 'agy:gemini-new', 'agy:claude-new', 'grok-build:grok-new', 'pi:local-new']) {
    assert.ok(prompts[0].includes(name), name);
  }
  assert.doesNotMatch(prompts[0], /gpt-secret|cloud-new/);
  const [row] = crew.roles.shipwright;
  assert.deepEqual([row.harness, row.model, row.provider, row.backend], ['pi', 'local-new', 'local', 'ollama']);
});

for (const [how, script] of [['fails', 'exit 1'], ['is slow', '/bin/sleep 5']]) {
  it(`a listing that ${how} falls back to the starter list and says so`, { timeout: 4_000 }, async t => {
    const { run, messages } = crewFixture(t, ['codex']);
    fake('codex', script);
    const { prompts, question } = answering('', '');
    await run([], { question, listTimeout: 200 });
    assert.match(prompts[0], /codex:gpt-6\.3-astra/);
    assert.ok(messages.some(line => /Codex.*could not list.*starter list/.test(line)), messages.join('\n'));
  });
}

for (const [reason, script] of [
  ['failed', 'exit 1'],
  ['timed out', 'exec /bin/sleep 5'],
  ['no models listed', `echo '{"models":[]}'`],
]) {
  for (const args of [[], ['--dry-run']]) {
    it(`481: ${args[0] ?? 'empty input'} explains the starter fallback (${reason})`, { timeout: 4000 }, async t => {
      const { run, messages } = crewFixture(t, ['codex']);
      fake('codex', script);
      const crew = await run(args, { input: new PassThrough().end(), listTimeout: 200 });
      for (const role of ['navigator', 'shipwright']) assert.equal(crew.roles[role][0].model, 'gpt-6.3-astra');
      assert.ok(messages.some(line => line.includes(`Codex: could not list its models (${reason})`)
        && line.includes('starter list')), messages.join('\n'));
    });
  }
}

it('481: either staffing flag skips discovery and reinstall keeps the saved rows', async t => {
  const { run, dir } = crewFixture(t, ['codex']);
  const marker = join(dir, 'listed');
  fake('codex', `echo x > '${marker}'`);
  const builder = ['--builder', 'codex:custom'];
  const reviewer = ['--reviewer', 'codex:other'];
  const input = new PassThrough();
  const preview = await run([...builder, '--dry-run'], { input });
  assert.equal(preview.roles.shipwright[0].model, 'custom');
  const crew = await run([...builder, ...reviewer], { input });
  assert.equal(crew.roles.swordsman[0].model, 'other');
  const saved = read(dir);
  await run([], { input: new PassThrough().end() });
  assert.equal(read(dir), saved);
  assert.ok(!existsSync(marker));
});

for (const [harnesses, expected] of [
  [['agy', 'claude', 'codex', 'grok'], 'claude-code'],
  [['agy', 'codex', 'grok'], 'codex'],
  [['agy', 'grok'], 'agy'],
]) {
  it(`suggests ${expected} to build with ${harnesses.join(', ')}`, async t => {
    const { run } = crewFixture(t, harnesses);
    const { prompts, question } = answering('', '');
    const crew = await run([], { question });
    assert.match(prompts[0], new RegExp(`> 1\\. ${expected}:.*suggested`));
    assert.equal(crew.roles.shipwright[0].harness, expected);
  });
}

it('marks Antigravity, Grok and pi as lightly tested in the installer and the README', async t => {
  const { run, messages } = crewFixture(t, ['agy', 'claude', 'codex', 'grok', 'pi']);
  const { prompts, question } = answering('', '');
  await run([], { question });
  const shown = [...messages, ...prompts].join('\n').split('\n');
  for (const harness of ['agy', 'grok-build', 'pi']) {
    assert.ok(shown.some(line => line.includes(harness) && line.includes('lightly tested')), harness);
  }
  assert.ok(!shown.some(line => /(claude-code|codex)\b.*lightly tested/.test(line)));
  assert.match(read(REPO_ROOT, 'README.md'), /Antigravity.*Grok Build.*pi.*lightly tested/);
});

it('a run with flags and no terminal keeps the old defaults and lists no models', async t => {
  const { run, dir, messages } = crewFixture(t, ['agy', 'claude', 'codex']);
  const marker = join(dir, 'listed');
  for (const name of ['agy', 'codex']) fake(name, `echo x > '${marker}'`);
  const crew = await run(['--reviewer', 'codex'], { input: new PassThrough() });
  assert.equal(crew.roles.shipwright[0].harness, 'agy');
  assert.equal(crew.roles.swordsman[0].harness, 'codex');
  assert.ok(messages.some(line => line.includes('agy [lightly tested]')));
  assert.ok(!existsSync(marker));
});

const twoBackends = `[ "$*" = --list-models ] && printf 'provider  model\\nollama  same\\nlmstudio  same\\n'`;
const numberOf = (prompt, text) => prompt.split('\n').find(line => line.includes(text)).match(/(\d+)\./)[1];

function sharedModels(t, order) {
  const { dir, run, messages } = crewFixture(t, order.map(name => adapterOf(name).start.command));
  fake('codex', `echo '{"models":[{"slug":"gpt-shared","visibility":"list"}]}'`);
  fake('agy', `printf 'gpt-shared\\tShared\\n'`);
  const adaptersDir = join(dir, 'kit/adapters');
  mkdirSync(join(dir, 'kit/docs/agents'), { recursive: true });
  writeFileSync(join(dir, 'kit', file), read(join(REPO_ROOT, 'kit')));
  order.forEach((name, i) => {
    mkdirSync(join(adaptersDir, name), { recursive: true });
    writeFileSync(join(adaptersDir, name, 'adapter.json'), JSON.stringify({ ...adapterOf(name), suggestOrder: i + 1 }));
  });
  return {
    run: (options, args = []) => run(args, { adaptersDir, output: new PassThrough(), ...options }),
    messages, dir,
    saved: () => {
      const { roles } = JSON.parse(read(dir));
      return ['shipwright', 'navigator', 'swordsman'].map(role => {
        const { harness, model, provider } = roles[role][0];
        return [harness, model, provider];
      });
    },
  };
}

// Setup writes many chunks and never ends its output.
function capture() {
  const output = new PassThrough();
  const chunks = [];
  output.on('data', chunk => chunks.push(chunk));
  return { output, text: () => Buffer.concat(chunks).toString() };
}

it('485: transcript capture keeps early and late writes without an end', () => {
  const { output, text } = capture();
  output.write('first\n');
  output.write('second\n');
  assert.equal(text(), 'first\nsecond\n');
});

for (const order of [['codex', 'agy', 'pi'], ['pi', 'agy', 'codex']]) {
  const codex = ['codex', 'gpt-shared', 'openai'];
  const agy = ['agy', 'gemini-only', 'google'];
  const pi = ['pi', 'codex:gpt-shared', 'local'];
  const choice = 'codex:gpt-shared';
  const other = 'agy:gemini-only';
  for (const [scenario, answers, expected] of [
    ['direct builder', [choice, other], [codex, codex, agy]],
    ['retried builder', ['gpt-shared', choice, other], [codex, codex, agy]],
    ['direct reviewer', [other, choice], [agy, agy, codex]],
    ['retried reviewer', [other, 'gpt-shared', choice], [agy, agy, codex]],
    ['provider suffix', [choice + '@openai', other], [codex, codex, agy]],
    ['qualified pi model', ['pi:' + choice, other], [pi, pi, agy]],
  ]) {
    it(`485: label collision with a raw ID, ${scenario} (${order[0]} first)`, async t => {
      const { run, saved } = sharedModels(t, order);
      fake('agy', `printf 'gpt-shared\\tShared\\ngemini-only\\tGemini\\n'`);
      fake('pi', `printf 'ollama  codex:gpt-shared\\nollama  codex:gpt-shared@openai\\n'`);
      const { output, text } = capture();
      await run({ input: new PassThrough().end(answers.join('\n') + '\n'), output });
      assert.deepEqual(saved(), expected);
      const transcript = text();
      assert.ok(transcript.includes('pi:codex:gpt-shared'));
      assert.equal(numberOf(transcript, '. ' + order[0] + ':'), '1');
      assert.equal(transcript.match(/^Number, or harness:model/gm).length, answers.length);
      assert.match(transcript, /^Harnesses on PATH and starter models:\n/);
      // Each prompt is a whole numbered menu. Exact rows rule out an echoed answer or the longer ID.
      const menus = transcript.match(/^(?:builder|reviewer) \(.*\n(?:[> ] \d+\. .*\n)+Number, or harness:model \[\d+\]:/gm);
      assert.equal(menus.length, answers.length);
      assert.deepEqual([...new Set(menus.map(menu => menu.split(' ')[0]))], ['builder', 'reviewer']);
      for (const menu of menus) {
        const rows = ['', '@openai'].map(suffix =>
          [...menu.matchAll(new RegExp(`^[> ] (\\d+)\\. pi:codex:gpt-shared${suffix}(?=  \\(|$)`, 'gm'))].map(row => row[1]));
        assert.deepEqual(rows.map(found => found.length), [1, 1]);
        assert.notEqual(rows[0][0], rows[1][0]);
      }
    });
  }
}

// Pi offers raw IDs spelled exactly like the choices a person types for other harnesses.
function rawIds(t, order, ...ids) {
  const fixture = sharedModels(t, order);
  fake('agy', `printf 'gpt-shared\\tShared\\ngemini-only\\tGemini\\n'`);
  fake('pi', `printf '${ids.map(id => `ollama  ${id}\\n`).join('')}'`);
  return fixture;
}

for (const order of [['codex', 'agy', 'pi'], ['pi', 'agy', 'codex']]) {
  const other = 'agy:gemini-only';
  const agy = ['agy', 'gemini-only', 'google'];
  for (const job of ['builder', 'reviewer']) {
    const both = choice => (job === 'builder' ? [choice, other] : [other, choice]);
    const saves = row => (job === 'builder' ? [row, row, agy] : [agy, agy, row]);

    for (const choice of ['codex:gpt-custom', 'codex:gpt-custom@openai']) {
      it(`485: off-list ${choice} for the ${job} is not a raw ID (${order[0]} first)`, async t => {
        const { run, saved } = rawIds(t, order, choice);
        const { prompts, question } = answering(...both(choice));
        await run({ question });
        assert.equal(prompts.length, 2);
        assert.deepEqual(saved(), saves(['codex', 'gpt-custom', 'openai']));
      });
    }

    it(`485: the current ${job} keeps its own maker spelling (${order[0]} first)`, async t => {
      const choice = 'agy:gpt-shared@anthropic';
      const { run, saved } = rawIds(t, order, choice);
      const seed = both(choice).map((value, i) => (value === other ? value + '@google' : value));
      await run({}, ['--builder', seed[0], '--reviewer', seed[1]]);
      const current = saves(['agy', 'gpt-shared', 'anthropic']);
      assert.deepEqual(saved(), current);
      const { prompts, question } = answering(...(job === 'builder' ? [choice, ''] : ['', choice]));
      await run({ install: false, question });
      assert.equal(prompts.length, 2);
      assert.deepEqual(saved(), current);
    });

    // Opens "Type a name" at this job's question, then gives the answers in turn.
    const typeName = (...names) => {
      const prompts = [];
      const replies = job === 'builder' ? [null, ...names, other] : [other, null, ...names];
      const question = prompt => {
        prompts.push(prompt);
        assert.ok(replies.length, `unexpected question:\n${prompt}`);
        return replies.shift() ?? numberOf(prompt, 'Type a name');
      };
      return { prompts, question, replies };
    };

    it(`485: a typed ${job} name picks the named harness (${order[0]} first)`, async t => {
      const { run, saved } = rawIds(t, order, 'codex:gpt-custom');
      const { question, replies } = typeName('codex:gpt-custom');
      await run({ question });
      assert.deepEqual(replies, []);
      assert.deepEqual(saved(), saves(['codex', 'gpt-custom', 'openai']));
    });

    it(`485: a typed ${job} name with no maker is asked again (${order[0]} first)`, async t => {
      const { run, saved, messages } = rawIds(t, order, 'agy:custom');
      const { question, replies } = typeName('agy:custom', 'agy:custom@anthropic');
      await run({ question });
      assert.deepEqual(replies, []);
      assert.ok(messages.some(line => /agy:custom\. Use harness:model@provider/.test(line)));
      assert.deepEqual(saved(), saves(['agy', 'custom', 'anthropic']));
    });

    it(`485: a typed ${job} pi name is asked for its backend (${order[0]} first)`, async t => {
      const { run, saved, dir } = rawIds(t, order, 'pi:mine');
      const { prompts, question, replies } = typeName('pi:mine', 'lmstudio');
      await run({ question });
      assert.deepEqual(replies, []);
      assert.ok(prompts.some(prompt => /^Backend \(/.test(prompt)));
      assert.deepEqual(saved(), saves(['pi', 'mine', 'local']));
      const role = job === 'builder' ? 'shipwright' : 'swordsman';
      assert.equal(JSON.parse(read(dir)).roles[role][0].backend, 'lmstudio');
    });
  }
}

// The two unlisted answers the sniper saw save Pi: one harness with no model list, one whose list lacks it.
for (const [choice, row] of [
  ['claude-code:haiku', ['claude-code', 'haiku', 'anthropic']],
  ['codex:gpt-new', ['codex', 'gpt-new', 'openai']],
]) {
  for (const job of ['builder', 'reviewer']) {
    it(`485: unlisted ${choice} for the ${job} is not a raw ID`, async t => {
      const { run, saved } = rawIds(t, ['claude-code', 'codex', 'agy', 'pi'], choice);
      const other = ['agy', 'gemini-only', 'google'];
      const { prompts, question } = answering(...(job === 'builder' ? [choice, 'agy:gemini-only'] : ['agy:gemini-only', choice]));
      await run({ question });
      assert.equal(prompts.length, 2);
      assert.deepEqual(saved(), job === 'builder' ? [row, row, other] : [other, other, row]);
    });
  }
}

for (const [state, leave] of [
  ['hidden', bin => symlinkSync(join(bin, 'gone'), join(bin, 'codex'))],
  ['uninstalled', () => {}],
]) {
  for (const job of ['builder', 'reviewer']) {
    for (const choice of ['codex:gpt-custom', 'codex:gpt-custom@openai']) {
      it(`485: ${choice} for the ${job} never picks a raw ID while codex is ${state}`, async t => {
        const { run, dir } = rawIds(t, ['codex', 'agy', 'pi'], choice);
        rmSync(join(process.env.PATH, 'codex'));
        leave(process.env.PATH);
        const answers = job === 'builder' ? [choice] : ['agy:gemini-only', choice];
        await assert.rejects(run({ input: new PassThrough().end(answers.join('\n') + '\n') }), /Nothing was written/);
        assert.ok(!existsSync(join(dir, file)));
      });
    }
  }
}

for (const [what, harness] of [['a hidden harness', 'codex'], ['a harness with no adapter', 'mine']]) {
  it(`485: a current row on ${what} can still be typed by name`, async t => {
    const { run, saved, dir } = rawIds(t, ['codex', 'agy', 'pi'], `${harness}:kept`, `${harness}:kept@openai`);
    await run({}, ['--builder', 'agy:gemini-only@google', '--reviewer', 'agy:gpt-shared@openai']);
    const crew = JSON.parse(read(dir));
    for (const role of ['shipwright', 'navigator']) Object.assign(crew.roles[role][0], { harness, model: 'kept', provider: 'openai' });
    crew.roles.swordsman[0].reviews = ['openai'];
    writeFileSync(join(dir, file), JSON.stringify(crew));
    rmSync(join(process.env.PATH, 'codex'));
    symlinkSync(join(process.env.PATH, 'gone'), join(process.env.PATH, 'codex'));
    for (const choice of [`${harness}:kept`, `${harness}:kept@openai`]) {
      const { prompts, question } = answering(choice, '');
      await run({ install: false, question });
      assert.equal(prompts.length, 2);
      assert.deepEqual(saved()[0], [harness, 'kept', 'openai']);
    }
  });
}

it('485: an unknown prefix is still a raw ID and a bare harness still takes its starter', async t => {
  const { run, saved } = rawIds(t, ['codex', 'agy', 'pi'], 'other:mine');
  const { prompts, question } = answering('other:mine', 'codex');
  await run({ question });
  assert.equal(prompts.length, 2);
  assert.deepEqual(saved(), [['pi', 'other:mine', 'local'], ['pi', 'other:mine', 'local'], ['codex', 'gpt-6.2-sol', 'openai']]);
});

const opus = ['claude-code', 'opus', 'anthropic'];
for (const [first, second] of [['codex', 'agy'], ['agy', 'codex']]) {
  const order = ['claude-code', first, second];
  const shared = [second, 'gpt-shared', 'openai'];
  for (const job of ['builder', 'reviewer']) {
    const answers = job === 'builder' ? ['gpt-shared'] : ['opus', 'gpt-shared'];
    it(`485: EOF after ambiguous ${job} leaves staffing unwritten (${first} first)`, async t => {
      const { run, dir } = sharedModels(t, order);
      await assert.rejects(run({ input: new PassThrough().end(answers.join('\n') + '\n') }), /Nothing was written/);
      assert.ok(!existsSync(join(dir, file)));
    });

    it(`485: repeats the ${job} question until qualified (${first} first)`, async t => {
      const { run, saved, messages } = sharedModels(t, order);
      const retry = `${second}:gpt-shared`;
      const { prompts, question } = answering(...answers, retry, ...(job === 'builder' ? ['claude-code:opus'] : []));
      await run({ question });
      assert.equal(prompts.length, 3);
      const prompt = prompts[answers.length - 1];
      assert.equal(prompts[answers.length], prompt);
      assert.ok(Number(numberOf(prompt, `${first}:gpt-shared`)) < Number(numberOf(prompt, retry)));
      assert.ok(messages.some(line => /gpt-shared.*harness:model/.test(line)));
      assert.deepEqual(saved(), job === 'builder' ? [shared, shared, opus] : [opus, opus, shared]);
    });
  }

  it(`485: a number selects ${second} directly and a unique reviewer needs no qualifier`, async t => {
    const { run, saved } = sharedModels(t, order);
    let asked = 0;
    await run({ question: prompt => asked++ ? 'opus' : numberOf(prompt, `${second}:gpt-shared`) });
    assert.equal(asked, 2);
    assert.deepEqual(saved(), [shared, shared, opus]);
  });
}

for (const input of ['', '\n\n']) {
  it(`485: ${input ? 'blank answers' : 'empty input'} keep the listed shared suggestion`, async t => {
    const { run, saved } = sharedModels(t, ['codex', 'agy', 'claude-code']);
    await run({ input: new PassThrough().end(input) });
    const codex = ['codex', 'gpt-shared', 'openai'];
    assert.deepEqual(saved(), [codex, codex, opus]);
  });
}

it('485: qualified choices on different harnesses still warn about the same model', async t => {
  const { run, messages } = sharedModels(t, ['claude-code', 'codex', 'agy']);
  const { prompts, question } = answering('codex:gpt-shared', 'agy:gpt-shared');
  await run({ question });
  assert.equal(prompts.length, 2);
  assert.equal(messages.filter(line => /same model.*gpt-shared/.test(line)).length, 1);
});

it('485: a name on two pi backends still needs a number', async t => {
  const { run, messages } = crewFixture(t, ['claude', 'pi']);
  fake('pi', twoBackends);
  const prompts = [];
  const crew = await run([], { question: prompt => {
    prompts.push(prompt);
    if (prompts.length === 1) return 'pi:same';
    if (prompts.length === 2) return numberOf(prompt, 'pi:same  (lmstudio');
    assert.equal(prompts.length, 3);
    return 'opus';
  } });
  assert.equal(prompts[0], prompts[1]);
  assert.ok(messages.some(line => /more than one backend/.test(line)));
  assert.equal(crew.roles.shipwright[0].backend, 'lmstudio');
});

it('the same pi model on another backend is its own entry and replaces the old one', async t => {
  const { run } = crewFixture(t, ['claude', 'pi']);
  fake('pi', twoBackends);
  for (const backend of ['ollama', 'lmstudio', 'ollama']) {
    let asked = 0;
    const question = prompt => (asked++ ? '' : numberOf(prompt, `pi:same  (${backend}`));
    const crew = await run([], { install: false, question });
    assert.equal(crew.roles.shipwright[0].backend, backend);
  }
});

it('a typed pi model that is not listed is asked for its backend', async t => {
  const { run } = crewFixture(t, ['claude', 'pi']);
  fake('pi', twoBackends);
  const { prompts, question } = answering('pi:mine', 'wym', 'pi:mine', 'lmstudio', '');
  const crew = await run([], { question });
  assert.match(prompts[1], /Backend.*ollama.*lmstudio/);
  const [row] = crew.roles.shipwright;
  assert.deepEqual([row.model, row.provider, row.backend], ['mine', 'local', 'lmstudio']);
});

it('a listing with no usable model name falls back to the starter list', async t => {
  const { run, messages } = crewFixture(t, ['codex']);
  fake('codex', `echo '{"models":[{"visibility":"list"},{"slug":"a b","visibility":"list"}]}'`);
  const { prompts, question } = answering('', '');
  const crew = await run([], { question });
  assert.doesNotMatch(prompts[0], /undefined|a b/);
  assert.equal(crew.roles.shipwright[0].model, 'gpt-6.3-astra');
  assert.ok(messages.some(line => /could not list.*starter list/.test(line)));
});

it('a narrow terminal wraps the list and clips nothing', { timeout: 10_000 }, async t => {
  setTerm(t, 'xterm-256color');
  const { run } = crewFixture(t, ['claude']);
  const tty = terminal([['builds', '\r'], ['reviews', '\r']]);
  tty.output.columns = 27;
  await run([], { input: tty.input, output: tty.output });
  assert.deepEqual(tty.replies, []);
  const shown = tty.seen.text.replace(/\x1b\[\d*[AJ]|<reply>/g, '');
  const flat = shown.replace(/\s+/g, ' ');
  assert.match(flat, /builds each ticket on its own branch, test-first/);
  assert.match(flat, /reviews the builder's work before it lands/);
  assert.match(flat, /suggested, starter list of \d{4}-\d\d-\d\d/);
  for (const line of shown.split('\n').filter(l => /^(>| ) \d+\. /.test(l))) assert.ok(line.length <= 26, line);
});

function pipeInstaller(t, piped, harnesses, listing) {
  const dir = scratch(t);
  const bin = createFakeBin(undefined, { harnesses });
  t.after(bin.cleanup);
  if (listing) writeFileSync(join(bin.binDir, harnesses[0]), `#!/bin/sh\n${listing}\n`);
  const result = spawnSync('/bin/bash', ['-c', `printf '${piped}' | /bin/bash "$1" --skip-skills "$2"`, 'sh',
    join(REPO_ROOT, 'install.sh'), dir], { encoding: 'utf8', env: { ...process.env, PATH: bin.binDir }, timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  return { result, roles: JSON.parse(read(dir)).roles };
}

it('piped answers pick from the numbered list, and an empty pipe takes the suggestions', t => {
  const answered = pipeInstaller(t, '2\\n1\\n', ['claude']);
  assert.match(answered.result.stderr, /2\. claude-code:opus/);
  assert.equal(answered.roles.shipwright[0].model, 'opus');
  assert.equal(answered.roles.swordsman[0].model, 'sonnet');
  const empty = pipeInstaller(t, '', ['claude']);
  assert.doesNotMatch(empty.result.stderr, /Type a name/);
  assert.equal(empty.roles.shipwright[0].model, 'sonnet');
});

it('a pi-only install lists the local models and lets one be picked', t => {
  const { roles } = pipeInstaller(t, '1\\n\\n', ['pi'],
    `[ "$*" = --list-models ] && printf 'provider  model\\nollama  local-new\\n'`);
  assert.deepEqual([roles.shipwright[0].model, roles.shipwright[0].backend], ['local-new', 'ollama']);
});

it('piped answers that end on an unclear one write nothing', async t => {
  const { run, dir } = crewFixture(t, ['claude']);
  const input = new PassThrough();
  input.end('wym choose?\n');
  await assert.rejects(run([], { input, output: new PassThrough() }), /Nothing was written/);
  assert.deepEqual(readdirSync(dir), []);
});

// Runs install.sh behind a shell writer, to see what a slow or endless pipe does.
function slowPipeInstaller(t, writer) {
  const dir = scratch(t);
  const bin = createFakeBin();
  t.after(bin.cleanup);
  const started = Date.now();
  const result = spawnSync('/bin/bash', ['-c', `{ ${writer}; } | /bin/bash "$1" --skip-skills "$2"`, 'sh',
    join(REPO_ROOT, 'install.sh'), dir], { encoding: 'utf8', env: { ...process.env, PATH: bin.binDir }, timeout: 40_000 });
  assert.equal(result.status, 0, result.stderr);
  return { result, roles: JSON.parse(read(dir)).roles, took: Date.now() - started };
}

it('piped answers are read as asked, so a writer that never stops does not hold the install', t => {
  const { roles, took } = slowPipeInstaller(t,
    "printf '2\\n1\\n'; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do /bin/sleep 1; echo || break; done");
  assert.deepEqual([roles.shipwright[0].model, roles.swordsman[0].model], ['opus', 'sonnet']);
  assert.ok(took < 12_000, `took ${took} ms`);
});

it('a pipe that answers too late is said aloud as the suggestions are taken', t => {
  const { result, roles } = slowPipeInstaller(t, "/bin/sleep 4; printf '2\\n1\\n'");
  assert.match(result.stderr, /Nothing arrived in 2 s.*suggestions/);
  assert.equal(roles.shipwright[0].model, 'sonnet');
});

for (const [what, piped] of [['an unclear name', '3\nwym choose?\n'], ['an empty name', '3\n\n']]) {
  it(`piped answers that end after ${what} write nothing`, async t => {
    const { run, dir } = crewFixture(t, ['claude']);
    const input = new PassThrough();
    input.end(piped);
    await assert.rejects(run([], { input, output: new PassThrough() }), /Nothing was written/);
    assert.deepEqual(readdirSync(dir), []);
  });
}

it('a small terminal keeps each role description on screen', { timeout: 10_000 }, async t => {
  setTerm(t, 'xterm-256color');
  const { run } = crewFixture(t, ['claude', 'codex']);
  const tty = terminal([['builds', '\r'], ['reviews', '\r']]);
  Object.assign(tty.output, { columns: 27, rows: 10 });
  await run([], { input: tty.input, output: tty.output });
  assert.deepEqual(tty.replies, []);
  const shown = tty.seen.text.replace(/<reply>/g, '');
  for (const [from, to] of [['builder (shipwright)', 'reviewer (swordsman)'], ['reviewer (swordsman)', '  navigator']]) {
    const question = shown.slice(shown.indexOf(from), shown.indexOf(to));
    // Screen rows: a long line wraps by itself, and the cursor ends on a row of its own.
    const rows = question.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 27)), 0);
    assert.ok(rows <= 10, `${rows} rows:\n${question}`);
    assert.match(question, /> \d+\. /);
  }
});

for (const harness of ['claude', 'codex', 'agy']) {
  it(`a new crew gets a doctor above the middle effort, and only the doctor (crew-habits 11): ${harness}`, async t => {
    const { run } = crewFixture(t, [harness]);
    const { roles } = await run([]);
    const [doctor] = roles.doctor;
    assert.equal(doctor.effort, harness === 'agy' ? undefined : 'xhigh', harness);
    for (const role of Object.keys(roles).filter(r => r !== 'doctor')) assert.equal(roles[role][0].effort, undefined, role);
  });
}

const sync = '--sync-settings';
const claudeFile = '.claude/settings.json';
const setup = (cwd, ...args) => spawnSync(process.execPath, ['scripts/setup-crew.mjs', ...args], { cwd, encoding: 'utf8' });

function restaffNavigator(t, harness = 'claude-code', dir = scratch(t)) {
  const installed = runInstaller(dir, { harnesses: ['agy'] });
  assert.equal(installed.status, 0, installed.stderr);
  const crew = JSON.parse(read(dir));
  crew.roles.navigator = [{ harness, model: 'sonnet', provider: adapterOf(harness).providers[0], rung: 'standard', when: 'default' }];
  writeFileSync(join(dir, file), JSON.stringify(crew));
  const checked = spawnSync(process.execPath, ['scripts/check-staffing.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stderr);
  return dir;
}

for (const name of ['app', 'kit']) {
  it(`${name === 'app' ? 'guard: ' : ''}455: installed repo named ${name} uses its own helper through repair and recheck`, t => {
    const parent = scratch(t);
    const dir = join(parent, name);
    execFileSync('git', ['init', '-q', dir]);
    restaffNavigator(t, 'claude-code', dir);
    mkdirSync(join(parent, 'scripts'));
    writeFileSync(join(parent, 'scripts/merge-settings.mjs'), 'throw new Error("outside the installed kit");');
    const bin = createFakeBin();
    t.after(bin.cleanup);
    const inspect = () => spawnSync(process.execPath, ['scripts/dispatch.mjs', '--check', 'navigator', '--row', '1'],
      { cwd: dir, env: { ...process.env, PATH: bin.binDir }, encoding: 'utf8' });
    const before = inspect();
    assert.equal(before.status, 0, before.stderr);
    const command = before.stdout.match(/node scripts\/setup-crew\.mjs (--sync-settings(?: --harness [\w-]+)?)/)?.[1];
    assert.ok(command, before.stdout);
    const repaired = setup(dir, ...command.split(' '));
    assert.equal(repaired.status, 0, repaired.stderr);
    assert.ok(existsSync(join(dir, claudeFile)));
    const after = inspect();
    assert.equal(after.status, 0, after.stderr);
    assert.doesNotMatch(after.stdout, /--sync-settings/);
    assert.equal(setup(dir, '--start-command').stdout, 'claude --model sonnet\n');
  });
}

it('455: a named repair checks the installed adapter, previews without writes and only merges that harness', t => {
  const dir = restaffNavigator(t);
  const before = read(dir);
  for (const name of ['missing', '../codex', 'agy']) {
    const refused = setup(dir, sync, '--harness', name);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /adapter|template/i);
  }
  const args = [sync, '--harness', 'codex'];
  const preview = setup(dir, ...args, '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /merge .codex\/hooks.json/);
  assert.equal(existsSync(join(dir, '.codex/hooks.json')), false);
  const repaired = setup(dir, ...args);
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.ok(existsSync(join(dir, '.codex/hooks.json')));
  assert.equal(existsSync(join(dir, claudeFile)), false);
  assert.equal(read(dir), before);
});

it('455: sync after a navigator edit keeps staffing, user settings and hooks, and leaves nothing for reinstall', t => {
  const dir = restaffNavigator(t);
  mkdirSync(join(dir, '.claude'), { recursive: true });
  const before = read(dir);
  const user = { hooks: [{ type: 'command', command: 'echo own' }] };
  const original = JSON.stringify({ theme: 'dark', permissions: { deny: ['Read(secret)'] }, hooks: { PreToolUse: [user] } });
  writeFileSync(join(dir, claudeFile), original);
  const preview = setup(dir, sync, '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /merge .claude\/settings.json/);
  assert.equal(read(dir, claudeFile), original);
  const result = setup(dir, sync);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(dir, file), before);
  const settings = JSON.parse(read(dir, claudeFile));
  const template = JSON.parse(read(REPO_ROOT, 'kit/adapters/claude-code/settings.template.json'));
  assert.equal(settings.theme, 'dark');
  assert.deepEqual(settings.permissions.deny, ['Read(secret)', ...template.permissions.deny]);
  assert.deepEqual(settings.permissions.ask, template.permissions.ask);
  assert.deepEqual(settings.hooks.PreToolUse[0], user);
  assert.equal(settings.hooks.PreToolUse.flatMap(g => g.hooks).filter(h => h.command.includes('command-shape-hook')).length, 1);
  const again = runInstaller(dir, { harnesses: ['agy', 'claude'] });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /nothing changed/i);
});

for (const [harness, target] of [['claude-code', claudeFile], ['codex', '.codex/hooks.json']]) {
  it(`455: hand staffing ${harness} requires repair before printing the start, then reinstall is clean`, t => {
    const dir = restaffNavigator(t, harness);
    assert.equal(existsSync(join(dir, target)), false);
    const start = setup(dir, '--start-command');
    assert.equal(start.status, 1, start.stdout);
    assert.ok(start.stderr.includes(target));
    assert.match(start.stderr, /node scripts\/setup-crew.mjs --sync-settings/);
    assert.equal(start.stdout, '');
    assert.equal(existsSync(join(dir, target)), false);
    const repair = setup(dir, sync);
    assert.equal(repair.status, 0, repair.stderr);
    assert.equal(setup(dir, '--start-command').status, 0);
    const again = runInstaller(dir);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /nothing changed/i);
  });
}

it('455: partial rules, invalid JSON, conflicts and disabled hooks cannot silently pass', t => {
  const dir = restaffNavigator(t);
  mkdirSync(join(dir, '.claude'), { recursive: true });
  for (const [text, reason, status = 1] of [['{"permissions":{}}', /missing/, 0], ['{', /valid JSON/],
    ['{"permissions":{"deny":false}}', /permissions.deny/], ['{"disableAllHooks":true}', /disableAllHooks/]]) {
    writeFileSync(join(dir, claudeFile), text);
    const start = setup(dir, '--start-command');
    assert.equal(start.status, 1, start.stdout);
    assert.match(start.stderr, reason);
    assert.ok(start.stderr.includes(sync));
    assert.equal(read(dir, claudeFile), text);
    const repair = setup(dir, sync);
    assert.equal(repair.status, status);
    if (repair.status) {
      assert.match(repair.stdout + repair.stderr, reason);
      assert.match(setup(dir, '--start-command').stderr, reason);
    }
  }
});

const startupPages = ['docs/agents/roles/navigator.md', 'skills/navigator-start/SKILL.md']
  .map(path => read(REPO_ROOT, 'kit/' + path).split('\n## ')[0]);

it('455: both navigator skills check before work even with a saved start command', () => {
  const resume = read(REPO_ROOT, 'kit/skills/navigator/SKILL.md');
  assert.match(resume, /1\. Read your card `docs\/agents\/roles\/navigator.md`/);
  for (const page of startupPages) {
    assert.match(page, /Before any work or helper call.*saved launch command/i);
    assert.match(page, /The guarded start line.*docs\/agents\/dispatch\.md/i);
    assert.match(page, /stop.*failure.*settings warning.*`ok`/i);
    assert.match(page, /no navigator row matches.*warn.*continue/i);
    assert.match(page, /several rows.*--row N/i);
    assert.match(page, /restart.*same guarded command/i);
    assert.match(page, /ask the captain.*repair.*terminal/i);
    assert.match(page, /setup-crew.mjs --start-command/);
    assert.match(page, /stop/i);
    assert.match(page, /restart/i);
  }
  for (const doc of ['docs/agents/roles/navigator.md', 'docs/agents/staffing-guide.md']) {
    assert.ok(read(REPO_ROOT, 'kit/' + doc).includes('node scripts/setup-crew.mjs --sync-settings'));
  }
});

it('455: the first command on each startup page fits the coordinator guards', async () => {
  let onTool;
  coordinateGuard({ on: (_, handler) => { onTool = handler; } });
  const grok = adapterOf('grok-build').toolSets.coordinate;
  const agy = adapterOf('agy').toolSets.coordinate;
  const { allow } = JSON.parse(agy[agy.indexOf('--settings') + 1]).permissions;
  for (const page of startupPages) {
    const [relative, absolute] = [...page.matchAll(/`(node [^`]+)`/g)].map(m => m[1]);
    const refusal = await onTool({ toolName: 'bash', input: { command: relative } }, { cwd: REPO_ROOT });
    assert.ok(!refusal?.block, `${relative}: ${refusal?.reason}`);
    assert.equal(relative, 'node scripts/dispatch.mjs --check navigator --harness HARNESS');
    const prefix = relative.split(' --')[0];
    assert.ok(grok.includes(`Bash(${prefix} *)`));
    assert.ok(allow.includes(`command(${prefix})`));
    assert.equal(absolute, 'node <root>/scripts/dispatch.mjs --check navigator --harness HARNESS');
    assert.deepEqual(checkCommand(absolute.replace('<root>', '/repo')), { ok: true });
  }
});

function activeNavigator(t) {
  const dir = restaffNavigator(t);
  const crew = JSON.parse(read(dir));
  crew.roles.navigator = JSON.parse(read(REPO_ROOT, 'kit/' + file)).roles.navigator;
  writeFileSync(join(dir, file), JSON.stringify(crew));
  const bin = createFakeBin(undefined, { harnesses: commands });
  t.after(bin.cleanup);
  const home = join(dir, 'home');
  const env = { ...process.env, HOME: home, CODEX_HOME: join(home, '.codex'), PATH: bin.binDir };
  const cwd = join(dir, '.nakama/codex-coordinate');
  mkdirSync(cwd, { recursive: true });
  function check(page, harness, ...extra) {
    const absolute = ['claude-code', 'codex'].includes(harness);
    const line = [...page.matchAll(/`node (?:<root>\/)?(scripts\/dispatch\.mjs [^`]+)`/g)][absolute ? 1 : 0][1];
    const [script, ...args] = line.replace('HARNESS', harness).split(' ');
    return spawnSync(process.execPath, [absolute ? join(dir, script) : script, ...args, ...extra],
      { cwd: absolute ? cwd : dir, env, encoding: 'utf8' });
  }
  return { dir, check };
}

for (const ready of [true, false]) {
  it(`455: active navigator on shipped Codex row 3 with settings ${ready ? 'present' : 'missing'}`, t => {
    const { dir, check } = activeNavigator(t);
    if (ready) assert.equal(setup(dir, sync, '--harness', 'codex').status, 0);
    for (const page of startupPages) {
      const result = check(page, 'codex');
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.match(result.stdout, /ok +navigator row 3 \(codex /);
      assert.doesNotMatch(result.stdout, /row 1|claude-code/);
      if (ready) assert.doesNotMatch(result.stdout, /--sync-settings/);
      else assert.match(result.stdout, /warn navigator row 3 .*\.codex\/hooks.json.*--sync-settings --harness codex/);
    }
    assert.equal(existsSync(join(dir, '.codex/hooks.json')), ready);
    assert.equal(existsSync(join(dir, claudeFile)), false);
  });
}

it('455: unmatched navigator harness warns and continues without checking a different row', t => {
  const { check } = activeNavigator(t);
  for (const page of startupPages) {
    const result = check(page, 'agy');
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^warn .*no navigator row matches harness agy/i);
    assert.doesNotMatch(result.stdout, /--sync-settings|ok +navigator|FAIL/);
  }
});

it('guard: 455: ambiguous navigator rows and a bad model still require a valid selection', t => {
  const { check } = activeNavigator(t);
  for (const [harness, extra, reason] of [['claude-code', [], /2 navigator rows match/],
    ['codex', ['--model', 'missing'], /no navigator row matches model/]]) {
    const result = check(startupPages[0], harness, ...extra);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, reason);
  }
});

it('455: a guarded navigator hands both staffing commands to the captain before starting the role', () => {
  const card = read(REPO_ROOT, 'kit/docs/agents/roles/navigator.md');
  const rule = card.split('\n18. ')[1].split('\n')[0];
  assert.match(rule, /ask the captain.*check-staffing\.mjs.*--sync-settings/i);
  assert.match(rule, /wait.*both.*succeed/i);
});

it('guard: 455: checking navigator row 1 works across harnesses and reports missing settings without writing', t => {
  const dir = restaffNavigator(t);
  const crew = JSON.parse(read(dir));
  const bin = createFakeBin(undefined, { harnesses: commands });
  t.after(bin.cleanup);
  const home = join(dir, 'home');
  const env = { ...process.env, HOME: home, CODEX_HOME: join(home, '.codex'), GROK_HOME: join(home, '.grok'),
    GROK_SANDBOX: '', PATH: bin.binDir };
  const nested = join(dir, '.nakama/codex-coordinate');
  mkdirSync(nested, { recursive: true });
  for (const harness of Object.keys(STARTS)) {
    const adapter = adapterOf(harness);
    crew.roles.navigator = [{ harness, model: 'M', provider: adapter.providers[0], rung: 'standard', when: 'default',
      ...(harness === 'pi' ? { backend: 'B' } : {}) }];
    writeFileSync(join(dir, file), JSON.stringify(crew));
    const script = ['claude-code', 'codex'].includes(harness) ? join(dir, 'scripts/dispatch.mjs') : 'scripts/dispatch.mjs';
    const run = () => spawnSync(process.execPath, [script, '--check', 'navigator', '--row', '1'],
      { cwd: harness === 'codex' ? nested : dir, encoding: 'utf8', env });
    const checked = run();
    assert.equal(checked.status, 0, checked.stderr + checked.stdout);
    assert.ok(checked.stdout.includes(`navigator row 1 (${harness} M)`), checked.stdout);
    if (adapter.settings) {
      assert.ok(checked.stdout.includes(adapter.settings.target), checked.stdout);
      assert.match(checked.stdout, /warn .*node scripts\/setup-crew.mjs --sync-settings/);
      assert.equal(existsSync(join(dir, adapter.settings.target)), false);
      assert.equal(setup(dir, sync).status, 0);
      const repaired = run();
      assert.equal(repaired.status, 0, repaired.stderr + repaired.stdout);
      assert.doesNotMatch(repaired.stdout, /--sync-settings/);
    } else assert.doesNotMatch(checked.stdout, /--sync-settings/);
  }
  assert.equal(existsSync(join(dir, '.git/calls.jsonl')), false);
});
