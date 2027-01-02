// The security check as an agent hook: the runner that reads the agent's input and answers in its format,
// the wrapper script the agent calls, and installing or removing it in the agent's settings.
//
// Two paths, never mixed: this check fails CLOSED (if it cannot run, the message is blocked with an
// explanation); the gate 0 help (assist.mjs) fails open. The decision itself is in guard.mjs, which is pure.
// The installer puts both hooks in, as separate entries.
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync, statSync, rmSync, chmodSync, appendFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { decide, describe, ALLOW_TTL_MS } from "./guard.mjs";
import { normalize, checkConfig } from "./config.mjs";
import { resolveLedger, CONFIG } from "./resolve.mjs";
import { withOurs, withoutMatching, addGroup, removeInstalled } from "./remove-hooks.mjs";
import { ASSIST_TIMEOUT } from "./assist.mjs";
import { WORK_TIMEOUT, workFolders } from "./work.mjs";

export const GUARD_TIMEOUT = 5;               // seconds the agent waits for the check; a timeout blocks
export const ON_FAILURE_SINCE = "2.1.295";    // first Claude Code that honours "onFailure": "block"
export const WORK_TOOLS = "^(?:Edit|Write|MultiEdit|NotebookEdit|Bash|mcp__.*)$";
const COPY_DAYS = 7, LOG_DAYS = 90, DAY = 86_400_000;
const SOURCE = fileURLToPath(new URL("..", import.meta.url));
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
export const BIN = real(join(SOURCE, "bin", "askflow.mjs"));

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };
const writePrivate = (file, text) => { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, text, { mode: 0o600 }); chmodSync(file, 0o600); };

export const compareVersions = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

export const claudeVersion = () => {
  const r = spawnSync(process.env.ASKFLOW_CLAUDE_BIN || "claude", ["--version"], { encoding: "utf8", timeout: 5000 });
  return /(\d+\.\d+\.\d+)/.exec(r.stdout ?? "")?.[1] ?? null;
};

// ── The runner ──────────────────────────────────────────────────────────────────────────────────────────
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const rand = () => [...randomBytes(16)].map((b) => ALPHABET[b % 32]).join("");

// What the project asks for (guard.contacts) and, once per broken config, a note saying defaults are used.
const projectGuard = (cwd, home, state) => {
  let dir = null;
  try { dir = cwd ? resolveLedger({ cwd, home }) : null; } catch { dir = null; }
  if (!dir) return { contacts: "warn" };
  const file = join(dir, CONFIG);
  let cfg = null;
  try { cfg = normalize(JSON.parse(readFileSync(file, "utf8"))); if (checkConfig(cfg).length) cfg = null; } catch { cfg = null; }
  if (cfg) return { contacts: cfg.guard.contacts };
  const seen = `${file}@${existsSync(file) ? statSync(file).mtimeMs : 0}`;
  if ((state.warned ?? []).includes(seen)) return { contacts: "warn" };
  return { contacts: "warn", note: `askflow: the configuration at ${file} is not valid, so the security check is using its defaults; the gate 0 help is off until it is fixed.`, seen };
};

// The user's own list of confidential terms is part of the check, so a list that cannot be read blocks
// (with the reason) rather than silently checking without it.
const userTerms = (home) => {
  const file = join(home, "settings.json");
  if (!existsSync(file)) return { terms: [] };
  let s;
  try { s = JSON.parse(readFileSync(file, "utf8")); } catch { return { problem: `${file} is not valid JSON, so your list of confidential terms cannot be read.` }; }
  const terms = s?.guard?.terms ?? [];
  if (!Array.isArray(terms) || terms.some((t) => typeof t?.term !== "string")) return { problem: `«guard.terms» in ${file} must be a list of {"term": "…", "action": "block" | "warn"}.` };
  return { terms };
};

const purge = (home, now) => {
  const dir = join(home, "blocked");
  if (existsSync(dir)) for (const f of readdirSync(dir)) { const p = join(dir, f); const st = statSync(p); if (st.isFile() && now - st.mtimeMs > COPY_DAYS * DAY) rmSync(p, { force: true }); }
  const log = join(home, "guard-log.jsonl");
  if (!existsSync(log)) return;
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
  const kept = lines.filter((l) => { try { return now - Date.parse(JSON.parse(l).date) <= LOG_DAYS * DAY; } catch { return false; } });
  if (kept.length !== lines.length) writePrivate(log, kept.map((l) => l + "\n").join(""));
};

