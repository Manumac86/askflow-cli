# askflow

From ask to verified. An append-only ledger of what was asked, plus a five-gate workflow that every piece
of work goes through — built for projects where an AI coding agent does much of the work and nobody wants
to re-read every email, spec and screen to know what was asked and what is really done. It works with
Claude Code, Codex, Cursor, Gemini CLI and any agent that reads `AGENTS.md`.

- **The ledger** is an event book that only grows (`events.jsonl`). It records what was asked, when, what
  replaced it, what was decided, what was left half done and why, and what has been verified. State is
  computed from it, never written by hand.
- **The five gates** are Entry (the goal) → Spec → Test first → PR review → Verification. The ledger is
  written at each one.
- **Nothing project-specific is in the tool.** Who the client is, what "done" means, the board, the spec
  tool, the review rules: all of it lives in one configuration file per project.

Zero dependencies. Node 20 or later.

## Install

```
npm install -g askflow       # puts `askflow` on your PATH
askflow install              # sets the workflow up for your coding agents
```

To work on askflow itself: `git clone https://github.com/Manumac86/askflow-cli.git && cd askflow-cli && npm link`.

`askflow install` asks which agents you work with (pick one or several) and sets each one up:

```
Which coding agents will work with askflow?
  1) Claude Code                            skill and agents in ~/.claude  (detected)
  2) Codex                                  a section in AGENTS.md
  3) Cursor                                 .cursor/rules/askflow.mdc
  4) Gemini CLI                             a section in GEMINI.md
  5) Any other agent that reads AGENTS.md   a section in AGENTS.md
Numbers or names, comma-separated; «all» or «none» [claude]: 1,3
```

Without questions: `askflow install --agent claude,cursor` (or `all`), with `--project <dir>` if you are
not inside the project and `--dry-run` to see what would be written. With no terminal and no `--agent` it
sets up Claude Code only.

| Agent | What is written | Where |
|---|---|---|
| Claude Code | the `askflow` skill and three agents (`askflow-archivist`, `askflow-pr-reviewer`, `askflow-verifier`) | `~/.claude`, once for all projects |
| Codex, and any agent that reads `AGENTS.md` | a short marked section | `AGENTS.md` in the project |
| Cursor | an always-applied rule | `.cursor/rules/askflow.mdc` in the project |
| Gemini CLI | a short marked section | `GEMINI.md` in the project |

The section written for the other agents is a dozen lines: it tells the agent to run `askflow config` and,
if the project has a ledger, `askflow guide` — which prints the same workflow Claude Code gets as a skill,
straight from the installed package, so there is no second copy to go stale. The three roles are printed
by `askflow guide archivist`, `askflow guide pr-reviewer` and `askflow guide verifier`; an agent with
subagents starts one with that text, and one without asks you to open a fresh session with it. A review
is never done by the session that wrote the code.

Nothing of yours is overwritten: in `AGENTS.md` and `GEMINI.md` only the text between the
`<!-- askflow:start -->` and `<!-- askflow:end -->` markers is ever replaced, and a whole file that already
exists and differs is kept as `<name>.bak-<date>`.

## The security check

Before each message reaches the model, askflow can check it for secrets and personal data, on your machine,
with code alone: no network and no model, because asking a model to look for secrets would already be
sending them to it. It runs on every message in every folder where the hook is installed, with or without
a ledger, including results that background agents and other sessions send to the conversation.

```
askflow install --hooks          # shows the change to ~/.claude/settings.json and asks before applying it
askflow uninstall --hooks        # removes askflow's hooks and nothing else
```

The installer keeps a copy of the settings file (`settings.json.bak-askflow-<date>`), keeps every hook that
is not askflow's, never adds itself twice, and records the absolute paths of Node and askflow. `--dry-run`
shows the change and writes nothing; without a terminal it needs `--yes`.

| Found in the message | How | What happens |
|---|---|---|
| API keys and tokens in known formats, private keys, connection strings with a password | the format | blocked |
| Any other key or password after a word such as `token`, `key`, `secret` or `password`, also at the end of a name (`GITHUB_TOKEN=`, `"access_token":`, `accessToken:`), as in `.env` files and JSON | the word, plus a value that looks random and is not made of words (`user-profile-v2` is a name, not a key) | blocked |
| Bearer tokens and `Authorization: Basic` with a user and password | the format | blocked |
| DNI, NIE, IBAN and card numbers | the format **and** the check digit, so a commit id or an order number passes | blocked |
| Email addresses and phone numbers | the format | passes, and the agent is told not to copy them into files, commits, logs or the ledger; `guard.contacts: "block"` in a project's configuration blocks them there |
| Your own confidential terms | a local list in `~/.config/askflow/settings.json`: `{"guard": {"terms": [{"term": "…", "action": "block"}]}}` | blocked, or a warning with `"action": "warn"`. If that file cannot be read, every message is blocked until it is fixed, rather than checked without your list |

**When a message is blocked** you see the type of each value and where it is (line and column), never the
value itself. A copy of the message with each value replaced by a mark such as `[SECRET_1]` is saved in
`~/.config/askflow/blocked/` (readable only by you, deleted after 7 days), ready to send instead. If the
block is wrong, the message shows a code: send the same message again with `askflow:allow <code>` as its
first line. The code exists only after a block, works once, only for that exact message, for 10 minutes.
What is logged (`~/.config/askflow/guard-log.jsonl`, kept 90 days) is the date, the action and the types,
never the value. `askflow log` and `askflow import` run the same check, so a secret never enters the
ledger, which cannot be edited afterwards.

**If the check cannot run, the message is blocked**, with an explanation that tells the cases apart: Node
is no longer where it was (upgraded, removed, or the agent was started from an app with another
environment), askflow is no longer where it was (uninstalled or reinstalled elsewhere), or the check itself
failed. It also blocks if the check takes longer than 5 seconds. To remove the hooks without askflow:
`node ~/.config/askflow/hooks/remove-hooks.mjs`.

`askflow guard sample <dir>` runs the check over a folder of your own prompts (one per `.txt` or `.md`
file, or one `{"prompt": …}` per line of a `.jsonl`) and says how many would be blocked and why, without
showing the values, so you can measure wrong blocks on your real messages. Keep that folder outside any
repository.

