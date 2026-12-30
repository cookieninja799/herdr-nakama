import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../kit/scripts/own-panes.mjs', import.meta.url));
const at = (name, cwd, foreground) => ({ pane_id: `p-${name}`, name, agent_status: 'idle', cwd, foreground_cwd: foreground, title: `title of ${name}` });

/** A repo with a worktree, clones and another repo beside it, and a fake `herdr` that answers from two files. */
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'own-panes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // A commit hook sets GIT_DIR and its like, which would point every git call below at the real repo.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  env.GIT_CEILING_DIRECTORIES = root;
  const git = (cwd, ...args) => {
    const run = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  };
  const folder = name => {
    mkdirSync(join(root, name), { recursive: true });
    return join(root, name);
  };
  const main = folder('main');
  git(main, 'init', '-q');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'first');
  const bin = folder('bin');
  const out = join(root, 'out');
  const code = join(root, 'code');
  writeFileSync(join(bin, 'herdr'), `#!/bin/sh\n[ "$*" = "agent list" ] || exit 9\ncat '${out}'\ncat '${out}' >&2\nexit "$(cat '${code}')"\n`);
  chmodSync(join(bin, 'herdr'), 0o755);
  env.PATH = `${bin}:${env.PATH}`;
  const answer = (text, status = 0) => {
    writeFileSync(out, text);
    writeFileSync(code, String(status));
  };
  const agents = list => answer(JSON.stringify({ result: { agents: list } }));
  const run = (cwd, more = {}) => spawnSync(process.execPath, [script], { cwd, env: { ...env, ...more }, encoding: 'utf8' });
  return { root, main, git, folder, answer, agents, run };
}

const lines = (...names) => names.map(name => `p-${name} ${name} idle\n`).join('');

it('prints pane id, name and status of this repo\'s panes and no other\'s', t => {
  const { root, main, git, folder, agents, run } = setup(t);
  git(main, 'worktree', 'add', '-q', join(root, 'worktree'));
  for (const clone of ['clone', 'unrecorded', 'far', 'reused']) git(root, 'clone', '-q', main, clone);
  git(folder('other'), 'init', '-q');
  // A recorded clone folder that lost its repo and now lies inside another one must not let that one in.
  folder('other/emptied');
  symlinkSync(main, join(root, 'link'));
  const record = (name, machine = null) => {
    if (name === 'clone' || name === 'far') writeFileSync(join(root, name, '.git', 'dispatch-clone'), `id-${name}`);
    return { id: `id-${name}`, folder: join(root, name), machine };
  };
  writeFileSync(join(main, '.git', 'dispatch-clones.json'), JSON.stringify([
    record('gone'), record('clone'), record('far', 'elsewhere'), record('other/emptied'), record('reused'), null,
  ]));
  agents([
    at('main', main),
    at('subfolder', folder('main/sub')),
    at('linked', join(root, 'link')),
    at('worktree', join(root, 'worktree')),
    at('clone', join(root, 'clone')),
    at('moved-in', join(root, 'other'), main),
    at('other', join(root, 'other')),
    at('beside', join(root, 'other', 'emptied')),
    at('moved-out', main, join(root, 'other')),
    at('unrecorded', join(root, 'unrecorded')),
    at('reused', join(root, 'reused')),
    at('far', join(root, 'far')),
    at('no-repo', folder('plain')),
    at('relative', '.'),
    at('no-folder'),
  ]);
  for (const from of [main, join(root, 'worktree'), join(main, 'sub')]) {
    const result = run(from);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, lines('main', 'subfolder', 'linked', 'worktree', 'clone', 'moved-in'), from);
    assert.equal(result.stderr, '');
  }
  // A caller's GIT_DIR does not say which repo this is.
  assert.equal(run(main, { GIT_DIR: join(root, 'other', '.git') }).stdout,
    lines('main', 'subfolder', 'linked', 'worktree', 'clone', 'moved-in'));
});

it('a field that is missing prints as a dash, and a line break in one stays on its line', t => {
  const { main, agents, run } = setup(t);
  agents([{ pane_id: 'p-1', agent_status: 'idle\nsecond', cwd: main }]);
  assert.equal(run(main).stdout, 'p-1 - idle second\n');
});

it('a Herdr failure or an answer it cannot read prints nothing Herdr said', t => {
  const { main, answer, run } = setup(t);
  const marker = 'MARKER-of-elsewhere';
  for (const [text, status] of [
    [`${marker} failed`, 1],
    [JSON.stringify({ result: { agents: [at(marker, main)] } }), 3],
    [`{"result": ${marker}`, 0],
    [JSON.stringify({ error: { message: marker } }), 0],
    [JSON.stringify({ result: { agents: [at('main', main), null, marker] } }), 0],
  ]) {
    answer(text, status);
    const result = run(main);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(marker), text);
    if (text.includes('null')) continue;
    assert.equal(result.status, 1, text);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^own-panes: could not read Herdr's agent list/);
  }
});

it('outside a repo it prints no pane and exits non-zero', t => {
  const { main, folder, agents, run } = setup(t);
  agents([at('main', main)]);
  const result = run(folder('plain'));
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^own-panes: cannot tell which repo/);
});
