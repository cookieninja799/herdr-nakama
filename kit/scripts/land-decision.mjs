// Pure decision logic for `land`. No git, no filesystem: the wrapper (land.mjs)
// gathers the state and acts on the answer. Every refusal names the rule and the fix.

import { shellQuote } from './dispatch-core.mjs';

export function parseLandArgs(argv) {
  const out = { branch: null, force: false, unknown: [] };
  for (const arg of argv) {
    if (arg === '-f' || arg.startsWith('--force')) out.force = true;
    else if (arg.startsWith('-')) out.unknown.push(arg);
    else if (out.branch === null) out.branch = arg;
    else out.unknown.push(arg);
  }
  return out;
}

function asList(value) {
  return Array.isArray(value) ? value.map(String) : [];
}

function readPermissions(text) {
  if (String(text ?? '').trim() === '') return { allow: [], ask: [], deny: [] };
  const p = JSON.parse(text)?.permissions ?? {};
  return { allow: asList(p.allow), ask: asList(p.ask), deny: asList(p.deny) };
}

const LISTS = ['allow', 'ask', 'deny'];

// Everything in a settings file but its three lists and `plainKeys`, as text to compare.
function readRest(text, plainKeys) {
  if (String(text ?? '').trim() === '') return '[]';
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const settings = JSON.parse(text);
  const permissions = settings?.permissions ?? {};
  if (!isObject(settings) || !isObject(permissions)) throw new Error('not a settings object');
  if (LISTS.some((k) => permissions[k] !== undefined && !Array.isArray(permissions[k]))) throw new Error('not a list');
  const others = (o, skip) => Object.entries(o).filter(([k]) => !skip.includes(k)).sort(([x], [y]) => (x < y ? -1 : 1));
  return JSON.stringify([...others(settings, ['permissions', ...plainKeys]), ...others(permissions, LISTS).map(([k, v]) => [`permissions.${k}`, v])]);
}

// True when the change makes the agent freer: an allow rule is added, or an ask or
// deny rule is removed. An unreadable file counts as loosening (cannot be proven safe).
// With `plainKeys`, the top-level keys that hold no permission, a change to any key outside
// them and the three lists counts too: a mode, a hook or a sandbox setting can free the agent.
export function loosensPermissions(before, after, plainKeys = null) {
  let b;
  let a;
  try {
    b = readPermissions(before);
    a = readPermissions(after);
    if (plainKeys && readRest(before, plainKeys) !== readRest(after, plainKeys)) return true;
  } catch {
    return true;
  }
  const added = (from, to) => to.some((x) => !from.includes(x));
  return added(b.allow, a.allow) || added(a.ask, b.ask) || added(a.deny, b.deny);
}

// macOS and Windows open a file under any case, and there `ſ` is an `s` too.
const foldCase = (name) => name.toUpperCase().toLowerCase();

// What a checkout of a tree could read at `file`: { texts, links, dead }.
//   texts: two lists, what the exact name reads, and every text that a disk that ignores case may
//          keep there; '' stands for no file
//   links: each link or submodule on the way, as path and blob id; dead: those of them that lead to
//          nothing git can show, where a file outside the tree can stand
//   entries: [{ mode, id, path }] of the whole tree; read: the text of the blob at a path
export function settingsIn(entries, file, read) {
  const links = new Set();
  const dead = new Set();
  const textsUnder = (nameOf) => {
    const visit = (wanted, depth) => entries.flatMap(({ mode, id, path }) => {
      const [want, at] = [nameOf(wanted), nameOf(path)];
      if (want !== at && !want.startsWith(`${at}/`)) return [];
      const rest = wanted.split('/').slice(path.split('/').length);
      if (mode !== '120000' && mode !== '160000') return rest.length === 0 ? [read(path)] : [];
      const next = mode === '120000' ? linkTarget(path, read(path)) : null;
      const texts = next === null || depth === 0 ? [] : visit([...next, ...rest].join('/'), depth - 1);
      links.add(`${path} ${id}`);
      if (texts.length === 0) dead.add(`${path} ${id}`);
      return texts;
    });
    const texts = visit(file, 8);
    return texts.length > 0 ? texts : [''];
  };
  return { texts: [textsUnder((name) => name), textsUnder(foldCase)], links: [...links], dead: [...dead] };
}

