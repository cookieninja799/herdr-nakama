import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync, existsSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// v1 ticket 46: a conformance check over the call log and transcripts.
const SCRIPT = join(REPO_ROOT, 'kit/scripts/conformance.mjs');
const DOCTOR = join(REPO_ROOT, 'kit/docs/agents/roles/doctor.md');
const KIT_SCRIPT = join(REPO_ROOT, 'kit/scripts/conformance.mjs');

const HARNESS_OR_PERSONA = /\b(claude|grok|cursor|codex|hermes|agy|antigravity|gemini|opencode|sonnet|opus|haiku|anthropic|franky|zoro|usopp|nami|sanji|chopper|robin|brook|jinbe|luffy)\b/i;

async function load() {
  return import(SCRIPT);
}

function shipwrightReport({ name = 'wave-ship', headings = true } = {}) {
  const body = headings
    ? [
      '**Intent:** build the ticket.',
      '**What changed:** abc1234, one file.',
      '**Verified:** tests passed.',
      '**Risk:** none.',
      '**Not verified:** none.',
    ].join('\n')
    : 'Built the ticket. Tests passed.';
  return `${body}\n\nDONE shipwright ${name}: abc1234 tests pass\n`;
}

function startLine(over = {}) {
  return {
    id: 'aa',
    time: '2026-12-17T12:00:00.000Z',
    caller: 'helmsman',
    callee: 'shipwright',
    ticket: '46',
    depth: 0,
    turns: 10,
    result: null,
    name: 'wave-ship',
    agent: 'wave-agent',
    model: 'model-a',
    ...over,
  };
}

function resultLine(start, result) {
  return { ...start, time: '2026-12-17T12:10:00.000Z', result };
}

function writeGitDir(root, { log, transcripts }) {
  mkdirSync(join(root, 'transcripts'), { recursive: true });
  writeFileSync(join(root, 'calls.jsonl'), log.map((e) => JSON.stringify(e)).join('\n') + '\n');
  for (const [rel, text] of Object.entries(transcripts)) {
    const file = join(root, 'transcripts', rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  }
}

function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out[relative(dir, p)] = `${st.mtimeMs}:${readFileSync(p, 'utf8')}`;
    }
  };
  walk(dir);
  return out;
}

function runCli(gitDir, args = []) {
  return spawnSync(process.execPath, [SCRIPT, '--git-dir', gitDir, ...args], { encoding: 'utf8' });
}

describe('conformance rules (v1 46)', () => {
  it('accepts a well-shaped done line and rejects a wrong shape', async () => {
    const { checkDoneLineShape } = await load();
    assert.equal(checkDoneLineShape('DONE shipwright wave-ship: built it').ok, true);
    assert.equal(checkDoneLineShape('NEEDS sniper wave-snipe: which pane?').ok, true);
    assert.equal(checkDoneLineShape('DONE builder wave-ship: built it').ok, false);
    assert.equal(checkDoneLineShape('done shipwright wave-ship: built it').ok, false);
    assert.equal(checkDoneLineShape('DONE shipwright wave-ship').ok, false);
    assert.equal(checkDoneLineShape('').ok, false);
  });

  it('reads the last signed line from a pane transcript, not the trailing chrome', async () => {
    const { lastSignedLine } = await load();
    const text = [
      'working',
      'DONE shipwright wave-ship: first try',
      'more work',
      'DONE shipwright wave-ship: abc1234 tests pass',
      '  auto mode on',
    ].join('\n');
    assert.equal(lastSignedLine(text), 'DONE shipwright wave-ship: abc1234 tests pass');
    assert.equal(lastSignedLine('no signed line here'), null);
    const wrapped = ['DONE sniper', 'wave-snipe: pane checks passed', '', 'auto mode on'].join('\n');
    assert.equal(lastSignedLine(wrapped), 'DONE sniper wave-snipe: pane checks passed');
  });

  it('passes when the signature equals the dispatched name, and fails when it is the agent name', async () => {
    const { checkSignature } = await load();
    assert.equal(checkSignature('DONE shipwright wave-ship: built it', 'wave-ship').ok, true);
    const fail = checkSignature('DONE shipwright wave-agent: built it', 'wave-ship');
    assert.equal(fail.ok, false);
    assert.equal(checkSignature('DONE shipwright ticket-46: built it', 'ticket-46').ok, true);
  });

  it('requires the five shipwright headings in order, each present', async () => {
    const { checkShipwrightHeadings } = await load();
    assert.equal(checkShipwrightHeadings(shipwrightReport()).ok, true);
    assert.equal(checkShipwrightHeadings(shipwrightReport({ headings: false })).ok, false);
    const swapped = [
      '**Verified:** tests passed.',
      '**Intent:** build the ticket.',
      '**What changed:** abc1234.',
      '**Risk:** none.',
      '**Not verified:** none.',
      'DONE shipwright wave-ship: ok',
    ].join('\n');
    assert.equal(checkShipwrightHeadings(swapped).ok, false);
    const missing = shipwrightReport().replace('**Risk:** none.\n', '');
    assert.equal(checkShipwrightHeadings(missing).ok, false);
  });

  it('accepts a checked PASS or FAIL line, with or without since, and rejects a bare or malformed verdict', async () => {
    const { checkSwordsmanVerdict } = await load();
    assert.equal(checkSwordsmanVerdict('DONE swordsman wave-sword: PASS abc1234').ok, true);
    assert.equal(checkSwordsmanVerdict('DONE swordsman wave-sword: FAIL abc1234: 2').ok, true);
    assert.equal(checkSwordsmanVerdict('DONE swordsman wave-sword: PASS abc1234 since def5678').ok, true);
    assert.equal(checkSwordsmanVerdict('DONE swordsman wave-sword: FAIL abc1234 since def5678: 1').ok, true);
    assert.equal(checkSwordsmanVerdict('NEEDS swordsman wave-sword: rebase?').ok, true);
    assert.equal(checkSwordsmanVerdict('DONE swordsman wave-sword: looks good').ok, false);
    assert.equal(checkSwordsmanVerdict('DONE swordsman wave-sword: PASS abc1234 since notasha').ok, false);
    assert.equal(checkSwordsmanVerdict('DONE swordsman wave-sword: PASS').ok, false);
  });
});

