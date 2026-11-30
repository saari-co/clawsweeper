import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path, { delimiter } from "node:path";
import test from "node:test";

import { boolEnv, postOpenClawAgentHook } from "../dist/repair/openclaw-hook.js";
import { codexSubprocessEnv } from "../dist/repair/process-env.js";
import { readExistingRunRecord, readSiblingJson } from "../dist/repair/publish-files.js";
import { repairBranchPushRaceReason } from "../dist/repair/repair-branch-push-errors.js";

const repoRoot = process.cwd();

test("issue implementation post-flight keeps an untimestamped failed check", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-h-"));
  const jobPath = path.join(tmp, "job.md");
  const runDir = path.join(tmp, "run");
  const resultPath = path.join(runDir, "result.json");
  const reportPath = path.join(runDir, "post-flight-report.json");
  fs.mkdirSync(runDir, { recursive: true });
  const gh = writeGh(tmp, issueGhScript(hiddenFailureChecks()));
  writeIssueJob(jobPath);
  writeIssueReports(runDir, resultPath);
  try {
    execRepair("dist/repair/post-flight.js", [jobPath, resultPath], {
      CLAWSWEEPER_ALLOW_EXECUTE: "1",
      CLAWSWEEPER_ALLOWED_OWNER: "openclaw",
      CLAWSWEEPER_POST_FLIGHT_WAIT_MS: "200",
      CLAWSWEEPER_POST_FLIGHT_POLL_MS: "40",
      ...mockGhBinEnv(gh, path.dirname(gh)),
    });
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    assert.equal(report.actions[0]?.status, "blocked");
    assert.match(String(report.actions[0]?.reason ?? ""), /checks are not clean/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("merge post-flight refuses when review thread state is unproven", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-h-"));
  const jobPath = path.join(tmp, "job.md");
  const runDir = path.join(tmp, "run");
  const resultPath = path.join(runDir, "result.json");
  const reportPath = path.join(runDir, "post-flight-report.json");
  const mergeFlag = path.join(tmp, "merged.txt");
  fs.mkdirSync(runDir, { recursive: true });
  const gh = writeGh(tmp, mergeGhScript(mergeFlag));
  writeMergeJob(jobPath);
  writeMergeReports(runDir, resultPath);
  try {
    execRepair("dist/repair/post-flight.js", [jobPath, resultPath], {
      CLAWSWEEPER_ALLOW_EXECUTE: "1",
      CLAWSWEEPER_ALLOW_MERGE: "1",
      CLAWSWEEPER_ALLOWED_OWNER: "openclaw",
      CLAWSWEEPER_POST_FLIGHT_REQUIRE_PR_CHECKS: "1",
      CLAWSWEEPER_POST_FLIGHT_WAIT_MS: "200",
      CLAWSWEEPER_POST_FLIGHT_POLL_MS: "40",
      FAKE_GH_MERGED_FILE: mergeFlag,
      ...mockGhBinEnv(gh, path.dirname(gh)),
    });
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    assert.equal(report.actions[0]?.status, "blocked");
    assert.match(String(report.actions[0]?.reason ?? ""), /review thread state could not be proven/);
    assert.equal(fs.existsSync(mergeFlag), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("commit status failure blocks without waiting out the poll window", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-h-"));
  const jobPath = path.join(tmp, "job.md");
  const runDir = path.join(tmp, "run");
  const resultPath = path.join(runDir, "result.json");
  const reportPath = path.join(runDir, "post-flight-report.json");
  const viewCount = path.join(tmp, "views.txt");
  fs.mkdirSync(runDir, { recursive: true });
  const gh = writeGh(tmp, issueGhScript(commitStatusFailureChecks(), viewCount));
  writeIssueJob(jobPath);
  writeIssueReports(runDir, resultPath);
  try {
    execRepair("dist/repair/post-flight.js", [jobPath, resultPath], {
      CLAWSWEEPER_ALLOW_EXECUTE: "1",
      CLAWSWEEPER_ALLOWED_OWNER: "openclaw",
      CLAWSWEEPER_POST_FLIGHT_WAIT_MS: "200",
      CLAWSWEEPER_POST_FLIGHT_POLL_MS: "40",
      FAKE_GH_VIEW_COUNT_FILE: viewCount,
      ...mockGhBinEnv(gh, path.dirname(gh)),
    });
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    assert.equal(report.actions[0]?.status, "blocked");
    assert.match(String(report.actions[0]?.reason ?? ""), /ci\/legacy: FAILURE/);
    assert.equal(fs.readFileSync(viewCount, "utf8"), "1");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("published run ids stay inside results/runs", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-h-"));
  const root = path.join(parent, "repo");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(parent, "secret.json"), `${JSON.stringify({ leaked: true })}\n`);
  try {
    assert.equal(readExistingRunRecord(root, "../../../secret"), null);
    const publishFiles = await import("../dist/repair/publish-files.js");
    assert.equal(typeof publishFiles.publishedRunRecordPath, "function");
    assert.equal(publishFiles.publishedRunRecordPath(root, "../../../secret"), null);
    assert.equal(publishFiles.publishedRunRecordPath(root, "foo..bar"), null);
    assert.equal(
      publishFiles.publishedRunRecordPath(root, "12345"),
      path.resolve(root, "results", "runs", "12345.json"),
    );
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("sibling publish json cannot follow a path outside the run directory", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-h-"));
  const runDir = path.join(parent, "repo", "run");
  fs.mkdirSync(runDir, { recursive: true });
  const outside = path.join(parent, "outside.json");
  fs.writeFileSync(outside, `${JSON.stringify({ leaked: true })}\n`);
  fs.writeFileSync(path.join(runDir, "cluster-plan.json"), `${JSON.stringify({ cluster_id: "kept" })}\n`);
  fs.symlinkSync(outside, path.join(runDir, "apply-report.json"));
  try {
    assert.equal(readSiblingJson(runDir, "../../outside.json"), null);
    assert.equal(readSiblingJson(runDir, "apply-report.json"), null);
    assert.deepEqual(readSiblingJson(runDir, "cluster-plan.json"), { cluster_id: "kept" });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("stuck-job promotion refuses a repo segment that leaves jobs/", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-h-"));
  const report = path.join(tmp, "report.json");
  const escapeDir = path.join(repoRoot, "slice-h-escape-probe");
  let status = 0;
  let stderr = "";
  try {
    execFileSync(
      process.execPath,
      [
        "dist/repair/promote-stuck-jobs.js",
        "--repo",
        "../slice-h-escape-probe",
        "--report",
        report,
      ],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    const failed = error as { status?: number; stderr?: string };
    status = failed.status ?? 1;
    stderr = String(failed.stderr ?? "");
  }
  const reportWritten = fs.existsSync(report);
  const escaped = fs.existsSync(escapeDir);
  fs.rmSync(escapeDir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.notEqual(status, 0);
  assert.match(stderr, /single path segment/);
  assert.equal(reportWritten, false);
  assert.equal(escaped, false);
});

test("stuck-job promotion still moves a job through an explicit inbox", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-h-"));
  const inbox = path.join(tmp, "inbox");
  const stuck = path.join(tmp, "stuck");
  const report = path.join(tmp, "report.json");
  fs.mkdirSync(stuck, { recursive: true });
  fs.writeFileSync(path.join(stuck, "job.md"), "Display title:\n\n> slice h probe\n");
  try {
    execRepair("dist/repair/promote-stuck-jobs.js", [
      "--repo",
      "openclaw",
      "--apply",
      "--inbox",
      inbox,
      "--stuck",
      stuck,
      "--report",
      report,
    ]);
    assert.equal(fs.existsSync(path.join(inbox, "job.md")), true);
    assert.equal(fs.existsSync(path.join(stuck, "job.md")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("pr repair intake treats STARTUP_FAILURE as a failed check", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-h-"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), intakeGhScript(), { mode: 0o755 });
  try {
    const output = execRepair(
      "dist/repair/pr-repair-intake.js",
      [
        "--repo",
        "openclaw/clawsweeper",
        "--author",
        "slice-h-probe",
        "--limit",
        "10",
        "--no-comments",
        "--dry-run",
      ],
      mockGhBinEnv(path.join(bin, "gh"), bin),
    );
    const parsed = JSON.parse(output);
    assert.equal(parsed.candidates, 1);
    assert.match(output, /STARTUP_FAILURE/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("codex repair subprocess env strips credentials and keeps local api keys", () => {
  withEnv(
    {
      GITHUB_ACTIONS: undefined,
      CLAWSWEEPER_GIT_USER_NAME: "clawsweeper-repair",
      CLAWSWEEPER_ALLOWED_OWNER: "openclaw",
      COMMIT_SWEEPER_TARGET_GH_TOKEN: "probe-commit-token",
      CLAWSWEEPER_APP_PRIVATE_KEY: "probe-private-key",
      CLAWSWEEPER_PROOF_INSPECTION_TOKEN: "probe-inspection-token",
      CLAWSWEEPER_OPENCLAW_HOOK_TOKEN: "probe-hook-token",
      CLAWSWEEPER_WEBHOOK_SECRET: "probe-webhook-secret",
      CLAWSWEEPER_DISPATCH_TOKEN: "probe-dispatch-token",
      CLAWSWEEPER_STATUS_INGEST_TOKEN: "probe-ingest-token",
      OPENAI_API_KEY: "probe-openai-key",
      CODEX_ACCESS_TOKEN: "probe-codex-access",
    },
    () => {
      const env = codexSubprocessEnv();
      assert.equal(env.CLAWSWEEPER_ALLOWED_OWNER, "openclaw");
      assert.equal(env.COMMIT_SWEEPER_TARGET_GH_TOKEN, undefined);
      assert.equal(env.CLAWSWEEPER_APP_PRIVATE_KEY, undefined);
      assert.equal(env.CLAWSWEEPER_PROOF_INSPECTION_TOKEN, undefined);
      assert.equal(env.CLAWSWEEPER_OPENCLAW_HOOK_TOKEN, undefined);
      assert.equal(env.CLAWSWEEPER_WEBHOOK_SECRET, undefined);
      assert.equal(env.CLAWSWEEPER_DISPATCH_TOKEN, undefined);
      assert.equal(env.CLAWSWEEPER_STATUS_INGEST_TOKEN, undefined);
      assert.equal(env.OPENAI_API_KEY, "probe-openai-key");
      assert.equal(env.CODEX_ACCESS_TOKEN, "probe-codex-access");
    },
  );
  withEnv({ GITHUB_ACTIONS: "true", CODEX_ACCESS_TOKEN: "probe-codex-access", OPENAI_API_KEY: "probe-openai-key" }, () => {
    const env = codexSubprocessEnv();
    assert.equal(env.CODEX_ACCESS_TOKEN, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
  });
});

test("openclaw hook posts do not follow redirects and bool env trims", async () => {
  let redirect: string | undefined;
  const fetcher: typeof fetch = async (_input, init) => {
    redirect = init?.redirect;
    return new Response(JSON.stringify({ runId: "run-h" }), { status: 200 });
  };
  const result = await postOpenClawAgentHook({
    config: {
      hookUrl: "https://claw.example/hooks/agent",
      token: "probe-hook-token",
      agentId: "clawsweeper",
      channel: "discord",
      discordTarget: "channel:123",
      thinking: "low",
      timeoutSeconds: 1,
      retryAttempts: 1,
    },
    fetcher,
    post: {
      name: "GitHub activity",
      message: "hello",
      idempotencyKey: "slice-h",
      deliver: false,
    },
    retryDelaysMs: [0],
  });
  assert.equal(result.runId, "run-h");
  assert.equal(redirect, "error");
  assert.equal(boolEnv(" false ", true), false);
  assert.equal(boolEnv(" true ", false), true);
});

test("github remote urls keep dotted repository names on github hosts", async () => {
  const projectRepo = await import("../dist/repair/project-repo.js");
  const parse = projectRepo.githubRepoFromRemoteUrl;
  assert.equal(typeof parse, "function");
  const credentialed = `https://${"user"}:${"probe"}@github.com/acme/repo.js.git`;
  assert.equal(parse("https://github.com/acme/repo.js.git"), "acme/repo.js");
  assert.equal(parse("ssh://git@github.com/acme/repo.js.git"), "acme/repo.js");
  assert.equal(parse(credentialed), "acme/repo.js");
  assert.equal(credentialed.includes("@"), true);
  assert.doesNotMatch(parse(credentialed) ?? "", /user|probe/);
  assert.equal(parse("git@github.com:openclaw/clawsweeper.git"), "openclaw/clawsweeper");
  assert.equal(parse("https://github.com.evil/acme/repo"), null);
  assert.equal(parse("https://github.com/acme/repo/extra"), null);
});

test("repair branch push races include the remote-has-local-work hint", () => {
  const reason = repairBranchPushRaceReason(
    new Error(
      "error: failed to push some refs to 'https://github.com/openclaw/openclaw.git'\n" +
        "Updates were rejected because the remote contains work that you do not have locally.",
    ),
  );
  assert.match(String(reason ?? ""), /requeue against the latest head/);
  assert.equal(
    repairBranchPushRaceReason(
      new Error(
        " ! [remote rejected] HEAD -> clawsweeper/automerge (refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission)\n" +
          "error: failed to push some refs",
      ),
    ),
    null,
  );
});

function mockGhBinEnv(ghPath: string, binDir?: string): NodeJS.ProcessEnv {
  return {
    GH_BIN: process.execPath,
    GH_BIN_ARGS: JSON.stringify([ghPath]),
    ...(binDir ? { PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}` } : {}),
  };
}

function execRepair(script: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  try {
    return execFileSync(process.execPath, [script, ...args], {
      cwd: repoRoot,
      env: { ...process.env, ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    throw new Error(
      `command failed status=${failed.status ?? "unknown"}\n${failed.stdout ?? ""}\n${failed.stderr ?? ""}`,
    );
  }
}

function writeGh(tmp: string, source: string) {
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const gh = path.join(bin, "gh");
  fs.writeFileSync(gh, source, { mode: 0o755 });
  return gh;
}

function hiddenFailureChecks() {
  return `[
    { name: "check", workflowName: "CI", startedAt: "2026-05-24T00:39:40Z", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "check", workflowName: "CI", status: "COMPLETED", conclusion: "FAILURE" }
  ]`;
}

function commitStatusFailureChecks() {
  return `[{ context: "ci/legacy", state: "FAILURE" }]`;
}

function issueGhScript(checksLiteral: string, viewCountPath = "") {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "api" && args[1] === "repos/openclaw/openclaw/pulls/123") {
  process.stdout.write(JSON.stringify({
    number: 123, state: "open", title: "fix(ui): preserve source config",
    draft: false, labels: [], base: { ref: "main" }, merged_at: null,
    head: { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  }));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "view") {
  const viewPath = ${JSON.stringify(viewCountPath)};
  if (viewPath) {
    const count = fs.existsSync(viewPath) ? Number(fs.readFileSync(viewPath, "utf8")) : 0;
    fs.writeFileSync(viewPath, String(count + 1));
  }
  process.stdout.write(JSON.stringify({
    baseRefName: "main", isDraft: false, mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN", reviewDecision: null, state: "OPEN",
    statusCheckRollup: ${checksLiteral},
    title: "fix(ui): preserve source config",
    url: "https://github.com/openclaw/openclaw/pull/123"
  }));
  process.exit(0);
}
process.stderr.write("unexpected gh args: " + args.join(" ") + "\\n");
process.exit(1);
`;
}

function mergeGhScript(mergeFlag: string) {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "api" && args[1] === "repos/openclaw/openclaw/pulls/123") {
  const merged = fs.existsSync(${JSON.stringify(mergeFlag)});
  process.stdout.write(JSON.stringify({
    number: 123, state: merged ? "closed" : "open", title: "fix(ui): preserve source config",
    draft: false, labels: [], base: { ref: "main" },
    merged_at: merged ? "2026-05-24T00:42:00Z" : null,
    merge_commit_sha: merged ? "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" : null,
    head: { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  }));
  process.exit(0);
}
if (args[0] === "api" && String(args[1] || "").startsWith("repos/openclaw/openclaw/issues/123/comments")) {
  process.stdout.write("");
  process.exit(0);
}
if (args[0] === "api" && args[1] === "graphql") {
  process.stdout.write(JSON.stringify({
    errors: [{ message: "timeout" }],
    data: { repository: null }
  }));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "view") {
  process.stdout.write(JSON.stringify({
    baseRefName: "main", isDraft: false, mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN", reviewDecision: null, state: "OPEN",
    statusCheckRollup: [{
      name: "check", workflowName: "CI", startedAt: "2026-05-24T00:39:44Z",
      status: "COMPLETED", conclusion: "SUCCESS"
    }],
    title: "fix(ui): preserve source config",
    url: "https://github.com/openclaw/openclaw/pull/123"
  }));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "merge") {
  fs.writeFileSync(${JSON.stringify(mergeFlag)}, "1");
  process.exit(0);
}
process.stderr.write("unexpected gh args: " + args.join(" ") + "\\n");
process.exit(1);
`;
}

function intakeGhScript() {
  const prs = JSON.stringify([
    {
      number: 291,
      title: "startup failure",
      url: "https://github.com/openclaw/clawsweeper/pull/291",
      mergeStateStatus: "CLEAN",
      reviewDecision: "",
      statusCheckRollup: [{ name: "boot", conclusion: "STARTUP_FAILURE", status: "COMPLETED" }],
      comments: [],
      reviews: [],
      updatedAt: "2026-06-15T00:00:00Z",
    },
  ]);
  return `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "pr" && args[1] === "list") {
  process.stdout.write(${JSON.stringify(prs)});
  process.exit(0);
}
if (args[0] === "api" && args[1] === "graphql") {
  process.stdout.write(JSON.stringify({
    data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } }
  }));
  process.exit(0);
}
process.stderr.write("unexpected gh args: " + args.join(" ") + "\\n");
process.exit(1);
`;
}

function writeIssueJob(jobPath: string) {
  fs.writeFileSync(
    jobPath,
    [
      "---",
      "repo: openclaw/openclaw",
      "cluster_id: issue-openclaw-openclaw-85831",
      "mode: autonomous",
      "allowed_actions:",
      "  - comment",
      "  - label",
      "  - fix",
      "  - raise_pr",
      "blocked_actions:",
      "  - close",
      "  - merge",
      "canonical:",
      "  - '#85831'",
      "candidates:",
      "  - '#85831'",
      "cluster_refs:",
      "  - '#85831'",
      "allow_fix_pr: true",
      "allow_merge: false",
      "security_policy: central_security_only",
      "security_sensitive: false",
      "target_branch: clawsweeper/issue-openclaw-openclaw-85831",
      "source: issue_implementation",
      "---",
      "Issue implementation job.",
      "",
    ].join("\n"),
  );
}

function writeMergeJob(jobPath: string) {
  fs.writeFileSync(
    jobPath,
    [
      "---",
      "repo: openclaw/openclaw",
      "cluster_id: automerge-openclaw-openclaw-123",
      "mode: autonomous",
      "allowed_actions:",
      "  - comment",
      "  - label",
      "  - fix",
      "  - raise_pr",
      "  - merge",
      "blocked_actions: []",
      "canonical:",
      "  - '#123'",
      "candidates:",
      "  - '#123'",
      "cluster_refs:",
      "  - '#123'",
      "allow_fix_pr: true",
      "allow_merge: true",
      "security_policy: central_security_only",
      "security_sensitive: false",
      "target_branch: clawsweeper/automerge-openclaw-openclaw-123",
      "source: pr_automerge",
      "---",
      "Automerge job.",
      "",
    ].join("\n"),
  );
}

function writeIssueReports(runDir: string, resultPath: string) {
  fs.writeFileSync(
    resultPath,
    `${JSON.stringify(
      {
        repo: "openclaw/openclaw",
        cluster_id: "issue-openclaw-openclaw-85831",
        mode: "autonomous",
        actions: [],
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(runDir, "fix-execution-report.json"),
    `${JSON.stringify(
      {
        actions: [
          {
            action: "open_fix_pr",
            status: "opened",
            pr_url: "https://github.com/openclaw/openclaw/pull/123",
            branch: "clawsweeper/issue-openclaw-openclaw-85831",
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
}

function writeMergeReports(runDir: string, resultPath: string) {
  fs.writeFileSync(
    resultPath,
    `${JSON.stringify(
      {
        repo: "openclaw/openclaw",
        cluster_id: "automerge-openclaw-openclaw-123",
        mode: "autonomous",
        actions: [],
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(runDir, "fix-execution-report.json"),
    `${JSON.stringify(
      {
        actions: [
          {
            action: "open_fix_pr",
            status: "opened",
            pr_url: "https://github.com/openclaw/openclaw/pull/123",
            branch: "clawsweeper/automerge-openclaw-openclaw-123",
            merge_preflight: {
              security_status: "cleared",
              security_evidence: ["no security signal"],
              comments_status: "resolved",
              comments_evidence: ["no unresolved review comments"],
              bot_comments_status: "resolved",
              bot_comments_evidence: ["no unresolved bot comments"],
              validation_commands: ["pnpm test"],
              codex_review: {
                command: "/review",
                status: "passed",
                findings_addressed: true,
                evidence: ["Codex review passed"],
              },
            },
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
}

function withEnv(values: Record<string, string | undefined>, callback: () => void) {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    callback();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
