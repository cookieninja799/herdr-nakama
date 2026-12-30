#!/usr/bin/env node
// The installer calls setupCrew before copying anything. Later, run this script
// from the repo root to replace just the first builder or reviewer. With only
// --start-command it changes nothing and prints the line that starts a navigator.
import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { checkStaffing, ROLE_JOBS, ROLES } from './staffing.mjs';
import { launchProblems, shellQuote } from './dispatch-core.mjs';
import { ADAPTER_DIRS, overrideRoot, resolveKit, rootOverride } from './kit-paths.mjs';
import { HIDDEN, onPath } from './on-path.mjs';

const USAGE = [
  'Usage:',
  '  setup-crew [--builder <harness:model>] [--reviewer <harness:model>] [--dry-run]',
  '  setup-crew --start-command',
  '  setup-crew --sync-settings [--harness <name>] [--dry-run]',
  '--sync-settings adds missing settings for staffed harnesses without changing the crew.',
  '--harness limits the sync to one installed harness, even if local staffing omits it.',
  '--builder replaces the first builder, --reviewer the first reviewer.',
  '--dry-run writes nothing.',
  '--start-command changes nothing and prints the line that starts a navigator.',
].join('\n');
const file = 'docs/agents/staffing.json';
const read = path => fs.readFileSync(path, 'utf8');
const label = row => `${row.harness}:${row.model}`;
const LIST_TIMEOUT = 10_000;
const LIST_ROWS = 12;
// How long to wait on a quiet pipe before taking the suggestions.
const PIPE_WAIT = 2_000;
const CANCELLED = 'Setup cancelled. Nothing was written.';
const TYPE_A_NAME = 'Type a name';
// A harness's own model list, read as its adapter's `modelList` says, into
// [{ model, provider?, backend? }]. See the adapter contract.
function readModels({ format, array, id, where = {}, pattern, makers, backends }, text) {
  let found;
  if (format === 'json') {
    found = JSON.parse(text)[array]
      .filter(entry => Object.entries(where).every(([key, value]) => entry[key] === value))
      .map(entry => ({ model: entry[id] }));
  } else {
    const match = new RegExp(pattern);
    found = text.split(/\r?\n/).flatMap(l => {
      const { model, backend } = l.match(match)?.groups ?? {};
      return model ? [{ model: model.trim(), ...(backend ? { backend } : {}) }] : [];
    });
  }
  // A name the harness could be started with; anything else was misread.
  found = found.filter(m => typeof m.model === 'string' && /^\S+$/.test(m.model));
  if (backends) found = found.filter(m => backends.includes(m.backend));
  if (makers) {
    found = found.map(m => ({ ...m, provider: makers[m.model.split('-')[0]] })).filter(m => m.provider);
  }
  return found;
}

function output(command, args, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let text = '';
    // Do not wait for the pipe: a child of the command can hold it open.
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdout.destroy();
      reject(new Error('timed out'));
    }, timeout);
    child.stdout.setEncoding('utf8').on('data', chunk => { text += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(text);
      else reject(new Error('failed'));
    });
  });
}

// Each harness's models: its own list where it has one, else the kit's starter list.
async function findModels(adapters, timeout, log) {
  return Promise.all(adapters.map(async adapter => {
    const { name, starter, providers } = adapter;
    const starters = starter ? [...new Set([starter.builder, starter.reviewer])]
      .map(model => ({ model, provider: starter.provider })) : [];
    const { modelList } = adapter;
    if (!modelList) return { adapter, models: starters };
    let found = [], problem = 'no models listed';
    try {
      found = readModels(modelList, await output(adapter.start.command, modelList.args, timeout));
    } catch (error) { problem = error.message; }
    if (found.length) {
      return { adapter, listed: true, models: found.map(m => ({ provider: providers[0], ...m })) };
    }
    log(`${name}: could not list its models (${problem}); ` + (starter
      ? `showing the kit's starter list of ${starter.dated}.` : 'it has no starter list to show.'));
    return { adapter, models: starters };
  }));
}

// Word-wraps to the terminal's width, so nothing is clipped and each line written is one row.
function wrap(text, width) {
  const rows = [];
  let rest = text;
  while (rest.length > width) {
    let cut = rest.lastIndexOf(' ', width);
    if (cut <= 4) cut = width;
    rows.push(rest.slice(0, cut));
    rest = '    ' + rest.slice(cut).trimStart();
  }
  return [...rows, rest];
}

