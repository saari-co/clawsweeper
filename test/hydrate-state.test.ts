import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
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

const script = join(dirname(fileURLToPath(import.meta.url)), "../scripts/hydrate-state.ts");

function run(stateDir: string, worktree: string) {
  return spawnSync(
    process.execPath,
    [script, "--state-dir", stateDir, "--worktree", worktree],
    { encoding: "utf8" },
  );
}

test("hydrate copies generated state without deleting the previous tree first", () => {
  const root = mkdtempSync(join(tmpdir(), "clawsweeper-hydrate-"));
  const state = join(root, "state");
  const work = join(root, "work");
  try {
    mkdirSync(join(state, "records"), { recursive: true });
    mkdirSync(join(work, "records"), { recursive: true });
    writeFileSync(join(state, "records", "new.txt"), "new\n");
    writeFileSync(join(work, "records", "old.txt"), "old\n");

    const result = run(state, work);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(work, "records", "new.txt"), "utf8"), "new\n");
    assert.equal(exists(join(work, "records", "old.txt")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hydrate refuses a symlinked source tree and leaves the worktree untouched", () => {
  const root = mkdtempSync(join(tmpdir(), "clawsweeper-hydrate-"));
  const outside = mkdtempSync(join(tmpdir(), "clawsweeper-hydrate-out-"));
  const state = join(root, "state");
  const work = join(root, "work");
  try {
    mkdirSync(state);
    mkdirSync(join(work, "records"), { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    symlinkSync(outside, join(state, "records"));
    writeFileSync(join(work, "records", "keep.txt"), "keep\n");

    const result = run(state, work);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing to hydrate symlink/);
    assert.equal(lstatSync(join(work, "records")).isSymbolicLink(), false);
    assert.equal(readFileSync(join(work, "records", "keep.txt"), "utf8"), "keep\n");
    assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "secret\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("hydrate leaves the previous tree in place when the source copy fails", () => {
  const root = mkdtempSync(join(tmpdir(), "clawsweeper-hydrate-"));
  const state = join(root, "state");
  const work = join(root, "work");
  const blocked = join(state, "records", "a.txt");
  try {
    mkdirSync(join(state, "records"), { recursive: true });
    mkdirSync(join(work, "records"), { recursive: true });
    writeFileSync(blocked, "blocked\n");
    chmodSync(blocked, 0);
    writeFileSync(join(work, "records", "keep.txt"), "keep\n");

    const result = run(state, work);

    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(join(work, "records", "keep.txt"), "utf8"), "keep\n");
    assert.equal(
      readdirSync(work).some((entry) => entry.startsWith(".records.hydrate-")),
      false,
    );
  } finally {
    chmodSync(blocked, 0o644);
    rmSync(root, { recursive: true, force: true });
  }
});

test("hydrate refuses to delete generated paths when state and worktree are the same directory", () => {
  const root = mkdtempSync(join(tmpdir(), "clawsweeper-hydrate-"));
  try {
    mkdirSync(join(root, "records"));
    writeFileSync(join(root, "records", "keep.txt"), "keep\n");

    const result = run(root, root);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing to hydrate overlapping paths/);
    assert.equal(readFileSync(join(root, "records", "keep.txt"), "utf8"), "keep\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hydrate removes a missing generated path without following a destination symlink", () => {
  const root = mkdtempSync(join(tmpdir(), "clawsweeper-hydrate-"));
  const outside = mkdtempSync(join(tmpdir(), "clawsweeper-hydrate-out-"));
  const state = join(root, "state");
  const work = join(root, "work");
  try {
    mkdirSync(join(state, "jobs"), { recursive: true });
    mkdirSync(work);
    writeFileSync(join(state, "jobs", "ok.txt"), "ok\n");
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    symlinkSync(outside, join(work, "records"));

    const result = run(state, work);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(exists(join(work, "records")), false);
    assert.equal(readFileSync(join(work, "jobs", "ok.txt"), "utf8"), "ok\n");
    assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "secret\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

function exists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}
