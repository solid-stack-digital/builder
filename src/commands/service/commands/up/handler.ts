import path from "node:path";
import { assertSingleVariant, resolveRequestedVariant } from "../../../../core/config/variants.js";
import { runDev } from "../../../../core/runners/runDev.js";
import { runProd } from "../../../../core/runners/runProd.js";
import { runTest } from "../../../../core/runners/runTest.js";
import { runTestE2e } from "../../../../core/runners/runTestE2e.js";
import { runTestUnit } from "../../../../core/runners/runTestUnit.js";
import { ScriptError } from "../../../../errors/ScriptError.js";
import { SERVICE_STAGES, type ServiceUpOptions } from "../../../../types/index.js";
import { getBuildJson } from "../../../../utils/getBuildJson.js";
import { resolveProjectDir } from "../../../../utils/paths.js";

export async function handleServiceUp(
  rawStage?: string,
  options: ServiceUpOptions = {}
): Promise<number> {
  const projectDir = resolveProjectDir(options.projectDir);
  const stage = (rawStage || "dev").toLowerCase();

  const isFull = Boolean(options.full);
  if(isFull&&stage!=="dev")throw new ScriptError("--full applies only to service dev");
  if(options.detach&&!["dev","prod"].includes(stage))throw new ScriptError("--detach applies only to dev/prod; tests are finite");
  if(options.cleanImages&&!["test","test-unit","test-e2e"].includes(stage))throw new ScriptError("--clean-images applies only to test, test-unit, and test-e2e",{exitCode:2});
  const sourceFile = path.join(projectDir, "build.json");
  if (stage === "dev" || stage === "prod") {
    const variant = assertSingleVariant(getBuildJson(projectDir), options.variant, {
      sourceFile,
      command: `builder service up ${stage}`,
    });
    const runOptions = {
      projectDir,
      debug: Boolean(options.debug),
      detach: Boolean(options.detach),
      dryRun: Boolean(options.dryRun),
      silenceWarnings: Boolean(options.silenceWarnings),
      full: isFull,
      cleanImages: Boolean(options.cleanImages),
      ...(variant !== undefined ? { variant } : {}),
    };
    return stage === "dev" ? await runDev(runOptions) : await runProd(runOptions);
  }
  if (stage === "test-unit" || stage === "test-e2e" || stage === "test") {
    resolveRequestedVariant(getBuildJson(projectDir), options.variant, "all-or-one", {
      sourceFile,
      command: `builder service up ${stage}`,
    });
    const runOptions = {
      projectDir,
      debug: Boolean(options.debug),
      detach: Boolean(options.detach),
      dryRun: Boolean(options.dryRun),
      silenceWarnings: Boolean(options.silenceWarnings),
      full: isFull,
      cleanImages: Boolean(options.cleanImages),
      ...(options.variant !== undefined ? { variant: options.variant } : {}),
    };
    if (stage === "test-unit") return await runTestUnit(runOptions);
    if (stage === "test-e2e") return await runTestE2e(runOptions);
    return await runTest(runOptions);
  }

  throw new ScriptError(
    `Unknown environment stage: "${rawStage}". Supported stages: ${SERVICE_STAGES.join(", ")}`
  );
}
