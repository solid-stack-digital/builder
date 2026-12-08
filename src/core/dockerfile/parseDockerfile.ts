export interface DockerInstruction {
  readonly keyword: string;
  readonly value: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface ArgEntry {
  readonly name: string;
  readonly raw: string;
  readonly hasDefault: boolean;
}

export interface DockerStage {
  readonly index: number;
  readonly name: string | undefined;
  readonly from: DockerInstruction;
  readonly base: string;
  readonly instructions: readonly DockerInstruction[];
}

export interface ParsedDockerfile {
  readonly lines: readonly string[];
  readonly eol: "\n" | "\r\n";
  readonly escape: "\\" | "`";
  readonly directiveLineCount: number;
  readonly globalArgs: readonly DockerInstruction[];
  readonly stages: readonly DockerStage[];
}

interface HeredocSpec {
  readonly tag: string;
  readonly stripLeadingTabs: boolean;
}

function endsWithContinuation(line: string, escape: "\\" | "`"): boolean {
  const trimmed = line.trimEnd();
  if (!trimmed.endsWith(escape)) {
    return false;
  }
  let count = 0;
  for (let i = trimmed.length - 1; i >= 0 && trimmed[i] === escape; i--) {
    count++;
  }
  return count % 2 === 1;
}

function stripTrailingContinuation(line: string, escape: "\\" | "`"): string {
  const trimmed = line.trimEnd();
  const idx = trimmed.lastIndexOf(escape);
  return idx >= 0 ? trimmed.slice(0, idx) : line;
}

function extractHeredocs(value: string): readonly HeredocSpec[] {
  const specs: HeredocSpec[] = [];
  let i = 0;
  let quote: '"' | "'" | undefined;
  while (i < value.length) {
    const ch = value[i];
    if (ch === undefined) break;
    if (quote !== undefined) {
      if (ch === quote) {
        quote = undefined;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === "<" && value[i + 1] === "<") {
      let j = i + 2;
      let stripLeadingTabs = false;
      if (value[j] === "-") {
        stripLeadingTabs = true;
        j++;
      }
      while (j < value.length && (value[j] === " " || value[j] === "\t")) {
        j++;
      }
      const markerChar = value[j];
      if (markerChar === '"' || markerChar === "'") {
        const endQuote = value.indexOf(markerChar, j + 1);
        if (endQuote > j + 1) {
          specs.push({ tag: value.slice(j + 1, endQuote), stripLeadingTabs });
          i = endQuote + 1;
          continue;
        }
      } else {
        const rest = value.slice(j);
        const match = /^([^\s"'<>]+)/.exec(rest);
        if (match?.[1] !== undefined) {
          specs.push({ tag: match[1], stripLeadingTabs });
          i = j + match[1].length;
          continue;
        }
      }
    }
    i++;
  }
  return specs;
}

function parseFromValue(value: string): { readonly base: string; readonly name: string | undefined } {
  const tokens = value.trim().split(/\s+/);
  let idx = 0;
  while (idx < tokens.length && tokens[idx]?.startsWith("--")) {
    idx++;
  }
  const base = tokens[idx] ?? "";
  if (base.length === 0) {
    throw new Error("FROM instruction is missing base image");
  }
  const maybeAs = tokens[idx + 1];
  const maybeName = tokens[idx + 2];
  const name =
    maybeAs !== undefined && maybeAs.toLowerCase() === "as" && maybeName !== undefined && maybeName.length > 0
      ? maybeName.toLowerCase()
      : undefined;
  return { base, name };
}

export function parseDockerfile(source: string): ParsedDockerfile {
  const clean = source.startsWith("\uFEFF") ? source.slice(1) : source;
  const eol: "\n" | "\r\n" = clean.includes("\r\n") ? "\r\n" : "\n";
  const lines = clean.split(/\r?\n/);

  let escape: "\\" | "`" = "\\";
  let directiveLineCount = 0;
  for (const line of lines) {
    const match = /^#\s*([a-zA-Z]+)\s*=\s*(.+?)\s*$/.exec(line);
    if (!match) {
      break;
    }
    const key = match[1]?.toLowerCase();
    const val = match[2];
    if (key === "escape" && (val === "\\" || val === "`")) {
      escape = val;
    }
    directiveLineCount++;
  }

  const globalArgs: DockerInstruction[] = [];
  const stages: {
    readonly index: number;
    readonly name: string | undefined;
    readonly from: DockerInstruction;
    readonly base: string;
    readonly instructions: DockerInstruction[];
  }[] = [];

  let i = directiveLineCount;
  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      i++;
      continue;
    }

    const startLine = i;
    let logical = rawLine;
    let endLine = i;

    if (endsWithContinuation(rawLine, escape)) {
      logical = stripTrailingContinuation(rawLine, escape);
      i++;
      while (i < lines.length) {
        const nextLine = lines[i] ?? "";
        const nextTrimmed = nextLine.trim();
        if (nextTrimmed.length === 0 || nextTrimmed.startsWith("#")) {
          i++;
          continue;
        }
        endLine = i;
        if (endsWithContinuation(nextLine, escape)) {
          logical += " " + stripTrailingContinuation(nextLine, escape).trimStart();
          i++;
          continue;
        }
        logical += " " + nextLine.trimStart();
        break;
      }
    }

    const headerMatch = /^\s*([A-Za-z]+)(?:\s+(.*))?$/.exec(logical);
    if (!headerMatch || headerMatch[1] === undefined) {
      throw new Error(`Invalid Dockerfile instruction at line ${startLine + 1}`);
    }
    const keyword = headerMatch[1].toUpperCase();
    const value = (headerMatch[2] ?? "").trim();

    if (keyword === "RUN" || keyword === "COPY" || keyword === "ADD") {
      const heredocs = extractHeredocs(value);
      for (const spec of heredocs) {
        let found = false;
        while (i + 1 < lines.length) {
          i++;
          const bodyLine = lines[i] ?? "";
          const candidate = spec.stripLeadingTabs ? bodyLine.replace(/^\t+/, "") : bodyLine;
          if (candidate === spec.tag) {
            endLine = i;
            found = true;
            break;
          }
        }
        if (!found) {
          throw new Error(`Unterminated heredoc <<${spec.tag} at line ${startLine + 1}`);
        }
      }
    }

    const instruction: DockerInstruction = {
      keyword,
      value,
      startLine,
      endLine,
    };

    if (keyword === "FROM") {
      const parsedFrom = parseFromValue(value);
      stages.push({
        index: stages.length,
        name: parsedFrom.name,
        from: instruction,
        base: parsedFrom.base,
        instructions: [],
      });
    } else if (stages.length === 0) {
      if (keyword === "ARG") {
        globalArgs.push(instruction);
      } else {
        throw new Error(`Instruction ${keyword} is not allowed before the first FROM`);
      }
    } else {
      const currentStage = stages[stages.length - 1];
      if (currentStage !== undefined) {
        currentStage.instructions.push(instruction);
      }
    }

    i++;
  }

  return {
    lines,
    eol,
    escape,
    directiveLineCount,
    globalArgs,
    stages,
  };
}

function tokenizeWords(input: string, escape: "\\" | "`"): readonly string[] {
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let quote: '"' | "'" | undefined;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (ch === undefined) break;

    if (quote !== undefined) {
      current += ch;
      if (ch === escape && quote === '"' && i + 1 < input.length) {
        i++;
        const next = input[i];
        if (next !== undefined) {
          current += next;
        }
      } else if (ch === quote) {
        quote = undefined;
      }
      i++;
      continue;
    }

    if (ch === " " || ch === "\t") {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      i++;
      continue;
    }

    inToken = true;
    if (ch === escape && i + 1 < input.length) {
      current += ch;
      i++;
      const next = input[i];
      if (next !== undefined) {
        current += next;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    }
    current += ch;
    i++;
  }

  if (inToken) {
    tokens.push(current);
  }
  return tokens;
}

export function parseArgEntries(instruction: DockerInstruction, escape: "\\" | "`"): readonly ArgEntry[] {
  const tokens = tokenizeWords(instruction.value, escape);
  return tokens.map((raw) => {
    const eq = raw.indexOf("=");
    if (eq < 0) {
      return { name: raw, raw, hasDefault: false };
    }
    return {
      name: raw.slice(0, eq),
      raw,
      hasDefault: true,
    };
  });
}

export function parseEnvNames(instruction: DockerInstruction, escape: "\\" | "`"): readonly string[] {
  const tokens = tokenizeWords(instruction.value, escape);
  const first = tokens[0];
  if (first === undefined) {
    return [];
  }
  if (!first.includes("=")) {
    return [first];
  }
  const names: string[] = [];
  for (const token of tokens) {
    const eq = token.indexOf("=");
    if (eq > 0) {
      names.push(token.slice(0, eq));
    }
  }
  return names;
}
