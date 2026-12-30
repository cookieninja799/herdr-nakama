import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../kit/scripts/guardrail-config.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('guardrail config stage (onboarding 13)', () => {
  it('is unset by default and the older defaults stay', () => {
    const c = parseConfig('# stage=live\n');
    assert.equal(c.stage, undefined);
    assert.equal(c.main_branch, 'main');
  });
  it('reads each of the three values', () => {
    for (const s of ['new', 'established', 'live']) assert.equal(parseConfig(`stage = ${s}\n`).stage, s);
  });
  it('rejects any other value, naming the three', () => {
    assert.throws(() => parseConfig('stage=prod\n'), /new.*established.*live/);
    assert.throws(() => parseConfig('stage=Live\n'));
  });
  it('an empty value stays unset', () => {
    assert.equal(parseConfig('stage=\n').stage, undefined);
  });
  it('the template carries a commented stage line that parses as unset', () => {
    const t = readFileSync(join(HERE, '..', 'kit', 'templates', 'nakama.conf'), 'utf8');
    assert.match(t, /^# stage=/m);
    assert.equal(parseConfig(t).stage, undefined);
  });
});

describe('manifest ships detect-stage', () => {
  it('lists the script', () => {
    const m = readFileSync(join(HERE, '..', 'kit', 'manifest.d', '47-detect-stage.manifest'), 'utf8');
    assert.match(m, /^scripts\/detect-stage\.mjs:scripts\/detect-stage\.mjs$/m);
  });
});

it('keeps the optional ticket check separate from the landing check', () => {
  const config = parseConfig('ticket_check_command = node scripts/test-touched.mjs\ncheck_command=npm test');
  assert.equal(config.ticket_check_command, 'node scripts/test-touched.mjs');
  assert.equal(config.check_command, 'npm test');
  assert.equal(parseConfig('ticket_check_command= ').ticket_check_command, undefined);
});
