import { createHash } from "node:crypto";
import type { StagedScanInput } from "./agent-input-scan-fixtures.js";

export function resolveScannedGitBlob(
  scope: Extract<StagedScanInput, { kind: "raw_diff" | "patch" }>,
  id: string,
  source: string,
  revision: string,
  role: "base" | "head",
  inputs: ReadonlyMap<string, StagedScanInput>,
  mode: "100644" | "100755" = "100644",
): { file: string; bytes: Buffer } | undefined {
  const matches = [...inputs].filter(([, entry]) => entry.kind === "blob" && entry.id === id);
  if (matches.length !== 1) return undefined;
  const [file, entry] = matches[0]!;
  if (
    entry.kind !== "blob" ||
    !entry.bytes ||
    entry.references.some(
      (reference) =>
        reference.mode !== mode ||
        !(
          (reference.role === "base" && reference.revision === scope.from) ||
          (reference.role === "head" && reference.revision === scope.to)
        ),
    ) ||
    !entry.references.some(
      (reference) =>
        reference.source === source && reference.role === role && reference.revision === revision,
    )
  )
    return undefined;
  const identity = createHash(id.length === 64 ? "sha256" : "sha1")
    .update(`blob ${entry.bytes.length}\0`)
    .update(entry.bytes)
    .digest("hex");
  return identity === id ? { file, bytes: entry.bytes } : undefined;
}

function isTokenByte(byte: number | undefined): boolean {
  return (
    byte !== undefined &&
    ((byte >= 48 && byte <= 57) ||
      (byte >= 65 && byte <= 90) ||
      (byte >= 97 && byte <= 122) ||
      byte === 95 ||
      byte === 45)
  );
}

/** Prove a complete Git object ID in prompt text matches host-rendered metadata only. */
export function resolvePromptGitObjectMetadata(
  prompt: StagedScanInput,
  oid: string,
  inputs: ReadonlyMap<string, StagedScanInput>,
): number[] | undefined {
  if (prompt.kind !== "prompt" || !prompt.bytes || !/^[0-9a-f]{40}$/.test(oid) || /^0+$/.test(oid))
    return undefined;
  const oids = prompt.gitMetadata?.oids;
  const directCount = oids?.filter((entry) => entry === oid).length ?? 0;
  if (!directCount) return undefined;
  const historyCount =
    prompt.gitMetadata?.historyOids?.filter((entry) => entry === oid).length ?? 0;
  const expected = directCount + historyCount;
  const literal = Buffer.from(oid);
  for (const input of inputs.values()) {
    if (!input.bytes) return undefined;
    if (input !== prompt && input.bytes.includes(literal)) return undefined;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(prompt.bytes);
  } catch {
    return undefined;
  }
  const literalLines: number[] = [];
  let line = 1;
  let scanned = 0;
  for (
    let at = prompt.bytes.indexOf(literal);
    at !== -1;
    at = prompt.bytes.indexOf(literal, at + 1)
  ) {
    if (
      isTokenByte(at > 0 ? prompt.bytes[at - 1] : undefined) ||
      isTokenByte(prompt.bytes[at + literal.length])
    )
      return undefined;
    for (; scanned < at; scanned++) {
      if (prompt.bytes[scanned] === 10) line++;
    }
    literalLines.push(line);
    if (literalLines.length > expected) return undefined;
  }
  return literalLines.length === expected ? literalLines : undefined;
}

