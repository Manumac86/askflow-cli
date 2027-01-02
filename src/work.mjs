// The work control as an agent hook: in the folders where it is on, the agent cannot change code until the
// item it works on is open in the ledger and its task is in progress on the board.
//
// It also asks the person before a merge, and keeps a task from being done before its item is verified.
//
// Before a change (PreToolUse) it decides; after a call to a board tool (PostToolUse) it notes what the board
// answered. It acts only in folders turned on with `askflow work on`, and the worktrees of their repositories.
// There, a fault in the check refuses the change, with the reason; anywhere else it never gets in the way.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { projectLedger as readLedger } from "./assist.mjs";
import { createLedger } from "./engine.mjs";
import { moveTask, parseBoardFile } from "./board.mjs";
import { CONFIG, resolveLedger } from "./resolve.mjs";
import { EVIDENCE_HOURS, asksDone, isBoardServer, isFileTool, isMergeTool, isReadTool, itemProblem, pushesTo, unfinished, isExempt, isState, itemsInBranch, readBoardAnswer, readCommand, workProblem } from "./workgate.mjs";

export const WORK_TIMEOUT = 10;              // seconds the agent waits for the control
const KEEP_MS = EVIDENCE_HOURS * 3_600_000, MAX_TASKS = 2000;

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const within = (p, root) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
// Written aside and renamed, so a reader never sees half a file. A file that exists keeps its permissions, and
// a link keeps pointing at the file it pointed at.
const replace = (file, text, mode) => {
  const at = existsSync(file) ? realpathSync(file) : file;
  mkdirSync(dirname(at), { recursive: true });
  const tmp = `${at}.${process.pid}-${Date.now()}.tmp`, keep = existsSync(at) ? statSync(at).mode & 0o777 : mode;
  writeFileSync(tmp, text, keep ? { mode: keep } : {});
  if (keep) chmodSync(tmp, keep);
  renameSync(tmp, at);
};
// Several calls of the agent can finish at once: reading a file and writing it back is done by one at a time.
const alone = (file, fn) => {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  let held = false;
  for (let i = 0; i < 100 && !held; i++) {
    try { mkdirSync(lock); held = true; } catch (x) {
      if (x.code !== "EEXIST") throw x;
      try { if (Date.now() - statSync(lock).mtimeMs > 5000) rmSync(lock, { recursive: true, force: true }); } catch { /* just released */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try { return fn(); } finally { if (held) rmSync(lock, { recursive: true, force: true }); }
};
const git = (cwd, args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 4000, maxBuffer: 1 << 26 }); return r.status === 0 ? r.stdout.replace(/\n$/, "") : null; };

// One hook call reads each ledger once, however many files the command writes.
const ledgers = new Map(), computed = new WeakMap();
const projectLedger = (dir, home) => { const k = `${home}\0${dir}`; if (!ledgers.has(k)) { const l = readLedger(dir, home); const same = l?.dir && [...ledgers.values()].find((x) => x?.dir === l.dir && !x.broken); ledgers.set(k, same && !l.broken ? same : l); } return ledgers.get(k); };
const itemsOf = (ledger) => { if (!computed.has(ledger)) computed.set(ledger, createLedger(ledger.config).compute(ledger.events)); return computed.get(ledger); };

// ── Where it is on ──────────────────────────────────────────────────────────────────────────────────────
const settingsFile = (home) => join(home, "settings.json");
export const workFolders = (home) => { const f = readJson(settingsFile(home), {})?.work?.folders; return Array.isArray(f) ? f.filter((x) => typeof x === "string") : []; };
const brokenSettings = (home) => { const f = settingsFile(home); if (!existsSync(f)) return false; try { JSON.parse(readFileSync(f, "utf8")); return false; } catch { return true; } };
const changeWork = (home, change) => alone(settingsFile(home), () => {
  const file = settingsFile(home);
  let s = {};
  if (existsSync(file)) { try { s = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error(`${file} is not valid JSON: fix it first; nothing was changed.`); } }
  s.work = { ...(s.work ?? {}), ...change() };
  replace(file, JSON.stringify(s, null, 2) + "\n", 0o600);
});
const listed = (list, dir, on) => [...list.filter((f) => real(f) !== real(dir)), ...(on ? [real(dir)] : [])];
export const setWork = (home, dir, on) => changeWork(home, () => ({ folders: listed(workFolders(home), dir, on) }));
// Folders where the person lets the agent merge without asking each time. Kept with the person's settings,
// never in the project's configuration, which the agent can edit.
const mergeFolders = (home) => { const f = readJson(settingsFile(home), {})?.work?.merges; return Array.isArray(f) ? f.filter((x) => typeof x === "string") : []; };
export const setMerges = (home, dir, free) => changeWork(home, () => ({ merges: listed(mergeFolders(home), dir, free) }));
const mainCheckout = (dir) => { const d = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]); return d ? real(dirname(d)) : null; };
// On in the folder, the folders inside it, and any worktree of a repository that is in it.
const covers = (list, dir) => {
  const folders = list.map(real);
  if (!folders.length || !dir) return false;
  const on = (d) => !!d && folders.some((f) => within(d, f));
  return on(real(dir)) || on(mainCheckout(dir));
};
export const isWorkOn = (dir, home) => covers(workFolders(home), dir);
// The hook's own answer: with settings that cannot be read, nobody knows where it is on, so it is on.
const acts = (dir, home) => brokenSettings(home) || isWorkOn(dir, home);
export const mergesAllowed = (dir, home) => covers(mergeFolders(home), dir);

