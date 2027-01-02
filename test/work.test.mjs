// The work control: no code changes without an open item whose task is in progress.
// Every test uses temporary folders for ASKFLOW_HOME and ASKFLOW_CLAUDE_HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, chmodSync, statSync, symlinkSync, lstatSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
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
  w.ok("work", "off"); w.ok("board", "move", "T-1", "Done"); w.ok("work", "on");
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
  const writes = (c) => readCommand(c).commands.flatMap((x) => [...x.writes, ...(x.copy ? [x.copy.to] : [])]);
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

// ── Merging: the person's order ─────────────────────────────────────────────────────────────────────────
const asked = (r, re) => { assert.equal(r?.permissionDecision, "ask", JSON.stringify(r)); assert.match(r.permissionDecisionReason, re); };

test("a merge asks the person, however it is written", () => {
  const w = world({ board: "none" });
  w.config((c) => { c.project.mergeAuthority = "Ana"; });
  for (const c of ["gh pr merge 11 --squash", "gh -R o/r pr merge 11", "cd src && gh pr merge 11", "timeout 60 gh pr merge 11 --auto", "bash -c 'gh pr merge 11'", "gh api -X PUT repos/o/r/pulls/11/merge"])
    asked(w.bash(c), /merge pull request 11.*Ana/);
  for (const c of ['gh pr merge "$N"', "gh api graphql -f query='mutation { mergePullRequest(input: {}) { x } }'", "glab mr merge", "echo ok; (gh pr merge)"]) asked(w.bash(c), /merge a pull request/);
  for (const c of ["gh pr view 11", "gh pr create --title merge", "gh api repos/o/r/pulls/11/merge", "gh pr merge --help", "grep -rn 'gh pr merge' docs", "git commit --allow-empty -m 'gh pr merge 11'", "git merge other"]) allowed(w.bash(c));
  asked(w.pre("mcp__github__merge_pull_request", { owner: "o", repo: "r", pullNumber: 11 }), /pull request 11 of o\/r/);
  asked(w.pre("mcp__app__set_auto_merge", {}), /merge/);
  for (const t of ["get_merge_status", "list_pull_requests", "merge_labels", "create_pull_request"]) allowed(w.pre(`mcp__github__${t}`, {}));
});

test("a push straight to the integration branch asks; to a working branch it does not", () => {
  const w = world({ board: "none" });
  w.config((c) => { c.project.integrationBranch = "dev"; });
  asked(w.bash("git push"), /push straight to main/);
  for (const c of ["git push origin HEAD:dev", "git push origin +x:refs/heads/dev", "git push -u origin dev", `git -C ${w.root} push origin HEAD`, "git push --all"]) asked(w.bash(c), /push straight to/);
  w.git("switch", "-q", "-c", "feat/x");
  for (const c of ["git push", "git push -u origin feat/x", "git push origin HEAD", "git push --dry-run origin main", "git push origin main:backup"]) allowed(w.bash(c));
});

test("another repository's merge is that repository's business, and ours is asked from anywhere", () => {
  const w = world({ board: "none" });
  w.config((c) => { c.project.repo = "acme/portal"; });
  allowed(w.bash("gh pr merge 3 -R acme/other"));
  w.cwd = w.t;
  asked(w.bash("gh pr merge 3 -R acme/portal"), /pull request 3 of acme\/portal/);
  asked(w.bash("gh pr merge https://github.com/acme/portal/pull/3"), /pull request 3/);
  allowed(w.bash("gh pr merge 3"));
});

test("only the person can let merges through", () => {
  const w = world({ board: "none" });
  refused(w.bash("askflow work merges allow"), /only the person/);
  w.ok("work", "merges", "allow");
  allowed(w.bash("gh pr merge 11"));
  assert.match(w.ok("work", "status"), /go through without asking/);
  w.ok("work", "merges", "ask");
  asked(w.bash("gh pr merge 11"), /merge pull request 11/);
  w.ok("work", "off");
  allowed(w.bash("gh pr merge 11"));
});

test("a command that both writes code without an item and merges is refused, not asked", () => {
  refused(world().bash("gh pr merge 11; echo x > src/a.js"), /no item is started/);
});

