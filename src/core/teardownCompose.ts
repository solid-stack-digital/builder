import { spawn } from "node:child_process";
import { ScriptError } from "../errors/ScriptError.js";
import type { BuilderLifecycle } from "../types/index.js";
import { resolveProjectDir } from "../utils/paths.js";
import { setTearingDown } from "./composeCleanup.js";
import { buildDanglingImagePruneArgs } from "./dockerPrune.js";
import { currentOutput } from "./output/index.js";

export type TeardownImageRemoval = "local";

export interface TeardownOptions {
  readonly removeVolumes?: boolean;
  readonly removeImages?: TeardownImageRemoval;
  readonly pruneDanglingLifecycle?: BuilderLifecycle;
  readonly anonymousVolumeServices?: readonly string[];
  readonly projectName?: string;
  readonly silent?: boolean;
  /** Internal process boundary for deterministic tests. */
  readonly spawnProcess?: typeof spawn;
}

function runSpawn(
  executable: string,
  args: string[],
  cwd: string,
  input?: string,
  silent = false,
  timeoutMs = 60_000,
  spawnProcess: typeof spawn = spawn
): Promise<{ status: number | null; error?: Error }> {
  const out = currentOutput();
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnProcess(executable, args, {
        cwd,
        stdio: [input ? "pipe" : "ignore", ...(silent ? (["ignore", "ignore"] as const) : out.childStdio())],
      });
      if (!silent) out.pipeChild(child);
    } catch (err: any) {
      return resolve({ status: null, error: err });
    }

    let timer: NodeJS.Timeout | null = null;
    if (timeoutMs) {
      timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve({
          status: null,
          error: new Error(`Teardown timed out after ${timeoutMs}ms`),
        });
      }, timeoutMs);
      timer.unref();
    }

    if (input && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.write(input);
      child.stdin.end();
    }

    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({ status: null, error: err });
    });

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ status: code });
    });
  });
}

export async function teardownCompose(
  yamlConfig: string,
  projectDir: string,
  options: TeardownOptions = {}
): Promise<void> {
  const absProjectDir = resolveProjectDir(projectDir);
  const removeVolumes = options.removeVolumes ?? true;
  const silent = Boolean(options.silent);

  setTearingDown(true);
  try {
    const baseArgs: string[] = ["compose"];
    if (options.projectName) {
      baseArgs.push("-p", options.projectName);
    } else {
      baseArgs.push("--project-directory", absProjectDir, "-f", "-");
    }

    const inputData = options.projectName ? undefined : yamlConfig;

    if (!removeVolumes) {
      await runSpawn(
        "docker",
        [...baseArgs, "rm", "-s", "-f", "-v"],
        absProjectDir,
        inputData,
        true,
        15_000,
        options.spawnProcess,
      );
    }

    const downArgs = [...baseArgs, "down"];
    if (removeVolumes) {
      downArgs.push("-v");
    }
    if (options.removeImages === "local") {
      downArgs.push("--rmi", "local");
    }
    downArgs.push("--remove-orphans");

    let result = await runSpawn(
      "docker",
      downArgs,
      absProjectDir,
      inputData,
      silent,
      60_000,
      options.spawnProcess
    );

    // Retry once if down failed (e.g. active network endpoints race condition)
    if (result.error || result.status !== 0) {
      await new Promise((r) => setTimeout(r, 1000));
      result = await runSpawn(
        "docker",
        downArgs,
        absProjectDir,
        inputData,
        silent,
        60_000,
        options.spawnProcess
      );
    }

    if (result.error || result.status !== 0) {
      const detail = result.error?.message ?? `exit code ${result.status ?? "unknown"}`;
      throw new ScriptError(
        `Failed to tear down Compose project in ${absProjectDir} after two attempts: ${detail}`,
        result.error ? { cause: result.error } : undefined,
      );
    }

    if (options.pruneDanglingLifecycle && !silent) {
      const pruneResult = await runSpawn(
        "docker",
        [...buildDanglingImagePruneArgs(options.pruneDanglingLifecycle)],
        absProjectDir,
        undefined,
        true,
        30_000,
        options.spawnProcess,
      );
      if (pruneResult.error || pruneResult.status !== 0) {
        const detail =
          pruneResult.error?.message ?? `exit code ${pruneResult.status ?? "unknown"}`;
        currentOutput().warn(
          `Best-effort dangling image prune failed for lifecycle ${options.pruneDanglingLifecycle}: ${detail}`,
        );
      }
    }
  } finally {
    setTearingDown(false);
  }
}
