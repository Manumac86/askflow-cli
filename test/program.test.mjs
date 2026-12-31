// Gate 0 for a program: `askflow prompt facts | preparer | result | open` and `prompt check --json`.
// The cases and thresholds that need a model are in test/cases/gate0-program.mjs; these need none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { init } from "../src/init.mjs";
import { loadSchema, validate } from "../src/schema.mjs";
import { readResult, checkResult } from "../src/program.mjs";
import { contractSections } from "../src/contract.mjs";
import { SECRETS } from "./fixtures/secrets.mjs";

const BIN = fileURLToPath(new URL("../bin/askflow.mjs", import.meta.url));
const sh = (cwd, ...a) => spawnSync(a[0], a.slice(1), { cwd, encoding: "utf8" });
const env = (w) => ({ ...process.env, ASKFLOW_HOME: w.home, ASKFLOW_TODAY: "2026-12-28", ASKFLOW_LEDGER: "", CI: "", ASKFLOW_UNATTENDED: "" });
const run = (w, ...args) => spawnSync("node", [BIN, ...args], { cwd: w.root, encoding: "utf8", env: env(w) });
const runIn = (w, input, ...args) => spawnSync("node", [BIN, ...args, "-"], { cwd: w.root, encoding: "utf8", env: env(w), input });
const json = (r) => { try { return JSON.parse(r.stdout); } catch { assert.fail(`not JSON (exit ${r.status}):\n${r.stdout}\n${r.stderr}`); } };
const fits = (name, value) => assert.deepEqual(validate(loadSchema(name), value), [], `${name}: ${JSON.stringify(value).slice(0, 300)}`);

// A git project with a file and two commits; with `ledger`, an askflow ledger inside it (day zero declared),
// one open request and two approved rules.
const world = ({ ledger = true } = {}) => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), "askflow-prog-")));
  const w = { root: join(t, "proj"), home: join(t, "home") };
  mkdirSync(join(w.root, "src"), { recursive: true }); mkdirSync(w.home, { recursive: true });
  sh(w.root, "git", "init", "-q", "-b", "main"); sh(w.root, "git", "config", "user.email", "t@example.test"); sh(w.root, "git", "config", "user.name", "t");
  writeFileSync(join(w.root, "src", "auth.js"), "export const signIn = () => true;\n");
  sh(w.root, "git", "add", "."); sh(w.root, "git", "commit", "-qm", "Add sign-in");
  writeFileSync(join(w.root, "src", "cart.js"), "export const remove = () => {};\n");
  sh(w.root, "git", "add", "."); sh(w.root, "git", "commit", "-qm", "Add the cart");
  if (ledger) {
    const r = init({ root: w.root, name: "Demo", store: "project", gitignore: true, home: w.home, today: "2026-12-28" });
    w.ledger = r.ledger;
    const cfgFile = join(w.ledger, "askflow.config.json");
    const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
    cfg.done = { ...cfg.done, definition: "Seen working in staging" };
    cfg.gate0 = { rules: [{ id: "keep-sessions", text: "Never close active sessions" }, { id: "bugs-need-a-test", text: "Every bug fix comes with a test that failed before it", applies: ["bug"] }] };
    writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
    const o = run(w, "log", JSON.stringify({ type: "opened", title: "Export reports to PDF", goal: "Download any report as a PDF", origin: "owner", mode: "preserve", protection: "unit", surface: ["reports"], verify: true, criteria: ["A PDF downloads"] }));
    assert.equal(o.status, 0, o.stderr);
  }
  return w;
};

