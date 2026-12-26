import { Argument, type Command } from "commander";
import type { Environment } from "../../../../types/index.js";
import { handleExportServiceDockerfile } from "./dockerfile.js";
import { handleExportEnv } from "./handler.js";

export function registerExportCommand(service: Command): void {
  const command = service.command("export").description("Export service configuration");
  command.command("env")
    .description("Export the application's resolved environment for one or all stages")
    .addArgument(new Argument("[stage]", "Stage to export (defaults to all four)").choices(["dev", "prod", "test", "e2e"]))
    .option("-C, --project-dir <dir>", "Service project directory (defaults to cwd)")
    .option("--full", "Export dev with mock dependencies and integrated infra mode")
    .option("--variant <name>", "Service variant to export")
    .option("--silence-warnings", "Silence non-critical URL templating warnings")
    .addHelpText("after", `\nExamples:
  $ builder service export env
  $ builder service export env dev
  $ builder service export env e2e -C ./services/backend
  $ builder service export env dev --full
  $ builder service export env prod --variant web`)
    .action(async (stage: string | undefined, options) => {
      await handleExportEnv(stage, {
        projectDir: options.projectDir,
        full: Boolean(options.full),
        ...(options.variant !== undefined ? { variant: options.variant } : {}),
        silenceWarnings: options.silenceWarnings,
      });
    });

  command.command("dockerfile")
    .description("Export a deployable Dockerfile for a service stage")
    .addArgument(new Argument("<stage>", "Stage to export").choices(["dev", "prod", "test", "e2e"]))
    .option("--service <name>", "Service name to export (defaults to main)")
    .option("--variant <name>", "Service variant to export")
    .requiredOption("--out <path>", "Output Dockerfile path")
    .option("--json", "Emit machine-readable JSON output to stdout")
    .option("-C, --project-dir <dir>", "Service project directory (defaults to cwd)")
    .option("--full", "Export dev with mock dependencies and integrated infra mode")
    .action(async (stage: Environment, options: { projectDir?: string; out: string; full?: boolean; service?: string; variant?: string; json?: boolean }) => {
      await handleExportServiceDockerfile(stage, {
        projectDir: options.projectDir,
        out: options.out,
        full: Boolean(options.full),
        ...(options.service !== undefined ? { service: options.service } : {}),
        ...(options.variant !== undefined ? { variant: options.variant } : {}),
        ...(options.json !== undefined ? { json: options.json } : {}),
      });
    });
}
