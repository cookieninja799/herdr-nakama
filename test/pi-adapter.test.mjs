import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, existsSync, linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { validateAdapter } from '../scripts/adapter.mjs';

const DIR = join(REPO_ROOT, 'kit', 'adapters', 'pi');
const adapter = JSON.parse(readFileSync(join(DIR, 'adapter.json'), 'utf8'));

// Tools the read-only set must never allow (write, edit or shell).
const DANGEROUS_TOOLS = ['bash', 'powershell', 'edit', 'write'];

// The tool_call handler of a guard file. The guard finds its folder check beside itself, so import the file.
async function loadGuard(file) {
  const guard = await import(pathToFileURL(file).href);
  let call;
  guard.default({ on(event, handler) { if (event === 'tool_call') call = handler; } });
  return call;
}

describe('pi adapter (multi-lane 04)', () => {
  it('declares no headless review, and the README says what is missing and when that was checked (v1 94)', () => {
    assert.equal(adapter.toolSets['review-headless'], undefined);
    const part = readFileSync(join(DIR, 'README.md'), 'utf8').split('## No headless review\n')[1]?.split('\n## ')[0] ?? '';
    assert.match(part, /2026-12-25/);
    assert.ok(part.includes('One JSON object'), part);
  });

  it('satisfies the contract with the new fields', () => assert.deepEqual(validateAdapter(adapter), []));

  it('opts into clone limits with a boolean', () => {
    assert.equal(adapter.cloneLimits, true);
    assert.match(validateAdapter({ ...adapter, cloneLimits: 'true' }).join(' '), /cloneLimits/);
  });

  it('defines the read-only, review and build tool sets', () => {
    for (const name of ['read-only', 'review', 'build']) {
      assert.ok(adapter.toolSets?.[name], `toolSets is missing ${name}`);
    }
  });

  it('read-only connects no MCP server', () => {
    assert.ok(adapter.toolSets['read-only'].includes('--no-mcp'));
  });

  it('read-only allows exactly the read, grep, find and ls tools', () => {
    const args = adapter.toolSets['read-only'];
    assert.ok(args.includes('--tools'), 'read-only must allow tools with --tools');
    const list = args[args.indexOf('--tools') + 1];
    const allowed = list.split(',').map((t) => t.trim()).filter((t) => t !== '');
    assert.deepEqual(allowed, ['read', 'grep', 'find', 'ls']);
    for (const tool of DANGEROUS_TOOLS) {
      assert.ok(!allowed.includes(tool), `read-only tool set allows ${tool}`);
    }
  });

  it('review excludes edit and write', () => {
    const joined = adapter.toolSets.review.join(' ');
    assert.match(joined, /exclude-tools/, 'review must exclude tools on the start line');
    assert.match(joined, /edit/, 'review must exclude edit');
    assert.match(joined, /write/, 'review must exclude write');
  });

  it('is staffed only with local models and carries backend, model, toolset and prompt on the start line', () => {
    assert.deepEqual(adapter.providers, ['local']);
    for (const token of ['{backend}', '{model}', '{toolset}', '{prompt}']) {
      assert.ok(adapter.start.args.includes(token), `start.args is missing ${token}`);
    }
  });

  it('records trust as observed on the checked version', () => {
    assert.equal(adapter.trust.kind, 'flag');
    assert.equal(adapter.trust.flag, '--trust-kit-clone');
    assert.equal(adapter.trust.checkedVersion, '1.9.0');
  });

  it('is installed through a manifest', () => {
    const m = readFileSync(join(REPO_ROOT, 'kit', 'manifest.d', '50-adapter-pi.manifest'), 'utf8');
    for (const f of ['adapter.json', 'README.md', 'clone-trust.ts']) {
      assert.ok(m.includes(`adapters/pi/${f}:`), `manifest does not list adapters/pi/${f}`);
    }
  });

  it('cites a source for each field and names what is unsupported', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    assert.match(doc, /pi --help/);
    assert.match(doc, /1\.9\.0/);
    for (const field of [
      'start.command', 'start.args', 'instructions.file', 'skillsDir', 'subagents',
      'guard', 'toolSets', 'trust', 'providers', 'guardrails',
    ]) {
      assert.match(doc, new RegExp(field.replace('.', '\\.')), `README does not cover ${field}`);
    }
    assert.match(doc, /[Uu]nsupported/);
  });

  it('says pi has no subagents of its own, and the README names the source', () => {
    assert.equal(adapter.subagents, false);
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    const row = doc.split('\n').find((l) => l.startsWith('| `subagents` |')).split('|').map((c) => c.trim());
    assert.match(row[2], /^`false`/);
    assert.match(row[3], /pi 1\.10\.0 .*extensions\.md/);
  });

  it('every README table row cites a non-empty source', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    const rows = doc.split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('|') && !/^\|[-\s|]+\|$/.test(line));
    assert.ok(rows.length > 1, 'README has no field table');
    for (const row of rows.slice(1)) {
      const cells = row.split('|').slice(1, -1).map((c) => c.trim());
      assert.equal(cells.length, 3, `table row is not field/value/source: ${row}`);
      assert.ok(cells[2] !== '', `table row has an empty Source cell: ${row}`);
    }
  });

  // A project's tsconfig may include every .ts file, this one too (ticket 169).
  it('the installed guard opts out of the project type check', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, `install stderr: ${res.stderr}`);
      const guard = readFileSync(join(repo.dir, 'docs/agents/adapters/pi/coordinate-guard.ts'), 'utf8');
      assert.equal(guard.split('\n')[0], '// @ts-nocheck');
    } finally {
      repo.cleanup();
    }
  });

  it('a scratch install lands the adapter', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, `install stderr: ${res.stderr}`);
      for (const f of ['docs/agents/adapters/pi/adapter.json', 'docs/agents/adapters/pi/README.md', 'docs/agents/adapters/pi/coordinate-guard.ts', 'docs/agents/adapters/pi/clone-trust.ts']) {
        assert.ok(existsSync(join(repo.dir, f)), `install did not land ${f}`);
      }
    } finally {
      repo.cleanup();
    }
  });
});
it('pi coordinates with plan edits and single crew commands only', async (t) => {
  const args = adapter.toolSets.coordinate;
  assert.ok(args.includes('--no-extensions') && args.includes('--no-mcp'));
  assert.ok(args.includes('--no-approve'));
  const file = args[args.indexOf('-e') + 1].replace('{adapterDir}', join(REPO_ROOT, 'kit/adapters'));
  const call = await loadGuard(file);
  const repo = createScratchRepo(); // no .nakama.conf, so plans_dir is unset
  t.after(repo.cleanup);
  const cwd = repo.dir;
  for (const toolName of ['edit', 'write']) {
    for (const path of ['docs/plans/new.md', join(cwd, 'docs/plans/v1/spec.md')]) {
      assert.equal(await call({ toolName, input: { path } }, { cwd }), undefined);
    }
    for (const path of ['app.ts', 'docs/plans/../../app.ts', 'docs/plans-other/x', '.git/hooks/pre-commit']) {
      assert.equal((await call({ toolName, input: { path } }, { cwd })).block, true);
    }
  }
  const bash = command => call({ toolName: 'bash', input: { command } }, { cwd });
  for (const command of ['git status', 'herdr pane list', 'node scripts/dispatch.mjs --check',
    'node kit/scripts/land.mjs demo', 'node scripts/crew-status.mjs working "checking rows"']) {
    assert.equal(await bash(command), undefined);
  }
  for (const command of ['touch app', 'node scripts/land.mjs.other', 'git status > app',
    'git status | tee app', 'git status\ntouch app', 'git $(touch app)', 'git `touch app`', 'git status && touch app']) {
    assert.equal((await bash(command)).block, true, command);
  }
});

