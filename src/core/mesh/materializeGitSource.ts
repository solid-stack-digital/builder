import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "../../errors/ConfigError.js";
import { canonicalPath } from "../../utils/paths.js";
import { resolveInsideProject } from "../config/pathSafety.js";
import { defaultGitCommandRunner, type GitCommandRunner } from "./gitCommandRunner.js";
import {
  assertResolvedTreeSymlinksSafe,
  assertSafeSubmoduleGitDir,
  assertSafeSymlinkTarget,
  computeGitSourceCacheKey,
  parseGitModulesContent,
  resolveSubmoduleNameForPath,
  type ParsedGitSubmoduleEntry,
} from "./gitModulesParser.js";

export const GIT_SOURCES_CACHE_RELATIVE_DIR = ".builder/git-sources";
export const MATERIALIZED_MARKER_FILENAME = ".materialized";
const GIT_BATCH_CHUNK_SIZE = 200;

export interface MaterializeGitSourceRequest {
  readonly meshDir: string;
  readonly sourceFile: string;
  readonly alias: string;
  readonly sourcePath: string;
  readonly gitRef: string;
  readonly sourceConfigPath: string;
  readonly gitRefConfigPath: string;
  readonly stage?: string;
  readonly gitRunner?: GitCommandRunner;
}

export interface MaterializedGitSource {
  readonly cacheKey: string;
  readonly cacheRootDir: string;
  readonly treeDir: string;
  readonly stateDir: string;
  readonly gitRef: string;
  readonly repoRelativePath: string;
}

interface GitTreeEntry {
  readonly mode: string;
  readonly type: "blob" | "tree" | "commit";
  readonly oid: string;
  readonly relativePath: string;
}

interface GitRepositoryInfo {
  readonly repoRoot: string;
  readonly gitCommonDir: string;
}

interface ResolvedExtractionUnit {
  readonly gitDir: string;
  readonly commitSha: string;
  readonly treeSpec: string;
  readonly targetPrefix: string;
  readonly modulesBaseDir: string;
  readonly submoduleEntries: readonly ParsedGitSubmoduleEntry[];
  readonly entries: readonly GitTreeEntry[];
}

interface ExtractionPlan {
  readonly cacheKey: string;
  readonly repoRelativePath: string;
  readonly units: readonly ResolvedExtractionUnit[];
}

interface BatchObjectRecord {
  readonly oid: string;
  readonly type: string;
  readonly content: Buffer;
}

function throwConfigError(
  request: MaterializeGitSourceRequest,
  configPath: string,
  value: string,
  reason: string,
): never {
  throw new ConfigError({
    sourceFile: request.sourceFile,
    configPath,
    ...(request.stage ? { stage: request.stage } : {}),
    composition: "mesh",
    value,
    reason,
  });
}

function assertGitAvailable(
  result: { readonly spawnError?: Error },
  request: MaterializeGitSourceRequest,
): void {
  if (!result.spawnError) return;
  const errno = (result.spawnError as NodeJS.ErrnoException).code;
  if (errno === "ENOENT") {
    throwConfigError(
      request,
      request.gitRefConfigPath,
      request.gitRef,
      `Local git executable is required to resolve gitRef '${request.gitRef}' for mesh source '${request.alias}': ${result.spawnError.message}`,
    );
  }
  throwConfigError(
    request,
    request.gitRefConfigPath,
    request.gitRef,
    `Git command failed while resolving gitRef '${request.gitRef}' for mesh source '${request.alias}': ${result.spawnError.message}`,
  );
}

function resolveGitRepository(request: MaterializeGitSourceRequest, runner: GitCommandRunner): GitRepositoryInfo {
  const result = runner(["rev-parse", "--show-toplevel", "--git-common-dir"], { cwd: request.meshDir });
  assertGitAvailable(result, request);
  if (result.status !== 0) {
    const detail = result.stderr.trim();
    throwConfigError(
      request,
      request.gitRefConfigPath,
      request.gitRef,
      `Mesh directory '${request.meshDir}' must be inside a local git repository to resolve gitRef '${request.gitRef}'${detail ? `: ${detail}` : ""}`,
    );
  }
  const lines = result.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const rawTopLevel = lines[0];
  const rawCommonDir = lines[1];
  if (!rawTopLevel || !rawCommonDir) {
    throwConfigError(
      request,
      request.gitRefConfigPath,
      request.gitRef,
      `Failed to determine git repository root and common directory from '${request.meshDir}'`,
    );
  }
  return {
    repoRoot: canonicalPath(rawTopLevel),
    gitCommonDir: canonicalPath(path.resolve(request.meshDir, rawCommonDir)),
  };
}

