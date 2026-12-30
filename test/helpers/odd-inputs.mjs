// Odd paths and strings to feed a function, so a builder meets them before a reviewer does.
// It builds strings only: no disk, no commands. No shrinking of a failing input.
// A longer run by hand: ODD_SEED=<0..4294967295> node --test <file>

export const PIECES = [
  'a', ' ', '\u00a0', 'é', 'e\u0301', "'", '"', '.', '..', '/', 'dir/', '\n', '\r\n', '\u2028',
  '-rf', '~', ':', '*', '$', '\\', 'n'.repeat(300),
];

function fixedSeed() {
  const text = process.env.ODD_SEED;
  if (text === undefined) return 1;
  if (!/^\d+$/.test(text) || Number(text) > 0xffffffff) {
    throw new Error(`ODD_SEED must be a whole number from 0 to 4294967295, not "${text}"`);
  }
  return Number(text);
}

// mulberry32: a small seeded generator; returns a whole number below n.
function random(seed) {
  let state = seed >>> 0;
  return (n) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 0x100000000) * n);
  };
}

/** Every piece alone, then `count` mixes of 2 to 5 pieces, joined bare or with a slash. */
export function oddInputs({ seed = fixedSeed(), count = 2000 } = {}) {
  const below = random(seed);
  const piece = () => PIECES[below(PIECES.length)];
  const mix = () => {
    let out = piece();
    for (let left = 1 + below(4); left > 0; left -= 1) out += (below(2) ? '/' : '') + piece();
    return out;
  };
  return [...PIECES, ...Array.from({ length: count }, mix)];
}

/** Run `check(input)` on each odd input; a throw is rethrown with the seed and the input. */
export function checkOdd(check, { seed = fixedSeed(), count } = {}) {
  for (const input of oddInputs({ seed, count })) {
    try {
      check(input);
    } catch (cause) {
      throw new Error(`odd input failed, ODD_SEED=${seed} input=${JSON.stringify(input)}: ${cause?.message ?? cause}`, { cause });
    }
  }
}
