import { checkInfra } from "../../core/checkers/checkInfra.js";
import { checkDependencies } from "../../utils/checkDependencies.js";
import { resolveProjectDir } from "../../utils/paths.js";

export interface CheckHandlerOptions {
  projectDir?: string;
  variant?: string;
}

export async function handleCheck(
  options: CheckHandlerOptions = {}
): Promise<number> {
  const projectDir = resolveProjectDir(options.projectDir);
  checkDependencies();
  checkInfra(projectDir, {}, options.variant !== undefined ? { variant: options.variant } : {});
  return 0;
}
