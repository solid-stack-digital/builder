import fs from "node:fs";
import path from "node:path";
import { ScriptError } from "../../errors/ScriptError.js";
import type { Environment, TesterService } from "../../types/index.js";
import { getBuildJson } from "../../utils/getBuildJson.js";
import { canonicalPath, resolveProjectDir } from "../../utils/paths.js";
import { compileServiceComposition } from "../composition/compileServiceComposition.js";
import { collectComposeServiceEnvEntries, extractLocalComposeBuild } from "../composition/extractLocalBuild.js";
import { composeInterpolator, needsInterpolation, type BuildArgsByService, type ComposeInterpolator } from "../composition/interpolateBuildArgs.js";
import { loadComposeDocument } from "../composition/loadCompose.js";
import type { CompiledComposition, ExportableBuild } from "../composition/types.js";
import { validateMaterializedComposeBuildInputs } from "../composition/validateMaterializedComposeBuildInputs.js";
import { validateMaterializedComposeFiles } from "../composition/validateMaterializedComposeFiles.js";
import { validateServiceCompose } from "../composition/validateServiceCompose.js";
import { resolveInsideProject } from "../config/pathSafety.js";
import { resolveBuildStage } from "../config/resolveBuildStage.js";
import { resolveMeshStage } from "../config/resolveMeshStage.js";
import { nodeId, type EffectiveBuildConfig, type Origin } from "../config/types.js";
import { assertSingleVariant } from "../config/variants.js";
import { applyMeshExtends } from "../mesh/applyMeshExtends.js";
import { compileMeshComposition } from "../mesh/compileMeshComposition.js";
import { getMeshJson } from "../mesh/getMeshJson.js";
import { loadMeshSources } from "../mesh/loadMeshSources.js";
import type { MeshConfigStage } from "../mesh/types.js";
import { assertNoEnvArgCollisions, type EnvArgCollisionEntry } from "./assertBuildArgs.js";
import { EXPORT_HEADER, renderExport } from "./renderExport.js";

export type ExportRequest =
  | { readonly composition: "service"; readonly stage: Environment; readonly full: boolean; readonly service?: string; readonly variant?: string }
  | { readonly composition: "mesh"; readonly stage: MeshConfigStage; readonly source: string; readonly service?: string };

export interface ExportResult {
  readonly dockerfile: string;
  readonly context: string;
  readonly dockerignore: string | undefined;
  readonly stage: Environment;
  readonly service: string;
  readonly variant: string | undefined;
  readonly gitRef?: string;
}

function hasExportHeader(content: string): boolean {
  const clean = content.startsWith("\uFEFF") ? content.slice(1) : content;
  return clean.split(/\r?\n/).some((line) => line === EXPORT_HEADER);
}

function writeAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.writeFileSync(tmpPath, content, "utf8");
  fs.renameSync(tmpPath, targetPath);
}

function interpolateExportArgs(
  build: ExportableBuild,
  projectDir: string,
  serviceKey: string,
  interpolate: ComposeInterpolator | undefined,
): ExportableBuild {
  const pending: Record<string, string> = {};
  const unescaped: Record<string, string> = {};
  for (const [k, v] of Object.entries(build.args)) {
    if (needsInterpolation(v)) {
      pending[k] = v;
    } else {
      unescaped[k] = v.replace(/\$\$/g, "$");
    }
  }
  if (Object.keys(pending).length > 0) {
    const resolved = (interpolate ?? composeInterpolator)(projectDir, { [serviceKey]: pending } as BuildArgsByService);
    for (const [k, v] of Object.entries(resolved[serviceKey] ?? {})) {
      unescaped[k] = v;
    }
  }
  return { ...build, args: unescaped };
}

