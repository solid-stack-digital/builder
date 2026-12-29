import { spawnSync } from "node:child_process";
import pc from "picocolors";
import { ScriptError } from "../errors/ScriptError.js";
import { BUILDER_LIFECYCLES, type BuilderLifecycle } from "../types/index.js";
import {
  BUILDER_LIFECYCLE_LABEL,
  BUILDER_OWNER_LABEL,
} from "./composition/compileGraphComposition.js";
import { pruneGitSourceCache } from "./mesh/pruneGitSourceCache.js";
import { currentOutput } from "./output/index.js";

export type PruneResourceKind =
  | "container"
  | "network"
  | "volume"
  | "image"
  | "build-cache";

export interface DockerPruneSpawnResult {
  readonly status: number | null;
  readonly stdout?: string | Buffer | null;
  readonly stderr?: string | Buffer | null;
  readonly error?: Error;
}

export type DockerPruneSpawner = (
  command: string,
  args: readonly string[],
  options?: { readonly stdio?: "inherit" | "pipe"; readonly encoding?: BufferEncoding },
) => DockerPruneSpawnResult;

export interface PruneOptions {
  readonly volumes?: boolean;
  readonly images?: boolean;
  readonly all?: boolean;
  readonly lifecycle?: BuilderLifecycle;
  readonly buildCache?: boolean;
  readonly dryRun?: boolean;
  readonly projectDir?: string;
}

export interface PruneCommand {
  readonly kind: PruneResourceKind;
  readonly args: readonly string[];
  readonly hostWide: boolean;
}

function isBuilderLifecycle(value: string): value is BuilderLifecycle {
  return (BUILDER_LIFECYCLES as readonly string[]).includes(value);
}

/** Validate and narrow a CLI lifecycle string to a BuilderLifecycle. */
export function parseBuilderLifecycle(raw: string): BuilderLifecycle {
  if (!isBuilderLifecycle(raw)) {
    throw new ScriptError(
      `Invalid lifecycle "${raw}". Expected one of: ${BUILDER_LIFECYCLES.join(", ")}`,
      { exitCode: 2 },
    );
  }
  return raw;
}

function lifecycleFilters(lifecycle?: BuilderLifecycle): readonly string[] {
  const args = ["--filter", `label=${BUILDER_OWNER_LABEL}=true`];
  if (lifecycle !== undefined) {
    args.push("--filter", `label=${BUILDER_LIFECYCLE_LABEL}=${lifecycle}`);
  }
  return args;
}

/** Build Docker CLI arguments for pruning dangling Builder-owned images in a lifecycle. */
export function buildDanglingImagePruneArgs(
  lifecycle: BuilderLifecycle,
): readonly string[] {
  return ["image", "prune", "-f", ...lifecycleFilters(lifecycle)];
}

/** Plan the exact sequence of Docker prune commands for the given options. */
export function buildPruneCommands(
  options: PruneOptions,
): readonly PruneCommand[] {
  if (options.buildCache && options.lifecycle !== undefined) {
    throw new ScriptError(
      "--build-cache cannot be combined with --lifecycle because BuildKit build cache pruning is host-wide",
      { exitCode: 2 },
    );
  }

  const filters = lifecycleFilters(options.lifecycle);
  const includeVolumes = Boolean(options.volumes || options.all);
  const includeAllImages = Boolean(options.images || options.all);

  const commands: PruneCommand[] = [
    {
      kind: "container",
      args: ["container", "prune", "-f", ...filters],
      hostWide: false,
    },
    {
      kind: "network",
      args: ["network", "prune", "-f", ...filters],
      hostWide: false,
    },
  ];

  if (includeVolumes) {
    commands.push({
      kind: "volume",
      args: ["volume", "prune", "-f", "-a", ...filters],
      hostWide: false,
    });
  }

  commands.push({
    kind: "image",
    args: [
      "image",
      "prune",
      "-f",
      ...(includeAllImages ? ["-a"] : []),
      ...filters,
    ],
    hostWide: false,
  });

  if (options.buildCache) {
    commands.push({
      kind: "build-cache",
      args: ["builder", "prune", "-f"],
      hostWide: true,
    });
  }

  return commands;
}

/** Execute (or dry-run) Builder-scoped Docker resource pruning. */
export async function pruneBuilderResources(
  options: PruneOptions = {},
  spawn: DockerPruneSpawner = spawnSync,
): Promise<number> {
  const commands = buildPruneCommands(options);
  const out = currentOutput();
  const inherit = out.mode === "normal";

  if (commands.some((cmd) => cmd.hostWide)) {
    out.warn(
      "Pruning BuildKit build cache is host-wide and affects non-builder Docker builds.",
    );
  }

  for (const cmd of commands) {
    if (options.dryRun) {
      out.log(`docker ${cmd.args.join(" ")}`);
      continue;
    }
    const result = spawn("docker", [...cmd.args], {
      stdio: inherit ? "inherit" : "pipe",
      encoding: "utf-8",
    });
    if (!inherit) {
      if (result.stdout) out.write("stdout", String(result.stdout));
      if (result.stderr) out.write("stderr", String(result.stderr));
    }
    if (result.error || result.status !== 0) {
      const detail =
        result.error?.message ??
        (result.stderr ? String(result.stderr) : undefined) ??
        `exit code ${result.status}`;
      throw new ScriptError(`Failed to prune Builder ${cmd.kind}s: ${detail}`);
    }
  }

  if (options.lifecycle === undefined) {
    pruneGitSourceCache(options.projectDir ?? process.cwd(), { dryRun: Boolean(options.dryRun) });
  }

  if (!options.dryRun) {
    out.log(pc.green("Builder-owned Docker resources pruned."));
  }
  return 0;
}
