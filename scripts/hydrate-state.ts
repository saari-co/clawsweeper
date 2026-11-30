#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

const GENERATED_PATHS = [
  "records",
  "jobs",
  "results",
  "assets",
  "apply-report.json",
  "repair-apply-report.json",
];

type Args = {
  stateDir?: string;
  worktree?: string;
};

const args = parseArgs(process.argv.slice(2));
const stateRoot = path.resolve(
  args.stateDir ?? process.env.CLAWSWEEPER_STATE_DIR ?? "../clawsweeper-state",
);
const worktreeRoot = path.resolve(args.worktree ?? process.cwd());

if (!pathExists(stateRoot)) {
  throw new Error(`State directory does not exist: ${stateRoot}`);
}

if (!GENERATED_PATHS.some((relativePath) => pathExists(path.join(stateRoot, relativePath)))) {
  throw new Error(
    `State directory has no generated paths: ${stateRoot}. Check out the generated state branch first, for example: git -C ${stateRoot} switch state`,
  );
}

for (const relativePath of GENERATED_PATHS) {
  const source = path.join(stateRoot, relativePath);
  const destination = path.join(worktreeRoot, relativePath);
  assertDisjoint(source, destination);
  if (!pathExists(source)) {
    removePath(destination);
    continue;
  }
  replaceGeneratedPath(source, destination);
}

console.log(JSON.stringify({ hydrated: GENERATED_PATHS, source: stateRoot, target: worktreeRoot }));

function parseArgs(argv: string[]): Args {
  const parsed: Args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") continue;
    if (arg === "--state-dir") parsed.stateDir = requiredValue(argv, ++index, arg);
    else if (arg === "--worktree") parsed.worktree = requiredValue(argv, ++index, arg);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return parsed;
}

function requiredValue(argv: string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
  return value;
}

function pathExists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  if (relative === "") return true;
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return false;
  }
  return true;
}

function assertDisjoint(source: string, destination: string): void {
  if (!pathExists(source) || !pathExists(destination)) return;
  let sourceReal: string;
  let destinationReal: string;
  try {
    sourceReal = realpathSync(source);
    destinationReal = realpathSync(destination);
  } catch {
    return;
  }
  if (isInside(sourceReal, destinationReal) || isInside(destinationReal, sourceReal)) {
    throw new Error(`Refusing to hydrate overlapping paths: ${source} -> ${destination}`);
  }
}

function assertSafeTree(root: string): void {
  const rootReal = realpathSync(root);
  const walk = (current: string): void => {
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to hydrate symlink: ${current}`);
    }
    const currentReal = realpathSync(current);
    if (!isInside(rootReal, currentReal)) {
      throw new Error(`Refusing to hydrate path outside source: ${current}`);
    }
    if (stat.isDirectory()) {
      for (const entry of readdirSync(current)) walk(path.join(current, entry));
      return;
    }
    if (!stat.isFile()) {
      throw new Error(`Refusing to hydrate special file: ${current}`);
    }
  };
  walk(root);
}

function removePath(target: string): void {
  if (!pathExists(target)) return;
  const stat = lstatSync(target);
  if (stat.isSymbolicLink()) {
    rmSync(target, { force: true });
    return;
  }
  rmSync(target, { force: true, recursive: true });
}

function replaceGeneratedPath(source: string, destination: string): void {
  assertSafeTree(source);
  const parent = path.dirname(destination);
  mkdirSync(parent, { recursive: true });
  const token = randomBytes(8).toString("hex");
  const base = path.basename(destination);
  const staging = path.join(parent, `.${base}.hydrate-new-${token}`);
  const backup = path.join(parent, `.${base}.hydrate-old-${token}`);
  try {
    cpSync(source, staging, { recursive: true, dereference: false, verbatimSymlinks: true });
    assertSafeTree(staging);
    if (pathExists(destination)) renameSync(destination, backup);
    renameSync(staging, destination);
  } catch (error) {
    if (pathExists(staging)) rmSync(staging, { recursive: true, force: true });
    if (!pathExists(destination) && pathExists(backup)) renameSync(backup, destination);
    throw error;
  }
  if (pathExists(backup)) rmSync(backup, { recursive: true, force: true });
}
