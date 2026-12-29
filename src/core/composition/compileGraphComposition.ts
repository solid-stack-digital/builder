import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { ConfigError } from "../../errors/ConfigError.js";
import type { BuilderLifecycle, Environment, TesterService } from "../../types/index.js";
import { deriveProjectName } from "../../utils/projectName.js";
import { getDockerComposeTemplate } from "../templates.js";
import { assertDotenvDoesNotDefineKeys, assertNoBuilderOwnedEnvKeys, EXEC_MODE_KEY, INFRA_MODE_KEY, PORT_KEY } from "../config/builderEnvironment.js";
import { executionProfile } from "../config/executionProfile.js";
import { allocateHostPorts } from "../config/hostPorts.js";
import { resolveInsideProject, resolveApplicationDockerfile } from "../config/pathSafety.js";
import { resolvePublicationIntent } from "../config/publication.js";
import { collectBuilderReferences, interpolateBuilderReferences } from "../config/references.js";
import { assertBuildArgs, assertNoEnvArgCollisions, type EnvArgCollisionEntry } from "../dockerfile/assertBuildArgs.js";
import { composeInterpolator, needsInterpolation, type BuildArgsByService, type ComposeInterpolator } from "./interpolateBuildArgs.js";
import { buildDeclaredGraph, selectReachableGraph } from "../config/serviceGraph.js";
import type { EffectiveBuildConfig, EffectiveGraph, EffectiveMain, EffectiveMeshConfig, GraphNode, NodeId, Origin, ResolvedEndpoint } from "../config/types.js";
import { displayNode, nodeId } from "../config/types.js";
import { assertComposeLifecycleAcyclic } from "./assertComposeLifecycleAcyclic.js";
import { addComposeCondition } from "./composeDependsOn.js";
import { extractComposeBuildArgs, normalizeComposeEnvironment } from "./composeEnvironment.js";
import { normalizeNetworks } from "./composeNetworks.js";
import { rebaseAppOverridePaths, rebaseComposePaths } from "./composePaths.js";
import { collectComposeServiceEnvEntries, extractLocalComposeBuild } from "./extractLocalBuild.js";
import { readDotenvValues } from "./dotenv.js";
import { GeneratedComposeNameAllocator } from "./generatedNames.js";
import { loadComposeDocument } from "./loadCompose.js";
import { mergeMainOverride } from "./mergeMainOverride.js";
import { namespaceDependencyCompose } from "./namespaceDependencyCompose.js";
import type { CompiledComposition, ComposeDocument, ComposeService, DeferredHealthCheck, ExportableBuild, MainBuild, MaterializedModule } from "./types.js";
import { validateMaterializedComposeFiles } from "./validateMaterializedComposeFiles.js";
import { validateMaterializedComposeBuildInputs } from "./validateMaterializedComposeBuildInputs.js";
import { validateAndPrepareMainOverride } from "./validateOverrideCompose.js";
import { validateServiceCompose } from "./validateServiceCompose.js";
import { compileTester } from "./compileTester.js";
import { assertMainDockerfileContract } from "../checkers/checkDockerfileContract.js";

