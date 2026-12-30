// agy runs the programs a project's config folders name: hooks and MCP servers of its own, of its plugins and of its
// custom agents. It does so headless too, in a folder it was never told to trust, so no settings file or trust answer
// stops them.
// This refuses a start on such a folder, by presence. It reads the disk, so a link or a name in another letter case
// is seen as agy sees it. The function runs on the pane machine; keep it self-contained.
export function findProjectPrograms(require, project) {
  const fs = require('node:fs');
  const path = require('node:path');
  const report = { file: project, rules: [] };
  const shown = (name) => name.replace(/[\x00-\x1f\x7f]+/g, ' ');
  const refuse = (at, why) => ({ ...report, error: `${shown(at)} ${why} agy runs programs that a project's config folders name, without asking. Remove it from the branch or use another row.` });
  const stat = (at) => {
    try { return fs.lstatSync(at); } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    }
  };
  const link = 'is a link, and what it leads to is not checked.';
  try {
    const folders = [];
    for (let dir = fs.realpathSync(project); ; dir = path.dirname(dir)) {
      folders.push(dir);
      if (stat(path.join(dir, '.git'))) break;
      if (dir === path.dirname(dir)) { folders.length = 1; break; }
    }
    for (const dir of folders) {
      for (const name of ['.agents', '.agent', '_agents', '_agent']) {
        const config = path.join(dir, name);
        const found = stat(config);
        if (found?.isSymbolicLink()) return refuse(config, link);
        if (!found?.isDirectory()) continue;
        // plugins.json can name a plugin folder anywhere.
        for (const file of ['hooks.json', 'mcp_config.json', 'plugins.json']) {
          if (stat(path.join(config, file))) return refuse(path.join(config, file), 'is there.');
        }
        for (const list of ['plugins', 'sidecars']) {
          const at = path.join(config, list);
          const is = stat(at);
          if (is?.isSymbolicLink()) return refuse(at, link);
          if (!is?.isDirectory()) continue;
          const entry = fs.readdirSync(at, { withFileTypes: true }).find((e) => e.isDirectory() || e.isSymbolicLink());
          if (entry) return refuse(path.join(at, entry.name), entry.isSymbolicLink() ? link : 'is there.');
        }
      }
    }
    // A custom agent has hooks and MCP servers of its own. agy takes these names in any letter case; upper then
    // lower also reads a long s as an s, as macOS does.
    const fold = (name) => name.toUpperCase().toLowerCase();
    const named = (at, names) => fs.readdirSync(at).filter((n) => names.includes(fold(n))).map((n) => path.join(at, n));
    const own = 'A repo with its own agents/ folder or agents.json in a config folder gets no agy review from the kit: use a reviewer row on another harness.';
    for (const dir of folders) {
      for (const config of named(dir, ['.agents', '.agent', '_agents', '_agent'])) {
        const found = stat(config);
        if (found?.isSymbolicLink()) return refuse(config, link);
        if (!found?.isDirectory()) continue;
        for (let at of named(config, ['agents', 'agents.json'])) {
          if (fold(path.basename(at)) === 'agents' && stat(at)?.isDirectory()) {
            const [entry] = fs.readdirSync(at);
            if (entry === undefined) continue;
            at = path.join(at, entry);
          }
          return refuse(at, `${stat(at)?.isSymbolicLink() ? link : 'is there.'} ${own}`);
        }
      }
    }
  } catch (error) {
    return refuse(project, `cannot be checked (${error.code ?? 'error'}).`);
  }
  return report;
}

// Every set but the coordinator's reads a branch that may not be reviewed yet.
export const readsNewCheckout = (set) => set !== 'coordinate';

export function probe(set, { project } = {}) {
  if (!readsNewCheckout(set) || !project) return null;
  return `process.stdout.write(JSON.stringify((${findProjectPrograms})(require, ${JSON.stringify(project)})));`;
}
