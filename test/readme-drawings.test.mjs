// Checks for the README drawings added from loop-chart-2 and public-ship-2.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { loadPatterns, scanFiles } from '../scripts/personal-data.mjs';
import { pngProblems } from '../scripts/export-public.mjs';

const IMAGES_DIR = join(REPO_ROOT, 'docs/images');
const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
const crewSection = readme.split('\n## How the crew is set up\n')[1]?.split('\n## ')[0] ?? '';

const LOOP_FILES = [
  'docs/images/loop-whole-light.png',
  'docs/images/loop-whole-dark.png',
  'docs/images/loop-build-light.png',
  'docs/images/loop-build-dark.png',
];
const SHIP_FILE = 'docs/images/aboard.png';
const ADDED_FILES = [...LOOP_FILES, SHIP_FILE];

const CHARACTER_NAMES = /\b(luffy|zoro|nami|usopp|sanji|chopper|robin|franky|brook|jinbe)\b/i;

function unescapeAttr(s) {
  return s.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>');
}

function findPictureBlock(darkSrc, lightSrc) {
  const re = new RegExp(
    `<picture>\\s*<source media="\\(prefers-color-scheme: dark\\)" srcset="${darkSrc.replace(/\./g, '\\.')}">\\s*<img src="${lightSrc.replace(/\./g, '\\.')}" alt="([^"]+)" width="100%">\\s*</picture>`,
  );
  return crewSection.match(re);
}

test('single drawing files exist, are non-empty, and no -pair files are copied', () => {
  for (const rel of ADDED_FILES) {
    const full = join(REPO_ROOT, rel);
    assert.ok(existsSync(full), `missing ${rel}`);
    assert.ok(statSync(full).size > 0, `empty ${rel}`);
  }
  const pairs = readdirSync(IMAGES_DIR).filter((name) => name.includes('-pair'));
  assert.deepEqual(pairs, [], `unexpected pair files: ${pairs.join(', ')}`);
});

test('both loop charts use <picture> with prefers-color-scheme dark/light pairs in one place', () => {
  const whole = findPictureBlock('docs/images/loop-whole-dark.png', 'docs/images/loop-whole-light.png');
  const build = findPictureBlock('docs/images/loop-build-dark.png', 'docs/images/loop-build-light.png');
  assert.ok(whole, 'missing whole-loop <picture> block in How the crew is set up');
  assert.ok(build, 'missing build-loop <picture> block in How the crew is set up');
  for (const match of [whole, build]) {
    const alt = unescapeAttr(match[1]);
    assert.ok(alt.length > 50, `alt text too short: ${alt}`);
    assert.doesNotMatch(alt, CHARACTER_NAMES);
  }
});

test('planned ship PNG is shown in the same section with planned/sample/coming-soon wording', () => {
  const shipMatch = crewSection.match(/<img src="docs\/images\/aboard\.png" alt="([^"]+)" width="100%">/);
  assert.ok(shipMatch, 'missing aboard.png <img> in How the crew is set up');
  const alt = unescapeAttr(shipMatch[1]);
  assert.match(alt, /planned/i);
  assert.match(alt, /sample data/i);
  assert.match(alt, /coming soon/i);
  assert.doesNotMatch(alt, CHARACTER_NAMES);
  assert.match(crewSection, /<p align="center"><sub>A drawing of what is planned\. Sample data\. Coming soon\.<\/sub><\/p>/);
});

test('all five added PNGs are valid PNGs with allowed chunks only', () => {
  for (const rel of ADDED_FILES) {
    assert.deepEqual(pngProblems(readFileSync(join(REPO_ROOT, rel))), [], rel);
  }
});

test('README additions stay out of tables and contain no personal data or character names', () => {
  assert.doesNotMatch(crewSection, /<table>/);
  const blockStart = crewSection.indexOf('docs/images/loop-whole-dark.png');
  const blockEnd = crewSection.indexOf('A drawing of what is planned. Sample data. Coming soon.');
  assert.ok(blockStart > 0 && blockEnd > blockStart, 'drawings block missing or out of order');
  const block = crewSection.slice(blockStart, blockEnd + 80);
  assert.doesNotMatch(block, CHARACTER_NAMES);
  const patterns = loadPatterns(join(REPO_ROOT, 'scripts/personal-data-patterns.txt'));
  assert.deepEqual(scanFiles([join(REPO_ROOT, 'README.md')], { patterns }), []);
});

test('every added drawing file is referenced inside How the crew is set up only', () => {
  const rest = readme.replace(crewSection, '');
  for (const rel of ADDED_FILES) {
    assert.ok(crewSection.includes(rel), `${rel} missing from How the crew is set up`);
    assert.ok(!rest.includes(rel), `${rel} also appears outside How the crew is set up`);
  }
});
