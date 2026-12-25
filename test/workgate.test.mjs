// Gate 0's control in code, the pure part: which tool calls wait until the prompt has been checked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isReadOnlyCommand, decideTool, WORK_REASON } from "../src/workgate.mjs";

test("read-only commands: reading, searching and git history", () => {
  for (const c of ["ls -la", "cat src/a.js", "head -20 x | grep foo", "git log --oneline -5", "git status", "git diff HEAD~1",
    "git show HEAD:src/a.js", "rg login src", "find . -name '*.js'", "wc -l src/*.js", "tail -30 logs/errors.log; git show HEAD | tail -20",
    "git show --stat HEAD && ls", "sed -n 1,20p a.js", "grep -rn x . 2>/dev/null", "cd src && ls", "pwd", "git branch", "git branch --show-current",
    "jq .name package.json", "sort a | uniq -c", "echo hi"])
    assert.equal(isReadOnlyCommand(c), true, c);
});

test("anything that writes, runs code or cannot be read safely is not read-only", () => {
  for (const c of ["rm -rf build", "echo x > a.js", "cat a >> b", "npm install", "node script.js", "sed -i 's/a/b/' a.js", "git commit -m x",
    "git checkout -- a.js", "git branch -D old", "find . -delete", "find . -exec rm {} \\;", "ls $(rm -rf x)", "ls `rm x`", "tee a.js",
    "xargs rm", "mv a b", "FOO=1 ls", "git push", "ls | sh", "git -C . commit", "awk '{system(\"rm x\")}'", "ls &", ""])
    assert.equal(isReadOnlyCommand(c), false, c);
});

test("askflow commands are always allowed, also with a here-document holding the contract", () => {
  assert.equal(isReadOnlyCommand("askflow prompt check c.contract.md"), true);
  assert.equal(isReadOnlyCommand("askflow work trivial \"rename a button label\""), true);
  assert.equal(isReadOnlyCommand("askflow prompt check - <<'EOF'\n<goal>\nFix it > now; rm -rf x [prompt]\n</goal>\nEOF"), true, "the body of a here-document is data");
  assert.equal(isReadOnlyCommand("askflow prompt check - <<'EOF'\nx\nEOF\nrm -rf src"), false, "what follows the here-document is checked");
  assert.equal(isReadOnlyCommand("askflow status; rm -rf src"), false);
  assert.equal(isReadOnlyCommand("cat <<EOF > a.js\nx\nEOF"), false, "a here-document into a file is a write");
});

test("with nothing pending, every call goes through without a word", () => {
  for (const [tool, input] of [["Edit", { file_path: "a.js" }], ["Bash", { command: "rm -rf x" }], ["Write", { file_path: "b.js" }]])
    assert.deepEqual(decideTool(tool, input, { pending: false }), { allow: true });
});

test("new work pending: edits, writes and non-reading commands are denied, with what to do", () => {
  for (const [tool, input] of [["Edit", { file_path: "src/a.js" }], ["Write", { file_path: "src/b.js" }], ["MultiEdit", { file_path: "a.js" }],
    ["NotebookEdit", { notebook_path: "n.ipynb" }], ["Bash", { command: "npm install left-pad" }], ["Bash", { command: "echo x > a.js" }]]) {
    const r = decideTool(tool, input, { pending: true });
    assert.equal(r.allow, false, tool);
    assert.equal(r.reason, WORK_REASON);
  }
  assert.match(WORK_REASON, /^askflow gate 0/);
  assert.match(WORK_REASON, /askflow-preparer/);
  assert.match(WORK_REASON, /askflow prompt check/);
  assert.match(WORK_REASON, /askflow work trivial/);
});

test("new work pending: reading, searching, the Preparer, askflow and the contract file are allowed", () => {
  for (const [tool, input] of [["Read", { file_path: ".env" }], ["Grep", { pattern: "x" }], ["Glob", { pattern: "**" }],
    ["Agent", { subagent_type: "askflow-preparer", prompt: "x" }], ["Task", { subagent_type: "askflow-preparer" }],
    ["Bash", { command: "git log -5" }], ["Bash", { command: "askflow prompt check login.contract.md" }],
    ["Write", { file_path: "/tmp/login.contract.md" }], ["Edit", { file_path: "work/login.contract.md" }],
    ["WebSearch", { query: "x" }], ["AskUserQuestion", {}]])
    assert.equal(decideTool(tool, input, { pending: true }).allow, true, `${tool} ${JSON.stringify(input)}`);
  assert.equal(decideTool("Write", { file_path: "contract.md.js" }, { pending: true }).allow, false);
  assert.equal(decideTool("Bash", { command: 42 }, { pending: true }).allow, false, "a command it cannot read waits too");
});
