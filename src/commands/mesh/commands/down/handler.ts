import fs from "node:fs";
import path from "node:path";
import { removeHostPortAllocations } from "../../../../core/config/hostPorts.js";
import { resolveInsideProject } from "../../../../core/config/pathSafety.js";
import { getMeshJson } from "../../../../core/mesh/getMeshJson.js";
import {
  GIT_SOURCES_CACHE_RELATIVE_DIR,
  tryResolveGitSourceCacheKey,
} from "../../../../core/mesh/materializeGitSource.js";
import { MESH_COMMAND_STAGES } from "../../../../core/mesh/types.js";
import { handleServiceDown } from "../../../service/commands/down/handler.js";
import pc from "picocolors";
import { compileMeshEnvironment } from "../../../../core/mesh/compileMeshEnvironment.js";
import type { MeshDownOptions } from "../../../../core/mesh/MeshRunOptions.js";
import { teardownCompose } from "../../../../core/teardownCompose.js";
import { ScriptError } from "../../../../errors/ScriptError.js";
import type { BuilderLifecycle } from "../../../../types/index.js";
import { canonicalPath, resolveProjectDir } from "../../../../utils/paths.js";
import { redactYamlSecrets } from "../../../../utils/redactSecrets.js";
import {
  clearRunState,
  projectNamesForMeshStage,
  readRunState,
} from "../../../../utils/runState.js";
import { currentOutput } from "../../../../core/output/index.js";

interface RootServiceCleanupEntry {
  readonly dir: string;
  readonly stateDir?: string;
  readonly gitRef?: string;
  readonly variant?: string;
}

interface OrphanedGitSourceStateEntry {
  readonly stateDir: string;
  readonly projectName: string;
  readonly variant?: string;
  readonly anonymousVolumeServices?: readonly string[];
  readonly allocatedEndpointKeys?: readonly string[];
}

function rootServiceEntriesForCleanup(meshDir: string): readonly RootServiceCleanupEntry[] {
  let mesh;
  try {
    mesh = getMeshJson(meshDir);
  } catch {
    // Do not parse legacy config with a permissive fallback.
    // Invalid config can still be recovered at the mesh root by saved state.
    return [];
  }

  const meshPath = path.join(meshDir, "mesh.json");
  const seen = new Set<string>();
  const result: RootServiceCleanupEntry[] = [];

  for (const [name, service] of Object.entries(mesh.services).sort(([a], [b]) => a.localeCompare(b))) {
    if (name === "tester") continue;
    try {
      const entry = service as { source: string; gitRef?: string; variant?: string };
      const resolvedSource = resolveInsideProject(meshDir, entry.source, {
        sourceFile: meshPath,
        configPath: `services.${name}.source`,
      });
      const canonicalSourcePath = canonicalPath(resolvedSource);
      const key = `${canonicalSourcePath}\0${entry.gitRef ?? ""}\0${entry.variant ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);

      if (entry.gitRef === undefined) {
        result.push({
          dir: resolvedSource,
          ...(entry.variant !== undefined ? { variant: entry.variant } : {}),
        });
        continue;
      }

      const cacheKey = tryResolveGitSourceCacheKey({
        meshDir,
        sourceFile: meshPath,
        sourcePath: entry.source,
        gitRef: entry.gitRef,
      });
      if (cacheKey !== undefined) {
        const treeDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR, cacheKey, "tree");
        const stateDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR, cacheKey, "state");
        const dir = fs.existsSync(path.join(treeDir, "build.json")) ? treeDir : canonicalSourcePath;
        result.push({
          dir,
          stateDir,
          gitRef: entry.gitRef,
          ...(entry.variant !== undefined ? { variant: entry.variant } : {}),
        });
      } else {
        result.push({
          dir: canonicalSourcePath,
          gitRef: entry.gitRef,
          ...(entry.variant !== undefined ? { variant: entry.variant } : {}),
        });
      }
    } catch {
      // Isolate broken entries so healthy sibling services and orphaned states still tear down.
    }
  }
  return result;
}

function discoverOrphanedGitSourceStates(
  meshDir: string,
  handledStateDirs: ReadonlySet<string>,
): readonly OrphanedGitSourceStateEntry[] {
  const cacheBaseDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR);
  if (!fs.existsSync(cacheBaseDir)) return [];

  const orphans: OrphanedGitSourceStateEntry[] = [];
  let cacheEntries: fs.Dirent[];
  try {
    cacheEntries = fs.readdirSync(cacheBaseDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const cacheEntry of cacheEntries) {
    if (!cacheEntry.isDirectory()) continue;
    const stateDir = path.join(cacheBaseDir, cacheEntry.name, "state");
    if (handledStateDirs.has(canonicalPath(stateDir))) continue;

    const builderDir = path.join(stateDir, ".builder");
    if (!fs.existsSync(builderDir)) continue;
    let stateFiles: fs.Dirent[];
    try {
      stateFiles = fs.readdirSync(builderDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const file of stateFiles) {
      if (!file.isFile()) continue;
      const match = /^run(?:\.([^.]+))?\.state$/.exec(file.name);
      if (!match) continue;
      const variant = match[1];
      let state;
      try {
        state = readRunState(stateDir, variant);
      } catch (error) {
        currentOutput().warn(
          pc.yellow(
            `⚠️  Skipping unreadable orphaned git source run state ${path.join(builderDir, file.name)}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
        continue;
      }
      if (!state?.projectName) continue;
      orphans.push({
        stateDir,
        projectName: state.projectName,
        ...(variant !== undefined ? { variant } : {}),
        ...(state.anonymousVolumeServices ? { anonymousVolumeServices: state.anonymousVolumeServices } : {}),
        ...(state.allocatedEndpointKeys?.length ? { allocatedEndpointKeys: state.allocatedEndpointKeys } : {}),
      });
    }
  }
  return orphans;
}

