/** @jest-environment node */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { problems } = require("../../scripts/preflight.cjs");

function fixture(opts: { fresh: boolean; chromium: boolean }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pf-"));
  const write = (p: string, body: string, mtime: number) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
    fs.utimesSync(p, mtime, mtime);
  };
  write(path.join(root, "package-lock.json"), "{}", 100);
  write(path.join(root, "node_modules", ".package-lock.json"), "{}", opts.fresh ? 200 : 50);
  write(
    path.join(root, "node_modules", "playwright-core", "browsers.json"),
    JSON.stringify({ browsers: [{ name: "chromium", revision: "9999" }] }),
    200,
  );
  const cache = path.join(root, "cache");
  fs.mkdirSync(opts.chromium ? path.join(cache, "chromium-9999") : cache, { recursive: true });
  process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
  return root;
}

describe("preflight problems()", () => {
  afterEach(() => {
    delete process.env.PLAYWRIGHT_BROWSERS_PATH;
  });

  it("flags stale node_modules and a missing Chromium", () => {
    const found: string[] = problems(fixture({ fresh: false, chromium: false }));
    expect(found).toEqual([
      "node_modules is out of date: run `npm ci`",
      "Playwright Chromium missing: run `npx playwright install chromium`",
    ]);
  });

  it("passes when node_modules is newer than the lockfile and Chromium exists", () => {
    expect(problems(fixture({ fresh: true, chromium: true }))).toEqual([]);
  });
});
