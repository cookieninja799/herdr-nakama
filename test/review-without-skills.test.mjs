import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, createFakeBin, createScratchRepo, runInstaller } from './helpers/scratch-repo.mjs';

// v1 182: the installer skips the outside skills by default, so what it installs must work without them.
const ROLE_DIR = 'docs/agents/roles';
const SKILL_FILE = /\.agents\/skills\/([\w-]+|<name>)\/SKILL\.md/;
// The kit's own skills install with it; every other skill a page names is an outside one.
const KIT_SKILLS = readdirSync(join(REPO_ROOT, 'kit', 'skills'));

describe('v1 182: an install without the outside skills', () => {
  let repo;
  const read = (f) => readFileSync(join(repo.dir, f), 'utf8');
  const section = (text, title) => text.split(`\n## ${title}\n`)[1]?.split('\n## ')[0] ?? '';
  const missingSkillRule = () => {
    const hits = section(read(`${ROLE_DIR}/README.md`), 'Shared rules').split('\n')
      .filter((l) => l.startsWith('- **A missing skill'));
    assert.equal(hits.length, 1, 'one missing-skill rule in the roles README');
    return hits[0];
  };

  before(() => {
    repo = createScratchRepo();
    // The default answer: no flag and no terminal. The PATH has no npx, so nothing can be fetched.
    const bin = createFakeBin();
    try {
      const result = runInstaller(repo.dir, { env: { PATH: bin.binDir } });
      assert.equal(result.status, 0, result.stderr);
    } finally {
      bin.cleanup();
    }
  });
  after(() => repo.cleanup());

  it('the roles README says to go on from the card and say it once in the report', () => {
    const rule = missingSkillRule();
    assert.match(rule, /go on from (the|your) card/i);
    assert.match(rule, /once in (the|your) report/i);
    assert.match(rule, /do not[^.]*`NEEDS`/i);
  });

  it("covers the kit's own build guide where a project does not have it (v1 443)", () => {
    const rule = missingSkillRule();
    assert.match(rule, /may name a skill at `\.agents\/skills\/<name>\/SKILL\.md` that this repo does not have/);
    assert.match(rule, /your harness does not list the skill/);
  });

  it('covers every card that names an outside skill', () => {
    const rule = missingSkillRule();
    assert.match(rule, /any card, brief or kit skill/i);
    assert.ok(rule.includes('`.agents/skills/<name>/SKILL.md`'), 'the rule names the path the cards use');
    const naming = readdirSync(join(repo.dir, ROLE_DIR))
      .filter((f) => f.endsWith('.md') && f !== 'README.md' && SKILL_FILE.test(read(`${ROLE_DIR}/${f}`)));
    assert.ok(naming.length > 0, 'no card names an outside skill');
    for (const f of naming) {
      const card = read(`${ROLE_DIR}/${f}`);
      for (const [, name] of card.matchAll(new RegExp(SKILL_FILE, 'g'))) {
        if (name === '<name>') continue;
        const installed = existsSync(join(repo.dir, '.agents/skills', name));
        assert.equal(installed, KIT_SKILLS.includes(name), `${name}: installed is ${installed}`);
      }
      assert.match(card, /roles README/, `${f} does not point to the roles README`);
    }
  });

  it('the swordsman card says what each axis checks', () => {
    const rule = section(read(`${ROLE_DIR}/swordsman.md`), 'Rules').split('\n').find((l) => l.startsWith('11. '));
    assert.match(rule, /\*\*Standards:\*\*[^*]*breaks a rule the repo has written down/);
    assert.match(rule, /\*\*Spec:\*\*[^*]*missing, partial or wrong[^*]*did not ask for/);
  });

  it('the swordsman card names where the check command is', () => {
    const inputs = section(read(`${ROLE_DIR}/swordsman.md`), 'Inputs');
    assert.match(inputs, /check command: `check_command` in `\.nakama\.conf`/);
  });

  it('the swordsman brief picks an axis without needing the skill', () => {
    const brief = read(`${ROLE_DIR}/briefs/swordsman.md`);
    assert.doesNotMatch(brief, SKILL_FILE);
    assert.match(brief, /^Axis: <Standards \| Spec \| both>\.$/m);
  });

  it('implement-ticket has a fallback for each outside skill it names', () => {
    const file = ['.claude/skills', '.agents/skills'].map((d) => `${d}/implement-ticket/SKILL.md`)
      .find((f) => existsSync(join(repo.dir, f)));
    assert.ok(file, 'implement-ticket is not installed');
    const skill = read(file);
    assert.match(skill, /missing-skill rule in the roles README/);
    const steps = skill.split('\n').filter((l) => /^\d+\. /.test(l) && SKILL_FILE.test(l));
    // v1 443: the reread needs no skill, so only the build step names an outside one.
    assert.equal(steps.length, 1);
    assert.match(steps[0], /tdd\/SKILL\.md.*If it is missing, /);
  });
});
