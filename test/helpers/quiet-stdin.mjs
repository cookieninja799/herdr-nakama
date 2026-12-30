// Preloaded by scripts/test.mjs into the test processes. The Codex sandbox
// refuses the stdin pipe that a sync child gets by default, so a sync child
// with no stdio and no input gets none. Only the preloaded process changes:
// the scripts that a test starts keep Node's own default.
//
// One side effect: execFileSync and execSync echo the child's stderr only when
// no stdio is set, so here they do not. A thrown error still carries it.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const quiet = options => options?.stdio || options?.input !== undefined
  ? options
  : { ...options, stdio: ['ignore', 'pipe', 'pipe'] };

const { spawnSync, execFileSync, execSync } = childProcess;

// Node lets the options take the place of the arguments.
const withArgs = run => (file, args, options) =>
  args && typeof args === 'object' && !Array.isArray(args)
    ? run(file, [], quiet(args))
    : run(file, args, quiet(options));

childProcess.spawnSync = withArgs(spawnSync);
childProcess.execFileSync = withArgs(execFileSync);
childProcess.execSync = (command, options) => execSync(command, quiet(options));
syncBuiltinESMExports();
