// Command-shape check for one shell command: pure, no I/O, linear time.
// Rule: one command per call, written in a shape an allow rule can match.
// Returns { ok: true } or { ok: false, reasons: [...], parts: [...] }.
//
// Refused: chains (&&, ||, ;, &), pipes (except one trailing pager), command
// substitution, heredocs, multi-line commands, subshells, pushd/popd,
// `git commit` with a message file (-F / --file), a second shell (eval,
// sh|bash|zsh -c or fed a script on stdin, coproc), and a few flag shapes the deny list cannot match
// (git commit -n/--no-verify/--amend, git add -f, git reset --hard, a forced git push, rm -rf),
// a Git command that can switch the commit hook off (core.hooksPath set or unset, an inline alias),
// a `>|` redirect, `command`, `builtin` or `exec` with an option (except `command -v`),
// `env`, `git --config-env` or `git --attr-source` with a value that could hide the command,
// `time`, `nohup`, `nice` or `xargs` with an option, and a runner in OPTION_RUNNERS (`timeout`, `sudo` and others)
// with an option not listed there. What stands behind one of these words is checked, and so is what `find -exec` runs.
// Words after `--` are read as options too, except shortened long ones, so a path named `-f` is refused: write it `./-f`.
// Command names are compared without regard to case: on a disk that ignores case, `GIT` runs git.
//
// The scanner fails closed: a quote still open at the end of the input is
// refused, because it is a syntax error or a sign the scanner lost track.
// Bash splits words only on space, tab and newline; so does this scanner.
// Continued lines (a backslash, then a line break) are joined first, and the joined command is judged.

const PAGERS = new Set(['less', 'more', 'head', 'tail']);

// Drop each backslash and the line break after it, as bash does: outside quotes and in double quotes,
// never in '...', $'...' or a comment. A comment ends at its line break, so joining there would hide the next line.
// Where a comment starts must match scan(). For `pid`, see scan().
function joinLines(command, pid) {
  if (!command.includes('\\\n')) return command;
  const out = [];
  let quote = null; // "'", '"' or "$'"
  let dollar = false; // the last character kept is a bare $, so a ' opens $'...'
  let wordStart = true;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '\\' && quote !== "'") {
      const next = command[++i] ?? '';
      if (next === '\n' && quote !== "$'") continue; // dropped: what stood before it still counts
      out.push(c, next);
      dollar = wordStart = false;
      continue;
    }
    out.push(c);
    if (quote !== null) {
      if (c === (quote === '"' ? '"' : "'")) quote = null;
      continue;
    }
    if (c === "'") quote = dollar ? "$'" : "'";
    else if (c === '"') quote = '"';
    else if (c === '#' && wordStart) {
      while (i + 1 < command.length && command[i + 1] !== '\n') out.push(command[++i]);
    }
    dollar = c === '$' && !(pid && dollar);
    wordStart = ' \t\n;|'.includes(c); // not &: it can be part of a redirect, and is refused elsewhere
  }
  return out.join('');
}

