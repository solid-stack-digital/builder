import {
  parseArgEntries,
  type DockerInstruction,
  type DockerStage,
  type ParsedDockerfile,
} from "./parseDockerfile.js";

const PREDEFINED_ARGS = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "FTP_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
]);

const PLATFORM_ARGS = new Set([
  "TARGETPLATFORM",
  "TARGETOS",
  "TARGETARCH",
  "TARGETVARIANT",
  "BUILDPLATFORM",
  "BUILDOS",
  "BUILDARCH",
  "BUILDVARIANT",
  "TARGETSTAGE",
]);

export function isPredefinedArg(name: string): boolean {
  return PREDEFINED_ARGS.has(name.toUpperCase()) || name.startsWith("BUILDKIT_");
}

export function isPlatformArg(name: string): boolean {
  return PLATFORM_ARGS.has(name);
}

export function findStage(file: ParsedDockerfile, name: string): DockerStage | undefined {
  const lower = name.toLowerCase();
  return file.stages.find((stage) => stage.name === lower);
}

export function unquoteArgDefault(rawValue: string, escape: "\\" | "`"): string {
  if (rawValue.length >= 2) {
    const first = rawValue[0];
    const last = rawValue[rawValue.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      const inner = rawValue.slice(1, -1);
      if (first === "'") {
        return inner;
      }
      let out = "";
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (ch === escape && i + 1 < inner.length) {
          i++;
          out += inner[i] ?? "";
        } else if (ch !== undefined) {
          out += ch;
        }
      }
      return out;
    }
  }
  return rawValue;
}

export function resolveGlobalArgs(
  file: ParsedDockerfile,
  args: Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const inst of file.globalArgs) {
    for (const entry of parseArgEntries(inst, file.escape)) {
      const supplied = Object.hasOwn(args, entry.name) ? args[entry.name] : undefined;
      if (supplied !== undefined) {
        map.set(entry.name, supplied);
        continue;
      }
      if (!entry.hasDefault) {
        continue;
      }
      const eq = entry.raw.indexOf("=");
      const rawVal = eq >= 0 ? entry.raw.slice(eq + 1) : "";
      const isSingleQuoted = rawVal.length >= 2 && rawVal.startsWith("'") && rawVal.endsWith("'");
      const unquoted = unquoteArgDefault(rawVal, file.escape);
      if (isSingleQuoted) {
        map.set(entry.name, unquoted);
        continue;
      }
      try {
        map.set(entry.name, expandFromBase(unquoted, args, map));
      } catch {
        map.delete(entry.name);
      }
    }
  }
  return map;
}

export function expandFromBase(
  base: string,
  args: Readonly<Record<string, string>>,
  globalDefaults: ReadonlyMap<string, string>,
): string {
  const lookup = (name: string): string | undefined => {
    if (Object.hasOwn(args, name)) {
      return args[name];
    }
    return globalDefaults.get(name);
  };

  let out = "";
  let i = 0;
  while (i < base.length) {
    const ch = base[i];
    if (ch !== "$") {
      out += ch ?? "";
      i++;
      continue;
    }
    const next = base[i + 1];
    if (next === "{") {
      const close = base.indexOf("}", i + 2);
      if (close < 0) {
        out += "$";
        i++;
        continue;
      }
      const expr = base.slice(i + 2, close);
      const colonDash = expr.indexOf(":-");
      const dash = expr.indexOf("-");
      if (colonDash >= 0) {
        const varName = expr.slice(0, colonDash);
        const fallback = expr.slice(colonDash + 2);
        const val = lookup(varName);
        out += val !== undefined && val.length > 0 ? val : fallback;
      } else if (dash >= 0) {
        const varName = expr.slice(0, dash);
        const fallback = expr.slice(dash + 1);
        const val = lookup(varName);
        out += val !== undefined ? val : fallback;
      } else {
        const val = lookup(expr);
        if (val === undefined) {
          throw new Error(`Unset variable ${expr} in FROM ${base}`);
        }
        out += val;
      }
      i = close + 1;
      continue;
    }
    const simpleMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(base.slice(i + 1));
    if (simpleMatch?.[0] !== undefined) {
      const varName = simpleMatch[0];
      const val = lookup(varName);
      if (val === undefined) {
        throw new Error(`Unset variable ${varName} in FROM ${base}`);
      }
      out += val;
      i += 1 + varName.length;
      continue;
    }
    out += "$";
    i++;
  }
  return out;
}

function stripSurroundingQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

function extractInstructionStageRefs(instruction: DockerInstruction): readonly string[] {
  const refs: string[] = [];
  if (instruction.keyword === "COPY" || instruction.keyword === "ADD") {
    const tokens = instruction.value.split(/\s+/);
    for (const token of tokens) {
      if (token.startsWith("--from=")) {
        refs.push(stripSurroundingQuotes(token.slice("--from=".length)));
      }
    }
  } else if (instruction.keyword === "RUN") {
    const tokens = instruction.value.split(/\s+/);
    for (const token of tokens) {
      if (token.startsWith("--mount=")) {
        const opts = token.slice("--mount=".length).split(",");
        for (const opt of opts) {
          if (opt.startsWith("from=")) {
            refs.push(stripSurroundingQuotes(opt.slice("from=".length)));
          }
        }
      }
    }
  }
  return refs;
}

function resolveEarlierStage(
  file: ParsedDockerfile,
  currentIndex: number,
  ref: string,
): DockerStage | undefined {
  if (/^\d+$/.test(ref)) {
    const idx = Number(ref);
    if (idx < currentIndex) {
      return file.stages[idx];
    }
    return undefined;
  }
  const lower = ref.toLowerCase();
  for (let i = 0; i < currentIndex; i++) {
    const candidate = file.stages[i];
    if (candidate?.name === lower) {
      return candidate;
    }
  }
  return undefined;
}

/** Ascending stage index for an already-located DockerStage. */
export function stageClosure(
  file: ParsedDockerfile,
  rootStage: DockerStage,
  args: Readonly<Record<string, string>>,
): readonly DockerStage[] {
  const globalDefaults = resolveGlobalArgs(file, args);
  const visited = new Set<number>();
  const queue: DockerStage[] = [rootStage];

  while (queue.length > 0) {
    const stage = queue.shift();
    if (!stage || visited.has(stage.index)) {
      continue;
    }
    visited.add(stage.index);

    const expandedBase = expandFromBase(stage.base, args, globalDefaults);
    const parentStage = resolveEarlierStage(file, stage.index, expandedBase);
    if (parentStage && !visited.has(parentStage.index)) {
      queue.push(parentStage);
    }

    for (const inst of stage.instructions) {
      for (const ref of extractInstructionStageRefs(inst)) {
        if (ref.includes("$")) {
          throw new Error(`Variable reference in from=${ref} is not supported`);
        }
        const depStage = resolveEarlierStage(file, stage.index, ref);
        if (depStage && !visited.has(depStage.index)) {
          queue.push(depStage);
        }
      }
    }
  }

  return [...visited]
    .sort((a, b) => a - b)
    .map((idx) => file.stages[idx])
    .filter((s): s is DockerStage => s !== undefined);
}

/** Ascending stage index. `args` expands variables in FROM lines. Throws Error with a plain reason. */
export function targetClosure(
  file: ParsedDockerfile,
  target: string,
  args: Readonly<Record<string, string>>,
): readonly DockerStage[] {
  const rootStage = findStage(file, target);
  if (!rootStage) {
    throw new Error(`Dockerfile target "${target}" not found`);
  }
  return stageClosure(file, rootStage, args);
}
