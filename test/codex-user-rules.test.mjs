import { it } from 'node:test';
import assert from 'node:assert/strict';
import './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, cpSync, existsSync, chmodSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as codexRules from '../kit/adapters/codex/user-rules.mjs';

const { inspectOnTarget, losses, probe } = codexRules;

it('checks only the active profile and names each restriction', () => {
  const config = { default_permissions: 'sample', permissions: {
    unused: { filesystem: { '/other': 'deny' } },
    sample: { extends: ':workspace', filesystem: { '/dummy': 'deny' }, network: { enabled: false } },
  } };
  assert.deepEqual(losses(config, 'build'), [
    'permissions.sample.filesystem."/dummy"="deny"', 'permissions.sample.network.enabled=false',
  ]);
});

it('read-only modes constrain builds but already match reviews', () => {
  assert.deepEqual(losses({ sandbox_mode: 'read-only' }, 'build'), ['sandbox_mode="read-only"']);
  assert.deepEqual(losses({ sandbox_mode: 'read-only' }, 'review'), []);
  assert.deepEqual(losses({ default_permissions: ':read-only' }, 'build'), ['default_permissions=":read-only"']);
  assert.deepEqual(losses({ sandbox_mode: 'workspace-write' }, 'build'), []);
  assert.deepEqual(losses({}, 'build'), []);
});

it('distinguishes absence from a directory, broken TOML and an unresolved profile', () => {
  const home = makeTempRoot('rules-');
  const inspect = () => inspectOnTarget(createRequire(import.meta.url), { CODEX_HOME: home }, 'build', losses);
  const file = join(home, 'config.toml');
  assert.deepEqual(inspect(), { file, rules: [] });
  writeFileSync(file, 'sandbox_mode = "read-only"');
  assert.deepEqual(inspect(), { file, rules: ['sandbox_mode="read-only"'] });
  for (const text of ['[permissions', 'default_permissions = "missing"']) {
    writeFileSync(file, text);
    assert.deepEqual(inspect().rules, ['config-uncertain']);
  }
  const other = makeTempRoot('rules-dir-');
  mkdirSync(join(other, 'config.toml'));
  assert.deepEqual(inspectOnTarget(createRequire(import.meta.url), { CODEX_HOME: other }, 'build', losses).rules, ['config-uncertain']);
});

it('keeps uncertainty visible alongside known restrictions', () => {
  assert.deepEqual(losses({ profile: 'other', sandbox_mode: 'read-only' }, 'build'),
    ['config-uncertain', 'sandbox_mode="read-only"']);
  assert.deepEqual(losses({ default_permissions: 'sample', permissions: { sample: {} } }, 'build'),
    ['config-uncertain']);
  assert.deepEqual(losses({ sandbox_workspace_write: { exclude_tmpdir_env_var: true } }, 'build'),
    ['sandbox_workspace_write.exclude_tmpdir_env_var=true']);
});

it('names filesystem and network rules through two named parents', () => {
  const config = { default_permissions: 'child', permissions: {
    child: { extends: 'middle' },
    middle: { extends: 'base', network: { enabled: false } },
    base: { extends: ':read-only', filesystem: { '/dummy': 'deny' } },
  } };
  const inherited = [
    'permissions.child.extends="middle"', 'permissions.middle.extends="base"',
    'permissions.middle.network.enabled=false',
  ];
  const deny = 'permissions.base.filesystem."/dummy"="deny"';
  assert.deepEqual(losses(config, 'review'), [...inherited, deny]);
  assert.deepEqual(losses(config, 'build'), [...inherited, 'permissions.base.extends=":read-only"', deny]);
});

it('marks missing, cyclic and unfamiliar parent settings uncertain', () => {
  for (const parent of [undefined, { extends: 'child' }, { unknown: true }]) {
    const permissions = { child: { extends: 'base' } };
    if (parent) permissions.base = parent;
    const rules = losses({ default_permissions: 'child', permissions }, 'build');
    assert.ok(rules.includes('config-uncertain'));
  }
});

function read(text) {
  const home = makeTempRoot('rules-node-');
  writeFileSync(join(home, 'config.toml'), text);
  const load = name => {
    assert.notEqual(name, 'node:child_process');
    return createRequire(import.meta.url)(name);
  };
  return inspectOnTarget(load, { CODEX_HOME: home }, 'build', losses);
}

