// The work control as an agent hook: in the folders where it is on, the agent cannot change code until the
// item it works on is open in the ledger and its task is in progress on the board.
//
// It also asks the person before a merge, and keeps a task from being done before its item is verified.
//
// Before a change (PreToolUse) it decides; after a call to a board tool (PostToolUse) it notes what the board
// answered. It acts only in folders turned on with `askflow work on`, and the worktrees of their repositories.
// There, a fault in the check refuses the change, with the reason; anywhere else it never gets in the way.
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { projectLedger } from "./assist.mjs";
import { createLedger } from "./engine.mjs";
import { moveTask, parseBoardFile } from "./board.mjs";
import { CONFIG, resolveLedger } from "./resolve.mjs";
import { EVIDENCE_HOURS, asksDone, isBoardServer, isMergeTool, isReadTool, pushesTo, unfinished, isExempt, isState, itemsInBranch, readBoardAnswer, readCommand, workProblem } from "./workgate.mjs";

export const WORK_TIMEOUT = 10;              // seconds the agent waits for the control
const KEEP_MS = EVIDENCE_HOURS * 3_600_000, MAX_TASKS = 2000;

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const within = (p, root) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
// Written aside and renamed, so a reader never sees half a file.
const replace = (file, text, mode) => { mkdirSync(dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}-${Date.now()}.tmp`; writeFileSync(tmp, text, mode ? { mode } : {}); renameSync(tmp, file); };
const git = (cwd, args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 4000, maxBuffer: 1 << 26 }); return r.status === 0 ? r.stdout.replace(/\n$/, "") : null; };

// ── Where it is on ──────────────────────────────────────────────────────────────────────────────────────
const settingsFile = (home) => join(home, "settings.json");
export const workFolders = (home) => { const f = readJson(settingsFile(home), {})?.work?.folders; return Array.isArray(f) ? f.filter((x) => typeof x === "string") : []; };
export const setWork = (home, dir, on) => {
  const file = settingsFile(home);
  let s = {};
  if (existsSync(file)) { try { s = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error(`${file} is not valid JSON: fix it first; nothing was changed.`); } }
  const target = real(dir);
  const folders = (Array.isArray(s?.work?.folders) ? s.work.folders : []).filter((f) => real(f) !== target);
  if (on) folders.push(target);
  s.work = { ...(s.work ?? {}), folders };
  replace(file, JSON.stringify(s, null, 2) + "\n");
  return folders;
};
// Folders where the person lets the agent merge without asking each time. Kept with the person's settings,
// never in the project's configuration, which the agent can edit.
const mergeFolders = (home) => { const f = readJson(settingsFile(home), {})?.work?.merges; return Array.isArray(f) ? f.filter((x) => typeof x === "string") : []; };
export const setMerges = (home, dir, free) => {
  const file = settingsFile(home);
  let s = {};
  if (existsSync(file)) { try { s = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error(`${file} is not valid JSON: fix it first; nothing was changed.`); } }
  const target = real(dir);
  s.work = { ...(s.work ?? {}), merges: [...mergeFolders(home).filter((f) => real(f) !== target), ...(free ? [target] : [])] };
  replace(file, JSON.stringify(s, null, 2) + "\n");
};
const mainCheckout = (dir) => { const d = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]); return d ? real(dirname(d)) : null; };
// On in the folder, the folders inside it, and any worktree of a repository that is in it.
const covers = (list, dir) => {
  const folders = list.map(real);
  if (!folders.length || !dir) return false;
  const on = (d) => !!d && folders.some((f) => within(d, f));
  return on(real(dir)) || on(mainCheckout(dir));
};
export const isWorkOn = (dir, home) => covers(workFolders(home), dir);
export const mergesAllowed = (dir, home) => covers(mergeFolders(home), dir);

// ── What is being worked on, per working copy and branch ────────────────────────────────────────────────
// `root` is the top of the working copy (each worktree is its own), or the folder itself without git.
export const copyOf = (dir) => {
  const top = git(dir, ["rev-parse", "--show-toplevel"]);
  return { root: top ? real(top) : null, branch: top ? git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]) ?? "(no branch)" : "" };
};
const startFile = (home, root) => join(home, "work", `start-${hash(root)}.json`);
const setStart = (home, copy, items, now) => replace(startFile(home, copy.root), JSON.stringify({ root: copy.root, branch: copy.branch, items, at: now }) + "\n", 0o600);
const itemsOn = (home, copy, ledger, items) => {
  const s = readJson(startFile(home, copy.root), null);
  return s && s.branch === copy.branch && Array.isArray(s.items) ? s.items : itemsInBranch(copy.branch, ledger.config.idPrefix, items);
};

// ── What the board tool has answered ────────────────────────────────────────────────────────────────────
const seenFile = (home, dir) => join(home, "work", `board-${hash(real(dir))}.json`);
const readSeen = (home, dir) => { const s = readJson(seenFile(home, dir), {}); return { tasks: s?.tasks ?? [], sprints: s?.sprints ?? [] }; };
const note = (home, dir, { tasks, sprints }, now) => {
  const old = readSeen(home, dir);
  const merge = (before, added) => [...before.filter((x) => now - x.at <= KEEP_MS && !added.some((y) => y.ids.some((i) => x.ids.includes(i)))), ...added.map((x) => ({ ...x, at: now }))].slice(-MAX_TASKS);
  replace(seenFile(home, dir), JSON.stringify({ tasks: merge(old.tasks, tasks), sprints: merge(old.sprints, sprints) }) + "\n", 0o600);
};

// ── The check ───────────────────────────────────────────────────────────────────────────────────────────
const projectRoot = ({ dir, config }, copy) => copy.root ?? (config.project.root || (basename(dir) === ".askflow" ? dirname(dir) : dir));
const boardPath = ({ dir, config }) => resolve(config.project.root || (basename(dir) === ".askflow" ? dirname(dir) : dir), config.board.file);

// The items started here and what is missing for each. A Markdown board is askflow's to keep, so a task that
// only has to be moved is moved here: → { ids, problems, moved }.
export const checkWork = ({ ledger, copy, home, now = Date.now(), ids, dryRun = false }) => {
  const { config, events } = ledger;
  const items = createLedger(config).compute(events);
  const at = { ...copy, root: projectRoot(ledger, copy) };
  ids ??= itemsOn(home, at, ledger, items);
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
    .filter((p) => p !== root && within(p, root) && !skip.some((s) => within(p, s)) && !within(p, join(root, ".git")))
    .map((p) => relative(root, p).split(sep).join("/")).filter((rel) => !isExempt(rel, config.work.exempt));
  if (!code.length || !copy.root) return code;
  const ignored = spawnSync("git", ["check-ignore", "-z", "--stdin"], { cwd: root, encoding: "utf8", input: code.join("\0"), timeout: 4000 });
  const out = new Set((ignored.stdout ?? "").split("\0").filter(Boolean));
  return code.filter((p) => !out.has(p));
};

// The answer for a change to `paths`: null (go on) or the reason to refuse it.
const refusal = (paths, home, now) => {
  const byDir = new Map();
  for (const p of paths) { const d = folderOf(p); byDir.set(d, [...(byDir.get(d) ?? []), p]); }
  for (const [dir, list] of byDir) {
    if (!isWorkOn(dir, home)) continue;
    const ledger = projectLedger(dir, home);
    if (!ledger) continue;
    if (ledger.broken) {
      let at = null;
      try { at = resolveLedger({ cwd: dir, home }); } catch { /* said below */ }
      if (at && list.every((p) => within(join(real(folderOf(p)), relative(folderOf(p), p)), at))) continue; // so it can be fixed
      return `the configuration of this project's ledger is not valid${at ? ` (${join(at, CONFIG)})` : ""}, so the work control cannot run. Run askflow config to see why.`;
    }
    const copy = copyOf(dir);
    const code = codeAmong(list, ledger, copy);
    if (!code.length) continue;
    const r = checkWork({ ledger, copy, home, now });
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
const sameRepo = (a, b) => { const k = (x) => String(x).toLowerCase().replace(/\.git$/, "").split("/").slice(-2).join("/"); return k(a) === k(b); };
const mergeQuestion = (dir, { merge, push }, home) => {
  let at = isWorkOn(dir, home) ? dir : null;
  if (merge?.repo) { // it names a repository: that one's project decides, wherever the command runs
    const own = at ? ledgerConfig(at, home)?.project.repo : "";
    if (!at || (own && !sameRepo(own, merge.repo))) at = workFolders(home).find((f) => { const r = existsSync(f) && ledgerConfig(f, home)?.project.repo; return r && sameRepo(r, merge.repo); }) ?? null;
  }
  const config = at ? ledgerConfig(at, home) : null;
  if (!config || mergesAllowed(at, home)) return null;
  const who = config.project.mergeAuthority ? ` (${config.project.mergeAuthority})` : "";
  if (merge) return `askflow: merge ${merge.pr ? `pull request ${merge.pr}` : "a pull request"}${merge.repo ? ` of ${merge.repo}` : ""}? It needs the order of whoever decides merges in this project${who}.`;
  const to = pushesTo(push, copyOf(dir).branch, [...new Set([config.project.integrationBranch, "main", "master"])]);
  return to.length ? `askflow: push straight to ${to.join(", ")}? It puts the work in without a pull request, so it needs the order of whoever decides merges in this project${who}.` : null;
};

