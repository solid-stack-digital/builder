import type { Command } from "commander";
import { handlePrune } from "./handler.js";
import { CommandExitError } from "../../errors/CommandExitError.js";

export const registerPruneCommand = (cmd: Command): void => {
  cmd
    .command("prune")
    .description("Remove stopped Builder-owned containers, networks, and dangling resources")
    .option("-v, --volumes", "Also prune unused Builder-owned volumes")
    .option("--images", "Prune all unused Builder-owned images (not only dangling)")
    .option("--all", "Prune all unused Builder-owned containers, networks, volumes, and images (excludes build cache)")
    .option("--lifecycle <lifecycle>", "Restrict prune to a lifecycle (dev, prod, test)")
    .option("--build-cache", "Also prune host-wide BuildKit build cache (affects non-builder builds)")
    .option("--dry-run", "Print scoped prune commands without running Docker")
    .option("-C, --project-dir <dir>", "Project directory for pruning stale .builder/git-sources/ snapshots")
    .action(async (options: Record<string, unknown> = {}) => {
      const exitCode = await handlePrune({
        volumes: Boolean(options.volumes),
        images: Boolean(options.images),
        all: Boolean(options.all),
        ...(typeof options.lifecycle === "string" ? { lifecycle: options.lifecycle } : {}),
        buildCache: Boolean(options.buildCache),
        dryRun: Boolean(options.dryRun),
        ...(typeof options.projectDir === "string" ? { projectDir: options.projectDir } : {}),
      });
      if (exitCode !== 0) {
        throw new CommandExitError(exitCode);
      }
    });
};
