// The gate 0 help as an agent hook, and its local log. It fails OPEN: whatever goes wrong, the message goes
// through untouched (no output, exit 0), and the agent's own timeout for it is 2 seconds. The security check
// is a separate hook (hooks.mjs) and is never affected by this one.
//
// It acts only in folders where it was turned on (`askflow assist on`), with or without a ledger. It reads
// git and the ledger to give the agent facts, and keeps per session only whether the first message has had
// its help; it never stores the text of a message.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, realpathSync, statSync, renameSync } from "node:fs";
import { dirname, join, resolve, sep, isAbsolute } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { classify, fullContext, signals, HINT, ALLOW_LINE } from "./intake.mjs";
import { scan } from "./guard.mjs";
import { resolveLedger, CONFIG } from "./resolve.mjs";
import { normalize, checkConfig } from "./config.mjs";
import { createLedger, parse } from "./engine.mjs";
import { QUESTION_IDS } from "./templates.mjs";
import { checkToolUse } from "./files.mjs";
import { decideTool } from "./workgate.mjs";

export const ASSIST_TIMEOUT = 2;             // seconds the agent waits for the help; then the message goes on
const GIT_MS = 400, SESSION_DAYS = 7, LOG_DAYS = 90, DAY = 86_400_000;
const DONE = ["verified", "closed"];

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const within = (dir, root) => dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep);
// Written to a temporary file and renamed, so two sessions writing at once never leave a half-written file.
const writePrivate = (file, text) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}-${Date.now()}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
};

// ── Where the help is on ────────────────────────────────────────────────────────────────────────────────
const settingsFile = (home) => join(home, "settings.json");
export const assistFolders = (home) => {
  const s = readJson(settingsFile(home), {});
  return Array.isArray(s?.assist?.folders) ? s.assist.folders.filter((f) => typeof f === "string") : [];
};
export const isAssisted = (cwd, home) => !!cwd && assistFolders(home).some((f) => within(real(cwd), real(f)));
// The folder turned on that holds `cwd` (the innermost one), or null.
export const assistRoot = (cwd, home) => {
  if (!cwd) return null;
  const here = real(cwd);
  return assistFolders(home).map(real).filter((f) => within(here, f)).sort((a, b) => b.length - a.length)[0] ?? null;
};
// Turns the help on or off for a folder (and the folders inside it). Other settings are left as they are.
export const setAssist = (home, dir, on) => {
  const file = settingsFile(home);
  let s = {};
  if (existsSync(file)) { try { s = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error(`${file} is not valid JSON: fix it first; nothing was changed.`); } }
  const target = real(dir);
  const folders = (Array.isArray(s?.assist?.folders) ? s.assist.folders : []).filter((f) => real(f) !== target);
  if (on) folders.push(target);
  s.assist = { ...(s.assist ?? {}), folders };
  mkdirSync(home, { recursive: true });
  writeFileSync(file, JSON.stringify(s, null, 2) + "\n");
  return folders;
};

// ── The facts it gathers (missing ones are left out, never invented) ───────────────────────────────────
const git = (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: GIT_MS });
  return r.status === 0 ? r.stdout.trim() : null;
};
const gitFacts = (cwd) => {
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch === null) return null;
  const status = git(cwd, ["status", "--porcelain"]);
  const log = git(cwd, ["log", "-5", "--format=%h %s"]);
  return { branch, dirty: status ? status.split("\n").filter(Boolean).length : 0, commits: log ? log.split("\n").filter(Boolean) : [] };
};

// The ledger for this folder: { config, events } · null (no ledger) · { broken: true } (its config is bad).
export const projectLedger = (cwd, home) => {
  let dir;
  try { dir = resolveLedger({ cwd, home }); } catch { return { broken: true }; }
  if (!dir) return null;
  let config;
  try { config = normalize(JSON.parse(readFileSync(join(dir, CONFIG), "utf8"))); } catch { return { broken: true }; }
  if (checkConfig(config).length) return { broken: true };
  let events = [];
  try { events = parse(readFileSync(join(dir, "events.jsonl"), "utf8")); } catch { events = []; }
  return { dir, config, events };
};
const openRequests = ({ config, events }) => {
  try {
    const items = createLedger(config).compute(events);
    return [...items.values()].filter((a) => !a.obsolete && !a.backlog && !DONE.includes(a.phase)).map((a) => ({ id: a.id, title: a.title, goal: a.goal }));
  } catch { return []; }
};
// Approved rules: the person's own (settings.json, gate0.rules) and the project's (config, gate0.rules).
// A project rule overrides a personal one with the same id.
export const approvedRules = (home, config) => {
  const mine = readJson(settingsFile(home), {})?.gate0?.rules;
  const byId = new Map();
  for (const r of [...(Array.isArray(mine) ? mine : []), ...(config?.gate0?.rules ?? [])])
    if (r && typeof r.id === "string" && typeof r.text === "string") byId.set(r.id, r);
  return [...byId.values()];
};

