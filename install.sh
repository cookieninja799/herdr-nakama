#!/usr/bin/env bash
set -euo pipefail
# With CDPATH set, cd prints the folder it found, and may find another one.
unset CDPATH
# A caller's GIT_DIR and the like beat "git -C" and would move the install to another repo.
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES \
  GIT_SHALLOW_FILE GIT_INDEX_FILE GIT_CONFIG

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KIT_VERSION="$(tr -d '[:space:]' < "$KIT_DIR/VERSION")"

# The oldest Node the kit runs on, the same as "engines" in package.json (a test compares them).
NODE_FLOOR=22.20.0

skill_credit() {
  printf '%s\n' 'The kit bundles 13 skills by Matt Pocock and team alongside implement-ticket, navigator-start and navigator. Find the rest at https://github.com/mattpocock/skills'
}

usage() {
  cat <<'USAGE'
Usage: npx herdr-nakama [folder] [options]
   or: <path-to-the-kit>/install.sh [folder] [options]

Installs the Herdr Nakama kit and its bundled skills in a git repo: the current folder, or the one you name.

A save between the installer's last look at an existing file and its write can be lost with no backup.

Options:
  --builder <harness:model>    the model that builds, without asking
  --reviewer <harness:model>   the model that reviews, without asking
  --skip-skills                install no skills, not even the kit's own
  --dry-run                    show what an install would do and write nothing
  --list                       name each skill folder in the closing list
  --force                      replace kit files you edited, after a copy of each
  -h, --help                   show this text
USAGE
  skill_credit
}

DRY_RUN=0
SKIP_SKILLS=false
FORCE=0
FULL_LIST=0
TARGET_DIR="."
target_given=0
crew_args=()
install_options=("$KIT_DIR/install.sh")

while [ "$#" -gt 0 ]; do
  case "$1" in
    --builder|--reviewer)
      if [ "$#" -lt 2 ] || [[ "$2" == --* ]]; then
        printf 'Error: %s needs a harness:model choice\n' "$1" >&2
        exit 1
      fi
      crew_args+=("$1" "$2")
      install_options+=("$1" "$2")
      shift 2
      ;;
    --skip-skills)
      install_options+=("$1")
      SKIP_SKILLS=true
      shift
      ;;
    --dry-run)
      install_options+=("$1")
      DRY_RUN=1
      shift
      ;;
    --force)
      install_options+=("$1")
      FORCE=1
      shift
      ;;
    --list)
      install_options+=("$1")
      FULL_LIST=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --*)
      printf 'Error: unknown option: %s\n' "$1" >&2
      exit 1
      ;;
    *)
      if [ "$target_given" -eq 1 ]; then
        printf 'Error: one target folder only, got two: %s and %s. Nothing was written.\n' "$TARGET_DIR" "$1" >&2
        exit 1
      fi
      TARGET_DIR="$1"
      target_given=1
      shift
      ;;
  esac
done

check_prerequisites() {
  local missing=()
  if ! command -v git >/dev/null 2>&1; then
    missing+=("git")
  fi
  if ! command -v node >/dev/null 2>&1; then
    missing+=("node")
  fi
  # The crew's scripts run herdr by that name, so hc does not stand in for it.
  if ! command -v herdr >/dev/null 2>&1; then
    missing+=("herdr")
  fi

  if [ "${#missing[@]}" -gt 0 ]; then
    printf 'Error: missing required prerequisites: %s\n' "$(IFS=', '; echo "${missing[*]}")" >&2
    if ! command -v herdr >/dev/null 2>&1; then
      if command -v hc >/dev/null 2>&1; then printf 'hc alone is not enough: the crew is started with herdr. ' >&2; fi
      printf 'Install Herdr so that `herdr` is on PATH, then run the same command again.\n' >&2
    fi
    exit 1
  fi

  local node_version floor_major floor_minor
  node_version="$(node --version 2>/dev/null)" || node_version=""
  if ! [[ "$node_version" =~ ^v([0-9]+)\.([0-9]+)\. ]]; then
    printf 'Error: the check of the Node version did not finish. The kit needs Node %s or newer. Nothing was written.\n' "$NODE_FLOOR" >&2
    exit 1
  fi
  IFS=. read -r floor_major floor_minor _ <<< "$NODE_FLOOR"
  if [ "${BASH_REMATCH[1]}" -lt "$floor_major" ] ||
     { [ "${BASH_REMATCH[1]}" -eq "$floor_major" ] && [ "${BASH_REMATCH[2]}" -lt "$floor_minor" ]; }; then
    printf 'Error: this is Node %s, and the kit needs Node %s or newer. Nothing was written. Update Node, then run the same command again.\n' \
      "${node_version#v}" "$NODE_FLOOR" >&2
    exit 1
  fi
}

check_prerequisites

# Git opens these itself, and on a named pipe it would wait forever.
for path in .git/config .git/HEAD .git/index .git/packed-refs .git/info/exclude .gitignore .gitattributes; do
  if [ -e "$TARGET_DIR/$path" ] && [ ! -f "$TARGET_DIR/$path" ] && [ ! -d "$TARGET_DIR/$path" ]; then
    printf 'Error: not a plain file: %s. Nothing was written. Move it away, then run the same command again.\n' "$path" >&2
    exit 1
  fi
done

if ! root="$(git -C "$TARGET_DIR" rev-parse --show-toplevel 2>/dev/null)"; then
  # Git also refuses for other reasons, such as a folder another user owns. Its own words
  # name the fix. LC_ALL=C so that the "no repo here" case is recognised in any language.
  reason="$(LC_ALL=C git -C "$TARGET_DIR" rev-parse --show-toplevel 2>&1 >/dev/null)" || true
  case "$reason" in
    *'fatal: not a git repository (or any'*)
      printf 'Error: target directory is not inside a git repo: %s\n' "$TARGET_DIR" >&2 ;;
    *)
      printf 'Error: Git will not use the target directory: %s. Nothing was written. Git says:\n%s\n' \
        "$TARGET_DIR" "$reason" >&2 ;;
  esac
  exit 1
fi

if [[ ! "$TARGET_DIR" -ef "$root" ]]; then
  printf 'Error: install at the worktree root: %s\n' "$root" >&2
  printf 'Run: bash' >&2
  printf ' %q' "${install_options[@]}" "$root" >&2
  printf '\n' >&2
  exit 1
fi

# Node and the shell read a path such as link/.. as different folders. Git's spelling has no "..".
if [[ "$TARGET_DIR" = *..* ]]; then TARGET_DIR="$root"; fi

# A clean starting point makes later review easier. A dirty tree
# gets a notice (the installer never commits or branches for you).
if [ -n "$(git --no-optional-locks -C "$TARGET_DIR" status --porcelain 2>/dev/null)" ]; then
  printf 'Notice: this repo has uncommitted changes. Commit or branch first, so you can review or undo the install against a known baseline.\n'
fi

written_files=()
# What the user's own files keep out, for the lines right above "Done".
not_in_force=()

# One hash per line, in the order given. Git takes the hash type from the repo it is in, so
# name the target's: the current folder may be in none, or in one of the other type.
target_git_dir="$(git -C "$TARGET_DIR" rev-parse --absolute-git-dir)"
hash_files() {
  git --git-dir="$target_git_dir" hash-object --no-filters "$@"
}

STATE_DIR="$TARGET_DIR/.herdr-nakama"
VERSION_FILE="$STATE_DIR/version"
MANIFEST_FILE="$STATE_DIR/manifest"

# An older kit would put back the older text of every guard script the user left alone, so
# such a run stops here, before the first write. --force is about edited files, not this.
version_on_disk() {
  if [ -f "$VERSION_FILE" ]; then tr -d '[:space:]' < "$VERSION_FILE"; fi
}
stop_on_downgrade() {
  recorded_version="$(version_on_disk)"
  # An empty record is not a missing one: only deleting the file asks for an older kit.
  if [ -f "$VERSION_FILE" ] && [ "$recorded_version" != "$KIT_VERSION" ]; then
    version_order="$(node --input-type=commonjs - "$recorded_version" "$KIT_VERSION" <<'NODE'
const number = /^\d+$/;
const [recorded, kit] = process.argv.slice(2).map((text) => {
  const match = text.match(/^(\d+)\.(\d+)\.(\d+)(?:-([\da-z.-]+))?(?:\+[\da-z.-]+)?$/i);
  return match && { core: match.slice(1, 4), pre: match[4]?.split('.') ?? [] };
});
// Below zero when a is the lower one. A number is lower than a word.
function part(a, b) {
  if (number.test(a) && number.test(b)) return BigInt(a) < BigInt(b) ? -1 : Number(BigInt(a) > BigInt(b));
  if (number.test(a) !== number.test(b)) return number.test(a) ? -1 : 1;
  return a < b ? -1 : Number(a > b);
}
function compare(a, b) {
  for (const i of a.core.keys()) if (part(a.core[i], b.core[i])) return part(a.core[i], b.core[i]);
  // A prerelease comes before its release.
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i += 1) {
    if (part(a.pre[i], b.pre[i])) return part(a.pre[i], b.pre[i]);
  }
  return a.pre.length - b.pre.length;
}
console.log(!recorded || !kit ? 'unknown' : compare(kit, recorded) < 0 ? 'downgrade' : 'upgrade');
NODE
  )"
    case "$version_order" in
      upgrade) ;;
      unknown)
        printf 'Notice: .herdr-nakama/version does not hold a version number, so this run cannot tell whether it replaces a newer kit with %s.\n' "$KIT_VERSION" ;;
      downgrade)
        {
          printf 'Error: this repo has kit %s and this installer is %s, so this would be a downgrade. Nothing was written.\n' "$recorded_version" "$KIT_VERSION"
          printf 'Run the installer of kit %s or newer. To go back to %s on purpose, delete .herdr-nakama/version, then run the same command again.\n' "$recorded_version" "$KIT_VERSION"
        } >&2
        exit 1
        ;;
      *)
        printf 'Error: the check of the installed kit version did not finish. Nothing was written.\n' >&2
        exit 1
        ;;
    esac
  fi
}
stop_on_downgrade

lookup_recorded_hash() {
  local want_path="$1"
  if [ ! -f "$MANIFEST_FILE" ]; then
    return 0
  fi
  local hash path
  while IFS=' ' read -r hash path || [ -n "$path" ]; do
    # Git may have written the manifest with CRLF line ends too.
    if [ "${path%$'\r'}" = "$want_path" ]; then
      printf '%s' "$hash"
      return 0
    fi
  done < "$MANIFEST_FILE"
}

new_manifest_lines=()
# True when a file is the kit's and the manifest does not say so.
records_stale=false

