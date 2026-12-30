// v1 394: an agy start refuses a checkout whose config folders name programs agy would run.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeTempRoot } from './helpers/temp.mjs';
import * as agyRules from '../kit/adapters/agy/user-rules.mjs';

const KIT = new URL('../kit/', import.meta.url);
const HOOKS = '{"sample":{"SessionStart":[{"type":"command","command":"dummy-program"}]}}';
const REFUSED = /agy runs programs/;

function write(root, file, text = HOOKS) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

function probeRepo(repo, { set = 'review', folder = '.' } = {}) {
  mkdirSync(join(repo, folder), { recursive: true });
  const input = agyRules.probe(set, { project: join(repo, folder) });
  const r = spawnSync(process.execPath, ['--input-type=commonjs', '-'], { encoding: 'utf8', input });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.ok(report.file);
  assert.deepEqual(report.rules, []);
  return report;
}

function repoWith(...files) {
  const repo = makeTempRoot('agy-repo-');
  mkdirSync(join(repo, '.git'));
  for (const file of files) write(repo, file);
  return repo;
}

// Seen to run on agy 1.6.4, headless in a folder it was never told to trust, except the sidecar.
for (const file of [
  ...['.agents', '.agent', '_agents', '_agent'].flatMap(dir => [`${dir}/hooks.json`, `${dir}/mcp_config.json`]),
  '.agents/plugins.json',
  '.agents/plugins/sample/plugin.json',
  '.agents/plugins/sample/hooks.json',
  '.agents/sidecars/sample/sidecar.json',
]) {
  it(`refuses ${file}`, () => {
    assert.match(probeRepo(repoWith(file)).error ?? '', REFUSED);
  });
}

it('refuses by presence, whatever the file holds', () => {
  const repo = repoWith();
  write(repo, '.agents/mcp_config.json', '');
  assert.match(probeRepo(repo).error, REFUSED);
});

it('refuses a config folder, or a folder of plugins, that is a link', () => {
  for (const link of ['.agents', '_agent', '.agents/plugins', '.agents/plugins/sample']) {
    const repo = repoWith();
    mkdirSync(join(repo, 'elsewhere'));
    mkdirSync(dirname(join(repo, link)), { recursive: true });
    symlinkSync(join(repo, 'elsewhere'), join(repo, link));
    assert.match(probeRepo(repo).error ?? '', /is a link/, link);
  }
});

it('reads every folder from the start folder to the top of the checkout, and none beside or above', () => {
  assert.match(probeRepo(repoWith('sub/.agents/hooks.json'), { folder: 'sub/deeper' }).error, REFUSED);
  assert.match(probeRepo(repoWith('.agents/hooks.json'), { folder: 'sub' }).error, REFUSED);
  assert.equal(probeRepo(repoWith('other/.agents/hooks.json'), { folder: 'sub' }).error, undefined);
  const outer = repoWith('.agents/hooks.json');
  mkdirSync(join(outer, 'inner/.git'), { recursive: true });
  assert.equal(probeRepo(outer, { folder: 'inner' }).error, undefined);
});

it('starts beside skills, rules and a plain file with a config folder\'s name', () => {
  const repo = repoWith('.agents/skills/sample/SKILL.md', '.agents/rules/sample.md', '.agents/plugins/README.md',
    '.agents/skills.json', '.agent', 'hooks.json', 'mcp_config.json');
  assert.equal(probeRepo(repo).error, undefined);
});

it('reads for every set that reads a branch, and nothing before a checkout is made', () => {
  for (const set of ['review', 'review-headless', 'read-only', 'build']) {
    assert.equal(agyRules.readsNewCheckout(set), true, set);
    assert.match(probeRepo(repoWith('.agents/hooks.json'), { set }).error, REFUSED, set);
  }
  assert.equal(agyRules.readsNewCheckout('coordinate'), false);
  assert.equal(agyRules.probe('coordinate', { project: '/anywhere' }), null);
  assert.equal(agyRules.probe('review', { project: null }), null);
});

// Custom agents, refused by presence: a repo's own unchanged ones too.
const NO_REVIEW = /no agy review from the kit.*another harness/;