// ── What is being worked on, per working copy and branch ────────────────────────────────────────────────
// `root` is the top of the working copy (each worktree is its own), or the folder itself without git. In the
// middle of a rebase there is no branch checked out: it is the one being rebased.
const rebasing = (dir) => {
  const d = git(dir, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  for (const f of ["rebase-merge", "rebase-apply"]) { try { return readFileSync(join(d, f, "head-name"), "utf8").trim().replace(/^refs\/heads\//, ""); } catch { /* not this one */ } }
  return null;
};
export const copyOf = (dir) => {
  const top = git(dir, ["rev-parse", "--show-toplevel"]);
  return { root: top ? real(top) : null, branch: top ? git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]) ?? rebasing(dir) ?? "(no branch)" : "" };
};
// One file for each working copy: { root, branches: { <branch>: { items, at } } }.
const startFile = (home, root) => join(home, "work", `start-${hash(root)}.json`);
const MAX_BRANCHES = 200;
const setStart = (home, copy, items, now) => alone(startFile(home, copy.root), () => {
  const old = Object.entries(readJson(startFile(home, copy.root), null)?.branches ?? {}).filter(([b]) => b !== copy.branch).slice(1 - MAX_BRANCHES);
  replace(startFile(home, copy.root), JSON.stringify({ root: copy.root, branches: Object.fromEntries([...old, [copy.branch, { items, at: now }]]) }) + "\n", 0o600);
});
const itemsOn = (home, copy, ledger, items) => {
  const s = readJson(startFile(home, copy.root), null)?.branches;
  return s && Object.hasOwn(s, copy.branch) && Array.isArray(s[copy.branch]?.items) ? s[copy.branch].items : itemsInBranch(copy.branch, ledger.config.idPrefix, items);
};

// ── What the board tool has answered ────────────────────────────────────────────────────────────────────
const seenFile = (home, dir) => join(home, "work", `board-${hash(real(dir))}.json`);
const readSeen = (home, dir) => { const s = readJson(seenFile(home, dir), {}); return { tasks: s?.tasks ?? [], sprints: s?.sprints ?? [] }; };
const note = (home, dir, { tasks, sprints }, now) => alone(seenFile(home, dir), () => {
  const old = readSeen(home, dir);
  const merge = (before, added) => [...before.filter((x) => now - x.at <= KEEP_MS && !added.some((y) => y.ids.some((i) => x.ids.includes(i)))), ...added.map((x) => ({ ...x, at: now }))].slice(-MAX_TASKS);
  replace(seenFile(home, dir), JSON.stringify({ tasks: merge(old.tasks, tasks), sprints: merge(old.sprints, sprints) }) + "\n", 0o600);
});

// ── The check ───────────────────────────────────────────────────────────────────────────────────────────
const projectRoot = ({ dir, config }, copy) => copy.root ?? (config.project.root || (basename(dir) === ".askflow" ? dirname(dir) : dir));
const boardPath = ({ dir, config }) => resolve(config.project.root || (basename(dir) === ".askflow" ? dirname(dir) : dir), config.board.file);

// The items started here and what is missing for each. A Markdown board is askflow's to keep, so a task that
// only has to be moved is moved here: → { ids, problems, moved }.
export const checkWork = ({ ledger, copy, home, now = Date.now(), ids, dryRun = false }) => {
  const { config } = ledger, items = itemsOf(ledger);
  const at = { ...copy, root: projectRoot(ledger, copy) };
  ids ??= itemsOn(home, at, ledger, items);
  const going = ids.filter((id) => !itemProblem(id, items)); // of several started, the finished ones stop counting
  if (going.length) ids = going;
  const seen = readSeen(home, ledger.dir);
  const file = config.board.enabled && config.board.mode === "file" ? boardPath(ledger) : null;
  const problems = [], moved = [];
  for (const id of ids) {
    const text = file && existsSync(file) ? readFileSync(file, "utf8") : "";
    const p = workProblem({ id, items, config, board: parseBoardFile(text), seen, now });
    if (!p) continue;
    if (!p.move || dryRun) { problems.push(p.text); continue; }
    const r = moveTask(text, config.board, p.move, config.board.states.find((s) => isState(s, config.board.workingStates)));
    replace(file, r.text);
    moved.push(`${r.code} → «${r.state}»`);
  }
  return { ids, problems, moved };
};

// Records the items worked on in this working copy and branch. Throws when one cannot be worked on at all.
export const startWork = ({ ledger, dir, home, ids, now = Date.now() }) => {
  const copy = copyOf(dir);
  const items = createLedger(ledger.config).compute(ledger.events);
  for (const id of ids) { const p = workProblem({ id, items, config: { ...ledger.config, board: { enabled: false } }, now }); if (p) throw new Error(p.text); }
  setStart(home, { ...copy, root: projectRoot(ledger, copy) }, ids, now);
  return { ...checkWork({ ledger, copy, home, now, ids }), branch: copy.branch };
};

const folderOf = (p) => { let d = p; while (!existsSync(d) || !statSync(d).isDirectory()) { if (dirname(d) === d) return d; d = dirname(d); } return d; };
const decide = (permissionDecision, reason) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason: reason } }) + "\n";
const deny = (reason) => decide("deny", reason);
const expand = (p) => (p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p);

