// The wave brief names who runs a command when its writer is refused it too (v1 323).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lines = readFileSync(join(root, 'kit/templates/wave-brief.md'), 'utf8').split('\n');
const lineWith = (start) => {
  const hits = lines.filter((l) => l.startsWith(start));
  assert.equal(hits.length, 1, `one line that starts with "${start}"`);
  return hits[0];
};

describe('wave brief: the captain is the last fallback', () => {
  it('for the freshness script', () => {
    assert.match(lineWith('- Before the wave, run '), /the writer of the brief runs it\. Where the writer is refused it too, the captain runs it\./);
  });

  it('for the transcripts folder, before the wave starts', () => {
    assert.match(lineWith('1. **The cook.**'), /the writer of the brief creates the folder before the wave starts\. Where the writer is refused it too, the captain creates it, also before the wave starts\./);
  });
});
