#!/usr/bin/env node
// Finds a repo's own check command candidates from its files. Reads files only; runs nothing, writes nothing.
// Usage: node scripts/detect-check.mjs [repo-path]   (default: current directory)
// Each candidate: { command, source, own?, stated? }. `own` marks a command the repo's instruction file states itself.
// `stated` is there when the kit put an install step in front: it holds the repo's part, and `command` holds both.
// Order: instruction-file commands first, then by how fast they probably run: manifest, Makefile, CI workflow.
// Last in the search, and only in a repo with no workflow folder: "Testing" sections, then the language files
// (Cargo.toml, go.mod, ...). With that folder, CI may run a check that the kit cannot read, so nothing is added.
// Candidates are never merged or guessed: two sources give two candidates.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The lookups are data: file names, keys and command prefixes. A later ticket extends the table, not the code.
const SOURCES = {
  // Files whose build-and-test section states the repo's own command, in listing order.
  instructionFiles: ['AGENTS.md', 'CONTRIBUTING.md', 'README.md'],
  // A JSON file with a string at `key` gives `command`.
  manifests: [{ file: 'package.json', key: ['scripts', 'test'], command: 'npm test' }],
  // A makefile with one of `targets` gives `${command} ${target}`.
  makefiles: [{ files: ['Makefile', 'makefile', 'GNUmakefile'], targets: ['test', 'check'], command: 'make' }],
  // A folder of YAML workflow files whose `run:` steps are read.
  workflowDirs: ['.github/workflows'],
  // One list per language; the first rule that fits gives its command. A rule fits when `file` is there and its text
  // matches `has`, if given. `wrapper` replaces the command's first word when that script is in the repo.
  languages: [
    [{ file: 'Cargo.toml', command: 'cargo test --workspace' }],
    [{ file: 'go.mod', command: 'go test ./...' }],
    [
      { file: 'pytest.ini', command: 'pytest' },
      { file: '.pytest.ini', command: 'pytest' },
      { file: 'pyproject.toml', has: /^\s*\[tool\.pytest[\].]/m, command: 'pytest' },
      { file: 'setup.cfg', has: /^\[tool:pytest\]/m, command: 'pytest' },
      { file: 'tox.ini', has: /^\[pytest\]/m, command: 'pytest' },
    ],
    [{ file: 'pom.xml', command: 'mvn test', wrapper: 'mvnw' }],
    ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']
      .map((file) => ({ file, command: 'gradle test', wrapper: 'gradlew' })),
  ],
  // Read like `manifests`, but listed last.
  taskFiles: [{ file: 'deno.json', key: ['tasks', 'test'], command: 'deno task test' }],
  // Lockfiles that get an install in front of each proposal, unless a file in `unless` is there.
  installs: [
    { lockfile: 'package-lock.json', command: 'npm ci', unless: [] },
    { lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile', unless: ['pnpm-workspace.yaml'] },
    { lockfile: 'yarn.lock', command: 'yarn install --frozen-lockfile', unless: ['.yarnrc.yml', '.pnp.cjs'] },
  ],
  // Lockfiles with no install here; they still count towards "two lockfiles".
  otherLockfiles: ['npm-shrinkwrap.json', 'bun.lock', 'bun.lockb'],
  // Words that make a line look like a check command, each only as a whole word: "latest" and "checkout" do not count.
  // After the first four come the test runners that hold those letters inside a longer word. Each is a piece of a regular
  // expression: Gradle puts the build variant inside the task's name ("testDebugUnitTest", "connectedDebugAndroidTest").
  testWords: ['test', 'tests', 'check', 'verify', 'pytest', 'vitest', 'ctest', 'unittest', 'nextest', 'typecheck',
    'runtests', 'nosetests', 'doctest', 'e2etest', 'test[a-z0-9]*UnitTest', 'connected[a-z0-9]*(?:Check|AndroidTest)'],
  // What rules a line out, even with a test word on it. A check is saved and then run by the commit hook and `land`, so
  // it must not send anything out or change the working tree. No such list can be complete: the captain still reads
  // the command and its source before saying yes. It may also rule out a real check ("pytest tests/test_deploy.py");
  // that is the safe side.
  neverOffered: {
    // The line's first word: it only sets something up, or works in another folder than the root.
    firstWords: ['export', 'cd', 'mkdir', 'git', 'echo', 'set', 'source', '.'],
    // Anywhere on the line, also inside a word ("publishToSonatype", "redeploy").
    sends: /push|deploy|publish|semantic-release/i,
    // A tool (with its subcommand, if named), and the words after it that write. Git's are those that write the tree,
    // the index or a ref.
    writes: {
      git: ['add', 'am', 'apply', 'bisect', 'branch', 'checkout', 'checkout-index', 'cherry-pick', 'clean', 'commit', 'fetch',
        'merge', 'mv', 'pull', 'read-tree', 'rebase', 'reset', 'restore', 'revert', 'rm', 'sparse-checkout', 'stash',
        'submodule', 'switch', 'symbolic-ref', 'tag', 'update-index', 'update-ref', 'worktree'],
      kubectl: ['apply', 'create', 'delete', 'replace'],
      terraform: ['apply', 'destroy'],
      helm: ['install', 'upgrade', 'uninstall'],
      twine: ['upload'],
      'gh release': ['create', 'upload', 'edit', 'delete'],
      'aws s3': ['sync', 'cp', 'mv', 'rm'],
    },
  },
  // What makes a line with a test word on it no test run. Such a line ends the list, so that nothing weaker
  // takes its place and the captain is asked. These lists cannot be complete either: they hold common names.
  noTestRun: {
    // Commands whose arguments never name a test run. On their own they are passed over, and the list goes on.
    fileTools: ['chmod', 'rm'],
    // Another job: a test word after one of these is its argument ("eslint src test", "npm run build -- --mode test").
    otherJobs: ['build', 'lint', 'format', 'fmt', 'eslint', 'flake8', 'prettier', 'pylint', 'rubocop', 'stylelint'],
    // Tools that take several tasks in a row: in "make build test", `test` is a task of its own.
    manyTasks: ['make', 'gmake', 'just', 'rake', 'gradle', 'gradlew', 'mvn', 'mvnw', 'turbo', 'nx', 'npm-run-all', 'run-s', 'run-p'],
    // The end of a task name that prepares or tidies something ("test-clean"). "test:unit" stays a check.
    suffixes: ['clean', 'deps', 'fixtures', 'fmt', 'format', 'platform-reqs', 'prepare'],
    // Gradle's options that leave the next task out.
    leavesOut: { tools: ['gradle', 'gradlew'], options: ['-x', '--exclude-task'] },
  },
};
// Headings of the sections that state the check. `TESTING` matches any other heading that names tests. Only
// under one that is nothing but these words ("Running tests", "Testing") is a command offered. With anything more, also
// a sign or a number, it may test less or more, so the list ends there and the captain is asked.
const BUILD_AND_TEST = /build.*(test|check)|(test|check).*build/i;
const TESTING = /^(?!.*build).*\btest(s|ing)?\b/i;
const PLAIN_TESTING = /^(run(ning)? (the )?tests?|test(s|ing)?)\s*$/i;
// Anything but a letter or a digit ends a word: `test:unit`, `run_tests.sh`.
const TEST_WORDS = new RegExp(`(?<![a-z0-9])(${SOURCES.testWords.join('|')})(?![a-z0-9])`, 'i');
// The same words anywhere, also inside another word ("smoketest"): enough for a line to end the list.
const LOOSE_TEST_WORDS = /test|check|verify/i;
const NO_TEST_SUFFIX = new RegExp(`(test|tests|check|verify)[:_-](${SOURCES.noTestRun.suffixes.join('|')})$`, 'i');
// A change of folder that the next lines keep. One in brackets, "(cd web && make)", is over when the line ends.
const changesFolder = (line) => /(^|[;&|({]\s*)(cd|pushd)(\s|$)/.test(line.replace(/\([^()]*\)/g, ''));
// The next line is a part of this command. After `&& \` it is a command of its own.
const goesOn = (line) => /\\$/.test(line) && !/[;&|]\s*\\$/.test(line);
// Words that rule out a setup line.
const SETUP_WORDS = /\b(install|add|setup)\b/i;
// A command, not a path or a file name: it has an argument or is a relative script, and its first word is not a path.
const looksLikeCommand = (c) => {
  const first = c.split(/\s+/)[0];
  const script = first.startsWith('./');
  return (/\s/.test(c) || script) && (script || !first.includes('/')) && !/\.(md|json|ya?ml|txt)$/i.test(first);
};
// The start of a CI expression, which only the CI service can fill in.
const CI_ONLY = '${{';

function neverOffered(line) {
  const { firstWords, sends, writes } = SOURCES.neverOffered;
  const words = line.split(/[\s"'`(){}$]+/).filter(Boolean);
  if (firstWords.includes(words[0]) || sends.test(line)) return true;
  // Per command on the line, so that a word of the next command does not count for this tool.
  return line.split(/[;&|]+/).some((part) => {
    const parts = part.split(/[\s"'`(){}$]+/);
    return Object.entries(writes).some(([tool, verbs]) => {
      const [name, sub] = tool.split(' ');
      let at = parts.findIndex((w) => w.split('/').pop() === name);
      if (at !== -1 && sub) at = parts.indexOf(sub, at + 1);
      return at !== -1 && parts.slice(at + 1).some((w) => verbs.includes(w));
    });
  });
}

const base = (word) => word.split('/').pop();

// One command of a line, by its words: true when its test word is an argument of another job, or when its task only
// prepares, tidies or leaves the tests out.
function runsNoTest(words) {
  const { otherJobs, manyTasks, leavesOut } = SOURCES.noTestRun;
  const names = words.map(base);
  if (names.some((n) => leavesOut.tools.includes(n))
    && words.some((w, i) => leavesOut.options.includes(w) && TEST_WORDS.test(words[i + 1] ?? ''))) return true;
  const tests = words.filter((w) => TEST_WORDS.test(w));
  if (names.some((n) => manyTasks.includes(n))) return tests.every((w) => NO_TEST_SUFFIX.test(w));
  if (NO_TEST_SUFFIX.test(tests[0])) return true;
  // `--check` after a formatter is that tool's own check, offered as before.
  return !/^-*(check|verify)/i.test(tests[0]) && names.slice(0, words.indexOf(tests[0])).some((n) => otherJobs.includes(n));
}

// 'offer', 'hold' (it ends the list; see detectChecks) or null (passed over). When the line cannot be read whole
// (`held`, or a CI expression in it) the loose words decide, and what is never offered counts too: without it, a weaker
// command would take its place.
function judge(line, held) {
  if (SETUP_WORDS.test(line) || !looksLikeCommand(line)) return null;
  if (held || line.includes(CI_ONLY)) return LOOSE_TEST_WORDS.test(line) ? 'hold' : null;
  const code = line.replace(/(^|\s)#.*/, ''); // a test word in a comment runs nothing
  if (!TEST_WORDS.test(code) || neverOffered(line)) return null;
  const { fileTools } = SOURCES.noTestRun;
  const parts = code.split(/[;&|]+/).map((part) => part.trim().split(/\s+/));
  const tests = parts.filter((words) => !fileTools.includes(words[0]) && words.some((w) => TEST_WORDS.test(w)));
  if (tests.length === 0) return null;
  // `rm` first changes the working tree, so the check after it is not offered either.
  return parts[0][0] === 'rm' || tests.every(runsNoTest) ? 'hold' : 'offer';
}

// The candidate a line gives, as a list of one or none.
const candidate = (command, held, more) => {
  const verdict = judge(command, held);
  return verdict ? [{ command, ...more, ...(verdict === 'hold' && { held: true }) }] : [];
};

const read = (root, rel) => {
  try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; }
};

function fromInstruction(root, rel, heading) {
  const text = read(root, rel);
  if (text === null) return [];
  const lines = text.split('\n');
  const out = [];
  let inSection = false;
  let inFence = false;
  let held = false;
  let moved = false; // after a `cd`, up to the next heading
  let joined = false; // the line before goes on here
  const add = (cmd) => {
    out.push(...candidate(cmd, held || moved || joined, { source: rel, own: true }));
    moved ||= changesFolder(cmd);
  };
  for (const line of lines) {
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h && !inFence) {
      inSection = heading.test(h[1]);
      moved = false;
      // In a file that holds `${{`, a line may also be a part of such a command.
      held = heading === TESTING && (!PLAIN_TESTING.test(h[1]) || text.includes(CI_ONLY));
      continue;
    }
    if (!inSection && heading === BUILD_AND_TEST) continue; // Fences count only inside a section
    if (/^\s*```/.test(line)) { inFence = !inFence; joined = false; continue; }
    if (!inSection) continue; // `TESTING` counts every fence: `# Run tests` in a code block is no heading
    if (inFence) {
      const cmd = line.trim().replace(/^\$\s+/, '');
      const comment = cmd.startsWith('#') && !joined;
      if (cmd && !comment) add(cmd);
      joined = !comment && goesOn(cmd);
    } else {
      for (const m of line.matchAll(/`([^`]+)`/g)) add(m[1].trim());
    }
  }
  return out;
}

function fromManifests(root, manifests) {
  return manifests.flatMap(({ file, key, command }) => {
    const text = read(root, file);
    if (text === null) return [];
    let value;
    try { value = key.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), JSON.parse(text)); } catch { return []; }
    return typeof value === 'string' && value.trim() ? [{ command, source: file }] : [];
  });
}

function fromMakefiles(root) {
  return SOURCES.makefiles.flatMap(({ files, targets, command }) => {
    for (const name of files) {
      const text = read(root, name);
      if (text === null) continue;
      return targets
        .filter((t) => new RegExp(`^${t}\\s*:(?!=)`, 'm').test(text))
        .map((t) => ({ command: `${command} ${t}`, source: name }));
    }
    return [];
  });
}

function fromWorkflows(root) {
  return SOURCES.workflowDirs.flatMap((dir) => fromWorkflowDir(root, dir));
}

function fromWorkflowDir(root, dir) {
  let files;
  try { files = fs.readdirSync(path.join(root, dir)).filter((f) => /\.ya?ml$/.test(f)).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    const rel = `${dir}/${f}`;
    const lines = (read(root, rel) ?? '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*(?:-\s+)?)run:\s*(.*)$/.exec(lines[i]);
      if (!m) continue;
      // A command may go on over the next lines, so the whole step (the lines deeper than `run`) must be free of `${{`.
      let end = i + 1;
      while (end < lines.length && (!lines[end].trim() || lines[end].search(/\S/) > m[1].length)) end++;
      const held = lines.slice(i, end).join('\n').includes(CI_ONLY);
      const body = m[2].trim();
      const cmds = [];
      if (/^[|>][+-]?$/.test(body)) {
        const indent = (lines[i + 1] ?? '').match(/^\s*/)[0].length;
        for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].match(/^\s*/)[0].length >= indent) && indent > 0; j++) {
          if (lines[j].trim()) cmds.push(lines[j].trim());
        }
      } else if (body) cmds.push(body.replace(/^(["'])(.*)\1$/, '$2'));
      let moved = false;
      let joined = false;
      for (const c of cmds) {
        const comment = c.startsWith('#') && !joined;
        if (!comment || held) out.push(...candidate(c, held || moved || joined, { source: rel }));
        moved ||= !comment && changesFolder(c);
        joined = !comment && goesOn(c);
      }
    }
  }
  return out;
}

function fromLanguages(root) {
  return SOURCES.languages.flatMap((rules) => {
    const rule = rules.find(({ file, has }) => {
      const text = read(root, file)?.split(/"""|'''/)[0]; // after a triple quote, a line may be part of a TOML string
      return text !== undefined && (!has || has.test(text));
    });
    if (!rule) return [];
    const { file, command, wrapper } = rule;
    const wrapped = wrapper && fs.existsSync(path.join(root, wrapper));
    return [{ command: wrapped ? command.replace(/^\S+/, `./${wrapper}`) : command, source: file }];
  });
}

// The install to run first, or null. A check may run in a new worktree, which has no node_modules.
function installCommand(root) {
  let pkg;
  try { pkg = JSON.parse(read(root, 'package.json')); } catch { return null; }
  if (![pkg?.dependencies, pkg?.devDependencies].some((d) => d && Object.keys(d).length > 0)) return null;
  const has = (f) => fs.existsSync(path.join(root, f));
  const locks = [...SOURCES.installs.map((i) => i.lockfile), ...SOURCES.otherLockfiles].filter(has);
  if (locks.length !== 1) return null;
  const found = SOURCES.installs.find((i) => i.lockfile === locks[0]);
  return found && !found.unless.some(has) ? found.command : null;
}

// False only when the system says that nothing is there. What is in the folder does not count: the kit may not be
// allowed to list it.
function mayExist(root, rel) {
  try { return fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false }) !== undefined; } catch { return true; }
}

// Check the entire text, including quoted scripts passed to another shell.
export function redirectWarning(command) {
  return command.includes('&>') ? 'Dash can run a check containing &> in the background and report success before it finishes. Use > file 2>&1 instead. If you need a literal &>, put the command in a script file and run that script as the check.' : null;
}

/** Candidate check commands for the repo at `root`, each with its source file. */
export function detectChecks(root, onRedirect = () => {}) {
  const hasWorkflows = SOURCES.workflowDirs.some((dir) => mayExist(root, dir));
  const all = [
    ...SOURCES.instructionFiles.flatMap((f) => fromInstruction(root, f, BUILD_AND_TEST)),
    ...fromManifests(root, SOURCES.manifests),
    ...fromMakefiles(root),
    ...fromWorkflows(root),
    ...(hasWorkflows ? [] : [
      ...SOURCES.instructionFiles.flatMap((f) => fromInstruction(root, f, TESTING)),
      ...fromLanguages(root),
      ...fromManifests(root, SOURCES.taskFiles),
    ]),
  ];
  // No shell can run a command that the CI service fills in, and one listed after it may test less. So the list ends there.
  const end = all.findIndex((c) => {
    if (c.held || c.command.includes(CI_ONLY)) return true;
    const warning = redirectWarning(c.command);
    if (warning) onRedirect(`${c.source}: ${warning}`);
    return Boolean(warning);
  });
  if (end !== -1) all.length = end;
  const install = installCommand(root);
  const seen = new Set();
  const unique = all.filter((c) => {
    const key = `${c.source}\0${c.command}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!install) return unique;
  // `|| exit` and not `&&`: an `||` or `;` in the repo's command must not run it after a failed install.
  return unique.map((c) => ({ ...c, stated: c.command, command: `[ -d node_modules ] || ${install} || exit; ${c.command}` }));
}

/** Whose words a candidate's command is, to show next to it. Empty when there is nothing to say. */
export function attribution({ own, stated }) {
  if (stated === undefined) return own ? 'the repo\'s own statement' : '';
  const added = 'the install step in front of it is added by the kit';
  return own ? `\`${stated}\` is the repo's own statement; ${added}` : added;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const root = path.resolve(process.argv[2] ?? '.');
  const found = detectChecks(root, console.error);
  if (found.length === 0) console.log('No check command found.');
  for (const c of found) {
    const note = attribution(c);
    console.log(`${c.command}  (${c.source})${note ? `  [${note}]` : ''}`);
  }
}