// ── Done on the board: only after verification ──────────────────────────────────────────────────────────
const NOT_DONE = (task, ids) => `${task} cannot be done on the board yet: ${ids.slice(0, 8).join(", ")}${ids.length > 8 ? ` and ${ids.length - 8} more` : ""} ${ids.length > 1 ? "are" : "is"} not verified in the ledger. Check the criteria and log «verified» with its evidence first (gate 5). If the work moved to another task, link the item to that one.`;
const itemsOf = ({ config, events }) => createLedger(config).compute(events);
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
  if (!/\.(?:md|markdown)$/i.test(path) || !isWorkOn(dir, home)) return null;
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
const beforeMcp = (input, home) => {
  if (!isWorkOn(input.cwd, home)) return "";
  const tool = input.tool_name.split("__").at(-1);
  if (isMergeTool(tool)) {
    const a = input.tool_input ?? {}, pr = String(a.pullNumber ?? a.pull_number ?? a.number ?? a.iid ?? "");
    const q = mergeQuestion(input.cwd, { merge: { pr, repo: a.owner && a.repo ? `${a.owner}/${a.repo}` : "" } }, home);
    return q ? decide("ask", q) : "";
  }
  const board = boardCall(input, home);
  if (!board) return "";
  const ids = asksDone(input.tool_input, board.ledger.config.board.doneStates);
  const left = ids.length ? unfinished(ids, itemsOf(board.ledger)) : [];
  return left.length ? deny(`askflow work control: ${NOT_DONE("The task", left)}`) : "";
};