# A docs-only handoff can find the second page by changing just the folder.
# Predict which files the copy plan will leave local, then pass both chosen
# destinations through the usual preflight, copy plan and final verification.
choose_navigator_pages() {
  page_name="$(node --input-type=module - "$KIT_DIR/kit/skills" "$TARGET_DIR" "$MANIFEST_FILE" "$FORCE" <<'NODE'
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [source, target, manifest, force] = process.argv.slice(2);
const skills = ['navigator-start', 'navigator'];
const records = new Map();
const previous = new Set();
if (lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) {
  for (const line of readFileSync(manifest, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([a-f0-9]+) (docs\/agents\/skills\/navigator(?:-start)?\/(SKILL(?:\.kit(?:\.[0-9]+)?)?\.md))$/);
    if (!match) continue;
    const [, hash, path, name] = match;
    if (!records.has(path)) records.set(path, hash);
    if (name !== 'SKILL.md') previous.add(name);
  }
}

// As in the copy plan, accept Git line endings and either recorded blob format.
function usable(skill, name) {
  const path = `docs/agents/skills/${skill}/${name}`;
  const file = join(target, path);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return true;
  if (!stat.isFile()) return false;
  const raw = readFileSync(file);
  const lf = Buffer.from(raw.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
  const shipped = readFileSync(join(source, skill, 'SKILL.md'));
  if (raw.equals(shipped) || lf.equals(shipped)) return true;
  const hash = records.get(path);
  if (!hash) return false;
  if (name === 'SKILL.md' && force === '1') return true;
  return [raw, lf].some(bytes => createHash(hash.length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === hash);
}

function* candidates() {
  yield 'SKILL.md';
  yield* previous;
  yield 'SKILL.kit.md';
  for (let n = 2; ; n++) yield `SKILL.kit.${n}.md`;
}
for (const name of candidates()) {
  if (skills.every(skill => usable(skill, name))) {
    console.log(name);
    break;
  }
}
NODE
)"
  if [[ ! "$page_name" =~ ^SKILL(\.kit(\.[0-9]+)?)?\.md$ ]]; then
    printf 'Error: the choice of the navigator pages did not finish. Nothing was written.\n' >&2
    exit 1
  fi
}

# Kit files come from kit/manifest.d/*: one "source:dest" per line (source
# relative to kit/, dest relative to the target repo). Blank lines and lines
# starting with # are ignored. Manifests are read in name order.
read_kit_entries() {
  local manifest line
  for manifest in "$KIT_DIR"/kit/manifest.d/*; do
    [ -f "$manifest" ] || continue
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        ''|'#'*) continue ;;
      esac
      printf '%s\n' "$line"
    done < "$manifest"
  done
  if [ "$page_name" != SKILL.md ]; then
    printf 'skills/navigator-start/SKILL.md:%s\n' "$start_page"
    printf 'skills/navigator/SKILL.md:%s\n' "$later_page"
  fi
}

# Plan and publish skills. The kit's own copies require no fetch or lock entry.
# "write" names folders for --list, "create" and "owned" feed the collision
# check. "leaf" identifies an individual publication for removal.
skill_files() {
  node --input-type=commonjs - "$1" "$KIT_DIR/kit/skills" "$TARGET_DIR" "${2-}" <<'NODE'
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { basename, dirname, join, relative } = require('node:path');
const { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } = fs;
const [mode, source, target, plan] = process.argv.slice(2);
const doing = mode === 'install';
// With a handler set, Ctrl-C waits until this script is done.
if (doing) for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});

const shipped = new Set(fs.readFileSync(join(source, '../skill-texts.txt'), 'utf8').split(/\r?\n/));
function older(text, skill) {
  const hash = createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0').update(text).digest('hex');
  return shipped.has(hash + ' ' + skill);
}
const text = (bytes) => bytes.toString('utf8').replaceAll('\r\n', '\n');
// latin1 keeps every byte while normalizing CRLF line ends that Git may have written.
const lf = (bytes) => Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
const real = (path) => { try { return realpathSync(path); } catch { return undefined; } };

// A resumed legacy copy keeps any cut-short companion exactly as found.
// Pin its prefix length at planning so a later edit cannot authorize a link.
const prefixes = new Map(plan.split('\n').filter(line => line.startsWith('prefix '))
  .map(line => JSON.parse(line.slice(7))));

// What a stopped copy leaves: a folder with nothing but the kit's files, each whole or cut short.
function stoppedCopy(path, skill) {
  if (!fs.lstatSync(path).isDirectory()) return false;
  try {
    return fs.readdirSync(path, { recursive: true }).every((name) => {
      const [mine, kit] = [join(path, name), join(source, skill, name)];
      const stat = fs.lstatSync(mine);
      if (!fs.existsSync(kit) || stat.isDirectory() !== fs.statSync(kit).isDirectory()) return false;
      if (stat.isDirectory()) return true;
      if (!stat.isFile()) return false;
      const bytes = lf(fs.readFileSync(mine));
      const original = lf(fs.readFileSync(kit));
      if (!original.subarray(0, bytes.length).equals(bytes)) return false;
      if (mode === 'plan' && bytes.length < original.length) console.log('prefix ' + JSON.stringify([mine, bytes.length]));
      return true;
    });
  } catch {
    return false;
  }
}

// An earlier upstream install may have the same SKILL.md but different
// supporting files or no bundled licence. Preserve and name that copy.
function matchesCompanions(path, kit, top = true) {
  const names = fs.readdirSync(path);
  const originals = fs.readdirSync(kit, { withFileTypes: true });
  if (names.length !== originals.length) return false;
  for (const item of originals) {
    if (!names.includes(item.name)) return false;
    const mine = join(path, item.name);
    const original = join(kit, item.name);
    const stat = entry(mine);
    if (item.isDirectory()) {
      if (!stat?.isDirectory() || !matchesCompanions(mine, original, false)) return false;
    } else {
      if (!item.isFile() || !stat?.isFile()) return false;
      if (top && item.name === 'SKILL.md') continue; // compared as text by look()
      const expected = lf(fs.readFileSync(original)).subarray(0, prefixes.get(real(mine)));
      if (!lf(fs.readFileSync(mine)).equals(expected)) return false;
    }
  }
  return true;
}

function look(path, skill) {
  if (!fs.lstatSync(path, { throwIfNoEntry: false })) return 'absent';
  try {
    // A skill alias is valid only when it points to the other root's owner.
    if (entry(path)?.isSymbolicLink()) {
      const other = join(dirname(path) === agents ? claude : agents, skill);
      if (!entry(other)?.isDirectory() || real(path) !== other) return 'other';
    }
    const file = join(path, 'SKILL.md');
    if (entry(file)?.isSymbolicLink()) return 'other';
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat?.isFile()) {
      const mine = text(fs.readFileSync(file));
      if (mine === text(fs.readFileSync(join(source, skill, 'SKILL.md')))) {
        return matchesCompanions(path, join(source, skill)) ? 'kit' : 'other';
      }
      return older(mine, skill) ? 'older' : 'other';
    }
    // Only the original three skills predate whole-folder publication.
    // Even a matching prefix in a later skill can only be a user's copy.
    if (!stat && entry(path)?.isDirectory() && !['implement-ticket', 'navigator', 'navigator-start'].includes(skill)) return 'other';
    return !stat && stoppedCopy(path, skill) ? 'part' : 'blocked';
  } catch (error) {
    return ['EACCES', 'EPERM'].includes(error.code) ? 'other' : 'blocked'; // one it cannot read is the user's
  }
}

const roots = ['.agents/skills', '.claude/skills'];
// Resolve even a missing skills root through its existing parents.
function landing(path) {
  try { return realpathSync(path); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return join(landing(dirname(path)), basename(path));
  }
}
const [agents, claude] = roots.map(root => landing(join(target, root)));
const entry = path => fs.lstatSync(path, { throwIfNoEntry: false });

function inspect(skill) {
  const own = [join(agents, skill), join(claude, skill)];
  const state = own.map(path => look(path, skill));
  // Report a shared file once, preferring the entry that owns it in either link direction.
  if (state.every(value => value === 'older')) {
    const files = own.map(path => join(path, 'SKILL.md'));
    const [a, b] = files.map(path => fs.statSync(path, { bigint: true }));
    if (a.dev === b.dev && a.ino === b.ino) state[real(files[0]) === files[1] ? 0 : 1] = 'same';
  } else if (agents === claude || (real(own[0]) && real(own[0]) === real(own[1]))) {
    state[1] = 'same';
  }
  const paths = roots.map(root => join(root, skill));
  const at = wanted => paths.filter((_, i) => state[i] === wanted);
  const base = join(source, skill);
  const names = fs.readdirSync(base, { recursive: true })
    .filter(name => name !== 'SKILL.md' && entry(join(base, name)).isFile());
  names.push('SKILL.md'); // A stopped copy can be finished only while this is absent.
  for (const path of paths) {
    for (const name of names) console.log('owned ' + join(path, name));
  }
  for (const path of at('older')) console.log('older ' + path);
  for (const path of at('other')) console.log('kept ' + skill + ' ' + path);
  if (state.includes('other') || state.includes('older')) {
    // A changed publication must not turn into a planned user exception.
    if (mode === 'verify' && plan.split('\n').includes('required ' + skill)) console.log('missing ' + skill);
    return;
  }
  if (mode === 'plan') console.log('required ' + skill);
  for (const path of at('blocked')) console.log('blocked ' + path);
  const todo = [...at('absent'), ...at('part')];
  if (!todo.length && !state.includes('blocked')) return;
  console.log('missing ' + skill);
  if (state.includes('blocked')) return;

  const files = own.map((dir, i) => {
    if (state[i] === 'part') return names.filter(name => !entry(join(dir, name)));
    return i === 0 && state[i] === 'absent' ? names : [];
  });
  if (agents === claude && state[0] === 'absent') todo.push(paths[1]);
  for (const path of todo) console.log('write ' + path);
  for (const [i, path] of paths.entries()) {
    for (const name of files[i]) console.log('create ' + join(path, name));
  }
  console.log('copy ' + JSON.stringify({ skill, own, state, files, todo }));
}

function changed(path) {
  throw new Error('skip ' + path + ' (changed during install, left alone). Run the same command again.');
}

// Keep the exact published leaf names and source bytes for the alternate index.
// A folder in the closing list is never permission to show everything in it.
function leaf(path, data, type = 'file') {
  const hash = createHash('sha256').update(data).digest('hex');
  console.log('leaf ' + type + ' ' + hash + ' ' + path);
}

function install({ skill, own, state, files, todo }) {
  const paths = roots.map(root => join(root, skill));
  for (const [i, was] of state.entries()) {
    if (own[i] !== join([agents, claude][i], skill)) changed(paths[i]);
    if (was !== 'same' && look(own[i], skill) !== was) {
      const found = files[i].find(name => entry(join(own[i], name)));
      changed(found ? join(paths[i], found) : paths[i]);
    }
  }
  const fill = (to, i) => {
    for (const name of files[i]) {
      // A resumed folder can acquire a link after planning. Check each
      // parent before descending, and create only absent leaves.
      let dir = to;
      for (const part of name.split('/').slice(0, -1)) {
        dir = join(dir, part);
        if (!entry(dir)) mkdirSync(dir);
        if (!entry(dir)?.isDirectory()) changed(join(paths[i], name));
      }
      try {
        fs.copyFileSync(join(source, skill, name), join(to, name), fs.constants.COPYFILE_EXCL);
      } catch (error) {
        if (error.code === 'EEXIST') changed(join(paths[i], name));
        throw error;
      }
      if (to === own[i]) leaf(join(paths[i], name), fs.readFileSync(join(source, skill, name)));
    }
  };
  const link = () => {
    if (state[1] === 'absent') {
      mkdirSync(claude, { recursive: true });
      const to = relative(claude, own[0]);
      if (landing(join(target, roots[0])) !== agents || landing(join(target, roots[1])) !== claude ||
          !entry(own[0])?.isDirectory() || look(own[0], skill) !== 'kit') changed(paths[0]);
      try { symlinkSync(to, own[1]); }
      catch (error) {
        if (error.code === 'EEXIST') changed(paths[1]);
        throw error;
      }
      leaf(paths[1], to, 'link');
    }
    if (state[1] === 'part') fill(own[1], 1);
  };
  if (state[0] === 'absent') {
    // A stop after publication leaves a complete owner. A rerun can add the alias.
    mkdirSync(agents, { recursive: true });
    const temp = mkdtempSync(join(agents, '.nakama-'));
    try {
      mkdirSync(join(temp, skill));
      fill(join(temp, skill), 0);
      publishFolder(join(temp, skill), own[0], paths[0]);
      for (const name of files[0]) leaf(join(paths[0], name), fs.readFileSync(join(source, skill, name)));
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  } else {
    if (state[0] === 'part') fill(own[0], 0);
  }
  if (todo.includes(paths[0])) console.log('write ' + paths[0]);
  link();
  if (todo.includes(paths[1])) console.log('write ' + paths[1]);
}

function publishFolder(temp, path, name) {
  if (entry(path)) changed(name);
  try { renameSync(temp, path); }
  catch (error) {
    if (entry(path)) changed(name);
    throw error;
  }
}

async function run() {
  if (doing) {
    for (const line of plan.split('\n')) {
      if (line.startsWith('copy ')) install(JSON.parse(line.slice(5)));
    }
  } else if (mode === 'plan' || mode === 'verify') {
    for (const skill of fs.readdirSync(source).sort()) {
      if (fs.existsSync(join(source, skill, 'SKILL.md'))) inspect(skill);
    }
  }
  console.log('checked');
}
run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
NODE
}

# Before the first write, refuse a repo where no ticket can be done. A worktree finds
# the main checkout as the folder that holds the common Git directory as its .git: the test
# scripts/hooks/pre-commit.mjs makes. Empty when a worktree would not find this one.
main_root="$(cd "$root" && common="$(git rev-parse --git-common-dir)" &&
  if [ "$common/../.git" -ef "$common" ] && [ "$(git -C "$common/.." rev-parse --is-inside-work-tree)" = true ]; then
    if ! [ "$(git rev-parse --git-dir)" -ef "$common" ]; then cd "$common/.." && pwd -P
    elif [ "$common/.." -ef . ]; then printf '%s' "$root"
    fi
  fi)"
if [ -z "$main_root" ]; then
  common="$(cd "$root" && cd "$(git rev-parse --git-common-dir)" && pwd -P)"
  if [ -n "$(git -C "$root" rev-parse --show-superproject-working-tree)" ]; then
    cause='this is a submodule'
  elif [ -L "$root/.git" ]; then
    cause=".git here is a link to $common, and a worktree does not follow it back to this folder"
  elif [ "$(git --git-dir="$common" rev-parse --is-bare-repository)" = true ]; then
    cause='this is a worktree of a bare repository'
  else
    cause="the Git directory $common is not the .git folder of a checkout (a submodule, or --separate-git-dir)"
  fi
  {
    printf 'Error: a ticket worktree of this repo could not find its main checkout: %s. Nothing was written.\n' "$cause"
    printf 'Install in a normal clone instead. Make one, with a folder of your choice:\n'
    printf '  git clone -- %q <folder>\n' "$common"
    printf 'Then run the installer on that folder. To land from it, point its origin at your remote.\n'
  } >&2
  exit 1
fi

agents_dir=docs/agents
staffing="$agents_dir/staffing.json"

# Git's own word on the kit's files. Ignore and submodule problems only warn on upgrades.
# The last line is "ok" or "refuse".
installed=false
if [ -f "$TARGET_DIR/.herdr-nakama/version" ] || [ -f "$TARGET_DIR/.herdr-nakama/manifest" ]; then installed=true; fi
can_a_ticket_be_done() {
  node --input-type=module - "$TARGET_DIR" "$installed" "$(read_kit_entries)" "$staffing" "$@" <<'NODE'
import { spawnSync } from 'node:child_process';
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';

const [root, installed, entries, staffing, check, ...planned] = process.argv.slice(2);
// Text from the repo must not be able to hide itself on a terminal.
const visible = (text) => text.replace(/\p{C}/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);
const problems = [];

// The first part of a path that is a link: Git cannot look behind one, and it holds the link itself.
function upToLink(path) {
  for (const part of prefixes(path)) {
    try { if (lstatSync(join(root, part)).isSymbolicLink()) return part; } catch { break; }
  }
  return path;
}
const settings = '.claude/settings.json';
const needed = entries.split('\n').map((entry) => entry.split(':')[1]).filter((path) => /^(scripts|docs)\//.test(path));

// Git cannot be asked about a path inside a submodule, and a new worktree holds none of its files.
const staged = spawnSync('git', ['-C', root, 'ls-files', '-z', '--stage'], { encoding: 'utf8', maxBuffer: Infinity });
if (staged.status !== 0) {
  console.log('Error: cannot read the Git index to check tracked paths. Nothing was written.');
  console.log(visible((staged.stderr ?? '').trim()));
  console.log('refuse');
  process.exit(0);
}

// Git can reuse the spelling of an indexed parent even when only a sibling is tracked.
// Check each path component on every filesystem, including during upgrades.
function* prefixes(path) {
  let prefix = '';
  for (const part of path.split('/')) {
    prefix = prefix ? `${prefix}/${part}` : part;
    yield prefix;
  }
}
const index = staged.stdout.split('\0').filter(Boolean);
const trackedPath = entry => entry.slice(entry.indexOf('\t') + 1);
if (check === 'case') {
  const base = realpathSync.native(root);
  const checkout = lstatSync(base, { bigint: true });
  const required = new Map();
  const directories = new Map();
  const identity = stat => `${stat.dev}:${stat.ino}`;
  // The index can name a deleted folder. Fold each character independently so
  // sigma has no word-final context and sharp s expands to SS. Dotless i stays distinct.
  function key(path) {
    return Array.from(path.normalize('NFC'), c => c === 'ı' ? c : c.toLowerCase().toUpperCase())
      .join('').normalize('NFC');
  }
  function remember(path) {
    const folded = key(path);
    if (!required.has(folded)) required.set(folded, new Set());
    const names = required.get(folded);
    names.add(path);
    return names;
  }

  // Native realpath can replace a link's spelling with the on-disk case. Walk the link
  // text one component at a time, including links before '..' and still-missing suffixes.
  function follow(path) {
    let folder = base;
    let hops = 0;
    const pending = path.split('/').reverse();
    while (pending.length) {
      const part = pending.pop();
      if (!part || part === '.') continue;
      if (part === '..') {
        folder = dirname(folder);
        continue;
      }
      const next = join(folder, part);
      const name = relative(base, next);
      const stat = lstatSync(next, { bigint: true, throwIfNoEntry: false });
      if (name && !['..', '.git'].includes(name.split('/')[0])) {
        const names = remember(name);
        if (stat?.isDirectory()) directories.set(identity(stat), names);
      }
      if (stat?.isSymbolicLink()) {
        if (++hops > 40) throw new Error('too many symbolic links');
        const target = readlinkSync(next);
        if (isAbsolute(target)) folder = '/';
        pending.push(...target.split('/').reverse());
      } else {
        // The collision check names files that block a required directory.
        if (stat && !stat.isDirectory()) return;
        // A link may re-enter Repo through ../repo. Reset only at the same directory,
        // keeping distinct siblings separate and every spelling inside the checkout intact.
        folder = stat && stat.dev === checkout.dev && stat.ino === checkout.ino ? base : next;
      }
    }
  }

  // A no-op upgrade still needs the kit's tracked files in the next checkout.
  const writes = new Set(planned);
  for (const path of new Set([...needed, staffing, '.gitignore', ...writes])) {
    for (const prefix of prefixes(path)) remember(prefix);
    try {
      follow(path);
    } catch (error) {
      // Blocked destinations already have a collision report and are absent from the write list.
      if (!writes.has(path)) continue;
      console.log(`Error: cannot check ${visible(path)} (${visible(error.code ?? error.message)}). Nothing was written.`);
      console.log('Move or rename the blocking path, then run the same command again.');
      console.log('refuse');
      process.exit(0);
    }
  }
  // Check actual directory aliases too. Never follow a tracked prefix through
  // a replacement symlink or compare two files that might just be hard links.
  const folders = new Map();
  function directory(path) {
    if (!folders.has(path)) {
      let id;
      try {
        const stat = lstatSync(join(base, path), { bigint: true, throwIfNoEntry: false });
        if (stat?.isDirectory()) id = identity(stat);
      } catch {
        // An unreadable unrelated directory still gets the index check.
      }
      folders.set(path, id);
    }
    return folders.get(path);
  }

  const conflicts = new Map();
  let ambiguous = false;
  let differentCase = false;
  for (const entry of index) {
    const path = trackedPath(entry);
    let onDisk = true;
    for (const prefix of prefixes(path)) {
      const id = onDisk && prefix !== path ? directory(prefix) : undefined;
      onDisk = id !== undefined;
      const names = required.get(key(prefix)) ?? directories.get(id);
      if (!names || conflicts.has(prefix)) continue;
      const forms = Map.groupBy(names, name => name.normalize('NFC'));
      const cases = forms.size;
      forms.delete(prefix.normalize('NFC'));
      if (!forms.size) continue;
      if (names.size > 1) ambiguous = true;
      if (cases > 1) differentCase = true;
      conflicts.set(prefix, forms);
    }
  }
  if (conflicts.size) {
    console.log('Error: Git tracks paths with different capitalization. Nothing was written.');
    for (const [prefix, forms] of conflicts) {
      for (const names of forms.values()) {
        const expected = names.map(visible).join(' and ');
        console.log(`  Git tracks ${visible(prefix)} but the kit needs ${expected}.`);
      }
    }
    if (ambiguous) {
      if (differentCase) console.log('A single git mv cannot satisfy both cases.');
      console.log('Links use different spellings. Make their targets agree before renaming, then run the same command again.');
    } else {
      console.log('Move or rename the conflicting paths, then run the same command again.');
      console.log('For a case-only rename, use git mv to an unused temporary name, then git mv to the required spelling.');
    }
  }
  console.log(conflicts.size ? 'refuse' : 'ok');
  process.exit(0);
}

const submodules = index.filter(entry => entry.startsWith('160000 ')).map(trackedPath);
const submoduleOf = (path) => submodules.find((folder) => path === folder || path.startsWith(`${folder}/`));
for (const folder of new Set(needed.map(submoduleOf).filter(Boolean))) {
  problems.push([
    `${visible(folder)} is a submodule, so a ticket worktree would not have the kit files that go in it.`,
    `Move the submodule to another folder: git mv -- ${visible(folder)} <folder>`,
    'Commit the move, then run the same command again.',
  ]);
}
const settingsModule = submoduleOf(settings);
if (settingsModule) {
  console.log(`warning: ${visible(settingsModule)} is a submodule, so a ticket worktree will lack ${settings}: `
    + 'a Claude Code builder there runs without the kit\'s project rules and command hook.');
}
const asked = [...new Set([...needed, settings].filter((path) => !submoduleOf(path)).map(upToLink))];
const ignore = spawnSync('git', ['-C', root, 'check-ignore', '-z', '-v', '--stdin'],
  { input: `${asked.join('\0')}\0`, encoding: 'utf8' });
const rules = new Map();
let settingsRule;
const fields = (ignore.stdout ?? '').split('\0');
for (let i = 0; i + 3 < fields.length; i += 4) {
  const [source, line, pattern, path] = fields.slice(i, i + 4);
  if (pattern.startsWith('!')) continue;
  const rule = visible(`${source}:${line}: ${pattern}`);
  if (path === upToLink(settings)) settingsRule = rule;
  else rules.set(rule, [...(rules.get(rule) ?? []), path]);
}
if (ignore.status !== 0 && ignore.status !== 1) {
  problems.push(['cannot tell whether Git ignores the kit\'s files. Git says:', visible((ignore.stderr ?? '').trim())]);
} else if (rules.size) {
  problems.push([
    'Git ignores kit files, so a ticket worktree would not have them.',
    ...[...rules].map(([rule, paths]) => `${rule} (${visible(paths[0])}${paths.length > 1 ? ` and ${paths.length - 1} more` : ''})`),
    'Take each rule out, or narrow it so it leaves these files in, then run the same command again.',
  ]);
}

const upgrade = installed === 'true';
for (const [first, ...more] of problems) {
  console.log(`${upgrade ? 'warning' : 'Error'}: ${first}${upgrade ? '' : ' Nothing was written.'}`);
  for (const line of more) console.log(`  ${line}`);
}
if (settingsRule) {
  console.log(`warning: Git ignores ${settings} (${settingsRule}), so a ticket worktree will lack it: `
    + 'a Claude Code builder there runs without the kit\'s project rules and command hook.');
}
console.log(problems.length && !upgrade ? 'refuse' : 'ok');
NODE
}
# Print what such a check found, and stop unless its last line is "ok".
heed() {
  case "${1##*$'\n'}" in
    ok) if [ "$1" != ok ]; then printf '%s\n' "${1%$'\n'ok}"; fi ;;
    refuse) printf '%s\n' "${1%$'\n'refuse}" >&2; exit 1 ;;
    *)
      printf 'Error: the check of whether a ticket can be done here did not finish. Nothing was written.\n' >&2
      exit 1
      ;;
  esac
}

# The plan check the commit hook runs, on the plans folder the hook would read. $1 is true where
# the kit's hook will run at a commit: there a first install is refused, and anywhere else warned.
# The last line is "ok" or "refuse".
check_the_plans() {
  node --input-type=module - "$KIT_DIR/kit" "$root" "$main_root" "$installed" "$1" <<'NODE'
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [kit, root, main, installed, runs] = process.argv.slice(2);
const { parseConfig } = await import(pathToFileURL(join(kit, 'scripts/guardrail-config.mjs')));
// Text from the repo must not be able to hide itself on a terminal.
const visible = (text) => text.replace(/\p{C}/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

let conf = '';
// A named pipe would never end; the file checks refuse it.
try {
  const file = join(main, '.nakama.conf');
  if (statSync(file).isFile()) conf = readFileSync(file, 'utf8');
} catch { /* none, so docs/plans */ }
// A wrong stage makes the parser throw; only the plans folder is asked for here.
const { plans_dir: plans } = parseConfig(conf.split('\n').filter((line) => !/^\s*stage\s*=/.test(line)).join('\n'));
const check = spawnSync(process.execPath, [join(kit, 'scripts/check-plans.mjs'), root, plans],
  { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: Infinity });
const said = (check.stdout ?? '').trimEnd().split('\n');
let refuse = false;
if (check.status !== 0 || said.at(-1) !== 'Plans OK') {
  const findings = said.filter((line) => / \[[a-z-]+\]: /.test(line) && !line.startsWith('Warning '));
  const why = findings.length ? findings.slice(0, 5) : ['the plan check did not finish'];
  if (findings.length > 5) why.push(`and ${findings.length - 5} more`);
  refuse = runs === 'true' && installed !== 'true';
  const what = runs === 'true'
    ? `the kit's commit hook would block every commit, the install's own included, for what ${visible(plans)} holds.`
    : `the kit's commit hook is not switched on here. If your own hook runs it, it would block every commit for what ${visible(plans)} holds.`;
  console.log(`${refuse ? 'Error' : 'warning'}: ${what}${refuse ? ' Nothing was written.' : ''}`);
  for (const line of why) console.log(`  ${visible(line)}`);
  console.log(`  Give the kit a plans folder of its own: add the line plans_dir=docs/crew-plans to ${join(main, '.nakama.conf')},`
    + ' then run the same command again. Or fix those files.');
}
console.log(refuse ? 'refuse' : 'ok');
NODE
}

