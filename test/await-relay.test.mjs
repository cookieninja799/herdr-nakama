import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { unconsumed } from '../kit/scripts/await-relay.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempDir } from './helpers/temp.mjs';

const SCRIPT = join(REPO_ROOT, 'kit', 'scripts', 'await-relay.mjs');
const PANE = 'w1:p1';

// A git-dir stand-in: a call log with open calls, and the relay folder beside it.
function gitDir(calls) {
  const dir = makeTempDir('nakama-await-');
  mkdirSync(join(dir, 'relays'));
  const line = (c, result) => JSON.stringify({ id: c.id, time: c.time ?? 't', caller: c.caller ?? 'captain', callee: 'sniper', ticket: 'x', depth: c.depth ?? 0, turns: null, result, pane: c.pane, agent: c.agent });
  // As dispatch writes it: a start line, and for a closed call a result line after it.
  const lines = (c) => [line(c, null), ...(c.result ? [line(c, c.result)] : [])];
  writeFileSync(join(dir, 'calls.jsonl'), calls.flatMap(lines).map((l) => `${l}\n`).join(''));
  return dir;
}
// The relay's files are per call: their base name is `<agent>.<call id>` (v1 202).
const leave = (dir, base, text, pane = PANE) => {
  writeFileSync(join(dir, 'relays', `${base}.caller`), pane);
  appendFileSync(join(dir, 'relays', `${base}.pending`), `${text}\n`);
  appendFileSync(join(dir, 'relays', 'bell'), '.');
};
const env = (pane = PANE) => { const e = { ...process.env }; delete e.HERDR_PANE_ID; if (pane) e.HERDR_PANE_ID = pane; return e; };
const runSync = (dir, pane = PANE) => spawnSync('node', [SCRIPT, '--git-dir', dir], { encoding: 'utf8', env: env(pane), timeout: 5000 });
const runAsync = (dir, pane = PANE, preload) => {
  const args = preload ? ['--import', pathToFileURL(preload).href] : [];
  const child = spawn('node', [...args, SCRIPT, '--git-dir', dir], { env: env(pane) });
  const out = { stdout: '', stderr: '', closed: false };
  child.stderr.on('data', (d) => { out.stderr += d; });
  child.stdout.on('data', (d) => { out.stdout += d; });
  // A script that never wakes is killed, so its test fails on the missing exit code instead of waiting for ever.
  const limit = setTimeout(() => child.kill('SIGKILL'), 15000);
  out.done = new Promise((res) => child.on('close', (code) => { clearTimeout(limit); out.closed = true; out.code = code; res(out); }));
  out.child = child;
  return out;
};
const later = (ms) => new Promise((r) => setTimeout(r, ms));

