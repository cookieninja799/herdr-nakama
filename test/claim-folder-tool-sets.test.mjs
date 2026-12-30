// The claim folder in the read-only and review tool sets (crew-visibility 05). Numbers are the failure list's.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { buildStartCommand, claimWarning, fillStartValues, launchProblems } from '../kit/scripts/dispatch-core.mjs';
import { parseClaims } from '../kit/scripts/claims.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DISPATCH = join(KIT, 'scripts/dispatch.mjs');
const load = (h) => JSON.parse(fs.readFileSync(join(KIT, 'adapters', h, 'adapter.json'), 'utf8'));
const HARNESSES = ['claude-code', 'codex', 'grok-build', 'agy', 'pi'];
const ROLES = { swordsman: 'review', archaeologist: 'read-only' };
const NAMES = ['claude-code', 'codex'];
const BIN = { 'claude-code': 'claude', codex: 'codex', 'grok-build': 'grok', agy: 'agy', pi: 'pi' };
const shipped = JSON.parse(fs.readFileSync(join(KIT, 'docs/agents/staffing.json'), 'utf8'));
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|HERDR|NAKAMA)_/.test(k)));
const git = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8', env: cleanEnv }).trim();
const rowOf = (harness, more = {}) => ({ harness, model: 'm-1', provider: load(harness).providers[0], rung: 'trial', backend: 'bk', when: 'x', ...more });

function fixture(harness, { folder = 'repo', ssh, headless } = {}) {
  const base = makeTempRoot('nakama-access-');
  const root = join(base, folder);
  fs.mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  // Whatever this machine's Git calls a first branch, the kit clones `main`.
  git(root, '-c', 'init.defaultBranch=master', 'init', '-q', '-b', 'main');
  fs.writeFileSync(join(root, 'docs/plans/feat/issues/27-thing.md'), '# 27\n');
  fs.mkdirSync(join(root, 'docs/agents/adapters', harness), { recursive: true });
  fs.cpSync(join(KIT, 'adapters', harness), join(root, 'docs/agents/adapters', harness), { recursive: true });
  if (harness === 'claude-code') {
    const settings = 'adapters/claude-code/statusline-settings.json';
    fs.cpSync(join(KIT, settings), join(root, 'scripts', settings));
  }
  const roles = Object.fromEntries(Object.keys(shipped.roles).map((r) => [r, [rowOf(harness, r === 'swordsman' ? { model: 'm-2', reviews: [load(harness).providers[0]], ...(headless ? { headless } : {}) } : {})]]));
  fs.writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify({ roles, calls: shipped.calls }));
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'base');
  const tree = join(base, `${folder}-tree`);
  git(root, 'worktree', 'add', '-qb', 'ticket', tree);
  const bin = join(base, 'bin');
  fs.mkdirSync(bin);
  const log = join(base, 'herdr.log');
  const stub = (name, text) => fs.writeFileSync(join(bin, name), text, { mode: 0o755 });
  stub('herdr', `#!/usr/bin/env node
const a = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
if (a[0] === '--machine') a.splice(0, 2);
if (a[0] === 'machine') process.stdout.write(${JSON.stringify(fs.readFileSync(join(REPO_ROOT, 'test/fixtures/machine-list-profile.tsv'), 'utf8'))});
else if (a[0] === 'pane' && a[1] === 'list') console.log('{"result":{"panes":[]}}');
else if (a[0] === 'tab') console.log('{"result":{"tab":{"tab_id":"w1:t7"},"root_pane":{"pane_id":"w1:p7"}}}');
else if (a[0] === 'agent' && a[1] === 'get') console.log('{"result":{"agent":{"agent_status":"working"}}}');
else console.log('{}');
`);
  stub(BIN[harness], harness === 'agy' ? '#!/bin/sh\necho \'{"response":"ok","status":"SUCCESS"}\'\n' : '#!/bin/sh\n');
  // The other machine: ssh runs what it is given in this same file system.
  if (ssh) stub('ssh', '#!/bin/sh\nfor last; do :; done\nSHELL=/bin/sh exec /bin/sh -c "$last"\n');
  const env = { ...cleanEnv, HOME: base, CODEX_HOME: base, GROK_HOME: join(base, 'grok'), GROK_SANDBOX: '', TMPDIR: base,
    DISPATCH_TRUST_WAIT_MS: '1', DISPATCH_AGENT_WAIT_MS: '1', PATH: `${bin}:${process.env.PATH}`, DISPATCH_REPO_ROOT: root, DISPATCH_HERDR: join(bin, 'herdr') };
  const run = (...argv) => spawnSync('node', [DISPATCH, ...argv], { encoding: 'utf8', cwd: root, env });
  const herdr = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const words = () => [...herdr().findLast((a) => a.includes('run')).at(-1).matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1].replaceAll("'\\''", "'"));
  const claims = () => {
    const dir = join(root, '.git/claims');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).flatMap((f) => parseClaims(fs.readFileSync(join(dir, f), 'utf8'))) : [];
  };
  return { base, root, tree, env, run, herdr, words, claims, folder: join(root, '.git/claims') };
}
const start = (f, role, ...more) => f.run(role, '27', '--workspace', 'w1', '--cwd', f.tree, ...more);
const filesystem = (words) => words.find((w) => w.startsWith('permissions.'))?.match(/filesystem=\{(.*)\}\}$/)[1];

