// v1 287: the installer writes only inside the repo, two writes never land in one file, and what the
// user changes while a question waits is kept. A test that passed before the change says so.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { INSTALLER_PATH, REPO_ROOT, createFakeBin, createScratchRepo } from './helpers/scratch-repo.mjs';

const SETTINGS = '.claude/settings.json';
const MANIFEST = '.herdr-nakama/manifest';
const VERSION = '.herdr-nakama/version';
const STAFFING = 'docs/agents/staffing.json';
const HABITS = 'docs/agents/habits.md';
const KIT_FILE = 'scripts/land.mjs';
const CONFIG = '.git/config';

// The machine's own Git settings may hold a core.hooksPath. Each run gets a home folder made here:
// one with nothing in it, or one with a global core.hooksPath. Git 2.25 knows no GIT_CONFIG_GLOBAL.
const homes = mkdtempSync(join(tmpdir(), 'nakama-home-'));
after(() => rmSync(homes, { recursive: true, force: true }));
const HOME = join(homes, 'plain');
const GLOBAL_HOOKS = join(homes, 'global-hooks');
mkdirSync(HOME);
mkdirSync(GLOBAL_HOOKS);
writeFileSync(join(GLOBAL_HOOKS, '.gitconfig'), '[core]\n\thooksPath = /nowhere/global-hooks\n');

const at = (dir, path) => join(dir, path);
const text = (dir, path) => readFileSync(at(dir, path), 'utf8');
function put(dir, path, bytes) {
  mkdirSync(dirname(at(dir, path)), { recursive: true });
  writeFileSync(at(dir, path), bytes);
}
function scratch(t, files = {}) {
  const repo = createScratchRepo();
  t.after(repo.cleanup);
  for (const [path, bytes] of Object.entries(files)) put(repo.dir, path, bytes);
  return repo.dir;
}
function outside(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-outside-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const config = (dir, ...args) => execFileSync('git', ['-C', dir, 'config', '--local', ...args],
  { encoding: 'utf8', env: { ...process.env, HOME } });

// Every file, link, pipe and folder, the Git directory included. Git's index is only a cache.
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) return [path, readlinkSync(path)];
    return [path, entry.isFile() ? readFileSync(path, 'latin1') : entry.isDirectory() ? 'folder' : 'other'];
  }).sort(([a], [b]) => (a < b ? -1 : 1));
}

// Record even an attempted invocation, including a downloader that exits early.
function fakeBin(t, { harnesses } = {}) {
  const { binDir, cleanup } = createFakeBin(['git', 'node', 'herdr', 'npx'], { harnesses });
  writeFileSync(join(binDir, 'npx'), `#!/bin/sh\necho called >> "${binDir}/fetched"\nexit 78\n`);
  t.after(() => {
    try { assert.ok(!existsSync(join(binDir, 'fetched'))); }
    finally { cleanup(); }
  });
  return binDir;
}

// Starts a command in its own process group. One that hangs is killed whole, and then has no status.
async function start(command, env, onOutput = (_, stdin) => stdin.end()) {
  const child = spawn(command[0], command.slice(1), { detached: true, env: { ...process.env, XDG_CONFIG_HOME: '', SHELL: '/bin/sh', ...env } });
  const timer = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 40_000);
  let output = '';
  const take = (chunk) => {
    output += chunk;
    onOutput(output, child.stdin);
  };
  child.stdin.on('error', () => {}); // the run may end before it reads its input
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  onOutput('', child.stdin);
  const [status] = await once(child, 'close');
  clearTimeout(timer);
  return { status, output };
}

function run(t, dir, { args = [], home = HOME, harnesses, bin, skills = false } = {}) {
  return start(['/bin/bash', INSTALLER_PATH, ...(skills ? [] : ['--skip-skills']), ...args, dir],
    { HOME: home, PATH: bin ?? fakeBin(t, { harnesses }) });
}
async function install(t, dir, options) {
  const { status, output } = await run(t, dir, options);
  assert.equal(status, 0, output);
  return output;
}

