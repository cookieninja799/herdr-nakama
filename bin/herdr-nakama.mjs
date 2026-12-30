#!/usr/bin/env node
// The npx entry: runs the kit's install.sh against the current folder.
//
//   npx herdr-nakama [folder] [options]
//   npx <path-to-this-checkout> [folder] [options]
//
// --help lists the options.
//
// Every argument goes to install.sh unchanged, and the exit code is install.sh's.
// install.sh stays the single implementation. This file only finds it: through the
// real path of this file, so a symlink or an npx cache folder still lands on the kit.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const kitDir = join(dirname(realpathSync(fileURLToPath(import.meta.url))), '..');
const result = spawnSync('bash', [join(kitDir, 'install.sh'), ...process.argv.slice(2)], {
  stdio: 'inherit',
});

if (result.error) {
  console.error(`Error: could not run install.sh with bash: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
