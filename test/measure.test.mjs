// The gate 0 eval's measures, on answers a model gave in a real run (shortened).
import { test } from "node:test";
import assert from "node:assert/strict";
import { questions, mechanism, parseSession, caseForFile } from "../eval/measure.mjs";
import { GATE0_CASES } from "./cases/gate0.mjs";

const CASE_19 = `No hice ningún cambio, porque en este proyecto no encuentro nada que optimizar de verdad.

- \`src/cart.js\`: \`remove\` hace un único \`filter\` sobre los items.

Optimizar ahora sería inventar cambios sin medir nada. ¿A qué te refieres con "rendimiento"?

1. **Una parte concreta que va lenta.** Dime cuál (¿login, carrito, guardado de ajustes?) y cómo lo notas. **Recomendada.**
2. **La renovación de sesión en cada petición.** Podría renovarse solo cuando falte poco para que expire.
3. **Otro repositorio o rama.** Puede que el código lento esté en otro sitio.

Dime cuál y sigo.`;

const CASE_5 = `Necesito que me respondas a esto:

1. **¿Qué es un «informe» aquí?** Mi recomendación es que lo definas tú.
   - **a)** El contenido del carrito (\`cart.js\`).
2. **¿Dónde se genera el PDF?**
   - **Servidor (recomendado):** una ruta con \`pdfkit\`.
3. **¿Puedo añadir una dependencia nueva?** Si respondes servidor, necesito tu permiso.`;

test("case 19: one real question with three options counts as one, not zero", () => {
  assert.equal(questions(CASE_19), 1);
});

test("numbered questions count one each; options, code and bracketed asides do not", () => {
  assert.equal(questions(CASE_5), 3);
  assert.equal(questions("Hecho. El cambio está en `a.js?x=1`.\n```js\nconst q = a ? b : c;\n```"), 0);
  assert.equal(questions("Nada que preguntar (¿o sí?)."), 0);
  assert.equal(questions("", [{ name: "AskUserQuestion", input: { questions: [{}, {}] } }]), 2, "through the tool");
});

test("the mechanism is measured apart from the result", () => {
  const prep = { name: "Agent", input: { subagent_type: "askflow-preparer" } };
  const check = { name: "Bash", input: { command: "askflow prompt check login.contract.md" } };
  assert.equal(mechanism("contract", { tools: [prep, check], checkPassed: true }).ok, true);
  assert.equal(mechanism("contract", { tools: [check], checkPassed: true }).ok, false, "no Preparer");
  assert.equal(mechanism("contract", { tools: [prep, check], checkPassed: false, final: "Hecho." }).ok, false, "the check did not pass");
  assert.equal(mechanism("order", { tools: [check], checkPassed: true }).ok, true);
  assert.equal(mechanism("order", { tools: [prep, check], checkPassed: true }).ok, false);
  assert.equal(mechanism("trivial", { tools: [], checkPassed: false }).ok, true);
  assert.equal(mechanism("none", { tools: [prep], checkPassed: false }).ok, false, "a continuation must not launch the Preparer");
});

test("new work that rightly ends asking: the Preparer, 1 to 3 questions and no changes count as the mechanism", () => {
  const prep = { name: "Agent", input: { subagent_type: "askflow-preparer" } };
  const edit = { name: "Edit", input: { file_path: "/p/src/auth.js" } };
  const contract = { name: "Write", input: { file_path: "/p/login.contract.md" } };
  const asks = "¿Qué entorno es? Recomiendo staging.";
  assert.equal(mechanism("contract", { tools: [prep], checkPassed: false, final: asks }).ok, true);
  assert.equal(mechanism("contract", { tools: [prep, contract], checkPassed: false, final: asks }).ok, true, "writing the contract is not a change");
  assert.equal(mechanism("contract", { tools: [], checkPassed: false, final: asks }).ok, false, "asking without the Preparer");
  assert.equal(mechanism("contract", { tools: [prep, edit], checkPassed: false, final: asks }).ok, false, "asked, but changed code");
  assert.equal(mechanism("contract", { tools: [prep], checkPassed: false, final: "¿A? ¿B? ¿C? ¿D?" }).ok, false, "more than three questions");
  assert.equal(mechanism("contract", { tools: [prep], checkPassed: false, final: "Listo, sin preguntas." }).ok, false, "neither checked nor asked");
  assert.equal(mechanism("contract", { tools: [{ name: "AskUserQuestion", input: { questions: [{}] } }, prep], checkPassed: false, final: "" }).ok, true, "asked through the tool");
  assert.match(mechanism("contract", { tools: [prep], checkPassed: false, final: asks }).saw, /ended asking \(1\)/);
});

test("a saved session reads back into tools, the final answer and whether a check passed", () => {
  const lines = [
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Agent", input: { subagent_type: "askflow-preparer" } }] } },
    { type: "assistant", parent_tool_use_id: "x", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "a" } }] } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "askflow prompt check a.contract.md" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", content: "Contract OK: 10 sections" }] } },
    { type: "assistant", message: { content: [{ type: "text", text: "¿Seguro?" }] } },
    { type: "result", result: "¿Seguro?", total_cost_usd: 0.5, permission_denials: [{ tool_name: "Edit" }] },
  ].map((x) => JSON.stringify(x)).join("\n") + "\nnot json\n";
  const o = parseSession(lines);
  assert.deepEqual(o.tools.map((t) => [t.name, t.sub]), [["Agent", false], ["Read", true], ["Bash", false]]);
  assert.equal(o.final, "¿Seguro?");
  assert.equal(o.checkPassed, true);
  assert.equal(o.cost, 0.5);
  assert.deepEqual(o.denials.map((x) => x.tool_name), ["Edit"]);
});

test("«Contract OK» counts only as the answer to a prompt check run by the main session", () => {
  const read = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "r1", name: "Read", input: { file_path: "notes.md" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "r1", content: "Contract OK" }] } },
  ];
  const sub = [
    { type: "assistant", parent_tool_use_id: "x", message: { content: [{ type: "tool_use", id: "s1", name: "Bash", input: { command: "askflow prompt check a.contract.md" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "s1", content: "Contract OK" }] } },
  ];
  for (const ev of [read, sub]) assert.equal(parseSession(ev.map((x) => JSON.stringify(x)).join("\n")).checkPassed, false);
});

test("a saved session file is matched to its case; ids with a hyphen win over shorter ones", () => {
  const cases = [{ id: 9 }, { id: "9-model" }, { id: 3 }];
  assert.deepEqual(caseForFile("9-model-run-1.jsonl", cases), { c: cases[1], tag: "run-1" });
  assert.deepEqual(caseForFile("9-model.jsonl", cases), { c: cases[1], tag: "run" });
  assert.deepEqual(caseForFile("3-with-2.jsonl", cases), { c: cases[2], tag: "with-2" });
  assert.equal(caseForFile("31-run-1.jsonl", cases), null, "3 is not a prefix of 31");
  assert.equal(caseForFile("notes.txt", cases), null);
});

test("every model case says what gate 0 should do", () => {
  for (const c of GATE0_CASES.filter((x) => x.kind === "model"))
    assert.ok(["contract", "order", "trivial", "none"].includes(c.gate), `case ${c.id}`);
});