function resolveRepoRelativeSourcePath(
  request: MaterializeGitSourceRequest,
  repoRoot: string,
): string {
  const resolvedSource = resolveInsideProject(request.meshDir, request.sourcePath, {
    sourceFile: request.sourceFile,
    configPath: request.sourceConfigPath,
    ...(request.stage ? { stage: request.stage } : {}),
  });
  const canonicalSource = canonicalPath(resolvedSource);
  const relativeFromRepo = path.relative(repoRoot, canonicalSource);
  const escapesRepo =
    relativeFromRepo === ".." ||
    relativeFromRepo.startsWith(`..${path.sep}`) ||
    relativeFromRepo.startsWith("../") ||
    path.isAbsolute(relativeFromRepo);
  if (escapesRepo) {
    throwConfigError(
      request,
      request.sourceConfigPath,
      request.sourcePath,
      `Mesh source '${request.alias}' path '${request.sourcePath}' escapes git repository root '${repoRoot}'`,
    );
  }
  return relativeFromRepo.replace(/\\/g, "/");
}

function assertLocalCommit(
  runner: GitCommandRunner,
  gitDir: string,
  commitSha: string,
  request: MaterializeGitSourceRequest,
  reasonContext: string,
): void {
  const result = runner(["--git-dir", gitDir, "cat-file", "-t", commitSha], { cwd: request.meshDir });
  assertGitAvailable(result, request);
  if (result.status !== 0 || result.stdout.toString("utf8").trim() !== "commit") {
    throwConfigError(
      request,
      request.gitRefConfigPath,
      commitSha,
      `${reasonContext} commit '${commitSha}' is not available in local git object store '${gitDir}'. If this is a shallow clone, fetch full history (e.g., fetch-depth: 0 or 'git fetch --unshallow').`,
    );
  }
}

function parseLsTreeEntries(buffer: Buffer): readonly GitTreeEntry[] {
  const entries: GitTreeEntry[] = [];
  const rawRecords = buffer.toString("utf8").split("\0");
  for (const record of rawRecords) {
    if (!record) continue;
    const tabIndex = record.indexOf("\t");
    if (tabIndex === -1) continue;
    const header = record.slice(0, tabIndex);
    const relativePath = record.slice(tabIndex + 1);
    const parts = header.split(/\s+/);
    const mode = parts[0];
    const type = parts[1];
    const oid = parts[2];
    if (!mode || !type || !oid || !relativePath) continue;
    if (type !== "blob" && type !== "tree" && type !== "commit") continue;
    entries.push({ mode, type, oid, relativePath });
  }
  return entries;
}

function readGitModulesEntries(
  runner: GitCommandRunner,
  gitDir: string,
  commitSha: string,
  cwd: string,
): readonly ParsedGitSubmoduleEntry[] {
  const result = runner(["--git-dir", gitDir, "show", `${commitSha}:.gitmodules`], { cwd });
  if (result.spawnError || result.status !== 0) return [];
  return parseGitModulesContent(result.stdout.toString("utf8"));
}

function listTreeEntries(
  runner: GitCommandRunner,
  gitDir: string,
  treeSpec: string,
  recursive: boolean,
  request: MaterializeGitSourceRequest,
): readonly GitTreeEntry[] {
  const args = ["--git-dir", gitDir, "ls-tree", ...(recursive ? ["-r"] : []), "-z", treeSpec];
  const result = runner(args, { cwd: request.meshDir });
  assertGitAvailable(result, request);
  if (result.status !== 0) {
    const detail = result.stderr.trim();
    throwConfigError(
      request,
      request.sourceConfigPath,
      request.sourcePath,
      `Mesh source '${request.alias}' at '${request.sourcePath}' could not be read from gitRef '${request.gitRef}'${detail ? `: ${detail}` : ""}`,
    );
  }
  return parseLsTreeEntries(result.stdout);
}

