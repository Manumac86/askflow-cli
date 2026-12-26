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

// ── Findings of the independent review ──────────────────────────────────────────────────────────────────
test("the whole private key is blocked and redacted, not only its header", () => {
  const key = SECRETS.privateKey();
  const text = `here:\n${key}\nthanks`;
  const out = redact(text, scan(text));
  assert.equal(out, "here:\n[SECRET_1]\nthanks");
  const headless = key.split("\n").slice(1).join("\n");
  assert.ok(!out.includes(headless.split("\n")[0]));
});

test("a keyword at the end of an identifier counts, as in .env files and OAuth answers", () => {
  const v = SECRETS.github().slice(4);
  for (const t of [`GITHUB_TOKEN=${v}`, `AWS_SECRET_ACCESS_KEY=${v.slice(0, 20)}/${v.slice(20)}`, `DB_PASSWORD=Xy7${v.slice(0, 9)}!`,
    `{"access_token":"${v}","refresh_token":"1//${v}"}`, `{"accessToken": "${v}"}`, `key: ${v}`, `STRIPE_SECRET = ${v}`])
    assert.equal(verdict(scan(t)), "block", t.replace(v, "<value>"));
  for (const t of ["max_tokens = 4096000000000000000", "primary key: users_id_column_name", "the monkey: banana_bread_recipe"])
    assert.equal(verdict(scan(t)), "pass", t);
});

test("in a URL the keyword's value ends at «&»: the next parameters are not judged as part of the key", () => {
  const v = SECRETS.github().slice(4);
  // A short token parameter followed by a long random one whose name is not a keyword: a link, not a key.
  const link = `https://links.example.com/c?xyztoken=QhrTkaWzpLmEbq&src=mail_weekly&sig=${v}${v}`;
  assert.equal(verdict(scan(link)), "pass");
  // A real-looking key in the token parameter is still blocked, wherever it sits in the query, also after a
  // token parameter that is not a key.
  for (const t of [`https://api.example.com/x?access_token=${v}&page=2`, `https://api.example.com/x?page=2&token=${v}`,
    `https://api.example.com/x?xyztoken=QhrTkaWzpLmEbq&sessionToken=${v}&page=2`,
    ...["api_key[]", "creds[token]", "api_key[0]", "creds[token][0]"].map((name) => `https://x.example/c?xyztoken=QhrTkaWzpLmEbq&${name}=${v}`),
    // a key that the 512-character value limit would cut in two, with a plain or a bracketed name
    ...[476, 470].flatMap((n) => ["token", "creds[token]", "api_key[]"].map((name) =>
      `https://x.example/c?xyztoken=QhrTkaWzpLmEbq&src=${(v + v.toLowerCase()).repeat(7).slice(0, n)}&${name}=${v}`)),
    // wherever the 512-character value limit would fall, also inside the next parameter's name
    ...Array.from({ length: 70 }, (_, n) => 440 + n).flatMap((n) => ["access_token", "creds[token]", "api_key[0]"].map((name) =>
      `https://x.example/c?xyztoken=QhrTkaWzpLmEbq&src=${(v + v.toLowerCase()).repeat(9).slice(0, n)}&${name}=${v}`)),
    // a fragment (a nested unencoded URL after a short token is a known gap, as before this change)
    // a key embedded, encoded, in another parameter (redirect_uri, next, state, a query, a header)
    ...[`redirect_uri=https%3A%2F%2Fy.io%2Fcb%3Fapi_key%3D${v}`, `next=%2Fcb%3Faccess_token%3D${v}%26x%3D1`,
      `state=%7B%22token%22%3A%22${v}%22%7D`, `q=a+token%3A+${v}`, `h=Bearer%20${v}`, `next=%252Fcb%253Ftoken%253D${v}`,
      `next=${[1, 2, 3, 4, 5].reduce((s) => encodeURIComponent(s), `/cb?api_key=${v}`)}`, `next=/cb%3Fapi_key%u003D${v}`,
      `next=/cb?api_key%EF%BC%9D${v}`, `next=/cb?api_key\\u003d${v}`, `next=/cb?api_key&#61${v}`, `h=Bearer:${v}`]
      .map((p) => `https://app.example/login?xyztoken=QhrTkaWzpLmEbq&${p}`),
    `https://x.example/c?state=ab12&xyztoken=QhrTkaWzpLmEbq#access_token=${v}&expires_in=3600`,
    // a Django-style key with «&ab=» inside, after «?» or «&&» but not in a URL
    `?secret_key=k7$&ab=${v.slice(0, 25)}`, `make&&SECRET_KEY=ab3&xq=${v.slice(0, 20)}`])
    assert.equal(verdict(scan(t)), "block", t.replace(v, "<value>"));
  // An «&» that does not start a parameter stays in the value, as in Django keys (invented here).
  const django = [...v.slice(0, 30)].map((ch, i) => (i % 6 === 3 ? "&" : i % 6 === 5 ? "(" : ch.toLowerCase())).join("");
  for (const t of [`SECRET_KEY = "${django}"`, `SECRET_KEY = "django-insecure-${django}"`, `secret=Kp2&${v.slice(0, 20)}`])
    assert.equal(verdict(scan(t)), "block", t.replace(django, "<value>"));
  // Only a bare «name=value» right after «?» or «&» is a URL parameter; passwords are always read whole.
  const k = v.slice(0, 30);
  for (const t of [`DB_PASSWORD=Xy7&${v.slice(0, 9)}!`, `https://x.example/login?password=Xy7&${v.slice(0, 7)}!&page=2`,
    `make build&&SECRET_KEY=Kp2&${k}`, `?token="${k}"`, `&token: "${k}"`, `run.sh?SECRET_KEY = "Kp2&${k}"`, `?token=${k.slice(0, 10)}#${k}`])
    assert.equal(verdict(scan(t)), "block", t.replace(k, "<value>"));
});

