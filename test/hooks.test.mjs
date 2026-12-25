// The security check as a hook: the wrapper script, the runner, the installer and the remover.
// Every test uses temporary folders for ASKFLOW_HOME and ASKFLOW_CLAUDE_HOME: nothing touches the real ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, readdirSync, statSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withOurs, withoutOurs } from "../src/remove-hooks.mjs";
import { guardScript, compareVersions } from "../src/hooks.mjs";
import { SECRETS, iban } from "./fixtures/secrets.mjs";

const BIN = fileURLToPath(new URL("../bin/askflow.mjs", import.meta.url));
const world = () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), "askflow-")));
  const w = { t, root: join(t, "proj"), home: join(t, "home"), claude: join(t, "claude"), bin: join(t, "bin") };
  for (const d of Object.values(w)) mkdirSync(d, { recursive: true });
  // A fake `claude` so the installer can read a version without running the real one.
  w.fakeClaude = (version) => { const f = join(w.bin, "claude"); writeFileSync(f, `#!/bin/sh\necho "${version} (Claude Code)"\n`); chmodSync(f, 0o755); return f; };
  return w;
};
const env = (w, extra = {}) => ({ ...process.env, ASKFLOW_HOME: w.home, ASKFLOW_CLAUDE_HOME: w.claude, ASKFLOW_TODAY: "2026-12-23", ASKFLOW_LEDGER: "",
  ASKFLOW_CLAUDE_BIN: join(w.bin, "claude"), ...extra });
const run = (w, args, extra) => spawnSync("node", [BIN, ...args], { cwd: w.root, encoding: "utf8", env: env(w, extra) });
const settingsFile = (w) => join(w.claude, "settings.json");
const readSettingsJson = (w) => JSON.parse(readFileSync(settingsFile(w), "utf8"));
const guardSh = (w) => join(w.home, "hooks", "guard.sh");
const hookInput = (w, prompt, extra = {}) => JSON.stringify({ session_id: "s1", cwd: w.root, hook_event_name: "UserPromptSubmit", prompt, ...extra });
const runGuard = (w, prompt, extra = {}, script = guardSh(w), envExtra = {}) => {
  const r = spawnSync("sh", [script, "claude"], { cwd: w.root, encoding: "utf8", input: hookInput(w, prompt, extra), env: env(w, envExtra) });
  return { ...r, json: r.stdout.trim() ? JSON.parse(r.stdout) : null };
};
const installed = (w, version = "2.1.353") => { w.fakeClaude(version); const r = run(w, ["install", "--hooks", "--yes"]); assert.equal(r.status, 0, r.stderr); return r; };
const FOREIGN = { type: "command", command: "/opt/other-tool/on-prompt.sh", timeout: 3 };
const ours = (s) => (s.hooks?.UserPromptSubmit ?? []).flatMap((g) => g.hooks).filter((h) => h.command.includes("guard.sh"));

// ── Settings: add and remove only our own entries (C8) ──────────────────────────────────────────────────
test("adding our hook keeps every other setting and hook, and adding it twice changes nothing", () => {
  const before = { model: "x", hooks: { UserPromptSubmit: [{ hooks: [FOREIGN] }], Stop: [{ hooks: [FOREIGN] }] } };
  const handler = { type: "command", command: "sh '/h/hooks/guard.sh' claude", timeout: 5, onFailure: "block" };
  const M = "sh '/h/hooks/guard.sh'";
  const once = withOurs(before, "UserPromptSubmit", handler, M);
  assert.deepEqual(once.hooks.UserPromptSubmit[0], { hooks: [FOREIGN] });
  assert.deepEqual(once.hooks.UserPromptSubmit[1], { hooks: [handler] });
  assert.deepEqual(once.hooks.Stop, before.hooks.Stop);
  assert.equal(once.model, "x");
  assert.deepEqual(withOurs(once, "UserPromptSubmit", handler, M), once);
  const moved = withOurs(once, "UserPromptSubmit", { ...handler, timeout: 4 }, M);
  assert.equal(moved.hooks.UserPromptSubmit.flatMap((g) => g.hooks).filter((h) => h.command.includes("guard.sh")).length, 1, "replaced, not duplicated");
  assert.deepEqual(withoutOurs(once, M), before);
  assert.deepEqual(withoutOurs({ hooks: { UserPromptSubmit: [{ hooks: [handler] }] } }, M), {}, "empty lists and objects we leave are removed");
});