describe('await-relay (ticket 66)', () => {
  it('reads only the renamed agent’s pending line', () => {
    const call = { id: 'a', pane: 'w1:p2', agent: 'agent-a' };
    const dir = gitDir([call, { ...call, agent: 'agent-a-2' }]);
    leave(dir, 'agent-a.a', 'stale');
    leave(dir, 'agent-a-2.a', 'current');
    assert.deepEqual(unconsumed({ gitDir: dir, pane: PANE }).lines, ['current']);
  });
  it('prints a pending line that exists when it starts, once, and exits 0', () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    leave(dir, 'agent-a.a', '[relay from agent-a] DONE sniper s: ok');
    const r = runSync(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '[relay from agent-a] DONE sniper s: ok\n');
  });
  it('a consumed line is never printed twice: a second run prints only a newer line', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    leave(dir, 'agent-a.a', '[relay from agent-a] NEEDS sniper s: which?');
    assert.equal(runSync(dir).stdout, '[relay from agent-a] NEEDS sniper s: which?\n');
    const second = runAsync(dir);
    await later(400);
    assert.equal(second.closed, false, 'nothing new: it blocks');
    assert.equal(second.stdout, '');
    leave(dir, 'agent-a.a', '[relay from agent-a] DONE sniper s: ok');
    await second.done;
    assert.equal(second.code, 0);
    assert.equal(second.stdout, '[relay from agent-a] DONE sniper s: ok\n');
  });
  it('blocks until a line appears after it started, then prints it once and exits', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const run = runAsync(dir);
    await later(400);
    assert.equal(run.closed, false);
    leave(dir, 'agent-a.a', '[relay from agent-a] DONE sniper s: late');
    await run.done;
    assert.equal(run.code, 0);
    assert.equal(run.stdout, '[relay from agent-a] DONE sniper s: late\n');
  });
  it('scopes by caller pane: a line left for another pane is not printed, one for its own pane is', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }, { id: 'b', agent: 'agent-b' }]);
    leave(dir, 'agent-a.a', '[relay from agent-a] DONE sniper s: theirs', 'w9:p9');
    const run = runAsync(dir);
    await later(400);
    assert.equal(run.closed, false, 'another pane\'s line does not wake it');
    assert.equal(run.stdout, '');
    leave(dir, 'agent-b.b', '[relay from agent-b] DONE sniper s: mine');
    await run.done;
    assert.equal(run.stdout, '[relay from agent-b] DONE sniper s: mine\n');
  });
  it('only a captain depth-0 call counts: a crew call is ignored, and a closed call with no line', async () => {
    const dir = gitDir([{ id: 'c', agent: 'agent-c', caller: 'helmsman', depth: 1 }, { id: 'd', agent: 'agent-d', result: 'DONE x' }]);
    leave(dir, 'agent-c.c', '[relay from agent-c] DONE sniper s: crew');
    const run = runAsync(dir);
    await later(400);
    assert.equal(run.closed, false);
    run.child.kill();
    await run.done;
    assert.equal(run.stdout, '');
  });
  it('prints once a line pending for a call closed with --keep-pane (v1 303)', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a', result: 'DONE shipwright s: built' }]);
    leave(dir, 'agent-a.a', '[relay from agent-a] DONE shipwright s: fix round 1 done');
    const first = runSync(dir);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, '[relay from agent-a] DONE shipwright s: fix round 1 done\n');
    const second = runAsync(dir);
    await later(400);
    assert.equal(second.closed, false, 'consumed: it blocks');
    second.child.kill();
    await second.done;
    assert.equal(second.stdout, '');
  });
  it('does not print a consumed line of a closed call again (guard, v1 303)', () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a', result: 'DONE shipwright s: built' }]);
    leave(dir, 'agent-a.a', '[relay from agent-a] DONE shipwright s: built');
    writeFileSync(join(dir, 'relays', 'agent-a.a.consumed'), '1');
    assert.deepEqual(unconsumed({ gitDir: dir, pane: PANE }).lines, []);
  });
  it('prints a line once when a closed and an open call share an agent name (guard, v1 303)', () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a', result: 'DONE sniper s: ok' }, { id: 'b', agent: 'agent-a' }]);
    leave(dir, 'agent-a.b', '[relay from agent-a] DONE sniper s: again');
    assert.deepEqual(unconsumed({ gitDir: dir, pane: PANE }).lines, ['[relay from agent-a] DONE sniper s: again']);
  });
  it('leaves the line of a later crew call that reuses a closed captain call’s agent name (guard, v1 303)', () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a', result: 'DONE sniper s: ok' }, { id: 'b', agent: 'agent-a', caller: 'helmsman', depth: 1 }]);
    leave(dir, 'agent-a.b', '[relay from agent-a] DONE sniper s: crew');
    assert.deepEqual(unconsumed({ gitDir: dir, pane: PANE }).lines, []);
  });
  // A relay started before v1 202 writes `<agent>.pending`, with no call id in the name.
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  it('prints a line an older relay left under the agent name alone, and not again once consumed (guard, v1 202)', () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a', time: ago(60000) }]);
    leave(dir, 'agent-a', '[relay from agent-a] DONE sniper s: old relay');
    const first = runSync(dir);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, '[relay from agent-a] DONE sniper s: old relay\n');
    assert.deepEqual(unconsumed({ gitDir: dir, pane: PANE }).lines, []);
  });
  it('leaves a file under the agent name that was written before the call started (guard, v1 202)', () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a', time: ago(-60000) }]);
    leave(dir, 'agent-a', '[relay from agent-a] DONE sniper s: earlier call');
    assert.deepEqual(unconsumed({ gitDir: dir, pane: PANE }).lines, []);
  });
  it('ignores the file under the agent name once the call has its own files (guard, v1 202)', () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a', time: ago(60000) }]);
    leave(dir, 'agent-a', '[relay from agent-a] DONE sniper s: earlier call');
    leave(dir, 'agent-a.a', '[relay from agent-a] DONE sniper s: this call');
    assert.deepEqual(unconsumed({ gitDir: dir, pane: PANE }).lines, ['[relay from agent-a] DONE sniper s: this call']);
  });
  it('exits non-zero with one line when HERDR_PANE_ID is unset', () => {
    const dir = gitDir([]);
    const r = runSync(dir, null);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim().split('\n').length, 1);
    assert.match(r.stderr, /HERDR_PANE_ID/);
  });
  it('contains no timer or sleep loop for waiting, and names no harness, model or provider', () => {
    const src = readFileSync(SCRIPT, 'utf8');
    assert.ok(!/setTimeout|setInterval|sleep/i.test(src));
    assert.doesNotMatch(src, /claude|grok|codex|gemini|cursor|anthropic|openai/i);
  });
});

