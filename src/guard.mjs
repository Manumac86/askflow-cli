// The security check: finds secrets and personal data in a message with code alone — no network, no model,
// because asking a model to look for secrets would already be sending them to it.
// Pure: text in, findings out. A finding says what it is and where; it never carries the value.
import { createHash } from "node:crypto";

export const MAX_CHARS = 3_000_000; // beyond this a message is not scanned, and so it is blocked
export const ALLOW_TTL_MS = 10 * 60 * 1000;
const ALLOW = /^askflow:allow ([A-Z0-9]{6,12})[ \t]*(?:\r?\n|$)/;

// ── Checks ────────────────────────────────────────────────────────────────────────────────────────────
const PLACEHOLDER = /^(?:x+|\*+|\.+|password|passwd|pass|secret|changeme|example|placeholder|your[-_a-z]*|<[^>]*>|\$\{[^}]*\}|\$[A-Z_]+|\{\{[^}]*\}\}|%[a-z_]+%|test|dummy|redacted|\[[^\]]*\])$/i;
const entropy = (s) => { const f = {}; for (const c of s) f[c] = (f[c] ?? 0) + 1; return Object.values(f).reduce((h, n) => h - (n / s.length) * Math.log2(n / s.length), 0); };
const classes = (s) => [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(s)).length;
// Random-looking: letters and digits mixed, and either three kinds of character (base64-like) or long hex-like
// noise. A snake_case name such as expires_in_seconds has no digits and is not a key.
const keyLike = (v) => v.length >= 16 && !PLACEHOLDER.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v) && entropy(v) >= 3 &&
  (classes(v) >= 3 || (v.length >= 20 && entropy(v) >= 3.2));
const passwordLike = (v) => v.length >= 8 && !PLACEHOLDER.test(v) && classes(v) >= 3;

const luhn = (digits) => {
  let sum = 0;
  [...digits].reverse().forEach((d, i) => { let n = Number(d); if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; });
  return sum % 10 === 0;
};
const CARD_PREFIX = /^(?:4|5[1-5]|2(?:2[2-9]|[3-6]\d|7[01]|720)|3[47]|3(?:0[0-5]|[68])|6(?:011|5|4[4-9])|35)/;
const mod97 = (s) => [...s].reduce((r, c) => (r * 10 + Number(c)) % 97, 0);
const ibanValid = (compact) => mod97([...compact.slice(4) + compact.slice(0, 4)].map((c) => (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c)).join("")) === 1;
const DNI_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";

// Each check: the type reported, a label for people, the pattern, and optionally `group` (which capture is
// the value) and `valid` (a check on the value, such as its control digit). `action` is block unless said.
// Patterns use bounded repetition only, so a long message is scanned in linear time.
const CHECKS = [
  { type: "privateKey", label: "private key", re: /-----BEGIN (?:[A-Z]{2,10} ){0,3}PRIVATE KEY(?: BLOCK)?-----/g },
  { type: "anthropic", label: "API key (Anthropic)", re: /\bsk-ant-[A-Za-z0-9_-]{20,200}/g },
  { type: "openai", label: "API key (OpenAI)", re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,200}/g, valid: (v) => !v.startsWith("sk-ant-") && classes(v.slice(3)) >= 2 },
  { type: "github", label: "token (GitHub)", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})/g },
  { type: "gitlab", label: "token (GitLab)", re: /\bglpat-[A-Za-z0-9_-]{20,64}/g },
  { type: "aws", label: "access key (AWS)", re: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
  { type: "slack", label: "token (Slack)", re: /\bxox[abposr]-[A-Za-z0-9-]{10,250}/g },
  { type: "stripe", label: "key (Stripe)", re: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,247}/g },
  { type: "google", label: "API key (Google)", re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { type: "npm", label: "token (npm)", re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { type: "jwt", label: "JSON web token", re: /\beyJ[A-Za-z0-9_-]{8,2000}\.eyJ[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,2000}/g },
  { type: "connection", label: "connection string with a password", group: 1,
    re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,128}:([^\s@/]{1,256})@[^\s/]{1,256}/gi, valid: (v) => !PLACEHOLDER.test(decodeURIComponent(v.replace(/%(?![0-9a-f]{2})/gi, ""))) },
  { type: "bearer", label: "bearer token", group: 1, re: /\bBearer\s{1,4}([A-Za-z0-9_\-.=~+/]{20,4000})/g, valid: keyLike },
  { type: "keyword", label: "key or password next to a word such as «token» or «key»", group: 2,
    re: /\b(api[_-]?key|apikey|secret[_-]?key|client[_-]?secret|secret|token|access[_-]?key|private[_-]?key|auth[_-]?token|password|passwd|pwd)\b["']?\s{0,4}[:=]\s{0,4}["']?([^\s"',;]{8,512})/gi,
    valid: (v, m) => (/^(password|passwd|pwd)$/i.test(m[1]) ? passwordLike(v) : keyLike(v)) },
  { type: "iban", label: "IBAN", group: 0, re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g, trim: true },
  { type: "card", label: "card number", re: /\b\d(?:[ -]?\d){12,18}\b/g, valid: (v) => { const d = v.replace(/\D/g, ""); return CARD_PREFIX.test(d) && luhn(d); } },
  { type: "nie", label: "NIE", re: /\b[XYZ][- ]?\d{7}[- ]?[A-Z]\b/gi, valid: (v) => { const c = v.toUpperCase().replace(/[- ]/g, ""); return DNI_LETTERS[Number("XYZ".indexOf(c[0]) + c.slice(1, 8)) % 23] === c[8]; } },
  { type: "dni", label: "DNI", re: /\b\d{8}[- ]?[A-Z]\b/gi, valid: (v) => { const c = v.toUpperCase().replace(/[- ]/g, ""); return DNI_LETTERS[Number(c.slice(0, 8)) % 23] === c[8]; } },
  { type: "email", label: "email address", contact: true, re: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}\b/g },
  { type: "phone", label: "phone number", contact: true, re: /(?:\+\d{1,3}(?:[ .-]?\d){7,13}|\b[6789]\d{2}(?:[ .-]?\d{2,3}){2,3})\b/g,
    valid: (v) => { const d = v.replace(/\D/g, ""); return v.startsWith("+") ? d.length >= 9 && d.length <= 15 : d.length === 9; } },
];

