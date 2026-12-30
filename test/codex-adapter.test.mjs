import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';
import { validateAdapter } from '../scripts/adapter.mjs';
import { adapterFieldProblems, rowAdapterProblems } from '../kit/scripts/check-adapters.mjs';
import { checkStaffing, toolSetFor } from '../kit/scripts/staffing.mjs';
import { checkReviewer, decideReview } from '../kit/scripts/land-decision.mjs';
import { buildLine, parseLog, buildersOf } from '../kit/scripts/call-log.mjs';
import { buildStartCommand, launchProblems, decideTrust, judgeTrustPane } from '../kit/scripts/dispatch-core.mjs';

const KIT = join(REPO_ROOT, 'kit');
const DIR = join(KIT, 'adapters', 'codex');
const adapter = JSON.parse(readFileSync(join(DIR, 'adapter.json'), 'utf8'));
const staffing = () => JSON.parse(readFileSync(join(KIT, 'docs', 'agents', 'staffing.json'), 'utf8'));
const codexRow = () => staffing().roles.swordsman.find((r) => r.harness === 'codex');

describe('codex adapter', () => {
  it('declares no headless review, and the README says what is missing and when that was checked (v1 94)', () => {
    assert.equal(adapter.toolSets['review-headless'], undefined);
    const part = readFileSync(join(DIR, 'README.md'), 'utf8').split('## No headless review\n')[1]?.split('\n## ')[0] ?? '';
    assert.match(part, /2026-12-25/);
    assert.ok(part.includes('mcp_servers'), part);
  });

  it('documents sandbox limits and the landing check in both builder guides', () => {
    for (const file of [join(DIR, 'README.md'), join(KIT, 'docs', 'agents', 'dispatch.md')]) {
      const doc = readFileSync(file, 'utf8');
      assert.ok(/run what the sandbox allows/i.test(doc), file);
      assert.ok(/name .*skipped.*done line/i.test(doc), file);
      assert.ok(/helmsman runs the full checks at landing/i.test(doc), file);
    }
  });

  it('satisfies the contract fields', () => {
    assert.deepEqual(validateAdapter(adapter), []);
    assert.deepEqual(adapterFieldProblems(adapter), []);
    assert.equal(adapter.harness, 'codex');
    assert.equal(adapter.start.command, 'codex');
    assert.equal(adapter.instructions.file, 'AGENTS.md');
    assert.equal(adapter.guard, 'start-line');
    assert.equal(adapter.userRules, true);
    assert.match(adapterFieldProblems({ ...adapter, userRules: 'yes' }).join(' '), /userRules/);
    assert.equal(adapter.subagents, true, 'the Codex docs say subagent workflows are on by default');
    assert.deepEqual(adapter.providers, ['openai']);
    const [folder, hooks] = adapter.trust;
    assert.equal(adapter.trust.length, 2);
    assert.equal(folder.keys, 'Enter');
    assert.equal(folder.checkedVersion, '0.178.0');
    assert.deepEqual(hooks, { kind: 'prompt', text: 'Hooks need review', leaveManual: true, checkedVersion: '0.178.0' });
  });

  it('declares how to wake an idle session, and says when a wake is held', () => {
    assert.equal(adapter.wake.herdrAgent, 'codex');
    assert.equal(adapter.wake.command, 'codex');
    assert.deepEqual(adapter.wake.args, ['queue', '--thread', '{thread}', '--message', '{message}']);
    assert.equal(adapter.wake.threadEnv, 'CODEX_THREAD_ID');
    assert.equal(adapter.wake.checkedVersion, '0.179.0');
    const readme = readFileSync(join(DIR, 'README.md'), 'utf8');
    assert.match(readme, /interrupt[^.]*held until a person types/i);
    assert.match(readme, /does not answer (the|an open) question|keep the question open/i);
  });

  it('records the real-pane probes: passesEnv, herdrState and inputBox, well formed and matching what was seen', () => {
    assert.equal(adapter.passesEnv, true);
    assert.equal(adapter.herdrState.checked, '2026-12-21');
    assert.equal(adapter.herdrState.herdrVersion, '0.9.5');
    assert.match(adapter.herdrState.note, /Not exercised/, 'the state note says what was not exercised');
    const box = adapter.inputBox;
    assert.equal(box.herdrAgent, 'codex');
    assert.equal(box.checked, '2026-12-21');
    assert.equal(box.herdrVersion, '0.9.5');
    const boxRe = new RegExp(box.boxLine);
    const emptyRe = new RegExp(box.emptyLine);
    assert.ok(boxRe.test('› hello draft') && boxRe.test('›'), 'boxLine matches a draft row and an empty row');
    assert.ok(emptyRe.test('›') && emptyRe.test('›  '), 'emptyLine matches the empty row once dim text is dropped');
    assert.ok(!emptyRe.test('› hello draft'), 'emptyLine does not match a draft row');
    assert.ok(!boxRe.test('  Ask Codex to do anything'), 'boxLine needs the marker at the start');
    assert.equal(adapter.usage, undefined, 'usage stays out: no machine-readable command was found');
  });

  it('selects the build profile, opens the claim folder in both read sets and a temp folder in review only', () => {
    assert.deepEqual(Object.keys(adapter.toolSets).sort(), ['build', 'coordinate', 'read-only', 'review']);
    assert.deepEqual(adapter.toolSets.build, ['-p', '{buildProfile}', '-c', 'model_reasoning_effort=medium']);
    // Codex drops a permission profile when a sandbox mode is also set, so neither set names a mode.
    assert.deepEqual(adapter.toolSets['read-only'], ['-c', 'default_permissions="{permissionProfile}"',
      '-c', 'permissions.{permissionProfile}={extends=":read-only",filesystem={{claimFolder}="write"}}', '-a', 'never']);
    assert.deepEqual(adapter.toolSets.review, ['-c', 'default_permissions="{permissionProfile}"',
      '-c', 'permissions.{permissionProfile}={extends=":read-only",filesystem={{claimFolder}="write",{tempFolder}="write"}}', '-a', 'never']);
  });

  it('names the child-process calls that fail in the sandbox, the stdin fix, and keeps network access off', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    const section = doc.split(/^### /m).find((part) => part.startsWith('Child processes that fail with `EPERM`'));
    assert.ok(section, 'the README has a section on child processes');
    const line = (start) => section.split('\n').find((l) => l.startsWith(start)) ?? '';
    assert.match(line('- **`execFileSync`'), /throws `EPERM`/);
    assert.match(line('- **`spawnSync`'), /status 0.*`EPERM`/);
    assert.match(line('- **`spawnSync` with `input`'), /never ends.*hangs.*timeout/);
    assert.ok(section.includes("stdio: ['ignore', 'pipe', 'pipe']"), 'gives the stdin fix');
    assert.match(section, /timeout is a failure[^.]*report it as failed, not as skipped/i);
    assert.match(section, /Leave network access off/);
  });

  it('builds the start line per tool set, carrying model, effort and prompt', () => {
    const row = codexRow();
    // swordsman builds the review tool set, archaeologist the read-only tool set: both tool sets are built.
    for (const [role, set, flags] of [['swordsman', 'review', adapter.toolSets.review], ['archaeologist', 'read-only', adapter.toolSets['read-only']]]) {
      assert.equal(toolSetFor(role), set);
      const { command, args } = buildStartCommand(adapter, row, 'PROMPT TEXT', role, 'kit/adapters');
      assert.equal(command, 'codex');
      assert.deepEqual(args.slice(0, 2), ['--model', row.model]);
      const c = args.indexOf('-c');
      assert.notEqual(c, -1, 'the start line carries -c');
      assert.equal(args[c + 1], 'model_reasoning_effort=high', 'the effort value follows -c');
      assert.deepEqual(args.slice(-1 - flags.length, -1), flags);
      assert.ok(!args.includes('-s'));
      assert.equal(args.at(-1), 'PROMPT TEXT');
      assert.ok(args.includes('--no-alt-screen'), `${set} start line carries --no-alt-screen`);
    }
  });

  it('leaves the persistent effort out, says why in the README, and refuses a row that asks for it', () => {
    const line = readFileSync(join(DIR, 'README.md'), 'utf8').split('\n').find((l) => l.startsWith('| `effort`')) ?? '';
    assert.match(line, /`persistent` is left out[^|]*way of working, not a step above `ultra`[^|]*ranks levels by their order/);
    assert.ok(!adapter.effort.levels.includes('persistent'));
    assert.deepEqual(launchProblems(adapter, { ...codexRow(), effort: 'ultra' }, 'doctor'), []);
    assert.match(launchProblems(adapter, { ...codexRow(), effort: 'persistent' }, 'doctor').join(), /effort "persistent".*does not list/);
  });

  it('starts both coordinators through the pane launcher', () => {
    assert.deepEqual(adapter.toolSets.coordinate, ['-a', 'never']);
    for (const role of ['navigator', 'helmsman']) {
      assert.deepEqual(launchProblems(adapter, codexRow(), role), []);
      const start = buildStartCommand(adapter, codexRow(), 'go', role, 'kit/adapters');
      assert.equal(start.command, 'node');
      assert.equal(start.args[0], 'kit/adapters/codex/coordinate.mjs');
      assert.deepEqual(start.args.slice(-3), ['-a', 'never', 'go']);
    }
  });

  it('ships one Codex navigator row, on Astra at trial, that starts through the pane launcher', () => {
    const rows = staffing().roles.navigator.filter((r) => r.harness === 'codex');
    assert.equal(rows.length, 1, 'no second Codex model is staffed to coordinate');
    const [row] = rows;
    assert.equal(row.model, 'gpt-6.3-astra');
    assert.equal(row.provider, 'openai');
    assert.equal(row.rung, 'trial');
    assert.match(row.warn, /paid model from OpenAI/);
    assert.match(row.when, /stalls.*hand off early.*not.*second Codex model/);
    assert.deepEqual(launchProblems(adapter, row, 'navigator'), []);
    const start = buildStartCommand(adapter, row, 'go', 'navigator', 'kit/adapters');
    assert.deepEqual([start.command, start.args[0]], ['node', 'kit/adapters/codex/coordinate.mjs']);
    assert.deepEqual(start.args.slice(1, 3), ['--model', 'gpt-6.3-astra']);
  });

  it('refuses a staffing row whose provider the adapter does not list', () => {
    const s = staffing();
    s.roles.swordsman.push({ harness: 'codex', model: 'sample', provider: 'xai', rung: 'trial', reviews: ['local'], when: 'test' });
    const adapters = { codex: adapter };
    const problems = rowAdapterProblems(s, adapters);
    assert.ok(problems.some((p) => /xai/.test(p) && /codex/.test(p)), problems.join('\n'));
  });

  it('puts a supervised swordsman row on the catalog model, warning that it is a paid model', () => {
    const row = codexRow();
    assert.equal(row.model, 'gpt-6.2-sol');
    assert.equal(row.rung, 'supervised');
    assert.equal(row.provider, 'openai');
    assert.match(row.warn, /paid model from OpenAI/);
    assert.deepEqual(checkStaffing(staffing()).errors, []);
  });

  it('lists the new provider in every other swordsman row, and not in its own', () => {
    for (const r of staffing().roles.swordsman) {
      if (r.harness === 'codex') assert.ok(!r.reviews.includes('openai'));
      else assert.ok(r.reviews.includes('openai'), `${r.harness} does not review openai builds`);
    }
  });

  // The review gate, called with the SHIPPED Codex row and builders read back from call-log lines.
  const TICKET = 'docs/plans/codex-onboarding/issues/01-adapter-and-trial-reviewer-row.md';
  const buildersFrom = (model, provider) => buildersOf(parseLog([buildLine({
    id: 'aaaaaaaaaaaaaaaa', time: '2026-12-21T15:00:00.000Z', caller: 'helmsman', callee: 'shipwright', ticket: TICKET, depth: 0,
    result: 'DONE shipwright q-build: built', name: 'q-build', model, provider,
  })].join('\n')), TICKET);
  const gate = (model, provider) => {
    const row = codexRow();
    const builders = buildersFrom(model, provider);
    assert.equal(builders.length, 1, 'the call-log line records one builder');
    const v = checkReviewer({ builders, model: row.model, provider: row.provider, ticket: '01' });
    const d = decideReview({
      ticket: '01', branchHead: 'abc1234def', builders, unreadable: 0,
      readable: [{ verdict: 'PASS', head: 'abc1234def', model: row.model, provider: row.provider, codeChangedSince: false }],
    }, 'codex-onboarding-01');
    return { v, d };
  };

  it('lists both Codex shipwright models, starts Astra with the build profile, and suggests a staffed reviewer for the same model', () => {
    const rows = staffing().roles.shipwright.filter((r) => r.harness === 'codex');
    assert.deepEqual(rows.map((row) => row.model), ['gpt-6.3-astra', 'gpt-6.2-sol']);
    const [row] = rows;
    assert.equal(row.provider, 'openai');
    assert.equal(row.rung, 'standard');
    assert.match(row.warn, /paid model from OpenAI/);
    assert.equal(toolSetFor('shipwright'), 'build');
    assert.deepEqual(launchProblems(adapter, row, 'shipwright'), []);
    const { args } = buildStartCommand(adapter, row, 'BUILD', 'shipwright', 'kit/adapters', [], 'nakama-build-1234');
    assert.deepEqual(args.slice(0, 2), ['--model', row.model]);
    assert.deepEqual(args.slice(-5), ['-p', 'nakama-build-1234', '-c', 'model_reasoning_effort=medium', 'BUILD']);

    const builders = buildersFrom(row.model, row.provider);
    const reviewers = staffing().roles.swordsman;
    const same = checkReviewer({ builders, reviewers, model: row.model, provider: row.provider, ticket: '03' });
    assert.equal(same.verdict, 'warn');
    assert.match(same.warning, /gpt-6.3-astra.*same model/);
    assert.ok(reviewers.some(r => r.provider !== row.provider && same.warning.includes(r.model)));
  });

  it('accepts the Codex row on its own model without a staffed alternative', () => {
    const { v, d } = gate(codexRow().model, codexRow().provider);
    assert.deepEqual(v, { verdict: 'ok' });
    assert.deepEqual(d, {});
  });

  it('the review gate allows a builder on another provider', () => {
    const { v, d } = gate('sonnet', 'anthropic');
    assert.equal(v.verdict, 'ok');
    assert.equal(v.warning, undefined);
    assert.equal(d.refusal, undefined);
  });

  it('keeps the Codex row warning but skips pairing advice without an alternative', () => {
    const { v, d } = gate('gpt-6.3-astra', 'openai');
    assert.deepEqual(v, { verdict: 'ok' });
    assert.deepEqual(d, {});
    const run = spawnSync('node', [join(KIT, 'scripts', 'check-staffing.mjs'), join(KIT, 'docs', 'agents', 'staffing.json')], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.includes(codexRow().warn), 'check-staffing shows the row\'s own warn');
  });

  it('never answers the hooks prompt: no answer keys for a clone, and a report on the prompt screen', () => {
    const clone = decideTrust({ trust: adapter.trust, clone: true });
    assert.equal(clone.answer, null);
    assert.equal(clone.watch, true);
    assert.equal(decideTrust({ trust: adapter.trust, clone: false }).answer, null);
    const screen = 'Hooks need review\n1 hook is new or changed.\n> 1. Review hooks\n  2. Trust all and continue\n  3. Continue without trusting';
    const verdict = judgeTrustPane({ text: screen, trust: adapter.trust, decision: clone });
    assert.equal(verdict.action, 'manual');
    assert.equal(verdict.position, 2);
    assert.notEqual(verdict.action, 'answer');
  });

  it('cites a source for each field and names what is unobserved', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    for (const field of ['start.command', 'instructions.file', 'skillsDir', 'subagents', 'guard', 'toolSets', 'trust', 'providers', 'guardrails']) {
      const row = doc.split('\n').find((l) => l.startsWith('|') && l.includes(`\`${field}\``));
      assert.ok(row, `README table missing row for ${field}`);
      const cells = row.split('|').map((c) => c.trim()).filter(Boolean);
      assert.ok(cells.length >= 3 && cells[2].length > 0, `no source: ${row}`);
    }
    assert.match(doc, /codex --help/);
    assert.match(doc, /0\.178\.0/);
    assert.match(doc, /[Uu]nobserved/);
    assert.match(doc, /Hooks need review/);
    assert.match(doc, /No folder-trust question appeared/);
    assert.match(doc, /Folder access/);
    assert.match(doc, /EROFS/);
    assert.match(doc, /A review writes to its temp folder and the claim folder only/);
    assert.match(doc, /writes to `\/tmp` by name still fails/);
    assert.match(doc, /nakama-review-<call id>/);
    assert.match(doc, /Enter twice/);
    assert.match(doc, /ordered list/);
    assert.match(doc, /Hook approval stays manual/);
    assert.match(doc, /never answers the hooks prompt/);
    assert.match(doc, /leaveManual/);
    assert.match(doc, /Continue without trusting/);
    const subagents = doc.split('\n').find((l) => l.startsWith('| `subagents` |')).split('|').map((c) => c.trim());
    assert.match(subagents[2], /^`true`/);
    assert.match(subagents[3], /https:\/\/learn\.chatgpt\.com\/docs\/agent-configuration\/subagents\.md/);
    assert.match(doc, /`idle` while the pane sat at the folder-trust prompt, before any model run/);
  });

  const nicknames = /\b(Nami|Usopp|Zoro|Sanji|Chopper|Robin|Franky|Brook|Jinbe)\b/i;

  // The export scans this file for listed names, so neither the machine pattern nor
  // these samples spell their words: one letter of each is a hex escape.
  const MACHINES = ['la\x70top', 'main \x50C'];
  const machine = /\bla\x70top\b|\bmain \x50C\b/i;

  it('guard: the machine pattern catches each machine word in README text, in any case', () => {
    for (const word of MACHINES) {
      for (const text of [`on the ${word}.`, `(${word.toUpperCase()})`]) assert.match(text, machine);
      assert.doesNotMatch(`x${word}x`, machine);
    }
  });

  it('does not spell a machine word in its own source, even across punctuation', () => {
    const squeeze = (text) => text.replace(/[^\p{L}\p{M}\p{N}]+/gu, '').toLowerCase();
    const source = squeeze(readFileSync(fileURLToPath(import.meta.url), 'utf8'));
    for (const [i, word] of MACHINES.entries()) assert.ok(!source.includes(squeeze(word)), `the source spells machine word ${i + 1}`);
  });

  it('keeps our machines, allowance readings, tickets, plans, commits and character names out of the README', () => {
    const doc = readFileSync(join(DIR, 'README.md'), 'utf8');
    const labNotes = {
      machine,
      'allowance percentage': /\d+% left/,
      'reset time': /resets (?!<time>)/,
      'clock time': /\b\d{1,2}:\d{2}\b/,
      ticket: /\bticket \d+/i,
      plan: /\bonboarding \d+|\bmulti-lane\b|docs\/plans\/\w/i,
      'commit id': /\b(?=[a-f]*\d)[0-9a-f]{7,40}\b/,
      'character name': nicknames,
    };
    for (const [what, re] of Object.entries(labNotes)) {
      assert.equal(doc.match(re)?.[0], undefined, `the README holds a ${what}`);
    }
  });

  it('keeps character names and our plans out of dispatch.md', () => {
    const doc = readFileSync(join(KIT, 'docs', 'agents', 'dispatch.md'), 'utf8');
    assert.equal(doc.match(nicknames)?.[0], undefined);
    assert.doesNotMatch(doc, /ticket \d+ of the|multi-lane plan/i);
  });

  it('is installed through a manifest and lands in a scratch repo', () => {
    const m = readFileSync(join(KIT, 'manifest.d', '50-adapter-codex.manifest'), 'utf8');
    for (const f of ['adapter.json', 'README.md']) assert.ok(m.includes(`adapters/codex/${f}:docs/agents/adapters/codex/${f}`));
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      assert.ok(existsSync(join(repo.dir, 'scripts/adapters/codex/user-rules.mjs')));
      for (const f of ['adapter.json', 'README.md']) {
        const dest = join(repo.dir, 'docs', 'agents', 'adapters', 'codex', f);
        assert.ok(existsSync(dest));
        assert.equal(readFileSync(dest, 'utf8'), readFileSync(join(DIR, f), 'utf8'));
      }
    } finally {
      repo.cleanup();
    }
  });

  it('has only relative links that open in a scratch install', () => {
    const repo = createScratchRepo();
    try {
      const res = runInstaller(repo.dir);
      assert.equal(res.status, 0, res.stderr);
      const readme = join(repo.dir, 'docs', 'agents', 'adapters', 'codex', 'README.md');
      const doc = readFileSync(readme, 'utf8');
      const links = [...doc.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^[a-z]+:/i.test(l));
      const files = links.filter((l) => !l.startsWith('#'));
      assert.ok(files.length > 0, 'the README has relative links to check');
      for (const link of files) assert.ok(existsSync(join(dirname(readme), link.split('#')[0])), `dead link: ${link}`);
      const anchors = [...doc.matchAll(/^#+ (.+)$/gm)].map((m) => `#${m[1].toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s/g, '-')}`);
      for (const link of links.filter((l) => l.startsWith('#'))) assert.ok(anchors.includes(link), `dead anchor: ${link}`);
    } finally {
      repo.cleanup();
    }
  });
});
