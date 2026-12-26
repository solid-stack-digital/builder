import path from "node:path";
import { assertSingleVariant } from "../../../../core/config/variants.js";
import { runServiceModule, type ServiceModuleRunAdapters } from "../../../../core/runners/runServiceModule.js";
import { ScriptError } from "../../../../errors/ScriptError.js";
import { SERVICE_RUN_STAGES, type Environment, type ServiceRunOptions } from "../../../../types/index.js";
import { getBuildJson } from "../../../../utils/getBuildJson.js";
import { resolveProjectDir } from "../../../../utils/paths.js";

export async function handleServiceRun(
  service: string,
  rawStage: string = "prod",
  options: ServiceRunOptions = {},
  adapters: ServiceModuleRunAdapters = {},
): Promise<number> {
  if (service === "main" || service === "tester") {
    throw new ScriptError(`builder service run cannot target "${service}"; specify an ordinary service`, { exitCode: 2 });
  }
  const stage = (rawStage || "prod").toLowerCase();
  if (!(SERVICE_RUN_STAGES as readonly string[]).includes(stage)) {
    throw new ScriptError(
      `Unknown stage "${rawStage}" for service run. Supported stages: ${SERVICE_RUN_STAGES.join(", ")}`,
      { exitCode: 2 },
    );
  }
  const projectDir = resolveProjectDir(options.projectDir);
  const variant = assertSingleVariant(getBuildJson(projectDir), options.variant, {
    sourceFile: path.join(projectDir, "build.json"),
    command: `builder service run ${service} ${stage}`,
  });
  return runServiceModule(
    {
      service,
      stage: stage as Environment,
      projectDir,
      ...(variant !== undefined ? { variant } : {}),
      debug: Boolean(options.debug),
      ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
      ...(options.cleanImages !== undefined ? { cleanImages: options.cleanImages } : {}),
    },
    adapters,
  );
}