# Every question comes first, and nothing is written before the last answer. What the installer
# decides on is read after that, so whatever the user changed meanwhile is seen like any other file.
if [ "$DRY_RUN" -eq 1 ]; then crew_args+=(--dry-run); fi
asked_crew="$(node "$KIT_DIR/scripts/install-adapters.mjs" "$KIT_DIR/kit" "$TARGET_DIR" --ask "${crew_args[@]+"${crew_args[@]}"}")"
if [[ "$asked_crew" != '{'* ]]; then
  printf 'Error: the questions about the crew did not finish, so there is no %s to write. Nothing was written.\n' "$staffing" >&2
  exit 1
fi

common_dir="$(git -C "$TARGET_DIR" rev-parse --git-common-dir)"
[[ "$common_dir" = /* ]] || common_dir="$TARGET_DIR/$common_dir"
gitignore_present=false
if [ -f "$TARGET_DIR/.gitignore" ]; then gitignore_present=true; fi

# A newer kit may have been installed while a question waited.
if [ "$(version_on_disk)" != "$recorded_version" ]; then stop_on_downgrade; fi

# All destination checks run before setup can create staffing or merge settings.
collisions=()
copies=()
copy_hashes=()
copy_cards=()
copy_checks=()
new_copies=()
unchanged_copies=()

# Follow working links. Walk back through absent parents to name a blocker
# shared by several destinations only once.
blocked_destination() {
  local path="$1" kind="${2:-file}" collision
  while true; do
    if [ "$kind" = file ] && [ -f "$TARGET_DIR/$path" ]; then return 1; fi
    if [ "$kind" = directory ] && [ -d "$TARGET_DIR/$path" ] && [ -x "$TARGET_DIR/$path" ]; then return 1; fi
    if [ -e "$TARGET_DIR/$path" ] || [ -L "$TARGET_DIR/$path" ]; then
      # Files in a folder without search permission look absent; cp would fail after setup writes.
      if [ "$kind" = directory ] && [ -d "$TARGET_DIR/$path" ]; then path="$path (no permission to search this folder)"; fi
      for collision in "${collisions[@]+"${collisions[@]}"}"; do
        [ "$collision" = "$path" ] && return 0
      done
      collisions+=("$path")
      return 0
    fi
    [[ "$path" == */* ]] || return 1
    path="${path%/*}"
    kind=directory
  done
}

# A save during a question can change which pair we need. Let the normal
# collision report name blocked parents before the selector looks inside them.
page_name=SKILL.md
if [ "$SKIP_SKILLS" = true ] &&
   ! blocked_destination .herdr-nakama/manifest &&
   ! blocked_destination docs/agents/skills/navigator-start/SKILL.md &&
   ! blocked_destination docs/agents/skills/navigator/SKILL.md; then
  choose_navigator_pages
fi
start_page="docs/agents/skills/navigator-start/$page_name"
later_page="docs/agents/skills/navigator/$page_name"

# Include both selected pages in Git's ignore and submodule checks.
preflight="$(can_a_ticket_be_done ignore)"
heed "$preflight"

# Keep the original bytes' hashes for the two records the installer replaces wholesale.
record_hash() {
  if [ -f "$1" ]; then hash_files "$1"; fi
}
version_hash="$(record_hash "$VERSION_FILE")"
manifest_hash="$(record_hash "$MANIFEST_FILE")"
staffing_hash="$(record_hash "$TARGET_DIR/$staffing")"

# Hash all kit files in one Git call, and all files already at a destination in
# another: a call per file was most of the installer's run time. dest_at holds each
# entry's place in dest_hashes, or nothing when it has no file at its destination.
entries=()
hash_sources=()
hash_dests=()
dest_at=()
while IFS= read -r entry; do
  entries+=("$entry")
  hash_sources+=("$KIT_DIR/kit/${entry%%:*}")
  dest_rel="${entry#*:}"
  dest_rel="${dest_rel%%:unless=*}"
  dest="$TARGET_DIR/${dest_rel%:keep}"
  if [ -f "$dest" ]; then
    dest_at+=("${#hash_dests[@]}")
    hash_dests+=("$dest")
  else
    dest_at+=("")
  fi
done < <(read_kit_entries)

src_hashes=()
if [ "${#hash_sources[@]}" -gt 0 ]; then
  if ! hashes="$(hash_files "${hash_sources[@]}")"; then
    printf 'Error: cannot read a kit file. Nothing was written.\n' >&2
    exit 1
  fi
  while IFS= read -r hash; do src_hashes+=("$hash"); done <<< "$hashes"
fi
dest_hashes=()
if [ "${#hash_dests[@]}" -gt 0 ]; then
  if ! hashes="$(hash_files "${hash_dests[@]}")"; then
    printf 'Error: cannot read a file in the target repo. Nothing was written.\n' >&2
    exit 1
  fi
  while IFS= read -r hash; do dest_hashes+=("$hash"); done <<< "$hashes"
fi

# Line ends that Git changed are not an edit. For each file that is not the kit's byte for
# byte, lf_hashes holds the hash Git would give it with LF line ends, at its entry's place.
# An earlier kit could record a hash of the type the repo does not use. old_matches is set
# for a file that is still what such a record names, with the line ends as they are or LF.
lf_hashes=()
old_matches=()
named_cards=()
lf_entries=()
lf_args=()
for entry_index in "${!entries[@]}"; do
  at="${dest_at[$entry_index]}"
  if [ -n "$at" ] && [ "${dest_hashes[$at]}" != "${src_hashes[$entry_index]}" ]; then
    lf_entries+=("$entry_index")
    dest_rel="${entries[$entry_index]#*:}"
    dest_rel="${dest_rel%%:unless=*}"
    lf_args+=("$(lookup_recorded_hash "${dest_rel%:keep}")" "${hash_dests[$at]}" "${hash_sources[$entry_index]}")
  fi
