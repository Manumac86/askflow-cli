// Project configuration: everything that is specific to one project lives here, never in the engine.
// The engine reads: idPrefix, origins, protections, done.gapLabel, board.enabled/doneStates/foreign,
// (the CLI also reads board.mode/file/states/taskPrefix to keep the Markdown board),
// spec.enabled, gaps, backlog.marks and summary.needsInput; the security check reads guard.contacts and
// gate 0 reads gate0.rules, the work control reads work, board.workingStates, board.mcp and board.sprint, and the spec-clash check reads clash and gaps.missingComparison.
// The rest is read by the skill and the agents.

export const DEFAULTS = {
  version: 1,
  name: "",
  idPrefix: "A",
  project: {
    root: "",               // absolute path of the working copy
    repo: "",               // e.g. "org/name" on the code host
    integrationBranch: "main",
    mergeAuthority: "",     // who gives the explicit order to merge
    localGate: "",          // what must pass locally before each commit, e.g. "lint, types, tests, build"
    rulesFiles: [],         // files with the project's working rules, e.g. ["CLAUDE.md"]
  },
  origins: {
    client: { isClient: true, requiresVerification: true },
    owner: {},
    finding: {},
    import: {},
  },
  client: {
    name: "",               // who "the client" is
    documents: [],          // where their documents live
    mail: "",               // where their mail is and how it may be accessed
    literalCriteria: true,  // their acceptance criteria are copied, never rewritten
    aliasNote: "",          // how the client numbers their own asks
  },
  done: {
    definition: "",         // what "done" means, e.g. "seen working on screen in production, with a screenshot"
    gapLabel: "closed without verification",
    url: "",                // where to verify (production URL), if any
    testData: "",           // the only data the verifier may touch
    sessionOpenedBy: "",    // who opens the authenticated session; agents never type credentials
    evidenceDir: "evidence",
    alwaysCheck: [],        // what the verifier checks on every screen besides the criteria
  },
  board: {
    enabled: false,
    mode: "",               // "mcp": a board tool the agent reaches through its MCP server · "file": a Markdown board
    tool: "",               // mcp: the tool's name, e.g. "Linear", "Jira", "ClickUp", "Notion"
    mcp: "",                // mcp: the name of the MCP server as the agent knows it
    file: "BOARD.md",       // file: where the Markdown board is, relative to project.root
    states: ["To do", "In progress", "Done"], // file: the board's sections, in order
    taskPrefix: "T",        // file: task codes are T-1, T-2, …
    project: "", sprint: "", assignee: "", titleTag: "",
    doneStates: ["done"],
    workingStates: ["In progress"], // the states that mean someone is on it (the work control reads them; "in_progress" is the same)
    storyPoints: false,
    nameInRepo: true,       // false: the board is never mentioned in the repository
    foreign: { column: 7, values: [], rule: "" }, // snapshot column that marks tasks owned by someone else
  },
  spec: { enabled: false, tool: "", path: "" },
  gaps: { missingCriteria: true, missingSpec: true, missingTask: true, unknownProtection: true, missingComparison: true },
  backlog: {
    cutoff: "",
    marks: {
      "NO TRACE": "No trace: no spec, PR or decision closes it",
      "UNSURE": "Unsure: could not be decided from the sources at hand",
      "DEFERRED": "Explicitly deferred",
    },
  },
  work: {
    exempt: ["*.md", "*.mdx", "*.txt", "docs/**"], // files the work control lets change without an item in progress
  },
  review: { rules: [] },    // product and code rules the PR reviewer enforces
  guard: {
    contacts: "warn",       // emails and phone numbers in a message: "warn" (default) or "block"
  },
  gate0: {
    rules: [],              // approved rules gate 0 applies, written by hand: {"id": "bugs-need-a-test",
                            //   "text": "Every bug fix comes with a test that failed before it", "applies": ["bug"]}
                            //   (applies: bug | feature | research; leave it out for every kind of work)
  },
  clash: {
    mode: "warn",           // gates 2 and 4 check the spec comparison: "off", "warn" (logs anyway, says why) or "block"
    zones: [],              // the project's fixed list: {"name": "login", "synonyms": ["access"], "crossCutting": false}
                            //   (crossCutting: compared with every item, e.g. permissions, sessions, billing)
    command: "claude",      // the comparer: a headless Claude Code with no tools
    model: "",              // empty: Claude Code's default
    budget: "",             // most dollars one comparison may spend (--max-budget-usd); empty: no limit
    timeout: 300,           // seconds
  },
  protections: ["unit", "e2e", "manual", "none", "unknown"],
  summary: { needsInput: "decision|decide|confirm|contradict" },
};

export const BOARD_MODES = ["", "mcp", "file"];
const plain = (x) => x && typeof x === "object" && !Array.isArray(x);
const merge = (base, over) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) out[k] = plain(v) && plain(base[k]) ? merge(base[k], v) : v;
  return out;
};