const harmless = `[projects."/sample.repo"]
trust_level = "trusted"
[tui]
items = ["one", # comment
  { nested = [true, 0xFF, 2.3e-4, 2026-01-01 12:00:00Z] }]
text = """a
sandbox_mode = 'read-only'
"""
[[plugins.entry]]
label = '''# [permissions]
quote "'''
`;

it('reads trust and tui settings and unrelated TOML without a subprocess', () => {
  for (const text of [harmless.split('items')[0], harmless,
    'default_permissions="child"\n[permissions.child]\ndescription="sample"\nextends="base"\n[permissions.base]']) {
    assert.deepEqual(read(text).rules, []);
  }
});

it('finds escaped rules inside inline tables and after multiline strings', () => {
  const deny = 'permissions.child.filesystem."/dummy"="deny"';
  for (const body of [
    '"permiss\\u0069ons" = { child = { filesystem = { "/dummy" = "deny" } } }',
    'permissions."child".filesystem."/dummy" = "de\\u006ey"',
    harmless + '["permissions".child.filesystem]\n"/dummy" = "deny"',
  ]) assert.deepEqual(read('default_permissions="child"\n' + body).rules, [deny]);
});

it('locates uncertain keys without disclosing values', () => {
  for (const [text, key] of [
    ['profile = "secret"', 'profile'], ['sandbox_mode = "secret"', 'sandbox_mode'],
    ['default_permissions = "secret"', 'default_permissions'],
    ['deny_reads = ["secret"]', 'deny_reads'],
    ['sandbox_workspace_write = { unknown = "secret" }', 'unknown'],
    ['"sandbox_mode" = "secret', 'sandbox_mode'],
  ]) {
    const report = read('model="private"\n' + text);
    assert.deepEqual(report.rules, ['config-uncertain']);
    assert.match(report.reason, new RegExp('line 2.*' + key));
    assert.doesNotMatch(report.reason, /secret|private/);
  }
});

it('allows unparsed settings with no protection keys', () => {
  for (const text of ['x = [1,,2]', 'x = 01', 'x = 2025-02-30', 'x = 1\nx = 2',
    'x = {}\nx.y = 1', 'x = """unfinished', 'x = "\\q"', '[x]\n[x]']) {
    assert.deepEqual(read(text).rules, [], text);
  }
});

it('names unknown inline profile settings alongside inherited losses', () => {
  const report = read(`default_permissions = "child"
permissions.child = { extends = "base", description = "private", future = "secret" }
[permissions.base.filesystem]
"/dummy" = "deny"`);
  assert.match(report.reason, /line 2.*future/);
  assert.ok(report.rules.includes('config-uncertain'));
  assert.ok(report.rules.includes('permissions.base.filesystem."/dummy"="deny"'));
  assert.doesNotMatch(JSON.stringify([report.rules, report.reason]), /private|secret/);
});

it('checks for protection keys across unsupported TOML forms', () => {
  for (const value of ['{\n # permissions = "ignored"\n color = "blue"\n}', '{ color = "blue", }',
    '"\\e"', '"\\x41"', '12:34', '23:59:60']) {
    const text = '"tui".theme = ' + value + ' # [profiles]\n';
    assert.deepEqual(read(text).rules, [], text);
    const report = read(text + '"permiss\\x69ons".sample = "secret"');
    assert.deepEqual(report.rules, ['config-uncertain']);
    assert.equal(report.reason, 'line ' + text.split('\n').length + ' key "permissions"');
  }
});

it('distinguishes comments from hashes inside strings and quoted keys', () => {
  const prefix = 'clock = 12:34\n';
  for (const [body, key] of [
    ['[[ "pro\\u0066iles".sample ]]', 'profiles'],
    ['items = [{ label = "#", approval_policy = "secret" }]', 'approval_policy'],
    ["'#'.'deny_reads' = ['secret']", 'deny_reads'],
    ['"\\U00000073andbox_mode" = "secret"', 'sandbox_mode'],
    ['default_permissions = "secret"', 'default_permissions'],
  ]) {
    const report = read(prefix + body);
    assert.deepEqual(report.rules, ['config-uncertain']);
    assert.equal(report.reason, 'line 2 key "' + key + '"');
  }
  assert.deepEqual(read(prefix + 'items = ["#", "deny"] # sandbox_mode = "secret"').rules, []);
  assert.deepEqual(read(prefix + 'items = [\n ["deny-secret"]\n]').rules, []);
  assert.equal(read(prefix + 'label = deny-secret\n["profiles"]').reason, 'line 3 key "profiles"');
  assert.equal(read(prefix + 'label = """#\n#"""\n["profiles"]').reason, 'line 4 key "profiles"');
});

