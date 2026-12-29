import path from "node:path";
import type { Environment } from "../../types/index.js";
import { getBuildJson } from "../../utils/getBuildJson.js";
import { resolveProjectDir } from "../../utils/paths.js";
import { executionProfile } from "../config/executionProfile.js";
import { resolveBuildStage } from "../config/resolveBuildStage.js";
import { compileGraphComposition } from "./compileGraphComposition.js";
import type { ComposeInterpolator } from "./interpolateBuildArgs.js";
import type { CompiledComposition } from "./types.js";
export interface CompileServiceCompositionOptions {
  readonly full?: boolean | undefined;
  readonly variant?: string | undefined;
  readonly rootService?: string | undefined;
  readonly stateDir?: string | undefined;
  readonly gitRef?: string | undefined;
  readonly silenceWarnings?: boolean | undefined;
  readonly validationMode?: boolean | undefined;
  readonly interpolate?: ComposeInterpolator | undefined;
}
export function compileServiceComposition(stage:Environment,projectDir:string,options:CompileServiceCompositionOptions={}):CompiledComposition {
  const root=resolveProjectDir(projectDir),isolated=options.rootService===undefined&&executionProfile(stage,"service",Boolean(options.full)).infraMode==="isolated";
  const build=resolveBuildStage(getBuildJson(root),stage,path.join(root,"build.json"),{isolated,...(options.variant!==undefined?{variant:options.variant}:{})});
  return compileGraphComposition({
    stage,
    composition:"service",
    projectDir:root,
    ...(options.stateDir!==undefined?{stateDir:resolveProjectDir(options.stateDir)}:{}),
    ...(options.gitRef!==undefined?{gitRef:options.gitRef}:{}),
    name:build.name,
    instances:new Map([["",build]]),
    full:Boolean(options.full),
    ...(options.variant!==undefined?{variant:options.variant}:{}),
    ...(options.rootService!==undefined?{rootService:options.rootService}:{}),
    validationMode:Boolean(options.validationMode),
    ...(options.interpolate?{interpolate:options.interpolate}:{}),
  });
}
