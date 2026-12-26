import type { Command } from "commander";
import { handleServiceUp } from "./handler.js";
import { CommandExitError } from "../../../../errors/CommandExitError.js";

export const registerUpCommand = (cmd: Command): void => {
  cmd
    .command("up [stage]")
    .description(
      "Start or test a service environment (dev, prod, test, test-unit, test-e2e)"
    )
    .option("--debug", "Output the merged Docker Compose YAML configuration")
    .option("-d, --detach", "Run containers in the background")
    .option(
      "--dry-run",
      "Compile configuration and validate checks without starting containers"
    )
    .option(
      "--skip-checks",
      "Skip hadolint and conftest pre-flight checks"
    )
    .option(
      "--silence-warnings",
      "Silence non-critical warnings like URL templating hints"
    )
    .option(
      "--full",
      "Run dev with the full effective requisite graph"
    )
    .option(
      "--clean-images",
      "Remove locally built test images on teardown (test stages only)"
    )
    .option(
      "--variant <name>",
      "Service variant to run"
    )
    .option(
      "-C, --project-dir <dir>",
      "Service project directory (defaults to cwd)"
    )
    .addHelpText(
      "after",
      `\nExamples:
  $ builder service up dev
  $ builder service up dev --full
  $ builder service up prod
  $ builder service up test
  $ builder service up test-unit
  $ builder service up test-e2e

JSON overlays: test-unit uses build.json test; test-e2e uses build.json e2e.
These convenience workflow names do not select Dockerfile targets. Main targets are dev, test, and prod.
The test command runs unit tests before E2E.`
    )
    .action(
      async (stage: string = "dev", options: Record<string, any> = {}) => {
        const exitCode = await handleServiceUp(stage, {
          projectDir: options.projectDir,
          debug: options.debug,
          detach: options.detach,
          dryRun: options.dryRun,
          skipChecks: options.skipChecks,
          silenceWarnings: options.silenceWarnings,
          full: Boolean(options.full),
          cleanImages: Boolean(options.cleanImages),
          ...(options.variant !== undefined ? { variant: options.variant } : {}),
        });
        if (exitCode !== 0) {
          throw new CommandExitError(exitCode);
        }
      }
    );
};