function collectSubmoduleUnitsRecursive(
  runner: GitCommandRunner,
  parentUnit: ResolvedExtractionUnit,
  parentRepoSubmodulePrefix: string,
  request: MaterializeGitSourceRequest,
  units: ResolvedExtractionUnit[],
  resolvedSubmoduleRefs: Map<string, string>,
): void {
  for (const entry of parentUnit.entries) {
    if (entry.mode !== "160000" || entry.type !== "commit") continue;
    const repoSubmodulePath = parentRepoSubmodulePrefix
      ? `${parentRepoSubmodulePrefix}/${entry.relativePath}`
      : entry.relativePath;
    const targetPrefix = parentUnit.targetPrefix
      ? `${parentUnit.targetPrefix}/${entry.relativePath}`
      : entry.relativePath;
    const submoduleName = resolveSubmoduleNameForPath(parentUnit.submoduleEntries, repoSubmodulePath);
    const submoduleGitDir = assertSafeSubmoduleGitDir(parentUnit.modulesBaseDir, submoduleName, {
      sourceFile: request.sourceFile,
      configPath: request.gitRefConfigPath,
      ...(request.stage ? { stage: request.stage } : {}),
    });
    if (!fs.existsSync(submoduleGitDir)) {
      throwConfigError(
        request,
        request.gitRefConfigPath,
        entry.oid,
        `Submodule '${repoSubmodulePath}' pinned at commit '${entry.oid}' is not initialized locally (expected git dir '${submoduleGitDir}'). Run 'git submodule update --init --recursive'.`,
      );
    }
    assertLocalCommit(runner, submoduleGitDir, entry.oid, request, `Submodule '${repoSubmodulePath}'`);
    const childModulesEntries = readGitModulesEntries(runner, submoduleGitDir, entry.oid, request.meshDir);
    const childEntries = listTreeEntries(runner, submoduleGitDir, entry.oid, true, request);
    const childUnit: ResolvedExtractionUnit = {
      gitDir: submoduleGitDir,
      commitSha: entry.oid,
      treeSpec: entry.oid,
      targetPrefix,
      modulesBaseDir: path.join(submoduleGitDir, "modules"),
      submoduleEntries: childModulesEntries,
      entries: childEntries,
    };
    units.push(childUnit);
    resolvedSubmoduleRefs.set(targetPrefix, entry.oid);
    collectSubmoduleUnitsRecursive(runner, childUnit, "", request, units, resolvedSubmoduleRefs);
  }
}

