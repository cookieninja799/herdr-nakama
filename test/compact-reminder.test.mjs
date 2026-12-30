// After a compaction, the navigator and helmsman are told to reread their card (v1 453).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { ROLES } from '../kit/scripts/staffing.mjs';

const KIT = join(REPO_ROOT, 'kit');
const SCRIPT = join(KIT, 'adapters', 'claude-code', 'compact-reminder.mjs');
const MANAGERS = ['navigator', 'helmsman'];
const scratch = mkdtempSync(join(tmpdir(), 'nakama-compact-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

let files = 0;
function transcript(...records) {
  const path = join(scratch, `t${files += 1}.jsonl`);
  writeFileSync(path, records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
  return path;
}

// Record shapes as Claude Code 2.1.358 and Codex 0.180 write them.
const said = (content, more = {}) => ({ type: 'user', isSidechain: false, message: { role: 'user', content }, ...more });
const typed = (skill) => said(`<command-message>${skill}</command-message>\n<command-name>/${skill}</command-name>`);
const used = (name, input, more = {}) => ({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', name, input }] }, ...more });
const codexSaid = (text) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });

function run(input, { role, script = SCRIPT } = {}) {
  const env = { ...process.env };
  delete env.NAKAMA_ROLE;
  if (role !== undefined) env.NAKAMA_ROLE = role;
  return spawnSync(process.execPath, [script], {
    input: typeof input === 'string' ? input : JSON.stringify(input), env, encoding: 'utf8', timeout: 8000,
  });
}
const compact = (more = {}) => ({ hook_event_name: 'SessionStart', source: 'compact', ...more });

function silent(result, what) {
  assert.equal(result.status, 0, `${what}: ${result.stderr}`);
  assert.equal(result.stdout, '', what);
  assert.equal(result.stderr, '', what);
}
function reminds(result, role, what = role) {
  assert.equal(result.status, 0, `${what}: ${result.stderr}`);
  const lines = result.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 1, `${what}: one line, got ${JSON.stringify(result.stdout)}`);
  assert.ok(lines[0].includes(`docs/agents/roles/${role}.md`), `${what}: ${lines[0]}`);
  assert.ok(lines[0].includes('docs/agents/habits.md'), what);
  assert.ok(lines[0].includes('handoffs/'), what);
  assert.ok(lines[0].length < 400, `${what}: ${lines[0].length} characters`);
}

describe('compact reminder: who gets it', () => {
  it('a navigator or helmsman pane gets it, with no transcript needed', () => {
    for (const role of MANAGERS) reminds(run(compact(), { role }), role);
  });

  it('every other role gets nothing, whatever the transcript says', () => {
    const transcript_path = transcript(typed('navigator'));
    for (const role of [...ROLES.filter((r) => !MANAGERS.includes(r)), 'captain', 'nonsense']) {
      silent(run(compact({ transcript_path }), { role }), role);
    }
  });

  it('a normal start, a resume and a clear get nothing', () => {
    for (const source of ['startup', 'resume', 'clear', 'fork', undefined]) {
      silent(run(compact({ source }), { role: 'navigator' }), String(source));
    }
  });

  it('a subagent gets nothing', () => {
    silent(run(compact({ agent_id: 'a1' }), { role: 'navigator' }), 'agent_id');
  });

  it('a session started by hand is known by how it was started', () => {
    const cases = [
      ['typed /navigator', 'navigator', typed('navigator')],
      ['typed /navigator-start', 'navigator', typed('navigator-start')],
      ['Skill tool', 'navigator', used('Skill', { skill: 'navigator' })],
      ['first prompt', 'navigator', said('You are the navigator. Read docs/agents/roles/navigator.md and wait for orders.')],
      ['helmsman prompt', 'helmsman', said([{ type: 'text', text: 'You are the helmsman. Your brief is here.' }])],
      ['Codex start line', 'navigator', codexSaid('The repository root is /r. Resolve relative paths from there. You are the navigator. Read docs/agents/roles/navigator.md and wait for orders.')],
      ['Codex skill', 'navigator', codexSaid('$navigator')],
    ];
    for (const [what, role, record] of cases) {
      reminds(run(compact({ transcript_path: transcript({ type: 'mode' }, record, said('go on')) })), role, what);
    }
  });

  it('the latest role the session took wins', () => {
    const transcript_path = transcript(typed('navigator'), said('You are the helmsman. Take over.'));
    reminds(run(compact({ transcript_path })), 'helmsman');
  });

  it('a session that only quotes or reads the role gets nothing', () => {
    const quote = '<command-name>/navigator</command-name> You are the navigator.';
    const transcript_path = transcript(
      said('Fix the typo in docs/agents/roles/navigator.md, then explain what /navigator and $navigator do.'),
      said([{ type: 'tool_result', content: quote }]),
      said(quote, { isCompactSummary: true }),
      said(quote, { isMeta: true }),
      said('You are the navigator.', { isSidechain: true }),
      used('Skill', { skill: 'navigator' }, { isSidechain: true }),
      used('Read', { file_path: '/r/docs/agents/roles/navigator.md' }),
      used('Skill', { skill: 'tdd' }),
      typed('compact'),
      codexSaid('# AGENTS.md instructions\nType $navigator to start. You are the navigator.'),
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: quote }] } },
    );
    silent(run(compact({ transcript_path })), 'quotes');
  });
});