done
if [ "${#lf_args[@]}" -gt 0 ]; then
  if ! hashes="$(node --input-type=commonjs - "${#src_hashes[0]}" "${lf_args[@]}" <<'NODE'
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const [length, ...pairs] = process.argv.slice(2);
const blob = (size, bytes) =>
  createHash(size === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
for (let i = 0; i < pairs.length; i += 3) {
  const [recorded, file, source] = pairs.slice(i, i + 3);
  const raw = readFileSync(file);
  // latin1 keeps every byte.
  const lf = Buffer.from(raw.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
  const old = recorded.length !== Number(length) && [raw, lf].some((b) => blob(recorded.length, b) === recorded);
  // Carry a nickname into the new card before comparing or recording hashes.
  // This keeps future upgrades automatic without claiming other user edits.
  let card = '';
  if (recorded && /\/docs\/agents\/roles\/(?!README\.md$)[^/]+\.md$/.test(file)) {
    const nick = lf.toString().match(/^Nickname:.*$/m);
    if (nick) {
      const text = readFileSync(source, 'utf8').replace(/^# .*$/m, title => title + '\n\n' + nick[0]);
      const bytes = Buffer.from(text);
      card = ' ' + blob(Number(length), bytes) + ' ' + bytes.toString('base64');
    }
  }
  console.log(blob(Number(length), lf) + (old ? ' old' : ' current') + card);
}
console.log('checked');
NODE
)"; then
    printf 'Error: cannot read a file in the target repo. Nothing was written.\n' >&2
    exit 1
  fi
  if [ "${hashes##*$'\n'}" != checked ]; then
    printf 'Error: the check of line ends did not finish. Nothing was written.\n' >&2
    exit 1
  fi
  at=0
  while read -r hash format card_hash card; do
    [ "$hash" != checked ] || break
    index="${lf_entries[$at]}"
    lf_hashes[$index]="$hash"
    if [ "$format" = old ]; then old_matches[$index]=1; fi
    if [ -n "$card" ]; then
      src_hashes[$index]="$card_hash"
      named_cards[$index]="$card"
    fi
    at=$((at + 1))
  done <<< "$hashes"
fi

# Files at the kit's paths that this run leaves as they are, the user's own too: no write may
# reach one under another name. First what no step below reports: the .git file of a linked worktree,
# and the settings of a harness outside the crew (a test compares them with the adapters).
owned=(.git .claude/settings.json .codex/hooks.json)
# True when scripts/hooks/pre-commit holds the kit's text after this run.
kit_hook_here=false
entry_index=-1
for entry in "${entries[@]+"${entries[@]}"}"; do
  entry_index=$((entry_index + 1))
  src_rel="${entry%%:*}"
  dest_rel="${entry#*:}"
  unless_spec=""
  case "$dest_rel" in
    *:unless=*)
      unless_spec="${dest_rel#*:unless=}"
      dest_rel="${dest_rel%%:unless=*}"
      ;;
  esac
  # ":keep" marks a file the user is asked to fill in: once edited, --force leaves it.
  keep=0
  case "$dest_rel" in
    *:keep) keep=1; dest_rel="${dest_rel%:keep}" ;;
  esac
  if blocked_destination "$dest_rel"; then continue; fi
  if [ -n "$unless_spec" ] && [ -z "$(lookup_recorded_hash "$dest_rel")" ]; then
    # Not written by the kit before: skip if the repo already has the thing.
    found_unless=""
    IFS='|' read -r -a unless_paths <<< "$unless_spec"
    for up in "${unless_paths[@]}"; do
      if [ -e "$TARGET_DIR/$up" ]; then found_unless="$up"; break; fi
    done
    if [ -n "$found_unless" ]; then
      printf 'skip %s (repo already has %s)\n' "$dest_rel" "$found_unless"
      owned+=("$dest_rel")
      continue
    fi
  fi
  src_hash="${src_hashes[$entry_index]}"

  action=create
  dest_hash=""
  if [ -n "${dest_at[$entry_index]}" ]; then
    dest_hash="${dest_hashes[${dest_at[$entry_index]}]}"
    lf_hash="${lf_hashes[$entry_index]:-$dest_hash}"
    recorded_hash="$(lookup_recorded_hash "$dest_rel")"
    if [ "$dest_rel" = scripts/hooks/pre-commit ] && [ "$dest_hash" != "$src_hash" ] && [ "$lf_hash" = "$src_hash" ]; then
      action=update # the one kit file that cannot run with CRLF line ends
    elif [ "$lf_hash" = "$src_hash" ]; then
      unchanged_copies+=("$dest_hash||$dest_rel")
      printf 'skip %s (unchanged)\n' "$dest_rel"
      if [ "$dest_rel" = scripts/hooks/pre-commit ]; then
        kit_hook_here=true
      fi
      new_manifest_lines+=("$src_hash $dest_rel")
      if [ "$recorded_hash" != "$src_hash" ]; then records_stale=true; fi
      continue
    elif [ -z "$recorded_hash" ]; then
      case "$dest_rel" in
        scripts/*|docs/agents/adapters/*.json|docs/agents/roles/*|docs/agents/workflow.md)
          collisions+=("$dest_rel") ;;
        *) printf 'skip %s (your own file)\n' "$dest_rel"
          owned+=("$dest_rel")
          not_in_force+=("the kit's $dest_rel (your own file was kept)") ;;
      esac
      continue
    elif [ "$dest_hash" = "$recorded_hash" ] || [ "$lf_hash" = "$recorded_hash" ] ||
         [ -n "${old_matches[$entry_index]:-}" ]; then
      action=update
    elif [ "$FORCE" -eq 1 ] && [ "$keep" -eq 1 ]; then
      printf 'skip %s (edited, left alone: yours to fill in)\n' "$dest_rel"
      new_manifest_lines+=("$recorded_hash $dest_rel")
      continue
    elif [ "$FORCE" -eq 1 ]; then
      action=forced
    else
      printf 'skip %s (edited)\n' "$dest_rel"
      if [ "$dest_rel" = scripts/hooks/pre-commit ] && [ "$lf_hash" != "$dest_hash" ]; then
        printf 'warning: %s has CRLF line ends, so commits that run it will fail. Save it with LF line ends.\n' "$dest_rel"
        not_in_force+=("the kit's pre-commit hook (your edited $dest_rel has CRLF line ends: save it with LF line ends)")
      fi
      new_manifest_lines+=("$recorded_hash $dest_rel")
      continue
    fi
  fi
  copies+=("$action|$src_rel|$dest_rel")
  copy_hashes+=("$dest_hash")
  copy_cards+=("${named_cards[$entry_index]:-}")
  copy_checks+=("$src_hash||$dest_rel")
  if [ "$action" = create ]; then new_copies+=("$src_hash $dest_rel"); fi
  if [ "$dest_rel" = scripts/hooks/pre-commit ]; then kit_hook_here=true; fi
  new_manifest_lines+=("$src_hash $dest_rel")
done

# Exit 0 alone does not show that a check ran: its last line does. $2 names another check.
finished() {
  if [ "${1##*$'\n'}" != checked ]; then
    printf 'Error: the check of %s did not finish. Nothing was written.\n' "${2:-the files to be replaced}" >&2
    exit 1
  fi
}

# The files --force would replace although the user edited them.
replaced=()
for copy in "${copies[@]+"${copies[@]}"}"; do
  IFS='|' read -r action src_rel dest_rel <<< "$copy"
  if [ "$action" = forced ]; then replaced+=("$dest_rel"); fi
done
for path in AGENTS.md CLAUDE.md .herdr-nakama/version .herdr-nakama/manifest; do
  blocked_destination "$path" || :
done

# Not a file the run writes, but the closing and Codex read it.
if [ -p "$TARGET_DIR/AGENTS.override.md" ]; then collisions+=("AGENTS.override.md (a named pipe)"); fi

# core.hooksPath names the main checkout's copy, so a linked worktree never runs its branch's hook.
OLD_HOOKS_PATH="scripts/hooks"
top="$(git -C "$TARGET_DIR" rev-parse --show-toplevel)"
HOOKS_PATH="$main_root/scripts/hooks"
# The commit hook of a linked worktree reads this one, and would wait on a pipe forever.
if [ -n "$main_root" ] && [ "$main_root" != "$top" ] && [ -p "$main_root/.nakama.conf" ]; then
  collisions+=("$main_root/.nakama.conf (a named pipe)")
fi
# True when the folder's hook module reads the main checkout's config. An older one reads the branch's.
current_module() {
  [ -f "$1/pre-commit.mjs" ] && [[ "$(<"$1/pre-commit.mjs")" = *'nakama-hook: config-from-main'* ]]
}
# Why the main checkout's hook cannot be used; empty when it can.
hooks_problem=""
if [ "$main_root" != "$top" ] && [ ! -x "$HOOKS_PATH/pre-commit" ]; then
  hooks_problem="the main checkout has no scripts/hooks/pre-commit"
  if [ -e "$HOOKS_PATH/pre-commit" ]; then hooks_problem="not executable: $HOOKS_PATH/pre-commit"; fi
elif ! current_module "$HOOKS_PATH" &&
     ! { [ "$main_root" = "$top" ] && [[ " ${copies[*]-} " = *'|scripts/hooks/pre-commit.mjs '* ]]; }; then
  # This run does not supply a current module.
  hooks_problem="the main checkout's scripts/hooks/pre-commit.mjs is missing or from an older kit"
fi
# The local value byte for byte: $(...) alone would drop a newline at its end, and so
# take a user's own path for the kit's old one.
local_hooks_path="$(git -C "$TARGET_DIR" config --local --get core.hooksPath && printf x || true)"
local_hooks_path="${local_hooks_path%$'\nx'}"

# Print a folder's path with symlinks resolved, even when its last parts do not exist
# yet: a dry run compares hooks folders before they are made, so -ef cannot. Takes an
# absolute path. The closing / keeps $(...) from stripping a name's trailing newline.
# A link to a folder that is not made yet is followed too, for 9 steps: it may lead to itself.
resolve_dir() {
  local dir="$1" rest="" name link links=0
  while [ ! -d "$dir" ]; do
    while [[ "$dir" = ?*/ ]]; do dir="${dir%/}"; done
    if [ -L "$dir" ] && [ "$links" -lt 9 ]; then
      links=$((links + 1))
      link="$(node -e 'process.stdout.write(fs.readlinkSync(process.argv[1]) + "/")' "$dir")"
      case "$link" in /*) dir="$link" ;; *) dir="${dir%/*}/$link" ;; esac
      continue
    fi
    name="${dir##*/}"
    [ "$name" = . ] || rest="/$name$rest"
    dir="${dir%/*}"
    dir="${dir:-/}"
  done
  cd -P "$dir" && printf '%s%s/' "$PWD" "$rest"
}

# The kit's value from before the repo's folder moved; empty when there is none. Nothing may
# exist at the path, not even a broken link, and it may not lead to this repo's own folder,
# which is only not made yet. It is also the one local value and the one Git uses. Before the
# first install the value cannot be the kit's, so it is someone else's and stays.
moved_hooks_path=""
if [[ "$local_hooks_path" = /*/scripts/hooks ]] &&
   { [ -f "$VERSION_FILE" ] || [ -f "$MANIFEST_FILE" ]; } &&
   [ ! -e "$local_hooks_path" ] && [ ! -L "$local_hooks_path" ] &&
   [ "$(git -C "$TARGET_DIR" config --local --get-all core.hooksPath)" = "$local_hooks_path" ] &&
   [ "$(git -C "$TARGET_DIR" config --get core.hooksPath)" = "$local_hooks_path" ]; then
  moved_hooks_path="$local_hooks_path"
  for kit_dir in "$top/scripts/hooks" "$main_root/scripts/hooks"; do
    if [ "$(resolve_dir "$local_hooks_path")" = "$(resolve_dir "$kit_dir")" ]; then moved_hooks_path=""; fi
  done
fi

# The one list of the files this run will write in the repo. The check, the closing and the choice to
# write the records read it, and each step below writes only what it reported here in a dry run.
writes=()
will_write() { blocked_destination "$1" || writes+=("$1"); }

if blocked_destination "$staffing"; then
  :
elif [ -p "$common_dir/machine-overlay.json" ]; then # the staffing check reads it
  collisions+=("$common_dir/machine-overlay.json (a named pipe)")
elif [ -f "$TARGET_DIR/$staffing" ] &&
     ! node "$KIT_DIR/kit/scripts/check-staffing.mjs" "$TARGET_DIR/$staffing" >/dev/null; then
  collisions+=("$staffing (invalid staffing)")
elif crew_plan="$(node "$KIT_DIR/scripts/install-adapters.mjs" "$KIT_DIR/kit" "$TARGET_DIR" --setup "$asked_crew" --dry-run)"; then
  finished "$crew_plan" "the crew and its settings"
  crew_plan="${crew_plan%checked}"
  while IFS= read -r line; do
    path="${line#* }"
    case "$line" in
      preview\ *) crew_preview="${line#preview }" ;;
      create\ *|merge\ *) will_write "$path" ;;
      blocked\ *) blocked_destination "$path" || collisions+=("$path") ;;
      keep\ *) owned+=("$path") ;;
      skip\ *) owned+=("${path%% (*}") ;;
    esac
  done <<< "$crew_plan"
elif [ "${#collisions[@]}" -eq 0 ]; then
  printf 'Error: cannot read the crew or its settings. Nothing was written.\n' >&2
  exit 1
fi
for copy in "${copies[@]+"${copies[@]}"}"; do
  IFS='|' read -r action src_rel dest_rel <<< "$copy"
  writes+=("$dest_rel")
done

unclear="$(node "$KIT_DIR/scripts/merge-instructions.mjs" --check "$KIT_DIR/kit" "$TARGET_DIR")"
# Exit 0 alone does not show that the check ran: its last line does.
if [ "${unclear##*$'\n'}" != 'checked every instruction file' ]; then
  printf 'Error: the check of AGENTS.md and CLAUDE.md did not finish. Nothing was written.\n' >&2
  exit 1
fi
while IFS= read -r line; do
  case "$line" in
    ''|'checked every instruction file') ;;
    *) collisions+=("$line") ;;
  esac
done <<< "$unclear"

# What a hook at the main checkout would run: "differs <files>" where they are not the kit's in
# more than line ends, "command <text>" for the check command, and "checked" last. After the
# main checkout come this run's copies into it: by the time the path is set those are the kit's.
look_at_hook() {
  node --input-type=module - "$KIT_DIR/kit" "$main_root" "$@" <<'NODE'
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [kit, main, ...copies] = process.argv.slice(2);
const { parseConfig } = await import(pathToFileURL(join(kit, 'scripts/guardrail-config.mjs')));
const copied = new Set(copies.map((copy) => copy.replace(/^[^|]*\|[^|]*\|/, '')));
const read = (path) => (statSync(path).isFile() ? readFileSync(path, 'utf8') : '').replaceAll('\r\n', '\n');
// The hook and every file it runs.
const files = ['scripts/hooks/pre-commit', 'scripts/hooks/pre-commit.mjs', 'scripts/guardrail-config.mjs',
  'scripts/check-plans.mjs', 'scripts/plan-check.mjs'];
const differs = files.filter((file) => {
  if (copied.has(file)) return false;
  try { return read(join(main, file)) !== read(join(kit, file)); } catch { return true; }
});
// The path covers the whole folder, so Git would run any other hook in it too.
let names = [];
try { names = readdirSync(join(main, 'scripts/hooks')); } catch { /* not there yet */ }
for (const name of names) {
  const file = `scripts/hooks/${name}`;
  if (files.includes(file) || name.endsWith('.sample')) continue;
  const stat = statSync(join(main, file), { throwIfNoEntry: false });
  if (stat?.isFile() && stat.mode & 0o111) differs.push(file);
}
// Text from the repo must not be able to hide itself on a terminal.
const visible = (text) => text.replace(/\p{C}/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);
if (differs.length) console.log(`differs ${visible(differs.join(', '))}`);
if (!copied.has('.nakama.conf')) {
  let text = '';
  try { text = read(join(main, '.nakama.conf')); } catch { /* none, so no command */ }
  // A wrong stage makes the parser throw, and would hide the command here.
  const { check_command: command } = parseConfig(text.split('\n').filter((line) => !/^\s*stage\s*=/.test(line)).join('\n'));
  if (command) console.log(`command ${visible(command)}`);
}
console.log('checked');
NODE
}

# A clone brings its own hook files and check command but no core.hooksPath, so setting that
# switches them on. Look at both before the first write. A path already set is left alone.
hook_differs=""
hook_command=""
if [ -z "$hooks_problem" ] &&
   { [ "$local_hooks_path" = "$OLD_HOOKS_PATH" ] || [ -n "$moved_hooks_path" ] ||
     ! git -C "$TARGET_DIR" config --get core.hooksPath >/dev/null; }; then
  hook_copies=()
  if [ "$main_root" = "$top" ]; then hook_copies=("${copies[@]+"${copies[@]}"}"); fi
  hook_check="$(look_at_hook "${hook_copies[@]+"${hook_copies[@]}"}")"
  finished "$hook_check" "the commit hook"
  while IFS= read -r line; do
    case "$line" in
      differs\ *) hook_differs="${line#differs }" ;;
      command\ *) hook_command="${line#command }" ;;
    esac
  done <<< "$hook_check"
fi

