#!/usr/bin/env node
// Lists the standards sources a repo really has, so the standards doc is filled from
// files that exist and never from invention. In the repo it reads names only: the one kind of
// file it opens is the kit's own adapter.json, and it runs nothing.
//
//   node standards-sources.mjs [repo-root] [--area <folder>]
//
// Without --area it checks the repo root. With --area it checks that one folder (a folder
// or layer the day-one survey names), so standards are written one area at a time. One
// line per file found, "<path> (<kind>)", relative to the repo root; nothing at all when
// there is none.

import fs from 'node:fs';
import path from 'node:path';

// AGENTS.md, and the instruction file each adapter names, so no harness's own file name lives
// here. The adapters sit in docs/agents/ of an installed repo, or beside scripts/ in the kit's
// own tree. An adapter that cannot be read adds no name.
function instructionFiles() {
  const names = new Set(['AGENTS.md']);
  for (const rel of ['../docs/agents/adapters', '../adapters']) {
    const dir = path.resolve(import.meta.dirname, rel);
    let folders;
    try {
      folders = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const folder of folders) {
      try {
        const { instructions } = JSON.parse(fs.readFileSync(path.join(dir, folder, 'adapter.json'), 'utf8'));
        if (typeof instructions?.file === 'string') names.add(instructions.file);
      } catch {
        // No adapter here.
      }
    }
  }
  return [...names];
}

// Exact names, by kind. A name is matched case-sensitively against the folder's entries.
const KINDS = [
  ['agent instructions', instructionFiles()],
  ['contributing guide', ['CONTRIBUTING.md', 'CONTRIBUTING', 'CONTRIBUTING.rst']],
  ['style guide', ['STYLE.md', 'STYLEGUIDE.md', 'STYLE_GUIDE.md', 'CODING_STYLE.md']],
  ['glossary', ['GLOSSARY.md', 'GLOSSARY-MAP.md']],
  ['vision', ['VISION.md', 'vision.md']],
  ['editor config', ['.editorconfig']],
];

// Config families matched by prefix: a lint or format config in any of its file forms.
const CONFIG_PREFIXES = [
  ['lint config', ['.eslintrc', 'eslint.config.', '.pylintrc', '.flake8', '.golangci', '.rubocop.yml', '.stylelintrc', 'stylelint.config.', 'ruff.toml', '.ruff.toml', 'clippy.toml', '.clippy.toml', '.markdownlint']],
  ['format config', ['.prettierrc', 'prettier.config.', 'rustfmt.toml', '.rustfmt.toml', '.clang-format', 'biome.json', 'deno.json']],
];

/** True for a file, or a link that leads to one (one instruction file is often a link to another). */
function isFile(dir, entry) {
  if (!entry.isSymbolicLink()) return entry.isFile();
  try {
    return fs.statSync(path.join(dir, entry.name)).isFile();
  } catch {
    return false;
  }
}

/** Files in one folder (relative to root) that are standards sources, sorted by name. */
export function sourcesIn(root, folder) {
  const dir = path.join(root, folder);
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (!isFile(dir, entry)) continue;
    let kind = null;
    for (const [k, names] of KINDS) if (names.includes(entry.name)) kind = k;
    for (const [k, prefixes] of CONFIG_PREFIXES) {
      if (prefixes.some((p) => entry.name.startsWith(p))) kind = k;
    }
    if (kind) found.push({ file: path.posix.join(folder === '.' ? '' : folder.split(path.sep).join('/'), entry.name), kind });
  }
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

function main(argv) {
  let rootArg = null;
  let area = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--area') {
      area = argv[++i];
      if (!area) throw new Error('--area needs a folder');
    } else if (rootArg === null) {
      rootArg = argv[i];
    } else {
      throw new Error(`unexpected argument: ${argv[i]}`);
    }
  }
  const root = path.resolve(rootArg ?? process.cwd());
  let folder = '.';
  if (area !== null) {
    const rel = path.relative(root, path.resolve(root, area));
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`area must be a folder inside the repo: ${area}`);
    }
    folder = rel;
  }
  for (const { file, kind } of sourcesIn(root, folder)) console.log(`${file} (${kind})`);
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
