import path from "node:path";
import type { RunOptions } from "../RunOptions.js";
import pc from "picocolors";
import { getBuildJson } from "../../utils/getBuildJson.js";
import { resolveRequestedVariant } from "../config/variants.js";
import { runTestUnit, type UnitRuntimeAdapters } from "./runTestUnit.js";
import { runTestE2e, type E2eRuntimeAdapters } from "./runTestE2e.js";
import { compileServiceComposition } from "../composition/compileServiceComposition.js";
import { currentOutput } from "../output/index.js";

export interface TestRuntimeAdapters { unit?:UnitRuntimeAdapters; e2e?:E2eRuntimeAdapters }

async function runSingleVariantTest(options: RunOptions, variant: string | undefined, adapters: TestRuntimeAdapters = {}): Promise<number> {
  const compileOpts = { ...(variant !== undefined ? { variant } : {}), validationMode: true };
  compileServiceComposition("test", options.projectDir, compileOpts);
  compileServiceComposition("e2e", options.projectDir, compileOpts);
  const label = variant !== undefined ? ` [variant: ${variant}]` : "";
  // --- STAGE 1: Unit & Isolated Tests ---
  currentOutput().log(pc.bold(pc.blue(`\n========================================`)));
  currentOutput().log(pc.bold(pc.blue(`🧪 [1/2] STAGE: UNIT & ISOLATED TESTS${label}`)));
  currentOutput().log(pc.bold(pc.blue(`========================================\n`)));

  const unitStatus = await runTestUnit({ ...options, ...(variant !== undefined ? { variant } : {}), skipBanner: true }, adapters.unit);

  if (unitStatus !== 0) {
    currentOutput().error(
      pc.red(
        `\n❌ [1/2] Unit tests${label} failed with exit code ${unitStatus}. Aborting E2E tests.\n`,
      ),
    );
    return unitStatus;
  }

  currentOutput().log(
    pc.bold(pc.green(`\n✅ [1/2] Unit tests${label} passed successfully.\n`)),
  );

  // --- STAGE 2: Integrated E2E Tests ---
  currentOutput().log(pc.bold(pc.blue(`========================================`)));
  currentOutput().log(pc.bold(pc.blue(`🚦 [2/2] STAGE: INTEGRATED E2E TESTS${label}`)));
  currentOutput().log(pc.bold(pc.blue(`========================================\n`)));

  const e2eStatus = await runTestE2e({ ...options, ...(variant !== undefined ? { variant } : {}), skipBanner: true }, adapters.e2e);

  if (e2eStatus !== 0) {
    currentOutput().error(
      pc.red(`\n❌ [2/2] E2E tests${label} failed with exit code ${e2eStatus}.\n`),
    );
    return e2eStatus;
  }

  currentOutput().log(pc.bold(pc.green(`\n✅ [2/2] E2E tests${label} passed successfully.\n`)));
  return 0;
}

export const runTest = async (options: RunOptions, adapters: TestRuntimeAdapters = {}): Promise<number> => {
  const variants = resolveRequestedVariant(getBuildJson(options.projectDir), options.variant, "all-or-one", {
    sourceFile: path.join(options.projectDir, "build.json"),
    command: "builder service up test",
  });
  for (const variant of variants) {
    const status = await runSingleVariantTest(options, variant, adapters);
    if (status !== 0) return status;
  }
  currentOutput().log(
    pc.bold(
      pc.green(`🎉 All test stages (unit + e2e) completed successfully!\n`),
    ),
  );
  return 0;
};
