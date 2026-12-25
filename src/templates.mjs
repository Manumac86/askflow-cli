// The three gate 0 templates. Each adds to the common contract what that kind of work needs. The Preparer
// fills them, never the user. Every question has a fixed id, so the local log can count answers without
// keeping any text.

export const TEMPLATES = {
  bug: {
    label: "Bug",
    when: "something that worked, or should work, does not",
    mustKnow: [
      { id: "bug.symptom", ask: "What exactly happens (message, screen, value)?" },
      { id: "bug.expected", ask: "What should happen instead?" },
      { id: "bug.repro", ask: "How can it be reproduced?" },
      { id: "bug.environment", ask: "Where does it happen (environment, browser, device, account)?" },
    ],
    lookFirst: ["error logs", "tests", "recent changes (git log, open PRs)"],
    defaults: {
      process: "Reproduce the failure. Write a test that fails. Explain the cause. Fix it.",
      behaviour: "A careful, concise engineer. Stop before touching users' data.",
      acceptance: "The symptom is gone in the same environment where it failed, and the tests pass.",
      note: "Resolve the symptom the user reported, not a cause you suspect.",
    },
  },
  feature: {
    label: "New feature",
    when: "something the product cannot do yet",
    mustKnow: [
      { id: "feature.user", ask: "Who uses it?" },
      { id: "feature.outcome", ask: "What will they see or be able to do when it is done?" },
      { id: "feature.out", ask: "What is out of scope?" },
      { id: "feature.replaces", ask: "Does it replace something that exists?" },
    ],
    lookFirst: ["open requests in the ledger", "the spec", "similar features in the code"],
    defaults: {
      process: "Find the closest existing feature and follow its patterns. Build the smallest scope that meets the goal.",
      behaviour: "A product-minded engineer. Stop and ask before widening the scope.",
      acceptance: "The user named above can do the outcome above; nothing out of scope changed.",
      note: "The smallest scope that meets the goal.",
    },
  },
  research: {
    label: "Research",
    when: "a question to answer before deciding, with no code to change",
    mustKnow: [
      { id: "research.decision", ask: "Which decision depends on it?" },
      { id: "research.sources", ask: "Which sources count (and which do not)?" },
      { id: "research.format", ask: "In what form do you want the answer?" },
    ],
    lookFirst: ["the project's documents", "the project's memory"],
    defaults: {
      process: "Read only: change no code. Gather the options, compare them against the decision, recommend one.",
      behaviour: "An analyst. Say what is known, what is inferred and what is missing.",
      acceptance: "A recommendation the decision can be made on, with its sources.",
      note: "Read only; answer with a recommendation.",
    },
  },
};

export const QUESTION_IDS = new Set(Object.values(TEMPLATES).flatMap((t) => t.mustKnow.map((q) => q.id)));

// The templates as Markdown, for `askflow guide gate0`.
export const templatesText = () => Object.entries(TEMPLATES).map(([type, t]) => [
  `### ${t.label} (\`type="${type}"\`): ${t.when}`,
  ``,
  `Must know (question ids for the log):`,
  ...t.mustKnow.map((q) => `- \`${q.id}\`: ${q.ask}`),
  ``,
  `Look here before asking: ${t.lookFirst.join("; ")}.`,
  ``,
  `By default, tagged [template: ${type}]:`,
  `- process: ${t.defaults.process}`,
  `- behaviour: ${t.defaults.behaviour}`,
  `- acceptance: ${t.defaults.acceptance}`,
  `- ${t.defaults.note}`,
].join("\n")).join("\n\n");
