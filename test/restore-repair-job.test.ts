import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "../scripts/restore-repair-job.sh");

function run(cwd: string, jobPath: string, skipTarget?: string) {
  const args = skipTarget === undefined ? [script, jobPath] : [script, jobPath, skipTarget];
  return spawnSync("bash", args, { cwd, encoding: "utf8" });
}

test("restore refuses job paths that escape the inbox", () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-restore-"));
  try {
    const jobPath = "jobs/openclaw/../../out/inbox/automerge-openclaw-openclaw-1.md";
    const result = run(cwd, jobPath);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing unsafe job path/);
    assert.equal(result.stdout.includes("job_exists=0"), false);
    assert.equal(existsSync(join(cwd, "out/inbox/automerge-openclaw-openclaw-1.md")), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restore refuses to write through a symlinked owner directory", () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-restore-"));
  const outside = mkdtempSync(join(tmpdir(), "clawsweeper-restore-out-"));
  try {
    mkdirSync(join(cwd, "jobs"));
    symlinkSync(outside, join(cwd, "jobs", "evil"));
    const result = run(cwd, "jobs/evil/inbox/automerge-evil-repo-1.md");

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing unsafe job path/);
    assert.equal(existsSync(join(outside, "inbox", "automerge-evil-repo-1.md")), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("restore fails when the inbox path is already a file", () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-restore-"));
  try {
    const inbox = join(cwd, "jobs/openclaw/inbox");
    mkdirSync(join(cwd, "jobs/openclaw"), { recursive: true });
    writeFileSync(inbox, "blocked\n");
    const result = run(cwd, "jobs/openclaw/inbox/automerge-openclaw-openclaw-2.md");

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Refusing unsafe job path/);
    assert.equal(result.stdout.includes("job_exists="), false);
    assert.equal(readFileSync(inbox, "utf8"), "blocked\n");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restore does not create a job outside the owner inbox", () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-restore-"));
  try {
    const jobPath = "jobs/openclaw/inbox/extra/automerge-openclaw-openclaw-1.md";
    const result = run(cwd, jobPath);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /^job_exists=0$/m);
    assert.equal(existsSync(join(cwd, jobPath)), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restore does not materialize a job whose repo segment is dot-dot", () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-restore-"));
  try {
    const jobPath = "jobs/openclaw/inbox/automerge-openclaw-..-1.md";
    const result = run(cwd, jobPath);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /^job_exists=0$/m);
    assert.equal(existsSync(join(cwd, jobPath)), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restore keeps a missing recognized job byte-stable and leaves no partial file", () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-restore-"));
  try {
    const cases = [
      {
        jobPath: "jobs/openclaw/inbox/automerge-openclaw-openclaw-74506.md",
        repo: "repo: openclaw/openclaw",
        cluster: "cluster_id: automerge-openclaw-openclaw-74506",
        notice: "Restored automerge repair job",
      },
      {
        jobPath: "jobs/openclaw/inbox/issue-openclaw-openclaw-12.md",
        repo: "repo: openclaw/openclaw",
        cluster: "cluster_id: issue-openclaw-openclaw-12",
        notice: "Restored issue implementation job",
      },
      {
        jobPath: "jobs/saari-co/inbox/self-heal-saari-co-clawsweeper-9.md",
        repo: "repo: saari-co/clawsweeper",
        cluster: "cluster_id: self-heal-saari-co-clawsweeper-9",
        notice: "Restored self-heal repair job",
      },
    ];

    for (const entry of cases) {
      const result = run(cwd, entry.jobPath);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^job_exists=1$/m);
      assert.match(result.stdout, new RegExp(entry.notice));
      const body = readFileSync(join(cwd, entry.jobPath), "utf8");
      assert.match(body, new RegExp(`^${entry.repo}$`, "m"));
      assert.match(body, new RegExp(`^${entry.cluster}$`, "m"));
      const inbox = join(cwd, dirname(entry.jobPath));
      assert.equal(
        readdirSync(inbox).some((name) => name.includes(".restore-")),
        false,
      );
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restore does not overwrite an existing job file", () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-restore-"));
  try {
    const jobPath = "jobs/openclaw/inbox/automerge-openclaw-openclaw-74506.md";
    mkdirSync(join(cwd, "jobs/openclaw/inbox"), { recursive: true });
    writeFileSync(join(cwd, jobPath), "keep\n");
    const result = run(cwd, jobPath);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /^job_exists=1$/m);
    assert.equal(readFileSync(join(cwd, jobPath), "utf8"), "keep\n");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restore reports a safe stale job without writing it", () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-restore-"));
  try {
    const jobPath = "jobs/openclaw/inbox/cluster-001.md";
    const result = run(cwd, jobPath, "execute\n::error title=injected::owned");

    assert.equal(result.status, 0);
    assert.match(result.stdout, /^job_exists=0$/m);
    assert.match(result.stdout, /Stale repair dispatch/);
    assert.match(result.stdout, /skipping this worker\./);
    assert.equal(result.stdout.includes("::error"), false);
    assert.equal(existsSync(join(cwd, jobPath)), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