describe('the start line names the claim folder and nothing else new', () => {
  // 5: started in a linked worktree, whose own Git directory is not where claims live.
  for (const [role, set] of Object.entries(ROLES)) {
    it(`Codex ${set}: the claim folder${set === 'review' ? ' and the temp folder' : ''} only (1, 2, 5, 7, 10)`, () => {
      const f = fixture('codex');
      const r = start(f, role);
      assert.equal(r.status, 0, r.stderr);
      const words = f.words();
      const temp = f.herdr().find((a) => a.includes('create')).find((w) => w.startsWith('TMPDIR='))?.slice(7);
      const open = set === 'review' ? [f.folder, temp] : [f.folder];
      assert.equal(filesystem(words), open.map((p) => `${JSON.stringify(p)}="write"`).join(','));
      const name = words.find((w) => w.startsWith('default_permissions=')).match(new RegExp(`^default_permissions="(nakama-${set}-[a-f0-9]{32})"$`))[1];
      assert.ok(words.some((w) => w.startsWith(`permissions.${name}={extends=":read-only",`)));
      assert.ok(!words.includes('-s') && !words.includes('--sandbox'), 'a sandbox mode would drop the profile');
      assert.ok(fs.statSync(f.folder).isDirectory(), 'made before the start');
      assert.equal(temp === undefined, set !== 'review');
      assert.doesNotMatch(r.stderr, /claim/);
      assert.deepEqual(f.claims(), [], 'the agent writes its own');
    });

    it(`Claude Code ${set}: one added directory, and every tool it removed stays removed (12)`, () => {
      const f = fixture('claude-code');
      const r = start(f, role);
      assert.equal(r.status, 0, r.stderr);
      const words = f.words();
      assert.deepEqual(words.flatMap((w, i) => (w === '--add-dir' ? [words[i + 1]] : [])), [f.folder]);
      const at = words.indexOf('--add-dir');
      assert.ok(words[at + 2].startsWith('--'), 'the flag takes a list, so another flag must end it');
      const sets = load('claude-code').toolSets;
      assert.deepEqual(sets[set].filter((w) => !['--add-dir', '{claimFolder}'].includes(w)), sets[set].slice(2));
      for (const tool of ['Edit', 'Write', 'NotebookEdit']) assert.ok(words.includes(tool));
      assert.ok(!words.some((w) => /allowedTools/i.test(w) && !/disallowedTools/.test(w)), 'no tool grant');
      assert.doesNotMatch(r.stderr, /claim/);
    });
  }

  it('no build or coordinate set names it, and no shell grant names the claim script', () => {
    for (const h of HARNESSES) {
      const { toolSets } = load(h);
      for (const set of ['build', 'coordinate']) assert.ok(!JSON.stringify(toolSets[set]).includes('{claimFolder}'), `${h} ${set}`);
      for (const set of ['read-only', 'review', 'review-headless']) assert.ok(!JSON.stringify(toolSets[set] ?? []).includes('crew-status'), `${h} ${set}`);
    }
  });

  it('a path with spaces and quotes stays one path (9)', () => {
    const odd = '/a b/"q"/claims';
    assert.deepEqual(fillStartValues(['--add-dir', '{claimFolder}', 'x={{claimFolder}="write"}'], { claimFolder: odd }),
      ['--add-dir', odd, `x={${JSON.stringify(odd)}="write"}`]);
    const f = fixture('codex', { folder: 're po "q"' });
    const r = start(f, 'archaeologist');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(filesystem(f.words()), `${JSON.stringify(f.folder)}="write"`);
  });

  for (const folder of ['{adapterDir}', '{tempFolder}', '{claimFolder}', '{permissionProfile}']) {
    it(`a repo folder named ${folder} is a name, not a placeholder`, () => {
      const f = fixture('codex', { folder });
      const r = start(f, 'swordsman');
      assert.equal(r.status, 0, r.stderr);
      const temp = f.herdr().find((a) => a.includes('create')).find((w) => w.startsWith('TMPDIR=')).slice(7);
      assert.equal(filesystem(f.words()), [f.folder, temp].map((p) => `${JSON.stringify(p)}="write"`).join(','));
      const c = fixture('claude-code', { folder });
      assert.equal(start(c, 'swordsman').status, 0);
      const words = c.words();
      assert.equal(words[words.indexOf('--add-dir') + 1], c.folder);
    });
  }

  it('a dry run shows the shape and makes no folder', () => {
    const f = fixture('codex');
    const r = start(f, 'archaeologist', '--dry-run');
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).command, /nakama-read-only-<random>=\{extends=":read-only",filesystem=\{"<claim folder>"="write"\}\}/);
    assert.equal(fs.existsSync(f.folder), false);
  });

  it('on another machine the folder is the one in that checkout (6)', () => {
    const f = fixture('codex', { ssh: true });
    const far = join(f.base, 'far');
    git(f.base, 'clone', '-q', f.root, far);
    const r = f.run('archaeologist', '27', '--workspace', 'w1', '--cwd', far, '--machine', 'box-a');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(filesystem(f.words()), `${JSON.stringify(join(far, '.git/claims'))}="write"`);
  });
});

