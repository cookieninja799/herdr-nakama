// The user-rules module for this harness: see the adapter contract. It keeps the user's sandbox
// profile where that is at least as strict as the role, and otherwise names what the role would drop.

// Check the tree before dispatch writes anything, then check what Git put on disk.
export const beforeCheckout = true;
// A project can define profiles, so a new checkout's copy is read before it exists.
export const checkoutFiles = ['.grok/sandbox.toml'];
export const readsNewCheckout = () => true;

// Serialized for the target. Only the selected start arguments and fixed diagnostic names
// cross back to dispatch. Never include a path or a profile value in a loss.
export function sandboxChoice(files, environment, required, awaitProject = false) {
  const table = value => value && typeof value === 'object' && !Array.isArray(value);
  const builtins = ['off', 'devbox', 'workspace', 'strict', 'read-only', 'minimal'];
  const paths = ['deny', 'read_only', 'read_write'];
  const strings = value => Array.isArray(value) && value.every(s => typeof s === 'string' && s.length);
  const invalid = file => ({ error: 'cannot resolve sandbox settings in ' + file });
  function valid(profile) {
    return table(profile) && Object.entries(profile).every(([key, value]) => {
      if (paths.includes(key)) return strings(value);
      if (key === 'extends') return builtins.includes(value) && value !== 'off';
      if (['restrict_network', 'workspace_write'].includes(key)) return typeof value === 'boolean';
      return key === 'network' && table(value) &&
        Object.entries(value).every(([k, v]) => k === 'default'
          ? ['allow', 'deny'].includes(v) : ['allow', 'deny'].includes(k) && strings(v));
    });
  }

  const pin = 'requirements.toml';
  const definitions = new Map();
  for (const file of ['.grok/sandbox.toml', 'sandbox.toml', pin]) {
    const data = file === pin ? files[file]?.sandbox : files[file];
    if (data === undefined) continue;
    if (!table(data) || (file !== pin && Object.keys(data).some(k => k !== 'profiles'))) return invalid(file);
    if (data.profiles === undefined) continue;
    if (!table(data.profiles)) return invalid(file);
    for (const [name, profile] of Object.entries(data.profiles)) {
      if (!valid(profile) || builtins.includes(name)) return invalid(file);
      definitions.set(name, { profile, file });
    }
  }

  let name, source;
  for (const file of ['managed_config.toml', 'config.toml', 'GROK_SANDBOX', pin]) {
    const sandbox = files[file]?.sandbox;
    if (sandbox !== undefined && !table(sandbox)) return invalid(file);
    const value = file === 'GROK_SANDBOX' ? environment || undefined : sandbox?.profile;
    if (value === undefined) continue;
    if (typeof value !== 'string' || !/^[\w][\w.-]*$/.test(value)) return invalid(file);
    // Grok applies no sandbox for `none`, even where a file defines a profile by that name.
    name = value === 'none' ? 'off' : value;
    source = file;
  }
  const unchanged = { file: source || 'sandbox', rules: [] };
  if (!name) return unchanged;
  const { profile = {}, file = source } = definitions.get(name) ?? {};
  // A link or a different spelling on disk can still supply a definition missing from the tree.
  if (!definitions.has(name) && !builtins.includes(name)) return awaitProject ? unchanged : invalid(source);
  const base = profile.extends ?? (definitions.has(name) ? 'workspace' : name);
  const writes = profile.workspace_write ?? !['read-only', 'minimal'].includes(base);
  const offline = profile.restrict_network ?? ['strict', 'read-only', 'minimal'].includes(base);
  const workspace = !['devbox', 'off'].includes(base) && !profile.read_write?.length;
  // As a flag, `enabled` means `workspace` unless the user's own file defines it. A pin outranks the flag.
  const alias = name === 'enabled' && source !== pin && !files['sandbox.toml']?.profiles?.enabled;
  if (!alias && workspace && (required === 'workspace' || (!writes && offline && !profile.network))) {
    return { file, rules: [], args: ['--sandbox', name] };
  }
  // A flag cannot tighten a pin, even with the row's consent.
  if (source === pin) return { error: 'requirements.toml pins a sandbox incompatible with this role' };
  const rules = [];
  if (['strict', 'minimal', 'devbox'].includes(base)) rules.push('sandbox.' + base);
  if (profile.deny?.length) rules.push('sandbox.deny');
  if (profile.read_only?.length) rules.push('sandbox.read_only');
  if (profile.network) rules.push('sandbox.network');
  if (offline && (profile.restrict_network || required === 'workspace')) rules.push('sandbox.restrict_network');
  if (!writes && required === 'workspace') rules.push('sandbox.workspace_write');
  return { file, rules };
}

