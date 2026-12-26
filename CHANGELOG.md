# Changelog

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
