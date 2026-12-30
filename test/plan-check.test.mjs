import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { boxesOutsideOwns, checkPlans, ownsOverlaps, testOutsideOwns } from '../kit/scripts/plan-check.mjs';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

const CHECK_PLANS_CLI = join(REPO_ROOT, 'kit', 'scripts', 'check-plans.mjs');

const VALID_SPEC = `# Demo plan

**Status:** ready-for-agent

## Tickets

| # | Ticket | Status |
| - | ------ | ------ |
| 01 | [First slice](issues/01-first.md) | ready-for-agent |
| 02 | [Second slice](issues/02-second.md) | done |
`;

const VALID_TICKET_01 = `# 01: First slice

**Status:** ready-for-agent
`;

const VALID_TICKET_02 = `# 02: Second slice

**Status:** done (2026-11-20, on branch t-02-second)
`;

describe('plan-check (pure analysis)', () => {
  it('returns no findings for a well-formed plan, allowing notes after the status word', () => {
    const findings = checkPlans({
      'demo/spec.md': VALID_SPEC,
      'demo/issues/01-first.md': VALID_TICKET_01,
      'demo/issues/02-second.md': VALID_TICKET_02,
    });
    assert.deepEqual(findings, []);
  });

  it('flags a ticket with no status line', () => {
    const findings = checkPlans({
      'demo/spec.md': VALID_SPEC,
      'demo/issues/01-first.md': '# 01: First slice\n\nNo status here.\n',
      'demo/issues/02-second.md': VALID_TICKET_02,
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, 'demo/issues/01-first.md');
    assert.equal(findings[0].rule, 'missing-status');
    assert.ok(findings[0].fix.length > 0);
  });

  it('flags an unknown status word in a ticket and in a spec table', () => {
    const badSpec = VALID_SPEC.replace('| done |', '| shipped |');
    const findings = checkPlans({
      'demo/spec.md': badSpec,
      'demo/issues/01-first.md': '# 01: First slice\n\n**Status:** bogus\n',
      'demo/issues/02-second.md': VALID_TICKET_02,
    });
    assert.equal(findings.length, 2);
    assert.equal(findings[0].file, 'demo/issues/01-first.md');
    assert.equal(findings[0].rule, 'unknown-status');
    assert.ok(findings[0].fix.length > 0);
    assert.equal(findings[1].file, 'demo/spec.md');
    assert.equal(findings[1].rule, 'unknown-status');
    assert.ok(findings[1].fix.length > 0);
  });

  it('flags a status mismatch between a ticket and its spec table row', () => {
    const findings = checkPlans({
      'demo/spec.md': VALID_SPEC,
      'demo/issues/01-first.md': '# 01: First slice\n\nStatus: needs-info\n',
      'demo/issues/02-second.md': VALID_TICKET_02,
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, 'demo/issues/01-first.md');
    assert.equal(findings[0].rule, 'status-mismatch');
    assert.ok(findings[0].fix.length > 0);
  });

  it('flags a ticket with no row in the spec table', () => {
    const findings = checkPlans({
      'demo/spec.md': VALID_SPEC,
      'demo/issues/01-first.md': VALID_TICKET_01,
      'demo/issues/02-second.md': VALID_TICKET_02,
      'demo/issues/03-extra.md': '# 03: Extra\n\n**Status:** needs-triage\n',
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, 'demo/issues/03-extra.md');
    assert.equal(findings[0].rule, 'missing-row');
    assert.ok(findings[0].fix.length > 0);
  });

  it('flags a spec table row whose ticket file does not exist', () => {
    const findings = checkPlans({
      'demo/spec.md': VALID_SPEC,
      'demo/issues/01-first.md': VALID_TICKET_01,
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, 'demo/spec.md');
    assert.equal(findings[0].rule, 'missing-ticket');
    assert.ok(findings[0].fix.length > 0);
  });
});

describe('plan-check open questions (pure analysis)', () => {
  const openTicket = (status, line = 'Open question (captain): Ship A or B? Recommend A.') =>
    `# 01: First slice\n\n**Status:** ${status}\n\n${line}\n`;
  const check = (ticketText) =>
    checkPlans({
      'demo/spec.md': VALID_SPEC.replace('| ready-for-agent |', '| needs-info |'),
      'demo/issues/01-first.md': ticketText,
      'demo/issues/02-second.md': VALID_TICKET_02,
    }).filter((f) => f.rule === 'open-question');

  it('flags an open question on a ready-for-agent ticket', () => {
    const findings = check(openTicket('ready-for-agent'));
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, 'demo/issues/01-first.md');
    assert.ok(findings[0].fix.length > 0);
  });

  it('flags an open question on a done ticket', () => {
    const findings = check(openTicket('done (2026-11-20, on branch t-01)'));
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, 'demo/issues/01-first.md');
  });

  it('does not flag an open question on a needs-info ticket', () => {
    assert.deepEqual(check(openTicket('needs-info')), []);
  });

  it('never flags an answered line', () => {
    const answered = 'Answered (captain, 2026-12-05): Ship A.';
    assert.deepEqual(check(openTicket('ready-for-agent', answered)), []);
    assert.deepEqual(check(openTicket('done (2026-12-05)', answered)), []);
  });

  it('recognises the indented, list-marked and bold starts', () => {
    for (const line of [
      '  Open question (captain): indented',
      '- Open question (captain): list dash',
      '* Open question (captain): list star',
      '1. Open question (captain): numbered',
      '**Open question (captain):** bold',
    ]) {
      assert.equal(check(openTicket('ready-for-agent', line)).length, 1, line);
    }
  });

  it('ignores a mid-sentence mention of the line', () => {
    const prose = 'The ticket says `Open question (captain):` in the middle of a sentence.';
    assert.deepEqual(check(openTicket('ready-for-agent', prose)), []);
  });
});

describe('check-plans CLI', () => {
  it('passes on this repo own docs/plans/ and exits zero', () => {
    const res = spawnSync(process.execPath, [CHECK_PLANS_CLI], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, /Plans OK/);
  });

  it('exits non-zero and prints file, rule and fix for each fault', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    try {
      mkdirSync(join(dir, 'docs', 'plans', 'demo', 'issues'), { recursive: true });
      writeFileSync(join(dir, 'docs', 'plans', 'demo', 'spec.md'), VALID_SPEC);
      writeFileSync(
        join(dir, 'docs', 'plans', 'demo', 'issues', '01-first.md'),
        '# 01: First\n\nNo status line\n',
      );
      const res = spawnSync(process.execPath, [CHECK_PLANS_CLI], {
        cwd: dir,
        encoding: 'utf8',
      });
      assert.notEqual(res.status, 0);
      assert.match(res.stdout, /demo\/issues\/01-first\.md/);
      assert.match(res.stdout, /missing-status/);
      assert.match(res.stdout, /Fix:/);
      assert.match(res.stdout, /missing-ticket/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('tracker docs and plan check (seam 1)', () => {
  it('installs tracker docs and plan check, passes on a valid plan, and fails on a planted bad ticket', () => {
    const repo = createScratchRepo();
    try {
      const install = runInstaller(repo.dir);
      assert.equal(install.status, 0, `stderr: ${install.stderr}`);

      assert.ok(existsSync(join(repo.dir, 'docs', 'agents', 'issue-tracker.md')));
      assert.ok(existsSync(join(repo.dir, 'docs', 'agents', 'triage-labels.md')));

      const checkScript = join(repo.dir, 'scripts', 'check-plans.mjs');
      mkdirSync(join(repo.dir, 'docs', 'plans', 'demo', 'issues'), { recursive: true });
      writeFileSync(join(repo.dir, 'docs', 'plans', 'demo', 'spec.md'), VALID_SPEC);
      writeFileSync(
        join(repo.dir, 'docs', 'plans', 'demo', 'issues', '01-first.md'),
        VALID_TICKET_01,
      );
      writeFileSync(
        join(repo.dir, 'docs', 'plans', 'demo', 'issues', '02-second.md'),
        VALID_TICKET_02,
      );

      const ok = spawnSync(process.execPath, [checkScript], {
        cwd: repo.dir,
        encoding: 'utf8',
      });
      assert.equal(ok.status, 0, `stdout: ${ok.stdout}\nstderr: ${ok.stderr}`);

      // Plant a bad ticket (status mismatch)
      writeFileSync(
        join(repo.dir, 'docs', 'plans', 'demo', 'issues', '01-first.md'),
        '# 01: First slice\n\n**Status:** needs-info\n',
      );

      const bad = spawnSync(process.execPath, [checkScript], {
        cwd: repo.dir,
        encoding: 'utf8',
      });
      assert.notEqual(bad.status, 0);
      assert.match(bad.stdout, /demo\/issues\/01-first\.md/);
      assert.match(bad.stdout, /status-mismatch/);
      assert.match(bad.stdout, /Fix:/);
    } finally {
      repo.cleanup();
    }
  });
});

const lane = (n, { status = 'ready-for-agent', blocked = 'None', owns, overlap }) =>
  `# ${n}: Slice\n\n**Blocked by:** ${blocked}\n${
    overlap === undefined ? '' : `\n**Overlap:** ${overlap}\n`
  }\n**Status:** ${status}\n\n**Owns (edit only these):** ${owns}\n\n- [ ] done\n`;

const planOf = (tickets) =>
  Object.fromEntries(
    Object.entries(tickets).map(([n, t]) => [`demo/issues/${n}-slice.md`, lane(n, t)]),
  );

describe('plan-check Owns overlap warning (pure analysis)', () => {
  it('warns on two open unordered tickets sharing an Owns path, naming both and the path', () => {
    const out = ownsOverlaps(
      planOf({
        '01': { owns: '`kit/a.mjs`, `test/a.test.mjs`' },
        '02': { owns: '`kit/a.mjs` (one line), new `test/b.test.mjs`' },
      }),
    );
    assert.equal(out.length, 1);
    assert.equal(out[0].plan, 'demo');
    assert.deepEqual([out[0].a, out[0].b], ['01', '02']);
    assert.deepEqual(out[0].paths, ['kit/a.mjs']);
    assert.match(out[0].message, /01/);
    assert.match(out[0].message, /02/);
    assert.match(out[0].message, /kit\/a\.mjs/);
  });

  it('counts new <path> entries as paths', () => {
    const out = ownsOverlaps(
      planOf({
        '01': { owns: 'new `test/x.test.mjs`' },
        '02': { owns: 'new `test/x.test.mjs`' },
      }),
    );
    assert.deepEqual(out[0].paths, ['test/x.test.mjs']);
  });

  it('gives no warning when tickets are ordered by Blocked by, directly or through a chain', () => {
    const direct = ownsOverlaps(
      planOf({ '01': { owns: '`kit/a.mjs`' }, '02': { blocked: '01', owns: '`kit/a.mjs`' } }),
    );
    assert.deepEqual(direct, []);
    const chain = ownsOverlaps(
      planOf({
        '01': { owns: '`kit/a.mjs`' },
        '02': { blocked: '01', owns: '`kit/b.mjs`' },
        '03': { blocked: '02 (after the rest)', owns: '`kit/a.mjs`' },
      }),
    );
    assert.deepEqual(chain, []);
  });

  it('reads "01 and 03" like "01, 03": the word "and" is never a plan name', () => {
    const edges = (blocked) =>
      ownsOverlaps(
        planOf({
          '01': { owns: '`kit/a.mjs`' },
          '03': { owns: '`kit/a.mjs`' },
          '04': { blocked, owns: '`kit/a.mjs`' },
        }),
      ).map((w) => [w.a, w.b]);
    assert.deepEqual(edges('01, 03'), [['01', '03']]);
    assert.deepEqual(edges('01 and 03'), [['01', '03']]);
    assert.deepEqual(edges('01, 03 and 10'), edges('01, 03'));
  });

  it('ignores done and wontfix tickets', () => {
    const out = ownsOverlaps(
      planOf({
        '01': { status: 'done (2026-12-01)', owns: '`kit/a.mjs`' },
        '02': { status: 'wontfix', owns: '`kit/a.mjs`' },
        '03': { owns: '`kit/a.mjs`' },
      }),
    );
    assert.deepEqual(out, []);
  });

  it('matches a directory path ending in / against files under it, but not siblings', () => {
    const out = ownsOverlaps(
      planOf({
        '01': { owns: '`kit/adapters/pi/`' },
        '02': { owns: 'new `kit/adapters/pi/adapter.json`' },
        '03': { owns: '`kit/adapters/pix.json`' },
      }),
    );
    assert.equal(out.length, 1);
    assert.deepEqual([out[0].a, out[0].b], ['01', '02']);
    assert.deepEqual(out[0].paths, ['kit/adapters/pi/adapter.json']);
  });

  it('ignores backticked words inside parenthetical notes and other features', () => {
    const out = ownsOverlaps({
      ...planOf({ '01': { owns: '`kit/a.mjs` (only the `{token}` guard)' } }),
      'other/issues/02-slice.md': lane('02', { blocked: 'demo 01', owns: '`kit/a.mjs`' }),
      'demo/issues/02-slice.md': lane('02', { blocked: 'crew-expansion 01', owns: '`{token}`' }),
    });
    assert.deepEqual(out, []);
  });

  it('does not add findings: checkPlans output is unchanged by an overlap', () => {
    const files = planOf({ '01': { owns: '`kit/a.mjs`' }, '02': { owns: '`kit/a.mjs`' } });
    assert.equal(ownsOverlaps(files).length, 1);
    assert.deepEqual(
      checkPlans(files).filter((f) => /overlap/.test(f.rule)),
      [],
    );
  });
});

describe('check-plans CLI Owns overlap warning', () => {
  it('prints the warning and still exits zero on an otherwise clean plan', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    try {
      const issues = join(dir, 'docs', 'plans', 'demo', 'issues');
      mkdirSync(issues, { recursive: true });
      writeFileSync(
        join(dir, 'docs', 'plans', 'demo', 'spec.md'),
        `# Demo\n\n| # | Ticket | Status |\n| - | ------ | ------ |\n| 01 | [A](issues/01-slice.md) | ready-for-agent |\n| 02 | [B](issues/02-slice.md) | ready-for-agent |\n`,
      );
      for (const n of ['01', '02']) {
        writeFileSync(join(issues, `${n}-slice.md`), lane(n, { owns: '`kit/a.mjs`' }));
      }
      const res = spawnSync(process.execPath, [CHECK_PLANS_CLI], { cwd: dir, encoding: 'utf8' });
      assert.equal(res.status, 0, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
      assert.match(res.stdout, /Warning/);
      assert.match(res.stdout, /01/);
      assert.match(res.stdout, /02/);
      assert.match(res.stdout, /kit\/a\.mjs/);
      assert.match(res.stdout, /Plans OK/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('plan-check cross-plan Owns overlap warning (pure analysis)', () => {
  it('warns once on two open tickets in different plans that share a path, naming both plans, tickets and the path', () => {
    const out = ownsOverlaps({
      'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`' }),
      'other/issues/02-slice.md': lane('02', { owns: '`kit/a.mjs`' }),
    });
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].plans, ['demo', 'other']);
    assert.deepEqual([out[0].a, out[0].b], ['01', '02']);
    assert.deepEqual(out[0].paths, ['kit/a.mjs']);
    assert.match(out[0].message, /demo/);
    assert.match(out[0].message, /other/);
    assert.match(out[0].message, /01/);
    assert.match(out[0].message, /02/);
    assert.match(out[0].message, /kit\/a\.mjs/);
  });

  it('gives no warning when a <plan> NN Blocked by ref orders the pair, in either direction', () => {
    const forward = ownsOverlaps({
      'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`' }),
      'other/issues/02-slice.md': lane('02', { blocked: 'demo 01', owns: '`kit/a.mjs`' }),
    });
    assert.deepEqual(forward, []);
    const backward = ownsOverlaps({
      'demo/issues/01-slice.md': lane('01', { blocked: 'other 02', owns: '`kit/a.mjs`' }),
      'other/issues/02-slice.md': lane('02', { owns: '`kit/a.mjs`' }),
    });
    assert.deepEqual(backward, []);
  });

  it('warns on a path listed after a note with brackets inside brackets (the shape of v1 45 with crew-habits 01)', () => {
    const out = ownsOverlaps({
      'v1/issues/45-quota.md': lane('45', {
        owns: '`kit/scripts/dispatch.mjs` (call the check; `--dry-run` reports it), `kit/scripts/dispatch-core.mjs` (a pure `verdict(reading, threshold)`), a new `kit/scripts/quota.mjs` (run the read (once)), `kit/docs/agents/dispatch.md` (a "Quota check" section).',
      }),
      'crew-habits/issues/01-wakes.md': lane('01', {
        owns: '`kit/scripts/await-relay.mjs`, `kit/docs/agents/dispatch.md` ("Waiting for a relayed line")',
      }),
    });
    assert.deepEqual(out.map((w) => [w.plans, w.a, w.b, w.paths]), [
      [['crew-habits', 'v1'], '01', '45', ['kit/docs/agents/dispatch.md']],
    ]);
  });

  it('reads no blocker out of a nested note in a Blocked by line', () => {
    const out = ownsOverlaps(
      planOf({
        '01': { owns: '`kit/a.mjs`' },
        '02': { blocked: '07 (it edits `run(x)` (twice), 01 too)', owns: '`kit/a.mjs`' },
      }),
    );
    assert.deepEqual(out.map((w) => [w.a, w.b]), [['01', '02']]);
  });

  it('says no Overlap line when neither ticket names the other', () => {
    const out = ownsOverlaps({
      'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`' }),
      'other/issues/02-slice.md': lane('02', { owns: '`kit/a.mjs`', overlap: 'None' }),
    });
    assert.equal(out.length, 1);
    assert.match(out[0].message, /no Overlap line/);
  });

  it('says Overlap line present when either ticket names the other', () => {
    const namedFromOther = ownsOverlaps({
      'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`' }),
      'other/issues/02-slice.md': lane('02', { owns: '`kit/a.mjs`', overlap: 'demo 01' }),
    });
    assert.equal(namedFromOther.length, 1);
    assert.match(namedFromOther[0].message, /Overlap line present/);
    const namedFromDemo = ownsOverlaps({
      'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`', overlap: 'other 02' }),
      'other/issues/02-slice.md': lane('02', { owns: '`kit/a.mjs`' }),
    });
    assert.equal(namedFromDemo.length, 1);
    assert.match(namedFromDemo[0].message, /Overlap line present/);
  });

  it('counts an Overlap line whose heading carries a parenthetical note', () => {
    const ticket = (n, overlap) =>
      `# ${n}: Slice\n\n**Blocked by:** None\n\n${overlap}\n\n**Status:** ready-for-agent\n\n**Owns (edit only these):** \`kit/a.mjs\`\n`;
    for (const overlap of [
      '**Overlap (other plans):** demo 01',
      '**Overlap (crew-visibility 05, adapter tests):** crew-visibility 05 and demo 01',
      '**Overlap (sequence, land first):** demo 01',
    ]) {
      const out = ownsOverlaps({
        'demo/issues/01-slice.md': ticket('01', '**Overlap:** none'),
        'other/issues/02-slice.md': ticket('02', overlap),
      });
      assert.equal(out.length, 1, overlap);
      assert.match(out[0].message, /Overlap line present/, overlap);
    }
  });

  it('reads every Overlap line, not just the first: a later line can name the other ticket', () => {
    const out = ownsOverlaps({
      'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`', overlap: 'None' }),
      'other/issues/02-slice.md': [
        '# 02: Slice\n\n**Blocked by:** None\n',
        '**Overlap (sequence, land first):** demo 05, 06\n',
        '**Overlap (other plans):** demo 01\n\n**Status:** ready-for-agent\n\n**Owns (edit only these):** `kit/a.mjs`\n',
      ].join('\n'),
    });
    assert.equal(out.length, 1);
    assert.match(out[0].message, /Overlap line present/);
  });

  it('does not read a bare number in an Overlap line as naming a ticket of another plan', () => {
    const out = ownsOverlaps({
      'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`', overlap: 'v1 02' }),
      'other/issues/02-slice.md': lane('02', { owns: '`kit/a.mjs`' }),
    });
    assert.equal(out.length, 1);
    assert.match(out[0].message, /no Overlap line/);
  });

  it('names a same-plan ticket by its number alone', () => {
    const out = ownsOverlaps(
      planOf({
        '01': { owns: '`kit/a.mjs`' },
        '02': { overlap: '01 after the rest', owns: '`kit/a.mjs`' },
      }),
    );
    assert.equal(out.length, 1);
    assert.match(out[0].message, /Overlap line present/);
  });

  it('names the branch in the warning when a branch plan shares a path, as one ticket', () => {
    const out = ownsOverlaps({
      tree: {
        'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`' }),
      },
      't-67': {
        'demo/issues/01-slice.md': lane('01', { owns: '`kit/a.mjs`' }),
        'other/issues/03-slice.md': lane('03', { owns: '`kit/a.mjs`' }),
      },
    });
    assert.equal(out.length, 1);
    assert.match(out[0].message, /t-67/);
    assert.match(out[0].message, /other/);
    assert.match(out[0].message, /03/);
  });
});