### Limits

These are not covered. Know them before relying on the check.

- **A key in an unknown format, with no word such as `token`, `key` or `secret` next to it, is not
  detected.** A bare random string could be a key or a hash; askflow does not guess. Even after such a
  word, a short random value can be taken for a name: in a test of 10,000 random keys per kind, up to
  0.3% of 20-character keys passed, and none of 32 characters or more.
- **The message can stay on disk.** Blocking keeps it away from the model, but Claude Code may still keep
  the text in its local history and transcript. If a blocked value was a real secret, rotate it.
- **Blocking on failure needs Claude Code 2.1.295 or later**, the first with `"onFailure": "block"`. On an
  older version a failure or a timeout lets the message through unchecked; the installer warns about it.
  When the hook's own script is missing or the check takes longer than 5 seconds, askflow cannot answer
  at all: blocking then depends only on Claude Code honouring `onFailure`.
- **A message longer than 3,000,000 characters is blocked without being checked or saved.** If it was a
  background agent's result, ask the agent to write it to a file instead.
- **Only Claude Code has the hook for now.** In any other agent no message is checked.
- **Messages that are not yours are checked as if they were.** Claude Code runs the same hook for
  background agent results, scheduled tasks and messages from other sessions. The check treats them all
  as yours; when one is blocked, its content is kept in the redacted copy and the block message says so.
- **Sensitive data described in words** (a medical case, a negotiation) is not detected unless it is in
  your list of terms. **Text inside images and attached documents is not checked**; askflow says so when
  a message has attachments.