# Decided once, here; the step below only prints the report and sets the path.
hook_report=""
say() {
  local text
  printf -v text "$@"
  hook_report+="$text"
}
# Linked worktrees share the default hooks directory. Git's hooksPath override
# also affects rev-parse --git-path hooks, so inspect the common directory directly.
default_hooks="$common_dir/hooks"
has_hooks=false
kit_hooks=false
migrate_hooks=false
if [ "$local_hooks_path" = "$OLD_HOOKS_PATH" ] || [ -n "$moved_hooks_path" ]; then
  migrate_hooks=true
  has_hooks=true
  kit_hooks=true
  current_hooks_path="$(git -C "$TARGET_DIR" config --get core.hooksPath || true)"
elif current_hooks_path="$(git -C "$TARGET_DIR" config --get core.hooksPath)"; then
  has_hooks=true
  # Git expands ~ and strips leading ./ even before the hooks exist.
  # Anchor relative paths ourselves for Git 2.25.
  active_dir="$(git -C "$top" rev-parse --git-path hooks && printf x)"
  # Drop only Git's own newline: $(...) alone would also drop one in the path.
  active_dir="${active_dir%$'\nx'}"
  [[ "$active_dir" = /* ]] || active_dir="$top/$active_dir"
  for kit_dir in "$top/scripts/hooks" "$main_root/scripts/hooks"; do
    if [[ "$(resolve_dir "$active_dir")" = "$(resolve_dir "$kit_dir")" || "$active_dir" -ef "$kit_dir" ]]; then
      kit_hooks=true
    fi
  done
  say 'skip core.hooksPath (already %s)\n' "${current_hooks_path:-<empty>}"
fi
for hook in "$default_hooks"/*; do
  [[ -f "$hook" && -x "$hook" && "$hook" != *.sample ]] || continue
  if "$kit_hooks"; then
    say 'skipped by core.hooksPath: %s\n' "$hook"
  elif ! "$has_hooks"; then
    say 'skip core.hooksPath (existing hooks in %s)\n' "$default_hooks"
    has_hooks=true
  fi
done
# A hook manager that is not set up yet will take core.hooksPath for itself, and the kit's hook
# would then be skipped without a word. So the hook is its to run.
hook_manager=""
if [ -d "$TARGET_DIR/.husky" ]; then
  hook_manager=Husky
  manager_step='put that line in .husky/pre-commit'
fi
for file in "$TARGET_DIR"/{,.}lefthook.{yml,yaml,toml,json,jsonc}; do
  if [ -z "$hook_manager" ] && [ -f "$file" ]; then
    hook_manager=lefthook
    manager_step="save that line in a shell script of your own, and have ${file##*/} run it at pre-commit"
  fi
done
if [ -z "$hook_manager" ] && [ -f "$TARGET_DIR/.pre-commit-config.yaml" ]; then
  hook_manager=pre-commit
  manager_step='save that line in a shell script of your own, and have .pre-commit-config.yaml run it as a local hook with pass_filenames: false and always_run: true'
fi
if [ -n "$hook_manager" ] && ! "$has_hooks"; then
  say 'skip core.hooksPath (left to %s)\n' "$hook_manager"
  has_hooks=true
fi
# The line that runs the kit's hook from a hook of your own.
say_hook_line() {
  say '%s\n' '(exit $?) && /bin/sh -c '\''cd -P "./$(unset GIT_DIR; git rev-parse --show-cdup 2>/dev/null)" || exit; set -- "$(k=scripts/hooks/pre-commit; c="$(git rev-parse --git-common-dir)" || exit; g="$(git rev-parse --git-dir)" || exit; if ! [ "$g" -ef "$c" ]; then m=; if [ "$c/../.git" -ef "$c" ]; then w="$(unset GIT_DIR GIT_WORK_TREE; git -C "$c/.." rev-parse --is-inside-work-tree)" || exit; [ "$w" != true ] || m="$c/../$k"; fi; if [ -x "$m" ] && grep -qs "nakama-hook: config-from-main" "$m.mjs"; then k="$m"; elif [ -n "$m" ] && [ -e "$m.mjs" ] || [ -e "$k" ] || [ -e "$m" ]; then echo "Nakama: no current kit pre-commit in the main checkout; update the main checkout" >&2; exit; fi; fi; [ -x "$k" ] || k=:; printf %s "$k")"; [ -n "$1" ] || exit; "$1"'\'' || exit'
}
hooks_path_set=false
no_kit_hook="the kit's pre-commit hook, so commits are not checked"
if [ -n "$hooks_problem" ] && { ! "$has_hooks" || [ -n "$moved_hooks_path" ]; }; then
  # A path set here would be this branch's own hook, for every worktree.
  say 'skip core.hooksPath (%s)\n' "$hooks_problem"
  say 'warning: the kit pre-commit is not active, so commits are not checked. '
  say 'Install or upgrade the kit in the main checkout (%s), then run the installer again.\n' "$main_root"
  not_in_force+=("$no_kit_hook ($hooks_problem)")
elif ! "$has_hooks" && [ -n "$hook_differs" ] && [ "$FORCE" -eq 0 ]; then
  say "skip core.hooksPath (not the kit's: %s)\n" "$hook_differs"
  say 'warning: the kit pre-commit is not active, so commits are not checked. Setting core.hooksPath would run these files. '
  say 'Read them first, then run the installer again with --force to switch the hook on.\n'
  not_in_force+=("$no_kit_hook (not the kit's: $hook_differs)")
elif "$migrate_hooks" || ! "$has_hooks"; then
  if [ -n "$hook_differs" ]; then say "note: the hook runs files that are not the kit's: %s\n" "$hook_differs"; fi
  if [ -n "$hook_command" ]; then say 'note: .nakama.conf already has a check command. The hook runs it at each commit: %s\n' "$hook_command"; fi
  hooks_path_set=true
  if [ -n "$moved_hooks_path" ]; then
    say 'replace core.hooksPath %s (nothing is there; the repo has moved)\n' "$moved_hooks_path"
  fi
  say 'set core.hooksPath %s\n' "$HOOKS_PATH"
else
  if ! "$kit_hooks"; then
    if "$has_hooks" && [ -n "${active_dir:-}" ] && [ ! -d "$active_dir" ]; then
      not_in_force+=("$no_kit_hook (core.hooksPath names a folder that is not there: $current_hooks_path)")
    else
      not_in_force+=("the kit's pre-commit hook, unless your own hook runs it (your own hooks were kept)")
    fi
    # The line below runs the main checkout's hook, so an older one there needs the upgrade too.
    if [ -n "$hooks_problem" ]; then say 'warning: %s. Upgrade it first.\n' "$hooks_problem"; fi
    if [ -n "$hook_differs" ]; then
      say "warning: the line below runs files that are not the kit's: %s. Read them first.\n" "$hook_differs"
    fi
    if [ -n "$hook_command" ]; then say 'note: .nakama.conf already has a check command. The hook runs it at each commit: %s\n' "$hook_command"; fi
    say 'The kit pre-commit is not active. Add this line as the last command in your pre-commit shell hook, but before a closing `exec` or `exit`:\n'
    say_hook_line
    if [ -n "$hook_manager" ]; then say '%s owns the hook here: %s.\n' "$hook_manager" "$manager_step"; fi
  fi
fi
# The path is the kit's, or is about to be, and the manager's own setup may still come.
if [ -n "$hook_manager" ] && { "$hooks_path_set" || { "$kit_hooks" && ! "$migrate_hooks"; }; }; then
  say "warning: %s is in this repo, and core.hooksPath is the kit's. Once %s is set up, one of the two hooks may not run. " \
    "$hook_manager" "$hook_manager"
  say 'If its setup refuses while the path is set, run `git config --unset core.hooksPath` first. '
  say 'Add this line as the last command in your pre-commit shell hook, but before a closing `exec` or `exit`:\n'
  say_hook_line
  say '%s owns the hook here: %s.\n' "$hook_manager" "$manager_step"
fi

# The kit's section in AGENTS.md is replaced on any run, with whatever was typed inside it.
section_preview="$(node --input-type=module -e '
  import { pathToFileURL } from "node:url";
  const [kit, target] = process.argv.slice(1);
  const { installInstructionFiles } = await import(pathToFileURL(`${kit}/scripts/merge-instructions.mjs`));
  const preview = {};
  for (const line of installInstructionFiles(`${kit}/kit`, target, { dryRun: true, preview })) console.log(line);
  console.log("preview " + JSON.stringify(preview));
  console.log("checked");
' "$KIT_DIR" "$TARGET_DIR")"
finished "$section_preview"
while IFS= read -r line; do
  case "$line" in
    create\ *|update\ *) path="${line#* }"; will_write "${path%% *}" ;;
    preview\ *) instruction_preview="${line#preview }" ;;
  esac
done <<< "$section_preview"

# Keep default handoffs (private/) out of Git via .gitignore without touching user lines.
gitignore_ignores_private() {
  node --input-type=commonjs - "$TARGET_DIR" <<'NODE'
const { spawnSync } = require('node:child_process');
const [target] = process.argv.slice(2);
const res = spawnSync(
  'git',
  ['-C', target, '-c', 'core.excludesFile=/dev/null', 'check-ignore', '--no-index', '-z', '-v', '--stdin'],
  { input: 'private/\0', encoding: 'utf8' },
);
if (res.status !== 0 && res.status !== 1) process.exit(2);
if (res.status === 1) process.exit(1);
const [source, , pattern] = (res.stdout ?? '').split('\0');
process.exit(source === '.gitignore' && !pattern.startsWith('!') && /^\/?private\/?$/.test(pattern) ? 0 : 1);
NODE
}

gitignore_advice() {
  printf "Before saving a handoff, make sure the repo's .gitignore is a regular file and add private/ on its own line if missing.\n" >&2
}

check_gitignore_file() {
  node --input-type=commonjs - "$TARGET_DIR" <<'NODE'
const { lstatSync } = require('node:fs');
const { join } = require('node:path');
const stat = lstatSync(join(process.argv[2], '.gitignore'), { throwIfNoEntry: false });
if (stat?.isSymbolicLink()) {
  console.error('.gitignore is a symbolic link; refusing to read or write it.');
  process.exit(1);
}
if (stat && !stat.isFile()) {
  console.error('.gitignore is not a regular file; refusing to read or write it.');
  process.exit(1);
}
NODE
}

gitignore_planned=false
gitignore_check=0
gitignore_ignores_private || gitignore_check=$?
case "$gitignore_check" in
  0) ;;
  1)
    gitignore_planned=true
    will_write .gitignore
    ;;
  *)
    printf 'Error: cannot tell whether Git ignores private/. Nothing was written.\n' >&2
    exit 1
    ;;
esac

hook_file="$TARGET_DIR/scripts/hooks/pre-commit"
hook_needs_mode=false
if "$kit_hook_here" && [ ! -L "$hook_file" ]; then
  # A new copy gets the mode of the kit's own.
  mode_from="$hook_file"
  if [ ! -e "$hook_file" ]; then mode_from="$KIT_DIR/kit/scripts/hooks/pre-commit"; fi
  [ -x "$mode_from" ] || hook_needs_mode=true
fi

current_version="$(version_on_disk)"
write_records=false
if [ "${#writes[@]}" -gt 0 ] || "$hooks_path_set" || "$hook_needs_mode" || "$records_stale" ||
   [ "$current_version" != "$KIT_VERSION" ]; then
  write_records=true
  will_write .herdr-nakama/version
  will_write .herdr-nakama/manifest
fi

# Skill folders have their own plan. Only completed publications reach the closing list.
skill_creates=()
skill_writes=()
if [ "$SKIP_SKILLS" != true ]; then
  skills=()
  for file in "$KIT_DIR"/kit/skills/*/SKILL.md; do
    [ -f "$file" ] || continue
    folder="${file%/*}"
    skills+=("${folder##*/}")
  done
  for skill in "${skills[@]}"; do
    for root in .agents .claude; do
      [ -d "$TARGET_DIR/$root/skills/$skill" ] || blocked_destination "$root/skills/$skill" directory || :
    done
  done
  if kit_skills_plan="$(skill_files plan)" || [ "${#collisions[@]}" -eq 0 ]; then
    finished "$kit_skills_plan" "the kit's skills"
  fi
  while IFS= read -r line; do
    case "$line" in
      create\ *) skill_creates+=("${line#create }") ;;
      owned\ *) owned+=("${line#owned }") ;;
      write\ *) skill_writes+=("${line#write }") ;;
      blocked\ *) blocked_destination "${line#blocked }/SKILL.md" || : ;;
    esac
  done <<< "$kit_skills_plan"
fi

# Everything the run writes, with what it writes in the Git directory, by absolute path. "forced"
# marks the edited files --force would replace.
to_check=("${skill_creates[@]+"${skill_creates[@]}"}" "${writes[@]+"${writes[@]}"}" "${skill_writes[@]+"${skill_writes[@]}"}")
if ! "$gitignore_planned" && { [ -L "$TARGET_DIR/.gitignore" ] || { [ -e "$TARGET_DIR/.gitignore" ] && [ ! -f "$TARGET_DIR/.gitignore" ]; }; }; then
  to_check+=(.gitignore)
fi
if "$hook_needs_mode"; then to_check+=(scripts/hooks/pre-commit); fi

# Re-read the index after the questions, with every planned repo path but no absolute Git paths.
preflight="$(can_a_ticket_be_done case "${to_check[@]+"${to_check[@]}"}")"
heed "$preflight"

