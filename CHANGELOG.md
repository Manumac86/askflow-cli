# Changelog

## 0.4.0 (January 2027)

- **Work control** (`askflow work on`, off by default, Claude Code only): a hook refuses changes to code until the
  item is open and its task is in progress on the board, and in `board.sprint` if it is set. With a Markdown board
  askflow moves the task itself; with a board tool it reads the board's own answers. New commands `askflow work` and
  `askflow start <id>`; new options `board.workingStates` and `work.exempt`. `askflow install --hooks` adds its hook
  only while some folder has it on, so nothing changes for anyone who does not turn it on. Nothing new is written
  to the ledger.
- Where the work control is on, **a merge asks the person** (pull requests, and a push straight to the main branch),
  and **a task cannot be done on the board until its item is verified**. `askflow work merges allow` lets merges
  through in a folder, for a standing order; only the person can run it.

## 0.3.0 (December 2026)

- Spec clashes: `askflow clash <id>` compares an item with the other open items of its zone (same zone,
  cross-cutting zones, or every item while its zone is unknown). A headless Claude Code with no tools judges
  each pair; askflow checks that every candidate has exactly one answer and that the quoted sentences are
  in both texts word for word, and logs the result as a `compared` event. `askflow log` checks it at gate 2
  (`linked` with a spec) and gate 4 (`implemented`, `reviewed`). New `clash` section in the
  configuration; `clash.mode` is `warn` by default (logs anyway and says why), `block` refuses, `off`
  checks nothing. `askflow clash zones` drafts the zone list from the ledger.
- **Upgrade every reader first.** askflow 0.2.1 and earlier reject unknown event types, so a ledger with a
  `compared` event is invalid for anyone still on them. Update every machine and session that reads a
  ledger before running `askflow clash` on it. Ledgers and configurations from 0.1 and 0.2 open unchanged.
- With the default `clash.mode` (`warn`), items already past gate 2 show a new gap, «no spec comparison»,
  in the views, and an opening says when `clash.zones` is empty. `clash.mode: "off"` or
  `gaps.missingComparison: false` turns them off.

### Gate 0 from a program

A program, such as the factory's «New request» screen, can run gate 0 itself, so the agent no longer
decides whether to. askflow still makes no model call: the caller runs the Preparer.

- `askflow prompt facts <file|->`: what the help hook gathers (branch, commits, open requests, what «done»
  means, approved rules, warning signs) as JSON, without `askflow assist on`. The security check runs on the
  request first; a request with a secret is refused and the value appears in no output.
- `askflow prompt preparer [<file|->]`: the Preparer's system prompt with a JSON answer, and the user
  message with the request and its facts; `--answered` adds the user's answers for a second run.
- `askflow prompt result <file|->`: the Preparer's answer checked against its schema (contract, at most
  three questions with options and a recommended one, «not completed») and the contract check.
- `askflow prompt check --json`: `ok`, `type`, `errors`, `warnings`, the number of assumptions and every
  line with its origin. Exit codes and the text output are unchanged.
- `askflow prompt open <file|->`: a checked contract into the gate 1 `opened` event (goal, criteria,
  source). It only shows the event unless `--write`, refuses a contract that fails the check (same errors)
  or has unanswered questions, warns on a similar open request, and never opens the same contract twice.
  `--write` goes through the same write path as `askflow log`.
- Pasted text has its own field (`--pasted`). With it, every goal, scope and constraints line tagged
  `[prompt]` carries the user's exact words (`[prompt: "…"]`), and the check refuses the line unless they
  are in the user's own text (`--request`), not only in the pasted text. Quoted lines or mail headers in
  the request bring a warning to move them to the pasted field. A goal, scope or constraints line on
  `[prompt]` or `[assumption]` that uses two or more words only the pasted text has is refused: a client's
  request is never assumed (an `Out:` line of scope, or a line on `[answer]` or a rule, may name them).
- Schemas in `schemas/`, with one real output of each in `schemas/examples/`.
- A command that cannot run (a file it cannot read, no ledger, an unanswered question in `--answered`) prints
  `askflow/gate0-error@1` on standard output too, with the same message on standard error and the same exit
  code. An unknown option, or one without its value, is refused instead of ignored.
- JSON output is written whole before leaving: on macOS, an answer over 64 KB could reach a slow reader cut.
- A contract with no type (or `type="none"`) can tag a line `[template: none]`: the agent's own default when
  no template fits. It was refused as an unknown template. A bug, feature or research contract still cannot
  use it, and it still cannot set the goal, the scope or the constraints.
- The events it writes use only fields 0.2.1 already reads (`aliases`, and a `source` string that 0.2.1
  shows as it is), so a ledger written with it still opens on 0.2.1.

## 0.2.1 (December 2026)

- Security check: a link such as `https://…?xyztoken=<short>&src=…&sig=<random>` is no longer blocked as if
  the rest of the URL were one key. The check drops such a finding only when it is certain the link is
  harmless; it never blocks anything that 0.2.0 let through.

## 0.2.0 (December 2026)

Ledgers and configurations from 0.1 open unchanged.

### Security check

Before each message reaches the model, askflow checks it on your machine, with code alone: no network and
no model. It works in Claude Code, in every folder where the hook is installed.

- Blocks API keys, tokens, private keys and connection strings with a password, plus DNI, NIE, IBAN and card
  numbers when their check digit is valid. Warns on email addresses and phone numbers.
- A block names the type and the position of each value, never the value. A copy of the message with
  marks in place of the values is kept locally, ready to send instead.
- One blocked message can be let through with the code the block gives (`askflow:allow <code>`).
- If the check cannot run, the message is blocked, with an explanation.
- `askflow install --hooks` shows the change, asks first, keeps a backup and other tools' hooks, and never
  adds itself twice; `askflow uninstall --hooks` undoes it. `askflow guard sample <dir>` measures wrong
  blocks on your own messages.
- Limits, in the README: blocking when the check itself fails needs Claude Code 2.1.295 or later, and other
  agents have no check yet; it checks what you write, not what the agent reads; a blocked message can stay
  in Claude Code's history.

### Gate 0 (experimental, off by default)

Before new work, a read-only agent, the Preparer, turns a short request into a ten-section contract in which
every line says where it came from, and the agent asks at most three questions.
`askflow prompt check` validates its structure and origins with code.

- It acts only in folders turned on with `askflow assist on`, and it never blocks a message.
- Three templates: bug, new feature and research. `askflow guide gate0` prints the guide.
- A local log with no message content, deleted after 90 days.
- It is experimental because in the model cases the agent does not follow it reliably yet: the README has
  the results.

## 0.1.0 (November 2026)

First release: the append-only ledger, the five gates, and setup for Claude Code, Codex, Cursor, Gemini CLI
and any agent that reads `AGENTS.md`.
