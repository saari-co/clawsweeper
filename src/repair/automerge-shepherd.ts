import type { JsonValue, LooseRecord } from "./json-types.js";
import { parseTrustedAutomation } from "./comment-router-core.js";

const DEFAULT_WAIT_MS = 10 * 60 * 1000;
const DEFAULT_POLL_MS = 15 * 1000;
const TRUSTED_REVIEW_AUTHORS = new Set([
  "clawsweeper",
  "clawsweeper[bot]",
  "openclaw-clawsweeper[bot]",
]);

export function automergeShepherdWaitConfig(env: LooseRecord = process.env) {
  const maxWaitMs = positiveInt(env.CLAWSWEEPER_AUTOMERGE_SHEPHERD_WAIT_MS, DEFAULT_WAIT_MS);
  const intervalMs = Math.min(
    Math.max(positiveInt(env.CLAWSWEEPER_AUTOMERGE_SHEPHERD_POLL_MS, DEFAULT_POLL_MS), 1000),
    Math.max(maxWaitMs, 1000),
  );
  return { maxWaitMs, intervalMs };
}

export function canUseAutomergeFastRebase({
  isAutomergeRepair,
  repairStrategy,
  fixArtifact = null,
  env = process.env,
}: LooseRecord) {
  if (env.CLAWSWEEPER_AUTOMERGE_FAST_REBASE === "0") return false;
  if (isAutomergeRepair !== true || repairStrategy !== "repair_contributor_branch") return false;
  return fixArtifact?.deterministic_rebase_only === true;
}

export function automergeShepherdReadiness({
  view,
  comments,
  headSha,
}: {
  view: LooseRecord;
  comments: JsonValue[];
  headSha: string;
}) {
  if (view.state === "MERGED" || view.mergedAt) {
    return { status: "merged", reason: "pull request already merged" };
  }
  if (view.state && view.state !== "OPEN") {
    return { status: "stopped", reason: `pull request is ${String(view.state).toLowerCase()}` };
  }
  if (view.headRefOid && view.headRefOid !== headSha) {
    return {
      status: "stopped",
      reason: `head changed from ${headSha} to ${view.headRefOid}`,
    };
  }
  if (hasTrustedHumanReviewForHead(comments, headSha)) {
    return {
      status: "human",
      reason: "exact-head ClawSweeper review requires human handling",
    };
  }
  if (hasTrustedRepairRequestForHead(comments, headSha)) {
    return {
      status: "blocked",
      reason: "exact-head ClawSweeper review requires another repair",
    };
  }
  const checkBlock = checkBlockReason(view.statusCheckRollup ?? []);
  if (checkBlock.status === "blocked") return checkBlock;
  if (!hasTrustedPassForHead(comments, headSha)) {
    return { status: "waiting", reason: "waiting for exact-head ClawSweeper review pass" };
  }
  if (checkBlock.status === "waiting") return checkBlock;
  if (view.mergeable !== "MERGEABLE") {
    return { status: "waiting", reason: `mergeable state is ${view.mergeable || "unknown"}` };
  }
  const mergeStateStatus = String(view.mergeStateStatus ?? "");
  if (!["CLEAN", "HAS_HOOKS", "UNSTABLE"].includes(mergeStateStatus)) {
    return {
      status: "waiting",
      reason: `merge state status is ${mergeStateStatus || "unknown"}`,
    };
  }
  return { status: "ready", reason: "checks and exact-head review are ready" };
}

export function hasTrustedPassForHead(comments: JsonValue[], headSha: string) {
  return trustedReviewDecisionForHead(comments, headSha) === "pass";
}

export function hasTrustedRepairRequestForHead(comments: JsonValue[], headSha: string) {
  return trustedReviewDecisionForHead(comments, headSha) === "repair";
}

export function hasTrustedHumanReviewForHead(comments: JsonValue[], headSha: string) {
  return trustedReviewDecisionForHead(comments, headSha) === "human";
}

function trustedReviewDecisionForHead(comments: JsonValue[], headSha: string) {
  let latest: "human" | "pass" | "repair" | null = null;
  for (const comment of comments) {
    const command = parseTrustedAutomation(comment, {
      trustedAuthors: TRUSTED_REVIEW_AUTHORS,
    });
    if (String(command?.expected_head_sha ?? "") !== headSha) continue;
    if (command?.intent === "clawsweeper_auto_merge") latest = "pass";
    if (command?.intent === "clawsweeper_auto_repair") latest = "repair";
    if (command?.intent === "clawsweeper_needs_human") latest = "human";
  }
  return latest;
}

const FAILED_CHECK_STATES = new Set([
  "ACTION_REQUIRED",
  "CANCELLED",
  "ERROR",
  "FAILURE",
  "STARTUP_FAILURE",
  "TIMED_OUT",
]);
const PASSING_CHECK_CONCLUSIONS = new Set(["NEUTRAL", "SKIPPED", "SUCCESS"]);
const SETTLED_CHECK_STATUSES = new Set(["COMPLETED", "SUCCESS"]);

function checkBlockReason(checks: JsonValue[]) {
  if (!Array.isArray(checks) || checks.length === 0) {
    return { status: "waiting", reason: "waiting for GitHub checks" };
  }
  const pending: string[] = [];
  const failed: string[] = [];
  for (const check of latestChecks(checks)) {
    const record = check && typeof check === "object" && !Array.isArray(check) ? check : {};
    // Commit statuses expose `state`/`context`; check runs expose `status`/`conclusion`.
    const status = firstCheckText(record.status, record.state).toUpperCase();
    const conclusion = firstCheckText(record.conclusion).toUpperCase();
    const name = firstCheckText(record.name, record.context, record.workflowName) || "check";
    if (status && !SETTLED_CHECK_STATUSES.has(status)) {
      if (FAILED_CHECK_STATES.has(status)) failed.push(`${name}:${status}`);
      else pending.push(`${name}:${status}`);
      continue;
    }
    if (
      FAILED_CHECK_STATES.has(conclusion) ||
      (conclusion && !PASSING_CHECK_CONCLUSIONS.has(conclusion))
    ) {
      failed.push(`${name}:${conclusion}`);
    }
  }
  if (failed.length > 0) {
    return { status: "blocked", reason: `GitHub checks failed: ${failed.slice(0, 5).join(", ")}` };
  }
  if (pending.length > 0) {
    return {
      status: "waiting",
      reason: `waiting for GitHub checks: ${pending.slice(0, 5).join(", ")}`,
    };
  }
  return { status: "ready", reason: "" };
}

function latestChecks(checks: JsonValue[]): JsonValue[] {
  const byKey = new Map<string, JsonValue>();
  for (const check of checks) {
    const record = check && typeof check === "object" && !Array.isArray(check) ? check : {};
    const name = firstCheckText(record.name, record.context, record.workflowName).toLowerCase();
    const workflow = firstCheckText(record.workflowName).toLowerCase();
    const key = `${workflow}\n${name || "check"}`;
    const previous = byKey.get(key);
    const previousRecord =
      previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
    if (!previous || checkTime(record) >= checkTime(previousRecord)) byKey.set(key, check);
  }
  return [...byKey.values()];
}

function checkTime(record: LooseRecord): number {
  for (const field of ["completedAt", "completed_at", "startedAt", "started_at"]) {
    const parsed = Date.parse(String(record[field] ?? ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function firstCheckText(...values: JsonValue[]): string {
  for (const value of values) {
    const text = String(value ?? "").trim();
    if (text) return text;
  }
  return "";
}

function positiveInt(value: JsonValue, fallback: number) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}
