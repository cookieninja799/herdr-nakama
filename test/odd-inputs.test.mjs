import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { PIECES, checkOdd, oddInputs } from './helpers/odd-inputs.mjs';

const helper = new URL('./helpers/odd-inputs.mjs', import.meta.url).href;

// The inputs a fresh process makes, with ODD_SEED set or not.
function inputsWith(seed) {
  const env = { ...process.env };
  delete env.ODD_SEED;
  if (seed !== undefined) env.ODD_SEED = seed;
  const code = `import { oddInputs } from ${JSON.stringify(helper)}; console.log(JSON.stringify(oddInputs()));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', stdio: 'pipe' }));
}

describe('odd inputs (v1 278)', () => {
  it('gives the same inputs for the same seed, and others for another', () => {
    assert.deepEqual(oddInputs({ seed: 7 }), oddInputs({ seed: 7 }));
    assert.notDeepEqual(oddInputs({ seed: 7 }), oddInputs({ seed: 8 }));
  });

  it('takes the seed from ODD_SEED, and a fixed one without it', () => {
    assert.deepEqual(inputsWith(undefined), inputsWith(undefined));
    assert.deepEqual(inputsWith('7'), oddInputs({ seed: 7 }));
    assert.notDeepEqual(inputsWith('7'), inputsWith(undefined));
    for (const bad of ['', 'x', '1.5', '-1', '4294967296']) {
      assert.throws(() => inputsWith(bad), /ODD_SEED/, JSON.stringify(bad));
    }
  });

  it('names the seed and the input of a failing check, and that seed brings it back', () => {
    // Fails on the first mix, which differs from seed to seed; every seed shares the pieces.
    const check = "(input) => { if (!PIECES.includes(input)) throw new Error('a mix'); }";
    const mix = (seed) => oddInputs({ seed })[PIECES.length];
    assert.notEqual(mix(7), mix(1));
    let first;
    try {
      checkOdd((input) => { if (!PIECES.includes(input)) throw new Error('a mix'); }, { seed: 7 });
    } catch (err) {
      first = err;
    }
    assert.ok(first, 'the check did not fail');
    assert.ok(first.message.includes(`input=${JSON.stringify(mix(7))}:`), first.message);
    assert.equal(first.cause.message, 'a mix');
    // Replay as by hand: a fresh process, with only the seed the message names.
    const seed = /ODD_SEED=(\d+)/.exec(first.message)?.[1];
    assert.equal(seed, '7', first.message);
    const code = `import { PIECES, checkOdd } from ${JSON.stringify(helper)};
      try { checkOdd(${check}); } catch (err) { console.log(JSON.stringify(err.message)); }`;
    const replay = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, ODD_SEED: seed }, encoding: 'utf8', stdio: 'pipe',
    });
    assert.equal(JSON.parse(replay), first.message);
  });

  it('uses every piece of the fixed list in a default run', () => {
    const inputs = oddInputs();
    // Whole inputs: ".." holds ".", so a piece found inside another proves nothing.
    for (const piece of PIECES) assert.ok(inputs.includes(piece), JSON.stringify(piece));
    // The kinds the ticket names, so one dropped from the list itself shows too.
    for (const piece of [' ', '\u00a0', 'é', "'", '"', '..', 'dir/', '\n', '-rf']) {
      assert.ok(PIECES.includes(piece), JSON.stringify(piece));
    }
    assert.ok(PIECES.some((piece) => piece.length > 255), 'a very long name');
  });
});
