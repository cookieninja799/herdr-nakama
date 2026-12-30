import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

describe('installer: existing instruction files (seam 1)', () => {
  it('only AGENTS.md exists: keeps existing lines outside markers and creates CLAUDE.md', () => {
    const repo = createScratchRepo();
    try {
      const existingAgents = '# My Project\n\nKeep this rule.\n';
      writeFileSync(join(repo.dir, 'AGENTS.md'), existingAgents);

      const first = runInstaller(repo.dir);
      assert.equal(first.status, 0, `stderr: ${first.stderr}`);

      const agentsAfterFirst = readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8');
      assert.ok(agentsAfterFirst.includes('# My Project\n\nKeep this rule.'));
      assert.equal(
        (agentsAfterFirst.match(/<!-- herdr-nakama:start -->/g) ?? []).length,
        1,
      );
      assert.equal(
        (agentsAfterFirst.match(/<!-- herdr-nakama:end -->/g) ?? []).length,
        1,
      );

      assert.ok(existsSync(join(repo.dir, 'CLAUDE.md')));
      const claude = readFileSync(join(repo.dir, 'CLAUDE.md'), 'utf8');
      assert.equal((claude.match(/^@AGENTS\.md$/gm) ?? []).length, 1);

      const second = runInstaller(repo.dir);
      assert.equal(second.status, 0, `stderr: ${second.stderr}`);
      const agentsAfterSecond = readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8');
      assert.equal(agentsAfterSecond, agentsAfterFirst);
    } finally {
      repo.cleanup();
    }
  });

  it('neither file exists: creates both and re-run never duplicates markers or import', () => {
    const repo = createScratchRepo();
    try {
      const first = runInstaller(repo.dir);
      assert.equal(first.status, 0, `stderr: ${first.stderr}`);

      const agentsFirst = readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8');
      const claudeFirst = readFileSync(join(repo.dir, 'CLAUDE.md'), 'utf8');
      assert.equal((agentsFirst.match(/<!-- herdr-nakama:start -->/g) ?? []).length, 1);
      assert.equal((agentsFirst.match(/<!-- herdr-nakama:end -->/g) ?? []).length, 1);
      assert.equal((claudeFirst.match(/^@AGENTS\.md$/gm) ?? []).length, 1);

      const second = runInstaller(repo.dir);
      assert.equal(second.status, 0, `stderr: ${second.stderr}`);
      assert.equal(readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8'), agentsFirst);
      assert.equal(readFileSync(join(repo.dir, 'CLAUDE.md'), 'utf8'), claudeFirst);
    } finally {
      repo.cleanup();
    }
  });

  it('only CLAUDE.md exists: creates AGENTS.md, preserves CLAUDE.md, adds import once', () => {
    const repo = createScratchRepo();
    try {
      const existingClaude = '# Claude notes\n\nDo not delete this.\n';
      writeFileSync(join(repo.dir, 'CLAUDE.md'), existingClaude);

      const first = runInstaller(repo.dir);
      assert.equal(first.status, 0, `stderr: ${first.stderr}`);

      assert.ok(existsSync(join(repo.dir, 'AGENTS.md')));
      const agents = readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8');
      assert.match(agents, /<!-- herdr-nakama:start -->/);
      assert.match(agents, /<!-- herdr-nakama:end -->/);

      const claudeAfterFirst = readFileSync(join(repo.dir, 'CLAUDE.md'), 'utf8');
      assert.ok(claudeAfterFirst.includes('# Claude notes\n\nDo not delete this.'));
      assert.equal((claudeAfterFirst.match(/^@AGENTS\.md$/gm) ?? []).length, 1);

      const second = runInstaller(repo.dir);
      assert.equal(second.status, 0, `stderr: ${second.stderr}`);
      assert.equal(readFileSync(join(repo.dir, 'CLAUDE.md'), 'utf8'), claudeAfterFirst);
    } finally {
      repo.cleanup();
    }
  });

  it('both files exist: preserves both, adds markers and import once, and is idempotent on re-run', () => {
    const repo = createScratchRepo();
    try {
      writeFileSync(join(repo.dir, 'AGENTS.md'), '# Repo Agents\n\nCustom rule.\n');
      writeFileSync(join(repo.dir, 'CLAUDE.md'), '# Repo Claude\n\nCustom claude note.\n');

      const first = runInstaller(repo.dir);
      assert.equal(first.status, 0, `stderr: ${first.stderr}`);

      const agentsFirst = readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8');
      const claudeFirst = readFileSync(join(repo.dir, 'CLAUDE.md'), 'utf8');
      assert.ok(agentsFirst.includes('# Repo Agents\n\nCustom rule.'));
      assert.equal((agentsFirst.match(/<!-- herdr-nakama:start -->/g) ?? []).length, 1);
      assert.ok(claudeFirst.includes('# Repo Claude\n\nCustom claude note.'));
      assert.equal((claudeFirst.match(/^@AGENTS\.md$/gm) ?? []).length, 1);

      const second = runInstaller(repo.dir);
      assert.equal(second.status, 0, `stderr: ${second.stderr}`);
      assert.equal(readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8'), agentsFirst);
      assert.equal(readFileSync(join(repo.dir, 'CLAUDE.md'), 'utf8'), claudeFirst);
    } finally {
      repo.cleanup();
    }
  });

  it('re-running updates only the marked section in place and keeps lines before and after', () => {
    const repo = createScratchRepo();
    try {
      const before = '# Top section\n\nLine before markers.\n\n';
      const after = '\n\n# Bottom section\n\nLine after markers.\n';
      const outdated = `${before}<!-- herdr-nakama:start -->\n## Herdr Nakama\n\nOLD CONTENT\n<!-- herdr-nakama:end -->${after}`;
      writeFileSync(join(repo.dir, 'AGENTS.md'), outdated);

      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, `stderr: ${res.stderr}`);

      const updated = readFileSync(join(repo.dir, 'AGENTS.md'), 'utf8');
      assert.ok(updated.startsWith(before), 'lines before markers must be unchanged');
      assert.ok(updated.endsWith(after), 'lines after markers must be unchanged');
      assert.ok(!updated.includes('OLD CONTENT'), 'outdated marked content should be replaced');
      assert.equal((updated.match(/<!-- herdr-nakama:start -->/g) ?? []).length, 1);
      assert.equal((updated.match(/<!-- herdr-nakama:end -->/g) ?? []).length, 1);
    } finally {
      repo.cleanup();
    }
  });

  // Spelled once: written after an escape such as \n, the personal-data check reads it as an email.
  const IMPORT = '@AGENTS.md';
  const lines = (...all) => `${all.join('\n')}\n`;

  // Runs the installer twice on a CLAUDE.md and returns it: the second run must change nothing.
  function installedClaude(existing) {
    const repo = createScratchRepo();
    try {
      const path = join(repo.dir, 'CLAUDE.md');
      writeFileSync(path, existing);
      const first = runInstaller(repo.dir);
      assert.equal(first.status, 0, `stderr: ${first.stderr}`);
      const merged = readFileSync(path, 'utf8');
      const second = runInstaller(repo.dir);
      assert.equal(second.status, 0, `stderr: ${second.stderr}`);
      assert.equal(readFileSync(path, 'utf8'), merged);
      return merged;
    } finally {
      repo.cleanup();
    }
  }

  it('an import only inside a plain fenced block does not count: the import is added after it', () => {
    for (const existing of [
      lines('# Notes', '', '```', IMPORT, '```'),
      lines('# Notes', '', '~~~md', IMPORT, '~~~'),
      lines('# Notes', '', '```', IMPORT, '```').replaceAll('\n', '\r\n'),
    ]) {
      const eol = existing.includes('\r\n') ? '\r\n' : '\n';
      assert.equal(installedClaude(existing), `${existing}${eol}${IMPORT}${eol}`, JSON.stringify(existing));
    }
  });

  it('a file whose blocks are not plain keeps its import and is not given a second one (guard)', () => {
    const later = ['', '```', 'x', '```'];
    for (const existing of [
      // A fence on a list-item line, or a lone fence in a comment or in front matter.
      lines('- ```sh', '  npm test', '  ```', '', IMPORT),
      lines('1. ```sh', '   ls', '   ```', '', IMPORT, ...later),
      lines('- ```', IMPORT, ...later),
      lines('<!--', '```', '-->', IMPORT, ...later),
      lines('---', 'note: |', '  x', '```', '---', IMPORT, ...later),
      // A leading rule that is not front matter, and a fence in a list item's body.
      lines('---', '', '# Notes', '', '```yaml', 'a: 1', '---', 'b: 2', '```', '', IMPORT, ...later),
      lines('- foo', '  ```sh', '  ls', '', IMPORT, ...later),
      // 60 lines with CRLF ends after a first --- that nothing closes.
      lines('---', ...Array(58).fill('text'), IMPORT).replaceAll('\n', '\r\n'),
      // An import in a fence and an indented one outside it.
      lines('```', IMPORT, '```', '', `  ${IMPORT}`),
    ]) {
      assert.equal(installedClaude(existing), existing, JSON.stringify(existing));
    }
  });
});
