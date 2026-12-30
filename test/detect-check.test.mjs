import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { detectChecks } from '../kit/scripts/detect-check.mjs';
import { makeTempDir } from './helpers/temp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, 'fixtures', 'detect-check');
const SCRIPT = join(HERE, '..', 'kit', 'scripts', 'detect-check.mjs');

describe('detect-check', () => {
  it('a package manifest test script gives a candidate naming package.json', () => {
    const c = detectChecks(join(FIX, 'npm'));
    assert.deepEqual(c.map((x) => [x.command, x.source]), [['npm test', 'package.json']]);
  });
  it('a Makefile check target gives a make candidate naming Makefile', () => {
    const c = detectChecks(join(FIX, 'make'));
    assert.deepEqual(c.map((x) => [x.command, x.source]), [['make check', 'Makefile']]);
  });
  it('a CI workflow test step gives a candidate naming the workflow file', () => {
    const c = detectChecks(join(FIX, 'ci'));
    assert.deepEqual(c.map((x) => [x.command, x.source]), [['pytest -q', '.github/workflows/ci.yml']]);
  });
  it('an instruction file build-and-test command is a candidate marked as the repo own statement', () => {
    const c = detectChecks(join(FIX, 'instruction'));
    assert.equal(c.length, 1);
    assert.equal(c[0].command, 'cargo test --all');
    assert.equal(c[0].source, 'AGENTS.md');
    assert.equal(c[0].own, true);
  });
  it('two sources give both candidates, none dropped, never merged', () => {
    const c = detectChecks(join(FIX, 'two'));
    assert.deepEqual(c.map((x) => x.source), ['package.json', '.github/workflows/ci.yml']);
  });
  it('an instruction file command is listed first when other sources exist', () => {
    const d = makeTempDir('dc-');
    writeFileSync(join(d, 'package.json'), '{"scripts":{"test":"x"}}');
    writeFileSync(join(d, 'AGENTS.md'), '## Build and test\n\n`make verify`\n');
    const c = detectChecks(d);
    assert.equal(c[0].source, 'AGENTS.md');
    assert.equal(c[0].own, true);
    assert.equal(c[1].source, 'package.json');
    assert.ok(!c[1].own);
  });
  it('an empty repo gives no candidate', () => {
    assert.deepEqual(detectChecks(makeTempDir('dc-')), []);
  });
  it('a README build-and-test command is a candidate marked as the repo own statement', () => {
    const c = detectChecks(join(FIX, 'readme'));
    assert.deepEqual(c.map((x) => [x.command, x.source, x.own]), [['./run-tests --fast', 'README.md', true]]);
  });
  it('the module spawns no process and writes nothing: run with no spawn or write permission, it still lists the repo', () => {
    const d = makeTempDir('dc-ro-');
    writeFileSync(join(d, 'package.json'), '{"scripts":{"test":"x"}}');
    writeFileSync(join(d, 'README.md'), '## Build and test\n\n`make verify`\n');
    const snap = () => readdirSync(d, { recursive: true }).sort().map((f) => `${f}:${statSync(join(d, f)).mtimeMs}`);
    const before = snap();
    const code = `import { detectChecks } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
      await new Promise((r) => setTimeout(r, 200));
      process.stdout.write(JSON.stringify(detectChecks(${JSON.stringify(d)})));
      await new Promise((r) => setTimeout(r, 200));`;
    const r = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${d}`, `--allow-fs-read=${SCRIPT}`,
      '--input-type=module', '-e', code], { encoding: 'utf8', cwd: tmpdir() });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).map((x) => x.source), ['README.md', 'package.json']);
    assert.deepEqual(snap(), before);
  });
  it('the thin command prints the list for a repo path', () => {
    const r = spawnSync('node', [SCRIPT, join(FIX, 'two')], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /npm test\s+\(package\.json\)/);
    assert.match(r.stdout, /pytest -q\s+\(\.github\/workflows\/ci\.yml\)/);
  });
  it('the manifest entry ships the script', () => {
    const m = readFileSync(join(HERE, '..', 'kit', 'manifest.d', '41-detect-check.manifest'), 'utf8');
    assert.match(m, /^scripts\/detect-check\.mjs:scripts\/detect-check\.mjs$/m);
  });
});

// A Node project on disk: a package.json with a test script, plus the named files.
function nodeProject(pkg, ...files) {
  const d = makeTempDir('dc-node-');
  writeFileSync(join(d, 'package.json'), JSON.stringify({ scripts: { test: 'x' }, ...pkg }));
  for (const f of files) writeFileSync(join(d, f), '');
  return d;
}
const commands = (d) => detectChecks(d).map((c) => c.command);
const DEPS = { dependencies: { a: '1' } };
const INSTALLS = [
  ['package-lock.json', 'npm', 'ci'],
  ['pnpm-lock.yaml', 'pnpm', 'install --frozen-lockfile'],
  ['yarn.lock', 'yarn', 'install --frozen-lockfile'],
];

describe('detect-check: installing before the check', () => {
  for (const [lock, tool, args] of INSTALLS) {
    it(`${lock}: the proposal installs only when node_modules is missing`, () => {
      const d = nodeProject(DEPS, lock);
      const [command] = commands(d);
      assert.equal(command, `[ -d node_modules ] || ${tool} ${args} || exit; npm test`);
      // Stand-ins on PATH record what the shell ran.
      const bin = makeTempDir('dc-bin-');
      for (const name of ['npm', 'pnpm', 'yarn']) {
        writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${bin}/log"\n`);
        chmodSync(join(bin, name), 0o755);
      }
      const run = () => {
        writeFileSync(join(bin, 'log'), '');
        const r = spawnSync(command, { shell: true, cwd: d, env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
        return readFileSync(join(bin, 'log'), 'utf8').trim().split('\n');
      };
      assert.deepEqual(run(), [`${tool} ${args}`, 'npm test']);
      mkdirSync(join(d, 'node_modules'));
      assert.deepEqual(run(), ['npm test']);
    });
  }

  it('devDependencies alone are enough, and every candidate gets the install', () => {
    const d = nodeProject({ devDependencies: { a: '1' } }, 'package-lock.json');
    writeFileSync(join(d, 'AGENTS.md'), '## Build and test\n\n`make verify`\n');
    assert.deepEqual(commands(d), [
      '[ -d node_modules ] || npm ci || exit; make verify',
      '[ -d node_modules ] || npm ci || exit; npm test',
    ]);
  });

  it('anything else keeps the plain command', () => {
    // Guard: the same project with one lockfile does install, so the cases below are not passing by default.
    assert.match(commands(nodeProject(DEPS, 'yarn.lock'))[0], /yarn install/);
    const cases = [
      [{}, 'package-lock.json'],
      [{ dependencies: {}, devDependencies: {} }, 'package-lock.json'],
      [DEPS],
      [DEPS, 'package-lock.json', 'yarn.lock'],
      [DEPS, 'pnpm-lock.yaml', 'bun.lock'],
      [DEPS, 'package-lock.json', 'bun.lockb'],
      [DEPS, 'yarn.lock', 'npm-shrinkwrap.json'],
      [DEPS, 'bun.lock'],
      [DEPS, 'pnpm-lock.yaml', 'pnpm-workspace.yaml'],
      [DEPS, 'yarn.lock', '.yarnrc.yml'],
      [DEPS, 'yarn.lock', '.pnp.cjs'],
    ];
    for (const [pkg, ...files] of cases) {
      assert.deepEqual(commands(nodeProject(pkg, ...files)), ['npm test'], `${JSON.stringify(pkg)} ${files}`);
    }
  });

  it('a failed install stops the check, whatever operators the check command holds', () => {
    const bin = makeTempDir('dc-bin-');
    writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "npm $*" >> "${bin}/log"\n[ "$1" = ci ] && exit 42\nexit 0\n`);
    chmodSync(join(bin, 'npm'), 0o755);
    for (const check of ['npm test || npm run test:legacy', 'npm test; npm run test:legacy', 'npm test # unit tests']) {
      const d = nodeProject(DEPS, 'package-lock.json');
      writeFileSync(join(d, 'AGENTS.md'), `## Build and test\n\n\`\`\`\n${check}\n\`\`\`\n`);
      writeFileSync(join(bin, 'log'), '');
      const r = spawnSync(commands(d)[0], { shell: true, cwd: d, env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
      assert.notEqual(r.status, 0, check);
      assert.equal(readFileSync(join(bin, 'log'), 'utf8'), 'npm ci\n', check);
    }
  });

  it('the label gives the repo its own command and gives the kit the install step', () => {
    const d = nodeProject(DEPS, 'package-lock.json');
    writeFileSync(join(d, 'AGENTS.md'), '## Build and test\n\n`make verify`\n');
    for (const script of [SCRIPT, join(HERE, '..', 'kit', 'scripts', 'day-one-check.mjs')]) {
      const r = spawnSync(process.execPath, [script, d], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const line = (source) => r.stdout.split('\n').find((l) => l.includes(source) && l.includes('npm ci'));
      assert.match(line('AGENTS.md'), /`make verify` is the repo's own statement; the install step in front of it is added by the kit/);
      assert.match(line('package.json'), /the install step in front of it is added by the kit/);
      assert.doesNotMatch(line('package.json'), /own statement/);
    }
  });

  it('the proposed command passes in a real temporary worktree with one local dependency, with no network', () => {
    const base = makeTempDir('dc-wt-');
    const repo = join(base, 'repo');
    const wt = join(base, 'wt');
    mkdirSync(join(repo, 'dep'), { recursive: true });
    writeFileSync(join(repo, 'dep', 'package.json'), '{"name":"dep","version":"1.0.0"}');
    writeFileSync(join(repo, 'dep', 'index.js'), 'module.exports = 1;\n');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({
      name: 'small', version: '1.0.0', dependencies: { dep: 'file:dep' },
      scripts: { test: `node -e "require('dep')"` },
    }));
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
    // Offline, with a registry nothing listens on: an attempt to fetch fails.
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !/^npm_/i.test(k))),
      npm_config_offline: 'true', npm_config_registry: 'http://localhost:9/', npm_config_cache: join(base, 'cache'),
    };
    const ok = (cmd, args, cwd) => {
      const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
      assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    };
    ok('npm', ['install', '--package-lock-only'], repo);
    ok('git', ['init', '-q'], repo);
    ok('git', ['add', '.'], repo);
    ok('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'x'], repo);
    ok('git', ['worktree', 'add', '-q', '--detach', wt], repo);
    assert.equal(existsSync(join(wt, 'node_modules')), false);
    ok('sh', ['-c', commands(wt)[0]], wt);
  });
});

