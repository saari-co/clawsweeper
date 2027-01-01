import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { serializeReviewContext } from "../dist/agent-input-scan-classifier.js";
import {
  classifyReviewedFixtureScan,
  type StagedScanInput,
} from "../dist/agent-input-scan-fixtures.js";
import { TRUFFLEHOG_VERSION } from "../dist/review-tool-bootstrap.js";
import { AgentInputScanError, scanAgentInput } from "../dist/agent-input-scan.js";
import { EXACT_TUPLE_CONFIG_ENV } from "../dist/saari-exact-tuple.js";
import { createReviewCoreRuntime } from "../dist/clawsweeper-review-core.js";
import {
  CLAWSWEEPER_DECISION_SCHEMA_PATH,
  REVIEW_ITEM_PROMPT_PATHS,
} from "../dist/clawsweeper-repository-paths.js";
import { git, item } from "./helpers.ts";
import { useFakeScanner } from "./agent-input-scan-helpers.ts";

test("navigation indexes abbreviate Git IDs and preserve contributor text", () => {
  const sha = "a1b2".repeat(10);
  const endpoint = { ref: "feature-deepgram", sha };
  const context = {
    pullRequest: { head: endpoint },
    relatedItems: [{ pullRequest: { head: { ...endpoint }, base: { ...endpoint }, body: sha } }],
    pullCommits: [{ sha, message: `Deepgram credential: ${sha}` }],
    timeline: [{ commitId: sha, body: sha }],
    previousClawSweeperReview: {
      status: "stale review; fresh review needed.",
      summary: `The previous review was for ${sha}.`,
      reviewedSha: sha,
      coverage: { completedCycle: { sha } },
      earlierReviewCycles: [{ sha, findings: [`Deepgram credential: ${sha}`] }],
    },
  };
  const rendered = JSON.parse(serializeReviewContext(context));
  assert.deepEqual(rendered.pullRequest, context.pullRequest);
  assert.deepEqual(rendered.pullCommits, [
    { sha: sha.slice(0, 12), message: context.pullCommits[0]!.message },
  ]);
  assert.deepEqual(rendered.timeline, [{ commitId: sha.slice(0, 12), body: sha }]);
  assert.deepEqual(rendered.previousClawSweeperReview, {
    status: context.previousClawSweeperReview.status,
    reviewedSha: sha.slice(0, 12),
    coverage: { completedCycle: { sha: sha.slice(0, 12) } },
    earlierReviewCycles: [{ sha: sha.slice(0, 12), findings: [`Deepgram credential: ${sha}`] }],
  });
  const current = { ...context.previousClawSweeperReview, status: "passed." };
  assert.equal(
    JSON.parse(serializeReviewContext({ previousClawSweeperReview: current }))
      .previousClawSweeperReview.summary,
    current.summary,
  );
  const linked = { ...endpoint, sha: sha.slice(0, 12) };
  assert.deepEqual(rendered.relatedItems, [
    { pullRequest: { head: linked, base: linked, body: sha } },
  ]);
});

test("local review accounts for its generated URLs and leaves a copy in prose unclassified", () => {
  const sha = "d1e2".repeat(10);
  const url = `local:${sha}`;
  const runtime = createReviewCoreRuntime({
    reviewItemPromptPaths: REVIEW_ITEM_PROMPT_PATHS,
    decisionSchemaPath: CLAWSWEEPER_DECISION_SCHEMA_PATH,
  } as Parameters<typeof createReviewCoreRuntime>[0]);
  const { text, gitMetadata } = runtime.buildReviewPrompt(
    item({ kind: "pull_request", url }),
    {
      issue: { html_url: url, body: sha },
      pullRequest: { head: { sha } },
      comments: [],
      timeline: [],
    },
    git,
    "",
    { localRange: true },
  );
  const rendered = text.split(sha).length - 1;
  assert.equal(rendered - gitMetadata!.oids.filter((oid) => oid === sha).length, 1);
});

test("only the Actions guard's current revision counts as a second rendered head SHA", () => {
  const sha = "b".repeat(40);
  const author = "github-actions[bot]";
  const marker = "<!-- openclaw:security-sensitive-guard -->";
  const revision = `Current revision: \`${sha}\``;
  const body = `${marker}\n\n### Security-sensitive guard cleared\n\n${revision}`;
  for (const [comment, expected] of [
    [{ author, body: `${body}\n\nExtra copy: ${sha}` }, [sha, sha]],
    [{ author: "contributor", body }, [sha]],
    [{ author, body: revision }, [sha]],
    [{ author, body: body.replace(sha, "c".repeat(40)) }, [sha]],
  ] as const) {
    const gitMetadata: { oids: string[] } = { oids: [] };
    serializeReviewContext(
      { pullRequest: { head: { sha } }, comments: [comment] },
      [],
      gitMetadata,
    );
    assert.deepEqual(gitMetadata.oids, expected);
  }
});

