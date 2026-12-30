import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../kit/docs/agents/${name}`, import.meta.url), 'utf8');
const staffing = JSON.parse(read('staffing.json'));

// Case-sensitive, so the verb "may" is not a month.
const MONTH = '(Jan(uary)?|Feb(ruary)?|Mar(ch)?|Apr(il)?|May|June?|July?|Aug(ust)?|Sep(t(ember)?)?|Oct(ober)?|Nov(ember)?|Dec(ember)?)';
const COUNT = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)';

// One person's quotas, plans, dates and trial records must not ship.
const PERSONAL = {
  // Numeric (ISO or slashed) and month-name dates.
  date: new RegExp([
    /\b\d{4}-\d{2}(-\d{2})?\b/,
    /\b\d{1,2}\/\d{1,2}\/(\d{4}|\d{2})\b/,
    new RegExp(`\\b${MONTH}\\.? (\\d{4}|\\d{1,2}(st|nd|rd|th)?)\\b`),
    new RegExp(`\\b\\d{1,2}(st|nd|rd|th)? ${MONTH}\\b`),
  ].map((r) => r.source).join('|')),
  'one person\'s quota or plan': /\b(captain'?s?|my|our)\b[^.;]{0,40}\b(quota|allowance|plan|subscription|usage)\b|\bChatGPT plan\b|\bquota is out\b/i,
  // Past results: scores, counts and what a trial or check did.
  'trial record': new RegExp([
    /\b\d+ (of \d+|verdicts|builds|misses)\b|\bof ours\b|\bbuild trial\b|\btrial (passed|record of)\b|\breplay\b|\bnot yet (been )?tried\b|\bno evidence yet\b|\blive run\b|\bchecked on\b/,
    /\b\d+ ?\/ ?\d+\b/,
    new RegExp(`\\b${COUNT} of (the )?${COUNT}\\b`),
    new RegExp(`\\b(passed|failed|missed) ${COUNT}\\b`),
    /\btrial (failed|passed)\b|\b(my|our|last|previous) (\w+ )?trial\b/,
  ].map((r) => r.source).join('|'), 'i'),
};

// The row texts are stricter: a row's note only says what the row is for.
const ROW_TEXT = /\b(quota|allowance|plan|subscription|captain|evidence|numbers|precision)\b/i;

const rowTexts = () => [
  ['$comment', staffing.$comment],
  ...Object.entries(staffing.roles).flatMap(([role, rows]) => rows.flatMap((row, i) =>
    ['when', 'warn', 'note'].filter((key) => row[key] !== undefined).map((key) => [`${role}[${i}].${key}`, row[key]]))),
];

describe('shipped staffing carries no personal notes (ticket 154)', () => {
  for (const name of ['staffing.json', 'staffing-guide.md']) {
    for (const [kind, pattern] of Object.entries(PERSONAL)) {
      it(`${name} has no ${kind} text`, () => {
        const found = read(name).split('\n').map((line) => line.match(pattern)?.[0]).filter(Boolean);
        assert.deepEqual(found, []);
      });
    }
  }

  // The patterns are only as good as what they catch: each sample must trip its kind.
  const SAMPLES = {
    date: [
      'Checked 2026-12-21.',
      'Our last trial failed 2/3 checks on 12/01/2026.',
      'Quota returns January 15.',
      'Picked on 15 Jan 2027.',
      'Moved up in Dec. 2026.',
    ],
    'trial record': [
      'Our last trial failed 2/3 checks on 12/01/2026.',
      'The trial failed review.',
      'It scored 2/3.',
      'It missed two of three checks.',
      'Passed 4 checks and failed 1.',
      'Its known-answer replay found nothing.',
    ],
  };

  for (const [kind, samples] of Object.entries(SAMPLES)) {
    it(`catches ${kind} text in each sample`, () => {
      assert.deepEqual(samples.filter((sample) => !PERSONAL[kind].test(sample)), []);
    });
  }

  it('keeps the agy sniper row to merged-ticket replays while at trial', () => {
    const row = staffing.roles.sniper.find((r) => r.harness === 'agy');
    assert.equal(row.rung, 'trial');
    assert.match(row.when, /while at trial, replays of merged tickets only/);
  });

  it('row texts only say what a row is for', () => {
    const found = rowTexts().filter(([, text]) => ROW_TEXT.test(text)).map(([at, text]) => `${at}: ${text.match(ROW_TEXT)[0]}`);
    assert.deepEqual(found, []);
  });
});
