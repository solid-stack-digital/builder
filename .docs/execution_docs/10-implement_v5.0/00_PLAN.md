# Builder 5.0.0: Recipe Export Parity, Service Variants, Runnable Dormant Modules & Env/ARG Collision Checks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans` and implement every task yourself, in order, in one session. **Do not use subagents**, for implementation, verification, or review. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Deliver `@solid-stack/builder` **5.0.0** with generalized `export dockerfile` (ordinary modules, `tester`, `--json`), stage-aware service `variants` + `mesh.json` `variant` selection, dormant ordinary module support (`tester.requisites`, `builder service run`, `builder check` dormant validation), closure-scoped runtime `env` vs Dockerfile `ARG` collision checks, and a complete v4.1 → v5.0 migration guide.

**Architecture:** Extend the existing single compilation pipeline rather than building parallel compilers. `resolveBuildStage` gains optional `variant` selection (`base → variant.base → stage → variant.stage` + isolated overlays) backed by a new pure guard module `src/core/config/variants.ts`. `serviceGraph` and `compileGraphComposition` gain optional `rootService` (powering `builder service run`), E2E-only `tester.requisites` with `main`-closure isolation, pre-label `ExportableBuild` capture, and closure-scoped `env`/Dockerfile `ARG` collision checks in `assertBuildArgs.ts`. Dormant module checks live in a pure validator `src/core/composition/validateDormantModules.ts` invoked only by `builder check` / `builder mesh check`, keeping V3 runtime reachability unchanged.

**Tech Stack:** TypeScript ESM (Node ≥ 20), Zod, commander, yaml, vitest. No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v5.0.0.md` (normative) and `feature-requests/0004-complete-recipe-parity-and-variants.md`. Where they differ, the spec and the Decisions below win.

## Execution rules

- Work on a new branch `feat/v5.0-recipe-parity-and-variants` created from `main`.
- **Do not use subagents** for implementation, verification, or review.
- **Never run `pnpm test`** (or `make test`, `pnpm test:v3`, `pnpm check:full`) as a gate between tasks. Run only the targeted verification commands listed in each task.
- **Do not repeat initial checks** between tasks. Each task starts from the previous task's verified output; verify only what changed in the current task.
- Do not modify legacy V2 test files outside `tests/v3/` and `tests/conformance/v3-*.test.ts`.
- Repo is not graphified (no graphify index present).

## Decisions

Do not reopen these.

1. **Version & Scope:** Ship all four features together as **5.0.0** (major SemVer bump because dormant checks in `builder check`, `env`/`ARG` collision rejection, and valueless Compose `build.args` rejection on export tighten validation). Keep `buildArgs` in `build.json` / `mesh.json` on `services.main` only.
2. **Stage-aware `variants` (Decision 2C):** `build.json` accepts optional `variants` (`Record<identifier, BuildVariant>`, non-empty). Each `BuildVariant` allows `{ services?, dev?, prod?, test?, e2e? }` (reusing `isolatableBuildStageSchema` / `buildStageSchema`). Merge order:
   - Standalone: `base → variant.base → stage (dev | prod | test | prod→e2e) → variant.stage → stage.on-inframode-isolated (isolated only) → variant.stage.on-inframode-isolated (isolated only) → override-compose → Builder`.
   - Mesh: `source base → source variant.base → source stage → source variant.stage → source override-compose → mesh base extends → mesh stage extends → Builder`.
3. **Variant selection & isolation:**
   - No `variants` declared → passing `--variant` fails with exit code 2.
   - `variants` declared & `--variant` omitted → `builder check` validates all variants (sorted); `service up test|test-unit|test-e2e` runs all variants sequentially (sorted) with full teardown between runs; `service up dev|prod`, `service down`, `service run`, `service export env`, `service export dockerfile` fail fast with exit code 2 listing valid variants.
   - `mesh.json` source `variant` is immutable across mesh stages, required when the source declares `variants`, and forbidden when the source does not.
   - Compose project name appends `-<variant>` when active; run state uses `.builder/run.<variant>.state` when active so variants can run side by side; `service export env --variant <v>` defaults output to `.env.<stage>.<v>.resolved`.
4. **Generalized `export dockerfile` & `--json`:**
   - Commands: `service export dockerfile <stage> [--service <name>] [--variant <name>] --out <path> [--json] [--full] [-C <dir>]`; `mesh export dockerfile <source|tester> <stage> [--service <name>] --out <path> [--json] [-C <dir>]`.
   - Reject `--service` when mesh `<source>` is `tester` (exit 2). Reject `--silent`/`--logfile` (exit 2). Zero CLI build-arg/cmd/env overrides.
   - Works for reachable and dormant ordinary modules and `tester`. Targetless Dockerfiles target the final stage with no `FROM` appended. Non-`main` builds do not require `ARG EXEC_MODE`/`INFRA_MODE`.
   - Interpolate `${VAR}` in ordinary/`tester` Compose `build.args` via `composeInterpolator(projectDir, ...)` (matching `runCompose`). **Reject valueless Compose `build.args` entries** (`["FOO"]` or `{ FOO: null }`) on export instead of silently baking `""`.
   - `.dockerignore` lookup: `${build.dockerfile}.dockerignore` first, then `<context>/.dockerignore`.
   - `--json` suppresses the `builder v5.0.0` banner in `runCli` and writes only `{"context":"...","dockerfile":"...","dockerignore":...|null,"stage":"...","service":"...","variant":...|null}` to stdout.
5. **`tester.requisites`:**
   - Allowed on `services.tester` (and overlays) in `build.json` (ordinary service names) and `mesh.json` (`<source>.source.<ordinary>` only; reject `main` and `tester`).
   - Materialized only when `attachTester` is true (`e2e`). `main`'s closure excludes `tester`-only nodes.
   - Nodes reachable from `main` keep existing implicit tester wait. Nodes reachable **only** from `tester.requisites` obey exact edge kinds: `requirement` = materialize without wait (no healthcheck required); `dependency` = `service_healthy` (healthcheck required); `prerequisite` = `service_completed_successfully` (restart policy forbidden).
6. **`builder service run <service> [stage]`:**
   - Rejects `main` and `tester` (exit 2); `[stage]` defaults to `prod` (`dev | prod | test | e2e`). Supports `--variant`, `--dry-run`, `--debug`, `--clean-images`, `-C`, plus global `--silent`/`--logfile`.
   - Evaluates `<service>` as the sole integrated root (following transitive `requisites`), rejects non-`"no"` `restart` policy on `<service>`'s representative, uses dedicated isolated project name `<project>[-<variant>]-run-<service>[-<stage>]`, does not overwrite `.builder/run*.state`, streams representative logs live, propagates exit code, and tears down with 4.1.0 lifecycle rules (`dev`/`prod` preserve named volumes while clearing anonymous volumes; `test`/`e2e` pass `-v`; `--clean-images` passes `--rmi local`).
7. **Dormant ordinary module checks:**
   - Live exclusively in `builder check` and `builder mesh check` via pure `validateDormantModules`, with `healthRequired: false, prerequisite: false`, preserving `[GRF18]`, `[PUB20]`, `[REF19]`, `[CMP01]` in stage compilation.
8. **Runtime `env` vs Dockerfile `ARG` collision checks:**
   - Check every service with a local Dockerfile (`main`, local-build ordinary modules, local-build `tester`; skip image-only, remote context, `dockerfile_inline`) against `closureArgNames ∪ globalFromVarNames`.
   - Check all user-supplied runtime env sources (`build.json` `env`, `mesh.json` `extends.*.env`, override `environment`, Compose `environment`, `.env.<envStage>`, `.env.e2e-tester`, Compose `env_file`).
   - Exempt Docker predefined proxy/`BUILDKIT_*` args, platform args (`TARGETPLATFORM`, etc.), and Builder-injected `PORT` on `main`. `ENV FOO=$FOO` in the Dockerfile without user runtime `env` remains valid (except `EXEC_MODE`/`INFRA_MODE`).

## Global Constraints

- Very strict types: no `any`, no `as unknown as`, no non-null `!` in new or newly added code; new interfaces use `readonly` properties; exhaustive `switch` with `const exhaustive: never = ...`.
- Pure core architecture: all variant guards, dormant validation, collision checks, and export resolution live in pure `src/core/` modules; CLI handlers stay thin.
- All user errors are `ConfigError` or `ScriptError`. All output goes through `currentOutput()` (`pnpm check:no-console` enforces zero `console.*` in `src/`).
- Every new test ID (`VAR01`–`VAR15`, `DRM01`–`DRM16`, `COL01`–`COL08`, `EXP17`–`EXP27` = 50 IDs) must be registered in `tests/v3/requirementsCatalog.ts` (`VAR15`, `DRM15`, `DRM16`, `EXP27` in `dockerCases`), updating the catalog length in `tests/conformance/v3-requirements.test.ts` from `413` to `463`.
- Fast tests (`vitest.v3.config.ts`) must never spawn `docker`; inject fakes.
- Any new `docs/**/*.md` page must be registered in `tests/v3/support/docsManifest.ts`. Schema changes must update `scripts/generate-schemas.ts` and regenerate `schemas/build-schema.json` + `schemas/mesh-schema.json`.

## Review Focus

1. `runCli` normally prints a dim `builder v5.0.0` banner to stdout; `--json` on `export dockerfile` must suppress that banner so `JSON.parse(stdout)` always succeeds (`EXP25`, `EXP27`).
2. Compose list-form valueless `build.args: ["FOO"]` or `{ FOO: null }` must fail fast on export rather than silently baking `ARG FOO=""` via `normalizeComposeBuildArgs` (`EXP20`).
3. A `main` service referencing an endpoint of a module reached *only* via `tester.requisites` in `e2e` must fail (`outside effective requisite closure`), while `tester` itself can reference it (`DRM02`, `DRM03`).
4. `builder service run <ordinary> prod` must use an isolated project name and must never read/overwrite `.builder/run.state` belonging to a concurrent `service up prod` stack (`DRM11`, `DRM16`).
5. An `ARG` declared only in the `test` stage of a Dockerfile must **not** trigger a runtime `env` collision when compiling `prod` (strictly closure-scoped), while an `ARG` in `prod`'s closure supplied via `.env.prod` must fail fast (`COL02`, `COL04`).

---

### Task 1: Schemas, Types, Pure Variant Resolution, Mesh Variants, and `tester.requisites` Graph Engine

**Files:**
- Modify: `src/types/index.ts`
- Modify: `src/core/mesh/types.ts`
- Modify: `src/core/buildSchema.ts`
- Modify: `src/core/mesh/meshSchema.ts`
- Modify: `scripts/generate-schemas.ts`
- Regenerate: `schemas/build-schema.json`, `schemas/mesh-schema.json`
- Modify: `src/core/config/types.ts`
- Create: `src/core/config/variants.ts`
- Modify: `src/core/config/resolveBuildStage.ts`
- Modify: `src/core/config/resolveMeshStage.ts`
- Modify: `src/core/mesh/loadMeshSources.ts`
- Modify: `src/core/config/serviceGraph.ts`
- Modify: `src/utils/projectName.ts`
- Modify: `src/utils/runState.ts`
- Create: `tests/v3/variants.test.ts` (`[VAR01]`–`[VAR10]`)
- Create: `tests/v3/dormantModules.test.ts` (`[DRM01]`–`[DRM05]`)
- Modify: `tests/v3/requirementsCatalog.ts` (register `VAR01`–`VAR10`, `DRM01`–`DRM05`)

**Interfaces — Produces:**

```ts
// src/types/index.ts
export const SERVICE_RUN_STAGES = ["dev", "prod", "test", "e2e"] as const;
export type ServiceRunStage = (typeof SERVICE_RUN_STAGES)[number];
export interface BuildVariant {
  services?: Record<string, MainOverlay | TesterOverlay | OrdinaryOverlay>;
  dev?: IsolatableBuildStage;
  prod?: BuildStage;
  test?: IsolatableBuildStage;
  e2e?: BuildStage;
}
// TesterService gains: requisites?: Requisites;
// TesterOverlay gains: requisites?: RequisiteOverlay;
// BuildJson gains: variants?: Record<string, BuildVariant>;
// ServiceUpOptions gains: variant?: string;
// ServiceDownOptions gains: variant?: string;
export interface ServiceRunOptions {
  readonly projectDir?: string;
  readonly variant?: string;
  readonly dryRun?: boolean;
  readonly debug?: boolean;
  readonly cleanImages?: boolean;
}

