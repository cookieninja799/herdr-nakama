// v1 265: the installer says what it changes for your other tools.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

const IGNORE = /^May check the kit's files: .*$/m;
const LINK = /^.* leads out of this repo.*$/m;

function install(files = {}, { args = [], prepare } = {}) {
  const repo = createScratchRepo();
  const outside = mkdtempSync(join(tmpdir(), 'nakama-outside-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo.dir, path)), { recursive: true });
      writeFileSync(join(repo.dir, path), text);
    }
    prepare?.(repo.dir, outside);
    const run = runInstaller(repo.dir, { args });
    assert.equal(run.status, 0, run.stderr);
    const hooksPath = spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'],
      { cwd: repo.dir, encoding: 'utf8' }).stdout.trim();
    return { out: run.stdout, hooksPath, outside: realpathSync(outside) };
  } finally {
    repo.cleanup();
    rmSync(outside, { recursive: true, force: true });
  }
}

describe("names the list of the kit's files, and the files that may be yours", () => {
  const cases = [
    ['Prettier', { '.prettierrc': '{}\n' }],
    ['Prettier', { 'package.json': '{"prettier":{}}\n' }],
    ['ESLint', { 'eslint.config.mjs': 'export default [];\n' }],
    ['ESLint', { '.eslintrc.json': '{}\n' }],
    ['TypeScript', { 'tsconfig.json': '{\n  // a comment\n  "compilerOptions": { "paths": { "@/*": ["src/*"] }, "checkJs": true }, /* x */\n}\n' }],
  ];
  for (const [tool, files] of cases) {
    it(`${tool}, from ${Object.keys(files)[0]}`, () => {
      const { out } = install(files);
      const line = out.match(IGNORE)?.[0];
      assert.ok(line?.includes(tool), out);
      for (const path of ['.herdr-nakama/manifest', 'AGENTS.md', 'CLAUDE.md', '.claude/settings.json',
        '.agents/skills/', '.claude/skills/', 'skills-lock.json']) {
        assert.ok(line.includes(path), path + ' missing from ' + line);
      }
      assert.doesNotMatch(line, /scripts\/|docs\/|SKILL\.md/);
    });
  }

  it('accounts for every source or config file written in a plain repo', () => {
    const repo = createScratchRepo();
    try {
      const run = runInstaller(repo.dir);
      assert.equal(run.status, 0, run.stderr);
      const manifest = readFileSync(join(repo.dir, '.herdr-nakama/manifest'), 'utf8');
      const paths = new Set(manifest.trim().split('\n').map((row) => row.slice(row.indexOf(' ') + 1)));
      const written = readdirSync(repo.dir, { recursive: true })
        .filter((path) => !path.startsWith('.git/') && /\.(md|json|mjs|cjs|js|ts)$/.test(path));
      const { out } = install({ '.prettierrc': '{}' });
      const line = out.match(IGNORE)?.[0] ?? '';
      for (const path of written) {
        const folder = path.match(/^\.(agents|claude)\/skills\//)?.[0];
        assert.ok(paths.has(path) || line.includes(folder ?? path), path);
      }
    } finally {
      repo.cleanup();
    }
  });

  it('says it on a dry run and on a second run too', () => {
    const repo = createScratchRepo();
    try {
      writeFileSync(join(repo.dir, '.prettierrc'), '{}\n');
      const lines = [['--dry-run'], [], []].map((args) => runInstaller(repo.dir, { args }).stdout.match(IGNORE)?.[0]);
      assert.ok(lines[1]);
      assert.equal(lines[0], lines[1]);
      assert.equal(lines[2], lines[1]);
    } finally {
      repo.cleanup();
    }
  });

  it('not TypeScript for a tsconfig.json without checkJs', () => {
    const { out } = install({
      '.prettierrc': '{}\n',
      'tsconfig.json': '{ "compilerOptions": { "allowJs": true /* "checkJs": true */ } }\n',
    });
    const line = out.match(IGNORE)?.[0];
    assert.ok(line?.includes('Prettier') && !line.includes('TypeScript'), out);
  });
});

describe('leaves the hook to a hook manager that is not set up yet', () => {
  it('warns about edited files and names the check command before the line to add', () => {
    const { out } = install({ '.husky/pre-commit': '\n' }, {
      prepare(dir) {
        const first = runInstaller(dir);
        assert.equal(first.status, 0, first.stderr);
        writeFileSync(join(dir, 'scripts/hooks/pre-commit'), '#!/bin/sh\necho edited\n');
        writeFileSync(join(dir, '.nakama.conf'), 'check_command=npm test\n');
      },
    });
    const line = out.indexOf('(exit $?) && /bin/sh');
    assert.ok(line > 0);
    const before = out.slice(0, line);
    assert.match(before, /not the kit's: scripts\/hooks\/pre-commit.*Read them first/s);
    assert.match(before, /\.nakama\.conf .*at each commit: npm test/);
  });

  for (const [name, path] of [
    ['Husky', '.husky/pre-commit'],
    ['lefthook', 'lefthook.yml'],
    ['pre-commit', '.pre-commit-config.yaml'],
  ]) {
    it(name, () => {
      const { out, hooksPath } = install({ [path]: '\n' });
      assert.equal(hooksPath, '', out);
      assert.match(out, /^\(exit \$\?\) && \/bin\/sh -c .*nakama-hook: config-from-main/m);
      assert.ok(out.includes(`${name} owns the hook here`), out);
      // Without always_run, pre-commit skips the hook on a commit that only deletes files.
      if (name === 'pre-commit') assert.match(out, /pass_filenames: false and always_run: true/);
      assert.equal(out.match(/^Not in force: .*pre-commit hook.*$/gm)?.length, 1, out);
    });
  }
});

// The path is the kit's already, so it stays, but the manager's setup may take it later.
describe('warns when a hook manager joins a repo whose hooks path is the kit\'s', () => {
  for (const moved of [false, true]) {
    for (const [name, path] of [
      ['Husky', '.husky/pre-commit'],
      ['lefthook', 'lefthook.yml'],
      ['pre-commit', '.pre-commit-config.yaml'],
    ]) {
      it(`${name}, ${moved ? 'after the repo moved' : 'on a second run'}`, () => {
        const repo = createScratchRepo();
        let dir = repo.dir;
        try {
          assert.equal(runInstaller(dir).status, 0);
          mkdirSync(dirname(join(dir, path)), { recursive: true });
          writeFileSync(join(dir, path), '\n');
          if (moved) {
            dir = `${repo.dir}-moved`;
            renameSync(repo.dir, dir);
          }
          const run = runInstaller(dir);
          assert.equal(run.status, 0, run.stderr);
          const out = run.stdout;
          assert.ok(out.includes(`${name} is in this repo`), out);
          assert.match(out, /^\(exit \$\?\) && \/bin\/sh -c .*nakama-hook: config-from-main/m);
          assert.ok(out.includes(`${name} owns the hook here`), out);
          assert.doesNotMatch(out, /^Not in force: .*pre-commit hook/m);
        } finally {
          rmSync(dir, { recursive: true, force: true });
          repo.cleanup();
        }
      });
    }
  }
});

describe('names the real folder when a link leads out of the repo', () => {
  for (const folder of ['docs', '.claude']) {
    it(folder, () => {
      const { out, outside } = install({}, {
        prepare: (dir, away) => symlinkSync(away, join(dir, folder)),
      });
      const line = out.match(LINK)?.[0];
      assert.ok(line?.startsWith(`${folder} `) && line.includes(outside), out);
    });
  }

  it('a link inside the repo prints nothing', () => {
    const { out, outside } = install({}, {
      prepare: (dir, away) => {
        mkdirSync(join(dir, 'real-docs'));
        symlinkSync('real-docs', join(dir, 'docs'));
        symlinkSync(away, join(dir, '.claude'));
      },
    });
    const lines = out.match(new RegExp(LINK, 'gm')) ?? [];
    assert.equal(lines.length, 1, out);
    assert.ok(lines[0].startsWith('.claude ') && lines[0].includes(outside), out);
  });
});

it('a plain repo gets none of these lines', () => {
  const { out, hooksPath } = install({ 'package.json': '{"name":"x"}\n' });
  assert.ok(hooksPath.endsWith('/scripts/hooks'));
  assert.doesNotMatch(out, IGNORE);
  assert.doesNotMatch(out, LINK);
  assert.doesNotMatch(out, /owns the hook here/);
});