describe('conformance rates (v1 46)', () => {
  it('counts breaks and rates per role, per model and per wave, and puts a missing transcript in its own bucket', async () => {
    const { scoreCalls, formatRates } = await load();
    const ship = startLine({ id: 's1', name: 'wave-ship', agent: 'wave-agent', model: 'model-a' });
    const shipBad = startLine({ id: 's2', name: 'wave-ship-2', agent: 'wave-agent-2', model: 'model-b' });
    const snipe = startLine({
      id: 'n1', callee: 'sniper', name: 'wave-snipe', agent: 'wave-snipe', model: 'model-a',
    });
    const missing = startLine({
      id: 'n2', callee: 'sniper', name: 'wave-snipe-2', agent: 'wave-snipe-2', model: 'model-a',
    });
    const log = [
      ship, resultLine(ship, 'DONE shipwright wave-ship: ok'),
      shipBad, resultLine(shipBad, 'DONE shipwright wave-agent-2: ok'),
      snipe, resultLine(snipe, 'DONE sniper wave-snipe: ok'),
      missing, resultLine(missing, 'DONE sniper wave-snipe-2: ok'),
    ];
    const transcripts = {
      'wave/wave-agent.txt': shipwrightReport({ name: 'wave-ship' }),
      'wave/wave-agent-2.txt': shipwrightReport({ name: 'wave-agent-2' }),
      'wave/wave-snipe.txt': 'checked the pane\nDONE sniper wave-snipe: ok\n',
    };
    const scored = scoreCalls({ log, transcripts });
    const text = formatRates(scored);

    assert.match(text, /role shipwright:.*calls 2.*breaks 1.*no-transcript 0.*rate 0\.50/);
    assert.match(text, /role sniper:.*calls 2.*breaks 0.*no-transcript 1.*rate 0\.00/);
    assert.match(text, /model model-a:.*calls 3.*no-transcript 1/);
    assert.match(text, /model model-b:.*calls 1.*breaks 1.*rate 1\.00/);
    assert.match(text, /wave wave:.*calls 4.*no-transcript 1/);
    assert.doesNotMatch(text, /no-transcript[^\n]*pass/i);

    const missingScore = scored.calls.find((c) => c.id === 'n2');
    assert.equal(missingScore.bucket, 'no-transcript');
    assert.equal(missingScore.pass, false);
  });

  it('scores a call and its fetch-back branch copy once, and two calls on one ticket twice (v1 140)', async () => {
    const { scoreCalls, formatRates } = await load();
    const first = startLine({ id: 'b1', branch: 'wave-46' });
    const second = startLine({ id: 'b2', branch: 'wave-46', name: 'wave-ship-2', agent: 'wave-agent-2' });
    const build = [first, resultLine(first, 'DONE shipwright wave-ship: ok')];
    // fetch-back appends each build line again: same id, new branch.
    const copy = build.map((e) => ({ ...e, branch: 'wave-46-back' }));
    const transcripts = {
      'wave/wave-agent.txt': shipwrightReport({ name: 'wave-ship' }),
      'wave/wave-agent-2.txt': shipwrightReport({ name: 'wave-ship-2' }),
    };
    const once = scoreCalls({ log: [...build, ...copy], transcripts });
    assert.deepEqual(once.calls.map((c) => [c.id, c.bucket]), [['b1', 'pass']]);
    assert.match(formatRates(once), /role shipwright: calls 1 /);

    const two = scoreCalls({
      log: [...build, second, resultLine(second, 'DONE shipwright wave-ship-2: ok'), ...copy],
      transcripts,
    });
    assert.deepEqual(two.calls.map((c) => [c.id, c.bucket]), [['b1', 'pass'], ['b2', 'pass']]);
  });

  it('keeps the last result line for an id, and every result line with no id (v1 140)', async () => {
    const { scoreCalls } = await load();
    // With no start line the result line itself is scored, so its model shows which one won.
    const early = resultLine(startLine({ id: 'r1', model: 'model-a' }), 'NEEDS shipwright wave-ship: which?');
    const late = resultLine(startLine({ id: 'r1', model: 'model-b' }), 'DONE shipwright wave-ship: ok');
    const bare = resultLine(startLine({ id: undefined }), 'DONE shipwright wave-ship: ok');
    const last = scoreCalls({ log: [early, late], transcripts: {} });
    assert.deepEqual(last.calls.map((c) => c.model), ['model-b']);
    assert.equal(scoreCalls({ log: [bare, { ...bare }], transcripts: {} }).calls.length, 2);
  });

  it('does not give a later call\'s transcript to an earlier call that shares a name prefix', async () => {
    const { scoreCalls } = await load();
    const first = startLine({
      id: 'z1', callee: 'swordsman', name: 'wave-sword', agent: 'wave-zoro', model: 'model-a',
    });
    const second = startLine({
      id: 'z2', callee: 'swordsman', name: 'wave-sword', agent: 'wave-zoro-2', model: 'model-b',
    });
    const scored = scoreCalls({
      log: [
        first, resultLine(first, 'cancelled: restarted'),
        second, resultLine(second, 'DONE swordsman wave-sword: PASS abc1234'),
      ],
      transcripts: {
        'wave/wave-zoro-2.txt': 'DONE swordsman wave-sword: PASS abc1234\n',
      },
    });
    assert.equal(scored.calls.length, 1);
    assert.equal(scored.calls[0].id, 'z2');
    assert.equal(scored.calls[0].bucket, 'pass');
  });

  it('does not match a ticket-named call to a same-role transcript when the log cannot tie the wave', async () => {
    const { scoreCalls } = await load();
    const ship = startLine({
      id: 't1', name: 'ticket-46', agent: undefined, model: 'model-a',
    });
    delete ship.agent;
    const scored = scoreCalls({
      log: [ship, resultLine(ship, 'DONE shipwright wave-agent: ok')],
      transcripts: { 'wave/wave-agent.txt': shipwrightReport({ name: 'wave-agent' }) },
    });
    assert.equal(scored.calls[0].bucket, 'no-transcript');
    assert.equal(scored.calls[0].pass, false);
  });

  it('does not score a ticket-named call on another wave\'s unused shipwright transcript', async () => {
    const { scoreCalls } = await load();
    const other = startLine({
      id: 'o1', name: 'v143-ship', agent: 'v143-franky', ticket: '46', model: 'model-a',
    });
    const missing = startLine({
      id: 't48', name: 'ticket-48', agent: 'v144-franky', ticket: '48', model: 'model-a',
    });
    const scored = scoreCalls({
      log: [
        other, resultLine(other, 'DONE shipwright v143-ship: ok'),
        missing, resultLine(missing, 'DONE shipwright ticket-48: ok'),
      ],
      transcripts: {
        'v143/v143-franky.txt': shipwrightReport({ name: 'v143-ship' }),
        'v143/v143-orphan.txt': shipwrightReport({ name: 'v143-orphan' }),
      },
    });
    const foreign = scored.calls.find((c) => c.id === 't48');
    const kept = scored.calls.find((c) => c.id === 'o1');
    assert.equal(foreign.bucket, 'no-transcript');
    assert.equal(foreign.pass, false);
    assert.equal(foreign.transcript, undefined);
    assert.equal(kept.bucket, 'pass');
    assert.equal(kept.transcript, 'v143/v143-franky.txt');
    assert.equal(kept.wave, 'v143');
  });

  it('does not pass a ticket-named call on a foreign transcript signed with the same start name', async () => {
    const { scoreCalls } = await load();
    const other = startLine({
      id: 'o1', name: 'v143-ship', agent: 'v143-franky', ticket: '46', model: 'model-a',
    });
    const missing = startLine({
      id: 't48', name: 'ticket-48', agent: 'v144-franky', ticket: '48', model: 'model-a',
    });
    const scored = scoreCalls({
      log: [
        other, resultLine(other, 'DONE shipwright v143-ship: ok'),
        missing, resultLine(missing, 'DONE shipwright ticket-48: ok'),
      ],
      transcripts: {
        'v143/v143-franky.txt': shipwrightReport({ name: 'v143-ship' }),
        'v143/v143-orphan.txt': shipwrightReport({ name: 'ticket-48' }),
      },
    });
    const foreign = scored.calls.find((c) => c.id === 't48');
    const kept = scored.calls.find((c) => c.id === 'o1');
    assert.equal(foreign.bucket, 'no-transcript');
    assert.equal(foreign.pass, false);
    assert.notEqual(foreign.bucket, 'pass');
    assert.equal(kept.bucket, 'pass');
    assert.equal(kept.wave, 'v143');
  });

  it('still matches a ticket-named call to its own-wave transcript saved under the agent name', async () => {
    const { scoreCalls } = await load();
    const sibling = startLine({
      id: 'n1', callee: 'sniper', name: 'v144-snipe', agent: 'v144-usopp', ticket: '48', model: 'model-a',
    });
    const ship = startLine({
      id: 't48', name: 'ticket-48', ticket: '48', model: 'model-a',
    });
    delete ship.agent;
    const scored = scoreCalls({
      log: [
        sibling, resultLine(sibling, 'DONE sniper v144-snipe: ok'),
        ship, resultLine(ship, 'DONE shipwright v144-franky: ok'),
      ],
      transcripts: {
        'v143/v143-orphan.txt': shipwrightReport({ name: 'v143-orphan' }),
        'v144/v144-usopp.txt': 'checked the pane\nDONE sniper v144-snipe: ok\n',
        'v144/v144-franky.txt': shipwrightReport({ name: 'v144-franky' }),
      },
    });
    const call = scored.calls.find((c) => c.id === 't48');
    const kept = scored.calls.find((c) => c.id === 'n1');
    assert.equal(call.transcript, 'v144/v144-franky.txt');
    assert.equal(call.wave, 'v144');
    assert.equal(call.bucket, 'break');
    assert.deepEqual(call.breaks, ['signature']);
    assert.equal(kept.bucket, 'pass');
    assert.equal(kept.transcript, 'v144/v144-usopp.txt');
  });
});