const found = (d) => detectChecks(d).map((c) => [c.command, c.source]);
// A folder on disk holding the given files, by name and text.
function repoWith(files) {
  const d = makeTempDir('dc-lang-');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(d, name)), { recursive: true });
    writeFileSync(join(d, name), text);
  }
  return d;
}
const CI = '.github/workflows/ci.yml';
const steps = (...lines) => ({ [CI]: `jobs:\n  t:\n    steps:\n${lines.map((l) => `      ${l}\n`).join('')}` });
const section = (heading, ...lines) => `## ${heading}\n\n\`\`\`sh\n${lines.join('\n')}\n\`\`\`\n`;

describe('detect-check: beyond npm and make (v1 176)', () => {
  // Written to disk by the test: the public export check (scripts/export-public.mjs) refuses file kinds it does not know.
  const PYTEST = { 'pyproject.toml': '[project]\nname = "fixture"\n\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n' };
  for (const [files, command, source] of [
    [{ 'Cargo.toml': '[package]\nname = "fixture"\nversion = "0.1.0"\n', 'main.rs': 'fn main() {}\n' }, 'cargo test --workspace', 'Cargo.toml'],
    [{ 'go.mod': 'module example.com/fixture\n\ngo 1.22\n' }, 'go test ./...', 'go.mod'],
    [PYTEST, 'pytest', 'pyproject.toml'],
    [{ 'pom.xml': '<project><artifactId>fixture</artifactId></project>\n' }, 'mvn test', 'pom.xml'],
    [{ 'build.gradle.kts': 'plugins {\n    java\n}\n', gradlew: '#!/bin/sh\n' }, './gradlew test', 'build.gradle.kts'],
    [{ 'deno.json': '{ "tasks": { "test": "deno test -A" } }\n' }, 'deno task test', 'deno.json'],
  ]) {
    it(`${source}: gives \`${command}\``, () => {
      assert.deepEqual(found(repoWith(files)), [[command, source]]);
    });
  }

  it('the project\'s own shape picks the command', () => {
    for (const [files, expected] of [
      [{ 'pom.xml': '', mvnw: '' }, ['./mvnw test', 'pom.xml']],
      [{ 'build.gradle': '' }, ['gradle test', 'build.gradle']],
      [{ 'pytest.ini': '[pytest]\n' }, ['pytest', 'pytest.ini']],
      // A `}` in another task does not hide the test task.
      [{ 'deno.json': '{ "tasks": { "build": "echo ${VERSION}", "test": "deno test -A" } }' }, ['deno task test', 'deno.json']],
    ]) assert.deepEqual(found(repoWith(files)), [expected], JSON.stringify(files));
    // `deno test` may test less than a task the kit cannot read, so the captain is asked.
    for (const text of ['{}', '{ "tasks": { "ci": "deno test -A" } }', '{ // comment\n "tasks": { "test": "x" } }']) {
      assert.deepEqual(found(repoWith({ 'deno.json': text })), [], text);
    }
  });

  it('pyproject.toml: only pytest\'s own settings count, not the word elsewhere', () => {
    assert.deepEqual(found(repoWith({ 'pyproject.toml': '[tool.pytest]\n' })), [['pytest', 'pyproject.toml']]);
    for (const text of ['[project]\nkeywords = ["pytest"]\n', '# [tool.pytest]\n', '[tool.pytest-other]\nx = 1\n',
      '[dependency-groups]\ndev = ["pytest>=8"]\n', '[project]\ndescription = """\n[tool.pytest.ini_options]\n"""\n']) assert.deepEqual(found(repoWith({ 'pyproject.toml': text })), [], text);
  });

  it('in a repo with a workflow folder nothing this ticket adds is offered: the list from before it, else the captain is asked', () => {
    assert.deepEqual(found(join(FIX, 'ci-bare')), []);
    const added = { 'README.md': section('Testing', 'make verify'), ...PYTEST, 'go.mod': '', 'deno.json': '{ "tasks": { "test": "x" } }' };
    // Guard: without that folder each of them is offered, so the cases below are not passing by default.
    assert.deepEqual(found(repoWith({ ...added, '.github/dependabot.yml': '' })),
      [['make verify', 'README.md'], ['go test ./...', 'go.mod'], ['pytest', 'pyproject.toml'], ['deno task test', 'deno.json']]);
    for (const text of [
      '', 'on: [push]\n',
      'jobs:\n  t:\n    steps: # checks\n      - run: pytest\n',
      'jobs:\n  t:\n    strategy:\n      matrix:\n        steps:\n          - run: pytest\n    steps:\n      - uses: a/b\n',
      ...[['- run: pytest'], ['- name: Tests', '  run: pytest'], ['- run: pytest', '    integration/'], ['- run: pytest', '    ${{ matrix.x }}'],
        ['- run: >', '    pytest', '    ${{ matrix.x }}'], ['- run: > # ci', '    pytest', '    integration/'], ['- run: | # ci', '    pytest tests ${{ matrix.x }}'],
        ['- { name: "Job #1", run: "pytest ${{ matrix.x }}" }'], ['- run: tox -e ${{ matrix.e }}']].map((lines) => steps(...lines)[CI]),
    ]) {
      for (const file of [CI, '.github/workflows/z.yaml']) {
        assert.deepEqual(found(repoWith({ ...added, [file]: text })), [], text);
        assert.deepEqual(found(repoWith({ ...added, [file]: text, Makefile: 'test:\n' })), [['make test', 'Makefile']], text);
      }
    }
    // The folder counts, not what the kit can see in it.
    assert.deepEqual(found(repoWith({ ...added, '.github/workflows/README.md': '' })), []);
    for (const closed of ['.github/workflows', '.github']) {
      const d = repoWith({ ...added, ...steps('- run: pytest integration/'), Makefile: 'test:\n' });
      chmodSync(join(d, closed), 0);
      const c = found(d);
      chmodSync(join(d, closed), 0o755);
      assert.deepEqual(c[0], ['make test', 'Makefile'], closed);
      assert.ok(c.every(([, source]) => ['Makefile', CI].includes(source)), closed); // root can read a closed folder
    }
  });

  it('a command holding ${{ is not offered, also when it spans lines, and neither is what comes after it', () => {
    assert.deepEqual(found(join(FIX, 'ci-expr')), []);
    // A key beside `run` is no part of the command.
    assert.deepEqual(found(repoWith(steps('- run: pytest -q', '  env:', '    X: ${{ secrets.X }}'))), [['pytest -q', CI]]);
    for (const lines of [['- run: pytest tests ${{ matrix.x }}'], ['- run: |', '    pytest tests \\', '      ${{ matrix.x }}'],
      ['- run: >', '    pytest tests', '    ${{ matrix.x }}'], ['- run: pytest tests', '    ${{ matrix.x }}']]) {
      // `pytest` alone may test less than the command that was given up, so it does not take its place.
      const files = { ...steps(...lines, '- run: pytest -q'), 'pytest.ini': '[pytest]\n' };
      assert.deepEqual(found(repoWith(files)), [], lines.join('\n'));
      assert.deepEqual(found(repoWith({ ...files, Makefile: 'test:\n' })), [['make test', 'Makefile']], lines.join('\n'));
    }
  });

  it('a "Testing" section in a file that holds ${{ ends the list, so nothing weaker takes its place', () => {
    const text = section('Testing', 'pytest unit/ \\', '  ${{ matrix.path }}', 'make check');
    assert.deepEqual(found(repoWith({ 'README.md': text, 'pytest.ini': '[pytest]\n' })), []);
    // Only a "Testing" section in that file ends the list: `Build and test` is read as before.
    const usage = `${section('Usage', 'x: ${{ secrets.X }}')}\n`;
    assert.deepEqual(found(repoWith({ 'README.md': usage, 'go.mod': '' })), [['go test ./...', 'go.mod']]);
    assert.deepEqual(found(repoWith({ 'README.md': usage + section('Build and test', 'make verify') })), [['make verify', 'README.md']]);
  });

  it('a "Running tests" or "Testing" section is read like "Build and test"', () => {
    const c = detectChecks(join(FIX, 'testing-heading'));
    assert.deepEqual(c.map((x) => [x.command, x.source, x.own]),
      [['make verify', 'README.md', true], ['make verify-slow', 'README.md', true]]);
    // A comment in a code block is no heading.
    const text = `${section('Usage', '# Run tests', 'make check-a')}\nPlease check the changelog.\n\n${section('Testing', 'make verify')}`;
    assert.deepEqual(found(repoWith({ 'README.md': text })), [['make verify', 'README.md']]);
    for (const heading of ['Tests', 'Run the tests', 'running tests ']) {
      assert.deepEqual(found(repoWith({ 'README.md': section(heading, 'make verify') })), [['make verify', 'README.md']], heading);
    }
    // Under a heading with anything more a command may test less or more: it is not offered, and no language file takes
    // its place. That holds in any script, and for a number or a sign too.
    for (const heading of ['Run without tests', 'Running a single test', 'How to run the tests', 'Unit tests',
      'Tests (仅单元测试)', 'только модульные Tests', '~~Testing~~', '3. Testing', '🧪 Testing', 'Testing:']) {
      const longer = section(heading, 'pytest integration/');
      assert.deepEqual(found(repoWith({ 'README.md': longer, 'pytest.ini': '[pytest]\n' })), [], heading);
      assert.deepEqual(found(repoWith({ 'README.md': section('Testing', 'make verify') + longer })), [['make verify', 'README.md']], heading);
    }
  });

  it('what this ticket adds is listed after every command the kit already found, and takes none away', () => {
    const makefile = { Makefile: 'test:\n' };
    const ini = { 'pytest.ini': '[pytest]\n' };
    const MAKE = ['make test', 'Makefile'];
    const INI = ['pytest', 'pytest.ini'];
    for (const [files, expected] of [
      // A new section and a language file never come first, and with a workflow file they do not come at all.
      [{ 'README.md': section('Testing', 'npm run test:e2e --if-present=true'), ...makefile, ...ini },
        [MAKE, ['npm run test:e2e --if-present=true', 'README.md'], INI]],
      [{ 'README.md': section('Testing', 'npm run test:e2e --if-present=true'), ...makefile, ...steps('- run: pytest', '- run: pytest tests'), ...ini },
        [MAKE, ['pytest tests', CI]]],
      // One word in a README is a tool's name, not a command.
      [{ 'README.md': section('Build and test', 'cd web && pip install -r requirements.txt', 'pytest'), ...makefile, ...ini }, [MAKE, INI]],
      [{ 'README.md': section('Build and test', 'mkdir build && cd build', 'cmake ..', 'ctest'), ...makefile, 'go.mod': '' }, [MAKE, ['go test ./...', 'go.mod']]],
      // A command that was offered before is still offered, so no weaker one takes its place.
      ...['pytest -k node -v integration/', 'pytest -v integration/', 'pytest -k "not slow" integration/', 'tox -e test'].flatMap((c) => [
        [{ ...steps(`- run: ${c}`), ...ini }, [[c, CI]]],
        [{ 'README.md': section('Build and test', c), ...ini }, [[c, 'README.md'], INI]],
      ]),
    ]) assert.deepEqual(found(repoWith(files)), expected, JSON.stringify(files));
  });
});