describe('compact reminder: an explicit role assignment, and only that', () => {
  it('a prompt that only mentions a manager role gets nothing', () => {
    for (const text of ['You are the navigator\'s reviewer.', 'You are the navigator’s reviewer.', 'You are the helmsman-watcher.',
      'You are the navigator reviewer. Read the diff.']) {
      silent(run(compact({ transcript_path: transcript(said(text)) })), text);
      silent(run(compact({ transcript_path: transcript(codexSaid(text)) })), `codex ${text}`);
    }
  });

  it('a session given another role loses the reminder', () => {
    const cases = [
      ['prompt', said('You are the shipwright, started as ticket-9. Read your card.')],
      ['now', said('You are now the swordsman.')],
      ['Codex', codexSaid('You are the sniper. Read your card.')],
      ['typed command', typed('shipwright')],
      ...ROLES.filter((r) => !MANAGERS.includes(r)).map((r) => [r, said(`You are the ${r}.`)]),
    ];
    for (const [what, record] of cases) {
      silent(run(compact({ transcript_path: transcript(typed('navigator'), record) })), what);
    }
    reminds(run(compact({ transcript_path: transcript(said('You are the shipwright.'), said('You are now the navigator.')) })), 'navigator');
  });
});

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function linkedWorktree(dir) {
  const tree = mkdtempSync(join(scratch, 'tree-'));
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '--no-verify', '-m', 't');
  git(dir, 'worktree', 'add', '-q', '--detach', join(tree, 'w'));
  return join(tree, 'w');
}

describe('compact reminder: a linked worktree', () => {
  it('names the handoff folder in the shared Git directory', () => {
    const repo = createScratchRepo();
    try {
      const tree = linkedWorktree(repo.dir);
      const out = spawnSync(process.execPath, [SCRIPT], {
        cwd: tree, input: JSON.stringify(compact()), env: { ...process.env, NAKAMA_ROLE: 'helmsman' }, encoding: 'utf8', timeout: 8000,
      });
      reminds(out, 'helmsman');
      assert.ok(out.stdout.includes(join(realpathSync(repo.dir), '.git', 'handoffs') + '/'), out.stdout);
    } finally {
      repo.cleanup();
    }
  });
});

describe('compact reminder: broken input never blocks', () => {
  it('bad or missing input ends at 0 with no output', () => {
    for (const input of ['', 'not json', 'null', '[]', '7', '{"source":"compact"}']) silent(run(input), input || '(empty)');
    const cases = {
      'no such file': join(scratch, 'none.jsonl'),
      'a folder': scratch,
      'not a string': 42,
      'junk': transcript('{"navigator', 'null', '[1]', '\u0000navigator', '{"type":"user","message":null,"x":"navigator"}',
        '{"type":"assistant","message":{"content":[null]},"x":"navigator"}', '{"type":"response_item","payload":null,"x":"navigator"}'),
    };
    for (const [what, transcript_path] of Object.entries(cases)) silent(run(compact({ transcript_path })), what);
  });

  it('a marked pane needs no readable transcript', () => {
    reminds(run(compact({ transcript_path: join(scratch, 'none.jsonl') }), { role: 'helmsman' }), 'helmsman');
  });
});

const sessionStart = (file) => JSON.parse(readFileSync(file, 'utf8')).hooks.SessionStart;
const template = (...path) => join(KIT, 'adapters', ...path);
const HARNESSES = [
  { name: 'Claude Code', harnesses: ['claude'], target: ['.claude', 'settings.json'], template: template('claude-code', 'settings.template.json'), matcher: 'compact' },
  { name: 'Codex', harnesses: ['codex'], target: ['.codex', 'hooks.json'], template: template('codex', 'hooks.template.json'), matcher: '^compact$' },
];

// Runs the installed command as the harness does: in a shell, from the project or a folder below it.
function hookRun(command, { cwd, projectDir, role, path = process.env.PATH, shell = '/bin/sh' }) {
  const env = { ...process.env, PATH: path, NAKAMA_ROLE: role };
  if (role === undefined) delete env.NAKAMA_ROLE;
  delete env.CLAUDE_PROJECT_DIR;
  if (projectDir) env.CLAUDE_PROJECT_DIR = projectDir;
  return spawnSync(shell, ['-c', command], { cwd, env, input: JSON.stringify(compact()), encoding: 'utf8', timeout: 8000 });
}

