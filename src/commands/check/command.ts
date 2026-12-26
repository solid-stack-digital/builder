import type { Command } from "commander";
import { handleCheck } from "./handler.js";
import { CommandExitError } from "../../errors/CommandExitError.js";

export const registerCheckCommand = (cmd: Command) => {
  cmd
    .command("check")
    .description("Run infrastructure and contract checks (hadolint, conftest)")
    .option(
      "--variant <name>",
      "Validate only the specified service variant",
    )
    .option(
      "-C, --project-dir <dir>",
      "Service project directory (defaults to cwd)",
    )
    .addHelpText(
      "after",
      `\nExamples:
  $ builder check
  $ builder check --variant web
  $ builder check -C ./services/backend`,
    )
    .action(async (options: Record<string, any> = {}) => {
      const exitCode = await handleCheck({
        projectDir: options.projectDir,
        ...(options.variant !== undefined ? { variant: options.variant } : {}),
      });
      if (exitCode !== 0) {
        throw new CommandExitError(exitCode);
      }
    });
};
