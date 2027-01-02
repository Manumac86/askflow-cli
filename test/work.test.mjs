// The work control: no code changes without an open item whose task is in progress.
// Every test uses temporary folders for ASKFLOW_HOME and ASKFLOW_CLAUDE_HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readCommand, readBoardAnswer, sameTask, isBoardServer, itemsInBranch, isExempt } from "../src/workgate.mjs";
import { runWork } from "../src/work.mjs";

const BIN = fileURLToPath(new URL("../bin/askflow.mjs", import.meta.url));
const OPENED = { type: "opened", title: "Export as CSV", origin: "owner", mode: "replace", goal: "g", criteria: ["c"], surface: ["invoices"], protection: "unit", verify: false };

const world = ({ board = "file", on = true, git = true } = {}) => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), "askflow-work-")));
  const w = { t, root: join(t, "proj"), home: join(t, "home"), claude: join(t, "claude") };
  for (const d of [w.root, w.home, w.claude, join(w.root, "src"), join(w.root, "docs")]) mkdirSync(d, { recursive: true });
  const fake = join(t, "fake-claude"); writeFileSync(fake, '#!/bin/sh\necho "2.1.358 (Claude Code)"\n'); chmodSync(fake, 0o755);
  w.env = { ...process.env, ASKFLOW_HOME: w.home, ASKFLOW_CLAUDE_HOME: w.claude, ASKFLOW_CLAUDE_BIN: fake, ASKFLOW_LEDGER: "", ASKFLOW_TODAY: "2027-01-02",
    GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_0: "commit.gpgsign", GIT_CONFIG_VALUE_0: "false", GIT_CONFIG_KEY_1: "user.email", GIT_CONFIG_VALUE_1: "t@t", GIT_CONFIG_KEY_2: "user.name", GIT_CONFIG_VALUE_2: "t" };
  w.cli = (...args) => spawnSync("node", [BIN, ...args], { cwd: w.cwd ?? w.root, encoding: "utf8", env: w.env });
  w.ok = (...args) => { const r = w.cli(...args); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  w.git = (...args) => { const r = spawnSync("git", args, { cwd: w.cwd ?? w.root, encoding: "utf8", env: w.env }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  if (git) { w.git("init", "-q", "-b", "main"); w.git("commit", "-q", "--allow-empty", "-m", "first"); }
  w.ok("init", "--yes", "--name", "Demo", "--board", board, ...(board === "mcp" ? ["--board-tool", "Linear", "--board-mcp", "linear"] : []));
  w.config = (change) => { const f = join(w.root, ".askflow", "askflow.config.json"); const c = JSON.parse(readFileSync(f, "utf8")); change(c); writeFileSync(f, JSON.stringify(c)); };
  w.log = (e) => w.ok("log", JSON.stringify(e));
  if (on) w.ok("work", "on");
  w.hook = (o) => runWork({ raw: JSON.stringify({ cwd: w.cwd ?? w.root, ...o }), home: w.home, now: w.now });
  w.pre = (tool_name, tool_input) => { const out = w.hook({ hook_event_name: "PreToolUse", tool_name, tool_input }); return out ? JSON.parse(out).hookSpecificOutput : null; };
  w.edit = (p) => w.pre("Edit", { file_path: p.startsWith("/") ? p : join(w.cwd ?? w.root, p) });
  w.bash = (command) => w.pre("Bash", { command });
  w.answer = (tool_name, response, extra = {}) => w.hook({ hook_event_name: "PostToolUse", tool_name, tool_input: {}, tool_response: [{ type: "text", text: JSON.stringify(response) }], ...extra });
  return w;
};
const refused = (r, re) => { assert.equal(r?.permissionDecision, "deny"); assert.match(r.permissionDecisionReason, re); };
const allowed = (r) => assert.equal(r, null, r?.permissionDecisionReason);

// ── Where it acts ───────────────────────────────────────────────────────────────────────────────────────
test("off by default: nothing is refused, and nothing is written", () => {
  const w = world({ on: false });
  allowed(w.edit("src/a.js"));
  allowed(w.bash("echo x > src/a.js"));
  assert.ok(!existsSync(join(w.home, "work")));
});

test("on: code waits for an item; documentation, specs, the ledger, ignored files and other folders do not", () => {
  const w = world();
  w.config((c) => { c.spec = { enabled: true, tool: "OpenSpec", path: "openspec" }; });
  writeFileSync(join(w.root, ".gitignore"), "dist/\n");
  refused(w.edit("src/a.js"), /no item is started.*src\/a\.js cannot change yet.*askflow start <id>/s);
  refused(w.edit("new/folder/a.js"), /new\/folder\/a\.js/);
  for (const p of ["README.md", "docs/plan.html", "openspec/changes/x/data.json", ".askflow/askflow.config.json", "dist/a.js", join(w.t, "elsewhere.js")]) allowed(w.edit(p));
  for (const tool of ["Read", "Grep", "Glob"]) allowed(w.pre(tool, { file_path: join(w.root, "src/a.js") }));
});

test("a folder with no ledger is never stopped, even if it is on", () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), "askflow-work-")));
  const env = { ...process.env, ASKFLOW_HOME: join(t, "home"), ASKFLOW_CLAUDE_HOME: join(t, "claude"), ASKFLOW_LEDGER: "" };
  const r = spawnSync("node", [BIN, "work", "on", t], { cwd: t, encoding: "utf8", env });
  assert.match(r.stdout, /no askflow ledger/);
  assert.equal(runWork({ raw: JSON.stringify({ hook_event_name: "PreToolUse", cwd: t, tool_name: "Write", tool_input: { file_path: join(t, "a.js") } }), home: join(t, "home") }), "");
});

