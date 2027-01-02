import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
import {
  comprehensiveExactTuplePrompt,
  EXACT_TUPLE_CONFIG_ENV,
} from "../dist/saari-exact-tuple.js";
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

test("buildReviewPrompt accounts for exact-tuple base and head SHAs in gitMetadata.oids", () => {
  const baseSha = "34bc387d".repeat(5);
  const headSha = "ef5bf1a2".repeat(5);
  const runtime = createReviewCoreRuntime({
    reviewItemPromptPaths: REVIEW_ITEM_PROMPT_PATHS,
    decisionSchemaPath: CLAWSWEEPER_DECISION_SCHEMA_PATH,
  } as Parameters<typeof createReviewCoreRuntime>[0]);
  const identity = {
    repository: "openclaw/openclaw",
    repositoryId: 42,
    itemNumber: 70,
    baseSha,
    headSha,
    reviewEpoch: 1,
    reviewScope: "comprehensive" as const,
    reviewerActor: "clawsweeper[bot]",
    artifactPrefix: "openclaw",
  };
  const { text, gitMetadata } = runtime.buildReviewPrompt(
    item({ kind: "pull_request", number: 70 }),
    {
      issue: { html_url: "https://github.com/openclaw/openclaw/pull/70", body: "Bench PR." },
      pullRequest: {
        base: { ref: "main", sha: baseSha },
        head: { ref: "feat/bench-cloudflare-runtime", sha: headSha },
      },
      comments: [],
      timeline: [],
    },
    { ...git, mainSha: baseSha },
    "",
    { exactTuplePrompt: comprehensiveExactTuplePrompt(identity) },
  );
  assert.ok(gitMetadata);
  for (const sha of [baseSha, headSha]) {
    const rendered = text.split(sha).length - 1;
    const accounted = gitMetadata.oids.filter((oid) => oid === sha).length;
    assert.equal(rendered, accounted, `SHA ${sha} count mismatch`);
    assert.ok(rendered > 0);
  }
});

