// v1 247: what the navigator skill points to, and dispatch.md's section on a run the navigator carries itself.
// The clone route runs dispatch, fetch-back, git and land for real in a scratch repo. Only Herdr and the harness are stand-ins.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDispatchArgs, validateDispatchArgs } from '../kit/scripts/dispatch-core.mjs';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

const KIT = join(REPO_ROOT, 'kit');
const read = (path) => readFileSync(join(KIT, path), 'utf8');
const skill = read('skills/navigator/SKILL.md');
const dispatchDoc = read('docs/agents/dispatch.md');
const HEADING = '## When the navigator runs the work\n';
const runs = dispatchDoc.includes(HEADING) ? dispatchDoc.split(HEADING)[1].split(/\n## /)[0] : '';
const part = (name) => runs.split(`### ${name}\n`)[1]?.split('\n### ')[0] ?? '';
const step = (n, text = skill.split('# One ticket')[0]) => text.split(`\n${n}. `)[1]?.split(/\n\d\. /)[0] ?? '';
const codeLines = (text) => [...text.matchAll(/^ *```bash\n([\s\S]*?)^ *```/gm)].flatMap((m) => m[1].trim().split('\n').map((l) => l.trim()));
const wordsOf = (command) => [...command.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);

describe('the skill keeps the navigator small', () => {
  const reading = skill.split('\n').find((line) => line.startsWith('**Reading:**')) ?? '';

  it('rule 1: a helper that only reads takes panes, logs and long reports, with a fallback for no subagents', () => {
    assert.match(reading, /give panes, logs and long reports to a helper: a subagent that only reads,.*answers in a few lines/);
    assert.match(reading, /With no subagents, read it yourself, only what the step needs/);
  });

  it('rule 2: two or more tickets always go to a helmsman, and the page it names holds the start command', () => {
    assert.match(skill, /Two or more tickets always go to a helmsman: after the price and the captain's yes .*"Starting a helmsman"/);
    const start = part('Starting a helmsman');
    assert.equal(codeLines(start).length, 1);
    assert.match(codeLines(start)[0], /dispatch\.mjs helmsman /);
    assert.match(start, /If no helmsman row can start, tell the captain\. Run the tickets yourself, one at a time, only on their yes\./);
  });

  it('rule 3: the short lookup, the one-file edit, the decisions, the price and the captain stay with the navigator', () => {
    assert.match(reading, /Keep for yourself one short lookup or one-file edit, the decisions, the price and the talk with the captain/);
  });

  it('rule 4: a helper does steps 2 and 3 with evidence, and the report still starts, stops and lands nothing', () => {
    assert.match(step(1), /point a helper at steps 2 and 3 of this page and wait/);
    assert.match(step(1), /any waiting prompt first, each claim with its evidence, the unknowns/);
    assert.match(reading, /Verify a claim yourself before you act on it/);
    assert.match(step(5), /Do not start any crew, stop panes or land work during this report\. The one exception is a reading helper\./);
    assert.match(step(5), /act on it only after the order/);
  });

  it('a fix prompt takes only a path, and the second review carries a brief', () => {
    const lines = codeLines(skill);
    assert.deepEqual(lines.filter((l) => l.startsWith('herdr agent prompt')), ['herdr agent prompt <agent> "<path to the findings>"']);
    const reviews = lines.filter((l) => l.includes('dispatch.mjs swordsman'));
    assert.equal(reviews.length, 2);
    assert.doesNotMatch(reviews[0], /--brief/);
    assert.match(reviews[1], / --brief <brief>$/);
  });
});

it('every heading the skill names in quotes exists in the page it names', () => {
  const prose = skill.replace(/^ *```bash\n[\s\S]*?^ *```/gm, '');
  const headings = (text) => [...text.matchAll(/^#+ (.+)$/gm)].map((m) => m[1]);
  const seen = [];
  for (const [, name, after] of prose.matchAll(/"([^"]+)"([^"\n]*)/g)) {
    seen.push(name);
    // "Fix rounds" and "Out of rounds" are bold rules in the roles README, the page the step before names, not headings.
    if (/^ (in that README|there)\./.test(after)) {
      assert.match(read('docs/agents/roles/README.md'), new RegExp(`^- \\*\\*${name}[:.]`, 'm'), name);
      continue;
    }
    const page = after.match(/^ in `docs\/agents\/([^`]+)`/)?.[1] ?? 'dispatch.md';
    assert.ok(headings(read(`docs/agents/${page}`)).includes(name), `${page} has no heading "${name}"`);
  }
  assert.deepEqual(seen.sort(), ['A refused build start', 'Ending a navigator session', 'Fix rounds', 'No done line',
    'Out of rounds', 'Starting a helmsman', 'Taking over as navigator', 'Trust prompts']);
});

it('every flag in the dispatch lines of the skill and the section passes the script\'s own parser', () => {
  const lines = [...codeLines(skill), ...codeLines(runs)].filter((l) => l.includes('/dispatch.mjs '));
  assert.equal(lines.length, 6);
  for (const line of lines) {
    const args = parseDispatchArgs(wordsOf(line.replace('<id>', 'w1').replace('<agent>', 'fe60-builder')).slice(2));
    assert.deepEqual(args.unknown, [], line);
    assert.deepEqual(validateDispatchArgs(args), [], line);
  }
});

describe('dispatch.md: when the navigator runs the work', () => {
  it('comes right after Watching', () => {
    const order = [...dispatchDoc.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    assert.equal(order[order.indexOf('Watching') + 1], 'When the navigator runs the work');
  });

  it('No done line covers the five cases', () => {
    const cases = [...part('No done line').matchAll(/^- \*\*(.+?):?\*\*:? (.+)$/gm)].map((m) => [m[1], m[2]]);
    assert.deepEqual(cases.map(([name]) => name), ['It shows a prompt', 'It is working', 'It is idle', 'The agent is gone', 'A helmsman is gone']);
    const [prompt, working, idle, gone, helmsman] = cases.map(([, text]) => text);
    assert.match(prompt, /tell the captain before anything else/);
    assert.match(working, /wait again/);
    assert.match(idle, /read it once more.*prompt it once for its done line/);
    assert.match(gone, /log `NEEDS <role> <name>: pane lost`.*same `--cwd` and no `--worktree`/);
    assert.match(helmsman, /tell the captain.*leave its crew running/);
  });

  it('neither page tells the navigator to stop a helmsman or crew member', () => {
    assert.ok(runs, 'the section is there');
    for (const text of [skill, runs]) {
      for (const sentence of text.split(/(?<=[.:;])\s+/)) {
        if (/^Do not /.test(sentence)) continue;
        assert.doesNotMatch(sentence, /\b(stop|kill|close|interrupt|end)\b[^.]*\b(helmsman|crew|shipwright|swordsman|sniper|agent|panes?)\b/i);
      }
      for (const [, verb] of text.matchAll(/\bherdr (?:--machine <label> )?agent (\S+?)[`\s]/g)) {
        assert.ok(['list', 'read', 'wait', 'prompt', '...'].includes(verb), `herdr agent ${verb}`);
      }
      assert.doesNotMatch(text, /herdr (?:--machine <label> )?(?:pane|tab|workspace)\b/);
    }
  });

  it('the new text names no harness', () => {
    assert.ok(runs, 'the section is there');
    const adapters = readdirSync(join(KIT, 'adapters'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    assert.ok(adapters.length > 1);
    for (const folder of adapters) {
      const { name } = JSON.parse(read(`adapters/${folder}/adapter.json`));
      for (const word of [folder, folder.split('-')[0], name]) {
        for (const text of [skill, runs]) assert.doesNotMatch(text, new RegExp(`\\b${word}\\b`, 'i'));
      }
    }
  });
});