// Refused: the path named, and nothing changed in the repo or outside it, also on a dry run.
async function refuses(t, dir, path, options = {}) {
  const folders = [dir, ...(options.away ? [options.away] : [])];
  const before = folders.map(snapshot);
  for (const extra of [[], ['--dry-run']]) {
    const { status, output } = await run(t, dir, { ...options, args: [...(options.args ?? []), ...extra] });
    assert.ok(status > 0, `status ${status}:\n${output}`);
    assert.ok(output.split('\n').some((line) => line.includes(`${path} (`)), `${path} is not named:\n${output}`);
    assert.match(output, /nothing was written/i);
    if (output.includes('(a link out of the repo')) {
      assert.match(output, /put a real copy in place of the link, or move what it leads to into the repo/);
    }
    assert.deepEqual(folders.map(snapshot), before);
  }
}

// Moves what is at `path` out of the repo and leaves a link to it.
function linkOut(dir, path, away) {
  renameSync(at(dir, path), join(away, 'shared'));
  symlinkSync(join(away, 'shared'), at(dir, path));
}

// The kit file as an older kit left it, so that this run updates it.
function outdate(dir, path) {
  put(dir, path, 'older kit text\n');
  const hash = execFileSync('git', ['-C', dir, 'hash-object', '--no-filters', at(dir, path)], { encoding: 'utf8' }).trim();
  const lines = text(dir, MANIFEST).split('\n').map((line) => (line.endsWith(` ${path}`) ? `${hash} ${path}` : line));
  assert.ok(lines.includes(`${hash} ${path}`));
  put(dir, MANIFEST, lines.join('\n'));
}

const addCommit = (dir) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
  'commit', '-q', '--allow-empty', '-m', 'first'], { env: { ...process.env, HOME } });

// A repo whose .git is a file, with the Git directory all its worktrees share. The other kind, a separate
// Git directory, is refused for its layout before any file is looked at (v1 263).
const GIT_FILES = {
  'a linked worktree': (t) => {
    const main = scratch(t);
    addCommit(main);
    const dir = join(outside(t), 'tree');
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', dir], { stdio: 'pipe' });
    return [dir, at(main, '.git')];
  },
};

const both = { concurrency: 4 };