// The parts of the path in the tree that a link names, or null when it leaves the tree, or steps
// back up from a folder that may itself be a link.
function linkTarget(path, target) {
  const parts = target.split('/').filter((p) => p !== '' && p !== '.');
  const down = parts.slice(parts.findLastIndex((p) => p === '..') + 1);
  const ups = parts.length - down.length;
  const folder = path.split('/').slice(0, -1);
  if (target.startsWith('/') || ups > folder.length || parts.slice(0, ups).some((p) => p !== '..')) return null;
  return [...folder.slice(0, folder.length - ups), ...down];
}

// True when a change of a tree can make the agent freer through one settings file: it brings a link
// to nothing git can show, or any text a checkout may read now is looser than any it may have read
// before. What the tree held before and still holds is not judged. before, after: see settingsIn.
export function loosensSettings(before, after, plainKeys) {
  if (after.dead.some((link) => !before.links.includes(link))) return true;
  return after.texts.some((now, i) => {
    const was = before.texts[i];
    const same = now.length === was.length && now.every((text, n) => text === was[n]);
    return !same && now.some((a) => was.some((b) => loosensPermissions(b, a, plainKeys)));
  });
}

// The declarations of `before` that no declaration of `after` guards as strictly: the file is not
// named any more, or more of its keys count as plain. The next branch would be judged by `after`.
//   before, after: [{ file, plainKeys }], where plainKeys is null for a file compared by its lists only
export function loosenedDeclarations(before, after) {
  const asStrict = (was, is) => is.file === was.file
    && (was.plainKeys === null || (is.plainKeys !== null && is.plainKeys.every((k) => was.plainKeys.includes(k))));
  return before.filter((was) => !after.some((is) => asStrict(was, is)));
}

// One word of a printed command. Quoted only when it must be, so the line still matches a guard's allow rule.
export const quoteWord = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : shellQuote(word));

// The commands of a Fix line, ready to paste. A command that needs `folder` or `ticket` is printed only
// when it is there now; without it the line says what is missing.
//   paste: { dispatch    the path of dispatch.mjs
//            land        the path of land.mjs
//            landAt      the command that lands this branch from mainAt, or null
//            folder      the branch's worktree on disk, never the main checkout, or null
//            ticket      the path of the ticket file in that worktree or the main checkout, or null
//            logTicket   the ticket's path in the repo: --log-result logs a file it does not find as typed }
const PASTE = { dispatch: 'scripts/dispatch.mjs', land: 'scripts/land.mjs', landAt: null, folder: null, ticket: null, logTicket: null };
export const ownWorktree = (branch) => `give ${branch} a worktree of its own, apart from the main checkout (git worktree add)`;
const nodeLine = (script, ...words) => ['node', script, ...words].map(quoteWord).join(' ');

function refusal(rule, why, fix) {
  return { rule, why, fix };
}