// Every place a command line is read from: a workflow step (one line and a block), a code block, inline code.
const PLACES = {
  'a workflow step': (line) => steps(`- run: ${line}`),
  'a workflow block': (line) => steps('- run: |', `    ${line}`),
  'a README block': (line) => ({ 'README.md': section('Build and test', line) }),
  'inline code': (line) => ({ 'README.md': `## Build and test\n\nRun \`${line}\` first.\n` }),
};
const offeredIn = (line) => Object.keys(PLACES).filter((place) => commands(repoWith(PLACES[place](line))).length > 0);
const notOffered = (lines) => assert.deepEqual(lines.map((line) => [line, offeredIn(line)]).filter(([, places]) => places.length), []);

describe('detect-check: no push, deploy, tree change or setup line (v1 301)', () => {
  it('"test" and "check" inside another word do not make a line a check', () => {
    notOffered(['docker push acme/app:latest', 'git checkout -- .', 'docker run acme/app:latest', 'npm run checkout', 'node attest.js --now']);
  });

  it('a push, a deploy or a publish that names a test word is not offered', () => {
    notOffered(['docker push acme/test:1', 'docker build --push -t acme/test .', 'npm run deploy:test', 'npm run deploy -- --verify',
      './scripts/deploy.sh test', 'bash scripts/deploy.sh --check', 'npm publish --tag test', './gradlew check publishToSonatype',
      'npm test && npm publish', 'make check; ./scripts/deploy.sh', 'kubectl apply -f test.yml', 'terraform -chdir=test apply',
      'helm upgrade test ./chart', 'twine upload --repository test dist/app.whl']);
  });

  it('a GitHub release, semantic-release or a copy to S3 that names a test word is not offered', () => {
    notOffered(['gh release create "$GITHUB_REF_NAME" --verify-tag --generate-notes', 'npm test && gh release create v1',
      'gh release upload v1 test.zip', 'gh release edit v1 --verify-tag', 'gh release delete test', 'gh -R acme/test release create v1',
      'npm test && npx semantic-release', 'aws s3 sync dist s3://acme-test --delete', 'aws s3 cp test.zip s3://acme/',
      'aws s3 mv test.zip s3://acme/', 'aws --profile test s3 rm s3://acme/x']);
  });

  it('a Git command that writes the tree, the index or a ref is not offered, wherever it is on the line', () => {
    notOffered(['git checkout test', 'git reset --hard test', 'git clean -fd test', 'git commit -m "check it"', 'git tag test',
      'npm test && git checkout -- .', 'npm test; git add -A', 'sudo git reset --hard test', 'CI=1 git -C web checkout test',
      '/usr/bin/git restore test', 'npm test || (git stash)', 'bash -c "npm test && git commit -am x"']);
  });

  it('a line that starts with a setup word is not offered', () => {
    notOffered(['export PYTEST_ADDOPTS=--strict-markers', 'cd test', 'mkdir -p build/test', 'git diff --check', 'echo "run the tests"',
      'set -e; npm test', 'source test/env.sh', '. test/env.sh', 'cd web && npm test', '(cd web && npm test)']);
  });

  it('in a workflow block, the check after an `export` line is the only one offered', () => {
    const lines = ['- run: |', '    export PYTEST_ADDOPTS=--strict-markers', '    pytest tests'];
    assert.deepEqual(found(repoWith(steps(...lines))), [['pytest tests', CI]]);
  });

  it('guard: real checks are still offered from every place', () => {
    for (const line of ['npm test', 'npm run test:unit', 'make check', 'pytest -q', 'npx vitest run', 'ctest --output-on-failure', 'mvn verify',
      './scripts/check.sh', 'python -m unittest', 'cargo nextest run', 'npm run typecheck', 'npm run type-check', './run_tests.sh', 'make TEST=1',
      // A command that only reads changes nothing.
      'npm test && git diff --exit-code', 'npm test && gh release view v1', 'npm test && aws s3 ls', 'pytest tests 2>&1 | tee log']) {
      assert.deepEqual(offeredIn(line), Object.keys(PLACES), line);
    }
    assert.deepEqual(found(repoWith({ 'pytest.ini': '[pytest]\n' })), [['pytest', 'pytest.ini']]);
  });

  it('guard: a line that is never offered still ends the list when it holds ${{, so nothing weaker takes its place', () => {
    for (const line of ['cd web && pytest ${{ matrix.x }}', 'pytest tests ${{ matrix.x }} && git checkout -- .']) {
      assert.deepEqual(found(repoWith(steps(`- run: ${line}`, '- run: pytest -q'))), [], line);
      assert.deepEqual(found(repoWith({ ...PLACES['a README block'](line), 'pytest.ini': '[pytest]\n' })), [], line);
    }
  });

  it('a line whose test word sits inside a longer word still ends the list when it holds ${{', () => {
    for (const files of [
      steps('- run: ./gradlew testDebugUnitTest -Papi=${{ matrix.api }}', '- run: npm run lint:check'),
      steps('- run: python runtests.py --db ${{ matrix.db }}', '- run: python manage.py check'),
      // No runner of the list is on this line, so only the loose words end the list.
      steps('- run: npm run smoketest -- ${{ matrix.db }}', '- run: npm run lint:check'),
      // The expression is on another line of the step.
      steps('- run: |', '    ./gradlew testDebugUnitTest', '    echo ${{ matrix.api }}', '- run: npm run lint:check'),
      { 'README.md': section('Build and test', './gradlew testDebugUnitTest ${{ x }}'), 'build.gradle': '' },
      // Under a heading with more than the plain words, the same holds without an expression.
      { 'README.md': section('Testing on a device', './gradlew testDebugUnitTest --info'), 'build.gradle': '' },
    ]) assert.deepEqual(found(repoWith(files)), [], JSON.stringify(files));
  });
});

