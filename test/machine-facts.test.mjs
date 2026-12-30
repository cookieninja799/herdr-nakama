import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// Onboarding 06: the machine facts command. Read-only and stdout only: every run
// happens in scratch folders with a stand-in PATH, HOME and cwd, and the test shows
// the folders are byte-for-byte the same afterwards. Nothing here names a real
// machine: the fake names below are made-up stand-ins, never real hostnames,
// users or paths.

const MACHINE_FACTS_CLI = join(REPO_ROOT, 'kit', 'scripts', 'machine-facts.mjs');
const ADAPTERS_DIR = join(REPO_ROOT, 'kit', 'adapters');

// The harnesses the kit knows, read from the adapters folder: each entry pairs
// the FOLDER name (what the command prints) with the PROGRAM that folder starts
// (start.command from its adapter.json, what the command must look up on the PATH).
// This test never hard-codes a program name. A folder whose adapter.json is
// missing, unreadable or has no string start.command is skipped, as the command
// skips it too.
function knownHarnesses() {
  return readdirSync(ADAPTERS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      try {
        const parsed = JSON.parse(
          readFileSync(join(ADAPTERS_DIR, e.name, 'adapter.json'), 'utf8'),
        );
        const program = parsed?.start?.command;
        if (typeof program === 'string' && program) {
          return { folder: e.name, program };
        }
      } catch {
        // Unreadable adapter.json: skip.
      }
      return null;
    })
    .filter(Boolean)
    .sort((a, b) => (a.folder < b.folder ? -1 : 1));
}

// One scratch folder per run, removed after. Returns the folder plus a cleanup.
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-facts-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// A stand-in PATH: one folder holding small executable shell scripts. `output` is
// what the script prints when run; for node and git it stands in for --version.
function standIn(binDir, name, output) {
  const file = join(binDir, name);
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
  chmodSync(file, 0o755);
  return file;
}

// Make a folder (and any parents) if absent.
function mkdirAll(dirs) {
  for (const d of dirs) mkdirSync(d, { recursive: true });
}

// A full recursive snapshot of a folder: every entry path and every file's bytes,
// so a run that wrote anything (even an unchanged-looking file) is caught.
function snapshot(dir) {
  const out = [];
  const walk = (d, base) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        walk(join(d, e.name), rel);
      } else {
        out.push(`${rel} ${readFileSync(join(d, e.name)).toString('base64')}`);
      }
    }
  };
  walk(dir, '');
  return out;
}

// One run of the command in a scratch folder: cwd and HOME are the scratch folder,
// PATH is the stand-in folder. Returns the run result.
function runFacts({ cwd, home, pathDir, nodeArgs = [] }) {
  return spawnSync(process.execPath, [...nodeArgs, MACHINE_FACTS_CLI], {
    cwd,
    encoding: 'utf8',
    env: { PATH: pathDir, HOME: home },
  });
}