// The steps that take back what a stopped move left, and only that, then bring main level.
//   move: { rm, restore, unclear: lists of paths; lock: git's index lock or null; root;
//           target: the commit it was moving to; follow: the command that brings main level }
export function stoppedMoveFix({ rm, restore, unclear, lock, root, follow }) {
  const names = (files) => files.map(shellQuote).join(' ');
  // A pathspec for a folder covers what is in it, and git refuses to be told both.
  const paths = restore.filter((file) => !restore.some((other) => file.startsWith(`${other}/`)));
  // Git reads these characters as a pattern, which could match a file that is not listed.
  const literal = paths.some((file) => /^:|[*?[\\]/.test(file)) ? ' --literal-pathspecs' : '';
  // `--source=HEAD` is git's default here, but git 2.25 does not find a staged deletion without it.
  return [
    `first correct what stopped it, if git reported an error. Then, in ${root}:`,
    ...(lock ? [`  ${lock} is there. If a git is still running in this repository, wait for it and land again. If none is, that file is left from a git that was killed: delete it.`] : []),
    ...(unclear.length ? [`  Look at ${names(unclear)}: neither the old nor the new content, so land was stopped while it wrote there, or someone edited it since. Save what someone needs, then put it back as it is on the last commit (a new file: delete it).`] : []),
    `  Ask the captain to run${rm.length + restore.length ? ' (these files hold only what land put there)' : ''}:`,
    ...(rm.length ? [`    rm -- ${names(rm)}`] : []),
    ...(paths.length ? [`    git${literal} restore --source=HEAD --staged --worktree -- ${names(paths)}`] : []),
    `    ${follow}`,
    '  Do not commit these files. When this is done',
  ].join('\n');
}

// state:
//   branch, mainBranch, currentBranch
//   mainAt             the worktree that has main checked out when it is not this one, or null
//   force              a force flag was passed
//   dirty              tracked changes in the working tree
//   stoppedMove        null, or what a move of the shared checkout that stopped partway left
//                      (see stoppedMoveFix); refused even when only new files are left
//   behindSubmodules   [{ path, commit }] the submodules left on another commit than the one
//                      main names, when nothing else is changed
//   branchExists       the ticket branch exists locally
//   commitsAhead       commits the branch has beyond origin main
//   landedBefore       '' or the commit an earlier land pushed for this head, now on origin main;
//                      only the checkout is left to move, so no commit and no review is asked for
//   mainAheadOfOrigin  local main has commits origin/main lacks
//   originOnly         [{ sha, patchOnLocal }] commits on origin/<branch> the local branch lacks
//   permissionFiles    [{ path, before, after, plainKeys }] each guarded settings file, as settingsIn
//                      reads it on main and on the rebased branch (plainKeys: see loosensPermissions)
//   looserDeclarations the files whose declaration in an adapter the branch drops or loosens
//   configChange       null, or what the branch does to .nakama.conf: { lines, ticket, asked }, the changed
//                      lines, the ticket's path or null when main has no such file, and whether that
//                      file on main lists .nakama.conf under Owns
//   mergeLoss          null, or what the rebase would drop from the branch's merge commits:
//                      { merges: [{ sha, why, said }], fix }, where why is 'differs' | 'parents' |
//                      'old-git' | 'git-failed', and said is git's error for 'git-failed'
//   mainReverts        the commits of main, each as text, that revert another and that the branch lacks
//   contentLoss        null, or where the rebased result is not what a merge of main and the branch
//                      holds: { rebase, merge, fix }, what each of the two does to those files on main
//   nothingMoves       the rebase ended on main itself, so there is nothing to push
//   uncompared         null, or what has no merge to compare with: { files } that conflict in the merge
//   check              'not-run' | 'pass' | 'fail'; checkCommand
//   checkChanged       null, or what a check that passed changed: { files, headMoved }, where
//                      files are tracked or committed paths and headMoved says HEAD is another commit
//   review             what the call log holds for the ticket (see decideReview)
//   paste              what the commands in a Fix line need to work when pasted (see PASTE)
// Returns { ok, refusals }, plus `warnings` (strings) only when there are some.
export function decideLand(state) {
  const r = [];
  const warnings = [];
  const { branch, mainBranch } = state;
  const paste = { ...PASTE, ...state.paste };
  const mainWord = quoteWord(mainBranch);

  if (state.force) {
    r.push(refusal('never-force', 'land never force pushes, and a force flag was passed', 'drop the flag; land only fast-forwards main.'));
  }
  if (!branch) {
    r.push(refusal('branch-required', 'no ticket branch was named', `run \`${nodeLine(paste.land)} <branch>\` with the name of the ticket branch.`));
    return { ok: false, refusals: r };
  }
  if (branch === mainBranch) {
    r.push(refusal('not-main', `${branch} is the main branch`, 'name the ticket branch to land, not main.'));
    return { ok: false, refusals: r };
  }
  if (!state.branchExists) {
    r.push(refusal('branch-missing', `branch ${branch} does not exist locally`, `create or check out ${branch} first (git branch --list).`));
    return { ok: false, refusals: r };
  }
  if (state.currentBranch !== mainBranch) {
    if (String(state.currentBranch ?? '').startsWith('land/')) {
      r.push(refusal('on-main', `another land is running (${state.currentBranch})`, 'wait for it to finish, then land again.'));
    } else if (state.mainAt) {
      const where = state.mainAt.includes('\n') ? JSON.stringify(state.mainAt) : state.mainAt;
      r.push(refusal('on-main', `this worktree is on ${state.currentBranch}; ${mainBranch} is checked out in ${where}, and land runs there`, paste.landAt ? `land ${branch} from that folder:\n    cd ${shellQuote(state.mainAt)}\n    ${paste.landAt}` : `land ${branch} from that folder.`));
    } else {
      r.push(refusal('on-main', `the checkout is on ${state.currentBranch}, not ${mainBranch}`, `run \`git switch --no-overwrite-ignore ${mainWord}\`, then land again.`));
    }
  }
  if (state.stoppedMove) {
    r.push(refusal('clean-tree', `a land that was stopped left this checkout partly moved to ${state.stoppedMove.target.slice(0, 7)}`, `${stoppedMoveFix(state.stoppedMove)}, land again.`));
  } else if (state.dirty && state.behindSubmodules?.length) {
    // Not `git submodule update`: it replaces a file the submodule ignores without a word.
    const paths = state.behindSubmodules.map((m) => m.path).join(', ');
    const step = state.behindSubmodules.map(({ path, commit }) => `git -C ${shellQuote(path)} fetch && git -C ${shellQuote(path)} switch --no-overwrite-ignore --detach ${commit}`).join(' && ');
    r.push(refusal('clean-tree', `the submodule(s) ${paths} are not on the commit ${mainBranch} names`, `if someone works in there, ask them first. Else do not commit this, which would take the submodule back: run \`${step}\`, then land again.`));
  } else if (state.dirty) {
    const where = state.dirtyPlans ? ' only in the plans folder' : '';
    r.push(refusal('clean-tree', `the working tree has uncommitted changes${where}`, 'commit them or set them aside, then land again.'));
  }
  if (state.mainAheadOfOrigin && state.aheadPlans) {
    r.push(refusal('main-matches-origin', `local ${mainBranch} is ahead of origin/${mainBranch} with changes only in the plans folder`, `check that these are the intended commits, then ask the captain to run \`git push origin ${mainWord}\` before landing again.`));
  } else if (state.mainAheadOfOrigin) {
    r.push(refusal('main-matches-origin', `local ${mainBranch} has commits origin/${mainBranch} lacks`, `inspect them with \`git log ${quoteWord(`origin/${mainBranch}..${mainBranch}`)}\`; land only from a main that matches origin.`));
  }
  const originOnly = state.originOnly ?? [];
  const reconcile = 'If recovering from a rebase conflict and origin still matches the original instructions, finish those steps. If origin changed, the lease failed or this was unexpected, stop and inspect both histories with the navigator.';
  if (originOnly.length && originOnly.every((c) => c.patchOnLocal)) {
    r.push(refusal('rebased-branch', `${branch} was rebased locally: origin/${branch} holds the same changes under other commit ids`, reconcile));
  } else if (originOnly.length > 0) {
    const level = paste.folder ? `run \`git -C ${shellQuote(paste.folder)} pull --ff-only origin ${shellQuote(branch)}\`` : ownWorktree(branch);
    const fix = state.behindOrigin
      ? `${level}, then land again.`
      : reconcile;
    r.push(refusal('diverged-branch', `origin/${branch} has ${originOnly.length} commit(s) ${branch} lacks`, fix));
  }
  // After a stopped move the refusal stays: its text points at the steps for that move.
  if (state.commitsAhead === 0 && (!state.landedBefore || state.stoppedMove)) {
    r.push(refusal('nothing-to-land', `${branch} has no commits beyond ${mainBranch}`, state.stoppedMove ? 'the stopped land may have landed it already; if so, only the steps above are left.' : 'commit the work first; the branch may already be landed.'));
  }
  for (const f of state.permissionFiles ?? []) {
    if (loosensSettings(f.before, f.after, f.plainKeys)) {
      r.push(refusal('permission-change', `${f.path} loosens a permission (or cannot be read: no JSON, a submodule, or a link to nothing in the tree)`, 'land never loosens a permission: open a pull request for the captain to merge.'));
    }
  }
  for (const file of state.looserDeclarations ?? []) {
    r.push(refusal('permission-change', `an adapter on ${mainBranch} declares ${file} as a settings file, and ${branch} drops or loosens that declaration, so the next branch could loosen the file`, 'land never loosens a permission: open a pull request for the captain to merge.'));
  }
  if (state.configChange) {
    const { lines, ticket, asked } = state.configChange;
    // Escaped, so that no character in the file can hide a line from the person who reads it.
    const shown = lines.map((l) => `    ${l.replace(/[\p{Cc}\p{Cf}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`)}`).join('\n');
    if (asked) {
      warnings.push(`${branch} changes .nakama.conf, as ticket ${ticket} asks:\n${shown}`);
    } else {
      const lacks = ticket ? `ticket ${ticket} on origin/${mainBranch} does not list that file under Owns` : `origin/${mainBranch} has no ticket file for it that asks for that`;
      r.push(refusal('config-change', `${branch} changes .nakama.conf, and ${lacks}:\n${shown}`, `put .nakama.conf on ${branch} back as origin/${mainBranch} has it, commit, get the new head reviewed and land again. If the change is wanted, ask the captain to add \`.nakama.conf\` to the ticket's \`**Owns (edit only these):**\` line on ${mainBranch} and push it, then land again.`));
    }
  }
  if (state.mergeLoss) {
    const { merges, fix } = state.mergeLoss;
    const unchecked = 'cannot be checked for changes the rebase would drop';
    const because = {
      differs: (names) => `the rebase would drop changes held in ${names}`,
      parents: (names) => `${names} ${unchecked}: more than two parents`,
      'old-git': (names) => `${names} ${unchecked}: this git has no \`merge-tree --write-tree\` (it needs git 2.38 or newer)`,
      'git-failed': (names, said) => `${names} ${unchecked}, because git could not make the merge again. git said: ${said}`,
    };
    // Merges that share a reason share a sentence.
    const groups = new Map();
    for (const { sha, why, said = '' } of merges) {
      const key = `${why} ${said}`;
      if (!groups.has(key)) groups.set(key, { why, said, shas: [] });
      groups.get(key).shas.push(sha.slice(0, 7));
    }
    const text = [...groups.values()].map(({ why, said, shas }) => because[why](`merge commit(s) ${shas.join(', ')} of ${branch}`, said)).join('; ');
    r.push(refusal('merge-keeps-changes', text, fix));
  }
  if (state.mainReverts?.length > 0) {
    warnings.push(`${mainBranch} reverted work since ${branch} last took it in: ${state.mainReverts.join('; ')}. land cannot tell whose work that was. If ${branch} counts on it, this landing can leave it out or bring it back without a refusal: compare ${mainBranch} with ${branch} after it.`);
  }
  if (state.contentLoss) {
    const { rebase, merge, fix } = state.contentLoss;
    r.push(refusal('keeps-both-sides', `a rebase and a merge of ${mainBranch} and ${branch} give different content, so one of them loses work of ${branch} or an edit of ${mainBranch}, and land cannot tell which. On ${mainBranch}, (1) the rebase ${rebase}; (2) the merge ${merge}`, fix));
  }
  if (state.nothingMoves && !state.contentLoss) {
    r.push(refusal('nothing-to-land', `the rebase of ${branch} leaves no commit to push: every change of ${branch} is already in the history of ${mainBranch}`, `unless ${mainBranch} took one of them back, nothing is left to do; commit new work on ${branch} before you land it again.`));
  }
  if (state.uncompared) {
    const { files } = state.uncompared;
    warnings.push(`a merge of ${mainBranch} and ${branch} conflicts in ${files.join(', ')}, although the rebase did not, so land could not check that nothing is lost there. Read those files on ${mainBranch} after the landing.`);
  }
  if (state.check === 'fail') {
    r.push(refusal('check-passes', `the check command \`${state.checkCommand}\` failed on the rebased branch`, `fix what it reports on ${branch}, then land again.`));
  }
  if (state.checkChanged) {
    const { files, headMoved } = state.checkChanged;
    const did = [headMoved && 'made a commit or moved HEAD', files.length > 0 && `changed ${files.join(', ')}`].filter(Boolean).join(' and ');
    r.push(refusal('check-passes', `the check command \`${state.checkCommand}\` passed, but it ${did}, so it did not pass on what would land`, `run the check on ${branch}, commit what it changes and get a review, then land again; or set check_command to the form of the check that does not write.`));
  }
  const rev = state.landedBefore ? {} : decideReview(state.review, branch, paste);
  if (rev.refusal) r.push(rev.refusal);
  if (rev.warning) warnings.push(rev.warning);
  return warnings.length > 0 ? { ok: r.length === 0, refusals: r, warnings } : { ok: r.length === 0, refusals: r };
}