describe('detect-check: runners that hold "test" or "check" inside a longer word (v1 331)', () => {
  for (const line of ['./gradlew testDebugUnitTest', './gradlew connectedCheck', 'python runtests.py', './runtests.sh',
    'npm run e2etest', 'nosetests -v', 'python -m doctest README.md']) {
    it(`\`${line}\` is offered from every place`, () => {
      assert.deepEqual(offeredIn(line), Object.keys(PLACES));
    });
  }

  it('a Gradle test task with a flavor or another build type is offered', () => {
    for (const line of ['./gradlew testReleaseUnitTest', './gradlew :app:testFreeDebugUnitTest', './gradlew connectedDebugAndroidTest']) {
      assert.deepEqual(offeredIn(line), Object.keys(PLACES), line);
    }
  });

  it('the real check is listed ahead of a weaker one after it', () => {
    assert.deepEqual(found(repoWith(steps('- run: ./gradlew testDebugUnitTest', '- run: npm run lint:check'))),
      [['./gradlew testDebugUnitTest', CI], ['npm run lint:check', CI]]);
  });

  // Guard: passes before the change too. The new names must not loosen the whole-word rule.
  it('guard: a word that only holds the letters is still not offered', () => {
    notOffered(['docker push acme/app:latest', 'docker run acme/app:latest', 'npm run checkout', 'git checkout -- .',
      // Gradle tasks that only build the tests.
      './gradlew assembleAndroidTest', './gradlew compileDebugUnitTestKotlin']);
  });

  // Guard: passes before the change too. A runner's name does not make a setup line a check (v1 219 item 1).
  it('guard: a setup line that names a runner is still not offered', () => {
    notOffered(['export PYTEST_ADDOPTS=--strict-markers', 'export RUNNER=runtests.py', 'cd e2etest', 'mkdir -p build/connectedCheck',
      'git add runtests.py', 'echo "nosetests -v"', 'pip install nosetests', 'cd app && ./gradlew testDebugUnitTest']);
  });
});

