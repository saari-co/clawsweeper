import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { publishCheckFromReport } from "../dist/commit-checks.js";

const tmpPrefix = join(tmpdir(), "clawsweeper-commit-checks-test-");

test("publishing a check does not create a new run when listing existing runs fails", async () => {
  const root = mkdtempSync(tmpPrefix);
  const callsPath = join(root, "calls.log");
  const scriptPath = join(root, "gh.js");
  const reportPath = join(root, "report.md");
  const sha = "a".repeat(40);
  const previous = {
    GH_BIN: process.env.GH_BIN,
    GH_BIN_ARGS: process.env.GH_BIN_ARGS,
    CALLS_PATH: process.env.CALLS_PATH,
  };
  writeFileSync(
    scriptPath,
    `const fs = require("node:fs");
fs.appendFileSync(process.env.CALLS_PATH, process.argv.slice(2).join(" ") + "\\n");
if (process.argv.some((arg) => arg.includes("check-runs?"))) {
  console.error("HTTP 502: Bad Gateway");
  process.exit(1);
}
process.exit(0);
`,
  );
  writeFileSync(
    reportPath,
    `---
sha: ${sha}
result: findings
highest_severity: high
check_conclusion: failure
---
# Commit
Found a bug.
`,
  );
  process.env.GH_BIN = process.execPath;
  process.env.GH_BIN_ARGS = JSON.stringify([scriptPath]);
  process.env.CALLS_PATH = callsPath;

  try {
    let thrown: unknown;
    try {
      publishCheckFromReport({
        targetRepo: "saari-co/clawsweeper",
        reportRepo: "saari-co/clawsweeper",
        reportPath,
        reportRelativePath: `records/clawsweeper/commits/${sha}.md`,
        sha,
        checkName: "ClawSweeper Commit Review",
      });
    } catch (error) {
      thrown = error;
    }
    const calls = readFileSync(callsPath, "utf8");
    assert.equal(calls.includes("--method POST"), false, calls);
    assert.match(calls, /check-runs\?/);
    assert.match(String(thrown instanceof Error ? thrown.message : thrown), /502|Bad Gateway|Command failed/);
  } finally {
    if (previous.GH_BIN === undefined) delete process.env.GH_BIN;
    else process.env.GH_BIN = previous.GH_BIN;
    if (previous.GH_BIN_ARGS === undefined) delete process.env.GH_BIN_ARGS;
    else process.env.GH_BIN_ARGS = previous.GH_BIN_ARGS;
    if (previous.CALLS_PATH === undefined) delete process.env.CALLS_PATH;
    else process.env.CALLS_PATH = previous.CALLS_PATH;
    rmSync(root, { recursive: true, force: true });
  }
});