// Split a command into top-level segments at operators, tracking quotes.
// With `pid`, `$$` is the process id, as in bash, so a quote after it is an ordinary one and not $'...'.
export function scan(input, pid = false) {
  const command = joinLines(input, pid);
  const reasons = new Set();
  const segments = [];
  const ops = [];
  let cur = '';
  let quote = null; // "'", '"' or "$'" (ANSI-C: backslash escapes)
  let redirectAt = -2; // index of the last unescaped, unquoted < or >; -2 is next to no character
  let wordStart = true; // next char begins a word, so '#' starts a comment
  const push = (op) => {
    segments.push(cur.trim());
    ops.push(op);
    cur = '';
    wordStart = true;
  };
  const n = command.length;
  for (let i = 0; i < n; i++) {
    const c = command[i];
    const next = command[i + 1];
    if (quote === "'") {
      cur += c;
      if (c === "'") quote = null;
      continue;
    }
    if (c === '\\') {
      cur += c + (next ?? '');
      i++;
      wordStart = false;
      continue;
    }
    if (quote === '"') {
      cur += c;
      if (c === '"') quote = null;
      else if (c === '`' || (c === '$' && next === '(')) reasons.add('command substitution');
      continue;
    }
    if (quote === "$'") {
      cur += c;
      if (c === "'") quote = null;
      continue;
    }
    const atWord = wordStart;
    wordStart = false;
    if (pid && c === '$' && next === '$') {
      cur += '$$';
      i++;
    } else if (c === '$' && next === "'") {
      quote = "$'";
      cur += "$'";
      i++;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === '`' || (c === '$' && next === '(')) {
      reasons.add('command substitution');
      cur += c;
    } else if (c === '#' && atWord) {
      while (i < n && command[i] !== '\n') i++;
      i--; // leave the newline for the next pass
    } else if (c === '\n') {
      push('\n');
    } else if (c === ' ' || c === '\t') {
      cur += c;
      wordStart = true;
    } else if (c === '<' && next === '<' && command[i + 2] === '<') {
      cur += '<<<'; // here-string: allowed
      i += 2;
    } else if (c === '<' && next === '<') {
      reasons.add('heredoc');
      cur += c;
    } else if (c === '&' && next === '&') {
      push('&&');
      i++;
    } else if (c === '|' && next === '|') {
      push('||');
      i++;
    } else if (c === '|' && redirectAt === i - 1) {
      reasons.add('redirect with >| (use >)'); // part of the redirect, so no second command starts here
      cur += c;
    } else if (c === '|') {
      if (next === '&') i++;
      push('|');
    } else if (c === ';') {
      push(';');
    } else if (c === '&') {
      if (redirectAt === i - 1) redirectAt = i; // 2>&1; a | right after it is zsh's >&|
      else if (next !== '>') { // not &>
        push('&');
        continue;
      }
      cur += c;
    } else if (c === '(' || c === ')') {
      reasons.add('subshell');
      cur += c;
    } else {
      if (c === '<' || c === '>') redirectAt = i;
      cur += c;
    }
  }
  if (quote !== null) reasons.add('unclosed quote');
  segments.push(cur.trim());
  return { segments, ops, reasons };
}

// Words split on unquoted space and tab, like bash. A quoted string stays inside one
// word, and quotes and backslashes are dropped, so `"git"` and `g\it` match `git`
// and `"Add -n option"` is one word that does not start with a dash.
// With dropRedirects, a redirect and its target are left out, also when attached (`--force>/dev/null`).
// For `pid`, see scan().
function words(s, pid, dropRedirects = false) {
  const out = [];
  let cur = '';
  let inWord = false;
  let quoted = false; // part of the word was quoted, so `"2">x` is the word 2, not a descriptor
  let target = false; // the next word is a redirect's target
  let quote = null; // "'", '"' or "$'"
  const end = () => {
    if (inWord && !target) out.push(cur);
    if (inWord) target = false;
    cur = '';
    inWord = quoted = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
    } else if (quote !== null) {
      if (c === '\\') cur += s[++i] ?? '';
      else if (c === (quote === '"' ? '"' : "'")) quote = null;
      else cur += c;
    } else if (c === '\\') {
      inWord = quoted = true;
      cur += s[++i] ?? '';
    } else if (c === "'" || c === '"') {
      inWord = quoted = true;
      quote = c;
    } else if (pid && c === '$' && s[i + 1] === '$') {
      inWord = true;
      cur += '$$';
      i++;
    } else if (c === '$' && s[i + 1] === "'") {
      inWord = quoted = true;
      quote = "$'";
      i++;
    } else if (c === ' ' || c === '\t') {
      end();
    } else if (dropRedirects && REDIRECT_CHARS.has(c)) {
      if (!quoted && /^(\d+|\{\w+\})$/.test(cur)) { // 2>x, {fd}>x
        cur = '';
        inWord = false;
      } else end();
      while (REDIRECT_CHARS.has(s[i + 1])) i++;
      target = true;
    } else {
      inWord = true;
      cur += c;
    }
  }
  end();
  return out;
}
const REDIRECT_CHARS = new Set(['<', '>', '&']); // scan() leaves an unquoted & only inside a redirect

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const GIT_ARG_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;

