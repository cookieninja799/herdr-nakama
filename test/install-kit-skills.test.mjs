import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// v1 249: the installer copies the kit's own skills itself and fetches nothing for them.
const SOURCE = join(REPO_ROOT, 'kit', 'skills');
const KIT_SKILLS = readdirSync(SOURCE).sort();

// Every relative path under dir, with its bytes.
function contents(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => [path.slice(dir.length), readFileSync(path, 'utf8')]);
}

// A scratch repo and a PATH whose npx records that it ran, then fails.
function setup(t, installerPath) {
  const repo = createScratchRepo();
  const bin = createFakeBin();
  t.after(repo.cleanup);
  t.after(bin.cleanup);
  const called = join(bin.binDir, 'npx-called');
  const npx = join(bin.binDir, 'npx');
  writeFileSync(npx, `#!/bin/sh\n: > "${called}"\nexit 1\n`);
  chmodSync(npx, 0o755);
  const install = (...args) => {
    const result = runInstaller(repo.dir, { args, installerPath, env: { PATH: bin.binDir } });
    assert.ok(!existsSync(called), 'npx was called');
    return result;
  };
  return { dir: repo.dir, install, upgrade: (path) => runInstaller(repo.dir, { installerPath: path, env: { PATH: bin.binDir } }) };
}

function assertInstalled(dir) {
  for (const skill of KIT_SKILLS) {
    assert.deepEqual(contents(join(dir, '.agents/skills', skill)), contents(join(SOURCE, skill)));
    assert.equal(readlinkSync(join(dir, '.claude/skills', skill)), `../../.agents/skills/${skill}`);
    assert.ok(existsSync(join(dir, '.claude/skills', skill, 'SKILL.md')));
  }
  for (const root of ['.agents', '.claude']) {
    assert.deepEqual(readdirSync(join(dir, root, 'skills')).sort(), KIT_SKILLS);
  }
}

// The entries under a closing list's heading.
function listed(stdout) {
  const lines = stdout.split('\n');
  const start = lines.findIndex((line) => /^(Files and skill folders written|Would write) \(\d+\):$/.test(line));
  assert.ok(start >= 0, stdout);
  return lines.slice(start + 1, lines.indexOf('', start)).map((line) => line.trim()).sort();
}

