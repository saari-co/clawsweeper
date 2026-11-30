import assert from "node:assert/strict";
import test from "node:test";

import { ghRetryKind, shouldRetryGh, shouldRetryGhCommand } from "../dist/github-retry.js";

test("ambiguous transport stays retryable for GitHub reads and definite dispatch failures", () => {
  const timedOut = new Error("request timed out");
  assert.equal(ghRetryKind(timedOut), "transient");
  assert.equal(shouldRetryGh(timedOut), true);
  assert.equal(shouldRetryGhCommand(["api", "repos/saari-co/clawsweeper/commits/abc"], timedOut), true);

  const reset = new Error("read: connection reset by peer");
  assert.equal(shouldRetryGhCommand(["api", "repos/saari-co/clawsweeper/issues"], reset), true);
  assert.equal(
    shouldRetryGhCommand(
      ["api", "repos/saari-co/clawsweeper/dispatches", "--method", "POST", "--input", "-"],
      reset,
    ),
    false,
  );
  assert.equal(
    shouldRetryGhCommand(
      ["workflow", "run", "sweep.yml", "--repo", "saari-co/clawsweeper"],
      new Error("spawnSync gh ETIMEDOUT"),
    ),
    false,
  );

  const throttled = new Error("gh: HTTP 429: Too Many Requests");
  assert.equal(
    shouldRetryGhCommand(["workflow", "run", "sweep.yml", "--repo", "saari-co/clawsweeper"], throttled),
    true,
  );
  const rejected = new Error(
    "could not create workflow dispatch event: HTTP 500: Failed to run workflow dispatch",
  );
  assert.equal(ghRetryKind(rejected), "transient");
  assert.equal(
    shouldRetryGhCommand(["workflow", "run", "repair.yml", "--repo", "saari-co/clawsweeper"], rejected),
    true,
  );
});
