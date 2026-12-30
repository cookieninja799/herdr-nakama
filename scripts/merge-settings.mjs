// Add-only merge of a settings template into a captain's JSON settings file.
// Objects merge key by key; arrays take the captain's entries first, then any
// template entries not already there; a scalar the captain set always wins.
// Nothing the captain wrote is removed or changed, with one exception: a hook command the kit
// itself wrote and has since replaced is swapped for the new one, an entry that holds only the
// kit's own earlier values gains the keys the kit has added since, and an untouched kit entry
// beside one the captain customized is dropped, so it does not run twice.

import { isDeepStrictEqual } from 'node:util';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function merge(existing, template, path, added, kept) {
  if (existing === undefined) {
    added.push(path || '(root)');
    return structuredClone(template);
  }
  if (isObject(existing) && isObject(template)) {
    const out = { ...existing };
    for (const key of Object.keys(template)) {
      out[key] = merge(existing[key], template[key], path ? `${path}.${key}` : key, added, kept);
    }
    return out;
  }
  if (Array.isArray(existing) && Array.isArray(template)) {
    const have = new Set(existing.map((e) => JSON.stringify(e)));
    const out = [...existing];
    for (const item of template) {
      if (!have.has(JSON.stringify(item))) {
        out.push(structuredClone(item));
        added.push(`${path}[]`);
      }
    }
    return out;
  }
  if (!isDeepStrictEqual(existing, template)) kept.push(path);
  return existing; // captain's value (or a type clash) stays as is
}

// A template hook may carry `replaces`: the exact command an earlier kit wrote for it, or a list of them, and with
// it `precedence`: the adapter's rules for which matchers cover a tool and which copy of a
// command runs. Both are the kit's own notes and never reach the settings file.
function takeReplaced(template) {
  const pairs = [];
  if (!isObject(template?.hooks)) return pairs;
  for (const [event, groups] of Object.entries(template.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) continue;
      for (const hook of group.hooks) {
        // Without both commands it is no note of the kit's; it merges like any other key.
        const old = [hook?.replaces].flat();
        if (![hook?.command, ...old].every((c) => typeof c === 'string')) continue;
        const { precedence = {} } = hook;
        delete hook.replaces;
        delete hook.precedence;
        pairs.push({ event, group, old, hook, precedence });
      }
    }
  }
  return pairs;
}

// Whether a group under `matcher` runs for the tool `name`. With no syntax declared, only the
// same matcher does. Otherwise: omitted or one of `all` runs for all; `names` is a list cut by
// `split`; anything else is an unanchored regular expression.
function covers(matcher, name, syntax) {
  if (name === undefined || !syntax) return matcher === name;
  if (matcher === undefined || syntax.all.includes(matcher)) return true;
  if (typeof matcher !== 'string') return false;
  if (new RegExp(syntax.names).test(matcher)) return matcher.split(new RegExp(syntax.split)).some((m) => m.trim() === name);
  try {
    return new RegExp(matcher).test(name);
  } catch {
    return false;
  }
}

// Identical commands run once, with the later entry's options. So a weaker copy of a kit
// hook switches it off unless a plain entry comes after it. The adapter declares what is weaker:
// `keys` it may hold, `same` values as the kit's, `atLeast` the kit's, `allowed` values.
// `added` names the keys an earlier kit's entry did not have yet.
const disallowed = (h, key, { allowed = {} }) => h[key] != null && allowed[key] !== undefined && !allowed[key].includes(h[key]);
// Whether a hook runs on every call and can refuse it. With no rules, only the kit's own entry is
// known to.
const plain = (h, kit, rules) => !rules.keys ? isDeepStrictEqual({ ...h, command: kit.command }, kit)
  : Object.keys(h).every((k) => rules.keys.includes(k))
  && (rules.same ?? []).every((k) => h[k] === kit[k])
  && (rules.atLeast ?? []).every((k) => h[k] === undefined || h[k] >= kit[k])
  && Object.keys(h).every((k) => !disallowed(h, k, rules));
// Whether a weaker entry counts as the same handler. A non-empty `separate` value makes it another.
const replacesIt = (h, kit, rules) => Boolean(rules.keys) && !plain(h, kit, rules)
  && !(rules.separate ?? []).some((k) => disallowed(h, k, rules) && h[k].length !== 0);