describe('a --cwd that is a link names the repo it leads to (19)', () => {
  // Git answers `../../.git` there, which is right from the real folder only.
  for (const [what, home] of [
    ['a linked worktree', (f) => f.tree],
    ['another repo', (f) => { const other = join(f.base, 'other'); fs.mkdirSync(other); git(other, 'init', '-q'); return other; }],
  ]) {
    it(`a link standing in ${what}`, () => {
      const f = fixture('codex');
      const deep = join(f.root, 'sub/deep');
      fs.mkdirSync(deep, { recursive: true });
      const at = home(f);
      fs.mkdirSync(join(at, 'x'));
      fs.symlinkSync(deep, join(at, 'x/link'));
      const r = f.run('archaeologist', '27', '--workspace', 'w1', '--cwd', join(at, 'x/link'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(filesystem(f.words()), `${JSON.stringify(f.folder)}="write"`);
      assert.equal(fs.existsSync(join(f.base, 'other/.git/claims')), false, 'nothing made in the other repo');
    });
  }
});

describe('the start is refused when the folder could open more', () => {
  for (const [what, plant] of [
    ['a file with a second name', (f) => { fs.writeFileSync(join(f.base, 'victim'), ''); fs.linkSync(join(f.base, 'victim'), join(f.folder, 'other.jsonl')); }],
    ['a link', (f) => fs.symlinkSync(join(f.base, 'victim'), join(f.folder, 'other.jsonl'))],
    ['a subfolder', (f) => fs.mkdirSync(join(f.folder, 'other.jsonl'))],
  ]) {
    it(`an entry that is ${what}, named in the refusal (20)`, () => {
      const f = fixture('codex');
      fs.mkdirSync(f.folder);
      fs.writeFileSync(join(f.folder, 'fine.jsonl'), '');
      plant(f);
      const r = start(f, 'archaeologist');
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /cannot open the claim folder on this machine: .*other\.jsonl is not a plain file with one name.*Nothing was started/);
      assert.ok(!f.herdr().some((a) => a.includes('run') || a.includes('create')));
    });
  }

  it('ordinary claims of other agents do not refuse it', () => {
    const f = fixture('codex');
    fs.mkdirSync(f.folder);
    fs.writeFileSync(join(f.folder, 'other.jsonl'), '{}\n');
    const r = start(f, 'archaeologist');
    assert.equal(r.status, 0, r.stderr);
  });

  it('a claim folder that is a link, or a file (4)', () => {
    for (const make of [(f) => fs.symlinkSync(dirname(f.folder), f.folder), (f) => fs.writeFileSync(f.folder, '')]) {
      const f = fixture('codex');
      make(f);
      const r = start(f, 'archaeologist');
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /cannot open the claim folder on this machine: .*Nothing was started/);
      assert.ok(!f.herdr().some((a) => a.includes('run') || a.includes('create')));
    }
  });

  it('a user sandbox_mode, which can replace the profile, for both sets (8)', () => {
    for (const role of Object.keys(ROLES)) {
      const f = fixture('codex');
      fs.writeFileSync(join(f.base, 'config.toml'), 'sandbox_mode = "danger-full-access"\n');
      const r = start(f, role);
      assert.notEqual(r.status, 0, role);
      assert.match(r.stderr, /sets sandbox_mode/);
      assert.ok(!f.herdr().some((a) => a.includes('run')));
      const check = f.run('--check', role);
      assert.match(check.stdout + check.stderr, /sets sandbox_mode/, 'the check says so too');
    }
  });
});

