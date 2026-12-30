// Run in the pane so all paths, including those on a mapped machine, belong to its checkout.
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
const root = git('rev-parse', '--show-toplevel');
const common = resolve(git('rev-parse', '--git-common-dir'));
const source = import.meta.dirname.endsWith('/kit/adapters/codex');
const scripts = source ? 'kit/scripts' : 'scripts';
const docs = source ? 'kit/docs/agents' : 'docs/agents';
const adapter = JSON.parse(fs.readFileSync(join(import.meta.dirname, 'adapter.json'), 'utf8'));

const modules = new URL(source ? '../../scripts/' : '../../../../scripts/', import.meta.url);
const { parseConfig } = await import(new URL('guardrail-config.mjs', modules));
const readText = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const config = parseConfig(readText(join(root, '.nakama.conf')));

// Dispatch checks its selected row on the target before sending a brief.
// A manual start has no dispatcher and uses the first Codex navigator row.
async function checkNavigatorRules() {
  const { inspectOnTarget, losses } = await import(source ? './user-rules.mjs' : new URL('adapters/codex/user-rules.mjs', modules));
  const report = inspectOnTarget(createRequire(import.meta.url), process.env, 'coordinate', losses);
  if (!report.rules.length) return;

  const { parseStaffing, rowsFor } = await import(new URL('staffing.mjs', modules));
  const file = join(root, docs, 'staffing.json');
  const { staffing, errors } = parseStaffing(readText(file), { pairingAdvice: false });
  const row = errors.length ? null : rowsFor(staffing, 'navigator').find(r => r.harness === 'codex');
  const accepted = row?.acceptLosses ?? [];
  for (const rule of report.rules) {
    console.error(`coordinate: ${report.file}: ${accepted.includes(rule) ? 'accepted loss' : 'would lose'} ${rule}`);
  }
  if (report.reason) console.error(`coordinate: ${report.reason}`);
  if (report.rules.some(rule => !accepted.includes(rule))) {
    console.error(`coordinate: refused. Check ${file} and name each loss in the first Codex navigator row's acceptLosses.`);
    process.exit(1);
  }
}

// Accept only the adapter's dispatched argument shape, with or without one of its listed efforts, or a bare manual start.
const args = process.argv.slice(2);
if (args.length) {
  const { args: words = [], levels = [] } = adapter.effort ?? {};
  const efforts = [[], ...levels.map(level => words.map(word => word.replace('{effort}', level)))];
  const matches = effort => {
    const expected = adapter.start.args.flatMap(arg => arg === '{toolset}' ? [...adapter.toolSets.coordinate, ...effort] : [arg]);
    return args.length === expected.length && expected.every((arg, i) =>
      arg === '{model}' ? args[i] && !args[i].startsWith('-') : arg === '{prompt}' || arg === args[i]);
  };
  if (!efforts.some(matches)) {
    throw new Error('Start a navigator with no arguments or use dispatch.');
  }
} else {
  await checkNavigatorRules();
  args.push(...adapter.toolSets.coordinate, `You are the navigator. Read ${docs}/roles/navigator.md and wait for orders.`);
}
const prompt = args.pop();

// Never follow a link into a user's config or truncate an existing linked file.
function directory(parent, name) {
  const path = join(parent, name);
  try { fs.mkdirSync(path, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!fs.lstatSync(path).isDirectory()) throw new Error(`Expected a directory at ${path}`);
  return path;
}

function publish(file, body) {
  const temp = file + '.' + randomUUID();
  fs.writeFileSync(temp, body, { flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, file);
}

// The profile grants write on this folder only, so Codex could not create it itself.
// Walk from the root one part at a time, so nothing is made through a link.
function plansFolder() {
  const refuse = why => {
    console.error(`coordinate: refused. plans_dir in .nakama.conf (${config.plans_dir}) ${why}`);
    process.exit(1);
  };
  const inside = relative(root, resolve(root, config.plans_dir));
  if (isAbsolute(config.plans_dir) || !inside || inside === '..' || inside.startsWith('..' + sep)) {
    refuse('must name a folder inside the repository.');
  }
  let path = root;
  for (const name of inside.split(sep)) {
    path = join(path, name);
    let stat = fs.lstatSync(path, { throwIfNoEntry: false });
    if (!stat) {
      // It may have appeared since the look above; what is there is checked below either way.
      try { fs.mkdirSync(path); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      stat = fs.lstatSync(path);
    }
    if (stat.isSymbolicLink()) refuse(`cannot be used: ${path} is a link.`);
    if (!stat.isDirectory()) refuse(`cannot be used: ${path} is not a folder.`);
  }
  return path;
}

const plans = plansFolder();
const local = directory(root, '.nakama');
const ignore = join(local, '.gitignore');
const existing = fs.lstatSync(ignore, { throwIfNoEntry: false });
if (!existing) publish(ignore, '*\n');
else if (!existing.isFile() || fs.readFileSync(ignore, 'utf8').trim() !== '*') {
  throw new Error(`Expected * in ${ignore}. Preserve any existing local settings before starting.`);
}
const cwd = directory(local, 'codex-coordinate');
const rules = directory(directory(cwd, '.codex'), 'rules');
const file = join(rules, 'nakama.rules');
git('check-ignore', '--', file);
const lines = [];
for (const command of ['dispatch.mjs', 'land.mjs']) {
  const absolute = join(root, scripts, command);
  lines.push(`prefix_rule(pattern=["node", ${JSON.stringify(absolute)}], decision="allow")`);
  for (const prefix of ['scripts', 'kit/scripts']) {
    lines.push(`prefix_rule(pattern=["node", "${prefix}/${command}"], decision="forbidden")`);
  }
}
publish(file, lines.join('\n') + '\n');

// Keep the filesystem table intact as TOML. Dotted CLI keys would split paths like .git.
const write = [plans, ':tmpdir', ':slash_tmp', common];
const read = [join(common, 'hooks'), join(common, 'config')];
const entries = [...write.map(p => `${JSON.stringify(p)}="write"`), ...read.map(p => `${JSON.stringify(p)}="read"`)];
const profile = `{extends=":read-only",filesystem={${entries.join(',')}},network={enabled=true}}`;
const result = spawnSync(adapter.start.command, [
  ...args, '-C', cwd, '-c', 'default_permissions="nakama-coordinate"', '-c', 'permissions.nakama-coordinate=' + profile,
  `The repository root is ${root}. Resolve relative paths from there. You cannot write in a builder's folder unless it is under a temporary one. When a ticket's fix-round comment line, \`Status:\` line or spec row there has to change, prompt its shipwright with the exact lines to commit, then check the commit with \`git show\`. ${prompt}`,
], { stdio: 'inherit', env: { ...process.env, NAKAMA_COORDINATOR_ROOT: root } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
