// Gate 0's control in code. Pure: assist.mjs keeps the state and the hook calls this.
//
// While new work is waiting for its prompt check, a change to the project waits too: editing and writing
// files, and any command that is not clearly a read. Reading, searching, launching the Preparer and every
// askflow command go through, and so does writing the contract itself (a file ending in .contract.md).
// It only ever denies or says nothing: it never grants a permission the agent's own settings would ask for.

export const WORK_REASON = [
  "askflow gate 0: this is new work and its prompt has not been checked, so changes wait. Do this first:",
  "1. Launch the askflow-preparer agent with the user's literal text.",
  "2. Write the ten-section contract to a file ending in .contract.md (or pass it on standard input with -).",
  "3. Run `askflow prompt check <file>` until it says «Contract OK». Then retry this.",
  "If the change is trivial, run `askflow work trivial \"<why it needs no contract>\"` instead.",
  "Reading, searching, the Preparer and askflow commands are always allowed.",
].join("\n");

const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const CONTRACT_FILE = /\.contract\.md$/;

// Words of each simple command, or null when the line has something it will not judge: command substitution,
// a subshell, a background job, an output redirect other than to /dev/null, an unclosed quote.
const segments = (line) => {
  const segs = [[]];
  let w = null, q = null;
  const push = () => { if (w !== null) { segs.at(-1).push(w); w = null; } };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q === "'") { if (c === "'") q = null; else w += c; continue; }
    if (q === '"') {
      if (c === '"') q = null;
      else if (c === "`" || (c === "$" && line[i + 1] === "(")) return null;
      else if (c === "\\") w += line[++i] ?? "";
      else w += c;
      continue;
    }
    if (c === "'" || c === '"') { q = c; w ??= ""; continue; }
    if (c === "\\") { w = (w ?? "") + (line[++i] ?? ""); continue; }
    if (c === "`" || (c === "$" && line[i + 1] === "(")) return null;
    if (/\s/.test(c)) { push(); continue; }
    if (c === ">") {
      const rest = line.slice(i);
      const fd = w === null || /^[12]$/.test(w);
      const m = /^>&[12](?=\s|$|[;|&])/.exec(rest) ?? /^>>?\s*\/dev\/null(?=\s|$|[;|&])/.exec(rest);
      if (!fd || !m) return null;
      w = null; i += m[0].length - 1;
      continue;
    }
    if (c === "<") { if (line[i + 1] === "(" || line[i + 1] === "<") return null; push(); segs.at(-1).push("<"); continue; }
    if (c === ";" || c === "|" || c === "&") {
      push();
      if (c === "&" && line[i + 1] !== "&") return null;
      if (line[i + 1] === c) i++;
      segs.push([]);
      continue;
    }
    if ("(){}".includes(c)) return null;
    w = (w ?? "") + c;
  }
  if (q) return null;
  push();
  return segs;
};

const SIMPLE = new Set(["ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "pwd", "cd", "echo", "printf", "which",
  "type", "file", "stat", "du", "df", "date", "whoami", "uname", "uniq", "cut", "tr", "nl", "diff", "cmp", "jq", "basename",
  "dirname", "realpath", "readlink", "true", "column"]);
const GIT = new Set(["log", "status", "diff", "show", "blame", "rev-parse", "ls-files", "ls-tree", "grep", "describe", "shortlog", "cat-file"]);
const GIT_BRANCH_FLAGS = new Set(["-a", "-r", "-v", "-vv", "--all", "--remotes", "--verbose", "--list", "--show-current"]);
const FIND_WRITES = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls"]);

const readOnlyCommand = (words) => {
  const cmd = (words[0] ?? "").split("/").at(-1);
  const args = words.slice(1);
  if (cmd === "askflow") return true;
  if (SIMPLE.has(cmd)) return true;
  if (cmd === "sort" || cmd === "tree") return !args.some((a) => /^-o|^--output/.test(a));
  if (cmd === "find") return !args.some((a) => FIND_WRITES.has(a));
  if (cmd === "sed") return !args.some((a) => /^--in-place|^-[a-zA-Z]*i/.test(a) || /(?:^|[;}\s])[wWe](?:\s|$)/.test(a));
  if (cmd === "git") {
    const [sub, ...more] = args;
    if (more.some((a) => /^--output/.test(a))) return false;
    if (GIT.has(sub)) return true;
    if (sub === "branch") return more.every((a) => GIT_BRANCH_FLAGS.has(a));
    if (sub === "tag") return more.every((a) => a === "-l" || a === "--list");
    if (sub === "remote") return more.every((a) => a === "-v");
    if (sub === "stash") return more[0] === "list";
    return false;
  }
  return false;
};

// True only when every part of the command clearly reads. A here-document is allowed only into askflow
// (it is how a contract is passed on standard input), and its body is data, never parsed as commands.
export const isReadOnlyCommand = (command) => {
  if (typeof command !== "string" || !command.trim()) return false;
  const lines = command.split("\n");
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(lines[i]);
    if (!m) { kept.push(lines[i]); continue; }
    const line = lines[i].slice(0, m.index) + lines[i].slice(m.index + m[0].length);
    const segs = segments(line);
    if (!segs || segs.filter((s) => s.length).length !== 1 || segs.find((s) => s.length)[0] !== "askflow") return false;
    let j = i + 1;
    while (j < lines.length && (m[0].startsWith("<<-") ? lines[j].trim() : lines[j]) !== m[2]) j++;
    if (j >= lines.length) return false;
    kept.push(line);
    i = j;
  }
  let any = false;
  for (const line of kept) {
    const segs = segments(line);
    if (!segs) return false;
    for (const s of segs) {
      const words = s.filter((w, k) => w !== "<" && s[k - 1] !== "<");
      if (!words.length) continue;
      if (words[0].includes("=")) return false; // an environment assignment in front of a command
      if (!readOnlyCommand(words)) return false;
      any = true;
    }
  }
  return any;
};

// → { allow: true } (say nothing) · { allow: false, reason }
export const decideTool = (tool, input, { pending }) => {
  if (!pending) return { allow: true };
  if (EDITS.has(tool)) {
    const path = input?.file_path ?? input?.notebook_path;
    return typeof path === "string" && CONTRACT_FILE.test(path) ? { allow: true } : { allow: false, reason: WORK_REASON };
  }
  if (tool === "Bash") return isReadOnlyCommand(input?.command) ? { allow: true } : { allow: false, reason: WORK_REASON };
  return { allow: true };
};
