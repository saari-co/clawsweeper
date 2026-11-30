import fs from "node:fs";
import path from "node:path";

import type { JsonValue, LooseRecord } from "./json-types.js";
import { markdownLink, quote, tableCell } from "./publish-markdown.js";

function singleLine(value: JsonValue): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

export function renderClusterReport(report: LooseRecord) {
  const actions = report.actions
    .slice(0, 80)
    .map(
      (action: JsonValue) =>
        `| ${tableCell(action.target || "")} | ${tableCell(action.action || "")} | ${tableCell(action.status || "")} | ${tableCell(action.classification || "")} | ${tableCell(action.reason || "")} |`,
    )
    .join("\n");
  const applyActions = report.apply_actions
    .map(
      (action: JsonValue) =>
        `| ${tableCell(action.target || "")} | ${tableCell(action.action || "")} | ${tableCell(action.status || "")} | ${tableCell(action.classification || "")} | ${tableCell(action.reason || "")} |`,
    )
    .join("\n");
  const fixActions = (report.fix_actions ?? [])
    .map(
      (action: JsonValue) =>
        `| ${tableCell(action.action || "")} | ${tableCell(action.status || "")} | ${tableCell(action.target || action.pr || "")} | ${tableCell(action.branch || "")} | ${tableCell(action.reason || "")} |`,
    )
    .join("\n");
  const needsHuman =
    report.needs_human.length > 0
      ? report.needs_human.map((item: JsonValue) => `- ${tableCell(item)}`).join("\n")
      : "- none";
  return `---
repo: ${quote(report.repo)}
cluster_id: ${quote(report.cluster_id)}
mode: ${quote(report.mode)}
run_id: ${quote(report.run_id)}
run_url: ${quote(report.run_url)}
head_sha: ${quote(report.head_sha)}
workflow_conclusion: ${quote(report.workflow_conclusion)}
result_status: ${quote(report.result_status)}
published_at: ${quote(report.published_at)}
canonical: ${quote(report.canonical)}
canonical_issue: ${quote(report.canonical_issue)}
canonical_pr: ${quote(report.canonical_pr)}
actions_total: ${report.actions.length}
fix_executed: ${report.fix_counts.executed ?? 0}
fix_failed: ${report.fix_counts.failed ?? 0}
fix_blocked: ${report.fix_counts.blocked ?? 0}
apply_executed: ${report.apply_counts.executed ?? 0}
apply_blocked: ${report.apply_counts.blocked ?? 0}
apply_skipped: ${report.apply_counts.skipped ?? 0}
needs_human_count: ${report.needs_human.length}
---

# ${singleLine(report.cluster_id)}

Repo: ${singleLine(report.repo)}

Run: ${report.run_url ? markdownLink(singleLine(report.run_url), singleLine(report.run_url)) : "unknown"}

Workflow conclusion: ${singleLine(report.workflow_conclusion) || "unknown"}

Worker result: ${singleLine(report.result_status) || "unknown"}

Canonical: ${singleLine(report.canonical) || singleLine(report.canonical_issue) || singleLine(report.canonical_pr) || "unknown"}

## Summary

${report.summary || "_No summary emitted._"}

## Impact

| Metric | Count |
| --- | ---: |
| Worker actions | ${report.actions.length} |
| Fix executed | ${report.fix_counts.executed ?? 0} |
| Fix failed | ${report.fix_counts.failed ?? 0} |
| Fix blocked | ${report.fix_counts.blocked ?? 0} |
| Applied executions | ${report.apply_counts.executed ?? 0} |
| Apply blocked | ${report.apply_counts.blocked ?? 0} |
| Apply skipped | ${report.apply_counts.skipped ?? 0} |
| Needs human | ${report.needs_human.length} |

## Fix Execution Actions

| Action | Status | Target | Branch | Reason |
| --- | --- | --- | --- | --- |
${fixActions || "| _None_ |  |  |  |  |"}

## Apply Actions

| Target | Action | Status | Classification | Reason |
| --- | --- | --- | --- | --- |
${applyActions || "| _None_ |  |  |  |  |"}

## Worker Action Matrix

| Target | Action | Status | Classification | Reason |
| --- | --- | --- | --- | --- |
${actions || "| _None_ |  |  |  |  |"}

## Needs Human

${needsHuman}
`;
}

export function writeClosedRecord({
  report,
  action,
  owner,
  root,
}: {
  report: LooseRecord;
  action: LooseRecord;
  owner: string;
  root: string;
}) {
  const targetNumber = String(action.target ?? "").replace(/^#/, "");
  if (!/^\d+$/.test(targetNumber)) return;
  const closedDir = path.join(root, "jobs", owner, "closed");
  fs.mkdirSync(closedDir, { recursive: true });
  const body = `---
repo: ${quote(report.repo)}
cluster_id: ${quote(report.cluster_id)}
run_id: ${quote(report.run_id)}
target: ${quote(action.target)}
action: ${quote(action.action)}
classification: ${quote(action.classification)}
closed_at: ${quote(report.published_at)}
---

# ${singleLine(action.target)} closed by ${singleLine(report.cluster_id)}

Run: ${report.run_url ? markdownLink(singleLine(report.run_url), singleLine(report.run_url)) : "unknown"}

Reason: ${singleLine(action.reason) || "closed by ClawSweeper Repair applicator"}
`;
  fs.writeFileSync(path.join(closedDir, `${targetNumber}.md`), body, "utf8");
}
