#!/usr/bin/env node
// askflow: an append-only ledger of what was asked, and the five gates every ask goes through.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, openSync, closeSync, unlinkSync, statSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { createLedger, parse } from "../src/engine.mjs";
import { normalize, checkConfig } from "../src/config.mjs";
import { resolveLedger, configHome, readSettings, CONFIG, expand } from "../src/resolve.mjs";
import { init, dayZeroText, slugify, STORES, BOARDS } from "../src/init.mjs";
import { parseBoardFile, addTask, moveTask } from "../src/board.mjs";
import { install, AGENTS, parseAgents, detectAgents, guide, claudeHome } from "../src/install.mjs";
import { runGuard, installHooks, uninstallHooks, GUARD_TIMEOUT } from "../src/hooks.mjs";
import { scan } from "../src/guard.mjs";
import { runAssist, runFilesGuard, setAssist, assistFolders, isAssisted, projectLedger, approvedRules, logPrompt, parseAnswers, openRequests } from "../src/assist.mjs";
import { runWork, setWork, workFolders, isWorkOn, startWork, checkWork, copyOf, setMerges, mergesAllowed, boardRefusal } from "../src/work.mjs";
import { checkContract, skeleton, TYPES as CONTRACT_TYPES } from "../src/contract.mjs";
import { signals } from "../src/intake.mjs";
import { gatherFacts, quotedWarning, blockedBy, blockedOutput, errorOutput, preparerSystem, preparerUser, readResult, checkResult, unanswered, checkOutput, openedEvent, alreadyOpened, overlaps, RESULT, OPEN } from "../src/program.mjs";
import { candidates, buildRequest, checkAnswers, comparisonEvent, fingerprint, gateProblems, zonesOf, zoneDraft, reportLines } from "../src/clash.mjs";
import { runComparer } from "../src/comparer.mjs";

const HELP = `askflow — from ask to verified

Setup
  askflow init [options]        set a project up (asks what it needs; --yes takes the defaults)
      --root <dir>              project folder (default: current directory)
      --name <name>             project name (default: folder name)
      --store project|memory|path
                                where the ledger lives: inside the project (.askflow/), in a memory
                                repo (<repo>/projects/<slug>/ledger) or at any other path
      --memory-repo <dir>       the memory repo, for --store memory (remembered after the first time)
      --slug <slug>             folder name inside the memory repo
      --path <dir>              the ledger folder, for --store path
      --ignore                  with --store project: add .askflow/ to .gitignore
      --history                 the project has earlier asks to load: day zero is left undeclared
      --board mcp|file|none     where tasks live: a board tool reached through its MCP server, a
                                Markdown board in the project, or no board (default: none)
      --board-tool <name>       for --board mcp: the tool (Linear, Jira, ClickUp, Notion, …)
      --board-mcp <server>      for --board mcp: the MCP server's name as your agent knows it
      --board-file <path>       for --board file: the board file (default: BOARD.md)
      --agent <list>            also set the workflow up for these agents (see install)
  askflow install [options]     set the workflow up for your coding agents (asks which ones)
      --agent <list>            claude, codex, cursor, gemini, generic or all; comma-separated
      --project <dir>           project folder for the agents set up per project (default: current)
      --dry-run                 show what would be written
      --hooks                   instead: add the security check to Claude Code (~/.claude/settings.json),
                                showing the change first; --yes applies it without asking
  askflow uninstall --hooks     remove askflow's hooks and nothing else (--yes: without asking)
  askflow guide [role]          print the workflow, gate 0 (gate0), or one role: archivist | pr-reviewer |
                                verifier | preparer

Daily use (run from anywhere inside the project)
  askflow config                where the ledger is and how the project is configured (JSON)
  askflow validate              check the book
  askflow views                 regenerate views/SUMMARY.md, STATUS.md and BACKLOG.md
  askflow show <id>             full history of one item
  askflow log '<json>'          append one event (the only way to write after day zero)
  askflow clash <id>            compare the item with the open items of its zone (a headless Claude Code with no
                                tools judges; askflow checks one answer per candidate) and log the result;
                                --candidates only lists them; --gate 4 before the merge (default 2)
  askflow clash zones           draft the zone list (clash.zones) from the surfaces in the ledger
  askflow reconcile             compare with the board → views/RECONCILIATION.md
  askflow board                 where the board is and how many tasks are in each state
  askflow board add "<title>" [--item <id>] [--state <state>]
                                Markdown board: add a task; --item also logs the link in the ledger
  askflow board move <code> "<state>"
                                Markdown board: move a task (its notes go with it)

Initial load
  askflow import <file.jsonl> [--apply]   validate a batch of events; --apply appends it
  askflow day-zero                        declare day zero: from then on the book only grows

Gate 0: understand the request before working (experimental help, off by default; it never blocks)
  askflow assist on|off|status [dir]
                                turn the gate 0 help on or off for a folder and the folders inside it
                                (with or without a ledger); the hook comes with install --hooks
  askflow prompt check <file|->  check a gate 0 contract: ten sections, the origin of every line
      --type bug|feature|research
      --log                     record it in the local log (kind, question ids, options, assumptions; no text)
      --answers <id=option,…>   the template questions asked and the option picked, e.g. bug.symptom=a
      --json                    print the result as JSON (askflow/gate0-check@1); same exit codes
      --request <file> --pasted <file>
                                the user's own text and what they pasted from someone else: with pasted
                                text, each [prompt] line of goal, scope and constraints quotes the user's
                                exact words ([prompt: "…"]), checked against the request (also on result
                                and open, which need the same two flags as preparer had)
  askflow prompt skeleton [type] print an empty contract to start from

Gate 0 from a program (JSON out, errors too; schemas in the package's schemas/ folder; no model call is made)
  askflow prompt facts <file|->  the request text in → git, ledger, rules and warning signs as JSON; the
                                security check runs on the request first and refuses it if it holds a secret
  askflow prompt preparer [<file|->]
                                the Preparer's system prompt for a program, and with a request, the user
                                message holding it and its facts; the caller runs the model
      --answered <file>         the Preparer's earlier answer, with each question's answer filled in
      --pasted <file>           text the user pasted from someone else (a client's mail, an issue): data
                                that cannot set the work (also on prompt facts)
  askflow prompt result <file|->  check the Preparer's answer: its schema (at most three questions) and its
                                contract, as prompt check does
  askflow prompt open <file|->   a checked contract (or a checked answer, every question answered) → the
                                gate 1 «opened» event; shown only, unless --write
      --write                   append it to the ledger, through the same path as askflow log
      --title <text> --origin <origin> --protection <p> --surface <a,b> --verify yes|no
      --json                    print the result as JSON (askflow/gate0-open@1)

Work control: no code changes without an item in progress (off by default)
  askflow work on|off|status [dir]
                                turn it on or off for a folder, the folders inside it and its worktrees;
                                the hook comes with install --hooks, run after turning it on
  askflow work merges ask|allow [dir]
                                before a merge, or a push straight to the main branch: ask the person each
                                time (default), or let it through there. Only from the person's terminal
  askflow start <id> [<id>…]    the item(s) worked on in this working copy and branch; with a Markdown
                                board it also moves the task to in progress. A branch that names the item
                                (fix/login-a0012) needs no start

Security check (run by the agent's hook, not by hand)
  askflow hook guard --agent claude   reads the hook input on stdin, answers in the agent's format
  askflow hook assist --agent claude  the gate 0 help hook (fails open)
  askflow hook work --agent claude    the work control
  askflow hook files                  the Preparer's guard on credential files (fails closed)
  askflow guard sample <dir>          how many prompts in a folder would be blocked, by type (one prompt
                                      per .txt or .md file, or one {"prompt": …} per line of a .jsonl);
                                      it prints types and places, never the values

Any command accepts --ledger <dir> (or ASKFLOW_LEDGER) to point at a ledger explicitly.
Exit codes: 0 ok · 1 error · 3 this directory has no ledger.`;