test("a project without a board needs the open item and no task", () => {
  const w = world({ board: "none" });
  refused(w.edit("src/a.js"), /no item is started/);
  w.log(OPENED);
  w.ok("start", "A-0001");
  allowed(w.edit("src/a.js"));
});

test("works without git, one start for the whole project", () => {
  const w = world({ board: "none", git: false });
  w.log(OPENED);
  refused(w.edit("src/a.js"), /no item is started/);
  w.ok("start", "A-0001");
  allowed(w.edit("src/a.js"));
});

// ── The item ────────────────────────────────────────────────────────────────────────────────────────────
test("start refuses an item that does not exist, is closed or is obsolete; a start ends when its item closes", () => {
  const w = world({ board: "none" });
  assert.match(w.cli("start", "A-0009").stderr, /A-0009 is not in the ledger/);
  w.log(OPENED); w.log(OPENED); w.log(OPENED);
  w.ok("start", "A-0001");
  w.log({ item: "A-0001", type: "verified", evidence: "seen" });
  refused(w.edit("src/a.js"), /A-0001 is already verified.*new item/);
  assert.match(w.cli("start", "A-0001").stderr, /already verified/);
  w.log({ item: "A-0003", type: "supersedes", target: "A-0002" });
  assert.match(w.cli("start", "A-0002").stderr, /obsolete \(superseded by A-0003\)/);
});

test("a start belongs to its branch; a branch that names the item needs none", () => {
  const w = world({ board: "none" });
  w.log(OPENED); w.log(OPENED);
  w.ok("start", "A-0001");
  w.git("switch", "-q", "-c", "other");
  refused(w.edit("src/a.js"), /no item is started in this working copy on «other»/);
  w.git("switch", "-q", "-c", "fix/export-a0002");
  allowed(w.edit("src/a.js"));
  const items = new Map([["A-0784", {}], ["A-1172", {}], ["A-1173", {}]]);
  assert.deepEqual(itemsInBranch("chore/close-a1173-a1172", "A", items), ["A-1173", "A-1172"]);
  assert.deepEqual(itemsInBranch("fix/A-784-login", "A", items), ["A-0784"]);
  assert.deepEqual(itemsInBranch("feat/schema1173-a9999", "A", items), []);
});