function resolveDormantOrdinaryBuild(
  buildConfig: EffectiveBuildConfig,
  serviceName: string,
  stage: Environment,
  composition: "service" | "mesh",
  projectDir: string,
  interpolate: ComposeInterpolator | undefined,
): ExportableBuild {
  const entry = buildConfig.services[serviceName];
  if (!entry || serviceName === "main" || serviceName === "tester" || !("kind" in entry) || entry.kind !== "ordinary") {
    const available = Object.keys(buildConfig.services).sort();
    throw new ScriptError(`Unknown service "${serviceName}". Available services: ${available.join(", ")}`, { exitCode: 2 });
  }
  const origin: Origin = buildConfig.origins.get(serviceName) ?? {
    sourceFile: buildConfig.sourceFile,
    configPath: `services.${serviceName}`,
    projectDir: buildConfig.projectDir,
    scope: "build",
    layer: "base",
  };
  const file = resolveInsideProject(buildConfig.projectDir, entry.compose, {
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
  const representative = validateServiceCompose(serviceName, entry, raw, {
    composePath: file,
    stage,
    composition,
    declarationOrigin: origin,
    healthRequired: false,
    prerequisite: false,
  });
  validateMaterializedComposeFiles(raw, file, stage, { composition });
  validateMaterializedComposeBuildInputs(raw, file, stage, composition);
  const rawRep = raw.services[representative];
  if (!rawRep) {
    throw new ScriptError(`Cannot export Dockerfile: representative service "${representative}" not found in ${file}`);
  }
  const localBuild = extractLocalComposeBuild(rawRep, path.dirname(file), `services.${representative}`, file);
  if (!localBuild) {
    throw new ScriptError(`Cannot export Dockerfile: service "${serviceName}" (${representative}) has no local Dockerfile build`);
  }
  const interpolated = interpolateExportArgs(localBuild, projectDir, representative, interpolate);
  if (fs.existsSync(interpolated.dockerfile)) {
    const declEnvEntries: EnvArgCollisionEntry[] = [];
    const envOrigins = buildConfig.envOrigins.get(serviceName);
    for (const key of Object.keys(entry.env ?? {})) {
      const leaf = envOrigins?.get(key) ?? {
        sourceFile: origin.sourceFile,
        configPath: `${origin.configPath}.env.${key}`,
        projectDir: origin.projectDir,
        scope: origin.scope,
        layer: origin.layer,
      };
      declEnvEntries.push({ key, sourceFile: leaf.sourceFile, configPath: leaf.configPath });
    }
    const envEntries = [
      ...declEnvEntries,
      ...collectComposeServiceEnvEntries(rawRep, file, representative),
    ];
    assertNoEnvArgCollisions({
      dockerfile: interpolated.dockerfile,
      target: interpolated.target,
      args: interpolated.args,
      envEntries,
      stage,
      composition,
    });
  }
  return interpolated;
}

function resolveDeclaredTesterBuild(
  tester: TesterService,
  origin: Origin,
  stage: Environment,
  composition: "service" | "mesh",
  projectDir: string,
  interpolate: ComposeInterpolator | undefined,
): ExportableBuild {
  const file = resolveInsideProject(origin.projectDir, tester.compose, {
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
  const rawRep = raw.services?.[tester.service];
  if (!rawRep) {
    throw new ScriptError(`Cannot export Dockerfile: tester service "${tester.service}" not found in ${file}`);
  }
  validateMaterializedComposeFiles(raw, file, stage, { composition });
  validateMaterializedComposeBuildInputs(raw, file, stage, composition);
  const localBuild = extractLocalComposeBuild(rawRep, path.dirname(file), `services.${tester.service}`, file);
  if (!localBuild) {
    throw new ScriptError(`Cannot export Dockerfile: tester service "${tester.service}" has no local Dockerfile build`);
  }
  const interpolated = interpolateExportArgs(localBuild, projectDir, tester.service, interpolate);
  if (fs.existsSync(interpolated.dockerfile)) {
    const dotenv = path.join(origin.projectDir, ".env.e2e-tester");
    const declEnvEntries: EnvArgCollisionEntry[] = Object.keys(tester.env ?? {}).map((key) => ({
      key,
      sourceFile: origin.sourceFile,
      configPath: `${origin.configPath}.env.${key}`,
    }));
    const envEntries = [
      ...declEnvEntries,
      ...collectComposeServiceEnvEntries(rawRep, file, tester.service, [{ filePath: dotenv, configPath: ".env.e2e-tester" }]),
    ];
    assertNoEnvArgCollisions({
      dockerfile: interpolated.dockerfile,
      target: interpolated.target,
      args: interpolated.args,
      envEntries,
      stage,
      composition,
    });
  }
  return interpolated;
}

function resolveExportBuild(
  request: ExportRequest,
  projectDir: string,
  interpolate: ComposeInterpolator | undefined,
): { readonly build: ExportableBuild; readonly service: string; readonly variant: string | undefined; readonly gitRef?: string } {
  let compiled: CompiledComposition;
  switch (request.composition) {
    case "service": {
      const buildJson = getBuildJson(projectDir);
      const sourceFile = path.join(projectDir, "build.json");
      const variant = assertSingleVariant(buildJson, request.variant, {
        sourceFile,
        command: `builder service export dockerfile ${request.stage}`,
      });
      const service = request.service ?? "main";
      const effectiveInterpolate = interpolate ?? composeInterpolator;
      compiled = compileServiceComposition(request.stage, projectDir, {
        full: request.full,
        ...(variant !== undefined ? { variant } : {}),
        validationMode: true,
        interpolate: effectiveInterpolate,
      });
      if (service === "main") {
        const build = compiled.mainBuilds.get(nodeId(undefined, "main"));
        if (!build) throw new ScriptError("Compiled service composition has no main build");
        return { build, service, variant };
      }
      if (service === "tester") {
        if (compiled.testerBuild) {
          return { build: compiled.testerBuild, service, variant };
        }
        const effective = resolveBuildStage(buildJson, request.stage, sourceFile, {
          ...(variant !== undefined ? { variant } : {}),
        });
        const tester = effective.services.tester as TesterService;
        const origin = effective.origins.get("tester") ?? {
          sourceFile,
          configPath: "services.tester",
          projectDir,
          scope: "build" as const,
          layer: "base" as const,
        };
        return {
          build: resolveDeclaredTesterBuild(tester, origin, request.stage, "service", projectDir, interpolate),
          service,
          variant,
        };
      }
      const materialized = compiled.serviceBuilds.get(nodeId(undefined, service));
      if (materialized) {
        return {
          build: materialized,
          service,
          variant,
        };
      }
      const effective = resolveBuildStage(buildJson, request.stage, sourceFile, {
        ...(variant !== undefined ? { variant } : {}),
      });
      return {
        build: resolveDormantOrdinaryBuild(effective, service, request.stage, "service", projectDir, interpolate),
        service,
        variant,
      };
    }
    case "mesh": {
      if (request.source === "tester" && request.service !== undefined) {
        throw new ScriptError('Cannot combine mesh source "tester" with --service', { exitCode: 2 });
      }
      if (request.source !== "tester" && request.service === "tester") {
        throw new ScriptError(
          'Use "builder mesh export dockerfile tester <stage>" to export the mesh tester; source testers are not part of mesh composition',
          { exitCode: 2 },
        );
      }
      const effectiveInterpolate = interpolate ?? composeInterpolator;
      compiled = compileMeshComposition(request.stage, projectDir, {
        validationMode: true,
        interpolate: effectiveInterpolate,
      });
      const meshFile = path.join(projectDir, "mesh.json");
      const resolvedMesh = resolveMeshStage(getMeshJson(projectDir), request.stage, meshFile);
      if (request.source === "tester") {
        if (compiled.testerBuild) {
          return {
            build: compiled.testerBuild,
            service: "tester",
            variant: undefined,
          };
        }
        const origin: Origin = {
          sourceFile: meshFile,
          configPath: "services.tester",
          projectDir,
          scope: "mesh",
          layer: "base",
        };
        return {
          build: resolveDeclaredTesterBuild(resolvedMesh.tester, origin, request.stage, "mesh", projectDir, effectiveInterpolate),
          service: "tester",
          variant: undefined,
        };
      }
      const sourceEntry = resolvedMesh.services[request.source];
      const sourceVariant = sourceEntry?.variant;
      const sourceGitRef = sourceEntry?.gitRef;
      const service = request.service ?? "main";
      const mainBuild = compiled.mainBuilds.get(nodeId(request.source, "main"));
      if (!mainBuild) {
        const available: string[] = [];
        for (const node of compiled.graph.nodes.values()) {
          if (node.kind === "main" && node.meshRoot !== undefined) {
            available.push(node.meshRoot);
          }
        }
        available.sort();
        throw new ScriptError(
          `Unknown mesh source "${request.source}". Available sources: ${available.join(", ")}`,
        );
      }
      if (service === "main") {
        return { build: mainBuild, service, variant: sourceVariant, ...(sourceGitRef !== undefined ? { gitRef: sourceGitRef } : {}) };
      }
      const materialized = compiled.serviceBuilds.get(nodeId(request.source, service));
      if (materialized) {
        return {
          build: materialized,
          service,
          variant: sourceVariant,
          ...(sourceGitRef !== undefined ? { gitRef: sourceGitRef } : {}),
        };
      }
      if (!sourceEntry) {
        throw new ScriptError(`Unknown mesh source "${request.source}"`);
      }
      const loaded = loadMeshSources(resolvedMesh, request.stage);
      if (!loaded.has(request.source)) {
        throw new ScriptError(`Unknown mesh source "${request.source}"`);
      }
      applyMeshExtends(resolvedMesh, loaded, request.stage);
      const extended = loaded.get(request.source);
      if (!extended) {
        throw new ScriptError(`Unknown mesh source "${request.source}"`);
      }
      return {
        build: resolveDormantOrdinaryBuild(extended, service, request.stage, "mesh", projectDir, effectiveInterpolate),
        service,
        variant: sourceVariant,
        ...(sourceGitRef !== undefined ? { gitRef: sourceGitRef } : {}),
      };
    }
    default: {
      const exhaustive: never = request;
      return exhaustive;
    }
  }
}

export function exportDockerfile(
  request: ExportRequest,
  options: {
    readonly projectDir: string;
    readonly out: string;
    readonly interpolate?: ComposeInterpolator;
  },
): ExportResult {
  const projectDir = resolveProjectDir(options.projectDir);
  const outPath = path.resolve(process.cwd(), options.out);
  const { build, service, variant, gitRef } = resolveExportBuild(request, projectDir, options.interpolate);
  if (canonicalPath(outPath) === canonicalPath(build.dockerfile)) {
    throw new ScriptError("Cannot export Dockerfile: --out is the source Dockerfile");
  }
  const sourceContent = fs.readFileSync(build.dockerfile, "utf8");
  const rendered = renderExport(sourceContent, build);

  if (fs.existsSync(outPath)) {
    const stat = fs.statSync(outPath);
    if (stat.isDirectory()) {
      throw new ScriptError(`Cannot export Dockerfile: output path "${outPath}" is a directory`);
    }
    const existing = fs.readFileSync(outPath, "utf8");
    if (!hasExportHeader(existing)) {
      throw new ScriptError(
        `Cannot export Dockerfile: "${outPath}" exists and was not generated by builder export dockerfile`,
      );
    }
  }

  const perFileIgnore = `${build.dockerfile}.dockerignore`;
  const contextIgnore = path.join(build.contextDir, ".dockerignore");
  const sourceIgnore = fs.existsSync(perFileIgnore) && fs.statSync(perFileIgnore).isFile()
    ? perFileIgnore
    : fs.existsSync(contextIgnore) && fs.statSync(contextIgnore).isFile()
      ? contextIgnore
      : undefined;
  const outIgnore = `${outPath}.dockerignore`;
  const hasSourceIgnore = sourceIgnore !== undefined;

  if (fs.existsSync(outIgnore)) {
    const stat = fs.statSync(outIgnore);
    if (stat.isDirectory()) {
      throw new ScriptError(`Cannot export .dockerignore: "${outIgnore}" is a directory`);
    }
    const existingIgnore = fs.readFileSync(outIgnore, "utf8");
    if (!hasExportHeader(existingIgnore)) {
      throw new ScriptError(
        `Cannot export .dockerignore: "${outIgnore}" exists and was not generated by builder export dockerfile`,
      );
    }
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  writeAtomic(outPath, rendered);

  let dockerignore: string | undefined;
  if (hasSourceIgnore) {
    const ignoreContent = `${EXPORT_HEADER}\n${fs.readFileSync(sourceIgnore, "utf8")}`;
    writeAtomic(outIgnore, ignoreContent);
    dockerignore = outIgnore;
  } else if (fs.existsSync(outIgnore)) {
    fs.unlinkSync(outIgnore);
  }

  return {
    dockerfile: outPath,
    context: build.contextDir,
    dockerignore,
    stage: request.stage,
    service,
    variant,
    ...(gitRef !== undefined ? { gitRef } : {}),
  };
}