const commandName = (t) => t.slice(t.lastIndexOf('/') + 1).toLowerCase();

// Words that run the command behind them: tools that take options, and shell words that take none.
const RUNNERS = new Set(['time', 'nohup', 'nice', 'xargs']);
const SHELL_PREFIXES = new Set(['noglob', 'nocorrect', '!', '{']);

// Runners whose options are read, because everyday calls need them. `value` options take a value, attached
// or as the next word. List an option only when every version reads it the same way; any other is refused.
// Left out of sudo: -h (help, or a host), -s and -i (a shell, which also reads stdin), -e (edits files); of doas: -s.
// `duration`: the first plain word is not the command. `assigns`: NAME=value words can stand between the options.
const TIMEOUT = {
  duration: true,
  flags: new Set(['f', 'p', 'v', '--foreground', '--preserve-status', '--verbose', '--help', '--version']),
  value: new Set(['k', 's', '--kill-after', '--signal']),
};
const OPTION_RUNNERS = {
  timeout: TIMEOUT,
  gtimeout: TIMEOUT, // its name in Homebrew's coreutils
  sudo: {
    assigns: true,
    flags: new Set([...'ABbEHKklNnPSVv', '--askpass', '--bell', '--background', '--preserve-env', '--set-home',
      '--remove-timestamp', '--reset-timestamp', '--list', '--no-update', '--non-interactive', '--preserve-groups',
      '--stdin', '--version', '--validate', '--help']),
    value: new Set([...'CDgpRTUu', '--close-from', '--chdir', '--group', '--prompt', '--chroot',
      '--command-timeout', '--other-user', '--user']),
  },
  doas: { flags: new Set('Ln'), value: new Set('aCu') },
  setsid: { flags: new Set([...'cfwhV', '--ctty', '--fork', '--wait', '--help', '--version']), value: new Set() },
  stdbuf: { flags: new Set(['--help', '--version']), value: new Set([...'ioe', '--input', '--output', '--error']) },
  caffeinate: { flags: new Set('dimsu'), value: new Set('tw') },
  // macOS arch: its options are whole words behind one dash.
  arch: {
    flags: new Set(['-arm64', '-arm64e', '-x86_64', '-x86_64h', '-i386', '-32', '-64', '-c']),
    value: new Set(['-arch', '-d', '-e']),
  },
};

// How many words the option word `t` takes: 1, 2 with its value in the next word, or 0 when it is not listed.
function optionWidth(t, { flags, value }) {
  if (value.has(t)) return 2;
  if (flags.has(t)) return 1;
  if (t.startsWith('--')) {
    const eq = t.indexOf('=');
    const name = eq === -1 ? t : t.slice(0, eq);
    return value.has(name) || flags.has(name) ? 1 : 0;
  }
  for (let j = 1; j < t.length; j++) {
    if (value.has(t[j])) return j === t.length - 1 ? 2 : 1;
    if (!flags.has(t[j])) return 0;
  }
  return 1;
}

// Return the index of the command behind the OPTION_RUNNERS word at w[i].
function skipOptionRunner(w, i, name, reasons) {
  const runner = OPTION_RUNNERS[name];
  for (i++; w[i] !== undefined; ) {
    if (w[i] === '--') {
      i++;
      break;
    }
    if (w[i].startsWith('-') && w[i] !== '-') {
      const width = optionWidth(w[i], runner);
      if (width === 0) reasons.add(`${name} with an option this check does not read (leave the option out)`);
      i += width || 1;
    } else if (runner.assigns && /^[^/=][^=]*=/.test(w[i])) i++; // NAME=value; more options can follow
    else break;
  }
  return runner.duration ? i + 1 : i;
}