function buildExtractionPlan(request: MaterializeGitSourceRequest, runner: GitCommandRunner): ExtractionPlan {
  const repoInfo = resolveGitRepository(request, runner);
  const repoRelativePath = resolveRepoRelativeSourcePath(request, repoInfo.repoRoot);
  assertLocalCommit(runner, repoInfo.gitCommonDir, request.gitRef, request, `Mesh source '${request.alias}'`);

  const rootGitModules = readGitModulesEntries(runner, repoInfo.gitCommonDir, request.gitRef, request.meshDir);
  const resolvedSubmoduleRefs = new Map<string, string>();
  const units: ResolvedExtractionUnit[] = [];

  if (!repoRelativePath) {
    const rootEntries = listTreeEntries(runner, repoInfo.gitCommonDir, request.gitRef, true, request);
    const rootUnit: ResolvedExtractionUnit = {
      gitDir: repoInfo.gitCommonDir,
      commitSha: request.gitRef,
      treeSpec: request.gitRef,
      targetPrefix: "",
      modulesBaseDir: path.join(repoInfo.gitCommonDir, "modules"),
      submoduleEntries: rootGitModules,
      entries: rootEntries,
    };
    units.push(rootUnit);
    collectSubmoduleUnitsRecursive(runner, rootUnit, "", request, units, resolvedSubmoduleRefs);
  } else {
    const parentLookup = runner(
      ["--git-dir", repoInfo.gitCommonDir, "ls-tree", "-z", request.gitRef, "--", repoRelativePath],
      { cwd: request.meshDir },
    );
    assertGitAvailable(parentLookup, request);
    if (parentLookup.status !== 0) {
      throwConfigError(
        request,
        request.sourceConfigPath,
        request.sourcePath,
        `Mesh source '${request.alias}' path '${request.sourcePath}' does not exist at gitRef '${request.gitRef}'`,
      );
    }
    const targetEntries = parseLsTreeEntries(parentLookup.stdout);
    const targetEntry = targetEntries.find((entry) => entry.relativePath === repoRelativePath);
    if (!targetEntry) {
      throwConfigError(
        request,
        request.sourceConfigPath,
        request.sourcePath,
        `Mesh source '${request.alias}' path '${request.sourcePath}' does not exist at gitRef '${request.gitRef}'`,
      );
    }
    if (targetEntry.mode === "160000" && targetEntry.type === "commit") {
      const submoduleName = resolveSubmoduleNameForPath(rootGitModules, repoRelativePath);
      const submoduleGitDir = assertSafeSubmoduleGitDir(path.join(repoInfo.gitCommonDir, "modules"), submoduleName, {
        sourceFile: request.sourceFile,
        configPath: request.gitRefConfigPath,
        ...(request.stage ? { stage: request.stage } : {}),
      });
      if (!fs.existsSync(submoduleGitDir)) {
        throwConfigError(
          request,
          request.gitRefConfigPath,
          targetEntry.oid,
          `Submodule '${repoRelativePath}' pinned at commit '${targetEntry.oid}' is not initialized locally (expected git dir '${submoduleGitDir}'). Run 'git submodule update --init --recursive'.`,
        );
      }
      assertLocalCommit(runner, submoduleGitDir, targetEntry.oid, request, `Submodule '${repoRelativePath}'`);
      const childGitModules = readGitModulesEntries(runner, submoduleGitDir, targetEntry.oid, request.meshDir);
      const childEntries = listTreeEntries(runner, submoduleGitDir, targetEntry.oid, true, request);
      const submoduleUnit: ResolvedExtractionUnit = {
        gitDir: submoduleGitDir,
        commitSha: targetEntry.oid,
        treeSpec: targetEntry.oid,
        targetPrefix: "",
        modulesBaseDir: path.join(submoduleGitDir, "modules"),
        submoduleEntries: childGitModules,
        entries: childEntries,
      };
      units.push(submoduleUnit);
      resolvedSubmoduleRefs.set("", targetEntry.oid);
      collectSubmoduleUnitsRecursive(runner, submoduleUnit, "", request, units, resolvedSubmoduleRefs);
    } else if (targetEntry.type === "tree") {
      const treeSpec = `${request.gitRef}:${repoRelativePath}`;
      const rootEntries = listTreeEntries(runner, repoInfo.gitCommonDir, treeSpec, true, request);
      const rootUnit: ResolvedExtractionUnit = {
        gitDir: repoInfo.gitCommonDir,
        commitSha: request.gitRef,
        treeSpec,
        targetPrefix: "",
        modulesBaseDir: path.join(repoInfo.gitCommonDir, "modules"),
        submoduleEntries: rootGitModules,
        entries: rootEntries,
      };
      units.push(rootUnit);
      collectSubmoduleUnitsRecursive(runner, rootUnit, repoRelativePath, request, units, resolvedSubmoduleRefs);
    } else {
      throwConfigError(
        request,
        request.sourceConfigPath,
        request.sourcePath,
        `Mesh source '${request.alias}' path '${request.sourcePath}' at gitRef '${request.gitRef}' must be a directory or submodule, not '${targetEntry.type}'`,
      );
    }
  }

  const cacheKey = computeGitSourceCacheKey(request.gitRef, repoRelativePath, resolvedSubmoduleRefs);
  return { cacheKey, repoRelativePath, units };
}

