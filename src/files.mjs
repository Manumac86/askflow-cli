// The Preparer's guard on credential files. The Preparer may read the project, but never a file that holds
// credentials, and that covers searching too: Grep returns the lines it matches, so a search over a folder
// with a .env in it would hand back its contents; Glob would list where the credentials are.
// Pure: listing a folder comes in as a callback.

// Matched without regard to case: macOS and Windows open «.ENV» as «.env».
const NAMES = [
  /^\.env$/, /^\.env\.(?!example$|sample$|template$|dist$|defaults$)[^/]+$/, /^.+\.env$/,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg|tfvars|tfstate)$/, /\.tfstate\.backup$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?!\.pub$)/,
  /^\.(?:npmrc|pypirc|netrc|git-credentials|pgpass|htpasswd|dockercfg|s3cfg|boto|my\.cnf)$/, /^_netrc$/,
  /^credentials(?:\.[a-z]+)?$/, /^client_secret.*\.json$/, /^service[-_]?account.*\.json$/,
  /^secrets?(?:\.[a-z]+)+$/, /^\.secrets?$/, /^master\.key$/, /^auth\.json$/,
].map((re) => new RegExp(re.source, "i"));
const DIRS = [/(?:^|\/)\.ssh\//, /(?:^|\/)\.aws\//, /(?:^|\/)\.gnupg\//, /(?:^|\/)\.docker\/config\.json$/, /(?:^|\/)\.kube\/config$/,
  /(?:^|\/)\.config\/gcloud\//, /(?:^|\/)\.azure\//].map((re) => new RegExp(re.source, "i"));

export const isCredential = (path) => {
  const p = String(path ?? "").replace(/\\/g, "/");
  const name = p.split("/").filter(Boolean).at(-1) ?? "";
  return NAMES.some((re) => re.test(name)) || DIRS.some((re) => re.test(p));
};

// Names a Glob pattern is tried against: one of each kind NAMES and DIRS describe, in lower and upper case.
// Glob only lists names, so this is enough there; Grep, which reads contents, checks the real files instead.
const SAMPLES = [".env", ".env.local", ".env.production", "prod.env", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
  ...["pem", "key", "p12", "pfx", "jks", "keystore", "kdbx", "ppk", "asc", "gpg", "tfvars", "tfstate"].map((x) => `file.${x}`), "terraform.tfstate.backup",
  ...["npmrc", "pypirc", "netrc", "git-credentials", "pgpass", "htpasswd", "dockercfg", "s3cfg", "boto", "my.cnf"].map((x) => `.${x}`), "_netrc",
  "credentials", "credentials.json", "client_secret_1.json", "service-account.json", "secrets.yml", "secrets.toml", "secret.json", ".secret", ".secrets",
  "master.key", "auth.json", ".ssh/config", ".aws/credentials", ".gnupg/pubring.kbx", ".docker/config.json", ".kube/config", ".config/gcloud/creds.json", ".azure/token"]
  .flatMap((x) => [x, x.toUpperCase()]);

// A glob (*, **, ?, [..], {a,b}) → a RegExp over a path relative to the search root.
export const globToRegExp = (glob) => {
  let re = "", i = 0;
  const g = String(glob);
  while (i < g.length) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") { re += g[i + 2] === "/" ? "(?:.*/)?" : ".*"; i += g[i + 2] === "/" ? 3 : 2; continue; }
      re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") { const end = g.indexOf("}", i); if (end > i) { re += `(?:${g.slice(i + 1, end).split(",").map((x) => globToRegExp(x).source.slice(1, -1)).join("|")})`; i = end + 1; continue; } re += "\\{"; }
    else if (c === "[") { const end = g.indexOf("]", i); if (end > i) { re += `[${g.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`; i = end + 1; continue; } re += "\\["; }
    else re += /[.+^$()|\\]/.test(c) ? `\\${c}` : c;
    i++;
  }
  return new RegExp(`^${re}$`);
};
// ripgrep and Claude Code's Glob match a pattern without a slash against the file name at any depth.
// Without regard to case, as the file systems that ignore it would open the file anyway.
const matches = (glob, rel) => {
  const re = new RegExp(globToRegExp(glob).source, "i");
  return glob.includes("/") ? re.test(rel) || re.test(rel.split("/").slice(-2).join("/")) : re.test(rel.split("/").at(-1));
};
export const globReachesCredentials = (glob) => !glob || /^!/.test(glob) || SAMPLES.some((s) => matches(glob, s));

