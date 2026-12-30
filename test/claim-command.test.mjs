import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// v1 232: a pointer to the claim rule alone was read and skipped by an agy build.
// The card must carry the command to run, at the path the installer puts it.
describe('the shipwright card names the claim command', () => {
  it('names a runnable command on the claim-rule line, at its installed path', () => {
    const card = readFileSync(join(REPO_ROOT, 'kit/docs/agents/roles/shipwright.md'), 'utf8');
    const line = card.split('\n').find((l) => l.includes('claim rule'));
    const command = /`node (\S*crew-status\.mjs)/.exec(line ?? '');
    assert.ok(command, 'the claim-rule line names no command to run');
    const manifest = readFileSync(join(REPO_ROOT, 'kit/manifest.d/52-crew-status.manifest'), 'utf8');
    const installed = manifest.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(':')[1]);
    assert.ok(installed.includes(command[1]), `${command[1]} is not where the installer puts it`);
    const source = /source tree: `node (\S*crew-status\.mjs)/.exec(line);
    assert.ok(source && existsSync(join(REPO_ROOT, source[1])), 'the line names no command that exists in the source tree');
  });
});
