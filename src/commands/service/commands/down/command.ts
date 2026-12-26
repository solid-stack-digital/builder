import type { Command } from "commander";
import { handleServiceDown } from "./handler.js";
import { CommandExitError } from "../../../../errors/CommandExitError.js";

export const registerDownCommand = (cmd: Command): void => {
  cmd
    .command("down [stage]")
    .description(
      "Stop and remove containers and networks for a service environment (dev, prod, test, test-unit, test-e2e)"
    )
    .option(
      "-v, --volumes",
      "Remove named volumes declared in the volumes section (test stages always remove ephemeral test volumes)"
    )
    .option(
      "--variant <name>",
      "Service variant to tear down"
    )
    .option(
      "-C, --project-dir <dir>",
      "Service project directory (defaults to cwd)"
    )
    .option("--debug", "Output the merged Docker Compose YAML configuration")
    .addHelpText(
      "after",
      `\nExamples:
  $ builder service down
  $ builder service down dev
  $ builder service down prod
  $ builder service down -v`
    )
    .action(
      async (stage: string = "dev", options: Record<string, any> = {}) => {
        const exitCode = await handleServiceDown(stage, {
          projectDir: options.projectDir,
          volumes: options.volumes,
          debug: options.debug,
          ...(options.variant !== undefined ? { variant: options.variant } : {}),
        });
        if (exitCode !== 0) {
          throw new CommandExitError(exitCode);
        }
      }
    );
};