// src/core/config/variants.ts
export type VariantSelectionPolicy = "required" | "all-or-one";
export function declaredVariantNames(build: BuildJson): readonly string[];
export function resolveRequestedVariant(
  build: BuildJson,
  requestedVariant: string | undefined,
  policy: VariantSelectionPolicy,
  context: { readonly sourceFile: string; readonly command: string },
): readonly (string | undefined)[];
export function assertSingleVariant(
  build: BuildJson,
  requestedVariant: string | undefined,
  context: { readonly sourceFile: string; readonly command: string },
): string | undefined;

// src/core/config/resolveBuildStage.ts
export interface ResolveBuildStageOptions {
  readonly isolated?: boolean;
  readonly variant?: string;
}
// EffectiveBuildConfig gains: readonly variant?: string;

// src/core/config/serviceGraph.ts
export interface GraphProfile {
  readonly infraMode: "isolated" | "integrated";
  readonly stage: string;
  readonly includeTester?: boolean;
}
// DeclaredGraph gains: readonly testerEdges: readonly Edge[];
// EffectiveGraph gains: readonly testerEdges: readonly Edge[]; readonly mainReachable: ReadonlySet<NodeId>; readonly testerOnly: ReadonlySet<NodeId>;

// src/utils/projectName.ts
export interface DeriveProjectOptions {
  readonly hash?: boolean;
  readonly variant?: string;
  readonly runService?: string;
}