// The files among `paths` that are this project's code: inside the working copy, not ignored by git, and not
// the ledger, the board, the specs or the exempt patterns (documentation).
const codeAmong = (paths, ledger, copy) => {
  const root = projectRoot(ledger, copy), { config } = ledger;
  const skip = [real(ledger.dir), ...(config.board.mode === "file" ? [real(boardPath(ledger))] : []), ...(config.spec.path ? [resolve(root, config.spec.path)] : [])];
  const code = paths.map((p) => join(real(folderOf(p)), relative(folderOf(p), p)))
    .filter((p) => within(p, root) && !skip.some((s) => within(p, s)) && !within(p, join(root, ".git")))
    .map((p) => relative(root, p).split(sep).join("/") || ".").filter((rel) => !isExempt(rel, config.work.exempt));
  if (!code.length || !copy.root) return code;
  // «dist/» in .gitignore only matches a folder: one that does not exist yet is asked about through a file in it.
  const inside = (p) => `${p}/x`, folder = (p) => !existsSync(join(root, p)) || statSync(join(root, p)).isDirectory();
  const ignored = spawnSync("git", ["check-ignore", "-z", "--stdin"], { cwd: root, encoding: "utf8", input: code.flatMap((p) => (p !== "." && folder(p) ? [p, inside(p)] : [p])).join("\0"), timeout: 4000 });
  const out = new Set((ignored.stdout ?? "").split("\0").filter(Boolean));
  return code.filter((p) => !out.has(p) && !out.has(inside(p)));
};