const CHANGES = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"]);
const before = (input, home, now) => {
  const cwd = input.cwd, args = input.tool_input ?? {};
  const at = (p, base = cwd) => resolve(base, expand(p));
  const say = (r) => (r ? deny(`askflow work control: ${r}\nDo this first, then repeat the change. Do not make it another way.`) : "");
  if (String(input.tool_name).startsWith("mcp__")) return beforeMcp(input, home);
  if (!CHANGES.has(input.tool_name)) return "";
  if (input.tool_name !== "Bash") { const p = args.file_path ?? args.notebook_path; return p ? say(boardEdit(at(p), args, input.tool_name, home) ?? refusal([at(p)], home, now)) : ""; }
  let question = null;
  const { commands, adds } = readCommand(args.command);
  for (const c of commands) {
    const base = c.cwd ? c.cwd.reduce((d, x) => resolve(d, expand(x)), cwd) : null;
    if (c.off && isWorkOn(cwd, home)) return deny("askflow work control: only the person turns it off or lets merges through, from their own terminal (askflow work off, askflow work merges allow). Ask them.");
    const paths = c.writes.filter((w) => base || isAbsolute(w)).map((w) => at(w, base ?? cwd));
    const r = paths.map((p) => boardEdit(p, {}, "Bash", home)).find(Boolean) ?? refusal(paths, home, now);
    if (r) return say(r);
    if (c.merge || c.push) {
      const from = !base || c.push?.dir === null ? cwd : c.push ? at(c.push.dir, base) : base;
      question ??= mergeQuestion(existsSync(from) ? from : cwd, c, home);
    }
    if (!c.commit) continue;
    const dir = c.commit.dir === null || !base ? cwd : at(c.commit.dir, base);
    const top = existsSync(dir) ? copyOf(dir).root : null;
    if (!top || !isWorkOn(dir, home) || git(dir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])) continue; // a merge brings work already done
    const names = [git(top, ["diff", "--cached", "--name-only", "-z"]), ...(c.commit.all || adds ? [git(top, ["diff", "--name-only", "-z"])] : []), ...(adds ? [git(top, ["ls-files", "--others", "--exclude-standard", "-z"])] : [])];
    const files = [...new Set(names.flatMap((n) => (n ?? "").split("\0")).filter(Boolean))].map((f) => join(top, f));
    const no = files.length ? commitRefusal(files, top, home, now) : null;
    if (no) return say(no);
  }
  return question ? decide("ask", question) : "";
};
// A commit is one change, however many folders it touches.
const commitRefusal = (files, top, home, now) => {
  const ledger = projectLedger(top, home);
  if (!ledger || ledger.broken) return refusal(files.slice(0, 1), home, now);
  const code = codeAmong(files, ledger, copyOf(top));
  return code.length ? refusal([join(top, code[0])], home, now) : null;
};

const after = (input, home, now) => {
  const board = isWorkOn(input.cwd, home) ? boardCall(input, home) : null;
  if (!board) return "";
  const { ledger, tool } = board;
  const answer = readBoardAnswer(tool, input.tool_response);
  if (answer.tasks.length || answer.sprints.length) note(home, ledger.dir, answer, now);
  // A call can name the state in a way that cannot be read before it runs (an identifier): the answer tells.
  if (isReadTool(tool)) return "";
  const done = answer.tasks.filter((t) => isState(t.state, ledger.config.board.doneStates)).flatMap((t) => t.ids);
  const left = done.length ? unfinished(done, itemsOf(ledger)) : [];
  return left.length ? JSON.stringify({ decision: "block", reason: `askflow work control: the board has just put a task in done, but ${NOT_DONE("the task", left)} Put it back in the state it had.` }) + "\n" : "";
};

// One hook call in, the agent's answer out ("" = nothing to say).
export const runWork = ({ raw, home, now = Date.now() }) => {
  if (!workFolders(home).length) return "";
  const input = JSON.parse(raw);
  if (typeof input?.cwd !== "string") return "";
  if (input.hook_event_name === "PostToolUse") { try { return after(input, home, now); } catch { return ""; /* not noted: the next change says what is missing */ } }
  try { return before(input, home, now); } catch (x) {
    if (!isWorkOn(input.cwd, home)) return "";
    return deny(`askflow work control: the check failed, so the change was refused (${x.message}). Tell the person; they can turn it off from their terminal: askflow work off`);
  }
};
