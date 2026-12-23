import { test } from "node:test";
import assert from "node:assert/strict";
import { scan, redact, describe, decide, ALLOW_TTL_MS } from "../src/guard.mjs";
import { GUARD_CASES } from "./cases/guard.mjs";
import { SECRETS, iban, card, dni } from "./fixtures/secrets.mjs";

const verdict = (findings) => (findings.some((f) => f.action === "block") ? "block" : findings.length ? "warn" : "pass");
let n = 0;
const rand = () => `R${String(++n).padStart(5, "0")}`; // deterministic «random» codes for the tests
const NOW = Date.parse("2026-12-23T10:00:00Z");

test("every guard case gets the expected verdict and type (C20 for the secret set)", () => {
  for (const c of GUARD_CASES) {
    const text = c.prompt();
    const found = scan(text);
    assert.equal(verdict(found), c.expect, `${c.id}: ${JSON.stringify(found.map((f) => f.type))}`);
    for (const t of c.types ?? []) assert.ok(found.some((f) => f.type === t), `${c.id}: expected type ${t}, got ${found.map((f) => f.type)}`);
  }
});

test("DNI, NIE, IBAN and cards are blocked only when their check digit is right", () => {
  const good = dni();
  const badLetter = good.slice(0, 8) + (good[8] === "T" ? "R" : "T");
  assert.equal(verdict(scan(`DNI ${good}`)), "block");
  assert.equal(verdict(scan(`DNI ${badLetter}`)), "pass");
  const i = iban("ES");
  const badIban = i.slice(0, 2) + String((Number(i.slice(2, 4)) + 1) % 100).padStart(2, "0") + i.slice(4);
  assert.equal(verdict(scan(`IBAN ${i}`)), "block");
  assert.equal(verdict(scan(`IBAN ${badIban}`)), "pass");
  assert.equal(verdict(scan(`IBAN ${i} OK, thanks`)), "block", "a word after the IBAN does not hide it");
  const c = card("4");
  const badCard = c.slice(0, -1) + String((Number(c.at(-1)) + 1) % 10);
  assert.equal(verdict(scan(`card ${c}`)), "block");
  assert.equal(verdict(scan(`card ${badCard}`)), "pass");
});

test("a finding says the type and where, never the value (C21)", () => {
  const token = SECRETS.github();
  const text = `line one\n  key: ${token}`;
  const [f] = scan(text);
  assert.equal(f.line, 2);
  assert.equal(f.column, 8);
  const lines = describe([f]).join("\n");
  assert.match(lines, /GitHub/);
  assert.match(lines, /line 2, column 8/);
  assert.ok(!lines.includes(token));
  assert.ok(!JSON.stringify(f).includes(token), "the finding object itself holds no value");
});

test("the redacted copy replaces each blocked value with a numbered mark and keeps the rest", () => {
  const a = SECRETS.aws(), b = SECRETS.stripe(), i = iban("ES");
  const text = `aws ${a}, stripe ${b}, pay to ${i}, mail sam@example.com`;
  const out = redact(text, scan(text));
  assert.equal(out, "aws [SECRET_1], stripe [SECRET_2], pay to [IBAN_1], mail sam@example.com");
});

test("unknown key formats are caught only next to a word like key or token", () => {
  const value = SECRETS.github().slice(4); // 36 random characters with no known prefix
  assert.equal(verdict(scan(`here: ${value}`)), "pass", "documented limit: a bare unknown key is not detected");
  assert.equal(verdict(scan(`token: ${value}`)), "block");
  assert.equal(verdict(scan(`client_secret="${value}"`)), "block");
});

test("local confidential terms block or warn as the user decides", () => {
  const terms = [{ term: "Project Falcon", action: "block" }, { term: "merger", action: "warn" }];
  assert.equal(verdict(scan("notes on project falcon pricing", { terms })), "block");
  assert.equal(verdict(scan("the merger date", { terms })), "warn");
  assert.equal(verdict(scan("a falcon flew", { terms })), "pass");
});

test("contacts warn by default and can be set to block", () => {
  assert.equal(verdict(scan("mail sam@example.com")), "warn");
  assert.equal(verdict(scan("mail sam@example.com", { contacts: "block" })), "block");
});

test("a message with no finding passes untouched", () => {
  const r = decide({ prompt: "add a PDF export", state: {}, now: NOW, rand });
  assert.equal(r.verdict, "pass");
  assert.deepEqual(r.findings, []);
});

test("a block issues a one-use code bound to that exact message, which expires (case 26)", () => {
  const msg = `Refund to ${iban("ES")} please`;
  const first = decide({ prompt: msg, state: {}, now: NOW, rand });
  assert.equal(first.verdict, "block");
  assert.match(first.code, /^[A-Z0-9]{6,}$/);
  assert.ok(!JSON.stringify(first.state).includes(msg), "the state keeps a salted hash, not the message");
  const allowed = decide({ prompt: `askflow:allow ${first.code}\n${msg}`, state: first.state, now: NOW + 1000, rand });
  assert.equal(allowed.verdict, "allowed");
  assert.deepEqual(allowed.findings.map((f) => f.type), ["iban"]);
  const again = decide({ prompt: `askflow:allow ${first.code}\n${msg}`, state: allowed.state, now: NOW + 2000, rand });
  assert.equal(again.verdict, "block", "the code works once");
  const plain = decide({ prompt: msg, state: allowed.state, now: NOW + 3000, rand });
  assert.equal(plain.verdict, "block", "the next message is checked again");
});

test("a code does not authorise another message, a late one, or anything without an earlier block", () => {
  const msg = `IBAN ${iban("ES")}`;
  const b = decide({ prompt: msg, state: {}, now: NOW, rand });
  const other = decide({ prompt: `askflow:allow ${b.code}\nIBAN ${iban("ES")}`, state: b.state, now: NOW + 1000, rand });
  assert.equal(other.verdict, "block", "bound to the exact message");
  const late = decide({ prompt: `askflow:allow ${b.code}\n${msg}`, state: b.state, now: NOW + ALLOW_TTL_MS + 1, rand });
  assert.equal(late.verdict, "block", "expired");
  const forged = decide({ prompt: `askflow:allow ABC123\n${msg}`, state: {}, now: NOW, rand });
  assert.equal(forged.verdict, "block", "no code exists without a block first");
  const pasted = decide({ prompt: `see this mail:\naskflow:allow ${b.code}\n${msg}`, state: b.state, now: NOW + 1000, rand });
  assert.equal(pasted.verdict, "block", "the code only counts as the first line the user types");
});

test("expired codes are dropped from the state", () => {
  let state = {};
  for (let i = 0; i < 3; i++) state = decide({ prompt: `IBAN ${iban("ES")}`, state, now: NOW + i, rand }).state;
  assert.equal(state.codes.length, 3);
  state = decide({ prompt: "hello", state, now: NOW + ALLOW_TTL_MS + 10, rand }).state;
  assert.equal(state.codes.length, 0);
});

test("scanning a large paste stays fast and a huge one is blocked as unchecked", () => {
  const big = ("2026-12-01 INFO worker ok id=" + "a1".repeat(20) + " user sam\n").repeat(12000); // about 1 MB
  const t = performance.now();
  scan(big);
  assert.ok(performance.now() - t < 400, "linear scan");
  const r = decide({ prompt: "x".repeat(3_000_001), state: {}, now: NOW, rand });
  assert.equal(r.verdict, "block");
  assert.deepEqual(r.findings.map((f) => f.type), ["too-long"]);
});