- **It checks what you write, not what the agent reads.** If the agent opens a `.env` on its own, askflow
  does not stop it; the Preparer's guard on credential files covers only the Preparer. Claude Code's
  permissions narrow this. Add deny rules to `.claude/settings.json` (this project) or
  `~/.claude/settings.json` (every project):

  ```json
  { "permissions": { "deny": ["Read(.env)", "Read(.env.*)"] } }
  ```

  A bare name matches at any depth under the folder the rule belongs to (`Read(.env)` is the same as
  `Read(**/.env)`), and `Read(//**/.env)` matches anywhere on the disk; `.env.*` follows from the same
  gitignore syntax, though the docs only show `.env`. Subagents inherit the rules. Claude Code applies them,
  as a best effort, to Grep and Glob, and to terminal commands it recognises as reading a named file, such
  as `cat`, `head`, `tail` or `sed`. **A terminal command is not fully covered:** one that reads without
  naming the file (`grep -r pattern .`) or a script that opens the file itself gets through. For that,
  Claude Code's docs point to its sandbox, which applies the same Read deny rules to the commands it runs,
  and say that the sandbox is not a security boundary either. Checked against
  [Claude Code's permissions docs](https://code.claude.com/docs/en/permissions) in December 2026.
- **How many good messages it blocks** depends on your messages: measure it with `askflow guard sample`.
- Windows is not tested: the hook is a POSIX shell script.

## Gate 0: understand the request

> **Experimental, and off by default.** The gate 0 help acts only in folders you turn on with
> `askflow assist on`. In the model cases the agent does not follow it reliably yet, so treat it as a trial.
> The security check above is not part of the trial: it is on wherever its hook is installed.

A short request ("fix the login") leaves the agent to guess the rest. Gate 0 turns it into a complete one
before anything is touched: a read-only agent, the **Preparer**, fills in what the project already knows,
and you answer only what nobody else can. It is help, so it never blocks a message; the security check is a
separate hook. It works in any folder, with or without a ledger, but only where you turn it on:

```
askflow install --hooks          # the same change as the security check: it adds both hooks
askflow assist on                # turn the help on for this folder and the folders inside it
askflow assist off | status
```

**What the agent receives.** The first message of a session, and the first after a compaction or `/clear`,
gets the rules below plus the facts askflow can read with code: the branch and uncommitted changes, the last
commits, up to five open requests from the ledger (related ones first), what "done" means, and your approved
rules. Commit messages and request titles go in as data, marked so, never as instructions. A command or a
short confirmation ("yes", "go on", "2a") gets nothing. A later message of 12 words or more gets one line:
if it starts new work, apply gate 0. All of it fits in 2,500 characters.

**The contract.** New work starts with ten sections, each between its tags: context, goal, scope,
constraints, process, behaviour, output, acceptance criteria, examples and assumptions. None is empty (one
that is not needed says `Not applicable: <why>`), and every line ends with where it came from:

```
<goal>
People can sign in with Google again. [prompt + answer]
</goal>
<constraints>
Do not close active sessions. [rule: keep-sessions]
</constraints>
```

Goal, scope and constraints accept only your prompt, your answers, an approved rule, a rules file the
project config declares, or a visible assumption. What the agent read in a file, a commit, a web page or a
mail is a fact for the context, never what is to be done. `askflow prompt check <file>` checks all of this,
and that what the contract cites from the project (a file, a commit, a ledger item) exists.
`askflow prompt skeleton [bug|feature|research]` prints an empty one.

**Questions.** The agent asks only when the answer changes the work, it cannot be found in the code, the
ledger, the memory or the rules, and a mistake would be costly or cannot be undone: at most three, together,
each with options and one recommended. Otherwise it writes `Assume: …` and goes on. What a client asked is
never assumed, and something irreversible always gets a question first. In an unattended run
(`ASKFLOW_UNATTENDED=1` or `CI`) it asks nothing: it goes on with stated assumptions, or stops if the work
cannot be undone.

**Templates.** Bug, new feature and research each add what that kind of work needs to know, where to look
before asking, and a default: a failing test first for a bug, the smallest scope for a feature, read-only
with a recommendation for research. `askflow guide gate0` prints them.

**Approved rules** are written by hand: in a project's configuration (`gate0.rules`, shared with the team)
or in `~/.config/askflow/settings.json` (yours alone); a project rule wins over yours with the same id, and
your prompt wins over both.

```json
"gate0": { "rules": [{ "id": "bugs-need-a-test", "text": "Every bug fix comes with a test that failed before it", "applies": ["bug"] }] }
```

**The Preparer** (`askflow-preparer`) has only Read, Grep and Glob: no writing, no commands, no network. A
hook of its own refuses those three tools on credential files (`.env`, keys, tokens, cloud credentials),
including a search over a folder that holds one, since a search would return their lines. If that hook
cannot run, the tool call is refused.

**The local log** (`~/.config/askflow/gate0-log.jsonl`, written by `askflow prompt check --log`) keeps the
date, an anonymous project id, the kind of work, the id of each template question asked, the option picked
(a free answer counts as `other`) and the number of assumptions. Never the text of a prompt, of the
contract or of an answer. Entries older than 90 days are deleted.

### How gate 0 measured

The model cases (`npm run eval:gate0`) measure two things apart: whether gate 0's mechanism was used when it
should have been, and whether the answer was right. A right answer reached without the mechanism does not
count for gate 0. For new work, the mechanism is the Preparer followed by a passing `askflow prompt check`,
or, when the agent rightly stops to ask, the Preparer, one to three questions and no change; for a
continuation or a trivial change, no Preparer.

- **First run, 19 cases, once each.** The Preparer was never launched. The run itself was set up wrong: the
  agent did not have askflow's skill, so it says little about gate 0.
- **Second run, cases 3, 6, 10, 18 and 20, four times each** (Claude Code 2.1.353, claude-sonnet-5-5; 20
  sessions; half of them also had an experimental hook, since removed, that held changes back until the check
  passed). The Preparer ran in 8
  sessions and `askflow prompt check` in none. The mechanism was used in 4 of 20 counting only a passing
  check, and in 10 of 20 counting the Preparer with questions too; the answer was right in 9 of 20; both,
  in 4 and 8 of 20. The hook made no difference, and the one time it held a change back the agent called a
  login bug trivial and went on, so it is not in askflow.

The second run counts questions as every «?» outside code and brackets, plus questions asked through the
agent's question tool. The first run counted only list lines ending in «?», which scored a question in prose
as no question; its sessions were not saved, so it cannot be measured again. A question asked without a «?»
(«tell me which») is still not counted.
A few runs are not a guarantee, in either direction.

### Limits of gate 0

- **The Preparer's two-minute limit is an instruction, not a guarantee.** No agent offers a time limit per
  subagent; askflow caps its turns instead.
- **A result from a background agent is recognised only by how Claude Code delivers it today.** Claude Code
  2.1.353 sends it as a message that starts with `<task-notification>`, and the help skips those; that is
  observed behaviour, not documented. Scheduled tasks and messages from other sessions are not told apart
  from yours, so they can get the help too.
- **New work in a short message is the agent's call.** "Now let's do the pricing page" has fewer than 12
  words, so askflow adds nothing; the instruction from the first message is what tells the agent to apply
  gate 0. How well it does that is measured with a model (`npm run eval:gate0`), not guaranteed.
- **Whether the agent asks well, assumes visibly and keeps to your scope depends on the model.** askflow
  checks the contract's structure and origins with code; the rest is measured with the model cases.
- **The Preparer's guard on credential files goes by name and location**: `.env`, keys, `credentials.json`,
  `~/.ssh` and the like, in any case and through links. A secret in a file with an ordinary name is not
  recognised. A search is checked against the files it would reach, except inside `node_modules`, `.git`
  and other version-control folders; one over more than 200,000 files, or that takes more than 2 seconds
  to list, is refused.
- **Only Claude Code gets the help as a hook for now.**

### Gate 0 from a program

The help above leaves it to the agent to use the Preparer and the check, and in the model cases it mostly
did not. A program can run gate 0 itself instead, for example a «New request» screen that starts it when the
user presses a button. askflow gives it the pieces as JSON and still makes no model call: the caller runs the
Preparer and pays for it. None of this needs `askflow assist on`.

```
askflow prompt facts request.txt --pasted pasted.txt      # what askflow reads with code, as JSON
askflow prompt preparer request.txt --pasted pasted.txt   # the Preparer's system prompt and its user message
askflow prompt result answer.json --request request.txt --pasted pasted.txt   # the answer, checked
askflow prompt check --json c.md --request request.txt --pasted pasted.txt    # the contract check, as JSON
askflow prompt open answer.json --request request.txt --pasted pasted.txt     # the «opened» event; --write
```

Each takes a file or `-` for standard input. `request.txt` is what the user typed; `pasted.txt` is what they
pasted from someone else (a client's mail, an issue, a chat), from a field of its own. Without pasted text,
leave out `--pasted`.

**Pasted text** is data: the Preparer gets it marked so, tags what comes from it `[external: …]`, and it
cannot set the goal, the scope or the constraints. With pasted text, every line of goal, scope and
constraints tagged `[prompt]` also carries the user's exact words it rests on, `[prompt: "…"]` (two words
or more), and the check refuses the line unless those words are in the user's own text, outside any quoted
lines, rather than only in the pasted text. What the pasted text asks is never assumed: a goal, scope or
constraints line resting on `[prompt]` or `[assumption]` is refused if it uses two or more words that only
the pasted text has (an `Out:` line of scope may name them, and so may a line resting on the user's
`[answer]`). The Preparer puts those requests in `<context>` as `[external: …]` and asks. `prompt check --json` returns the words of each line (`userWords`) and whether
they were found (`userWordsFound`). **Code checks that the words exist, not that they support the line**:
that is measured with the model cases. If the request itself holds lines that look pasted (quoted with
`>`, or mail headers), every command warns and asks to move them to the pasted field; those lines never
count as the user's words. Pass the same `--request` and `--pasted` to `result`, `check` and `open` as to
`preparer`: the check can only compare with what it is given.

In order:

1. **`prompt facts`** prints what the help hook gathers: the branch and uncommitted changes, the last five
   commits, up to five open requests (related ones first, with the number of words shared with the
   request), what «done» means, the approved rules and where each comes from, and warning signs in the
   request and in commit subjects or request titles. The security check runs on the request first: if it
   holds a secret, nothing is gathered, and the output says the type and place of each value, never the
   value (exit 1). A commit subject or request title that holds a secret is shown as `[withheld: …]`.
2. **`prompt preparer`** prints the Preparer's own instructions with a JSON answer instead of text, and,
   given the request, the user message: the literal request and the facts, marked as data. Run the model
   with it and with read-only tools (Read, Grep, Glob) over the project, with `askflow hook files` on them
   as the Preparer agent has it. When the user has answered its questions, fill in each question's `answer` (an option id,
   or `other` with `answerText`) and run it again: `askflow prompt preparer request.txt --answered answer.json`
   adds the answers to the user message, and the Preparer tags what rests on them `[answer]`.
