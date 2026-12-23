// Made-up secrets and personal data for the tests. Every value is built when the tests run, from pieces
// and a fixed seed, so the repository holds nothing that looks like a real key. None of them is real.

let seed = 7;
const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
// The high bits: the low bits of this generator repeat with a short period.
export const chars = (n, alphabet = ALNUM) => Array.from({ length: n }, () => alphabet[(next() >>> 15) % alphabet.length]).join("");
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const luhnDigit = (body) => {
  let sum = 0;
  [...body].reverse().forEach((d, i) => { let n = Number(d); if (i % 2 === 0) { n *= 2; if (n > 9) n -= 9; } sum += n; });
  return String((10 - (sum % 10)) % 10);
};
export const card = (prefix, length = 16) => { const body = prefix + chars(length - prefix.length - 1, "0123456789"); return body + luhnDigit(body); };

const mod97 = (s) => [...s].reduce((r, c) => (r * 10 + Number(c)) % 97, 0);
const ibanNumber = (s) => [...s].map((c) => (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c)).join("");
export const iban = (country = "ES", bbanLength = 20) => {
  const bban = chars(bbanLength, "0123456789");
  const check = String(98 - mod97(ibanNumber(bban + country + "00"))).padStart(2, "0");
  return country + check + bban;
};
export const spaced = (s) => s.replace(/(.{4})(?=.)/g, "$1 ");

const LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";
export const dni = () => { const n = chars(8, "0123456789"); return n + LETTERS[Number(n) % 23]; };
export const nie = () => { const k = "XYZ"[(next() >>> 15) % 3]; const n = chars(7, "0123456789"); return k + n + LETTERS[Number("XYZ".indexOf(k) + n) % 23]; };

// Each secret, keyed by the type the check reports.
export const SECRETS = {
  github: () => ["gh", "p_"].join("") + chars(36),
  githubPat: () => ["github", "_pat_"].join("") + chars(22) + "_" + chars(59),
  aws: () => ["AK", "IA"].join("") + chars(16, UPPER),
  slack: () => ["xo", "xb-"].join("") + chars(11, "0123456789") + "-" + chars(24),
  stripe: () => ["sk", "_live_"].join("") + chars(24),
  google: () => ["AI", "za"].join("") + chars(35),
  anthropic: () => ["sk", "-ant-", "api03-"].join("") + chars(80),
  openai: () => ["sk", "-proj-"].join("") + chars(48),
  npm: () => ["np", "m_"].join("") + chars(36),
  jwt: () => ["ey", "J"].join("") + chars(20) + ".ey" + "J" + chars(30) + "." + chars(43),
  privateKey: () => ["-----BEGIN ", "RSA PRIVATE", " KEY-----"].join("") + "\n" + chars(64) + "\n-----END RSA PRIVATE KEY-----",
  connection: () => ["postgres", "://app:"].join("") + chars(18) + "@db.internal:5432/app",
  keyword: () => ["api", "_key"].join("") + " = " + chars(32),
  bearer: () => "Authorization: Bearer " + chars(40),
  dni,
  nie,
  iban: () => iban("ES"),
  ibanSpaced: () => spaced(iban("DE", 18)),
  card: () => card("4"),
  cardSpaced: () => card("51").replace(/(\d{4})(?=\d)/g, "$1 "),
};