// The last config folder is spelled with a long s (U+017F), which macOS reads as an s.
for (const file of [
  ...['.agents', '.agent', '_agents', '_agent'].flatMap(dir => [`${dir}/agents/sample/agent.md`, `${dir}/agents/sample.md`, `${dir}/agents.json`]),
  '.agents/agents/README.txt',
  '.Agents/agents/sample.md', '.agents/Agents/sample.md', '_AGENT/AGENTS.JSON', '.agents/Agents.json', '.agent\u017f/agents/sample.md',
]) {
  it(`refuses ${file}`, () => {
    // The refusal names the first entry of agents/, or agents.json itself.
    const named = file.replace(/(\/sample)\/agent\.md$/, '$1');
    const { error } = probeRepo(repoWith(file));
    assert.match(error ?? '', REFUSED);
    assert.match(error, NO_REVIEW);
    assert.ok(error.includes(named), error);
  });
}

it('refuses an agent whatever it holds, and an empty folder for one', () => {
  const repo = repoWith();
  write(repo, '.agents/agents.json', '');
  assert.match(probeRepo(repo).error ?? '', REFUSED);
  const empty = repoWith();
  mkdirSync(join(empty, '.agents/agents/sample'), { recursive: true });
  assert.match(probeRepo(empty).error ?? '', REFUSED);
});

it('refuses a file in place of the agents folder', () => {
  assert.match(probeRepo(repoWith('.agents/agents')).error ?? '', REFUSED);
});

it('refuses a linked agents folder, agent or agents.json, and a linked config folder in another letter case', () => {
  for (const link of ['.agents/agents', '.agents/agents/sample', '.agents/agents/sample.md', '.agents/agents.json', '.agents/Agents', '.Agents']) {
    const repo = repoWith();
    mkdirSync(join(repo, 'elsewhere'));
    mkdirSync(dirname(join(repo, link)), { recursive: true });
    symlinkSync(join(repo, 'elsewhere'), join(repo, link));
    assert.match(probeRepo(repo).error ?? '', /is a link/, link);
  }
});

it('reads agents in every folder from the start folder to the top of the checkout, and none beside', () => {
  assert.match(probeRepo(repoWith('sub/.agents/agents/sample.md'), { folder: 'sub/deeper' }).error ?? '', REFUSED);
  assert.match(probeRepo(repoWith('.agents/agents.json'), { folder: 'sub' }).error ?? '', REFUSED);
  assert.equal(probeRepo(repoWith('other/.agents/agents.json'), { folder: 'sub' }).error, undefined);
});

it('guard: starts beside an empty agents folder, agents outside a config folder and a sidecars.json', () => {
  const repo = repoWith('agents/sample.md', 'agents.json', '.agents/skills/sample/agents/sample.md', '.agents/sidecars.json');
  mkdirSync(join(repo, '.agents/agents'));
  assert.equal(probeRepo(repo).error, undefined);
});