describe('an adapter that cannot name the folder starts as before (11)', () => {
  for (const h of HARNESSES.filter((x) => !NAMES.includes(x))) {
    for (const [role, set] of Object.entries(ROLES)) {
      it(`${h} ${set}: the same line, a warning naming the adapter, and a claim from dispatch`, () => {
        const f = fixture(h);
        const adapter = load(h);
        assert.deepEqual(launchProblems(adapter, rowOf(h), role), []);
        const clone = h === 'pi' ? ['--clone', '--branch', 'ticket'] : [];
        const cwd = h === 'pi' ? join(f.base, 'clone') : f.tree;
        const r = f.run(role, '27', '--workspace', 'w1', '--cwd', cwd, ...(role === 'swordsman' ? clone : clone.slice(0, 1)));
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stderr, new RegExp(`dispatch: warning: adapter ${h} cannot name the claim folder`));
        assert.ok(!f.words().join(' ').includes(f.folder));
        const call = JSON.parse(fs.readFileSync(join(f.root, '.git/calls.jsonl'), 'utf8').trim().split('\n').at(-1));
        assert.deepEqual(f.claims().map((c) => [c.call, c.agent, c.state]), [[call.id, call.agent, 'working']]);
      });
    }
  }

  it('a headless review gets its claim too', () => {
    const f = fixture('agy', { headless: true });
    const r = f.run('swordsman', '27', '--cwd', f.tree);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /adapter agy cannot name the claim folder/);
    const call = JSON.parse(fs.readFileSync(join(f.root, '.git/calls.jsonl'), 'utf8').trim().split('\n').at(-1));
    assert.deepEqual(f.claims().map((c) => [c.call, c.state]), [[call.id, 'working']]);
  });

  it('a claim that cannot be written stops the start before anything runs', () => {
    const f = fixture('grok-build');
    fs.writeFileSync(f.folder, '');
    const r = start(f, 'swordsman');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /cannot open the claim folder on this machine: .*Nothing was started/);
    assert.ok(!f.herdr().some((a) => a[0] === 'pane' && a[1] === 'run'));
  });

  for (const [what, plant] of [
    ['the folder is a link', (f, out) => fs.symlinkSync(out, f.folder)],
    ['the claim file is a link', (f, out, file) => { fs.mkdirSync(f.folder); fs.symlinkSync(join(out, 'victim'), join(f.folder, file)); }],
    ['the claim file is a link to nothing', (f, out, file) => { fs.mkdirSync(f.folder); fs.symlinkSync(join(out, 'new'), join(f.folder, file)); }],
    ['the claim file is a second name of another file', (f, out, file) => { fs.mkdirSync(f.folder); fs.linkSync(join(out, 'victim'), join(f.folder, file)); }],
  ]) {
    it(`writes nothing outside the claim folder when ${what}`, () => {
      const f = fixture('grok-build');
      const agent = JSON.parse(start(f, 'swordsman', '--dry-run').stdout).agent;
      const out = join(f.base, 'outside');
      fs.mkdirSync(out);
      fs.writeFileSync(join(out, 'victim'), 'mine\n');
      plant(f, out, `${agent}.jsonl`);
      const r = start(f, 'swordsman');
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /cannot open the claim folder on this machine: .*Nothing was started/);
      assert.deepEqual(fs.readdirSync(out), ['victim']);
      assert.equal(fs.readFileSync(join(out, 'victim'), 'utf8'), 'mine\n');
      assert.ok(!f.herdr().some((a) => a[0] === 'pane' && a[1] === 'run'));
    });
  }

  it("another agent's linked claim file does not stop it, since dispatch writes only its own (21)", () => {
    const f = fixture('grok-build');
    fs.mkdirSync(f.folder);
    fs.writeFileSync(join(f.base, 'victim'), '');
    fs.linkSync(join(f.base, 'victim'), join(f.folder, 'other.jsonl'));
    const r = start(f, 'swordsman');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(f.claims().length, 1);
    assert.equal(fs.readFileSync(join(f.base, 'victim'), 'utf8'), '');
  });

  it('starts when another start makes the folder at the same moment (22)', () => {
    const f = fixture('grok-build');
    // The other start wins between the look and the mkdir, on every run.
    const race = join(f.base, 'race.mjs');
    fs.writeFileSync(race, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const dir = ${JSON.stringify(f.folder)};
const { lstatSync, mkdirSync } = fs;
let done = false;
const other = () => { if (!done) { done = true; try { mkdirSync(dir); } catch {} } };
fs.lstatSync = (p, o) => { const s = lstatSync(p, o); if (p === dir && !s) other(); return s; };
fs.mkdirSync = (p, o) => { if (p === dir) other(); return mkdirSync(p, o); };
syncBuiltinESMExports();
`);
    f.env.NODE_OPTIONS = `--import=${race}`;
    const r = start(f, 'swordsman');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(f.claims().length, 1);
  });

  it('an older Codex adapter in the launch folder still starts, with the warning and a claim', () => {
    const f = fixture('codex');
    const file = join(f.root, 'docs/agents/adapters/codex/adapter.json');
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    old.toolSets['read-only'] = ['-s', 'read-only', '-a', 'never'];
    fs.writeFileSync(file, JSON.stringify(old));
    const r = start(f, 'archaeologist');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /adapter codex cannot name the claim folder/);
    assert.ok(f.words().join(' ').includes('-s read-only -a never'));
    assert.equal(f.claims().length, 1);
  });

  it('a dry run warns and writes no claim', () => {
    const f = fixture('grok-build');
    const r = start(f, 'swordsman', '--dry-run');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /adapter grok-build cannot name/);
    assert.deepEqual(f.claims(), []);
  });

  it('says nothing for a role that may write', () => {
    for (const h of HARNESSES) for (const role of ['shipwright', 'navigator']) assert.equal(claimWarning(load(h), rowOf(h), role), null, `${h} ${role}`);
  });
});

describe('each README says how the claim is written', () => {
  for (const h of HARNESSES) {
    it(h, () => {
      const part = fs.readFileSync(join(KIT, 'adapters', h, 'README.md'), 'utf8').split('\n## Writing a claim\n')[1]?.split('\n## ')[0] ?? '';
      assert.match(part, NAMES.includes(h) ? /`\.git\/claims`/ : /cannot name one writable path.*warns.*writes one `working` claim/s);
      if (h === 'claude-code') assert.match(part, /Bash can already write/);
    });
  }
});

// The real sandbox, where it is installed and may run: no model turn. Skipped inside another sandbox.
describe('the real codex sandbox', () => {
  const works = spawnSync('codex', ['sandbox', '-P', ':read-only', '--', '/usr/bin/true'], { encoding: 'utf8', timeout: 20000 }).status === 0;
  it('writes in the claim folder, and nowhere beside it (1, 2, 3)', { skip: !works && 'codex sandbox does not run here' }, () => {
    const f = fixture('codex');
    fs.mkdirSync(join(f.root, '.git/claims-other'), { recursive: true });
    fs.mkdirSync(f.folder);
    fs.symlinkSync(join(f.root, '.git'), join(f.folder, 'out'));
    const words = fillStartValues(load('codex').toolSets['read-only'], { permissionProfile: 'nakama-read-only-x', claimFolder: f.folder });
    const profile = words.find((w) => w.startsWith('permissions.'));
    const env = { ...cleanEnv, CODEX_HOME: join(f.base, 'home'), NAKAMA_CALL_ID: 'c1', NAKAMA_AGENT: 'probe' };
    fs.mkdirSync(env.CODEX_HOME);
    const inside = (...cmd) => spawnSync('codex', ['sandbox', '-P', 'nakama-read-only-x', '-c', profile, '-C', f.tree, '--', ...cmd], { cwd: f.tree, encoding: 'utf8', env, timeout: 20000 });
    const claim = inside(process.execPath, join(KIT, 'scripts/crew-status.mjs'), 'working', 'hello');
    assert.equal(claim.status, 0, claim.stderr);
    assert.deepEqual(f.claims().map((c) => [c.call, c.text]), [['c1', 'hello']]);
    const slashTmp = `/tmp/nakama-claims-probe-${process.pid}`;
    for (const p of [join(f.root, '.git/beside'), join(f.root, '.git/claims-other/a'), join(f.folder, 'out/linked'), join(f.root, 'file'), join(f.tree, 'file'), slashTmp]) {
      assert.notEqual(inside('/usr/bin/touch', p).status, 0, p);
      assert.equal(fs.existsSync(p), false, p);
    }
  });
});
