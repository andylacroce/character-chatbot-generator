// Fails fast (never installs) when local tooling is stale. First step of `npm run ci`.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function problems(root = process.cwd()) {
  const out = [];
  const lock = path.join(root, "package-lock.json");
  const installed = path.join(root, "node_modules", ".package-lock.json");
  if (!fs.existsSync(installed) || fs.statSync(lock).mtimeMs > fs.statSync(installed).mtimeMs) {
    out.push("node_modules is out of date: run `npm ci`");
  }
  try {
    const manifest = require(path.join(root, "node_modules", "playwright-core", "browsers.json"));
    const rev = manifest.browsers.find((b) => b.name === "chromium").revision;
    const cache =
      process.env.PLAYWRIGHT_BROWSERS_PATH ||
      (process.platform === "win32"
        ? path.join(process.env.LOCALAPPDATA || "", "ms-playwright")
        : process.platform === "darwin"
          ? path.join(os.homedir(), "Library", "Caches", "ms-playwright")
          : path.join(os.homedir(), ".cache", "ms-playwright"));
    if (!fs.existsSync(path.join(cache, `chromium-${rev}`))) {
      out.push("Playwright Chromium missing: run `npx playwright install chromium`");
    }
  } catch {
    // playwright-core absent: covered by the node_modules check above
  }
  return out;
}

module.exports = { problems };

if (require.main === module) {
  const found = problems();
  if (found.length) {
    console.error(`Preflight failed:\n- ${found.join("\n- ")}`);
    process.exit(1);
  }
}
