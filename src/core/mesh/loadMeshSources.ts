import path from "node:path";
import { ConfigError } from "../../errors/ConfigError.js";
import { getBuildJson } from "../../utils/getBuildJson.js";
import { resolveBuildStage } from "../config/resolveBuildStage.js";
import { declaredVariantNames } from "../config/variants.js";
import type { EffectiveBuildConfig, EffectiveMeshConfig } from "../config/types.js";
import { resolveMeshSourceLocation } from "./resolveMeshSourceLocation.js";
import type { MeshConfigStage } from "./types.js";
function contextualizeGitSnapshotError(
  error: unknown,
  root: string,
  gitRef: string,
  fallbackSourceFile: string,
  configPath: string,
  stage: MeshConfigStage,
): never {
  if (error instanceof ConfigError) {
    const existing = error.context;
    const prefix = `Mesh source "${root}" (gitRef ${gitRef})`;
    const reason = existing.reason ? `${prefix}: ${existing.reason}` : `${prefix}: ${error.message}`;
    throw new ConfigError({
      sourceFile: existing.sourceFile ?? fallbackSourceFile,
      configPath: existing.configPath ?? configPath,
      stage: existing.stage ?? stage,
      composition: "mesh",
      ...(existing.value !== undefined ? { value: existing.value } : {}),
      reason,
    });
  }
  throw new ConfigError({
    sourceFile: fallbackSourceFile,
    configPath,
    stage,
    composition: "mesh",
    reason: `Mesh source "${root}" (gitRef ${gitRef}): ${error instanceof Error ? error.message : String(error)}`,
  });
}
export function loadMeshSources(mesh: EffectiveMeshConfig, stage: MeshConfigStage): Map<string, EffectiveBuildConfig> {
  const result = new Map<string,EffectiveBuildConfig>();
  for (const [root, entry] of Object.entries(mesh.services).sort(([a],[b]) => a.localeCompare(b))) {
    const location = resolveMeshSourceLocation({
      meshDir: mesh.projectDir,
      sourceFile: mesh.sourceFile,
      alias: root,
      source: entry.source,
      ...(entry.gitRef !== undefined ? { gitRef: entry.gitRef } : {}),
      sourceConfigPath: `${entry.origin.configPath}.source`,
      ...(entry.gitRefOrigin ? { gitRefConfigPath: entry.gitRefOrigin.configPath } : {}),
      stage,
    });
    const projectDir = location.projectDir;
    const buildJsonPath = path.join(projectDir, "build.json");
    let buildJson;
    try {
      buildJson = getBuildJson(projectDir);
    } catch (error) {
      if (entry.gitRef !== undefined) {
        contextualizeGitSnapshotError(error, root, entry.gitRef, buildJsonPath, `${entry.origin.configPath}.source`, stage);
      }
      throw error;
    }
    const declared = declaredVariantNames(buildJson);
    const variantPath = entry.variantOrigin?.configPath ?? `${entry.origin.configPath}.variant`;
    const gitRefNote = entry.gitRef !== undefined ? ` (gitRef ${entry.gitRef})` : "";
    if (declared.length > 0 && entry.variant === undefined) {
      throw new ConfigError({
        sourceFile: mesh.sourceFile,
        configPath: variantPath,
        stage,
        composition: "mesh",
        reason: `Mesh source "${root}"${gitRefNote} references ${path.join(projectDir, "build.json")} which declares variants (${declared.join(", ")}); specify "variant"`,
      });
    }
    if (declared.length > 0 && entry.variant !== undefined && !declared.includes(entry.variant)) {
      throw new ConfigError({
        sourceFile: mesh.sourceFile,
        configPath: variantPath,
        stage,
        composition: "mesh",
        value: entry.variant,
        reason: `Unknown variant "${entry.variant}" for mesh source "${root}"${gitRefNote}; valid variants: ${declared.join(", ")}`,
      });
    }
    if (declared.length === 0 && entry.variant !== undefined) {
      throw new ConfigError({
        sourceFile: mesh.sourceFile,
        configPath: variantPath,
        stage,
        composition: "mesh",
        value: entry.variant,
        reason: `Mesh source "${root}"${gitRefNote} specifies variant "${entry.variant}", but ${path.join(projectDir, "build.json")} declares no variants`,
      });
    }
    let resolvedBuild: EffectiveBuildConfig;
    try {
      resolvedBuild = resolveBuildStage(buildJson, stage, buildJsonPath, entry.variant !== undefined ? { variant: entry.variant } : {});
    } catch (error) {
      if (entry.gitRef !== undefined) {
        contextualizeGitSnapshotError(error, root, entry.gitRef, buildJsonPath, `${entry.origin.configPath}.source`, stage);
      }
      throw error;
    }
    result.set(root, location.cacheKey !== undefined ? { ...resolvedBuild, gitSourceCacheKey: location.cacheKey } : resolvedBuild);
  }
  return result;
}
