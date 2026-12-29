import type { ExecutionMode } from "../../types/index.js";
import type { EffectiveGraph, NodeId, ResolvedEndpoint } from "../config/types.js";
export type ComposeEnvironmentValue = string | null;
export type ComposeEnvironmentMap = Record<string,ComposeEnvironmentValue>;
export interface ComposeService { [key:string]:unknown; build?:unknown; image?:string; command?:unknown; entrypoint?:unknown; environment?:ComposeEnvironmentMap|string[]; env_file?:unknown; ports?:unknown[]; networks?:unknown; depends_on?:unknown; healthcheck?:unknown; volumes?:unknown[]; configs?:unknown; secrets?:unknown; links?:unknown[]; volumes_from?:unknown[]; network_mode?:string; privileged?:boolean; container_name?:string }
export interface ComposeDocument { name?:string; services:Record<string,ComposeService>; volumes?:Record<string,unknown>; networks?:Record<string,unknown>; configs?:Record<string,unknown>; secrets?:Record<string,unknown>; [key:string]:unknown }
export interface MaterializedModule { nodeId: NodeId; sourceFile: string; document: ComposeDocument; serviceNameMap: Map<string,string>; representative: string; serviceNames: string[]; endpointOwnerMap: Map<string,string> }
export interface DeferredHealthCheck { serviceName: string; image: string; sourceFile: string; configPath: string }
export interface ExportableBuild {
  readonly contextDir: string;
  readonly dockerfile: string;
  readonly target?: string;
  readonly args: Readonly<Record<string, string>>;
  readonly referenceArgKeys: readonly string[];
  readonly buildKeys: readonly string[];
  readonly valuelessArgKeys: readonly string[];
}
export type MainBuild = ExportableBuild & { readonly target: ExecutionMode };
export interface CompiledComposition {
  compose: ComposeDocument;
  projectName: string;
  graph: EffectiveGraph;
  mainServiceNames: Map<NodeId,string>;
  mainBuilds: ReadonlyMap<NodeId,MainBuild>;
  serviceBuilds: ReadonlyMap<NodeId,ExportableBuild>;
  testerBuild?: ExportableBuild;
  modules: Map<NodeId,MaterializedModule>;
  endpoints: Map<NodeId,Record<string,ResolvedEndpoint>>;
  runtimeServiceNames: string[];
  testerServiceNames: string[];
  testerServiceName?: string;
  allocations: Map<string,number>;
  deferredHealthChecks: DeferredHealthCheck[];
  readonly referencedGitSourceKeys?: readonly string[];
}
export type CompiledServiceComposition = CompiledComposition;
