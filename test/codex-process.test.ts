import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

import {
  codexProcessCommand,
  codexProcessErrorCode,
  codexSpawnInvocation,
  runCodexProcess,
} from "../dist/codex-process.js";

const tmpPrefix = join(tmpdir(), "clawsweeper-codex-process-test-");

function fakeCodexCommand(root: string, name: string, body: string): string {
  const scriptPath = join(root, `${name}.cjs`);
  writeFileSync(scriptPath, body);
  if (process.platform === "win32") {
    const commandPath = join(root, `${name}.cmd`);
    writeFileSync(commandPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
    return commandPath;
  }
  const commandPath = join(root, name);
  writeFileSync(commandPath, `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  return commandPath;
}

test("Codex process resolves command overrides and escaped Windows launchers", () => {
  assert.equal(codexProcessCommand({}), "codex");
  assert.equal(codexProcessCommand({ CODEX_BIN: "  custom-codex  " }), "custom-codex");
  assert.deepEqual(codexSpawnInvocation(["exec", "-"], { CODEX_BIN: "codex" }, "linux"), {
    command: "codex",
    args: ["exec", "-"],
  });
  const escaped = codexSpawnInvocation(
    ["space value", "a&b"],
    {
      CODEX_BIN: String.raw`C:\repo\node_modules\.bin\codex.cmd`,
      systemroot: String.raw`C:\Windows`,
    },
    "win32",
  );
  assert.match(escaped.command, /C:\\Windows[\\/]System32[\\/]cmd\.exe/);
  assert.deepEqual(escaped.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.match(escaped.args[3] ?? "", /codex\.cmd/);
  assert.match(escaped.args[3] ?? "", /\^\^\^"space\^\^\^ value\^\^\^"/);
  assert.match(escaped.args[3] ?? "", /\^\^\^"a\^\^\^&b\^\^\^"/);
  assert.equal(escaped.windowsVerbatimArguments, true);
  const root = mkdtempSync(tmpPrefix);
  const binDir = join(root, "bin");
  mkdirSync(binDir);
  writeFileSync(join(binDir, "codex.cmd"), "@echo off\r\n");
  try {
    const invocation = codexSpawnInvocation(
      ["exec"],
      {
        CODEX_BIN: "codex",
        Path: binDir,
        PATHEXT: ".CMD",
        SystemRoot: String.raw`C:\Windows`,
      },
      "win32",
      root,
    );
    assert.match(invocation.command, /C:\\Windows[\\/]System32[\\/]cmd\.exe/);
    assert.match(invocation.args[3] ?? "", /codex\.cmd/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.throws(
    () =>
      codexSpawnInvocation(
        ["exec"],
        { CODEX_BIN: "codex", Path: "", SystemRoot: String.raw`C:\Windows` },
        "win32",
      ),
    /Unable to resolve Windows Codex command/,
  );
});

test("Codex process resolves extensionless Windows node shebang shims", () => {
  const root = mkdtempSync(tmpPrefix);
  const binDir = join(root, "bin");
  mkdirSync(binDir);
  const codexPath = join(binDir, "codex");
  writeFileSync(codexPath, "#!/usr/bin/env node\r\n");
  try {
    const invocation = codexSpawnInvocation(
      ["exec", "-"],
      {
        CODEX_BIN: "codex",
        Path: binDir,
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
        SystemRoot: String.raw`C:\Windows`,
      },
      "win32",
      root,
    );

    assert.equal(invocation.command, process.execPath);
    assert.deepEqual(invocation.args, [codexPath, "exec", "-"]);
    assert.equal(invocation.windowsVerbatimArguments, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex process uses CODEX_BIN and preserves argv and stdin delivery", () => {
  const root = mkdtempSync(tmpPrefix);
  const binDir = join(root, "custom codex bin");
  const markerPath = join(root, "stdin.txt");
  const argvPath = join(root, "argv.json");
  const scriptPath = join(root, "fake-codex.js");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(
    scriptPath,
    `const fs = require("node:fs");
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.CODEX_TEST_STDIN_PATH, input);
fs.writeFileSync(process.env.CODEX_TEST_ARGV_PATH, JSON.stringify(process.argv.slice(2)));
process.stdout.write("custom-codex-ok");
`,
  );
  const codexPath =
    process.platform === "win32" ? join(binDir, "custom-codex.cmd") : join(binDir, "custom-codex");
  if (process.platform === "win32") {
    writeFileSync(codexPath, `@echo off\r\nnode "%~dp0\\..\\fake-codex.js" %*\r\n`);
  } else {
    writeFileSync(codexPath, `#!/usr/bin/env node\n${readFileSync(scriptPath, "utf8")}`, {
      mode: 0o755,
    });
  }

  try {
    const result = runCodexProcess({
      args: ["exec", "--cd", join(root, "directory with spaces"), "a&b", "-"],
      cwd: root,
      env: {
        ...process.env,
        CODEX_BIN: codexPath,
        CODEX_TEST_ARGV_PATH: argvPath,
        CODEX_TEST_STDIN_PATH: markerPath,
      },
      input: "prompt over stdin",
      timeoutMs: 10_000,
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.error, undefined);
    assert.match(result.stdout, /custom-codex-ok/);
    assert.equal(existsSync(markerPath), true);
    assert.equal(readFileSync(markerPath, "utf8"), "prompt over stdin");
    assert.deepEqual(JSON.parse(readFileSync(argvPath, "utf8")), [
      "exec",
      "--cd",
      join(root, "directory with spaces"),
      "a&b",
      "-",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex process captures bounded rolling tails without terminating large output", () => {
  const root = mkdtempSync(tmpPrefix);
  const binDir = join(root, "bin");
  const stdoutPath = join(root, "codex.stdout.log");
  const stderrPath = join(root, "codex.stderr.log");
  mkdirSync(binDir, { recursive: true });
  const codexPath = join(binDir, "codex");
  writeFileSync(
    codexPath,
    `#!/usr/bin/env node
process.stdout.write("s".repeat(16 * 1024 * 1024) + "stdout-tail-marker");
process.stderr.write("e".repeat(16 * 1024 * 1024) + "stderr-tail-marker");
`,
  );
  chmodSync(codexPath, 0o755);

  try {
    const result = runCodexProcess({
      args: [],
      cwd: root,
      env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}` },
      input: "",
      timeoutMs: 10_000,
      tailBytes: 4096,
      stdoutPath,
      stderrPath,
    });

    assert.equal(result.status, 0);
    assert.equal(result.signal, null);
    assert.equal(result.error, undefined);
    assert.ok(Buffer.byteLength(result.stdout) <= 4096);
    assert.ok(Buffer.byteLength(result.stderr) <= 4096);
    assert.match(result.stdout, /stdout-tail-marker$/);
    assert.match(result.stderr, /stderr-tail-marker$/);
    assert.equal(readFileSync(stdoutPath, "utf8").length, 16 * 1024 * 1024 + 18);
    assert.equal(readFileSync(stderrPath, "utf8").length, 16 * 1024 * 1024 + 18);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex process caps durable logs while preserving the final output tail", () => {
  const root = mkdtempSync(tmpPrefix);
  const binDir = join(root, "bin");
  const stdoutPath = join(root, "codex.stdout.log");
  const stderrPath = join(root, "codex.stderr.log");
  mkdirSync(binDir, { recursive: true });
  const codexPath = join(binDir, "codex");
  writeFileSync(
    codexPath,
    `#!/usr/bin/env node
process.stdout.write("s".repeat(2 * 1024 * 1024) + "stdout-tail-marker");
process.stderr.write("e".repeat(2 * 1024 * 1024) + "stderr-tail-marker");
`,
  );
  chmodSync(codexPath, 0o755);

  try {
    const outputFileBytes = 1024 * 1024;
    const result = runCodexProcess({
      args: [],
      cwd: root,
      env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}` },
      input: "",
      timeoutMs: 10_000,
      tailBytes: 4096,
      outputFileBytes,
      stdoutPath,
      stderrPath,
    });

    assert.equal(result.status, 0);
    assert.match(result.stdout, /stdout-tail-marker$/);
    assert.match(result.stderr, /stderr-tail-marker$/);
    for (const [filePath, tailMarker] of [
      [stdoutPath, "stdout-tail-marker"],
      [stderrPath, "stderr-tail-marker"],
    ] as const) {
      const output = readFileSync(filePath);
      assert.equal(output.length, outputFileBytes);
      assert.match(output.toString("utf8"), /Codex output truncated; final tail follows/);
      assert.match(output.toString("utf8"), new RegExp(`${tailMarker}$`));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex process preserves timeout errors and kills a child that ignores SIGTERM", () => {
  const root = mkdtempSync(tmpPrefix);
  const binDir = join(root, "node_modules", ".bin");
  const pidPath = join(root, "codex.pid");
  mkdirSync(binDir, { recursive: true });
  const scriptPath = join(root, "timeout-codex.cjs");
  writeFileSync(
    scriptPath,
    `
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: "ignore",
});
fs.writeFileSync(
  process.env.CODEX_TEST_PID_PATH,
  JSON.stringify({ child: process.pid, grandchild: grandchild.pid }),
);
process.stderr.write("timeout-tail-marker\\n");
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`,
  );
  const codexPath =
    process.platform === "win32" ? join(binDir, "codex.cmd") : join(binDir, "codex");
  if (process.platform === "win32") {
    writeFileSync(codexPath, `@echo off\r\nnode "%~dp0\\..\\..\\timeout-codex.cjs" %*\r\n`);
  } else {
    writeFileSync(codexPath, `#!/usr/bin/env node\n${readFileSync(scriptPath, "utf8")}`, {
      mode: 0o755,
    });
  }

  try {
    const result = runCodexProcess({
      args: [],
      cwd: root,
      env: {
        ...process.env,
        CODEX_BIN: codexPath,
        CODEX_TEST_PID_PATH: pidPath,
      },
      input: "",
      timeoutMs: 5000,
    });

    assert.equal(codexProcessErrorCode(result.error), "ETIMEDOUT", JSON.stringify(result));
    assert.match(result.stderr, /timeout-tail-marker/);
    const pids = JSON.parse(readFileSync(pidPath, "utf8")) as {
      child: number;
      grandchild: number;
    };
    for (const pid of [pids.child, pids.grandchild]) {
      assert.throws(
        () => process.kill(pid, 0),
        (error: unknown) => (error as NodeJS.ErrnoException).code === "ESRCH",
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex app-server mode persists and resumes a thread", () => {
  const root = mkdtempSync(tmpPrefix);
  const binDir = join(root, "node_modules", ".bin");
  const statePath = join(root, "session", "state.json");
  const outputPath = join(root, "last-message.json");
  const requestsPath = join(root, "requests.jsonl");
  const argsPath = join(root, "args.json");
  mkdirSync(binDir, { recursive: true });
  const scriptPath = join(root, "app-server-codex.cjs");
  writeFileSync(
    scriptPath,
    `
const fs = require("node:fs");
const readline = require("node:readline");
const requestsPath = process.env.CODEX_TEST_REQUESTS_PATH;
fs.writeFileSync(process.env.CODEX_TEST_ARGS_PATH, JSON.stringify(process.argv.slice(2)));
const rl = readline.createInterface({ input: process.stdin });
function send(value) { process.stdout.write(JSON.stringify(value) + "\\n"); }
rl.on("line", (line) => {
  const message = JSON.parse(line);
  fs.appendFileSync(requestsPath, JSON.stringify(message) + "\\n");
  if (message.method === "initialize") {
    send({ id: message.id, result: { userAgent: "fake", codexHome: "/tmp", platformFamily: "unix", platformOs: "linux" } });
  } else if (message.method === "thread/start") {
    send({ id: message.id, result: { thread: { id: "thread-1", sessionId: "session-1" } } });
  } else if (message.method === "thread/resume") {
    send({ id: message.id, result: { thread: { id: message.params.threadId, sessionId: "session-1" } } });
  } else if (message.method === "turn/start") {
    send({ id: message.id, result: { turn: { id: "turn-1", status: "inProgress", items: [] } } });
    setTimeout(() => {
      send({ method: "item/completed", params: {
        threadId: "thread-1",
        turnId: "turn-1",
        completedAtMs: Date.now(),
        item: { type: "agentMessage", id: "message-1", text: '{"status":"planned"}' }
      } });
      send({ method: "turn/completed", params: {
        threadId: "thread-1",
        turn: { id: "turn-1", status: "completed", items: [] }
      } });
    }, 5);
  }
});
`,
  );
  const codexPath =
    process.platform === "win32" ? join(binDir, "codex.cmd") : join(binDir, "codex");
  if (process.platform === "win32") {
    writeFileSync(codexPath, `@echo off\r\nnode "%~dp0\\..\\..\\app-server-codex.cjs" %*\r\n`);
  } else {
    writeFileSync(codexPath, `#!/usr/bin/env node\n${readFileSync(scriptPath, "utf8")}`, {
      mode: 0o755,
    });
  }
  const env = {
    ...process.env,
    CODEX_BIN: codexPath,
    CODEX_TEST_ARGS_PATH: argsPath,
    CODEX_TEST_REQUESTS_PATH: requestsPath,
  };

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = runCodexProcess({
        args: [
          "exec",
          "--cd",
          root,
          "--sandbox",
          "workspace-write",
          "-c",
          "sandbox_workspace_write.network_access=false",
          "-c",
          'forced_login_method="chatgpt"',
          "--output-last-message",
          outputPath,
          "--json",
          "-",
        ],
        cwd: root,
        env,
        input: "Plan the repair.",
        timeoutMs: 10_000,
        appServer: { statePath, label: "test worker" },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.error, undefined);
      assert.equal(readFileSync(outputPath, "utf8"), '{"status":"planned"}');
    }

    const state = JSON.parse(readFileSync(statePath, "utf8"));
    assert.equal(state.threadId, "thread-1");
    assert.deepEqual(JSON.parse(readFileSync(argsPath, "utf8")), [
      "-c",
      'forced_login_method="chatgpt"',
      "app-server",
      "--listen",
      "stdio://",
    ]);
    const requests = readFileSync(requestsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(requests.filter((request) => request.method === "thread/start").length, 1);
    assert.equal(requests.filter((request) => request.method === "thread/resume").length, 1);
    assert.equal(requests.filter((request) => request.method === "turn/start").length, 2);
    for (const request of requests.filter((request) => request.method === "turn/start")) {
      assert.deepEqual(request.params.sandboxPolicy, {
        type: "workspaceWrite",
        writableRoots: [root],
        networkAccess: false,
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex output tails do not split a UTF-8 character", () => {
  const root = mkdtempSync(tmpPrefix);
  const stdoutPath = join(root, "codex.stdout.log");
  const codexPath = fakeCodexCommand(
    root,
    "codex",
    `process.stdout.write(${JSON.stringify("é".repeat(100) + "TAIL")});\n`,
  );

  try {
    const result = runCodexProcess({
      args: [],
      cwd: root,
      env: { ...process.env, CODEX_BIN: codexPath },
      input: "",
      timeoutMs: 10_000,
      tailBytes: 7,
      outputFileBytes: 80,
      stdoutPath,
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.error, undefined);
    assert.equal(result.stdout.includes("\uFFFD"), false);
    assert.equal(result.stdout, "éTAIL");
    const durable = readFileSync(stdoutPath, "utf8");
    assert.equal(durable.includes("\uFFFD"), false);
    assert.match(durable, /Codex output truncated; final tail follows/);
    assert.match(durable, /éTAIL$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex process does not turn a closed stdin pipe into the child result", () => {
  const root = mkdtempSync(tmpPrefix);
  const cases = [
    { name: "success", exitCode: 0 },
    { name: "failure", exitCode: 7 },
  ] as const;
  try {
    for (const entry of cases) {
      const codexPath = fakeCodexCommand(
        root,
        `${entry.name}-codex`,
        `process.stdout.write("ok-stdout\\n");
process.stderr.write("real-stderr\\n");
process.exit(${entry.exitCode});
`,
      );
      const result = runCodexProcess({
        args: [],
        cwd: root,
        env: { ...process.env, CODEX_BIN: codexPath },
        input: "x".repeat(1024 * 1024),
        timeoutMs: 10_000,
      });
      assert.equal(result.status, entry.exitCode, JSON.stringify(result));
      assert.equal(result.signal, null);
      assert.equal(result.error, undefined, JSON.stringify(result.error));
      assert.match(result.stdout, /ok-stdout/);
      assert.match(result.stderr, /real-stderr/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex app-server accepts a same-chunk turn completion for the started turn", () => {
  const root = mkdtempSync(tmpPrefix);
  const outputPath = join(root, "last-message.json");
  const codexPath = fakeCodexCommand(
    root,
    "app-server-codex",
    `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
function send(value) { process.stdout.write(JSON.stringify(value) + "\\n"); }
rl.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ id: message.id, result: { userAgent: "fake" } });
  } else if (message.method === "thread/start") {
    send({ id: message.id, result: { thread: { id: "thread-1", sessionId: "session-1" } } });
  } else if (message.method === "turn/start") {
    process.stdout.write([
      { id: message.id, result: { turn: { id: "turn-1", status: "inProgress", items: [] } } },
      { method: "item/completed", params: { turnId: "turn-1", item: { type: "agentMessage", id: "message-1", text: '{"status":"same-chunk"}' } } },
      { method: "turn/completed", params: { turn: { id: "turn-1", status: "completed", items: [] } } },
    ].map((value) => JSON.stringify(value)).join("\\n") + "\\n");
  }
});
`,
  );

  try {
    const result = runCodexProcess({
      args: [
        "exec",
        "--cd",
        root,
        "--sandbox",
        "read-only",
        "--output-last-message",
        outputPath,
        "-",
      ],
      cwd: root,
      env: { ...process.env, CODEX_BIN: codexPath },
      input: "Plan the repair.",
      timeoutMs: 2_000,
      appServer: { statePath: join(root, "state.json"), label: "same chunk" },
    });
    assert.equal(result.status, 0, JSON.stringify(result));
    assert.equal(result.error, undefined);
    assert.equal(readFileSync(outputPath, "utf8"), '{"status":"same-chunk"}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex app-server ignores a resumed thread's stale turn completion", () => {
  const root = mkdtempSync(tmpPrefix);
  const statePath = join(root, "state.json");
  const outputPath = join(root, "last-message.json");
  const requestsPath = join(root, "requests.jsonl");
  writeFileSync(
    statePath,
    JSON.stringify({ threadId: "thread-1", updatedAt: "2020-01-01T00:00:00.000Z" }),
  );
  const codexPath = fakeCodexCommand(
    root,
    "app-server-codex",
    `
const fs = require("node:fs");
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
function send(value) { process.stdout.write(JSON.stringify(value) + "\\n"); }
rl.on("line", (line) => {
  const message = JSON.parse(line);
  fs.appendFileSync(process.env.CODEX_TEST_REQUESTS_PATH, JSON.stringify(message) + "\\n");
  if (message.method === "initialize") {
    send({ id: message.id, result: { userAgent: "fake" } });
  } else if (message.method === "thread/resume") {
    process.stdout.write([
      { id: message.id, result: { thread: { id: message.params.threadId, sessionId: "session-1" } } },
      { method: "item/completed", params: { turnId: "turn-old", item: { type: "agentMessage", id: "old", text: '{"status":"stale"}' } } },
      { method: "turn/completed", params: { turn: { id: "turn-old", status: "completed", items: [] } } },
    ].map((value) => JSON.stringify(value)).join("\\n") + "\\n");
  } else if (message.method === "turn/start") {
    send({ id: message.id, result: { turn: { id: "turn-1", status: "inProgress", items: [] } } });
    setTimeout(() => {
      send({ method: "item/completed", params: { turnId: "turn-1", item: { type: "agentMessage", id: "new", text: '{"status":"fresh"}' } } });
      send({ method: "turn/completed", params: { turn: { id: "turn-1", status: "completed", items: [] } } });
    }, 200);
  }
});
`,
  );

  try {
    const result = runCodexProcess({
      args: [
        "exec",
        "--cd",
        root,
        "--sandbox",
        "read-only",
        "--output-last-message",
        outputPath,
        "-",
      ],
      cwd: root,
      env: {
        ...process.env,
        CODEX_BIN: codexPath,
        CODEX_TEST_REQUESTS_PATH: requestsPath,
      },
      input: "Review the current diff.",
      timeoutMs: 4_000,
      appServer: { statePath, label: "resume" },
    });
    assert.equal(
      result.status,
      0,
      `${result.error?.message ?? ""}\nstdout=${result.stdout}\nstderr=${result.stderr}`,
    );
    assert.equal(result.error, undefined);
    assert.equal(readFileSync(outputPath, "utf8"), '{"status":"fresh"}');
    const requests = readFileSync(requestsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(requests.filter((request) => request.method === "turn/start").length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