for (const h of HARNESSES) {
  describe(`compact reminder: ${h.name} install`, () => {
    it('the template runs it on a compaction only, with a short timeout', () => {
      const [group, ...rest] = sessionStart(h.template);
      assert.deepEqual(rest, []);
      assert.equal(group.matcher, h.matcher);
      assert.equal(group.hooks.length, 1);
      assert.ok(group.hooks[0].timeout <= 10);
    });

    it('keeps the user\'s own hooks and adds the reminder once', () => {
      const repo = createScratchRepo();
      try {
        mkdirSync(join(repo.dir, h.target[0]));
        const file = join(repo.dir, ...h.target);
        const own = { hooks: {
          SessionStart: [{ matcher: h.matcher, hooks: [{ type: 'command', command: 'echo mine' }] }],
          Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }],
        } };
        writeFileSync(file, JSON.stringify(own, null, 2));
        const first = runInstaller(repo.dir, { harnesses: h.harnesses });
        assert.equal(first.status, 0, first.stderr);
        const out = JSON.parse(readFileSync(file, 'utf8'));
        assert.deepEqual(out.hooks.Stop, own.hooks.Stop);
        assert.deepEqual(out.hooks.SessionStart, [...own.hooks.SessionStart, ...sessionStart(h.template)]);
        const again = runInstaller(repo.dir, { harnesses: h.harnesses });
        assert.equal(again.status, 0, again.stderr);
        assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), out);
      } finally {
        repo.cleanup();
      }
    });

    it('the installed command reminds, from a subfolder too, and never fails', () => {
      const repo = createScratchRepo();
      try {
        const res = runInstaller(repo.dir, { harnesses: h.harnesses });
        assert.equal(res.status, 0, res.stderr);
        const { command } = sessionStart(join(repo.dir, ...h.target))[0].hooks[0];
        const below = join(repo.dir, 'docs', 'agents');
        const projectDir = h.harnesses[0] === 'claude' ? repo.dir : undefined;
        const out = hookRun(command, { cwd: below, projectDir, role: 'navigator' });
        reminds(out, 'navigator');
        for (const path of ['docs/agents/roles/navigator.md', 'docs/agents/roles/helmsman.md', 'docs/agents/habits.md']) {
          assert.ok(existsSync(join(repo.dir, path)), path);
        }
        silent(hookRun(command, { cwd: below, projectDir, role: 'shipwright' }), 'shipwright');
        const noNode = hookRun(command, { cwd: below, projectDir, role: 'navigator', path: scratch });
        assert.equal(noNode.status, 0, noNode.stderr);
        assert.equal(noNode.stdout, '');
        // A marked pane of another role starts no script at all.
        const bin = mkdtempSync(join(scratch, 'bin-'));
        writeFileSync(join(bin, 'node'), `#!/bin/sh\necho launched\n`);
        chmodSync(join(bin, 'node'), 0o755);
        const path = `${bin}:${process.env.PATH}`;
        for (const role of ['swordsman', 'shipwright', '']) {
          silent(hookRun(command, { cwd: below, projectDir, role, path }), `not launched for "${role}"`);
        }
        assert.equal(hookRun(command, { cwd: below, projectDir, role: 'helmsman', path }).stdout, 'launched\n');
        // A linked worktree's own copy is the branch's code: the main checkout's copy runs.
        const tree = linkedWorktree(repo.dir);
        const theirs = join(tree, 'scripts', 'adapters', 'claude-code');
        mkdirSync(theirs, { recursive: true });
        writeFileSync(join(theirs, 'compact-reminder.mjs'), 'console.log("branch code ran");\n');
        const treeDir = h.harnesses[0] === 'claude' ? tree : undefined;
        for (const role of ['navigator', undefined]) {
          const fromTree = hookRun(command, { cwd: theirs, projectDir: treeDir, role });
          assert.equal(fromTree.status, 0, fromTree.stderr);
          assert.doesNotMatch(fromTree.stdout, /branch code ran/);
          if (role) reminds(fromTree, role);
        }
        rmSync(join(repo.dir, 'scripts', 'adapters', 'claude-code', 'compact-reminder.mjs'));
        silent(hookRun(command, { cwd: theirs, projectDir: treeDir, role: 'navigator' }), 'no copy in the main checkout');
        silent(hookRun(command, { cwd: below, projectDir, role: 'navigator' }), 'no script');
      } finally {
        repo.cleanup();
      }
    });
  });
}

describe('compact reminder: the kit\'s own tree and its pages', () => {
  it('names the card where this tree holds it', () => {
    const out = run(compact(), { role: 'navigator' }).stdout;
    for (const path of ['kit/docs/agents/roles/navigator.md', 'docs/agents/habits.md']) {
      assert.match(out, new RegExp(`(^| )${path}\\b`));
      assert.ok(existsSync(join(REPO_ROOT, path)), path);
    }
  });

  it('the Codex README says to trust the hook', () => {
    const doc = readFileSync(join(KIT, 'adapters', 'codex', 'README.md'), 'utf8');
    assert.match(doc, /^## After a compaction$/m);
    assert.match(doc, /trust[\s\S]{0,200}`\/hooks`/i);
  });
});