// src/utils/runState.ts
// RunState gains: variant?: string;
export function getRunStatePath(projectDir: string, variant?: string): string;
export function writeRunState(projectDir: string, state: Omit<RunState, "timestamp" | "version">, variant?: string): void;
export function readRunState(projectDir: string, variant?: string): RunState | null;
export function clearRunState(projectDir: string, variant?: string): void;
export function projectNamesForServiceStage(projectDir: string, stage: string, variant?: string): string[];
```

- [ ] **Step 1: Create branch and write failing tests `[VAR01]`–`[VAR10]` and `[DRM01]`–`[DRM05]`**

Create branch `feat/v5.0-recipe-parity-and-variants` from `main`.
Register `VAR01`–`VAR10` and `DRM01`–`DRM05` in `tests/v3/requirementsCatalog.ts`.

In `tests/v3/variants.test.ts`:
- `[VAR01]`: `buildJsonSchema` accepts `variants` with flat `{ services }` and stage-aware `{ services, dev, prod, test, e2e }` (including `on-inframode-isolated`), rejects empty `variants: {}`, invalid variant identifiers (e.g. `Web`, `1bad`), and `tester` inside a variant's `on-inframode-isolated`. Also verify `generateV3Schemas().build` / `.mesh` stay in sync with Zod.
- `[VAR02]`: `resolveBuildStage` merges `base → variant.base → stage → variant.stage` across `dev`, `prod`, `test`, `e2e` (including `variant.prod → variant.e2e` inheritance), and in isolated mode applies `stage.on-inframode-isolated → variant.stage.on-inframode-isolated` with exact `Origin` paths (`variants.<v>.services...`, `variants.<v>.<stage>.services...`).
- `[VAR03]`: `resolveBuildStage` rejects immutable `compose` override inside a variant (`base` or `stage` sub-overlay), rejects unknown deleted requisite targets inside a variant, and rejects unknown `--variant` or missing `--variant` when `variants` is declared.
- `[VAR04]`: `resolveRequestedVariant` / `assertSingleVariant`: when `variants` is absent, passing `variant` throws `ScriptError` (`exitCode: 2`) and omitting returns `[undefined]`/`undefined`; when `variants` is declared, `"all-or-one"` returns sorted names when omitted and `[name]` when supplied, while `"required"` throws `ScriptError` (`exitCode: 2`) listing valid variants when omitted.
- `[VAR05]`: `meshSchema` accepts `variant` on base and stage-added mesh sources; `resolveMeshStage` rejects mutating `variant` in a mesh stage overlay (`variant is immutable`).
- `[VAR06]`: `loadMeshSources` fails with `ConfigError` when a source declares `variants` and the mesh entry omits `variant`, when a mesh entry specifies an unknown `variant`, or when a mesh entry sets `variant` on a source without `variants`; succeeds when two mesh entries share one source directory with different valid `variant`s (`web` and `admin`).
- `[VAR07]`: `deriveProjectName` produces `app-web-prod` with `{ variant: "web" }`, `app-run-migrate-prod` with `{ runService: "migrate" }`, and `app-web-run-migrate-prod` with both; unchanged when neither is set.
- `[VAR08]`: `writeRunState` / `readRunState` / `clearRunState` with `variant: "web"` vs `variant: "admin"` use `.builder/run.web.state` and `.builder/run.admin.state` without interfering with each other or default `.builder/run.state`; `projectNamesForServiceStage(dir, "prod", "web")` returns `["app-web-prod"]`.
- `[VAR09]`: `buildJsonSchema` accepts `requisites` on `services.tester` and stage/variant `tester` overlays (with `false` deletion in overlays), and `meshSchema` accepts `requisites` on mesh `services.tester` targeting `<source>.source.<ordinary>` (rejecting `main`, `tester`, bare `<source>`, or `<source>.source.main`).
- `[VAR10]`: `resolveBuildStage` tracks `tester` requisite origins and validates `false` deletions on `tester.requisites` against effective services.

In `tests/v3/dormantModules.test.ts`:
- `[DRM01]`: `buildDeclaredGraph` + `selectReachableGraph` with `includeTester: false` (`dev`/`prod`/`test`) excludes modules reachable only via `tester.requisites`; with `includeTester: true` (`e2e`) materializes them into `graph.nodes`, marks them in `graph.testerOnly` (not `graph.mainReachable`), and rejects any edge targeting `tester`.
- `[DRM02]`: in `e2e`, `main`'s closure (`graph.closures.get(mainId)`) does NOT include `testerOnly` nodes, while `testerOnly` nodes' transitive requisites are materialized and included in their own closures.
- `[DRM03]`: `selectReachableGraph` detects `dependency` + `prerequisite` classification conflicts and ordering cycles involving `tester.requisites` (both standalone and mesh `<source>.source.<ordinary>` targets).
- `[DRM04]`: `buildDeclaredGraph` + `selectReachableGraph` with a custom ordinary root (`roots: [nodeId(undefined, "migrate")]`, `infraMode: "integrated"`) materializes only `"migrate"` and its transitive requisites (omitting `main` when unreferenced, and including `main` when referenced via `dependency`/`requirement`, while still forbidding `main` as `prerequisite`).
- `[DRM05]`: `mesh` `tester.requisites` with `"api.source.backup": "prerequisite"` resolves `nodeId("api", "backup")` when `includeTester: true`, fails with `ConfigError` when target ordinary service does not exist in `api`, and omits `api.source.backup` when `includeTester: false`.

- [ ] **Step 2: Run targeted tests to verify red state**

Run: `npx vitest run --config vitest.v3.config.ts tests/v3/variants.test.ts tests/v3/dormantModules.test.ts`
Expected: FAIL (missing `variants.ts`, schema fields, graph extensions).

- [ ] **Step 3: Implement schemas, types, pure variant module, stage/mesh resolvers, graph engine, project naming, and runState**

1. Update `src/types/index.ts` and `src/core/mesh/types.ts` with strict `readonly`-friendly types for `BuildVariant`, `TesterService.requisites`, `TesterOverlay.requisites`, `MeshSourceService.variant`, `MeshSourceOverlay.variant`, `ServiceRunOptions`, `SERVICE_RUN_STAGES`, and `ServiceUpOptions.variant` / `ServiceDownOptions.variant`.
2. Update `src/core/buildSchema.ts`:
   - Add `requisites: requisites.optional()` to `testerServiceSchema` and `requisites: requisiteOverlay.optional()` to `testerOverlaySchema`.
   - Define `buildVariantSchema = z.object({ services: overlayServices(true).optional(), dev: isolatableBuildStageSchema.optional(), prod: buildStageSchema.optional(), test: isolatableBuildStageSchema.optional(), e2e: buildStageSchema.optional() }).strict()`.
   - Add `variants: z.record(identifier, buildVariantSchema).refine(v => Object.keys(v).length > 0, "variants must declare at least one variant").optional()` to `buildJsonSchema`.
3. Update `src/core/mesh/meshSchema.ts`:
   - Add `variant: identifier.optional()` to `meshSourceSchema` and `meshSourceOverlaySchema`.
   - Define `meshTesterRequisiteTarget = z.string().regex(/^[a-z][a-z0-9-]*\.source\.(?!(?:main|tester)$)[a-z][a-z0-9-]*$/)` and `meshTesterServiceSchema` / `meshTesterOverlaySchema` accepting `requisites` (base: `requisite`, overlay: `requisite | false`). Use them for `mesh.json` top-level `services.tester` (keeping `testerOverlaySchema` for `extends.tester` inside source overrides).
4. Update `scripts/generate-schemas.ts` to match both schemas identically (preserving `BuildJsonV3` and `MeshJsonV3` definition names) and run `pnpm build:schemas` to regenerate `schemas/build-schema.json` and `schemas/mesh-schema.json`.
5. Create `src/core/config/variants.ts`: pure functions `declaredVariantNames`, `resolveRequestedVariant`, `assertSingleVariant`. All error paths throw `ScriptError(..., { exitCode: 2 })` with exact sorted variant lists.
6. Update `src/core/config/types.ts`, `src/core/config/resolveBuildStage.ts`, `src/core/config/resolveMeshStage.ts`, and `src/core/mesh/loadMeshSources.ts`:
   - `resolveBuildStage` validates `options.variant` (if `build.variants` exists, `options.variant` is required and must be a declared key; if absent, `options.variant` must be undefined — throw `ConfigError`), then applies layers strictly in order:
     1. `base` (`build.services`)
     2. `variant.base` (`build.variants[v].services`, if present)
     3. `stage` (`stageOverlayChain(stage)` from `build[s].services`)
     4. `variant.stage` (`stageOverlayChain(stage)` from `build.variants[v][s].services`, if present)
     5. If `options.isolated && (stage === "dev" || stage === "test")`: `build[stage]["on-inframode-isolated"]`, then `build.variants[v][stage]["on-inframode-isolated"]` (with `isolatedOverlay: true`).
   - Record `tester` requisite origins in `requisiteOrigins.get("tester")`, validate deleted requisite targets for `tester` (cannot delete unknown service), and ensure effective `tester.requisites ??= {}`.
   - `resolveMeshStage` tracks `variant` + `variantOrigin` per `EffectiveMeshSource`, rejects mutating `variant` in stage overlays (`variant is immutable`), and tracks `testerRequisiteOrigins` + `false` deletions for `mesh.services.tester.requisites`.
   - `loadMeshSources` validates `entry.variant` against each loaded source's `build.variants` (throwing `ConfigError` with `sourceFile: mesh.sourceFile`, `configPath: `${entry.origin.configPath}.variant``) and calls `resolveBuildStage(..., { variant: entry.variant })`.
7. Update `src/core/config/serviceGraph.ts`:
   - `buildDeclaredGraph` builds `edges` (ordinary/`main` nodes) and `testerEdges` (from `input.tester.requisites`: standalone targets `nodeId(undefined, key)`; mesh targets `^([^.]+)\.source\.([^.]+)$` → `nodeId(meshRoot, ordinary)`, forbidding `main`/`tester`). Validate targets exist in `input.nodes` and are never `tester`.
   - `selectReachableGraph` computes `mainReachable` from `declared.roots` (existing `follow` rule for isolated/integrated). When `profile.includeTester` is true, also traverse from every `testerEdges` target (following all ordinary transitive edges) to find `testerReachable`; `active = mainReachable ∪ testerReachable`, `testerOnly = testerReachable \ mainReachable`. Include active `testerEdges` in lifecycle classification (so `dependency` + `prerequisite` conflicts and `main` as `prerequisite` are caught) and in ordering cycle detection. Do **not** add `testerEdges` to `main`'s closure (`closures` only follows `activeEdges` between `graph.nodes`).
8. Update `src/utils/projectName.ts` (`options.variant`, `options.runService`) and `src/utils/runState.ts` (`variant?` on all helpers; `.builder/run.<variant>.state` when `variant` is set).

- [ ] **Step 4: Run targeted fast tests and typecheck**

Run: `pnpm typecheck && npx vitest run --config vitest.v3.config.ts tests/v3/variants.test.ts tests/v3/dormantModules.test.ts tests/v3/graph.test.ts tests/v3/stageMatrix.test.ts tests/v3/mesh.test.ts tests/v3/repositoryContract.test.ts`
Expected: PASS (0 type errors, all targeted tests and `[PKG01]` schema parity green).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/types/ src/core/config/ src/core/buildSchema.ts src/core/mesh/ src/utils/projectName.ts src/utils/runState.ts scripts/generate-schemas.ts schemas/ tests/v3/variants.test.ts tests/v3/dormantModules.test.ts tests/v3/requirementsCatalog.ts
git commit -m "feat: add stage-aware variants, mesh variant selection, and tester.requisites graph engine"
```

