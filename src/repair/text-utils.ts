export function compactText(value: unknown, maxLength: number) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLength) return text;
  if (maxLength <= 16) return `${text.slice(0, Math.max(0, maxLength - 3))}...`;

  const marker = " ... ";
  const available = Math.max(0, maxLength - marker.length);
  const headLength = Math.ceil(available / 2);
  const tailLength = Math.floor(available / 2);
  return `${text.slice(0, headLength)}${marker}${text.slice(text.length - tailLength)}`;
}

export function escapeRegExp(value: unknown) {
  return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function slug(value: unknown, fallback = "unknown", maxLength = 120) {
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 120;
  const cleaned = cleanSlug(value, limit);
  if (isPathSlug(cleaned)) return cleaned;
  const fallbackSlug = cleanSlug(fallback, limit);
  if (isPathSlug(fallbackSlug)) return fallbackSlug;
  return "unknown";
}

export function fencedBlock(content: string, language = ""): string {
  const text = String(content ?? "").replace(/\n$/, "");
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  const fence = "`".repeat(Math.max(3, longest + 1));
  const tag = /^[A-Za-z0-9_-]*$/.test(language) ? language : "";
  return `${fence}${tag}\n${text}\n${fence}`;
}

export function isSafeGithubOwner(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(value);
}

export function isSafeGithubRepo(value: string): boolean {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(value);
  if (!match) return false;
  return [match[1] ?? "", match[2] ?? ""].every(isSafeGithubName);
}

export function isSafeGitBranchName(value: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value)) return false;
  if (value.includes("..") || value.includes("@{") || value.endsWith("/") || value.endsWith(".")) {
    return false;
  }
  return value
    .split("/")
    .every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}

function isSafeGithubName(value: string): boolean {
  return value !== "." && value !== ".." && !value.startsWith("-");
}

function isPathSlug(value: string): boolean {
  return value.length > 0 && value !== "." && value !== "..";
}

function cleanSlug(value: unknown, maxLength: number): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/^-+|-+$/g, "");
}
