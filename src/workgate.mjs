// The work control, the part that decides: which files a command changes, what a board's answer proves, and
// what keeps an item from being worked on. Pure: no file access, no git, no clock of its own.
import { globToRegExp } from "./files.mjs";

const DONE = ["verified", "closed"];
export const EVIDENCE_HOURS = 24;

// "In progress", "in_progress" and "IN-PROGRESS" are the same state.
export const norm = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/[\s_-]+/g, "");
export const isState = (state, list) => list.some((s) => norm(s) === norm(state));

// ── Files ───────────────────────────────────────────────────────────────────────────────────────────────
// A pattern without a slash is a file name at any depth; one with a slash starts at the project root.
export const isExempt = (rel, patterns) => patterns.some((p) => {
  const re = new RegExp(globToRegExp(p).source, "i");
  return p.includes("/") ? re.test(rel) : re.test(rel.split("/").at(-1));
});

// ── Shell ───────────────────────────────────────────────────────────────────────────────────────────────
// Enough of a shell lexer to see what a command writes: words with their quotes resolved, operators, and
// here-documents skipped (their text is data). A word that depends on a variable, a substitution or a
// pattern has `known: false`: its value cannot be told here.
const lex = (text) => {
  const out = [], docs = [];
  let i = 0, word = null;
  const add = (c) => { word ??= { word: "", known: true }; word.word += c; };
  const end = () => { if (word) { out.push(word); if (docs.at(-1)?.wait) { docs.at(-1).end = word.word; docs.at(-1).wait = false; } word = null; } };
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") { if (text[i + 1] !== "\n") add(text[i + 1] ?? ""); i += 2; continue; }
    if (c === "'") { const e = text.indexOf("'", i + 1); add(text.slice(i + 1, e < 0 ? undefined : e)); i = e < 0 ? text.length : e + 1; continue; }
    if (c === '"') {
      add(""); i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\" && /["\\$`]/.test(text[i + 1] ?? "")) i++;
        else if (text[i] === "$" || text[i] === "`") word.known = false;
        add(text[i++]);
      }
      i++; continue;
    }
    if (c === "\n") {
      end(); out.push({ op: ";" }); i++;
      for (const d of docs.splice(0)) for (;;) {
        const e = text.indexOf("\n", i), line = text.slice(i, e < 0 ? undefined : e);
        i = e < 0 ? text.length : e + 1;
        if ((d.tabs ? line.replace(/^\t+/, "") : line) === d.end || i >= text.length) break;
      }
      continue;
    }
    if (/\s/.test(c)) { end(); i++; continue; }
    if (c === "#" && !word) { const e = text.indexOf("\n", i); i = e < 0 ? text.length : e; continue; }
    const op = /^(?:&>>|&>|<<<|<<-|<<|>>|>\||>&|<&|&&|\|\||\|&|[;|&()<>])/.exec(text.slice(i))?.[0];
    if (op) {
      if (word && /^[<>]/.test(op) && /^\d+$/.test(word.word)) word = null; // 2> : a descriptor, not a word
      end(); out.push({ op }); i += op.length;
      if (op === "<<" || op === "<<-") docs.push({ tabs: op === "<<-", wait: true });
      continue;
    }
    add(c);
    if (/[$`*?[{]/.test(c)) word.known = false;
    i++;
  }
  end();
  return out;
};

const REDIRECT = new Set([">", ">>", ">|", "&>", "&>>", ">&"]);
const name = (w) => w?.split("/").at(-1);
const PREFIX = new Set(["sudo", "command", "env", "time", "nohup", "exec", "xargs", "then", "do", "else", "if", "while", "{", "!"]);

// What a command merges or pushes, if anything: { repo, pr } for a pull request, { refs } for a push.
// gh api and curl count only when they write; a push is judged by where it goes (see `pushesTo`).
const MERGE_URL = /(?:^|\/)(?:pulls\/(\d+|[^/\s]*)\/merge|merge_requests\/(\d+|[^/\s]*)\/merge|merges)(?:[?\s]|$)/;
const PR_URL = /^https?:\/\/[^/]+\/(.+?)\/(?:-\/)?(?:pull|merge_requests)\/(\d+)/;
const readMerge = (a) => {
  const words = a.map((w) => w.word), cmd = name(words[0]);
  if (!cmd || ["echo", "printf", "grep", "rg"].includes(cmd)) return null;
  const at = words.findIndex((w) => ["gh", "glab"].includes(name(w)));
  if (at >= 0) {
    const args = words.slice(at + 1);
    const flag = args.findIndex((w) => w === "-R" || w === "--repo");
    const repo = flag >= 0 ? args[flag + 1] : args.find((w) => w.startsWith("--repo="))?.slice(7);
    const i = args.findIndex((w, k) => /^(?:pr|mr)$/.test(w) && /^(?:merge|accept)$/.test(args[k + 1]));
    if (i >= 0) {
      if (args.some((w) => w === "--help" || w === "-h" || w === "--disable-auto")) return null;
      const target = args.slice(i + 2).find((w) => /^#?\d+$/.test(w) || PR_URL.test(w)) ?? "";
      const url = PR_URL.exec(target);
      return { repo: url?.[1] ?? repo ?? "", pr: url?.[2] ?? target.replace("#", "") };
    }
    if (!args.includes("api")) return null;
  } else if (cmd !== "curl") return null;
  if (words.some((w) => /\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeBranch)\b/.test(w))) return { repo: "", pr: "" };
  const url = words.map((w) => MERGE_URL.exec(w)).find(Boolean);
  const method = words.map((w, i) => (/^(?:-X|--method|--request)$/.test(w) ? words[i + 1] : /^(?:-X|--method=|--request=)(.+)/.exec(w)?.[1])).find(Boolean);
  const writes = method ? !/^(?:GET|HEAD)$/i.test(method) : words.some((w) => /^(?:-f|-F|--field|--raw-field|--input|-d|--data.*|--json)$/.test(w));
  return url && writes ? { repo: /repos\/([^/]+\/[^/]+)\//.exec(url.input)?.[1] ?? "", pr: /^\d+$/.test(url[1] ?? url[2] ?? "") ? url[1] ?? url[2] : "" } : null;
};
const PUSH_VALUE = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);
const readPush = (args) => {
  if (args.some((w) => ["-n", "--dry-run", "-h", "--help"].includes(w.word))) return null;
  const plain = args.filter((w, i) => !w.word.startsWith("-") && !PUSH_VALUE.has(args[i - 1]?.word));
  return { every: args.some((w) => ["--all", "--mirror", "--branches"].includes(w.word)), refs: plain.slice(1).filter((w) => w.known).map((w) => w.word), bare: plain.length < 2 };
};
// The branches of `protectedOnes` a push writes to. `branch` is the one checked out.
export const pushesTo = (push, branch, protectedOnes) => {
  if (push.every) return [...protectedOnes];
  const to = push.bare ? [branch] : push.refs.map((r) => r.replace(/^\+/, "").split(":").at(-1).replace(/^refs\/heads\//, "")).map((r) => (r === "HEAD" || r === "@" ? branch : r));
  return [...new Set(to)].filter((b) => protectedOnes.includes(b));
};
// An MCP tool that merges: merge_pull_request, mergePullRequest, set_auto_merge; not get_merge_status.
export const isMergeTool = (tool) => {
  const t = String(tool).replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z]+/);
  return t.includes("merge") && !READS.has(t[0]) && t.some((x) => ["pull", "pr", "mr", "request", "auto"].includes(x));
};
const READS = new Set(["get", "list", "search", "read", "find", "query", "fetch", "view", "show", "check", "describe"]);
export const isReadTool = (tool) => String(tool).replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z]+/).some((x) => READS.has(x));

// command → [{ cwd, writes, commit, merge, push, off }], one entry per simple command that writes files in a way that can be
// read from its text, or that commits. `cwd` is the chain of `cd` before it, null if it cannot be told.
// A script that writes files does not show here: the check on `git commit` is what catches it.
export const readCommand = (command, start = []) => {
  const found = [];
  let cwd = start, argv = [], writes = [], into = null;
  const flush = () => {
    let a = argv.filter((w) => w.word !== "");
    while (a.length && (/^[A-Za-z_]\w*=/.test(a[0].word) || PREFIX.has(a[0].word) || name(a[0].word) === "timeout")) a = a.slice(name(a[0].word) === "timeout" ? 2 : 1);
    const cmd = name(a[0]?.word), args = a.slice(1);
    const plain = args.filter((w) => !w.word.startsWith("-"));
    const has = (re) => args.some((w) => re.test(w.word));
    let commit = null, push = null, off = false;
    const merge = readMerge(a);
    if (["sh", "bash", "zsh"].includes(cmd) || cmd === "eval") { // the script is an argument: read it too
      const i = args.findIndex((w) => /^-[a-z]*c$/.test(w.word));
      const inner = cmd === "eval" ? args.map((w) => w.word).join(" ") : i >= 0 ? args[i + 1]?.word : null;
      if (inner) { const r = readCommand(inner, cwd); found.push(...r.commands); if (r.adds) found.adds = true; }
    }
    if (cmd === "tee") writes.push(...plain);
    else if ((cmd === "sed" && has(/^(?:-[a-zA-Z]*i|--in-place)/)) || (cmd === "perl" && has(/^-[a-zA-Z]*i/))) {
      const script = (w) => /^(?:-[a-zA-Z]*[ef]|--expression|--file)$/.test(w?.word ?? ""); // the next word is the script, not a file
      const files = args.filter((w, i) => !w.word.startsWith("-") && !script(args[i - 1]));
      writes.push(...(args.some((w) => script(w) || /^--(?:expression|file)=/.test(w.word)) ? files : files.slice(1)));
    }
    else if (cmd === "cp" || cmd === "mv") writes.push(...(cmd === "mv" ? plain : plain.slice(-1)));
    else if (cmd === "rm") writes.push(...plain);
    else if (cmd === "git") {
      let i = 0, dir = null;
      for (; i < args.length && args[i].word.startsWith("-"); i++) if (["-C", "-c", "--git-dir", "--work-tree"].includes(args[i].word)) { i++; if (args[i - 1].word === "-C") dir = args[i]; }
      if (args[i]?.word === "commit") commit = { dir: dir ? (dir.known ? dir.word : null) : ".", all: args.slice(i + 1).some((w) => /^(?:-[a-zA-Z]*a[a-zA-Z]*|--all)$/.test(w.word)) };
      if (args[i]?.word === "push") push = { dir: dir ? (dir.known ? dir.word : null) : ".", ...readPush(args.slice(i + 1)) };
      if (push && !push.refs) push = null;
      if (args[i]?.word === "add") found.adds = true;
    } else if (args.some((w, i) => w.word === "work" && (args[i + 1]?.word === "off" || (args[i + 1]?.word === "merges" && args[i + 2]?.word === "allow"))) && (cmd === "askflow" || args.some((w) => /^askflow(?:\.mjs|@.*)?$/.test(name(w.word))))) off = true;
    const targets = writes.filter((w) => w.known).map((w) => w.word);
    if (targets.length || commit || off || merge || push) found.push({ cwd, writes: targets, commit, off, merge, push });
    if (cmd === "cd" && cwd) cwd = plain[0]?.known ? [...cwd, plain[0].word] : null;
    argv = []; writes = [];
  };
  for (const t of lex(String(command ?? ""))) {
    if (t.op) { if (REDIRECT.has(t.op)) into = "write"; else if (/^<&?$|^<</.test(t.op)) into = "read"; else { flush(); into = null; } continue; }
    if (into === "write" && !/^(?:\d+|-)$/.test(t.word)) writes.push(t);
    else if (!into) argv.push(t);
    into = null;
  }
  flush();
  return { commands: [...found], adds: !!found.adds };
};

// ── What a board tool's answer proves ───────────────────────────────────────────────────────────────────
// A board is reached through its MCP server with the agent's own tools, which askflow cannot call. It sees
// their answers instead, and believes the board, never the agent's word: a task is in progress when the
// board returned that task in that state.
const ID_KEYS = ["_id", "id", "key", "code", "identifier", "shortId", "taskId", "issueId"];
const STATE_KEYS = ["status", "state", "column", "list", "statusName", "stateName"];
const SPRINT_KEY = /^(?:sprint|cycle|iteration)(?:_?(?:id|name))?$/i;
const label = (v) => (v && typeof v === "object" ? v.name ?? v.title ?? v.type : v);

// The JSON objects in an MCP answer: a string, a list of content blocks, or { content: [...] }.
const objectsIn = (v, out = []) => {
  if (typeof v === "string") { if (/^\s*[[{]/.test(v)) { try { objectsIn(JSON.parse(v), out); } catch { /* not JSON */ } } return out; }
  if (Array.isArray(v)) { for (const x of v) objectsIn(x, out); return out; }
  if (v && typeof v === "object") { out.push(v); for (const x of Object.values(v)) if (x && typeof x === "object") objectsIn(x, out); if (v.type === "text") objectsIn(v.text, out); }
  return out;
};
const idsOf = (o) => ID_KEYS.map((k) => o[k]).filter((x) => typeof x === "string" || typeof x === "number").map(String);

// The code a project links can be the end of a long identifier (the last six characters of a hash).
export const sameTask = (code, id) => {
  const c = String(code).toLowerCase(), i = String(id).toLowerCase();
  return c === i || (c.length >= 6 && /^[0-9a-f-]{20,}$/.test(i) && i.endsWith(c));
};

// An answer → { tasks: [{ ids, state, sprint, project }], sprints: [{ id, name, active }] }
export const readBoardAnswer = (tool, response) => {
  const tasks = [], sprints = [];
  const aboutSprints = /sprint|cycle|iteration/i.test(tool);
  for (const o of objectsIn(response)) {
    const ids = idsOf(o);
    const key = STATE_KEYS.find((k) => typeof label(o[k]) === "string");
    if (!ids.length) continue;
    const sprintish = aboutSprints && ("startDate" in o || "startsAt" in o || "start" in o || "isActive" in o || "number" in o);
    if (sprintish) {
      const active = o.isActive === true || o.active === true || ["active", "current", "started"].includes(norm(key ? label(o[key]) : ""));
      sprints.push({ ids, name: String(o.name ?? o.title ?? ""), active });
    } else if (key) {
      const sprint = Object.entries(o).filter(([k, v]) => SPRINT_KEY.test(k) && v)
        .flatMap(([, v]) => (typeof v === "object" ? [...idsOf(v), v.name] : [v])).filter(Boolean).map(String);
      tasks.push({ ids, state: String(label(o[key])), sprint });
    }
  }
  return { tasks, sprints };
};

// The tasks a call asks the board to put in a done state → their ids, as the call names them.
export const asksDone = (input, doneStates) => objectsIn(input).flatMap((o) => {
  if (!STATE_KEYS.some((k) => typeof label(o[k]) === "string" && isState(label(o[k]), doneStates))) return [];
  const many = ["ids", "taskIds", "issueIds", "tasks", "issues"].flatMap((k) => (Array.isArray(o[k]) ? o[k] : [])).filter((x) => typeof x === "string");
  return [...idsOf(o), ...many];
});

// The items that keep a task from being done: those whose current task is this one and that are not verified
// (or closed, when they need no verification). An item linked later to another task no longer counts here.
export const unfinished = (ids, items) => [...items.values()].filter((a) => {
  if (a.obsolete || a.archived) return false;
  const current = a.history.filter((e) => e.task).at(-1)?.task;
  if (!current || !ids.some((i) => sameTask(current, i))) return false;
  return !(a.verified || (a.phase === "closed" && !a.verify));
}).map((a) => a.id);

// Is this tool call one of the project's board? Agents name the server in their own way: the configured name,
// with a prefix (claude_ai_Linear), or an opaque identifier, which cannot be told from the name alone.
const OPAQUE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isBoardServer = (server, board) => {
  const s = norm(server), m = norm(board.mcp);
  return !!m && (s === m || s.endsWith(m) || OPAQUE.test(server));
};

// "active sprint", "sprint activo", "current": the sprint the board says is running. Anything else is a name.
const ACTIVE = /\b(?:active|activo|current|actual)\b/i;

// ── The decision ────────────────────────────────────────────────────────────────────────────────────────
// Item ids named in a branch: fix/login-a0784 → A-0784.
export const itemsInBranch = (branch, prefix, items) => {
  const re = new RegExp(`(?:^|[^a-z0-9])${prefix}-?(\\d{3,})(?![a-z0-9])`, "gi");
  const ids = [...String(branch ?? "").matchAll(re)].map((m) => `${prefix}-${m[1].padStart(4, "0")}`);
  return [...new Set(ids)].filter((id) => items.has(id));
};

const itemProblem = (id, items) => {
  const a = items.get(id);
  if (!a) return `${id} is not in the ledger.`;
  if (a.obsolete) return `${id} is obsolete${a.supersededBy ? ` (superseded by ${a.supersededBy})` : ""}: start the item that replaces it.`;
  if (DONE.includes(a.phase)) return `${id} is already ${a.phase}. Something delivered that needs a change is a new item linked to the old one.`;
  return null;
};

// What keeps one item from being worked on → null (nothing) or { text, move?: code of the task to move }.
//   board    code → { state } of a Markdown board
//   seen     { tasks: [{ ids, state, sprint, at }], sprints: [{ ids, name, active, at }] } of a board tool
export const workProblem = ({ id, items, config, board, seen, now }) => {
  const bad = itemProblem(id, items);
  if (bad) return { text: bad };
  const b = config.board;
  if (!b.enabled) return null;
  const tasks = items.get(id).tasks;
  const working = b.workingStates, wanted = `«${working[0]}»`;
  if (!tasks.length) return { text: b.mode === "file"
    ? `${id} has no task on the board: askflow board add "<title>" --item ${id}`
    : `${id} has no linked task: create it in ${b.tool || "the board"} if it does not exist, then askflow log '{"item":"${id}","type":"linked","task":"<code>"}'` };

  if (b.mode === "file") {
    const on = tasks.filter((t) => board.has(t));
    if (!on.length) return { text: `${id} is linked to ${tasks.join(", ")}, which is not on the Markdown board.` };
    if (on.some((t) => isState(board.get(t).state, working))) return null;
    const open = on.filter((t) => !isState(board.get(t).state, b.doneStates));
    if (!open.length) return { text: `The task of ${id} (${on.join(", ")}) is done on the board. New work needs a new item, with its own task.` };
    if (!b.states.some((s) => isState(s, working))) return { text: `None of «board.workingStates» (${working.join(", ")}) is one of this board's states (${b.states.join(", ")}): fix it in the askflow configuration.` };
    return { text: `No task of ${id} is in ${wanted}${open.length > 1 ? `. It has several (${open.join(", ")}): askflow board move <code> "${b.states.find((s) => isState(s, working))}"` : ""}.`, move: open.length === 1 ? open[0] : undefined };
  }

  const server = b.mcp ? `the MCP server «${b.mcp}»` : "its MCP server (not named in «board.mcp»: set it in the askflow configuration)";
  const fresh = (x) => now - x.at <= EVIDENCE_HOURS * 3_600_000;
  const known = tasks.map((code) => ({ code, last: seen.tasks.filter((t) => t.ids.some((i) => sameTask(code, i))).sort((x, y) => y.at - x.at)[0] })).filter((t) => t.last && fresh(t.last));
  const list = tasks.join(", ");
  if (!known.length) return { text: `askflow has not seen the task of ${id} (${list}) in ${wanted}. With ${server}, move it to ${wanted}, or read it if it is already there: askflow checks the board's own answer.` };
  const going = known.filter((t) => isState(t.last.state, working));
  if (!going.length) return { text: known.every((t) => isState(t.last.state, b.doneStates))
    ? `The task of ${id} (${known.map((t) => t.code).join(", ")}) is done on the board. New work needs a new item, with its own task.`
    : `The task of ${id} is not in ${wanted}: ${known.map((t) => `${t.code} is in «${t.last.state}»`).join(", ")}. Move it with ${server}.` };
  if (!b.sprint) return null;
  const any = ACTIVE.test(b.sprint);
  const sprints = seen.sprints.filter((s) => fresh(s) && (any ? s.active : [s.name, ...s.ids].some((x) => norm(x) === norm(b.sprint))));
  const inSprint = (t) => t.last.sprint.some((x) => (!any && norm(x) === norm(b.sprint)) || sprints.some((s) => s.ids.includes(x) || (s.name && s.name === x)));
  if (going.some(inSprint)) return null;
  if (!sprints.length && going.some((t) => t.last.sprint.length)) return { text: `askflow has not seen which sprint is «${b.sprint}»: list the project's sprints with ${server}.` };
  return { text: `The task of ${id} (${going.map((t) => t.code).join(", ")}) is in ${wanted} but not in «${b.sprint}»${sprints.length ? ` (${sprints.map((s) => s.name || s.ids[0]).join(", ")})` : ""}. Add it with ${server}, or read the task again if it is already there.` };
};