// Drop leading NAME=value words, the wrappers command/builtin/exec/env and the words above, and take the command's name.
// Any wrapper with an option that is not in OPTION_RUNNERS is refused, not read: which ones take the next word as a value differs
// per system, and a wrong guess hides the command. `command -v` or `-V` only looks a name up.
function stripPrefix(w, reasons) {
  let i = 0;
  for (;;) {
    if (w[i] === undefined) break;
    const t = ASSIGN.test(w[i]) ? w[i] : commandName(w[i]);
    if (ASSIGN.test(t) || t === 'command' || t === 'builtin' || t === 'exec') {
      i++;
      if (!ASSIGN.test(t) && w[i]?.startsWith('-') && !/^-[vV]$/.test(w[i])) {
        reasons.add('command, builtin or exec with an option (leave the option out)');
      }
    } else if (SHELL_PREFIXES.has(t)) {
      i++;
    } else if (RUNNERS.has(t)) {
      i++;
      if (w[i]?.startsWith('-')) reasons.add('time, nohup, nice or xargs with an option (leave the option out)');
    } else if (Object.hasOwn(OPTION_RUNNERS, t)) {
      i = skipOptionRunner(w, i, t, reasons);
    } else if (t === 'env') {
      i++;
      for (; w[i] !== undefined && (w[i].startsWith('-') || ASSIGN.test(w[i])); i++) {
        if (w[i].startsWith('-')) reasons.add('env with an option (use NAME=value in front, or no env)');
      }
    } else break;
  }
  const rest = w.slice(i);
  if (rest.length) rest[0] = commandName(rest[0]);
  return rest;
}

// For `git [global options] <sub> args`, return its three parts; otherwise null.
function readGit(w) {
  if (w[0] !== 'git') return null;
  let i = 1;
  while (w[i] !== undefined && w[i].startsWith('-')) i += GIT_ARG_OPTS.has(w[i]) ? 2 : 1;
  return { opts: w.slice(1, i), sub: w[i], rest: w.slice(i + 1) };
}

// True when `git config <args>` can set or unset core.hooksPath. Only a clear read passes: a --get
// option or the `get` subcommand, or the key as the last word. Git stops reading options at the key,
// so only the words before it count (`git config core.hooksPath --get` writes the value `--get`).
// Removing the section `core`, or renaming a section from or to it, changes the key too. Read as the first word only.
function changesHooksPath(args) {
  if (/^(--re[mn]|re(move|name)-section$)/.test(args[0]) && any(args, /^core$/i)) return true;
  const key = args.findIndex((t) => t.toLowerCase() === HOOKS_KEY);
  if (key === -1) return false;
  const before = args.slice(0, key);
  if (any(before, /^(--(uns|add|rep|com)|(un)?set$)/)) return true;
  return !(any(before, /^--get/) || before[0] === 'get' || key === args.length - 1);
}
const HOOKS_KEY = 'core.hookspath';
// Up to two plain redirects at the end of a segment. Matched on the raw text, so a quoted value stays.
const END_REDIRECTS = /(?:\s\d?>\s?(?:\/dev\/null|&\d)){1,2}$/;

const any = (args, re) => args.some((t) => re.test(t));
// True when a word is the long option `full`, or, before `--`, a shortened form no shorter than `least`.
const hasLong = (args, full, least) =>
  args.includes(full) || args.slice(0, args.indexOf('--') >>> 0).some((t) => t.startsWith(least) && full.startsWith(t));

// git commit options whose next word is their value, not a flag: `-m x`, `-am x`, `--author a`.
// In `-mformat`, `-uno` and `-Skey` the value is attached, so the next word is a flag again.
const VALUE_OPT = /^(-[^mCctFuS-]*[mCctF]|--(message|reuse-message|reedit-message|author|date|template|file|cleanup|fixup|squash|trailer))$/;
// The looser reading the check began with. It is kept beside the exact one, so nothing it refused passes now.
const LOOSE_VALUE_OPT = /^(-[a-zA-Z]*[mCctF]|--(message|reuse-message|reedit-message|author|date|template|file|cleanup|fixup|squash|trailer|gpg-sign))$/;
// Drop the value word after each such option, so a message such as `-n` is not read as a flag.
function flagWords(args, valueOpt) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    out.push(args[i]);
    if (valueOpt.test(args[i])) i++;
  }
  return out;
}

