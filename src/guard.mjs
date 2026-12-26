// The security check: finds secrets and personal data in a message with code alone — no network, no model,
// because asking a model to look for secrets would already be sending them to it.
// Pure: text in, findings out. A finding says what it is and where; it never carries the value.
import { scryptSync, timingSafeEqual } from "node:crypto";

export const MAX_CHARS = 3_000_000; // beyond this a message is not scanned, and so it is blocked
export const ALLOW_TTL_MS = 10 * 60 * 1000;
const ALLOW = /^askflow:allow ([A-Z0-9]{6,12})[ \t]*(?:\r?\n|$)/;

// ── Checks ────────────────────────────────────────────────────────────────────────────────────────────
const PLACEHOLDER = /^(?:x+|\*+|\.+|password|passwd|pass|secret|changeme|example|placeholder|your[-_a-z]*|<[^>]*>|\$\{[^}]*\}|\$[A-Z_]+|\{\{[^}]*\}\}|%[a-z_]+%|test|dummy|redacted|\[[^\]]*\])$/i;
const entropy = (s) => { const f = {}; for (const c of s) f[c] = (f[c] ?? 0) + 1; return Object.values(f).reduce((h, n) => h - (n / s.length) * Math.log2(n / s.length), 0); };
const classes = (s) => [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(s)).length;
// Made of words: most of its letters form word-like pieces (user-profile-v2, created_at_desc, UserCache).
// A random key mixes case inside each piece and has few vowels, so its pieces are short or not word-like.
const wordy = (v) => {
  // Split where identifiers split (separators and camelCase), never at digits: a random key is one long
  // piece with digits inside it, and such a piece is not a word.
  const pieces = v.split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/).map((p) => p.replace(/^\d+|\d+$/g, "")).filter(Boolean);
  const letters = v.replace(/[^A-Za-z]/g, "").length;
  const vowels = (p) => (p.match(/[aeiouy]/gi) ?? []).length / p.length;
  const words = pieces.filter((p) => p.length >= 4 && /^(?:[A-Z]?[a-z]+|[A-Z]+)$/.test(p) && vowels(p) >= 0.25 && vowels(p) <= 0.65 && !/[^aeiouy]{4}/i.test(p));
  return !/^[0-9a-f]+$/i.test(v) && letters > 0 && words.reduce((n, p) => n + p.length, 0) / letters >= 0.7;
};
const FILLER = /replace|example|your|placeholder|dummy|changeme|xxxx/i;
// Random-looking: letters and digits mixed, not made of words, and either three kinds of character
// (base64-like) or long hex-like noise. A snake_case name such as expires_in_seconds is not a key.
const keyLike = (v) => {
  if (v.length < 16 || PLACEHOLDER.test(v) || FILLER.test(v) || !/[A-Za-z]/.test(v) || wordy(v)) return false;
  if (/^[0-9a-f]+$/i.test(v)) return v.length >= 20 && /\d/.test(v) && entropy(v) >= 2.8;            // hex
  if (/[a-z]/.test(v) && /[A-Z]/.test(v)) return (/\d/.test(v) || v.length >= 20) && entropy(v) >= 3; // base64-like
  return /\d/.test(v) && entropy(v) >= 3 && (classes(v) >= 3 || (v.length >= 20 && entropy(v) >= 3.2)); // one case + digits
};
// A key as a URL parameter (https://…?token=…&next=…: the word right after «?» or «&», a bare «=», inside a
// run of text that starts as a URL): from the next «&name=» on come other parameters, not more key. Each one
// is judged on its own value, in the same pass, and only those named with a keyword count. Anywhere else, and
// for passwords, the value is judged whole, because keys such as Django's contain «&» and «=»; inside a real
// URL those would be written %26 and %3D.
const KEY_WORD = /(api[_-]?key|apikey|key|secret|token|credentials?|auth|password|passwd|pwd)$/i;
const PASSWORD_WORD = /^(password|passwd|pwd)$/i;
const URL_START = /^[("'<\[]{0,4}(?:[a-z][a-z0-9+.-]{0,20}:\/\/|\/|www\.)/i;
const judge = (word, v) => (PASSWORD_WORD.test(word) ? passwordLike(v) : keyLike(v));
// For each index: where its run without spaces starts, and the last «?» in that run (-1 if none). Built once
// per text, the first time a match needs it, so a long message costs one pass.
let runsOf = null, runStart = null, lastQuery = null;
const runs = (text) => {
  if (runsOf === text) return;
  runStart = new Int32Array(text.length + 1); lastQuery = new Int32Array(text.length + 1);
  let start = 0, q = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 32 || c === 0xa0 || (c > 127 && /\s/.test(text[i]))) { start = i + 1; q = -1; }
    else if (c === 63) q = i;
    runStart[i] = start; lastQuery[i] = q;
  }
  runsOf = text;
};
const inUrl = (m) => {
  if (PASSWORD_WORD.test(m[1]) || !/[?&]/.test(m.input[m.index - 1] ?? "") || m.input.slice(m.indices[1][1], m.indices[2][0]) !== "=") return false;
  runs(m.input);
  const start = runStart[m.index - 1];
  return lastQuery[m.index - 1] >= start && URL_START.test(m.input.slice(start, start + 32));
};
// The name a parameter is judged by: api_key[], api_key[0] and creds[token][0] are named with a keyword too.
const paramWord = (name) => name.replace(/\[\d*\]/g, "").replace(/[[\]]+/g, "_").replace(/_+$/, "").match(KEY_WORD)?.[1];
const URL_REST = /[^\s"',;]*/y;
// Inside a URL a parameter list may also start at «?» or «#» (a nested URL left unencoded, #access_token=…).
const ANY_PARAM = /[?&#](?=[A-Za-z0-9_.\[\]-]{1,64}=)/;
// → { parts: [{ at, length }] from the value's start, end?: where the scan goes on }. As a URL parameter the
// whole parameter list is read here, straight from the text up to where the URL ends (no 512 cut), and the
// scan goes on after it, so each character is read once.
const keywordParts = (v, m) => {
  if (!inUrl(m)) return { parts: judge(m[1], v) ? [{ at: 0, length: v.length }] : [] };
  const base = m.indices[2][0];
  URL_REST.lastIndex = base;
  const all = URL_REST.exec(m.input)[0];
  const parts = [], pieces = all.split(ANY_PARAM);
  let at = 0;
  pieces.forEach((piece, i) => {
    const eq = i ? piece.indexOf("=") : -1;
    const word = i ? paramWord(piece.slice(0, eq)) : m[1];
    const start = at + eq + 1;
    at += piece.length + 1;
    if (!word) return;
    // A later password parameter keeps the rest of the URL, as a password is read whole.
    const val = PASSWORD_WORD.test(word) ? all.slice(start) : piece.slice(eq + 1);
    if (judge(word, val)) parts.push({ at: start, length: val.length });
  });
  return { parts, end: base + all.length };
};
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
  // The whole block, up to its END line; without one, the base64 lines that follow the header.
  { type: "privateKey", label: "private key",
    re: /-----BEGIN (?:[A-Z]{2,10} ){0,3}PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]{0,16000}?-----END (?:[A-Z]{2,10} ){0,3}PRIVATE KEY(?: BLOCK)?-----|(?:\r?\n[A-Za-z0-9+/=:, -]{1,200}){0,300})/g },
  { type: "anthropic", label: "API key (Anthropic)", re: /\bsk-ant-[A-Za-z0-9_-]{20,200}/g },
  { type: "openai", label: "API key (OpenAI)", re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,200}/g, valid: (v) => !v.startsWith("sk-ant-") && /\d/.test(v) && !wordy(v.slice(3)) && !FILLER.test(v) },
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
  { type: "bearer", label: "bearer token", group: 1, re: /\bBearer\s{1,4}([A-Za-z0-9_\-.=~+/]{20,4000})/gi, valid: keyLike },
  { type: "basic", label: "user and password (Basic authorization)", group: 1, re: /\bBasic\s{1,4}([A-Za-z0-9+/]{8,2000}={0,2})/gi,
    valid: (v) => { const d = Buffer.from(v, "base64").toString("utf8"); return /^[^:\s]{1,256}:\S{4,}$/.test(d) && !PLACEHOLDER.test(d.split(":")[1]); } },
  // The word may end an identifier (GITHUB_TOKEN=, "access_token":, accessToken:) as in .env files and JSON.
  { type: "keyword", label: "key or password next to a word such as «token» or «key»", group: 2,
    re: /(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,40}?(api[_-]?key|apikey|key|secret|token|credentials?|auth|password|passwd|pwd)["']?\s{0,4}[:=]\s{0,4}["']?([^\s"',;]{8,512})/gi,
    parts: keywordParts },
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

