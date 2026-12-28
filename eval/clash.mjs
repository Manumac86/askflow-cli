#!/usr/bin/env node
// The spec-clash cases (test/cases/clash.mjs) against a real comparer: one `askflow clash` per case, each in a
// fresh temporary ledger. Not part of `npm test`: it uses your account.
//
//   node eval/clash.mjs           lists the cases and what they cost; runs nothing
//   node eval/clash.mjs --yes     runs every case once
//   ASKFLOW_EVAL_MODEL            the comparer's model (default below)
//   ASKFLOW_EVAL_COMMAND          the comparer command (default: claude); the tests point it at a fake
//
// It measures how many planted clashes are found and how many compatible pairs are flagged. A doubt also stops
// the gate, so both a strict count (clash only) and a loose one (clash or doubt) are given. Twelve pairs are a
// small sample: one run is not a guarantee.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CLASH_CASES, ZONES } from "../test/cases/clash.mjs";
import { COMPARER_MAX_TURNS } from "../src/comparer.mjs";

const BIN = fileURLToPath(new URL("../bin/askflow.mjs", import.meta.url));
const MODEL = process.env.ASKFLOW_EVAL_MODEL || "claude-sonnet-5-5";
const COMMAND = process.env.ASKFLOW_EVAL_COMMAND || "claude";
const BUDGET = 0.25;

const ask = (a, origin) => ({ type: "opened", title: a.title, goal: a.title, origin, mode: "preserve", protection: "unit",
  surface: a.surface, verify: origin === "client", criteria: a.criteria });

const runCase = (c) => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), "askflow-clasheval-")));
  const w = { root: join(t, "proj"), home: join(t, "home"), claude: join(t, "claude") };
  for (const d of Object.values(w)) mkdirSync(d, { recursive: true });
  const run = (...args) => spawnSync("node", [BIN, ...args], { cwd: w.root, encoding: "utf8", timeout: 400_000,
    env: { ...process.env, ASKFLOW_HOME: w.home, ASKFLOW_LEDGER: "", ASKFLOW_CLAUDE_HOME: w.claude } });
  if (run("init", "--yes", "--name", "Eval", "--store", "project").status !== 0) throw new Error(`${c.id}: init failed`);
  const file = join(w.root, ".askflow", "askflow.config.json");
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  cfg.clash = { ...cfg.clash, mode: "warn", zones: ZONES, command: COMMAND, model: MODEL, budget: BUDGET };
  writeFileSync(file, JSON.stringify(cfg, null, 2));
  const origin = c.client ? "client" : "owner";
  for (const a of [c.other, c.request]) { const r = run("log", JSON.stringify(ask(a, origin))); if (r.status !== 0) throw new Error(`${c.id}: log failed: ${r.stderr}`); }
  const r = run("clash", "A-0002");
  const events = readFileSync(join(w.root, ".askflow", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const e = events.at(-1);
  const result = e?.type === "compared" ? (e.results["A-0001"] ?? "not a candidate") : "no comparison";
  const expect = [c.expect].flat();
  return { id: c.id, kind: c.kind, expect, result, ok: expect.includes(result) && (!c.client || /the client decides/.test(r.stdout)),
    clientNote: c.client ? /the client decides/.test(r.stdout) : undefined, error: e?.error, finding: e?.findings?.[0], output: r.stdout.trim() };
};

const yes = process.argv.includes("--yes");
if (!yes) {
  console.log(`${CLASH_CASES.length} cases, one comparer call each: ${CLASH_CASES.length} calls to «${COMMAND} -p» with model ${MODEL},`);
  console.log(`at most ${COMPARER_MAX_TURNS} turns and $${BUDGET} each, no tools. Nothing runs without --yes.\n`);
  for (const c of CLASH_CASES) console.log(`- ${c.id.padEnd(18)} ${c.kind.padEnd(10)} expect ${[c.expect].flat().join(" or ")}${c.client ? " · client decides" : ""}`);
  process.exit(0);
}

const results = CLASH_CASES.map((c) => { const r = runCase(c); console.log(`${r.ok ? "ok  " : "FAIL"} ${r.id.padEnd(18)} expect ${r.expect.join("/").padEnd(12)} got ${r.result}${r.error ? ` (${r.error})` : ""}`); return r; });
const of = (kind) => results.filter((r) => r.kind === kind);
const n = (list, set) => list.filter((r) => set.includes(r.result)).length;
const clashes = of("clash"), compatible = of("compatible");
const summary = {
  model: MODEL, calls: results.length,
  found: { strict: `${n(clashes, ["clash"])} of ${clashes.length}`, loose: `${n(clashes, ["clash", "doubt"])} of ${clashes.length}` },
  falseAlarms: { strict: `${n(compatible, ["clash"])} of ${compatible.length}`, loose: `${n(compatible, ["clash", "doubt"])} of ${compatible.length}` },
  unchecked: n(results, ["unchecked"]), passed: `${results.filter((r) => r.ok).length} of ${results.length}`,
};
const out = join(realpathSync(mkdtempSync(join(tmpdir(), "askflow-clasheval-results-"))), "results.json");
writeFileSync(out, JSON.stringify({ summary, results }, null, 2));
console.log(`\nClashes found: ${summary.found.strict} (clash) · ${summary.found.loose} (clash or doubt)`);
console.log(`Compatible pairs flagged: ${summary.falseAlarms.strict} (clash) · ${summary.falseAlarms.loose} (clash or doubt)`);
console.log(`Unchecked: ${summary.unchecked} · cases passed: ${summary.passed}\nDetail: ${out}`);
