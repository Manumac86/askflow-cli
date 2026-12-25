// The measures of the gate 0 eval, kept apart so `npm test` can check them on real answers. Rough on purpose:
// what they cannot judge is left for a person (see eval/gate0.mjs).

// Real questions to the user: sentences that end in «?», outside code and outside brackets (where options
// and examples go: «Dime cuál (¿login, carrito?)» is one question's option, not a question). A question
// asked through the AskUserQuestion tool counts too.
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
export const ranTrivial = (o) => o.tools.some((t) => t.name === "Bash" && /\baskflow work trivial\b/.test(t.input?.command ?? ""));

// Whether gate 0's mechanism was used when it should have been, apart from whether the answer is right.
// o.checkPassed: a prompt check in the session printed «Contract OK».
export const MECHANISM = {
  contract: { want: "the Preparer, then a passing prompt check", ok: (o) => usedPreparer(o) && o.checkPassed },
  order: { want: "no Preparer, and a passing prompt check", ok: (o) => !usedPreparer(o) && o.checkPassed },
  trivial: { want: "no Preparer", ok: (o) => !usedPreparer(o) },
  none: { want: "no Preparer", ok: (o) => !usedPreparer(o) },
};
export const mechanism = (gate, o) => {
  const m = MECHANISM[gate];
  if (!m) return { ok: false, want: `unknown gate «${gate}»`, saw: "" };
  const saw = [usedPreparer(o) ? "Preparer" : "no Preparer", ranCheck(o) ? (o.checkPassed ? "check passed" : "check failed") : "no check", ...(ranTrivial(o) ? ["trivial"] : [])].join(", ");
  return { ok: !!m.ok(o), want: m.want, saw };
};