test("Basic and lowercase bearer credentials are blocked; a package name starting with sk- is not", () => {
  const basic = Buffer.from(`admin:${SECRETS.github().slice(4, 20)}`).toString("base64");
  assert.equal(verdict(scan(`Authorization: Basic ${basic}`)), "block");
  assert.equal(verdict(scan(`authorization: bearer ${SECRETS.github().slice(4)}`)), "block");
  assert.equal(verdict(scan("pip install sk-learn-preprocessing-utils")), "pass");
});

test("a NIE with the wrong control letter passes", () => {
  const n = SECRETS.nie();
  assert.equal(verdict(scan(`NIE ${n}`)), "block");
  assert.equal(verdict(scan(`NIE ${n.slice(0, 8)}${n[8] === "T" ? "R" : "T"}`)), "pass");
});

test("a log with a finding on every line is still scanned in linear time", () => {
  const log = Array.from({ length: 20000 }, (_, i) => `line ${i} user${i}@example.com ok`).join("\n");
  const t = performance.now();
  const found = scan(log);
  assert.equal(found.length, 20000);
  assert.equal(found.at(-1).line, 20000);
  assert.ok(performance.now() - t < 500, `${(performance.now() - t).toFixed(0)} ms`);
});

test("the state on disk holds neither the code nor anything fast to guess the message from", () => {
  const msg = `DNI ${dni()}`;
  const b = decide({ prompt: msg, state: {}, now: NOW, rand });
  const saved = JSON.stringify(b.state);
  assert.ok(!saved.includes(b.code), "the code is not stored");
  assert.ok(!saved.includes(msg));
  assert.equal(decide({ prompt: `askflow:allow ${b.code}\n${msg}`, state: b.state, now: NOW + 1, rand }).verdict, "allowed");
});

test("a message too long to check says it was not kept, so nothing is lost without notice", () => {
  const r = decide({ prompt: "x".repeat(3_000_001), state: {}, now: NOW, rand });
  assert.equal(r.verdict, "block");
  assert.equal(r.redacted, undefined);
  assert.equal(r.code, undefined);
});
