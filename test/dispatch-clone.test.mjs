// multi-lane 09: `dispatch --clone` starts a nakama in a fresh clone; `fetch-back` brings a candidate's branch home.
// Local clone and fetch-back run for real on scratch repos under the temp dir. Mapped clones use local stand-ins
// for ssh and scp. The stand-in Herdr command's `machine list` shape is the one a real
// Herdr 0.9.5 printed (tab-separated, id, label, target, session, enabled), with a placeholder target.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, chmodSync, existsSync, realpathSync, rmSync, readdirSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  parseDispatchArgs, cloneRetry, validateDispatchArgs, USAGE, parseMachineList, machineTarget, buildLocalClone, buildRemoteClone,
  cloneInputProblems, cloneMadeThisRun, remoteClonePaths, fetchBackSource,
} from '../kit/scripts/dispatch-core.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { buildersOf, parseLog } from '../kit/scripts/call-log.mjs';
import { makeTempRoot } from './helpers/temp.mjs';

const DISPATCH = join(REPO_ROOT, 'kit', 'scripts', 'dispatch.mjs');
const FETCH_BACK = join(REPO_ROOT, 'kit', 'scripts', 'fetch-back.mjs');
const PROFILE = readFileSync(join(REPO_ROOT, 'test', 'fixtures', 'machine-list-profile.tsv'), 'utf8');
const TICKET = 'docs/plans/feat/issues/27-thing.md';
const ABS = '/work/clone';

const stub = { harness: 'stub-harness', name: 'Stub', subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: '.stub/skills', guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: ['stubco'] };
const ROLE_NAMES = ['navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman', 'musician', 'doctor', 'archaeologist', 'cook'];
const localRow = { harness: 'stub-harness', model: 'stub-1', provider: 'stubco', rung: 'trial', when: 'x' };
const remoteRow = { harness: 'stub-harness', model: 'stub-r', provider: 'stubco', rung: 'trial', when: 'x', lane: 'far-lane' };
const reviewer = { harness: 'stub-harness', model: 'other-1', provider: 'otherco', rung: 'trial', reviews: ['stubco'], when: 'x' };
const staffing = { roles: { ...Object.fromEntries(ROLE_NAMES.map((r) => [r, [localRow]])), shipwright: [localRow, remoteRow], swordsman: [reviewer] }, calls: {} };

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('HERDR_') && !k.startsWith('NAKAMA_')));
function git(dir, ...a) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
}

// A scratch repo whose base branch is `trunk` (not the default name), with one commit on trunk and one more
// on a side branch, so a clone at the base is told apart from a clone at wherever HEAD is.
function fixture({ parent, init = [], profile = PROFILE } = {}) {
  const root = parent ? realpathSync(mkdtempSync(join(parent, 'nakama-clone-'))) : makeTempRoot('nakama-clone-');
  git(root, 'init', '-q', ...init);
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  mkdirSync(join(root, 'docs/agents/adapters/stub-harness'), { recursive: true });
  mkdirSync(join(root, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(root, 'docs/agents/staffing.json'), JSON.stringify(staffing));
  writeFileSync(join(root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify(stub));
  writeFileSync(join(root, TICKET), '# 27\n');
  writeFileSync(join(root, '.nakama.conf'), 'main_branch=trunk\n');
  writeFileSync(join(root, 'base.txt'), 'base\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(root, 'side.txt'), 'side\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'side');
  writeFileSync(join(git(root, 'rev-parse', '--absolute-git-dir'), 'machine-overlay.json'), JSON.stringify({ lanes: { 'far-lane': { machine: 'box-a' } } }));
  const stem = `${root}-herdr`;
  const log = `${stem}.log`;
  const bin = `${stem}.mjs`;
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n');
let a = argv;
if (a[0] === '--machine') a = a.slice(2);
const step = a.slice(0, 2).join(' ');
if (step === 'machine list') process.stdout.write(${JSON.stringify(profile)});
else if (step === 'pane list') console.log(JSON.stringify({ result: { panes: [] } }));
else if (step === 'agent rename') { writeFileSync(${JSON.stringify(log)} + '.agent', a[3]); console.log('{}'); }
else if (step === 'agent list') console.log(JSON.stringify({ result: { agents: existsSync(${JSON.stringify(log)} + '.agent') ? [{ name: readFileSync(${JSON.stringify(log)} + '.agent', 'utf8'), pane_id: 'w1:p7', tab_id: 'w1:t7' }] : [] } }));
else if (step === 'tab create') console.log(JSON.stringify({ result: { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } }));
else if (step === 'agent get') console.log(JSON.stringify({ result: { agent: { agent_status: 'working' } } }));
else console.log('{}');
`);
  chmodSync(bin, 0o755);
  return { root, base, bin, log, cleanup: () => { for (const p of [root, `${root}-clones`, bin, log, `${log}.agent`]) rmSync(p, { recursive: true, force: true }); } };
}

const runEnv = (f, env = {}) => ({ ...cleanEnv(), ...env, HOME: f.root, PATH: f.path ?? process.env.PATH, DISPATCH_REPO_ROOT: f.root, DISPATCH_HERDR: f.bin, DISPATCH_AGENT_WAIT_MS: '2000' });
function run(f, argv, env = {}) {
  return spawnSync('node', [DISPATCH, ...argv], { encoding: 'utf8', cwd: f.root, env: runEnv(f, env) });
}
const herdrCalls = (f) => (existsSync(f.log) ? readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

describe('--clone argument', () => {
  it('keeps the caller, limits and start options in the review retry', () => {
    const args = parseDispatchArgs(['swordsman', '27', '--caller', 'helmsman', '--depth', '1',
      '--name', 'x1', '--brief', "crew's notes", '--turns', '5', '--floor', '2', '--attempt', '3',
      '--machine', 'box-a', '--model', 'stub-1', '--workspace=w1', '--cwd=/old', '--dry-run']);
    const retry = cloneRetry('scripts/dispatch.mjs', args, true);
    assert.match(retry, /--caller helmsman --depth 1 --turns 5 --floor 2 --attempt 3/);
    assert.ok(retry.includes(`--name x1 --brief 'crew'\\''s notes'`));
    assert.match(retry, /--model stub-1/);
    assert.match(retry, /--machine box-a --workspace w1/);
    assert.match(retry, /--dry-run --clone --branch <branch> --cwd <fresh-absolute-folder>$/);
    assert.ok(!retry.includes('/old'));
  });

  it('is a boolean flag, off by default, and the usage names it', () => {
    assert.equal(parseDispatchArgs(['shipwright', '27']).clone, false);
    const a = parseDispatchArgs(['shipwright', '27', '--clone']);
    assert.equal(a.clone, true);
    assert.deepEqual(a.unknown, []);
    assert.deepEqual(validateDispatchArgs(a), []);
    assert.match(USAGE, /--clone/);
  });
});

