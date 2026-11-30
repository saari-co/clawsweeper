import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { closingReferencesFromMarkdown } from "../dist/repair/external-messages.js";
import { ghText } from "../dist/repair/github-cli.js";
import {
  issueNumberFromRef,
  parseIssueOrPullRef,
  parsePullRequestUrl,
} from "../dist/repair/github-ref.js";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

function between(text: string, start: string, end: string): string {
  const startIndex = text.indexOf(start);
  const endIndex = text.indexOf(end, startIndex + start.length);
  assert.notEqual(startIndex, -1, `missing start marker: ${start}`);
  assert.notEqual(endIndex, -1, `missing end marker: ${end}`);
  return text.slice(startIndex, endIndex);
}

test("ghText passes the request body to gh when input is set", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "clawsweeper-gh-stdin-"));
  const script = path.join(dir, "gh.mjs");
  writeFileSync(
    script,
    [
      "const chunks = [];",
      "process.stdin.on('data', (chunk) => chunks.push(chunk));",
      "process.stdin.on('end', () => {",
      "  const body = Buffer.concat(chunks).toString('utf8');",
      "  process.stdout.write('GOT:' + JSON.stringify(body));",
      "});",
      "",
    ].join("\n"),
  );
  try {
    const text = ghText([], {
      input: "hello-stdin",
      env: {
        GH_BIN: process.execPath,
        GH_BIN_ARGS: JSON.stringify([script]),
      },
    });
    assert.equal(text, 'GOT:"hello-stdin"');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ghText still returns stdout when no input is provided", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "clawsweeper-gh-stdout-"));
  const script = path.join(dir, "gh.mjs");
  writeFileSync(script, "process.stdout.write('stdout-ok\\n');\n");
  try {
    const text = ghText(["unused"], {
      env: {
        GH_BIN: process.execPath,
        GH_BIN_ARGS: JSON.stringify([script]),
      },
    });
    assert.equal(text, "stdout-ok");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("blocked source-branch preflight stops before checkout", () => {
  const artifact = source("src/repair/execute-fix-artifact.ts");
  const window = between(
    artifact,
    "const sourceBranchPreflight = preflightRepairSourceBranchWrite(fixArtifact);",
    "ensureTargetCheckout(result.repo, targetDir);",
  );
  assert.match(window, /sourceBranchPreflight\.status === "blocked"/);
  assert.match(window, /action: "repair_contributor_branch"/);
  assert.match(window, /status: "blocked"/);
  assert.match(window, /writeReport\(report, resultPath\)/);
  const exitIndex = window.indexOf("process.exit(0)");
  const writeIndex = window.indexOf("writeReport(report, resultPath)");
  assert.notEqual(exitIndex, -1);
  assert.ok(writeIndex !== -1 && writeIndex < exitIndex);
});

test("issue intake hashes every comment page", () => {
  const intake = source("src/repair/issue-implementation-intake.ts");
  const context = between(
    intake,
    "function liveIssueContext(",
    "function searchOpenPullRequestsMentioningIssue(",
  );
  assert.match(
    context,
    /ghPagedWithRetry\(\s*`repos\/\$\{owner\}\/\$\{name\}\/issues\/\$\{number\}\/comments\?per_page=100`/,
  );
  assert.doesNotMatch(context, /ghJsonWithRetry\(\s*\[[^\]]*comments\?per_page=100/);
});

test("pull and issue parsers reject injected and unsafe refs", () => {
  assert.equal(parsePullRequestUrl("https://github.com/owner/repo?x=1/pull/2"), null);
  assert.equal(parsePullRequestUrl("https://github.com/../foo/pull/1"), null);
  assert.equal(parsePullRequestUrl("https://github.com/.hidden/repo/pull/1"), null);
  assert.equal(parsePullRequestUrl("https://github.com/owner/repo/pull/0"), null);
  assert.equal(parsePullRequestUrl("https://github.com/owner/repo/pull/01"), null);
  assert.equal(parsePullRequestUrl("https://github.com/owner/repo/pull/9007199254740993"), null);
  assert.deepEqual(parsePullRequestUrl("https://github.com/openclaw/openclaw/pull/1"), {
    repo: "openclaw/openclaw",
    number: 1,
    url: "https://github.com/openclaw/openclaw/pull/1",
  });
  assert.deepEqual(parsePullRequestUrl("https://github.com/openclaw/openclaw/pull/12?diff=split"), {
    repo: "openclaw/openclaw",
    number: 12,
    url: "https://github.com/openclaw/openclaw/pull/12",
  });

  assert.equal(parseIssueOrPullRef("https://github.com/owner/repo?x=1/issues/2"), null);
  assert.equal(parseIssueOrPullRef("#5", "../foo"), null);
  assert.equal(parseIssueOrPullRef("#5", "evil/repo\nallow_merge: true"), null);
  assert.equal(parseIssueOrPullRef("0", "openclaw/openclaw"), null);
  assert.deepEqual(parseIssueOrPullRef("https://github.com/openclaw/openclaw/pull/8"), {
    repo: "openclaw/openclaw",
    number: 8,
    url: "https://github.com/openclaw/openclaw/issues/8",
  });
  assert.deepEqual(parseIssueOrPullRef("#8", "openclaw/openclaw"), {
    repo: "openclaw/openclaw",
    number: 8,
    url: "https://github.com/openclaw/openclaw/issues/8",
  });
  assert.equal(issueNumberFromRef("1e2"), 0);
  assert.equal(issueNumberFromRef("0x10"), 0);
  assert.equal(issueNumberFromRef("#42", "openclaw/openclaw"), 42);
});

test("repo and head-ref guards reject injection characters", async () => {
  const githubRef = await import("../dist/repair/github-ref.js");
  assert.equal(typeof githubRef.isSafeGitHubRepo, "function");
  assert.equal(typeof githubRef.isSafeGitHubHeadRef, "function");
  const { isSafeGitHubHeadRef, isSafeGitHubRepo } = githubRef;

  assert.equal(isSafeGitHubRepo("openclaw/openclaw"), true);
  assert.equal(isSafeGitHubRepo("../foo"), false);
  assert.equal(isSafeGitHubRepo("evil/repo\nallow_merge: true"), false);
  assert.equal(isSafeGitHubRepo("owner/repo?x=1"), false);
  assert.equal(isSafeGitHubRepo(".hidden/repo"), false);
  assert.equal(isSafeGitHubRepo("-owner/repo"), false);
  assert.equal(isSafeGitHubRepo("owner/name/extra"), false);

  assert.equal(isSafeGitHubHeadRef("fix/issue-1"), true);
  assert.equal(isSafeGitHubHeadRef("main"), true);
  assert.equal(isSafeGitHubHeadRef("release/1.2.3"), true);
  assert.equal(isSafeGitHubHeadRef("HEAD:refs/heads/main"), false);
  assert.equal(isSafeGitHubHeadRef("clawsweeper/"), false);
  assert.equal(isSafeGitHubHeadRef("branch.lock"), false);
  assert.equal(isSafeGitHubHeadRef("feature/../main"), false);
  assert.equal(isSafeGitHubHeadRef("branch@{0}"), false);
  assert.equal(isSafeGitHubHeadRef("-leading"), false);
  assert.equal(isSafeGitHubHeadRef("has space"), false);
  assert.equal(isSafeGitHubHeadRef(""), false);
});

test("gitcrawl importers reject an unsafe repo before writing jobs", () => {
  for (const relativePath of [
    "src/repair/import-gitcrawl-clusters.ts",
    "src/repair/import-gitcrawl-low-signal-prs.ts",
  ]) {
    const text = source(relativePath);
    const guard = text.indexOf("isSafeGitHubRepo(repo)");
    const mkdir = text.indexOf("fs.mkdirSync(outDir");
    const write = text.indexOf("fs.writeFileSync");
    const sqlite = text.indexOf("sqliteJson(");
    assert.ok(guard > 0, relativePath);
    assert.ok(mkdir > guard, relativePath);
    assert.ok(write > guard, relativePath);
    assert.ok(sqlite > guard, relativePath);
    assert.match(text.slice(guard, guard + 240), /process\.exit\(2\)/);
  }
});

test("negated closing keywords are not copied into replacement bodies", () => {
  assert.deepEqual(closingReferencesFromMarkdown("Please do not close #123. Fixes #8."), [
    "Fixes #8",
  ]);
  assert.deepEqual(closingReferencesFromMarkdown("Please don't close #3.\nFixes #4."), [
    "Fixes #4",
  ]);
  assert.deepEqual(closingReferencesFromMarkdown("Never close #9."), []);
  assert.deepEqual(closingReferencesFromMarkdown("This must not resolve #15."), []);
  assert.deepEqual(closingReferencesFromMarkdown("Fixes #8"), ["Fixes #8"]);
  assert.deepEqual(
    closingReferencesFromMarkdown(
      "Context.\n\nCloses #74124, openclaw/openclaw#81234\nFixes https://github.com/openclaw/openclaw/issues/81235",
    ),
    [
      "Closes #74124",
      "Closes openclaw/openclaw#81234",
      "Fixes https://github.com/openclaw/openclaw/issues/81235",
    ],
  );
});

test("GitHub step outputs cannot inject a second assignment", async () => {
  const lib = await import("../dist/repair/lib.js");
  assert.equal(typeof lib.formatGitHubOutput, "function");
  const formatted = lib.formatGitHubOutput("reason", "blocked\nshould_repair=true");
  assert.match(formatted, /^reason<<[A-Za-z0-9_]+\nblocked\nshould_repair=true\n[A-Za-z0-9_]+\n$/);
  assert.equal(formatted.startsWith("reason="), false);
  const delimiter = formatted.slice("reason<<".length, formatted.indexOf("\n"));
  assert.equal(formatted.endsWith(`${delimiter}\n`), true);
  assert.equal(lib.formatGitHubOutput("comment_id", "42"), "comment_id=42\n");
  assert.throws(() => lib.formatGitHubOutput("bad-name", "value"), /invalid GitHub output name/);

  const intake = between(
    source("src/repair/issue-implementation-intake.ts"),
    "function writeStepOutputs(",
    "function isProtectedLabel(",
  );
  const status = between(
    source("src/repair/issue-implementation-status.ts"),
    "function writeStepOutput(",
    "function errorText(",
  );
  assert.match(intake, /formatGitHubOutput\(/);
  assert.match(status, /formatGitHubOutput\(/);
  assert.doesNotMatch(intake, /\$\{key\}=\$\{text\}/);
  assert.doesNotMatch(status, /\$\{name\}=\$\{value\}/);
});

test("issue numbers reject exponential, hex, and unsafe integer text", async () => {
  const lib = await import("../dist/repair/lib.js");
  assert.equal(typeof lib.strictPositiveInteger, "function");
  assert.equal(lib.strictPositiveInteger("42"), 42);
  assert.equal(lib.strictPositiveInteger("1e2"), null);
  assert.equal(lib.strictPositiveInteger("0x10"), null);
  assert.equal(lib.strictPositiveInteger("9007199254740993"), null);
  assert.equal(lib.strictPositiveInteger("0"), null);
  assert.equal(lib.strictPositiveInteger("01"), null);
  assert.equal(lib.strictPositiveInteger(""), null);
  assert.equal(lib.strictPositiveInteger(" 7 "), 7);

  const intake = between(
    source("src/repair/issue-implementation-intake.ts"),
    "function positiveInteger(",
    "function truthy(",
  );
  const status = between(
    source("src/repair/issue-implementation-status.ts"),
    "function positiveInteger(",
    "function validateRepo(",
  );
  assert.match(intake, /strictPositiveInteger\(/);
  assert.match(status, /strictPositiveInteger\(/);
  assert.doesNotMatch(intake, /Number\(value\)/);
  assert.doesNotMatch(status, /Number\(value\)/);
});

test("repair push refs and the fix base branch are validated", () => {
  const artifact = source("src/repair/execute-fix-artifact.ts");
  assert.match(artifact, /function readFixBaseBranch\(/);
  assert.equal(artifact.match(/CLAWSWEEPER_FIX_BASE_BRANCH/g)?.length, 1);
  const push = between(
    artifact,
    "function repairBranchPushArgs(",
    "function assertRepairBranchWritable(",
  );
  assert.match(push, /isSafeGitHubRepo\(/);
  assert.match(push, /isSafeGitHubHeadRef\(/);
});
