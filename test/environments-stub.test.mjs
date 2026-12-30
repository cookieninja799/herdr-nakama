import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REPO_ROOT,
  createScratchRepo,
  runInstaller,
} from './helpers/scratch-repo.mjs';
import { scanFiles, loadPatterns } from '../scripts/personal-data.mjs';

const STUB_SRC = join(REPO_ROOT, 'kit', 'docs', 'agents', 'environments.md');
const PATTERNS_FILE = join(REPO_ROOT, 'scripts', 'personal-data-patterns.txt');

// Backtick spans that are allowed as plain words in the stub, on purpose.
const PLAIN_SPANS = new Set(['lane', 'herdr machine list']);

// One behavioural check on the stub text: returns the list of offences, so it
// can be tried on bad input too (see the helper's own test below).
function stubOffences(stub) {
  const offences = [];
  // Every machine-key slot is any list line (after optional spaces: -, *, +,
  // or a number and a dot or paren, then a space). The slot's key, the text up
  // to the first colon, must be exactly <herdr-label> with its backticks, a
  // list line with no colon is an offence, and there must be at least three
  // slots, one per section.
  const slotSpans = [];
  for (const line of stub.split('\n')) {
    const m = /^ *(?:[-*+]|\d+[.)]) (.*)$/.exec(line);
    if (!m) continue;
    const colon = m[1].indexOf(':');
    if (colon === -1) {
      offences.push(`list line has no colon, so no machine key slot: ${line.trim()}`);
      continue;
    }
    const slot = m[1].slice(0, colon);
    slotSpans.push(slot);
    if (slot !== '`<herdr-label>`') {
      offences.push(`machine key slot is not \`<herdr-label>\`: ${slot}`);
    }
  }
  if (slotSpans.length < 3) {
    offences.push(`expected at least three machine key slots (one per section), found ${slotSpans.length}`);
  }
  // Every backtick span is either a <...> placeholder or one of the two plain
  // words the stub uses on purpose; anything else is an offence.
  for (const match of stub.matchAll(/`[^`\n]+`/g)) {
    const span = match[0].slice(1, -1);
    if (span.startsWith('<') && span.endsWith('>')) continue;
    if (PLAIN_SPANS.has(span)) continue;
    offences.push(`backtick span is not a <...> placeholder nor an allowed plain word: \`${span}\``);
  }
  return offences;
}

