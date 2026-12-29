import path from "node:path";
import pc from "picocolors";
import { stringify } from "yaml";
import { getBuildJson } from "../../utils/getBuildJson.js";
import type { RunOptions } from "../RunOptions.js";
import { compileServiceComposition } from "../composition/compileServiceComposition.js";
import type { CompiledComposition } from "../composition/types.js";
import { nodeId } from "../config/types.js";
import { resolveRequestedVariant } from "../config/variants.js";
import { persistHostPortAllocations, removeHostPortAllocations } from "../config/hostPorts.js";
import { checkHostPortCollisions, extractHostPorts } from "../../utils/checkPortCollision.js";
import { redactYamlSecrets } from "../../utils/redactSecrets.js";
import { clearRunState, writeRunState } from "../../utils/runState.js";
import { runWithCleanup } from "../runWithCleanup.js";
import { runCompose } from "../runCompose.js";
import { teardownCompose } from "../teardownCompose.js";
import { inspectRunnerExit } from "./runFiniteTester.js";
import { finishFollow, followerFor, type FollowCompose } from "./liveLogs.js";
import { currentOutput } from "../output/index.js";
export type InspectServiceExit = (yaml:string,projectDir:string,service:string)=>number|undefined;
export interface UnitRuntimeAdapters { compose?: typeof runCompose; teardown?: typeof teardownCompose; checkPorts?: typeof checkHostPortCollisions; inspectExit?: InspectServiceExit; follow?: FollowCompose }
/** Isolated unit graph with on-inframode-isolated modules: start detached, wait for main, report main's exit. */
async function runUnitWithLocalModules(compiled:CompiledComposition,yaml:string,main:string,projectDir:string,compose:typeof runCompose,inspectExit:InspectServiceExit,follow:FollowCompose,cleanImages?:boolean):Promise<number> {
  const removeImages=cleanImages?("local" as const):undefined;
  const composeOpts={removeVolumes:true,...(removeImages?{removeImages}:{}),pruneDanglingLifecycle:"test" as const};
  const started=await compose(["up","--build","--detach",...compiled.runtimeServiceNames],yaml,projectDir,{...composeOpts,timeoutMs:120_000});
  if(started!==0){try{await compose(["logs","--no-color"],yaml,projectDir,composeOpts);}catch(error){currentOutput().warn("Could not collect startup logs",error);}return started;}
  const follower=follow(["logs","--follow","--no-color",main],yaml,projectDir);
  const waited=await compose(["wait",main],yaml,projectDir,composeOpts);
  const status=inspectExit(yaml,projectDir,main)??(waited===0?1:waited);
  await finishFollow(follower);
  return status;
}
async function runSingleTestUnit(options:RunOptions,variant:string|undefined,adapters:UnitRuntimeAdapters={}):Promise<number> {
  const stateDir=options.stateDir??options.projectDir;
  const compiled=compileServiceComposition("test",options.projectDir,{...(variant!==undefined?{variant}:{}),...(options.stateDir!==undefined?{stateDir}:{}),...(options.gitRef!==undefined?{gitRef:options.gitRef}:{}),validationMode:Boolean(options.dryRun)}),yaml=stringify(compiled.compose);
  const main=compiled.mainServiceNames.get(nodeId(undefined,"main"))!;
  if(options.debug)currentOutput().log(redactYamlSecrets(yaml));
  if(options.dryRun)return 0;
  await (adapters.checkPorts??checkHostPortCollisions)(extractHostPorts(yaml));
  await (adapters.teardown??teardownCompose)(yaml,options.projectDir,{removeVolumes:true,silent:true});
  persistHostPortAllocations(stateDir,compiled.allocations);
  writeRunState(stateDir,{projectName:compiled.projectName,stage:"test-unit",configStage:"test",workflow:"test",composition:"service",projectDir:stateDir,...(variant!==undefined?{variant}:{}),runtimeServiceNames:compiled.runtimeServiceNames,testerServiceNames:[],allocatedEndpointKeys:[...compiled.allocations.keys()]},variant);
  const compose=adapters.compose??runCompose;
  const removeImages=options.cleanImages?("local" as const):undefined;
  const execute=compiled.runtimeServiceNames.length===1
    ?()=>compose(["up","--build","--abort-on-container-exit","--exit-code-from",main,main],yaml,options.projectDir,{removeVolumes:true,...(removeImages?{removeImages}:{}),pruneDanglingLifecycle:"test"})
    :()=>runUnitWithLocalModules(compiled,yaml,main,options.projectDir,compose,adapters.inspectExit??inspectRunnerExit,followerFor(adapters),options.cleanImages);
  return runWithCleanup(execute,async()=>{await (adapters.teardown??teardownCompose)(yaml,options.projectDir,{removeVolumes:true,...(removeImages?{removeImages}:{}),pruneDanglingLifecycle:"test"});removeHostPortAllocations(stateDir,[...compiled.allocations.keys()]);clearRunState(stateDir,variant);});
}
export async function runTestUnit(options:RunOptions,adapters:UnitRuntimeAdapters={}):Promise<number> {
  const variants = resolveRequestedVariant(getBuildJson(options.projectDir), options.variant, "all-or-one", {
    sourceFile: path.join(options.projectDir, "build.json"),
    command: "builder service up test-unit",
  });
  for (const variant of variants) {
    if (variants.length > 1 && variant !== undefined) {
      currentOutput().log(pc.bold(pc.cyan(`\n[variant: ${variant}] Running unit tests\n`)));
    }
    const status = await runSingleTestUnit(options, variant, adapters);
    if (status !== 0) return status;
  }
  return 0;
}
