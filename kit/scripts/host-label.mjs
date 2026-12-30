// The host label: what a call line and a snapshot say about the machine they were made on.
// A label from the repo's configuration (`host=` in .nakama.conf), else a masked fallback.
// Never the real hostname: the call log and the snapshot may be shared.
//
// Pure: the caller reads the config file and the hostname and passes both in.

import { createHash } from 'node:crypto';

/** A label is one short plain word: letters, digits, dot, underscore and hyphen, 32 at most. */
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** The `host=` label in the config text: the last such line, or null when none is a plain label.
 *  Reads the text itself, since the guardrail config parser keeps only its own keys. */
export function configuredHost(confText) {
  let found = null;
  for (const raw of String(confText ?? '').split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1 || line.slice(0, eq).trim() !== 'host') continue;
    const value = line.slice(eq + 1).trim();
    found = LABEL.test(value) ? value : null;
  }
  return found;
}

/** The masked fallback: `host-` and eight hex digits of a hash of the hostname. The same machine
 *  always gets the same label, and the label does not hold the hostname. */
export function maskedHost(hostname) {
  const name = String(hostname ?? '').trim().toLowerCase();
  if (name === '') return 'host-unknown';
  return `host-${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
}

/** The label to record: the configured one, unless it is missing or is the real hostname
 *  (whole, or its first part), in which case the masked fallback. */
export function hostLabel({ confText, hostname }) {
  const real = String(hostname ?? '').trim().toLowerCase();
  const label = configuredHost(confText);
  if (label === null) return maskedHost(real);
  const given = label.toLowerCase();
  if (real !== '' && (given === real || given === real.split('.')[0])) return maskedHost(real);
  return label;
}