const record = (home, entry) => { const f = join(home, "guard-log.jsonl"); mkdirSync(home, { recursive: true }); appendFileSync(f, JSON.stringify(entry) + "\n", { mode: 0o600 }); };
const unique = (findings) => [...new Set(findings.map((f) => f.type))];
const labels = (findings) => [...new Set(findings.map((f) => f.label))].join(", ");

export const blockMessage = ({ findings, code, copy, agent }) => [
  "askflow blocked this message: it was not sent to the model.",
  "Found:", ...describe(findings.filter((f) => f.action === "block")),
  ...(copy ? [`A copy with those values replaced by marks is in ${copy}: send that instead.`,
    "If the message came from a background agent or another session rather than from you, its content is not lost: that copy keeps it, without the blocked values."]
    : ["The message was not saved, because it could not be checked.",
      "If it came from a background agent or another session, its content is not kept: ask it to write its result to a file and tell you the file's name instead."]),
  ...(code ? ["If this is a false positive, send the same message again with this as its first line:", `askflow:allow ${code}`,
    `The code works once, only for this exact message, for the next ${ALLOW_TTL_MS / 60000} minutes.`] : []),
  ...(agent === "claude" ? ["The text may still be in Claude Code's local history: if a value was a real secret, rotate it."] : []),
].join("\n");

// One message in, the agent's answer out. Throws on input it cannot read: the wrapper then blocks.
export const runGuard = ({ raw, agent = "claude", home, now = Date.now() }) => {
  const input = JSON.parse(raw);
  if (!input || typeof input !== "object") throw new Error("the hook input is not a JSON object");
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  const statePath = join(home, "guard-state.json");
  const state = readJson(statePath, {});
  const project = projectGuard(input.cwd, home, state);
  const own = userTerms(home);
  if (own.problem) {
    record(home, { date: new Date(now).toISOString(), agent, action: "failed", types: ["terms-unreadable"] });
    return render(agent, { block: `askflow blocked this message without checking it: ${own.problem}\nFix that file and send the message again. Nothing was saved.` });
  }
  const r = decide({ prompt, state, now, rand, contacts: project.contacts, terms: own.terms });
  const notes = [];
  if (project.note) { notes.push(project.note); r.state.warned = [...(r.state.warned ?? []), project.seen].slice(-20); }
  writePrivate(statePath, JSON.stringify(r.state));
  purge(home, now);
  const date = new Date(now).toISOString();

  if (r.verdict === "block") {
    let copy = null;
    if (r.redacted !== undefined) { copy = join(home, "blocked", `${date.replace(/[:.]/g, "-")}-${rand().slice(0, 6).toLowerCase()}.txt`); writePrivate(copy, r.redacted); }
    record(home, { date, agent, action: "blocked", types: unique(r.findings.filter((f) => f.action === "block")) });
    const reason = [blockMessage({ findings: r.findings, code: r.code, copy, agent }), ...notes].join("\n\n");
    return render(agent, { block: reason });
  }
  const context = [];
  const warned = r.findings.filter((f) => f.action === "warn");
  if (r.verdict === "allowed") {
    const allowed = r.findings.filter((f) => f.action === "block");
    record(home, { date, agent, action: "allowed", types: unique(allowed) });
    context.push(`askflow: the user explicitly authorised this message although it contains: ${labels(allowed)}. Do not copy those values into files, commits, logs or the ledger.`);
  }
  if (warned.length) {
    record(home, { date, agent, action: "warned", types: unique(warned) });
    context.push(`askflow: this message contains ${labels(warned)} (${warned.map((f) => `line ${f.line}, column ${f.column}`).join("; ")}). Do not copy it into files, commits, logs or the ledger.`);
  }
  if (Array.isArray(input.attachments) && input.attachments.length) notes.push(`askflow: ${input.attachments.length} attachment(s) were not checked for secrets; only the text was.`);
  return render(agent, { context: context.join("\n"), message: notes.join("\n") });
};

// The agent's own output format. Only Claude Code for now; other agents come with their adapters.
export const render = (agent, { block, context, message }) => {
  if (agent !== "claude") throw new Error(`no hook adapter for «${agent}»`);
  if (block) return JSON.stringify({ decision: "block", reason: block, hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } }) + "\n";
  if (!context && !message) return "";
  return JSON.stringify({ ...(context ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } } : {}), ...(message ? { systemMessage: message } : {}) }) + "\n";
};

