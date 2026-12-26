import { Argument, type Command } from "commander";
import { CommandExitError } from "../../../../errors/CommandExitError.js";
import { SERVICE_RUN_STAGES } from "../../../../types/index.js";
import { handleServiceRun } from "./handler.js";

export const registerRunCommand = (cmd: Command): void => {
  cmd
    .command("run")
    .description("Run a single ordinary module (and its transitive requisites) in an isolated project")
    .addArgument(new Argument("<service>", "Declared ordinary service name"))
    .addArgument(new Argument("[stage]", "Configuration stage (defaults to prod)").choices([...SERVICE_RUN_STAGES]).default("prod"))
    .option("--variant <name>", "Service variant to run")
    .option("--dry-run", "Compile configuration and validate checks without starting containers")
    .option("--debug", "Output the merged Docker Compose YAML configuration")
    .option("--clean-images", "Remove locally built images on teardown")
    .option("-C, --project-dir <dir>", "Service project directory (defaults to cwd)")
    .addHelpText(
      "after",
      `\nExamples:
  $ builder service run migrate
  $ builder service run migrate e2e
  $ builder service run migrate prod --variant web
  $ builder service run seed prod --dry-run`,
    )
    .action(async (service: string, stage: string = "prod", options: { variant?: string; dryRun?: boolean; debug?: boolean; cleanImages?: boolean; projectDir?: string } = {}) => {
      const exitCode = await handleServiceRun(service, stage, {
        ...(options.projectDir !== undefined ? { projectDir: options.projectDir } : {}),
        ...(options.variant !== undefined ? { variant: options.variant } : {}),
        ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        ...(options.debug !== undefined ? { debug: options.debug } : {}),
        ...(options.cleanImages !== undefined ? { cleanImages: options.cleanImages } : {}),
      });
      if (exitCode !== 0) {
        throw new CommandExitError(exitCode);
      }
    });
};
