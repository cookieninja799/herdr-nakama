// Shared temp-folder helper. Every fixture gets one parent folder in the
// system temp dir; its root and every sibling (fake herdr script, call log,
// fake bin folders) live inside that parent. The parent is removed, recursive
// and forced, from an `after` hook registered for that fixture's own test (it
// runs when the test fails too), and from an exit handler as a backstop.
import { after } from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';

const parents = new Set();
let exitHooked = false;

function remove(p) {
  rmSync(p, { recursive: true, force: true });
  parents.delete(p);
}

// One `after` per fixture: a hook registered inside a test belongs to that test,
// so a single shared registration would cover only the first test that made a
// fixture and leave every later one, a failing one included, until exit.
function track(parent) {
  parents.add(parent);
  after(() => remove(parent));
  if (!exitHooked) {
    exitHooked = true;
    process.on('exit', () => { for (const p of [...parents]) remove(p); });
  }
}

// Make a fixture folder. Returns the root, a real path whose parent folder is
// owned by this fixture: `join(root, '..', name)` stays inside it.
export function makeTempRoot(prefix) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  track(parent);
  const root = join(parent, basename(parent));
  mkdirSync(root);
  return root;
}

// Make a plain temp folder with no sibling room (a fixture that writes only
// inside itself). Removed the same way.
export function makeTempDir(prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  track(dir);
  return dir;
}
