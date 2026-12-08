import { spawnSync } from "node:child_process";
import { ScriptError } from "../../errors/ScriptError.js";

export type BuildArgsByService = Readonly<Record<string, Readonly<Record<string, string>>>>;
export type ComposeInterpolator = (projectDir: string, args: BuildArgsByService) => BuildArgsByService;

export function needsInterpolation(value: string): boolean {
  return value.replace(/\$\$/g, "").includes("$");
}

interface ComposeConfigOutput {
  readonly services?: Readonly<
    Record<
      string,
      {
        readonly build?: {
          readonly args?: Readonly<Record<string, unknown>>;
        };
      }
    >
  >;
}

export const composeInterpolator: ComposeInterpolator = (projectDir, args) => {
  const services: Record<string, { readonly build: { readonly context: string; readonly args: Readonly<Record<string, string>> } }> = {};
  for (const [serviceName, serviceArgs] of Object.entries(args)) {
    services[serviceName] = {
      build: {
        context: ".",
        args: serviceArgs,
      },
    };
  }

  const result = spawnSync(
    "docker",
    ["compose", "--project-directory", projectDir, "-f", "-", "config", "--format", "json"],
    {
      input: JSON.stringify({ services }),
      encoding: "utf8",
    },
  );

  if (result.error) {
    throw new ScriptError(`Failed to run docker compose config: ${result.error.message}`);
  }
  const stderr = result.stderr ?? "";
  const unsetMatch = /The \\?"([A-Za-z_]\w*)\\?" variable is not set/.exec(stderr);
  if (unsetMatch?.[1] !== undefined) {
    throw new ScriptError(`Build argument variable "${unsetMatch[1]}" is not set and has no default`);
  }
  if (result.status !== 0) {
    throw new ScriptError(`docker compose config failed: ${stderr.trim() || `exit ${result.status ?? 1}`}`);
  }

  const parsed = JSON.parse(result.stdout) as ComposeConfigOutput;
  const resolved: Record<string, Record<string, string>> = {};
  for (const [serviceName, inputArgs] of Object.entries(args)) {
    const outArgs = parsed.services?.[serviceName]?.build?.args ?? {};
    const serviceResolved: Record<string, string> = {};
    for (const key of Object.keys(inputArgs)) {
      const rawVal = outArgs[key];
      const strVal = typeof rawVal === "string" ? rawVal : rawVal === null || rawVal === undefined ? "" : String(rawVal);
      serviceResolved[key] = strVal.replace(/\$\$/g, "$");
    }
    resolved[serviceName] = serviceResolved;
  }
  return resolved;
};