describe('a write that lands outside the repo', both, () => {
  for (const [path, bytes] of [[MANIFEST, 'mine\n'], [VERSION, '0.0.1\n'], [SETTINGS, '{}\n'], ['AGENTS.md', '# Mine\n']]) {
    it(`refuses a linked ${path}`, async (t) => {
      const [dir, away] = [scratch(t, { [path]: bytes }), outside(t)];
      linkOut(dir, path, away);
      await refuses(t, dir, path, { away });
    });
  }

  it('refuses a linked .herdr-nakama folder', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    symlinkSync(away, at(dir, '.herdr-nakama'));
    await refuses(t, dir, MANIFEST, { away });
  });

  for (const link of [KIT_FILE, 'scripts']) {
    it(`refuses a kit file to update through a linked ${link}`, async (t) => {
      const [dir, away] = [scratch(t), outside(t)];
      await install(t, dir);
      outdate(dir, KIT_FILE);
      linkOut(dir, link, away);
      await refuses(t, dir, KIT_FILE, { away });
    });
  }

  // Both ways out that the message names.
  for (const way of ['a real copy in place of the link', 'the file moved into the repo']) {
    it(`goes on after a stop at a linked kit file with ${way}`, async (t) => {
      const [dir, away] = [scratch(t), outside(t)];
      await install(t, dir);
      outdate(dir, KIT_FILE);
      linkOut(dir, KIT_FILE, away);
      assert.ok((await run(t, dir)).status > 0);
      const old = text(dir, KIT_FILE);
      unlinkSync(at(dir, KIT_FILE));
      if (way.startsWith('a real')) put(dir, KIT_FILE, old);
      else {
        put(dir, 'shared/land.mjs', old);
        symlinkSync('../shared/land.mjs', at(dir, KIT_FILE));
      }
      await install(t, dir);
      assert.equal(text(dir, KIT_FILE), text(REPO_ROOT, `kit/${KIT_FILE}`));
    });
  }

  it('makes no folder for the kit skills outside the repo when it has none to write', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    for (const skill of readdirSync(at(REPO_ROOT, 'kit/skills'))) put(dir, `.claude/skills/${skill}/SKILL.md`, 'mine\n');
    symlinkSync(away, at(dir, '.agents'));
    await install(t, dir, { skills: true });
    assert.deepEqual(snapshot(away), []);
  });

  it('refuses a linked .git/config that gets the hooks path', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    linkOut(dir, CONFIG, away);
    await refuses(t, dir, CONFIG, { away });
  });

  // The copies of what a run replaces go into the Git directory, and the section is replaced without --force.
  it('refuses a folder for the copies that is linked out', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    await install(t, dir);
    put(dir, 'AGENTS.md', text(dir, 'AGENTS.md').replace('<!-- herdr-nakama:end -->', 'my rule\n<!-- herdr-nakama:end -->'));
    symlinkSync(away, at(dir, '.git/nakama-replaced'));
    await refuses(t, dir, '.git/nakama-replaced', { away });
  });

  it('refuses a linked skills folder and lock only for the skills it writes', async (t) => {
    const [dir, away] = [scratch(t, { 'skills-lock.json': '{}\n' }), outside(t)];
    linkOut(dir, 'skills-lock.json', away);
    const before = [snapshot(dir), snapshot(away)];
    for (const args of [[], ['--dry-run']]) {
      const { status, output } = await run(t, dir, { skills: true, args: ['--install-matt-skills', ...args] });
      assert.equal(status, 1);
      assert.match(output, /^Error: unknown option: --install-matt-skills/);
      assert.deepEqual([snapshot(dir), snapshot(away)], before);
    }
    symlinkSync(away, at(dir, '.agents'));
    await refuses(t, dir, '.agents/skills/navigator', { away, skills: true });
  });

  // The file is in the repo, but the records replace the whole of it.
  it("refuses a record linked to one of the user's files", async (t) => {
    const dir = scratch(t, { 'README.md': '# Mine\n', '.herdr-nakama/x': '' });
    symlinkSync('../README.md', at(dir, MANIFEST));
    await refuses(t, dir, MANIFEST);
  });
});