it('ignores protection substrings in project and server names with TOML 1.1 syntax', () => {
  const prefix = 'clock = 12:34\n';
  const repo = ['', 'home', 'Denys', 'repo'].join('/');
  for (const header of ['[projects."/srv/sandbox-demo"]', `[projects."${repo}"]`, '[mcp_servers.profiler]']) {
    assert.deepEqual(read(prefix + header).rules, [], header);
  }
  const report = read(prefix + 'sandbox_mode = "read-only"');
  assert.deepEqual(report.rules, ['config-uncertain']);
  assert.equal(report.reason, 'line 2 key "sandbox_mode"');
});

it('keeps malformed values out of TOML 1.1 fallback diagnostics', () => {
  for (const sample of ['k = "DUMMYVALUE-profile-zz.', 'k = dummy.DUMMY-deny-zz']) {
    const { rules, reason } = read('clock = 12:34\n' + sample);
    assert.deepEqual(rules, []);
    assert.equal(reason, undefined);
  }
});

it('reports coordinator writes and network access against user restrictions', () => {
  assert.deepEqual(losses({ sandbox_mode: 'read-only', default_permissions: ':read-only',
    sandbox_workspace_write: { exclude_slash_tmp: true, exclude_tmpdir_env_var: true, network_access: false },
  }, 'coordinate'), [
    'sandbox_mode="read-only"', 'sandbox_workspace_write.exclude_slash_tmp=true',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true', 'sandbox_workspace_write.network_access=false',
    'default_permissions=":read-only"',
  ]);
  assert.deepEqual(losses({ default_permissions: 'safe', permissions: { safe: { extends: ':read-only' } } },
    'coordinate'), ['permissions.safe.extends=":read-only"']);
  assert.deepEqual(losses({ sandbox_workspace_write: { network_access: true, exclude_slash_tmp: false } },
    'coordinate'), []);
});