it('the wake row no longer says that the navigator runs await-relay', () => {
  const row = read('adapters/claude-code/README.md').split('\n').find((l) => l.startsWith('| `wake` |'));
  assert.doesNotMatch(row, /navigator (keeps running|runs) `await-relay`/);
  assert.match(row, /A session that starts crew as the captain runs `await-relay` in the background\./);
  assert.match(row, /A navigator that passes `--caller navigator` waits with `herdr agent wait` instead/);
});

const env = (extra = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|HERDR_|NAKAMA_|DISPATCH_|LAND_|FETCH_BACK_)/.test(k))), ...extra,
});
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: env() }).trim();
const TICKET = 'docs/plans/feat/issues/60-thing.md';

// `builder` is a harness whose builds need a fresh clone. The stand-in Herdr answers a tab and otherwise nothing.
function fixture({ cloneLimits = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'nakama-runs-')));
  const work = join(base, 'work');
  git(base, 'init', '-q', '--bare', 'remote.git');
  git(join(base, 'remote.git'), 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(base, 'init', '-q', work);
  git(work, 'remote', 'add', 'origin', join(base, 'remote.git'));
  git(work, 'config', 'user.name', 'Test');
  git(work, 'config', 'user.email', 'test@example.com');
  git(work, 'checkout', '-q', '-B', 'main');
  const row = (harness, provider) => ({ harness, model: `${harness}-1`, provider, rung: 'standard', when: 'x' });
  const roles = Object.fromEntries(['navigator', 'helmsman', 'sniper', 'musician', 'doctor', 'archaeologist', 'cook'].map((r) => [r, [row('plain', 'maker-a')]]));
  roles.shipwright = [row('builder', 'maker-b')];
  roles.swordsman = [{ ...row('plain', 'maker-a'), reviews: ['maker-b'] }];
  const adapter = (harness, provider, extra) => {
    mkdirSync(join(work, 'docs/agents/adapters', harness), { recursive: true });
    writeFileSync(join(work, 'docs/agents/adapters', harness, 'adapter.json'), JSON.stringify({ harness, name: harness, subagents: false, start: { command: 'node', args: ['--model', '{model}', '{prompt}'] }, instructions: { file: 'AGENTS.md' }, skillsDir: `.${harness}/skills`, guard: 'hooks', trust: { kind: 'none', checkedVersion: '1.0.0' }, providers: [provider], ...extra }));
  };
  adapter('plain', 'maker-a');
  adapter('builder', 'maker-b', { cloneLimits });
  mkdirSync(join(work, 'docs/plans/feat/issues'), { recursive: true });
  writeFileSync(join(work, 'docs/agents/staffing.json'), JSON.stringify({ roles, calls: { navigator: ['helmsman', 'shipwright', 'swordsman'] } }));
  writeFileSync(join(work, '.nakama.conf'), 'check_command=true\nmain_branch=main\n');
  writeFileSync(join(work, TICKET), '# 60\n\n**Status:** ready-for-agent\n\n## Comments\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'push', '-q', 'origin', 'main');
  const bin = join(base, 'herdr.mjs');
  writeFileSync(bin, `#!/usr/bin/env node
const step = process.argv.slice(2, 4).join(' ');
console.log(JSON.stringify({ result: step === 'tab create' ? { tab: { tab_id: 'w1:t7' }, root_pane: { pane_id: 'w1:p7' } } : { panes: [], agents: [] } }));
`);
  chmodSync(bin, 0o755);
  const vars = env({ HOME: base, HERDR_WORKSPACE_ID: 'w1', DISPATCH_REPO_ROOT: work, DISPATCH_HERDR: bin, DISPATCH_AGENT_WAIT_MS: '200', LAND_REPO_ROOT: work });
  // Runs one line as a page or a refusal prints it, blanks filled in, from the main checkout. The kit's scripts stand in for
  // the installed `scripts/`.
  const sh = (line, blanks = {}) => {
    let text = line.replaceAll('<root>/scripts', join(KIT, 'scripts')).replace(/^node scripts\//, `node ${join(KIT, 'scripts')}/`);
    for (const [blank, value] of Object.entries(blanks)) text = text.replaceAll(`<${blank}>`, value);
    assert.doesNotMatch(text, /<[a-z]/i, `a blank was left in: ${text}`);
    return spawnSync('sh', ['-c', text], { cwd: work, encoding: 'utf8', env: vars });
  };
  const ok = (line, blanks) => {
    const r = sh(line, blanks);
    assert.equal(r.status, 0, `${line}\n${r.stderr}${r.stdout}`);
    return r;
  };
  return { base, work, sh, ok, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}
const only = (lines, word) => {
  const found = lines.filter((l) => l.includes(word));
  assert.equal(found.length, 1, `one line with "${word}"`);
  return found[0];
};

// The agent name a start printed: what `<agent>` stands for on the page.
const agentOf = (run) => {
  const name = run.stdout.match(/, agent ([\w-]+)\) in pane/)?.[1];
  assert.ok(name, run.stdout);
  return name;
};

it('Starting a helmsman: the page\'s line starts one, and its name keeps the wave apart', () => {
  const f = fixture();
  try {
    const brief = join(f.work, '.git/briefs/wave-east-helmsman.md');
    mkdirSync(join(f.work, '.git/briefs'), { recursive: true });
    writeFileSync(brief, 'You are the helmsman.\n');
    const r = f.ok(`${codeLines(part('Starting a helmsman'))[0]} --dry-run`, { brief, id: 'east' });
    const plan = JSON.parse(r.stdout);
    assert.match(plan.agent, /^east-/);
    assert.equal(plan.tab, 'east · helm');
    assert.equal(plan.brief, brief);
  } finally { f.cleanup(); }
});

it('A refused build start: the clone route lands a branch after one FAIL and one fix', () => {
  const f = fixture();
  try {
    const page = codeLines(skill);
    const refused = part('A refused build start');
    const blanks = { ticket: TICKET, folder: join(f.base, 'review'), NN: '60' };

    // The skill's own build line is refused and prints the command to run instead.
    const no = f.sh(only(page, 'dispatch.mjs shipwright'), { ...blanks, branch: 'v1-60' });
    assert.notEqual(no.status, 0);
    const printed = no.stderr.match(/Run (node .+)$/m)?.[1];
    assert.ok(printed, no.stderr);
    const builder = agentOf(f.ok(printed));
    const clone = printed.match(/--cwd (\S+)/)[1];
    assert.ok(existsSync(join(clone, '.git')));

    // The builder's work, in the clone.
    git(clone, 'config', 'user.name', 'Test');
    git(clone, 'config', 'user.email', 'test@example.com');
    git(clone, 'checkout', '-q', '-b', 'built');
    const commit = (cwd, file, text, message) => {
      appendFileSync(join(cwd, file), text);
      git(cwd, 'add', '.');
      git(cwd, 'commit', '-q', '-m', message);
    };
    commit(clone, 'thing.txt', 'broken\n', '60 build');
    const logBuild = only(page, '--log-result <ticket> shipwright');
    f.ok(logBuild, { ...blanks, agent: builder, 'done line': 'DONE shipwright ticket-60: built' });

    // The page's fetch-back and worktree lines.
    const [fetchBack, addFolder, ...rest] = codeLines(refused);
    assert.deepEqual(rest, []);
    f.ok(fetchBack, { ...blanks, clone });
    f.ok(addFolder, blanks);
    const branch = '60-clone-1';
    assert.equal(git(blanks.folder, 'branch', '--show-current'), branch);

    const [review, reviewAgain] = page.filter((l) => l.includes('dispatch.mjs swordsman'));
    const logReview = only(page, '--log-result <ticket> swordsman');
    const head = () => git(blanks.folder, 'rev-parse', '--short', 'HEAD');
    const reviewer = agentOf(f.ok(review, blanks));
    const first = head();
    f.ok(logReview, { ...blanks, agent: reviewer, 'done line': `DONE swordsman ticket-60: FAIL ${first}: 1` });
    const land = only(page, 'land.mjs');
    assert.notEqual(f.sh(land, { ...blanks, branch }).status, 0, 'a FAIL does not land');

    // The dated line and the fix are both committed in the clone, then pulled with the page's own line.
    commit(clone, TICKET, '2026-12-23: fix round 1.\n', '60 fix round 1');
    commit(clone, 'thing.txt', 'fixed\n', '60 fix');
    f.ok(logBuild, { ...blanks, agent: builder, 'done line': 'DONE shipwright ticket-60: fixed' });
    const pull = refused.match(/`(git -C <folder> pull [^`]+)`/)?.[1];
    assert.ok(pull, 'the page has the pull line');
    f.ok(pull, { ...blanks, clone, 'branch in the clone': 'built' });
    assert.equal(git(blanks.folder, 'rev-parse', 'HEAD'), git(clone, 'rev-parse', 'HEAD'));

    const brief = join(f.base, 'again.md');
    writeFileSync(brief, `Re-review. Earlier head: ${first}.\n`);
    const second = agentOf(f.ok(reviewAgain, { ...blanks, brief }));
    assert.notEqual(second, reviewer);
    f.ok(logReview, { ...blanks, agent: second, 'done line': `DONE swordsman ticket-60: PASS ${head()} since ${first}` });

    const ticket = join(blanks.folder, TICKET);
    writeFileSync(ticket, readFileSync(ticket, 'utf8').replace('ready-for-agent', 'done'));
    git(blanks.folder, 'commit', '-qam', '60 done');
    f.ok(land, { ...blanks, branch });
    assert.equal(git(f.work, 'show', 'main:thing.txt'), 'broken\nfixed');
    assert.match(git(f.work, 'show', `main:${TICKET}`), /Status:\*\* done[\s\S]*fix round 1/);
  } finally { f.cleanup(); }
});

it('No done line: a builder lost twice and rebuilt in the same folder has every result logged, its fix round included', () => {
  const f = fixture({ cloneLimits: false });
  try {
    assert.match(runs, /Log every result with `--name <agent>`, the agent name `dispatch` printed for that call/);
    const page = codeLines(skill);
    const blanks = { ticket: TICKET, folder: join(f.base, 'build'), branch: 'v1-60' };
    const build = only(page, 'dispatch.mjs shipwright');
    const logBuild = only(page, '--log-result <ticket> shipwright');
    const lost = part('No done line').match(/log `(NEEDS [^`]+)`/)[1].replace('<role>', 'shipwright').replace('<name>', 'ticket-60');
    // The page: the same --cwd and no --worktree.
    const again = build.replace(' --worktree <branch>', '');
    const agents = [];
    const log = (line) => f.ok(logBuild, { ...blanks, agent: agents.at(-1), 'done line': line });
    agents.push(agentOf(f.ok(build, blanks)));
    log(lost);
    agents.push(agentOf(f.ok(again, blanks)));
    log(lost);
    agents.push(agentOf(f.ok(again, blanks)));
    log('DONE shipwright ticket-60: built');
    log('DONE shipwright ticket-60: fixed');
    assert.equal(new Set(agents).size, 3);

    const lines = readFileSync(join(f.work, '.git/calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const starts = agents.map((agent) => lines.find((l) => l.result === null && l.agent === agent).id);
    const results = lines.filter((l) => l.result !== null);
    assert.deepEqual(results.map((l) => l.result), [lost, lost, 'DONE shipwright ticket-60: built', 'DONE shipwright ticket-60: fixed']);
    assert.deepEqual(results.slice(0, 3).map((l) => l.id), starts, 'each result closes its own call');
  } finally { f.cleanup(); }
});