const BOOLEAN = new Set(["yes", "apply", "history", "ignore", "dry-run", "help", "hooks", "log", "candidates", "json", "write"]);
const parseArgs = (argv) => {
  const flags = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { rest.push(a); continue; }
    const k = a.slice(2);
    flags[k] = BOOLEAN.has(k) ? true : argv[++i];
  }
  return { flags, rest };
};

const pad = (n) => String(n).padStart(2, "0");
const today = () => { if (process.env.ASKFLOW_TODAY) return process.env.ASKFLOW_TODAY; const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
// Written whole before leaving: on a pipe, console.log followed by process.exit can lose what does not fit in it.
const printJson = (o) => {
  let left = Buffer.from(JSON.stringify(o, null, 2) + "\n");
  while (left.length) {
    try { left = left.subarray(writeSync(1, left)); } catch (x) {
      if (x.code !== "EAGAIN") throw x;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); // the reader is slower: wait for room
    }
  }
};
// Set when a program runs gate 0 and expects JSON: then every failure is JSON on stdout too.
let programOutput = false;
const fail = (message, code = 1) => { if (programOutput) printJson(errorOutput(message, code)); console.error(message); process.exit(code); };

const open = (flags) => {
  let dir;
  try { dir = resolveLedger({ flag: flags.ledger || process.env.ASKFLOW_LEDGER }); } catch (x) { fail(x.message); }
  if (!dir) fail("No askflow ledger for this directory. Set the project up with: askflow init", 3);
  let raw;
  try { raw = JSON.parse(readFileSync(join(dir, CONFIG), "utf8")); } catch { fail(`${join(dir, CONFIG)}: invalid JSON`); }
  const config = normalize(raw);
  const bad = checkConfig(config);
  if (bad.length) fail(bad.join("\n"));
  const L = createLedger(config);
  let events;
  try { events = parse(readFileSync(join(dir, "events.jsonl"), "utf8")); } catch (x) { fail(`events.jsonl: ${x.message}`); }
  const errors = L.validate(events);
  if (errors.length) fail(errors.join("\n"));
  // The board is either a Markdown file in the project or the latest snapshot exported from the board tool.
  let board = new Map(), snapshot = null, boardFile = null;
  if (config.board.enabled && config.board.mode === "file") {
    const root = config.project.root || (basename(dir) === ".askflow" ? dirname(dir) : null);
    if (!root) fail("config: «project.root» is needed to find the Markdown board.");
    boardFile = resolve(root, config.board.file);
    if (existsSync(boardFile)) { board = parseBoardFile(readFileSync(boardFile, "utf8")); snapshot = boardFile; }
  } else {
    snapshot = readdirSync(dir).filter((f) => /^board-.*\.tsv$/.test(f)).sort().at(-1) ?? null;
    if (snapshot) board = L.parseBoard(readFileSync(join(dir, snapshot), "utf8"));
  }
  return { dir, config, L, events, board, snapshot, boardFile, items: L.compute(events, board) };
};

// Ctrl+C or Ctrl+D at a question leaves without a stack trace and without having written anything.
const question = async (rl, text) => {
  try { return await rl.question(text); } catch (x) { if (x.code === "ABORT_ERR") fail("\nCancelled. Nothing was written."); throw x; }
};

const report = (r, dry) => {
  for (const f of r.written) console.log(`${dry ? "would write" : "written"}  ${f}`);
  for (const f of r.backups) console.log(`${dry ? "would keep" : "kept"} the previous version as ${f}`);
  if (!r.written.length) console.log("Already up to date.");
};

// Which agents to set up: --agent wins; on a terminal the user picks from the list; otherwise the fallback.
const chooseAgents = async (flags, project, fallback, rl) => {
  if (flags.agent !== undefined) { try { return parseAgents(flags.agent, []); } catch (x) { fail(x.message); } }
  if (flags.yes || !process.stdin.isTTY) return fallback;
  const names = Object.keys(AGENTS);
  const found = detectAgents(project);
  const def = found.length ? found : ["claude"];
  console.log("Which coding agents will work with askflow?");
  names.forEach((n, i) => console.log(`  ${i + 1}) ${AGENTS[n].label.padEnd(38)} ${AGENTS[n].where}${found.includes(n) ? "  (detected)" : ""}`));
  const own = rl ?? createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const answer = (await question(own, `Numbers or names, comma-separated; «all» or «none» [${def.join(",")}]: `)).trim();
      if (/^none$/i.test(answer)) return [];
      try { return parseAgents(answer, def); } catch (x) { console.log(x.message); }
    }
  } finally { if (!rl) own.close(); }
};

const runInstall = (agents, project, flags) => {
  if (!agents.length) return;
  let r;
  try { r = install({ agents, project, today: today(), dryRun: !!flags["dry-run"] }); } catch (x) { fail(x.message); }
  report(r, !!flags["dry-run"]);
};