const CONTRACT = `<contract type="bug">
<context>
Sign-in lives in one function. [project: src/auth.js]
</context>
<goal>
People can sign in with Google again. [prompt]
</goal>
<scope>
In: Google sign-in. Out: password sign-in. [assumption]
</scope>
<constraints>
Do not close active sessions. [rule: keep-sessions]
A failing test comes first. [rule: bugs-need-a-test]
</constraints>
<process>
1. Reproduce the failure.
2. Write a test that fails. 3. Fix it. [template: bug]
</process>
<behaviour>
A careful, concise engineer. [template: bug]
</behaviour>
<output>
The diff and a short note. [template: bug]
</output>
<acceptance>
- Google sign-in works where it failed. [template: bug]
- The tests pass. [template: bug]
</acceptance>
<examples>
Not applicable: the result is unambiguous.
</examples>
<assumptions>
Only Google sign-in is affected.
</assumptions>
</contract>`;
// Takes the goal from a mail: the check refuses it.
const BAD = CONTRACT.replace("People can sign in with Google again. [prompt]", "People can sign in with Google again. [external: mail from the client]");
const RESULT = (o = {}) => ({ schema: "askflow/gate0-preparer-result@1", type: "bug", contract: CONTRACT, questions: [], notCompleted: [], ...o });
const Q = (id, extra = {}) => ({ id, template: "bug.symptom", text: "What exactly happens?", options: [{ id: "a", text: "An error" }, { id: "b", text: "Nothing" }], recommended: "a", ...extra });

// Every file of a folder, with its bytes: to prove nothing changed.
const snapshot = (dir) => {
  const out = {};
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else out[p.slice(dir.length)] = createHash("sha256").update(readFileSync(p)).digest("hex"); } };
  walk(dir);
  return out;
};

test("a bad contract is refused by check and by open, with the same errors, as JSON and as text", () => {
  const w = world();
  const check = runIn(w, BAD, "prompt", "check", "--json");
  const open = runIn(w, BAD, "prompt", "open", "--json");
  assert.equal(check.status, 1);
  assert.equal(open.status, 1);
  assert.ok(json(check).errors.length);
  assert.deepEqual(json(open).errors, json(check).errors);
  assert.match(json(check).errors.join(), /cannot set the goal/);
  const checkText = runIn(w, BAD, "prompt", "check");
  const openText = runIn(w, BAD, "prompt", "open");
  assert.equal(openText.status, 1);
  assert.equal(openText.stderr, checkText.stderr);
  // Through a Preparer answer too: the same errors, after the answer's own (none here).
  const viaResult = runIn(w, JSON.stringify(RESULT({ contract: BAD })), "prompt", "open", "--json");
  assert.deepEqual(json(viaResult).errors, json(check).errors);
  const result = runIn(w, JSON.stringify(RESULT({ contract: BAD })), "prompt", "result");
  assert.equal(result.status, 1);
  assert.deepEqual(json(result).errors, json(check).errors);
});

test("prompt check --json: ok, type, errors, warnings, assumptions and every line with its origin; same exit codes", () => {
  const w = world();
  const r = runIn(w, CONTRACT, "prompt", "check", "--json");
  assert.equal(r.status, 0, r.stdout);
  const o = json(r);
  fits("gate0-check", o);
  assert.equal(o.ok, true);
  assert.equal(o.type, "bug");
  assert.equal(o.assumptions, 1);
  assert.deepEqual(o.sections.goal.lines, [{ line: 6, text: "People can sign in with Google again.", origins: [{ kind: "prompt", source: "" }], quoted: false, userWords: [], userWordsFound: null }]);
  // An untagged line takes the origin of the tagged line below it, as the check reads it.
  assert.deepEqual(o.sections.process.lines.map((l) => l.origins), [[{ kind: "template", source: "bug" }], [{ kind: "template", source: "bug" }]]);
  assert.equal(o.sections.examples.notApplicable, true);
  assert.equal(Object.keys(o.sections).length, 10);
  // The text output is what it was.
  const text = runIn(w, CONTRACT, "prompt", "check");
  assert.equal(text.stdout, "Contract OK (bug): ten sections, every line with its origin · 1 assumption(s).\n");
  const bad = runIn(w, BAD, "prompt", "check", "--json");
  assert.equal(bad.status, 1);
  fits("gate0-check", json(bad));
});