describe('two writes that land in one file', both, () => {
  it('refuses two linked adapter folders', async (t) => {
    const dir = scratch(t);
    mkdirSync(at(dir, 'docs/agents/adapters/grok-build'), { recursive: true });
    symlinkSync('grok-build', at(dir, 'docs/agents/adapters/codex'));
    await refuses(t, dir, 'docs/agents/adapters/grok-build/adapter.json');
  });

  // Only codex/adapter.json is written there, over the other adapter's own file.
  it('refuses to replace a kit file it leaves alone, under another name', async (t) => {
    const dir = scratch(t);
    await install(t, dir);
    rmSync(at(dir, 'docs/agents/adapters/codex'), { recursive: true });
    symlinkSync('grok-build', at(dir, 'docs/agents/adapters/codex'));
    await refuses(t, dir, 'docs/agents/adapters/codex/adapter.json', { args: ['--force'] });
  });

  for (const settings of ['{}\n', undefined]) {
    it(`refuses AGENTS.md linked to the settings, ${settings ? 'to be merged' : 'already merged'}`, async (t) => {
      const dir = scratch(t, settings ? { [SETTINGS]: settings } : {});
      if (!settings) {
        await install(t, dir);
        unlinkSync(at(dir, 'AGENTS.md'));
      }
      symlinkSync(SETTINGS, at(dir, 'AGENTS.md'));
      await refuses(t, dir, 'AGENTS.md');
    });
  }

  // The run leaves each of these files alone, so none is in its list of writes.
  for (const [path, bytes] of [[STAFFING, undefined], ['.nakama.conf', 'stage=solo\n'], [HABITS, 'My habits.\n']]) {
    it(`refuses AGENTS.md linked to a ${path} it keeps`, async (t) => {
      const dir = scratch(t, bytes ? { [path]: bytes } : {});
      if (!bytes) {
        await install(t, dir);
        unlinkSync(at(dir, 'AGENTS.md'));
      }
      symlinkSync(path, at(dir, 'AGENTS.md'));
      await refuses(t, dir, 'AGENTS.md');
    });
  }

  it('refuses AGENTS.md linked into the Git directory', async (t) => {
    const dir = scratch(t);
    config(dir, 'core.hooksPath', 'my/hooks');
    symlinkSync(CONFIG, at(dir, 'AGENTS.md'));
    await refuses(t, dir, 'AGENTS.md');
  });

  // Claude Code is not in this crew, so the run does not write its settings.
  it('refuses AGENTS.md linked to the settings of a harness outside the crew', async (t) => {
    const dir = scratch(t, { [SETTINGS]: '{"a":1}\n' });
    symlinkSync(SETTINGS, at(dir, 'AGENTS.md'));
    await refuses(t, dir, 'AGENTS.md', { harnesses: ['codex'], args: ['--builder', 'codex:gpt-5', '--reviewer', 'codex:gpt-5'] });
  });

  // install.sh names the settings files by hand, so a new adapter's must be added there.
  it("protects every adapter's settings file", () => {
    const owned = text(REPO_ROOT, 'install.sh').match(/^owned=\((.+)\)$/m)?.[1].split(' ') ?? [];
    const targets = readdirSync(at(REPO_ROOT, 'kit/adapters'))
      .map((name) => at(REPO_ROOT, `kit/adapters/${name}/adapter.json`)).filter((file) => existsSync(file))
      .map((file) => JSON.parse(readFileSync(file, 'utf8')).settings?.target).filter(Boolean);
    assert.ok(targets.includes(SETTINGS));
    assert.deepEqual(targets.filter((target) => !owned.includes(target)), []);
  });

  const gitFiles = {
    ...GIT_FILES,
    'a worktree inside the Git directory': (t) => {
      const main = scratch(t);
      addCommit(main);
      const dir = at(main, '.git/tree');
      execFileSync('git', ['-C', main, 'worktree', 'add', '-q', dir], { stdio: 'pipe' });
      return [dir, at(main, '.git')];
    },
  };
  for (const [name, make] of Object.entries(gitFiles)) {
    for (const file of ['AGENTS.md', 'CLAUDE.md']) {
      it(`refuses ${file} linked to the .git file of ${name}`, async (t) => {
        const [dir, away] = make(t);
        symlinkSync('.git', at(dir, file));
        await refuses(t, dir, file, { away });
      });
    }
  }

  // Guards against a check that is too strict; v1 passed.
  it('installs in a worktree that lies inside the Git directory', async (t) => {
    const main = scratch(t);
    addCommit(main);
    const dir = at(main, '.git/tree');
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', dir], { stdio: 'pipe' });
    await install(t, dir);
    assert.ok(existsSync(at(dir, HABITS)));
  });

  it('refuses two kit files that are one file by a hard link', async (t) => {
    const dir = scratch(t);
    await install(t, dir);
    const other = 'scripts/dispatch.mjs';
    outdate(dir, KIT_FILE);
    outdate(dir, other);
    unlinkSync(at(dir, other));
    linkSync(at(dir, KIT_FILE), at(dir, other));
    await refuses(t, dir, KIT_FILE);
  });
});