describe('await-relay when the folder watch gives no event (v1 419)', () => {
  // Loaded before the script: a watch on a folder stays open and never calls back, as macOS leaves it when its event
  // daemon is behind, and closing that watch never returns. A watch on a file is the real one. `ready` appears once the script has watched and read.
  const quiet = (ready) => `
    import fs from 'node:fs';
    import { EventEmitter } from 'node:events';
    const real = fs.watch;
    fs.watch = (target, ...rest) => {
      setImmediate(() => fs.writeFileSync(${JSON.stringify(ready)}, ''));
      if (!fs.statSync(target).isDirectory()) return real(target, ...rest);
      const open = setInterval(() => {}, 1 << 30);
      return Object.assign(new EventEmitter(), { close: () => { for (;;); }, ref() {}, unref() { clearInterval(open); } });
    };
  `;
  const RELAY = join(REPO_ROOT, 'kit', 'scripts', 'relay-result.mjs');
  const LIMIT = 5000;
  const within = async (ms, met) => { const end = Date.now() + ms; while (!met() && Date.now() < end) await later(20); return met(); };

  it('still prints a line whose bell byte lands in a bell replaced during the wait', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const ready = join(dir, 'ready');
    const preload = join(dir, 'quiet.mjs');
    writeFileSync(preload, quiet(ready));
    const child = spawn('node', ['--import', pathToFileURL(preload).href, SCRIPT, '--git-dir', dir], { env: env() });
    let stdout = '';
    let code = null;
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('close', (c) => { code = c; });
    try {
      assert.ok(await within(20000, () => existsSync(ready) || code !== null), 'await-relay never began to watch');
      rmSync(join(dir, 'relays', 'bell'));
      await later(500);
      leave(dir, 'agent-a.a', '[relay from agent-a] DONE sniper s: new bell');
      assert.ok(await within(LIMIT, () => code !== null), `the line is on disk and await-relay still sleeps after ${LIMIT} ms`);
      assert.equal(code, 0);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: new bell\n');
    } finally {
      child.kill();
    }
  });
  it('still prints a pending line when the bell cannot be written', () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    mkdirSync(join(dir, 'relays', 'bell'));
    writeFileSync(join(dir, 'relays', 'agent-a.a.caller'), PANE);
    writeFileSync(join(dir, 'relays', 'agent-a.a.pending'), '[relay from agent-a] DONE sniper s: no bell\n');
    const r = runSync(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '[relay from agent-a] DONE sniper s: no bell\n');
  });
  it('still prints a line the relay writes after the wait began', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a', pane: 'w1:p2' }]);
    const ready = join(dir, 'ready');
    const preload = join(dir, 'quiet.mjs');
    writeFileSync(preload, quiet(ready));
    // The real relay writes the line: a fix may change what the relay does as well as what await-relay watches.
    const herdr = join(dir, 'herdr.mjs');
    writeFileSync(herdr, `#!/usr/bin/env node\nif (process.argv[3] === 'wait') { console.error('{"error":{"code":"agent_not_found"}}'); process.exit(1); }\nconsole.log('{}');\n`);
    chmodSync(herdr, 0o755);
    const child = spawn('node', ['--import', pathToFileURL(preload).href, SCRIPT, '--git-dir', dir], { env: env() });
    let stdout = '';
    let stderr = '';
    let code = null;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (c) => { code = c; });
    try {
      assert.ok(await within(20000, () => existsSync(ready) || code !== null), 'await-relay never began to watch');
      assert.equal(code, null, `it ended before any line was left: ${stderr}`);
      const relay = spawnSync('node', [RELAY, '--agent', 'w1:p2', '--callee', 'agent-a', '--caller', PANE, '--caller-name', 'captain', '--depth', '0', '--sidecar', join(dir, 'relays', 'agent-a.a.last'), '--herdr', herdr, '--call', 'a', '--log', join(dir, 'calls.jsonl'), '--retry-ms', '1'], { encoding: 'utf8', timeout: 20000 });
      const left = readFileSync(join(dir, 'relays', 'agent-a.a.pending'), 'utf8');
      assert.match(left, /the agent is gone/, relay.stderr);
      assert.ok(await within(LIMIT, () => code !== null), `the line is on disk and await-relay still sleeps after ${LIMIT} ms`);
      assert.equal(code, 0, stderr);
      assert.equal(stdout, left);
    } finally {
      child.kill();
    }
  });
});