// ── The runner ──────────────────────────────────────────────────────────────────────────────────────────
const statePath = (home) => join(home, "assist-state.json");
const loadState = (home, now) => {
  const s = readJson(statePath(home), {});
  const sessions = {};
  for (const [id, v] of Object.entries(s?.sessions ?? {})) if (v && now - (v.at ?? 0) <= SESSION_DAYS * DAY) sessions[id] = v;
  return { sessions };
};

// One hook call in, the agent's answer out ("" = add nothing). Never throws.
//   event "prompt": the message the user is about to send · "session-start": a compaction or a /clear,
//   after which the next message gets the full help again.
export const runAssist = ({ raw, agent = "claude", home, now = Date.now(), event = "prompt", env = process.env }) => {
  try {
    const input = JSON.parse(raw);
    const id = String(input?.session_id ?? "");
    const cwd = typeof input?.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : null;
    if (!cwd || !isAssisted(cwd, home)) return "";
    const state = loadState(home, now);
    if (event === "session-start") {
      if (id && ["compact", "clear"].includes(input.source)) { state.sessions[id] = { ...(state.sessions[id] ?? {}), at: now, again: true }; writePrivate(statePath(home), JSON.stringify(state)); }
      return "";
    }
    const prompt = typeof input.prompt === "string" ? input.prompt : "";
    const seen = state.sessions[id];
    const kind = classify(prompt, { first: !seen || seen.again });
    if (kind === "skip") return "";
    // A message the security check blocks never reaches the model: it gets no help and changes no state.
    // One that starts with an allow code is the check's to decide; if it lets it through, it gets help.
    if (!ALLOW_LINE.test(prompt) && scan(prompt).some((f) => f.action === "block")) return "";
    const ledger = projectLedger(cwd, home);
    if (ledger?.broken) return ""; // the security check reports a broken config, once; the help stays off
    if (kind === "hint") return render(agent, HINT);
    const text = fullContext(prompt, {
      git: gitFacts(cwd),
      ledger: ledger ? { done: ledger.config.done.definition, requests: openRequests(ledger) } : null,
      rules: approvedRules(home, ledger?.config),
      signals: signals(prompt),
      unattended: !!(env.ASKFLOW_UNATTENDED || env.CI),
    });
    const latest = loadState(home, now); // another session may have written since this one read
    latest.sessions[id] = { at: now, again: false };
    writePrivate(statePath(home), JSON.stringify(latest));
    // New work: changes in this session wait for its prompt check (the control below).
    if (id) { const w = loadWork(home, now); w.sessions[id] = { root: assistRoot(cwd, home), at: now }; writePrivate(workPath(home), JSON.stringify(w)); }
    return render(agent, text);
  } catch {
    return "";
  }
};

// The agent's own format. The same text goes to every agent; only this wrapper changes (C7).
export const render = (agent, context) => {
  if (!context) return "";
  if (agent === "claude") return JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } }) + "\n";
  return "";
};

// ── Gate 0's control in code (workgate.mjs decides). Fails OPEN, like the help ─────────────────────────────
// Per session it keeps only that new work is waiting and in which folder; never a message's text.
const workPath = (home) => join(home, "gate0-work.json");
const loadWork = (home, now) => {
  const s = readJson(workPath(home), {});
  const sessions = {};
  for (const [id, v] of Object.entries(s?.sessions ?? {})) if (v && typeof v.root === "string" && now - (v.at ?? 0) <= SESSION_DAYS * DAY) sessions[id] = v;
  return { sessions };
};
// PreToolUse input in, the agent's answer out ("" = say nothing). Never throws.
export const runWorkGate = ({ raw, home, now = Date.now() }) => {
  try {
    const input = JSON.parse(raw);
    const id = String(input?.session_id ?? "");
    const cwd = typeof input?.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : null;
    if (!id || !cwd || !isAssisted(cwd, home)) return "";
    const pending = !!loadWork(home, now).sessions[id];
    const r = decideTool(String(input.tool_name ?? ""), input.tool_input ?? {}, { pending });
    if (r.allow) return "";
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: r.reason } }) + "\n";
  } catch {
    return "";
  }
};
// After a passing prompt check, or a trivial change with its reason: the sessions waiting in this folder
// (the folder turned on that holds `cwd`) can go ahead. Returns how many were waiting.
export const clearWork = ({ home, cwd, now = Date.now() }) => {
  const root = assistRoot(cwd, home);
  if (!root) return 0;
  const w = loadWork(home, now);
  const waiting = Object.keys(w.sessions).filter((id) => w.sessions[id].root === root);
  if (!waiting.length) return 0;
  for (const id of waiting) delete w.sessions[id];
  writePrivate(workPath(home), JSON.stringify(w));
  return waiting.length;
};
export const TRIVIAL_WORDS = 3;