// Swaps replaced commands in `existing` and drops from `template` any such hook that already
// runs plain there. Every kit entry the user customized (its values, or its group's matcher) stays.
// The old installer added its default entry beside a customized one, so those defaults go,
// unless no plain customized one comes after the last weaker copy. A group holding a value the
// template's does not is no customized entry, but it stays when its default goes.
function retire(existing, template, pairs, added) {
  for (const { event, group: kitGroup, old, hook, precedence } of pairs) {
    const { matcher } = kitGroup;
    const mine = existing.hooks?.[event];
    if (!Array.isArray(mine)) continue;
    const next = hook.command;
    const isKit = (h) => old.includes(h?.command) || h?.command === next;
    const groups = mine.filter((g) => Array.isArray(g?.hooks));
    const covering = () => groups.filter((g) => covers(g.matcher, matcher, precedence.matcher))
      .flatMap((g) => g.hooks.filter(isKit).map((h) => ({ g, h })));
    const around = ({ hooks, ...rest }) => rest;
    const asShipped = (g) => isDeepStrictEqual(around(g), around(kitGroup));
    const earlier = Object.fromEntries(Object.entries(hook).filter(([k]) => !precedence.added?.includes(k)));
    const shipped = (h) => [hook, earlier].some((kit) => isDeepStrictEqual({ ...h, command: next }, kit));
    const outdated = (h) => isKit(h) && shipped(h) && !isDeepStrictEqual(h, hook);
    const isDefault = ({ g, h }) => g.matcher === matcher && shipped(h);
    const winners = (entries) => entries.slice(entries.findLastIndex(({ h }) => replacesIt(h, hook, precedence)) + 1)
      .filter(({ h }) => plain(h, hook, precedence));
    const after = winners(covering());
    // With no customized entry one default stays, in a group the user added to if there is one.
    const keep = after.some((e) => !isDefault(e)) ? undefined : (after.find((e) => !asShipped(e.g)) ?? after[0])?.h;
    const drop = new Set(covering().filter((e) => isDefault(e) && e.h !== keep).map((e) => e.h));
    if (drop.size > 0 || groups.some((g) => g.hooks.some((h) => old.includes(h?.command) || outdated(h)))) {
      const emptied = new Set();
      for (const group of groups) {
        const had = group.hooks.length;
        group.hooks = group.hooks.filter((h) => !drop.has(h))
          .map((h) => (outdated(h) ? { ...hook } : old.includes(h?.command) ? { ...h, command: next } : h));
        if (had > 0 && group.hooks.length === 0 && asShipped(group)) emptied.add(group);
      }
      existing.hooks[event] = mine.filter((g) => !emptied.has(g));
      added.push(`hooks.${event}[] (replaced)`);
    }
    if (winners(covering()).length === 0) continue;
    const emptied = new Set();
    for (const group of template.hooks[event]) {
      if (!Array.isArray(group?.hooks)) continue;
      const had = group.hooks.length;
      group.hooks = group.hooks.filter((h) => h?.command !== next);
      if (had > 0 && group.hooks.length === 0) emptied.add(group);
    }
    template.hooks[event] = template.hooks[event].filter((g) => !emptied.has(g));
  }
}

const tokens = (json) => json.match(/"[^"\\]*(?:\\.[^"\\]*)*"|[\w.+-]+|[^\s"]/g);

// A number without its spelling: 10.0, 1e1 and 10 are one, -0 and 0 are not.
function exact(number) {
  const match = number.match(/^(-?)(\d+)(?:\.(\d+))?(?:e(.+))?$/i);
  if (!match) return number; // null, for a number too large to hold
  const [, sign, whole, part = '', power = 0] = match;
  const digits = (whole + part).replace(/^0+/, '');
  const short = digits.replace(/0+$/, '');
  return `${sign}${short}e${short && Number(power) - part.length + digits.length - short.length}`;
}

// What parsing `text` and writing it again loses, or undefined. That can only round a number or
// drop the first of two equal keys, which leaves fewer tokens; the rest is spelling and key order.
function lostInRewrite(text) {
  const before = tokens(text);
  for (const token of before.filter((t) => /^[-\d]/.test(t))) {
    const after = JSON.stringify(JSON.parse(token));
    if (exact(token) !== exact(after)) return 'a number in it would change value';
  }
  return before.length === tokens(JSON.stringify(JSON.parse(text))).length ? undefined : 'it holds a key twice';
}

// existingText: file contents or null. Returns { text, added: [paths], kept?: [paths], error? }.
// `kept` names the template entries that a value of the captain's keeps out.
// `error` is a fixed sentence: a number, a key or parser text from the user's file could be a secret.
export function mergeSettings(existingText, templateText) {
  const template = JSON.parse(templateText);
  const replaced = takeReplaced(template);
  if (existingText === null || existingText.trim() === '') {
    return { text: `${JSON.stringify(template, null, 2)}\n`, added: ['(new file)'] };
  }
  // Some editors start the file with a byte-order mark, which JSON.parse rejects.
  const json = existingText.replace(/^\uFEFF/, '');
  let existing;
  try {
    existing = JSON.parse(json);
  } catch {
    return { text: existingText, added: [], error: 'not valid JSON' };
  }
  if (!isObject(existing)) {
    return { text: existingText, added: [], error: 'not a JSON object' };
  }
  const added = [];
  const kept = [];
  const unwritable = 'cannot be written back unchanged';
  try {
    retire(existing, template, replaced, added);
    const merged = merge(existing, template, '', added, kept);
    if (added.length === 0) return { text: existingText, added, kept };
    const lost = lostInRewrite(json);
    if (lost) return { text: existingText, added: [], error: `${unwritable}: ${lost}` };
    return { text: `${JSON.stringify(merged, null, 2)}\n`, added, kept };
  } catch { // also a file nested too deep for any step above
    return { text: existingText, added: [], error: unwritable };
  }
}
