// Staffing loader: JSON text (or an object) in, a list of problems out.
// Pure: no filesystem I/O here; check-staffing.mjs handles that.
//
// Shape: { roles: { <role>: [ { harness, model, provider, rung, when, note?, warn?, lane?,
//                               maxConcurrent?, backend?, effort?, reviews?, acceptLosses?, preferred? } ] },
//          calls: { <role>: [ <role it may call> ] } }
// "provider" is the model's maker, not the app running it.
// "reviews" on a swordsman row lists the shipwright providers it may review.
// "note" and "warn" are text the captain writes; the kit hard-codes no provider preference.
// "lane" is a plain name unique in the file; "maxConcurrent" is a whole number 1 or more
// (default: the machine's maxPerModel in the overlay, else 1); "backend" is the model backend
// a harness like pi needs. "effort" is how hard the model thinks, one of the harness's own level
// names (its adapter lists them). "preferred": true marks the row a harness-only pick takes when
// several rows of the role are on that harness; one for each role and harness. The machine overlay (see mergeMachineOverlay) maps a lane to a
// Herdr saved-machine label in a local file that is never tracked; no committed file holds a label.

export const ROLES = [
  'navigator', 'helmsman', 'shipwright', 'sniper', 'swordsman',
  'musician', 'doctor', 'cook', 'archaeologist',
];
export const RUNGS = ['trial', 'supervised', 'standard', 'trusted'];
export const LOCAL_PROVIDER = 'local';
/** What each role the installer asks about does, in one line. */
export const ROLE_JOBS = Object.freeze({
  shipwright: 'builds each ticket on its own branch, test-first',
  swordsman: "reviews the builder's work before it lands",
});
const REQUIRED = ['harness', 'model', 'provider', 'when'];

/** The fixed role-to-tool-set table: what a role's nakama may touch, whatever a brief says.
 *  "coordinate" runs dispatch and git and is still the harness's guarded start line.
 *  Doctor and cook get build (2026-12-15): the doctor writes repro scripts
 *  but never the fix; the cook sets up supplies. Any other name has no tool set. */
export const TOOL_SETS = Object.freeze({
  archaeologist: 'read-only',
  swordsman: 'review',
  shipwright: 'build',
  sniper: 'build',
  musician: 'build',
  navigator: 'coordinate',
  helmsman: 'coordinate',
  doctor: 'build',
  cook: 'build',
});

/** The tool set for a role, or null for every role the table does not name. Pure.
 *  When a staffing row explicitly opts in with `headless: true`, selects the `<set>-headless` name. */
export function toolSetFor(role, row) {
  if (!Object.hasOwn(TOOL_SETS, role)) return null;
  const base = TOOL_SETS[role];
  return row?.headless === true ? `${base}-headless` : base;
}

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseStaffing(text, options) {
  let staffing;
  try {
    staffing = JSON.parse(text);
  } catch (err) {
    return { staffing: null, errors: [`staffing file is not valid JSON: ${err.message}`], warnings: [] };
  }
  const { errors, warnings } = checkStaffing(staffing, options);
  return { staffing, errors, warnings };
}

/** Errors only, for callers that predate warnings. */
export function validateStaffing(staffing) {
  return checkStaffing(staffing).errors;
}

