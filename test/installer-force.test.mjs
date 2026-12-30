// v1 230: after --force, everything the user had written can still be read, in place or in a
// copy whose path the run printed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync, chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeBin, createScratchRepo, runInstaller, REPO_ROOT } from './helpers/scratch-repo.mjs';

const FILL_IN = [
  'VISION.md',
  '.nakama.conf',
  'docs/agents/environments.md',
  'docs/agents/habits.md',
  'docs/agents/standards.md',
  'docs/agents/domain.md',
];
// Templates the user copies for each use instead of filling in where they are installed.
const NOT_FILLED_IN = ['templates/wave-brief.md'];
const KIT_FILE = 'docs/agents/adapter-contract.md';
const HOOK_HELPER = 'scripts/guardrail-config.mjs';

const read = (dir, file) => readFileSync(join(dir, file), 'utf8');

function installed(t) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const first = runInstaller(repo.dir);
  assert.equal(first.status, 0, first.stderr);
  return repo.dir;
}

const force = (dir, ...args) => runInstaller(dir, { args: ['--force', ...args] });

function forced(dir, ...args) {
  const run = force(dir, ...args);
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

function copyOf(stdout, file) {
  const prefix = `copied ${file} to `;
  const line = stdout.split('\n').find((l) => l.startsWith(prefix));
  assert.ok(line, `no copy of ${file} in:\n${stdout}`);
  return line.slice(prefix.length);
}

function commit(dir) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('add', '-A');
  git('-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'x');
}

function snapshot(root, rel = '') {
  return Object.fromEntries(readdirSync(join(root, rel)).flatMap((name) => {
    const child = rel ? `${rel}/${name}` : name;
    return statSync(join(root, child)).isDirectory()
      ? Object.entries(snapshot(root, child)) : [[child, read(root, child)]];
  }));
}

function outside(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-outside-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A PATH whose node says nothing and exits 0 on the call numbered `silent`, and runs the rest.
function silencedNode(t, silent) {
  const bin = createFakeBin(['git', 'herdr']);
  t.after(bin.cleanup);
  const calls = join(bin.binDir, 'calls');
  writeFileSync(calls, '');
  writeFileSync(join(bin.binDir, 'node'), `#!/bin/sh
echo x >> '${calls}'
if [ "$(wc -l < '${calls}')" -eq ${silent} ]; then cat > /dev/null; exit 0; fi
exec '${process.execPath}' "$@"
`);
  chmodSync(join(bin.binDir, 'node'), 0o755);
  return { env: { PATH: bin.binDir }, reached: () => readFileSync(calls, 'utf8').length / 2 >= silent };
}

describe('installer --force (v1 230)', () => {
  it('force leaves the files the user fills in', (t) => {
    const dir = installed(t);
    for (const file of FILL_IN) appendFileSync(join(dir, file), '# mine\n');
    const before = FILL_IN.map((file) => read(dir, file));
    const out = forced(dir);
    assert.deepEqual(FILL_IN.map((file) => read(dir, file)), before);
    for (const file of FILL_IN) {
      assert.ok(out.includes(`skip ${file} (edited, left alone: yours to fill in)\n`), `${file}:\n${out}`);
    }
    // A second run still knows they are edited.
    forced(dir);
    assert.deepEqual(FILL_IN.map((file) => read(dir, file)), before);
  });

  it('every template is marked in the manifest', () => {
    const manifests = join(REPO_ROOT, 'kit', 'manifest.d');
    const entries = readdirSync(manifests).flatMap((name) => readFileSync(join(manifests, name), 'utf8')
      .split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(':')));
    const marked = entries.filter((fields) => fields[2] === 'keep').map((fields) => fields[1]);
    for (const file of FILL_IN) assert.ok(marked.includes(file), `not marked: ${file}`);
    for (const name of readdirSync(join(REPO_ROOT, 'kit', 'templates'))) {
      const source = `templates/${name}`;
      const entry = entries.find(([src]) => src === source);
      assert.ok(entry, `no manifest line: ${source}`);
      assert.ok(entry[2] === 'keep' || NOT_FILLED_IN.includes(source), `neither marked nor listed: ${source}`);
    }
  });

  it('force keeps a copy of an edited kit file', (t) => {
    const dir = installed(t);
    const kit = read(dir, KIT_FILE);
    appendFileSync(join(dir, KIT_FILE), 'committed edit\n');
    commit(dir);
    appendFileSync(join(dir, HOOK_HELPER), '// never committed\n');
    const edits = [read(dir, KIT_FILE), read(dir, HOOK_HELPER)];
    const out = forced(dir);
    assert.deepEqual([KIT_FILE, HOOK_HELPER].map((file) => readFileSync(copyOf(out, file), 'utf8')), edits);
    assert.equal(read(dir, KIT_FILE), kit);
    assert.match(copyOf(out, KIT_FILE), /\/\.git\/nakama-replaced\/[^/]+\/docs\/agents\/adapter-contract\.md$/);
  });

  it('a second force does not overwrite the first copy', (t) => {
    const dir = installed(t);
    appendFileSync(join(dir, KIT_FILE), 'first\n');
    const first = copyOf(forced(dir), KIT_FILE);
    appendFileSync(join(dir, KIT_FILE), 'second\n');
    const second = copyOf(forced(dir), KIT_FILE);
    assert.notEqual(first, second);
    assert.match(readFileSync(first, 'utf8'), /first\n$/);
    assert.match(readFileSync(second, 'utf8'), /second\n$/);
  });

  it('a linked worktree keeps its copy in the shared Git directory', (t) => {
    const dir = installed(t);
    commit(dir);
    const tree = join(outside(t), 'tree');
    execFileSync('git', ['worktree', 'add', '-q', tree], { cwd: dir, stdio: 'ignore' });
    appendFileSync(join(tree, KIT_FILE), 'in the worktree\n');
    const copy = copyOf(forced(tree), KIT_FILE);
    assert.ok(copy.includes('/.git/nakama-replaced/'), copy);
    assert.match(readFileSync(copy, 'utf8'), /in the worktree\n$/);
  });

  it('a copy that cannot be written stops the replacement', (t) => {
    const dir = installed(t);
    appendFileSync(join(dir, KIT_FILE), 'mine\n');
    writeFileSync(join(dir, '.git', 'nakama-replaced'), 'in the way\n');
    const before = snapshot(dir);
    const run = force(dir);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /cannot keep a copy.*Nothing was written/);
    assert.deepEqual(snapshot(dir), before);
  });

  it('a dry run stops where the copies cannot be made', { skip: process.getuid?.() === 0 }, (t) => {
    const dir = installed(t);
    appendFileSync(join(dir, KIT_FILE), 'mine\n');
    const place = join(dir, '.git', 'nakama-replaced');
    const blocks = {
      'a file': () => writeFileSync(place, 'in the way\n'),
      'a broken link': () => symlinkSync(join(dir, 'nowhere'), place),
      'a read-only folder': () => { mkdirSync(place); chmodSync(place, 0o555); },
    };
    for (const [name, block] of Object.entries(blocks)) {
      block();
      for (const args of [['--dry-run'], []]) {
        const run = force(dir, ...args);
        assert.notEqual(run.status, 0, `${name} ${args}: ${run.stdout}`);
        assert.match(run.stderr, /cannot keep a copy.*Nothing was written/);
        assert.doesNotMatch(run.stdout, /\(forced\)|copy /);
      }
      rmSync(place, { recursive: true, force: true });
    }
    assert.match(read(dir, KIT_FILE), /mine\n$/);
  });

  it('every copy is made before the first file is replaced', { skip: process.getuid?.() === 0 }, (t) => {
    const dir = installed(t);
    appendFileSync(join(dir, HOOK_HELPER), '// mine\n'); // replaced before the next one
    appendFileSync(join(dir, KIT_FILE), 'mine\n');
    const edit = read(dir, HOOK_HELPER);
    chmodSync(join(dir, KIT_FILE), 0o444);
    const run = force(dir);
    assert.notEqual(run.status, 0);
    assert.equal(readFileSync(copyOf(run.stdout, HOOK_HELPER), 'utf8'), edit);
    assert.match(readFileSync(copyOf(run.stdout, KIT_FILE), 'utf8'), /mine\n$/);
  });

  it('a dry run with force writes nothing and names both groups', (t) => {
    const dir = installed(t);
    appendFileSync(join(dir, 'VISION.md'), 'mine\n');
    appendFileSync(join(dir, KIT_FILE), 'mine\n');
    const before = snapshot(dir);
    const out = forced(dir, '--dry-run');
    assert.deepEqual(snapshot(dir), before);
    assert.ok(!existsSync(join(dir, '.git', 'nakama-replaced')));
    assert.ok(out.includes('skip VISION.md (edited, left alone: yours to fill in)\n'), out);
    assert.ok(out.includes(`update ${KIT_FILE} (forced)\n`), out);
    assert.ok(out.includes(`would copy ${KIT_FILE} `), out);
  });

  it('a run that replaces the section in AGENTS.md keeps a copy', (t) => {
    const dir = installed(t);
    const edit = read(dir, 'AGENTS.md').replace('<!-- herdr-nakama:end -->', 'my rule\n<!-- herdr-nakama:end -->');
    for (const args of [[], ['--force']]) {
      writeFileSync(join(dir, 'AGENTS.md'), edit);
      const run = runInstaller(dir, { args });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(readFileSync(copyOf(run.stdout, 'AGENTS.md'), 'utf8'), edit);
    }
  });

  it('a check that says nothing does not count as passed', (t) => {
    const dir = installed(t);
    const away = join(outside(t), 'mine.md');
    writeFileSync(away, `${read(dir, KIT_FILE)}mine\n`);
    const linked = readFileSync(away, 'utf8');
    const kit = read(dir, KIT_FILE);
    const section = read(dir, 'AGENTS.md').replace('<!-- herdr-nakama:end -->', 'my rule\n<!-- herdr-nakama:end -->');
    const run = (silent) => {
      const node = silencedNode(t, silent);
      return { ...runInstaller(dir, { args: ['--force', '--skip-skills'], env: node.env }), reached: node.reached() };
    };
    // Every node call before the stop, silenced in turn: the link is never written through.
    rmSync(join(dir, KIT_FILE));
    symlinkSync(away, join(dir, KIT_FILE));
    for (let silent = 1, reached = true; reached; silent += 1) {
      const result = run(silent);
      ({ reached } = result);
      assert.notEqual(result.status, 0, `call ${silent}: ${result.stdout}`);
      assert.match(result.stderr, /did not finish|symbolic link/, `call ${silent}`);
      assert.equal(readFileSync(away, 'utf8'), linked, `call ${silent}`);
    }
    // Every node call of a whole run, silenced in turn: the text is in place or in the copy.
    rmSync(join(dir, KIT_FILE));
    writeFileSync(join(dir, KIT_FILE), kit);
    for (let silent = 1, reached = true; reached; silent += 1) {
      writeFileSync(join(dir, 'AGENTS.md'), section);
      rmSync(join(dir, '.git', 'nakama-replaced'), { recursive: true, force: true });
      const result = run(silent);
      ({ reached } = result);
      // No folder for the copies must not mean the root folder.
      assert.doesNotMatch(result.stdout + result.stderr, /[ ']\/AGENTS\.md/, `call ${silent}`);
      if (read(dir, 'AGENTS.md') !== section) {
        assert.equal(readFileSync(copyOf(result.stdout, 'AGENTS.md'), 'utf8'), section, `call ${silent}`);
      }
    }
  });

  it('an edited file whose name holds a colon is seen as edited', (t) => {
    const kit = join(outside(t), 'kit');
    for (const path of ['install.sh', 'VERSION', 'kit', 'scripts']) {
      cpSync(join(REPO_ROOT, path), join(kit, path), { recursive: true });
    }
    writeFileSync(join(kit, 'kit', 'colon.md'), 'kit\n');
    writeFileSync(join(kit, 'kit', 'manifest.d', 'zz-colon.manifest'), 'colon.md:docs/a:b.md\ncolon.md:docs/c:d.md:keep\n');
    const repo = createScratchRepo();
    t.after(repo.cleanup);
    const install = (...args) => {
      const run = runInstaller(repo.dir, { args, installerPath: join(kit, 'install.sh') });
      assert.equal(run.status, 0, run.stderr);
      return run.stdout;
    };
    install();
    for (const file of ['docs/a:b.md', 'docs/c:d.md']) writeFileSync(join(repo.dir, file), 'mine\n');
    install();
    assert.deepEqual([read(repo.dir, 'docs/a:b.md'), read(repo.dir, 'docs/c:d.md')], ['mine\n', 'mine\n']);
    const out = install('--force');
    assert.equal(readFileSync(copyOf(out, 'docs/a:b.md'), 'utf8'), 'mine\n');
    assert.equal(read(repo.dir, 'docs/c:d.md'), 'mine\n');
  });

  const links = {
    'a symbolic link': (dir, away) => {
      renameSync(join(dir, KIT_FILE), join(away, 'mine.md'));
      symlinkSync(join(away, 'mine.md'), join(dir, KIT_FILE));
    },
    'a hard link': (dir, away) => linkSync(join(dir, KIT_FILE), join(away, 'mine.md')),
    'a folder linked out of the repo': (dir, away) => {
      renameSync(join(dir, 'docs/agents'), join(away, 'agents'));
      symlinkSync(join(away, 'agents'), join(dir, 'docs/agents'));
    },
  };
  for (const [kind, link] of Object.entries(links)) {
    it(`force stops before writing through ${kind}`, (t) => {
      const dir = installed(t);
      const away = outside(t);
      appendFileSync(join(dir, KIT_FILE), 'mine\n');
      appendFileSync(join(dir, HOOK_HELPER), '// mine\n');
      link(dir, away);
      const before = [read(dir, KIT_FILE), read(dir, HOOK_HELPER)];
      for (const args of [[], ['--dry-run']]) {
        const run = force(dir, ...args);
        assert.notEqual(run.status, 0, run.stdout);
        assert.match(run.stderr, /Nothing was written\.\n {2}docs\/agents\/adapter-contract\.md \(/);
      }
      assert.deepEqual([read(dir, KIT_FILE), read(dir, HOOK_HELPER)], before);
      assert.ok(!existsSync(join(dir, '.git', 'nakama-replaced')));
    });
  }
});

it('upgrades old role cards without losing shipped or chosen nicknames (v1 492)', t => {
  const old = mkdtempSync(join(tmpdir(), 'older-roles-'));
  t.after(() => rmSync(old, { recursive: true, force: true }));
  for (const file of ['install.sh', 'kit', 'scripts', 'VERSION']) {
    cpSync(join(REPO_ROOT, file), join(old, file), { recursive: true });
  }
  const cook = 'docs/agents/roles/cook.md';
  const doctor = 'docs/agents/roles/doctor.md';
  for (const file of [cook, doctor]) {
    writeFileSync(join(old, 'kit', file), '# Old card\n\nNickname: Original\n\nOld instructions\n');
  }
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  const first = runInstaller(repo.dir, { installerPath: join(old, 'install.sh') });
  assert.equal(first.status, 0, first.stderr);
  const edited = '# Doctor\n\nNickname: Chosen\n\nMy instructions\n';
  writeFileSync(join(repo.dir, doctor), edited);
  const upgrade = runInstaller(repo.dir);
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.equal(read(repo.dir, doctor), edited);
  assert.match(read(repo.dir, cook), /^Nickname: Original$/m);
  assert.doesNotMatch(read(repo.dir, cook), /Old instructions/);
  const again = forced(repo.dir);
  assert.match(again, /skip docs\/agents\/roles\/cook.md \(unchanged\)/);
  assert.match(read(repo.dir, doctor), /^Nickname: Chosen$/m);
  assert.doesNotMatch(read(repo.dir, doctor), /My instructions/);
});
