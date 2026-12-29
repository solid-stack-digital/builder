import { createHash } from "node:crypto";
import path from "node:path";
import { ConfigError } from "../../errors/ConfigError.js";

export interface ParsedGitSubmoduleEntry {
  readonly name: string;
  readonly path: string;
}

export interface SymlinkErrorContext {
  readonly sourceFile: string;
  readonly configPath: string;
  readonly stage?: string;
}

function normalizePosixRelative(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function unquoteGitConfigValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  return trimmed;
}

export function parseGitModulesContent(content: string): readonly ParsedGitSubmoduleEntry[] {
  const entries: ParsedGitSubmoduleEntry[] = [];
  let currentName: string | undefined;
  let currentPath: string | undefined;

  const flushCurrent = (): void => {
    if (currentName !== undefined && currentPath !== undefined && currentPath.length > 0) {
      entries.push({ name: currentName, path: normalizePosixRelative(currentPath) });
    }
    currentName = undefined;
    currentPath = undefined;
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const sectionMatch = /^\[submodule\s+"((?:\\.|[^"\\])+)"\]$/.exec(line);
    if (sectionMatch) {
      flushCurrent();
      const rawName = sectionMatch[1];
      if (rawName !== undefined) {
        currentName = rawName.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      }
      continue;
    }
    if (line.startsWith("[")) {
      flushCurrent();
      continue;
    }
    if (currentName === undefined) continue;
    const pathMatch = /^path\s*=\s*(.+)$/.exec(line);
    if (pathMatch && pathMatch[1] !== undefined) {
      currentPath = unquoteGitConfigValue(pathMatch[1]);
    }
  }
  flushCurrent();
  return entries;
}

export function resolveSubmoduleNameForPath(
  entries: readonly ParsedGitSubmoduleEntry[],
  submodulePath: string,
): string {
  const normalizedTarget = normalizePosixRelative(submodulePath);
  const matched = entries.find((entry) => entry.path === normalizedTarget);
  return matched ? matched.name : normalizedTarget;
}

function isAbsoluteLinkTarget(rawLinkTarget: string): boolean {
  return (
    path.isAbsolute(rawLinkTarget) ||
    rawLinkTarget.startsWith("/") ||
    rawLinkTarget.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/.test(rawLinkTarget)
  );
}

export function assertSafeSymlinkTarget(
  treeRoot: string,
  entryRelativePath: string,
  rawLinkTarget: string,
  errorContext: SymlinkErrorContext,
): void {
  if (isAbsoluteLinkTarget(rawLinkTarget)) {
    throw new ConfigError({
      sourceFile: errorContext.sourceFile,
      configPath: errorContext.configPath,
      ...(errorContext.stage ? { stage: errorContext.stage } : {}),
      composition: "mesh",
      value: rawLinkTarget,
      reason: `Committed symlink '${entryRelativePath}' escapes materialized source root (absolute target is forbidden)`,
    });
  }

  const normalizedRoot = path.resolve(treeRoot);
  const entryAbsolutePath = path.resolve(normalizedRoot, entryRelativePath);
  const resolvedTarget = path.resolve(path.dirname(entryAbsolutePath), rawLinkTarget);
  const relativeFromRoot = path.relative(normalizedRoot, resolvedTarget);
  const escapesRoot =
    relativeFromRoot === ".." ||
    relativeFromRoot.startsWith(`..${path.sep}`) ||
    relativeFromRoot.startsWith("../") ||
    path.isAbsolute(relativeFromRoot);

  if (escapesRoot) {
    throw new ConfigError({
      sourceFile: errorContext.sourceFile,
      configPath: errorContext.configPath,
      ...(errorContext.stage ? { stage: errorContext.stage } : {}),
      composition: "mesh",
      value: rawLinkTarget,
      reason: `Committed symlink '${entryRelativePath}' escapes materialized source root`,
    });
  }
}

export function computeGitSourceCacheKey(
  gitRef: string,
  repoRelativePath: string,
  resolvedSubmoduleRefs: ReadonlyMap<string, string>,
): string {
  const hash = createHash("sha256");
  hash.update(normalizePosixRelative(repoRelativePath));
  hash.update("\0");
  const sortedEntries = [...resolvedSubmoduleRefs.entries()].sort(([left], [right]) => left.localeCompare(right));
  for (const [subpath, commitSha] of sortedEntries) {
    hash.update(`${normalizePosixRelative(subpath)}=${commitSha}\0`);
  }
  const digestHex = hash.digest("hex");
  return `${gitRef.slice(0, 12)}-${digestHex.slice(0, 12)}`;
}
