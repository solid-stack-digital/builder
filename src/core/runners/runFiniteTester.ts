import { spawnSync } from "node:child_process";
import { stringify } from "yaml";
import type { CompiledComposition } from "../composition/types.js";
import { inspectRequiredHealth, type InspectImage } from "../composition/inspectRequiredHealth.js";
import { runCompose } from "../runCompose.js";
import { checkHostPortCollisions,extractHostPorts } from "../../utils/checkPortCollision.js";
import { finishFollow, followerFor, type FollowCompose } from "./liveLogs.js";
import { currentOutput } from "../output/index.js";
export interface FiniteTesterAdapters {
  compose?: typeof runCompose;
  inspectRunnerExit?: (yaml:string,projectDir:string,runner:string)=>number|undefined;
  inspectImage?: InspectImage;
  checkPorts?: typeof checkHostPortCollisions;
  /** Live log follower for the selected runner. */
  follow?: FollowCompose;
  readonly cleanImages?: boolean | undefined;
}
export function inspectRunnerExit(yaml:string,projectDir:string,runner:string):number|undefined {
  const ps=spawnSync("docker",["compose","--project-directory",projectDir,"-f","-","ps","-aq",runner],{cwd:projectDir,encoding:"utf8",input:yaml});
  const id=ps.stdout?.trim();
  if(ps.status!==0||!id)return undefined;
  const inspected=spawnSync("docker",["inspect","--format","{{.State.ExitCode}}",id],{cwd:projectDir,encoding:"utf8"});
  const code=Number(inspected.stdout?.trim());
  return inspected.status===0&&Number.isInteger(code)?code:undefined;
}
/** Start the full effective graph and report only the selected runner's exit status. */
export async function runFiniteTester(compiled:CompiledComposition,projectDir:string,adapters:FiniteTesterAdapters={}):Promise<number> {
  const compose=adapters.compose??runCompose;
  const removeImages=adapters.cleanImages?("local" as const):undefined;
  const composeOpts={removeVolumes:true,...(removeImages?{removeImages}:{}),pruneDanglingLifecycle:"test" as const};
  if(!compiled.testerServiceName)throw new Error("Finite tester composition has no selected runner");
  const yaml=stringify(compiled.compose);
  const members=[...new Set([...compiled.runtimeServiceNames,...compiled.testerServiceNames])];
  const built=members.filter(name=>compiled.compose.services[name]?.build!==undefined);
  const images=members.filter(name=>compiled.compose.services[name]?.build===undefined&&compiled.compose.services[name]?.image!==undefined);
  if(built.length){const buildStatus=await compose(["build",...built],yaml,projectDir,composeOpts);if(buildStatus!==0)return buildStatus;}
  if(images.length){const pullStatus=await compose(["pull","--policy","missing",...images],yaml,projectDir,composeOpts);if(pullStatus!==0)return pullStatus;}
  inspectRequiredHealth(compiled.deferredHealthChecks??[],projectDir,adapters.inspectImage,"e2e",[...compiled.graph.nodes.values()].some(node=>node.meshRoot!==undefined)?"mesh":"service");
  await (adapters.checkPorts??checkHostPortCollisions)(extractHostPorts(yaml));
  let startStatus:number;
  try {
    startStatus=await compose(["up","--no-build","--detach",...members],yaml,projectDir,{...composeOpts,timeoutMs:120_000});
  } catch (error) {
    throw new Error(`Tester startup failed while waiting for ${members.join(", ")}: ${error instanceof Error?error.message:String(error)}`,{cause:error});
  }
  if(startStatus!==0){try{await compose(["logs","--no-color"],yaml,projectDir,composeOpts);}catch(error){currentOutput().warn("Could not collect startup logs",error);}return startStatus;}
  const runner=compiled.testerServiceName,follower=followerFor(adapters)(["logs","--follow","--no-color",runner],yaml,projectDir);
  const waited=await compose(["wait",runner],yaml,projectDir,composeOpts);
  const inspected=(adapters.inspectRunnerExit??inspectRunnerExit)(yaml,projectDir,runner);
  const status=inspected??(waited===0?1:waited);
  await finishFollow(follower);
  const others=members.filter(name=>name!==runner);
  if(others.length){try{await compose(["logs","--no-color",...others],yaml,projectDir,composeOpts);}catch(error){currentOutput().warn("Could not collect tester logs",error);}}
  return status;
}
