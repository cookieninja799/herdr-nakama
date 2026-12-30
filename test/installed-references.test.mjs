import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// These examples explain ticket naming, review, wave approval and call-log matching.
const examples = new Map([
  ['docs/agents/dispatch.md', ['`crew-expansion` ticket 11 is `ce11`', '`v1-33` is ticket 33']],
  ['docs/agents/roles/navigator.md', ["I'll proceed with ticket 01 meanwhile"]],
  ['docs/agents/roles/README.md', ['DONE shipwright ticket-29: 29 committed']],
  ['docs/agents/roles/briefs/wave-helmsman.md', ["the ticket's number, as in `ticket-47`"]],
  ['scripts/call-log.mjs', ['both have a ticket 27 are told apart']],
  ['scripts/land.mjs', ['"v1-33" is 33', '"crew-visibility" is "cv"']],
]);
// The shipped Matt Pocock skills stay unchanged, so the sample links in their templates open nothing here.
for (const home of ['.agents', '.claude']) {
  examples.set(`${home}/skills/domain-modeling/GLOSSARY-FORMAT.md`,
    ['ordering', 'billing', 'fulfillment'].map((context) => `](./src/${context}/GLOSSARY.md)`));
  examples.set(`${home}/skills/wayfinder/SKILL.md`, ['[<closed ticket title>](link)']);
}
const namedPlans = 'codex-onboarding|crew-expansion|crew-habits|crew-visibility|herdr-first|multi-lane';
const plans = `v1|onboarding|push-back|pace|${namedPlans}`;
const citation = new RegExp(
  String.raw`\b(?:ticket|${plans})(?:\s+#?|-|#)\d+\b|docs/plans/(?:${plans})\b` +
  String.raw`|\b(?:${namedPlans}|run log|sibling project)\b|\b(?:${plans}) plan\b|\bplan (?:${plans})\b`, 'i',
);

function opens(path, link) {
  const [file, fragment] = link.split('#');
  const target = file ? join(dirname(path), decodeURIComponent(file)) : path;
  if (!existsSync(target)) return false;
  if (!fragment) return true;
  const id = decodeURIComponent(fragment);
  const headings = readFileSync(target, 'utf8').replace(/^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1/gm, '').matchAll(/^#{1,6}\s+(.+)$/gm);
  const seen = new Set();
  for (const [, heading] of headings) {
    const slug = heading.trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-');
    let anchor = slug;
    for (let n = 1; seen.has(anchor); n++) anchor = `${slug}-${n}`;
    if (anchor === id) return true;
    seen.add(anchor);
  }
  return false;
}

test('installed references open locally and public comments cite no internal tickets', (t) => {
  const repo = createScratchRepo();
  t.after(() => repo.cleanup());
  // A PATH without npx installs the bundled skills offline.
  const bin = createFakeBin();
  t.after(() => bin.cleanup());
  const result = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
  assert.equal(result.status, 0, result.stderr);
  for (const skill of readdirSync(join(REPO_ROOT, 'kit/skills'))) {
    for (const home of ['.agents', '.claude']) {
      assert.ok(existsSync(join(repo.dir, home, 'skills', skill, 'SKILL.md')), `${home}: missing ${skill}`);
    }
  }
  const problems = [];

  function check(root, file) {
    const path = join(root, file);
    if (!statSync(path).isFile()) return;
    let text = readFileSync(path, 'utf8');
    for (const example of examples.get(file) ?? []) text = text.replace(example, '');
    for (const [index, line] of text.split('\n').entries()) {
      const match = line.replace(/[`*]/g, '').match(citation);
      if (match) problems.push(`${file}:${index + 1}: ${match[0]}`);
    }
    if (!file.endsWith('.md')) return;
    for (const [, link] of text.matchAll(/(?:\]\(|^ {0,3}\[[^\]^]+\]:[ \t]+)([^)\s]+)/gm)) {
      if (/^[a-z]+:/i.test(link)) continue;
      if (file === 'docs/agents/issue-tracker.md' && link === 'issues/01-first-slice.md') continue;
      if (!opens(path, link)) problems.push(`${file}: ${link}`);
    }
  }

  for (const file of readdirSync(repo.dir, { recursive: true })) {
    if (!file.startsWith('.git/')) check(repo.dir, file);
  }
  check(REPO_ROOT, 'install.sh');
  for (const name of readdirSync(join(REPO_ROOT, 'kit/manifest.d'))) {
    check(REPO_ROOT, join('kit/manifest.d', name));
  }
  assert.deepEqual(problems, []);
});
