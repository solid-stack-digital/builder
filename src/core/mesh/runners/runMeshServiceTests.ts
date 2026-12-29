import path from "node:path";
import pc from "picocolors";
import { resolveProjectDir } from "../../../utils/paths.js";
import { runTest } from "../../runners/runTest.js";
import type { TestRuntimeAdapters } from "../../runners/runTest.js";
import { getMeshJson } from "../getMeshJson.js";
import { resolveMeshSourceLocation } from "../resolveMeshSourceLocation.js";
import type { MeshRunOptions } from "../MeshRunOptions.js";
import { currentOutput } from "../../output/index.js";

export async function runMeshServiceTests(options:MeshRunOptions={},runtime:TestRuntimeAdapters={}):Promise<number>{
 const meshDir=resolveProjectDir(options.projectDir),meshPath=path.join(meshDir,"mesh.json"),mesh=getMeshJson(meshDir);
 const rootServices=Object.entries(mesh.services).filter(([name])=>name!=="tester").sort(([left],[right])=>left.localeCompare(right));
 const seen=new Set<string>();
 for(const [serviceName,service] of rootServices){
  const entry = service as {source:string; gitRef?:string; variant?:string};
  const location=resolveMeshSourceLocation({
   meshDir,
   sourceFile:meshPath,
   alias:serviceName,
   source:entry.source,
   ...(entry.gitRef!==undefined?{gitRef:entry.gitRef}:{}),
   sourceConfigPath:`services.${serviceName}.source`,
   ...(entry.gitRef!==undefined?{gitRefConfigPath:`services.${serviceName}.gitRef`}:{}),
   stage:"test",
  });
  const dedupeKey=`${location.canonicalSourcePath}\0${entry.gitRef??""}\0${entry.variant??""}`;
  if(seen.has(dedupeKey))continue;
  seen.add(dedupeKey);
  currentOutput().log(pc.bold(pc.cyan(`\n-> Running full standalone test lifecycle for [${serviceName}]\n`)));
  const status=await runTest({
   projectDir:location.projectDir,
   ...(location.stateDir!==location.projectDir?{stateDir:location.stateDir}:{}),
   ...(entry.gitRef!==undefined?{gitRef:entry.gitRef}:{}),
   debug:Boolean(options.debug),
   detach:false,
   skipBanner:true,
   silenceWarnings:false,
   ...(entry.variant!==undefined?{variant:entry.variant}:{}),
   ...(options.dryRun!==undefined?{dryRun:options.dryRun}:{}),
   ...(options.cleanImages!==undefined?{cleanImages:options.cleanImages}:{}),
  },runtime);
  if(status!==0)return status;
 }
 return 0;
}
