import type { LooseRecord } from "./json-types.js";

export function isDeterministicRebaseOnly(fixArtifact: LooseRecord | null | undefined): boolean {
  return fixArtifact?.deterministic_rebase_only === true;
}

export function canTreatRebaseAsCompleteRepair({
  fixArtifact,
  rebaseResult,
  hasUnmergedPaths,
}: {
  fixArtifact: LooseRecord | null | undefined;
  rebaseResult: LooseRecord | null | undefined;
  hasUnmergedPaths?: boolean;
}): boolean {
  if (!isDeterministicRebaseOnly(fixArtifact)) return false;
  if (
    rebaseResult?.status === "rebased" &&
    rebaseResult.previous_head !== rebaseResult.current_head
  ) {
    return true;
  }
  // An omitted flag means the worktree was not checked. Callers that skip
  // the unmerged-path probe must not treat a conflicted rebase as finished.
  return rebaseResult?.status === "conflicts" && hasUnmergedPaths === false;
}