// Arrow keys move, Enter picks. Resolves to the chosen index.
function arrowPick({ input, output: out }, title, items, start) {
  return new Promise((resolve, reject) => {
    let at = start, top = 0, drawn = 0;
    const columns = () => Math.max(8, (out.columns || 80) - 1);
    const head = wrap(title, columns());
    const hint = at => wrap(`  (${at} of ${items.length}; arrows move, Enter picks)`, columns());
    function draw() {
      const width = columns();
      // Leave room for the title above, the hint below and the empty row after it.
      const room = (out.rows || 24) - head.length - hint(items.length).length - 1;
      const size = Math.max(1, Math.min(LIST_ROWS, room));
      const blocks = items.map((item, i) => wrap(`${i === at ? '>' : ' '} ${i + 1}. ${item}`, width));
      const height = (from, to) => blocks.slice(from, to + 1).flat().length;
      top = Math.min(top, at);
      while (top < at && height(top, at) > size) top++;
      let end = at;
      while (end + 1 < blocks.length && height(top, end + 1) <= size) end++;
      const view = blocks.slice(top, end + 1).flat();
      if (top > 0 || end + 1 < items.length) {
        view.push(...hint(at + 1));
      }
      out.write((drawn ? `\x1b[${drawn}A\x1b[J` : '') + view.join('\n') + '\n');
      drawn = view.length;
    }
    function done(finish, value) {
      input.removeListener('keypress', onKey);
      input.setRawMode(false);
      input.pause();
      finish(value);
    }
    function onKey(_, key = {}) {
      if (key.ctrl && (key.name === 'c' || key.name === 'd')) {
        done(reject, new Error(CANCELLED));
      } else if (key.name === 'return' || key.name === 'enter') {
        done(resolve, at);
      } else if (key.name === 'up' || key.name === 'down') {
        at = (at + (key.name === 'up' ? items.length - 1 : 1)) % items.length;
        draw();
      }
    }
    out.write(head.join('\n') + '\n');
    emitKeypressEvents(input);
    input.setRawMode(true);
    input.on('keypress', onKey);
    input.resume();
    draw();
  });
}

function typeLine({ input, output: out }, prompt) {
  return new Promise((resolve, reject) => {
    const reader = createInterface({ input, output: out });
    let answered = false;
    reader.on('close', () => {
      if (!answered) reject(new Error(CANCELLED));
    });
    reader.question(prompt + ' ', answer => {
      answered = true;
      reader.close();
      resolve(answer);
    });
  });
}

function starterRow(adapter, job) {
  const { harness, starter } = adapter;
  return { harness, model: starter[job], provider: starter.provider, rung: 'standard', when: 'default' };
}

const sameModel = (a, b) => label(a) === label(b) && a.backend === b.backend;

function listedRow({ harness }, { model, provider, backend }) {
  return { harness, model, provider, ...(backend ? { backend } : {}), rung: 'standard', when: 'default' };
}

function validate(crew) {
  const { errors, warnings } = checkStaffing(crew);
  if (!errors.length) return warnings;
  throw new Error([...errors, 'Adjust the crew and try again.'].join('\n'));
}

// A pipe or a file can hold answers; a socket or /dev/null does not.
function canHoldAnswers(input) {
  if (input !== process.stdin) return true;
  try {
    const stat = fs.fstatSync(0);
    return stat.isFIFO() || stat.isFile();
  } catch { return false; }
}

