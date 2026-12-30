import { spawn, spawnSync } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, fstatSync, ftruncateSync, mkdtempSync, openSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The longest a suite may hold the lock. node --test's own --test-timeout does
// not stop a hung test file on Node 26.
const LIMIT = 30 * 60_000;

// Perl exposes the kernel's flock on Linux and macOS, including machines
// without a flock command. The lock follows the open file description shared
// by the helper, this wrapper and the test runner. Never unlink the file:
// waiters must all lock the same inode. The PID is only for display.
const acquire = String.raw`
  use Fcntl qw(:flock);
  open(LOCKFILE, "+<&=0") or die "open: $!";
  unless (flock(LOCKFILE, LOCK_EX | LOCK_NB)) {
    die "lock: $!" unless $!{EWOULDBLOCK};
    sysread(LOCKFILE, my $owner, 16);
    ($owner) = $owner =~ /^(\d+)/;
    $owner //= "unknown";
    warn "npm test: waiting for PID $owner\n";
    flock(LOCKFILE, LOCK_EX) or die "wait: $!";
  }
  sysseek(LOCKFILE, 0, 0) or die "seek: $!";
  syswrite(LOCKFILE, sprintf("%-16d", getppid())) or die "write: $!";
`;

function lock(path) {
  // Share the inode across accounts too. Open existing files without
  // O_CREAT for sticky directories on Linux with protected_regular.
  const { O_RDWR, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } = constants;
  const flags = O_RDWR | O_NOFOLLOW | O_NONBLOCK;
  let fd;
  const mask = process.umask(0);
  try {
    fd = openSync(path, flags | O_CREAT | O_EXCL, 0o666);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    fd = openSync(path, flags);
  } finally {
    process.umask(mask);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o666) {
      throw Error('unsafe lock file');
    }
    const result = spawnSync('perl', ['-e', acquire], { stdio: [fd, 'inherit', 'inherit'] });
    if (result.status !== 0) throw result.error ?? Error('lock helper failed');
    return fd;
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}