it('every shipped adapter reads one of the two installed skill folders', () => {
  const adapters = join(REPO_ROOT, 'kit', 'adapters');
  for (const entry of readdirSync(adapters, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const { skillsDir } = JSON.parse(readFileSync(join(adapters, entry.name, 'adapter.json'), 'utf8'));
    assert.ok(['.agents/skills', '.claude/skills'].includes(skillsDir), `${entry.name}: ${skillsDir}`);
  }
});

describe('installer: the kit own skills (v1 249)', () => {
  it('without a terminal copies them whole, links them for Claude Code and never calls npx', (t) => {
    const { dir, install } = setup(t);
    const result = install();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trimEnd().split('\n').at(-1), 'Start your harness, then ask it to run navigator-start');
    assertInstalled(dir);
    assert.match(result.stdout, /Kit skills: installed \d+\./);
    assert.ok(!existsSync(join(dir, 'skills-lock.json')), 'the kit skills get no lock entry');
  });

  it('puts the licence notice in the same folder as the installed skill (ticket 149)', (t) => {
    const { dir, install } = setup(t);
    install();
    const license = readFileSync(join(dir, '.agents/skills/implement-ticket/LICENSE'), 'utf8');
    assert.match(license, /Copyright \(c\) 2026 Matt Pocock/);
    assert.match(license, /Permission is hereby granted/);
  });

  it('leaves lock entries from an earlier install alone', (t) => {
    const { dir, install } = setup(t);
    const lock = '{"version":2,"skills":{"navigator":{"source":"herdr-nakama","sourceType":"local"}}}';
    writeFileSync(join(dir, 'skills-lock.json'), lock);
    assert.equal(install().status, 0);
    assert.equal(readFileSync(join(dir, 'skills-lock.json'), 'utf8'), lock);
  });

  it('skips a skill present in either folder and installs the others', (t) => {
    const { dir, install } = setup(t);
    for (const [root, skill] of [['.agents', 'navigator'], ['.claude', 'implement-ticket']]) {
      mkdirSync(join(dir, root, 'skills', skill), { recursive: true });
      writeFileSync(join(dir, root, 'skills', skill, 'SKILL.md'), 'mine');
    }
    assert.equal(install().status, 0);
    assert.equal(readFileSync(join(dir, '.agents/skills/navigator/SKILL.md'), 'utf8'), 'mine');
    assert.equal(readFileSync(join(dir, '.claude/skills/implement-ticket/SKILL.md'), 'utf8'), 'mine');
    assert.ok(!existsSync(join(dir, '.claude/skills/navigator')));
    assert.ok(!existsSync(join(dir, '.agents/skills/implement-ticket')));
    assert.ok(existsSync(join(dir, '.claude/skills/navigator-start/SKILL.md')));
    assert.match(install().stdout, /Kit skills: all \d+ already present, skipped/);
  });

  it('--skip-skills keeps an empty user page and points to a stable kit copy', (t) => {
    const { dir, install } = setup(t);
    const folder = 'docs/agents/skills/navigator-start';
    const original = join(dir, folder, 'SKILL.md');
    mkdirSync(dirname(original), { recursive: true });
    writeFileSync(original, '');
    const occupied = join(dir, folder, 'SKILL.kit.md');
    writeFileSync(occupied, 'mine');

    const dry = install('--skip-skills', '--dry-run');
    assert.equal(dry.status, 0, dry.stderr);
    assert.doesNotMatch(dry.stdout, /Start your harness/);
    assert.deepEqual(readdirSync(dirname(original)).sort(), ['SKILL.kit.md', 'SKILL.md']);

    const run = () => {
      const result = install('--skip-skills');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(original, 'utf8'), '');
      assert.equal(readFileSync(occupied, 'utf8'), 'mine');
      const lines = result.stdout.trimEnd().split('\n');
      assert.match(lines.at(-2), /Start every navigator session with `claude --model /);
      const page = lines.at(-1).match(/^Start your harness, then ask it to read and follow (.+)$/)?.[1];
      assert.ok(page?.startsWith(folder + '/'));
      assert.deepEqual(readFileSync(join(dir, page)), readFileSync(join(SOURCE, 'navigator-start/SKILL.md')));
      return page;
    };
    const first = run();
    assert.equal(run(), first);
    assert.equal(readdirSync(dirname(original)).length, 3);
  });

  it('--skip-skills and --dry-run write none, and the dry run lists what a real run writes', (t) => {
    const { dir, install } = setup(t);
    const skipped = install('--skip-skills');
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.match(skipped.stdout, /Kit skills: skipped \(--skip-skills\)/);
    assert.ok(!existsSync(join(dir, '.agents')) && !existsSync(join(dir, '.claude/skills')));

    const lines = skipped.stdout.trimEnd().split('\n');
    assert.match(lines.at(-2), /Start every navigator session with `claude --model /);
    const page = lines.at(-1).match(/^Start your harness, then ask it to read and follow (.+)$/)?.[1];
    assert.equal(page, 'docs/agents/skills/navigator-start/SKILL.md');
    const onboarding = readFileSync(join(dir, page), 'utf8');
    assert.ok(onboarding.trim());
    const closing = onboarding.split('\n').find(line => line.includes('Onboarding is done.'));
    const next = closing.match(/If the navigator shortcut is missing, .*read and follow `([^`]+)`/)?.[1];
    assert.equal(next, 'docs/agents/skills/navigator/SKILL.md');
    assert.ok(readFileSync(join(dir, next), 'utf8').trim());
    assert.match(closing, /new session.*same start command/);
    assert.match(closing, /Otherwise, .*\/navigator.*\$navigator/);

    const fresh = setup(t);
    const dry = fresh.install('--dry-run', '--list');
    assert.equal(dry.status, 0, dry.stderr);
    assert.doesNotMatch(dry.stdout, /Start your harness|Start every navigator session/);
    assert.match(dry.stdout, /Kit skills: skipped \(dry run\)/);
    assert.deepEqual(readdirSync(fresh.dir), ['.git']);
    const wouldWrite = listed(dry.stdout);
    for (const skill of KIT_SKILLS) {
      assert.ok(wouldWrite.includes(`.agents/skills/${skill}`) && wouldWrite.includes(`.claude/skills/${skill}`));
    }
    assert.ok(!wouldWrite.includes('skills-lock.json'));
    assert.deepEqual(listed(fresh.install('--list').stdout), wouldWrite);
  });

  it('keeps files that already sit at names a temporary copy could use', (t) => {
    const { dir, install } = setup(t);
    const mine = ['.agents/skills/.nakama-navigator.copy/notes.md', '.claude/skills/.nakama-navigator.link'];
    for (const path of mine) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), 'mine');
    }
    assert.equal(install().status, 0);
    for (const path of mine) assert.equal(readFileSync(join(dir, path), 'utf8'), 'mine');
    assert.deepEqual(readdirSync(join(dir, '.agents/skills')).sort(), ['.nakama-navigator.copy', ...KIT_SKILLS]);
  });

  it('skips a skill it cannot read, and leaves it as it is', (t) => {
    if (process.getuid?.() === 0) return t.skip('root reads every file');
    const { dir, install } = setup(t);
    const mine = join(dir, '.agents/skills/navigator');
    cpSync(join(SOURCE, 'navigator'), mine, { recursive: true });
    chmodSync(join(mine, 'SKILL.md'), 0);
    const dry = install('--dry-run', '--list');
    const result = install('--list');
    chmodSync(join(mine, 'SKILL.md'), 0o644);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(listed(result.stdout), listed(dry.stdout));
    assert.ok(!existsSync(join(dir, '.claude/skills/navigator')));
    assert.ok(existsSync(join(dir, '.claude/skills/navigator-start/SKILL.md')));
  });

  for (const step of ['renameSync', 'symlinkSync']) {
    it(`a copy killed after its first ${step} leaves no half skill that a rerun skips`, (t) => {
      const { dir, install } = setup(t);
      const preload = join(dir, '.git/kill.cjs');
      writeFileSync(preload, `const fs = require('node:fs');
const real = fs.${step};
fs.${step} = (...args) => {
  real(...args);
  if (args[1].includes('/skills/')) process.kill(process.pid, 'SIGKILL');
};`);
      process.env.NODE_OPTIONS = `--require ${preload}`;
      let killed;
      try { killed = install(); } finally { delete process.env.NODE_OPTIONS; }
      assert.equal(killed.status, 1, killed.stdout);
      const missing = killed.stderr.match(/These skills are missing: (.*)/)[1].split(', ');
      const [first, ...rest] = KIT_SKILLS;
      assert.deepEqual(missing.sort(), step === 'symlinkSync' ? rest : KIT_SKILLS);
      assert.deepEqual(contents(join(dir, '.agents/skills', first)), contents(join(SOURCE, first)));
      const alias = join(dir, '.claude/skills', first);
      if (step === 'renameSync') assert.throws(() => readlinkSync(alias), { code: 'ENOENT' });
      else assert.equal(realpathSync(alias), join(dir, '.agents/skills', first));
      const rerun = install();
      assert.equal(rerun.status, 0, rerun.stderr);
      for (const name of readdirSync(join(dir, '.agents/skills'))) {
        if (name.startsWith('.nakama-')) rmSync(join(dir, '.agents/skills', name), { recursive: true });
      }
      assertInstalled(dir);
    });
  }

  it('refuses a dangling skill link before writing and recovers after removal', t => {
    const { dir, install } = setup(t);
    const [first] = KIT_SKILLS;
    const dirName = join(dir, '.claude/skills');
    mkdirSync(dirName, { recursive: true });
    symlinkSync('../../.agents/skills/' + first, join(dirName, first));
    const rerun = install();
    assert.equal(rerun.status, 1);
    assert.match(rerun.stderr, new RegExp(`Nothing was written\\.\\n  \\.claude/skills/${first}\\n`));
    assert.match(rerun.stderr, /Move or rename the listed paths, or fix the reason given, then run the same command again/);
    rmSync(join(dirName, first));
    assert.equal(install().status, 0);
    assertInstalled(dir);
  });

  it('names a skill whose link could not be made, and a rerun finishes', (t) => {
    if (process.getuid?.() === 0) return t.skip('root ignores folder permissions');
    const { dir, install } = setup(t);
    const links = join(dir, '.claude/skills');
    mkdirSync(links, { recursive: true });
    chmodSync(links, 0o555);
    const failed = install();
    chmodSync(links, 0o755);
    assert.equal(failed.status, 1);
    assert.deepEqual(readdirSync(join(dir, '.agents/skills')), [KIT_SKILLS[0]]);
    assert.deepEqual(contents(join(dir, '.agents/skills', KIT_SKILLS[0])), contents(join(SOURCE, KIT_SKILLS[0])));
    assert.deepEqual(readdirSync(links), []);
    assert.deepEqual(failed.stderr.match(/These skills are missing: (.*)/)[1].split(', ').sort(), KIT_SKILLS);
    assert.equal(install().status, 0);
    assertInstalled(dir);
  });

  for (const [link, to] of [['.claude/skills', '../.agents/skills'], ['.claude', 'settings/claude']]) {
    it(`works when ${link} is a link to ${to}`, (t) => {
      const { dir, install } = setup(t);
      mkdirSync(join(dir, dirname(link), to), { recursive: true });
      mkdirSync(join(dir, dirname(link)), { recursive: true });
      symlinkSync(to, join(dir, link));
      assert.equal(install().status, 0);
      for (const skill of KIT_SKILLS) {
        assert.equal(
          realpathSync(join(dir, '.claude/skills', skill, 'SKILL.md')),
          realpathSync(join(dir, '.agents/skills', skill, 'SKILL.md')),
        );
      }
      assert.deepEqual(readdirSync(join(dir, '.claude/skills')).sort(), KIT_SKILLS);
    });
  }

  it('says what is missing when the copy fails, and a rerun finishes', (t) => {
    const { dir, install } = setup(t);
    const skills = join(dir, '.agents/skills');
    mkdirSync(skills, { recursive: true });
    chmodSync(skills, 0o555);
    const failed = install();
    chmodSync(skills, 0o755);
    if (process.getuid?.() === 0) return t.skip('root ignores folder permissions');
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /Kit skills: could not copy/);
    assert.deepEqual(failed.stderr.match(/These skills are missing: (.*)/)[1].split(', ').sort(), KIT_SKILLS);
    assert.doesNotMatch(failed.stdout, /Done\. The kit is installed/);
    assert.equal(install().status, 0);
    assertInstalled(dir);
  });
});

describe('kit skill upgrades (v1 184)', () => {
  const folder = '.agents/skills/navigator';
  const file = folder + '/SKILL.md';
  const linked = '.claude/skills/navigator';

  for (const flags of [['--force'], []]) {
    it(`keeps and names empty, cut-short and edited skills ${flags.join(' ')}`, (t) => {
      const { dir, install } = setup(t);
      assert.equal(install().status, 0);
      const prefix = readFileSync(join(SOURCE, 'navigator-start/SKILL.md'), 'utf8').slice(0, 20);
      const copies = [[folder, ''], ['.agents/skills/navigator-start', prefix], ['.agents/skills/implement-ticket', 'mine']];
      for (const [path, value] of copies) writeFileSync(join(dir, path, 'SKILL.md'), value);
      for (const extra of [[], ['--dry-run']]) {
        const { status, stdout, stderr } = install('--list', ...flags, ...extra);
        assert.equal(status, 0, stderr);
        for (const [path, value] of copies) {
          assert.equal(readFileSync(join(dir, path, 'SKILL.md'), 'utf8'), value);
          assert.ok(stdout.split('\n').some(line => line.includes(path) && line.includes('kept')), stdout);
          assert.ok(!stdout.includes('  ' + path + '\n'));
        }
      }
    });
  }
  function newerKit(t) {
    const kit = createScratchRepo();
    t.after(kit.cleanup);
    for (const path of ['install.sh', 'VERSION', 'kit', 'scripts']) {
      cpSync(join(REPO_ROOT, path), join(kit.dir, path), { recursive: true });
    }
    writeFileSync(join(kit.dir, 'kit/skills/navigator/SKILL.md'), 'new version\n');
    return join(kit.dir, 'install.sh');
  }

  for (const layout of ['forward', 'reverse', 'separate', 'shared']) {
    it(`names each older copy once and explains refresh, dry or real (${layout})`, (t) => {
      const { dir, install } = setup(t, newerKit(t));
      const owner = layout === 'shared' ? setup(t).dir : dir;
      const old = readFileSync(join(SOURCE, 'navigator/SKILL.md'), 'utf8').replaceAll('\n', '\r\n');
      for (const path of [folder, linked]) mkdirSync(dirname(join(owner, path)), { recursive: true });
      const copies = layout === 'separate' ? [folder, linked] : [layout === 'reverse' ? linked : folder];
      for (const path of copies) {
        mkdirSync(join(owner, path));
        writeFileSync(join(owner, path, 'SKILL.md'), old);
      }
      if (layout !== 'separate') symlinkSync(join(owner, copies[0]), join(owner, copies[0] === folder ? linked : folder));
      if (layout === 'shared') {
        for (const root of ['.agents', '.claude']) {
          mkdirSync(join(dir, root));
          symlinkSync(join(owner, root, 'skills'), join(dir, root, 'skills'));
        }
        for (const name of KIT_SKILLS.filter(name => name !== 'navigator')) {
          cpSync(join(SOURCE, name), join(owner, '.agents/skills', name), { recursive: true });
          symlinkSync(join(owner, '.agents/skills', name), join(owner, '.claude/skills', name));
        }
      }
      const before = contents(owner);
      const dry = install('--dry-run', '--list');
      assert.equal(dry.status, 0, dry.stderr);
      assert.deepEqual(contents(owner), before);
      assert.ok(!listed(dry.stdout).includes(folder));
      const result = install('--force', '--list');
      assert.equal(result.status, 0, result.stderr);
      for (const path of copies) assert.equal(readFileSync(join(owner, path, 'SKILL.md'), 'utf8'), old);
      for (const { stdout } of [dry, result]) {
        const notices = stdout.split('\n').filter(line => line.includes('An older kit skill'));
        assert.equal(notices.length, copies.length);
        for (const path of copies) assert.ok(notices.some(line => line.includes(path)), notices.join('\n'));
        assert.match(stdout, /move both skill entries in .agents\/skills and .claude\/skills aside in the owning checkout, then rerun the installer/i);
        assert.match(stdout, /Keep your copies until/);
      }
    });
  }

  it('guard: --skip-skills leaves older and missing skills alone', (t) => {
    const { dir, install } = setup(t, newerKit(t));
    cpSync(join(SOURCE, 'navigator'), join(dir, folder), { recursive: true });
    const before = contents(join(dir, '.agents'));
    const result = install('--skip-skills', '--force');
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /older kit skill/);
    assert.deepEqual(contents(join(dir, '.agents')), before);
    assert.ok(!existsSync(join(dir, '.claude/skills')));
  });

  it('reports recovery under a read-only root and preserves an existing partial LICENSE', (t) => {
    const { dir, install } = setup(t);
    assert.equal(install().status, 0);
    const root = join(dir, '.agents/skills');
    const license = join(root, 'implement-ticket/LICENSE');
    writeFileSync(license, readFileSync(license).subarray(0, 10));
    rmSync(join(root, 'implement-ticket/SKILL.md'));
    rmSync(join(dir, file));
    chmodSync(root, 0o555);
    let result;
    try { result = install('--list'); } finally { chmodSync(root, 0o755); }
    assert.equal(result.status, 0, result.stderr);
    assertInstalledSkill(dir, file);
    assertInstalledSkill(dir, '.agents/skills/implement-ticket/SKILL.md');
    assert.equal(readFileSync(license).length, 10);
    assert.ok(listed(result.stdout).includes(folder));
    assert.doesNotMatch(result.stdout, /Nothing changed/);
  });

  function assertInstalledSkill(dir, path) {
    assert.deepEqual(readFileSync(join(dir, path)), readFileSync(join(REPO_ROOT, 'kit', path.slice('.agents/'.length))));
  }

  it('refuses a manifest write through an alias of a retained skill', (t) => {
    const { dir, install, upgrade } = setup(t);
    assert.equal(install().status, 0);
    const doc = join(dir, 'docs/agents/skills/navigator/SKILL.md');
    rmSync(doc);
    symlinkSync(join(dir, file), doc);
    const result = upgrade(newerKit(t));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /same file as .*skills\/navigator\/SKILL.md/);
    assertInstalledSkill(dir, file);
  });

  it('does not add a recovery after preflight or overwrite a late save', (t) => {
    const { dir, install } = setup(t);
    assert.equal(install().status, 0);
    const other = join(dir, '.agents/skills/implement-ticket');
    rmSync(join(other, 'SKILL.md'));
    rmSync(join(other, 'LICENSE'));
    const preload = join(dir, '.git/save.cjs');
    writeFileSync(preload, `const fs = require('node:fs');
if (process.argv[2] === 'install' && process.argv[3]?.endsWith('/kit/skills')) {
  fs.unlinkSync(${JSON.stringify(join(dir, file))});
  fs.writeFileSync(${JSON.stringify(join(other, 'LICENSE'))}, '');
}`);
    process.env.NODE_OPTIONS = '--require ' + preload;
    t.after(() => { delete process.env.NODE_OPTIONS; });
    const result = install('--list');
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /These skills are missing: .*navigator/);
    assert.ok(!existsSync(join(dir, file)));
    assert.equal(readFileSync(join(other, 'LICENSE')).length, 0);
  });
});

it('resumes a legacy folder with a cut-short licence before linking it', t => {
  const { dir, install } = setup(t);
  const owner = join(dir, '.agents/skills/implement-ticket');
  const alias = join(dir, '.claude/skills/implement-ticket');
  const prefix = readFileSync(join(SOURCE, 'implement-ticket/LICENSE')).subarray(0, 10);
  mkdirSync(owner, { recursive: true });
  writeFileSync(join(owner, 'LICENSE'), prefix);
  const result = install();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(join(owner, 'LICENSE')), prefix);
  assert.deepEqual(readFileSync(join(owner, 'SKILL.md')), readFileSync(join(SOURCE, 'implement-ticket/SKILL.md')));
  assert.equal(realpathSync(alias), owner);
});

describe('CRLF checkouts (core.autocrlf=true)', () => {
  function cloneWithCrlf(t, from) {
    const dest = createScratchRepo({ git: false });
    t.after(dest.cleanup);
    const clone = spawnSync('git', ['-c', 'core.autocrlf=true', 'clone', '-q', from, dest.dir], { encoding: 'utf8' });
    assert.equal(clone.status, 0, clone.stderr);
    return dest.dir;
  }

  function commitAll(dir) {
    const git = (...args) => {
      const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        cwd: dir, encoding: 'utf8',
      });
      assert.equal(res.status, 0, res.stderr);
    };
    git('add', '-A');
    git('commit', '-q', '-m', 'installed');
  }

  function newerKit(t) {
    const kit = createScratchRepo();
    t.after(kit.cleanup);
    for (const path of ['install.sh', 'VERSION', 'kit', 'scripts']) {
      cpSync(join(REPO_ROOT, path), join(kit.dir, path), { recursive: true });
    }
    writeFileSync(join(kit.dir, 'kit/skills/navigator/SKILL.md'), 'new version\n');
    return join(kit.dir, 'install.sh');
  }

  function runOn(t, dir, { installerPath, args = [] } = {}) {
    const bin = createFakeBin();
    t.after(bin.cleanup);
    return runInstaller(dir, { args, installerPath, env: { PATH: bin.binDir } });
  }

  it('recognizes the kit skills on a rerun after cloning with core.autocrlf=true', (t) => {
    const { dir, install } = setup(t);
    assert.equal(install().status, 0);
    commitAll(dir);
    const crlf = cloneWithCrlf(t, dir);
    const license = readFileSync(join(crlf, '.agents/skills/implement-ticket/LICENSE'), 'utf8');
    assert.ok(license.includes('\r\n'), 'expected git clone with core.autocrlf=true to write CRLF');

    const rerun = runOn(t, crlf);
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.doesNotMatch(rerun.stdout, /not this kit's/);
    assert.match(rerun.stdout, new RegExp(`Kit skills: all ${KIT_SKILLS.length} already present, skipped\\.`));
  });

  it('recognizes unchanged kit skills on an upgrade after cloning with core.autocrlf=true', (t) => {
    const { dir, install } = setup(t);
    assert.equal(install().status, 0);
    commitAll(dir);
    const crlf = cloneWithCrlf(t, dir);

    const upgrade = runOn(t, crlf, { installerPath: newerKit(t) });
    assert.equal(upgrade.status, 0, upgrade.stderr);
    assert.doesNotMatch(upgrade.stdout, /not this kit's/);
    assert.match(upgrade.stdout, /An older kit skill is still in use at \.agents\/skills\/navigator/);
  });

  it('resumes a legacy folder with a cut-short CRLF licence before linking it', (t) => {
    const { dir, install } = setup(t);
    const owner = join(dir, '.agents/skills/implement-ticket');
    const alias = join(dir, '.claude/skills/implement-ticket');
    const crlfFull = readFileSync(join(SOURCE, 'implement-ticket/LICENSE'), 'utf8').replaceAll('\n', '\r\n');
    const firstBreak = crlfFull.indexOf('\r\n');
    assert.ok(firstBreak > 0);
    const prefix = Buffer.from(crlfFull.slice(0, firstBreak + 10));
    mkdirSync(owner, { recursive: true });
    writeFileSync(join(owner, 'LICENSE'), prefix);

    const result = install();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(join(owner, 'LICENSE')), prefix);
    assert.deepEqual(readFileSync(join(owner, 'SKILL.md')), readFileSync(join(SOURCE, 'implement-ticket/SKILL.md')));
    assert.equal(realpathSync(alias), owner);
  });

  it('still treats an extra file or a real content change in a CRLF skill as the user copy', (t) => {
    const { dir, install } = setup(t);
    assert.equal(install().status, 0);
    commitAll(dir);
    const crlf = cloneWithCrlf(t, dir);

    // Extra file in implement-ticket
    writeFileSync(join(crlf, '.agents/skills/implement-ticket/extra.txt'), 'mine\r\n');
    // Real content change in tdd/LICENSE
    const tddLicense = join(crlf, '.agents/skills/tdd/LICENSE');
    writeFileSync(tddLicense, readFileSync(tddLicense, 'utf8') + 'edited\r\n');

    const rerun = runOn(t, crlf);
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.match(rerun.stdout, /\.agents\/skills\/implement-ticket.*not this kit's/);
    assert.match(rerun.stdout, /\.agents\/skills\/tdd.*not this kit's/);
    assert.equal(readFileSync(join(crlf, '.agents/skills/implement-ticket/extra.txt'), 'utf8'), 'mine\r\n');
    assert.match(readFileSync(tddLicense, 'utf8'), /edited\r\n$/);
  });
});

describe('skip install chooses paired navigator pages (v1 482)', () => {
  const first = 'docs/agents/skills/navigator-start/';
  const later = 'docs/agents/skills/navigator/';
  const page = 'SKILL.md';
  const alternate = 'SKILL.kit.md';

  function checkPair(dir, result, name, source = SOURCE) {
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trimEnd().split('\n');
    assert.match(lines.at(-2), /Start every navigator session with `claude --model /);
    const start = lines.at(-1).match(/^Start your harness, then ask it to read and follow (.+)$/)?.[1];
    assert.equal(start, first + name);
    const next = start.replace('/navigator-start/', '/navigator/');
    if (name !== page) assert.equal(lines.at(-3), 'For later sessions, read and follow ' + next);
    for (const [path, skill] of [[start, 'navigator-start'], [next, 'navigator']]) {
      const actual = readFileSync(join(dir, path), 'utf8').replaceAll('\r\n', '\n');
      assert.equal(actual, readFileSync(join(source, skill, page), 'utf8'), path);
      for (const root of ['.agents', '.claude']) assert.ok(!existsSync(join(dir, root, 'skills', skill)));
    }
    const close = readFileSync(join(dir, start), 'utf8').split('\n').find(line => line.includes('Onboarding is done.'));
    assert.match(close, /started from .*docs\/agents\/skills.*even if .*shortcut/);
    assert.match(close, /keep the exact filename.*`navigator-start`.*`navigator`.*spell out the resolved path/);
  }

  for (const [folder, text] of [[first, 'x'], [first, ''], [later, ''], [later, '# Local notes']]) {
    it(`preserves ${folder} containing ${JSON.stringify(text)}`, t => {
      const { dir, install } = setup(t);
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, page), text);
      const result = install('--skip-skills');
      assert.equal(readFileSync(join(dir, folder, page), 'utf8'), text);
      checkPair(dir, result, alternate);
    });
  }

  // Use a terminal so the save really happens while the installer waits for an answer.
  async function saveDuringStaffing(t, dir, save) {
    const bin = createFakeBin();
    t.after(bin.cleanup);
    const terminal = process.platform === 'darwin'
      ? 'cat | /usr/bin/script -q /dev/null /bin/sh -c "$1"'
      : 'cat | /usr/bin/script -qec "$1" /dev/null';
    const child = spawn('/bin/sh', ['-c', terminal, 'sh', 'exec /bin/bash "$INSTALLER" --skip-skills "$TARGET"'], {
      detached: true,
      env: { ...process.env, PATH: bin.binDir, TERM: 'dumb', INSTALLER: join(REPO_ROOT, 'install.sh'), TARGET: dir },
    });
    const timer = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 40_000);
    t.after(() => clearTimeout(timer));
    let output = '';
    const prompts = ['builder (shipwright):', 'reviewer (swordsman):'];
    function answer(chunk) {
      output += chunk;
      if (!prompts.length) return child.stdin.end();
      if (output.includes(prompts[0])) {
        if (prompts.shift() === 'reviewer (swordsman):') save();
        child.stdin.write('\n');
      }
    }
    child.stdin.on('error', () => {}); // The installer may have closed its terminal.
    child.stdout.on('data', answer);
    child.stderr.on('data', answer);
    const [status] = await once(child, 'close');
    assert.deepEqual(prompts, [], output);
    return { status, stdout: output.replaceAll('\r', ''), stderr: output };
  }

  for (const ignored of ['', first, later]) {
    it(`staffing save selects both pages before writing${ignored && ' with Git ignoring ' + ignored + alternate}`, async t => {
      const repo = createScratchRepo();
      t.after(repo.cleanup);
      const { dir } = repo;
      const result = await saveDuringStaffing(t, dir, () => {
        mkdirSync(join(dir, later), { recursive: true });
        writeFileSync(join(dir, later, page), 'my notes');
        if (ignored) writeFileSync(join(dir, '.gitignore'), ignored + alternate + '\n');
      });
      assert.equal(readFileSync(join(dir, later, page), 'utf8'), 'my notes');
      if (!ignored) return checkPair(dir, result, alternate);
      assert.match(result.stdout, /Git ignores kit files/);
      assert.ok(result.stdout.includes(ignored + alternate));
      assert.match(result.stdout, /Nothing was written/);
      assert.ok(!existsSync(join(dir, 'docs/agents/staffing.json')));
      assert.ok(!existsSync(join(dir, first, alternate)));
      assert.ok(!existsSync(join(dir, later, alternate)));
    });
  }

  for (const blocker of ['docs/agents/skills', '.herdr-nakama']) {
    it(`staffing save guard reports a file blocking ${blocker} before choosing pages`, t => {
      const { dir, install } = setup(t);
      mkdirSync(dirname(join(dir, blocker)), { recursive: true });
      writeFileSync(join(dir, blocker), 'mine');
      const result = install('--skip-skills');
      assert.equal(result.status, 1);
      assert.match(result.stderr, /file collisions\. Nothing was written/);
      assert.ok(result.stderr.includes('  ' + blocker + '\n'));
      assert.match(result.stderr, /Move or rename/);
      assert.equal(readFileSync(join(dir, blocker), 'utf8'), 'mine');
      assert.ok(!existsSync(join(dir, 'docs/agents/staffing.json')));
    });
  }

  it('keeps a managed pair across gaps, line endings and an upgrade', t => {
    const { dir, install } = setup(t);
    const local = [first + page, later + page, first + alternate, later + 'SKILL.kit.2.md'];
    for (const file of local) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), file);
    }
    symlinkSync('absent', join(dir, first, 'SKILL.kit.3.md'));
    const name = 'SKILL.kit.4.md';
    const dry = install('--dry-run', '--skip-skills', '--list');
    assert.equal(dry.status, 0, dry.stderr);
    assert.doesNotMatch(dry.stdout, /Start your harness|For later sessions, read and follow/);
    for (const folder of [first, later]) {
      assert.ok(!existsSync(join(dir, folder, name)));
      assert.ok(listed(dry.stdout).includes(folder + name));
    }
    checkPair(dir, install('--skip-skills'), name);
    for (const file of local) assert.equal(readFileSync(join(dir, file), 'utf8'), file);
    rmSync(join(dir, first, alternate));
    const path = join(dir, first, name);
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll('\n', '\r\n'));
    checkPair(dir, install('--skip-skills'), name);

    const kit = createScratchRepo();
    t.after(kit.cleanup);
    for (const file of ['install.sh', 'VERSION', 'kit', 'scripts']) {
      cpSync(join(REPO_ROOT, file), join(kit.dir, file), { recursive: true });
    }
    const source = join(kit.dir, 'kit/skills');
    const changed = join(source, 'navigator-start', page);
    writeFileSync(changed, readFileSync(changed, 'utf8') + '\nNew text.\n');
    checkPair(dir, runInstaller(dir, { installerPath: join(kit.dir, 'install.sh'), args: ['--skip-skills'] }), name, source);
    assert.equal(readlinkSync(join(dir, first, 'SKILL.kit.3.md')), 'absent');
    for (const file of local.filter(file => file !== first + alternate)) assert.equal(readFileSync(join(dir, file), 'utf8'), file);
  });

  it('preserves a recorded edit to the later page', t => {
    const { dir, install } = setup(t);
    assert.equal(install('--skip-skills').status, 0);
    writeFileSync(join(dir, later, page), 'saved');
    checkPair(dir, install('--skip-skills'), alternate);
    assert.equal(readFileSync(join(dir, later, page), 'utf8'), 'saved');
  });

  for (const folder of [first, later]) {
    it(`stops if an unchanged ${folder} page changes at verification`, t => {
      const { dir, install } = setup(t);
      assert.equal(install('--skip-skills').status, 0);
      const preload = join(dir, '.git/save.cjs');
      const file = join(dir, folder, page);
      writeFileSync(preload, `if (process.argv[2] === 'verify') require('node:fs').writeFileSync(${JSON.stringify(file)}, 'late');`);
      const result = runInstaller(dir, { args: ['--skip-skills'], env: { NODE_OPTIONS: '--require ' + preload } });
      assert.equal(readFileSync(file, 'utf8'), 'late');
      assert.equal(result.status, 1);
      assert.match(result.stderr, /The install is not finished/);
      assert.ok(result.stderr.includes(folder + page));
      assert.doesNotMatch(result.stdout, /Done\. The kit is installed|Start your harness|For later sessions, read and follow/);
    });
  }
});
