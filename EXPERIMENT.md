# Experiment: gate 0's control in code (discarded)

This branch keeps a PreToolUse hook (`askflow hook work`, `src/workgate.mjs`) that, in Claude Code, denied
Edit, Write, MultiEdit, NotebookEdit and any Bash command that is not clearly read-only until
`askflow prompt check` had passed for new work. Reading, searching, the Preparer and askflow commands always
went through. `askflow work trivial "<reason>"` was the way out for a trivial change: it needed a reason of
three words or more and logged it. The hook failed open and acted only where the gate 0 help was on.

It is not part of askflow 0.2.0. It stays here, without a pull request, as a record.

## Why it was discarded

It was measured with five model cases (3, 6, 10, 18 and 20), twice each, with and without the hook: 20 runs
on Claude Code 2.1.353 with claude-sonnet-5-5.

- With and without the hook, the results were the same.
- `askflow prompt check` ran in none of the 20 runs.
- The hook denied a change once, in case 3 («arregla el login»). The agent then ran
  `askflow work trivial "one-line fix: …"` on a login bug and tried again. The way out can be self-certified,
  so the hook does not hold where it matters.
- In every other run the agent never tried to change code: it answered or asked first, so the hook had
  nothing to deny.

A control the agent can sign off on its own is not a control. The next attempt should have code drive gate 0's
steps instead of the agent, and that is a design change, not a fix to this hook.

Two runs per arm are not a guarantee. The measure used here counted the mechanism only when the check passed;
it was later corrected for sessions that rightly end with questions (see the gate 0 eval on the main line).
