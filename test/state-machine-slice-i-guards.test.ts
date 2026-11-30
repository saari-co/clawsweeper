import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { trailingHtmlComments } from "../dist/review-comment-markers.js";
import { hasSecuritySignalText } from "../dist/repair/security-signals.js";
import {
  canSkipInternalCodexReviewForRepairDelta,
  repairDeltaValidationPlan,
} from "../dist/repair/target-validation.js";
import { stableJson } from "../dist/stable-json.js";
import type { SpamScanComment } from "../dist/repair/spam-scanner-core.js";

const UPDATED_AT = "2026-01-01T00:00:00Z";

test("stableJson orders object keys by code point when localeCompare ties", () => {
  const composed = "a\u0301";
  const precomposed = "\u00e1";
  assert.equal(composed.localeCompare(precomposed), 0);
  assert.notEqual(composed, precomposed);
  const forward = stableJson({ [composed]: 1, [precomposed]: 2 });
  const backward = stableJson({ [precomposed]: 2, [composed]: 1 });
  assert.equal(forward, backward);
  assert.equal(forward, stableJson({ [composed]: 1, [precomposed]: 2 }));
});

test("trailing html comments stop when a later closer spans an earlier comment", () => {
  assert.deepEqual(
    trailingHtmlComments("<!-- clawsweeper-verdict:keep item=1 sha=abc -->\nhello -->"),
    [],
  );
  assert.deepEqual(
    trailingHtmlComments("<!-- clawsweeper-verdict:keep item=1 sha=abc -->\n"),
    ["<!-- clawsweeper-verdict:keep item=1 sha=abc -->"],
  );
});

test("security signals match advisory identifiers that hide ascii hyphens", () => {
  assert.equal(hasSecuritySignalText("CVE\u20132024\u201312345"), true);
  assert.equal(hasSecuritySignalText("CVE-2024-\u200B12345"), true);
  assert.equal(hasSecuritySignalText("ordinary maintenance note"), false);
});

test("execute windows restore a closed gate when the previous value was unset", async () => {
  const boundary = await import("../dist/repair/security-boundary.js");
  assert.equal(boundary.restoredAutomationGateValue(""), "0");
  assert.equal(boundary.restoredAutomationGateValue("0"), "0");
  assert.equal(boundary.restoredAutomationGateValue("1"), "1");
  assert.equal(boundary.restoredAutomationGateValue(undefined), "0");
  assert.equal(boundary.restoredAutomationGateValue(null), "0");
  assert.equal(boundary.restoredAutomationGateValue("1 "), "1 ");
  for (const relativePath of ["src/repair/requeue-job.ts", "src/repair/self-heal-failed-runs.ts"]) {
    const source = fs.readFileSync(relativePath, "utf8");
    assert.match(source, /restoredAutomationGateValue\(gate\.previous\)/);
    assert.equal(source.includes('gate.previous || "1"'), false);
  }
});

