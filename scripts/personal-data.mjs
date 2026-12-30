import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

function readConfigLines(filePath) {
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

export function loadPatterns(filePath) {
  return readConfigLines(filePath).map((line) => new RegExp(line, 'gi'));
}

export function loadExactStrings(filePath) {
  return readConfigLines(filePath);
}

// Git stores a link as the text of its target, so that text is what a commit holds.
function readCommitted(file) {
  return lstatSync(file).isSymbolicLink() ? readlinkSync(file) : readFileSync(file, 'utf8');
}

// Unlike existsSync, true for a link that leads nowhere.
function isOnDisk(file) {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

export function scanFiles(files, { patterns = [], exactStrings = [] } = {}) {
  const findings = [];
  for (const file of files) {
    const content = readCommitted(file);
    const lines = content.split(/\r\n?|\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const pattern of patterns) {
        pattern.lastIndex = 0;
        const match = pattern.exec(line);
        if (match) {
          findings.push({ file, line: i + 1, match: match[0], rule: pattern.source });
        }
      }
      for (const exact of exactStrings) {
        if (line.includes(exact)) {
          findings.push({ file, line: i + 1, match: exact, rule: `exact:${exact}` });
        }
      }
    }
  }
  return findings;
}

export function scanRepo(repoRoot, { patternsFile, localFile } = {}) {
  const patterns = patternsFile ? loadPatterns(patternsFile) : [];
  const exactStrings = localFile ? loadExactStrings(localFile) : [];
  const output = execFileSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  const trackedFiles = output
    .split('\0')
    .filter(Boolean)
    .map((rel) => join(repoRoot, rel))
    .filter(isOnDisk);
  return scanFiles(trackedFiles, { patterns, exactStrings });
}
