import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './helpers/scratch-repo.mjs';
import { USAGE } from '../kit/scripts/dispatch-core.mjs';
import { buildLine } from '../kit/scripts/call-log.mjs';

// v1 ticket 204: dispatch.md shows every flag and every log field, and names the refusals that write no line.
const DOC = readFileSync(join(REPO_ROOT, 'kit/docs/agents/dispatch.md'), 'utf8');
const LOG = DOC.slice(DOC.indexOf('\n## The call log\n'), DOC.indexOf('\n### Logging a review result\n'));

const flagsOf = (text) => new Set(text.match(/--[a-z][a-z-]*/g) ?? []);
// A command's form is what follows its name: a start, or the flag that replaces the role.
const formOf = (command) => /^--[a-z-]+/.exec(command)?.[0] ?? 'start';

/** The flags of each form in USAGE. A form's text runs on over the deeper-indented lines after it. */
function usageForms() {
  const forms = new Map();
  let form = null;
  for (const line of USAGE.split('\n')) {
    const head = /^ {2}dispatch (.*)$/.exec(line);
    if (head) forms.set(form = formOf(head[1]), flagsOf(head[1]));
    else if (form !== null && /^ {3,}/.test(line)) for (const f of flagsOf(line)) forms.get(form).add(f);
    else form = null;
  }
  return forms;
}

/** The flags of each form in the page's synopsis, its first code block. */
function synopsisForms() {
  const block = /```bash\n([\s\S]*?)```/.exec(DOC)[1];
  return new Map(block.trim().split('\n').map((l) => l.replace('node scripts/dispatch.mjs ', '')).map((l) => [formOf(l), flagsOf(l)]));
}

describe('dispatch.md: the synopsis', () => {
  it('shows every form and every flag that USAGE shows', () => {
    const usage = usageForms();
    const synopsis = synopsisForms();
    assert.ok(usage.has('start') && usage.has('--log-result') && usage.has('--check'), 'USAGE was read');
    const missing = [...usage].flatMap(([form, flags]) => [...flags]
      .filter((flag) => !synopsis.get(form)?.has(flag)).map((flag) => `${form}: ${flag}`));
    assert.deepEqual(missing, []);
  });
});

describe('dispatch.md: the call log', () => {
  it('has a table row for every field buildLine can write', () => {
    // Every argument answers with a value, so a field added to buildLine later shows up here by itself.
    const fields = Object.keys(JSON.parse(buildLine(new Proxy({}, { get: () => 'x' }))));
    assert.ok(fields.includes('id') && fields.includes('branch'), 'buildLine was read');
    const rows = LOG.split('\n').filter((l) => l.startsWith('| `')).map((l) => l.split('|')[1]);
    const named = new Set(rows.flatMap((cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1])));
    assert.deepEqual(fields.filter((f) => !named.has(f)), []);
  });

  it('names the refusals that write no line', () => {
    assert.doesNotMatch(LOG, /a line, not an absence/);
    const section = LOG.split('\n#### Refusals that write no line\n')[1]?.split('\n#### ')[0] ?? '';
    const bullets = section.split('\n').filter((l) => l.startsWith('- ')).join('\n');
    for (const refusal of [/user rules/, /`--clone`/, /`--machine`/, /review.*branch/, /staffing file/, /cannot write/]) {
      assert.match(bullets, refusal);
    }
    // A row that is not there and a bad --worktree combination pass the argument check, so they do write a line.
    assert.doesNotMatch(bullets, /combination the flags do not allow/);
    assert.match(section, /`--row`[^\n]*out of range[^\n]*`--worktree`[^\n]*`failed:` line/);
  });
});

// v1 ticket 330: the usage text and the wave brief say which call `--log-result` closes, and show --name.
describe('dispatch --log-result: the texts outside the call log', () => {
  it('say the signer of the done line picks the call, not the newest open one', () => {
    const wave = readFileSync(join(REPO_ROOT, 'kit/templates/wave-brief.md'), 'utf8');
    for (const [name, text] of [['usage text', USAGE], ['wave brief', wave]]) {
      const flat = text.replace(/\s+/g, ' ');
      assert.match(flat, /--log-result`? closes the open call of the crew member (that|who) signed the done line/, name);
      assert.doesNotMatch(flat, /newest open call/, name);
    }
  });

  it('name --name in the usage text and in every dispatch.md synopsis', () => {
    assert.ok(usageForms().get('--log-result').has('--name'), 'usage text');
    const lines = DOC.split('\n').filter((l) => l.startsWith('node scripts/dispatch.mjs --log-result <ticket> <callee> '));
    assert.equal(lines.length, 2, 'the synopsis at the top and the one under "Logging the result"');
    for (const line of lines) assert.match(line, /\[--name NAME\]/);
  });
});