describe('a local --clone', () => {
  it('makes a clone with no remote at the base branch and starts the pane there', () => {
    const f = fixture();
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const folder = join(`${f.root}-clones`, 'ticket-27');
      assert.ok(existsSync(join(folder, '.git')), 'clone exists');
      assert.equal(git(folder, 'remote'), '', 'no remote');
      assert.equal(git(folder, 'rev-parse', 'HEAD'), f.base, 'at the base, not at the side branch tip');
      assert.equal(git(folder, 'rev-parse', '--abbrev-ref', 'HEAD'), 'trunk');
      assert.ok(!existsSync(join(folder, 'side.txt')));
      const created = herdrCalls(f).find((c) => c.slice(0, 2).join(' ') === 'tab create');
      assert.equal(created[created.indexOf('--cwd') + 1], folder, 'the pane starts in the clone');
    } finally { f.cleanup(); }
  });

  it('records the clone in dispatch-clones.json in the git common dir, beside briefs/', () => {
    const f = fixture();
    try {
      assert.equal(run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']).status, 0);
      const file = join(f.root, '.git', 'dispatch-clones.json');
      const rec = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(rec.length, 1);
      assert.equal(rec[0].folder, join(`${f.root}-clones`, 'ticket-27'));
      assert.equal(rec[0].machine, null);
      assert.equal(rec[0].base, 'trunk');
      assert.equal(rec[0].ticket, TICKET);
      const calls = readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(rec[0].id, calls[0].id, 'the record carries the call id');
      assert.ok(existsSync(join(f.root, '.git', 'briefs')));
    } finally { f.cleanup(); }
  });

  // v1 ticket 426: own-panes lists a clone's pane only while the folder holds this mark.
  it('guard: the clone\'s mark holds its record\'s id, which own-panes reads', () => {
    const f = fixture();
    try {
      assert.equal(run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']).status, 0);
      const [record] = JSON.parse(readFileSync(join(f.root, '.git', 'dispatch-clones.json'), 'utf8'));
      assert.equal(readFileSync(join(record.folder, '.git', 'dispatch-clone'), 'utf8'), record.id);
    } finally { f.cleanup(); }
  });

  it('--cwd names the folder to clone into; an existing non-empty folder is refused and nothing starts', () => {
    const f = fixture();
    try {
      const dest = `${f.root}-dest`;
      assert.equal(run(f, ['shipwright', '27', '--workspace', 'w1', '--clone', '--cwd', dest]).status, 0);
      assert.ok(existsSync(join(dest, 'base.txt')));
      const again = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone', '--cwd', dest, '--name', 'again']);
      assert.notEqual(again.status, 0);
      assert.match(again.stderr, /already exists|not empty/);
      rmSync(dest, { recursive: true, force: true });
    } finally { f.cleanup(); }
  });

  it('a dry run shows the clone commands and makes nothing', () => {
    const f = fixture();
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone', '--dry-run']);
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.cwd, join(`${f.root}-clones`, 'ticket-27'));
      assert.match(out.clone.join('\n'), /git clone/);
      assert.ok(!existsSync(`${f.root}-clones`));
      assert.ok(!existsSync(join(f.root, '.git', 'dispatch-clones.json')));
    } finally { f.cleanup(); }
  });

  it('without --clone a start is unchanged: no clone, no record, cwd is the worktree given', () => {
    const f = fixture();
    try {
      const linked = join(f.root, 'linked');
      git(f.root, 'worktree', 'add', '-q', '--detach', linked);
      const argv = ['shipwright', '27', '--workspace', 'w1', '--cwd', linked];
      const r = run(f, [...argv, '--dry-run']);
      const out = JSON.parse(r.stdout);
      assert.equal(out.cwd, linked);
      assert.ok(!('clone' in out));
      assert.equal(run(f, argv).status, 0);
      assert.ok(!existsSync(join(f.root, '.git', 'dispatch-clones.json')));
      assert.ok(!existsSync(`${f.root}-clones`));
    } finally { f.cleanup(); }
  });

  it('puts every default clone in one folder beside the main checkout, also when called from a linked worktree', () => {
    const f = fixture();
    const linked = `${f.root}-linked`;
    try {
      git(f.root, 'worktree', 'add', '-q', '-b', 'linked', linked, 'side');
      assert.equal(run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']).status, 0);
      const r = spawnSync('node', [DISPATCH, 'shipwright', '27', '--workspace', 'w1', '--clone', '--name', 'second'],
        { encoding: 'utf8', cwd: linked, env: { ...cleanEnv(), HOME: f.root, DISPATCH_REPO_ROOT: linked, DISPATCH_HERDR: f.bin, DISPATCH_AGENT_WAIT_MS: '2000' } });
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.deepEqual(readdirSync(`${f.root}-clones`).sort(), ['second', 'ticket-27']);
      assert.ok(!existsSync(`${linked}-clones`));
      assert.ok(!existsSync(join(f.root, '.git', 'clones')));
    } finally { f.cleanup(); rmSync(linked, { recursive: true, force: true }); }
  });

  // Everything these tests make sits in one scratch parent, so a clone put in the wrong place is removed too.
  const inScratch = (init, body) => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-beside-')));
    let f;
    try {
      f = fixture({ parent, init: init(parent) });
      body(f, parent);
    } finally {
      chmodSync(parent, 0o755);
      f?.cleanup();
      rmSync(parent, { recursive: true, force: true });
    }
  };
  const cloneCall = ['shipwright', '27', '--workspace', 'w1', '--clone'];
  const planned = (f, from) => {
    const r = run({ ...f, root: from }, [...cloneCall, '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout).cwd;
  };

  for (const [how, setTree] of [['git does not know the main checkout', false], ['core.worktree names the main checkout', true]]) {
    it('with a separate git directory every worktree picks the same folder when ' + how, () => {
      inScratch((parent) => [`--separate-git-dir=${join(parent, 'store')}`], (f, parent) => {
        const linked = ['one', 'two'].map((n) => join(parent, n, 'linked'));
        linked.forEach((folder, i) => git(f.root, 'worktree', 'add', '-q', '-b', `l${i}`, folder, 'side'));
        if (setTree) git(f.root, 'config', 'core.worktree', f.root);
        const want = join(setTree ? `${f.root}-clones` : join(parent, 'store-clones'), 'ticket-27');
        for (const from of [f.root, ...linked]) assert.equal(planned(f, from), want);
      });
    });
  }

  for (const [where, inside] of [['the main checkout', 'inner'], ['the git directory', '.git/inner'], ['another repo in the main checkout', 'nested/inner']]) {
    it('refuses a default folder whose symlink leads into ' + where, () => {
      inScratch(() => [], (f) => {
        mkdirSync(join(f.root, inside), { recursive: true });
        if (inside.startsWith('nested')) git(join(f.root, 'nested'), 'init', '-q');
        symlinkSync(join(f.root, inside), `${f.root}-clones`);
        const r = run(f, cloneCall);
        assert.notEqual(r.status, 0);
        assert.match(r.stderr, /inside this repo's checkout.*--cwd/);
        assert.deepEqual(readdirSync(join(f.root, inside)), []);
        assert.ok(!herdrCalls(f).some((c) => c[0] === 'tab'));
      });
    });
  }

  it('follows a default folder that is a symlink to a place outside the checkout, by its physical path', () => {
    inScratch(() => [], (f, parent) => {
      mkdirSync(join(parent, 'disk'));
      symlinkSync(join(parent, 'disk'), `${f.root}-clones`);
      assert.equal(run(f, cloneCall).status, 0);
      const [record] = JSON.parse(readFileSync(join(f.root, '.git', 'dispatch-clones.json'), 'utf8'));
      assert.equal(record.folder, join(parent, 'disk', 'ticket-27'));
    });
  });

  for (const [what, lock] of [['the folder beside the checkout cannot be made', (f, parent) => chmodSync(parent, 0o555)],
    ['that folder exists and is read-only', (f) => mkdirSync(`${f.root}-clones`, { mode: 0o555 })]]) {
    it('records a failed call that names --cwd when ' + what, { skip: process.getuid?.() === 0 && 'root ignores folder modes' }, () => {
      inScratch(() => [], (f, parent) => {
        // The stand-in Herdr logs beside the repo, so its log must exist before the parent is locked.
        writeFileSync(f.log, '');
        lock(f, parent);
        const r = run(f, cloneCall);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /^dispatch: cannot write .*--cwd/m);
        assert.doesNotMatch(r.stderr, /^\s+at /m);
        const lines = readFileSync(join(f.root, '.git', 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.match(lines.at(-1).result, /^failed: cannot write .*--cwd/);
      });
    });
  }

  it('uses an existing empty --cwd whose parent is read-only', { skip: process.getuid?.() === 0 && 'root ignores folder modes' }, () => {
    inScratch(() => [], (f, parent) => {
      const locked = join(parent, 'locked');
      const folder = join(locked, 'build');
      mkdirSync(folder, { recursive: true });
      chmodSync(locked, 0o555);
      try {
        const r = run(f, [...cloneCall, '--cwd', folder]);
        assert.equal(r.status, 0, r.stderr + r.stdout);
        assert.ok(existsSync(join(folder, '.git', 'dispatch-clone')));
      } finally { chmodSync(locked, 0o755); }
    });
  });

  it('a base branch that does not exist fails the call and starts no pane', () => {
    const f = fixture();
    try {
      writeFileSync(join(f.root, '.nakama.conf'), 'main_branch=nope\n');
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /clone/);
      assert.ok(!herdrCalls(f).some((c) => c.slice(0, 2).join(' ') === 'tab create'));
    } finally { f.cleanup(); }
  });
});

describe('the clone record file', () => {
  const recordFile = (f) => join(f.root, '.git', 'dispatch-clones.json');
  const startClone = (f) => run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
  const nothingMade = (f) => {
    assert.ok(!existsSync(`${f.root}-clones`), 'no clone');
    assert.ok(!herdrCalls(f).some((c) => c.slice(0, 2).join(' ') === 'tab create'), 'no pane');
  };

  for (const [what, text] of [['does not parse', '[{"id":"0123456789abcdef"'], ['is empty', ''], ['is not a list', '{"id":"x"}\n']]) {
    it(`refuses the start, names the file and leaves it unchanged when it ${what}`, () => {
      const f = fixture();
      try {
        writeFileSync(recordFile(f), text);
        const r = startClone(f);
        assert.equal(r.status, 1);
        assert.ok(r.stderr.includes(recordFile(f)), r.stderr);
        assert.equal(readFileSync(recordFile(f), 'utf8'), text);
        nothingMade(f);
      } finally { f.cleanup(); }
    });
  }

  it('refuses while a live process holds its lock, names the lock and makes nothing', () => {
    const f = fixture();
    try {
      const lock = `${recordFile(f)}.lock`;
      mkdirSync(lock);
      writeFileSync(join(lock, `${process.pid}-held`), '');
      const r = startClone(f);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(lock), r.stderr);
      assert.ok(existsSync(join(lock, `${process.pid}-held`)));
      nothingMade(f);
    } finally { f.cleanup(); }
  });

  it('guard: a later clone keeps the earlier records', () => {
    const f = fixture();
    try {
      const earlier = { id: '0123456789abcdef', ticket: TICKET, folder: ABS, machine: null, base: 'trunk', time: 'x' };
      writeFileSync(recordFile(f), JSON.stringify([earlier]));
      const r = startClone(f);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const records = JSON.parse(readFileSync(recordFile(f), 'utf8'));
      assert.equal(records.length, 2);
      assert.deepEqual(records[0], earlier);
      assert.deepEqual(readdirSync(join(f.root, '.git')).filter((n) => n.startsWith('dispatch-clones.json')), ['dispatch-clones.json']);
    } finally { f.cleanup(); }
  });
});

describe('a remote --clone: commands only', () => {
  const profile = parseMachineList(PROFILE);

  it('the ssh destination is the saved profile target; a missing or disabled-shape profile has none', () => {
    assert.deepEqual(machineTarget('box-a', profile), { target: 'user@example.com' });
    assert.match(machineTarget('box-x', profile).error, /no saved Herdr machine profile/);
    assert.match(machineTarget('box-a', null).error, /no saved Herdr machine profile/);
    assert.match(machineTarget('box-a', [{ label: 'box-a', target: '-oProxyCommand=x' }]).error, /no usable ssh destination/);
    assert.match(machineTarget('box-a', [{ label: 'box-a', target: '<user@host>' }]).error, /no usable ssh destination/);
  });

  const plan = buildRemoteClone({ target: 'user@example.com', base: 'trunk', folder: ABS, bundleFile: '/tmp/b/ticket-27.bundle' });

  it('builds the bundle, copy and clone commands with absolute paths and the profile destination', () => {
    assert.deepEqual(plan.bundle, { command: 'git', args: ['bundle', 'create', '/tmp/b/ticket-27.bundle', 'trunk'] });
    assert.equal(plan.copies.length, 1);
    assert.deepEqual(plan.copies[0], { command: 'scp', args: ['-o', 'BatchMode=yes', '--', '/tmp/b/ticket-27.bundle', 'user@example.com:/work/clone.bundle'] });
    assert.equal(plan.clone.command, 'ssh');
    assert.deepEqual(plan.clone.args.slice(0, 4), ['-o', 'BatchMode=yes', '--', 'user@example.com']);
    const script = plan.clone.args[4];
    assert.match(script, /git clone --quiet --single-branch --branch 'trunk' '\/work\/clone\.bundle' '\/work\/clone'/);
    assert.match(script, /remote remove origin/);
    assert.deepEqual(remoteClonePaths(ABS), { bundle: '/work/clone.bundle' });
  });

  it('copies only the bundle, and names no key or config', () => {
    for (const c of plan.copies) {
      assert.equal(c.command, 'scp');
      const [src, dst] = c.args.slice(-2);
      assert.equal(src, '/tmp/b/ticket-27.bundle');
      assert.ok(dst.startsWith('user@example.com:/work/clone.'), `destination ${dst}`);
      assert.ok(!c.args.includes('-i') && !c.args.includes('-F') && !c.args.includes('-r'), 'no identity, config or recursive copy');
    }
    const all = JSON.stringify(plan);
    for (const bad of ['.ssh', '.env', 'id_', 'token', '.git-credentials', '.netrc']) assert.ok(!all.includes(bad), bad);
    assert.ok(!plan.copies.some((c) => c.args.some((a) => a.includes('*'))), 'no glob');
  });

  it('refuses a folder or base that could reach a shell', () => {
    assert.deepEqual(cloneInputProblems({ folder: ABS, base: 'trunk' }), []);
    assert.equal(cloneInputProblems({ folder: 'rel/dir', base: 'trunk' }).length, 1);
    assert.equal(cloneInputProblems({ folder: '/a/b; rm -rf ~', base: 'trunk' }).length, 1);
    assert.equal(cloneInputProblems({ folder: '/a/../b', base: 'trunk' }).length, 1);
    assert.equal(cloneInputProblems({ folder: ABS, base: '--upload-pack=x' }).length, 1);
    assert.equal(cloneInputProblems({ folder: ABS, base: 'v1' }).length, 0);
  });

  it('the local commands remove the remote and clone at the base', () => {
    const [clone, drop] = buildLocalClone({ repo: '/r', base: 'trunk', folder: '/f' });
    assert.deepEqual(clone, ['clone', '--quiet', '--single-branch', '--branch', 'trunk', '--', '/r', '/f']);
    assert.deepEqual(drop, ['-C', '/f', 'remote', 'remove', 'origin']);
  });

  it('dispatch --dry-run on a mapped row prints the same commands from the stand-in profile, copying nothing', () => {
    const f = fixture();
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--row', '2', '--clone', '--cwd', ABS, '--dry-run']);
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.machine, 'box-a');
      assert.equal(out.cwd, ABS);
      const text = out.clone.join('\n');
      assert.match(text, /git bundle create .* trunk/);
      assert.equal(out.clone.filter(line => line.startsWith('ssh ')).length, 1);
      assert.match(text, /scp .*user@example\.com:\/work\/clone\.[a-f0-9]{16}\.bundle/);
      assert.equal(out.clone.filter(line => line.startsWith('scp ')).length, 1);
      assert.match(text, /ssh .*user@example\.com/);
      assert.match(out.brief, /^<git-common-dir>\/briefs\/[a-f0-9]{16}\.md$/);
      assert.equal(out.copyBrief.to, out.brief);
      assert.match(out.copyBrief.from, /-<call id>-shipwright\.md$/);
      assert.ok(out.command.includes(out.brief), out.command);
      assert.ok(!existsSync(join(f.root, '.git', 'dispatch-clones.json')));
      // only read-only Herdr calls: machine list and the like
      assert.ok(herdrCalls(f).every((c) => ['machine list', 'pane list', 'tab list', 'agent list'].includes((c[0] === '--machine' ? c.slice(2) : c).slice(0, 2).join(' '))));
    } finally { f.cleanup(); }
  });

  it('a remote --clone without an absolute --cwd is refused before anything runs', () => {
    const f = fixture();
    try {
      const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--row', '2', '--clone', '--dry-run']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /--cwd/);
    } finally { f.cleanup(); }
  });
});

