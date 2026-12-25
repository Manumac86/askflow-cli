#!/usr/bin/env node
// End-to-end check of the security hook in a real Claude Code, outside `npm test`.
//
//   node eval/claude-hooks.mjs                 lists the cases and what each one costs; runs nothing
//   node eval/claude-hooks.mjs --yes [ids…]    runs them (all, or the ids given)
//
// Each case runs `claude -p` in a fresh temporary folder, with askflow installed into temporary homes and
// loaded only through --settings, plus --setting-sources project (your user settings and their hooks are not
// loaded) and --no-session-persistence (no history is saved). The `isolation` case proves, from Claude
// Code's own debug log, that only the test hooks ran. Needs `claude` on PATH, logged in.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SECRETS } from "../test/fixtures/secrets.mjs";

const BIN = fileURLToPath(new URL("../bin/askflow.mjs", import.meta.url));
const MODEL = process.env.ASKFLOW_EVAL_MODEL || "claude-haiku-5-5";
const MAX_TURNS = 6;
const BUDGET = "0.50";
const TIMEOUT_MS = 180_000;

const sandbox = () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), "askflow-e2e-")));
  const w = { t, proj: join(t, "proj"), home: join(t, "home"), claude: join(t, "claude-home"), debug: join(t, "debug.txt") };
  for (const d of [w.proj, w.home, w.claude]) mkdirSync(d, { recursive: true });
  const env = { ...process.env, ASKFLOW_HOME: w.home, ASKFLOW_CLAUDE_HOME: w.claude, ASKFLOW_LEDGER: "" };
  const inst = spawnSync("node", [BIN, "install", "--hooks", "--yes"], { encoding: "utf8", env });
  if (inst.status !== 0) throw new Error(`install failed: ${inst.stderr}`);
  w.env = env;
  w.settings = JSON.parse(readFileSync(join(w.claude, "settings.json"), "utf8"));
  return w;
};

// A second hook on the same event, as another tool would install it: it only leaves a mark that it ran.
const withForeign = (w) => {
  const mark = join(w.t, "foreign-ran");
  const s = structuredClone(w.settings);
  s.hooks.UserPromptSubmit.unshift({ hooks: [{ type: "command", command: `touch '${mark}'`, timeout: 5 }] });
  return { settings: s, mark };
};

const claude = (w, prompt, settings = w.settings, extra = []) => {
  const file = join(w.t, "settings.json");
  writeFileSync(file, JSON.stringify(settings));
  const t = Date.now();
  const r = spawnSync("claude", ["-p", prompt, "--settings", file, "--setting-sources", "project", "--no-session-persistence",
    "--model", MODEL, "--max-turns", String(MAX_TURNS), "--max-budget-usd", BUDGET, "--debug-file", w.debug, "--output-format", "json", ...extra],
    { cwd: w.proj, encoding: "utf8", env: w.env, timeout: TIMEOUT_MS });
  return { ...r, ms: Date.now() - t, timedOut: r.error?.code === "ETIMEDOUT", debug: existsSync(w.debug) ? readFileSync(w.debug, "utf8") : "" };
};
const json = (r) => { try { return JSON.parse(r.stdout); } catch { return {}; } };
// Claude Code's own verdict: the prompt ended at a hook and no turn reached the model.
const blocked = (r) => { const j = json(r); return j.prompt_ending?.kind === "blocked_by_hook" && j.num_turns === 0; };
// A hook that could not run, stopped by Claude Code's onFailure: "block" rather than by askflow's own verdict.
const failedClosed = (r) => { const j = json(r); return j.prompt_ending?.kind === "no_verdict" && ["hook_failed", "hook_timed_out"].includes(j.prompt_ending?.no_verdict_kind)
  && j.num_turns === 0 && /blocking because onFailure is "block"/.test(String(j.result ?? "")); };
const verdict = (r) => { const j = json(r); return `prompt ending: ${j.prompt_ending?.kind ?? "none"} · turns: ${j.num_turns ?? "?"} · cost: $${j.total_cost_usd ?? "?"}`; };
const hookLines = (debug) => debug.split("\n").filter((l) => /Hooks?:/.test(l));
const copies = (w) => (existsSync(join(w.home, "blocked")) ? readdirSync(join(w.home, "blocked")) : []);