describe('machine facts command (onboarding 06)', () => {
  it('prints one line per runtime and harness found on the PATH and none for one not found', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    const runDir = join(work.dir, 'run');
    const homeDir = join(work.dir, 'home');
    mkdirAll([bin, runDir, homeDir]);

    // Stand-ins for the runtimes: fake versions, so the test proves the command
    // asked the stand-in node and git on the PATH, not the real machine's.
    standIn(bin, 'node', 'v9.9.9');
    standIn(bin, 'git', 'git version 9.9.9 (stand-in)');

    // Stand-ins named after the PROGRAMS the adapters start (claude, grok, ...),
    // for every harness except the last one, plus herdr. The absent harness must
    // get no line. Named after the programs, not the folders, so a command that
    // looked the folder names up on the PATH fails here.
    const harnesses = knownHarnesses();
    assert.ok(harnesses.length > 0, 'the kit knows at least one harness');
    const absent = harnesses[harnesses.length - 1];
    for (const h of harnesses.slice(0, -1)) standIn(bin, h.program, 'ok');
    standIn(bin, 'herdr', 'ok');

    const before = snapshot(work.dir);
    const res = runFacts({ cwd: runDir, home: homeDir, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    const out = res.stdout;

    // OS family: one of the three, nothing finer.
    assert.match(out, /^- OS: (?:Linux|macOS|Windows)$/m);
    // Runtimes, with the stand-in versions: proves the PATH was honoured.
    assert.match(out, /^- Runtime: node 9\.9\.9$/m);
    assert.match(out, /^- Runtime: git 9\.9\.9 \(stand-in\)$/m);
    // One line per harness found, printed with the FOLDER name, none for the one
    // whose program is not on the PATH.
    for (const h of harnesses.slice(0, -1)) {
      assert.match(out, new RegExp(`^- Harness: ${h.folder}$`, 'm'), `missing line for ${h.folder}`);
    }
    assert.doesNotMatch(
      out,
      new RegExp(`^- Harness: ${absent.folder}$`, 'm'),
      `the absent harness ${absent.folder} must get no line`,
    );
    // Herdr found.
    assert.match(out, /^- Herdr: found$/m);
    // Nothing else on a line: every line is one of the four shapes above.
    for (const line of out.trimEnd().split('\n')) {
      assert.match(line, /^- (?:OS|Runtime|Harness|Herdr): /, `unexpected line: ${line}`);
    }
    assert.deepEqual(snapshot(work.dir), before, 'the run must write nothing');
  });

  it('prints the versions where a child process gets EPERM unless its stdin is ignored', (t) => {
    // Stands in for the Codex build sandbox: the program runs and exits 0,
    // but spawnSync also reports EPERM when it had to open a stdin for the child.
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    mkdirAll([bin]);
    standIn(bin, 'node', 'v9.9.9');
    standIn(bin, 'git', 'git version 9.9.9');
    const preload = join(work.dir, 'eperm.mjs');
    writeFileSync(preload, `import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const real = cp.spawnSync;
cp.spawnSync = (file, args, options = {}) => {
  const res = real(file, args, options);
  const stdin = Array.isArray(options.stdio) ? options.stdio[0] : options.stdio;
  if (stdin !== 'ignore') res.error = Object.assign(new Error('spawnSync EPERM'), { code: 'EPERM' });
  return res;
};
syncBuiltinESMExports();
`);
    const res = runFacts({ cwd: bin, home: bin, pathDir: bin, nodeArgs: ['--import', pathToFileURL(preload).href] });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /^- Runtime: node 9\.9\.9$/m);
    assert.match(res.stdout, /^- Runtime: git 9\.9\.9$/m);
  });

  it('prints no harness line for a stand-in named after a FOLDER whose program differs', (t) => {
    // The fault the old code had: a stand-in named after the folder (claude-code)
    // alone must give NO harness line, because the program on the PATH is what
    // counts (claude), not the folder.
    const mismatched = knownHarnesses().find((h) => h.program !== h.folder);
    assert.ok(
      mismatched,
      'the kit has an adapter whose program differs from its folder name (claude-code: claude)',
    );
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    mkdirAll([bin]);
    standIn(bin, mismatched.folder, 'ok');
    const res = runFacts({ cwd: bin, home: bin, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.doesNotMatch(
      res.stdout,
      /^- Harness: /m,
      `a stand-in named after the folder ${mismatched.folder} must not give a harness line`,
    );
  });

  it('says a harness is hidden when its link points where nothing can be read, and skips one that cannot run', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    mkdirAll([bin]);
    const [hidden, plain] = knownHarnesses();
    symlinkSync(join(work.dir, 'unseen-target'), join(bin, hidden.program));
    writeFileSync(join(bin, plain.program), '', { mode: 0o644 });
    const res = runFacts({ cwd: bin, home: bin, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, new RegExp(`^- Harness: ${hidden.folder} \\(hidden: .*cannot be read from this session\\)$`, 'm'));
    assert.doesNotMatch(res.stdout, new RegExp(`^- Harness: ${plain.folder}\\b`, 'm'));
    assert.ok(!res.stdout.includes(work.dir), 'no path is printed');
  });

  it('prints no runtime, harness or Herdr line when the PATH holds none', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    mkdirAll([bin]);
    const res = runFacts({ cwd: bin, home: bin, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /^- OS: (?:Linux|macOS|Windows)$/m);
    assert.doesNotMatch(res.stdout, /Runtime|Harness|Herdr/);
  });

  it('never prints the hostname, the user name, the home path, an address or any path', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    mkdirAll([bin]);
    standIn(bin, 'node', 'v9.9.9');
    standIn(bin, 'git', 'git version 9.9.9');
    const res = runFacts({ cwd: bin, home: bin, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    const out = res.stdout;
    const host = hostname();
    const user = userInfo().username;
    const home = homedir();
    if (host) assert.ok(!out.includes(host), 'the hostname must not appear');
    if (user) assert.ok(!out.includes(user), 'the user name must not appear');
    if (home) assert.ok(!out.includes(home), 'the home path must not appear');
    // The scratch HOME of this run, set as HOME, must not appear either.
    assert.ok(!out.includes(bin), 'the stand-in folder path must not appear');
    // No address: no dotted-quad anywhere in the output.
    assert.doesNotMatch(out, /\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  });

  it('writes no file anywhere: the run folder and the scratch HOME stay byte-for-byte the same', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    const homeDir = join(work.dir, 'home');
    mkdirAll([bin, homeDir]);
    standIn(bin, 'node', 'v9.9.9');
    standIn(bin, 'herdr', 'ok');
    for (const d of [bin, homeDir]) writeFileSync(join(d, '.keep'), 'x');
    const homeBefore = snapshot(homeDir);
    const allBefore = snapshot(work.dir);
    const res = runFacts({ cwd: homeDir, home: homeDir, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.equal(res.stderr, '', 'nothing on stderr');
    assert.deepEqual(snapshot(homeDir), homeBefore, 'the scratch HOME must be unchanged');
    assert.deepEqual(snapshot(work.dir), allBefore, 'every scratch folder must be unchanged');
  });
});