describe('await-relay when a line lands before the bell watch arms (v1 438)', () => {
  const LIMIT = 5000;
  const within = async (ms, met) => { const end = Date.now() + ms; while (!met() && Date.now() < end) await later(20); return met(); };
  // Mutes folder watches like `quiet`, and injects once according to `mode` when `agent-a.a.caller` misses
  // (after at least `afterWatches` bell watches have been created).
  const preloadFor = ({ dir, text, afterWatches = 1, mode = 'sync', ready = null, sameInode = false, forceChangeOnFirst = false, staleRename = false, changeOnlyCheck = false, watchCountFile = null }) => `
    import fs from 'node:fs';
    import path from 'node:path';
    import { EventEmitter } from 'node:events';
    const realWatch = fs.watch;
    const realRead = fs.readFileSync;
    const realStat = fs.statSync;
    const realRm = fs.rmSync;
    const relays = path.join(${JSON.stringify(dir)}, 'relays');
    const bellPath = path.join(relays, 'bell');
    const countFile = ${JSON.stringify(watchCountFile)};
    const recordCount = (label) => { if (countFile) fs.appendFileSync(countFile, label + ':' + bellWatches + '\\n'); };
    const leave = () => {
      fs.writeFileSync(path.join(relays, 'agent-a.a.caller'), ${JSON.stringify(PANE)});
      fs.appendFileSync(path.join(relays, 'agent-a.a.pending'), ${JSON.stringify(`${text}\n`)});
      fs.appendFileSync(bellPath, '.');
    };
    let injected = false;
    let bellWatches = 0;
    let initialIno = null;
    let bellReplaced = false;
    let firstListener = null;
    let staleFired = false;
    let firstWatchReady = false;
    fs.rmSync = (target, ...rest) => {
      if (path.resolve(String(target)) === path.resolve(bellPath)) bellReplaced = true;
      return realRm(target, ...rest);
    };
    fs.statSync = (target, ...rest) => {
      const stat = realStat(target, ...rest);
      if (path.resolve(String(target)) === path.resolve(bellPath)) {
        if (initialIno === null) initialIno = stat.ino;
        if (${JSON.stringify(sameInode)}) stat.ino = initialIno;
        else if (${JSON.stringify(forceChangeOnFirst || staleRename)} && bellReplaced) stat.ino = initialIno + 1;
      }
      return stat;
    };
    fs.watch = (target, ...rest) => {
      if (!realStat(target).isDirectory()) {
        bellWatches += 1;
        recordCount('watch');
        const origListener = rest.at(-1);
        let wrappedRest = rest;
        if (${JSON.stringify(staleRename)} && bellWatches === 1 && typeof origListener === 'function') {
          firstListener = origListener;
        }
        if (${JSON.stringify(forceChangeOnFirst)} && bellWatches === 1 && typeof origListener === 'function') {
          wrappedRest = [...rest.slice(0, -1), (event, filename) => origListener(event === 'rename' ? 'change' : event, filename)];
        }
        const w = realWatch(target, ...wrappedRest);
        ${ready ? `setImmediate(() => fs.writeFileSync(${JSON.stringify(ready)}, ''));` : ''}
        if (${JSON.stringify(forceChangeOnFirst)} && bellWatches === 1 && !firstWatchReady) {
          firstWatchReady = true;
          setTimeout(() => {
            fs.rmSync(bellPath);
            fs.appendFileSync(bellPath, '');
            setTimeout(leave, 200);
          }, 150);
        }
        if (${JSON.stringify(changeOnlyCheck)} && bellWatches === 1 && !firstWatchReady) {
          firstWatchReady = true;
          setTimeout(() => {
            fs.appendFileSync(bellPath, '.');
            setTimeout(() => {
              recordCount('after-change');
              leave();
            }, 150);
          }, 150);
        }
        if (${JSON.stringify(staleRename)} && bellWatches === 2 && !staleFired && firstListener) {
          staleFired = true;
          setTimeout(() => {
            firstListener('rename', 'bell');
            recordCount('after-stale');
            setTimeout(leave, 200);
          }, 150);
        }
        if (${JSON.stringify(mode)} === 'during-reg' && !injected) {
          injected = true;
          leave();
        }
        return w;
      }
      const open = setInterval(() => {}, 1 << 30);
      return Object.assign(new EventEmitter(), { close: () => { for (;;); }, ref() {}, unref() { clearInterval(open); } });
    };
    fs.readFileSync = (file, ...rest) => {
      try {
        return realRead(file, ...rest);
      } catch (err) {
        if (!injected && String(file).endsWith('agent-a.a.caller') && bellWatches >= ${afterWatches}) {
          injected = true;
          const mode = ${JSON.stringify(mode)};
          if (mode === 'sync') leave();
          else if (mode === 'next-tick') process.nextTick(leave);
          else if (mode === 'replace-sync') { fs.rmSync(bellPath); leave(); }
          else if (mode === 'replace-only') {
            fs.rmSync(bellPath);
            fs.appendFileSync(bellPath, '');
          }
          else if (mode === 'replace-later') {
            fs.rmSync(bellPath);
            fs.appendFileSync(bellPath, '');
            setTimeout(leave, 200);
          }
        }
        throw err;
      }
    };
  `;
  const runPreloaded = async (dir, preloadBody) => {
    const preload = join(dir, 'preload-438.mjs');
    writeFileSync(preload, preloadBody);
    const child = spawn('node', ['--import', pathToFileURL(preload).href, SCRIPT, '--git-dir', dir], { env: env() });
    let stdout = '';
    let stderr = '';
    let code = null;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (c) => { code = c; });
    return { child, done: () => code !== null, result: () => ({ stdout, stderr, code }) };
  };

  it('prints a line written right after the first read, before the event loop turns', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: sync', mode: 'sync' }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: sync\n');
    } finally {
      run.child.kill();
    }
  });

  it('prints a line written in process.nextTick right after the first read', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: next-tick', mode: 'next-tick' }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: next-tick\n');
    } finally {
      run.child.kill();
    }
  });

  it('prints a line when the bell is replaced and written right after the first read', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: replaced-sync', mode: 'replace-sync' }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and new bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: replaced-sync\n');
    } finally {
      run.child.kill();
    }
  });

  it('prints a later line when the bell is replaced right after the first read, before the event loop turns', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: replaced-later', mode: 'replace-later' }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and new bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: replaced-later\n');
    } finally {
      run.child.kill();
    }
  });

  it('prints a line written right after the re-scan that follows a bell replacement during the wait', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const ready = join(dir, 'ready-438');
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: rearm-sync', afterWatches: 2, mode: 'sync', ready }));
    try {
      assert.ok(await within(LIMIT, () => existsSync(ready) || run.done()), 'await-relay never began to watch');
      rmSync(join(dir, 'relays', 'bell'));
      appendFileSync(join(dir, 'relays', 'bell'), '');
      assert.ok(await within(LIMIT, run.done), `line and new bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: rearm-sync\n');
    } finally {
      run.child.kill();
    }
  });

  it('guard: prints a line written during bell watch registration', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: during-reg', mode: 'during-reg' }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: during-reg\n');
    } finally {
      run.child.kill();
    }
  });

  it('prints a later line when the bell is replaced with the same inode right after the first read', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: same-ino-later', mode: 'replace-later', sameInode: true }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and new bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: same-ino-later\n');
    } finally {
      run.child.kill();
    }
  });

  it('prints a line written right after the re-scan when the bell is replaced with the same inode during the wait', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const ready = join(dir, 'ready-438-same-ino');
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: same-ino-rearm', afterWatches: 2, mode: 'sync', ready, sameInode: true }));
    try {
      assert.ok(await within(LIMIT, () => existsSync(ready) || run.done()), 'await-relay never began to watch');
      rmSync(join(dir, 'relays', 'bell'));
      appendFileSync(join(dir, 'relays', 'bell'), '');
      assert.ok(await within(LIMIT, run.done), `line and new bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: same-ino-rearm\n');
    } finally {
      run.child.kill();
    }
  });

  it('guard: rearms the current bell watch when the inode changes on a change event', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const watchCountFile = join(dir, 'watches-change-ino');
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: change-ino', mode: 'none', forceChangeOnFirst: true, watchCountFile }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and new bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: change-ino\n');
      assert.match(readFileSync(watchCountFile, 'utf8'), /watch:2\n/);
    } finally {
      run.child.kill();
    }
  });

  it('guard: ignores a stale rename event from a replaced bell watch', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const watchCountFile = join(dir, 'watches-stale-rename');
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: stale-rename', mode: 'replace-only', staleRename: true, watchCountFile }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and new bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: stale-rename\n');
      const counts = readFileSync(watchCountFile, 'utf8');
      assert.match(counts, /after-stale:2\n/);
      assert.doesNotMatch(counts, /watch:3\n/);
    } finally {
      run.child.kill();
    }
  });

  it('guard: does not rearm the bell watch on a change event with the same inode', async () => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const watchCountFile = join(dir, 'watches-same-ino-change');
    const run = await runPreloaded(dir, preloadFor({ dir, text: '[relay from agent-a] DONE sniper s: same-ino-change', mode: 'none', changeOnlyCheck: true, watchCountFile }));
    try {
      assert.ok(await within(LIMIT, run.done), `line and bell are on disk and await-relay still sleeps after ${LIMIT} ms`);
      const { code, stdout, stderr } = run.result();
      assert.equal(code, 0, stderr);
      assert.equal(stdout, '[relay from agent-a] DONE sniper s: same-ino-change\n');
      const counts = readFileSync(watchCountFile, 'utf8');
      assert.match(counts, /after-change:1\n/);
      assert.doesNotMatch(counts, /watch:2\n/);
    } finally {
      run.child.kill();
    }
  });
});