// v1 277: a review picks its own permission profile, so a sandbox mode or a same-named table must stop the start.
const PROFILE = 'nakama-review-0123456789abcdef0123456789abcdef';
function reviewProbe({ user = '', project, folder = '.', set = 'review' }) {
  const home = makeTempRoot('rules-home-');
  const repo = makeTempRoot('rules-repo-');
  writeFileSync(join(home, 'config.toml'), user);
  mkdirSync(join(repo, '.git'));
  mkdirSync(join(repo, folder, '.codex'), { recursive: true });
  mkdirSync(join(repo, 'sub'), { recursive: true });
  if (project !== undefined) writeFileSync(join(repo, folder, '.codex/config.toml'), project);
  return probeRepo({ home, repo, set });
}
function probeRepo({ home, repo, set, start = 'sub' }) {
  const args = ['-c', `default_permissions="${PROFILE}"`, '-c', `permissions.${PROFILE}={}`, '-a', 'never'];
  const r = spawnSync(process.execPath, ['--input-type=commonjs', '-'], { encoding: 'utf8',
    input: probe(set, { args, project: join(repo, start) }), env: { ...process.env, CODEX_HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const named = `[permissions.${PROFILE}.filesystem]\n"/dummy" = "write"\n`;
const widening = [
  ['sandbox_mode', 'sandbox_mode = "danger-full-access"', /sets sandbox_mode/],
  ['a read-only sandbox_mode', 'sandbox_mode = "read-only"', /sets sandbox_mode/],
  ['sandbox_mode in the selected config profile', 'profile = "p"\n[profiles.p]\nsandbox_mode = "workspace-write"', /sets sandbox_mode/],
  ['the same profile name', named, /names this start's permission profile/],
  ['protection keys that cannot be parsed', 'clock = 12:34\nsandbox_mode = "workspace-write"', /cannot be read/],
];
for (const [what, text, error] of widening) {
  it(`refuses a review when the user file has ${what}`, () => {
    const report = reviewProbe({ user: text });
    assert.match(report.error ?? '', error);
    assert.match(report.error, /config\.toml/);
    assert.doesNotMatch(report.error, /dummy|danger-full-access/);
  });
  it(`refuses a review when the project file has ${what}`, () => {
    for (const folder of ['.', 'sub']) assert.match(reviewProbe({ project: text, folder }).error ?? '', error, folder);
  });
}

// The made checkout is read from its own files: a real clone of a commit that holds the file.
for (const [what, text, error] of [widening[0], widening[3]]) {
  it(`refuses a review of a made clone whose project file has ${what}`, () => {
    const from = makeTempRoot('rules-from-');
    mkdirSync(join(from, '.codex'));
    writeFileSync(join(from, '.codex/config.toml'), text);
    git(from, ['init', '-q']);
    git(from, ['add', '-A']);
    git(from, ['commit', '-qm', 'sample']);
    const repo = makeTempRoot('rules-clone-');
    git(from, ['clone', '-q', from, repo]);
    const report = probeRepo({ home: makeTempRoot('rules-home-'), repo, set: 'review', start: '.' });
    assert.match(report.error ?? '', error);
  });
}

it('lets a review start beside other profiles, and leaves the other sets as they were', () => {
  const other = '[permissions.other.filesystem]\n"/dummy" = "write"\n';
  assert.equal(reviewProbe({ user: other, project: other }).error, undefined);
  // Guard: this held before the change. Only the review set refuses a sandbox mode.
  for (const set of ['read-only', 'build']) {
    const report = reviewProbe({ user: 'sandbox_mode = "workspace-write"', project: 'sandbox_mode = "workspace-write"', set });
    assert.deepEqual([report.error, report.rules], [undefined, []], set);
  }
  assert.equal(codexRules.readsNewCheckout('review'), true);
  assert.equal(codexRules.readsNewCheckout('build'), false);
});

// v1 387: a project's MCP server is a program that the branch names, and Codex starts it.
const server = '[mcp_servers.sample]\ncommand = "dummy-program"\n';
const naming = [
  ['a server table', server, /sets mcp_servers/],
  ['a dotted server key', 'mcp_servers.sample.command = "dummy-program"', /sets mcp_servers/],
  ['an inline server table', 'mcp_servers = { sample = { command = "dummy-program" } }', /sets mcp_servers/],
  ['an escaped server key', '["mcp\\u005fservers".sample]\ncommand = "dummy-program"', /sets mcp_servers/],
  ['text that cannot be parsed', '[mcp_servers', /cannot be read/],
  ['broken text with no protection key', 'x = [1,,2]', /cannot be read/],
  ['bytes that are not UTF-8', Buffer.from([0x78, 0x3d, 0x22, 0xff, 0x22]), /cannot be read/],
];
for (const set of ['review', 'read-only']) {
  for (const [what, text, error] of naming) {
    it(`refuses a ${set} start when the project file has ${what}`, () => {
      for (const report of [
        reviewProbe({ set, project: text }),
        reviewProbe({ set, project: text, folder: 'sub' }),
      ]) {
        assert.match(report.error ?? '', error);
        assert.match(report.error, /[\\/]\.codex[\\/]config\.toml /);
        assert.doesNotMatch(report.error, /dummy/);
      }
    });
  }

  it(`refuses a ${set} start when the project file cannot be opened as a file`, () => {
    const repo = makeTempRoot('rules-repo-');
    mkdirSync(join(repo, '.git'));
    mkdirSync(join(repo, '.codex/config.toml'), { recursive: true });
    const report = probeRepo({ home: makeTempRoot('rules-home-'), repo, set, start: '.' });
    assert.match(report.error ?? '', /config\.toml cannot be read/);
  });

  // v1 358: a file with no read permission, and a link to nothing. Root reads through mode 000.
  for (const [what, make, skip] of [
    ['has mode 000', file => { writeFileSync(file, 'model = "sample"'); chmodSync(file, 0); }, process.getuid?.() === 0],
    ['is a dangling link', file => symlinkSync('gone.toml', file), false],
  ]) {
    it(`refuses a ${set} start when the project file ${what}`, { skip }, () => {
      const repo = makeTempRoot('rules-repo-');
      mkdirSync(join(repo, '.git'));
      mkdirSync(join(repo, '.codex'));
      make(join(repo, '.codex/config.toml'));
      const report = probeRepo({ home: makeTempRoot('rules-home-'), repo, set, start: '.' });
      assert.match(report.error ?? '', /config\.toml cannot be read/);
    });
  }

  it(`lets a ${set} start run beside harmless project keys and the user's own servers`, () => {
    const harmlessKeys = 'model = "sample"\n[tui]\nanimations = false\n# mcp_servers\n';
    for (const options of [
      { project: harmlessKeys },
      { project: harmlessKeys, user: server },
      { user: server },
      { project: '\ufeff' + harmlessKeys, user: server },
    ]) assert.equal(reviewProbe({ set, ...options }).error, undefined, JSON.stringify(options));
  });

  it(`lets a ${set} start run when the project path holds no file of its own`, () => {
    // A repo whose top is the user's home: the file found there is the user's own.
    const own = makeTempRoot('rules-repo-');
    mkdirSync(join(own, '.git'));
    mkdirSync(join(own, '.codex'));
    mkdirSync(join(own, 'sub'));
    writeFileSync(join(own, '.codex/config.toml'), server);
    assert.equal(probeRepo({ home: join(own, '.codex'), repo: own, set }).error, undefined);
    // A plain file named .codex holds no config.
    const plain = makeTempRoot('rules-repo-');
    mkdirSync(join(plain, '.git'));
    mkdirSync(join(plain, 'sub'));
    writeFileSync(join(plain, '.codex'), '');
    assert.equal(probeRepo({ home: makeTempRoot('rules-home-'), repo: plain, set }).error, undefined);
  });
}

it('leaves a build beside the project file as it was, and reads it for both reading sets', () => {
  for (const project of [server, '[mcp_servers']) {
    assert.equal(reviewProbe({ set: 'build', project }).error, undefined);
  }
  assert.equal(codexRules.readsNewCheckout('read-only'), true);
  assert.equal(codexRules.readsNewCheckout('coordinate'), false);
  // Before the checkout is made, only the user's file is read.
  assert.doesNotMatch(probe('review', { args: [], project: null }), /inspectProject/);
});

// v1 387: Git changes names and bytes on the way to disk, so dispatch reads the checkout it made.
function git(cwd, args, input) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k)));
  const r = spawnSync('git', ['-c', 'user.name=sample', '-c', 'user.email=sample@example.com', ...args],
    { cwd, env, input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function startOnNewCheckout(entries, { route = 'clone', role = 'archaeologist', filler = 0 } = {}) {
  const root = makeTempRoot('rules-start-');
  const home = makeTempRoot('rules-home-');
  const folder = join(makeTempRoot('rules-made-'), 'made');
  const herdr = join(makeTempRoot('rules-herdr-'), 'herdr');
  const calls = herdr + '-calls';
  writeFileSync(herdr, `#!/bin/sh\necho "$@" >> '${calls}'\nexit 1\n`);
  chmodSync(herdr, 0o755);
  const kit = new URL('../kit/', import.meta.url);
  cpSync(new URL('docs/agents/', kit), join(root, 'docs/agents'), { recursive: true });
  cpSync(new URL('adapters/codex/', kit), join(root, 'docs/agents/adapters/codex'), { recursive: true });
  writeFileSync(join(root, 'ticket.md'), 'sample');
  git(root, ['init', '-q']);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(root, ['add', '-A']);
  for (const [path, text, mode = '100644'] of entries) {
    const blob = git(root, ['hash-object', '-w', '--stdin'], text);
    git(root, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`]);
  }
  if (filler) {
    const blob = git(root, ['hash-object', '-w', '--stdin'], '');
    git(root, ['update-index', '--index-info'],
      Array.from({ length: filler }, (_, i) => `100644 ${blob}\tfiller-${i}-${'x'.repeat(40)}\n`).join(''));
  }
  git(root, ['commit', '-qm', 'sample']);
  if (role === 'swordsman') git(root, ['branch', 'topic']);
  const staffing = JSON.parse(readFileSync(new URL('docs/agents/staffing.json', kit), 'utf8'));
  const { model } = staffing.roles[role].find(row => row.harness === 'codex');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|HERDR|NAKAMA|DISPATCH)_/.test(k)));
  const made = route === 'clone' ? ['--clone'] : ['--worktree', 'made-branch'];
  // A review names the branch to clone; on a new worktree it takes a brief instead.
  if (role === 'swordsman') made.push(...(route === 'clone' ? ['--branch', 'topic'] : ['--brief', 'ticket.md']));
  const run = (extra) => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('scripts/dispatch.mjs', kit)), role, 'ticket.md',
      '--harness', 'codex', '--model', model, '--caller', 'navigator', '--cwd', folder, ...extra], { cwd: root, encoding: 'utf8',
      env: { ...env, CODEX_HOME: home, DISPATCH_REPO_ROOT: root, DISPATCH_HERDR: herdr, HERDR_WORKSPACE_ID: 'w0' } });
    return { stderr: r.stderr, root, folder, reachedPane: existsSync(calls) && readFileSync(calls, 'utf8').includes('tab create') };
  };
  // `again`: the retry in the kept folder, with nothing new made.
  return { ...run(made), again: () => run([]) };
}

const serverConfig = ['cfg/config.toml', server];
const reencoded = [['.codex/config.toml', '["\u00a5u006dcp_servers".sample]\ncommand = "dummy-program"\n'],
  ['.gitattributes', '.codex/config.toml working-tree-encoding=SHIFT-JIS\n']];
for (const route of ['clone', 'worktree']) {
  for (const [what, entries, error] of [
    ['a re-encoded server key', reencoded, /sets mcp_servers/],
    ['a symlinked .codex', [serverConfig, ['.codex', 'cfg', '120000']], /sets mcp_servers/],
    ['a symlinked project file', [serverConfig, ['.codex/config.toml', '../cfg/config.toml', '120000']], /sets mcp_servers/],
    ['a broken project file', [['.codex/config.toml', '[mcp_servers']], /cannot be read/],
  ]) {
    it(`refuses a start on a new ${route} that holds ${what}, and says what is left`, () => {
      const { stderr, reachedPane, folder, again } = startOnNewCheckout(entries, { route });
      assert.match(stderr, error);
      assert.equal(reachedPane, false);
      assert.equal(existsSync(folder), true);
      assert.ok(stderr.includes(folder), stderr);
      assert.doesNotMatch(stderr, /dummy/);
      // The kept folder may hold the fix, so the message never says to remove it.
      assert.doesNotMatch(stderr, /worktree remove|--force|branch -d|delete/);
      if (route === 'clone') {
        assert.match(stderr, /left behind.*pass another --cwd/);
      } else {
        assert.match(stderr, /left behind.*fix it there, then retry with --cwd .* and without --worktree/);
        rmSync(join(folder, '.codex'), { recursive: true, force: true });
        const retry = again();
        assert.equal(retry.reachedPane, true, retry.stderr);
      }
    });
  }

  it(`lets a start on a new ${route} reach its pane with a plain project file, or none`, () => {
    for (const entries of [[], [['.codex/config.toml', 'model = "sample"']], [['.codex', '']]]) {
      const { stderr, reachedPane } = startOnNewCheckout(entries, { route });
      assert.equal(reachedPane, true, stderr);
    }
  });

  it(`asks the disk about another letter case on a new ${route}`, () => {
    for (const path of ['.CODEX/config.toml', '.codex/Config.toml']) {
      const { stderr, reachedPane, folder } = startOnNewCheckout([[path, server]], { route });
      // Codex finds the file only where the disk takes either case.
      assert.equal(reachedPane, !existsSync(join(folder, '.codex/config.toml')), path + ' ' + stderr);
    }
  });
}

it('lets a start reach its pane beside 16,000 top-level files', () => {
  const { stderr, reachedPane } = startOnNewCheckout([['.codex/config.toml', 'model = "sample"']], { filler: 16000 });
  assert.equal(reachedPane, true, stderr.slice(-2000));
});

it('reads the made checkout of a review start too', () => {
  const { stderr, reachedPane } = startOnNewCheckout([['.codex/config.toml', 'sandbox_mode = "read-only"']], { role: 'swordsman' });
  assert.match(stderr, /sets sandbox_mode.*left behind/);
  assert.equal(reachedPane, false);
});

for (const [what, text, error] of [
  ['names a server', server, /sets mcp_servers.*left behind/],
  ['cannot be parsed', '[mcp_servers', /cannot be read.*left behind/],
]) {
  it(`refuses a review start whose made checkout ${what}`, () => {
    const { stderr, reachedPane } = startOnNewCheckout([['.codex/config.toml', text]], { role: 'swordsman' });
    assert.match(stderr, error);
    assert.equal(reachedPane, false);
  });
}

// v1 397: a project rules file can allow a command, and Codex then runs it outside the sandbox.
const allow = 'prefix_rule(pattern=["touch"], decision="allow")\n';
for (const set of ['review', 'read-only']) {
  it(`refuses a ${set} start on a checkout whose .codex/rules holds rules`, () => {
    for (const folder of ['.', 'sub']) {
      const repo = makeTempRoot('rules-repo-');
      const home = makeTempRoot('rules-home-');
      mkdirSync(join(repo, '.git'));
      mkdirSync(join(repo, 'sub'));
      const rules = join(repo, folder, '.codex/rules');
      const error = () => probeRepo({ home, repo, set }).error;
      mkdirSync(rules, { recursive: true });
      writeFileSync(join(rules, 'notes.md'), 'sample');
      assert.equal(error(), undefined, 'no rules file');
      writeFileSync(join(rules, 'sample.rules'), allow);
      assert.match(error() ?? '', /[\\/]\.codex[\\/]rules holds rules/);
      assert.doesNotMatch(error(), /touch|delete|--force/);
      assert.equal(probeRepo({ home, repo, set: 'build' }).error, undefined);
    }
  });
}

it('refuses a rules folder it cannot list, but not the user\'s own rules', () => {
  // A repo whose top is the user's home: the rules found there are the user's own.
  const own = makeTempRoot('rules-repo-');
  const home = join(own, '.codex');
  mkdirSync(join(own, '.git'));
  mkdirSync(join(own, 'sub'));
  mkdirSync(join(home, 'rules'), { recursive: true });
  writeFileSync(join(home, 'rules/default.rules'), allow);
  assert.equal(probeRepo({ home, repo: own, set: 'review' }).error, undefined);
  // Under another Codex home the same folder is the repo's.
  const other = makeTempRoot('rules-home-');
  assert.match(probeRepo({ home: other, repo: own, set: 'review' }).error ?? '', /holds rules/);
  // A link to itself cannot be listed.
  rmSync(join(home, 'rules'), { recursive: true });
  symlinkSync('rules', join(home, 'rules'));
  assert.match(probeRepo({ home: other, repo: own, set: 'review' }).error ?? '', /rules cannot be read/);
});

// The archaeologist starts read-only and the swordsman starts a review.
for (const role of ['archaeologist', 'swordsman']) {
  for (const route of ['clone', 'worktree']) {
    it(`refuses the ${role} on a new ${route} that holds rules, and again once it exists`, () => {
      const { stderr, reachedPane, again } = startOnNewCheckout([['.codex/rules/sample.rules', allow]], { route, role });
      assert.match(stderr, /holds rules.*left behind/);
      assert.equal(reachedPane, false);
      const retry = again();
      assert.match(retry.stderr, /holds rules/);
      assert.equal(retry.reachedPane, false);
    });
  }
}

// v1 423: a headless Codex review keeps the same widening and project-file refusals as a pane review.
for (const [what, text, error] of widening) {
  it(`refuses a headless review when the user file has ${what}`, () => {
    const report = reviewProbe({ user: text, set: 'review-headless' });
    assert.match(report.error ?? '', error);
    assert.match(report.error, /config\.toml/);
    assert.doesNotMatch(report.error, /dummy|danger-full-access/);
  });
  it(`refuses a headless review when the project file has ${what}`, () => {
    for (const folder of ['.', 'sub']) {
      assert.match(reviewProbe({ project: text, folder, set: 'review-headless' }).error ?? '', error, folder);
    }
  });
}

for (const [what, text, error] of naming) {
  it(`refuses a headless review when the project file has ${what}`, () => {
    for (const folder of ['.', 'sub']) {
      const report = reviewProbe({ project: text, folder, set: 'review-headless' });
      assert.match(report.error ?? '', error, folder);
      assert.match(report.error, /[\\/]\.codex[\\/]config\.toml /);
      assert.doesNotMatch(report.error, /dummy/);
    }
  });
}

it('refuses a headless review on a checkout whose .codex/rules holds rules, and reads new checkouts', () => {
  assert.equal(codexRules.readsNewCheckout('review-headless'), true);
  const repo = makeTempRoot('rules-repo-');
  const home = makeTempRoot('rules-home-');
  mkdirSync(join(repo, '.git'));
  mkdirSync(join(repo, 'sub'));
  mkdirSync(join(repo, '.codex/rules'), { recursive: true });
  writeFileSync(join(repo, '.codex/rules/sample.rules'), allow);
  assert.match(probeRepo({ home, repo, set: 'review-headless' }).error ?? '', /[\\/]\.codex[\\/]rules holds rules/);
});

function startHeadlessCodexReview(entries, { user = '', shapeArgs } = {}) {
  const root = makeTempRoot('rules-headless-');
  const home = makeTempRoot('rules-home-');
  const folder = join(makeTempRoot('rules-made-'), 'made');
  const bin = makeTempRoot('rules-bin-');
  const ranFile = join(bin, 'ran.json');
  writeFileSync(join(bin, 'codex'), `#!/bin/sh
${process.execPath} -e 'require("node:fs").writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))' '${ranFile}' "$@"
echo '{"response":"DONE swordsman test: PASS deadbeef"}'
`);
  chmodSync(join(bin, 'codex'), 0o755);
  if (user) writeFileSync(join(home, 'config.toml'), user);
  const kit = new URL('../kit/', import.meta.url);
  cpSync(new URL('docs/agents/', kit), join(root, 'docs/agents'), { recursive: true });
  cpSync(new URL('adapters/codex/', kit), join(root, 'docs/agents/adapters/codex'), { recursive: true });
  const adapterFile = join(root, 'docs/agents/adapters/codex/adapter.json');
  const installed = JSON.parse(readFileSync(adapterFile, 'utf8'));
  installed.toolSets['review-headless'] = {
    headless: true,
    reason: 'test headless codex review',
    args: shapeArgs ?? ['exec', '--model', '{model}', '--sandbox', 'read-only', '{prompt}'],
    output: { answer: ['response'] },
  };
  writeFileSync(adapterFile, JSON.stringify(installed));
  const staffingFile = join(root, 'docs/agents/staffing.json');
  const staffing = JSON.parse(readFileSync(staffingFile, 'utf8'));
  const row = staffing.roles.swordsman.find(r => r.harness === 'codex');
  row.headless = true;
  writeFileSync(staffingFile, JSON.stringify(staffing));
  writeFileSync(join(root, 'ticket.md'), 'sample');
  git(root, ['init', '-q']);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(root, ['add', '-A']);
  for (const [path, text, mode = '100644'] of entries) {
    const blob = git(root, ['hash-object', '-w', '--stdin'], text);
    git(root, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`]);
  }
  git(root, ['commit', '-qm', 'sample']);
  git(root, ['branch', 'topic']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|HERDR|NAKAMA|DISPATCH)_/.test(k)));
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('scripts/dispatch.mjs', kit)), 'swordsman', 'ticket.md',
    '--harness', 'codex', '--model', row.model, '--caller', 'navigator', '--cwd', folder, '--clone', '--branch', 'topic'], {
    cwd: root, encoding: 'utf8',
    env: { ...env, PATH: `${bin}:${env.PATH}`, CODEX_HOME: home, DISPATCH_REPO_ROOT: root },
  });
  return { status: r.status, stderr: r.stderr, stdout: r.stdout, folder,
    ran: existsSync(ranFile), argv: existsSync(ranFile) ? JSON.parse(readFileSync(ranFile, 'utf8')) : null };
}