describe('environments doc stub (onboarding 05)', () => {
  it('a scratch install writes the stub when absent', () => {
    const repo = createScratchRepo();
    try {
      const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);

      const installed = join(repo.dir, 'docs', 'agents', 'environments.md');
      assert.ok(existsSync(installed), 'docs/agents/environments.md should exist');
      assert.equal(
        readFileSync(installed, 'utf8'),
        readFileSync(STUB_SRC, 'utf8'),
        'the installed stub should match the kit source',
      );
    } finally {
      repo.cleanup();
    }
  });

  it('a scratch install leaves an existing environments doc unchanged', () => {
    const repo = createScratchRepo();
    try {
      // The repo already has its own environments doc, with words of its own.
      mkdirSync(join(repo.dir, 'docs', 'agents'), { recursive: true });
      writeFileSync(join(repo.dir, 'docs', 'agents', 'environments.md'), 'my own notes\n');
      const result = runInstaller(repo.dir, { args: ['--skip-skills'] });
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.equal(
        readFileSync(join(repo.dir, 'docs', 'agents', 'environments.md'), 'utf8'),
        'my own notes\n',
        'an existing environments doc must be left unchanged',
      );
      assert.match(result.stdout, /skip\s+docs\/agents\/environments\.md/);
    } finally {
      repo.cleanup();
    }
  });

  it('names the machine by its Herdr label, the same word as a staffing row lane, with placeholders only', () => {
    const stub = readFileSync(STUB_SRC, 'utf8');
    // The machine key is the machine's Herdr label, exactly as `herdr machine list` shows it.
    assert.match(stub, /machine key is the machine's Herdr label/i);
    assert.match(stub, /herdr machine list/);
    // The same word is a staffing row's `lane`.
    assert.match(stub, /same word .* `lane`/);
    // Placeholders only: <herdr-label> stands in for a real label, and the
    // stub carries no slot named after any other (real or made-up) label.
    assert.match(stub, /<herdr-label>/);
    assert.deepEqual(stubOffences(stub), [], 'the stub holds placeholders only, nothing else');
    // A hostname-like or address-like label is a reason to rename it in Herdr.
    assert.match(stub, /hostname or an address/i);
    assert.match(stub, /renam/i);
    assert.match(stub, /Herdr/);
  });

  it('has the three sections and points at the staffing guide lane section', () => {
    const stub = readFileSync(STUB_SRC, 'utf8');
    assert.match(stub, /^## What each machine can run$/m);
    assert.match(stub, /^## How the project is run and looked at on it$/m);
    assert.match(stub, /^## Traps found$/m);
    // The runtime check lives under the run-and-look section.
    assert.match(stub, /runtime check/i);
    // A pointer to the staffing guide's lane section, in the installed layout:
    // environments.md installs beside staffing-guide.md under docs/agents/.
    assert.match(stub, /\[the staffing guide\]\(staffing-guide\.md\)/);
    assert.match(stub, /lane section/);
  });

  it('holds no real machine label, hostname, IP or home path', () => {
    // The generic personal-data patterns catch hostnames, IPs and home paths...
    const patterns = loadPatterns(PATTERNS_FILE);
    const findings = scanFiles([STUB_SRC], { patterns, exactStrings: [] });
    assert.deepEqual(findings, []);
    // ...and this check catches a plain machine label that none of them would.
    assert.deepEqual(stubOffences(readFileSync(STUB_SRC, 'utf8')), [], 'no real machine label in the stub');
  });

  it('the stubOffences helper can fail: a made-up slot label is an offence, the real stub is clean', () => {
    const stub = readFileSync(STUB_SRC, 'utf8');
    const patterns = loadPatterns(PATTERNS_FILE);
    // Unchanged: no offences.
    assert.deepEqual(stubOffences(stub), []);
    // One slot doctored to an obviously fake label: an offence is reported.
    const doctored = stub.replace(
      '- `<herdr-label>`: what this machine',
      '- `build-box-7`: what this machine',
    );
    assert.notEqual(doctored, stub, 'the doctoring must actually change the stub');
    const offences = stubOffences(doctored);
    assert.ok(offences.length > 0, 'a made-up label in a slot must be an offence');
    assert.ok(
      offences.some((o) => o.includes('build-box-7')),
      `the offence should name the made-up label, got: ${offences.join('; ')}`,
    );
    // A real label written as an ordinary list line in any marker style, with
    // or without backticks on the key, is an offence too: the helper must not
    // depend on the "- `X`:" shape.
    for (const line of ['- build-box-7: extra', '* `build-box-7`: extra', '1. build-box-7: extra']) {
      const withLine = `${stub}\n${line}\n`;
      const lineOffences = stubOffences(withLine);
      assert.ok(
        lineOffences.some((o) => o.includes('build-box-7')),
        `adding \`${line}\` must be an offence, got: ${lineOffences.join('; ') || '(none)'}`,
      );
      // The made-up label itself matches none of the personal-data patterns;
      // only this helper catches it, which is why the helper's rule matters.
      const dir = mkdtempSync(join(tmpdir(), 'on05-'));
      try {
        const file = join(dir, 'environments.md');
        writeFileSync(file, withLine);
        assert.deepEqual(
          scanFiles([file], { patterns, exactStrings: [] }),
          [],
          `the personal-data patterns should NOT catch \`${line}\` (the helper does)`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('never mentions a machine overlay and holds no lane table, only the pointer', () => {
    const stub = readFileSync(STUB_SRC, 'utf8');
    assert.doesNotMatch(stub, /overlay/i);
    assert.doesNotMatch(stub, /machine-overlay\.json/);
    // No lane table: no Markdown table rows.
    assert.ok(
      !stub.split('\n').some((line) => /^\s*\|/.test(line)),
      'the stub holds no table, only a pointer to the lane section',
    );
  });
});