export interface GraphCompileInput {
  readonly stage: Environment;
  readonly composition: "service"|"mesh";
  readonly projectDir: string;
  readonly stateDir?: string;
  readonly gitRef?: string;
  readonly name: string;
  readonly instances: Map<string,EffectiveBuildConfig>;
  readonly mesh?: EffectiveMeshConfig;
  readonly full?: boolean;
  readonly variant?: string;
  readonly rootService?: string;
  readonly validationMode?: boolean;
  readonly interpolate?: ComposeInterpolator;
}
export const BUILDER_OWNER_LABEL="dev.solidstack.builder.owned";
export const BUILDER_LIFECYCLE_LABEL="dev.solidstack.builder.lifecycle";
export function stageToLifecycle(stage:Environment):BuilderLifecycle {
  switch(stage){
    case "dev":return "dev";
    case "prod":return "prod";
    case "test":
    case "e2e":return "test";
    default:{const exhaustive:never=stage;return exhaustive;}
  }
}
const unique = (array: string[]): string[] => [...new Set(array)];
const copyOrigin = (origin: Origin, root: string|undefined): Origin => root ? {...origin,meshRoot:root} : origin;
function makeGraph(input: GraphCompileInput, includeTester: boolean): EffectiveGraph {
  const nodes=new Map<NodeId,GraphNode>();const roots:NodeId[]=[];
  if (input.rootService !== undefined) {
    if (input.rootService === "main" || input.rootService === "tester") {
      throw new ConfigError({
        sourceFile: input.instances.get("")?.sourceFile ?? path.join(input.projectDir, "build.json"),
        configPath: `services.${input.rootService}`,
        stage: input.stage,
        composition: input.composition,
        reason: `service run cannot target "${input.rootService}"; specify an ordinary service`,
      });
    }
    const baseBuild = input.instances.get("");
    if (!baseBuild || !(input.rootService in baseBuild.services)) {
      throw new ConfigError({
        sourceFile: baseBuild?.sourceFile ?? path.join(input.projectDir, "build.json"),
        configPath: `services.${input.rootService}`,
        stage: input.stage,
        composition: input.composition,
        reason: `Unknown ordinary service "${input.rootService}"`,
      });
    }
    roots.push(nodeId(undefined, input.rootService));
  }
  for(const [rootKey,build] of input.instances){const root=rootKey||undefined;if(input.rootService===undefined)roots.push(nodeId(root,"main"));
    for(const [name,declaration] of Object.entries(build.services)){
      if(name==="tester")continue;
      const id=nodeId(root,name),origin=copyOrigin(build.origins.get(name)!,root);
      nodes.set(id,{id,kind:name==="main"?"main":"ordinary",projectDir:build.projectDir,sourceService:name,...(root?{meshRoot:root}:{}),declaration:declaration as GraphNode["declaration"],envLayers:[],origin,envOrigins:new Map([...build.envOrigins.get(name)??[]].map(([key,value])=>[key,copyOrigin(value,root)])),buildArgsOrigins:new Map([...build.buildArgsOrigins.get(name)??[]].map(([key,value])=>[key,copyOrigin(value,root)])),requisiteOrigins:new Map([...build.requisiteOrigins.get(name)??[]].map(([key,value])=>[key,copyOrigin(value,root)]))});
    }
  }
  const tester=input.mesh?.tester??input.instances.get("")?.services.tester as TesterService;
  const testerOrigin:Origin=input.mesh?{sourceFile:input.mesh.sourceFile,configPath:"services.tester",projectDir:input.projectDir,scope:"mesh",layer:"base"}:{sourceFile:input.instances.get("")!.sourceFile,configPath:"services.tester",projectDir:input.projectDir,scope:"build",layer:"base"};
  const testerRequisiteOrigins=input.mesh?input.mesh.testerRequisiteOrigins:input.instances.get("")?.requisiteOrigins.get("tester");
  const deletedTesterRequisites=input.mesh?.deletedTesterRequisites;
  const declared=buildDeclaredGraph({nodes,roots,tester,testerOrigin,...(testerRequisiteOrigins?{testerRequisiteOrigins}:{}),...(deletedTesterRequisites?{deletedTesterRequisites}:{}),stage:input.stage,composition:input.composition});
  const infraMode=input.rootService!==undefined?"integrated":executionProfile(input.stage,input.composition,input.full).infraMode;
  return selectReachableGraph(declared,{infraMode,stage:input.stage,includeTester});
}
function mergeDocument(target:ComposeDocument, fragment:ComposeDocument, origin:Origin, stage:string):void {
  for(const section of ["services","volumes","networks","configs","secrets"] as const){const values=fragment[section];if(!values)continue;const output=(target[section]??={}) as Record<string,unknown>;for(const [key,value] of Object.entries(values)){if(key in output)throw new ConfigError({sourceFile:origin.sourceFile,configPath:`${origin.configPath}.${section}.${key}`,stage,composition:origin.scope==="mesh"?"mesh":"service",reason:"Generated Compose identity collision"});output[key]=value;}}
}
function withBuilderNetwork(service:ComposeService):void{if(service.network_mode!==undefined)return;service.networks={...normalizeNetworks(service.networks),builder:null};}
function markOwned(value:Record<string,unknown>,lifecycle:BuilderLifecycle):void {
  const current=value.labels;
  const labels=Array.isArray(current)?Object.fromEntries(current.filter((item):item is string=>typeof item==="string").map(item=>{const index=item.indexOf("=");return index<0?[item,""]:[item.slice(0,index),item.slice(index+1)];})):current&&typeof current==="object"?{...current as Record<string,unknown>}:{};
  labels[BUILDER_OWNER_LABEL]="true";
  labels[BUILDER_LIFECYCLE_LABEL]=lifecycle;
  value.labels=labels;
}
function markBuildOwned(service:ComposeService,lifecycle:BuilderLifecycle):void {
  if(typeof service.build==="string"){
    service.build={context:service.build,labels:{[BUILDER_OWNER_LABEL]:"true",[BUILDER_LIFECYCLE_LABEL]:lifecycle}};
    return;
  }
  if(service.build&&typeof service.build==="object"&&!Array.isArray(service.build)){
    markOwned(service.build as Record<string,unknown>,lifecycle);
  }
}
function selectedOverride(build:EffectiveBuildConfig,name:string):{path:string;origin:Origin}|undefined {
  let result:{path:string;origin:Origin}|undefined;
  for(const layer of build.layers){const patch=layer.services[name];const value=patch?.["override-compose"];if(typeof value==="string"){const base=layer.origin.configPath.endsWith(`.${name}`)?layer.origin.configPath:`${layer.origin.configPath}.${name}`;result={path:value,origin:{...layer.origin,configPath:`${base}.override-compose`}};}}
  return result;
}
function mainSeed(stage:Environment):ComposeService {
  const base=parse(fs.readFileSync(getDockerComposeTemplate("docker-compose.base.yml"),"utf8")) as ComposeDocument;
  const overlay=parse(fs.readFileSync(getDockerComposeTemplate(`docker-compose.${stage}.yml`),"utf8")) as ComposeDocument;
  return {...base.services.main,...overlay.services.main,build:{...base.services.main?.build as object,...overlay.services.main?.build as object}};
}
function portKey(id:NodeId,endpoint:string):string{return `${displayNode(id)}.endpoints.${endpoint}`;}
function addPort(service:ComposeService,endpoint:ResolvedEndpoint):void {service.ports=[...(service.ports??[]),{target:endpoint.networkPort,published:endpoint.publicPort,host_ip:"127.0.0.1",protocol:"tcp"}];}
function resolveJsonEnv(node:GraphNode, graph:EffectiveGraph, endpoints:Map<NodeId,Record<string,ResolvedEndpoint>>, stage:Environment, composition:"service"|"mesh", shadowed:Set<string>):Record<string,string> {
  const output:Record<string,string>={};for(const [key,value] of Object.entries(node.declaration.env)){
    if(shadowed.has(key))continue;
    const origin=node.envOrigins.get(key)??node.origin;
    output[key]=interpolateBuilderReferences(value,{graph,endpoints,consumer:node.id,origin,stage,composition}).replace(/\$/g,"$$$$");
  }return output;
}
function validateJsonEnv(node:GraphNode,graph:EffectiveGraph,endpoints:Map<NodeId,Record<string,ResolvedEndpoint>>,stage:Environment,composition:"service"|"mesh",shadowed:Set<string>):void{resolveJsonEnv(node,graph,endpoints,stage,composition,shadowed);}
function resolveJsonBuildArgs(node:GraphNode,graph:EffectiveGraph,endpoints:Map<NodeId,Record<string,ResolvedEndpoint>>,stage:Environment,composition:"service"|"mesh",shadowed:Set<string>):Record<string,string>{
  const output:Record<string,string>={};const main=node.declaration as EffectiveMain;
  for(const [key,value] of Object.entries(main.buildArgs)){if(shadowed.has(key))continue;const origin=node.buildArgsOrigins.get(key)??node.origin;output[key]=interpolateBuilderReferences(value,{graph,endpoints,consumer:node.id,origin,stage,composition}).replace(/\$/g,"$$$$");}
  return output;
}
function assertNoReservedBuildArgs(args:Record<string,string>,origin:(key:string)=>Origin,stage:Environment,composition:"service"|"mesh"):void{
  for(const key of Object.keys(args)){
    if(key===EXEC_MODE_KEY||key===INFRA_MODE_KEY){const where=origin(key);throw new ConfigError({sourceFile:where.sourceFile,configPath:where.configPath,stage,composition,reason:"Builder-owned build argument cannot be set by configuration",value:key});}
    if(key.startsWith("BUILDER_")){const where=origin(key);throw new ConfigError({sourceFile:where.sourceFile,configPath:where.configPath,stage,composition,reason:"BUILDER_ build arguments are reserved for Builder",value:key});}
  }
}
function validateReserved(node:GraphNode,keys:string[],stage:Environment,composition:"service"|"mesh"):void{
  for(const key of keys)if(key in node.declaration.env){const origin=node.envOrigins.get(key)??node.origin;assertNoBuilderOwnedEnvKeys({[key]:node.declaration.env[key]},[key],{sourceFile:origin.sourceFile,configPath:origin.configPath.replace(/\.env\.[^.]+$/,'.env'),stage,composition});}
}
export function compileGraphComposition(input:GraphCompileInput):CompiledComposition {
  const baseProfile=executionProfile(input.stage,input.composition,input.full);
  const attachTester=input.rootService===undefined?baseProfile.attachTester:false;
  const profile=input.rootService!==undefined?{...baseProfile,infraMode:"integrated" as const,attachTester:false}:baseProfile;
  const graph=makeGraph(input,attachTester),allocator=new GeneratedComposeNameAllocator(["builder"]);
  const projectName=deriveProjectName(input.name,input.stage,input.projectDir,{...(input.variant?{variant:input.variant}:{}),...(input.gitRef?{gitRef:input.gitRef}:{}),...(input.rootService?{runService:input.rootService}:{})});
  const compose:ComposeDocument={name:projectName,services:{},networks:{builder:{driver:"bridge"}}};
  const mainServiceNames=new Map<NodeId,string>(),modules=new Map<NodeId,MaterializedModule>(),runtimeServiceNames:string[]=[],deferredHealthChecks:DeferredHealthCheck[]=[];
  const mainOverrideEnv=new Map<NodeId,Record<string,string|null>>();
  const mainOverrideBuildArgs=new Map<NodeId,Record<string,string>>();
  const mainOverrideValuelessArgs=new Map<NodeId,readonly string[]>();
  const mainLocations=new Map<NodeId,{contextDir:string;dockerfile:string}>();
  const serviceBuilds=new Map<NodeId,ExportableBuild>();
  const serviceEnvEntries=new Map<string,EnvArgCollisionEntry[]>();
  const serviceBuildInfo=new Map<string,{nodeId:NodeId;isRepresentative:boolean;serviceName:string;rawBuild:ExportableBuild;rawFile:string}>();
  for(const [id,node] of [...graph.nodes].sort(([a],[b])=>a.localeCompare(b))){
    if(node.kind==="main"){
      const dockerfilePath=resolveApplicationDockerfile(node.projectDir,"Dockerfile",input.stage);
      assertMainDockerfileContract(node.projectDir,profile.mainTarget);
      const serviceName=allocator.allocate(JSON.stringify([id,"main"]),node.meshRoot??"main");mainServiceNames.set(id,serviceName);
      const service=mainSeed(input.stage);
      const build=service.build as Record<string,unknown>;build.context=path.relative(input.projectDir,node.projectDir).replace(/\\/g,"/")||".";build.dockerfile="Dockerfile";build.target=profile.mainTarget;service.build=build;
      mainLocations.set(id,{contextDir:path.resolve(input.projectDir,String(build.context)),dockerfile:dockerfilePath});
      service.env_file=[{path:path.relative(input.projectDir,path.join(node.projectDir,`.env.${profile.envStage}`)).replace(/\\/g,"/"),required:false}];
      const selected=selectedOverride(input.instances.get(node.meshRoot??"")!,"main");
      if(selected){const file=resolveInsideProject(selected.origin.projectDir,selected.path,{sourceFile:selected.origin.sourceFile,configPath:selected.origin.configPath,stage:input.stage});const raw=loadComposeDocument(file,{sourceFile:selected.origin.sourceFile,configPath:selected.origin.configPath,stage:input.stage,composition:input.composition});const rebased=rebaseAppOverridePaths(raw,selected.origin.projectDir,input.projectDir);const prepared=validateAndPrepareMainOverride(rebased,{file,stage:input.stage,expectedBuildContext:String(build.context),buildContextBaseDir:input.projectDir,allocator,resourceNamespace:node.meshRoot??"main"});validateMaterializedComposeFiles(raw,file,input.stage,{baseDir:selected.origin.projectDir,composition:input.composition});for(const section of ["volumes","networks","configs","secrets"] as const)if(prepared.resources[section])mergeDocument(compose,{services:{},[section]:prepared.resources[section]} as ComposeDocument,selected.origin,input.stage);
        mainOverrideEnv.set(id,normalizeComposeEnvironment(prepared.main.environment,`${selected.origin.configPath}.services.main.environment`));
        if(prepared.main.build&&typeof prepared.main.build==="object"&&Object.hasOwn(prepared.main.build,"args")){
          const extracted=extractComposeBuildArgs((prepared.main.build as Record<string,unknown>).args,"services.main.build.args",file);
          mainOverrideBuildArgs.set(id,extracted.args);
          if(prepared.valuelessArgKeys.length>0)mainOverrideValuelessArgs.set(id,prepared.valuelessArgKeys);
        }
        const overlay={...prepared.main};delete overlay.environment;delete overlay.build;
        Object.assign(service,mergeMainOverride(service,overlay));
      }
      withBuilderNetwork(service);compose.services[serviceName]=service;runtimeServiceNames.push(serviceName);
    }else{
      const def=node.declaration;if(def.kind!=="ordinary")continue;
      const file=resolveInsideProject(node.projectDir,def.compose,{sourceFile:node.origin.sourceFile,configPath:`${node.origin.configPath}.compose`,stage:input.stage});
      const raw=loadComposeDocument(file,{sourceFile:node.origin.sourceFile,configPath:`${node.origin.configPath}.compose`,stage:input.stage,composition:input.composition});
      for(const [local,service] of Object.entries(raw.services??{})){
        const envFiles=Array.isArray(service.env_file)?service.env_file:service.env_file?[service.env_file]:[];
        for(const item of envFiles){const candidate=typeof item==="string"?item:item&&typeof item==="object"?(item as {path?:unknown}).path:undefined;if(typeof candidate==="string")assertDotenvDoesNotDefineKeys(path.resolve(path.dirname(file),candidate),[EXEC_MODE_KEY,INFRA_MODE_KEY],{configPath:`services.${local}.env_file`,stage:input.stage,composition:input.composition});}
      }
      let deferredHealthRepresentative:string|undefined;
      const isRunRoot=input.rootService!==undefined&&node.meshRoot===undefined&&node.sourceService===input.rootService;
      const isPrerequisite=!isRunRoot&&graph.lifecycle.get(id)==="prerequisite";
      const healthRequired=
        (graph.mainReachable.has(id)&&input.stage==="e2e"&&graph.lifecycle.get(id)!=="prerequisite"&&input.rootService===undefined)||
        graph.edges.some(edge=>edge.target===id&&edge.kind==="dependency")||
        graph.testerEdges.some(edge=>edge.target===id&&edge.kind==="dependency");
      const representative=validateServiceCompose(displayNode(id),def,raw,{composePath:file,stage:input.stage,composition:input.composition,declarationOrigin:node.origin,healthRequired,prerequisite:isPrerequisite||isRunRoot,deferHealth:name=>{deferredHealthRepresentative=name;}});
      validateMaterializedComposeFiles(raw,file,input.stage,{composition:input.composition});validateMaterializedComposeBuildInputs(raw,file,input.stage,input.composition);
      const rebased=rebaseComposePaths(raw,file,input.projectDir),prefix=node.meshRoot?`svc--${node.meshRoot}--${node.sourceService}`:`svc--${node.sourceService}`;
      const named=namespaceDependencyCompose({dependencyKey:displayNode(id),namespacePrefix:prefix,document:rebased,allocator,identityPrefix:id});
      if(deferredHealthRepresentative){const serviceName=named.serviceNameMap.get(deferredHealthRepresentative)!,service=named.document.services[serviceName]!;const image=typeof service.image==="string"?service.image:`${projectName}-${serviceName}`;if(service.build===undefined&&service.image===undefined)throw new ConfigError({sourceFile:file,configPath:`services.${deferredHealthRepresentative}.healthcheck`,stage:input.stage,composition:input.composition,reason:"Required healthcheck has no Compose declaration or inspectable image"});deferredHealthChecks.push({serviceName,image,sourceFile:file,configPath:`services.${deferredHealthRepresentative}.healthcheck`});}
      for(const service of Object.values(named.document.services))withBuilderNetwork(service);
      const endpointOwnerMap=new Map<string,string>();for(const [endpoint,value] of Object.entries(def.endpoints))endpointOwnerMap.set(endpoint,named.serviceNameMap.get(value.service)!);
      const repName=named.serviceNameMap.get(representative)!;
      const module:MaterializedModule={nodeId:id,sourceFile:file,document:named.document,serviceNameMap:named.serviceNameMap,representative:repName,serviceNames:Object.keys(named.document.services),endpointOwnerMap};
      modules.set(id,module);mergeDocument(compose,named.document,node.origin,input.stage);runtimeServiceNames.push(...module.serviceNames);
      const declEnvEntries:EnvArgCollisionEntry[]=[];
      for(const key of Object.keys(def.env)){
        const leaf=node.envOrigins.get(key)??{...node.origin,configPath:`${node.origin.configPath}.env.${key}`};
        declEnvEntries.push({key,sourceFile:leaf.sourceFile,configPath:leaf.configPath});
      }
      for(const [localName,rawSvc] of Object.entries(raw.services??{})){
        const localBuild=extractLocalComposeBuild(rawSvc,path.dirname(file),`services.${localName}`,file);
        if(!localBuild)continue;
        const mappedServiceName=named.serviceNameMap.get(localName);
        if(!mappedServiceName)continue;
        const key=`${id}\0${localName}`;
        serviceBuildInfo.set(key,{nodeId:id,isRepresentative:localName===representative,serviceName:mappedServiceName,rawBuild:localBuild,rawFile:file});
        serviceEnvEntries.set(key,[...collectComposeServiceEnvEntries(rawSvc,file,localName),...declEnvEntries]);
      }
    }
  }
  const endpoints=new Map<NodeId,Record<string,ResolvedEndpoint>>();
  for(const [id,node] of graph.nodes){const records:Record<string,ResolvedEndpoint>={};for(const [name,definition] of Object.entries(node.declaration.endpoints)){const owner=node.kind==="main"?mainServiceNames.get(id)!:modules.get(id)!.endpointOwnerMap.get(name)!;records[name]={logicalPath:portKey(id,name),networkHost:owner,networkPort:definition.port,...(definition.scheme?{scheme:definition.scheme}:{}),effectivelyPublished:false};}endpoints.set(id,records);}
  const publish=input.mesh?new Map(Object.entries(input.mesh.services).map(([root,entry])=>[root,entry.publish])):undefined;
  const publishOrigins=input.mesh?new Map(Object.entries(input.mesh.services).flatMap(([root,entry])=>entry.publishOrigin?[[root,entry.publishOrigin] as const]:[])):undefined;
  const intents=resolvePublicationIntent(graph,input.stage,input.composition,publish,input.mesh?.sourceFile,publishOrigins);
  for(const item of intents){const record=endpoints.get(item.nodeId)![item.endpoint]!;record.effectivelyPublished=true;record.publicHost="127.0.0.1";record.publicPort=1;}
  // Validate only winning Builder JSON references before any AUTO allocation.
  for(const [id,node] of graph.nodes){const override=mainOverrideEnv.get(id)??{};const shadowed=new Set(node.kind==="main"?Object.keys(override).filter(key=>node.envOrigins.get(key)?.scope!=="mesh"):[]);validateJsonEnv(node,graph,endpoints,input.stage,input.composition,shadowed);
    if(node.kind==="main"){const args=(node.declaration as EffectiveMain).buildArgs,overrideArgs=mainOverrideBuildArgs.get(id)??{};assertNoReservedBuildArgs(args,key=>node.buildArgsOrigins.get(key)??node.origin,input.stage,input.composition);const overrideFile=selectedOverride(input.instances.get(node.meshRoot??"")!,"main");assertNoReservedBuildArgs(overrideArgs,key=>({sourceFile:overrideFile?.origin.sourceFile??node.origin.sourceFile,configPath:`services.main.build.args.${key}`,projectDir:node.projectDir,scope:node.origin.scope,layer:node.origin.layer}),input.stage,input.composition);resolveJsonBuildArgs(node,graph,endpoints,input.stage,input.composition,new Set(Object.keys(overrideArgs).filter(key=>node.buildArgsOrigins.get(key)?.scope!=="mesh")));}
  }
  const tester=input.mesh?.tester??input.instances.get("")?.services.tester as TesterService;
  const testerOrigin:Origin=input.mesh?{sourceFile:input.mesh.sourceFile,configPath:"services.tester",projectDir:input.projectDir,scope:"mesh",layer:"base"}:{sourceFile:input.instances.get("")!.sourceFile,configPath:"services.tester",projectDir:input.projectDir,scope:"build",layer:"base"};
  const testerLayers=input.mesh?input.mesh.testerLayers.map(layer=>({entry:layer.services.tester,origin:layer.origin})):input.instances.get("")!.layers.map(layer=>({entry:layer.services.tester,origin:{...layer.origin,configPath:`${layer.origin.configPath}.tester`}}));
  let serviceOrigin:Origin={...testerOrigin,configPath:`${testerOrigin.configPath}.service`};
  const testerEnvOrigins=new Map<string,Origin>();
  for(const layer of testerLayers){const entry=layer.entry as Record<string,unknown>|undefined;if(!entry)continue;if(entry.service!==undefined)serviceOrigin={...layer.origin,configPath:`${layer.origin.configPath}.service`};for(const key of Object.keys((entry.env as Record<string,unknown>)??{}))testerEnvOrigins.set(key,{...layer.origin,configPath:`${layer.origin.configPath}.env.${key}`});}
  const testerMetadata=profile.attachTester?compileTester({tester,origin:testerOrigin,serviceOrigin,envOrigins:testerEnvOrigins,graph,endpoints,stage:input.stage,composition:input.composition,projectDir:input.projectDir,allocator,validationOnly:true,skipEnvCollisionCheck:true}):undefined;
  const allocations=allocateHostPorts(input.stateDir??input.projectDir,input.stage,intents.map(item=>({logicalPath:item.logicalPath,requested:item.requestedPort})),Boolean(input.validationMode),{sourceFile:input.mesh?.sourceFile??input.instances.get("")!.sourceFile,composition:input.composition});
  for(const item of intents){const record=endpoints.get(item.nodeId)![item.endpoint]!;record.publicPort=allocations.get(item.logicalPath)!;const owner=graph.nodes.get(item.nodeId)!.kind==="main"?mainServiceNames.get(item.nodeId)!:modules.get(item.nodeId)!.endpointOwnerMap.get(item.endpoint)!;addPort(compose.services[owner]!,record);}
  const pendingInterpolation:Record<string,Record<string,string>>={};
  const pendingMainInfo=new Map<NodeId,{serviceName:string;contextDir:string;dockerfile:string;unescapedArgs:Record<string,string>;referenceArgKeys:string[]}>();
  const serviceNameToNodeId=new Map<string,NodeId>();
  for(const [id,node] of graph.nodes){const primary=Object.values(node.declaration.endpoints).find(endpoint=>endpoint.primary);const reserved=node.kind==="main"?[EXEC_MODE_KEY,INFRA_MODE_KEY,...(primary?[PORT_KEY]:[])]:[EXEC_MODE_KEY,INFRA_MODE_KEY];validateReserved(node,reserved,input.stage,input.composition);
    if(node.kind==="main"){
      const serviceName=mainServiceNames.get(id)!;
      const service=compose.services[serviceName]!,override=mainOverrideEnv.get(id)??{};
      assertNoBuilderOwnedEnvKeys(override,reserved,{sourceFile:node.origin.sourceFile,configPath:"services.main.override-compose.environment",stage:input.stage,composition:input.composition});
      assertDotenvDoesNotDefineKeys(path.join(node.projectDir,`.env.${profile.envStage}`),reserved,{configPath:`.env.${profile.envStage}`,stage:input.stage,composition:input.composition});
      const buildEnv=resolveJsonEnv(node,graph,endpoints,input.stage,input.composition,new Set(Object.keys(override).filter(key=>node.envOrigins.get(key)?.scope!=="mesh")));
      const sourceEnv=Object.fromEntries(Object.entries(buildEnv).filter(([key])=>node.envOrigins.get(key)?.scope!=="mesh"));
      const meshEnv=Object.fromEntries(Object.entries(buildEnv).filter(([key])=>node.envOrigins.get(key)?.scope==="mesh"));
      service.environment={...sourceEnv,...override,...meshEnv,...(primary?{PORT:String(primary.port)}:{})};
      const overrideArgs=mainOverrideBuildArgs.get(id)??{},shadowedArgs=new Set(Object.keys(overrideArgs).filter(key=>node.buildArgsOrigins.get(key)?.scope!=="mesh"));
      const resolvedArgs=resolveJsonBuildArgs(node,graph,endpoints,input.stage,input.composition,shadowedArgs);
      const sourceArgs=Object.fromEntries(Object.entries(resolvedArgs).filter(([key])=>node.buildArgsOrigins.get(key)?.scope!=="mesh"));
      const meshArgs=Object.fromEntries(Object.entries(resolvedArgs).filter(([key])=>node.buildArgsOrigins.get(key)?.scope==="mesh"));
      const effectiveArgs:Record<string,string>={...sourceArgs,...overrideArgs,...meshArgs,[EXEC_MODE_KEY]:profile.execMode,[INFRA_MODE_KEY]:profile.infraMode};
      (service.build as Record<string,unknown>).args=effectiveArgs;
      const unescapedArgs:Record<string,string>={};
      for(const [k,v] of Object.entries(sourceArgs))unescapedArgs[k]=v.replace(/\$\$/g,"$");
      for(const [k,v] of Object.entries(overrideArgs)){if(k in meshArgs)continue;if(needsInterpolation(v)){(pendingInterpolation[serviceName]??={})[k]=v;}else{unescapedArgs[k]=v.replace(/\$\$/g,"$");}}
      for(const [k,v] of Object.entries(meshArgs))unescapedArgs[k]=v.replace(/\$\$/g,"$");
      unescapedArgs[EXEC_MODE_KEY]=profile.execMode;
      unescapedArgs[INFRA_MODE_KEY]=profile.infraMode;
      const referenceArgKeys:string[]=[];
      const mainDecl=node.declaration as EffectiveMain;
      for(const [k,rawVal] of Object.entries(mainDecl.buildArgs)){if(shadowedArgs.has(k))continue;const origin=node.buildArgsOrigins.get(k)??node.origin;if(collectBuilderReferences(rawVal,{graph,endpoints,consumer:node.id,origin,stage:input.stage,composition:input.composition}).length>0)referenceArgKeys.push(k);}
      const loc=mainLocations.get(id)!;
      pendingMainInfo.set(id,{serviceName,contextDir:loc.contextDir,dockerfile:loc.dockerfile,unescapedArgs,referenceArgKeys});
      serviceNameToNodeId.set(serviceName,id);
    }else{
      const module=modules.get(id)!;for(const name of module.serviceNames){const service=compose.services[name]!;const defaults=normalizeComposeEnvironment(service.environment,`services.${name}.environment`);assertNoBuilderOwnedEnvKeys(defaults,[EXEC_MODE_KEY,INFRA_MODE_KEY],{sourceFile:module.sourceFile,configPath:`services.${name}.environment`,stage:input.stage,composition:input.composition});service.environment={...defaults,...resolveJsonEnv(node,graph,endpoints,input.stage,input.composition,new Set())};}
    }
  }
  if(Object.keys(pendingInterpolation).length>0){
    const interpolated=(input.interpolate??composeInterpolator)(input.projectDir,pendingInterpolation as BuildArgsByService);
    for(const [serviceName,resolvedMap] of Object.entries(interpolated)){
      const buildArgs=(compose.services[serviceName]!.build as Record<string,unknown>).args as Record<string,string>;
      const nid=serviceNameToNodeId.get(serviceName)!;
      const info=pendingMainInfo.get(nid)!;
      for(const [k,v] of Object.entries(resolvedMap)){
        buildArgs[k]=v.replace(/\$/g,"$$$$");
        info.unescapedArgs[k]=v;
      }
    }
  }
  const mainBuilds=new Map<NodeId,MainBuild>();
  for(const [id,info] of [...pendingMainInfo].sort(([a],[b])=>a.localeCompare(b))){
    assertBuildArgs({dockerfile:info.dockerfile,target:profile.mainTarget,args:info.unescapedArgs,stage:input.stage,composition:input.composition});
    const node=graph.nodes.get(id)!;
    const override=mainOverrideEnv.get(id)??{};
    const overrideFile=selectedOverride(input.instances.get(node.meshRoot??"")!,"main");
    const envEntries:EnvArgCollisionEntry[]=[];
    for(const key of Object.keys(node.declaration.env)){
      if(key in override && node.envOrigins.get(key)?.scope!=="mesh")continue;
      const leaf=node.envOrigins.get(key)??{...node.origin,configPath:`${node.origin.configPath}.env.${key}`};
      envEntries.push({key,sourceFile:leaf.sourceFile,configPath:leaf.configPath});
    }
    for(const key of Object.keys(override)){
      if(node.envOrigins.get(key)?.scope==="mesh")continue;
      envEntries.push({key,sourceFile:overrideFile?.origin.sourceFile??node.origin.sourceFile,configPath:`services.main.override-compose.environment.${key}`});
    }
    const dotenvFile=path.join(node.projectDir,`.env.${profile.envStage}`);
    for(const key of Object.keys(readDotenvValues(dotenvFile))){
      envEntries.push({key,sourceFile:dotenvFile,configPath:`.env.${profile.envStage}.${key}`});
    }
    assertNoEnvArgCollisions({dockerfile:info.dockerfile,target:profile.mainTarget,args:info.unescapedArgs,envEntries,stage:input.stage,composition:input.composition});
    const buildObj=compose.services[info.serviceName]!.build as Record<string,unknown>;
    const meshArgsKeys=new Set(Object.keys((node.declaration as EffectiveMain).buildArgs).filter(key=>node.buildArgsOrigins.get(key)?.scope==="mesh"));
    const valuelessArgKeys=(mainOverrideValuelessArgs.get(id)??[]).filter(key=>!meshArgsKeys.has(key));
    mainBuilds.set(id,{contextDir:info.contextDir,dockerfile:info.dockerfile,target:profile.mainTarget,args:info.unescapedArgs,referenceArgKeys:info.referenceArgKeys,buildKeys:Object.keys(buildObj),valuelessArgKeys});
  }
  const pendingServiceInterpolation:Record<string,Record<string,string>>={};
  const pendingServiceUnescaped=new Map<string,Record<string,string>>();
  const pendingServiceCollisionArgs=new Map<string,Record<string,string>>();
  for(const [key,info] of [...serviceBuildInfo].sort(([a],[b])=>a.localeCompare(b))){
    const unescaped:Record<string,string>={};
    for(const [k,v] of Object.entries(info.rawBuild.args)){
      if(needsInterpolation(v)){(pendingServiceInterpolation[info.serviceName]??={})[k]=v;}
      else{unescaped[k]=v.replace(/\$\$/g,"$");}
    }
    pendingServiceUnescaped.set(key,unescaped);
    pendingServiceCollisionArgs.set(key,{...unescaped});
  }
  if(Object.keys(pendingServiceInterpolation).length>0&&(input.interpolate||!input.validationMode)){
    const interpolated=(input.interpolate??composeInterpolator)(input.projectDir,pendingServiceInterpolation as BuildArgsByService);
    for(const [key,info] of serviceBuildInfo){
      const resolved=interpolated[info.serviceName];
      if(!resolved)continue;
      const unescaped=pendingServiceUnescaped.get(key)!;
      const collision=pendingServiceCollisionArgs.get(key)!;
      for(const [k,v] of Object.entries(resolved)){unescaped[k]=v;collision[k]=v;}
    }
  }else if(Object.keys(pendingServiceInterpolation).length>0){
    for(const [key,info] of serviceBuildInfo){
      const pending=pendingServiceInterpolation[info.serviceName];
      if(!pending)continue;
      const unescaped=pendingServiceUnescaped.get(key)!;
      for(const [k,v] of Object.entries(pending))unescaped[k]=v;
    }
  }
  for(const [key,info] of [...serviceBuildInfo].sort(([a],[b])=>a.localeCompare(b))){
    const args=pendingServiceUnescaped.get(key)!;
    const collisionArgs=pendingServiceCollisionArgs.get(key)!;
    const exportBuild:ExportableBuild={...info.rawBuild,args};
    if(info.isRepresentative)serviceBuilds.set(info.nodeId,exportBuild);
    if(fs.existsSync(exportBuild.dockerfile)){
      assertNoEnvArgCollisions({dockerfile:exportBuild.dockerfile,target:exportBuild.target,args:collisionArgs,envEntries:serviceEnvEntries.get(key)??[],stage:input.stage,composition:input.composition});
    }
  }
  for(const edge of graph.edges){if(edge.kind==="requirement")continue;const consumer=graph.nodes.get(edge.consumer)!,target=graph.nodes.get(edge.target)!;const targetName=target.kind==="main"?mainServiceNames.get(edge.target)!:modules.get(edge.target)!.representative;const memberNames=consumer.kind==="main"?[mainServiceNames.get(edge.consumer)!]:modules.get(edge.consumer)!.serviceNames;for(const name of memberNames)addComposeCondition(compose.services[name]!,targetName,edge.kind==="dependency"?"service_healthy":"service_completed_successfully");}
  let testerServiceName:string|undefined,testerServiceNames:string[]=[],testerBuild:ExportableBuild|undefined;
  if(profile.attachTester){
    const built=compileTester({tester,origin:testerOrigin,serviceOrigin,envOrigins:testerEnvOrigins,graph,endpoints,stage:input.stage,composition:input.composition,projectDir:input.projectDir,allocator,validationOnly:Boolean(input.validationMode),...(input.interpolate?{interpolate:input.interpolate}:{})});
    mergeDocument(compose,built.document,testerOrigin,input.stage);
    testerServiceName=built.runner;testerServiceNames=built.serviceNames;testerBuild=built.testerBuild;
    const runner=compose.services[built.runner]!;
    for(const [id,node] of graph.nodes){
      if(!graph.mainReachable.has(id))continue;
      const target=node.kind==="main"?mainServiceNames.get(id)!:modules.get(id)!.representative;
      addComposeCondition(runner,target,graph.lifecycle.get(id)==="prerequisite"?"service_completed_successfully":"service_healthy");
    }
    for(const edge of graph.testerEdges){
      if(edge.kind==="requirement")continue;
      const targetNode=graph.nodes.get(edge.target)!;
      const target=targetNode.kind==="main"?mainServiceNames.get(edge.target)!:modules.get(edge.target)!.representative;
      addComposeCondition(runner,target,edge.kind==="dependency"?"service_healthy":"service_completed_successfully");
    }
  }
  assertComposeLifecycleAcyclic(compose.services,{sourceFile:input.mesh?.sourceFile??input.instances.get("")!.sourceFile,stage:input.stage,composition:input.composition});allocator.assertUnique();
  const lifecycle=stageToLifecycle(input.stage);
  for(const service of Object.values(compose.services)){markOwned(service,lifecycle);markBuildOwned(service,lifecycle);}
  for(const section of ["networks","volumes"] as const)for(const resource of Object.values(compose[section]??{}))if(resource&&typeof resource==="object"&&!Array.isArray(resource)&&!(resource as {external?:unknown}).external)markOwned(resource as Record<string,unknown>,lifecycle);
  const referencedGitSourceKeys=[...new Set([...input.instances.values()].map(build=>build.gitSourceCacheKey).filter((key):key is string=>key!==undefined))].sort();
  return {compose,projectName,graph,mainServiceNames,mainBuilds,serviceBuilds,...(testerBuild?{testerBuild}:{}),modules,endpoints,runtimeServiceNames:unique(runtimeServiceNames),testerServiceNames,...(testerServiceName?{testerServiceName}:{}),allocations,deferredHealthChecks,...(referencedGitSourceKeys.length>0?{referencedGitSourceKeys}:{})};
}
