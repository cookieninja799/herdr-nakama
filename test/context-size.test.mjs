// context-size: the script's session files and warning state are fixtures here.
// The fixture folders stand in for a real harness's own folders (`~/.claude/projects`,
// `~/.codex/sessions`) and for the system temp folder that holds the warned state.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const SCRIPT = join(REPO_ROOT, 'kit/scripts/context-size.mjs');

// One fixture per test: a projects folder, a sessions folder and a temp folder
// inside one parent. The script's TMPDIR points at the last one, so nothing the
// script writes leaves the fixture.
function fixture() {
  const root = makeTempRoot('nakama-ctx-');
  const projects = join(root, 'claude-config', 'projects');
  const sessions = join(root, 'codex-home', 'sessions');
  const tmp = join(root, 'tmp');
  mkdirSync(projects, { recursive: true });
  mkdirSync(sessions, { recursive: true });
  mkdirSync(tmp);
  return { root, projects, sessions, tmp };
}

function run(f, env = {}, args = [], script = SCRIPT) {
  const output = join(f.root, 'stdout');
  const fd = openSync(output, 'w');
  try {
    const result = spawnSync(process.execPath, [script, ...args], {
      stdio: ['ignore', fd, 'inherit'],
      env: {
        CLAUDE_CONFIG_DIR: join(f.root, 'claude-config'),
        CODEX_HOME: join(f.root, 'codex-home'),
        TMPDIR: f.tmp,
        ...env,
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    return readFileSync(output, 'utf8');
  } finally {
    closeSync(fd);
  }
}

// Session rows as a harness writes them.
const claudeUsage = (input, cacheCreation, cacheRead) => JSON.stringify({
  type: 'assistant',
  message: { usage: { input_tokens: input, cache_creation_input_tokens: cacheCreation, cache_read_input_tokens: cacheRead } },
});
const claudeSidechain = (input) => JSON.stringify({
  type: 'assistant',
  isSidechain: true,
  message: { usage: { input_tokens: input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
});
const claudeCompact = (postTokens) => JSON.stringify({
  type: 'system',
  subtype: 'compact_boundary',
  compactMetadata: { postTokens },
});
const codexTokens = (total) => JSON.stringify({
  type: 'event_msg',
  payload: { type: 'token_count', info: { last_token_usage: { total_tokens: total } } },
});

function writeClaude(f, id, folder, rows) {
  const dir = join(f.projects, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), rows.join('\n') + '\n');
}

function writeCodex(f, id, rows) {
  writeFileSync(join(f.sessions, `rollout-2026-12-17T10-00-00-${id}.jsonl`), rows.join('\n') + '\n');
}

describe('context-size', () => {
  it('prints the size for a Claude Code session', () => {
    const f = fixture();
    writeClaude(f, 'sess-a', 'proj-1', [
      claudeUsage(1000, 2000, 3000),
      claudeUsage(20000, 40000, 60000),
      claudeSidechain(999000),
      'not json at all',
    ]);
    const r = run(f, { CLAUDE_CODE_SESSION_ID: 'sess-a' });
    assert.equal(r, 'context 120k (mark 180k)\n');
  });

  it('prints the size for a Codex session', () => {
    const f = fixture();
    writeCodex(f, 'thread-b', [
      codexTokens(50000),
      codexTokens(33952),
      '{"type":"event_msg","payload":{"type":"token_count","info":null}}',
      '{"type":"event_msg"}',
    ]);
    const r = run(f, { CODEX_THREAD_ID: 'thread-b' });
    assert.equal(r, 'context 33952 (mark 180k)\n');
  });

  it('Codex wins only when the Claude session has no file', () => {
    const f = fixture();
    writeClaude(f, 'sess-a', 'proj-1', [claudeUsage(0, 0, 120000)]);
    writeCodex(f, 'thread-b', [codexTokens(10000)]);
    const claude = run(f, { CLAUDE_CODE_SESSION_ID: 'sess-a', CODEX_THREAD_ID: 'thread-b' });
    assert.equal(claude, 'context 120k (mark 180k)\n');
    // The Claude variable names an id with no file, so the Codex session is used.
    const codex = run(f, { CLAUDE_CODE_SESSION_ID: 'no-such-file', CODEX_THREAD_ID: 'thread-b' });
    assert.equal(codex, 'context 10k (mark 180k)\n');
  });

  it('warns once when the size crosses the mark', () => {
    const f = fixture();
    writeClaude(f, 'sess-a', 'proj-1', [claudeUsage(60000, 60000, 60000)]);
    const r = run(f, { CLAUDE_CODE_SESSION_ID: 'sess-a' });
    assert.equal(r, 'context 180k (mark 180k)\ntime to hand over: context 180k is at or over the mark 180k\n');
  });

  it('does not warn again while the size stays over the mark', () => {
    const f = fixture();
    writeClaude(f, 'sess-a', 'proj-1', [claudeUsage(70000, 70000, 70000)]);
    const env = { CLAUDE_CODE_SESSION_ID: 'sess-a' };
    const first = run(f, env);
    assert.equal(first.split('\n').filter(Boolean).length, 2);
    const second = run(f, env);
    assert.equal(second, 'context 210k (mark 180k)\n');
  });

  it('warns again after the size drops below the mark', () => {
    const f = fixture();
    const env = { CLAUDE_CODE_SESSION_ID: 'sess-a' };
    const file = () => join(f.projects, 'proj-1', 'sess-a.jsonl');
    writeClaude(f, 'sess-a', 'proj-1', [claudeUsage(70000, 70000, 70000)]);
    assert.equal(run(f, env).split('\n').filter(Boolean).length, 2);
    // Back down under the mark: no warning, and the warned state clears.
    writeFileSync(file(), claudeUsage(10000, 10000, 10000) + '\n');
    const dropped = run(f, env);
    assert.equal(dropped, 'context 30k (mark 180k)\n');
    // Over the mark again: it warns once more.
    writeFileSync(file(), claudeUsage(70000, 70000, 70000) + '\n');
    const again = run(f, env);
    assert.equal(again, 'context 210k (mark 180k)\ntime to hand over: context 210k is at or over the mark 180k\n');
  });

  it('a compact boundary row replaces the size', () => {
    const f = fixture();
    writeClaude(f, 'sess-a', 'proj-1', [
      claudeUsage(100000, 100000, 100000),
      claudeCompact(45000),
    ]);
    const r = run(f, { CLAUDE_CODE_SESSION_ID: 'sess-a' });
    assert.equal(r, 'context 45k (mark 180k)\n');
  });

  it('a --mark flag changes the mark', () => {
    const f = fixture();
    writeClaude(f, 'sess-a', 'proj-1', [claudeUsage(20000, 20000, 20000)]);
    const r = run(f, { CLAUDE_CODE_SESSION_ID: 'sess-a' }, ['--mark', '50000']);
    assert.equal(r, 'context 60k (mark 50k)\ntime to hand over: context 60k is at or over the mark 50k\n');
  });

  it('no session gives one plain line and exit 0', () => {
    const f = fixture();
    const r = run(f, { CLAUDE_CODE_SESSION_ID: '', CODEX_THREAD_ID: '' });
    assert.equal(r, 'context size is not recorded here\n');
    // A session id with no file, and a file with no usable row, say the same.
    const missing = run(f, { CLAUDE_CODE_SESSION_ID: 'no-such-file' });
    assert.equal(missing, 'context size is not recorded here\n');
    writeClaude(f, 'empty-a', 'proj-1', ['not json', '{}']);
    const unusable = run(f, { CLAUDE_CODE_SESSION_ID: 'empty-a' });
    assert.equal(unusable, 'context size is not recorded here\n');
  });

  it('warns independently for each session after installation', () => {
    const f = fixture();
    const kit = join(REPO_ROOT, 'kit');
    const manifest = readFileSync(join(kit, 'manifest.d/56-context-size.manifest'), 'utf8');
    for (const line of manifest.split('\n').filter(line => line && !line.startsWith('#'))) {
      const [source, target] = line.split(':');
      mkdirSync(dirname(join(f.root, target)), { recursive: true });
      copyFileSync(join(kit, source), join(f.root, target));
    }
    const script = join(f.root, 'scripts/context-size.mjs');
    writeClaude(f, 'same', 'proj-1', [claudeUsage(180000, 0, 0)]);
    writeCodex(f, 'same', [codexTokens(180001)]);
    for (const env of [{ CLAUDE_CODE_SESSION_ID: 'same' }, { CODEX_THREAD_ID: 'same' }]) {
      assert.match(run(f, env, [], script), /time to hand over/);
      assert.doesNotMatch(run(f, env, [], script), /time to hand over/);
    }
  });
});
