/** @jest-environment node */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { problems } = require("../../scripts/docs-check.cjs");

function fixture(readme: string, src = "const a = process.env.MY_VAR;") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dc-"));
  const write = (p: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), body);
  };
  write("package.json", JSON.stringify({ scripts: { build: "x" } }));
  write("src/a.ts", src);
  write("docs/configuration.md", "`MY_VAR` documented");
  write("README.md", readme);
  return root;
}

describe("docs-check problems()", () => {
  it("passes when docs match the repo", () => {
    expect(
      problems(fixture("See [cfg](docs/configuration.md), `src/a.ts`, `npm run build`.")),
    ).toEqual([]);
  });

  it("flags broken links, missing paths and unknown scripts", () => {
    const out = problems(fixture("[x](docs/nope.md) `src/gone.ts` `npm run nope`"));
    expect(out).toHaveLength(3);
  });

  it("flags undocumented env vars but allows internal ones", () => {
    const out = problems(
      fixture("ok", "process.env.SECRET_X; process.env.NODE_ENV; process.env.VERCEL_ENV;"),
    );
    expect(out).toEqual([expect.stringContaining("SECRET_X")]);
  });
});
