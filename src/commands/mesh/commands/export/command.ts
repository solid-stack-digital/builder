import { Argument, type Command } from "commander";
import type { MeshConfigStage } from "../../../../core/mesh/types.js";
import { handleExportMeshDockerfile } from "./handler.js";

export function registerMeshExportCommand(mesh: Command): void {
  const command = mesh.command("export").description("Export mesh configuration");
  command
    .command("dockerfile")
    .description("Export a deployable Dockerfile for a mesh source (or tester) stage")
    .addArgument(new Argument("<source>", "Mesh source name or tester"))
    .addArgument(new Argument("<stage>", "Stage to export").choices(["dev", "prod", "e2e"]))
    .option("--service <name>", "Service name inside the mesh source to export (defaults to main)")
    .requiredOption("--out <path>", "Output Dockerfile path")
    .option("--json", "Emit machine-readable JSON output to stdout")
    .option("-C, --project-dir <dir>", "Mesh project directory (defaults to cwd)")
    .action(async (source: string, stage: MeshConfigStage, options: { projectDir?: string; out: string; service?: string; json?: boolean }) => {
      await handleExportMeshDockerfile(source, stage, {
        projectDir: options.projectDir,
        out: options.out,
        ...(options.service !== undefined ? { service: options.service } : {}),
        ...(options.json !== undefined ? { json: options.json } : {}),
      });
    });
}