if "$hooks_path_set"; then
  # A linked worktree shares the main checkout's local config.
  config="$(git -C "$TARGET_DIR" rev-parse --git-path config)"
  case "$config" in /*) ;; *) config="$top/$config" ;; esac
  if [ ! -f "$config" ] && { [ -e "$config" ] || [ -L "$config" ]; }; then collisions+=("$config"); else to_check+=("$config"); fi
  if [ -e "$config.lock" ] || [ -L "$config.lock" ]; then
    collisions+=("$config.lock (wait for Git to finish before handling this lock)")
  fi
fi
forced=("${replaced[@]+"${replaced[@]}"}")
case "$section_preview" in
  *"update AGENTS.md (replaced "*) replaced+=(AGENTS.md) ;;
esac
if [ "${#replaced[@]}" -gt 0 ]; then to_check+=("$(cd "$common_dir" && pwd)/nakama-replaced"); fi
for line in "${new_manifest_lines[@]+"${new_manifest_lines[@]}"}"; do owned+=("${line#* }"); done

# A write is judged by where it lands, with every link on the way followed. It must stay in the
# repo, and only Git's own files in its Git directory; linked docs and .claude folders may lead out.
# No two may land in one file. The records replace the whole file, so they may not land in one of the user's.
if [ "${#to_check[@]}" -gt 0 ]; then
  strays="$(node --input-type=commonjs - "$TARGET_DIR" "$common_dir" "${#forced[@]}" "${#to_check[@]}" \
    "${forced[@]+"${forced[@]}"}" "${to_check[@]}" "${owned[@]+"${owned[@]}"}" <<'NODE'
const { lstatSync, realpathSync, statSync } = require('node:fs');
const { basename, dirname, isAbsolute, join, sep } = require('node:path');
const [target, gitDir, forcedCount, writeCount, ...paths] = process.argv.slice(2);
const forced = new Set(paths.splice(0, Number(forcedCount)));
const writes = new Set(paths.splice(0, Number(writeCount)));
const full = (path) => (isAbsolute(path) ? path : join(target, path));
// The real path, also of a file whose last folders are not made yet.
function landing(path) {
  try { return realpathSync.native(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return join(landing(dirname(path)), basename(path));
}
const [root, gitRoot] = [target, gitDir].map(landing);
const inside = (folder, path) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
function allowed(path) {
  if (isAbsolute(path)) return [root, gitRoot];
  const [top] = path.split('/');
  if (top === '.herdr-nakama') return [join(root, top)];
  // The two skills folders may be one, by a link between them.
  const linked = path.startsWith('.agents/skills/') ? '.claude' : top;
  return ['docs', '.claude'].includes(linked) && !forced.has(path) ? [root, landing(join(target, linked))] : [root];
}
// One file is one place, also under a hard link.
function place(path) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}` : landing(path);
}
function problem(path) {
  if (path === '.gitignore') {
    const giStat = lstatSync(full(path), { throwIfNoEntry: false });
    if (giStat?.isSymbolicLink()) {
      const real = landing(full(path));
      if (!isAbsolute(path) && inside(gitRoot, real) && !inside(gitRoot, root)) return `a link into the Git directory, to ${real}`;
      return inside(root, real) ? `a symbolic link to ${real}` : `a link out of the repo, to ${real}`;
    }
    if (giStat && !giStat.isFile()) return 'not a regular file';
  }
  const stat = forced.has(path) && lstatSync(full(path));
  const through = '; --force would write through it';
  if (stat && stat.isSymbolicLink()) return `a symbolic link${through}`;
  if (stat && stat.nlink > 1) return `a hard link: the file has another name${through}`;
  const real = landing(full(path));
  // A worktree may itself lie in the Git directory.
  if (!isAbsolute(path) && inside(gitRoot, real) && !inside(gitRoot, root)) return `a link into the Git directory, to ${real}`;
  if (allowed(path).some((folder) => inside(folder, real))) return '';
  if (stat) return `in a folder that links out of the repo${through}`;
  return inside(root, real) ? `a link to ${real}, which this file would replace` : `a link out of the repo, to ${real}`;
}
// A skill may be one folder under both skills folders.
const name = (path) => path.replace(/^\.(agents|claude)\/skills\//, 'skills/');
const taken = new Map();
for (const path of paths) {
  if (writes.has(path)) continue;
  try { taken.set(place(full(path)), path); } catch { /* cannot be reached, so no write lands there */ }
}
for (const path of writes) {
  let reason;
  try {
    reason = problem(path);
    const at = place(full(path));
    const other = taken.get(at);
    if (!reason && other && name(other) !== name(path)) reason = `the same file as ${other}`;
    if (!other) taken.set(at, path);
  } catch (error) {
    reason = `cannot tell where it leads: ${error.code}`;
  }
  if (reason) console.log(`${path} (${reason})`);
}
console.log('checked');
NODE
)"
  finished "$strays" "where the files would land"
  while IFS= read -r line; do
    [ "$line" = checked ] || collisions+=("$line")
  done <<< "$strays"
fi

if [ "${#collisions[@]}" -gt 0 ]; then
  {
    printf 'Error: file collisions. Nothing was written.\n'
    printf '  %s\n' "${collisions[@]}"
    if [ ! -f "$MANIFEST_FILE" ]; then
      printf 'Missing .herdr-nakama/manifest. Changed files count as your own. Restore the manifest if available.\n'
    fi
    if [[ "${collisions[*]}" = *'(a link out of the repo'* ]]; then
      printf 'For a link out of the repo: put a real copy in place of the link, or move what it leads to into the repo.\n'
    fi
    printf 'Move or rename the listed paths, or fix the reason given, then run the same command again.\n'
  } >&2
  exit 1
fi

# Asked here, once it is known whether the kit's hook runs, and still before the first write.
hook_runs=false
if "$hooks_path_set" || "$kit_hooks"; then hook_runs=true; fi
plan_check="$(check_the_plans "$hook_runs")"
heed "$plan_check"

# The old value runs each branch's own hook, so it is never left in place with a warning.
if [ -n "$hooks_problem" ] && [ "$local_hooks_path" = "$OLD_HOOKS_PATH" ]; then
  {
    printf "Error: %s, and core.hooksPath is still %s, which runs each branch's own hook. Nothing was written.\n" "$hooks_problem" "$OLD_HOOKS_PATH"
    printf 'Upgrade the main checkout first (run the installer there; --force replaces an edited hook), or run git config --local --unset core.hooksPath.\n'
  } >&2
  exit 1
fi

written_files=("${writes[@]+"${writes[@]}"}")

# Every copy is made before the first write, each run in a new folder of the Git directory
# that all worktrees share, so no run overwrites an earlier copy.
no_copy() {
  printf 'Error: cannot keep a copy of the files to be replaced. Nothing was written to the repo.\n' >&2
  exit 1
}
if [ "${#replaced[@]}" -gt 0 ]; then
  copies_dir="$(git -C "$top" rev-parse --git-common-dir)"
  [[ "$copies_dir" = /* ]] || copies_dir="$top/$copies_dir"
  # A dry run stops where the real run would: the folder, or the one it goes in, must take a new one.
  copies_parent="$copies_dir"
  copies_dir="$copies_dir/nakama-replaced"
  if [ -e "$copies_dir" ] || [ -L "$copies_dir" ]; then copies_parent="$copies_dir"; fi
  if ! [[ -d "$copies_parent" && -w "$copies_parent" && -x "$copies_parent" ]]; then no_copy; fi
  if [ "$DRY_RUN" -eq 1 ]; then
    for path in "${replaced[@]}"; do
      printf 'would copy %s into a new folder in %s\n' "$path" "$copies_dir"
    done
  else
    run_dir="$(node -e '
      const fs = require("node:fs");
      fs.mkdirSync(process.argv[1], { recursive: true });
      const time = new Date().toISOString().replace(/[:.]/g, "-");
      process.stdout.write(fs.mkdtempSync(`${process.argv[1]}/${time}-`));
    ' "$copies_dir" 2>/dev/null)" || no_copy
    [ -d "$run_dir" ] || no_copy
    for path in "${replaced[@]}"; do
      case "$path" in */*) mkdir -p "$run_dir/${path%/*}" || no_copy ;; esac
      cp "$TARGET_DIR/$path" "$run_dir/$path" || no_copy
      printf 'copied %s to %s\n' "$path" "$run_dir/$path"
    done
  fi
fi

# Exclude pre-existing untracked paths from removal. The x marks a complete listing.
untracked_before=""
if [ "$DRY_RUN" -eq 0 ]; then
  untracked_before="$(git -C "$TARGET_DIR" ls-files -z --others --exclude-standard | tr '\0' '\n' && printf x)" || untracked_before=""
fi

# The setup step reports its staffing file first, then any settings merges for that crew.
crew_out="$crew_plan"
if [ "$DRY_RUN" -eq 0 ]; then
  crew_out="$(node "$KIT_DIR/scripts/install-adapters.mjs" "$KIT_DIR/kit" "$TARGET_DIR" --setup "$asked_crew" --preview "$crew_preview")"
fi
start_line=""
while IFS= read -r line; do
  case "$line" in
    '') continue ;;
    preview\ *) continue ;;
    start\ *) start_line="${line#start }"; continue ;;
    create\ *)
      crew_path="${line#create }"
      new_manifest_lines=("generated $crew_path" "${new_manifest_lines[@]}")
      ;;
    keep\ *)
      crew_path="${line#keep }"
      line="skip $crew_path (kept; run node scripts/setup-crew.mjs to change it)"
      if [ -f "$MANIFEST_FILE" ]; then
        while IFS= read -r record || [ -n "$record" ]; do
          record="${record%$'\r'}"
          if [[ "$record" == *" $crew_path" ]]; then
            new_manifest_lines=("$record" "${new_manifest_lines[@]}")
            break
          fi
        done < "$MANIFEST_FILE"
      fi
      ;;
    not\ in\ force\ *) continue ;; # the closing names it, from what is on disk
  esac
  printf '%s\n' "$line"
done <<< "$crew_out"

not_finished() {
  printf 'Error: cannot write %s. The install is not finished. Solve the problem above, then run the installer again.\n' "$1" >&2
  exit 1
}
# Copy into a private folder first. Publishing with a hard link cannot replace a
# file that appeared meanwhile, and cleanup never removes a user's destination.
stage=""
trap '[ -z "$stage" ] || rm -rf -- "$stage"' EXIT
updates=()
for i in "${!copies[@]}"; do
  IFS='|' read -r action src_rel dest_rel <<< "${copies[$i]}"
  if [ "$action" = forced ]; then
    printf 'update %s (forced)\n' "$dest_rel"
  else
    printf '%s %s\n' "$action" "$dest_rel"
  fi
  if [ "$DRY_RUN" -eq 0 ]; then
    if [ "$action" = create ]; then
      if [ -z "$stage" ]; then
        made_stage="$(node -e 'process.stdout.write(require("node:fs").mkdtempSync(process.argv[1] + "/.nakama-"))' "$TARGET_DIR")"
        [[ "$made_stage" = "$TARGET_DIR"/.nakama-?????? ]] || not_finished "$dest_rel"
        stage="$made_stage"
      fi
      staged="$stage/$dest_rel"
      [ -d "${staged%/*}" ] || mkdir -p "${staged%/*}"
      cp "$KIT_DIR/kit/$src_rel" "$staged" || not_finished "$dest_rel"
      updates+=("$staged" "$dest_rel" "")
    else
      source="$KIT_DIR/kit/$src_rel"
      if [ -n "${copy_cards[$i]}" ]; then source="card:${copy_cards[$i]}"; fi
      updates+=("$source" "$dest_rel" "${copy_hashes[$i]}")
    fi
  fi
done

# Triples of source, destination and the raw Git blob hash seen during planning.
# An empty hash means there was no file. Stop before claiming a skipped file in
# the manifest or switching on a hook that is no longer the one we checked.
write_planned() {
  node --input-type=module -e '
    import { existsSync, mkdirSync, readFileSync } from "node:fs";
    import { dirname, join } from "node:path";
    import { pathToFileURL } from "node:url";
    const [kit, target, ...updates] = process.argv.slice(1);
    const { publishNew, writeWhole } = await import(pathToFileURL(join(kit, "scripts/setup-crew.mjs")));
    for (let i = 0; i < updates.length; i += 3) {
      const [source, file, expected] = updates.slice(i, i + 3);
      const path = join(target, file);
      const record = file === ".herdr-nakama/version" || file === ".herdr-nakama/manifest";
      try {
        if (!expected) mkdirSync(dirname(path), { recursive: true });
        if (record) writeWhole(path, source, expected || null);
        else if (source.startsWith("card:")) writeWhole(path, Buffer.from(source.slice(5), "base64"), expected);
        else if (expected) writeWhole(path, readFileSync(source), expected);
        else if (existsSync(source)) publishNew(source, path, file); // closing reports a missing copy
      } catch (error) {
        console.error(error.message.startsWith("skip ") ? error.message : `${file}: ${error.message}`);
        process.exit(1);
      }
    }
  ' "$KIT_DIR/kit" "$TARGET_DIR" "$@" || not_finished "a kit file"
}
if [ "${#updates[@]}" -gt 0 ]; then write_planned "${updates[@]}"; fi
if [ -n "$stage" ]; then rm -rf -- "$stage"; stage=""; fi

# Git ignores a hook that is not executable, and an update keeps the mode of a file already there.
# Only the kit's own text gets the mode: a user's edit is theirs to switch on, and a link
# leads to a file that is not the kit's.
hook_made_executable=false
if "$hook_needs_mode"; then
  if [ "$DRY_RUN" -eq 1 ] || { chmod +x "$hook_file" 2>/dev/null && [ -x "$hook_file" ]; }; then
    hook_made_executable=true
    printf 'chmod +x scripts/hooks/pre-commit (Git ignores a hook that is not executable)\n'
    if [[ " ${copies[*]-} " != *'|scripts/hooks/pre-commit '* ]]; then written_files+=(scripts/hooks/pre-commit); fi
  fi
fi

# Only migrate the exact local value we saw or set a still-unset key.
# Preserve empty and newline-terminated values. Git locks the config during
# its own write, but another writer can still win between these two commands.
hooks_path_unchanged() {
  local current
  if "$migrate_hooks"; then
    current="$(git -C "$TARGET_DIR" config --local --get-all core.hooksPath && printf x)" || return 1
    [ "$current" = "$local_hooks_path"$'\nx' ]
  elif git -C "$TARGET_DIR" config --get core.hooksPath >/dev/null; then
    return 1
  else
    [ "$?" -eq 1 ] # missing, not a read error
  fi
}
if "$hooks_path_set" && [ "$DRY_RUN" -eq 0 ]; then
  if ! hooks_path_unchanged; then
    printf 'skip core.hooksPath (changed during install, left alone). Run the installer again.\n' >&2
    exit 1
  fi
  git -C "$TARGET_DIR" config --local core.hooksPath "$HOOKS_PATH"
fi
printf '%s' "$hook_report"