test("version comparison", () => {
  assert.equal(compareVersions("2.1.295", "2.1.295"), 0);
  assert.ok(compareVersions("2.1.300", "2.1.295") > 0);
  assert.ok(compareVersions("2.0.999", "2.1.295") < 0);
  assert.ok(compareVersions("10.0.0", "9.9.9") > 0);
});

// ── Installer (C8) ──────────────────────────────────────────────────────────────────────────────────────
test("install --hooks shows the change, keeps a backup and foreign hooks, records absolute paths, and is idempotent", () => {
  const w = world();
  writeFileSync(settingsFile(w), JSON.stringify({ theme: "dark", hooks: { UserPromptSubmit: [{ hooks: [FOREIGN] }] } }, null, 2) + "\n");
  w.fakeClaude("2.1.353");
  const dry = run(w, ["install", "--hooks", "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^\+.*guard\.sh/m, "the diff shows the added line");
  assert.ok(!existsSync(guardSh(w)), "a dry run writes nothing");
  const refused = run(w, ["install", "--hooks"]);
  assert.notEqual(refused.status, 0, "without a terminal it needs --yes");
  assert.match(refused.stderr, /--yes/);
  const r = installed(w);
  assert.match(r.stdout, /settings\.json\.bak-askflow-2026-12-23/);
  const s = readSettingsJson(w);
  assert.equal(s.theme, "dark");
  assert.deepEqual(s.hooks.UserPromptSubmit[0], { hooks: [FOREIGN] });
  const [h] = ours(s);
  assert.equal(h.timeout, 5);
  assert.equal(h.onFailure, "block");
  const script = readFileSync(guardSh(w), "utf8");
  assert.ok(script.includes(`NODE='${process.execPath}'`), "absolute Node path");
  assert.ok(script.includes(`ASKFLOW='${realpathSync(BIN)}'`), "absolute askflow path");
  assert.equal(statSync(join(w.claude, "settings.json.bak-askflow-2026-12-23")).isFile(), true);
  const again = run(w, ["install", "--hooks", "--yes"]);
  assert.match(again.stdout, /already up to date/i);
  assert.equal(ours(readSettingsJson(w)).length, 1);
});

test("install --hooks refuses a settings file that is not valid JSON and changes nothing", () => {
  const w = world();
  writeFileSync(settingsFile(w), "{ broken");
  w.fakeClaude("2.1.353");
  const r = run(w, ["install", "--hooks", "--yes"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not valid JSON/);
  assert.equal(readFileSync(settingsFile(w), "utf8"), "{ broken");
});

test("install --hooks warns that a failure would let the message through on Claude Code before 2.1.295", () => {
  const w = world();
  w.fakeClaude("2.1.200");
  const r = run(w, ["install", "--hooks", "--yes"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /2\.1\.200.*2\.1\.295/s);
  assert.match(r.stdout, /let the message through/);
  const unknown = world();
  const u = run(unknown, ["install", "--hooks", "--yes"]); // no claude at all
  assert.match(u.stdout, /could not read the Claude Code version/i);
});

test("uninstall --hooks removes only askflow's entries and files", () => {
  const w = world();
  writeFileSync(settingsFile(w), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [FOREIGN] }] } }));
  installed(w);
  const r = run(w, ["uninstall", "--hooks", "--yes"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readSettingsJson(w), { hooks: { UserPromptSubmit: [{ hooks: [FOREIGN] }] } });
  assert.ok(!existsSync(guardSh(w)));
  assert.match(run(w, ["uninstall", "--hooks", "--yes"]).stdout, /nothing to remove/i);
});

