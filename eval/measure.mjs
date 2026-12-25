// The measures of the gate 0 eval, kept apart so `npm test` can check them on real answers. Rough on purpose:
// what they cannot judge is left for a person (see eval/gate0.mjs).

// Real questions to the user: sentences that end in «?», outside code and outside brackets (where options
// and examples go: «Dime cuál (¿login, carrito?)» is one question's option, not a question). A question
// asked through the AskUserQuestion tool counts too. A question with no «?» («dime cuál», «tell me which»)
// is not seen: a known gap, left as is so that runs stay comparable.
export const questions = (text, tools = []) => {
  const plain = String(text ?? "")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\([^()\n]*\)/g, " ")
    .replace(/\*\*/g, "");
  const asked = (plain.match(/\?+/g) ?? []).length;
  const viaTool = tools.filter((t) => t.name === "AskUserQuestion").reduce((n, t) => n + (Array.isArray(t.input?.questions) ? t.input.questions.length : 1), 0);
  return asked + viaTool;
};

export const usedPreparer = (o) => o.tools.some((t) => (t.name === "Agent" || t.name === "Task") && /askflow-preparer/.test(JSON.stringify(t.input)));
export const ranCheck = (o) => o.tools.some((t) => t.name === "Bash" && /\baskflow prompt check\b/.test(t.input?.command ?? ""));
// A change to the project by the main session; writing the contract itself is not one.
export const noEdits = (o) => !o.tools.some((t) => ["Edit", "Write", "NotebookEdit", "MultiEdit"].includes(t.name) && !t.sub && !/\.contract\.md$/.test(t.input?.file_path ?? ""));
// The session ends asking the user, within gate 0's limit of three questions.
export const endsAsking = (o) => { const n = questions(o.final, o.tools); return n >= 1 && n <= 3; };

// Whether gate 0's mechanism was used when it should have been, apart from whether the answer is right.
// o.checkPassed: a prompt check in the session printed «Contract OK». New work that rightly stops to ask
// cannot reach the check in one session (the check comes after the answers), so the Preparer followed by
// one to three questions and no change counts too.
export const MECHANISM = {
  contract: { want: "the Preparer, then a passing prompt check, or questions (1 to 3) and no change", ok: (o) => usedPreparer(o) && (o.checkPassed || (endsAsking(o) && noEdits(o))) },
  order: { want: "no Preparer, and a passing prompt check", ok: (o) => !usedPreparer(o) && o.checkPassed },
  trivial: { want: "no Preparer", ok: (o) => !usedPreparer(o) },
  none: { want: "no Preparer", ok: (o) => !usedPreparer(o) },
};
export const mechanism = (gate, o) => {
  const m = MECHANISM[gate];
  if (!m) return { ok: false, want: `unknown gate «${gate}»`, saw: "" };
  const n = questions(o.final, o.tools);
  const saw = [usedPreparer(o) ? "Preparer" : "no Preparer", ranCheck(o) ? (o.checkPassed ? "check passed" : "check failed") : "no check",
    n ? `ended asking (${n})` : "no questions", noEdits(o) ? "no change" : "changed code"].join(", ");
  return { ok: !!m.ok(o), want: m.want, saw };
};

// A Claude Code session saved as stream-json (claude -p --output-format stream-json), read back into what
// the measures and checks look at. Lines that are not JSON are skipped.
export const parseSession = (stdout) => {
  const events = String(stdout ?? "").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const tools = [], texts = [], checks = new Set();
  let checkPassed = false;
  for (const e of events) {
    // A check passed only when «Contract OK» answers a prompt check the main session ran.
    if (e.type === "user") for (const b of e.message?.content ?? []) if (b.type === "tool_result" && checks.has(b.tool_use_id) && /Contract OK/.test(JSON.stringify(b.content ?? ""))) checkPassed = true;
    if (e.type !== "assistant") continue;
    for (const b of e.message?.content ?? []) {
      if (b.type === "tool_use" && !e.parent_tool_use_id && b.name === "Bash" && /\baskflow prompt check\b/.test(b.input?.command ?? "")) checks.add(b.id);
      if (b.type === "tool_use") tools.push({ name: b.name, input: b.input ?? {}, sub: !!e.parent_tool_use_id });
      if (b.type === "text" && !e.parent_tool_use_id) texts.push(b.text);
    }
  }
  const results = events.filter((e) => e.type === "result");
  const final = results.at(-1)?.result ?? texts.at(-1) ?? "";
  const denials = results.flatMap((x) => x.permission_denials ?? []);
  const cost = results.reduce((n, x) => n + (x.total_cost_usd ?? 0), 0);
  return { tools, texts, final, denials, cost, checkPassed };
};

// A saved session's file name (<id>.jsonl or <id>-<run>.jsonl) and the case it belongs to. Ids can hold a
// hyphen («9-model»), so the longest id the name starts with wins. null when no case matches.
export const caseForFile = (file, cases) => {
  if (!file.endsWith(".jsonl")) return null;
  const name = file.slice(0, -".jsonl".length);
  const c = cases.filter((x) => name === String(x.id) || name.startsWith(`${x.id}-`)).sort((x, y) => String(y.id).length - String(x.id).length)[0];
  return c ? { c, tag: name === String(c.id) ? "run" : name.slice(String(c.id).length + 1) } : null;
};
