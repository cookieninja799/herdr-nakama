import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, mkdirSync, mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO_ROOT, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// Ticket 29: six role cards with one section structure, shared guardrails once in the
// roles README, no harness named, no character nicknames, installed through a manifest.
const ROLE_DIR = 'docs/agents/roles';
const HARNESS_WORDS = /\b(claude|grok|cursor|codex|hermes|agy|antigravity|gemini|opencode)\b/i;
// Not \b: an underscore or a digit beside a name does not hide it.
const NICKNAMES = /(?<![a-z])(Luffy|Nami|Zoro|Usopp|Sanji|Franky|Robin|Chopper|Brook|Jinbe)(?![a-z])/i;
// Former defaults, kept as test data.
const CARD_NICKNAMES = { navigator: 'Nami', sniper: 'Usopp', swordsman: 'Zoro', cook: 'Sanji', doctor: 'Chopper', archaeologist: 'Robin', shipwright: 'Franky', musician: 'Brook', helmsman: 'Jinbe' };

const kitPath = (f) => join(REPO_ROOT, 'kit', ROLE_DIR, f);
const read = (f) => readFileSync(kitPath(f), 'utf8');

// Cards and brief templates are discovered from a roles folder, so a new card needs no edit here.
const discover = (dir) => ({
  roles: readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md').map((f) => f.slice(0, -3)).sort(),
  briefs: existsSync(join(dir, 'briefs')) ? readdirSync(join(dir, 'briefs')).sort().map((f) => `briefs/${f}`) : [],
});
const { roles: ROLES, briefs: BRIEFS } = discover(join(REPO_ROOT, 'kit', ROLE_DIR));

// Each line under kit/ and in the glossary that holds a character name.
const strayNames = (root) => {
  const kit = readdirSync(join(root, 'kit'), { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name).slice(root.length + 1));
  return [...kit, 'GLOSSARY.md'].flatMap((rel) => {
    return readFileSync(join(root, rel), 'utf8').split('\n')
      .flatMap((l, i) => (NICKNAMES.test(l) ? [`${rel}:${i + 1}`] : []));
  });
};
const sections = (text) => text.split('\n').filter((l) => l.startsWith('## ')).map((l) => l.slice(3));