test("classifyReviewedFixtureScan classifies proven prompt Git OIDs for CloudflareApiToken and CloudflareGlobalApiKey and refuses unapproved cases", (t) => {
  const fixture = createCloudflareDiffFixture(t, {
    source: "runner/worker.ts",
    promptText: () =>
      JSON.stringify(
        {
          pullRequest: {
            head: {
              ref: "feat/bench-cloudflare-runtime",
              sha: "placeholder",
            },
          },
        },
        null,
        2,
      ) + "\n",
  });
  const promptText =
    JSON.stringify(
      {
        pullRequest: {
          head: {
            ref: "feat/bench-cloudflare-runtime",
            sha: fixture.to,
          },
        },
      },
      null,
      2,
    ) + "\n";
  const promptFile = "/scanner/prompt";
  const shaLine = promptText.split("\n").findIndex((line) => line.includes(fixture.to)) + 1;
  assert.ok(shaLine > 1);

  const setPrompt = (text: string, gitMetadata?: { oids: string[]; historyOids?: string[] }) => {
    fixture.inputs.set(promptFile, {
      kind: "prompt",
      id: "prompt",
      bytes: Buffer.from(text),
      ...(gitMetadata ? { gitMetadata } : {}),
    });
  };
  setPrompt(promptText, { oids: [fixture.to] });

  const expectedDigest = createHash("sha256").update(fixture.to).digest("hex");
  for (const [label, overrides] of [
    [
      "prompt plain without VerificationError",
      { Raw: fixture.to, SecretParts: { key: fixture.to } },
    ],
    [
      "prompt plain with VerificationError",
      {
        Raw: fixture.to,
        SecretParts: { key: fixture.to },
        VerificationError: "connection refused",
      },
    ],
    [
      "prompt html decoder",
      { Raw: fixture.to, SecretParts: { key: fixture.to }, DecoderName: "HTML" },
    ],
  ] as const) {
    const result = fixture.classify([
      fixture.makeFinding(
        {
          ...overrides,
          SourceMetadata: { Data: { Filesystem: { file: promptFile, line: shaLine } } },
        },
        "prompt",
      ),
    ]);
    assert.equal(result.kind, "git_metadata_proof_required", label);
    if (result.kind !== "git_metadata_proof_required") continue;
    assert.deepEqual(result.notices, [
      {
        classification: "git_object_id",
        fixtureSha256: expectedDigest,
        source: "prompt",
        detector: "CloudflareApiToken",
        findings: [
          {
            blob: "prompt",
            scannerLine: shaLine,
            literalLine: shaLine,
            decoder: "DecoderName" in overrides ? overrides.DecoderName : "PLAIN",
            occurrences: 1,
          },
        ],
      },
    ]);
    const masked = result.proofInputs.get(promptFile);
    assert.ok(masked, label);
    assert.equal(masked.toString("utf8"), promptText.replaceAll(fixture.to, " ".repeat(40)));
    assert.ok(!masked.toString("utf8").includes("_".repeat(40)));
  }

  const combinedDetectors = fixture.classify([
    fixture.makeFinding(
      {
        Raw: fixture.to,
        SecretParts: { key: fixture.to },
        DecoderName: "HTML",
        SourceMetadata: { Data: { Filesystem: { file: promptFile, line: shaLine } } },
      },
      "prompt",
    ),
    fixture.makeFinding(
      {
        DetectorType: 58,
        DetectorName: "CloudflareGlobalApiKey",
        VerificationError: "synthetic unavailable verifier",
        Raw: fixture.to,
        RawV2: `${fixture.to}owner@example.invalid`,
        Redacted: "owner@example.invalid",
        SecretParts: { key: fixture.to, email: "owner@example.invalid" },
        SourceMetadata: { Data: { Filesystem: { file: promptFile, line: shaLine } } },
      },
      "prompt",
    ),
  ]);
  assert.equal(combinedDetectors.kind, "git_metadata_proof_required");
  if (combinedDetectors.kind === "git_metadata_proof_required") {
    assert.deepEqual(
      combinedDetectors.notices.map((notice) => [
        notice.classification,
        notice.detector,
        notice.source,
      ]),
      [
        ["git_object_id", "CloudflareApiToken", "prompt"],
        ["git_object_id", "CloudflareGlobalApiKey", "prompt"],
      ],
    );
  }

  const combinedRawDiffAndPrompt = fixture.classify([
    fixture.makeFinding({}, "raw_diff"),
    fixture.makeFinding(
      {
        Raw: fixture.to,
        SecretParts: { key: fixture.to },
        DecoderName: "HTML",
        SourceMetadata: { Data: { Filesystem: { file: promptFile, line: shaLine } } },
      },
      "prompt",
    ),
  ]);
  assert.equal(combinedRawDiffAndPrompt.kind, "git_metadata_proof_required");
  if (combinedRawDiffAndPrompt.kind === "git_metadata_proof_required") {
    assert.ok(combinedRawDiffAndPrompt.proofInputs.has(fixture.rawDiffFile));
    assert.ok(combinedRawDiffAndPrompt.proofInputs.has(promptFile));
  }

  const withPickupComment = `${promptText}Head: \`${fixture.to}\`. <!-- clawsweeper-pickup item=70 -->\n`;
  setPrompt(withPickupComment, { oids: [fixture.to] });
  const pickupResult = fixture.classify([
    fixture.makeFinding(
      {
        Raw: fixture.to,
        SecretParts: { key: fixture.to },
        DecoderName: "HTML",
        SourceMetadata: { Data: { Filesystem: { file: promptFile, line: shaLine } } },
      },
      "prompt",
    ),
  ]);
  assert.equal(pickupResult.kind, "git_metadata_proof_required");
  if (pickupResult.kind === "git_metadata_proof_required") {
    const masked = pickupResult.proofInputs.get(promptFile);
    assert.ok(masked);
    assert.equal(masked.toString("utf8"), withPickupComment.replaceAll(fixture.to, " ".repeat(40)));
  }

  const unapprovedSha = "9".repeat(40);
  const realShapedToken = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab";
  for (const [label, text, gitMetadata, raw] of [
    [
      "non-OID 40-hex in prompt",
      promptText.replace(fixture.to, unapprovedSha),
      { oids: [fixture.to] },
      unapprovedSha,
    ],
    ["missing gitMetadata on prompt", promptText, undefined, fixture.to],
    ["OID only in historyOids", promptText, { oids: [], historyOids: [fixture.to] }, fixture.to],
    [
      "missing host-rendered copy when gitMetadata expects more",
      promptText,
      { oids: [fixture.to, fixture.to] },
      fixture.to,
    ],
    [
      "OID embedded inside longer token",
      promptText.replace(fixture.to, `x${fixture.to}y`),
      { oids: [fixture.to] },
      fixture.to,
    ],
    [
      "real-shaped Cloudflare token in prompt",
      promptText.replace(fixture.to, realShapedToken),
      { oids: [fixture.to] },
      realShapedToken,
    ],
  ] as const) {
    setPrompt(text, gitMetadata);
    const refused = fixture.classify([
      fixture.makeFinding(
        {
          Raw: raw,
          SecretParts: { key: raw },
          SourceMetadata: { Data: { Filesystem: { file: promptFile, line: shaLine } } },
        },
        "prompt",
      ),
    ]);
    assert.equal(refused.kind, "refused", label);
    if (refused.kind === "refused" && refused.diagnostic.kind === "unclassified_finding") {
      assert.equal(refused.diagnostic.reason, "material_not_reviewed", label);
    }
  }

  setPrompt(promptText, { oids: [fixture.to] });
  for (const [label, overrides] of [
    ["verified true on prompt", { Verified: true }],
    ["non-null ExtraData on prompt", { ExtraData: { note: "extra" } }],
    ["non-null StructuredData on prompt", { StructuredData: { note: "extra" } }],
    ["unsupported BASE64 decoder on prompt", { DecoderName: "BASE64" }],
    ["wrong DetectorName on prompt", { DetectorName: "CloudflareGlobalApiKey" }],
    ["non-empty RawV2 on prompt", { RawV2: "unexpected" }],
  ] as const) {
    const refused = fixture.classify([
      fixture.makeFinding(
        {
          Raw: fixture.to,
          SecretParts: { key: fixture.to },
          SourceMetadata: { Data: { Filesystem: { file: promptFile, line: shaLine } } },
          ...overrides,
        },
        "prompt",
      ),
    ]);
    assert.equal(refused.kind, "refused", label);
    if (refused.kind === "refused" && refused.diagnostic.kind === "unclassified_finding") {
      assert.equal(refused.diagnostic.reason, "metadata_mismatch", label);
    }
  }

  const leakedHeadInCode = createCloudflareDiffFixture(t);
  const targetSha = leakedHeadInCode.from;
  const leakedInHead = createCloudflareDiffFixture(t, {
    headContent: () => `export const leaked = "${targetSha}";\n`,
  });
  leakedInHead.inputs.set(promptFile, {
    kind: "prompt",
    id: "prompt",
    bytes: Buffer.from(promptText.replace(fixture.to, targetSha)),
    gitMetadata: { oids: [targetSha] },
  });
  const codeLeakResult = leakedInHead.classify([
    leakedInHead.makeFinding(
      {
        Raw: targetSha,
        SecretParts: { key: targetSha },
        SourceMetadata: { Data: { Filesystem: { file: promptFile, line: shaLine } } },
      },
      "prompt",
    ),
  ]);
  assert.equal(codeLeakResult.kind, "refused");
  if (
    codeLeakResult.kind === "refused" &&
    codeLeakResult.diagnostic.kind === "unclassified_finding"
  ) {
    assert.equal(codeLeakResult.diagnostic.reason, "material_not_reviewed");
  }
});