# With the path on the kit's folder, Git still skips a hook it cannot execute, without an error.
git_hook=""
if "$hooks_path_set"; then git_hook="$HOOKS_PATH/pre-commit"
elif "$kit_hooks" && [ -n "${active_dir:-}" ]; then git_hook="${active_dir%/}/pre-commit"
fi
if [ -n "$git_hook" ] && [ ! -x "$git_hook" ]; then
  if [ "$DRY_RUN" -eq 1 ] && [ "$(resolve_dir "${git_hook%/*}")" = "$(resolve_dir "$top/scripts/hooks")" ] &&
     { "$hook_made_executable" || { "$kit_hook_here" && [ ! -e "$git_hook" ] && [ ! -L "$git_hook" ]; }; }; then
    : # the real run puts it right
  else
    ignored_hook="not executable: $git_hook"
    if [ ! -e "$git_hook" ]; then ignored_hook="not there: $git_hook"; fi
    printf 'warning: Git ignores the kit pre-commit, so commits are not checked (%s). ' "$ignored_hook"
    if [ -e "$git_hook" ]; then printf 'Read the file, then make it executable: chmod +x %q\n' "$git_hook"
    else printf 'Install the kit in the main checkout to get it.\n'
    fi
    not_in_force+=("$no_kit_hook ($ignored_hook)")
  fi
elif [ -n "$git_hook" ] && ! current_module "${git_hook%/*}"; then
  hook_owner="$main_root"
  if [ "$(resolve_dir "${git_hook%/*}")" = "$(resolve_dir "$top/scripts/hooks")" ]; then hook_owner="$top"; fi
  if [ "$DRY_RUN" -eq 1 ] && [ "$hook_owner" = "$top" ] && [[ " ${copies[*]-} " = *'|scripts/hooks/pre-commit.mjs '* ]]; then
    : # the real run puts it right
  else
    # Not "commits are not checked": an old module checks by the branch's config, and without one each commit fails.
    old_module="missing or from an older kit: ${git_hook%/*}/pre-commit.mjs"
    printf 'warning: the kit pre-commit is not current (%s). ' "$old_module"
    printf 'Run the installer in %s; --force replaces an edited hook.\n' "$hook_owner"
    not_in_force+=("the kit's current pre-commit hook ($old_module)")
  fi
fi

hook_was_active=false
if [ -n "$git_hook" ] && [ -x "$git_hook" ]; then hook_was_active=true; fi

instruction_args=("$KIT_DIR/kit" "$TARGET_DIR" --preview "$instruction_preview")
if [ "$DRY_RUN" -eq 1 ]; then instruction_args+=(--dry-run); fi
instruction_changes="$(node "$KIT_DIR/scripts/merge-instructions.mjs" "${instruction_args[@]}")"
while IFS= read -r line; do
  [ -n "$line" ] || continue
  # A new file or an added section shows in the closing list. The rest needs saying.
  case "$line" in
    skip\ *|*' (replaced '*) printf '%s\n' "$line" ;;
  esac
done <<< "$instruction_changes"

if [ "$DRY_RUN" -eq 0 ] && "$write_records"; then
  printf -v manifest_text '%s\n' "${new_manifest_lines[@]}"
  write_planned "$KIT_VERSION"$'\n' .herdr-nakama/version "$version_hash" \
    "$manifest_text" .herdr-nakama/manifest "$manifest_hash"
fi

# Only a successful publication contributes paths to the list and removal index.
skill_leaves=""
published_skills=()
record_publications() {
  local line
  while IFS= read -r line; do
    case "$line" in
      leaf\ *) skill_leaves+="$line"$'\n' ;;
      write\ *) published_skills+=("${line#write }") ;;
    esac
  done <<< "$1"
}

skills_status=0

install_kit_skills() {
  local mode=install out line status=0 present=0 in_the_way=0 folders=" "
  if [ "$DRY_RUN" -eq 1 ]; then
    printf "Kit skills: skipped (dry run).\n"
    if [ "$SKIP_SKILLS" = true ]; then return 0; fi
    mode=plan
  elif [ "$SKIP_SKILLS" = true ]; then
    printf "Kit skills: skipped (--skip-skills).\n"
    return 0
  fi

  # Only pass the checked plan to the copy step when there are writes.
  if [ "$mode" = plan ] || [[ $'\n'"$kit_skills_plan" != *$'\nwrite '* ]]; then out="$kit_skills_plan"; else out="$(skill_files install "$kit_skills_plan")" || status=$?; fi
  if [ "$mode" = install ]; then record_publications "$out"; fi
  while IFS= read -r line; do
    case "$line" in
      write\ *)
        line="${line#write }"
        case "$folders" in *" ${line##*/} "*) ;; *) folders="$folders${line##*/} " ;; esac
        ;;
      blocked\ *)
        in_the_way=$((in_the_way + 1))
        printf 'Kit skills: %s holds no SKILL.md and is in the way.\n' "${line#blocked }"
        ;;
    esac
  done <<< "$out"
  if [ "$mode" = plan ]; then return 0; fi
  if [ "$status" -ne 0 ] || [ "${out##*$'\n'}" != checked ]; then
    printf "Kit skills: could not copy the kit's skills.\n" >&2
    skills_status=1
    return 0
  fi
  local all=("$KIT_DIR"/kit/skills/*/SKILL.md) names
  read -r -a names <<< "$folders"
  present=$((${#all[@]} - ${#names[@]}))
  if [ "${#names[@]}" -eq 0 ] && [ "$in_the_way" -eq 0 ]; then
    printf "Kit skills: all %d already present, skipped.\n" "$present"
  else
    printf 'Kit skills: installed %d.\n' "${#names[@]}"
  fi
}

skill_notices() {
  local line
  while IFS= read -r line; do
    case "$line" in
      older\ *) printf "An older kit skill is still in use at %s. To refresh it, move both skill entries in .agents/skills and .claude/skills aside in the owning checkout, then rerun the installer. Keep your copies until you've checked the new skill.\n" "${line#older }" ;;
      kept\ *)
        line="${line#kept }"
        local message="the kit's skill ${line%% *} (the one in ${line#* } is not this kit's and was kept)"
        if [ "$DRY_RUN" -eq 1 ]; then printf 'Not in force: %s\n' "$message"; else not_in_force+=("$message"); fi
        ;;
    esac
  done <<< "$1"
}

install_kit_skills
if [ "$SKIP_SKILLS" != true ]; then skill_credit; fi
if [ "$DRY_RUN" -eq 1 ] && [ "$SKIP_SKILLS" != true ]; then skill_notices "$kit_skills_plan"; fi

# Record the files written or planned.
in_list() {
  local want="$1" item
  shift
  for item in "$@"; do if [ "$item" = "$want" ]; then return 0; fi; done
  return 1
}

ensure_gitignore_private() {
  check_gitignore_file || return 1
  local check_rc=0
  gitignore_ignores_private || check_rc=$?
  case "$check_rc" in
    0)
      if ! "$gitignore_present"; then
        printf 'skip .gitignore (already ignores private/, left alone)\n' >&2
      fi
      printf 'unchanged\n'
      return 0
      ;;
    1) ;;
    *)
      printf 'Error: cannot tell whether Git ignores private/.\n' >&2
      return 2
      ;;
  esac
  node --input-type=commonjs - "$TARGET_DIR" "$gitignore_present" <<'NODE'
const { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, writeSync } = require('node:fs');
const { join } = require('node:path');
const file = join(process.argv[2], '.gitignore');
const stat = lstatSync(file, { throwIfNoEntry: false });
if (stat?.isSymbolicLink()) {
  console.error('.gitignore is a symbolic link; refusing to read or write it.');
  process.exit(1);
}
if (stat && !stat.isFile()) {
  console.error('.gitignore is not a regular file; refusing to read or write it.');
  process.exit(1);
}
function appeared() {
  console.error('skip .gitignore (changed during install, left alone)');
  process.exit(1);
}
if (stat && process.argv[3] === 'false') appeared();
let fd;
try {
  if (!stat) {
    fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o666);
    const data = Buffer.from('private/\n', 'ascii');
    for (let offset = 0; offset < data.length;) offset += writeSync(fd, data, offset, data.length - offset);
  } else {
    fd = openSync(file, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) {
      console.error('.gitignore is not a regular file; refusing to read or write it.');
      process.exit(1);
    }
    const existing = readFileSync(fd);
    const eol = existing.includes(Buffer.from('\r\n')) ? '\r\n' : '\n';
    const prefix = existing.length === 0 || existing[existing.length - 1] === 0x0a ? '' : eol;
    const data = Buffer.from(`${prefix}private/${eol}`, 'ascii');
    for (let offset = 0; offset < data.length;) offset += writeSync(fd, data, offset, data.length - offset);
  }
} catch (error) {
  if (error.code === 'EEXIST') appeared();
  throw error;
} finally {
  if (fd !== undefined) closeSync(fd);
}
console.log('wrote');
NODE
}

if [ "$DRY_RUN" -eq 1 ]; then
  if "$gitignore_planned"; then printf 'merge .gitignore\n'; fi
else
  gitignore_result=unchanged
  gitignore_rc=0
  gitignore_result="$(ensure_gitignore_private)" || gitignore_rc=$?
  if [ "$gitignore_rc" -ne 0 ]; then
    gitignore_advice
    if [ "$skills_status" -ne 0 ]; then
      printf 'Error: cannot verify or update .gitignore. The install is not finished. Solve the problem above, then run the installer again.\n' >&2
      exit "$skills_status"
    fi
    if [ "$gitignore_rc" -eq 2 ]; then
      printf 'The install is not finished. Solve the problem above, then run the installer again.\n' >&2
      exit 1
    fi
    not_finished ".gitignore"
  fi
  if [ "$gitignore_result" = wrote ]; then
    printf 'merge .gitignore\n'
    in_list .gitignore "${written_files[@]+"${written_files[@]}"}" || written_files+=(.gitignore)
  else
    listed=("${written_files[@]+"${written_files[@]}"}")
    written_files=()
    for path in "${listed[@]+"${listed[@]}"}"; do
      [ "$path" = .gitignore ] || written_files+=("$path")
    done
  fi
fi

if [ "$DRY_RUN" -eq 0 ]; then
  written_files+=("${published_skills[@]+"${published_skills[@]}"}")
else
  written_files+=("${skill_writes[@]+"${skill_writes[@]}"}")
fi

# What the repo holds now, whatever the steps above reported. Prints "missing <file>" for each
# thing the kit should have written, "kept <what>" for each the user's own file keeps out, and
# "checked" last. Compare copies and planned hashes, and require retained files to exist.
verify_install() {
  node --input-type=module - verify "$KIT_DIR" "$TARGET_DIR" "$crew_preview" "$staffing" "$@" <<'NODE'
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [kit, target, crew, staffing, ...entries] = process.argv.slice(3);
const preview = JSON.parse(crew);
const load = (file) => import(pathToFileURL(join(kit, 'scripts', file)));
const { fileStamp } = await load('../kit/scripts/setup-crew.mjs');
const { codexCutsSection, installInstructionFiles } = await load('merge-instructions.mjs');
const { installAdapters } = await load('install-adapters.mjs');
const absent = new Set();
const missing = file => absent.add(file);
for (const [file, hash] of Object.entries(preview.outputs ?? {})) {
  if (file === staffing) entries.push(hash + '||' + file);
}

for (const entry of entries) {
  const [, action, source, dest] = entry.match(/^([^|]*)\|([^|]*)\|([^]*)$/);
  const path = join(target, dest);
  let there = false;
  try {
    if (statSync(path).isFile()) {
      if (action === 'page') {
        // A navigator page counts with the line ends Git may have written.
        const bytes = readFileSync(path);
        const shipped = readFileSync(join(kit, 'kit', source));
        there = bytes.equals(shipped) || bytes.toString('latin1').replaceAll('\r\n', '\n') === shipped.toString('latin1');
      } else if (source) there = readFileSync(path).equals(readFileSync(join(kit, 'kit', source)));
      else if (action === 'there') there = true;
      else there = fileStamp(readFileSync(path), action.length) === action;
    }
  } catch { /* not there */ }
  if (!there) missing(dest);
}
// What the same steps would still do is what is not there yet.
for (const line of installInstructionFiles(join(kit, 'kit'), target, { dryRun: true })) {
  missing(line.split(' ')[1]);
}
// Codex reads a root AGENTS.override.md, also an empty or unreadable one, in place of AGENTS.md (seen with codex-cli
// 0.179.0), up to the same limit. One that holds the whole section there hides nothing.
function overrideHidesSection() {
  const path = join(target, 'AGENTS.override.md');
  const lines = (bytes) => bytes.toString('utf8').replace(/\r\n/g, '\n');
  try {
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return null;
    const section = lines(readFileSync(join(kit, 'kit', 'AGENTS.md'))).trimEnd();
    if (lines(readFileSync(path).subarray(0, 32 * 1024)).includes(section)) return '';
  } catch { /* unreadable, or a link to itself: Codex then reads neither file */ }
  return 'Codex reads AGENTS.override.md instead, and the top of that file does not hold the current section: '
    + 'copy the section to the top of AGENTS.override.md, or move that file away';
}
const cut = overrideHidesSection() ?? codexCutsSection(join(kit, 'kit'), target);
if (cut) console.log(`kept the kit's section of AGENTS.md (${cut})`);
installAdapters(join(kit, 'kit'), target, { dryRun: true, log(line) {
  const [, file, reason] = line.match(/^skip (.*?) \((.*); left as is\)$/) ?? [];
  if (line.startsWith('merge ') || line.startsWith('blocked ')) missing(line.split(' ')[1]);
  else if (file) {
    // Keep a pre-existing unreadable setting. A newly broken merge is incomplete.
    if (preview.outputs?.[file] || preview[file] !== fileStamp(readFileSync(join(target, file)))) missing(file);
    else console.log(`kept the kit's entries in ${file} (${reason}; your own file was kept)`);
  } else if (line.startsWith('not in force in ')) console.log(`kept the kit's entries in ${line.slice(16)}`);
} });
for (const file of absent) console.log('missing ' + file);
console.log('checked');
NODE
}

# Before 2.1.295 Claude Code ignores the hook's "onFailure": "block" without a word. Prints what
# that leaves open; nothing when the Claude Code on PATH is new enough. The time limit is there
# because the install must not wait on another program.
GUARD_VERSION_UNREAD='the version of Claude Code could not be read; one older than 2.1.295 lets the call through when the guard cannot start or times out, so check it with: claude --version'
guard_fails_open() {
  node --input-type=commonjs - "$GUARD_VERSION_UNREAD" <<'NODE'
const { spawnSync } = require('node:child_process');
const { status, stdout } = spawnSync('claude', ['--version'], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, killSignal: 'SIGKILL',
});
const version = status === 0 ? stdout.match(/^\s*(\d+)\.(\d+)\.(\d+)/) : null;
if (!version) {
  console.log(process.argv[2]);
} else {
  const [major, minor, patch] = version.slice(1).map(Number);
  if ((major - 2 || minor - 1 || patch - 295) < 0) {
    console.log(`Claude Code ${version[0].trim()} is older than 2.1.295 and lets the call through when the guard cannot start or times out; update Claude Code`);
  }
}
NODE
}

# Closing: the file list followed by a short block
# whose last line is the one instruction. Nothing prints after it. The skill
# folders roll up into one line unless --list names every file.
print_file_list() {
  local heading="$1" written skill_names="" count=0
  printf '\n%s (%d):\n' "$heading" "${#written_files[@]}"
  for written in "${written_files[@]}"; do
    case "$written" in
      .agents/skills/*|.claude/skills/*)
        if [ "$FULL_LIST" -eq 0 ]; then
          case $'\n'"$skill_names"$'\n' in
            *$'\n'"${written##*/}"$'\n'*) ;;
            *) count=$((count + 1)); skill_names="$skill_names${skill_names:+$'\n'}${written##*/}" ;;
          esac
          continue
        fi
        ;;
    esac
    printf '  %s\n' "$written"
  done
  if [ -n "$skill_names" ]; then
    printf '  .agents/skills/, .claude/skills/: %d skill folders (--list names each)\n' "${count}"
  fi
}

# A real install finds a section Codex would cut in verify_install; a dry run has to ask about the text
# it would write. With an AGENTS.override.md file, Codex does not read AGENTS.md at all.
dry_run_cut() {
  node --input-type=module - "$KIT_DIR" "$TARGET_DIR" <<'NODE'
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [kit, target] = process.argv.slice(2);
const { codexCutsSection } = await import(pathToFileURL(join(kit, 'scripts/merge-instructions.mjs')));
let overridden = true; // a link to itself: Codex then reads neither file
try {
  overridden = statSync(join(target, 'AGENTS.override.md'), { throwIfNoEntry: false })?.isFile() ?? false;
} catch { /* as above */ }
const cut = overridden ? null : codexCutsSection(join(kit, 'kit'), target);
if (cut) console.log(`Not in force after an install: the kit's section of AGENTS.md (${cut})`);
NODE
}