// ── The wrapper the agent calls ─────────────────────────────────────────────────────────────────────────
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// A POSIX shell script with the absolute paths of Node and askflow recorded at install time. If either is
// gone, or the check fails, it blocks the message and says which case it is and how to get out of it.
export const guardScript = ({ node, bin, home, settingsFiles }) => {
  const remover = join(home, "hooks", "remove-hooks.mjs");
  return `#!/bin/sh
# askflow security check: runs before each message reaches the model, and blocks it if it cannot run.
# Written by \`askflow install --hooks\`. Do not edit: run that command again to update it.
# To remove askflow's hooks, even without askflow:  node ${shq(remover)}
NODE=${shq(node)}
ASKFLOW=${shq(bin)}
AGENT="\${1:-claude}"
if [ ! -x "$NODE" ]; then
  why="Node is not at $NODE. Usually Node was upgraded or removed (a version manager such as nvm moves it), or this agent was started from an app with a different environment than your terminal."
elif [ ! -f "$ASKFLOW" ]; then
  why="askflow is not at $ASKFLOW: it was uninstalled, or installed again in another place."
else
  out=$("$NODE" "$ASKFLOW" hook guard --agent "$AGENT")
  status=$?
  if [ "$status" -eq 0 ]; then printf '%s' "$out"; exit 0; fi
  why="The askflow check failed (exit code $status)."
fi
found=$(command -v askflow 2>/dev/null)
if [ -n "$found" ]; then where="askflow on this PATH: $found."; else where="askflow is not on this PATH."; fi
msg="askflow could not check this message, so it was blocked: it was not sent to the model.
$why
$where
To fix it, from a terminal where askflow works: askflow install --hooks (it records the current paths).
To remove askflow's hooks without askflow: node ${remover.replace(/["$`\\]/g, "\\$&")} (any Node 18 or later), or delete from ${settingsFiles.join(" and ").replace(/["$`\\]/g, "\\$&")} the hook whose command mentions guard.sh."
if [ "$AGENT" = "claude" ]; then
  esc=$(printf '%s' "$msg" | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g' | awk 'NR>1{printf "\\\\n"} {printf "%s", $0}')
  printf '{"decision":"block","reason":"%s","hookSpecificOutput":{"hookEventName":"UserPromptSubmit","suppressOriginalPrompt":true}}\\n' "$esc"
  exit 0
fi
printf '%s\\n' "$msg" >&2
exit 2
`;
};

// ── Install and remove ──────────────────────────────────────────────────────────────────────────────────
// A small line diff (longest common subsequence), enough for a settings file.
export const lineDiff = (a, b) => {
  const x = a ? a.replace(/\n$/, "").split("\n") : [], y = b.replace(/\n$/, "").split("\n");
  const L = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { out.push(`  ${x[i]}`); i++; j++; }
    else if (j < y.length && (i === x.length || L[i][j + 1] >= L[i + 1][j])) out.push(`+ ${y[j++]}`);
    else out.push(`- ${x[i++]}`);
  }
  return out.join("\n");
};

const paths = (home, claudeHome) => ({
  settings: join(claudeHome, "settings.json"),
  script: join(home, "hooks", "guard.sh"),
  remover: join(home, "hooks", "remove-hooks.mjs"),
  manifest: join(home, "hooks", "installed.json"),
});

// Plans (and unless dryRun, applies) the Claude Code hook. Returns the diff and the warnings to show.
export const installHooks = ({ claudeHome, home, today, dryRun = false, version = claudeVersion(), node = process.execPath, bin = BIN }) => {
  const p = paths(home, claudeHome);
  for (const [what, path] of [["askflow home", home], ["Claude Code folder", claudeHome], ["Node", node], ["askflow", bin]])
    if (/[\x00-\x1f\x7f]/.test(path)) throw new Error(`The path of the ${what} has a control character (a tab or a line break), which the hook cannot quote safely: ${JSON.stringify(path)}. Nothing was changed.`);
  const beforeText = existsSync(p.settings) ? readFileSync(p.settings, "utf8") : "";
  let before;
  try { before = beforeText.trim() ? JSON.parse(beforeText) : {}; } catch { throw new Error(`${p.settings} is not valid JSON: nothing was changed. Fix it, then run askflow install --hooks again.`); }
  if (before === null || typeof before !== "object" || Array.isArray(before)) throw new Error(`${p.settings} does not hold a JSON object: nothing was changed.`);
  if (before.hooks !== undefined && (before.hooks === null || typeof before.hooks !== "object" || Array.isArray(before.hooks))) throw new Error(`«hooks» in ${p.settings} is not an object: nothing was changed. Fix it by hand first.`);
  for (const event of ["UserPromptSubmit", "SessionStart", "PreToolUse", "PostToolUse"])
    if (before.hooks?.[event] !== undefined && !Array.isArray(before.hooks[event])) throw new Error(`«hooks.${event}» in ${p.settings} is not a list: nothing was changed. Fix it by hand first.`);
  const marker = `sh ${shq(p.script)}`;
  const handler = { type: "command", command: `${marker} claude`, timeout: GUARD_TIMEOUT, onFailure: "block" };
  // The gate 0 help: a separate hook that fails open (no onFailure, a short timeout), so a fault in it never
  // holds a message back. It is installed everywhere but acts only in folders turned on with `askflow assist on`.
  const assistMarker = `${shq(node)} ${shq(bin)} hook assist`;
  const assist = { type: "command", command: `${assistMarker} --agent claude`, timeout: ASSIST_TIMEOUT };
  const assistAgain = { type: "command", command: `${assistMarker} --agent claude --event session-start`, timeout: ASSIST_TIMEOUT };
  // An earlier install (from another askflow home or another Node) wrote the same form of command: replaced too.
  const earlier = (h) => typeof h?.command === "string" && (/^sh '[^']*\/hooks\/guard\.sh' [a-z]+$/.test(h.command) || /^'[^']*' '[^']*\/bin\/askflow\.mjs' hook (?:assist|work)( |$)/.test(h.command));
  let after = withoutMatching(before, earlier);
  after = withOurs(after, "UserPromptSubmit", handler, marker);
  after = addGroup(after, "UserPromptSubmit", { hooks: [assist] });
  after = addGroup(after, "SessionStart", { matcher: "compact|clear", hooks: [assistAgain] });
  // The work control runs on every change and every board call, so it is added only while some folder has it on.
  const workMarker = `${shq(node)} ${shq(bin)} hook work`;
  if (workFolders(home).length) {
    const work = { type: "command", command: `${workMarker} --agent claude`, timeout: WORK_TIMEOUT };
    after = addGroup(after, "PreToolUse", { matcher: WORK_TOOLS, hooks: [work] });
    after = addGroup(after, "PostToolUse", { matcher: "mcp__.*", hooks: [work] });
  }
  const files = {
    [p.script]: guardScript({ node, bin, home, settingsFiles: [p.settings] }),
    [p.remover]: readFileSync(join(SOURCE, "src", "remove-hooks.mjs"), "utf8"),
    [p.manifest]: JSON.stringify({ settingsFiles: [p.settings], markers: [marker, assistMarker, workMarker], files: [p.script, p.remover, p.manifest] }, null, 2) + "\n",
  };
  const settingsChanged = JSON.stringify(after) !== JSON.stringify(before);
  const filesChanged = Object.entries(files).filter(([f, t]) => !existsSync(f) || readFileSync(f, "utf8") !== t).map(([f]) => f);
  const warnings = [];
  if (!version) warnings.push(`askflow could not read the Claude Code version. Claude Code ${ON_FAILURE_SINCE} or later is needed for a failure or timeout of the check to block the message; on an older one it would let the message through unchecked.`);
  else if (compareVersions(version, ON_FAILURE_SINCE) < 0) warnings.push(`Claude Code ${version} is older than ${ON_FAILURE_SINCE}: if the check fails or takes longer than ${GUARD_TIMEOUT} seconds, Claude Code will let the message through unchecked. Update Claude Code to make it block.`);
  const result = { settings: p.settings, diff: settingsChanged ? lineDiff(beforeText.trim() ? JSON.stringify(before, null, 2) : "", JSON.stringify(after, null, 2)) : "", filesChanged, warnings, backup: null, upToDate: !settingsChanged && !filesChanged.length };
  if (dryRun || result.upToDate) return result;
  if (settingsChanged) {
    if (beforeText) {
      let bak = `${p.settings}.bak-askflow-${today}`;
      for (let n = 2; existsSync(bak); n++) bak = `${p.settings}.bak-askflow-${today}-${n}`;
      copyFileSync(p.settings, bak);
      result.backup = bak;
    }
    mkdirSync(claudeHome, { recursive: true });
    writeFileSync(p.settings, JSON.stringify(after, null, 2) + "\n");
  }
  for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(f), { recursive: true, mode: 0o700 }); writeFileSync(f, t); }
  chmodSync(p.script, 0o755);
  return result;
};

export const uninstallHooks = ({ claudeHome, home, today, dryRun = false }) => {
  const p = paths(home, claudeHome);
  if (!existsSync(p.manifest)) return { changed: [], backups: [], removed: [], problems: [], nothing: true };
  const r = removeInstalled(p.manifest, { today, dryRun });
  return { ...r, diff: r.changed.map((c) => `${c.file}\n${lineDiff(c.before, c.after)}`).join("\n\n"), nothing: !r.changed.length && !r.removed.length };
};
