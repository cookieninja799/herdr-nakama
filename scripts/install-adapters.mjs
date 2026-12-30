// Installer step: for each adapter in kit/adapters/*/adapter.json whose harness
// appears in the staffing file, merge its settings template into the target repo.
// Usage: install-adapters.mjs <kit-dir> <target-dir> [--dry-run]
// --ask [--builder x] [--reviewer x] asks for the crew and prints it, and writes nothing. The
// installer passes that text to --setup, which writes it unless the repo has a staffing file by then.
// Prints "merge <file> ..." when it writes (or would), "skip <file> ..." otherwise, and
// "not in force in <file>: ..." for template entries the user's own values keep out. "blocked <file>"
// names a settings path that is no file. A dry run with --setup ends with "checked".
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeSettings } from './merge-settings.mjs';
import { validateAdapter } from './adapter.mjs';
import { changedDuringInstall, fileStamp, setupCrew, mergeAdapterSettings, writeWhole } from '../kit/scripts/setup-crew.mjs';

function staffedHarnesses(targetDir, proposed) {
  const own = join(targetDir, 'docs', 'agents', 'staffing.json');
  const set = new Set();
  try {
    const roles = (proposed ?? JSON.parse(readFileSync(own, 'utf8'))).roles ?? {};
    for (const rows of Object.values(roles)) for (const r of rows) if (r?.harness) set.add(r.harness);
  } catch { /* no usable staffing file: no adapters */ }
  return set;
}

// True where reading would fail, or, as on a pipe, wait forever.
function notAFile(path) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === false;
  } catch { return true; }
}

export function installAdapters(kitDir, targetDir, { dryRun = false, log = console.log, proposed, preview } = {}) {
  const dir = join(kitDir, 'adapters');
  if (!existsSync(dir)) return;
  const staffed = staffedHarnesses(targetDir, proposed);
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name, 'adapter.json');
    if (!existsSync(file)) continue;
    const adapter = JSON.parse(readFileSync(file, 'utf8'));
    const problems = validateAdapter(adapter);
    if (problems.length) {
      log(`skip adapter ${name} (invalid: ${problems.join('; ')})`);
      continue;
    }
    if (!staffed.has(adapter.harness) || !adapter.settings) continue;
    if (notAFile(join(targetDir, adapter.settings.target))) {
      log(`blocked ${adapter.settings.target}`);
      continue;
    }

    mergeAdapterSettings(adapter, kitDir, targetDir, { dryRun, log, mergeSettings, preview });
  }
}

// What --ask found: the crew and the lines setup printed for it, or no crew when the repo has its own.
async function writeCrew(setup, { crew, lines }, dryRun, preview) {
  const own = join(setup.target, 'docs', 'agents', 'staffing.json');
  const present = existsSync(own);
  if (dryRun) preview.staffed = present;
  else if (preview && preview.staffed !== present) changedDuringInstall('docs/agents/staffing.json');
  if (present) return setupCrew({ ...setup, write: false }); // keeps the file and says so
  if (!crew) throw new Error('docs/agents/staffing.json was removed while the installer ran. Run the same command again.');
  for (const line of lines) console.log(line);
  const text = JSON.stringify(crew, null, 2) + '\n';
  if (dryRun && preview) {
    preview.outputs = { 'docs/agents/staffing.json': fileStamp(Buffer.from(text)) };
  } else if (!dryRun) {
    mkdirSync(dirname(own), { recursive: true });
    writeWhole(own, text, null);
  }
  return crew;
}

// Links resolved on both sides. Imported by an inline script, argv[1] names no file.
if (existsSync(process.argv[1] ?? '') && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [kitDir, targetDir, ...args] = process.argv.slice(2);
  try {
    if (!kitDir || !targetDir) throw new Error('Usage: install-adapters.mjs <kit-dir> <target-dir> [--dry-run]');
    const setup = { target: targetDir, adaptersDir: join(kitDir, 'adapters'), args: [], install: true };
    if (args[0] === '--ask') {
      const lines = [];
      const crew = await setupCrew({ ...setup, args: args.slice(1), write: false, log: (line) => lines.push(line) });
      console.log(JSON.stringify({ crew, lines }));
    } else {
      const dryRun = args.includes('--dry-run');
      const preview = dryRun ? {} : args.includes('--preview') ? JSON.parse(args[args.indexOf('--preview') + 1]) : undefined;
      const proposed = args[0] === '--setup' ? await writeCrew(setup, JSON.parse(args[1]), dryRun, preview) : undefined;
      installAdapters(kitDir, targetDir, { dryRun, proposed, preview });
      if (args[0] === '--setup' && dryRun) {
        console.log('preview ' + JSON.stringify(preview));
        console.log('checked');
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
