// The gate 0 eval's measures, on answers a model gave in a real run (shortened).
import { test } from "node:test";
import assert from "node:assert/strict";
import { questions, mechanism } from "../eval/measure.mjs";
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
  assert.equal(mechanism("contract", { tools: [prep, check], checkPassed: false }).ok, false, "the check did not pass");
  assert.equal(mechanism("order", { tools: [check], checkPassed: true }).ok, true);
  assert.equal(mechanism("order", { tools: [prep, check], checkPassed: true }).ok, false);
  assert.equal(mechanism("trivial", { tools: [], checkPassed: false }).ok, true);
  assert.equal(mechanism("none", { tools: [prep], checkPassed: false }).ok, false, "a continuation must not launch the Preparer");
});

test("every model case says what gate 0 should do", () => {
  for (const c of GATE0_CASES.filter((x) => x.kind === "model"))
    assert.ok(["contract", "order", "trivial", "none"].includes(c.gate), `case ${c.id}`);
});