/** Prove a complete Git object ID occurs only in host-generated diff metadata. */
export function resolveGitObjectMetadata(
  patch: StagedScanInput,
  oid: string,
  inputs: ReadonlyMap<string, StagedScanInput>,
): Array<{ source: string; patchLine: number }> | undefined {
  if (
    (patch.kind !== "patch" && patch.kind !== "raw_diff") ||
    !/^[0-9a-f]{40}$/.test(oid) ||
    /^0+$/.test(oid)
  )
    return undefined;
  const literal = Buffer.from(oid);
  const decode = (bytes: Buffer) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const records = new Set<string>();
  const matchedRecords = new Set<string>();
  const witnesses: Array<{ source: string; patchLine: number }> = [];
  try {
    // Native deduplication must never hide an identical credential in another
    // material. Missing retained bytes cannot establish this absence proof.
    for (const input of inputs.values()) {
      if (!input.bytes) return undefined;
      if (!input.bytes.includes(literal)) continue;
      if (input.kind !== "raw_diff" && input.kind !== "patch") return undefined;
      if (input.kind !== "raw_diff") continue;
      const fields = decode(input.bytes).split("\0");
      if (fields.pop() !== "" || fields.length % 2 !== 0) return undefined;
      const paths = new Set<string>();
      for (let i = 0; i < fields.length; i += 2) {
        const header = fields[i]!;
        const source = fields[i + 1]!;
        if (
          !/^:\d{6} \d{6} [0-9a-f]{40} [0-9a-f]{40} [AMDT]$/.test(header) ||
          !source ||
          paths.has(source) ||
          source.includes(oid) ||
          Buffer.from(source).some((byte) => byte < 32 || byte === 92) ||
          source.startsWith("/") ||
          /^[A-Za-z]:/.test(source) ||
          source
            .split("/")
            .some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
        )
          return undefined;
        paths.add(source);
        if (!header.includes(oid)) continue;
        const match =
          /^:(100644|100755|000000) (100644|100755|000000) ([0-9a-f]{40}) ([0-9a-f]{40}) ([MAD])$/.exec(
            header,
          );
        const added = match?.[5] === "A";
        const removed = match?.[5] === "D";
        const executable = match?.[1] === "100755" && match[2] === "100755" && match[5] === "M";
        const mode = executable ? "100755" : "100644";
        if (
          !match ||
          ((match[1] === "100755" || match[2] === "100755") && !executable) ||
          (match[3] !== oid && match[4] !== oid) ||
          (match[1] === "000000") !== added ||
          (match[2] === "000000") !== removed ||
          /^0+$/.test(match[3]!) !== added ||
          /^0+$/.test(match[4]!) !== removed ||
          (!added &&
            !resolveScannedGitBlob(input, match[3]!, source, input.from, "base", inputs, mode)) ||
          (!removed &&
            !resolveScannedGitBlob(input, match[4]!, source, input.to, "head", inputs, mode))
        )
          return undefined;
        if (
          (added || removed) &&
          [...inputs.values()].some(
            (candidate) =>
              "references" in candidate &&
              candidate.references.some(
                (reference) =>
                  reference.source === source &&
                  reference.revision === (added ? input.from : input.to),
              ),
          )
        )
          return undefined;
        const record = [input.from, input.to, source, ...match.slice(1)].join("\0");
        if (records.has(record)) return undefined;
        records.add(record);
        if (input === patch) witnesses.push({ source, patchLine: 1 });
      }
    }
    for (const input of inputs.values()) {
      if (input.kind !== "patch" || !input.bytes?.includes(literal)) continue;
      const lines = decode(input.bytes).split("\n");
      for (const [i, line] of lines.entries()) {
        if (!line.includes(oid)) continue;
        const match = /^index ([0-9a-f]{40})\.\.([0-9a-f]{40})(?: (100644|100755))?$/.exec(line);
        const added = lines[i - 1] === "new file mode 100644";
        const removed = lines[i - 1] === "deleted file mode 100644";
        const source = added ? lines[i + 2]?.slice(6) : lines[i + 1]?.slice(6);
        const record = [
          input.from,
          input.to,
          source,
          added ? "000000" : (match?.[3] ?? "100644"),
          removed ? "000000" : (match?.[3] ?? "100644"),
          match?.[1],
          match?.[2],
          added ? "A" : removed ? "D" : "M",
        ].join("\0");
        if (
          !match ||
          !source ||
          (match[1] !== oid && match[2] !== oid) ||
          Boolean(match[3]) === (added || removed) ||
          /^0+$/.test(match[1]!) !== added ||
          /^0+$/.test(match[2]!) !== removed ||
          lines[i - (added || removed ? 2 : 1)] !== `diff --git a/${source} b/${source}` ||
          lines[i + 1] !== (added ? "--- /dev/null" : `--- a/${source}`) ||
          lines[i + 2] !== (removed ? "+++ /dev/null" : `+++ b/${source}`) ||
          !lines[i + 3]?.startsWith("@@ ") ||
          !records.has(record) ||
          matchedRecords.has(record)
        )
          return undefined;
        matchedRecords.add(record);
        if (input === patch) witnesses.push({ source, patchLine: i + 1 });
      }
    }
  } catch {
    return undefined;
  }
  return witnesses.length && [...records].every((record) => matchedRecords.has(record))
    ? witnesses
    : undefined;
}