function readBatchObjects(
  runner: GitCommandRunner,
  gitDir: string,
  oids: readonly string[],
  request: MaterializeGitSourceRequest,
): ReadonlyMap<string, BatchObjectRecord> {
  const uniqueOids = [...new Set(oids)];
  const map = new Map<string, BatchObjectRecord>();
  if (uniqueOids.length === 0) return map;

  for (let start = 0; start < uniqueOids.length; start += GIT_BATCH_CHUNK_SIZE) {
    const chunk = uniqueOids.slice(start, start + GIT_BATCH_CHUNK_SIZE);
    const input = `${chunk.join("\n")}\n`;
    const result = runner(["--git-dir", gitDir, "cat-file", "--batch"], { cwd: request.meshDir, input });
    assertGitAvailable(result, request);
    if (result.status !== 0) {
      throwConfigError(
        request,
        request.gitRefConfigPath,
        request.gitRef,
        `Failed to read git objects from '${gitDir}': ${result.stderr.trim()}`,
      );
    }

    const buf = result.stdout;
    let offset = 0;
    while (offset < buf.length) {
      const newlineIndex = buf.indexOf(0x0a, offset);
      if (newlineIndex === -1) break;
      const headerLine = buf.subarray(offset, newlineIndex).toString("utf8");
      offset = newlineIndex + 1;
      const parts = headerLine.split(" ");
      const oid = parts[0];
      const type = parts[1];
      const rawSize = parts[2];
      if (!oid || !type) {
        throwConfigError(request, request.gitRefConfigPath, request.gitRef, `Malformed git cat-file header: '${headerLine}'`);
      }
      if (type === "missing") {
        throwConfigError(
          request,
          request.gitRefConfigPath,
          oid,
          `Git object '${oid}' is missing from local object store '${gitDir}'`,
        );
      }
      const size = Number.parseInt(rawSize ?? "", 10);
      if (!Number.isFinite(size) || size < 0 || offset + size > buf.length) {
        throwConfigError(request, request.gitRefConfigPath, oid, `Malformed git cat-file payload for object '${oid}'`);
      }
      const content = buf.subarray(offset, offset + size);
      offset += size;
      if (offset < buf.length && buf[offset] === 0x0a) {
        offset += 1;
      }
      map.set(oid, { oid, type, content });
    }
  }
  return map;
}

