import path from "node:path";
import { ConfigError } from "../../errors/ConfigError.js";
import type { MeshConfig, MeshConfigStage, MeshSourceService, MeshSourceOverlay } from "../mesh/types.js";
import type { TesterService, TesterOverlay } from "../../types/index.js";
import { assertMeshConfigStage, meshStageOverlayChain } from "./meshStageContract.js";
import { mergeEffectiveObject } from "./stageMerge.js";
import type { EffectiveMeshConfig, EffectiveMeshSource, Origin } from "./types.js";
const originFor = (sourceFile: string, configPath: string, layer: "base"|MeshConfigStage): Origin => ({ sourceFile, configPath, projectDir: path.dirname(sourceFile), scope: "mesh", layer });
export function resolveMeshStage(mesh: MeshConfig, stage: MeshConfigStage, sourceFile: string): EffectiveMeshConfig {
  assertMeshConfigStage(stage, sourceFile);
  const sources: Record<string,EffectiveMeshSource> = {};
  const baseSources = Object.keys(mesh.services).filter(name => name !== "tester").sort();
  const testerLayers: EffectiveMeshConfig["testerLayers"] = [];
  const testerRequisiteOrigins = new Map<string, Origin>();
  const deletedTesterRequisites: Array<{ readonly target: string; readonly origin: Origin }> = [];
  let tester = structuredClone(mesh.services.tester) as TesterService;
  for (const key of Object.keys(tester.requisites ?? {})) {
    testerRequisiteOrigins.set(key, originFor(sourceFile, `services.tester.requisites.${key}`, "base"));
  }
  testerLayers.push({ stage: "base", services: { tester: structuredClone(tester) as unknown as Record<string,unknown> }, origin: originFor(sourceFile, "services.tester", "base") });
  for (const name of baseSources) {
    const entry = mesh.services[name] as MeshSourceService;
    sources[name] = {
      source: entry.source,
      ...(entry.gitRef !== undefined ? { gitRef: entry.gitRef, gitRefOrigin: originFor(sourceFile, `services.${name}.gitRef`, "base") } : {}),
      ...(entry.variant !== undefined ? { variant: entry.variant, variantOrigin: originFor(sourceFile, `services.${name}.variant`, "base") } : {}),
      publish: [...(entry.publish ?? [])],
      publishOrigin: originFor(sourceFile, `services.${name}.publish`, "base"),
      extendsLayers: entry.extends ? [{ layer: "base", patches: structuredClone(entry.extends) as Record<string,Record<string,unknown>>, origin: originFor(sourceFile, `services.${name}.extends`, "base") }] : [],
      origin: originFor(sourceFile, `services.${name}`, "base"),
    };
  }
  for (const layer of meshStageOverlayChain(stage)) for (const [name, patch] of Object.entries(mesh[layer]?.services ?? {}).sort(([a],[b]) => a.localeCompare(b))) {
    if (name === "tester") {
      const next = patch as TesterOverlay;
      if (next.compose !== undefined && next.compose !== tester.compose) throw new ConfigError({ sourceFile, configPath: `${layer}.services.tester.compose`, stage, composition: "mesh", reason: "compose is immutable; previous services.tester.compose", value: next.compose });
      if (next.requisites) {
        const mergedRequisites = { ...(tester.requisites ?? {}) };
        for (const [key, kind] of Object.entries(next.requisites)) {
          if (kind === false) {
            delete mergedRequisites[key];
            testerRequisiteOrigins.delete(key);
            deletedTesterRequisites.push({
              target: key,
              origin: originFor(sourceFile, `${layer}.services.tester.requisites.${key}`, layer),
            });
          } else {
            mergedRequisites[key] = kind;
            testerRequisiteOrigins.set(key, originFor(sourceFile, `${layer}.services.tester.requisites.${key}`, layer));
          }
        }
        const { requisites: _ignored, ...rest } = next;
        tester = { ...mergeEffectiveObject(tester, rest), requisites: mergedRequisites };
      } else {
        tester = mergeEffectiveObject(tester, next);
      }
      testerLayers.push({ stage: layer, services: { tester: structuredClone(next) as unknown as Record<string,unknown> }, origin: originFor(sourceFile, `${layer}.services.tester`, layer) });
      continue;
    }
    const next = patch as MeshSourceOverlay;
    const old = sources[name];
    if (old && next.source !== undefined && next.source !== old.source) throw new ConfigError({ sourceFile, configPath: `${layer}.services.${name}.source`, stage, composition: "mesh", reason: `source is immutable; previous ${old.origin.configPath}.source`, value: next.source });
    if (old && next.gitRef !== undefined && next.gitRef !== old.gitRef) throw new ConfigError({ sourceFile, configPath: `${layer}.services.${name}.gitRef`, stage, composition: "mesh", reason: `gitRef is immutable; previous ${old.gitRefOrigin?.configPath ?? `${old.origin.configPath}.gitRef`}`, value: next.gitRef });
    if (old && next.variant !== undefined && next.variant !== old.variant) throw new ConfigError({ sourceFile, configPath: `${layer}.services.${name}.variant`, stage, composition: "mesh", reason: `variant is immutable; previous ${old.variantOrigin?.configPath ?? `${old.origin.configPath}.variant`}`, value: next.variant });
    if (!old && (!next.source || !next.source.trim())) throw new ConfigError({ sourceFile, configPath: `${layer}.services.${name}.source`, stage, composition: "mesh", reason: "Stage-introduced source requires source" });
    const entry: EffectiveMeshSource = old ?? {
      source: next.source ?? "",
      ...(next.gitRef !== undefined ? { gitRef: next.gitRef, gitRefOrigin: originFor(sourceFile, `${layer}.services.${name}.gitRef`, layer) } : {}),
      ...(next.variant !== undefined ? { variant: next.variant, variantOrigin: originFor(sourceFile, `${layer}.services.${name}.variant`, layer) } : {}),
      publish: [],
      publishOrigin: originFor(sourceFile, `${layer}.services.${name}.publish`, layer),
      extendsLayers: [],
      origin: originFor(sourceFile, `${layer}.services.${name}`, layer),
    };
    if (next.publish !== undefined) { entry.publish = structuredClone(next.publish); entry.publishOrigin = originFor(sourceFile, `${layer}.services.${name}.publish`, layer); }
    if (next.extends) entry.extendsLayers.push({ layer, patches: structuredClone(next.extends) as Record<string,Record<string,unknown>>, origin: originFor(sourceFile, `${layer}.services.${name}.extends`, layer) });
    sources[name] = entry;
  }
  tester.requisites ??= {};
  return {
    name: mesh.name,
    services: sources,
    tester,
    testerRequisiteOrigins,
    ...(deletedTesterRequisites.length > 0 ? { deletedTesterRequisites } : {}),
    testerLayers,
    sourceFile,
    projectDir: path.dirname(sourceFile),
    baseSources,
    raw: mesh,
  };
}