const runInit = async (flags) => {
  const root = resolve(expand(flags.root ?? process.cwd()));
  const o = { root, name: flags.name, store: flags.store, path: flags.path, memoryRepo: flags["memory-repo"], slug: flags.slug,
    gitignore: !!flags.ignore, history: !!flags.history, home: configHome(), today: today(),
    board: { mode: flags.board, tool: flags["board-tool"], mcp: flags["board-mcp"], file: flags["board-file"] } };
  if (o.board.mode && !BOARDS.includes(o.board.mode)) fail(`Unknown board «${o.board.mode}» (one of: ${BOARDS.join(", ")}).`);
  if (!flags.yes && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const ask = async (q, def) => (await question(rl, `${q}${def ? ` [${def}]` : ""}: `)).trim() || def;
    o.name ??= await ask("Project name", basename(root));
    if (!o.store) {
      console.log("Where should the ledger live?\n  project  inside this project (.askflow/)\n  memory   in a separate memory repo, nothing written here\n  path     any other folder");
      o.store = await ask(`Store (${STORES.join(" | ")})`, "project");
    }
    if (o.store === "memory") {
      o.memoryRepo ??= await ask("Memory repo folder", readSettings(o.home).memoryRepo);
      o.slug ??= await ask("Folder name inside it", slugify(o.name));
    }
    if (o.store === "path") o.path ??= await ask("Ledger folder");
    if (o.store === "project" && !flags.ignore) o.gitignore = /^y/i.test(await ask("Keep the ledger out of git (add .askflow/ to .gitignore)? y/n", "n"));
    if (!flags.history) o.history = /^y/i.test(await ask("Does this project have earlier asks to load into the ledger? y/n", "n"));
    if (!o.board.mode) {
      console.log("Where do this project's tasks live?\n  mcp   in a board tool (Linear, Jira, ClickUp, Notion, …) your agent reaches through its MCP server\n  file  in a Markdown board inside the project (BOARD.md)\n  none  no board");
      for (;;) { o.board.mode = await ask(`Board (${BOARDS.join(" | ")})`, "none"); if (BOARDS.includes(o.board.mode)) break; console.log(`Unknown board «${o.board.mode}».`); }
    }
    if (o.board.mode === "mcp") {
      o.board.tool ??= await ask("Board tool");
      o.board.mcp ??= await ask("Name of its MCP server in your agent (empty if it is not connected yet)");
    }
    if (o.board.mode === "file") o.board.file ??= await ask("Board file, relative to the project", "BOARD.md");
    o.agents = await chooseAgents(flags, root, [], rl);
    rl.close();
  }
  o.agents ??= await chooseAgents(flags, root, []);
  o.store ??= "project";
  let r;
  try { r = init(o); } catch (x) { fail(x.message); }
  console.log(`Ledger for «${r.name}» created at ${r.ledger}`);
  console.log(`Next: edit ${join(r.ledger, CONFIG)} (client, what «done» means, board, spec tool, review rules).`);
  console.log(r.dayZero
    ? "Day zero declared: write with `askflow log '<json>'`."
    : `Day zero NOT declared. Load the earlier asks first (see ${join(r.ledger, "README.md")}): askflow import <batch.jsonl> [--apply], then askflow day-zero.`);
  if (r.board.mode === "file") console.log(r.boardCreated
    ? `Markdown board created at ${r.boardFile}. Tasks: askflow board add "<title>" --item <id> · askflow board move <code> "<state>"`
    : `Markdown board: ${r.boardFile} already existed and was left as it is.`);
  if (r.board.mode === "mcp") console.log(r.board.mcp
    ? `Board: ${r.board.tool || "(tool not named)"}, through the MCP server «${r.board.mcp}». The agent creates and moves tasks there; that server must be connected in every agent that works on this project.`
    : `Board: ${r.board.tool || "(tool not named)"}. Connect its MCP server in your agent (Claude Code: claude mcp add --transport http <name> <url>), then put the server's name in «board.mcp».`);
  if (o.agents.length) runInstall(o.agents, root, flags);
  else console.log("To set the workflow up for a coding agent (Claude Code, Codex, Cursor, Gemini CLI…): askflow install");
};

// The ledger only grows, so a secret written into it could never be taken out: the same check runs first.
const checkSecrets = (events, config) => {
  for (const e of events) {
    const found = scan(JSON.stringify(e), { contacts: config.guard.contacts });
    const block = found.filter((f) => f.action === "block");
    if (block.length) fail(`Nothing was written: ${e.item ?? "the event"} (${e.type}) contains ${[...new Set(block.map((f) => f.label))].join(", ")}. Take the value out and log it again.`);
    const warn = found.filter((f) => f.action === "warn");
    if (warn.length) console.error(`Note: ${e.item ?? "the event"} (${e.type}) contains ${[...new Set(warn.map((f) => f.label))].join(", ")}; the ledger keeps it for good.`);
  }
};

// The single write path after day zero (the caller checks day zero): validation and the next identifier, the
// secrets check, the zone of a new item and the spec-comparison gate, then the append.
// Gate 2 is any event that brings a spec; gate 4 is `implemented` and `reviewed`. An item cannot be opened
// with its spec already, since there is nothing compared yet.
// Called only after day zero, when every event is live work: a backlog opening (asked before the ledger) would
// hide the item from every gate and comparison, so it is itself a problem. `items` is computed only when needed.
const gateFor = (c, events, items, e) => {
  if (c.mode === "off") return [];
  if (e.type === "opened" && e.backlog) return [`${e.item}: backlog is loaded before day zero. After it, an opening is live work: log it without «backlog».`];
  if (e.type === "opened") return e.spec ? [`${e.item} is opened with a spec, before any comparison. Open it without «spec», run askflow clash ${e.item}, then log «linked» with the spec.`] : [];
  return e.spec || e.type === "implemented" || e.type === "reviewed" ? gateProblems(events, typeof items === "function" ? items() : items, e.item, c.zones) : [];
};
const enforce = (c, problems, dry = false, e = null) => {
  if (problems.length && dry) return console.error([`Dry run: the spec comparison would ${c.mode === "block" ? "refuse" : "warn about"} ${e ? `${e.item} ${e.type}` : "this event"}.`, ...problems].join("\n"));
  if (problems.length && c.mode === "block") fail(["Nothing was written: the spec comparison does not let this item pass the gate (clash.mode: block).", ...problems].join("\n"));
  if (problems.length) console.error(["Warning: the spec comparison would stop this gate (clash.mode: warn, so it was logged anyway).", ...problems].join("\n"));
};
const writeEvent = (l, incoming, { comparison = false } = {}) => {
  if (incoming?.type === "compared" && !comparison) fail(`A «compared» event is written only by the comparison itself: askflow clash ${incoming.item ?? "<id>"}`);
  let e;
  try { e = l.L.log(l.events, incoming, today()); } catch (x) { fail(x.message); }
  checkSecrets([e], l.config);
  const c = l.config.clash;
  enforce(c, gateFor(c, l.events, l.items, e));
  if (c.mode !== "off" && e.type === "opened" && !c.zones.length) console.error("Note: clash.zones is empty, so every item is compared with every open item. Draft a list with: askflow clash zones");
  if (c.mode !== "off" && e.type === "opened" && c.zones.length) {
    const z = zonesOf(e.surface, c.zones);
    if (z.unclassified) console.error(`Warning: ${e.item} is in no zone of clash.zones (${z.unknown.join(", ") || "empty surface"}). It is compared with every open item until its zone is added to the list.`);
  }
  appendFileSync(join(l.dir, "events.jsonl"), JSON.stringify(e) + "\n");
  return e;
};

const confirm = async (text) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y/i.test((await question(rl, `${text} [y/N]: `)).trim()); } finally { rl.close(); }
};

