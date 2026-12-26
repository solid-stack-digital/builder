import path from "node:path";
import { exportDockerfile } from "../../../../core/dockerfile/exportDockerfile.js";
import { currentOutput } from "../../../../core/output/index.js";
import { ScriptError } from "../../../../errors/ScriptError.js";
import type { Environment } from "../../../../types/index.js";
import { resolveProjectDir } from "../../../../utils/paths.js";

export async function handleExportServiceDockerfile(
  stage: Environment,
  options: {
    readonly projectDir?: string | undefined;
    readonly out: string;
    readonly full?: boolean;
    readonly service?: string;
    readonly variant?: string;
    readonly json?: boolean;
  },
): Promise<void> {
  if (options.full && stage !== "dev") {
    throw new ScriptError("--full is only valid with the dev stage", { exitCode: 2 });
  }
  const projectDir = resolveProjectDir(options.projectDir);
  const result = exportDockerfile(
    {
      composition: "service",
      stage,
      full: Boolean(options.full),
      ...(options.service !== undefined ? { service: options.service } : {}),
      ...(options.variant !== undefined ? { variant: options.variant } : {}),
    },
    { projectDir, out: options.out },
  );
  const relContext = path.relative(projectDir, result.context).replace(/\\/g, "/") || ".";
  if (options.json) {
    currentOutput().log(JSON.stringify({
      context: relContext,
      dockerfile: result.dockerfile,
      dockerignore: result.dockerignore ?? null,
      stage: result.stage,
      service: result.service,
      variant: result.variant ?? null,
    }));
    return;
  }
  currentOutput().log(`context: ${relContext}`);
  currentOutput().log(`dockerfile: ${result.dockerfile}`);
}