// The answer for a change to `paths`: null (go on) or the reason to refuse it.
// `ahead` is what the same command does before the change: branches it switches to, items it starts.
const refusal = (paths, home, now, ahead) => {
  const byDir = new Map();
  for (const p of paths) { const d = folderOf(p); byDir.set(d, [...(byDir.get(d) ?? []), p]); }
  for (const [dir, list] of byDir) {
    if (!acts(dir, home)) continue;
    const ledger = projectLedger(dir, home);
    if (!ledger) continue;
    if (ledger.broken) {
      let at = null;
      try { at = resolveLedger({ cwd: dir, home }); } catch { /* said below */ }
      if (at && list.every((p) => within(join(real(folderOf(p)), relative(folderOf(p), p)), at))) continue; // so it can be fixed
      return `the configuration of this project's ledger is not valid${at ? ` (${join(at, CONFIG)})` : ""}, so the work control cannot run. Run askflow config to see why.`;
    }
    const copy = ahead?.copy(dir) ?? copyOf(dir);
    const code = codeAmong(list, ledger, copy);
    if (!code.length) continue;
    if (brokenSettings(home)) return `${settingsFile(home)} is not valid JSON, so the work control cannot tell where it is on. Ask the person to fix that file.`;
    const r = checkWork({ ledger, copy, home, now, ids: ahead?.started.get(`${copy.root}\0${copy.branch}`) });
    const what = `${code.slice(0, 3).join(", ")}${code.length > 3 ? ` and ${code.length - 3} more` : ""}`;
    if (!r.ids.length) return `no item is started in this working copy${copy.branch ? ` on «${copy.branch}»` : ""}, so ${what} cannot change yet. Find the item in the ledger (or log «opened» if it is new), then run: askflow start <id>`;
    if (r.problems.length) return `${what} cannot change yet.\n${r.problems.join("\n")}`;
  }
  return null;
};