describe('a link at a path this run does not write', both, () => {
  // Guards against a fault of the unlanded branch v1-261; v1 passed.
  it('stops nothing at .git/config beside an active hook', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    config(dir, 'core.hooksPath', 'my/hooks');
    linkOut(dir, CONFIG, away);
    const before = readFileSync(join(away, 'shared'), 'utf8');
    await install(t, dir);
    assert.equal(readFileSync(join(away, 'shared'), 'utf8'), before);
    assert.equal(readlinkSync(at(dir, CONFIG)), join(away, 'shared'));
  });

  // Also guards the branch: a global path is an active hook too.
  it('stops nothing at .git/config beside a global core.hooksPath', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    linkOut(dir, CONFIG, away);
    const before = readFileSync(join(away, 'shared'), 'utf8');
    assert.match(await install(t, dir, { home: GLOBAL_HOOKS }), /already \/nowhere\/global-hooks/);
    assert.equal(readFileSync(join(away, 'shared'), 'utf8'), before);
  });

  // The first two guard against the branch; a broken link or a folder stopped v1.
  for (const [name, block] of Object.entries({
    'a link out': (dir, away) => { put(dir, 'skills-lock.json', '{}\n'); linkOut(dir, 'skills-lock.json', away); },
    'a broken link': (dir) => symlinkSync('missing', at(dir, 'skills-lock.json')),
    'a folder': (dir) => mkdirSync(at(dir, 'skills-lock.json')),
  })) {
    it(`${name} stops nothing at skills-lock.json without the outside skills`, async (t) => {
      const [dir, away] = [scratch(t), outside(t)];
      block(dir, away);
      const before = snapshot(away);
      for (const args of [['--dry-run'], []]) await install(t, dir, { args, skills: true });
      assert.deepEqual(snapshot(away), before);
    });
  }

  // Guards against a list that holds more than the run writes; v1 passed.
  it('stops nothing on a rerun that changes nothing', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    await install(t, dir);
    for (const [i, path] of [MANIFEST, VERSION, SETTINGS, KIT_FILE, 'AGENTS.md'].entries()) {
      renameSync(at(dir, path), join(away, `${i}`));
      symlinkSync(join(away, `${i}`), at(dir, path));
    }
    const before = [snapshot(dir), snapshot(away)];
    assert.match(await install(t, dir), /^Nothing changed\.$/m);
    assert.deepEqual([snapshot(dir), snapshot(away)].map((s) => s.filter(([p]) => !/\/\.git\//.test(p))),
      before.map((s) => s.filter(([p]) => !/\/\.git\//.test(p))));
  });

  // v1 263: a worktree of such a repo cannot find the main checkout. The default target is a relative path.
  it('refuses in the current folder when .git itself is a link, and writes nothing', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    linkOut(dir, '.git', away);
    const command = ['/bin/sh', '-c', 'cd "$1" && exec /bin/bash "$2" --skip-skills', 'sh', dir, INSTALLER_PATH];
    const before = [snapshot(dir), snapshot(away)];
    const { status, output } = await start(command, { HOME, PATH: fakeBin(t) });
    assert.ok(status > 0, output);
    assert.match(output, /could not find its main checkout: \.git here is a link to .*Nothing was written[^]*git clone -- /);
    assert.deepEqual([snapshot(dir), snapshot(away)], before);
  });

  // Guards against a check that is too strict; v1 passed.
  it('installs through linked docs and .claude folders', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    for (const folder of ['docs', '.claude']) {
      mkdirSync(join(away, folder));
      symlinkSync(join(away, folder), at(dir, folder));
    }
    await install(t, dir, { skills: true });
    assert.ok(existsSync(join(away, HABITS)));
    assert.ok(existsSync(join(away, 'settings.json')) || existsSync(join(away, SETTINGS)));
    assert.match(await install(t, dir, { skills: true }), /^Nothing changed\.$/m);
  });
});

describe('links between folders of the repo', both, () => {
  // Guards against a check that is too strict; v1 passed.
  it('installs the skills through .agents/skills linked to a .claude that leads out', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    mkdirSync(join(away, 'skills'));
    symlinkSync(away, at(dir, '.claude'));
    mkdirSync(at(dir, '.agents'));
    symlinkSync('../.claude/skills', at(dir, '.agents/skills'));
    await install(t, dir, { skills: true });
    assert.ok(existsSync(join(away, 'skills/navigator/SKILL.md')));
  });

  // Guards the hook decision, which comes before scripts/hooks is made; v1 passed.
  it('knows its own hooks folder through links made before it', async (t) => {
    const dir = scratch(t);
    symlinkSync('scripts/hooks', at(dir, 'hooks'));
    symlinkSync(at(dir, 'hooks'), at(dir, 'more'));
    config(dir, 'core.hooksPath', 'more');
    for (const args of [['--dry-run'], [], []]) {
      assert.doesNotMatch(await install(t, dir, { args }), /not active|not checked|Not in force: the kit's pre-commit/);
    }
  });

  // Guards against following such a link for ever.
  it('ends when the hooks path is a link to itself', async (t) => {
    const dir = scratch(t);
    symlinkSync('hooks', at(dir, 'hooks'));
    config(dir, 'core.hooksPath', 'hooks');
    assert.match(await install(t, dir), /The kit pre-commit is not active/);
  });
});