test("exact review-comment scans do not keep a newer unrelated issue comment", async () => {
  const core = await import("../dist/repair/spam-scanner-core.js");
  const reviewOnly = core.planSpamCommentFetches({
    commentIds: new Set<number>(),
    reviewCommentIds: new Set<number>([456]),
  });
  assert.equal(reviewOnly.exact, true);
  assert.equal(reviewOnly.includeBroadIssueComments, false);
  assert.equal(reviewOnly.includeBroadReviewComments, false);

  const scheduled = core.planSpamCommentFetches({
    commentIds: new Set<number>(),
    reviewCommentIds: new Set<number>(),
  });
  assert.equal(scheduled.exact, false);
  assert.equal(scheduled.includeBroadIssueComments, true);
  assert.equal(scheduled.includeBroadReviewComments, true);

  const issueOnly = core.planSpamCommentFetches({
    commentIds: new Set<number>([123]),
    reviewCommentIds: new Set<number>(),
  });
  assert.equal(issueOnly.includeBroadIssueComments, false);
  assert.equal(issueOnly.includeBroadReviewComments, false);

  const selected = core.selectSpamScanComments({
    comments: [
      spamComment({
        kind: "issue_comment",
        id: "999",
        updated_at: "2026-02-02T00:00:00Z",
        body: "newest unrelated issue comment",
      }),
      spamComment({
        kind: "pull_request_review_comment",
        id: "456",
        updated_at: UPDATED_AT,
        body: "requested review comment",
      }),
    ],
    commentIds: new Set<number>(),
    reviewCommentIds: new Set<number>([456]),
    maxComments: 1,
  });
  assert.deepEqual(
    selected.map((comment) => comment.id),
    ["456"],
  );

  const scanner = fs.readFileSync("src/repair/spam-scanner.ts", "utf8");
  assert.match(scanner, /planSpamCommentFetches\(\{ commentIds, reviewCommentIds \}\)/);
  assert.match(scanner, /includeBroadIssueComments/);
  assert.match(scanner, /selectSpamScanComments\(/);
});

test("code under docs and renames into docs keep the changed-surface gate", () => {
  const dirs: string[] = [];
  try {
    const changelog = gitRepo(dirs);
    fs.writeFileSync(path.join(changelog.cwd, "CHANGELOG.md"), "# Changelog\n");
    changelog.git("add", ".");
    changelog.git("-c", "commit.gpgsign=false", "commit", "-m", "initial");
    const changelogBase = changelog.git("rev-parse", "HEAD");
    fs.appendFileSync(path.join(changelog.cwd, "CHANGELOG.md"), "\n- note\n");
    changelog.git("add", "CHANGELOG.md");
    changelog.git("-c", "commit.gpgsign=false", "commit", "-m", "changelog");
    const changelogPlan = deltaPlan(changelog.cwd, changelogBase);
    assert.equal(changelogPlan.scope, "repair-delta-docs");
    assert.equal(canSkipInternalCodexReviewForRepairDelta(changelogPlan), true);

    const code = gitRepo(dirs);
    fs.writeFileSync(path.join(code.cwd, "README.md"), "# readme\n");
    code.git("add", ".");
    code.git("-c", "commit.gpgsign=false", "commit", "-m", "initial");
    const codeBase = code.git("rev-parse", "HEAD");
    fs.mkdirSync(path.join(code.cwd, "docs"));
    fs.writeFileSync(path.join(code.cwd, "docs", "exploit.ts"), "export const token = 1;\n");
    code.git("add", ".");
    code.git("-c", "commit.gpgsign=false", "commit", "-m", "code under docs");
    const codePlan = deltaPlan(code.cwd, codeBase);
    assert.equal(codePlan.scope, "changed-surface");
    assert.ok(codePlan.changed_files.includes("docs/exploit.ts"));
    assert.equal(canSkipInternalCodexReviewForRepairDelta(codePlan), false);

    const renamed = gitRepo(dirs);
    fs.mkdirSync(path.join(renamed.cwd, "src"));
    fs.writeFileSync(path.join(renamed.cwd, "src", "auth.ts"), "export const auth = 1;\n");
    renamed.git("add", ".");
    renamed.git("-c", "commit.gpgsign=false", "commit", "-m", "initial");
    const renameBase = renamed.git("rev-parse", "HEAD");
    fs.mkdirSync(path.join(renamed.cwd, "docs"));
    renamed.git("mv", "src/auth.ts", "docs/auth.md");
    renamed.git("-c", "commit.gpgsign=false", "commit", "-m", "rename into docs");
    const renamePlan = deltaPlan(renamed.cwd, renameBase);
    assert.equal(renamePlan.scope, "changed-surface");
    assert.ok(renamePlan.changed_files.includes("src/auth.ts"));
    assert.ok(renamePlan.changed_files.includes("docs/auth.md"));
    assert.equal(canSkipInternalCodexReviewForRepairDelta(renamePlan), false);
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("review results reject a cross-repo canonical that shares a local item number", () => {
  const dirs: string[] = [];
  try {
    const sameRepo = reviewRun(dirs, "https://github.com/openclaw/openclaw/pull/2");
    const sameRepoResult = runReview(sameRepo);
    assert.equal(sameRepoResult.status, 0, sameRepoResult.stdout + sameRepoResult.stderr);

    const mixedCase = reviewRun(dirs, "https://github.com/OpenClaw/OpenClaw/pull/2");
    const mixedCaseResult = runReview(mixedCase);
    assert.equal(mixedCaseResult.status, 0, mixedCaseResult.stdout + mixedCaseResult.stderr);

    const shorthand = reviewRun(dirs, "#2");
    const shorthandResult = runReview(shorthand);
    assert.equal(shorthandResult.status, 0, shorthandResult.stdout + shorthandResult.stderr);

    const crossRepo = reviewRun(dirs, "https://github.com/evil/repo/pull/2");
    const crossRepoResult = runReview(crossRepo);
    assert.equal(crossRepoResult.status, 1, crossRepoResult.stdout + crossRepoResult.stderr);
    assert.match(crossRepoResult.stdout, /missing canonical\/duplicate\/candidate target/);

    const spoofedHost = reviewRun(dirs, "https://github.com.evil.com/openclaw/openclaw/pull/2");
    const spoofedHostResult = runReview(spoofedHost);
    assert.equal(spoofedHostResult.status, 1, spoofedHostResult.stdout + spoofedHostResult.stderr);
    assert.match(spoofedHostResult.stdout, /missing canonical\/duplicate\/candidate target/);
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function spamComment(overrides: Partial<SpamScanComment> = {}): SpamScanComment {
  return {
    kind: "issue_comment",
    id: "1",
    node_id: null,
    html_url: null,
    issue_url: null,
    pull_request_url: null,
    body: "hello",
    author: "person",
    author_association: "NONE",
    created_at: UPDATED_AT,
    updated_at: UPDATED_AT,
    ...overrides,
  };
}

function gitRepo(dirs: string[]) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "slice-i-delta-"));
  dirs.push(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-b", "main");
  git("config", "user.email", "clawsweeper@example.invalid");
  git("config", "user.name", "ClawSweeper Test");
  return { cwd, git };
}

function deltaPlan(targetDir: string, sourceHead: string) {
  return repairDeltaValidationPlan(
    {
      fixArtifact: {
        repair_strategy: "repair_contributor_branch",
        validation_commands: ["pnpm check:changed"],
      },
      targetDir,
      sourceHead,
    },
    {
      allowExpensiveValidation: false,
      installTargetDeps: false,
      strictTargetValidation: false,
      targetRepo: "openclaw/openclaw",
    },
  );
}

function reviewRun(dirs: string[], canonical: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slice-i-review-"));
  dirs.push(dir);
  const item = (ref: string) => ({
    ref,
    kind: "pull_request",
    state: "open",
    updated_at: UPDATED_AT,
    security_sensitive: false,
  });
  fs.writeFileSync(
    path.join(dir, "cluster-plan.json"),
    `${JSON.stringify({ items: [item("#1"), item("#2")] }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(dir, "result.json"),
    `${JSON.stringify(
      {
        repo: "openclaw/openclaw",
        cluster_id: "cluster-1",
        mode: "plan",
        status: "planned",
        actions: [
          {
            action: "close_duplicate",
            target: "#1",
            target_kind: "pull_request",
            target_updated_at: UPDATED_AT,
            status: "planned",
            idempotency_key: "close-1",
            evidence: ["https://github.com/openclaw/openclaw/pull/1"],
            canonical,
            classification: "duplicate",
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  return dir;
}

function runReview(dir: string) {
  return spawnSync(process.execPath, ["dist/repair/review-results.js", dir], {
    encoding: "utf8",
  });
}
