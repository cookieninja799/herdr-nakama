import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';

import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { makeTempRoot } from './helpers/temp.mjs';
import { refreshSnapshot, refreshAfterWrite, lastSnapshot } from '../kit/scripts/crew-board.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

it('fact writers refresh once without timers or a watch command', () => {
  for (const name of ['crew-board', 'crew-status', 'dispatch']) {
    const source = readFileSync(new URL(`../kit/scripts/${name}.mjs`, import.meta.url), 'utf8');
    // The live view separately listens for file notifications.
    const refresh = source.split('export function runLive(')[0];
    assert.doesNotMatch(refresh, /\b(?:setInterval|setTimeout)\b|['"`]watch(?:\s|['"`])/, name);
  }
});

const board = new URL('../kit/scripts/crew-board.mjs', import.meta.url).href;
function fixture() {
  const root = makeTempRoot('snapshot-');
  const commonDir = join(root, '.git');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('NAKAMA_')));
  execFileSync('git', ['init', '-q'], { cwd: root, env });
  const time = new Date().toISOString();
  const call = { id: 'a', time, caller: 'captain', callee: 'sniper', ticket: '27', depth: 0, turns: null,
    pane: 'p1', agent: 'a', result: null, started: time };
  const append = entry => fs.appendFileSync(join(commonDir, 'calls.jsonl'), JSON.stringify(entry) + '\n');
  append(call);
  return { root, commonDir, env, call, append, read: () => lastSnapshot(commonDir) };
}

it('neither fact writer reaches a stalled Herdr command', () => {
  const f = fixture();
  const bin = join(f.root, 'herdr');
  fs.writeFileSync(bin, '#!/bin/sh\ntouch reached\nexec sleep 10\n', { mode: 0o755 });
  const env = { ...f.env, CREW_BOARD_HERDR: bin, DISPATCH_HERDR: bin, PATH: f.root + ':' + f.env.PATH };
  for (const [script, ...args] of [['crew-status', 'working'], ['dispatch', '--log-result', '27', 'sniper', 'DONE sniper a: ok', '--keep-pane']]) {
    const r = spawnSync('node', [join(REPO_ROOT, 'kit/scripts', script + '.mjs'), ...args], {
      cwd: f.root, encoding: 'utf8', env, timeout: 3000,
    });
    assert.equal(r.status, 0, r.error?.message ?? r.stderr);
    assert.equal(fs.existsSync(join(f.root, 'reached')), false);
  }
});

it('retains local and remote observations by call, including real disappearances, without marking a live write', () => {
  const f = fixture();
  const agents = [{ pane_id: 'p1', name: 'a', agent_status: 'working' }];
  const machines = { away: [{ pane_id: 'p1', name: 'b', agent_status: 'blocked' }] };
  for (const [id, pane, machine] of [['b', 'p1', 'away'], ['c', 'p2', 'away'], ['d', 'p3', 'local']]) {
    f.append({ ...f.call, id, agent: id, pane, machine });
  }
  const time = f.call.time;
  const prior = refreshSnapshot({ ...f, herdr: { agents, machines, eventTimes: { a: time, b: time, c: time, d: time } } });
  f.append({ ...f.call, id: 'new', pane: 'p4' });
  refreshAfterWrite('dispatch', f.root, f.commonDir);
  const kept = f.read();
  assert.ok(!kept.herdr.live);
  for (const row of prior.rows) {
    const current = kept.rows.find(r => r.call === row.call);
    assert.deepEqual(current.facts.herdr, row.facts.herdr);
    assert.equal(current.state, row.state);
  }
  assert.equal(kept.rows.find(r => r.call === 'new').facts.call.value, 'started');
});

it('does not publish local paths from a refused call', () => {
  const f = fixture();
  f.append({ ...f.call, id: 'b', ticket: join(f.root, 'ticket'), result: 'refused: bad folder ' + f.root });
  refreshAfterWrite('dispatch', f.root, f.commonDir);
  assert.equal(f.read().latestRefusal.id, 'b');
  assert.ok(!JSON.stringify(f.read()).includes(f.root));
});

