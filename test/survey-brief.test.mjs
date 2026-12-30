import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';

// Onboarding 07: the day-one survey brief for the archaeologist, and the navigator's one line.
const ROLES = join(REPO_ROOT, 'kit', 'docs', 'agents', 'roles');
const BRIEF = join(ROLES, 'briefs', 'archaeologist-survey.md');
const NAVIGATOR = join(ROLES, 'navigator.md');
const MANIFEST = join(REPO_ROOT, 'kit', 'manifest.d', '46-survey-brief.manifest');
const HARNESS_WORDS = /\b(claude|grok|cursor|codex|hermes|agy|antigravity|gemini|opencode|gpt|sonnet|opus|haiku|qwen)\b/i;

const brief = () => readFileSync(BRIEF, 'utf8');

describe('survey brief (onboarding 07)', () => {
  it('exists beside the other role briefs', () => {
    assert.ok(existsSync(BRIEF), 'briefs/archaeologist-survey.md is missing');
  });

  it('states the three outputs', () => {
    const t = brief();
    assert.match(t, /repo map/i);
    assert.match(t, /layout/i);
    assert.match(t, /entry points/i);
    assert.match(t, /how to run, test and lint/i);
    assert.match(t, /conventions/i);
    assert.match(t, /pointers to the repo's own docs/i);
    // Anchored to the numbered output-3 item: "open questions" also appears in the rules.
    assert.match(t, /^3\. \*\*Open questions:\*\*[^\n]*cannot answer from files[^\n]*captain/im);
  });

  it('states the read-only rule and the cite-every-claim rule', () => {
    const t = brief();
    assert.match(t, /read-only/i);
    assert.match(t, /changes no source/i);
    assert.match(t, /decides nothing/i);
    assert.match(t, /cite[sd]? (a source|the file|the files)[^.]*every (claim|finding)|every (claim|finding)[^.]*(cited|source)/i);
  });

  it('says one area at a time, evidence only with files cited, and lists other tools\' rule files as sources', () => {
    const t = brief();
    assert.match(t, /one area at a time/i);
    assert.match(t, /only what the files show/i);
    assert.match(t, /(cannot answer from (the )?files|files cannot answer)[^.]*open questions/i);
    // The rule-file mention must be the rules bullet that says they are read and listed as sources.
    assert.match(t, /^- \*\*Other tools' rule files\*\*[^\n]*\blisted as sources\b/im);
    assert.match(t, /never rules the kit adopts/i);
  });

  it('says the map points at the repo\'s own docs and does not copy them', () => {
    const t = brief();
    assert.match(t, /README/);
    assert.match(t, /contributing guide/i);
    assert.match(t, /style guide/i);
    assert.match(t, /ADRs/);
    assert.match(t, /does not (restate|copy)/i);
  });

  it('states the map path, that it is committed, the budget, regeneration and deletion', () => {
    const t = brief();
    assert.match(t, /docs\/agents\/repo-map\.md/);
    assert.match(t, /committed in the adopting repo/i);
    assert.match(t, /6 KiB/);
    assert.match(t, /captain may change it/i);
    assert.match(t, /re-run[^.]*(fresh|regenerat)/i);
    assert.match(t, /captain may delete (the map|it) at any time/i);
    assert.match(t, /nothing in the kit requires it to exist/i);
    assert.match(t, /only after the captain has seen it/i);
  });

  it('tells the repo map apart from the whole-picture page (v1 276)', () => {
    assert.match(brief(), /map says what is in this repo[^\n]*whole-picture page[^\n]*what is known around it/i);
    assert.match(brief(), /survey does not write or refresh that page/i);
  });

  it('names no harness or model as a rule', () => {
    assert.doesNotMatch(brief(), HARNESS_WORDS);
    assert.doesNotMatch(readFileSync(NAVIGATOR, 'utf8'), HARNESS_WORDS);
  });

  it('is installed through its own manifest', () => {
    assert.ok(existsSync(MANIFEST), '46-survey-brief.manifest is missing');
    assert.match(readFileSync(MANIFEST, 'utf8'),
      /^docs\/agents\/roles\/briefs\/archaeologist-survey\.md:docs\/agents\/roles\/briefs\/archaeologist-survey\.md$/m);
  });
});

describe('navigator card survey line (onboarding 07)', () => {
  it('carries the survey step and the greenfield skip', () => {
    const t = readFileSync(NAVIGATOR, 'utf8');
    assert.match(t, /briefs\/archaeologist-survey\.md/);
    assert.match(t, /first session of an adopted repo/i);
    assert.match(t, /skip it for an empty (repo|one)/i);
  });
});
