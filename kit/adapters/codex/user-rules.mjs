// Serialized with inspectOnTarget. Keep parser diagnostics on the pane machine.
export function losses(config, set, locate = () => {}) {
  const rules = [];
  const writes = set === 'build' || set === 'coordinate';
  const table = v => v && typeof v === 'object' && !Array.isArray(v);
  const key = k => /^[\w-]+$/.test(k) ? k : JSON.stringify(k);
  function record(path, value) {
    if (table(value)) {
      for (const [k, v] of Object.entries(value)) record(path + '.' + key(k), v);
    } else rules.push(path + '=' + JSON.stringify(value));
  }
  function uncertain(obj, name) {
    locate(obj, name);
    if (!rules.includes('config-uncertain')) rules.push('config-uncertain');
    return rules;
  }
  // A named config profile can load another file and override these settings.
  for (const name of Object.keys(config)) {
    if (['sandbox_mode', 'sandbox_workspace_write', 'default_permissions', 'permissions', 'profiles'].includes(name)) continue;
    if (/^(?:profile|permissions?|sandbox|deny)(?:_|$)/.test(name)) uncertain(config, name);
  }
  const mode = config.sandbox_mode;
  if (mode !== undefined && !['read-only', 'workspace-write', 'danger-full-access'].includes(mode)) uncertain(config, 'sandbox_mode');
  if (mode === 'read-only' && writes) record('sandbox_mode', mode);
  if (config.sandbox_workspace_write !== undefined) {
    const legacy = config.sandbox_workspace_write;
    if (!table(legacy)) uncertain(config, 'sandbox_workspace_write');
    else for (const [name, value] of Object.entries(legacy)) {
      if (name === 'writable_roots' && Array.isArray(value) && value.every(v => typeof v === 'string')) continue;
      if (!['exclude_tmpdir_env_var', 'exclude_slash_tmp', 'network_access'].includes(name) ||
          typeof value !== 'boolean') uncertain(legacy, name);
      else if (name === 'network_access' ? set === 'coordinate' && !value : writes && value) {
        record('sandbox_workspace_write.' + name, value);
      }
    }
  }
  const active = config.default_permissions;
  for (const name of ['permissions', 'profiles']) {
    if (config[name] !== undefined && !table(config[name])) uncertain(config, name);
  }
  if (active === undefined || active === ':workspace' || active === ':danger-full-access') return rules;
  if (active === ':read-only') {
    if (writes) record('default_permissions', active);
    return rules;
  }
  const seen = new Set();
  let name = active;
  let source = config;
  let field = 'default_permissions';
  while (name !== undefined) {
    if (typeof name !== 'string' || seen.has(name) || !table(config.permissions) ||
        !Object.hasOwn(config.permissions, name)) return uncertain(source, field);
    seen.add(name);
    const profile = config.permissions[name];
    if (!table(profile) || (name === active && !Object.keys(profile).length)) return uncertain(config.permissions, name);
    const path = 'permissions.' + key(name);
    for (const [k, v] of Object.entries(profile)) {
      if (k === 'description' && typeof v === 'string') continue;
      if (k === 'extends' && (v === ':workspace' || (v === ':read-only' && !writes))) continue;
      if (k === 'extends' && typeof v === 'string') {
        const parent = config.permissions[v];
        if (table(parent) && Object.keys(parent).every(key => key === 'description')) continue;
        record(path + '.extends', v);
      } else if (['filesystem', 'network'].includes(k) && table(v)) {
        record(path + '.' + key(k), v);
      } else uncertain(profile, k);
    }
    source = profile;
    field = 'extends';
    name = profile.extends;
    if (name === ':workspace' || name === ':read-only' || name === ':danger-full-access') break;
  }
  return rules;
}