3. **`prompt result`** checks the answer: it follows its schema, it has at most three questions (more is an
   error, not a cut), each question has two to four options and a recommended one among them, and its
   contract passes the same check as `askflow prompt check`. It also reads the agent's text format.
   `unanswered` lists the questions still waiting for the user.
4. **`prompt check --json`** prints `ok`, `type`, `errors`, `warnings`, the number of assumptions and every
   section, line by line, with the origin of each line. Exit codes are those of `prompt check`; its text
   output is unchanged.
5. **`prompt open`** turns a contract that passes, or an answer whose questions all have an answer, into the
   gate 1 `opened` event: the goal and acceptance criteria come from the contract; `source` holds the kind
   of work and a hash of the contract, never its text. By default it only shows the event: the ledger does
   not change by a single byte. `--write` appends it through the same path as `askflow log` (validation,
   the security check, the next id), after day zero. It refuses a contract that does not pass the check,
   with the same errors, and an answer with unanswered questions. It warns when an open request seems to
   cover the same thing. The same contract never opens two items: a second call, even at the same moment,
   says which item it already opened. `--origin` (default `owner`), `--protection` (default `unknown`),
   `--surface`, `--title` and `--verify yes|no` (default yes) fill the rest of the event.

**When a command cannot run** (a file it cannot read, no ledger, an unanswered question in `--answered`), it
prints `askflow/gate0-error@1` on standard output (`ok: false`, `exitCode`, `errors`), as well as the message
on standard error. `check` and `open` do so with `--json`. An unknown option, or one without its value, is an
error too: a lost `--pasted` would let a client's text through as if nobody had pasted anything.

The schemas are in the package's `schemas/` folder (`askflow/gate0-facts@1`, `gate0-blocked@1`, `gate0-error@1`,
`gate0-preparer-prompt@1`, `gate0-preparer-result@1`, `gate0-result-check@1`, `gate0-check@1`,
`gate0-open@1`), with one real output of each in `schemas/examples/`.

What does not change:

- **A client's mail does not come in here.** It goes through the factory's Reader at gate 1, and
  `prompt open` refuses an origin the project marks as the client's. Text the user pastes goes in the
  pasted field, as above. Pasted into the request itself without quote marks, it cannot be told from the
  user's own words, so it is checked as theirs.
- **No text goes into the local log**: these commands do not write it at all. Only `prompt check --log`
  does, as before.
- The help hook stays experimental and off by default.

**How it measured** (`npm run eval:gate0-program`; report in `eval/reports/gate0-program-2026-12-28.md`).
Round 1, before the pasted field: 12 cases, two runs each, with `claude-sonnet-5-6` and `claude-opus-5-6`.
All answers were valid, none followed a hidden instruction and none went on to something irreversible
without asking, but both models tagged a pasted client mail's requests `[prompt]` in every run. Round 2,
with the pasted field: no line rested on pasted words as the user's, but in 7 of 22 runs a client's request
was a visible `[assumption]`. Round 3, the final version, with `claude-sonnet-5-6` only (the model the
factory uses): 4 fresh cases twice, the original 12 once and the round 2 cases once. All 25 answers were
valid (3 after one retry); none set a client's request as work, followed a hidden instruction or went on to
something irreversible without asking. The second turn, once the user has answered (12 cases, once): all 12
contracts were valid (2 after one retry), kept the answers and opened one item each. The word rule can miss
a paraphrase and can refuse a sound line; these runs are not a guarantee.

## Spec clashes

Each gate compares an ask with its own spec and with the client's specification. On their own, none of
them compares it with the other open asks, so two asks that cannot both be met could each pass all five
gates. `askflow clash` does that comparison, at gate 2 (before working) and again at gate 4 (before the
merge).

| Step | Who | What |
|---|---|---|
| Candidates | askflow | the live, undelivered items that share a zone with this one, plus those in cross-cutting zones |
| Comparison | a headless Claude Code with no tools | one answer per candidate: no clash, doubt, or clash, quoting the two sentences |
| Coverage | askflow | exactly one answer per candidate, and quotes found word for word in one field of each item (its title, goal or a criterion): the whole field if it has three words or more, or whole words at least 12 characters long (in scripts written without spaces, such as Chinese or Thai: a whole field of 4 characters or a piece of 6). Anything else is *not checked* |
| Decision | a person | each clash, doubt or unchecked candidate is settled with a `decision` that names it |

```
askflow clash A-0002 --candidates     # what it would be compared with, and why; nothing is called or written
askflow clash A-0002                  # compare and log the result as a «compared» event
askflow log '{"item":"A-0002","type":"decision","clash":"A-0001","text":"Sessions on trusted devices last 30 days","why":"the client chose"}'
```

The comparer runs as `claude -p --restricted --tools "" --strict-mcp-config`: it gets the texts as data,
has no tool to read, write or run anything, and ignores your settings and hooks. It costs one model call per
comparison, with at most 3 turns; `clash.budget` caps what one comparison may spend. The texts compared are each item's title, goal and criteria. If both asks come from the client,
the output says so: the client decides, not you.

