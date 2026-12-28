// Launches the comparer agent: a headless Claude Code with no tools at all, so it can only read the texts it
// is given and answer. It cannot write, run commands, fetch pages or reach MCP servers, and it ignores the
// user's and the project's settings (and so their hooks). Its answer is checked by src/clash.mjs.

import { spawnSync } from "node:child_process";

export const COMPARER_TIMEOUT = 300; // seconds
export const COMPARER_MAX_TURNS = 3; // one answer; room for the structured output to be retried

export const comparerArgs = ({ system, schema, model, budget }) => [
  "-p", "--restricted", "--tools", "", "--strict-mcp-config", "--no-session-persistence",
  "--output-format", "json", "--json-schema", JSON.stringify(schema), "--system-prompt", system,
  "--max-turns", String(COMPARER_MAX_TURNS),
  ...(model ? ["--model", model] : []),
  ...(budget ? ["--max-budget-usd", String(budget)] : []),
];

const unfence = (s) => s.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");

// The answers, from Claude Code's JSON output: the structured output if there is one, else the result text.
export const parseOutput = (stdout) => {
  let j;
  try { j = JSON.parse(stdout); } catch { throw new Error("the comparer's output is not JSON"); }
  if (j?.is_error) throw new Error(`the comparer reported an error${j.subtype ? ` (${j.subtype})` : ""}`);
  let out = j?.structured_output ?? j;
  if (!Array.isArray(out?.answers) && typeof j?.result === "string") {
    try { out = JSON.parse(unfence(j.result)); } catch { throw new Error("the comparer's answer is not JSON"); }
  }
  if (!Array.isArray(out?.answers)) throw new Error("the comparer gave no list of answers");
  return out.answers;
};

export const runComparer = ({ request, command = "claude", model = "", budget = "", timeout = COMPARER_TIMEOUT }) => {
  const r = spawnSync(command, comparerArgs({ ...request, model, budget }), { input: request.prompt, encoding: "utf8", timeout: timeout * 1000, maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw new Error(r.error.code === "ETIMEDOUT" ? `${command} did not answer within ${timeout} s` : `could not start «${command}» (${r.error.code ?? r.error.message})`);
  if (r.status !== 0) throw new Error(`${command} exited with code ${r.status}`);
  return parseOutput(r.stdout);
};