describe('overlapping await-relay runs (v1 466)', () => {
  function waiter(t, dir, pane = PANE, preload) {
    const run = runAsync(dir, pane, preload);
    t.after(async () => {
      run.child.kill('SIGKILL');
      await run.done;
    });
    return run;
  }

  // Pause at the output boundary until the test releases or kills the writer.
  async function paused(t, dir, beforePrint, pane = PANE, { otherPreload, start = waiter.bind(null, t) } = {}) {
    const preload = join(dir, 'pause.mjs');
    const ready = join(dir, 'paused');
    writeFileSync(preload, `
      import fs from 'node:fs';
      const write = process.stdout.write.bind(process.stdout);
      function pause(resume) {
        process.once('SIGUSR2', () => resume());
        fs.writeFileSync(${JSON.stringify(ready)}, '');
      }
      process.stdout.write = (line, done) => ${beforePrint
        ? 'pause(() => write(line, done))'
        : 'write(line, () => pause(done))'};
    `);
    leave(dir, 'agent-a.a', 'first');
    const writer = start(dir, PANE, preload);
    const end = Date.now() + 5000;
    while (!existsSync(ready) && Date.now() < end) await later(20);
    assert.ok(existsSync(ready), 'writer did not reach stdout');
    return [writer, start(dir, pane, otherPreload)];
  }

  it('keeps waiting on the bell if the folder watch reports EMFILE', async t => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const preload = join(dir, 'folder-error.mjs');
    writeFileSync(preload, `
      import fs from 'node:fs';
      import { EventEmitter } from 'node:events';
      const watch = fs.watch;
      fs.watch = (file, ...args) => {
        if (!fs.statSync(file).isDirectory()) return watch(file, ...args);
        const folder = new EventEmitter();
        setImmediate(() => folder.emit('error', Object.assign(new Error('watch'), { code: 'EMFILE' })));
        return folder;
      };
    `);
    const run = waiter(t, dir, PANE, preload);
    await later(400);
    leave(dir, 'agent-a.a', 'first');
    await run.done;
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, 'first\n');
  });

  it('prints and consumes the reply when the sandbox refuses piped stdin for mkfifo', async t => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const preload = join(dir, 'eperm.mjs');
    writeFileSync(preload, `
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const real = cp.spawnSync;
      cp.spawnSync = (file, args, options = {}) => {
        const result = real(file, args, options);
        const stdin = Array.isArray(options.stdio) ? options.stdio[0] : options.stdio;
        if (file === 'mkfifo' && stdin !== 'ignore') {
          result.error = Object.assign(new Error('spawnSync mkfifo EPERM'), { code: 'EPERM' });
        }
        return result;
      };
      syncBuiltinESMExports();
    `);
    leave(dir, 'agent-a.a', 'first');
    const run = waiter(t, dir, PANE, preload);
    await run.done;
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, 'first\n');
    assert.equal(readFileSync(join(dir, 'relays', 'agent-a.a.consumed'), 'utf8'), '1');
  });

  it('splits two already pending replies between two waiters', async t => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    leave(dir, 'agent-a.a', 'first');
    leave(dir, 'agent-a.a', 'second');
    const runs = [waiter(t, dir), waiter(t, dir)];
    const first = await Promise.race(runs.map(run => run.done));
    assert.match(first.stdout, /^(first|second)\n$/);
    await Promise.all(runs.map(run => run.done));
    assert.deepEqual(runs.map(run => run.stdout).sort(), ['first\n', 'second\n']);
    assert.deepEqual(runs.map(run => run.code), [0, 0]);
  });

  it('does not delegate timed retries to SQLite', () => {
    const src = readFileSync(SCRIPT, 'utf8');
    assert.doesNotMatch(src, /busy_timeout|\btimeout\s*:/i);
  });

  it('can handle events while contending and picks up a reply left during the wait', async t => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const preload = join(dir, 'responsive.mjs');
    const ready = join(dir, 'responsive');
    // Observe an event loop turn after the waiter finds the pending reply.
    writeFileSync(preload, `
      import fs from 'node:fs';
      const read = fs.readFileSync;
      fs.readFileSync = (file, ...args) => {
        const result = read(file, ...args);
        if (String(file).endsWith('.pending')) {
          fs.readFileSync = read;
          setImmediate(() => fs.writeFileSync(${JSON.stringify(ready)}, ''));
        }
        return result;
      };
    `);
    const [writer, other] = await paused(t, dir, false, PANE, { otherPreload: preload });
    const end = Date.now() + 3000;
    while (!existsSync(ready) && !other.closed && Date.now() < end) await later(20);
    assert.ok(existsSync(ready), other.stderr || 'contention blocked the event loop');
    leave(dir, 'agent-a.a', 'second');
    assert.ok(writer.child.kill('SIGUSR2'));
    await Promise.all([writer.done, other.done]);
    assert.equal(writer.code, 0, writer.stderr);
    assert.equal(other.code, 0, other.stderr);
    assert.equal(writer.stdout, 'first\n');
    assert.equal(other.stdout, 'second\n');
  });

  it('waits through slow output, then wakes for the next reply', async t => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const [writer, other] = await paused(t, dir, false);
    await later(400);
    writer.child.kill('SIGUSR2');
    await writer.done;
    assert.equal(writer.code, 0, writer.stderr);
    assert.equal(writer.stdout, 'first\n');
    assert.equal(other.stdout, '');
    assert.equal(other.closed, false);
    leave(dir, 'agent-a.a', 'second');
    await other.done;
    assert.equal(other.code, 0);
    assert.equal(other.stdout, 'second\n');
  });

  it('hands off an unprinted reply when the writer dies without another bell', async t => {
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }]);
    const [writer, other] = await paused(t, dir, true);
    await later(400);
    assert.equal(other.stdout, '');
    assert.ok(writer.child.kill('SIGKILL'), writer.stderr);
    await writer.done;
    assert.equal(writer.child.signalCode, 'SIGKILL');
    assert.equal(writer.stdout, '');
    await other.done;
    assert.equal(other.code, 0);
    assert.equal(other.stdout, 'first\n');
  });

  async function stalledWriter(t, failAfter, failure) {
    const runs = [];
    // Register before gitDir so this observes close before the temp helper removes the folder.
    t.after(() => assert.deepEqual(runs.map(run => run.closed), failAfter === 1 ? [true] : [true, true],
      'relay still open at fixture cleanup'));
    const dir = gitDir([{ id: 'a', agent: 'agent-a' }, { id: 'b', agent: 'agent-b' }]);
    function start(...args) {
      const run = runAsync(...args);
      runs.push(run);
      if (runs.length === failAfter) throw failure;
      return run;
    }
    try {
      const [writer, other] = await paused(t, dir, true, 'w2:p2', { start });
      leave(dir, 'agent-b.b', 'theirs', 'w2:p2');
      await other.done;
      assert.equal(other.code, 0);
      assert.equal(other.stdout, 'theirs\n');
      assert.equal(writer.closed, false, writer.stderr);
    } finally {
      for (const run of runs) if (!run.closed) run.child.kill('SIGKILL');
      let timer;
      try {
        await Promise.race([
          Promise.all(runs.map(run => run.done)),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('relay did not close after SIGKILL')), 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  it('guard: a stalled writer leaves another pane free to print', t => stalledWriter(t));

  for (const count of [1, 2]) {
    it(`stalled writer closes all relays on failure after spawn ${count}`, async t => {
      const failure = new Error('injected startup failure');
      await assert.rejects(stalledWriter(t, count, failure), error => error === failure);
    });
  }
});