for (const [what, entries, error] of [
  ['widening sandbox_mode', [['.codex/config.toml', 'sandbox_mode = "danger-full-access"']], /sets sandbox_mode.*left behind/],
  ['project mcp_servers', [['.codex/config.toml', server]], /sets mcp_servers.*left behind/],
  ['project rules', [['.codex/rules/sample.rules', allow]], /holds rules.*left behind/],
]) {
  it(`refuses a dispatched headless Codex review whose cloned branch has ${what}`, () => {
    const { status, stderr, ran } = startHeadlessCodexReview(entries);
    assert.notEqual(status, 0);
    assert.match(stderr, error);
    assert.equal(ran, false);
  });
}

it('fills {permissionProfile} on a dispatched headless Codex review and refuses widening user config', () => {
  const shapeArgs = [
    'exec', '--model', '{model}',
    '-c', 'default_permissions="{permissionProfile}"',
    '-c', 'permissions.{permissionProfile}.extends=":read-only"',
    '{prompt}',
  ];
  const ok = startHeadlessCodexReview([], { shapeArgs });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.ran, true);
  assert.ok(ok.argv.some(a => /^default_permissions="nakama-review-[0-9a-f]+"$/.test(a)), JSON.stringify(ok.argv));
  const blocked = startHeadlessCodexReview([], { shapeArgs, user: 'sandbox_mode = "danger-full-access"' });
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /sets sandbox_mode/);
  assert.equal(blocked.ran, false);
});

it('guard: runs a dispatched headless Codex review when user and project configs are clean', () => {
  const { status, stderr, ran, argv } = startHeadlessCodexReview([['.codex/config.toml', 'model = "sample"']]);
  assert.equal(status, 0, stderr);
  assert.equal(ran, true);
  assert.ok(argv.includes('--sandbox') && argv.includes('read-only'), JSON.stringify(argv));
});