describe('plan-check test-outside-owns warning (pure analysis)', () => {
  it('warns once per ticket and file, naming the ticket, the file and the tests', () => {
    const files = planOf({ '01': { owns: '`kit/a.mjs`' } });
    const out = testOutsideOwns(files, {
      'test/a.test.mjs': "import { x } from '../../kit/scripts/a.mjs';",
      'test/b.test.mjs': "const p = 'kit/a.mjs';",
      'test/c.test.mjs': "const q = 'unrelated.mjs';",
    });
    assert.equal(out.length, 1);
    assert.equal(out[0].plan, 'demo');
    assert.equal(out[0].ticket, '01');
    assert.equal(out[0].file, 'kit/a.mjs');
    assert.deepEqual(out[0].tests, ['test/a.test.mjs', 'test/b.test.mjs']);
    assert.match(out[0].message, /01/);
    assert.match(out[0].message, /kit\/a\.mjs/);
    assert.match(out[0].message, /test\/a\.test\.mjs/);
    assert.match(out[0].message, /test\/b\.test\.mjs/);
  });

  it('is silent when the test file is in the same ticket Owns', () => {
    const files = planOf({ '01': { owns: '`kit/a.mjs`, `test/a.test.mjs`' } });
    const out = testOutsideOwns(files, { 'test/a.test.mjs': "'kit/a.mjs'" });
    assert.deepEqual(out, []);
  });

  it('is silent when the test file is in another open ticket Owns', () => {
    const files = planOf({
      '01': { owns: '`kit/a.mjs`' },
      '02': { owns: '`test/a.test.mjs`' },
    });
    const out = testOutsideOwns(files, { 'test/a.test.mjs': "'kit/a.mjs'" });
    assert.deepEqual(out, []);
  });

  it('is silent when there are no test files (no test/ folder)', () => {
    const files = planOf({ '01': { owns: '`kit/a.mjs`' } });
    assert.deepEqual(testOutsideOwns(files, {}), []);
  });

  it('matches a directory Owns by its path text only, never by an empty basename', () => {
    const files = planOf({ '01': { owns: '`kit/adapters/pi/`' } });
    const out = testOutsideOwns(files, {
      'test/a.test.mjs': "const q = 'kit/adapters/pix.json';",
      'test/b.test.mjs': "const p = 'kit/adapters/pi/adapter.json';",
    });
    assert.equal(out.length, 1);
    assert.equal(out[0].file, 'kit/adapters/pi/');
    assert.deepEqual(out[0].tests, ['test/b.test.mjs']);
  });

  it('does not warn for a file that is itself a test file', () => {
    const files = planOf({ '01': { owns: '`test/a.test.mjs`' } });
    const out = testOutsideOwns(files, { 'test/a.test.mjs': "'test/a.test.mjs'" });
    assert.deepEqual(out, []);
  });
});