// ── Done on the board: only after verification ──────────────────────────────────────────────────────────
test("board tool: a task is done only when its items are verified", () => {
  const w = mcpWorld();
  const done = (o = { id: "EMM-46", state: "Done" }) => w.pre("mcp__linear__update_issue", o);
  refused(done(), /A-0001 is not verified in the ledger.*gate 5/);
  refused(done({ issueIds: ["EMM-46"], status: { name: "done" } }), /A-0001/);
  allowed(done({ id: "EMM-46", state: "In Progress" }));
  allowed(done({ id: "EMM-99", state: "Done" }));
  allowed(w.pre("mcp__other__update_issue", { id: "EMM-46", state: "Done" }));
  // The state given as an identifier cannot be read before the call: the board's answer is checked.
  const after = JSON.parse(w.answer("mcp__linear__update_issue", { id: "EMM-46", status: "Done" }));
  assert.equal(after.decision, "block"); assert.match(after.reason, /A-0001 is not verified.*Put it back/s);
  assert.equal(w.answer("mcp__linear__get_issue", { id: "EMM-46", status: "Done" }), "");
  w.log({ item: "A-0001", type: "closed" });
  allowed(done()); // verify: false, so closed is enough
});

test("an item that requires verification is not done by closing it; one moved to another task stops counting", () => {
  const w = mcpWorld();
  const done = () => w.pre("mcp__linear__update_issue", { id: "EMM-46", state: "Done" });
  w.log({ item: "A-0001", type: "closed" });
  w.log({ ...OPENED, verify: true }); w.log({ item: "A-0002", type: "linked", task: "EMM-46" });
  w.log({ item: "A-0002", type: "closed" });
  refused(done(), /A-0002 is not verified/);
  w.log({ item: "A-0002", type: "linked", task: "EMM-50" });
  allowed(done());
});

test("Markdown board: the command, an edit by hand and the shell follow the same rule", () => {
  const w = world();
  w.log(OPENED); w.ok("board", "add", "Export", "--item", "A-0001");
  const file = join(w.root, "BOARD.md"), text = readFileSync(file, "utf8"), line = "- [ ] T-1 · Export (A-0001)";
  assert.match(w.cli("board", "move", "T-1", "Done").stderr, /A-0001 is not verified/);
  assert.match(w.cli("board", "add", "Again", "--item", "A-0001", "--state", "Done").stderr, /A-0001 is not verified/);
  assert.equal(readFileSync(file, "utf8"), text);
  const moved = text.replace(line + "\n", "").replace("## Done\n", `## Done\n\n${line}\n`);
  refused(w.pre("Write", { file_path: file, content: moved }), /T-1 cannot be done/);
  refused(w.pre("Edit", { file_path: file, old_string: "## To do", new_string: "## Done" }), /T-1 cannot be done/);
  allowed(w.pre("Edit", { file_path: file, old_string: line, new_string: `${line}\n  a note` }));
  refused(w.bash("sed -i '' 's/To do/Done/' BOARD.md"), /askflow board move/);
  w.log({ item: "A-0001", type: "verified", evidence: "seen" });
  w.ok("board", "move", "T-1", "Done");
});

// ── From the independent review ─────────────────────────────────────────────────────────────────────────
const started = (o = {}) => { const w = world({ board: "none", ...o }); w.log(OPENED); w.log(OPENED); return w; };

test("reading a board's answer: Jira, ClickUp, Notion and Asana say the state in their own way", () => {
  const one = (o) => readBoardAnswer("get_task", o).tasks[0];
  const jira = { id: "10001", key: "PROJ-1", fields: { status: { name: "In Progress", statusCategory: { key: "indeterminate", name: "In Progress" } }, customfield_10020: [{ id: 37, name: "Sprint 4", state: "active", boardId: 2 }] } };
  assert.deepEqual(one(jira), { ids: ["10001", "PROJ-1"], state: "In Progress", sprint: ["37", "Sprint 4"] });
  assert.deepEqual(readBoardAnswer("getJiraIssue", jira).sprints, [{ ids: ["37"], name: "Sprint 4", active: true }]);
  assert.deepEqual(one({ id: "86abc", custom_id: "PROJ-1", status: { status: "in progress", type: "custom" } }), { ids: ["86abc", "PROJ-1"], state: "in progress", sprint: [] });
  const notion = one({ object: "page", id: "0f0e0d0c-1111-4222-8333-444455556666", properties: { Estado: { type: "status", status: { name: "In progress" } }, ID: { type: "unique_id", unique_id: { prefix: "TSK", number: 7 } }, Sprint: { type: "relation", relation: [{ id: "s-9" }] } } });
  assert.equal(notion.state, "In progress"); assert.ok(notion.ids.includes("TSK-7")); assert.deepEqual(notion.sprint, ["s-9"]);
  assert.equal(one({ gid: "1200", memberships: [{ project: { gid: "1" }, section: { gid: "2", name: "In progress" } }] }).state, "In progress");
});