/** { errors, warnings }. A warning is accepted input worth a second look. */
export function checkStaffing(staffing, { pairingAdvice = true } = {}) {
  const errors = [];
  const warnings = [];
  const roles = staffing?.roles;
  if (!roles || typeof roles !== 'object' || Array.isArray(roles)) {
    return { errors: ['staffing file needs a "roles" object'], warnings };
  }

  for (const role of ROLES) {
    if (!Array.isArray(roles[role]) || roles[role].length === 0) {
      errors.push(`role ${role} has no rows`);
    }
  }
  for (const role of Object.keys(roles)) {
    if (!ROLES.includes(role)) errors.push(`unknown role ${role} (known: ${ROLES.join(', ')})`);
  }

  for (const role of ROLES) {
    const rows = Array.isArray(roles[role]) ? roles[role] : [];
    const preferredAt = new Map(); // harness -> the first row of this role that claims it
    rows.forEach((r, i) => {
      const at = `${role}[${i}]`;
      if (r?.preferred !== undefined && typeof r.preferred !== 'boolean') {
        errors.push(`${at} needs preferred to be true or false; drop it to leave it out`);
      }
      if (r?.preferred === true && isText(r.harness)) {
        const first = preferredAt.get(r.harness);
        if (first === undefined) preferredAt.set(r.harness, at);
        else errors.push(`${first} and ${at} are both preferred for harness ${r.harness}; keep "preferred": true on one of them`);
      }
      for (const f of REQUIRED) {
        if (!isText(r?.[f])) errors.push(`${at} needs ${f}`);
      }
      if (!RUNGS.includes(r?.rung)) {
        errors.push(`${at} has rung ${r?.rung === undefined ? '(none)' : `"${r.rung}"`}; use one of ${RUNGS.join(', ')}`);
      }
      for (const f of ['note', 'warn', 'backend']) {
        if (r?.[f] !== undefined && !isText(r[f])) {
          errors.push(`${at} needs ${f} to be text (the captain writes it; drop it to leave it out)`);
        }
      }
      if (r?.effort !== undefined && !(typeof r.effort === 'string' && /^[a-z][a-z0-9-]*$/.test(r.effort))) {
        errors.push(`${at} needs effort to be one level name such as "high"; drop it to leave it out`);
      }
      const accepted = r?.acceptLosses;
      if (accepted !== undefined && (!Array.isArray(accepted) || !accepted.length
        || accepted.some(v => !isText(v) || v !== v.trim() || v === '*' || /[\r\n]/.test(v))
        || new Set(accepted).size !== accepted.length)) {
        errors.push(`${at} needs acceptLosses to list distinct, exact rule names`);
      }
      if (r?.lane !== undefined && !isText(r.lane)) {
        errors.push(`${at} needs lane to be a plain name (text); drop it to leave it out`);
      }
      if (r?.maxConcurrent !== undefined && !(Number.isInteger(r.maxConcurrent) && r.maxConcurrent >= 1)) {
        errors.push(`${at} needs maxConcurrent to be a whole number 1 or more (left out, the machine's maxPerModel in the machine overlay counts, else 1); got ${JSON.stringify(r.maxConcurrent)}`);
      }
      if (role === 'swordsman') {
        if (!Array.isArray(r?.reviews) || r.reviews.length === 0) {
          errors.push(`${at} needs reviews: the shipwright providers it may review`);
        } else if (r.reviews.includes(r.provider)) {
          const builders = (roles.shipwright ?? []).filter((b) => b?.provider === r.provider);
          const fix = 'consider another model, ideally from another provider if available';
          if (builders.length === 0) {
            errors.push(`${at} lists its own provider (${r.provider}) in reviews, but no shipwright row is on ${r.provider}; remove it from reviews`);
          } else if (!pairingAdvice) {
            return; // dispatch compares against the actual builders instead.
          } else if (builders.every((b) => b.model === r.model)) {
            warnings.push(`${at} reviews its own provider (${r.provider}) with the same model (${r.model}) as every shipwright row there; it may miss the same mistakes, so ${fix}`);
          } else {
            const same = builders.filter((b) => b.model === r.model).length;
            const note = same > 0 ? ` (it matches ${same} of ${builders.length} shipwright rows there)` : '';
            warnings.push(`${at} reviews its own provider (${r.provider}): reviewer model ${r.model}, builder model ${builders.map((b) => b.model).join(' / ')}${note}; these models may share blind spots, so ${fix}`);
          }
        }
      }
    });
  }

  const laneCounts = new Map();
  for (const role of ROLES) {
    for (const r of Array.isArray(roles[role]) ? roles[role] : []) {
      if (isText(r?.lane)) laneCounts.set(r.lane, (laneCounts.get(r.lane) ?? 0) + 1);
    }
  }
  for (const [lane, count] of laneCounts) {
    if (count > 1) {
      errors.push(`lane "${lane}" is named by ${count} rows; a lane name must be unique in the file`);
    }
  }

  const builderProviders = new Set((roles.shipwright ?? []).map((r) => r?.provider).filter(isText));
  const nonLocalSwordsmen = (roles.swordsman ?? []).filter(
    (r) => isText(r?.provider) && r.provider !== LOCAL_PROVIDER,
  );
  const reviewable = new Set(
    nonLocalSwordsmen.flatMap((r) => (Array.isArray(r?.reviews) ? r.reviews : [])),
  );
  for (const p of builderProviders) {
    if (!(roles.swordsman ?? []).some(r => Array.isArray(r?.reviews) && r.reviews.includes(p))) {
      errors.push(`shipwright provider ${p} has no swordsman row that may review it; add a swordsman row that reviews ${p}`);
    }
  }

  (roles.swordsman ?? []).forEach((r, i) => {
    if (r?.provider !== LOCAL_PROVIDER || !Array.isArray(r?.reviews) || r.reviews.length === 0) return;
    const uncovered = r.reviews.filter((p) => builderProviders.has(p) && !reviewable.has(p));
    if (pairingAdvice && uncovered.length > 0) {
      warnings.push(`swordsman[${i}] local model ${r.model} is the only kind of review for ${uncovered.join(', ')}. Local capacity can limit review depth. Consider a non-local reviewer if available.`);
    }
  });

  const nonLocalBuilderProviders = new Set(
    [...builderProviders].filter((p) => p !== LOCAL_PROVIDER),
  );
  const navProviders = new Set((roles.navigator ?? []).map((r) => r?.provider).filter(isText));
  if (
    pairingAdvice && nonLocalBuilderProviders.size > 0 &&
    [...nonLocalBuilderProviders].every((p) => navProviders.has(p))
  ) {
    const shared = [...nonLocalBuilderProviders].join(', ');
    warnings.push(`navigator and every non-local shipwright row share ${shared}; they share one quota pool and run out of quota together (do not stack one provider across navigator and shipwrights)`);
  }

  errors.push(...validateCalls(staffing?.calls));

  return { errors, warnings };
}

