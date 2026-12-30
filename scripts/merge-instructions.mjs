// Installer step: adds the kit's section to AGENTS.md and its import to CLAUDE.md. Bytes outside
// the section are never changed; a file where that cannot be promised is a problem, not a guess.
import { isUtf8 } from 'node:buffer';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedDuringInstall, fileStamp, writeWhole } from '../kit/scripts/setup-crew.mjs';

const START_MARKER = '<!-- herdr-nakama:start -->';
const END_MARKER = '<!-- herdr-nakama:end -->';
// The last line of --check. install.sh writes nothing without it.
const CHECK_DONE = 'checked every instruction file';

// Where `marker` stands alone on a line. Inside a sentence it is the user's text. Not ^ and $: they
// also match at U+2028 and U+2029, which end no line in Markdown.
function markerLines(text, marker) {
  return [...text.matchAll(new RegExp(`(?<![^\\r\\n])[^\\S\\r\\n]*(${marker})[^\\S\\r\\n]*(?![^\\r\\n])`, 'gd'))]
    .map((match) => match.indices[1][0]);
}

// The kit's section as { start, end }, or null when the text holds no marker line.
function findSection(text, kitSection) {
  const starts = markerLines(text, START_MARKER);
  const ends = markerLines(text, END_MARKER);
  if (starts.length + ends.length === 0) return null;
  if (starts.length !== 1 || ends.length !== 1 || starts[0] > ends[0]) {
    throw new Error(`the marker lines ${START_MARKER} and ${END_MARKER} are not exactly one pair, start before end`);
  }
  const heading = kitSection.match(/^#.*\S/m)[0];
  const lines = text.slice(starts[0], ends[0]).split(/[\r\n]+/);
  if (!lines.some((line) => line.trimEnd() === heading)) {
    throw new Error(`the text between its marker lines does not hold the kit's heading "${heading}"`);
  }
  return { start: starts[0], end: ends[0] + END_MARKER.length };
}

const lineEnd = (text) => text.match(/\r?\n/)?.[0] ?? '\n';

// Throws when the marker lines are not clearly the kit's own.
export function mergeAgentsMd(existing, kitSection) {
  const section = (eol) => kitSection.trimEnd().replace(/\r?\n/g, eol);
  if (!existing) return `${section('\n')}\n`;

  const found = findSection(existing, kitSection);
  if (found) {
    const eol = lineEnd(existing.slice(found.start));
    return `${existing.slice(0, found.start)}${section(eol)}${existing.slice(found.end)}`;
  }

  const eol = lineEnd(existing);
  const gap = /\n\r?\n$/.test(existing) ? '' : existing.endsWith('\n') ? eol : eol + eol;
  return `${existing}${gap}${section(eol)}${eol}`;
}

// A fenced code block with both fences at the start of a line and no other fence mark inside.
const PLAIN_BLOCK = /(?<![^\n])(```|~~~)[^`~\r\n]*\r?\n(?:(?!.*(?:```|~~~)).*\r?\n)*\1 *(?:\r?\n|$)/g;
// Outside those: a live import, or what can make a fence line no fence (another fence mark, HTML, a
// link definition, front matter).
const UNSURE = /@[^\s@]*AGENTS\.md|```|~~~|<!--|\]:|[\r\n][ \t]*<|^\s*(?:<|---)/i;

export function mergeClaudeMd(existing, kitClaude) {
  const importLine = kitClaude.trim();
  if (!existing) return `${importLine}\n`;

  const importPattern = new RegExp(`^${importLine.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm');
  // Claude Code reads no import from a fenced block. Where that is unsure, any import line counts.
  if (importPattern.test(existing) && UNSURE.test(existing.replace(PLAIN_BLOCK, ''))) return existing;

  const eol = lineEnd(existing);
  return `${existing}${existing.endsWith('\n') ? eol : eol + eol}${importLine}${eol}`;
}

// True for two names of one file: a link in either direction.
function sameFile(a, b) {
  if (!existsSync(a) || !existsSync(b)) return false;
  const [one, two] = [a, b].map((path) => statSync(path, { bigint: true }));
  return one.dev === two.dev && one.ino === two.ino;
}

// What the merge would do: one { file, path, text, change } per file, change '' for none, or
// { file, problem } where it must not write.
function planInstructionFiles(kitDir, targetDir, stamps) {
  const agentsPath = join(targetDir, 'AGENTS.md');
  const kitSection = readFileSync(join(kitDir, 'AGENTS.md'), 'utf8');
  return [['AGENTS.md', mergeAgentsMd], ['CLAUDE.md', mergeClaudeMd]].map(([file, merge]) => {
    const path = join(targetDir, file);
    try {
      const stat = statSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw new Error('not a file'); // reading a pipe would wait forever
      const bytes = stat ? readFileSync(path) : null;
      if (stamps) stamps[file] = fileStamp(bytes);
      // UTF-16 without a byte-order mark can pass as UTF-8, but holds NUL bytes.
      if (bytes && (!isUtf8(bytes) || bytes.includes(0))) throw new Error('not UTF-8 text');
      const existing = bytes && bytes.toString('utf8');
      if (file === 'CLAUDE.md' && sameFile(path, agentsPath)) return { file, path, text: existing, change: '' };
      if (existing) findSection(existing, kitSection); // unclear marker lines stop the install in either file
      const text = merge(existing, readFileSync(join(kitDir, file), 'utf8'));
      if (text === existing) return { file, path, text, change: '' };
      const replaced = file === 'AGENTS.md' && existing && markerLines(existing, START_MARKER).length > 0;
      const change = existing === null ? `create ${file}` : `update ${file}${replaced ? " (replaced the kit's section)" : ''}`;
      return { file, path, text, change };
    } catch (error) {
      return { file, problem: error.message };
    }
  });
}

// Every reason not to write, as "<path> (<reason>)".
export function installProblems(kitDir, targetDir) {
  return planInstructionFiles(kitDir, targetDir)
    .filter(({ problem }) => problem).map(({ file, problem }) => `${file} (${problem})`);
}

// Returns one line per file it changed (or would), or left as it is: --check refuses an unclear file
// before the first write, so one found here became unclear while the installer waited for an answer.
export function installInstructionFiles(kitDir, targetDir, { dryRun = false, preview } = {}) {
  // The preview decides which files get backups, even when no merge was needed.
  const stamps = {};
  const plan = planInstructionFiles(kitDir, targetDir, stamps);
  if (dryRun && preview) {
    Object.assign(preview, stamps);
    preview.outputs = {};
    for (const { file, text, change } of plan) {
      if (change) preview.outputs[file] = fileStamp(Buffer.from(text));
    }
  }
  if (!dryRun) for (const { file, path, text, change } of plan) {
    if (preview && preview[file] !== stamps[file]) changedDuringInstall(file);
    if (change) writeWhole(path, text, stamps[file], { followDangling: !preview });
  }
  return plan.filter(({ problem, change }) => problem || change)
    .map(({ file, problem, change }) => (problem ? `skip ${file} (${problem}; left as is)` : change));
}

// What keeps Codex from reading the whole section, or null. Codex cuts the root file at this many
// bytes (DEFAULT_PROJECT_DOC_MAX_BYTES, read at rust-v0.179.0) unless the user's own config raises it.
const CODEX_LIMIT = 32 * 1024;
export function codexCutsSection(kitDir, targetDir) {
  const { text, problem } = planInstructionFiles(kitDir, targetDir).find(({ file }) => file === 'AGENTS.md');
  if (problem) return null; // the file was left as it is, and its own line says so
  const end = Buffer.byteLength(text.slice(0, markerLines(text, END_MARKER)[0] + END_MARKER.length));
  if (end <= CODEX_LIMIT) return null;
  return `it ends at byte ${end}, past Codex's default limit of ${CODEX_LIMIT} bytes, so Codex does not read all of it: `
    + 'move the section up, shorten the file or raise project_doc_max_bytes in your Codex config';
}

// Links resolved on both sides. Imported by an inline script, argv[1] names no file.
if (existsSync(process.argv[1] ?? '') && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const check = args[0] === '--check';
  const [kitDir, targetDir, ...rest] = check ? args.slice(1) : args;
  if (!kitDir || !targetDir) {
    process.stderr.write('Usage: merge-instructions.mjs <kit-dir> <target-dir> [--dry-run]\n'
      + '       merge-instructions.mjs --check <kit-dir> <target-dir>\n');
    process.exit(1);
  }
  const preview = rest.includes('--preview') ? JSON.parse(rest[rest.indexOf('--preview') + 1]) : undefined;
  try {
    const lines = check ? [...installProblems(kitDir, targetDir), CHECK_DONE]
      : installInstructionFiles(kitDir, targetDir, { dryRun: rest.includes('--dry-run'), preview });
    for (const line of lines) console.log(line);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
