import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { toRootWorkflow } from './helpers/workflow-mirror.mjs';

// This repo dogfoods the kit: a root docs/agents/ file that also exists in
// kit/docs/agents/ must be identical, but for workflow.md's links into the kit. domain.md has no kit twin (repo-specific).
describe('root docs/agents mirrors kit', () => {
  it('mirrored files are identical', () => {
    const kitDir = join(REPO_ROOT, 'kit', 'docs', 'agents');
    const mirrored = readdirSync(join(REPO_ROOT, 'docs', 'agents'))
      .filter((f) => existsSync(join(kitDir, f)));
    assert.ok(mirrored.length > 0);
    for (const f of mirrored) {
      const kit = readFileSync(join(kitDir, f), 'utf8');
      assert.equal(
        readFileSync(join(REPO_ROOT, 'docs', 'agents', f), 'utf8'),
        f === 'workflow.md' ? toRootWorkflow(kit) : kit,
        `docs/agents/${f} drifted from kit/docs/agents/${f}`,
      );
    }
  });
});

// The plan check flags `status-mismatch` when a ticket and its spec row differ, so
// every page that tells an asker to park a ticket names both.
describe('pages that tell an asker to set needs-info', () => {
  const asks = [
    ['workflow.md', 'A nakama that needs the captain'],
    ['issue-tracker.md', '- **Open question:**'],
  ];
  for (const dir of ['kit/docs/agents', 'docs/agents']) {
    for (const [page, start] of asks) {
      it(`${dir}/${page} names the ticket and its spec row`, () => {
        const line = readFileSync(join(REPO_ROOT, dir, page), 'utf8')
          .split('\n')
          .find((l) => l.startsWith(start));
        assert.match(line ?? '', /\bsets? the ticket's `Status:` and its row in the spec's ticket table to `needs-info`/i);
      });
    }
  }
});
