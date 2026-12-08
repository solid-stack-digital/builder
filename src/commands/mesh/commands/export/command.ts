import { Argument, type Command } from "commander";
import type { MeshConfigStage } from "../../../../core/mesh/types.js";
import { handleExportMeshDockerfile } from "./handler.js";

export function registerMeshExportCommand(mesh: Command): void {
  const command = mesh.command("export").description("Export mesh configuration");
  command
    .command("dockerfile")
    .description("Export a deployable Dockerfile for a mesh source stage")
    .addArgument(new Argument("<source>", "Mesh source name"))
    .addArgument(new Argument("<stage>", "Stage to export").choices(["dev", "prod", "e2e"]))
    .requiredOption("--out <path>", "Output Dockerfile path")
    .option("-C, --project-dir <dir>", "Mesh project directory (defaults to cwd)")
    .action(async (source: string, stage: MeshConfigStage, options: { projectDir?: string; out: string }) => {
      await handleExportMeshDockerfile(source, stage, {
        projectDir: options.projectDir,
        out: options.out,
      });
    });
}