// Reads one line each time a question needs it, so a writer that keeps the pipe
// open holds nothing up. A quiet pipe counts as ended, and is said aloud.
function pipedAnswers(input, onQuiet) {
  const reader = createInterface({ input, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  let over = false;
  function close() {
    over = true;
    reader.close();
    input.pause();
  }
  async function next() {
    if (over) return undefined;
    let timer;
    const quiet = new Promise(resolve => { timer = setTimeout(resolve, PIPE_WAIT); });
    const read = await Promise.race([lines.next(), quiet]);
    clearTimeout(timer);
    if (read && !read.done) return read.value;
    close();
    if (!read) onQuiet();
    return undefined;
  }
  return { next, close };
}

async function proposeCrew({ adapters, supported, existing, calls, flags, asking, arrows, line, found, log }) {
  // Without a list the starters stand. A starter the list lacks gives way to a listed model.
  const rows = job => adapters.flatMap(adapter => {
    const entry = found.find(f => f.adapter === adapter);
    const { starter } = adapter;
    if (!entry?.listed) return starter ? [starterRow(adapter, job)] : [];
    const pick = entry.models.find(m => m.model === starter?.[job])
      ?? entry.models[job === 'reviewer' && entry.models.length > 1 ? 1 : 0];
    return [listedRow(adapter, pick)];
  });
  const lookup = row => adapters.find(a => a.harness === row.harness);
  const canStart = (role, row) => lookup(row) && !launchProblems(lookup(row), row, role).length;
  const crew = existing ? structuredClone(existing) : { roles: {}, calls };
  const { roles } = crew;

  if (!existing && !rows('builder').length) {
    throw new Error(`${adapters[0].harness} has no starter models. Add hand-written rows in ${file}.`);
  }

  // A typed name, as a flag or at a question, read into a row.
  function typedRow(job, answer, suggested) {
    const notes = [];
    const adapter = adapters.find(a => answer === a.harness || answer.startsWith(a.harness + ':'));
    if (!adapter && answer.includes(':')) throw new Error(`Choose a listed harness for ${job}.`);
    const selected = adapter ?? lookup(suggested);
    if (!selected) throw new Error(`Choose a listed harness for ${job}.`);
    if (!selected.starter) throw new Error(`${selected.harness} has no starter models. Add a hand-written row in ${file}.`);
    const row = starterRow(selected, job);
    let choice = answer;
    if (adapter) choice = answer === adapter.harness ? row.model : answer.slice(adapter.harness.length + 1);
    const { starter, providers } = selected;
    // A model pin can contain @. Only a listed maker at the end is a suffix.
    const at = choice.lastIndexOf('@');
    const tail = at < 0 ? undefined : choice.slice(at + 1);
    const provider = providers.includes(tail) ? tail : undefined;
    if (providers.length === 1 && at >= 0 && !provider && !/^\d+$/.test(tail)) {
      notes.push(`warning: unknown maker @${tail}. Keeping it in the model ID. If you meant a provider, use @${providers[0]}.`);
    }
    const model = provider ? choice.slice(0, at) : choice;
    const known = model === starter.builder || model === starter.reviewer;
    const allowed = known ? [starter.provider] : providers;
    if ((provider !== undefined && !allowed.includes(provider))
      || (allowed.length > 1 && (!adapter || !provider))) {
      throw new Error(`Use harness:model@provider for ${job}. Choose the model maker from ${allowed.join(', ')}.`);
    }
    if (!model || /\s/.test(model)) throw new Error(`Use harness:model for ${job}.`);
    row.model = model;
    row.provider = provider ?? allowed[0];
    return { row, notes };
  }

  function picked(row, current) {
    if (current && sameModel(current, row) && current.provider === row.provider) return current;
    const starter = lookup(row).starter;
    if (row.model !== starter?.builder && row.model !== starter?.reviewer) log(`The kit has not tested model ${row.model}.`);
    return row;
  }

  function typed(job, answer, suggested, current) {
    const { row, notes } = typedRow(job, answer, suggested);
    notes.forEach(note => log(note));
    return picked(row, current);
  }

  // The list for one question: the current row if it is not on it, every model, then a typed name.
  function options(job, suggested, current) {
    const list = found.flatMap(({ adapter, models: entries }) => entries.map(m => listedRow(adapter, m)));
    const same = row => sameModel(row, suggested);
    if (!list.some(same)) list.unshift(suggested);
    const mark = Math.max(0, list.findIndex(row => same(row) && row.provider === suggested.provider));
    const dated = lookup(suggested)?.starter?.dated;
    const items = list.map((row, i) => {
      const notes = row.backend ? [row.backend] : [];
      if (i === mark) notes.push(current ? 'current' : `suggested${dated ? ', starter list of ' + dated : ''}`);
      if (!lookup(row)?.wellTested) notes.push('lightly tested');
      return label(row) + (notes.length ? `  (${notes.join('; ')})` : '');
    });
    return { list, items: [...items, TYPE_A_NAME], mark };
  }

  // Asks until the answer is clear; answers already given are kept.
  async function askFor(job, role, suggested, current) {
    const { list, items, mark } = options(job, suggested, current);
    // Nothing here tries a harness's account, and the suggestion may be one with no sign-in.
    const title = `${job} (${role}): ${ROLE_JOBS[role]}.` + (job === 'reviewer' ? ' Sign-in not checked.' : '');
    const numbered = [title, ...items.map((item, i) => `${i === mark ? '>' : ' '} ${i + 1}. ${item}`),
      `Number, or harness:model [${mark + 1}]:`].join('\n');
    let missed = false;
    for (;;) {
      let answer;
      if (arrows) {
        const at = await arrows(title, items, mark);
        answer = String(at + 1);
      } else {
        answer = (await line(numbered, missed)).trim();
      }
      if (!answer) answer = String(mark + 1);
      if (answer === String(items.length)) {
        answer = (await line('Name (harness:model):', true)).trim();
        if (!answer) {
          missed = true;
          continue;
        }
      }
      if (/^\d+$/.test(answer) && list[answer - 1]) return picked(list[answer - 1], current);
      // A raw model ID can itself look like another harness's qualified label. A known harness
      // prefix, offered or not, is never read as part of one; nor is a row's own label.
      const qualified = row => answer === label(row) || answer === `${label(row)}@${row.provider}`;
      const explicit = supported.some(a => answer.startsWith(a.harness + ':')) || list.some(qualified);
      const named = explicit ? qualified : row => row.model === answer;
      const matches = list.filter(named);
      const adapter = adapters.find(a => answer === a.harness || answer.startsWith(a.harness + ':'));
      let problem = 'Pick from the list, or type harness:model.';
      if (matches.some(row => row.harness !== matches[0].harness)) {
        problem = 'It is listed on more than one harness. Type harness:model or pick it by number.';
      } else if (named(suggested)) {
        return picked(suggested, current);
      } else if (matches.length) {
        if (matches.every(row => row.backend === matches[0].backend)) return picked(matches[0], current);
        problem = 'It is listed on more than one backend; pick it by number.';
      } else if (adapter && !adapter.starter && adapter.modelList?.backends) {
        const model = answer.slice(adapter.harness.length + 1);
        if (/^\S+$/.test(model)) return picked(await withBackend(adapter, model), current);
        problem = `Use ${adapter.harness}:model.`;
      } else if (adapter) {
        try { return typed(job, answer, suggested, current); } catch (error) { problem = error.message; }
      }
      unclear(answer, problem);
      missed = true;
    }
  }

  function unclear(answer, problem) {
    log(`Not understood: ${answer}. ${problem}`);
  }

  // A harness with no starter models needs to be told where a typed model runs.
  async function withBackend(adapter, model) {
    const { backends } = adapter.modelList;
    for (;;) {
      const backend = (await line(`Backend (${backends.join(', ')}):`, true)).trim();
      if (backends.includes(backend)) return listedRow(adapter, { model, backend, provider: adapter.providers[0] });
      unclear(backend, 'Type one of the listed backends.');
    }
  }

  async function choose(job, role, recommendation) {
    const current = roles[role]?.[0];
    const suggested = current ?? recommendation;
    if (!suggested) throw new Error(`Add a harness with a starter ${job} model.`);
    if (flags[job] !== undefined) {
      const answer = flags[job].trim();
      return answer ? typed(job, answer, suggested, current) : suggested;
    }
    return asking ? askFor(job, role, suggested, current) : suggested;
  }

  const builder = await choose('builder', 'shipwright', rows('builder')[0]);
  const reviewers = [...rows('reviewer'), ...rows('builder')].filter(r => r.model !== builder.model);
  const recommended = reviewers.find(r => r.provider !== builder.provider) ?? reviewers[0] ?? { ...builder };
  const reviewer = await choose('reviewer', 'swordsman', recommended);
  const previousBuilder = roles.shipwright?.[0];
  const previousReviewer = roles.swordsman?.[0];
  roles.shipwright = [builder, ...(roles.shipwright?.slice(1) ?? [])];
  if (reviewer !== previousReviewer) {
    reviewer.reviews = [...new Set(roles.shipwright.map(r => r.provider))];
  } else if (builder.provider !== previousBuilder?.provider) {
    // Keep custom coverage unless the checker would now reject self-coverage.
    const covered = reviewer.reviews.filter(p => p !== reviewer.provider || roles.shipwright.some(r => r.provider === p));
    reviewer.reviews = [...new Set([...covered, builder.provider])];
  }
  roles.swordsman = [reviewer, ...(roles.swordsman?.slice(1) ?? [])];

  const unavailable = [];
  for (const role of ROLES) {
    if (!roles[role]) {
      const candidates = [builder, reviewer, ...rows('builder')];
      const pick = candidates.find(row => canStart(role, row)) ?? builder;
      const { reviews, ...row } = pick;
      // The doctor starts a step above the builder: past the middle of the harness's levels, or past the builder's own.
      const levels = role === 'doctor' ? lookup(row)?.effort?.levels : undefined;
      if (levels) row.effort = levels[Math.min(levels.length - 1, Math.max(Math.floor((levels.length + 1) / 2), levels.indexOf(row.effort) + 1))];
      roles[role] = [row];
    }
    if (!canStart(role, roles[role][0])) unavailable.push(role);
  }
  const warnings = validate(crew);
  for (const role of ROLES) {
    const old = existing?.roles[role]?.[0];
    const next = roles[role][0];
    const showProvider = old && old.provider !== next.provider;
    const showBackend = old && old.backend !== next.backend;
    const display = row => (showProvider ? `${label(row)}@${row.provider}` : label(row))
      + (showBackend && row.backend ? ` (${row.backend})` : '');
    const change = old && display(old) !== display(next) ? display(old) + ' → ' : '';
    log(`  ${role} → ${change}${display(next)}`);
  }
  for (const warning of warnings) log(`warning: ${warning}`);
  if (unavailable.length) {
    log(`Cannot start yet: ${unavailable.join(', ')}.` + (unavailable.includes('helmsman')
      ? ' A helmsman runs every batch; as an exception, the navigator runs the tickets until one can start.' : ''));
  }
  return crew;
}

const shellWord = text => /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

// What a person types to start a navigator: the adapter's own launcher, which takes no model,
// or its program with the start arguments up to the staffed model.
export function startCommand(adapter, row, adaptersDir = ADAPTER_DIRS[0]) {
  if (adapter.coordinateScript) return `node ${adaptersDir}/${adapter.coordinateScript}`;
  const { command, args } = adapter.start;
  const words = args.slice(0, args.indexOf('{model}') + 1)
    .map(arg => arg.replace(/^\{(model|backend)\}$/, (_, key) => row?.[key] ?? ''));
  return [command, ...(words.every(Boolean) ? words.map(shellWord) : [])].join(' ');
}

// With `write` false it asks and returns the crew, for a caller that writes it later.
export async function setupCrew({ target, adaptersDir, args, install = false, write = true, log = console.log, question,
  input = process.stdin, output: out = process.stderr, listTimeout = LIST_TIMEOUT }) {
  const { values: flags } = parseArgs({ args, options: {
    builder: { type: 'string' }, reviewer: { type: 'string' }, 'dry-run': { type: 'boolean' },
  } });
  const dryRun = flags['dry-run'];
  const supported = fs.readdirSync(adaptersDir).sort().map(name => join(adaptersDir, name, 'adapter.json'))
    .filter(path => fs.existsSync(path)).map(path => JSON.parse(read(path)));
  const terminal = { input, output: out };
  const flagged = flags.builder !== undefined || flags.reviewer !== undefined;
  // A run with flags and no terminal keeps its old defaults: folder order.
  if (!flagged || question || input.isTTY) {
    supported.sort((a, b) => (a.suggestOrder ?? Infinity) - (b.suggestOrder ?? Infinity) || 0);
  }
  const adapters = supported.filter(a => onPath(a.start.command) === 'found');
  // Named but not offered: setup cannot run a hidden harness to read its models.
  const hidden = supported.filter(a => onPath(a.start.command) === 'hidden');
  const hiddenLine = a => `${a.harness} (${HIDDEN}). To use it, run setup again outside the sandbox.`;
  if (!adapters.length) {
    throw new Error(hidden.length
      ? ['No supported harness can run from this session.', ...hidden.map(hiddenLine)].join('\n')
      : 'No supported harness on PATH. Install one of: ' + supported.map(a => `${a.name} (${a.start.command})`).join(', '));
  }
  const path = join(target, file);
  // The installer prints this one line in its ending.
  function sayStart(crew) {
    const row = crew?.roles?.navigator?.[0];
    const staffed = supported.find(a => a.harness === row?.harness);
    const missing = staffed && !adapters.includes(staffed) && !hidden.includes(staffed);
    const adapter = staffed ?? adapters[0];
    const plain = adapter.start.command;
    const command = startCommand(adapter, staffed && row);
    const why = adapter.coordinateScript ? ', which lacks the rules that let dispatch and land run' : '';
    log(`start Start every navigator session with \`${command}\`` + (command === plain ? '' : `, not a plain ${plain}${why}`)
      + (missing ? ` (${plain} is missing: it is not on PATH)` : ''));
  }
  if (install && fs.existsSync(path)) {
    log(`keep ${file}`);
    for (const adapter of hidden) log('  ' + hiddenLine(adapter));
    let kept;
    // Reading a pipe would wait forever.
    try { if (fs.statSync(path).isFile()) kept = JSON.parse(read(path)); } catch { /* Leave even invalid files alone. */ }
    sayStart(kept);
    return;
  }
  for (const choice of [flags.builder, flags.reviewer]) {
    const asked = hidden.find(a => choice?.trim().split(':')[0] === a.harness);
    if (asked) throw new Error(hiddenLine(asked));
  }
  const existing = fs.existsSync(path) ? JSON.parse(read(path)) : null;
  // The shared call graph is independent of the kit repo's staffing rows.
  const calls = existing ? existing.calls : JSON.parse(read(join(adaptersDir, '..', file))).calls;
  const interactive = !dryRun && !question && Boolean(input.isTTY);
  // With no terminal and no flags, lines on the input answer the numbered list.
  const reader = !dryRun && !question && !input.isTTY && !flagged && canHoldAnswers(input)
    ? pipedAnswers(input, () => out.write(`Nothing arrived in ${PIPE_WAIT / 1000} s; taking the suggestions.\n`))
    : undefined;
  // The first line is read now: an empty pipe takes the suggestions without prompting.
  let first = await reader?.next();
  const piped = first !== undefined;
  const show = interactive || piped ? text => out.write(text + '\n') : log;
  // Past the last piped answer a question takes its suggestion, but a follow-up
  // or a question asked again has no safe default.
  async function pipedLine(prompt, followUp) {
    const answer = first ?? await reader.next();
    first = undefined;
    if (answer === undefined && followUp) throw new Error('The piped answers ran out. Nothing was written.');
    out.write(`${prompt} ${answer ?? ''}\n`);
    return answer ?? '';
  }
  show(interactive ? 'Harnesses on PATH:' : 'Harnesses on PATH and starter models:');
  for (const { harness, starter, providers, wellTested } of adapters) {
    const mark = wellTested ? '' : ' [lightly tested]';
    show(starter ? `  ${harness}${mark} (${starter.dated}) builder ${starter.builder}, reviewer ${starter.reviewer}`
      : `  ${harness}${mark} (no starter models)`);
    if (starter && providers.length > 1) {
      show(`    For other models use harness:model@provider. Providers: ${providers.join(', ')}.`);
    }
  }
  for (const adapter of hidden) show('  ' + hiddenLine(adapter));
  const canMove = interactive && typeof input.setRawMode === 'function' && out.isTTY && process.env.TERM !== 'dumb';
  let crew;
  try {
    const asking = !dryRun && Boolean(question || interactive || piped);
    // Fresh unattended runs take the same suggestions as pressing Enter.
    const discover = asking ? !(flags.builder && flags.reviewer) : !existing && !flagged;
    crew = await proposeCrew({ adapters, supported, existing, calls, flags, asking, log: show,
      found: discover ? await findModels(adapters, listTimeout, show) : [],
      arrows: canMove ? (title, items, start) => arrowPick(terminal, title, items, start) : undefined,
      line: question ? async prompt => question(prompt)
        : piped ? pipedLine
          : prompt => typeLine(terminal, prompt),
    });
  } finally { reader?.close(); }

  log(`${existing ? 'update' : 'create'} ${file}`);
  if (!dryRun && write) {
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, JSON.stringify(crew, null, 2) + '\n');
    if (!install) {
      const manifest = join(target, '.herdr-nakama/manifest');
      const lines = fs.existsSync(manifest) ? read(manifest).split('\n').filter(l => l && !l.endsWith(' ' + file)) : [];
      fs.mkdirSync(dirname(manifest), { recursive: true });
      fs.writeFileSync(manifest, [...lines, 'generated ' + file, ''].join('\n'));
    }
  }
  if (install) sayStart(crew);
  return crew;
}

// The file a path ends at, links followed, even when that file does not exist yet.
function linkedFile(path) {
  try {
    return fs.realpathSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT' || !fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return path;
    return linkedFile(resolve(fs.realpathSync(dirname(path)), fs.readlinkSync(path)));
  }
}

// Match git hash-object --no-filters for kit updates, including SHA-256 repos.
// A missing file has a distinct stamp from an empty file.
export function fileStamp(bytes, length = 64) {
  return bytes === null ? null : createHash(length === 40 ? 'sha1' : 'sha256')
    .update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export function changedDuringInstall(file) {
  throw new Error(`skip ${file} (changed during install, left alone). Run the installer again.`);
}

// A hard link publishes the complete file at once. Across filesystems or
// without hard links, still require an exclusive destination.
export function publishNew(source, path, name = path) {
  try {
    try { fs.linkSync(source, path); }
    catch (error) {
      if (!['EXDEV', 'ENOTSUP', 'EPERM'].includes(error.code)) throw error;
      fs.copyFileSync(source, path, fs.constants.COPYFILE_EXCL);
    }
  } catch (error) {
    if (error.code === 'EEXIST') changedDuringInstall(name);
    throw error;
  }
}

// Writes a user's file through a new file beside it and a rename, so a failed write leaves the old
// text. Links, mode and owner stay. A file with a second hard link is written in place, because a
// rename would split the two names; only there can a failed write still cut the text.
export function writeWhole(path, text, expected, { followDangling = false } = {}) {
  // Check after flushing the temporary file. Only the final read, hash and
  // rename (or in-place hard-link write) can still race a save. There is no
  // fixed time bound or conditional rename by content. New names are published exclusively.
  function check() {
    // An identical file at the original name can hide an edit to the
    // resolved destination that the rename or hard-link write will use.
    if (linkedFile(path) !== target || fileStamp(readRegularFile(target), expected?.length) !== expected) {
      changedDuringInstall(path);
    }
  }
  const target = expected === null && !followDangling ? path : linkedFile(path);
  const old = fs.statSync(target, { throwIfNoEntry: false });
  if (expected === null && old) changedDuringInstall(path);
  if (old) fs.accessSync(target, fs.constants.W_OK); // a rename would replace a read-only file
  if (old?.nlink > 1) {
    check();
    fs.writeFileSync(target, text);
    return;
  }
  const temp = `${target}.${randomUUID()}`;
  try {
    fs.writeFileSync(temp, text, { flag: 'wx', mode: old ? old.mode & 0o777 : 0o666, flush: true });
    if (old) {
      const made = fs.statSync(temp);
      if (made.uid !== old.uid || made.gid !== old.gid) {
        try { fs.chownSync(temp, old.uid, old.gid); } catch { /* only root may give a file away */ }
      }
      fs.chmodSync(temp, old.mode & 0o7777);
    }
    if (expected === null) {
      publishNew(temp, target);
      fs.unlinkSync(temp);
    } else {
      check();
      fs.renameSync(temp, target);
    }
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

// The switch in a harness's settings that turns every hook off. The template has no such key, so the merge cannot name it.
function hooksSwitchedOff(existing) {
  try {
    return JSON.parse(existing.toString('utf8').replace(/^\uFEFF/, '')).disableAllHooks === true;
  } catch { return false; } // no file, or one the merge already named as unreadable
}

// Also runs over ssh. Git 2.25 reports a relative common directory from the
// directory where it was asked. Verify the candidate checkout in both directions.
// Exit 42 distinguishes an unverifiable checkout from later file and copy errors.
export function checkoutScript(folder) {
  return `CDPATH=
    cd -P ${shellQuote(folder)} || exit 42
    top=$(git rev-parse --show-toplevel) || exit 42
    own=$(git rev-parse --absolute-git-dir) || exit 42
    common=$(git rev-parse --git-common-dir) || exit 42
    common=$(cd -P "$common" && pwd -P) || exit 42
    root=$top
    if test "$own" != "$common"; then
      if test "$(basename "$common")" = .git; then
        root=$(dirname "$common") || exit 42
      else
        root=$(git --git-dir="$common" config core.worktree) || exit 42
        case "$root" in /*) ;; *) root=$common/$root ;; esac
        root=$(cd -P "$root" && pwd -P) || exit 42
      fi
      mainTop=$(git -C "$root" rev-parse --show-toplevel) || exit 42
      mainGit=$(git -C "$root" rev-parse --absolute-git-dir) || exit 42
      test "$mainTop" = "$root" && test "$mainGit" = "$common" || exit 42
    fi`;
}

export function verifiedMain(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const result = spawnSync('/bin/sh', ['-c', `${checkoutScript(root)}
    printf %s "$root"`], { env, encoding: 'utf8' });
  if (result.status === 0 && result.stdout.startsWith('/')) return result.stdout;
}

function readRegularFile(target) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`${target} is not a file.`);
  return fs.readFileSync(target);
}

// Use the merge shipped with this script, never code from a pane's checkout.
export async function settingsProblem(kit, adapter, folder, load = readRegularFile) {
  if (kit.layout !== 'installed' || !adapter?.settings) return;
  const { target } = adapter.settings;
  const repair = `Run node scripts/setup-crew.mjs --sync-settings --harness ${shellWord(adapter.harness)} in the checkout root before starting.`;
  try {
    const here = import.meta.dirname;
    const installed = fs.existsSync(join(here, 'merge-settings.mjs')) || fs.existsSync(join(here, '../docs/agents/adapters'));
    const source = !installed && fs.existsSync(join(here, '../manifest.d/10-staffing.manifest'));
    const { mergeSettings } = await import(source ? '../../scripts/merge-settings.mjs' : './merge-settings.mjs');
    const { result, disabled } = settingsPlan(adapter, kit.docsDir, load(join(folder, target)), mergeSettings);
    const issues = [];
    if (result.error) issues.push(result.error);
    if (result.kept?.length) issues.push(`conflicting values at ${result.kept.join(', ')}`);
    if (disabled) issues.push('remove "disableAllHooks": true to enable hooks');
    if (issues.length) return `${target} rules not in force (${issues.join(', ')}). Fix the file first. ${repair}`;
    if (result.added.length) return `${target} is missing kit settings. ${repair}`;
  } catch {
    return `Cannot check ${target}. Check the file and adapter template. ${repair}`;
  }
}

function settingsPlan(adapter, kitDir, existing, mergeSettings) {
  const template = read(join(kitDir, adapter.settings.template));
  const result = existing && !isUtf8(existing) ? { error: 'not UTF-8 text' }
    : mergeSettings(existing && existing.toString('utf8'), template);
  const disabled = adapter.guardrails?.includes('command-shape-hook') && hooksSwitchedOff(existing);
  return { result, disabled };
}

export function mergeAdapterSettings(adapter, kitDir, targetDir, { dryRun, log, mergeSettings, preview }) {
  const target = join(targetDir, adapter.settings.target);
  const existing = readRegularFile(target);
  const stamp = fileStamp(existing);
  if (preview) {
    if (dryRun) preview[adapter.settings.target] = stamp;
    else if (preview[adapter.settings.target] !== stamp) changedDuringInstall(adapter.settings.target);
  }
  const { result, disabled } = settingsPlan(adapter, kitDir, existing, mergeSettings);
  if (result.error) {
    log(`skip ${adapter.settings.target} (${result.error}; left as is)`);
  } else if (result.added.length === 0) {
    log(`skip ${adapter.settings.target} (${result.kept?.length ? 'nothing to add'
      : `already has the ${adapter.name} template entries`})`);
  } else {
    log(`merge ${adapter.settings.target}`);
    if (dryRun && preview) (preview.outputs ??= {})[adapter.settings.target] = fileStamp(Buffer.from(result.text));
    if (!dryRun) {
      fs.mkdirSync(dirname(target), { recursive: true });
      writeWhole(target, result.text, stamp);
    }
  }
  if (result.kept?.length) {
    log(`not in force in ${adapter.settings.target}: ${result.kept.join(', ')} (your own value was kept)`);
  }
  if (disabled) {
    log(`not in force in ${adapter.settings.target}: the command-shape hook ("disableAllHooks": true in that file turns hooks off; `
      + 'your own value was kept. To turn the hook on, remove that key)');
  }
  return !result.error && !result.kept?.length && !disabled;
}

async function staffedStart(kit, target) {
  const { root, staffingFile, adaptersDir } = kit;
  const row = JSON.parse(read(staffingFile)).roles?.navigator?.[0];
  if (!row) throw new Error(`There is no navigator in ${relative(root, staffingFile)}.`);
  const adapter = fs.readdirSync(adaptersDir).map(name => join(adaptersDir, name, 'adapter.json'))
    .filter(path => fs.existsSync(path)).map(path => JSON.parse(read(path))).find(a => a.harness === row.harness);
  if (!adapter) throw new Error(`There is no adapter for the navigator's harness, ${row.harness}.`);
  const issue = await settingsProblem(kit, adapter, target);
  if (issue) throw new Error(issue);
  return startCommand(adapter, row, relative(root, adaptersDir));
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2);
    if (args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      process.exit();
    }
    const start = args.length === 1 && args[0] === '--start-command';
    const sync = args.includes('--sync-settings');
    const selected = sync ? parseArgs({ args, options: {
      'sync-settings': { type: 'boolean' }, harness: { type: 'string' }, 'dry-run': { type: 'boolean' },
    } }).values.harness : undefined;
    // Dispatch reads the crew and templates from main. Settings belong to the checkout being started.
    const override = rootOverride(process.env);
    const target = override ? overrideRoot(override) : process.cwd();
    let main = target;
    if (start || sync) {
      main = fs.existsSync(join(target, '.git')) && verifiedMain(target);
      if (!main) throw new Error('Cannot verify the main checkout. Run from the checkout root. Nothing was written.');
    }
    const kit = resolveKit({ gitTop: main, env: {} });
    if (start) {
      console.log(await staffedStart(kit, target));
      process.exit();
    }
    if (kit.layout !== 'installed') throw new Error('Run setup-crew in an installed repo.');
    const { mergeSettings } = await import('./merge-settings.mjs');
    const crew = sync ? JSON.parse(read(kit.staffingFile))
      : await setupCrew({ target: kit.root, adaptersDir: kit.adaptersDir, args });
    if (sync) validate(crew);
    const staffed = new Set(selected === undefined ? Object.values(crew.roles).flat().map(row => row.harness) : [selected]);
    const names = fs.readdirSync(kit.adaptersDir);
    if (selected !== undefined && !names.includes(selected)) throw new Error(`No installed adapter for ${selected}.`);
    for (const name of names) {
      if (!staffed.has(name)) continue;
      const adapter = JSON.parse(read(join(kit.adaptersDir, name, 'adapter.json')));
      if (selected !== undefined && (adapter.harness !== selected || !adapter.settings)) {
        throw new Error(`No installed settings template for ${selected}.`);
      }
      if (!adapter.settings) continue;
      const ready = mergeAdapterSettings(adapter, kit.docsDir, target,
        { dryRun: args.includes('--dry-run'), log: console.log, mergeSettings });
      if (sync && !ready) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