test("a Jira task opens the change, in its sprint, and cannot be done unverified", () => {
  const w = mcpWorld("active sprint");
  const jira = (name) => ({ id: "10001", key: "EMM-46", fields: { status: { name }, customfield_10020: [{ id: 37, name: "Sprint 4", state: "active", boardId: 2 }] } });
  w.answer("mcp__linear__getJiraIssue", jira("To Do"));
  refused(w.edit("src/a.js"), /EMM-46 is in «To Do»/);
  w.answer("mcp__linear__getJiraIssue", jira("In Progress"));
  allowed(w.edit("src/a.js"));
  assert.match(w.answer("mcp__linear__transitionJiraIssue", jira("Done")), /"decision":"block"/);
  refused(w.pre("mcp__linear__update_task", { task_gid: "EMM-46", completed: true }), /A-0001 is not verified/);
});

test("a command is judged by the branch it switches to and the item it starts", () => {
  const w = started();
  w.git("add", "."); w.git("commit", "-q", "-m", "ledger"); w.git("switch", "-q", "-c", "feat");
  for (const c of ["git switch main && git merge feat && git push", "git checkout main && git pull && git merge --no-ff feat && git push origin HEAD", "git switch - && git push"]) asked(w.bash(c), /push straight to main/);
  w.git("switch", "-q", "main");
  allowed(w.bash("git checkout -b other && git push -u origin HEAD"));
  allowed(w.bash("git switch feat && git push"));
  writeFileSync(join(w.root, "src", "a.js"), "1\n");
  allowed(w.bash("git switch -c fix/x-a0001 && git add -A && git commit -m x"));
  refused(w.bash("git checkout src/a.js; git add -A && git commit -m x"), /on «main»/);
  allowed(w.bash("askflow start A-0001 && echo x > src/a.js"));
  refused(w.bash("askflow start A-0099; echo x > src/a.js"), /A-0099 is not in the ledger/);
});

test("shell: quotes inside $( ), comparisons and arithmetic are not redirections; what $( ) runs is read", () => {
  const w = started();
  for (const c of ['git commit --allow-empty -m "$(cat <<\'EOF\'\nfix: run "npm test > log" first, don\'t skip (it)\nEOF\n)"', 'x="$(grep "c > d" README.md)"', 'echo "$(awk "{ if (x > y) print }" f)"',
    'gh pr create --body "$(cat <<EOF\nDo not run "gh pr merge 5" or `x > y`\nEOF\n)"', '[[ "$a" > b ]] && echo yes', "if (( a > b )); then echo yes; fi", 'echo $(( 1 > 0 ))', 'echo "${x:-a > b}"',
    "perl -MList::Util=sum -ne 'print' src/a.js", "perl -Mstrict -ne 'print' src/a.js", "echo $'it\\'s > x'"]) allowed(w.bash(c));
  for (const c of ['out="$(gh pr merge 5 2>&1)"', "x=`gh pr merge 5`", 'echo "a $(echo "b $(gh pr merge 5)")"']) asked(w.bash(c), /merge pull request 5/);
  refused(w.bash('echo "$(echo x > src/a.js)"'), /src\/a\.js/);
});

test("git commit: only what goes in counts, however it is named", () => {
  const w = started();
  writeFileSync(join(w.root, "src", "a.js"), "1\n"); writeFileSync(join(w.root, "docs", "a.md"), "1\n");
  w.git("add", "."); w.git("commit", "-q", "-m", "base");
  writeFileSync(join(w.root, "src", "a.js"), "2\n"); writeFileSync(join(w.root, "docs", "a.md"), "2\n");
  for (const c of ["git add docs/a.md && git commit -m docs", "cd docs && git add . && git commit -m docs", "git commit -m docs -- docs/a.md"]) allowed(w.bash(c));
  for (const c of ["git commit -m x src/a.js", "git commit -m x -- src/a.js", "git commit -o src/a.js -m x", "git commit -am x", "git add src && git commit -m x", 'git add "$F" && git commit -m x', "cd src && git add a.js && git commit -m x"]) refused(w.bash(c), /src\/a\.js/);
  w.git("add", "src/a.js");
  allowed(w.bash("git commit -m docs -- docs/a.md"));
  refused(w.bash("git commit -i docs/a.md -m docs"), /src\/a\.js/);
});

