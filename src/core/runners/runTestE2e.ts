import path from "node:path";
import pc from "picocolors";
import { stringify } from "yaml";
import { getBuildJson } from "../../utils/getBuildJson.js";
import type { RunOptions } from "../RunOptions.js";
import { compileServiceComposition } from "../composition/compileServiceComposition.js";
import { resolveRequestedVariant } from "../config/variants.js";
import { persistHostPortAllocations, removeHostPortAllocations } from "../config/hostPorts.js";
import { checkHostPortCollisions, extractHostPorts } from "../../utils/checkPortCollision.js";
import { redactYamlSecrets } from "../../utils/redactSecrets.js";
import { clearRunState, writeRunState } from "../../utils/runState.js";
import { runWithCleanup } from "../runWithCleanup.js";
import { teardownCompose } from "../teardownCompose.js";
import { runFiniteTester, type FiniteTesterAdapters } from "./runFiniteTester.js";
import { currentOutput } from "../output/index.js";
export interface E2eRuntimeAdapters { finite?: FiniteTesterAdapters; teardown?: typeof teardownCompose; checkPorts?: typeof checkHostPortCollisions }
async function runSingleTestE2e(options:RunOptions,variant:string|undefined,adapters:E2eRuntimeAdapters={}):Promise<number> {
  const stateDir=options.stateDir??options.projectDir;
  const compiled=compileServiceComposition("e2e",options.projectDir,{...(variant!==undefined?{variant}:{}),...(options.stateDir!==undefined?{stateDir}:{}),...(options.gitRef!==undefined?{gitRef:options.gitRef}:{}),validationMode:Boolean(options.dryRun)}),yaml=stringify(compiled.compose);
  if(options.debug)currentOutput().log(redactYamlSecrets(yaml));
  if(options.dryRun)return 0;
  await (adapters.checkPorts??checkHostPortCollisions)(extractHostPorts(yaml));
  await (adapters.teardown??teardownCompose)(yaml,options.projectDir,{removeVolumes:true,silent:true});
  persistHostPortAllocations(stateDir,compiled.allocations);
  writeRunState(stateDir,{projectName:compiled.projectName,stage:"test-e2e",configStage:"e2e",workflow:"test",composition:"service",projectDir:stateDir,...(variant!==undefined?{variant}:{}),runtimeServiceNames:compiled.runtimeServiceNames,testerServiceNames:compiled.testerServiceNames,allocatedEndpointKeys:[...compiled.allocations.keys()]},variant);
  const removeImages=options.cleanImages?("local" as const):undefined;
  return runWithCleanup(()=>runFiniteTester(compiled,options.projectDir,{...adapters.finite,cleanImages:Boolean(options.cleanImages)}),async()=>{await (adapters.teardown??teardownCompose)(yaml,options.projectDir,{removeVolumes:true,...(removeImages?{removeImages}:{}),pruneDanglingLifecycle:"test"});removeHostPortAllocations(stateDir,[...compiled.allocations.keys()]);clearRunState(stateDir,variant);});
}
export async function runTestE2e(options:RunOptions,adapters:E2eRuntimeAdapters={}):Promise<number> {
  const variants = resolveRequestedVariant(getBuildJson(options.projectDir), options.variant, "all-or-one", {
    sourceFile: path.join(options.projectDir, "build.json"),
    command: "builder service up test-e2e",
  });
  for (const variant of variants) {
    if (variants.length > 1 && variant !== undefined) {
      currentOutput().log(pc.bold(pc.cyan(`\n[variant: ${variant}] Running E2E tests\n`)));
    }
    const status = await runSingleTestE2e(options, variant, adapters);
    if (status !== 0) return status;
  }
  return 0;
}
