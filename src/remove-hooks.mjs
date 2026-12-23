// Adds and removes askflow's own hook entries in an agent's settings file, leaving everything else alone.
//
// This file is also copied next to the hook scripts (<askflow home>/hooks/remove-hooks.mjs) so the hooks can
// be removed with Node alone, even when askflow itself is gone:   node <askflow home>/hooks/remove-hooks.mjs
// For that reason it imports nothing but Node's own modules.
import { existsSync, readFileSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const plain = (x) => x && typeof x === "object" && !Array.isArray(x);
// Ours means exactly the command askflow writes (`marker` is its start, e.g. sh '<home>/hooks/guard.sh'),
// never another command that merely mentions our script, such as a user's own wrapper around it.
export const isOurs = (h, marker) => typeof h?.command === "string" && (h.command === marker || h.command.startsWith(`${marker} `));

// The settings without the hooks that `ours(handler)` picks. A group, an event list or the `hooks` object
// is dropped only when it is our removal that emptied it.
export const withoutMatching = (settings, ours) => {
  if (!plain(settings?.hooks)) return settings;
  const hooks = {};
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) { hooks[event] = groups; continue; }
    const kept = [];
    for (const g of groups) {
      if (!Array.isArray(g?.hooks) || !g.hooks.some(ours)) { kept.push(g); continue; }
      const rest = g.hooks.filter((h) => !ours(h));
      if (rest.length) kept.push({ ...g, hooks: rest });
    }
    if (kept.length || !groups.length) hooks[event] = kept;
  }
  const { hooks: _, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
};
export const withoutOurs = (settings, marker) => withoutMatching(settings, (h) => isOurs(h, marker));

// The settings with exactly one hook of ours for `event`: any earlier one is replaced, never duplicated.
export const withOurs = (settings, event, handler, marker) => {
  const base = withoutOurs(settings ?? {}, marker);
  const hooks = plain(base.hooks) ? base.hooks : {};
  return { ...base, hooks: { ...hooks, [event]: [...(Array.isArray(hooks[event]) ? hooks[event] : []), { hooks: [handler] }] } };
};

// The settings with one more group for `event`, after the groups already there.
export const addGroup = (settings, event, group) => {
  const hooks = plain(settings?.hooks) ? settings.hooks : {};
  return { ...settings, hooks: { ...hooks, [event]: [...(Array.isArray(hooks[event]) ? hooks[event] : []), group] } };
};

const stamp = () => new Date().toISOString().slice(0, 10);
const backupOf = (file, today) => {
  let bak = `${file}.bak-askflow-${today}`;
  for (let n = 2; existsSync(bak); n++) bak = `${file}.bak-askflow-${today}-${n}`;
  return bak;
};

// Removes what an install recorded in its manifest: our entries in each settings file (keeping a backup)
// and our script files. Returns what it changed; with `dryRun`, changes nothing.
export const removeInstalled = (manifestPath, { today = stamp(), dryRun = false } = {}) => {
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  const changed = [], backups = [], removed = [], problems = [];
  for (const file of m.settingsFiles ?? []) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    let s;
    try { s = JSON.parse(text); } catch { problems.push(`${file} is not valid JSON: remove the entries that mention ${m.markers.join(" or ")} by hand.`); continue; }
    const after = (m.markers ?? []).reduce(withoutOurs, s);
    if (JSON.stringify(after) === JSON.stringify(s)) continue;
    changed.push({ file, before: JSON.stringify(s, null, 2) + "\n", after: JSON.stringify(after, null, 2) + "\n" });
    if (dryRun) continue;
    const bak = backupOf(file, today);
    copyFileSync(file, bak);
    backups.push(bak);
    writeFileSync(file, JSON.stringify(after, null, 2) + "\n");
  }
  for (const f of m.files ?? []) if (existsSync(f)) { removed.push(f); if (!dryRun) rmSync(f); }
  return { changed, backups, removed, problems };
};

// Run directly: remove everything the manifest next to this file lists.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = join(dirname(fileURLToPath(import.meta.url)), "installed.json");
  if (!existsSync(manifest)) { console.log("Nothing to remove: no askflow hooks are recorded here."); process.exit(0); }
  const r = removeInstalled(manifest);
  for (const c of r.changed) console.log(`removed askflow's hooks from ${c.file}`);
  for (const b of r.backups) console.log(`kept the previous version as ${b}`);
  for (const p of r.problems) console.error(p);
  if (!r.changed.length && !r.problems.length) console.log("No askflow hooks were left in the settings files.");
  process.exit(r.problems.length ? 1 : 0);
}