/** Merge the machine overlay into a staffing object. Pure.
 *  The overlay maps a lane to a Herdr saved-machine label and lives in the git common
 *  directory, never tracked: { "lanes": { "<lane>": { "machine": "<label>" } } }.
 *  With no overlay every row is local. An entry for a lane no row names is refused.
 *  "machines": { "<label>": { "maxPerModel": 3 } } sets how many runs of one model that
 *  machine holds at once. Either key may stand alone. `file` is the overlay's path, for messages.
 *  Returns { staffing: the merged object, machines: the valid limits by label, errors }. */
export function mergeMachineOverlay(staffing, overlay, file = 'machine-overlay.json') {
  if (overlay === undefined || overlay === null) {
    return { staffing, machines: {}, errors: [] };
  }
  const errors = [];
  if (typeof overlay !== 'object' || Array.isArray(overlay)) {
    return {
      staffing,
      machines: {},
      errors: ['machine overlay must be an object: { "lanes": { "<lane>": { "machine": "<label>" } } }'],
    };
  }
  const { machines, errors: machineErrors } = machineLimits(overlay.machines, file);
  errors.push(...machineErrors);
  const lanes = overlay.lanes === undefined && overlay.machines !== undefined ? {} : overlay.lanes;
  if (!isObject(lanes)) {
    return {
      staffing,
      machines,
      errors: [...errors, 'machine overlay needs a "lanes" object: { "lanes": { "<lane>": { "machine": "<label>" } } }'],
    };
  }
  const rowLanes = new Set();
  for (const role of ROLES) {
    for (const r of rowsFor(staffing, role)) {
      if (isText(r?.lane)) rowLanes.add(r.lane);
    }
  }
  const merged = staffing === null || staffing === undefined ? { roles: {} } : structuredClone(staffing);
  for (const [lane, entry] of Object.entries(lanes)) {
    if (!rowLanes.has(lane)) {
      errors.push(`machine overlay names lane "${lane}", which no staffing row names; remove the entry or put the lane on a row`);
      continue;
    }
    if (entry === null || typeof entry !== 'object' || !isText(entry.machine)) {
      errors.push(`machine overlay lanes.${lane} needs machine: the Herdr saved-machine label as text`);
      continue;
    }
    for (const role of ROLES) {
      for (const r of merged.roles[role] ?? []) {
        if (r?.lane === lane) r.machine = entry.machine;
      }
    }
  }
  return { staffing: merged, machines, errors };
}

