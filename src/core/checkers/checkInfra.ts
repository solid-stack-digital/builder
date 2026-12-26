import path from "node:path";
import pc from "picocolors";
import { getBuildJson } from "../../utils/getBuildJson.js";
import { resolveProjectDir } from "../../utils/paths.js";
import { resolveRequestedVariant } from "../config/variants.js";
import { checkDockerfile } from "./checkDockerfile.js";
import { checkDockerfileContract } from "./checkDockerfileContract.js";
import { checkAllEffectiveServiceStages } from "./checkEffectiveServiceStages.js";
import { currentOutput } from "../output/index.js";

export interface InfraCheckAdapters { dockerfile?:typeof checkDockerfile; dockerfileContract?:typeof checkDockerfileContract }
export interface CheckInfraOptions { readonly variant?: string | undefined }
export function checkInfra(projectDir: string = process.cwd(),adapters:InfraCheckAdapters={},options:CheckInfraOptions={}): void {
  const absProjectDir = resolveProjectDir(projectDir);
  const buildJson = getBuildJson(absProjectDir);

  (adapters.dockerfile??checkDockerfile)(buildJson, absProjectDir);
  (adapters.dockerfileContract??checkDockerfileContract)(buildJson, absProjectDir);
  const variants = resolveRequestedVariant(buildJson, options.variant, "all-or-one", {
    sourceFile: path.join(absProjectDir, "build.json"),
    command: "builder check",
  });
  for (const variant of variants) {
    checkAllEffectiveServiceStages(absProjectDir, variant);
  }

  currentOutput().log(pc.green("\nAll V3 service infrastructure and contract checks passed.\n"));
}