describe('check-plans CLI branch plans (--branch, --open-plans) and test-outside-owns', () => {
  const gitRun = (dir, args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

  const initRepo = (dir) => {
    gitRun(dir, ['init', '-q']);
    gitRun(dir, ['config', 'user.email', 'test@example.com']);
    gitRun(dir, ['config', 'user.name', 'Test']);
  };

  const writePlan = (dir, plan, tickets) => {
    const issues = join(dir, 'docs', 'plans', plan, 'issues');
    mkdirSync(issues, { recursive: true });
    const rows = Object.entries(tickets)
      .map(([n, t]) => `| ${n} | [T${n}](issues/${n}-slice.md) | ${t.status ?? 'ready-for-agent'} |`)
      .join('\n');
    writeFileSync(
      join(dir, 'docs', 'plans', plan, 'spec.md'),
      `# ${plan}\n\n| # | Ticket | Status |\n| - | ------ | ------ |\n${rows}\n`,
    );
    for (const [n, t] of Object.entries(tickets)) {
      writeFileSync(join(issues, `${n}-slice.md`), lane(n, t));
    }
  };

  const commitAll = (dir, message) => {
    gitRun(dir, ['add', '-A']);
    gitRun(dir, ['commit', '-q', '-m', message]);
  };

  it('includes a branch named by --branch without checking it out, and names the branch in the warning', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    try {
      initRepo(dir);
      writePlan(dir, 'demo', { '01': { owns: '`kit/a.mjs`' } });
      commitAll(dir, 'base');
      const main = gitRun(dir, ['branch', '--show-current']);
      gitRun(dir, ['checkout', '-q', '-b', 'other-branch']);
      writePlan(dir, 'other', { '03': { owns: '`kit/a.mjs`' } });
      commitAll(dir, 'other plan');
      gitRun(dir, ['checkout', '-q', main]);

      const res = spawnSync(
        process.execPath,
        [CHECK_PLANS_CLI, dir, 'docs/plans', '--branch', 'other-branch'],
        { cwd: dir, encoding: 'utf8' },
      );
      assert.equal(res.status, 0, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
      assert.match(res.stdout, /Warning \[owns-overlap\]/);
      assert.match(res.stdout, /other-branch/);
      assert.match(res.stdout, /demo/);
      assert.match(res.stdout, /other/);
      assert.match(res.stdout, /01/);
      assert.match(res.stdout, /03/);
      assert.match(res.stdout, /kit\/a\.mjs/);
      assert.match(res.stdout, /Plans OK/);
      // The branch was never checked out: its plan folder is not on the tree, and HEAD is unchanged.
      assert.ok(!existsSync(join(dir, 'docs', 'plans', 'other')));
      assert.equal(gitRun(dir, ['branch', '--show-current']), main);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--open-plans includes unmerged branches with a plan folder off the tree, and skips merged and plan-less branches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    try {
      initRepo(dir);
      writePlan(dir, 'demo', { '01': { owns: '`kit/a.mjs`' } });
      commitAll(dir, 'base');
      const main = gitRun(dir, ['branch', '--show-current']);

      // An unmerged branch with a plan folder the tree does not have.
      gitRun(dir, ['checkout', '-q', '-b', 'feature-branch']);
      writePlan(dir, 'feature', { '01': { owns: '`kit/a.mjs`' } });
      commitAll(dir, 'feature plan');
      gitRun(dir, ['checkout', '-q', main]);

      // A branch that was merged, then had its plan folder removed from the tree.
      gitRun(dir, ['checkout', '-q', '-b', 'old-branch']);
      writePlan(dir, 'mplan', { '01': { owns: '`kit/b.mjs`' } });
      commitAll(dir, 'm plan');
      gitRun(dir, ['checkout', '-q', main]);
      gitRun(dir, ['merge', '-q', 'old-branch']);
      gitRun(dir, ['rm', '-r', '-q', 'docs/plans/mplan']);
      commitAll(dir, 'drop mplan');

      // A branch with no plan folder at all.
      gitRun(dir, ['checkout', '-q', '-b', 'plain-branch']);
      writeFileSync(join(dir, 'README.md'), '# plain\n');
      commitAll(dir, 'plain');
      gitRun(dir, ['checkout', '-q', main]);

      const res = spawnSync(process.execPath, [CHECK_PLANS_CLI, dir, 'docs/plans', '--open-plans'], {
        cwd: dir,
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
      assert.match(res.stdout, /Warning \[owns-overlap\]/);
      assert.match(res.stdout, /feature-branch/);
      assert.match(res.stdout, /feature/);
      assert.match(res.stdout, /kit\/a\.mjs/);
      // The merged branch's plan is off the tree but the branch is merged: it adds nothing.
      assert.ok(!/mplan|kit\/b\.mjs/.test(res.stdout));
      // A branch with no plan folder adds nothing.
      assert.ok(!/plain-branch/.test(res.stdout));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prints the test-outside-owns warning and still exits zero', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    try {
      writePlan(dir, 'demo', { '01': { owns: '`kit/a.mjs`' } });
      mkdirSync(join(dir, 'test'), { recursive: true });
      writeFileSync(join(dir, 'test', 'a.test.mjs'), "const p = 'kit/a.mjs';\n");
      initRepo(dir);
      gitRun(dir, ['add', '-A']);
      // Untracked files are not read (ticket 186).
      writeFileSync(join(dir, 'test', 'untracked.mjs'), "const p = 'kit/a.mjs';\n");
      const res = spawnSync(process.execPath, [CHECK_PLANS_CLI, dir], {
        cwd: dir,
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
      assert.match(res.stdout, /Warning \[test-outside-owns\]/);
      assert.match(res.stdout, /01/);
      assert.match(res.stdout, /kit\/a\.mjs/);
      assert.match(res.stdout, /test\/a\.test\.mjs/);
      assert.doesNotMatch(res.stdout, /untracked/);
      assert.match(res.stdout, /Plans OK/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips links and folders where a plan or test file is expected (ticket 186)', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writePlan(dir, 'demo', { '01': { owns: '`kit/a.mjs`' } });
    const plans = join(dir, 'docs/plans');
    mkdirSync(join(plans, 'demo/issues/notes.md'));
    symlinkSync('missing', join(plans, 'demo/issues/gone.md'));
    symlinkSync('loop.md', join(plans, 'demo/issues/loop.md'));
    // A link to a real ticket is still read.
    writeFileSync(join(dir, 'real.md'), '# 02: no status\n');
    symlinkSync('../../../../real.md', join(plans, 'demo/issues/02-linked.md'));
    mkdirSync(join(dir, 'test'));
    symlinkSync('../docs', join(dir, 'test/fixtures'));
    symlinkSync('missing', join(dir, 'test/broken'));
    initRepo(dir);
    gitRun(dir, ['add', '-A']);
    const res = spawnSync(process.execPath, [CHECK_PLANS_CLI, dir], { encoding: 'utf8' });
    assert.equal(res.stderr, '');
    assert.equal(res.status, 1);
    assert.match(res.stdout, /02-linked\.md \[missing-status\]/);
    assert.doesNotMatch(res.stdout, /notes\.md|gone\.md|loop\.md/);
    // Only a ticket or test file is skipped: any other plans path of the wrong kind breaks the check.
    const wrongKind = {
      'docs/plans': (at) => writeFileSync(at, 'a file\n'),
      'docs/plans/odd/issues': (at) => writeFileSync(at, 'a file\n'),
      'docs/plans/odd/spec.md': (at) => mkdirSync(at),
    };
    for (const [name, make] of Object.entries(wrongKind)) {
      const root = join(dir, name.replaceAll('/', '-'));
      mkdirSync(join(root, name, '..'), { recursive: true });
      make(join(root, name));
      const broken = spawnSync(process.execPath, [CHECK_PLANS_CLI, root], { encoding: 'utf8' });
      assert.equal(broken.status, 1, name);
      assert.match(broken.stderr, /ENOTDIR|EISDIR/, name);
      assert.doesNotMatch(broken.stdout, /^Plans/m, name);
    }
  });

  it('a warning lists a few files and counts the rest (ticket 186)', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const owned = Array.from({ length: 300 }, (_, i) => `\`own/f${i}.mjs\``).join(', ');
    writePlan(dir, 'demo', {
      '01': { owns: `\`kit/a.mjs\`, ${owned}` },
      '02': { owns: owned },
    });
    const ticket = join(dir, 'docs/plans/demo/issues/01-slice.md');
    writeFileSync(ticket, `${readFileSync(ticket, 'utf8')}\n- [ ] It prints "a shared, quoted name"\n`);
    mkdirSync(join(dir, 'test'));
    for (let i = 100; i < 400; i++) {
      writeFileSync(join(dir, `test/t${i}.mjs`), "'kit/a.mjs'; 'a shared, quoted name';\n");
    }
    initRepo(dir);
    gitRun(dir, ['add', '-A']);
    const res = spawnSync(process.execPath, [CHECK_PLANS_CLI, dir], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const five = 'test/t100.mjs, test/t101.mjs, test/t102.mjs, test/t103.mjs, test/t104.mjs and 295 more';
    assert.ok(res.stdout.includes(`owns kit/a.mjs, which the test files ${five} reference`), res.stdout);
    assert.ok(res.stdout.includes(`names "a shared, quoted name" in ${five} outside Owns`), res.stdout);
    assert.match(res.stdout, /both own (own\/f\d+\.mjs, ){4}own\/f\d+\.mjs and 295 more - /);
  });

  it('counts a file name with a comma and a space as one file (ticket 186)', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writePlan(dir, 'demo', { '01': { owns: '`kit/a.mjs`' } });
    const ticket = join(dir, 'docs/plans/demo/issues/01-slice.md');
    writeFileSync(ticket, `${readFileSync(ticket, 'utf8')}\n- [ ] It prints "sample shared text"\n`);
    mkdirSync(join(dir, 'texts'));
    const names = ['texts/1.txt', 'texts/2.txt', 'texts/3.txt', 'texts/4.txt', 'texts/5, more.txt'];
    for (const name of names) writeFileSync(join(dir, name), 'sample shared text\n');
    initRepo(dir);
    const warning = () => {
      gitRun(dir, ['add', '-A']);
      return spawnSync(process.execPath, [CHECK_PLANS_CLI, dir], { encoding: 'utf8' }).stdout;
    };
    const list = `names "sample shared text" in ${names.join(', ')}`;
    const five = warning();
    assert.ok(five.includes(`${list} outside Owns`), five);
    writeFileSync(join(dir, 'texts/6.txt'), 'sample shared text\n');
    const six = warning();
    assert.ok(six.includes(`${list} and 1 more outside Owns`), six);
  });

  it('reads only test/ for the test-file search and is silent when test/ is absent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-plans-'));
    try {
      writePlan(dir, 'demo', { '01': { owns: '`kit/a.mjs`' } });
      // A test-looking file outside test/ must not be read.
      writeFileSync(join(dir, 'a.test.mjs'), "const p = 'kit/a.mjs';\n");
      const res = spawnSync(process.execPath, [CHECK_PLANS_CLI, dir], {
        cwd: dir,
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
      assert.ok(!/test-outside-owns/.test(res.stdout));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const boxes = (body, owns = '`kit/b.mjs`', status) => ({
  'demo/issues/01-slice.md': lane('01', { owns, status }) + body,
});

it('warns once per tracked path outside Owns in boxes, Evidence and What to do', () => {
  const repo = { 'kit/a.mjs': '', 'kit/c.mjs': '', 'kit/d.mjs': '' };
  const body = [
    '- [ ] edit `kit/a.mjs` and `kit/new.mjs`',
    '- [x] see `kit/a.mjs:42`',
    '## Evidence (review)',
    'see `kit/d.mjs`',
    '## What to do',
    'edit `kit/c.mjs (one line)`',
  ].join('\n');
  const warnings = boxesOutsideOwns(boxes(body), repo);
  assert.deepEqual(warnings.map(w => w.file), ['kit/a.mjs', 'kit/c.mjs', 'kit/d.mjs']);
  assert.match(warnings[0].message, /demo.*ticket 01.*kit\/a\.mjs/);
  assert.deepEqual(boxesOutsideOwns(boxes(body, '`kit/a.mjs`, `kit/c.mjs`, `kit/d.mjs`'), repo), []);
});

it('ignores read-only paths, owned directories, commands, closed tickets and missing files', () => {
  const repo = { 'kit/a.mjs': 'npm test\nnode check.mjs\ngit status -s', 'src/b.mjs': '' };
  const body = [
    '- [x] `kit/a.mjs` (read only), `kit/a.mjs` (read-only), `src/b.mjs`',
    '- [ ] `npm test`, `node check.mjs`, "git status -s"',
    '## Evidence',
    '**Overlap:** `kit/a.mjs`',
    '## Notes',
    'see `kit/a.mjs`',
    '## Comments',
    '- [ ] `kit/a.mjs`',
  ].join('\n');
  assert.deepEqual(boxesOutsideOwns(boxes(body, '`src/`'), repo), []);
  assert.deepEqual(boxesOutsideOwns(boxes('- [ ] `kit/a.mjs`', '', 'done'), repo), []);
  assert.deepEqual(boxesOutsideOwns(boxes('- [ ] `kit/a.mjs`'), {}), []);
});

it('warns for quoted text only when every home is outside Owns', () => {
  const body = '- [ ] "refusal text" and `refusal text`, "short", "only in plans"';
  const repo = {
    'kit/x.mjs': 'the refusal text and short',
    'docs/plans/demo/spec.md': 'only in plans',
    'private/notes.md': 'only in plans',
  };
  const warnings = boxesOutsideOwns(boxes(body), repo);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /refusal text.*kit\/x\.mjs/);
  assert.deepEqual(boxesOutsideOwns(boxes(body, '`kit/x.mjs`'), repo), []);
  assert.deepEqual(boxesOutsideOwns(boxes(body), { ...repo, 'kit/b.mjs': 'refusal text' }), []);
});

const ticket80 = 'v1/issues/80-call-log-names-the-real-builder.md';
const repoGit = (...args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });

function beforeWidening(t) {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', '2d9a1d3^'], {
    cwd: REPO_ROOT,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    t.skip('History before 2d9a1d3 unavailable in this clone');
    return;
  }
  return repoGit('show', `2d9a1d3^:docs/plans/${ticket80}`);
}

it('replays ticket 80 before and after Owns widened at 2d9a1d3', t => {
  const before = beforeWidening(t);
  if (!before) return;
  const repo = {};
  for (const name of repoGit('ls-files', '-z').split('\0').filter(Boolean)) {
    const path = join(REPO_ROOT, name);
    if (existsSync(path) && lstatSync(path).isFile()) repo[name] = readFileSync(path, 'utf8');
  }
  const replay = text => boxesOutsideOwns({ [ticket80]: text }, repo).map(w => w.message).join('\n');
  assert.match(replay(before), /kit\/scripts\/dispatch\.mjs/);
  const after = repoGit('show', `2d9a1d3:docs/plans/${ticket80}`);
  assert.doesNotMatch(replay(after), /kit\/scripts\/(dispatch|land-decision)\.mjs/);
});

it('check-plans CLI warns on ticket 80 without failing a clean plan', t => {
  const before = beforeWidening(t);
  if (!before) return;
  const dir = mkdtempSync(join(tmpdir(), 'plan-80-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'docs/plans/v1/issues'), { recursive: true });
  writeFileSync(join(dir, 'docs/plans', ticket80), before);
  writeFileSync(join(dir, 'docs/plans/v1/spec.md'), `# v1

| # | Ticket | Status |
| - | ------ | ------ |
| 80 | [Builder](${ticket80.slice(3)}) | ready-for-agent |
`);
  mkdirSync(join(dir, 'kit/scripts'), { recursive: true });
  for (const name of ['dispatch.mjs', 'land.mjs', 'land-decision.mjs']) {
    const path = join('kit/scripts', name);
    writeFileSync(join(dir, path), readFileSync(join(REPO_ROOT, path)));
  }
  const check = () => execFileSync(process.execPath, [CHECK_PLANS_CLI, dir], { encoding: 'utf8' });
  assert.doesNotMatch(check(), /box-outside-owns/);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['add', 'kit/scripts/dispatch.mjs'], { cwd: dir });
  const output = check();
  assert.match(output, /Warning \[box-outside-owns\]: .*80.*kit\/scripts\/dispatch\.mjs/);
  assert.doesNotMatch(output, /kit\/scripts\/land\.mjs/);
  assert.match(output, /Plans OK/);
});

describe('the issue-tracker page ticket example', () => {
  const page = readFileSync(join(REPO_ROOT, 'kit', 'docs', 'agents', 'issue-tracker.md'), 'utf8');
  const example = page.match(/^## Ticket example\n[\s\S]*?^```markdown\n([\s\S]*?)^```$/m)?.[1];

  /** Run the check on a repo that tracks both files the example names. */
  const check = (t, ticket) => {
    const dir = mkdtempSync(join(tmpdir(), 'nakama-ticket-example-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const put = (name, text) => {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    };
    put('src/math.mjs', 'export const add = (a, b) => a + b;\n');
    put('test/math.test.mjs', "import { add } from '../src/math.mjs';\n");
    put('docs/plans/demo/spec.md', [
      '| # | Ticket | Status |',
      '| - | ------ | ------ |',
      '| 01 | [Multiply](issues/01-multiply.md) | ready-for-agent |',
      '',
    ].join('\n'));
    put('docs/plans/demo/issues/01-multiply.md', ticket);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['add', '.'], { cwd: dir });
    const res = spawnSync(process.execPath, [CHECK_PLANS_CLI, dir], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    return res.stdout;
  };

  it('passes the plan check with no warning', (t) => {
    assert.ok(example, 'the page must hold a ticket example');
    assert.equal(check(t, example), 'Plans OK\n');
  });

  it('draws box-outside-owns for both files once its Owns line is gone', (t) => {
    const out = check(t, example.replace(/^\*\*Owns.*\n/m, ''));
    assert.match(out, /\[box-outside-owns\]: .*src\/math\.mjs/);
    assert.match(out, /\[box-outside-owns\]: .*test\/math\.test\.mjs/);
  });
});
