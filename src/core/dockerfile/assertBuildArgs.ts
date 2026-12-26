import { readFileSync } from "node:fs";
import { ConfigError } from "../../errors/ConfigError.js";
import type { Environment, ExecutionMode } from "../../types/index.js";
import { EXEC_MODE_KEY, INFRA_MODE_KEY } from "../config/builderEnvironment.js";
import { findStage, isPlatformArg, isPredefinedArg, stageClosure, unquoteArgDefault } from "./../dockerfile/analyzeDockerfile.js";
import { parseArgEntries, parseDockerfile, parseEnvNames, type DockerStage, type ParsedDockerfile } from "./../dockerfile/parseDockerfile.js";

export interface EnvArgCollisionEntry {
  readonly key: string;
  readonly sourceFile: string;
  readonly configPath: string;
}

function extractVarRefs(text: string): readonly string[] {
  const names: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "$") {
      i++;
      continue;
    }
    if (text[i + 1] === "{") {
      const close = text.indexOf("}", i + 2);
      if (close > i + 2) {
        const expr = text.slice(i + 2, close);
        const colonDash = expr.indexOf(":-");
        const dash = expr.indexOf("-");
        const name = colonDash >= 0 ? expr.slice(0, colonDash) : dash >= 0 ? expr.slice(0, dash) : expr;
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
          names.push(name);
        }
        i = close + 1;
        continue;
      }
    }
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i + 1));
    if (match?.[0] !== undefined) {
      names.push(match[0]);
      i += 1 + match[0].length;
      continue;
    }
    i++;
  }
  return names;
}

