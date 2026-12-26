import fs from "node:fs";
import path from "node:path";
import type { EnvArgCollisionEntry } from "../dockerfile/assertBuildArgs.js";
import { extractComposeBuildArgs, normalizeComposeEnvironment } from "./composeEnvironment.js";
import { readDotenvValues } from "./dotenv.js";
import type { ComposeService, ExportableBuild } from "./types.js";

export function isRemoteBuildContext(context: string): boolean {
  return /^(?:https?|git|ssh|file):\/\//i.test(context) || /^github\.com\//i.test(context) || /^[^/]+@[^:]+:/.test(context);
}

/**
 * Extracts a local non-inline, non-remote Docker build specification from a Compose service.
 * Returns `undefined` when the service is image-only, uses `dockerfile_inline`, or has a remote context.
 */
export function extractLocalComposeBuild(
  service: ComposeService,
  baseDir: string,
  configPath: string,
  sourceFile?: string,
): ExportableBuild | undefined {
  const build = service.build;
  if (build === undefined || build === null) return undefined;
  if (typeof build === "string") {
    if (isRemoteBuildContext(build)) return undefined;
    const contextDir = path.resolve(baseDir, build);
    const dockerfile = path.resolve(contextDir, "Dockerfile");
    return {
      contextDir,
      dockerfile,
      args: {},
      referenceArgKeys: [],
      buildKeys: ["context"],
      valuelessArgKeys: [],
    };
  }
  if (typeof build !== "object" || Array.isArray(build)) return undefined;
  const record = build as Record<string, unknown>;
  if (record.dockerfile_inline !== undefined) return undefined;
  const rawContext = typeof record.context === "string" ? record.context : ".";
  if (isRemoteBuildContext(rawContext)) return undefined;
  const contextDir = path.resolve(baseDir, rawContext);
  const rawDockerfile = typeof record.dockerfile === "string" ? record.dockerfile : "Dockerfile";
  const dockerfile = path.resolve(contextDir, rawDockerfile);
  const target = typeof record.target === "string" ? record.target : undefined;
  const extracted = extractComposeBuildArgs(record.args, `${configPath}.build.args`, sourceFile);
  return {
    contextDir,
    dockerfile,
    ...(target !== undefined ? { target } : {}),
    args: extracted.args,
    referenceArgKeys: [],
    buildKeys: Object.keys(record),
    valuelessArgKeys: extracted.valuelessKeys,
  };
}

/**
 * Collects runtime env keys declared in a Compose service's `environment` and `env_file` entries.
 */
export function collectComposeServiceEnvEntries(
  service: ComposeService,
  composeFile: string,
  serviceName: string,
  extraDotenvFiles: readonly { readonly filePath: string; readonly configPath: string }[] = [],
): EnvArgCollisionEntry[] {
  const entries: EnvArgCollisionEntry[] = [];
  const composeDir = path.dirname(composeFile);
  const envMap = normalizeComposeEnvironment(service.environment, `services.${serviceName}.environment`);
  for (const key of Object.keys(envMap)) {
    entries.push({
      key,
      sourceFile: composeFile,
      configPath: `services.${serviceName}.environment.${key}`,
    });
  }
  const files = Array.isArray(service.env_file) ? service.env_file : service.env_file ? [service.env_file] : [];
  for (const item of files) {
    const candidate = typeof item === "string"
      ? item
      : item && typeof item === "object"
        ? (item as { path?: unknown }).path
        : undefined;
    if (typeof candidate !== "string") continue;
    const resolved = path.resolve(composeDir, candidate);
    if (!fs.existsSync(resolved)) continue;
    const values = readDotenvValues(resolved);
    for (const key of Object.keys(values)) {
      entries.push({
        key,
        sourceFile: resolved,
        configPath: `services.${serviceName}.env_file.${key}`,
      });
    }
  }
  for (const extra of extraDotenvFiles) {
    if (!fs.existsSync(extra.filePath)) continue;
    const values = readDotenvValues(extra.filePath);
    for (const key of Object.keys(values)) {
      entries.push({
        key,
        sourceFile: extra.filePath,
        configPath: `${extra.configPath}.${key}`,
      });
    }
  }
  return entries;
}
