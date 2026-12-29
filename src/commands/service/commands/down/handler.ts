import path from "node:path";
import pc from "picocolors";
import { compileEnvironment } from "../../../../core/compileEnvironment.js";
import { assertSingleVariant } from "../../../../core/config/variants.js";
import { teardownCompose } from "../../../../core/teardownCompose.js";
import { ScriptError } from "../../../../errors/ScriptError.js";
import type { BuilderLifecycle, Environment, ServiceDownOptions } from "../../../../types/index.js";
import { getBuildJson } from "../../../../utils/getBuildJson.js";
import { resolveProjectDir } from "../../../../utils/paths.js";
import { redactYamlSecrets } from "../../../../utils/redactSecrets.js";
import {
  clearRunState,
  projectNamesForServiceStage,
  readRunState,
} from "../../../../utils/runState.js";
import { currentOutput } from "../../../../core/output/index.js";

export async function handleServiceDown(
  rawStage: string = "dev",
  options: ServiceDownOptions = {}
): Promise<number> {
  const projectDir = resolveProjectDir(options.projectDir);
  const stage = (rawStage || "dev").toLowerCase();

  const validStages = ["dev", "prod", "test", "test-unit", "test-e2e"];
  if (!validStages.includes(stage)) {
    throw new ScriptError(
      `Unknown environment stage: "${rawStage}". Supported stages: dev, prod, test, test-unit, test-e2e`
    );
  }

  let variant = options.variant;
  try {
    variant = assertSingleVariant(getBuildJson(projectDir), options.variant, {
      sourceFile: path.join(projectDir, "build.json"),
      command: `builder service down ${stage}`,
    });
  } catch (error) {
    if (error instanceof ScriptError) throw error;
    // Allow recovery teardown when build.json is temporarily invalid.
  }

  currentOutput().log(
    pc.cyan(`\n🧹 Stopping and tearing down service environment [${stage}]...`)
  );

  if (options.debug) {
    try {
      let env: Environment = "dev";
      if (stage === "prod") env = "prod";
      else if (stage === "test" || stage === "test-unit") env = "test";
      else if (stage === "test-e2e") env = "e2e";

      const finalYamlConfig = compileEnvironment(env, projectDir, variant !== undefined ? { variant } : {});
      currentOutput().log(
        pc.yellow("Final merged YAML configuration:\n"),
        redactYamlSecrets(finalYamlConfig)
      );
    } catch {
      // Non-critical if YAML compilation fails during down --debug
    }
  }

  // H6: Robust teardown by project name (does not fail when YAML/env files are broken)
  const stateDir = options.stateDir ? resolveProjectDir(options.stateDir) : projectDir;
  const runState = readRunState(stateDir, variant);
  if (runState && stage !== "test" && runState.stage !== stage) {
    throw new ScriptError(`Saved runtime is for ${runState.stage}; use builder service down ${runState.stage} -C ${projectDir}`);
  }
  if (runState && stage === "test" && !["test", "test-unit", "test-e2e"].includes(runState.stage)) {
    throw new ScriptError(`Saved runtime is for ${runState.stage}; use its matching down command`);
  }
  const candidateProjects = runState?.projectName
    ? [runState.projectName]
    : projectNamesForServiceStage(projectDir, stage, variant, options.gitRef);
  const uniqueProjects = Array.from(new Set(candidateProjects));

  const isTestStage = stage === "test" || stage === "test-unit" || stage === "test-e2e";
  const lifecycle: BuilderLifecycle = isTestStage ? "test" : stage === "prod" ? "prod" : "dev";

  for (const proj of uniqueProjects) {
    await teardownCompose("", projectDir, {
      projectName: proj,
      ...(runState?.projectName === proj && runState.anonymousVolumeServices ? {anonymousVolumeServices: runState.anonymousVolumeServices} : {}),
      removeVolumes: isTestStage ? true : Boolean(options.volumes),
      pruneDanglingLifecycle: lifecycle,
    });
  }

  clearRunState(stateDir, variant);

  currentOutput().log(
    pc.green(`✅ Service environment [${stage}] stopped and removed.\n`)
  );
  return 0;
}

