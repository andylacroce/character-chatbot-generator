// Rejects Claude session links and `Claude-Session:` trailers.
// Local: commit-msg hook passes the message file. CI: reads PR_TITLE, PR_BODY
// and the commit messages in origin/$BASE_REF..HEAD from the environment.
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");

// Built from pieces so this file never matches itself.
const banned = [
  new RegExp("claude" + "\\.ai/code/session", "i"),
  new RegExp("^Claude-" + "Session:", "im"),
];

const [file] = process.argv.slice(2);
const texts = file
  ? [readFileSync(file, "utf8")]
  : [
      process.env.PR_TITLE ?? "",
      process.env.PR_BODY ?? "",
      execFileSync(
        "git",
        ["log", `origin/${process.env.BASE_REF ?? "main"}..HEAD`, "--format=%B"],
        { encoding: "utf8" },
      ),
    ];

if (texts.some((t) => banned.some((re) => re.test(t)))) {
  console.error("Rejected: remove the Claude session link / session trailer from the message.");
  process.exit(1);
}