test("in the middle of a rebase the branch is the one being rebased", () => {
  const w = started();
  const put = (t) => { writeFileSync(join(w.root, "src", "a.js"), t); w.git("add", "."); w.git("commit", "-q", "-m", t); };
  put("1"); w.git("switch", "-q", "-c", "feat"); put("2"); w.ok("start", "A-0001");
  w.git("switch", "-q", "main"); put("3"); w.git("switch", "-q", "feat");
  spawnSync("git", ["rebase", "main"], { cwd: w.root, env: w.env });
  assert.notEqual(spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: w.root }).status, 0);
  allowed(w.edit("src/a.js"));
});

test("each branch keeps its own start, and a finished item does not stop the others", () => {
  const w = started();
  w.git("switch", "-q", "-c", "one"); w.ok("start", "A-0001", "A-0002");
  w.git("switch", "-q", "-c", "two"); w.ok("start", "A-0002");
  w.git("switch", "-q", "one");
  allowed(w.edit("src/a.js"));
  w.log({ item: "A-0001", type: "verified", evidence: "seen" });
  allowed(w.edit("src/a.js"));
});

test("MCP tools: «merge request» is a thing, not a merge; commits on the main branch and files written here count", () => {
  const w = started();
  for (const t of ["create_merge_request", "update_merge_request", "create_merge_request_note", "approve_merge_request", "bitbucket_get_merge_request", "listMergeRequests"]) allowed(w.pre(`mcp__gitlab__${t}`, {}));
  for (const t of ["merge_merge_request", "accept_merge_request", "mergePullRequest", "enable_pr_auto_merge"]) asked(w.pre(`mcp__gitlab__${t}`, {}), /merge/);
  asked(w.pre("mcp__github__push_files", { owner: "o", repo: "r", branch: "main", files: [] }), /push straight to main/);
  allowed(w.pre("mcp__github__push_files", { owner: "o", repo: "r", branch: "feat", files: [] }));
  refused(w.pre("mcp__filesystem__write_file", { path: join(w.root, "src", "a.js"), content: "x" }), /src\/a\.js/);
  for (const [t, p] of [["write_file", "docs/a.md"], ["read_file", "src/a.js"]]) allowed(w.pre(`mcp__filesystem__${t}`, { path: join(w.root, p) }));
});

test("askflow's settings keep their permissions and their link, and are never written by two at once", async () => {
  const w = world({ board: "none", on: false });
  const file = join(w.home, "settings.json"), target = join(w.t, "dotfiles.json");
  writeFileSync(target, '{"guard":{"terms":[]}}', { mode: 0o600 }); rmSync(file, { force: true }); symlinkSync(target, file);
  w.ok("work", "on"); w.ok("work", "merges", "allow");
  assert.ok(lstatSync(file).isSymbolicLink());
  assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), { guard: { terms: [] }, work: { folders: [w.root], merges: [w.root] } });
  const dirs = Array.from({ length: 8 }, (_, i) => { const d = join(w.t, `d${i}`); mkdirSync(d); return d; });
  await Promise.all(dirs.map((d) => new Promise((done) => spawn("node", [BIN, "work", "on", d], { cwd: w.root, env: w.env }).on("exit", done))));
  assert.equal(JSON.parse(readFileSync(target, "utf8")).work.folders.length, 9);
});

test("board answers that arrive together are all kept", async () => {
  const w = mcpWorld();
  await Promise.all(Array.from({ length: 10 }, (_, i) => new Promise((done) => {
    const p = spawn("node", [BIN, "hook", "work"], { cwd: w.root, env: w.env }); p.on("exit", done);
    p.stdin.end(JSON.stringify({ hook_event_name: "PostToolUse", cwd: w.root, tool_name: "mcp__linear__get_issue", tool_input: {}, tool_response: [{ type: "text", text: JSON.stringify({ id: `T-${i}`, status: "Todo" }) }] }));
  })));
  const f = spawnSync("sh", ["-c", `cat ${join(w.home, "work")}/board-*.json`], { encoding: "utf8" }).stdout;
  assert.equal(JSON.parse(f).tasks.length, 10);
});

test("settings that cannot be read refuse code in projects with a ledger, and nothing else", () => {
  const w = started();
  writeFileSync(join(w.home, "settings.json"), "{ bad");
  refused(w.edit("src/a.js"), /settings\.json is not valid JSON/);
  allowed(w.edit("docs/a.md")); allowed(w.bash("ls")); allowed(w.edit(join(w.t, "elsewhere.js")));
});

test("folders: documentation and ignored ones are free; files copied into the project are not", () => {
  const w = started();
  writeFileSync(join(w.root, ".gitignore"), "dist/\n");
  for (const c of ["cp /tmp/x.png docs/", "mv notes.md docs", "rm -rf dist", "rm -rf dist/", "rm -rf dist/*", "cp /tmp/a.md ."]) allowed(w.bash(c));
  for (const c of ["cp /tmp/a.js .", "cp /tmp/a.js src", "mv src/a.js docs/"]) refused(w.bash(c), /a\.js/);
});