// Runs the installer on a terminal. A step is [question, answer, what the user does meanwhile]. The
// questions may come in any order; one with a meanwhile must come.
async function onTerminal(t, dir, steps, { args = '', home = HOME, bin = fakeBin(t) } = {}) {
  // `script` gives the installer a terminal. BSD's refuses a socket as stdin, so cat feeds it.
  const terminal = process.platform === 'darwin'
    ? 'cat | /usr/bin/script -q /dev/null /bin/sh -c "$1"'
    : 'cat | /usr/bin/script -qec "$1" /dev/null';
  const pending = [...steps];
  let seen = 0;
  const result = await start(['/bin/sh', '-c', terminal, 'sh', `exec /bin/bash "$INSTALLER" ${args} "$TARGET"`],
    { HOME: home, PATH: bin, TERM: 'dumb', INSTALLER: INSTALLER_PATH, TARGET: dir }, (output, stdin) => {
      // `script` turns the end of its input into Ctrl-D, so it ends only when no more answers are read.
      if (/Done\. The kit is|nothing was written/i.test(output)) return void stdin.end();
      if (pending.length === 0) return void (output.length > seen && stdin.end());
      const next = pending.findIndex(([question]) => output.slice(seen).includes(question));
      if (next < 0) return;
      const [[, answer, meanwhile]] = pending.splice(next, 1);
      seen = output.length;
      meanwhile?.();
      stdin.write(answer);
    });
  assert.ok(pending.every(([, , meanwhile]) => !meanwhile), result.output);
  return result;
}

const BUILDER = 'builder (shipwright):';
const REVIEWER = 'reviewer (swordsman):';
const ANSWERS = { [BUILDER]: '\n', [REVIEWER]: '\n' };
const QUESTIONS = Object.keys(ANSWERS);
const stepsWith = (question, meanwhile) =>
  QUESTIONS.map((q) => [q, ANSWERS[q], q === question ? meanwhile : undefined]);