// ── The Preparer's guard on credential files (fails closed: the hook command adds `|| exit 2`) ──────────
const WALK_LIMIT = 200_000, WALK_MS = 2000;   // the hook's own timeout is 5 s, and a timeout refuses
const SKIP = new Set(["node_modules", ".git", ".hg", ".svn"]);
const target = (p) => { try { return realpathSync(p); } catch { return null; } };
// Every file under `dir`, relative to it (a link as { path, target }), or null when there are more than
// WALK_LIMIT or listing takes longer than WALK_MS: the caller then refuses rather than guess.
export const listFiles = (dir, { started = Date.now() } = {}) => {
  const out = [];
  if (!existsSync(dir)) return out;
  if (!statSync(dir).isDirectory()) return [{ path: dir.split(sep).at(-1), target: target(dir) }];
  const stack = [""];
  while (stack.length) {
    if (Date.now() - started > WALK_MS) return null;
    const rel = stack.pop();
    let entries;
    try { entries = readdirSync(join(dir, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name)) stack.push(p); continue; }
      out.push(e.isSymbolicLink() ? { path: p, target: target(join(dir, p)) } : p);
      if (out.length > WALK_LIMIT) return null;
    }
  }
  return out;
};
// PreToolUse input in, the agent's answer out. Throws on input it cannot read: the hook command then denies.
export const runFilesGuard = ({ raw }) => {
  const input = JSON.parse(raw);
  const cwd = typeof input?.cwd === "string" ? input.cwd : process.cwd();
  const tool = String(input?.tool_name ?? "");
  const args = input?.tool_input ?? {};
  const r = checkToolUse(tool, args, { list: (p) => listFiles(resolve(cwd, p)), real: (p) => target(resolve(cwd, String(p ?? ""))) ?? String(p ?? "") });
  if (r.allow) return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: r.reason } }) + "\n";
};

// ── The local log: what kind of work, which template questions were asked and what was picked ─────────
// No text from the user: not the prompt, not the contract, not free answers (they count as «other»); only the
// reason the agent gives for a trivial change. Kept 90 days.
export const LOG = "gate0-log.jsonl";
export const projectId = (root) => createHash("sha256").update(real(root)).digest("hex").slice(0, 12);
const OPTION = /^(?:[a-d]|recommended|other)$/;
export const parseAnswers = (text) => String(text ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((pair) => {
  const [id, opt] = pair.split("=").map((x) => x?.trim() ?? "");
  return { id: QUESTION_IDS.has(id) ? id : "other", option: OPTION.test(opt) ? opt : "other" };
});
const appendLog = (home, entry, now) => {
  const file = join(home, LOG);
  mkdirSync(home, { recursive: true });
  const kept = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).filter((l) => { try { return now - Date.parse(JSON.parse(l).date) <= LOG_DAYS * DAY; } catch { return false; } }) : [];
  writePrivate(file, [...kept, JSON.stringify(entry)].map((l) => l + "\n").join(""));
  return entry;
};
export const logPrompt = ({ home, root, type, answers = [], assumptions = 0, now = Date.now() }) =>
  appendLog(home, { date: new Date(now).toISOString(), project: projectId(root), type: type ?? "none", questions: answers, assumptions }, now);
// A change let through as trivial keeps its reason: the one text this log holds, written by the agent.
export const logTrivial = ({ home, root, reason, now = Date.now() }) =>
  appendLog(home, { date: new Date(now).toISOString(), project: projectId(root), type: "trivial", reason: String(reason).replace(/\s+/g, " ").trim().slice(0, 200) }, now);
