import { ScriptError } from "../../errors/ScriptError.js";
import type { BuildJson } from "../../types/index.js";

export type VariantSelectionPolicy = "required" | "all-or-one";

export interface VariantSelectionContext {
  readonly sourceFile: string;
  readonly command: string;
}

export function declaredVariantNames(build: BuildJson): readonly string[] {
  return build.variants ? Object.keys(build.variants).sort((a, b) => a.localeCompare(b)) : [];
}

export function resolveRequestedVariant(
  build: BuildJson,
  requestedVariant: string | undefined,
  policy: VariantSelectionPolicy,
  context: VariantSelectionContext,
): readonly (string | undefined)[] {
  const declared = declaredVariantNames(build);
  if (declared.length === 0) {
    if (requestedVariant !== undefined) {
      throw new ScriptError(
        `${context.command}: --variant "${requestedVariant}" was provided, but ${context.sourceFile} declares no variants`,
        { exitCode: 2 },
      );
    }
    return [undefined];
  }

  if (requestedVariant !== undefined) {
    if (!declared.includes(requestedVariant)) {
      throw new ScriptError(
        `${context.command}: unknown variant "${requestedVariant}" in ${context.sourceFile}. Valid variants: ${declared.join(", ")}`,
        { exitCode: 2 },
      );
    }
    return [requestedVariant];
  }

  if (policy === "required") {
    throw new ScriptError(
      `${context.command}: ${context.sourceFile} declares variants; specify --variant <name>. Valid variants: ${declared.join(", ")}`,
      { exitCode: 2 },
    );
  }

  return declared;
}

export function assertSingleVariant(
  build: BuildJson,
  requestedVariant: string | undefined,
  context: VariantSelectionContext,
): string | undefined {
  const resolved = resolveRequestedVariant(build, requestedVariant, "required", context);
  return resolved[0];
}
