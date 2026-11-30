import { AUTOFIX_LABEL, AUTOMERGE_LABEL } from "./comment-router-core.js";

export const SECURITY_REPAIR_OPT_IN_LABELS = new Set([AUTOFIX_LABEL, AUTOMERGE_LABEL]);

export function hasSecurityRepairOptInLabel(labels: Iterable<unknown> | null | undefined) {
  for (const label of labels ?? []) {
    const name = String(label ?? "")
      .trim()
      .toLowerCase();
    if (SECURITY_REPAIR_OPT_IN_LABELS.has(name)) return true;
  }
  return false;
}

// Temporary execute windows must close again. An unset gate is closed; writing
// "1" back leaves CLAWSWEEPER_ALLOW_EXECUTE open after --open-execute-window.
export function restoredAutomationGateValue(previous: unknown): string {
  if (typeof previous === "string" && previous !== "") return previous;
  return "0";
}