describe('what the user changes while a question waits', both, () => {
  for (const question of QUESTIONS) {
    it(`nothing is written yet at "${question}"`, async (t) => {
      const dir = scratch(t, { 'AGENTS.md': '# Mine\n' });
      const before = snapshot(dir);
      let then;
      const { status, output } = await onTerminal(t, dir, stepsWith(question, () => { then = snapshot(dir); }));
      assert.equal(status, 0, output);
      assert.deepEqual(then, before);
    });

    it(`keeps the user's files and hooks path at "${question}"`, async (t) => {
      const dir = scratch(t);
      config(dir, 'core.hooksPath', 'scripts/hooks'); // the kit's old value, which an install replaces
      const crew = text(REPO_ROOT, `kit/${STAFFING}`);
      const { status, output } = await onTerminal(t, dir, stepsWith(question, () => {
        put(dir, HABITS, 'My habits.\n');
        put(dir, STAFFING, crew);
        config(dir, 'core.hooksPath', 'my/hooks');
      }));
      assert.equal(status, 0, output);
      assert.equal(text(dir, HABITS), 'My habits.\n');
      assert.equal(text(dir, STAFFING), crew);
      assert.equal(config(dir, 'core.hooksPath'), 'my/hooks\n');
    });

    it(`keeps or copies edits to the kit's files at "${question}"`, async (t) => {
      const dir = scratch(t);
      await install(t, dir);
      unlinkSync(at(dir, STAFFING));
      outdate(dir, KIT_FILE);
      const doc = 'docs/agents/dispatch.md';
      appendFileSync(at(dir, doc), 'edited before\n');
      const { status, output } = await onTerminal(t, dir, stepsWith(question, () => {
        for (const path of [KIT_FILE, doc]) appendFileSync(at(dir, path), 'mine\n');
        put(dir, 'AGENTS.md', text(dir, 'AGENTS.md').replace('<!-- herdr-nakama:end -->', 'my rule\n<!-- herdr-nakama:end -->'));
      }), { args: '--force' });
      assert.equal(status, 0, output);
      const place = at(dir, '.git/nakama-replaced');
      const [folder] = readdirSync(place);
      for (const path of [KIT_FILE, doc]) assert.match(text(join(place, folder), path), /\nmine\n$/);
      assert.match(text(join(place, folder), 'AGENTS.md'), /my rule/);
    });
  }

  it('stops when a staffing file it would keep is removed just after crew selection', async (t) => {
    const dir = scratch(t);
    await install(t, dir);
    outdate(dir, KIT_FILE);
    // Existing staffing suppresses both prompts. Pause after --ask returns its decision.
    const bin = fakeBin(t);
    const node = realpathSync(join(bin, 'node'));
    unlinkSync(join(bin, 'node'));
    writeFileSync(join(bin, 'node'), `#!/bin/sh
case "$*" in *install-adapters.mjs*" --ask"*)
  "${node}" "$@" || exit 1
  echo 'crew selected' >&2
  read -r answer
  exit 0 ;;
esac
exec "${node}" "$@"\n`, { mode: 0o755 });
    let before;
    const { status, output } = await onTerminal(t, dir, [['crew selected', '\n', () => {
      unlinkSync(at(dir, STAFFING));
      before = snapshot(dir);
    }]], { bin });
    assert.ok(status > 0, output);
    assert.match(output, /staffing\.json was removed[^]*Nothing was written/);
    assert.deepEqual(snapshot(dir), before);
  });

  for (const question of QUESTIONS) {
    it(`stops when a newer kit is installed at "${question}"`, async (t) => {
      const dir = scratch(t);
      await install(t, dir);
      unlinkSync(at(dir, STAFFING));
      let before;
      const { status, output } = await onTerminal(t, dir, stepsWith(question, () => {
        outdate(dir, KIT_FILE);
        put(dir, VERSION, '99.0.0\n');
        before = snapshot(dir);
      }));
      assert.ok(status > 0, output);
      assert.match(output, /this repo has kit 99\.0\.0 [^]*downgrade\. Nothing was written/);
      assert.deepEqual(snapshot(dir), before);
    });
  }

  it('does not refuse a linked skills-lock.json on a dry run, and omits it', async (t) => {
    const [dir, away] = [scratch(t, { 'skills-lock.json': '{}\n' }), outside(t)];
    linkOut(dir, 'skills-lock.json', away);
    const { status, output } = await onTerminal(t, dir, stepsWith(), { args: '--dry-run' });
    assert.equal(status, 0, output);
    assert.doesNotMatch(output, /^ {2}skills-lock\.json\r?$/m);
  });

  // Guards the closing check of the step that writes the crew, now apart from the question.
  it('does not say Done when the crew is not written', async (t) => {
    const dir = scratch(t);
    const bin = fakeBin(t);
    const node = realpathSync(join(bin, 'node'));
    unlinkSync(join(bin, 'node'));
    writeFileSync(join(bin, 'node'), `#!/bin/sh
case "$*" in *" --dry-run") ;; *install-adapters.mjs*" --setup "*) exit 0 ;; esac
exec '${node}' "$@"\n`, { mode: 0o755 });
    const { status, output } = await run(t, dir, { bin });
    assert.ok(status > 0, output);
    assert.match(output, /Not in place: .*docs\/agents\/staffing\.json/);
  });

  it('refuses a link the user makes at the last question', async (t) => {
    const [dir, away] = [scratch(t), outside(t)];
    config(dir, 'core.hooksPath', 'my/hooks');
    let before;
    const { status, output } = await onTerminal(t, dir, stepsWith(REVIEWER, () => {
      config(dir, '--unset', 'core.hooksPath');
      linkOut(dir, CONFIG, away);
      before = [snapshot(dir), snapshot(away)];
    }));
    assert.ok(status > 0, output);
    assert.match(output, /\.git\/config \(a link out of the repo/);
    assert.deepEqual([snapshot(dir), snapshot(away)], before);
  });

  it('leaves outside skills alone across the last crew question', async (t) => {
    const dir = scratch(t, { '.agents/skills/wizard/SKILL.md': 'mine\n' });
    const bin = fakeBin(t);
    const steps = stepsWith(REVIEWER, () => {
      rmSync(at(dir, '.agents/skills/wizard'), { recursive: true });
      put(dir, '.agents/skills/triage/SKILL.md', 'mine\n');
    });
    const { status, output } = await onTerminal(t, dir, steps, { bin });
    assert.equal(status, 0, output);
    assert.doesNotMatch(output, /Matt Pocock's skills:|\[y\/N\]|--install-matt-skills/);
    assert.ok(!existsSync(join(bin, 'fetched')));
    assert.ok(!existsSync(at(dir, '.agents/skills/wizard')));
    assert.equal(text(dir, '.agents/skills/triage/SKILL.md'), 'mine\n');
  });
});

describe('a named pipe at a path the installer reads', both, () => {
  const pipe = (dir, path) => {
    mkdirSync(dirname(at(dir, path)), { recursive: true });
    rmSync(at(dir, path), { force: true });
    execFileSync('mkfifo', [at(dir, path)]);
  };
  // v1 hung at most of the ones Git opens and took the others for plain files. The rest, from the
  // manifest on, guard against a hang; v1 refused them.
  for (const path of [CONFIG, '.git/HEAD', '.git/index', '.git/packed-refs', '.git/info/exclude', '.git/machine-overlay.json',
    '.gitignore', '.gitattributes', MANIFEST, VERSION, STAFFING, SETTINGS, HABITS, KIT_FILE, '.nakama.conf',
    'scripts/hooks/pre-commit.mjs', 'AGENTS.md', 'CLAUDE.md', 'AGENTS.override.md', '.agents/skills/navigator/SKILL.md',
    '.claude/skills/navigator/SKILL.md']) {
    it(`is refused at ${path}, and the run ends`, async (t) => {
      const dir = scratch(t);
      pipe(dir, path);
      for (const args of [[], ['--dry-run']]) {
        const { status, output } = await run(t, dir, { args, skills: path.includes('/skills/') });
        assert.ok(status > 0, `status ${status}:\n${output}`);
        assert.ok(output.includes(path), output);
        assert.match(output, /nothing was written/i);
        assert.ok(!existsSync(at(dir, 'docs/agents/workflow.md')));
      }
    });
  }

  // The staffing check reads this file, and only when there is a staffing file: on a rerun.
  for (const [name, make] of Object.entries(GIT_FILES)) {
    it(`is refused at the machine overlay on a rerun in ${name}`, async (t) => {
      const [dir, away] = make(t);
      await install(t, dir);
      pipe(away, 'machine-overlay.json');
      await refuses(t, dir, 'machine-overlay.json', { away });
    });
  }

  it("is refused at the main checkout's .nakama.conf in a linked worktree", async (t) => {
    const [main, away] = [scratch(t), outside(t)];
    addCommit(main);
    await install(t, main);
    const dir = join(away, 'tree');
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', dir], { stdio: 'pipe' });
    pipe(main, '.nakama.conf');
    await refuses(t, dir, '.nakama.conf');
  });

  // Guards against the branch: the crew question read the file before the file checks.
  for (const when of ['before the run', 'at the last question']) {
    it(`is refused at the staffing file on a terminal, made ${when}`, async (t) => {
      const dir = scratch(t);
      const make = () => pipe(dir, STAFFING);
      if (when === 'before the run') make();
      const { status, output } = await onTerminal(t, dir, stepsWith(REVIEWER, when === 'before the run' ? undefined : make));
      assert.ok(status > 0, `status ${status}:\n${output}`);
      assert.match(output, /nothing was written/i);
      assert.ok(output.includes(STAFFING), output);
    });
  }
});
