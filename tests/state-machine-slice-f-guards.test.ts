import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  commitMessageForPublishedPaths,
  pushCommit,
  syncPublishPaths,
} from "../dist/repair/git-publish.js";
import {
  branchHasBaseDiff,
  completeRebaseIfResolved,
  gitChangedFiles,
  hasRebaseInProgress,
  isAncestor,
  unmergedPaths,
} from "../dist/repair/git-repo-utils.js";

const savedEnv = {
  CLAWSWEEPER_STATE_DIR: process.env.CLAWSWEEPER_STATE_DIR,
  CLAWSWEEPER_PUBLISH_ROOT: process.env.CLAWSWEEPER_PUBLISH_ROOT,
  CLAWSWEEPER_PUBLISH_BRANCH: process.env.CLAWSWEEPER_PUBLISH_BRANCH,
};

delete process.env.CLAWSWEEPER_STATE_DIR;
delete process.env.CLAWSWEEPER_PUBLISH_ROOT;
delete process.env.CLAWSWEEPER_PUBLISH_BRANCH;

test.after(() => {
  restoreEnv("CLAWSWEEPER_STATE_DIR", savedEnv.CLAWSWEEPER_STATE_DIR);
  restoreEnv("CLAWSWEEPER_PUBLISH_ROOT", savedEnv.CLAWSWEEPER_PUBLISH_ROOT);
  restoreEnv("CLAWSWEEPER_PUBLISH_BRANCH", savedEnv.CLAWSWEEPER_PUBLISH_BRANCH);
});

test("unmerged path listing fails closed and conflict continuation keeps quoted paths", () => {
  const missing = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-not-a-repo-"));
  assert.throws(() => unmergedPaths(missing), /not a git repository|failed to list unmerged paths/);

  const { work } = fixtureRepo();
  const weird = "café.ts";
  runGit(["checkout", "-b", "feature"], work);
  fs.writeFileSync(path.join(work, weird), "feature\n");
  runGit(["add", weird], work);
  runGit(["commit", "-m", "feature conflict"], work);
  runGit(["checkout", "main"], work);
  fs.writeFileSync(path.join(work, weird), "main\n");
  runGit(["add", weird], work);
  runGit(["commit", "-m", "main conflict"], work);
  runGit(["push", "origin", "main"], work);
  runGit(["checkout", "feature"], work);
  const rebase = spawnSync("git", ["rebase", "origin/main"], { cwd: work, encoding: "utf8" });
  assert.notEqual(rebase.status, 0);
  assert.equal(hasRebaseInProgress(work), true);

  assert.throws(
    () => completeRebaseIfResolved({ targetDir: work }),
    /rebase conflicts remain unresolved/,
  );
  assert.match(fs.readFileSync(path.join(work, weird), "utf8"), /<<<<<<< /);
  assert.equal(hasRebaseInProgress(work), true);
});

test("changed-file listing keeps unstaged paths and rejects option-like revisions", () => {
  const { work } = fixtureRepo();
  fs.mkdirSync(path.join(work, "src"));
  fs.writeFileSync(path.join(work, "src/foo.test.ts"), "next\n");
  runGit(["mv", "shared.txt", "renamed.txt"], work);

  const files = gitChangedFiles(work, "main");
  assert.ok(files.includes("src/foo.test.ts"), `missing unstaged path in ${files.join(", ")}`);
  assert.ok(files.includes("renamed.txt"), `missing rename in ${files.join(", ")}`);
  assert.equal(
    files.some((file) => file.startsWith("M ") || file.startsWith('"')),
    false,
  );

  assert.throws(
    () => gitChangedFiles(work, "main:refs/heads/evil"),
    /unsafe git base branch/,
  );
  assert.throws(
    () => isAncestor({ targetDir: work, ancestor: "--version", descendant: "HEAD" }),
    /unsafe git revision/,
  );
});