describe('role cards (ticket 29)', () => {
  it('discovers the v1 cards and briefs from the roles folder', () => {
    for (const r of ['navigator', 'swordsman', 'sniper', 'cook', 'doctor', 'archaeologist']) {
      assert.ok(ROLES.includes(r), `not discovered: ${r}`);
    }
    for (const b of ['briefs/sniper.md', 'briefs/swordsman.md']) assert.ok(BRIEFS.includes(b), `not discovered: ${b}`);
  });

  it('discovery picks up a card added to a scratch copy of the roles folder', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'roles-'));
    try {
      cpSync(kitPath(''), tmp, { recursive: true });
      writeFileSync(join(tmp, 'newrole.md'), read('cook.md').replaceAll('cook', 'newrole'));
      const found = discover(tmp);
      assert.ok(found.roles.includes('newrole'));
      assert.deepEqual(sections(readFileSync(join(tmp, 'newrole.md'), 'utf8')), sections(read('navigator.md')));
      assert.match(readFileSync(join(tmp, 'newrole.md'), 'utf8'), /DONE newrole <name>: /);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('has a card per v1 role with the same section structure', () => {
    const structures = ROLES.map((r) => {
      assert.ok(existsSync(kitPath(`${r}.md`)), `missing card: ${r}.md`);
      return sections(read(`${r}.md`));
    });
    assert.ok(structures[0].length > 0);
    for (let i = 1; i < ROLES.length; i++) {
      assert.deepEqual(structures[i], structures[0], `${ROLES[i]} sections differ from ${ROLES[0]}`);
    }
  });

  it('every card ends its report with a DONE or NEEDS line for its role', () => {
    for (const r of ROLES) {
      const text = read(`${r}.md`);
      // The swordsman's done line is the verdict and the reviewed head, which `land` reads (ticket 33).
      if (r === 'swordsman') {
        assert.match(text, /^DONE swordsman <name>: PASS <sha>$/m, 'swordsman has no PASS line');
        assert.match(text, /^DONE swordsman <name>: FAIL <sha>: /m, 'swordsman has no FAIL line');
      } else assert.match(text, new RegExp(`DONE ${r} <name>: `), `${r} has no DONE line`);
      assert.match(text, new RegExp(`NEEDS ${r} <name>: `), `${r} has no NEEDS line`);
    }
  });

  it('the roles README holds the shared guardrails once and cards do not repeat them', () => {
    const readme = read('README.md');
    assert.match(readme, /^## Guardrails$/m);
    assert.match(readme, /^## Shared rules$/m);
    for (const r of ROLES) {
      const text = read(`${r}.md`);
      assert.doesNotMatch(text, /^## (Guardrails|Shared rules|The done line)$/m, `${r} restates a shared section`);
    }
  });

  it('states the sandbox rule once for all build roles without naming a harness', () => {
    const rules = read('README.md').split('## Shared rules\n')[1].split('\n## ')[0];
    const lines = rules.split('\n').filter(line => line.includes('Run what the sandbox allows'));
    assert.equal(lines.length, 1);
    const [rule] = lines;
    assert.ok(rules.split('A card points here for these too.')[1]?.includes(rule));
    assert.doesNotMatch(rule, HARNESS_WORDS);
    assert.match(rule, /build.*do not ask to run anything outside it.*each skipped check.*why.*done line/);
    assert.match(rule, /commit hook cannot run.*staged.*done line.*never skip the hook/i);
    assert.match(rule, /caller runs the skipped checks.*`land` runs the configured check command/i);
  });

  it('ships nine titled cards without nicknames and no harness names in role docs', () => {
    assert.deepEqual(ROLES, Object.keys(CARD_NICKNAMES).sort());
    for (const role of ROLES) assert.match(read(`${role}.md`), /^# /);
    for (const f of [...ROLES.map(r => `${r}.md`), 'README.md', ...BRIEFS]) {
      assert.doesNotMatch(read(f), HARNESS_WORDS, f);
      assert.doesNotMatch(read(f), /^Nickname:/m, f);
    }
    assert.deepEqual(strayNames(REPO_ROOT), []);
  });

  it('explains optional naming once in the existing eight onboarding steps', () => {
    const start = readFileSync(join(REPO_ROOT, 'kit/skills/navigator-start/SKILL.md'), 'utf8');
    assert.equal(start.match(/Nickname:/g)?.length, 1);
    assert.match(start, /optional.*Nickname: <name>.*role.*card/i);
    assert.equal(start.match(/^\d+\. \*\*.*Step \d+ of 8/gm).length, 8);
    for (const file of ['README.md', 'GLOSSARY.md']) {
      assert.match(readFileSync(join(REPO_ROOT, file), 'utf8'), /job name.*default.*nickname/i);
    }
  });

  it('finds a planted character name in any letter case, in the kit and the glossary', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'names-'));
    try {
      const card = join('kit', ROLE_DIR, 'cook.md');
      mkdirSync(join(tmp, 'kit', ROLE_DIR), { recursive: true });
      const clean = { [card]: '# Cook\n', 'kit/a.md': '# A\n', 'GLOSSARY.md': '# Glossary\n' };
      const plant = (files) => {
        for (const [rel, text] of Object.entries({ ...clean, ...files })) writeFileSync(join(tmp, rel), text);
        return strayNames(tmp);
      };
      assert.deepEqual(plant({}), []);
      const other = CARD_NICKNAMES.swordsman;
      for (const name of [other, other.toLowerCase(), `crew_${other.toUpperCase()}`, `${other}2`]) {
        for (const rel of Object.keys(clean)) {
          const text = `${clean[rel]}Pane label "${name} · model".\n`;
          assert.deepEqual(plant({ [rel]: text }), [`${rel}:${text.split('\n').length - 1}`], `${name} in ${rel}`);
        }
      }
      assert.deepEqual(plant({ 'kit/a.md': `Nickname: ${other}\n` }), ['kit/a.md:1'], 'no shipped file may name a character');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('the sniper tests, changes no code and shows one artifact per behaviour; the swordsman runs on a different provider', () => {
    assert.match(read('sniper.md'), /changes no code/i);
    assert.match(read('sniper.md'), /one artifact per behaviou?r/i);
    assert.match(read('sniper.md'), /never builds/i);
    assert.match(read('swordsman.md'), /different provider/i);
  });

  it('the sniper takes orders from its caller and tests in the shipwright worktree, read-only (captain decisions, 2026-12-11)', () => {
    const t = read('sniper.md');
    assert.match(t, /\*\*Takes orders from\*\* whichever of the navigator, the helmsman or the shipwright called it/);
    assert.match(t, /\*\*Hands off to\*\* its caller/);
    assert.doesNotMatch(t, /orders from\*\* the navigator,/);
    assert.match(t, /in the shipwright's worktree, read-only/);
    assert.match(t, /README\.md#shared-rules/);
    assert.doesNotMatch(t, /reviewed by two rows|test-first|Never approve your own build/i);
    assert.match(read('briefs/sniper.md'), /shipwright's worktree/);
    assert.doesNotMatch(read('briefs/sniper.md'), /this worktree/);
  });

  it('installs every card, the README and the brief templates into a scratch repo', () => {
    const repo = createScratchRepo();
    try {
      const real = runInstaller(repo.dir);
      assert.equal(real.status, 0, real.stderr);
      const files = [...ROLES.map((r) => `${r}.md`), 'README.md', ...BRIEFS];
      for (const f of files) {
        assert.ok(existsSync(join(repo.dir, ROLE_DIR, f)), `not installed: ${ROLE_DIR}/${f}`);
      }
    } finally {
      repo.cleanup();
    }
  });
});

// crew-habits 03: a helmsman runs every wave, and the navigator stays free.
const ruleWith = (card, re) => {
  const hits = read(card).split('\n').filter((l) => /^\d+\. \*\*/.test(l) && re.test(l));
  assert.equal(hits.length, 1, `${card}: exactly one rule matching ${re}`);
  return hits[0];
};

describe('v1 379: a card says what to do when a skill it names is missing', () => {
  const skillPath = /\.agents\/skills\/(?:[\w-]+|<name>)\/SKILL\.md/;

  it('says it in the Skills section of every card and brief that names one', () => {
    const naming = [...ROLES.map((r) => `${r}.md`), ...BRIEFS].filter((f) => skillPath.test(read(f)));
    assert.ok(naming.length > 0, 'no card names an outside skill');
    for (const f of naming) {
      const skills = read(f).split('\n## Skills\n')[1]?.split('\n## ')[0] ?? '';
      // The swordsman's review has a fallback of its own, in rule 11.
      const fallback = f === 'swordsman.md'
        ? /when it is missing, follow rule 11/
        : /neither at its path nor listed by your harness, go on from this card and name it once in your report \(\[shared rules\]\(README\.md#shared-rules\)\)/;
      assert.match(skills, fallback, `${f} names a skill with no fallback`);
    }
  });
});

describe('crew habits 03: the navigator card', () => {
  it('a single ticket stays with the navigator; two or more go to a helmsman', () => {
    const r = ruleWith('navigator.md', /two or more tickets/i);
    assert.match(r, /single ticket/i);
    assert.match(r, /start a helmsman/i);
    assert.match(r, /never run(s)? a wave/i);
    assert.doesNotMatch(read('navigator.md'), /May start a helmsman/);
  });

  it('stays free: starts the helmsman and ends its turn', () => {
    assert.match(ruleWith('navigator.md', /two or more tickets/i), /end your turn/i);
  });

  it('reports a waiting prompt before anything else', () => {
    assert.match(ruleWith('navigator.md', /waits for a person/i), /first thing you report/i);
  });

  it('says the weak spot, the price per crew member and a cheaper or safer way, then follows the decision', () => {
    const r = ruleWith('navigator.md', /weakest spot/i);
    assert.match(r, /cheaper or safer/i);
    assert.match(r, /one short line per crew member/i);
    assert.match(r, /whose allowance/i);
    assert.match(r, /what is left/i);
    assert.match(r, /each fix can mean another full review/i);
    assert.match(r, /once per wave/i);
    assert.match(r, /follow (the|their) decision/i);
  });

  it('v1 382: the price lists every crew member the wave will start, the cook and the musician included', () => {
    const r = ruleWith('navigator.md', /weakest spot/i);
    assert.match(r, /price[^.]*lists every crew member the wave will start, the cook and the musician included/i);
  });

  it('waits for the answer before it dispatches, with an example', () => {
    const r = ruleWith('navigator.md', /weakest spot/i);
    assert.match(r, /wait for the answer before you dispatch/i);
    assert.match(r, /For example: "[^"]+\?"/);
    assert.match(r, /every wave, a second one included/i);
  });

  it('limits the product-question test to product questions, so the wait before a wave stands', () => {
    const r = ruleWith('navigator.md', /product-question test/i);
    assert.match(r, /ask the captain a product question only when the product-question test passes/i);
    assert.match(r, /rule 2's wait before a wave always holds/i);
  });

  it('stays on through a compaction instead of handing over for size', () => {
    const r = ruleWith('navigator.md', /compaction/i);
    assert.match(r, /reread this card, the habits page and the newest notes before your next action or report/i);
    assert.match(r, /write each decision to a file when it is made/i);
    assert.doesNotMatch(read('navigator.md'), /180k/);
  });
});

describe('crew habits 03: who does what', () => {
  const readme = () => read('README.md');
  const section = () => readme().split('\n## Who does what\n')[1]?.split('\n## ')[0] ?? '';

  it('the roles README lists each job with its role once', () => {
    assert.equal(readme().match(/^## Who does what$/gm)?.length, 1);
    const jobs = [
      [/how does it work/i, 'archaeologist'], [/why did it break/i, 'doctor'], [/build it/i, 'shipwright'],
      [/does it work for a user/i, 'sniper'], [/is the code right/i, 'swordsman'], [/clean up after landing/i, 'cook'],
      [/write down what happened/i, 'musician'], [/two or more tickets/i, 'helmsman'],
    ];
    for (const [job, role] of jobs) {
      const rows = section().split('\n').filter((l) => l.startsWith('- ') && job.test(l));
      assert.equal(rows.length, 1, `one row for ${job}`);
      assert.ok(rows[0].includes(role), `${job} goes to the ${role}`);
    }
    assert.match(section(), /not a quota/i);
    assert.match(section(), /fits no role stays with the caller/i);
  });

  it('both manager cards point to the list and do not copy it', () => {
    for (const card of ['navigator.md', 'helmsman.md']) {
      assert.match(read(card), /\(README\.md#who-does-what\)/, card);
      assert.doesNotMatch(read(card), /why did it break/i, card);
    }
  });

  it('the call sheet has a step for the archaeologist, before the build', () => {
    const sheet = readme().split('\n').find((l) => l.startsWith('- **The call sheet.**'));
    assert.match(sheet, /Before the build, a ticket that rests on something nobody has looked up: the archaeologist/i);
  });

  it("a helper doing a role's job is started and logged as that role", () => {
    const r = readme().split('\n').find((l) => l.startsWith('- **Subagent or pane.**'));
    assert.match(r, /helper .*is started as that role, subagent or pane/i);
    assert.match(r, /card in (the|its) brief/i);
    assert.match(r, /model from its row/i);
    assert.match(r, /result logged/i);
  });
});

describe('crew habits 03: calls follow the job', () => {
  const bullet = (title) => read('README.md').split('\n').find((l) => l.startsWith(`- **${title}`));

  it("the Calls rule sends a listed job that is not the caller's own to its role", () => {
    const r = bullet('A call is optional');
    assert.match(r, /job on the \[who does what\]\(#who-does-what\) list that is not your role's own goes to its role/i);
  });

  it("the only helpers outside the rule are the swordsman's two review axes", () => {
    const r = bullet('Subagent or pane.');
    assert.match(r, /the one exception is the swordsman's two review subagents, one for standards and one for spec/i);
    assert.doesNotMatch(r, /part of your own role's job/i);
  });

  it("every self-work fallback is limited to the caller's own jobs and jobs with no listed role", () => {
    const limit = /your role's own or has no listed role|its own job or one with no listed role/i;
    for (const title of ['A call is optional', 'Push back.', 'Turn budget.']) {
      assert.match(bullet(title), limit, title);
    }
    const calls = read('README.md').split('\n## Calls\n')[1].split('\n## ')[0];
    const fallbacks = calls.split('\n').filter((l) => /(do|does) the work (yourself|itself)/i.test(l));
    for (const l of fallbacks.filter((l) => !l.includes('has cost the most'))) assert.match(l, limit, l);
  });
});

describe('v1 252: the cook card', () => {
  it('names each role the shipped call table lets call it, or points to the table', () => {
    const { calls } = JSON.parse(readFileSync(join(REPO_ROOT, 'kit/docs/agents/staffing.json'), 'utf8'));
    const callers = Object.keys(calls).filter((role) => calls[role].includes('cook'));
    assert.ok(callers.length > 1);
    const orders = read('cook.md').split('\n').find((l) => l.startsWith('- **Takes orders from**'));
    const pointsToTable = /any role the call table allows/.test(orders)
      && /\]\(\.\.\/staffing-guide\.md#the-calls-section\)/.test(orders);
    const missing = callers.filter((role) => !orders.includes(role));
    assert.ok(pointsToTable || missing.length === 0, `not named, and no pointer: ${missing.join(', ')}`);
    assert.match(readFileSync(join(REPO_ROOT, 'kit/docs/agents/staffing-guide.md'), 'utf8'), /^## The `calls` section$/m);
  });

  it('says it cleans up after a landing, with a link to the rule', () => {
    const purpose = read('cook.md').split('\n## Purpose\n')[1].split('\n## ')[0];
    assert.match(purpose, /after a landing[^.]*cleans up/i);
    assert.match(purpose, /README\.md#calls/);
  });
});

describe('crew habits 10: the word is wave, and the cook also supplies', () => {
  it('no card, brief template or roles README says batch', () => {
    for (const f of [...ROLES.map((r) => `${r}.md`), ...BRIEFS, 'README.md']) assert.doesNotMatch(read(f), /\bbatch(es)?\b/i, f);
  });

  it("the cook's line covers what is missing or broken as well as the cleanup", () => {
    const rows = read('README.md').split('\n## Who does what\n')[1].split('\n## ')[0].split('\n').filter((l) => /: the cook\.$/.test(l));
    assert.equal(rows.length, 1);
    assert.match(rows[0], /something the crew needs is missing or broken/i);
    assert.match(rows[0], /clean up after landing/i);
  });
});

describe('crew habits 02: the helmsman card names the size check', () => {
  it('rule 11 gives the end-of-turn command for an installed repo and for the kit checkout, as handoffs.md does', () => {
    const rule = ruleWith('helmsman.md', /hand over at about 180k/i);
    const handoffs = readFileSync(join(REPO_ROOT, 'kit/docs/agents/handoffs.md'), 'utf8');
    assert.match(rule, /at the end of each turn, run `node scripts\/context-size\.mjs`/i);
    for (const command of ['`node scripts/context-size.mjs`', '`node kit/scripts/context-size.mjs`']) {
      assert.ok(rule.includes(command), `rule 11: ${command}`);
      assert.ok(handoffs.includes(command), `handoffs.md: ${command}`);
    }
  });

  it('an installed repo has the card and the script at the path it names', () => {
    const repo = createScratchRepo();
    try {
      const r = runInstaller(repo.dir);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(existsSync(join(repo.dir, 'scripts/context-size.mjs')));
      assert.match(readFileSync(join(repo.dir, ROLE_DIR, 'helmsman.md'), 'utf8'), /`node scripts\/context-size\.mjs`/);
    } finally {
      repo.cleanup();
    }
  });
});

describe('v1 276: the archaeologist gives the whole picture', () => {
  const card = () => read('archaeologist.md');
  const part = (title) => card().split(`\n## ${title}\n`)[1].split('\n## ')[0];
  const bullet = (title) => {
    const hits = read('README.md').split('\n').filter((l) => l.startsWith(`- **${title}`));
    assert.equal(hits.length, 1, `one bullet: ${title}`);
    return hits[0];
  };

  it('the purpose is the evidence before a decision, and single lookups stay', () => {
    const p = part('Purpose');
    assert.match(p, /state of the world from evidence/i);
    assert.match(p, /what the field already has, what others tried and learned, and what this project's own records show/i);
    assert.match(p, /before a decision, so nobody repeats a known mistake or rebuilds what exists/i);
    assert.match(p, /single lookups[^.]*part of the job/i);
    assert.match(p, /crew steers by this evidence[^.]*uncomfortable finding is the most valuable/i);
    assert.match(p, /plainly, also when it speaks against the plan or the person who asked/i);
  });

  it('the outputs hold the living page: its place, its five parts, and who writes it', () => {
    const o = part('Outputs');
    assert.match(o, /`docs\/agents\/whole-picture\.md`/);
    for (const p of ['the field', "others' lessons", 'our own patterns', 'where plan and evidence disagree', 'what is unknown']) assert.ok(o.includes(p), p);
    assert.match(o, /date, its source and how sure/i);
    assert.match(o, /marked[^.]*never deleted/i);
    assert.match(o, /only the parts[^.]*never the whole page/i);
    // The role's tool set is read-only, so another role saves the page.
    assert.match(o, /navigator or helmsman writes them/i);
  });

  it('keeps its old limits, and no search carries a private name', () => {
    assert.match(part('Bonds'), /\*\*Decides nothing\.\*\*/);
    const rules = part('Rules');
    for (const r of [/Cite the primary source for every claim/, /Say how sure you are/, /Name what you could not find/, /Keep private material out/]) assert.match(rules, r);
    assert.match(rules, /no private name[^.]*search/i);
  });

  it('needs only the card, so it works on any harness', () => {
    assert.match(part('Rules'), /this card is enough[^\n]*no helper[^\n]*one part at a time[^\n]*no web access[^\n]*unknown/i);
  });

  it('is no longer than the longest other card', () => {
    const longest = Math.max(...ROLES.filter((r) => r !== 'archaeologist').map((r) => read(`${r}.md`).length));
    assert.ok(card().length <= longest, `${card().length} > ${longest}`);
  });

  it('the call sheet says when to call the archaeologist and when not to', () => {
    assert.match(bullet('The call sheet.'), /the archaeologist's call/i);
    const [when, not] = bullet("The archaeologist's call.").split('Do not call');
    assert.ok(not, 'says when not to call');
    for (const w of [/before a spec or a wave of tickets/i, /before a build that may already exist elsewhere/i,
      /fails its second review[^;]*beside the doctor, before the next fix/i, /same kind of failure returns on several tickets/i,
      /after a round of small lookups[^.]*refreshes the whole picture next/i]) assert.match(when, w);
    for (const n of [/first fix round/i, /small edit/i, /question one command answers/i, /not a quota/i, /Why:/]) assert.match(not, n);
  });
});

describe('v1 328: rule 5 allows for an answered question', () => {
  it('both cards name the open-question exception in the rule that says at merge', () => {
    for (const card of ['navigator.md', 'helmsman.md']) {
      const rule = ruleWith(card, /`Status:` and the spec table at merge/);
      assert.match(rule, /\[open-question exception\]\(README\.md#shared-rules\)/, card);
    }
  });
});

describe('v1 325: the helmsman supervised rung says who watches a merge', () => {
  it('keeps the navigator watching, and lets the brief hold each landing for the captain', () => {
    const rungs = read('helmsman.md').split('\n## Rungs\n')[1].split('\n## ')[0];
    const rung = rungs.split('\n').find((l) => l.startsWith('- **supervised:**'));
    assert.match(rung, /navigator watching each merge/i);
    assert.match(rung, /when the brief says so, each landing waits for the captain's yes/i);
  });
});
