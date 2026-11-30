#!/usr/bin/env bash
set -euo pipefail

workflow="${1:?workflow file is required}"
expected_title="${2:?expected run title is required}"
current_run_id="${3:?current run id is required}"
required_job_name="${4:?required worker job name is required}"

# Active runs are queried by status so a long completed history cannot hide an
# older in-flight owner. A full final page means the lookup is incomplete.
for status in queued in_progress waiting pending requested; do
  page=1
  while [ "$page" -le 20 ]; do
    runs_json="$(gh api --method GET \
      "repos/${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}/actions/workflows/${workflow}/runs?status=${status}&per_page=100&page=${page}")"
    active_owner_id="$(
      jq -r --arg title "$expected_title" --arg current "$current_run_id" '
        first(
          .workflow_runs[]
          | select(.display_title == $title and .id < ($current | tonumber))
          | select(.status == "queued" or .status == "in_progress" or .status == "waiting" or .status == "pending" or .status == "requested")
          | .id
        ) // empty
      ' <<<"$runs_json"
    )"
    if [ -n "$active_owner_id" ]; then
      printf 'owner\n'
      exit 0
    fi
    count="$(jq -r '.workflow_runs | length' <<<"$runs_json")"
    if [ "$count" -lt 100 ]; then
      break
    fi
    page=$((page + 1))
  done
  if [ "$page" -gt 20 ]; then
    echo "active dispatch receipt lookup truncated for status ${status}" >&2
    exit 1
  fi
done

successful_run_ids=""
page=1
while [ "$page" -le 10 ]; do
  runs_json="$(gh api --method GET \
    "repos/${GITHUB_REPOSITORY}/actions/workflows/${workflow}/runs?per_page=100&page=${page}")"
  page_ids="$(
    jq -r --arg title "$expected_title" --arg current "$current_run_id" '
      .workflow_runs[]
      | select(.display_title == $title and .id < ($current | tonumber) and .conclusion == "success")
      | .id
    ' <<<"$runs_json"
  )"
  if [ -n "$page_ids" ]; then
    successful_run_ids="${successful_run_ids}"$'\n'"${page_ids}"
  fi
  count="$(jq -r '.workflow_runs | length' <<<"$runs_json")"
  if [ "$count" -lt 100 ]; then
    break
  fi
  page=$((page + 1))
done
while IFS= read -r run_id; do
  if [ -z "$run_id" ]; then
    continue
  fi
  jobs_json="$(gh api --method GET \
    "repos/${GITHUB_REPOSITORY}/actions/runs/${run_id}/jobs?per_page=100")"
  if jq -e --arg required "$required_job_name" \
    'any(.jobs[]; .name == $required and .conclusion == "success")' \
    <<<"$jobs_json" >/dev/null; then
    printf 'owner\n'
    exit 0
  fi
done <<<"$successful_run_ids"

printf 'none\n'
