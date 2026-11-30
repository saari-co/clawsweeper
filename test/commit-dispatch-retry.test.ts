import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

import { main } from "../dist/commit-sweeper.js";

const tmpPrefix = join(tmpdir(), "clawsweeper-commit-dispatch-retry-test-");

function fakeGh(root: string, body: string): string {
  const scriptPath = join(root, "gh.cjs");
  writeFileSync(scriptPath, body);
  if (process.platform === "win32") {
    const commandPath = join(root, "gh.cmd");
    writeFileSync(commandPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
    return commandPath;
  }
  const commandPath = join(root, "gh");
  writeFileSync(commandPath, `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  return commandPath;
}

function writeFinding(root: string, sha: string): string {
  const artifactDir = join(root, "artifacts");
  const reportDir = join(artifactDir, "saari-co-clawsweeper", "commits");
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(
    join(reportDir, `${sha}.md`),
    `---
sha: ${sha}
repository: saari-co/clawsweeper
result: findings
highest_severity: high
check_conclusion: failure
---
# Commit
Found a bug.
`,
  );
  return artifactDir;
}

async function dispatchOnce(mode: "workflow_dispatch" | "repository_dispatch"): Promise<{
  calls: string[];
  elapsedMs: number;
}> {
  const root = mkdtempSync(tmpPrefix);
  const sha = mode === "workflow_dispatch" ? "b".repeat(40) : "c".repeat(40);
  const artifactDir = writeFinding(root, sha);
  const callsPath = join(root, "calls.log");
  const binDir = join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  fakeGh(
    binDir,
    `const fs = require("node:fs");
fs.appendFileSync(process.env.CALLS_PATH, process.argv.slice(2).join(" ") + "\\n");
console.error("request timed out");
process.exit(1);
`,
  );
  const previousPath = process.env.PATH;
  const previousCalls = process.env.CALLS_PATH;
  process.env.PATH = `${binDir}${delimiter}${previousPath ?? ""}`;
  process.env.CALLS_PATH = callsPath;
  const started = Date.now();
  try {
    await assert.rejects(
      async () => {
        main([
          "dispatch-findings",
          "--artifact-dir",
          artifactDir,
          "--repair-repo",
          "saari-co/clawsweeper",
          "--report-repo",
          "saari-co/clawsweeper",
          "--dispatch-mode",
          mode,
        ]);
      },
      /timed out|failed to dispatch/,
    );
    return {
      calls: readFileSync(callsPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean),
      elapsedMs: Date.now() - started,
    };
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousCalls === undefined) delete process.env.CALLS_PATH;
    else process.env.CALLS_PATH = previousCalls;
    rmSync(root, { recursive: true, force: true });
  }
}

test("commit finding workflow dispatch does not retry an ambiguous timeout", async () => {
  const result = await dispatchOnce("workflow_dispatch");
  assert.equal(result.calls.length, 1, result.calls.join("\n"));
  assert.match(result.calls[0] ?? "", /^workflow run /);
  assert.ok(result.elapsedMs < 3_000, `ambiguous dispatch waited ${result.elapsedMs}ms`);
});

test("commit finding repository dispatch does not retry an ambiguous timeout", async () => {
  const result = await dispatchOnce("repository_dispatch");
  assert.equal(result.calls.length, 1, result.calls.join("\n"));
  assert.match(result.calls[0] ?? "", /--method POST/);
  assert.ok(result.elapsedMs < 3_000, `ambiguous dispatch waited ${result.elapsedMs}ms`);
});