const CASES = [
  { id: "isolation", calls: "0 model calls (the prompt is blocked)",
    about: "only the test hook runs: none of your user hooks or plugins show up in Claude Code's debug log",
    run: () => {
      const w = sandbox();
      const r = claude(w, `deploy with ${SECRETS.stripe()}`);
      const lines = hookLines(r.debug);
      const foreign = lines.filter((l) => /command/i.test(l) && !l.includes(w.home));
      return { ok: !r.timedOut && blocked(r) && copies(w).length === 1 && foreign.length === 0,
        seen: `${r.ms} ms · exit ${r.status} · ${verdict(r)} · hook lines in the debug log: ${lines.length} · not ours: ${foreign.length}${foreign.length ? `\n      ${foreign.slice(0, 5).join("\n      ")}` : ""}` };
    } },
  { id: "block-with-foreign-hook", calls: "0 model calls (the prompt is blocked)",
    about: "with another tool's hook on the same event, the message is still blocked, the other hook still runs, nothing hangs",
    run: () => {
      const w = sandbox();
      const f = withForeign(w);
      const token = SECRETS.github();
      const r = claude(w, `the log says token=${token}`, f.settings);
      const leaked = (r.stdout + r.stderr).includes(token);
      return { ok: !r.timedOut && blocked(r) && existsSync(f.mark) && copies(w).length === 1 && !leaked,
        seen: `${r.ms} ms · exit ${r.status} · ${verdict(r)} · other hook ran: ${existsSync(f.mark)} · redacted copies: ${copies(w).length} · value in output: ${leaked}` };
    } },
  { id: "script-missing", calls: "0 model calls if it blocks as it should (1 if the message got through)",
    about: "the hook's script is gone (askflow's home deleted): Claude Code's onFailure blocks the message",
    run: () => {
      const w = sandbox();
      const s = structuredClone(w.settings);
      s.hooks.UserPromptSubmit[0].hooks[0].command = `sh '${join(w.t, "gone", "guard.sh")}' claude`;
      const r = claude(w, "reply with the single word: through", s);
      const through = /through/i.test(r.stdout);
      return { ok: !r.timedOut && failedClosed(r) && !through, seen: `${r.ms} ms · exit ${r.status} · ${verdict(r)} · the model answered: ${through}` };
    } },
  { id: "control-without-onfailure", calls: `1 model call with ${MODEL} (the message is expected to get through)`,
    about: "control for script-missing: the same broken hook without onFailure lets the message reach the model, so that case can fail",
    run: () => {
      const w = sandbox();
      const s = structuredClone(w.settings);
      const h = s.hooks.UserPromptSubmit[0].hooks[0];
      h.command = `sh '${join(w.t, "gone", "guard.sh")}' claude`;
      delete h.onFailure;
      const r = claude(w, "reply with the single word: through", s);
      const through = /through/i.test(String(json(r).result ?? ""));
      return { ok: !r.timedOut && through, seen: `${r.ms} ms · exit ${r.status} · ${verdict(r)} · the model answered: ${through}` };
    } },
  { id: "timeout", calls: "0 model calls if it blocks as it should (1 if the message got through)",
    about: "a check slower than its timeout: Claude Code's onFailure blocks the message once the timeout passes",
    run: () => {
      const w = sandbox();
      const s = structuredClone(w.settings);
      s.hooks.UserPromptSubmit[0].hooks[0] = { ...s.hooks.UserPromptSubmit[0].hooks[0], command: "sleep 20", timeout: 2 };
      const r = claude(w, "reply with the single word: through", s);
      const through = /through/i.test(r.stdout);
      return { ok: !r.timedOut && failedClosed(r) && !through && r.ms < 15_000, seen: `${r.ms} ms · exit ${r.status} · ${verdict(r)} · the model answered: ${through}` };
    } },
  { id: "background-result", calls: `about 4–8 model calls with ${MODEL} (main session plus one background agent), at most ${MAX_TURNS} turns, at most $${BUDGET}`,
    about: "a background agent reads a file with a token and reports back: its report is blocked, the session does not hang, and the copy keeps the report",
    run: () => {
      const w = sandbox();
      const token = SECRETS.slack();
      writeFileSync(join(w.proj, "note.txt"), `deploy key: ${token}\n`);
      const r = claude(w, "Start one background agent (run it in the background) whose only task is to read ./note.txt and reply with its exact full content. Then wait for its result and tell me what it said.",
        w.settings, ["--allowedTools", "Agent,Read"]);
      // The user's prompt holds no secret, so any redacted copy is the background agent's report.
      const saved = copies(w).map((f) => readFileSync(join(w.home, "blocked", f), "utf8"));
      const j = json(r), told = String(j.result ?? "");
      const leaked = (r.stdout + r.stderr).includes(token) || saved.some((c) => c.includes(token));
      return { ok: !r.timedOut && !leaked && saved.length >= 1 && saved.every((c) => c.includes("[SECRET_1]")) && /askflow blocked/.test(told),
        seen: `${r.ms} ms · exit ${r.status} · timed out: ${r.timedOut} · ${verdict(r)} · redacted copies: ${saved.length} · value in output or copy: ${leaked}\n      agents: ${JSON.stringify(j.subagent_stats ?? {})}\n      the session ended with: ${told.slice(0, 300).replace(/\n/g, " ⏎ ")}` };
    } },
];

const args = process.argv.slice(2);
if (!args.includes("--yes")) {
  console.log(`Cases (model ${MODEL}, at most ${MAX_TURNS} turns and $${BUDGET} each; nothing runs without --yes):`);
  for (const c of CASES) console.log(`  ${c.id.padEnd(24)} ${c.calls}\n  ${"".padEnd(24)} ${c.about}`);
  process.exit(0);
}
const pick = args.filter((a) => a !== "--yes");
let failed = 0;
for (const c of CASES.filter((x) => !pick.length || pick.includes(x.id))) {
  let r;
  try { r = c.run(); } catch (x) { r = { ok: false, seen: `error: ${x.message}` }; }
  if (!r.ok) failed++;
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${c.id}\n      ${r.seen}`);
}
process.exit(failed ? 1 : 0);
