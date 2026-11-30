import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { resolveSpawnCommand, windowsSystemExecutable } from "../command.js";

const DEFAULT_COMMAND_MAX_BUFFER = 64 * 1024 * 1024;

export type CommandRunOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  maxBuffer?: number;
  timeoutMs?: number;
};

export function runCommand(
  command: string,
  commandArgs: string[],
  options: CommandRunOptions = {},
): string {
  const env = options.env ?? process.env;
  const invocation = resolveSpawnCommand(command, commandArgs, {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env,
  });
  const spawnOptions = {
    cwd: options.cwd,
    env,
    input: options.input,
    encoding: "utf8" as const,
    maxBuffer: options.maxBuffer ?? DEFAULT_COMMAND_MAX_BUFFER,
    timeout: options.timeoutMs,
    windowsHide: true,
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  };
  // Node's spawnSync types omit `detached`, but the runtime still starts a new
  // session. The child pid is then the process-group id, so a timeout can reap
  // descendants that spawnSync's own signal leaves behind.
  if (process.platform !== "win32") Object.assign(spawnOptions, { detached: true });
  const child = spawnSync(invocation.command, invocation.args, spawnOptions);
  if (commandWasKilled(child)) reapCommandProcessTree(child.pid);
  const detail = [child.stderr, child.stdout].filter(Boolean).join("\n").trim();
  if (child.error) {
    if ((child.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      const rendered = [command, ...commandArgs].join(" ");
      const message = `command timed out after ${options.timeoutMs}ms: ${rendered}`;
      throw new Error(detail ? `${message}\n${detail}` : message);
    }
    throw new Error(detail ? `${child.error.message}\n${detail}` : child.error.message);
  }
  if (child.status !== 0) {
    throw new Error(detail || `${command} exited ${child.status ?? `with signal ${child.signal}`}`);
  }
  return child.stdout ?? "";
}

function commandWasKilled(child: SpawnSyncReturns<string>): boolean {
  if (child.signal) return true;
  const code =
    child.error && typeof child.error === "object" && "code" in child.error
      ? child.error.code
      : undefined;
  return code === "ETIMEDOUT" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
}

function reapCommandProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      spawnSync(
        windowsSystemExecutable("taskkill.exe", process.env),
        ["/pid", String(pid), "/t", "/f"],
        { stdio: "ignore", windowsHide: true },
      );
    } catch {
      // The caller still reports the timeout or max-buffer failure.
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (code === "ESRCH") return;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The leader already exited.
    }
  }
}