// Stop a real writer after its part is complete. Let the second writer reach publication
// before releasing the first. Both workers use the same common directory.
function writer(f, gate) {
  const script = join(f.root, gate ? 'first.mjs' : 'second.mjs');
  fs.writeFileSync(script, `
    import fs from 'node:fs';
    import { workerData, parentPort } from 'node:worker_threads';
    import { refreshSnapshot } from '${board}';
    const { root, commonDir, gate } = workerData;
    const rename = fs.renameSync;
    if (gate) fs.renameSync = (...args) => {
      parentPort.postMessage('ready');
      Atomics.wait(gate, 0, 0, 1500);
      return rename(...args);
    };
    refreshSnapshot({ root, commonDir, herdr: { agents: null, machines: {} } });
  `);
  return new Worker(script, { workerData: { root: f.root, commonDir: f.commonDir, gate } });
}

for (const change of ['close', 'claim']) {
  it('an overlapping refresh cannot undo a newer ' + change, async () => {
    const f = fixture();
    const gate = new Int32Array(new SharedArrayBuffer(4));
    const a = writer(f, gate);
    const first = once(a, 'exit');
    await once(a, 'message');
    if (change === 'close') f.append({ ...f.call, result: 'DONE sniper a: ok' });
    else {
      fs.mkdirSync(join(f.commonDir, 'claims'));
      fs.writeFileSync(join(f.commonDir, 'claims/a.jsonl'), JSON.stringify({
        call: 'a', agent: 'a', time: f.call.time, state: 'needs-decision', blockedOn: null, text: 'new reason',
      }) + '\n');
    }
    const b = writer(f);
    const [status] = await once(b, 'exit');
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    assert.equal(status, 0);
    assert.deepEqual(await first, [0]);
    assert.match(f.read().rows[0].detail, change === 'close' ? /DONE sniper/ : /new reason/);
  });
}

it('a crashed writer releases publication for the next refresh', async () => {
  const f = fixture();
  const a = writer(f, new Int32Array(new SharedArrayBuffer(4)));
  await once(a, 'message');
  await a.terminate();
  refreshAfterWrite('dispatch', f.root, f.commonDir);
  assert.equal(f.read().rows[0].call, 'a');
});

it('keeps lost evidence from a legacy row but rejects evidence for another named agent', () => {
  const f = fixture();
  const old = refreshSnapshot({ ...f, herdr: { agents: [], machines: {} } });
  const file = join(f.commonDir, 'crew-snapshot.json');
  delete old.rows[0].agent;
  fs.writeFileSync(file, JSON.stringify(old));
  refreshAfterWrite('dispatch', f.root, f.commonDir);
  assert.equal(f.read().rows[0].state, 'lost');
  assert.equal(f.read().crew.count, 0);

  old.rows[0].agent = 'someone-else';
  fs.writeFileSync(file, JSON.stringify(old));
  refreshAfterWrite('dispatch', f.root, f.commonDir);
  assert.equal(f.read().rows[0].facts.herdr, null);
});

for (const machine of ['local', 'away']) {
  for (const listed of ['none', 'same', 'unnamed', 'other', 'unreadable']) {
    it(`keeps the call and off-log observations for machine ${machine} with ${listed} listed`, () => {
      const f = fixture();
      const call = { ...f.call, machine };
      fs.writeFileSync(join(f.commonDir, 'calls.jsonl'), JSON.stringify(call) + '\n');
      const agent = { pane_id: call.pane, agent_status: 'working' };
      if (listed !== 'unnamed') agent.name = listed === 'same' ? call.agent : 'hand';
      const agents = listed === 'unreadable' ? null : listed === 'none' ? [] : [agent];
      const herdr = { agents, machines: { away: agents }, eventTimes: { [call.id]: call.time } };
      const before = refreshSnapshot({ ...f, herdr });
      refreshAfterWrite('dispatch', f.root, f.commonDir);
      const after = f.read();
      assert.deepEqual(after.rows, before.rows);
      assert.deepEqual(after.offLog, before.offLog);
    });
  }
}