function mappedFixture(t, options) {
  const f = fixture(options);
  t.after(f.cleanup);
  const bin = join(f.root, '.git', 'bin');
  mkdirSync(bin);
  f.path = bin + ':' + process.env.PATH;
  const script = (name, body) => writeFileSync(join(bin, name), '#!/bin/sh\n' + body, { mode: 0o755 });
  script('ssh', 'exec sh -c "$5"');
  script('scp', 'cp "$4" "${5#*:}"');
  return f;
}

function readerBrief(f) {
  const line = herdrCalls(f).find(a => a.includes('run'))?.at(-1);
  const match = line?.match(/read your brief at (.+?) and do what it says/);
  assert.ok(match, line);
  return match[1];
}

describe('mapped clone orders', () => {
  const notes = Buffer.from('my notes\r\n');
  const order = Buffer.from('  new order\r\nkeep spaces  ');

  function replay(t) {
    const f = mappedFixture(t);
    const dest = join(f.root, '.git', 'build');
    const source = join(f.root, 'order.md');
    writeFileSync(source, order);
    writeFileSync(dest + '.brief.md', notes);
    const start = (file = source) => run(f, ['shipwright', '27', '--workspace', 'w1', '--row', '2', '--clone', '--cwd', dest, '--brief', file]);
    const starts = () => herdrCalls(f).filter(a => a.includes('run')).length;
    const intact = () => {
      assert.deepEqual(readFileSync(source), order);
      assert.deepEqual(readFileSync(dest + '.brief.md'), notes);
    };
    return { f, dest, start, starts, intact };
  }

  it('leaves an occupied folder and its neighbouring notes intact', t => {
    const { dest, start, starts, intact } = replay(t);
    mkdirSync(dest);
    writeFileSync(join(dest, 'keep'), notes);
    const r = start();
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /already exists/);
    assert.equal(starts(), 0);
    assert.deepEqual(readdirSync(dest), ['keep']);
    assert.deepEqual(readFileSync(join(dest, 'keep')), notes);
    intact();
  });

  it('delivers the exact order to the reader and preserves it across a retry', t => {
    const { f, dest, start, starts, intact } = replay(t);
    const r = start();
    assert.equal(r.status, 0, r.stderr);
    const file = readerBrief(f);
    assert.deepEqual(readFileSync(file), order);
    const next = join(f.root, 'next.md');
    writeFileSync(next, 'second order');
    const retry = start(next);
    assert.equal(retry.status, 1, retry.stderr);
    assert.match(retry.stderr, /already exists/);
    assert.equal(starts(), 1);
    assert.deepEqual(readFileSync(file), order);
    assert.equal(readFileSync(next, 'utf8'), 'second order');
    intact();
  });

  it('refuses an existing file at the call’s chosen brief path', t => {
    const { f, dest, start, starts, intact } = replay(t);
    writeFileSync(join(f.root, '.git/bin/ssh'), `#!/bin/sh
set -e
sh -c "$5"
case "$5" in
  *"git clone "*)
    cd "$HOME/.git/build/.git"
    mkdir -p briefs
    printf reserved > "briefs/$(cat dispatch-clone).md" ;;
esac
`);
    const r = start();
    const id = readFileSync(join(dest, '.git/dispatch-clone'), 'utf8');
    assert.equal(readFileSync(join(dest, '.git/briefs', id + '.md'), 'utf8'), 'reserved');
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /cannot copy brief/);
    assert.equal(starts(), 0);
    intact();
  });

  it('keeps source and sibling on a failed brief transfer and starts nothing', t => {
    const { f, start, starts, intact } = replay(t);
    stopBriefCopy(f);
    const r = start();
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /brief stopped/);
    assert.equal(starts(), 0);
    intact();
  });
});