test("a worktree outside the folder is covered, with its own start", () => {
  const w = world({ board: "none" });
  w.git("add", "."); w.git("commit", "-q", "-m", "ledger");
  w.log(OPENED);
  w.ok("start", "A-0001");
  const wt = join(w.t, "wt");
  w.git("worktree", "add", "-q", "-b", "side", wt);
  w.cwd = wt;
  refused(w.edit("src/a.js"), /no item is started in this working copy on «side»/);
});

// ── Markdown board: askflow moves the task itself ───────────────────────────────────────────────────────
test("Markdown board: no task is refused; with one, askflow puts it in progress by itself", () => {
  const w = world();
  w.log(OPENED);
  assert.match(w.ok("start", "A-0001"), /Not ready.*A-0001 has no task on the board: askflow board add/s);
  refused(w.edit("src/a.js"), /has no task on the board/);
  w.ok("board", "add", "Export", "--item", "A-0001");
  allowed(w.edit("src/a.js"));
  assert.match(readFileSync(join(w.root, "BOARD.md"), "utf8"), /## In progress\n\n- \[ \] T-1 · Export \(A-0001\)/);
  w.ok("board", "move", "T-1", "Done");
  refused(w.edit("src/a.js"), /is done on the board.*new item/);
});

test("Markdown board: start moves the task; status only looks; several open tasks are the agent's to choose", () => {
  const w = world();
  w.log(OPENED);
  w.ok("board", "add", "Export", "--item", "A-0001");
  w.git("switch", "-q", "-c", "a0001");
  const before = readFileSync(join(w.root, "BOARD.md"), "utf8");
  assert.match(w.ok("work", "status"), /No task of A-0001 is in «In progress»/);
  assert.equal(readFileSync(join(w.root, "BOARD.md"), "utf8"), before);
  assert.match(w.ok("start", "A-0001"), /Board: T-1 → «In progress»/);
  w.ok("board", "move", "T-1", "To do");
  w.ok("board", "add", "Second", "--item", "A-0001");
  refused(w.edit("src/a.js"), /several \(T-1, T-2\).*askflow board move <code> "In progress"/);
});

// ── Board tool: the board's own answer is the proof ─────────────────────────────────────────────────────
const mcpWorld = (sprint = "") => {
  const w = world({ board: "mcp" });
  if (sprint) w.config((c) => { c.board.sprint = sprint; });
  w.log(OPENED);
  w.log({ item: "A-0001", type: "linked", task: "EMM-46" });
  w.ok("start", "A-0001");
  return w;
};

test("board tool: refused until the board answers that the task is in progress", () => {
  const w = mcpWorld();
  refused(w.edit("src/a.js"), /has not seen the task of A-0001 \(EMM-46\).*«linear»/);
  w.answer("mcp__linear__get_issue", { id: "EMM-46", title: "x", status: "Todo" });
  refused(w.edit("src/a.js"), /EMM-46 is in «Todo»/);
  w.answer("mcp__other__get_issue", { id: "EMM-46", status: "In Progress" });
  refused(w.edit("src/a.js"), /EMM-46 is in «Todo»/);
  w.answer("mcp__claude_ai_linear__update_issue", { id: "EMM-46", status: "In Progress" });
  allowed(w.edit("src/a.js"));
  w.answer("mcp__linear__update_issue", { id: "EMM-46", status: "Done" });
  w.config((c) => { c.board.doneStates = ["Done"]; });
  refused(w.edit("src/a.js"), /is done on the board/);
});

test("board tool: asking for the change is not proof, and proof wears out after a day", () => {
  const w = mcpWorld();
  w.answer("mcp__linear__update_issue", { error: { code: "NOT_FOUND" } }, { tool_input: { id: "EMM-46", status: "In Progress" } });
  refused(w.edit("src/a.js"), /has not seen/);
  w.answer("mcp__linear__update_issue", { id: "EMM-46", status: "In Progress" });
  allowed(w.edit("src/a.js"));
  w.now = Date.now() + 25 * 3_600_000;
  refused(w.edit("src/a.js"), /has not seen/);
});

test("board tool: with a sprint, the task must be in it", () => {
  const w = mcpWorld("active sprint");
  const task = (sprintId) => ({ _id: "EMM-46", status: "in_progress", sprintId });
  w.answer("mcp__linear__get_task", task("s1"));
  refused(w.edit("src/a.js"), /has not seen which sprint is «active sprint»/);
  w.answer("mcp__linear__list_sprints", { data: [{ _id: "s1", name: "Sprint 12", startDate: "2026-12-01", status: "completed" }, { _id: "s2", name: "Sprint 13", startDate: "2027-01-01", status: "active" }] });
  refused(w.edit("src/a.js"), /not in «active sprint» \(Sprint 13\)/);
  w.answer("mcp__linear__update_task", task("s2"));
  allowed(w.edit("src/a.js"));
  w.config((c) => { c.board.sprint = "Sprint 13"; });
  allowed(w.edit("src/a.js"));
  w.config((c) => { c.board.sprint = "Sprint 14"; });
  refused(w.edit("src/a.js"), /Sprint 14/);
});

test("reading a board's answer: content blocks, nested states, codes that end a long id", () => {
  const r = readBoardAnswer("list_issues", { content: [{ type: "text", text: JSON.stringify({ issues: [{ identifier: "ABC-1", state: { name: "In Progress" }, cycle: { id: "c9", name: "Cycle 9" } }] }) }] });
  assert.deepEqual(r.tasks[0], { ids: ["ABC-1"], state: "In Progress", sprint: ["c9", "Cycle 9"] });
  assert.deepEqual(readBoardAnswer("x", "Task not found"), { tasks: [], sprints: [] });
  assert.ok(sameTask("77A0EE", "0123456789abcdef0177a0ee"));
  assert.ok(!sameTask("A0EE", "0123456789abcdef0177a0ee"));
  assert.ok(!sameTask("EMM-4", "EMM-46"));
  const b = { mcp: "Tracker" };
  for (const s of ["Tracker", "claude_ai_Tracker", "0f0e0d0c-1111-4222-8333-444455556666"]) assert.ok(isBoardServer(s, b), s);
  assert.ok(!isBoardServer("github", b));
});

// ── The shell ───────────────────────────────────────────────────────────────────────────────────────────
test("shell: what a command writes", () => {
  const writes = (c) => readCommand(c).commands.flatMap((x) => x.writes);
  assert.deepEqual(writes("cat > 'src/a b.js' <<'EOF'\nif (a > b) x >> y\nEOF\necho hi >> log.txt"), ["src/a b.js", "log.txt"]);
  assert.deepEqual(writes("sed -i '' 's/a/b/' src/a.js && perl -pi -e 's/x/y/' b.js"), ["src/a.js", "b.js"]);
  assert.deepEqual(writes("echo x | tee -a src/a.js; cp a.js b.js; rm -rf old"), ["src/a.js", "b.js", "old"]);
  assert.deepEqual(writes("grep -rn 'a > b' src 2>&1 | sort > /dev/null; node x.js 2>/dev/null"), ["/dev/null", "/dev/null"]);
  assert.deepEqual(writes('echo x > "$OUT"; ls # > a.js'), []);
  assert.deepEqual(writes("sed -n 1,20p src/a.js; git log --format='%h > %s' | head"), []);
});

test("shell: writing code waits for the item; reading and running do not", () => {
  const w = world();
  for (const c of ["echo x > src/a.js", "cd src && sed -i '' s/a/b/ a.js", "cat <<EOF | tee src/a.js\nx\nEOF"]) refused(w.bash(c), /src\/a\.js cannot change yet/);
  for (const c of ["cat src/a.js", "npm test > /dev/null 2>&1", "echo x > notes.md", `echo x > ${w.t}/out.js`, "git status", "git commit --allow-empty -m x"]) allowed(w.bash(c));
});

test("git commit: code written by a script is stopped there; documentation and merges are not", () => {
  const w = world();
  w.git("add", "."); w.git("commit", "-q", "-m", "ledger");
  writeFileSync(join(w.root, "src", "a.js"), "1\n");
  allowed(w.bash("git commit -m x"));
  refused(w.bash("git add -A && git commit -m x"), /src\/a\.js/);
  w.git("add", ".");
  refused(w.bash("git commit -m 'x'"), /src\/a\.js/);
  refused(w.bash(`cd / && git -C ${w.root} commit -m x`), /src\/a\.js/);
  w.git("rm", "-q", "-f", "src/a.js");
  writeFileSync(join(w.root, "notes.md"), "x\n"); w.git("add", ".");
  allowed(w.bash("git commit -m docs"));
  w.git("commit", "-q", "-m", "docs");
  w.git("switch", "-q", "-c", "other"); writeFileSync(join(w.root, "b.js"), "2\n"); w.git("add", "."); w.git("commit", "-q", "-m", "b");
  w.git("switch", "-q", "main"); w.git("merge", "-q", "--no-ff", "--no-commit", "other");
  allowed(w.bash("git commit -m merge"));
});

test("the agent cannot turn it off; the person can", () => {
  const w = world();
  refused(w.bash("askflow work off"), /only the person/);
  refused(w.bash("npx askflow work off ."), /only the person/);
  allowed(w.bash("askflow work status"));
  w.ok("work", "off");
  allowed(w.edit("src/a.js"));
});

// ── Faults ──────────────────────────────────────────────────────────────────────────────────────────────
test("a broken configuration refuses code, and can still be repaired", () => {
  const w = world();
  writeFileSync(join(w.root, ".askflow", "askflow.config.json"), "{");
  refused(w.edit("src/a.js"), /configuration of this project's ledger is not valid/);
  allowed(w.edit(".askflow/askflow.config.json"));
});

test("a fault in the check refuses the change where it is on, and says so", () => {
  const w = world({ board: "none" });
  w.log(OPENED); w.ok("start", "A-0001");
  const r = w.pre("Bash", { command: { toString: 1 } });
  refused(r, /the check failed, so the change was refused/);
});

// ── Install ─────────────────────────────────────────────────────────────────────────────────────────────
test("the hook is installed only while some folder has it on, and uninstall removes it", () => {
  const w = world({ on: false });
  const hooks = () => JSON.parse(readFileSync(join(w.claude, "settings.json"), "utf8")).hooks ?? {};
  w.ok("install", "--hooks", "--yes");
  assert.equal(hooks().PreToolUse, undefined);
  assert.match(w.ok("work", "on"), /not installed yet: askflow install --hooks/);
  w.ok("install", "--hooks", "--yes");
  assert.equal(hooks().PreToolUse.length, 1);
  assert.equal(hooks().PostToolUse[0].matcher, "mcp__.*");
  assert.doesNotMatch(w.ok("work", "status"), /not installed/);
  w.ok("install", "--hooks", "--yes");
  assert.equal(hooks().PreToolUse.length, 1);
  // The installed command, run as Claude Code runs it.
  const r = spawnSync("sh", ["-c", hooks().PreToolUse[0].hooks[0].command], { encoding: "utf8", env: w.env, input: JSON.stringify({ hook_event_name: "PreToolUse", cwd: w.root, tool_name: "Write", tool_input: { file_path: join(w.root, "a.js") } }) });
  assert.match(r.stdout, /"permissionDecision":"deny"/);
  w.ok("work", "off");
  w.ok("install", "--hooks", "--yes");
  assert.equal(hooks().PreToolUse, undefined);
  w.ok("work", "on"); w.ok("install", "--hooks", "--yes");
  w.ok("uninstall", "--hooks", "--yes");
  assert.doesNotMatch(readFileSync(join(w.claude, "settings.json"), "utf8"), /askflow/);
});

test("patterns: a bare name at any depth, a path from the root", () => {
  assert.ok(isExempt("a/b/README.MD", ["*.md"]));
  assert.ok(isExempt("docs/x/y.html", ["docs/**"]));
  assert.ok(!isExempt("src/docs/y.js", ["docs/**"]));
});
