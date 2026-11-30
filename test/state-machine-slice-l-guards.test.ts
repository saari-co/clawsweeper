import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { codexEnv } from "../dist/codex-env.js";
import { readCommentRouterConfig } from "../dist/repair/config.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("codex subprocess env strips GitHub Enterprise token aliases", () => {
  const originalEnv = { ...process.env };
  try {
    process.env.GH_TOKEN = "ambient-github";
    process.env.GITHUB_TOKEN = "ambient-actions";
    process.env.GH_ENTERPRISE_TOKEN = "enterprise-server";
    process.env.GITHUB_ENTERPRISE_TOKEN = "enterprise-server-alias";

    const env = codexEnv({ ghToken: "explicit-read" });

    assert.equal(env.GH_TOKEN, "explicit-read");
    assert.equal(env.GITHUB_TOKEN, undefined);
    assert.equal(env.GH_ENTERPRISE_TOKEN, undefined);
    assert.equal(env.GITHUB_ENTERPRISE_TOKEN, undefined);
  } finally {
    process.env = originalEnv;
  }
});

test("comment router treats false execute strings as dry-run", () => {
  const originalForce = process.env.CLAWSWEEPER_COMMENT_FORCE_REPROCESS;
  delete process.env.CLAWSWEEPER_COMMENT_FORCE_REPROCESS;
  try {
    const disabled = routerConfig({
      execute: "false",
      "force-reprocess": "false",
      "wait-for-capacity": "0",
      "write-report": "no",
    });
    assert.equal(disabled.execute, false);
    assert.equal(disabled.forceReprocess, false);
    assert.equal(disabled.waitForCapacity, false);
    assert.equal(disabled.writeReport, false);

    const enabled = routerConfig({ execute: true });
    assert.equal(enabled.execute, true);
    assert.equal(enabled.writeReport, true);

    const explicit = routerConfig({ execute: "true", "force-reprocess": "yes" });
    assert.equal(explicit.execute, true);
    assert.equal(explicit.forceReprocess, true);
  } finally {
    if (originalForce === undefined) delete process.env.CLAWSWEEPER_COMMENT_FORCE_REPROCESS;
    else process.env.CLAWSWEEPER_COMMENT_FORCE_REPROCESS = originalForce;
  }
});

test("replacement label cleanup does not remove labels for --execute false", () => {
  const directory = mkdtempSync(join(tmpdir(), "clawsweeper-slice-l-"));
  const logPath = join(directory, "gh.log");
  const reportPath = join(directory, "report.json");
  const ghPath = join(directory, "gh");
  writeFileSync(
    ghPath,
    `#!/bin/sh
printf '%s\\n' "$*" >> ${shellQuote(logPath)}
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then
  printf '%s\\n' '[{"number":7,"title":"replacement","url":"https://github.com/openclaw/openclaw/pull/7","author":{"login":"app/clawsweeper"},"headRefName":"clawsweeper/fix-labels","labels":[{"name":"stale"},{"name":"close:duplicate"},{"name":"bug"}]}]'
  exit 0
fi
exit 0
`,
  );
  chmodSync(ghPath, 0o755);
  const env = { ...process.env, GH_BIN: ghPath, CLAWSWEEPER_ALLOW_EXECUTE: "1" };
  try {
    const result = spawnSync(
      process.execPath,
      [
        "dist/repair/cleanup-replacement-labels.js",
        "--repo",
        "openclaw/openclaw",
        "--execute",
        "false",
        "--report",
        reportPath,
      ],
      { cwd: repoRoot, env, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout) as {
      execute: boolean;
      totals: { labels_removed: number; open_replacement_prs: number };
    };
    const ghLog = readFileSync(logPath, "utf8");
    assert.equal(report.execute, false);
    assert.equal(report.totals.open_replacement_prs, 1);
    assert.equal(report.totals.labels_removed, 0);
    assert.equal(ghLog.includes("pr edit"), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function routerConfig(overrides: Record<string, string | boolean>) {
  return readCommentRouterConfig({
    repo: "openclaw/example",
    "repair-repo": "openclaw/clawsweeper",
    "review-repo": "openclaw/clawsweeper",
    ...overrides,
  });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
