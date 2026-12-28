# Changelog

## Unreleased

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