// A review result recorded against the branch: the call log is the only source. A claim in
// a brief, handoff, pane or commit message is not a result and never reaches this function.
//   review: {
//     ticket                 the ticket key the log is searched under
//     branchHead             the branch's head sha
//     reviewers              staffed swordsman rows in file order, for optional advice
//     builders               [{ model, provider }] of every closed `DONE` shipwright line (fix rounds included)
//     readable               [{ verdict, head, sha, model, provider, codeChangedSince }] in log order;
//                            sha: the commit git finds for head, '' when this repo has none
//                            codeChangedSince: false for a FAIL when the files match apart from plan
//                            files, or for a PASS on an ancestor with only plan-file commits since.
//                            Otherwise true for an ancestor, null for a commit outside the branch.
//     unreadable             how many review lines had no readable verdict, head or model
//     unreadableVerdicts     [{ result, after }] of the lines that say PASS or FAIL in a shape land cannot
//                            read; after: how many entries of readable stand before it in the log
//     failedWork             { brought, tickets: [{ ticket, reviews }] } the commits this landing brings
//                            and other tickets with a FAIL on one, or { lost } (see carriedReviews); a
//                            warning only
//   }
// There is no override: nothing in `state` can switch this rule off.
// Pairing advice is actionable only when a staffed row covers the build,
// including fix rounds. Prefer an independent provider, then another model.
export function checkReviewer({ builders = [], reviewers = [], model, provider, ticket }) {
  if (builders.length === 0) {
    return { verdict: 'ok', note: `ticket ${ticket}: no builder is recorded yet, so the review cannot be checked against the build's model.` };
  }
  const built = (m) => builders.some((b) => b.model === m);
  const shared = (p) => p && builders.some((b) => b.provider === p);
  const same = built(model);
  if (!same && !shared(provider)) return { verdict: 'ok' };

  const candidates = reviewers.filter((r) => r?.model && r.provider && r.model !== model && !built(r.model)
    && Array.isArray(r.reviews) && builders.every((b) => !b.provider || r.reviews.includes(b.provider)));
  const better = candidates.find((r) => !shared(r.provider)) ?? (same ? candidates[0] : undefined);
  if (!better) return { verdict: 'ok' };
  const risk = same ? 'uses the same model as the build' : `shares the builder's provider ${provider}`;
  return { verdict: 'warn', warning: `ticket ${ticket}: reviewer ${model} ${risk} and may miss the same mistakes. Consider --row ${reviewers.indexOf(better) + 1} (${better.model}).` };
}