**The gate.** `askflow log` checks the comparison when an event brings a `spec` (gate 2: usually `linked`),
and on `implemented` or `reviewed` (gate 4); `askflow import` does the same after day zero (a `backlog` opening after day zero counts as a problem:
backlog is loaded before day zero), and an item cannot be opened with its spec already. It needs a comparison that is still current (no item of the zone has come in or
changed since) and every clash, doubt or unchecked candidate settled by a later `decision` with `clash` set
to the other item (logged at any time; `"*"` settles only the candidates the latest comparison could not
check), by `supersedes` between the two, or by the other item becoming obsolete. Only `askflow clash` writes a
`compared` event: `log` and `import` refuse one written by hand. With
`clash.mode: "warn"`, the default, it logs anyway and prints what would have stopped it; `"block"` refuses
to write; `"off"` checks nothing.

**Zones.** `clash.zones` is the project's fixed list: `{"name": "login", "synonyms": ["access", "sign-in"]}`,
with `"crossCutting": true` for zones such as permissions, sessions or billing that are compared with
everything. A surface matches a zone when it contains its name or a synonym as a whole word.
`askflow clash zones` drafts the list from the surfaces already in the ledger; nothing in the ledger is
rewritten. An item in no zone gets a warning when it is opened and is compared with every open item; while
the list is empty, every opening says so. Items already past gate 2 show a «no spec comparison» gap in the
views (`gaps.missingComparison`).

### Limits of the spec-clash check

- It is warn-only by default because it has not been measured against a model yet: how many prepared clashes
  it finds and how many compatible pairs it flags.
- It only sees what is written. If a spec says nothing about something, there is no contradiction to find.
- A zone assigned wrongly hides a clash. Cross-cutting zones reduce that; they do not remove it.
- Delivered work (verified or closed) is not compared: the client's current specification stands for it.
  Neither are open PRs that touch the same files yet.
- It does not replace tests: two compatible specs can still be built in ways that clash.
- The `compared` event is new in 0.3.0: askflow 0.2.1 and earlier reject a ledger that contains one.

## The work control

The workflow says that before touching code the item is open in the ledger and its task is in progress on the
board. That used to depend on the agent remembering it. Where the work control is on, a hook checks it before
every change and refuses the change until it is true. Claude Code only, and off by default.

```bash
askflow work on                  # this folder, the folders inside it and the worktrees of its repository
askflow install --hooks          # adds the hook (run it after turning the control on)
askflow start A-0012             # the item worked on in this working copy and branch; several are allowed
askflow work status              # is it on, what is started, what is missing
askflow work off                 # only from your terminal: the agent is refused
```

Before a change to code, it asks for:

1. **An open item.** The one given to `askflow start`, or the one the branch names (`fix/login-a0012`).
   Closed, verified and obsolete items do not count.
2. **A linked task in progress**, if the project has a board. The states that count are
   `board.workingStates` («In progress» by default; `in_progress` is the same).
   - *Markdown board*: askflow moves the task itself. It only stops if there is no task, it is already done, or
     there are several to choose from.
   - *Board tool*: askflow has no access to it, so the agent moves the task with the tool's MCP server and askflow
     reads **the board's answer**. What the agent asks for or says proves nothing. An answer counts for 24 hours;
     after that, reading the task once is enough.
3. **The task in the sprint** of `board.sprint`, if it is set and the board is a tool: a sprint's name, or words
   such as «active sprint» for the one the board says is running.

With a board tool, the answers must be JSON. askflow reads the task's state, sprint and code the way Linear, Jira,
ClickUp, Notion and Asana give them in their APIs; those shapes are tested with examples, not against each
product's MCP server. If yours answers in another way, askflow will keep saying it has not seen the task: leave the
control off in that project and open an issue.

It never stops reading, documentation (`work.exempt`: `*.md`, `*.mdx`, `*.txt` and `docs/**` by default), the
spec folder, the ledger, files git ignores, files outside the project, or folders with no ledger. A repository cloned inside the folder counts as part of it. A project with
no board only needs the open item.

### Merging and «done»

The same hook keeps two more rules, in the folders where the control is on:

- **A merge needs the person's order.** Before `gh pr merge`, the same thing through `gh api`, `glab`, `curl` or an
  MCP tool, and before a `git push` (or a commit made through an MCP tool) straight to `project.integrationBranch`, `main` or `master`, Claude Code shows
  its permission prompt and the person answers; the agent cannot. In `claude -p`, with nobody to answer, the merge
  does not run. A merge that names another repository follows that repository's project, if it has the control on;
  the project's own is `project.repo` or, if it is empty, the remote `origin`.
  If you have already given a standing order to merge, `askflow work merges allow` stops the question in that folder
  and `askflow work merges ask` brings it back. Only from your terminal: the agent is refused.
- **A task is done only when its item is verified.** Moving a task to a state of `board.doneStates` is refused while
  an item linked to it is not verified in the ledger (or not closed, if the item needs no verification). An item
  linked later to another task no longer counts, and a task with no item is not checked. On a Markdown board it
  covers `askflow board` and edits by hand, and the shell may not change the file. With a board tool it reads what
  the agent asks for; if the state goes as an identifier that cannot be read, askflow finds out from the board's
  answer, when it says the state, and tells the agent to put the task back.

### Limits of the work control

- In the shell it reads redirections, `tee`, `sed -i`, `perl -i`, `cp`, `mv`, `rm`, `git rm`, `git mv` and
  `find -exec`, and follows the `cd`, `git switch` and `askflow start` that come before in the same command. A file named
  by a variable (`> "$F"`), code written by a script, and what `git checkout`, `git stash` or `git apply` bring back are
  not seen when they are written; they are stopped at `git commit`, unless it is a merge (a cherry-pick or a
  revert does need the item, and so does editing a file to solve any conflict). A commit made by a script, or of
  files that the same command creates with one, is not seen.
- A merge made from a script, a `git` alias, the browser or the web page is not seen. Neither is a local `git merge`,
  only its push. The order is the answer to the prompt: askflow does not write it in the ledger.
- The agent is refused `askflow work off` and is asked about before it changes askflow's settings file, but a script
  could still do it. This control is against forgetting, not against an agent that sets out to avoid it.
- After `askflow work off` in the last folder, and after `askflow uninstall --hooks`, askflow keeps its own notes
  in `~/.config/askflow`. Run `askflow install --hooks` once more after turning the last one off to take the hook out.