test("the hooks can be removed with Node alone, without askflow", () => {
  const w = world();
  writeFileSync(settingsFile(w), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [FOREIGN] }] } }));
  installed(w);
  const remover = join(w.home, "hooks", "remove-hooks.mjs");
  assert.doesNotMatch(readFileSync(remover, "utf8"), /from ["'](?!node:)/, "imports nothing but Node's own modules");
  const r = spawnSync("node", [remover], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readSettingsJson(w), { hooks: { UserPromptSubmit: [{ hooks: [FOREIGN] }] } });
  assert.ok(!existsSync(guardSh(w)));
});

// ── The hook at work ────────────────────────────────────────────────────────────────────────────────────
test("a message with a secret is blocked with type and place, a redacted copy and a code; the value is nowhere (C20, C21, case 22)", () => {
  const w = world();
  installed(w);
  const token = SECRETS.github();
  const r = runGuard(w, `failing log:\nINFO start\nDEBUG token=${token}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.decision, "block");
  assert.equal(r.json.hookSpecificOutput.suppressOriginalPrompt, true);
  assert.match(r.json.reason, /token \(GitHub\) at line 3, column 13/);
  assert.match(r.json.reason, /askflow:allow [A-Z0-9]{6,}/);
  assert.match(r.json.reason, /background agent/, "says where a blocked agent result went");
  const copies = readdirSync(join(w.home, "blocked"));
  assert.equal(copies.length, 1);
  const copy = join(w.home, "blocked", copies[0]);
  assert.match(readFileSync(copy, "utf8"), /DEBUG token=\[SECRET_1\]/);
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.ok(r.json.reason.includes(copy));
  for (const f of [copy, join(w.home, "guard-log.jsonl"), join(w.home, "guard-state.json")]) assert.ok(!readFileSync(f, "utf8").includes(token), f);
  assert.ok(!r.stdout.includes(token) && !r.stderr.includes(token));
});

test("the allow code lets that exact message through once, then the check applies again (case 26)", () => {
  const w = world();
  installed(w);
  const msg = `Test refund to ${iban("ES")}`;
  const code = /askflow:allow ([A-Z0-9]+)/.exec(runGuard(w, msg).json.reason)[1];
  const ok = runGuard(w, `askflow:allow ${code}\n${msg}`);
  assert.equal(ok.status, 0);
  assert.notEqual(ok.json?.decision, "block");
  assert.match(ok.json.hookSpecificOutput.additionalContext, /authorised.*IBAN/s);
  assert.equal(runGuard(w, `askflow:allow ${code}\n${msg}`).json.decision, "block");
  const log = readFileSync(join(w.home, "guard-log.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(log.map((e) => e.action), ["blocked", "allowed", "blocked"]);
  assert.deepEqual(log[1].types, ["iban"]);
});

test("a clean message passes untouched and fast (C2)", () => {
  const w = world();
  installed(w);
  const t = performance.now();
  const r = runGuard(w, "add a PDF export to the monthly report");
  const ms = performance.now() - t;
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.ok(ms < 500, `${ms.toFixed(0)} ms`);
});

test("a background agent's result is checked too, and a block says where its content went", () => {
  const w = world();
  installed(w);
  const r = runGuard(w, `Agent finished. Found config: ${SECRETS.aws()}`, { agent_id: "a1", agent_type: "general-purpose" });
  assert.equal(r.json.decision, "block");
  assert.match(r.json.reason, /background agent or another session/);
  assert.match(r.json.reason, /\/blocked\//);
});

test("emails and phones pass with a request not to copy them; attachments are said to be unchecked", () => {
  const w = world();
  installed(w);
  const r = runGuard(w, "mail sam@example.com the report", { attachments: [{ type: "image", media_type: "image/png" }] });
  assert.notEqual(r.json.decision, "block");
  assert.match(r.json.hookSpecificOutput.additionalContext, /email address.*not copy/s);
  assert.match(r.json.systemMessage, /attach/i);
});

test("a project can make contacts block; a broken config keeps the defaults and is reported once (case 16)", () => {
  const w = world();
  installed(w);
  mkdirSync(join(w.root, ".askflow"));
  writeFileSync(join(w.root, ".askflow", "askflow.config.json"), JSON.stringify({ name: "P", guard: { contacts: "block" } }));
  assert.equal(runGuard(w, "mail sam@example.com").json.decision, "block");
  writeFileSync(join(w.root, ".askflow", "askflow.config.json"), "{ broken");
  const first = runGuard(w, `key ${SECRETS.stripe()}`);
  assert.equal(first.json.decision, "block", "secrets are still blocked");
  assert.match(first.json.reason, /configuration.*not valid.*defaults/s, "the note travels with the first answer the user sees");
  assert.equal(runGuard(w, "hello").stdout, "", "reported once");
  writeFileSync(join(w.root, ".askflow", "askflow.config.json"), "{ broken again");
  assert.match(runGuard(w, "hello").json.systemMessage, /configuration.*not valid.*defaults/s, "a new breakage is reported again");
});

// ── When the check itself cannot run ────────────────────────────────────────────────────────────────────
const brokenScript = (w, { node = process.execPath, bin = BIN }) => {
  const f = join(w.t, "guard-test.sh");
  writeFileSync(f, guardScript({ node, bin, home: w.home, settingsFiles: [settingsFile(w)] }));
  return f;
};

test("a missing Node blocks with an explanation that tells it apart from a missing askflow", () => {
  const w = world();
  const r = runGuard(w, "hello", {}, brokenScript(w, { node: "/nowhere/node" }));
  assert.equal(r.status, 0);
  assert.equal(r.json.decision, "block");
  assert.equal(r.json.hookSpecificOutput.suppressOriginalPrompt, true);
  assert.match(r.json.reason, /Node is not at \/nowhere\/node/);
  assert.match(r.json.reason, /different environment/);
  assert.match(r.json.reason, /remove-hooks\.mjs/);
});

test("a missing askflow blocks with its own explanation and how to remove the hook without it", () => {
  const w = world();
  const r = runGuard(w, "hello", {}, brokenScript(w, { bin: "/nowhere/askflow.mjs" }));
  assert.equal(r.json.decision, "block");
  assert.match(r.json.reason, /askflow is not at \/nowhere\/askflow\.mjs/);
  assert.match(r.json.reason, /uninstalled/);
  assert.match(r.json.reason, /node .*remove-hooks\.mjs/);
  assert.ok(r.json.reason.includes(settingsFile(w)), "names the settings file to edit by hand");
});

test("a crash of the check blocks the message (fails closed, C1)", () => {
  const w = world();
  installed(w);
  const r = spawnSync("sh", [guardSh(w), "claude"], { cwd: w.root, encoding: "utf8", input: "this is not json", env: env(w) });
  assert.equal(r.status, 0);
  const json = JSON.parse(r.stdout);
  assert.equal(json.decision, "block");
  assert.match(json.reason, /failed/);
});

// ── The ledger is checked too (C21) ─────────────────────────────────────────────────────────────────────
test("askflow log refuses an event that carries a secret and does not repeat it", () => {
  const w = world();
  assert.equal(run(w, ["init", "--yes", "--name", "P"]).status, 0);
  const token = SECRETS.slack();
  const r = run(w, ["log", JSON.stringify({ type: "opened", title: "T", goal: `use ${token}`, origin: "owner", mode: "preserve", protection: "unit", surface: [], verify: false, criteria: ["c"] })]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /token \(Slack\)/);
  assert.ok(!r.stderr.includes(token));
  assert.equal(readFileSync(join(w.root, ".askflow", "events.jsonl"), "utf8"), "");
});

// ── Measuring wrong blocks on a sample (C22 is measured by the user, on their own prompts) ──────────────
test("guard sample reports how many prompts of a folder would be blocked, by type, never the values", () => {
  const w = world();
  const dir = join(w.t, "sample");
  mkdirSync(dir);
  const token = SECRETS.github();
  writeFileSync(join(dir, "a.txt"), "add a PDF export");
  writeFileSync(join(dir, "b.md"), `use ${token}`);
  writeFileSync(join(dir, "c.jsonl"), [JSON.stringify({ prompt: "fix the login" }), JSON.stringify({ prompt: `IBAN ${iban("ES")}` })].join("\n"));
  const r = run(w, ["guard", "sample", dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /4 prompts · 2 would be blocked \(50\.0%\)/);
  assert.match(r.stdout, /github: 1/);
  assert.match(r.stdout, /b\.md.*token \(GitHub\) at line 1, column 5/);
  assert.match(r.stdout, /c\.jsonl:2/);
  assert.ok(!r.stdout.includes(token));
});

test("a too-long message, such as a huge agent result, is blocked with a notice that it was not kept", () => {
  const w = world();
  installed(w);
  const r = runGuard(w, "y".repeat(3_000_001));
  assert.equal(r.json.decision, "block");
  assert.match(r.json.reason, /not saved/);
  assert.match(r.json.reason, /background agent.*file/s);
});

test("an unreadable list of confidential terms blocks with an explanation instead of dropping the list", () => {
  const w = world();
  installed(w);
  writeFileSync(join(w.home, "settings.json"), '{ "guard": { "terms": [ { "term": "Project Falcon" }, ] } }');
  const r = runGuard(w, "notes on Project Falcon");
  assert.equal(r.json.decision, "block");
  assert.match(r.json.reason, /settings\.json.*not valid/s);
  writeFileSync(join(w.home, "settings.json"), JSON.stringify({ guard: { terms: "Project Falcon" } }));
  assert.match(runGuard(w, "hello").json.reason, /terms.*list/s);
});

test("the redacted copy's name does not carry the code, and old folders in blocked/ do not break the check", () => {
  const w = world();
  installed(w);
  const r = runGuard(w, `key ${SECRETS.stripe()}`);
  const code = /askflow:allow ([A-Z0-9]+)/.exec(r.json.reason)[1];
  assert.ok(!readdirSync(join(w.home, "blocked")).some((f) => f.includes(code)));
  assert.ok(!readFileSync(join(w.home, "guard-state.json"), "utf8").includes(code));
  mkdirSync(join(w.home, "blocked", "old-dir"));
  assert.equal(runGuard(w, "hello").status, 0);
});

test("install refuses settings with an unexpected hooks shape, and paths with control characters", () => {
  const w = world();
  w.fakeClaude("2.1.353");
  writeFileSync(settingsFile(w), JSON.stringify({ hooks: [] }));
  const r = run(w, ["install", "--hooks", "--yes"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /hooks.*not an object/);
  const odd = world();
  odd.fakeClaude("2.1.353");
  const t = run(odd, ["install", "--hooks", "--yes"], { ASKFLOW_HOME: join(odd.t, "tab\there") });
  assert.notEqual(t.status, 0);
  assert.match(t.stderr, /control character/);
});

test("only askflow's exact hook command is ours: a user's own wrapper that calls guard.sh is kept", () => {
  const w = world();
  installed(w);
  const s = readSettingsJson(w);
  const mine = { type: "command", command: `my-wrapper && sh '${guardSh(w)}' claude` };
  s.hooks.UserPromptSubmit.push({ hooks: [mine] });
  writeFileSync(settingsFile(w), JSON.stringify(s));
  assert.equal(run(w, ["uninstall", "--hooks", "--yes"]).status, 0);
  assert.deepEqual(readSettingsJson(w).hooks.UserPromptSubmit, [{ hooks: [mine] }]);
});

test("reinstalling with another askflow home replaces the old guard hook instead of adding a second", () => {
  const w = world();
  installed(w);
  w.fakeClaude("2.1.353");
  assert.equal(run(w, ["install", "--hooks", "--yes"], { ASKFLOW_HOME: join(w.t, "home2") }).status, 0);
  assert.equal(ours(readSettingsJson(w)).length, 1);
});