---

### Task 2: Compiler Integration, `env`/Dockerfile `ARG` Collision Guard, Dormant Checkers, and Generalized `export dockerfile`

**Files:**
- Modify: `src/core/dockerfile/assertBuildArgs.ts`
- Modify: `src/core/composition/composeEnvironment.ts`
- Modify: `src/core/composition/types.ts`
- Modify: `src/core/composition/compileTester.ts`
- Modify: `src/core/composition/compileGraphComposition.ts`
- Modify: `src/core/composition/compileServiceComposition.ts`
- Create: `src/core/composition/validateDormantModules.ts`
- Modify: `src/core/dockerfile/renderExport.ts`
- Modify: `src/core/dockerfile/exportDockerfile.ts`
- Modify: `src/core/checkers/checkEffectiveServiceStages.ts`
- Modify: `src/core/checkers/checkInfra.ts`
- Modify: `src/core/mesh/checkers/checkMeshServices.ts`
- Modify: `src/core/compileEnvironment.ts`
- Modify: `src/core/compileApplicationEnv.ts`
- Create: `tests/v3/envArgCollision.test.ts` (`[COL01]`–`[COL08]`)
- Modify: `tests/v3/dormantModules.test.ts` (add `[DRM06]`–`[DRM09]`)
- Modify: `tests/v3/exportDockerfile.test.ts` (add `[EXP17]`–`[EXP24]`)
- Modify: `tests/v3/requirementsCatalog.ts` (register `COL01`–`COL08`, `DRM06`–`DRM09`, `EXP17`–`EXP24`)

**Interfaces:**
- Consumes from Task 1: `ResolveBuildStageOptions.variant`, `assertSingleVariant`, `declaredVariantNames`, `EffectiveGraph.{testerEdges,mainReachable,testerOnly}`, `DeriveProjectOptions.{variant,runService}`.
- Produces:
  ```ts
  // src/core/dockerfile/assertBuildArgs.ts
  export interface EnvArgCollisionEntry {
    readonly key: string;
    readonly sourceFile: string;
    readonly configPath: string;
  }
  export function collectTargetClosureArgNames(input: {
    readonly dockerfile: string;
    readonly target: string | undefined;
    readonly args: Readonly<Record<string, string>>;
    readonly stage: Environment;
    readonly composition: "service" | "mesh";
  }): { readonly closureArgNames: ReadonlySet<string>; readonly globalFromVarNames: ReadonlySet<string>; readonly effectiveTargetName: string };
  export function assertNoEnvArgCollisions(input: {
    readonly dockerfile: string;
    readonly target: string | undefined;
    readonly args: Readonly<Record<string, string>>;
    readonly envEntries: readonly EnvArgCollisionEntry[];
    readonly stage: Environment;
    readonly composition: "service" | "mesh";
  }): void;

  // src/core/composition/types.ts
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
  // CompiledComposition gains:
  //   readonly serviceBuilds: ReadonlyMap<NodeId, ExportableBuild>;
  //   readonly testerBuild?: ExportableBuild;

  // src/core/composition/compileServiceComposition.ts
  export interface CompileServiceCompositionOptions {
    readonly full?: boolean | undefined;
    readonly variant?: string | undefined;
    readonly rootService?: string | undefined;
    readonly silenceWarnings?: boolean | undefined;
    readonly validationMode?: boolean | undefined;
    readonly interpolate?: ComposeInterpolator | undefined;
  }

  // src/core/composition/validateDormantModules.ts
  export function validateDormantServiceModules(build: EffectiveBuildConfig, stage: Environment): void;
  export function validateDormantMeshModules(mesh: EffectiveMeshConfig, builds: ReadonlyMap<string, EffectiveBuildConfig>, stage: MeshConfigStage): void;

  // src/core/dockerfile/exportDockerfile.ts
  export type ExportRequest =
    | { readonly composition: "service"; readonly stage: Environment; readonly full: boolean; readonly service?: string; readonly variant?: string }
    | { readonly composition: "mesh"; readonly stage: MeshConfigStage; readonly source: string; readonly service?: string };
  export interface ExportResult {
    readonly dockerfile: string;
    readonly context: string;
    readonly dockerignore: string | undefined;
    readonly stage: Environment;
    readonly service: string;
    readonly variant: string | undefined;
  }
  ```

- [ ] **Step 1: Write failing tests `[COL01]`–`[COL08]`, `[DRM06]`–`[DRM09]`, and `[EXP17]`–`[EXP24]` + register IDs**

Register `COL01`–`COL08`, `DRM06`–`DRM09`, `EXP17`–`EXP24` in `tests/v3/requirementsCatalog.ts`.

In `tests/v3/envArgCollision.test.ts`:
- `[COL01]`: `main` `build.json` `env` key matching a user Dockerfile `ARG` in target closure fails `compileServiceComposition` with `ConfigError` naming key, env origin, and Dockerfile target.
- `[COL02]`: `.env.<stage>` key or `override-compose` `environment` key matching a closure `ARG` fails; an `ARG` declared *only* in `test` stage does **not** collide when compiling `prod`.
- `[COL03]`: `mesh.json` `extends.main.env` or `extends.<ordinary>.env` matching a closure `ARG` fails `compileMeshComposition` with `ConfigError` pointing to `mesh.json`.
- `[COL04]`: local-build ordinary module (`build.json` `env`, Compose `environment`, Compose `env_file`) and local-build `tester` (`tester.env`, Compose `environment`, `.env.e2e-tester`) fail when colliding with their own Dockerfile closure `ARG`s; image-only and remote-context services are skipped cleanly.
- `[COL05]`: predefined args (`HTTP_PROXY`, `BUILDKIT_INLINE_CACHE`), platform args (`TARGETPLATFORM`, `TARGETARCH`), and Builder-injected `PORT` on `main` (when Dockerfile declares `ARG PORT=3000` without user `env.PORT`) do **not** collide.
- `[COL06]`: Dockerfile containing `ARG APP_VARIANT` + `ENV APP_VARIANT=$APP_VARIANT` passes when no user runtime `env` supplies `APP_VARIANT` (while `ENV EXEC_MODE=...` / `ENV INFRA_MODE=...` still fail).
- `[COL07]`: global `ARG NODE_VERSION=22` referenced in closure `FROM node:${NODE_VERSION}` collides if user passes `NODE_VERSION` in runtime `env`; unreferenced global `ARG` outside closure does not.
- `[COL08]`: dormant local-build ordinary module with a runtime `env` colliding with its Dockerfile `ARG` is caught by `validateDormantServiceModules` / `checkInfra`.

In `tests/v3/dormantModules.test.ts`:
- `[DRM06]`: `compileServiceComposition("e2e", ...)` with `tester.requisites` (`{ prep: "prerequisite", helper: "requirement", svc: "dependency" }`): `prep` gets `service_completed_successfully` on tester runner, `svc` gets `service_healthy` (and requires healthcheck), `helper` is materialized with **no** `depends_on` from tester runner and **no** healthcheck requirement; `main` fails if referencing `helper`'s endpoint while `tester` succeeds; `dev`/`prod` do not materialize `prep`, `helper`, or `svc`.
- `[DRM07]`: `compileMeshComposition("e2e", ...)` with `mesh.services.tester.requisites: { "api.source.backup": "prerequisite" }` materializes `api.source.backup` in `e2e` and adds `service_completed_successfully` on the mesh tester runner, while `mesh` `dev`/`prod` omit it.
- `[DRM08]`: `compileServiceComposition("prod", dir, { rootService: "migrate", validationMode: true })` materializes only `migrate` and its transitive `requisites` (e.g. `db`), sets `projectName` with `-run-migrate-prod`, stamps `dev.solidstack.builder.lifecycle: "prod"`, and fails fast if `migrate` has `restart: always`, or if `rootService` is `"main"`, `"tester"`, or unknown.
- `[DRM09]`: `checkInfra` and `checkMesh` fail on dormant ordinary modules with invalid Compose contract (e.g., missing file, forbidden `ports`, missing Dockerfile build input), while `compileServiceComposition("prod", ...)` still does **not** materialize dormant modules (`[GRF18]`/`[CMP01]` preserved).