// Line and column of each index, from one pass over the text and a binary search per finding.
const positions = (text) => {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (index) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1; }
    return { line: lo + 1, column: index - starts[lo] + 1 };
  };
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
      const action = c.contact ? (contacts === "block" ? "block" : "warn") : "block";
      const { parts, end } = c.parts ? c.parts(value, m) : { parts: [{ at: 0, length: value.length }] };
      for (const p of parts) hits.push({ type: c.type, label: c.label, action, index: index + p.at, length: p.length, priority });
      if (end > re.lastIndex) re.lastIndex = end;
    }
  });
  for (const { term, action = "block" } of terms) {
    if (!term?.trim()) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term.trim())}(?![\\p{L}\\p{N}])`, "giu");
    for (let m; (m = re.exec(text)); ) hits.push({ type: "term", label: "confidential term from your list", action: action === "warn" ? "warn" : "block", index: m.index, length: m[0].length, priority: CHECKS.length });
  }
  // Overlaps: a map of the characters already taken, so the cost grows with the text, not with the findings².
  const taken = new Uint8Array(text.length + 1), kept = [];
  for (const h of hits.sort((a, b) => a.priority - b.priority || a.index - b.index)) {
    let free = true;
    for (let i = h.index; i < h.index + Math.max(h.length, 1) && free; i++) if (taken[i]) free = false;
    if (!free) continue;
    taken.fill(1, h.index, h.index + Math.max(h.length, 1));
    kept.push(h);
  }
  const at = positions(text);
  return kept.sort((a, b) => a.index - b.index).map(({ priority, ...h }) => ({ ...h, ...at(h.index) }));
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
// The only thing kept on disk for a pending code: a slow, salted hash of the code and the message together.
// Neither can be read back from it, and guessing either one (a short message with a DNI, or the code) costs
// a slow hash per guess, with both unknown at once.
const MAX_CODES = 5;
const verifier = (salt, code, text) => scryptSync(`${code}\0${normalize(text)}`, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex");
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Decides on one message. `state` holds the pending allow codes (each a salted hash of the message it was
// issued for, never the message); `rand()` gives fresh random strings. Returns the new state to keep.
//   pass     nothing to block (warnings may still be in `findings`)
//   block    something to block: `code` lets the user send this exact message once, within ALLOW_TTL_MS.
//            A message too long to check has no code and no redacted copy (`redacted` is undefined).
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
    const hit = codes.find((c) => same(c.verifier, verifier(c.salt, allow[1], body)));
    if (hit) return { verdict: "allowed", findings, state: { ...state, codes: codes.filter((c) => c !== hit) } };
  }
  const code = rand().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8).padEnd(6, "0");
  const salt = rand();
  return { verdict: "block", findings, code, redacted: redact(body, findings),
    state: { ...state, codes: [...codes, { salt, verifier: verifier(salt, code, body), expires: now + ALLOW_TTL_MS }].slice(-MAX_CODES) } };
};
