import path from "node:path";
import { ConfigError } from "../../errors/ConfigError.js";
import { getBuildJson } from "../../utils/getBuildJson.js";
import { resolveInsideProject } from "../config/pathSafety.js";
import { resolveBuildStage } from "../config/resolveBuildStage.js";
import { declaredVariantNames } from "../config/variants.js";
import type { EffectiveBuildConfig, EffectiveMeshConfig } from "../config/types.js";
import type { MeshConfigStage } from "./types.js";
export function loadMeshSources(mesh: EffectiveMeshConfig, stage: MeshConfigStage): Map<string, EffectiveBuildConfig> {
  const result = new Map<string,EffectiveBuildConfig>();
  for (const [root, entry] of Object.entries(mesh.services).sort(([a],[b]) => a.localeCompare(b))) {
    const projectDir = resolveInsideProject(mesh.projectDir, entry.source, { sourceFile: mesh.sourceFile, configPath: `${entry.origin.configPath}.source`, stage });
    const buildJson = getBuildJson(projectDir);
    const declared = declaredVariantNames(buildJson);
    const variantPath = entry.variantOrigin?.configPath ?? `${entry.origin.configPath}.variant`;
    if (declared.length > 0 && entry.variant === undefined) {
      throw new ConfigError({
        sourceFile: mesh.sourceFile,
        configPath: variantPath,
        stage,
        composition: "mesh",
        reason: `Mesh source "${root}" references ${path.join(projectDir, "build.json")} which declares variants (${declared.join(", ")}); specify "variant"`,
      });
    }
    if (declared.length > 0 && entry.variant !== undefined && !declared.includes(entry.variant)) {
      throw new ConfigError({
        sourceFile: mesh.sourceFile,
        configPath: variantPath,
        stage,
        composition: "mesh",
        value: entry.variant,
        reason: `Unknown variant "${entry.variant}" for mesh source "${root}"; valid variants: ${declared.join(", ")}`,
      });
    }
    if (declared.length === 0 && entry.variant !== undefined) {
      throw new ConfigError({
        sourceFile: mesh.sourceFile,
        configPath: variantPath,
        stage,
        composition: "mesh",
        value: entry.variant,
        reason: `Mesh source "${root}" specifies variant "${entry.variant}", but ${path.join(projectDir, "build.json")} declares no variants`,
      });
    }
    result.set(root, resolveBuildStage(buildJson, stage, path.join(projectDir, "build.json"), entry.variant !== undefined ? { variant: entry.variant } : {}));
  }
  return result;
}