In `tests/v3/exportDockerfile.test.ts`:
- `[EXP17]`: `exportDockerfile` with `{ composition: "service", stage: "e2e", service: "migrate", full: false }` exports both reachable and dormant ordinary modules with baked `ARG` defaults and `FROM <target>` when non-final; targetless ordinary Dockerfile targets the final stage with no `FROM` appended.
- `[EXP18]`: `exportDockerfile` with `{ composition: "service", stage: "e2e", service: "tester", full: false }` exports service `tester`; `{ composition: "mesh", stage: "e2e", source: "tester" }` exports mesh global `tester`; `{ composition: "mesh", stage: "e2e", source: "api", service: "backup" }` exports a dormant ordinary module from a mesh source.
- `[EXP19]`: `exportDockerfile` with `{ composition: "service", stage: "prod", variant: "web" }` vs `variant: "admin"` produces deterministic Dockerfiles differing only by the variant's resolved `buildArgs`; omitting `variant` on a multi-variant service fails without writing.
- `[EXP20]`: ordinary module / `tester` Compose `build.args` with `${VAR}` is interpolated via `interpolate` using `projectDir`; list-form valueless `args: ["FOO"]` or map-form `{ FOO: null }` fails without writing (`valueless build arg`).
- `[EXP21]`: ordinary module / `tester` with no `build` block (image-only), unknown `--service`, unsupported `build` key (e.g. `ssh`, `network`), or unresolved closure `ARG` fails without writing; Builder's own `build.labels` do not cause false failures.
- `[EXP22]`: `.dockerignore` lookup prefers `${dockerfile}.dockerignore` (e.g. `Dockerfile.migrate.dockerignore`), falls back to `<context>/.dockerignore`, and removes stale generated `<out>.dockerignore` when neither exists.
- `[EXP23]`: `exportDockerfile` for ordinary module / `tester` does **not** require `ARG EXEC_MODE` or `ARG INFRA_MODE` in the module's Dockerfile.
- `[EXP24]`: `exportDockerfile` returns `{ dockerfile, context, dockerignore, stage, service, variant }` cleanly for standalone, variant, ordinary, and mesh tester requests.

- [ ] **Step 2: Run targeted tests to verify red state**

Run: `npx vitest run --config vitest.v3.config.ts tests/v3/envArgCollision.test.ts tests/v3/dormantModules.test.ts tests/v3/exportDockerfile.test.ts`
Expected: FAIL on all new test IDs.

- [ ] **Step 3: Implement collision checks, compiler extensions, dormant validator, checkers, and generalized exporter**

1. `src/core/dockerfile/assertBuildArgs.ts`:
   - Extract `collectTargetClosureArgNames` (when `target` is `undefined`, use the final stage `parsed.stages[parsed.stages.length - 1]`; fail cleanly if Dockerfile has zero stages).
   - Keep `assertBuildArgs` delegating to `collectTargetClosureArgNames` (for `main`, still enforces `EXEC_MODE`/`INFRA_MODE` ARGs, no `ENV EXEC_MODE`/`INFRA_MODE`, no `ONBUILD ARG/ENV`, and every supplied arg declared).
   - Add `assertNoEnvArgCollisions`: compute `forbidden = (closureArgNames ∪ globalFromVarNames) \ (predefined ∪ platform)`. For each entry in `envEntries`, if `forbidden.has(entry.key)`, throw `ConfigError({ sourceFile: entry.sourceFile, configPath: entry.configPath, stage: input.stage, composition: input.composition, value: entry.key, reason: \`Runtime environment variable "\${entry.key}" collides with Dockerfile ARG in target "\${effectiveTargetName}" (\${input.dockerfile})\` })`.
2. `src/core/composition/composeEnvironment.ts`:
   - Add `extractComposeBuildArgs(value, context, sourceFile?)` returning `{ readonly args: Record<string, string>; readonly valuelessKeys: readonly string[] }` (strictly typed; preserves existing `normalizeComposeBuildArgs` for callers while allowing export/compiler to detect valueless entries).
3. `src/core/composition/types.ts`:
   - Define `ExportableBuild`, `MainBuild`, and add `serviceBuilds` + `testerBuild` to `CompiledComposition`.
4. `src/core/composition/compileTester.ts`:
   - Extract representative build info (`contextDir`, `dockerfile`, `target`, `args`, `buildKeys`, `valuelessArgKeys`) if the representative has a local non-inline `build` block; interpolate `${VAR}` in `build.args` against `input.projectDir` via optional `interpolate`; run `assertNoEnvArgCollisions` on `tester`'s runtime env (`tester.env`, Compose `environment`, `.env.e2e-tester`, Compose `env_file`); return `testerBuild` alongside `document`, `runner`, `serviceNames`.