// Runs in the same target login environment as the other user-rule probes.
// Parse only existing files. Never relay parser output or absolute paths.
function inspectOnTarget(require, project, required, choose, checkout, parseConfig) {
  const fs = require('node:fs');
  const path = require('node:path');
  const home = process.env.GROK_HOME || path.join(require('node:os').homedir(), '.grok');
  const files = {};
  let file = 'GROK_HOME';
  try {
    if (!path.isAbsolute(home)) throw Error();
    for (file of ['requirements.toml', 'managed_config.toml', 'config.toml', 'sandbox.toml', '.grok/sandbox.toml']) {
      let input;
      if (file.startsWith('.') && checkout !== null) {
        input = Buffer.from(checkout[file], 'base64');
      } else {
        const location = file.startsWith('.') ? path.join(project, file) : path.join(home, file);
        const directory = path.dirname(location);
        if (!fs.lstatSync(directory, { throwIfNoEntry: false })) continue;
        if (!fs.statSync(directory).isDirectory()) throw Error();
        if (!fs.lstatSync(location, { throwIfNoEntry: false })) continue;
        if (!fs.statSync(location).isFile()) throw Error();
        input = fs.readFileSync(location);
      }
      if (!input.length) continue;
      if (!parseConfig) return { error: `cannot parse ${file}: the shared TOML reader, adapters/codex/user-rules.mjs, is missing` };
      const source = new TextDecoder('utf-8', { fatal: true }).decode(input);
      files[file] = parseConfig(source, new WeakMap());
    }
    return choose(files, process.env.GROK_SANDBOX, required, checkout?.['.grok/sandbox.toml'] === '');
  } catch {
    return { error: 'cannot read or parse ' + file };
  }
}

// Null when the tool set takes no sandbox flag: there is nothing a start could replace.
export async function probe(toolSet, { args, project, checkout }) {
  if (!Array.isArray(args)) return null;
  const end = args.indexOf('--');
  const flags = end < 0 ? args : args.slice(0, end);
  const matches = [];
  for (let i = 0; i < flags.length; i += 1) {
    const arg = flags[i];
    if (arg === '--sandbox' || (typeof arg === 'string' && arg.startsWith('--sandbox='))) matches.push(i);
  }
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    return `process.stdout.write(JSON.stringify(${JSON.stringify({ error: 'duplicate --sandbox option' })}))`;
  }
  const index = matches[0];
  const inline = args[index].startsWith('--sandbox=');
  const required = inline ? args[index].slice('--sandbox='.length) : flags[index + 1];
  // Replacing a profile must never consume a placeholder needed by buildHeadlessCommand.
  if (typeof required !== 'string' || !required || required.startsWith('-') || /\{[^{}]+\}/.test(required)) {
    return `process.stdout.write(JSON.stringify(${JSON.stringify({ error: 'missing value for --sandbox' })}))`;
  }
  const before = args.slice(0, index);
  const after = args.slice(index + (inline ? 1 : 2));
  // The TOML reader ships with another adapter. Load it late, so this module loads without it.
  let parseConfig = null;
  try {
    ({ parseConfig } = await import('../codex/user-rules.mjs'));
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  return `const report = (${inspectOnTarget})(require, ${JSON.stringify(project)}, ${JSON.stringify(required)}, ${sandboxChoice}, ${JSON.stringify(checkout)}, ${parseConfig});
if (report.args) report.args = ${JSON.stringify(before)}.concat(${inline ? "['--sandbox=' + report.args[1]]" : 'report.args'}, ${JSON.stringify(after)});
process.stdout.write(JSON.stringify(report));`;
}