// The stacked warning: another ticket's failed commits can ride in on this branch. Never a refusal:
// this branch may be the repair.
const numberOf = (ticket) => Number(/^(\d+)/.exec(String(ticket).split('/').pop())?.[1]);

// The reviews of `ticket` the warning is judged on, in log order, or null when none of its own FAILs
// (`ownFail`) is on a commit in `brought`. `logged` is the ticket a review's own line holds.
// `ticketFiles` gives the ticket paths known. When two share the number, a PASS counts only when its
// line and `ticket` are both that path. The others are left out before the delta chain is checked, so
// none of them can be what a delta rests on.
export function carriedReviews(ticket, reviews, brought, ticketFiles) {
  const own = (x) => x.verdict === 'FAIL' && x.logged === ticket && brought.some((c) => c.startsWith(x.head));
  if (!reviews.some(own)) return null;
  const shared = new Set(ticketFiles().filter((file) => numberOf(file) === numberOf(ticket))).size > 1;
  const same = (x) => !shared || (ticket.includes('/') && x.logged.includes('/'));
  return reviews.filter((x) => own(x) || same(x)).map((x) => ({ ...x, ownFail: own(x) }));
}

// A ticket is named when no PASS after its newest own FAIL is on a commit the landing brings. `sha` is
// the commit git resolves the head to, '' when it cannot: such a PASS clears nothing.
function failedCarried(work, branch) {
  if (!work) return [];
  if (work.lost) return [`land could not check whether ${branch} brings another ticket's failed commits (${work.lost}). Check that by hand.`];
  return work.tickets.flatMap(({ ticket, reviews }) => {
    const at = reviews.findLastIndex((x) => x.ownFail);
    if (reviews.slice(at + 1).some((x) => x.verdict === 'PASS' && work.brought.includes(x.sha) && x.delta?.ok !== false)) return [];
    return [`ticket ${ticket} has a FAIL on ${String(reviews[at].head).slice(0, 7)}, which this landing brings, and no later PASS on a commit it brings. Check that ${branch} repairs that work.`];
  });
}

