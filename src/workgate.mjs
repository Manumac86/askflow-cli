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
  return p.includes("/") ? re.test(rel) || re.test(`${rel}/x`) : re.test(rel.split("/").at(-1)); // docs is inside docs/**
});

// ── Shell ───────────────────────────────────────────────────────────────────────────────────────────────
// Enough of a shell lexer to see what a command writes: words with their quotes resolved, operators, and
// here-documents skipped (their text is data). A word that depends on a variable or a substitution has
// `known: false`: its value cannot be told here. `glob` marks an unquoted pattern, and `subs` holds the
// commands inside $( ) and ` `, read the same way.
// The end of a run of balanced brackets that starts at `i`.
const closing = (text, i, open, close) => { let n = 0; for (; i < text.length; i++) { if (text[i] === open) n++; else if (text[i] === close && !--n) return i + 1; } return i; };
const lexFrom = (text, i, nested) => {
  const out = [], docs = [];
  let word = null, depth = 0, test = false, cases = 0;
  const add = (c) => { word ??= { word: "", known: true, subs: [] }; word.word += c; };
  const first = () => !out.length || !!out.at(-1).op || PREFIX.has(out.at(-1).word); // where a command starts
  const end = () => {
    if (!word) return;
    if (!word.quoted && first()) { if (word.word === "[[") test = true; else if (word.word === "case") cases++; else if (word.word === "esac") cases--; }
    if (word.word === "]]") test = false;
    out.push(word);
    if (docs.at(-1)?.wait) { docs.at(-1).end = word.word; docs.at(-1).wait = false; }
    word = null;
  };
  // $(…), $((…)), ${…}, `…` and $name, in or out of quotes. True if there was one at `i`.
  const expansion = () => {
    if (text[i] === "`") {
      let e = i + 1;
      while (e < text.length && text[e] !== "`") e += text[e] === "\\" ? 2 : 1;
      add("$()"); word.known = false;
      word.subs.push(lexFrom(text.slice(i + 1, e).replace(/\\([\\`$])/g, "$1"), 0, false).out);
      i = e + 1; return true;
    }
    if (text[i] !== "$") return false;
    if (text.startsWith("$((", i)) { add("$()"); word.known = false; i = closing(text, i + 1, "(", ")"); return true; }
    if (text[i + 1] === "(") {
      const r = lexFrom(text, i + 2, true);
      add("$()"); word.known = false; word.subs.push(r.out); i = r.i; return true;
    }
    if (text[i + 1] === "{") { const e = closing(text, i + 1, "{", "}"); add(text.slice(i, e)); word.known = false; i = e; return true; }
    add("$"); word.known = false; i++; return true;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") { if (text[i + 1] !== "\n") add(text[i + 1] ?? ""); i += 2; continue; }
    if (c === "$" && text[i + 1] === "'") { let e = i + 2; while (e < text.length && text[e] !== "'") e += text[e] === "\\" ? 2 : 1; add(text.slice(i + 2, e)); i = e + 1; continue; }
    if (c === "'") { const e = text.indexOf("'", i + 1); add(text.slice(i + 1, e < 0 ? undefined : e)); word.quoted = true; i = e < 0 ? text.length : e + 1; continue; }
    if (c === '"') {
      add(""); word.quoted = true; i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\" && /["\\$`]/.test(text[i + 1] ?? "")) { add(text[i + 1]); i += 2; }
        else if (!expansion()) add(text[i++]);
      }
      i++; continue;
    }
    if (expansion()) continue;
    if (c === "\n") {
      end(); test = false; out.push({ op: ";" }); i++;
      for (const d of docs.splice(0)) for (;;) {
        const e = text.indexOf("\n", i), line = text.slice(i, e < 0 ? undefined : e);
        i = e < 0 ? text.length : e + 1;
        if ((d.tabs ? line.replace(/^\t+/, "") : line) === d.end || i >= text.length) break;
      }
      continue;
    }
    if (/\s/.test(c)) { end(); i++; continue; }
    if (c === "#" && !word) { const e = text.indexOf("\n", i); i = e < 0 ? text.length : e; continue; }
    if (test && /[<>()&|]/.test(c)) { end(); i++; continue; } // inside [[ ]] these compare, they do not redirect
    if (!word && text.startsWith("((", i) && (first() || out.at(-1).word === "for")) { i = closing(text, i, "(", ")"); continue; } // arithmetic
    const op = /^(?:&>>|&>|<<<|<<-|<<|>>|>\||>&|<&|&&|\|\||\|&|[;|&()<>])/.exec(text.slice(i, i + 3))?.[0];
    if (op) {
      if (word && /^[<>]/.test(op) && /^\d+$/.test(word.word)) word = null; // 2> : a descriptor, not a word
      end();
      if (nested && op === ")" && !depth && cases < 1) return { out, i: i + 1 };
      if (op === "(") depth++; else if (op === ")") depth = Math.max(0, depth - 1);
      out.push({ op }); i += op.length;
      if (op === "<<" || op === "<<-") docs.push({ tabs: op === "<<-", wait: true });
      continue;
    }
    add(c);
    if (/[*?[{]/.test(c)) word.glob = true;
    i++;
  }
  end();
  return { out, i };
};
// a{b,c}d → abd, acd
const braces = (w) => { const m = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(w); return m ? m[2].split(",").flatMap((x) => braces(m[1] + x + m[3])) : [w]; };
const spell = (w) => (w.glob ? braces(w.word) : [w.word]);

const REDIRECT = new Set([">", ">>", ">|", "&>", "&>>", ">&"]);
const name = (w) => w?.split("/").at(-1);
const PREFIX = new Set(["sudo", "command", "env", "time", "nohup", "exec", "xargs", "nice", "until", "elif", "in", "then", "do", "else", "if", "while", "{", "!"]);

const PREFIX_VALUE = { sudo: /^-[ughpC]$/, env: /^-u$/, nice: /^-n$/, xargs: /^-[nPILsEd]$/ }; // options that take the next word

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
  const has = (...names) => args.some((w) => names.includes(w.word));
  if (has("-n", "--dry-run", "-h", "--help")) return null;
  const plain = args.filter((w, i) => !w.word.startsWith("-") && !PUSH_VALUE.has(args[i - 1]?.word));
  if (plain.length < 2 && has("--tags")) return null; // only the tags
  // A destination that comes whole from a variable or a command is taken for the branch checked out.
  const refs = plain.slice(1).map((w) => (w.known ? w.word : /^[+]?(?:[^:]*:)?\$/.test(w.word) ? "HEAD" : null)).filter(Boolean);
  return { every: has("--all", "--mirror", "--branches"), refs, bare: plain.length < 2 };
};
// The branches of `protectedOnes` a push writes to. `branch` is the one checked out.
export const pushesTo = (push, branch, protectedOnes) => {
  if (push.every) return [...protectedOnes];
  const to = push.bare ? [branch] : push.refs.map((r) => r.replace(/^\+/, "").split(":").at(-1).replace(/^refs\/heads\//, "")).map((r) => (r === "HEAD" || r === "@" ? branch : r));
  return [...new Set(to)].filter((b) => protectedOnes.includes(b));
};

// ── MCP tools, by the words of their name ───────────────────────────────────────────────────────────────
const READS = new Set(["get", "list", "search", "read", "find", "query", "fetch", "view", "show", "check", "describe"]);
const wordsOf = (tool) => String(tool).replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z]+/).filter(Boolean);
export const isReadTool = (tool) => wordsOf(tool).some((x) => READS.has(x));
// One that merges: merge_pull_request, accept_merge_request, set_auto_merge. «Merge request» alone is the
// name of a thing: creating or commenting on one merges nothing.
export const isMergeTool = (tool) => {
  const all = wordsOf(tool);
  if (all.some((x) => READS.has(x))) return false;
  const noun = (i) => all[i] === "merge" && /^requests?$/.test(all[i + 1] ?? "");
  const named = all.some((_, i) => noun(i)), rest = all.filter((_, i) => !noun(i) && !noun(i - 1));
  return named ? rest.some((x) => x === "merge" || x === "accept") : rest.includes("merge") && rest.some((x) => ["pull", "pr", "mr", "auto", "branch"].includes(x));
};
// One that writes files, here or as commits on a remote branch: write_file, push_files, create_or_update_file.
const SENDS = new Set(["upload", "send", "open", "attach", "share", "reveal"]); // these only read the file
export const isFileTool = (tool) => !isReadTool(tool) && !wordsOf(tool).some((x) => SENDS.has(x)) && wordsOf(tool).some((x) => ["file", "files", "commit"].includes(x));

// ── What a command does ─────────────────────────────────────────────────────────────────────────────────
// Options of git commit that take the next word, and the ones that end a cluster (-am "message").
const COMMIT_VALUE = new Set(["--message", "--file", "--author", "--date", "--template", "--fixup", "--squash", "--trailer", "--reuse-message", "--reedit-message", "--pathspec-from-file"]);
const readCommit = (args) => {
  const c = { all: false, include: false, paths: [] };
  for (let i = 0; i < args.length; i++) {
    const w = args[i].word;
    if (w === "--") { c.paths.push(...args.slice(i + 1)); break; }
    if (w === "--dry-run" || w === "--help" || w === "-h") return null;
    if (w === "--all") c.all = true; else if (w === "--include") c.include = true;
    else if (COMMIT_VALUE.has(w)) i++;
    else if (/^-[a-zA-Z]/.test(w)) {
      for (let k = 1; k < w.length; k++) {
        if ("mFCct".includes(w[k])) { if (k === w.length - 1) i++; break; }
        if ("Su".includes(w[k])) break;
        if (w[k] === "a") c.all = true; else if (w[k] === "i") c.include = true;
      }
    } else if (!w.startsWith("-")) c.paths.push(args[i]);
  }
  return c;
};
// git switch / git checkout → the branch the working copy is left on, or null when it restores files.
const readSwitch = (sub, args) => {
  const at = args.findIndex((w) => (sub === "switch" ? /^(?:-c|-C|--create|--force-create|--orphan)$/ : /^(?:-b|-B|--orphan)$/).test(w.word));
  if (at >= 0) return args[at + 1]?.known ? { name: args[at + 1].word, create: true } : null;
  const plain = args.filter((w) => !w.word.startsWith("-") || w.word === "-");
  if (args.some((w) => w.word === "--") || plain.length !== 1 || !plain[0].known) return null;
  if (args.some((w) => w.word === "--detach" || w.word === "-d")) return { name: "(no branch)", create: true };
  return { name: args.some((w) => w.word === "-t" || w.word === "--track") ? plain[0].word.replace(/^[^/]+\//, "") : plain[0].word, create: false };
};

// command → { commands: [{ cwd, writes, copy, add, unstage, commit, go, merge, push, start, off }] }, in order, one for
// each simple command that does something the control looks at. `cwd` is the chain of `cd` before it, null if
// it cannot be told. A script that writes files does not show here: the check on `git commit` catches it.
export const readCommand = (command) => {
  const commands = [];
  readTokens(lexFrom(String(command ?? ""), 0, false).out, [], commands);
  return { commands };
};
const readTokens = (tokens, start, found) => {
  let cwd = start, argv = [], writes = [], into = null;
  const outer = [];
  const flush = () => { run(argv.filter((w) => w.word !== ""), writes); argv = []; writes = []; };
  const run = (words, redirects) => {
    let a = words;
    while (a.length && (/^[A-Za-z_]\w*=/.test(a[0].word) || PREFIX.has(a[0].word) || name(a[0].word) === "timeout")) {
      const first = name(a[0].word);
      a = a.slice(first === "timeout" ? 2 : 1);
      if (PREFIX_VALUE[first]) while (a[0]?.word.startsWith("-")) a = a.slice(PREFIX_VALUE[first].test(a[0].word) ? 2 : 1);
    }
    const cmd = name(a[0]?.word), args = a.slice(1);
    const plain = args.filter((w) => !w.word.startsWith("-"));
    const has = (re) => args.some((w) => re.test(w.word));
    const does = { merge: readMerge(a) }, targets = [...redirects];
    if (["sh", "bash", "zsh"].includes(cmd) || cmd === "eval") { // the script is an argument: read it too
      const i = args.findIndex((w) => /^-[a-z]*c$/.test(w.word));
      const inner = cmd === "eval" ? args.map((w) => w.word).join(" ") : i >= 0 ? args[i + 1]?.word : null;
      if (inner) readTokens(lexFrom(inner, 0, false).out, cwd, found);
    }
    if (cmd === "tee") targets.push(...plain);
    else if ((cmd === "sed" && has(/^(?:-[nrEsuzla]*[iI]|--in-place)/)) || (cmd === "perl" && has(/^-[acFlnpsStTuUwWX0-7]*i/))) {
      const script = (w) => /^(?:-[a-zA-Z]*[ef]|--expression|--file)$/.test(w?.word ?? ""); // the next word is the script, not a file
      const files = args.filter((w, i) => !w.word.startsWith("-") && !script(args[i - 1]));
      targets.push(...(args.some((w) => script(w) || /^--(?:expression|file)=/.test(w.word)) ? files : files.slice(1)));
    }
    else if ((cmd === "cp" || cmd === "mv") && plain.length > 1) {
      if (cmd === "mv") targets.push(...plain.slice(0, -1));
      if (plain.at(-1).known) does.copy = { from: plain.slice(0, -1).flatMap((w) => (w.known ? spell(w) : ["(file)"])), to: plain.at(-1).word };
    }
    else if (cmd === "rm") targets.push(...plain);
    else if (cmd === "find") { // find src -name '*.js' -exec sed -i … {} + : the files are src/*.js
      const roots = args.slice(0, args.findIndex((w) => /^[-(!]/.test(w.word)) >>> 0).filter((w) => w.known).map((w) => w.word);
      const n = args.findIndex((w) => w.word === "-name" || w.word === "-iname");
      const p = args.findIndex((w, i) => /^-i?(?:path|wholename)$/.test(w.word) && !["!", "-not"].includes(args[i - 1]?.word));
      const files = n < 0 && p >= 0 && args[p + 1] ? [{ word: args[p + 1].word, known: true }] : (roots.length ? roots : ["."]).map((r) => ({ word: `${r.replace(/\/$/, "")}/${n >= 0 ? args[n + 1]?.word : "*"}`, known: true }));
      if (has(/^-delete$/)) targets.push(...files);
      args.forEach((w, i) => {
        if (!/^-(?:exec|ok)(?:dir)?$/.test(w.word)) return;
        const rest = args.slice(i + 1), stop = rest.findIndex((x) => x.word === ";" || x.word === "+");
        run(rest.slice(0, stop < 0 ? undefined : stop).flatMap((x) => (x.word === "{}" ? files : [x])), []);
      });
    }
    else if (cmd === "git") {
      let i = 0, at = null;
      for (; i < args.length && args[i].word.startsWith("-"); i++) if (["-C", "-c", "--git-dir", "--work-tree"].includes(args[i].word)) { i++; if (args[i - 1].word === "-C") at = args[i]; }
      const dir = at ? (at.known ? at.word : null) : ".", sub = args[i]?.word, rest = args.slice(i + 1);
      const files = rest.filter((w) => !w.word.startsWith("-"));
      if (sub === "commit") { const c = readCommit(rest); if (c) does.commit = { dir, ...c, paths: paths(c.paths) }; }
      else if (sub === "push") { const p = readPush(rest); if (p) does.push = { dir, ...p }; }
      else if (sub === "switch" || sub === "checkout") { const go = readSwitch(sub, rest); if (go) does.go = { dir, ...go }; }
      else if (sub === "add" || sub === "stage") does.add = { dir, paths: paths(files), untracked: !rest.some((w) => w.word === "-u" || w.word === "--update") };
      else if (sub === "reset" && !rest.some((w) => w.word === "--soft")) does.unstage = { dir, paths: paths(files.filter((w) => !/^(?:HEAD|@)/.test(w.word))) };
      else if ((sub === "restore" && rest.some((w) => w.word === "--staged" || w.word === "-S")) || (sub === "stash" && !/^(?:pop|apply|list|show|drop|clear|branch|create|store)$/.test(files[0]?.word ?? ""))) does.unstage = { dir, paths: paths(files.filter((w) => w.word !== "push")) };
      else if ((sub === "rm" || sub === "mv") && dir !== null) targets.push(...files.map((w) => (dir === "." || /^[/~]/.test(w.word) ? w : { ...w, word: `${dir}/${w.word}` })));
    } else if (cmd === "askflow" || args.some((w) => /^askflow(?:-cli)?(?:\.mjs|@.*)?$/.test(name(w.word)))) {
      const k = cmd === "askflow" ? 0 : args.findIndex((w) => /^askflow(?:-cli)?(?:\.mjs|@.*)?$/.test(name(w.word))) + 1;
      const said = args.slice(k).map((w) => w.word);
      if (said.some((w, i) => w === "work" && (said[i + 1] === "off" || (said[i + 1] === "merges" && said[i + 2] === "allow")))) does.off = true;
      if (said[0] === "start" && args.every((w) => w.known)) does.start = said.slice(1).filter((w) => !w.startsWith("-"));
    }
    const list = targets.filter((w) => w.known).flatMap(spell);
    if (list.length || Object.values(does).some(Boolean)) found.push({ cwd, writes: list, ...does });
    if (cmd === "cd" && cwd) cwd = plain[0]?.known && !plain[0].glob ? [...cwd, plain[0].word] : null;
  };
  for (const t of tokens) {
    if (t.op) {
      if (REDIRECT.has(t.op)) into = "write"; else if (/^<&?$|^<</.test(t.op)) into = "read";
      else { flush(); into = null; if (t.op === "(") outer.push(cwd); else if (t.op === ")" && outer.length) cwd = outer.pop(); } // a cd inside ( ) ends there
      continue;
    }
    for (const s of t.subs) readTokens(s, cwd, found);
    if (into === "write" && !/^(?:\d+|-)$/.test(t.word)) writes.push(t);
    else if (!into) argv.push(t);
    into = null;
  }
  flush();
};
// The paths given to git: null when one cannot be told, which stands for the whole working copy.
const paths = (words) => (words.every((w) => w.known) ? words.flatMap(spell) : null);

// ── What a board tool's answer proves ───────────────────────────────────────────────────────────────────
// A board is reached through its MCP server with the agent's own tools, which askflow cannot call. It sees
// their answers instead, and believes the board, never the agent's word: a task is in progress when the
// board returned that task in that state.
const ID_KEYS = ["_id", "id", "key", "code", "identifier", "shortId", "taskId", "issueId", "custom_id", "customId", "gid", "task_id", "issue_id", "task_gid", "page_id", "pageId", "issueKey", "issue_key", "issueIdOrKey"];
const STATE_KEYS = ["status", "state", "column", "list", "statusName", "stateName"];
const SPRINT_KEY = /^(?:sprint|cycle|iteration)(?:[_ ]?(?:id|name))?$/i;
// The name in a value: "Done", { name }, { title }, { status: "done", type: "custom" } (ClickUp), { type: "status", status: { name } } (Notion).
const label = (v) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  for (const k of ["name", "title"]) if (typeof v[k] === "string") return v[k];
  for (const k of ["status", "select", "value"]) { const x = label(v[k]); if (typeof x === "string") return x; }
  return v.type;
};
// Where a board puts a task's own data: on the task, or one level down (Jira, Notion, JSON:API).
const layers = (o) => [o, o.fields, o.properties, o.attributes].filter((x) => x && typeof x === "object" && !Array.isArray(x));
const stateOf = (o) => {
  for (const l of layers(o)) {
    for (const k of STATE_KEYS) { const x = label(l[k] ?? l[k[0].toUpperCase() + k.slice(1)]); if (typeof x === "string") return x; }
    const typed = l === o ? null : Object.values(l).find((v) => v?.type === "status"); // Notion: whatever its name
    if (typed && typeof label(typed) === "string") return label(typed);
  }
  const section = Array.isArray(o.memberships) ? o.memberships.map((m) => m?.section?.name).find((x) => typeof x === "string") : null; // Asana
  return section ?? null;
};
// A Jira sprint travels inside the issue, in a custom field: { id, name, state, boardId, startDate, … }.
const isSprint = (o) => "boardId" in o || "originBoardId" in o;
const sprintOf = (o) => layers(o).flatMap((l) => Object.entries(l)).flatMap(([k, v]) => {
  const many = (Array.isArray(v) ? v : Array.isArray(v?.relation) ? v.relation : [v]).filter(Boolean);
  const mine = SPRINT_KEY.test(k) ? many : many.filter((x) => typeof x === "object" && isSprint(x));
  return mine.flatMap((x) => (typeof x === "object" ? [...idsOf(x), label(x)] : [x]));
}).filter((x) => typeof x === "string" || typeof x === "number").map(String);

// The JSON objects in an MCP answer: a string, a list of content blocks, or { content: [...] }.
const objectsIn = (v, out = []) => {
  if (typeof v === "string") { if (/^\s*[[{]/.test(v)) { try { objectsIn(JSON.parse(v), out); } catch { /* not JSON */ } } return out; }
  if (Array.isArray(v)) { for (const x of v) objectsIn(x, out); return out; }
  if (v && typeof v === "object") { out.push(v); for (const x of Object.values(v)) if (x && typeof x === "object") objectsIn(x, out); if (v.type === "text") objectsIn(v.text, out); }
  return out;
};
// In an answer, an object with its own identifier is not the task it refers to: a comment with a task_id.
const REFERS = /^(?:task|issue|page)(?:_?id|_gid|_?key)$|^issueIdOrKey$/i;
const ownIds = (o) => { const own = idsOf(Object.fromEntries(Object.entries(o).filter(([k]) => !REFERS.test(k)))); return own.length ? own : idsOf(o); };
const idsOf = (o) => [...ID_KEYS.map((k) => o[k]), ...Object.values(o.properties ?? {}).filter((v) => v?.unique_id).map((v) => [v.unique_id.prefix, v.unique_id.number].filter(Boolean).join("-"))]
  .filter((x) => typeof x === "string" || typeof x === "number").map(String);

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
    const ids = ownIds(o), state = stateOf(o);
    if (!ids.length) continue;
    if (isSprint(o) || (aboutSprints && ["startDate", "startsAt", "start", "isActive", "number"].some((k) => k in o))) {
      const active = o.isActive === true || o.active === true || ["active", "current", "started"].includes(norm(state));
      sprints.push({ ids, name: String(o.name ?? o.title ?? ""), active });
    } else if (state) tasks.push({ ids, state, sprint: sprintOf(o) });
  }
  return { tasks, sprints };
};

// The tasks a call asks the board to put in a done state → their ids, as the call names them.
export const asksDone = (input, doneStates) => objectsIn(input).flatMap((o) => {
  const state = stateOf(o);
  if (!(state && isState(state, doneStates)) && o.completed !== true) return []; // Asana: completed: true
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

export const itemProblem = (id, items) => {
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