# Report tools and external links without changing their configuration.
other_tools() {
  node --input-type=commonjs - "$TARGET_DIR" <<'NODE'
const fs = require('node:fs');
const { join, sep } = require('node:path');
const target = process.argv[2];
const read = (name) => {
  try {
    const path = join(target, name);
    return fs.statSync(path).isFile() ? fs.readFileSync(path, 'utf8') : undefined;
  } catch { return undefined; }
};
let manifest = {};
try { manifest = JSON.parse(read('package.json')) ?? {}; } catch { /* none, or not JSON */ }
const names = fs.readdirSync(target);
const has = (pattern) => names.some((name) => pattern.test(name));
// tsconfig.json may hold comments, and "/*" inside a string is not one.
const tsconfig = (read('tsconfig.json') ?? '').replace(/("(?:\\.|[^"\\])*")|\/\/.*|\/\*[\s\S]*?\*\//g, '$1');
const tools = [];
if (manifest.prettier !== undefined || has(/^(\.prettierrc(\..+)?|prettier\.config\.[cm]?[jt]s)$/)) {
  tools.push('Prettier');
}
if (manifest.eslintConfig !== undefined || has(/^(\.eslintrc(\..+)?|eslint\.config\.[cm]?[jt]s)$/)) {
  tools.push('ESLint');
}
if (/"checkJs"\s*:\s*true/.test(tsconfig)) tools.push('TypeScript');
if (tools.length) {
  console.log(`May check the kit's files: ${tools.join(', ')}. Have them skip the files listed in .herdr-nakama/manifest `
    + '(README, "Your other tools"). The installer also writes to AGENTS.md, CLAUDE.md, .claude/settings.json, '
    + '.codex/hooks.json, .agents/skills/ and .claude/skills/. It leaves skills-lock.json alone. These can hold your own text, so skip them only if you want to.');
}

// Following these two links is deliberate, so name where the files are.
const root = fs.realpathSync(target);
for (const folder of ['docs', '.claude']) {
  let real;
  try { real = fs.realpathSync(join(target, folder)); } catch { continue; }
  if (real === root || real.startsWith(root + sep)) continue;
  const shown = real.replace(/\p{C}/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);
  console.log(`${folder} leads out of this repo: files the kit writes there go to ${shown}, which this repo's Git `
    + 'does not track. Keep them under version control there, or replace the link with a folder and run the installer again.');
}
NODE
}
first_run_advice() {
  node --input-type=module - "$KIT_DIR" "$TARGET_DIR" <<'NODE'
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [kit, target] = process.argv.slice(2);
const { validateAdapter } = await import(pathToFileURL(join(kit, 'scripts/adapter.mjs')));
const { resolveKit } = await import(pathToFileURL(join(kit, 'kit/scripts/kit-paths.mjs')));
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
let staffing;
try {
  staffing = readJson(resolveKit({ cwd: target, env: {} }).staffingFile);
} catch {
  // A rerun keeps even an unreadable staffing file. Don't guess its harnesses.
  process.exit(0);
}
const staffed = new Set(Object.values(staffing?.roles ?? {}).flat().map(row => row?.harness).filter(Boolean));
if (staffed.size) {
  console.log('\nOpen each staffed harness once by hand in the main checkout. Finish setup, sign in and trust the folder if you recognize it.');
  const dir = join(kit, 'kit/adapters');
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name, 'adapter.json');
    if (!existsSync(file)) continue;
    const adapter = readJson(file);
    if (!staffed.has(adapter.harness) || validateAdapter(adapter).length) continue;
    for (const line of adapter.firstRun ?? []) console.log(line);
  }
  console.log('Allow only what you recognize, once or for that exact command. You can always say no.');
  console.log('If an agent is waiting for an answer, check its pane.');
}
NODE
}

# The removal instructions need only new names. Keep the real index untouched,
# exclude pre-existing untracked files, and never reuse an earlier install's copy.
make_removal_index() {
  local path line listed=false paths=() candidates=()
  [ -n "$untracked_before" ] || return 1
  for path in "${written_files[@]}"; do
    case "$path" in .agents/skills/*|.claude/skills/*) continue ;; esac
    paths+=("$path")
  done
  while IFS= read -r line; do
    [ -z "$line" ] || paths+=("${line#* * * }")
  done <<< "$skill_leaves"
  [ "${#paths[@]}" -gt 0 ] || return 1
  while IFS= read -r -d '' path; do
    if [ "$path" = / ]; then listed=true; continue; fi
    in_list "$path" "${paths[@]}" || return 1
    case $'\n'"$untracked_before" in
      *$'\n'"$path"$'\n'*) continue ;;
    esac
    candidates+=("$path")
  done < <(
    git --literal-pathspecs -C "$TARGET_DIR" ls-files -z --others --exclude-standard -- "${paths[@]}" &&
      printf '/\0')
  "$listed" && [ "${#candidates[@]}" -gt 0 ] || return 1
  node --input-type=module - "$TARGET_DIR" "$target_git_dir" "$KIT_DIR" \
    "$crew_preview" "$instruction_preview" "$skill_leaves" "$gitignore_present" "$KIT_VERSION" "${manifest_text-}" \
    "${#candidates[@]}" "${candidates[@]}" "${new_copies[@]+"${new_copies[@]}"}" <<'NODE'
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [target, gitDir, kit, crew, instructions, leaves, hadIgnore, version, manifest, count, ...args] = process.argv.slice(2);
const { fileStamp } = await import(pathToFileURL(join(kit, 'kit/scripts/setup-crew.mjs')));
const candidates = args.splice(0, Number(count));
const expected = new Map();
for (const line of args) {
  const at = line.indexOf(' ');
  expected.set(line.slice(at + 1), { hash: line.slice(0, at) });
}
for (const plan of [JSON.parse(crew), JSON.parse(instructions)]) {
  for (const [path, hash] of Object.entries(plan.outputs ?? {})) {
    if (plan[path] == null) expected.set(path, { hash });
  }
}
if (hadIgnore === 'false') expected.set('.gitignore', { hash: fileStamp(Buffer.from('private/\n')) });
expected.set('.herdr-nakama/version', { hash: fileStamp(Buffer.from(version + '\n')) });
expected.set('.herdr-nakama/manifest', { hash: fileStamp(Buffer.from(manifest)) });
for (const line of leaves.split('\n')) {
  if (!line) continue;
  const [, type, hash, path] = line.match(/^leaf (file|link) (\w+) (.+)$/);
  expected.set(path, { type, hash });
}

// Mark verified names with intent-to-add. Git sees only empty placeholders,
// never the contents of a shared file. Publish the finished index exclusively.
const work = fs.mkdtempSync(join(gitDir, 'nakama-removal-'));
try {
  const index = join(work, 'index');
  const original = join(gitDir, 'index');
  if (fs.existsSync(original)) fs.copyFileSync(original, index);
  const added = [];
  for (const path of candidates) {
    if (!expected.has(path)) continue;
    const { hash, type } = expected.get(path);
    const file = join(target, path);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    const link = type === 'link';
    if (link ? !stat?.isSymbolicLink() : !stat?.isFile()) continue;
    const bytes = link ? fs.readlinkSync(file, { encoding: 'buffer' }) : fs.readFileSync(file);
    const actual = type ? createHash('sha256').update(bytes).digest('hex') : fileStamp(bytes, hash.length);
    if (actual !== hash) continue;
    const dest = join(work, path);
    fs.mkdirSync(dirname(dest), { recursive: true });
    if (link) fs.symlinkSync('placeholder', dest);
    else fs.writeFileSync(dest, '', { flag: 'wx' });
    added.push(path);
  }
  if (!added.length) process.exitCode = 1;
  else {
    execFileSync('git', ['--literal-pathspecs', '--git-dir=' + gitDir, '--work-tree=' + work,
      'add', '--intent-to-add', '--force', '--', ...added], {
      cwd: work, env: { ...process.env, GIT_INDEX_FILE: index },
    });
    fs.linkSync(index, join(gitDir, 'herdr-nakama-diff-index'));
  }
} catch {
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
NODE
}

removal_notice=""
if [ "$DRY_RUN" -eq 0 ] && [ "${#written_files[@]}" -gt 0 ]; then
  if [ -n "$version_hash$manifest_hash" ]; then
    removal_notice='This is a rerun. Leave any earlier removal index alone and select files manually for removal.'
  elif make_removal_index; then
    removal_notice='Created a removal index for this first install: herdr-nakama-diff-index.'
  else
    removal_notice='warning: no fresh removal index. Select the files manually if you remove this install.'
  fi
fi

tool_lines="$(other_tools)" || tool_lines='warning: the check for other tools that may act on the kit'"'"'s files did not finish.'

if [ "$DRY_RUN" -eq 0 ]; then
  first_run_lines="$(first_run_advice)"
  claude_settings="$TARGET_DIR/.claude/settings.json"
  if [ -f "$claude_settings" ] && [ -r "$claude_settings" ] &&
     [[ "$(<"$claude_settings")" = *claude-code/command-shape-hook.mjs* ]]; then
    guard_gap="$(guard_fails_open)" || guard_gap="$GUARD_VERSION_UNREAD"
    if [ -n "$guard_gap" ]; then not_in_force+=("the command guard's block when the guard itself fails ($guard_gap)"); fi
  fi
fi

# All slow preparation is over. Check the promised files again, ending with
# the effective private/ rule. These checks describe the instant observed.
if [ "$DRY_RUN" -eq 0 ] && "$write_records"; then
  version_hash="$(printf '%s\n' "$KIT_VERSION" | hash_files --stdin)"
  manifest_hash="$(printf '%s' "$manifest_text" | hash_files --stdin)"
fi
missing_files=()
missing_skills=()
skills_in_the_way=()
if [ "$DRY_RUN" -eq 0 ]; then
  expected=("${copy_checks[@]+"${copy_checks[@]}"}" "${unchanged_copies[@]+"${unchanged_copies[@]}"}")
  for line in "${new_manifest_lines[@]+"${new_manifest_lines[@]}"}"; do
    in_list "${line#* }" "$staffing" "${written_files[@]+"${written_files[@]}"}" || expected+=("there||${line#* }")
  done
  expected+=("${staffing_hash:-there}||$staffing" "$version_hash||.herdr-nakama/version" "$manifest_hash||.herdr-nakama/manifest")
  if [ "$SKIP_SKILLS" = true ]; then
    expected+=("page|skills/navigator-start/SKILL.md|$start_page" "page|skills/navigator/SKILL.md|$later_page")
  fi
  verified="$(verify_install "${expected[@]}")" || verified=""
  if [ "${verified##*$'\n'}" != checked ]; then
    printf '\nError: the check of the finished install did not finish, so it may not be whole. Run the same command again.\n' >&2
    exit 1
  fi
  while IFS= read -r line; do
    case "$line" in
      missing\ *) missing_files+=("${line#missing }") ;;
      kept\ *) not_in_force+=("${line#kept }") ;;
    esac
  done <<< "$verified"
  if "$hooks_path_set"; then
    if [ "$(git -C "$TARGET_DIR" config --local --get core.hooksPath || true)" != "$HOOKS_PATH" ]; then
      missing_files+=("core.hooksPath")
    fi
  elif "$kit_hooks" && [ "$(git -C "$TARGET_DIR" config --get core.hooksPath || true)" != "${current_hooks_path-}" ]; then
    missing_files+=("core.hooksPath")
  fi
  if "$hook_was_active" && [ ! -x "$git_hook" ]; then missing_files+=("scripts/hooks/pre-commit"); fi
  if [ "$SKIP_SKILLS" != true ]; then
    verified="$(skill_files verify "$kit_skills_plan")" || verified=""
    if [ "${verified##*$'\n'}" != checked ]; then
      printf '\nError: the check of the kit skills did not finish, so they may not be whole. Run the same command again.\n' >&2
      exit 1
    fi
    while IFS= read -r line; do
      case "$line" in
        missing\ *) missing_skills+=("${line#missing }") ;;
        blocked\ *) skills_in_the_way+=("${line#blocked }") ;;
      esac
    done <<< "$verified"
    skill_notices "$verified"
  fi

  for path in "${published_skills[@]+"${published_skills[@]}"}"; do
    if [ ! -f "$TARGET_DIR/$path/SKILL.md" ]; then missing_files+=("$path"); fi
  done
  if ! check_gitignore_file; then
    missing_files+=(".gitignore")
    gitignore_advice
  else
    gitignore_verify=0
    gitignore_ignores_private || gitignore_verify=$?
    if [ "$gitignore_verify" -ne 0 ]; then
      missing_files+=(".gitignore")
      if [ "$gitignore_verify" -ne 1 ]; then
        printf 'Error: cannot tell whether Git ignores private/.\n' >&2
      fi
      gitignore_advice
    fi
  fi

  if [ "${#missing_files[@]}" -gt 0 ]; then
    listed=("${written_files[@]+"${written_files[@]}"}")
    written_files=()
    for path in "${listed[@]+"${listed[@]}"}"; do
      in_list "$path" "${missing_files[@]}" || written_files+=("$path")
    done
  fi
fi


if [ "${#written_files[@]}" -gt 0 ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    print_file_list "Would write"
  else
    print_file_list "Files and skill folders written"
  fi
fi

# An install with something missing ends here, before the first-run notes and the success lines.
# The command is not printed: under npx it would be a path into the cache.
if [ "$skills_status" -ne 0 ] || [ "${#missing_files[@]}" -gt 0 ] || [ "${#missing_skills[@]}" -gt 0 ]; then
  comma_list() {
    printf '%s' "$1"
    shift
    if [ "$#" -gt 0 ]; then printf ', %s' "$@"; fi
    printf '\n'
  }
  {
    if [ "${#missing_files[@]}" -gt 0 ]; then
      printf '\nThe install is not finished.\n'
      printf 'Not in place: '
      comma_list "${missing_files[@]}"
    else
      printf '\nThe install is not finished. The kit files are installed.\n'
    fi
    skills_hint=""
    if [ "${#missing_skills[@]}" -gt 0 ]; then
      printf 'These skills are missing: '
      comma_list "${missing_skills[@]}"
      skills_hint=", or add --skip-skills to leave the skills out"
    fi
    for path in "${skills_in_the_way[@]+"${skills_in_the_way[@]}"}"; do
      printf 'In the way: %s holds no SKILL.md. Look at what it holds, then move or rename it.\n' "$path"
    done
    printf 'Run the same command again to finish%s.\n' "$skills_hint"
  } >&2
  [ "$skills_status" -ne 0 ] || skills_status=1
  exit "$skills_status"
fi

if ! "$write_records" && [ "${#written_files[@]}" -eq 0 ]; then
  printf 'Nothing changed.\n'
fi
if [ -n "$removal_notice" ]; then printf '\n%s\n' "$removal_notice"; fi

if [ "$DRY_RUN" -eq 1 ]; then
  cut_line="$(dry_run_cut)" || cut_line='warning: the check for what Codex would cut did not finish.'
  if [ -n "$cut_line" ]; then printf '\n%s\n' "$cut_line"; fi
  if [ -n "$tool_lines" ]; then printf '\n%s\n' "$tool_lines"; fi
  if [ "${#written_files[@]}" -gt 0 ]; then
    printf '\nDry run: nothing was written. Run again without --dry-run to write these files.\n'
  fi
else
  if [ -n "$first_run_lines" ]; then printf '%s\n' "$first_run_lines"; fi
  printf '\n'
  if [ -n "$tool_lines" ]; then printf '%s\n' "$tool_lines"; fi
  if [ "${#not_in_force[@]}" -gt 0 ]; then printf 'Not in force: %s\n' "${not_in_force[@]}"; fi
  printf 'Done. The kit is installed.\n'
  if [ "$page_name" != SKILL.md ]; then
    printf 'For later sessions, read and follow %s\n' "$later_page"
  fi
  if [ -n "$start_line" ]; then printf '  %s\n' "$start_line"; fi
  if [ "$SKIP_SKILLS" = true ]; then
    printf 'Start your harness, then ask it to read and follow %s\n' "$start_page"
  else
    printf 'Start your harness, then ask it to run navigator-start\n'
  fi
fi