// Grep's `type` filter (ripgrep's file types), for the few types a credential file could have.
// An unknown type is taken to let everything through, so it never hides a credential file from the check.
const TYPE_EXT = {
  js: /\.(?:js|mjs|cjs|jsx)$/, ts: /\.(?:ts|tsx|mts|cts)$/, py: /\.pyi?$/, go: /\.go$/, rust: /\.rs$/, java: /\.java$/,
  kotlin: /\.kts?$/, swift: /\.swift$/, rb: /\.rb$/, php: /\.php$/, c: /\.[ch]$/, cpp: /\.(?:[ch]pp|cc|hh|cxx)$/, css: /\.(?:css|scss|sass|less)$/,
  html: /\.html?$/, md: /\.(?:md|markdown)$/, json: /\.json$/, yaml: /\.ya?ml$/, toml: /\.toml$/, sh: /\.(?:sh|bash|zsh)$/, sql: /\.sql$/,
};
const typeAllows = (type, name) => !type || !TYPE_EXT[type] || new RegExp(TYPE_EXT[type].source, "i").test(name);

const deny = (why) => ({ allow: false, reason: `askflow: ${why} The Preparer never reads credential files (.env, keys, tokens, cloud credentials). Leave it out and say in <context> that it exists, if that matters.` });
const ALLOW = { allow: true };

// tool: "Read" | "Grep" | "Glob"; input: the tool's input as the agent sends it.
// list(dir) → every file under dir, each a relative path or { path, target } for a link (target: where it
//   points), or null when there are too many to check in time.
// real(path) → where a path really points (links resolved), or the path itself.
export const checkToolUse = (tool, input = {}, { list = () => [], real = (p) => p } = {}) => {
  const credentialAt = (p) => isCredential(p) || isCredential(real(p)) || isCredential(`${real(p)}/`);
  if (tool === "Read") return credentialAt(input.file_path) ? deny(`${input.file_path} is a credential file, or points to one.`) : ALLOW;
  if (tool === "Glob") {
    if (input.path && (isCredential(`${input.path}/`) || credentialAt(input.path))) return deny(`${input.path} is, or points to, a credential location.`);
    return globReachesCredentials(input.pattern) ? deny(`the pattern «${input.pattern}» can match credential files.`) : ALLOW;
  }
  if (tool === "Grep") {
    const path = input.path ?? ".";
    if (credentialAt(path) || isCredential(`${path}/`)) return deny(`${path} is, or is in, a credential location.`);
    // Always the real files: a filter is checked against them, never assumed to keep credentials out.
    const files = list(path);
    if (files === null) return deny(`the search covers too many files to check for credential files in time. Narrow it with «path».`);
    const inGlob = (f) => !input.glob || (input.glob.startsWith("!") ? !matches(input.glob.slice(1), f) : matches(input.glob, f));
    const hit = files.map((f) => (typeof f === "string" ? { path: f } : f))
      .filter((f) => (isCredential(f.path) || (f.target && isCredential(f.target))) && inGlob(f.path) && (!input.type || typeAllows(input.type, f.path.split("/").at(-1))))
      .map((f) => f.path);
    if (!hit.length) return ALLOW;
    return deny(`the search would read ${hit.length} credential file(s) under ${path} (${hit.slice(0, 3).join(", ")}${hit.length > 3 ? ", …" : ""}). Narrow it with «path» or with a «glob» such as "*.ts".`);
  }
  return deny(`the Preparer may only use Read, Grep and Glob, not ${tool}.`);
};