export async function handleMeshDown(
  rawStage: string = "dev",
  options: MeshDownOptions = {}
): Promise<number> {
  const stage = (rawStage || "dev").toLowerCase();
  const meshDir = resolveProjectDir(options.projectDir);

  if (stage === "test-unit") {
    throw new ScriptError(
      "mesh down test-unit is no longer supported because meshes have no test topology. " +
      "Use builder service down test-unit -C <service> for service recovery, " +
      "or builder mesh down test for the complete test pipeline.",
    );
  }
  if (!(MESH_COMMAND_STAGES as readonly string[]).includes(stage)) {
    throw new ScriptError(
      `Unknown mesh stage: "${rawStage}". Supported stages: ${MESH_COMMAND_STAGES.join(", ")}`
    );
  }

  currentOutput().log(
    pc.cyan(`\n🧹 Stopping and tearing down global mesh environment [${stage}]...`)
  );

  if (options.debug) {
    try {
      const mode = stage === "dev" ? "dev" : stage === "test" || stage === "test-e2e" ? "e2e" : "prod";
      const { yaml } = compileMeshEnvironment(mode, meshDir, { validateWithDocker: false });
      currentOutput().log(
        pc.yellow("\nFinal merged Mesh YAML configuration:\n"),
        redactYamlSecrets(yaml)
      );
    } catch {
      // Non-critical if YAML compilation fails during down --debug
    }
  }

  const runState = readRunState(meshDir);
  if (runState && stage !== "test" && runState.stage !== stage) {
    throw new ScriptError(`Saved runtime is for ${runState.stage}; use builder mesh down ${runState.stage} -C ${meshDir}`);
  }
  if (runState && stage === "test" && !["test", "test-e2e"].includes(runState.stage)) {
    throw new ScriptError(`Saved runtime is for ${runState.stage}; use its matching down command`);
  }

  if (stage === "test") {
    const handledStateDirs = new Set<string>();
    for (const entry of rootServiceEntriesForCleanup(meshDir)) {
      if (entry.stateDir !== undefined) {
        handledStateDirs.add(canonicalPath(entry.stateDir));
      }
      const status = await handleServiceDown("test", {
        projectDir: entry.dir,
        ...(entry.stateDir !== undefined ? { stateDir: entry.stateDir } : {}),
        ...(entry.gitRef !== undefined ? { gitRef: entry.gitRef } : {}),
        ...(entry.variant !== undefined ? { variant: entry.variant } : {}),
        volumes: Boolean(options.volumes),
        debug: Boolean(options.debug),
      });
      if (status !== 0) return status;
    }

    for (const orphan of discoverOrphanedGitSourceStates(meshDir, handledStateDirs)) {
      await teardownCompose("", orphan.stateDir, {
        projectName: orphan.projectName,
        ...(orphan.anonymousVolumeServices ? { anonymousVolumeServices: orphan.anonymousVolumeServices } : {}),
        removeVolumes: true,
        pruneDanglingLifecycle: "test",
      });
      if (orphan.allocatedEndpointKeys?.length) {
        removeHostPortAllocations(orphan.stateDir, orphan.allocatedEndpointKeys);
      }
      clearRunState(orphan.stateDir, orphan.variant);
    }
  }

  // H6: Robust teardown by project name (does not fail when YAML/env files are broken)
  const candidateProjects = runState?.projectName
    ? [runState.projectName]
    : projectNamesForMeshStage(meshDir, stage);
  const uniqueProjects = Array.from(new Set(candidateProjects));

  const isTestStage = stage === "test" || stage === "test-e2e";
  const lifecycle: BuilderLifecycle = isTestStage ? "test" : stage === "prod" ? "prod" : "dev";

  for (const proj of uniqueProjects) {
    await teardownCompose("", meshDir, {
      projectName: proj,
      ...(runState?.projectName === proj && runState.anonymousVolumeServices ? {anonymousVolumeServices: runState.anonymousVolumeServices} : {}),
      removeVolumes: isTestStage ? true : Boolean(options.volumes),
      pruneDanglingLifecycle: lifecycle,
    });
  }

  clearRunState(meshDir);

  currentOutput().log(
    pc.green(`✅ Global mesh environment [${stage}] stopped and removed.\n`)
  );
  return 0;
}

