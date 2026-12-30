import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { LANES } from '../kit/scripts/reconcile.mjs';

// crew-visibility 11: the sidebar tokens command. Read-only and stdout only: every
// run happens in scratch folders with a stand-in PATH, HOME and cwd, and the test
// shows the folders are byte-for-byte the same afterwards. Nothing here names a
// real machine: the stand-in names below are made-up stand-ins, never real
// hostnames, users or paths.

const SIDEBAR_CLI = join(REPO_ROOT, 'kit', 'scripts', 'crew-sidebar.mjs');

// One scratch folder per run, removed after.
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-sidebar-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// A stand-in PATH entry: one folder holding a small executable `herdr` shell script
// that prints `output`. The script is the stand-in for the real Herdr program only.
function standInHerdr(binDir, output) {
  const file = join(binDir, 'herdr');
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
  chmodSync(file, 0o755);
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

// One run of the command: cwd and HOME are scratch folders, PATH is the stand-in
// folder. Returns the run result.
function runSidebar({ cwd, home, pathDir }) {
  return spawnSync(process.execPath, [SIDEBAR_CLI], {
    cwd,
    encoding: 'utf8',
    env: { PATH: pathDir, HOME: home },
  });
}

// The tokens a row entry may name: only the built-in Agent tokens.
const ALLOWED_TOKENS = new Set([
  'state_icon', 'state_text', 'machine', 'workspace', 'tab', 'pane', 'agent',
  'terminal_title', 'terminal_title_stripped',
]);

// Hand-rolled parse of the printed `rows` value: an array of arrays whose entries
// are plain quoted strings, nothing else. Throws on any other shape (an inline
// table, a bare name, an unquoted word), so a mutated section fails here.
function parseQuotedArrays(text) {
  const src = text.trim();
  const skipSpace = (from) => {
    while (from < src.length && (src[from] === ' ' || src[from] === '\t')) from += 1;
    return from;
  };
  const arrays = [];
  let i = skipSpace(0);
  if (src[i] !== '[') {
    throw new Error(`rows must be an array of arrays, found: ${src[i] ?? 'end of value'}`);
  }
  i += 1; // past the outer array's opening bracket
  for (;;) {
    i = skipSpace(i);
    if (i >= src.length) throw new Error('unterminated rows value: missing outer ]');
    if (src[i] === ']') { i += 1; break; } // the outer array closes here
    if (src[i] !== '[') {
      throw new Error(`row entries must be arrays of quoted strings, found: ${src[i]}`);
    }
    i += 1; // into one inner array
    const entries = [];
    for (;;) {
      i = skipSpace(i);
      if (src[i] === ']') { i += 1; break; } // this inner array ends empty or here
      if (src[i] !== '"') {
        throw new Error(`row entries must be quoted strings, found: ${src[i] ?? 'end of value'}`);
      }
      const end = src.indexOf('"', i + 1);
      if (end === -1) throw new Error('unterminated string in rows');
      entries.push(src.slice(i + 1, end));
      i = skipSpace(end + 1);
      if (src[i] === ']') { i += 1; break; }
      if (src[i] !== ',') {
        throw new Error(`unexpected character in row: ${src[i] ?? 'end of value'}`);
      }
      i += 1; // past the comma to the next entry
    }
    arrays.push(entries);
    i = skipSpace(i);
    if (src[i] === ',') i += 1;
  }
  i = skipSpace(i);
  if (i < src.length) {
    throw new Error(`unexpected trailing text in rows value: ${src.slice(i)}`);
  }
  return arrays;
}

// The plain-rows check on printed output: find the `[ui.sidebar.agents]` section,
// then assert (a) its keys are `rows` plus `row_gap`/`rows_by_agent` only if
// printed, (b) `rows` is an array of arrays of plain quoted strings from
// ALLOWED_TOKENS, and (c) no `{` or `}` on any non-comment section line and no
// `rules` key anywhere in the section. Throws on any violation.
function assertPlainSidebarSection(out) {
  const lines = out.split('\n');
  const start = lines.findIndex((l) => l.trim() === '[ui.sidebar.agents]');
  assert.notEqual(start, -1, 'must print the [ui.sidebar.agents] section');
  const section = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i])) break; // a following section ends this one
    section.push(lines[i]);
  }
  const code = section.filter((l) => !l.trim().startsWith('#'));
  // (c) no inline tables and no rules key on any non-comment section line.
  for (const l of code) {
    assert.ok(
      !l.includes('{') && !l.includes('}'),
      `no inline table allowed in the section, found: ${l}`,
    );
    const key = /^\s*([A-Za-z0-9_]+)\s*=/.exec(l);
    if (key) {
      assert.notEqual(key[1], 'rules', `no rules key allowed, found: ${l}`);
    }
  }
  // (a) the only keys are rows, plus row_gap/rows_by_agent only if printed.
  const allowedKeys = new Set(['rows', 'row_gap', 'rows_by_agent']);
  let rowsValue = null;
  for (const l of code) {
    const key = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(l);
    if (!key) {
      assert.equal(l.trim(), '', `section may hold only comments and key = value lines, found: ${l}`);
      continue;
    }
    assert.ok(allowedKeys.has(key[1]), `unexpected key in the section: ${key[1]}`);
    if (key[1] === 'rows') {
      assert.equal(rowsValue, null, 'rows printed more than once');
      rowsValue = key[2];
    }
  }
  assert.notEqual(rowsValue, null, 'must print a rows key');
  // (b) rows is an array of arrays of plain quoted strings from the token list.
  const rows = parseQuotedArrays(rowsValue);
  assert.ok(rows.length > 0, 'rows must hold at least one row');
  for (const row of rows) {
    assert.ok(Array.isArray(row), 'each row must be an array');
    for (const tok of row) {
      assert.ok(ALLOWED_TOKENS.has(tok), `unknown token in rows: ${tok}`);
    }
  }
}

