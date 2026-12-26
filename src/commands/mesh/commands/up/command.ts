import type { Command } from "commander";
import { handleMeshUp } from "./handler.js";
import { CommandExitError } from "../../../../errors/CommandExitError.js";

export const registerMeshUpCommand = (cmd: Command): void => {
  cmd
    .command("up [stage]")
    .description(
      "Start or test the mesh environment (dev, prod, test)"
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
      "--clean-images",
      "Remove locally built test images on teardown (mesh test only)"
    )
    .option(
      "-C, --project-dir <dir>",
      "Mesh project directory containing mesh.json (defaults to cwd)"
    )
    .addHelpText(
      "after",
      `\nExamples:
  $ builder mesh up dev
  $ builder mesh up prod
  $ builder mesh up test
Mesh JSON overlays: dev, prod, e2e. The test workflow uses base -> prod -> e2e internally.
The test command runs each root service test lifecycle (unit, then service E2E) before global E2E.
For a service’s isolated tests: builder service up test-unit -C <service>.`
    )
    .action(
      async (stage: string = "dev", options: Record<string, any> = {}) => {
        const exitCode = await handleMeshUp(stage, {
          projectDir: options.projectDir,
          debug: options.debug,
          detach: options.detach,
          dryRun: options.dryRun,
          skipChecks: options.skipChecks,
          cleanImages: Boolean(options.cleanImages),
        });
        if (exitCode !== 0) {
          throw new CommandExitError(exitCode);
        }
      }
    );
};
