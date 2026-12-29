import { canonicalPath } from "../../utils/paths.js";
import { resolveInsideProject } from "../config/pathSafety.js";
import type { GitCommandRunner } from "./gitCommandRunner.js";
import { materializeGitSource } from "./materializeGitSource.js";

export interface ResolvedMeshSourceLocation {
  readonly projectDir: string;
  readonly stateDir: string;
  readonly canonicalSourcePath: string;
  readonly gitRef: string | undefined;
  readonly cacheKey: string | undefined;
}

export interface ResolveMeshSourceLocationOptions {
  readonly meshDir: string;
  readonly sourceFile: string;
  readonly alias: string;
  readonly source: string;
  readonly gitRef?: string;
  readonly sourceConfigPath: string;
  readonly gitRefConfigPath?: string;
  readonly stage?: string;
  readonly gitRunner?: GitCommandRunner;
}

export function resolveMeshSourceLocation(
  options: ResolveMeshSourceLocationOptions,
): ResolvedMeshSourceLocation {
  const resolvedSourceDir = resolveInsideProject(options.meshDir, options.source, {
    sourceFile: options.sourceFile,
    configPath: options.sourceConfigPath,
    ...(options.stage ? { stage: options.stage } : {}),
  });
  const canonicalSourcePath = canonicalPath(resolvedSourceDir);

  if (options.gitRef === undefined) {
    return {
      projectDir: resolvedSourceDir,
      stateDir: resolvedSourceDir,
      canonicalSourcePath,
      gitRef: undefined,
      cacheKey: undefined,
    };
  }

  const materialized = materializeGitSource({
    meshDir: options.meshDir,
    sourceFile: options.sourceFile,
    alias: options.alias,
    sourcePath: options.source,
    gitRef: options.gitRef,
    sourceConfigPath: options.sourceConfigPath,
    gitRefConfigPath: options.gitRefConfigPath ?? options.sourceConfigPath,
    ...(options.stage ? { stage: options.stage } : {}),
    ...(options.gitRunner ? { gitRunner: options.gitRunner } : {}),
  });

  return {
    projectDir: materialized.treeDir,
    stateDir: materialized.stateDir,
    canonicalSourcePath,
    gitRef: materialized.gitRef,
    cacheKey: materialized.cacheKey,
  };
}