5. `src/core/composition/compileGraphComposition.ts`:
   - Accept `variant?: string`, `rootService?: string` in `GraphCompileInput`.
   - Derive `projectName` via `deriveProjectName(input.name, input.stage, input.projectDir, { ...(input.variant ? { variant: input.variant } : {}), ...(input.rootService ? { runService: input.rootService } : {}) })`.
   - When `input.rootService` is set: validate `input.rootService !== "main" && input.rootService !== "tester"` and that it exists in `instances.get("")!.services`; set `roots = [nodeId(undefined, input.rootService)]`, `infraMode = "integrated"`, `attachTester = false`. Validate the root ordinary module's representative has no `restart` policy other than `"no"` (`prerequisite: true` for restart validation, `healthRequired: false`).
   - Pass `includeTester: profile.attachTester` to `selectReachableGraph`.
   - For ordinary modules: compute `healthRequired` carefully:
     - `graph.mainReachable.has(id) && input.stage === "e2e" && graph.lifecycle.get(id) !== "prerequisite"`, OR
     - `graph.edges.some(e => e.target === id && e.kind === "dependency")`, OR
     - `graph.testerEdges.some(e => e.target === id && e.kind === "dependency")`.
   - For tester `depends_on` wiring:
     - For every `id` in `graph.mainReachable`: keep existing implicit wait (`service_completed_successfully` if prerequisite, else `service_healthy`).
     - For every edge in `graph.testerEdges`: if `edge.kind === "dependency"`, add `service_healthy`; if `edge.kind === "prerequisite"`, add `service_completed_successfully`; if `edge.kind === "requirement"` (and `edge.target` is in `graph.testerOnly`), add NO `depends_on`.
   - Run `assertNoEnvArgCollisions` for `main` (user `build.json`/`mesh.json` `env` + override `environment` + `.env.<envStage>` keys, excluding Builder-injected `PORT`) and for every materialized local-build ordinary module (`build.json`/`mesh.json` `env` + Compose `environment` + Compose `env_file` keys).
   - Capture `serviceBuilds` (for every materialized built ordinary module's representative, with `${VAR}` `build.args` interpolated via `composeInterpolator` when needed) **before** `markBuildOwned` stamps 4.1.0 labels.
6. Create `src/core/composition/validateDormantModules.ts`:
   - `validateDormantServiceModules(build, stage)` and `validateDormantMeshModules(mesh, builds, stage)`: iterate every declared ordinary service in each `EffectiveBuildConfig`, resolve its Compose file inside `build.projectDir`, run `loadComposeDocument`, `validateServiceCompose(..., { healthRequired: false, prerequisite: false })`, `validateMaterializedComposeFiles`, `validateMaterializedComposeBuildInputs`, and `assertNoEnvArgCollisions` for any local-build service in the module (checking `declaration.env`, Compose `environment`, and Compose `env_file`).
7. Update `src/core/checkers/checkEffectiveServiceStages.ts`, `src/core/checkers/checkInfra.ts`, and `src/core/mesh/checkers/checkMeshServices.ts`:
   - `checkInfra(projectDir, adapters, options?: { readonly variant?: string })`: determine target variants via `resolveRequestedVariant(buildJson, options?.variant, "all-or-one", ...)`, compile all 5 effective stage profiles per variant, and run `validateDormantServiceModules` for every resolved stage/variant.
   - `checkMeshServices`: in addition to existing Dockerfile policy checks and `compileMeshComposition` across `MESH_CONFIG_STAGES`, run `validateDormantMeshModules` for each mesh stage.
8. Update `src/core/dockerfile/renderExport.ts`:
   - Accept `ExportableBuild` (with optional `target?: string`).
   - Fail fast if `build.valuelessArgKeys.length > 0` (`Cannot export Dockerfile: build arg "${build.valuelessArgKeys[0]}" has no value in Compose`).
   - Resolve `targetStage`: if `build.target !== undefined`, `findStage(parsed, build.target)` (throw if missing); else `parsed.stages[parsed.stages.length - 1]` (throw if Dockerfile has no `FROM`).
   - Compute `closure` for `targetStage` (update `targetClosure` or pass `targetStage` name/index); append `FROM ${build.target}` only when `build.target !== undefined && targetStage.index !== parsed.stages.length - 1`.
9. Update `src/core/dockerfile/exportDockerfile.ts`:
   - Support `service` (default `"main"`) and `variant` on service export, and `source === "tester"` or `service` on mesh export.
   - Reject `request.composition === "mesh" && request.source === "tester" && request.service !== undefined` (`ScriptError`, `exitCode: 2`).
   - For `service === "main"`: existing `compiled.mainBuilds` path (with `variant`).
   - For `service === "tester"` (or mesh `source === "tester"`): resolve tester's Compose build for `request.stage` (even when `request.stage !== "e2e"`, resolve the declared `tester` directly for that stage using the same Compose rebasing + `composeInterpolator` + `extractComposeBuildArgs` pipeline).
   - For ordinary `service`: check `compiled.serviceBuilds` first; if dormant (not materialized in that stage), resolve that single ordinary module's Compose file from the effective resolved `EffectiveBuildConfig` (including variant & mesh `extends`), validate Compose contract & build inputs, extract representative `ExportableBuild`, interpolate `${VAR}` `build.args` against `projectDir`, and check `assertNoEnvArgCollisions`!
   - `.dockerignore`: check `${build.dockerfile}.dockerignore` first, then `path.join(build.contextDir, ".dockerignore")`.
   - Return `{ dockerfile: outPath, context: build.contextDir, dockerignore, stage: request.stage, service: effectiveService, variant: effectiveVariant }`.
10. Update `src/core/composition/compileServiceComposition.ts`, `src/core/compileEnvironment.ts`, `src/core/compileApplicationEnv.ts` to thread `variant` and `rootService`.

- [ ] **Step 4: Run targeted fast tests and typecheck**

Run: `pnpm typecheck && pnpm check:no-console && npx vitest run --config vitest.v3.config.ts tests/v3/envArgCollision.test.ts tests/v3/dormantModules.test.ts tests/v3/exportDockerfile.test.ts tests/v3/buildArgs.test.ts tests/v3/modesAndArgs.test.ts tests/v3/cleanup.test.ts tests/v3/graph.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add src/core/ tests/v3/envArgCollision.test.ts tests/v3/dormantModules.test.ts tests/v3/exportDockerfile.test.ts tests/v3/requirementsCatalog.ts
git commit -m "feat: add env/ARG collision guard, dormant checks, and generalized Dockerfile export"
```

---

### Task 3: Runners (`service run`, Variant Test Loop, Mesh Variant Phase 1) and Complete CLI + Public API

**Files:**
- Modify: `src/core/RunOptions.ts`
- Create: `src/core/runners/runServiceModule.ts`
- Modify: `src/core/runners/runDev.ts`
- Modify: `src/core/runners/runProd.ts`
- Modify: `src/core/runners/runLongLived.ts`
- Modify: `src/core/runners/runTestUnit.ts`
- Modify: `src/core/runners/runTestE2e.ts`
- Modify: `src/core/runners/runTest.ts`
- Modify: `src/core/mesh/runners/runMeshServiceTests.ts`
- Create: `src/commands/service/commands/run/command.ts`
- Create: `src/commands/service/commands/run/handler.ts`
- Modify: `src/commands/service/command.ts`
- Modify: `src/commands/service/commands/up/command.ts`, `src/commands/service/commands/up/handler.ts`
- Modify: `src/commands/service/commands/down/command.ts`, `src/commands/service/commands/down/handler.ts`
- Modify: `src/commands/service/commands/export/command.ts`, `src/commands/service/commands/export/handler.ts`, `src/commands/service/commands/export/dockerfile.ts`
- Modify: `src/commands/mesh/commands/export/command.ts`, `src/commands/mesh/commands/export/handler.ts`
- Modify: `src/commands/mesh/commands/down/handler.ts`
- Modify: `src/commands/check/command.ts`, `src/commands/check/handler.ts`
- Modify: `src/cli.ts`
- Modify: `src/index.ts`
- Modify: `tests/v3/variants.test.ts` (add `[VAR11]`–`[VAR14]`)
- Modify: `tests/v3/dormantModules.test.ts` (add `[DRM10]`–`[DRM14]`)
- Modify: `tests/v3/exportDockerfile.test.ts` (add `[EXP25]`–`[EXP26]`)
- Modify: `tests/v3/requirementsCatalog.ts` (register `VAR11`–`VAR14`, `DRM10`–`DRM14`, `EXP25`–`EXP26`)

**Interfaces:**
- Consumes from Tasks 1–2: `assertSingleVariant`, `resolveRequestedVariant`, `compileServiceComposition({ variant, rootService })`, `exportDockerfile`, `stageToLifecycle`, `runWithCleanup`, `runCompose`, `teardownCompose`, `liveLogs`.
- Produces:
  ```ts
  // src/core/runners/runServiceModule.ts
  export interface ServiceModuleRunOptions {
    readonly service: string;
    readonly stage: Environment;
    readonly projectDir: string;
    readonly variant?: string | undefined;
    readonly debug: boolean;
    readonly dryRun?: boolean | undefined;
    readonly cleanImages?: boolean | undefined;
  }
  export interface ServiceModuleRunAdapters {
    readonly compose?: typeof runCompose;
    readonly teardown?: typeof teardownCompose;
    readonly inspectExit?: InspectServiceExit;
    readonly inspectImage?: InspectImage;
    readonly checkPorts?: typeof checkHostPortCollisions;
    readonly follow?: FollowCompose;
  }
  export function runServiceModule(
    options: ServiceModuleRunOptions,
    adapters?: ServiceModuleRunAdapters,
  ): Promise<number>;

  // CLI additions:
  // builder service run <service> [stage] [--variant <name>] [--dry-run] [--debug] [--clean-images] [-C <dir>]
  // builder service up [stage] [--variant <name>] ...
  // builder service down [stage] [--variant <name>] ...
  // builder service export env [stage] [--variant <name>] ...
  // builder service export dockerfile <stage> [--service <name>] [--variant <name>] --out <path> [--json] [--full] [-C <dir>]
  // builder mesh export dockerfile <source|tester> <stage> [--service <name>] --out <path> [--json] [-C <dir>]
  // builder check [--variant <name>] [-C <dir>]
  ```

- [ ] **Step 1: Write failing tests `[VAR11]`–`[VAR14]`, `[DRM10]`–`[DRM14]`, `[EXP25]`–`[EXP26]` + register IDs**

Register IDs in `tests/v3/requirementsCatalog.ts`.

In `tests/v3/variants.test.ts`:
- `[VAR11]`: `runTest` on a multi-variant service with `variant: undefined` runs `test-unit` + `test-e2e` for every variant in sorted order sequentially and stops on first non-zero exit; passing `variant: "admin"` runs only `"admin"`.
- `[VAR12]`: `runMeshServiceTests` on a mesh with `web` (`source: ./frontend, variant: web`) and `admin` (`source: ./frontend, variant: admin`) invokes `runTest` with `{ variant: "web" }` and `{ variant: "admin" }` respectively; `handleMeshDown("test")` tears down both variant project names.
- `[VAR13]`: CLI variant enforcement via `runCli`: `service up dev|prod`, `service down`, `service export env`, `service export dockerfile` fail with exit code 2 when `variants` is declared and `--variant` is omitted (listing valid variants), and fail with exit code 2 when `variants` is absent and `--variant` is passed; `service export env prod --variant web` writes `.env.prod.web.resolved`.
- `[VAR14]`: `builder check` validates all declared variants when `--variant` is omitted, validates only the chosen variant when `--variant <name>` is passed, and fails with exit code 2 on unknown `--variant` or when `variants` is absent.

In `tests/v3/dormantModules.test.ts`:
- `[DRM10]`: `runServiceModule` builds/pulls active services, inspects deferred healthchecks, starts detached, streams representative logs live, waits for exit, propagates exit code (both `0` and `7`), dumps other members' logs, and tears down cleanly.
- `[DRM11]`: `runServiceModule` passes `removeVolumes: false` for `dev`/`prod` and `removeVolumes: true` for `test`/`e2e`, passes `removeImages: "local"` iff `cleanImages: true`, sets `pruneDanglingLifecycle: stageToLifecycle(stage)`, uses isolated project name `<name>-run-<service>-<stage>`, and never creates or removes `.builder/run.state`.
- `[DRM12]`: CLI `builder service run <service> [stage]`: defaults `stage` to `prod`, rejects `main` and `tester` with exit code 2, rejects unknown stage with exit code 2, supports `--dry-run`, `--debug`, `--variant`, `--clean-images`.
- `[DRM13]`: `builder service run <service> --dry-run` works with `--silent` and `--logfile <dir>` (printing `success` and capturing output cleanly).
- `[DRM14]`: `builder service run <service> --dry-run --debug` is rejected with `--silent`/`--logfile` (exit code 2) just like `up`.

In `tests/v3/exportDockerfile.test.ts`:
- `[EXP25]`: CLI `builder service export dockerfile prod --service migrate --out ... --json` and `builder mesh export dockerfile tester e2e --out ... --json` suppress the `builder v...` banner and emit pure parseable JSON `{ context, dockerfile, dockerignore, stage, service, variant }` to stdout (with `null` for absent `dockerignore`/`variant`).
- `[EXP26]`: CLI `builder mesh export dockerfile tester e2e --service foo --out ...` fails with exit code 2; `builder service export dockerfile prod --service migrate --out ... --silent` fails with exit code 2.

- [ ] **Step 2: Run targeted tests to verify red state**

Run: `npx vitest run --config vitest.v3.config.ts tests/v3/variants.test.ts tests/v3/dormantModules.test.ts tests/v3/exportDockerfile.test.ts`
Expected: FAIL on `[VAR11]`–`[VAR14]`, `[DRM10]`–`[DRM14]`, `[EXP25]`–`[EXP26]`.

- [ ] **Step 3: Implement `runServiceModule`, variant runner loops, CLI wiring, banner suppression for `--json`, and public exports**

1. Create `src/core/runners/runServiceModule.ts`:
   - Compile via `compileServiceComposition(options.stage, options.projectDir, { rootService: options.service, ...(options.variant ? { variant: options.variant } : {}), validationMode: Boolean(options.dryRun) })`.
   - Handle `--debug` (redacted YAML) and `--dry-run` (return `0`).
   - Run `checkPorts`, silent pre-run teardown (`removeVolumes: isTestStage, silent: true`), build/pull, `inspectRequiredHealth`, detached `up --no-build --detach`, live log follow on representative (`compiled.modules.get(nodeId(undefined, options.service))!.representative`), `wait` + `inspectExit`, dump logs of remaining members, and `runWithCleanup` teardown with `{ removeVolumes: isTestStage, ...(cleanImages ? { removeImages: "local" } : {}), pruneDanglingLifecycle: stageToLifecycle(options.stage) }`. Never touch `.builder/run*.state`.
2. Update `src/core/RunOptions.ts`, `runDev.ts`, `runProd.ts`, `runLongLived.ts`, `runTestUnit.ts`, `runTestE2e.ts`, `runTest.ts`:
   - Thread `variant` through `compileServiceComposition`, `writeRunState`, `clearRunState`.
   - In `runTest`, `runTestUnit`, `runTestE2e`: resolve variants via `resolveRequestedVariant(getBuildJson(options.projectDir), options.variant, "all-or-one", ...)`. When multiple variants are returned (no `--variant` given on a multi-variant service), log a clear variant banner and run each variant sequentially with full teardown between runs, returning immediately on first non-zero exit.
3. Update `src/core/mesh/runners/runMeshServiceTests.ts` and `src/commands/mesh/commands/down/handler.ts`:
   - Preserve `(serviceName, sourceDir, variant)` tuples from `mesh.services`; pass `variant` to `runTest` in Phase 1 and to `handleServiceDown("test", ...)` in `mesh down test`.
4. Create `src/commands/service/commands/run/{command,handler}.ts`:
   - `builder service run <service> [stage]` (`stage` optional, defaults to `"prod"`, validated against `SERVICE_RUN_STAGES`; reject `main`/`tester` with `ScriptError(..., { exitCode: 2 })`; validate single variant via `assertSingleVariant`).
5. Update `src/commands/service/command.ts`:
   - Register `registerRunCommand(service)`.
   - In `preAction`: skip `checkDependencies` for `run` when `--dry-run` is set (and skip `checkInfra` for `run`); for `up`, forward `options.variant` to `checkInfra(projectDir, {}, { variant: options.variant })`.
6. Update `src/commands/service/commands/up/{command,handler}.ts`, `down/{command,handler}.ts`, `export/{command,handler,dockerfile}.ts`, `src/commands/mesh/commands/export/{command,handler}.ts`, and `src/commands/check/{command,handler}.ts`:
   - Wire `--variant <name>`, `--service <name>`, and `--json` cleanly.
   - Enforce `assertSingleVariant` on `up dev|prod`, `down`, `export env`, `export dockerfile`.
   - In `handleExportEnv`: default filename `.env.${snapshot.stage}${variant ? `.${variant}` : ""}.resolved`.
   - In `handleExportServiceDockerfile` and `handleExportMeshDockerfile`: when `options.json` is true, emit `JSON.stringify({ context: relContext, dockerfile: result.dockerfile, dockerignore: result.dockerignore ?? null, stage: result.stage, service: result.service, variant: result.variant ?? null })` via `currentOutput().log(...)`.
7. Update `src/cli.ts`:
   - Detect `--json` in `runCli` (`const isJsonOutput = argv.includes("--json");`) and suppress the dim `builder v${version}` banner when `isJsonOutput` is true so stdout is strictly valid JSON.
8. Update `src/index.ts`: export `SERVICE_RUN_STAGES`, `type ServiceRunStage`, `type BuildVariant`, `type ServiceRunOptions`, `type ExportRequest`, `type ExportResult`, and `exportDockerfile`.

- [ ] **Step 4: Run targeted fast tests, typecheck, and no-console check**

Run: `pnpm typecheck && pnpm check:no-console && npx vitest run --config vitest.v3.config.ts tests/v3/variants.test.ts tests/v3/dormantModules.test.ts tests/v3/exportDockerfile.test.ts tests/v3/publicApiMatrix.test.ts tests/v3/outputCli.test.ts tests/v3/runtimeBoundaryMatrix.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add src/ tests/v3/variants.test.ts tests/v3/dormantModules.test.ts tests/v3/exportDockerfile.test.ts tests/v3/requirementsCatalog.ts
git commit -m "feat: add service run, variant test loops, and v5 CLI flags"
```

---

### Task 4: Real-Docker Acceptance Tests (`[EXP27]`, `[VAR15]`, `[DRM15]`, `[DRM16]`) & Registry Count Update

**Files:**
- Create: `tests/v3/docker/v5Features.test.ts`
- Modify: `tests/v3/requirementsCatalog.ts` (register `EXP27`, `VAR15`, `DRM15`, `DRM16` and add them to `dockerCases`)
- Modify: `tests/conformance/v3-requirements.test.ts` (update expected catalog length `413` → `463`)

**Interfaces:**
- Consumes from Tasks 1–3: `exportDockerfile`, `runTest`, `runTestE2e`, `runMeshTest`, `runServiceModule`, `dist/bin.js`, and Docker helpers from `tests/v3/docker/support.ts` (`cleanupFixtureProjects`, `imagesByProject`, `anonymousVolumes`).

- [ ] **Step 1: Create `tests/v3/docker/v5Features.test.ts` and register Docker catalog IDs**

Write `tests/v3/docker/v5Features.test.ts` (every test cleans up all locally built images & volumes via `cleanupFixtureProjects` / `docker image rm -f` in `finally` and asserts `imagesByProject(...)` is empty):
- `[EXP27]`: fixture with a dormant ordinary module (targetless Dockerfile with `ARG JOB_NAME`) and a mesh with global `tester` (Dockerfile with `ARG SUITE_NAME`).
  - Run `node dist/bin.js service export dockerfile prod --service job --out <out> --json -C <serviceDir>`: assert stdout parses directly with `JSON.parse` (zero banner noise), `docker build -f <out> <context>` succeeds, and running the built image outputs the baked `JOB_NAME`.
  - Run `node dist/bin.js mesh export dockerfile tester e2e --out <out> --json -C <meshDir>`: assert valid JSON and `docker build` succeeds with baked `SUITE_NAME`.
- `[VAR15]`: multi-variant service (`variants: { web, admin }`) with a Dockerfile printing `APP_VARIANT` and an E2E tester asserting `APP_VARIANT` matches the active variant:
  - Run `runTest({ projectDir, debug: false, detach: false, cleanImages: true })` (no `variant` specified): assert exit `0`, both variants tested sequentially, zero leaked project images/volumes.
  - Mount the same service twice in a `mesh.json` (`web` with `variant: "web"`, `admin` with `variant: "admin"`), run `runMeshTest({ projectDir: meshDir, debug: false, detach: false, cleanImages: true })`: assert exit `0`, both mesh sources serve their distinct variant values in global E2E, and zero leaked project images.
- `[DRM15]`: service with a dormant prerequisite module `prep` wired only in `services.tester.requisites: { prep: "prerequisite" }`:
  - Verify `compileServiceComposition("prod", ...)` excludes `prep`.
  - Run `runTestE2e({ projectDir, debug: false, detach: false, cleanImages: true })` with `prep` exiting `0` → assert exit `0`.
  - Update `prep` to exit `9` and re-run `runTestE2e` → assert non-zero failure before tester passes and zero leaked images/volumes.
- `[DRM16]`: service with a dormant ordinary module `migrate` depending on `db` (`requisites: { db: "dependency" }`):
  - Run `runServiceModule({ service: "migrate", stage: "prod", projectDir, debug: false, cleanImages: true })` with `migrate` probing `db` and exiting `0` → assert exit `0`, zero leaked `run-migrate` images, and `.builder/run.state` untouched.
  - Re-run with `migrate` exiting `6` → assert exit `6` and clean teardown.

Register `EXP27`, `VAR15`, `DRM15`, `DRM16` in `tests/v3/requirementsCatalog.ts` (and add all 4 to `dockerCases`).
Update `tests/conformance/v3-requirements.test.ts` expected catalog count from `413` to `463`.

- [ ] **Step 2: Build and run ONLY the new Docker tests and catalog check**

Ensure `.builder/test-images.json` is prepared (run `pnpm test:v3:prepare` only if missing/stale).
Run:
`pnpm build && npx vitest run --config vitest.v3.config.ts tests/conformance/v3-requirements.test.ts && npx vitest run --config vitest.v3-docker.config.ts tests/v3/docker/v5Features.test.ts`
Expected: PASS (0 leaked images, all 4 Docker acceptance cases green).

- [ ] **Step 3: Commit Task 4**

```bash
git add tests/v3/docker/v5Features.test.ts tests/v3/requirementsCatalog.ts tests/conformance/v3-requirements.test.ts
git commit -m "test: add v5 real-docker acceptance tests for export parity, variants, and dormant modules"
```

---

### Task 5: Complete v4.1 → v5.0 Migration Guide, Reference Docs, Version Bump (`5.0.0`), and Final Targeted Checks

**Files:**
- Create: `docs/migration/v4.1-to-v5.0.md`
- Modify: `tests/v3/support/docsManifest.ts` (register `docs/migration/v4.1-to-v5.0.md`)
- Modify: `package.json` (`"version": "5.0.0"`)
- Modify: `README.md` (version `5.0.0`, link to `docs/migration/v4.1-to-v5.0.md`, concise V5 overview)
- Modify: `CHANGELOG.md` (add `## 5.0.0` section)
- Modify: `docs/README.md` (link to `migration/v4.1-to-v5.0.md`)
- Modify: `docs/reference/build-json.md` (document `variants` + `tester.requisites` with strict valid JSON example)
- Modify: `docs/reference/mesh-json.md` (document `variant` on mesh sources + `tester.requisites` `<source>.source.<ordinary>`)
- Modify: `docs/reference/cli.md` (document `service run`, `--variant`, `--service`, `--json`, `check --variant`, `mesh export dockerfile tester`)
- Modify: `docs/reference/dockerfile-export.md` (document `--service`, `--variant`, `--json`, targetless Dockerfiles, `.dockerignore` precedence, valueless `args` rejection, mesh `tester` export)
- Modify: `docs/concepts/build-and-runtime-env.md` (document mechanical collision enforcement & exemptions)
- Modify: `docs/concepts/service-and-mesh-model.md` (document `variants`, `tester.requisites`, and `service run` within the 3-kind model)
- Modify: `docs/troubleshooting/configuration-errors.md` (document `env`/`ARG` collision, missing/unknown `variant`, dormant module check errors)
- Modify: `tests/v3/documentation.test.ts` (`[DOCS11]` → `5.0.0`; update `[DOCS13]` if `build-json.md` JSON block count changes, validating the new block against `buildJsonSchema`)
- Modify: `tests/v3/repositoryContract.test.ts` (`[PKG05]` → `5.0.0`)

- [ ] **Step 1: Write the complete `docs/migration/v4.1-to-v5.0.md` migration guide**

Include every section cleanly and concisely:
1. **Overview & SemVer rationale:** Why 5.0.0 is a major release (three breaking validation tightenings) plus the four additive capabilities.
2. **Breaking Changes Action Checklist (must fix before upgrading):**
   - **Runtime `env` colliding with Dockerfile `ARG`s:** Explain the closure-scoped rule, all checked sources (`build.json`, `mesh.json`, override `environment`, Compose `environment`, `.env.*`), exemptions (proxy/`BUILDKIT_*`, platform args, Builder-injected `PORT` on `main`), and exact fix patterns (change `ARG` to `ENV` if it's runtime config, or remove from runtime `env`/`.env.*` if it's build-time config — with before/after snippets).
   - **Dormant ordinary modules validated by `builder check` / `builder mesh check`:** Explain that dormant modules still do not materialize in `dev`/`prod`, but broken Compose paths, missing Dockerfiles, forbidden Compose fields, or `env`/`ARG` collisions on dormant modules now fail `check` — fix or remove dead declarations.
   - **Valueless Compose `build.args` rejected on `export dockerfile`:** Replace `- FOO` or `FOO: null` in ordinary/`tester` Compose files with explicit `FOO: "literal"` or `FOO: "${FOO}"` (so exports never silently bake empty strings).
3. **Adopting New 5.0.0 Features (with before/after examples):**
   - **Multi-variant services (`variants` + `mesh.json` `variant`):** Before (leaking `extends.main.buildArgs.APP_VARIANT` in `mesh.json`) → After (declaring `variants` in `build.json` with stage-aware merge order `base → variant.base → stage → variant.stage`, selecting `variant` in `mesh.json`, running `service up test` across all variants, and using `--variant` on `dev`/`prod`/`down`/`export`).
   - **Exporting ordinary modules & `tester` + `--json`:** Commands for `service export dockerfile <stage> --service <name> --json`, `mesh export dockerfile <source> <stage> --service <name> --json`, and `mesh export dockerfile tester <stage> --json`, replacing custom Dockerfile-stitching scripts.
   - **Testing & running dormant modules (`tester.requisites` & `builder service run`):** Wiring operational/artifact prerequisites into `tester.requisites` (both `build.json` and `mesh.json` `<source>.source.<ordinary>`), exact `requirement` vs `dependency`/`prerequisite` rules, and running one-shot modules via `builder service run <module> [stage]` in an isolated project.
4. **Upgrade Verification Steps:** `pnpm install` → `builder check` (all variants & dormant modules) → `builder mesh check` → `builder service up test` / `builder mesh up test`.

- [ ] **Step 2: Update reference/concept docs, `docsManifest.ts`, `package.json`, `README.md`, `CHANGELOG.md`, and doc/contract test version assertions**

Keep every doc update crisp, accurate, and rationale-driven (no bloat). Register `docs/migration/v4.1-to-v5.0.md` in `tests/v3/support/docsManifest.ts`. Ensure all JSON code blocks in updated docs pass `buildJsonSchema`/`meshSchema` strictly and all local links/anchors resolve.

- [ ] **Step 3: Run final targeted checks (no full `pnpm test` gate)**

Run:
`pnpm typecheck && pnpm check:no-console && pnpm check:v3-no-legacy && pnpm build && npx vitest run --config vitest.v3.config.ts tests/v3/documentation.test.ts tests/v3/repositoryContract.test.ts tests/conformance/v3-requirements.test.ts`
Expected: PASS (0 type errors, 0 console calls, 0 legacy violations, clean build, all doc/manifest/schema/contract/catalog checks green).

- [ ] **Step 4: Commit Task 5**

```bash
git add package.json README.md CHANGELOG.md docs/ .docs/specs_v3/feature_spec_v5.0.0.md tests/v3/support/docsManifest.ts tests/v3/documentation.test.ts tests/v3/repositoryContract.test.ts
git commit -m "docs: release Builder 5.0.0 with migration guide and updated reference docs"
```