// Mutations for the mutation check below, each returning text fed to the same
// assertPlainSidebarSection helper. Mutation 1 puts an inline table where a row
// entry goes; mutation 2 prints an extra rules key.
const mutateWithInlineTable = (out) =>
  out.replace('rows = [', 'rows = [{ token = "state_icon" }, [');
const mutateWithRulesKey = (out) => out.replace('rows = [', 'rules = []\nrows = [');

describe('sidebar tokens command (crew-visibility 11)', () => {
  it('prints the does-not-edit statement and one comment per lane from LANES', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    const runDir = join(work.dir, 'run');
    const homeDir = join(work.dir, 'home');
    mkdirAll([bin, runDir, homeDir]);
    standInHerdr(bin, 'herdr 0.9.5');

    const res = runSidebar({ cwd: runDir, home: homeDir, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    const out = res.stdout;

    // It says it does not edit the Herdr config, and that it writes no file.
    assert.match(out, /does not edit the Herdr config/, 'must state it does not edit the config');
    assert.match(out, /writes no file/, 'must state it writes no file');
    // One comment line per board lane, read from the reconciler's LANES: never a
    // second hard-coded list here.
    for (const lane of LANES) {
      assert.match(out, new RegExp(`^#\\s+${lane}\\b.*$`, 'm'), `missing comment for lane ${lane}`);
    }
    // The lanes cannot select rows: the output says so in a comment.
    assert.match(out, /^#.*cannot select.*row/m, 'must say lanes cannot select rows');
    // The printed [ui.sidebar.agents] section holds only plain token strings:
    // no inline table, no rules key, only the allowed keys.
    assertPlainSidebarSection(out);
  });

  it('the plain-section check is red-checked: an inline table row and a rules key both fail', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    mkdirAll([bin]);
    standInHerdr(bin, 'herdr 0.9.5');
    const res = runSidebar({ cwd: bin, home: bin, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    // The real, untouched output passes the check.
    assertPlainSidebarSection(res.stdout);

    // Mutation 1: an inline table as a row entry must fail the same check.
    const mutated1 = mutateWithInlineTable(res.stdout);
    assert.notEqual(mutated1, res.stdout, 'mutation 1 must change the printed text');
    assert.throws(
      () => assertPlainSidebarSection(mutated1),
      /inline table/,
      'an inline table row entry must fail the section check',
    );

    // Mutation 2: an extra rules key must fail the same check.
    const mutated2 = mutateWithRulesKey(res.stdout);
    assert.notEqual(mutated2, res.stdout, 'mutation 2 must change the printed text');
    assert.throws(
      () => assertPlainSidebarSection(mutated2),
      /rules/,
      'an extra rules key must fail the section check',
    );
  });

  it('warns below 0.7.4, stays quiet at 0.9.5, and cannot-confirms an unreadable or missing Herdr', (t) => {
    const cases = [
      { version: 'herdr 0.7.3', expect: 'warn' },
      { version: 'herdr 0.9.5', expect: 'quiet' },
      { version: 'herdr preview-2026-12-01-abc1234', expect: 'cannot-confirm' },
      { version: null, expect: 'cannot-confirm' }, // a PATH with no herdr at all
    ];
    for (const { version, expect } of cases) {
      const work = scratch();
      t.after(work.cleanup);
      const bin = join(work.dir, 'bin');
      const runDir = join(work.dir, 'run');
      const homeDir = join(work.dir, 'home');
      mkdirAll([bin, runDir, homeDir]);
      if (version) standInHerdr(bin, version);

      const res = runSidebar({ cwd: runDir, home: homeDir, pathDir: bin });
      assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
      const out = res.stdout;
      // The rows print in every case.
      assert.match(out, /^\[ui\.sidebar\.agents\]$/m, `${version ?? 'no herdr'}: rows must print`);
      if (expect === 'warn') {
        assert.match(out, /ignore/i, `${version}: must warn the version ignores the rows`);
        assert.doesNotMatch(out, /cannot confirm/, `${version}: a known old version is not "cannot confirm"`);
      } else if (expect === 'quiet') {
        assert.doesNotMatch(out, /ignore/i, `${version}: no warning`);
        assert.doesNotMatch(out, /cannot confirm/, `${version}: no cannot-confirm line`);
      } else {
        assert.match(out, /cannot confirm/, `${version ?? 'no herdr'}: must say it cannot confirm`);
        assert.doesNotMatch(out, /ignore/i, `${version ?? 'no herdr'}: unreadable is not "ignores"`);
      }
    }
  });

  it('writes no file anywhere: the scratch HOME and cwd stay byte-for-byte the same', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    const homeDir = join(work.dir, 'home');
    const runDir = join(work.dir, 'run');
    mkdirAll([bin, homeDir, runDir]);
    standInHerdr(bin, 'herdr 0.9.5');
    for (const d of [bin, homeDir, runDir]) writeFileSync(join(d, '.keep'), 'x');
    const allBefore = snapshot(work.dir);

    const res = runSidebar({ cwd: runDir, home: homeDir, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.equal(res.stderr, '', 'nothing on stderr');

    assert.deepEqual(snapshot(work.dir), allBefore, 'every scratch folder must be unchanged');
    assert.ok(
      !existsSync(join(homeDir, '.config', 'herdr')),
      'no .config/herdr path may exist afterwards',
    );
  });

  it('a scratch install lands scripts/crew-sidebar.mjs through the new manifest', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      const landed = join(repo.dir, 'scripts', 'crew-sidebar.mjs');
      assert.ok(existsSync(landed), 'the installer must land scripts/crew-sidebar.mjs');
      // The landed copy is the same script: it prints the snippet too.
      const res = spawnSync(process.execPath, [landed], { encoding: 'utf8', env: {} });
      assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
      assert.match(res.stdout, /^\[ui\.sidebar\.agents\]$/m);
    } finally {
      repo.cleanup();
    }
  });

  it('the output holds none of the hostname, the user name or the home path', (t) => {
    const work = scratch();
    t.after(work.cleanup);
    const bin = join(work.dir, 'bin');
    mkdirAll([bin]);
    standInHerdr(bin, 'herdr 0.9.5');
    const res = runSidebar({ cwd: bin, home: bin, pathDir: bin });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    const out = res.stdout;
    const host = hostname();
    const user = userInfo().username;
    const home = homedir();
    if (host) assert.ok(!out.includes(host), 'the hostname must not appear');
    if (user) assert.ok(!out.includes(user), 'the user name must not appear');
    if (home) assert.ok(!out.includes(home), 'the home path must not appear');
    assert.ok(!out.includes(bin), 'the stand-in folder path must not appear');
  });
});