// An IBAN pattern can swallow a following word ("… 1332 OK"): drop whole trailing words, never single
// characters (a shorter prefix of a wrong IBAN would validate by chance about once in 97 tries).
const trimIban = (raw) => {
  for (let piece = raw; piece; piece = piece.includes(" ") ? piece.slice(0, piece.lastIndexOf(" ")) : "") {
    const compact = piece.replace(/ /g, "");
    if (compact.length < 15) return null;
    if (compact.length <= 34 && ibanValid(compact)) return piece;
  }
  return null;
};

const position = (text, index) => {
  let line = 1, start = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < index; i = text.indexOf("\n", i + 1)) { line++; start = i + 1; }
  return { line, column: index - start + 1 };
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// → [{ type, label, action, index, length, line, column }], in the order they appear. Overlaps keep the
// earlier check in CHECKS (a token inside a connection string is reported once, as the token).
export const scan = (text, { contacts = "warn", terms = [] } = {}) => {
  const hits = [];
  CHECKS.forEach((c, priority) => {
    c.re.lastIndex = 0;
    const re = c.group ? new RegExp(c.re.source, c.re.flags + "d") : c.re;
    for (let m; (m = re.exec(text)); ) {
      let value = c.group ? m[c.group] : m[0];
      let index = c.group ? m.indices[c.group][0] : m.index;
      if (c.trim) { value = trimIban(value); if (!value) continue; }
      if (c.valid && !c.valid(value, m)) continue;
      hits.push({ type: c.type, label: c.label, action: c.contact ? (contacts === "block" ? "block" : "warn") : "block", index, length: value.length, priority });
    }
  });
  for (const { term, action = "block" } of terms) {
    if (!term?.trim()) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term.trim())}(?![\\p{L}\\p{N}])`, "giu");
    for (let m; (m = re.exec(text)); ) hits.push({ type: "term", label: "confidential term from your list", action: action === "warn" ? "warn" : "block", index: m.index, length: m[0].length, priority: CHECKS.length });
  }
  const kept = [];
  for (const h of hits.sort((a, b) => a.priority - b.priority || a.index - b.index))
    if (!kept.some((k) => h.index < k.index + k.length && k.index < h.index + h.length)) kept.push(h);
  return kept.sort((a, b) => a.index - b.index).map(({ priority, ...h }) => ({ ...h, ...position(text, h.index) }));
};

const MARK = { iban: "IBAN", card: "CARD", dni: "ID", nie: "ID", term: "TERM", email: "EMAIL", phone: "PHONE" };

// The message with every blocked value replaced by a numbered mark: ready to send instead.
export const redact = (text, findings) => {
  const counts = {};
  let out = "", at = 0;
  for (const f of findings.filter((x) => x.action === "block")) {
    const mark = MARK[f.type] ?? "SECRET";
    counts[mark] = (counts[mark] ?? 0) + 1;
    out += text.slice(at, f.index) + `[${mark}_${counts[mark]}]`;
    at = f.index + f.length;
  }
  return out + text.slice(at);
};

export const describe = (findings) => findings.map((f) => `- ${f.label} at line ${f.line}, column ${f.column}`);

// ── One message ───────────────────────────────────────────────────────────────────────────────────────
const normalize = (s) => s.replace(/\r\n/g, "\n").replace(/\s+$/, "");
const digest = (salt, text) => createHash("sha256").update(`${salt}\0${normalize(text)}`).digest("hex");

// Decides on one message. `state` holds the pending allow codes (each a salted hash of the message it was
// issued for, never the message); `rand()` gives fresh random strings. Returns the new state to keep.
//   pass     nothing to block (warnings may still be in `findings`)
//   block    something to block: `code` lets the user send this exact message once, within ALLOW_TTL_MS
//   allowed  the message carried a valid code for itself; it goes through and the code is spent
export const decide = ({ prompt = "", state = {}, now, rand, contacts, terms }) => {
  const codes = (state.codes ?? []).filter((c) => c.expires > now);
  if (prompt.length > MAX_CHARS) {
    const findings = [{ type: "too-long", label: `message longer than ${MAX_CHARS} characters, not checked`, action: "block", index: 0, length: 0, line: 1, column: 1 }];
    return { verdict: "block", findings, state: { ...state, codes } };
  }
  const allow = ALLOW.exec(prompt);
  const body = allow ? prompt.slice(allow[0].length) : prompt;
  const findings = scan(body, { contacts, terms });
  const blocking = findings.filter((f) => f.action === "block");
  if (!blocking.length) return { verdict: "pass", findings, state: { ...state, codes } };
  if (allow) {
    const hit = codes.find((c) => c.code === allow[1] && c.hash === digest(c.salt, body));
    if (hit) return { verdict: "allowed", findings, state: { ...state, codes: codes.filter((c) => c !== hit) } };
  }
  const code = rand().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8).padEnd(6, "0");
  const salt = rand();
  return { verdict: "block", findings, code, redacted: redact(body, findings),
    state: { ...state, codes: [...codes, { code, salt, hash: digest(salt, body), expires: now + ALLOW_TTL_MS }] } };
};