function canRun(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function xcrunGit() {
  const result = spawnSync('xcrun', ['-f', 'git'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}

// Apple's /usr/bin/git looks up and starts the real git on every call, which
// about doubles a short command. A git that someone put ahead of it stays.
export function suitePath(path, { platform = process.platform, canRun: runs = canRun, xcrun = xcrunGit } = {}) {
  if (platform !== 'darwin') return path;
  if (path.split(delimiter).map(dir => join(dir, 'git')).find(runs) !== '/usr/bin/git') return path;
  const git = xcrun();
  return git ? `${dirname(git)}${delimiter}${path}` : path;
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (err) {
    if (err.code !== 'ESRCH') console.error(`npm test: cannot signal the suite: ${err.message}`);
  }
}

// The suite has its own process group, so that the limit can end all of it. A
// signal for this runner then no longer reaches the tests by itself: pass it
// on, and end the same way once they have.
async function runGroup(command, args, options) {
  const child = spawn(command, args, { ...options, detached: true });
  // SIGKILL cannot be passed on. A guard in yet another group sees this
  // runner's end of the pipe close and kills the suite.
  const guard = child.pid && spawn('perl', ['-e', 'kill "KILL", -$ARGV[0] unless sysread(STDIN, my $done, 1)', child.pid], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  guard?.on('error', err => console.error(`npm test: no guard for the suite: ${err.message}`));
  guard?.stdin.on('error', () => {});

  let received;
  const forward = signal => {
    received = signal;
    signalGroup(child.pid, signal);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
  for (const signal of signals) process.on(signal, forward);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    console.error(`npm test: hit the limit of ${LIMIT / 60_000} minutes, killing the suite`);
    signalGroup(child.pid, 'SIGKILL');
  }, LIMIT);

  try {
    const status = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', resolve);
    });
    if (received) {
      for (const signal of signals) process.removeListener(signal, forward);
      process.kill(process.pid, received);
    }
    return timedOut ? 1 : status ?? 1;
  } finally {
    clearTimeout(timer);
    for (const signal of signals) process.removeListener(signal, forward);
    guard?.stdin.end('.');
  }
}

// NODE_OPTIONS splits on spaces outside double quotes. Backslashes escape
// the next character only inside quotes. Keep the original spelling for Node.
function* nodeOptions(options) {
  let start = 0;
  let quoted = false;
  let value = '';
  for (let i = 0; i <= options.length; i++) {
    const char = options[i];
    if (i === options.length || (char === ' ' && !quoted)) {
      if (i > start) yield { raw: options.slice(start, i), value };
      start = i + 1;
      value = '';
    } else if (char === '"') {
      quoted = !quoted;
    } else if (quoted && char === '\\') {
      value += options[++i];
    } else {
      value += char;
    }
  }
}

// These selectors take either --flag=value or --flag value. --test-only
// is boolean, so the next option always stands on its own.
const selectors = new Set([
  '--test-name-pattern', '--test-skip-pattern', '--test-shard', '--test-rerun-failures',
  '--test-reporter', '--test-reporter-destination',
]);

function ignoreTestFilters(env) {
  if (!env.NODE_OPTIONS) return;
  const options = nodeOptions(env.NODE_OPTIONS);
  const kept = [];
  let ignored = false;
  for (const { raw, value } of options) {
    const flag = value.startsWith('--') ? value.split('=', 1)[0].replaceAll('_', '-') : '';
    if (selectors.has(flag)) {
      if (!value.includes('=')) options.next();
    } else if (flag !== '--test-only') {
      kept.push(raw);
      continue;
    }
    ignored = true;
  }
  if (ignored) {
    env.NODE_OPTIONS = kept.join(' ');
    console.error('npm test: ignored test filters in NODE_OPTIONS');
  }
}

const dotReporter = 'data:text/javascript,' + encodeURIComponent(`
  import { writeFileSync } from 'node:fs';
  import { resolve } from 'node:path';
  import { dot, spec } from 'node:test/reporters';
  export default async function* (source) {
    const fd = Number(process.env.NAKAMA_REPORT_FD);
    const specStream = Number.isInteger(fd) && fd >= 3 ? new spec() : null;
    // Use the already validated descriptor. A failed log must not fail a test
    // or leave the caller with a path advertised as a complete report.
    const specDone = specStream && (async () => {
      let failed = false;
      for await (const chunk of specStream) {
        if (failed) continue;
        try {
          writeFileSync(fd, chunk);
        } catch (err) {
          failed = true;
          process.stderr.write('npm test: report write failed: ' + err.message + '\\n');
        }
      }
      if (!failed) process.stderr.write('npm test: full report in ' + process.env.NAKAMA_REPORT_PATH + '\\n');
    })();
    const stderr = new Map();
    const diagnostics = new Map();
    const failedDiagnostics = [];
    const crashed = new Set();
    const locations = [];
    async function* tap() {
      try {
        for await (const event of source) {
          if (specStream) specStream.write(event);
          const file = event.data?.file ? resolve(event.data.file) : '';
          if (event.type === 'test:stderr' && file) {
            stderr.set(file, (stderr.get(file) ?? '') + event.data.message);
          } else if (event.type === 'test:diagnostic') {
            diagnostics.set(file, (diagnostics.get(file) ?? '') + event.data.message + '\\n');
          } else if (event.type === 'test:fail') {
            const { nesting, details, line, column, name } = event.data;
            if (nesting === 0 && details?.error?.cause === 'test failed' && file) crashed.add(file);
            if (file && line && column) locations.push({ file, line, column, name });
          } else if (event.type === 'test:summary') {
            // A late exception can fail a file without a separate test:fail
            // event if another test already failed. The root has no file.
            if (!event.data.success && diagnostics.has(file)) failedDiagnostics.push(diagnostics.get(file));
            diagnostics.delete(file);
            if (event.data.success) stderr.delete(file);
          }
          yield event;
        }
      } finally {
        if (specStream) specStream.end();
      }
    }
    yield* dot(tap());
    for (const data of locations) {
      yield '\\ntest at ' + data.file + ':' + data.line + ':' + data.column + ' (' + data.name + ')\\n';
    }
    for (const file of crashed) {
      const msg = stderr.get(file);
      if (msg) yield '\\n' + msg;
    }
    for (const msg of failedDiagnostics) yield '\\n' + msg;
    if (specDone) await specDone;
  }
`);

const trySlot = String.raw`
  use Fcntl qw(:flock);
  open(SLOT, "+<&=0") or exit 1;
  flock(SLOT, LOCK_EX | LOCK_NB) or exit 2;
  truncate(SLOT, 0) or exit 1;
  sysseek(SLOT, 0, 0) or exit 1;
`;

function openRegularReport(file, mode, { lockSlot = false } = {}) {
  const { O_RDWR, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = constants;
  const flags = O_RDWR | O_NOFOLLOW | O_NONBLOCK;
  let fd;
  const mask = process.umask(0);
  try {
    fd = openSync(file, flags | O_CREAT, mode);
  } catch (err) {
    return { fd: null, err };
  } finally {
    process.umask(mask);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid() || (stat.mode & 0o777) !== mode) {
      closeSync(fd);
      return { fd: null, err: Error('unsafe report file') };
    }
    if (lockSlot) {
      const result = spawnSync('perl', ['-e', trySlot], { stdio: [fd, 'ignore', 'ignore'] });
      if (result.status === 2) {
        closeSync(fd);
        return { fd: null, busy: true };
      }
      if (result.status !== 0) {
        closeSync(fd);
        return { fd: null, err: result.error ?? Error('report lock failed') };
      }
    } else {
      ftruncateSync(fd, 0);
    }
    return { fd };
  } catch (err) {
    if (fd !== undefined) closeSync(fd);
    return { fd: null, err };
  }
}

const MAX_UNLOCKED_SLOTS = 8;

function openReport(lockPath, locked) {
  const base = lockPath.replace(/\.lock$/, '');
  if (locked) {
    const file = `${base}.log`;
    const { fd, err } = openRegularReport(file, 0o600);
    if (fd === null) return { file: null, fd: null, err };
    return { file, fd };
  }
  let lastErr;
  for (let i = 0; i < MAX_UNLOCKED_SLOTS; i++) {
    const file = `${base}.unlocked-${i}.log`;
    const { fd, busy, err } = openRegularReport(file, 0o600, { lockSlot: true });
    if (fd !== null) return { file, fd };
    if (!busy) lastErr = err;
  }
  return { file: null, fd: null, err: lastErr ?? Error('all unlocked report slots busy') };
}

export async function runSuite(path) {
  // Not the terminal as stdin: reading it from another group stops the reader.
  const stdio = ['ignore', 'inherit', 'inherit'];
  let lockFd = null;
  try {
    lockFd = lock(path);
    stdio.push(lockFd);
  } catch (err) {
    console.error(`npm test: running without a lock: ${err.message}`);
  }
  const report = openReport(path, lockFd !== null);
  if (report.fd !== null) {
    if (stdio.length === 3) stdio.push('ignore');
    stdio.push(report.fd);
  } else {
    console.error(`npm test: could not write report: ${report.err.message}`);
  }
  // The suite gets a temp folder of its own, so whatever is left in it is a leak. The prefix stays at two
  // characters: a test's socket path below it then takes 103 bytes on macOS, where the limit is 104.
  // Absolute, because the suite starts in the repo and not in the caller's folder.
  let temp;
  try {
    temp = mkdtempSync(resolve(tmpdir(), 'n-'));
    const env = { ...process.env, TMPDIR: temp, FORCE_COLOR: '0' };
    if (report.fd !== null) {
      env.NAKAMA_REPORT_FD = '4';
      env.NAKAMA_REPORT_PATH = report.file;
    } else {
      delete env.NAKAMA_REPORT_FD;
      delete env.NAKAMA_REPORT_PATH;
    }
    ignoreTestFilters(env);
    if (env.PATH) env.PATH = suitePath(env.PATH);
    // For the test files only: an argument reaches them and no script they
    // start, which NODE_OPTIONS would. A repo without the helper runs bare.
    const quiet = new URL('../test/helpers/quiet-stdin.mjs', import.meta.url);
    const preload = existsSync(quiet) ? ['--import', quiet.href] : [];
    const status = await runGroup(process.execPath, [
      ...preload,
      '--test',
      '--test-reporter=' + dotReporter, '--test-reporter-destination=stdout',
      'test/**/*.test.mjs',
    ], {
      cwd: new URL('../', import.meta.url),
      env,
      stdio,
    });
    const left = readdirSync(temp).filter((name) => name !== 'node-compile-cache');
    if (left.length > 0) {
      console.error(`npm test: the suite left ${left.length} ${left.length === 1 ? 'entry' : 'entries'} in the temp folder:\n${left.map((name) => `  ${name}\n`).join('')}`);
    }
    return status || (left.length > 0 ? 1 : 0);
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    if (report.fd !== null) closeSync(report.fd);
    if (lockFd !== null) closeSync(lockFd);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await runSuite('/tmp/herdr-nakama-tests.lock');
}