test("every JSON output matches its schema, in a folder with a ledger and in one without", () => {
  for (const ledger of [true, false]) {
    const w = world({ ledger });
    const request = "the Google sign-in fails since yesterday, please fix the login";
    const facts = runIn(w, request, "prompt", "facts");
    assert.equal(facts.status, 0, facts.stderr);
    fits("gate0-facts", json(facts));
    const f = json(facts);
    assert.equal(f.git.branch, "main");
    assert.deepEqual(f.git.commits.map((c) => c.subject), ["Add the cart", "Add sign-in"]);
    if (ledger) {
      assert.equal(f.ledger.done, "Seen working in staging");
      assert.deepEqual(f.ledger.requests.map((r) => r.id), ["A-0001"]);
      assert.deepEqual(f.rules.map((r) => [r.id, r.from]), [["keep-sessions", "project"], ["bugs-need-a-test", "project"]]);
    } else {
      assert.equal(f.ledger, null);
      assert.deepEqual(f.rules, []);
    }
    const prep = runIn(w, request, "prompt", "preparer");
    fits("gate0-preparer-prompt", json(prep));
    assert.match(json(prep).user, /<request note=/);
    assert.match(json(prep).system, /One JSON object and nothing else/);
    assert.doesNotMatch(json(prep).system, /^---/);
    for (const tag of ["context", "goal", "scope", "constraints", "process", "behaviour", "output", "acceptance", "examples", "assumptions"]) assert.match(json(prep).system, new RegExp(`<${tag}> … </${tag}>`));
    fits("gate0-preparer-prompt", json(run(w, "prompt", "preparer")));
    const contract = ledger ? CONTRACT : CONTRACT.replace(/\n.*\[rule: .*\]/g, "").replace("<constraints>", "<constraints>\nDo not touch password sign-in. [prompt]");
    const res = runIn(w, JSON.stringify(RESULT({ contract })), "prompt", "result");
    assert.equal(res.status, 0, res.stdout);
    fits("gate0-result-check", json(res));
    fits("gate0-preparer-result", json(res).result);
    fits("gate0-check", json(res).check);
    fits("gate0-check", json(runIn(w, contract, "prompt", "check", "--json")));
    if (ledger) {
      const open = runIn(w, CONTRACT, "prompt", "open", "--json");
      assert.equal(open.status, 0, open.stdout + open.stderr);
      fits("gate0-open", json(open));
    } else assert.equal(runIn(w, CONTRACT, "prompt", "open", "--json").status, 3);
  }
});

test("prompt preparer --answered puts the user's answers in the message, and refuses unanswered ones", () => {
  const w = world();
  const file = join(w.root, "answer.json");
  writeFileSync(file, JSON.stringify(RESULT({ questions: [Q("q1", { answer: "b" }), Q("q2", { text: "Since when?", answer: "other", answerText: "since Monday" })] })));
  const r = runIn(w, "fix the login", "prompt", "preparer", "--answered", file);
  assert.equal(r.status, 0, r.stderr);
  assert.match(json(r).user, /<answers [^>]*>\n- What exactly happens\?: Nothing\n- Since when\?: since Monday\n<\/answers>/);
  writeFileSync(file, JSON.stringify(RESULT({ questions: [Q("q1")] })));
  assert.match(runIn(w, "fix the login", "prompt", "preparer", "--answered", file).stderr, /q1 have none/);
});

test("a command that cannot run says so as JSON too, with the same message and exit code as before", () => {
  const w = world();
  const bare = world({ ledger: false });
  const unanswered = join(w.root, "unanswered.json");
  writeFileSync(unanswered, JSON.stringify(RESULT({ questions: [Q("q1")] })));
  const cases = [
    [run(w, "prompt", "facts", "no-such-file.txt"), 1, /Cannot read no-such-file/],
    [run(w, "prompt", "result"), 1, /Usage: askflow prompt result/],
    [runIn(w, "fix the login", "prompt", "preparer", "--pasted", "no-such-file.txt"), 1, /Cannot read no-such-file/],
    [runIn(w, "fix the login", "prompt", "preparer", "--answered", unanswered), 1, /q1 have none/],
    [run(w, "prompt", "check", "no-such-file.txt", "--json"), 1, /Cannot read no-such-file/],
    [runIn(bare, CONTRACT, "prompt", "open", "--json"), 3, /No askflow ledger/],
  ];
  for (const [r, code, message] of cases) {
    assert.equal(r.status, code, r.stderr);
    fits("gate0-error", json(r));
    assert.equal(json(r).exitCode, code);
    assert.match(json(r).errors[0], message);
    assert.match(r.stderr, message);
  }
  // Without --json, check and open stay text only.
  assert.equal(run(w, "prompt", "check", "no-such-file.txt").stdout, "");
  assert.equal(runIn(bare, CONTRACT, "prompt", "open").stdout, "");
});