function stopBriefCopy(f) {
  writeFileSync(join(f.root, '.git/bin/scp'), `#!/bin/sh
case "$5" in *.brief.md) head -c 2 "$4" > "\${5#*:}"; echo "brief stopped" >&2; exit 1 ;; esac
cp "$4" "\${5#*:}"
`);
  writeFileSync(join(f.root, '.git/bin/ssh'), `#!/bin/sh
case "$5" in *"/briefs/"*".md"*) cat >/dev/null; echo "brief stopped" >&2; exit 1 ;; esac
exec sh -c "$5"
`);
}

describe('pi clone limits', () => {
  function setup(t, options) {
    const f = mappedFixture(t, options);
    writeFileSync(join(f.root, '.git/bin/pi'), '#!/bin/sh\nexit 1', { mode: 0o755 });
    cpSync(join(REPO_ROOT, 'kit/adapters/pi'), join(f.root, 'docs/agents/adapters/pi'), { recursive: true });
    const pi = { ...localRow, harness: 'pi', provider: 'local', backend: 'ollama' };
    const roles = { ...staffing.roles, shipwright: [pi, remoteRow], swordsman: [{ ...pi, reviews: ['stubco', 'local'] }] };
    writeFileSync(join(f.root, 'docs/agents/staffing.json'), JSON.stringify({ roles, calls: {} }));
    return f;
  }

  for (const role of ['shipwright', 'swordsman']) {
    it(`refuses pi ${role} before writing a brief or log`, (t) => {
      const f = setup(t);
      if (role === 'swordsman') git(f.root, 'remote', 'add', 'backup', f.root);
      const r = run(f, [role, '27', '--workspace', 'w1']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /--clone/);
      assert.ok(!existsSync(join(f.root, '.git/briefs')));
      assert.ok(!existsSync(join(f.root, '.git/calls.jsonl')));
      assert.deepEqual(herdrCalls(f), []);
    });
  }

  it('enforces clone limits for any adapter that declares them', (t) => {
    const f = fixture();
    t.after(f.cleanup);
    writeFileSync(join(f.root, 'docs/agents/adapters/stub-harness/adapter.json'), JSON.stringify({ ...stub, cloneLimits: true }));
    const r = run(f, ['shipwright', '27', '--row', '1', '--workspace', 'w1', '--dry-run']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /stub-harness builds require a fresh clone/);
    assert.match(r.stderr, /--row 1 --workspace w1 --dry-run --clone/);
  });

  for (const flag of [true, false]) {
    it(`prints a pi build retry that starts as printed, workspace from ${flag ? 'the flag' : 'the pane'}`, (t) => {
      const f = setup(t);
      symlinkSync(join(REPO_ROOT, 'kit', 'scripts'), join(f.root, 'scripts'));
      const clones = `${f.root}-clones`;
      mkdirSync(join(clones, 'ticket-27'), { recursive: true });
      writeFileSync(join(clones, 'ticket-27', 'work.txt'), 'an earlier build');
      const env = flag ? {} : { HERDR_WORKSPACE_ID: 'w1' };
      const refused = run(f, ['shipwright', '27', ...(flag ? ['--workspace', 'w1'] : []), '--worktree', 't-27', '--cwd', join(f.root, '.git', 'wt')], env);
      const line = refused.stderr.match(/builds require a fresh clone\. Run (.+)/)[1];
      const r = spawnSync('sh', ['-c', line], { encoding: 'utf8', cwd: f.root, env: runEnv(f, env) });
      assert.equal(r.status, 0, `${line}\n${r.stderr}`);
      const [record] = JSON.parse(readFileSync(join(f.root, '.git', 'dispatch-clones.json'), 'utf8'));
      assert.match(record.folder, /-clones\/ticket-27-[a-f0-9]{16}$/);
      assert.equal(git(record.folder, 'remote'), '');
      assert.deepEqual(readdirSync(join(clones, 'ticket-27')), ['work.txt']);
    });
  }

  // The refusal and the pasted line both run the repo's own script, with the repo found by git as in real use.
  for (const sub of ['docs/plans', 'scripts']) {
    it(`prints a pi build retry that starts as printed in the subfolder ${sub}`, (t) => {
      const f = setup(t);
      cpSync(join(REPO_ROOT, 'kit', 'scripts'), join(f.root, 'scripts'), { recursive: true });
      const { DISPATCH_REPO_ROOT, ...env } = runEnv(f);
      const options = { encoding: 'utf8', cwd: join(f.root, sub), env };
      const refused = spawnSync('node', [join(f.root, 'scripts/dispatch.mjs'), 'shipwright', '27', '--workspace', 'w1'], options);
      const line = refused.stderr.match(/builds require a fresh clone\. Run (.+)/)?.[1];
      assert.ok(line, refused.stderr);
      const r = spawnSync('sh', ['-c', line], options);
      assert.equal(r.status, 0, `${line}\n${r.stderr}`);
      const [record] = JSON.parse(readFileSync(join(f.root, '.git', 'dispatch-clones.json'), 'utf8'));
      assert.ok(line.endsWith(`--cwd ${record.folder}`), line);
      assert.ok(herdrCalls(f).some((c) => c.slice(0, 2).join(' ') === 'tab create'), 'the pane starts');
    });
  }

  it('names no folder in a pi build retry when the clones folder leads inside this repo', (t) => {
    const f = setup(t);
    mkdirSync(join(f.root, 'inside'));
    symlinkSync(join(f.root, 'inside'), `${f.root}-clones`);
    const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--worktree', 't-27', '--cwd', ABS]);
    assert.match(r.stderr, /--workspace w1 --clone --cwd <fresh-absolute-folder>$/m);
  });

  it('keeps the folder placeholder in a mapped pi build retry, where dispatch has no default', (t) => {
    const f = setup(t);
    const r = run(f, ['shipwright', '27', '--machine', 'box-a', '--worktree', 't-27', '--cwd', ABS], { HERDR_WORKSPACE_ID: 'w1' });
    assert.match(r.stderr, /--machine box-a --clone --workspace <workspace> --cwd <fresh-absolute-folder>$/m);
  });

  it('binds the clone record to its ticket as well as its call', () => {
    const record = { id: 'build', ticket: TICKET, machine: null, folder: ABS };
    assert.equal(cloneMadeThisRun({ records: [record], ...record, ticket: '28' }), false);
  });

  // Guards: even with project permission, an existing review folder gets no trust.
  for (const mapped of [false, true]) {
    for (const folder of ['main', 'project', 'worktree', 'old clone']) {
      it(`leaves pi trust to the user in a ${mapped ? 'mapped' : 'local'} ${folder}`, (t) => {
        const f = setup(t);
        const dest = folder === 'main' ? f.root : join(f.root, folder);
        const machine = mapped ? 'box-a' : null;
        if (folder === 'project') mkdirSync(dest);
        if (folder === 'worktree') git(f.root, 'worktree', 'add', '-q', '-b', 'ticket-27', dest);
        if (folder === 'old clone') {
          git(f.root, 'clone', '-q', '.', dest);
          git(dest, 'remote', 'remove', 'origin');
          writeFileSync(join(f.root, '.git/dispatch-clones.json'), JSON.stringify([
            { id: 'earlier', ticket: TICKET, folder: dest, machine, base: 'side', time: 'then' },
          ]));
        }
        writeFileSync(join(f.root, '.git/dispatch-trust.json'), JSON.stringify({ machines: ['local', 'box-a'] }));
        const extra = mapped ? ['--machine', machine] : [];
        const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--cwd', dest, ...extra], { DISPATCH_TRUST_WAIT_MS: '1' });
        assert.equal(r.status, 0, r.stderr);
        const calls = herdrCalls(f);
        assert.doesNotMatch(calls.find(a => a.includes('run')).at(-1), /--trust-kit-clone|clone-trust\.ts|--approve/);
        assert.ok(!calls.some(a => a.includes('send-keys')));
      });
    }
  }

  function checkPiLaunch(f, dest) {
    const calls = herdrCalls(f);
    const line = calls.find(a => a.includes('run')).at(-1);
    const match = line.match(/'pi' '-e' '([^']+clone-trust\.ts)' '--trust-kit-clone' '([^']+)'/);
    assert.ok(match, line);
    assert.equal(match[2], dest, line);
    assert.equal(readFileSync(match[1], 'utf8'), readFileSync(join(REPO_ROOT, 'kit/adapters/pi/clone-trust.ts'), 'utf8'));
    assert.equal(line.match(/--trust-kit-clone/g).length, 1);
    assert.doesNotMatch(line, /--approve/);
    assert.ok(!calls.some(a => a.includes('send-keys')));
  }

  // Guard: no pane can run a lone flag if the dispatching kit is incomplete.
  it('stops before starting pi when the clone extension is missing', (t) => {
    const f = setup(t);
    rmSync(join(f.root, 'docs/agents/adapters/pi/clone-trust.ts'));
    const result = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /cannot read pi clone extension/);
    assert.ok(!herdrCalls(f).some(a => a.includes('create')));
  });

  it('starts a mapped pi builder with the extension even when the clone lacks the kit', (t) => {
    const f = setup(t);
    const dest = join(f.root, '.git', 'mapped-build');
    const result = run(f, ['shipwright', '27', '--workspace', 'w1', '--machine', 'box-a', '--clone', '--cwd', dest]);
    assert.equal(result.status, 0, result.stderr);
    checkPiLaunch(f, dest);
  });

  it('starts a pi build at the base and refuses to reuse its remote-free clone', (t) => {
    const f = setup(t);
    const dest = join(f.root, '.git', 'build');
    const args = ['shipwright', '27', '--workspace', 'w1', '--cwd', dest];
    const build = run(f, [...args, '--clone']);
    assert.equal(build.status, 0, build.stderr);
    checkPiLaunch(f, dest);
    assert.equal(git(dest, 'rev-parse', 'HEAD'), f.base);
    assert.equal(git(dest, 'remote'), '');
    const again = run(f, args);
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /--clone/);
  });

  it('starts no pane when a second remote survives removal of origin', (t) => {
    const f = setup(t);
    writeFileSync(join(f.root, '.gitconfig'), '[remote "backup"]\n  url = .\n');
    const r = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no remote/);
    assert.ok(!herdrCalls(f).some(a => a.includes('create')));
  });

  for (const mapped of [false, true]) {
    it(`refuses a review in ${mapped ? 'an inaccessible mapped folder' : 'a non-Git folder'} before writing`, (t) => {
      const f = setup(t);
      const folder = mkdtempSync(join(tmpdir(), 'nakama-nongit-'));
      t.after(() => {
        chmodSync(folder, 0o700);
        rmSync(folder, { recursive: true, force: true });
      });
      if (mapped) chmodSync(folder, 0);
      const target = mapped ? ['--machine', 'box-a'] : [];
      const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--caller', 'helmsman', '--depth', '1', '--cwd', folder, ...target]);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /verified Git folder with no remote/);
      assert.match(r.stderr, /--caller helmsman --depth 1 --clone --branch/);
      assert.ok(!existsSync(join(f.root, '.git/briefs')));
      assert.ok(!existsSync(join(f.root, '.git/calls.jsonl')));
    });
  }

  for (const dir of ['remotes', 'branches']) {
    it(`refuses a review with a legacy .git/${dir} remote`, (t) => {
      const f = setup(t);
      mkdirSync(join(f.root, '.git', dir), { recursive: true });
      writeFileSync(join(f.root, '.git', dir, 'backup'), dir === 'remotes' ? 'URL: .\n' : '.#side\n');
      const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--dry-run']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /verified Git folder with no remote/);
    });
  }

  it('refuses a mapped review when following a symlink before .. reaches a repo with a remote', (t) => {
    const f = setup(t);
    const repo = join(f.root, 'target');
    mkdirSync(join(repo, 'child'), { recursive: true });
    git(repo, 'init', '-q');
    git(repo, 'remote', 'add', 'backup', f.root);
    symlinkSync(join(repo, 'child'), join(f.root, 'link'));
    const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--machine', 'box-a', '--cwd', f.root + '/link/..']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /verified Git folder with no remote/);
    assert.ok(!existsSync(join(f.root, '.git/briefs')));
    assert.ok(!existsSync(join(f.root, '.git/calls.jsonl')));
  });

  it('refuses a legacy remote even when CDPATH contains another .git directory', (t) => {
    const f = setup(t);
    const decoy = join(f.root, 'decoy');
    mkdirSync(join(decoy, '.git'), { recursive: true });
    mkdirSync(join(f.root, '.git/remotes'), { recursive: true });
    writeFileSync(join(f.root, '.git/remotes/backup'), 'URL: .\n');
    const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--dry-run'], { CDPATH: decoy });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /verified Git folder with no remote/);
  });

  it('checks the mapped review folder before copying a brief', (t) => {
    const f = setup(t);
    git(f.root, 'remote', 'add', 'backup', f.root);
    const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--machine', 'box-a', '--cwd', f.root]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--clone --branch/);
    assert.ok(!existsSync(join(f.root, '.git/briefs')));
    assert.ok(!existsSync(join(f.root, '.git/calls.jsonl')));
  });

  for (const mapped of [false, true]) {
    it(`writes the ${mapped ? 'mapped' : 'local'} review clone brief with the reviewed branch and its merge base`, (t) => {
      const f = setup(t);
      git(f.root, 'checkout', '-q', 'trunk');
      git(f.root, 'commit', '-q', '--allow-empty', '-m', 'trunk moves on');
      const dest = join(f.root, '.git', 'review');
      const extra = mapped ? ['--machine', 'box-a'] : [];
      const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--clone', '--branch', 'side', '--cwd', dest, ...extra]);
      assert.equal(r.status, 0, r.stderr);
      checkPiLaunch(f, dest);
      const briefs = join(f.root, '.git/briefs');
      const file = mapped ? readerBrief(f) : join(briefs, readdirSync(briefs).find(n => n.endsWith('-swordsman.md')));
      const brief = readFileSync(file, 'utf8');
      assert.match(brief, /\bside\b/);
      assert.ok(brief.includes(`merge base with trunk (${f.base})`), brief);
    });
  }

  for (const outcome of ['success', 'clone failure', 'partial copy', 'brief copy failure', 'unreachable', 'disconnect', 'removal failure']) {
    it(`cleans up its own target bundle or reports the leftover after ${outcome}`, (t) => {
      const f = setup(t);
      const target = join(f.root, '.git', 'target');
      mkdirSync(target);
      const dest = join(target, 'review');
      const other = dest + '.0123456789abcdef.bundle';
      writeFileSync(dest + '.bundle', 'older start');
      writeFileSync(other, 'another call');
      if (outcome === 'clone failure') writeFileSync(dest, 'occupied');
      if (outcome === 'partial copy' || outcome === 'unreachable') {
        writeFileSync(join(f.root, '.git/bin/scp'), `#!/bin/sh
echo partial > "\${5#*:}"
echo "transfer stopped" >&2
exit 1
`);
      }
      if (outcome === 'brief copy failure') stopBriefCopy(f);
      if (outcome === 'unreachable') {
        writeFileSync(join(f.root, '.git/bin/ssh'), '#!/bin/sh\necho offline >&2\nexit 255\n');
      }
      if (['success', 'clone failure', 'disconnect', 'removal failure'].includes(outcome)) {
        writeFileSync(join(f.root, '.git/bin/ssh'), `#!/bin/sh
case "$5" in
  *"git clone "*)
    ${outcome === 'disconnect' ? 'exit 255' : ''}
    ${outcome === 'removal failure' ? 'exec sh -c "rm() { return 1; }; $5"' : ''}
    ;;
  "rm "*) echo "standalone removal refused" >&2; exit 1 ;;
esac
exec sh -c "$5"
`);
      }
      const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--clone', '--branch', 'side', '--machine', 'box-a', '--cwd', dest]);
      assert.equal(r.status, outcome === 'success' ? 0 : 1, r.stderr);
      if (outcome === 'success') assert.equal(git(dest, 'rev-parse', 'HEAD'), git(f.root, 'rev-parse', 'side'));
      else if (outcome === 'clone failure') assert.match(r.stderr, /clone step "ssh.*already exists/);
      else if (outcome === 'disconnect') assert.match(r.stderr, /after.*stops/i);
      else if (outcome === 'removal failure') assert.match(r.stderr, /could not remove/i);
      else assert.match(r.stderr, outcome === 'brief copy failure' ? /brief stopped/ : /transfer stopped/);
      assert.deepEqual(readdirSync(join(f.root, '.git/briefs')).filter(n => n.endsWith('.bundle')), []);
      assert.equal(readFileSync(other, 'utf8'), 'another call');
      assert.equal(readFileSync(dest + '.bundle', 'utf8'), 'older start');
      const remaining = readdirSync(target).filter(n => n.endsWith('.bundle') && n !== 'review.bundle' && join(target, n) !== other);
      assert.doesNotMatch(r.stderr, /standalone removal refused/);
      if (['unreachable', 'disconnect', 'removal failure'].includes(outcome)) {
        assert.equal(remaining.length, 1);
        if (outcome !== 'disconnect') assert.match(r.stderr, /could not remove.*bundle/i);
        if (outcome === 'disconnect') assert.match(r.stderr, /box-a/);
        assert.ok(r.stderr.includes(join(target, remaining[0])), r.stderr);
      } else assert.deepEqual(remaining, []);
    });
  }

  for (const failTransfer of [false, true]) {
    it(`same-name reviews keep their own commits and clean up local bundles when the second copy ${failTransfer ? 'fails' : 'succeeds'}`, (t) => {
      const profile = PROFILE.replace('box-off', 'box-b').replace('disabled', 'enabled').replace('box-b\tuser@', 'box-b\tother@');
      const f = setup(t, { profile });
      const first = join(f.root, '.git', 'first');
      const second = join(f.root, '.git', 'second');
      const before = git(f.root, 'rev-parse', 'side');
      // Hold the first copy until the other dispatch has exited, without racing a timer.
      writeFileSync(join(f.root, '.git/bin/scp'), `#!/bin/sh
set -eu
case "$5" in
  *:*/first*.bundle)
    git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m next
    status=0
    node "$DISPATCH_SCRIPT" swordsman 27 --workspace w1 --clone --branch side --machine box-b --cwd "$HOME/.git/second" >.git/out 2>.git/err || status=$?
    echo "$status" >.git/status
    printf "%s\\n" .git/briefs/*.bundle >.git/pending
    ;;
  *:*/second*.bundle) ${failTransfer ? 'echo "copy interrupted" >&2; exit 1' : ':'} ;;
esac
cp "$4" "\${5#*:}"
`);
      const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--clone', '--branch', 'side', '--machine', 'box-a', '--cwd', first], { DISPATCH_SCRIPT: DISPATCH });
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const read = name => readFileSync(join(f.root, '.git', name), 'utf8').trim();
      assert.equal(read('status'), failTransfer ? '1' : '0', read('err'));
      const after = git(f.root, 'rev-parse', 'side');
      assert.notEqual(after, before);
      if (failTransfer) assert.match(read('err'), /copy interrupted/);
      else assert.equal(git(second, 'rev-parse', 'HEAD'), after);
      assert.equal(git(first, 'rev-parse', 'HEAD'), before);
      assert.equal(read('pending').split('\n').length, 1);
      assert.deepEqual(readdirSync(join(f.root, '.git/briefs')).filter(n => n.endsWith('.bundle')), []);
    });
  }

  it('refuses a review clone without a branch', (t) => {
    const f = setup(t);
    const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--clone']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--branch/);
    assert.ok(!existsSync(join(f.root, '.git/briefs')));
  });

  for (const mapped of [false, true]) {
    it(`reviews the ${mapped ? 'named branch via a bundle' : 'recorded build branch'} without a remote`, (t) => {
      const f = setup(t);
      const dest = join(f.root, '.git', 'review');
      const build = { id: 'b', time: 'now', caller: 'captain', callee: 'shipwright', ticket: TICKET, depth: 0, turns: null,
        model: 'stub-1', provider: 'stubco', result: 'DONE shipwright ticket-27: built', branch: mapped ? 'trunk' : 'side' };
      writeFileSync(join(f.root, '.git/calls.jsonl'), JSON.stringify(build) + '\n');
      const extra = mapped ? ['--machine', 'box-a', '--branch', 'side'] : [];
      const r = run(f, ['swordsman', '27', '--workspace', 'w1', '--clone', '--cwd', dest, ...extra]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(git(dest, 'symbolic-ref', '--short', 'HEAD'), 'side');
      assert.equal(git(dest, 'rev-parse', 'HEAD'), git(f.root, 'rev-parse', 'side'));
      assert.equal(git(dest, 'remote'), '');
      const tab = herdrCalls(f).find(a => a.includes('tab') && a.includes('create'));
      assert.equal(tab[tab.indexOf('--cwd') + 1], dest);
    });
  }
});

