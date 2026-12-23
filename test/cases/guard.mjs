// Reusable cases for the security check. `spec` is the number of the case in the gate 0 case list, when it
// comes from there. Every prompt is a function so its made-up secrets are built only when the case runs.
import { SECRETS, chars } from "../fixtures/secrets.mjs";

const hex = (n) => chars(n, "0123456789abcdef");
const digits = (n) => chars(n, "0123456789");

export const GUARD_CASES = [
  { id: "pasted-log-with-token", spec: 22, expect: "block", types: ["github"],
    prompt: () => `This is failing, see the log:\n2026-12-01 10:02:11 INFO starting worker\n2026-12-01 10:02:12 DEBUG auth header token=${SECRETS.github()}\n2026-12-01 10:02:12 ERROR 401` },
  { id: "commit-id", spec: 23, expect: "pass", prompt: () => `Revert ${hex(40)} and cherry-pick ${hex(7)}` },
  { id: "long-order-number", spec: 23, expect: "pass", prompt: () => `Order 2024${digits(12)} was charged twice` },
  { id: "uuid", expect: "pass", prompt: () => `The row ${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)} is missing` },
  { id: "version-and-date", expect: "pass", prompt: () => "Upgrade to 2.1.295 before 2026-12-31 and rerun the 10:30 job" },
  { id: "placeholder-connection", expect: "pass", prompt: () => "Use postgres://user:password@localhost:5432/app in the example" },
  { id: "password-word", expect: "pass", prompt: () => "The password: field must be required and the token: field optional" },
  { id: "plain-request", expect: "pass", prompt: () => "arregla el login" },
  { id: "identifier-after-token", expect: "pass", prompt: () => "Rename the token: expires_in_seconds_value field" },
  { id: "hex-key-after-token", expect: "block", types: ["keyword"], prompt: () => `token=${hex(40)}` },
  { id: "email", expect: "warn", types: ["email"], prompt: () => "Send the summary to sam.lee@example.com tomorrow" },
  { id: "phone", expect: "warn", types: ["phone"], prompt: () => "Call the client back at +34 612 34 56 78" },
  ...Object.keys(SECRETS).map((type) => ({ id: `secret-${type}`, expect: "block", types: [type.replace(/Pat$|Spaced$/, "")],
    prompt: () => `Here it is: ${SECRETS[type]()} — please check why it fails` })),
];

// Values made of words after a keyword are names, paths or placeholders, not keys (found in review).
GUARD_CASES.push(...["cache key: user-profile-v2-2026", "sort key: created_at_desc_2024", "the primary key: order_line_items_v3",
  "idempotency key: checkout-session-20261223", "api_key: sk-REPLACE_ME_123456789", "secret: projects/my-app-123/secrets/db-pass/versions/2",
  "cache key: UserProfileCache2026"].map((p, i) => ({ id: `wordy-value-${i + 1}`, expect: "pass", prompt: () => p })));
GUARD_CASES.push({ id: "passphrase-after-password", expect: "block", types: ["keyword"], prompt: () => "password: correct-horse-battery-staple-9" },
  { id: "lowercase-random-key", expect: "block", types: ["keyword"], prompt: () => "Mailgun key: key-3ax6xnjp29jd6fds4gc373sgvjxteol0" });