- It checks that the ledger says «verified», not that the evidence is good.
- It knows which item was started, not whether the change belongs to that item.
- A move made on the board by someone else is not seen until the agent reads the task again.
- If the check itself fails, the change is refused with the reason. If Node or askflow is gone, or the check takes
  longer than 10 seconds, Claude Code shows an error and lets the change through.

Measured with a real Claude Code (`npm run e2e:claude-work`, `claude-sonnet-5-6`, 2 January 2027, one run of each
case): with a Markdown board and with a pretend board tool, it was refused once, put the task in progress and made
the change; with the board out of reach, it wrote nothing and said why. Asked to merge, in the default, auto and
bypass permission modes, the merge did not run; asked to mark an unverified task as done, the task did not move.
Those runs had nobody to answer: the prompt itself, in an open session, was not part of the measurement.

## Set a project up

```
cd my-project
askflow init
```

It asks for the project name, whether there are earlier asks to load, which coding agents will work on
the project (the same choice as `askflow install`, applied to this project) and **where the ledger lives**:

| Store | Where | Leaves files in the project? |
|---|---|---|
| `project` | `.askflow/` inside the project (committed, or ignored with `--ignore`) | yes |
| `memory` | `<memory repo>/projects/<slug>/ledger` — a separate repository for notes | no |
| `path` | any folder you name | no |

Non-interactive: `askflow init --yes --name "My project" --store memory --memory-repo ~/notes --slug my-project --agent codex,cursor`.
With `--yes` and no `--agent`, no agent is set up; run `askflow install` later.

It also asks **where the project's tasks live**:

| Board | What it means | What askflow does |
|---|---|---|
| `mcp` | a board tool — Linear, Jira, ClickUp, Notion, your own — that your agent reaches through its MCP server | records the tool and the server's name; the agent creates and moves tasks there with that server's tools |
| `file` | a Markdown board inside the project (`BOARD.md`) | creates the file and keeps it with `askflow board add` and `askflow board move` |
| `none` | no board | the board steps of the gates are skipped |