describe('pi coordinator and the plans folder setting (v1 218)', () => {
  // A checkout for the guard to run in; conf() sets plans_dir, edit() returns the first block, if any.
  async function checkout(t, guard = join(DIR, 'coordinate-guard.ts')) {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const call = await loadGuard(guard);
    return {
      dir: repo.dir,
      conf: (value) => writeFileSync(join(repo.dir, '.nakama.conf'), `plans_dir=${value}\n`),
      edit: async (path) => {
        const results = [];
        for (const toolName of ['edit', 'write']) {
          const input = { path };
          results.push(await call({ toolName, input }, { cwd: repo.dir }));
          assert.deepEqual(input, { path }, `the guard changed what pi was given: ${path}`);
        }
        assert.deepEqual(results[0], results[1], `edit and write differ on ${path}`);
        return results[0];
      },
    };
  }
  const plant = (file, body) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  };
  // A decoy that opens app/ and leaves a mark when it runs.
  const DECOY = "globalThis.piDecoyRan = true;\nexport const readPlansDir = () => 'app';\n";

  it('edits Markdown in the set folder and nothing in docs/plans', async (t) => {
    const { dir, conf, edit } = await checkout(t);
    conf('./work//plans/');
    for (const path of ['work/plans/new.md', join(dir, 'work/plans/v1/spec.md')]) assert.equal(await edit(path), undefined, path);
    for (const path of ['docs/plans/v1/spec.md', 'work/plans', 'work/plans-other/x.md', 'work/x.md',
      'work/plans/../../app.md', '../work/plans/x.md', '.nakama.conf']) {
      assert.equal((await edit(path))?.block, true, path);
    }
  });

  it('follows no link in the set folder', async (t) => {
    const { dir, conf, edit } = await checkout(t);
    conf('work/plans');
    mkdirSync(join(dir, 'app'));
    mkdirSync(join(dir, 'work/plans'), { recursive: true });
    writeFileSync(join(dir, 'app/x.mjs'), '');
    symlinkSync(join(dir, 'app'), join(dir, 'work/plans/link'));
    symlinkSync(join(dir, 'app/x.mjs'), join(dir, 'work/plans/x.md'));
    assert.equal(await edit('work/plans/a.md'), undefined);
    for (const path of ['work/plans/link/a.md', 'work/plans/x.md']) assert.equal((await edit(path))?.block, true, path);
  });

  // What pi rewrites changes between versions. 1.9.0 expands ~, strips a leading @, reads file: URLs and makes
  // Unicode spaces plain. 1.11.0's edit also tries other spellings of a missing name (an apostrophe, " PM.",
  // accents), after the guard has run. The guard must not pick a file for pi: that could overwrite another plan.
  it('refuses a path pi may rewrite, and never changes the path', async (t) => {
    const { dir, conf, edit } = await checkout(t);
    for (const plans of ['docs/plans', 'work/plans']) {
      conf(plans);
      for (const path of [`${plans}/x.md`, `./${plans}/v1/x-1_a.md`, join(dir, plans, 'x.md')]) {
        assert.equal(await edit(path), undefined, path);
      }
      for (const path of [`~/../${plans}/x.md`, `@/../${plans}/x.md`, `@~/../${plans}/x.md`, `file:///../${plans}/x.md`,
        ...['a b', 'a\u00a0b', 'a\u2003b', 'a\u202fb', 'a\u3000b', "it's", 'Notes 3 PM', 'caf\u00e9', 'x%20y', 'x\n']
          .map((name) => `${plans}/${name}.md`)]) {
        assert.match((await edit(path))?.reason ?? 'allowed', /relative path of only/, JSON.stringify(path));
      }
    }
  });

  it('writes to no file that has a second name', async (t) => {
    const { dir, conf, edit } = await checkout(t);
    plant(join(dir, 'scripts/dispatch.mjs'), '');
    for (const plans of ['docs/plans', 'work/plans']) {
      conf(plans);
      plant(join(dir, plans, 'own.md'), '');
      linkSync(join(dir, 'scripts/dispatch.mjs'), join(dir, plans, 'x.md'));
      assert.equal(await edit(`${plans}/own.md`), undefined);
      assert.equal((await edit(`${plans}/x.md`))?.block, true, plans);
    }
  });

  it('a linked .nakama.conf blocks every edit and write', async (t) => {
    const { dir, edit } = await checkout(t);
    plant(join(dir, 'docs/plans/conf.md'), 'plans_dir=docs/plans\n');
    for (const target of ['docs/plans/conf.md', 'missing']) {
      rmSync(join(dir, '.nakama.conf'), { force: true });
      symlinkSync(target, join(dir, '.nakama.conf'));
      assert.match((await edit('docs/plans/x.md'))?.reason ?? 'allowed', /\.nakama\.conf/, target);
    }
  });

  it('a set folder of kit code opens no code', async (t) => {
    const { conf, edit } = await checkout(t);
    for (const [folder, file] of [['scripts', 'scripts/dispatch.mjs'], ['kit', 'kit/scripts/dispatch.mjs'],
      ['.claude', '.claude/settings.json'], ['docs/agents', 'docs/agents/staffing.json'], ['docs', 'docs/plans/x.mjs']]) {
      conf(folder);
      assert.equal((await edit(file))?.block, true, file);
      assert.equal((await edit(`${folder}/x.md/../run.mjs`))?.block, true, folder);
    }
  });

  it('a value the folder check refuses blocks every edit and write', async (t) => {
    const { conf, edit } = await checkout(t);
    for (const value of ['.', '..', '../plans', '/tmp', 'work/*', '.git']) {
      conf(value);
      for (const path of ['docs/plans/v1/spec.md', 'work/plans/x.md', '.git/x.md', '/tmp/x.md']) {
        assert.match((await edit(path))?.reason ?? 'allowed', /plans_dir/, `"${value}" ${path}`);
      }
    }
  });

  it('without the setting, docs/plans takes any file type', async (t) => {
    const { dir, edit } = await checkout(t);
    for (const conf of [null, 'check_command=npm test\n']) {
      if (conf) writeFileSync(join(dir, '.nakama.conf'), conf);
      for (const path of ['docs/plans/v1/spec.md', 'docs/plans/v1/mock.html']) assert.equal(await edit(path), undefined, path);
      for (const path of ['app.md', 'docs/x.md', 'docs/plans']) assert.equal((await edit(path))?.block, true, path);
    }
  });

  it('never runs a plans-dir.mjs from the checkout or from above the kit', async (t) => {
    // The kit's own layout, with a decoy where the installed layout keeps the real check.
    const outer = createScratchRepo({ git: false });
    t.after(outer.cleanup);
    const kit = join(outer.dir, 'repo/kit');
    for (const f of ['adapters/pi/coordinate-guard.ts', 'scripts/plans-dir.mjs', 'scripts/guardrail-config.mjs']) {
      cpSync(join(REPO_ROOT, 'kit', f), join(kit, f));
    }
    plant(join(outer.dir, 'scripts/plans-dir.mjs'), DECOY);
    const { dir, conf, edit } = await checkout(t, join(kit, 'adapters/pi/coordinate-guard.ts'));
    for (const f of ['scripts/plans-dir.mjs', 'kit/scripts/plans-dir.mjs']) plant(join(dir, f), DECOY);
    t.after(() => { delete globalThis.piDecoyRan; });
    assert.equal((await edit('app/x.md'))?.block, true);
    assert.equal(await edit('docs/plans/x.md'), undefined);
    conf('work/plans');
    assert.equal((await edit('app/x.md'))?.block, true);
    assert.equal(await edit('work/plans/x.md'), undefined);
    assert.equal(globalThis.piDecoyRan, undefined);

    // Without its own check the kit's guard blocks. It does not look above the repo.
    rmSync(join(kit, 'scripts/plans-dir.mjs'));
    assert.match((await edit('docs/plans/x.md'))?.reason ?? 'allowed', /plans-dir\.mjs/);
    assert.equal(globalThis.piDecoyRan, undefined);
  });

  it('the installed guard uses the installed folder check, and blocks when it is missing', async (t) => {
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    assert.equal(runInstaller(repo.dir).status, 0);
    const guard = join(repo.dir, 'docs/agents/adapters/pi/coordinate-guard.ts');
    // The kit's own layout keeps the check here. In an installed repo it is a planted file.
    plant(join(repo.dir, 'docs/agents/scripts/plans-dir.mjs'), DECOY);
    t.after(() => { delete globalThis.piDecoyRan; });
    const { conf, edit } = await checkout(t, guard);
    assert.equal((await edit('app/x.md'))?.block, true);
    conf('work/plans');
    assert.equal(await edit('work/plans/x.md'), undefined);
    assert.equal(globalThis.piDecoyRan, undefined);

    const bare = createScratchRepo();
    t.after(bare.cleanup);
    const alone = join(bare.dir, 'docs/agents/adapters/pi/coordinate-guard.ts');
    cpSync(guard, alone);
    plant(join(bare.dir, 'docs/agents/scripts/plans-dir.mjs'), DECOY);
    const other = await checkout(t, alone);
    assert.match((await other.edit('docs/plans/x.md'))?.reason ?? 'allowed', /plans-dir\.mjs/);

    // macOS opens docs/agents by this name too. A place the guard does not know loads nothing.
    const cased = createScratchRepo();
    t.after(cased.cleanup);
    const odd = join(cased.dir, 'Docs/Agents/adapters/pi/coordinate-guard.ts');
    cpSync(guard, odd);
    plant(join(cased.dir, 'Docs/Agents/scripts/plans-dir.mjs'), DECOY);
    const third = await checkout(t, odd);
    assert.match((await third.edit('app/x.md'))?.reason ?? 'allowed', /plans-dir\.mjs/);
    assert.equal(globalThis.piDecoyRan, undefined);
  });
});