// ── Merging: the person's order ─────────────────────────────────────────────────────────────────────────
// The order is the person's own answer to Claude Code's permission prompt, which the agent cannot give.
// Where nobody can answer (claude -p), Claude Code refuses the call.
const ledgerConfig = (dir, home) => { const l = projectLedger(dir, home); return l && !l.broken ? l.config : l ? { project: { integrationBranch: "main", repo: "" } } : null; };
const sameRepo = (a, b) => { const k = (x) => String(x).toLowerCase().replace(/\.git$/, "").split(/[/:]/).slice(-2).join("/"); return k(a) === k(b); };
// The project's repository: the configured one, or the one its remote names.
const repoOf = (dir, home) => ledgerConfig(dir, home)?.project.repo || git(dir, ["remote", "get-url", "origin"]) || "";
const mergeQuestion = (dir, { merge, push }, home, branch) => {
  let at = acts(dir, home) ? dir : null;
  if (merge?.repo) { // it names a repository: that one's project decides, wherever the command runs
    const own = at ? repoOf(at, home) : "";
    if (!at || (own && !sameRepo(own, merge.repo))) at = workFolders(home).find((f) => { const r = existsSync(f) && repoOf(f, home); return r && sameRepo(r, merge.repo); }) ?? null;
  }
  const config = at ? ledgerConfig(at, home) : null;
  if (!config || mergesAllowed(at, home)) return null;
  const who = config.project.mergeAuthority ? ` (${config.project.mergeAuthority})` : "";
  if (merge) return `askflow: merge ${merge.pr ? `pull request ${merge.pr}` : "a pull request"}${merge.repo ? ` of ${merge.repo}` : ""}? It needs the order of whoever decides merges in this project${who}.`;
  let here = branch ?? copyOf(dir).branch;
  if (push.bare && /^(?:upstream|tracking)$/.test(git(dir, ["config", "push.default"]) ?? "")) here = (git(dir, ["config", `branch.${here}.merge`]) ?? here).replace(/^refs\/heads\//, "");
  const to = pushesTo(push, here, [...new Set([config.project.integrationBranch, "main", "master"])]);
  return to.length ? `askflow: push straight to ${to.join(", ")}? It puts the work in without a pull request, so it needs the order of whoever decides merges in this project${who}.` : null;
};

// ── Done on the board: only after verification ──────────────────────────────────────────────────────────
const NOT_DONE = (task, ids) => `${task} cannot be done on the board yet: ${ids.slice(0, 8).join(", ")}${ids.length > 8 ? ` and ${ids.length - 8} more` : ""} ${ids.length > 1 ? "are" : "is"} not verified in the ledger. Check the criteria and log «verified» with its evidence first (gate 5). If the work moved to another task, link the item to that one.`;
// The tasks that become done between two versions of the Markdown board, and should not → a reason, or null.
export const boardRefusal = (ledger, before, after) => {
  const was = parseBoardFile(before), done = ledger.config.board.doneStates, items = itemsOf(ledger);
  for (const [code, t] of parseBoardFile(after)) {
    if (!isState(t.state, done) || (was.has(code) && isState(was.get(code).state, done))) continue;
    const left = unfinished([code], items);
    if (left.length) return NOT_DONE(code, left);
  }
  return null;
};
// A change to the Markdown board made by hand: an edit is read as the board it would leave; the shell is refused.
const boardEdit = (path, args, tool, home) => {
  const dir = folderOf(path);
  if (!/\.(?:md|markdown)$/i.test(path) || !acts(dir, home)) return null;
  const ledger = projectLedger(dir, home);
  if (!ledger || ledger.broken || !ledger.config.board.enabled || ledger.config.board.mode !== "file") return null;
  const root = copyOf(dir).root, full = join(real(dir), basename(path));
  if (![boardPath(ledger), ...(root ? [resolve(root, ledger.config.board.file)] : [])].some((b) => join(real(folderOf(b)), basename(b)) === full)) return null;
  if (tool === "Bash") return `change the board with askflow board add and askflow board move, not from the shell.`;
  const text = existsSync(full) ? readFileSync(full, "utf8") : "";
  const edits = tool === "Write" ? [] : Array.isArray(args.edits) ? args.edits : [args];
  const next = tool === "Write" ? String(args.content ?? "") : edits.reduce((t, e) => (e.old_string ? (e.replace_all ? t.split(e.old_string).join(e.new_string ?? "") : t.replace(e.old_string, () => e.new_string ?? "")) : t), text);
  return boardRefusal(ledger, text, next);
};
const boardCall = (input, home) => {
  const ledger = projectLedger(input.cwd, home);
  const m = /^mcp__(.+?)__(.+)$/.exec(input.tool_name ?? "");
  if (!m || !ledger || ledger.broken || !isBoard(input, m, ledger.config.board)) return null;
  return { ledger, tool: m[2] };
};
const isBoard = (input, m, b) => b.enabled && b.mode === "mcp" && [input.mcp_server?.name, m[1]].some((s) => s && isBoardServer(s, b));
const WRITE_KEYS = ["path", "file_path", "filePath", "filename", "destination", "source"];
const beforeMcp = (input, home, now) => {
  const a = input.tool_input ?? {}, tool = input.tool_name.split("__").at(-1);
  const repo = a.owner && a.repo ? `${a.owner}/${a.repo}` : "";
  if (isMergeTool(tool)) return answer(mergeQuestion(input.cwd, { merge: { pr: String(a.pullNumber ?? a.pull_number ?? a.number ?? a.iid ?? a.merge_request_iid ?? ""), repo } }, home));
  if (isFileTool(tool)) {
    if (typeof a.branch === "string") { // commits made on the remote
      const own = acts(input.cwd, home) ? repoOf(input.cwd, home) : "";
      return !repo || !own || sameRepo(own, repo) ? answer(mergeQuestion(input.cwd, { push: { refs: [a.branch] } }, home)) : "";
    }
    const files = WRITE_KEYS.map((k) => a[k]).filter((p) => typeof p === "string" && isAbsolute(p));
    return say(files.map((p) => boardEdit(p, {}, "Bash", home)).find(Boolean) ?? refusal(files, home, now));
  }
  const board = acts(input.cwd, home) ? boardCall(input, home) : null;
  if (!board) return "";
  const ids = asksDone(input.tool_input, board.ledger.config.board.doneStates);
  const left = ids.length ? unfinished(ids, itemsOf(board.ledger)) : [];
  return left.length ? deny(`askflow work control: ${NOT_DONE("The task", left)}`) : "";
};
const answer = (question) => (question ? decide("ask", question) : "");
const say = (r) => (r ? deny(`askflow work control: ${r}\nDo this first, then repeat the change. Do not make it another way.`) : "");

// What a command does as it goes, so a later part is judged by what the earlier ones leave.
const journey = () => {
  const branches = new Map(), started = new Map(), added = new Map(), unstaged = new Map();
  const copy = (dir) => { const c = copyOf(dir); return branches.has(c.root) ? { ...c, branch: branches.get(c.root) } : c; };
  return { started, added, unstaged, copy,
    go: (dir, { name, create }) => {
      const { root } = copyOf(dir);
      if (!root) return;
      if (name === "-") name = git(dir, ["rev-parse", "--abbrev-ref", "@{-1}"]);
      else if (!create && git(dir, ["show-ref", "--verify", "-q", `refs/heads/${name}`]) === null && !git(dir, ["for-each-ref", "--format=x", `refs/remotes/*/${name}`])) return; // a file, not a branch
      if (name) branches.set(root, name);
    },
  };
};
const names = (z) => (z ?? "").split("\0").filter(Boolean);
// What git add would stage from here: changed files and, unless -u, new ones.
const changedFiles = (dir, top, { paths, untracked = true }, against = []) => {
  const only = paths?.length ? ["--", ...paths.map(expand)] : [], at = only.length ? dir : top;
  return [git(at, ["diff", ...against, "--name-only", "-z", ...only]), untracked ? git(at, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z", ...only]) : ""].flatMap(names);
};

const CHANGES = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"]);
const SETTINGS = (home) => `askflow: change askflow's own settings (${settingsFile(home)})? They say where the work control is on and where merges go through without asking.`;
const before = (input, home, now) => {
  const cwd = input.cwd, args = input.tool_input ?? {};
  const at = (p, base = cwd) => resolve(base, expand(p));
  const own = (p) => join(real(folderOf(p)), relative(folderOf(p), p)) === join(real(home), "settings.json");
  if (String(input.tool_name).startsWith("mcp__")) return beforeMcp(input, home, now);
  if (!CHANGES.has(input.tool_name)) return "";
  if (input.tool_name !== "Bash") {
    const p = args.file_path ?? args.notebook_path;
    if (!p) return "";
    return say(boardEdit(at(p), args, input.tool_name, home) ?? refusal([at(p)], home, now)) || (own(at(p)) ? decide("ask", SETTINGS(home)) : "");
  }
  let question = null;
  const ahead = journey();
  for (const c of readCommand(args.command).commands) {
    const base = c.cwd ? c.cwd.reduce((d, x) => resolve(d, expand(x)), cwd) : null;
    const inDir = (d) => { const x = d === null || !base ? cwd : at(d, base); return existsSync(x) ? x : cwd; };
    if (c.off) return deny("askflow work control: only the person turns it off or lets merges through, from their own terminal (askflow work off, askflow work merges allow). Ask them.");
    const paths = c.writes.filter((w) => base || isAbsolute(w)).map((w) => at(w, base ?? cwd));
    if (c.copy && (base || isAbsolute(c.copy.to))) { // into a folder, the files it gets
      const to = at(c.copy.to, base ?? cwd), into = c.copy.to.endsWith("/") || (existsSync(to) && statSync(to).isDirectory());
      paths.push(...(into ? c.copy.from.map((f) => join(to, basename(f))) : [to]));
    }
    const r = paths.map((p) => boardEdit(p, {}, "Bash", home)).find(Boolean) ?? refusal(paths, home, now, ahead);
    if (r) return say(r);
    if (paths.some(own)) question ??= SETTINGS(home);
    if (c.go) ahead.go(inDir(c.go.dir), c.go);
    if (c.start?.length) { const copy = ahead.copy(inDir(".")), l = projectLedger(inDir("."), home); if (l && !l.broken) ahead.started.set(`${copy.root}\0${copy.branch}`, c.start); }
    if (c.merge) question ??= mergeQuestion(inDir("."), { merge: c.merge }, home);
    if (c.push) { const d = inDir(c.push.dir); question ??= mergeQuestion(d, { push: c.push }, home, ahead.copy(d).branch); }
    if (!c.add && !c.commit && !c.unstage) continue;
    const dir = inDir((c.add ?? c.unstage ?? c.commit).dir), top = copyOf(dir).root;
    if (!top || !acts(dir, home)) continue;
    if (c.add) { ahead.added.set(top, [...(ahead.added.get(top) ?? []), ...changedFiles(dir, top, c.add, ahead.unstaged.has(top) ? ["HEAD"] : [])]); continue; }
    if (c.unstage) { // what it takes out of the next commit
      const out = new Set(names(git(c.unstage.paths?.length ? dir : top, ["diff", "--cached", "--name-only", "-z", ...(c.unstage.paths?.length ? ["--", ...c.unstage.paths.map(expand)] : [])])));
      if (c.unstage.paths === null) continue; // which files, cannot be told
      if (!c.unstage.paths.length) ahead.added.delete(top);
      ahead.unstaged.set(top, new Set([...(ahead.unstaged.get(top) ?? []), ...out]));
      continue;
    }
    if (git(dir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])) continue; // a merge brings work already done
    const { all, include, paths: only } = c.commit;
    const staged = only?.length && !include ? [] : [...names(git(top, ["diff", "--cached", "--name-only", "-z"])).filter((f) => !ahead.unstaged.get(top)?.has(f)), ...(ahead.added.get(top) ?? [])];
    const more = all ? changedFiles(dir, top, { untracked: false }) : only === null || only.length ? changedFiles(dir, top, { paths: only }, ["HEAD"]) : [];
    const files = [...new Set([...staged, ...more])].map((f) => join(top, f));
    const no = files.length ? commitRefusal(files, top, home, now, ahead) : null;
    if (no) return say(no);
  }
  return answer(question);
};
// A commit is one change, however many folders it touches.
const commitRefusal = (files, top, home, now, ahead) => {
  const ledger = projectLedger(top, home);
  if (!ledger || ledger.broken) return refusal(files.slice(0, 1), home, now, ahead);
  const code = codeAmong(files, ledger, copyOf(top));
  return code.length ? refusal([join(top, code[0])], home, now, ahead) : null;
};

const after = (input, home, now) => {
  const board = isWorkOn(input.cwd, home) ? boardCall(input, home) : null;
  if (!board) return "";
  const { ledger, tool } = board;
  const said = readBoardAnswer(tool, input.tool_response);
  if (said.tasks.length || said.sprints.length) note(home, ledger.dir, said, now);
  // A call can name the state in a way that cannot be read before it runs (an identifier): the answer tells.
  if (isReadTool(tool)) return "";
  const done = said.tasks.filter((t) => isState(t.state, ledger.config.board.doneStates)).flatMap((t) => t.ids);
  const left = done.length ? unfinished(done, itemsOf(ledger)) : [];
  return left.length ? JSON.stringify({ decision: "block", reason: `askflow work control: the board has just put a task in done, but ${NOT_DONE("the task", left)} Put it back in the state it had.` }) + "\n" : "";
};

// One hook call in, the agent's answer out ("" = nothing to say).
export const runWork = ({ raw, home, now = Date.now() }) => {
  if (!workFolders(home).length && !brokenSettings(home)) return "";
  ledgers.clear();
  const input = JSON.parse(raw);
  if (typeof input?.cwd !== "string") return "";
  if (input.hook_event_name === "PostToolUse") { try { return after(input, home, now); } catch { return ""; /* not noted: the next change says what is missing */ } }
  try { return before(input, home, now); } catch (x) {
    if (!acts(input.cwd, home)) return "";
    return deny(`askflow work control: the check failed, so the change was refused (${x.message}). Tell the person; they can turn it off from their terminal: askflow work off`);
  }
};