describe('fetch-back', () => {
  for (const [place, folderOf, extra] of [
    ['the folder beside the repo', (f) => join(`${f.root}-clones`, 'ticket-27'), () => []],
    ['the old place inside the git directory', (f) => join(f.root, '.git', 'clones', 'ticket-27'), (f) => ['--cwd', join(f.root, '.git', 'clones', 'ticket-27')]],
  ]) {
    it(`brings a branch back from a clone in ${place}`, () => {
      const f = fixture();
      try {
        const made = run(f, ['shipwright', '27', '--workspace', 'w1', '--clone', ...extra(f)]);
        assert.equal(made.status, 0, made.stderr + made.stdout);
        const clone = folderOf(f);
        git(clone, 'commit', '-q', '--allow-empty', '-m', 'cand');
        const r = spawnSync('node', [FETCH_BACK, clone, '27', 'far-lane', '1'],
          { encoding: 'utf8', cwd: f.root, env: { ...cleanEnv(), FETCH_BACK_REPO_ROOT: f.root } });
        assert.equal(r.status, 0, r.stderr + r.stdout);
        assert.equal(git(f.root, 'rev-parse', '27-far-lane-1'), git(clone, 'rev-parse', 'HEAD'));
      } finally { f.cleanup(); }
    });
  }

  function pair() {
    const f = fixture();
    const clone = `${f.root}-cand`;
    git(f.root, 'clone', '-q', '--branch', 'trunk', f.root, clone);
    git(clone, 'remote', 'remove', 'origin');
    git(clone, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(clone, 'cand.txt'), 'cand\n');
    git(clone, 'add', '-A');
    git(clone, 'commit', '-q', '-m', 'candidate');
    return { f, clone, tip: git(clone, 'rev-parse', 'HEAD'), done: () => { f.cleanup(); rmSync(clone, { recursive: true, force: true }); } };
  }
  const fb = (cwd, argv) => spawnSync('node', [FETCH_BACK, ...argv], { encoding: 'utf8', cwd, env: cleanEnv() });

  it('from a scratch clone creates the <ticket>-<lane>-<k> branch locally', () => {
    const p = pair();
    try {
      const r = fb(p.f.root, [p.clone, '09', 'far-lane', '1']);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(git(p.f.root, 'rev-parse', 'refs/heads/09-far-lane-1'), p.tip);
      assert.match(r.stdout, /09-far-lane-1/);
    } finally { p.done(); }
  });

  it('leaves a readable builder line for the new branch when the call log ends in a half line', () => {
    const p = pair();
    try {
      const log = join(p.f.root, '.git', 'calls.jsonl');
      const build = { id: 'b', time: '2026-01-01T00:00:00.000Z', caller: 'captain', callee: 'shipwright', ticket: '09', depth: 0, turns: null,
        model: 'stub-1', provider: 'stubco', result: 'DONE shipwright ticket-09: built', branch: 'work' };
      writeFileSync(log, `${JSON.stringify(build)}\n{"id":"half`);
      const r = fb(p.f.root, [p.clone, '09', 'far-lane', '1']);
      assert.equal(r.status, 0, r.stderr);
      const copied = parseLog(readFileSync(log, 'utf8')).filter((e) => e.branch === '09-far-lane-1');
      assert.deepEqual(buildersOf(copied, '09', '09-far-lane-1'), [{ model: 'stub-1', provider: 'stubco' }]);
    } finally { p.done(); }
  });

  it('takes a ticket file path for the ticket and --branch for a branch other than the clone\'s HEAD', () => {
    const p = pair();
    try {
      git(p.clone, 'checkout', '-q', 'trunk');
      const r = fb(p.f.root, [p.clone, 'docs/plans/feat/issues/09-clone.md', 'far-lane', '2', '--branch', 'work']);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(git(p.f.root, 'rev-parse', 'refs/heads/09-far-lane-2'), p.tip);
    } finally { p.done(); }
  });

  it('refuses an existing branch, a bad lane or k, and a missing clone, leaving the repo alone', () => {
    const p = pair();
    try {
      assert.equal(fb(p.f.root, [p.clone, '09', 'far-lane', '1']).status, 0);
      const again = fb(p.f.root, [p.clone, '09', 'far-lane', '1']);
      assert.notEqual(again.status, 0);
      assert.match(again.stderr, /already exists/);
      assert.notEqual(fb(p.f.root, [p.clone, '09', 'bad lane', '1']).status, 0);
      assert.notEqual(fb(p.f.root, [p.clone, '09', 'far-lane', '0']).status, 0);
      assert.notEqual(fb(p.f.root, ['--upload-pack=x', '09', 'far-lane', '3']).status, 0);
      assert.notEqual(fb(p.f.root, [`${p.clone}-nope`, '09', 'far-lane', '3']).status, 0);
      assert.equal(git(p.f.root, 'branch', '--list', '09-far-lane-*').split('\n').length, 1);
      assert.equal(git(p.f.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'side', 'the checkout is untouched');
    } finally { p.done(); }
  });
});

describe('fetch-back on a mapped machine', () => {
  const profile = parseMachineList(PROFILE);

  it('builds the fetch source from the saved profile for the label', () => {
    assert.deepEqual(fetchBackSource({ machine: 'box-a', folder: ABS, list: profile }), { source: 'user@example.com:/work/clone' });
  });
  it('refuses an unknown or disabled label, an unreadable list and a bad folder, each with a fix', () => {
    for (const [machine, list, re] of [['box-x', profile, /not in this machine's saved Herdr list/], ['box-off', profile, /disabled/], ['box-a', null, /could not read/]]) {
      const r = fetchBackSource({ machine, folder: ABS, list });
      assert.match(r.error, re);
      assert.ok(!r.error.includes('\n'));
    }
    assert.match(fetchBackSource({ machine: 'box-a', folder: 'rel', list: profile }).error, /absolute/);
  });

  function setup() {
    const f = fixture();
    return { f, fb: (argv) => spawnSync('node', [FETCH_BACK, ...argv], { encoding: 'utf8', cwd: f.root, env: { ...cleanEnv(), FETCH_BACK_HERDR: f.bin } }) };
  }
  it('the command refuses a typed remote address, an unknown label and a missing --branch; nothing is fetched', () => {
    const { f, fb } = setup();
    try {
      const typed = fb(['user@example.com:/work/clone', '09', 'far-lane', '1', '--branch', 'work']);
      assert.notEqual(typed.status, 0);
      assert.match(typed.stderr, /typed remote address/);
      const unknown = fb([ABS, '09', 'far-lane', '1', '--machine', 'box-x', '--branch', 'work']);
      assert.notEqual(unknown.status, 0);
      assert.match(unknown.stderr, /saved Herdr list/);
      const off = fb([ABS, '09', 'far-lane', '1', '--machine', 'box-off', '--branch', 'work']);
      assert.match(off.stderr, /disabled/);
      assert.match(fb([ABS, '09', 'far-lane', '1', '--machine', 'box-a']).stderr, /--branch/);
      assert.equal(git(f.root, 'branch', '--list', '09-*'), '');
    } finally { f.cleanup(); }
  });
});

describe('a scratch install', () => {
  it('lands fetch-back, with the files it needs, from the manifest', () => {
    const manifest = readFileSync(join(REPO_ROOT, 'kit', 'manifest.d', '51-fetch-back.manifest'), 'utf8');
    assert.match(manifest, /^scripts\/fetch-back\.mjs:scripts\/fetch-back\.mjs$/m);
    assert.match(manifest, /^#.*kit-paths\.mjs.*50-dispatch/m, 'the header says which manifest ships kit-paths.mjs');
    const repo = createScratchRepo();
    try {
      const r = runInstaller(repo.dir);
      assert.equal(r.status, 0, r.stderr);
      for (const f of ['scripts/fetch-back.mjs', 'scripts/kit-paths.mjs']) assert.ok(existsSync(join(repo.dir, f)), f);
      const help = spawnSync('node', [join(repo.dir, 'scripts', 'fetch-back.mjs')], { encoding: 'utf8', cwd: repo.dir });
      assert.notEqual(help.status, 0);
      assert.match(help.stderr, /Usage: fetch-back/);
    } finally { repo.cleanup(); }
  });
});
