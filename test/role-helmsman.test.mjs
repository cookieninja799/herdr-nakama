import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// Crew-expansion ticket 05: the helmsman card.
const ROLE_DIR = 'docs/agents/roles';
const read = (f) => readFileSync(join(REPO_ROOT, 'kit', ROLE_DIR, f), 'utf8');
const sections = (t) => t.split('\n').filter((l) => l.startsWith('## '));
const HARNESS_WORDS = /\b(claude|grok|cursor|codex|hermes|agy|antigravity|gemini|opencode)\b/i;
const NICKNAMES = /\b(Luffy|Nami|Zoro|Usopp|Sanji|Franky|Robin|Chopper|Brook|Jinbe)\b/;

describe('helmsman card (crew-expansion 05)', () => {
  it('has the same sections as the other cards, a done line, no harness and no character name', () => {
    const t = read('helmsman.md');
    assert.deepEqual(sections(t), sections(read('shipwright.md')));
    assert.match(t, /DONE helmsman <name>: /);
    assert.match(t, /NEEDS helmsman <name>: /);
    assert.doesNotMatch(t, HARNESS_WORDS, 'names a harness');
    assert.doesNotMatch(t, /^Nickname:/m);
    assert.doesNotMatch(t, NICKNAMES, 'uses a character nickname');
  });

  it('never calls the navigator, may halt a wave, does not change the plan, reports through one status file, and a call is optional', () => {
    const t = read('helmsman.md');
    assert.match(t, /Never calls the navigator/);
    assert.match(t, /may halt a wave/i);
    assert.match(t, /never change the plan/i);
    assert.match(t, /one status file the navigator watches/);
    assert.match(t, /[Cc]ount fix rounds/);
    assert.match(t, /call is optional/i);
  });

  it("relays each callee's result in the status file, outcome and open decisions first", () => {
    const t = read('helmsman.md');
    assert.match(t, /relay each callee's result/i);
    assert.match(t, /outcome and open decisions first/);
  });

  it("points at the README Calls rules for the inherited work-until time and the wave's turn slices, without restating them", () => {
    const t = read('helmsman.md');
    assert.match(t, /README\.md#calls/);
    assert.match(t, /inherits the work-until time/);
    assert.match(t, /sets the wave's turn slices/);
    assert.match(t, /turn slices/);
    assert.doesNotMatch(t, /slice of its own turns/, 'restates the README turn-budget rule');
    assert.doesNotMatch(t, /must not outwork/, 'restates the README work-until rule');
  });

  it('runs every wave of two or more tickets, reports a waiting prompt first and gives each job to its role (crew habits 03)', () => {
    const t = read('helmsman.md');
    assert.match(t, /every wave of two or more tickets/i);
    assert.match(t, /waits for a person is the first thing you report/i);
    const jobs = t.split('\n').find((l) => /^\d+\. .*README\.md#who-does-what/.test(l));
    assert.match(jobs, /follow the \[Calls\]\(README\.md#calls\) rules/i);
    assert.doesNotMatch(jobs, /call is optional only|give each job|stays with you/i, 'restates the README Calls rule');
    assert.doesNotMatch(t, /a wave the navigator runs/i);
  });

  it('rereads its card after a compaction, before the next action or report (crew habits 03)', () => {
    const rules = read('helmsman.md').split('\n').filter((l) => /^\d+\. .*compaction/i.test(l));
    assert.equal(rules.length, 1, 'exactly one compaction rule');
    assert.match(rules[0], /^\d+\. \*\*Hand over at about 180k/);
    assert.match(rules[0], /reread this card before your next action or report/i);
  });

  it('defines all four rungs and says the rows start at standard', () => {
    const t = read('helmsman.md');
    for (const r of ['trial', 'supervised', 'standard', 'trusted']) {
      assert.match(t, new RegExp(`\\*\\*${r}:\\*\\*`), `no ${r} rung`);
    }
    assert.match(t, /start at the `standard` rung/);
  });

  it('a scratch install lands the card', () => {
    const repo = createScratchRepo();
    try {
      const r = runInstaller(repo.dir);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(existsSync(join(repo.dir, ROLE_DIR, 'helmsman.md')), 'not installed');
    } finally {
      repo.cleanup();
    }
  });
});

// v1 413: the helmsman card names the allowed git grep command so a coordinate set with no grep still finds the heading.
describe('helmsman guarded start line search (v1 413)', () => {
  const HEADING = '## The guarded start line';
  const SHELL_OPS = /[;&|<>$()`\\\r\n]/;

  const guardedLine = () => {
    const lines = read('helmsman.md').split('\n').filter((l) => l.startsWith('Follow [the guarded start line]'));
    assert.equal(lines.length, 1, 'one guarded start line rule');
    return lines[0];
  };

  const gitGrepCommands = () => [...guardedLine().matchAll(/`(git grep [^`\n]+)`/g)].map((m) => m[1]);

  const splitArgs = (cmd) => {
    assert.doesNotMatch(cmd, SHELL_OPS, `shell operator in command: ${cmd}`);
    const args = [];
    for (const m of cmd.matchAll(/"([^"]*)"|(\S+)/g)) args.push(m[1] ?? m[2]);
    return args;
  };

  const runNamedSearch = (cwd, target) => {
    const cmd = gitGrepCommands().find((c) => splitArgs(c).at(-1) === target);
    assert.ok(cmd, `helmsman.md names a git grep command targeting ${target}`);
    const [bin, ...args] = splitArgs(cmd);
    assert.equal(bin, 'git');
    assert.equal(args[0], 'grep');
    return execFileSync(bin, args, { cwd, encoding: 'utf8' });
  };

  const headingLineNumber = (file) => {
    const idx = readFileSync(file, 'utf8').split('\n').indexOf(HEADING);
    assert.ok(idx !== -1, `${file} contains ${HEADING}`);
    return idx + 1;
  };

  it('names a git grep command for the heading in both installed repos and the kit source tree', () => {
    const cmds = gitGrepCommands();
    assert.equal(cmds.length, 2, 'names installed and kit source git grep commands');
    const targets = cmds.map((c) => splitArgs(c).at(-1));
    assert.deepEqual(targets, ['docs/agents/dispatch.md', 'kit/docs/agents/dispatch.md']);
  });

  it('the kit source git grep command finds only the guarded start line heading', () => {
    const target = 'kit/docs/agents/dispatch.md';
    const out = runNamedSearch(REPO_ROOT, target).trimEnd();
    assert.equal(out, `${target}:${headingLineNumber(join(REPO_ROOT, target))}:${HEADING}`);
  });

  it('the installed git grep command finds only the guarded start line heading before commit', () => {
    const target = 'docs/agents/dispatch.md';
    const repo = createScratchRepo();
    try {
      const r = runInstaller(repo.dir);
      assert.equal(r.status, 0, r.stderr);
      const out = runNamedSearch(repo.dir, target).trimEnd();
      assert.equal(out, `${target}:${headingLineNumber(join(repo.dir, target))}:${HEADING}`);
    } finally {
      repo.cleanup();
    }
  });

  it('the installed git grep command finds only the guarded start line heading after commit', () => {
    const target = 'docs/agents/dispatch.md';
    const repo = createScratchRepo();
    try {
      const r = runInstaller(repo.dir);
      assert.equal(r.status, 0, r.stderr);
      execFileSync('git', ['add', target], { cwd: repo.dir });
      execFileSync('git', ['-c', 'user.name=sample', '-c', 'user.email=<you@example.com>', 'commit', '-m', 'add docs'], {
        cwd: repo.dir,
        stdio: 'pipe',
      });
      const out = runNamedSearch(repo.dir, target).trimEnd();
      assert.equal(out, `${target}:${headingLineNumber(join(repo.dir, target))}:${HEADING}`);
    } finally {
      repo.cleanup();
    }
  });

  it('guard: keeps the heading-search sentence on the guarded start line', () => {
    assert.match(guardedLine(), /Search `dispatch\.md` for that heading; do not read it whole\./);
  });

  it('guard: agy coordinate tool set keeps its existing allow list', () => {
    const adapter = JSON.parse(readFileSync(join(REPO_ROOT, 'kit/adapters/agy/adapter.json'), 'utf8'));
    const settingsIdx = adapter.toolSets.coordinate.indexOf('--settings');
    assert.ok(settingsIdx !== -1, 'coordinate passes --settings');
    const settings = JSON.parse(adapter.toolSets.coordinate[settingsIdx + 1]);
    assert.deepEqual(settings.permissions.allow, [
      'read_file(.git/briefs)',
      'command(git)',
      'command(herdr)',
      'command(node scripts/dispatch.mjs)',
      'command(node scripts/land.mjs)',
      'command(node scripts/crew-status.mjs)',
    ]);
  });
});