// Defaults fill the gaps. Origins and backlog marks are the project's own vocabulary: they replace, never mix.
export const normalize = (raw = {}) => {
  const cfg = merge(structuredClone(DEFAULTS), raw);
  if (raw.origins) cfg.origins = raw.origins;
  if (raw.backlog?.marks) cfg.backlog.marks = raw.backlog.marks;
  if (cfg.board.enabled && !cfg.board.mode) cfg.board.mode = "mcp"; // configs from before the Markdown board
  return cfg;
};

export const checkConfig = (cfg) => {
  const errors = [];
  if (!cfg.name) errors.push("config: «name» is required");
  if (!/^[A-Z]+$/.test(cfg.idPrefix ?? "")) errors.push("config: «idPrefix» must be capital letters only");
  if (!plain(cfg.origins) || !Object.keys(cfg.origins).length) errors.push("config: at least one origin is required");
  if (!Array.isArray(cfg.protections) || !cfg.protections.length) errors.push("config: «protections» cannot be empty");
  if (!Array.isArray(cfg.board?.doneStates)) errors.push("config: «board.doneStates» must be a list");
  if (!BOARD_MODES.includes(cfg.board?.mode ?? "")) errors.push(`config: «board.mode» must be one of: ${BOARD_MODES.filter(Boolean).join(", ")}`);
  if (cfg.board?.enabled && cfg.board.mode === "file") {
    if (!Array.isArray(cfg.board.states) || !cfg.board.states.length) errors.push("config: «board.states» cannot be empty for a Markdown board");
    else if (Array.isArray(cfg.board.doneStates) && !cfg.board.doneStates.some((s) => cfg.board.states.includes(s))) errors.push(`config: none of «board.doneStates» is one of «board.states» (${cfg.board.states.join(", ")})`);
    if (!cfg.board.file) errors.push("config: «board.file» is required for a Markdown board");
  }
  if (!["warn", "block"].includes(cfg.guard?.contacts)) errors.push("config: «guard.contacts» must be warn or block");
  const texts = (x) => Array.isArray(x) && x.every((s) => typeof s === "string" && s.trim());
  if (!texts(cfg.board?.workingStates) || !cfg.board.workingStates.length) errors.push("config: «board.workingStates» must be a list with at least one state");
  if (!texts(cfg.work?.exempt)) errors.push("config: «work.exempt» must be a list of file patterns");
  const rules = cfg.gate0?.rules;
  if (!Array.isArray(rules)) errors.push("config: «gate0.rules» must be a list");
  else rules.forEach((r, i) => {
    if (!r || typeof r.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(r.id) || typeof r.text !== "string" || !r.text.trim()) errors.push(`config: «gate0.rules» ${i + 1} needs an «id» (lowercase letters, digits and dashes) and a «text»`);
    else if (r.applies !== undefined && (!Array.isArray(r.applies) || r.applies.some((t) => !["bug", "feature", "research"].includes(t)))) errors.push(`config: «gate0.rules» «${r.id}»: «applies» is a list of bug, feature, research`);
  });
  if (Array.isArray(rules) && new Set(rules.map((r) => r?.id)).size !== rules.length) errors.push("config: «gate0.rules» has two rules with the same id");
  const c = cfg.clash ?? {};
  if (!["off", "warn", "block"].includes(c.mode)) errors.push("config: «clash.mode» must be off, warn or block");
  if (!Array.isArray(c.zones)) errors.push("config: «clash.zones» must be a list");
  else {
    c.zones.forEach((z, i) => {
      if (!z || typeof z.name !== "string" || !z.name.trim()) errors.push(`config: «clash.zones» ${i + 1} needs a «name»`);
      else if ((z.synonyms !== undefined && (!Array.isArray(z.synonyms) || z.synonyms.some((s) => typeof s !== "string" || !s.trim()))) || (z.crossCutting !== undefined && typeof z.crossCutting !== "boolean"))
        errors.push(`config: «clash.zones» «${z.name}»: «synonyms» is a list of words and «crossCutting» is true or false`);
    });
    const names = c.zones.map((z) => String(z?.name ?? "").toLowerCase());
    if (new Set(names).size !== names.length) errors.push("config: «clash.zones» has two zones with the same name");
  }
  if (typeof c.command !== "string" || !c.command.trim()) errors.push("config: «clash.command» is required");
  if (c.budget !== "" && c.budget !== undefined && !(Number(c.budget) > 0)) errors.push("config: «clash.budget» must be empty or a positive number of dollars");
  if (!(Number(c.timeout) > 0)) errors.push("config: «clash.timeout» must be a number of seconds");
  try { new RegExp(cfg.summary?.needsInput ?? ""); } catch { errors.push("config: «summary.needsInput» is not a valid pattern"); }
  return errors;
};

// What `askflow init` writes: the full shape, so every option is visible and editable.
export const template = ({ name, root, board }) => {
  const t = structuredClone(DEFAULTS);
  t.name = name;
  t.project.root = root;
  if (board?.mode === "mcp") Object.assign(t.board, { enabled: true, mode: "mcp", tool: board.tool ?? "", mcp: board.mcp ?? "" });
  if (board?.mode === "file") Object.assign(t.board, { enabled: true, mode: "file", file: board.file || t.board.file, doneStates: [t.board.states.at(-1)] });
  return t;
};