describe('pi coordinator: ticket lines (v1 248)', () => {
  it('says in the pi and Grok Build pages who commits a ticket line in a builder\'s folder', () => {
    for (const harness of ['pi', 'grok-build']) {
      const page = readFileSync(join(REPO_ROOT, 'kit/adapters', harness, 'README.md'), 'utf8');
      const doc = page.split('## Coordinator permissions')[1].split('\n## ')[0];
      assert.match(doc, /helmsman or navigator here cannot edit a ticket in a builder's folder/, harness);
      assert.match(doc, /dictates the fix-round comment line, the `Status:` line and the spec row/, harness);
      assert.match(doc, /shipwright commits/, harness);
    }
  });
});

it('pi grants only the flagged launch folder and never asks to save it', async (t) => {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const { default: activate } = await import('../kit/adapters/pi/clone-trust.ts');
  const original = process.cwd();
  const link = join(repo.dir, 'alias');
  symlinkSync(original, link);
  const argv = process.argv;
  t.after(() => { process.argv = argv; });
  process.argv = ['node', 'pi', '-e', join(DIR, 'clone-trust.ts')];
  let decide;
  const load = () => activate({
    registerFlag(name, options) {
      assert.equal(name, 'trust-kit-clone');
      assert.equal(options.type, 'string');
    },
    on(event, handler) { if (event === 'project_trust') decide = handler; },
  });
  load();
  assert.deepEqual(await decide({ cwd: original }), { trusted: 'undecided' });
  process.argv.push('--trust-kit-clone');
  load();
  assert.deepEqual(await decide({ cwd: original }), { trusted: 'undecided' });
  process.argv.push(repo.dir);
  load();
  for (const cwd of [original, repo.dir]) {
    assert.deepEqual(await decide({ cwd }), { trusted: 'undecided' });
  }
  process.argv[5] = original;
  load();
  assert.deepEqual(await decide({ cwd: link }), { trusted: 'yes' });
  rmSync(link);
  symlinkSync(repo.dir, link);
  for (const cwd of [link, join(original, 'kit'), repo.dir, original + '-missing']) {
    assert.deepEqual(await decide({ cwd }), { trusted: 'undecided' });
  }
});