function git(cwd, args, input) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k)));
  const r = spawnSync('git', ['-c', 'user.name=sample', '-c', 'user.email=<you@example.com>', ...args],
    { cwd, env, input, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

// A real dispatch with a fake Herdr and a fake agy. `entries` are committed on main and on `topic`.
function start(entries, { route, role, headless = false, kit = KIT }) {
  const scratch = makeTempRoot('agy-bin-');
  const root = join(scratch, 'repo');
  const folder = join(makeTempRoot('agy-made-'), 'made');
  const herdr = join(scratch, 'herdr');
  const calls = herdr + '-calls';
  const ran = join(scratch, 'agy-ran');
  writeFileSync(herdr, `#!/bin/sh\necho "$@" >> '${calls}'\nexit 1\n`);
  writeFileSync(join(scratch, 'agy'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${ran}'\necho '{"status":"SUCCESS","response":"ok"}'\n`);
  chmodSync(herdr, 0o755);
  chmodSync(join(scratch, 'agy'), 0o755);
  cpSync(new URL('docs/agents/', kit), join(root, 'docs/agents'), { recursive: true });
  cpSync(new URL('adapters/agy/', kit), join(root, 'docs/agents/adapters/agy'), { recursive: true });
  const staffing = JSON.parse(readFileSync(join(root, 'docs/agents/staffing.json'), 'utf8'));
  // The shipped rows stay, so the staffing checks pass; the agy row is first and picked by name.
  const reviews = [...new Set(staffing.roles[role].flatMap(row => row.reviews ?? []))];
  const when = staffing.roles[role][0].when;
  staffing.roles[role].unshift({ harness: 'agy', provider: 'google', model: 'gemini-sample', rung: 'standard',
    ...(when && { when }), ...(reviews.length && { reviews }), ...(headless && { headless }) });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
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
  if (route === 'existing') git(root, ['worktree', 'add', '-q', folder, 'topic']);
  const where = {
    existing: ['--cwd', folder],
    clone: ['--clone', '--cwd', folder, ...(role === 'swordsman' ? ['--branch', 'topic'] : [])],
    worktree: ['--worktree', 'made-branch', '--cwd', folder],
  }[route];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|HERDR|NAKAMA|DISPATCH)_/.test(k)));
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('scripts/dispatch.mjs', kit)), role, 'ticket.md',
    '--caller', 'navigator', '--harness', 'agy', '--model', 'gemini-sample', ...where], { cwd: root, encoding: 'utf8',
    env: { ...env, TMPDIR: scratch, PATH: scratch + delimiter + env.PATH, DISPATCH_REPO_ROOT: root, DISPATCH_HERDR: herdr, HERDR_WORKSPACE_ID: 'w0' } });
  return { stderr: r.stderr, folder, ran: existsSync(ran), argv: existsSync(ran) ? readFileSync(ran, 'utf8').split('\n') : [], reachedPane: existsSync(calls) && readFileSync(calls, 'utf8').includes('tab create') };
}

const committed = {
  'a hooks file': [['.agents/hooks.json', HOOKS]],
  'an MCP config': [['.agents/mcp_config.json', HOOKS]],
  'a linked config folder': [['cfg/hooks.json', HOOKS], ['.agents', 'cfg', '120000']],
  'a custom agent': [['.agents/agents/sample/agent.md', 'sample']],
  'an agents.json in another letter case': [['.agents/Agents.json', '{}']],
};
for (const [role, route, headless] of [
  ['swordsman', 'existing'], ['swordsman', 'clone'], ['swordsman', 'existing', true], ['swordsman', 'clone', true],
  ['sniper', 'existing'], ['shipwright', 'worktree'], ['archaeologist', 'clone'],
]) {
  for (const [what, entries] of Object.entries(committed)) {
    it(`refuses a ${headless ? 'headless ' : ''}${role} on a ${route} checkout with ${what}`, () => {
      const { stderr, reachedPane, ran, folder } = start(entries, { route, role, headless });
      assert.match(stderr, REFUSED);
      assert.deepEqual([reachedPane, ran], [false, false]);
      if (route !== 'existing') assert.ok(existsSync(folder) && stderr.includes('left behind'), stderr);
    });
  }
  it(`starts a ${headless ? 'headless ' : ''}${role} on a ${route} checkout with only skills`, () => {
    const { stderr, reachedPane, ran } = start([['.agents/skills/sample/SKILL.md', 'sample']], { route, role, headless });
    assert.doesNotMatch(stderr, REFUSED);
    assert.equal(headless ? ran : reachedPane, true, stderr);
  });
}

// The shipped agy module returns no arguments, so a copy of the kit holds one whose second check does.
it('starts a headless run with the arguments the second check returns', () => {
  const copy = makeTempRoot('agy-kit-');
  cpSync(KIT, copy, { recursive: true });
  writeFileSync(join(copy, 'adapters/agy/user-rules.mjs'), `
export const readsNewCheckout = () => true;
export const probe = (set, { args, project }) => project && \`process.stdout.write(JSON.stringify(\${JSON.stringify({ file: 'sample', rules: [],
  args: [...args, '--from-second-check'] })}))\`;
`);
  const { stderr, argv } = start([], { route: 'clone', role: 'swordsman', headless: true, kit: pathToFileURL(copy + '/') });
  assert.ok(argv.includes('--from-second-check') && argv.includes('gemini-sample'), `${argv.join(' ')}\n${stderr}`);
});