describe('conformance script (v1 46)', () => {
  it('prints plain-text rates from a git directory and changes no file under it', async () => {
    await load();
    const root = mkdtempSync(join(tmpdir(), 'nakama-conf-'));
    try {
      const ship = startLine();
      writeGitDir(root, {
        log: [ship, resultLine(ship, 'DONE shipwright wave-ship: ok')],
        transcripts: { 'wave/wave-agent.txt': shipwrightReport() },
      });
      const before = snapshot(root);
      const r = runCli(root);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /role shipwright:/);
      assert.match(r.stdout, /model model-a:/);
      assert.match(r.stdout, /wave wave:/);
      assert.doesNotMatch(r.stdout, /\u001b\[/);
      assert.deepEqual(snapshot(root), before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('names no harness, model, provider or persona in the script or the doctor card line', async () => {
    await load();
    const script = readFileSync(KIT_SCRIPT, 'utf8');
    assert.doesNotMatch(script, HARNESS_OR_PERSONA);
    const doctor = readFileSync(DOCTOR, 'utf8');
    const line = doctor.split('\n').find((l) => /conformance/i.test(l));
    assert.ok(line, 'doctor card has no conformance line');
    assert.doesNotMatch(line, HARNESS_OR_PERSONA);
    assert.match(line, /after each wave/i);
    assert.match(line, /rate/i);
    assert.match(line, /transcripts under `?\.git\/transcripts\/<wave>\/`?/i);
    assert.match(line, /two waves in a row/);
    assert.match(line, /never committed/);
  });

  it('is listed in kit/manifest.d so the installer copies it', async () => {
    await load();
    const dir = join(REPO_ROOT, 'kit/manifest.d');
    const listed = readdirSync(dir)
      .filter((f) => f.endsWith('.manifest'))
      .some((f) => readFileSync(join(dir, f), 'utf8').includes('scripts/conformance.mjs'));
    assert.equal(listed, true);
    assert.equal(existsSync(SCRIPT), true);
  });
});
