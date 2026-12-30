#!/usr/bin/env node
// Suggests a repo's stage from its files. Reads files and at most one read-only git ls-files call; writes nothing.
// Usage: node scripts/detect-stage.mjs [repo-path]   (default: current directory)
// Result: { suggestion: 'new' | 'established' | 'ask', evidence: [{ file, kind }] }.
// 'ask' means the code cannot say whether real users are on it: the first-session skill asks the captain
// "is this live with real users?" and passes the answer to resolveStage. The lookups below are data
// (file names, folder names, keys); no language or tool is a rule.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIGNS = {
  // Files and folders that are never the repo's own code: the tree holding only these is empty.
  noise: ['.git', '.gitignore', '.gitattributes', '.nakama.conf', 'README.md', 'LICENSE'],
  // What the installer writes outside the manifests: the lock file and skill folders an outside tool
  // leaves, and its own state folder. Every manifest destination is added at run time (see kitFiles),
  // so this is not a second copy of that list. The instruction files it merges are found by the
  // marker the merge writes (see mergedInstructionFiles), so no file name is listed here.
  installerFiles: ['skills-lock.json'],
  mergeMarker: '<!-- herdr-nakama:start -->',
  mergeEndMarker: '<!-- herdr-nakama:end -->',
  // The adapters add their own skill and settings folders at run time (see adapterDirs).
  installerDirs: ['.agents', '.herdr-nakama'],
  // Where the installer records what it wrote, inside the repo.
  stateManifest: '.herdr-nakama/manifest',
  // Folders never walked.
  skipDirs: ['.git', 'node_modules'],
  // File names (exact, or by prefix with a trailing *) that are deploy config.
  deployFiles: [
    'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml',
    'fly.toml', 'vercel.json', 'netlify.toml', 'render.yaml', 'Procfile', 'app.yaml',
    'serverless.yml', 'serverless.yaml', 'Chart.yaml', 'wrangler.toml', 'railway.json', 'Dockerfile.*',
  ],
  deployExtensions: ['.tf'],
  // Folder names that hold schema migrations.
  migrationDirs: ['migrations', 'migrate'],
  // Env files: `.env` and `.env.<anything>`.
  envFiles: ['.env', '.env.*'],
  // CI files whose text is read for a deploy job, as folder or file paths from the repo root.
  ciPaths: ['.github/workflows', '.gitlab-ci.yml', '.circleci/config.yml', 'azure-pipelines.yml', 'Jenkinsfile'],
  // A line that names a job or step as a deploy.
  ciDeployLine: /^\s*(?:-\s*)?(?:name\s*:\s*)?["']?deploy/i,
};

const matches = (name, patterns) =>
  patterns.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : name === p));

const readText = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
};

function walk(root, rel = '') {
  let entries;
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return []; }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const out = [];
  for (const e of entries) {
    const r = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (SIGNS.skipDirs.includes(e.name)) continue;
      out.push({ rel: r, dir: true });
      out.push(...walk(root, r));
    } else {
      out.push({ rel: r, dir: false });
    }
  }
  return out;
}

// The default place the kit's manifests sit: beside this script in the kit's own tree. An installed
// repo has no such folder; its state manifest (the installer's record of what it wrote) stands in.
const DEFAULT_MANIFEST_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'manifest.d');

// Every destination the installer writes, as repo-relative paths. Manifest lines are "source:dest" with
// an optional ":unless=..." tail; the state manifest's lines are "<hash> <dest>".
function kitFiles(root, manifestDir) {
  const out = new Set(SIGNS.installerFiles);
  let names = [];
  try { names = fs.readdirSync(manifestDir).sort(); } catch { /* no kit folder beside the script */ }
  for (const n of names) {
    const text = readText(path.join(manifestDir, n));
    for (const line of (text ?? '').split('\n')) {
      if (line.trim() === '' || line.startsWith('#')) continue;
      const dest = line.split(':')[1];
      if (dest) out.add(dest.trim());
    }
  }
  for (const line of (readText(path.join(root, SIGNS.stateManifest)) ?? '').split('\n')) {
    const i = line.indexOf(' ');
    if (i > 0) out.add(line.slice(i + 1).trim());
  }
  return out;
}

// The top folders the adapters write into (their skills folder and settings target), read from the
// adapter files: beside this script in the kit's tree, or under docs/agents/adapters in an installed repo.
function adapterDirs(root) {
  const out = new Set();
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const base of [path.join(here, '..', 'adapters'), path.join(root, 'docs', 'agents', 'adapters')]) {
    let names = [];
    try { names = fs.readdirSync(base); } catch { continue; }
    for (const n of names) {
      let a;
      try { a = JSON.parse(readText(path.join(base, n, 'adapter.json')) ?? ''); } catch { continue; }
      for (const p of [a?.skillsDir, a?.settings?.target]) {
        const top = typeof p === 'string' ? p.split('/')[0] : '';
        if (top.startsWith('.')) out.add(top);
      }
    }
  }
  return out;
}