test("shell: patterns, find -exec and a cd inside ( ) do not hide what is written", () => {
  const w = started();
  for (const c of ["rm src/*.js", "rm src/{a,b}.js", "find src -name '*.js' -exec sed -i s/a/b/ {} +", "find src -type f -exec rm {} \\;", "(cd /tmp && ls); echo x > src/a.js", "git rm src/a.js", "git mv src/a.js src/b.js"]) refused(w.bash(c), /src\//);
  for (const c of ["rm *.{md,txt}", "find . -name '*.md' -exec sed -i s/a/b/ {} +", "find src -name '*.js' -exec grep x {} +", "(cd /tmp && echo x > a.js)"]) allowed(w.bash(c));
});

test("pushes: a branch named by a command, tags, and a branch that follows main", () => {
  const w = started();
  for (const c of ['git push origin "$(git branch --show-current)"', 'B=main; git push origin $B', 'git push origin "HEAD:$B"']) asked(w.bash(c), /push straight to main/);
  for (const c of ["git push --tags", "git push origin --tags", "git push origin v1.0"]) allowed(w.bash(c));
  w.git("switch", "-q", "-c", "feat");
  allowed(w.bash('git push origin "$(git branch --show-current)"'));
  allowed(w.bash("git push"));
  w.git("config", "branch.feat.remote", "origin"); w.git("config", "branch.feat.merge", "refs/heads/main"); w.git("config", "push.default", "upstream");
  asked(w.bash("git push"), /push straight to main/);
});

test("with no repository configured, the remote says which one is ours", () => {
  const w = started();
  w.git("remote", "add", "origin", "git@github.com:acme/portal.git");
  allowed(w.bash("gh pr merge 3 -R acme/other"));
  asked(w.bash("gh pr merge 3 -R acme/portal"), /pull request 3/);
});

test("the agent cannot turn it off from another folder, and its settings ask", () => {
  const w = started();
  w.cwd = w.t;
  refused(w.bash(`askflow work off ${w.root}`), /only the person/);
  refused(w.bash(`npx askflow-cli work off ${w.root}`), /only the person/);
  asked(w.edit(join(w.home, "settings.json")), /askflow's own settings/);
  asked(w.bash(`echo '{}' > ${join(w.home, "settings.json")}`), /askflow's own settings/);
});

test("second review: unstaging first, loops and case, quoted brackets, options with a value", () => {
  const w = started();
  writeFileSync(join(w.root, "src", "a.js"), "1\n"); writeFileSync(join(w.root, "docs", "a.md"), "1\n"); writeFileSync(join(w.root, ".gitignore"), "node_modules\n");
  w.git("add", "."); w.git("commit", "-q", "-m", "base");
  writeFileSync(join(w.root, "src", "a.js"), "2\n"); writeFileSync(join(w.root, "docs", "a.md"), "2\n"); w.git("add", "src");
  for (const c of ["git reset -q", "git reset HEAD src/a.js", "git restore --staged src", "git stash -- src"]) allowed(w.bash(`${c} && git add docs/a.md && git commit -m docs`));
  for (const c of ["git reset docs", "git reset -q && git add src", "git reset --soft HEAD"]) refused(w.bash(`${c} && git commit -m x`), /src\/a\.js/);
  for (const c of ["for ((i=10;i>n;i--)); do echo; done", 'x="$(case $1 in a) echo "p > q";; esac)"', "find . -path '*/node_modules/*' -delete"]) allowed(w.bash(c));
  for (const c of ["printf '[[' > src/a.js", "grep '[[' x && echo y > src/a.js", "sudo -u me cp /tmp/x src/a.js", "xargs -n 1 rm src/a.js", 'x="$(case $1 in a) echo p > src/a.js;; esac)"']) refused(w.bash(c), /src\/a\.js/);
  refused(w.bash('askflow start "$ID" && echo x > src/a.js'), /no item is started/);
  for (const t of ["upload_file", "send_file", "open_file", "attach_file"]) allowed(w.pre(`mcp__x__${t}`, { path: join(w.root, "src", "a.js") }));
});

test("a comment that names the task says nothing about its state", () => {
  const w = mcpWorld();
  w.answer("mcp__linear__get_issue", { id: "EMM-46", status: "In Progress" });
  w.answer("mcp__linear__add_comment", { id: "c1", task_id: "EMM-46", status: "open" });
  allowed(w.edit("src/a.js"));
});