test("unrelated histories are not treated as a publishable base diff", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-unrelated-"));
  const remote = path.join(root, "origin.git");
  const work = path.join(root, "work");
  runGit(["init", "--bare", "--initial-branch=main", remote]);
  fs.mkdirSync(work);
  runGit(["init", "--initial-branch=main"], work);
  configureUser(work);
  runGit(["remote", "add", "origin", remote], work);
  fs.writeFileSync(path.join(work, "a.txt"), "a\n");
  runGit(["add", "a.txt"], work);
  runGit(["commit", "-m", "base"], work);
  runGit(["push", "-u", "origin", "main"], work);
  runGit(["checkout", "--orphan", "topic"], work);
  fs.writeFileSync(path.join(work, "b.txt"), "b\n");
  runGit(["add", "b.txt"], work);
  runGit(["commit", "-m", "topic"], work);
  runGit(["fetch", "origin", "main:refs/remotes/origin/main"], work);

  assert.throws(() => branchHasBaseDiff({ targetDir: work, baseBranch: "main" }), /no merge base/);
});

test("publish paths cannot escape their prefix or skip CI through dot segments", () => {
  assert.throws(
    () => commitMessageForPublishedPaths("chore: update records", ["jobs/../src/limits.ts"]),
    /unsafe publish path/,
  );
  assert.equal(
    commitMessageForPublishedPaths("chore: update records", ["records/openclaw/items/1.md"]),
    "chore: update records\n\n[skip ci]",
  );

  const state = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-state-"));
  runGit(["init", "--initial-branch=state"], state);
  configureUser(state);
  fs.mkdirSync(path.join(state, "jobs"));
  fs.writeFileSync(path.join(state, "jobs/keep.md"), "keep\n");
  runGit(["add", "."], state);
  runGit(["commit", "-m", "state"], state);
  assert.equal(fs.existsSync(path.join(state, ".git", "HEAD")), true);

  process.env.CLAWSWEEPER_STATE_DIR = state;
  try {
    assert.throws(() => syncPublishPaths(["jobs/../.git"]), /unsafe publish path/);
    assert.equal(fs.existsSync(path.join(state, ".git", "HEAD")), true);
    assert.equal(fs.readFileSync(path.join(state, "jobs/keep.md"), "utf8"), "keep\n");
  } finally {
    delete process.env.CLAWSWEEPER_STATE_DIR;
  }
});

test("publish refspecs reject branch and remote option injection", () => {
  const { work } = fixtureRepo();
  withCwd(work, () => {
    assert.throws(() => pushCommit({ remote: "--force", branch: "main" }), /unsafe publish remote/);
    assert.throws(
      () => pushCommit({ remote: "origin", branch: "main:refs/heads/evil" }),
      /unsafe publish branch/,
    );
  });
  const heads = runGit(["--git-dir", path.join(path.dirname(work), "origin.git"), "branch"], work);
  assert.equal(heads.includes("evil"), false);
});

function fixtureRepo(): { root: string; work: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "clawsweeper-slice-f-"));
  const remote = path.join(root, "origin.git");
  const work = path.join(root, "work");
  runGit(["init", "--bare", "--initial-branch=main", remote]);
  fs.mkdirSync(work);
  runGit(["init", "--initial-branch=main"], work);
  configureUser(work);
  runGit(["remote", "add", "origin", remote], work);
  fs.writeFileSync(path.join(work, "shared.txt"), "base\n");
  runGit(["add", "shared.txt"], work);
  runGit(["commit", "-m", "base"], work);
  runGit(["push", "-u", "origin", "main"], work);
  return { root, work };
}

function configureUser(cwd: string): void {
  runGit(["config", "user.name", "ClawSweeper Test"], cwd);
  runGit(["config", "user.email", "clawsweeper-test@example.com"], cwd);
}

function withCwd<T>(cwd: string, callback: () => T): T {
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    return callback();
  } finally {
    process.chdir(previous);
  }
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function runGit(args: string[], cwd: string): string {
  const child = spawnSync("git", args, { cwd, encoding: "utf8", env: process.env });
  assert.equal(
    child.status,
    0,
    `git ${args.join(" ")} failed\n${child.stderr ?? ""}\n${child.stdout ?? ""}`,
  );
  return child.stdout ?? "";
}
