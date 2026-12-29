export type Environment = "dev" | "test" | "prod" | "e2e";
export const BUILDER_LIFECYCLES = ["dev", "prod", "test"] as const;
export type BuilderLifecycle = (typeof BUILDER_LIFECYCLES)[number];
export type ExecutionMode = "dev" | "test" | "prod";
export type InfraMode = "isolated" | "integrated";
export const SERVICE_STAGES = ["dev", "prod", "test", "test-unit", "test-e2e"] as const;
export type ServiceStage = (typeof SERVICE_STAGES)[number];
export const SERVICE_RUN_STAGES = ["dev", "prod", "test", "e2e"] as const;
export type ServiceRunStage = (typeof SERVICE_RUN_STAGES)[number];
export type Env = Record<string, string>;
export type BuildArgs = Record<string, string>;
export type PublicPort = number | "AUTO";
export type RequisiteKind = "requirement" | "dependency" | "prerequisite";
export type Requisites = Record<string, RequisiteKind>;
export type RequisiteOverlay = Record<string, RequisiteKind | false>;
export interface MainEndpoint { port: number; publicPort?: PublicPort; primary?: boolean; scheme?: string }
export interface ServiceEndpoint extends MainEndpoint { service: string }
export interface MainService { env?: Env; buildArgs?: BuildArgs; endpoints?: Record<string, MainEndpoint>; requisites?: Requisites; "override-compose"?: string }
export interface TesterService { compose: string; service: string; env?: Env; requisites?: Requisites }
export interface OrdinaryService { compose: string; service?: string; env?: Env; endpoints?: Record<string, ServiceEndpoint>; requisites?: Requisites }
export interface MainOverlay { env?: Env; buildArgs?: BuildArgs; endpoints?: Record<string, Partial<MainEndpoint>>; requisites?: RequisiteOverlay; "override-compose"?: string }
export interface TesterOverlay { compose?: string; service?: string; env?: Env; requisites?: RequisiteOverlay }
export interface OrdinaryOverlay { compose?: string; service?: string; env?: Env; endpoints?: Record<string, Partial<ServiceEndpoint>>; requisites?: RequisiteOverlay }
export interface BuildStage { services?: Record<string, MainOverlay | TesterOverlay | OrdinaryOverlay> }
/** Overlay applied after `dev` or `test` only when the run's INFRA_MODE is isolated. */
export interface IsolatedInfraOverlay { services?: Record<string, MainOverlay | OrdinaryOverlay> }
export interface IsolatableBuildStage extends BuildStage { "on-inframode-isolated"?: IsolatedInfraOverlay }
export interface BuildVariant {
  services?: Record<string, MainOverlay | TesterOverlay | OrdinaryOverlay>;
  dev?: IsolatableBuildStage;
  prod?: BuildStage;
  test?: IsolatableBuildStage;
  e2e?: BuildStage;
}
export interface BuildJson {
  $schema?: string; name: string;
  services: Record<string, MainService | TesterService | OrdinaryService> & { main: MainService; tester: TesterService };
  variants?: Record<string, BuildVariant>;
  dev?: IsolatableBuildStage; prod?: BuildStage; test?: IsolatableBuildStage; e2e?: BuildStage;
}
export interface ServiceUpOptions { projectDir?: string; debug?: boolean; detach?: boolean; dryRun?: boolean; skipChecks?: boolean; silenceWarnings?: boolean; full?: boolean; cleanImages?: boolean; variant?: string }
export interface ServiceDownOptions { projectDir?: string; stateDir?: string; gitRef?: string; volumes?: boolean; debug?: boolean; variant?: string }
export interface ServiceRunOptions {
  readonly projectDir?: string;
  readonly variant?: string;
  readonly dryRun?: boolean;
  readonly debug?: boolean;
  readonly cleanImages?: boolean;
}
export const isMainEntry = (name: string): name is "main" => name === "main";
export const isTesterEntry = (name: string): name is "tester" => name === "tester";
