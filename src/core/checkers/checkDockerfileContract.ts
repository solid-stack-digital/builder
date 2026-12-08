import { readFileSync } from "node:fs";
import pc from "picocolors";
import { ConfigError } from "../../errors/ConfigError.js";
import type { BuildJson } from "../../types/index.js";
import { resolveProjectDir } from "../../utils/paths.js";
import { resolveApplicationDockerfile } from "../config/pathSafety.js";
import { parseDockerfile } from "../dockerfile/parseDockerfile.js";
import { currentOutput } from "../output/index.js";
import { getDockerfilePolicyDir } from "../templates.js";
import { CONFTEST_IMAGE } from "./constants.js";
import { runStep } from "./runStep.js";

interface StageSummary {
  readonly name: string;
  readonly parent: string;
  readonly command?: string;
  readonly entrypoint?: string;
  readonly health?: string;
}

export function assertMainDockerfileContract(projectDir: string, activeStage: "dev" | "test" | "prod"): void {
  const file = resolveApplicationDockerfile(projectDir, "Dockerfile", activeStage);
  const fail = (reason: string): never => {
    throw new ConfigError({
      sourceFile: file,
      configPath: `Dockerfile.${activeStage}`,
      stage: activeStage,
      composition: "service",
      reason,
    });
  };

  const parseOrFail = (): ReturnType<typeof parseDockerfile> => {
    try {
      return parseDockerfile(readFileSync(file, "utf8"));
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  };
  const parsed = parseOrFail();

  const stages = new Map<string, StageSummary>();
  for (const stage of parsed.stages) {
    const name = stage.name ?? `__${stage.index}`;
    let command: string | undefined;
    let entrypoint: string | undefined;
    let health: string | undefined;
    for (const inst of stage.instructions) {
      if (inst.keyword === "CMD") command = inst.value;
      else if (inst.keyword === "ENTRYPOINT") entrypoint = inst.value;
      else if (inst.keyword === "HEALTHCHECK") health = inst.value;
    }
    stages.set(name, {
      name,
      parent: stage.base.toLowerCase(),
      ...(command !== undefined ? { command } : {}),
      ...(entrypoint !== undefined ? { entrypoint } : {}),
      ...(health !== undefined ? { health } : {}),
    });
  }

  for (const name of ["dev", "test", "prod"]) {
    if (!stages.has(name)) fail(`Missing required Dockerfile target ${name}`);
  }
  const visited = new Set<string>();
  let cursor = stages.get(activeStage);
  let runtime = false;
  let health: string | undefined;
  let effectiveCmd: string | undefined;
  let effectiveEntrypoint: string | undefined;
  while (cursor) {
    if (visited.has(cursor.name)) fail(`Dockerfile stage inheritance cycle at ${cursor.name}`);
    visited.add(cursor.name);
    runtime ||= Boolean(cursor.command || cursor.entrypoint);
    if (effectiveCmd === undefined && cursor.command !== undefined) effectiveCmd = cursor.command;
    if (effectiveEntrypoint === undefined && cursor.entrypoint !== undefined) effectiveEntrypoint = cursor.entrypoint;
    if (health === undefined && cursor.health !== undefined) health = cursor.health;
    cursor = stages.get(cursor.parent);
  }
  if (!runtime) fail(`${activeStage} requires an effective CMD or ENTRYPOINT`);
  if (activeStage !== "test" && (!health || /^NONE$/i.test(health.trim()))) fail(`${activeStage} requires a valid healthcheck`);
  if (
    activeStage === "dev" &&
    [effectiveEntrypoint, effectiveCmd].some(
      (instruction) => instruction !== undefined && /(?:nohup|&\s*(?:["']?\s*\]|\s*$)|--daemon)/i.test(instruction),
    )
  ) {
    fail("dev runtime must remain in foreground");
  }
}

export function checkDockerfileContract(build: BuildJson, projectDir: string): void {
  const root = resolveProjectDir(projectDir);
  const relative = "Dockerfile";
  resolveApplicationDockerfile(root, relative);
  const policyDir = getDockerfilePolicyDir();
  currentOutput().log(pc.cyan(`\n🔍 Validating Builder Dockerfile contract (${relative})...`));
  runStep("docker", ["run","--rm","--network","none","--mount",`type=bind,src=${root},dst=/project,readonly`,"--mount",`type=bind,src=${policyDir},dst=/builder-policy,readonly`,"-w","/project",CONFTEST_IMAGE,"test",relative,"-p","/builder-policy"],root,{stepName:"Dockerfile Contract",targetFile:relative});
}