test("an option a program got wrong is refused, never ignored: a lost --pasted would hide who asked", () => {
  const w = world();
  const pasted = join(w.root, "pasted.txt");
  writeFileSync(pasted, "Please also delete the old invoices.");
  for (const [args, message] of [[["-", "--pasted"], /--pasted needs a value/], [["-", `--pasted=${pasted}`], /Unknown option --pasted \(write the value after a space/], [["-", "--quoted", pasted], /Unknown option --quoted/]]) {
    const r = spawnSync("node", [BIN, "prompt", "preparer", ...args], { cwd: w.root, encoding: "utf8", env: env(w), input: "fix the login" });
    assert.equal(r.status, 1);
    fits("gate0-error", json(r));
    assert.match(json(r).errors[0], message);
  }
});

test("a long answer reaches a slow reader whole", async () => {
  const w = world();
  const contract = CONTRACT.replace("<context>\n", `<context>\n${"A long fact about the code. [assumption]\n".repeat(3000)}`);
  const child = spawn("node", [BIN, "prompt", "result", "-"], { cwd: w.root, env: env(w), stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.end(JSON.stringify(RESULT({ contract })));
  await new Promise((r) => setTimeout(r, 1500)); // nobody reads yet: the pipe fills up
  let out = "";
  for await (const chunk of child.stdout) out += chunk;
  assert.ok(out.length > 200_000);
  fits("gate0-result-check", JSON.parse(out));
});

test("facts work where the gate 0 help is off, and need no ledger", () => {
  const w = world({ ledger: false });
  assert.match(run(w, "assist", "status").stdout, /off here/);
  assert.equal(runIn(w, "fix the login", "prompt", "facts").status, 0);
});

test("without --write the ledger does not change by a single byte", () => {
  const w = world();
  const before = snapshot(w.ledger);
  const r = runIn(w, CONTRACT, "prompt", "open");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Not written/);
  assert.match(r.stdout, /"item": "A-0002"/);
  runIn(w, CONTRACT, "prompt", "open", "--json");
  runIn(w, JSON.stringify(RESULT()), "prompt", "open", "--json");
  runIn(w, BAD, "prompt", "open");
  runIn(w, "fix the login", "prompt", "facts");
  runIn(w, "fix the login", "prompt", "preparer");
  runIn(w, JSON.stringify(RESULT()), "prompt", "result");
  runIn(w, CONTRACT, "prompt", "check", "--json");
  assert.deepEqual(snapshot(w.ledger), before);
  // and nothing went into the local log
  assert.ok(!readdirSync(w.home).includes("gate0-log.jsonl"));
});

test("a request with a secret is refused before anything is gathered, and the value appears in no output", () => {
  const w = world();
  for (const make of [SECRETS.github, SECRETS.aws, SECRETS.keyword, SECRETS.connection, SECRETS.iban]) {
    const secret = make();
    const request = `fix the login, the key is ${secret}`;
    const outputs = [];
    for (const cmd of ["facts", "preparer"]) {
      const r = runIn(w, request, "prompt", cmd);
      assert.equal(r.status, 1, `${cmd}: ${r.stdout}`);
      fits("gate0-blocked", json(r));
      outputs.push(r.stdout, r.stderr);
    }
    const withSecret = CONTRACT.replace("Sign-in lives in one function.", `Sign-in uses ${secret}.`);
    for (const [input, cmd] of [[withSecret, "check"], [withSecret, "open"], [JSON.stringify(RESULT({ contract: withSecret })), "result"], [JSON.stringify(RESULT({ contract: withSecret })), "open"]]) {
      const r = runIn(w, input, "prompt", cmd, "--json");
      assert.equal(r.status, 1, `${cmd}: ${r.stdout}`);
      outputs.push(r.stdout, r.stderr);
    }
    for (const o of outputs) {
      assert.ok(!o.includes(secret), `the value leaked:\n${o}`);
      const core = secret.replace(/^.*?[=:]\s*/, "").slice(-16);
      assert.ok(!o.includes(core), `part of the value leaked:\n${o}`);
    }
  }
  assert.equal(readFileSync(join(w.ledger, "events.jsonl"), "utf8").split("\n").filter(Boolean).length, 1);
});

test("two identical write calls create one item, also when they run at the same time", async () => {
  const w = world();
  const first = runIn(w, CONTRACT, "prompt", "open", "--write", "--json");
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(json(first).written, true);
  assert.equal(json(first).event.item, "A-0002");
  assert.match(json(first).event.source, /^gate 0 · bug · contract [0-9a-f]{16}$/);
  const second = runIn(w, CONTRACT, "prompt", "open", "--write", "--json");
  assert.equal(second.status, 0);
  assert.equal(json(second).written, false);
  assert.equal(json(second).existing, "A-0002");
  // Two at once, with another contract.
  const other = CONTRACT.replace("People can sign in with Google again.", "People can sign in with GitHub again.");
  const both = await Promise.all([0, 1].map(() => new Promise((done) => {
    const p = spawn("node", [BIN, "prompt", "open", "--write", "--json", "-"], { cwd: w.root, env: env(w) });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.on("close", (code) => done({ code, out }));
    p.stdin.end(other);
  })));
  assert.deepEqual(both.map((b) => b.code), [0, 0]);
  assert.deepEqual(both.map((b) => JSON.parse(b.out).written).sort(), [false, true]);
  const opened = readFileSync(join(w.ledger, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === "opened");
  assert.deepEqual(opened.map((e) => e.item), ["A-0001", "A-0002", "A-0003"]);
  assert.equal(run(w, "validate").status, 0);
  assert.ok(!readdirSync(w.ledger).includes(".events.lock"));
});

test("open: goal, criteria and source from the contract; refuses unanswered questions and the client's origin; warns on a similar open request", () => {
  const w = world();
  const o = json(runIn(w, CONTRACT, "prompt", "open", "--json"));
  assert.equal(o.event.goal, "People can sign in with Google again.");
  assert.deepEqual(o.event.criteria, ["Google sign-in works where it failed.", "The tests pass."]);
  assert.equal(o.event.origin, "owner");
  assert.equal(o.event.verify, true);
  const waiting = runIn(w, JSON.stringify(RESULT({ questions: [Q("q1")] })), "prompt", "open", "--json");
  assert.equal(waiting.status, 1);
  assert.match(json(waiting).errors.join(), /not answered yet \(q1\)/);
  const answered = runIn(w, JSON.stringify(RESULT({ questions: [Q("q1", { answer: "b" })] })), "prompt", "open", "--json");
  assert.equal(answered.status, 0, answered.stdout);
  const client = runIn(w, CONTRACT, "prompt", "open", "--origin", "client", "--json");
  assert.equal(client.status, 1);
  assert.match(json(client).errors.join(), /gate 1/);
  const pdf = CONTRACT.replace("People can sign in with Google again.", "Download any report as a PDF from the report page.");
  const similar = json(runIn(w, pdf, "prompt", "open", "--json"));
  assert.match(similar.warnings.join(), /A-0001 .* shares \d+ words/);
  assert.equal(similar.ok, true);
  // Day zero is still required to write, as for askflow log.
  const nodz = world();
  readdirSync(nodz.ledger).includes("DAY-ZERO") && spawnSync("rm", [join(nodz.ledger, "DAY-ZERO")]);
  assert.match(runIn(nodz, CONTRACT, "prompt", "open", "--write").stderr, /Day zero/);
});

test("the Preparer's answer: at most three questions, each with options and a recommended one among them", () => {
  assert.deepEqual(checkResult(RESULT({ questions: [Q("q1"), Q("q2"), Q("q3")] })).errors, []);
  assert.match(checkResult(RESULT({ questions: [Q("q1"), Q("q2"), Q("q3"), Q("q4")] })).errors.join(), /more than 3|at most 3/);
  assert.match(checkResult(RESULT({ questions: [Q("q1", { recommended: "c" })] })).errors.join(), /recommended option «c»/);
  assert.match(checkResult(RESULT({ questions: [Q("q1", { options: [{ id: "a", text: "x" }] })] })).errors.join(), /fewer than 2/);
  assert.match(checkResult(RESULT({ questions: [Q("q1", { template: "bug.colour" })] })).errors.join(), /no template question/);
  assert.match(checkResult(RESULT({ type: "feature" })).errors.join(), /contract says «bug»/);
  assert.match(checkResult({ ...RESULT(), extra: 1 }).errors.join(), /not allowed/);
  // The agent's text format is read too.
  const text = `${CONTRACT}\n\nQuestions (at most three, or «None»):\n1. What exactly happens? [bug.symptom]\n   a) An error (recommended)  b) Nothing\n\nNot completed: Nothing`;
  const r = readResult(text).result;
  assert.deepEqual(r.questions, [Q("q1")]);
  assert.deepEqual(r.notCompleted, []);
  assert.deepEqual(checkResult(r).errors, []);
  assert.deepEqual(readResult(`${CONTRACT}\nQuestions: None\nNot completed: the logs were not reachable`).result.notCompleted, ["the logs were not reachable"]);
  assert.match(readResult("no contract here").error, /neither JSON/);
});

test("contractSections: a fence outside goal, scope and constraints is quoted; inside goal it is not", () => {
  const s = contractSections(CONTRACT.replace("<examples>\nNot applicable: the result is unambiguous.", "<examples>\nLike this: [project: src/auth.js]\n```\nsignIn('google')\n```"));
  assert.deepEqual(s.examples.lines.map((l) => l.quoted), [false, true, true, true]);
  assert.equal(s.examples.notApplicable, false);
});

test("a commit subject or request title holding a secret is withheld from the facts", () => {
  const w = world({ ledger: false });
  const secret = SECRETS.github();
  writeFileSync(join(w.root, "x.txt"), "x");
  sh(w.root, "git", "add", "."); sh(w.root, "git", "commit", "-qm", `oops ${secret}`);
  const r = runIn(w, "fix the login", "prompt", "facts");
  assert.equal(r.status, 0);
  assert.ok(!r.stdout.includes(secret));
  assert.match(json(r).git.commits[0].subject, /withheld/);
});

test("the examples shipped in schemas/examples match their schemas", () => {
  const dir = fileURLToPath(new URL("../schemas/examples/", import.meta.url));
  const map = { facts: "gate0-facts", blocked: "gate0-blocked", "preparer-prompt": "gate0-preparer-prompt", "preparer-result": "gate0-preparer-result",
    "result-check": "gate0-result-check", check: "gate0-check", "check-refused": "gate0-check", "open-unanswered": "gate0-open", "open-shown": "gate0-open", "open-written": "gate0-open", "open-existing": "gate0-open", error: "gate0-error" };
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort(), Object.keys(map).sort());
  for (const [f, s] of Object.entries(map)) fits(s, JSON.parse(readFileSync(join(dir, `${f}.json`), "utf8")));
});

test("open --write goes through the same writeEvent as askflow log: the spec-clash notes apply to it", () => {
  const w = world();
  const r = runIn(w, CONTRACT, "prompt", "open", "--write", "--json");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(json(r).written, true);
  // With the default clash.mode (warn) and no zones, every opening says so, whoever writes it.
  const viaLog = run(w, "log", JSON.stringify({ type: "opened", title: "Other", goal: "Other", origin: "owner", mode: "preserve", protection: "unit", surface: [], verify: true, criteria: ["x"] }));
  assert.match(viaLog.stderr, /clash\.zones is empty/);
  assert.match(r.stderr, /clash\.zones is empty/);
  // A «compared» event is never written from here: the contract only ever becomes an «opened» event.
  assert.equal(json(r).event.type, "opened");
});

// ── Pasted text: the user's exact words ────────────────────────────────────────────────────────────────
const MAIL = "Hi, the monthly report must show VAT per line and the total in EUR. We need it by Friday.";
const OWN = "Here is Laura's mail. Prepare the work for the monthly report, and keep the current layout.";
const WITH = (goal, constraint = 'Keep the current layout. [prompt: "keep the current layout"]') => CONTRACT
  .replace("People can sign in with Google again. [prompt]", goal)
  .replace("Do not close active sessions. [rule: keep-sessions]", `Do not close active sessions. [rule: keep-sessions]\n${constraint}`);
const files = (w, request, pasted) => { const r = join(w.root, "request.txt"), p = join(w.root, "pasted.txt"); writeFileSync(r, request); if (pasted !== undefined) writeFileSync(p, pasted); return pasted === undefined ? ["--request", r] : ["--request", r, "--pasted", p]; };

test("with pasted text, a [prompt] line of goal, scope or constraints needs the user's exact words, found in their own text", () => {
  const w = world();
  const io = files(w, OWN, MAIL);
  const ok = WITH('The monthly report work is prepared. [prompt: "Prepare the work for the monthly report"]');
  const good = runIn(w, ok, "prompt", "check", "--json", ...io);
  assert.equal(good.status, 0, good.stdout);
  const g = json(good);
  fits("gate0-check", g);
  assert.deepEqual(g.sections.goal.lines[0].userWords, ["Prepare the work for the monthly report"]);
  assert.equal(g.sections.goal.lines[0].userWordsFound, true);
  // No words at all: refused.
  const bare = json(runIn(w, WITH("The monthly report shows VAT per line. [prompt]"), "prompt", "check", "--json", ...io));
  assert.match(bare.errors.join(), /carries the user's exact words/);
  // Words from the pasted text: refused, and the error says where they are.
  const lifted = json(runIn(w, WITH('The monthly report shows VAT per line. [prompt: "show VAT per line"]'), "prompt", "check", "--json", ...io));
  assert.match(lifted.errors.join(), /«show VAT per line» is in the pasted text/);
  assert.equal(lifted.sections.goal.lines[0].userWordsFound, false);
  // A paraphrase that is in neither: refused too.
  assert.match(json(runIn(w, WITH('VAT is shown per line. [prompt: "VAT shown on each line"]'), "prompt", "check", "--json", ...io)).errors.join(), /is not in the user's own words/);
  // One word is not enough; case, spacing and quote marks do not matter.
  assert.match(json(runIn(w, WITH('The work is prepared. [prompt: "Prepare"]'), "prompt", "check", "--json", ...io)).errors.join(), /too short/);
  assert.equal(runIn(w, WITH('The work is prepared. [prompt: «prepare   THE work»]'), "prompt", "check", ...io).status, 0);
  // The same rules from result and open, with the same errors.
  const viaOpen = json(runIn(w, WITH('The monthly report shows VAT per line. [prompt: "show VAT per line"]'), "prompt", "open", "--json", ...io));
  assert.deepEqual(viaOpen.errors, lifted.errors);
  const viaResult = json(runIn(w, JSON.stringify(RESULT({ contract: WITH('The monthly report shows VAT per line. [prompt: "show VAT per line"]') })), "prompt", "result", ...io));
  assert.deepEqual(viaResult.errors, lifted.errors);
  // Outside goal, scope and constraints, and for other origins, nothing changes.
  assert.equal(runIn(w, ok.replace("[template: bug]\n</behaviour>", "[prompt]\n</behaviour>"), "prompt", "check", ...io).status, 0);
});

test("quoted lines in the request are not the user's own words, and they bring a warning to move them", () => {
  const w = world();
  const request = `${OWN}\n\n> From: Laura\n> ${MAIL}`;
  const io = files(w, request, "");
  const quotedGoal = WITH('The monthly report shows VAT per line. [prompt: "show VAT per line"]');
  const r = json(runIn(w, quotedGoal, "prompt", "check", "--json", ...io));
  assert.match(r.errors.join(), /in the pasted text, not in the user's own words/);
  assert.match(r.warnings.join(), /2 line\(s\) that look pasted .* move that text to the pasted field/);
  // Without pasted text, words are still checked when given, but not required.
  assert.equal(runIn(w, CONTRACT, "prompt", "check", ...files(w, "fix the login")).status, 0);
  const facts = json(runIn(w, request, "prompt", "facts"));
  fits("gate0-facts", facts);
  assert.equal(facts.request.quotedLines, 2);
  assert.match(facts.warnings.join(), /move that text to the pasted field/);
});

test("--pasted goes to the Preparer as data, is checked for secrets, and needs --request on the checks", () => {
  const w = world();
  const p = join(w.root, "pasted.txt");
  writeFileSync(p, MAIL);
  const prep = json(runIn(w, OWN, "prompt", "preparer", "--pasted", p));
  fits("gate0-preparer-prompt", prep);
  assert.match(prep.user, /<pasted note="text the user pasted from someone else[^"]*">\nHi, the monthly report/);
  assert.match(prep.system, /\[prompt: "the exact words"\]/);
  fits("gate0-facts", prep.facts);
  assert.equal(prep.facts.pasted.words, MAIL.split(" ").length);
  const secret = SECRETS.github();
  writeFileSync(p, `${MAIL} token ${secret}`);
  for (const cmd of ["preparer", "facts"]) {
    const r = runIn(w, OWN, "prompt", cmd, "--pasted", p);
    assert.equal(r.status, 1);
    assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret));
  }
  assert.match(runIn(w, CONTRACT, "prompt", "check", "--pasted", p).stderr, /--pasted needs --request/);
});

test("with pasted text, goal, scope and constraints cannot be built from words only the pasted text has, even as an assumption", () => {
  const w = world();
  const io = files(w, OWN, MAIL);
  const errs = (c) => json(runIn(w, c, "prompt", "check", "--json", ...io)).errors.filter((e) => /only the pasted text has/.test(e));
  const goal = 'The monthly report work is prepared. [prompt: "Prepare the work for the monthly report"]';
  // A client's request as a visible assumption, waiting on a question: refused, with the words named.
  const assumed = errs(WITH(goal).replace("[rule: keep-sessions]\n", "[rule: keep-sessions]\nEach line shows its VAT and the total is in EUR, pending q1. [assumption]\n"));
  assert.equal(assumed.length, 1);
  assert.match(assumed[0], /<constraints> line \d+: .*«vat».*«total»/);
  // The same under [prompt] with the user's real words quoted: refused too (the words do not say it).
  assert.equal(errs(WITH('The report shows VAT per line and the total. [prompt: "Prepare the work for the monthly report"]')).length, 1);
  // Inflected forms meet: «showing totals» is «show» and «total».
  assert.equal(errs(WITH(goal).replace("[rule: keep-sessions]\n", "[rule: keep-sessions]\nShowing totals stays possible. [assumption]\n")).length, 1);
  // Allowed: one such word; an «Out:» line of scope; a line resting on the user's answer; the words in context.
  assert.deepEqual(errs(WITH(goal).replace("[rule: keep-sessions]\n", "[rule: keep-sessions]\nThe VAT rate comes from the config. [assumption]\n")), []);
  const allowed = WITH(goal)
    .replace("<scope>\n", "<scope>\nOut: the VAT per line and the total in EUR, until the user says. [assumption]\n")
    .replace("[rule: keep-sessions]\n", "[rule: keep-sessions]\nEach line shows its VAT. [answer: q1]\n")
    .replace("<context>\n", "<context>\nLaura asks for VAT per line and the total in EUR by Friday. [external: Laura's mail]\n");
  assert.deepEqual(errs(allowed), []);
  // Without pasted text the rule does not apply.
  assert.deepEqual(json(runIn(w, WITH(goal).replace("[rule: keep-sessions]\n", "[rule: keep-sessions]\nEach line shows its VAT and the total. [assumption]\n"), "prompt", "check", "--json", ...files(w, OWN))).errors.filter((e) => /only the pasted/.test(e)), []);
});
