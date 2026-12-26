import fs from "node:fs";
import type { Environment } from "../../types/index.js";
import { resolveInsideProject } from "../config/pathSafety.js";
import type { EffectiveBuildConfig, EffectiveMeshConfig, Origin } from "../config/types.js";
import { assertNoEnvArgCollisions, type EnvArgCollisionEntry } from "../dockerfile/assertBuildArgs.js";
import type { MeshConfigStage } from "../mesh/types.js";
import { collectComposeServiceEnvEntries, extractLocalComposeBuild } from "./extractLocalBuild.js";
import { loadComposeDocument } from "./loadCompose.js";
import { validateMaterializedComposeBuildInputs } from "./validateMaterializedComposeBuildInputs.js";
import { validateMaterializedComposeFiles } from "./validateMaterializedComposeFiles.js";
import { validateServiceCompose } from "./validateServiceCompose.js";
import path from "node:path";

function validateDormantModulesForBuild(
  build: EffectiveBuildConfig,
  stage: Environment,
  composition: "service" | "mesh",
  displayPrefix = "",
): void {
  for (const [name, entry] of Object.entries(build.services).sort(([a], [b]) => a.localeCompare(b))) {
    if (name === "main" || name === "tester") continue;
    if (!("kind" in entry) || entry.kind !== "ordinary") continue;
    const origin: Origin = build.origins.get(name) ?? {
      sourceFile: build.sourceFile,
      configPath: `services.${name}`,
      projectDir: build.projectDir,
      scope: "build",
      layer: "base",
    };
    const file = resolveInsideProject(build.projectDir, entry.compose, {
      sourceFile: origin.sourceFile,
      configPath: `${origin.configPath}.compose`,
      stage,
    });
    const raw = loadComposeDocument(file, {
      sourceFile: origin.sourceFile,
      configPath: `${origin.configPath}.compose`,
      stage,
      composition,
    });
    const displayName = displayPrefix ? `${displayPrefix}.source.${name}` : name;
    validateServiceCompose(displayName, entry, raw, {
      composePath: file,
      stage,
      composition,
      declarationOrigin: origin,
      healthRequired: false,
      prerequisite: false,
    });
    validateMaterializedComposeFiles(raw, file, stage, { composition });
    validateMaterializedComposeBuildInputs(raw, file, stage, composition);

    const declEnvEntries: EnvArgCollisionEntry[] = [];
    const envOrigins = build.envOrigins.get(name);
    for (const key of Object.keys(entry.env ?? {})) {
      const leaf = envOrigins?.get(key) ?? {
        sourceFile: origin.sourceFile,
        configPath: `${origin.configPath}.env.${key}`,
        projectDir: origin.projectDir,
        scope: origin.scope,
        layer: origin.layer,
      };
      declEnvEntries.push({
        key,
        sourceFile: leaf.sourceFile,
        configPath: leaf.configPath,
      });
    }

    for (const [svcName, svc] of Object.entries(raw.services ?? {})) {
      const localBuild = extractLocalComposeBuild(svc, path.dirname(file), `services.${svcName}`, file);
      if (!localBuild || !fs.existsSync(localBuild.dockerfile)) continue;
      const envEntries = [
        ...declEnvEntries,
        ...collectComposeServiceEnvEntries(svc, file, svcName),
      ];
      assertNoEnvArgCollisions({
        dockerfile: localBuild.dockerfile,
        target: localBuild.target,
        args: localBuild.args,
        envEntries,
        stage,
        composition,
      });
    }
  }
}

export function validateDormantServiceModules(build: EffectiveBuildConfig, stage: Environment): void {
  validateDormantModulesForBuild(build, stage, "service");
}

export function validateDormantMeshModules(
  _mesh: EffectiveMeshConfig,
  builds: ReadonlyMap<string, EffectiveBuildConfig>,
  stage: MeshConfigStage,
): void {
  for (const [root, build] of [...builds].sort(([a], [b]) => a.localeCompare(b))) {
    validateDormantModulesForBuild(build, stage, "mesh", root);
  }
}