// The commands a `find` runs: the words after each -exec, -execdir, -ok or -okdir, up to `;` or `{} +`.
function findCommands(w) {
  const out = [];
  for (let i = 1; i < w.length; i++) {
    if (!/^-(exec|ok)(dir)?$/.test(w[i])) continue;
    const start = ++i;
    while (i < w.length && w[i] !== ';' && !(w[i] === '+' && w[i - 1] === '{}')) i++;
    out.push(w.slice(start, i));
  }
  return out;
}

// Add to `reasons` what one reading of a segment's words is refused for.
// configWords: the same words without the redirects at the end, for `git config`.
// inFind: the words are a command that a `find` runs.
function checkWords(allWords, configWords, reasons, inFind = false) {
  const w = stripPrefix(allWords, reasons);
  // One level is read: find cannot run a -exec inside a -exec.
  if (w[0] === 'find' && !inFind) for (const c of findCommands(w)) checkWords(c, c, reasons, true);
  if (w[0] === 'pushd' || w[0] === 'popd') reasons.add('pushd/popd');
  if (w[0] === 'eval' || w[0] === 'coproc' ||
      (SHELLS.has(w[0]) && any(w.slice(1), /^(-[a-zA-Z]*[cs]|<)/))) {
    reasons.add('second shell (eval, sh -c, coproc)');
  }
  if (w[0] === 'rm') {
    const a = w.slice(1);
    if ((any(a, /^-[a-zA-Z]*[rR]/) || hasLong(a, '--recursive', '--r')) &&
        (any(a, /^-[a-zA-Z]*f/) || hasLong(a, '--force', '--f'))) {
      reasons.add('rm -rf');
    }
  }
  const g = readGit(w);
  if (!g) return;
  const { opts, sub, rest } = g;
  if (any(opts, /^core\.hookspath(=|$)/i)) reasons.add('core.hooksPath changed (it can switch the commit hook off)');
  if (any(opts, /^alias\./i)) reasons.add('inline git alias (git -c alias.<name>)');
  if (any(opts, /^--(config-env|attr-source)/)) {
    reasons.add('git --config-env or --attr-source (it can hide core.hooksPath, an alias or the command)');
  }
  const args = [...flagWords(rest, VALUE_OPT), ...flagWords(rest, LOOSE_VALUE_OPT)];
  if (sub === 'commit') {
    if (any(args, /^(-[^mCct-]*F|--fil(e)?(=.*)?$)/)) reasons.add('git commit with a message file (use -m)');
    if (any(args, /^(-[^mCctFu-]*n|--no-v)/)) reasons.add('git commit --no-verify');
    if (any(args, /^--am/)) reasons.add('git commit --amend');
  } else if (sub === 'add') {
    if (any(args, /^(-[a-zA-Z]*f|--forc.*)$/) || hasLong(args, '--force', '--f')) reasons.add('git add --force');
  } else if (sub === 'reset') {
    if (hasLong(args, '--hard', '--h')) reasons.add('git reset --hard');
  } else if (sub === 'push') {
    // --force-with-lease=<ref>:<commit> passes: `land` prints it for the operator.
    if (any(rest, /^(-[^o-]*f|--force$|\+)/)) reasons.add('forced push (--force, -f or a + refspec)');
  } else if (sub === 'config') {
    if (changesHooksPath(readGit(stripPrefix(configWords, reasons))?.rest ?? rest)) {
      reasons.add('core.hooksPath changed (it can switch the commit hook off)');
    }
  }
}

export function checkCommand(command) {
  if (typeof command !== 'string' || command.trim() === '') return { ok: true };
  // A quote after `$$` is read both ways, and the command is refused when either reading is.
  const result = checkReading(command, false);
  return result.ok && /\$(\\\n)*\$/.test(command) ? checkReading(command, true) : result;
}