describe('detect-check: a command that only looks like a test run (v1 222)', () => {
  // Nothing is offered: not the line, and nothing weaker listed after it. The captain is asked.
  const endsTheList = (lines) => {
    for (const line of lines) {
      for (const [place, files] of Object.entries(PLACES)) {
        assert.deepEqual(found(repoWith({ ...files(line), 'pytest.ini': '[pytest]\n' })), [], `${line}, in ${place}`);
      }
      assert.deepEqual(found(repoWith(steps(`- run: ${line}`, '- run: npm run lint:check'))), [], line);
    }
  };

  it('fault 1: "test" as an argument of another job', () => {
    endsTheList(['yarn eslint src test', 'npm run lint -- src test', 'npm run build -- --mode test', './gradlew build -x test',
      './gradlew build -x testDebugUnitTest', './gradlew check --exclude-task test', 'dart format --set-exit-if-changed lib test',
      'flake8 runtests.py', 'npx eslint . && yarn lint test']);
    for (const [line, real] of [['npm run build -- --mode test', 'npm test'], ['./gradlew build -x test', './gradlew test'],
      ['dart format --set-exit-if-changed lib test', 'dart test']]) {
      assert.deepEqual(found(repoWith({ 'README.md': section('Build and test', line, real) })), [], line);
      // What is listed before it stays.
      assert.deepEqual(found(repoWith({ 'README.md': section('Build and test', real, line) })), [[real, 'README.md']], line);
    }
  });

  it('fault 2: a task that only prepares or tidies', () => {
    endsTheList(['make test-clean', 'npm run check-format', 'npm run test:prepare', 'npm run test:prepare -- --env test',
      'composer check-platform-reqs']);
    assert.deepEqual(found(repoWith({ 'README.md': section('Build and test', 'make test-clean', 'make test') })), []);
  });

  it('fault 3: after a `cd` the next lines run in another folder', () => {
    for (const lines of [['mkdir build && cd build', 'cmake ..', 'ctest --output-on-failure'], ['cd web && pip list', 'pytest tests'],
      ['cd web', 'pytest tests'], ['npm ci; pushd web', 'pytest tests']]) {
      const files = { 'pytest.ini': '[pytest]\n' };
      assert.deepEqual(found(repoWith({ ...files, 'README.md': section('Build and test', ...lines) })), [], lines.join('\n'));
      assert.deepEqual(found(repoWith({ ...files, ...steps('- run: |', ...lines.map((l) => `    ${l}`)) })), [], lines.join('\n'));
    }
  });

  it('fault 4: a `cd` in inline code counts too', () => {
    const text = '## Build and test\n\nRun `cd web`, then `pytest tests`.\n';
    assert.deepEqual(found(repoWith({ 'README.md': text, 'pytest.ini': '[pytest]\n' })), []);
  });

  // Guard: passes before the change too.
  it('guard: a `cd` counts up to the next heading or step, and one in brackets only on its own line', () => {
    const readme = section('Build', 'cd web', 'make') + section('Build and test', '(cd web && pip list)', 'pytest tests');
    assert.deepEqual(found(repoWith({ 'README.md': readme })), [['pytest tests', 'README.md']]);
    const twice = section('Build and test', 'cd web', 'make') + section('Build and check', 'pytest tests');
    assert.deepEqual(found(repoWith({ 'README.md': twice })), [['pytest tests', 'README.md']]);
    assert.deepEqual(found(repoWith(steps('- run: |', '    cd web', '    make', '- run: pytest tests'))), [['pytest tests', CI]]);
  });

  it('fault 5: a line that continues the one before is no command of its own', () => {
    const lines = ['docker run --rm -w /app/web img \\', '  pytest tests'];
    const files = { 'pytest.ini': '[pytest]\n' };
    assert.deepEqual(found(repoWith({ ...files, 'README.md': section('Build and test', ...lines) })), []);
    assert.deepEqual(found(repoWith({ ...files, ...steps('- run: |', ...lines.map((l) => `    ${l}`)) })), []);
  });

  // Guard: passes before the change too.
  it('guard: after `&& \\` the next line is a command of its own', () => {
    assert.deepEqual(found(repoWith(steps('- run: |', '    npm ci && \\', '    npm test'))), [['npm test', CI]]);
  });

  it('fault 6: a test word in a comment does not count, and the real check after it is offered', () => {
    for (const line of ['make all # then; make test', 'make all # make test', '# then run make test']) {
      notOffered([line]);
      assert.deepEqual(found(repoWith({ 'README.md': section('Build and test', line, 'make test') })), [['make test', 'README.md']], line);
      assert.deepEqual(found(repoWith(steps('- run: |', `    ${line}`, '    make test'))), [['make test', CI]], line);
    }
  });

  it('`chmod` and `rm` on a test file are no check, and `rm` changes the working tree', () => {
    notOffered(['chmod +x runtests.sh', 'rm -rf e2etest']);
    assert.deepEqual(found(repoWith({ 'README.md': section('Build and test', 'chmod +x runtests.sh', './runtests.sh') })), [['./runtests.sh', 'README.md']]);
    endsTheList(['rm -rf coverage && npm test']);
  });

  // Guard: passes before the change too.
  it('guard: a suffix, an option before the task, or another job next to the tests hides no real check', () => {
    for (const line of ['npm run test:unit', 'make verify-slow', 'mvn -B verify', './gradlew --no-daemon test', './gradlew clean build test',
      'make lint test', 'npx turbo run build test', 'make test-prepare test', 'npm run build && npm test', 'npm run lint; npm test',
      'chmod +x gradlew && ./gradlew test', './gradlew test -x lint', 'pytest -x tests', 'npm test # unit tests', 'npx prettier --check .',
      'npm run lint:check', 'tox -e test']) {
      assert.deepEqual(offeredIn(line), Object.keys(PLACES), line);
    }
  });
});

