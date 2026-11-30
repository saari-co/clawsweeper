import { execFileSync } from "node:child_process";

import { repoRoot } from "./paths.js";

export function currentProjectRepo() {
  return (
    process.env.CLAWSWEEPER_REPO ||
    process.env.GITHUB_REPOSITORY ||
    repoFromOriginRemote() ||
    "openclaw/clawsweeper"
  );
}

export function githubActionsRunUrl(runId: string) {
  return `https://github.com/${currentProjectRepo()}/actions/runs/${runId}`;
}

const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function githubRepoFromRemoteUrl(remote: string): string | null {
  const text = remote.trim().replace(/\/+$/, "");
  if (!text) return null;
  const scp = text.match(/^git@github\.com:([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
  if (scp?.[1] && GITHUB_REPO_PATTERN.test(scp[1])) return scp[1];
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "ssh:") return null;
    const host = url.hostname.toLowerCase();
    if (host !== "github.com" && host !== "ssh.github.com" && host !== "www.github.com") {
      return null;
    }
    const parts = url.pathname
      .replace(/^\/+/, "")
      .replace(/\.git$/i, "")
      .split("/")
      .filter(Boolean);
    if (parts.length !== 2) return null;
    const owner = parts[0];
    const name = parts[1];
    if (!owner || !name) return null;
    const repo = `${owner}/${name}`;
    return GITHUB_REPO_PATTERN.test(repo) ? repo : null;
  } catch {
    return null;
  }
}

function repoFromOriginRemote() {
  try {
    const remote = execFileSync("git", ["config", "--get", "remote.origin.url"], {
      cwd: repoRoot(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return githubRepoFromRemoteUrl(remote);
  } catch {
    return null;
  }
}
