import path from "node:path";
import { exportDockerfile } from "../../../../core/dockerfile/exportDockerfile.js";
import type { MeshConfigStage } from "../../../../core/mesh/types.js";
import { currentOutput } from "../../../../core/output/index.js";
import { resolveProjectDir } from "../../../../utils/paths.js";

export async function handleExportMeshDockerfile(
  source: string,
  stage: MeshConfigStage,
  options: {
    readonly projectDir?: string | undefined;
    readonly out: string;
    readonly service?: string;
    readonly json?: boolean;
  },
): Promise<void> {
  const projectDir = resolveProjectDir(options.projectDir);
  const result = exportDockerfile(
    {
      composition: "mesh",
      stage,
      source,
      ...(options.service !== undefined ? { service: options.service } : {}),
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
      gitRef: result.gitRef ?? null,
    }));
    return;
  }
  currentOutput().log(`context: ${relContext}`);
  currentOutput().log(`dockerfile: ${result.dockerfile}`);
}