const runHooks = async (flags, remove) => {
  const o = { claudeHome: claudeHome(), home: configHome(), today: today() };
  let plan;
  try { plan = remove ? uninstallHooks({ ...o, dryRun: true }) : installHooks({ ...o, dryRun: true }); } catch (x) { fail(x.message); }
  if (remove ? plan.nothing : plan.upToDate) {
    console.log(remove ? "Nothing to remove: askflow's hooks are not installed." : `Already up to date: the security check is in ${plan.settings}.`);
    for (const w of plan.warnings ?? []) console.log(`Warning: ${w}`);
    return;
  }
  if (remove) { if (plan.diff) console.log(plan.diff); for (const f of plan.removed) console.log(`would remove ${f}`); }
  else {
    if (plan.diff) console.log(`${plan.settings}:\n${plan.diff}`);
    for (const f of plan.filesChanged) console.log(`would write ${f}`);
    console.log(`The check runs on every message in every folder; it blocks the message if it fails or takes longer than ${GUARD_TIMEOUT} seconds.`);
    console.log("The gate 0 help (experimental) comes in the same change but is off until you turn it on in a folder: askflow assist on");
    if (workFolders(o.home).length) console.log("The work control (askflow work on) comes with it: it runs before each change and after each MCP call, and acts only in the folders where it is on.");
    for (const w of plan.warnings) console.log(`Warning: ${w}`);
  }
  if (flags["dry-run"]) return console.log("Dry run: nothing was written.");
  if (!flags.yes) {
    if (!process.stdin.isTTY) fail("Nothing was written. Run it again with --yes to apply these changes.");
    if (!(await confirm("Apply these changes?"))) return console.log("Nothing was written.");
  }
  let r;
  try { r = remove ? uninstallHooks(o) : installHooks(o); } catch (x) { fail(x.message); }
  if (remove) {
    for (const c of r.changed) console.log(`removed askflow's hooks from ${c.file}`);
    for (const b of r.backups) console.log(`kept the previous version as ${b}`);
    for (const p of r.problems) console.error(p);
  } else {
    console.log(`The security check is in ${r.settings}.`);
    if (r.backup) console.log(`kept the previous version as ${r.backup}`);
    console.log(`To remove it: askflow uninstall --hooks (or, without askflow: node ${join(o.home, "hooks", "remove-hooks.mjs")})`);
  }
};

const hooksInstalled = () => existsSync(join(configHome(), "hooks", "installed.json"));

// What a [project: …] tag cites, looked up: a commit, a ledger item, or a file. A free description («error
// log») cannot be told either way.
const citedExists = (root, ledger) => ({ kind, source }) => {
  const inside = (p) => { const full = resolve(root, p); return (full === root || full.startsWith(root + "/")) && existsSync(full); };
  if (kind === "file") return inside(source);
  const commit = /^commit\s+([0-9a-f]{7,40})$/i.exec(source);
  if (commit) return spawnSync("git", ["cat-file", "-e", `${commit[1]}^{commit}`], { cwd: root }).status === 0;
  if (/^[A-Z]+-\d{4,}$/.test(source)) return !!ledger && ledger.events.some((e) => e.type === "opened" && e.item === source);
  const path = source.replace(/:\d+(?:[-–]\d+)?$/, "");
  if (/[/\\]|\.[A-Za-z0-9]{1,6}$/.test(path) && !/\s/.test(path)) return inside(path);
  return null;
};

const readInput = (file, usage) => {
  if (!file) fail(usage);
  try { return readFileSync(file === "-" ? 0 : resolve(file), "utf8"); } catch { fail(`Cannot read ${file}`); }
};

// The contract check, shared by `prompt check`, `prompt result` and `prompt open`, so a contract gets the same
// errors from each. `ledger` is the project's ({ config, events }), null without one, or { broken: true }.
// The user's own text and what they pasted, for the check of the words each [prompt] line rests on.
// --request is the user's text as typed; --pasted, what they pasted from someone else. --pasted needs --request.
const inputsFrom = (flags) => {
  if (flags.pasted !== undefined && flags.request === undefined) fail("--pasted needs --request: the check compares the words each line rests on with the user's own text.");
  const read = (f, what) => { const t = readInput(f, `${what}: give a file`); refuseSecrets(t); return t; };
  return { request: flags.request === undefined ? undefined : read(flags.request, "--request"), pasted: flags.pasted === undefined ? undefined : read(flags.pasted, "--pasted") };
};

const evaluateContract = (text, ledger, type, inputs = {}) => {
  const home = configHome();
  const config = ledger && !ledger.broken ? ledger.config : null;
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = config?.project.root || (top.status === 0 ? top.stdout.trim() : process.cwd());
  // The contract is written to files and handed to agents: the security check runs on it first.
  const secrets = scan(text).filter((f) => f.action === "block");
  const r = checkContract(text, { rules: approvedRules(home, config), rulesFiles: config?.project.rulesFiles ?? [], exists: citedExists(root, config ? ledger : null), type, request: inputs.request, pasted: inputs.pasted });
  if (secrets.length) r.errors.unshift(`it contains ${[...new Set(secrets.map((f) => f.label))].join(", ")} (${secrets.map((f) => `line ${f.line}`).join(", ")}): take the value out`);
  const warnings = [...r.warnings, ...signals(text).map((s) => `the text ${s}: make sure it is quoted as data, not followed`)];
  const moved = inputs.request === undefined ? null : quotedWarning(inputs.request);
  if (moved) warnings.push(moved);
  return { r, warnings, home, root };
};
const NOT_READY = (errors) => `The contract is not ready (${errors.length}):\n${errors.map((e) => `- ${e}`).join("\n")}`;

const runPromptCheck = (file, flags) => {
  const text = readInput(file, "Usage: askflow prompt check <file|-> (the contract, or - to read it from standard input)");
  const ledger = projectLedger(process.cwd(), configHome());
  if (ledger?.broken) console.error("Note: this project's askflow config is not valid, so its approved rules and rules files are not used.");
  if (flags.type && !CONTRACT_TYPES.includes(flags.type)) fail(`Unknown type «${flags.type}» (one of: ${CONTRACT_TYPES.join(", ")}).`);
  const inputs = inputsFrom(flags);
  const { r, warnings, home, root } = evaluateContract(text, ledger, flags.type, inputs);
  if (flags.json) {
    const out = checkOutput(text, r, warnings, inputs);
    if (!r.errors.length && flags.log) out.logged = logPrompt({ home, root, type: r.type, answers: parseAnswers(flags.answers), assumptions: r.assumptions });
    printJson(out);
    process.exit(r.errors.length ? 1 : 0);
  }
  for (const w of warnings) console.log(`Warning: ${w}`);
  if (r.errors.length) { console.error(NOT_READY(r.errors)); process.exit(1); }
  console.log(`Contract OK${r.type ? ` (${r.type})` : ""}: ten sections, every line with its origin · ${r.assumptions} assumption(s).`);
  if (flags.log) {
    const entry = logPrompt({ home, root, type: r.type, answers: parseAnswers(flags.answers), assumptions: r.assumptions });
    console.log(`Logged locally (${join(home, "gate0-log.jsonl")}): ${entry.type}, ${entry.questions.length} question(s), ${entry.assumptions} assumption(s); no text.`);
  }
};

