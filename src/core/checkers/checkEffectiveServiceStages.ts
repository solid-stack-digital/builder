import path from "node:path";
import type { Environment } from "../../types/index.js";
import { getBuildJson } from "../../utils/getBuildJson.js";
import { resolveProjectDir } from "../../utils/paths.js";
import { compileServiceComposition } from "../composition/compileServiceComposition.js";
import { validateDormantServiceModules } from "../composition/validateDormantModules.js";
import { resolveBuildStage } from "../config/resolveBuildStage.js";

const PROFILES: readonly { readonly stage: Environment; readonly full?: boolean; readonly isolated: boolean }[] = [
  { stage: "dev", isolated: true },
  { stage: "dev", full: true, isolated: false },
  { stage: "prod", isolated: false },
  { stage: "test", isolated: true },
  { stage: "e2e", isolated: false },
];

export function checkAllEffectiveServiceStages(projectDir: string, variant?: string): void {
  const root = resolveProjectDir(projectDir);
  const buildJson = getBuildJson(root);
  const sourceFile = path.join(root, "build.json");
  for (const profile of PROFILES) {
    compileServiceComposition(profile.stage, root, {
      ...(profile.full ? { full: true } : {}),
      ...(variant !== undefined ? { variant } : {}),
      validationMode: true,
    });
    const effective = resolveBuildStage(buildJson, profile.stage, sourceFile, {
      isolated: profile.isolated,
      ...(variant !== undefined ? { variant } : {}),
    });
    validateDormantServiceModules(effective, profile.stage);
  }
}