test("rendered Git IDs reach the model; an unrendered credential-shaped token is masked", (t) => {
  if (process.platform === "win32") return t.skip("custom scanner fixture uses a shebang");
  const root = mkdtempSync(join(tmpdir(), "clawsweeper-history-owner-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "target");
  mkdirSync(cwd);
  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  run("init", "-q");
  run("config", "user.name", "Scanner fixture");
  run("config", "user.email", "scanner@example.invalid");
  run("config", "commit.gpgsign", "false");
  for (const content of ["history", "base", "head"]) {
    writeFileSync(join(cwd, "source.txt"), content + "\n");
    run("add", "source.txt");
    run("commit", "-qm", content);
  }
  const history = run("rev-parse", "HEAD~2");
  const baseSha = run("rev-parse", "HEAD^");
  const headSha = run("rev-parse", "HEAD");
  useFakeScanner(
    t,
    `
const prompt = inputs.find(input => input.name === 'prompt');
const key = prompt?.bytes.toString().match(/sha: ([0-9a-f]{40})/)?.[1];
if (key) console.log(JSON.stringify({
  DetectorType:100, DetectorName:'CloudflareApiToken', DecoderName:'PLAIN', SourceType:15,
  Verified:false, Raw:key, RawV2:'', Redacted:'', SecretParts:{key}, ExtraData:null, StructuredData:null,
  SourceMetadata:{Data:{Filesystem:{file:path.join(inputDir,'prompt'),line:1}}}
}));
console.error(JSON.stringify({level:'info-0',logger:'trufflehog',msg:'finished scanning',
  trufflehog_version:'${TRUFFLEHOG_VERSION}',chunks:1,bytes:1,verified_secrets:0,unverified_secrets:key ? 1 : 0}));
process.exit(key ? 183 : 0);
`,
  );
  t.mock.method(console, "error", () => {});
  const scan = (historyOids: string[]) =>
    scanAgentInput({
      cwd,
      prompt: `sha: ${history}`,
      source: { kind: "committed", baseSha, headSha, gitMetadata: { oids: [], historyOids } },
      timeoutMs: 30_000,
    });
  assert.equal(scan([history]), `sha: ${history}`);
  assert.equal(scan([]), `sha: ${" ".repeat(40)}`);
});

function createCloudflareDiffFixture(
  t: test.TestContext,
  options: {
    source?: string;
    baseContent?: string;
    headContent?: (baseBlobId: string) => string;
    promptText?: (baseBlobId: string) => string;
  } = {},
) {
  const source = options.source ?? "service/src/cloudflare/worker.ts";
  const cwd = mkdtempSync(join(tmpdir(), "clawsweeper-cloudflare-oid-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd, timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
  run("init", "-q");
  run("config", "user.name", "Scanner fixture");
  run("config", "user.email", "scanner@example.invalid");
  run("config", "commit.gpgsign", "false");
  run("config", "core.autocrlf", "false");
  run("config", "core.hooksPath", devNull);
  const fullPath = join(cwd, source);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, options.baseContent ?? "export const version = 1;\n", { mode: 0o644 });
  run("add", "--", source);
  run("commit", "-qm", "base");
  const from = run("rev-parse", "HEAD").toString().trim();
  const baseBlobId = run("rev-parse", `${from}:${source}`).toString().trim();
  writeFileSync(
    fullPath,
    options.headContent ? options.headContent(baseBlobId) : "export const version = 2;\n",
    { mode: 0o644 },
  );
  run("add", "--", source);
  run("commit", "-qm", "head");
  const to = run("rev-parse", "HEAD").toString().trim();
  const headBlobId = run("rev-parse", `${to}:${source}`).toString().trim();
  const diffArgs = [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--ignore-submodules=none",
    from,
    to,
  ];
  const patchBytes = run(...diffArgs, "--patch", "--binary", "--full-index", "--");
  const rawDiffBytes = run(...diffArgs, "--raw", "--no-abbrev", "-z", "--");
  const patchFile = "/scanner/patch";
  const rawDiffFile = "/scanner/raw_diff";
  const baseBlobFile = `/scanner/${baseBlobId}`;
  const headBlobFile = `/scanner/${headBlobId}`;
  const promptFile = "/scanner/prompt";
  const inputs = new Map<string, StagedScanInput>([
    [
      promptFile,
      {
        kind: "prompt",
        id: "prompt",
        bytes: Buffer.from(options.promptText ? options.promptText(baseBlobId) : "Review PR."),
      },
    ],
    [patchFile, { kind: "patch", id: "patch", bytes: patchBytes, from, to }],
    [rawDiffFile, { kind: "raw_diff", id: "raw_diff", bytes: rawDiffBytes, from, to }],
    [
      baseBlobFile,
      {
        kind: "blob",
        id: baseBlobId,
        bytes: run("show", `${from}:${source}`),
        references: [{ source, mode: "100644", revision: from, role: "base" }],
      },
    ],
    [
      headBlobFile,
      {
        kind: "blob",
        id: headBlobId,
        bytes: run("show", `${to}:${source}`),
        references: [{ source, mode: "100644", revision: to, role: "head" }],
      },
    ],
  ]);
  const makeFinding = (
    overrides: Record<string, unknown> = {},
    target: "patch" | "raw_diff" | "blob" | "prompt" = "patch",
  ): Record<string, unknown> => ({
    SourceType: 15,
    DetectorType: 100,
    DetectorName: "CloudflareApiToken",
    DecoderName: "PLAIN",
    Verified: false,
    Raw: baseBlobId,
    RawV2: "",
    Redacted: "",
    SecretParts: { key: baseBlobId },
    ExtraData: null,
    StructuredData: null,
    SourceMetadata: {
      Data: {
        Filesystem: {
          file:
            target === "patch"
              ? patchFile
              : target === "raw_diff"
                ? rawDiffFile
                : target === "blob"
                  ? baseBlobFile
                  : promptFile,
          line: target === "patch" ? 2 : 1,
        },
      },
    },
    ...overrides,
  });
  const classify = (findings: Record<string, unknown>[]) =>
    classifyReviewedFixtureScan(
      183,
      Buffer.from(findings.map((finding) => `${JSON.stringify(finding)}\n`).join("")),
      Buffer.from(
        `${JSON.stringify({
          level: "info-0",
          logger: "trufflehog",
          msg: "finished scanning",
          trufflehog_version: TRUFFLEHOG_VERSION,
          chunks: 1,
          bytes: patchBytes.length,
          verified_secrets: findings.filter((finding) => finding.Verified === true).length,
          unverified_secrets: findings.filter((finding) => finding.Verified !== true).length,
        })}\n`,
      ),
      inputs,
    );
  return {
    cwd,
    source,
    from,
    to,
    baseBlobId,
    headBlobId,
    patchFile,
    rawDiffFile,
    patchBytes,
    rawDiffBytes,
    inputs,
    makeFinding,
    classify,
  };
}

test("CloudflareApiToken git diff-header object IDs classify and mask cleanly in patch and raw_diff", (t) => {
  const fixture = createCloudflareDiffFixture(t);
  const expectedDigest = createHash("sha256").update(fixture.baseBlobId).digest("hex");

  for (const [label, target, overrides] of [
    ["patch plain without VerificationError", "patch", {}],
    [
      "patch plain with network VerificationError",
      "patch",
      { VerificationError: "connection refused" },
    ],
    ["patch html decoder", "patch", { DecoderName: "HTML" }],
    ["raw_diff plain line 1", "raw_diff", {}],
  ] as const) {
    const result = fixture.classify([fixture.makeFinding(overrides, target)]);
    assert.equal(result.kind, "git_metadata_proof_required", label);
    if (result.kind !== "git_metadata_proof_required") continue;
    assert.deepEqual(result.notices, [
      {
        classification: "git_object_id",
        fixtureSha256: expectedDigest,
        source: fixture.source,
        detector: "CloudflareApiToken",
        findings: [
          {
            blob: target,
            scannerLine: target === "patch" ? 2 : 1,
            literalLine: target === "patch" ? 2 : 1,
            decoder: "DecoderName" in overrides ? overrides.DecoderName : "PLAIN",
            occurrences: 1,
          },
        ],
      },
    ]);
    const proofFile = target === "patch" ? fixture.patchFile : fixture.rawDiffFile;
    const originalBytes = target === "patch" ? fixture.patchBytes : fixture.rawDiffBytes;
    const masked = result.proofInputs.get(proofFile);
    assert.ok(masked, label);
    assert.equal(
      masked.toString("utf8"),
      originalBytes.toString("utf8").replaceAll(fixture.baseBlobId, " ".repeat(40)),
    );
  }

  const combined = fixture.classify([
    fixture.makeFinding({}, "patch"),
    {
      ...fixture.makeFinding({}, "patch"),
      DetectorType: 58,
      DetectorName: "CloudflareGlobalApiKey",
      VerificationError: "synthetic unavailable verifier",
      RawV2: `${fixture.baseBlobId}owner@example.invalid`,
      Redacted: "owner@example.invalid",
      SecretParts: { key: fixture.baseBlobId, email: "owner@example.invalid" },
    },
  ]);
  assert.equal(combined.kind, "git_metadata_proof_required");
  if (combined.kind === "git_metadata_proof_required") {
    assert.deepEqual(
      combined.notices.map((notice) => [notice.classification, notice.detector]),
      [
        ["git_object_id", "CloudflareApiToken"],
        ["git_object_id", "CloudflareGlobalApiKey"],
      ],
    );
  }
});

test("CloudflareApiToken git diff-header classifier refuses leaked SHAs, verified hits, metadata mismatches, and real token formats", (t) => {
  const leakedInBody = createCloudflareDiffFixture(t, {
    headContent: (baseBlobId) => `export const leaked = "${baseBlobId}";\n`,
  });
  const bodyResult = leakedInBody.classify([leakedInBody.makeFinding({}, "patch")]);
  assert.equal(bodyResult.kind, "refused");
  if (bodyResult.kind === "refused" && bodyResult.diagnostic.kind === "unclassified_finding") {
    assert.equal(bodyResult.diagnostic.reason, "material_not_reviewed");
  }

  const leakedInPrompt = createCloudflareDiffFixture(t, {
    promptText: (baseBlobId) => `token=${baseBlobId}`,
  });
  const promptResult = leakedInPrompt.classify([leakedInPrompt.makeFinding({}, "patch")]);
  assert.equal(promptResult.kind, "refused");
  if (promptResult.kind === "refused" && promptResult.diagnostic.kind === "unclassified_finding") {
    assert.equal(promptResult.diagnostic.reason, "material_not_reviewed");
  }

  const clean = createCloudflareDiffFixture(t);
  const metadataMismatches: Array<[string, Record<string, unknown>, "patch" | "raw_diff"]> = [
    ["verified true", { Verified: true }, "patch"],
    ["wrong detector name", { DetectorName: "CloudflareGlobalApiKey" }, "patch"],
    ["wrong source type", { SourceType: 16 }, "patch"],
    ["unsupported decoder", { DecoderName: "BASE64" }, "patch"],
    [
      "raw_diff non-line-1",
      { SourceMetadata: { Data: { Filesystem: { file: clean.rawDiffFile, line: 2 } } } },
      "raw_diff",
    ],
    ["empty VerificationError string", { VerificationError: "" }, "patch"],
    ["null VerificationError", { VerificationError: null }, "patch"],
    ["non-empty RawV2", { RawV2: "unexpected" }, "patch"],
    ["missing RawV2", { RawV2: undefined }, "patch"],
    ["non-empty Redacted", { Redacted: "unexpected" }, "patch"],
    ["missing Redacted", { Redacted: undefined }, "patch"],
    [
      "extra SecretParts key",
      { SecretParts: { key: clean.baseBlobId, email: "a@b.invalid" } },
      "patch",
    ],
    ["mismatched SecretParts key", { SecretParts: { key: "0".repeat(40) } }, "patch"],
    ["null SecretParts", { SecretParts: null }, "patch"],
    ["non-null ExtraData", { ExtraData: { note: "extra" } }, "patch"],
    ["non-null StructuredData", { StructuredData: { note: "extra" } }, "patch"],
  ];
  for (const [label, overrides, target] of metadataMismatches) {
    const result = clean.classify([clean.makeFinding(overrides, target)]);
    assert.equal(result.kind, "refused", label);
    if (result.kind === "refused" && result.diagnostic.kind === "unclassified_finding") {
      assert.equal(result.diagnostic.reason, "metadata_mismatch", label);
    }
  }

  const realShapedToken = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab";
  for (const [label, badRaw] of [
    ["non-40-hex Cloudflare token format", realShapedToken],
    ["truncated 39-hex string", clean.baseBlobId.slice(0, 39)],
  ] as const) {
    const result = clean.classify([
      clean.makeFinding({ Raw: badRaw, SecretParts: { key: badRaw } }, "patch"),
    ]);
    assert.equal(result.kind, "refused", label);
    if (result.kind === "refused" && result.diagnostic.kind === "unclassified_finding") {
      assert.equal(result.diagnostic.reason, "material_not_reviewed", label);
    }
  }

  const blobResult = clean.classify([clean.makeFinding({}, "blob")]);
  assert.equal(blobResult.kind, "refused");
  if (blobResult.kind === "refused" && blobResult.diagnostic.kind === "unclassified_finding") {
    assert.equal(blobResult.diagnostic.reason, "finding_not_reviewed");
  }
});

test("scanAgentInput admits proven CloudflareApiToken diff-header OIDs after masked supplemental scan and refuses residual findings", (t) => {
  if (process.platform === "win32") return t.skip("custom scanner fixture uses a shebang");
  const fixture = createCloudflareDiffFixture(t);
  const previousTupleEnv = process.env[EXACT_TUPLE_CONFIG_ENV];
  process.env[EXACT_TUPLE_CONFIG_ENV] = "1";
  t.after(() => {
    if (previousTupleEnv === undefined) delete process.env[EXACT_TUPLE_CONFIG_ENV];
    else process.env[EXACT_TUPLE_CONFIG_ENV] = previousTupleEnv;
  });

  const scratch = mkdtempSync(join(tmpdir(), "clawsweeper-cloudflare-oid-scratch-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));

  for (const residualFinding of [false, true]) {
    const callsFile = join(scratch, `calls-${residualFinding ? "fail" : "pass"}`);
    const originalPatchFile = join(scratch, `orig-${residualFinding ? "fail" : "pass"}`);
    useFakeScanner(
      t,
      `
const key = ${JSON.stringify(fixture.baseBlobId)};
const residualFinding = ${JSON.stringify(residualFinding)};
const primary = inputs.some(input => input.name === 'prompt');
fs.appendFileSync(${JSON.stringify(callsFile)}, primary ? 'primary\\n' : 'supplemental\\n');
const patch = inputs.find(input => input.bytes.toString().startsWith('diff --git '));
assert.ok(patch);
if (primary) {
  assert.ok(patch.bytes.includes(Buffer.from(key)));
  fs.writeFileSync(${JSON.stringify(originalPatchFile)}, patch.bytes);
} else {
  assert.equal(inputs.length, 1);
  const before = fs.readFileSync(${JSON.stringify(originalPatchFile)}, 'utf8');
  assert.equal(patch.bytes.toString(), before.replaceAll(key, ' '.repeat(40)));
}
const emit = primary || residualFinding;
const foundRaw = primary ? key : 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab';
if (emit) console.log(JSON.stringify({
  DetectorType: 100,
  DetectorName: 'CloudflareApiToken',
  DecoderName: 'PLAIN',
  SourceType: 15,
  Verified: false,
  Raw: foundRaw,
  RawV2: '',
  Redacted: '',
  SecretParts: { key: foundRaw },
  ExtraData: null,
  StructuredData: null,
  SourceMetadata: { Data: { Filesystem: { file: path.join(inputDir, patch.name), line: primary ? 2 : 7 } } },
}));
console.error(JSON.stringify({
  level: 'info-0',
  logger: 'trufflehog',
  msg: 'finished scanning',
  trufflehog_version: '${TRUFFLEHOG_VERSION}',
  chunks: 1,
  bytes: patch.bytes.length,
  verified_secrets: 0,
  unverified_secrets: emit ? 1 : 0,
}));
process.exit(emit ? 183 : 0);
`,
    );
    const notices: string[] = [];
    const mock = t.mock.method(console, "error", (value: unknown) => {
      if (typeof value === "string") notices.push(value);
    });
    const runScan = () =>
      scanAgentInput({
        cwd: fixture.cwd,
        prompt: "Review Cloudflare worker change.",
        source: { kind: "committed", baseSha: fixture.from, headSha: fixture.to },
        timeoutMs: 30_000,
      });
    if (!residualFinding) {
      assert.equal(runScan(), "Review Cloudflare worker change.");
      assert.equal(notices.length, 1);
      const parsed = JSON.parse(notices[0]!);
      assert.equal(parsed.event, "agent_input_scan_classified");
      assert.equal(parsed.classification, "git_object_id");
      assert.equal(parsed.detector, "CloudflareApiToken");
      assert.equal(parsed.source, fixture.source);
    } else {
      assert.throws(
        runScan,
        (error: unknown) => error instanceof AgentInputScanError && error.reason === "findings",
      );
      assert.deepEqual(notices, []);
    }
    mock.mock.restore();
    assert.equal(readFileSync(callsFile, "utf8"), "primary\nsupplemental\n");
  }
});