function extractUnitIntoTree(
  runner: GitCommandRunner,
  unit: ResolvedExtractionUnit,
  treeDir: string,
  request: MaterializeGitSourceRequest,
): readonly string[] {
  const blobEntries = unit.entries.filter((entry) => entry.type === "blob");
  const objects = readBatchObjects(
    runner,
    unit.gitDir,
    blobEntries.map((entry) => entry.oid),
    request,
  );

  // Pre-write validation: reject any escaping symlink before touching the filesystem.
  for (const entry of blobEntries) {
    if (entry.mode !== "120000") continue;
    const obj = objects.get(entry.oid);
    if (!obj) {
      throwConfigError(request, request.gitRefConfigPath, entry.oid, `Missing symlink object '${entry.oid}'`);
    }
    const targetRelativePath = unit.targetPrefix ? `${unit.targetPrefix}/${entry.relativePath}` : entry.relativePath;
    assertSafeSymlinkTarget(treeDir, targetRelativePath, obj.content.toString("utf8"), {
      sourceFile: request.sourceFile,
      configPath: request.sourceConfigPath,
      ...(request.stage ? { stage: request.stage } : {}),
    });
  }

  const writtenSymlinks: string[] = [];
  fs.mkdirSync(treeDir, { recursive: true });
  for (const entry of blobEntries) {
    const obj = objects.get(entry.oid);
    if (!obj) {
      throwConfigError(request, request.gitRefConfigPath, entry.oid, `Missing blob object '${entry.oid}'`);
    }
    const targetRelativePath = unit.targetPrefix ? `${unit.targetPrefix}/${entry.relativePath}` : entry.relativePath;
    const destination = path.join(treeDir, targetRelativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    if (entry.mode === "120000") {
      fs.symlinkSync(obj.content.toString("utf8"), destination);
      writtenSymlinks.push(targetRelativePath);
    } else {
      fs.writeFileSync(destination, obj.content);
      const fileMode = entry.mode === "100755" ? 0o755 : 0o644;
      fs.chmodSync(destination, fileMode);
    }
  }
  return writtenSymlinks;
}

export function materializeGitSource(request: MaterializeGitSourceRequest): MaterializedGitSource {
  const runner = request.gitRunner ?? defaultGitCommandRunner;
  const plan = buildExtractionPlan(request, runner);
  const cacheBaseDir = path.join(request.meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR);
  const cacheRootDir = path.join(cacheBaseDir, plan.cacheKey);
  const treeDir = path.join(cacheRootDir, "tree");
  const stateDir = path.join(cacheRootDir, "state");
  const markerPath = path.join(cacheRootDir, MATERIALIZED_MARKER_FILENAME);

  if (fs.existsSync(markerPath) && fs.existsSync(treeDir)) {
    return {
      cacheKey: plan.cacheKey,
      cacheRootDir,
      treeDir,
      stateDir,
      gitRef: request.gitRef,
      repoRelativePath: plan.repoRelativePath,
    };
  }

  fs.mkdirSync(cacheBaseDir, { recursive: true });
  const tempRootDir = path.join(cacheBaseDir, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  const tempTreeDir = path.join(tempRootDir, "tree");
  const tempStateDir = path.join(tempRootDir, "state");

  try {
    fs.mkdirSync(tempTreeDir, { recursive: true });
    fs.mkdirSync(tempStateDir, { recursive: true });
    const writtenSymlinks: string[] = [];
    for (const unit of plan.units) {
      writtenSymlinks.push(...extractUnitIntoTree(runner, unit, tempTreeDir, request));
    }
    assertResolvedTreeSymlinksSafe(tempTreeDir, writtenSymlinks, {
      sourceFile: request.sourceFile,
      configPath: request.sourceConfigPath,
      ...(request.stage ? { stage: request.stage } : {}),
    });
    const buildJsonPath = path.join(tempTreeDir, "build.json");
    if (!fs.existsSync(buildJsonPath) || !fs.statSync(buildJsonPath).isFile()) {
      throwConfigError(
        request,
        request.sourceConfigPath,
        request.sourcePath,
        `Materialized git source '${request.alias}' at '${request.sourcePath}' (${request.gitRef}) is missing build.json`,
      );
    }
    fs.writeFileSync(
      path.join(tempRootDir, MATERIALIZED_MARKER_FILENAME),
      `${JSON.stringify({
        cacheKey: plan.cacheKey,
        gitRef: request.gitRef,
        repoRelativePath: plan.repoRelativePath,
      }, null, 2)}\n`,
      "utf8",
    );

    if (fs.existsSync(cacheRootDir)) {
      if (fs.existsSync(markerPath) && fs.existsSync(treeDir)) {
        fs.rmSync(tempRootDir, { recursive: true, force: true });
      } else {
        fs.rmSync(cacheRootDir, { recursive: true, force: true });
        fs.renameSync(tempRootDir, cacheRootDir);
      }
    } else {
      try {
        fs.renameSync(tempRootDir, cacheRootDir);
      } catch (renameError) {
        if (fs.existsSync(markerPath) && fs.existsSync(treeDir)) {
          fs.rmSync(tempRootDir, { recursive: true, force: true });
        } else {
          throw renameError;
        }
      }
    }
  } catch (error) {
    fs.rmSync(tempRootDir, { recursive: true, force: true });
    throw error;
  }

  return {
    cacheKey: plan.cacheKey,
    cacheRootDir,
    treeDir,
    stateDir,
    gitRef: request.gitRef,
    repoRelativePath: plan.repoRelativePath,
  };
}

export function tryResolveGitSourceCacheKey(
  request: Omit<MaterializeGitSourceRequest, "alias" | "sourceConfigPath" | "gitRefConfigPath">,
): string | undefined {
  const runner = request.gitRunner ?? defaultGitCommandRunner;
  try {
    const plan = buildExtractionPlan(
      {
        ...request,
        alias: "",
        sourceConfigPath: "services.source",
        gitRefConfigPath: "services.gitRef",
      },
      runner,
    );
    return plan.cacheKey;
  } catch {
    return undefined;
  }
}