describe('Dash redirects (477)', () => {
  for (const op of ['&>', '&>>']) {
    it(`holds a README ${op} before adding an install or offering a weaker command`, () => {
      const dir = repoWith({
        'README.md': section('Build and test', `node test.js ${op} test.log`, 'pytest'),
        'package.json': '{"dependencies":{"x":"1"},"scripts":{"test":"x"}}',
        'package-lock.json': '{}',
      });
      assert.deepEqual(found(dir), []);
      const result = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
      assert.match(result.stderr, /Dash.*> file 2>&1.*script file/);
    });

    it(`keeps earlier workflow checks and stops at an adjacent ${op}`, () => {
      const dir = repoWith(steps('- run: pytest -q', `- run: node test.js${op}test.log`, '- run: npm test'));
      assert.deepEqual(found(dir), [['pytest -q', CI]]);
    });
  }

  for (const command of ["node test.js '&>'", "sh -c 'node test.js &>> test.log'", 'node test.js # &>']) {
    it(`holds ${command} with portable guidance`, () => {
      const dir = repoWith({ 'README.md': section('Tests', command, 'pytest') });
      assert.deepEqual(found(dir), []);
      const result = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
      assert.match(result.stderr, /Dash.*> file 2>&1.*script file/);
    });
  }

  it('offers portable redirects and logical AND unchanged', () => {
    const command = 'true >&2 && node test.js > test.log 2>&1';
    assert.deepEqual(found(repoWith({ 'README.md': section('Tests', command) })), [[command, 'README.md']]);
  });
});