export function collectTargetClosureArgNames(input: {
  readonly dockerfile: string;
  readonly target: string | undefined;
  readonly args: Readonly<Record<string, string>>;
  readonly stage: Environment;
  readonly composition: "service" | "mesh";
}): {
  readonly parsed: ParsedDockerfile;
  readonly closure: readonly DockerStage[];
  readonly closureArgNames: ReadonlySet<string>;
  readonly globalFromVarNames: ReadonlySet<string>;
  readonly effectiveTargetName: string;
} {
  const fail = (reason: string): never => {
    throw new ConfigError({
      sourceFile: input.dockerfile,
      configPath: `Dockerfile.${input.target ?? "final"}`,
      stage: input.stage,
      composition: input.composition,
      reason,
    });
  };

  const parseOrFail = (): ParsedDockerfile => {
    try {
      return parseDockerfile(readFileSync(input.dockerfile, "utf8"));
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  };
  const parsed = parseOrFail();

  const resolveRootStage = (): DockerStage => {
    const found = input.target !== undefined
      ? findStage(parsed, input.target)
      : parsed.stages[parsed.stages.length - 1];
    if (!found) {
      return fail(input.target !== undefined ? `Dockerfile target "${input.target}" not found` : "Dockerfile has no FROM stage");
    }
    return found;
  };
  const rootStage = resolveRootStage();

  const closureOrFail = () => {
    try {
      return stageClosure(parsed, rootStage, input.args);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  };
  const closure = closureOrFail();

  const globalArgNames = new Set<string>();
  const globalArgDeps = new Map<string, readonly string[]>();
  for (const inst of parsed.globalArgs) {
    for (const entry of parseArgEntries(inst, parsed.escape)) {
      globalArgNames.add(entry.name);
      if (entry.hasDefault) {
        const eq = entry.raw.indexOf("=");
        const rawVal = eq >= 0 ? entry.raw.slice(eq + 1) : "";
        const isSingleQuoted = rawVal.length >= 2 && rawVal.startsWith("'") && rawVal.endsWith("'");
        if (!isSingleQuoted) {
          const unquoted = unquoteArgDefault(rawVal, parsed.escape);
          globalArgDeps.set(entry.name, extractVarRefs(unquoted));
        }
      }
    }
  }

  const closureArgNames = new Set<string>();
  const globalFromVarNames = new Set<string>();
  const globalQueue: string[] = [];
  for (const stage of closure) {
    for (const ref of extractVarRefs(stage.from.value)) {
      if (globalArgNames.has(ref) && !globalFromVarNames.has(ref)) {
        globalFromVarNames.add(ref);
        globalQueue.push(ref);
      }
    }
    for (const inst of stage.instructions) {
      if (inst.keyword === "ARG") {
        for (const entry of parseArgEntries(inst, parsed.escape)) {
          closureArgNames.add(entry.name);
        }
      }
    }
  }

  while (globalQueue.length > 0) {
    const name = globalQueue.shift();
    if (name === undefined) continue;
    for (const dep of globalArgDeps.get(name) ?? []) {
      if (globalArgNames.has(dep) && !globalFromVarNames.has(dep)) {
        globalFromVarNames.add(dep);
        globalQueue.push(dep);
      }
    }
  }

  const effectiveTargetName = input.target ?? rootStage.name ?? String(rootStage.index);
  return { parsed, closure, closureArgNames, globalFromVarNames, effectiveTargetName };
}

export function assertNoEnvArgCollisions(input: {
  readonly dockerfile: string;
  readonly target: string | undefined;
  readonly args: Readonly<Record<string, string>>;
  readonly envEntries: readonly EnvArgCollisionEntry[];
  readonly stage: Environment;
  readonly composition: "service" | "mesh";
}): void {
  if (input.envEntries.length === 0) return;
  const { closureArgNames, globalFromVarNames, effectiveTargetName } = collectTargetClosureArgNames({
    dockerfile: input.dockerfile,
    target: input.target,
    args: input.args,
    stage: input.stage,
    composition: input.composition,
  });
  for (const entry of input.envEntries) {
    if (isPredefinedArg(entry.key) || isPlatformArg(entry.key)) continue;
    if (closureArgNames.has(entry.key) || globalFromVarNames.has(entry.key)) {
      throw new ConfigError({
        sourceFile: entry.sourceFile,
        configPath: entry.configPath,
        stage: input.stage,
        composition: input.composition,
        value: entry.key,
        reason: `Runtime environment variable "${entry.key}" collides with Dockerfile ARG in target "${effectiveTargetName}" (${input.dockerfile})`,
      });
    }
  }
}

export function assertBuildArgs(input: {
  readonly dockerfile: string;
  readonly target: ExecutionMode;
  readonly args: Readonly<Record<string, string>>;
  readonly stage: Environment;
  readonly composition: "service" | "mesh";
}): void {
  const fail = (reason: string): never => {
    throw new ConfigError({
      sourceFile: input.dockerfile,
      configPath: `Dockerfile.${input.target}`,
      stage: input.stage,
      composition: input.composition,
      reason,
    });
  };

  const { parsed, closure, closureArgNames, globalFromVarNames } = collectTargetClosureArgNames({
    dockerfile: input.dockerfile,
    target: input.target,
    args: input.args,
    stage: input.stage,
    composition: input.composition,
  });

  for (const stage of closure) {
    for (const inst of stage.instructions) {
      if (inst.keyword === "ENV") {
        for (const envName of parseEnvNames(inst, parsed.escape)) {
          if (envName === EXEC_MODE_KEY || envName === INFRA_MODE_KEY) {
            fail(`Dockerfile must not set ${envName} with ENV`);
          }
        }
      }
    }
  }

  for (const stage of parsed.stages) {
    for (const inst of stage.instructions) {
      if (inst.keyword === "ONBUILD" && /^(ARG|ENV)(?:\s|$)/i.test(inst.value)) {
        fail("Dockerfile must not use ONBUILD ARG or ONBUILD ENV");
      }
    }
  }

  for (const modeKey of [EXEC_MODE_KEY, INFRA_MODE_KEY]) {
    if (!closureArgNames.has(modeKey)) {
      fail(`Dockerfile target "${input.target}" does not declare ARG ${modeKey}`);
    }
  }

  for (const argName of Object.keys(input.args)) {
    if (argName === EXEC_MODE_KEY || argName === INFRA_MODE_KEY) {
      continue;
    }
    if (isPredefinedArg(argName)) {
      continue;
    }
    if (!closureArgNames.has(argName) && !globalFromVarNames.has(argName)) {
      fail(`Dockerfile target "${input.target}" does not declare ARG ${argName}`);
    }
  }
}
