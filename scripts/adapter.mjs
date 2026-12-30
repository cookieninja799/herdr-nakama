// Adapter contract: validate one adapter.json. Pure.
// The contract is documented in kit/docs/agents/adapter-contract.md.

import {
  GUARD_KINDS,
  TOOL_SET_NAMES,
  TRUST_KINDS,
  adapterFieldProblems,
} from '../kit/scripts/check-adapters.mjs';

export { GUARD_KINDS, TOOL_SET_NAMES, TRUST_KINDS };

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function validateAdapter(a) {
  const errors = [];
  if (!isPlainObject(a)) return ['adapter must be a JSON object'];
  if (!isText(a.harness)) errors.push('needs harness (the id staffing rows use)');
  if (!isText(a.name)) errors.push('needs name');
  if (!isText(a.start?.command)) errors.push('needs start.command');
  if (!Array.isArray(a.start?.args)) errors.push('needs start.args (array)');
  else {
    if (!a.start.args.includes('{model}')) errors.push('start.args needs a {model} token');
    if (!a.start.args.includes('{prompt}')) errors.push('start.args needs a {prompt} token');
  }
  if (!isText(a.instructions?.file)) errors.push('needs instructions.file');
  if (!isText(a.skillsDir)) errors.push('needs skillsDir');
  errors.push(...adapterFieldProblems(a));
  if (a.settings !== undefined && a.settings !== null) {
    if (!isText(a.settings.template)) errors.push('settings needs template');
    if (!isText(a.settings.target)) errors.push('settings needs target');
  }
  if (a.guardrails !== undefined && !Array.isArray(a.guardrails)) errors.push('guardrails must be an array');
  return errors;
}