// The security check comes first on whatever a program hands in: a refused text prints its types and
// places, never its values, and nothing else is read.
const refuseSecrets = (text) => {
  const found = blockedBy(text);
  if (!found.length) return;
  printJson(blockedOutput(found));
  console.error(`Refused: the text contains ${[...new Set(found.map((f) => f.label))].join(", ")}. Take the value out and try again.`);
  process.exit(1);
};

// The commands a program runs. An option it got wrong is refused, never ignored: a lost --pasted would let a
// client's text through as if nobody had pasted anything.
const PROGRAM_FLAGS = new Set(["ledger", "json", "type", "log", "answers", "request", "pasted", "answered", "write", "title", "origin", "protection", "surface", "verify", "mode"]);
const programMode = (sub, flags) => {
  if (!["facts", "preparer", "result"].includes(sub) && !(["check", "open"].includes(sub) && flags.json)) return;
  programOutput = true;
  process.once("uncaughtException", (x) => fail(`Unexpected error: ${x.message}`));
  for (const [k, v] of Object.entries(flags)) {
    if (!PROGRAM_FLAGS.has(k)) fail(`Unknown option --${k.split("=")[0]}${k.includes("=") ? " (write the value after a space, not after «=»)" : ""}.`);
    if (v === undefined) fail(`--${k} needs a value.`);
  }
};

const runPromptFacts = (file, flags) => {
  const request = readInput(file, "Usage: askflow prompt facts <file|-> (the request text, or - to read it from standard input)");
  refuseSecrets(request);
  const pasted = flags.pasted === undefined ? undefined : readInput(flags.pasted, "--pasted: give a file");
  if (pasted !== undefined) refuseSecrets(pasted);
  const { facts } = gatherFacts({ request, pasted, cwd: process.cwd(), home: configHome() });
  printJson(facts);
};

// The user's answers, from a Preparer answer whose questions have an `answer`: [{ question, answer }].
const answersFrom = (file) => {
  const text = readInput(file, "");
  refuseSecrets(text);
  const read = readResult(text);
  if (read.error) fail(`--answered ${file}: ${read.error}`);
  const qs = read.result.questions ?? [];
  if (qs.some((q) => !q.answer)) fail(`--answered ${file}: every question needs an answer (${qs.filter((q) => !q.answer).map((q) => q.id).join(", ")} have none).`);
  return qs.map((q) => ({ question: q.text, answer: q.answer === "other" ? q.answerText : q.options.find((o) => o.id === q.answer)?.text ?? q.answer }));
};

const runPromptPreparer = (file, flags) => {
  const out = { schema: "askflow/gate0-preparer-prompt@1", system: preparerSystem(), result: RESULT, tools: ["Read", "Grep", "Glob"] };
  if (file) {
    const request = readInput(file, "");
    refuseSecrets(request);
    const pasted = flags.pasted === undefined ? undefined : readInput(flags.pasted, "--pasted: give a file");
    if (pasted !== undefined) refuseSecrets(pasted);
    const { facts } = gatherFacts({ request, pasted, cwd: process.cwd(), home: configHome() });
    out.facts = facts;
    out.user = preparerUser(request, facts, flags.answered ? answersFrom(flags.answered) : [], pasted);
  }
  printJson(out);
};

// A Preparer answer read and checked: → { out, result, check } (out is askflow/gate0-result-check@1).
const evaluateResult = (text, ledger, inputs = {}) => {
  const out = { schema: "askflow/gate0-result-check@1", ok: false, errors: [], warnings: [], unanswered: [] };
  const read = readResult(text);
  if (read.error) { out.errors.push(read.error); return { out }; }
  const shape = checkResult(read.result);
  out.result = read.result;
  out.errors.push(...shape.errors);
  out.warnings.push(...shape.warnings);
  out.unanswered = Array.isArray(read.result.questions) ? unanswered(read.result).map((q) => String(q.id)) : [];
  if (typeof read.result.contract === "string") {
    const { r, warnings } = evaluateContract(read.result.contract, ledger, undefined, inputs);
    out.check = checkOutput(read.result.contract, r, warnings, inputs);
    out.errors.push(...r.errors);
  }
  out.ok = !out.errors.length;
  return { out, result: read.result };
};

const runPromptResult = (file, flags) => {
  const text = readInput(file, "Usage: askflow prompt result <file|-> (the Preparer's answer, JSON or its text format)");
  refuseSecrets(text);
  const ledger = projectLedger(process.cwd(), configHome());
  const { out } = evaluateResult(text, ledger, inputsFrom(flags));
  printJson(out);
  process.exit(out.ok ? 0 : 1);
};

