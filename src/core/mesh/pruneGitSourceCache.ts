import fs from "node:fs";
import path from "node:path";
import { resolveProjectDir } from "../../utils/paths.js";
import { resolveMeshStage } from "../config/resolveMeshStage.js";
import { currentOutput } from "../output/index.js";
import { getMeshJson } from "./getMeshJson.js";
import { GIT_SOURCES_CACHE_RELATIVE_DIR, tryResolveGitSourceCacheKey } from "./materializeGitSource.js";
import { MESH_CONFIG_STAGES } from "./types.js";

export interface GitSourcePrunePlan {
  readonly cacheBaseDir: string;
  readonly referencedKeys: ReadonlySet<string>;
  readonly staleEntries: readonly string[];
}

function collectRunStateFiles(builderDir: string): readonly string[] {
  if (!fs.existsSync(builderDir)) return [];
  try {
    return fs
      .readdirSync(builderDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^run(?:\..+)?\.state$/.test(entry.name))
      .map((entry) => path.join(builderDir, entry.name));
  } catch {
    return [];
  }
}

function collectReferencedKeysFromMesh(meshDir: string, referencedKeys: Set<string>): void {
  const meshFile = path.join(meshDir, "mesh.json");
  if (!fs.existsSync(meshFile)) return;
  let mesh;
  try {
    mesh = getMeshJson(meshDir);
  } catch {
    // Ignore malformed mesh.json during prune planning; active run states still protect snapshots.
    return;
  }
  for (const stage of MESH_CONFIG_STAGES) {
    try {
      const resolved = resolveMeshStage(mesh, stage, meshFile);
      for (const entry of Object.values(resolved.services)) {
        if (entry.gitRef === undefined) continue;
        const cacheKey = tryResolveGitSourceCacheKey({
          meshDir,
          sourceFile: meshFile,
          sourcePath: entry.source,
          gitRef: entry.gitRef,
          stage,
        });
        if (cacheKey !== undefined) {
          referencedKeys.add(cacheKey);
        }
      }
    } catch {
      // Isolate per-stage errors so valid stages still protect their snapshots.
    }
  }
}

function collectReferencedKeysFromRootRunStates(meshDir: string, referencedKeys: Set<string>): void {
  for (const stateFile of collectRunStateFiles(path.join(meshDir, ".builder"))) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (!parsed || typeof parsed !== "object" || !("referencedGitSourceKeys" in parsed)) continue;
      const keys = (parsed as { referencedGitSourceKeys?: unknown }).referencedGitSourceKeys;
      if (!Array.isArray(keys)) continue;
      for (const key of keys) {
        if (typeof key === "string" && key.length > 0) {
          referencedKeys.add(key);
        }
      }
    } catch {
      // Ignore unreadable run state files during prune planning.
    }
  }
}

export function planGitSourceCachePrune(projectDir: string): GitSourcePrunePlan | null {
  const root = resolveProjectDir(projectDir);
  const cacheBaseDir = path.join(root, GIT_SOURCES_CACHE_RELATIVE_DIR);
  if (!fs.existsSync(cacheBaseDir)) return null;

  const entries = fs.readdirSync(cacheBaseDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  const referencedKeys = new Set<string>();

  collectReferencedKeysFromMesh(root, referencedKeys);
  collectReferencedKeysFromRootRunStates(root, referencedKeys);

  for (const entry of entries) {
    const stateBuilderDir = path.join(cacheBaseDir, entry.name, "state/.builder");
    if (collectRunStateFiles(stateBuilderDir).length > 0) {
      referencedKeys.add(entry.name);
    }
  }

  const staleEntries = entries
    .map((entry) => entry.name)
    .filter((name) => !referencedKeys.has(name))
    .sort((left, right) => left.localeCompare(right));

  return {
    cacheBaseDir,
    referencedKeys,
    staleEntries,
  };
}

export function pruneGitSourceCache(
  projectDir: string,
  options: { readonly dryRun?: boolean } = {},
): readonly string[] {
  const plan = planGitSourceCachePrune(projectDir);
  if (!plan || plan.staleEntries.length === 0) return [];

  const out = currentOutput();
  const removedPaths: string[] = [];
  for (const entryName of plan.staleEntries) {
    const targetPath = path.join(plan.cacheBaseDir, entryName);
    if (options.dryRun) {
      out.log(`rm -rf ${targetPath}`);
    } else {
      fs.rmSync(targetPath, { recursive: true, force: true });
    }
    removedPaths.push(targetPath);
  }
  return removedPaths;
}