export function decideReview(review, branch, paste = PASTE) {
  const rule = 'review-required';
  // Without --cwd, dispatch run from the main checkout would review main against itself.
  const toReview = (what) => (paste.folder && paste.ticket
    ? `run \`${nodeLine(paste.dispatch, 'swordsman', paste.ticket)} --cwd ${shellQuote(paste.folder)}\` ${what}, then land again.`
    : `${paste.folder ? '' : `${ownWorktree(branch)}, `}see that the ticket file of ${branch} is in its worktree or in the main checkout (run land from the shared checkout root with --ticket <root-relative path>), then land again: land then prints the command ${what}.`);
  const logResult = (role) => nodeLine(paste.dispatch, '--log-result', paste.logTicket ?? review.ticket, role);
  if (!review) {
    return { refusal: refusal(rule, `${branch} has no recorded review`, toReview(`to review ${branch}`)) };
  }
  const { ticket, branchHead = '' } = review;
  const head = String(branchHead).slice(0, 7);
  const readable = review.readable ?? [];
  const next = toReview(`to review the head ${head}${paste.folder && paste.ticket ? `; the reviewer closes that call with \`${logResult('swordsman')} "PASS ${head}"\`` : ''}`);
  // A PASS that says `since` counts only when land's check of the earlier head passed
  // (`delta.ok`). A FAIL always counts, so a bad `since` never hides a failure.
  const badDelta = (x) => x.since && x.verdict === 'PASS' && x.delta?.ok !== true;
  const fresh = readable.filter((x) => x.codeChangedSince === false && !badDelta(x));
  const fail = (why, fix = next) => ({ refusal: refusal(rule, why, fix) });

  if (fresh.length === 0) {
    const skipped = [...readable].reverse().find((x) => x.codeChangedSince === false && badDelta(x));
    if (skipped) {
      const h = String(skipped.head).slice(0, 7);
      const since = String(skipped.since).slice(0, 7);
      if (skipped.delta?.reason === 'not-ancestor') {
        return fail(`ticket ${ticket}: ${since} is not in the history of ${h} (the branch was rebased)`, toReview(`for a full review of ${head} (no \`since\`)`));
      }
      const why = skipped.delta?.reason === 'same' ? `${since} is the head itself, so the range is empty`
        : skipped.delta?.reason === 'chain' ? `the review of ${since} is itself a delta that does not end at a full review`
          : `there is no recorded review of ${since}`;
      return fail(`ticket ${ticket}: the review of ${h} covers only ${since}..${h}; ${why}`, toReview(`for a full review of ${head} (no \`since\`)`));
    }
    if (readable.length > 0) {
      const last = readable[readable.length - 1];
      const how = last.codeChangedSince === null ? 'is not in the history of the branch' : 'has had changes outside the plan files since';
      return fail(`ticket ${ticket}: the newest review is of ${String(last.head).slice(0, 7)}, which ${how}; the review of an older head needs a new review of ${head}`);
    }
    if (review.unreadable > 0) {
      return fail(`ticket ${ticket} has no recorded review of ${branch}: ${review.unreadable} result(s) have no readable model or head, or no swordsman start that dispatch wrote (a hand-made line has no start behind it); the done line must start \`PASS <sha>\` or \`FAIL <sha>\``);
    }
    return fail(`ticket ${ticket} has no recorded review of ${branch}`);
  }
  // A PASS never overrides a FAIL that still applies to this head.
  const failedHere = fresh.findLast((x) => x.verdict === 'FAIL');
  if (failedHere) {
    const which = failedHere === fresh.at(-1) ? 'newest review' : 'review';
    const covered = fresh.some((x) => x.verdict === 'PASS') ? ', and a PASS of the same code does not replace it' : '';
    return fail(`ticket ${ticket}: the ${which} of ${String(failedHere.head).slice(0, 7)} (${failedHere.model}) is FAIL${covered}`,
      `fix what the review found on ${branch} and commit it. A plan-only fix does not clear a FAIL, even with a fresh PASS. You need a change outside the plan files and a PASS on the new head. Include that change in the commit, then ${toReview('to review the new head')}`);
  }
  const newest = fresh[fresh.length - 1];
  const newestAt = readable.indexOf(newest);
  // A FAIL of an earlier commit counts too when it is recorded after that PASS, and so does one of a
  // commit this repo does not have, since land cannot place it.
  const failed = readable.slice(newestAt + 1).findLast((x) => x.verdict === 'FAIL' && (x.codeChangedSince || x.sha === ''));
  if (failed) {
    return fail(`ticket ${ticket}: the newest review of ${String(failed.head).slice(0, 7)} (${failed.model}) is FAIL${failed.sha === '' ? ', and this repo does not have that commit' : ''}`, `fix what the review found on ${branch}, then ${next}`);
  }
  const garbled = (review.unreadableVerdicts ?? []).findLast((x) => x.after > newestAt);
  if (garbled) {
    return fail(`ticket ${ticket}: a review line newer than the PASS of ${String(newest.head).slice(0, 7)} says PASS or FAIL in a shape land cannot read: ${JSON.stringify(garbled.result.slice(0, 200))}`);
  }
  const builders = review.builders ?? [];
  if (builders.length === 0) {
    return fail(`ticket ${ticket}: the builder's model is not recorded, so the reviewer cannot be compared with the builder`, `log the build with its model: \`${logResult('shipwright')} "<done line>" --model <model>\`, with the build's done line and the builder's model filled in, then land again.`);
  }
  const check = checkReviewer({ builders, reviewers: review.reviewers, model: newest.model, provider: newest.provider, ticket });
  const advice = [];
  const needsSupervision = (x) => x.rung === 'trial' || x.rung === 'supervised';
  if (fresh.every(needsSupervision)) {
    advice.push(`ticket ${ticket}: reviewer ${newest.model} is on rung ${newest.rung} and may need supervision. Consider a second review at standard or higher.`);
  }
  if (check.warning) advice.push(check.warning);
  advice.push(...failedCarried(review.failedWork, branch));
  return advice.length ? { warning: advice.join(' ') } : {};
}

export function formatWarnings(warnings = []) {
  return warnings.map((w) => `land warning: ${w}`).join('\n');
}

export function formatRefusals(refusals) {
  return refusals.map((x) => `land refused by ${x.rule}: ${x.why}\n  Fix: ${x.fix}`).join('\n');
}