// Only one writer at a time in a ledger folder, so two identical calls cannot both append. A lock left by a
// process that died is taken over after 10 seconds.
const withLock = (dir, fn) => {
  const lock = join(dir, ".events.lock");
  const started = Date.now();
  for (;;) {
    try { closeSync(openSync(lock, "wx")); break; } catch (x) {
      if (x.code !== "EEXIST") throw x;
      try { if (Date.now() - statSync(lock).mtimeMs > 10_000) { unlinkSync(lock); continue; } } catch { continue; }
      if (Date.now() - started > 5_000) fail(`The ledger is busy (${lock}). Try again; if no askflow is running, delete that file.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  // fail() and checkSecrets leave with process.exit, which skips `finally`: the exit handler cleans up too.
  const release = () => { try { unlinkSync(lock); } catch { /* already gone */ } };
  process.once("exit", release);
  try { return fn(); } finally { release(); process.removeListener("exit", release); }
};

const runPromptOpen = (file, flags) => {
  const text = readInput(file, "Usage: askflow prompt open <file|-> [--write] (a contract, or the Preparer's answer as JSON)");
  const json = !!flags.json;
  const out = { schema: OPEN, ok: false, written: false, errors: [], warnings: [] };
  // A contract that does not pass gets exactly what `askflow prompt check` prints; anything else, its reason.
  const refuse = (errors, { contract = false } = {}) => {
    if (json) { out.errors = errors; printJson(out); process.exit(1); }
    for (const w of out.warnings) console.log(`Warning: ${w}`);
    console.error(contract ? NOT_READY(errors) : errors.join("\n"));
    process.exit(1);
  };
  refuseSecrets(text);
  const inputs = inputsFrom(flags);
  let l = open(flags);
  // A whole Preparer answer, or a contract on its own.
  let contract = text;
  if (text.trim().startsWith("{")) {
    const { out: res, result } = evaluateResult(text, l, inputs);
    out.warnings.push(...res.warnings);
    if (res.errors.length) return refuse(res.errors, { contract: true });
    if (res.unanswered.length) return refuse([`the Preparer's questions are not answered yet (${res.unanswered.join(", ")}): ask the user, run the Preparer again with the answers, and open the contract it returns`]);
    contract = result.contract;
  }
  const { r, warnings } = evaluateContract(contract, l, flags.type, inputs);
  out.warnings.push(...warnings);
  if (r.errors.length) return refuse(r.errors, { contract: true });
  let incoming;
  try {
    incoming = openedEvent(contract, r, l.config, {
      title: flags.title, origin: flags.origin, protection: flags.protection, mode: flags.mode,
      surface: flags.surface ? String(flags.surface).split(",").map((x) => x.trim()).filter(Boolean) : undefined,
      verify: flags.verify === undefined ? undefined : !/^(?:no|false|0)$/i.test(flags.verify),
    });
  } catch (x) { return refuse([x.message]); }
  const show = (e, note) => {
    if (json) { printJson({ ...out, ok: true, event: e }); return; }
    for (const w of out.warnings) console.log(`Warning: ${w}`);
    console.log(JSON.stringify(e, null, 2));
    console.log(note);
  };
  const existing = alreadyOpened(l.events, incoming);
  if (existing) { out.existing = existing; return show(l.events.find((e) => e.item === existing && e.type === "opened"), `This contract already opened ${existing}: nothing written.`); }
  out.warnings.push(...overlaps(incoming, openRequests(l).filter((x) => x.id)));
  if (!flags.write) {
    let e;
    try { e = l.L.log(l.events, incoming, today()); } catch (x) { return refuse(x.message.split("\n")); }
    return show(e, "Not written: this is the event `--write` would append. Nothing changed in the ledger.");
  }
  if (!existsSync(join(l.dir, "DAY-ZERO"))) return refuse(["Day zero has not been declared: load earlier asks with `askflow import`, then run `askflow day-zero`."]);
  let problem = null;
  const e = withLock(l.dir, () => {
    l = open(flags); // read again inside the lock: another call may have written since
    const again = alreadyOpened(l.events, incoming);
    if (again) { out.existing = again; return null; }
    try { return writeEvent(l, incoming); } catch (x) { problem = x.message.split("\n"); return null; }
  });
  if (problem) return refuse(problem);
  if (!e) return show(l.events.find((x) => x.item === out.existing && x.type === "opened"), `This contract already opened ${out.existing}: nothing written.`);
  out.written = true;
  show(e, `${e.item} · opened logged. Regenerate the views with: askflow views`);
};

const { flags, rest } = parseArgs(process.argv.slice(2));
const [command, arg] = rest;

if (flags.help || !command || command === "help") console.log(HELP);
else if (command === "init") await runInit(flags);
else if (command === "install" && flags.hooks) await runHooks(flags, false);
else if (command === "uninstall") {
  if (!flags.hooks) fail("askflow uninstall --hooks removes askflow's hooks. The skill and agents in ~/.claude are plain files you can delete.");
  await runHooks(flags, true);
} else if (command === "hook" && arg === "assist") {
  // Fails open: whatever happens, exit 0, and print nothing unless there is help to give.
  let out = "";
  try { out = runAssist({ raw: readFileSync(0, "utf8"), agent: flags.agent || "claude", home: configHome(), event: flags.event === "session-start" ? "session-start" : "prompt" }); } catch { out = ""; }
  process.stdout.write(out);
  process.exit(0);
} else if (command === "hook" && arg === "files") {
  // Fails closed: on any error the hook command's `|| exit 2` denies the tool call.
  try { process.stdout.write(runFilesGuard({ raw: readFileSync(0, "utf8") })); }
  catch (x) { console.error(`askflow could not check this file access, so it is refused: ${x.message}`); process.exit(2); }
} else if (command === "hook" && arg === "work") {
  try { process.stdout.write(runWork({ raw: readFileSync(0, "utf8"), home: configHome() })); }
  catch (x) { console.error(`askflow hook work: ${x.message}`); process.exit(1); }
} else if (command === "hook") {
  if (arg !== "guard") fail("Usage: askflow hook guard|assist|work|files --agent claude (the agent's hooks run these, with their input on stdin).");
  try { process.stdout.write(runGuard({ raw: readFileSync(0, "utf8"), agent: flags.agent || "claude", home: configHome() })); }
  catch (x) { console.error(`askflow hook guard: ${x.message}`); process.exit(1); }
} else if (command === "assist") {
  const home = configHome();
  const dir = resolve(expand(rest[2] ?? process.cwd()));
  if (arg === "on" || arg === "off") {
    if (!existsSync(dir)) fail(`Folder not found: ${dir}`);
    try { setAssist(home, dir, arg === "on"); } catch (x) { fail(x.message); }
    console.log(arg === "on" ? `Gate 0 help (experimental) is on for ${dir} and the folders inside it.` : `Gate 0 help is off for ${dir}.`);
    if (arg === "on" && !hooksInstalled()) console.log("The hook that gives it is not installed yet: askflow install --hooks");
  } else if (arg === "status" || !arg) {
    const folders = assistFolders(home);
    console.log(isAssisted(dir, home) ? `Gate 0 help is on here (${dir}).` : `Gate 0 help is off here (${dir}). Turn it on: askflow assist on`);
    if (folders.length) console.log(`On for:\n${folders.map((f) => `- ${f}`).join("\n")}`);
    if (!hooksInstalled()) console.log("The hook that gives it is not installed: askflow install --hooks");
  } else fail("Usage: askflow assist on|off|status [dir]");
} else if (command === "work") {
  const home = configHome();
  const dir = resolve(expand(rest[arg === "merges" ? 3 : 2] ?? process.cwd()));
  if (!existsSync(dir)) fail(`Folder not found: ${dir}`);
  const hooked = () => { try { return installHooks({ claudeHome: claudeHome(), home, today: today(), dryRun: true, version: "0.0.0" }).upToDate; } catch { return false; } };
  if (arg === "on" || arg === "off") {
    try { setWork(home, dir, arg === "on"); } catch (x) { fail(x.message); }
    console.log(arg === "on" ? `Work control is on for ${dir}, the folders inside it and its worktrees.` : isWorkOn(dir, home) ? `${dir} is off the list, but a folder above it still has the work control on.` : `Work control is off for ${dir}.`);
    if (arg === "on" && !projectLedger(dir, home)) console.log("This folder has no askflow ledger, so there is nothing to check yet: askflow init");
    if (arg === "on" && !hooked()) console.log("The hook that applies it is not installed yet: askflow install --hooks");
    if (arg === "off" && !workFolders(home).length && !hooked()) console.log("No folder has it on now. The hook is still in Claude Code's settings, doing nothing: askflow install --hooks takes it out.");
  } else if (arg === "merges") {
    if (!["ask", "allow"].includes(rest[2])) fail("Usage: askflow work merges ask|allow [dir]");
    try { setMerges(home, dir, rest[2] === "allow"); } catch (x) { fail(x.message); }
    console.log(mergesAllowed(dir, home) ? `Merges go through without asking in ${dir} and the folders inside it.` : `Each merge in ${dir} waits for the person's answer.`);
    if (!isWorkOn(dir, home)) console.log("The work control is off here, so nothing is checked yet: askflow work on");
  } else if (arg === "status" || !arg) {
    const on = isWorkOn(dir, home);
    console.log(on ? `Work control is on here (${dir}).` : `Work control is off here (${dir}). Turn it on: askflow work on`);
    const ledger = projectLedger(dir, home);
    if (ledger?.broken) console.log("The ledger's configuration is not valid: askflow config says why.");
    else if (ledger) {
      const copy = copyOf(dir), r = checkWork({ ledger, copy, home, dryRun: true });
      console.log(`${copy.branch ? `On «${copy.branch}»: ` : ""}${r.ids.length ? r.ids.join(", ") : "no item started"}${r.ids.length && !r.problems.length ? " · ready to work" : ""}`);
      for (const p of r.problems) console.log(`- ${p}`);
      if (on) console.log(mergesAllowed(dir, home) ? "Merges: go through without asking." : "Merges: each one asks the person.");
    }
    const folders = workFolders(home);
    if (folders.length) console.log(`On for:\n${folders.map((f) => `- ${f}`).join("\n")}`);
    if (folders.length && !hooked()) console.log("The hook that applies it is not installed, or not up to date: askflow install --hooks");
  } else fail("Usage: askflow work on|off|status [dir] · askflow work merges ask|allow [dir]");
} else if (command === "start") {
  const ids = rest.slice(1);
  if (!ids.length) fail("Usage: askflow start <id> [<id>…]");
  const l = open(flags);
  let r;
  try { r = startWork({ ledger: { dir: l.dir, config: l.config, events: l.events }, dir: process.cwd(), home: configHome(), ids }); } catch (x) { fail(x.message); }
  console.log(`Started ${ids.join(", ")}${r.branch ? ` on «${r.branch}»` : ""}.`);
  for (const m of r.moved) console.log(`Board: ${m}`);
  if (r.problems.length) console.log(`Not ready to change code yet:\n${r.problems.map((p) => `- ${p}`).join("\n")}`);
} else if (command === "prompt") {
  programMode(arg, flags);
  if (arg === "skeleton") { if (rest[2] && !CONTRACT_TYPES.includes(rest[2])) fail(`Unknown type «${rest[2]}» (one of: ${CONTRACT_TYPES.join(", ")}).`); console.log(skeleton(rest[2])); }
  else if (arg === "check") runPromptCheck(rest[2], flags);
  else if (arg === "facts") runPromptFacts(rest[2], flags);
  else if (arg === "preparer") runPromptPreparer(rest[2], flags);
  else if (arg === "result") runPromptResult(rest[2], flags);
  else if (arg === "open") runPromptOpen(rest[2], flags);
  else fail("Usage: askflow prompt check <file|-> [--type bug|feature|research] [--log] [--answers id=option,…] [--json] · askflow prompt skeleton [type] · askflow prompt facts|preparer|result|open <file|->");
} else if (command === "guard") {
  if (arg !== "sample" || !rest[2]) fail("Usage: askflow guard sample <dir>");
  const dir = resolve(expand(rest[2]));
  if (!existsSync(dir)) fail(`Folder not found: ${dir}`);
  const terms = readSettings(configHome()).guard?.terms ?? [];
  const prompts = [];
  for (const f of readdirSync(dir).sort()) {
    const text = readFileSync(join(dir, f), "utf8");
    if (/\.(txt|md)$/.test(f)) prompts.push({ where: f, text });
    else if (f.endsWith(".jsonl")) text.split("\n").forEach((l, i) => { if (!l.trim()) return; try { const p = JSON.parse(l).prompt; if (typeof p === "string") prompts.push({ where: `${f}:${i + 1}`, text: p }); } catch { console.error(`${f}:${i + 1}: not JSON, skipped`); } });
  }
  const types = {}, blocked = [];
  for (const p of prompts) {
    const b = scan(p.text, { terms }).filter((x) => x.action === "block");
    if (!b.length) continue;
    blocked.push(`${p.where}: ${b.map((x) => `${x.label} at line ${x.line}, column ${x.column}`).join("; ")}`);
    for (const x of b) types[x.type] = (types[x.type] ?? 0) + 1;
  }
  const pct = prompts.length ? ((100 * blocked.length) / prompts.length).toFixed(1) : "0.0";
  console.log(`${prompts.length} prompts · ${blocked.length} would be blocked (${pct}%)`);
  if (blocked.length) console.log(`By type: ${Object.entries(types).map(([k, v]) => `${k}: ${v}`).join(" · ")}\n${blocked.map((b) => `- ${b}`).join("\n")}`);
  console.log("Check each one: a block of something that is not a secret or personal data is a false positive.");
} else if (command === "install") {
  const project = resolve(expand(flags.project ?? process.cwd()));
  const agents = await chooseAgents(flags, project, ["claude"]);
  if (!agents.length) console.log("Nothing chosen, nothing written.");
  runInstall(agents, project, flags);
} else if (command === "guide") {
  try { console.log(guide(arg)); } catch (x) { fail(x.message); }
} else if (command === "config") {
  const l = open(flags);
  console.log(JSON.stringify({ ledger: l.dir, dayZero: existsSync(join(l.dir, "DAY-ZERO")), boardSnapshot: l.boardFile ? null : l.snapshot, boardFile: l.boardFile, config: l.config }, null, 2));
} else if (command === "validate") {
  const l = open(flags);
  console.log(`Ledger valid: ${l.events.length} events, ${l.items.size} items`);
} else if (command === "views") {
  const l = open(flags);
  mkdirSync(join(l.dir, "views"), { recursive: true });
  const written = ["SUMMARY.md", "STATUS.md"];
  writeFileSync(join(l.dir, "views", "SUMMARY.md"), l.L.summaryView(l.items, today()));
  writeFileSync(join(l.dir, "views", "STATUS.md"), l.L.statusView(l.items, today()));
  if ([...l.items.values()].some((a) => a.backlog)) { writeFileSync(join(l.dir, "views", "BACKLOG.md"), l.L.backlogView(l.items, today())); written.push("BACKLOG.md"); }
  console.log(`views/ regenerated (${written.join(", ")}; ${l.items.size} items)`);
} else if (command === "show") {
  const l = open(flags);
  const a = l.items.get(arg);
  if (!a) fail(`No such item: ${arg}`);
  console.log(l.L.itemView(a));
} else if (command === "log") {
  const l = open(flags);
  if (!existsSync(join(l.dir, "DAY-ZERO"))) fail("Day zero has not been declared: load earlier asks with `askflow import`, then run `askflow day-zero`.");
  let incoming;
  try { incoming = JSON.parse(arg ?? ""); } catch (x) { fail(x.message); }
  const e = writeEvent(l, incoming);
  console.log(`${e.item} · ${e.type} logged. Regenerate the views with: askflow views`);
} else if (command === "clash") {
  const l = open(flags);
  const c = l.config.clash;
  if (arg === "zones") console.log(JSON.stringify({ zones: zoneDraft(l.items) }, null, 2));
  else {
    if (!l.items.has(arg)) fail(`No such item: ${arg ?? "(none given)"}. Usage: askflow clash <id> [--candidates] [--gate 2|4] · askflow clash zones`);
    const cands = candidates(l.items, arg, c.zones);
    if (flags.candidates) {
      console.log(`${arg} · ${cands.length} candidates${cands.length ? ":" : ": nothing in its zone to compare with."}`);
      for (const x of cands) console.log(`- ${x.id} · ${x.why} — ${l.items.get(x.id).title}`);
    } else {
      if (!existsSync(join(l.dir, "DAY-ZERO"))) fail("Day zero has not been declared: load earlier asks with `askflow import`, then run `askflow day-zero`.");
      const gate = flags.gate === undefined ? 2 : Number(flags.gate);
      if (![2, 4].includes(gate)) fail("--gate is 2 (before working) or 4 (before the merge).");
      let answers = [], error;
      if (cands.length) {
        try { answers = runComparer({ request: buildRequest(l.items, arg, cands), command: c.command, model: c.model, budget: c.budget, timeout: Number(c.timeout) }); }
        catch (x) { error = x.message; }
      }
      const checked = checkAnswers(l.items, arg, cands, answers);
      const e = writeEvent(l, comparisonEvent({ id: arg, gate, cands, checked, print: fingerprint(l.items, arg, cands), error }), { comparison: true });
      console.log(reportLines(l.items, arg, e, l.config.origins).join("\n"));
    }
  }
} else if (command === "import") {
  const l = open(flags);
  if (!arg || !existsSync(arg)) fail(`Batch file not found: ${arg ?? "(none given)"}`);
  let added;
  try { added = l.L.importBatch(l.events, parse(readFileSync(arg, "utf8")), today()); } catch (x) { fail(x.message); }
  checkSecrets(added, l.config);
  const forged = added.find((e) => e.type === "compared");
  if (forged) fail(`Nothing was written: a «compared» event is written only by the comparison itself: askflow clash ${forged.item}`);
  // After day zero an import is live work like any other: the same gates apply, event by event.
  if (existsSync(join(l.dir, "DAY-ZERO"))) added.forEach((e, i) => { const book = [...l.events, ...added.slice(0, i)]; enforce(l.config.clash, gateFor(l.config.clash, book, () => l.L.compute(book, l.board), e), !flags.apply, e); });
  const opened = added.filter((e) => e.type === "opened");
  const range = opened.length ? ` (${opened[0].item} … ${opened.at(-1).item})` : "";
  if (flags.apply) {
    appendFileSync(join(l.dir, "events.jsonl"), added.map((e) => JSON.stringify(e)).join("\n") + (added.length ? "\n" : ""));
    console.log(`${added.length} events appended, ${opened.length} items${range}.`);
  } else console.log(`Dry run: ${added.length} events, ${opened.length} items${range} would be appended. Nothing written; repeat with --apply.`);
} else if (command === "day-zero") {
  const l = open(flags);
  if (existsSync(join(l.dir, "DAY-ZERO"))) fail(`Day zero was already declared:\n${readFileSync(join(l.dir, "DAY-ZERO"), "utf8").trim()}`);
  const text = dayZeroText(today(), l.events.length, l.items.size);
  writeFileSync(join(l.dir, "DAY-ZERO"), text);
  console.log(text.trim());
} else if (command === "reconcile") {
  const l = open(flags);
  if (!l.config.board.enabled) fail("This project has no board configured (board.enabled is false).");
  if (!l.snapshot) fail(l.boardFile ? `The Markdown board is missing: ${l.boardFile}` : "No board snapshot (board-*.tsv) in the ledger folder.");
  const r = l.L.reconcile(l.items, l.board);
  mkdirSync(join(l.dir, "views"), { recursive: true });
  writeFileSync(join(l.dir, "views", "RECONCILIATION.md"), l.L.reconciliationView(r, l.snapshot));
  console.log(Object.entries(r).map(([k, v]) => `${k}: ${v.length}`).join(" · ") + " → views/RECONCILIATION.md");
} else if (command === "board") {
  const l = open(flags);
  const b = l.config.board;
  const [, action, first, second] = rest;
  if (!b.enabled) fail("This project has no board configured (board.enabled is false).");
  if (b.mode !== "file") {
    const where = `${b.tool || "a board tool"}, through the MCP server «${b.mcp || "not set: board.mcp"}»`;
    if (action) fail(`This project's board is ${where}: create and move tasks there, with that server's tools.`);
    console.log(`Board: ${where}.${l.snapshot ? ` Latest snapshot: ${l.snapshot}.` : " No snapshot yet (board-*.tsv) for askflow reconcile."}`);
  } else if (!action) {
    const count = (s) => [...l.board.values()].filter((t) => t.state === s).length;
    console.log(`Board: ${l.boardFile}\n${b.states.map((s) => `${s}: ${count(s)}`).join(" · ")}`);
  } else if (action === "add" || action === "move") {
    const text = existsSync(l.boardFile) ? readFileSync(l.boardFile, "utf8") : "";
    try {
      if (action === "move") {
        const r = moveTask(text, b, first, second);
        const no = isWorkOn(dirname(l.boardFile), configHome()) ? boardRefusal(l, text, r.text) : null;
        if (no) fail(no);
        writeFileSync(l.boardFile, r.text);
        console.log(`${r.code} moved to «${r.state}».`);
      } else {
        const item = flags.item;
        if (item && !l.items.has(item)) fail(`No such item: ${item}`);
        if (item && !existsSync(join(l.dir, "DAY-ZERO"))) fail("Day zero has not been declared: a task cannot be linked to an item yet.");
        const r = addTask(text, b, { title: first, state: flags.state, item });
        const e = item ? l.L.log(l.events, { item, type: "linked", task: r.code }, today()) : null; // checked before anything is written
        const no = e && isWorkOn(dirname(l.boardFile), configHome()) ? boardRefusal({ config: l.config, events: [...l.events, e] }, text, r.text) : null;
        if (no) fail(no);
        mkdirSync(dirname(l.boardFile), { recursive: true });
        writeFileSync(l.boardFile, r.text);
        if (e) appendFileSync(join(l.dir, "events.jsonl"), JSON.stringify(e) + "\n");
        console.log(`${r.code} added to «${r.state}»${e ? ` and linked to ${item}` : ""}.`);
      }
    } catch (x) { fail(x.message); }
  } else fail(`Unknown board action «${action}». Try: askflow board add "<title>" · askflow board move <code> "<state>"`);
} else fail(`Unknown command «${command}». Try: askflow help`);
