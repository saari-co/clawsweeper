export type GitHubRef = {
  repo: string;
  number: number;
  url: string;
};

const REPO_SEGMENT = /^(?=.{1,100}$)[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const SAFE_HEAD_REF = /^[A-Za-z0-9._+\-/]+$/;

export function isSafeGitHubRepo(value: unknown): boolean {
  const repo = String(value ?? "");
  const slash = repo.indexOf("/");
  if (slash <= 0 || slash !== repo.lastIndexOf("/")) return false;
  const owner = repo.slice(0, slash);
  const name = repo.slice(slash + 1);
  return isSafeGitHubRepoSegment(owner) && isSafeGitHubRepoSegment(name);
}

export function isSafeGitHubHeadRef(value: unknown): boolean {
  const ref = String(value ?? "");
  if (ref.length < 1 || ref.length > 250) return false;
  if (!SAFE_HEAD_REF.test(ref)) return false;
  if (ref.startsWith("-") || ref.startsWith("/")) return false;
  if (ref.endsWith("/") || ref.endsWith(".lock")) return false;
  if (ref.includes("//") || ref.includes("..") || ref.includes("@{")) return false;
  return true;
}

export function parsePullRequestUrl(value: unknown): GitHubRef | null {
  const match = String(value ?? "")
    .trim()
    .match(/^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/i);
  if (!match) return null;
  const repo = `${match[1]}/${match[2]}`;
  const numberText = match[3]!;
  const number = safeIssueNumber(numberText);
  if (!isSafeGitHubRepo(repo) || number === null) return null;
  return {
    repo,
    number,
    url: `https://github.com/${repo}/pull/${numberText}`,
  };
}

export function pullRequestNumberFromUrl(value: unknown): number {
  return parsePullRequestUrl(value)?.number ?? 0;
}

export function parseIssueOrPullRef(value: unknown, defaultRepo = ""): GitHubRef | null {
  const text = String(value ?? "").trim();
  const urlMatch = text.match(
    /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/(?:issues|pull)\/([1-9]\d*)(?:[/?#].*)?$/i,
  );
  if (urlMatch) {
    const repo = `${urlMatch[1]}/${urlMatch[2]}`;
    const numberText = urlMatch[3]!;
    const number = safeIssueNumber(numberText);
    if (!isSafeGitHubRepo(repo) || number === null) return null;
    return {
      repo,
      number,
      url: `https://github.com/${repo}/issues/${numberText}`,
    };
  }

  const shorthand = text.match(/^#?([1-9]\d*)$/);
  const numberText = shorthand?.[1];
  const number = numberText ? safeIssueNumber(numberText) : null;
  if (!shorthand || number === null || !isSafeGitHubRepo(defaultRepo)) return null;
  return {
    repo: defaultRepo,
    number,
    url: `https://github.com/${defaultRepo}/issues/${numberText}`,
  };
}

export function issueNumberFromRef(value: unknown, expectedRepo = ""): number {
  const shorthand = String(value ?? "")
    .trim()
    .match(/^#?([1-9]\d*)$/);
  if (shorthand) return safeIssueNumber(shorthand[1]!) ?? 0;

  const parsed = parseIssueOrPullRef(value);
  if (!parsed) return 0;
  if (expectedRepo && parsed.repo.toLowerCase() !== expectedRepo.toLowerCase()) return 0;
  return parsed.number;
}

function isSafeGitHubRepoSegment(segment: string): boolean {
  if (!REPO_SEGMENT.test(segment)) return false;
  if (segment.includes("..")) return false;
  return true;
}

function safeIssueNumber(numberText: string): number | null {
  if (!/^[1-9]\d*$/.test(numberText)) return null;
  const number = Number(numberText);
  return Number.isSafeInteger(number) ? number : null;
}
