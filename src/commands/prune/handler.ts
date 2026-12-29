import { spawnSync } from "node:child_process";
import {
  parseBuilderLifecycle,
  pruneBuilderResources,
  type DockerPruneSpawner,
  type PruneOptions,
} from "../../core/dockerPrune.js";

export interface PruneCliOptions {
  readonly volumes?: boolean;
  readonly images?: boolean;
  readonly all?: boolean;
  readonly lifecycle?: string;
  readonly buildCache?: boolean;
  readonly dryRun?: boolean;
  readonly projectDir?: string;
}

export async function handlePrune(
  options: PruneCliOptions = {},
  spawn: DockerPruneSpawner = spawnSync,
): Promise<number> {
  const parsed: PruneOptions = {
    volumes: Boolean(options.volumes),
    images: Boolean(options.images),
    all: Boolean(options.all),
    ...(options.lifecycle !== undefined
      ? { lifecycle: parseBuilderLifecycle(options.lifecycle) }
      : {}),
    buildCache: Boolean(options.buildCache),
    dryRun: Boolean(options.dryRun),
    ...(options.projectDir !== undefined ? { projectDir: options.projectDir } : {}),
  };
  return pruneBuilderResources(parsed, spawn);
}