// Root-level Markdown files the installer's merge wrote. The merge writes two kinds: the file holding
// only its marker block (the marker scripts/merge-instructions.mjs uses), and a pointer file whose whole
// content is one import line naming that first file. The pointer is matched by what it names, so no
// second copy of the pointer text or of any file name lives here. An installed repo cannot reach the
// kit's own copy of the pointer, so the marker file in the repo stands in for it. A pointer to anything
// else is the repo's own.
function mergedInstructionFiles(root) {
  let names = [];
  try { names = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const md = names.filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => [e.name, readText(path.join(root, e.name)) ?? '']);
  // Only the block counts: any text outside it is the repo's own, so the file is judged as before.
  const marked = md.filter(([, text]) => {
    const a = text.indexOf(SIGNS.mergeMarker);
    const b = text.indexOf(SIGNS.mergeEndMarker);
    return a !== -1 && b > a && (text.slice(0, a) + text.slice(b + SIGNS.mergeEndMarker.length)).trim() === '';
  }).map(([n]) => n);
  const pointers = md.filter(([n, text]) => {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    return lines.length === 1 && marked.some((m) => m !== n && lines[0] === `@${m}`);
  }).map(([n]) => n);
  return [...marked, ...pointers];
}

// Paths Git ignores or excludes, from one read-only ls-files call. Empty when Git is absent, slow, or unavailable.
function ignoredFiles(root, paths) {
  if (paths.length === 0) return new Set();
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  let res;
  try {
    res = spawnSync(
      'git',
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', '.', ':(glob,exclude)**/node_modules/**'],
      {
        cwd: root,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 1000,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
      },
    );
  } catch {
    return new Set();
  }
  if (res.error || res.status !== 0) return new Set();
  const candidates = new Set(paths);
  return new Set(res.stdout.split('\0').filter((p) => p && candidates.has(p)));
}

export function detectStage(root = '.', { manifestDir = DEFAULT_MANIFEST_DIR } = {}) {
  const entries = walk(root);
  const kit = kitFiles(root, manifestDir);
  for (const f of mergedInstructionFiles(root)) kit.add(f);
  const dirs = [...SIGNS.installerDirs, ...adapterDirs(root)];
  const isKit = (rel) => kit.has(rel) || dirs.some((d) => rel.startsWith(`${d}/`));
  const evidence = [];
  const candidates = [];
  for (const { rel, dir } of entries) {
    const name = rel.split('/').pop();
    if (dir) {
      if (SIGNS.migrationDirs.includes(name)) evidence.push({ file: rel, kind: 'migrations' });
      continue;
    }
    if (matches(name, SIGNS.envFiles)) evidence.push({ file: rel, kind: 'env file' });
    else if (matches(name, SIGNS.deployFiles) || SIGNS.deployExtensions.includes(path.extname(name))) {
      evidence.push({ file: rel, kind: 'deploy config' });
    } else if (SIGNS.ciPaths.some((p) => rel === p || rel.startsWith(`${p}/`))) {
      const text = readText(path.join(root, rel));
      if (text !== null && text.split('\n').some((l) => SIGNS.ciDeployLine.test(l))) {
        evidence.push({ file: rel, kind: 'CI deploy job' });
      }
    }
    if (!SIGNS.noise.includes(rel) && !isKit(rel)) candidates.push(rel);
  }
  evidence.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  if (evidence.length > 0) return { suggestion: 'ask', evidence };
  const ignored = ignoredFiles(root, candidates);
  const code = candidates.find((rel) => !ignored.has(rel)) ?? null;
  if (code !== null) return { suggestion: 'established', evidence: [{ file: code, kind: 'code' }] };
  return { suggestion: 'new', evidence: [] };
}

const SUGGESTIONS = ['new', 'established', 'ask'];
const ANSWERS = ['none', 'live', 'not live'];

// Pure. An unanswered ask is never read as live: it gives established with the live guards offered.
export function resolveStage(suggestion, answer = 'none') {
  if (!SUGGESTIONS.includes(suggestion)) throw new Error(`unknown suggestion "${suggestion}" (new, established or ask)`);
  if (answer === undefined || answer === null) answer = 'none';
  if (!ANSWERS.includes(answer)) throw new Error(`unknown answer "${answer}" (none, live or not live)`);
  if (suggestion !== 'ask') return { stage: suggestion, offerLiveGuards: false };
  if (answer === 'live') return { stage: 'live', offerLiveGuards: false };
  if (answer === 'not live') return { stage: 'established', offerLiveGuards: false };
  return { stage: 'established', offerLiveGuards: true };
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  console.log(JSON.stringify(detectStage(process.argv[2] ?? '.'), null, 2));
}
