import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { automergeShepherdReadiness } from "../dist/repair/automerge-shepherd.js";
import { runCommand } from "../dist/repair/command-runner.js";

const HEAD_SHA = "abc123";
const PASS_COMMENT = {
  user: { login: "clawsweeper[bot]" },
  body: "<!-- clawsweeper-verdict:pass item=1 sha=abc123 confidence=high -->",
};

function readyView(statusCheckRollup: Record<string, string>[], mergeable: unknown = "MERGEABLE") {
  return {
    state: "OPEN",
    headRefOid: HEAD_SHA,
    mergeable,
    mergeStateStatus: "CLEAN",
    statusCheckRollup,
  };
}

test("automerge shepherd blocks a failing commit status instead of reporting ready", () => {
  assert.equal(
    automergeShepherdReadiness({
      view: readyView([{ context: "ci/legacy", state: "FAILURE" }]),
      comments: [PASS_COMMENT],
      headSha: HEAD_SHA,
    }).status,
    "blocked",
  );
});

test("automerge shepherd waits for a pending commit status", () => {
  assert.equal(
    automergeShepherdReadiness({
      view: readyView([{ context: "ci/legacy", state: "PENDING" }]),
      comments: [PASS_COMMENT],
      headSha: HEAD_SHA,
    }).status,
    "waiting",
  );
});

test("automerge shepherd blocks a cancelled check run", () => {
  assert.equal(
    automergeShepherdReadiness({
      view: readyView([{ name: "build", status: "COMPLETED", conclusion: "CANCELLED" }]),
      comments: [PASS_COMMENT],
      headSha: HEAD_SHA,
    }).status,
    "blocked",
  );
});

test("automerge shepherd follows the newest run when an older check was cancelled", () => {
  assert.equal(
    automergeShepherdReadiness({
      view: readyView([
        {
          name: "build",
          status: "COMPLETED",
          conclusion: "CANCELLED",
          completedAt: "2026-05-01T00:00:00Z",
        },
        {
          name: "build",
          status: "COMPLETED",
          conclusion: "SUCCESS",
          completedAt: "2026-05-01T00:05:00Z",
        },
      ]),
      comments: [PASS_COMMENT],
      headSha: HEAD_SHA,
    }).status,
    "ready",
  );
});

test("automerge shepherd waits while mergeability is still unknown", () => {
  const missing = automergeShepherdReadiness({
    view: readyView([{ name: "check", status: "COMPLETED", conclusion: "SUCCESS" }], null),
    comments: [PASS_COMMENT],
    headSha: HEAD_SHA,
  });
  assert.equal(missing.status, "waiting");
  assert.match(missing.reason, /mergeable state is unknown/);

  const blankState = automergeShepherdReadiness({
    view: {
      ...readyView([{ name: "check", status: "COMPLETED", conclusion: "SUCCESS" }]),
      mergeStateStatus: "",
    },
    comments: [PASS_COMMENT],
    headSha: HEAD_SHA,
  });
  assert.equal(blankState.status, "waiting");
  assert.match(blankState.reason, /merge state status is unknown/);
});

test("runCommand reaps descendant processes after a timeout", () => {
  const root = mkdtempSync(join(tmpdir(), "clawsweeper-slice-e-"));
  const pidFile = join(root, "grandchild.pid");
  const parent = join(root, "parent.js");
  writeFileSync(
    parent,
    [
      'const { spawn } = require("node:child_process");',
      'const { writeFileSync } = require("node:fs");',
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "writeFileSync(process.argv[2], String(child.pid));",
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  let grandchildPid = 0;
  try {
    assert.throws(
      () => runCommand(process.execPath, [parent, pidFile], { timeoutMs: 1500 }),
      /command timed out after 1500ms/,
    );
    grandchildPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.equal(Number.isInteger(grandchildPid) && grandchildPid > 0, true);
    assert.equal(waitUntilExited(grandchildPid), false);
  } finally {
    if (grandchildPid > 0 && processAlive(grandchildPid)) {
      try {
        process.kill(grandchildPid, "SIGKILL");
      } catch {
        // The assertion already recorded that reaping failed.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

function waitUntilExited(pid: number): boolean {
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return processAlive(pid);
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    return code !== "ESRCH";
  }
}