test("scanAgentInput admits proven prompt Git OIDs under reviewed fixture policy after space-masked supplemental scan and refuses residual findings", (t) => {
  if (process.platform === "win32") return t.skip("custom scanner fixture uses a shebang");
  const fixture = createCloudflareDiffFixture(t);
  const previousTupleEnv = process.env[EXACT_TUPLE_CONFIG_ENV];
  process.env[EXACT_TUPLE_CONFIG_ENV] = "1";
  t.after(() => {
    if (previousTupleEnv === undefined) delete process.env[EXACT_TUPLE_CONFIG_ENV];
    else process.env[EXACT_TUPLE_CONFIG_ENV] = previousTupleEnv;
  });

  const prompt =
    JSON.stringify(
      {
        pullRequest: {
          head: {
            ref: "feat/bench-cloudflare-runtime",
            sha: fixture.to,
          },
        },
      },
      null,
      2,
    ) + "\n";
  const scratch = mkdtempSync(join(tmpdir(), "clawsweeper-prompt-oid-scratch-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));

  for (const residualFinding of [false, true]) {
    const callsFile = join(scratch, `calls-${residualFinding ? "fail" : "pass"}`);
    useFakeScanner(
      t,
      `
const headSha = ${JSON.stringify(fixture.to)};
const residualFinding = ${JSON.stringify(residualFinding)};
const primary = inputs.some(input => input.name === 'raw_diff' || input.name === '0');
const promptInput = inputs.find(input => input.name === 'prompt');
assert.ok(promptInput);
fs.appendFileSync(${JSON.stringify(callsFile)}, primary ? 'primary\\n' : 'supplemental\\n');
if (primary) {
  assert.ok(promptInput.bytes.includes(Buffer.from(headSha)));
} else {
  assert.equal(promptInput.bytes.toString(), ${JSON.stringify(prompt.replaceAll(fixture.to, " ".repeat(40)))});
}
const emit = primary || residualFinding;
const foundRaw = primary ? headSha : 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab';
if (emit) console.log(JSON.stringify({
  DetectorType: 100,
  DetectorName: 'CloudflareApiToken',
  DecoderName: primary ? 'HTML' : 'PLAIN',
  SourceType: 15,
  Verified: false,
  Raw: foundRaw,
  RawV2: '',
  Redacted: '',
  SecretParts: { key: foundRaw },
  ExtraData: null,
  StructuredData: null,
  SourceMetadata: { Data: { Filesystem: { file: path.join(inputDir, promptInput.name), line: 5 } } },
}));
console.error(JSON.stringify({
  level: 'info-0',
  logger: 'trufflehog',
  msg: 'finished scanning',
  trufflehog_version: '${TRUFFLEHOG_VERSION}',
  chunks: 1,
  bytes: promptInput.bytes.length,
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
        prompt,
        source: {
          kind: "committed",
          baseSha: fixture.from,
          headSha: fixture.to,
          gitMetadata: { oids: [fixture.to] },
        },
        timeoutMs: 30_000,
      });
    if (!residualFinding) {
      assert.equal(runScan(), prompt);
      assert.equal(notices.length, 1);
      const parsed = JSON.parse(notices[0]!);
      assert.equal(parsed.event, "agent_input_scan_classified");
      assert.equal(parsed.classification, "git_object_id");
      assert.equal(parsed.detector, "CloudflareApiToken");
      assert.equal(parsed.source, "prompt");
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

test("real trufflehog admits proven prompt branch+SHA JSON after space-masked replay and refuses unapproved 40-hex or real tokens", (t) => {
  const versionProbe = spawnSync("trufflehog", ["--version"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (versionProbe.error || versionProbe.status !== 0) {
    return t.skip("trufflehog binary is not available on PATH");
  }
  const detectedVersion = `${versionProbe.stdout ?? ""}\n${versionProbe.stderr ?? ""}`.match(
    /trufflehog\s+(\d+\.\d+\.\d+)/i,
  )?.[1];
  const root = mkdtempSync(join(tmpdir(), "clawsweeper-real-trufflehog-prompt-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const runRealTruffleHog = (dir: string) => {
    const result = spawnSync(
      "trufflehog",
      [
        "filesystem",
        dir,
        "--results=verified,unknown,unverified",
        "--fail",
        "--fail-on-scan-errors",
        "--no-update",
        "--json",
        "--no-color",
        "--no-verification",
      ],
      { cwd: root, timeout: 30_000, maxBuffer: 1024 * 1024 },
    );
    assert.equal(result.error, undefined);
    const stderrText =
      detectedVersion && detectedVersion !== TRUFFLEHOG_VERSION
        ? result.stderr
            .toString("utf8")
            .replaceAll(
              `"trufflehog_version":"${detectedVersion}"`,
              `"trufflehog_version":"${TRUFFLEHOG_VERSION}"`,
            )
        : result.stderr.toString("utf8");
    return { status: result.status!, stdout: result.stdout, stderr: Buffer.from(stderrText) };
  };

  const headSha = "ef5bf1a26293523a7527bbf2a88d45b11f2da622";
  const nonOidSha = "8f3c91a4d7e20b56c4a91f38e2d76b05a1c84e93";
  const realShapedToken = "k8Qp3Zm9Xv2Ln7Rt4Wy6Bh1Df5Cj0Gs8Mv3Nt9Qa";

  const makePromptJson = (sha: string, extra?: string) =>
    JSON.stringify(
      {
        pullRequest: {
          head: {
            ref: "feat/bench-cloudflare-runtime",
            sha,
          },
          ...(extra ? { note: extra } : {}),
        },
      },
      null,
      2,
    ) + "\n";

  const admittedDir = join(root, "admitted");
  mkdirSync(admittedDir);
  const admittedPromptPath = join(admittedDir, "prompt");
  const admittedBytes = Buffer.from(makePromptJson(headSha));
  writeFileSync(admittedPromptPath, admittedBytes);
  const primaryAdmitted = runRealTruffleHog(admittedDir);
  assert.equal(primaryAdmitted.status, 183, "real trufflehog must reproduce DetectorType 100");
  const admittedInputs = new Map<string, StagedScanInput>([
    [
      admittedPromptPath,
      { kind: "prompt", id: "prompt", bytes: admittedBytes, gitMetadata: { oids: [headSha] } },
    ],
  ]);
  const admittedClassification = classifyReviewedFixtureScan(
    primaryAdmitted.status,
    primaryAdmitted.stdout,
    primaryAdmitted.stderr,
    admittedInputs,
  );
  assert.equal(admittedClassification.kind, "git_metadata_proof_required");
  if (admittedClassification.kind === "git_metadata_proof_required") {
    assert.equal(admittedClassification.notices[0]?.classification, "git_object_id");
    assert.equal(admittedClassification.notices[0]?.detector, "CloudflareApiToken");
    assert.equal(admittedClassification.notices[0]?.source, "prompt");
    const maskedBytes = admittedClassification.proofInputs.get(admittedPromptPath);
    assert.ok(maskedBytes);
    const proofDir = join(root, "admitted-proof");
    mkdirSync(proofDir);
    const proofPromptPath = join(proofDir, "prompt");
    writeFileSync(proofPromptPath, maskedBytes);
    const supplementalAdmitted = runRealTruffleHog(proofDir);
    assert.equal(supplementalAdmitted.status, 0);
    assert.equal(supplementalAdmitted.stdout.length, 0);
    const confirmation = classifyReviewedFixtureScan(
      supplementalAdmitted.status,
      supplementalAdmitted.stdout,
      supplementalAdmitted.stderr,
      new Map<string, StagedScanInput>([
        [proofPromptPath, { kind: "additional", id: "prompt", bytes: maskedBytes }],
      ]),
    );
    assert.equal(confirmation.kind, "classified");
  }

  for (const [label, dirName, candidate, oids] of [
    ["non-OID 40-hex next to cloudflare branch ref", "non-oid", nonOidSha, [headSha]],
    ["real-shaped token next to cloudflare branch ref", "real-token", realShapedToken, [headSha]],
  ] as const) {
    const caseDir = join(root, dirName);
    mkdirSync(caseDir);
    const casePromptPath = join(caseDir, "prompt");
    const caseBytes = Buffer.from(makePromptJson(candidate));
    writeFileSync(casePromptPath, caseBytes);
    const scanResult = runRealTruffleHog(caseDir);
    assert.equal(scanResult.status, 183, `${label}: real trufflehog must flag candidate`);
    const result = classifyReviewedFixtureScan(
      scanResult.status,
      scanResult.stdout,
      scanResult.stderr,
      new Map<string, StagedScanInput>([
        [
          casePromptPath,
          { kind: "prompt", id: "prompt", bytes: caseBytes, gitMetadata: { oids: [...oids] } },
        ],
      ]),
    );
    assert.equal(result.kind, "refused", label);
  }

  const mixedDir = join(root, "mixed");
  mkdirSync(mixedDir);
  const mixedPromptPath = join(mixedDir, "prompt");
  const mixedBytes = Buffer.from(makePromptJson(headSha, `cloudflare token=${realShapedToken}`));
  writeFileSync(mixedPromptPath, mixedBytes);
  const mixedScan = runRealTruffleHog(mixedDir);
  assert.equal(mixedScan.status, 183);
  const mixedResult = classifyReviewedFixtureScan(
    mixedScan.status,
    mixedScan.stdout,
    mixedScan.stderr,
    new Map<string, StagedScanInput>([
      [
        mixedPromptPath,
        { kind: "prompt", id: "prompt", bytes: mixedBytes, gitMetadata: { oids: [headSha] } },
      ],
    ]),
  );
  assert.equal(mixedResult.kind, "refused");
});
