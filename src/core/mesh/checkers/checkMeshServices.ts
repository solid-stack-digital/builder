import path from "node:path";
import { resolveProjectDir } from "../../../utils/paths.js";
import { checkDockerfileContract } from "../../checkers/checkDockerfileContract.js";
import { compileGraphComposition } from "../../composition/compileGraphComposition.js";
import { validateDormantMeshModules } from "../../composition/validateDormantModules.js";
import { resolveMeshStage } from "../../config/resolveMeshStage.js";
import { getBuildJson } from "../../../utils/getBuildJson.js";
import { loadMeshSources } from "../loadMeshSources.js";
import { applyMeshExtends } from "../applyMeshExtends.js";
import { MESH_CONFIG_STAGES, type MeshConfig } from "../types.js";
export function checkMeshServices(mesh:MeshConfig,meshDir:string,policy:typeof checkDockerfileContract=checkDockerfileContract):void {
  const root=resolveProjectDir(meshDir),checked=new Set<string>();
  const meshFile=path.join(root,"mesh.json");
  for(const stage of MESH_CONFIG_STAGES){
    const resolvedMesh=resolveMeshStage(mesh,stage,meshFile);
    const loaded=loadMeshSources(resolvedMesh,stage);
    for(const build of loaded.values()){
      if(!checked.has(build.projectDir)){
        policy(getBuildJson(build.projectDir),build.projectDir);
        checked.add(build.projectDir);
      }
    }
    applyMeshExtends(resolvedMesh,loaded,stage);
    compileGraphComposition({
      stage,
      composition:"mesh",
      projectDir:root,
      name:resolvedMesh.name,
      instances:loaded,
      mesh:resolvedMesh,
      validationMode:true,
    });
    validateDormantMeshModules(resolvedMesh,loaded,stage);
  }
}