// Judge one reading of the command. For `pid`, see scan().
function checkReading(command, pid) {
  const { segments, ops, reasons } = scan(command, pid);
  const parts = segments.filter(Boolean);

  if (ops.some((o) => o !== '|' && o !== '\n') || (ops.includes('\n') && parts.length > 1)) {
    reasons.add('chained commands');
  }
  const pipes = ops.filter((o) => o === '|').length;
  if (pipes > 0) {
    const last = words(segments[segments.length - 1], pid)[0];
    const trailingPager = pipes === 1 && ops[ops.length - 1] === '|' && PAGERS.has(last);
    if (!trailingPager) reasons.add('pipe (only one trailing pager is allowed)');
  }

  // Read twice, with the redirects left in and left out, and refused when either reading is.
  for (const seg of parts) {
    const plain = words(seg, pid, true);
    checkWords(words(seg, pid), words(seg.replace(END_REDIRECTS, ''), pid), reasons);
    checkWords(plain, plain, reasons);
  }

  if (reasons.size === 0) return { ok: true };
  return { ok: false, reasons: [...reasons], parts };
}

const refusalAdvice = new Map([
  ['heredoc', 'Use the editor to write the text to a file, then pass the file to the command.'],
  ['rm -rf', 'Inspect the target and ask the operator to confirm and perform recursive deletion.'],
  ['git reset --hard', 'Use git status and git diff to inspect changes. Ask the operator to confirm and discard them if needed.'],
  ['forced push (--force, -f or a + refspec)', 'Use a regular push. Ask the operator to handle any necessary history rewrite.'],
  ['core.hooksPath changed (it can switch the commit hook off)', 'Keep the configured commit hook and ask the operator about any needed configuration change.'],
  ['inline git alias (git -c alias.<name>)', 'Run the underlying Git command directly.'],
  ['git --config-env or --attr-source (it can hide core.hooksPath, an alias or the command)', 'Run the Git command without those overrides.'],
  ['git commit with a message file (use -m)', 'Use git commit -m with the commit message.'],
  ['git commit --no-verify', 'Commit with verification enabled and fix any check that fails.'],
  ['git commit --amend', 'Make a new commit for the correction.'],
  ['git add --force', 'Stage tracked or unignored files and ask the operator about any needed ignore-rule change.'],
  ['command substitution', 'Run the inner command separately and pass its result as a quoted argument.'],
  ['redirect with >| (use >)', 'Use a plain > redirect. If the destination already exists, inspect it before choosing where to write.'],
  ['subshell', 'Drop the parentheses.'],
  ['unclosed quote', 'Close the quote before retrying.'],
  ['pushd/popd', 'Set the working directory for the call or pass the target path to the command.'],
  ['second shell (eval, sh -c, coproc)', 'Call the intended program directly.'],
  ['command, builtin or exec with an option (leave the option out)', 'Leave out the wrapper option.'],
  ['time, nohup, nice or xargs with an option (leave the option out)', 'Leave out the wrapper option.'],
  ['env with an option (use NAME=value in front, or no env)', 'Use NAME=value before the command or omit env.'],
  ...Object.keys(OPTION_RUNNERS).map((name) => [
    `${name} with an option this check does not read (leave the option out)`,
    'Leave out the option the guard cannot read.',
  ]),
  ['pipe (only one trailing pager is allowed)', 'Run each allowed stage on its own and pass the result to the next.'],
  ['chained commands', 'Run each allowed command in its own call, with no separators.'],
]);

export function refusalMessage({ reasons }) {
  const lines = [`Refused: ${reasons.join(', ')}.`];
  for (const [rule, advice] of refusalAdvice) {
    if (!reasons.includes(rule)) continue;
    if (rule === 'heredoc' && reasons.includes('git commit with a message file (use -m)')) {
      lines.push('Remove the heredoc.');
    } else {
      lines.push(advice);
    }
  }
  return lines.join('\n');
}