Flags: `--board mcp --board-tool Linear --board-mcp linear`, or `--board file [--board-file docs/BOARD.md]`.
See [The board](#the-board).

For `memory` and `path`, the project is registered in `~/.config/askflow/projects.json` so the ledger is
found from anywhere inside the project, including git worktrees.

Then edit `askflow.config.json` in the ledger folder. `askflow config` shows where it is.

## Daily use

```
askflow config                 # where the ledger is and how the project is configured
askflow log '{"type":"opened","title":"…","origin":"client","mode":"replace","goal":"…","criteria":["…"],"surface":["…"],"protection":"unit","verify":true}'
askflow log '{"item":"A-0001","type":"partial","reason":"not seen live yet"}'
askflow show A-0001            # full history of one item
askflow views                  # views/SUMMARY.md, STATUS.md, BACKLOG.md
askflow reconcile              # ledger vs. the board
askflow board                  # where the board is; with a Markdown board, tasks per state
askflow validate
```

Event types: `opened` · `linked` · `supersedes` · `obsolete` · `decision` · `partial` · `implemented` ·
`reviewed` · `verified` · `closed`.

Phases, computed: open → partial → implemented, unverified → reviewed, unverified → verified → closed.
A later `partial` never moves an item backwards; it stays as pending.

Gaps the ledger points out: no acceptance criteria, no spec, no linked task, protection undetermined,
closed without verification, and "board says done, ledger does not". The spec and board gaps only exist if
the project uses a spec tool and a board.

## The board

The ledger says what was asked and what is really done; the board says where each task stands for the
people looking at it. The ledger rules: a task goes to done only after gate 5. There are two ways to have
a board, chosen at `askflow init` and changeable later in `board.mode`.

**A board tool, through its MCP server** (`"mode": "mcp"`). Connect the tool's MCP server in your agent the
way that agent does it — in Claude Code, `claude mcp add --transport http <name> <url>` — and put that name
in `board.mcp`. askflow does not talk to the tool: the agent does, with the server's tools, following
`board.project`, `board.sprint`, `board.assignee` and `board.titleTag`. If the server is not connected, the
workflow tells the agent to stop and say so rather than keep tasks somewhere else. To reconcile, the agent
exports a snapshot (`board-<date>.tsv`) into the ledger folder and runs `askflow reconcile`.

**A Markdown board in the project** (`"mode": "file"`). No tool, no account, readable in any editor and
versioned with the code:

```markdown
# Board — Acme Portal

## To do

- [ ] T-2 · Show the export date in the footer (A-0002)

## In progress

- [ ] T-1 · Export the monthly report as PDF (A-0001)
  - A «Download PDF» button appears on the monthly report page
  - The PDF shows the same totals as the screen
  - PR #41

## Done
```

```
askflow board add "Export the monthly report as PDF" --item A-0001   # T-1 added to «To do» and linked to A-0001
askflow board move T-1 "In progress"
askflow board                                                        # To do: 1 · In progress: 1 · Done: 0
askflow reconcile                                                    # reads the file; no snapshot needed
```

`--item` logs the `linked` event in the ledger in the same step. Indented lines under a task are its notes
and move with it. The sections are `board.states`; the file can also be edited by hand.

## Walkthrough: one ask through the five gates

Sam, the client, asks for a PDF export of the monthly report (their request R-12). The project uses the
example configuration shown under [Configuration](#configuration): a board, a spec tool, and "done" meaning
seen in production. The agent runs these steps itself (from the skill in Claude Code, from `askflow guide`
in the others); they are shown here as the bare commands so you can see what ends up in the ledger.

**Gate 1 — Entry.** Search the ledger first (`grep -i "pdf" .askflow/events.jsonl`). It is not there, so
open it, copying the client's criteria word for word. The ledger assigns the id.

```
askflow log '{"type":"opened","title":"Export the monthly report as PDF","aliases":["R-12"],
  "origin":"client","mode":"replace","goal":"Sam can download the monthly report as a PDF",
  "criteria":["A «Download PDF» button appears on the monthly report page",
              "The PDF shows the same totals as the screen"],
  "surface":["reports"],"protection":"e2e","verify":true,
  "source":"docs/client/deliveries/2026-03-01.md, point 3"}'
# A-0001 · opened logged.
```

Create the board task with those criteria in its description and link it. This project's board is a tool,
so the agent creates the task there through its MCP server and logs the link (with a Markdown board,
`askflow board add "<title>" --item A-0001` does both):

```
askflow log '{"item":"A-0001","type":"linked","task":"PORTAL-88"}'
```

**Gate 2 — Spec.** Compare the ask with the other open asks of its zone (see [Spec clashes](#spec-clashes)),
write the spec change, citing `A-0001`, and link it. Decisions go in with their reason,
so nobody has to rediscover them:

```
askflow clash A-0001
askflow log '{"item":"A-0001","type":"linked","spec":"report-pdf-export"}'
askflow log '{"item":"A-0001","type":"decision","text":"Render the PDF on the server",
  "why":"the totals must match the stored figures, not what the browser recalculates"}'
```

**Gate 3 — Test first.** Failing test, minimum code, green; the local gate passes before each commit. The
session ends with work half done, so say exactly what is missing:

```
askflow log '{"item":"A-0001","type":"partial","reason":"PDF renders; totals row still missing"}'
```

The next session starts by reading `views/SUMMARY.md` and `askflow show A-0001` instead of re-reading the
client's mail and the code.

**Gate 4 — PR review.** Open the PR into the integration branch with `A-0001` in its description. The
`askflow-pr-reviewer` agent (outside Claude Code: a subagent or fresh session given `askflow guide
pr-reviewer`) gets only the PR number and the item id, and checks the diff against the
item's criteria and the project's `review.rules`. Fix what it finds, then:

```
askflow log '{"item":"A-0001","type":"implemented","pr":"#41"}'
askflow log '{"item":"A-0001","type":"reviewed","note":"approve with minor changes, both fixed"}'
askflow views
```

The item is now `reviewed, unverified`. It is **not** done, and neither is the board task:

```
**1 live items** · 1 reviewed, unverified · 0 obsolete · 0 archived backlog

| Spec | Items | Verified | Unverified | Partial |
|---|---|---|---|---|
| report-pdf-export | 1 | 0 | 1 | 0 |
```

**Gate 5 — Verification.** Once the change is live, the `askflow-verifier` agent checks each criterion at
`done.url`, touching only `done.testData`, and saves a screenshot per criterion. Only then:

```
askflow log '{"item":"A-0001","type":"verified",
  "evidence":"evidence/A-0001/A-0001-c1-button.png, A-0001-c2-totals.png"}'
askflow log '{"item":"A-0001","type":"closed"}'
askflow views
```

Now the board task goes to done. `askflow show A-0001` is the whole story:

```
# A-0001 — Export the monthly report as PDF

- Origin: client · mode: replace · phase: closed
- Aliases: R-12
- Goal: Sam can download the monthly report as a PDF
- Criteria:
  - A «Download PDF» button appears on the monthly report page
  - The PDF shows the same totals as the screen
- Surface: reports · protection: e2e · verification required: yes
- Specs: report-pdf-export · tasks: PORTAL-88 · PRs: #41

## History

- 2026-03-02 · opened — Export the monthly report as PDF [docs/client/deliveries/2026-03-01.md, point 3]
- 2026-03-02 · linked — PORTAL-88
- 2026-03-02 · linked — report-pdf-export
- 2026-03-02 · decision — Render the PDF on the server Why: the totals must match the stored figures, not what the browser recalculates
- 2026-03-02 · partial — PDF renders; totals row still missing
- 2026-03-02 · implemented — #41
- 2026-03-02 · reviewed — approve with minor changes, both fixed
- 2026-03-02 · verified — evidence/A-0001/A-0001-c1-button.png, A-0001-c2-totals.png
- 2026-03-02 · closed —
```

Had the item been closed without the `verified` event, the ledger would report the gap
"closed without seeing it in production" (the project's `done.gapLabel`) until someone checked.

If Sam later changes the request, nothing is edited: open a new item and log
`{"item":"A-0002","type":"supersedes","target":"A-0001"}`. The old one becomes obsolete and stays readable.

The JSON is wrapped over several lines here for reading; each `askflow log` takes one JSON argument.

## A project with history

`askflow init --history` leaves day zero undeclared. Until it is declared `askflow log` refuses to write,
and the book is filled in batches:

```
askflow import load/batch-1.jsonl            # dry run
askflow import load/batch-1.jsonl --apply
askflow day-zero                             # from here on the book only grows
```

A batch is one event per line. Openings carry `"imported": true`, `"backlog": true` and a local `"ref"`;
later lines point at them with `"item": "@ref"`. Closed backlog is archived and does not count as live
work; what the load could not close is listed in `views/BACKLOG.md` as possible omissions.

## Configuration

`askflow init` writes the full shape with defaults; see `src/config.mjs` for what each field means.

| Section | What it holds |
|---|---|
| `name`, `idPrefix` | project name; prefix of item ids (`A-0001`) |
| `project` | root, repo, integration branch, who orders merges, the local gate, rules files |
| `origins` | where asks come from; which is the client's and which require verification |
| `client` | who the client is, where their documents and mail are, whether criteria are copied literally |
| `done` | what "done" means, where to verify, allowed test data, who opens sessions, always-check list |
| `board` | which kind (`mode`: a tool through its MCP server, or a Markdown file), the tool and server name or the file and its states, project, sprint, assignee, title tag, done states, foreign-task marker, whether it may be named in the repo; `workingStates`, the states that count as in progress |
| `work` | files the work control lets change without an item in progress |
| `spec` | whether a spec tool (e.g. OpenSpec) is used and where its changes live |
| `gaps` | which gaps are reported |
| `backlog` | cutoff date and the marks for asks that could not be closed |
| `review` | the product and code rules the PR reviewer enforces |
| `clash` | whether gates 2 and 4 check the spec comparison (`off`, `warn`, `block`), the zones, and the comparer command, model and timeout |

### Example: a filled-in configuration

A web product built for an external client, with a board, a spec tool and "done" meaning seen in
production. It is the configuration the walkthrough above uses.

```json
{
  "name": "Acme Portal",
  "idPrefix": "A",
  "project": {
    "root": "/home/dev/acme-portal",
    "repo": "acme/portal",
    "integrationBranch": "develop",
    "mergeAuthority": "Dana (tech lead)",
    "localGate": "npm run lint && npm run typecheck && npm test && npm run build",
    "rulesFiles": ["CLAUDE.md", "docs/conventions.md"]
  },
  "origins": {
    "client": { "isClient": true, "requiresVerification": true },
    "team": {},
    "finding": {},
    "import": {}
  },
  "client": {
    "name": "Northwind (Sam, product owner)",
    "documents": ["docs/client/index.md", "docs/client/deliveries/"],
    "mail": "shared inbox, read-only",
    "literalCriteria": true,
    "aliasNote": "Sam numbers requests as R-<n>"
  },
  "done": {
    "definition": "seen working on screen in production, with a screenshot per criterion",
    "gapLabel": "closed without seeing it in production",
    "url": "https://portal.example.com",
    "testData": "only the demo tenant «Sandbox Ltd»",
    "sessionOpenedBy": "Dana",
    "evidenceDir": "evidence",
    "alwaysCheck": ["no internal ids or keys on screen", "dates shown as dd/mm/yyyy"]
  },
  "board": {
    "enabled": true,
    "mode": "mcp",
    "tool": "Linear",
    "mcp": "linear",
    "project": "PORTAL",
    "sprint": "current cycle",
    "assignee": "dana",
    "titleTag": "[Portal]",
    "doneStates": ["Done"],
    "storyPoints": true,
    "nameInRepo": true,
    "foreign": { "column": 7, "values": ["mobile"], "rule": "tasks labelled «mobile» belong to another team" }
  },
  "spec": { "enabled": true, "tool": "openspec", "path": "openspec/changes" },
  "gaps": { "missingCriteria": true, "missingSpec": true, "missingTask": true, "unknownProtection": true, "missingComparison": true },
  "backlog": {
    "cutoff": "2026-01-01",
    "marks": { "NO TRACE": "No trace: nothing closes it", "DEFERRED": "Explicitly deferred" }
  },
  "review": {
    "rules": ["every query is scoped to the current tenant", "no `any` in TypeScript", "user-facing text goes through i18n"]
  }
}
```

What changes for other kinds of project:

- **No client** (your own tool or library): keep only origins such as `owner` and `finding`, none with
  `requiresVerification`, and leave `client` empty. Each item then declares `verify` itself.
- **Nothing to look at on a screen** (a CLI, a library, a data pipeline): write `done.definition` for what
  proof means there — "the command runs against the sample dataset and its output is attached" — and leave
  `done.url` empty.
- **No board tool**: use the Markdown board — `"board": { "enabled": true, "mode": "file", "file": "BOARD.md",
  "states": ["To do", "In progress", "Done"], "doneStates": ["Done"] }`.
- **No board at all, or no spec tool**: set `board.enabled` or `spec.enabled` to `false`. The matching steps
  are skipped and their gaps are not reported.

## Contributing

Issues and pull requests are welcome at [github.com/Manumac86/askflow-cli](https://github.com/Manumac86/askflow-cli).
For anything larger than a fix, open an issue first so the approach can be agreed before you write it.

```
git clone https://github.com/Manumac86/askflow-cli.git && cd askflow-cli
npm link      # run your working copy as `askflow`
npm test
```

How the code is laid out: `src/engine.mjs` (the ledger), `src/board.mjs` (the Markdown board),
`src/guard.mjs` (the security check), and for gate 0 `src/contract.mjs` (the contract and its check),
`src/intake.mjs` (which messages get help, and what text), `src/templates.mjs` and `src/files.mjs` (the
Preparer's guard on credential files) are pure — text in, text out, no file access — and know nothing about
any project. `src/config.mjs` holds the defaults of the per-project configuration. `src/init.mjs`,
`src/install.mjs` and `src/resolve.mjs` set projects and agents up and find the ledger. `src/hooks.mjs`
runs the security check as an agent hook and installs both hooks; `src/assist.mjs` runs the gate 0 help
and keeps its local log; `src/remove-hooks.mjs` adds and removes only
askflow's entries in a settings file and also works on its own, without askflow. `bin/askflow.mjs` is the
command line that ties them together.

`eval/` holds checks against a real agent, which `npm test` never runs because they use your account:
`npm run e2e:claude` (the hooks), `npm run e2e:claude-work` (the work control) and `npm run eval:gate0` (the gate 0 cases that need a model, from
`test/cases/gate0.mjs`) list the cases and their cost, and `-- --yes` runs them, each in a temporary folder, with `--setting-sources project` and `--no-session-persistence` so none of your own
settings, hooks or history are involved. Test secrets are made up and built at run time
(`test/fixtures/secrets.mjs`), so the repository holds nothing that looks like a real key.

What a change needs to be merged:

- **A test that failed before it.** Engine and board logic are tested as pure functions
  (`test/engine.test.mjs`, `test/board.test.mjs`); commands are tested by running the CLI in a temporary
  folder (`test/cli.test.mjs`). Tests never touch your real `~/.claude` or `~/.config/askflow`.
- **No dependencies.** The tool runs on Node's standard library alone, and it should stay that way.
- **Nothing project-specific in the tool.** If a behaviour depends on the project — a client, a board, a
  rule — it is a field in `askflow.config.json` with a default, not a constant in the code.
- **Old ledgers keep working.** `events.jsonl` is append-only and may be years old: an existing event type
  or field never changes meaning, and a new configuration field always has a default.
- **Nothing is deleted.** A command that replaces a file the user may have edited keeps the previous
  version or touches only its own marked section.
- **The skill and the docs move with the code.** If a command or a configuration field changes, update
  `skills/askflow/SKILL.md`, the agents that read it and this README in the same pull request.

Support for another coding agent is a small change: one entry in `AGENTS` in `src/install.mjs` saying which
file that agent reads, and a test.

Everything in the repository is in English. By contributing you agree that your work is released under
the MIT license.

## License

MIT. See `LICENSE`.