// Parse whole statements so quoted text, comments and nested values cannot
// change where a rule starts. Keep source locations separate from user data.
export function parseConfig(source, locations) {
  const text = source.replace(/\r\n/g, '\n');
  let pos = 0;
  let current;
  let scanned = 0;
  let number = 1;
  function line() {
    while (scanned < pos) if (text[scanned++] === '\n') number++;
    return number;
  }
  function invalid() {
    throw Object.assign(new SyntaxError(), { location: current || { line: line() } });
  }
  function match(pattern) {
    pattern.lastIndex = pos;
    const token = pattern.exec(text)?.[0];
    if (token) pos += token.length;
    return token;
  }
  function take(token) {
    if (!text.startsWith(token, pos)) return false;
    pos += token.length;
    return true;
  }
  function space(lines = false) {
    do {
      match(/[ \t]+/y);
      if (lines) match(/#[^\n]*/y);
    } while (lines && take('\n'));
  }

  function string(value) {
    const quote = text[pos++];
    const multi = value && take(quote.repeat(2));
    if (multi) take('\n');
    let out = '';
    while (pos < text.length) {
      if (take(multi ? quote.repeat(3) : quote)) {
        if (multi && take(quote)) out += quote + (take(quote) ? quote : '');
        return out;
      }
      if (!multi && text[pos] === '\n') invalid();
      if (quote === '"' && take('\\')) {
        if (multi && match(/[ \t]*\n[ \t\n]*/y)) continue;
        const escape = text[pos++];
        const simple = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
        if (Object.hasOwn(simple, escape)) out += simple[escape];
        else {
          const hex = escape === 'u' ? match(/[\da-fA-F]{4}/y)
            : escape === 'U' ? match(/[\da-fA-F]{8}/y) : null;
          const code = parseInt(hex, 16);
          if (!hex || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) invalid();
          out += String.fromCodePoint(code);
        }
      } else out += text[pos++];
    }
    invalid();
  }

  function keys() {
    const names = [];
    current = { line: line() };
    do {
      space();
      const name = /["']/.test(text[pos]) ? string(false) : match(/[\w-]+/y);
      if (name === undefined) invalid();
      names.push(name);
      current.key = names.join('.');
      space();
    } while (take('.'));
    return names;
  }

  function scalar() {
    const token = match(/\d{4}-\d\d-\d\d[ Tt]\d[^ \t\n,#\]}]*/y) || match(/[^ \t\n,#\]}]+/y);
    if (!token) invalid();
    if (token === 'true' || token === 'false') return token === 'true';
    if (/^(?:0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/.test(token) ||
        /^[+-]?(?:inf|nan|(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[Ee][+-]?\d(?:_?\d)*)?)$/.test(token)) {
      return Number(token.replaceAll('_', ''));
    }
    const date = token.match(/^(\d{4})-(\d\d)-(\d\d)(?:[ Tt](.+))?$/);
    if (date) {
      const [, year, month, day, time] = date;
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const days = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      if (!(day >= 1 && day <= days[+month])) invalid();
      if (!time) return token;
    }
    const time = (date?.[4] ?? token).match(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?([Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/);
    if (!time || (!date && time[1])) invalid();
    return token;
  }

  // Only implicit parents may later be declared by a header. Inline
  // tables and normal arrays cannot be extended by a later statement.
  const kinds = new WeakMap();
  function table(kind) {
    const obj = Object.create(null);
    kinds.set(obj, kind);
    locations.set(obj, new Map());
    return obj;
  }
  function put(obj, name, value) {
    if (Object.hasOwn(obj, name)) invalid();
    locations.get(obj).set(name, current);
    obj[name] = value;
    return value;
  }
  function parent(obj, names, header) {
    for (const name of names) {
      let next = obj[name];
      if (next === undefined) next = put(obj, name, table('implicit'));
      if (header && kinds.get(next) === 'list') next = next.at(-1);
      const kind = kinds.get(next);
      if (!['implicit', 'dotted', 'header'].includes(kind)) invalid();
      if (!header) {
        if (kind === 'header') invalid();
        kinds.set(next, 'dotted');
      }
      obj = next;
    }
    return obj;
  }
  function assignment(obj) {
    const names = keys();
    const last = names.pop();
    const target = parent(obj, names, false);
    if (!take('=')) invalid();
    space();
    const location = current;
    const item = value();
    current = location;
    put(target, last, item);
  }
  function value() {
    if (/["']/.test(text[pos])) return string(true);
    const array = take('[');
    if (!array && !take('{')) return scalar();
    const result = array ? [] : table('inline');
    const close = array ? ']' : '}';
    space(array);
    if (take(close)) return result;
    while (true) {
      if (array) result.push(value());
      else assignment(result);
      space(array);
      if (take(close)) return result;
      if (!take(',')) invalid();
      space(array);
      if (array && take(close)) return result;
    }
  }

  const root = table('header');
  let section = root;
  space(true);
  while (pos < text.length) {
    if (take('[')) {
      const list = take('[');
      const names = keys();
      const last = names.pop();
      if (!take(list ? ']]' : ']')) invalid();
      const target = parent(root, names, true);
      if (list) {
        if (target[last] === undefined) kinds.set(put(target, last, []), 'list');
        if (kinds.get(target[last]) !== 'list') invalid();
        section = table('header');
        target[last].push(section);
      } else {
        section = target[last] ?? put(target, last, table('implicit'));
        if (kinds.get(section) !== 'implicit') invalid();
        kinds.set(section, 'header');
        locations.get(target).set(last, current);
      }
    } else assignment(section);
    space();
    match(/#[^\n]*/y);
    if (pos < text.length && !take('\n')) invalid();
    space(true);
  }
  const control = text.search(/[\x00-\x08\x0b-\x1f\x7f]/);
  if (control >= 0) {
    current = { line: text.slice(0, control).split('\n').length };
    invalid();
  }
  return root;
}

// Run in a fresh CommonJS process locally or over the target's login shell.
// Never echo parser diagnostics or unrelated settings.
// A review selects its own permission profile, `own`. `error` says why a file could widen it; no row accepts that.
// `project` marks the repo's own file: `error` then
// also says it names an MCP server, which Codex would start, or cannot be read.
export function inspectOnTarget(require, env, set, findLosses, parse = parseConfig, own = null, project = false) {
  const fs = require('node:fs');
  const path = require('node:path');
  const review = set === 'review' || set === 'review-headless';
  const home = env.CODEX_HOME || path.join(require('node:os').homedir(), '.codex');
  const file = path.join(home, 'config.toml');
  try {
    if (!path.isAbsolute(home)) throw Error();
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!entry) {
      // A dangling home symlink is not an empty home.
      if (fs.lstatSync(home, { throwIfNoEntry: false })) fs.statSync(home);
      return { file, rules: [] };
    }
    if (!fs.statSync(file).isFile()) throw Error();
    const source = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
    const locations = new WeakMap();
    let config;
    try {
      config = parse(source, locations);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const location = protectionIn(source);
      if (location && review) {
        return { file, rules: [], error: file + ' cannot be read, and ' + describe(location) + ' may widen the review. Fix the file or use another row.' };
      }
      if (project) return { file, rules: [], error: unread() };
      return location ? { file, rules: ['config-uncertain'], reason: describe(location) } : { file, rules: [] };
    }
    const widens = review && widening(config);
    if (widens) return { file, rules: [], error: file + ' ' + widens };
    if (project && config.mcp_servers !== undefined) {
      return { file, rules: [], error: file + ' sets mcp_servers, and Codex would start the programs it names. Remove it or use another row.' };
    }
    const reasons = new Set();
    const rules = findLosses(config, set, (obj, name) => {
      const location = locations.get(obj)?.get(name);
      if (location) reasons.add(describe(location));
    });
    return reasons.size ? { file, rules, reason: [...reasons].join(', ') } : { file, rules };
  } catch (error) {
    const report = { file, rules: ['config-uncertain'] };
    if (error.location) report.reason = describe(error.location);
    // ENOTDIR: `.codex` is a plain file, so there is no config in it.
    if (project && error.code !== 'ENOTDIR') report.error = unread();
    return report;
  }

  function unread() {
    return file + ' cannot be read, so it may name an MCP server for Codex to start. Fix the file or use another row.';
  }

  // Codex merges a same-named table into the start line's profile. By its docs a sandbox mode
  // switches permission profiles off, although 0.179.0 lets the start line win.
  function widening(config) {
    const selected = typeof config.profile === 'string' ? config.profiles?.[config.profile] : undefined;
    if (config.sandbox_mode !== undefined || selected?.sandbox_mode !== undefined) {
      return 'sets sandbox_mode, which can replace the review\'s permission profile. Remove it or use another row.';
    }
    if (own && config.permissions && Object.hasOwn(config.permissions, own)) {
      return 'names this start\'s permission profile. Start again for a new name.';
    }
  }

  // Scan independently of the failed statement. Consume quoted text before
  // treating a hash as a comment, including in multi-line values.
  function protectionIn(source) {
    const tokens = /#[^\n]*|"""(?:\\[\s\S]|[^\\])*?"{3,5}|'''[\s\S]*?'{3,5}|"(?:\\[^\n]|[^"\\\n])*"|'[^'\n]*'|[\w-]+|\[\[?|\S/g;
    let previous;
    for (const match of source.matchAll(tokens)) {
      let key = match[0];
      if (key.startsWith('#')) continue;
      const before = previous;
      // An opening bracket after an assignment or inside an array starts
      // another value. A quoted item there must never become a diagnostic.
      previous = key.startsWith('[') && !['=', ',', '[', '[['].includes(before) ? '<header>' : key;
      if (/^(?:"""|''')/.test(key)) continue;
      const after = source.slice(match.index + key.length);
      if (!/^[ \t]*[.=]/.test(after) && before !== '<header>' && before !== '.') continue;
      if (/^["']/.test(key)) {
        const basic = key.startsWith('"');
        key = key.slice(1, -1);
        if (basic) key = key.replace(/\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|.)/g,
          (_, escape) => escape.length === 1 ? escape : String.fromCodePoint(parseInt(escape.slice(1), 16)));
      }
      if (/(?:^|_)(?:permissions?|deny|sandbox|approval|profile)(?:_|s|$)/i.test(key)) {
        return { line: source.slice(0, match.index).split('\n').length, key };
      }
    }
  }

  function describe({ line, key }) {
    return 'line ' + line + (key ? ' key ' + JSON.stringify(key) : '');
  }
}

// The project files Codex would load over the user's: one in each folder from the start folder up to the
// checkout's top, and the rules folder beside it. `userFile` is the user's own
// config: a folder walk that reaches it or its rules, as in a repo at the home folder, has not found a file of the repo's.
export function inspectProject(require, project, inspect, userFile) {
  const fs = require('node:fs');
  const path = require('node:path');
  const real = file => { try { return fs.realpathSync(file); } catch { return null; } };
  const users = real(userFile);
  const usersRules = real(path.join(path.dirname(userFile), 'rules'));
  const folders = [];
  for (let dir = path.resolve(project); ; dir = path.dirname(dir)) {
    folders.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) break;
    if (dir === path.dirname(dir)) { folders.length = 1; break; }
  }
  for (const dir of folders) {
    const home = path.join(dir, '.codex');
    const found = real(path.join(home, 'config.toml'));
    const { error } = inspect(home, found === null || found !== users);
    if (error) return error;
    const rules = path.join(home, 'rules');
    const at = real(rules);
    if (at !== null && at === usersRules) continue;
    let names;
    try {
      names = fs.readdirSync(rules);
    } catch (failure) {
      if (failure.code === 'ENOENT' || failure.code === 'ENOTDIR') continue;
      return rules + ' cannot be read, so it may let Codex run a command outside the sandbox. Fix the folder or use another row.';
    }
    // A rule can allow a command, and the file is not read to find out.
    if (names.some(name => name.endsWith('.rules'))) {
      return rules + ' holds rules, and Codex runs a command they allow outside the sandbox. Take the .rules files out of the branch or use another row.';
    }
  }
}

// The sets that read a branch nobody has checked yet. All read the project's file.
const readsProject = set => set === 'review' || set === 'review-headless' || set === 'read-only';
// Dispatch asks again once a new checkout is made, with `project` then set to it.
export const readsNewCheckout = readsProject;

export function probe(set, { args = [], project } = {}) {
  const own = args.map(arg => /^default_permissions="([\w-]+)"$/.exec(arg)?.[1]).find(Boolean) ?? null;
  const checks = readsProject(set) && project;
  return `const inspect = (env, project) => (${inspectOnTarget})(require, env, ${JSON.stringify(set)}, ${losses}, ${parseConfig}, ${JSON.stringify(own)}, project);
const report = inspect(process.env);
${checks ? `report.error ??= (${inspectProject})(require, ${JSON.stringify(project)}, (home, own) => inspect({ CODEX_HOME: home }, own), report.file);` : ''}
process.stdout.write(JSON.stringify(report));`;
}
