// The README's look: what must stay in the open, what a phone needs, and what v1 says that the look must keep.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { readPlainReadme } from './helpers/readme.mjs';

const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
const open = readme.replace(/<details>[\s\S]*?<\/details>/g, '');

test('the experimental note, the limits, the pilot result and the sandbox warnings are not folded', () => {
  assert.ok(!open.includes('The one command runs this kit'), 'the folds were not taken out');
  for (const words of ["**It's experimental.**", "That it's better or cheaper", 'That the work is right.', "That it's safe to leave alone.",
    'One run per side, which proves nothing either way.', 'So the crew passed the same checks', 'We recommend a sandbox.', 'pi has no built-in sandbox.',
    'so read the change before trusting it', 'may save that trust', 'You can always say no.']) assert.ok(open.includes(words), words);
});

test('every picture is in the repo, has words for those who cannot see it, and nothing GitHub strips is used', () => {
  const pictures = [...readme.matchAll(/(?:src|srcset)="(docs\/[^"]+)"|\]\((docs\/images\/[^)]+)\)/g)].map((m) => m[1] ?? m[2]);
  assert.ok(pictures.length > 20, `${pictures.length} pictures`);
  assert.deepEqual(pictures.filter((p) => !existsSync(join(REPO_ROOT, p))), []);
  assert.deepEqual(readdirSync(join(REPO_ROOT, 'docs/images')).filter((f) => !pictures.includes(`docs/images/${f}`)), [], 'a picture nothing shows');
  assert.deepEqual((readme.match(/<img [^>]*>/g) ?? []).filter((tag) => !/ alt="[^"]+"/.test(tag)), []);
  assert.doesNotMatch(readme.replace(/```[\s\S]*?```|`[^`\n]*`/g, ''), /<(script|style|iframe|svg)\b|\s(style|class|on\w+)=/i);
});

test('the steps and warnings give a phone the full width: one cell a row, the picture floating in it', () => {
  const cells = readme.match(/<tr>[\s\S]*?<\/tr>/g);
  assert.equal(cells.length, 17);
  for (const row of cells) {
    assert.equal(row.match(/<td/g).length, 1, row);
    assert.match(row, /<img align="left" [^>]*width="(72|44)"> \S/);
  }
});

test('guard: every link to a place on the page finds its heading', () => {
  const slugs = [...readme.matchAll(/^#{2,3} (.+)$|<h3>(.*?)<\/h3>/gm)].map((m) => (m[1] ?? m[2]).toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-'));
  const links = [...readme.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(links.includes('remove-an-install-you-never-committed'));
  assert.deepEqual(links.filter((l) => !slugs.includes(l)), []);
});

test('guard: what v1 added is on the page, each in its place', () => {
  const plain = readPlainReadme(REPO_ROOT);
  const section = (title) => plain.split(`\n## ${title}\n`)[1].split('\n## ')[0];
  assert.match(section('Quickstart'), /Requirements:.*\n\nThe repo needs a normal main checkout: the installer refuses/);
  assert.match(section('Install reference'), /\*\*Running it again\*\*.*\n\n\*\*Links\*\* A first install/);
  assert.match(section('Remove the kit'), /\*\*Never committed the install\?\*\*[\s\S]*herdr-nakama-diff-index/);
  assert.match(section('Remove an install you never committed'), /git commit -m 'Herdr Nakama install'/);
  assert.doesNotMatch(section('Known limits'), /Ticket worktrees do not work/);
});

test('guard: the two sections in the captain’s voice begin and end as v1 has them', () => {
  const plain = readPlainReadme(REPO_ROOT);
  for (const [title, first, last] of [['Why this exists', 'This is my personal kit', 'or one of the others slips.'], ['Where I think this is going', "I'm a software engineer", 'to build something like this now.']]) {
    const body = plain.split(`\n## ${title}\n`)[1].split('\n## ')[0].trim();
    assert.ok(body.startsWith(first) && body.endsWith(last), title);
  }
});

test('a warning or a limit a reader needs is in the open, not in a fold (review 1)', () => {
  for (const words of ['do not count on it', 'so commits are not checked', 'until then commits in the clone are not checked', 'in your own sessions as well as crew panes',
    'It catches slips, not someone determined to get round it.', 'a pi-only install stops', 'With Grok Build, install and first start are not tested.',
    'The kit does not stop an Antigravity navigator from editing product files.', 'its sandbox stopped it from running the test', 'between the last fetch and the push',
    'can bring removed commits back', 'It deletes a branch named', 'and commits fail', 'can skip the kit’s checks without a message']) assert.ok(open.includes(words), words);
});
