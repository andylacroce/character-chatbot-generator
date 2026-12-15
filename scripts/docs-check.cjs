// Docs drift check: env vars, relative links, backticked repo paths, npm script names.
const fs = require("node:fs");
const path = require("node:path");

// Env vars that are runtime/test internals, not user configuration.
const ALLOW_ENV = /^(NODE_ENV|CI|JEST_WORKER_ID|VERCEL(_.*)?)$/;
// Backticked paths that are gitignored build outputs.
const SKIP_PATH =
  /(\.generated\.|^(public\/openapi\.json|docs-generated\/|\.next\/|coverage\/|node_modules\/))/;
const ROOTS = [
  "src",
  "docs",
  "scripts",
  "tests",
  "config",
  "apps",
  "packages",
  "public",
  "prisma",
  ".github",
];

function walk(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (ext.test(e.name)) out.push(p);
  }
  return out;
}

function problems(root = process.cwd()) {
  const out = [];
  const read = (p) => fs.readFileSync(p, "utf8");
  const rel = (p) => path.relative(root, p).replace(/\\/g, "/");

  const docs = ["README.md", "CLAUDE.md", "AGENTS.md"]
    .map((f) => path.join(root, f))
    .filter(fs.existsSync)
    .concat(walk(path.join(root, "docs"), /\.md$/));

  // 1. env vars used in src/ are documented
  const documented = ["docs/configuration.md", ".env.example"]
    .map((f) => path.join(root, f))
    .filter(fs.existsSync)
    .map(read)
    .join("\n");
  const used = new Set();
  for (const f of walk(path.join(root, "src"), /\.(ts|tsx|js|cjs|mjs)$/)) {
    for (const m of read(f).matchAll(/\benv(?:\.|\[["'])([A-Z][A-Z0-9_]*)/g)) used.add(m[1]);
  }
  for (const name of [...used].sort()) {
    if (!ALLOW_ENV.test(name) && !documented.includes(name)) {
      out.push(`env var ${name} is used in src/ but not in docs/configuration.md or .env.example`);
    }
  }

  const scripts = JSON.parse(read(path.join(root, "package.json"))).scripts || {};
  for (const doc of docs) {
    const text = read(doc);
    const from = path.dirname(doc);
    // 2. relative markdown links
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1].split("#")[0];
      if (!target || /^([a-z]+:|\/\/|\/)/i.test(target)) continue;
      if (!fs.existsSync(path.resolve(from, decodeURIComponent(target)))) {
        out.push(`${rel(doc)}: broken link ${m[1]}`);
      }
    }
    // 3. backticked repo paths
    for (const m of text.matchAll(/`([^`\s]+)`/g)) {
      const p = m[1].replace(/[.,:;]+$/, "");
      const top = p.split("/")[0];
      if (!p.includes("/") || !ROOTS.includes(top)) continue;
      if (/[*<>{}[\]$:]|\.\.\./.test(p) || SKIP_PATH.test(p)) continue;
      if (!fs.existsSync(path.join(root, p))) out.push(`${rel(doc)}: missing path ${p}`);
    }
    // 4. npm run names
    for (const m of text.matchAll(/npm run ([a-z][\w:-]*)/g)) {
      if (!(m[1] in scripts)) out.push(`${rel(doc)}: unknown npm script ${m[1]}`);
    }
  }
  return out;
}

module.exports = { problems };

if (require.main === module) {
  const found = problems();
  if (found.length) {
    console.error(`docs:check failed:\n- ${found.join("\n- ")}`);
    process.exit(1);
  }
}
