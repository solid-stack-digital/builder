import { spawnSync } from "node:child_process";

export interface GitCommandResult {
  readonly status: number;
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly spawnError?: Error;
}

export type GitCommandRunner = (
  args: readonly string[],
  options: { readonly cwd: string; readonly input?: Buffer | string },
) => GitCommandResult;

const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export const defaultGitCommandRunner: GitCommandRunner = (args, options) => {
  const result = spawnSync("git", [...args], {
    cwd: options.cwd,
    input: options.input,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
  });
  return {
    status: result.status ?? -1,
    stdout: Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? ""),
    stderr: typeof result.stderr === "string" ? result.stderr : (result.stderr?.toString("utf8") ?? ""),
    ...(result.error ? { spawnError: result.error } : {}),
  };
};