/** The overlay's "machines" part: { machines: the valid entries, errors }. */
function machineLimits(entries, file) {
  if (entries === undefined) return { machines: {}, errors: [] };
  if (!isObject(entries)) {
    return { machines: {}, errors: [`machine overlay ${file} needs "machines" to be an object: { "machines": { "<label>": { "maxPerModel": 2 } } }`] };
  }
  const errors = [];
  const valid = [];
  for (const [label, entry] of Object.entries(entries)) {
    const at = `machine overlay ${file}: machines entry "${label}"`;
    const found = [];
    for (const key of isObject(entry) ? Object.keys(entry) : []) {
      if (key !== 'maxPerModel') found.push(`${at} has unknown key "${key}"; remove it (the only key is maxPerModel)`);
    }
    const max = entry?.maxPerModel;
    if (!(Number.isInteger(max) && max >= 1)) {
      const got = max === undefined ? 'nothing' : JSON.stringify(max);
      found.push(`${at} needs maxPerModel to be a whole number of 1 or more, got ${got}; write { "maxPerModel": 2 } or remove the entry`);
    }
    if (found.length === 0) valid.push([label, entry]);
    errors.push(...found);
  }
  return { machines: Object.fromEntries(valid), errors };
}

/** Check the call table: known roles, no edge into the navigator, the helmsman
 *  called only by the navigator, no cycle but the archaeologist's self-edge. */
export function validateCalls(calls) {
  if (!calls || typeof calls !== 'object' || Array.isArray(calls)) {
    return ['staffing file needs a "calls" object: who may call whom, e.g. "calls": { "navigator": ["shipwright"] }'];
  }
  const errors = [];
  const edges = new Map();
  for (const [from, list] of Object.entries(calls)) {
    if (!ROLES.includes(from)) {
      errors.push(`calls has unknown role ${from} (known: ${ROLES.join(', ')}); fix the name or remove the entry`);
      continue;
    }
    if (!Array.isArray(list)) {
      errors.push(`calls.${from} must be a list of roles; use [] for a role that calls nobody`);
      continue;
    }
    const out = [];
    for (const to of list) {
      if (!ROLES.includes(to)) {
        errors.push(`calls.${from} names unknown role ${JSON.stringify(to)} (known: ${ROLES.join(', ')}); fix the name or remove it`);
      } else if (to === 'navigator') {
        errors.push(`calls.${from} calls the navigator; nobody calls the navigator, so remove it (a callee that cannot finish returns NEEDS to its caller)`);
      } else if (to === 'helmsman' && from !== 'navigator') {
        errors.push(`calls.${from} calls the helmsman; only the navigator (or the captain) starts a helmsman, so remove it`);
      } else if (to === from && from !== 'archaeologist') {
        errors.push(`calls.${from} calls itself; only the archaeologist may fan out to itself, so remove it`);
      } else {
        out.push(to);
      }
    }
    edges.set(from, out);
  }

  // Cycle search (the archaeologist's self-edge is the one allowed cycle).
  const state = new Map(); // role -> 1 visiting, 2 done
  const stack = [];
  const seenCycles = new Set();
  const visit = (role) => {
    state.set(role, 1);
    stack.push(role);
    for (const to of edges.get(role) ?? []) {
      if (to === role) continue;
      if (state.get(to) === 1) {
        const cycle = [...stack.slice(stack.indexOf(to)), to];
        const key = [...cycle.slice(0, -1)].sort().join(',');
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          errors.push(`calls has a cycle: ${cycle.join(' -> ')}; remove one of those edges so every call chain ends`);
        }
      } else if (!state.has(to)) {
        visit(to);
      }
    }
    stack.pop();
    state.set(role, 2);
  };
  for (const role of edges.keys()) if (!state.has(role)) visit(role);
  return errors;
}

/** May `caller` call `callee`? Pure. The captain is not bound by the table. */
export function mayCall(staffing, caller, callee) {
  if (caller === 'captain') return ROLES.includes(callee);
  const list = staffing?.calls?.[caller];
  return Array.isArray(list) && list.includes(callee);
}

/** Rows for a role, in file order. */
export function rowsFor(staffing, role) {
  return staffing?.roles?.[role] ?? [];
}
